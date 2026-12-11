#!/usr/bin/env python3
"""vault_search: find notes in an Obsidian vault for the Workboard pane and its vault tool.

Standard library only. The last stdout line is JSON; an error is {"error": "..."} with exit 2.

    search  --vault=P --query=Q --project=C [--limit=8] [--all] [--private=X ...] [--hide=PATH ...]
    recent  --vault=P --project=C [--limit=30] [--all] [--private=X ...] [--hide=PATH ...]
    resolve --vault=P --name=N
    hypotheses --vault=P --project=C [--all] [--private=X ...] [--hide=PATH ...]
    selftest

Without --all, notes kept from the current project are left out: everything under
Projects/<X>/ of a --private project other than C, every --hide path, and every note
tagged private outside its own project. With --all they stay, flagged isPrivate.
A hypothesis's origin is the first [[Projects/<x>/...]] link under its ## Origin, lowercased;
without --all it is blank when it names a --private project other than C.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time

SKIP_DIRS = {".obsidian", ".trash", ".git", "_meta"}
MOST_BYTES = 200 * 1024
BODY_HITS_MOST = 3
SNIPPET = 200
TYPE_BY_FOLDER = {
    "00-inbox": "fleeting",
    "permanent": "permanent",
    "literature": "literature",
    "hypotheses": "hypothesis",
    "projects": "project",
    "_archive": "archive",
}


class Failed(Exception):
    pass


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise Failed(message)


def front(text: str) -> tuple[dict, str]:
    if not text.startswith("---"):
        return {}, text
    lines = text.split("\n")
    if lines[0].strip() != "---":
        return {}, text
    meta: dict = {}
    key = ""
    for at in range(1, len(lines)):
        line = lines[at]
        if line.strip() == "---":
            return meta, "\n".join(lines[at + 1 :])
        pair = re.match(r"^([A-Za-z_][\w-]*):\s*(.*)$", line)
        if pair:
            key = pair.group(1)
            meta[key] = pair.group(2).strip()
        elif key and re.match(r"^\s*-\s+", line):
            meta[key] = (meta.get(key, "") + "," + re.sub(r"^\s*-\s+", "", line)).lstrip(",")
    return {}, text


def tags_of(meta: dict) -> list[str]:
    raw = meta.get("tags", "").strip().strip("[]")
    return [one.strip().strip("\"'").lstrip("#").lower() for one in raw.split(",") if one.strip()]


def unquote(value: str) -> str:
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        return value[1:-1]
    return value


def notes(vault: str):
    for root, dirs, files in os.walk(vault, followlinks=False):
        dirs[:] = sorted(
            d for d in dirs if d not in SKIP_DIRS and not os.path.islink(os.path.join(root, d))
        )
        for name in sorted(files):
            if not name.lower().endswith(".md"):
                continue
            full = os.path.join(root, name)
            if os.path.islink(full):
                continue
            try:
                with open(full, "rb") as handle:
                    text = handle.read(MOST_BYTES).decode("utf-8", errors="replace")
                mtime = os.path.getmtime(full)
            except OSError:
                continue
            rel = os.path.relpath(full, vault).replace(os.sep, "/")
            meta, body = front(text)
            h1 = next((line[2:].strip() for line in body.split("\n") if line.startswith("# ")), "")
            parts = rel.split("/")
            project = parts[1].lower() if len(parts) > 2 and parts[0].lower() == "projects" else ""
            kind = unquote(meta.get("type", "")) or TYPE_BY_FOLDER.get(parts[0].lower() if len(parts) > 1 else "", "note")
            yield {
                "path": rel,
                "project": project,
                "type": kind,
                "title": unquote(meta.get("title", "")) or h1 or os.path.splitext(name)[0],
                "tags": tags_of(meta),
                "stem": os.path.splitext(name)[0],
                "h1": h1,
                "body": body,
                "mtime": int(mtime * 1000),
            }


def is_private(note: dict, current: str, private: list[str], hide: list[str]) -> bool:
    owner = note["project"]
    current = current.lower()
    if owner and owner != current and owner in private:
        return True
    if note["path"].lower() in [one.lower() for one in hide]:
        return True
    return "private" in note["tags"] and owner != current


def terms_of(query: str) -> list[str]:
    seen: list[str] = []
    for one in re.findall(r"[\w-]+", query.lower()):
        if len(one) >= 2 and one not in seen:
            seen.append(one)
    return seen


def score(note: dict, terms: list[str]) -> float:
    name = f"{note['stem']} {note['title']} {note['h1']}".lower()
    body = note["body"].lower()
    total = 0.0
    found = 0
    for term in terms:
        hit = False
        if term in name:
            total += 5
            hit = True
        if any(term in tag for tag in note["tags"]):
            total += 3
            hit = True
        count = min(body.count(term), BODY_HITS_MOST)
        if count:
            total += count
            hit = True
        found += 1 if hit else 0
    if total and len(terms) > 1 and found == len(terms):
        total += 3
    top = note["path"].split("/")[0].lower()
    if top == "permanent":
        total *= 1.2
    if top == "_archive":
        total *= 0.5
    return round(total, 2)


def snippet(body: str, terms: list[str]) -> str:
    flat = re.sub(r"\s+", " ", body).strip()
    low = flat.lower()
    hits = [low.find(term) for term in terms if low.find(term) >= 0]
    start = max(0, min(hits) - SNIPPET // 3) if hits else 0
    cut = flat[start : start + SNIPPET]
    return ("…" if start > 0 else "") + cut + ("…" if start + SNIPPET < len(flat) else "")


def shown(note: dict, current: str, private: list[str], hide: list[str], terms: list[str], points: float) -> dict:
    return {
        "path": note["path"],
        "project": note["project"],
        "type": note["type"],
        "title": note["title"],
        "tags": note["tags"],
        "snippet": snippet(note["body"], terms),
        "score": points,
        "mtime": note["mtime"],
        "isPrivate": is_private(note, current, private, hide),
    }


def search(args) -> dict:
    terms = terms_of(args.query)
    if not terms:
        raise Failed("Give a few keywords to search for.")
    found, scanned = [], 0
    for note in notes(args.vault):
        scanned += 1
        points = score(note, terms)
        if points <= 0:
            continue
        one = shown(note, args.project, args.private, args.hide, terms, points)
        if one["isPrivate"] and not args.all:
            continue
        found.append(one)
    found.sort(key=lambda one: (-one["score"], -one["mtime"], one["path"]))
    return {"matches": found[: args.limit], "scanned": scanned}


def recent(args) -> dict:
    found, scanned = [], 0
    for note in notes(args.vault):
        scanned += 1
        one = shown(note, args.project, args.private, args.hide, [], 0)
        if one["isPrivate"] and not args.all:
            continue
        found.append(one)
    found.sort(key=lambda one: (-one["mtime"], one["path"]))
    return {"matches": found[: args.limit], "scanned": scanned}


def resolve(args) -> dict:
    name = args.name.strip().strip("[]").split("|", 1)[0].split("#", 1)[0].strip().lower()
    name = re.sub(r"\.md$", "", name).strip("/")
    if not name:
        raise Failed("Give a note name or path to resolve.")
    hits, scanned = [], 0
    for note in notes(args.vault):
        scanned += 1
        rel = re.sub(r"\.md$", "", note["path"].lower())
        if ("/" in name and (rel == name or rel.endswith("/" + name))) or ("/" not in name and note["stem"].lower() == name):
            hits.append(note["path"])
    hits.sort(key=lambda one: (one.count("/"), one))
    return {"path": hits[0] if hits else "", "matches": hits, "scanned": scanned}


TEST_STATES = ("passed", "failed", "inconclusive", "waiting")
LABEL = re.compile(r"^- \*\*([^*]+):\*\*\s*(.*)$")
ORIGIN = re.compile(r"\[\[Projects/([^/\]|#]+)/", re.I)


def section(body: str, heading: str) -> list[str]:
    lines = body.split("\n")
    at = next((i for i, line in enumerate(lines) if line.rstrip() == heading), -1)
    if at < 0:
        return []
    end = next((i for i in range(at + 1, len(lines)) if lines[i].startswith("## ")), len(lines))
    return lines[at + 1 : end]


def labels(lines: list[str]) -> dict:
    found: dict = {}
    for line in lines:
        one = LABEL.match(line)
        if one and one.group(1) not in found:
            found[one.group(1)] = one.group(2).strip()
    return found


def test_of(body: str) -> dict:
    found = labels(section(body, "## Evidence and grading"))
    status = found.get("Test status", "")
    if status not in TEST_STATES:
        return {"status": "", "ranAt": "", "result": "", "waitingOn": ""}
    return {"status": status, "ranAt": found.get("Last run", ""), "result": found.get("Result", ""), "waitingOn": found.get("Waiting on", "")}


def origin_of(body: str) -> str:
    one = ORIGIN.search("\n".join(section(body, "## Origin")))
    return one.group(1).lower() if one else ""


def hypotheses(args) -> dict:
    folder = os.path.join(args.vault, "Hypotheses")
    found = []
    names = sorted(os.listdir(folder)) if os.path.isdir(folder) and not os.path.islink(folder) else []
    for name in names:
        full = os.path.join(folder, name)
        if not name.endswith(".md") or name.startswith("00-") or os.path.islink(full) or not os.path.isfile(full):
            continue
        try:
            with open(full, "rb") as handle:
                text = handle.read(MOST_BYTES).decode("utf-8", errors="replace")
            mtime = os.path.getmtime(full)
        except OSError:
            continue
        meta, body = front(text)
        rel = f"Hypotheses/{name}"
        note = {"path": rel, "project": "", "tags": tags_of(meta)}
        threshold = labels(section(body, "## Pre-registration")).get("Threshold", "")
        origin = origin_of(body)
        if not args.all and origin in args.private and origin != args.project.lower():
            origin = ""
        found.append(
            {
                "path": rel,
                "claim": next((line[2:].strip() for line in body.split("\n") if line.startswith("# ")), "") or os.path.splitext(name)[0],
                "status": unquote(meta.get("status", "")),
                "grade": unquote(meta.get("grade", "")),
                "target": unquote(meta.get("target_grade", "")),
                "created": unquote(meta.get("created", "")),
                "origin": origin,
                "tags": note["tags"],
                "threshold": "" if re.match(r"^<[^<>]*>$", threshold) else threshold,
                "test": test_of(body),
                "hasExperiment": any(re.search(r"\[\[[^\]\n]+\]\]", line) for line in section(body, "## Experiment")),
                "hasBaseline": re.search(r"\bbaseline\b", body, re.I) is not None,
                "mtime": int(mtime * 1000),
                "isPrivate": is_private(note, args.project, args.private, args.hide),
            }
        )
    shown = [one for one in found if args.all or not one["isPrivate"]]
    shown.sort(key=lambda one: (one["status"] != "hypothesis", -one["mtime"], one["path"]))
    return {"hypotheses": shown, "scanned": len(found)}


def selftest(_args) -> dict:
    import tempfile
    import unittest

    class VaultSearch(unittest.TestCase):
        def setUp(self):
            self.tmp = tempfile.TemporaryDirectory()
            self.vault = os.path.join(self.tmp.name, "vault")
            self.outside = os.path.join(self.tmp.name, "outside")
            files = {
                "Permanent/caching-needs-single-flight.md": "---\ntags: [caching, digest]\ntype: permanent\nstatus: hypothesis\n---\n\n# A cache miss storm needs a single-flight guard\n\nOne request fills the cache.\n",
                "Projects/alpha/progress-log.md": "---\ntitle: \"alpha: progress log\"\ntags: [alpha, progress-log]\ntype: progress-log\n---\n\n## 2026-01-01: cache work\n- added caching to the importer\n",
                "Projects/secret/session-handoff-2026-01-01-cache.md": "---\ntitle: \"secret: handoff\"\ntags: [secret, handoff]\ntype: handoff\n---\n\nThe client cache is slow.\n",
                "00-Inbox/2026-01-01-cache-idea.md": "cache idea from the secret client\n",
                "00-Inbox/2026-01-02-tagged.md": "---\ntags: [private]\n---\n\ncache tagged private\n",
                "00-Inbox/2026-01-03-block.md": "---\ntags:\n  - notes\n  - private\n---\n\ncache block tagged\n",
                "projects/Secret/other.md": "cache in a case alias\n",
                "_Archive/old-cache.md": "# Old cache notes\n\ncache cache cache\n",
                "Hypotheses/00-INDEX.md": "# Hypotheses\n\n## Open\n",
                "Hypotheses/a-cache-halves-p99.md": "---\nstatus: hypothesis\ngrade: suggested\ntarget_grade: tested\ntype: hypothesis\ntags: [caching, hypothesis]\ncreated: 2026-12-01\n---\n\n# A cache halves p99\n\n## Pre-registration\n- **Test:** replay traffic with and without it\n- **Threshold:** p99 at most half the baseline\n\n## Experiment\n- [[Projects/alpha/replay]]: the run\n\n## Evidence and grading\n- **Test status:** waiting\n- **Last run:** 2026-12-02\n- **Waiting on:** staging access\n- **Runs:**\n  - 2026-12-02 waiting: on staging access\n\n## Verdict\nStill open.\n",
                "Hypotheses/untested-claim.md": "---\nstatus: hypothesis\ngrade: suggested\ntarget_grade: tested\ntype: hypothesis\ntags: [x, hypothesis]\n---\n\n# An untested claim\n\n## Origin\n[[Permanent/x]], from [[Projects/Alpha/00-INDEX]].\n\n## Pre-registration\n- **Threshold:** <fill in>\n\n## Experiment\nNot yet planned.\n\n## Evidence and grading\nNot yet run.\n\n## Verdict\nStill open.\n",
                "Hypotheses/from-secret.md": "---\nstatus: hypothesis\ntags: [hypothesis]\n---\n\n# A claim from a kept project\n\n## Origin\n[[Projects/Secret/00-INDEX]]: seen there.\n",
                "Hypotheses/mine-only.md": "---\nstatus: hypothesis\ntags: [hypothesis, private]\n---\n\n# A private claim\n",
                "Hypotheses/nested/deep.md": "---\nstatus: hypothesis\n---\n\n# Too deep\n",
                "_Archive/Hypotheses/gone.md": "---\nstatus: refuted\n---\n\n# Archived claim\n",
                ".obsidian/cache.md": "cache\n",
                ".trash/cache.md": "cache\n",
                "_meta/cache.md": "cache\n",
            }
            for rel, text in files.items():
                path = os.path.join(self.vault, rel)
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, "w") as handle:
                    handle.write(text)
            os.makedirs(self.outside)
            with open(os.path.join(self.outside, "cache-out.md"), "w") as handle:
                handle.write("# cache outside\n")
            os.symlink(self.outside, os.path.join(self.vault, "linked"))
            os.symlink(os.path.join(self.outside, "cache-out.md"), os.path.join(self.vault, "cache-link.md"))

        def tearDown(self):
            self.tmp.cleanup()

        def args(self, **over):
            base = {"vault": self.vault, "query": "cache", "project": "alpha", "limit": 20, "all": False, "private": ["secret"], "hide": ["00-Inbox/2026-01-01-cache-idea.md"], "name": ""}
            base.update(over)
            return argparse.Namespace(**base)

        def paths(self, answer):
            return [one["path"] for one in answer["matches"]]

        def test_ranking_and_ignored(self):
            found = self.paths(search(self.args(query="cache single flight")))
            self.assertEqual(found[0], "Permanent/caching-needs-single-flight.md")
            self.assertFalse(any(p.startswith((".obsidian", ".trash", "_meta", "linked")) for p in found))
            self.assertNotIn("cache-link.md", found)
            archive = search(self.args())["matches"]
            old = next(one for one in archive if one["path"] == "_Archive/old-cache.md")
            self.assertEqual(old["score"], 4.0)

        def test_private_filters(self):
            found = self.paths(search(self.args()))
            self.assertNotIn("Projects/secret/session-handoff-2026-01-01-cache.md", found)
            self.assertNotIn("00-Inbox/2026-01-01-cache-idea.md", found)
            self.assertNotIn("00-Inbox/2026-01-02-tagged.md", found)
            self.assertNotIn("00-Inbox/2026-01-03-block.md", found)
            self.assertNotIn("projects/Secret/other.md", found)
            self.assertIn("Projects/alpha/progress-log.md", found)
            own = self.paths(search(self.args(project="secret", hide=[])))
            self.assertIn("Projects/secret/session-handoff-2026-01-01-cache.md", own)
            every = search(self.args(all=True))["matches"]
            flagged = {one["path"]: one["isPrivate"] for one in every}
            self.assertTrue(flagged["Projects/secret/session-handoff-2026-01-01-cache.md"])
            self.assertTrue(flagged["00-Inbox/2026-01-02-tagged.md"])
            self.assertFalse(flagged["Projects/alpha/progress-log.md"])

        def test_recent_and_resolve(self):
            found = self.paths(recent(self.args(limit=3, all=True)))
            self.assertEqual(len(found), 3)
            self.assertEqual(resolve(self.args(name="[[caching-needs-single-flight]]"))["path"], "Permanent/caching-needs-single-flight.md")
            self.assertEqual(resolve(self.args(name="Projects/alpha/progress-log"))["path"], "Projects/alpha/progress-log.md")
            self.assertEqual(resolve(self.args(name="nothing-here"))["path"], "")

        def test_hypotheses(self):
            shown = hypotheses(self.args())["hypotheses"]
            self.assertEqual(sorted(one["path"] for one in shown), ["Hypotheses/a-cache-halves-p99.md", "Hypotheses/from-secret.md", "Hypotheses/untested-claim.md"])
            one = next(h for h in shown if h["path"] == "Hypotheses/a-cache-halves-p99.md")
            self.assertEqual(one["claim"], "A cache halves p99")
            self.assertEqual((one["status"], one["grade"], one["target"], one["created"]), ("hypothesis", "suggested", "tested", "2026-12-01"))
            self.assertEqual(one["threshold"], "p99 at most half the baseline")
            self.assertEqual(one["test"], {"status": "waiting", "ranAt": "2026-12-02", "result": "", "waitingOn": "staging access"})
            self.assertTrue(one["hasExperiment"] and one["hasBaseline"])
            bare = next(h for h in shown if h["path"] == "Hypotheses/untested-claim.md")
            self.assertEqual(bare["test"]["status"], "")
            self.assertEqual(bare["threshold"], "")
            self.assertFalse(bare["hasExperiment"] or bare["hasBaseline"])
            self.assertEqual(bare["origin"], "alpha")
            self.assertEqual(one["origin"], "")
            kept = next(h for h in shown if h["path"] == "Hypotheses/from-secret.md")
            self.assertEqual(kept["origin"], "")
            self.assertFalse(kept["isPrivate"])
            self.assertEqual(next(h for h in hypotheses(self.args(project="secret"))["hypotheses"] if h["path"] == "Hypotheses/from-secret.md")["origin"], "secret")
            self.assertEqual(next(h for h in hypotheses(self.args(all=True))["hypotheses"] if h["path"] == "Hypotheses/from-secret.md")["origin"], "secret")
            every = {one["path"]: one["isPrivate"] for one in hypotheses(self.args(all=True))["hypotheses"]}
            self.assertTrue(every["Hypotheses/mine-only.md"])
            self.assertFalse(every["Hypotheses/a-cache-halves-p99.md"])
            self.assertEqual(hypotheses(self.args(vault=self.outside))["hypotheses"], [])

        def test_snippet_and_fields(self):
            one = next(m for m in search(self.args(query="importer"))["matches"])
            self.assertIn("importer", one["snippet"])
            self.assertEqual(one["project"], "alpha")
            self.assertEqual(one["type"], "progress-log")
            self.assertEqual(one["title"], "alpha: progress log")
            self.assertLessEqual(len(snippet("word " * 400, ["word"])), SNIPPET + 2)

    suite = unittest.defaultTestLoader.loadTestsFromTestCase(VaultSearch)
    result = unittest.TextTestRunner(stream=sys.stderr, verbosity=1).run(suite)
    return {"ok": result.wasSuccessful(), "tests": result.testsRun, "failures": len(result.failures) + len(result.errors)}


def main() -> int:
    started = time.time()
    ap = Parser()
    sub = ap.add_subparsers(dest="cmd")
    for name, fn in (("search", search), ("recent", recent), ("resolve", resolve), ("hypotheses", hypotheses), ("selftest", selftest)):
        one = sub.add_parser(name)
        one.set_defaults(fn=fn)
        if name == "selftest":
            continue
        one.add_argument("--vault", required=True)
        if name == "resolve":
            one.add_argument("--name", required=True)
            continue
        if name == "search":
            one.add_argument("--query", required=True)
        if name == "hypotheses":
            one.add_argument("--project", default="")
            one.add_argument("--all", action="store_true")
            one.add_argument("--private", action="append", default=[])
            one.add_argument("--hide", action="append", default=[])
            continue
        one.add_argument("--project", default="")
        one.add_argument("--limit", type=int, default=8 if name == "search" else 30)
        one.add_argument("--all", action="store_true")
        one.add_argument("--private", action="append", default=[])
        one.add_argument("--hide", action="append", default=[])
    try:
        args = ap.parse_args()
        if not getattr(args, "fn", None):
            raise Failed("Name a command: search, recent, resolve, hypotheses or selftest.")
        if hasattr(args, "vault"):
            args.vault = os.path.abspath(os.path.expanduser(args.vault))
            if not os.path.isdir(args.vault):
                raise Failed(f"vault not found: {args.vault}")
        if hasattr(args, "private"):
            args.private = [one.strip().lower() for one in args.private if one.strip()]
        if hasattr(args, "limit"):
            args.limit = max(1, min(args.limit, 100))
        answer = args.fn(args)
    except Failed as error:
        print(json.dumps({"error": str(error)}))
        return 2
    answer["ms"] = int((time.time() - started) * 1000)
    print(json.dumps(answer))
    return 0 if answer.get("ok", True) else 1


if __name__ == "__main__":
    raise SystemExit(main())
