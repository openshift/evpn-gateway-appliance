# evpn_aws_infra

Provisions the AWS side of the EVPN fabric: infra and workload VPCs, a
Transit Gateway connecting them, and one EC2 instance for the cloud appliance
with its security group. `tasks/teardown.yml` removes the provisioned resources.

Provisioning creates ONE CloudFormation stack per project — named after the
project — from
[`templates/stack.yml.j2`](templates/stack.yml.j2), rendered from the same
validated inputs. The stack owns every resource: a failed create rolls back,
and `teardown_aws.yml` deletes the stacks (rolled-back ones included) before
the tag-scoped safety-net sweep. Provisioning is create-only: it refuses when
a project stack or VPC already exists, and rerunning it never becomes a stack
update.

See [`meta/argument_specs.yml`](meta/argument_specs.yml) for the full input
schema.

## Operating after provisioning

The default (`evpn_aws_infra_stack_retain` false) leaves no stack to operate:
the stack is only a provisioning engine. After a successful create and every
validation, each resource is marked `DeletionPolicy: Retain` — associations
included, because an unretained subnet association would rebind its subnet
to the empty main table — and the stack is deleted, leaving the tag-swept
resources under the same operator model as previous implementations. The
reprovision refusal is then tag-based (project VPCs, both transports), and
`teardown_aws.yml` sweeps by tag, deleting the explicit route tables before
their VPCs. A failed create still rolls back cleanly, because retention is
applied only after success; teardown deletes any stack a failed or
interrupted run left behind.

`evpn_aws_infra_stack_retain: true` opts into the stack-as-lifecycle-owner
mode: the stack remains after provisioning, reprovisioning refuses while it
exists, drift is visible through `aws cloudformation detect-stack-drift`,
and `teardown_aws.yml` deletes it — rolled-back and failed ones included —
before the tag-scoped sweep runs as the safety net. A stack update would
reconcile the template over reality and can revert out-of-band changes; this
role is create-only and never updates.

Either way, everything the collection runs after provisioning is tag-based
and never touches the stack: the split inventory — the user-maintained
`hosts.yml` plus the generated `aws.generated.yml` beside the first inventory
source — drives the deploy/health playbooks, and `vpn_handoff`/`vpn_status`
read the VPNs by `Project` tag.

## AWS Site-to-Site VPN (`evpn_transport_type: aws_vpn`)

Two appliances form one Ethernet Segment pair with distinct VTEP addresses and customer
gateway ASNs (`evpn_bgp_asn`), a shared LACP edge and shared anycast stretch gateways.
Advertise each appliance's `evpn_bgp_ip/32`;
the workload imports both appliance ASNs. Real AWS multihoming forwarding remains unqualified.
Creates, per on-premises appliance, a customer gateway and a dynamic-routing VPN connection with two
tunnels on the role's Transit Gateway (TGW). AWS terminates IPsec; the cloud
appliance receives no UDP 500/4500 rules. WireGuard ingress and the routes through
the cloud appliance apply only to WireGuard.

