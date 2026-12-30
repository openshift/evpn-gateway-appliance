#!/usr/bin/env python3
"""Fake-AWS-CLI tests for the Direct Connect tasks and preflight: run.py plays play.yml (render.yml for the
templates) per case, and the `aws` symlink it creates runs this file as the fake (API-shaped state, --query via
jmespath, writes only in lifecycle, teardown and render cases). Bad inputs and states must fail with their check's
message, and no case may print a VIF BGP key.

Tables: CASES (dx_preflight), PREFLIGHT (the transport preflight's inputs), STATUS (dx_status), APPLIANCE (the
appliance's route reads), DEPLOY (the inventory-derived appliance pair, through deploy.yml), the provisioning, teardown and render jobs, then LIFECYCLE
(association and teardown task files).
"""

import copy
import json
import os
import subprocess
import sys
import tempfile
import yaml
from concurrent.futures import ThreadPoolExecutor

KEY = "TEST-ONLY-bgp-md5-key"
DXGW = "5f0e6c1e-1b1a-4c2a-9a55-0123456789ab"
HERE = os.path.dirname(os.path.abspath(__file__))
ANSIBLE = os.path.join(HERE, "..", "..", "ansible")


def fake_host(name, argv):
    """The appliance's `ip` and `cat`: only the reads the preflight and deploy make, answered from the case's state."""
    with open(os.environ["DX_STUB_STATE"]) as f:
        st = json.load(f)["host"]
    if name == "cat":
        if not argv[0].startswith("/sys/class/net/"):
            os.execv("/bin/cat", ["cat", *argv])
        dev = argv[0].split("/")[4]
        if dev not in st["mtu"]:
            sys.exit("cat: %s: No such file or directory" % argv[0])
        print(st["mtu"][dev])
        return 0
    numeric = argv[0] == "-N"
    args = argv[1:] if numeric else argv
    if args == ["-j", "route", "get", "10.100.1.10"]:
        print(json.dumps([{"dev": "eth1", "gateway": st["addr"]}]))
        return 0
    if args[:2] == ["-j", "route"] and not numeric and args[-1] != st["addr"]:
        sys.exit("fake ip: no state for %s" % argv)
    if args[:3] == ["-j", "route", "get"] and not numeric:
        if not st["get"]:
            sys.exit("RTNETLINK answers: Network is unreachable")
        routes = [st["get"]]
    elif args[:4] == ["-j", "route", "show", "root"] and numeric:
        routes = st["root"].get(args[4], [])
    else:
        sys.exit("fake ip: refusing %s" % argv)
    print(json.dumps(routes))
    return 0


def fake_aws(argv):
    with open(os.environ["DX_STUB_LOG"], "a") as log:
        log.write(json.dumps(argv) + "\n")
    import jmespath

    opts = {argv[i]: argv[i + 1] for i in range(2, len(argv) - 1) if argv[i].startswith("--")}
    with open(os.environ["DX_STUB_STATE"]) as f:
        st = json.load(f)
    gw = opts.get("--direct-connect-gateway-id")
    cmd = argv[1]

    def fail(code, message):
        """Exit as the CLI does on an AWS error, keeping the state."""
        with open(os.environ["DX_STUB_STATE"], "w") as f:
            json.dump(st, f)
        print("\nAn error occurred (%s) when calling the %s operation: %s" % (
            code, "".join(w.title() for w in cmd.split("-")), message), file=sys.stderr)
        sys.exit(254)

    # errors[cmd] lists what its next calls fail with (None: the call succeeds).
    errors = st.get("errors", {}).get(cmd)
    if errors and errors[0] is None:
        errors.pop(0)
    elif errors:
        fail(*errors.pop(0))
    # hold[name] > 0 delays an AWS change by that many reads of it.
    hold = st.setdefault("hold", {})

    def held(name):
        if hold.get(name, 0) > 0:
            hold[name] -= 1
            return True
        return False

    if cmd in ("describe-direct-connect-gateway-associations", "describe-transit-gateway-attachments") \
            and not held("pending"):
        # each describe moves pending ones on
        for a in st["assocs"]:
            if a["associationState"] == "associating" and st.get("reject"):
                a.update(associationState="disassociated", stateChangeError="TEST rejected")
            a["associationState"] = {"associating": "associated", "disassociating": "disassociated"}.get(
                a["associationState"], a["associationState"])
    live = [a for a in st["assocs"] if a["associationState"] != "disassociated"]
    if cmd.startswith(("create-", "delete-")) and not os.environ.get("DX_STUB_WRITE"):
        sys.exit("fake aws: refusing %s %s in a read-only case" % (argv[0], cmd))
    if cmd == "describe-direct-connect-gateways":
        out = {"directConnectGateways": [g for g in st["dxgws"] if g["directConnectGatewayId"] == gw]}
    elif cmd == "describe-direct-connect-gateway-attachments":
        out = {"directConnectGatewayAttachments": [
            {"virtualInterfaceId": v["virtualInterfaceId"], "virtualInterfaceRegion": v["region"],
             "attachmentType": "TransitVirtualInterface" if v["virtualInterfaceType"] == "transit"
             else "PrivateVirtualInterface", "attachmentState": v.get("attachmentState", "attached")}
            for v in st["vifs"] if v["directConnectGatewayId"] == gw]}
    elif cmd == "describe-virtual-interfaces":
        # A VIF is visible only in its own Region, and only to its owner.
        out = {"virtualInterfaces": [v for v in st["vifs"] if v["region"] == opts["--region"] and not v.get("foreign")
                                     and v["virtualInterfaceId"] == opts["--virtual-interface-id"]]}
    elif cmd == "describe-direct-connect-gateway-associations" and "--association-id" in opts and held("assoc_read"):
        out = {"directConnectGatewayAssociations": []}  # not yet readable after the create
    elif cmd == "describe-direct-connect-gateway-associations":
        out = {"directConnectGatewayAssociations": [
            a for a in st["assocs"] if a["directConnectGatewayId"] == gw
            and opts.get("--association-id") in (None, a.get("associationId"))
            and opts.get("--associated-gateway-id") in (None, a["associatedGateway"]["id"])]}
    elif cmd == "create-direct-connect-gateway-association":
        a = assoc([c.split("=", 1)[1] for c in argv[argv.index("--add-allowed-prefixes-to-direct-connect-gateway") + 1:]
                   if c.startswith("cidr=")], state="associating", gw=opts["--gateway-id"], dxgw=gw)
        if not gw:
            sys.exit("fake aws: --direct-connect-gateway-id is required")
        a["associationId"] = "assoc-%d" % len(st["assocs"])
        st["assocs"].append(a)
        out = {"directConnectGatewayAssociation": a}
    elif cmd == "delete-direct-connect-gateway-association":
        a = next((a for a in live if a.get("associationId") == opts["--association-id"]), None)
        if a and st.pop("vanish", False):  # deleted by someone else since teardown found it
            a["associationState"], a = "disassociated", None
        if not a:
            fail("DirectConnectClientException", "Association ID %s does not exist" % opts["--association-id"])
        # AWS refuses to delete an association still being created; it is associated by the next call.
        if a["associationState"] != "associated":
            a["associationState"] = "associated"
            with open(os.environ["DX_STUB_STATE"], "w") as f:
                json.dump(st, f)
            fail("DirectConnectClientException", "The association is in state associating")
        a["associationState"] = "disassociating"
        out = {"directConnectGatewayAssociation": a}
    elif cmd == "describe-transit-gateway-attachments":
        # AWS lists a deleted attachment for a while, and each TGW has VPC attachments.
        filt = dict(f[5:].split(",Values=", 1) for f in argv if f.startswith("Name="))
        gone = "available" if held("attachment") else "deleted"
        out = {"TransitGatewayAttachments": [{"TransitGatewayId": a["associatedGateway"]["id"],
                                              "ResourceId": a["directConnectGatewayId"],
                                              "State": a["failed_attachment"]}
                                             for a in st["assocs"] if a.get("failed_attachment")] + [
                                            {"TransitGatewayId": a["associatedGateway"]["id"],
                                              "ResourceId": a["directConnectGatewayId"],
                                              "State": "available" if a in live else gone}
                                             for a in st["assocs"]
                                             if a["associatedGateway"]["type"] == "transitGateway"
                                             and filt.get("transit-gateway-id") in (None, a["associatedGateway"]["id"])
                                             and filt.get("resource-id") in (None, a["directConnectGatewayId"])] + [
                                            {"TransitGatewayId": t, "ResourceId": "vpc-" + t, "State": "available"}
                                             for t in st["tgws"] if filt.get("resource-type") in (None, "vpc")]}
    elif cmd == "describe-transit-gateway-route-tables":
        out = {"TransitGatewayRouteTables": [{"TransitGatewayRouteTableId": "tgw-rtb-0001"}]}
    elif cmd == "describe-transit-gateways":
        project = opts["--filters"].split("Values=", 1)[1]
        states = next((a.split("=", 2)[2].split(",") for a in argv if a.startswith("Name=state,Values=")), None)
        state = st.get("tgw_states", {})
        # A TGW is named <project>-tgw unless the case says otherwise; the Name filter is optional.
        name = next((a.split("Values=", 1)[1] for a in argv if a.startswith("Name=tag:Name,")), None)
        out = {"TransitGateways": [{"TransitGatewayId": t, "Options": {"AssociationDefaultRouteTableId": "rtb-" + t}}
                                   for t, p in st["tgws"].items() if p == project
                                   and (name is None or st.get("tgw_names", {}).get(t, p + "-tgw") == name)
                                   and (states is None or state.get(t, "available") in states)]}
    elif cmd == "search-transit-gateway-routes":
        # A route with no CIDR is a prefix-list route; AWS omits TransitGatewayAttachments on a blackhole route.
        states = next(f for f in argv if f.startswith("Name=state,Values=")).split("=", 2)[2].split(",")
        if opts.get("--transit-gateway-route-table-id") not in ["rtb-" + t for t in st["tgws"]]:
            fail("InvalidRouteTableID.NotFound", "No route table %s" % opts.get("--transit-gateway-route-table-id"))
        out = {"Routes": [] if held("routes") else [
            dict({"DestinationCidrBlock": c} if c else {"PrefixListId": "pl-0001"},
                 State="blackhole" if t is None else "active",
                 **({} if t is None else {"TransitGatewayAttachments": [  # type, or "direct-connect-gateway:<id>"
                     {"ResourceType": t.split(":")[0], "ResourceId": (t.split(":") + [DXGW])[1]}]}))
            for c, t in st["routes"] if ("blackhole" if t is None else "active") in states]}
    elif cmd in ("create-route", "create-transit-gateway-route"):
        out = {"Return": True}
    elif cmd == "describe-instances":
        out = {"Reservations": [{"Instances": [{"NetworkInterfaces": [{"NetworkInterfaceId": "eni-0001"}]}]}]}
    else:
        sys.exit("fake aws: refusing %s %s" % (argv[0], cmd))
    with open(os.environ["DX_STUB_STATE"], "w") as f:
        json.dump(st, f)
    out = jmespath.search(opts["--query"], out) if "--query" in opts else out
    if opts.get("--output") == "text":  # the CLI prints a list's items tab-separated
        out = "\t".join(map(str, out)) if isinstance(out, list) else out
    print(out if opts.get("--output") == "text" else json.dumps(out))


