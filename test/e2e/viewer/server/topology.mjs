// Topology models for the viewer.
//
// A topology is a JSON "sidecar" in topologies/. Two flavors:
//   - standalone: defines nodes + links itself (e.g. a snapshot of a lane from a
//     branch that is not merged yet, like the relay-HA multihoming lab).
//   - clab-merged: references a containerlab file in ../topology/ and only adds
//     presentation data (roles, coordinates, groups); nodes/links come from the
//     clab file, which stays the source of truth.
//
// Either way the model served to the UI has the same shape:
//   { id, name, description, family, nodes: [{id,label,role,x,y,group,virtual}],
//     links: [{id,source,target,kind,label}], groups: [{id,label}] }

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const here = path.dirname(fileURLToPath(import.meta.url));
const SIDECAR_DIR = path.join(here, 'topologies');
// The containerlab topologies live in the e2e harness dir: test/e2e/topology
// (this file is in test/e2e/viewer/server). EGA_VIEWER_CLAB_DIR overrides it —
// the e2e lane points it at its staged lab dir so the export reflects the
// topology that actually ran.
const CLAB_DIR = process.env.EGA_VIEWER_CLAB_DIR
  ? path.resolve(process.env.EGA_VIEWER_CLAB_DIR)
  : path.resolve(here, '..', '..', 'topology');
const REPO_ROOT = path.resolve(here, '..', '..', '..', '..');

export function listTopologies() {
  const out = [];
  for (const f of fs.readdirSync(SIDECAR_DIR).filter((f) => f.endsWith('.json')).sort()) {
    const topo = loadSidecar(f);
    out.push({ id: topo.id, name: topo.name, description: topo.description, standalone: topo.standalone });
  }
  // Also expose every clab file that has no sidecar, laid out on a grid.
  for (const f of fs.readdirSync(CLAB_DIR).filter((f) => f.endsWith('.clab.yml')).sort()) {
    const id = f.replace(/\.clab\.yml$/, '');
    if (out.some((t) => t.id === id)) continue;
    out.push({ id, name: `${id} (auto from ${f})`, description: 'Auto-generated from the containerlab topology; no curated layout.', standalone: false });
  }
  return out;
}

export function getTopology(id) {
  const sidecarFile = path.join(SIDECAR_DIR, `${id}.json`);
  if (fs.existsSync(sidecarFile)) return loadSidecar(`${id}.json`);
  const clabFile = path.join(CLAB_DIR, `${id}.clab.yml`);
  if (fs.existsSync(clabFile)) return fromClab(id, clabFile);
  return null;
}

function loadSidecar(file) {
  const raw = JSON.parse(fs.readFileSync(path.join(SIDECAR_DIR, file), 'utf8'));
  if (raw.standalone) {
    // A standalone snapshot already carries nodes/links; normalize ids.
    return { ...raw, id: raw.id ?? file.replace(/\.json$/, '') };
  }
  // Sidecar adds presentation to a clab file; nodes/links come from the clab
  // file. Pick the served keys explicitly: raw also carries merge hints
  // (roles, groups map, coordinates) that must not leak into the model the UI
  // consumes (e.g. its `groups` map would shadow the `groupsList` array).
  const clabFile = path.join(CLAB_DIR, raw.clab);
  const topo = fromClab(raw.id, clabFile, raw);
  return {
    ...topo,
    id: raw.id ?? file.replace(/\.json$/, ''),
    name: raw.name ?? topo.name,
    description: raw.description ?? topo.description,
    family: raw.family ?? topo.family,
    snapshotNote: raw.snapshotNote,
    branchUrl: raw.branchUrl,
  };
}

// Parse a containerlab topology into viewer nodes/links.
export function fromClab(id, clabFile, sidecar = {}) {
  const doc = yaml.load(fs.readFileSync(clabFile, 'utf8'));
  const clabNodes = doc?.topology?.nodes ?? {};
  const roleOf = sidecar.roles ?? {};
  const groupOf = sidecar.groups ?? {};
  const coordsOf = sidecar.coordinates ?? {};
  const labels = sidecar.labels ?? {};

  const nodes = Object.entries(clabNodes).map(([name, def], i) => ({
    id: name,
    label: labels[name] ?? name,
    kind: def?.kind ?? 'linux',
    // Curated role first; else infer from the node name so new/renamed nodes
    // still render with the right icon and generic behavior without touching
    // the sidecar. Patterns follow the repo's clab naming conventions.
    role: roleOf[name] ?? inferRole(name),
    group: groupOf[name] ?? null,
    mgmtIp: def?.['mgmt-ipv4'] ?? null,
    // Curated coordinates when present, otherwise a spiral-ish grid.
    ...(coordsOf[name] ?? gridPosition(i)),
  }));

  const links = (doc?.topology?.links ?? []).map((l, i) => {
    const [a, b] = l.endpoints.map((e) => e.split(':')[0]);
    return {
      id: `link-${i}`,
      source: a,
      target: b,
      kind: 'physical',
      endpoints: l.endpoints, // raw "node:port" pairs from the clab file
    };
  });

  // Every node defined in the clab file can jump straight to its definition.
  for (const n of nodes) {
    if (clabNodes[n.id]) {
      n.sources = [
        { label: `clab definition in ${path.basename(clabFile)}`, path: path.relative(REPO_ROOT, clabFile) },
        ...(n.sources ?? []),
      ];
    }
  }

  // Curated per-node config sources from the sidecar (roles, checks, fixtures).
  const extraSources = sidecar.nodeSources ?? {};
  for (const n of nodes) {
    const extra = extraSources[n.id];
    if (extra) n.sources = [...(n.sources ?? []), ...extra];
  }

  // Sidecar-only virtual nodes (e.g. kind-cluster pods a clab file does not model).
  for (const [name, def] of Object.entries(sidecar.virtualNodes ?? {})) {
    nodes.push({ id: name, virtual: true, ...def });
  }
  for (const [i, l] of (sidecar.virtualLinks ?? []).entries()) {
    links.push({ id: `vlink-${i}`, kind: l.kind ?? 'session', ...l });
  }

  return {
    id,
    name: sidecar.name ?? id,
    description: sidecar.description ?? `Parsed from ${path.basename(clabFile)}`,
    family: sidecar.family ?? 'default',
    standalone: false,
    groups: sidecar.groupsList ?? defaultGroups(nodes),
    nodes,
    links,
  };
}

function gridPosition(i) {
  const perRow = 4;
  return { x: 100 + (i % perRow) * 160, y: 100 + Math.floor(i / perRow) * 140 };
}

// Infer a node's viewer role from the repo's clab naming conventions, so a
// renamed or newly added node renders correctly without a sidecar edit.
const ROLE_PATTERNS = [
  [/^appliance/, 'vtep'],
  [/^relay/, 'relay'],
  [/^tgw|^transport/, 'transport'],
  [/^edge/, 'edge'],
  [/speaker/, 'speaker'],
  [/workload|^ha-probe|^probe/, 'workload'],
  [/-br$|^kind-br|bridge/, 'bridge'],
];

function inferRole(name) {
  for (const [re, role] of ROLE_PATTERNS) {
    if (re.test(name)) return role;
  }
  return 'node';
}

function defaultGroups(nodes) {
  return [];
}
