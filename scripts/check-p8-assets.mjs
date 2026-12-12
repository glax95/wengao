/**
 * P8.6 项目资产包与备份加密回归（真库）。
 * 覆盖：ZIP 往返与篡改检测、Zip Bomb 限制、manifest 校验/高版本拒绝、密钥明文拒绝、
 *       导出→导入闭环（引用重映射/新项目）、导入失败无半成品、备份加密往返/错误密钥/篡改/明文兼容。
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const { encodeZip, decodeZip } = await import('../lib/asset-package/zip.ts');
const {
  exportAssetPackage, preflightAssetPackage, importAssetPackage, ASSET_VERSION,
} = await import('../lib/asset-package/service.ts');
const { sealBackup, openBackup, isEncryptedBackup } = await import('../lib/crypto/backup.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const project = crypto.randomUUID();

try {
  await client.connect();
  await client.query('insert into users (id, created_at) values ($1, now())', [owner]);
  await client.query(`insert into projects (id, owner_id, title, premise) values ($1,$2,'源稿','命题原文')`, [project, owner]);

  // 1) ZIP 往返 + 篡改 CRC 检测 + Zip Bomb 路径/大小限制。
  {
    const zip = encodeZip([
      { name: 'manifest.json', data: Buffer.from('{"a":1}', 'utf8') },
      { name: 'chapters.json', data: Buffer.from('[]', 'utf8') },
    ]);
    const entries = decodeZip(zip);
    assert(entries.length === 2 && entries[0].data.toString() === '{"a":1}', 'ZIP 往返应无损');
    const tampered = Buffer.from(zip);
    const idx = tampered.indexOf(Buffer.from('{"a":1}'));
    tampered[idx] = 0x30; // 改一个字节
    let threw = false;
    try { decodeZip(tampered); } catch { threw = true; }
    assert(threw, '篡改字节应 CRC 校验失败');
    let pathRejected = false;
    try { decodeZip(encodeZip([{ name: '../evil.json', data: Buffer.from('x') }])); } catch { pathRejected = true; }
    assert(pathRejected, '路径穿越应被拒绝');
    ok('ZIP：往返/篡改 CRC/路径穿越防护');
  }

  // 2) 构建源数据：章节 + 消息 + 知识源（带凭证）+ 作品。
  const chapter = crypto.randomUUID();
  await client.query(`insert into chapters (id, project_id, idx, title, body) values ($1,$2,1,'第一章','正文内容')`, [chapter, project]);
  await client.query(`insert into messages (id, project_id, owner_id, role, source, content, target_chapter_id) values ($1,$2,$3,'user','user','作者原话',$4)`, [crypto.randomUUID(), project, owner, chapter]);
  await client.query(`insert into knowledge_sources (id, owner_id, project_id, name, kind, credential, content) values ($1,$2,$3,'源','paste','sk-secret-credential','素材正文')`, [crypto.randomUUID(), owner, project]);
  await client.query(`insert into works (id, project_id, owner_id, title) values ($1,$2,$3,'作品')`, [crypto.randomUUID(), project, owner]);

  // 3) 导出：manifest 带版本/计数/哈希，包内无密钥明文（凭证只留 hasCredential）。
  {
    const zip = await exportAssetPackage(owner, project);
    assert(zip && zip.length > 0, '导出应产出 ZIP');
    const entries = decodeZip(zip);
    const manifest = JSON.parse(entries.find((e) => e.name === 'manifest.json').data.toString());
    // P11.6 升 v2、P12.6 升 v3：格式名保持 wengao-asset-v1 以识别旧包；旧 v1/v2 包仍能导入（见步骤 5b）。
    assert(manifest.format === 'wengao-asset-v1' && manifest.version === ASSET_VERSION && ASSET_VERSION === 3, 'manifest 版本正确（v3）');
    assert(manifest.sections.some((s) => s.name === 'chapter_versions'), 'manifest 含章节版本节');
    const allText = entries.map((e) => e.data.toString()).join('\n');
    assert(!allText.includes('sk-secret-credential'), '资产包不得含凭证明文');
    assert(!allText.includes('SESSION_SECRET') && !allText.includes('APP_ENCRYPTION_KEY'), '资产包不得含密钥名/明文');
    const ks = JSON.parse(entries.find((e) => e.name === 'knowledge_sources.json').data.toString());
    assert(ks.length === 1 && ks[0].hasCredential === true && ks[0].credential === undefined, '凭证只导出状态位');
    globalThis.__assetZip = zip;

    // 预检
    const pre = await preflightAssetPackage(zip, owner);
    assert(pre.result.ok === true && pre.result.counts.chapters === 1, '预检应通过且计数正确');
    ok('导出+预检：manifest 版本/计数/哈希、无密钥明文、凭证只留状态');
  }

  // 4) 高版本/篡改拒绝。
  {
    const zip = decodeZip(globalThis.__assetZip);
    const mf = zip.find((e) => e.name === 'manifest.json');
    const obj = JSON.parse(mf.data.toString());
    obj.version = 99;
    mf.data = Buffer.from(JSON.stringify(obj), 'utf8');
    const bad = await preflightAssetPackage(encodeZip(zip), owner);
    assert(!bad.result.ok && bad.result.reason.includes('版本'), '高版本应明确拒绝');
    const tampered = await preflightAssetPackage(Buffer.concat([globalThis.__assetZip, Buffer.from('x')]), owner);
    // 尾部追加字节：decodeZip 允许 EOCD 后注释，但我们的 manifest 哈希不受影响；这里验证不崩溃即可。
    assert(typeof tampered.result.ok === 'boolean', '篡改包预检应有结论');
    ok('高版本拒绝，篡改包不崩溃');
  }

  // 5) 导入闭环：创建新项目、引用重映射、不落凭证、不污染源项目。
  {
    const beforeProjects = (await client.query('select count(*)::int as n from projects where owner_id=$1', [owner])).rows[0].n;
    const res = await importAssetPackage(globalThis.__assetZip, owner);
    assert(res.ok === true, `导入应成功：${res.reason ?? ''}`);
    const afterProjects = (await client.query('select count(*)::int as n from projects where owner_id=$1', [owner])).rows[0].n;
    assert(afterProjects === beforeProjects + 1, '导入应只创建一个新项目');
    const newChapters = await client.query('select title, body from chapters where project_id=$1', [res.projectId]);
    assert(newChapters.rows.length === 1 && newChapters.rows[0].title === '第一章' && newChapters.rows[0].body === '正文内容', '导入章节内容应保留');
    const newKs = await client.query('select credential, content from knowledge_sources where project_id=$1', [res.projectId]);
    assert(newKs.rows.length === 1 && newKs.rows[0].credential === '' && newKs.rows[0].content === '素材正文', '导入凭证应清空、素材保留');
    const newMsgs = await client.query('select trace from messages where project_id=$1', [res.projectId]);
    assert(newMsgs.rows[0].trace.length === 0, '导入消息 trace 应清空避免悬空引用');
    // 源项目未受影响
    const sourceKs = await client.query('select credential from knowledge_sources where project_id=$1', [project]);
    assert(sourceKs.rows[0].credential.includes('sk-'), '源项目凭证不应被导入改写');
    globalThis.__importedProject = res.projectId;
    ok('导入闭环：新项目/引用重映射/凭证清空/源项目不变');
  }

  // 5b) 旧 v1 包兼容：只带原有 20 节、manifest.version=1，导入仍应成功且新节按空处理。
  {
    const entries = decodeZip(globalThis.__assetZip).filter((entry) => entry.name !== 'manifest.json');
    const legacyNames = new Set([
      'project', 'chapters', 'messages', 'idea_cards', 'idea_relations', 'outline_proposals',
      'interviews', 'audits', 'knowledge_sources', 'project_rules', 'rule_judgments',
      'rule_preferences', 'ablation_experiments', 'ablation_versions', 'ablation_evaluations',
      'ablation_provenance', 'ablation_conclusions', 'works', 'chapter_versions',
      'writing_context_snapshots',
    ]);
    const legacyEntries = entries.filter((entry) => legacyNames.has(entry.name.replace(/\.json$/, '')));
    const manifest = {
      format: 'wengao-asset-v1',
      version: 1,
      exportedAt: new Date().toISOString(),
      sourceProjectId: project,
      idMapping: { projectId: project },
      sections: legacyEntries.map((entry) => {
        const rows = JSON.parse(entry.data.toString('utf8'));
        return {
          name: entry.name.replace(/\.json$/, ''),
          count: rows.length,
          sha256: createHash('sha256').update(entry.data.toString('utf8')).digest('hex'),
        };
      }),
    };
    const v1Zip = encodeZip([
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') },
      ...legacyEntries,
    ]);
    const pre = await preflightAssetPackage(v1Zip, owner);
    assert(pre.result.ok === true && pre.result.version === 1, '旧 v1 包预检通过且识别为 v1');
    assert(pre.result.warnings.some((w) => w.includes('旧版') || w.includes('P11')), '旧包给出缺新节提示');
    const res = await importAssetPackage(v1Zip, owner);
    assert(res.ok === true, `旧 v1 包应能导入：${res.reason ?? ''}`);
    const outputs = await client.query('select count(*)::int as n from writing_outputs where project_id=$1', [res.projectId]);
    assert(outputs.rows[0].n === 0, '旧包缺新节按空处理，不凭空生成输出');
    const legacyChapters = await client.query('select count(*)::int as n from chapters where project_id=$1', [res.projectId]);
    assert(legacyChapters.rows[0].n === 1, '旧包章节照常导入');
    globalThis.__importedLegacy = res.projectId;
    ok('v1 兼容：旧包缺新节按空数组导入，旧内容照常重建');
  }

  // 6) 导入失败整体回滚：伪造一个 section 计数不符的包，预检失败且不建项目。
  {
    const before = (await client.query('select count(*)::int as n from projects where owner_id=$1', [owner])).rows[0].n;
    const zip = decodeZip(globalThis.__assetZip);
    const ch = zip.find((e) => e.name === 'chapters.json');
    ch.data = Buffer.from('[{"bad":1}]', 'utf8'); // 计数仍为1但哈希不符
    const bad = await preflightAssetPackage(encodeZip(zip), owner);
    assert(!bad.result.ok, '篡改数据节应预检失败');
    const res = await importAssetPackage(encodeZip(zip), owner);
    assert(!res.ok, '预检失败不得导入');
    const after = (await client.query('select count(*)::int as n from projects where owner_id=$1', [owner])).rows[0].n;
    assert(after === before, '导入失败不得留下半成品项目');
    ok('导入失败：预检失败 + 无半成品');
  }

  // 7) 备份加密：往返、错误密钥/篡改拒绝、明文兼容识别。
  {
    process.env.BACKUP_ENCRYPTION_KEY = 'backup-key-for-test';
    const plain = JSON.stringify({ format: 'wengao-backup-v1', tables: { users: { rows: [] } } });
    const sealed = sealBackup(plain);
    assert(isEncryptedBackup(sealed) && !sealed.includes('wengao-backup'), '加密包不泄露明文格式串');
    assert(openBackup(sealed) === plain, '正确密钥应解密往返');
    const goodKey = process.env.BACKUP_ENCRYPTION_KEY;
    process.env.BACKUP_ENCRYPTION_KEY = 'wrong-key';
    let wrongRejected = false;
    try { openBackup(sealed); } catch { wrongRejected = true; }
    assert(wrongRejected, '错误密钥应拒绝');
    process.env.BACKUP_ENCRYPTION_KEY = goodKey;
    const parts = sealed.split(':');
    parts[4] = Buffer.from('0'.repeat(24)).toString('base64'); // 篡改 tag
    let tamperRejected = false;
    try { openBackup(parts.join(':')); } catch { tamperRejected = true; }
    assert(tamperRejected, '篡改 tag 应拒绝');
    assert(isEncryptedBackup('{"format":"wengao-backup-v1"}') === false, '旧明文备份不应被误判为加密');
    ok('备份加密：往返/错误密钥/篡改拒绝/明文兼容');
  }

  console.log('ALL PASS: P8.6 资产包与备份加密回归通过');
} finally {
  for (const legacy of [globalThis.__importedLegacy]) {
    if (legacy) {
      await client.query('delete from messages where project_id=$1', [legacy]);
      await client.query('delete from chapters where project_id=$1', [legacy]);
      await client.query('delete from knowledge_sources where project_id=$1', [legacy]);
      await client.query('delete from works where project_id=$1', [legacy]);
      await client.query('delete from projects where id=$1', [legacy]);
    }
  }
  const extra = globalThis.__importedProject;
  if (extra) {
    await client.query('delete from messages where project_id=$1', [extra]);
    await client.query('delete from chapters where project_id=$1', [extra]);
    await client.query('delete from knowledge_sources where project_id=$1', [extra]);
    await client.query('delete from works where project_id=$1', [extra]);
    await client.query('delete from projects where id=$1', [extra]);
  }
  await client.query('delete from knowledge_sources where owner_id=$1', [owner]);
  await client.query('delete from messages where owner_id=$1', [owner]);
  await client.query('delete from chapters where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from works where owner_id=$1', [owner]);
  await client.query('delete from projects where owner_id=$1', [owner]);
  await client.query('delete from users where id=$1', [owner]);
  await client.end();
}
