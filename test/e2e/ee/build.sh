#!/usr/bin/env bash
# Build the test EE from the collection's EE metadata using the CI image — no host
# ansible-builder. `ansible-builder create` (pure Python, no podman) generates the build
# context inside the CI image; then `podman build` turns it into the EE. Runs rootless. In CI
# this maps to a pre-step that builds the generated Containerfile like any other image
# (ci-operator), so there's no ansible-builder-drives-podman there.
#
#   EGA_EE_IMAGE   EE tag             [default: localhost/evpn-gateway-appliance-ee:local]
#   EGA_E2E_IMAGE  CI image (has ansible-core + ansible-builder)  [default: localhost/evpn-gateway-appliance-ci:local]
#   EGA_EE_BASE    override EE base   [default: the definition's; CI sets a mirrored ref]
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo_root="$(cd "$here/../../.." && pwd)"
tag="${EGA_EE_IMAGE:-localhost/evpn-gateway-appliance-ee:local}"
ci_image="${EGA_E2E_IMAGE:-localhost/evpn-gateway-appliance-ci:local}"

# Stage the inputs in a scratch dir outside the repo (nothing gets written into, or
# SELinux-relabeled in, the checkout); remove it on exit.
build_dir="$(mktemp -d)"
trap 'rm -rf "$build_dir"' EXIT
cp "$here/execution-environment.yml" "$build_dir/"
cp "$repo_root/ci/collections.yml" "$build_dir/ci-collections.yml"
cp -r "$repo_root/ansible" "$build_dir/collection-src"
# -L: test roles link files they share with the rest of the repo.
cp -rL "$repo_root/test/ansible" "$build_dir/test-collection-src"

# Generate the collection tarballs + EE build context with the CI image. A heredoc
# keeps the inner script literal (no quote-escaping for the yq filters).
podman run --rm -i --user 0 -v "$build_dir:/ee:Z" -w /ee "$ci_image" bash -s <<'EE_SCRIPT'
set -e
ansible-galaxy collection build collection-src --force --output-path .
mv -f network-evpn_gateway-*.tar.gz network-evpn_gateway.tar.gz
ansible-galaxy collection build test-collection-src --force --output-path .
mv -f network-evpn_gateway_test-*.tar.gz network-evpn_gateway_test.tar.gz

# Build the pinned dependency tarballs (ci/collections.yml): fetched at the
# exact pinned commits and renamed to stable names, so the EE's galaxy install
# (--no-deps, per execution-environment.yml) resolves nothing from a Galaxy
# server. Keep the stable names in sync with execution-environment.yml.
mkdir -p deps
yq -r '.collections[] | .name + " " + .version' ci-collections.yml |
	while read -r url sha; do
		d="deps/$(basename "$url" .git)"
		git init -q "$d"
		git -C "$d" remote add origin "$url"
		git -C "$d" fetch -q --depth 1 origin "$sha"
		git -C "$d" checkout -q FETCH_HEAD
		ansible-galaxy collection build "$d" --force --output-path . >/dev/null
		fixed="$(cd "$d" && yq -r '.namespace + "-" + .name' galaxy.yml)"
		mv -f "$fixed"-*.tar.gz "$fixed.tar.gz"
	done

ansible-builder create -f execution-environment.yml -c context
EE_SCRIPT

# Build the EE from the generated context (plain image build). ansible-builder names the file
# Containerfile or Dockerfile depending on version; let podman auto-detect either.
bargs=()
[ -n "${EGA_EE_BASE:-}" ] && bargs=(--build-arg "EE_BASE_IMAGE=${EGA_EE_BASE}")
podman build -t "$tag" "${bargs[@]}" "$build_dir/context"

# Verify the EE carries the collection + its derived deps.
echo ">> verifying $tag"
podman run --rm "$tag" sh -c '
	set -e
	wg --version
	aws --version
	python3 -c "import netaddr, boto3; print(\"netaddr\", netaddr.__version__)"
	for c in network.evpn_gateway network.evpn_gateway_test amazon.aws ansible.posix ansible.utils containers.podman kubernetes.core; do
		ansible-galaxy collection list 2>/dev/null | grep -q "$c " || { echo "EE missing collection: $c" >&2; exit 1; }
	done'
echo ">> EE canary OK: $tag"
