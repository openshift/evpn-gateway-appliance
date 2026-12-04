#!/bin/sh
# Libreswan leaves XFRM links up without a Child SA. Expose SA loss to FRR's evpn mh uplink tracking.
# Do not call _updown: FRR owns the routes, and its defaults would install a 0/0 route.
set -eu

# ExecStartPre runs before pluto can adopt links left UP by a crash. New XFRM links start DOWN.
if [ "${1:-}" = --reset ]; then
    for device in ipsec1 ipsec2; do
        if ip link show dev "$device" >/dev/null 2>&1; then
            ip link set dev "$device" down
        fi
    done
    exit 0
fi

case "${PLUTO_CONNECTION:-}" in
    ega-aws-1) device=ipsec1 ;;
    ega-aws-2) device=ipsec2 ;;
    *) exit 0 ;;
esac

# Libreswan calls up/down for the first/last Child SA, not for a seamless rekey.
# Ignore prepare/route/unroute: route can run after up, and changing it there would undo recovery.
case "${PLUTO_VERB:-}" in
    up-client|up-host) exec ip link set dev "$device" up ;;
    down-client|down-host) exec ip link set dev "$device" down ;;
esac
