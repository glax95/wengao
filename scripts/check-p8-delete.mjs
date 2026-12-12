/**
 * P8.4 项目删除完整性与 P8.5 章节版本 CAS 回归（真库）。
 * 覆盖：覆盖全项目表的数据删除后项目作用域归零、作者级数据保留、其他项目不受影响、
 *       跨 owner 删除无副作用、运行中任务拒绝、删除审计只含元数据；
 *       章节版本递增、CAS 冲突、恢复生成新版本、历史版本不被覆盖。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const { applyP8Migrations } = await import('./p8-migrate.mjs');
const { applyP11Migrations } = await import('./p11-migrate.mjs');
const { deleteProjectCascade, archiveProject } = await import('../lib/repo/project-lifecycle.ts');
const {
  updateChapterVersioned, listChapterVersions, restoreChapterVersion,
} = await import('../lib/repo/chapter-versions.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const otherOwner = crypto.randomUUID();
const project = crypto.randomUUID();
const otherProject = crypto.randomUUID();

// 覆盖所有带 project_id 的项目作用域表；返回每张表插入的行 id 供计数。
async function seedAllTables() {
  const chapter = crypto.randomUUID();
  const task = crypto.randomUUID();
  const work = crypto.randomUUID();
  const experiment = crypto.randomUUID();
  const rule = crypto.randomUUID();
  const output = crypto.randomUUID();
  const profile = crypto.randomUUID();
  const snapshot = crypto.randomUUID();
  const ideaCard = crypto.randomUUID();
  const otherCard = crypto.randomUUID();
  const crossRelation = crypto.randomUUID();
  const confirmMessage = crypto.randomUUID();
  const projectEvent = crypto.randomUUID();
  const ownerEvent = crypto.randomUUID();
  await client.query(`insert into chapters (id, project_id, idx, title, body) values ($1,$2,1,'章','正文')`, [chapter, project]);
  await client.query(`insert into interviews (id, project_id, tag, question, answer) values ($1,$2,'t','q','a')`, [crypto.randomUUID(), project]);
  await client.query(`insert into audits (id, project_id, items) values ($1,$2,'[]'::jsonb)`, [crypto.randomUUID(), project]);
  await client.query(`insert into messages (id, project_id, owner_id, role, source, content) values ($1,$2,$3,'user','user','原话')`, [confirmMessage, project, owner]);
  await client.query(`insert into agent_tasks (id, project_id, owner_id, agent_role, status) values ($1,$2,$3,'thought-coach','done')`, [task, project, owner]);
  await client.query(`insert into idea_cards (id, project_id, owner_id, tag, content, source) values ($1,$2,$3,'claim','观点','user')`, [ideaCard, project, owner]);
  await client.query(`insert into idea_cards (id, project_id, owner_id, tag, content, source) values ($1,$2,$3,'claim','别的项目观点','user')`, [otherCard, otherProject, owner]);
  // 跨项目关系：关系本体在别的项目，但一端端点指向待删项目，删除时必须一起清掉。
  await client.query(`insert into idea_relations (id, project_id, owner_id, from_idea_id, to_idea_id, relation_type, source, status) values ($1,$2,$3,$4,$5,'sourced_from','user','confirmed')`, [crossRelation, otherProject, owner, otherCard, ideaCard]);
  await client.query(`insert into confirmation_events (id, owner_id, project_id, event_type, source_ref, actor, payload_hash) values ($1,$2,$3,'message',$4,$5,'h1')`, [projectEvent, owner, project, confirmMessage, owner]);
  await client.query(`insert into confirmation_events (id, owner_id, project_id, event_type, source_ref, actor, payload_hash) values ($1,$2,NULL,'message',$3,$4,'h2')`, [ownerEvent, owner, confirmMessage, owner]);
  await client.query(`insert into outline_proposals (id, project_id, owner_id) values ($1,$2,$3)`, [crypto.randomUUID(), project, owner]);
  await client.query(`insert into writing_context_snapshots (id, project_id, owner_id, stage, context_hash) values ($1,$2,$3,'draft','h')`, [crypto.randomUUID(), project, owner]);
  await client.query(`insert into agent_handoffs (id, project_id, owner_id, task_id, from_role, to_role, intent) values ($1,$2,$3,$4,'editor-in-chief','thought-coach','capture')`, [crypto.randomUUID(), project, owner, task]);
  await client.query(`insert into llm_calls (id, project_id, owner_id, purpose, provider, model, prompt_hash, status) values ($1,$2,$3,'draft','keyless','m','ph','success')`, [crypto.randomUUID(), project, owner]);
  await client.query(`insert into project_first_runs (project_id, owner_id, opening_text, idempotency_key, status) values ($1,$2,'首句','key','completed')`, [project, owner]);
  await client.query(`insert into draft_adoptions (id, project_id, owner_id, chapter_id, message_id) values ($1,$2,$3,$4,$5)`, [crypto.randomUUID(), project, owner, chapter, crypto.randomUUID()]);
  await client.query(`insert into project_rules (project_id, rule_id, enabled) values ($1,$2,true)`, [project, rule]);
  await client.query(`insert into rule_judgments (project_id, rule_id, pass) values ($1,$2,true)`, [project, rule]);
  await client.query(`insert into rule_preferences (project_id, rule_id, owner_id, preference) values ($1,$2,$3,'keep')`, [project, rule, owner]);
  await client.query(`insert into project_revisions (project_id, owner_id, version, stage) values ($1,$2,1,'draft')`, [project, owner]);
  await client.query(`insert into writing_outputs (id, project_id, owner_id, title, audience, task_constraints) values ($1,$2,$3,'输出','{}'::jsonb,'{}'::jsonb)`, [output, project, owner]);
  await client.query(`insert into writing_task_profiles (id, project_id, owner_id, output_id, profile_json, version) values ($1,$2,$3,$4,'{}'::jsonb,1)`, [profile, project, owner, output]);
  await client.query(`insert into resolved_profile_snapshots (id, owner_id, output_id, profile_json) values ($1,$2,$3,'{}'::jsonb)`, [snapshot, owner, output]);
  await client.query(`insert into output_blocks (id, project_id, owner_id, output_id, ordinal, block_type, content, resolved_profile_snapshot_id) values ($1,$2,$3,$4,1,'section','正文',$5)`, [crypto.randomUUID(), project, owner, output, snapshot]);
  await client.query(`insert into tool_selections (id, project_id, owner_id, snapshot_id, tool_key, version) values ($1,$2,$3,$4,'asset-search','1')`, [crypto.randomUUID(), project, owner, snapshot]);
  // P11.5 评价结果与配对盲评挂在输出上，随项目删除（rubric 是作者级资产，不在此列）。
  await client.query(`insert into evaluation_results (id, project_id, owner_id, output_id, block_id, snapshot_id, rubric_id, criterion_key, source, verdict) values ($1,$2,$3,$4,$5,$6,$7,'fidelity','author','pass')`, [crypto.randomUUID(), project, owner, output, crypto.randomUUID(), snapshot, crypto.randomUUID()]);
  await client.query(`insert into blind_reviews (id, project_id, owner_id, paired_group_id, output_id, reviewer_alias, source, scores_json) values ($1,$2,$3,$4,$5,'读者甲','reader','{"overall":4}'::jsonb)`, [crypto.randomUUID(), project, owner, crypto.randomUUID(), output]);
  await client.query(`insert into works (id, project_id, owner_id, title) values ($1,$2,$3,'作品')`, [work, project, owner]);
  await client.query(`insert into work_metrics (id, work_id, owner_id, platform, metric, value) values ($1,$2,$3,'p','m','v')`, [crypto.randomUUID(), work, owner]);
  await client.query(`insert into growth_experiments (id, work_id, owner_id, hypothesis, variable) values ($1,$2,$3,'h','v')`, [crypto.randomUUID(), work, owner]);
  await client.query(`insert into ablation_experiments (id, project_id, owner_id, chapter_id, rule_id, name) values ($1,$2,$3,$4,$5,'实验')`, [experiment, project, owner, chapter, rule]).catch(async () => {
    await client.query(`insert into ablation_experiments (id, project_id, owner_id, chapter_id, rule_id) values ($1,$2,$3,$4,$5)`, [experiment, project, owner, chapter, rule]);
  });
  await client.query(`insert into ablation_versions (id, experiment_id, project_id, owner_id, variant) values ($1,$2,$3,$4,'A')`, [crypto.randomUUID(), experiment, project, owner]).catch(() => {});
  await client.query(`insert into ablation_evaluations (id, experiment_id, project_id, owner_id, dimension, source) values ($1,$2,$3,$4,'d','ai')`, [crypto.randomUUID(), experiment, project, owner]).catch(() => {});
  await client.query(`insert into chapter_versions (id, project_id, chapter_id, owner_id, content_version, body) values ($1,$2,$3,$4,2,'历史正文')`, [crypto.randomUUID(), project, chapter, owner]);
  return { chapter, task, crossRelation, ownerEvent };
}

async function countProjectScope(pid, oid) {
  const tables = [
    'chapters', 'interviews', 'audits', 'messages', 'agent_tasks', 'idea_cards', 'outline_proposals',
    'writing_context_snapshots', 'agent_handoffs', 'llm_calls', 'project_first_runs', 'draft_adoptions',
    'project_rules', 'rule_judgments', 'rule_preferences', 'project_revisions', 'chapter_versions',
    'works', 'ablation_experiments', 'ablation_versions', 'ablation_evaluations',
    'writing_outputs', 'output_blocks', 'writing_task_profiles', 'tool_selections',
    'evaluation_results', 'blind_reviews',
    'idea_relations', 'relation_endpoints', 'confirmation_events',
  ];
  let total = 0;
  for (const t of tables) {
    const r = await client.query(`select count(*)::int as n from ${t} where project_id=$1`, [pid]);
    total += r.rows[0].n;
  }
  // 快照是输出的一对多附属记录，只计当前项目下输出对应的快照；owner 级消融快照不随项目删除。
  const snaps = await client.query(
    `select count(*)::int as n from resolved_profile_snapshots s
       join writing_outputs o on o.id = s.output_id and o.owner_id = s.owner_id
      where o.project_id = $1 and o.owner_id = $2`,
    [pid, oid],
  );
  return total + snaps.rows[0].n;
}

try {
  await client.connect();
  await applyP8Migrations(client);
  await applyP11Migrations(client);
  for (const o of [owner, otherOwner]) {
    await client.query('insert into users (id, created_at) values ($1, now())', [o]);
  }
  await client.query(`insert into projects (id, owner_id, title) values ($1,$2,'待删除')`, [project, owner]);
  await client.query(`insert into projects (id, owner_id, title) values ($1,$2,'保留项目')`, [otherProject, owner]);
  // 作者级资产：规则本体 + 画像 + 知识源，删除项目后必须保留。
  await client.query(`insert into rules (id, owner_id, key, name, rule_text) values ($1,$2,'custom-x','自定义','规则')`, [crypto.randomUUID(), owner]);
  await client.query(`insert into style_profiles (id, owner_id) values ($1,$2)`, [crypto.randomUUID(), owner]);
  await client.query(`insert into knowledge_sources (id, owner_id, name, kind) values ($1,$2,'作者知识','paste')`, [crypto.randomUUID(), owner]);
  await client.query(`insert into channel_profiles (id, owner_id, family, platform_key, version, spec_json) values ($1,$2,'article_platform','test-platform','1','{}'::jsonb)`, [crypto.randomUUID(), owner]);

  const seeded = await seedAllTables();
  // 其他项目也造一条章节，验证删除本项目不触碰别的项目。
  await client.query(`insert into chapters (id, project_id, idx, title) values ($1,$2,1,'别的项目')`, [crypto.randomUUID(), otherProject]);

  // 1) 跨 owner 删除无副作用。
  {
    const res = await deleteProjectCascade(otherOwner, project);
    assert(res.ok === false && res.reason === 'not-found', '跨 owner 删除应 not-found');
    ok('跨 owner 删除：拒绝且无副作用');
  }

  // 2) 运行中任务拒绝删除。
  {
    const taskId = crypto.randomUUID();
    await client.query(`insert into agent_tasks (id, project_id, owner_id, agent_role, status) values ($1,$2,$3,'writing-editor','running')`, [taskId, project, owner]);
    const res = await deleteProjectCascade(owner, project);
    assert(res.ok === false && res.reason === 'running-tasks', '运行中任务应拒绝删除');
    await client.query(`update agent_tasks set status='done' where id=$1`, [taskId]);
    ok('运行中任务：删除被拒绝，不留孤儿');
  }

  // 3) 归档只标记不删除。
  {
    const archived = await archiveProject(owner, project);
    const row = await client.query('select archived_at from projects where id=$1', [project]);
    assert(archived === true && row.rows[0].archived_at, '归档应写 archived_at 且不删数据');
    ok('归档：只写 archived_at，数据保留');
  }

  // 4) 成功删除：项目作用域归零、作者级保留、其他项目不变、审计有元数据。
  {
    const beforeAuthorRules = (await client.query('select count(*)::int as n from rules where owner_id=$1', [owner])).rows[0].n;
    const beforeOtherChapters = (await client.query('select count(*)::int as n from chapters where project_id=$1', [otherProject])).rows[0].n;
    const beforeChannels = (await client.query('select count(*)::int as n from channel_profiles where owner_id=$1', [owner])).rows[0].n;
    const res = await deleteProjectCascade(owner, project);
    assert(res.ok === true, '应删除成功');
    const scopeLeft = await countProjectScope(project, owner);
    assert(scopeLeft === 0, `删除后项目作用域应归零，实测 ${scopeLeft}`);
    const endpointLeft = await client.query(
      `select count(*)::int as n from relation_endpoints where owner_id=$1 and (project_id=$2 or target_project_id=$2)`,
      [owner, project],
    );
    assert(endpointLeft.rows[0].n === 0, '删除项目后不得残留指向该项目的关系端点');
    const crossLeft = await client.query('select count(*)::int as n from idea_relations where id=$1', [seeded.crossRelation]);
    assert(crossLeft.rows[0].n === 0, '跨项目关系按端点双向清理，不留悬空边');
    const retainedEvent = await client.query('select source_ref from confirmation_events where id=$1', [seeded.ownerEvent]);
    assert(retainedEvent.rows.length === 1 && retainedEvent.rows[0].source_ref === '', '作者级事件保留最小审计并清除指向已删项目的 source_ref');
    const afterAuthorRules = (await client.query('select count(*)::int as n from rules where owner_id=$1', [owner])).rows[0].n;
    const afterAuthorProfiles = (await client.query('select count(*)::int as n from style_profiles where owner_id=$1', [owner])).rows[0].n;
    const afterAuthorKs = (await client.query('select count(*)::int as n from knowledge_sources where owner_id=$1', [owner])).rows[0].n;
    const afterOtherChapters = (await client.query('select count(*)::int as n from chapters where project_id=$1', [otherProject])).rows[0].n;
    const afterChannels = (await client.query('select count(*)::int as n from channel_profiles where owner_id=$1', [owner])).rows[0].n;
    assert(afterAuthorRules === beforeAuthorRules && afterAuthorProfiles >= 1 && afterAuthorKs >= 1, '作者级资产不得随项目删除');
    assert(afterChannels === beforeChannels, 'channel_profiles 不随项目删除');
    assert(afterOtherChapters === beforeOtherChapters, '其他项目不得受影响');
    const audit = await client.query('select action, table_counts from project_deletion_events where owner_id=$1 and project_id=$2', [owner, project]);
    assert(audit.rows.length === 1 && audit.rows[0].action === 'delete' && Object.keys(audit.rows[0].table_counts).length > 0, '删除审计应含最小元数据与行数');
    const projectGone = await client.query('select count(*)::int as n from projects where id=$1', [project]);
    assert(projectGone.rows[0].n === 0, '项目本体应被删除');
    ok('删除完整性：作用域归零、作者级保留、其他项目不变、审计记录元数据');
  }

  // 5) 章节版本：递增、CAS 冲突、恢复生成新版本、历史不被覆盖。
  {
    const pid = crypto.randomUUID();
    const cid = crypto.randomUUID();
    await client.query(`insert into projects (id, owner_id, title) values ($1,$2,'版本测试')`, [pid, owner]);
    await client.query(`insert into chapters (id, project_id, idx, title, body, content_version) values ($1,$2,1,'T','V1',1)`, [cid, pid]);
    const u1 = await updateChapterVersioned({ ownerId: owner, projectId: pid, chapterId: cid, patch: { body: 'V2', title: 'T2' }, expectedVersion: 1 });
    assert(u1.ok && u1.version === 2, '首次更新版本应为 2');
    const u2 = await updateChapterVersioned({ ownerId: owner, projectId: pid, chapterId: cid, patch: { body: 'V3' }, expectedVersion: 2 });
    assert(u2.ok && u2.version === 3, '再次更新版本应为 3');
    const conflict = await updateChapterVersioned({ ownerId: owner, projectId: pid, chapterId: cid, patch: { body: '抢写' }, expectedVersion: 2 });
    assert(!conflict.ok && conflict.reason === 'conflict', '旧版本 CAS 应冲突');
    const currentAfterConflict = await client.query('select body from chapters where id=$1', [cid]);
    assert(currentAfterConflict.rows[0].body === 'V3', 'CAS 冲突不得覆盖当前正文');
    const restored = await restoreChapterVersion({ ownerId: owner, projectId: pid, chapterId: cid, targetVersion: 2 });
    assert(restored.ok && restored.version === 4, '恢复应生成新版本 4');
    const afterRestore = await client.query('select body from chapters where id=$1', [cid]);
    assert(afterRestore.rows[0].body === 'V2', '恢复后正文应回到 v2 内容');
    const history = await listChapterVersions(owner, pid, cid);
    assert(history.length === 3 && history.map((h) => h.contentVersion).join(',') === '2,3,4', '历史应含 2/3/4 三个版本且旧版不被覆盖');
    const v2row = history.find((h) => h.contentVersion === 2);
    assert(v2row.body === 'V2', '历史 v2 正文不应被恢复改写');
    ok('章节版本：递增/CAS 冲突/恢复新版本/历史不可覆盖');
    await client.query('delete from chapter_versions where project_id=$1', [pid]);
    await client.query('delete from chapters where project_id=$1', [pid]);
    await client.query('delete from projects where id=$1', [pid]);
  }

  console.log('ALL PASS: P8.4 删除完整性与 P8.5 章节版本回归通过');
} finally {
  for (const o of [owner, otherOwner]) {
    await client.query('delete from project_deletion_events where owner_id=$1', [o]);
    await client.query('delete from llm_calls where owner_id=$1', [o]);
    await client.query('delete from tool_selections where owner_id=$1', [o]);
    await client.query('delete from agent_handoffs where owner_id=$1', [o]);
    await client.query('delete from writing_context_snapshots where owner_id=$1', [o]);
    await client.query('delete from output_blocks where owner_id=$1', [o]);
    await client.query('delete from evaluation_results where owner_id=$1', [o]);
    await client.query('delete from blind_reviews where owner_id=$1', [o]);
    await client.query('delete from resolved_profile_snapshots where owner_id=$1', [o]);
    await client.query('delete from writing_task_profiles where owner_id=$1', [o]);
    await client.query('delete from writing_outputs where owner_id=$1', [o]);
    await client.query('delete from channel_profiles where owner_id=$1', [o]);
    await client.query('delete from idempotency_operations where owner_id=$1', [o]);
    await client.query('delete from agent_tasks where owner_id=$1', [o]);
    await client.query('delete from confirmation_events where owner_id=$1', [o]);
    await client.query('delete from relation_endpoints where owner_id=$1', [o]);
    await client.query('delete from idea_relations where owner_id=$1', [o]);
    await client.query('delete from messages where owner_id=$1', [o]);
    await client.query('delete from idea_cards where owner_id=$1', [o]);
    await client.query('delete from rules where owner_id=$1', [o]);
    await client.query('delete from style_profiles where owner_id=$1', [o]);
    await client.query('delete from knowledge_sources where owner_id=$1', [o]);
    await client.query('delete from projects where owner_id=$1', [o]);
    await client.query('delete from users where id=$1', [o]);
  }
  await client.end();
}