def vif(vid, region="us-west-2", **kw):
    v = {"virtualInterfaceId": vid, "virtualInterfaceType": "transit", "virtualInterfaceState": "available",
         "mtu": 8500, "asn": 65000, "directConnectGatewayId": DXGW, "region": region,
         "bgpPeers": [{"bgpStatus": "up", "bgpPeerState": "available", "addressFamily": "ipv4", "authKey": KEY}]}
    v.update(kw)
    return v


def assoc(prefixes, gw_type="transitGateway", state="associated", gw="tgw-other", dxgw=DXGW, region="us-west-2"):
    return {"directConnectGatewayId": dxgw, "associationState": state,
            "associatedGateway": {"id": gw, "type": gw_type, "region": region},
            "allowedPrefixesToDirectConnectGateway": [{"cidr": p} for p in prefixes]}


BASE = {"vifs": [vif("dxvif-aaaa1111"), vif("dxvif-bbbb2222")], "assocs": [], "routes": [], "hold": {},
        "tgws": {"tgw-0001": "ega-test", "tgw-other": "another-project"},
        "dxgws": [{"directConnectGatewayId": DXGW, "directConnectGatewayState": "available", "amazonSideAsn": 64600}],
        # The appliance: a default route via mgmt and the uplink's connected /30 holding next_hop.
        "host": {"get": {"dst": "10.99.0.1", "dev": "eth1", "prefsrc": "10.99.0.2"}, "root": {},
                 "mtu": {"eth0": 1500, "eth1": 8500}, "addr": "10.99.0.1"}}  # get answers for addr only


def edit(path, **kw):
    """Return a mutator that updates the object at path (e.g. ('vifs', 1)) with kw."""
    def f(st):
        obj = st
        for p in path:
            obj = obj[p]
        obj.update(kw)
    return f


# Each negative must fail with its check's message, not with an unrelated error.
INPUTS, GATEWAY, SAFE = "Set evpn_direct_connect_gateway_id", "must exist, be available", "requires evpn_transport_mtu_mode safe"
ATTACHED, SLOT = "only transit VIFs attached", "only transit gateway associations"
READABLE, USABLE = "must be readable by this account", "is available with every IPv4 BGP peer up"


def vif_down(i):
    return edit(("vifs", i), virtualInterfaceState="down")


# What provisioning checks before creating anything: dx_preflight.
# (name, mutator, extra vars, expected failure message or None for success)
def fresh(st):
    """The project is not provisioned yet: no project TGW."""
    st["tgws"].pop("tgw-0001")


