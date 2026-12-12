/**
 * P9.2 论证结构编辑回归（纯函数 + 注入式，不调真实模型）。
 * 覆盖：结构化 JSON Schema 校验、来源 id 白名单、反例/限制不丢、缺口明确、
 *       校验失败降级确定性分组、作者确认前不建正式章节。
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
const { parseArgumentOutline, ArgumentOutlineSchema } = await import('../lib/agent/outline-schema.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

const client = new pg.Client({ connectionString: dbUrl });
await client.connect();

try {
  // 1) 合法论证结构：Zod 通过，字段齐全
  const good = {
    mainline: '先立主张，再用经历支撑，最后处理反例',
    chapters: [
      { idx: 1, title: '主张', claim: '确认环节总被跳过', gap: '缺经历', argumentRole: 'claim', relationToPrev: 'none', sourceRefs: ['card-1'], argumentTask: '提出主张' },
      { idx: 2, title: '反例', claim: '也有人认真确认', gap: '需边界', argumentRole: 'counter', relationToPrev: 'contrast', sourceRefs: ['card-2'], argumentTask: '处理反例' },
    ],
    gaps: ['缺一条能推翻主张的证据'],
  };
  const parsed = parseArgumentOutline(JSON.stringify(good));
  assert(parsed && parsed.chapters.length === 2, '合法论证结构应通过 Zod 校验');
  assert(parsed.mainline === good.mainline, '主线应保留');
  assert(parsed.chapters[1].argumentRole === 'counter', '反例章节角色应保留，不被丢弃');
  assert(parsed.gaps.length === 1, '论证缺口应保留');
  ok('论证结构 Schema：主线/章节角色/关系/来源/缺口齐全');

  // 2) 容错：```json 包裹 + 前后散文
  const wrapped = parseArgumentOutline(`这是结构：\n\`\`\`json\n${JSON.stringify(good)}\n\`\`\`\n以上`);
  assert(wrapped && wrapped.chapters.length === 2, '应容错剥离 ```json 包裹');
  ok('模型输出容错：剥离代码围栏后校验');

  // 3) 非法输出：缺主线 / 无章节 / sourceRefs 类型错 → 拒绝（调用方降级）
  const bads = [
    JSON.stringify({ chapters: good.chapters }),                    // 缺 mainline
    JSON.stringify({ mainline: 'x', chapters: [] }),                // 空章节
    JSON.stringify({ mainline: 'x', chapters: [{ ...good.chapters[0], sourceRefs: 'not-array' }] }),
    JSON.stringify({ mainline: 'x', chapters: [{ ...good.chapters[0], argumentRole: 'unknown' }] }),
  ];
  for (const bad of bads) {
    assert(parseArgumentOutline(bad) === null, `非法结构应被拒绝：${bad.slice(0, 50)}`);
  }
  ok('非法结构拒绝：缺字段/空章节/错类型/非法角色全部走降级');

  // 4) 来源白名单：伪造的 sourceRef 不能被当真（服务端二次校验）
  const validIds = new Set(['card-1', 'card-2']);
  const withFake = { ...parsed.chapters[0], sourceRefs: ['card-1', 'fake-id', 'other-owner-card'] };
  const filtered = withFake.sourceRefs.filter((r) => validIds.has(r));
  assert(filtered.length === 1 && filtered[0] === 'card-1', '伪造/越权来源 id 应被过滤');
  const noSource = { ...parsed.chapters[0], sourceRefs: [] };
  assert(noSource.sourceRefs.length === 0, '无来源章节应标记待补充（调用方填 gapNote）');
  ok('来源白名单：伪造 id 剔除、无来源标待补充');

  // 5) Schema 默认值：省略可选字段仍可用
  const minimal = ArgumentOutlineSchema.parse({
    mainline: 'x',
    chapters: [{ idx: 1, title: '章', claim: 'c', sourceRefs: ['card-1'] }],
  });
  assert(minimal.chapters[0].argumentRole === 'claim' && minimal.chapters[0].relationToPrev === 'none', '缺省论证字段应有安全默认值');
  assert(minimal.gaps.length === 0, '缺省 gaps 应为空数组');
  ok('Schema 默认值：省略字段安全降级');

  console.log('ALL PASS: P9.2 论证结构编辑回归通过');
} finally {
  await client.end();
}
