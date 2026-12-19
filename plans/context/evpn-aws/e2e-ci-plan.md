# End-to-end CI

What EVPN must do, what tests prove today and where each missing proof goes, climbing five steps
from least blocked to most, with each test on the lowest step that can carry it and no step waiting
for a later one. Reviewers: the [end-to-end test plan](#end-to-end-test-plan) lists each test, its proof today and its planned proof levels,
and [Proposed implementation](#proposed-implementation) lists the eight branches that build them, with the open PRs to review now
and the order the drafts follow once they land in [step 3](#3-ci-without-aws). Image boot, AMI
import and release gates stay in the
[BIB contract](bib-configuration-spec.md#disk-validation-and-aws-lifecycle) and the
[pipeline plan](pipeline-spec.md#3-integration-gates-and-test-infrastructure).

| Step | Needs | Adds |
| --- | --- | --- |
| [1. By hand, now](#1-by-hand-now) | podman | Source, input and fake-AWS tests |
| [2. Emulation](#2-emulation-local-kind-and-vms) | A Linux host, a pull secret, a pinned OpenShift FRR image | Real kernels: control plane, traffic, failures |
| [3. CI without AWS](#3-ci-without-aws) | Reviewed PRs | The same tests on every code PR |
| [4. AWS by hand](#4-aws-by-hand) | An AWS account and a bootable appliance (not ready yet) | Real Transit Gateway, VPN, Direct Connect, AMI |
| [5. CI on AWS](#5-ci-on-aws) | A Test Platform account | Those, repeated |

## Proposed implementation

The tests below are built, not only planned: eight branches (the MAC pin and seven PRs) on the author's fork, stacked on `main` at `00cb8abc`, each tested per commit
with `make check OFFLINE=1`. Each is offered as a pull request once its "after" cell has landed, in the order of the table (detail
and rules in [step 3](#3-ci-without-aws)). The "Proves" column names the rows where the branch carries a per-PR check, in whole or in part (the row's Per-PR CI cell says which part, and what is still owed); it names the rows of the [end-to-end test plan](#end-to-end-test-plan)
the branch carries in per-PR CI.

| Branch | Head | Commits | What it adds | Proves | Owed | After |
| --- | --- | --- | --- | --- | --- | --- |
| [MAC pin][mac-pin] (`e2e/mac-pin`) | `af7dd0a5` | 1 | Pins the on-prem bridge and VXLAN port MACs, so a stale gateway MAC no longer leaks into EVPN routes (a product change) | T6 (a Molecule check of the pinned MACs; makes the `kind` route check deterministic) | none | none |
| **PR 1** [pr-teardown] (`e2e/pr-teardown`) | `32518342` | 4 | Required results per scenario, diagnostics for every failed run with a secret scan, clean teardown on every transport, `make appliance-frr-check`, `EGA_REPEAT` | T22, T26 | none | #88 |
| **PR 2** [pr-l2] (`e2e/pr-l2`) | `53965a60` | 13 | Exact VTEPs, route targets and next hops; shared on-prem ASN refused; full-size frames; ARP suppression; the health check failing on a broken fabric; the L2 isolation fix with its frames; BPDU and LLDP behaviour | T1, T2, T4, T5, T6, T16, T17, T23 | T4 L3 probe (once the product fix lands) | PR 1, MAC pin |
| **PR 3** [pr-restarts] (`e2e/pr-restarts`) | `3246828c` | 10 | Numbered traffic across FRR restarts, IPsec reruns and restarts, relay session resets, the prefix limit, host withdrawal and the MAC move, each with a stated bound | T8, T9, T10, T13, T15, T17, T22 | T8 hops other than the relay sessions; T10 cutover and rollback; T15 scale | PR 2, #88 |
| **PR 4** [pr-ops] (`e2e/pr-ops`) | `94259bdb` | 9 | Configuration changes, metrics and alerts, the AWS API against fakes, a bounded FRR reload stress (opt-in periodic) | T13, T21, T22, T23, T24 (API half) | none | PR 1 |
| **PR 5** [pr-kind-next] (`e2e/pr-kind-next`) | `dd2533a4` | 10 | The `kind` lane: pods both ways (ping, HTTP, UDP), fragments and large packets, broadcast isolation, a day-2 stretch whose rerun leaves WireGuard alone, CUDN removal and recreation with every numbered ping answered once, FRR crashes on the appliance and the relay | T1, T4, T6, T13, T16, T21, T22 | T9 pod and VM moves; T14 | PR 3, #88, #73, #49, #61, MAC pin |
| **PR 6** [pr-multihoming-next] (`e2e/lab-pr6-ab6c30de`) | `ab6c30de` | 17 | Multihoming: per-VNI forwarding, one broadcast per stretch after a takeover, access-link and appliance faults, relay link-down, under numbered traffic | T1, T2, T3, T6, T11, T12 | T2 ping from on-prem; T3 multicast, unknown unicast, both-active; T11 LACP loss, uplink alone, silent MACs; T12 relay kill, ECMP, kernel routes; T23 DF series (7763) | #49, PR 2 |
| **PR 7** [pr-dx-ipsec-next] (`e2e/lab-pr7-c0472571`) | `c0472571` | 7 | One IPsec tunnel lost, orderly and silent; Direct Connect MTU and carrier loss, under numbered traffic (the branch carries #57's first commit until #57 lands); policy rules and every route table checked after teardown | T16, T17, T18, T22 | T12 and T13 on `ipsec`/`dx`; T17 rekey, NAT, blocked UDP, unencrypted egress; T18 VIF BGP fault; T19; T23 tunnel series (7764); T25 blocked UDP | #57, PR 3 |

Open pull requests the table also leans on: #49 (relay HA, multihoming), #57 (Direct Connect), #61 (multi-VNI lifecycle), #62
(bootc upgrade VMs), #73 (fresh execution environment), #83 and #87 (MAC move and Ethernet-segment flush), #88 (teardown restarts
FRR) and #92 (flood check).

No branch carries T7 (the relay supports one workload ASN), T20 or T27 (each needs a real AWS or NSX environment first). "Owed" is the work a branch is the planned home for; the matching Per-PR CI cells say `owed` and the same PR number.

## Where it stands

Checked against `main` at `00cb8abc` (#70, #91 and #84 merged) on 2026-12-16. Broken now: rows marked **fails today**, a
redeploy from a fresh execution environment (EE, #73) and FRR on a new AWS deployment
([step 4](#4-aws-by-hand)). Every other gap is missing proof.

Done means every row below is **yes**, or its Add cell names what it waits for: hardware, a step 4
run, a product story, an upstream FRR release or an owner's budget. Step 4 is done when one run provisions, deploys, passes the health check,
passes traffic both ways, raises and clears a tunnel alert, and tears down leaving nothing; step 5
when that run needs nobody.

## Coverage

A data-plane or failure behaviour is covered when a test sees it in kernel state or packets, not only in BGP. **yes**
means every code PR asserts it on `main`, **weak** that less is asserted than the row says, **no**
that nothing asserts it. "Add" is the missing test and where it runs; `#N` is an open PR, and a
*draft* `name` is that work inside the assembled `pr-*` branch of the [PR table](#3-ci-without-aws), on the author's fork, linked by
commit and not yet a PR (the links go when the work becomes a PR or is dropped). Each Add cell ends with what turns the row to **yes**, or why it stays weak. Jira
keys are CORENET stories; criteria with no row are [not covered here](#not-covered-here). A
*stretch* is one VLAN carried to AWS as one VNI; the *relay* is the FRR router between the
appliances and the workload cluster.

Already asserted on every PR: sessions through the relay (`emulated`, 7508); workload peering with CUDN,
VTEP and RouteAdvertisements accepted (`kind`, 7512); Ethernet Segment membership and designated forwarder (DF) election
(`multihoming`, 7502); WireGuard and IPsec carrying the fabric, and IPsec losing both tunnels,
failing over and filtering AWS prefixes (`emulated`, `ipsec`, 7500).

### EVPN control plane

| Must work | Today | Add | Jira |
| --- | --- | --- | --- |
| Each VNI has exactly the expected Type-3 VTEPs, Type-2 MAC/IPs and route targets, and next hop still the originating VTEP across all three ASNs | weak: any VTEP address passes; Type-2 only in `multihoming`, `ipsec` and one `kind` pod; route targets not read; next hops inferred from traffic | [*draft* tighten-routes][tighten-routes]; #61. Yes after both | 7513, 7517 |
| Invalid VNIs, ASNs or transport settings, and a multihoming pair sharing an on-prem ASN, are refused before deploy | weak: Molecule `validation` contract cases; both roles refuse a shared ASN, no case | [*draft* shared-asn][shared-asn]. Yes after it | 7499, 7502 |
| Every BGP session recovers from a reset | weak: an FRR kill passes once any one session returns | [*draft* prefix-limit][prefix-limit] (each relay session); [*draft* kind-restarts][kind-restarts] (appliance and relay FRR crashes in `kind`); IPsec underlay sessions in `ipsec`; each reset under numbered traffic (a relay reset once stalled traffic for about 120 s with every session back up). Yes once every hop is reset somewhere | 7517 |
| A withdrawn MAC leaves BGP and the kernel | weak: only a failed link's per-segment route | [*draft* prefix-limit][prefix-limit] (cuts one host's port and flushes its local neighbor and FDB entry by hand, so natural ageing is unmeasured; the workload must lose the Type-2 routes, VXLAN and bridge entries and the learned neighbor, keep its flood entry, then relearn). Yes after it, for a forced withdrawal | 7513 |

### Data plane

| Must work | Today | Add | Jira |
| --- | --- | --- | --- |
| Known unicast both ways between real endpoints, pods included | weak: `multihoming`, `ipsec` lossless to a simulated workload; `emulated` tolerates 50%; `kind` reaches one pod from on-prem only | *drafts* [tighten-routes], [kind-host-pod]; [*draft* kind-pod-traffic][kind-pod-traffic] (UDP both ways; kind-host-pod's HTTP covers TCP). Yes after all three | 7513, 7516 |
| The kernel forwards only where BGP says, with no data-plane learning | weak: `ipsec` checks a rejected prefix stays out of the kernel; per-VNI bridge FDB entries and the kernel next hop after failover are not read | *drafts* [kind-host-pod], [pr-multihoming]. Yes after both | 7502 |
| Broadcast, unknown unicast and multicast reach each member once and never return to their segment | no | [*draft* pr-multihoming][pr-multihoming] (one broadcast per stretch reaches the edge once after each takeover; its multicast probe is still owed); numbered frames during takeover; a broadcast and a multicast probe sent from the edge return zero copies through the peer appliance. Unknown unicast needs its own check; 7784 leaves it out. #92 (opt-in flood check, one copy at the edge) overlaps it: whichever lands second drops the duplicate. Stays weak until 7784 fixes duplicates on the edge | 7502, 7516, 7784 |
| ARP is answered locally; the anycast gateway survives takeover and its MAC never moves | weak: suppression flag and shared MAC read | [*draft* arp-suppression][arp-suppression] (`emulated`: on-prem ARP answered without crossing VXLAN, crossing again once withdrawn); [*draft* pr-multihoming][pr-multihoming] (no MAC move, duplicate flag or remote entry for the gateway on all three stretches after deploy and each takeover; reachability from the pod on the first stretch only). Yes after both; weak until a pod reaches the gateway on the other two stretches too | 7502, 7516 |
| One stretch's frames and routes never appear on another, and only configured VLANs enter a VNI (L2) | no: untagged frames reach every VNI, **fails today** | [*draft* l2-isolation][l2-isolation] (fix, frames, foreign route target, stray VLANs); [*draft* kind-day2][kind-day2] (broadcast). Yes after both | 7498, 7508, 7513 |
| Stretches cannot reach each other by routing (L3) | no: the appliance routes between them, **fails today** | A product fix, then probes in `emulated` and `kind`; #61 tests it behind its own forwarding drops. Yes after the fix | 7508, 7513 |
| A MAC/IP moves between on-prem and cloud and between nodes, a GARP updates remote entries, and a flow survives cutover and rollback; duplicates are detected | no | #83 (edge to edge); [*draft* mac-move][mac-move] (`emulated`: higher sequence number, nothing to the old port, duplicate flag after five moves in 180 s, FRR default, no freeze); `kind`: pod and VM moves with a GARP and a flow running. Yes after mac-move and the `kind` moves | 7518 |
| Spanning-tree BPDUs and LLDP from on-prem stay on their segment, or what crosses is documented | no | [*draft* l2-control-frames][l2-control-frames] (`emulated`: tagged PVST+ and tagged 802.1D BPDUs cross their stretch; the bridge runs no STP, so this is expected and asserted; LLDP stays link-local and untagged BPDUs reach no VNI); again with #83. Yes after it | 7516 |
| Full-size frames pass or are dropped as documented (don't-fragment, MSS); the CUDN MTU is the inner MTU | no | *drafts* [pr-dx-ipsec] (1500-byte don't-fragment pings over the stretch, both ways, in `dx`), [budget-frames] (`emulated`, `ipsec`) and [kind-pod-traffic] (from a pod); `kind` reading the CUDN MTU is still owed; a full-size don't-fragment frame across each failover path (the second IPsec tunnel, the other appliance) is also owed; then in `dx`, `ipsec` and `kind`: UDP at the inner MTU delivered while one byte over is dropped unfragmented, and a TCP SYN captured on both sides of the appliance, its MSS above the inner MTU minus 40 going in and at most that coming out, in both directions, with ICMP fragmentation-needed blocked (a transfer that merely finishes proves nothing). Stays weak until 7709 enforces MSS and don't-fragment | 7508, 7514, 7516, 7520, 7709 |
| A pod moved by a node drain is reachable again | no: the `kind` pod is a bare pod, which a drain deletes | `kind`: run it under a Deployment, drain its worker, require the new pod's Type-2 route, the old pod's Type-2 route and remote FDB entry gone, and traffic both ways; also kill the worker's node container under numbered traffic and require the same. Yes after it | 7512, 7519 |
| Passing the BGP prefix limit drops the session, is reported, and recovers once the limit is raised and the session cleared (no restart timer) | no | [*draft* prefix-limit][prefix-limit] (lowers the limit on one relay peer; the appliance's own limit is not tested). Stays weak: health check and alert report the peer down, not why | 7519 |

### Redundancy and failure

| Must work | Today | Add | Jira |
| --- | --- | --- | --- |
| LACP bundle, uplink, access link or appliance loss, and each rejoin (startup delay, DF return) | weak: traffic checked after convergence only | *Drafts* [tighten-routes] (access-link and appliance outages; the rejoin after each is not measured) and [pr-multihoming] (each link and relay fault), with numbered traffic; #87 (a MAC present before the ES attaches is flushed; its lab seeds a static entry). Yes once measured loss bounds replace today's guesses; cable pull needs hardware | 7502, 7519 |
| Aliasing and mass withdrawal move silent MACs before relearning | weak: per-segment withdrawal checked; moves only after a priming ping | `multihoming`: both appliances carry flows; fail a link, send only toward silent MACs. Yes after it | 7502 |
| Relay loss and relay HA, with BGP ECMP toward both relays | no | #49; [*draft* pr-multihoming][pr-multihoming]; both relays' paths installed (no PR reads them); `ipsec`: restart the relay's FRR with numbered traffic, so tunnels survive, the loss stays within the restart bound and BGP recovers. Yes after all four | 7503 |
| FRR restart, graceful restart (stale routes expire, BFD loss flushes them), power loss and cold start | weak: recovery after a restart, no loss bound (one lab run: a full graceful restart on FRR 10.6.2 lost 189 echoes; 5 to 21, or 1 to 4 s, on 10.4.3) | numbered traffic through an appliance and a relay FRR restart in `emulated`, `ipsec` and `dx` ([*draft* frr-restart-loss][frr-restart-loss], `emulated` only so far), losing echoes in one run of at most 20 s ([rules](#3-ci-without-aws)); a hard kill and cold start of an appliance's container in `emulated` and `multihoming` (no KVM needed; only bootc and kernel persistence need a VM); after a relay kill, routes through it leave the kernel within the BFD detect time in `multihoming` (#49 asserts the BFD peer goes down at every workload speaker; the kernel flush is still owed). Stale-timer expiry waits for an FRR with EVPN graceful restart. Yes after these, weak on the timer and on the pinned FRR | 7502 |

### Transports and AWS

| Must work | Today | Add | Jira |
| --- | --- | --- | --- |
| IPsec: nothing for the VPC leaves unencrypted | weak: lab routes only; a more-specific uplink route sends it in the clear ([source audit](source-audit.md)) | Egress filter with 7511, then capture with such a route. Waits for 7511 | 7511 |
| IPsec: one of an appliance's two tunnels lost (losing both is asserted) | no | [*draft* pr-dx-ipsec][pr-dx-ipsec] (an orderly delete, and a silent cut of IKE and ESP to one endpoint with numbered traffic both ways, losing echoes in one run no longer than the BGP hold time plus twice the DPD delay plus the retransmit timeout; lab: last loss 31 to 77 s after the cut). Yes after it | 7500 |
| IPsec: the negotiated suite ([step 4](#4-aws-by-hand), check 1); IKE rekey, NAT traversal, key or endpoint change under traffic | weak: unit tests of tunnel replacement against fakes; the `ipsec` simulator has no NAT | Proposed: `ipsec` reads the negotiated proposal, and runs behind an emulated NAT hop (NAT-T) with an IKE and a Child SA rekey (forced, or short lifetimes on the simulator: a natural rekey comes 51 to 55 minutes in), a key change and an endpoint change under a flow. Yes after these; AWS's side in [step 4](#4-aws-by-hand) | 7500, 7514, 7520, 7708 |
| VXLAN runs directly between VTEPs, bypassing the relay | weak: only that the relay has no VXLAN device | Count UDP 4789 at both VTEPs and the relay in `ipsec` and `dx`. `kind` sends the workload CIDR through the relay by design, so there the relay may carry the packets but terminates no VXLAN; [step 4](#4-aws-by-hand) check 1 counts it on the real Transit Gateway path. Yes after it | 7512, 7514, 7520 |
| Preflight refuses a small MTU and unacknowledged internet mode and audits workload MTU; blocked UDP fails the deploy's tunnel checks | weak: refusals against canned inputs on every PR (`test/preflight`, merged in [#56](https://github.com/openshift/evpn-gateway-appliance/pull/56)); blocked UDP untested | #57 for Direct Connect; blocked UDP in `ipsec` and `emulated` (WireGuard), after deploy. Yes after them | 7501 |
| Direct Connect: virtual-interface checks, MTU and uplink faults | weak: `multihoming` over a lab underlay drops the uplink | #57 (fake AWS and `dx`); [*draft* pr-dx-ipsec][pr-dx-ipsec]. Yes after both; real VIFs in step 4 | 7501, 7708 |
| AWS API: create, retry, wrong existing route, teardown leaves nothing and spares other projects | no | [*draft* vpn-offline][vpn-offline] (partial-failure retry, an already-correct return route, project-scoped lookups and teardown; a wrong-target existing route is not yet exercised), extended to VPCs and instances, including an internet gateway left detached by a failed attach (#81), whose teardown must still delete the VPC; a second project's resources survive teardown; a WireGuard teardown with a leftover project VPN; a second run against the fake keeps the VPC and subnet IDs and creates nothing (7787) or refuses before any create (7500, which #81 does), and the owner picks which. Yes after both | 7500, 7499, 7787 |
| A down AWS tunnel or a broken fabric fails the health check | no | [*draft* vpn-offline][vpn-offline] (fake `vpn_status` replies: a transient DOWN is retried, a persistent one fails); [*draft* health-negative][health-negative] (a relay VXLAN device, FRR stopped on an appliance and a shut neighbor each fail the check, then it passes again); owed: a product guard for an empty on-prem peer list and for Direct Connect (#56 guards the IPsec and WireGuard workload lists) with a `test/preflight` case, then that fault in `emulated`; and in a multihoming pair, where the per-VNI remote-VTEP check passes on the peer appliance alone, shutting the workload's VXLAN device must fail the check naming that VNI. Yes after them; the real alert in step 4 | 7500 |

### Lifecycle, security and operations

| Must work | Today | Add | Jira |
| --- | --- | --- | --- |
| Redeploy changes nothing; configuration survives reboot; teardown is clean | weak: few unchanged reruns, "reboot" restarts a container, a fresh EE rotates WireGuard keys; known leftovers: the IP-forward sysctl file after teardown and old policy rules after a VPC CIDR change | #73, #88; *drafts* [ipsec-rerun], [emulated-teardown] (it also tears `multihoming` down and redeploys it, and fails on leftover `evpn mh` settings, the #88 bug; the Type-4 and DF recheck after the redeploy is [mh-redeploy-health], held), [config-changes]; then a rerun comparison in `emulated` and `multihoming` under numbered traffic (each `emulated` rerun from a fresh EE lost echoes before #73; FRR reconciliation always reports a change, so not Molecule `idempotence`), a deploy killed midway and rerun to convergence and a VM reboot after which a fresh MAC's Type-2 reaches the peer; also owed, a start-order check (`frr-container.service` waits only for `payload-load.service`: assert the order from the image source, then stop FRR, take the `ega-*` connections down, restart both and expect the multihoming recovery to pass). Yes after all of them | 7499, 7510 |
| A stretch or CUDN added or removed while others carry traffic; a removed VNI, VTEP or CUDN leaves BGP and the kernel | weak: Molecule changes one appliance, no traffic | #61 (its `multi-vni` scenario adds, deletes and recreates a stretch's CUDN, and checks the pod routes withdraw); *drafts* [kind-day2] and [kind-recreate] keep only what #61 lacks, so fold them into its lifecycle once it lands: broadcast on the new stretch, Type-3 and kernel flood entries withdrawn and restored, and one lossless VM-to-pod stream on another stretch through the CUDN's deletion and recreation (traffic during the stretch addition and VTEP removal is still owed); `kind`: remove one of two VTEPs, require only its entries gone. Yes after #61 and these, with traffic on the others | 7513 |
| Upgrade and rollback of an appliance pair without losing traffic; failed validation rolls back to the prior image | no | #62 (two bootc appliances), plus traffic across the serial upgrade. Yes once its lane runs in CI, which needs KVM: the runner is a virtualized `m6i.xlarge` without `/dev/kvm`, so a metal or nested-virtualization instance type is an owner's cost call. Only the VM reboot and bootc persistence checks need the same runner | 7510 |
| Metrics served only to allowed clients, DF and tunnel series; alerts fire and resolve | weak: scraped with authentication off; rules unit-tested on synthetic series | [*draft* monitoring][monitoring] (`emulated`: node_exporter on loopback, the rules' series served, EGABgpSessionDown only with a session shut); a remote scrape refused; Prometheus holding a peer down; `multihoming`: DF series and alert once 7763 ships; `ipsec`: tunnel series once 7764 ships. Stays weak until 7751 adds authentication | 7751, 7763, 7764 |
| Secrets stay out of logs and artifacts | weak: one marker in `ansible.log` | [required-results] (once its exit trap is installed, the log and artifacts are scanned on every exit for the test pre-shared key marker and private-key formats); extend it to every artifact of passing and failing runs and to the WireGuard private keys, grepping for the run's own key values. Yes after it | 7500, 7511 |

### Not covered here

| Criterion | Why | Owner or wait |
| --- | --- | --- |
| BGP authentication, peer and endpoint restriction (a host firewall), SSH key rotation, bridge exposure review, IPsec fail-closed from boot | Missing from the product ([source audit](source-audit.md)) | 7511 |
| FIPS mode on image mode | An image assertion, not a network test | [Image contract](containerfile-refactor-spec.md#required-outcomes), 7511 |
| Broadcast-storm containment | The product configures no storm control; a flood on one stretch in `emulated` would record the blast radius (report only until a product story) | 7519 |
| NetworkPolicy and ClusterIP return traffic across a stretch | A networking-spec handoff proposal; no story names a test for it | 7513 owner |
| A second workload cluster with a distinct ASN; route isolation between clusters | The relay expects one workload ASN | 7517 |
| A VPN backing up Direct Connect | The product has one transport per deployment, but the `EGADxVirtualInterfaceBgpDown` text mentions a VPN backup; one of them is wrong | 7498 |
| Physical trunk, VMware port security, cable pull, line rate; supported OCP release, drain on real nodes, OCP update under traffic | Needs on-prem hardware or a bare-metal OpenShift lab | 7774, 7502, 7512, 7518, 7519, 7520 |
| Approved, pinned FRR and node-exporter images; the extracted metrics binary | Image and payload checks | [Pipeline plan](pipeline-spec.md#runtime-payload-corenet-7505), 7505 |
| Throughput and latency baselines, per-transport limits, the WireGuard relay bottleneck, VPN ECMP; absolute convergence numbers | Measurements on AWS and hardware; report, gate once budgeted | 7501, 7519, 7520, 7523, 7524 |
| Convergence at 100, 500 and 1000 MACs | A report-only test in `emulated` and `multihoming` (the simulator learns hosts); not drafted | 7519 |
| AAP templates, surveys, GitOps, RBAC, approval | Own story, [#80](https://github.com/openshift/evpn-gateway-appliance/pull/80); reuses these labs | 7509 |
| A Molecule scenario for every role | Own story | 7667 |
| Publishing, documentation, Automation Hub, and the security and release reviews | Not tests | 7499, 7512, 7522, 7524 |
| Type-5 routes, L3VNIs, IPv6, dual stack | Outside what the product configures | None |

## End-to-end test plan

One row per test, built from the [Coverage](#coverage) tables and kept compact: the Coverage rows stay the detail and this
section does not replace them, and the plan's wider scope (coverage gaps, the five steps, the owed work) is kept. The baseline is
Phase 6 of the task breakdown (CORENET-7516 to 7520, [delivery plan](delivery-plan.md)); the table goes beyond it where the
Coverage calls for it (day-2 changes, redeploy and upgrade, alerts, the AWS lifecycle, preflight, secrets). Each row cites the
Jira keys that carry the behaviour, and a row never claims more than its Coverage row turning to **yes**. The branches that
implement the per-PR CI column are in [Proposed implementation](#proposed-implementation); the numbers in the first column are the
ones that table cites.

A test can carry several proof levels, and a high-value test runs at every layer that can carry it, in emulation and on the real
environments, not on the lowest layer alone: emulation finds a fault on every PR for little cost, and a real environment shows
what a lab underlay cannot.

- **Per-PR CI**: runs on every code PR in a lab scenario (`emulated`, `multihoming`, `ipsec`, `dx`, `kind`) with no AWS account,
  NSX or hardware ([step 3](#3-ci-without-aws)).
- **Automated qualification CI**: runs without a person but not on every PR: a periodic or release lane, an OpenShift payload lane
  ([qualification lanes](pipeline-spec.md#ocp-qualification-lanes)), or the AWS runs of [step 5](#5-ci-on-aws).
- **Manual qualification**: a person runs it on a real environment and records the result.

Release stages follow the same split. For tech preview, do everything possible in emulation, per-PR and periodic. For GA, add the
real-environment runs, by hand first and then automated. The Internet transport mode's tests (7514) follow this too.

AWS and NSX are the same kind of limit: a real environment that some tests need and that CI cannot use today. Both block the
automated qualification level outright, and block the manual level only for a person without access. Emulation stands in for both until
they are available; where a row's automated cell says none, its AWS or NSX run is manual-only until the environment can be automated.
Lab hardware is the third such environment, manual by nature.

| Environment | What the tests use it for | Blocks | State today | What unblocks it |
| --- | --- | --- | --- | --- |
| **AWS** | Real Transit Gateway, VPN and Direct Connect behaviour, the negotiated IPsec suite, the AWS API, a pod across AWS (the rows with AWS in the Needs column) | Automated qualification CI always; manual qualification until an appliance boots on EC2 ([step 4](#4-aws-by-hand)) | No account for CI; a new AWS deployment from the playbooks cannot start FRR | A funded Test Platform account, a restricted cluster profile and a booting appliance ([step 5](#5-ci-on-aws)) |
| **NSX** | Real VM migration and MAC mobility, port security and the trunk on a VMware segment (the rows with NSX in the Needs column: T1 to T5, T9, T10, T27) | Automated qualification CI always; manual qualification except through CNV's lab | One lab exists (CNV's VCF9/NSX, on Red Hat's internal network, which public CI clusters cannot reach); no EVPN run on it yet | CNV hosts the runs ([pipeline plan](pipeline-spec.md#transports-and-labs)); automation needs a runner on that network |
| **Lab hardware** | Physical switches, cable pulls, power loss, bare-metal node drains, throughput baselines (T5, T11, T13, T14, T15) | Manual qualification only: a person at a rack; no CI | No lab assigned | A named lab and an owner |

Tests that need none of these run fully in emulation. "Needs" in the table names the environments a row's automated and manual cells use.
The planned levels are proposals until the owners agree to them; "Today" is checked against `main`, and **yes**, **weak** and
**no** mean what they mean in [Coverage](#coverage).

| # | Test | Procedure | Today | Per-PR CI | Automated qualification CI | Manual qualification | Needs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| T1 | **Unicast TCP and UDP both ways** (7516) | Numbered UDP and a TCP stream between an on-prem host and a workload pod, and between the on-prem host and a cloud-side host, on each stretch, both directions; no loss on a quiet fabric | weak: lossless to a simulated workload in `multihoming` and `ipsec`; `emulated` tolerates 50%; `kind` reaches one pod from on-prem only | numbered pings: `multihoming`, `ipsec` (PR 2, PR 6); `kind` both ways: ping, HTTP and UDP single requests, no numbered stream or loss count (PR 5); the TCP stream is owed | OpenShift payload lane | AWS: a pod and a cloud-side host ([step 4](#4-aws-by-hand)); NSX: a VM per stretch as the on-prem host | AWS, NSX |
| T2 | **ARP and anycast gateway** (7516, 7502) | Ask for the gateway's MAC from on-prem and from a pod; answered without crossing VXLAN, same MAC after a takeover, no MAC move or duplicate flag | weak: suppression flag and shared MAC read | `emulated` ARP suppression (PR 2); `multihoming`: the gateway MAC local, not duplicated and not moved on all three stretches, the pod's ping on the first stretch (PR 6); the ping from on-prem and the no-VXLAN-crossing assertion owed (PR 6) | none | AWS: ARP across the Transit Gateway path; NSX: a VM's ARP on the trunk | AWS, NSX |
| T3 | **Broadcast, unknown unicast, multicast** (7516, 7502, 7784) | One broadcast per stretch, then multicast and unknown unicast, from the edge and from a pod; every other member of that VNI gets exactly one copy, none returns to the source's segment, also after each takeover | no: #92 (open) adds an opt-in flood check; duplicates on the edge stay weak until 7784 | `multihoming`: one broadcast per stretch from a pod, exactly one copy at the edge after a takeover (PR 6, with #92's flood check); multicast, unknown unicast, both-active and split-horizon owed (PR 6) | none | AWS: a broadcast from on-prem seen once at each cloud member; NSX: from a VM with port security on | AWS, NSX |
| T4 | **Isolation between stretches** (7516, 7513, 7498) | Untagged and foreign-VLAN frames from the trunk, a foreign route target, and a stretch-to-stretch route attempt; none appears on another stretch | no: untagged frames reach every VNI and stretches route to each other, **fails today** | `emulated` (PR 2); `kind` broadcast isolation, L2 only (PR 5); L3 probe owed (PR 2, once the product fix lands) | none | AWS: the same frames over the real path; NSX: real trunk with stray VLANs | AWS, NSX |
| T5 | **Spanning-tree and LLDP frames** (7516) | Tagged PVST+ and 802.1D BPDUs, LLDP and untagged BPDUs from on-prem; assert what crosses and what does not | no | `emulated` (PR 2; the bridge runs no STP, so crossing is asserted), again with #83 | none | NSX and a physical switch: whether they emit or filter them | NSX, hardware |
| T6 | **Routes, route targets, next hops across three ASNs** (7517, 7513) | Read each VNI's Type-3 VTEPs, Type-2 MAC/IPs and route targets at relay, edge and workload; exactly the expected set, next hop still the originating VTEP | weak: any VTEP address passes; route targets not read; next hops inferred from traffic | `emulated`, `multihoming`, `ipsec`, `kind` (PR 2; `kind` is deterministic with the MAC pin); a shared on-prem ASN refused by role validation (PR 2); the kernel forwards only where BGP says: `kind` bridge entries (PR 5) and `multihoming` route paths (PR 6) | none | AWS: BGP over the real Transit Gateway ([step 4](#4-aws-by-hand), check 1) | AWS |
| T7 | **Second workload cluster, distinct ASN** (7517) | Peer a second cluster with its own ASN through the same relay; routes reach each other's stretch and do not leak | no: the relay expects one workload ASN | none | none | none until the relay supports it ([not covered](#not-covered-here)) | none |
| T8 | **BGP reset on every hop** (7517, 7519) | Reset each session in turn (appliance to relay, relay to workload, each IPsec underlay session) under numbered traffic; session back, routes restored, loss within a bound | weak: an FRR kill passes once any one session returns | relay session resets in `emulated`, `ipsec` (PR 3); other hops owed (PR 3); `kind` covers restart recovery only (T13) | Periodic with the loss bounds reported | AWS: reset the VPN's BGP session | AWS |
| T9 | **MAC and IP mobility** (7518) | Move a MAC between on-prem and cloud and between nodes with a GARP and a flow running; higher sequence number wins, old port gets nothing, remote entries update, the flow survives; five moves in 180 s raise the duplicate flag | no | `emulated` MAC move (PR 3, with #83); `kind` pod and VM moves owed (PR 5) | OpenShift payload lane for VM live migration | AWS: a MAC and IP move between on-prem and the cloud side; NSX: a VM live migration between hosts, with the flow running | AWS, NSX |
| T10 | **Cutover, rollback, withdrawal** (7518, 7513) | Cut a flow over and roll it back; withdraw a MAC by cutting its port; Type-2 route, kernel FDB and neighbour entries gone, then relearned | weak for withdrawal (only a failed link's per-segment route); no for cutover and rollback | withdrawal in `emulated` (PR 3); cutover and rollback owed (PR 3) | none | AWS: a MAC move on-prem to cloud with a flow; NSX: a VM move with the workload flow | AWS, NSX |
| T11 | **Appliance, uplink, LACP loss and rejoin** (7519, 7502) | Fail one appliance, uplink, access link and LACP bundle in turn under numbered traffic, restore each; bounded loss, DF returned, silent MACs' Type-2 routes move to the surviving appliance without the host re-announcing | weak: traffic checked after convergence only | `multihoming` (PR 6, with #87): access-link failure and whole-appliance outage, DF and LACP back on restore; LACP bundle loss, uplink loss alone and silent MACs owed (PR 6) | Periodic with measured bounds | Cable pull on hardware | hardware |
| T12 | **Relay loss and HA** (7519, 7503) | Kill each relay in turn, restoring the first before the second, under numbered traffic with ECMP toward both; tunnels survive, loss within the restart bound, BGP recovers, routes through a dead relay leave the kernel within the BFD detect time | no | `multihoming` (PR 6, with #49): link-down each relay in turn, restored in between, zero loss through the other relay, BFD down and BGP converged within a 30 s poll; relay kill, ECMP, tunnels surviving and kernel route removal owed (PR 6); `ipsec` relay restart owed (PR 7) | none | AWS: relay loss ([step 4](#4-aws-by-hand)) | AWS |
| T13 | **FRR restart, crash, power loss, cold start** (7519) | Restart FRR gracefully and hard on an appliance and a relay, kill the appliance container, cold start it, all under numbered traffic; recovery with the interval from the first to the last lost echo at most 20 s, in every run of a check that counts echoes | weak: recovery after a restart, no loss bound; weak on the stale-route timer (needs an FRR with EVPN graceful restart) and on the pinned FRR | `emulated` (PR 3); `kind` FRR container kill on the appliance and the relay, routes and traffic rechecked after, no loss bound (PR 5); opt-in periodic FRR reload stress (PR 4); `ipsec`, `dx` owed (PR 7) | VM reboot and bootc persistence on a KVM runner (#62) | Real power loss on hardware | hardware |
| T14 | **Node drain and node loss** (7519, 7512) | Run the pod under a Deployment, drain its worker, then kill the worker's node container, under numbered traffic; new pod's Type-2 route, old route and remote FDB entry gone, traffic both ways | no: the `kind` pod is a bare pod | `kind` owed (PR 5) | OpenShift payload lane | Drain on real bare-metal nodes | hardware |
| T15 | **Prefix limit and convergence at scale** (7519) | Pass the BGP prefix limit: session dropped, reported, recovered once raised; learn 100, 500 and 1000 MACs and report convergence and loss (report-only, not a pass/fail check) | no; scale not drafted; the limit stays weak (the health check reports the peer down, not why; the appliance's own limit is untested) | `emulated` prefix limit (PR 3); scale owed (PR 3) | Periodic, report-only for 100/500/1000 MACs | Throughput and latency baselines on AWS and hardware | AWS, hardware |
| T16 | **Inner MTU, don't-fragment, MSS** (7520, 7514, 7709) | UDP at the inner MTU and one byte over, and a TCP SYN captured on both sides of the appliance with ICMP fragmentation-needed blocked; delivered at the inner MTU, dropped above it unfragmented, MSS clamped | no full-size-frame test on `main`; the clamp and the drop above the MTU wait for 7709 | crossing at the budget without fragmenting: `emulated`, `ipsec` (PR 2); `kind` pod to VM at the inner MTU plus fragments (PR 5); `dx`: the DF probe fails the health check one byte under the required size and passes at it (PR 7, with #57); UDP one byte over, the MSS clamp and the reverse direction in `kind` owed (the first two until 7709 enforces them) | none | AWS: don't-fragment frames on the real path; Direct Connect with jumbo frames | AWS |
| T17 | **IPsec and WireGuard transport faults** (7520, 7500, 7511) | Lose one of two IPsec tunnels (orderly and silent IKE/ESP drop), lose both, fail over, filter AWS prefixes, rekey, run behind NAT, change a key or endpoint under a flow; block UDP on WireGuard (deploy's tunnel checks fail); with a more-specific uplink route nothing for the VPC leaves unencrypted; echoes back within the DPD window (90 s as deployed) | weak: losing both tunnels, failover and filtering asserted; one tunnel, blocked UDP, rekey, NAT traversal, key or endpoint change not; unencrypted egress waits for 7511 | `ipsec` (PR 7): one tunnel lost, orderly and by a silent IKE/ESP drop, numbered echoes within 90 s; VPC probes before blocking both tunnels (PR 2); `ipsec.service` restart (PR 3); `emulated` WireGuard (PR 3); rekey, NAT traversal, blocked UDP and unencrypted egress owed (PR 7) | Periodic lab run for natural rekey (51 to 55 minutes in) | AWS: the negotiated suite and VPN failover timing | AWS |
| T18 | **Direct Connect** (7520, 7501, 7708) | Deploy over Direct Connect; fault the uplink, the MTU and the VIF's BGP session; failed preflight or health check, and traffic over the VIF | weak: `multihoming` over a lab underlay drops the uplink | `dx` (PR 7): preflight, MTU faults, carrier loss with a numbered sample, the health check; a fault on the VIF's BGP session owed (PR 7); the fake AWS lifecycle is T24 and T25 (#57) | none | AWS: real virtual interfaces | AWS |
| T19 | **VXLAN ends at the VTEPs, not the relay** (7520, 7512, 7514) | Count UDP 4789 at both VTEPs and the relay while traffic flows; the relay carries none | weak: only that the relay has no VXLAN device | `ipsec`, `dx` owed (PR 7; `kind` routes through the relay by design) | AWS full-stack periodic | AWS: count it on the real Transit Gateway path | AWS |
| T20 | **Pod across AWS** (7520, 7512, 7514) | Traffic from an on-prem host to a workload pod across the Transit Gateway, both ways, on each stretch | no | none (no lane has both a pod and an AWS path) | AWS full-stack periodic ([step 5](#full-stack-qualification)) | AWS by hand ([step 4](#4-aws-by-hand)) | AWS |
| T21 | **Day-2 changes** (7513, 7499) | Add, remove and re-add a stretch, VNI, VTEP and CUDN while others carry traffic; removed entries leave BGP and the kernel, the others lose nothing | weak: Molecule changes one appliance, no traffic | Molecule configuration changes, no traffic on other stretches (PR 4); `kind`: add a stretch, remove and recreate a CUDN with zero loss on the other stretch (PR 5, with #61); stretch and VNI removal not in `kind` | none | none | none |
| T22 | **Redeploy, reboot, upgrade, rollback** (7510, 7499) | Redeploy and reboot under numbered traffic, kill a deploy midway and rerun, upgrade a pair serially, fail a validation to force a rollback; loss within the bound, nothing left after teardown | redeploy: weak, and a fresh EE rotates WireGuard keys (**fails today** until #73); reboot: weak; upgrade and rollback: no | teardown checks in `emulated`, `ipsec`, `multihoming` and `EGA_REPEAT` to repeat a scenario's playbooks (PR 1); `ipsec` rerun and restart (PR 3); Molecule: leaving WireGuard, a transport switch, no traffic (PR 4); `kind` rerun leaves the appliance's WireGuard keys and unit untouched and the relay's private key unchanged (PR 5, with #73); policy rules and every route table after teardown (PR 7); teardown checks in `kind`, killing a deploy midway, reboot, upgrade and rollback owed (no branch yet); needs #73 and #88 | #62's VM lane on a KVM runner (an owner's cost call) | AWS: AMI boot and import ([BIB contract](bib-configuration-spec.md#disk-validation-and-aws-lifecycle)) | AWS |
| T23 | **Alerts and the health check** (7500, 7763, 7764) | Break the fabric (a relay VXLAN device, FRR stopped, a shut neighbour, a down tunnel); the health check fails naming the fault, the alert fires, then clears | alert rules: weak, unit-tested on synthetic series; health check on a down tunnel or broken fabric: no | health check on a broken fabric in `emulated` (PR 2); alert rules and live alerts (PR 4); DF series in `multihoming` owed (PR 6, once 7763 ships); tunnel series in `ipsec` owed (PR 7, once 7764 ships); node_exporter loopback and live-scrape checks (PR 4); metrics authentication weak until 7751 | none | AWS: `EGAVpnTunnelDown` on a real tunnel loss | AWS |
| T24 | **AWS lifecycle** (7500, 7499, 7787) | Provision, deploy, health check, traffic both ways, raise and clear a tunnel alert, tear down with nothing left and another project's resources spared; a second run keeps the IDs or refuses before any create (the owner picks which) | no: fakes cover retry and teardown logic only | fake AWS: API create, retry and teardown logic only (`test/vpn` offline EC2 fake, PR 4, with #57) | planned: an AWS canary per trusted PR and the full-stack periodic run, once a funded account exists | AWS by hand ([step 4](#4-aws-by-hand)) | AWS |
| T25 | **Preflight refusals** (7501) | A small MTU, an unacknowledged internet mode and a blocked UDP path each fail the deploy before any change | weak: canned inputs on every PR (`test/preflight`, #56); blocked UDP untested | `test/preflight` canned inputs (#56, already on `main`); #57's preflight cases once it merges; blocked UDP in `ipsec` and `emulated` owed (PR 7) | none | AWS: preflight against the real path | AWS |
| T26 | **Secrets out of logs and artifacts** (7500, 7511) | After passing and failing runs, search every log and artifact for the run's own pre-shared and private key values | weak: one marker in `ansible.log` | pattern scan of `ansible.log` and the artifact directory for the redaction marker, PEM blocks and key lines, in every scenario (PR 1); a search for the run's own key values owed | none | none | none |
| T27 | **VMware trunk and port security** (7502, 7518, 7774) | Run the appliance on an NSX segment: trunk the VLANs, move VMs between hosts, check what port-security and promiscuous settings let through | no | none | none | NSX in CNV's VCF9 lab; a representative subset of T1 to T5, T9, T10 | NSX |

## Which step proves what

Each test sits on the lowest step that can carry it, and a later step repeats it only for what that step alone
has: real AWS services, real hardware or time limits. Steps 1 to 3 need no AWS account.

| Area | 1. By hand | 2. Emulation | 4. AWS by hand, 5. CI on AWS |
| --- | --- | --- | --- |
| Inputs, validation, preflight refusals, role logic, templates | all of it (`make check`, Molecule, `test/preflight`), including the empty-peer health guard | none | none |
| AWS API: create, retry, teardown, tunnel status, return routes, reruns | fakes (`vpn-offline`, #57's fake AWS) | none | what a fake cannot say: real Transit Gateway, VPN and Direct Connect behavior |
| EVPN control plane: routes, route targets, next hops, resets | none | `emulated`, `multihoming`, `kind` | BGP over the real Transit Gateway |
| Data plane: unicast, BUM, ARP, isolation, MTU, MAC mobility | none | the same scenarios, with numbered traffic | don't-fragment frames at the inner MTU and UDP 4789 on the relay, on the real path |
| Failure and recovery: links, appliances, tunnels, relays, FRR restarts, container hard kill | none | fault tests in the lab scenarios | real tunnel loss, relay loss and VPN failover timing |
| Transports: WireGuard, IPsec, NAT traversal and rekey, Direct Connect | fakes for parsing and fallbacks | WireGuard and IPsec on lab underlays; NAT traversal and rekey as proposed | the negotiated suite with AWS, Direct Connect virtual interfaces |
| Lifecycle: redeploy, teardown, add or remove a stretch, reboot, upgrade | Molecule for one appliance | `emulated-teardown`, the kind lifecycle, #62's VMs | AMI boot and import stay with the [BIB contract](bib-configuration-spec.md#disk-validation-and-aws-lifecycle) |
| Metrics and alerts | promtool tests for the FRR rules; the Grafana AWS rules are checked for structure only | `monitoring` serves the series and fires the session-down alert | `EGAVpnTunnelDown` on a real tunnel loss (its first evaluation) |
| Secrets and cleartext | marker scans | scans of every artifact; a capture on the uplink | none |

Step 3 runs everything in steps 1 and 2 on every code PR, except #62's VMs and the reboot and bootc-persistence checks, which wait for a KVM runner, and the report-only tests, which run as periodics.

## Adding a test

A test someone already runs by hand joins the plan as a check in the lowest step that can carry it:

1. Find its row in [Coverage](#coverage) and its area in the table above. If neither fits, add the row and
   the area in the same change.
2. Put the check in the scenario of that step (`test/e2e/scenarios/*.env` name the playbooks). Reuse the shared
   roles (`evpn_tests`), and once PR 1 and PR 2 land `ping_check.py`, the numbered ping sample and
   `EGA_RESULT=<name>` (printed at the end of a play, so a skipped check fails the scenario instead of passing
   silently), rather than a new script.
3. Put it in the PR whose row in the [PR table](#3-ci-without-aws) holds its topic, or add a row there. A check that
   needs a product fix names the fix as its own first PR.
4. Prove it before review as the break-it rule in [step 3](#3-ci-without-aws) says, and pass `make check OFFLINE=1`.

## 1. By hand, now

No special host or pull secret; the last two lines need the
[collection prerequisites](../../../ansible/README.md#prerequisites-control-node), and an inventory
with no hosts passes without checking anything. #56's preflight cases already run in `make check`; #57 and vpn-offline add
fake-AWS runs.

```bash
make check OFFLINE=1   # lint, build, sanity (in the CI image), unit tests, IPsec render, alert rules
(cd ansible && ansible-playbook -i <inventory> playbooks/validate_inputs.yml)   # no host touched
(cd ansible && molecule test -s evpn_onprem_appliance/validation)   # needs molecule and the collection on the Ansible path (`test/e2e/entrypoint_molecule.sh` shows how CI sets it); controller only; shared-asn adds its case
```

## 2. Emulation: local, kind and VMs

One x86_64 Linux host (arm64 has no CI lane; [#72](https://github.com/openshift/evpn-gateway-appliance/pull/72) fixes its e2e tooling) with rootful podman (`podman.socket` started), a pull secret and a
digest-pinned OpenShift FRR image (`FRR_IMAGE`) with `--disable-metrics-auth`;
build and run as in the [test README](../../../test/e2e/README.md#usage). The shipped
`frr-metrics.service` serves on 127.0.0.1 and needs it ([image README](../../../image/README.md)). A pass
is lab evidence, not OpenShift or AWS qualification.

Labs on `main`: `emulated` (one appliance, relay and simulated workload, eBGP across three ASNs),
`kind` (the appliance and relay with a kind cluster running OVN-Kubernetes EVPN), `ipsec` (two
multihomed appliances over IPsec to a simulated AWS VPN endpoint), `multihoming` (two appliances in
Direct Connect mode, one Ethernet Segment, LACP edge) and Molecule (the roles alone).
`ipsec` and `multihoming` need an EL10 kernel (a VM will do): current Fedora kernels reject FRR's
multihoming forwarding entries, so the lanes can pass there with every flooded echo returned twice and only EL10 results count for forwarding. PR branches add `dx` (#57), `multi-vni` (#61), `two-edge` (#83), relay failover to `multihoming`
(#49) and an upgrade harness for two bootc appliances (#62). Drafts run the same way.

## 3. CI without AWS

Every code PR runs `make check`, Molecule and every `test/e2e/scenarios/*.env` (the last two on a
Test Platform RHEL 10 EC2 instance, no AWS of ours); a merged scenario joins with no release change.

Review now: open PRs #49, #57, #61, #62, #72, #73, #81, #83, #85, #87, #88 and #92 (#70 has merged). The drafts then go in as
seven pull requests, in the order below. Maintainer review is the bottleneck, so a PR is split only where a product
change or an open upstream PR has to land first, or where the work stands alone; the rest is grouped by capability.
Each PR holds several commits, one per capability, each message naming the drafts it holds, its negative proof and any
product change; the drafts' fixups are folded in. Each PR is built from the branch linked in its row, on `main` at
`00cb8abc` (#84 merged); the branch's tree is what was tested, and a PR is offered once the pull requests in its "after" cell have
landed. The branches stack (PR 2 contains PR 1's commits, PR 3 PR 2's, and PR 5 PR 3's), so until its parent lands a PR's
diff shows the parent's too; PR 4 stacks on PR 1 only. The older draft branches predate #70 and most edit the
`evpn_health_check` paths it deleted, so a draft is read through its PR's branch, not alone. A draft whose parent is
outside its own PR is trimmed to what the parent lacks (kind-day2 and kind-recreate against #61's lifecycle, pr-multihoming
against #49's final head, pr-dx-ipsec against #57's Direct Connect model); these branches replace the earlier drafts
live-alerts, learning-off, kernel-nexthops, session-resets, tighten-checks, ipsec-single-tunnel, dx-faults,
multihoming-forwarding, kind-required-results, kind-pod-traffic-mtu and pr-kind-lane (the kind lane tried untrimmed). Each
PR body gives the commit order, the run that shows each check failing without its target, and each touched scenario's
pass count on the PR's final head.

| PR | Drafts, in commit order | After | What reviewers get |
| --- | --- | --- | --- |
| 1. Runner results, diagnostics and teardown | [required-results] (with the diagnostics every lab needs: kernel, FRR version and crash logs), then [emulated-teardown] (its last commits add `make appliance-frr-check`, which fails when the FRR an appliance image embeds is not the one requested, and `EGA_REPEAT=n`, which reruns a scenario's playbooks n times in one lab); branch [pr-teardown] | #88 for the teardown commit (its `multihoming` and `ipsec` checks fail without that fix) | A full run fails if a scenario skipped a check it lists; failed runs keep diagnostics and scan for secrets; teardown leaves nothing on every transport; `make appliance-frr-check` reports an image whose FRR differs from the request (nothing runs it before a lab yet); a scenario can repeat in one lab |
| 2. Forwarding correctness | [tighten-routes], [shared-asn], [budget-frames], [arp-suppression], [health-negative], then [l2-isolation] (the product fix, a four-line change named in the body, with its frames, foreign route target and stray VLANs) and [l2-control-frames]; branch [pr-l2] | PR 1 and the MAC pin; if #57 lands first, shared-asn needs a small fix for its Direct Connect model | Exact VTEPs, routes, route targets and next hops; a shared on-prem ASN refused; full-size frames; ARP suppression; the health check fails on a broken fabric; untagged trunk frames stay out of every VNI; BPDUs and LLDP behave as documented |
| 3. Faults and resets on the lab lanes | [frr-restart-loss] (on [tighten-routes]' `ping_check.py`), [ipsec-rerun] with the IPsec restart checks, [prefix-limit] (with session resets), [mac-move]; eight commits, each stating its own bound: the FRR restart, the IPsec rerun and restart, the IPsec host objects, relay session resets, the prefix limit, host withdrawal and the MAC move; branch [pr-restarts] | PR 2, #88 | Numbered traffic across every restart, reset, withdrawal and MAC move, each with a stated bound (the IPsec restart states a recovery bound only) |
| 4. Operations and the AWS API | [config-changes], [monitoring] (with the live alert checks), [vpn-offline] (adds `awscli` and `boto3` to the CI image, named in the body), [reload-stress] (the periodic's scenario; opt-in with `EGA_OPT_IN=1`, so no PR check runs it; its periodic needs the openshift/release change below); branch [pr-ops] | PR 1 (the two share five files: `entrypoint_e2e.sh`, `run.sh`, `run_remote.sh`, `emulated.env` and both READMEs); after #57, vpn-offline needs a small fix for the Direct Connect model | Configuration changes, metrics and alerts, a bounded FRR reload stress, and the AWS API against fakes |
| 5. Kind lane | [kind-host-pod], [kind-pod-traffic] (two commits: UDP, then fragments and large packets), [kind-day2], [kind-recreate], [kind-restarts]; branch [pr-kind-next] | PR 3, #88, #73, the MAC pin, #49 and #61 (kind-day2 and kind-recreate are trimmed to what #61's lifecycle lacks once it lands) | Pods reachable both ways under traffic; day-2 changes; CUDN removal and recreation; FRR crashes |
| 6. Multihoming | [pr-multihoming] (about 1,400 lines, kept whole because its checks run in #49's kind lane; rebuilt on PR 2's head with the helpers PR 2 holds dropped); branch [pr-multihoming-next] | #49 (on its final head), PR 2; it moves to #57's Direct Connect model if #57 lands first | Per-VNI forwarding, BUM once per segment, takeover and relay faults under numbered traffic |
| 7. Transport faults | [pr-dx-ipsec] (on #57's rework and PR 3's head; its commits edit the IPsec and Direct Connect tests together, so it cannot be split); branch [pr-dx-ipsec-next] | #57, PR 3 | One IPsec tunnel lost; Direct Connect MTU and carrier loss, both under numbered traffic, listed in the `dx` scenario's required results |

The MAC pin is a one-commit product PR of its own ([mac-pin], CORENET-7498): it pins the on-prem bridge and VXLAN port
MACs so a stale gateway MAC no longer leaks into the EVPN routes. It lands before PR 2, because PR 2's `kind` route check
is otherwise nondeterministic (two of two `kind` runs without the pin leaked, none of six with it).

Review order: 1; then 2; then 3, which needs 2; 4 in parallel with them; then 5, 6 and 7, which wait on their upstream PRs.

[aws-frr-fixture] serves [step 4](#4-aws-by-hand) only and changes no CI, so it is run from its
branch and not offered as a PR yet.

Held until a product fix exists: [mh-redeploy-health] reruns the multihoming checks after a teardown and a second deploy.
It fails until the teardown restarts FRR (bgpd keeps the local Ethernet segment, so the redeploy finds no Type-4 route and
both appliances claim DF; on FRR 10.4.3, with #88 and without the restart it fails at that recheck, and with both it passes).
That fix is not yet a PR; it goes in as its own PR first, and the draft follows it (after PR 3).

Not yet drafted, joining the PR named once built (an owed check in Coverage with no PR named joins the PR of its lane: 2 for checks on what runs now, 3 for faults, 4 for operations, 5 for `kind`, 6 for multihoming, 7 for transports): drain under a Deployment and a worker's abrupt loss (5),
aliasing and silent MACs (6), UDP 4789 counts, blocked-UDP checks, NAT traversal and rekey (7), the empty-peer
health guard (a product change with its `test/preflight` case; the `emulated` fault then joins 2), the rerun
comparison in `emulated` and `multihoming` once #73 lands (3). Other owed items in Coverage have no draft yet and join
the PR for their lane; those tied to 7709, 7751, 7763 or 7764 wait for that story. Drafts that edit the same file, or the health-check files, inventory names, shared entrypoint and
teardown that open PR #85 changes, need a rebase or a small fix from whichever lands second; check
each when it is offered. Three are known: #85's `validate.yml` requires exactly one relay, which the two-relay `multihoming` lab breaks; its limit is one relay, or two on a routed transport (WireGuard stays at one), so the
rule is relaxed in #49 when it rebases onto #85, and #85 stays as it is; the seven pins below predate #85 and move to the migrated heads when it lands; and PR 5 and PR 6 both edit `evpn_kind_workload/files/ega-evpn-cudn.yml`, so whichever lands second rebases. Each remaining Add cell runs by hand first and gates once merged; periodics report numbers
until an owner sets a budget.

Proposed rules:

- Each scenario runs `deploy.yml`, health check included, from the test EE as AAP does, then
  test-collection checks. No pytest layer is proposed (no test imports pytest or testinfra today; the CI image still pins them);
  the lane row in [kickoff-decisions.md](kickoff-decisions.md#already-settled) stays a proposal until it has an owner.
- required-results makes each scenario list under `required_results` the `EGA_RESULT` line that
  ends each defining check, so a full run fails if any listed check was skipped. Each new playbook
  ends with its own line and is listed in the scenarios that must run it; a step inside a check that already ends with one needs none, unless a `when:` can skip it. Whichever of it, #57
  (`dx`), #61 (`multi-vni`) and a new scenario merges later supplies the lines.
- A poll with `retries` is followed by an assert that names what the last attempt saw (the VTEP set, the stale route, the stretch), so a failed lane shows the unmet condition, not "retries exceeded". A loss measurement is one batch after the path has converged and is not retried, because a retry would hide the loss it exists to find.
- A new check joins an existing scenario unless it needs another topology or deploy configuration;
  a negative check (no leak, no cleartext, refused) first shows the probe working, and a poll over a list that must hold peers or routes fails when it is empty.
- Numbered traffic runs through each data-path fault (link, appliance, tunnel, relay) and each BGP reset or FRR restart, which can stall forwarding while sessions are up: a path that
  should survive loses nothing; one that should recover loses echoes in one run, measured from the
  first to the last lost echo, no longer than the bound its check states. Waits poll for a state up to a stated deadline; a check
  of traffic, counters or routes runs once, except a warm-up echo; no job is rerun past a flaky
  check.
- A fault test removes its fault in `always`, then waits for tunnels, sessions and traffic.
- Failed runs keep FRR and IPsec journals and kernel state, never `ip xfrm state` (keys) or
  kubeconfigs.
- One Prow job runs every scenario in turn; split it with `EGA_SCENARIOS` before it nears its
  time limit, rather than drop scenarios. Today's job took 54 minutes for four scenarios on this plan's own PR; the step timeout and a per-PR estimate are not yet measured, and PRs 1 to 7 add a second multihoming cycle, two FRR restarts, resets and fault windows, so the first PR to land should record its job time. The job's step ref in openshift/release declares only the image variables today, so
  a split job, the periodic and its reload settings each need that ref to declare and forward `EGA_SCENARIOS`,
  `EGA_RELOAD_ROUNDS`, `EGA_RELOAD_LOAD` and `EGA_REPEAT`: a rehearsed release change, owed before any of them runs in CI.
- Each test PR shows each new check failing against the break it targets (fix reverted, feature
  off or fault left in) and passing three times in a row on fresh RHEL 10 x86_64 labs with the CI
  image (five for timing-bound fault tests; a check with a known flake is judged on its pass rate over at least 20 runs, because a 3-in-8 flake passes three in a row about one time in four), labelling runs elsewhere; it justifies any retry it
  keeps and links a CI rehearsal once its scenario gates.
- A nightly periodic job runs the opt-in [reload-stress] scenario (`EGA_SCENARIOS=reload-stress` with `EGA_RELOAD_LOAD=4`, which loops `frr-reload` under CPU load and can reproduce FRR 10.4.3's mgmtd abort; expect it red on that FRR until the abort is fixed, so its red is not read as a regression signal and the other scenarios' red is; the periodic gates nothing and a red run opens a triage item) and each other scenario five times on `main`, and reports every failure.
- Run one lab per host: a loaded host drops BGP sessions and turns a pass or a break-it run into noise.

## 4. AWS by hand

Your own AWS account, nothing from Test Platform; on an existing deployment run only
`health_check.yml` and tear nothing down. For a disposable run, follow the
[collection README](../../../ansible/README.md#quick-start-from-a-source-checkout) with
`tunnel.type: ipsec`, and:

- **Appliance.** Launch it on EC2 yourself from an appliance AMI once one boots there (its SSH
  access is [unproven](source-audit.md)) or stock EL10 with the aws-frr-fixture draft, since the
  CentOS hosts provisioning creates lack the image's FRR service. Its Elastic IP (record the
  allocation ID), behind EC2's one-to-one NAT, is `evpn_aws_infra_vpn_customer_gateway_ip`. List it
  under `onprem_appliances` before provisioning, which rewrites the inventory (keep per-host
  settings in `host_vars`): with none listed, the control node is configured as the appliance.
  Leave `trunk_interface` at `trunk0`, which the simulator creates.
- **Inputs.** Set `evpn_aws_infra_admin_cidr` (empty fails preflight). Since
  [#56](https://github.com/openshift/evpn-gateway-appliance/pull/56) merged, the transport preflight at the
  start of `provision-aws.yml` also needs, for IPsec, `evpn_preflight_accept_internet_mode_limits: true` and
  `evpn_preflight_workload_mtu` of at most 1388; left at 0, the MTU is read from a cluster, which a
  standalone workload does not have. Also set an unused
  `evpn_aws_infra_project_name` (default `evpn-poc`): `teardown-aws.yml` selects by the `Project`
  tag alone, so a shared name tears down the other deployment too.
- **Simulated on-prem and workload.** Install the [test collection](../../../test/ansible/README.md),
  give the appliance a host namespace per stretch before deploying (the
  `evpn_onprem_appliance_sim` role, not `simulate`, which for IPsec adds an emulated AWS endpoint)
  and, after provisioning, add the workload router to `cloud_workload` (empty: peers come from a cluster) with
  `ansible_host`, `private_ip` and `ansible_user: ec2-user`, then run the test collection's
  `deploy_workload` before the production deploy. With the fixture, run its `install_frr_fixture.yml` first with `frr_fixture_hosts` naming the groups
  (it replaces the default; leave out `onprem_appliances` for an AMI appliance, which the fixture
  refuses), or set `evpn_aws_infra_router_ami` to the appliance AMI before provisioning. This
  qualifies the transport, not a path to a pod.
- **Teardown.** `teardown.yml`, the test collection's `teardown` if you simulated, then
  `teardown-aws.yml`; terminate the appliance and release its Elastic IP, then check only this
  project's resources are gone and nothing is left. Provisioning is not rerunnable until
  [#81](https://github.com/openshift/evpn-gateway-appliance/pull/81) merges; after it, a full run refuses when
  the VPC or subnet already exists, so tear down first (only `--tags aws_network` reruns).

Run the base run first; checks 2 to 5 need it to pass. After each fault, restore what the check broke and check health before the next.

1. **Base run.** Health check; read both tunnels with `GetActiveVpnTunnelStatus` and check the
   negotiated IKEv2, AES256-GCM-16, DH14 and SHA2-256 PRF on the customer gateway
   ([VPN plan](site-to-site-vpn-plan.md)). On one
   stretched VLAN, ping and TCP from the on-prem namespace to the workload VTEP's `cloud_gateway` on
   `br-vni<10000+vlan>`, and back from that address, with a don't-fragment ping at the inner MTU both ways
   and a count of UDP 4789 on the relay (none). Hold one of the two tunnels down and repeat.
2. **Alert.** With the [Grafana alerts](../../../monitoring/README.md), hold a tunnel down until
   `EGAVpnTunnelDown` fires (typically 15 to 20 minutes); restore it and see it clear.
3. **Rekey.** Force an IKE and a Child SA rekey on the appliance with a flow running; it survives.
4. **Tunnel replacement.** `aws ec2 replace-vpn-tunnel` mid-flow; the other tunnel carries it.
   Pass once the replaced tunnel's Child SA, BGP session and AWS status are all up again.
5. **Relay loss.** Restart FRR on the relay mid-flow: the tunnels stay up, the loss stays within the
   [restart bound](#3-ci-without-aws) and EVPN BGP recovers (the canary's criterion; decision 20 puts it outside 7500, its owner is open: [decision 20](kickoff-decisions.md#decisions-at-a-glance)).
6. **Direct Connect.** Its own start, after #57: an existing customer virtual interface and gateway,
   then the Transit Gateway return route, traffic both ways and the MTU.
7. **AWS to a pod.** Needs an OpenShift cluster with EVPN reachable from the workload VPC and an
   empty `cloud_workload`: the base run's probes against a pod on the matching stretched CUDN, with the worker's return
   route to the on-prem VTEP prefix ([setup-cluster.sh](../../../test/e2e/kind/setup-cluster.sh);
   7512, 7514).

OpenShift EVPN is supported only on bare metal, so AWS results are evidence, not support, until
[decision 18](kickoff-decisions.md#decisions-at-a-glance) says otherwise.

## 5. CI on AWS

CI repeats runs step 4 has proven.

### Transport canary

The base run per trusted PR, checks 2 to 5 in a periodic, on `main` first; each run derives its `evpn_aws_infra_project_name` from the job's build ID, so concurrent runs never share the `Project` tag that teardown selects by; which customer gateway
topology it repeats is its owner's call. PR runs need Test Platform
to accept PR code holding the account's credentials, at
[revisions approved outside PR code](ci-bootstrap-spec.md#credential-boundary).

### Full-stack qualification

Check 7 as a periodic, with the on-premises side emulated on EC2 as the VPN plan
[proposes](site-to-site-vpn-plan.md) and 7708 needs: the only automated path to a pod across AWS.

Both need one
[Test Platform request](https://github.com/openshift/evpn-gateway-appliance/pull/42#discussion_r4616321409)
under [decision 11](kickoff-decisions.md#decisions-at-a-glance): a funded account used only by these lanes (VPN readback returns pre-shared keys),
a restricted cluster profile, cleanup that survives cancellation and a budget alarm.

## Open questions

Proposals until [kickoff-decisions.md](kickoff-decisions.md#decisions-at-a-glance) records an
owner, date and link.

| Question | Proposal | Decides |
| --- | --- | --- |
| 7508 and 7513 require isolation; the appliance routes between stretches today. How does the product block it? | Block forwarding between stretch subnets | 7498 owner, Architecture |
| NAT traversal in emulation and the AWS runs: the VPN plan says none, but an appliance on EC2 sits behind one-to-one NAT | An emulated NAT hop in `ipsec`; the AWS runs use the elastic IP | 7500 and 7708 owner |
| Who owns the canary? [Decision 20](kickoff-decisions.md#decisions-at-a-glance) puts it outside 7500 | A story under 7498 with one named engineer | 7498 owner |
| FRR restart loss shows on FRR 10.6.2 but stays within the 20 s bound on the pinned 10.4.3, so the minutes-long loss needs the 10.6 image; the restart check's 10 s grace can fail on 10.4.3 (a 0.1 s grace is caught; forwarding resumed in 2.2 to 2.6 s) | Run it on the FRR version the appliance will ship; helper-only graceful restart (#74, closed) comes back with a 10.6 payload, and this check fails without it | 7505 owner |
| 7695 asks for a lane independent of containerlab; the merged `kind` check (#26) still uses containerlab | Owner to decide how the criterion is met | 7695 assignee |

[arp-suppression]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/arp-suppression
[aws-frr-fixture]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/aws-frr-fixture
[budget-frames]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/budget-frames
[config-changes]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/config-changes
[emulated-teardown]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/emulated-teardown
[frr-restart-loss]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/frr-restart-loss
[health-negative]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/health-negative
[ipsec-rerun]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/ipsec-rerun
[kind-day2]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/kind-day2
[kind-host-pod]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/kind-host-pod
[kind-pod-traffic]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/kind-pod-traffic
[kind-recreate]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/kind-recreate
[l2-control-frames]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/l2-control-frames
[l2-isolation]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/l2-isolation
[mac-move]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/mac-move
[mh-redeploy-health]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/mh-redeploy-health
[monitoring]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/monitoring
[pr-dx-ipsec]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/pr-dx-ipsec
[pr-multihoming]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/pr-multihoming
[kind-restarts]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/kind-restarts
[prefix-limit]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/prefix-limit
[required-results]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/required-results
[reload-stress]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/reload-stress
[shared-asn]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/shared-asn
[tighten-routes]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/tighten-routes
[vpn-offline]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/e2e/vpn-offline
[mac-pin]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/af7dd0a5
[pr-teardown]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/32518342
[pr-l2]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/53965a60
[pr-restarts]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/3246828c
[pr-ops]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/94259bdb
[pr-kind-next]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/dd2533a4
[pr-multihoming-next]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/ab6c30de
[pr-dx-ipsec-next]: https://github.com/dfarrell07/evpn-gateway-appliance/tree/c0472571
