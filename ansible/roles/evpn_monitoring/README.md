# evpn_monitoring

Turns the appliance image's exporters on or off: `evpn_monitoring_frr_exporter` and
`evpn_monitoring_node_exporter`, unset or true, unmask and start `frr-metrics.service` and
`node-exporter.service`; false stops and masks them. With FRR metrics on, the role waits until
`https://<listen address>:7573/metrics` (self-signed; `127.0.0.1` by default) answers without a failed BGP
collector, and for node-exporter that `http://<listen address>:9100/metrics` answers. Hosts without the units,
such as `provision-aws.yml`'s CentOS routers, are skipped.

## Scraping from another host

By default both exporters bind `127.0.0.1`. To let the monitoring stack scrape them, set
`evpn_monitoring_listen_address` to an address of the appliance and `evpn_monitoring_allowed_sources` to the
addresses or CIDRs of the scrapers:

```yaml
evpn_monitoring_listen_address: 192.0.2.10
evpn_monitoring_allowed_sources: [198.51.100.7/32]
```

The address belongs to one host, so set it in that host's `host_vars`, or use `0.0.0.0` for a group. Prefer a management
address over `0.0.0.0`, and keep allowed sources out of VLAN subnets the appliance bridges, since the rules
match the source address alone and the hosting network must prevent spoofing.

The role then loads `/etc/ega/metrics-firewall.nft` through `ega-metrics-firewall.service`, which rejects
TCP 7573 and 9100 from every other source (loopback is always allowed), and points both exporters at the
address with a systemd drop-in that requires that firewall: if it fails to load, the exporters do not start.
`0.0.0.0` binds every address, IPv6 included (the exporters listen dual stack), but the firewall only
allows IPv4 sources, so IPv6 to those ports is rejected. A `evpn_monitoring_listen_address` other than `127.0.0.1` without
`evpn_monitoring_allowed_sources` fails the role. Removing both settings restores loopback and removes the firewall. The appliance's hosting network must
also let the scrapers reach those ports (an AWS security group, for example); the role configures none.

See [`meta/argument_specs.yml`](meta/argument_specs.yml) for the input schema.

## Known limitations (tracked, not fixed by this role)

- The exporters have no authentication, so any local process can read them, and
  with an `evpn_monitoring_listen_address` so can any allowed source. frr-metrics runs `--disable-metrics-auth` because its
  own authentication needs a Kubernetes API (TokenReview); node-exporter serves plain HTTP. node-exporter's
  traffic is unencrypted, and frr-metrics' certificate is self-signed, so scrapers skip verification and
  cannot tell it from an impostor. For GA, which a follow-up ticket still has to track, authenticate and encrypt them (a TLS and basic-auth config for node-exporter, or a
  proxy in front, and a way to authenticate frr-metrics off-cluster) and drop the dependence on the firewall.
- The firewall is IPv4 only (allowed sources cannot be IPv6), covers ports 7573 and 9100 on the host, and
  sits in its own nftables table (`ega_metrics`); it does not replace the host firewall CORENET-7511 still
  owes. The image does not enable `nftables.service` or firewalld, and nothing here handles a host firewall
  an operator adds. With `nftables.service`: a stop or restart takes the firewall unit down through its
  `PartOf=` (the exporters stop with it, and come back only when the role runs again or the host reboots), a
  reload restores the table through `ReloadPropagatedFrom=` but leaves the exporters unfiltered for a moment, and
  starting it while inactive, `nft flush ruleset` or loading its config by hand removes the table until
  `ega-metrics-firewall.service` restarts. firewalld chains can still drop what this table accepts, so the
  ports must be opened there too.
