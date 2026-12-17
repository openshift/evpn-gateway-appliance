# evpn_ingress

Restrict host services on the collection's WireGuard development topology.

## Use when

The three router roles apply this role before configuring their network interfaces or starting FRR.
It protects both IPv4 and IPv6 host input. Other host firewall rules still apply.

## Don't use when

Do not apply this policy to a Direct Connect or IPsec deployment. Those transports require
their own peer addresses and protocols. This policy does not control forwarded traffic or
isolate one tenant subnet from another.

The stock RHEL `nftables.service` flushes the entire ruleset when stopped or
reloaded. The role refuses an active or enabled stock unit. Migrate existing
rules with console access first. Do not enable the stock unit afterward or
run a site firewall reload that flushes tables owned by other services.

## How

1. Set the relay address and populate `cloud_workload`, or allow discovery of running frr-k8s nodes. The relay
   also needs `wireguard_peer_ip`, the on-prem IPv4 address it sees after NAT. An explicit
   `evpn_aws_infra_admin_cidr` ending in /32 supplies that address when both sources coincide.
2. Set `evpn_ingress_ssh_sources` to the IPv4 and IPv6 CIDRs authorized to use SSH.
   Include the source as seen by the appliance after a bastion or NAT. If omitted, the role
   uses a restricted `evpn_aws_infra_admin_cidr` on cloud routers only. On-prem requires an
   explicit policy because AWS may see a different address after NAT. Explicit `[]` preserves site-managed SSH outside tenant interfaces. Use
   `evpn_ingress_ssh_port` for sshd's **local** port (default 22); `ansible_port` is the
   controller's destination port and may differ with port forwarding. A managed policy
   requires observable sshd listeners on that port and, for remote execution, a matching
   unprivileged SSH connection tuple. This check cannot tell which interface received the
   connection. Manage the host over a non-tenant interface, keep a console open, and prove
   a fresh login after applying the policy. A local run cannot prove remote access.
3. Run the deployment. The role replaces only its own `inet ega_ingress` nftables table.
   On reboot the managed SSH, router, exporter, and Podman restart units require successful
   policy loading. A bad policy can therefore require console recovery. Repair the rules
   there, validate with `nft --check --file /etc/ega-ingress.nft`, then start the ingress
   unit and the failed dependent units. The Podman restart dependency covers every container
   managed by that service; use this role on a dedicated gateway.
4. Inspect `nft list table inet ega_ingress`. From an allowed peer, verify BGP establishment
   and real VXLAN traffic. From a tenant interface, verify the local SVI answers pings but
   TCP connections to SSH, BGP and metrics fail. Repeat from an unlisted management source.

## Example

```yaml
wireguard_peer_ip: 198.51.100.12
evpn_ingress_ssh_sources:
  - 192.0.2.5/32
  - 2001:db8:1::/64
```

## Edge cases

| Traffic | Host input policy |
| --- | --- |
| BGP (TCP 179) | Exact neighbor and local address from FRR inventory; tunnel peers must arrive on wg0 |
| VXLAN (UDP 4789) | From the opposite VTEP to the local VTEP only; on-prem requires wg0. The relay forwards VXLAN without a local VXLAN listener |
| WireGuard | The relay admits its configured on-prem source on the WireGuard UDP port. The client initiates the tunnel |
| FRR VTY, BFD and exporters | Remote access to the protected ports is blocked; local tools can use loopback and FRR sockets |
| Tenant bridge | Allows IPv4 echo to that stretch's local gateway and replies to host-originated traffic. All other IP traffic to the host is dropped, including IPv6 link-local traffic |

The on-prem trunk bridge has neither IPv4 nor IPv6 enabled. Each VNI bridge intentionally
has an IPv4 SVI. On the workload router, the kernel may also assign link-local IPv6
addresses; the input filter covers them. The rule checks the incoming interface even
when the destination is another local address. ARP and L2/L3 forwarding remain available.

The protected interface names (`br-vni*`, `vxlan*`, `trunk-br`, `trunk.*`) are
reserved for the appliance on these hosts. The input policy stays in place after router
teardown. When retiring the appliance, stop and disable its ingress service, delete
only the `inet ega_ingress` table and remove the service and its policy file. Remove its
`50-ega-ingress.conf` drop-ins before retiring the unit and run `systemctl daemon-reload`.
