// EGA e2e topology viewer -- server.
//
// Serves the UI and a small API:
//   GET  /api/topologies                     curated + auto-discovered labs
//   GET  /api/topology/:id                   nodes/links model for the canvas
//   GET  /api/stream                         SSE: replay/tail/ARA events + actions
//   POST /api/source   {mode, logPath, topologyId, speed, araUrl}
//   POST /api/control  {op: pause|resume|speed|seek|restart, arg?}
//   GET  /api/status
//
// Modes:
//   replay  pace through a finished ansible.log at a chosen speed (default 60x)
//   tail    follow an ansible.log while the lane is running (1x, no synthesis)
//   ara     poll a running ARA API server (see README for enabling the callback)
//
// Usage:
//   node index.mjs --topology multihoming --log /path/to/ansible.log [--speed 120]
//   node index.mjs --topology multihoming --tail /path/to/ansible.log
//   node index.mjs --topology multihoming --ara http://127.0.0.1:8000
//   node index.mjs   # idle; pick a source from the UI

import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listTopologies, getTopology } from './topology.mjs';
import { Replayer, Tailer, loadLogFile } from './replay.mjs';
import { AraLive } from './ara.mjs';
import { exportStandalone } from './export.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const UI_DIST = path.resolve(here, '..', 'ui', 'dist');

function arg(name, def = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const PORT = Number(arg('port', 8899));
const app = express();
app.use(express.json());

// The repo the viewer ships in (this file: <root>/test/e2e/viewer/server).
const REPO_ROOT = path.resolve(here, '..', '..', '..', '..');

let source = null;
let currentMode = 'idle';
let currentLogPath = null;

function setSource(newSource) {
  if (source) {
    source.stop?.();
    for (const fn of [...source.subscribers]) source.unsubscribe?.(fn);
  }
  source = newSource;
  return source;
}

app.get('/api/topologies', (_req, res) => {
  res.json(listTopologies());
});

app.get('/api/topology/:id', (req, res) => {
  const topo = getTopology(req.params.id);
  if (!topo) return res.status(404).json({ error: 'unknown topology' });
  res.json(topo);
});

function startSource({ mode, logPath, topologyId, speed, araUrl }) {
  const topo = getTopology(topologyId) ?? getTopology('multihoming');
  if (!topo) throw new Error('no topology available');
  if (source) source.stop?.();
  source = null;
  currentMode = mode ?? 'replay';

  // Journal every event/reset message so SSE clients that connect after the
  // run started (or reload the page) can catch up instantly.
  const journal = [];
  const patched = (s) => {
    const origEmit = s.emit.bind(s);
    s.emit = (msg) => {
      if (msg.type === 'event' || msg.type === 'reset') journal.push(msg);
      origEmit(msg);
    };
    s.journal = journal;
    return s;
  };

  if (mode === 'tail') {
    if (!fs.existsSync(logPath)) throw new Error(`log not found: ${logPath}`);
    const t = new Tailer({ topology: topo, speed: 1, logPath });
    source = patched(t);
    t.start();
  } else if (mode === 'ara') {
    const ara = new AraLive({ baseUrl: araUrl, topology: topo });
    source = patched(ara);
    ara.start().catch((e) => {
      ara.emit({ type: 'error', message: String(e.message ?? e) });
    });
  } else {
    const events = loadLogFile(logPath);
    const r = new Replayer({ topology: topo, speed: speed ?? 60 });
    r.loadEvents(events);
    source = patched(r);
    r.start();
  }
  currentMode = mode ?? 'replay';
  currentLogPath = mode === 'ara' ? null : logPath ?? null;
  return { mode: currentMode, count: source.events?.length ?? null };
}

// SSE stream of everything the source emits. Status and reset messages are
// stamped with the active mode so the UI can switch views.
app.get('/api/stream', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write(': connected\n\n');
  const send = (msg) => res.write(`data: ${JSON.stringify(msg)}\n\n`);
  const heartbeat = setInterval(() => res.write(': hb\n\n'), 15000);
  req.on('close', () => clearInterval(heartbeat));
  if (!source) {
    send({ type: 'idle' });
    return;
  }
  const unsub = source.subscribe((msg) => {
    if (msg.type === 'status' || msg.type === 'reset') send({ ...msg, mode: currentMode });
    else send(msg);
  });
  // Late joiner: catch up on everything already emitted, then stream live.
  if (Array.isArray(source.journal) && source.journal.length > 0) {
    send({ type: 'reset', mode: currentMode, count: source.events?.length ?? null, burst: true });
    for (const m of source.journal) send({ ...m, mode: currentMode });
  }
  req.on('close', () => unsub());
});

