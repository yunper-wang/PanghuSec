#!/usr/bin/env python3
"""Replay tests for ci_status.py, drawn from #921/#922/#924 historical cases."""
import json
import os
import unittest

from ci_status import classify, retry_decision

SHA = "bb30bb60a0192c7f3457f0b5e8bd8fe2d87dccf4"
RUN = "https://github.com/yunper-wang/PanghuSec/actions/runs/51901101880"


def run(name="build", conclusion="success", status="completed", sha=SHA, url=RUN, **kw):
    d = {"name": name, "status": status, "conclusion": conclusion,
         "head_sha": sha, "run_url": url}
    d.update(kw)
    return d


class ClassifyTest(unittest.TestCase):
    def test_passed_despite_combined_status_pending_zero(self):
        # #921 RC2 positive case: combined pending/total=0 + checks green = passed.
        out = classify({"sha": SHA, "required_checks": ["build"],
                        "check_runs": [run()],
                        "combined_status": {"state": "pending", "total_count": 0}})
        self.assertEqual(out["ci_status"], "passed")
        self.assertFalse(out["blocks_delivery"])
        self.assertIn("CI 全绿", out["report_line"])

    def test_skip_ci_is_not_triggered_not_failed(self):
        out = classify({"sha": SHA, "commit_message": "batch 3 [skip ci]",
                        "event": {"name": "pull_request"}, "check_runs": []})
        self.assertEqual(out["ci_status"], "not_triggered")
        self.assertEqual(out["failure_class"], "ci_not_triggered")
        self.assertFalse(out["dispatch_rework"])
        self.assertNotIn("全绿", out["report_line"].split("：")[0].replace("未全绿", ""))

    def test_paths_filter_miss_is_not_triggered(self):
        out = classify({"sha": SHA, "event": {"name": "pull_request", "paths_matched": False},
                        "check_runs": []})
        self.assertEqual(out["failure_class"], "ci_not_triggered")
        self.assertFalse(out["dispatch_rework"])

    def test_no_evidence_is_unknown_never_green_or_failed(self):
        out = classify({"sha": SHA, "check_runs": [],
                        "combined_status": {"state": "pending", "total_count": 0}})
        self.assertEqual(out["ci_status"], "unknown")
        self.assertTrue(out["blocks_delivery"])
        self.assertFalse(out["dispatch_rework"])
        self.assertTrue(out["report_line"].startswith("未全绿"))

    def test_local_green_only_is_unknown(self):
        out = classify({"sha": SHA, "check_runs": [], "local_evidence_only": True})
        self.assertEqual(out["ci_status"], "unknown")

    def test_true_failure_dispatches_rework(self):
        out = classify({"sha": SHA, "check_runs": [run(conclusion="failure")]})
        self.assertEqual(out["ci_status"], "failed")
        self.assertEqual(out["failure_class"], "ci_failed")
        self.assertTrue(out["dispatch_rework"])

    def test_pending_not_terminal(self):
        out = classify({"sha": SHA, "check_runs": [run(status="in_progress", conclusion=None)]})
        self.assertEqual(out["ci_status"], "pending")
        self.assertFalse(out["dispatch_rework"])

    def test_missing_required_check_is_trigger_problem(self):
        out = classify({"sha": SHA, "required_checks": ["gate-summary", "build"],
                        "check_runs": [run()]})
        self.assertEqual(out["ci_status"], "not_triggered")
        self.assertFalse(out["dispatch_rework"])

    def test_job_level_skipped_satisfies_required(self):
        out = classify({"sha": SHA, "required_checks": ["gate-summary"],
                        "check_runs": [run(name="gate-summary", conclusion="skipped")]})
        self.assertEqual(out["ci_status"], "passed")

    def test_wrong_sha_runs_are_not_evidence(self):
        out = classify({"sha": SHA, "check_runs": [run(sha="0" * 40)]})
        self.assertEqual(out["ci_status"], "unknown")

    def test_passed_without_run_url_downgraded(self):
        out = classify({"sha": SHA, "check_runs": [run(url="")]})
        self.assertEqual(out["ci_status"], "unknown")
        self.assertTrue(out["report_line"].startswith("未全绿"))

    def test_superseded_cancelled_not_failure(self):
        out = classify({"sha": SHA, "required_checks": ["build"],
                        "check_runs": [run(conclusion="cancelled", superseded=True), run()]})
        self.assertEqual(out["ci_status"], "passed")

    def test_cancelled_without_cause_is_unknown(self):
        out = classify({"sha": SHA, "check_runs": [run(conclusion="cancelled")]})
        self.assertEqual(out["ci_status"], "unknown")
        self.assertFalse(out["dispatch_rework"])


