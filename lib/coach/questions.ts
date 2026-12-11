/**
 * 访谈题库。
 *
 * P0 起题目可由思想教练 Agent 动态注入（extraQuestions），并携带可选的角色与
 * 来源字段；但题库本身仍只存问题，不存范文。作者的原话永远以 original 为准，
 * Agent 归一化的答案句放 answer，两者不互相覆盖。
 */

import type { AgentRole } from '@/lib/agent/types';

export type QuestionTag =
  | 'scene'
  | 'mechanism'
  | 'evidence'
  | 'boundary'
  | 'misconception'
  | 'action'
  | 'reader'
  | 'structure';

export type QuestionItem = {
  tag: QuestionTag;
  /** 主问题 */
  text: string;
  /** 作者答得太短时，用它继续逼 */
  followUps: string[];
  /** 挂在哪条标准上 */
  ruleId: string;
  /** 由哪个 Agent 角色提出；静态题库没有值时视为思想教练 */
  agentRole?: AgentRole;
  /** Agent 归一化的答案句；作者原话仍存 interviews.answer，不用它覆盖 */
  answer?: string;
};

export const TAG_LABELS: Record<QuestionTag, string> = {
  scene: '具体场景',
  mechanism: '机制',
  evidence: '证据',
  boundary: '边界',
  misconception: '误区',
  action: '动作',
  reader: '读者',
  structure: '结构',
};

export const QUESTION_BANK: QuestionItem[] = [
  {
    tag: 'scene',
    ruleId: 'evidence',
    text: '写一件你亲眼见过的事：时间、地点、在场的人、当时发生了什么。不要总结，只要细节。',
    followUps: [
      '这件事里最让你意外的一个细节是什么？',
      '如果换一个人在场，他看到的会有什么不同？',
    ],
  },
  {
    tag: 'scene',
    ruleId: 'prose',
    text: '你第一次意识到这个问题，是在哪个具体场景里？那时你在做什么？',
    followUps: ['当时你说了哪句话？原话怎么说的？', '那天之后你改了什么动作？'],
  },
  {
    tag: 'mechanism',
    ruleId: 'mechanism',
    text: '为什么会出现这个结果？把中间那一步补出来：A 发生之后，具体是哪一环导致 B？',
    followUps: [
      '如果跳过你刚才说的那一环，结果会变成什么？',
      '这个因果链在什么条件下会断？',
    ],
  },
  {
    tag: 'mechanism',
    ruleId: 'mechanism',
    text: '把你最有把握的一条结论反过来做，会发生什么？这说明真正起作用的是哪一环？',
    followUps: ['有没有一次反过来做却仍然成功的例子？为什么？'],
  },
  {
    tag: 'evidence',
    ruleId: 'evidence',
    text: '你刚才说的这个判断，凭什么知道？是亲身经历、看到的数据，还是别人的说法？',
    followUps: [
      '如果是数据：哪一份、哪一年、谁统计的？',
      '如果是别人的说法：谁说的，原话是什么？',
      '如果只是感觉：那就写「这是我的判断」，别写成事实。',
    ],
  },
  {
    tag: 'evidence',
    ruleId: 'evidence',
    text: '书里要用的案例，你能说清主体、时间、条件和结果这四件事吗？缺哪一件？',
    followUps: ['缺的那一件，能不能用你自己的一手材料补上？补不上就换一个案例。'],
  },
  {
    tag: 'boundary',
    ruleId: 'boundary',
    text: '这套做法在什么情况下会失效？说一个你亲眼见过的失效现场。',
    followUps: ['哪一类人照着做反而会更糟？为什么？', '如果资源只有一半，这套做法还成立吗？'],
  },
  {
    tag: 'boundary',
    ruleId: 'boundary',
    text: '有没有一次，你按自己写的方法做了，结果却失败？那次失败暴露了什么前提？',
    followUps: ['这个前提如果不成立，读者应该退回到哪一步？'],
  },
  {
    tag: 'misconception',
    ruleId: 'boundary',
    text: '大多数人在这一步最容易犯的错是什么？他们通常会怎么想？',
    followUps: ['你自己犯过这个错吗？当时是怎么发现的？'],
  },
  {
    tag: 'misconception',
    ruleId: 'boundary',
    text: '有没有一个反直觉的实例：看起来该失败，结果却成功了？',
    followUps: ['它推翻了哪条常识？你原来的解释错在哪？'],
  },
  {
    tag: 'action',
    ruleId: 'framework',
    text: '读者读完这一章，明天早上能做的第一件具体的事是什么？写清第一步的动作和判断标准。',
    followUps: ['他怎么知道自己做对了？给一个可观察的判据。', '这件事最少要花多久？超过一小时就再拆小。'],
  },
  {
    tag: 'reader',
    ruleId: 'claim',
    text: '这本书写给谁？说一个具体的人：他的处境、他试过什么、他卡在哪。',
    followUps: ['他现在会去搜什么词？', '他读到哪一句会觉得「这说的就是我」？'],
  },
  {
    tag: 'structure',
    ruleId: 'structure',
    text: '删掉这一章，全书会缺什么？说不出缺口，它就是可删的。',
    followUps: ['这一章建立在上一章的哪个结论之上？', '如果把它挪到第一章，会破坏什么？'],
  },
];

/** 取某一类素材的全部问题，用于「换个方向再问」的展开。 */
export function questionsByTag(tag: QuestionTag): QuestionItem[] {
  return QUESTION_BANK.filter((q) => q.tag === tag);
}