CASES = [
    ("valid transit VIFs", None, {}, None),
    ("project already provisioned", lambda s: s["tgws"].update({"tgw-0001": "ega-test"}), {}, "already has TGWs"),
    ("project TGW deleted", lambda s: [s["tgws"].update({"tgw-0001": "ega-test"}), s.update(tgw_states={"tgw-0001": "deleted"})],
     {}, None),
    ("project TGW still pending", lambda s: [s["tgws"].update({"tgw-0001": "ega-test"}),
                                             s.update(tgw_states={"tgw-0001": "pending"})], {}, "already has TGWs"),
    ("TGW sharing only the Project tag", lambda s: [s["tgws"].update({"tgw-0001": "ega-test"}),
                                                   s.update(tgw_names={"tgw-0001": "someone-elses-tgw"})],
     {}, "Teardown keeps a TGW not named ega-test-tgw"),
    ("detached private VIF ignored", lambda s: s["vifs"].append(
        vif("dxvif-cccc3333", virtualInterfaceType="private", attachmentState="detached")), {}, None),
    ("attaching 1500-byte VIF", lambda s: s["vifs"].append(
        vif("dxvif-dddd4444", mtu=1500, attachmentState="attaching")), {}, READABLE),
    ("VIF in another Region", edit(("vifs", 1), region="us-east-1"), {}, None),
    ("deleted BGP peers ignored", lambda s: [v["bgpPeers"].append(
        {"bgpStatus": "down", "bgpPeerState": "deleted", "addressFamily": "ipv4", "authKey": KEY}) for v in s["vifs"]],
     {}, None),
    ("IPv6 BGP peers down ignored", lambda s: [v["bgpPeers"].append(
        {"bgpStatus": "down", "bgpPeerState": "available", "addressFamily": "ipv6", "authKey": KEY})
        for v in s["vifs"]],
     {}, None),
    ("disassociated and unrelated associations", lambda s: s["assocs"].extend(
        [assoc(["10.50.0.0/16"]), assoc(["10.200.0.0/16"], state="disassociated")]), {}, None),
    ("another TGW allowing only ::/0", lambda s: s["assocs"].append(assoc(["::/0"])), {}, None),
    ("one VIF down, another usable", vif_down(1), {}, None),
    ("every VIF down", lambda s: [vif_down(i)(s) for i in (0, 1)], {}, USABLE),
    ("BGP down on every VIF", lambda s: [edit(("vifs", i, "bgpPeers", 0), bgpStatus="down")(s) for i in (0, 1)], {},
     USABLE),
    ("no BGP peers", lambda s: [edit(("vifs", i), bgpPeers=[])(s) for i in (0, 1)], {}, USABLE),
    # AWS may omit any member; a peer without a status or an address family is not known to be up.
    ("BGP peer without status or address family", lambda s: [v["bgpPeers"].append(
        {"bgpPeerState": "pending", "authKey": KEY}) for v in s["vifs"]], {}, USABLE),
    ("BGP up without an address family", lambda s: [v["bgpPeers"][0].pop("addressFamily") for v in s["vifs"]], {}, USABLE),
    ("VIF owned by another account", edit(("vifs", 1), foreign=True), {}, READABLE),
    ("VIF whose customer router uses the TGW's ASN", edit(("vifs", 1), asn=64512), {}, READABLE),
    ("1500-byte VIF, even when down", lambda s: [edit(("vifs", 1), mtu=1500)(s), vif_down(1)(s)], {}, READABLE),
    ("private VIF", edit(("vifs", 0), virtualInterfaceType="private"), {}, ATTACHED),
    ("no VIF attached", lambda s: [edit(("vifs", i), directConnectGatewayId="other")(s) for i in (0, 1)], {}, ATTACHED),
    ("DX gateway ID left empty in YAML", None, {"dxgw": None}, INPUTS),
    ("DX gateway missing", lambda s: s["dxgws"].clear(), {}, GATEWAY),
    ("DX gateway deleting", edit(("dxgws", 0), directConnectGatewayState="deleting"), {}, GATEWAY),
    ("DX gateway ASN equals the TGW's", edit(("dxgws", 0), amazonSideAsn=64512), {}, GATEWAY),
    ("DX gateway has five TGWs", lambda s: s["assocs"].extend(
        assoc(["10.%d.0.0/16" % i], gw="tgw-%d" % i) for i in range(5)), {}, None),
    ("DX gateway has six TGWs", lambda s: s["assocs"].extend(
        assoc(["10.%d.0.0/16" % i], gw="tgw-%d" % i) for i in range(6)), {}, SLOT),
    ("DX gateway associated with a VGW", lambda s: s["assocs"].append(
        assoc([], gw_type="virtualPrivateGateway")), {}, SLOT),
    ("allowed prefix covers a VPC", lambda s: s["assocs"].append(assoc(["10.0.0.0/8"])), {}, SLOT),
    ("allowed prefix inside a VPC", lambda s: s["assocs"].append(assoc(["10.200.5.0/24"])), {}, SLOT),
    ("allowed prefix inside the infra VPC", lambda s: s["assocs"].append(assoc(["10.100.5.0/24"])), {}, SLOT),
    # The project TGW check covers one Region; the DX gateway is global.
    ("project provisioned in another Region", lambda s: s["assocs"].append(
        assoc(["10.100.0.0/16", "10.200.0.0/16"], gw="tgw-east", region="us-east-1")), {}, "TGW tgw-east in us-east-1"),
]


# The transport preflight's own checks (evpn_preflight), with no AWS call.
BUDGET = "budget of"
PREFLIGHT = [
    ("direct-connect at its MTU budget", {"evpn_preflight_workload_mtu": 1500}, None),
    ("direct-connect in unsafe MTU mode", {"mtu_mode": "unsafe"}, SAFE),
    ("direct-connect VTEP with a prefix length", {"onprem_ip": "10.44.44.1/24"}, "10.44.44.1/24"),
    ("direct-connect next_hop not an address", {"next_hop": "10.99.0.0/30"}, "10.99.0.0/30"),
    ("direct-connect next_hop equals VTEP", {"next_hop": "10.44.44.1"}, "10.44.44.1"),
    ("direct-connect next_hop inside the infra VPC", {"next_hop": "10.100.0.1"}, "10.100.0.1"),
    ("direct-connect next_hop inside the workload VPC", {"next_hop": "10.200.0.1"}, "10.200.0.1"),
    ("stretch subnet inside the workload VPC",
     {"evpn_stretches": [{"vlan": 5, "name": "s5", "subnet": "10.200.5.0/24"}]}, "found ['10.200.5.0/24']"),
    ("stretch subnet holding the infra VPC",
     {"evpn_stretches": [{"vlan": 5, "name": "s5", "subnet": "10.100.0.0/15"}]}, "found ['10.100.0.0/15']"),
    ("stretch subnets outside the VPCs", {"evpn_stretches": [{"vlan": 5, "name": "s5", "subnet": "10.42.1.0/24"}]}, None),
    # network_in_network matches across families: ::/0 "covers" any IPv4 network.
    ("IPv6 stretch subnet", {"evpn_stretches": [{"vlan": 5, "name": "s5", "subnet": "::/0"}]}, None),
    ("next_hop inside a stretch subnet", {"evpn_stretches": [{"vlan": 5, "name": "s5", "subnet": "10.99.0.0/24"}]},
     "stretch overlaps ['10.99.0.0/24']"),
    *[("overlapping VPC CIDRs " + label, {"evpn_aws_infra_vpc_cidr": infra, "evpn_aws_workload_vpc_cidr": workload},
       "must not overlap")
      for label, infra, workload in (("equal", "10.100.0.0/16", "10.100.0.0/16"),
                                     ("infra covers workload", "10.100.0.0/16", "10.100.2.0/24"),
                                     ("workload covers infra", "10.200.2.0/24", "10.200.0.0/16"))],
    ("infra VPC CIDR with host bits", {"evpn_aws_infra_vpc_cidr": "10.100.0.1/16"}, "canonical form"),
    ("workload VPC CIDR not a network", {"evpn_aws_workload_vpc_cidr": "not-a-cidr"}, "canonical form"),
    ("direct-connect VTEP inside the infra VPC", {"onprem_ip": "10.100.44.1"}, "10.100.44.1"),
    ("direct-connect VTEP inside the workload VPC", {"onprem_ip": "10.200.44.1"}, "10.200.44.1"),
    ("direct-connect without next_hop", {"next_hop": ""}, "evpn_direct_connect_next_hop"),
    ("direct-connect over its MTU budget", {"evpn_preflight_workload_mtu": 1501}, BUDGET),
]

