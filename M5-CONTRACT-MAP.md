# M5 语义契约映射表（PanghuSec 深度解耦）

- 基线：main `5375397`（M0–M4 合并后）。盘点日期：2026-12-27。
- 原则（沿用长官既定决策）：破坏性改名优先、旧名不做兼容读取；fail-closed
  护栏 / 只删不读 / 单向迁移 / 中和的旧名保留明文登记（exempt-guard），
  M5 只加零调用计数埋点 + 弃用日志，供 M6 报表判定移除。唯一新接受的别名
  是 M5 本批直改产生的自有面旧 id（见 §9）。
- LICENSE / NOTICE 未动（NOTICE 中的上游署名按 Apache 2.0 保留）。

## 埋点格式（M6 报表读取约定）

| 位置 | 格式 |
|---|---|
| 服务端计数 | `GET /metrics` 输出 `panghusec_legacy_contract_hits_total{surface="<面>",action="<动作>"} <累计>`，全部登记面恒定输出（含 0）。实现：`rust/crates/panghusec-server/src/legacy_contract.rs`（`SURFACES` 为登记清单，顺序即输出顺序） |
| 服务端日志 | 每次命中 stderr 一行：`legacy_contract_hit surface=<面> action=<动作> count=<累计>`；只含面名/动作，绝不含旧名的值 |
| 前端计数 | `globalThis.__panghusecLegacyContractHits[surface]`（`web/frontend/src/lib/http.js` `recordLegacyContractHit`） |
| 扩展计数 | `globalThis.__panghusecLegacyContractHits[surface]`（`plugins/browser-extension/panghusec-browser-extension/lib/storage.js`） |
| 客户端日志 | 与服务端同格式一行 `console.warn` |

登记面（surface / action）：`env_guard/reject`、`db_pi_migration/migrate`、
`storage_path_pi/migrate`、`config_engine_pi/migrate`、
`config_plantask_key/alias`、`storage_category_plantask/alias`、
`backup_legacy_format/reject`、`data_envelope_marker/neutralize`（服务端）；
`frontend_auth_storage_key/purge`、`extension_token_storage_key/purge`（客户端）。

M6 判定：某面在一个发布周期内计数恒为 0（且日志无命中）→ 可移除对应
护栏/别名/迁移代码；计数 >0 → 保留并在报表中列明命中面。

## 1. API 路由 / 字段

| 面 | 现状 | 处置 |
|---|---|---|
| 路由 | Rust `Router::route` 403 条 / 496 方法（`npm run audit:api` 实测），前端 429 端点全命中、未匹配 0；非 `/api` 面仅 `/health`、`/healthz`、`/readyz`、`/metrics`、`/api-docs` 及第三方协议面 `/v1/models`、`/ollama/api/*`（OpenAI/Ollama 兼容协议，非上游标识） | 无上游语义路由，无需改名；不设路由别名 |
| 字段 | serde rename 仅通用 camelCase（`autoApprove`、`inputSchema`、`toolName` 等 11 个）；响应字段 snake_case 通用命名 | 无上游字段名，无需改名 |
| 存储类别 id（API 字段值） | `plantask`（上游计划看板名） | **M5 直改 `plan_board`**，旧 id 走别名层（§9） |
| 请求头 | `X-PanghuSec-Engagement`、`x-panghu-plugin-ready` 为自有；其余 `X-Api-Key`/`X-Implant-Token` 等为通用/第三方 | 无需改名 |

## 2. 插件协议 id 与 manifest 字段

| 面 | 现状 | 处置 |
|---|---|---|
| apiVersion | `plugins.panghusec.io/v1`，kind `WebPlugin` | 已自有 |
| Schema $id | `https://schemas.panghusec.local/plugin/manifest/v1`（`assets/plugins/manifest-v1.json`） | 已自有 |
| 顶层字段 | `apiVersion/kind/metadata/distribution/secrets/launch/web/access/llm/permissions/extensions`；metadata `id/title/summary/version/repository/license` | 通用字段，无上游语义 |
| 内置插件 id | `artex`、`full-chain-sentinel`（第三方插件自身 id） | 保留（第三方标识） |
| 浏览器/Burp 扩展 | `panghusec-browser-extension` / `panghusec-burp-extension`，存储键 `panghusec-*` | 已自有；旧令牌键见 §4 |

## 3. 环境变量

