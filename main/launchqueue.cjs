'use strict';
// Launch queue (2026-11-27): other tools and agents ask a workspace window to
// open new agents, each with a name and a first prompt ("open these 4 session
// briefs, 3 min apart"). One file per request in <dataRoot>/launch-queue/:
//   { id, repo, name, prompt, notBefore (ms), addedAt (ms) }
// or a rename of an open tab (2026-12-01, "can tabs be renamed by a command?"):
//   { id, kind: 'rename', repo, from (exact current tab name), to, notBefore, addedAt }
// or a close of an open agent tab (2026-12-02), by exact name or claude session id:
//   { id, kind: 'close', repo, from?, session?, force?, notBefore, addedAt }
// written by scripts/queue-agent.cjs (or anything that writes the same shape).
// Each request is its own file, so writers never race each other, and the
// window that takes one CLAIMS it with a rename first (atomic on the same
// volume): two windows can't both open it.
// Only the process that owns the repo's open window takes its requests; a
// request waits while that window is closed and expires after a day.
const fs = require('node:fs');
const path = require('node:path');
const U = require('./util.cjs');
const logger = require('./logger.cjs');

const MAX_AGE = 24 * 3600 * 1000;
const GAP_MS = 20 * 1000; // at least this far apart per window, even when due together
const dir = () => path.join(U.dataRoot(), 'launch-queue');

// ---------- pure ----------
const normRepo = (p) => path.resolve(String(p || '')).replace(/[\\/]+$/, '').toLowerCase();

// a request file's JSON → a clean request, or null
function parseItem(j) {
  if (!j || typeof j !== 'object') return null;
  const repo = typeof j.repo === 'string' ? j.repo.trim() : '';
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const when = { notBefore: num(j.notBefore) || 0, addedAt: num(j.addedAt) || 0 };
  if (j.kind === 'rename') {
    const from = typeof j.from === 'string' ? j.from.trim().slice(0, 80) : '';
    const to = typeof j.to === 'string' ? j.to.trim().slice(0, 80) : '';
    if (!repo || !from || !to) return null;
    return { kind: 'rename', repo, from, to, name: to, ...when };
  }
  if (j.kind === 'close') {
    const from = typeof j.from === 'string' ? j.from.trim().slice(0, 80) : '';
    const session = typeof j.session === 'string' && /^[0-9a-f-]{8,40}$/i.test(j.session.trim()) ? j.session.trim().toLowerCase() : '';
    if (!repo || (!from && !session)) return null;
    return { kind: 'close', repo, from, session, force: j.force === true, name: from || session, ...when };
  }
  const name = typeof j.name === 'string' ? j.name.trim().slice(0, 80) : '';
  const prompt = typeof j.prompt === 'string' ? j.prompt.trim().slice(0, 4000) : '';
  if (!repo || !prompt) return null;
  // 'claude' (default): only ever starts on a Claude account; 'any' may also
  // land on an API endpoint (z.ai GLM). 2026-12-12: a weekly scheduled launch
  // fired while the Claude login was out, ran on GLM for a week, and died on
  // GLM's own weekly limit. The owner: never again.
  const provider = j.provider === 'any' ? 'any' : 'claude';
  return { kind: 'launch', repo, name: name || 'agent', prompt, provider, ...when };
}

// which of these requests (with their file names) a window on `repoPath` should
// open now: due, not expired, oldest due first. Expired ones are returned
// separately so the caller can delete them.
function pick(items, repoPath, now = Date.now()) {
  const want = normRepo(repoPath);
  const due = [];
  const expired = [];
  for (const it of items) {
    if (normRepo(it.repo) !== want) continue;
    // a day after it was due (or queued, if later): nobody opened that window
    if (now - Math.max(it.addedAt || 0, it.notBefore || 0) > MAX_AGE) { expired.push(it); continue; }
    if (it.notBefore <= now) due.push(it);
  }
  due.sort((a, b) => a.notBefore - b.notBefore || a.addedAt - b.addedAt);
  return { due, expired };
}

