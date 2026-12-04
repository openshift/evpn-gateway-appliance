# Kind scenario assets

The `kind` e2e scenario exercises an HA fabric with two multihomed appliances,
two EVPN relays and an OVN-Kubernetes workload. The cloud infra role discovers
frr-k8s pods from the Kubernetes API so both relays can peer with every kind
node. The kind nodes are the unmanaged VTEPs for the production CUDN.

Select it with `EGA_SCENARIOS=kind` (or let the default discovery run it
alongside `emulated`). `scenarios/kind.env` defines its topology
(`topology/kind.clab.yml`), inventory (`inventory/kind/`) and playbook
sequence. `EGA_STAGE=deploy` leaves the cluster and containerlab up;
`EGA_STAGE=destroy` tears both down. Any other exit destroys them.

`entrypoint_e2e.sh` detects the kind network's `ega-kind-br` node in the
scenario topology and, before the containerlab deploy, calls
`setup-cluster.sh setup <work_dir>` here; the scenario cleanup calls its
`teardown`. The kubeconfig lands in the scenario's work dir and is passed to
the execution environment so the peer discovery can read the API.

`kind.yaml` is the cluster: kube-proxy off, the default CNI off, and
`service-lb-controller` disabled. `setup-cluster.sh` creates it as `ega-kind`
with `kindest/node:v1.36.1` on `10.89.0.0/24`, with node addresses drawn from
`10.89.0.128/25` so they stay clear of the transit gateway at `10.89.0.2`.
The chart, CRDs, and frr-k8s manifest are baked in the CI image under
`/opt/ega/e2e`. The chart pulls
`ghcr.io/ovn-kubernetes/ovn-kubernetes/ovn-kube-ubuntu:master`. The host
loads the openvswitch module, raises the inotify limits, and turns bridge
netfilter off before that chart install.

FRR in the frr-k8s manifest is `quay.io/frrouting/frr:10.4.3`. The controller
image is `quay.io/metallb/frr-k8s:main`. `setup-cluster.sh` applies
`manifests/frrconfiguration.yml` after the speakers are up, then the VTEP,
the production CUDN, and the route advertisement.

Containerlab runs the appliance pair, both relays, the LACP edge and the transit
gateway. The relays use their appliance-facing addresses on the shared routed
underlay and their distinct private IPs to peer with FRR-K8s through the transit
gateway. The production deployment runs before the test stops and restores FRR
on each relay. The test checks EVPN convergence and sends traffic in both
directions between the edge and the CUDN probe pod.
