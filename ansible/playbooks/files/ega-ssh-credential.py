import fcntl
import json
import os
import re
import sys
import tempfile
from pathlib import Path


def handoff(action, gateway, version=None):
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", gateway):
        raise ValueError("invalid inventory hostname")
    directory = Path("/var/lib/ega-rotation") / gateway
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        active = directory / "current.pub"
        name = os.readlink(active)
        if not re.fullmatch(r"[1-9][0-9]{0,17}\.pub", name):
            raise ValueError("current.pub must reference a numbered public-key file in the same directory")
        current = name[:-4]
        successor = str(int(current) + 1)
        replacement = directory / f"{successor}.pub"
        if action == "promote" and version == current:
            return
        for key in (directory / name, replacement):
            if key.is_symlink() or not key.is_file():
                raise ValueError(f"missing immutable public-key file: {key.name}")
        if action == "prepare" and version is None:
            print(json.dumps(dict(version=successor, created=False,
                                  retiring_public_key_file=str(directory / name),
                                  replacement_public_key_file=str(replacement))))
        elif action == "promote" and version == successor:
            with tempfile.TemporaryDirectory(dir=directory) as staging:
                pointer = Path(staging) / "current.pub"
                pointer.symlink_to(replacement.name)
                os.replace(pointer, active)
                os.fsync(fd)
        else:
            raise ValueError("unexpected action or stale credential version")
    finally:
        os.close(fd)


if __name__ == "__main__":
    try:
        if len(sys.argv) not in (3, 4):
            sys.exit("usage: ega-ssh-credential prepare GATEWAY | promote GATEWAY VERSION")
        handoff(*sys.argv[1:])
    except (OSError, ValueError) as error:
        sys.exit(str(error))
