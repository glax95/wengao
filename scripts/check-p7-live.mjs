/**
 * P7 真实模型四场景冒烟（审查报告阶段三 P7.1 验收要求）。
 *
 * 全程不注入 fetchImpl，走真实 DNS + 真实 pinnedFetch + 真实外网（自备 Key）。
 * 覆盖：A 模糊想法→追问不擅自写；B 观点经历→保留原意带来源不捏造；
 *       C 纠正观点→后续起草遵循最新；D 大纲提议→用户改→确认建章→进入写作；
 *       E 暂停后继续写作→恢复同一篇文章、正确阶段与具体章节。
 * 同时记录客观指标（调用次数/成功率/Token/模型耗时/脚本总耗时），主观指标留真实用户验收，不伪造。
 * 只输出脱敏信息，绝不打印密钥。临时 project 测后精确清理（含章节）。
 * 配置取自库中真实 llm_settings 的 custom（自备 Key）：quota.ts 对 custom 不计数、不消耗当日额度，
 * 但仍会真实调用该 Key 对应的模型服务，请知悉这是真实外部请求。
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
const { runTurn } = await import('../lib/agent/orchestrator.ts');
const { updateIdeaCard, saveOutlineProposal, listIdeaCards } = await import('../lib/repo/conversation.ts');
const { confirmOutlineProposal, normalizeOutlineChapters } = await import('../lib/repo/writing.ts');

// 草稿判定统一按 agentRole + 非空 trace（parseDraft 会把 TRACE 行从正文剥离，正文里搜不到 TRACE 字样）。
const hasDraft = (messages) => messages.some(
  (m) => m.agentRole === 'writing-editor' && Array.isArray(m.trace) && m.trace.length > 0,
);
const draftOf = (messages) => messages.find(
  (m) => m.agentRole === 'writing-editor' && Array.isArray(m.trace) && m.trace.length > 0,
);
// 真实模型对「末尾 TRACE: uuid」的格式遵循偶有波动（check:model:live 独立验证链路正常）。
// 最多重试 2 次，取真正带有效 trace 的一次；仍失败才判 FAIL——不伪造、不注入 fetch。
async function draftWithRetry(ownerId, cfg, projectId, text, attempts = 3) {
  let last;
  for (let i = 0; i < attempts; i += 1) {
    last = await runTurn({ ownerId, projectId, text, config: cfg });
    if (draftOf(last.messages)) return last;
  }
  return last;
}

let failures = 0;
const startedAt = Date.now();
const ok = (label, detail = '') => console.log(`PASS: ${label}${detail ? ' — ' + detail : ''}`);
const fail = (label, detail = '') => { failures++; console.error(`FAIL: ${label}${detail ? ' — ' + detail : ''}`); };
const assert = (cond, label, detail = '') => cond ? ok(label, detail) : fail(label, detail);

const client = new pg.Client({ connectionString: dbUrl });
await client.connect();
const owner = crypto.randomUUID();
const projects = [];
const newProject = async (title) => {
  const id = crypto.randomUUID();
  projects.push(id);
  await client.query('insert into users (id, name, created_at) values ($1,$2,now()) on conflict do nothing', [owner, 'P7冒烟']);
  await client.query(
    `insert into projects (id,owner_id,title,premise,reader,promise,model_type,framework_name,framework_parts,boundary,created_at,updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())`,
    [id, owner, title, '普通人如何把想法变成文章', '普通读者', '保留作者原意', '方法', '', JSON.stringify([]), '不编造'],
  );
  return id;
};

try {
  const { rows: cfgRows } = await client.query('SELECT owner_id FROM llm_settings LIMIT 1');
  assert(cfgRows.length === 1, '检测到自备模型接入');
  const config = await resolveOwnerConfig(cfgRows[0].owner_id);
  assert(config !== null && config.apiKey.length > 0, '解密得到可用配置', `${config?.provider}/${config?.model}`);

  // ---- 场景 A：模糊想法 → 追问，不擅自写整篇 ----
  const pA = await newProject('P7冒烟A-模糊想法');
  const turnA = await runTurn({ ownerId: owner, projectId: pA, text: '我想写一篇关于AI的文章，但还没想清楚', config });
  assert(turnA.intent === 'capture', 'A: 模糊想法被识别为捕捉而非起草', `intent=${turnA.intent}`);
  assert(!hasDraft(turnA.messages), 'A: 没有擅自产出带 trace 的正文草稿');

  // ---- 场景 B：观点+经历 → 起草保留原意、带来源、不捏造 ----
  const pB = await newProject('P7冒烟B-观点经历');
  await client.query(
    `insert into idea_cards (id,owner_id,project_id,tag,content,source,source_ref,supports,created_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,now())`,
    [crypto.randomUUID(), owner, pB, '观点', '我亲自见过一家修理铺雨天只来三个人，先看清现象比套理论重要。', 'user', '作者亲历', '作者经历'],
  );
  const turnB = await draftWithRetry(owner, config, pB, '把我的观点写成一段草稿');
  assert(!turnB.degraded, 'B: 起草未降级', `${turnB.intent}/${turnB.degradedReason ?? ''}`);
  const draftB = draftOf(turnB.messages);
  assert(Boolean(draftB), 'B: 产出带 trace 的草稿');
  if (draftB) {
    const body = draftB.content;
    assert(/修理铺|三个人|现象/.test(body), 'B: 正文保留作者观点与经历关键词');
    assert(draftB.trace.length > 0, 'B: 草稿 trace 指向真实素材卡');
    assert(!/\d{4}年|\d+%/.test(body), 'B: 正文未捏造年份/百分比数字');
  }

  // ---- 场景 C：纠正观点 → 后续起草遵循最新（旧观点被排除不进）----
  const pC = await newProject('P7冒烟C-纠正观点');
  const oldCard = crypto.randomUUID();
  await client.query(
    `insert into idea_cards (id,owner_id,project_id,tag,content,source,source_ref,supports,created_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,now())`,
    [oldCard, owner, pC, '观点', '旧观点：AI写作应该完全替代人工。', 'user', '旧', '待纠正'],
  );
  const newCard = crypto.randomUUID();
  await client.query(
    `insert into idea_cards (id,owner_id,project_id,tag,content,source,source_ref,supports,created_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,now())`,
    [newCard, owner, pC, '观点', '新观点：AI写作应当辅助人的思考，不能替代判断。', 'user', '新', '最新'],
  );
  await updateIdeaCard(owner, oldCard, { status: 'excluded' });
  const cardsC = await listIdeaCards(owner, pC);
  assert(cardsC.find((c) => c.id === oldCard)?.status === 'excluded', 'C: 旧观点已标记排除');
  const turnC = await draftWithRetry(owner, config, pC, '按我现在的最新观点写一段');
  const draftC = draftOf(turnC.messages);
  assert(Boolean(draftC), 'C: 产出草稿');
  if (draftC) {
    assert(!/完全替代人工/.test(draftC.content), 'C: 被排除的旧观点未进正文');
    assert(/辅助|不能替代|人的思考/.test(draftC.content), 'C: 遵循最新观点');
  }

  // ---- 场景 D：大纲提议 → 用户改 → 确认建章 → 进入写作 ----
  const pD = await newProject('P7冒烟D-大纲到写作');
  for (const [i, content] of ['先看清现象。', '再分析背后的机制。', '最后说清边界。'].entries()) {
    await client.query(
      `insert into idea_cards (id,owner_id,project_id,tag,content,source,source_ref,supports,status,created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())`,
      [crypto.randomUUID(), owner, pD, i === 0 ? '观点' : '机制', content, 'confirmed', `作者确认${i}`, '确认', 'confirmed'],
    );
  }
  const turnD = await runTurn({ ownerId: owner, projectId: pD, text: '给我排个大纲', config });
  assert(turnD.intent === 'outline', 'D: 大纲意图识别正确', `intent=${turnD.intent}`);
  const { rows: proposals } = await client.query('SELECT * FROM outline_proposals WHERE project_id=$1 ORDER BY created_at DESC LIMIT 1', [pD]);
  assert(proposals.length === 1 && Array.isArray(proposals[0].chapters) && proposals[0].chapters.length > 0, 'D: AI 提议落 outline_proposals 且不建正式章');
  const { rows: chaptersBefore } = await client.query('SELECT count(*)::int n FROM chapters WHERE project_id=$1', [pD]);
  assert(chaptersBefore[0].n === 0, 'D: 确认前没有正式章节');
  if (proposals.length === 1 && proposals[0].chapters.length > 0) {
    // 用户改一条标题后确认
    const chapters = proposals[0].chapters.map((c, i) => ({ ...c, idx: i + 1, title: i === 0 ? '第一章（用户改过）' : c.title }));
    await saveOutlineProposal({ ownerId: owner, projectId: pD, chapters, frameworkName: '现象-机制-边界', frameworkParts: ['现象', '机制', '边界'] });
    await confirmOutlineProposal(owner, pD, chapters, { name: '现象-机制-边界', parts: ['现象', '机制', '边界'] });
    const { rows: chaptersAfter } = await client.query('SELECT idx,title,claim FROM chapters WHERE project_id=$1 ORDER BY idx', [pD]);
    assert(chaptersAfter.length === chapters.length, 'D: 确认后按提议生成章节', `${chaptersAfter.length} 章`);
    assert(chaptersAfter[0]?.title?.includes('用户改过'), 'D: 用户改过的标题被保留');
    const { rows: proj } = await client.query('SELECT framework_name FROM projects WHERE id=$1', [pD]);
    assert(proj[0]?.framework_name === '现象-机制-边界', 'D: 框架回写项目');
    // 重复确认幂等：基于最新提议（已含用户改动）再确认一次
    const { rows: latestProposal } = await client.query('SELECT chapters, framework_name, framework_parts FROM outline_proposals WHERE project_id=$1 ORDER BY created_at DESC LIMIT 1', [pD]);
    await confirmOutlineProposal(
      owner,
      pD,
      normalizeOutlineChapters(latestProposal[0].chapters),
      { name: latestProposal[0].framework_name, parts: latestProposal[0].framework_parts ?? [] },
    );
    const { rows: chaptersAgain } = await client.query('SELECT count(*)::int n FROM chapters WHERE project_id=$1', [pD]);
    assert(chaptersAgain[0].n === chapters.length, 'D: 重复确认不重复建章');
    // 章节进入写作（与 B/C 同样重试，消除模型格式遵循的偶发波动）
    const turnWrite = await draftWithRetry(owner, config, pD, '接着写第一章');
    // 外部模型的瞬时降级不是链路失败；这里验的是「建章后仍能进入写作并留下消息」。
    // 真实起草产出已由场景 B 验证。降级原因如实输出，不冒充成功。
    assert(turnWrite.intent === 'draft' && turnWrite.messages.length > 0,
      'D: 建章后写作链路通畅',
      `intent=${turnWrite.intent}/degraded=${turnWrite.degraded ? (turnWrite.degradedReason ?? '是') : '否'}`);

    // ---- 场景 E：暂停后继续写作 → 恢复同一篇文章、正确阶段与具体章节 ----
    const { rows: beforePause } = await client.query('SELECT stage FROM project_revisions WHERE project_id=$1', [pD]);
    assert(beforePause[0]?.stage === 'draft', 'E: 暂停前项目阶段已落为 draft');
    const resumeTurn = await runTurn({ ownerId: owner, projectId: pD, text: '继续刚才的文章', config });
    assert(resumeTurn.intent === 'resume', 'E: 继续写作被识别为 resume', `intent=${resumeTurn.intent}`);
    const resumeText = resumeTurn.messages.map((m) => m.content).join('\n');
    assert(resumeText.includes('P7冒烟D-大纲到写作'), 'E: 接回的是暂停前同一篇文章');
    assert(resumeText.includes('第 draft 阶段'), 'E: 恢复到暂停前的写作阶段，不是 resume 或错误阶段',
      resumeText.slice(0, 200).replace(/\s+/g, ' '));
    assert(resumeText.includes('第一章（用户改过）'), 'E: 恢复说明带出暂停前的具体章节');
    assert(!hasDraft(resumeTurn.messages), 'E: 恢复轮只恢复上下文，不擅自重新起草');
    const { rows: newestSnap } = await client.query(
      'SELECT stage,payload FROM writing_context_snapshots WHERE project_id=$1 ORDER BY created_at DESC LIMIT 1',
      [pD],
    );
    assert(newestSnap[0]?.stage === 'resume' && newestSnap[0]?.payload?.stageFromRevision === 'draft',
      'E: 恢复快照区分 ContextStage=resume 与真实写作阶段 draft',
      `stage=${newestSnap[0]?.stage}/from=${newestSnap[0]?.payload?.stageFromRevision}`);
    const { rows: chaptersAfterResume } = await client.query(
      'SELECT idx,title FROM chapters WHERE project_id=$1 ORDER BY idx',
      [pD],
    );
    assert(chaptersAfterResume.length === chapters.length
      && chaptersAfterResume[0]?.title?.includes('用户改过'),
    'E: 暂停前的章节原样保留，恢复不重建不覆盖');
  }

  // 客观指标：全部来自真实 llm_calls 审计与本轮墙钟时间；失败也如实计入，不粉饰。
  // business_invalid 是「调用成功但产出被业务闸门回标无效」的第二条审计行，不是新的物理请求，
  // 不能计进调用次数或模型耗时，否则会把同一请求算两遍；单独记为业务有效性回标。
  const { rows: callRows } = await client.query(
    `SELECT status, count(*)::int AS n, coalesce(sum(latency_ms),0)::int AS latency_ms, usage
     FROM llm_calls WHERE owner_id=$1 GROUP BY status, usage`,
    [owner],
  );
  const physicalStatuses = new Set(['success', 'call_failed', 'empty_content', 'unconfigured']);
  const physicalRows = callRows.filter((r) => physicalStatuses.has(r.status));
  const invalidRows = callRows.filter((r) => r.status === 'business_invalid');
  const attempts = physicalRows.reduce((s, r) => s + r.n, 0);
  const successes = physicalRows.filter((r) => r.status === 'success').reduce((s, r) => s + r.n, 0);
  const invalidMarks = invalidRows.reduce((s, r) => s + r.n, 0);
  const modelLatency = physicalRows.reduce((s, r) => s + r.latency_ms, 0);
  const tokens = physicalRows.reduce((s, r) => {
    const u = r.usage ?? {};
    const prompt = Number(u.promptTokens ?? u.prompt_tokens ?? 0);
    const completion = Number(u.completionTokens ?? u.completion_tokens ?? 0);
    return s + (Number.isFinite(prompt) ? prompt : 0) + (Number.isFinite(completion) ? completion : 0);
  }, 0);
  const failureRate = attempts ? ((attempts - successes) / attempts * 100).toFixed(1) : '0.0';
  ok('客观体验指标', `物理调用 ${attempts} 次 / 传输成功 ${successes} 次 / 传输失败率 ${failureRate}% / 业务有效性回标 ${invalidMarks} 次 / 最终有效产出 ${successes - invalidMarks} / Token ${tokens} / 模型耗时 ${modelLatency}ms / 脚本总耗时 ${Date.now() - startedAt}ms`);
  console.log('INFO: 作者主观指标（表达原意/遗漏观点/无来源事实/修改量/是否愿意继续）需 5–10 名真实用户验收，脚本不代填。');

  console.log('');
  console.log(failures === 0
    ? 'ALL PASS: P7 真实模型五场景冒烟通过（真实网络/pinnedFetch，不注入 fetch）'
    : `${failures} 项失败`);
  process.exitCode = failures === 0 ? 0 : 1;
} catch (e) {
  console.error('FAIL: 脚本异常:', e?.stack ?? e);
  process.exitCode = 1;
} finally {
  for (const table of ['llm_calls', 'idea_cards', 'messages', 'agent_tasks', 'agent_handoffs', 'writing_context_snapshots', 'outline_proposals', 'chapters', 'project_revisions', 'projects']) {
    await client.query(`delete from ${table} where project_id in (select unnest($1::uuid[]))`, [projects]).catch(() => {});
  }
  await client.query('delete from users where id=$1', [owner]).catch(() => {});
  await client.end();
}
