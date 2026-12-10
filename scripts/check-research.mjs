/**
 * P2 个人知识接入真实回归：直连数据库、仓储、检索层与研究员 handler。
 * 覆盖：知识源落库/加密、四类来源标签不混、检索可溯源、无命中不伪造、
 * 反证提取、重复检索不灌库、撤销即删、越权拒绝、凭证不出安全视图。
 * 不锁源码 regex；凭证只做密文形态断言，不硬编码密钥。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
const secret = envText.match(/^SESSION_SECRET=(.*)$/m)?.[1]?.trim();
if (!secret) { console.error('FAIL: 无 SESSION_SECRET'); process.exit(1); }
process.env.SESSION_SECRET = secret;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const {
  addKnowledgeSource, listKnowledgeSources, revokeKnowledgeSource,
  getKnowledgeCredential, listIdeaCards,
} = await import('../lib/repo/conversation.ts');
const { searchKnowledge, queryTokens, splitPassages } = await import('../lib/agent/research.ts');
const { handleResearch } = await import('../lib/agent/handlers.ts');
const { runTurn } = await import('../lib/agent/orchestrator.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}
async function mustThrow(fn, msg) {
  let threw = false;
  try { await fn(); } catch { threw = true; }
  assert(threw, msg);
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const other = crypto.randomUUID();
const project = crypto.randomUUID();

async function insertProject(id, ownerId) {
  await client.query(
    'insert into projects (id, owner_id, title, premise, reader, promise, model_type, framework_name, framework_parts, boundary, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [id, ownerId, 'P2检索回归', '命题', '读者', '承诺', '方法', '恢复术', JSON.stringify(['分类', '确认', '交付']), '条件'],
  );
}

try {
  await client.connect();
  for (const o of [owner, other]) await client.query('insert into users (id, created_at) values ($1, now())', [o]);
  await insertProject(project, owner);

  // 1) 空知识库：检索结果 empty 且无命中，handler 明说没接入，不伪造引用
  const empty = await searchKnowledge(owner, project, '修理铺 等待时间');
  assert(empty.sourceCount === 0 && empty.empty && empty.hits.length === 0, '无知识源时应如实返回空');
  const emptyHandler = await handleResearch({ ownerId: owner, projectId: project, text: '帮我找修理铺的资料', level: 'L3', config: null });
  assert(emptyHandler.trace.length === 0 && emptyHandler.content.includes('还没有接入知识源'), '无库时 handler 应明说，不编引用');
  ok('无知识库不伪造引用');

  // 2) 粘贴资料落库：凭证加密（形态为 v1:...）、安全视图不含 credential
  const pasted = await addKnowledgeSource({
    ownerId: owner, projectId: project, name: '修理铺笔记',
    kind: 'paste', content: '杭州一家修理铺把报修分成两类，先确认零件再决定能否当天完成。反证：雨季零件调拨延迟时当天完成的承诺不成立。',
  });
  assert(!('credential' in pasted), 'addKnowledgeSource 返回对象不得含 credential');
  const safe = await listKnowledgeSources(owner, project);
  assert(safe.length === 1 && !('credential' in safe[0]), '列表视图不得泄露凭证字段');
  const rawRow = await client.query('select credential from knowledge_sources where id=$1', [pasted.id]);
  assert(rawRow.rows[0].credential === '', '粘贴资料无凭证，密文字段应为空');
  ok('知识源落库：无凭证时密文字段为空、安全视图不含密文');

  // 3) 检索命中：逐条带来源标签/出处/反证；四类来源只用 knowledge/external
  const found = await searchKnowledge(owner, project, '修理铺 零件 当天完成');
  assert(!found.empty && found.hits.length >= 1, '应检索到命中');
  const hit = found.hits[0];
  assert(hit.source === 'knowledge', '粘贴资料应标 knowledge');
  assert(hit.sourceRef === pasted.id, '命中应指回知识源 id');
  assert(hit.counter.includes('雨季零件调拨延迟'), '应提取显式标注的反证');
  assert(hit.supports.includes('修理铺'), 'supports 应取自作者查询原文');
  ok('检索可溯源：来源标签/出处/反证/论点齐全');

  // 4) 最小 API 登记：凭证加密，retrieve 仅服务端解密；撤销即清
  const apiSource = await addKnowledgeSource({
    ownerId: owner, projectId: project, name: '外部库',
    kind: 'api', credential: 'sk-test-secret-value', content: '外部知识库连接登记，暂不实时拉取。反证：外部资料需作者核验来源。',
  });
  const apiRaw = await client.query('select credential from knowledge_sources where id=$1', [apiSource.id]);
  assert(apiRaw.rows[0].credential.startsWith('v1:'), 'api 凭证应以密文前缀存储');
  assert(!apiRaw.rows[0].credential.includes('sk-test'), '数据库不得存明文凭证');
  const decrypted = await getKnowledgeCredential(owner, apiSource.id);
  assert(decrypted === 'sk-test-secret-value', '服务端应能解密凭证');
  const apiHit = (await searchKnowledge(owner, project, '外部知识库 连接')).hits.find((h) => h.sourceRef === apiSource.id);
  assert(apiHit?.source === 'external', 'api 类型应标 external，不与 knowledge 混');
  await revokeKnowledgeSource(owner, apiSource.id);
  assert((await getKnowledgeCredential(owner, apiSource.id)) === '', '撤销后凭证应清空');
  const afterRevoke = await client.query('select enabled from knowledge_sources where id=$1', [apiSource.id]);
  assert(afterRevoke.rows[0].enabled === false, '撤销后应禁用');
  const noApiHit = (await searchKnowledge(owner, project, '外部知识库 连接')).hits.some((h) => h.sourceRef === apiSource.id);
  assert(!noApiHit, '撤销的知识源不应再被检索到');
  ok('最小 API：凭证加密/服务端解密/撤销即删');

  // 5) 走真实编排 runTurn：研究员命中经编排层落成 knowledge 素材卡，
  // 出处/论点/反证由 handlers→orchestrator→addIdeaCard 逐层透传落库（不是手工塞卡）。
  const query = '查资料：修理铺 零件 当天完成';
  const turn = await runTurn({ ownerId: owner, projectId: project, text: query, config: null });
  assert(turn.intent === 'research' && turn.agentRole === 'researcher', '检索句应路由研究员');
  assert(turn.messages.some((m) => m.content.includes('带出处')), '研究员应逐条给出处');
  assert(turn.addedIdeas.length >= 1, '命中应经编排层落成素材卡');
  const savedCard = turn.addedIdeas.find((c) => c.source === 'knowledge');
  assert(savedCard?.sourceRef === pasted.id, '落库卡应带出处 sourceRef');
  assert(savedCard?.supports.includes('修理铺'), '落库卡应透传论点 supports');
  assert(savedCard?.counter.includes('雨季零件调拨延迟'), '落库卡应透传反证 counter');
  ok('研究员落库：来源/出处/论点/反证经编排层逐层透传，四类标签不混');

  // 6) 重复检索同一段不重复灌库：再跑一次真实编排，不应新增素材卡
  const again = await runTurn({ ownerId: owner, projectId: project, text: query, config: null });
  assert(again.addedIdeas.length === 0, '重复检索不应重复落同一段素材');
  ok('重复检索不灌库：已存段落不再新增素材卡');

  // 6b) 撤销即删的另一半：先用真实编排从某源落一张素材卡，撤销该源后这张卡
  // 不再被检索（走 research.ts 的 revokedRefs 分支），但卡本身仍在库（资产不物理删）。
  const tempSource = await addKnowledgeSource({
    ownerId: owner, projectId: project, name: '临时源',
    kind: 'paste', content: '临时源独有的内容：磁悬浮列车在测试中达到六百公里时速，是个独特事实。',
  });
  const tempTurn = await runTurn({ ownerId: owner, projectId: project, text: '查资料：磁悬浮 六百公里', config: null });
  const savedFromTemp = (await listIdeaCards(owner, project)).find((c) => c.sourceRef === tempSource.id);
  assert(savedFromTemp && tempTurn.addedIdeas.some((c) => c.id === savedFromTemp.id), '撤销前应已从该源落成素材卡');
  const beforeRevoke = (await searchKnowledge(owner, project, '磁悬浮 六百公里')).hits.some((h) => h.sourceRef === tempSource.id);
  assert(beforeRevoke, '撤销前应能检索到该源');
  await revokeKnowledgeSource(owner, tempSource.id);
  const afterRevokeHits = (await searchKnowledge(owner, project, '磁悬浮 六百公里')).hits;
  assert(!afterRevokeHits.some((h) => h.sourceRef === tempSource.id), '撤销后该源的卡不应再被检索');
  const stillInDb = (await listIdeaCards(owner, project)).some((c) => c.id === savedFromTemp.id);
  assert(stillInDb, '撤销不应物理删除素材卡（思想资产归作者）');
  ok('撤销即删：已落库卡不再检索、但卡保留不物理删');

  // 7) 越权：他人不能列/加/撤本书知识源，检索也拿不到
  await mustThrow(() => listKnowledgeSources(other, project), '他人不得列本书知识源');
  await mustThrow(
    () => addKnowledgeSource({ ownerId: other, projectId: project, name: '偷', kind: 'paste', content: '越权内容' }),
    '他人不得向本书加知识源',
  );
  const otherSearch = await searchKnowledge(other, project, '修理铺');
  assert(otherSearch.sourceCount === 0, '他人检索不得看到本书知识源');
  ok('ownerId 归属校验：列/加/检索全隔离');

  // 8) 查询分词与切段：纯文本可命中，乱码不影响
  assert(queryTokens('帮我找修理铺的零件').length >= 2, '中文查询应切成多个 token');
  assert(splitPassages('第一段足够长的中文内容说明一件事。\n\n第二段足够长的中文内容说明另一件事。').length === 2, '应能按空行/句号切段');
  ok('检索底座：分词与切段可用');

  console.log('ALL PASS: P2 个人知识接入回归全部通过');
} finally {
  await client.query('delete from agent_tasks where project_id=$1', [project]);
  await client.query('delete from messages where project_id=$1', [project]);
  await client.query('delete from idea_cards where project_id=$1', [project]);
  await client.query('delete from knowledge_sources where project_id=$1', [project]);
  await client.query('delete from project_revisions where project_id=$1', [project]);
  await client.query('delete from projects where id=$1', [project]);
  for (const o of [owner, other]) await client.query('delete from users where id=$1', [o]);
  await client.end();
}
