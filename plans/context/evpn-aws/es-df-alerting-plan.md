# Ethernet-segment DF state export and alerting

Draft plan for [CORENET-7763](https://redhat.atlassian.net/browse/CORENET-7763), moved out of
[CORENET-7504](https://redhat.atlassian.net/browse/CORENET-7504) chunk E
([metrics plan](frr-metrics-plan.md#e-ethernet-segment-and-df-m)) as proposed in
[EGA #45 review](https://github.com/openshift/evpn-gateway-appliance/pull/45#discussion_r4694286753).
Needs [CORENET-7502](https://redhat.atlassian.net/browse/CORENET-7502)'s Ethernet-segment
configuration; frr-k8s generates no Ethernet segments, so the producer is EGA's own
([upstream maintainer](https://github.com/metallb/frr-k8s/pull/519#issuecomment_6612226284)),
and no openshift/frr sync is needed.

## Acceptance criteria trace

| CORENET-7763 criterion | Delivered by |
| --- | --- |
| Opt-in node-exporter textfile producer reporting every local segment's DF role and DF eligibility (oper up, ready for BGP, not in bypass), with per-node freshness | `ega-es-df.sh`, a 30 s systemd timer on the probe pattern from the closed #48, deployed by `evpn_monitoring` under a new `monitoring.es_df_exporter` switch (default off) |
| Alert when a segment with a fresh, eligible member does not have exactly one DF among those members for longer than a documented handover allowance; promtool tests cover it | `EGAEvpnEsDfNotUnique` in `monitoring/rules/frr-alerts.yaml`, adapted from the draft on [`corenet-7504-evpn-df`](https://github.com/dfarrell07/evpn-gateway-appliance/tree/9d88b8f9aee70317f325c630d77965877420fcf6), plus `monitoring/tests/frr-alerts_test.yaml` cases |
| Dashboard panels and a runbook entry for the DF state and the alert | Panels in `monitoring/dashboards/appliance.json`; `monitoring/runbooks.md#egaevpnesdfnotunique` |
| The multihoming e2e scenario proves the series and the alert | The `multihoming` scenario (from #49) enables the producer and asserts the textfile series across its existing DF transitions; the alert is proven with promtool against the captured series |

## Design

### Producer

A role-deployed script and systemd timer per appliance, following #48's probe shape (closed
unmerged; its textfile enablement is absorbed here): every 30 s, read
`podman exec frr vtysh -c "show evpn es detail json"` and write
`/var/lib/node_exporter/textfile/ega_es_df.prom`:

```prometheus
ega_evpn_es_df{esi="03:02:65:67:61:00:01:00:00:01"} 1      # this VTEP is the DF
ega_evpn_es_eligible{esi="…"} 1                            # operUp and readyForBgp and not esBypass
ega_evpn_es_probe_success 1                               # this run's vtysh read and parse succeeded
```

Only local segments are reported (the `local` flag); the `esi` label is the full Type-3 ESI
string. `node-exporter.service` gains
`StateDirectory=node_exporter/textfile`, the bind mount and `--collector.textfile.directory`
in the image and the non-bootc container, as in #48's `37a3d68`.

The eligibility is computed by the producer rather than read from zebra's role, because zebra
reports a down segment as non-DF and a bypassed or not-ready one as DF
([draft evidence](https://github.com/dfarrell07/evpn-gateway-appliance/tree/9d88b8f9aee70317f325c630d77965877420fcf6)):
`eligible = operUp ∧ readyForBgp ∧ ¬esBypass`. The flag names are verified against the
pinned FRR in the multihoming lab during implementation (`show evpn es detail json` flags:
`local`, `df`, `nonDF`, `operUp`, `readyForBgp`, `esBypass`).

A failed or empty read writes `ega_evpn_es_probe_success 0` and leaves the previous series
stale (staleness, not false zero), mirroring #48's probe: the alert below treats a stale member
as absent rather than as a non-DF vote.

### Alert

Adapted from the draft rule to the EGA series: count DFs only among fresh, eligible members,
and fire when that count is not exactly one while at least one fresh, eligible member exists —
the handover allowance is the `for` (draft value: 5 m, documented in the runbook):

```promql
(
  sum by (esi) (ega_evpn_es_df * on (instance) ega_evpn_es_probe_success * on (esi, instance) ega_evpn_es_eligible) != 1
)
and on (esi) (
  sum by (esi) (ega_evpn_es_eligible * on (instance) ega_evpn_es_probe_success) > 0
)
```

No single node sees the others' election, so the series are aggregated per ESI across VTEPs.
ESIs must be unique across everything the Prometheus scrapes, as in the draft rule. Promtool
cases cover: two DFs, zero DFs with an eligible member, stale member (silences a zero count),
bypassed or not-ready DF (not counted), the handover window (no fire before the `for`), and
all-members-down (no fire: no eligible member).

### e2e proof

After #49 lands, the `multihoming` scenario already moves DF between the appliances
(access-link failure, appliance outage, FRR restart). The scenario enables
`monitoring.es_df_exporter`, asserts steady state (one DF, two eligible members, fresh), and
captures the textfile output across a transition; the captured series feed the promtool rule
test that proves the alert. The relay-outage cycles also prove the per-node freshness
semantics (a cut relay's series go stale without a false zero-DF alert while the surviving
member holds the DF).

## Dependencies and sequencing

1. **#49** (relay HA) — provides the kind-based multihoming scenario the proof extends, and
   the two-relay lab. Merge first; this story rebases onto it.
2. **#48's pattern, absorbed** — #48 (overlay probe) is closed unmerged; its textfile
   collector enablement and timer/probe deployment shape are brought into this story rather
   than depended on. The path-probe alert itself stays out of scope.
3. **#83** (two-edge, optional follow-up) — a second ES exercises multi-segment series; the
   alert handles it by construction (per-ESI aggregation), and a follow-up adds the two-edge
   assertion once #83 lands.
4. **#85/#79** (inventory schema) — rebases only; no design coupling.
5. **CORENET-7522** packages and publishes the monitoring artifacts; **CORENET-7704** owns the
   scrape path. Neither blocks this story.

## Open decisions

- The DF handover allowance value (draft: 5 m from the `corenet-7504-evpn-df` rule). The
  runbook documents whichever is chosen; the Jira AC requires it documented, not a specific
  value.
- Series prefix and label names (`ega_evpn_es_*`, `esi`, node identity via scrape labels) —
  confirm against the dashboard conventions in #44's `monitoring/` during review.

## Validation

- `make check OFFLINE=1` passed, including the promtool rule tests for
  `EGAEvpnEsDfNotUnique`: healthy, two DFs, zero DFs, bypassed-DF and stale-member, and
  no-eligible-member cases.
- The producer's parser was checked against the ES-JSON shapes observed in the lab
  (healthy pair, bypassed DF, not-ready member, remote-only segment), and the script ran
  end to end against a faked `podman exec` with the exact expected textfile output.
- On the rootful VM, the full `multihoming` scenario passed at `7703a0d` with the producer
  deployed: the deploy runs it through `evpn_monitoring`, the scenario asserts exactly one
  eligible DF per segment with fresh producers on both appliances after the failure
  scenarios and relay outage cycles, and the teardown is clean. The run used a delta node
  image carrying the textfile-enabled node-exporter unit; Prow's images job builds the
  Containerfile change. Enabling node-exporter in the lab also exposed a latent unit bug —
  `--no-collector.accelerator` is unsupported by the embedded payload and crash-looped
  node-exporter in every appliance image; this story removes it.
