// The live event feed: plays, tasks, results, retries and harness markers as
// they stream from the replay/tail/ARA source. In paced modes (replay,
// exports) rows are clickable: the replay jumps to that event and pauses.

import React from 'react';
import { feedRows } from './state.js';

const statusClass = {
  ok: 'ega-feed-result-ok',
  changed: 'ega-feed-result-changed',
  failed: 'ega-feed-result-failed',
  fatal: 'ega-feed-result-failed',
  skipping: 'ega-feed-result-skipping',
  ignored: 'ega-feed-result-skipping',
  rescued: 'ega-feed-result-skipping',
};

export const TaskFeed = ({ events, currentTask, onSeek }) => {
  const ref = React.useRef(null);
  const rows = React.useMemo(() => feedRows(events), [events]);

  React.useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [events.length]);

  return (
    <div className="ega-feed" ref={ref}>
      {rows.map((r, i) => {
        const clickable = onSeek && r.ev.index != null;
        const onClick = clickable ? () => onSeek(r.ev.index) : undefined;
        const dataIdx = { "data-index": r.ev.index ?? null };
        switch (r.kind) {
          case 'play':
            return (
              <div key={i} className="ega-feed-row ega-feed-play ega-clickable" onClick={onClick} {...dataIdx} title={clickable ? 'Jump here and pause' : undefined}>
                PLAY ▶ {r.name}
              </div>
            );
          case 'marker':
            return (
              <div key={i} className="ega-feed-row ega-feed-marker ega-clickable" onClick={onClick} {...dataIdx} title={clickable ? 'Jump here and pause' : undefined}>
                » {r.name}
              </div>
            );
          case 'task':
            return (
              <div
                key={i}
                className={`ega-feed-row ega-feed-task ega-clickable${r.name === currentTask ? ' ega-current' : ''}`}
                onClick={onClick}
                {...dataIdx}
                title={clickable ? 'Jump here and pause' : undefined}
              >
                TASK {r.name}
              </div>
            );
          case 'result':
            return (
              <div key={i} className={`ega-feed-row ega-clickable ${statusClass[r.ev.status] ?? ''}`} onClick={onClick} {...dataIdx} title={clickable ? 'Jump here and pause' : undefined}>
                {r.ev.status}:{' '}
                <span className="ega-feed-host">[{r.ev.host}{r.ev.delegate ? ` -> ${r.ev.delegate}` : ''}]</span>
                {r.ev.item ? <span className="ega-feed-item"> (item={r.ev.item})</span> : null}
              </div>
            );
          case 'retry':
            return (
              <div key={i} className="ega-feed-row ega-feed-retry ega-clickable" onClick={onClick} {...dataIdx} title={clickable ? 'Jump here and pause' : undefined}>
                ⟳ retrying on <span className="ega-feed-host">[{r.ev.host}]</span> — {r.ev.retriesLeft} left
              </div>
            );
          case 'recap':
            return (
              <div key={i} className="ega-feed-row ega-feed-result-ok ega-clickable" onClick={onClick} {...dataIdx} title={clickable ? 'Jump here and pause' : undefined}>
                {r.ev.line}
              </div>
            );
          default:
            return null;
        }
      })}
    </div>
  );
};
