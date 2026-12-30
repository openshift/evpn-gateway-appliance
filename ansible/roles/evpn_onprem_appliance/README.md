# evpn_onprem_appliance

Configures the on-prem side of the EVPN fabric: the transport endpoint, the
VLAN trunk interface, per-stretch VXLAN interfaces and bridges, and FRR
configured as the on-prem VTEP.

See [`meta/argument_specs.yml`](meta/argument_specs.yml) for the full input
schema (`evpn_transport_type`, `evpn_stretches`, `evpn_trunk_interface`, `evpn_bgp_ip`, `evpn_bgp_asn`,
`evpn_aws_vpn_tunnels`, `evpn_aws_infra_vpc_cidr`, `evpn_aws_workload_vpc_cidr`). The two VPC
CIDRs default to `10.100.0.0/16` and `10.200.0.0/16`; override them to match your VPCs.
Define one relay or a routed relay pair in `cloud_infra`.

## Input requirements

- Stretch VLANs, names and IPv4 subnets must be unique; VLANs must be 2-4094 and names non-empty.
  VNIs are derived as `10000 + vlan`. Use a network CIDR with prefix length at most 30 and an
  `onprem_gateway` inside it, excluding the network and broadcast addresses. Write the gateway
  without a prefix.
- BGP ASNs must be in 1-4294967295. Each relay's ASN must differ from the appliance
  and workload ASNs, which must also differ. The two relays may share an ASN or use different ASNs.
- `evpn_bgp_max_prefix` must be in 1-4294967295 (default `1000`).
- `evpn_bgp_ip` must be an IPv4 address without a prefix.
- WireGuard requires `evpn_wireguard_tunnel_ip` with an IPv4 interface prefix; its address must equal
  `evpn_bgp_ip`. Set the relay's distinct `evpn_wireguard_tunnel_ip`, explicit outer
  `evpn_wireguard_endpoint_ip`, and shared `evpn_wireguard_port` in 1-65535. `ansible_host` is management only.

## Preflight checks

Use `tasks_from: preflight` to run the appliance uplink checks without
changing host configuration. It shares `main`'s complete argument specification
(required fields, types and choices), but does not run the semantic assertions in
`validate`. Run `tasks_from: validate` separately for those checks.
For a pair of appliances, IPsec selects its reserved `ipsec1` and `ipsec2` interfaces;
WireGuard queries the appliance's route to the EVPN peer from `evpn_bgp_ip`
and requires an uplink distinct from the physical access port. Direct Connect checks
the connected next hop, minimum 1550-byte uplink MTU and routes within the VPC CIDRs
for single appliances and pairs.

`playbooks/preflight.yml` calls this entry point only for selected appliances,
after importing `validate_inventory.yml` and running the shared transport checks,
and before either relay or appliance configuration.
`main` calls `validate` first, then `preflight`, so direct role users retain the same protection. A full deploy
therefore checks the uplink twice; no cached result or skip flag bypasses the second check.
Non-IPsec multihoming checks need access to the appliance; no facts are gathered.

## AWS Site-to-Site VPN (`evpn_transport_type: aws_vpn`)

Two appliances form one multihoming pair with distinct VTEP addresses and `evpn_bgp_asn`
values, one shared ESI/LACP edge and shared anycast stretch gateways. Each has its own
customer gateway and two-tunnel VPN, advertising its `evpn_bgp_ip/32`;
workload route targets import both appliance ASNs. The customer
underlay must also route between the pair's VTEPs; AWS underlay imports admit only VPC prefixes.
Provisioning derives AWS routes and security-group prefixes from each appliance's `evpn_bgp_ip/32`.
This transport is not yet qualified for production (no MTU/MSS controls,
FIPS validation or hardening yet, including the egress filter and fail-closed boot below). Set `evpn_bgp_ip` to the appliance VTEP address,
and `evpn_bgp_asn` to the customer gateway ASN. The relay needs a
`evpn_bgp_ip` host variable. `evpn_wireguard_tunnel_ip` and `evpn_wireguard_port` are WireGuard-only.

