# EGA e2e topology viewer

A live view of the e2e lane: the lab topology on a canvas, colored by what the
run is doing to it. When the multihoming test takes appliance-a's access link
down, kills its FRR container, or disconnects a relay, you watch it go red,
watch the surviving nodes converge, and watch recovery — next to the ansible
task feed, phase by phase.

Built for learning the lane as much as for debugging it: the glossary tab
explains every EVPN concept the test exercises (ES, DF, VTEP, BFD, Type-1/2/4
routes), and selecting a node shows its role and recent activity.

```text
  ┌────────────────────────────────────────────────────────────────────┐
  │ masthead: topology ▾   ▶/⏸   speed ▬▬▬○  ↻   scrubber ▬▬▬○  512/1503│
  │ ribbon:  [Validate inputs] [Deploy cloud infra] [Deploy appliance]…│
  │ ┌────────────────────────────────────────────┐ ┌─────────────────┐ │
  │ │   ON-PREM      TRANSPORT FABRIC    CLOUD   │ │ Feed | Node | ▾ │ │
  │ │  edge-host ──┬── appliance-a ═══╗ tgw      │ │ ▶ PLAY …        │ │
  │ │             └── appliance-b ═══╣═╝ │ ╲     │ │ TASK Take the…  │ │
  │ │        (LACP ES)     ‖BGP‖  relay-a  ╲    │ │ changed:[relay-a]│ │
  │ │                            relay-b   kind │ │ ⟳ retrying …    │ │
  │ │        ═══▶ VXLAN edge-host ⇢ ha-probe    │ │                 │ │
  │ └────────────────────────────────────────────┘ └─────────────────┘ │
  └────────────────────────────────────────────────────────────────────┘
```

## What you can do

- **Watch the run**: nodes pulse by state (provisioning blue, up green, degraded
  amber, down red), DF and FRR-crash badges appear, BGP sessions render dashed,
  and the VXLAN path animates when traffic checks pass. Pause, scrub, change
  speed, or click a phase in the ribbon to jump anywhere in the run.
- **Click any node** for its full story: status timeline (each transition names
  the task that caused it and jumps the replay there), every recorded result
  with expandable full task output, the host's play recap, and — the
  "jump into the configs" part — curated links to the clab definition, the
  deploying role, and every reference to the node found in the checkout, each
  opening the file in the source viewer anchored to the line.
- **Step through tests**: the *pause per phase* switch stops the replay at every
  play boundary; the *step* button plays to the next phase and stops. The
  scrubber and phase ribbon still jump anywhere directly.
- **Click any link** for its kind (physical clab link, BGP session, VXLAN
  path), its endpoints, and its own status timeline.
- **Follow the log**: every result row has a `log` button that opens the raw
  `ansible.log` excerpt around that task, highlighted.

## Lane coverage

| Lane | Topology | Rules |
| --- | --- | --- |
| `multihoming` (relay HA, kind speakers) | sidecar + clab merge | failover narrative (DF, FRR crash, relay outages) |
| `kind` | sidecar + clab merge (+ kind speakers) | generic lifecycle |
| `ipsec` | sidecar + clab merge (+ tunnel sessions) | generic lifecycle |
| `emulated` | sidecar + clab merge (+ EVPN session) | generic lifecycle |

Every lane gets the generic rules: nodes light up as the run provisions them,
harness markers flip states, and **any failed/unreachable task paints its node
amber until it recovers** — so failing health checks show on the canvas
regardless of curation. The failover-specific rules are keyed by task name and
host attribution, so they apply to whichever lane runs those tasks.

## Where the model comes from (and what is hand-written)

- The containerlab files in `test/e2e/topology/` are the source of truth:
  nodes, links and interfaces are parsed from them on every page load, so
  editing a topology and refreshing the browser updates the canvas.
- Sidecars in `server/topologies/` add *presentation*: roles, groups,
  coordinates, virtual nodes (kind pods, logical sessions) and curated config
  links.
- The rules engine (`server/rules.mjs`) is intentionally hand-written: mapping
  "this task means that node went down" is lane knowledge, expressed as
  data (task-name patterns + host attribution), not code paths. The generic
  rules cover every lane; curated ones layer the failover narrative on top.

## Maintenance and couplings

The viewer is fail-soft by design: almost nothing crashes it, so the risk is
silent decay, not errors. `make check` enforces the drift-prone couplings; the
rest are derived or documented here.

