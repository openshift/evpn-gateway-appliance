# evpn_aws_infra/sandbox

Controller-only AWS lifecycle scenarios for `evpn_aws_infra`'s public
playbooks, run against **live AWS** with the tester's own credentials. Three
sibling scenarios, one per case, each a full Molecule scenario with its own
per-run state, so a lane run selects exactly the cases it needs through
`EGA_SCENARIOS`:

| Scenario | Case |
| -------- | ---- |
| [`wireguard`](wireguard/) | WireGuard provisioning, API readback, the generated inventory, teardown twice, and the engine-mode subcycle |
| [`vpn`](vpn/) | AWS VPN provisioning, VPN readback with the pinned tunnel profile, reprovision refusal, the `vpn_handoff` and `vpn_status` entry points, teardown, and the engine-mode subcycle |
| [`fault`](fault/) | A failed create (an unlaunchable AMI), teardown of the partial state with a minimal inventory, and the same-CIDR reprovision |

The shared helpers in this directory (`assert-empty.yml`,
`serving-route-table.yml`, the inventories, and the `vpn-handoff`/`vpn-status`
child playbooks) exist once for all three. A predecessor scenario ran these
cases against a local AWS Emulator on the `amazon.aws` candidate's branch
(PR #100); this branch provisions through CloudFormation, which the emulator
does not implement, so the scenarios run against live AWS only.

## Opt-in rule

Every scenario provisions real, billed AWS resources and must never run
implicitly: through the molecule lane they run only when explicitly named
in `EGA_SCENARIOS` — a no-selector run excludes them — and any run that
reaches create without the explicit `EGA_AWS_IMPORT` opt-in fails loudly
instead of silently spending money. Through the molecule lane the same
flag carries every `AWS_*` variable into the container; unset, nothing
AWS-related travels. `create` also proves the AWS identity before anything
can write, and the run records the account.

Region comes from `AWS_REGION`/`AWS_DEFAULT_REGION`; an `AWS_ENDPOINT_URL`
override is rejected (the run must reach the real AWS endpoint). Everything
else the scenarios own: each run creates its own key pair (deleted in
cleanup), derives unique project names (`ega-mol-wg-<run>`,
`ega-mol-vpn-<run>`), and lets the role default the AMI (the latest CentOS
Stream 10). The admin CIDR is the role's open disposable-lab mode
(`0.0.0.0/0`) so the SSH readiness waits really probe the routers, whose
instances live about an hour.

## Running through the molecule lane

With the AWS context exported (`EGA_AWS_IMPORT` carries every `AWS_*`
variable into the lane; unset, nothing AWS-related travels):

```bash
export AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... AWS_SESSION_TOKEN=... AWS_REGION=eu-west-3
EGA_AWS_IMPORT=1 \
EGA_SCENARIOS=evpn_aws_infra/sandbox/vpn,evpn_aws_infra/sandbox/fault \
FRR_IMAGE=<frr> NODE_EXPORTER_IMAGE=<ne> test/e2e/run_molecule.sh
```

A session token must outlive the run — budget roughly 20–30 minutes per
scenario, and renew the token immediately before. `TMPDIR=/var/tmp` keeps the
transport's image staging off tmpfs for the rootless runtime.

## Running directly with Molecule

From a checkout with ansible-core, Molecule, the `amazon.aws` collection and
the AWS CLI v2 installed, and credentials in the ambient environment:

```bash
cd ansible
EGA_AWS_IMPORT=1 EGA_WORK_DIR=/tmp/ega-sandbox \
AWS_REGION=eu-west-3 molecule test -s evpn_aws_infra/sandbox/wireguard
```

## Run model

- `create`: no platform — verifies the identity, derives the per-run names,
  and records them in `<EGA_WORK_DIR>/aws-sandbox/<scenario>/state.json`,
  plus an archived copy per run under
  `<EGA_WORK_DIR>/aws-sandbox/<scenario>/<run>/`.
- `prepare`: creates the per-run key pair.
- `converge`: the case, run against a scratch copy of the collection so the
  generated inventory and role facts never touch the checkout.
- `verify`: the project must be empty.
- `cleanup`: tears the project down through the real teardown playbook, runs
  the stack-deletion belt, deletes the key pair, and re-asserts emptiness —
  also on the failure path (molecule runs cleanup+destroy after a failed
  converge). Instances and VPN connections bill for the hours they exist;
  nothing the scenarios create outlives a completed run.
- `destroy`: keeps the run record — it names the account, region and project
  names a hard kill may have left provisioned, so manual cleanup stays
  possible.

## Case notes

- The main cycles keep the stack as the lifecycle owner
  (`evpn_aws_infra_stack_retain=true`), so the teardowns delete it with
  everything it owns; the engine-mode subcycles leave the flag unset,
  proving the role's default: resources retained, stack deleted, and the
  tag-scoped sweep tears the remains down. The VPN subcycle also
  reprovisions the same tunnel inside CIDRs — the same-CIDR create/delete
  cycle a full teardown allows.
- Route-table assertions resolve through the subnet (the table explicitly
  associated with it, or the VPC's main table), and the TGW route-table
  assertions accept an explicit table or the default-association one, so
  they hold regardless of how the role places routes.
- The fault case's failed run must not publish an inventory; its teardown
  proves the role needs only the project name and Region; its reprovision
  proves the create/delete cycle is repeatable.
- Without a configured VPN peer the tunnels stay DOWN, so the vpn case
  exercises the `vpn_status` failure path (bounded retries); the
  status-UP/traffic path is not representable in this sandbox.
