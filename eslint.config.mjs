// ESLint 扁平配置（Next.js 15 / ESLint 9）
// 依赖：eslint eslint-config-next @eslint/eslintrc
// Next.js 16+ 可直接 `import next from 'eslint-config-next/flat'`，见文件末尾说明。
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FlatCompat } from '@eslint/eslintrc';

const __dirname = dirname(fileURLToPath(import.meta.url));
const compat = new FlatCompat({ baseDirectory: __dirname });

/** @type {import('eslint').Linter.Config[]} */
export default [
  {
    ignores: [
      '.next/**',
      'node_modules/**',
      'out/**',
      'dist/**',
      'coverage/**',
      'next-env.d.ts',
    ],
  },
  ...compat.extends('next/core-web-vitals', 'next/typescript'),
  {
    rules: {
      // 与 check_standards.py 的「禁止 any」「禁止 @ts-ignore」对齐，让错误在编辑器里就暴露
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        { 'ts-ignore': true, 'ts-expect-error': 'allow-with-description', 'ts-nocheck': true },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': ['warn', { prefer: 'type-imports' }],
      eqeqeq: ['error', 'always'],
      'prefer-const': 'error',
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },
  {
    // 配置脚本与构建脚本允许输出日志
    files: ['**/*.config.{js,mjs,ts}', 'scripts/**/*.{js,mjs,ts}'],
    rules: { 'no-console': 'off' },
  },
];

// Next.js 16 及以上若已支持扁平导出，可简化为：
//   import next from 'eslint-config-next/flat';
//   export default [...next.coreWebVitals, ...next.typescript, { rules: { ... } }];
// 升级前请先看官方 release notes，不要凭记忆改。
