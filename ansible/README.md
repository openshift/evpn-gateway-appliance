# EVPN Gateway Appliance — Ansible Collection

Deploys and configures the EVPN Gateway Appliance (EGA) fabric: the on-prem
appliance, the AWS infra/workload relays, and the BGP EVPN sessions
connecting them, using FRR and (dev/test only) WireGuard.

Collection FQCN: `network.evpn_gateway`.

## Status

This collection is derived from an internal prototype and is intended for
**lab/dev/test use**. See "Known limitations" below and each role's README
for open items before broader use.

## Layout

```text
galaxy.yml, meta/runtime.yml        Collection identity and metadata
requirements.txt, bindep.txt        Control-node Python / system dependencies
LICENSE                             Apache-2.0
meta/execution-environment.yml      Execution-environment dependency pointers
roles/
├── evpn_onprem_appliance/          On-prem: VLAN trunk, VXLAN, FRR VTEP
├── evpn_cloud_infra/               Infra VPC: WireGuard server, FRR relay
├── evpn_aws_infra/                 AWS provisioning (VPCs, TGW, EC2, security groups)
├── evpn_monitoring/                frr-metrics + node_exporter
└── evpn_health_check/              Read-only validation suite
playbooks/
├── deploy.yml                      Deploy the relay and the on-prem appliance
├── validate_inputs.yml             Check appliance and relay inputs without deploying
├── health-check.yml                Validation only
├── upgrade.yml                     Upgrade bootc HA peers one at a time
├── provision-aws.yml               Provision AWS infra, update inventory
├── teardown.yml                    Remove appliance/relay/VTEP configuration
└── teardown-aws.yml                Destroy AWS infrastructure (irreversible)
inventory/
└── hosts.yml.j2                    Sample inventory template (real hosts.yml is generated, gitignored)
tools/
└── check-collection-tarball.sh     CI: assert the built tarball ships only approved paths
```