class RetryGateTest(unittest.TestCase):
    def test_no_change_retry_denied(self):
        allowed, _ = retry_decision({"failure_class": "ci_failed"})
        self.assertFalse(allowed)

    def test_permission_block_never_retried_as_is(self):
        allowed, _ = retry_decision({"failure_class": "blocked_permission",
                                     "has_new_diff": True})
        self.assertFalse(allowed)

    def test_frozen_block_denied_until_cleared(self):
        self.assertFalse(retry_decision({"failure_class": "blocked_frozen"})[0])
        self.assertTrue(retry_decision({"failure_class": "blocked_frozen",
                                        "blocker_cleared": True})[0])

    def test_not_triggered_and_nit_never_dispatch(self):
        for cls in ("ci_not_triggered", "review_nit", "misjudged", "flaky_suspected"):
            self.assertFalse(retry_decision({"failure_class": cls,
                                             "has_new_evidence": True})[0], cls)

    def test_exec_interrupted_budget(self):
        # True interruption may retry as-is (no diff needed), attempt < 2.
        self.assertTrue(retry_decision({"failure_class": "exec_interrupted",
                                        "attempt": 0})[0])
        self.assertTrue(retry_decision({"failure_class": "exec_interrupted",
                                        "has_new_evidence": True, "attempt": 1})[0])
        self.assertFalse(retry_decision({"failure_class": "exec_interrupted",
                                         "has_new_evidence": True, "attempt": 2})[0])

    def test_changed_gate_rework_allowed(self):
        self.assertTrue(retry_decision({"failure_class": "gate_rejected",
                                        "has_new_diff": True})[0])


class GoldenFixturesTest(unittest.TestCase):
    """#928 blocker 1/3: same golden table as TS failure-guard."""

    @classmethod
    def setUpClass(cls):
        path = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                            "golden-fixtures.json")
        with open(path, encoding="utf-8") as fh:
            cls.golden = json.load(fh)

    def test_ci_cases(self):
        sha, url = self.golden["_meta"]["sha"], self.golden["_meta"]["run_url"]
        for case in self.golden["ci_cases"]:
            ev = {"sha": sha, "required_checks": case["required"],
                  "check_runs": [dict(r, head_sha=sha, run_url=url)
                                 for r in case["runs"]]}
            proof = case.get("trigger_proof")
            if proof == "skip_ci":
                ev["commit_message"] = "batch [skip ci]"
                ev["event"] = {"name": "pull_request"}
            elif proof == "paths_filter":
                ev["event"] = {"name": "pull_request", "paths_matched": False}
            elif proof == "branches_filter":
                ev["event"] = {"name": "push", "branches_matched": False}
            elif proof == "workflow_disabled":
                ev["event"] = {"name": "push", "workflow_disabled": True}
            elif proof == "event_mismatch":
                ev["event"] = {"name": "release", "event_mismatch": True}
            out = classify(ev)
            self.assertEqual(out["ci_status"], case["expected_ci_status"], case["id"])
            self.assertEqual(out["failure_class"], case["expected_failure_class"], case["id"])
            self.assertEqual(out["dispatch_rework"], case["expected_dispatch"], case["id"])

    def test_retry_cases(self):
        for case in self.golden["retry_cases"]:
            allowed, _ = retry_decision(case)
            self.assertEqual(allowed, case["expected_allow"], case["id"])


