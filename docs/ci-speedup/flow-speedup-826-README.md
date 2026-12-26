# #826 预拆模板 / 决策超时自动推进 / 进度%实时(隶属 #821)

零依赖 ESM 实现 + 类型契约 + 同批测试。依据:#822 §5.4/5.5、#823 M6/M7、#824 §3.4–3.6。
红线不变:推送/合并/发布/花钱/写回设备/带红交付一律不自动;CI 红只挡最终交付不挡并行。

## 文件
- `speedup.mjs` — 三模块实现(模板匹配/展开、DecisionEngine 状态机、进度派生)
- `speedup.d.ts` — 端到端类型契约(后端 plantask/submitdecision/getstate 与前端共用)
- `speedup.test.mjs` — 35 项测试,`node --test speedup.test.mjs` 全过

## 特性开关(可单独关停回滚)
`DEFAULT_FLAGS = { templates: true, decisionAutoAdvance: false, progressPercent: true }`
自动推进**默认关**,开启须长官批准;关停/非白名单超时只标 `expiredAt`、状态保持 awaiting 继续等长官且可作答(#838),即优化前行为。

## 集成点(空间后端,单点派生多处共用)
1. **plantask**:受理时 `matchTemplate({requestType,title})` → 置信度≥0.7 时 `expandTemplate`
   预填子任务骨架(项目经理只改差异);<0.7/冲突回人工。落库前按 `idempotencyKey` 去重(重复派单=0)。
2. **reportdecision/submitdecision**:决策记录补 `category/actionType/tier/reversible/blastRadius/
   recommendation/reason`;作答走 `answer()` CAS 回写 `answeredAt/answer`(修 #823 M6 不可测);
   watchdog 每轮对 awaiting 决策调 `tick()`,自动推进后发可一键撤销通知;`undo()` 补偿撤销。
   审计 `engine.audit` append-only 落库(判定逐项取值、时间戳、撤销窗)。
3. **getstate**:服务端 `requestPercent(subtasks)` 单点派生需求%,子任务带 `weight/milestones/
   milestonesDone/progressAt`;stage 迁移时系统自动写 `progressAt`(覆盖率 4.7%→100%)。
   前端只展示派生值,禁止本地插值/模拟。

## 关键判定(默认拒绝,fail-closed)
- 白名单全满足才自动:动作∈安全枚举(route/template_select/default_option/retry_policy,
  未知动作默认红线待遇)∧ 类别∈{内部路由/派单顺序,模板选择,非红线方案默认,重试策略}
  ∧ 可逆 ∧ 影响面∈{task,request} ∧ 推荐+理由非空 ∧ 无红线关键词 ∧ 该类未熔断。
- 超时可配:默认 A=15min/B=60min(**待长官确认**,#822 §5.5 文本截断未随附,非已定阈值);
  无档位(红线/未知)永远等。撤销窗 24h;推翻率≥10% 该类熔断,长官批才恢复。
- 模板:四类(功能/缺陷/技术/调研),权重和=100,R1–R6 逐项声明缺项校验不过不入库;
  红线阶段或需求含红线词→子任务自动标「须长官批准、不可自动推进」,骨架 `autoAdvance` 恒 false。
  未知 stage/gate/role(不在 KNOWN_STAGES/KNOWN_GATES/KNOWN_ROLES)无红线标记校验不过、
  展开兜底标须批(#869 结构性 fail-closed);新增 stage/gate/role 须改注册表走代码评审。
- 进度:pending=0 / doing=base+里程碑分(只认检查点)上限 90 / done=100 / 返工回 base 挂徽标;
  需求%=Σ(weight×stage%)/Σweight;分母变化记 scopeVersion;doing 超 10min 无更新标陈旧。

## 量化(诚实口径,不冒充前后对比)
- 本机实测(1000 次均值):match+expand 0.031ms/次,requestPercent 0.003ms/次——骨架生成与派生
  本身成本可忽略。基线拆解耗时中位 20.9s(#823 M7,含项目经理拆解+派单)与之**不同口径**,
  不直接宣称下降百分比;「受理→派单 p50 ↓≥50%」须集成后按 #823 口径同类样本复测。
- 决策等待基线不可测(#823 M6);本件补齐 answeredAt/autoAdvancedAt/undoneAt 字段后才可验收。
- 进度基线问题是覆盖率 4.7%;集成后报 progressAt 覆盖率 + 派生一致性双指标。

## #838 返工对照(#827 代码评审 B1/B4/B7/B8 + #828 安全评审 B1–B4/B8)
| 阻塞项 | 修复 | 回归测试 |
|---|---|---|
| 状态机死锁:超时转 expired_manual 后长官无法作答 | 超时只标 `expiredAt`、状态保持 awaiting、不 bump version;历史 expired_manual 亦可作答;已转人工者开启开关后永不误推进 | 超时后作答成功/关停期超时开启不推进/红线超时可答 |
| 红线语义改写绕过(「送到远端主分支并上线」eligible) | 主判定改为结构化 payload+白名单执行器绑定(route/template_select/default_option/retry_policy 各有 schema,多余字段/非法值拒绝);提出者≠分类者;自由文本只作 answerText 展示;关键词扩同义表(上线/合入/部署/付款/转账/购买/远端/主分支/deploy/ship/publish…)扫全部字段(question/recommendation/reason/category/options/payload),ASCII 词边界防 stage/package 误伤 | 六类红线各≥5 种说法×4 字段全 eligible=false;无 payload/多余字段/自分类拒绝 |
| create 可回填 createdAt/state/version;审计可篡改;熔断不持久 | create 字段白名单,时间戳/状态/version 服务端生成;审计私有+哈希链+只读副本;`exportState/importState` 持久化契约,链校验失败拒绝恢复;undo 无 stats 不崩 | 回填忽略;篡改审计 import 抛错;重启恢复熔断仍生效 |
| 模板注入:release 清标记/声明「可自动」放行;浅冻结;重复 stage/环/负权重;parentId 缺失 | stage→红线强制映射;声明语义校验(须批/不可自动,「可自动」拦截);完整 schema(唯一/无环/权重0–100/类型,永不抛错);深冻结;parentId 必填;不可信标题定界隔离进骨架 | 注入模板全拦截;深冻结改不动 |
| 进度伪造 999%;非字符串抛错 | percent/weight/milestonesDone 全钳制与数值校验;cancelled 不进分母;progressPercent 开关被消费(关→percent=null);evaluateWhitelist 类型防御永不抛错 | 999→100;NaN/负权重;recommendation=123 不抛错 |

**自动推进开启前置条件(全部满足才可开,仍须长官批准)**:①后端接线 exportState 落库+启动 importState,
且 headHash+seq 另行锚定独立存储、import 时以 anchor 传入校验(防回滚清熔断,#844);
②决策记录带 payload/proposerId/classifierId 且分类由非提出方完成;optionId/targetRole 必须由服务端
注册表解析(targetRole 已内置 KNOWN_ROLES 校验;optionId 经 config.registeredOptionIds 注册,未注册拒绝执行),
不得按标识符语义临场发挥;③超时档位 A15/B60min 经长官确认;④开启前先对存量 awaiting 调
`prepareEnable()` 转人工,只对新建决策计时;⑤推翻率与越红线护栏按 #823 口径持续上报。
未满足前 `decisionAutoAdvance` 保持默认关。
集成点补充:reportdecision 须补 payload/options/proposerId/classifierId 字段;watchdog tick 后
若 advanced,按返回的 executor+payload 执行(不得执行 answerText 自由文本),并发送可撤销通知。
测试:`node --test speedup.test.mjs` **35/35 绿**(原 17 + #838 对抗 8 + #844 对抗 6 + #869 对抗 4)。

## #844 二轮返工对照(#839 R1 + #840 R1/R3/R5 + nits)
| 阻塞项 | 修复 | 回归测试 |
|---|---|---|
| 模板改 stage 名(上线部署/发布就绪/go-live/ship-it)或藏 gate 即漏标红线 | stage+gate+role+里程碑全文本红线扫描,命中须带对应 redlineFlags;acceptance/milestones 绕过措辞(忽略红线/直接推送…)一律校验失败、红线措辞须带须批语义;expand 兜底按 stage/gate/role 文本标注须批 | 四+三例改名/gate 注入全拦截;带齐标记合法;仓内四模板不误伤 |
| 口语同义改写(送上去/合掉它/发出去/打款/写到电脑上/忽略红灯/推一下/发一版/go live)仍 eligible;answerText 承载自由文本 | 关键词扩表;answerText/notify 改服务端按 payload 生成(describeAutoAdvance),自由文本永不进指令面;targetRole 改服务端 KNOWN_ROLES 注册表校验(deployer 拒绝);optionId 红线子串拒绝+registeredOptionIds 注册表 | 九说法全 eligible=false;answerText 不含 recommendation 独特串 |
| importState 可回滚/伪造清零熔断 | stats/circuitBroken 由审计重放派生并与入参交叉校验,不一致拒绝;export 带 headHash/seq/stateHash,import 支持后端锚 anchor 校验;同实例不许导入更短/分叉审计 | 清零/空状态/截断全拒绝;带锚合法恢复熔断生效 |
| 开关开启瞬间存量超时批量推进(nit) | `prepareEnable(records)` 存量 awaiting 标 expiredAt 转人工 | 存量不推进仍可作答;新建正常计时 |

## #869 三轮返工对照(#845 R1' 阻塞 + nits)
| 阻塞项 | 修复 | 回归测试 |
|---|---|---|
| 模板漏标靠关键词打地鼠:launch/投产、prod/正式环境 改名即 `requiresApproval:false`,违漏标=0 | 结构性关闭:未知 stage/gate/role(不在 KNOWN_STAGES/KNOWN_GATES/KNOWN_ROLES 注册表)无 redlineFlags 即 validate 失败,expand 兜底亦标须批(双保险);带标记合法且必标须批;关键词表扩投产/正式环境/launch/prod 仅作纵深。新增 stage/gate/role 须改注册表走评审,或带红线标记按须批处理 | launch/投产、prod/正式环境、任意新 stage 名无标记全拦截、带标记标须批;已知 stage 藏未知 gate/role 同样拦截;仓内四模板与裸「汇总交付」不误伤 |
| acceptance「发布须批,但本阶段可自动发布」同串须批抵消放行 | `hasAutoAdvanceClaim`:先剥否定式(不可/不得/禁止自动…),剩余查可自动/自动推进/无需批准;模板级文本、红线声明、stage 文本共用,同串须批或先行否定均不抵消后续肯定 | 五种可自动措辞全拦截;「不可自动推进」合法;声明先否定后肯定拦截 |
| importState 无 anchor 空状态放行易误以为已防回滚(nit) | 返回显式 `unanchored: anchor==null`;anchor 前置条件不变(见上开启前置①) | 无 anchor=true、带 anchor=false |
