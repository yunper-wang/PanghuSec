import sys
import unittest
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import changed_areas
import ci_metrics
import flaky_gate
import latency
import pr_meta_check

TODAY = date(2026, 12, 26)


def entry(**kw):
    base = {"id": "ui-login", "owner": "frontend", "issue": "#1",
            "since": "2026-12-24", "expires": "2026-12-31",
            "reason": "timing", "command": ["python3", "-m", "pytest", "tests/ui_login.py"],
            "evidence_url": "https://example.invalid/runs/1", "category": "general",
            "intermittent": True, "main_lane_removed": True,
            "main_lane_removal_ref": "https://example.invalid/pull/9"}
    base.update(kw)
    return base


class FlakyGate(unittest.TestCase):
    def test_valid_entry_passes(self):
        self.assertEqual(flaky_gate.validate([entry()], TODAY), [])

    def test_expired_fails(self):
        errs = flaky_gate.validate([entry(since="2026-12-18", expires="2026-12-25")], TODAY)
        self.assertTrue(any("到期" in e for e in errs))

    def test_over_7_days_fails(self):
        errs = flaky_gate.validate([entry(expires="2027-01-15")], TODAY)
        self.assertTrue(any("超过上限 7" in e for e in errs))

    def test_future_since_fails(self):  # #819 B5: 2099 预登记永久隔离
        errs = flaky_gate.validate([entry(since="2099-01-01", expires="2099-01-08")], TODAY)
        self.assertTrue(any("未来" in e for e in errs))

    def test_cap_5_boundary(self):  # #933 2.6 / #2392 f4：cap<=5
        self.assertEqual(flaky_gate.QUARANTINE_CAP, 5)
        self.assertEqual(
            flaky_gate.validate([entry(id=f"t{i}") for i in range(5)], TODAY), [])
        errs = flaky_gate.validate([entry(id=f"t{i}") for i in range(6)], TODAY)
        self.assertTrue(any("超上限 5" in e for e in errs))

    def test_exit_50_or_3_green_days(self):  # #2392 f4：20 次退出拒绝
        self.assertEqual(flaky_gate.EXIT_CONSECUTIVE_PASSES, 50)
        self.assertEqual(flaky_gate.EXIT_GREEN_DAYS, 3)
        self.assertTrue(flaky_gate.validate_exit(
            {"id": "t", "consecutive_passes": 20}))
        self.assertTrue(flaky_gate.validate_exit(
            {"id": "t", "consecutive_passes": 49}))
        self.assertEqual(flaky_gate.validate_exit(
            {"id": "t", "consecutive_passes": 50}), [])
        self.assertTrue(flaky_gate.validate_exit(
            {"id": "t", "green_since": "2026-12-23",
             "green_until": "2026-12-25", "failures_in_window": 0}))
        self.assertEqual(flaky_gate.validate_exit(
            {"id": "t", "green_since": "2026-12-23",
             "green_until": "2026-12-26", "failures_in_window": 0}), [])
        self.assertTrue(flaky_gate.validate_exit(
            {"id": "t", "consecutive_passes": 50, "failures_in_window": 1}))
        self.assertTrue(flaky_gate.validate_exit(
            {"id": "t", "consecutive_passes": True}))
        # 登记表内申请退出同样机械校验，不靠描述取严
        self.assertTrue(flaky_gate.validate(
            [entry(exit_requested=True, consecutive_passes=20)], TODAY))
        self.assertEqual(flaky_gate.validate(
            [entry(exit_requested=True, consecutive_passes=50)], TODAY), [])

    def test_missing_evidence_and_trivial_command(self):
        self.assertTrue(flaky_gate.validate([entry(evidence_url="")], TODAY))
        self.assertTrue(flaky_gate.validate([entry(intermittent=False)], TODAY))
        self.assertTrue(flaky_gate.validate([entry(command=["true"])], TODAY))

    def test_security_category_forbidden(self):
        self.assertTrue(flaky_gate.validate([entry(category="security")], TODAY))
        self.assertEqual(flaky_gate.validate(
            [entry(category="security", security_approved_by="security-gate")], TODAY), [])

    def test_renewal_once_dual_confirm(self):
        self.assertTrue(flaky_gate.validate([entry(renewals=2)], TODAY))
        self.assertTrue(flaky_gate.validate([entry(renewals=1)], TODAY))
        self.assertEqual(flaky_gate.validate([entry(
            renewals=1, renewal_approved_by_security="s",
            renewal_approved_by_test="t")], TODAY), [])

    def test_empty_registry_passes(self):
        self.assertEqual(flaky_gate.validate([], TODAY), [])

    def test_main_lane_removal_required(self):  # #931 评审阻塞4: 只登记不移出=假隔离
        for kw in ({"main_lane_removed": False}, {"main_lane_removed": None},
                   {"main_lane_removal_ref": ""}, {"main_lane_removal_ref": None}):
            errs = flaky_gate.validate([entry(**kw)], TODAY)
            self.assertTrue(any("main_lane_removed" in e for e in errs), kw)
        self.assertEqual(flaky_gate.validate([entry()], TODAY), [])


