#!/usr/bin/env python3
"""CI status classifier and anti-spin retry gate (#920/#926).

Single source of truth for turning raw CI evidence into a status that can be
reported without mislabelling "not triggered" as "failed" or "unknown" as
"green". Pure stdlib; no network. Callers supply evidence (check runs for the
exact SHA under review); this module never invents evidence.

Evidence JSON shape:
{
  "sha": "<40-hex or short sha under review>",
  "commit_message": "head commit message",
  "event": {"name": "pull_request|push|...",
            "paths_matched": true|false|null,
            "branches_matched": true|false|null,
            "workflow_disabled": false},
  "required_checks": ["gate-summary", ...],
  "check_runs": [{"name": "...", "status": "completed|in_progress|queued",
                  "conclusion": "success|failure|cancelled|timed_out|skipped|neutral|null",
                  "run_url": "https://github.com/<o>/<r>/actions/runs/<id>",
                  "head_sha": "<sha the run belongs to>",
                  "superseded": false}],
  "combined_status": {"state": "pending|success|failure", "total_count": 0},
  "local_evidence_only": false,
  "failure_context": {"failure_class": "<prior class or null>",
                      "has_new_diff": false, "has_new_evidence": false,
                      "blocker_cleared": false, "attempt": 0}
}

Output: ci_status in {passed, failed, not_triggered, pending, unknown},
failure_class per #924 section 5.1, dispatch/retry permissions, next action,
and a fail-closed one-line report. "全绿" is emitted only for passed with
complete run evidence.

Frozen semantics (#928 blocker 1 + #954 blocker B, shared golden-fixtures.json
v2019.1 with the TS failure-guard; both copies must stay byte-identical):
status/conclusion are strip+lower normalised before judging (case/whitespace
never change the verdict, same rule both packages);
success/skipped/neutral = passing component; failure/timed_out/
startup_failure = true failure; cancelled (not superseded) / action_required
/ stale / unknown conclusion = unknown, no rework dispatch; required missing
with others unfinished = pending, with others completed passing =
not_triggered; no check + no trigger proof = unknown.
Malformed runtime types degrade to unknown / no-dispatch instead of raising
(#2020 Nit): non-dict evidence, non-str sha/commit_message, non-list
check_runs/required_checks, non-bool flags ("false" strings never count as
true, incl. superseded which only honours strict True).
Evidence is fail-closed for BOTH passed and failed (#928 blocker 2): run URLs
must belong to allowed_repo (default yunper-wang/PanghuSec). The trust root is
ONLY the classify(..., allowed_repo=...) parameter / CLI --allowed-repo flag
from trusted host code; an "allowed_repo" field inside the evidence JSON is
ignored (#954 blocker A: evidence must never self-certify). SHAs must be
7-40 hex. Missing/foreign evidence downgrades to unknown, never dispatches.
"""
import json
import re
import sys

SKIP_TOKENS = ("[skip ci]", "[ci skip]", "[no ci]", "[skip actions]", "[actions skip]")
RUN_URL_RE = re.compile(r"^https://github\.com/([^/]+)/([^/]+)/actions/runs/\d+(/job/\d+)?/?$")
SHA_RE = re.compile(r"^[0-9a-f]{7,40}$", re.IGNORECASE)
DEFAULT_ALLOWED_REPO = "yunper-wang/PanghuSec"
FAIL_CONCLUSIONS = {"failure", "timed_out", "startup_failure"}
OK_CONCLUSIONS = {"success", "skipped", "neutral"}
# cancelled (cause unrecorded) / action_required (awaiting human) / stale:
# no terminal verdict, no code-rework dispatch (#923 7.2, frozen in #928).
UNKNOWN_CONCLUSIONS = {"cancelled", "action_required", "stale"}
# Classes that must NEVER be re-dispatched as rework, even with a clearing
# event: clearing means re-classify, not retry (#928 blocker 3, TS parity).
NEVER_REDISPATCH = {
    "ci_not_triggered", "ci_unknown", "review_nit", "misjudged",
    "flaky_suspected",
}
BLOCKED_CLASSES = {"blocked_permission", "blocked_frozen"}
MAX_EXEC_RETRIES = 2
DEFAULT_REWORK_BUDGET = 3


def _norm(value):
    # Runtime normalisation (#954 blocker B): status/conclusion case and
    # surrounding whitespace never change the verdict; TS parity.
    return str(value or "").strip().lower()


def _has_skip_token(message):
    if not isinstance(message, str):
        return False
    text = message.lower()
    if any(tok in text for tok in SKIP_TOKENS):
        return True
    # skip-checks trailer form
    return bool(re.search(r"(?im)^skip-checks:\s*true\s*$", message))


