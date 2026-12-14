"""Test helpers for the multi-VLAN proof tasks (CORENET-7513).

Every test is STRICT and fail-closed: True only when the query result is a
dictionary carrying an explicit rc == 0, its stdout parses as a JSON object
with a shape FRR 10.5.3 actually produces for that query, and the asserted
absence holds in that parsed state. Anything else — a missing rc (never
defaulted to success), a nonzero rc, a parse error, or a recognized-but-
unrelated shape — returns False, so an `until` poll keeps waiting and the
failure surfaces as a timeout, never as a false "withdrawn" (PR review:
prove withdrawal only from a successful, valid query).

The parsers are shared with the filter module (the same shapes the
MAC-table checks use), so a shape change in FRR breaks loudly everywhere
at once instead of quietly passing one check.

mvni_table_dropped(result, macs)
    `show evpn mac vni <vni> json`: True when none of the given MACs are
    table keys. Recognized: {"macs": {...}} for an existing VNI, and the
    empty object {} — vtysh's verified answer for a VNI with no table.
mvni_vni_absent(result, vni)
    `show evpn vni json` (full listing): True when the VNI is not in the
    listing — the terminal state once the CUDN's network is deleted and
    the VNI torn down on the queried router.
mvni_rib_dropped(result, macs)
    `show bgp l2vpn evpn json` (full EVPN RIB): True when none of the given
    MACs are carried by any received route — the BGP-level type-2
    withdrawal the MAC tables only cache.
"""

from __future__ import annotations

import json

try:
    from ansible_collections.network.evpn_gateway_test.plugins.filter.multi_vni import (
        mvni_mac_keys,
        mvni_rib_macs,
        mvni_vni_ids,
    )
except ImportError:  # pragma: no cover - outside a collection run
    mvni_mac_keys = mvni_rib_macs = mvni_vni_ids = None


def _success_doc(value):
    """(True, parsed) only for an explicit rc-0 result with a JSON object."""
    if not isinstance(value, dict):
        return False, None
    if value.get("rc") != 0:  # a missing rc is not success
        return False, None
    try:
        doc = json.loads(value.get("stdout") or "")
    except (TypeError, ValueError):
        return False, None  # a parse error keeps the poll going
    if not isinstance(doc, dict):
        return False, None
    return True, doc


def _shared_parsers():
    if mvni_mac_keys is None:
        raise RuntimeError("multi_vni test plugins need their collection's filter module")
    return mvni_mac_keys, mvni_rib_macs, mvni_vni_ids


def mvni_table_dropped(value, macs):
    _mac_keys, _, _ = _shared_parsers()
    ok, doc = _success_doc(value)
    if not ok:
        return False
    if doc == {}:
        # vtysh answers {} for a VNI with no MAC table (verified live): no
        # table certainly holds none of the MACs.
        return True
    try:
        keys = _mac_keys(doc)
    except ValueError:
        return False  # an unrecognized shape is not an empty table
    return not {str(m).lower() for m in macs} & set(keys)


def mvni_vni_absent(value, vni):
    _, _, _vni_ids = _shared_parsers()
    ok, doc = _success_doc(value)
    if not ok:
        return False
    try:
        return int(vni) not in _vni_ids(doc)
    except ValueError:
        return False  # an unrecognized listing is not an absent VNI


def mvni_rib_dropped(value, macs):
    _, _rib_macs, _ = _shared_parsers()
    ok, doc = _success_doc(value)
    if not ok:
        return False
    try:
        rib = _rib_macs(doc)
    except ValueError:
        return False  # an unrecognized RIB is not a withdrawn route
    return not {str(m).lower() for m in macs} & set(rib)


class TestModule:
    def tests(self):
        return {
            "mvni_table_dropped": mvni_table_dropped,
            "mvni_vni_absent": mvni_vni_absent,
            "mvni_rib_dropped": mvni_rib_dropped,
        }
