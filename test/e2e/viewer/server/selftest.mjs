// Selftest for the e2e topology viewer's parser + rules engine. Runs in
// `make check` (via test/unit/test_viewer_rules.py) and enforces two things:
//
// 1. A synthetic ansible.log folds into the expected graph actions
//    (marker-driven lifecycle, failover narrative, generic failure rules,
//    parser details like line numbers, result bodies, host/delegate splits).
//
// 2. Every task-name regex in rules.mjs still matches real task text in the
//    test collection, and every marker regex still matches a harness echo --
//    so renaming an ansible task or a harness marker fails CI instead of
//    silently breaking the viewer.
//
// Standalone: `node selftest.mjs` exits nonzero on the first drift.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseLog, taskLabel } from './parse.mjs';
import { createCtx, actionsFor, MARKER_RULES, TASK_RULES } from './rules.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '..', '..', '..', '..');

const failures = [];
const expect = (cond, msg) => {
  if (!cond) failures.push(msg);
};

// ---- 1. fixture fold --------------------------------------------------------

const FIXTURE_LOG = `>> containerlab deploy: /tmp/ega/work/multihoming/lab/multihoming.clab.yml
>> waiting for SSH on all nodes
>> frr-k8s ready
PLAY [Deploy cloud infra (EVPN relay + WireGuard)]
TASK [network.evpn_gateway.evpn_cloud_infra : Configure the relay]
changed: [relay-a]
ok: [relay-a -> relay-b] => (item=10.44.44.1)
TASK [Verify the baseline VXLAN path]
ok: [localhost] => {
    "changed": false,
    "msg": "All assertions passed"
}
PLAY [Exercise the overlay during multihoming failures]
TASK [network.evpn_gateway_test.evpn_multihoming_test : Take the appliance access link down]
changed: [localhost -> appliance-a(172.20.20.11)]
TASK [network.evpn_gateway_test.evpn_multihoming_test : Wait for the surviving appliance to become DF]
ok: [localhost -> appliance-b]
TASK [network.evpn_gateway_test.evpn_multihoming_test : Verify zero-loss VXLAN traffic after convergence]
ok: [localhost]
TASK [Check BFD on the relay]
FAILED - RETRYING: [relay-a -> relay-b]: Check BFD on the relay (14 retries left).
fatal: [relay-a -> relay-b]: FAILED! => {"changed": false, "msg": "bfd down"}
TASK [Check BFD again on the surviving relay]
ok: [relay-b]
TASK [network.evpn_gateway_test.evpn_multihoming_test : Kill the running FRR container abruptly]
changed: [localhost -> appliance-a]
TASK [network.evpn_gateway_test.evpn_multihoming_test : Wait for systemd to bring up a new FRR service instance]
ok: [localhost -> appliance-a]
TASK [network.evpn_gateway_test.evpn_multihoming_test : Disconnect the relay from the fabric]
changed: [relay-a]
TASK [network.evpn_gateway_test.evpn_multihoming_test : Reconnect the selected relay to the fabric]
changed: [relay-a]
TASK [network.evpn_gateway_test.evpn_multihoming_test : Wait for the restored relay to receive EVPN routes from all peers]
ok: [relay-a]
PLAY RECAP *********************************************************************
relay-a                    : ok=4   changed=3   unreachable=0    failed=0   skipped=0    rescued=0    ignored=0
`;

const TOPOLOGY = {
  id: 'selftest',
  family: 'multihoming',
  nodes: [
    { id: 'appliance-a', label: 'appliance-a', role: 'vtep' },
    { id: 'appliance-b', label: 'appliance-b', role: 'vtep' },
    { id: 'relay-a', label: 'relay-a', role: 'relay' },
    { id: 'relay-b', label: 'relay-b', role: 'relay' },
    { id: 'speaker-1', label: 'speaker-1', role: 'speaker' },
  ],
  links: [
    { id: 'l1', source: 'appliance-a', target: 'relay-a', kind: 'physical' },
    { id: 'l2', source: 'appliance-b', target: 'relay-b', kind: 'physical' },
    { id: 'o1', source: 'appliance-a', target: 'speaker-1', kind: 'overlay' },
  ],
  groups: [],
};

const events = parseLog(FIXTURE_LOG);
const ctx = createCtx(TOPOLOGY);
const nodeStates = {};
const badges = {};
let overlayActive = false;
let sawRetry = null;
let sawRecap = null;

