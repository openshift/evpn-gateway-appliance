#!/usr/bin/env bash
# In-container steps for the e2e lane. Runs INSIDE the pinned CI image (Dockerfile.ci),
# launched by run.sh with the host runtime socket mounted, so containerlab's node
# containers are siblings on the host runtime with the host kernel.
#
# EGA_SCENARIOS selects comma-separated names under scenarios/ (default: all *.env files).
# Each scenario gets its own lab, work directory and artifact directory.
# Stages (EGA_STAGE); deploy/destroy require one explicit EGA_SCENARIOS name:
#   full     deploy the fabric (containerlab + the collection's deploy.yml), validate, tear down.
#   deploy   same as full but leave the lab up for inspection.
#   destroy  tear down the lab left up by `deploy`.
set -euo pipefail

self_dir="$(cd "$(dirname "$0")" && pwd)"
stage="${EGA_STAGE:-full}"
: "${EGA_NODE_IMAGE:?}"
: "${EGA_RUNTIME_SOCK:?}"
: "${EGA_EE_IMAGE:?}"
EGA_WORK_DIR="${EGA_WORK_DIR:-/tmp/ega/work}"
EGA_ARTIFACT_DIR="${EGA_ARTIFACT_DIR:-/tmp/ega/artifact}"

case "$stage" in
	full | deploy | destroy) ;;
	*)
		echo "error: unknown EGA_STAGE: $stage" >&2
		exit 2
		;;
esac

# containerlab talks to the mounted host socket; podman is its runtime.
export DOCKER_HOST="unix://${EGA_RUNTIME_SOCK}"
export CONTAINERLAB_RUNTIME="podman"

# Run a collection playbook from the execution environment, the same artifact AAP runs.
# Launch it as a sibling on the host runtime through the mounted socket. run.sh mounts
# the work dir at the same path here and on the host so the EE can bind the staged files.
# With EGA_ARA_API set, results stream live to an ARA API server (see test/e2e/viewer).
ee_playbook() {
	local pb="$1"
	echo ">> ansible-playbook ${pb} (via execution environment: $EGA_EE_IMAGE)"
	local -a ara_env=()
	if [ -n "${EGA_ARA_API:-}" ]; then
		echo ">> recording results to ARA: ${EGA_ARA_API}"
		ara_env=(
			-e ANSIBLE_CALLBACK_PLUGINS=/usr/local/share/ara-callback-plugins
			-e ANSIBLE_CALLBACKS_ENABLED=ara_default
			-e ARA_API_CLIENT=http
			-e "ARA_API_SERVER=${EGA_ARA_API}"
		)
	fi
	podman-remote --url "unix://${EGA_RUNTIME_SOCK}" run --rm --net=host --user 0 \
		-v "${EGA_WORK_DIR}:${EGA_WORK_DIR}:Z" \
		-e ANSIBLE_HOST_KEY_CHECKING=False \
		-e "KUBECONFIG=${EGA_WORK_DIR}/kubeconfig" \
		"${ara_env[@]}" \
		-w "${lab_dir}" \
		"$EGA_EE_IMAGE" \
		ansible-playbook -i "${lab_dir}/inventory/hosts.yml" \
			"$pb" \
			-u root --private-key "$ssh_key" 2>&1 | tee -a "${lab_dir}/ansible.log"
}