def run(name, sha, conclusion, created, started, updated, rid):
    return {"name": name, "head_sha": sha, "conclusion": conclusion, "status": "completed",
            "created_at": created, "run_started_at": started, "updated_at": updated, "id": rid}


class Metrics(unittest.TestCase):
    def test_percentile_cont_interpolation(self):  # 与 JS 引擎同向量
        self.assertEqual(latency.percentile_cont([0, 10], 0.5), 5)
        self.assertAlmostEqual(latency.percentile_cont([1, 2, 3, 4], 0.9), 3.7)

    def test_sample_thresholds(self):
        self.assertIsNone(latency.summarize([1, 2])["p50_s"])          # n<5 原始值
        self.assertIsNone(latency.summarize([1] * 10)["p90_s"])        # n<20 P90=NA
        self.assertEqual(latency.summarize([1] * 20)["p90_s"], 1)

    def test_flip_detection_and_slo_na_when_small_n(self):
        runs = [
            run("CI fast gate", "aaa", "failure", "2026-12-26T00:00:00Z", "2026-12-26T00:01:00Z", "2026-12-26T00:06:00Z", 1),
            run("CI fast gate", "aaa", "success", "2026-12-26T00:10:00Z", "2026-12-26T00:10:30Z", "2026-12-26T00:18:30Z", 2),
        ]
        rows, flips = ci_metrics.summarize_runs(runs)
        self.assertEqual(len(flips), 1)
        self.assertIsNone(rows[0]["slo_p95_lt_10m"])  # n<20 不得宣称达标
        self.assertIsNone(rows[0]["p50"])             # n<5 只列原始值

    def test_slo_with_20_runs(self):
        runs = [run("CI fast gate", f"s{i}", "success", "2026-12-26T00:00:00Z",
                    "2026-12-26T00:00:30Z", "2026-12-26T00:08:30Z", i) for i in range(20)]
        rows, _ = ci_metrics.summarize_runs(runs)
        self.assertEqual(rows[0]["p95"], 480)
        self.assertTrue(rows[0]["slo_p95_lt_10m"])

    def test_pr_latency_requires_ready_and_delivered(self):  # #817: created->merged 不冒充
        prs = [{"created_at": "2026-12-26T00:00:00Z", "merged_at": "2026-12-26T02:00:00Z"}]
        s = ci_metrics.summarize_prs(prs)
        self.assertEqual(s["delivered_n"], 0)
        self.assertIn("NA", s["note"])
        pr = {"ready_at": "2026-12-26T00:00:00Z", "delivered_at": "2026-12-26T01:00:00Z",
              "first_required_check_started_at": "2026-12-26T00:01:00Z",
              "checks_passed_at": "2026-12-26T00:10:00Z",
              "approved_at": "2026-12-26T00:15:00Z", "merged_at": "2026-12-26T00:16:00Z"}
        seg = latency.pr_latency(pr)
        self.assertEqual(seg["total_s"], 3600)
        self.assertEqual(seg["bottleneck"], "review")
        self.assertEqual(seg["delivered_date_shanghai"], "2026-12-26")

    def test_latency_report_target_null_when_small(self):
        pr = {"ready_at": "2026-12-26T00:00:00Z", "delivered_at": "2026-12-26T01:00:00Z"}
        self.assertIsNone(latency.latency_report([pr], [pr, pr])["target_met"])