# What health checks read once the project TGW is associated: dx_status.
ROUTE, COVER, TGW = "must advertise 10.44.44.1/32", "allowing both VPC CIDRs", "Expected one available TGW"


def status_base(st):
    st["assocs"].append(assoc(["10.100.0.0/16", "10.200.0.0/16"], gw="tgw-0001"))
    st["routes"].append(("10.44.44.0/24", "direct-connect-gateway"))


STATUS = [
    ("associated, routed over DX", None, None),
    ("aggregate routed over DX", lambda s: s.update(routes=[("10.44.0.0/16", "direct-connect-gateway")]), None),
    ("default route over DX", lambda s: s.update(routes=[("0.0.0.0/0", "direct-connect-gateway")]), None),
    ("route propagated after 3 reads", lambda s: s["hold"].update(routes=3), None),
    ("prefix-list route alongside", lambda s: s["routes"].append((None, "vpc")), None),
    ("association updating", edit(("assocs", 0), associationState="updating"), None),
    ("aggregate allowed prefix", edit(("assocs", 0), allowedPrefixesToDirectConnectGateway=[{"cidr": "10.0.0.0/8"}]),
     None),
    ("more specific route elsewhere in the network", lambda s: s["routes"].append(("10.44.44.128/25", "vpc")), None),
    ("more specific route to the VTEP over a VPC", lambda s: s["routes"].insert(0, ("10.44.44.0/25", "vpc")), ROUTE),
    ("more specific blackhole route to the VTEP", lambda s: s["routes"].append(("10.44.44.0/25", None)), ROUTE),
    ("VTEP routed over another DX gateway", lambda s: s.update(routes=[("10.44.44.0/24", "direct-connect-gateway:dxgw-other")]), ROUTE),
    ("only an IPv6 default route over DX", lambda s: s.update(routes=[("::/0", "direct-connect-gateway")]), ROUTE),
    ("only IPv6 allowed prefixes", edit(("assocs", 0), allowedPrefixesToDirectConnectGateway=[{"cidr": "::/0"}]), COVER),
    ("association disassociated", edit(("assocs", 0), associationState="disassociated"), COVER),
    ("every VIF down", lambda s: [vif_down(i)(s) for i in (0, 1)], USABLE),
    ("association missing the workload VPC", edit(("assocs", 0), allowedPrefixesToDirectConnectGateway=[
        {"cidr": "10.100.0.0/16"}]), COVER),
    ("association missing the infra VPC", edit(("assocs", 0), allowedPrefixesToDirectConnectGateway=[
        {"cidr": "10.200.0.0/16"}]), COVER),
    ("deleted project TGW ignored", lambda s: s.update(tgws=dict(s["tgws"], **{"tgw-old": "ega-test"}),
                                                       tgw_states={"tgw-old": "deleted"}), None),
    ("project-tagged TGW of another name ignored", lambda s: [s["tgws"].update({"tgw-0002": "ega-test"}),
                                                              s.update(tgw_names={"tgw-0002": "other"})], None),
    ("two project TGWs", lambda s: s["tgws"].update({"tgw-0002": "ega-test"}), TGW),
    ("no project TGW", lambda s: s["tgws"].clear(), TGW),
]


def run(tmp, steps, st, extra=None, write=False, args=(), play="play.yml"):
    """Play the task files in steps on state st; return (process, calls as argv lists, new state)."""
    state, log = os.path.join(tmp, "state.json"), os.path.join(tmp, "calls.log")
    with open(state, "w") as f:
        json.dump(st, f)
    open(log, "w").close()
    # Past the fake CLI, the amazon.aws modules must not reach real AWS: no caller AWS_* settings, dead endpoints.
    env = dict({k: v for k, v in os.environ.items() if not k.startswith("AWS_")},
               PATH=tmp + os.pathsep + os.environ["PATH"], DX_STUB_STATE=state, DX_STUB_LOG=log,
               ANSIBLE_NOCOLOR="1", ANSIBLE_LOCALHOST_WARNING="false", ANSIBLE_INVENTORY_UNPARSED_WARNING="false",
               ANSIBLE_ROLES_PATH=os.path.join(ANSIBLE, "roles"), AWS_URL="http://127.0.0.1:9",
               AWS_ENDPOINT_URL="http://127.0.0.1:9", AWS_CONFIG_FILE=os.devnull, AWS_SHARED_CREDENTIALS_FILE=os.devnull,
               AWS_ACCESS_KEY_ID="testing", AWS_SECRET_ACCESS_KEY="testing")
    if write:
        env["DX_STUB_WRITE"] = "1"
    # The preflight requires a declared workload MTU; 1300 fits every transport.
    extra = dict({"evpn_preflight_workload_mtu": 1300}, **(extra or {}), steps=steps)
    p = subprocess.run(["ansible-playbook", "-v", os.path.join(HERE, play), "-e", json.dumps(extra), *args],
                       env=env, capture_output=True, text=True)
    with open(log) as f, open(state) as g:
        return p, [json.loads(line) for line in f], json.load(g)


def mutations(calls):
    return [c[1] for c in calls if not c[1].startswith(("describe-", "search-"))]


def problems(*checks):
    return [msg for bad, msg in checks if bad]


FAST = {"_evpn_aws_infra_dx_retry_delay": 0}


def associate(tmp):
    """Association, then teardown twice: only the project TGW's association changes."""
    vpcs = ["10.100.0.0/16", "10.200.0.0/16"]
    st = copy.deepcopy(BASE)
    st["assocs"].append(dict(assoc(["10.50.0.0/16"]), associationId="assoc-other"))  # another TGW on the DX gateway
    st["hold"]["assoc_read"] = 2  # the association is not readable right after the create
    p, calls, st = run(tmp, ["dx_association"], st, FAST, write=True)
    mine = [a for a in st["assocs"] if a["associatedGateway"]["id"] == "tgw-0001"]
    yield "associate the project TGW with exactly the VPC prefixes", problems(
        (p.returncode != 0, "rc=%d\n%s" % (p.returncode, p.stdout[-3000:])),
        (mutations(calls) != ["create-direct-connect-gateway-association"], "calls: %s" % mutations(calls)),
        (len(mine) != 1 or mine[0]["associationState"] != "associated", "project association: %s" % mine),
        (sum(c[1] == "describe-direct-connect-gateway-associations" for c in calls) > 3, "kept polling"),
        (mine and [c["cidr"] for c in mine[0]["allowedPrefixesToDirectConnectGateway"]] != vpcs, "prefixes"))
    for name in ("teardown deletes only the project TGW's association",
                 "teardown again makes no directconnect call"):
        p, calls, st = run(tmp, ["teardown_dx"], st, FAST, write=True)
        again = "again" in name
        states = {a["associationId"]: a["associationState"] for a in st["assocs"]}
        yield name, problems(
            (p.returncode != 0, "rc=%d\n%s" % (p.returncode, p.stdout[-3000:])),
            (mutations(calls) != ([] if again else ["delete-direct-connect-gateway-association"]),
             "calls: %s" % mutations(calls)),
            (again and any(c[0] != "ec2" for c in calls), "calls: %s" % [c[1] for c in calls]),
            (states != {"assoc-other": "associated", "assoc-1": "disassociated"}, "states: %s" % states))


