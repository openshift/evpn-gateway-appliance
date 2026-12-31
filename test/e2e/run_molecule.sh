#!/usr/bin/env bash
# molecule lane entry point: the roles' Molecule suite (converge, idempotence,
# ownership-reconcile, reboot, teardown). A thin, named wrapper over run_remote.sh — the shared lane
# core — selecting the molecule entrypoint, which also skips the EE build (molecule drives the role
# with the CI image's own ansible, not the shipped EE).
#
# The in-container lane's variables are documented in entrypoint_molecule.sh; run_remote.sh
# documents the transport inputs. See test/e2e/README.md for the lanes.
set -euo pipefail
export EGA_ENTRYPOINT=entrypoint_molecule.sh
exec "$(dirname "$0")/run_remote.sh" "$@"
