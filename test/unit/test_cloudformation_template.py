"""Render the evpn_aws_infra CloudFormation template offline and check its structure.

The role generates one stack template per run from the validated role inputs
(ansible/roles/evpn_aws_infra/templates/stack.yml.j2). Live AWS validates the
rest; this keeps the generator honest without any credentials: every context
the role supports must render to parseable YAML with the expected resource
set, the pinned VPN tunnel options and the transport-selected topology.
"""

import unittest
from pathlib import Path

try:
    import jinja2
    import yaml
except ImportError:  # pragma: no cover - the CI image always has both
    jinja2 = None
    yaml = None

TEMPLATE = Path(__file__).resolve().parents[2] / "ansible/roles/evpn_aws_infra/templates/stack.yml.j2"

PINNED_TUNNEL_OPTIONS = {
    "IKEVersions": [{"Value": "ikev2"}],
    "Phase1EncryptionAlgorithms": [{"Value": "AES256-GCM-16"}],
    "Phase1IntegrityAlgorithms": [{"Value": "SHA2-256"}],
    "Phase1DHGroupNumbers": [{"Value": 14}],
    "Phase2EncryptionAlgorithms": [{"Value": "AES256-GCM-16"}],
    "Phase2IntegrityAlgorithms": [{"Value": "SHA2-256"}],
    "Phase2DHGroupNumbers": [{"Value": 14}],
    "Phase1LifetimeSeconds": 28800,
    "Phase2LifetimeSeconds": 3600,
    "RekeyMarginTimeSeconds": 270,
    "RekeyFuzzPercentage": 100,
    "DPDTimeoutSeconds": 40,
    "DPDTimeoutAction": "clear",
    "StartupAction": "add",
}

BASE_CONTEXT = {
    "evpn_aws_project_name": "ega-unit",
    "evpn_aws_infra_vpc_cidr": "10.100.0.0/16",
    "evpn_aws_workload_vpc_cidr": "10.200.0.0/16",
    "_evpn_aws_infra_infra_subnet_cidr": "10.100.0.0/24",
    "_evpn_aws_infra_workload_subnet_cidr": "10.200.0.0/24",
    "_evpn_aws_infra_ami_id": "ami-00000000000000001",
    "_evpn_aws_infra_admin_cidrs": ["198.51.100.7/32"],
    "evpn_aws_instance_type": "t3.small",
    "evpn_aws_ssh_key_name": "ega-unit-key",
}

WIREGUARD_CONTEXT = dict(
    BASE_CONTEXT,
    evpn_transport_type="wireguard",
    evpn_wireguard_port=51820,
    _evpn_aws_infra_onprem_prefixes=["10.44.44.1/32"],
    _evpn_aws_infra_sg_fabric_cidrs=["10.100.0.0/16", "10.200.0.0/16", "10.44.44.1/32"],
)

VPN_APPLIANCES = [
    {
        "customer_gateway_ip": "52.95.100.10",  # public-safe: ok — synthetic fixture, not a real endpoint
        "customer_gateway_asn": 65044,
        "tunnel_inside_cidrs": ["169.254.20.0/30", "169.254.20.4/30"],
    },
    {
        "customer_gateway_ip": "52.95.100.11",  # public-safe: ok — synthetic fixture, not a real endpoint
        "customer_gateway_asn": 65045,
        "tunnel_inside_cidrs": ["169.254.21.0/30", "169.254.21.4/30"],
    },
]

VPN_CONTEXT = dict(
    BASE_CONTEXT,
    evpn_transport_type="aws_vpn",
    _evpn_aws_infra_onprem_prefixes=["10.44.44.1/32", "10.44.45.1/32"],
    _evpn_aws_infra_sg_fabric_cidrs=["10.100.0.0/16", "10.200.0.0/16", "10.44.44.1/32", "10.44.45.1/32"],
    _evpn_aws_infra_vpn_appliances=VPN_APPLIANCES,
)

SHARED_RESOURCES = {
    "InfraVpc", "InfraSubnet", "InfraIgw", "InfraIgwAttachment", "InfraRouteTable",
    "InfraSubnetAssociation", "InfraDefaultRoute", "InfraToWorkloadRoute",
    "WorkloadVpc", "WorkloadSubnet", "WorkloadIgw", "WorkloadIgwAttachment",
    "WorkloadRouteTable", "WorkloadSubnetAssociation", "WorkloadDefaultRoute",
    "WorkloadToInfraRoute", "Tgw", "InfraTgwAttachment", "WorkloadTgwAttachment",
    "InfraRouterSg", "WorkloadRouterSg", "InfraRouter", "WorkloadRouter",
}


class _CfnLoader(yaml.SafeLoader):
    """Parse CloudFormation short-form intrinsic tags as their scalar content."""


