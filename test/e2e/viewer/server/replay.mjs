// Replay and tail engines for the server. Pacing (speed, pause, seek,
// pause-at-phase) lives in the pure pacing.mjs Pacer, shared with the
// standalone export's embedded player.

import fs from 'node:fs';
import { LogParser } from './parse.mjs';
import { createCtx, actionsFor } from './rules.mjs';
import { Pacer } from './pacing.mjs';

export class Replayer {
  constructor({ topology, speed = 60 }) {
    this.pacer = new Pacer({ speed });
    this.pacer.onMessage = (msg) => {
      // Actions are computed per event before emission (fold order matters).
      if (msg.type === 'event') {
        msg.actions = actionsFor(msg.event, this.ctx);
      }
      this.emit(msg);
    };
    this.topology = topology;
    this.ctx = createCtx(topology);
    this.subscribers = new Set();
    this.events = [];
  }

  get running() {
    return this.pacer.running;
  }
  get paused() {
    return this.pacer.paused;
  }
  get speed() {
    return this.pacer.speed;
  }
  get cursor() {
    return this.pacer.cursor;
  }

  resetCtx() {
    this.ctx = createCtx(this.topology);
  }

  loadEvents(events) {
    this.events = events;
    this.pacer.events = events;
    this.pacer.cursor = 0;
    this.resetCtx();
  }

  subscribe(fn) {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }

  emit(msg) {
    for (const fn of this.subscribers) fn(msg);
  }

  start() {
    this.pacer.start();
  }

  stop() {
    this.pacer.stop();
  }

  control(op, arg) {
    if (op === 'seek' || op === 'restart') this.resetCtx();
    this.pacer.control(op, arg);
  }
}

// Parse a full log file into events (with line numbers and result bodies).
export function loadLogFile(path) {
  const parser = new LogParser();
  return parser.push(fs.readFileSync(path, 'utf8').split('\n'));
}

// Live-tail mode: a Replayer whose queue grows as the log is written.
export class Tailer extends Replayer {
  constructor(opts) {
    super(opts);
    this.logPath = opts.logPath;
    this.offset = 0;
    this.parser = new LogParser();
    this.watcher = null;
    this.pacer.speed = 1;
    this.pending = []; // parsed but unemitted events while paused
  }

  start() {
    this.pacer.running = true;
    this.emit({ type: 'reset', count: 0, tail: true });
    this.poll();
    this.watcher = fs.watchFile(this.logPath, { interval: 1000 }, () => this.poll());
    this.emit(this.pacer.status());
  }

  stop() {
    fs.unwatchFile(this.logPath);
    super.stop();
  }

  control(op, arg) {
    // Pausing a live tail freezes the view while the log keeps growing;
    // resume drains the backlog in one burst before the status update.
    if (op === 'resume' && this.pacer.paused && this.pending.length > 0) {
      const backlog = this.pending;
      this.pending = [];
      for (const ev of backlog) this.emitParsed(ev);
    }
    this.pacer.control(op, arg);
  }

  emitParsed(ev) {
    this.events.push(ev);
    this.pacer.events = this.events;
    const msg = { type: 'event', index: this.events.length - 1, event: ev };
    msg.actions = actionsFor(ev, this.ctx);
    this.emit(msg);
  }

  poll() {
    let text;
    try {
      const fd = fs.openSync(this.logPath, 'r');
      const stat = fs.fstatSync(fd);
      if (stat.size <= this.offset) {
        fs.closeSync(fd);
        return;
      }
      const buf = Buffer.alloc(stat.size - this.offset);
      fs.readSync(fd, buf, 0, buf.length, this.offset);
      fs.closeSync(fd);
      text = buf.toString('utf8');
      this.offset = stat.size;
    } catch {
      return; // file not there (yet); watchFile will retry
    }
    for (const ev of this.parser.push(text.split('\n'))) {
      if (this.pacer.paused) {
        this.pending.push(ev);
        continue;
      }
      this.emitParsed(ev);
    }
    if (!this.pacer.paused) this.emit(this.pacer.status());
  }
}