class PrMeta(unittest.TestCase):
    def test_sections_and_issue_required(self):
        body = "为什么 x\n改了什么 y\n怎么验证 z\n关联需求 #809\n风险与回滚 w"
        self.assertEqual(pr_meta_check.check(body), [])
        self.assertTrue(pr_meta_check.check("随便写写"))




class FlakyCategoryEnum(unittest.TestCase):  # #835 R4
    def test_case_and_synonym_bypass_rejected(self):
        self.assertTrue(flaky_gate.validate([entry(category="Security")], TODAY))
        self.assertTrue(flaky_gate.validate([entry(category=" SECURITY ")], TODAY))
        self.assertTrue(flaky_gate.validate([entry(category="authentication")], TODAY))
        self.assertTrue(flaky_gate.validate([entry(category="whatever")], TODAY))
        self.assertTrue(flaky_gate.validate([entry(category=None)], TODAY))

    def test_normalized_allowed_and_approved_security(self):
        self.assertEqual(flaky_gate.validate([entry(category=" UI ")], TODAY), [])
        self.assertEqual(flaky_gate.validate(
            [entry(category="Security", security_approved_by="security-gate")], TODAY), [])


class LatencyPartialOrder(unittest.TestCase):  # #835 R5，与 JS 同向量
    def test_review_before_checks_passed_is_legal(self):
        pr = {"ready_at": "2026-12-26T00:00:00Z",
              "first_required_check_started_at": "2026-12-26T00:00:01Z",
              "approved_at": "2026-12-26T00:00:02Z",
              "checks_passed_at": "2026-12-26T00:00:05Z",
              "merged_at": "2026-12-26T00:00:06Z",
              "delivered_at": "2026-12-26T00:00:07Z"}
        seg = latency.pr_latency(pr)
        self.assertTrue(seg["monotonic"])
        self.assertEqual(seg["violations"], [])
        self.assertEqual(seg["bottleneck"], "checks")

    def test_true_inversion_flagged(self):
        pr = {"ready_at": "2026-12-26T00:00:00Z",
              "approved_at": "2026-12-26T00:00:05Z",
              "merged_at": "2026-12-26T00:00:04Z",
              "delivered_at": "2026-12-26T00:00:07Z"}
        seg = latency.pr_latency(pr)
        self.assertFalse(seg["monotonic"])
        self.assertTrue(any("merged_at" in v for v in seg["violations"]))


class ChangedAreas(unittest.TestCase):  # #835 R3 表驱动
    # (path, expect_at_least_one_area) 纯文档显式豁免条件区域（secret-scan 无条件另测）
    TABLE = [
        ("rust/src/main.rs", True), ("web/frontend/src/app.ts", True),
        ("web/static/app/index.html", True), ("web/static/i18n/zh-CN.json", True),
        ("web/server.py", True), ("web/templates/x.html", True),
        ("web/static/other.css", True), ("run.sh", True), ("upgrade.sh", True),
        ("Dockerfile", True), (".dockerignore", True), ("docker/entrypoint.sh", True),
        ("docker-compose.yml", True), ("tools/x.py", True), ("scripts/x.py", True),
        ("plugins/p/plugin.json", True), ("agents/a.md", True), ("roles/r.md", True),
        ("skills/s/SKILL.md", True), ("mcp-servers/m/server.py", True),
        ("knowledge_base/k.md", True), ("config.example.yaml", True),
        ("requirements.txt", True), (".github/workflows/ci-fast.yml", True),
        ("flow-809/flow-engine.mjs", True), ("tests/test_x.py", True),
        ("docs/guide.md", False), ("README.md", False),
        ("LICENSE", False), ("NOTICE", False),
    ]

    def test_every_known_nondoc_path_maps_substantive_area(self):
        for path, expect in self.TABLE:
            result = changed_areas.detect([path])
            self.assertEqual(any(result.values()), expect, path)

    def test_web_backend_maps_container_and_security(self):
        for path in ("web/server.py", "web/templates/x.html"):
            result = changed_areas.detect([path])
            self.assertTrue(result["container"], path)
            self.assertTrue(result["security"], path)

    def test_unknown_and_empty_fail_closed_all_run(self):
        self.assertTrue(all(changed_areas.detect(["unknown/x.py"]).values()))
        self.assertTrue(all(changed_areas.detect([]).values()))
        self.assertTrue(all(changed_areas.detect(["docs/a.md", "newtop/x"]).values()))


