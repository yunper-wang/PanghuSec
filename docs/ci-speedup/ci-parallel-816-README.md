# #816 CI 并行化方案与可执行配置（#857 批量启用 PR-A/PR-B 备包中，未上线）

隶属 #809，#857 长官已批准批量启用（接线+PR-A+PR-B+仓库设置，红线不变）。
红线不变：本包只是可合入文件，**未推送/未合并/未发布/未推镜像**；集成顺序
PR-B 先行关 F1 → 长官批 → PR-B 合入 → PR-A 合入（#859 §0），推送/合 main 待长官拍板。
失败只挡合并与最终交付，不挡并行开发。

## 1. 现状基线（实测，2026-12-26 公开 Actions 页样本）

来源：https://github.com/yunper-wang/PanghuSec/actions （当日抓取，时长为页面显示值；个别短时长可能为早失败，不作成功样本解读）

| workflow | 样本时长 | 判断 |
|---|---|---|
| CI quality & security | 16s / 22s / 23s / 27s / 29s | 快 |
| Plugin authentication | 19s / 25s / 35s | 快 |
| Rust quality | 3m52s / 6m14s / 6m48s | 单 job 串行 test→clippy，timeout 30m，是快车道关键路径 |
| Frontend build | 5m35s（完整样本）；另有 14–19s 疑似早失败 | 单 job 串行 build→unit→装 Chromium→UI(workers=1)，无 npm/浏览器缓存 |
| Docker image（PR，amd64） | 11m40s（另 49s 疑似早失败/缓存命中） | **已超 10 分钟**，是 PR 墙钟瓶颈 |
| Docker image（main，多架构 QEMU） | 1h56m / 4h15m | **交付瓶颈**：arm64 在 x64 上模拟编译 Rust |

结论：快检查本身已在 ~7 分钟内且跨 workflow 并行；卡点是 ①Docker 混在 PR 门禁里、②main 多架构 QEMU、③Rust/前端单 job 串行、④无统一聚合门禁（paths 未命中不产生 check，易误判全绿）、⑤无 flaky 治理与时延度量。

## 2. 目标架构：快/慢双车道，实现并行、集成串行

### 快车道 `.github/workflows/ci-fast.yml`（PR 必报，p95<10m）
- `changes` 先行判定受影响区域（base 不可用时保守全跑），其余 job 全并行：container / npm-audit / rust-test×3 分片 / rust-clippy / frontend-build / frontend-ui×4 分片 / proxy×2 / plugin / flaky-registry。
- 唯一 required check = `CI fast gate` 聚合 job：skipped（paths 未命中）算过、failure/cancelled 算红，消灭 paths 陷阱。
- 缓存：npm（setup-node cache+lockfile 路径）、Playwright 浏览器（lockfile 哈希）、pip、rust-cache 共享 key+失败也缓存。
- 分片：Rust 按 crate 组 3 片（core/tools/runtime），Playwright `--shard=i/4`；clippy 与测试并行不再串行等。
- 并发：同 PR 新提交取消旧 run；main 不取消。每 job 有 timeout（快车道 ≤10m）防挂死。
- 预算（墙钟=max 不是 sum）：changes 0.5m + 最慢并行 job（rust 分片/clippy/UI 分片，目标 ≤8m）+ gate 0.2m ⇒ p95 目标 <10m。分片分组须按首周实测再平衡。

### 慢/交付车道 `.github/workflows/docker-publish.yml`（与快车道并行，只挡交付）
- amd64/arm64 原生 runner（`ubuntu-latest` / `ubuntu-24.04-arm`，公开仓库可用）矩阵并行，push-by-digest 后 `imagetools create` 合并 manifest；去掉 QEMU（kali 手动 job 除外）。
- PR 只验证 amd64+arm64 可构建、不推送、不进快车道门禁；main/tag 才推送打标签（slim/sha-/semver）。注意：本提案把 `latest` 设为不产生（与现状无 latest 口径一致），合入前请项目经理确认这一行为变化。
- kali 默认关闭、仅手动 dispatch，永不挡日常交付。

### 旧 workflow 处置（合入时同 PR 删除，避免双跑）
`rust.yml`、`frontend-build.yml`、`ci-quality.yml`、`http-proxy-pool.yml`、`plugin-auth.yml` 被 ci-fast.yml 覆盖；`release.yml` 不动。分支保护 required check 改为只勾 `CI fast gate`（+交付时看 Docker 车道终态）。

