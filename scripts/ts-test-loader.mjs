/**
 * 只给回归脚本用的 TS 加载器：解析 @/ 别名、补齐相对路径的 .ts 后缀，
 * 把 server-only 替换成空模块。不改产品代码，也不参与 Next 构建。
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function candidate(spec) {
  const base = path.resolve(root, spec);
  for (const file of [base, `${base}.ts`, path.join(base, 'index.ts')]) {
    if (existsSync(file) && file.endsWith('.ts')) return file;
  }
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'server-only') {
    return { url: 'data:text/javascript,', shortCircuit: true };
  }
  if (specifier.startsWith('@/')) {
    const file = candidate(specifier.slice(2));
    if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
  }
  if (specifier.startsWith('.') && context.parentURL?.endsWith('.ts')) {
    const parentDir = path.dirname(fileURLToPath(context.parentURL));
    const file = candidate(path.relative(root, path.resolve(parentDir, specifier)));
    if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.endsWith('.ts')) {
    const source = readFileSync(fileURLToPath(url), 'utf8');
    const output = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        verbatimModuleSyntax: true,
      },
    }).outputText;
    return { format: 'module', source: output, shortCircuit: true };
  }
  return nextLoad(url, context);
}
