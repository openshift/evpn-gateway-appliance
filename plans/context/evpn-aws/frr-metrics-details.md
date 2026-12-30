# FRR metrics details (CORENET-7504)

Evidence behind the [plan](frr-metrics-plan.md)'s claims, with pointers to the PRs that implement
it. The [2026-11-10 version of this file](https://github.com/openshift/evpn-gateway-appliance/blob/a7739d046379655fa628808ccb72d971cc0cc4c3/plans/context/evpn-aws/frr-metrics-details.md) keeps the full source
evidence that the sections below link to.

## Source baseline and repository boundaries

Merged EGA #6 (2026-10-23) embeds FRR and node-exporter but not
`frr-metrics.service` ([revisions checked](https://github.com/openshift/evpn-gateway-appliance/blob/a7739d046379655fa628808ccb72d971cc0cc4c3/plans/context/evpn-aws/frr-metrics-details.md#source-baseline-and-repository-boundaries)).

The prototype's relay check on EVPN `pfxRcd` maps to #528's per-family accepted-prefix gauge:
FRR uses the same count for summary `pfxRcd` and neighbor `acceptedPrefixCounter`
([FRR source](https://github.com/openshift/evpn-gateway-appliance/blob/a7739d046379655fa628808ccb72d971cc0cc4c3/plans/context/evpn-aws/frr-metrics-details.md#what-the-prototypes-checks-become)).

## Runtime shape of `frr-metrics`

`frr-metrics.service` ([#53](https://github.com/openshift/evpn-gateway-appliance/pull/53)) runs the
embedded FRR image's own `/frr-metrics` as a second container with `--disable-metrics-auth`,
serving HTTPS on `127.0.0.1:7573` with a self-signed certificate it generates at start. The flag
needs an FRR build carrying openshift/frr#149; the 4.22 exporter rejects it
([4.22 exporter](https://github.com/openshift/evpn-gateway-appliance/blob/a7739d046379655fa628808ccb72d971cc0cc4c3/plans/context/evpn-aws/frr-metrics-details.md#interim-exporter-from-the-embedded-422-image)).
It shares `/var/run/frr` with the FRR container and runs as `frr` with no capabilities, confined
as `container_t`. It joins FRR's IPC namespace (`--ipc=container:frr`), so podman gives it FRR's
SELinux label, whose random MCS level FRR's `:Z` mounts carry, and it can reach FRR's
configuration and vtysh sockets; other confined containers get their own levels and cannot.
It reads FRR through the vtysh sockets, so it can change daemon configuration; CORENET-7704
reviews its privileges, and CORENET-7751 covers the endpoint binding and access path.

## Proposed units, ownership and e2e checks

[#53](https://github.com/openshift/evpn-gateway-appliance/pull/53) installs `frr-metrics.service`; its e2e
covers the switch, an FRR crash and the restart with FRR. Reboot and SELinux-enforcing RHEL 10 are
not yet tested.

## Scrape-path evidence

Cluster frr-k8s ServiceMonitors do not discover appliances, so any scrape path needs an explicit
target ([earlier analysis](https://github.com/openshift/evpn-gateway-appliance/blob/a7739d046379655fa628808ccb72d971cc0cc4c3/plans/context/evpn-aws/frr-metrics-details.md#scraping-expectations-dashboards-and-rules);
[options checked](https://github.com/openshift/evpn-gateway-appliance/blob/a7739d046379655fa628808ccb72d971cc0cc4c3/plans/context/evpn-aws/frr-metrics-details.md#scrape-path-evidence)).
