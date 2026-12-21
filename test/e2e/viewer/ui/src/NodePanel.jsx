// Details for the selected node: status timeline (click to seek the replay),
// the full recorded activity with expandable task output, recap stats, curated
// config sources and a repo reference search ("jump into the configs").

import React from 'react';
import { Title, Button, ButtonVariant, EmptyState, EmptyStateVariant, EmptyStateHeader, EmptyStateBody, Tooltip } from '@patternfly/react-core';
import { ExternalLinkAltIcon, SearchIcon, AngleRightIcon } from '@patternfly/react-icons';
import { STATUS_TEXT } from './state.js';
import { fetchEvents, fetchReferences, hasServer } from './api.js';

const STATUS_CLASS = {
  up: 'ega-chip-up',
  down: 'ega-chip-down',
  degraded: 'ega-chip-degraded',
  recovering: 'ega-chip-degraded',
  provisioning: 'ega-chip-provisioning',
  unknown: 'ega-chip-unknown',
  active: 'ega-chip-active',
};

const statusClass = (s) => STATUS_CLASS[s] ?? STATUS_CLASS.unknown;

export const NodePanel = ({ node, state, topology, epoch, onSeek, onOpenSource, onOpenLog }) => {
  const [archive, setArchive] = React.useState(null);
  const [refs, setRefs] = React.useState(null);
  const [expanded, setExpanded] = React.useState(() => new Set());
  const [activityLimit, setActivityLimit] = React.useState(40);
  const refreshTick = Math.floor((state?.cursor ?? 0) / 25);

  React.useEffect(() => {
    if (!node) return;
    let cancelled = false;
    setArchive(null);
    setRefs(null);
    setExpanded(new Set());
    setActivityLimit(40);
    fetchEvents(node.id)
      .then((rows) => !cancelled && setArchive(rows))
      .catch(() => !cancelled && setArchive([]));
    fetchReferences(node.id)
      .then((rows) => !cancelled && setRefs(Array.isArray(rows) ? rows : []))
      .catch(() => !cancelled && setRefs([]));
    return () => {
      cancelled = true;
    };
  }, [node?.id, epoch, refreshTick]);

  if (!node) {
    return (
      <EmptyState variant={EmptyStateVariant.sm}>
        <EmptyStateHeader titleText="No node selected" headingLevel="h4" />
        <EmptyStateBody>Select a node in the topology to see its role, live status, activity and the configs that define it.</EmptyStateBody>
      </EmptyState>
    );
  }

  const status = state?.nodeStatus[node.id] ?? 'unknown';
  const badges = state?.badges[node.id] ?? {};
  const timeline = state?.history[node.id] ?? [];
  const recap = (archive ?? []).filter((r) => r.event.type === 'recap').slice(-1)[0];
  const activity = (archive ?? []).filter((r) => r.event.type === 'result' || r.event.type === 'retry');

  const toggle = (i) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });

  return (
    <div className="ega-panel">
      <div className="ega-panel-head">
        <Title headingLevel="h3" size="xl">{node.label}</Title>
        <div className="ega-chip-row">
          <span className={`ega-chip ${statusClass(status)}`}>{STATUS_TEXT[status] ?? status}</span>
          <span className="ega-chip ega-chip-role">{node.role}</span>
          {badges.df ? <span className="ega-chip ega-chip-df">DF</span> : null}
          {badges.crash ? <span className="ega-chip ega-chip-crash">FRR crashed</span> : null}
        </div>
        {badges.df ? (
          <p className="ega-hint">Designated Forwarder for the shared Ethernet Segment.</p>
        ) : null}
      </div>
      <p className="ega-detail">{node.detail}</p>

      {topology?.snapshotNote ? <p className="ega-snapshot">{topology.snapshotNote}</p> : null}

      <Section title="Status timeline" hint={onSeek ? `${timeline.length} transition${timeline.length === 1 ? '' : 's'} — click to jump there and pause` : `${timeline.length} transition${timeline.length === 1 ? '' : 's'}`}>
        {timeline.length === 0 ? (
          <span className="ega-muted">No state changes recorded yet.</span>
        ) : (
          timeline.map((t, i) => (
            <div key={i} className="ega-timeline-row" onClick={onSeek ? () => onSeek(t.index) : undefined} style={onSeek ? undefined : { cursor: 'default' }}>
              <span className={`ega-chip ${statusClass(t.status)}`}>{t.status}</span>
              <span className="ega-timeline-task">{t.task}</span>
              <span className="ega-muted">#{t.index}</span>
            </div>
          ))
        )}
      </Section>

      {recap ? (
        <Section title="Play recap" hint={recap.event.host}>
          <pre className="ega-recap">{recap.event.line}</pre>
        </Section>
      ) : null}

      <Section title="Configs" hint="definitions, roles and checks">
        {(node.sources ?? []).map((src, i) => {
          // Repo files need the live server; exports keep external links only.
          if (src.path && !hasServer()) return null;
          return (
            <div key={i} className="ega-source-row">
              {src.url ? (
                <a href={src.url} target="_blank" rel="noreferrer">
                  <ExternalLinkAltIcon /> {src.label}
                </a>
              ) : (
                <a onClick={() => onOpenSource(src.path)}>
                  <AngleRightIcon /> {src.label}
                </a>
              )}
              {src.path ? <span className="ega-muted ega-path">{src.path}</span> : null}
            </div>
          );
        })}
        {!hasServer() ? (
          <p className="ega-hint">
            Standalone export: reference search and the source viewer need the
            live viewer (run the server against a checkout).
          </p>
        ) : refs === null ? (
          <span className="ega-muted"><SearchIcon /> searching the checkout…</span>
        ) : refs.length === 0 ? (
          <span className="ega-muted">No references to <code>{node.id}</code> in this checkout.</span>
        ) : (
          <>
            <p className="ega-hint">
              <SearchIcon /> referenced in this checkout ({refs.length} file{refs.length === 1 ? '' : 's'}) — click to open:
            </p>
            {refs.map((r, i) => (
              <div key={i} className="ega-source-row">
                <a onClick={() => onOpenSource(r.path, r.lineNo)}>
                  <AngleRightIcon /> {r.path.split('/').slice(-2).join('/')}:{r.lineNo}
                </a>
                <span className="ega-ref-text">{r.text}</span>
              </div>
            ))}
          </>
        )}
      </Section>

      <Section title="Activity" hint={`${activity.length} recorded results — expand for full task output`}>
        {archive === null ? (
          <span className="ega-muted">loading…</span>
        ) : (
          <>
            {activity.slice(-activityLimit).map((r) => {
              const ev = r.event;
              const isOpen = expanded.has(r.index);
              return (
                <div key={r.index} className="ega-activity-row">
                  <div className="ega-activity-head" onClick={() => ev.body && toggle(r.index)}>
                    <span className={`ega-activity-status ega-status-${ev.type === 'retry' ? 'retry' : ev.status}`}>
                      {ev.type === 'retry' ? `⟳${ev.retriesLeft}` : ev.status}
                    </span>
                    <span className="ega-activity-task">{ev.task}</span>
                    {ev.delegate ? <span className="ega-muted">→ {ev.delegate}</span> : null}
                    {ev.item ? <span className="ega-muted ega-item">(item={ev.item})</span> : null}
                    {ev.lineNo ? (
                      <Tooltip content={<div>Show the raw ansible.log around this task</div>}>
                        <Button
                          variant={ButtonVariant.plain}
                          className="ega-log-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenLog(r.index);
                          }}
                        >
                          log
                        </Button>
                      </Tooltip>
                    ) : null}
                  </div>
                  {isOpen && ev.body ? <pre className="ega-body">{ev.body}</pre> : null}
                </div>
              );
            })}
            {activity.length > activityLimit ? (
              <Button variant={ButtonVariant.link} onClick={() => setActivityLimit((n) => n + 80)}>
                show {Math.min(80, activity.length - activityLimit)} more of {activity.length}
              </Button>
            ) : null}
          </>
        )}
      </Section>
    </div>
  );
};

const Section = ({ title, hint, children }) => (
  <div className="ega-section">
    <div className="ega-section-title">{title}</div>
    {hint ? <div className="ega-section-hint">{hint}</div> : null}
    {children}
  </div>
);