`inventory/` and `ansible.cfg` are excluded from the published collection
tarball (`galaxy.yml`'s `build_ignore`) — they're here for the "run
straight from a source checkout" workflow below, not for the installed
collection.

## Installation

To install a published version from Red Hat Automation Hub, configure its
server URL and token in a private Ansible configuration file outside the
checkout. Set `[galaxy] server_list` to contain only that authenticated Hub
server; see [Configuring the ansible-galaxy client](https://docs.ansible.com/projects/ansible/latest/collections_guide/collections_installing.html#configuring-the-ansible-galaxy-client).
Select that file explicitly:

```bash
ANSIBLE_CONFIG=/path/to/private/ansible.cfg \
  ansible-galaxy collection install network.evpn_gateway
```

For source-checkout use, follow Quick start below. `provision-aws.yml` requires
its unshipped `inventory/` template.

## Prerequisites (control node)

The machine running these playbooks needs:

- **ansible-core** — declared minimum 2.16 (`meta/runtime.yml`); CI tests 2.21 on
  Python 3.12 (`Dockerfile.ci`).
- **Collections** — the Quick start command installs this collection and resolves
  `galaxy.yml`'s dependencies from Hub: ansible.utils, ansible.posix, amazon.aws,
  containers.podman, kubernetes.core.
- **Python** — 3.12 is the current CI-tested controller baseline. A supported
  ansible-core/Python/AAP matrix remains to be defined. Install `boto3`/`botocore`
  for the amazon.aws modules and `netaddr` for the ansible.utils IP filters:
  `pip install -r requirements.txt`.
- **System** — `wireguard-tools` (the WireGuard key pair is generated on the
  control node); see `bindep.txt`.
- **AWS** — credentials available in your environment for
  `provision-aws.yml`/`teardown-aws.yml`, e.g.
  `source <(aws configure export-credentials --format env)`.
  Provisioning runs locally without Ansible privilege escalation, using the
  controller account's credential provider chain.
- **SSH** — the EC2 key pair named by `evpn_aws_infra_ssh_key_name` must exist in AWS, with
  its private key available to your environment (e.g. loaded into ssh-agent).
- **Kubernetes** — a kubeconfig on the controller, plus
  `frr_kubernetes_namespace` and `frr_kubernetes_label`: when the
  `cloud_workload` inventory group is empty, the cloud infra role reads
  running frr-k8s pods from the cluster to populate it.

(When building an execution environment, ansible-builder reads the Python and
system dependencies from `requirements.txt`, `bindep.txt` and
`meta/execution-environment.yml`.)

## Quick start (from a source checkout)

```bash
cd ansible
ANSIBLE_CONFIG=/path/to/private/ansible.cfg \
  ansible-galaxy collection install .
# Provision AWS infra and generate the inventory (run at least once):
ansible-playbook playbooks/provision-aws.yml
# (or hand-edit inventory/hosts.yml from inventory/hosts.yml.j2)
# Note: this still provisions the legacy workload router, which the native
# deploy does not configure (making it opt-in is a follow-up); discovery
# reaches the OCP cluster over the connectivity your environment provides.
# The cloud infra role discovers OCP frr-k8s peers, then deploys the relay and appliance:
ansible-playbook playbooks/deploy.yml
ansible-playbook playbooks/health-check.yml
```

## Upgrade a bootc HA pair

Use the upgrade playbook during a maintenance window with both peers online.
Each peer must have a management connection that survives loss of the EVPN path.
The controller needs SSH and privilege escalation after each reboot.
Keep console access available if an image fails to boot or breaks management access.

1. Add both existing host names to the `evpn_upgrade_peers` group in your
   inventory. Each peer must also belong to `onprem_appliances` or `cloud_infra`
   and retain its fabric variables. For example, add this group beside `onprem_appliances` under
   `all.children`:

   ```yaml
   evpn_upgrade_peers:
     hosts:
       appliance-a: {}
       appliance-b: {}
   ```

2. On a connected preparation host, obtain the approved release reference with
   its **platform manifest digest**. Both peers must use that architecture.
   Export it once into an empty OCI directory, preserving the approved digest.
   Use the site's release verification policy when importing the image:

   ```bash
   skopeo copy --preserve-digests "docker://${UPGRADE_IMAGE:?set the pinned release reference}" oci:./appliance.oci
   ```

3. Bring the whole directory into the disconnected site. The Ansible controller
   (or execution environment) needs read access to it and `skopeo` on its path.
   Put these variables in a local `release.yml`, replacing the placeholder
   with the trusted digest from step 2:

   ```yaml
   evpn_upgrade_image: registry.example.com/network/appliance@sha256:<platform-manifest-digest>
   evpn_upgrade_oci_dir: /srv/releases/appliance.oci
   ```

   Run from the collection source directory:

   ```bash
   ansible-playbook -i /path/to/inventory.yml playbooks/upgrade.yml -e @release.yml
   ```

   By default the reference identifies the release. Neither peer pulls it.
   Ansible copies the OCI files over SSH and verifies the digest of every
   referenced blob on every peer before it changes any boot selection.
   A transfer failure may leave cached files, but no peer is queued to reboot.
   Moving from a registry to the local source requires a switch and reboot even
   if the image digest is unchanged. Rerunning the same local release skips the reboot.

4. Check the play result. Every peer in the group must pass preflight. In inventory
   name order, the playbook checks the other peers' fabric health before staging
   the next peer. A failed check stops the rollout before that peer's boot
   selection changes. After staging, it checks the serving peers again and
   rereads the selected deployment before reboot. An unexpected boot selection
   stops the rollout for inspection. The playbook verifies the booted platform
   digest and checks fabric health before proceeding. If the new image fails
   validation, all other peers must pass a fresh fabric check before rollback
   can be queued. Otherwise the controller stops and leaves the current boot
   selection alone. After the last turn every peer must pass the health role
   again. Failure at this point reports a degraded fleet without rolling back
   a healthy image. A verified rollback still ends the rollout
   with a failure. Rolling back the boot image does not revert data in `/var`.

Do not run another image update or change the boot order during the rollout.
If staging fails before reboot, the playbook rereads the boot slots. On OSTree it
uses `rpm-ostree cleanup --pending` only for an unpinned pending deployment it
can identify as the requested release in the original stateroot. It verifies
that the original image is still selected and stops the rollout. If the slots
are unexpected, the backend cannot cancel the stage, or the peer becomes
unreachable, **do not reboot** until the next boot selection is checked at the console.
If SSH does not return, inspect the appliance console and select the previous
deployment. Check `bootc status --json` and run the health playbook before
starting another rollout.

The local copy stays under `/var/lib/evpn-gateway-appliance/images/`, in a
directory named for the release digest. Allow space for both the OCI copy and
the bootc deployment. Keep directories referenced by booted, staged, or
rollback deployments. The playbook does not prune older releases.
Bootc retains container signature policy enforcement when the current
deployment requires it. That policy must allow the local OCI source.

If you operate a site registry and want each peer to pull from it, explicitly
set `evpn_upgrade_source: registry` and supply a digest-pinned reference in
`evpn_upgrade_image`. Registry mode also accepts a multi-architecture index.
Selecting a different registry reference or switching from OCI to registry
requires a switch even if the platform image bytes match. Rerunning the same
pinned registry reference skips activation even when the pin identifies an
index and the booted digest identifies its platform image.
Local distribution never falls back to a registry when the layout is missing.

For registry pulls, [bootc issue #2466](https://github.com/bootc-dev/bootc/issues/2466)
tracks retries when a transient error interrupts the manifest fetch. Before
relying on those retries, check the issue and confirm that the fix is in the
bootc version running on the appliance.

## Required variables

See each role's `meta/argument_specs.yml` for its full schema. The shared
ones (`tunnel`, `bgp`, `stretches`) are normally set once in
`inventory/group_vars/all.yml`. Notably:

- **`evpn_aws_infra_admin_cidr`** has no safe default — `evpn_aws_infra`
  fails closed until you set it, unless you explicitly set
  **`evpn_aws_infra_allow_open_admin_cidr: true`** to allow `0.0.0.0/0`
  (disposable labs only). See that role's README.
- **`evpn_aws_infra_aws_region`** — cross-check it matches the region you intend to
  provision in.

## Input validation

`playbooks/deploy.yml` checks the appliance and relay inputs before changing any host; a failure
stops deployment. `--limit` also limits which hosts are checked. Each role can be used independently
and checks its inputs before making changes; a complete fabric inventory is not required.

To check inputs without deploying, run `ansible-playbook playbooks/validate_inputs.yml`.
See the [appliance](roles/evpn_onprem_appliance/README.md) and
[relay](roles/evpn_cloud_infra/README.md) READMEs for input requirements and transport limitations.

## Known limitations (tracked, not all fixed here)

This collection was restructured from the prototype with the fixes
`source-audit.md` identified as in-scope for the Ansible content
specifically:

- Removed `host_key_checking = False` from `ansible.cfg`.
- Fixed a `playbook_dir`-relative cross-role include that broke once
  installed from a real collection (`evpn_onprem_appliance`).
- Gather service facts before deployment so monitoring can select the correct
  runtime. FRR uses the appliance's `frr-container.service` and embedded image.
- `evpn_aws_infra` no longer opens SSH/WireGuard to `0.0.0.0/0`
  unconditionally; it requires an explicit admin CIDR.
- Added a defensive EVPN `maximum-prefix` to the FRR templates.
- Replaced hardcoded `hostvars['infra-router']`/`hostvars['workload-router']`
  lookups (and static `hostname` lines) with the explicit `infra_relay_host`
  variable, the `cloud_workload` inventory group, and `inventory_hostname`,
  so renaming those inventory hosts just needs the one matching variable
  updated, not template edits.
- Use the embedded payload's FRR version instead of deriving a version from an
  inventory image tag.
- Replaced hardcoded WireGuard `AllowedIPs` CIDRs with values derived from
  `stretches` (server side) and the
  `infra_vpc_cidr`/`workload_vpc_cidr`/`ocp_pod_network_cidr` variables
  (client side) — all three default to their previous hardcoded values if
  left unset.
- Replaced `/24`-assumption bridge-SVI and namespace-IP derivations
  (`ansible.utils.ipaddr`/`ipmath` now read the actual prefix length from each
  stretch's `subnet`) and the regex-derived on-prem tunnel `/24` (now the
  explicit `tunnel.network_cidr` variable, defaulting to the previous
  `10.44.44.0/24`) — so non-`/24` stretches and tunnel subnets are no longer
  silently mishandled.
- Added `ansible.utils` (used via `ipsubnet` but undeclared) to
  `galaxy.yml` dependencies.
- Added `galaxy.yml`, `meta/runtime.yml`, per-role `meta/argument_specs.yml`
  and `README.md`, control-node dependency files (`requirements.txt`,
  `bindep.txt`, `meta/execution-environment.yml`), `.ansible-lint`/`.yamllint`,
  and a tarball content-allowlist check — all required or recommended by
  `ci-bootstrap-spec.md` and previously missing entirely.
- Excluded the real `inventory/hosts.yml` (held real lab public IPs) from
  this import; only the safe `hosts.yml.j2` template is included.

Still open, and **not** resolved by this change (see linked docs for
ownership):

- No real BGP inbound/outbound policy (route-maps/prefix-lists/route-target
  filtering) — only a defensive `maximum-prefix` backstop. Needs
  Networking to design the actual policy
  (source-audit.md §1, "No BGP policy or limits").
- `evpn_aws_infra` requires the AWS CLI on the control node.
- The image's exporters bind loopback and are unauthenticated; scraping them from another
  host is not supported yet.
- Hosts without the appliance image, such as `provision-aws.yml`'s CentOS cloud routers,
  run no exporters.
- Collection shape (layout) and publication channel are unresolved.
- The router AMI is selected by a "latest CentOS Stream 10" lookup, not a
  pinned release identity; upstream builds are rolling and get deregistered,
  and the image type is not guaranteed. A release-identified base belongs to
  the runtime payload work (source-audit.md §2).
- The CI install smoke resolves collection dependencies from the CI image in offline
  mode or from Galaxy in online mode and discovers installed roles. Builder introspection
  lists Python/system dependencies;
  it does not install or exercise them.
- The appliance does not enforce inter-tenant (VNI/VLAN) data-plane isolation:
  with a VLAN-per-subnet layout, `ip_forward` plus a per-VNI SVI gateway in the
  global routing table means it routes between tenant subnets. The health-check
  "VLAN isolation" assertion is disabled pending a decision on the intended
  model (VRF-per-tenant or a forwarding filter, or accepting inter-tenant
  routing). CORENET-7508 calls for L2/VNI isolation testing in integration CI.

## Feedback and contributing

Report bugs in [OCPBUGS](https://redhat.atlassian.net/browse/OCPBUGS) under the
`Networking / evpn-gateway-appliance` component, request features in
[issues](https://github.com/openshift/evpn-gateway-appliance/issues), and report
vulnerabilities privately to
[Red Hat Product Security](https://access.redhat.com/security/team/contact).
Contribute by pull request to the
[source repository](https://github.com/openshift/evpn-gateway-appliance): sign
off each commit (`git commit -s`), start the title with a Jira key
(`CORENET-1234: ...`) or `NO-JIRA:`, and pass `make check OFFLINE=1` from its
root. Changes that add major functionality must add tests to the Molecule
(`ansible/extensions/molecule`) or e2e (`test/e2e`) suites.

## License and conduct

Apache-2.0; see [LICENSE](LICENSE). Contributors follow the
[Ansible Code of Conduct](https://docs.ansible.com/ansible/latest/community/code_of_conduct.html).
