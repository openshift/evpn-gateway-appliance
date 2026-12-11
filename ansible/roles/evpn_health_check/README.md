# evpn_health_check

Read-only validation suite for the EVPN fabric: BGP session state, EVPN
prefix counts, VXLAN interface presence/absence, and end-to-end ping checks.
Tasks are conditional on inventory group membership, so it's safe to apply
to `hosts: all` (see `playbooks/health-check.yml`).

See [`meta/argument_specs.yml`](meta/argument_specs.yml) for the full input
schema (`stretches`, `tunnel`).

No infrastructure changes are made by this role.

## Workload peers

Infra relay checks iterate the `cloud_workload` inventory group: BGP
Established and EVPN prefixes are required for every peer. On-prem, the
remote VTEPs must be present per VNI. Workload-side checks (against the
standalone VTEP) live in the test collection
(`network.evpn_gateway_test.healthcheck`, on a populated cloud_workload group), since
the production workload side is OCP-native and not SSH-reachable.
Without any `cloud_workload` hosts, the role discovers peers from the cluster, so the controller
needs access to a cluster with running frr-k8s pods.

For `tunnel.type: ipsec`, the appliance requires both Libreswan Child SAs and both AWS BGP peers, and
the relay requires EVPN prefixes from every appliance. `evpn_health_check_vpn_telemetry` (default true for `ipsec`) also runs the
AWS role's [`vpn_status`](../evpn_aws_infra/README.md#read-only-vpn-status-tasks_from-vpn_status) on the controller.

For `tunnel.type: direct-connect`, the appliance pings each workload VTEP from
`tunnel.onprem_ip` unfragmented at 1550 bytes, and the relay pings each appliance's
`tunnel.onprem_ip` the same way from its `private_ip`, so both directions must carry 1550 bytes.
`evpn_health_check_dx_telemetry` (default true for `direct-connect`) also runs the AWS role's
[`dx_status`](../evpn_aws_infra/README.md#read-only-direct-connect-checks-tasks_from-dx_status)
entry point on the controller.

On the appliance, the health checks also report loss and average RTT over 20
pings from `tunnel.onprem_ip` to each `cloud_workload` peer, and keep them in the run's
statistics (`set_stats`, AAP job artifacts); total loss to any peer, or no peer to measure, fails.

## Transport preflight (`tasks_from: preflight`)

`provision-aws.yml` and `deploy.yml` run these read-only checks before any
change:

- WireGuard and IPsec require `evpn_health_check_accept_internet_mode_limits:
  true`; the failure lists their limits.
- The workload IP MTU must fit the transport's budget: `evpn_health_check_workload_mtu`, or when it is
  unset (0), the largest of the stretches' CUDN `mtu` (else the cluster's `clusterNetworkMTU`), read on the
  controller
  (Direct Connect: 1500, the `safe` mode contract).
- For `direct-connect`: one appliance or a multihoming pair with distinct VTEPs
  inside the shared `tunnel.network_cidr` and per-appliance `tunnel.next_hop`.
  A pair requires `evpn_health_check_dx_telemetry: false` for emulation: AWS status
  currently checks only one VTEP's TGW route. Active-active on real DX remains
  unqualified. Require `tunnel.mtu_mode: safe`, `tunnel.onprem_ip` inside
  `tunnel.network_cidr`, which must lie outside the VPC CIDRs, and
  `tunnel.next_hop` outside it and the VPC CIDRs, as are the stretch subnets;
  `evpn_aws_infra_infra_vpc_cidr` and `evpn_aws_infra_workload_vpc_cidr`, when
  set, equal to `infra_vpc_cidr` and
  `workload_vpc_cidr`; on the appliance, `tunnel.next_hop` reached
  without a gateway on a directly connected uplink (not the trunk) of at least
  1550 bytes, and no routes within the VPC CIDRs except FRR's.
