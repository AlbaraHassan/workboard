"""Runs the backend tests a change touches, without pytest, and reports only what the change broke.

Usage, from anywhere inside the repository:
    api/.venv/bin/python check.py [--base REF] [--json] [module or test file ...]

With no modules it picks the test modules of the files changed since the base.
The base is HEAD while the tree has uncommitted changes, else the commit before HEAD.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

RUNNER = Path(__file__).with_name("runner.py")
CACHE = Path.home() / ".cache" / "workboard" / "check"
KEPT_BASES = 9


def git(*args: str, cwd: Path) -> str:
    return subprocess.run(
        ["git", *args], cwd=cwd, capture_output=True, text=True, check=True
    ).stdout


def changed_files(root: Path, base: str) -> list[str]:
    tracked = git("diff", "--name-only", base, "--", "api/app", cwd=root).split("\n")
    untracked = git(
        "ls-files", "--others", "--exclude-standard", "--", "api/app", cwd=root
    ).split("\n")
    return sorted({name for name in tracked + untracked if name.endswith(".py")})


def module_of(api: Path, path: Path) -> str:
    return ".".join(path.resolve().relative_to(api).with_suffix("").parts)


def modules_for(api: Path, files: list[str]) -> list[str]:
    tests = api / "app" / "tests"
    found: set[str] = set()
    for name in files:
        path = api.parent / name
        if not path.exists():
            continue
        if tests in path.parents:
            if path.name.startswith("test_"):
                found.add(module_of(api, path))
            continue
        for pattern in (f"test_{path.stem}.py", f"test_{path.stem}_*.py"):
            found.update(module_of(api, hit) for hit in tests.rglob(pattern))
    return sorted(found)


def named_modules(api: Path, names: list[str]) -> list[str]:
    out = []
    for name in names:
        if name.endswith(".py") or "/" in name:
            hits = [p for p in (Path(name), api / name, api.parent / name) if p.exists()]
            if not hits:
                raise SystemExit(f"No such test file: {name}")
            out.append(module_of(api, hits[0]))
        else:
            out.append(name)
    return out


def base_tree(root: Path, sha: str) -> Path:
    """The base commit's api folder, exported once and kept."""
    home = CACHE / root.name / sha
    api = home / "api"
    if not api.exists():
        home.mkdir(parents=True, exist_ok=True)
        archive = subprocess.Popen(
            ["git", "archive", sha, "api"], cwd=root, stdout=subprocess.PIPE
        )
        subprocess.run(["tar", "-x", "-C", str(home)], stdin=archive.stdout, check=True)
        archive.wait()
        env_file = root / "api" / ".env"
        if env_file.exists():
            (api / ".env").symlink_to(env_file)
    home.touch()
    kept = sorted((CACHE / root.name).iterdir(), key=lambda p: p.stat().st_mtime)
    for old in kept[:-KEPT_BASES]:
        shutil.rmtree(old, ignore_errors=True)
    return api


def start(python: Path, cwd: Path, out: Path, modules: list[str]):
    return subprocess.Popen(
        [str(python), str(RUNNER), str(out), *modules],
        cwd=cwd,
        env={**os.environ, "PYTHONPATH": str(cwd)},
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def base_results(python: Path, api: Path, home: Path, modules: list[str]):
    """Starts the base's run of the same modules in the same order, unless it is kept."""
    kept = home / "results"
    kept.mkdir(exist_ok=True)
    known = [m for m in modules if (api / Path(*m.split("."))).with_suffix(".py").exists()]
    name = hashlib.sha1("\n".join(known).encode()).hexdigest()[:16]
    out = kept / f"{name}.json"
    pending = None
    if known and not out.exists():
        pending = start(python, api, out, known)

    def collect() -> dict:
        if pending is not None and pending.wait() != 0:
            out.unlink(missing_ok=True)
            raise RuntimeError("The run on the base did not finish.")
        return json.loads(out.read_text()) if out.exists() else {}

    return collect


def stop(as_json: bool, reason: str) -> int:
    print(json.dumps({"error": reason}) if as_json else reason)
    return 2


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--base")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("modules", nargs="*")
    args = parser.parse_args()

    root = Path(git("rev-parse", "--show-toplevel", cwd=Path.cwd()).strip())
    api = root / "api"
    python = api / ".venv" / "bin" / "python"
    if not python.exists():
        return stop(args.json, f"No virtualenv at {python}")

    is_dirty = bool(git("status", "--porcelain", "--", "api", cwd=root).strip())
    base = args.base or ("HEAD" if is_dirty else "HEAD~1")
    sha = git("rev-parse", "--short=12", base, cwd=root).strip()
    files = changed_files(root, sha)
    modules = named_modules(api, args.modules) if args.modules else modules_for(api, files)
    if not modules:
        return stop(
            args.json,
            f"No test modules found for the {len(files)} file(s) changed since {base} ({sha}). "
            "Name the modules or test files to run.",
        )

    base_api = base_tree(root, sha)
    collect_base = base_results(python, base_api, base_api.parent, modules)
    out = Path(tempfile.mkstemp(suffix=".json")[1])
    exit_code = start(python, api, out, modules).wait()
    now = json.loads(out.read_text() or "{}")
    if exit_code != 0 or not now:
        return stop(
            args.json,
            f"The test run did not finish (exit {exit_code}, {len(now)} results). "
            "Nothing can be said about this change.",
        )
    try:
        then = collect_base()
    except RuntimeError as error:
        return stop(args.json, str(error))

    def failed(result: str | None) -> bool:
        return bool(result) and result.startswith("FAIL")

    new = sorted(k for k, v in now.items() if failed(v) and not failed(then.get(k)))
    fixed = sorted(k for k, v in now.items() if not failed(v) and failed(then.get(k)))
    report = {
        "base": f"{base} ({sha})",
        "modules": modules,
        "run": len(now),
        "failed": sum(failed(v) for v in now.values()),
        "added": sum(k not in then for k in now),
        "newFailures": [f"{k}: {now[k][5:]}" for k in new],
        "fixed": fixed,
    }
    if args.json:
        print(json.dumps(report))
    else:
        print(f"Base: {report['base']}")
        print(f"Modules ({len(modules)}):")
        for module in modules:
            print(f"  {module}")
        print(
            f"{report['run']} run, {report['failed']} failed, "
            f"{report['added']} new tests, {len(fixed)} fixed"
        )
        print(f"New failures: {len(new)}")
        for line in report["newFailures"]:
            print(f"  {line}")
    return 1 if new else 0


if __name__ == "__main__":
    sys.exit(main())
