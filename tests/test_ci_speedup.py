import json, os, sys, unittest
ROOT = os.path.join(os.path.dirname(__file__), "..")
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from affected import decide, reverse_closure, deps_from_metadata
from rerun_failed import plan
from shadow_compare import compare, cache_metrics
from shadow_gate import evaluate as gate_evaluate
from shadow_collect import collect, ALL_SUITES
import re

CFG = json.load(open(os.path.join(ROOT, ".github/ci-speedup.config.json")))
DEPS = {"agent-core": [], "agent-provider": ["agent-core"],
        "agent-session": ["agent-core"], "agent-runtime": ["agent-session"],
        "csai-server": ["agent-runtime", "agent-provider"]}

class Affected(unittest.TestCase):
    def test_reverse_closure(self):
        self.assertEqual(reverse_closure(["agent-core"], DEPS),
                         ["agent-core", "agent-provider", "agent-runtime",
                          "agent-session", "csai-server"])
    def test_crate_change_narrows(self):
        d = decide(["rust/crates/agent-session/src/lib.rs"], CFG, DEPS)
        self.assertFalse(d["fullRun"])
        self.assertEqual(d["rustPackages"], ["agent-runtime", "agent-session", "csai-server"])
        self.assertEqual(set(d["rustShards"]), {"core", "runtime"})
    def test_no_metadata_conservative_all_crates(self):
        d = decide(["rust/crates/agent-core/src/lib.rs"], CFG, None)
        self.assertEqual(len(d["rustPackages"]), 9)
    def test_lockfile_full(self):
        self.assertTrue(decide(["rust/Cargo.lock"], CFG, DEPS)["fullRun"])
        self.assertTrue(decide(["web/frontend/package-lock.json"], CFG, DEPS)["fullRun"])
    def test_workflow_and_map_full(self):
        self.assertTrue(decide([".github/workflows/ci-fast.yml"], CFG, DEPS)["fullRun"])
        self.assertTrue(decide([".github/ci-speedup.config.json"], CFG, DEPS)["fullRun"])
    def test_unknown_and_empty_full(self):
        self.assertTrue(decide(["mystery/x.bin"], CFG, DEPS)["fullRun"])
        self.assertTrue(decide([], CFG, DEPS)["fullRun"])
    def test_push_main_and_tag_full(self):
        self.assertTrue(decide(["docs/a.md"], CFG, DEPS, "push", "refs/heads/main")["fullRun"])
        self.assertTrue(decide(["docs/a.md"], CFG, DEPS, "push", "refs/tags/v1")["fullRun"])
    def test_docs_exempt_no_conditional(self):
        d = decide(["docs/guide.md", "README.md"], CFG, DEPS)
        self.assertFalse(d["fullRun"]); self.assertEqual(d["areas"], [])
        self.assertEqual(d["rustPackages"], [])
    def test_disguised_code_not_exempt(self):
        d = decide(["docs/evil.py"], CFG, DEPS)
        self.assertIn("security", d["areas"]); self.assertIn("flow", d["areas"])
    def test_frontend_only_skips_rust(self):
        d = decide(["web/frontend/src/App.tsx"], CFG, DEPS)
        self.assertNotIn("rust", d["areas"]); self.assertEqual(d["rustPackages"], [])
        self.assertTrue(d["frontendGlobs"])
    def test_metadata_parse(self):
        meta = {"workspace_members": ["a", "b"], "packages": [
            {"id": "a", "name": "agent-core", "dependencies": []},
            {"id": "b", "name": "agent-session", "dependencies": [{"name": "agent-core"}, {"name": "serde"}]}]}
        self.assertEqual(deps_from_metadata(meta),
                         {"agent-core": [], "agent-session": ["agent-core"]})