def lifecycle_case(name, steps, st, want=None, extra=FAST, write=True, args=(), check=None):
    """A lifecycle case as a job: it must succeed, or fail showing want; check(p, calls, st) adds problems."""
    def job(tmp):
        p, calls, new = run(tmp, steps, st, extra, write, args)
        found = problems((p.returncode != 0, "rc=%d" % p.returncode) if want is None else
                         (p.returncode == 0 or want not in p.stdout, "did not fail with: %s" % want),
                         *(check(p, calls, new) if check else []))
        yield name, found + ([p.stdout[-3000:]] if found else [])
    return job


def failed_attachments(st):
    """The first two associations were rejected, leaving their TGW attachments failed and rejected."""
    st["assocs"][0]["failed_attachment"], st["assocs"][1]["failed_attachment"] = "failed", "rejected"
    return st


def project_assocs(*states, dxgws=(DXGW,)):
    st = copy.deepcopy(BASE)
    st["assocs"] += [dict(assoc(["10.100.0.0/16"], state=s, gw="tgw-0001", dxgw=d), associationId="assoc-%d" % i)
                     for i, (s, d) in enumerate(zip(states, dxgws))]
    return st


LIFECYCLE = [
    associate,
    lifecycle_case("a rejected association fails with its error", ["dx_association"], dict(copy.deepcopy(BASE), reject=True),
        "TEST rejected", check=lambda p, c, st: [
            (sum(x[1] == "describe-direct-connect-gateway-associations" for x in c) > 1, "kept polling")]),
    lifecycle_case("a slow association is awaited", ["dx_association"], dict(copy.deepcopy(BASE), hold={"pending": 8})),
    lifecycle_case("an association never readable fails promptly", ["dx_association"],
        dict(copy.deepcopy(BASE), hold={"assoc_read": 99}), "ended as", check=lambda p, c, st: [
            ("None" not in p.stdout, "no state shown"),
            (sum(x[1] == "describe-direct-connect-gateway-associations" for x in c) > 8, "kept polling")]),
    lifecycle_case("a refused create shows AWS's error and waits for nothing", ["dx_association"],
        dict(copy.deepcopy(BASE), errors={"create-direct-connect-gateway-association": [
            ("DirectConnectClientException", "TEST quota")]}), "TEST quota",
        check=lambda p, c, st: [(not c or c[-1][1] != "create-direct-connect-gateway-association", "calls: %s" % c)]),
    lifecycle_case("teardown retries an association still being created", ["teardown_dx"],
        dict(project_assocs("associating"), hold={"pending": 2}), check=lambda p, c, st: [
            (st["assocs"][0]["associationState"] != "disassociated", "state: %s" % st["assocs"][0])]),
    lifecycle_case("teardown resumed while disassociating deletes nothing", ["teardown_dx"],
        dict(project_assocs("disassociating"), hold={"pending": 2}),
        check=lambda p, c, st: [(mutations(c), "calls: %s" % mutations(c))]),
    lifecycle_case("teardown waits for the TGW's DX attachment to go", ["teardown_dx"],
        dict(project_assocs("associated"), hold={"attachment": 3}), check=lambda p, c, st: [
            (sum(x[1] == "describe-transit-gateway-attachments" for x in c) < 4, "did not wait")]),
    lifecycle_case("teardown deletes a project TGW's associations with two DX gateways", ["teardown_dx"],
        project_assocs("associated", "associated", dxgws=(DXGW, "dxgw-second")), check=lambda p, c, st: [
            (mutations(c) != ["delete-direct-connect-gateway-association"] * 2, "calls: %s" % mutations(c))]),
    lifecycle_case("teardown leaves a TGW that only shares the Project tag", ["teardown_dx"],
        dict(project_assocs("associated"), tgws=dict(BASE["tgws"], **{"tgw-shared-tag": "ega-test"}),
             tgw_names={"tgw-shared-tag": "someone-elses-tgw"},
             assocs=project_assocs("associated")["assocs"] + [
                 dict(assoc(["10.60.0.0/16"], gw="tgw-shared-tag"), associationId="assoc-shared-tag")]),
        check=lambda p, c, st: [
            (mutations(c) != ["delete-direct-connect-gateway-association"], "calls: %s" % mutations(c)),
            ({a["associationId"]: a["associationState"] for a in st["assocs"]}
             != {"assoc-0": "disassociated", "assoc-shared-tag": "associated"}, "states: %s" % st["assocs"])]),
    *[lifecycle_case("teardown stops at once on " + name, ["teardown_dx"],
        dict(project_assocs("associated"), errors={"delete-direct-connect-gateway-association": [(code, "TEST")] * 3}),
        code, check=lambda p, c, st: [
            (mutations(c) != ["delete-direct-connect-gateway-association"], "calls: %s" % mutations(c))])
      for name, code in (("a denied delete", "AccessDeniedException"), ("an expired token", "ExpiredTokenException"),
                         ("an invalid token", "InvalidClientTokenId"))],
    lifecycle_case("teardown takes an association deleted since it was found as gone", ["teardown_dx"],
        dict(project_assocs("associated"), vanish=True), check=lambda p, c, st: [
            (mutations(c) != ["delete-direct-connect-gateway-association"], "calls: %s" % mutations(c))]),
    # The CLI has already retried throttling and connection errors; polling on cannot clear the rest.
    lifecycle_case("teardown stops waiting on an AWS error", ["teardown_dx"],
        dict(project_assocs("associated"), errors={"describe-transit-gateway-attachments": [
            None, ("ExpiredTokenException", "TEST expired"), ("ExpiredTokenException", "TEST expired")]}),
        "TEST expired", check=lambda p, c, st: [
            (sum(x[1] == "describe-transit-gateway-attachments" for x in c) > 2, "kept polling")]),
    lifecycle_case("an AWS error ends the association wait", ["dx_association"],
        dict(copy.deepcopy(BASE), errors={"describe-direct-connect-gateway-associations": [
            ("ExpiredTokenException", "TEST expired")] * 2}), "TEST expired", check=lambda p, c, st: [
            (sum(x[1] == "describe-direct-connect-gateway-associations" for x in c) > 1, "kept polling")]),
    lifecycle_case("an AWS error ends the route wait", ["dx_status"],
        dict(copy.deepcopy(BASE), assocs=[assoc(["10.100.0.0/16", "10.200.0.0/16"], gw="tgw-0001")],
             errors={"search-transit-gateway-routes": [("ExpiredTokenException", "TEST expired")] * 2}),
        "TEST expired", write=False, check=lambda p, c, st: [
            (sum(x[1] == "search-transit-gateway-routes" for x in c) > 1, "kept polling")]),
    lifecycle_case("teardown under --check changes nothing", ["teardown_dx"], project_assocs("associated"),
        args=["--check"], check=lambda p, c, st: [(mutations(c), "calls: %s" % mutations(c))]),
    lifecycle_case("teardown does not wait on failed and rejected DX attachments", ["teardown_dx"],
        failed_attachments(project_assocs("disassociated", "disassociated", "associated", dxgws=(DXGW,) * 3)),
        check=lambda p, c, st: [
            (mutations(c) != ["delete-direct-connect-gateway-association"], "calls: %s" % mutations(c)),
            (sum(x[1] == "describe-transit-gateway-attachments" for x in c) > 3, "waited on it")]),
]


