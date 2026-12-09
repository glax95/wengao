# 问稿

**不代写的写作教练。** 它只做四件事：提问、质疑、判定、指路。稿子由作者自己写完。

- 技术栈：Next.js 前后端一体全栈 + Neon Serverless PostgreSQL（本地开发用 `embedded-postgres`）+ Drizzle
- 标准来源：知一 ONEHOUR 的非虚构出版硬标准（8 条核心规则，有机械检测）；另含《写作是门手艺（修订版）》57 条书中规则（默认关闭，按书挑选，人工证据判定）。每本书可自行启停，并可新增自己的规则

## 它不做什么

这几条不是产品文案，是代码结构决定的：

1. **不生成正文。** `lib/coach/engine.ts` 的返回类型 `CoachBrief` 里没有正文字段，`QuestionItem` 里只有问题。想代写也没有出口。
2. **不润色原话。** 访谈里作者写下的字原样入库（`interviews.answer`），不摘要、不改写。
3. **不给分数。** 只报「哪几条没过、差多少」，不报「质量 92 分」。
4. **不粉饰未过项。** 审校判定里 `pass` 必须带 `evidence`；缺失的条目按未通过处理，不自动补成通过。

## 它做什么

六个阶段，每个阶段都由同一套标准驱动；写作是章纲页点进去的子页：

| 阶段 | 页面 | 教练在这里做什么 |
|---|---|---|
| 00 规则 | `/studio/[id]/rules` | 关闭不需要的核心规则、按书启用书中规则，新增自己的规则；每本书独立配置 |
| 01 概览 | `/studio/[id]` | 只给一个「下一步」，按缺口优先级算出来 |
| 02 立项 | `/studio/[id]/setup` | 七项地基：命题、读者、承诺、模型类型、框架名、框架部件、边界。缺哪项问哪项 |
| 03 访谈 | `/studio/[id]/interview` | 八类素材出题，答得短就追问一句，答得够长就放行 |
| 04 章纲 | `/studio/[id]/outline` | 每章一句 30–60 字的结论 + 一个「删掉会缺什么」 |
| 写作（子页） | `/studio/[id]/chapter/[chapterId]` | 左边章节、中间稿纸、右边朱批；门禁实时算，保存时服务端再算一遍 |
| 05 审校 | `/studio/[id]/audit` | 按启用的规则逐条判，通过要给证据；书中规则和自定义规则只认作者写下的证据 |
| 06 交付 | `/studio/[id]/export` | 导出前先看这本书现在是什么水平 |

## 预置规则（新作者的起点，可启停可扩充）

下表是首次进入时写进作者规则库的预置规则，不是写死在引擎里的固定清单。每本书可以只启用其中几条，也可以新增自定义规则。预置规则只能开关，自定义规则可编辑、删除；关闭的规则不再参与门禁、朱批和审校。

| id | 名称 | 机械可测的部分 |
|---|---|---|
| `claim` | 一章一个主张，结论先行 | 要点 30–60 字；小节 ≥3；无空标题、无疑问式标题 |
| `mechanism` | 给机制，不只给结论 | 每章因果词 ≥2 处 |
| `evidence` | 证据具体、可追溯 | 无「研究表明」类无来源归因；多数章有数字或具名引用 |
| `framework` | 一个能复用的框架 | 框架名 + ≥3 个部件；第 1 章逐字写出框架句 |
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
  studio/            工作台：规则、概览、立项、访谈、章纲、写作、审校、导出
  api/export/[id]/   导出 Markdown（只拼装作者已写的字）
  standards/         预置规则公开页（与门禁共用同一份文本）
lib/
  standard/          规则类型、核心种子、书中规则包、机械门禁、模型分类、独立审校
  coach/             题库与朱批引擎
  db/ repo/ auth/    数据层、仓储层、匿名会话
db/schema.sql        与 Drizzle schema 逐列对应的迁移脚本
LEDGER.md            多 Agent 台账：所有权、任务、变更、契约、技术债
```
