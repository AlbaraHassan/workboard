"""Merges two branches without a checkout and reports the tests that fail only with both in.

Usage, from anywhere inside the repository:
    api/.venv/bin/python merge_check.py [--no-fetch] BRANCH_A BRANCH_B

Runs the test modules of the files either branch changed, on each head and on the merge.
Prints one JSON line: the conflicted files, or the failures that neither head has alone.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

from check import base_results, base_tree, git, modules_for


def stop(reason: str) -> int:
    print(json.dumps({"error": reason}))
    return 2


def resolve(root: Path, ref: str) -> str:
    for name in (f"origin/{ref}", ref):
        found = subprocess.run(
            ["git", "rev-parse", "--verify", "--quiet", f"{name}^{{commit}}"],
            cwd=root,
            capture_output=True,
            text=True,
        )
        if found.returncode == 0:
            return found.stdout.strip()
    return ""


def failed(result: str | None) -> bool:
    return bool(result) and result.startswith("FAIL")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--no-fetch", action="store_true")
    parser.add_argument("a")
    parser.add_argument("b")
    args = parser.parse_args()

    root = Path(git("rev-parse", "--show-toplevel", cwd=Path.cwd()).strip())
    python = root / "api" / ".venv" / "bin" / "python"
    if not python.exists():
        return stop(f"No virtualenv at {python}")
    if not args.no_fetch:
        subprocess.run(
            ["git", "fetch", "--quiet", "origin", args.a, args.b], cwd=root, capture_output=True
        )
    sha_a, sha_b = resolve(root, args.a), resolve(root, args.b)
    if not sha_a or not sha_b:
        missing = args.b if sha_a else args.a
        return stop(f"No branch or commit named {missing} here.")

    merged = subprocess.run(
        ["git", "merge-tree", "--write-tree", "--name-only", "--no-messages", sha_a, sha_b],
        cwd=root,
        capture_output=True,
        text=True,
    )
    lines = [line for line in merged.stdout.split("\n") if line]
    if merged.returncode == 1:
        print(json.dumps({"conflicts": sorted(set(lines[1:]))}))
        return 1
    if merged.returncode != 0 or not lines:
        return stop((merged.stderr.strip().split("\n") or ["The merge could not be tried."])[-1])
    tree = lines[0]

    base = git("merge-base", sha_a, sha_b, cwd=root).strip()
    names = git("diff", "--name-only", base, tree, "--", "api/app", cwd=root).split("\n")
    files = sorted(name for name in names if name.endswith(".py"))
    merged_api = base_tree(root, tree)
    modules = modules_for(merged_api, files)
    if not modules:
        return stop(f"The {len(files)} file(s) the two branches change have no test modules.")

    collects = [
        base_results(python, api, api.parent, modules)
        for api in (merged_api, base_tree(root, sha_a[:12]), base_tree(root, sha_b[:12]))
    ]
    try:
        both, only_a, only_b = (collect() for collect in collects)
    except RuntimeError:
        return stop("A test run did not finish. Nothing can be said about this merge.")
    if not both:
        return stop("The run on the merge gave no results.")

    new = sorted(
        key
        for key, result in both.items()
        if failed(result) and not failed(only_a.get(key)) and not failed(only_b.get(key))
    )
    print(
        json.dumps(
            {
                "conflicts": [],
                "modules": modules,
                "run": len(both),
                "failed": sum(failed(result) for result in both.values()),
                "newFailures": [f"{key}: {both[key][5:]}" for key in new],
            }
        )
    )
    return 1 if new else 0


if __name__ == "__main__":
    sys.exit(main())
