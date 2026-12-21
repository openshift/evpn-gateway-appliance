// Source viewer: renders a repo file (or a raw ansible.log excerpt) with line
// numbers, jumping to and highlighting the anchor line.

import React from 'react';
import { Button, ButtonVariant, Title, Tooltip } from '@patternfly/react-core';
import { ExternalLinkAltIcon, TimesIcon } from '@patternfly/react-icons';
import { fetchLogExcerpt, fetchSource, hasServer } from './api.js';

export const SourcePanel = ({ target, onClose }) => {
  const [content, setContent] = React.useState(null);
  const [error, setError] = React.useState(null);
  const anchorRef = React.useRef(null);

  React.useEffect(() => {
    if (!target) return;
    let cancelled = false;
    setContent(null);
    setError(null);
    if (target.kind === 'log') {
      fetchLogExcerpt(target.index, target.context ?? 18)
        .then((data) => {
          if (cancelled) return;
          if (!data) throw new Error('no log context for this event');
          setContent(data);
        })
        .catch((e) => !cancelled && setError(String(e.message ?? e)));
    } else if (!hasServer()) {
      setError('standalone export: open repo files in the live viewer');
    } else {
      fetchSource(target.path)
        .then((data) => {
          if (cancelled) return;
          if (!data) throw new Error('not found');
          setContent(data);
        })
        .catch((e) => !cancelled && setError(String(e.message ?? e)));
    }
    return () => {
      cancelled = true;
    };
  }, [target?.kind, target?.path, target?.index]);

  React.useEffect(() => {
    if (content && anchorRef.current) {
      anchorRef.current.scrollIntoView({ block: 'center' });
    }
  }, [content]);

  if (!target) {
    return (
      <div className="ega-panel">
        <p className="ega-muted">
          Nothing open. Pick a config link from a node or link panel to jump into its
          source here.
        </p>
      </div>
    );
  }

  const isLog = target.kind === 'log';
  const line = isLog ? content?.lineNo : target.line;
  const from = isLog ? content?.from ?? 1 : 1;

  return (
    <div className="ega-panel ega-source-panel">
      <div className="ega-panel-head ega-source-head">
        <div>
          <Title headingLevel="h3" size="lg">
            {isLog ? 'ansible.log context' : (content?.path ?? target.path)?.split('/').slice(-1)[0]}
          </Title>
          <div className="ega-source-path">{content?.path ?? target.path}{isLog ? ` (±${target.context ?? 18} lines)` : ''}</div>
        </div>
        <div>
          {content?.path && !isLog ? (
            <Tooltip content={<div>Open the file on the current branch on GitHub</div>}>
              <Button
                variant={ButtonVariant.plain}
                onClick={() => window.open(`https://github.com/openshift/evpn-gateway-appliance/blob/main/${content.path}`, '_blank')}
              >
                <ExternalLinkAltIcon />
              </Button>
            </Tooltip>
          ) : null}
          <Button variant={ButtonVariant.plain} onClick={onClose} aria-label="Close source view">
            <TimesIcon />
          </Button>
        </div>
      </div>

      {error ? (
        <p className="ega-error">Could not open: {error}</p>
      ) : content === null ? (
        <p className="ega-muted">loading…</p>
      ) : (
        <pre className="ega-code">
          {content.lines.map((l, i) => {
            const no = from + i;
            const isAnchor = line != null && no === line;
            return (
              <div
                key={no}
                ref={isAnchor ? anchorRef : null}
                className={`ega-code-line${isAnchor ? ' ega-code-anchor' : ''}`}
              >
                <span className="ega-code-no">{no}</span>
                <span className="ega-code-text">{l || ' '}</span>
              </div>
            );
          })}
        </pre>
      )}
    </div>
  );
};
