'use strict';
// "↻ Restart all" (launcher, 2026-12-21): restart every open workspace window
// at once, e.g. so every agent picks up a new Claude Code version. Each window
// does the same relaunch as its own ↻ Restart (conversations resume).
//
// Who is open: the board files (<dataRoot>/board/<wsId>.json, main/board.cjs),
// written by every workspace window, a 60 s heartbeat, deleted on close; one
// older than 2 min is a crashed window. The appupdate process registry would
// be exact but only runs in packaged builds.
// The request: <dataRoot>/restart-all.json { at, order: [wsId], by }. Every
// workspace process watches it; one listed in `order` restarts after
// index × STAGGER_MS, so ten windows don't resume all their agents in the same
// second. A request older than REQUEST_TTL_MS, or from before this process
// started, is ignored (a window opened later must not restart on an old file).
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const U = require('./util.cjs');
const logger = require('./logger.cjs');

const STAGGER_MS = 4000;
const REQUEST_TTL_MS = 2 * 60 * 1000;
const BOARD_FRESH_MS = 2 * 60 * 1000;
const file = () => path.join(U.dataRoot(), 'restart-all.json');
const boardDir = () => path.join(U.dataRoot(), 'board');
const startedAt = Date.now();

// open workspaces and their busy agents (working / waiting for an answer)
function openWorkspaces(now = Date.now()) {
  let names = [];
  try { names = fs.readdirSync(boardDir()); } catch { return []; }
  const out = [];
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    let j = null;
    try { j = JSON.parse(fs.readFileSync(path.join(boardDir(), n), 'utf8')); } catch {}
    if (!j || !j.wsId || !(now - (j.updatedAt || 0) < BOARD_FRESH_MS)) continue;
    const busy = (Array.isArray(j.agents) ? j.agents : [])
      .filter(a => a && (a.status === 'working' || a.status === 'waiting'))
      .map(a => ({ name: a.name || '?', status: a.status }));
    out.push({ wsId: j.wsId, name: j.name || j.wsId, busy });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// Windows started BEFORE this feature existed never watch the request file
// (seen on its first use, 2026-12-21: 1 of 7 windows restarted). So the
// launcher also supervises: a window whose process is still the same one well
// after its slot gets a normal close (WM_CLOSE: its own close path saves the
// tabs, like clicking ✕) and is opened again, which resumes its agents just
// like a restart. Never a forced kill: a window that won't close is left alone.
const GRACE_MS = 15000;
const CLOSE_WAIT_MS = 20000;

// pid of each running workspace process of this exe: { wsId: pid } (Windows)
function workspacePids() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') { resolve({}); return; }
    const exe = path.basename(process.execPath).replace(/'/g, "''");
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const cmd = `Get-CimInstance Win32_Process -Filter "Name='${exe}'" | Select-Object ProcessId, CommandLine | ConvertTo-Json -Compress`;
    execFile(ps, ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout: 20000, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
      const map = {};
      let list = [];
      try { list = JSON.parse(String(out || '').trim() || '[]'); } catch {}
      if (!Array.isArray(list)) list = [list];
      for (const p of list) {
        const line = String((p && p.CommandLine) || '');
        if (/--type=/.test(line)) continue;
        const m = /--workspace=(\S+)/.exec(line);
        if (m && Number.isInteger(p.ProcessId)) map[m[1].replace(/"/g, '')] = p.ProcessId;
      }
      resolve(map);
    });
  });
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function closeAndReopen(wsId, pid, reopen) {
  logger.info(`restart all: ${wsId} (pid ${pid}) did not restart by itself (older code): closing it normally`);
  await new Promise((r) => execFile('taskkill', ['/PID', String(pid)], { windowsHide: true, timeout: 15000 }, () => r()));
  const until = Date.now() + CLOSE_WAIT_MS;
  while (alive(pid) && Date.now() < until) await sleep(500);
  if (alive(pid)) { logger.warn(`restart all: ${wsId} did not close within ${CLOSE_WAIT_MS / 1000} s; left as it is`); return false; }
  await sleep(1500); // its single-instance lock and files are released
  reopen(wsId);
  logger.info(`restart all: ${wsId} reopened`);
  return true;
}

// reopen(wsId): the launcher's own "Open" (index.cjs launchWorkspaceProcess)
async function request(order, { reopen = null } = {}) {
  const ids = [...new Set((order || []).filter(x => typeof x === 'string' && x))];
  if (!ids.length) return { ok: false, error: 'No open workspace to restart.' };
  const pids = reopen ? await workspacePids() : {};
  const at = Date.now();
  U.writeJsonAtomic(file(), { at, order: ids, by: process.pid });
  logger.info(`restart all: requested for ${ids.join(', ')}`);
  if (reopen) {
    ids.forEach((wsId, i) => {
      const pid = pids[wsId];
      if (!pid) return;
      setTimeout(() => {
        if (alive(pid)) closeAndReopen(wsId, pid, reopen).catch((e) => logger.warn(`restart all: ${wsId}: ${e.message}`));
      }, i * STAGGER_MS + GRACE_MS);
    });
  }
  return { ok: true, count: ids.length };
}

// pure: when (ms from now) this workspace should restart for request r, or null
function delayFor(r, wsId, now = Date.now(), since = startedAt) {
  if (!r || !Array.isArray(r.order) || typeof r.at !== 'number') return null;
  if (r.at <= since || now - r.at > REQUEST_TTL_MS) return null;
  const i = r.order.indexOf(wsId);
  if (i < 0) return null;
  return Math.max(0, r.at + i * STAGGER_MS - now);
}

let watching = false;
let handled = 0;
function watch(wsId, onRestart) {
  if (watching || !wsId) return;
  watching = true;
  const check = () => {
    let r = null;
    try { r = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return; }
    if (!r || r.at === handled) return;
    const ms = delayFor(r, wsId);
    if (ms === null) return;
    handled = r.at;
    logger.info(`restart all: this window restarts in ${Math.round(ms / 1000)} s`);
    setTimeout(() => { try { onRestart(); } catch (e) { logger.warn('restart all failed: ' + e.message); } }, ms).unref?.();
  };
  fs.watchFile(file(), { interval: 1000 }, check);
}

module.exports = { openWorkspaces, request, watch, delayFor, STAGGER_MS, REQUEST_TTL_MS };
