# Two-edge EVPN multihoming

Draft proposal for the [CORENET-7502](https://redhat.atlassian.net/browse/CORENET-7502)
follow-up. [PR #43](https://github.com/openshift/evpn-gateway-appliance/pull/43)
covers appliance and access-link failures with one customer edge. Extend that
topology so traffic also recovers after losing either entire edge, once that
edge's forwarding role has moved to its peer.

## Topology and forwarding

Both customer edges carry the **same stretched VLANs and VNIs**. Each edge forms
its own LACP bundle with one link to each appliance. Each appliance has two
edge-facing bonds, one per edge, and remains an active EVPN VTEP.

```mermaid
flowchart LR
    A["Customer edge A · ES 1"] --- P["Appliance A"]
    A --- Q["Appliance B"]
    B["Customer edge B · ES 2"] --- P
    B --- Q
    P -. EVPN .- R["EVPN relay"]
    Q -. EVPN .- R
    R -. EVPN .- K["OpenShift workload VTEP"]
    P ---|VXLAN| K
    Q ---|VXLAN| K
```

The customer edge pair owns active/standby forwarding. The active edge
forwards all stretched VLANs, and its peer is standby for the full set.
The appliance design assumes the standby can take over those VLANs and that
the edge pair enforces one forwarding path between the customer network and the
appliances during steady state and switchover. Confirm that the target NSX or
physical topology supports both LACP bundles and the forwarding handoff. A
standby bundle may retain carrier and LACP membership, so tests must observe
forwarding and MAC movement in addition to link state. Appliance all-active
multihoming and customer-edge active/standby forwarding operate independently.
[Original edge HA assumptions](https://github.com/jcaamano/evpn-gateway-appliance/blob/66e6615705dfdf2a749cbfe6b7ec6bb0d93db571/plans/context/evpn-aws/multihoming-spec.md#7-dependencies-and-assumptions)

Keep one VLAN-aware bridge per appliance. Admit the deployment's stretch VLANs
on both bonds. Each stretch keeps its existing VLAN-to-VNI mapping, a single
VXLAN access port, and one anycast gateway SVI per appliance. FRR configures one
Ethernet Segment per bond and advertises Type-1 and Type-4 routes for each ESI.
Verify designated-forwarder state for each segment on the shared VNIs. EVPN
split horizon governs overlay flooding. The customer edge pair must prevent
parallel forwarding paths on the customer side.
[VLAN-to-VNI mapping](../../../docs/design.md#3-vlan-to-vni-mapping) ·
[RFC 8365](https://www.rfc-editor.org/rfc/rfc8365.html#section-8.3.1)

## Inventory and reconciliation

Propose a host-local `edge_trunks` list with one physical interface and ES ID
per edge. The ID identifies the same edge on both appliances, even if their NIC
names differ. Both entries inherit VLAN membership from `stretches`.

```yaml
# Example host variables on one appliance
edge_trunks:
  - interface: eth1
    es_id: 1
  - interface: eth3
    es_id: 2
```

- Normalize existing `trunk_interface` input to the current one-edge layout.
  Preserve the default ESI discriminator of `1`, the legacy bond name, and the
  existing single-appliance behavior. Match peer entries by ES ID so reordering
  the list leaves the deployed configuration stable.
- Before mutation, check that the two-edge inventory contains two appliances
  with matching ES IDs and stretch mappings, distinct trunk NICs on each host,
  and valid, distinct ES IDs. Reject conflicting legacy and new trunk inputs.
  Preflight the selected interfaces on each appliance and check that the derived
  bond names are valid and available. The ES system MAC and discriminator form
  the ESI. With the current fixed system MAC, reserve IDs to avoid collisions
  across appliance pairs in the same EVPN domain.
- Render each bond through nmstate and its ES stanza through FRR. Once
  [PR #77](https://github.com/openshift/evpn-gateway-appliance/pull/77) lands, use
  `ega-trunk-<nic>` ownership for each selected NIC following
  that profile lifecycle. Reapply
  without replacing unchanged profiles. Removing one edge prunes its managed
  profiles and removes its bond while preserving the other edge. Full teardown
  releases both active physical profiles, preserving settings such as MTU.
  [Per-trunk ES ID review](https://github.com/openshift/evpn-gateway-appliance/pull/43#discussion_r4756850539)

## Acceptance and sequencing

| Check | Expected result |
| --- | --- |
| Inventory, reapply and teardown | Reject mismatched or duplicate IDs before mutation. Preserve the single-edge ESI and profile UUID on reapply. Remove one edge independently and preserve both NIC profiles' settings on full teardown. |
| Steady state | Both bundles have two LACP members. Each appliance receives Type-1 and Type-4 routes from its peer for both ESIs. Check the DF for each ES/VNI and bidirectional known-unicast traffic on the active edge. |
| One access link fails | The affected ES loses that appliance's next hop. The other ES and relay sessions stay up. Traffic on the affected edge recovers over its surviving member. |
| One appliance fails | Both bundles retain their surviving member. Each edge can forward through that appliance when active. Traffic recovers after convergence. |
| Either entire edge fails | Keep both appliances and the relay up. Move customer forwarding to the surviving edge. Verify that the same endpoint IP/MAC remains reachable and the workload learns that MAC on the surviving ESI. Exercise both directions of switchover and record packet loss and time to recovery. |
| Flooding after switchover | On the supported appliance payload, verify single-copy delivery toward the active edge and check that CE-originated flooded frames do not loop back. Record broadcast, multicast, and unknown-unicast results separately. |

1. Review the active/standby forwarding contract and the inventory proposal.
   Build on #77 for profile reconciliation and add Molecule coverage for input
   validation, reapply, and teardown.
2. Extend the existing multihoming test with two edge bundles and one relay.
   Emulate the customer handoff and move the same endpoint between edges.
   Reuse the real OVN-Kubernetes and FRR-K8s workload from
   [PR #49](https://github.com/openshift/evpn-gateway-appliance/pull/49) when
   available. Relay HA retains its own outage checks.
3. Qualify the edge handoff on the target NSX or physical setup. Record
   physical failure and `vmxnet3` protodown results and qualify flood suppression
   on the supported FRR payload. Track
   [FRR #23741](https://github.com/FRRouting/frr/pull/23741) for broadcast and
   multicast. Unknown unicast needs separate validation.
