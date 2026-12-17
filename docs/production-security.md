# Qualify the appliance security controls

Use this procedure before admitting an appliance to a production EVPN fabric.

## Use when

Use a disposable deployment of the exact RHEL 10 image, FRR payload, and target architecture. Keep an independent management console available while changing ingress or rotating credentials.

## Don't use when

The collection's WireGuard topology is for development. Neither an established lab session nor an AWS private link proves that a production BGP session authenticates its peer. There is no qualified production BGP configuration in this release.

## How

1. Build, install, and boot the [FIPS candidate](../image/README.md#validate-fips-mode-on-a-booted-appliance). Record the booted digest, architecture, and FIPS check result. Repeat after reboot and image upgrade.
2. List every BGP session with both endpoints, its operator, its transport, and the mechanism that authenticates it. Obtain Product Security approval for each production path. On the isolated candidate, require establishment with the approved credentials and refusal when the peer presents the wrong credentials. Keep credentials and raw FRR configs out of evidence.
3. [Rotate the management SSH key](../ansible/docs/rotate-ssh-key.md). After rotation, verify a fresh connection with the replacement key succeeds and a fresh connection with the retired key fails. Preserve unrelated operators' access.
4. Check `ss -lntu` and the effective host and cloud ingress rules. From each authorized endpoint, verify the intended service works. From a tenant and an unlisted management source, verify SSH, BGP, and the metrics endpoints are unreachable where not authorized. Check UDP reachability with real tunnel or VXLAN traffic; a silent UDP probe does not prove filtering.
5. Compare `bridge link`, `bridge vlan show`, and `ip -br address` with the intended trunk, access ports, and gateway addresses. Check IPv6 link-local addresses as well as IPv4. From a tenant port, verify that the intended gateway and stretched peer remain reachable while host services stay inaccessible. Repeat after reboot.

## Example

For the production design, make the following decisions per session rather than applying a single transport choice to the fabric:

| Decision | Recommended design and benefit | Drawback or limit |
| --- | --- | --- |
| EVPN overlay through a VPN | Evaluate authenticated IPsec between the actual security endpoints with selectors and route policy that require protection for that peer pair. This can protect an unmodified FRR session on the encrypted segment. | A site tunnel authenticates its tunnel peer, which may not be the BGP speaker. Document every unprotected segment, prevent cleartext fallback and qualify MTU, failover and credential rollover. This is a proposal pending Networking and Product Security approval. |
| Direct Connect VIF | Evaluate terminating AWS-required TCP-MD5 on a separately supported customer router. This keeps incompatible authentication off the RHEL FIPS host. | Adds an operational boundary. It neither authenticates the overlay nor encrypts DX; the router owner must qualify the VIF independently. |
| TCP-AO on the appliance | Reconsider direct per-peer authentication when the shipping FRR, kernel and opposite peer explicitly support it together. It would bind authentication to the actual BGP connection. | No supported combination is established for this candidate. Keep production blocked instead of exposing an unqualified option. |
| New listeners on the host | Keep the site firewall and audit the full listener inventory against the site's approved services. Test the effective combination after a site reload and reboot. | A targeted drop rule does not protect a newly installed, unrelated service. Default-deny would cover future listeners but requires a site-specific management, IPv6 and recovery policy before rollout. |

An overlay BGP session inside an authenticated VPN and a Direct Connect VIF session have different peers. The VPN cannot authenticate the VIF. Record where the VIF terminates before deciding which device must implement its authentication. See the [per-session FIPS constraints](../plans/context/evpn-aws/containerfile-refactor-spec.md#required-outcomes).

## Edge cases

Record the host and embedded payload evidence separately. Passing the host verifier does not
establish that a payload uses an approved cryptographic module. On the same candidate:

- Run the [scheduled credential handoff](../ansible/docs/scheduled-ssh-rotation.md) twice and record the outcome of each fresh login, including the rejected identity.
- Repeat the listener and peer checks after site firewall reload, reboot and upgrade. Include the IPv6 management path and traffic arriving on each tenant bridge.
- In a disposable VM with console access, boot once with an invalid ingress policy. Verify the managed services stay down. Restore the policy from the console and verify the services recover.
- Reconcile both new and existing AWS routers with the supported controller. Compare the effective groups and verify reachability from allowed and unlisted endpoints.

Use these expectations when reviewing the current [on-prem topology](../ansible/roles/evpn_onprem_appliance/templates/nmstate.yml.j2):

| Interface | Intended host exposure | Investigate |
| --- | --- | --- |
| `trunk-br` | No IPv4 or IPv6 address. The physical trunk carries the configured stretch VLANs. | Any host address, extra trunk member, or unplanned VLAN membership. The dispatcher preserves the default PVID 1; check how the switch handles untagged traffic. |
| `trunk.<vlan>` and `vxlan<vni>` | Ports of the matching VNI bridge. | A port on the wrong bridge, a management address on a port, or a port from another tenant. |
| `br-vni<vni>` | The configured IPv4 gateway responds to gateway probes. Tenant packets must not reach SSH, metrics, or FRR management. | An extra address, an unexpected listener reachable from a tenant, or access to a different local host address through the same bridge. |
| Cloud relay | Routes the overlay traffic without terminating a VNI bridge. | Any appliance VNI bridge or VXLAN interface on the relay. |

FRR's neighbor password uses TCP-MD5. The target RHEL kernel disables MD5 in FIPS mode. TTL security limits packet reach but does not authenticate a peer. Do not weaken the crypto policy to make a session establish.

Host ingress rules do not define inter-tenant forwarding policy. A gateway SVI can intentionally have an IP address; its presence alone does not establish whether a tenant can reach the host's management services.