def _sha_matches(run_sha, sha):
    # Both sides must be real hex SHAs (7-40 chars): "b" must not prefix-match
    # a head SHA and pass as aligned evidence (#928 blocker 2).
    if not isinstance(run_sha, str) or not isinstance(sha, str):
        return False
    run_sha, sha = run_sha.strip().lower(), sha.strip().lower()
    if not SHA_RE.match(run_sha) or not SHA_RE.match(sha):
        return False
    return run_sha.startswith(sha) or sha.startswith(run_sha)


def _run_url_ok(url, allowed_repo):
    if not isinstance(url, str):
        return False
    m = RUN_URL_RE.match(url.strip())
    if not m:
        return False
    if allowed_repo and f"{m.group(1)}/{m.group(2)}".lower() != str(allowed_repo).lower():
        return False
    return True


def classify(ev, allowed_repo=None):
    if not isinstance(ev, dict):
        ev = {}
    sha = ev.get("sha") if isinstance(ev.get("sha"), str) else ""
    # Trust root only from trusted caller (#954 blocker A): never read
    # allowed_repo from the evidence itself (self-certification bypass).
    allowed_repo = (allowed_repo.strip() if isinstance(allowed_repo, str) else "") or DEFAULT_ALLOWED_REPO
    event = ev.get("event") if isinstance(ev.get("event"), dict) else {}
    required = [n for n in ev.get("required_checks") if isinstance(n, str)] \
        if isinstance(ev.get("required_checks"), list) else []
    # superseded honours strict True only (#2020 Nit): "false" must not hide a failure.
    runs = [r for r in (ev.get("check_runs") if isinstance(ev.get("check_runs"), list) else [])
            if isinstance(r, dict) and r.get("superseded") is not True]
    reasons = []

    # Evidence hygiene: runs for another SHA are not evidence for this SHA.
    aligned, misaligned = [], []
    for r in runs:
        (aligned if _sha_matches(r.get("head_sha"), sha) else misaligned).append(r)
    if misaligned:
        reasons.append(f"{len(misaligned)} check run(s) belong to a different SHA; ignored as evidence")
    by_name = {}
    for r in aligned:
        by_name.setdefault(r.get("name"), []).append(r)

    def result(ci_status, failure_class, next_action, blocks=True, rework=False):
        evidence_ok = bool(aligned) and all(
            _run_url_ok(r.get("run_url"), allowed_repo) for r in aligned)
        if ci_status in ("passed", "failed") and not evidence_ok:
            # Fail-closed both ways (#928 blocker 2): green OR red without
            # complete in-repo run evidence is unknown and dispatches nothing.
            reasons.append(
                f"{ci_status} claimed without complete in-repo ({allowed_repo}) "
                "run URLs; downgraded to unknown")
            ci_status, failure_class = "unknown", "ci_unknown"
            next_action = "补齐本仓库 run 链接证据后重新判定，不得报全绿、不得按失败派返工"
            blocks, rework = True, False
        report = _report(ci_status, sha, aligned, next_action)
        return {
            "ci_status": ci_status,
            "failure_class": failure_class,
            "blocks_delivery": blocks,
            "dispatch_rework": rework,
            "evidence_ok": evidence_ok,
            "reasons": reasons,
            "next_action": next_action,
            "report_line": report,
        }

    # 1. Not triggered: provable trigger mismatch and no check produced.
    if not aligned:
        if _has_skip_token(ev.get("commit_message")) and event.get("name") in (None, "push", "pull_request"):
            reasons.append("head commit carries a skip-ci marker; push/pull_request workflows are not triggered and create no check run")
            return result("not_triggered", "ci_not_triggered",
                          "去 skip 标记后推新 commit 触发 CI，或手动 workflow_dispatch；禁止按 CI 失败派返工")
        if event.get("paths_matched") is False or event.get("branches_matched") is False:
            reasons.append("workflow-level paths/branches filter did not match; no check run is created and a required check stays pending")
            return result("not_triggered", "ci_not_triggered",
                          "改触发条件：required 门禁 workflow 去掉 workflow 级 paths/branches 过滤，改 job 级 if 跳过；禁止按 CI 失败派返工")
        if event.get("event_mismatch") is True:
            reasons.append("event does not match workflow triggers; no check run is created")
            return result("not_triggered", "ci_not_triggered",
                          "核对事件类型与 workflow 触发条件后补触发；禁止按 CI 失败派返工")
        if event.get("workflow_disabled") is True:
            reasons.append("workflow is disabled; no check run is created")
            return result("not_triggered", "ci_not_triggered",
                          "启用 workflow 后重新触发；禁止按 CI 失败派返工")
        # No runs and no proof of non-trigger: unknown, never failed/green.
        combined = ev.get("combined_status") if isinstance(ev.get("combined_status"), dict) else {}
        if combined.get("total_count") == 0:
            reasons.append("combined commit-status total_count=0 means nothing reported; it is not a failure and not a pass")
        if ev.get("local_evidence_only") is True:
            reasons.append("only local/simulated evidence supplied; local green is not CI green")
        reasons.append("no check-run evidence for this SHA and non-trigger not proven")
        return result("unknown", "ci_unknown",
                      "补证据：该 SHA 的 check runs（run 链接+结论）或未触发证明；补齐前不派返工、不报绿")

    # 2. Runs exist: check runs are the fact source; combined status is advisory.
    combined = ev.get("combined_status") if isinstance(ev.get("combined_status"), dict) else {}
    if combined.get("total_count") == 0:
        reasons.append("combined commit-status total_count=0 ignored; check runs are the fact source")

    failed = [r for r in aligned
              if _norm(r.get("status")) == "completed"
              and _norm(r.get("conclusion")) in FAIL_CONCLUSIONS]
    unfinished = [r for r in aligned if _norm(r.get("status")) != "completed"]
    unknown_conclusion = [r for r in aligned
                          if _norm(r.get("status")) == "completed"
                          and _norm(r.get("conclusion")) not in OK_CONCLUSIONS
                          and _norm(r.get("conclusion")) not in FAIL_CONCLUSIONS]
    missing_required = [name for name in required if name not in by_name]

    if failed:
        names = ", ".join(sorted({str(r.get('name')) for r in failed}))
        reasons.append(f"check run(s) concluded failure: {names}")
        return result("failed", "ci_failed",
                      "按失败 job 日志定位修复，推新 SHA 后以真 CI 复检；禁止原样重跑求绿",
                      blocks=True, rework=True)
    if unfinished:
        names = ", ".join(sorted({str(r.get('name')) for r in unfinished}))
        reasons.append(f"check run(s) not finished: {names}")
        return result("pending", "ci_unknown",
                      "等终态或补终态证据；未完成不下失败/通过结论，不派返工")
    if unknown_conclusion:
        # cancelled/action_required/stale/unrecognised: unknown, never failed
        # and never passed; cancelled needs its cause recorded (superseded
        # runs are already filtered out above).
        detail = ", ".join(sorted({f"{r.get('name')}={r.get('conclusion')}"
                                    for r in unknown_conclusion}))
        reasons.append(f"check run(s) with non-terminal conclusion: {detail}")
        return result("unknown", "ci_unknown",
                      "注明取消原因（人为/超时/被取代）或等人工处理；被取代标 superseded 后以新 run 判定，不计失败、不派返工")
    if missing_required:
        reasons.append(f"required check(s) never reported for this SHA: {', '.join(missing_required)}")
        # Others completed passing but a required check never reported is a
        # trigger/visibility problem, not a code failure (#928 frozen table).
        return result("not_triggered", "ci_not_triggered",
                      "查触发条件（paths/branches/skip 标记/workflow 禁用）或 check 名对齐；属配置问题派 DevOps，不派业务返工")
    reasons.append(f"{len(aligned)} check run(s) for this SHA all success/skipped/neutral"
                   + (f"; required {len(required)} 齐备" if required else ""))
    return result("passed", None, "CI 已过；是否可合并仍看评审门禁与发布冻结，CI 绿不等于可合并/可发布",
                  blocks=False, rework=False)


