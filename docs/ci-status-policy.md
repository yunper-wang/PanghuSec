# CI 状态口径与防空转规则（#920 / #926）

适用：PanghuSec 仓库 GitHub Actions 与程序开发空间的 CI 相关派单/汇报。
上游依据：#921 真 CI 台账、#922 证据复核、#923 评审判定标准、#924 根因与防复发设计。
分类与重试判定由 `scripts/ci_status.py` 机械执行，本文件是其口径说明；两者冲突时以代码+测试为准并同步修订。

## 1. 触发条件规则（治未触发误判）

1. **required 门禁 workflow 禁止 workflow 级 `paths`/`paths-ignore`/`branches` 过滤。**
   被过滤掉的 workflow 不产生任何 check run，required check 会永远 pending，并被误读成失败。
   按路径省算力改用 job 级 `if:`：被跳过的 job 仍上报 check run（skipped 结论满足 required）。
2. **路径过滤的非 required workflow 可以保留**，但其 check 缺席只能记 `ci_not_triggered`，
   不得派业务返工；要么改触发条件，要么接受缺席并在台账注明。
3. **`[skip ci]` 等标记只用于明确不需 CI 的批次提交**，且必须在派单/台账中预先声明
   「本批未触发属预期」；带 skip 标记的 head commit 不得作为交付候选，交付前必须有
   无 skip 标记的新 commit 触发真 CI 并留 run 证据。skip 标记集合：
   `[skip ci]`、`[ci skip]`、`[no ci]`、`[skip actions]`、`[actions skip]`、`skip-checks: true` trailer；
   仅对 `push`/`pull_request` 生效。
4. **常开可见性 check**：`ci-status-visibility`（`.github/workflows/ci-status.yml`）
   无路径过滤、PR 与 push main 触发（push 限 main 分支）。它出现 = workflow 触发链路通；
   它与 required check 同时缺席 = 先查 skip 标记/禁用/事件不匹配，不是代码失败。
   **边界（#928 Nit）**：`[skip ci]` 的 head 提交同样抑制本 check，此时它的缺席只是
   缺席信号，不能证明触发失败或成功；skip 批次须预先声明，交付前须有无 skip 的
   新 head 触发真 CI。
5. 手动补触发用 `workflow_dispatch`，补触发的 run 同样要留 run 链接入账。

## 2. 状态四态与证据（治误报全绿/误报失败）

| ci_status | 判定 | 汇报口径 |
|---|---|---|
| `passed` | 该 SHA 全部 required check 为 success（或合规 skipped/neutral），且每个 run 有链接 | 可报「CI 全绿」并附 SHA+run 编号；仍须注明 CI 绿≠可合并/可发布（评审门禁与发布冻结另算） |
| `failed` | 该 SHA 有 run 且 job 结论 failure/timed_out/startup_failure，附失败 job 与日志定位 | 报「CI 真失败」+失败 job+下一动作；派修复返工 |
| `not_triggered` | 无 check 产生且能证明触发不匹配（skip 标记/paths·branches 未命中/事件不匹配/workflow 禁用），或其余 check 已完成通过但 required check 从未上报 | 报「CI 未触发（非失败）」；禁止派 CI 返工，派配置修复或补触发 |
| `pending` | 有 check 未完成（queued/in_progress），含 required 缺失但其余未完成 | 报「未全绿：CI 未完成」；等终态，不下结论 |
| `unknown` | cancelled（未 superseded）/action_required/stale/未知结论、证据缺失/外仓链接/残缺 SHA/只有本地结果 | 报「未全绿：状态未知」；不派返工、不报绿，先补证据/注明取消原因 |

- **事实源冻结：check runs 为准。** combined commit-status 仅作参考；
  `total_count=0` 是「无上报」，映射 unknown，永远不是失败也不是通过（#921 实证）。
- 本地测试/模拟结果只能记本地证据，字段与文案与 CI 隔离；汇总出现「CI 全绿」
  必须 ci_status=passed 且证据齐，否则分类器自动降级 unknown（fail-closed）。
- **证据 fail-closed 双向（#928 阻塞2）**：passed 与 failed 同等门槛——run URL 必须
  属于本仓库（`allowed_repo`，默认 `yunper-wang/PanghuSec`）、SHA 必须 7–40 位 hex
  且对齐；外仓链接/残缺 SHA/无链接的红一律降级 unknown 且不派返工。