class EvidenceBypassTest(unittest.TestCase):
    """#928 blocker 2 probes: foreign repo / short SHA / linkless red."""

    def test_foreign_run_url_not_green(self):
        out = classify({"sha": SHA, "check_runs": [
            run(url="https://github.com/evil/repo/actions/runs/1")]})
        self.assertEqual(out["ci_status"], "unknown")
        self.assertFalse(out["dispatch_rework"])
        self.assertTrue(out["report_line"].startswith("未全绿"))

    def test_short_sha_not_aligned(self):
        out = classify({"sha": "b", "check_runs": [run(sha=SHA)]})
        self.assertEqual(out["ci_status"], "unknown")
        self.assertFalse(out["dispatch_rework"])
        out = classify({"sha": SHA, "check_runs": [run(sha="b")]})
        self.assertEqual(out["ci_status"], "unknown")

    def test_non_hex_sha_not_aligned(self):
        out = classify({"sha": "zzzzzzz", "check_runs": [run(sha="zzzzzzz")]})
        self.assertEqual(out["ci_status"], "unknown")

    def test_failure_without_run_url_downgraded_no_dispatch(self):
        out = classify({"sha": SHA, "check_runs": [run(conclusion="failure", url="")]})
        self.assertEqual(out["ci_status"], "unknown")
        self.assertEqual(out["failure_class"], "ci_unknown")
        self.assertFalse(out["dispatch_rework"])
        self.assertFalse(out["evidence_ok"])

    def test_failure_with_foreign_run_url_downgraded(self):
        out = classify({"sha": SHA, "check_runs": [
            run(conclusion="failure", url="https://github.com/evil/repo/actions/runs/1")]})
        self.assertEqual(out["ci_status"], "unknown")
        self.assertFalse(out["dispatch_rework"])

    def test_allowed_repo_parameterized(self):
        # Trust root only from trusted caller parameter (#954 blocker A).
        out = classify({"sha": SHA, "check_runs": [
            run(url="https://github.com/evil/repo/actions/runs/1")]},
            allowed_repo="evil/repo")
        self.assertEqual(out["ci_status"], "passed")

    def test_evidence_self_certified_allowed_repo_ignored(self):
        # #954 blocker A probe: evidence JSON carrying allowed_repo must NOT
        # move the trust root; foreign run URL stays unknown, never 全绿.
        out = classify({"sha": SHA, "allowed_repo": "evil/repo", "check_runs": [
            run(url="https://github.com/evil/repo/actions/runs/1")]})
        self.assertEqual(out["ci_status"], "unknown")
        self.assertFalse(out["dispatch_rework"])
        self.assertTrue(out["report_line"].startswith("未全绿"))
        out = classify({"sha": SHA, "allowed_repo": "evil/repo", "check_runs": [
            run(conclusion="failure",
                url="https://github.com/evil/repo/actions/runs/1")]})
        self.assertEqual(out["ci_status"], "unknown")
        self.assertFalse(out["dispatch_rework"])

    def test_all_skipped_report_not_success_green(self):
        out = classify({"sha": SHA, "required_checks": ["build"],
                        "check_runs": [run(conclusion="skipped")]})
        self.assertEqual(out["ci_status"], "passed")
        self.assertIn("无 success job", out["report_line"])
        self.assertNotIn("CI 全绿", out["report_line"])


class RetryMatrixTest(unittest.TestCase):
    """#928 blocker 3 probes."""

    def test_nit_cleared_never_dispatches(self):
        self.assertFalse(retry_decision(
            {"failure_class": "review_nit", "blocker_cleared": True})[0])

    def test_ci_failed_budget_cap(self):
        self.assertFalse(retry_decision(
            {"failure_class": "ci_failed", "attempt": 99,
             "has_new_diff": True})[0])
        self.assertFalse(retry_decision(
            {"failure_class": "gate_rejected", "attempt": 3,
             "has_new_diff": True})[0])
        self.assertTrue(retry_decision(
            {"failure_class": "ci_failed", "attempt": 2,
             "has_new_diff": True})[0])

    def test_unknown_class_fail_closed(self):
        self.assertFalse(retry_decision(
            {"failure_class": "whatever", "has_new_diff": True})[0])


