# evpn_cloud_infra

Configures the cloud-side EVPN relay: terminates WireGuard from the
on-prem appliance (with `ipsec`, the AWS VPN ends at the TGW instead) and
configures FRR as a route relay (not a VTEP) between the on-prem appliance
and the workload-side VTEPs, preserving VTEP IPs end-to-end via
`attribute-unchanged next-hop`.

For `tunnel.type: ipsec`, AWS terminates the VPN: the relay peers only in `l2vpn evpn` with each
`onprem_appliances` host's `tunnel.onprem_ip`, and VXLAN goes directly between VTEPs through the TGW.

This role also owns `tasks/wireguard_keys.yml`, shared with
`evpn_onprem_appliance` via `include_role` (not a hardcoded path — see that
role's comment for why).

See [`meta/argument_specs.yml`](meta/argument_specs.yml) for the full input
schema (`tunnel`, `bgp`, `stretches`).

## Workload-side peering

The relay peers with every host in the `cloud_workload` inventory group,
reading `private_ip` from each host's vars and `workload_asn` from the role
input. Record the peers manually in the inventory, or leave the group empty
and let the role discover them: `frr_kubernetes_namespace` and
`frr_kubernetes_label` must then be set, and the role reads running frr-k8s
pods on the Ansible controller into `cloud_workload`.

With two relays, each relay peers with its workload peers over multihop BFD,
sourcing the sessions from `private_ip` via the routed underlay. Configure BFD
on each workload peer too, and allow UDP port 4784 between the relay and
workload peers.

## Health checks

Use `tasks_from: health_check` to check an already configured relay without
running deployment tasks. It checks the FRR container, BGP sessions and
received EVPN prefixes from the appliance and — when
`evpn_health_check_workload` is true (default false) — every workload peer,
absence of VXLAN interfaces, and WireGuard handshake presence when selected.

Health checks share the complete `main` argument spec: supply the normal relay
deployment inputs, including `private_ip`, `tunnel`, `bgp`, and `stretches`,
even where the checks consume only a subset. Workload peer `private_ip` values
come from `cloud_workload`; if that group is empty, the same controller-side
frr-k8s discovery described above runs. See the `health_check` entry in
[`meta/argument_specs.yml`](meta/argument_specs.yml).

The public `network.evpn_gateway.health_check` playbook runs these checks
against `cloud_infra` and the appliance checks against `onprem_appliances`.

## Requirements

- Set `private_ip` to the relay's private IPv4 address without a prefix.
- `tunnel.onprem_ip` must be an IPv4 address without a prefix. The three BGP ASNs must be
  distinct and in 1-4294967295.
- `bgp.max_prefix` must be in 1-4294967295 (default `1000`).
- For WireGuard, set a distinct IPv4 `tunnel.cloud_ip` without a prefix inside `tunnel.network_cidr`
  (default `10.44.44.0/24`) and `tunnel.port` in 1-65535. Supply each stretch's IPv4 network CIDR
  in `stretches[].subnet`, matching the on-prem/workload stretch list. Per-stretch VLANs, names
  and gateways are not required by this role.

- The relay reads the BGP peer address and ASN from each host in
  `onprem_appliances` and enables BFD for multihoming. A standalone relay
  without that group can peer with one appliance using the relay's configured
  `tunnel.onprem_ip` and `bgp.onprem_asn`. A multihomed pair requires appliance
  inventory even when only the relay is deployed.
  WireGuard uses the relay's configured `tunnel.onprem_ip` for its client peer.

## Known limitations (tracked, not fixed by this role)

- The relay re-advertises every EVPN route from each peer with no
  route-map/prefix-list/route-target filtering beyond a defensive
  `maximum-prefix`; see `templates/frr-infra-relay.conf.j2`.
- WireGuard key generation/loading (`tasks/wireguard_keys.yml`) only runs
  for `tunnel.type: wireguard`; every task touching key material sets
  `no_log: true`. The controller cache is `keys.yml` in `wg_key_cache_dir`, by default
  `.wg-keys` beside the first inventory source (the directory itself when that is a directory; beside
  the playbooks' directory when the source is a host list), so a deployment keeps its own key pair outside the installed collection. Set `wg_key_cache_dir` for every host to use another absolute
  directory; the role owns it, keeps it at mode 0700 and writes a `.gitignore` of `*` into it. In an execution environment it must be
  persistent storage. Inventory files in one directory share its cache: set `wg_key_cache_dir` per deployment
  then. An inventory given as a host list uses the old location, `.wg-keys` beside the
  playbooks directory (`ansible/.wg-keys` in a source checkout); for a
  file-backed inventory a cache left there is not read, so copy it to the new directory to keep it. Without the cache, as in an
  execution environment, it reuses the private keys in `/etc/wireguard/wg0.conf`
  on the `cloud_infra` hosts and each appliance's `infra_relay_host` (server) and
  the `onprem_appliances` hosts (client), and generates only a missing one. Every
  one of those hosts must then be reachable, and a deployed relay needs its
  appliance in the inventory. Hosts of one type that hold different keys stop the play, which names them.
  A key generated in a run limited with `--limit` reaches hosts outside the limit only when they are deployed.
  Only `onprem_appliances` hosts whose `tunnel.type` is `wireguard` count. To rotate the keys,
  remove the cached `keys.yml` and `/etc/wireguard/wg0.conf` on those hosts, then rerun.
