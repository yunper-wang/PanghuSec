#!/usr/bin/env python3
"""Unit tests for scripts/check_f1.py (F1 guard, #898/#931 f2).

Run: python3 -m unittest discover -s scripts -p 'test_check_f1.py' -v
Fixtures are minimal workflow trees in a temp dir; the real tree is
checked by the f1-guard job itself, not here.
"""

import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_f1

GOOD_DOCKER = """\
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

GOOD_CI = """\
name: CI fast gate
on:
  pull_request:
  push:
    branches: ['main']
permissions:
  contents: read
jobs:
  f1-guard:
    name: F1 guard (no auto-publish)
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v4
      - run: python3 scripts/check_f1.py --workflows .github/workflows
      - run: python3 -m unittest discover -s scripts -p 'test_check_f1.py' -v
  gate:
    name: CI fast gate
    if: always()
    needs: [f1-guard]
    runs-on: ubuntu-latest
    steps:
      - env:
          R_F1_GUARD: ${{ needs.f1-guard.result }}
        run: |
          for pair in "f1-guard=$R_F1_GUARD"; do echo "$pair"; done
"""


class CheckF1Test(unittest.TestCase):
    def run_guard(self, docker=GOOD_DOCKER, ci=GOOD_CI, extra=None):
        with tempfile.TemporaryDirectory() as td:
            wf = Path(td)
            if docker is not None:
                (wf / "docker-publish.yml").write_text(docker)
            if ci is not None:
                (wf / "ci-fast.yml").write_text(ci)
            for name, text in (extra or {}).items():
                (wf / name).write_text(text)
            return check_f1.check_workflows(wf)

    def test_good_tree_passes(self):
        self.assertEqual(self.run_guard(), [])

    def test_push_true_on_push_trigger_fails(self):
        bad = GOOD_DOCKER.replace("push: false", "push: true")
        problems = self.run_guard(docker=bad)
        self.assertTrue(any("F1 regression" in p for p in problems), problems)

    def test_login_action_on_push_fails(self):
        bad = GOOD_DOCKER.replace(
            "      - uses: docker/build-push-action@v6",
            "      - uses: docker/login-action@v3\n"
            "      - uses: docker/build-push-action@v6",
        )
        problems = self.run_guard(docker=bad)
        self.assertTrue(any("registry login" in p for p in problems), problems)

    def test_docker_push_run_step_fails(self):
        bad = GOOD_DOCKER + "      - run: docker push ghcr.io/x/y:latest\n"
        problems = self.run_guard(docker=bad)
        self.assertTrue(any("pushes an image" in p for p in problems), problems)

    def test_tag_trigger_fails(self):
        bad = GOOD_DOCKER.replace(
            "  push:\n    branches: ['main']",
            "  push:\n    branches: ['main']\n    tags: ['v*.*.*']",
        )
        problems = self.run_guard(docker=bad)
        self.assertTrue(any("tag trigger" in p for p in problems), problems)

    def test_packages_write_and_secret_fail(self):
        bad = GOOD_DOCKER.replace(
            "permissions:\n  contents: read",
            "permissions:\n  contents: read\n  packages: write",
        ).replace("tags: panghusec:slim-ci",
                  "tags: panghusec:slim-ci\n          password: ${{ secrets.GITHUB_TOKEN }}")
        problems = self.run_guard(docker=bad)
        self.assertTrue(any("packages: write" in p for p in problems), problems)
        self.assertTrue(any("secrets" in p for p in problems), problems)

    def test_publish_job_with_dispatch_and_environment_passes(self):
        ok = GOOD_DOCKER.replace(
            "jobs:\n  build:",
            "jobs:\n  publish:\n"
            "    if: github.event_name == 'workflow_dispatch'\n"
            "    environment: publish-approval\n"
            "    runs-on: ubuntu-latest\n"
            "    steps:\n"
            "      - uses: docker/login-action@v3\n"
            "      - uses: docker/build-push-action@v6\n"
            "        with:\n          push: true\n"
            "  build:",
        )
        self.assertEqual(self.run_guard(docker=ok), [])

    def test_publish_job_dispatch_without_environment_fails(self):
        bad = GOOD_DOCKER.replace(
            "jobs:\n  build:",
            "jobs:\n  publish:\n"
            "    if: github.event_name == 'workflow_dispatch'\n"
            "    runs-on: ubuntu-latest\n"
            "    steps:\n"
            "      - run: docker push ghcr.io/x/y:latest\n"
            "  build:",
        )
        problems = self.run_guard(docker=bad)
        self.assertTrue(any("environment approval" in p for p in problems), problems)

    def test_publish_moved_to_new_workflow_fails(self):
        sneaky = (
            "name: sneaky\non:\n  push:\n    branches: ['main']\n"
            "permissions:\n  contents: read\njobs:\n  p:\n"
            "    runs-on: ubuntu-latest\n    steps:\n"
            "      - run: docker push ghcr.io/x/y:latest\n"
        )
        problems = self.run_guard(extra={"sneaky.yml": sneaky})
        self.assertTrue(any("sneaky.yml" in p for p in problems), problems)

    def test_guard_job_deleted_fails(self):
        bad = GOOD_CI.split("  gate:")[0].replace("  f1-guard:", "  other:")
        bad += "  gate:\n    needs: [other]\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n"
        problems = self.run_guard(ci=bad)
        self.assertTrue(any("f1-guard job missing" in p for p in problems), problems)

    def test_guard_softened_fails(self):
        for mutated in (
            GOOD_CI.replace("  f1-guard:\n", "  f1-guard:\n    if: false\n"),
            GOOD_CI.replace("  f1-guard:\n", "  f1-guard:\n    continue-on-error: true\n"),
            GOOD_CI.replace(
                "run: python3 scripts/check_f1.py --workflows .github/workflows",
                "run: python3 scripts/check_f1.py --workflows .github/workflows || true",
            ),
            GOOD_CI.replace("needs: [f1-guard]", "needs: []"),
        ):
            problems = self.run_guard(ci=mutated)
            self.assertTrue(problems, mutated)

    def test_missing_files_fail_closed(self):
        self.assertTrue(self.run_guard(docker=None))
        self.assertTrue(self.run_guard(ci=None))


if __name__ == "__main__":
    unittest.main()
