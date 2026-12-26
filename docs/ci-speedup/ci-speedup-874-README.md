# #874 CI 提速开发包（增量/缓存预热/只重跑失败，影子模式）

隶属 #872，用户决策：批准整包推送开 PR 影子，档位 A15/B60 暂定且自动推进保持关。
本包为开发阶段成品，**未推送/未合 main/未发版/未推镜像/未写回 Mac**；整包推送开 PR
影子由后续阶段一次批量提交（本包全部文件一个提交，不逐文件操作）。

## 改了什么（复用 #816，不重写）
- `scripts/affected.py`：三层 fail-closed 判定（L1 复用 `changed_areas.detect`
  唯一映射；L2 Rust crate 反向依赖闭包、前端/Python 表驱动映射、映射不到该域全跑；
  L3 锁文件/工具链/workflow/门禁脚本/映射表/push main/tag/dispatch full/空集/
  未知路径全量）。无 cargo metadata 时 Rust 保守全 crate。输出 JSON 供 workflow 消费。
- `.github/ci-speedup.config.json`：`decisionAutoAdvance:false`、A15/B60
  `provisional:true`、影子门槛（≥20 PR 或 ≥2 周、漏跑=0）、重跑上限 1 次、
  Rust 分片与前端/Python 映射表。
- `.github/workflows/ci-incremental-shadow.yml`：PR 增量集 + `shadow-full`
  非门禁全量对照（continue-on-error 仅此 job）；npm/Playwright/rust-cache
  （cache-on-failure）缓存键按 #873 §3.2；顶层 `permissions:{}` 逐 job 最小授权、
  checkout `persist-credentials:false`；无发布/推镜像。
- `.github/workflows/ci-cache-warm.yml`：仅 main（push/schedule/dispatch 且
  ref=main 守卫）预热 npm/Playwright/Cargo/pip/Docker 层缓存（push:false），
  PR 读 default 分支缓存受益。
- `scripts/rerun_failed.py`：失败只重跑失败项计划（默认 dry-run）；成功/skipped
  永不重跑；测试失败不自动重跑（防 flaky 蒙混）；仅基础设施失败可 `--execute`
  执行 `gh run rerun <id> --failed`，每 run ≤1 次。
- `scripts/shadow_compare.py`：四集影子比对 v1.2（missed/divergence/waste 分开，
  零分母 leakRate=null 不报 0）+ 按 kind 拆分的缓存命中度量（不合并，#876 M3）。
- `scripts/changed_areas.py`：与 `ci-parallel-816/` 同名文件逐字相同（上游资产，
  整包合并时同内容覆盖无冲突）。

## 验证证据（2026-12-26 本机）
- `python3 -m unittest discover -s tests`：**41/41 绿**（#918 时）（反向闭包、crate 收窄、
  无 metadata 保守全量、锁文件/workflow/映射表全量、未知/空集全量、main/tag 全量、
  文档豁免、伪装代码不豁免、前端跳过 Rust、重跑计划/上限、漏跑检出、命中率、
  红线静态断言：自动推进关、A15/B60 provisional、无 packages:write、预热仅 main）。
- 两 workflow YAML 解析通过；affected CLI 三样本（前端/rust/空集）输出符合预期。
- 判定耗时：1000 次 decide 约 0.016–0.028s（单次 <0.03ms，判定本身不是瓶颈）。
- 收窄量：纯文档 0/9 crate、前端单文件 0/9、agent-session 变更 4/9（含反向依赖）、
  锁文件 9/9 全量。
- 耗时估算（**estimate，非真实 runner**）：按 #816 基线样本（Rust 上限 408s、
  Frontend 335s、Docker PR 700s，来源 https://github.com/yunper-wang/PanghuSec/actions
  2026-12-26 公开页样本），前端单文件增量墙钟约 max(335) vs 全量 max(700)，省约 52%；
  缓存命中率本地无真实 runner 数据（旧合并口径合成示例已随 v1.2 废弃），真实命中率/墙钟须影子 PR 真跑后
  用 `shadow_compare.py cache` + ci_metrics 同口径上报，不谎称已达标。

## 兼容/迁移/回滚
- 纯新增文件，不改业务代码与现有 workflow；影子期增量结果不作合 main 唯一依据，
  连续 ≥20 PR 或 ≥2 周漏跑=0 才可提议关影子对照（另请长官拍板合入）。
- 回滚：revert 影子 PR 或禁用两个新 workflow 即恢复现状，无数据迁移。
- 待后续阶段：整包一次提交开 PR 影子（不合 main，清单见 PACKAGE_MANIFEST.md）；
  Action 锁全长 SHA、CODEOWNERS、cargo metadata 喂 `--metadata` 均已落地（#884/#918）。

## 上游问题指出
- #873 设计文档在派单中 §3.2 表格后被截断（Docker 层缓存行以下、预热/只重跑/
  量化细节未随单下发）；本包按派单子任务内容与红线补齐实现，评审时请技术负责人
  核对与完整设计是否一致。