def check_job(name, steps, mutators, extra, want, appliance=False):
    """appliance: the play host is in onprem, so the preflight reads its routes."""
    def job(tmp):
        st = copy.deepcopy(BASE)
        for f in mutators:
            if f:
                f(st)
        args = []
        if appliance:
            args = ["-i", os.path.join(tmp, "hosts")]
            with open(args[1], "w") as f:
                f.write("[onprem]\nlocalhost ansible_connection=local\n")
        p, calls, _ = run(tmp, steps, st, extra, args=args)
        out = p.stdout + p.stderr
        found = problems(
            ((p.returncode == 0) != (want is None), "expected %s, rc=%d" % (want or "success", p.returncode)),
            (want is not None and want not in out, "did not fail with: %s" % want),
            (mutations(calls), "non-describe call: %s" % mutations(calls)),
            (KEY in out, "printed a VIF BGP key"))
        yield name, found + ([out[-3000:]] if found else [])
    return job


def health_off_job(tmp):
    """With evpn_direct_connect_health_check false, the health check's Direct Connect tasks make no AWS call."""
    st = copy.deepcopy(BASE)
    status_base(st)
    edit(("assocs", 0), associationState="disassociated")(st)
    p, calls, _ = run(tmp, ["health"], st, dict(FAST, evpn_direct_connect_health_check=False))
    found = problems((p.returncode != 0, "rc=%d" % p.returncode), (calls, "AWS calls: %s" % calls))
    yield "health check with telemetry off", found + ([(p.stdout + p.stderr)[-3000:]] if found else [])


def appliance_health_job(tmp):
    """An appliance-only health check still checks both configured relay peers."""
    inventory = os.path.join(tmp, "health-hosts.json")
    with open(inventory, "w") as f:
        json.dump({"all": {"vars": {
            "ansible_connection": "local", "ansible_become": False,
            "evpn_transport_type": "direct-connect", "evpn_direct_connect_health_check": False,
            "evpn_bgp_workload_asn": 65200, "evpn_stretches": []},
            "children": {
                "onprem": {"hosts": {"appliance": {
                    "evpn_bgp_ip": "10.44.44.1", "evpn_bgp_asn": 65044, "evpn_trunk_interface": "eth9",
                    "evpn_direct_connect_next_hop": "10.99.0.1"}}},
                "cloud_infra": {"hosts": {"relay-a": {"evpn_bgp_ip": "10.100.1.10", "evpn_bgp_asn": 65100},
                                         "relay-b": {"evpn_bgp_ip": "10.100.1.11", "evpn_bgp_asn": 65100}}},
                "cloud_workload": {"hosts": {"workload": {"evpn_bgp_ip": "10.200.0.1"}}}}}}, f)
    play = os.path.join(ANSIBLE, "playbooks", "health_check.yml")
    for state in ("Established", "Idle"):
        st = dict(BASE, evpn_peers={"10.100.1.10": {"state": "Established"}, "10.100.1.11": {"state": state}})
        p, calls, _ = run(tmp, [], st, args=["-i", inventory, "--limit", "appliance"], play=play)
        out = p.stdout + p.stderr
        found = problems((state == "Established" and p.returncode != 0, "expected healthy appliance, rc=%d" % p.returncode),
                         (state == "Idle" and (p.returncode == 0 or "EVPN relay peer 10.100.1.11 is Idle" not in out),
                          "expected failure for Idle EVPN relay peer 10.100.1.11, rc=%d" % p.returncode),
                         (calls, "AWS calls: %s" % calls))
        yield "appliance-only health with second EVPN relay %s" % state, found + ([out[-3000:]] if found else [])


def fake_podman(argv):
    if argv == ["ps", "--format", "{{.Names}}", "--filter", "name=^frr$"]:
        print("frr")
    elif argv == ["exec", "frr", "vtysh", "-c", "show bgp l2vpn evpn summary json"]:
        with open(os.environ["DX_STUB_STATE"]) as f:
            print(json.dumps({"peers": json.load(f)["evpn_peers"]}))
    else:
        sys.exit("fake podman: unexpected arguments: %s" % argv)


# The appliance side of the transport preflight, against fake `ip` and `cat`.
UPLINK = "Direct Connect needs evpn_direct_connect_next_hop"


def host(**kw):
    return lambda s: s["host"].update(kw)


APPLIANCE = [
    ("uplink directly connected at MTU 8500", None, None),
    ("FRR's static routes within the VPC CIDRs", host(root={
        "10.100.0.0/16": [{"dst": "10.100.0.0/16", "protocol": "196"}],
        "10.200.0.0/16": [{"dst": "10.200.0.0/16", "protocol": "196"}]}), None),
    # Direct Connect peers no IPv4 unicast BGP: a BGP route is an earlier transport's.
    ("BGP route within a VPC CIDR", host(root={"10.200.0.0/16": [{"dst": "10.200.0.0/16", "protocol": "186"}]}),
     "10.200.0.0/16 proto 186"),
    ("uplink is a stretch VLAN interface", host(get={"dst": "10.99.0.1", "dev": "trunk.100", "prefsrc": "10.99.0.2"},
                                                mtu={"trunk.100": 8500}), UPLINK),
    ("next_hop through a stretch bridge", host(get={"dst": "10.99.0.1", "dev": "br-vni10100", "prefsrc": "10.99.0.2"},
                                              mtu={"br-vni10100": 8500}), UPLINK),
    ("no route to next_hop", host(get=None), "ip route get 10.99.0.1 failed (rc 1): RTNETLINK answers: Network is unreachable"),
    ("next_hop is the appliance's own address", host(get={"dst": "10.99.0.1", "dev": "lo", "type": "local"},
                                                     mtu={"lo": 65536}), UPLINK),
    ("uplink is the trunk", lambda s: [s["host"]["get"].update(dev="eth9"), s["host"]["mtu"].update(eth9=8500)], UPLINK),
    ("uplink is the trunk bridge", lambda s: [s["host"]["get"].update(dev="trunk-br"),
                                              s["host"]["mtu"].update({"trunk-br": 8500})], UPLINK),
    ("route get goes via a gateway", lambda s: s["host"]["get"].update(gateway="10.99.0.1"), UPLINK),
    ("1550-byte uplink", host(mtu={"eth1": 1550}), None),
    ("1549-byte uplink", host(mtu={"eth1": 1549}), UPLINK),
    ("boot route within a VPC CIDR", host(root={"10.100.0.0/16": [{"dst": "10.100.5.0/24"}]}),
     "10.100.5.0/24 proto boot"),
    ("kernel route within a VPC CIDR", host(root={"10.200.0.0/16": [{"dst": "10.200.0.0/16", "protocol": "2"}]}),
     "10.200.0.0/16 proto 2"),
    # Each VPC CIDR is read, not only the defaults.
    ("BGP route within a non-default workload VPC", host(root={
        "10.210.0.0/16": [{"dst": "10.210.0.0/16", "protocol": "186"}]}), "10.210.0.0/16 proto 186",
     {"evpn_aws_workload_vpc_cidr": "10.210.0.0/16"}),
]


# deploy.yml's checks on appliances of the given transports; they must stop it before any host change
# (None: they pass, and deploy reaches the hosts).
ONE = "DX multihoming with AWS telemetry is not yet qualified"
DEPLOY = [
    ("two direct-connect appliances", ["direct-connect", "direct-connect"], ONE),
    ("wireguard appliance listed before a direct-connect one", ["wireguard", "direct-connect"], "WireGuard requires exactly one appliance"),
    ("two wireguard appliances", ["wireguard", "wireguard"], "WireGuard requires exactly one appliance"),
    ("one direct-connect appliance", ["direct-connect"], None),
]


