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

    # --- f2: secrets in any reference form (GITHUB_TOKEN excepted) ---
    def test_secret_reference_forms_are_red(self):
        forms = [
            ("${{ secrets['REGISTRY_TOKEN'] }}", "secrets['REGISTRY_TOKEN']"),
            ('${{ secrets["REGISTRY_TOKEN"] }}', "secrets['REGISTRY_TOKEN']"),
            ("${{ secrets[matrix.name] }}", "secrets[...] (dynamic)"),
            ("${{ toJSON(secrets) }}", "bare secrets context"),
            ("${{ secrets }}", "bare secrets context"),
            ("${{ Secrets.REGISTRY_TOKEN }}", "secrets.REGISTRY_TOKEN"),
            ("${{ secrets.GITHUB_TOKEN2 }}", "secrets.GITHUB_TOKEN2"),
        ]
        for expr, needle in forms:
            with self.subTest(expr=expr):
                wf = good_workflows()
                wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
                    "push: false",
                    f"push: false\n          password: {expr}")
                self.assertRed(wf, needle)

    def test_secrets_inherit_and_mapping_are_red(self):
        for tail, needle in [
            ("    secrets: inherit\n", "secrets: inherit"),
            ('    "secrets": inherit\n', "secrets: inherit"),
            ("    'secrets':\n      token: ${{ secrets.GITHUB_TOKEN }}\n",
             "secrets: mapping"),
            ("    secrets:\n      token: ${{ secrets.GITHUB_TOKEN }}\n",
             "secrets: mapping"),
        ]:
            with self.subTest(tail=tail):
                wf = good_workflows()
                wf["docker-publish.yml"] = (
                    DOCKER_BUILD_ONLY.replace(
                        "  build:\n    runs-on: ubuntu-latest\n",
                        "  build:\n    uses: ./.github/workflows/reuse.yml\n"
                        + tail))
                self.assertRed(wf, needle)

    def test_github_token_forms_stay_green(self):
        for expr in ["${{ secrets.GITHUB_TOKEN }}",
                     "${{ secrets['GITHUB_TOKEN'] }}",
                     '${{ secrets["GITHUB_TOKEN"] }}']:
            with self.subTest(expr=expr):
                wf = good_workflows()
                wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
                    "push: false",
                    f"push: false\n          token: {expr}")
                self.assertEqual([], self.problems(wf))

    # --- f2: publish capability spellings / whitelist ---
    def test_push_input_non_false_spellings_are_red(self):
        for value in ["true # publish it", "'true'", '"true"',
                      "${{ true }}", "${{ github.event_name == 'push' }}",
                      "yes", "on", "1"]:
            with self.subTest(value=value):
                wf = good_workflows()
                wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
                    "push: false", f"push: {value}")
                self.assertRed(wf, "not literal false")

    def test_push_input_flow_form_is_red(self):
        for with_block in [
                "        with: {push: 'true', tags: panghusec:slim-ci}",
                '        with: {"push": true, tags: panghusec:slim-ci}']:
            with self.subTest(with_block=with_block):
                wf = good_workflows()
                wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
                    "        with:\n          push: false\n"
                    "          tags: panghusec:slim-ci", with_block)
                self.assertRed(wf, "not literal false")

    def test_push_input_quoted_key_is_red(self):
        # "push": true / 'push': 'true' is the same input to GitHub;
        # a quoted key must not slip past the literal-false check.
        for line in ['"push": true', "'push': 'true'", '"push": ${{ true }}']:
            with self.subTest(line=line):
                wf = good_workflows()
                wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
                    "push: false", line)
                self.assertRed(wf, "not literal false")
        wf = good_workflows()
        wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
            "push: false", '"push": false')
        self.assertEqual([], self.problems(wf))

    def test_push_input_literal_false_spellings_stay_green(self):
        for value in ["false", "false # build only", "'false'", '"false"']:
            with self.subTest(value=value):
                wf = good_workflows()
                wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
                    "push: false", f"push: {value}")
                self.assertEqual([], self.problems(wf))

    def test_publish_commands_on_auto_trigger_are_red(self):
        commands = [
            "docker buildx build --push -t panghusec:slim .",
            "docker buildx build --output=type=registry -t x .",
            "docker push ghcr.io/example/panghusec:slim",
            "podman push ghcr.io/example/panghusec:slim",
            "npm publish --access public",
            "pnpm publish",
            "yarn npm publish",
            "cargo publish",
            "twine upload dist/*",
            "gh api repos/example/panghusec/releases -X POST -f tag_name=v1",
            "gh api repos/example/panghusec/actions/workflows/release.yml/dispatches -X POST",
            "gh workflow run release.yml",
            "git push origin v1.0.0",
            "curl -X POST https://api.github.com/repos/example/panghusec/releases",
        ]
        for command in commands:
            with self.subTest(command=command):
                wf = good_workflows()
                wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
                    "      - uses: docker/build-push-action@v6",
                    f"      - run: {command}\n"
                    "      - uses: docker/build-push-action@v6")
                self.assertRed(wf, "publish-capable")

    def test_unallowlisted_action_on_auto_trigger_is_red(self):
        # Whitelist: even a benign-looking unreviewed action, a known
        # release action, and a local/reusable workflow are red in an
        # automatic workflow until reviewed and allowlisted.
        for uses in ["actions/cache@v4",
                     "softprops/action-gh-release@v2",
                     "actions/create-release@v1",
                     "./.github/actions/local-thing",
                     "./.github/workflows/reuse.yml"]:
            with self.subTest(uses=uses):
                wf = good_workflows()
                wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
                    "docker/build-push-action@v6", uses)
                self.assertRed(wf, "allowlist")
        # Quoted-key and flow spellings of `uses:` are still actions.
        for step in ['- "uses": evil/publish@v1',
                     "- {uses: evil/publish@v1}"]:
            with self.subTest(step=step):
                wf = good_workflows()
                wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
                    "- uses: docker/build-push-action@v6", step)
                self.assertRed(wf, "allowlist")

    def test_packages_write_spellings_are_red(self):
        for perm in ["packages: write # publish", "packages: 'write'"]:
            with self.subTest(perm=perm):
                wf = good_workflows()
                wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
                    "contents: read", f"contents: read\n  {perm}")
                self.assertRed(wf, "packages: write")
        wf = good_workflows()
        wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
            "permissions:\n  contents: read",
            "permissions: {contents: read, packages: write}")
        self.assertRed(wf, "packages: write")

    def test_write_permission_in_auto_workflow_is_red(self):
        wf = good_workflows()
        wf["docker-publish.yml"] = DOCKER_BUILD_ONLY.replace(
            "contents: read", "contents: write")
        self.assertRed(wf, "write permission")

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

    # --- f3: gate softening counterexamples (each must turn red) ---

    def test_step_level_if_on_audit_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace(
            "      - name: Audit API contract (strict)\n",
            "      - name: Audit API contract (strict)\n"
            "        if: false\n")
        self.assertRed(wf, "step-level if")

    def test_step_level_if_on_f1_guard_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace(
            "      - name: Run F1 guard and its tests\n",
            "      - name: Run F1 guard and its tests\n"
            "        if: github.event_name == 'push'\n")
        self.assertRed(wf, "step-level if")

    def test_echo_audit_run_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace(
            "run: npm run audit:api", "run: echo npm run audit:api")
        self.assertRed(wf, "run commands must be exactly")

    def test_echo_f1_guard_run_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace(
            "python3 scripts/check_f1.py --workflows .github/workflows",
            "echo python3 scripts/check_f1.py --workflows .github/workflows")
        self.assertRed(wf, "run commands must be exactly")

    def test_audit_or_colon_swallow_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace(
            "run: npm run audit:api", "run: npm run audit:api || :")
        self.assertRed(wf, "swallows errors")

    def test_audit_semicolon_followup_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace(
            "run: npm run audit:api", "run: npm run audit:api; echo done")
        self.assertRed(wf, "swallows errors")

    def test_f1_guard_semicolon_and_or_colon_are_red(self):
        for suffix in ("; echo done", " || :", " || true"):
            wf = good_workflows()
            wf["ci-quality.yml"] = CI_QUALITY.replace(
                "python3 scripts/validate_m0.py",
                f"python3 scripts/validate_m0.py{suffix}")
            self.assertRed(wf, "swallows errors")

    def test_extra_run_command_in_gate_job_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace(
            "          python3 scripts/validate_m0.py\n",
            "          python3 scripts/validate_m0.py\n"
            "          set +e\n")
        self.assertRed(wf, "swallows errors")

    def test_branches_ignore_main_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace(
            "branches: ['main']", "branches-ignore: ['main']")
        self.assertRed(wf, "branches-ignore")

    def test_pull_request_branches_filter_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace(
            "  pull_request:\n",
            "  pull_request:\n    branches: ['nonexistent']\n")
        self.assertRed(wf, "pull_request branches filter")

    def test_pull_request_types_filter_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace(
            "  pull_request:\n",
            "  pull_request:\n    types: [opened]\n")
        self.assertRed(wf, "pull_request types filter")

    def test_pull_request_branches_ignore_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace(
            "  pull_request:\n",
            "  pull_request:\n    branches-ignore: ['main']\n")
        self.assertRed(wf, "branches-ignore")

    def test_pull_request_flow_map_branches_filter_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace(
            "  pull_request:\n",
            "  pull_request: {branches: ['nonexistent']}\n")
        self.assertRed(wf, "pull_request branches filter")

    def test_push_branches_main_lookalike_is_red(self):
        for branches in ("['main-foo']", "['!main']", "['release']"):
            wf = good_workflows()
            wf["ci-quality.yml"] = CI_QUALITY.replace(
                "branches: ['main']", f"branches: {branches}")
            self.assertRed(wf, "exactly ['main']")

    def test_shell_override_on_gate_step_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace(
            "        run: npm run audit:api",
            "        shell: bash -c 'echo ok' {0}\n"
            "        run: npm run audit:api")
        self.assertRed(wf, "'shell'")

    def test_audit_wrong_working_directory_is_red(self):
        wf = good_workflows()
        wf["ci-quality.yml"] = CI_QUALITY.replace(
            "working-directory: web/frontend",
            "working-directory: web/frontend/../elsewhere")
        self.assertRed(wf, "must run in web/frontend")

    def test_validate_m0_requires_license_and_notice(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_root(tmp, good_workflows())
            problems = validate_m0.validate(root)
            self.assertTrue(any("LICENSE" in p for p in problems), problems)
            self.assertTrue(any("NOTICE" in p for p in problems), problems)


if __name__ == "__main__":
    unittest.main()
