/**
 * 验证生产环境缺 SESSION_SECRET 时不静默降级：
 * 签名直接报错，验签一律拒绝；正常密钥的签验仍成立。
 * 只读写系统临时目录，不碰项目文件与真实数据。
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const root = process.cwd();
const source = readFileSync(join(root, 'lib/auth/token.ts'), 'utf8');
const js = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText;

const dir = mkdtempSync(join(tmpdir(), 'wg-token-'));
const file = join(dir, 'token.mjs');
writeFileSync(file, js);

try {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const token = await import(pathToFileURL(file).href);
  const id = '11111111-2222-3333-4444-555555555555';

  let threw = false;
  try {
    await token.signOwnerId(id, undefined);
  } catch {
    threw = true;
  }
  const forged = await token.verifyOwnerId(id, undefined);
  const signed = await token.signOwnerId(id, 'test-only-secret');
  const valid = await token.verifyOwnerId(signed, 'test-only-secret');
  const last = signed.at(-1) === 'A' ? 'B' : 'A';
  const tampered = await token.verifyOwnerId(`${signed.slice(0, -1)}${last}`, 'test-only-secret');

  if (!threw || forged !== null || valid !== id || tampered !== null) {
    throw new Error(`unexpected: threw=${threw}, forged=${forged}, valid=${valid}, tampered=${tampered}`);
  }
  process.env.NODE_ENV = previous;
  console.log('PASS: 生产缺密钥拒签拒验，正常签验有效');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
