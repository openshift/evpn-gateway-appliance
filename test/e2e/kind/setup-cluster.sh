#!/usr/bin/env bash
# Kind cluster lifecycle for the kind e2e scenario. Runs inside the privileged
# CI image with the host runtime socket, so kind's node containers, the podman
# network, and the host kernel modules are all host-side.
#
# usage: setup-cluster.sh <setup|teardown> <work_dir>
#
# setup creates the podman network (the containerlab bridge node ega-kind-br),
# the kind cluster, and the ovn-kubernetes chart with frr-k8s and the EVPN
# VTEP/CUDN/route advertisements. The kubeconfig lands in <work_dir>/kubeconfig.
# teardown removes the cluster and the network.
set -euo pipefail

# kind's node containers are siblings on the host runtime; without this kind looks for docker.
export KIND_EXPERIMENTAL_PROVIDER=podman

cmd="${1:?usage: setup-cluster.sh <setup|teardown> <work_dir>}"
work_dir="${2:?usage: setup-cluster.sh <setup|teardown> <work_dir>}"
self_dir="$(cd "$(dirname "$0")" && pwd)"

cluster=ega-kind
kubeconfig="${work_dir}/kubeconfig"
# The TGW owns 10.89.0.2 on this bridge; kind nodes draw from the upper half of the prefix.
kind_prefix=10.89.0.0/24
kind_tgw_ip=10.89.0.2
kind_bridge=ega-kind-br
# The kind network's single ownership signature: "kind" is kind's generic
# default network name, so this label — set at create time and contractually
# never removed by hand — is the only thing that lets destroy reclaim the
# network as this lane's.
net_label=org.evpn-gateway-appliance.kind
# The relay's infra-VPC address, also in the kind inventory group_vars.
relay_private_ip=10.100.0.1

teardown() {
	auto="${3:-}"
	# Explicit destroy deletes ega-kind by name: markers only exist after a
	# successful setup, and a failed or interrupted setup (or a wiped work
	# dir) leaves a live cluster with no marker. The trap's auto cleanup must
	# only remove what this run created, so it stays gated on the marker.
	if [ "${auto}" != auto ] || [ -f "${work_dir}/kind-cluster" ]; then
		clusters="$(kind get clusters)" # a failed listing is an error, not "absent"
		if grep -qx "$cluster" <<< "$clusters"; then
			# The cluster name is ega-specific, but explicit destroy does not rely on
			# the name alone when the work dir's kubeconfig exists: kind stamps that
			# kubeconfig with this cluster's CA and client credentials, so an
			# authenticated probe against it proves the live cluster is this work
			# dir's — same-name-safe against someone else's cluster, like the
			# network's label check. A kubeconfig that fails the probe is unproven:
			# unlike the network's foreign case this fails the lane, because the
			# name is ega-specific — a match that fails proof is our lab in a bad
			# state, and exit 0 would strand it just like the original silent
			# success. The trap's auto cleanup (this run's marker) and a wiped
			# kubeconfig (the leak this PR fixes) keep the bare name contract.
			if [ "${auto}" = auto ] || [ ! -f "${kubeconfig}" ] ||
				kubectl --kubeconfig "${kubeconfig}" get --raw /readyz >/dev/null 2>&1; then
				kind delete cluster --name "$cluster" --kubeconfig "$kubeconfig"
			else
				echo "setup-cluster: ega-kind exists but this work dir's kubeconfig does not authenticate to it; leaving it in place" >&2
				return 1
			fi
		fi
	fi
	rm -f "${work_dir}/kind-cluster"

	# Reclaim the network only behind our single ownership signature: explicit
	# destroy trusts the label alone; the trap's auto cleanup still needs the
	# marker, so a failed run never deletes an earlier run's network.
	local net ls_rc
	if [ "${auto}" != auto ] || [ -f "${work_dir}/kind-network" ]; then
		# A single checked listing keeps a remote/API failure an error instead of
		# letting it masquerade as absence the way `podman network exists` does.
		ls_rc=0
		net="$(podman network ls --format json)" || ls_rc=$?
		[ "${ls_rc}" -eq 0 ] || return "${ls_rc}"
		# The case matches the *stdout* of the parse, so the yq reads are checked
		# assignments: a failing parse must not emit partial output and masquerade
		# as a count or as a foreign network's label value.
		local count label
		count="$(yq -p=json -r '[.[] | select(.name == "kind")] | length' <<<"${net}")" || return $?
		case "${count}" in
			0) ;; # absent: nothing to reclaim
			1)
				# rm by id would delete an in-use network (podman's in-use refusal only
				# holds by name), so this lane removes by name; the delete/recreate
				# race on the name is covered by the single-lane-run contract.
				label="$(yq -p=json -r '[.[] | select(.name == "kind")][0].labels["'"${net_label}"'"] // ""' <<<"${net}")" || return $?
				if [ "${label}" = 1 ]; then
					podman network rm kind
				else
					echo "setup-cluster: the kind network exists without this lane's signature; leaving it in place" >&2
				fi
				;;
			*)
				echo "setup-cluster: ambiguous kind network listing" >&2
				return 1
				;;
		esac
	fi
	rm -f "${work_dir}/kind-network"
}

