# 问稿

**AI 原生的思想写作工作台。** 用户像聊天一样说想法，六个 Agent 协作把零散观点变成文章；可随时调 L0–L4 驾驶等级决定 AI 接管多少。方向文档见 `docs/01`、`docs/02`，改造规格见 `docs/00-改造计划-L3.md`。

> 当前状态：P0–P4 全部完成（数据底座 → 写作闭环 → 知识接入 → 风格增长 → 双主题合规打磨）。主入口是 `/studio/[id]/workbench` 工作台；设置页在 `/settings`（黑白双主题、字号调节、自备 Key）；关于页在 `/about`。旧六阶段页面读取时映射旧表、已一次性下线（决策 Q5），旧数据不回填也不删除。

- 技术栈：Next.js 前后端一体全栈 + Neon Serverless PostgreSQL（本地开发用 `embedded-postgres`）+ Drizzle
- 标准来源：知一 ONEHOUR 的非虚构出版硬标准（8 条核心规则，有机械检测）；另含《写作是门手艺（修订版）》57 条书中规则（默认关闭，按书挑选，人工证据判定）。每本书可自行启停，并可新增自己的规则

## 三条不变的纪律

按决策 Q9，工作台放开 AI 起草，但以下底线由代码结构保证，不靠提示词自律：

1. **无依据不落库。** AI 草稿必须带非空 `trace`（指回作者原话/素材/规则 id），`filterDrafts` 会剔除空 trace 的段落。作者原话原样入库（`interviews.answer`），不摘要、不改写。
2. **不给分数。** 只报「哪几条没过、差在哪一句」，不报「质量 92 分」。
3. **核心规则作者签字。** 8 条核心规则即便机械判定通过，缺作者签字也压成未过；书中/自定义规则允许 AI 按证据自判，但作者可一键推翻。不粉饰未过项。

## 它做什么

主入口是一个三栏工作台：左侧创作导航、中间主对话空间、右侧动态工作区。你像聊天一样说想法，主编是唯一对话对象，其他角色在后台协作。

| 区域 / 页面 | 路径 | 这里做什么 |
|---|---|---|
| 工作台 | `/studio/[id]/workbench` | 群聊说想法 → 思想教练追问与素材捕捉 → 结构编辑出框架 → 写作编辑按框架起草 → 批判编辑逐章审查；顶部 L0–L4 驾驶控件随时切换 |
| 知识库 | `/studio/[id]/knowledge` | 粘贴 / 文件 / 最小 API 登记知识源，凭证服务端加密、可撤销；研究员检索带出处、论点与反证 |
| 写作 DNA | `/studio/[id]/dna` | 五维确定性统计，只算作者正文与 `source=user` 素材，证据可数、不给总分 |
| 作品增长 | `/studio/[id]/growth` | 作品档案、真实指标补录/文件导入、AI 复盘、单变量增长实验、复盘结论反向沉淀 |
| 规则库 | `/studio/[id]/rules` | 关闭不需要的核心规则、按书启用书中规则，新增自己的规则；每本书独立配置 |
| 审校 / 交付 | `/studio/[id]/audit`、`/export` | 按启用规则逐条判、给证据；导出前看这本书现在是什么水平 |
| 设置 | `/settings` | 黑白双主题、字号调节、自备 Key 与每日用量 |

旧六阶段页面（概览/立项/访谈/章纲/写作）仍可从工作台进入，读取时映射旧表数据，不属于主流程。

## 预置规则（新作者的起点，可启停可扩充）

下表是首次进入时写进作者规则库的预置规则，不是写死在引擎里的固定清单。每本书可以只启用其中几条，也可以新增自定义规则。预置规则只能开关，自定义规则可编辑、删除；关闭的规则不再参与门禁、朱批和审校。

| id | 名称 | 机械可测的部分 |
|---|---|---|
| `claim` | 一章一个主张，结论先行 | 要点 30–60 字；小节 ≥3；无空标题、无疑问式标题 |
| `mechanism` | 给机制，不只给结论 | 每章因果词 ≥2 处 |
| `evidence` | 证据具体、可追溯 | 无「研究表明」类无来源归因；多数章有数字或具名引用 |
| `framework` | 一个能复用的框架 | 框架名 + ≥3 个部件；框架部件在正文中出现即可，不逐字校验 |
| `boundary` | 写清边界与反例 | 每章有失效条件 ≥1、误区/反例 ≥1；立项页写了边界 |
| `structure` | 结构从材料里长出来 | 每章写了删除缺口；标题不重复；正文 ≥1100 字 |
| `prose` | 删掉一半，说人话 | 8 类 AI 腔 0 处；禁感叹号、emoji、占位符 |
| `consistency` | 全书自洽 | 框架部件在正文中都出现过 |

### 书中规则包

