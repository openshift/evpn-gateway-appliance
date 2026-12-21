// A newbie-friendly glossary of the EVPN/VXLAN/BGP concepts the multihoming
// lane exercises. Written for someone seeing the lane for the first time.

import React from 'react';

const TERMS = [
  [
    'VTEP (VXLAN Tunnel Endpoint)',
    'A node that encapsulates Ethernet frames into VXLAN packets and back. The appliances are the on-prem VTEPs; the frr-k8s speakers are the cloud VTEPs.',
  ],
  [
    'Ethernet Segment (ES / ESI)',
    'A link aggregation group that spans multiple VTEPs. Both appliances share one ESI, so the edge host sees one LACP bundle while traffic can use either appliance.',
  ],
  [
    'Designated Forwarder (DF)',
    'Per VLAN, exactly one VTEP in an Ethernet Segment forwards BUM traffic (broadcast/unknown-unicast/multicast) to avoid duplicates. When a member fails, the surviving one must win DF election.',
  ],
  [
    'Type-1 / Type-2 / Type-4 EVPN routes',
    'EVPN control-plane advertisements over BGP: Type-1 (Ethernet A-D) announces ES membership, Type-2 carries MAC/IP reachability, Type-4 drives DF election.',
  ],
  [
    'BFD (Bidirectional Forwarding Detection)',
    'Fast liveness detection between BGP peers. When a relay is disconnected, appliances and speakers detect it via BFD within milliseconds and converge on the surviving relay.',
  ],
  [
    'Anycast SVI MAC',
    'Both appliances use the same MAC on the stretched gateway interface, so traffic works regardless of which appliance is active.',
  ],
  [
    'protodown',
    "FRR deliberately puts the access bond in a protocol-down state after uplink loss so the edge host steers traffic away, instead of silently blackholing it.",
  ],
  [
    'LACP',
    'Link Aggregation Control Protocol. The edge host negotiates one bundle over the two physical links, one to each appliance.',
  ],
];

export const GlossaryPanel = () => (
  <div style={{ padding: '12px 16px', overflowY: 'auto' }}>
    <dl className="ega-glossary">
      {TERMS.map(([term, def]) => (
        <React.Fragment key={term}>
          <dt>{term}</dt>
          <dd>{def}</dd>
        </React.Fragment>
      ))}
    </dl>
  </div>
);
