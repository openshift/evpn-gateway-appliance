# End-to-end CI

What must work for EVPN, what tests prove today, and where each missing proof goes. Coverage climbs
five steps, least blocked first. Each test goes on the lowest step that can carry it, a higher step
adds only what the ones below cannot show, and no step waits for a later one.

| Step | Needs | Adds |
| --- | --- | --- |
| [1. By hand, now](#1-by-hand-now) | podman | Source, input and fake-AWS tests |
| [2. Emulation](#2-emulation-local-kind-and-vms) | A Linux host, a pull secret, an FRR build | Real kernels: control plane, traffic, failures |
| [3. CI without AWS](#3-ci-without-aws) | Reviewed PRs | The same tests on every code PR |
| [4. AWS by hand](#4-aws-by-hand) | An AWS account; an appliance AMI or the aws-frr-fixture draft, neither ready yet | Real Transit Gateway, VPN, Direct Connect, AMI |
| [5. CI on AWS](#5-ci-on-aws) | A Test Platform account | Those, repeated |

Image boot, AMI import and release gates stay in the
[BIB contract](bib-configuration-spec.md#disk-validation-and-aws-lifecycle) and the
[pipeline plan](pipeline-spec.md#3-integration-gates-and-test-infrastructure).

## Where it stands

Checked against `main` at `12f19b95` on 2026-12-10.

At risk today:

- Stretches can reach each other by routing, against 7513's isolation criterion. The check is
  disabled.
- An untagged frame on the on-prem trunk is flooded into every VNI, through the trunk bridge's
  default VLAN. The l2-isolation draft (queue item 2) fixes and tests it.
- Little of the data plane is asserted: `kind` reaches one pod from on-prem only, `emulated` passes
  with half its pings lost, and nothing reads the kernel's forwarding table.
- Loss during a failure, duplicated broadcast and MAC mobility are untested.
- A redeploy from a fresh execution environment drops the WireGuard tunnel
  ([#73](https://github.com/openshift/evpn-gateway-appliance/pull/73) fixes it).
- A new AWS deployment from the playbooks alone cannot start FRR.

First, in this order: merge #73 and queue items 1 to 3 (required results, the VLAN fix with L2
isolation, tighter checks); then pod traffic with kernel checks (item 8). Decide the routed
isolation question alongside.

Done means every EVPN, data-plane and failure row below is **yes**, or what remains needs hardware,
AWS or a product change. Step 4 is done when one run provisions, deploys, passes the health check,
passes traffic both ways, raises and clears a tunnel alert, and tears down leaving nothing; step 5
when that run needs nobody.

## Coverage

A behaviour is covered when a test sees it in kernel state or packets, not only in BGP. **yes**
means every code PR asserts it on `main`, **weak** that less is asserted than the row says, **no**
that nothing asserts it. "Add" is the missing test and where it runs; `#N` is an open PR and a
*draft* is an unmerged branch on the author's fork, most of them in
[the queue](#3-ci-without-aws). Jira keys are CORENET stories.

### EVPN control plane

| Must work | Today | Add | Jira |
| --- | --- | --- | --- |
| Underlay and EVPN sessions through the relay | yes | | 7508 |
| Workload FRR peers; CUDN, VTEP, RouteAdvertisements accepted (`kind`) | yes | | 7512 |
| Each VNI has exactly the expected Type-3 VTEPs, Type-2 MAC/IPs and route targets | weak: any VTEP address passes; Type-2 only in `multihoming`, `ipsec` and for one pod in `kind`; live route targets not read | *drafts* tighten-routes (all four scenarios; gateway Type-2 only), kind-day2; #61 | 7513 |
| Ethernet Segment membership and DF election (Type-1, Type-4) | yes (`multihoming`) | | 7502 |
| A multihoming pair that shares an on-prem ASN is refused before deploy | weak: both roles refuse it on any transport; no test case | *draft* shared-asn (each role's Molecule `validation`) | 7502 |
| Routes cross all three ASNs both ways, next hop still the originating VTEP | weak: inferred from traffic and a relay with no VXLAN device | *draft* tighten-routes | 7517 |
| Every BGP session recovers from a reset | weak: an FRR kill passes once any one session returns; tunnel and uplink loss recover traffic | *draft* prefix-limit (each relay session, `emulated`); each hop in `kind` | 7517 |
| A removed MAC, VNI or VTEP leaves BGP and the kernel | weak: only a failed link's per-segment route | #61; *draft* prefix-limit (a withdrawn MAC, `emulated`); `kind`: remove a CUDN, require its Type-3 route and flood-list entry gone, then recreate it on the same VNI and require traffic; remove one of two VTEPs from a live VNI, require only its entry gone | 7513 |

### Data plane

| Must work | Today | Add | Jira |
| --- | --- | --- | --- |
| Known unicast both ways between real endpoints, pods included | weak: `multihoming` and `ipsec` ping a simulated workload without loss; `emulated` tolerates 50%; `kind` reaches one pod from on-prem only, tolerating loss | *drafts* tighten-routes, kind-host-pod; UDP in `kind` | 7513, 7516 |
| The kernel forwards only where BGP says, with no data-plane learning | weak: FRR's segment next hops only; kernel tables not read | *drafts* kind-host-pod, tighten-checks, learning-off | 7502 |
| Broadcast, unknown unicast and multicast reach each member once and never return to their own segment | no | `multihoming`: numbered frames before, during and after DF takeover and return; one copy on the edge waits for 7784 | 7516, 7784 |
| ARP is answered locally; the anycast gateway survives takeover | weak: the suppression flag and shared MAC are read | `multihoming`: ARP from on-prem for a workload address is answered with no request crossing VXLAN, and crosses again once the binding is withdrawn; the gateway answers before and after takeover | 7516 |
| One stretch's frames and routes never appear on another (L2) | no | *drafts* l2-isolation (frames and a foreign route target), kind-day2 (broadcast) | 7498, 7513 |
| Only configured VLANs enter a VNI | no: untagged frames **fail today** | *draft* l2-isolation (fix and frame checks) | 7513 |
| Stretches cannot reach each other by routing (L3) | no: **fails today** | Decide, then fix; #61 tests it behind its own forwarding drops | 7513 |
| A MAC/IP moves between on-prem and cloud, and between nodes; duplicates are detected | no | #83 (edge to edge); `emulated`: move one between on-prem and the workload VTEP, require a higher sequence number, nothing sent to the old port, and a duplicate flag after five moves in 180 seconds (FRR's default; freeze is not set); `kind`: pod and VM moves | 7518 |
| The gateway MAC/IP both appliances advertise causes no MAC move, duplicate flag or remote entry on either | no: only the shared MAC is read | *draft* learning-off (after deploy and each takeover) | 7502, 7516 |
| Spanning-tree BPDUs and LLDP from on-prem stay on their segment, or what crosses is documented | no | `emulated`: send tagged PVST+ BPDUs and LLDP, count at the remote VTEP; repeat with #83 | 7516 |
| Full-size frames pass or are dropped as documented (DF, MSS) | no | *draft* dx-faults (underlay only); sized probes between stretched endpoints in `dx` and `ipsec`, then from a pod with `kind` behind its VPN endpoint; enforcement waits for 7709 | 7514, 7516, 7709 |
| A pod moved by a node drain is reachable again | no | `kind`: drain a worker, require the new pod's Type-2 route and traffic both ways | 7512 |
| NetworkPolicy and ClusterIP return traffic work across the stretch | no | `kind`: allow, deny and a service reached from on-prem | 7513 |
| Passing the BGP prefix limit drops the session, is reported, and recovers once the limit is raised and the session cleared (no restart timer is set) | no | *draft* prefix-limit; health check and alert report the peer down, not why | 7519 |
| MAC and VNI scale, storm containment | no | Periodic `emulated` runs at 100, 500 and 1000 MACs, with `bgp.max_prefix` above the route count | 7519 |

### Redundancy and failure

| Must work | Today | Add | Jira |
| --- | --- | --- | --- |
| LACP bundle, uplink loss, access link or appliance loss, and each rejoin (startup delay, DF return) | weak: traffic is checked after convergence, not through the fault or the rejoin | Numbered traffic through each fault and restore; *draft* multihoming-forwarding | 7502 |
| Aliasing and mass withdrawal move silent MACs before relearning | weak: the per-segment withdrawal is checked; MAC and next-hop moves only after a priming ping | `multihoming`: require both appliances to carry flows and the per-segment A-D routes; fail a link and send only toward silent MACs | 7502 |
| Relay loss and relay HA | no | #49; *draft* multihoming-forwarding; after #49, [move `ipsec` to `kind` with relay HA](https://github.com/openshift/evpn-gateway-appliance/pull/49#pullrequestreview-6298177876) | 7503 |
| FRR restart, graceful restart (stale routes expire, and BFD loss flushes them), relearning on the segment | weak: recovery after a restart, no loss measured | #74, #87 | 7502 |
| Detection and convergence time | weak: BFD state only. The design's 150 ms assumes timers no template sets | Timestamp fault, BFD, kernel change and first delivery in `multihoming` | 7519 |
| Power loss and unattended recovery | no | Hard kill and cold start of a VM | 7502 |
| Cable pull and protodown on real NICs | no | Hardware | 7502 |

### Transports and AWS

| Must work | Today | Add | Jira |
| --- | --- | --- | --- |
| WireGuard and IPsec carry the fabric | yes | | 7500 |
| IPsec: both tunnels lost, failover, AWS prefix filter | yes (`ipsec`; the lab downs the access link, since veth ignores protodown) | | 7500 |
| IPsec: nothing for the VPC leaves unencrypted | weak: counted with the lab's routes only; a more-specific uplink route sends it in the clear ([source audit](source-audit.md)) | Egress filter with 7511, then capture on the uplink with such a route | 7511 |
| IPsec: one of two tunnels lost | no | *draft* ipsec-single-tunnel | 7500 |
| IPsec: IKE rekey, NAT traversal, key or endpoint change under traffic | weak: unit tests of tunnel replacement against fakes | `ipsec`: a NAT hop, a rekey and a key change with a flow running | 7514 |
| VXLAN bypasses the relay over IPsec and Direct Connect | weak: only that the relay has no VXLAN device | Count UDP 4789 at both VTEPs and the relay in `ipsec`, `dx` | 7514 |
| Preflight refuses a small MTU and unacknowledged internet-mode limits | no | #56; blocked UDP shows only in the deploy's tunnel checks | 7501 |
| Direct Connect: virtual-interface checks, MTU and uplink faults | weak: `multihoming` runs it over a lab underlay and drops the uplink | #57 (fake AWS and `dx`); *draft* dx-faults | 7708 |
| AWS API: create, retry, wrong existing route, teardown leaves nothing | no | *draft* vpn-offline, extended to VPCs and instances | 7500, 7499 |
| A down AWS tunnel fails the health check and raises an alert | no | Fake `vpn_status` replies; at step 4, the `EGAVpnTunnelDown` Grafana alert | 7500 |
| Real tunnel algorithms, AWS rekey and replacement, Transit Gateway routing, path failover, throughput | no | Step 4 | 7514, 7520 |

### Lifecycle, security and operations

| Must work | Today | Add | Jira |
| --- | --- | --- | --- |
| Redeploy changes nothing; configuration survives reboot; teardown is clean | weak: few unchanged reruns, "reboot" restarts a container, a fresh EE rotates WireGuard keys | #73, #77, #88; compare state across a rerun (FRR reconciliation reports a change every run, so Molecule `idempotence` cannot); VM reboot | 7499 |
| A stretch or CUDN added or removed while others carry traffic | weak: Molecule changes one appliance, without traffic | #61; *draft* kind-day2 | 7513 |
| Upgrade and rollback of an appliance pair without losing traffic | no | #62 (two VMs), with traffic running | 7510 |
| Metrics served to allowed clients and refused to others; DF and tunnel series | weak: scraped with authentication off | One scenario with authentication on: allowed and refused scrape | 7751, 7763, 7764 |
| Alerts fire and resolve | weak: rules unit-tested on synthetic series | Prometheus beside `emulated`: hold a peer down | 7763 |
| Secrets stay out of logs and artifacts | weak: one marker in `ansible.log` | Scan every artifact of a failed run | 7511 |

Tracked by their own stories rather than here: AAP workflows (7509,
[#80](https://github.com/openshift/evpn-gateway-appliance/pull/80)), a Molecule scenario for every
role (7667) and published performance baselines (7523, 7524). Their runs reuse these labs.

**Missing from the product, so not testable yet:** BGP authentication and EVPN route policy, a host
firewall (nothing limits who can send VXLAN to a VTEP), SSH key rotation and IPsec fail-closed from
boot ([CORENET-7511](https://redhat.atlassian.net/browse/CORENET-7511),
[source audit](source-audit.md)); inner MSS and outer DF enforcement (7709); two workload clusters
with distinct ASNs (the relay expects one); a VPN backing up Direct Connect (one transport per
deployment). Type-5 routes, L3VNIs, IPv6 and dual stack are outside what the product configures.

## 1. By hand, now

No special host or pull secret:

```bash
make check OFFLINE=1   # lint, collection build and sanity, unit tests, IPsec render, alert rules
```

From `ansible/`, `ansible-playbook -i <inventory> playbooks/validate_inputs.yml` checks your inputs
without touching a host (needs the
[collection prerequisites](../../../ansible/README.md#prerequisites-control-node); an inventory with
no hosts passes without checking anything). On the
*draft* vpn-offline branch and on #57, the same `make check` also runs the VPN and Direct Connect
tasks against a fake AWS.

## 2. Emulation: local, kind and VMs

One x86_64 Linux host with rootful podman (`podman.socket` started), a pull secret and a
digest-pinned FRR build that carries
[openshift/frr#149](https://github.com/openshift/frr/pull/149). The labs scrape metrics with
`--disable-metrics-auth` ([image README](../../../image/README.md)), a lab-only setting.

```bash
sudo make ci-image ee-image
sudo make nested-ci-appliance-image CONTAINER_AUTH_FILE="$HOME/.docker/config.json" \
  FRR_IMAGE="${FRR_IMAGE:?set to a digest-pinned FRR image}"
sudo EGA_SCENARIOS=emulated test/e2e/run.sh
```

`EGA_STAGE=deploy` leaves the lab up and `EGA_STAGE=destroy` removes it. The
[test README](../../../test/e2e/README.md) covers remote hosts and Molecule. A pass is lab
evidence, not OpenShift or AWS qualification.

| Lab on `main` | Topology |
| --- | --- |
| `emulated` | One appliance, relay and simulated workload, eBGP across three ASNs |
| `kind` | The appliance and relay with a kind cluster running OVN-Kubernetes EVPN |
| `ipsec` (EL10) | Two multihomed appliances over IPsec to a simulated AWS VPN endpoint |
| `multihoming` (EL10) | Two appliances over Direct Connect mode, one Ethernet Segment, LACP edge |
| Molecule | The collection's roles alone |

EL10 labs need an EL10 kernel (a VM will do): current Fedora kernels reject FRR's multihoming
forwarding entries. Open PRs add labs you can run now from their branches: `dx` (#57),
`multi-vni` and `l2-pod` (#61) and `two-edge` (#83). #49 adds relay failover to `multihoming`,
and #62 a two-VM upgrade harness (`test/e2e/upgrade`). Queue drafts run the same way.

Two other labs would add what emulation cannot. Neither has been tried:

| Lab | Only it shows | Jira |
| --- | --- | --- |
| Bare-metal OpenShift 4.22+ with the appliance and relay as VMs over WireGuard (development only) | Supported release and nodes, a drain on real nodes, OCP update under traffic | 7512, 7518, 7519 |
| On-prem hardware ([CORENET-7774](https://redhat.atlassian.net/browse/CORENET-7774)) | Trunk and VMware settings, cable pull, protodown, line rate | 7502, 7520 |

On the cluster, `deploy.yml` only discovers the peers: set up FRRConfiguration, VTEP, EVPN CUDN,
RouteAdvertisements and underlay routes yourself
([setup-cluster.sh](../../../test/e2e/kind/setup-cluster.sh) shows most), and build the VM disks with
bootc-image-builder, which has no Make target yet.

## 3. CI without AWS

Every code PR already runs `make check`, Molecule and every `test/e2e/scenarios/*.env`, the last two
on a RHEL 10 EC2 instance that Test Platform provides. No AWS account of ours is needed and no AWS
service the product provisions is touched. A merged scenario runs on every code PR with no change in
openshift/release.

The queue, in order of what can merge soonest. Drafts are branches, not pull requests.

| | Change | Waits for |
| --- | --- | --- |
| 1 | Fail a scenario with no hosts; keep failure logs: [required-results](https://github.com/openshift/evpn-gateway-appliance/compare/main...dfarrell07:e2e/required-results) | Nothing |
| 2 | Fix untagged frames reaching every VNI; frame and route-target isolation and stray VLANs in `emulated`: [l2-isolation](https://github.com/openshift/evpn-gateway-appliance/compare/main...dfarrell07:e2e/l2-isolation) | Nothing |
| 3 | Exact routes, route targets and next hops per VNI; loss counted: [tighten-routes](https://github.com/openshift/evpn-gateway-appliance/compare/main...dfarrell07:e2e/tighten-routes) | 1 |
| 4 | VPN lifecycle against a fake EC2 API: [vpn-offline](https://github.com/openshift/evpn-gateway-appliance/compare/main...dfarrell07:e2e/vpn-offline) | Nothing; [#57](https://github.com/openshift/evpn-gateway-appliance/pull/57) edits the same CI image files |
| 5 | Session resets, MAC withdrawal and the BGP prefix limit in `emulated`: [prefix-limit](https://github.com/openshift/evpn-gateway-appliance/compare/main...dfarrell07:e2e/prefix-limit) (one PR) | Nothing |
| 6 | Refuse a multihoming pair that shares an ASN, in Molecule: [shared-asn](https://github.com/openshift/evpn-gateway-appliance/compare/main...dfarrell07:e2e/shared-asn) | Nothing |
| 7 | Lose one IPsec tunnel and keep traffic: [ipsec-single-tunnel](https://github.com/openshift/evpn-gateway-appliance/compare/main...dfarrell07:e2e/ipsec-single-tunnel) | [#88](https://github.com/openshift/evpn-gateway-appliance/pull/88) |
| 8 | Pod-to-host traffic with kernel checks: [kind-host-pod](https://github.com/openshift/evpn-gateway-appliance/compare/main...dfarrell07:e2e/kind-host-pod) | [#84](https://github.com/openshift/evpn-gateway-appliance/pull/84) |
| 9 | Open PRs; none turns a row to **yes** by itself: several VNIs [#61](https://github.com/openshift/evpn-gateway-appliance/pull/61), relay HA [#49](https://github.com/openshift/evpn-gateway-appliance/pull/49), MAC move between edges [#83](https://github.com/openshift/evpn-gateway-appliance/pull/83) | Review; #61 and #83 conflict |
| 10 | Direct Connect MTU and uplink faults: [dx-faults](https://github.com/dfarrell07/evpn-gateway-appliance/compare/4740f003...e2e/dx-faults) | [#57](https://github.com/openshift/evpn-gateway-appliance/pull/57), [#88](https://github.com/openshift/evpn-gateway-appliance/pull/88) |
| 11 | Kernel next hops through failover, forwarding entries in `kind` and traffic through a relay link outage: [multihoming-forwarding](https://github.com/dfarrell07/evpn-gateway-appliance/compare/ee58e9f5...e2e/multihoming-forwarding) and the multihoming half of [tighten-checks](https://github.com/openshift/evpn-gateway-appliance/compare/main...dfarrell07:e2e/tighten-checks) | [#49](https://github.com/openshift/evpn-gateway-appliance/pull/49), 3 |
| 12 | Learning off on every VXLAN port; the gateway MAC never moves: [learning-off](https://github.com/openshift/evpn-gateway-appliance/compare/main...dfarrell07:e2e/learning-off) | 11 |
| 13 | Broadcast isolation and per-VNI membership for a stretch added on day 2: [kind-day2](https://github.com/dfarrell07/evpn-gateway-appliance/compare/e2e/kind-host-pod...e2e/kind-day2) | 8, [#61](https://github.com/openshift/evpn-gateway-appliance/pull/61); the health check must first wait for a new VNI |

Also in review and adding coverage:
[#56](https://github.com/openshift/evpn-gateway-appliance/pull/56),
[#62](https://github.com/openshift/evpn-gateway-appliance/pull/62),
[#74](https://github.com/openshift/evpn-gateway-appliance/pull/74),
[#87](https://github.com/openshift/evpn-gateway-appliance/pull/87). `ipsec` must opt in to workload
health checks once #84 merges.

Then write, in this order. Each runs by hand first and gates once merged.

1. Loss through each failure, and broadcast delivery during DF takeover.
2. MAC/IP mobility (in `emulated` first), duplicate detection; session resets in `kind`.
3. BPDUs and LLDP from on-prem.
4. IPsec rekey, NAT traversal and key change under traffic; MTU probes.
5. Day-2, reboot, upgrade and rollback with a flow running.
6. Fake-AWS cases: partial provisioning, a route that points elsewhere, teardown that leaves
   nothing, a down tunnel. The [source audit](source-audit.md) expects some to fail today.
7. NetworkPolicy, ClusterIP, alerts and refused metrics scrapes.
8. Scale, storm and soak runs, as periodics. They report numbers and gate only once an owner sets a
   budget.

Rules for these tests:

- Each scenario runs the collection's `deploy.yml`, health check included, from the test EE, as
  AAP does, then test-collection checks. No pytest layer will be built.
- A new check joins an existing scenario unless it needs another topology or deploy configuration.
- A negative check (no leak, no cleartext, refused) first shows the probe working.
- Ping through faults a path should survive; where it should recover, wait for route state, then
  require zero loss. Only a warm-up echo may be retried, and no job is rerun past a flaky check.
- A fault test removes its fault even when it fails, then waits for tunnels, sessions and traffic.
- A failed run keeps FRR and IPsec journals and kernel networking state, never `ip xfrm state`
  (it prints keys) or kubeconfigs.
- A scenario declares the inventory groups that must have hosts, because Ansible skips a play with
  no hosts and still succeeds.
- One Prow job runs every scenario in turn; past 90 minutes, split it rather than drop scenarios.

## 4. AWS by hand

This needs your own AWS account, nothing from Test Platform. On an existing deployment, run only
`health-check.yml`.

A new deployment needs one thing first. Provisioning creates stock CentOS hosts, and only the
appliance image ships the FRR service, so `deploy.yml` fails on them. Use an AMI of that image once
one boots on EC2 (set `evpn_aws_infra_router_ami`; its SSH access path is
[unproven](source-audit.md)), or the [aws-frr-fixture](https://github.com/openshift/evpn-gateway-appliance/compare/main...dfarrell07:e2e/aws-frr-fixture) draft, which installs FRR on a
stock EL10 host.

Then set `tunnel.type: ipsec`, `evpn_aws_infra_admin_cidr` and the customer gateway address and run
`provision-aws.yml`, which writes `inventory/hosts.yml`. Check it before going on: with no
appliances listed, the machine running Ansible is configured as one. For a standalone workload, list
the provisioned workload router in `cloud_workload` with its `private_ip`, install the test
collection from `test/ansible/` and run its [`deploy_workload`](../../../test/ansible/README.md)
playbook to configure that router. If `cloud_workload` is empty, `deploy.yml` discovers peers from a
cluster.

Run `deploy.yml` and `health-check.yml` ([collection README](../../../ansible/README.md)), then send
traffic both ways yourself: the health check sends none. With the [Grafana
alerts](../../../monitoring/README.md) set up and both tunnels up, hold one down until
`EGAVpnTunnelDown` fires, typically after 15 to 20 minutes, then restore it and watch the alert
clear. Run `teardown.yml` and `teardown-aws.yml`. Provisioning is not rerunnable until
[#81](https://github.com/openshift/evpn-gateway-appliance/pull/81) merges, so check the account for
anything left behind before provisioning again.

Without an on-prem lab, use an EC2 customer gateway behind NAT and a standalone workload VTEP.
That qualifies the transport, not a path to an OpenShift pod.

The step 4 run covers VPN only. After #57, check Direct Connect separately on an existing customer
virtual interface and gateway: the Transit Gateway return route, traffic both ways and the MTU.

OpenShift EVPN is supported only on bare metal, so AWS results are evidence, not support, until
decision 18 says otherwise.

## 5. CI on AWS

CI adds repetition.

### Transport canary

The step 4 run over Site-to-Site VPN, automated per trusted PR, with rekeys, tunnel replacement and
a stopped relay in a periodic. It runs on `main` first; PR runs need Test Platform to accept PR code
holding the account's credentials, at
[revisions approved outside PR code](ci-bootstrap-spec.md#credential-boundary).

### Full-stack qualification

A periodic with real AWS and OpenShift and the on-premises side emulated on EC2, as the VPN plan
[proposes](site-to-site-vpn-plan.md) and 7708 needs. It is the only automated path to a pod across
AWS.

Both need one
[Test Platform request](https://github.com/openshift/evpn-gateway-appliance/pull/42#discussion_r4616321409)
under decision 11: a funded account used only by these lanes (VPN readback returns pre-shared keys),
a restricted cluster profile, cleanup that survives cancellation and a budget alarm.

## Open questions

Proposals until [kickoff-decisions.md](kickoff-decisions.md#decisions-at-a-glance) records an
owner, date and link.

| Question | Proposal | Decides |
| --- | --- | --- |
| Stretches reach each other by routing, against 7513's isolation criterion. Fix or change it? | Block forwarding between stretch subnets | 7498 owner, PM, Architecture |
| Who owns the canary? Decision 20 puts it outside 7500 | A story under 7498 with one named engineer | 7498 owner |
| 7695 asks for a lane independent of containerlab | Accept the merged `kind` check (#26), which still uses containerlab, and change the criterion | 7695 assignee |
