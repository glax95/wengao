# P8 密钥管理与加密边界（问稿）

> 本文是 P8.7 / P8.6 的长期真源，记录密钥派生、密文格式、轮换与备份加密的现行实现与纪律。
> 作者级密钥、数据与系统密钥严格分离；任何改动不得回退到「一个 SESSION_SECRET 包打天下」。

## 1. 密钥清单与用途边界

| 环境变量 | 用途 | 不得混用 |
|---|---|---|
| `SESSION_SECRET` | 作者 cookie 签名（HMAC）+ 历史 v1 密文解密 | 不再用于新写入的数据加密 |
| `APP_ENCRYPTION_KEY` | 新写入的 BYOK 模型 Key、知识源凭证加密（v2 格式） | 不用于 cookie 签名；与备份密钥分离 |
| `BACKUP_ENCRYPTION_KEY` | 数据库备份文件加密（`wgbk2` 格式） | 不用于行级数据加密；离线保管 |

豁免：未配置 `APP_ENCRYPTION_KEY` 时，`encryptSecret` 回退到 v1（`SESSION_SECRET` 派生）以保证本地/免密钥环境可用；新部署应显式配置 v2 密钥。

## 2. 密文格式

- v1（兼容读）：`v1:<iv>:<tag>:<ciphertext>`，AES-256-GCM，密钥 = `sha256(SESSION_SECRET)`（见 `lib/crypto/secret.ts`）。
- v2（现行写）：`v2:<keyId>:<iv>:<tag>:<ciphertext>`，AES-256-GCM，密钥 = 从 `APP_ENCRYPTION_KEY` 派生；`keyId` 供未来多密钥轮换识别。
- 备份：`wgbk2:sha256:<salt>:<iv>:<tag>:<ciphertext>`，口令/密钥材料 + 随机 salt 经 SHA-256 派生 32 字节密钥，AES-256-GCM（见 `lib/crypto/backup.ts`）。

不可读（密钥错误/密文损坏）时：`decryptSecret` 返回空串，绝不返回明文片段或抛给用户原始错误；`decryptSecretDetailed` 供轮换脚本区分 `unreadable`。

## 3. 轮换纪律（`scripts/rotate-encryption-key.mjs`）

- 默认 dry-run：只统计 `llm_settings.api_key_encrypted` 与 `knowledge_sources.credential` 里 v1/v2 行数，不写库。
- `--apply` 才逐行事务重写 v1 → v2；单行失败保留原密文、记录 id，不中断其余行。
- 日志只输出行数与 id，绝不输出明文 Key、apiKey、token。
- 轮换前必须备份；轮换后在隔离环境验证 v2 行可解密、v1 历史行仍可读，再考虑移除旧密钥。
- 命令：`npm run keys:rotate`（需 `.env.local`，生产环境走受控运维通道）。

## 4. 备份加密与恢复

- `npm run db:backup -- --encrypt`（需 `BACKUP_ENCRYPTION_KEY`）生成 `.wgbk2` 文件 + SHA-256 校验和，文件权限 0600。
- `npm run db:restore` 自动识别文件头：明文 v1 备份兼容旧流程；`wgbk2` 先校验校验和、再解密（GCM tag 校验 = 错误密钥/篡改在进入 schema 检查前就拒绝）。
- 生产库恢复必须显式确认目标；备份加密密钥离线保管，不与数据库同机存放。

## 5. 日志与追踪的脱敏边界

- `llm_calls` 审计只存 promptHash / 用途 / provider / model / token / 延迟 / 重试次数 / 失败类别，不存完整 Prompt 与 Key。
- `traceByTurnId`（P8.10）只返回 id 与安全元数据；回归 `check:p8-trace` 断言联查结果不含正文/密钥/Prompt/cookie。
- 任何新增日志/导出字段，必须先过「是否含明文密钥或完整正文」的检查再合并。

## 6. 验证入口

- `check:p8-keys`：v1 兼容 / v2 新密钥 / 错误密钥不可读 / 轮换 v1→v2 / 失败保留原密文 / 日志无明文。
- `check:p8-assets`：备份加密往返 / 错误密钥拒绝 / 篡改拒绝 / 明文兼容。
- `check:p8-trace`：turnId 联查无敏感信息泄露。
