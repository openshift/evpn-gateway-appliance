# evpn_aws_emulated

Lab machinery for the live-AWS e2e scenario
(`test/e2e/scenarios/aws-wireguard.env`): the AWS-side instance that stands
in for the workload VPC, and the FRR runtime the plain-CentOS cloud hosts
need to run the production roles. All controller-driven except
`emulated_payload`.

> **Not part of the supported production design.** Test-collection lab
> machinery only; everything it creates carries the `EGALab` project tag and is
> torn down by the `teardown` entry point or the product `teardown_aws.yml`.

## Entry points

- **`main`** (default) — provision the dual-interface workload instance into
  the project's workload VPC and publish it as the `cloud_workload` peer.
  Takes the project name as input (`evpn_aws_project_name`) and derives every
  other AWS input from the provisioned stack: the subnets from its outputs
  and the AMI from the running relay. It writes its inventory to the work
  path the preflight resolves (`workload.generated.yml`,
  addresses only — the same convention as the product role's
  `aws.generated.yml`), so the lane's directory inventory composes it in;
  the connection and BGP identity live in the
  committed `cloud_workload` group.
- **`prepare`** — import the lane's ephemeral SSH public key as the run's EC2
  key pair, so one key logs into the clab appliance and the EC2 instances.
- **`emulated_payload`** — run on the cloud hosts (relay and workload): install
  a lab systemd unit mirroring the appliance image's
  `image/rhel10/frr-container.service` (minus the embedded-payload
  dependency) and pull an FRR image (`evpn_aws_emulated_frr_image`, publicly
  pullable) tagged `frr:embedded`, so the production `evpn_frr` role and the
  health checks run unchanged on the stock CentOS instances. Instance-local
  only.
- **`teardown`** — remove everything the run created: the `EGALab`-tagged
  instance, its SSH address and security groups (the `main` entry point's
  footprint), plus the run's EC2 key pair (the `prepare` entry point's). Run
  it before the product `teardown_aws.yml`: the workload's ENIs sit in the
  stack's subnets, so the stack teardown would block on them.

The `main` and `emulated_payload` entry points cannot be one file: they have
different host affinity. The workload half must run on the controller (local
connection, no privilege escalation — it uses the controller's AWS
credentials), while the runtime half runs on the cloud hosts themselves
(SSH, become, the target's own facts and systemd). A role entry point
executes on the play's hosts with the play's connection mode, so the lane
wraps them in one playbook with two plays (`provision_aws.yml`); the
workload host joins the second play through the first play's `add_host`.
