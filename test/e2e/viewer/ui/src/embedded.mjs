// Embedded player for standalone exports: same pacing/controls as the live
// server's replayer (shared pure Pacer), fed from the journal baked into the
// page. Emits the same message shapes the SSE stream sends.

import { Pacer } from '../../server/pacing.mjs';
import { EMBED } from './api.js';

// Spyglass's html lens embeds each artifact in a srcdoc iframe with no height
// (browser default: ~150px) and waits for the page to report its height:
//   window.parent.postMessage({ id: <its iframe id>, height: <px> }, '*')
// (see prow's pkg/spyglass/lenses/html/html.ts). Without this the viewer
// renders as a 150px sliver -- masthead over a clipped canvas, i.e. "empty".
// The lens collapses the section on the first report (by design); expanding
// it then shows a properly sized viewer. No-ops outside an iframe (plain
// file:// opens) and in cross-origin embeds.
export function participateInLensResize() {
  if (!EMBED || window.parent === window) return;
  const report = (height) => {
    const id = window.frameElement?.id;
    if (!id || !Number.isFinite(height) || height <= 0) return;
    try {
      window.parent.postMessage({ id, height }, '*');
    } catch {
      /* cross-origin parent: not the Spyglass lens, ignore */
    }
  };
  // A full-size canvas: the app sizes itself by 100vh of the iframe, so give
  // it a real viewport. Clamp for small screens, then refine once laid out.
  const initial = Math.max(640, Math.min(960, Math.round(window.screen?.height * 0.8) || 880));
  report(initial);
  window.setTimeout(() => {
    const h = document.documentElement.scrollHeight;
    if (h > 120) report(Math.max(initial, Math.min(h, 1400)));
  }, 1500);
}

export class EmbeddedViewer {
  constructor() {
    if (!EMBED) throw new Error('no embedded run in this page');
    this.pacer = new Pacer({ speed: 60 });
    this.pacer.events = EMBED.journal.map((m) => m.event);
    this.subscriber = () => {};
    this.pacer.onMessage = (msg) => {
      if (msg.type === 'event') {
        msg.actions = EMBED.journal[msg.index]?.actions ?? [];
      }
      this.subscriber(msg);
    };
  }

  subscribe(fn) {
    this.subscriber = fn;
    return () => (this.subscriber = () => {});
  }

  start() {
    this.pacer.start();
  }

  control(op, arg) {
    this.pacer.control(op, arg);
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
  get count() {
    return this.pacer.count ?? EMBED.journal.length;
  }
}
