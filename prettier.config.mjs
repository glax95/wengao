// Prettier 配置：只管格式，不管逻辑质量（逻辑交给 ESLint 与 tsc）
// 依赖：prettier（可选 prettier-plugin-tailwindcss，若项目用 Tailwind）
/** @type {import('prettier').Config} */
export default {
  semi: true,
  singleQuote: true,
  jsxSingleQuote: false,
  trailingComma: 'all',
  printWidth: 100,
  tabWidth: 2,
  arrowParens: 'always',
  endOfLine: 'lf',
  // 用 Tailwind 时取消下面注释，class 顺序会自动排序
  // plugins: ['prettier-plugin-tailwindcss'],
};
