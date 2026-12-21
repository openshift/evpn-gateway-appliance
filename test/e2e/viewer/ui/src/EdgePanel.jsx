// Details for the selected link: what it is (physical/BGP session/VXLAN),
// which clab endpoints it joins, its status timeline, and config references
// for both endpoints.

import React from 'react';
import { Title, EmptyState, EmptyStateVariant, EmptyStateHeader, EmptyStateBody } from '@patternfly/react-core';
import { SearchIcon, AngleRightIcon } from '@patternfly/react-icons';
import { STATUS_TEXT } from './state.js';
import { fetchReferences, hasServer } from './api.js';

const KIND_LABEL = {
  physical: 'Physical link (clab)',
  session: 'BGP session',
  overlay: 'VXLAN overlay path',
};

export const EdgePanel = ({ link, state, onSeek, onOpenSource, onGoNode }) => {
  const [refs, setRefs] = React.useState(null);

  React.useEffect(() => {
    if (!link || !hasServer()) return;
    let cancelled = false;
    setRefs(null);
    Promise.all(
      [link.source, link.target].map((n) => fetchReferences(n))
    ).then(([a, b]) => {
      if (cancelled) return;
      // merge, dedupe by path:line, cap
      const seen = new Set();
      const merged = [];
      for (const r of [...(a ?? []), ...(b ?? [])]) {
        const key = `${r.path}:${r.lineNo}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(r);
        if (merged.length >= 40) break;
      }
      setRefs(merged);
    });
    return () => {
      cancelled = true;
    };
  }, [link?.id]);

  if (!link) {
    return (
      <EmptyState variant={EmptyStateVariant.sm}>
        <EmptyStateHeader titleText="No link selected" headingLevel="h4" />
        <EmptyStateBody>Select a link in the topology to see its endpoints, status timeline and the configs that define it.</EmptyStateBody>
      </EmptyState>
    );
  }

  const status = state?.linkStates[link.id] ?? 'up';
  const timeline = state?.edgeHistory[link.id] ?? [];

  return (
    <div className="ega-panel">
      <div className="ega-panel-head">
        <Title headingLevel="h3" size="xl">
          {link.source} <span className="ega-link-arrow">──</span> {link.target}
        </Title>
        <div className="ega-chip-row">
          <span className={`ega-chip ega-chip-${status}`}>{status === 'active' ? STATUS_TEXT.active : STATUS_TEXT[status] ?? status}</span>
          <span className="ega-chip ega-chip-role">{KIND_LABEL[link.kind] ?? link.kind}</span>
          {link.label ? <span className="ega-chip ega-chip-role">{link.label}</span> : null}
        </div>
      </div>

      {link.endpoints ? (
        <p className="ega-detail">
          Joins <code>{link.endpoints[0]}</code> to <code>{link.endpoints[1]}</code> as defined in the lab topology.
        </p>
      ) : link.note ? (
        <p className="ega-detail">{link.note}</p>
      ) : null}

      <div className="ega-endpoint-row">
        {link.kind === 'overlay' ? (
          <span className="ega-muted">Logical path: end-to-end VXLAN data-plane checks.</span>
        ) : (
          <>
            <a onClick={() => onGoNode(link.source)}>{link.source}</a>
            <span className="ega-muted">{KIND_LABEL[link.kind] ?? ''}</span>
            <a onClick={() => onGoNode(link.target)}>{link.target}</a>
          </>
        )}
      </div>

      <div className="ega-section">
        <div className="ega-section-title">Status timeline</div>
        <div className="ega-section-hint">{onSeek ? `${timeline.length} transition${timeline.length === 1 ? '' : 's'} — click to jump there and pause` : `${timeline.length} transition${timeline.length === 1 ? '' : 's'}`}</div>
        {timeline.length === 0 ? (
          <span className="ega-muted">No state changes recorded yet.</span>
        ) : (
          timeline.map((t, i) => (
            <div key={i} className="ega-timeline-row" onClick={onSeek ? () => onSeek(t.index) : undefined} style={onSeek ? undefined : { cursor: 'default' }}>
              <span className={`ega-chip ega-chip-${t.status}`}>{t.status}</span>
              <span className="ega-timeline-task">{t.task}</span>
              <span className="ega-muted">#{t.index}</span>
            </div>
          ))
        )}
      </div>

      <div className="ega-section">
        <div className="ega-section-title">Configs</div>
        {!hasServer() ? (
          <p className="ega-hint">Standalone export: reference search needs the live viewer.</p>
        ) : refs === null ? (
          <span className="ega-muted"><SearchIcon /> searching the checkout…</span>
        ) : refs.length === 0 ? (
          <span className="ega-muted">No references to these nodes in this checkout.</span>
        ) : (
          <>
            <p className="ega-hint">
              <SearchIcon /> references to <code>{link.source}</code> / <code>{link.target}</code> in this checkout:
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
      </div>
    </div>
  );
};