## 3. Flaky 治理（自动隔离 + 限时修复/删除，禁止重跑蒙混）
- 登记制：`.github/flaky-quarantine.json` + `scripts/flaky_gate.py`。每条必须有 owner/issue/since/expires/reason/command，隔离期 ≤14 天；到期未处置 CI 直接红。
- 隔离测试在非门禁 job 照跑留痕，永不计入绿；回门禁 = 修复 PR 同批删登记 + 附连续 20 次通过证据；到期三选一：修复回门禁 / 删除测试 / （仅一次）续期并更新 issue。
- 禁止重跑蒙混：Playwright retries 保持 0、cargo 无 retry；同 SHA 先红后绿被 `ci_metrics.py` 记为「翻转」并计数，翻转必须有对应隔离登记或修复新提交，否则评审打回。100% 稳定失败是回归不是 flaky，不许隔离。
- 依据：Google Testing Blog 对 flaky 的定义（同代码时过时不过）与危害（掩盖真回归）https://testing.googleblog.com/2016/05/flaky-tests-at-google-and-how-we.html

## 4. 度量口径（优化后证据怎么算）
`scripts/ci_metrics.py`（同批测试 7/7 绿）：输入 `gh api .../actions/runs` 与 PR 列表 JSON，输出每 workflow p50/p95/max、排队 p95、p95<10m 判定、flaky 翻转数、PR opened→merged 时延 p50/p95。
验收证据标准（合入后首周）：快车道 p95<10m 且排队 p95<1m；Docker main 车道 p95 较基线（小时级）降至分钟级并给出样本；翻转数=0 或每条有登记；PR 到交付 p50/p95 与基线周对比。没有这些数据不宣称提速完成。
依据：DORA CI 能力（反馈几分钟、上限约 10 分钟、超了就并行/拆分）https://dora.dev/capabilities/continuous-integration/ ；主干开发短分支小批量 https://dora.dev/capabilities/trunk-based-development/

## 5. 落地批次（小 PR、短分支、批量一次覆盖）
1. PR-A：ci-fast.yml + flaky 登记/脚本 + 删 5 条旧 workflow + 分支保护改 required check。验证：本 PR 自身快车道绿且墙钟记录。
2. PR-B：docker-publish.yml 原生双架构。验证：PR 双架构构建绿；合 main 后 slim/sha- digest 一致、双平台 manifest、匿名可拉（沿用 #736 核验清单）。
3. PR-C（首周数据后）：按 ci_metrics 输出再平衡 Rust/UI 分片、调 timeout；无数据不动。
回滚：每 PR 独立 revert 即恢复旧 workflow；ci-fast 与 docker 互不依赖，可单独回滚。错误预算口径：快车道 p95 连续 3 天 ≥10m 或翻转>0 未登记 ⇒ 冻结非紧急流程变更，先修 CI。

## 6. 本地验证证据（2026-12-26）
- `python3 -m unittest discover -s tests`：7/7 绿（flaky 到期/超期/缺 owner、p95/SLO、翻转检测、PR 时延）。
- 两份 workflow YAML 解析通过、每 job 均有 timeout-minutes；flaky 空登记校验通过；ci_metrics 冒烟输出正常。
- 未验证：GitHub 真实 runner 上的墙钟、arm64 runner 可用性、manifest 合并——须在 PR-A/B 的真实 CI 里验证，本包不谎称已上线/已达标。

