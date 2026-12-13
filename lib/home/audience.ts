/**
 * 首页受众判定（纯函数）。
 *
 * 判定口径：只看当前 owner 名下是否已有真实数据，不看 cookie 是否存在——
 * middleware 会在首次访问时签发匿名 owner，cookie 本身不代表「老用户」。
 *
 * 未来接入用户系统时，业务数据仍按 ownerId 归属；只需替换 ownerId 的解析来源
 * （getOwnerId），这里的判定逻辑与工作台展示都无需重写。
 */

export type AudienceSignals = {
  projectCount: number;
  writingOutputCount: number;
  dailyEntryCount: number;
  topicCount: number;
};

export type HomeAudience = 'new' | 'returning';

/** 任一类真实数据存在即为回访用户；全空才是新用户。 */
export function classifyHomeAudience(signals: AudienceSignals): HomeAudience {
  const { projectCount, writingOutputCount, dailyEntryCount, topicCount } = signals;
  return projectCount > 0 || writingOutputCount > 0 || dailyEntryCount > 0 || topicCount > 0
    ? 'returning'
    : 'new';
}

/** 项目状态的可读标签；未知状态原样返回，不编造。 */
const PROJECT_STATUS_LABELS: Record<string, string> = {
  setup: '立项中',
  writing: '写作中',
  auditing: '审校中',
  done: '已完成',
};

export function projectStatusLabel(status: string): string {
  return PROJECT_STATUS_LABELS[status] ?? status;
}

/**
 * 项目的「继续工作」入口：只按真实状态跳转，不假装知道下一步动作。
 * setup 回立项页；其余进工作台（写作输出列表），在那里按真实块继续。
 */
export function projectEntryHref(projectId: string, status: string): string {
  return status === 'setup' ? `/studio/${projectId}/setup` : `/studio/${projectId}/outputs`;
}
