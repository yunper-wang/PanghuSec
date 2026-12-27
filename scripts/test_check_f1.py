#!/usr/bin/env python3
"""Counterexample tests for check_f1 / validate_m0.

Every guard rule gets a seeded violation that must turn the guard red;
the clean fixture must stay green. Run:
  python3 -m unittest scripts.test_check_f1
or
  python3 -m unittest discover -s scripts -p 'test_check_f1.py'
"""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_f1  # noqa: E402
import validate_m0  # noqa: E402

CI_QUALITY = """\
name: CI quality & security

on:
  push:
    branches: ['main']
  pull_request:

permissions:
  contents: read

jobs:
  audit-api:
    name: API contract audit
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22.19.0'
      - name: Audit API contract (strict)
        working-directory: web/frontend
        run: npm run audit:api

  f1-guard:
    name: F1 publish guard
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: '3.11'
      - name: Run F1 guard and its tests
        run: |
          python3 scripts/check_f1.py --workflows .github/workflows
          python3 -m unittest discover -s scripts -p 'test_check_f1.py'
          python3 scripts/validate_m0.py
"""

RELEASE = """\
name: Release

on:
  workflow_dispatch:
    inputs:
      tag:
        description: 'Existing Git tag'
        required: true
        type: string

permissions:
  contents: write

jobs:
  github-release:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
        run: gh release create "$TAG" --verify-tag
"""

DOCKER_BUILD_ONLY = """\
name: Docker image (build only)

on:
  push:
    branches: ['main']
  pull_request:
  workflow_dispatch:

permissions:
  contents: read

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: docker/build-push-action@v6
        with:
          push: false
          tags: panghusec:slim-ci
"""


def make_root(tmp: str, workflows: dict[str, str],
              audit_api: str = check_f1.EXPECTED_AUDIT_API) -> Path:
    root = Path(tmp)
    wf_dir = root / ".github" / "workflows"
    wf_dir.mkdir(parents=True)
    for name, text in workflows.items():
        (wf_dir / name).write_text(text, encoding="utf-8")
    pkg_dir = root / "web" / "frontend"
    pkg_dir.mkdir(parents=True)
    (pkg_dir / "package.json").write_text(
        json.dumps({"scripts": {"audit:api": audit_api}}), encoding="utf-8")
    return root


def good_workflows() -> dict[str, str]:
    return {
        "ci-quality.yml": CI_QUALITY,
        "release.yml": RELEASE,
        "docker-publish.yml": DOCKER_BUILD_ONLY,
    }