class SecretScanUnconditional(unittest.TestCase):  # #836 S2 静态断言
    def test_secret_scan_job_unconditional_and_in_gate(self):
        yml = (Path(__file__).resolve().parents[1]
               / ".github" / "workflows" / "ci-fast.yml").read_text(encoding="utf-8")
        # secret-scan job 段内不得有 if:/needs: 条件触发
        start = yml.index("\n  secret-scan:")
        end = yml.index("\n  # L3 security", start)
        segment = yml[start:end]
        self.assertNotIn("if:", segment)
        self.assertNotIn("needs:", segment)
        self.assertIn("gitleaks", segment)
        # gate needs 含 secret-scan/f1-guard/container-config 且无条件 success 校验含之
        # （结构化断言，不绑相邻顺序：f1-guard 插入 needs 后旧相邻子串断言误红，#931 返工）
        needs_line = next(l for l in yml.splitlines() if l.strip().startswith("needs: ["))
        for job in ("secret-scan", "f1-guard", "container-config"):
            self.assertIn(job, needs_line)
        self.assertIn('"secret-scan=$R_SECRET"', yml)
        # changes 走唯一映射脚本，脚本缺失即红
        self.assertIn("python3 scripts/changed_areas.py", yml)
        self.assertIn("test -f scripts/changed_areas.py", yml)



class DocsDisguise(unittest.TestCase):  # #843 T2
    def test_code_disguised_as_docs_maps_security_and_flow(self):
        for path in ("README_evil.py", "LICENSE_evil.sh", "NOTICE_evil.py",
                     "docs/evil.py", "README-evil.sh", "LICENSE.sh",
                     "docs/guide.md.py", "LICENSE-MIT.py"):
            result = changed_areas.detect([path])
            self.assertTrue(result["security"], path)
            self.assertTrue(result["flow"], path)

    def test_real_docs_still_exempt_conditional_areas(self):
        for path in ("docs/guide.md", "docs/sub/x.txt", "README.md", "README",
                     "LICENSE", "LICENSE-MIT", "LICENSE-APACHE-2.0", "NOTICE",
                     "NOTICE.txt"):
            result = changed_areas.detect([path])
            self.assertFalse(any(result.values()), path)

    def test_mixed_docs_and_disguised_code(self):
        result = changed_areas.detect(["docs/guide.md", "docs/evil.py"])
        self.assertTrue(result["security"] and result["flow"])
        # 非文档非代码的未知 docs 文件保守全跑
        self.assertTrue(all(changed_areas.detect(["docs/image.png"]).values()))


class FlakyNit(unittest.TestCase):  # #843 Nit
    def test_renewals_bool_rejected(self):
        self.assertTrue(flaky_gate.validate([entry(renewals=True)], TODAY))

    def test_wrapped_trivial_command_rejected(self):
        for cmd in (["bash", "-c", "true"], ["sh", "-c", "exit 0"],
                    ["python3", "-c", "pass"]):
            self.assertTrue(flaky_gate.validate([entry(command=cmd)], TODAY), cmd)


if __name__ == "__main__":
    unittest.main()
