# 程序开发空间新流程落地包（需求 #809，#857 批量启用接线中 / 子任务 #860）

单变更只做一事：空间流程引擎。零依赖 Node ≥18 纯函数 + 串行队列类，可整包嵌入空间后端。
依据上游：#812 PRD、#813 设计定版 D1–D7、#814 批0-2/M0 重排台账、#858/#859 批量启用定版。
现状口径（#857）：长官已批准批量启用（接线+PR-A+PR-B+仓库设置，红线不变），接线层在
`../flow-wiring-860/`（flag `flow809_new_process` 默认关）；**仍未推送、未合并、未发布、
未推镜像、未写回 Mac，推送/合 main/开 flag 待长官拍板。** 引擎测试 23/23（#860 补 Nit-1/3）。

## 文件（整包一次交付，不逐文件）
| 文件 | 内容 |
|---|---|
| `flow-config.json` | 版本化流程配置：小PR阈值、五条并行车道与预算、机械/人工评审分工、flaky 上限、红线清单、feature flag（默认关） |
| `flow-engine.mjs` | 引擎：`validateSmallPR` / `planParallelChecks` / `classifyCheckRun` / `routeReview` / `redlineGate` / `IntegrationQueue` / `FlakyRegistry` / `latencySegments+latencyReport` / `deriveStatus+toViewModel` |
| `flow-engine.test.mjs` | 同批测试 12 例，`node --test flow-engine.test.mjs` |

## 五项改造如何落地
1. **小PR规则校验**（presubmit，`validateSmallPR`）：有效行排除生成/lockfile/纯移动、整删按1行；目标 ≤200行/≤10文件，201–400 须写不可拆理由，>400/多concern/缺描述五段/无同批测试/无flag藏半成品 → block；例外类别（生成整包/机械改名/纯删除）标注后放行——批1 的 36 个 assets 文件即此口径，实测计 0 行。分支双时钟：`author_age` 目标≤1天硬上限2天，`approval_wait` 单独计量不考核，避免红线等待把分支误判成长命。
2. **检查全并行调度**（`planParallelChecks`）：无依赖车道同波（L0 meta/L1 frontend/L2 rust/L3 security/L4 docker-slim），串行边只许真依赖且成环即报错；墙钟 = 排队1 + 关键路径 + 汇总0.5，预算口径 9.5min ≤10；便宜检查先报但不取消其他车道（一轮拿全信号）；只取消被新 push 取代的 PR run，永不取消 main/队列 run；每 job 必设 timeout。
3. **自动验证替代重复人工评审**（`routeReview`）：格式/lint/类型/单测/覆盖/静态/密钥/依赖/描述/大小/关联 11 项机械检查自动 presubmit；人工只审设计取舍、业务正确性、安全边界、测试充分性；代码∥安全单次综合评审一份结论；Nit 只记录不挡集成；AI 意见只作 advisory，永不单独放行或阻塞。
4. **实现并行/集成串行队列**（`IntegrationQueue`）：实现池不限并发、就绪即入队；集成槽一次一项（串行租约），组合 = main + 前方已可合 + 本 PR；红者移出回作者、后方按新组合重测、不阻塞无关实现；去重键 = 需求+阶段+PR，重复派单直接拒绝（K6）；绿+评审过只到「可合（待长官批）」，`approve` 无长官确认一律拒绝——引擎不执行推送/合并。
5. **状态与时延实时展示**（`deriveStatus`/`toViewModel`/`latencyReport`）：状态单源派生（待命/排队集成/集成中/可合·待长官批/未触发…），阻塞必带原因，禁止手填已绿；时延分段（检查/评审/排队/PR→可合/批准等待），P50/P90 与基线对比、目标 -30%，基线样本 <10 时明确标注不得宣称达标；`classifyCheckRun` 把未触发/排队/运行/真失败分开，未触发绝不派返工（K1，#696/#753 空转根源）。

## flaky 隔离（`FlakyRegistry`）
登记必须有负责人，移入 quarantine 非阻塞车道继续跑，7 天期限、存量上限 5 超限冻结新增（第 6 项拒绝）；重试 ≤1 次，passed-on-retry 计数且 >0 必上报，禁止重试到绿掩盖。退出隔离须连续 50 次通过或全绿满 3 天且窗口零失败（20 次拒绝），`flaky_gate.py validate_exit/exit-check` 与本引擎 `resolve` 同口径机械校验（#933 设计 2.6，#2392 f4）。