def deploy_job(name, types, want):
    def job(tmp):
        hosts = {}
        for i, t in enumerate(types):
            ip = "10.44.44.%d" % (1 + 128 * i)
            h = {"evpn_transport_type": t, "evpn_transport_mtu_mode": "safe", "evpn_bgp_ip": ip,
                 "evpn_bgp_asn": 65044 + i}
            if t == "wireguard":
                h.update(evpn_wireguard_port=51820, evpn_wireguard_tunnel_ip=ip + "/24")
            elif t == "direct-connect":
                h["evpn_direct_connect_next_hop"] = "10.99.0.1"
            hosts["appliance-%d" % i] = h
        inventory = os.path.join(tmp, "hosts.json")
        with open(inventory, "w") as f:
            # become always fails, so a deploy past the checks stops there.
            json.dump({"all": {"vars": {
                "ansible_connection": "local", "ansible_become_exe": "false",
                "evpn_preflight_accept_internet_mode_limits": True,
                "evpn_bgp_workload_asn": 65200,
                "evpn_stretches": [{"vlan": 100, "name": "s100", "subnet": "10.42.1.0/24",
                                    "onprem_gateway": "10.42.1.1"}]},
                "children": {
                    "cloud_infra": {"hosts": {"relay": {
                        "evpn_bgp_ip": "10.100.0.1", "evpn_bgp_asn": 65100,
                        "evpn_transport_type": types[0],
                        "evpn_wireguard_tunnel_ip": "10.44.44.2/24",
                        "evpn_wireguard_endpoint_ip": "198.51.100.20"}}},
                    "onprem": {"hosts": hosts, "vars": {"evpn_trunk_interface": "eth9"}}}}}, f)
        p, _, _ = run(tmp, [], BASE, args=["--check", "-i", inventory],
                      play=os.path.join(ANSIBLE, "playbooks", "deploy.yml"))
        out = p.stdout + p.stderr
        found = problems((want is not None and want not in out, "did not fail with: %s" % want),
                         (("PLAY [Deploy cloud infra" in out) != (want is None),
                          "ran past the checks" if want else "stopped at the checks"))
        yield name, found + ([out[-3000:]] if found else [])
    return job


def provision_job(tmp):
    """provision-aws.yml runs the transport preflight, then for Direct Connect the DX checks, before any change."""
    play = os.path.join(ANSIBLE, "playbooks", "provision-aws.yml")
    inv = os.path.join(tmp, "prov-hosts.json")
    with open(inv, "w") as f:
        json.dump({"all": {"children": {"onprem": {"hosts": {"appliance-a": {
            "evpn_bgp_ip": "10.44.44.1", "evpn_bgp_asn": 65044,
            "evpn_direct_connect_next_hop": "10.99.0.1"}}}}}}, f)
    p, calls, _ = run(tmp, [], BASE, {"evpn_transport_type": "wireguard"}, args=["-i", inv], play=play)
    yield "provisioning without the internet-mode acknowledgment", problems(
        (p.returncode == 0 or "crosses the internet" not in p.stdout, "did not fail with: crosses the internet"),
        (calls, "AWS calls: %s" % calls)) + ([p.stdout[-3000:]] if p.returncode == 0 or calls else [])
    p, calls, _ = run(tmp, [], dict(copy.deepcopy(BASE), dxgws=[], host=dict(BASE["host"], get=None)), {
        "evpn_transport_type": "direct-connect", "evpn_transport_mtu_mode": "safe",
        "evpn_direct_connect_gateway_id": DXGW, "evpn_aws_admin_cidr": "192.0.2.0/24"},
        args=["-i", inv], play=play)
    found = problems((p.returncode == 0 or GATEWAY not in p.stdout, "did not fail with: " + GATEWAY),
                     (mutations(calls), "AWS changes: %s" % mutations(calls)))
    yield "direct-connect provisioning with a missing DX gateway", found + ([p.stdout[-3000:]] if found else [])
    # Past the preflight the fake CLI refuses the AMI lookup, so nothing reaches AWS.
    p, calls, _ = run(tmp, [], BASE, {"evpn_transport_type": "wireguard", "evpn_wireguard_port": 51820,
                                      "evpn_preflight_accept_internet_mode_limits": True,
                                      "evpn_aws_admin_cidr": "192.0.2.0/24"}, args=["-i", inv], play=play)
    found = problems(("Look up CentOS Stream 10 AMI" not in p.stdout, "stopped before the AMI lookup"),
                     (any(c[0] == "directconnect" for c in calls), "directconnect calls: %s" % calls))
    yield "wireguard provisioning skips the Direct Connect checks", found + ([p.stdout[-3000:]] if found else [])

    for key, network in (("evpn_aws_infra_vpc_cidr", "10.100.0.0"), ("evpn_aws_workload_vpc_cidr", "10.200.0.0")):
        for prefix in (24, 23):
            cidr = "%s/%d" % (network, prefix)
            p, calls, _ = run(tmp, [], BASE, {
                "evpn_transport_type": "wireguard", "evpn_wireguard_port": 51820,
                "evpn_preflight_accept_internet_mode_limits": True, "evpn_aws_admin_cidr": "192.0.2.0/24",
                key: cidr}, args=["-i", inv], play=play)
            if prefix == 24:
                want = "%s (%s) must be an IPv4 network large enough for two /24 subnets" % (key, cidr)
                found = problems((p.returncode == 0 or want not in p.stdout, "did not fail with: " + want),
                                 (calls, "AWS calls: %s" % calls))
            else:
                found = problems(([c[:2] for c in calls] != [["ec2", "describe-images"]],
                                  "expected to reach the AMI lookup, AWS calls: %s" % calls))
            yield "provisioning with %s=%s" % (key, cidr), found + ([p.stdout[-3000:]] if found else [])


def teardown_job(tmp):
    """teardown-aws.yml deletes the project TGW's DX association in every transport mode."""
    p, calls, _ = run(tmp, [], project_assocs("associated"), {
        "evpn_transport_type": "wireguard",
        "evpn_aws_project_name": "ega-test", "evpn_aws_region": "us-west-2", **FAST},
        write=True, args=["-i", "localhost,", "-c", "local"], play=os.path.join(ANSIBLE, "playbooks", "teardown-aws.yml"))
    # The play then fails at the first amazon.aws module, which cannot reach AWS here.
    found = problems((mutations(calls) != ["delete-direct-connect-gateway-association"], "calls: %s" % mutations(calls)))
    yield "wireguard teardown deletes the project TGW's DX association", found + ([p.stdout[-3000:]] if found else [])


# What deploy renders for each transport, and the routes provisioning adds toward the on-premises network.
# (role, tasks of its main.yml run before rendering)
RENDER_STEPS = {"evpn_onprem_appliance": ["Run the on-prem appliance preflight before changing the appliance"],
                "evpn_aws_infra": ["Get TGW route table", "Associate the customer's Direct Connect gateway",
                                   "Route the on-premises VTEPs through the TGW",
                                   "Add TGW static routes for on-prem VTEPs",
                                   "Add on-prem VTEP routes to Infra RT via ENI"]}
