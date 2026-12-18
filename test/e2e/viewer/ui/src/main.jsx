import React from 'react';
import { createRoot } from 'react-dom/client';
import '@patternfly/react-core/dist/styles/base.css';
import '@patternfly/react-topology/dist/esm/css/topology-components.css';
import '@patternfly/react-topology/dist/esm/css/topology-view.css';
import '@patternfly/react-topology/dist/esm/css/topology-controlbar.css';
import '@patternfly/react-topology/dist/esm/css/topology-side-bar.css';
import './styles.css';
import App from './App.jsx';
import { EMBED } from './api.js';
import { participateInLensResize } from './embedded.mjs';

createRoot(document.getElementById('root')).render(<App />);

// Join the Spyglass html-lens resize protocol when the export is embedded
// (see embedded.mjs for the protocol details).
if (EMBED) {
  participateInLensResize();
}
