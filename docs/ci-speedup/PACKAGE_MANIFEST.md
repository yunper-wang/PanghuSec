# 整包清单（#885 B4 定版，#918）

整包 = 816+826+874+875+876+flow-809+ci-security-2269+ci-security-2378（#2269 显式安全批次：zip 2.6.1→9.10.1 CVE 修复，见 docs/ci-speedup/SECURITY-zip-cve-2269.md）。机器可读版 `package-manifest.json`，
完整性校验 `scripts/check_package_manifest.py --manifest package-manifest.json --workspace ~/workspace`（fail-closed）。
推送阶段按 shipped 条目**一次批量提交**开 PR 影子，不逐文件操作；不合 main/不发版/不推镜像，合入另请长官拍板。

## 布局与冲突裁决
- flow875 的 `../flow-speedup-826/speedup.mjs` 靠 `tools/flow-speedup-875/` 与 `tools/flow-speedup-826/` 兄弟布局保持，零代码改动。
- CODEOWNERS：874 合并版胜出（816 的 ci_metrics/latency/flow-809 覆盖已并入，不回退）。
- dependabot.yml：874 版胜出（github-actions 周更 + #2269 新增 cargo /rust 周更防依赖漏洞复发）。changed_areas.py 两包逐字相同，874 版胜出（校验器核哈希）。
- ci-fast/docker-publish 整包版已锁全长 SHA + 钉 Rust 1.90.0；docker-publish 的 publish 仍仅 tag/dispatch + environment 审批，影子 PR 只构建不推送。
- 各包 README 入 `docs/ci-speedup/`，不覆盖仓库根 README；清单自身入 `docs/ci-speedup/` 留审计。
- workflow 引用的仓库既有文件（不随包带）：`scripts/test-plugin-auth.sh`、`scripts/test_http_proxy_pool.py`。

## 条目（source → target）

