// #875 端到端类型契约:空间后端(getstate/reportdecision/plantask)与前端展示共用。
// A15/B60 为暂定档位(provisional 恒 true);decisionAutoAdvance 在类型层即为 false,
// 外部载荷无法在类型上构造出开启状态,开启须单独变更改此契约并走评审。
import type { Flags, SubtaskSkeleton, ProgressInput } from "../flow-speedup-826/speedup.d.ts";

export interface ProvisionalTier { minutes: number; provisional: true; label: string }
export interface ProvisionalDecisionConfig {
  provisional: true;
  timeoutMinutes: { A: 15; B: 60 };
  tiers: { A: ProvisionalTier; B: ProvisionalTier };
  undoWindowHours: number;
  overturnCircuitBreaker: number;
  decisionAutoAdvance: false;
}
export declare const PROVISIONAL_DECISION_CONFIG: Readonly<ProvisionalDecisionConfig>;

export interface ResolvedFlags {
  flags: Readonly<Flags & { decisionAutoAdvance: false }>;
  autoAdvanceBlocked: boolean;
  autoAdvanceBlockReason: string | null;
}
export declare function resolveFlags(input?: unknown): ResolvedFlags;
export declare function validateProvisionalConfig(cfg: unknown): string[];

export interface TemplatePreview {
  ok: boolean; mode: "template" | "manual"; confidence: number;
  reason?: string; templateId?: string; templateVersion?: number;
  weightSum?: number; redlineStages?: string[]; allAutoAdvanceOff?: boolean;
  subtasks: SubtaskSkeleton[];
}
export declare function previewTemplate(
  input: { requestType?: string; title?: string; acceptance?: string; parentId?: number | string },
  flagInput?: unknown): TemplatePreview;

export interface RealtimeProgress {
  percent: number | null; disabled: boolean;
  scopeVersion: number; scopeChanged: boolean; excludedCancelled: number;
  stale: { stage: string; staleMinutes: number | null }[];
  derivedAt: string; source: "derived-single-source"; interpolation: false;
  subtasks: { stage: string | null; status: string | null; weight: number;
    percent: number | null; badge: string | null; stale: boolean;
    progressAt: number | null }[];
}
export declare function realtimeProgress(subtasks: ProgressInput[],
  opts?: { now?: number; scopeVersion?: number; prevScopeVersion?: number | null;
    flagInput?: unknown }): RealtimeProgress;

/** 默认推荐只展示:recommendation.executable 恒 false,selectedOption 恒 null。 */
export interface DecisionDisplayModel {
  id: number | null; question: string; state: string;
  recommendation: { text: string; reason: string; displayOnly: true; executable: false } | null;
  options: { label: string; isRecommended: boolean; selected: false }[];
  selectedOption: null; requiresExplicitAnswer: true;
  tier: { code: "A" | "B"; minutes: number; provisional: true; label: string } | null;
  deadlineAt: string | null; remainingMinutes: number | null;
  expired: boolean; expiredNote: string | null;
  redline: boolean; neverAuto: boolean; configValid: boolean; configErrors: string[];
  autoAdvance: { enabled: false; willAutoAdvance: false; note: string };
}
export declare function decisionDisplayModel(decision?: unknown,
  opts?: { now?: number; config?: ProvisionalDecisionConfig }): DecisionDisplayModel;

export interface AutoAdvanceOffEvidence {
  ok: boolean;
  config: { provisional: true; timeoutMinutes: { A: 15; B: 60 }; decisionAutoAdvance: false };
  checks: { name: string; pass: boolean; detail: string }[];
}
export declare function runAutoAdvanceOffVerification(): AutoAdvanceOffEvidence;