for (const ev of events) {
  if (ev.type === 'retry') sawRetry = ev;
  if (ev.type === 'recap') sawRecap = ev;
  for (const a of actionsFor(ev, ctx)) {
    if (a.type === 'node') nodeStates[a.id] = a.status;
    else if (a.type === 'badge') badges[a.id] = { ...(badges[a.id] ?? {}), [a.badge]: a.on };
    else if (a.type === 'overlay') overlayActive = a.active;
  }
}

expect(events.filter((e) => e.type === 'task').length === 12, 'task count');
expect(events.filter((e) => e.type === 'play').length === 2, 'play count');
expect(events.some((e) => e.type === 'result' && e.body?.includes('All assertions passed')), 'result body captured');
expect(
  events.some((e) => e.type === 'result' && e.delegate === 'appliance-a'),
  'delegate attribution (-> appliance-a, address stripped)'
);
expect(taskLabel('network.evpn_gateway_test.evpn_multihoming_test : Take the appliance access link down') === 'Take the appliance access link down', 'taskLabel strips the role prefix');
expect(events.every((e) => e.lineNo > 0), 'every event has a line number');
expect(sawRetry?.retriesLeft === 14 && sawRetry?.host === 'relay-a', 'retry event parsed');
expect(sawRecap?.host === 'relay-a', 'recap event parsed');

expect(nodeStates['relay-a'] === 'up', 'marker: relay up after deploy/ssh lifecycle');
expect(nodeStates['speaker-1'] === 'up', 'marker: speaker up on frr-k8s ready');
expect(nodeStates['appliance-a'] === 'down', 'access-link task marks appliance-a down');
expect(badges['appliance-b']?.df === true, 'DF badge on the surviving appliance');
expect(nodeStates['relay-b'] === 'up', 'generic failure degraded relay-b, ok restored it');
expect(overlayActive === true, 'zero-loss VXLAN traffic activates the overlay');
expect(badges['appliance-a']?.crash === false, 'FRR crash badge cleared after systemd brings up a new instance');
expect(nodeStates['relay-a'] === 'up', 'relay disconnect -> reconnect -> restored = up');

// ---- 2. rules must still match their sources --------------------------------

function readTree(dir, exts) {
  const out = [];
  const stack = [dir];
  while (stack.length > 0) {
    const d = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) stack.push(p);
      else if (exts.some((e) => ent.name.endsWith(e))) out.push(fs.readFileSync(p, 'utf8'));
    }
  }
  return out.join('\n');
}

const taskSources = readTree(path.join(REPO_ROOT, 'test', 'ansible'), ['.yml', '.yaml']);
for (const rule of TASK_RULES) {
  if (rule.sourceCheck === false) continue; // tasks on another branch (see the rule)
  expect(
    rule.re.test(taskSources),
    `task rule /${rule.re.source}/ no longer matches any task in test/ansible -- a task was renamed; update test/e2e/viewer/server/rules.mjs`
  );
}

const harnessSources = [
  fs.readFileSync(path.join(REPO_ROOT, 'test', 'e2e', 'entrypoint_e2e.sh'), 'utf8'),
  fs.readFileSync(path.join(REPO_ROOT, 'test', 'e2e', 'kind', 'setup-cluster.sh'), 'utf8'),
].join('\n');
for (const rule of MARKER_RULES) {
  // Marker regexes anchor to the start of the log line; in the harness source
  // the text sits mid-line (after `echo ">> `), so drop the anchor for this
  // cross-check.
  const loose = new RegExp(rule.re.source.replace(/^\^/, ''), 'm');
  expect(
    loose.test(harnessSources),
    `marker rule /${rule.re.source}/ no longer matches any echo in the harness scripts -- a marker was reworded; update test/e2e/viewer/server/rules.mjs`
  );
}

// ---- 3. every server module must parse ---------------------------------------
// The fixture above never imports index.mjs/export.mjs (their dependencies are
// not installed under `make check`), so a module-level syntax error -- like a
// bad regex literal -- would otherwise only surface on the next server start.
// node --check parses without executing or resolving imports.

import { execFileSync } from 'node:child_process';

for (const f of fs.readdirSync(here).filter((f) => f.endsWith('.mjs'))) {
  try {
    execFileSync(process.execPath, ['--check', path.join(here, f)], { stdio: 'pipe' });
  } catch (e) {
    failures.push(`${f} fails to parse: ${String(e.stderr ?? e.message).split('\n')[0]}`);
  }
}

// ---- verdict ----------------------------------------------------------------

if (failures.length > 0) {
  console.error(`viewer selftest FAILED (${failures.length}):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log('viewer selftest: parser + rules fixtures OK');
