# P16 后台 Worker 运行约定

## 1. 唯一运行方式

P16 起，后台任务（思想回顾、选题发现、增量来源扫描）**只由独立进程运行**：

```bash
npm run worker:p15
```

- Web 服务（`npm run dev` / `npm run start`）不启动 Worker；
- 页面和 API 访问不再懒启动 Worker；
- `instrumentation.ts` 保持无副作用，避免 pg 被误打进 Edge bundle；
- 部署平台必须把这个命令作为常驻进程或独立容器启动。新内容写入只打事件，不依赖作者打开选题雷达页面。

可用环境变量：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DATABASE_URL` | 必填 | 本地 pg 或 Neon WebSocket 连接串 |
| `P15_POLL_MS` | 生产 15000 / 开发 5000 | 轮询间隔，最小 1000ms |
| `P15_WORKER_ENABLED` | 未设置即启用 | 设为 `0` 时进程启动后不轮询 |

## 2. 单主租约

多实例可以同时启动 `npm run worker:p15`，但同一时刻只有一个主节点工作：

- 租约表：`p157_worker_leases`；
- 租约键：`p157-worker`；
- 每个进程启动生成独立 `holder_id`；
- 每次 tick 前原子抢租：租约已过期或租约本就属于自己才成功；
- 主节点定时续租；租约丢失时中止正在执行的任务，避免旧主继续提交结果；
- 主节点失效后，租约到期，其他实例自动接管。

这里不用 PostgreSQL session advisory lock：Neon Serverless 经 WebSocket 连接池复用连接，同一会话不保证被同一 Worker 连续使用；数据库行租约在本地 pg 与 Neon 上语义一致。

## 3. 健康状态

每次真实轮询写一条心跳到 `p157_worker_heartbeats`，保留 24 小时。页面通过 `GET /api/p157/worker/status` 读取：

- `healthy`：租约未过期；
- `holderId`：当前主节点；
- `lastTickAt`：最近一次轮询；
- `lastSuccessAt`：最近一次无错误轮询；
- `lastError`：最近一次失败原因（已脱敏）。

租约过期或 Worker 未启动时，页面必须显示“后台发现未运行/暂不可用”，不能显示成正常运行。

## 4. 来源事件状态机

`p157_source_events` 的生命周期：

```text
pending ──claim──> processing ──成功──> processed
                      │
                      ├─失败──> failed ──claim──> processing
                      ├─租约超时且还可重试──> failed
                      ├─租约超时且 attempts 达上限──> dead_letter
                      └─来源删除/禁用/越权/类型不支持──> skipped
```

- 领取使用 `FOR UPDATE SKIP LOCKED`，同一事件不会被两个 Worker 同时处理；
- 领取时原子自增 `attempts` 并写 `lease_until`；
- 成功写 `processed` 与 `checkpoint_cursor`；
- 失败释放租约并保留错误原因，达到 4 次领取上限进 `dead_letter`；
- 无效来源明确 `skipped`，不会反复占用队列；
- 批次任务以事件窗口 checkpoint 为幂等依据，不绑定一个永远不会变化的旧事件 id。

## 5. 任务执行纪律

- 只有 `review` 与 `topic_discovery` 有真实异步执行器；其他类型不允许创建后由 Worker 标成 `done`；
- owner 未完成任务上限在 SQL `INSERT ... SELECT WHERE count < cap` 内原子判定，不依赖先 count 后 insert；
- 用户取消后，Worker 在模型返回后、结果落库前再次检查；被取消任务不再提交候选/回顾结果；
- 任务完成必须带真实 `resultRef`；来源事件只在对应任务成功后才标记 `processed`。

## 6. 本地验证

```bash
npm run db:dev          # 若本地 Postgres 未启动
npm run db:migrate:p13  # 应用追加迁移（含 0035）
npm run check:p16-worker
npm run check:p15-7-reliability
```