class Rerun(unittest.TestCase):
    JOBS = [{"name": "rust", "conclusion": "success"},
            {"name": "ui", "conclusion": "failure"},
            {"name": "docker", "conclusion": "cancelled"},
            {"name": "meta", "conclusion": "skipped"}]
    def test_only_failed_considered(self):
        p = plan(self.JOBS, 42)
        self.assertEqual(p["failedJobs"], ["ui", "docker"])
        self.assertIn("rust", p["skippedOrSuccessExcluded"])
    def test_test_failure_not_auto_rerun_alone(self):
        p = plan([{"name": "ui", "conclusion": "failure"}], 42)
        self.assertFalse(p["rerunEligible"]); self.assertIsNone(p["command"])
    def test_infra_rerun_command(self):
        p = plan([{"name": "docker", "conclusion": "timed_out"}], 42, attempt_verified=True)
        self.assertTrue(p["rerunEligible"])
        self.assertEqual(p["command"], "gh run rerun 42 --failed")
    def test_attempt_cap(self):
        p = plan([{"name": "docker", "conclusion": "timed_out"}], 42, attempt=2, attempt_verified=True)
        self.assertFalse(p["rerunEligible"])
    def test_mixed_failure_never_reruns_test_failure(self):  # #882 B3 探针
        p = plan([{"name": "ui tests", "conclusion": "failure"},
                  {"name": "docker", "conclusion": "cancelled"}], 42, attempt_verified=True)
        self.assertFalse(p["rerunEligible"]); self.assertIsNone(p["command"])
        p = plan([{"name": "ui tests", "conclusion": "failure"},
                  {"name": "docker", "conclusion": "timed_out"}], 42, attempt_verified=True)
        self.assertFalse(p["rerunEligible"])
    def test_runner_named_test_failure_not_infra(self):
        p = plan([{"name": "runner integration tests", "conclusion": "failure",
                   "runner_name": "r1", "steps": [{"name": "test"}]}], 42, attempt_verified=True)
        self.assertFalse(p["rerunEligible"]); self.assertEqual(p["testFailed"], ["runner integration tests"])
    def test_cancelled_and_unverified_attempt_refused(self):
        self.assertFalse(plan([{"name": "docker", "conclusion": "cancelled"}], 42,
                              attempt_verified=True)["rerunEligible"])
        self.assertFalse(plan([{"name": "docker", "conclusion": "timed_out"}], 42)["rerunEligible"])

class ShadowCache(unittest.TestCase):
    # #881 B4: four-set contract, waste/divergence/leak semantics, per-kind cache
    def test_all_pass_waste_zero_leak_unmeasured(self):
        r = compare(["a","b","c"], [], ["a","b","c"], [])
        self.assertEqual(r["wasteCount"], 0); self.assertTrue(r["pass"])
        self.assertIsNone(r["leakRate"]); self.assertEqual(r["leakStatus"], "unmeasured_no_full_failure")
    def test_missed_detected_leak_rate(self):
        r = compare(["a","b"], ["b"], ["a"], [])
        self.assertEqual(r["missed"], ["b"]); self.assertEqual(r["leakRate"], 1.0)
        self.assertFalse(r["pass"]); self.assertEqual(r["selectionRate"], 0.5)
    def test_divergence_reported_not_pass(self):
        r = compare(["a","b"], ["b"], ["a","b"], [])
        self.assertEqual(r["divergence"], ["b"]); self.assertFalse(r["pass"])
        r2 = compare(["a","b"], [], ["a","b"], ["b"])
        self.assertEqual(r2["divergence"], ["b"]); self.assertFalse(r2["pass"])
    def test_invalid_inputs_fail_closed(self):
        self.assertFalse(compare([], [], [], [])["pass"])
        self.assertFalse(compare(["a"], ["x"], ["a"], [])["pass"])
        self.assertFalse(compare(["a"], [], ["a"], ["x"])["pass"])
    def test_waste_is_extra_beyond_full(self):
        r = compare(["a"], [], ["a","z"], [])
        self.assertEqual(r["waste"], ["z"])
    def test_cache_per_kind_no_merge_cold_excluded(self):
        r = cache_metrics([
            {"kind":"npm","result":"exact","seconds":10},{"kind":"npm","result":"miss","seconds":90},
            {"kind":"rust-test","result":"partial"},{"kind":"rust-test","result":"cold-no-restore"},
            {"hit": True, "seconds": 1}])
        self.assertIsNone(r["mergedHitRate"])
        self.assertEqual(r["byKind"]["npm"]["hitRateExact"], 0.5)
        self.assertEqual(r["byKind"]["npm"]["totalSeconds"], 100)
        self.assertEqual(r["byKind"]["rust-test"]["hitRateExact"], 0.0)  # partial != hit
        self.assertEqual(r["byKind"]["rust-test"]["warmMissRate"], 0.5)  # cold excluded from hit denom
        self.assertEqual(r["invalidCount"], 1)  # legacy {hit} unmeasurable