Supply each appliance's complete `evpn_aws_vpn_tunnels` list, with two `inside_cidr` records.
`deploy.yml` fetches missing `outside_ip` and `secret_preshared_key` fields and `evpn_aws_vpn_bgp_asn`
from AWS in memory, matching tunnels by CIDR, or accepts explicit records from Ansible Vault.
When supplying the complete handoff yourself, set `evpn_aws_vpn_bgp_asn` under `onprem`;
reuse `evpn_bgp_asn` for the customer gateway.
Never put keys in plaintext inventory, since Ansible error excerpts can print neighbouring lines.
The only persistent key copy is `/etc/ipsec.d/ega-aws.secrets` (root, `0600`, no diffs); on bootc hosts,
earlier deployments keep their own `/etc` copy until pruned.

The IPsec replacement handler needs python3 3.11 or later (RHEL 10 ships 3.12).
IPsec needs Libreswan 5.0 or later (RHEL 10's; 4.x lacks `leftinterface-ip`). Non-bootc hosts get it
installed; bootc images must ship it with XFRM interface support (tested with 5.4.1), and `/etc/ipsec.conf` and
`/etc/ipsec.secrets` must include `/etc/ipsec.d`, as RHEL's do. The role runs
`ega-aws-1` and `ega-aws-2` as route-based tunnels on `ipsec1` and `ipsec2`, which it reserves, with eBGP to AWS
over each, advertising only `evpn_bgp_ip/32` and accepting only the two VPC prefixes; EVPN peers with the relay
from `evpn_bgp_ip`. Other traffic the appliance sends to the VPCs takes the tunnel's 169.254 inside address as
its source, which AWS does not route back, so test reachability from the VTEP address (`ping -I <evpn_bgp_ip>`).
When one tunnel fails, flows using it stop until BGP notices, up to the 30 s BGP hold time, and then move to
the other tunnel. All VXLAN traffic from the appliance to one remote VTEP takes the same tunnel, so the second
tunnel adds capacity only across several remote VTEPs.
Multihoming tracks both `ipsec1` and `ipsec2`, selected without a route probe before and after deploy.
The role's Libreswan Child SA up/down hook changes the corresponding XFRM link state, since an
XFRM interface alone does not track SA liveness. Before every pluto start, including crash recovery,
the service lowers any existing reserved links; new links start down and only the Child SA up hook raises them.
After Libreswan detects peer loss (DPD), loss
of both SAs makes FRR protodown the access Ethernet Segment; one surviving tunnel keeps it up.
This does not detect a forwarding failure while both SAs remain established.
A connection or key change replaces the tunnels one at a time, a down one first, and fails if a tunnel or its
BGP session is not back within 90 s; later deploys retry until a replacement succeeds. If
deploy reports that another replacement is still running when none is, an `ipsec` command it started is stuck
(for example on a stopped pluto) and holds the lock: restart `ipsec.service`, which briefly drops both tunnels,
check that `lslocks` no longer lists `/etc/ipsec.d/ega-aws.lock`, then rerun deploy. Do not delete the lock file
instead: a new file is a second lock, so two replacements could run at once.
Libreswan loads both tunnels' keys at once, so after a bad key change the other tunnel also fails at its next
re-authentication: correct the keys and redeploy promptly. While neither tunnel provides a route to a VPC,
policy rules drop traffic to both VPC prefixes, so a covering route cannot send it unencrypted. A route more
specific than a VPC prefix still wins, even with both tunnels up, and sends that traffic (VXLAN and EVPN BGP
included) unencrypted: install none, and keep DHCP classless static routes (option 121) off the uplink, until
an egress filter is added. The rules live on the VTEP's NetworkManager profile, so at boot they apply once NetworkManager
activates it, together with the VTEP address. Until then, appliance-originated traffic to the VPC prefixes could
leave unencrypted; VXLAN cannot, because the VTEP address does not exist yet. On real VM boots NetworkManager
installed the rules with or before the uplink's default route and no cleartext left, but that ordering is not
guaranteed (a fail-closed boot is not yet implemented). Changing a VPC prefix or `evpn_bgp_ip` needs a teardown first, because nmstate keeps the old rules. FRR applies configuration
changes in place (`evpn_frr`); a new AWS inside address or ASN resets that tunnel's BGP session. Teardown
removes only the role's connections, keys and rules, plus any XFRM policies, states and interfaces (`ipsec1`,
`ipsec2`) left with the reserved if_id 1 or 2, even when pluto is stopped; it removes `ega-aws.conf` last, so a
rerun retries a failed removal, and leaves if_ids 1 and 2 alone on a host without that file. It leaves other Libreswan connections
running and the Libreswan service enabled; with no appliance connections it carries no traffic, so disable it if nothing else uses it. IPsec
assumes one relay.

