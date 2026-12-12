/**
 * P11.6 作者个人资料包回归（真库，自清理，不调模型、不读真实配置）。
 * 覆盖：只导出全局偏好与 owner 级关系/端点/确认事件引用、零凭证、项目包与资料包互不夹带、
 *      空账号导入、已有数据拒绝覆盖、显式授权合并写冲突、密钥明文包拒绝、高版本拒绝、入口契约。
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
const { applyP11Migrations } = await import('./p11-migrate.mjs');
const {
  OWNER_PROFILE_FORMAT, OWNER_PROFILE_VERSION, parseOwnerProfilePackage,
} = await import('../lib/asset-package/owner-profile.ts');
const {
  exportOwnerProfilePackage, importOwnerProfilePackage, getOwnerProfileInventory,
} = await import('../lib/repo/owner-profile-package.ts');
const { exportAssetPackage, ASSET_VERSION } = await import('../lib/asset-package/service.ts');
const { encodeZip, decodeZip } = await import('../lib/asset-package/zip.ts');

let passed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) { if (!cond) { console.error(`FAIL: ${msg}`); throw new Error(msg); } }
const read = (file) => readFileSync(path.resolve(process.cwd(), file), 'utf8');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

// ── 1) 静态契约 ────────────────────────────────────────────────────
{
  const ownerModule = read('lib/asset-package/owner-profile.ts');
  const route = read('app/api/owner-profile-data/route.ts');
  const repo = read('lib/repo/owner-profile-package.ts');
  const page = read('app/studio/[id]/export/page.tsx');
  const service = read('lib/asset-package/service.ts');
  assert(OWNER_PROFILE_FORMAT === 'wengao-owner-profile-v1' && OWNER_PROFILE_VERSION === 2, '作者资料包格式不变、版本升至 v2（含日记节）');
  assert(ASSET_VERSION === 3, '项目资产包保持 P12 的 v3');
  assert(route.includes('requireOwnerId') && route.includes('x-profile-import-authorized'), '资料包 API 鉴权 + 合并需显式授权');
  assert(route.includes('summary=1') && route.includes('excluded'), 'API 说明包里不含什么');
  assert(repo.includes('globalPreferenceFilter') && repo.includes('isNull(stylePreferences.scopeProjectId)'), '只导出全局偏好');
  assert(!/llmSettings|apiKeyEncrypted|llmCalls/.test(repo + ownerModule), '资料包不读任何密钥/调用表');
  assert(ownerModule.includes('containsCredential') && ownerModule.includes('拒绝导入'), '密钥明文包明确拒绝');
  assert(page.includes('/api/owner-profile-data') && page.includes('个人资料包'), '导出页说明个人资料包入口');
  assert(!/name: 'style_preferences'/.test(service), '项目资产包不含全局偏好节');
  ok('静态契约：独立入口、全局偏好过滤、零密钥表、页面入口');
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const emptyOwner = crypto.randomUUID();
const project = crypto.randomUUID();
const f = {
  cardA: crypto.randomUUID(),
  cardB: crypto.randomUUID(),
  relation: crypto.randomUUID(),
  confirmation: crypto.randomUUID(),
  globalPref: crypto.randomUUID(),
  scopedPref: crypto.randomUUID(),
};

await client.connect();
try {
  await applyP11Migrations(client);
  await client.query('insert into users (id) values ($1),($2)', [owner, emptyOwner]);
  await client.query('insert into projects (id, owner_id, title) values ($1,$2,$3)', [project, owner, '作者资料项目']);
  await client.query(
    `insert into idea_cards (id, project_id, owner_id, tag, content, status)
     values ($1,$2,$3,'claim','主张 A','confirmed'), ($4,$2,$3,'claim','主张 B','confirmed')`,
    [f.cardA, project, owner, f.cardB],
  );
  await client.query(
    `insert into idea_relations (id, owner_id, project_id, from_idea_id, to_idea_id, relation_type, source, status, relation_semantic)
     values ($1,$2,$3,$4,$5,'supports','user','confirmed','argument')`,
    [f.relation, owner, project, f.cardA, f.cardB],
  );
  await client.query(
    `insert into confirmation_events (id, owner_id, project_id, event_type, source_ref, actor, payload_hash)
     values ($1,$2,$3,'action',$4,'author','hash-确认')`,
    [f.confirmation, owner, project, f.cardA],
  );
  await client.query(
    `insert into style_preferences (id, owner_id, dimension, mode, value, status)
     values ($1,$2,'sentence_rhythm','preferred','{"text":"短句"}'::jsonb,'preferred')`,
    [f.globalPref, owner],
  );
  await client.query(
    `insert into style_preferences (id, owner_id, dimension, mode, value, scope_project_id, scope_form, status)
     values ($1,$2,'voice','preferred','{"text":"克制"}'::jsonb,$3,'long_form','preferred')`,
    [f.scopedPref, owner, project],
  );

  // ── 2) 导出：只带全局偏好 / owner 级关系 / 端点 / 确认引用 ──────────
  const exported = await exportOwnerProfilePackage(owner);
  const entries = decodeZip(exported.archive);
  const names = entries.map((entry) => entry.name.replace(/\.json$/, ''));
  const manifest = JSON.parse(entries.find((entry) => entry.name === 'manifest.json').data.toString());
  assert(manifest.format === OWNER_PROFILE_FORMAT && manifest.version === 2 && manifest.kind === 'owner-profile', 'manifest 标明作者资料包 v2');
  assert(JSON.stringify(names.sort()) === JSON.stringify([
    'confirmation_event_refs', 'daily_entries', 'daily_entry_ai_runs', 'daily_entry_edits',
    'daily_entry_relations', 'habit_activities', 'idea_relations', 'manifest', 'profile_meta',
    'relation_endpoints', 'style_preferences', 'user_settings', 'weekly_reviews',
  ].sort()), 'v2 资料包含原有五节与 P13 日记节，仍无项目数据');
  assert(!names.includes('project') && !names.includes('chapters') && !names.includes('writing_outputs'), '资料包不夹带任何项目资产');
  const prefs = JSON.parse(entries.find((entry) => entry.name === 'style_preferences.json').data.toString());
  assert(prefs.length === 1 && prefs[0].dimension === 'sentence_rhythm', '只导出全局偏好，项目作用域偏好被剔除');
  assert(prefs.every((row) => !row.scopeProjectId && !row.scopeOutputId), '导出偏好无项目/输出作用域');
  const relations = JSON.parse(entries.find((entry) => entry.name === 'idea_relations.json').data.toString());
  assert(relations.length === 1 && relations[0].projectId === null, '关系按作者级导出，创建场景项目置空');
  const endpoints = JSON.parse(entries.find((entry) => entry.name === 'relation_endpoints.json').data.toString());
  assert(endpoints.length === 2 && endpoints.every((row) => row.projectId === null), '端点随关系导出且不留项目绑定');
  const confirmations = JSON.parse(entries.find((entry) => entry.name === 'confirmation_event_refs.json').data.toString());
  assert(confirmations.length === 1 && confirmations[0].eventType === 'action', '确认事件只导出引用');
  const allText = entries.map((entry) => entry.data.toString()).join('\n');
  assert(!/sk-[A-Za-z0-9]{12,}/.test(allText), '资料包无密钥形态明文');
  assert(!/SESSION_SECRET|APP_ENCRYPTION_KEY|BACKUP_ENCRYPTION_KEY|apiKeyEncrypted|"credential"|"cookie"/.test(allText), '资料包无凭证/会话/密钥字段');
  assert(exported.summary.preferenceCount === 1 && exported.summary.relationCount === 1, '摘要计数与内容一致');
  assert(exported.protection.credentialFree && exported.protection.projectScopedExcluded, '导出声明零凭证与项目隔离');
  ok('导出：全局偏好 + owner 级关系/端点/确认引用，零凭证、零项目数据');

  // ── 3) 项目包隔离：项目资产包不含任何偏好 ─────────────────────────
  {
    const projectZip = await exportAssetPackage(owner, project);
    const projectNames = decodeZip(projectZip).map((entry) => entry.name.replace(/\.json$/, ''));
    assert(!projectNames.includes('style_preferences'), '项目资产包不夹带全局偏好');
    const projectText = decodeZip(projectZip).map((entry) => entry.data.toString()).join('\n');
    assert(!projectText.includes('sentence_rhythm') && !projectText.includes('克制'), '项目包不含作者级偏好内容');
    ok('隔离：项目包与作者资料包互不夹带');
  }

  // ── 4) 空账号导入：偏好写入，关系因卡片不在而写报告 ───────────────
  {
    const inventory = await getOwnerProfileInventory(emptyOwner);
    assert(inventory.globalPreferences === 0 && inventory.relations === 0, '目标账号确为空');
    const result = await importOwnerProfilePackage(emptyOwner, exported.archive);
    assert(result.ok === true, `空账号导入应成功：${result.reason ?? ''}`);
    assert(result.imported.preferences === 1, '全局偏好导入');
    const prefRows = await client.query('select dimension, value from style_preferences where owner_id=$1', [emptyOwner]);
    assert(prefRows.rows.length === 1 && prefRows.rows[0].dimension === 'sentence_rhythm', '偏好落在新账号且无重复');
    assert(result.imported.relations === 0, '思想卡不在新账号，关系不硬塞');
    assert(result.report.unmappedRows.some((row) => row.section === 'idea_relations'), '未导入关系逐条写进报告');
    assert(result.report.notes.some((note) => note.includes('确认事件')), '确认事件只作审计线索');
    const events = await client.query('select count(*)::int as n from confirmation_events where owner_id=$1', [emptyOwner]);
    assert(events.rows[0].n === 0, '不重建确认事件，避免伪造作者确认');
    ok('导入空账号：偏好写入、关系/事件写报告不伪造');
  }

  // ── 5) 非空账号默认拒绝；显式授权才合并，冲突不覆盖 ───────────────
  {
    const rejected = await importOwnerProfilePackage(emptyOwner, exported.archive);
    assert(rejected.ok === false && rejected.reason.includes('不覆盖'), '已有数据默认拒绝导入');
    const merged = await importOwnerProfilePackage(emptyOwner, exported.archive, { authorized: true });
    assert(merged.ok === true, `授权合并不应失败：${merged.reason ?? ''}`);
    assert(merged.report.conflicts.length > 0, '冲突逐条写报告');
    const prefRows = await client.query('select value from style_preferences where owner_id=$1', [emptyOwner]);
    assert(prefRows.rows.length === 1 && prefRows.rows[0].value.text === '短句', '授权合并不覆盖既有偏好');
    ok('覆盖策略：默认拒绝、授权合并只补缺口并写冲突');
  }

  // ── 6) 作者自己的空状态回灌：关系与端点能真正重建 ─────────────────
  {
    await client.query('delete from idea_relations where owner_id=$1', [owner]);
    await client.query('delete from style_preferences where owner_id=$1', [owner]);
    const result = await importOwnerProfilePackage(owner, exported.archive);
    assert(result.ok === true, `同账号空状态回灌应成功：${result.reason ?? ''}`);
    assert(result.imported.preferences === 1 && result.imported.relations === 1, '偏好与关系都导入');
    const relation = await client.query('select id, from_idea_id, to_idea_id from idea_relations where owner_id=$1', [owner]);
    assert(relation.rows.length === 1 && relation.rows[0].from_idea_id === f.cardA, '关系两端沿用本账号真实思想卡');
    const endpoints = await client.query('select count(*)::int as n from relation_endpoints where relation_id=$1', [relation.rows[0].id]);
    assert(endpoints.rows[0].n === 2, '端点重建且两端齐备');
    assert(result.imported.endpoints >= 1, '端点计数如实反映已到位');
    ok('往返：关系与端点按本账号真实卡片重建');
  }

  // ── 7) 密钥明文包 / 高版本一律拒绝 ────────────────────────────────
  {
    const craft = (sections, version = 1) => {
      const sectionEntries = Object.entries(sections).map(([name, rows]) => ({
        name: `${name}.json`,
        data: Buffer.from(JSON.stringify(rows), 'utf8'),
      }));
      const mf = {
        format: OWNER_PROFILE_FORMAT,
        version,
        kind: 'owner-profile',
        exportedAt: new Date().toISOString(),
        ownerFingerprint: 'test',
        sections: sectionEntries.map((entry) => ({
          name: entry.name.replace(/\.json$/, ''),
          count: JSON.parse(entry.data.toString()).length,
          sha256: sha256(entry.data.toString('utf8')),
        })),
      };
      return encodeZip([
        { name: 'manifest.json', data: Buffer.from(JSON.stringify(mf), 'utf8') },
        ...sectionEntries,
      ]);
    };
    const withCredential = craft({
      profile_meta: [{ ownerFingerprint: 'x' }],
      style_preferences: [{ dimension: 'voice', credential: ['sk', 'abcdefghijklmnop'].join('-') }],
    });
    const parsed = parseOwnerProfilePackage(withCredential);
    assert(parsed.ok === false && parsed.reason.includes('密钥'), '含密钥明文的资料包拒绝');
    const highVersion = craft({ profile_meta: [{ ownerFingerprint: 'x' }] }, 99);
    const parsedHigh = parseOwnerProfilePackage(highVersion);
    assert(parsedHigh.ok === false && parsedHigh.reason.includes('版本'), '高版本资料包拒绝且不静默丢字段');
    const tampered = decodeZip(exported.archive);
    const prefEntry = tampered.find((entry) => entry.name === 'style_preferences.json');
    prefEntry.data = Buffer.from('[{"dimension":"tampered"}]', 'utf8');
    const parsedTampered = parseOwnerProfilePackage(encodeZip(tampered));
    assert(parsedTampered.ok === false && parsedTampered.reason.includes('校验失败'), '数据节哈希不符拒绝');
    ok('拒绝路径：密钥明文/高版本/篡改包');
  }

  // ── 8) 作者级数据不被项目删除连带：只读核对 ───────────────────────
  {
    const inventory = await getOwnerProfileInventory(owner);
    assert(inventory.globalPreferences >= 1 && inventory.relations >= 1, '作者级资产可盘点');
    assert(inventory.confirmationEvents >= 1, '确认事件计入作者级审计');
    ok('盘点：作者级资产可独立统计，供页面说明');
  }

  console.log(`ALL PASS: P11.6 作者个人资料包（PASS ${passed} / FAIL 0）`);
} finally {
  const tables = [
    'confirmation_events', 'relation_endpoints', 'idea_relations', 'idea_cards',
    'style_preferences', 'chapters', 'messages', 'knowledge_sources', 'works',
    'writing_outputs', 'output_blocks', 'writing_task_profiles', 'resolved_profile_snapshots',
  ];
  for (const o of [owner, emptyOwner]) {
    for (const table of tables) {
      await client.query(`delete from ${table} where owner_id=$1`, [o]).catch(() => {});
    }
    await client.query('delete from projects where owner_id=$1', [o]).catch(() => {});
    await client.query('delete from users where id=$1', [o]).catch(() => {});
  }
  await client.end();
}
