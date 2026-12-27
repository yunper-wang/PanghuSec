#!/usr/bin/env python3
"""M0 structural validator: single in-repo source of truth.

Complements check_f1.py (publish triggers + audit/guard wiring) with the
remaining M0 structure checks. Self-contained: no absolute paths, no
delegation shim to files outside the repository. Where the two disagree,
the stricter verdict wins -- this validator simply runs check_f1's rules
plus its own and fails if either fails.

Usage: python3 scripts/validate_m0.py [--root .]
Exit code 0 = pass, 1 = at least one problem (printed one per line).
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_f1  # noqa: E402

REQUIRED_FILES = [
    "LICENSE",
    "NOTICE",
    "scripts/check_f1.py",
    "scripts/test_check_f1.py",
    "scripts/validate_m0.py",
    ".github/workflows/ci-quality.yml",
    ".github/workflows/release.yml",
    "web/frontend/package.json",
]


def validate(root: Path) -> list[str]:
    problems: list[str] = []
    for rel in REQUIRED_FILES:
        path = root / rel
        if not path.is_file():
            problems.append(f"missing required file {rel} (fail-closed)")
        elif path.stat().st_size == 0:
            problems.append(f"required file {rel} is empty (fail-closed)")
    problems.extend(
        check_f1.validate(root / ".github" / "workflows", root))
    return problems


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--root", default=".")
    args = parser.parse_args(argv)
    problems = validate(Path(args.root))
    if problems:
        for problem in problems:
            print(f"FAIL {problem}")
        print(f"validate_m0: {len(problems)} problem(s)")
        return 1
    print("validate_m0: OK (M0 structure + F1 guard + audit wiring)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
