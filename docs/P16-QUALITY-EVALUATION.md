# P16 质量评测与证据边界

> 证据分四层：**自动化结构断言**（真库脚本）、**真实 HTTP/数据库验证**（生产构建 + 独立 Worker）、**真实模型质量**、**作者主观验收**。
> 前两层不能替代后两层。本报告不把实施者自评、模型自评或脚本 PASS 写成真实模型质量或作者验收。

## 1. 样本与证据边界

- 自动化回归使用真实本地 Postgres，owner 为随机 UUID、内容为中文构造文本，测试结束不进入任何真实用户数据；
- HTTP 抽验对 `next start` 生产构建发真实请求，发现链路走 `rule` 模式，未调用真实模型、未注入 fetch；
- 真实 Worker 以独立进程 `npm run worker:p15` 运行，异步任务由 Worker 领取，不依赖页面访问；
- 需求 §13.3 要求的「不少于 5 个不同主题真实模型采访样本、每主题至少 3 轮」**尚未执行**，列为外部条件；
- 作者逐条主观验收（问题是否具体、是否重复、是否理解已有素材、是否帮助积累可写素材）**尚未执行**，不得宣称通过。

因此下文中「PASS」只表示对应的自动化断言或真实 HTTP 请求实际跑通，不表示真实模型输出质量或作者认可。

## 2. P15.7 质量闭环 20 场景台账（需求 §13.1）

| # | 场景 | 证据 | 判定 |
|---:|---|---|---|
| 1 | AI 独立于规则层发现跨来源语义关联 | `lib/p157/discover.ts`：`mode='ai'` 时 AI 分支独立于规则层，不要求规则先产出候选；`modelStatus` 区分 `rule/model/fallback/unconfigured` | 代码已实现；真实模型语义质量为外部条件 |
| 2 | AI 模型未配置时明确降级 | `check:p15-7-eval`：`诚实降级：无 Key 明确返回未配置，不生成假 AI 深度解释`；`check:p15-7-discovery`：无 Key 不调用 AI | PASS（自动化） |
| 3 | AI 调用失败/证据门禁失败不伪装成功 | `check:p15-7-eval`：`模型纪律：只有逐字命中真实来源的引用才能进入候选`；`check:p15-7-discovery`：虚假引用被拒 | PASS（自动化） |
| 4 | 同一范围首次扫描后增加素材可再次新建扫描任务 | `app/api/p157/discover/route.ts`：无 `requestKey` 时生成新 UUID，旧幂等键不阻断新扫描 | 代码已实现；未单独自动断言二次扫描 |
| 5 | 同一网络请求重放不会重复创建任务 | `check:p16-worker`：`任务并发：SQL 内原子限流，超限拒绝且幂等重放不重复建任务` | PASS（自动化） |
| 6 | 老于默认 cap 的来源仍可按时间范围检索 | `lib/p157/sources.ts`：日期过滤下推 SQL、分页 offset 后再返回；`check:p15-7-discovery`：全来源盘点与来源范围控制 | 代码 + 范围过滤断言 PASS；超 cap 时间检索未单独断言 |
| 7 | 多正文块写作作品按当前版本完整扫描 | `lib/p157/sources.ts`：取最新 `contentVersion` 的全部块并按 `ordinal` 拼接；`check:p15-7-discovery` 覆盖草稿作品来源 | 代码已实现；多块完整性未单独断言 |
| 8 | 新证据更新旧候选而不重复创建 | `check:p15-7-discovery`：`去重与增量：同 dedupeKey 不重复落库，只更新素材与版本` | PASS（自动化） |
| 9 | 相同主题不同角度不被错误合并 | `lib/p157/discover.ts`：`themeKeyOf(coreQuestion, angle)` 纳入角度；无 `themeKey` 的旧调用以 `dedupeKey` 兜底；旧回归恢复 | 代码修复 + 旧回归 PASS；角度区分未单独断言 |
| 10 | `thought_insight` 来源可从候选贯穿到正式 Topic 和采访 | `check:p15-7-discovery`：`思想洞察入源`；`check:p15-7-http`：候选转正式选题；`check:p16-interview`：Topic scope 采访 | PASS（分段自动化组合） |
| 11 | Worker 只有实际处理完成的任务才标记 done | `check:p16-worker`：`增量任务：批次事件完成后写 checkpoint，任务状态与结果一致`；`lib/p157/job-handler.ts` 对无执行器任务抛错 | PASS（自动化） |
| 12 | 不可处理事件不会永久阻塞增量队列 | `check:p16-worker`：删除/不存在来源 skipped、失败重试、过期回收、超限 dead-letter | PASS（自动化） |
| 13 | 新内容不依赖用户访问页面也能进入后台发现链路 | P16 移除 API 懒启动 Worker；`check:p16-worker` + 真实 HTTP 抽验中 `next start` + 独立 Worker 完成异步发现任务 | PASS（真实 Worker + HTTP） |
| 14 | 多 Worker 不会重复领取和处理 | `check:p16-worker`：`Worker 租约：抢主、互斥、续租、让主后接管`；`claimSourceEvents` 用 `FOR UPDATE SKIP LOCKED` | PASS（自动化，双实例租约模拟） |
| 15 | 取消发生在模型返回后时不写入部分候选 | `lib/p157/worker.ts`：模型返回后、`completeJob` 前再次检查 `AbortSignal` 与取消表；`check:p15-7-reliability`：取消后不回写结果或失败态 | 代码 + 取消一致性断言 PASS |
| 16 | 回顾与洞察保存失败后状态准确、可恢复 | `check:p16-worker`：`回顾恢复：partial 不被当缓存，重试生成新版本且不覆盖历史` | PASS（自动化） |
| 17 | 非法候选状态转换被拒绝 | `lib/repo/p157-candidates.ts`：`CandidateTransitionError`；路由 409；P15.7 回归恢复 | 代码已实现；未单独自动断言 |
| 18 | 合并缺失/越权 duplicateId 返回失败 | `check:p15-7-discovery`：`合并可追溯` 与 `owner 隔离：列表、详情、操作、合并均拒绝越权` | PASS（自动化） |
| 19 | 任务历史刷新后仍可见 | `check:p15-http` / `check:p15-7-http`：`GET /api/p15/jobs/[id]` 读真实任务状态 | PASS（真实 HTTP） |
| 20 | owner 隔离与 P13.8/P14/P15/P15.7 原有回归不退化 | 全量 27 套数据库回归 264 PASS + 3 套真实 HTTP 抽验 21 PASS，见 `docs/P16-ITERATION-REPORT.md` §5–§6 | PASS（自动化全量） |