| source | target | ship |
|---|---|---|
| `ci-parallel-816/.github/CODEOWNERS` | `.github/CODEOWNERS` | ❌ 被 ci-speedup-874/.github/CODEOWNERS 取代 |
| `ci-parallel-816/.github/dependabot.yml` | `.github/dependabot.yml` | ❌ 被 ci-speedup-874/.github/dependabot.yml 取代 |
| `ci-parallel-816/.github/flaky-quarantine.json` | `.github/flaky-quarantine.json` | ✅ |
| `ci-parallel-816/.github/workflows/ci-fast.yml` | `.github/workflows/ci-fast.yml` | ✅ |
| `ci-parallel-816/.github/workflows/docker-publish.yml` | `.github/workflows/docker-publish.yml` | ✅ |
| `ci-parallel-816/README.md` | `docs/ci-speedup/ci-parallel-816-README.md` | ✅ |
| `ci-parallel-816/scripts/changed_areas.py` | `scripts/changed_areas.py` | ❌ 被 ci-speedup-874/scripts/changed_areas.py 取代 |
| `ci-parallel-816/scripts/ci_metrics.py` | `scripts/ci_metrics.py` | ✅ |
| `ci-parallel-816/scripts/flaky_gate.py` | `scripts/flaky_gate.py` | ✅ |
| `ci-parallel-816/scripts/latency.py` | `scripts/latency.py` | ✅ |
| `ci-parallel-816/scripts/pr_meta_check.py` | `scripts/pr_meta_check.py` | ✅ |
| `ci-parallel-816/tests/test_ci_parallel.py` | `tests/test_ci_parallel.py` | ✅ |
| `ci-speedup-874/.github/CODEOWNERS` | `.github/CODEOWNERS` | ✅ |
| `ci-speedup-874/.github/ci-speedup.config.json` | `.github/ci-speedup.config.json` | ✅ |
| `ci-speedup-874/.github/dependabot.yml` | `.github/dependabot.yml` | ✅ |
| `ci-speedup-874/.github/workflows/ci-cache-warm.yml` | `.github/workflows/ci-cache-warm.yml` | ✅ |
| `ci-speedup-874/.github/workflows/ci-incremental-shadow.yml` | `.github/workflows/ci-incremental-shadow.yml` | ✅ |
| `ci-speedup-874/PACKAGE_MANIFEST.md` | `docs/ci-speedup/PACKAGE_MANIFEST.md` | ✅ |
| `ci-speedup-874/README.md` | `docs/ci-speedup/ci-speedup-874-README.md` | ✅ |
| `ci-speedup-874/package-manifest.json` | `docs/ci-speedup/package-manifest.json` | ✅ |
| `ci-speedup-874/scripts/affected.py` | `scripts/affected.py` | ✅ |
| `ci-speedup-874/scripts/changed_areas.py` | `scripts/changed_areas.py` | ✅ |
| `ci-speedup-874/scripts/check_package_manifest.py` | `scripts/check_package_manifest.py` | ✅ |
| `ci-speedup-874/scripts/rerun_failed.py` | `scripts/rerun_failed.py` | ✅ |
| `ci-speedup-874/scripts/shadow_collect.py` | `scripts/shadow_collect.py` | ✅ |
| `ci-speedup-874/scripts/shadow_compare.py` | `scripts/shadow_compare.py` | ✅ |
| `ci-speedup-874/scripts/shadow_gate.py` | `scripts/shadow_gate.py` | ✅ |
| `ci-speedup-874/tests/test_ci_speedup.py` | `tests/test_ci_speedup.py` | ✅ |
| `flow-809/README.md` | `flow-809/README.md` | ✅ |
| `flow-809/flow-config.json` | `flow-809/flow-config.json` | ✅ |
| `flow-809/flow-engine.mjs` | `flow-809/flow-engine.mjs` | ✅ |
| `flow-809/flow-engine.test.mjs` | `flow-809/flow-engine.test.mjs` | ✅ |
| `flow-speedup-826/README.md` | `docs/ci-speedup/flow-speedup-826-README.md` | ✅ |
| `flow-speedup-826/speedup.d.ts` | `tools/flow-speedup-826/speedup.d.ts` | ✅ |
| `flow-speedup-826/speedup.mjs` | `tools/flow-speedup-826/speedup.mjs` | ✅ |
| `flow-speedup-826/speedup.test.mjs` | `tools/flow-speedup-826/speedup.test.mjs` | ✅ |
| `flow-speedup-875/README.md` | `docs/ci-speedup/flow-speedup-875-README.md` | ✅ |
| `flow-speedup-875/flow875.d.ts` | `tools/flow-speedup-875/flow875.d.ts` | ✅ |
| `flow-speedup-875/flow875.mjs` | `tools/flow-speedup-875/flow875.mjs` | ✅ |
| `flow-speedup-875/flow875.test.mjs` | `tools/flow-speedup-875/flow875.test.mjs` | ✅ |
| `flow-speedup-875/verify.mjs` | `tools/flow-speedup-875/verify.mjs` | ✅ |
| `flow-speedup-876/METRICS_CONTRACT_v1.2.md` | `tools/flow-speedup-876/METRICS_CONTRACT_v1.2.md` | ✅ |
| `flow-speedup-876/shadow_collection.csv` | `tools/flow-speedup-876/shadow_collection.csv` | ✅ |
| `flow-speedup-876/tests/test_validate_collection.py` | `tools/flow-speedup-876/tests/test_validate_collection.py` | ✅ |
| `flow-speedup-876/validate_collection.py` | `tools/flow-speedup-876/validate_collection.py` | ✅ |
| `ci-security-2269/rust/Cargo.lock` | `rust/Cargo.lock` | ✅ |
| `ci-security-2269/rust/crates/csai-server/Cargo.toml` | `rust/crates/csai-server/Cargo.toml` | ✅ |
| `ci-security-2269/rust/crates/csai-server/src/plugin.rs` | `rust/crates/csai-server/src/plugin.rs` | ✅ |
| `ci-security-2269/rust/crates/csai-server/src/workflow_packages.rs` | `rust/crates/csai-server/src/workflow_packages.rs` | ✅ |
| `ci-security-2269/docs/ci-speedup/SECURITY-zip-cve-2269.md` | `docs/ci-speedup/SECURITY-zip-cve-2269.md` | ✅ |
| `ci-backend-2377/rust/crates/agent-runtime/src/coordination.rs` | `rust/crates/agent-runtime/src/coordination.rs` | ✅ |
| `ci-security-2378/rust/.cargo/audit.toml` | `rust/.cargo/audit.toml` | ✅ |
| `ci-security-2378/docs/ci-speedup/SECURITY-cargo-audit-2378.md` | `docs/ci-speedup/SECURITY-cargo-audit-2378.md` | ✅ |
