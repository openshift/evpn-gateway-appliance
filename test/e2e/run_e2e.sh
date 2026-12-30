#!/usr/bin/env bash
# e2e lane entry point: the emulated EVPN end-to-end lane (containerlab + deploy.yml + health
# checks). A thin, named wrapper over run_remote.sh — the shared lane core — selecting the e2e
# entrypoint. run_remote.sh also works when called directly (the live Prow wiring does); this is the
# symmetric counterpart to run_molecule.sh.
#
# The in-container lane's variables are documented in entrypoint_e2e.sh; run_remote.sh
# documents the transport inputs. See test/e2e/README.md for the lanes.
set -euo pipefail
export EGA_ENTRYPOINT=entrypoint_e2e.sh
exec "$(dirname "$0")/run_remote.sh" "$@"
