# EVPN Appliance Bootc Image

Part of [openshift/evpn-gateway-appliance](https://github.com/openshift/evpn-gateway-appliance).

The image embeds FRR and node-exporter. It does not install the frr RPM.

## Local smoke build (optional)

One `Containerfile`. `ARG BOOTC_BASE` defaults to `registry.redhat.io/rhel10/rhel-bootc`.

`frr-metrics.service` needs an FRR payload whose `frr-metrics` has `--disable-metrics-auth`
(openshift/frr#149). The default `FRR_IMAGE`, a 4.22 `frr-rhel9`, predates it, so every build below
sets `FRR_IMAGE` to a digest-pinned build that has it, from openshift/frr release-5.1 or later.
`image/tools/smoke-payloads.py` checks for the flag.

Release build, from the repository root. Auth defaults to `$HOME/.docker/config.json`.

```bash
make appliance-image FRR_IMAGE=<frr image>@sha256:<digest>
```

CI build. The base is `bootcImageCi` in `streams.yaml`.

```bash
make appliance-image \
  APPLIANCE_TAG=localhost/evpn-appliance-rhel10:ci \
  BOOTC_BASE=quay.io/centos-bootc/centos-bootc:stream10 \
  FRR_IMAGE=<frr image>@sha256:<digest>
```

The release build pulls the RHEL bootc base and the node-exporter payload from `registry.redhat.io`. The CentOS base still pulls the node-exporter payload from `registry.redhat.io`.

From the repository root, `make nested-ci-appliance-image` builds `localhost/evpn-appliance-rhel10:ci` with the CentOS base, then layers the vfs drop-in on that tag.

```bash
make nested-ci-appliance-image FRR_IMAGE=<frr image>@sha256:<digest>
```

The child image copies `storage.conf` to `/etc/containers/storage.conf.d/99-evpn-vfs.conf` so nested Podman uses vfs. The appliance image does not contain that file. The smoke does not mount it.

These are two programs. They both ask whether the embedded FRR and node-exporter images run. They start those images in different places, so they do not share a runner.

On a machine that can boot systemd inside Podman, build the vfs child and run the boot smoke.

```bash
make nested-ci-appliance-image FRR_IMAGE=<frr image>@sha256:<digest>
python3 image/tools/smoke-nested.py localhost/evpn-appliance-rhel10:nested-ci
```

Success is this line.

```text
nested offline smoke passed for localhost/evpn-appliance-rhel10:nested-ci (this does not qualify bootc install, upgrade, rollback, or VM boot)
```

In nested Podman CI, systemd cannot mount sysfs. Build the appliance tag and run the payload smoke. Set `ARTIFACT_DIR` to a writable directory. That script does not use the vfs child.

```bash
make ci-appliance-image FRR_IMAGE=<frr image>@sha256:<digest>
ARTIFACT_DIR=/tmp/ega-artifacts python3 image/tools/smoke-payloads.py localhost/evpn-appliance-rhel10:ci
```

Success is this line.

```text
rootless payload smoke passed for localhost/evpn-appliance-rhel10:ci
```

## Validate FIPS mode on a booted appliance

Build a local candidate with the [RHEL 10 Image Mode FIPS settings](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/10/html/using_image_mode_for_rhel_to_build_deploy_and_manage_operating_systems/enabling-the-fips-mode-while-building-a-bootc-image):

```console
make appliance-image ENABLE_FIPS=1 APPLIANCE_TAG=localhost/evpn-appliance-rhel10:fips-candidate
```

Install the candidate on a fresh disk using the RHEL procedure for your installer. Run the following command as root on the appliance after first boot, reboot, and upgrade:

```console
/usr/libexec/evpn-appliance/verify-fips
```

The command is read-only. It requires a booted image deployment, the `fips=1` kernel argument, an active kernel FIPS flag, and generated crypto policy files matching the selected `FIPS` policy. A missing check or a mismatch returns a nonzero exit status. Its success line includes the booted image digest and machine architecture.

Use a candidate provisioned for FIPS from installation, before generating keys. The lab image build does not enable FIPS. Neither the CentOS smoke nor a container on a FIPS host qualifies a release. A passing host check does not establish that FRR, SSH, or the VPN works in FIPS mode. Repeat the [security acceptance checks](../docs/production-security.md) on the same candidate.
