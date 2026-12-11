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

For WireGuard and IPsec, the appliance health checks also report loss and average RTT over 20
pings from `tunnel.onprem_ip` to each `cloud_workload` peer, and keep them in the run's
statistics (`set_stats`, AAP job artifacts); total loss to any peer, or no peer to measure, fails.

## Transport preflight (`tasks_from: preflight`)

`provision-aws.yml` and `deploy.yml` run these read-only checks before any
change:

- WireGuard and IPsec require `evpn_health_check_accept_internet_mode_limits:
  true`; the failure lists their limits.
- The workload IP MTU must fit the transport's budget: `evpn_health_check_workload_mtu`, or when it is
  unset (0), the largest of the stretches' CUDN `mtu` (else the cluster's `clusterNetworkMTU`), read on the
  controller.

Direct Connect remains accepted for the multihoming lab. The read-only preflight does not check Direct
Connect yet. Common post-deploy health checks still run.