## 接入空间的接线点（下一步集成，非本包范围）
- 派单时：`validateSmallPR` 作 presubmit 校验，block 回作者不进评审；`IntegrationQueue.enqueue` 去重。
- 阶段推进时：检查车道按 `planParallelChecks(config.ci.lanes)` 同波派发；评审阶段只派一波（代码∥安全）。
- 状态展示：名牌/卡片改读 `deriveStatus` + `toViewModel`（沿用现有 3s/15s 轮询）；时延卡读 `latencyReport`。
- 放量：`flow809_new_process` flag 默认关，批0-2/M0 先开灰度；回滚 = 关开关回旧串行流程，队列中已入队项保留状态人工处理，旧路径清理在灰度稳定后单独小PR。

## 提速证据（诚实口径）
- 预算模型：五车道串行求和 21min → 并行墙钟 9.5min（排队1+最长车道8+汇总0.5），测试实测断言通过。
- 现状未达标如实标红：#814 实测最长项 Build(slim) 11m26s > L4 预算 8min，只并行不压最长项数学上不可能 <10min，压缩归 #816（缓存/分片/选测）；本包提供预算与判定，`withinBudget=false` 时如实报红不预支结论。
- 阶段路径：旧 7 阶段串行 → 定义→开发→单次评审→测试（#814 口径），机械评审项 11 类转自动、人工评审由多波降为一波。
- 真实 PR→可合 P50 降幅须待新流程跑满 ≥10 个样本后由 `latencyReport` 出数，现阶段不宣称。

## 验证
`node --test flow-engine.test.mjs` → 12/12 pass（小PR三档/双时钟、并行墙钟9.5、未触发不派返工、Nit/AI 不挡、红线全拒、队列串行+去重+红移出、flaky 上限、时延口径、状态派生、配置一致性）。

## 兼容与迁移
纯新增模块，不改现有空间数据结构；配置版本化（version=1），改阈值走小PR+单次评审；Draft PR #1 存量例外冻结口径不变（#813 D7），M0 新开短分支小PR入队。

## 返工 #834（#818/#819 门禁打回后，fail-closed 定版）
- 评审：`routeReview(findings, evidence)` 四必需车道（code/security/tests/autoChecks）完成证据缺一不可集成，空 findings 不再放行；门禁角色（code-gate/security-gate）结论阻塞，普通 AI advisory、AI 安全阻塞待安全评审；critical 计阻塞，secret-scan 标 nit 无安全降级计阻塞，未知 severity 计阻塞。
- 队列：`finish` 须必需检查终态+headSha+组合 SHA+评审/测试显式完成+证据链接，缺证据留槽不放行；`approve` 只许队头、批准绑定 PR+headSha+过期+证据（布尔自报无效），状态 `approved`≠已交付；`invalidate` 处理新 push 使条目与后方回队重测；事件带 actor/reason/evidenceUrl。
- 小 PR：服务端 diff provenance 必填；例外须文件构成 ≥80% 达标+评审确认、计入行 ≤200、且不豁免同批测试（豁免须 testWaiver）；负数/NaN/缺字段/未知类别全 block。
- 红线闸默认拒绝：未知动作拒绝，merge/release/deploy 别名归红线；批准记录校验见上。
- 检查分类与 ci-fast gate 共用口径：skipped 仅路径无关已留痕才绿，neutral/stale/cancelled/timed_out/action_required/未知非绿不派返工，failure 才派返工；`deriveStatus` 中 CI 红覆盖「可合」标签。
- flaky 定版 cap5/7天/续期一次双确认/证据必填/安全类禁隔离/到期恢复阻塞（gateStatus）/退出连续50次或全绿满3天，与 flaky_gate.py 同口径（#2392 f4 对齐 #933 设计 2.6，统一口径）。
- 时延唯一口径 #817 v1.0：ready_at→delivered_at、percentile_cont 插值、分段可重叠、样本门槛、样本不足 targetMet=null；Python 规范实现 `ci-parallel-816/scripts/latency.py`，本引擎为 JS 镜像同向量。
- 验证：`node --test flow-engine.test.mjs` 13/13（含每条绕过用例负例）。
- 本包行数超自家 400 行解释线说明：引擎+测试为单 concern「流程门禁 fail-closed」不可拆分交付，拆开会使门禁口径跨包漂移；按自家规则以此段作不可拆理由，单次评审确认。

