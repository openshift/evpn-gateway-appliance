#!/usr/bin/env python3
"""Send or count a uniquely marked Ethernet flood frame in the test lab."""

import argparse
import select
import socket
import time
from contextlib import ExitStack
from pathlib import Path

ETH_P_ALL = 0x0003
VLAN_ETHERTYPE = b"\x81\x00"
PROBE_ETHERTYPE = b"\x88\xb5"
DESTINATIONS = {
    "broadcast": b"\xff" * 6,
    "multicast": bytes.fromhex("01005e010203"),
}


def open_packet_socket(interface, stack):
    packet = stack.enter_context(socket.socket(socket.AF_PACKET, socket.SOCK_RAW, socket.htons(ETH_P_ALL)))
    packet.bind((interface, ETH_P_ALL))
    return packet


def matches_probe(frame, destination, marker):
    # Captures on a physical LACP leg can include the VLAN tag. A capture on
    # a VLAN interface, or a capture where the kernel strips the tag, does not.
    offset = 16 if frame[12:14] == VLAN_ETHERTYPE else 12
    return frame.startswith(destination) and frame[offset:].startswith(marker)


def count_frames(packets, destination, marker, ready, sent):
    ready.touch()
    # Require the controller's send confirmation even for a zero-copy result.
    deadline = time.monotonic() + 30
    capture_until = None
    count = 0
    while (now := time.monotonic()) < deadline:
        if capture_until is None and sent.exists():
            capture_until = now + 2
        if capture_until is not None and now >= capture_until:
            return count
        readable, _, _ = select.select(packets, [], [], 0.2)
        for packet in readable:
            frame, address = packet.recvfrom(2048)
            if address[2] != socket.PACKET_OUTGOING and matches_probe(frame, destination, marker):
                count += 1
    raise TimeoutError("The probe capture did not complete after the send confirmation")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="mode", required=True)
    send = subcommands.add_parser("send")
    send.add_argument("interface")
    receive = subcommands.add_parser("receive")
    receive.add_argument("ready", type=Path)
    receive.add_argument("sent", type=Path)
    receive.add_argument("interfaces", nargs="+")
    for command in (send, receive):
        command.add_argument("--traffic", choices=DESTINATIONS, required=True)
        command.add_argument("--token", required=True)
    args = parser.parse_args()
    destination = DESTINATIONS[args.traffic]
    marker = PROBE_ETHERTYPE + args.token.encode("ascii") + b"\0"

    with ExitStack() as stack:
        if args.mode == "send":
            packet = open_packet_socket(args.interface, stack)
            source = packet.getsockname()[4]
            packet.send((destination + source + marker).ljust(60, b"\0"))
        else:
            packets = [open_packet_socket(interface, stack) for interface in args.interfaces]
            print(count_frames(packets, destination, marker, args.ready, args.sent))


if __name__ == "__main__":
    main()
