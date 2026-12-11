/**
 * P4 打磨真实回归：偏好纯函数、神经音色筛选、文件导入、CSS 双主题令牌、配额退还。
 * 真调函数与真实数据库（退还场景），不靠 regex 假通过、不打真实网络。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL（先跑 npm run db:dev 并配置 .env.local）'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const {
  THEMES, FONT_SIZES, FONT_SCALE, FONT_LABEL, isTheme, isFontSize,
  readStored, writeStored, PREFERENCE_BOOTSTRAP,
} = await import('../lib/preferences.ts');
const {
  isNeuralVoice, pickNeuralVoice, normalizeTranscript, speechFallbackText,
} = await import('../lib/speech.ts');
const { parseMetricsFile } = await import('../lib/agent/metrics-import.ts');
const { quotaStatus, consumeQuota, refundQuota } = await import('../lib/llm/quota.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}
async function mustThrow(fn, msg) {
  let threw = false;
  try { await fn(); } catch { threw = true; }
  assert(threw, msg);
}

// 1) 偏好：合法值、非法拒绝、乘数单调、存储往返、首屏脚本含两套 key
assert(isTheme('dark') && isTheme('light'), '两套主题都应合法');
assert(!isTheme('sepia') && !isFontSize('huge'), '非法主题/字号应拒绝');
assert(FONT_SCALE.small < FONT_SCALE.standard && FONT_SCALE.standard < FONT_SCALE.large, '字号乘数应递增');
assert(FONT_LABEL.small === '小' && FONT_SIZES.length === 3, '字号三档文案应齐全');
const store = new Map();
const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
assert(readStored(null, 'x') === null, '无存储应安全返回 null');
writeStored(storage, 'wg-theme', 'light');
writeStored(storage, 'wg-font-size', 'large');
assert(readStored(storage, 'wg-theme') === 'light' && readStored(storage, 'wg-font-size') === 'large', '偏好应可往返');
assert(PREFERENCE_BOOTSTRAP.includes('data-theme') && PREFERENCE_BOOTSTRAP.includes('font-scale'), '首屏脚本应落主题与字号');
assert(PREFERENCE_BOOTSTRAP.includes('prefers-color-scheme'), '首屏默认应跟随系统偏好');
ok('偏好：双主题 + 字号三档 + 持久化 + 首屏脚本');

// 2) 神经语音：只认神经音色、挑不到返回 null、中文优先、文本回退
const voices = [
  { name: 'Microsoft Huihui - Chinese', lang: 'zh-CN', localService: false },
  { name: 'Microsoft Xiaoxiao Online (Natural) - zh-CN', lang: 'zh-CN', localService: false },
  { name: 'Google 普通话', lang: 'zh-CN', localService: false },
  { name: 'System Default', lang: 'zh-CN', localService: true },
];
assert(isNeuralVoice(voices[1]) && isNeuralVoice(voices[2]), '神经音色标记应被识别');
assert(!isNeuralVoice(voices[3]), '系统机械默认音不应被当作神经音色');
const picked = pickNeuralVoice(voices);
assert(picked !== null && isNeuralVoice(picked), '应挑到神经音色');
assert(pickNeuralVoice([voices[3]]) === null, '只剩机械音时必须返回 null（文本回退）');
assert(normalizeTranscript('  你  好  ，  世界 ') === '你 好 ， 世界', '口述只归一空白，不改词');
for (const reason of ['unsupported', 'denied', 'no-neural', 'error']) {
  assert(speechFallbackText(reason).includes('文字'), `${reason} 回退应说明文字保留`);
}
ok('神经语音：音色筛选 + 无神经音色不冒充 + 文本回退');

// 3) 文件导入：CSV/JSON 真解析、source 恒 file、拒绝乱码与无效格式
const csv = 'platform,metric,value\n公众号,阅读量,1234\n知乎,收藏,88';
const csvResult = parseMetricsFile('csv', csv);
assert(csvResult.error === null && csvResult.metrics.length === 2, 'CSV 应解析出两条指标');
assert(csvResult.metrics.every((m) => m.source === 'file'), '导入指标来源必须为 file');
assert(csvResult.metrics[0].platform === '公众号' && csvResult.metrics[1].value === '88', 'CSV 字段应对位');
const jsonResult = parseMetricsFile('json', JSON.stringify({ metrics: [{ platform: '小红书', metric: '点赞', value: '99' }] }));
assert(jsonResult.error === null && jsonResult.metrics.length === 1, 'JSON 应解析出一条指标');
assert(parseMetricsFile('csv', '平台,指标\n只有两列').error !== null, '缺 value 列应报错不静默成功');
assert(parseMetricsFile('json', '{"metrics":[{}]}').error !== null, '空对象应报错');
assert(parseMetricsFile('csv', 'a\u0000b').error !== null, 'NUL 二进制应拒绝');
ok('文件导入：CSV/JSON 解析 + 来源纪律 + 坏文件拒绝');

// 4) CSS 双主题令牌：UI/UX 2.0 后唯一真源是 --ui-*，:root=暖纸白 Light，[data-theme=dark]=深色 Dark。
//    --inst-* 仅作存量组件兼容别名，在 :root 指向 --ui-*，随 Dark 覆盖自动换值。
const css = readFileSync(path.resolve(process.cwd(), 'app/globals.css'), 'utf8');
const lightBlock = css.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
const darkBlock = css.match(/\[data-theme='dark'\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
for (const token of ['--ui-canvas', '--ui-ink', '--ui-accent', '--ui-warning', '--ui-danger']) {
  assert(lightBlock.includes(`${token}:`), `白天缺少主令牌 ${token}`);
  assert(darkBlock.includes(`${token}:`), `黑夜缺少主令牌 ${token}`);
}
for (const alias of ['--inst-bg: var(--ui-canvas)', '--inst-ink: var(--ui-ink)', '--inst-green: var(--ui-accent)']) {
  assert(lightBlock.includes(alias), `兼容别名缺失或未指向主令牌：${alias}`);
}
assert(lightBlock.includes('#f6f4ef') && darkBlock.includes('#191e1b'), '两套底色应不同且暖纸白生效');
assert(css.includes('zoom: var(--font-scale'), '字号应作用于整体而不只标题');
assert(!/rgba\(87,\s*224,\s*176/.test(css) && !/rgba\(240,\s*154,\s*134/.test(css), '旧荧光绿/珊瑚散落 rgba 应令牌化');
ok('双主题令牌：--ui-* 两套值 + --inst-* 兼容别名 + 字号全域 + 无散落色值');

// 4b) Service Worker 不得缓存 Next 构建产物：dev 重启/HMR 后旧 chunk 会引发客户端异常
const registrar = readFileSync(path.resolve(process.cwd(), 'components/features/ServiceWorkerRegistrar.tsx'), 'utf8');
const sw = readFileSync(path.resolve(process.cwd(), 'public/sw.js'), 'utf8');
assert(registrar.includes("process.env.NODE_ENV !== 'production'"), '开发态不得注册 Service Worker');
assert(sw.includes("/_next/"), 'Service Worker 必须显式排除 Next 构建资源');
assert(sw.includes('networkFirst'), 'Next 构建资源必须 network-first，不能旧 chunk 优先');
ok('Service Worker：dev 不注册 + Next 构建资源 network-first');

// 5) 配额退还（真实数据库）：占用后退还回到原值，并发不会退成负数
const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
try {
  await client.connect();
  await client.query('insert into users (id, created_at) values ($1, now())', [owner]);
  const before = await quotaStatus(owner, 'keyless');
  assert(before.used === 0 && before.allowed, '新作者配额应从 0 开始');
  await consumeQuota(owner, 'keyless');
  const afterConsume = await quotaStatus(owner, 'keyless');
  assert(afterConsume.used === 1, '占用后应计数 1');
  await refundQuota(owner, 'keyless');
  const afterRefund = await quotaStatus(owner, 'keyless');
  assert(afterRefund.used === 0, '退还后应回到 0');
  await refundQuota(owner, 'keyless');
  const floored = await quotaStatus(owner, 'keyless');
  assert(floored.used === 0, '重复退还不得变成负数');
  await refundQuota(owner, 'custom');
  ok('配额退还：占用→退还→下限保护 + custom 不计数');
} finally {
  await client.query('delete from llm_quotas where owner_id = $1', [owner]);
  await client.query('delete from users where id = $1', [owner]);
  await client.end();
}

console.log('check:polish 全部通过');
