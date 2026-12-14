# network.evpn_gateway_test

Test-only companion collection for the EVPN Gateway Appliance e2e lane
([`test/e2e/`](../e2e/README.md)). **Not published** — it is built and installed into
the e2e execution environment next to `network.evpn_gateway` so the lane can stand
up a simulated on-prem side and AWS VPN endpoint and verify the fabric.

It exists so the production collection's contract stays clean: the appliance role
takes a real `evpn_trunk_interface`, and everything that only makes sense in the
emulated fabric (fabricating a trunk and fake on-prem hosts, pinging from them)
lives here instead.

## Simulation workload

Production `deploy.yml` discovers OCP frr-k8s pods into `cloud_workload`
when the group is empty. This collection carries the simulation path: the
emulated scenario lists a standalone VTEP in `cloud_workload`, runs
`network.evpn_gateway_test.deploy_workload`, then `network.evpn_gateway.deploy`
(the non-empty group keeps discovery out of the way).

## Roles

| Role | Purpose |
| --- | --- |
| `evpn_onprem_appliance_sim` | Simulate the on-prem customer side the appliance attaches to: a VLAN trunk bridge, per-stretch VLAN sub-interfaces, and a network namespace per stretch acting as an on-prem host. `tasks/health_check.yml` asserts those hosts can reach the cloud gateway and, for IPsec, that the appliance drops the non-VPC test prefix and advertises only `evpn_bgp_ip/32` (AC3); `tasks/teardown_check.yml` checks what the appliance's teardown leaves. |
| `evpn_cloud_workload` | Standalone workload VTEP for the emulated scenario. |
| `evpn_aws_vpn_sim` | IPsec scenario only: two Libreswan responder connections per appliance VPN on the TGW plus FRR ASN 64512 advertising the VPC CIDRs plus the non-VPC test prefix 192.0.2.0/24 and installing the learned on-prem route. Uses the node image's FRR service. |
| `evpn_kind_workload` | Kind-scenario workload fixtures: `tasks/cudn.yml` applies the primary CUDN and route advertisements as post-deploy test fixtures; `tasks/create_pod.yml` applies the agnhost pod on the primary CUDN and extracts its stretched address and MAC; `tasks/delete_pod.yml` removes it and waits for the deletion. The `multi_vni*` tasks carry the multi-VLAN scenario's k8s fixtures: `multi_vni.yml` applies the three primary L2 EVPN CUDNs with their route advertisements and DaemonSets; `multi_vni_day2_apply.yml` / `multi_vni_day2_delete.yml` add and remove the day-2 VLAN 400 CUDN (DaemonSet and pods first: the CUDN's protection finalizer blocks on them). |
| `evpn_tests` | Kind-scenario assertions: `tasks/evpn_onprem_l2_reachability.yml` checks the appliance learned the pod's type-2 route and reaches its stretched address. The `multi_vni_*` tasks assert the multi-VLAN contracts per VNI: route-target policy, every kind node as a remote VTEP, one Ready workload pod per kind node, per-VNI MAC-table isolation, same-VLAN reachability from every simulated host (with a hostname identity check), and (on day-2 deletion) withdrawal proven only from successful, parseable, shape-checked queries: the workload routers drop the VNI from a successful listing, the appliance drops the pods' MAC-table entries and their type-2 routes from the BGP EVPN RIB. Every `until` poll pairs `failed_when: false` with an explicit backstop assert (`failed_when: false` also suppresses the retry-exhaustion failure). The frr container has no shell; the workload-side queries use kubernetes.core.k8s_exec, which passes the command through shlex.split. JSON parsing lives in `plugins/filter/multi_vni.py` and `plugins/test/multi_vni.py` (FRR 10.5.3 vtysh JSON shapes verified live). |

## Playbooks

| Playbook | When | What |
| --- | --- | --- |
| `network.evpn_gateway_test.simulate` | before `network.evpn_gateway.deploy` | build the simulated on-prem environment; for IPsec, add the TGW in memory and configure the AWS VPN endpoint there |
| `network.evpn_gateway_test.deploy_workload` | before `network.evpn_gateway.deploy` | deploy the standalone workload VTEP |
| `network.evpn_gateway_test.health_check` | after the deploy | simulated-host data-plane checks; with a standalone VTEP in cloud_workload, also its workload-side checks |
| `network.evpn_gateway_test.monitoring` | after `health_check` | check that turning frr-metrics off masks it, that it recovers after an FRR crash with FRR's SELinux label, loopback binding, an Established BGP session, received prefixes and that every served `frrk8s_` family is in `monitoring/frrk8s-metrics.txt` |
| `network.evpn_gateway_test.evpn_cudn_fixture` | after the deploy (kind scenario) | apply the primary CUDN and route advertisements as test fixtures (the inputs for the checks the kind scenario's deploy leaves to the role defaults) |
| `network.evpn_gateway.health_check` | after the fixtures (kind scenario); after the deploy (emulated, multihoming and ipsec scenarios) | standalone validation; the scenario inventories set `evpn_health_check_workload: true`, so it also asserts the workload BGP sessions, EVPN prefixes and per-VNI remote VTEPs |
| `network.evpn_gateway_test.evpn_l2_reachability` | after the strict health check (kind scenario) | apply a pod on the primary CUDN and assert the appliance learned its type-2 route and reaches its stretched address (ICMP + HTTP) |
| `network.evpn_gateway_test.evpn_multi_vni_fixtures` | after the deploy (multi-vni scenario) | apply the three primary L2 EVPN CUDNs, their route advertisements and one workload DaemonSet per CUDN — the deploy must succeed without them, and the strict health check that follows asserts the state they produce |
| `network.evpn_gateway_test.evpn_multi_vni_prove` | after the deploy (multi-vni scenario) | per-VNI route-target policy, every kind node as a remote VTEP, same-VLAN reachability (ICMP + HTTP from each simulated host to every pod of its UDN), per-VNI MAC-table isolation |
| `network.evpn_gateway_test.evpn_multi_vni_day2` | last (multi-vni scenario) | add VLAN 400 as a NEW EVPN CUDN after re-running the shipped deploy with the four-stretch list (the documented day-2 workflow; the deploy must succeed before the day-2 CUDN exists), prove reachability + isolation over the four stretches, delete the day-2 CUDN, prove the type-2 withdrawal, recreate it and prove reachability returns |
| `network.evpn_gateway_test.teardown` | on cleanup (non-clab runs) | remove the simulated on-prem environment and the standalone VTEP |
| `network.evpn_gateway_test.multihoming` | after `network.evpn_gateway.deploy` | verify LACP, BFD, EVPN routes and failover across appliance, access-link, and relay outages with a kind workload |
