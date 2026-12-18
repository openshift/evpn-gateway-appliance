// Parser for the e2e lane's ansible.log (the default ansible callback output that
// entrypoint_e2e.sh tee's per scenario), plus harness ">>" markers.
//
// Recognized shapes:
//   >> marker text
//   PLAY [name] ********
//   TASK [name] ******** / RUNNING HANDLER [name] ********
//   ok|changed|failed|fatal|skipping|ignored: [host] / [host -> delegate(ip)] => (item=X) => {...}
//   FAILED - RETRYING: [host -> delegate]: task (n retries left).
//   PLAY RECAP *** followed by "host : ok=x changed=y ..." lines
//
// Multi-line result bodies ("=> { ... }") are captured into ev.body, and every
// event carries ev.lineNo (1-based line in the log) so the UI can jump into the
// raw log around any event.
//
// Host strings are normalized: "relay-a -> appliance-b(172.20.20.12)" becomes
// { host: 'relay-a', delegate: 'appliance-b' }.

const ANSI = /\u001b\[[0-9;]*m/g;

export function stripAnsi(line) {
  return line.replace(ANSI, '');
}

const PLAY_RE = /^PLAY \[(?<name>.+)\]\s*\**$/;
const TASK_RE = /^(?:TASK|RUNNING HANDLER) \[(?<name>.+)\]\s*\**$/;
const RESULT_RE = /^(?<status>ok|changed|failed|fatal|skipping|ignored|rescued):\s\[(?<host>[^\]]+)\]/;
const BODY_OPEN_RE = /=>\s*\{\s*$/;
const RETRY_RE = /^FAILED - RETRYING: \[(?<host>[^\]]+)\]: (?<task>.*) \((?<left>\d+) retries? left\)\./;
const RECAP_RE = /^(?<host>\S+)\s*:\s*(?<rest>ok=\d+.*)$/;
const MARKER_RE = /^>> (?<text>.*)$/;

// "relay-a -> appliance-b(172.20.20.12)" -> { host: 'relay-a', delegate: 'appliance-b' }
export function splitHost(hostRaw) {
  let host = hostRaw;
  let delegate = null;
  const arrow = hostRaw.indexOf('->');
  if (arrow >= 0) {
    delegate = cleanHostname(hostRaw.slice(arrow + 2).trim());
    host = hostRaw.slice(0, arrow).trim();
  }
  host = cleanHostname(host);
  return { host, delegate };
}

function cleanHostname(h) {
  // strip trailing "(172.20.20.11)" address annotation
  return h.replace(/\(\S+\)$/, '').trim();
}

// Parse one line. `state` is shared across calls of one parse session; it tracks
// whether we are inside a multi-line result body.
export function parseLine(line, state) {
  line = stripAnsi(line);
  if (!line) return null;

  // Inside a multi-line result body: keep consuming lines until the closing brace.
  if (state?.body) {
    state.body.push(line);
    if (line.trim() === '}') {
      const body = state.body.join('\n');
      state.body = null;
      return { type: 'body-end', body };
    }
    return null;
  }

  const marker = line.match(MARKER_RE);
  if (marker) return { type: 'marker', text: marker.groups.text };

  if (state?.inRecap) {
    if (RECAP_RE.test(line)) {
      return { type: 'recap', host: line.match(RECAP_RE).groups.host, line };
    }
    state.inRecap = false;
  }
  if (/^PLAY RECAP\s*\**$/.test(line)) {
    if (state) state.inRecap = true;
    return { type: 'play-recap' };
  }

  const retry = line.match(RETRY_RE);
  if (retry) {
    const { host, delegate } = splitHost(retry.groups.host);
    return { type: 'retry', host, delegate, task: retry.groups.task, retriesLeft: Number(retry.groups.left) };
  }

  const result = line.match(RESULT_RE);
  if (result) {
    const { host, delegate } = splitHost(result.groups.host);
    const itemMatch = line.match(/=> \(item=(?<item>[^)]*)\)/);
    if (BODY_OPEN_RE.test(line) && state) state.body = [];
    return {
      type: 'result',
      status: result.groups.status,
      host,
      delegate,
      item: itemMatch ? itemMatch.groups.item : null,
      line,
    };
  }

  const play = line.match(PLAY_RE);
  if (play) return { type: 'play', name: play.groups.name.trim() };

  const task = line.match(TASK_RE);
  if (task) return { type: 'task', name: task.groups.name.trim() };

  return null;
}

// A short, human-friendly label for a task: drop the "collection.role :" prefix.
export function taskLabel(name) {
  const idx = name.lastIndexOf(' : ');
  return idx >= 0 ? name.slice(idx + 3) : name;
}

// Stateful parser: feed it log lines (all at once, or chunk by chunk while the
// file grows). Emits events with lineNo, task/play context and multi-line
// result bodies attached to their result event.
export class LogParser {
  constructor() {
    this.state = { inRecap: false, body: null };
    this.currentTask = null;
    this.currentPlay = null;
    this.pendingResult = null;
    this.lineNo = 0;
  }

  push(lines) {
    const events = [];
    for (const raw of lines) {
      this.lineNo += 1;
      const ev = parseLine(raw, this.state);
      if (!ev) continue;
      ev.lineNo = this.lineNo;
      if (ev.type === 'task') {
        this.currentTask = ev.name;
        this.pendingResult = null;
      } else if (ev.type === 'play') {
        this.currentPlay = ev.name;
        this.currentTask = null;
        this.pendingResult = null;
      }
      ev.task = this.currentTask ? taskLabel(this.currentTask) : null;
      ev.play = this.currentPlay;

      if (ev.type === 'body-end') {
        if (this.pendingResult) {
          this.pendingResult.body = ev.body;
          this.pendingResult = null;
        }
        continue;
      }
      if (ev.type === 'result' && this.state.body) {
        this.pendingResult = ev;
      }
      events.push(ev);
    }
    return events;
  }
}

// Parse a whole log file into events (replay mode).
export function parseLog(text) {
  const parser = new LogParser();
  return parser.push(text.split('\n'));
}