def _report(ci_status, sha, aligned, next_action):
    short = (sha if isinstance(sha, str) and sha else "?")[:7]
    if ci_status == "passed":
        # Extract the RUN id, not the trailing job id (#954 Nit):
        # .../runs/<run_id>/job/<job_id> must report <run_id>.
        ids = ",".join(sorted({
            m.group(1) for r in aligned
            for m in [re.search(r"/actions/runs/(\d+)", str(r.get("run_url", "")))]
            if m}))
        success_n = sum(1 for r in aligned if _norm(r.get("conclusion")) == "success")
        if success_n == 0:
            # All skipped/neutral satisfies required but is not "success 全绿".
            return (f"CI 已通过（全部 skipped/neutral，无 success job）：{short} "
                    f"check runs {len(aligned)}/{len(aligned)}（run {ids}）。{next_action}")
        return f"CI 全绿：{short} check runs {len(aligned)}/{len(aligned)} 通过（success {success_n}，run {ids}）。{next_action}"
    label = {"failed": "CI 真失败", "not_triggered": "CI 未触发（非失败）",
             "pending": "CI 未完成", "unknown": "CI 状态未知（证据不足）"}[ci_status]
    return f"未全绿：{label}，{short}。下一动作：{next_action}"


def retry_decision(failure_context):
    """Anti-spin gate for re-dispatch/retry (#924 section 5.3, #928 blocker 3).

    Same matrix as TS guardRetry (shared golden-fixtures retry_cases):
    - review_nit/misjudged/ci_not_triggered/ci_unknown/flaky_suspected:
      never re-dispatched as rework, even with blocker_cleared (clearing
      means re-classify / register / fix trigger config, not retry).
    - blocked_permission/blocked_frozen: only a clearing event allows a new
      dispatch; a new diff alone does not.
    - exec_interrupted: true interruption may retry as-is, attempt < 2.
    - ci_failed/gate_rejected: needs new diff/evidence/clearing AND
      attempt < budget (default 3, ctx "budget" overrides); exhausted
      escalates instead of spinning.
    Returns (allowed, reason).
    """
    ctx = failure_context if isinstance(failure_context, dict) else {}
    cls = ctx.get("failure_class")
    # Runtime validation, TS guardRetry parity (#954 blocker B): attempt/budget
    # must be non-negative ints (bool/NaN/str/negative fail closed, no dispatch).
    attempt = ctx.get("attempt", 0)
    # Integral floats accepted for TS parity (Number.isInteger(0.0) is true,
    # #2020 Optional); bool/NaN/inf/str/negative still fail closed.
    if isinstance(attempt, float) and attempt.is_integer():
        attempt = int(attempt)
    if isinstance(attempt, bool) or not isinstance(attempt, int) or attempt < 0:
        return False, f"非法 attempt={attempt!r}，fail-closed 拦截，先补证据"
    budget_raw = ctx.get("budget")
    if isinstance(budget_raw, float) and budget_raw.is_integer():
        budget_raw = int(budget_raw)
    if budget_raw is not None and (isinstance(budget_raw, bool)
                                   or not isinstance(budget_raw, int) or budget_raw < 0):
        return False, f"非法 budget={budget_raw!r}，fail-closed 拦截，先补证据"
    # Flags honour strict True only: "false" strings must not count as change/clearing.
    changed = (ctx.get("has_new_diff") is True or ctx.get("has_new_evidence") is True
               or ctx.get("blocker_cleared") is True)
    if cls in NEVER_REDISPATCH:
        return False, f"{cls} 永不派开发返工（解除=重新分类/登记/改触发配置），禁止原样重试"
    if cls in BLOCKED_CLASSES:
        if ctx.get("blocker_cleared") is True:
            return True, "阻塞解除事件已记录，允许新派单（不耗返工预算）"
        return False, f"{cls} 未解除前禁止同角色重派，升级项目经理/决策或等解除事件"
    if cls == "exec_interrupted":
        exec_budget = MAX_EXEC_RETRIES if budget_raw is None else budget_raw
        if attempt >= exec_budget:
            return False, f"执行中断自动重试已达上限 {exec_budget}，升级决策"
        return True, "真中断原样自动重试合法（计预算，须记录中断原因）"
    if cls in ("ci_failed", "gate_rejected"):
        # budget=0 means immediately exhausted (TS parity, #954 Nit); the old
        # `or` swallowed 0 into the default 3 and kept dispatching.
        budget = DEFAULT_REWORK_BUDGET if budget_raw is None else budget_raw
        if attempt >= budget:
            return False, f"返工预算耗尽（attempt={attempt}, budget={budget}），升级决策，不静默循环"
        if not changed:
            return False, "无新 diff、无新证据、阻塞未变：原样重试拦截，升级项目经理"
        return True, "有变化证据且预算未耗尽，允许派单/重试"
    return False, f"未知 failure_class={cls!r}，fail-closed 拦截，先补分类证据"


