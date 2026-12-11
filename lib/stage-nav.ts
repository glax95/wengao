/**
 * UX-7.2：五阶段导航的路由语义映射（纯函数，无 React/无路由依赖，可独立测试）。
 *
 * 纪律：当前阶段由「当前路径」决定，不由导航目标链接或第一章 id 决定。
 * 任意 /chapter/:id 都映射到「写作」；辅助页映射到 null（更多工具态），绝不回退构思。
 */

export const STAGE_KEYS = ['workbench', 'outline', 'chapter', 'audit', 'export'] as const;
export type StageKey = (typeof STAGE_KEYS)[number];

/** 由当前路径解析阶段；返回 null 表示辅助工具页，没有任何主阶段被选中。 */
export function stageFromPath(pathname: string, projectId: string): StageKey | null {
  // 归一化：去 query/hash、去尾斜杠，避免字符串全匹配导致状态丢失。
  const clean = pathname.split(/[?#]/, 1)[0]?.replace(/\/+$/, '') ?? '';
  const base = `/studio/${projectId}`.replace(/\/+$/, '');
  if (!clean.startsWith(base)) return null;
  const rest = clean.slice(base.length); // 例如 /chapter/uuid、/workbench、''（概览）
  if (rest === '/workbench') return 'workbench';
  if (rest === '/outline') return 'outline';
  if (/^\/chapter\/[^/]+/.test(rest)) return 'chapter';
  if (rest === '/audit') return 'audit';
  if (rest === '/export') return 'export';
  // 概览根路径与所有辅助页（setup/interview/knowledge/rules/dna/growth/ablation…）都无主阶段。
  return null;
}

/**
 * 计算导航选中态。写作阶段在无章节时不选中（否则与结构同指大纲造成双选），
 * 且任何时刻最多一个主阶段为 active。
 */
export function resolveStageState(input: {
  pathname: string;
  projectId: string;
  chapterCount: number;
}): { active: StageKey | null; auxiliary: boolean } {
  const semantic = stageFromPath(input.pathname, input.projectId);
  if (semantic === null) {
    return { active: null, auxiliary: true };
  }
  if (semantic === 'chapter' && input.chapterCount === 0) {
    // 无章节时不出现写作选中；这是异常边界，归为无主阶段，不回退构思。
    return { active: null, auxiliary: true };
  }
  return { active: semantic, auxiliary: false };
}