class RedLines(unittest.TestCase):
    def test_config_auto_advance_off_provisional(self):
        self.assertFalse(CFG["decisionAutoAdvance"])
        for t in ("A", "B"):
            self.assertTrue(CFG["decisionTiers"][t]["provisional"])
        self.assertEqual(CFG["decisionTiers"]["A"]["minutes"], 15)
        self.assertEqual(CFG["decisionTiers"]["B"]["minutes"], 60)
    def test_workflows_no_publish(self):
        for name in ("ci-incremental-shadow.yml", "ci-cache-warm.yml"):
            y = open(os.path.join(ROOT, ".github/workflows", name)).read()
            self.assertIn("permissions: {}", y)
            self.assertNotIn("packages: write", y)
            self.assertNotIn("push: true", y)
            self.assertEqual(y.count("actions/checkout"), y.count("persist-credentials: false"))
    def test_shadow_full_only_continue_on_error(self):
        y = open(os.path.join(ROOT, ".github/workflows/ci-incremental-shadow.yml")).read()
        self.assertEqual(y.count("continue-on-error: true"), 1)
    def test_warm_main_only(self):
        y = open(os.path.join(ROOT, ".github/workflows/ci-cache-warm.yml")).read()
        self.assertIn("github.ref == 'refs/heads/main'", y)
        self.assertIn("push: false", y)

if __name__ == "__main__":
    unittest.main()


class GateAndCollect(unittest.TestCase):
    WS = ["agent-core","agent-provider","agent-session","agent-runtime","agent-host",
          "csai-server","agent-tools","agent-builtin-tools","agent-tool-recipes"]
    def plan_for(self, files):
        return decide(files, CFG, DEPS, workspace_crates=self.WS)
    def results(self, plan, overrides=None):
        r = {j: "success" for j in plan["unconditionalJobs"] + plan["expectedJobs"]}
        r.update({j: "skipped" for j in plan["allConditionalJobs"] if j not in plan["expectedJobs"]})
        r["changes"] = "success"; r.update(overrides or {}); return r
    def test_backend_change_not_zero_check_green(self):  # #882 B1 探针
        for f in ("web/server.py", "plugins/x.py", "scripts/tool.py"):
            plan = self.plan_for([f])
            self.assertTrue(plan["expectedJobs"], f)
            bad = {j: "skipped" for j in plan["allConditionalJobs"]}
            bad.update({j: "success" for j in plan["unconditionalJobs"]}); bad["changes"]="success"
            self.assertFalse(gate_evaluate(plan, bad)["pass"], f)
            self.assertTrue(gate_evaluate(plan, self.results(plan))["pass"], f)
    def test_docs_only_needs_unconditional(self):
        plan = self.plan_for(["docs/guide.md"])
        self.assertEqual(plan["expectedJobs"], [])
        self.assertTrue(gate_evaluate(plan, self.results(plan))["pass"])
        self.assertFalse(gate_evaluate(plan, self.results(plan, {"secret-scan": "skipped"}))["pass"])
    def test_shrunk_config_cannot_shrink_full_set(self):  # #883 B3 探针
        cfg = json.loads(json.dumps(CFG)); cfg["rustShards"] = {"core": ["agent-core"]}
        d = decide([".github/ci-speedup.config.json"], cfg, DEPS, workspace_crates=self.WS)
        self.assertTrue(d["fullRun"]); self.assertEqual(sorted(d["rustPackages"]), sorted(self.WS))
        self.assertFalse(d["valid"])
    def test_crate_name_injection_invalid(self):
        cfg = json.loads(json.dumps(CFG))
        cfg["rustShards"]["core"] = ["agent-core --features evil"]
        d = decide(["rust/crates/agent-core/src/lib.rs"], cfg, DEPS, workspace_crates=self.WS)
        self.assertFalse(d["valid"])
    def test_missing_metadata_invalid_for_rust(self):
        self.assertFalse(decide(["rust/crates/agent-core/src/lib.rs"], CFG, DEPS)["valid"])
    def test_collect_missed_and_divergence(self):
        plan = self.plan_for(["web/frontend/src/App.tsx"])
        inc = self.results(plan)
        out = collect(plan, inc, {"ran": ALL_SUITES, "failed": ["rust:test"]})
        self.assertEqual(out["missed"], ["rust:test"]); self.assertFalse(out["pass"])
        out = collect(plan, inc, {"ran": ALL_SUITES, "failed": []})
        self.assertTrue(out["pass"]); self.assertIsNone(out["leakRate"])
    def test_workflows_all_actions_pinned_and_codeowners(self):
        for name in ("ci-incremental-shadow.yml", "ci-cache-warm.yml"):
            y = open(os.path.join(ROOT, ".github/workflows", name)).read()
            for line in y.splitlines():
                if "uses:" in line:
                    self.assertRegex(line, r"@[0-9a-f]{40}\b", line)
            self.assertNotIn("@stable", y); self.assertNotIn("@v", y.replace("@v2 #", "").replace("@v3 #","").replace("@v4 #","").replace("@v5 #","").replace("@v6 #",""))
        self.assertTrue(os.path.exists(os.path.join(ROOT, ".github/CODEOWNERS")))
        self.assertTrue(os.path.exists(os.path.join(ROOT, ".github/dependabot.yml")))
        y = open(os.path.join(ROOT, ".github/workflows/ci-incremental-shadow.yml")).read()
        for needle in ("cargo metadata", "--metadata", "shadow_collect.py", "shadow_gate.py",
                       "frontendGlobs", "pythonGlobs", "cargo clippy", "secret-scan"):
            self.assertIn(needle, y)


