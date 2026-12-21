// Pure replay pacing engine shared by the live server (replay mode) and the
// standalone export's embedded player. No Node APIs: safe to bundle for the
// browser.
//
// Events carry no timestamps (the ansible log has none), so pacing is
// synthesized per event type and scaled by the speed factor. Retries get a
// longer beat -- they are the visible "waiting for convergence" moments.
//
// Controls: pause, resume, speed, seek (re-emit from index 0 as a burst),
// restart, autoPause ('play' pauses at every play boundary) and step
// (resume until the next play boundary, then pause).

export const BASE_DELAY = {
  marker: 350,
  play: 500,
  task: 220,
  result: 60,
  retry: 900,
  'play-recap': 40,
  recap: 40,
};

export class Pacer {
  constructor({ events = [], speed = 60 } = {}) {
    this.events = events;
    this.speed = speed;
    this.cursor = 0;
    this.running = false;
    this.paused = false;
    this.timer = null;
    this.autoPauseOn = null; // event type to pause at ('play')
    this.autoPauseOnce = false;
    this.onMessage = () => {};
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.emit({ type: 'reset', count: this.events.length });
    this.tick();
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  emit(msg) {
    this.onMessage(msg);
  }

  status() {
    return {
      type: 'status',
      paused: this.paused,
      speed: this.speed,
      cursor: this.cursor,
      count: this.events.length,
      autoPause: this.autoPauseOn,
    };
  }

  control(op, arg) {
    switch (op) {
      case 'pause':
        this.paused = true;
        break;
      case 'resume':
        this.paused = false;
        if (this.running) this.schedule(0);
        break;
      case 'speed':
        this.speed = Math.max(1, Number(arg) || 1);
        break;
      case 'autoPause':
        this.autoPauseOn = arg === 'play' ? 'play' : null;
        break;
      case 'step':
        this.autoPauseOnce = true;
        this.paused = false;
        if (this.running) this.schedule(0);
        break;
      case 'restart':
        this.cursor = 0;
        this.emit({ type: 'reset', count: this.events.length });
        this.paused = false;
        if (this.running) this.schedule(0);
        break;
      case 'seek': {
        const target = Math.max(0, Math.min(Number(arg) || 0, this.events.length));
        this.cursor = 0;
        this.emit({ type: 'reset', count: this.events.length, burst: true });
        for (let i = 0; i < target; i++) this.emitEvent(i);
        this.cursor = target;
        if (!this.paused && this.running) this.schedule(0);
        break;
      }
    }
    this.emit(this.status());
  }

  emitEvent(i) {
    const ev = this.events[i];
    this.emit({ type: 'event', index: i, event: ev });
    this.cursor = i + 1;
  }

  schedule(baseDelayMs) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tick(), baseDelayMs / this.speed);
  }

  tick() {
    if (!this.running || this.paused) return;
    if (this.cursor >= this.events.length) {
      this.emit({ type: 'done' });
      return;
    }
    const i = this.cursor;
    const ev = this.events[i];
    this.emitEvent(i);
    // Pause-at-phase: stop right after a play boundary (or once, for step).
    const boundary =
      (this.autoPauseOn === 'play' || this.autoPauseOnce) && ev.type === 'play' && this.cursor < this.events.length;
    if (this.autoPauseOnce && ev.type === 'play') this.autoPauseOnce = false;
    if (boundary) {
      this.paused = true;
      this.emit(this.status());
      return;
    }
    this.schedule(BASE_DELAY[ev.type] ?? 150);
  }
}