**Enforced by the selftest** (`server/selftest.mjs`, wired into `make check`
via `test/unit/test_viewer_rules.py`):

- every task-name rule still matches real task text in `test/ansible` —
  renaming a task fails CI instead of silently breaking the view;
- every marker rule still matches a harness `echo` line;
- a synthetic log folds into the expected actions (parser shapes, host and
  delegate attribution, marker lifecycle, generic failure rules).

**Derived where the data already knows** (no maintenance):

- node roles fall back to name-pattern inference (`appliance*` → vtep,
  `relay*` → relay, `speaker*` → speaker, …), so new or renamed clab nodes
  render correctly without a sidecar edit;
- ARA results carry their delegated host, so live-mode attribution matches
  the log parser;
- clab files drive nodes/links on every page load.

**Deliberately hand-written** (lane knowledge, kept as data in `rules.mjs`):
what each failover task means for a node — the task regexes. Every task rule is cross-checked against the real task text on this branch.

**External contracts** (marked where used):

- the Spyglass `html`-lens artifact pattern — entrypoint and Dockerfile
  comments;
- ansible's default-callback output format — a pinned `ansible-core` bump
  away from changing; breaks loudly (empty parse);
- Vite's dist shape for the export inliner — breaks loudly (the export throws
  on any un-inlined asset reference);
- PatternFly v5 / react-topology APIs — breaks loudly (image build fails);
- ARA's API shapes — pinned `ara==1.8.0` in the EE recipe so drift is a
  deliberate bump, not a surprise.

## Standalone export (CI artifacts, no server)

Any log can be baked into a single self-contained HTML file that runs the same
UI with an embedded player — no Node server, works from `file://` or as a
static artifact:

```bash
node index.mjs --export <lab_dir>/ansible.log --topology multihoming --out viewer.html
```

That is the bridge to CI: the e2e lane already tee's `ansible.log` into the
artifact dir Prow serves, so anyone can download a run's log from the Prow
page, export it locally, and share the HTML (in a PR, on a static host, or
back into artifacts). In exports, the embedded player drives the same
controls (pause, step, speed, scrub); reference search and the repo source
viewer need the live server against a checkout.

### Spyglass exposure (path A)

The e2e lane also emits the export automatically: `entrypoint_e2e.sh` writes
`e2e-viewer-summary.html` into `EGA_ARTIFACT_DIR/<scenario>/` after each
scenario, using the UI dist baked into the CI image (`Dockerfile.ci`).

**The file name is load-bearing**: OpenShift Prow's Spyglass has an `html`
lens that renders artifacts matching `.*-summary.*\.html` inline on the job
page (see the lens regex list in `openshift/release`
`core-services/prow/02_config/_config.yaml`). Riding that existing pattern
("path A") means no `openshift/release` change is needed. If the name ever
changes, that config needs a matching one-line regex — the entrypoint and
Dockerfile comments mark this coupling.

Best-effort by design: a failed export logs a warning and never fails the
lane. The export reflects the topology that actually ran — the viewer reads
the staged clab file from the scenario's lab dir.

## Three sources, one viewer

