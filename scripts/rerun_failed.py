#!/usr/bin/env python3
"""失败只重跑失败项（#884 返工，修 #882 B3/#883 B1 flaky 蒙混通道）。

红线（fail-closed）：
- 任一 testFailed 非空 -> 整体拒绝自动重跑（gh run rerun --failed 会重跑全部
  失败 job，混合失败时测试失败会被一并重跑，故不做部分放行）；
- infra 判定只用结构化信号，禁止 job 名子串：conclusion=timed_out，或
  runner_lost=true（无 runner/steps 的普通 failure 不猜 infra，按测试失败处理）；
  job 名含 runner 的普通测试 failure 仍是 testFailed；
- cancelled 原因不可区分（用户取消/concurrency 顶替/fail-fast 连带）-> 拒绝，
  重跑已被顶替的旧 SHA 无意义；
- attempt 必须经 gh api 实查 run_attempt 核实（attempt_verified），调用方自报
  不算数；上限读 config rerunFailed.maxAttempts，autoRerunTestFailures 必须 false；
- --execute 必须带 --repo，执行前经 API 复核 run 状态/attempt 与 jobs，
  任一核实失败即拒绝（exit 2），不凭本地文件执行。
默认 dry-run 只出计划。
"""
import argparse, json, subprocess, sys

def _is_infra(job):
    if job.get("conclusion") == "timed_out":
        return True
    if job.get("runner_lost") is True:
        return True
    return False

def plan(jobs, run_id, attempt=1, max_attempts=1, attempt_verified=False):
    failed = [j for j in jobs if j.get("conclusion") in ("failure", "cancelled", "timed_out")]
    infra, test_fail, cancelled = [], [], []
    for j in failed:
        if j.get("conclusion") == "cancelled":
            cancelled.append(j["name"])
        elif _is_infra(j):
            infra.append(j["name"])
        else:
            test_fail.append(j["name"])
    reasons = []
    if test_fail:
        reasons.append("存在测试失败，整体拒绝自动重跑（防 flaky 蒙混，需修复新提交或隔离登记）")
    if cancelled:
        reasons.append("存在 cancelled（原因不可区分/可能已被顶替），拒绝自动重跑")
    if not infra:
        reasons.append("无基础设施失败")
    if not attempt_verified:
        reasons.append("attempt 未经 API 核实，拒绝（调用方自报不算数）")
    if attempt > max_attempts:
        reasons.append(f"attempt={attempt} 超上限 maxAttempts={max_attempts}")
    eligible = not reasons
    return {"runId": run_id, "failedJobs": [j["name"] for j in failed],
            "infraFailed": infra, "testFailed": test_fail, "cancelledJobs": cancelled,
            "skippedOrSuccessExcluded": [j["name"] for j in jobs if j not in failed],
            "attempt": attempt, "maxAttempts": max_attempts,
            "attemptVerified": bool(attempt_verified),
            "rerunEligible": eligible,
            "command": f"gh run rerun {run_id} --failed" if eligible else None,
            "reason": "仅基础设施失败且 attempt 已核实未超上限，可重跑失败项" if eligible
                      else "；".join(reasons)}

def _gh_api(path):
    out = subprocess.check_output(["gh", "api", path], text=True)
    return json.loads(out)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--jobs", help="gh api .../jobs JSON 文件（dry-run 计划用）")
    ap.add_argument("--run-id", required=True)
    ap.add_argument("--repo", help="owner/repo；--execute 必填，dry-run 带则经 API 核实 attempt/jobs")
    ap.add_argument("--config", default=".github/ci-speedup.config.json")
    ap.add_argument("--execute", action="store_true", help="真执行（仅 infra 且 API 核实通过）")
    a = ap.parse_args()
    max_attempts = 1
    try:
        with open(a.config, encoding="utf-8") as fh:
            cfg = json.load(fh).get("rerunFailed", {})
        if cfg.get("autoRerunTestFailures") is not False:
            print("拒绝：config rerunFailed.autoRerunTestFailures 必须为 false", file=sys.stderr)
            return 2
        max_attempts = int(cfg.get("maxAttempts", 1))
    except FileNotFoundError:
        if a.execute:
            print("拒绝：config 缺失，无法核上限", file=sys.stderr); return 2
    jobs, attempt, verified = None, 1, False
    if a.repo:
        try:
            run = _gh_api(f"repos/{a.repo}/actions/runs/{a.run_id}")
            attempt = int(run["run_attempt"]); verified = True
            if run.get("status") != "completed":
                print(f"拒绝：run 状态={run.get('status')} 非 completed", file=sys.stderr); return 2
            jobs = _gh_api(f"repos/{a.repo}/actions/runs/{a.run_id}/jobs").get("jobs", [])
        except Exception as e:  # 核实失败 fail-closed
            print(f"拒绝：API 核实失败 {e}", file=sys.stderr); return 2
    elif a.execute:
        print("拒绝：--execute 必须带 --repo 经 API 核实 attempt/jobs", file=sys.stderr); return 2
    if jobs is None:
        if not a.jobs:
            print("拒绝：需 --jobs 或 --repo", file=sys.stderr); return 2
        with open(a.jobs, encoding="utf-8") as fh:
            data = json.load(fh)
        jobs = data.get("jobs", data if isinstance(data, list) else [])
    p = plan(jobs, a.run_id, attempt, max_attempts, verified)
    print(json.dumps(p, ensure_ascii=False))
    if a.execute:
        if not p["rerunEligible"]:
            print("拒绝执行: " + p["reason"], file=sys.stderr); return 2
        subprocess.check_call(["gh", "run", "rerun", str(a.run_id), "--failed",
                               "--repo", a.repo])
    return 0

if __name__ == "__main__":
    sys.exit(main())