app.post('/api/source', (req, res) => {
  try {
    const info = startSource(req.body ?? {});
    res.json(info);
  } catch (e) {
    res.status(400).json({ error: String(e.message ?? e) });
  }
});

app.post('/api/control', (req, res) => {
  if (!source?.control) return res.status(409).json({ error: 'no controllable source' });
  const { op, arg: argVal } = req.body ?? {};
  source.control(op, argVal);
  res.json({ ok: true });
});

app.get('/api/status', (_req, res) => {
  if (!source) return res.json({ mode: 'idle' });
  res.json({
    mode: source instanceof Tailer ? 'tail' : source instanceof AraLive ? 'ara' : 'replay',
    paused: source.paused ?? false,
    speed: source.speed,
    cursor: source.cursor,
    count: source.events?.length ?? null,
    autoPause: source.pacer?.autoPauseOn ?? null,
  });
});

// Every recorded event that touched a node (host or delegate), newest last.
// Reads the journal so seek/reset can't desync the panel from the run.
app.get('/api/events', (req, res) => {
  if (!source?.journal) return res.json([]);
  const { host, limit } = req.query;
  const out = [];
  for (const m of source.journal) {
    if (m.type !== 'event') continue;
    const ev = m.event;
    if (ev.type !== 'result' && ev.type !== 'retry' && ev.type !== 'recap') continue;
    if (host && ev.host !== host && ev.delegate !== host) continue;
    out.push({ index: m.index, event: ev, actions: m.actions });
    if (limit && out.length >= Number(limit)) break;
  }
  res.json(out);
});

// Serve a repo file for the source viewer. Path is repo-relative; traversal
// outside REPO_ROOT is refused.
app.get('/api/source', (req, res) => {
  const rel = String(req.query.path ?? '');
  const abs = path.resolve(REPO_ROOT, rel);
  if (abs !== REPO_ROOT && !abs.startsWith(REPO_ROOT + path.sep)) {
    return res.status(403).json({ error: 'path outside the repository' });
  }
  let text;
  try {
    const stat = fs.statSync(abs);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) {
      return res.status(404).json({ error: 'not a readable file' });
    }
    text = fs.readFileSync(abs, 'utf8');
  } catch {
    return res.status(404).json({ error: 'not found' });
  }
  const lines = text.split('\n');
  if (lines.length > 8000) lines.length = 8000; // sanity cap; viewer shows a window
  res.json({ path: rel, lines, total: lines.length });
});

// Where a node is referenced in this checkout: the "jump into the config"
// feature. Scans config-ish files (clab topologies, inventories, roles,
// playbooks, scripts) for the node name.
app.get('/api/references', async (req, res) => {
  const name = String(req.query.name ?? '');
  if (!name || !/^[\w.-]+$/.test(name)) return res.json([]);
  try {
    res.json(await findReferences(name));
  } catch (e) {
    res.status(500).json({ error: String(e.message ?? e) });
  }
});

