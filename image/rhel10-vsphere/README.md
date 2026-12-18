# EVPN Appliance Bootc Image — vSphere variant

Part of [openshift/evpn-gateway-appliance](https://github.com/openshift/evpn-gateway-appliance).

Thin derivative of the generic `image/rhel10` appliance image. The complete generic payload (FRR,
node-exporter, cloud-init, openssh-server, payload-load) is inherited unchanged; this variant adds only
the guest-integration delta for VMware vSphere:

- `open-vm-tools` from the RHEL AppStream repositories (RHEL 10 ships 13.x; package versions follow the
  base image's repositories, like the generic build).
- `vmtoolsd.service` and `vgauthd.service` enabled (vgauthd is required by vmtoolsd).

`cloud-init` is already installed in the generic image and is inherited as-is. RHEL's cloud-init
includes the upstream VMware datasource, which reads `guestinfo.*` VM extraConfig keys through
`vmware-rpctool` (shipped by `open-vm-tools`). This variant sets no `datasource_list` and no cloud-init
drop-ins, so the VMware datasource and every other valid fallback (NoCloud, ConfigDrive, …) stay
available; restricting it would break KVM/NoCloud reuse of the same pipeline and is not justified.

No SSH keys, passwords, users or certificates are baked into the image. First-boot access comes from
guestinfo user-data at launch time. Guestinfo values are visible to anyone with vSphere read access to
the VM; keep long-lived secrets out of them.

## Build

Build the generic image first (or point `EGA_BASE` at an already-built one):

```bash
make appliance-image
make vsphere-appliance-image
```

`vsphere-appliance-image` tags `localhost/evpn-appliance-rhel10-vsphere:dev`. The generic EGA is an
explicit build input, never rebuilt implicitly:

```bash
make vsphere-appliance-image EGA_BASE=registry.redhat.io/<evpn-namespace>/evpn-appliance-rhel10@sha256:<digest>
```

For anything shared or released, `EGA_BASE` must be an immutable digest of the generic EGA — in Konflux
the vSphere Component consumes the generic EGA Component's digest via the build-nudge chain, and the
recipe must not fork the generic payload.

Verify the delta:

```bash
podman run --rm localhost/evpn-appliance-rhel10-vsphere:dev rpm -q open-vm-tools
podman run --rm localhost/evpn-appliance-rhel10-vsphere:dev systemctl is-enabled vmtoolsd.service vgauthd.service
```

The generic image, its Containerfile, tags, and `make appliance-image` are untouched.

## Disk image (VMDK)

Preferred path: build the vSphere bootc image, then `bootc-image-builder` (`--type vmdk`).
`image/bib-vmdk.yaml` is the wrapper contract for the Konflux disk Component (see
[`plans/context/evpn-aws/bib-configuration-spec.md`](../../plans/context/evpn-aws/bib-configuration-spec.md)):

- `source-image`: the nudged digest of `evpn-appliance-rhel10-vsphere` (never a tag at release time).
- `tagged-as`: the customer-facing vSphere bootc update channel, never the disk-artifact repository
  (it becomes the installed update origin).
- `bootc-builder-image`: the approved RHEL `bootc-image-builder` digest; the placeholder references the
  RHEL 9 builder — select the approved builder for the RHEL 10 stream when that decision lands.

Local reproduction (needs registry.redhat.io entitlement and a privileged builder):

```bash
podman run --rm --privileged --pull=newer \
  -v "$PWD/output:/output" \
  -v /var/lib/containers/storage:/var/lib/containers/storage \
  registry.redhat.io/<approved-bib-image> \
  --type vmdk --rootfs ext4 \
  "localhost/evpn-appliance-rhel10-vsphere:dev"
```

`--config image/config.toml` may add a `[[customizations.filesystem]]` with a measured `minsize`
(root filesystem must fit two deployments plus retained payload for upgrades); none is shipped because
a measured size does not exist yet.

Fallback path: convert a builder-produced or other verified disk with `qemu-img`:

```bash
qemu-img convert -O vmdk -o subformat=streamOptimized input.raw output.vmdk
qemu-img info output.vmdk
```

Acceptance for either path: `qemu-img info` reports `format: vmdk` and a subformat importable by
vSphere (`streamOptimized` for `govc import.vmdk` / content library / OVF deploy). The Konflux
`build-vm-image` task emits `disk.vmdk.gz`; decompress before import.

## vCenter import

Bootc disks boot in EFI mode. Create the VM with `firmware=efi` (Secure Boot optional; the image does
not enroll custom keys), `vmxnet3` NICs, and attach the imported VMDK. Example with `govc`:

```bash
govc import.vmdk -ds <datastore> -f output/vmdk/disk.vmdk "evpn/evpn-vsphere.vmdk"
govc vm.create \
  -ds <datastore> -pool <pool> -host <host> \
  -m 4096 -c 4 \
  -firmware efi \
  -g rhel10_64Guest \
  -disk "evpn/evpn-vsphere.vmdk" \
  -net.adapter vmxnet3 \
  -on=false \
  evpn-appliance
```

Use the RHEL 10 64-bit guest OS id valid for your vCenter version. Alternatively deploy an OVF/OVA
built from the VMDK with vApp properties mapped to the same `guestinfo.*` keys — the transport is
identical; only the packaging differs.

## GuestInfo parameters

Set on the VM's extraConfig (`govc vm.change -vm "$VM" -e key=value`, vCenter → VM Options → Advanced →
Edit Configuration, or OVF/vApp properties at deploy time):

| Key | Purpose |
| --- | --- |
| `guestinfo.userdata` | cloud-config / user-data (plain text, or encoded per `…encoding`) |
| `guestinfo.userdata.encoding` | `base64` or `gzip+base64` (omit for plain text) |
| `guestinfo.metadata` | cloud-init metadata (`instance-id`, `local-hostname`, network) |
| `guestinfo.metadata.encoding` | encoding for `guestinfo.metadata` |
| `guestinfo.vendordata`, `guestinfo.vendordata.encoding` | optional vendor data |

Example (gzip+base64, key placeholder — inject a real key only at deploy time):

```bash
govc vm.change -vm "$VM" \
  -e guestinfo.userdata.encoding=gzip+base64 \
  -e "guestinfo.userdata=$(gzip -c user-data.yaml | base64 -w0)"
```

A minimal `user-data.yaml` creating the first login path:

```yaml
#cloud-config
users:
  - name: evpn
    sudo: ALL=(ALL) NOPASSWD:ALL
    ssh_authorized_keys:
      - <ssh-public-key>
```

`guestinfo.metadata` may set `instance-id` (change it to force re-provisioning) and `local-hostname`.
cloud-init can clear guestinfo after first boot (`redact` in metadata) for
information-sensitive payloads.

## First-boot and reboot acceptance on ESXi

1. Power on the EFI VM on a DHCP segment; no user-data is required for networking (NetworkManager
   DHCP on wired NICs).
2. `cloud-init status --wait` reports `done`; `/var/log/cloud-init.log` identifies the VMware datasource (`DataSourceVMware`).
3. `systemctl is-active vmtoolsd vgauthd` → `active`; vSphere shows the guest as running with an IP,
   heartbeats green, and the correct guest OS.
4. SSH in as the cloud-init-created user with the injected key; confirm no other credentials exist.
5. `reboot`; after boot re-check steps 2–4 (cloud-init stays `done` without re-provisioning unless
   `instance-id` changed), `vmtoolsd` active, the payload services are up as in the generic image,
   and `bootc status --json` reports the booted digest equal to the `source-image` digest the VMDK was
   built from.
6. Upgrade path spot-check: `bootc upgrade --check` resolves against the `tagged-as` origin; the origin
   must be the vSphere update channel, not the disk repository.

## Keeping generic builds unaffected

All vSphere files live under `image/rhel10-vsphere/` plus `image/bib-vmdk.yaml`; `image/streams.yaml`
gains a side-by-side `rhel10-vsphere` entry and the `Makefile` gains a separate host-side
`vsphere-appliance-image` target. Nothing in `image/rhel10/`, `rules.mk`, or the generic target changes.