def main(argv):
    # --allowed-repo is a TRUSTED host-side override (#954 blocker A); the
    # evidence file itself can never set the trust root.
    args, allowed_repo = list(argv[1:]), None
    if args[:1] == ["--allowed-repo"]:
        if len(args) < 3:
            print("usage: ci_status.py [--allowed-repo OWNER/REPO] <evidence.json | ->",
                  file=sys.stderr)
            return 2
        allowed_repo, args = args[1], args[2:]
    if len(args) != 1:
        print("usage: ci_status.py [--allowed-repo OWNER/REPO] <evidence.json | ->",
              file=sys.stderr)
        return 2
    try:
        raw = sys.stdin.read() if args[0] == "-" else open(args[0], encoding="utf-8").read()
        ev = json.loads(raw)
    except (OSError, ValueError) as exc:
        print(f"error: cannot read evidence JSON: {exc}", file=sys.stderr)
        return 2
    if not isinstance(ev, dict):
        ev = {}
    out = classify(ev, allowed_repo=allowed_repo)
    if isinstance(ev.get("failure_context"), dict):
        allowed, why = retry_decision(ev["failure_context"])
        out["retry_allowed"] = allowed
        out["retry_reason"] = why
    print(json.dumps(out, ensure_ascii=False, indent=2))
    # Exit code mirrors delivery gate: 0 only when CI truly passed.
    return 0 if out["ci_status"] == "passed" else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