## 返工 #834（#818/#819 门禁打回后）
- **F1 已关**：docker-publish 重构为 build（PR/main/tag/dispatch 只构建不推送、无写包权限）/ publish+merge+kali（仅 tag 或 dispatch + `environment: production-approval` 审批，packages:write 只给这三个 job）；顶层 `permissions: {}` 逐 job 最小授权；全部 checkout `persist-credentials: false`；PR paths 与 push paths 对齐。
- **gate fail-closed**：无条件 job（changes/meta/flaky-registry）必须 success；条件 job 应跑必须 success、未命中必须 skipped、判定非法即红——全 skipped 零检查不再报绿。未知路径保守全跑；`.github/` 改动触发 rust/frontend/container/security/flow 全区域。
- **必需集对齐 #813**：新增 L0 meta（PR 描述五段+关联需求，scripts/pr_meta_check.py）、L3 security-scan（gitleaks+trivy fs+pip-audit+cargo-audit）、audit:api、flow-tests（python unittest + node 引擎测试进门禁）、L4 docker-slim 只构建不推送进 PR 必需集。降级声明：coverage 无基线不作门禁、SAST 以 clippy+trivy 为限，人工安全评审保留；CI<10 当前未达标（slim 实测 11m26s）如实标红。
- **flaky 定版**：cap10/7天/since≤today<expires/证据+intermittent 必填/安全类禁隔离/续期一次双确认/假跑 command 拒绝，与 flow-engine 同口径。
- **时延定版**：新增 scripts/latency.py 为 #817 v1.0 唯一口径（percentile_cont、ready→delivered、样本门槛），ci_metrics 引用之；无 ready/delivered 事件记 NA 不冒充。
- **门禁自改防护**：.github/CODEOWNERS 覆盖 workflow/门禁脚本/flow-809；dependabot 跟进 Action 更新。
- **落地设置清单（代码外，须长官/仓库管理员在合入时配，配完才算生效）**：①分支保护 required check=`CI fast gate`、require code-owner review、dismiss stale approvals；②environment `production-approval` 配 required reviewer=长官；③Action 锁全长 SHA；④落地路径：scripts/*.py、tests/、flow-809/ 按本包相对位置入仓（flow-tests job 按此路径跑，缺文件即红）。
- 验证：`python3 -m unittest discover -s tests` 16/16；两 workflow YAML 解析+静态断言（权限/environment/checkout/timeout/gate needs 全覆盖）通过。真实 runner 墙钟/arm64/manifest 仍须 PR-A/B 真 CI 验证，不谎称达标。

## 返工 #841（#835 R3/R4/R5 / #836 S2 复检打回后）
- **区域映射唯一实现（R3）**：新增 `scripts/changed_areas.py`，ci-fast `changes` 调用之（脚本缺失即红，CODEOWNERS 已覆盖）；未知路径/空变更集保守全跑；每个非纯文档已知路径至少映射一个实质区域（`web/server.py`、`web/templates/*` 进 container+security）；纯文档（docs/README/LICENSE/NOTICE）显式豁免条件区域。表驱动测试覆盖全部已知顶层路径。
- **密钥扫描无条件（S2）**：gitleaks 拆为无条件 `secret-scan` job（无 needs/if，每 PR 必跑，含 docs/agents/skills/flow-809/README 改动），gate 无条件 success 校验含之；L3 security-scan 保留条件 SCA/静态扫描，gate 区分两者。静态断言测试锁定。
- **flaky 类别封闭枚举（R4）**：与 flow-engine 同表，归一化小写，`Security` 仍禁隔离、`authentication`/未知拒绝。
- **时延偏序（R5）**：latency.py 单调改偏序，与 JS 镜像同约束同向量。
- 验证：`python3 -m unittest discover -s tests` 24/24；两 workflow YAML 解析通过（ci-fast 18 jobs 全有 timeout，checkout 17/17 `persist-credentials: false`）。真实 runner 墙钟仍须 PR-A/B 真 CI 验证，不谎称达标；代码外设置清单（分支保护/environment 审批/锁 SHA）不变，未配前不得合入启用。

## 返工 #848（#843 T2 文档伪装 + Nit）
- **T2 文档豁免锚定**：`scripts/changed_areas.py` 纯文档豁免收窄为 docs/** 文档扩展名（.md/.txt/.rst/.adoc）与 README/LICENSE/NOTICE 精确名/文档扩展名（LICENSE-MIT 等无代码扩展名变体可）；代码扩展名（.py/.sh/.js/.rs/.yml/.html 等）无论在 docs/ 还是伪装 README/LICENSE/NOTICE 前缀，一律映射 `security+flow` 条件扫描；非文档非代码的未知 docs 文件（如 docs/image.png）保守全跑。真文档仍豁免条件区域，无条件 secret-scan/meta/flaky 照跑。
- Nit 顺手：flaky_gate `renewals:True`（bool 冒充 int）拒绝；`bash -c true`/`sh -c 'exit 0'`/`python3 -c pass` 包装假跑 command 拒绝。
- 验证：`python3 -m unittest discover -s tests` 29/29（原 24 + 新增 5：伪装代码/真文档豁免/混合、renewals bool、包装假跑）。