## 3. P16 主题采访 20 场景台账（需求 §13.2）

| # | 场景 | 证据 | 判定 |
|---:|---|---|---|
| 1 | 从 P15.7 AI 候选作者确认后转成 Topic | `check:p15-7-http` 与 `check:p16-http`：候选经作者确认产生正式 Topic（HTTP 用 `rule` 模式保证可复现） | 规则链路 PASS；真实 AI 候选为外部条件 |
| 2 | 从 Topic 详情开始采访，Session 正确保存 topic scope | `check:p16-interview`：session.scopeType/scopeId 与首次采访绑定；`check:p16-http`：活动采访 scope 可读 | PASS（自动化 + HTTP） |
| 3 | 同一项目下不同 Topic 的采访上下文严格隔离 | `check:p16-scope`：`多 Topic 隔离：各自核心问题独立，不串题` | PASS（自动化） |
| 4 | 教练问题明确围绕该 Topic 的核心问题和角度 | `check:p16-scope`：`Topic 上下文：标题/核心问题/确认角度/证据缺口/来源位置齐全`、`Coach Prompt：Topic 字段、缺口、关联来源均显式成块` | PASS（自动化） |
| 5 | 采访读取 Topic 的原始来源和候选证据 | `check:p16-scope` 来源位置块；`check:p16-interview` 候选回链原始消息 | PASS（自动化） |
| 6 | 已回答的问题不会被重复提问 | P14 采访问题状态机沿用；`check:p14-2-session`：换题不重复 | PASS（P14 回归） |
| 7 | 「换个问题」切换到不同缺口或角度 | P14.7 真实模型样本 4 组换问全部切换缺口；规则兜底排除已覆盖 gapType | P14 证据 PASS；本轮 Topic scope 真实模型换问为外部条件 |
| 8 | 「跳过」后不再把该问题当未处理问题反复追问 | `interview-control` skip 落状态；`check:p14-2-session` 覆盖 | PASS（P14 回归） |
| 9 | 暂停后继续恢复原 Session 和问题历史 | `check:p14-2-session`：暂停恢复 | PASS（P14 回归） |
| 10 | 作者说「够了，开始写吧」时结束采访进入写作准备 | P14 意图分类 + `check:p14-2-session` 结束保留；P16 `writing-prep` API 可读 | 规则链路 PASS；真实模型语义理解为外部条件 |
| 11 | 一段长回答提炼多个候选，每条引用真实内容 | `check:p16-interview`：两次回答形成 2 条候选，`sourceMessageId` 均回到真实消息 | PASS（自动化，2 条候选） |
| 12 | AI 不得伪造回答中不存在的经历、时间、数字、人物或结果 | `check:p14-7-eval` 21 场景 + `check:p15-7-eval` 无来源数字为 0 + 不可信数据包装 | 规则/门禁 PASS；真实模型忠实度为外部条件 |
| 13 | 用户纠正 AI 后原回答保留，提炼更新为待确认/被修正 | `lib/agent/orchestrator.ts`：`evidenceKind='corrected'`；候选只新增不覆盖原消息；P14.5 回归 | 代码 + P14 回归 PASS；Topic scope 纠正样本未单独自动断言 |
| 14 | 作者拒绝候选后原始消息仍然存在 | `check:p14-5-candidates`：拒绝态与消息保留 | PASS（P14 回归） |
| 15 | 作者确认候选后进入正式思想资产并保留来源链路 | `check:p16-interview`：确认卡含 `topic/message/session` 完整 sourceRef | PASS（自动化） |
| 16 | 已确认素材进入 WritingContext，待确认素材单独分层 | `check:p16-interview`：四层隔离、未确认层不含 `source='confirmed'` | PASS（自动化） |
| 17 | Topic 转写作任务必须由作者显式确认 | `check:p16-interview`：采访结束 tasks=0，显式创建后 1；`check:p16-http`：写作准备 tasks=0 | PASS（自动化 + HTTP） |
| 18 | 写作上下文不把 AI 提问、AI 小结冒充作者原话 | `check:p16-interview` 分层断言；`check:p16-scope` Prompt 使用 `wrapUntrustedData()`，SYSTEM_RULE 禁止把 AI 角度说成作者立场 | PASS（自动化） |
| 19 | `turnId` 重放不重复调用模型、不重复生成候选 | `check:p14-6-turn-safety`：5 PASS，轮次幂等表 0030 | PASS（P14 回归） |
| 20 | 跨 owner/project/topic 的 ID 不能读取或写入 | `check:p16-scope`：项目/owner 隔离；`check:p16-http`：3 个 P16 接口跨 owner 404、跨 project 404、跨 Topic 候选确认 404 | PASS（自动化 + HTTP） |

