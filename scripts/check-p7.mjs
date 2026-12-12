/**
 * P7 专项回归：真实仓储 + 真实引擎，随机 UUID 数据，测后清理。
 *
 * 覆盖：确认/排除写入路径与 owner 隔离；大纲从提议到确认建章的闭环与幂等；
 * 失败路径（空提议、零思想对象、批量中途失败整体回滚）；确认标签。
 * 不注入真实外部服务，不读写用户真实配置（只从 .env.local 取本机库连接）。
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
  addIdeaCard,
  listIdeaCards,
  updateIdeaCard,
  appendMessage,
  listMessages,
  saveOutlineProposal,
  listOutlineProposals,
} = await import('../lib/repo/conversation.ts');
const {
  getProject,
  getChapters,
  getLatestOutlineProposal,
  normalizeOutlineChapters,
  applyOutlineChapters,
  confirmOutlineProposal,
  updateChapter,
} = await import('../lib/repo/writing.ts');
const { handleOutline } = await import('../lib/agent/handlers.ts');
const { runTurn } = await import('../lib/agent/orchestrator.ts');
const { buildWritingContext, extractSignals, isBareConfirmation } = await import('../lib/agent/writing-context.ts');
const { SOURCE_LABELS } = await import('../lib/agent/types.ts');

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
const pA = crypto.randomUUID();
const pB = crypto.randomUUID();
const pC = crypto.randomUUID();
const pConfirm = crypto.randomUUID(); // 确认卡闭环
const pOrphan = crypto.randomUUID(); // 孤立「对」
const pBody = crypto.randomUUID(); // 有正文旧章保护
const pRef = crypto.randomUUID(); // sourceRef 覆盖校验
const projects = [pA, pB, pC, pConfirm, pOrphan, pBody, pRef];

try {
  await client.connect();
  for (const o of [owner, other]) {
    await client.query('insert into users (id, created_at) values ($1, now())', [o]);
  }
  for (const p of projects) {
    await client.query(
      'insert into projects (id, owner_id, title, framework_name, framework_parts, created_at, updated_at) values ($1,$2,$3,$4,$5,now(),now())',
      [p, owner, 'P7 测试稿', '旧框架', JSON.stringify(['甲', '乙'])],
    );
  }

  // 1) 确认标签与六类思想对象落库/读取；owner 隔离；status 影响起草过滤
  assert(SOURCE_LABELS.confirmed === '作者已确认', 'SOURCE_LABELS.confirmed 必须是「作者已确认」');
  const fact = await addIdeaCard({
    ownerId: owner, projectId: pA, tag: 'fact', content: '待验证事实：用户数未核',
    source: 'confirmed', objectType: 'fact', status: 'confirmed', confirmedRef: 'msg-1',
  });
  const userCard = await addIdeaCard({
    ownerId: owner, projectId: pA, tag: 'scene', content: '作者亲口：我在现场看到三个人',
    source: 'user', objectType: 'claim', status: 'pending',
  });
  const aiCard = await addIdeaCard({
    ownerId: owner, projectId: pA, tag: 'mechanism', content: 'AI 推断：可能是流程问题',
    source: 'ai', objectType: 'claim', status: 'pending',
  });
  const excluded = await addIdeaCard({
    ownerId: owner, projectId: pA, tag: 'evidence', content: '已排除的旧证据',
    source: 'user', objectType: 'evidence', status: 'excluded',
  });
  const legacy = await addIdeaCard({
    ownerId: owner, projectId: pA, tag: 'scene', content: '旧卡：没有类别列', source: 'user',
  });
  const cards = await listIdeaCards(owner, pA);
  const readFact = cards.find((c) => c.id === fact.id);
  assert(
    readFact?.objectType === 'fact' && readFact.status === 'confirmed'
      && readFact.source === 'confirmed' && readFact.confirmedRef === 'msg-1',
    '已确认卡四类字段读回正确',
  );
  assert(legacy.objectType === null && legacy.status === 'pending', '旧卡 objectType 为 NULL、status 默认 pending');
  await mustThrow(() => updateIdeaCard(other, fact.id, { status: 'excluded' }), '跨 owner 更新素材卡被拒');

  const ctx = await buildWritingContext({ ownerId: owner, projectId: pA, stage: 'draft' });
  const authorIds = [...ctx.corePoints, ...ctx.confirmedPoints].map((s) => s.sourceId);
  assert(authorIds.includes(userCard.id) && authorIds.includes(fact.id), 'user/confirmed 卡进入作者观点栏');
  assert(!authorIds.includes(excluded.id), 'status=excluded 的卡不进起草上下文');
  assert(
    !ctx.corePoints.some((s) => s.sourceId === aiCard.id)
      && !ctx.confirmedPoints.some((s) => s.sourceId === aiCard.id),
    'AI 推断不冒充作者观点',
  );
  await updateIdeaCard(owner, userCard.id, { status: 'excluded' });
  const ctx2 = await buildWritingContext({ ownerId: owner, projectId: pA, stage: 'draft' });
  assert(![...ctx2.corePoints, ...ctx2.confirmedPoints].some((s) => s.sourceId === userCard.id), '排除后立刻从起草上下文消失');
  const typed = await updateIdeaCard(owner, userCard.id, {
    objectType: 'preference', status: 'confirmed', source: 'confirmed', confirmedRef: userCard.id,
  });
  assert(
    typed.objectType === 'preference' && typed.status === 'confirmed'
      && typed.source === 'confirmed' && typed.confirmedRef === userCard.id,
    '确认/排除/标类别写入路径正确',
  );
  ok('确认标签 + 六类对象读写 + owner 隔离 + 起草来源过滤');

  // 2) 大纲闭环：handleOutline 只写提议不建章；确认后框架回写 + 建章；重复确认/重排幂等
  assert((await getChapters(owner, pA)).length === 0, '提议前没有正式章节');
  await handleOutline({ ownerId: owner, projectId: pA, text: '排个大纲', level: 'L3', config: null });
  const proposals = await listOutlineProposals(owner, pA);
  assert(proposals.length === 1 && proposals[0].chapters.length > 0, 'handleOutline 写一行非空提议');
  assert((await getChapters(owner, pA)).length === 0, '未确认前绝不建正式章节');
  const proposal = await getLatestOutlineProposal(owner, pA);
  assert(proposal?.id === proposals[0].id, '确认依据为最新一行提议');
  const proposed = normalizeOutlineChapters(proposal.chapters);
  assert(proposed.every((c) => c.sourceRef), '每条提议都指回思想对象 id');
  const framework = { name: proposal.frameworkName, parts: proposal.frameworkParts };
  await confirmOutlineProposal(owner, pA, proposed, framework);
  const built = await getChapters(owner, pA);
  assert(built.length === proposed.length, '按提议条数建好正式章节');
  assert(
    built.map((c) => c.idx).join(',') === proposed.map((c) => c.idx).join(','),
    '章节 idx 按确认结果落位',
  );
  assert(
    built.every((c) => {
      const src = proposed.find((p) => p.idx === c.idx);
      return src && c.title === src.title && c.claim === src.claim && c.gap === src.gap;
    }),
    '章节 title/claim/gap 来自确认后的提议',
  );
  const projectAfter = await getProject(owner, pA);
  assert(
    projectAfter.frameworkName === framework.name
      && JSON.stringify(projectAfter.frameworkParts) === JSON.stringify(framework.parts),
    '框架名与部件回写 projects',
  );
  await confirmOutlineProposal(owner, pA, proposed, framework);
  assert((await getChapters(owner, pA)).length === built.length, '重复确认不重复建章');

  const reordered = proposed.map((c, i) => ({ ...c, idx: proposed.length - i }));
  await confirmOutlineProposal(owner, pA, reordered, framework);
  const afterReorder = await getChapters(owner, pA);
  assert(afterReorder.length === built.length, 'idx 重排不新增章节');
  assert(
    afterReorder[0]?.title === reordered.find((c) => c.idx === 1)?.title,
    'idx 重排后按新顺序落章，未撞 (project_id, idx) 唯一键',
  );
  ok('大纲闭环：提议不建章 → 确认建章 → 框架回写 → 幂等与重排');

  // 3) 失败路径：无提议、零思想对象、批量中途失败整体回滚
  await mustThrow(
    () => confirmOutlineProposal(owner, pB, [{ sourceRef: 'x', title: '伪造章', claim: '', gap: '', idx: 1 }], { name: 'x', parts: ['x'] }),
    '没有提议时确认被拒',
  );
  assert((await getChapters(owner, pB)).length === 0, '空提议不建任何章节');
  await handleOutline({ ownerId: owner, projectId: pC, text: '排个大纲', level: 'L3', config: null });
  assert((await listOutlineProposals(owner, pC)).length === 0, '零思想对象不写空提议行');
  await mustThrow(
    () => confirmOutlineProposal(owner, pC, [], { name: '', parts: [] }),
    '零对象点确认被拒',
  );

  const beforeFailure = await getChapters(owner, pA);
  const fingerprint = (rows) => rows.map((r) => `${r.id}:${r.idx}:${r.title}`).sort().join('|');
  const badBatch = [
    { sourceRef: proposed[0].sourceRef, title: '中途一', claim: '', gap: '', idx: 1 },
    { sourceRef: proposed[1].sourceRef, title: '中途二', claim: '', gap: '', idx: 1 },
  ];
  await mustThrow(
    () => applyOutlineChapters(owner, pA, badBatch),
    '重复 idx 触发唯一键冲突（第一批已写后第二批失败）',
  );
  const afterFailure = await getChapters(owner, pA);
  assert(fingerprint(afterFailure) === fingerprint(beforeFailure), '批量失败整体回滚，不留半截章节');
  assert(afterFailure.every((c) => c.idx < 10000), '临时高位章全部清掉');
  ok('失败路径：空提议 / 零对象 / 批量中途失败回滚');

  // 4) 确认卡闭环：作者说「对」→ extractSignals 关联前一条 AI 消息 → 编排层落 confirmed 卡
  //    （深审：check:p7 原漏了 extractSignals→newCards→落库，confirmed_ref 指向 AI 消息）
  // 先落一条教练追问，再让作者「对」——确认必须关联到前置具体追问才落卡。
  const coachMsg = await appendMessage({
    ownerId: owner, projectId: pConfirm, role: 'agent', source: 'ai',
    agentRole: 'idea-coach', content: '你当时在场看到的第三个细节是什么？',
  });
  const turn = await runTurn({ ownerId: owner, projectId: pConfirm, text: '对', config: null });
  const confirmCards = (await listIdeaCards(owner, pConfirm)).filter((c) => c.source === 'confirmed');
  const allConfirmMessages = await listMessages(owner, pConfirm);
  const targetMsg = allConfirmMessages.find((m) => m.id === confirmCards[0]?.confirmedRef);
  assert(confirmCards.length === 1, '确认短句经编排落一张 confirmed 卡');
  assert(targetMsg?.id === coachMsg.id, 'confirmed_ref 指向被确认的那条 AI 消息');
  assert(confirmCards[0]?.confirmedRef !== confirmCards[0]?.id, 'confirmed_ref 不是卡片自身 id（不自指）');
  assert(
    confirmCards[0]?.content.includes('第三个细节'),
    '确认卡内容是目标消息摘要，不是「对」字',
  );
  assert(
    !allConfirmMessages.some((m) => m.role === 'user' && m.content === '对' && m.source === 'confirmed'),
    '确认短句本身不作为作者观点来源落库',
  );
  assert(turn.messages.some((m) => m.role === 'user' && m.content === '对'), '确认短句原话作为 user 消息保留');
  ok('确认卡闭环：extractSignals → newCards → 落库，confirmed_ref 指向 AI 消息');

  // 5) 孤立「对」：前面没有可确认的 AI 消息时，既不产确认卡，也不落 content="对" 的 user 卡
  assert(isBareConfirmation('对') && isBareConfirmation('确认'), '纯确认短句识别正确');
  assert(!isBareConfirmation('对这件事我有不同看法'), '含实质内容的句子不算纯确认');
  const orphanTurn = await runTurn({ ownerId: owner, projectId: pOrphan, text: '对', config: null });
  const orphanCards = await listIdeaCards(owner, pOrphan);
  assert(orphanCards.length === 0, '孤立「对」不落任何素材卡');
  assert(
    orphanTurn.messages.some((m) => m.role === 'user' && m.content === '对'),
    '孤立「对」原话仍作为消息保留（作者说过的话不丢）',
  );
  ok('孤立「对」不污染起草上下文，原话消息保留');

  // 5b) 深审三 Must：确认目标过宽 / 排除后复活 / 5 条上限静默丢数据
  const fakeMsg = (id, role, source, content, agentRole = null) =>
    ({ id, role, source, content, agentRole, createdAt: new Date().toISOString() });
  // AI 大纲提议本身含「确认」二字，不能被当成作者要确认的追问。
  const proposalText = '这只是提议，确认后再生成正式章节。';
  const badTarget = extractSignals([
    fakeMsg('m1', 'agent', 'ai', proposalText, 'structure-editor'),
    fakeMsg('m2', 'user', 'user', '对'),
  ]);
  assert(badTarget.confirmationCards.length === 0, 'AI 大纲回复含「确认」不被当成确认目标');
  // 被作者排除的目标不再从消息历史复活。
  const coachQ = fakeMsg('q1', 'agent', 'ai', '你亲眼见到的细节是什么？', 'idea-coach');
  const confirmation = fakeMsg('u1', 'user', 'user', '对');
  assert(extractSignals([coachQ, confirmation]).confirmationCards.length === 1, '控制组：正常确认产卡');
  assert(
    extractSignals([coachQ, confirmation], new Set(['q1'])).confirmationCards.length === 0,
    '被排除的目标不再产确认卡（排除后不复活）',
  );
  // 第 6 条确认不再被 5 条上限静默吞掉。
  const manyMsgs = [];
  for (let k = 1; k <= 6; k += 1) {
    manyMsgs.push(fakeMsg(`q${k}`, 'agent', 'ai', `第 ${k} 个追问是什么？`, 'idea-coach'));
    manyMsgs.push(fakeMsg(`u${k}`, 'user', 'user', '对'));
  }
  assert(extractSignals(manyMsgs).confirmationCards.length === 6, '第 6 条确认仍落卡，不受展示预算限制');
  // 真实仓储：排除确认卡后，下一轮 confirmedPoints 不带回被排除内容。
  const exP = crypto.randomUUID();
  projects.push(exP);
  await client.query(
    'insert into projects (id,owner_id,title,created_at,updated_at) values ($1,$2,$3,now(),now())',
    [exP, owner, '排除复活测试'],
  );
  const exCoach = await appendMessage({
    ownerId: owner, projectId: exP, role: 'agent', source: 'ai',
    agentRole: 'idea-coach', content: '你亲眼见到的具体细节是什么？',
  });
  await runTurn({ ownerId: owner, projectId: exP, text: '对', config: null });
  const exCard = (await listIdeaCards(owner, exP)).find((c) => c.source === 'confirmed' && c.confirmedRef === exCoach.id);
  assert(Boolean(exCard), '真实链路落了一张可排除的确认卡');
  const beforeExclude = await buildWritingContext({ ownerId: owner, projectId: exP, stage: 'draft' });
  assert(beforeExclude.confirmedPoints.some((s) => s.value.includes('具体细节')), '排除前确认进起草上下文');
  await updateIdeaCard(owner, exCard.id, { status: 'excluded' });
  const afterExclude = await buildWritingContext({ ownerId: owner, projectId: exP, stage: 'draft' });
  assert(!afterExclude.confirmedPoints.some((s) => s.value.includes('具体细节')), '排除后确认不再进起草上下文');
  ok('深审三 Must：确认目标收窄 / 排除不复活 / 无 5 条静默上限');

  // 6) 有正文旧章保护：不在新大纲里但已写正文的章，确认时抛错并整体回滚，不静默删除
  await applyOutlineChapters(owner, pBody, [
    { sourceRef: 'keep', title: '保留章', claim: '', gap: '', idx: 1 },
    { sourceRef: 'drop', title: '写过正文的章', claim: '', gap: '', idx: 2 },
  ]);
  const bodyChapters = await getChapters(owner, pBody);
  const dropChapter = bodyChapters.find((c) => c.title === '写过正文的章');
  assert(Boolean(dropChapter), '先建好两章');
  await updateChapter(owner, dropChapter.id, { body: '这是作者已写好的正文，不能丢。' });
  await mustThrow(
    () => applyOutlineChapters(owner, pBody, [
      { sourceRef: 'keep', title: '保留章（新）', claim: '', gap: '', idx: 1 },
    ]),
    '有正文旧章不在新大纲里时确认被拒',
  );
  const afterBodyGuard = await getChapters(owner, pBody);
  assert(afterBodyGuard.length === 2, '被拒后旧章数量不变，没有半截状态');
  assert(
    afterBodyGuard.some((c) => c.body.includes('已写好的正文')),
    '被拒后已写正文原样保留',
  );
  ok('有正文旧章保护：拒绝静默删除，整体回滚');

  // 7) sourceRef 覆盖/重复/子集拒绝（深审：确认入口可绕过来源校验）
  await addIdeaCard({ ownerId: owner, projectId: pRef, tag: 'claim', content: '观点一', source: 'user', objectType: 'claim' });
  await addIdeaCard({ ownerId: owner, projectId: pRef, tag: 'evidence', content: '经历二', source: 'user', objectType: 'experience' });
  await handleOutline({ ownerId: owner, projectId: pRef, text: '排个大纲', level: 'L3', config: null });
  const refProposal = normalizeOutlineChapters((await getLatestOutlineProposal(owner, pRef)).chapters);
  assert(refProposal.length >= 2, '有足够的思想对象做覆盖测试');
  const refFramework = { name: '测试框架', parts: ['甲', '乙'] };
  await mustThrow(
    () => confirmOutlineProposal(owner, pRef, [
      { ...refProposal[0], sourceRef: '伪造来源', idx: 1 },
      ...refProposal.slice(1),
    ], refFramework),
    '伪造 sourceRef 被拒',
  );
  await mustThrow(
    () => confirmOutlineProposal(owner, pRef, [
      { ...refProposal[0], idx: 1 },
      { ...refProposal[0], idx: 2 },
    ], refFramework),
    '重复 sourceRef 被拒',
  );
  await mustThrow(
    () => confirmOutlineProposal(owner, pRef, [refProposal[0]], refFramework),
    '只提交子集被拒（不能借确认删掉其它章）',
  );
  assert((await getChapters(owner, pRef)).length === 0, '三种非法提交都没有建任何章节');
  await mustThrow(
    () => confirmOutlineProposal(owner, pRef, [
      { ...refProposal[0], idx: 1 },
      { ...refProposal[1], idx: 1 },
      ...refProposal.slice(2).map((c, i) => ({ ...c, idx: i + 2 })),
    ], refFramework),
    '重复章号被拒（业务校验错误，不是裸数据库异常）',
  );
  await mustThrow(
    () => confirmOutlineProposal(owner, pRef, refProposal.map((c, i) => ({ ...c, idx: i === 0 ? 10000 : i + 1 })), refFramework),
    '越界章号被拒',
  );
  assert((await getChapters(owner, pRef)).length === 0, '章号错误也没有建任何章节');
  ok('sourceRef 覆盖校验：伪造 / 重复 / 子集 / 章号错误全部拒绝');

  console.log('check:p7 全部通过（不注入真实外部服务，不读写用户真实配置）');
} finally {
  for (const table of [
    'outline_proposals', 'chapters', 'idea_cards', 'messages', 'agent_tasks',
    'writing_context_snapshots', 'agent_handoffs', 'llm_calls', 'interviews',
    'audits', 'project_rules', 'rule_judgments', 'ablation_experiments', 'works',
  ]) {
    await client.query(`delete from ${table} where project_id in (select unnest($1::uuid[]))`, [projects]);
  }
  await client.query('delete from project_revisions where project_id in (select unnest($1::uuid[]))', [projects]);
  await client.query('delete from projects where id in (select unnest($1::uuid[]))', [projects]);
  await client.query('delete from users where id in (select unnest($1::uuid[]))', [[owner, other]]);
  await client.end();
}
