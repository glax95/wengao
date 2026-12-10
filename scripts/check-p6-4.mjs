/**
 * P6-4 工程与安全回归：静态护栏 + 真实 HTTP 验证。
 *
 * 静态部分锁定同源校验、请求体上限、nonce CSP、SSE 断连吞错、CI 配置与备份事务；
 * HTTP 部分在生产服务上验证 CSP/nonce 实际落到脚本、跨站写被拒、超大请求被拒。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:3100';
const read = (file) => readFileSync(path.resolve(process.cwd(), file), 'utf8');
let failed = 0;
function ok(label) { console.log(`PASS: ${label}`); }
function check(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); failed += 1; return; }
  ok(msg);
}

// 1) 中间件护栏
const middleware = read('middleware.ts');
check(middleware.includes("MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])"), '写方法清单存在');
check(middleware.includes('pathname.startsWith(\'/api/\') && MUTATION_METHODS.has(request.method)'), 'API 写请求进入同源/体积护栏');
check(middleware.includes('function isSameOrigin'), '同源校验为显式函数');
check(middleware.includes('MAX_API_BODY = 2 * 1024 * 1024'), '请求体上限 2MB');
check(middleware.includes("btoa(crypto.randomUUID())"), 'CSP nonce 每请求随机生成');
check(middleware.includes("request.headers.set('x-nonce', csp.nonce)"), 'nonce 写入请求头供 SSR 使用');
check(middleware.includes("response.headers.set('content-security-policy', csp.header)"), '同一 CSP 写入响应头');
check(!middleware.includes("script-src 'self' 'unsafe-inline'"), 'CSP 不再放行 script unsafe-inline');
ok('中间件：同源校验 + 请求体上限 + nonce CSP');

// 2) Next 配置与布局
const nextConfig = read('next.config.ts');
check(!nextConfig.includes('Content-Security-Policy'), 'CSP 不重复写死在 next.config');
const layout = read('app/layout.tsx');
check(layout.includes("headers()"), '布局从请求头读取 nonce');
check(layout.includes('nonce={nonce}'), '首屏内联脚本带 nonce');
check(layout.includes("export const dynamic = 'force-dynamic'"), 'nonce 要求全站动态渲染');
ok('CSP：配置与布局接线');

// 3) SSE 断连吞错
const chat = read('app/api/chat/route.ts');
check(chat.includes("request.signal.addEventListener('abort', onAbort)"), 'SSE 监听客户端中断');
check(chat.includes('cancel()'), 'SSE 实现 cancel 回调');
check(chat.includes('catch { /* 已 cancel，无需再关闭 */ }'), 'SSE close 异常被吞掉');
check(chat.includes("if (!closed) {\n          send('done'"), '断连后不强推 done');
ok('SSE：断连吞错与已落库消息保留');

// 4) CI 配置与语法
const workflowPath = '.github/workflows/p6.yml';
const workflow = read(workflowPath);
const yamlCheck = spawnSync('python3', [
  '-c', 'import sys,yaml; yaml.safe_load(open(sys.argv[1], encoding="utf-8"))', workflowPath,
], { encoding: 'utf8' });
check(yamlCheck.status === 0, `CI YAML 语法有效${yamlCheck.status === 0 ? '' : `: ${yamlCheck.stderr?.trim()}`}`);
for (const needle of [
  'npm run db:migrate', 'npm run build', 'npm run check:p6-4',
  'npm run check:pipeline', 'npm run check:p6-3', 'npm run check:p6-1',
]) {
  check(workflow.includes(needle), `CI 覆盖 ${needle}`);
}
ok('CI：迁移 + 构建 + 关键业务回归');

