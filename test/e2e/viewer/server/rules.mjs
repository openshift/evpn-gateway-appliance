// Maps parsed log events to graph actions ("what is going down, what is up").
//
// Rules run on RESULT events (ok/changed/...) rather than task starts so they have
// host attribution: ansible logs results as "changed: [relay-a]" or
// "ok: [localhost -> appliance-a(172.20.20.11)]", which says exactly which node
// the task acted on.
//
// The ctx object carries a little cross-task state (which appliance is isolated,
// which relay is disconnected) so later tasks ("the surviving appliance", "the
// restored relay") can resolve to concrete nodes.

import { taskLabel } from './parse.mjs';

export function createCtx(topology) {
  return {
    family: topology.family ?? 'default',
    up: new Set(),
    down: new Set(),
    degraded: new Set(),
    current: {}, // nodeId -> last status set by rules
    isolated: null,
    disconnectedRelay: null,
    nodeIds: new Set(topology.nodes.map((n) => n.id)),
    roles: new Map(topology.nodes.map((n) => [n.id, n.role])),
    vteps: topology.nodes.filter((n) => n.role === 'vtep').map((n) => n.id),
    relays: topology.nodes.filter((n) => n.role === 'relay').map((n) => n.id),
  };
}

// Markers are harness lines (">> containerlab deploy: ..."), see entrypoint_e2e.sh.
// The parser strips the ">> " prefix; match on the text body.
// Exported for selftest.mjs, which fails CI when a rule stops matching the
// echo lines it was written against.
export const MARKER_RULES = [
  { re: /^containerlab deploy/, action: (ctx) => setAllPhysical(ctx, 'provisioning') },
  { re: /^kind cluster /, action: (ctx) => setByRole(ctx, 'speaker', 'provisioning') },
  { re: /^frr-k8s ready/, action: (ctx) => setByRole(ctx, 'speaker', 'up') },
  { re: /^waiting for SSH on all nodes/, action: (ctx) => setAllPhysical(ctx, 'up') },
  { re: /^scenario .* complete/, action: () => [{ type: 'overlay', active: false }] },
];

// Task rules fire on result events. `who` resolves the node a task acted on:
// the delegated host when present, otherwise the run host.
// Exported for selftest.mjs, which fails CI when a regex stops matching any
// task name in the test collection -- renaming a task without updating these
// is otherwise a silent break of the viewer.
export const TASK_RULES = [
  {
    // --- appliance access-link outage cycle -------------------------------
    re: /Take the appliance uplink down for the full outage/,
    status: ['ok', 'changed'],
    action: (ctx, who) => [
      { type: 'node', id: who, status: 'degraded' },
      { type: 'edge', target: who, status: 'degraded' },
    ],
  },
  {
    re: /Take the appliance access link down/,
    status: ['ok', 'changed'],
    enter: (ctx, who) => (ctx.isolated = who),
    action: (ctx, who) => [
      { type: 'node', id: who, status: 'down' },
      { type: 'edge', target: who, status: 'down' },
    ],
  },
  {
    re: /Stop routing on the isolated appliance/,
    status: ['ok', 'changed'],
    action: (ctx, who) => [{ type: 'node', id: who, status: 'down' }],
  },
  {
    re: /Wait for the surviving appliance to become DF/,
    status: ['ok'],
    action: (ctx) => {
      const survivor = ctx.vteps.find((v) => v !== ctx.isolated);
      return survivor ? [{ type: 'badge', id: survivor, badge: 'df', on: true }] : [];
    },
  },
  {
    re: /Restore the appliance (access link|uplink)/,
    status: ['ok', 'changed'],
    action: (ctx, who) => [
      { type: 'node', id: who, status: 'recovering' },
      { type: 'edge', target: who, status: 'up' },
    ],
  },
  {
    re: /Restart routing on the restored appliance/,
    status: ['ok', 'changed'],
    action: (ctx, who) => [{ type: 'node', id: who, status: 'recovering' }],
  },
  {
    re: /Wait for the restored appliance to rejoin the segment and win DF/,
    status: ['ok'],
    action: (ctx, who) => [
      { type: 'badge', id: who, badge: 'df', on: true },
      { type: 'node', id: who, status: 'up' },
      { type: 'edge', target: who, status: 'up' },
    ],
  },
  {
    re: /Verify both appliances are active next hops again/,
    status: ['ok'],
    enter: (ctx) => (ctx.isolated = null),
    action: () => [],
  },
  {
    // --- FRR container crash cycle ----------------------------------------
    re: /Kill the running FRR container abruptly/,
    status: ['ok', 'changed'],
    enter: (ctx, who) => (ctx.isolated = who),
    action: (ctx, who) => [
      { type: 'badge', id: who, badge: 'crash', on: true },
      { type: 'node', id: who, status: 'down' },
      { type: 'edge', target: who, status: 'down' },
    ],
  },
  {
    re: /Wait for systemd to bring up a new FRR service instance/,
    status: ['ok'],
    action: (ctx, who) => [{ type: 'badge', id: who, badge: 'crash', on: false }],
  },
  {
    // --- relay outage cycles ----------------------------------------------
    re: /Disconnect the relay from the fabric/,
    status: ['ok', 'changed'],
    enter: (ctx, who) => (ctx.disconnectedRelay = who),
    action: (ctx, who) => [
      { type: 'node', id: who, status: 'down' },
      { type: 'edge', target: who, status: 'down' },
    ],
  },
  {
    re: /Reconnect the selected relay to the fabric/,
    status: ['ok', 'changed'],
    action: (ctx, who) => [{ type: 'node', id: who, status: 'recovering' }],
  },
  {
    re: /Wait for the restored relay to receive EVPN routes from all peers/,
    status: ['ok'],
    action: (ctx, who) => [{ type: 'node', id: who, status: 'up' }],
  },
  {
    // --- traffic / overlay moments ----------------------------------------
    // anyHost: traffic checks run from localhost / delegated workload hosts;
    // the overlay pulse does not attribute to `who`.
    re: /Verify (zero-loss VXLAN traffic|the recovered overlay delivers every ping|the baseline VXLAN path)/,
    status: ['ok'],
    anyHost: true,
    action: () => [{ type: 'overlay', active: true }],
  },
  {
    // --- kind workload ------------------------------------------------------
    // anyHost: the k8s task runs on localhost.
    re: /Create the probe pod on the production stretch/,
    status: ['ok', 'changed'],
    anyHost: true,
    action: (ctx) => setByRole(ctx, 'workload', 'up'),
  },
];

