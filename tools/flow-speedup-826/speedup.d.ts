// 端到端类型契约:空间后端(plantask/submitdecision/getstate)与前端展示共用同一份定义。
// #838:payload 执行器绑定、提出/分类分离、持久化契约、expiredAt 语义入型。
// #844:KNOWN_ROLES 注册表、服务端生成 answerText、importState 锚校验、prepareEnable。
// #869:KNOWN_STAGES/KNOWN_GATES 未知 stage/gate/role fail-closed、hasAutoAdvanceClaim、unanchored。
export interface Flags { templates: boolean; decisionAutoAdvance: boolean; progressPercent: boolean }
export type RedlineAction = "push" | "merge" | "release" | "spend" | "device_write" | "deliver_with_red";
export type SafeAction = "route" | "template_select" | "default_option" | "retry_policy";
/** 自动推进只执行结构化 payload;自由文本 recommendation 永不成为指令。 */
export type DecisionPayload =
  | { targetRole: string; order?: number }        // route
  | { templateId: string }                        // template_select(须为仓内模板 id)
  | { optionId: string }                          // default_option(^[a-z0-9][a-z0-9_-]{0,63}$)
  | { maxAttempts: number };                      // retry_policy(0–2)
export interface TemplateStage { stage: string; role: string; gate: string; weight: number;
  dependsOn: string[]; parallelGroup: string | null; redlineFlags: RedlineAction[] }
export interface TaskTemplate { id: string; version: number; requestTypes: string[]; keywords: string[];
  excludeKeywords: string[]; stages: TemplateStage[]; acceptanceSkeleton: string[];
  redlineDeclarations: Record<"R1"|"R2"|"R3"|"R4"|"R5"|"R6", string>; milestones: Record<string, string[]> }
export interface SubtaskSkeleton extends TemplateStage { milestones: string[]; acceptanceSkeleton: string[];
  requiresApproval: boolean; autoAdvance: false; approvalNote: string | null;
  untrustedContext: string; idempotencyKey: string }
/** expired_manual 为历史状态(可作答);新实现超时只标 expiredAt、状态保持 awaiting。 */
export type DecisionState = "awaiting" | "answered" | "auto_advanced" | "expired_manual" | "undone";
export interface Decision { id: number; question: string; category: string; actionType: string;
  tier?: "A" | "B"; reversible: boolean; blastRadius: "task" | "request" | "global";
  recommendation: string; reason: string; options?: string[];
  payload?: DecisionPayload; proposerId: string; classifierId: string;
  state: DecisionState; version: number;
  createdAt: number; expiredAt: number | null;
  answeredAt: number | null;
  /** 作答=长官原话;自动推进=结构化 {executor,payload}。 */
  answer: string | { executor: string; payload: DecisionPayload } | null;
  answerText: string | null;
  autoAdvancedAt: number | null; undoDeadline: number | null; undoneAt: number | null }
export interface DecisionConfig { timeoutMinutes: Record<string, number>;
  undoWindowHours: number; overturnCircuitBreaker: number;
  /** optionId 服务端注册表;未注册拒绝自动推进。 */
  registeredOptionIds?: string[] }
export interface EngineState { version: 1; audit: object[]; circuitBroken: string[];
  stats: Record<string, { auto: number; overturned: number }>;
  headHash: string; seq: number; stateHash: string }
export interface ProgressInput { stage: string; weight: number; status: string;
  basePercent?: number; milestones?: string[]; milestonesDone?: number; progressAt?: number | null }
export declare const DEFAULT_FLAGS: Readonly<Flags>;
export declare const TEMPLATES: readonly TaskTemplate[];
export declare const REDLINE_ACTIONS: readonly RedlineAction[];
export declare const REDLINE_KEYWORDS: readonly string[];
export declare const SAFE_ACTIONS: readonly SafeAction[];
export declare const KNOWN_ROLES: readonly string[];
/** 已知 stage/gate 注册表:未知 stage/gate/role 无红线标记校验失败,展开标须批(#845 R1')。 */
export declare const KNOWN_STAGES: readonly string[];
export declare const KNOWN_GATES: readonly string[];
export declare function hasAutoAdvanceClaim(text: unknown): boolean;
export declare function describeAutoAdvance(actionType: string, payload?: DecisionPayload): string;
export declare function hasRedlineKeyword(s: unknown): boolean;
export declare function validateTemplate(t: unknown): string[];
export declare function matchTemplate(input: { requestType?: string; title?: string }):
  { template: TaskTemplate | null; confidence: number; reason: string };
export declare function expandTemplate(t: TaskTemplate, ctx: { parentId: number | string; title?: string; acceptance?: string }, flags?: Flags):
  { ok: boolean; reason?: string; subtasks: SubtaskSkeleton[] };
export declare function evaluateWhitelist(d: Partial<Decision> | null | undefined, circuitBroken?: Set<string>,
  opts?: { registeredOptionIds?: string[] | null }):
  { eligible: boolean; checks: Record<string, boolean> };
export declare class DecisionEngine {
  constructor(opts?: { flags?: Flags; config?: DecisionConfig; now?: () => number });
  readonly audit: readonly object[]; circuitBroken: Set<string>;
  create(d: Partial<Decision>): Decision;
  answer(rec: Decision, answer: string, expectedVersion: number): { ok: boolean; reason?: string };
  tick(rec: Decision): { advanced: boolean; reason?: string; notify?: string;
    checks?: Record<string, boolean>; executor?: string; payload?: DecisionPayload };
  undo(rec: Decision): { ok: boolean; reason?: string; overturnRate?: number; circuitBroken?: boolean };
  prepareEnable(records: Decision[]): { marked: number };
  exportState(): EngineState;
  importState(state: EngineState, anchor?: { headHash: string; seq: number } | null):
    { ok: boolean; auditEntries: number; headHash: string; unanchored: boolean };
}
export declare function subtaskPercent(t: ProgressInput): { percent: number; badge: string | null };
export declare function requestPercent(subtasks: ProgressInput[],
  opts?: { now?: number; scopeVersion?: number; prevScopeVersion?: number | null; flags?: Flags }):
  { percent: number | null; disabled?: boolean; scopeVersion: number; scopeChanged: boolean;
    excludedCancelled: number; stale: { stage: string; staleMinutes: number | null }[] };
