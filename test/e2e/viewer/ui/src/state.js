// Client-side fold of the event/action stream into view state.
// Designed so the whole run can be replayed from scratch (seek): the state is a
// pure left fold over the messages the server emits.

export function createInitialState(topology) {
  const nodeStatus = {};
  for (const n of topology.nodes) nodeStatus[n.id] = 'unknown';

  // linkId -> endpoints, to derive per-link status from the node states.
  const linksByNode = {};
  for (const l of topology.links) {
    linksByNode[l.source] = [...(linksByNode[l.source] ?? []), l.id];
    linksByNode[l.target] = [...(linksByNode[l.target] ?? []), l.id];
  }

  return {
    nodeStatus,
    badges: {}, // nodeId -> { df: bool, crash: bool }
    edgeStatus: {}, // nodeId -> status of links touching the node
    linkStates: {}, // linkId -> derived status ('up' | 'down' | 'degraded' | 'active')
    history: {}, // nodeId -> [{status, task, index}] status timeline
    edgeHistory: {}, // linkId -> [{status, task, index}]
    overlayActive: false,
    events: [], // raw events for the feed/ribbon (tail-capped)
    phases: [], // play boundaries: { name, startIndex }
    linksByNode,
    links: topology.links,
    cursor: 0,
    count: 0,
    done: false,
  };
}

// A link is as unhealthy as its worst endpoint; the overlay reflects the
// active-traffic flag. Same rule the canvas uses.
function deriveLinkStatus(link, edgeStatus, overlayActive) {
  if (link.kind === 'overlay') return overlayActive ? 'active' : 'up';
  const s = edgeStatus[link.source];
  const t = edgeStatus[link.target];
  if (s === 'down' || t === 'down') return 'down';
  if (s === 'degraded' || t === 'degraded') return 'degraded';
  return 'up';
}

export function applyEvent(state, msg, topology) {
  const { index, event, actions } = msg;
  const s = { ...state, cursor: index + 1 };
  const nodeStatus = { ...s.nodeStatus };
  const badges = { ...s.badges };
  const edgeStatus = { ...s.edgeStatus };
  const linkStates = { ...s.linkStates };
  const history = { ...s.history };
  const edgeHistory = { ...s.edgeHistory };
  let overlayActive = s.overlayActive;
  const touchedLinks = new Set();

  const recordNode = (id, status, task) => {
    if (nodeStatus[id] === status) return;
    nodeStatus[id] = status;
    history[id] = [...(history[id] ?? []), { status, task, index }];
    if (status !== 'provisioning' && status !== 'unknown') edgeStatus[id] = status;
    for (const lid of s.linksByNode[id] ?? []) touchedLinks.add(lid);
  };

  for (const a of actions ?? []) {
    if (a.type === 'node') {
      recordNode(a.id, a.status, event.task ?? event.text ?? event.type);
    } else if (a.type === 'edge') {
      edgeStatus[a.target] = a.status;
      for (const lid of s.linksByNode[a.target] ?? []) touchedLinks.add(lid);
    } else if (a.type === 'badge') {
      const cur = badges[a.id] ?? {};
      badges[a.id] = { ...cur, [a.badge]: a.on };
    } else if (a.type === 'overlay') {
      overlayActive = a.active;
      for (const l of s.links) if (l.kind === 'overlay') touchedLinks.add(l.id);
    }
  }

  // Direct edge-status changes also ripple into derived link states.
  for (const id of Object.keys(edgeStatus)) {
    if (!(id in state.edgeStatus) || state.edgeStatus[id] !== edgeStatus[id]) {
      for (const lid of s.linksByNode[id] ?? []) touchedLinks.add(lid);
    }
  }

  for (const lid of touchedLinks) {
    const link = s.links.find((l) => l.id === lid);
    if (!link) continue;
    const status = deriveLinkStatus(link, edgeStatus, overlayActive);
    if (status !== (state.linkStates[lid] ?? 'up')) {
      linkStates[lid] = status;
      edgeHistory[lid] = [
        ...(edgeHistory[lid] ?? []),
        { status, task: event.task ?? event.text ?? event.type, index },
      ];
    }
  }

  const phases = [...s.phases];
  if (event.type === 'play') phases.push({ name: event.name, startIndex: index });

  s.nodeStatus = nodeStatus;
  s.badges = badges;
  s.edgeStatus = edgeStatus;
  s.linkStates = linkStates;
  s.history = history;
  s.edgeHistory = edgeHistory;
  s.overlayActive = overlayActive;
  s.phases = phases;
  // Cap memory: the feed only shows the tail, so keep the last 400 events.
  // The event's stream index rides along so feed rows can seek back to it.
  s.events =
    s.events.length > 400
      ? [...s.events.slice(-399), { ...event, index }]
      : [...s.events, { ...event, index }];
  return s;
}

// Group the event tail into display rows: a task row followed by its results.
export function feedRows(events) {
  const rows = [];
  for (const ev of events) {
    if (ev.type === 'task') {
      rows.push({ kind: 'task', ev, name: ev.name });
    } else if (ev.type === 'result') {
      rows.push({ kind: 'result', ev });
    } else if (ev.type === 'retry') {
      rows.push({ kind: 'retry', ev });
    } else if (ev.type === 'marker') {
      rows.push({ kind: 'marker', ev, name: ev.text });
    } else if (ev.type === 'play') {
      rows.push({ kind: 'play', ev, name: ev.name });
    } else if (ev.type === 'recap') {
      rows.push({ kind: 'recap', ev });
    }
  }
  return rows;
}

// Human labels for statuses, shared by the node/edge panels.
export const STATUS_TEXT = {
  unknown: 'Not reached yet',
  provisioning: 'Provisioning',
  up: 'Up',
  degraded: 'Degraded (partial outage)',
  recovering: 'Recovering',
  down: 'Down',
  active: 'Active',
};