case "$cmd" in
	teardown)
		teardown "$@"
		exit 0
		;;
	setup)
		# Markers are strictly per-run: never inherit an earlier run's, or the
		# trap's auto cleanup would remove that run's lab on this run's failure.
		rm -f "${work_dir}/kind-cluster" "${work_dir}/kind-network"
		;;
	*)
		echo "setup-cluster: unknown command: $cmd" >&2
		exit 2
		;;
esac

# Host kernel tuning: inotify limits for ovnkube-node, bridge netfilter off
# for route advertisements. These sysctls are global, so they apply from inside
# the privileged CI image; the modules themselves are loaded on the host by
# run.sh (their packages live in the host's own repos).
current="$(sysctl -n fs.inotify.max_user_watches)"
if [ "$current" -lt 524288 ]; then
	sysctl -w fs.inotify.max_user_watches=524288
fi
current="$(sysctl -n fs.inotify.max_user_instances)"
if [ "$current" -lt 512 ]; then
	sysctl -w fs.inotify.max_user_instances=512
fi
if sysctl -n net.bridge.bridge-nf-call-iptables >/dev/null 2>&1; then
	sysctl -w net.bridge.bridge-nf-call-iptables=0
	sysctl -w net.bridge.bridge-nf-call-ip6tables=0
fi

# In RHEL/CentOS 10, podman integrates natively with nft and does not create the
# iptables compatible rule layout that containerlab expects when adding its own rules.
# The alternative is to use `--skip-post-deploy` or to create the rules manually as we
# do here.
iptables -N DOCKER-USER 2>/dev/null || true
iptables -C FORWARD -j DOCKER-USER 2>/dev/null || iptables -I FORWARD -j DOCKER-USER
ip6tables -N DOCKER-USER 2>/dev/null || true
ip6tables -C FORWARD -j DOCKER-USER 2>/dev/null || ip6tables -I FORWARD -j DOCKER-USER

# Mark the network as this run's, so teardown removes only what it created.
# The bridge must exist before the clab topology's host-side veth is enslaved
# to it after the deploy.
podman network create --driver bridge --interface-name "$kind_bridge" \
	--subnet "$kind_prefix" --gateway 10.89.0.1 \
	--ip-range 10.89.0.128/25 --label "${net_label}=1" kind
touch "${work_dir}/kind-network"

# ovn-kubernetes v1.4.0 chart: multi-network CRDs first (FRRConfiguration must
# exist before ovnkube-node's informer), then frr-k8s, then the relay FRRConfiguration.
e2e_inputs="${EGA_E2E_INPUTS:-/opt/ega/e2e}"
chart="${e2e_inputs}/ovnk-helm"
crds="${e2e_inputs}/manifests"

# Refuse to reuse a cluster with this name: it may belong to someone else.
# A failed cluster listing is an error, not "no such cluster".
clusters="$(kind get clusters)"
if grep -qx "$cluster" <<< "$clusters"; then
	echo "setup-cluster: cluster ${cluster} already exists; destroy it first" >&2
	exit 1
fi

# Mark this run as the cluster's owner from now on, so the entrypoint trap's
# auto cleanup removes it even if this setup fails part-way through.
touch "${work_dir}/kind-cluster"
echo ">> kind cluster ${cluster}"
kind create cluster \
	--name "$cluster" \
	--kubeconfig "$kubeconfig" \
	--image kindest/node:v1.36.1 \
	--config "${self_dir}/kind.yaml"

# A failed or empty node list would silently skip the route setup.
nodes="$(kind get nodes --name "$cluster")"
[ -n "$nodes" ] || { echo "setup-cluster: no nodes for cluster ${cluster}" >&2; exit 1; }
while IFS= read -r node; do
	[ -n "$node" ] || continue
	podman exec "$node" sysctl --ignore net.ipv6.conf.all.disable_ipv6=0
	podman exec "$node" sysctl --ignore net.ipv4.conf.all.forwarding=1
	podman exec "$node" ip route replace 10.100.0.0/16 via "$kind_tgw_ip"
	podman exec "$node" ip route replace 10.44.44.0/24 via "$kind_tgw_ip"
done <<< "$nodes"

api="$(kind get kubeconfig --internal --name "$cluster" | awk '/server:/ { print $2; exit }')"
cp_node="${api#*//}"
cp_node="${cp_node%:*}"
cp_ip="$(podman inspect -f '{{.NetworkSettings.Networks.kind.IPAddress}}' "$cp_node")"
[ -n "$cp_ip" ] || { echo "setup-cluster: no kind-network IP for ${cp_node}" >&2; exit 1; }
api="${api/${cp_node}/${cp_ip}}"