class Rework918(unittest.TestCase):
    WS = GateAndCollect.WS
    def plan_for(self, files, **kw):
        return decide(files, CFG, DEPS, workspace_crates=self.WS, **kw)
    def results(self, plan, overrides=None):
        r = {j: "success" for j in plan["unconditionalJobs"] + plan["expectedJobs"]}
        r.update({j: "skipped" for j in plan["allConditionalJobs"] if j not in plan["expectedJobs"]})
        r["changes"] = "success"; r.update(overrides or {}); return r
    def test_gate_derives_from_areas_not_self_report(self):  # #885 B2 探针
        plan = {"valid": True, "areas": ["rust"], "expectedJobs": [],
                "unconditionalJobs": ["secret-scan", "meta", "flaky-registry"],
                "allConditionalJobs": ["rust-incremental", "rust-clippy", "frontend-incremental",
                                       "npm-audit", "audit-api", "container-config", "docker-slim",
                                       "proxy-pool", "plugin-auth", "security-scan",
                                       "python-incremental", "flow-engine"]}
        res = {j: "skipped" for j in plan["allConditionalJobs"]}
        res.update({"secret-scan": "success", "meta": "success",
                    "flaky-registry": "success", "changes": "success"})
        self.assertFalse(gate_evaluate(plan, res)["pass"])
    def test_gate_unknown_area_red(self):
        plan = self.plan_for(["docs/guide.md"]); plan["areas"] = ["mystery"]
        self.assertFalse(gate_evaluate(plan, self.results(plan))["pass"])
    def test_base_unavailable_full_and_not_graduation_sample(self):  # #885 B1
        d = self.plan_for([], base_available=False)
        self.assertTrue(d["fullRun"]); self.assertFalse(d["baseAvailable"])
        self.assertFalse(d["countsTowardShadowGraduation"])
        d2 = self.plan_for(["web/frontend/src/App.tsx"])
        self.assertTrue(d2["countsTowardShadowGraduation"])
        out = collect(d, self.results(d), {"ran": ALL_SUITES, "failed": []})
        self.assertFalse(out["countsTowardShadowGraduation"])
    def test_frontend_flow_areas_include_existing_checks(self):  # #885 B3
        fe = self.plan_for(["web/frontend/src/App.tsx"])
        self.assertTrue({"npm-audit", "audit-api"} <= set(fe["expectedJobs"]))
        fl = self.plan_for(["flow-809/flow-engine.mjs"])
        self.assertIn("flow-engine", fl["expectedJobs"])
        self.assertTrue(gate_evaluate(fe, self.results(fe))["pass"])
    def test_workflow_fetch_depth_and_shadow_alignment(self):  # #885 B1/B3 静态锁
        y = open(os.path.join(ROOT, ".github/workflows/ci-incremental-shadow.yml")).read()
        self.assertGreaterEqual(y.count("fetch-depth: 0"), 4)  # changes/secret/security/shadow-full
        for needle in ("--base-available", "不计入影子毕业样本", "s_security_trivy",
                       "s_security_rust", "s_proxy_027", "httpx[http2,socks]==0.27.0",
                       "s_npm_audit", "s_audit_api", "s_flow_engine",
                       "npm audit --audit-level=moderate", "audit:api",
                       "flow-809/flow-engine.test.mjs", "cache-telemetry kind=npm",
                       "cache-telemetry kind=rust-test"):
            self.assertIn(needle, y)
    def test_package_manifest_complete(self):  # #885 B4(仅本机整包布局下跑,入仓后跳过)
        ws = os.path.abspath(os.path.join(ROOT, ".."))
        manifest_path = os.path.join(ROOT, "package-manifest.json")
        if not (os.path.isdir(os.path.join(ws, "ci-parallel-816")) and os.path.exists(manifest_path)):
            self.skipTest("非整包 workspace 布局")
        from check_package_manifest import check
        manifest = json.load(open(manifest_path))
        out = check(manifest, workspace=ws)
        self.assertTrue(out["pass"], out["errors"])
        # 漏带文件必红:删一条 entry 应被检出
        broken = json.loads(json.dumps(manifest)); broken["entries"] = broken["entries"][1:]
        self.assertFalse(check(broken, workspace=ws)["pass"])

