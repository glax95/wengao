/**
 * P6.1-1 安全专项回归（真实判定 / 真实备份脚本 / 注入 fetch，不靠源码 regex 假通过）。
 * 覆盖：模型端点静态与 DNS 校验、重定向拒绝、恢复脚本生产识别、备份快照事务与文件权限。
 */
import { readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
register('./ts-test-loader.mjs', import.meta.url);

const {
  checkStaticEndpoint, resolveSafeEndpoint, isPublicIpAddress, pinnedFetch,
} = await import('../lib/llm/endpoint-security.ts');
const { resolveConfig, chat } = await import('../lib/llm/client.ts');
const { isProductionConnection, describeConnectionTarget } = await import('./db-target.mjs');
const pg = (await import('pg')).default;

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

const prodEnv = { NODE_ENV: 'production' };

// 1) 静态规则：内网 / 回环 / 进制写法 / 覆盖参数 / URL 内嵌凭证全部拒绝。
const blocked = [
  'http://127.0.0.1:1234/v1',
  'http://localhost:1234/v1',
  'https://10.0.0.8/v1',
  'https://169.254.169.254/v1',
  'https://2130706433/v1',
  'https://0177.0.0.1/v1',
  'https://0x7f000001/v1',
  'https://[::1]/v1',
  'https://[::ffff:127.0.0.1]/v1',
  'https://[::7f00:1]/v1',
  'https://[64:ff9b::a00:1]/v1',
  'https://api.example.com:8443/v1',
  'https://api.example.com:22/v1',
  'https://api.example.com/v1?host=internal.example',
  'https://u:p@api.example.com/v1',
];
for (const url of blocked) {
  assert(!checkStaticEndpoint(url, { env: prodEnv }).ok, `不安全地址应被拒绝：${url}`);
}
assert(checkStaticEndpoint('https://api.example.com/v1', { env: prodEnv }).ok, '公网 HTTPS 地址应放行');
assert(!isPublicIpAddress('192.168.1.2') && !isPublicIpAddress('::1'), '内网 IP 判定应保守');
assert(!isPublicIpAddress('::7f00:1') && !isPublicIpAddress('64:ff9b::a00:1'), 'IPv4 兼容式与 NAT64 回环写法应判为内网');
assert(!checkStaticEndpoint('http://evil.com/v1', { env: { NODE_ENV: 'development' } }).ok,
  '开发模式明文 http 也不能放行任意公网域名');
assert(checkStaticEndpoint('http://localhost:1234/v1', { env: { NODE_ENV: 'development' } }).ok,
  '开发模式 http://localhost 仍应放行');
ok('静态规则：内网/回环/进制写法/覆盖参数/内嵌凭证/非标端口/IPv6 兼容写法全部拒绝');

// 2) 管理员白名单与普通用户路径分开。
const internal = 'http://10.0.0.5:8000/v1';
assert(!checkStaticEndpoint(internal, { env: prodEnv }).ok, '默认应拒绝内部自建地址');
assert(checkStaticEndpoint(internal, { env: prodEnv, allowlist: [internal] }).ok, '白名单内内部地址允许');
const allowPort = 'https://internal.example:8443/v1';
assert(checkStaticEndpoint(allowPort, { env: prodEnv, allowlist: [allowPort] }).ok,
  '白名单内部服务应豁免非标端口限制');
ok('管理员白名单：内部地址只能显式放行（含非标端口豁免）');

// 3) DNS 解析后的每个 IP 都检查，并给出钉 IP。
const privateDns = async () => [{ address: '10.1.2.3', family: 4 }];
const mixedDns = async () => [
  { address: '93.184.216.34', family: 4 },
  { address: '169.254.169.254', family: 4 },
];
const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
const d1 = await resolveSafeEndpoint('https://gw.example/v1', { env: prodEnv, dnsLookup: privateDns });
assert(!d1.ok && d1.pinnedIp === null, 'DNS 指向内网应拒绝');
const d2 = await resolveSafeEndpoint('https://gw.example/v1', { env: prodEnv, dnsLookup: mixedDns });
assert(!d2.ok, 'DNS 任一结果不安全都应拒绝');
const d3 = await resolveSafeEndpoint('https://gw.example/v1', { env: prodEnv, dnsLookup: publicDns });
assert(d3.ok && d3.pinnedIp === '93.184.216.34', '公网 DNS 应给出钉 IP');
const allowInternalDns = async () => [{ address: '10.0.0.5', family: 4 }];
const d4 = await resolveSafeEndpoint('https://llm.internal/v1', {
  env: prodEnv, allowlist: ['https://llm.internal/v1'], dnsLookup: allowInternalDns,
});
assert(d4.ok && d4.pinnedIp === '10.0.0.5', '白名单域名解析到内网 IP 应放行并钉住该 IP');
ok('DNS 校验：内网与混合解析拒绝，公网解析钉住已验证 IP，白名单域名豁免内网 DNS');

// 4) chat() 真走检查：不安全地址与跳转都在发出正文前被拒。
const previousNodeEnv = process.env.NODE_ENV;
process.env.NODE_ENV = 'production';
try {
  const cfg = resolveConfig({ baseUrl: 'https://api.example.com/v1', apiKey: 'k', env: {} });
  let unsafeErr;
  try {
    await chat({
      config: resolveConfig({ baseUrl: 'http://127.0.0.1:1234/v1', apiKey: 'k', env: {} }),
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => new Response('{}', { status: 200 }),
    });
  } catch (err) { unsafeErr = err; }
  assert(unsafeErr?.kind === 'config', 'chat 应拒绝生产环境的回环模型地址');
  let redirectErr;
  try {
    await chat({
      config: cfg,
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => new Response('', { status: 302, headers: { location: 'http://127.0.0.1/admin' } }),
    });
  } catch (err) { redirectErr = err; }
  assert(redirectErr?.kind === 'config' && String(redirectErr.message).includes('跳转'), '模型地址跳转必须拒绝');
} finally {
  if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = previousNodeEnv;
}
ok('调用链：不安全地址与 3xx 跳转都在正文解析前拒绝');

// 4b) 真实 pinnedFetch：不注入 fetch，钉住本地 HTTP 服务的 127.0.0.1，
// 锁死 Node 20+ autoSelectFamily=true 下 lookup 回调必须返回数组的签名缺陷。
// 只起本机临时端口，不打真实外部服务；Host 仍保留原域名。
const seenHosts = [];
const pinServer = http.createServer((req, res) => {
  seenHosts.push(req.headers.host || '');
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end('{"choices":[{"message":{"content":"pong"}}]}');
});
await new Promise((resolve) => pinServer.listen(0, '127.0.0.1', resolve));
const pinPort = pinServer.address().port;
try {
  const res = await pinnedFetch(`http://api.example.invalid:${pinPort}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', host: `api.example.invalid:${pinPort}` },
    body: '{}',
  }, '127.0.0.1');
  assert(res.status === 200, '真实 pinnedFetch 应把请求发出并返回 200');
  const payload = await res.json();
  assert(payload.choices?.[0]?.message?.content === 'pong', '真实 pinnedFetch 应返回响应正文');
  assert(seenHosts[0]?.startsWith('api.example.invalid'), '钉 IP 时 Host 必须保留原域名');
} finally {
  pinServer.close();
}
ok('真实钉 IP 请求：Node 20+ 下能发出、返回 200、Host 保留原域名（非注入 fetch）');

// 5) 恢复脚本目标判定与 migrate 共用同一保守规则。
assert(isProductionConnection('postgres://owner@localhost/db?host=prod.example'), 'host 覆盖参数必须按生产处理');
assert(isProductionConnection('postgres://owner@localhost/db?port=5432'), 'port 覆盖参数必须按生产处理');
assert(isProductionConnection('postgres://owner@localhost/db?hostaddr=10.0.0.1'), 'hostaddr 覆盖参数必须按生产处理');
assert(!isProductionConnection('postgres://owner@localhost:55432/wengao'), '本机回环仍按本地处理');
assert(describeConnectionTarget('postgres://owner@localhost/db?host=prod').includes('覆盖参数'), '脱敏说明要标出覆盖参数');
// 密码值运行时生成，避免回归脚本自己变成硬编码密钥告警。
const transientSecret = `token-${crypto.randomUUID()}`;
const transientUrl = 'postgres://owner:' + transientSecret + '@localhost/db?host=prod';
assert(!describeConnectionTarget(transientUrl).includes(transientSecret), '目标说明不能泄漏密码');
const restoreTry = spawnSync(process.execPath, ['scripts/restore.mjs', '--file', 'backups/not-exist.json', '--i-know-this-overwrites'], {
  cwd: process.cwd(),
  env: { ...process.env, DATABASE_URL: 'postgres://owner@localhost/db?host=prod.example' },
  encoding: 'utf8',
});
assert(restoreTry.status === 2 && restoreTry.stderr.includes('拒绝恢复'), '恢复脚本必须拒绝带覆盖参数的生产目标');
ok('恢复保护：共用生产判定，覆盖参数无法绕过，日志不泄漏密码');

// 6) 备份脚本真跑一次：一致性快照可读、文件仅当前用户可读，完成后清理产物。
const before = new Set(readdirSync(path.join(process.cwd(), 'backups')).filter((f) => f.startsWith('wengao-')));
const backupRun = spawnSync(process.execPath, ['scripts/backup.mjs'], {
  cwd: process.cwd(),
  env: { ...process.env, DATABASE_URL: dbUrl },
  encoding: 'utf8',
});
assert(backupRun.status === 0, `备份脚本应成功：${backupRun.stderr}`);
const created = readdirSync(path.join(process.cwd(), 'backups'))
  .filter((f) => f.startsWith('wengao-') && !before.has(f))
  .sort();
const jsonFile = created.find((f) => f.endsWith('.json'));
assert(Boolean(jsonFile) && created.includes(`${jsonFile}.sha256`), '备份应生成 JSON 与校验和');
const jsonPath = path.join(process.cwd(), 'backups', jsonFile);
assert((statSync(jsonPath).mode & 0o777) === 0o600, '备份文件权限应为 0600');
const payload = JSON.parse(readFileSync(jsonPath, 'utf8'));
assert(payload.format === 'wengao-backup-v1' && payload.tableCount > 0, '备份格式与表数应可解析');
assert(payload.tableCount === Object.keys(payload.tables).length, '备份表数与实际记录一致');
for (const file of created) unlinkSync(path.join(process.cwd(), 'backups', file));
ok('备份一致性：脚本真实执行、快照可读、文件权限 0600、产物已清理');

console.log('check:p6-1-1 全部通过（真实模型未配置，不宣称 AI 体验通过）');