- ~~本机旧克隆 crate 名为 csai-server、#816 分片名为 panghusec-server~~
  影子 PR #3 首跑已核实：上游 main workspace 成员名就是 `csai-server`（非
  panghusec-server），分片清单已于 #2270 全量更正（见文末返工段）。

## #884 返工（#882/#883 阻塞 B1–B6）
- B1 gate fail-open：新增 `scripts/shadow_gate.py` 纯函数逐区域核对 plan
  （expectedJobs 必须 success、未命中必须 skipped、无条件 secret-scan/meta/
  flaky-registry 必须 success、plan.valid 必须 true）；workflow 补齐
  container/docker/proxy/plugin/security/python 等区域 job，纯文档零条件
  检查时靠无条件 job 才绿。
- B2 增量真跑+影子接线：前端真跑 build+unit+Playwright spec（frontendGlobs）、
  Python 真跑 pythonGlobs、Rust 含 clippy（全量保留显式声明）；changes job
  生成 cargo metadata 喂 `--metadata`；shadow-full 同测试面逐 suite 跑完产
  full-results 工件，`scripts/shadow_collect.py` 组装四集调 shadow_compare，
  产 shadow-compare 工件+summary（suite 粒度，missed/divergence>0 标红且
  gate 红；单 run pass 非影子毕业，须 n>=30+漏测=0+长官批准）。
- B3 rerun：任一测试失败整体拒绝（混合失败不重跑）、infra 只认结构化信号
  （timed_out/runner_lost，禁名称子串）、cancelled 拒绝、attempt 经 gh api
  实查且上限读 config，`--execute` 必须带 --repo 复核。
- B4 全量集真相：以 cargo metadata workspace 成员为准，分片并集!=全集或
  缺 metadata 时 plan.valid=false（gate 红）；crate 名/glob 白名单校验防注入，
  workflow 用 subprocess 参数数组传 -p/spec，不拼 shell。
- B5 供应链：两 workflow 全部 Action 锁全长 SHA（2026-12-26 git ls-remote
  解析 tag/HEAD，注释标版本）、Rust 工具链钉 1.90.0、新增 CODEOWNERS
  （.github/ 与门禁脚本，分支保护须开 Require Code Owners review）与
  Dependabot 周更。Docker cache scope=docker-slim-shadow 与发布构建隔离；
  rust-cache shared-key 跨 job 共用为同一信任域（main 预热写、PR 只读恢复，
  GitHub 分支作用域防 PR 覆盖 main），污染面靠 SHA 锁版+CODEOWNERS 护。
- 验证：`python3 -m unittest discover -s tests` 35/35 绿（含评审探针回归：
  后端/插件/脚本零检查、混合失败、runner 命名、缩分片、注入 crate 名）；
  两 workflow YAML 解析通过、uses 全 SHA 断言在测试内。
- 影子首跑须核：workspace 成员名 csai-server（#2270 已更正）、Rust 1.90.0 与
  Cargo.lock 兼容、pr_meta_check/flaky_gate 等 #816 脚本随整包同批到位。

## #918 返工（#885 B1–B4 + Nit）
- B1 changes/secret-scan/security-scan/shadow-full checkout 全部 `fetch-depth: 0`，
  PR base.sha 在本地、gitleaks 扫全历史；diff 改 merge-base 三点。base 仍不可用时
  保守全跑且 plan 标 `baseAvailable:false/countsTowardShadowGraduation:false`，
  summary 明示「本次未测收窄，不计入影子毕业样本」，shadow_collect 同步上报。
- B2 shadow_gate 内置独立 AREA_JOBS/UNCONDITIONAL 表，由 plan.areas 推导应跑/应跳
  并与 plan 自报清单交叉核对（不一致/未知区域即红），判定以推导为准不信任自报。
- B3 shadow-full 与增量同面：security 补 trivy+rust-audit（子步聚合回 security:scan）、
  proxy 补 httpx 0.27.0（聚合 proxy:pool）；既有 ci-fast 面 npm-audit/audit:api/
  flow-engine 已接入增量（frontend/flow 区域 job）+ shadow-full，不再缺席。
  前端 bundle/i18n 检查与 ci-fast frontend-build 对齐（增量+全量）。
  覆盖声明：ci-fast 的 flaky-quarantine-run 为非门禁留痕 job，不入漏跑口径；
  docker-publish 为交付车道（publish 仅 tag/dispatch+environment 审批），不入影子
  漏跑口径、影子 PR 不触发推送。两项剔除均在此明示，不静默。
- B4 整包清单定版：`package-manifest.json` + `PACKAGE_MANIFEST.md`（816+826+874+
  875+876+flow-809 共 45 条、42 shipped、3 冲突裁决），`scripts/check_package_manifest.py`
  fail-closed 校验（漏带文件/冲突无胜出/workflow 引用未入清单/uses 未锁 SHA/
  CODEOWNERS 覆盖/flow875 import 布局）。CODEOWNERS 合并版保留 816 覆盖项；
  ci-fast/docker-publish 整包版已锁全长 SHA + 钉 Rust 1.90.0。