class CiFailure2376(unittest.TestCase):
    # 影子 PR #3 第4次复检:frontend:ui 全量红/增量绿分歧。根因是 shadow-full
    # 漏装 Playwright 浏览器(增量/ci-fast 都有缓存+install),test:ui 用自带
    # Chromium,干净 runner 上必报 Executable doesn't exist,是环境缺失非 flaky。
    def test_shadow_full_installs_playwright_before_ui(self):
        y = open(os.path.join(ROOT, ".github/workflows/ci-incremental-shadow.yml")).read()
        shadow = y[y.index("\n  shadow-full:"):]
        self.assertIn("shadow-playwright-cache", shadow)
        self.assertIn("playwright install --with-deps chromium", shadow)
        self.assertIn("playwright install-deps chromium", shadow)
        # 安装必须在 npm ci 之后、test:ui 之前,且在 s_frontend 步骤内计入 outcome
        self.assertLess(shadow.index("npm ci --prefix web/frontend"),
                        shadow.index("playwright install --with-deps chromium"))
        self.assertLess(shadow.index("playwright install --with-deps chromium"),
                        shadow.index("npm run --prefix web/frontend test:ui"))
        # 与增量 job 同缓存键,两边共享同一浏览器缓存
        self.assertEqual(y.count("key: pw-${{ runner.os }}-"
                                 "${{ hashFiles('web/frontend/package-lock.json') }}"), 2)

