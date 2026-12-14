/**
 * P14.7 真实模型多样本采集：4 个有真实前序素材的固定 Fixture，
 * 每例跑「开始采访 → 换个问题」两轮，输出脱敏样本供 docs/P14-COACH-QUALITY-EVALUATION.md 人工评分。
 * 不打印 Key、不落明文到文件；样本只在标准输出展示（问题文本为作者可见内容）。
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

const fixtures = [
  {
    name: 'F1 企业 AI 落地',
    premise: '企业采购 AI 工具不等于真正落地，因为员工没有改变工作流程',
    reader: '准备采购 AI 工具的企业管理者',
    seeds: [{ tag: 'mechanism', content: '企业采购 AI 工具不等于真正落地，因为员工没有改变工作流程' }],
  },
  {
    name: 'F2 会议时长',
    premise: '大多数会议超过四十分钟还没有结论，是因为没有人负责收敛',
    reader: '每周主持三次以上会议的中层管理者',
    seeds: [
      { tag: 'mechanism', content: '会议拖长是因为没人负责在关键分歧处收敛' },
      { tag: 'experience', content: '我见过一场会，讨论了两小时也没有指定谁拍板' },
    ],
  },
  {
    name: 'F3 观点冲突',
    premise: '我主张写作要先有结构再填素材，但也见过先写再整理反而更快的作者',
    reader: '持续写作的内容创作者',
    seeds: [
      { tag: 'claim', content: '我认为写作应该先搭结构再补素材，否则容易散' },
      { tag: 'counterexample', content: '但我认识一位作者先写完整草稿再重排，产出反而更快' },
    ],
  },
  {
    name: 'F4 证据缺口',
    premise: '小团队比大团队更适合做深度内容，因为沟通成本低、观点更统一',
    reader: '内容团队负责人',
    seeds: [{ tag: 'assumption', content: '小团队沟通成本低，所以更容易做出观点统一的内容' }],
  },
];

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const createdProjects = [];

try {
  await client.connect();
  const { rows } = await client.query('SELECT owner_id FROM llm_settings LIMIT 1');
  if (rows.length === 0) { console.log('SKIP: 无自备模型配置'); process.exit(0); }
  const config = await resolveOwnerConfig(rows[0].owner_id);
  await client.query('insert into users (id, name, created_at) values ($1,$2,now()) on conflict do nothing', [owner, 'P14.7 多样本评审']);

  const samples = [];
  for (const [idx, fixture] of fixtures.entries()) {
    const project = crypto.randomUUID();
    createdProjects.push(project);
    await client.query(
      `insert into projects (id, owner_id, title, premise, reader, promise, model_type, framework_name, framework_parts, boundary, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())`,
      [project, owner, `P14.7 ${fixture.name}`, fixture.premise, fixture.reader, '提供可核对的观点素材', '方法', '恢复术', JSON.stringify(['案例']), '不编造'],
    );
    const cardIds = [];
    for (const seed of fixture.seeds) {
      const card = await addIdeaCard({
        ownerId: owner, projectId: project, tag: seed.tag,
        content: seed.content, source: 'user', sourceRef: `p14-7-${idx}`,
      });
      cardIds.push(card.id);
    }

    const first = await runTurn({
      ownerId: owner, projectId: project, text: '再问我一些问题帮助我把这个主题积攒更多素材', config,
    });
    const view1 = await getActiveInterview(owner, project, { type: 'project' });
    const second = await runTurn({ ownerId: owner, projectId: project, text: '换个问题', config });
    const view2 = await getActiveInterview(owner, project, { type: 'project' });

    const take = (view, turn) => {
      const q = view?.questions.at(-1);
      return {
        modelStatus: turn.coachModelStatus ?? null,
        modelReason: turn.coachModelReason ?? null,
        createdCandidates: turn.addedIdeas.length,
        question: q?.text ?? null,
        gapType: q?.gapType ?? null,
        sourceKind: q?.sourceKind ?? null,
        evidenceRefs: (q?.evidenceRefs ?? []).map((r) => ({ type: r.type, id: r.id, excerpt: r.excerpt })),
        hasRealSource: (q?.evidenceRefs ?? []).some((r) => cardIds.includes(r.id)),
      };
    };
    samples.push({ fixture: fixture.name, first: take(view1, first), second: take(view2, second) });
  }
  console.log(JSON.stringify(samples, null, 2));
} catch (error) {
  console.error('FAIL: 多样本采集异常', error);
  process.exitCode = 1;
} finally {
  for (const project of createdProjects) {
    for (const table of ['interview_turn_results', 'interview_questions', 'interview_sessions', 'llm_calls', 'idea_cards', 'messages']) {
      await client.query(`delete from ${table} where project_id=$1`, [project]).catch(() => undefined);
    }
  }
  await client.query('delete from projects where owner_id=$1', [owner]).catch(() => undefined);
  await client.query('delete from users where id=$1', [owner]).catch(() => undefined);
  await client.end();
}
