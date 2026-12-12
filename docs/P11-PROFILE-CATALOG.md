# P11 Writing Task Profile 配置目录（问稿）

> 阶段：P11.0 只读复核产物。仅定义稳定分类与配置契约，**未写实现代码**。
> 需求真源：`requirements/wengao-p11-writing-profile-and-multiform-requirements.md` §4–18。
> 复用基线：现有规则库 `lib/standard/rules.ts`、六角色 `lib/agent/roles.ts`、写作上下文 `lib/agent/writing-context.ts`、BM25 `lib/agent/bm25.ts`、UX-7 导航与页面。

---

## 1. 三个独立维度

一个写作任务 = **内容形态 + 主要目的 + 可选次要目的 + 分发渠道 + 受众/约束**。三者不能合成一张分类表。

### 1.1 内容形态（只保留四类）

| ID | 中文名 | 覆盖范围 | 关键输出结构 |
|---|---|---|---|
| `long_form` | 长篇文本 | 公众号文章、博客、专栏、电子书、书籍与章节 | 章节 / 论点 / 论据 / 过渡 |
| `spoken_script` | 口播与视听脚本 | 抖音、视频号、小红书视频、B站、YouTube、播客 | 时间段 / 口播 / 画面 / 字幕 / CTA |
| `course` | 课程与教学内容 | 课程大纲、模块、课时、教案、讲稿、练习、测评 | 目标 / 模块 / 课时 / 活动 / 评价 |
| `research_document` | 研究与专业论证文稿 | 论文、研究报告、综述、白皮书 | 问题 / 方法 / 证据 / 论点 / 引用 / 局限 |

升级规则：现有四类无法覆盖新的输出结构与工作流时，才允许新增一级形态，并按新版本 Profile 处理。

### 1.2 写作目的

| ID | 中文名 | 用户目标 | 约束 |
|---|---|---|---|
| `share` | 分享与记录 | 分享经历、观察、思考 | 不强行改成说服 |
| `explain` | 解释与科普 | 让受众理解概念或机制 | 不编造来源 |
| `persuade` | 观点与说服 | 让受众理解/认同/重新考虑 | 必须给理由与反例边界 |
| `teach` | 教学与指导 | 让受众掌握知识或技能 | 目标-教学-评价需对齐 |
| `convert` | 获客与转化 | 推动明确的下一步行动 | 必须写清受众、价值承诺、行动路径 |
| `research` | 研究论证（专用） | 回答研究问题并给有边界的结论 | 仅用于 `research_document`，不是泛化风格标签 |

通用内容只允许一个主目的 + 一个可选次目的；`course` 主目的通常 `teach`，可带 `share`/`persuade`；次目的只添加辅助规则，不改变主结构。

### 1.3 分发渠道：渠道族 + 平台 Profile

| 渠道族 | 平台 Profile 示例 | 常见用途 |
|---|---|---|
| `article_platform` | 微信公众号、通用博客/专栏 | 长文、解释、观点、获客 |
| `short_video` | 抖音、小红书视频、微信视频号 | 口播/短视频脚本 |
| `long_video_audio` | B站、YouTube、播客 | 中长视频或音频 |
| `book_publishing` | 电子书、纸书、专栏出版 | 书籍与长篇文本 |
| `course_delivery` | 在线课程、直播课程、线下课程 | 课程与教学材料 |
| `academic_publishing` | 学位论文、期刊、会议论文 | 研究文稿 |
| `general` | 暂不指定 | 通用内容，不阻断写作 |

平台 Profile 必须记录 `version / source / source_url / effective_date / verified_at`；算法传闻不作为永久硬规则；渠道配置变化不得回写作者思想资产。

---

## 2. WritingTaskProfile 字段契约

```typescript
type ContentForm = 'long_form' | 'spoken_script' | 'course' | 'research_document';
type WritingPurpose = 'share' | 'explain' | 'persuade' | 'teach' | 'convert' | 'research';

interface WritingTaskProfile {
  contentForm: ContentForm;
  primaryPurpose: WritingPurpose;
  secondaryPurpose?: WritingPurpose;
  channelFamily: string;
  channelProfileId?: string;
  channelProfileVersion?: string;
  audience: { description: string; knowledgeLevel?: string; needs?: string[] };
  constraints: {
    targetLength?: { min?: number; max?: number; unit?: 'words' | 'characters' | 'pages' };
    targetDurationSeconds?: number;
    desiredTone?: string;
    callToAction?: string;
    specialRequirements?: string[];
  };
  workflowKey?: string;
  rubricKey?: string;
}
```