class CiFailure2270(unittest.TestCase):
    # 影子 PR #3 首跑实证:上游 main workspace 成员名是 csai-server,非 panghusec-server
    REAL_WS = ["agent-core","agent-provider","agent-session","agent-runtime","agent-host",
               "csai-server","agent-tools","agent-builtin-tools","agent-tool-recipes"]
    def test_config_shards_match_real_workspace(self):  # 失败项 1/5/6 根因
        shard_crates = sorted({c for cs in CFG["rustShards"].values() for c in cs})
        self.assertEqual(shard_crates, sorted(self.REAL_WS))
        self.assertIn("csai-server", CFG["rustShards"]["runtime"])
        d = decide([".github/ci-speedup.config.json"], CFG, DEPS, workspace_crates=self.REAL_WS)
        self.assertTrue(d["valid"], d["errors"])  # changes 不再 exit 2
        self.assertEqual(sorted(d["rustPackages"]), sorted(self.REAL_WS))
    @staticmethod
    def _cargo_p_tokens(text):
        # 只提取 cargo 包名执行位:matrix `packages:` 值 + 非注释行 cargo 命令的
        # -p/--package token。注释行/行尾注释先剥离——注释里解释性提及旧名
        # (panghusec-server 只是 [[bin]] 二进制名)是防复发说明,不算残留;
        # python unittest 的 -p 'test_*.py' 不是 cargo 包名,不计。
        tokens = []
        for line in text.splitlines():
            stripped = line.strip()
            if not stripped or stripped.startswith("#"):
                continue
            if stripped.startswith("packages:"):
                m = re.match(r"packages:\s*'([^']*)'", stripped) or \
                    re.match(r'packages:\s*"([^"]*)"', stripped)
                value = m.group(1) if m else re.split(r"\s#", stripped, maxsplit=1)[0]
                tokens += re.findall(r"(?:-p|--package)[=\s]+([A-Za-z0-9_-]+)", value)
                continue
            code = re.split(r"\s#", line, maxsplit=1)[0]  # 剥行尾注释
            if "cargo" in code:
                tokens += re.findall(r"(?:-p|--package)[=\s]+([A-Za-z0-9_-]+)",
                                     code.split("cargo", 1)[1])
        return tokens

    @staticmethod
    def _coverage_sharded_set(text):
        # ci-fast 覆盖断言清单 `sharded = {...}`(执行位集合,非注释文字)
        m = re.search(r"sharded\s*=\s*\{([^}]*)\}", text, re.S)
        if not m:
            return None
        return set(re.findall(r"[\"']([A-Za-z0-9_-]+)[\"']", m.group(1)))

    def test_no_stale_crate_name_in_shipped_files(self):
        # f1 结构化断言执行位,禁止全文子串:config _notes / workflow 注释中
        # 解释性提及 panghusec-server 允许保留,只锁真正会执行的包名位置。
        stale, real = "panghusec-server", set(self.REAL_WS)
        with open(os.path.join(ROOT, ".github/ci-speedup.config.json")) as fh:
            cfg = json.load(fh)  # 解析 JSON,只看 rustShards 分片值,不看 _notes
        shards = cfg["rustShards"]
        self.assertIsInstance(shards, dict)
        all_crates = []
        for shard, crates in shards.items():
            self.assertIsInstance(crates, list, shard)
            self.assertNotIn(stale, crates, shard)
            all_crates += crates
        self.assertEqual(set(all_crates), real)       # 并集 = 真实 9 crate
        self.assertEqual(len(all_crates), len(real))  # 无重复分片掩盖缺失
        self.assertIn("csai-server", shards["runtime"])
        ws = os.path.abspath(os.path.join(ROOT, ".."))
        # 整包布局(816 兄弟目录)与入仓布局(ROOT/.github)都锁 ci-fast 执行位
        for ci_fast in (os.path.join(ws, "ci-parallel-816/.github/workflows/ci-fast.yml"),
                        os.path.join(ROOT, ".github/workflows/ci-fast.yml")):
            if os.path.exists(ci_fast):
                with open(ci_fast) as fh:
                    y = fh.read()
                p_tokens = self._cargo_p_tokens(y)
                self.assertNotIn(stale, p_tokens, ci_fast)
                self.assertIn("csai-server", p_tokens, ci_fast)
                self.assertEqual(set(p_tokens), real, ci_fast)
                sharded = self._coverage_sharded_set(y)
                self.assertIsNotNone(sharded, ci_fast)  # 覆盖断言清单不得消失
                self.assertNotIn(stale, sharded, ci_fast)
                self.assertIn("csai-server", sharded, ci_fast)
                self.assertEqual(sharded, real, ci_fast)
        # shadow/cache-warm 如有硬编码 cargo -p 位同样锁(现为动态 plan/--workspace)
        for name in ("ci-incremental-shadow.yml", "ci-cache-warm.yml"):
            with open(os.path.join(ROOT, ".github/workflows", name)) as fh:
                tokens = self._cargo_p_tokens(fh.read())
            self.assertNotIn(stale, tokens, name)
            self.assertLessEqual(set(tokens), real, name)
    def test_invalid_plan_errors_visible_on_stderr(self):  # 失败项 1:exit2 日志无错误行
        import subprocess, tempfile
        meta = {"workspace_members": ["x"], "packages": [
            {"id": "x", "name": "csai-server", "dependencies": [],
             "manifest_path": "/r/rust/crates/csai-server/Cargo.toml"}]}
        with tempfile.TemporaryDirectory() as td:
            mp = os.path.join(td, "meta.json"); json.dump(meta, open(mp, "w"))
            r = subprocess.run([sys.executable, os.path.join(ROOT, "scripts/affected.py"),
                                "--config", os.path.join(ROOT, ".github/ci-speedup.config.json"),
                                "--metadata", mp], input="rust/Cargo.lock\n",
                               capture_output=True, text=True)
        self.assertEqual(r.returncode, 2)
        self.assertIn("分片并集 != workspace 全集", r.stderr)
        self.assertTrue(json.loads(r.stdout)["errors"])  # stdout 仍是纯 JSON 供 workflow 捕获