DX_LINES = {
    "frr-onprem-appliance.conf.j2": [
        "ip route 10.100.0.0/16 10.99.0.1 eth1 onlink", "ip route 10.200.0.0/16 10.99.0.1 eth1 onlink",
        " neighbor 10.100.1.10 ebgp-multihop 255", " neighbor 10.100.1.10 update-source 10.44.44.1"],
    "nmstate.yml.j2": ["  - name: ega-vtep", "        - ip: 10.44.44.1"],
    "frr-infra-relay.conf.j2": [" neighbor 10.44.44.1 ebgp-multihop 255"]}
# For each VPC: look up the main table without routes shorter than the VPC prefix, then blackhole.
RULES = [{"ip-to": cidr, "priority": prio, "route-table": 254, "suppress-prefix-length": 15} if i % 2 == 0 else
         {"ip-to": cidr, "priority": prio, "action": "blackhole"}
         for i, (cidr, prio) in enumerate([("10.100.0.0/16", 3000), ("10.100.0.0/16", 3001),
                                           ("10.200.0.0/16", 3002), ("10.200.0.0/16", 3003)])]
# Only wireguard has the appliance and the relay peer with each other for IPv4 unicast: text in that block.
IPV4 = {"frr-onprem-appliance.conf.j2": " activate", "frr-infra-relay.conf.j2": " neighbor 10.44.44.1 "}
ROUTES = {"direct-connect": [["create-direct-connect-gateway-association", None, None, None],
                             ["create-route", "rtb-infra", "10.44.44.1/32", "tgw-0001"]],
          "aws_vpn": [["create-route", "rtb-infra", "10.44.44.1/32", "tgw-0001"]],
          "wireguard": [["create-transit-gateway-route", "tgw-rtb-0001", "10.44.44.1/32", "tgw-attach-infra"],
                        ["create-route", "rtb-infra", "10.44.44.1/32", "eni-0001"]]}


def ipv4(lines):
    """The lines of FRR config's IPv4 unicast address family."""
    block = lines[lines.index(" address-family ipv4 unicast"):] if " address-family ipv4 unicast" in lines else []
    return block[:block.index(" exit-address-family")] if block else []


def render_job(ttype, st=BASE, suffix=""):
    def job(tmp):
        p, calls, _ = run(tmp, RENDER_STEPS, st, {"ttype": ttype, "out": tmp}, write=True, play="render.yml")
        out = {}
        for t in DX_LINES:
            if os.path.exists(os.path.join(tmp, t)):
                with open(os.path.join(tmp, t)) as f:
                    out[t] = f.read().split("\n")

        def opt(c, *names):
            return next((c[c.index(o) + 1] for o in names if o in c), None)
        # (command, route table, destination, target) of each route created
        routes = [[c[1], opt(c, "--route-table-id", "--transit-gateway-route-table-id"),
                   opt(c, "--destination-cidr-block"), opt(c, "--transit-gateway-id", "--transit-gateway-attachment-id",
                                                           "--network-interface-id")]
                  for c in calls if c[1].startswith("create-")]
        dx = ttype == "direct-connect"
        rules = (yaml.safe_load("\n".join(out.get("nmstate.yml.j2", []))) or {}).get("route-rules", {}).get("config")
        # aws_vpn: only the routes (render.yml skips its templates, which need the VPN handoff).
        found = problems((p.returncode != 0, "rc=%d\n%s" % (p.returncode, p.stdout[-3000:])),
                         (routes != ROUTES[ttype], "routes: %s" % routes)) if ttype == "aws_vpn" else problems(
            (p.returncode != 0, "rc=%d\n%s" % (p.returncode, p.stdout[-3000:])),
            *[((line in out.get(t, [])) != dx, "%s: %s %r" % (t, "missing" if dx else "has", line))
              for t, lines in DX_LINES.items() for line in lines],
            *[(any(text in line for line in ipv4(out.get(t, []))) == dx, "%s: IPv4 unicast %s %r" % (
                t, "has" if dx else "lacks", text)) for t, text in IPV4.items()],
            ((rules == RULES) != dx, "nmstate route-rules: %s" % rules),
            (routes != ROUTES[ttype], "routes: %s" % routes))
        yield "%s renders and routes as expected%s" % (ttype, suffix), found
    return job


JOBS = [*[check_job(n, ["dx_preflight"], [fresh, m], x, w) for n, m, x, w in CASES],
        *[check_job(n, ["preflight"], [], x, w) for n, x, w in PREFLIGHT],
        *[check_job(n, ["dx_status"], [status_base, m], FAST, w) for n, m, w in STATUS],
        check_job("dx_status rejects a wildcard project name", ["dx_status"], [status_base],
                  dict(FAST, evpn_aws_project_name="ega-*"), "letters, digits"),
        # The health check runs dx_status by default for direct-connect, and makes no AWS call with telemetry off.
        check_job("health check reads AWS by default", ["health"],
                  [status_base, edit(("assocs", 0), associationState="disassociated")], dict(FAST),
                  COVER),
        *[check_job("health check reads AWS with telemetry " + value, ["health"],
                    [status_base, edit(("assocs", 0), associationState="disassociated")],
                    dict(FAST, evpn_direct_connect_health_check=value), COVER)
          for value in ("y", "t")],
        health_off_job,
        appliance_health_job,
        check_job("dx_status requires the DX gateway ID", ["dx_status"], [status_base], dict(FAST, dxgw=None), INPUTS),
        *[check_job("dx_status refuses " + k, ["dx_status"], [status_base], dict(FAST, **{k: v}),
                    "require local execution") for k, v in (("ansible_become", True), ("ansible_connection", "ssh"))],
        *[check_job(n, ["preflight"], [m], dict({"evpn_trunk_interface": "eth9"}, **(x[0] if x else {})), w, appliance=True)
          for n, m, w, *x in APPLIANCE],
        *[deploy_job(*d) for d in DEPLOY],
        provision_job,
        teardown_job,
        *[render_job(t) for t in ("direct-connect", "wireguard", "aws_vpn")],
        render_job("direct-connect", dict(copy.deepcopy(BASE), errors={"create-route": [
            ("RouteAlreadyExists", "The route identified by 10.44.44.1/32 already exists.")]}), " when rerun"),
        *LIFECYCLE]


def isolated(job):
    """Run a job in its own directory, holding the fake commands."""
    with tempfile.TemporaryDirectory() as tmp:
        for cmd in ("aws", "ip", "cat", "ping", "podman"):
            os.symlink(os.path.join(HERE, "run.py"), os.path.join(tmp, cmd))
        return list(job(tmp))


def main():
    failed = total = 0
    with ThreadPoolExecutor(max_workers=min(8, os.cpu_count() or 1)) as pool:
        for results in pool.map(isolated, JOBS):
            for name, found in results:
                total += 1
                failed += bool(found)
                print("%s %s%s" % ("FAIL" if found else "ok  ", name, "".join("\n  " + str(m) for m in found)),
                      flush=True)
    print("%d of %d cases failed" % (failed, total))
    return 1 if failed else 0


if __name__ == "__main__":
    NAME = os.path.basename(sys.argv[0])
    if NAME in ("ip", "cat"):
        sys.exit(fake_host(NAME, sys.argv[1:]))
    if NAME == "podman":
        sys.exit(fake_podman(sys.argv[1:]))
    if NAME == "ping":  # The health check's 1550-byte ping; its path is the e2e lane's to prove.
        print("3 packets transmitted, 3 received, 0% packet loss, time 2003ms")
        sys.exit(0)
    sys.exit(fake_aws(sys.argv[1:]) if NAME == "aws" else main())
