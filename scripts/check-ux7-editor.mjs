/**
 * UX-7.3 编辑器状态与草稿安全回归：
 * - 保存状态机纯函数（dirty/saving/saved/error 互斥、失败不更新时间、离开提醒）；
 * - 真调仓储：服务端幂等采纳（重复/并发只追加一次）、跨章串稿拒绝、
 *   未分配草稿显式指派、归属校验、采纳记录持久化；
 * - 章节页按 target_chapter_id 过滤的静态接线断言。
 * 临时数据真写 Postgres 并测后清理；不注入真实外部服务。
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
  reduceSave, saveLabel, needsLeaveWarning, INITIAL_SAVE_VIEW,
} = await import('../lib/editor-save.ts');
const { adoptDraftToChapter, listAdoptedIdsForMessages } = await import('../lib/repo/drafts.ts');
const { getChapter } = await import('../lib/repo/writing.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

// ---- 1) 保存状态机 ----
let v = INITIAL_SAVE_VIEW;
assert(v.state === 'dirty', '初始为 dirty');
v = reduceSave(v, { type: 'save-start' });
assert(v.state === 'saving', '开始保存进入 saving');
v = reduceSave(v, { type: 'save-ok', at: '12:34' });
assert(v.state === 'saved' && v.savedAt === '12:34', '成功才 saved 并更新时间');
v = reduceSave(v, { type: 'edit' });
assert(v.state === 'dirty' && v.savedAt === '12:34', '编辑后旧 saved 失效进入 dirty');
v = reduceSave(v, { type: 'save-start' });
v = reduceSave(v, { type: 'save-fail', reason: '网络错误' });
assert(v.state === 'error' && v.error === '网络错误' && v.savedAt === '12:34', '失败进 error 且不更新时间');
assert(saveLabel(v).includes('保存失败'), 'error 文案明确失败');
assert(needsLeaveWarning(v.state) && !needsLeaveWarning('saved'), '未保存状态离开需提醒');
ok('保存状态机四态互斥、失败不更新时间、离开提醒');

// ---- 2) 真调仓储：幂等采纳 ----
const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const other = crypto.randomUUID();
const project = crypto.randomUUID();
const ch1 = crypto.randomUUID();
const ch2 = crypto.randomUUID();
const draftMsg = crypto.randomUUID();
const unassignedMsg = crypto.randomUUID();

try {
  await client.connect();
  for (const o of [owner, other]) await client.query('insert into users (id, created_at) values ($1, now())', [o]);
  await client.query(
    'insert into projects (id, owner_id, title, created_at, updated_at) values ($1,$2,$3,now(),now())',
    [project, owner, 'UX-7.3 草稿安全'],
  );
  for (const [cid, idx] of [[ch1, 1], [ch2, 2]]) {
    await client.query(
      'insert into chapters (id, project_id, idx, title, claim, body, gap) values ($1,$2,$3,$4,$5,$6,$7)',
      [cid, project, idx, `第${idx}章`, '要点', '正文原文', '缺口'],
    );
  }
  for (const [mid, target] of [[draftMsg, ch1], [unassignedMsg, null]]) {
    await client.query(
      `insert into messages (id, project_id, owner_id, role, source, agent_role, content, trace, target_chapter_id, created_at)
       values ($1,$2,$3,'agent','ai','writing-editor',$4,$5,$6,now())`,
      [mid, project, owner, '这是一段可溯源的草稿正文。', JSON.stringify(['src-1']), target],
    );
  }

  // 重复采纳：第二次 already=true，正文不重复追加。
  const first = await adoptDraftToChapter({
    ownerId: owner, projectId: project, chapterId: ch1, messageId: draftMsg, dedupeKey: 'req-1',
  });
  const again = await adoptDraftToChapter({
    ownerId: owner, projectId: project, chapterId: ch1, messageId: draftMsg, dedupeKey: 'req-1',
  });
  assert(first.ok && first.body.includes('这是一段可溯源的草稿正文。'), '首次采纳追加正文');
  assert(again.ok && again.already === true && !again.body.includes('草稿正文。\n\n这是一段'), '重复采纳不重复追加');
  ok('服务端幂等采纳：重复请求只追加一次');

  // 并发采纳：Promise.all 下也只有一个追加。
  const concurrent = await Promise.all([
    adoptDraftToChapter({ ownerId: owner, projectId: project, chapterId: ch2, messageId: unassignedMsg, dedupeKey: 'c-1' }),
    adoptDraftToChapter({ ownerId: owner, projectId: project, chapterId: ch2, messageId: unassignedMsg, dedupeKey: 'c-2' }),
  ]);
  assert(concurrent.every((r) => r.ok), '并发采纳都返回成功');
  assert(concurrent.filter((r) => !r.already).length === 1, '并发只有一个真正追加');
  const ch2Row = await getChapter(owner, ch2);
  const occurrences = (ch2Row?.chapter.body.match(/这是一段可溯源的草稿正文。/g) ?? []).length;
  assert(occurrences === 1, '并发后正文只有一条草稿');
  ok('并发采纳唯一键兜底，正文不重复');

  // 已采纳状态持久化：刷新后读得到。
  const adopted = await listAdoptedIdsForMessages(owner, project, ch2, [unassignedMsg, draftMsg]);
  assert(adopted.includes(unassignedMsg) && !adopted.includes(draftMsg), '采纳记录按章节持久化');
  ok('采纳状态服务端持久化（刷新仍禁用）');

  // 跨章串稿：已归属 ch1 的草稿不能在 ch2 采纳。
  const cross = await adoptDraftToChapter({
    ownerId: owner, projectId: project, chapterId: ch2, messageId: draftMsg,
  });
  assert(!cross.ok && cross.reason.includes('其他章节'), '已归属其他章节的草稿被拒');
  // 跨 owner 被拒。
  const crossOwner = await adoptDraftToChapter({
    ownerId: other, projectId: project, chapterId: ch1, messageId: draftMsg,
  });
  assert(!crossOwner.ok, '跨 owner 采纳被拒');
  ok('跨章串稿与跨 owner 采纳被拒');

  // ---- 3) 静态接线断言 ----
  const page = readFileSync(path.resolve('app/studio/[id]/chapter/[chapterId]/page.tsx'), 'utf8');
  const editor = readFileSync(path.resolve('components/features/ChapterEditor.tsx'), 'utf8');
  const draftsRepo = readFileSync(path.resolve('lib/repo/drafts.ts'), 'utf8');
  assert(/targetChapterId === chapterId/.test(page) && /targetChapterId === null/.test(page), '页面按章节归属分流草稿');
  assert(/unassignedDrafts/.test(page) && /listAdoptedIdsForMessages/.test(page), '未分配草稿与已采纳状态由服务端传入');
  assert(/adoptDraftAction\(/.test(editor) && !/appendDraftToBody/.test(editor), '采纳走服务端 action，不在客户端直接改正文');
  assert(/beforeunload/.test(editor) && /needsLeaveWarning/.test(editor), '离开页面保护未保存内容');
  assert(/data-save-state=\{save\.state\}/.test(editor) && /saveLabel\(save\)/.test(editor), '编辑器显示四态保存状态');
  assert(/onBeforeUnload|persist\(\)/.test(editor) && /reduceSave/.test(editor), '保存走统一状态机');
  assert(/db\.transaction/.test(draftsRepo) && /onConflictDoNothing/.test(draftsRepo), '采纳记录与正文同事务且唯一键幂等');
  ok('编辑器与页面接线静态断言');

  console.log('check:ux7-editor 全部通过');
} finally {
  for (const table of [
    'draft_adoptions', 'agent_tasks', 'messages', 'project_revisions', 'interviews', 'audits',
    'project_rules', 'rule_judgments',
  ]) {
    await client.query(`delete from ${table} where project_id = $1`, [project]);
  }
  await client.query('delete from chapters where project_id = $1', [project]);
  await client.query('delete from projects where id = $1', [project]);
  for (const id of [owner, other]) await client.query('delete from users where id = $1', [id]);
  await client.end();
}
