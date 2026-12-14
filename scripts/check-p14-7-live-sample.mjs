/**
 * P14.7 真实模型固定案例抽样：用自备 Key 跑「开始采访 → 换个问题」两轮，
 * 输出脱敏样本供 docs/P14-COACH-QUALITY-EVALUATION.md 人工按固定标准评分。
 * 不打印 Key、不落明文到文件，样本只在标准输出展示（问题文本为作者可见内容）。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim().replace(/^["']|["']$/g, '');
process.env.DATABASE_URL = dbUrl;
const secret = envText.match(/^SESSION_SECRET=(.*)$/m)?.[1]?.trim().replace(/^["']|["']$/g, '');
if (secret) process.env.SESSION_SECRET = secret;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const { resolveOwnerConfig } = await import('../lib/repo/llm-settings.ts');
const { runTurn } = await import('../lib/agent/orchestrator.ts');
const { addIdeaCard } = await import('../lib/repo/conversation.ts');
const { getActiveInterview } = await import('../lib/repo/interview-sessions.ts');

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const project = crypto.randomUUID();

try {
  await client.connect();
  const { rows } = await client.query('SELECT owner_id FROM llm_settings LIMIT 1');
  if (rows.length === 0) { console.log('SKIP: 无自备模型配置'); process.exit(0); }
  const config = await resolveOwnerConfig(rows[0].owner_id);
  await client.query('insert into users (id, name, created_at) values ($1,$2,now()) on conflict do nothing', [owner, 'P14.7 真实抽样']);
  await client.query(
    `insert into projects (id, owner_id, title, premise, reader, promise, model_type, framework_name, framework_parts, boundary, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())`,
    [project, owner, 'P14.7 固定案例', '企业采购 AI 工具不等于真正落地，因为员工没有改变工作流程', '编辑', '提醒流程', '方法', '恢复术', JSON.stringify(['案例']), '不编造'],
  );
  const card = await addIdeaCard({
    ownerId: owner, projectId: project, tag: 'mechanism',
    content: '企业采购 AI 工具不等于真正落地，因为员工没有改变工作流程',
    source: 'user', sourceRef: 'p14-7-live-seed',
  });

  const first = await runTurn({
    ownerId: owner, projectId: project, text: '再问我一些问题帮助我把这个主题积攒更多素材', config,
  });
  const view1 = await getActiveInterview(owner, project, { type: 'project' });
  const second = await runTurn({ ownerId: owner, projectId: project, text: '换个问题', config });
  const view2 = await getActiveInterview(owner, project, { type: 'project' });

  const sample = (view, turn) => {
    const q = view?.questions.at(-1);
    return {
      model: config.model,
      primaryIntent: turn.intentResult?.primaryIntent ?? null,
      controlAction: turn.intentResult?.controlAction ?? null,
      createdCandidates: turn.addedIdeas.length,
      question: q?.text ?? null,
      gapType: q?.gapType ?? null,
      sourceKind: q?.sourceKind ?? null,
      modelStatus: turn.coachModelStatus ?? null,
      modelReason: turn.coachModelReason ?? null,
      evidenceRefs: (q?.evidenceRefs ?? []).map((r) => ({ type: r.type, id: r.id, excerpt: r.excerpt })),
      priorStatus: view?.questions.length > 1 ? view.questions[0].status : null,
      relatedSeed: q?.evidenceRefs.some((r) => r.id === card.id) ?? false,
    };
  };
  console.log(JSON.stringify({ first: sample(view1, first), second: sample(view2, second) }, null, 2));
} catch (error) {
  console.error('FAIL: 真实抽样异常', error);
  process.exitCode = 1;
} finally {
  for (const table of ['interview_turn_results', 'interview_questions', 'interview_sessions', 'llm_calls', 'idea_cards', 'messages', 'projects']) {
    await client.query(`delete from ${table} where owner_id=$1`, [owner]).catch(() => undefined);
  }
  await client.query('delete from users where id=$1', [owner]).catch(() => undefined);
  await client.end();
}
