// Export-only CLI for the e2e lane: bakes an ansible.log into the standalone
// viewer HTML. Deliberately does NOT import index.mjs (which pulls express):
// the CI image runs this without any npm install for the server package.
//
// Usage:
//   node export-cli.mjs --export <ansible.log> --topology <id> --out <file.html>
//
// EGA_VIEWER_CLAB_DIR overrides where clab topologies are read from (defaults
// to this checkout's test/e2e/topology). The lane points it at its staged lab
// dir so the export matches the topology that actually ran.

import { exportStandalone } from './export.mjs';

function arg(name, def = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const logPath = arg('export');
const topologyId = arg('topology');
const outPath = arg('out');
if (!logPath || !outPath) {
  console.error('usage: node export-cli.mjs --export <ansible.log> --topology <id> --out <file.html>');
  process.exit(2);
}

try {
  const { events, bytes, topology } = exportStandalone({
    logPath,
    topologyId: topologyId ?? 'multihoming',
    outPath,
  });
  console.log(`standalone export: ${outPath} (${(bytes / 1024 / 1024).toFixed(1)} MiB, ${events} events, topology ${topology})`);
} catch (e) {
  console.error(`error: ${e.message ?? e}`);
  process.exit(1);
}