// Raw ansible.log excerpt around an event, for "show in log".
app.get('/api/log', (req, res) => {
  const index = Number(req.query.index);
  const context = Math.min(60, Number(req.query.context ?? 18));
  const msg = source?.journal?.find((m) => m.type === 'event' && m.index === index);
  const lineNo = msg?.event?.lineNo;
  if (!lineNo || !currentLogPath || !fs.existsSync(currentLogPath)) {
    return res.status(404).json({ error: 'no log context for this event' });
  }
  const lines = fs.readFileSync(currentLogPath, 'utf8').split('\n');
  const from = Math.max(1, lineNo - context);
  const to = Math.min(lines.length, lineNo + context);
  res.json({ path: currentLogPath, from, to, lineNo, lines: lines.slice(from - 1, to) });
});

// ---- reference scan --------------------------------------------------------

const TEXT_EXT = new Set(['.yml', '.yaml', '.sh', '.py', '.json', '.j2', '.cfg', '.toml', '.ini', '.env']);
const TEXT_NAME = /^(Makefile.*|Dockerfile.*|Containerfile.*|\.env.*|.*\.env)$/;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', '__pycache__', '.ansible', 'plans', 'docs', '.t3', 'image', 'ci']);

const refCache = new Map();
async function findReferences(name) {
  if (refCache.has(name)) return refCache.get(name);
  const out = [];
  const stack = [REPO_ROOT];
  while (stack.length > 0 && out.length < 120) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        stack.push(p);
        continue;
      }
      const ext = path.extname(ent.name);
      if (!TEXT_EXT.has(ext) && !TEXT_NAME.test(ent.name)) continue;
      let lines;
      try {
        const stat = fs.statSync(p);
        if (stat.size > 1024 * 1024) continue;
        lines = fs.readFileSync(p, 'utf8').split('\n');
      } catch {
        continue;
      }
      for (let i = 0; i < lines.length && out.length < 120; i++) {
        if (lines[i].includes(name)) {
          out.push({ path: path.relative(REPO_ROOT, p), lineNo: i + 1, text: lines[i].trim().slice(0, 200) });
          break; // one match per file keeps the list readable
        }
      }
    }
  }
  refCache.set(name, out);
  return out;
}

// Serve the built UI (npm run build in ui/). In dev, run vite (ui/) which
// proxies /api here.
if (fs.existsSync(UI_DIST)) {
  app.use(express.static(UI_DIST));
  app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(UI_DIST, 'index.html')));
} else {
  app.get('/', (_req, res) => res.send('UI not built: run `npm run build` in test/e2e/viewer/ui, or use `npm run dev` there.'));
}


// Standalone export: `node index.mjs --export <ansible.log> --topology <id> --out <file>`
// Bakes topology + events (with graph actions) + raw log lines into a single
// HTML file that runs the same UI anywhere -- no server, works from file:// or
// as a static CI artifact (see "Standalone export & Spyglass" in the README).
const exportLog = arg('export');
if (exportLog) {
  try {
    const { events, bytes, topology } = exportStandalone({
      logPath: exportLog,
      topologyId: arg('topology') ?? 'multihoming',
      outPath: arg('out', 'ega-e2e-viewer.html'),
    });
    console.log(`standalone export: ${arg('out', 'ega-e2e-viewer.html')} (${(bytes / 1024 / 1024).toFixed(1)} MiB, ${events} events, topology ${topology})`);
  } catch (e) {
    console.error(`error: ${e.message ?? e}`);
    process.exit(1);
  }
  process.exit(0);
}

const boot = arg('topology') || arg('log') || arg('tail') || arg('ara') ? 'cli' : null;
if (boot === 'cli') {
  const mode = arg('ara') ? 'ara' : arg('tail') ? 'tail' : 'replay';
  startSource({
    mode,
    logPath: arg('log') ?? arg('tail'),
    topologyId: arg('topology'),
    speed: Number(arg('speed', 60)),
    araUrl: arg('ara'),
  });
}

app.listen(PORT, () => {
  console.log(`ega-e2e-viewer: http://127.0.0.1:${PORT}`);
  if (!source) console.log('  no source selected; pick one from the UI');
});