| Mode | What it shows | When to use |
| --- | --- | --- |
| `replay` | A finished `ansible.log` paced at a chosen speed, scrubber + phase ribbon | Reviewing a run, demos, learning the lane |
| `tail` | The `ansible.log` a lane is writing right now | Watching a run in progress |
| `ara` | Results streamed by the [ARA](https://github.com/ansible-community/ara) callback while the lane runs | Structured live view (host attribution, per-task detail) |

Replay works with zero integration — the parser reads the default-callback
output that `entrypoint_e2e.sh` already tee's to `${lab_dir}/ansible.log`, plus
the `>>` harness markers. The rules engine maps task names and their result
hosts ("`changed: [relay-a]`", "`ok: [localhost -> appliance-a]`") to node
states. ARA mode needs the opt-in callback wiring below.

## Quickstart

```bash
# once
cd test/e2e/viewer/server && npm install
cd ../ui && npm install && npm run build

# replay a lane's log (try one speed first; 60x ≈ 2 min for a full lane)
cd ../server
node index.mjs --topology multihoming --log <lab_dir>/ansible.log --speed 60
# → http://127.0.0.1:8899

# tail a run in progress
node index.mjs --topology multihoming --tail <lab_dir>/ansible.log

# follow an ARA server
node index.mjs --topology multihoming --ara http://127.0.0.1:8000
```

Start it with no flags to pick a source from the UI. In dev, run `npm run dev`
in `ui/` for hot reload (proxies `/api` to the server).

The default `multihoming` topology is the curated sidecar for the relay-HA
lane: nodes and links come from `test/e2e/topology/multihoming.clab.yml`, and
the sidecar adds layout, the kind pods and the logical sessions. Every
`topology/*.clab.yml` is also auto-discovered (grid layout, generic rules), so
the other lanes can be viewed today and curated sidecars can be added beside it.

## Enabling ARA recording in the lane (opt-in)

ARA Records Ansible streams every play/task/result to an API server as the
lane runs. CI is unaffected — recording activates only when `EGA_ARA_API` is
set.

**1.** Start a server reachable from the lab host (the EE runs `--net=host`):

```bash
mkdir -p ~/.ara/server
podman run -d --name ara-server -p 8000:8000 \
  -v ~/.ara/server:/opt/ara:Z docker.io/recordsansible/ara-api:latest
```

**2.** Run the lane with the env var. The EE ships the `ara` callback at a stable
path (`ANSIBLE_CALLBACK_PLUGINS=/usr/local/share/ara-callback-plugins` in
the EE image; `entrypoint_e2e.sh` wires the env):

```bash
EGA_ARA_API=http://127.0.0.1:8000 bash test/e2e/run.sh
```

**3.** Point the viewer at it: `node index.mjs --topology multihoming --ara http://127.0.0.1:8000`
— or browse the ARA UI itself at the same URL.

Security note: ARA records task output. The lane's keys are test-only by
design (`TEST_ONLY_EGA_IPSEC` guard), but keep the ARA server local and
ephemeral, and never point it at a lane that handles real credentials.

## How it fits together

```text
ansible.log (tee'd)      ARA API server           clab topology files
      │ replay/tail            │ ara                     │
      ▼                        ▼                         ▼
  ┌──────────────────── server (Node/Express) ──────────────────┐
  │ parse.mjs   line → events      topology.mjs  clab+sidecars  │
  │ rules.mjs   events → graph actions (down/up/DF/…)           │
  │ replay.mjs  pacing, seek;  ara.mjs  live polling            │
  └───────────────┬─────────────────────────────────────────────┘
                  │ SSE: reset | event+actions | status | done
                  ▼
  ┌────────────── ui (React + PatternFly react-topology) ──────┐
  │ state.js folds the stream; TopologyCanvas reflects it into  │
  │ the graph; TaskFeed/NodePanel/Glossary/PhaseRibbon panels    │
  └──────────────────────────────────────────────────────────────┘
```

- **Fold model:** every SSE message is an event plus the graph actions it
  triggers. The client folds messages into state, so *seek* is just
  re-folding from a reset — the scrubber and phase ribbon jump anywhere in
  the run, and a page reload replays the journal server-side.
- **Rules** (`server/rules.mjs`) are regex + host-attribution rules keyed by
  topology family. Adding a new lane's semantics means adding rules, not
  code paths: match task names, resolve the node from the result host or
  `delegate_to`, emit actions.
- **Topologies** (`server/topologies/`) are JSON sidecars; standalone ones
  carry the whole node/link model (used for the relay-HA snapshot), others
  merge presentation data onto a `clab` file, which stays the source of
  truth. Sidecars can carry curated `sources` per node (repo paths open in
  the built-in source viewer; URLs open externally), and the parser + rules
  expose everything else (line numbers, result bodies, timelines) that the
  detail panels show.
- **Endpoints** for the panels: `/api/events?host=` (every recorded result
  for a node, with bodies), `/api/references?name=` (grep of the checkout,
  the "jump into the configs" list), `/api/source?path=` (file viewer,
  anchored), `/api/log?index=` (raw log excerpt around an event).

## Repo layout

```text
viewer/
├── README.md               this file
├── server/                 Express API + SSE + parsers (npm install)
│   ├── index.mjs           CLI + endpoints
│   ├── parse.mjs           ansible.log line parser
│   ├── rules.mjs           event → graph-action rules
│   ├── replay.mjs          pacing engine + live tail
│   ├── ara.mjs             ARA API adapter
│   ├── topology.mjs        sidecar + clab loader
│   └── topologies/         curated topology snapshots
└── ui/                     Vite + React + PatternFly (npm install && npm run build)
    └── src/                App, canvas, feed, node/edge panels, source viewer, glossary, ribbon
```

Node-only dev tool: nothing here runs in CI, and `make check` ignores it.
Keep commits to this directory self-contained.
