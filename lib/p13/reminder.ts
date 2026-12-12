/**
 * P13.6 应用内轻提示（纯函数）：默认关闭、用户显式授权 in_app 渠道后才可能出现。
 * 文案只邀请，不暗示断签/连续中断；按 owner 本地时区与本地自然日限一次。
 */
import { localDateOf } from './date';

export type ReminderSettings = {
  enabled: boolean;
  /** HH:mm，按 owner 本地时区解释。 */
  time: string;
  timezone: string;
  /** ISO 时刻；早于等于 now 视为暂停结束。 */
  pausedUntil: string | null;
  /** 只有 'in_app' 是合法渠道；其他渠道一律不发送。 */
  channel: string;
};

export type ReminderContext = {
  settings: ReminderSettings;
  now: Date;
  lastShownLocalDate: string | null;
  todayRecorded: boolean;
  hasCarry: boolean;
};

export type ReminderDecision = { show: boolean; text: string; reason: string };

const REMINDER_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const FORBIDDEN_REMINDER_PHRASES = ['连续', '断签', '失去', '再不', '未完成', '落后'];

/** 校验 24 小时制的 HH:mm；不合法时不静默回退。 */
export function isValidReminderTime(value: string): boolean {
  return REMINDER_TIME.test(value);
}

/** 按 IANA 时区取本地 HH:mm，不用 UTC 时刻直接比较。 */
export function localTimeOf(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('hour')}:${get('minute')}`;
}

/**
 * 只生成需求允许的温和邀请。已经记过一笔且没有可继续的写作任务时，不打扰。
 */
export function gentleReminderText(todayRecorded: boolean, hasCarry: boolean): string {
  if (!todayRecorded) return '有空时，给今天留下一笔。';
  if (hasCarry) return '上次的写作还可以从这里继续。';
  return '';
}

/**
 * 决定是否展示一次轻提示。不展示的理由如实返回，便于回归验证。
 */
export function shouldShowInAppReminder(context: ReminderContext): ReminderDecision {
  const { settings, now } = context;
  if (!settings.enabled) return { show: false, text: '', reason: '用户未开启' };
  if (settings.channel !== 'in_app') return { show: false, text: '', reason: '未授权应用内渠道' };
  if (settings.pausedUntil && Date.parse(settings.pausedUntil) > now.getTime()) {
    return { show: false, text: '', reason: '暂停期内' };
  }
  const today = localDateOf(now, settings.timezone);
  if (context.lastShownLocalDate === today) return { show: false, text: '', reason: '今天已提示过' };
  if (localTimeOf(now, settings.timezone) < settings.time) {
    return { show: false, text: '', reason: '未到用户设定的本地时间' };
  }
  const text = gentleReminderText(context.todayRecorded, context.hasCarry);
  if (!text) return { show: false, text: '', reason: '今天无需打扰' };
  if (FORBIDDEN_REMINDER_PHRASES.some((phrase) => text.includes(phrase))) {
    return { show: false, text: '', reason: '文案含催促用语，已拦截' };
  }
  return { show: true, text, reason: '已授权且到点' };
}
