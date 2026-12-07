# evpn_aws_infra

Provisions the AWS side of the EVPN fabric: infra and workload VPCs, a
Transit Gateway connecting them, EC2 router instances in each, their
security groups, and (via `tasks/teardown.yml`) tears it all down again.

See [`meta/argument_specs.yml`](meta/argument_specs.yml) for the full input
schema.

## Required: `evpn_aws_infra_admin_cidr`

No safe default exists for admin-plane ingress (source-audit.md §1). Set:

```yaml
evpn_aws_infra_admin_cidr: 203.0.113.4/32
```

Set `evpn_aws_infra_allow_open_admin_cidr: true` only for a disposable lab —
never in CI.

## Inputs and returned facts

Role-owned inputs and the returned `evpn_aws_infra_{infra,workload}_{public,private}_ip` facts
carry the `evpn_aws_infra_` prefix; shared settings such as `tunnel` do not.

## Verify VPC and subnet reruns

In the collection execution environment, run
`ansible-playbook playbooks/provision-aws.yml --tags aws_network`
from the collection root using an isolated AWS project name. Run it again with
the same inputs. The second run must succeed with zero changes and report the same
four IDs. Verify that the project tags identify exactly two VPCs and two subnets
in the selected region. Clean up the isolated project with `playbooks/teardown-aws.yml`
with the same project name and region. Repeat the query to confirm both counts
are zero.

The preflight checks both VPCs and their existing subnets before any network
changes. It rejects duplicate names, conflicting CIDRs or subnet availability
zones, and resources without the expected project tag. Run one provisioning
process per project at a time. This check covers VPCs and subnets only.

## Known limitations (tracked, not fixed by this role)

- The full provisioning play still uses the AWS CLI for resources outside
  the VPC and subnet tasks. Use the `aws_network` tag for the isolated rerun
  check.
- Future transports (ipsec/direct-connect) would need `community.aws`-only
  modules (`ec2_customer_gateway`, Direct Connect), which would reintroduce a
  certified-content blocker; today the collection depends only on `amazon.aws`
  (source-audit.md).