`lib/standard/book-rules.ts` 收录刘军强《写作是门手艺（修订版）》57 条规则，以附录「写作伴手礼」36 条为骨架，并提炼各章正文的判据（提问、文献、论证、结构、词句段、故事、读者意识等）。它们随规则库种子化，但**新项目默认关闭**——由作者在规则页按书挑选，避免几十条软规则淹没核心门禁。

书中规则的定位与核心规则不同：

- 没有机械检测器，不进朱批、不进机械门禁、不参与追问；
- 启用后由作者在审校页逐条写证据判定，无证据一律未过，工具不代判通过；
- 与预置规则一样不可改名、不可删除，只能开关。

机械门禁的阈值写在 `lib/standard/gates.ts`，与知一编辑部 `production-gates.md` 一致，一条不降；只对这本书启用的规则生效。书中规则和自定义规则都没有内置检测器，只能由作者在审校页写证据，工具不代判通过。

## 起步

```bash
cp .env.example .env.local      # 填 DATABASE_URL / SESSION_SECRET / PG_DEV_*，不要提交
npm install

# 本地开发数据库（真实 Postgres，数据落在 ./.pgdata，已忽略）
npm run db:dev                  # 终端 A，前台运行
npm run db:migrate              # 终端 B，建表
npm run dev                     # 终端 C
```

生产环境把 `DATABASE_URL` 指向 Neon 即可，`db:dev` 不参与部署。

## 交付前必做

```bash
npm run typecheck            # tsc --noEmit 零错误
npm run check                # 应用开发标准自检（Windows 用 npm run check:win）
npm run check:token          # 生产缺 SESSION_SECRET 必须拒签拒验
npm run check:rules          # 直连仓储与引擎的真实回归：种子/启停/书中规则/跨书隔离/owner 校验/人工证据/零规则（需本地库）
npm run check:workbench      # P0 地基真实回归：新表/旧数据可读/版本冲突/驾驶等级/归属校验/Q9 签字/来源纪律（需本地库）
npm run check:llm            # LLM 统一接口真实回归：配置解析/降级/空正文拒绝/错误分类/配额计数（配额部分需本地库）
npm run check:pipeline       # P1 群聊编排真实回归：意图路由/草稿 trace/取消状态/降级不伪造
npm run check:research       # P2 检索真实回归：分词/反证/撤销源隔离/四类来源/编排透传
npm run check:growth         # P3 增长真实回归：DNA 五维/数字白名单/单变量/越权
npm run check:polish         # P4 打磨真实回归：双主题令牌/字号乘数/神经音色筛选/文件导入/配额退还
npm run build                # 生产构建
npm run start                # 另开终端；下面这条回归需要服务在跑
npm run check:guest          # 新访客能拿到会话 cookie，点按钮不再被弹回首页
```

自检 FAIL 一律修完再交；WARN 逐条登记到 `LEDGER.md` 第 7 章技术债。
生产环境必须配置 `SESSION_SECRET`，否则会话签发直接报错，不会静默降级成可伪造的裸编号。

## 两个环境坑（都记在台账 DEBT 里）

1. **CSP 必须放行内联脚本。** Next.js 的 RSC 数据与启动脚本是内联 `<script>`，`script-src 'self'` 会让页面「能看但不能用」——输入框不响应、自动保存不触发。见 `next.config.ts` 注释。
2. **构建时若 `NODE_OPTIONS` 注入了文件系统沙箱 shim**，webpack 缓存写入会失败（`Caching failed for pack`）。用 `NODE_OPTIONS= npx next build` 绕过，普通机器不需要。

## 目录

```
app/
  studio/[id]/workbench/  主工作台（群聊 + 动态工作区三栏 + L0–L4 驾驶）
  studio/[id]/knowledge/  知识源登记与检索
  studio/[id]/dna/        写作 DNA 五维画像
  studio/[id]/growth/     作品档案与增长实验
  studio/[id]/rules|audit|export/  规则库、审校、交付
  api/chat/              群聊 SSE（路由内鉴权，按 owner 解析模型配置）
  api/knowledge/         知识源 GET/POST/DELETE（凭证加密、响应不含密文）
  api/dna|works/         DNA 与增长接口
  settings/              黑白双主题、字号调节、自备 Key
  standards/ about/      预置规则公开页、产品定位页
lib/
  agent/                 六角色编排、检索、DNA、复盘、语音与导入纯函数
  llm/ crypto/           统一模型接口与配额、凭证加密
  standard/ coach/       规则引擎、门禁、审校、题库与朱批
  repo/ db/ auth/        仓储、数据层、匿名会话
  preferences.ts speech.ts  展示偏好与神经语音判定（纯函数）
db/schema.sql           与 Drizzle schema 逐列对应的迁移脚本
LEDGER.md               多 Agent 台账：所有权、任务、变更、契约、技术债
docs/00-改造计划-L3.md   P0–P4 改造规格与 11 项决策记录
```
