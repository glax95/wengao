# 问稿（Wengao）外部代码审阅入口

问稿是一个 AI 原生的思想写作工作台：作者像聊天一样说想法，主编是唯一默认对话对象，其余 Agent 后台协作；L0–L4 驾驶等级控制 AI 接管程度。当前为**本地版**，仓库快照截至 P15 全阶段。

## 三条不变纪律

1. **无依据不落库**：草稿必须带非空 `trace`，指回作者原话/素材/规则 id；空 trace 被 `filterDrafts` 剔除。
2. **不给总分**：只报哪条没过、差在哪一句；TRACE 覆盖率与忠实度分开报告。
3. **核心规则作者签字**：8 条核心规则机械通过也须作者签字；书中规则默认关闭、启用后只认作者证据，作者可一键推翻 AI 自判。

## 审阅从哪里开始

| 主题 | 入口 |
|---|---|
| 最新阶段（P15 思想回顾与成长反馈） | `docs/P15-ITERATION-REPORT.md`、`docs/P15-DESIGN-REVIEW.md`、`docs/P15-QUALITY-EVALUATION.md` |
| 上一阶段（P14 意图理解与思想教练） | `docs/P14-ITERATION-REPORT.md`、`docs/P14.0-REVIEW.md`、`docs/P14-COACH-QUALITY-EVALUATION.md` |
| 记录可靠性（P13.8） | `docs/P13.8-ITERATION-REPORT.md`、`docs/P13.8-REVIEW.md` |
| 共享决策、任务与技术债 | `LEDGER.md`（多 Agent 唯一台账，追加式变更记录） |
| 视觉真源 | `DESIGN.md` |
| 数据模型与迁移 | `lib/db/schema.ts`、`db/migrations/*.sql`、`scripts/p13-migrate.mjs`（追加式 + checksum 锁定） |
| 业务与回归脚本 | `lib/`、`app/api/`、`scripts/check-*.mjs` |

## 本地运行

```bash
npm install
cp .env.example .env.local
# 填写 DATABASE_URL / SESSION_SECRET / APP_ENCRYPTION_KEY 等本地值
npm run db:dev          # 本地 Postgres（如已有可跳过）
npm run db:migrate:p13  # 0023–0032 迁移（含 P13.8 / P14 / P15）
npm run dev
```

## 门禁命令

```bash
npm run typecheck
npm run lint
npm run check          # 标准检查；当前 43 PASS / 0 FAIL / 1 既有 WARN
npm run build
```

阶段回归示例：`npm run check:p15-1-review`、`check:p15-2-relations`、`check:p15-3-topics`、`check:p15-4-growth`、`check:p15-5-jobs`、`check:p15-6-eval`；P13.8 与 P14 各有独立套件。

## 安全边界

- 业务层只认匿名 owner cookie（HMAC 签名），仓库内**没有真实用户数据、真实 Token 或签名 cookie**。
- `.env.local`、`backups/`、`.pgdata/` 已被 gitignore；测试脚本中的 `sk-*` 字符串均为假值，专门用来断言审计日志与导出包不泄漏密钥。
- 尚未部署公网；P15 评测使用构造的授权脱敏样本，真实用户授权样本与独立真人审阅仍是外部待办（见 `docs/P15-QUALITY-EVALUATION.md` 与 LEDGER 的 DEBT-034）。
