#!/usr/bin/python3
import json
import platform
import re
import subprocess
import sys
from pathlib import Path


def verify():
    release = platform.freedesktop_os_release()
    if release["ID"] != "rhel" or release["VERSION_ID"].split(".")[0] != "10":
        sys.exit("FIPS check requires a booted RHEL 10 appliance")

    container = subprocess.run(["systemd-detect-virt", "--container"], stdout=subprocess.PIPE, text=True)
    if container.returncode != 1 or container.stdout.strip() != "none":
        sys.exit("run the FIPS check on the booted host outside a container")

    status = subprocess.run(["bootc", "status", "--json"], check=True, stdout=subprocess.PIPE)
    booted = json.loads(status.stdout)["status"]["booted"]
    if not booted:
        sys.exit("bootc reports no booted deployment")
    digest = booted["image"]["imageDigest"]
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
        sys.exit("bootc reports no valid booted image digest")

    arguments = Path("/proc/cmdline").read_text().split()
    if [arg for arg in arguments if arg.startswith("fips=")] != ["fips=1"]:
        sys.exit("expected fips=1 in the running kernel command line")
    if Path("/proc/sys/crypto/fips_enabled").read_text().strip() != "1":
        sys.exit("the running kernel is not in FIPS mode")

    policy = subprocess.run(["update-crypto-policies", "--show"], check=True, stdout=subprocess.PIPE, text=True)
    if policy.stdout.strip() != "FIPS":
        sys.exit(f"expected FIPS crypto policy, found {policy.stdout.strip()!r}")
    subprocess.run(["update-crypto-policies", "--check"], check=True)
    print(f"Booted RHEL 10 image {digest} ({platform.machine()}): kernel FIPS enabled, system crypto policy FIPS")


if __name__ == "__main__":
    try:
        verify()
    except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as error:
        sys.exit(f"Cannot verify FIPS mode: {error}")
