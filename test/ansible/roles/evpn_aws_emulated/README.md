# evpn_aws_emulated

Lab machinery for the live-AWS lab workload: the AWS-side instance that
stands in for the workload VPC. Controller-driven.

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
- **`teardown`** — remove everything the run created: the `EGALab`-tagged
  instance, its SSH address and security groups (the `main` entry point's
  footprint). Run it before the product `teardown_aws.yml`: the workload's
  ENIs sit in the stack's subnets, so the stack teardown would block on them.
