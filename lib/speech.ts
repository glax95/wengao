/**
 * 神经语音层（P4，七条强制规范第 4 条）。
 *
 * 浏览器 Web Speech API 的 speechSynthesis / SpeechRecognition 在现代引擎上
 * 背后就是神经网络音色（Edge=Azure Neural、Chrome=Google、Safari=Siri），
 * 是前端唯一无需自备服务的语音接口。两条纪律：
 * 1. 只能挑标记神经/自然/增强的音色；挑不到就不朗读，明说降级，不拿机械音冒充。
 * 2. 任何语音能力缺失时保留文本回退——文字始终在页面上，语音只是附加通道。
 *
 * 本文件只放可独立测试的纯函数；真正调用浏览器 API 的副作用在 SpeechButton / VoiceInput。
 */

export type NeuralVoice = {
  name: string;
  lang: string;
  localService: boolean;
};

/** 神经音色标记：各家命名不同，命中任一即视为神经音色。 */
const NEURAL_HINTS = [
  'neural',
  'natural',
  'nexus',
  'premium',
  'enhanced',
  'siri',
  'azure',
  'google 普通话',
  'google uk english',
  'google us english',
  'microsoft huihui',
  'microsoft xiaoxiao',
  'microsoft yunxi',
];

/** 中文语种前缀（zh-CN / zh_Hans / cmn 等）。 */
function isChineseLang(lang: string): boolean {
  const l = lang.toLowerCase().replace('_', '-');
  return l.startsWith('zh') || l.startsWith('cmn');
}

/** 是否为神经音色：靠引擎公开的音色名判定，不靠猜。 */
export function isNeuralVoice(voice: NeuralVoice): boolean {
  const name = voice.name.toLowerCase();
  return NEURAL_HINTS.some((hint) => name.includes(hint));
}

/**
 * 为朗读文本挑选音色：优先中文神经音色，其次任意神经音色，都没有返回 null。
 * 返回 null 时调用方必须走「当前设备没有可用的神经音色，文字已保留」的文本回退，
 * 不能退回系统默认机械音——那正是规范禁止的。
 */
export function pickNeuralVoice(voices: readonly NeuralVoice[], preferLang = 'zh'): NeuralVoice | null {
  const neural = voices.filter(isNeuralVoice);
  if (neural.length === 0) return null;
  const preferChinese = preferLang.toLowerCase().startsWith('zh');
  const matched = preferChinese ? neural.filter((v) => isChineseLang(v.lang)) : neural;
  const pool = matched.length > 0 ? matched : neural;
  // localService 优先：离线也能读，且延迟低；同档按名字稳定排序，结果可复现。
  return [...pool].sort(
    (a, b) => Number(b.localService) - Number(a.localService) || a.name.localeCompare(b.name),
  )[0] ?? null;
}

/**
 * 语音输入转写后的整理：只做空白归一，不改词义、不润色——原话纪律同样适用于口述。
 * 语音识别常把中文句尾多个语气词连写，这里不擅自删改，交作者自己定。
 */
export function normalizeTranscript(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

/** 不支持 / 被拒 / 无神经音色时给作者看的回退文案，明确说明文字仍在。 */
export function speechFallbackText(reason: 'unsupported' | 'denied' | 'no-neural' | 'error'): string {
  switch (reason) {
    case 'unsupported':
      return '当前浏览器不支持语音能力；文字已完整保留，可直接阅读或输入。';
    case 'denied':
      return '麦克风权限未授予；文字输入不受影响，可继续用键盘。';
    case 'no-neural':
      return '当前设备没有可用的神经音色，为避免机械音已停止朗读；文字已完整保留。';
    case 'error':
      return '语音服务暂时不可用；文字通道正常，可继续阅读或输入。';
  }
}