## 返工 #841（#835 R1–R5 / #836 S1–S3 复检打回后）
- **必需集完整性（R1/S1）**：`config.ci.requiredCheckNames`（五车道）定版名单，`IntegrationQueue.finish` 逐名校验齐备、每项 `required` 不得降级、每项绑定 `headSha+combinationSha`；缺名/重名/未知/挑报一律留槽不放行（补证据可恢复）。**接线契约**：checks 必须由系统按确切 SHA 从 GitHub check-runs 拉取组装，禁止作者侧组装上报。
- **组合世代（R2）**：组合指纹=`main+前方(prId@headSha)+本PR@headSha`；前方 `invalidate`/被移出时，后方 integrating/mergeable/queued 全回队重测，`finish`/`approve` 校验 `needsRetest` 与指纹，前方按序批准出队为合法流。
- **AI 阻塞处置（S3）**：AI block/critical 不限 kind 命名一律待 code/security-gate 处置（dismissed+理由解除、confirmed 转阻塞、AI 不得自处置）；AI nit 仍仅 advisory。
- **flaky 类别封闭枚举（R4）**：general/security/auth/ui/integration/unit/performance，归一化小写，未知/同义词拒绝，与 flaky_gate.py 同表。
- **时延偏序（R5）**：单调改偏序约束，approved 可早于 checksPassed（并行合法流），JS/Python 同约束同向量。
- 配置 version=3。验证：`node --test flow-engine.test.mjs` 18/18。

## 返工 #848（#842 T1 / #843 T1–T4 复检打回后）
- **T1 全 skipped 不得可合**：config 拆无条件/条件车道（version=4）——`unconditionalCheckNames=['L0-meta']` 必须 `conclusion=success`，skipped 永不绿；条件车道 skipped 须证明对象 `pathIrrelevantProof{source:'changed_areas',area（与 checkAreaMap 车道映射相符）,changesEvidenceUrl,headSha（绑定确切 SHA）}`，裸布尔 `pathIrrelevantProven` 不再是证明。`classifyCheckRun` 与 `IntegrationQueue.finish` 共用 `validatePathIrrelevantProof`；缺证明/area 不符/旧 SHA 证明留槽补证据。合法 docs-only（L0 success+条件车道带证明 skipped）仍可合。接线契约：证明由系统侧 changes 判定记录签发，禁止作者侧自报。
- **T3 状态造假面**：`deriveStatus` 只要最新 checkRun 非绿（含 queued/running/not_triggered/skipped 未证明）一律覆盖「可合」标签并 `blocking=true`，旧绿不得顶新 SHA；未触发仍不派返工。
- **T4 findings 非数组**：`routeReview(null/undefined/非数组)` 返回 `invalidInput=true, canIntegrate=false`；空数组才表示已评审无阻塞；非对象元素计阻塞不崩。
- Nit 顺手：非终态检查 `finish` 留槽 `waiting=true` 不移出误杀；未来签发的批准无效。
- 验证：`node --test flow-engine.test.mjs` 21/21（原 18 + 新增 3：全 skipped/docs-only、T3 三状态、T4 非数组）。

## 接线 #860（#857 批量启用①，flag 默认关）
- Nit-1 修：`validatePathIrrelevantProof` 展示面 fail-closed——无 name/未知车道/无条件车道 skipped 永不绿，name 须∈条件车道、area 与 checkAreaMap 相符且∈映射值、changesEvidenceUrl 限 https、check 须绑 headSha；新增 `isHttpsUrl/escapeHtml/safeEvidenceLink` 证据链接转义。
- Nit-2：本 README 与 ci-parallel-816 README 头部口径更新为 #857 批量启用（仍未推送/未合并/待长官批）。
- Nit-3：`snapshot/toViewModel` 补测。验证：`node --test flow-engine.test.mjs` 23/23。
- 接线层在 `../flow-wiring-860/`（开关灰度/系统证据信封/状态单源/回滚保留），与本引擎同批 28/28。
