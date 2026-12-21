// EGA e2e topology viewer -- app shell.
// Two runtimes, one UI:
//   live     against the Node server (replay / tail / ARA over SSE)
//   embedded a standalone export (window.__EGA_EMBED__) with a baked-in run
// Both feed the same fold; controls dispatch to whichever runtime is active.

import React from 'react';
import {
  Page,
  PageSection,
  Masthead,
  MastheadMain,
  MastheadBrand,
  MastheadContent,
  Title,
  Button,
  ButtonVariant,
  Switch,
  Tabs,
  Tab,
  TabTitleText,
  Form,
  FormGroup,
  TextInput,
  Radio,
  Tooltip,
} from '@patternfly/react-core';
import { Select, SelectOption, SelectVariant } from '@patternfly/react-core/deprecated';
import {
  PlayIcon,
  PauseIcon,
  SyncAltIcon,
  InfoCircleIcon,
  AngleDoubleRightIcon,
} from '@patternfly/react-icons';
import { TopologyCanvas } from './TopologyCanvas.jsx';
import { TaskFeed } from './TaskFeed.jsx';
import { NodePanel } from './NodePanel.jsx';
import { EdgePanel } from './EdgePanel.jsx';
import { SourcePanel } from './SourcePanel.jsx';
import { GlossaryPanel } from './GlossaryPanel.jsx';
import { PhaseRibbon } from './PhaseRibbon.jsx';
import { createInitialState, applyEvent } from './state.js';
import { EMBED, hasServer, fetchSource } from './api.js';
import { EmbeddedViewer } from './embedded.mjs';

