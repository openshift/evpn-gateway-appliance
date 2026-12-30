#!/usr/bin/env python3
"""Recover deployed WireGuard keys with the transport set in the play."""
import base64
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

import yaml


def main():
    executable = Path(sys.argv[0])
    if executable.name == "wg":
        if sys.argv[1:] != ["pubkey"]:
            sys.exit("unexpected WireGuard key generation")
        print(f"public-{sys.stdin.readline().strip()}")
        return 0
    if executable.name.startswith("python-"):
        # Serve fixture configs in place of reading the controller's /etc/wireguard.
        if Path(sys.argv[1]).name == "AnsiballZ_slurp.py":
            # wg takes the last PrivateKey line, in any case, up to a comment.
            config = f"[Interface]\nPrivateKey = stale\nprivatekey = fixture-{executable.name.removeprefix('python-')}#live\n"
            print(json.dumps({"changed": False, "content": base64.b64encode(config.encode()).decode()}))
            return 0
        os.execv(sys.executable, [sys.executable, *sys.argv[1:]])

    root = Path(__file__).resolve().parents[2]
    with tempfile.TemporaryDirectory(prefix="ega-wireguard-") as tmp:
        directory = Path(tmp)
        for name in ("wg", "python-relay", "python-relay2", "python-appliance"):
            (directory / name).symlink_to(Path(__file__).resolve())
        inventory = directory / "hosts.yml"
        inventory.write_text(yaml.safe_dump({
            "all": {"vars": {"ansible_connection": "local", "ansible_become": False}},
            "cloud_infra": {"hosts": {"relay": {"ansible_python_interpreter": f"{tmp}/python-relay"}}},
            "onprem": {"hosts": {
                "appliance": {"ansible_python_interpreter": f"{tmp}/python-appliance"},
                "vpn": {"evpn_transport_type": "aws_vpn", "ansible_connection": "must-not-connect"},
                "dx": {"evpn_transport_type": "direct-connect", "ansible_connection": "must-not-connect"},
            }},
        }))
        playbook = directory / "recover.yml"
        playbook.write_text(yaml.safe_dump([{
            "name": "Recover keys with a play-scoped transport",
            "hosts": "cloud_infra",
            "gather_facts": False,
            "vars": {"evpn_transport_type": "wireguard", "evpn_wireguard_key_cache_dir": f"{tmp}/cache"},
            "tasks": [
                {"ansible.builtin.include_role": {"name": "evpn_cloud_infra", "tasks_from": "wireguard_keys"}},
                {"ansible.builtin.assert": {"that": [
                    "wg_server_private == 'fixture-relay'",
                    "wg_client_private == 'fixture-appliance'",
                ]}},
            ],
        }]))
        env = dict(os.environ, PATH=tmp + os.pathsep + os.environ["PATH"],
                   ANSIBLE_HOME=f"{tmp}/ansible", ANSIBLE_ROLES_PATH=str(root / "ansible/roles"),
                   ANSIBLE_PIPELINING="False", ANSIBLE_REMOTE_TMP=f"{tmp}/remote")
        # Interrupt a copy of the role just before the private keys would reach disk.
        subprocess.run(["git", "init", "-q", tmp], check=True)
        tasks = Path("evpn_cloud_infra/tasks/wireguard_keys.yml")
        interrupted = directory / tasks
        interrupted.parent.mkdir(parents=True)
        source = (root / "ansible/roles" / tasks).read_text()
        stopped, count = re.subn(r"(?m)^( *- )name: Save keys to file$", r"\1ansible.builtin.meta: end_play\n\g<0>", source)
        if count != 1:
            sys.exit("expected one WireGuard cache write")
        interrupted.write_text(stopped)
        subprocess.run(["ansible-playbook", "-i", inventory, "-e",
                        f"evpn_wireguard_key_cache_dir={tmp}/.wg-keys", playbook], check=True,
                       env=dict(env, ANSIBLE_ROLES_PATH=tmp))
        if (directory / ".wg-keys/keys.yml").exists():
            sys.exit("expected interruption before the cache write")
        subprocess.run(["git", "-C", tmp, "-c", "core.excludesFile=/dev/null",
                        "check-ignore", ".wg-keys/keys.yml"], check=True)

        # Each guard stops the play with its own message, before a key is generated.
        hosts = yaml.safe_load(inventory.read_text())
        relay = hosts["cloud_infra"]["hosts"]["relay"]
        appliance = hosts["onprem"]["hosts"]["appliance"]
        guards = {
            "non-empty absolute path": ({}, {}, ["-e", "evpn_wireguard_key_cache_dir=relative"]),
            # Every other host gets k too, so only the case differs.
            "to one value for every": ({}, {"evpn_wireguard_key_cache_dir": f"{tmp}/K"}, []),
            "Check that each host holding a key is reachable": ({"ansible_python_interpreter": f"{tmp}/missing"}, {}, []),
            "hold different WireGuard private keys": ({}, {}, []),
        }
        for message, (relay_vars, appliance_vars, args) in guards.items():
            hosts["cloud_infra"]["hosts"] = {"relay": {**relay, **relay_vars}}
            if message.startswith("hold different"):
                hosts["cloud_infra"]["hosts"]["relay2"] = {"ansible_python_interpreter": f"{tmp}/python-relay2"}
            hosts["onprem"]["hosts"]["appliance"] = {**appliance, **appliance_vars}
            hosts["all"]["vars"].pop("evpn_wireguard_key_cache_dir", None)
            if message.startswith("to one value"):
                hosts["all"]["vars"]["evpn_wireguard_key_cache_dir"] = f"{tmp}/k"
            broken = directory / "broken.yml"
            broken.write_text(yaml.safe_dump(hosts))
            result = subprocess.run(["ansible-playbook", *args, "-i", broken, playbook], env=env,
                                    capture_output=True, text=True)
            if not result.returncode or message not in result.stdout + result.stderr or (directory / "cache/keys.yml").exists():
                print(result.stdout, result.stderr, f"guard not enforced: {message}")
                return 1
        # A check run first: it must load the keys from the hosts without a cache, and write none.
        for check in (["--check"], []):
            status = subprocess.run(["ansible-playbook", *check, "-i", inventory, playbook], env=env).returncode
            if status or (check and (directory / "cache/keys.yml").exists()):
                return status or 1
        return 0


if __name__ == "__main__":
    sys.exit(main())
