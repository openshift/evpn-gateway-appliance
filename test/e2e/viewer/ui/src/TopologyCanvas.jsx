// The topology canvas: PatternFly react-topology rendering the lane's nodes,
// physical links, BGP sessions and the VXLAN overlay, live-colored by the
// folded event stream state.

import React from 'react';
import { observer } from 'mobx-react';
import { action } from 'mobx';
import {
  Visualization,
  VisualizationProvider,
  VisualizationSurface,
  TopologyView,
  TopologyControlBar,
  GraphComponent,
  DefaultGroup,
  DefaultNode,
  DefaultEdge,
  Decorator,
  TopologyQuadrant,
  getDefaultShapeDecoratorCenter,
  createTopologyControlButtons,
  defaultControlButtonsOptions,
  ModelKind,
  NodeShape,
  NodeStatus,
  EdgeStyle,
  EdgeAnimationSpeed,
  SELECTION_EVENT,
  useSelection,
  useVisualizationController,
} from '@patternfly/react-topology';
import {
  ServerIcon,
  RouteIcon,
  ClusterIcon,
  NetworkIcon,
  InfrastructureIcon,
  ModuleIcon,
  SatelliteDishIcon,
} from '@patternfly/react-icons';

const NODE_SIZE = 66;

// Map folded status to the react-topology status icon.
function pfStatus(status) {
  switch (status) {
    case 'up':
      return NodeStatus.success;
    case 'down':
      return NodeStatus.danger;
    case 'recovering':
    case 'degraded':
      return NodeStatus.warning;
    case 'provisioning':
      return NodeStatus.info;
    default:
      return NodeStatus.default;
  }
}

const RoleIcons = {
  edge: NetworkIcon,
  vtep: ServerIcon,
  relay: RouteIcon,
  transport: InfrastructureIcon,
  bridge: ModuleIcon,
  speaker: SatelliteDishIcon,
  workload: ClusterIcon,
};

const DfBadge = ({ element }) => (
  <Decorator
    x={getDefaultShapeDecoratorCenter(TopologyQuadrant.upperRight, element).x}
    y={getDefaultShapeDecoratorCenter(TopologyQuadrant.upperRight, element).y}
    radius={13}
    showBackground
    className="ega-badge ega-badge-df"
    icon={<span className="ega-badge-icon">DF</span>}
    ariaLabel="Designated Forwarder for the Ethernet Segment"
  />
);

const CrashBadge = ({ element }) => (
  <Decorator
    x={getDefaultShapeDecoratorCenter(TopologyQuadrant.lowerRight, element).x}
    y={getDefaultShapeDecoratorCenter(TopologyQuadrant.lowerRight, element).y}
    radius={13}
    showBackground
    className="ega-badge ega-badge-crash"
    icon={<span className="ega-badge-icon">✖</span>}
    ariaLabel="FRR crashed"
  />
);

// Custom node: DefaultNode + role icon + status colors + DF/crash badges.
// observer: these render inside the controller's surface (not as React
// children), so they must observe the mobx element data themselves.
// useSelection (controlled) wires click-to-select through the SELECTION_EVENT.
const EgaNode = observer(({ element }) => {
  const data = element.getData() ?? {};
  const status = data.status ?? 'unknown';
  const badges = data.badges ?? {};
  const RoleIcon = RoleIcons[data.role] ?? ServerIcon;
  const [, onSelect] = useSelection({ controlled: true });

  return (
    <g className={`ega-node ega-status-${status}`} onClick={onSelect}>
      <DefaultNode element={element} showStatusDecorator className={`ega-node-shape ega-${data.role}`}>
        <g transform={`translate(${NODE_SIZE / 2 - 14}, ${NODE_SIZE / 2 - 14})`}>
          <RoleIcon style={{ color: '#e0e0e0' }} width={28} height={28} />
        </g>
        {badges.df && <DfBadge element={element} />}
        {badges.crash && <CrashBadge element={element} />}
      </DefaultNode>
    </g>
  );
});

// Custom edge: style by kind (physical solid, session dashed, overlay thick
// dashed + animated) and color by the state of the nodes it touches.
const EgaEdge = observer(({ element }) => {
  const data = element.getData() ?? {};
  const cls = `ega-edge ega-edge-${data.kind ?? 'physical'}`;
  const stateCls = data.status === 'down' ? ' ega-edge-down' : data.status === 'degraded' ? ' ega-edge-degraded' : data.status === 'active' ? ' ega-edge-active' : '';
  const [, onSelect] = useSelection({ controlled: true });
  return (
    <g className={cls + stateCls} onClick={onSelect}>
      <DefaultEdge element={element} />
    </g>
  );
});