# A subshell keeps scenario defaults, exports, cwd and the EXIT trap from leaking into
# the next scenario. Enable errexit here even though the caller collects each exit status.
run_scenario() (
	set -e
	scenario="$1"
	scenario_file="${self_dir}/scenarios/${scenario}.env"
	if [ ! -f "$scenario_file" ]; then
		echo "error: unknown e2e scenario: $scenario (no $scenario_file)" >&2
		exit 2
	fi
	# Topology selection and any kubeconfig belong to the scenario, not the caller's environment.
	unset EGA_TOPOLOGY
	# Scenario definitions are repository-controlled.
	# shellcheck disable=SC1090
	source "$scenario_file"
	: "${EGA_TOPOLOGY:?scenario did not define EGA_TOPOLOGY}"
	: "${EGA_INVENTORY:?scenario did not define EGA_INVENTORY}"
	: "${EGA_PLAYBOOKS:?scenario did not define EGA_PLAYBOOKS}"
	export EGA_WORK_DIR="${EGA_WORK_DIR}/${scenario}"
	export EGA_ARTIFACT_DIR="${EGA_ARTIFACT_DIR}/${scenario}"

	src_topo="${self_dir}/topology/${EGA_TOPOLOGY}"
	inventory_src="${self_dir}/${EGA_INVENTORY}"
	lab_name="ega-${scenario}"
	# The kind cluster name is scenario-derived: destroy re-derives it from the selected scenario, so it survives a wiped work dir.
	kind_cluster="ega-${scenario}"
	# An ega-kind-br node means the topology attaches to the kind network, so
	# the cluster must exist before the clab deploy.
	needs_kind="$(yq '.topology.nodes.ega-kind-br != null' "$src_topo")"

	# containerlab writes clab-<name>/ next to its topology. Stage it out of the read-only
	# repo, with a distinct name and directory for each scenario (also for deploy/destroy).
	lab_dir="${EGA_WORK_DIR}/lab"
	mkdir -p "$lab_dir" "$EGA_ARTIFACT_DIR"
	# Copy the whole topology directory: topologies bind files that sit beside them.
	cp -r "${self_dir}/topology/." "$lab_dir/"
	topo="${lab_dir}/$(basename "$src_topo")"
	# Topologies are reused across scenarios, so the scenario owns the lab name.
	# Write it into the staged topology: containerlab destroy ignores --name and
	# uses the topology file's name.
	yq -i ".name = \"${lab_name}\"" "$topo"
	cd "$lab_dir"

	# Share teardown between explicit destroy and the per-scenario EXIT trap.
	cleanup() {
		if [ "$stage" = deploy ]; then
			echo ">> stage=deploy; leaving lab up for inspection: $topo" >&2
			return
		fi
		# Attempt both teardown steps regardless of the first one's outcome, and keep
		# any original failure: the EXIT trap runs this best-effort, while an explicit
		# destroy fails the lane on teardown errors. Explicit destroy deletes the
		# cluster by name; the trap passes "auto" so it only removes what this run
		# created (fresh marker), not a leftover lab from an earlier run.
		# cleanup_rc must not collide with the trap's rc (the scenario status).
		cleanup_rc=0
		echo ">> containerlab destroy: $topo"
		containerlab destroy -t "$topo" --cleanup || cleanup_rc=$?
		if [ "${needs_kind:-}" = "true" ]; then
			cleanup_mode="manual"
			[ "$stage" = destroy ] || cleanup_mode=auto
			"${self_dir}/kind/setup-cluster.sh" teardown "${EGA_WORK_DIR}" "${kind_cluster}" "$cleanup_mode" || cleanup_rc=$?
		fi
		return "$cleanup_rc"
	}
	if [ "$stage" = destroy ]; then
		cleanup
		exit 0
	fi
	# Cleanup preserves the scenario's status when it failed; a cleanup failure
	# after a successful scenario fails the scenario. On every exit, including a
	# failed task, a test pre-shared key (inventory/ipsec) in the playbook output
	# fails the scenario (CORENET-7500 AC2).
	: >"${lab_dir}/ansible.log"
	# shellcheck disable=SC2329 # invoked through the EXIT trap below
	on_exit() {
		local rc=$?
		if grep -q TEST_ONLY_EGA_IPSEC "${lab_dir}/ansible.log"; then
			echo "error: an IPsec pre-shared key appeared in the playbook output" >&2
			rc=1
		fi
		cleanup || [ "$rc" -ne 0 ] || rc=1
		exit "$rc"
	}
	trap on_exit EXIT

	# ansible reaches nodes over SSH; bind an ephemeral public key into each node.
	ssh_key="${lab_dir}/ssh/id_ega"
	mkdir -p "${lab_dir}/ssh"
	[ -f "$ssh_key" ] || ssh-keygen -t ed25519 -N '' -C ega-e2e -f "$ssh_key" >/dev/null
	chmod 644 "${ssh_key}.pub"
	export EGA_SSH_PUBKEY="${ssh_key}.pub"

	if [ "$needs_kind" = "true" ]; then
		# Fully configured kind cluster; its kubeconfig feeds the peer discovery.
		# FIXME: To be removed: do not overload e2e orchestration with test fixtures.
		relay_ips="$(yq -e -r '[.all.children.cloud_infra.hosts[].evpn_bgp_ip] | join(" ")' "${inventory_src}/hosts.yml")"
		"${self_dir}/kind/setup-cluster.sh" setup "${EGA_WORK_DIR}" "$kind_cluster" "$relay_ips"
	fi

	echo ">> containerlab deploy: $topo"
	EGA_NODE_IMAGE="$EGA_NODE_IMAGE" containerlab deploy -t "$topo" --reconfigure

	# sshd starts only after host-key generation; wait rather than racing the boot.
	export ANSIBLE_HOST_KEY_CHECKING=False
	inv="${lab_dir}/clab-${lab_name}/ansible-inventory.yml"
	echo ">> waiting for SSH on all nodes"
	# The generated inventory also lists bridge nodes, which have no SSH daemon.
	ansible -i "$inv" linux -u root --private-key "$ssh_key" \
		-m ansible.builtin.wait_for_connection -a 'timeout=120'

	# Remove the old copy first: cp -r into an existing inventory would nest it and
	# silently reuse stale files when the work dir persists across runs. -L copies the
	# files that a scenario inventory symlinks from another one.
	rm -rf "${lab_dir}/inventory"
	cp -rL "$inventory_src" "${lab_dir}/inventory"

	# Each scenario owns its ordered setup, deploy and validation playbooks.
	read -r -a playbooks <<< "$EGA_PLAYBOOKS"
	for playbook in "${playbooks[@]}"; do
		# deploy leaves the lab up for inspection, so it skips the product teardown and its checks.
		if [ "$stage" = deploy ] && [[ "$playbook" == *.teardown || "$playbook" == *.teardown_check ]]; then
			echo ">> stage=deploy; skipping ${playbook}"
			continue
		fi
		ee_playbook "$playbook"
	done

	# Standalone topology-viewer export, into the artifacts dir. The file name is
	# load-bearing: OpenShift Prow's Spyglass `html` lens renders artifacts matching
	# .*-summary.*\.html inline on the job page (see the lens regex list in
	# openshift/release core-services/prow/02_config/_config.yaml), and this rides that
	# existing pattern (the "path A" exposure; renaming needs a matching openshift/release
	# change). Best-effort only: a failed export must never fail the lane.
	viewer_export() {
		local log="${lab_dir}/ansible.log"
		local out="${EGA_ARTIFACT_DIR}/e2e-viewer-summary.html"
		command -v node >/dev/null 2>&1 || { echo ">> viewer export skipped: no node" >&2; return 0; }
		[ -s "$log" ] || { echo ">> viewer export skipped: empty ansible.log" >&2; return 0; }
		# Ship the raw log alongside the export so the artifacts are self-sufficient
		# (inspect, replay, re-export). Safe because this scenario's exit trap already
		# fails the run if a test pre-shared key leaked into the log.
		cp "$log" "${EGA_ARTIFACT_DIR}/ansible.log" || echo ">> viewer export: log copy failed (ignored)" >&2
		# Point the viewer at the staged topology dir so the canvas matches the lab that ran.
		EGA_VIEWER_CLAB_DIR="${lab_dir}" node "${self_dir}/viewer/server/export-cli.mjs" \
			--export "$log" \
			--topology "$(basename "${EGA_TOPOLOGY}" .clab.yml)" \
			--out "$out" || echo ">> viewer export failed (ignored)" >&2
		[ -s "$out" ] && echo ">> viewer export: ${out}"
	}
	viewer_export

	echo ">> scenario ${scenario} complete"
)

