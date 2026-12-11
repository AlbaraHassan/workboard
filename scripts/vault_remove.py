#!/usr/bin/env python3
"""vault_remove: delete one hypothesis dossier after the Workboard has archived it.

Standard library only. The last stdout line is JSON; an error is {"error": "..."} with exit 2.

    vault_remove.py --vault=P --path=Hypotheses/<name>.md --sha=S
    vault_remove.py selftest

The file must be a real file directly under Hypotheses/ (no symlink, not a 00-* index)
whose sha256 is still S. On any other sha nothing is removed: {"error": "changed"}.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys


class Failed(Exception):
    pass


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise Failed(message)


def remove(vault: str, path: str, sha: str) -> dict:
    if not re.fullmatch(r"Hypotheses/[^/\\]+\.md", path) or path.split("/", 1)[1].startswith(("00-", ".")):
        raise Failed("only a dossier directly under Hypotheses/ can be removed")
    if not re.fullmatch(r"[0-9a-f]{64}", sha):
        raise Failed("give the sha256 the dossier was archived from")
    root = os.path.realpath(vault)
    folder = os.path.join(root, "Hypotheses")
    full = os.path.join(folder, path.split("/", 1)[1])
    if os.path.islink(folder) or os.path.realpath(folder) != folder:
        raise Failed("Hypotheses/ is not a real folder in the vault")
    if not os.path.lexists(full):
        raise Failed("missing")
    if os.path.islink(full) or not os.path.isfile(full) or os.path.dirname(os.path.realpath(full)) != folder:
        raise Failed("not a real file in Hypotheses/")
    with open(full, "rb") as handle:
        now = hashlib.sha256(handle.read()).hexdigest()
    if now != sha:
        raise Failed("changed")
    os.unlink(full)
    return {"removed": path}


def selftest() -> dict:
    import tempfile
    import unittest

    class VaultRemove(unittest.TestCase):
        def setUp(self):
            self.tmp = tempfile.TemporaryDirectory()
            self.vault = os.path.join(self.tmp.name, "vault")
            os.makedirs(os.path.join(self.vault, "Hypotheses", "nested"))
            self.files = {
                "Hypotheses/a-claim.md": b"# A claim\n",
                "Hypotheses/00-INDEX.md": b"# index\n",
                "Hypotheses/nested/deep.md": b"# deep\n",
                "Permanent.md": b"# not a dossier\n",
            }
            for rel, data in self.files.items():
                with open(os.path.join(self.vault, rel), "wb") as handle:
                    handle.write(data)
            outside = os.path.join(self.tmp.name, "outside.md")
            with open(outside, "wb") as handle:
                handle.write(b"# outside\n")
            os.symlink(outside, os.path.join(self.vault, "Hypotheses", "linked.md"))

        def tearDown(self):
            self.tmp.cleanup()

        def sha(self, data: bytes) -> str:
            return hashlib.sha256(data).hexdigest()

        def there(self, rel: str) -> bool:
            return os.path.lexists(os.path.join(self.vault, rel))

        def test_removes_on_a_sha_match(self):
            self.assertEqual(remove(self.vault, "Hypotheses/a-claim.md", self.sha(b"# A claim\n")), {"removed": "Hypotheses/a-claim.md"})
            self.assertFalse(self.there("Hypotheses/a-claim.md"))

        def test_a_changed_file_stays(self):
            with self.assertRaisesRegex(Failed, "^changed$"):
                remove(self.vault, "Hypotheses/a-claim.md", self.sha(b"# older\n"))
            self.assertTrue(self.there("Hypotheses/a-claim.md"))

        def test_refusals_remove_nothing(self):
            good = self.sha(b"# outside\n")
            for rel in ["Hypotheses/00-INDEX.md", "Hypotheses/nested/deep.md", "Permanent.md", "Hypotheses/../Permanent.md", "/etc/hosts.md", "Hypotheses/linked.md"]:
                with self.assertRaises(Failed):
                    remove(self.vault, rel, good)
            with self.assertRaisesRegex(Failed, "^missing$"):
                remove(self.vault, "Hypotheses/none.md", good)
            with self.assertRaises(Failed):
                remove(self.vault, "Hypotheses/a-claim.md", "abc")
            self.assertTrue(all(self.there(rel) for rel in self.files))
            self.assertTrue(os.path.exists(os.path.join(self.tmp.name, "outside.md")))

    suite = unittest.defaultTestLoader.loadTestsFromTestCase(VaultRemove)
    result = unittest.TextTestRunner(stream=sys.stderr, verbosity=1).run(suite)
    return {"ok": result.wasSuccessful(), "tests": result.testsRun, "failures": len(result.failures) + len(result.errors)}


def main() -> int:
    if sys.argv[1:] == ["selftest"]:
        answer = selftest()
        print(json.dumps(answer))
        return 0 if answer["ok"] else 1
    ap = Parser()
    ap.add_argument("--vault", required=True)
    ap.add_argument("--path", required=True)
    ap.add_argument("--sha", required=True)
    try:
        args = ap.parse_args()
        vault = os.path.abspath(os.path.expanduser(args.vault))
        if not os.path.isdir(vault):
            raise Failed(f"vault not found: {vault}")
        answer = remove(vault, args.path.strip(), args.sha.strip())
    except Failed as error:
        print(json.dumps({"error": str(error)}))
        return 2
    print(json.dumps(answer))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