const componentFactory = (kind, type) => {
  switch (type) {
    case 'group':
      return DefaultGroup;
    default:
      switch (kind) {
        case ModelKind.graph:
          return GraphComponent;
        case ModelKind.node:
          return EgaNode;
        case ModelKind.edge:
          return EgaEdge;
        default:
          return undefined;
      }
  }
};

function edgeModelStyle(kind) {
  switch (kind) {
    case 'session':
      return EdgeStyle.dashedMd;
    case 'overlay':
      return EdgeStyle.dashedLg;
    default:
      return EdgeStyle.default;
  }
}

function buildModel(topology) {
  const groupChildren = {};
  for (const g of topology.groups ?? []) groupChildren[g.id] = [];

  const nodes = topology.nodes.map((n) => {
    if (n.group && groupChildren[n.group]) groupChildren[n.group].push(n.id);
    return {
      id: n.id,
      type: 'node',
      label: n.label,
      x: n.x,
      y: n.y,
      width: NODE_SIZE,
      height: NODE_SIZE,
      shape: NodeShape.rect,
      status: NodeStatus.default,
      data: { role: n.role, status: 'unknown', badges: {}, detail: n.detail },
    };
  });

  const edges = topology.links.map((l) => ({
    id: `edge-${l.id}`,
    type: 'edge',
    source: l.source,
    target: l.target,
    edgeStyle: edgeModelStyle(l.kind),
    label: l.kind === 'overlay' ? 'VXLAN' : undefined,
    data: { kind: l.kind, status: 'up' },
  }));

  const groups = (topology.groups ?? []).map((g) => ({
    id: g.id,
    type: 'group',
    group: true,
    label: g.label,
    children: groupChildren[g.id] ?? [],
    style: { padding: 30 },
  }));

  return {
    graph: { id: 'ega-graph', type: 'graph' },
    nodes: [...groups, ...nodes],
    edges,
  };
}

const TopologyCanvasInner = ({ topology, state, onSelect, selectedId }) => {
  const controller = useVisualizationController();

  // Selection wiring.
  React.useEffect(() => {
    const handler = (ids) => onSelect(ids?.[0] ?? null);
    controller.addEventListener(SELECTION_EVENT, handler);
    return () => controller.removeEventListener(SELECTION_EVENT, handler);
  }, [controller, onSelect]);

  // Reflect folded state into the graph (mobx actions trigger re-render).
  React.useEffect(() => {
    for (const n of topology.nodes) {
      const el = controller.getElementById(n.id);
      if (!el) continue;
      const status = state.nodeStatus[n.id] ?? 'unknown';
      el.setNodeStatus(pfStatus(status));
      el.setData({ ...el.getData(), status, badges: state.badges[n.id] ?? {} });
    }
    for (const l of topology.links) {
      const el = controller.getElementById(`edge-${l.id}`);
      if (!el) continue;
      if (l.kind === 'overlay') {
        el.setEdgeAnimationSpeed(state.overlayActive ? EdgeAnimationSpeed.medium : EdgeAnimationSpeed.none);
        el.setData({ ...el.getData(), status: state.overlayActive ? 'active' : 'up' });
      } else {
        // A link is as unhealthy as its worst endpoint.
        const s = state.edgeStatus[l.source];
        const t = state.edgeStatus[l.target];
        const status = s === 'down' || t === 'down' ? 'down' : s === 'degraded' || t === 'degraded' ? 'degraded' : 'up';
        el.setData({ ...el.getData(), status });
      }
    }
  }, [state, topology, controller]);

  return (
    <TopologyView
      controlBar={
        <TopologyControlBar
          controlButtons={createTopologyControlButtons({
            ...defaultControlButtonsOptions,
            zoomInCallback: action(() => controller.getGraph().scaleBy(4 / 3)),
            zoomOutCallback: action(() => controller.getGraph().scaleBy(0.75)),
            fitToScreenCallback: action(() => controller.getGraph().fit(60)),
            resetViewCallback: action(() => controller.getGraph().reset()),
          })}
        />
      }
    >
      <VisualizationSurface state={{ selectedIds: selectedId ? [selectedId] : [] }} />
    </TopologyView>
  );
};

export const TopologyCanvas = ({ topology, state, onSelect, selectedId }) => {
  // One controller per topology; rebuilt whenever the topology changes.
  const controller = React.useMemo(() => {
    const c = new Visualization();
    c.registerComponentFactory(componentFactory);
    c.fromModel(buildModel(topology), false);
    return c;
  }, [topology]);

  return (
    <VisualizationProvider controller={controller}>
      <TopologyCanvasInner topology={topology} state={state} onSelect={onSelect} selectedId={selectedId} />
    </VisualizationProvider>
  );
};