- Nit：README 数字同步；cache-telemetry 已补 npm/rust-test/playwright 三类，
  docker-gha 命中率无遥测行仍标「不可测」不宣称达标；config `_notes` 写清
  rerunFailed.maxAttempts=1 与 #876 attempt 上限 2 同口径、影子门槛取严；
  pip-audit/PyYAML 未锁版为残余供应链风险（Action 本体已 SHA 锁版，Dependabot 周更）。
- 验证：874 unittest 41/41、875+826 node 45/45、verify ALL PASS、876 validate OK+5/5、
  816 unittest 29/29；manifest 校验 pass（45 条/42 shipped）；四 workflow YAML 解析通过。

## #2270 返工（影子 PR #3 首跑 CI 失败，数据线）
- 根因（失败项 1/5/6 同源）：上游 main workspace 成员名实为 `csai-server`，
  分片清单误写 `panghusec-server`。后果：changes 的 plan 因「分片并集 !=
  workspace 全集」valid=false 以 exit 2 退出（增量 job 全 skipped、shadow
  对照未产出，本 run 不计毕业样本）；ci-fast clippy 分片覆盖断言漏
  csai-server 报红；runtime 分片 `cargo test -p panghusec-server` exit 101。
- 修法：`ci-speedup.config.json` rustShards.runtime、ci-parallel-816
  ci-fast.yml 的 runtime 分片与覆盖断言清单、874 测试夹具，全部更正为
  `csai-server`；新增回归测试锁「分片并集 == 真实 9 crate 全集、shipped
  文件无旧名、真实全集下 plan valid」。
- 错误可见性（失败项 1 日志尾无错误行）：workflow 用 `$(...)` 捕获
  affected.py 的 stdout，plan.errors 只进 JSON 被吞。affected.py 现将
  invalid 原因逐条打到 stderr（`::error::`），stdout 保持纯 JSON，exit 2
  不变（fail-closed 不放松）。
- 连带项 3（shadow-gate）/9（CI fast gate）为 fail-closed 正确报红，
  根因消除后随复检重跑确认，本线不改 gate 逻辑蒙混。
- 项 2/4（meta PR 描述）发布线已补 PR 描述五段+Refs，待复检重跑，
  数据线无代码可改；项 7（前端 menu-fix spec 1 failed）无同 SHA 间歇
  证据，按 flaky 规范不得隔离/重跑洗绿，须前端线判定回归或 flaky 后
  再登记；项 8（trivy zip CVE）为既有依赖漏洞，Cargo.lock 升级属
  安全线/长官定夺，不在本包静默改锁。7/8 未修前 CI 仍红、只挡最终交付。

## #2267 返工（前端 menu-fix 竞态，stage 记录恢复）
- 失败项：Frontend UI shard 3/4 `tests/menu-fix.spec.mjs:8` 会话菜单
  排版规范 1 failed / 45 passed。判定为测试竞态而非产品回归：
  归属项目项随 `/api/projects` 异步渲染（延迟 1.2s 探针证实），
  原测试打开菜单后立即量测；且光标悬停菜单项的 hover 背景
  `rgb(240,239,233)` 与「背景透明」断言冲突。
- 修法（仅测试文件，断言强度不变）：量测前等长文案菜单项可见、
  等菜单 `data-pos=true` 定位完成、移开光标后 poll 等背景透明。
- 验证：延迟探针通过、menu-fix repeat 6/6、分片 3/4 51/51；
  第4次复检 UI shard 1/2/3/4 全绿，竞态修复生效。

## #2379 返工（影子 PR #3 第4次复检 · 数据面）
- 失败项 3/4（shadow-full fullFailed、shadow-compare divergence=
  [frontend:ui, proxy:pool]）：定性为增量/全量环境不对齐的结构性分歧
  （全量侧漏装 Playwright、proxy 系统 Python 共用环境、cargo-audit
  需 rustc≥1.95 而全量 job 钉 1.90），非 flaky 证据，不隔离不洗绿；
  环境对齐由前端/#2380 并行线落地（同键 Playwright 缓存+安装、
  proxy 3.11+独立 venv、audit 专用工具链 1.95.0）。
- 数据保真（本线）：full-results 新增 subOutcomes/incomparable，
  聚合单源 `shadow_collect.aggregate_sub_outcomes` 且 compare 侧
  重算交叉核对（不一致 valid=false）；compare 新增 cleanSample
  （pass+无 incomparable+base 可用+非 fullRun）。本 run
  selectionRate=1.0、leakRate=0 measured 但不计干净毕业样本，
  口径见 flow-speedup-876 METRICS_CONTRACT #2379 修订。
- 项 1 clippy / 项 2 cargo-audit advisory 为既有代码/依赖面，
  后端/安全线处置，采集如实记不剔除；项 5/6 gate 连带红不改逻辑。
- 验证：874 unittest 53/53、stage 83 OK（skipped=1）、876 校验+5/5、
  manifest pass（50 条/47 shipped）；第4次复检子步复现
  fullFailed=[frontend:ui, proxy:pool, rust:clippy, security:scan]。
