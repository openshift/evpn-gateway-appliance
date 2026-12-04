"""Libreswan events must make tunnel loss visible to FRR uplink tracking."""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest


HOOK = Path(__file__).resolve().parents[2] / "ansible/roles/evpn_onprem_appliance/files/ega-aws-link.sh"


class LinkEvents(unittest.TestCase):
    """Exercise the shipped hook with a recording ip command, without network privileges."""

    def test_child_sa_events_change_only_the_owned_tunnel(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp, "calls")
            ip = Path(tmp, "ip")
            ip.write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> "$LINK_LOG"\nexit "${IP_RC:-0}"\n')
            ip.chmod(0o755)
            env = dict(os.environ, PATH=tmp + os.pathsep + os.environ["PATH"], LINK_LOG=str(log))
            for conn, verb, want in (
                    ("ega-aws-1", "up-client", "link set dev ipsec1 up"),
                    ("ega-aws-2", "up-client", "link set dev ipsec2 up"),
                    ("ega-aws-1", "down-client", "link set dev ipsec1 down"),
                    ("ega-aws-2", "down-client", "link set dev ipsec2 down"),
                    ("ega-aws-1", "prepare-client", ""),
                    ("ega-aws-1", "route-client", ""),
                    ("ega-aws-1", "unroute-client", ""),
                    ("unrelated", "down-client", ""),
                    ("ega-aws-12", "down-client", "")):
                with self.subTest(conn=conn, verb=verb):
                    log.unlink(missing_ok=True)
                    subprocess.run(["sh", str(HOOK)], env=dict(env, PLUTO_CONNECTION=conn, PLUTO_VERB=verb), check=True)
                    self.assertEqual(log.read_text().strip() if log.exists() else "", want)
            result = subprocess.run(["sh", str(HOOK)], env=dict(env, PLUTO_CONNECTION="ega-aws-1",
                                                              PLUTO_VERB="up-client", IP_RC="1"), check=False)
            self.assertNotEqual(result.returncode, 0, "link update errors must reach Libreswan")

    def test_start_resets_adopted_links_before_pluto_can_negotiate(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp, "calls")
            ip = Path(tmp, "ip")
            ip.write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> "$LINK_LOG"\n'
                          '[ "$*" != "link show dev $MISSING" ]\n')
            ip.chmod(0o755)
            env = dict(os.environ, PATH=tmp + os.pathsep + os.environ["PATH"], LINK_LOG=str(log))
            for missing in ("", "ipsec1", "ipsec2"):
                with self.subTest(missing=missing):
                    log.unlink(missing_ok=True)
                    subprocess.run(["sh", str(HOOK), "--reset"], env=dict(env, MISSING=missing), check=True)
                    expected = []
                    for device in ("ipsec1", "ipsec2"):
                        expected.append(f"link show dev {device}")
                        if device != missing:
                            expected.append(f"link set dev {device} down")
                    self.assertEqual(log.read_text().splitlines() if log.exists() else [], expected)
