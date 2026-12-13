/**
 * P13.3 AI 轻量整理回归：三态分离、推断不冒充确认、整理不改原文、
 * 确定性不产生 LLM 费用、提案拒绝总分。真库、自清理。
 */
import { register } from 'node:module';
import pg from 'pg';

register('./ts-test-loader.mjs', import.meta.url);
const coach = await import('../lib/p13/coach.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

const proposal = coach.proposeCoach('为什么工具不能自动提高效率？我观察到团队用了新工具还是加班。');
assert(proposal.summary.length > 0 && proposal.summary.length <= 121, '摘要机械截断');
assert(proposal.suggestions.some((s) => s.basis === 'unconfirmed' && s.kind === 'open_question'), '问题推断标未确认');
assert(proposal.suggestions.every((s) => typeof s.sourceExcerpt === 'string' && s.sourceExcerpt.length > 0), '每条建议带来源摘录');
assert(proposal.suggestions.some((s) => s.basis === 'derived'), '存在对原文的机械归纳');
const withScore = coach.validateProposal({ summary: 'x', suggestions: [], score: 90 });
assert(!withScore.ok && withScore.reason.includes('总分'), '提案闸门拒绝总分');
const badBasis = coach.validateProposal({ summary: 'x', suggestions: [{ basis: 'author_confirmed', sourceExcerpt: 'y', text: 'z' }] });
assert(!badBasis.ok, '拒绝把推断标成作者确认');
ok('确定性整理：三态分离、来源摘录、拒总分、拒伪造确认态');

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const owner = crypto.randomUUID();
try {
  await client.query('INSERT INTO user_settings (owner_id, timezone) VALUES ($1,$2)', [owner, 'Asia/Shanghai']);
  const entries = await import('../lib/repo/daily-entries.ts');
  const dailyCoach = await import('../lib/repo/daily-coach.ts');
  const rawText = '为什么效率没提高？我观察到团队加班。';
  const entryResult = await entries.createDailyEntry(owner, { rawInput: rawText, requestKey: `c-${crypto.randomUUID()}` });
  const entry = entryResult.entry;

  const llmBefore = await client.query("select count(*)::int n from llm_calls where owner_id=$1", [owner]);
  const run = await dailyCoach.runDailyCoach(owner, entry.id);
  const llmAfter = await client.query("select count(*)::int n from llm_calls where owner_id=$1", [owner]);
  assert(llmAfter.rows[0].n === llmBefore.rows[0].n, '确定性整理不产生任何 LLM 调用');
  assert(run.runId && run.note.includes('不是模型生成'), '明确标注不是模型生成');

  const fresh = await entries.getDailyEntryDetail(owner, entry.id);
  assert(fresh.entry.rawInput === rawText && fresh.entry.currentText === rawText, '整理后原文完全不变');
  const runRow = await client.query('select source_kind, prompt_version, model_name from daily_entry_ai_runs where id=$1', [run.runId]);
  assert(runRow.rows[0].source_kind === 'deterministic' && runRow.rows[0].model_name === '', '运行记录标确定性且无模型名');

  // 作者采用类型：只改元数据，不碰原文
  if (run.proposal.suggestedType) {
    await dailyCoach.acceptSuggestedType(owner, entry.id, run.runId);
    const after = await entries.getDailyEntryDetail(owner, entry.id);
    assert(after.entry.rawInput === rawText && after.entry.entryType === run.proposal.suggestedType, '采用类型只改元数据不改原文');
  }
  ok('真库整理：原文不变、零 LLM 费用、确定性可追溯、确认只改元数据');
} finally {
  await client.query('delete from daily_entry_ai_runs where owner_id=$1', [owner]);
  await client.query('delete from habit_activities where owner_id=$1', [owner]);
  await client.query('delete from daily_entries where owner_id=$1', [owner]);
  await client.query('delete from user_settings where owner_id=$1', [owner]);
  await client.end();
}

console.log(`\nP13.3 AI 整理回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
