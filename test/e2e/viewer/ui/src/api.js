// Client data access: live server (fetch) when the viewer runs against the
// Node server, or the embedded blob when the page is a standalone export
// (window.__EGA_EMBED__), e.g. generated with `node index.mjs --export`.

export const EMBED = typeof window !== 'undefined' ? window.__EGA_EMBED__ ?? null : null;

export const hasServer = () => !EMBED;

// Every recorded event that touched a node (host or delegate).
export async function fetchEvents(host) {
  if (EMBED) {
    return EMBED.journal.filter((m) => {
      const ev = m.event;
      if (ev.type !== 'result' && ev.type !== 'retry' && ev.type !== 'recap') return false;
      return ev.host === host || ev.delegate === host;
    });
  }
  const r = await fetch(`/api/events?host=${encodeURIComponent(host)}`);
  return r.ok ? r.json() : [];
}

// Raw ansible.log excerpt around an event index.
export async function fetchLogExcerpt(index, context = 18) {
  if (EMBED) {
    const msg = EMBED.journal.find((m) => m.index === index);
    const lineNo = msg?.event?.lineNo;
    if (!lineNo) return null;
    const lines = EMBED.logLines;
    const from = Math.max(1, lineNo - context);
    const to = Math.min(lines.length, lineNo + context);
    return { path: EMBED.logName, from, to, lineNo, lines: lines.slice(from - 1, to) };
  }
  const r = await fetch(`/api/log?index=${index}&context=${context}`);
  return r.ok ? r.json() : null;
}

// Reference search ("jump into the configs") needs the checkout on disk:
// only available in live mode.
export async function fetchReferences(name) {
  if (EMBED) return null;
  const r = await fetch(`/api/references?name=${encodeURIComponent(name)}`);
  return r.ok ? r.json() : [];
}

// Repo file for the source viewer: live mode only (exports have no checkout).
export async function fetchSource(path) {
  if (EMBED) return null;
  const r = await fetch(`/api/source?path=${encodeURIComponent(path)}`);
  return r.ok ? r.json() : null;
}
