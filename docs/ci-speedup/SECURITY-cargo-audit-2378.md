# #2378 安全批次：cargo-audit 两条 advisory 处置（限期例外，非静默抑制）

隶属 #872 影子 PR #3 第 4 次复检失败项 2/3。未推送/未合 main/未发版/未推镜像/
未写回 Mac；随整包由系统重新发布复检，是否合入另请长官拍板。
A15/B60 暂定、decisionAutoAdvance:false 不变。trivy 已清零（zip 批次生效）。

## 先纠正上游记录

- 发布汇报称 libsqlite3-sys 修复为「patched >=0.39.0（rusqlite 0.41）」：
  本仓**没有 rusqlite**。真实链：`csai-server -> sqlx 0.8.6 -> sqlx-sqlite
  0.8.6 -> libsqlite3-sys 0.30.1`（stage Cargo.lock 实查）。
- curve 链：`csai-server -> qqbot-sdk-rs 0.6.2 -> qqbot-sdk-core 0.6.2 ->
  ed25519-dalek 2.2.0 -> curve25519-dalek 4.1.3`。

## 逐条处置

### 1. RUSTSEC-2026-0620 curve25519-dalek 4.1.3 — 不可达（stable 不编译漏洞后端）

- Advisory：AVX-512 后端标量乘法算术 bug，1.1.0–5.0.0 受影响，修复 >=5.1.0，
  无 4.x 修复版。来源：https://rustsec.org/advisories/RUSTSEC-2026-0620.html
- 本机实查 4.1.3 源码：`src/backend/mod.rs` 全部 AVX512 路径
  `#[cfg(all(curve25519_dalek_backend = "simd", nightly))]`，
  `src/backend/vector/mod.rs:19` ifma 模块 `#[cfg(nightly)]`，build.rs 仅在
  rustc channel=nightly 时输出 `cfg(nightly)`。CI/产物工具链钉 stable
  1.90.0，故漏洞后端**不进二进制**；qqbot webhook 验签走 AVX2/serial。
- 升级路已探：`cargo search qqbot-sdk-rs` 最新 0.7.0，探针 lock 实测仍
  ed25519-dalek 2.2.0 / curve25519-dalek 4.1.3（2026-12-26），上游未迁
  ed25519-dalek ^3。vendoring qqbot-sdk-core 全包只为改一行依赖，供应链
  维护成本高于风险，不做。
- 处置：`rust/.cargo/audit.toml` 显式例外（见下守卫）。移除条件：qqbot
  或替代 SDK 迁 ed25519-dalek ^3 且 lock 中 curve >=5.1，立即删例外。
  红线守卫：例外存续期间禁止用 nightly 构建交付产物。

### 2. RUSTSEC-2026-0459 libsqlite3-sys 0.30.1 / CVE-2026-119375 — 本地文件前提，迁移另批

- Advisory：SQLite <3.54 打开 DB 时若同目录有页大小不同的 crafted `-wal`，
  查询可返回未初始化内存。修复 libsqlite3-sys >=0.39（SQLite 3.54）。
- 升级路已探：sqlx 0.8.6 把 libsqlite3-sys 钉 ^0.30.1，锁内升不上去；
  sqlx 0.9.1 允许 libsqlite3-sys <0.41（探针 lock 实测解析 0.40.0），但
  sqlx 0.9 要求 Rust >=1.94（现钉 1.90.0）且动态 SQL 须 AssertSqlSafe
  迁移（旧克隆实查 17 文件含 format! 拼 SQL、89 处），牵动工具链/Dockerfile/
  clippy 新 lint 与全量回归——这是独立迁移批次，塞进 CI 提速影子包会把
  影子对照口径与风险面一起污染，故不在本包静默改锁/改工具链。
  来源：https://github.com/transact-rs/sqlx/blob/HEAD/CHANGELOG.md
  （0.9.1 放宽 libsqlite3-sys 上界、MSRV 1.94.0）。
- 可达性：服务端只打开自有数据目录内的自有 DB，无不可信 DB/WAL 导入/
  恢复路径；攻击者须先能在数据目录植入 crafted DB+-wal 对，已等同主机
  文件写权限。残余风险如实登记，不宣称已修复。
- 处置：同 audit.toml 显式例外。移除条件：独立批次升 sqlx >=0.9.1 +
  工具链 >=1.94 + libsqlite3-sys >=0.39 入 lock 并全量回归，立即删例外。
  红线守卫：例外存续期间禁止新增不可信 DB/WAL 导入功能。

### 3. shadow-full cargo-audit 安装失败 — 并行线已修，本线核对

根因：全量 job 先钉项目工具链 1.90.0，audit-check 现装 cargo-audit
0.22.2 编译需 rustc >=1.95，装不上（非 advisory 本身）；增量侧靠 runner
默认工具链漂移。并行线 #2380 已在三处 audit-check 前钉 audit 专用工具链
1.95.0（仅编译审计工具，不改项目工具链/产物），本线核对属实不重复改。
注：cargo-audit 本体 rust-version=1.88（cargo info 实查），1.95 要求来自
其未锁版解析的传递依赖；钉工具链是当前最小修复，后续可改锁版安装。

### 4. 3 条 unmaintained warnings（chrono/rustls-pemfile/unsafe-libyaml）

cargo-audit informational warnings 不挡门禁（audit-check 默认不 deny
warnings），本包不加 `--deny warnings` 也不抑制；随 dependabot cargo
周更与 sqlx 迁移批次一并治理，登记待办。

## 例外守卫（防扩散）

- `rust/.cargo/audit.toml` 只忽略上述两 ID，新增 advisory 仍红；
  每条带理由/移除条件，review-by 2027-01-31，到期未移除须重新评审，
  不得静默延期。
- CODEOWNERS 新增 `/rust/.cargo/` 覆盖，改例外须 owner 评审。
- 回归测试 `CiFailure2378Security` 锁：例外集合恰为两 ID、含 review-by、
  CODEOWNERS 覆盖；多加一条即红。
- 回滚：删 audit.toml 两行即恢复全量 advisory 门禁（CI 将重新报这两条，
  属预期）；无数据迁移。

## 后续批次（建议项目经理立项，不在本包冒充完成）

1. sqlx 0.9.1 + Rust 1.94/1.95 工具链迁移（AssertSqlSafe 审计动态 SQL、
   Dockerfile/CI 同步、DB 回归），完成后删 RUSTSEC-2026-0459 例外。
2. 跟踪 qqbot-sdk-rs ed25519-dalek ^3（或评估替代 QQ SDK），完成后删
   RUSTSEC-2026-0620 例外。
