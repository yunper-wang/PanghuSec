# PanghuSec 深度解耦残留登记表（TRACE-RESIDUE-REGISTER）

- 基线：`main` `5375397`（feat(m2-m4): content rewrite integration (#14)）
- 扫描日期：2026-12-27
- 范围：全部 690 个 git 跟踪文件，含二进制字节扫描与文件名扫描；任务给定的四词表、大小写不敏感（词表本体见守卫 `plugins/browser-extension/panghusec-browser-extension/tests/trace-guard.test.cjs:14` 的明文字面量）。
- 本表刻意不复述旧词字面量，只登记 `文件:行` 指针，避免登记表本身成为新的残留命中；逐条核对时按指针看源码明文。
- 结论：命中 53 行 / 84 处 / 15 个文件，全部为下表五类正当保留；**非正当残留 0 行**。文件名命中 0。

## 汇总（改前 = 改后）

| 类别 | 行数 | 处数 | 处置 |
|---|---:|---:|---|
| exempt-legal | 4 | 6 | 永久保留（许可证归属） |
| exempt-history | 1 | 2 | 保留（迁移识别） |
| exempt-guard | 23 | 40 | 保留至下一大版本复审（只拒绝/只删/只中和，不兼容读取） |
| exempt-test-fixture | 24 | 35 | 随对应护栏存续（负向证明） |
| exempt-derived-build | 1 | 1 | 随源码护栏；重建已验证与源码一致 |
| **合计** | **53** | **84** | 非正当残留 **0** |

逐词计数（处数/行数/文件数，按四词表顺序，与守卫词表同序）：词1 31/23/8；词2 47/34/12；词3 3/3/2；词4 3/3/2。
（一行可含多词/多处，故逐词行数之和大于 53。）

## 逐条登记

| # | 文件:行 | 类别 | 保留理由 |
|---:|---|---|---|
| 1 | `CHANGELOG.md:10` | exempt-history | 破坏性变更迁移说明：明示旧备份格式以便用户识别存量文件；行内已自注 exempt-history |
| 2 | `NOTICE:4` | exempt-legal | Apache 2.0 归属声明（NOTICE）；按任务约束与许可证要求保留，不改动 |
| 3 | `NOTICE:5` | exempt-legal | Apache 2.0 归属声明（NOTICE）；按任务约束与许可证要求保留，不改动 |
| 4 | `NOTICE:6` | exempt-legal | Apache 2.0 归属声明（NOTICE）；按任务约束与许可证要求保留，不改动 |
| 5 | `NOTICE:9` | exempt-legal | Apache 2.0 归属声明（NOTICE）；按任务约束与许可证要求保留，不改动 |
| 6 | `docker-compose.yml:41` | exempt-guard | 旧环境变量 fail-closed 护栏的透传项：只传 present 存在标记、值不进容器，供入口/服务端拒绝启动；不作配置读取。复审：下一大版本 |
| 7 | `docker-compose.yml:42` | exempt-guard | 旧环境变量 fail-closed 护栏的透传项：只传 present 存在标记、值不进容器，供入口/服务端拒绝启动；不作配置读取。复审：下一大版本 |
| 8 | `docker-compose.yml:43` | exempt-guard | 旧环境变量 fail-closed 护栏的透传项：只传 present 存在标记、值不进容器，供入口/服务端拒绝启动；不作配置读取。复审：下一大版本 |
| 9 | `docker-compose.yml:44` | exempt-guard | 旧环境变量 fail-closed 护栏的透传项：只传 present 存在标记、值不进容器，供入口/服务端拒绝启动；不作配置读取。复审：下一大版本 |
| 10 | `docker-compose.yml:45` | exempt-guard | 旧环境变量 fail-closed 护栏的透传项：只传 present 存在标记、值不进容器，供入口/服务端拒绝启动；不作配置读取。复审：下一大版本 |
| 11 | `docker-compose.yml:46` | exempt-guard | 旧环境变量 fail-closed 护栏的透传项：只传 present 存在标记、值不进容器，供入口/服务端拒绝启动；不作配置读取。复审：下一大版本 |
| 12 | `docker-compose.yml:47` | exempt-guard | 旧环境变量 fail-closed 护栏的透传项：只传 present 存在标记、值不进容器，供入口/服务端拒绝启动；不作配置读取。复审：下一大版本 |
| 13 | `docker-compose.yml:48` | exempt-guard | 旧环境变量 fail-closed 护栏的透传项：只传 present 存在标记、值不进容器，供入口/服务端拒绝启动；不作配置读取。复审：下一大版本 |
| 14 | `docker-compose.yml:49` | exempt-guard | 旧环境变量 fail-closed 护栏的透传项：只传 present 存在标记、值不进容器，供入口/服务端拒绝启动；不作配置读取。复审：下一大版本 |
| 15 | `docker-compose.yml:50` | exempt-guard | 旧环境变量 fail-closed 护栏的透传项：只传 present 存在标记、值不进容器，供入口/服务端拒绝启动；不作配置读取。复审：下一大版本 |
| 16 | `docker-compose.yml:51` | exempt-guard | 旧环境变量 fail-closed 护栏的透传项：只传 present 存在标记、值不进容器，供入口/服务端拒绝启动；不作配置读取。复审：下一大版本 |
| 17 | `docker-compose.yml:52` | exempt-guard | 旧环境变量 fail-closed 护栏的透传项：只传 present 存在标记、值不进容器，供入口/服务端拒绝启动；不作配置读取。复审：下一大版本 |
| 18 | `docker-compose.yml:53` | exempt-guard | 旧环境变量 fail-closed 护栏的透传项：只传 present 存在标记、值不进容器，供入口/服务端拒绝启动；不作配置读取。复审：下一大版本 |
| 19 | `docker-compose.yml:54` | exempt-guard | 旧环境变量 fail-closed 护栏的透传项：只传 present 存在标记、值不进容器，供入口/服务端拒绝启动；不作配置读取。复审：下一大版本 |
| 20 | `docker-compose.yml:55` | exempt-guard | 旧环境变量 fail-closed 护栏的透传项：只传 present 存在标记、值不进容器，供入口/服务端拒绝启动；不作配置读取。复审：下一大版本 |
| 21 | `docker-compose.yml:56` | exempt-guard | 旧环境变量 fail-closed 护栏的透传项：只传 present 存在标记、值不进容器，供入口/服务端拒绝启动；不作配置读取。复审：下一大版本 |
| 22 | `docker/entrypoint.sh:37` | exempt-guard | 容器入口旧环境变量前缀：只拒绝启动、不读取旧值作配置。复审：下一大版本 |
| 23 | `docker/entrypoint.sh:38` | exempt-guard | 容器入口旧环境变量前缀：只拒绝启动、不读取旧值作配置。复审：下一大版本 |
| 24 | `plugins/browser-extension/panghusec-browser-extension/lib/storage.js:24` | exempt-guard | 浏览器扩展旧令牌存储键：只删不读，防止存量令牌无限期残留。复审：下一大版本 |
| 25 | `plugins/browser-extension/panghusec-browser-extension/lib/storage.js:25` | exempt-guard | 浏览器扩展旧令牌存储键：只删不读，防止存量令牌无限期残留。复审：下一大版本 |
| 26 | `plugins/browser-extension/panghusec-browser-extension/tests/auth.test.cjs:68` | exempt-test-fixture | 负向夹具：证明扩展旧令牌键被 purge 且不被采用 |
| 27 | `plugins/browser-extension/panghusec-browser-extension/tests/auth.test.cjs:69` | exempt-test-fixture | 负向夹具：证明扩展旧令牌键被 purge 且不被采用 |
| 28 | `plugins/browser-extension/panghusec-browser-extension/tests/trace-guard.test.cjs:14` | exempt-test-fixture | 守卫自身词表/精确豁免字面量：防旧名回流，豁免仅限登记的精确字面量、非整文件放行 |
| 29 | `plugins/browser-extension/panghusec-browser-extension/tests/trace-guard.test.cjs:18` | exempt-test-fixture | 守卫自身词表/精确豁免字面量：防旧名回流，豁免仅限登记的精确字面量、非整文件放行 |
| 30 | `plugins/browser-extension/panghusec-browser-extension/tests/trace-guard.test.cjs:21` | exempt-test-fixture | 守卫自身词表/精确豁免字面量：防旧名回流，豁免仅限登记的精确字面量、非整文件放行 |
| 31 | `plugins/browser-extension/panghusec-browser-extension/tests/trace-guard.test.cjs:24` | exempt-test-fixture | 守卫自身词表/精确豁免字面量：防旧名回流，豁免仅限登记的精确字面量、非整文件放行 |
| 32 | `plugins/browser-extension/panghusec-browser-extension/tests/trace-guard.test.cjs:25` | exempt-test-fixture | 守卫自身词表/精确豁免字面量：防旧名回流，豁免仅限登记的精确字面量、非整文件放行 |
| 33 | `rust/crates/agent-runtime/src/output_policy.rs:293` | exempt-guard | 旧数据信封标记只中和、不识别，防止历史回放借旧标记伪造可信信封。复审：下一大版本 |
| 34 | `rust/crates/agent-runtime/src/output_policy.rs:394` | exempt-test-fixture | 负向夹具：证明旧数据信封标记被中和、不被识别 |
| 35 | `rust/crates/agent-runtime/src/output_policy.rs:396` | exempt-test-fixture | 负向夹具：证明旧数据信封标记被中和、不被识别 |
| 36 | `rust/crates/panghusec-server/src/env_guard.rs:14` | exempt-guard | 服务端旧环境变量前缀常量：只拒绝启动、不读取旧值，错误只报变量名。复审：下一大版本 |
| 37 | `rust/crates/panghusec-server/src/env_guard.rs:69` | exempt-test-fixture | 负向夹具：证明旧环境变量被拒绝/空值与近似名不误拒，错误只含变量名 |
| 38 | `rust/crates/panghusec-server/src/env_guard.rs:71` | exempt-test-fixture | 负向夹具：证明旧环境变量被拒绝/空值与近似名不误拒，错误只含变量名 |
| 39 | `rust/crates/panghusec-server/src/env_guard.rs:78` | exempt-test-fixture | 负向夹具：证明旧环境变量被拒绝/空值与近似名不误拒，错误只含变量名 |
| 40 | `rust/crates/panghusec-server/src/env_guard.rs:79` | exempt-test-fixture | 负向夹具：证明旧环境变量被拒绝/空值与近似名不误拒，错误只含变量名 |
| 41 | `rust/crates/panghusec-server/src/env_guard.rs:103` | exempt-test-fixture | 负向夹具：证明旧环境变量被拒绝/空值与近似名不误拒，错误只含变量名 |
| 42 | `rust/crates/panghusec-server/src/env_guard.rs:104` | exempt-test-fixture | 负向夹具：证明旧环境变量被拒绝/空值与近似名不误拒，错误只含变量名 |
| 43 | `rust/crates/panghusec-server/src/env_guard.rs:113` | exempt-test-fixture | 负向夹具：证明旧环境变量被拒绝/空值与近似名不误拒，错误只含变量名 |
| 44 | `rust/crates/panghusec-server/src/metrics.rs:241` | exempt-test-fixture | 负向夹具：证明指标令牌只认新名、旧名即使有值也不查询不采用 |
| 45 | `rust/crates/panghusec-server/src/metrics.rs:253` | exempt-test-fixture | 负向夹具：证明指标令牌只认新名、旧名即使有值也不查询不采用 |
| 46 | `rust/crates/panghusec-server/src/project_context.rs:1417` | exempt-test-fixture | 负向夹具：证明存量旧信封标记被中和并以新 nonce 信封重包、不被识别 |
| 47 | `rust/crates/panghusec-server/src/project_context.rs:1418` | exempt-test-fixture | 负向夹具：证明存量旧信封标记被中和并以新 nonce 信封重包、不被识别 |
| 48 | `rust/crates/panghusec-server/src/runtime.rs:4738` | exempt-test-fixture | 负向夹具：证明历史回放时存量旧信封标记被中和、不被识别 |
| 49 | `web/frontend/src/lib/http.js:28` | exempt-guard | 前端旧会话存储键：只删不读、预置旧键等同未登录（fail-closed）。复审：下一大版本 |
| 50 | `web/frontend/tests/unit.test.mjs:1158` | exempt-test-fixture | 负向夹具/守卫词表：证明前端旧会话键只删不读，并全扫用户可见面防旧品牌回流（仅精确豁免护栏常量） |
| 51 | `web/frontend/tests/unit.test.mjs:1202` | exempt-test-fixture | 负向夹具/守卫词表：证明前端旧会话键只删不读，并全扫用户可见面防旧品牌回流（仅精确豁免护栏常量） |
| 52 | `web/frontend/tests/unit.test.mjs:1204` | exempt-test-fixture | 负向夹具/守卫词表：证明前端旧会话键只删不读，并全扫用户可见面防旧品牌回流（仅精确豁免护栏常量） |
| 53 | `web/static/app/assets/ui-v8YVvHav.js:1` | exempt-derived-build | 前端构建产物，源自 web/frontend/src/lib/http.js 的 exempt-guard purge 常量；2026-12-27 本地 npm ci + npm run build 重建后与已提交产物逐字节一致（git diff 为空），随源码护栏存续/移除 |

## 处置与复审

- 本轮未删除任何源码命中：逐条核对后无非正当残留可清；删除护栏类会重新引入静默回退宽松默认值、存量令牌残留或旧信封伪造风险，删除归属类违反许可证保留要求。
- `web/static` 派生命中已本地重建验证：`web/frontend` 下 `npm ci` + `npm run build` 成功，重建产物与已提交 `web/static/app` 逐字节一致（`git diff` 为空），证明其与源码护栏同步、非陈旧残留。
- 复审/移除条件：exempt-guard 与其测试夹具、派生产物在下一大版本（存量部署假定已迁移时）一并评估移除；exempt-history 在旧备份存量不再需要识别时移除；exempt-legal 永久保留。
- 复扫方法：对全部跟踪文件做四词表大小写不敏感字节扫描（含文件名），结果应与本表 53 行逐条对应；新增命中不在本表内即为回流。