if [ -n "${EGA_SCENARIOS:-}" ]; then
	# Names become path components and lab names, so reject empty entries and paths.
	if [[ ! "$EGA_SCENARIOS" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*(,[a-zA-Z0-9][a-zA-Z0-9_-]*)*$ ]]; then
		echo "error: EGA_SCENARIOS must be comma-separated scenario names" >&2
		exit 2
	fi
	IFS=, read -r -a scenarios <<< "$EGA_SCENARIOS"
else
	shopt -s nullglob
	scenarios=()
	for scenario_file in "${self_dir}/scenarios/"*.env; do
		scenario="${scenario_file##*/}"
		scenarios+=("${scenario%.env}")
	done
fi
if [ "${#scenarios[@]}" -eq 0 ]; then
	echo "error: no e2e scenario definitions found" >&2
	exit 2
fi
if [[ "$stage" != full && ( -z "${EGA_SCENARIOS:-}" || "${#scenarios[@]}" -ne 1 ) ]]; then
	echo "error: EGA_STAGE=$stage requires exactly one explicit scenario in EGA_SCENARIOS" >&2
	exit 2
fi

rc=0
for scenario in "${scenarios[@]}"; do
	echo "========== e2e scenario: $scenario =========="
	# Do not use `if run_scenario` or `run_scenario || ...`: Bash disables errexit
	# throughout functions in those contexts, masking failed deploys and playbooks.
	set +e
	run_scenario "$scenario"
	scenario_rc=$?
	set -e
	if [ "$scenario_rc" -ne 0 ]; then
		echo "error: scenario $scenario failed (exit $scenario_rc)" >&2
		rc=1
	fi
done
exit "$rc"