class RuntimeFailClosedTest(unittest.TestCase):
    """#954 blocker B + Nit: case normalisation, invalid retry input, budget=0."""

    def test_conclusion_case_normalised(self):
        for concl, expected in (("SUCCESS", "passed"), ("Failure", "failed"),
                                ("CANCELLED", "unknown"), (" Success ", "passed")):
            out = classify({"sha": SHA, "check_runs": [run(conclusion=concl)]})
            self.assertEqual(out["ci_status"], expected, concl)
        out = classify({"sha": SHA, "check_runs": [
            run(status=" Completed ", conclusion="FAILURE")]})
        self.assertEqual(out["ci_status"], "failed")
        self.assertTrue(out["dispatch_rework"])

    def test_invalid_attempt_budget_fail_closed(self):
        for ctx in ({"failure_class": "ci_failed", "attempt": -1, "has_new_diff": True},
                    {"failure_class": "ci_failed", "attempt": float("nan"),
                     "has_new_diff": True},
                    {"failure_class": "ci_failed", "attempt": "0", "has_new_diff": True},
                    {"failure_class": "ci_failed", "attempt": True, "has_new_diff": True},
                    {"failure_class": "ci_failed", "attempt": 0, "budget": -1,
                     "has_new_diff": True},
                    {"failure_class": "garbage", "attempt": 0, "has_new_diff": True}):
            self.assertFalse(retry_decision(ctx)[0], ctx)

    def test_budget_zero_immediately_exhausted(self):
        self.assertFalse(retry_decision(
            {"failure_class": "ci_failed", "attempt": 0, "budget": 0,
             "has_new_diff": True})[0])

    def test_report_extracts_run_id_not_job_id(self):
        out = classify({"sha": SHA, "check_runs": [run(
            url="https://github.com/yunper-wang/PanghuSec/actions/runs/51901101880/job/160464532943")]})
        self.assertEqual(out["ci_status"], "passed")
        self.assertIn("run 51901101880", out["report_line"])
        self.assertNotIn("run 160464532943", out["report_line"])


if __name__ == "__main__":
    unittest.main()


class MalformedInputTest(unittest.TestCase):
    """#2020 Nit/Optional: malformed types degrade, never raise / never green."""

    def test_malformed_evidence_degrades_to_unknown(self):
        for ev in ({"sha": 123}, {"commit_message": 123},
                   {"sha": SHA, "event": "x"},
                   {"sha": SHA, "required_checks": "gate"},
                   {"sha": SHA, "check_runs": "build"},
                   {"sha": SHA, "check_runs": {"name": "build"}},
                   {"sha": SHA, "combined_status": "pending"},
                   [], None, "passed"):
            out = classify(ev)
            self.assertEqual(out["ci_status"], "unknown", repr(ev))
            self.assertFalse(out["dispatch_rework"], repr(ev))
            self.assertTrue(out["report_line"].startswith("未全绿"), repr(ev))

    def test_superseded_strict_true_only(self):
        out = classify({"sha": SHA, "check_runs": [
            run(conclusion="failure", superseded="false"), run(name="auth")]})
        self.assertEqual(out["ci_status"], "failed")
        self.assertTrue(out["dispatch_rework"])

    def test_string_flags_never_count_as_true(self):
        self.assertFalse(retry_decision(
            {"failure_class": "ci_failed", "has_new_diff": "false"})[0])
        self.assertFalse(retry_decision(
            {"failure_class": "blocked_frozen", "blocker_cleared": "false"})[0])
        out = classify({"sha": SHA, "event": {"workflow_disabled": "false"},
                        "check_runs": []})
        self.assertEqual(out["ci_status"], "unknown")

    def test_integral_float_attempt_ts_parity(self):
        self.assertTrue(retry_decision(
            {"failure_class": "ci_failed", "attempt": 0.0,
             "has_new_diff": True})[0])
        self.assertFalse(retry_decision(
            {"failure_class": "ci_failed", "attempt": 0.5,
             "has_new_diff": True})[0])
        self.assertFalse(retry_decision(
            {"failure_class": "ci_failed", "attempt": float("inf"),
             "has_new_diff": True})[0])

    def test_cli_non_dict_evidence_no_traceback(self):
        import subprocess
        import sys
        script = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                              "ci_status.py")
        proc = subprocess.run([sys.executable, script, "-"], input="[]",
                              capture_output=True, text=True)
        self.assertEqual(proc.returncode, 1)
        self.assertNotIn("Traceback", proc.stderr)
        self.assertEqual(json.loads(proc.stdout)["ci_status"], "unknown")
        proc = subprocess.run([sys.executable, script, "-"], input="{bad",
                              capture_output=True, text=True)
        self.assertEqual(proc.returncode, 2)
        self.assertNotIn("Traceback", proc.stderr)
