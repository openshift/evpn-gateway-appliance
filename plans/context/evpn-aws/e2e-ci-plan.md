# End-to-end CI

What end-to-end (e2e) CI must prove, where each proof runs, and what the live lanes need.
Image boot, AMI import and release gates stay in the
[BIB contract](bib-configuration-spec.md#disk-validation-and-aws-lifecycle) and the
[pipeline plan](pipeline-spec.md#3-integration-gates-and-test-infrastructure). Jira, Prow and
pull requests checked 2026-11-25 to 2026-12-03.

## Lanes

| Lane | Runs | Proves | Cannot prove |
| --- | --- | --- | --- |
| Offline fakes | `make verify` on every PR | AWS call shapes, inputs, teardown order and error paths against a fake `aws` CLI; preflight refusals | Live AWS behavior |
| Emulated | Prow `e2e` on every code PR: containerlab on a rented EC2 host | The shipped `deploy.yml`, run from the test EE against CI appliance images: BGP, EVPN, L2, transports, HA faults, upstream OVN-Kubernetes EVPN in kind | AWS gateways and events, the OpenShift payload, hardware |
| Live AWS | A dedicated AWS account | Provisioning, handoff, telemetry and teardown against real AWS; OpenShift EVPN across a real transport | Direct Connect without a circuit; on-prem hardware |
| Labs | Before a release, outside CI | Direct Connect, scale, on-prem trunk and VMware, physical multihoming | — |

## How e2e tests are written

- The product runs through `network.evpn_gateway.deploy` from the EE, as AAP runs it.
- Setup, faults and assertions are roles in the test collection (`network.evpn_gateway_test`)
  over FRR's JSON, and fail when their query fails or a host group they require is empty.
- A new check joins an existing scenario unless it needs a topology or deploy configuration
  that none has, because each scenario pays a full deploy.
- Detailed authoring rules, including reviewers' asks on #26 and #43, go in `test/e2e/README.md`.

JUnit comes from `ansible.builtin.junit` for the test collection's playbooks only, replacing the
unused pytest and testinfra layer, so the deploy's output stays out of JUnit.
Artifacts stay an allowlist of diagnostics: no SSH keys, WireGuard or IPsec secrets, or
kubeconfigs.

## Per-PR scenarios

| Scenario | Topology or configuration | Proves | Source |
| --- | --- | --- | --- |
| `emulated` | Appliance, relay and standalone workload VTEP; WireGuard | Fabric checks; retires as below | main |
| `ipsec` | Two appliances, each with its own customer gateway, VPN and key handoff; a Libreswan + FRR node stands in for the TGW, with public test-only PSKs | Both tunnels and BGP sessions per appliance, the PSKs never in output. As an IPsec multihoming pair (7502), losing one appliance's tunnels makes FRR request protodown of its access link, and once that link is down the peer carries the edge MAC with zero-loss pings | #52 (7500) |
| `dx` | One routed 8500-byte link stands in for the customer router, VIF and DX gateway | Safe MTU, 1550-byte don't-fragment checks both ways, teardown leaving no FRR routes. To add: an insufficient far-end MTU, which those checks must catch | #57 (7708) |
| `multihoming` | Two appliances on one Ethernet segment | Type-1/4, DF election, LACP, BFD; after access-link loss, the peer as the edge MAC's sole next hop and zero-loss pings both ways; uplink loss, asserting protodown | main (7502) |
| `relay-ha` | Two relays | Reachability after FRR stops on each relay. To add: each VTEP learns the other's routes through both relays, and relay FRR and link loss under traffic with zero loss and a Type-2 learned and withdrawn during the outage | #49 (7503) |
| `kind` | Upstream OVN-Kubernetes EVPN with frr-k8s in kind | Relay peering with frr-k8s (7515). To add: pod reachability (#26, 7695), per-VNI route targets, MAC separation and day-2 CUDN lifecycle (#61, 7513; its day-2 pod MAC/IP check awaits an OVN-Kubernetes fix), and 7508's checks below | main |

`multihoming` does not yet claim flood handling
([CORENET-7784](https://redhat.atlassian.net/browse/CORENET-7784)), withdrawal on BGP
or BFD loss with carrier up, failover after an appliance FRR restart, or that the restarted
appliance's MACs regain their ESI (its later restored-route check retries, so it fails only
sometimes without the repair); each
joins when 7502 delivers it. Withdrawal on carrier loss, and the access NIC or bond honouring protodown after uplink or tunnel
loss, are lab checks on real NICs.

PR #57 moves `multihoming` onto the `dx` shape. Whichever of #49
and #57 merges second turns `relay-ha` into `dx` with two relays.

The lane runs the OCP payload's `metallb-frr` image, not
the shipped FRR ([FRR metrics plan](frr-metrics-plan.md)).

### Remaining 7508 work

| 7508 point | State on main | Next step |
| --- | --- | --- |
| 1 Environment | Containerlab in Prow `e2e`, installed by an unpinned script | #72 pins it by checksum |
| 3 Type-2/3 | Prefix counts and a remote VTEP per VNI | Add the appliance's Type-3 per VNI on each frr-k8s node and the on-prem hosts' Type-2s as frr-k8s sees them, and run #26's pod MAC/IP Type-2 check per stretch |
| 4 L2 per VNI | Ping in both directions | Zero-loss ping both ways |
| 5 VNI isolation | Disabled: the appliance routes between stretch subnets | Now, in `kind`: on-link probes between VNIs both ways, after same-VNI controls, without #61's test-only `FORWARD` drops. After the isolation change ([decisions](#decisions)): routed probes between stretches and to the appliance's other addresses, also in `multihoming` |
| 6 Internet-mode MTU/MSS | No clamp yet ([CORENET-7709](https://redhat.atlassian.net/browse/CORENET-7709)) | With 7709, in `kind` and `ipsec`: the MTU, MSS, DF and oversized-UDP checks of the [networking handoff](networking-spec.md#required-handoff-to-ciqe), item 3 |

## Live AWS lanes

Both lanes follow jcaamano's [proposal](https://github.com/openshift/evpn-gateway-appliance/pull/42#discussion_r4616321441);
neither exists yet.

### Transport canary

- Topology: the project TGW and VPC from `evpn_aws_infra`, a Site-to-Site VPN to an EC2 instance
  acting as the customer gateway, the relay (two once #49 merges), and the test collection's standalone VTEP instead of
  OpenShift.
- Proves 7500's criteria against real AWS ([VPN plan](site-to-site-vpn-plan.md), AC1–AC5) and
  7708's NAT traversal, since the instance sits behind EC2's one-to-one NAT. The periodic adds a
  Child SA rekey, relay loss (reusing step 7's fault) and `ReplaceVpnTunnel`, each under traffic
  with forwarding over the surviving path and recovery asserted; a pre-release run covers the
  eight-hour IKE SA rekey.
- Trigger: a postsubmit and a periodic on `main`. PRs from Prow's trusted authors that change the
  playbooks, AWS infra, transport or health roles, or the canary's fixtures, once decision 11's
  owners and Test Platform approve that exception to the
  [credential boundary](ci-bootstrap-spec.md#credential-boundary) (7500 criterion 6): PR code
  could read every VPN key in an account of disposable resources.

### Full-stack qualification

- Topology: an OpenShift IPI cluster on AWS with native EVPN (7498's first criterion, 7512), the
  relay peering frr-k8s, and the canary's emulated on-prem site over the VPN. 7517 adds a second
  cluster with a distinct ASN, which needs the relay to accept a workload ASN per cluster and the
  appliance to import each cluster's route targets.
- Runs the `kind` checks against the appliance (7512, 7513), the criteria of 7516–7518, 7519's
  failure recovery, 7520's VPN checks, 7514's once 7709 lands, and the OCP feature combinations
  of the [networking handoff](networking-spec.md#required-handoff-to-ciqe), item 7. Before a release it also qualifies the
  [OCP update paths](pipeline-spec.md#ocp-update-paths) with traffic running.
- Follows the [OCP lanes](pipeline-spec.md#ocp-qualification-lanes)' case-count and evidence
  contract.
- Weekly and on demand before a release. Published OCP EVPN support is bare metal only, so this
  is evidence, not support, until decision 18 says otherwise.

## Labs

- Direct Connect: transport and full-stack qualification over hosted transit VIFs, including VIF
  failover under traffic.
- Image upgrade and rollback (7510): #62's runner on two bootc peers; container nodes cannot
  exercise a bootc switch.
- Scale and performance: the rest of 7519, and 7520's WireGuard relay measurement.
- On-prem trunk, VMware and physical multihoming: 7502's cable-pull, power-loss and
  access-withdrawal checks in the manual environment of
  [CORENET-7774](https://redhat.atlassian.net/browse/CORENET-7774).

## Accounts and credentials

CI today uses the shared `openshift-org-aws` profile only to rent the containerlab host. The live
lanes need, in one Test Platform request:

1. A funded AWS account used only by these lanes, in `us-west-2`: VPN readback cannot be scoped
   by tag and returns pre-shared keys
   ([VPN plan question 9](site-to-site-vpn-plan.md#questions-for-owner-decision)). This is
   decision 11.
2. Two [cluster profiles](https://docs.ci.openshift.org/how-tos/adding-a-cluster-profile/)
   restricted to this repository, with separate credentials: the canary's, limited to what the
   collection creates, reads back and deletes, and the full-stack lane's, which adds the
   installer's permissions in mint mode. Canary jobs cannot reach the installer credentials.
   Plus a Boskos quota and a Route53 base domain.
3. Cleanup by the [AWS lifecycle contract](bib-configuration-spec.md#disk-validation-and-aws-lifecycle),
   keyed by the Prow job ID, and a budget alarm.
4. For Direct Connect: a DX gateway and hosted transit VIFs in the same account (#57 supports
   same-account only), on a hosted connection with a jumbo-capable parent so the 1550-byte path
   can be qualified.

## Work, in order

Each step names what it waits on.

1. Ask decision 11's owners and Test Platform for the account, profiles and cleanup above; the
   longest lead time, and no code depends on it.
2. 7515's separation check (`make verify` fails if test content ships in the collection), and
   JUnit for the test collection, failing on skipped or missing required assertions as the
   [result contract](ci-bootstrap-spec.md#test-placement) requires. Separate changes; wait on
   nothing.
3. 7508's points 3, 4 and on-link 5 in `kind`, with a second stretch and images pinned by digest,
   next to #26's `l2_pod` check once #26 merges, folding in #61's checks instead of its separate
   kind cluster (jcaamano on #26).
   #61's day-2 lifecycle joins `kind` after them, last in its playbook list, without blocking
   steps 4 and 5. Waits on #26.
4. #53's metrics check (now requiring the EVPN series for each stretch VNI) moves to `kind` now,
   and #74's FRR restart check once #74 merges; `emulated` then retires (jcaamano on #23) once
   step 3 lands. The transport and HA scenarios keep the standalone workload VTEP.
5. The isolation change ([decisions](#decisions)) with Molecule covering reboot, modify and
   teardown, and its `multihoming` probes, waiting on the decision; its `kind` probes, which
   unblock 7513's no-leak criterion, also wait on step 3.
6. VPN error paths, and separate gateway, VPN, handoff and teardown per appliance (jcaamano on
   #42), on #57's fake `aws` plus a fake EC2 endpoint for the `amazon.aws` modules the handoff and
   teardown call. Waits on #57.
7. 7519's checks: excess advertisement in `multihoming` (the relay drops only the appliance over
   `max_prefix`; the peer's session and routes stay up); relay loss under traffic in `relay-ha`,
   waiting on #49.
8. The canary, then full-stack qualification (QE). Waits on step 1 and #52; the periodic's relay
   loss also on #49 and step 7.

## Jira changes

Made once this plan is approved; until then the issues stay as they are. Stories not listed keep
their scope.

| Issue | Change | Scope after the change |
| --- | --- | --- |
| New story under 7498 | Create: "Finish the emulated e2e harness" | Steps 2–4; [7508](https://redhat.atlassian.net/browse/CORENET-7508) and [7515](https://redhat.atlassian.net/browse/CORENET-7515) stay Closed |
| New story under 7498 | Create: "Stop the appliance routing between stretches" | Step 5; 7513 keeps the isolation probes (7508's point 5) |
| New story under 7498 | Create: "Deliver the AWS transport canary" | The account request and the [transport canary](#transport-canary) |
| [7500](https://redhat.atlassian.net/browse/CORENET-7500) | Edit criteria | Its canary criteria point to the canary story; the two-appliance `ipsec` case and the VPN error-path fakes stay |
| [7708](https://redhat.atlassian.net/browse/CORENET-7708) | Add criteria (it has none) | Decision 20's scope: Direct Connect, hardening, FIPS, qualification |
| [7695](https://redhat.atlassian.net/browse/CORENET-7695) | Edit criteria | Step 3's shared `kind` scenario replaces "independent from containerlab lane" (jcaamano on #26) |
| [7519](https://redhat.atlassian.net/browse/CORENET-7519) | Add criteria | Step 7's checks; existing criteria stay in full-stack and labs |
| [7709](https://redhat.atlassian.net/browse/CORENET-7709) | Add criteria (it has none) | MTU, MSS and DF controls with 7508's point 6; [7514](https://redhat.atlassian.net/browse/CORENET-7514) keeps OpenShift qualification |

## Decisions

Each is a proposal until the named team approves it and
[kickoff-decisions.md](kickoff-decisions.md#decisions-at-a-glance) records the owner, date and
link.

| Question | Proposal | Confirms |
| --- | --- | --- |
| Test tooling | [How e2e tests are written](#how-e2e-tests-are-written) | This repository's approvers |
| Required jobs | `verify`, `molecule` and `e2e`, running every discovered scenario; `ipsec` and `dx` join when #52 and #57 merge (7500 criterion 6). Live lanes are not required PR checks; release gates consume their evidence, bound to the [candidate](pipeline-spec.md#candidate-snapshot) they tested | This repository's approvers |
| Jira changes | [Jira changes](#jira-changes) | 7498 owner, each issue's assignee |
| Isolation model | The appliance does not route between stretches, and traffic arriving on a stretch reaches only that stretch's gateway (ICMP echo and replies). Hosts that route through `onprem_gateway` lose off-subnet reach | 7498 owner, PM and Architecture |
| Canary trigger | As in [Transport canary](#transport-canary) | 7498 owner, decision 11 owners, Test Platform |
| AWS account | [Accounts and credentials](#accounts-and-credentials) | Decision 11 owners, Test Platform |
| QE owner | The QE lead owns 7512, 7514 and 7516–7520 until assigning one engineer | QE lead |
| Direct Connect | Hosted transit VIFs for pre-release qualification | Management, decision 11 owners, 7708 owner |