The host needs reachability to both AWS endpoints on UDP 500 and 4500 (or ESP without NAT); the role
configures no host firewall. While AWS maintenance has one endpoint down, deploy's health checks fail until it
returns, and a deploy that changes the IPsec configuration fails after 90 s until both are up.

MTU budget (a limit, not enforced): AWS VPN tunnels carry at most 1446 bytes, or 1438 with
NAT-T and AES-GCM, and VXLAN adds 50, leaving a 1388-byte workload MTU behind NAT-T (1396
without; inner TCP MSS 1348 for IPv4, 1328 for IPv6, at 1388); AWS VPN does not support path MTU discovery
([VPN quotas](https://docs.aws.amazon.com/vpn/latest/s2svpn/vpn-limits.html)). There is no
MTU/MSS/DF control yet.

## Health checks

Use `tasks_from: health_check` to check an already configured appliance
without running deployment tasks. It checks the FRR container, a remote
VTEP for each stretch's VNI (`10000 + vlan`) when
`evpn_health_check_workload` is true (default false), and transport health: the relay
BGP session and handshake when WireGuard is selected. With two appliances, it also
requires the local Ethernet Segment to be operationally up.

For all transports, it reports loss and average RTT over 20 pings from
`evpn_bgp_ip` to each `cloud_workload` peer's `evpn_bgp_ip`, and keeps the results
under `evpn_health_check_baseline` in the run's statistics (`set_stats`, AAP job
artifacts), keyed by appliance and VTEP. Total loss to any peer, or no peer to measure,
fails; partial loss and RTT are reported only. These are VTEP probes, not workload
or full-size MTU tests. In appliance-only runs, an empty `cloud_workload` group is
populated through the relay role's controller-side frr-k8s discovery, using the
controller's kubeconfig. Supply peers in inventory to avoid discovery.

For `evpn_transport_type: aws_vpn`, it requires both Libreswan Child SAs and both AWS
underlay BGP peers. `evpn_aws_vpn_health_check` (default true for
`aws_vpn`) also runs the AWS role's read-only `vpn_status` check on the controller,
using its AWS credentials. Set it false only in emulation; no AWS credentials
are copied to the appliance.

For `evpn_transport_type: direct-connect`, it also sends unfragmented 1550-byte pings to
every workload VTEP from `evpn_bgp_ip`. `evpn_direct_connect_health_check`
(default true for Direct Connect) runs the AWS role's read-only
[`dx_status`](../evpn_aws_infra/README.md#read-only-direct-connect-checks-tasks_from-dx_status)
on the controller. Set it false only in emulation.

Health checks share the complete `main` argument spec: supply the normal
appliance deployment inputs, including `evpn_trunk_interface`, `evpn_bgp_ip`,
`evpn_bgp_asn`, `evpn_bgp_workload_asn`, `evpn_transport_type`, and `evpn_stretches`, even where the
checks consume only a subset. See the `health_check` entry in
[`meta/argument_specs.yml`](meta/argument_specs.yml).

The public `network.evpn_gateway.health_check` playbook runs these checks
against `onprem` and the relay checks against `cloud_infra`.

## AWS Direct Connect (`evpn_transport_type: direct-connect`)

Not yet qualified on a real circuit. The customer's network
carries the underlay: a customer router terminates the transit VIF's BGP session
(AWS requires MD5, which FIPS-mode kernels disable), routes each appliance's
`evpn_bgp_ip/32` to the appliance and advertises it over the VIF; every hop
from the appliance to the VIF carries 1550-byte packets unfragmented. Set
`evpn_direct_connect_next_hop` to that router's address on the appliance's uplink: FRR routes
`evpn_aws_infra_vpc_cidr` and `evpn_aws_workload_vpc_cidr` to it, naming the uplink that reaches
it; when the uplink loses carrier, FRR withdraws them and, as for IPsec, policy rules
drop VPC traffic rather than let it take another route (with carrier but no address, such
as after its NetworkManager connection goes down, the traffic is lost on the uplink). Add no
other routes or policy routing for those CIDRs (kernel, NetworkManager or
another daemon); the preflight refuses any route in the main table that FRR did
not install, so run `teardown.yml` before switching from another transport. As
for IPsec, a change to a VPC CIDR or `evpn_bgp_ip`
also needs `teardown.yml` first, since nmstate keeps the old policy rules, and a
prefix change needs AWS reprovisioning too. The role does not configure the
uplink, which must not be `evpn_trunk_interface`: give it an address on
`evpn_direct_connect_next_hop`'s subnet, outside the appliance VTEP addresses and the VPC CIDRs, and
an MTU of at least 1550. The role resolves the directly connected `evpn_direct_connect_next_hop`
to select the same uplink before and after deployment, for both Ethernet Segment
tracking and FRR static routes. No bootstrap route to the relay is needed; the VTEP
source is added later on the dummy interface. DX multihoming tracks that interface's
link state; a remote circuit or router failure with local carrier up does not protodown
the access side. EVPN BFD detects peer loss but does not change uplink state. It sets `net.ipv4.conf.all.arp_announce` to 2, so
ARP requests on the uplink carry the uplink's address rather than the VTEP's
(teardown or another transport restores the configured setting, else 0). The key is host-wide
because a per-device one would not follow a renamed or replaced uplink. It
configures no tunnel and no underlay BGP. As with
IPsec, nmstate owns `ega-vtep` (`evpn_bgp_ip/32`), and the EVPN neighbor is
each relay's `evpn_bgp_ip`, with source `evpn_bgp_ip` and only the `l2vpn
evpn` address family; both ends use `ebgp-multihop 255`, since the customer's
routed path has an unknown hop count. `evpn_wireguard_tunnel_ip` and `evpn_wireguard_port` are
not used. One appliance is supported by the transport implementation; the emulated
multihoming lane also exercises a pair with distinct `evpn_bgp_ip` and `evpn_bgp_asn` values,
each with its own `evpn_direct_connect_next_hop`. Active-active forwarding
on a real DX circuit remains unqualified. AWS provisioning and telemetry
refuse a pair; the emulated lane sets `evpn_direct_connect_health_check: false`. VXLAN and
the EVPN BGP session cross the customer network and the circuit unencrypted and
unauthenticated. MACsec on the customer's dedicated connection covers only
the cross-connect, not the appliance's link to the router; for encryption between
the appliance and the TGW, use the IPsec transport.

## Known limitations (tracked, not fixed by this role)

- The on-prem networking (nmstate, `tasks/nm_networking.yml`) is exercised by
  the Molecule lane against a veth stand-in trunk; it is not yet validated
  against actual hardware or a real tagged customer trunk (source-audit.md).
- WireGuard and EVPN have no inbound/outbound route policy beyond a
  defensive EVPN `maximum-prefix`; IPsec underlay IPv4 has the VPC/VTEP prefix
  lists described above. See the comment at the top of
  `templates/frr-onprem-appliance.conf.j2`.
- One appliance in `onprem` uses single-link mode. Two appliances
  use all-active multihoming and require an upstream LACP-capable Ethernet
  Segment. The role creates a persistent NetworkManager bond profile.
- The fixed ESI allows one multihomed appliance pair per EVPN domain. A second
  pair would advertise the same ESI.

Both modes attach fixed-VNI VXLAN interfaces to the shared VLAN-aware bridge
as access ports. Each gateway SVI lives on the corresponding VLAN interface.
Multihoming adds the appliance bond and Ethernet Segment configuration and
uses the shared anycast SVI MAC.

With multihoming, the role works around an FRR bug: a MAC learned on the bond before its
Ethernet Segment attaches is advertised without the ESI. After every FRR container start
and every deploy, `/etc/ega/es-fdb-flush.sh` waits up to 30 seconds for the bond's local
ES. Only if a local MAC on the bond lacks the ESI does it flush the bond's non-permanent
FDB entries (including non-permanent static ones) once and log `ES_FDB_FLUSHED` with those
MACs. A flush can cause brief flooding or loss. Failures of the check are ignored. A
zebra-only restart inside the container is not covered; redeploy to repair it. Remove the
hook once the pinned FRR image has the fix.

The role manages the physical trunk's NetworkManager profile as
`ega-trunk-<nic>` in both modes. Applying the role can rename an active profile
on the selected NIC. Changing `evpn_trunk_interface` releases the previous trunk
if its device is still present and removes its saved profile if the device is gone.
Release detaches the trunk, renames its profile to the interface name, and
preserves settings such as MTU. Teardown releases the selected trunk in either
mode and uses the normal networking reconcile with no evpn_stretches. It also removes
saved trunk profiles for missing NICs and the IPsec VTEP and its routing rules.
In single-appliance mode, redeploying with no evpn_stretches
also releases the trunk, and an existing bond can serve as the selected trunk.
Multihoming requires at least one stretch.

## Example

```yaml
- hosts: onprem
  become: true
  roles:
    - evpn_onprem_appliance
  vars:
    evpn_transport_type: wireguard
    evpn_wireguard_port: 51820
    evpn_bgp_ip: 10.44.44.1
    evpn_wireguard_tunnel_ip: 10.44.44.1/24
    evpn_bgp_asn: 65044
    evpn_bgp_workload_asn: 65200
    evpn_stretches:
      - vlan: 100
        name: production
        subnet: 10.42.1.0/24
        onprem_gateway: 10.42.1.1
    evpn_trunk_interface: trunk0
```

The relay inventory host supplies `evpn_bgp_ip`, `evpn_bgp_asn`,
`evpn_wireguard_tunnel_ip` and `evpn_wireguard_endpoint_ip`.

For two appliances in `onprem`, set `evpn_trunk_interface` to the
physical edge-facing port on each host. The role creates a single-member
`trunk-bond1` with the ES system MAC `02:65:67:61:00:01` and discriminator 1,
yielding ESI `03:02:65:67:61:00:01:00:00:01`. The anycast SVI MAC is
`02:00:5e:00:00:01`. FRR breaks DF ties using the VTEP address.

Use direct-connect with a unique `evpn_bgp_ip` and `evpn_bgp_asn` on
each host. The role selects the DX uplink from the directly connected `evpn_direct_connect_next_hop`.
WireGuard keeps its route lookup from `evpn_bgp_ip` to every `cloud_infra` relay, as before.
Each selected uplink must be an interface other than loopback or the access port. The role
tracks the selected interface's state, not handshake age, so loss of the remote peer
with that interface up does not protodown the access side.
The relay derives the appliance neighbors from inventory and enables BFD.

For relay HA, place both relays in `cloud_infra` and use the same routed
transport on all hosts. Each relay supplies its own `evpn_bgp_asn`; configure
each workload speaker's neighbor with the corresponding relay's ASN. With
direct-connect or AWS VPN, FRR peers with both relays' distinct `evpn_bgp_ip`
addresses; AWS VPN requires these addresses inside `evpn_aws_infra_vpc_cidr`.
BFD is enabled on both relay sessions.