class CiFailure2380(unittest.TestCase):
    # 第4次复检 shadow 分歧根因:全量侧环境与增量侧不对齐(非漏跑)。
    # frontend Playwright 由 #2376 补齐;本类锁 proxy/audit 两处对齐防回退。
    def _shadow(self):
        with open(os.path.join(ROOT, ".github/workflows/ci-incremental-shadow.yml")) as fh:
            return fh.read()
    def test_shadow_proxy_mirrors_incremental_python(self):
        y = self._shadow()
        full = y.split("  shadow-full:", 1)[1].split("  shadow-compare:", 1)[0]
        # 与增量 proxy-pool 同 setup-python 3.11,每版独立 venv,不再系统 python 顺序装
        self.assertIn("python-version: '3.11'", full)
        self.assertIn('venv "$RUNNER_TEMP/proxy-027"', full)
        self.assertIn('venv "$RUNNER_TEMP/proxy-028"', full)
        self.assertNotIn("python3 -m pip install 'httpx", full)
    def test_audit_toolchain_pinned_everywhere(self):
        y = self._shadow()
        # security-scan + shadow-full 两处 audit-check 前均钉 audit 专用 1.95.0
        self.assertEqual(y.count("toolchain: '1.95.0'"), 2)
        self.assertEqual(y.count("rustsec/audit-check@"), 2)
        # 项目工具链仍 1.90.0,未被 audit 工具链替换
        self.assertGreaterEqual(y.count("toolchain: '1.90.0'"), 3)
        ws = os.path.abspath(os.path.join(ROOT, ".."))
        for ci_fast in (os.path.join(ws, "ci-parallel-816/.github/workflows/ci-fast.yml"),
                        os.path.join(ROOT, ".github/workflows/ci-fast.yml")):
            if os.path.exists(ci_fast):
                with open(ci_fast) as fh:
                    f = fh.read()
                self.assertEqual(f.count("toolchain: '1.95.0'"), 1, ci_fast)
                self.assertLess(f.index("toolchain: '1.95.0'"),
                                f.index("rustsec/audit-check@"), ci_fast)
    def test_shadow_frontend_playwright_installed(self):  # #2376 对齐一并锁
        y = self._shadow()
        full = y.split("  shadow-full:", 1)[1].split("  shadow-compare:", 1)[0]
        self.assertIn("shadow-playwright-cache", full)
        self.assertIn("playwright install --with-deps chromium", full)

