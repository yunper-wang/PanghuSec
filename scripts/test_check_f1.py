"""Unit tests for scripts/check_f1.py (F1 guard, #898).

Run: python3 -m unittest discover -s scripts -p 'test_check_f1.py' -v
Requires: PyYAML.
"""

import importlib.util
import tempfile
import unittest
from pathlib import Path

_spec = importlib.util.spec_from_file_location(
    "check_f1", Path(__file__).with_name("check_f1.py")
)
check_f1 = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(check_f1)

GOOD_CI = """\
name: CI quality & security
on:
  push:
    branches: ['main']
  pull_request:
permissions:
  contents: read
jobs:
  audit-api:
    name: audit:api (API contract)
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Run audit:api
        working-directory: web/frontend
        run: npm run audit:api
  f1-guard:
    name: F1 guard (no auto-publish)
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Check workflows for automatic publish paths
        run: python scripts/check_f1.py --workflows .github/workflows
      - name: F1 guard unit tests
        run: python -m unittest discover -s scripts -p 'test_check_f1.py' -v
"""

GOOD_DOCKER = """\
name: Docker image (build only)
on:
  push:
    branches: ['main']
  pull_request:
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
"""

MANUAL_RELEASE = """\
name: Release (manual only)
on:
  workflow_dispatch:
permissions:
  contents: read
jobs:
  github-release:
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - run: gh release create v1.0.0
"""


