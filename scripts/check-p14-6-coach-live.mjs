/**
 * P14.6 思想教练真实模型冒烟（不注入 fetch，走真实 pinnedFetch）。
 * 只验证「真实模型能生成带来源的可验证问题」，不打印 Key / 完整正文。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim().replace(/^["']|["']$/g, '');
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
const sessionSecret = envText.match(/^SESSION_SECRET=(.*)$/m)?.[1]?.trim().replace(/^["']|["']$/g, '');
if (sessionSecret) process.env.SESSION_SECRET = sessionSecret;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const { resolveOwnerConfig } = await import('../lib/repo/llm-settings.ts');
const { applyInterviewControl } = await import('../lib/agent/interview-control.ts');
const { buildWritingContext } = await import('../lib/agent/writing-context.ts');
const { addIdeaCard } = await import('../lib/repo/conversation.ts');
const { listLlmCalls } = await import('../lib/repo/agent-context.ts');

let failed = 0;
const assert = (cond, label, detail = '') => {
  if (cond) console.log(`PASS: ${label}${detail ? ` — ${detail}` : ''}`);
  else { failed += 1; console.error(`FAIL: ${label}${detail ? ` — ${detail}` : ''}`); }
};

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const project = crypto.randomUUID();

try {
  await client.connect();
  const { rows } = await client.query('SELECT owner_id FROM llm_settings LIMIT 1');
  if (rows.length === 0) {
    console.log('SKIP: 本机没有自备模型配置，跳过真实模型冒烟');
  } else {
    const config = await resolveOwnerConfig(rows[0].owner_id);
    assert(config !== null && config.apiKey.length > 0, '解密得到真实模型配置', `${config?.provider}/${config?.model}`);

    await client.query('insert into users (id, name, created_at) values ($1,$2,now()) on conflict do nothing', [owner, 'P14.6 教练冒烟']);
    await client.query(
      `insert into projects (id, owner_id, title, premise, reader, promise, model_type, framework_name, framework_parts, boundary, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())`,
      [project, owner, 'P14.6 真实教练冒烟', '所有企业采购 AI 工具都一定会真正落地', '编辑', '提醒流程', '方法', '恢复术', JSON.stringify(['案例']), '不编造'],
    );
    const card = await addIdeaCard({
      ownerId: owner, projectId: project, tag: 'assumption',
      content: '所有企业采购 AI 工具都一定会真正落地', source: 'user', sourceRef: 'p14-6-live-seed',
    });
    const ctx = await buildWritingContext({ ownerId: owner, projectId: project, stage: 'capture' });

    const result = await applyInterviewControl({
      ownerId: owner, projectId: project, action: 'start_interview',
      context: ctx, config, turnId: crypto.randomUUID(),
    });
    assert(result.modelStatus === 'model', '思想教练走真实模型（非模板/非降级）', `modelStatus=${result.modelStatus}`);
    assert(result.question?.questionSource === 'ai', '问题标记为 ai，来源真实', `gap=${result.question?.gapType ?? '-'}`);
    assert(result.question?.evidenceRefs.some((r) => r.id === card.id), '引用指向当前项目真实素材');
    assert(result.text.includes(result.question?.text ?? '\u0000'), '输出正文就是模型问题本身');

    const calls = await listLlmCalls(owner, project, 'coach-question');
    const dump = JSON.stringify(calls);
    assert(calls.some((c) => c.status === 'success' && c.agentRole === 'thought-coach'), '真实调用写入成功审计');
    assert(!dump.includes(config.apiKey) && !dump.includes('sk-'), '审计未写入疑似密钥文本');
  }

  console.log(failed === 0 ? '\nALL PASS: 思想教练真实模型冒烟通过' : `\n${failed} FAIL`);
  if (failed > 0) process.exitCode = 1;
} catch (error) {
  console.error('FAIL: 真实模型冒烟异常', error);
  process.exitCode = 1;
} finally {
  for (const table of [
    'interview_turn_results', 'interview_questions', 'interview_sessions', 'llm_calls',
    'idea_cards', 'messages', 'projects',
  ]) {
    await client.query(`delete from ${table} where owner_id=$1`, [owner]).catch(() => undefined);
  }
  await client.query('delete from users where id=$1', [owner]).catch(() => undefined);
  await client.end();
}