class CiFailure2379Data(unittest.TestCase):
    # 影子 PR #3 第4次复检数据面:shadow-compare divergence=
    # [frontend:ui, proxy:pool],fullFailed 含 security:scan(全量侧
    # cargo-audit 安装失败)。三者均为增量/全量环境不对齐的结构性分歧,
    # 不是同环境翻转的 flaky 证据;环境对齐由前端/#2380 并行线落地。
    # 数据线修保真:子步原始结论随工件保留、聚合单源重算交叉核对、
    # incomparable 与 cleanSample 口径,防下轮再把结构性分歧误读为漏跑/flaky。
    def _plan(self, **kw):
        plan = {"expectedJobs": [], "unconditionalJobs": ["secret-scan"],
                "baseAvailable": True, "countsTowardShadowGraduation": True,
                "fullRun": False}
        plan.update(kw); return plan
    def test_aggregate_preserves_sub_outcomes(self):
        from shadow_collect import aggregate_sub_outcomes
        out = aggregate_sub_outcomes({
            "proxy:pool@0.27.0": "failure", "proxy:pool@0.28.1": "failure",
            "security:trivy": "success", "security:pip-audit": "success",
            "security:rust-audit": "failure", "frontend:ui": "failure"})
        self.assertEqual(out["failed"], ["frontend:ui", "proxy:pool", "security:scan"])
        self.assertEqual(out["subOutcomes"]["security:rust-audit"], "failure")
        self.assertEqual(out["incomparable"], [])
    def test_aggregate_incomparable_not_washed(self):
        from shadow_collect import aggregate_sub_outcomes
        out = aggregate_sub_outcomes({
            "security:trivy": "success", "security:pip-audit": "skipped",
            "security:rust-audit": "success",
            "proxy:pool@0.27.0": "success", "proxy:pool@0.28.1": "success"})
        self.assertNotIn("security:scan", out["ran"])
        self.assertEqual(out["incomparable"], ["security:scan"])
        self.assertIn("proxy:pool", out["ran"])
    def test_collect_recompute_mismatch_invalid(self):
        full = {"ran": ["frontend:ui"], "failed": [],
                "subOutcomes": {"frontend:ui": "failure"}}
        out = collect(self._plan(), {"secret-scan": "success"}, full)
        self.assertFalse(out["valid"]); self.assertFalse(out["pass"])
        self.assertEqual(out["fullFailed"], ["frontend:ui"])  # 以重算为准
    def test_collect_clean_sample_requires_non_full_run(self):
        full = {"ran": ["secret:scan"], "failed": [],
                "subOutcomes": {"secret:scan": "success"}}
        out = collect(self._plan(), {"secret-scan": "success"}, full)
        self.assertTrue(out["pass"]); self.assertTrue(out["cleanSample"])
        out2 = collect(self._plan(fullRun=True), {"secret-scan": "success"}, full)
        self.assertTrue(out2["pass"]); self.assertFalse(out2["cleanSample"])
    def test_workflow_aggregation_single_source(self):
        y = open(os.path.join(ROOT, ".github/workflows/ci-incremental-shadow.yml")).read()
        self.assertIn("from shadow_collect import aggregate_sub_outcomes", y)
        self.assertIn("incomparable=", y)

class CiFailure2378Security(unittest.TestCase):
    # #2378: cargo-audit 例外只许两条限期条目,多加一条即红(防抑制扩散)。
    def _audit_toml(self):
        for cand in [os.path.join(ROOT, "rust/.cargo/audit.toml"),
                     os.path.join(ROOT, "..", "ci-security-2378/rust/.cargo/audit.toml")]:
            if os.path.exists(cand):
                return open(cand).read()
        self.fail("audit.toml 不存在(例外文件丢失)")
    def test_audit_exceptions_exactly_two_timeboxed(self):
        import re
        t = self._audit_toml()
        ids = re.findall(r'"(RUSTSEC-\d+-\d+)"', t.split("[advisories]",1)[1])
        self.assertEqual(sorted(ids),
                         ["RUSTSEC-2026-0459", "RUSTSEC-2026-0620"])
        self.assertIn("review-by 2027-01-31", t)
    def test_audit_toml_codeowners_covered(self):
        co = open(os.path.join(ROOT, ".github/CODEOWNERS")).read()
        self.assertIn("/rust/.cargo/", co)