const App = () => {
  const embedded = !!EMBED;
  const embeddedRef = React.useRef(null);

  const [topologies, setTopologies] = React.useState(embedded ? [EMBED.topology] : []);
  const [topology, setTopology] = React.useState(embedded ? EMBED.topology : null);
  const [state, setState] = React.useState(embedded ? createInitialState(EMBED.topology) : null);
  const [status, setStatus] = React.useState(
    embedded ? { mode: 'replay', count: EMBED.count, paused: false, speed: 60 } : { mode: 'idle' }
  );
  const [selection, setSelection] = React.useState(null); // {type:'node'|'edge', id}
  const [sourceView, setSourceView] = React.useState(null); // {kind:'file',path,line} | {kind:'log',index}
  const [tab, setTab] = React.useState('feed');
  const [speed, setSpeed] = React.useState(60);
  const [scrubValue, setScrubValue] = React.useState(0);
  const [epoch, setEpoch] = React.useState(0);
  const [sourceForm, setSourceForm] = React.useState({
    topologyId: 'multihoming',
    mode: 'replay',
    logPath: '',
    araUrl: 'http://127.0.0.1:8000',
  });
  const [topoOpen, setTopoOpen] = React.useState(false);

  // Load topology list + default topology (live mode only).
  React.useEffect(() => {
    if (embedded) return;
    fetch('/api/topologies')
      .then((r) => r.json())
      .then((list) => {
        setTopologies(list);
        const def = list.find((t) => t.id === 'multihoming') ?? list[0];
        if (def) setSourceForm((f) => ({ ...f, topologyId: def.id }));
        return fetch(`/api/topology/${def.id}`).then((r) => r.json());
      })
      .then((topo) => {
        setTopology(topo);
        setState(createInitialState(topo));
      })
      .catch((e) => console.error(e));
  }, []);

  // Message handler shared by the SSE stream and the embedded player.
  const handleMsg = React.useCallback(
    (msg) => {
      if (msg.type === 'reset') {
        setState((s) => (topology ? createInitialState(topology) : s));
        setStatus((st) => ({ ...st, ...msg }));
        setEpoch((e) => e + 1);
        return;
      }
      if (msg.type === 'status') {
        setStatus((st) => ({ ...st, ...msg }));
        if (typeof msg.speed === 'number') setSpeed(msg.speed);
        return;
      }
      if (msg.type === 'event') {
        setState((s) => {
          if (!s) return s;
          // Skip journal replays of events already folded (index is monotonic
          // after a reset).
          if (msg.index < s.cursor) return s;
          return applyEvent(s, msg, topology);
        });
        setScrubValue(msg.index + 1);
        return;
      }
      if (msg.type === 'idle') {
        setStatus({ mode: 'idle' });
        return;
      }
      if (msg.type === 'error') {
        setStatus((st) => ({ ...st, error: msg.message }));
      }
    },
    [topology]
  );

  // Subscribe: SSE in live mode, the embedded player in exports.
  React.useEffect(() => {
    if (embedded) {
      const v = new EmbeddedViewer();
      embeddedRef.current = v;
      v.subscribe(handleMsg);
      v.start();
      return () => v.subscribe(() => {})();
    }
    const es = new EventSource('/api/stream');
    es.onmessage = (m) => handleMsg(JSON.parse(m.data));
    return () => es.close();
  }, [handleMsg, embedded]);

  const control = (op, arg) => {
    if (embedded) {
      embeddedRef.current?.control(op, arg);
      return;
    }
    fetch('/api/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op, arg }),
    });
  };

  const startSource = (body) =>
    fetch('/api/source', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then((r) => (r.ok ? r.json() : r.json().then((e) => Promise.reject(e))));

  const onTopologyChange = async (id) => {
    setTopoOpen(false);
    const topo = await fetch(`/api/topology/${id}`).then((r) => r.json());
    setTopology(topo);
    setState(createInitialState(topo));
    setSelection(null);
    setSourceView(null);
    setSourceForm((f) => ({ ...f, topologyId: id }));
  };

  const currentPhase = React.useMemo(() => {
    if (!state || state.phases.length === 0) return -1;
    let cur = -1;
    state.phases.forEach((p, i) => {
      if (p.startIndex <= state.cursor) cur = i;
    });
    return cur;
  }, [state]);

  const currentTask = React.useMemo(() => {
    if (!state) return null;
    for (let i = state.events.length - 1; i >= 0; i--) {
      if (state.events[i].type === 'task') return state.events[i].name;
    }
    return null;
  }, [state]);

  // Canvas selection: node ids are bare, edge ids are "edge-<linkId>".
  const onSelect = (id) => {
    if (!id) {
      setSelection(null);
      return;
    }
    if (id.startsWith('edge-')) {
      setSelection({ type: 'edge', id: id.slice('edge-'.length) });
      setTab('details');
    } else {
      setSelection({ type: 'node', id });
      setTab('details');
    }
  };

  const selectedNode = selection?.type === 'node' ? topology?.nodes.find((n) => n.id === selection.id) ?? null : null;
  const selectedLink = selection?.type === 'edge' ? topology?.links.find((l) => l.id === selection.id) ?? null : null;

  const openSource = (path, line) => {
    setSourceView({ kind: 'file', path, line });
    setTab('source');
  };
  const openLog = (index) => {
    setSourceView({ kind: 'log', index, context: 18 });
    setTab('source');
  };

  const autoPauseOn = status.autoPause === 'play';
  const canControl = status.mode !== 'idle';
  // Pacing controls only make sense where events are paced: replay mode and
  // standalone exports. Live tail freezes through the pause button instead.
  const canPace = status.mode === 'replay' || embedded;

  // Jump to an event and pause there: every time-navigation affordance (feed
  // rows, ribbon phases, node/edge timelines, scrubber release) lands in
  // inspect mode instead of immediately running away from the moment.
  const seekTo = (idx) => {
    if (!canPace) return;
    control('pause');
    control('seek', idx);
  };

  return (
    <Page header={
      <Masthead>
        <MastheadMain>
          <MastheadBrand>
            <span style={{ fontWeight: 700 }}>EGA</span>
            <span style={{ opacity: 0.7 }}> e2e topology viewer</span>
            {embedded ? <span style={{ opacity: 0.5, marginLeft: 8, fontSize: 12 }}>(standalone export — {EMBED.topology?.id})</span> : null}
          </MastheadBrand>
        </MastheadMain>
        <MastheadContent>
          <div className="ega-controls" style={{ width: '100%', justifyContent: 'flex-end' }}>
            {!embedded && (
              <Select
                variant={SelectVariant.single}
                aria-label="Topology"
                onToggle={() => setTopoOpen((o) => !o)}
                onSelect={(_e, id) => onTopologyChange(id)}
                selections={topology?.id ?? []}
                isOpen={topoOpen}
                width="280px"
              >
                {topologies.map((t) => (
                  <SelectOption key={t.id} value={t.id}>{t.name}</SelectOption>
                ))}
              </Select>
            )}
            <Button
              variant={status.paused ? ButtonVariant.primary : ButtonVariant.secondary}
              onClick={() => control(status.paused ? 'resume' : 'pause')}
              isDisabled={!canControl}
            >
              {status.paused ? <PlayIcon /> : <PauseIcon />}
            </Button>
            <Tooltip content={<div>Play until the next phase boundary, then pause</div>}>
              <Button
                variant={ButtonVariant.secondary}
                onClick={() => control('step')}
                isDisabled={!canPace}
              >
                <AngleDoubleRightIcon />
              </Button>
            </Tooltip>
            <Tooltip content={<div>Pause automatically at every phase (play) boundary</div>}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <Switch
                  aria-label="Pause at each phase"
                  isChecked={autoPauseOn}
                  isDisabled={!canPace}
                  onChange={(_event, checked) => control('autoPause', checked ? 'play' : 'off')}
                />
                pause per phase
              </span>
            </Tooltip>
            <Tooltip content={<div>Playback speed multiplier</div>}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="range"
                  min={1}
                  max={240}
                  value={speed}
                  style={{ width: 110 }}
                  onChange={(e) => setSpeed(Number(e.target.value))}
                  onMouseUp={() => control('speed', speed)}
                  onTouchEnd={() => control('speed', speed)}
                  disabled={!canPace}
                />
                {speed}x
              </span>
            </Tooltip>
            <Button
              variant={ButtonVariant.control}
              onClick={() => control('restart')}
              isDisabled={!canControl || status.mode === 'tail'}
            >
              <SyncAltIcon />
            </Button>
            <input
              type="range"
              className="ega-scrubber"
              min={0}
              max={state?.count || status.count || 0}
              value={scrubValue}
              onChange={(e) => setScrubValue(Number(e.target.value))}
              onMouseUp={() => canPace && seekTo(scrubValue)}
              onTouchEnd={() => canPace && seekTo(scrubValue)}
              disabled={!canPace}
              aria-label="Scrub through the run"
            />
            <span style={{ fontSize: 12, color: '#c7c9cb', minWidth: 90, textAlign: 'right' }}>
              {scrubValue}/{state?.count ?? status.count ?? 0} events
            </span>
          </div>
        </MastheadContent>
      </Masthead>
    }>
      {status.mode === 'idle' ? (
        <PageSection>
          <Title headingLevel="h2" size="lg">Pick a source</Title>
          <p style={{ color: '#c7c9cb', maxWidth: 720, marginBottom: 16 }}>
            Replay a finished e2e <code>ansible.log</code> at a chosen speed, tail one while the lane runs,
            or follow a live run through an ARA API server (enable recording with <code>EGA_ARA_API</code>,
            see the README).
          </p>
          <Form isHorizontal style={{ maxWidth: 760 }}>
            <FormGroup label="Topology">
              <Select
                variant={SelectVariant.single}
                aria-label="Topology for source"
                onToggle={() => setTopoOpen((o) => !o)}
                onSelect={(_e, id) => setSourceForm((f) => ({ ...f, topologyId: id }))}
                selections={sourceForm.topologyId}
                isOpen={topoOpen}
              >
                {topologies.map((t) => (
                  <SelectOption key={t.id} value={t.id}>{t.name}</SelectOption>
                ))}
              </Select>
            </FormGroup>
            <FormGroup label="Mode">
              <Radio
                id="mode-replay"
                name="mode"
                label="Replay a finished log"
                isChecked={sourceForm.mode === 'replay'}
                onChange={() => setSourceForm((f) => ({ ...f, mode: 'replay' }))}
              />
              <Radio
                id="mode-tail"
                name="mode"
                label="Tail a live log"
                isChecked={sourceForm.mode === 'tail'}
                onChange={() => setSourceForm((f) => ({ ...f, mode: 'tail' }))}
              />
              <Radio
                id="mode-ara"
                name="mode"
                label="Follow an ARA server"
                isChecked={sourceForm.mode === 'ara'}
                onChange={() => setSourceForm((f) => ({ ...f, mode: 'ara' }))}
              />
            </FormGroup>
            {sourceForm.mode !== 'ara' && (
              <FormGroup label="ansible.log path">
                <TextInput
                  value={sourceForm.logPath}
                  aria-label="Log path"
                  placeholder="/tmp/ega/work/multihoming/lab/ansible.log"
                  onChange={(v) => setSourceForm((f) => ({ ...f, logPath: v }))}
                />
              </FormGroup>
            )}
            {sourceForm.mode === 'ara' && (
              <FormGroup label="ARA API URL">
                <TextInput
                  value={sourceForm.araUrl}
                  aria-label="ARA URL"
                  onChange={(v) => setSourceForm((f) => ({ ...f, araUrl: v }))}
                />
              </FormGroup>
            )}
            <FormGroup>
              <Button
                variant="primary"
                onClick={() =>
                  startSource({
                    mode: sourceForm.mode,
                    topologyId: sourceForm.topologyId,
                    logPath: sourceForm.logPath,
                    araUrl: sourceForm.araUrl,
                    speed,
                  }).catch((e) => setStatus((st) => ({ ...st, error: e.error })))
                }
              >
                Start
              </Button>
              {status.error ? (
                <span style={{ color: '#ff5a5a', marginLeft: 12 }}>{status.error}</span>
              ) : null}
            </FormGroup>
          </Form>
        </PageSection>
      ) : (
        <div className="ega-app" style={{ height: 'calc(100vh - 76px)' }}>
          <PhaseRibbon
            phases={state?.phases ?? []}
            currentPhase={currentPhase}
            onSeek={canPace ? seekTo : null}
            count={state?.count}
          />
          <div className="ega-main">
            <div className="ega-canvas-wrap">
              {topology && state ? (
                <TopologyCanvas
                  topology={topology}
                  state={state}
                  onSelect={onSelect}
                  selectedId={selection ? (selection.type === 'node' ? selection.id : `edge-${selection.id}`) : null}
                />
              ) : null}
              <div className="ega-legend">
                <span className="ega-legend-item"><span className="ega-dot ega-dot-unknown" /> unknown</span>
                <span className="ega-legend-item"><span className="ega-dot ega-dot-provisioning" /> provisioning</span>
                <span className="ega-legend-item"><span className="ega-dot ega-dot-up" /> up</span>
                <span className="ega-legend-item"><span className="ega-dot ega-dot-degraded" /> degraded / recovering</span>
                <span className="ega-legend-item"><span className="ega-dot ega-dot-down" /> down</span>
                <span className="ega-legend-item"><span className="ega-dot ega-dot-df" /> DF</span>
                <span className="ega-legend-item">
                  <svg width="34" height="8"><line x1="0" y1="4" x2="34" y2="4" stroke="#7d8590" strokeWidth="1.5" strokeDasharray="5 4" /></svg>
                  BGP session
                </span>
                <span className="ega-legend-item">
                  <svg width="34" height="8"><line x1="0" y1="4" x2="34" y2="4" stroke="#92d400" strokeWidth="3" strokeDasharray="8 5" /></svg>
                  VXLAN data path
                </span>
                <Tooltip content={<GlossaryMini />}>
                  <span className="ega-legend-item" style={{ cursor: 'help' }}>
                    <InfoCircleIcon /> what am I looking at?
                  </span>
                </Tooltip>
              </div>
            </div>
            <div className={`ega-side-panel${tab === 'source' ? ' ega-side-wide' : ''}`}>
              <Tabs activeKey={tab} onSelect={(_e, k) => setTab(k)} style={{ padding: '0 16px' }}>
                <Tab eventKey="feed" title={<TabTitleText>Feed</TabTitleText>} />
                <Tab eventKey="details" title={<TabTitleText>Details</TabTitleText>} />
                <Tab eventKey="source" title={<TabTitleText>Source</TabTitleText>} />
                <Tab eventKey="glossary" title={<TabTitleText>Glossary</TabTitleText>} />
              </Tabs>
              {tab === 'feed' ? <TaskFeed events={state?.events ?? []} currentTask={currentTask} onSeek={canPace ? seekTo : null} /> : null}
              {tab === 'details' && selection?.type === 'node' ? (
                <NodePanel
                  node={selectedNode}
                  state={state}
                  topology={topology}
                  epoch={epoch}
                  onSeek={canPace ? seekTo : null}
                  onOpenSource={openSource}
                  onOpenLog={openLog}
                />
              ) : null}
              {tab === 'details' && selection?.type === 'edge' ? (
                <EdgePanel
                  link={selectedLink}
                  state={state}
                  onSeek={canPace ? seekTo : null}
                  onOpenSource={openSource}
                  onGoNode={(id) => onSelect(id)}
                />
              ) : null}
              {tab === 'details' && !selection ? (
                <div className="ega-panel">
                  <p className="ega-muted">Select a node or link in the topology to inspect it.</p>
                </div>
              ) : null}
              {tab === 'source' ? (
                <SourcePanel target={sourceView} onClose={() => { setSourceView(null); setTab('details'); }} />
              ) : null}
              {tab === 'glossary' ? <GlossaryPanel /> : null}
            </div>
          </div>
        </div>
      )}
    </Page>
  );
};

const GlossaryMini = () => (
  <div style={{ maxWidth: 320, fontSize: 12 }}>
    The lane deploys two EVPN appliances as one Ethernet Segment behind an edge
    LACP bundle, relays carrying the BGP EVPN control plane, and kind-hosted
    speakers on the cloud side. Click any node or link for its details,
    timeline and the configs that define it; watch nodes turn red as the test
    takes links down, then recover. See the Glossary tab for the terms.
  </div>
);

export default App;
