// ARA live source: subscribes to an ARA API server (ara.recordsansible.org) and
// turns new playbook results into the same event stream shape the replayer
// emits, so the rules engine and UI work unchanged.
//
// Enable ARA recording in the e2e lane by pointing EGA_ARA_API at a running
// ara-api server (see the viewer README). The callback records results in real
// time as ansible-playbook runs; this source polls them.

import { createCtx, actionsFor } from './rules.mjs';

export class AraLive {
  constructor({ baseUrl, topology, pollMs = 2000 }) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.topology = topology;
    this.pollMs = pollMs;
    this.subscribers = new Set();
    this.maxResultId = 0;
    this.tasks = new Map(); // id -> {name, play}
    this.hosts = new Map(); // id -> name
    this.lastPlaybookId = null;
    this.index = 0;
    this.ctx = createCtx(topology);
    this.timer = null;
  }

  subscribe(fn) {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }

  emit(msg) {
    for (const fn of this.subscribers) fn(msg);
  }

  async fetchJson(path) {
    const res = await fetch(`${this.baseUrl}${path}`, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`ARA ${path}: ${res.status}`);
    return res.json();
  }

  async fetchAll(path) {
    // Follow DRF pagination (?limit=&offset=).
    const out = [];
    let url = `${this.baseUrl}${path}${path.includes('?') ? '&' : '?'}limit=1000`;
    while (url) {
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`ARA ${url}: ${res.status}`);
      const data = await res.json();
      out.push(...(data.results ?? data));
      url = data.next ? data.next.replace(this.baseUrl, '') : null;
    }
    return out;
  }

  async start() {
    this.emit({ type: 'reset', count: null, ara: this.baseUrl });

    const playbooks = await this.fetchAll('/api/v1/playbooks?order=-id');
    if (playbooks.length === 0) {
      this.emit({ type: 'done' });
      return;
    }
    const playbook = playbooks[0];
    this.lastPlaybookId = playbook.id;

    const [plays, tasks, hosts, results] = await Promise.all([
      this.fetchAll(`/api/v1/plays?playbook=${playbook.id}`),
      this.fetchAll(`/api/v1/tasks?playbook=${playbook.id}`),
      this.fetchAll(`/api/v1/hosts?playbook=${playbook.id}`),
      this.fetchAll(`/api/v1/results?playbook=${playbook.id}&order=id`),
    ]);
    const playNames = new Map(plays.map((p) => [p.id, p.name]));
    for (const t of tasks) this.tasks.set(t.id, { name: taskLabel(t.name), playName: playNames.get(t.play) ?? null });
    for (const h of hosts) this.hosts.set(h.id, h.name);
    this.playName = playbook.name ?? 'playbook';

    // Replay what is already recorded...
    this.emitEvents(results);
    // ...then keep polling for new ones.
    this.timer = setInterval(() => this.poll().catch(() => {}), this.pollMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  async poll() {
    const results = await this.fetchAll(`/api/v1/results?order=id&limit=500&playbook=${this.lastPlaybookId}`);
    const fresh = results.filter((r) => r.id > this.maxResultId);
    if (fresh.length === 0) return;
    this.emitEvents(fresh);
  }

  emitEvents(results) {
    for (const r of results) {
      if (r.id <= this.maxResultId) continue;
      this.maxResultId = r.id;
      const task = this.tasks.get(r.task) ?? { name: `task ${r.task}`, playName: null };
      const host = this.hosts.get(r.host) ?? `host ${r.host}`;
      // ARA records the delegated host per result; use it so rules attribute
      // delegated tasks (e.g. "Take the appliance access link down" ->
      // appliance-a) the same way the log parser does.
      const delegate = Array.isArray(r.delegated_to) && r.delegated_to.length > 0
        ? this.hosts.get(r.delegated_to[0]) ?? r.delegated_to[0]
        : null;
      const ev = {
        type: 'result',
        status: r.status === 'unreachable' ? 'fatal' : r.status,
        host,
        delegate,
        item: null,
        task: task.name,
        play: task.playName ?? this.playName,
      };
      this.emit({ type: 'event', index: this.index++, event: ev, actions: actionsFor(ev, this.ctx) });
    }
    this.emit({ type: 'status', ara: true, cursor: this.index, count: this.index });
  }
}

function taskLabel(name) {
  const idx = name.lastIndexOf(' : ');
  return idx >= 0 ? name.slice(idx + 3) : name;
}