# The chart's pods pull their image into every fresh kind node; ghcr.io
# rate-limits repeated anonymous pulls, so load it from the host instead.
# kind load docker-image shells out to docker even under the podman provider;
# the image-archive path has no such dependency.
chart_image="ghcr.io/ovn-kubernetes/ovn-kubernetes/ovn-kube-ubuntu:master"
podman image exists "$chart_image" || podman pull "$chart_image"
image_tar="${work_dir}/ovn-kube-ubuntu.tar"
podman save -o "$image_tar" "$chart_image"
kind load image-archive --name "$cluster" "$image_tar"
agnhost_image="registry.k8s.io/e2e-test-images/agnhost:2.43"
podman image exists "$agnhost_image" || podman pull "$agnhost_image"
podman save -o "${work_dir}/agnhost.tar" "$agnhost_image"
kind load image-archive --name "$cluster" "${work_dir}/agnhost.tar"

echo ">> multi-network CRDs"
kubectl --kubeconfig "$kubeconfig" apply \
	-f "${crds}/network-attachment-definition.yaml" \
	-f "${crds}/multi-networkpolicy.yaml" \
	-f "${crds}/ipamclaims.yaml"
kubectl --kubeconfig "$kubeconfig" wait --for=condition=Established --timeout=60s \
	crd/network-attachment-definitions.k8s.cni.cncf.io \
	crd/multi-networkpolicies.k8s.cni.cncf.io \
	crd/ipamclaims.k8s.cni.cncf.io

echo ">> frr-k8s"
# bgpd must listen on 179 for the relay's dial; the node RBAC rule is in the baked chart.
sed 's/-p 0/-p 179/' "${crds}/frr-k8s.yaml" > "${work_dir}/frr-k8s.yaml"
kubectl --kubeconfig "$kubeconfig" apply -f "${work_dir}/frr-k8s.yaml"
kubectl --kubeconfig "$kubeconfig" wait --for=condition=Established --timeout=60s \
	crd/frrconfigurations.frrk8s.metallb.io

echo ">> helm ovn-kubernetes (${api})"
helm upgrade --install ovn-kubernetes "$chart" \
	--kubeconfig "$kubeconfig" \
	-f "${chart}/values-single-node-zone.yaml" \
	--set-string "k8sAPIServer=${api}" \
	--set global.gatewayMode=local \
	--set global.enableMultiNetwork=true \
	--set global.enableNetworkSegmentation=true \
	--set global.enableRouteAdvertisements=true \
	--set global.enableEVPN=true \
	--set global.enablePreconfiguredUDNAddresses=true

rollout() {
	local ns="$1" obj="$2" timeout="$3"
	if kubectl --kubeconfig "$kubeconfig" -n "$ns" rollout status "$obj" --timeout="$timeout"; then
		return 0
	fi
	echo "setup-cluster: ${ns}/${obj} did not become ready" >&2
	kubectl --kubeconfig "$kubeconfig" -n "$ns" get pods -o wide >&2 || true
	return 1
}

# A failed or empty workload list would silently skip the rollout checks.
ovn_objects="$(kubectl --kubeconfig "$kubeconfig" -n ovn-kubernetes get daemonset,deployment -o name)"
[ -n "$ovn_objects" ] || { echo "setup-cluster: no ovn-kubernetes workloads found" >&2; exit 1; }
while IFS= read -r obj; do
	[ -n "$obj" ] || continue
	rollout ovn-kubernetes "$obj" 600s
done <<< "$ovn_objects"

echo ">> frr-k8s ready"
rollout frr-k8s-system deployment/frr-k8s-statuscleaner 180s
rollout frr-k8s-system daemonset/frr-k8s-daemon 180s

sed "s/RELAY_PRIVATE_IP/${relay_private_ip}/g" \
	"${self_dir}/manifests/frrconfiguration.yml" > "${work_dir}/frrconfiguration.yml"
kubectl --kubeconfig "$kubeconfig" apply -f "${work_dir}/frrconfiguration.yml"
kubectl --kubeconfig "$kubeconfig" -n frr-k8s-system wait --for=condition=Ready pod -l app=frr-k8s --timeout=180s

echo ">> evpn VTEP, network, and route advertisements"
kubectl --kubeconfig "$kubeconfig" apply \
	-f "${self_dir}/manifests/ega-evpn-namespace.yml" \
	-f "${self_dir}/manifests/ega-evpn-vtep.yml"
kubectl --kubeconfig "$kubeconfig" wait --for=condition=Accepted vtep/ega-vtep --timeout=180s
kubectl --kubeconfig "$kubeconfig" apply \
	-f "${self_dir}/manifests/ega-evpn-cudn.yml" \
	-f "${self_dir}/manifests/ega-evpn-ra.yml"
kubectl --kubeconfig "$kubeconfig" wait --for=condition=NetworkCreated clusteruserdefinednetwork/ega-evpn-production --timeout=180s
kubectl --kubeconfig "$kubeconfig" wait --for=condition=Accepted routeadvertisements/ega-evpn-ra --timeout=180s
echo ">> VTEP accepted, CUDN created, route advertisements accepted"