现有 `DraftTaskSpec`（`lib/agent/draft-spec.ts:11-39`）保留为兼容层；其中 `lengthHint` 已是必填字段（`draft-spec.ts:34,67`），P11 改为由 Profile 快照提供具体值，不再新增同名字段。另新增可选 `profileSnapshotId`、`outputSchema`、`blockTypes`；固定「300–600 字」（`draft-spec.ts:67`、`handlers.ts:492,550`）在 P11.3 移除，不再作为所有形态默认值。

### 2.1 不可变快照

每次生成/审校/消融都冻结一份 `ResolvedProfileSnapshot`：

- 内容形态、目的、渠道族、平台 Profile 版本；
- 受众、任务约束；
- 实际生效规则 id + version/contentHash + strength + 适用原因；
- 实际可用工具 id + version + 选择原因；
- workflow 版本、output schema 版本、rubric 版本、prompt 版本；
- 模型名、模型配置版本、可获得的生成参数。

快照只追加不修改；历史作品与实验引用快照，不引用动态「当前配置」。

### 2.2 自然语言识别与作者确认

用户输入示例：「帮我写一条 90 秒抖音口播，给中小企业老板看，讲清楚为什么买了 AI 工具却没有提高效率，最后希望吸引有落地需求的客户咨询。」

识别目标：形态=`spoken_script`、主目的=`convert`、渠道=`short_video`/抖音、受众=中小企业老板、时长=90 秒、CTA=咨询。

约束：识别结果先以可确认任务摘要展示；高置信字段预填可改；关键字段缺失只追问最影响策略的一个问题；未指定渠道用 `general`；明确改变目的/渠道时创建新 Profile 版本或新输出任务，不覆盖旧快照。

---

## 3. 规则元数据与解析

### 3.1 现有规则事实

- `EditorialRule = { id, uuid?, name, rule, plain, check, origin, stage, ask }`（`lib/standard/rules.ts:13-34`）。
- `rules` 表在 `db/schema.sql:63-77`；`rule_meta` 仅 `article_type / scene / expected / side_effect / priority`（`db/schema.sql:310-321`）。
- 有效规则由 `listEnabledRules()` 按 `project_rules.enabled` 过滤（`lib/repo/rules.ts:131-146`），无规则版本、强度，适用范围只有 stage + articleType/scene。

### 3.2 P11 规则元数据

每条规则需声明：`formScope[]`（或 all）、`purposeScope[]`、`channelScope[]`、`stageScope[]`、`strength=hard|soft`、`sourceType=system|book|author|channel`、`version`、`contentHash`、`canDisable`、`conflictNote`。

旧规则未配置适用范围时保持当前行为，不突然失效。

### 3.3 生效顺序（后层可细化，不可突破前层硬纪律）

1. 系统安全、来源真实性、作者原话保护、核心规则签字（**不可覆盖**）；
2. 通用写作规则；
3. 内容形态规则；
4. 主要目的规则；
5. 分发渠道规则；
6. 作者个人偏好；
7. 当前作品/任务明确约束；
8. 当前阶段局部规则。

具体性优先：任务明确要求 > 当前作品 > 渠道 > 目的 > 形态 > 作者全局。冲突无法自动消解时展示给作者，不静默选一条。规则加载说明里的条数必须来自真实解析结果，不写死。

---

## 4. Tool Registry 与六角色职责矩阵

### 4.1 工具元数据

`toolId / version / formScope[] / purposeScope[] / channelScope[] / stageScope[] / minDriveLevel / costLevel / usesLLM / hasSideEffect / inputSchema / outputSchema / failureFallback`。

原则：按阶段与必要性动态调用；确定性工作优先代码完成；不把所有工具 Prompt 塞进一次模型调用；模型不能绕过 owner 校验、驾驶等级和用户确认；每次调用记录原因、输入来源、输出摘要、状态、Token/耗时。

### 4.2 六角色矩阵（现有架构不新增 Agent）

| 角色 | 当前能力事实 | P11 按 Profile 变化 | 模型调用条件 |
|---|---|---|---|
| 主编 | 确定性 chiefNote（`handlers.ts:679-689`），`modelCapable=false`（`roles.ts:160-190`） | 解析任务、组织流程、管理 Profile 与作者确认；仍保持确定性 | 不调用模型 |
| 思想教练 | 有候选且配置时才润色（`handlers.ts:139-165`） | 按目的挖掘观点、受众价值、未解决问题 | configured + hasMaterial + level + budget |
| 研究员 | 纯 `searchKnowledge`（`handlers.ts:412-416`），`modelCapable=false` | 检索个人资产/知识源/证据，区分 supports/refutes/source | 不调用模型，检索确定性 |
| 结构编辑 | `handlers.ts:291-309` | 按形态生成文章结构/口播节拍/课程结构/研究结构 | configured + hasMaterial + level + budget |
| 写作编辑 | `handlers.ts:513-572`，当前输出「正文 + 末尾 TRACE」 | 按输出 Schema 生成结构化块，TRACE 按块/关键段落 | configured + hasMaterial + level + budget |
| 批判编辑 | 先门禁、配置时才模型审查（`handlers.ts:318-396`） | 按通用质量 + 形态 + 目的 + 渠道逐项检查 | 先确定性门禁，再按需模型 |

