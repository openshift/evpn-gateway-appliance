#!/usr/bin/env bash
# In-container steps for the molecule lane. Runs INSIDE the pinned CI image (Dockerfile.ci),
# launched by run.sh with the host runtime socket mounted. Molecule's delegated driver creates the
# appliance instance as a SIBLING on that rootful socket (host kernel for vxlan/bridge netlink), so
# molecule cannot create it from a nested, rootless Prow container — which is why this lane rides the
# same rootful VM substrate as the e2e lane.
#
# The variables this entrypoint and its scenarios consume (the lane forwards every EGA_*
# variable without enumerating them):
#   EGA_NODE_IMAGE
#       appliance image the delegated create runs as the instance (required)
#   EGA_RUNTIME_SOCK
#       rootful podman socket; container create/exec go through it (required)
#   EGA_SCENARIOS
#       comma-separated Molecule scenario names; unset or empty runs all
#       scenarios except the AWS sandbox ones, which run only when named
#   EGA_WORK_DIR
#       host-visible work mount holding the scenarios' per-run state (required; the
#       sandbox scenarios record their state under it)
#
# AWS-scenario inputs (the sandbox scenarios):
#   EGA_AWS_IMPORT
#       The live-AWS opt-in: the sandbox scenarios refuse to run without it,
#       and a no-selector run never selects them — they run only when named
#       in EGA_SCENARIOS. They need nothing but the tester's AWS context —
#       each run creates its own key pair and lets the role default the AMI —
#       and through run.sh the same flag carries every AWS_* variable in the
#       environment into the container; unset, nothing AWS-related travels.
set -euo pipefail

: "${EGA_NODE_IMAGE:?}"    # appliance image the delegated create runs as the instance
: "${EGA_RUNTIME_SOCK:?}"  # rootful podman socket; container create/exec go through it

# The podman CLI — and the connection plugin's `podman exec` — target the mounted rootful socket, so
# the molecule instance is a sibling on the host runtime with the host kernel. The CI image ships
# podman-remote (not podman): point both the molecule podman DRIVER (lifecycle) and the connection at it.
export CONTAINER_HOST="unix://${EGA_RUNTIME_SOCK}"
export MOLECULE_PODMAN_EXECUTABLE=podman-remote
export EGA_NODE_IMAGE

# /src is read-only in the CI image (chmod a-w), so work from a writable copy of the collection:
# molecule and ansible write ephemeral state relative to the project. Symlink that copy into a
# collections path so converge/verify resolve the role by FQCN (network.evpn_gateway.*) without a
# build; append the image's baked collections dir so containers.podman (the podman connection the
# delegated instance uses) still resolves.
work=/tmp/ega/molecule
rm -rf "${work}"; mkdir -p "${work}"
cp -a /src/ansible "${work}/ansible"
col_root="${work}/collections"
mkdir -p "${col_root}/ansible_collections/network"
ln -sfn "${work}/ansible" "${col_root}/ansible_collections/network/evpn_gateway"
export ANSIBLE_COLLECTIONS_PATH="${col_root}:/usr/share/ansible/collections"

# Collection-mode: scenarios live under extensions/molecule/<role>/<scenario>/. Run from the
# collection root (galaxy.yml here) so molecule auto-detects collection-mode and discovers the nested
# scenarios — no MOLECULE_GLOB. Scenario names are the path under extensions/molecule, e.g.
# evpn_onprem_appliance/nm_networking/default (EGA_SCENARIOS uses the full nested names).
cd "${work}/ansible"

if [ -z "${EGA_SCENARIOS:-}" ]; then
	# The AWS sandbox scenarios provision billed, live-AWS resources: they
	# run only when explicitly named in EGA_SCENARIOS (EGA_AWS_IMPORT then
	# carries the tester's credential context), so the no-selector default
	# excludes them. Keep this list in sync when a scenario is added under
	# evpn_aws_infra/sandbox/.
	exec molecule test --all \
		--exclude evpn_aws_infra/sandbox/wireguard \
		--exclude evpn_aws_infra/sandbox/vpn \
		--exclude evpn_aws_infra/sandbox/fault
fi
IFS=, read -r -a scenarios <<< "$EGA_SCENARIOS"
args=()
for scenario in "${scenarios[@]}"; do
	args+=(-s "$scenario")
done
exec molecule test "${args[@]}"
