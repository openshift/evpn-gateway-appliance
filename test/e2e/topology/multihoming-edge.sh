#!/usr/bin/env bash
# Shared LACP edge for the multihoming and IPsec pair labs.
set -euo pipefail

ip link add edge-bond type bond mode 802.3ad
ip link set edge-bond type bond lacp_rate fast miimon 100 min_links 1 xmit_hash_policy layer3+4
ip link add edge-br type bridge vlan_filtering 1
ip link set edge-br up
for i in eth1 eth2; do
    ip link set "$i" down
    ip link set "$i" master edge-bond
    ip link set "$i" up
done
ip link set edge-bond up
ip link set edge-bond master edge-br
for v in 100 200 300; do
    bridge vlan add vid "$v" dev edge-bond
    bridge vlan add vid "$v" dev edge-br self
done
ip link add link edge-br name edge-br.100 type vlan id 100
ip link set edge-br.100 address 02:00:5e:00:10:10
ip addr add 10.42.1.10/24 dev edge-br.100
ip link set edge-br.100 up
for v in 200 300; do
    ip link add link edge-br name edge-br.$v type vlan id "$v"
    ip link set edge-br.$v up
done
ip route replace 10.42.2.0/24 via 10.42.1.1 dev edge-br.100
ip route replace 10.42.3.0/24 via 10.42.1.1 dev edge-br.100