## 4. 真实模型质量验证（需求 §13.3）

**状态：未执行，列为外部条件。** 不虚报 PASS，不把 `modelStatus='rule'` 的构造样本算作真实模型样本。

执行前置条件：作者授权的真实主题与素材、模型凭证、逐条评语记录位置。

采样计划（尚未执行）：

| 要求 | 计划 | 当前 |
|---|---|---|
| ≥5 个不同主题真实模型采访样本 | 由作者选 5 个真实 Topic，各自记录来源 id | 待采样 |
| 每主题 ≥3 轮，覆盖回答/换问/补充/结束 | 逐轮留存 turnId、问题、回答、候选、模型状态 | 待采样 |
| ≥2 个样本含冲突或反例素材 | 作者提供反例来源 id | 待采样 |
| ≥2 个样本含作者已写过的内容 | 关联已有写作输出 id 验证先读上下文 | 待采样 |
| 真实 AI 与规则 fallback 分开统计 | 按 `modelStatus` 分桶，不合并计算 | 台账待建 |
| 项目作者逐条判断 4 个问题 | 具体问题、是否重复、是否理解已有素材、是否帮助积累可写素材 | 待作者验收 |

十个评价维度（Topic 忠实度、上下文使用程度、缺口识别准确性、提问具体性、非重复性、来源真实性、回答提炼忠实度、对反例和边界的尊重、对作者纠正的响应、对最终写作的帮助）需在样本表逐条留空待填，不得由脚本代填。

## 5. 作者验收建议清单

| 维度 | 要问的问题 |
|---|---|
| 选题忠实 | 教练问题是否围绕我确认的那个选题，而不是泛泛的写作建议？ |
| 上下文使用 | 它是否读到了我已经确认的素材，没有让我重复说已经说过的内容？ |
| 缺口真实 | 它指出的缺口是不是真的缺，而不是模型臆想出来的？ |
| 原话边界 | 已确认素材、我的原话、未确认候选、AI 小结是否在界面上分得清楚？ |
| 反例尊重 | 我给的反例和边界有没有被保留，还是被一句结论抹平？ |
| 纠正响应 | 我纠正以后，原回答是否还在、提炼是否变成待确认？ |
| 写作帮助 | 写作准备页是否真的让我更容易下笔，且没有替我决定立场？ |
| 最终确认 | 我是否明确点过确认/创建写作任务？未点前不应进入思想资产或写作任务。 |

## 6. 未验证事项（必须如实保留）

1. 需求 §13.3 的真实模型采访样本与十维评分；
2. 作者逐条主观验收；
3. P13.8 DEBT-029 的两周真实用户使用验证；
4. 公网多副本部署下的 Neon WebSocket 事务与 Worker 单主实测（本地双实例租约回归已过，生产环境未跑）；
5. 超 cap 历史来源检索、多正文块完整性、非法候选状态转换三项虽已实现，但未单独写自动断言。