- **信任根不可自证（#954 阻塞A）**：`allowed_repo` 只能由宿主代码参数
  （`classify(..., allowed_repo=...)` 或 CLI `--allowed-repo`）决定，证据 JSON 内自带
  `allowed_repo` 一律忽略；TS 侧 `allowedRepo` 漏传回退默认信任根。填报者改证据文件
  不能把外仓链接洗成全绿。
- **大小写规范化（#954 阻塞B）**：status/conclusion 先 strip+lower 再判定，
  `SUCCESS`/`Failure`/带空白与小写同结论，两包共用 golden 样本锁定。
- **同名 check 重跑（#954 Nit）**：旧 failure+新 success 并存按 fail-closed 判 failed；
  宿主/填报契约须把被重跑取代的旧 run 标 `superseded`（只认严格布尔 `true`，
  `"false"` 等真值字符串不隐藏 failure，#2020 Nit），真修复后以新 run 判定。
- **畸形类型降级（#2020 Nit）**：证据非对象、sha/commit_message 非字符串、
  check_runs/required_checks 非数组、布尔标志为字符串等一律降级 unknown/不派单，
  不抛异常；CLI 证据为 `[]` 输出 unknown（exit 1）、非法 JSON 报错 exit 2，无 traceback。
  attempt/budget 整数值浮点（0.0）与 TS 同口径接受，非整数/NaN/inf 仍拦截。
- **语义冻结（#928 阻塞1）**：上表与 TS 空间侧 `failure-guard.ts` 共用
  `scripts/golden-fixtures.json`（v2019.1，两副本字节一致）机械锁定；改判定先改
  fixtures 并同步两包。全部 skipped/neutral 满足 required 判 passed，但文案标明
  「无 success job」，不得称 success 全绿。
- cancelled 须注明人为/超时/被新 run 取代；被取代标 superseded，不计失败；
  action_required（待人工）/stale 同属 unknown，不派代码返工。

## 3. 失败分类与处置（与 #924 §5.1 一致）

`ci_failed` 派修复；`ci_not_triggered`/`ci_unknown`/`review_nit`/`misjudged`/
`flaky_suspected` 永不派开发返工（解除=重新分类/登记/改触发配置，即使记录了解除
事件也不放行重试）；`blocked_permission`/`blocked_frozen` 仅解除事件后可新派单，
新 diff 单独不放行；`gate_rejected` 只修 A 类阻塞原项；
`exec_interrupted` 可原样自动重试（attempt<2）并记录中断原因，未清零挡最终交付。
Nit 永不单独触发返工。

## 4. 重试防空转（派单前三校验，分类器 `retry_decision` 执行）

1. 变化校验：无新 diff、无新证据、阻塞未变 → 拦截并升级项目经理。
2. 阻塞类型校验：上轮属禁止原样重试类且无解除事件 → 拦截。
3. 预算校验：执行中断重试 attempt<2；`ci_failed`/`gate_rejected` 返工预算默认 3，
   `budget=0` 立即耗尽（与 TS 统一）；attempt/budget 非法（负数/NaN/非整数）或
   failure_class 未知一律 fail-closed 不派单；耗尽升级决策，不静默停；
   冻结/权限等待不消耗返工预算。

## 5. 汇报模板（每轮必填）

```
CI 状态：<passed|failed|not_triggered|pending|unknown>
对象：<repo> <branch/PR> <SHA>
证据：<run 链接与结论，或未触发证明，或缺什么证据>
分类：<failure_class 或无>
下一动作：<派谁、做什么、复检看什么>
```
缺证据的「CI 红/绿」一律退回填报者补证据，不进返工池。

## 6. 落地与回滚

- 本包为新增文件（workflow+分类器+测试+golden fixtures+本文），不改现有 workflow 触发与发布路径，
  不关闭 F1（合并自动推镜像属 M0 批量方案，待长官批准）。
- 应用后验收：开一个测试 PR，确认 `ci-status-visibility` 出现；
  再用分类器回放 #921 样本（skip 批次→not_triggered、bb30bb6 全绿→passed）。
- 回滚：删除新增五文件即恢复原状；分类器无状态、无外部依赖。