def _cfn_tag(loader, tag_suffix, node):
    if isinstance(node, yaml.ScalarNode):
        return loader.construct_scalar(node)
    if isinstance(node, yaml.SequenceNode):
        return loader.construct_sequence(node)
    if isinstance(node, yaml.MappingNode):
        return loader.construct_mapping(node)
    return None


_CfnLoader.add_multi_constructor("!", _cfn_tag)


def render(context):
    env = jinja2.Environment(
        loader=jinja2.FileSystemLoader(str(TEMPLATE.parent)),
        keep_trailing_newline=True,
        undefined=jinja2.StrictUndefined,
    )
    return env.get_template(TEMPLATE.name).render(**context)


def parse(text):
    return yaml.load(text, Loader=_CfnLoader)  # noqa: S506 - fixture template, not external input


@unittest.skipIf(jinja2 is None or yaml is None, "jinja2/yaml not installed")
class WireguardTemplate(unittest.TestCase):
    def setUp(self):
        self.doc = parse(render(WIREGUARD_CONTEXT))
        self.resources = self.doc["Resources"]

    def test_resource_set(self):
        self.assertEqual(
            SHARED_RESOURCES
            | {
                "TgwRouteTable", "InfraTgwRtAssociation", "WorkloadTgwRtAssociation",
                "InfraTgwRtPropagation", "WorkloadTgwRtPropagation", "TgwOnpremRoute1",
                "WorkloadOnpremRoute1", "InfraOnpremRoute1",
            },
            set(self.resources),
        )

    def test_tgw_owns_its_route_table(self):
        self.assertEqual(self.resources["Tgw"]["Properties"]["DefaultRouteTableAssociation"], "disable")
        self.assertEqual(self.resources["Tgw"]["Properties"]["DefaultRouteTablePropagation"], "disable")
        self.assertEqual(self.resources["TgwOnpremRoute1"]["Properties"]["DestinationCidrBlock"], "10.44.44.1/32")
        self.assertEqual(self.resources["TgwOnpremRoute1"]["Properties"]["TransitGatewayAttachmentId"], "InfraTgwAttachment")
        self.assertEqual(self.resources["TgwOnpremRoute1"]["Properties"]["TransitGatewayRouteTableId"], "TgwRouteTable")

    def test_onprem_routes_by_transport(self):
        # WireGuard reaches the on-premises VTEPs through the infra router; the
        # instance is the route target because its primary ENI is not referenceable.
        self.assertEqual(self.resources["InfraOnpremRoute1"]["Properties"]["InstanceId"], "InfraRouter")
        self.assertEqual(self.resources["WorkloadOnpremRoute1"]["Properties"]["TransitGatewayId"], "Tgw")

    def test_security_group_ingress(self):
        ingress = self.resources["InfraRouterSg"]["Properties"]["SecurityGroupIngress"]
        self.assertIn({"IpProtocol": "udp", "FromPort": 51820, "ToPort": 51820, "CidrIp": "198.51.100.7/32"}, ingress)
        fabric = [r for r in ingress if r["IpProtocol"] == "-1"]
        self.assertEqual({r["CidrIp"] for r in fabric}, {"10.100.0.0/16", "10.200.0.0/16", "10.44.44.1/32"})
        workload = self.resources["WorkloadRouterSg"]["Properties"]["SecurityGroupIngress"]
        self.assertFalse([r for r in workload if r["IpProtocol"] == "udp"])

    def test_multiple_admin_cidrs_render_one_entry_each(self):
        doc = parse(render(dict(WIREGUARD_CONTEXT, _evpn_aws_infra_admin_cidrs=["198.51.100.7/32", "203.0.113.8/32"])))
        resources = doc["Resources"]
        for sg in ("InfraRouterSg", "WorkloadRouterSg"):
            ssh = [r for r in resources[sg]["Properties"]["SecurityGroupIngress"]
                   if r["IpProtocol"] == "tcp" and r["FromPort"] == 22]
            self.assertEqual({r["CidrIp"] for r in ssh}, {"198.51.100.7/32", "203.0.113.8/32"})
        udp = [r for r in resources["InfraRouterSg"]["Properties"]["SecurityGroupIngress"]
               if r["IpProtocol"] == "udp"]
        self.assertEqual({r["CidrIp"] for r in udp}, {"198.51.100.7/32", "203.0.113.8/32"})

    def test_outputs(self):
        outputs = self.doc["Outputs"]
        self.assertIn("TgwRouteTableId", outputs)
        self.assertNotIn("VpnConnectionId1", outputs)

    def test_no_secret_material(self):
        self.assertNotIn("PreSharedKey", render(WIREGUARD_CONTEXT))

    def test_retain_mode_marks_every_resource(self):
        context = dict(WIREGUARD_CONTEXT, _evpn_aws_infra_stack_retain=True)
        doc = parse(render(context))
        self.assertEqual(set(doc["Resources"]), set(parse(render(WIREGUARD_CONTEXT))["Resources"]))
        for logical, resource in doc["Resources"].items():
            self.assertEqual(resource.get("DeletionPolicy"), "Retain", logical)

    def test_default_mode_retains_nothing(self):
        for context in (WIREGUARD_CONTEXT, VPN_CONTEXT):
            doc = parse(render(context))
            for logical, resource in doc["Resources"].items():
                self.assertNotIn("DeletionPolicy", resource, logical)


