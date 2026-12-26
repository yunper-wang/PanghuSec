# #875 开发流程提速增量层（隶属 #872）

角色：全栈工程师（十角色共用同一 AI 大脑，非真人），专长方向：特性开关与灰度。
依据：#873 设计文档 + 长官决策「批准整包推送开 PR 影子，档位 A15/B60 暂定且
自动推进保持关」。**本包未推送、未合 main、未发版、未推镜像、未写回 Mac**；
整包推送开 PR 影子由后续阶段执行，合入另请长官拍板。

不重写 #826 三模块（预拆模板 / DecisionEngine / 进度派生，35/35 绿），
只补本子任务三块：预拆预览、实时进度% 单源视图、决策默认推荐展示，
外加 A15/B60 暂定配置与自动推进硬关闭的验证证据。

## 文件（小步变更、测试同批）

| 文件 | 内容 |
|---|---|
| `flow875.mjs` | 暂定配置 + `resolveFlags` 硬关闭 + `previewTemplate` + `realtimeProgress` + `decisionDisplayModel` + `runAutoAdvanceOffVerification` |
| `flow875.d.ts` | 端到端类型契约（`decisionAutoAdvance: false`、`provisional: true` 在类型层写死） |
| `flow875.test.mjs` | 同批测试 8 例 |
| `verify.mjs` | 开关关闭验证证据打印（13 项检查，失败 exit 1）+ 本地微基准 |

依赖：`../flow-speedup-826/speedup.mjs`（整包影子 PR 须同批带上 #826 包，
或嵌入时改为空间内相对路径；不在本包复制一份，避免口径分叉）。

## 特性开关与灰度（本方向交付要点）

- `resolveFlags`：`decisionAutoAdvance` **硬关闭**——外部传布尔 `true`、
  字符串 `"true"`、伪造批准对象，一律解析为 `false` 并返回拦截原因。
  开启不是配置动作：须长官另行批准 + #826 五项前置（审计锚定、分类者≠
  提出者、档位确认、`prepareEnable()` 存量转人工、推翻率上报）齐备 +
  单独变更改类型契约走评审；本包内无可被外部载荷打开的路径。
- `templates` / `progressPercent` 可单独关停：关模板回人工拆解，
  关进度% 返回 `percent=null` 不展示，即优化前行为（回滚路径）。
- A15/B60 为**暂定配置**：`PROVISIONAL_DECISION_CONFIG.provisional=true`，
  每档带 `label: "A15（暂定）"/"B60（暂定）"` 随展示一起出现；
  `validateProvisionalConfig` 拒绝去暂定标记、`tiers` 与 `timeoutMinutes`
  双写漂移、配置里开自动推进。档位确认前不得当已定阈值宣传。

## 三块实现

1. **任务预拆模板** `previewTemplate`：匹配置信度 ≥0.7 才展开骨架
   （项目经理只改差异），<0.7/冲突/缺 parentId/开关关一律回人工；
   权重和校验 =100，红线阶段逐项列 `redlineStages` 并标须批，
   骨架 `autoAdvance` 恒 false。幂等键、未知 stage/gate/role
   fail-closed 等沿 #826（#838/#844/#869 返工成果不重做）。
2. **实时进度百分比** `realtimeProgress`：需求% 与子任务% 一次派生、
   同一数据源（`source:"derived-single-source"`、`interpolation:false`
   写死进模型供核对），前端只展示不插值模拟；doing 上限 90 不冒充
   完成、返工挂徽标、cancelled 不进分母、>10min 无更新标陈旧、
   分母变化记 `scopeVersion/scopeChanged`。
3. **决策默认推荐展示** `decisionDisplayModel`：推荐+理由高亮展示、
   暂定档位与截止/剩余分钟可见，但 `selectedOption` 恒 null、
   选项 `selected` 恒 false、`requiresExplicitAnswer` 恒 true——
   展示≠预选≠执行；自由文本 `executable:false` 永不进指令面。
   超时只标 `expired` +「不自动推进，继续等长官作答」，状态保持
   awaiting；红线动作/红线词/无档位/未知档位任一命中即
   `redline=true, neverAuto=true`（fail-closed）。

## 开关关闭验证证据（`node verify.mjs` 实测，13/13 PASS）

- 默认关、外部强开被挡、字符串/伪造批准强开被挡、A15/B60 暂定配置合法；
- 白名单本身合格（eligible=true，证明挡住它的是开关而非判定）→
  A15 超时 `advanced=false, state=awaiting`、标 `expiredAt`、长官仍可作答；
- B60 未超时不标过期、过 60min 同样不推进；
- 红线纵深防御：即使引擎层开关被误开，红线决策 24h 后仍
  `advanced=false, state=awaiting`（生产路径另有 `resolveFlags` 硬关闭）；
- 展示层不预选不执行、超时不自动 + 暂定标记、红线标 neverAuto。

## 量化（诚实口径）

本地微基准（1000 次均值，`verify.mjs` 输出）：previewTemplate 0.122ms/次、
realtimeProgress 0.007ms/次、decisionDisplayModel 0.021ms/次——本层派生/
预览成本可忽略。与拆解墙钟、决策等待等基线不同口径，不直接宣称下降
百分比；前后同口径对比由并行量化线统一口径、集成后按样本复测销账。

## 集成点（宿主 Muse 嵌入时）

1. `plantask` 受理：`previewTemplate` 预填骨架，置信度 <0.7 回人工；
   落库前按 `idempotencyKey` 去重。
2. `getstate`：服务端 `realtimeProgress` 单点派生，名牌/卡片只读该模型；
   stage 迁移时系统自动写 `progressAt`。
3. `reportdecision` 展示：`decisionDisplayModel` 生成卡片数据；
   watchdog 对 awaiting 决策 `tick()` 时 flags 必须经 `resolveFlags`
   解析（硬关闭），超时只标 `expiredAt` 继续等长官。
4. 兼容：纯新增增量层，不改现有空间数据结构；开关关即回优化前行为，
   旧路径清理在灰度稳定后单独小 PR（expand-contract）。

## 验证命令

```sh
node --test flow875.test.mjs ../flow-speedup-826/speedup.test.mjs
node verify.mjs
```