| Input (from each `onprem` host's inventory variables) | Default | Contract for `aws_vpn` |
| --- | --- | --- |
| `evpn_aws_vpn_customer_gateway_ip` | Required | On-premises static public IPv4 address; validated before any AWS resource is created. |
| `evpn_bgp_asn` | Required | Customer gateway BGP ASN. Keep it distinct from the TGW ASN and any VPC Route Server ASN reachable through the TGW, or BGP drops the routes as AS-path loops; preflight also rejects AWS's reserved 7224, 9059, 10124 and 17943. |
| `evpn_aws_vpn_bgp_asn` (under `onprem`) | Read from AWS | Shared TGW Amazon-side ASN; the handoff supplies it when omitted. Provisioning retains AWS's default (`64512`). |
| `evpn_aws_vpn_tunnels[].inside_cidr` | Required | Exactly two distinct canonical /30 networks in `169.254.0.0/16`, excluding AWS reserved ranges. Each host supplies its complete list. |

AWS generates both PSKs (32 alphanumeric characters by default). Keys are handled with `no_log`, kept in memory, and never
written to files by the role.
Keep AWS CLI client-side history disabled: `cli_history=enabled` records
request/response bodies, including keys.

Both tunnels pin the IKEv2 AES256-GCM-16/SHA2-256/DH14 profile and the lifetimes, rekey and DPD options in
[`templates/stack.yml.j2`](templates/stack.yml.j2), and provisioning reads them back.

Each host in `onprem` gets its own customer gateway and VPN connection,
tagged `Project: <project>` and `Name: <project>-cgw-<ip>` or `<project>-vpn-<ip>`, where
`<ip>` is its customer gateway IP. The `onprem` group and each host's VPN inputs are required;
preflight requires distinct customer gateway IPs and inside networks across appliances
(AWS requires inside networks unique per TGW). Each customer gateway uses a project-specific device name to prevent AWS deduplicating gateways across
projects with the same IP and ASN ([CLI behavior](https://docs.aws.amazon.com/cli/latest/reference/ec2/create-customer-gateway.html)).
Rerunning provisioning with a project stack or VPN present fails at preflight before anything is created.
Provisioning creates a new stack on every run, so after any failed run, run teardown_aws.yml first. Adding or removing an appliance needs teardown_aws.yml and
a new provisioning run: deploy fails when the project's VPNs don't match the appliances.

For `aws_vpn` the fresh TGW keeps AWS's defaults, which associate and propagate the
service-created VPN attachment to its default route table (the attachment's ID is not
referenceable in a template). For WireGuard the TGW's default association and propagation
are disabled and the role owns an explicit TGW route table with both VPC attachments
associated and propagated and the static on-premises routes created natively.
Both VPC route tables send each appliance's `evpn_bgp_ip/32` through the TGW;
security groups admit those same prefixes. Each on-premises
appliance advertises its own `/32` over BGP; `available` means AWS
provisioning completed, not that IKE/BGP sessions are up.

Each VPN connection and its public IPv4 addresses bill hourly whether or not tunnels come up, so run
`ansible-playbook playbooks/teardown_aws.yml` after a failed or abandoned run.

## Read-only VPN handoff (`tasks_from: vpn_handoff`)

Reads the existing **available** VPNs tagged `Project: <project>` and
`Name: <project>-vpn-<ip>`, and their TGW's Amazon-side ASN. A missing, duplicate
or extra VPN (matched by that Name tag), or a customer gateway whose ASN differs from the inputs, fails
before building the handoff.
This entry point creates no AWS resources; set `evpn_aws_region`,
`evpn_aws_project_name` and each appliance's customer gateway IP and ASN to the
provisioned values, and run it on localhost with `connection: local` and `become: false`. The
`deploy.yml` playbook reads this handoff only when an `aws_vpn` appliance's
`evpn_aws_vpn_tunnels` records lack endpoints or keys, or `evpn_aws_vpn_bgp_asn` is unset.
It verifies the live inside CIDRs and any configured TGW ASN against inventory, supplies the actual TGW ASN,
matches tunnels by `inside_cidr`, and fills `outside_ip` and
`secret_preshared_key` without replacing explicitly supplied fields. Complete Ansible Vault records
skip AWS lookup. The secret `evpn_aws_infra_vpn` fact remains keyed by customer gateway IP;
each entry contains `customer_gateway_ip` and `tunnels`. The handoff is kept in memory with `no_log`,
never written to inventory or another controller file. Never debug or cache it.

## Read-only VPN status (`tasks_from: vpn_status`)

Requires exactly one available VPN named `<project>-vpn-<ip>` per appliance, with 2×N `VgwTelemetry`
endpoints `UP` across N appliances. It retries for up to
five minutes, then fails with the tunnel states. Module results containing tunnel options and customer gateway
configuration are protected with `no_log`; checks print only per-tunnel states.

For the health integration (`evpn_onprem_appliance` checks AWS telemetry by default for `aws_vpn`), see
[`evpn_onprem_appliance` health checks](../evpn_onprem_appliance/README.md#health-checks).

## Permissions

The preflight, handoff, telemetry, the stack lifecycle and teardown run on the
controller with `amazon.aws`, boto3/botocore, AWS credentials and the AWS CLI.
Provisioning creates everything through CloudFormation: `cloudformation:CreateStack`,
`cloudformation:DescribeStacks`, `cloudformation:DescribeStackEvents`, plus — through
the stack's service role — the EC2 create calls for VPCs, subnets, internet gateways,
route tables, the Transit Gateway and its attachments, security groups, instances,
customer gateways and VPN connections, with `ec2:CreateTags` on those resource types.
It also needs `ec2:DescribeImages` (AMI lookup), `ec2:DescribeVpnConnections`
(provisioning readback, handoff, telemetry and teardown),
`ec2:DescribeCustomerGateways` (provisioning, handoff and teardown), and
`ec2:DescribeInstances` (router readback). Teardown adds
`cloudformation:DeleteStack`, and — for the safety-net sweep with every transport —
`ec2:DeleteVpnConnection`, `ec2:DescribeTransitGateways`,
`ec2:DescribeTransitGatewayAttachments` and `ec2:DeleteCustomerGateway`. The
workload VPC's NAT gateway and its address are stack resources, so provisioning
and teardown need no extra permissions for them; teardown's safety-net sweep
additionally needs `ec2:DescribeNatGateways`, `ec2:DeleteNatGateway`,
`ec2:DescribeAddresses` and `ec2:ReleaseAddress` for the unlikely case a
partial run left them outside the stack.

## Required: `evpn_aws_admin_cidrs`

No safe default exists for admin-plane ingress (source-audit.md §1). List the
IPv4 CIDRs to allow for SSH and, when enabled, WireGuard:

```yaml
evpn_aws_admin_cidrs:
  - 198.51.100.200/32
  - 203.0.113.10/32
```

Set `evpn_aws_allow_open_admin_cidr: true` with an empty list only for a
disposable lab — never in CI.

## Inputs and returned facts

Inputs use the shared `evpn_aws_` and `evpn_transport_` names. The cloud
appliance's addresses are internal facts: provisioning writes them to
`aws.generated.yml` beside the first inventory source instead of returning them.

## Known limitations (tracked, not fixed by this role)

- The stack lifecycle runs through `amazon.aws.cloudformation`: the module's
  state `present` converges, so the preflight refusal is the create-only guard,
  and its `create_timeout` enforces the create budget server-side. The
  customer-gateway and TGW-route-table operations stay on the AWS CLI:
  `amazon.aws` ships no module for either.
- For `aws_vpn` the TGW keeps AWS's default association/propagation, and the VPN
  attachment's routes ride the AWS-managed default route table: a
  CloudFormation resource cannot reference the service-created attachment to
  associate or propagate it explicitly.
- WireGuard on-premises routes in the infra VPC target the infra router's
  instance ID: an `AWS::EC2::Instance` primary network interface is not a
  GetAtt attribute.
- VPN supports TGW only; a VGW would need provisioning, routing and handoff changes.
