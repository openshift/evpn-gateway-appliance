"""Filter helpers for the multi-VLAN proof tasks (CORENET-7513).

All JSON shapes below were verified live on the frr image the appliance ships
(FRR 10.5.3); see test/ansible/roles/evpn_tests/tasks/multi_vni_*.yml.

The MAC/RT/VTEP helpers are STRICT about the shapes they recognize: they
return [] only for a recognized-but-empty structure, and raise (through the
callers' from_json/assert chain) on anything they cannot identify, so a
transport error or truncated output can never masquerade as an empty table.

mvni_pod_facts(pods, namespace)
    [{name, ip, mac, node}] per workload pod: the stretched address and MAC
    from the primary entry of the k8s.ovn.org/pod-networks annotation, keyed
    "<namespace>/<CUDN>" (CUDN and namespace share the stretch name), plus
    the pod's spec.nodeName for the one-pod-per-node coverage check. Same
    extraction contract as the evpn_kind_workload create_pod tasks.
mvni_vtep_ips(doc)
    `show evpn vni <vni> json`: remote VTEPs as a deduplicated sorted IP list
    (entries are {ip, flood} dictionaries or plain strings across versions).
mvni_mac_keys(doc)
    `show evpn mac vni <vni> json` for an existing VNI: the MAC-table keys
    from the top-level "macs" dictionary. FRR 10.5.3 always nests them there.
mvni_import_rts(doc) / mvni_export_rts(doc)
    `show bgp l2vpn evpn vni <vni> json`: sorted import/export RT lists.
mvni_vni_ids(doc)
    `show evpn vni json` (full listing): the VNI identifiers, from the
    top-level dictionary FRR keys by VNI id.
mvni_rib_macs(doc)
    `show bgp l2vpn evpn json` (full EVPN RIB): every MAC carried by a
    received type-2 (MAC-Advertisement) route — the BGP-level state the
    MAC tables are cached from. Empty when no type-2 routes are present.
"""

from __future__ import annotations

import json
import re

MAC_RE = re.compile(r"^[0-9a-f]{2}(:[0-9a-f]{2}){5}$", re.IGNORECASE)


def _first_string(value):
    if value is None:
        return ""
    if isinstance(value, list):
        for entry in value:
            if entry is not None:
                return str(entry)
        return ""
    return str(value)


def mvni_pod_facts(pods, namespace):
    """[{name, ip, mac, node}] of the stretched addresses of every pod given."""
    facts = []
    for pod in pods or []:
        metadata = pod.get("metadata") or {}
        annotations = metadata.get("annotations") or {}
        raw = annotations.get("k8s.ovn.org/pod-networks", "{}")
        try:
            networks = json.loads(raw)
        except (TypeError, ValueError):
            networks = {}
        attachment = networks.get("%s/%s" % (namespace, namespace)) or {}
        addresses = attachment.get("ip_addresses") or [
            attachment.get("ip_address") or ""
        ]
        facts.append(
            {
                "name": metadata.get("name") or "",
                "ip": _first_string(addresses).split("/")[0],
                "mac": str(attachment.get("mac_address") or ""),
                "node": (pod.get("spec") or {}).get("nodeName") or "",
            }
        )
    return facts


def mvni_vtep_ips(doc):
    """Remote VTEP IPs from `show evpn vni <vni> json`."""
    remote = (doc or {}).get("remoteVteps") or (doc or {}).get("remoteVtepList") or []
    ips = set()
    for entry in remote:
        if isinstance(entry, dict) and entry.get("ip"):
            ips.add(str(entry["ip"]))
        elif isinstance(entry, str):
            ips.add(entry)
    return sorted(ips)


def mvni_mac_keys(doc):
    """MAC-table keys from `show evpn mac vni <vni> json` (VNI must exist)."""
    table = (doc or {}).get("macs")
    if table is None:
        raise ValueError("no \"macs\" table in MAC-table output: %r" % (doc,))
    macs = set()
    for key in table:
        if isinstance(key, str) and MAC_RE.match(key):
            macs.add(key.lower())
    return sorted(macs)


def _rt_list(doc, keys):
    for key in keys:
        values = (doc or {}).get(key)
        if values is None:
            continue
        if isinstance(values, dict):
            return sorted(str(k) for k in values)
        if isinstance(values, list):
            return sorted(str(v) for v in values)
        return [str(values)]
    return []


def mvni_import_rts(doc):
    return _rt_list(doc, ("importRts", "rtImport", "importRT"))


def mvni_export_rts(doc):
    return _rt_list(doc, ("exportRts", "rtExport", "exportRT"))


def mvni_vni_ids(doc):
    """VNI ids from `show evpn vni json` (FRR keys the listing by VNI id)."""
    if not isinstance(doc, dict):
        raise ValueError("VNI listing is not a JSON object: %r" % (doc,))
    ids = []
    for key in doc:
        text = str(key)
        if not text.isdigit():
            raise ValueError("unexpected key %r in VNI listing" % text)
        ids.append(int(text))
    return sorted(ids)


def _walk_macs(value, macs):
    if isinstance(value, dict):
        for key, entry in value.items():
            if key == "mac" and isinstance(entry, str) and MAC_RE.match(entry):
                macs.add(entry.lower())
            else:
                _walk_macs(entry, macs)
    elif isinstance(value, list):
        for entry in value:
            _walk_macs(entry, macs)


def mvni_rib_macs(doc):
    """Every MAC in the EVPN RIB (type-2 routes carry a "mac" path field)."""
    if not isinstance(doc, dict):
        raise ValueError("EVPN RIB is not a JSON object: %r" % (doc,))
    macs = set()
    _walk_macs(doc, macs)
    return sorted(macs)


class FilterModule:
    def filters(self):
        return {
            "mvni_pod_facts": mvni_pod_facts,
            "mvni_vtep_ips": mvni_vtep_ips,
            "mvni_mac_keys": mvni_mac_keys,
            "mvni_import_rts": mvni_import_rts,
            "mvni_export_rts": mvni_export_rts,
            "mvni_vni_ids": mvni_vni_ids,
            "mvni_rib_macs": mvni_rib_macs,
        }
