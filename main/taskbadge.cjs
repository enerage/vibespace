'use strict';
// Taskbar overlay badge (Windows): the workspace's most urgent agent state, in
// the same colours and shapes as the tab lights. It used to be "last event
// wins" with only red (waiting) and green (done): another agent finishing
// painted over a question, focusing the window wiped it, and working agents
// showed nothing (2026-11-28). Now it is recomputed from every tab on each
// change and stays until the state behind it goes away.
const fs = require('node:fs');
const path = require('node:path');
const U = require('./util.cjs');
const logger = require('./logger.cjs');

// most urgent first; 'done' only means "finished since you last looked"
const ORDER = ['perm', 'question', 'waiting', 'failed', 'working', 'net', 'bg', 'done'];
const LABEL = {
  perm: 'needs your permission', question: 'asks you a question', waiting: 'needs your input',
  failed: 'a turn failed', working: 'working', net: 'waiting for the internet',
  bg: 'background work running', done: 'finished',
};

// ---------- pure ----------
// one tab: base status word (working|waiting|done) + its feed state → kind | null
// (the same rules as the tab light, renderer/workspace/ui/feedui.js lightDetail)
function tabKind(base, f) {
  if (f && f.net) return 'net';
  if (f && f.failure) return 'failed';
  if (base === 'waiting') {
    if (f && f.attention === 'permission') return 'perm';
    if (f && f.attention === 'question') return 'question';
    return 'waiting';
  }
  if (base === 'working') return 'working';
  if (base === 'done' && f && Array.isArray(f.background) && f.background.length) return 'bg';
  return null; // done / idle: only counts as "unseen" (see aggregate)
}

// the window's badge: its most urgent tab, else green when a turn finished
// since the window was last focused, else nothing
function aggregate(kinds, doneUnseen) {
  let best = -1;
  for (const k of kinds) {
    const i = ORDER.indexOf(k);
    if (i >= 0 && (best < 0 || i < best)) best = i;
  }
  if (best >= 0) return ORDER[best];
  return doneUnseen ? 'done' : null;
}

// ---------- icons ----------
const C = { red: '#f85149', amber: '#d29222', green: '#3fb950', blue: '#6e9cff', edge: '#0d1117' };
const dot = (fill) => `<circle cx="12" cy="12" r="10" fill="${fill}" stroke="${C.edge}" stroke-width="2"/>`;
const SVG = {
  perm: dot(C.red) + `<path transform="translate(6 5.5) scale(0.75)" fill="#fff" d="M4 7V5a4 4 0 1 1 8 0v2h1v8H3V7h1Zm2 0h4V5a2 2 0 1 0-4 0v2Z"/>`,
  question: dot(C.red) + `<path d="M9 9.2a3 3 0 1 1 4.4 2.6c-.9.5-1.4 1.1-1.4 2.2" stroke="#fff" stroke-width="2.4" fill="none" stroke-linecap="round"/><circle cx="12" cy="17.6" r="1.5" fill="#fff"/>`,
  waiting: dot(C.red),
  failed: `<rect x="2" y="2" width="20" height="20" rx="5" fill="${C.red}" stroke="${C.edge}" stroke-width="2"/><path d="M8 8l8 8M16 8l-8 8" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/>`,
  working: dot(C.amber),
  net: `<circle cx="12" cy="12" r="9" fill="${C.edge}" stroke="${C.amber}" stroke-width="3.5" stroke-dasharray="5 3.4"/>`,
  bg: `<circle cx="12" cy="12" r="9" fill="${C.edge}" stroke="${C.blue}" stroke-width="3.5" stroke-dasharray="40 17"/>`,
  done: dot(C.green),
};
const files = {}; // kind -> png path
async function ensureIcons() {
  const dir = path.join(U.dataRoot(), 'icons');
  U.ensureDir(dir);
  for (const [kind, body] of Object.entries(SVG)) {
    const file = path.join(dir, `badge-${kind}.png`);
    files[kind] = file;
    if (fs.existsSync(file)) continue;
    try {
      const sharp = require('sharp');
      await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24">${body}</svg>`)).png().toFile(file);
    } catch (e) {
      logger.warn(`badge icon ${kind} failed: ${e.message}`);
    }
  }
}
const iconFor = (kind) => (kind && files[kind] && fs.existsSync(files[kind]) ? files[kind] : null);

module.exports = { tabKind, aggregate, ensureIcons, iconFor, ORDER, LABEL, SVG };