// 5) 备份/恢复护栏
const backupScript = read('scripts/backup.mjs');
const restoreScript = read('scripts/restore.mjs');
check(backupScript.includes('wengao-backup-v1') && backupScript.includes('sha256'), '备份含格式版本与校验和');
check(restoreScript.includes('--i-know-this-overwrites'), '恢复必须显式确认覆盖');
check(restoreScript.includes('BEGIN') && restoreScript.includes('COMMIT') && restoreScript.includes('ROLLBACK'), '恢复在单事务内完成');
check(restoreScript.includes('contype=\'f\''), '恢复按外键拓扑排序');
check(restoreScript.includes('ALLOW_PRODUCTION_RESTORE'), '非本机库恢复需二次确认');
const testDbEnv = { ...process.env, DATABASE_URL: 'postgres://127.0.0.1:1/x' };
const refuse = spawnSync(process.execPath, ['scripts/restore.mjs', '--file', 'not-exists.json'], {
  encoding: 'utf8', cwd: process.cwd(), env: testDbEnv,
});
check(refuse.status === 2, '恢复缺少确认参数时拒绝执行');
const prodGuard = spawnSync(process.execPath, ['scripts/restore.mjs', '--file', 'x', '--i-know-this-overwrites'], {
  encoding: 'utf8', cwd: process.cwd(),
  env: { ...process.env, DATABASE_URL: 'postgres://db.example.com/wengao' },
});
check(prodGuard.status === 2 && prodGuard.stderr.includes('拒绝恢复到非本机库'), '非本机库恢复需二次确认');

// 真跑一次校验和拒绝：尾部追加空格也必须被发现（曾有过 trimEnd 绕过）。
const tmp = mkdtempSync(path.join(os.tmpdir(), 'wg-p64-'));
const sample = path.join(tmp, 'backup.json');
const sampleBody = JSON.stringify({ format: 'wengao-backup-v1', tables: {} }) + '\n';
writeFileSync(sample, sampleBody, 'utf8');
writeFileSync(`${sample}.sha256`, `${createHash('sha256').update(sampleBody).digest('hex')}  backup.json\n`, 'utf8');
writeFileSync(sample, sampleBody + ' ', 'utf8');
const tampered = spawnSync(process.execPath, ['scripts/restore.mjs', '--file', sample, '--i-know-this-overwrites'], {
  encoding: 'utf8', cwd: process.cwd(), env: testDbEnv,
});
check(tampered.status === 2 && tampered.stderr.includes('校验和不匹配'), '篡改备份被逐字节校验拒绝');
rmSync(tmp, { recursive: true, force: true });
ok('备份/恢复：校验和 + 事务 + 显式确认');

// 6) 真实 HTTP 验证
const home = await fetch(base + '/');
// /studio 是受保护前缀，不带会话会被中间件先重定向；取首访签发的 Cookie 再测 404。
const setCookie = home.headers.get('set-cookie') ?? '';
const cookie = setCookie.match(/(?:^|,)\s*(wg_author=[^;,]+)/)?.[1] ?? '';
const csp = home.headers.get('content-security-policy') ?? '';
const nonce = csp.match(/'nonce-([^']+)'/)?.[1];
check(home.status === 200, '首页可访问');
check(Boolean(nonce), '响应 CSP 带 nonce');
check(!/script-src[^;]*unsafe-inline/i.test(csp), '响应 script-src 无 unsafe-inline');
const html = await home.text();
const executable = [...html.matchAll(/<script\b([^>]*)>/gi)]
  .filter((m) => !/type="application\/(ld\+json|importmap)/i.test(m[1]));
const unmarked = executable.filter((m) => !m[1].includes(`nonce="${nonce}"`));
check(executable.length > 0 && unmarked.length === 0, `所有可执行脚本带同一 nonce（${executable.length} 个）`);

const cross = await fetch(base + '/api/chat', {
  method: 'POST',
  headers: { origin: 'http://evil.example', 'content-type': 'application/json' },
  body: '{}',
});
check(cross.status === 403, '跨站 Origin 写请求返回 403');

const same = await fetch(base + '/api/chat', {
  method: 'POST',
  headers: { origin: base, 'content-type': 'application/json' },
  body: '{}',
});
check(same.status !== 403, '同源请求不被同源护栏拦截');

const huge = await fetch(base + '/api/chat', {
  method: 'POST',
  headers: { origin: base, 'content-type': 'application/json' },
  body: 'x'.repeat(2 * 1024 * 1024 + 1),
});
check(huge.status === 413, '超过 2MB 的 API 请求返回 413');

const missing = await fetch(base + '/studio/' + crypto.randomUUID(), {
  headers: cookie ? { cookie } : {},
});
check(missing.status === 404, '不存在的项目仍返回 404');
ok('HTTP：CSP/nonce + 跨站拒绝 + 体积上限 + 404');

if (failed > 0) {
  console.error(`check:p6-4 失败 ${failed} 项`);
  process.exitCode = 1;
} else {
  console.log('check:p6-4 全部通过');
}
