"""The e2e topology viewer's parser and rules must keep matching their sources.

The viewer (test/e2e/viewer) maps ansible task names and harness markers to
graph actions. Renaming a task in the multihoming roles or rewording a harness
echo silently breaks that mapping, so selftest.mjs cross-checks every rule
regex against the real task and script text, plus folds a synthetic ansible.log
into the expected actions. This wrapper runs it as part of `make check`.
"""

import shutil
import subprocess
import unittest
from pathlib import Path


SCRIPT = (
    Path(__file__).resolve().parents[2]
    / "test/e2e/viewer/server/selftest.mjs"
)


class ViewerRules(unittest.TestCase):
    def test_parser_and_rules_fixture(self):
        node = shutil.which("node")
        if node is None:
            self.skipTest("node not available (the CI image provides it)")
        proc = subprocess.run(
            [node, str(SCRIPT)],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(
            proc.returncode,
            0,
            f"viewer selftest failed:\n{proc.stdout}\n{proc.stderr}",
        )
