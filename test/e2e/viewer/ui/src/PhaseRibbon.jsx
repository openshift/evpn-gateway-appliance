// Phase ribbon: one segment per PLAY, clickable to seek the replay there.
// A null onSeek (live tail mode) renders passive segments.

import React from 'react';

export const PhaseRibbon = ({ phases, currentPhase, onSeek, count }) => {
  if (phases.length === 0) {
    return <div className="ega-ribbon" />;
  }
  return (
    <div className="ega-ribbon">
      {phases.map((p, i) => (
        <div
          key={i}
          className={`ega-ribbon-segment${i === currentPhase ? ' ega-current' : i < currentPhase ? ' ega-done' : ''}`}
          title={p.name}
          onClick={onSeek ? () => onSeek(p.startIndex) : undefined}
          style={onSeek ? undefined : { cursor: 'default', opacity: 0.75 }}
        >
          {p.name}
        </div>
      ))}
    </div>
  );
};