@unittest.skipIf(jinja2 is None or yaml is None, "jinja2/yaml not installed")
class VpnTemplate(unittest.TestCase):
    def setUp(self):
        self.doc = parse(render(VPN_CONTEXT))
        self.resources = self.doc["Resources"]

    def test_resource_set(self):
        self.assertEqual(
            SHARED_RESOURCES
            | {
                "Cgw1", "Cgw2", "Vpn1", "Vpn2",
                "WorkloadOnpremRoute1", "WorkloadOnpremRoute2",
                "InfraOnpremRoute1", "InfraOnpremRoute2",
            },
            set(self.resources),
        )
        self.assertNotIn("TgwRouteTable", self.resources)

    def test_tgw_keeps_default_association(self):
        # The service-created VPN attachment cannot be referenced in a template,
        # so the AWS-managed default route table must associate and propagate it.
        self.assertEqual(self.resources["Tgw"]["Properties"]["DefaultRouteTableAssociation"], "enable")
        self.assertEqual(self.resources["Tgw"]["Properties"]["DefaultRouteTablePropagation"], "enable")

    def test_customer_gateways(self):
        for i, appliance in enumerate(VPN_APPLIANCES, start=1):
            props = self.resources[f"Cgw{i}"]["Properties"]
            self.assertEqual(props["Type"], "ipsec.1")
            self.assertEqual(props["BgpAsn"], appliance["customer_gateway_asn"])
            self.assertEqual(props["IpAddress"], appliance["customer_gateway_ip"])
            self.assertEqual(props["DeviceName"], f"ega-unit-cgw-{appliance['customer_gateway_ip']}")

    def test_vpn_connections(self):
        for i, appliance in enumerate(VPN_APPLIANCES, start=1):
            props = self.resources[f"Vpn{i}"]["Properties"]
            self.assertEqual(props["Type"], "ipsec.1")
            self.assertEqual(props["CustomerGatewayId"], f"Cgw{i}")
            self.assertEqual(props["TransitGatewayId"], "Tgw")
            self.assertIs(props["StaticRoutesOnly"], False)
            self.assertEqual(props["Tags"][0], {"Key": "Name", "Value": f"ega-unit-vpn-{appliance['customer_gateway_ip']}"})
            tunnels = props["VpnTunnelOptionsSpecifications"]
            self.assertEqual([t["TunnelInsideCidr"] for t in tunnels], appliance["tunnel_inside_cidrs"])
            for tunnel in tunnels:
                pinned = {k: v for k, v in tunnel.items() if k in PINNED_TUNNEL_OPTIONS}
                self.assertEqual(pinned, PINNED_TUNNEL_OPTIONS)

    def test_onprem_routes_target_the_tgw(self):
        for i in (1, 2):
            self.assertEqual(self.resources[f"InfraOnpremRoute{i}"]["Properties"]["TransitGatewayId"], "Tgw")
            self.assertNotIn("InstanceId", self.resources[f"InfraOnpremRoute{i}"]["Properties"])

    def test_outputs(self):
        outputs = self.doc["Outputs"]
        self.assertEqual(outputs["VpnConnectionId1"]["Value"], "Vpn1")
        self.assertEqual(outputs["VpnConnectionId2"]["Value"], "Vpn2")
        self.assertNotIn("TgwRouteTableId", outputs)


@unittest.skipIf(jinja2 is None or yaml is None, "jinja2/yaml not installed")
class ExtendedAsnTemplate(unittest.TestCase):
    def test_extended_asn_uses_bgp_asn_extended(self):
        context = dict(VPN_CONTEXT)
        appliances = [dict(VPN_APPLIANCES[0], customer_gateway_asn=4200000001)]
        context["_evpn_aws_infra_vpn_appliances"] = appliances
        doc = parse(render(context))
        props = doc["Resources"]["Cgw1"]["Properties"]
        self.assertEqual(props["BgpAsnExtended"], 4200000001)
        self.assertNotIn("BgpAsn", props)


if __name__ == "__main__":
    unittest.main()