// ---------- files ----------
function readAll() {
  let names = [];
  try { names = fs.readdirSync(dir()); } catch { return []; }
  const out = [];
  for (const file of names) {
    if (!file.endsWith('.json')) continue;
    let j = null;
    try { j = JSON.parse(fs.readFileSync(path.join(dir(), file), 'utf8')); } catch { continue; } // half-written: next round
    const it = parseItem(j);
    if (it) out.push({ ...it, file });
  }
  return out;
}

// rename first: only one process can win it
function claim(file) {
  const src = path.join(dir(), file);
  const dst = src + '.taken-' + process.pid;
  try { fs.renameSync(src, dst); } catch { return false; }
  try { fs.rmSync(dst, { force: true }); } catch {}
  return true;
}

// ---------- the loop ----------
const lastLaunch = new Map(); // wsId -> ms
let timer = null;

// windows: () => [{ wsId, repoPath, send(item), rename(item), close(item), claudeAccount() }]
const waitLogged = new Map(); // request file -> ms of the last "waiting" line
function tick(windows) {
  const items = readAll();
  if (!items.length) return;
  const now = Date.now();
  for (const w of windows()) {
    const { due: all, expired } = pick(items, w.repoPath, now);
    for (const it of expired) {
      if (claim(it.file)) logger.info(`launch queue: dropped "${it.name}" for ${w.repoPath} (older than a day)`);
    }
    // renames start nothing: all due ones go at once, no spacing
    for (const it of all.filter(x => x.kind === 'rename')) {
      if (!claim(it.file)) continue;
      logger.info(`launch queue: renaming "${it.from}" → "${it.to}" in ws=${w.wsId}`);
      try { w.rename({ from: it.from, to: it.to }); } catch (e) { logger.warn('launch queue: ' + e.message); }
    }
    // closes too: each one is checked (busy agents are skipped) by the window
    for (const it of all.filter(x => x.kind === 'close')) {
      if (!claim(it.file)) continue;
      logger.info(`launch queue: closing "${it.from || 'session ' + it.session}"${it.force ? ' (force)' : ''} in ws=${w.wsId}`);
      try { w.close({ from: it.from, session: it.session, force: it.force }); } catch (e) { logger.warn('launch queue: ' + e.message); }
    }
    const due = all.filter(x => x.kind !== 'rename' && x.kind !== 'close');
    if (!due.length || now - (lastLaunch.get(w.wsId) || 0) < GAP_MS) continue;
    const it = due[0];
    // Claude-only (the default): wait while no Claude account has room. The
    // request stays queued (and expires a day after it was due, logged), it is
    // never started on the GLM fallback.
    let account = null;
    if (it.provider !== 'any') {
      try { account = w.claudeAccount ? w.claudeAccount() : null; } catch { account = null; }
      if (!account) {
        if (now - (waitLogged.get(it.file) || 0) > 60 * 60 * 1000) {
          waitLogged.set(it.file, now);
          logger.warn(`launch queue: "${it.name}" waits: no Claude account has room (Claude only, never GLM; it drops a day after it was due)`);
        }
        continue;
      }
    }
    if (!claim(it.file)) continue; // another window took it
    waitLogged.delete(it.file);
    lastLaunch.set(w.wsId, now);
    logger.info(`launch queue: opening "${it.name}" in ws=${w.wsId} on ${account || 'the default account'} (${it.prompt.length} chars)`);
    try { w.send({ name: it.name, prompt: it.prompt, account, family: account ? 'anthropic' : null }); } catch (e) { logger.warn('launch queue: ' + e.message); }
  }
}

function start(windows, everyMs = 10 * 1000) {
  if (timer) return;
  timer = setInterval(() => { try { tick(windows); } catch (e) { logger.warn('launch queue: ' + e.message); } }, everyMs);
  if (timer.unref) timer.unref();
}

module.exports = { start, tick, pick, parseItem, normRepo, dir, MAX_AGE, GAP_MS };