export function actionsFor(ev, ctx) {
  const actions = [];

  if (ev.type === 'marker') {
    for (const rule of MARKER_RULES) {
      if (rule.re.test(ev.text)) actions.push(...rule.action(ctx));
    }
    return commit(ctx, actions);
  }

  if (ev.type !== 'result' && ev.type !== 'retry') return actions;
  if (!ev.task) return actions;

  // Default: any successful result on a topology node marks it up (deployment
  // "lighting up" nodes as ansible first touches them).
  if (ev.type === 'result' && (ev.status === 'ok' || ev.status === 'changed' || ev.status === 'skipping')) {
    for (const id of [ev.delegate, ev.host]) {
      if (id && ctx.nodeIds.has(id) && !ctx.up.has(id) && !ctx.down.has(id)) {
        ctx.up.add(id);
        actions.push({ type: 'node', id, status: 'up' });
      }
    }
    // A successful result clears a generic failure flag (lane-agnostic rule:
    // failed checks mark a node degraded until it recovers).
    for (const id of [ev.delegate, ev.host]) {
      if (id && ctx.degraded.has(id) && !ctx.down.has(id) && ctx.current[id] === 'degraded') {
        ctx.degraded.delete(id);
        actions.push({ type: 'node', id, status: 'up' });
      }
    }
  }

  // Lane-agnostic: a failed or unreachable task paints its node amber so any
  // lane's failing checks show on the canvas, not just curated ones.
  if (ev.type === 'result' && (ev.status === 'failed' || ev.status === 'fatal')) {
    for (const id of [ev.delegate, ev.host]) {
      if (id && ctx.nodeIds.has(id) && !ctx.down.has(id)) {
        ctx.degraded.add(id);
        actions.push({ type: 'node', id, status: 'degraded' });
      }
    }
  }

  if (ev.type === 'result') {
    const who = ev.delegate && ctx.nodeIds.has(ev.delegate) ? ev.delegate : ev.host;
    for (const rule of TASK_RULES) {
      if (!rule.re.test(ev.task)) continue;
      if (rule.status && !rule.status.includes(ev.status)) continue;
      if (rule.enter) rule.enter(ctx, ctx.nodeIds.has(who) ? who : null);
      // anyHost: the action does not attribute to the result's host (overlay
      // pulses, workload-pod creation run from localhost), so don't gate it
      // on `who` being a topology node.
      if (rule.action && (rule.anyHost || ctx.nodeIds.has(who))) actions.push(...rule.action(ctx, who));
    }
  }

  return commit(ctx, actions);
}

// Track per-node current status in ctx so cross-task rules and the generic
// failure rule can reason about the last known state.
function commit(ctx, actions) {
  for (const a of actions) {
    if (a.type !== 'node') continue;
    const prev = ctx.current[a.id];
    ctx.current[a.id] = a.status;
    if (a.status === 'down') ctx.down.add(a.id);
    if (a.status === 'up' || a.status === 'recovering') {
      ctx.down.delete(a.id);
      if (a.status === 'up') ctx.degraded.delete(a.id);
    }
  }
  return actions;
}

// Helpers used by marker rules ----------------------------------------------
function setAllPhysical(ctx, status) {
  const actions = [];
  for (const id of ctx.nodeIds) {
    if (ctx.roles.get(id) === 'speaker' || ctx.roles.get(id) === 'workload') continue;
    actions.push({ type: 'node', id, status });
  }
  return actions;
}

function setByRole(ctx, role, status) {
  const actions = [];
  for (const id of ctx.nodeIds) {
    if (ctx.roles.get(id) !== role) continue;
    if (status === 'up') {
      if (ctx.up.has(id)) continue;
      ctx.up.add(id);
    }
    actions.push({ type: 'node', id, status });
  }
  return actions;
}