现有 `shouldInvokeModel()` 还要求 configured + hasMaterial + level + budget（`lib/agent/roles.ts:256-262`），路由 `orchestrator.ts:73-80`、dispatch `:462-467`。不得要求六角色每轮都调用模型。

### 4.3 共享工具能力

思想资产检索、跨项目个人知识检索、外部/知识源检索、来源与引用校验、观点关系与冲突检查、大纲/结构设计、内容起草、忠实度与来源覆盖检查、事实与论据检查、版本比较与恢复、输出格式化。

### 4.4 形态专用工具

| 形态 | 专用能力 |
|---|---|
| 长篇文本 | 章节规划、论证结构、章节连续性、重复检查、全书风格一致性 |
| 口播脚本 | 开场方案、口语化检查、时长估算、节奏检查、分镜/画面、字幕重点、CTA 检查 |
| 课程 | 学习目标、先修知识、模块规划、课时设计、练习/作业、测评、目标-教学-评价对齐 |
| 研究文稿 | 研究问题、文献矩阵、证据质量、方法审查、引用核验、论点-证据映射、结论边界 |

---

## 5. 四种形态的工作流与输出块

| 形态 | 工作流关键点 | 输出块类型 | 验收重点 |
|---|---|---|---|
| `long_form` | 兼容现有章节与书稿流程，区分文章/书籍体量 | `section` / `claim` / `evidence` / `transition` | 章节连贯，旧项目仍可原样阅读编辑 |
| `spoken_script` | 开场→冲突→展开→CTA，按秒排布 | `beat` / `spoken` / `visual` / `caption` / `cta` | 90 秒之类约束可计算；读出来自然；画面/字幕齐备 |
| `course` | 目标→先修→模块→课时→练习→评价 | `objective` / `module` / `lesson` / `activity` / `assessment` | 目标-教学-评价对齐，练习与评价不缺 |
| `research_document` | 问题→方法→证据→论证→边界 | `question` / `method` / `evidence` / `claim` / `citation` / `limitation` | 引用可核验，证据与结论边界明确，不编造 |

所有 AI 新内容进工作区做建议，作者逐块确认/采纳后才进正式输出；TRACE 按块或关键段落记录，不能只有整篇一个宽泛 ID 列表；校验失败不落库并如实报告。

---

## 6. 评价配置（四层，无总分）

> 需求真源 §17 写三层、§27 写四级；用户已于 2026-12-12 拍板采用四层：通用质量 / 内容形态 / 写作目的 / 分发渠道。不给总分，只列逐项证据与差异。

| 层级 | 维度示例 | 来源分离 |
|---|---|---|
| 通用质量 | 忠实度、来源覆盖、遗漏、事实风险、逻辑、表达 | `rule` / `ai` / `author` |
| 内容形态 | 长文连贯性 / 口播时长与节奏 / 课程对齐 / 研究证据链 | `rule` / `ai` / `author` / `reader|student` |
| 写作目的 | 解释清晰度 / 说服论证 / 教学达成 / 转化路径 | `author` / `reader` / `platform`（手动导入） |
| 分发渠道 | 平台规格符合度、标题/字幕/时长约束 | `rule`（带来源与核验日期）/ `platform`（手动） |

只展示逐项证据、问题与差异，不给综合总分/百分比完成度；样本不足的消融结论降低强度，不冒充显著结论。

---

## 7. 偏好作用范围

现有 `style_preferences` 只有全局或单项目（`lib/repo/style-preferences.ts:17-25`、`lib/style/preferences.ts:46-57`），生产读取只在 `handleDraft`（`handlers.ts:543-546`）。

P11 扩展范围：全局、内容形态、目的、渠道族/平台、单个作品/任务；`mode` 保留 observed/preferred/suggested，只有作者主动 `preferred` 且 enabled 才进起草；`observed`/`suggested` 只做展示与观察，不进 Prompt。冲突按 §3.3 具体性优先；每次采纳/修改/拒绝写 `style_feedback`，关联输出、块、turnId 与快照，但不自动固化成偏好。