class CheckF1Test(unittest.TestCase):
    def problems(self, workflows, **kwargs):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_root(tmp, workflows, **kwargs)
            return check_f1.validate(root / ".github" / "workflows", root)

    def assertRed(self, workflows, needle, **kwargs):
        problems = self.problems(workflows, **kwargs)
        self.assertTrue(
            any(needle in p for p in problems),
            f"expected a problem containing {needle!r}, got {problems}")

    def test_clean_fixture_passes(self):
        self.assertEqual([], self.problems(good_workflows()))

    def test_quoted_on_key_passes(self):
        wf = good_workflows()
        wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
            "\non:", '\n"on":')
        self.assertEqual([], self.problems(wf))

    def test_tag_trigger_is_red(self):
        wf = good_workflows()
        wf["release.yml"] = RELEASE.replace(
            "on:\n  workflow_dispatch:",
            "on:\n  push:\n    tags:\n      - 'v*.*.*'\n  workflow_dispatch:")
        self.assertRed(wf, "tag trigger")

    def test_release_push_trigger_is_red(self):
        wf = good_workflows()
        wf["release.yml"] = RELEASE.replace(
            "on:\n  workflow_dispatch:",
            "on:\n  push:\n    branches: ['main']\n  workflow_dispatch:")
        self.assertRed(wf, "exactly workflow_dispatch")

    def test_image_push_on_auto_trigger_is_red(self):
        wf = good_workflows()
        wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
            "push: false", "push: true")
        self.assertRed(wf, "publish-capable")

    def test_registry_login_on_auto_trigger_is_red(self):
        wf = good_workflows()
        wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
            "docker/build-push-action@v6", "docker/login-action@v3")
        self.assertRed(wf, "publish-capable")

    def test_secret_in_auto_workflow_is_red(self):
        wf = good_workflows()
        wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
            "push: false",
            "push: false\n          password: ${{ secrets.REGISTRY_TOKEN }}")
        self.assertRed(wf, "secrets.REGISTRY_TOKEN")

    def test_write_permission_in_auto_workflow_is_red(self):
        wf = good_workflows()
        wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
            "contents: read", "contents: write")
        self.assertRed(wf, "write permission")

    def test_job_level_write_permission_is_red(self):
        # A job-level permissions block overrides the read-only
        # top-level one for that job; it must be checked too.
        wf = good_workflows()
        wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
            "  build:\n    runs-on:",
            "  build:\n    permissions:\n      contents: write\n"
            "    runs-on:")
        self.assertRed(wf, "write permission 'contents' in job 'build'")

    def test_inline_flow_write_permission_is_red(self):
        # Inline flow mappings, at job level and at top level, with
        # quoted values / trailing comments.
        variants = [
            ("  build:\n    runs-on:",
             "  build:\n    permissions: {contents: write}\n"
             "    runs-on:"),
            ("  build:\n    runs-on:",
             "  build:\n    permissions: {contents: 'write'} # grant\n"
             "    runs-on:"),
            ("permissions:\n  contents: read",
             "permissions: {contents: write, issues: read}"),
        ]
        for old, new in variants:
            with self.subTest(new=new):
                wf = good_workflows()
                wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(old, new)
                self.assertRed(wf, "write permission 'contents'")

    def test_write_all_with_comment_or_quotes_is_red(self):
        variants = [
            ("permissions:\n  contents: read",
             "permissions: write-all # comment"),
            ("permissions:\n  contents: read",
             "permissions: 'write-all'"),
            ("  build:\n    runs-on:",
             "  build:\n    permissions: write-all # comment\n"
             "    runs-on:"),
            ("contents: read", "contents: 'write' # grant"),
        ]
        for old, new in variants:
            with self.subTest(new=new):
                wf = good_workflows()
                wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(old, new)
                problems = self.problems(wf)
                self.assertTrue(
                    any("write-all" in p or "write permission" in p
                        for p in problems),
                    f"expected write/write-all problem, got {problems}")

    def test_job_level_read_only_permissions_pass(self):
        # Read-only job-level declarations (block and flow) and a
        # quoted top-level read-all stay green: no over-blocking.
        wf = good_workflows()
        wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
            "permissions:\n  contents: read",
            "permissions: 'read-all' # read only").replace(
            "  build:\n    runs-on:",
            "  build:\n    permissions: {contents: read}\n"
            "    runs-on:")
        self.assertEqual([], self.problems(wf))

    def test_missing_permissions_in_auto_workflow_is_red(self):
        wf = good_workflows()
        wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
            "permissions:\n  contents: read\n", "")
        self.assertRed(wf, "must declare top-level permissions")

    def test_missing_audit_api_job_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace("audit-api:", "audit:")
        self.assertRed(wf, "missing required job 'audit-api'")

    def test_missing_f1_guard_job_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace("f1-guard:", "guard:")
        self.assertRed(wf, "missing required job 'f1-guard'")

    def test_continue_on_error_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace(
            "  audit-api:\n    name:",
            "  audit-api:\n    continue-on-error: true\n    name:")
        self.assertRed(wf, "continue-on-error")

    def test_job_level_if_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace(
            "  f1-guard:\n    name:",
            "  f1-guard:\n    if: github.event_name == 'push'\n    name:")
        self.assertRed(wf, "job-level if")

    def test_error_swallowing_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace(
            "run: npm run audit:api", "run: npm run audit:api || true")
        self.assertRed(wf, "swallows errors")

    def test_paths_filter_on_ci_quality_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace(
            "  pull_request:\n",
            "  pull_request:\n    paths: ['web/**']\n")
        self.assertRed(wf, "paths filter")

    def test_wrong_audit_api_script_is_red(self):
        self.assertRed(good_workflows(), "scripts.audit:api",
                       audit_api="node tests/api-contract.mjs")

    def test_missing_on_is_red(self):
        wf = good_workflows()
        wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace("on:", "onn:")
        self.assertRed(wf, "missing top-level 'on'")

    def test_missing_release_workflow_is_red(self):
        wf = good_workflows()
        del wf["release.yml"]
        self.assertRed(wf, "missing required workflow release.yml")

    def test_validate_m0_requires_license_and_notice(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_root(tmp, good_workflows())
            problems = validate_m0.validate(root)
            self.assertTrue(any("LICENSE" in p for p in problems), problems)
            self.assertTrue(any("NOTICE" in p for p in problems), problems)


if __name__ == "__main__":
    unittest.main()