class CheckF1Test(unittest.TestCase):
    def run_guard(self, files):
        with tempfile.TemporaryDirectory() as tmp:
            for name, content in files.items():
                (Path(tmp) / name).write_text(content, encoding="utf-8")
            problems, _ = check_f1.check_workflows(tmp)
            return problems

    def good_tree(self, **overrides):
        files = {
            "ci-quality.yml": GOOD_CI,
            "docker-publish.yml": GOOD_DOCKER,
            "release.yml": MANUAL_RELEASE,
        }
        files.update(overrides)
        return files

    def test_good_tree_passes(self):
        self.assertEqual(self.run_guard(self.good_tree()), [])

    def test_push_main_with_packages_write_fails(self):
        bad = GOOD_DOCKER.replace(
            "permissions:\n  contents: read",
            "permissions:\n  contents: read\n  packages: write",
        )
        problems = self.run_guard(self.good_tree(**{"docker-publish.yml": bad}))
        self.assertTrue(any("docker-publish" in p for p in problems), problems)

    def test_tag_trigger_fails_even_without_publish(self):
        bad = GOOD_DOCKER.replace(
            "    branches: ['main']", "    branches: ['main']\n    tags: ['v*.*.*']"
        )
        problems = self.run_guard(self.good_tree(**{"docker-publish.yml": bad}))
        self.assertTrue(any("tag trigger" in p for p in problems), problems)

    def test_build_push_true_fails(self):
        bad = GOOD_DOCKER.replace("push: false", "push: true")
        problems = self.run_guard(self.good_tree(**{"docker-publish.yml": bad}))
        self.assertTrue(problems)

    def test_build_push_expression_fails(self):
        bad = GOOD_DOCKER.replace(
            "push: false", "push: ${{ github.event_name != 'pull_request' }}"
        )
        problems = self.run_guard(self.good_tree(**{"docker-publish.yml": bad}))
        self.assertTrue(problems)

    def test_registry_login_on_push_fails(self):
        bad = GOOD_DOCKER.replace(
            "      - uses: docker/build-push-action@v6",
            "      - uses: docker/login-action@v3\n"
            "      - uses: docker/build-push-action@v6",
        )
        problems = self.run_guard(self.good_tree(**{"docker-publish.yml": bad}))
        self.assertTrue(problems)

    def test_manual_only_release_passes_but_tag_release_fails(self):
        self.assertEqual(self.run_guard(self.good_tree()), [])
        bad = MANUAL_RELEASE.replace(
            "on:\n  workflow_dispatch:",
            "on:\n  push:\n    tags: ['v*.*.*']\n  workflow_dispatch:",
        )
        problems = self.run_guard(self.good_tree(**{"release.yml": bad}))
        self.assertTrue(problems)

    def test_docker_manual_dispatch_still_must_not_publish(self):
        bad = GOOD_DOCKER.replace(
            "on:\n  push:\n    branches: ['main']\n  pull_request:",
            "on:\n  workflow_dispatch:",
        ).replace("push: false", "push: true")
        problems = self.run_guard(self.good_tree(**{"docker-publish.yml": bad}))
        self.assertTrue(any("build-only" in p for p in problems), problems)

    def test_audit_job_missing_fails(self):
        bad = GOOD_CI.replace("audit-api:", "renamed-job:")
        problems = self.run_guard(self.good_tree(**{"ci-quality.yml": bad}))
        self.assertTrue(any("audit-api job missing" in p for p in problems), problems)

    def test_audit_continue_on_error_fails(self):
        bad = GOOD_CI.replace(
            "    runs-on: ubuntu-latest\n    steps:",
            "    runs-on: ubuntu-latest\n    continue-on-error: true\n    steps:",
        )
        problems = self.run_guard(self.good_tree(**{"ci-quality.yml": bad}))
        self.assertTrue(any("continue-on-error" in p for p in problems), problems)

    def test_audit_in_comment_only_fails(self):
        bad = GOOD_CI.replace("run: npm run audit:api", "run: echo ok  # npm run audit:api")
        # The comment is inside the run string here, so also test a pure
        # YAML comment variant where the command never runs.
        bad2 = GOOD_CI.replace(
            "        run: npm run audit:api", "        # run: npm run audit:api\n        run: echo ok"
        )
        self.assertTrue(self.run_guard(self.good_tree(**{"ci-quality.yml": bad2})))
        # echo-prefixed audit never runs the command; must also fail.
        self.assertTrue(self.run_guard(self.good_tree(**{"ci-quality.yml": bad})))

    def test_audit_wrong_directory_fails(self):
        bad = GOOD_CI.replace("        working-directory: web/frontend\n", "")
        problems = self.run_guard(self.good_tree(**{"ci-quality.yml": bad}))
        self.assertTrue(any("web/frontend" in p for p in problems), problems)

    def test_ci_paths_filter_fails(self):
        bad = GOOD_CI.replace(
            "    branches: ['main']", "    branches: ['main']\n    paths: ['rust/**']"
        )
        problems = self.run_guard(self.good_tree(**{"ci-quality.yml": bad}))
        self.assertTrue(any("paths filter" in p for p in problems), problems)

    def test_f1_guard_job_missing_fails(self):
        # Deleting the whole guard job must fail by name, even though
        # every other workflow is clean.
        bad = GOOD_CI.split("  f1-guard:")[0]
        problems = self.run_guard(self.good_tree(**{"ci-quality.yml": bad}))
        self.assertTrue(any("f1-guard job missing" in p for p in problems), problems)

    def test_f1_guard_run_or_true_fails(self):
        bad = GOOD_CI.replace(
            "run: python scripts/check_f1.py --workflows .github/workflows",
            "run: python scripts/check_f1.py --workflows .github/workflows || true",
        )
        problems = self.run_guard(self.good_tree(**{"ci-quality.yml": bad}))
        self.assertTrue(
            any("f1-guard check step" in p and "|| true" in p for p in problems),
            problems,
        )

    def test_f1_guard_softening_fails(self):
        variants = {
            "job if: false": GOOD_CI.replace(
                "  f1-guard:\n    name:",
                "  f1-guard:\n    if: false\n    name:",
            ),
            "job continue-on-error": GOOD_CI.replace(
                "    name: F1 guard (no auto-publish)\n    runs-on: ubuntu-latest",
                "    name: F1 guard (no auto-publish)\n"
                "    runs-on: ubuntu-latest\n    continue-on-error: true",
            ),
            "step continue-on-error": GOOD_CI.replace(
                "      - name: Check workflows for automatic publish paths\n",
                "      - name: Check workflows for automatic publish paths\n"
                "        continue-on-error: true\n",
            ),
            "unit-test step missing": GOOD_CI.replace(
                "      - name: F1 guard unit tests\n"
                "        run: python -m unittest discover -s scripts "
                "-p 'test_check_f1.py' -v\n",
                "",
            ),
        }
        for label, bad in variants.items():
            with self.subTest(variant=label):
                self.assertNotEqual(bad, GOOD_CI)
                problems = self.run_guard(
                    self.good_tree(**{"ci-quality.yml": bad})
                )
                self.assertTrue(
                    any("f1-guard" in p for p in problems), problems
                )

    def test_missing_permissions_fails(self):
        bad = GOOD_DOCKER.replace("permissions:\n  contents: read\n", "")
        problems = self.run_guard(self.good_tree(**{"docker-publish.yml": bad}))
        self.assertTrue(any("permissions" in p for p in problems), problems)

    def test_duplicate_keys_fail_closed(self):
        bad = GOOD_DOCKER + "name: duplicate\n"
        problems = self.run_guard(self.good_tree(**{"docker-publish.yml": bad}))
        self.assertTrue(any("unparseable" in p for p in problems), problems)

    def test_invalid_yaml_fails_closed(self):
        problems = self.run_guard(
            self.good_tree(**{"docker-publish.yml": "on: [unclosed\n"})
        )
        self.assertTrue(problems)

    # --- f3: publish-capability coverage (probes that used to PASS) ---

    def docker_with_step(self, step_yaml):
        bad = GOOD_DOCKER.replace(
            "      - uses: actions/checkout@v4\n",
            "      - uses: actions/checkout@v4\n" + step_yaml,
        )
        self.assertNotEqual(bad, GOOD_DOCKER)
        return self.run_guard(self.good_tree(**{"docker-publish.yml": bad}))

    def test_build_push_outputs_registry_despite_push_false_fails(self):
        for outputs in ("type=registry", "type=image,push=true", "type = registry"):
            with self.subTest(outputs=outputs):
                bad = GOOD_DOCKER.replace(
                    "          push: false\n",
                    f"          push: false\n          outputs: {outputs}\n",
                )
                problems = self.run_guard(
                    self.good_tree(**{"docker-publish.yml": bad})
                )
                self.assertTrue(any("outputs" in p for p in problems), problems)
        # Local-only export stays build-only.
        ok = GOOD_DOCKER.replace(
            "          push: false\n",
            "          push: false\n          outputs: type=docker\n",
        )
        self.assertEqual(
            self.run_guard(self.good_tree(**{"docker-publish.yml": ok})), []
        )

    def test_build_push_registry_cache_export_fails(self):
        bad = GOOD_DOCKER.replace(
            "          push: false\n",
            "          push: false\n"
            "          cache-to: type=registry,ref=ghcr.io/x/y:cache\n",
        )
        problems = self.run_guard(self.good_tree(**{"docker-publish.yml": bad}))
        self.assertTrue(any("cache-to" in p for p in problems), problems)

    def test_uses_matching_is_case_insensitive(self):
        bad = GOOD_DOCKER.replace(
            "docker/build-push-action@v6", "Docker/Build-Push-Action@v6"
        ).replace("push: false", "push: true")
        self.assertTrue(
            self.run_guard(self.good_tree(**{"docker-publish.yml": bad}))
        )
        problems = self.docker_with_step(
            "      - uses: DOCKER/LOGIN-ACTION@v3\n"
        )
        self.assertTrue(problems)

    def test_job_level_reusable_workflow_uses_fails(self):
        bad = GOOD_DOCKER.replace(
            "  build:\n    runs-on: ubuntu-latest\n    steps:",
            "  build:\n    uses: ./.github/workflows/reusable.yml\n"
            "  other:\n    runs-on: ubuntu-latest\n    steps:",
        )
        problems = self.run_guard(self.good_tree(**{"docker-publish.yml": bad}))
        self.assertTrue(any("reusable-workflow" in p for p in problems), problems)

    def test_local_composite_and_docker_uses_fail(self):
        for uses in ("./.github/actions/publish", "docker://alpine:3.19"):
            with self.subTest(uses=uses):
                problems = self.docker_with_step(f"      - uses: {uses}\n")
                self.assertTrue(problems)

    def test_known_publish_and_login_actions_fail(self):
        for uses in (
            "softprops/action-gh-release@v2",
            "aws-actions/amazon-ecr-login@v2",
            "aws-actions/configure-aws-credentials@v4",
            "pypa/gh-action-pypi-publish@release/v1",
            "changesets/action@v1",
            "goreleaser/goreleaser-action@v6",
        ):
            with self.subTest(uses=uses):
                problems = self.docker_with_step(f"      - uses: {uses}\n")
                self.assertTrue(problems)

    def test_publish_run_commands_fail(self):
        for run in (
            "gh api repos/o/r/releases -f tag_name=v1",
            "gh api -X POST repos/o/r/git/refs -f ref=refs/tags/v1",
            "docker buildx build --output type=registry,name=ghcr.io/o/r .",
            "docker buildx build --output=type=image,push=true .",
            "podman push ghcr.io/o/r:latest",
            "oras push ghcr.io/o/r:tag file.tar",
            "helm push chart.tgz oci://ghcr.io/o",
            "npm publish --access public",
            "cargo publish",
            "bash scripts/publish.sh",
            "./scripts/release.sh",
            "make deploy",
            "curl -X POST https://api.github.com/repos/o/r/releases -d '{}'",
            "goreleaser release --clean",
            "npx semantic-release",
            "az acr login --name reg",
            "oras login ghcr.io -u x -p y",
            "helm registry login ghcr.io",
            "dotnet nuget push pkg.nupkg -s https://api.nuget.org/v3/index.json",
            "mvn deploy",
            "./gradlew publish",
            "ko publish ./cmd/app",
        ):
            with self.subTest(run=run):
                problems = self.docker_with_step(f"      - run: {run}\n")
                self.assertTrue(problems)

    def test_github_script_release_write_fails_readonly_passes(self):
        problems = self.docker_with_step(
            "      - uses: actions/github-script@v7\n"
            "        with:\n"
            "          script: github.rest.repos.createRelease({})\n"
        )
        self.assertTrue(any("github-script" in p for p in problems), problems)
        problems = self.docker_with_step(
            "      - uses: actions/github-script@v7\n"
            "        with:\n"
            "          script: github.rest.repos.listReleases({})\n"
        )
        self.assertEqual(problems, [])

    def test_benign_release_named_script_not_flagged_by_name(self):
        # extract-release-notes.sh is a notes extractor, not a
        # publisher; only its body (content scan) could flag it.
        problems = self.docker_with_step(
            "      - run: bash scripts/extract-release-notes.sh v1 o/r v0\n"
        )
        self.assertEqual(problems, [])

    def test_referenced_script_body_is_scanned(self):
        # Innocuous name, publish command inside: only the content
        # scan (repo layout .github/workflows + scripts/) catches it.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            wf = root / ".github" / "workflows"
            wf.mkdir(parents=True)
            (root / "scripts").mkdir()
            (root / "scripts" / "ci.sh").write_text(
                "#!/bin/sh\ndocker push ghcr.io/o/r:latest\n", encoding="utf-8"
            )
            files = self.good_tree(
                **{
                    "docker-publish.yml": GOOD_DOCKER.replace(
                        "      - uses: actions/checkout@v4\n",
                        "      - uses: actions/checkout@v4\n"
                        "      - run: bash scripts/ci.sh\n",
                    )
                }
            )
            for name, content in files.items():
                (wf / name).write_text(content, encoding="utf-8")
            problems, _ = check_f1.check_workflows(wf)
            self.assertTrue(
                any("referenced script" in p for p in problems), problems
            )

    def test_non_manual_credential_secret_fails_and_is_named(self):
        problems = self.docker_with_step(
            "      - run: echo hi\n"
            "        env:\n"
            "          TOKEN: ${{ secrets.RELEASE_PAT }}\n"
        )
        self.assertTrue(any("RELEASE_PAT" in p for p in problems), problems)

    def test_secret_reference_spelling_variants_fail(self):
        # Bracket/spaced expression spellings and toJSON(secrets) must
        # not evade the non-manual credential-secret rule.
        for expr in (
            "${{ secrets['RELEASE_PAT'] }}",
            '${{ secrets["RELEASE_PAT"] }}',
            "${{ secrets . RELEASE_PAT }}",
            "${{ toJSON(secrets) }}",
        ):
            with self.subTest(expr=expr):
                problems = self.docker_with_step(
                    "      - run: echo hi\n"
                    "        env:\n"
                    f"          TOKEN: {expr}\n"
                )
                self.assertTrue(problems)

    def test_run_line_continuation_does_not_evade(self):
        problems = self.docker_with_step(
            "      - run: |\n"
            "          gh api \\\n"
            "            repos/o/r/releases -f tag_name=v1\n"
        )
        self.assertTrue(any("gh api releases" in p for p in problems), problems)

    def test_secrets_inherit_fails(self):
        bad = GOOD_DOCKER.replace(
            "  build:\n    runs-on: ubuntu-latest\n    steps:",
            "  build:\n    uses: o/r/.github/workflows/reuse.yml@main\n"
            "    secrets: inherit\n"
            "  other:\n    runs-on: ubuntu-latest\n    steps:",
        )
        problems = self.run_guard(self.good_tree(**{"docker-publish.yml": bad}))
        self.assertTrue(any("inherit" in p for p in problems), problems)

    def test_github_token_caliber(self):
        # Non-manual + GITHUB_TOKEN only: passes (bounded by the
        # permissions check) but is named in the summary.
        ok = GOOD_CI.replace(
            "        run: npm run audit:api",
            "        run: npm run audit:api\n"
            "        env:\n"
            "          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}",
        )
        with tempfile.TemporaryDirectory() as tmp:
            for name, content in self.good_tree(
                **{"ci-quality.yml": ok}
            ).items():
                (Path(tmp) / name).write_text(content, encoding="utf-8")
            problems, summary = check_f1.check_workflows(tmp)
        self.assertEqual(problems, [])
        self.assertTrue(
            any("secrets=['GITHUB_TOKEN']" in line for line in summary), summary
        )
        # docker-publish holds no credentials at all, GITHUB_TOKEN too.
        problems = self.docker_with_step(
            "      - run: echo hi\n"
            "        env:\n"
            "          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}\n"
        )
        self.assertTrue(any("no credentials" in p for p in problems), problems)

    def test_manual_release_with_secret_still_passes(self):
        ok = MANUAL_RELEASE.replace(
            "      - run: gh release create v1.0.0",
            "      - run: gh release create v1.0.0\n"
            "        env:\n"
            "          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}\n"
            "          PAT: ${{ secrets.RELEASE_PAT }}",
        )
        self.assertEqual(
            self.run_guard(self.good_tree(**{"release.yml": ok})), []
        )

    def test_secret_context_case_variants_fail(self):
        # GitHub secret names are case-insensitive/stored uppercase:
        # SECRETS.X and Secrets.X are the same credential as
        # secrets.X and must not evade by capitalisation, in a
        # non-manual workflow or in build-only docker-publish.
        for expr in (
            "${{ SECRETS.RELEASE_PAT }}",
            "${{ Secrets.Release_Pat }}",
            "${{ SECRETS['RELEASE_PAT'] }}",
            "${{ toJson(SECRETS) }}",
        ):
            with self.subTest(expr=expr):
                problems = self.docker_with_step(
                    "      - run: echo hi\n"
                    "        env:\n"
                    f"          TOKEN: {expr}\n"
                )
                self.assertTrue(problems)
                ci = GOOD_CI.replace(
                    "        run: npm run audit:api",
                    "        run: npm run audit:api\n"
                    "        env:\n"
                    f"          TOKEN: {expr}",
                )
                self.assertTrue(
                    self.run_guard(self.good_tree(**{"ci-quality.yml": ci}))
                )

    def test_github_token_spelling_caliber(self):
        # github.token == secrets.GITHUB_TOKEN: named, not failed, in
        # a non-manual workflow; failed in build-only docker-publish.
        # Lowercase secrets.github_token normalises to the token too.
        for expr in (
            "${{ github.token }}",
            "${{ github['token'] }}",
            "${{ GITHUB.TOKEN }}",
            "${{ secrets.github_token }}",
            "${{ secrets['github_token'] }}",
        ):
            with self.subTest(expr=expr):
                ci = GOOD_CI.replace(
                    "        run: npm run audit:api",
                    "        run: npm run audit:api\n"
                    "        env:\n"
                    f"          GH_TOKEN: {expr}",
                )
                with tempfile.TemporaryDirectory() as tmp:
                    for name, content in self.good_tree(
                        **{"ci-quality.yml": ci}
                    ).items():
                        (Path(tmp) / name).write_text(
                            content, encoding="utf-8"
                        )
                    problems, summary = check_f1.check_workflows(tmp)
                self.assertEqual(problems, [])
                self.assertTrue(
                    any(
                        "secrets=['GITHUB_TOKEN']" in line
                        for line in summary
                    ),
                    summary,
                )
                problems = self.docker_with_step(
                    "      - run: echo hi\n"
                    "        env:\n"
                    f"          GH_TOKEN: {expr}\n"
                )
                self.assertTrue(
                    any("no credentials" in p for p in problems), problems
                )

    def test_js_publish_with_global_options_fails(self):
        # Global options between the tool and `publish` are the same
        # command; benign run/build forms must not be flagged.
        for run in (
            "npm --prefix web publish",
            "pnpm --filter pkg publish",
            "npm --workspace=pkg publish",
            "npm -w pkg publish",
            "pnpm -r publish",
            "yarn --cwd pkg npm publish",
            "yarn workspace pkg npm publish",
            "npm --prefix web run publish",
            "pnpm --filter pkg run deploy",
        ):
            with self.subTest(run=run):
                problems = self.docker_with_step(f"      - run: {run}\n")
                self.assertTrue(problems)
        for run in (
            "npm --prefix web run build",
            "pnpm --filter pkg run test",
            "npm --prefix web ci",
            "yarn --cwd pkg build",
        ):
            with self.subTest(run=run):
                problems = self.docker_with_step(f"      - run: {run}\n")
                self.assertEqual(problems, [])


    # --- Rule 4 hardening: audit gate must not be silently skipped
    # or failure-swallowing (finding f1-close-audit-ci-pack::f1). ---

    def test_audit_job_if_false_fails(self):
        bad = GOOD_CI.replace(
            "  audit-api:\n    name:",
            "  audit-api:\n    if: false\n    name:",
        )
        self.assertNotEqual(bad, GOOD_CI)
        problems = self.run_guard(self.good_tree(**{"ci-quality.yml": bad}))
        self.assertTrue(
            any("audit-api job has if" in p for p in problems), problems
        )

    def test_audit_gate_step_if_fails(self):
        for cond in ("false", "always()", "${{ github.ref == 'refs/heads/main' }}"):
            with self.subTest(cond=cond):
                bad = GOOD_CI.replace(
                    "      - name: Run audit:api\n",
                    f"      - name: Run audit:api\n        if: {cond}\n",
                )
                self.assertNotEqual(bad, GOOD_CI)
                problems = self.run_guard(
                    self.good_tree(**{"ci-quality.yml": bad})
                )
                self.assertTrue(
                    any("audit-api gate step" in p and "if" in p
                        for p in problems),
                    problems,
                )

    def test_audit_run_failure_swallowing_suffixes_fail(self):
        for suffix in (" || true", "; true", " || echo softened",
                       " || exit 0", " --silent"):
            with self.subTest(suffix=suffix):
                bad = GOOD_CI.replace(
                    "run: npm run audit:api",
                    f"run: npm run audit:api{suffix}",
                )
                self.assertNotEqual(bad, GOOD_CI)
                problems = self.run_guard(
                    self.good_tree(**{"ci-quality.yml": bad})
                )
                self.assertTrue(
                    any("audit-api gate step run must be exactly" in p
                        and suffix.strip() in p for p in problems),
                    problems,
                )

    def test_audit_pull_request_narrowing_filters_fail(self):
        variants = {
            "types": "    types: [closed]\n",
            "branches": "    branches: ['no-such-branch']\n",
            "branches-ignore": "    branches-ignore: ['main']\n",
            "paths": "    paths: ['web/**']\n",
            "paths-ignore": "    paths-ignore: ['web/**']\n",
        }
        for key, line in variants.items():
            with self.subTest(key=key):
                bad = GOOD_CI.replace(
                    "  pull_request:\n", "  pull_request:\n" + line
                )
                self.assertNotEqual(bad, GOOD_CI)
                problems = self.run_guard(
                    self.good_tree(**{"ci-quality.yml": bad})
                )
                self.assertTrue(
                    any(f"pull_request {key} filter" in p
                        for p in problems),
                    problems,
                )

    def test_audit_push_branches_ignore_fails(self):
        bad = GOOD_CI.replace(
            "    branches: ['main']\n  pull_request:",
            "    branches: ['main']\n"
            "    branches-ignore: ['main']\n  pull_request:",
        )
        self.assertNotEqual(bad, GOOD_CI)
        problems = self.run_guard(self.good_tree(**{"ci-quality.yml": bad}))
        self.assertTrue(
            any("push branches-ignore filter" in p for p in problems),
            problems,
        )

    def test_audit_pipefail_tee_form_and_summary_step_pass(self):
        # The exact form ci-quality.yml ships must stay green,
        # including the summary step's if: always().
        ok = GOOD_CI.replace(
            "        run: npm run audit:api\n",
            "        shell: bash\n"
            "        run: |\n"
            "          set -o pipefail\n"
            '          npm run audit:api 2>&1 | tee '
            '"$RUNNER_TEMP/audit-api.log"\n'
            "      - name: Summarize audit:api result\n"
            "        if: always()\n"
            "        run: echo '## audit:api'\n",
        )
        self.assertNotEqual(ok, GOOD_CI)
        self.assertEqual(
            self.run_guard(self.good_tree(**{"ci-quality.yml": ok})), []
        )
        # But a summary step gated on anything else, or a setup step
        # with an if, is not tolerated.
        bad = ok.replace("        if: always()\n", "        if: false\n")
        problems = self.run_guard(self.good_tree(**{"ci-quality.yml": bad}))
        self.assertTrue(
            any("audit-api step" in p and "if condition" in p
                for p in problems),
            problems,
        )

    def test_audit_package_json_script_must_not_be_noop(self):
        def run_with_package(package_text):
            with tempfile.TemporaryDirectory() as tmp:
                wf = Path(tmp) / ".github" / "workflows"
                wf.mkdir(parents=True)
                for name, content in self.good_tree().items():
                    (wf / name).write_text(content, encoding="utf-8")
                if package_text is not None:
                    pkg = Path(tmp) / "web" / "frontend" / "package.json"
                    pkg.parent.mkdir(parents=True)
                    pkg.write_text(package_text, encoding="utf-8")
                problems, summary = check_f1.check_workflows(str(wf))
                return problems, summary

        good = ('{"scripts": {"audit:api": '
                '"node tests/api-contract.mjs --strict"}}')
        problems, summary = run_with_package(good)
        self.assertEqual(problems, [])
        self.assertTrue(any("covered" in s for s in summary), summary)

        for noop in ('{"scripts": {"audit:api": "echo ok"}}',
                     '{"scripts": {}}',
                     'not json'):
            with self.subTest(package=noop):
                problems, _ = run_with_package(noop)
                self.assertTrue(
                    any("package.json" in p for p in problems), problems
                )

        # Absent package.json (workflow-only overlay): pass, but the
        # summary must declare the surface not covered.
        problems, summary = run_with_package(None)
        self.assertEqual(problems, [])
        self.assertTrue(
            any("NOT covered" in s for s in summary), summary
        )


if __name__ == "__main__":
    unittest.main()
