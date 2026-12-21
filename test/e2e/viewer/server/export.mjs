// Standalone export: bake a parsed run (topology + events with actions + the
// raw log lines) into a single self-contained HTML file. Opened from disk or
// served as a static artifact (e.g. straight off a Prow artifacts page), it
// runs the same UI with an embedded player -- no Node server needed.
//
// The bundle (ui/dist) must be built first: `npm run build` in ui/.
//
// Two entrypoints share this: index.mjs --export (dev) and export-cli.mjs
// (the e2e lane's artifact step, deliberately free of the express dependency).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadLogFile } from './replay.mjs';
import { getTopology } from './topology.mjs';
import { createCtx, actionsFor } from './rules.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(here, '..', 'ui', 'dist');

const MIME = {
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
};

export function buildStandalone({ topology, journal, logLines, logName, distDir }) {
  let html = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');

  // Inline the JS bundle.
  html = html.replace(/<script[^>]*src="(\/?assets\/[^"]+)"[^>]*>\s*<\/script>/g, (_m, src) => {
    const js = fs.readFileSync(path.join(distDir, src.replace(/^\//, '')), 'utf8');
    return `<script type="module">\n${js.replace(/<\/script>/g, '<\\/script>')}\n</script>`;
  });

  // Inline the CSS, turning font/asset urls into data URIs so the file works
  // from file:// or any static host.
  html = html.replace(/<link[^>]*rel="stylesheet"[^>]*href="(\/?assets\/[^"]+)"[^>]*>/g, (_m, href) => {
    let css = fs.readFileSync(path.join(distDir, href.replace(/^\//, '')), 'utf8');
    css = css.replace(/url\((['"]?)(\/?assets\/[^)'"]+)\1\)/g, (__m, _q, p) => {
      const ext = path.extname(p).toLowerCase();
      const data = fs.readFileSync(path.join(distDir, p.replace(/^\//, '')));
      return `url(data:${MIME[ext] ?? 'application/octet-stream'};base64,${data.toString('base64')})`;
    });
    return `<style>\n${css}\n</style>`;
  });

  // Modulepreload hints are useless in a single file.
  html = html.replace(/<link[^>]*rel="modulepreload"[^>]*>/g, '');

  // Completeness check: every referenced asset must have been inlined. Vite's
  // dist shape is a build-time contract; if a Vite upgrade changes it, fail
  // the export loudly instead of shipping a page with broken references.
  for (const leftover of html.matchAll(/(?:src|href)="(\/?assets\/[^"]+)"/g)) {
    throw new Error(`export inliner missed an asset: ${leftover[1]}`);
  }
  if (/url\((['"]?)(\/?assets\/)/.test(html)) {
    throw new Error('export inliner missed a CSS asset reference');
  }

  // The Spyglass html lens uses the artifact's <title> as its section header
  // (see prow's pkg/spyglass/lenses/html). The viewer's masthead already
  // carries the brand, so the title is just the scenario/topology name.
  const title = topology.id;
  html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${title}</title>`);

  const embed = { topology, journal, logLines, logName, count: journal.length };
  const embedJson = JSON.stringify(embed).replace(/</g, '\\u003c');
  html = html.replace('<head>', `<head>\n<script>window.__EGA_EMBED__=${embedJson};</script>`);

  return html;
}

// Full export pipeline: parse the log, fold it through the rules engine, and
// write the standalone HTML. Returns { events, bytes }.
export function exportStandalone({ logPath, topologyId, outPath, distDir = DIST_DIR }) {
  const topo = getTopology(topologyId);
  if (!topo) throw new Error(`unknown topology: ${topologyId}`);
  if (!fs.existsSync(logPath)) throw new Error(`log not found: ${logPath}`);
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error(`UI not built (missing ${distDir}/index.html); run \`npm install && npm run build\` in test/e2e/viewer/ui`);
  }

  const events = loadLogFile(logPath);
  const ctx = createCtx(topo);
  const journal = events.map((event, index) => ({
    type: 'event',
    index,
    event,
    actions: actionsFor(event, ctx),
  }));
  const logLines = fs.readFileSync(logPath, 'utf8').split('\n');
  const html = buildStandalone({
    topology: topo,
    journal,
    logLines,
    logName: path.basename(logPath),
    distDir,
  });
  fs.writeFileSync(outPath, html);
  return { events: journal.length, bytes: html.length, topology: topo.id };
}
