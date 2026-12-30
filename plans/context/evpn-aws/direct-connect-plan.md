# AWS Direct Connect and transport preflight

Packet path: the customer's Direct Connect (DX) circuit carries plain IPv4 between the appliance and the Transit Gateway (TGW), VXLAN runs directly between the appliance and OpenShift VTEPs, and EVPN BGP goes through the relay.
The appliance terminates no tunnel; this is the [design document's](https://github.com/openshift/evpn-gateway-appliance/blob/505496ff29c54e559f28a33d4098cef996dd2262/docs/design.md) "skips all tunnel setup" mode, on the same TGW as the [Site-to-Site VPN](site-to-site-vpn-plan.md).

## Requirements

[CORENET-7501](https://redhat.atlassian.net/browse/CORENET-7501)'s acceptance criteria (Jira, 2026-11-25) are the requirements. They map to the rows below, from §2.2, "Transport pre-flight checks", of the [task breakdown](https://gitlab.cee.redhat.com/datucker/evpn-on-cloud/-/blob/1c8e88873af8/docs/evpn-task-breakdown.md) that generated the story ([context](context.md#stories)); the DX rows are 7708's:

| Acceptance criterion | Rows | Status |
| --- | --- | --- |
| Provide a preflight playbook for every supported transport mode. | R1 | Met |
| Hard-block Direct Connect paths that cannot carry the required MTU. | R3, R5 | Partly: the VIFs and the appliance's uplink block provisioning and deployment; a narrower hop in the customer's network shows only in R5's health check |
| Validate private VIF and TGW associations. | R2, R4 | Met for **transit** VIFs (R2); the association in the health checks (R4) |
| Validate required UDP reachability for IPsec and WireGuard. | R6 | Partly, by decision 22: the deploy run proves it, with no earlier probe (R6 below) |
| Audit workload MTU and capture latency and loss baselines. | R7, R8 | Met as decision 22 reads it: the declared MTU, else the stretches' CUDN MTU read from the cluster, is audited (question 3); the baseline is reported and kept in the run's statistics, with no comparison against BFD timers (question 4) |
| Require acknowledgment of internet-mode limitations. | R9 | Met |

The task breakdown's rows:

- R1: a preflight playbook that runs read-only checks and blocks deployment with a clear failure.
- R2, DX: the virtual interface (VIF) exists and is accepted. The breakdown and Jira say "private"; a TGW-associated DX gateway needs a **transit** VIF ([already settled](kickoff-decisions.md#already-settled); Jira correction pending, decision 1).
- R3, DX: hard-block an underlay MTU below 1550, which a 1500-byte workload IP MTU over IPv4 VXLAN needs ([networking handoff](networking-spec.md#required-handoff-to-ciqe) item 4).
- R4, DX: the DX gateway's TGW association reaches the infra and workload VPCs.
- R5, DX: the jumbo path works end to end, appliance → DX → TGW → OpenShift node VTEPs.
- R6, internet mode (IPsec, WireGuard): UDP reachability (500/4500, 51820).
- R7: audit the workload MTU against the transport.
- R8: a latency and loss baseline against the BFD timers.
- R9: an operator acknowledgment of internet-mode limits.

The [DX and VPN gate](pipeline-spec.md#required-gates) and [metrics plan](frr-metrics-plan.md) (item 9) cite the same checks.

## Delivery and proof

### Questions for owner decision

Questions 1–4 are decided ([decision 22](kickoff-decisions.md#decisions-at-a-glance), 2026-11-25). Questions 5–7, 9, 10 and 12 are decided ([decision 23](kickoff-decisions.md#decisions-at-a-glance), 2026-11-25). Question 11 waits on this repository's approvers, and question 8 stays open under decision 11.

1. Decided: 7501 is the preflight and 7708 the DX transport, as [decision 20](kickoff-decisions.md#decisions-at-a-glance) and the [delivery plan](delivery-plan.md) give it to [CORENET-7708](https://redhat.atlassian.net/browse/CORENET-7708). 7501's DX checks need DX mode to protect, so they merge with it, and 7501 closes when that pull request merges.
2. Decided: R1 is the `evpn_preflight` role's `main` tasks, which `deploy.yml` runs first through `playbooks/preflight.yml` and `provision-aws.yml` runs before creating anything. R9 is `evpn_preflight_accept_internet_mode_limits`, default false, since AAP job templates cannot prompt mid-run. Existing WireGuard and IPsec inventories must set it.
3. Decided: R7 audits the workload MTU: `evpn_preflight_workload_mtu`, or when it is 0 (the default), the largest of the stretches' CUDN `mtu` (else `clusterNetworkMTU`), read on the controller as peer discovery does (2026-12-01, after review; the on-prem VLAN MTU cannot be read and is the operator's), is checked against each transport's budget (WireGuard 1370, IPsec 1388, DX 1500, its `safe` mode contract), and [CORENET-7709](https://redhat.atlassian.net/browse/CORENET-7709) owns enforcement. Until 7709 lands, DX accepts only `safe` mode; the sample inventory's `unsafe` default suits WireGuard.
4. Decided: R8 reports, as the breakdown's "warn" asks. The appliance starts `bfdd` but no BGP neighbor enables BFD, and on DX the VIF's BFD (AWS [300 ms × 3](https://docs.aws.amazon.com/directconnect/latest/UserGuide/bgp-specific-settings.html)) belongs to the customer router. Health checks record loss and average RTT over 20 pings from the VTEP address to the workload VTEP; total loss fails, and partial loss and RTT are reported only. Without BFD, BGP hold timers bound detection. The baseline runs only after deployment, since the internet-mode path does not exist before it.
5. Decided: a customer router, not the appliance, terminates the VIF's BGP session. AWS [enables MD5 on every VIF and it cannot be turned off](https://docs.aws.amazon.com/directconnect/latest/UserGuide/WorkingWithVirtualInterfaces.html), and FIPS-mode kernels disable the `md5` hash that TCP-MD5 needs ([authentication contract](containerfile-refactor-spec.md#required-outcomes)), so a FIPS appliance cannot hold that session.
6. Decided: the collection creates the DX gateway association to its TGW, in the same account, allowing the VPC CIDRs, as the prototype's lab Terraform does. A DX gateway in another account, which needs an [association proposal its owner accepts](https://docs.aws.amazon.com/directconnect/latest/UserGuide/direct-connect-transit-gateways.html), is not implemented, nor are VIFs that another account owns.
7. Decided: 7708 builds no encryption, and the documentation says EVPN and VXLAN cross the DX underlay [unencrypted](https://docs.aws.amazon.com/directconnect/latest/UserGuide/encryption-in-transit.html). [MACsec](https://docs.aws.amazon.com/directconnect/latest/UserGuide/MACsec.html), on a dedicated connection (not a hosted one) and the customer's router, covers only that cross-connect, so the appliance-to-router segment stays plaintext; the collection neither checks nor configures it. For encryption between the appliance and the TGW, use the IPsec transport. Whether a plaintext underlay is a supported configuration is decision 18's support statement. The VIF's MD5 runs on the customer router; authenticating the EVPN BGP session over DX is part of 7708's hardening (decision 20). IPsec over DX, a private-IP VPN on the DX attachment that #52 neither creates nor accepts (public customer gateway only), is not in scope.
8. Open, decision 11 owners and the 7708 owner: who funds and hosts a real circuit for qualification?
9. Decided: no VPN backing up DX, since AWS uses a 1500-byte MTU when a VPN advertises the same route ([networking handoff](networking-spec.md#required-handoff-to-ciqe) item 4), and a VPN carries at most 1446 bytes, which would drop every 1550-byte VXLAN packet. Not advertising the VPC CIDRs over a VPN is therefore an operator prerequisite.
10. Decided: the TGW keeps AWS's default Amazon-side ASN, 64512, so the DX gateway and the VIFs' customer routers must use other ASNs (the preflight checks both). A configurable TGW ASN waits for a customer who needs 64512.
11. Proposed by the 7708 owner, for this repository's approvers, who own the `e2e` job's configuration: the emulated `dx` scenario runs in that shared required job, as every `scenarios/*.env` does. It needs no credentials, adds about 3 minutes (2m41s on x86, 2026-11-25), and is the only per-PR test of the DX data path. It needs one approver's explicit acknowledgment on the 7708 pull request, which decision 23's entry then cites.
12. Decided: Direct Connect provisioning and telemetry serve one appliance (the emulated pair is a lab shape) until CORENET-7502 qualifies active-active forwarding over it, and only `safe` MTU mode until CORENET-7709 adds MTU and MSS controls.

Decision 23 keeps decision 20's IPsec tunnel profile and pre-shared keys: the 7708 owner does not revisit them.

Proposed 7708 criteria, for Jira once the plan review allows it and the 7498 owner approves: `evpn_transport_type: direct-connect` deploys one appliance over a customer router and transit VIFs in `safe` mode; provisioning associates an existing same-account DX gateway with the TGW, allowing exactly the two VPC CIDRs, after read-only checks of the gateway, its associations and VIFs (7501's AC2 and AC3); health checks prove the association, the TGW route and the 1550-byte path both ways; teardown removes only the project's associations and the appliance's FRR routes; the emulated `dx` scenario passes in the shared `e2e` job; and, per decision 20, qualification on a real circuit, hardening and FIPS validation, which wait on question 8.

The CORENET-7503 relay HA scenario ([#49](https://github.com/openshift/evpn-gateway-appliance/pull/49)) uses `direct-connect` for a plain routed lab with the appliance's VTEP address on a segment it shares with both relays, and kernel routes to the workload VPC through them. Under 7708 that fails appliance validation (`evpn_direct_connect_next_hop`), the preflight (`safe` mode, the workload MTU, `evpn_direct_connect_next_hop` distinct from the appliance VTEPs and outside the VPC CIDRs and stretch subnets, no routes to the VPCs but FRR's) and the health check (AWS telemetry). Its test stops each relay's FRR and checks that the other keeps the EVPN routes and traffic flows, which needs the relays in the control plane only. #49 merged first, into the combined `multihoming` scenario, so the 7708 pull request moves that scenario to the `dx` lab's shape: the appliance's uplink to the TGW node (`evpn_direct_connect_next_hop`, an 8500-byte link), both relays in `cloud_infra` behind the TGW with their `evpn_bgp_ip` addresses, `evpn_transport_mtu_mode: safe`, `evpn_preflight_workload_mtu` and `evpn_direct_connect_health_check: false`; it drops the underlay switch, the appliance's routes and the pre-deploy ping of `evpn_bgp_ip`, and merges the FRR templates so non-WireGuard peers keep 7708's `ebgp-multihop 255` and `update-source`.

The CORENET-7502 multihoming scenario ([#43](https://github.com/openshift/evpn-gateway-appliance/pull/43)) uses `direct-connect` as a two-appliance lab underlay. #43 merged first, so #57 converts that scenario to the `dx` lab's shape and carries the integration: per-appliance relay peers, uplink discovery toward the directly connected `evpn_direct_connect_next_hop`, a preflight that accepts exactly one pair with distinct `evpn_bgp_ip` VTEPs outside the VPC CIDRs and distinct `evpn_bgp_asn` values, and Direct Connect health checks for both VTEPs. This replay allows that pair only with AWS telemetry disabled; AWS provisioning and status checks still refuse it because `dx_status.yml` validates one VTEP route. Fresh runtime qualification of the converted scenario is required; physical qualification stays with 7502.

### Implementation order

Two pull requests, each one commit passing `verify` alone:

1. 7501, on #52: this plan; keep `evpn_transport_type: direct-connect` accepted for the emulated multihoming lane with common post-deploy health checks. The read-only preflight skips all checks for Direct Connect. The `evpn_aws_infra` argument spec rejects `evpn_transport_type: direct-connect` until CORENET-7708 implements DX provisioning. Add the transport preflight with the internet-mode rows of the [checks below](#preflight-checks) and the R8 baseline.
2. 7708: the [DX mode](#dx-mode-corenet-7708), which lifts the guard, with the DX rows of the checks below and their negative cases in `make check`.

## Implementation detail

### Preflight checks

Each check runs as early as its inputs exist and changes nothing; the DX rows are 7708's:

| When | Check | R |
| --- | --- | --- |
| Before `provision-aws.yml` creates anything (controller) | Only transit VIFs are attached to the DX gateway (AWS refuses a TGW association for a gateway [attached to a private VIF](https://docs.aws.amazon.com/directconnect/latest/UserGuide/direct-connect-transit-gateways.html)). AWS can send the TGW's traffic over any of them, so each, read in its own Region (a VIF lives in its connection's Region), must be readable by this account and use `mtu` 8500 in `safe` mode ([API](https://docs.aws.amazon.com/directconnect/latest/APIReference/API_VirtualInterface.html); transit VIFs take 1500 or 8500). At least one must be `available` (a hosted VIF still `confirming` is not accepted) with every IPv4 `bgpPeers[].bgpStatus` `up`; the others are reported, so one VIF in maintenance does not block a deploy. The DX gateway is `available`, its Amazon-side ASN differs from the TGW's (both default to 64512, and [the association then fails](https://repost.aws/knowledge-center/direct-connect-associate-transit-gateway) after the VPCs and instances exist), it serves only transit gateways, has a free slot ([six](https://docs.aws.amazon.com/directconnect/latest/UserGuide/limits.html)) and has no [allowed prefixes overlapping](https://docs.aws.amazon.com/directconnect/latest/UserGuide/allowed-to-prefixes.html) the VPCs | R2, R3 |
| Health checks, after deploy (controller, when `evpn_direct_connect_health_check` is true, its default for DX) | The VIF checks again, then the project TGW's association is `associated` (or `updating`) with [allowed prefixes](https://docs.aws.amazon.com/directconnect/latest/UserGuide/allowed-to-prefixes.html) covering both VPCs, and the most specific TGW route to `evpn_bgp_ip` uses the DX attachment | R4 |
| First play of `deploy.yml` (appliance) | `evpn_direct_connect_next_hop` is another host on a directly connected subnet whose device MTU is at least 1550 bytes in `safe` mode, and no route within a VPC CIDR is anything but FRR's. Nothing is sent: the VTEP address does not exist yet, so hops past the uplink are proven by the health check's ping | R3 |
| Health checks, after deploy | `ping -M do -s 1522` (1522 + 28 = 1550 bytes) from the VTEP address to the workload VTEP, the forward path; the e2e lab also pings back | R5 |
| Before `provision-aws.yml` creates anything, and the first play of `deploy.yml` (controller) | Internet mode requires the acknowledgment variable; DX requires `safe` mode (`evpn_transport_mtu_mode`), each appliance's `evpn_bgp_ip` outside the disjoint VPC CIDRs (AWS routes each as `/32` and refuses a VPC route more specific than the local route), `evpn_direct_connect_next_hop` distinct from the appliance VTEPs and outside the VPC CIDRs and stretch subnets, and stretch subnets outside the VPC CIDRs; the workload MTU, declared or read from the cluster (question 3), must fit the transport | R3, R7, R9 |
| Health checks, after deploy | Loss and average RTT from the VTEP address to the workload VTEP, reported, failing only on total loss; for internet mode, the WireGuard handshake and the BGP session over it, or IPsec's Child SAs (IKE on UDP 500, or 4500 behind NAT) and its underlay BGP sessions (ESP), which prove the transport's packets pass both ways | R6, R8 |

`up` "does not indicate the state of the routing function", hence the route check.
`DescribeVirtualInterfaces` returns each VIF's MD5 key, so the query must select fields and never log the raw response.
For R6, those tunnel checks fail the deploy run. Decision 22 adds no earlier probe: WireGuard answers only an authenticated handshake, and an IKE probe of the AWS endpoints would only repeat Libreswan's first exchange, without proving ESP.
DX has no modules in `amazon.aws`, and `community.aws`'s [`directconnect_virtual_interface`](https://github.com/ansible-collections/community.aws/blob/0b09b16b651bb4fd639cbe0e77461551e0a523a6/plugins/modules/directconnect_virtual_interface.py) models only private and public VIFs, so the checks use the AWS CLI, as the role already does ([certified-content limits](source-audit.md#aws-role-and-certified-content)).
No CI lane runs `evpn_aws_infra` against AWS. `make check` plays the DX checks, the transport preflight, association and teardown against a fake AWS CLI on `PATH` that serves API-shaped state and applies `--query`; each bad input or state must fail with its own message, read-only checks may make only `describe-` and `search-` calls, teardown may delete only the project TGW's associations, and no case may print the MD5 key.

### DX mode (CORENET-7708)

Implemented by 7708, not yet qualified on a real circuit:

- Shared TGW-terminated path: the #52 conditions that mean "AWS terminates the transport" (EVPN to the relay's private IP, the VTEP dummy, relay FRR, no WireGuard routes) also cover `direct-connect`; Libreswan and the AWS inside peers stay IPsec only, and WireGuard and IPsec render unchanged. EVPN uses `ebgp-multihop 255`, since the customer's path has an unknown hop count, and serves one appliance without multihoming (7502). It requires `safe` MTU mode (8500-byte VIFs) until 7709 supplies the reduced-MTU controls, so a 1500-byte VIF fails preflight (R3).
- AWS: associate the customer's DX gateway with the TGW (question 6) and route each appliance's `evpn_bgp_ip/32` from the infra VPC through the TGW; teardown deletes only the project TGWs' DX gateway associations, in every mode, and never the customer's gateway, VIFs or connection.
- Appliance: the customer router routes each appliance's `evpn_bgp_ip/32` to the appliance and advertises it (or a covering aggregate) over the VIF (question 5). The appliance routes the VPC CIDRs to `evpn_direct_connect_next_hop` over the named uplink with FRR static routes: measured 2026-11-18 with FRR 10.5.3 in the arm64 emulated lab (unmanaged uplink; not reproduced on x86), after a 10 s uplink flap zebra never re-resolved the BGP next hops over kernel routes, which left no remote VTEPs until FRR restarted, while FRR static routes recovered; we saw no route update when carrier returned. With a NetworkManager-managed uplink, unnamed static routes could stay down after a short flap or fall back to the management interface, so they name the uplink, with `onlink`: without it, the kernel rejected the routes after NetworkManager re-added the uplink address. On x86 (measured 2026-11-25 with FRR 10.6.2 and kernel 7.2 in the e2e `dx` scenario, three 5 s carrier losses), FRR's static routes were withdrawn within 0.6 s of carrier loss, leaving the policy rules' blackhole, and were back within 0.8 s of carrier return, with the EVPN session up throughout; a kernel route on the uplink survived carrier loss as `linkdown`, but setting the uplink administratively down and up deleted it for good, while FRR reinstalled its static routes. Underlay BGP with the customer router would also work, at the cost of customer router configuration. AWS accepts [100 prefixes per transit VIF by default](https://docs.aws.amazon.com/directconnect/latest/UserGuide/limits.html) and idles the session above that.
- Emulation: #52's IPsec topology with a plain routed 8500-byte link in place of the tunnels; credential-free, as the e2e lane's `dx` scenario.
- Real-circuit qualification: the [Test Platform engagement](site-to-site-vpn-plan.md#aws-test-approvals) shared with the VPN canary (question 8).

### Cost

Preflight and emulation cost nothing.
A real lane adds a [TGW attachment](https://aws.amazon.com/transit-gateway/pricing/) ($0.05/hour) and a [port](https://aws.amazon.com/directconnect/pricing/): a 50 Mbps hosted connection costs $0.03/hour and a 1 Gbps dedicated port $0.30/hour (US, 2026-11-18), plus partner or colocation charges this plan does not estimate. A hosted VIF gets the 8500-byte MTU only if the partner's parent connection is jumbo-capable.
Transit VIFs work on [hosted connections of any speed](https://docs.aws.amazon.com/directconnect/latest/UserGuide/WorkingWithVirtualInterfaces.html).