| 面 | 现状 | 处置 |
|---|---|---|
| 自有 | 全部 `PANGHU_*`（约 45 个，含 `PANGHU_METRICS_TOKEN`、`PANGHU_DATA_DIR`、`PANGHU_ADMIN_PASSWORD` 等） | 已自有 |
| 旧前缀 | `CSAI_*` / `CYBERSTRIKE_*` | 不读取；`env_guard.rs` fail-closed 拒绝启动并提示新名（compose/entrypoint 透传存在性供护栏检测）。M5 加 `env_guard` 命中计数 |
| 第三方 | `OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`DEEPSEEK_API_KEY`、`FOFA_API_KEY` 等 | 第三方协议名，保留 |

## 4. 存储键

| 面 | 现状 | 处置 |
|---|---|---|
| 前端 | 39 个 `panghusec-*` / `panghusec:*` 键（含 `panghusec-auth`、`panghusec:unauthorized`） | 已自有 |
| 前端旧键 | `cyberstrike-auth` | 只删不读 purge（值永不采用）；M5 改为实际存在才计数+日志（`frontend_auth_storage_key`） |
| 扩展 | `panghusec-username/host/port/...`、`panghusec-token` | 已自有 |
| 扩展旧键 | `csai_token`、`csai_token_expires_at` | 只删不读 purge；M5 改为查存在性后计数+日志（`extension_token_storage_key`），值不读不记 |

## 5. 指标名

全部 `panghusec_*`（`panghusec_up`、`panghusec_http_requests_total`、
`panghusec_tool_executions_*`、`panghusec_runtime_runs_*` 等 15 个）。
M5 新增 `panghusec_legacy_contract_hits_total`（见埋点格式）。无旧指标名。

## 6. 备份魔数 / 后缀

| 面 | 现状 | 处置 |
|---|---|---|
| 新格式 | 魔数 `PANGHUB1`、后缀 `.panghu-backup` | 已自有 |
| 旧格式 | 魔数 `CSAIBKP1`、后缀 `.csai-backup` | 不接受恢复（CHANGELOG 已明示）。M5 在 inspect/restore 入口显式识别旧魔数 → 明确拒绝文案 + `backup_legacy_format` 计数（此前为通用"无效备份"错误） |

## 7. agent / skill / role id

| 面 | 现状 | 处置 |
|---|---|---|
| agents（14） | 编排者 `panghusec-deep` / `panghusec-plan-execute` / `panghusec-supervisor`；其余为通用职能 id（`recon`、`penetration` 等） | 已自有/通用 |
| skills（23） | `panghusec-agent-demo` + 通用职能 id（`pentest-blackboard` 等为通用渗透术语） | 已自有/通用 |
| roles（13） | 中文名 + 字段 `name/description/domain/agent_refs/user_prompt/icon/enabled`，`agent_refs` 指向新 agent id | 已自有 |

## 8. DB 表 / 列名与存量数据标识

| 面 | 现状 | 处置 |
|---|---|---|
| 表（55 张自有） | `conversations`、`agent_async_runs`、`plugin_catalog_entries`、`rbac_*` 等通用/自有名 | 无上游表名 |
| 旧列/表 | `conversations.pi_session_revision`、`pi_session_roots` | 启动单向迁移为 `agent_session_revision` / `agent_session_roots`（`db.rs migrate_legacy_pi_identifiers`）；M5 加 `db_pi_migration` 计数（列/表/旧事件行任一存在记一次） |
| 旧事件标识 | `pi_model_retry` 等 4 个 event_type、`piScope`、`pi_provider_hook` | 同上单向改写为 `agent_*` / `agentScope` |
| 数据信封标记 | 新 `[[PANGHU_DATA ...]]`；旧 `CSAI_DATA` | 旧标记只中和不识别（`project_context.rs` 通用反伪造规则 + `agent-runtime/output_policy.rs`）；M5 在 server 侧中和入口加 `data_envelope_marker` 计数 |
| 存储路径 | `data/agent-sessions`、`.agent/plan-board`（M5 直改，见 §9） | 旧 `data/pi-sessions`、`.pi/plantask`、`.agent/plantask` 启动单向迁移；M5 加 `storage_path_pi` 计数 |
| 配置值 | `agent_runtime.engine: rust` | 旧值 `pi` 启动改写为 `rust`；M5 加 `config_engine_pi` 计数 |

## 9. M5 本批直改 + 别名层（自有面，无外部兼容负担但有存量脚本/配置）

| 旧 | 新 | 别名层 | 计数面 |
|---|---|---|---|
| 存储类别 id `plantask` | `plan_board` | cleanup API 接受旧 id 并映射（响应 `selected_categories` 输出新 id、去重） | `storage_category_plantask/alias` |
| 目录 `skills/.agent/plantask` | `skills/.agent/plan-board` | 启动迁移合并（不覆盖已有文件）；storage 定位在迁移前兜底旧目录 | `storage_path_pi/migrate` |
| 配置键 `multi_agent.runtime.plantask_rel_dir` | `plan_board_rel_dir` | 旧键读入后改写为新键落盘；值中 `.pi`→`.agent`、`plantask`→`plan-board` 组件改写并迁移目录 | `config_plantask_key/alias` |

同步引用：`compat/storage_terminal.rs`、`server.rs`（含迁移测试）、
`tests/server_api.rs`、中英配置文档。前端无 `plantask` 引用（类别由 API 下发）。

## 10. 残留清单（grep 对比口径）

`cyberstrike|csai`（不分大小写）命中文件：基线 15 个文件（含 NOTICE、
CHANGELOG、构建产物 `web/static`）。M5 后新增命中仅 `backup.rs` 旧魔数
登记与本映射表；其余均为既有 exempt-guard / exempt-test-fixture /
exempt-history 登记。构建产物 `web/static/app/assets/*.js` 为前端构建
快照，需下次前端构建刷新（不在本批手改）。

## 待拍板 / 未决

1. 客户端计数（前端/扩展）只在本机内存 + console，无回传通道；M6 若需
   汇总需新增上报端点（涉及隐私/鉴权设计，待长官拍板）。服务端面已可由
   `/metrics` 完整读取。
2. `web/static` 构建产物刷新时机（随下次前端构建或单独重建）。
3. 护栏移除门槛：建议「一个发布周期零命中」后 M6 逐面移除，待确认。
