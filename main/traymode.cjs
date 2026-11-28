'use strict';
// "Hide from taskbar" (⚙, per workspace, Windows; 2026-11-28). The window drops
// its taskbar button and gets an icon in the notification area (the tray, right
// of the taskbar) instead: for a project you work on but don't want on show.
//   - tray icon = the workspace logo, with the taskbar badge's dot in its corner
//     (the overlay badge needs a taskbar button, so it moves here); the tooltip
//     names the workspace and its most urgent agent state
//   - click = bring the window up; minimize = hide it to the tray (a minimized
//     window with no taskbar button would sit as a stray title bar)
//   - right-click: Show / Hide / Show in taskbar again / Close workspace
// A pinned taskbar shortcut stays pinned: only the running window's button goes.
// Alt+Tab still lists the window.
const crypto = require('node:crypto');
const path = require('node:path');
const { execFile } = require('node:child_process');
const U = require('./util.cjs');
const { Tray, Menu, nativeImage } = require('electron');
const logger = require('./logger.cjs');

// A stable GUID per workspace AND executable: Windows keeps the user's "show
// this icon on the taskbar" choice by it (without one every VibeSpace window is
// the same electron.exe icon). Electron: an unsigned exe's GUID is tied to the
// exe path, so a dev run and the installed app must not share one.
function trayGuid(wsId, exePath = process.execPath) {
  const h = crypto.createHash('sha256').update('vibespace-tray|' + wsId + '|' + exePath.toLowerCase()).digest('hex');
  const v = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16); // RFC 4122 variant
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${v}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const on = new Map(); // BrowserWindow.id -> state (see enable)

const isOn = (win) => Boolean(win && !win.isDestroyed() && on.has(win.id));

// the workspace logo (.ico; nativeImage reads ICO on Windows) at 32 px, with the
// badge PNG in the bottom-right corner; scaleFactor 2 = 16 px on a 100 % screen
async function trayImage(ws, badgeFile) {
  const base = nativeImage.createFromPath((ws && ws.iconPath) || '');
  if (base.isEmpty()) return badgeFile ? nativeImage.createFromPath(badgeFile) : nativeImage.createEmpty();
  const png = base.resize({ width: 32, height: 32, quality: 'best' }).toPNG();
  if (!badgeFile) return nativeImage.createFromBuffer(png, { scaleFactor: 2 });
  try {
    const sharp = require('sharp');
    const dot = await sharp(badgeFile).resize(19, 19).png().toBuffer();
    const out = await sharp(png).composite([{ input: dot, gravity: 'southeast' }]).png().toBuffer();
    return nativeImage.createFromBuffer(out, { scaleFactor: 2 });
  } catch (e) {
    logger.warn('tray badge failed: ' + e.message);
    return nativeImage.createFromBuffer(png, { scaleFactor: 2 });
  }
}

// Windows 11 puts a new tray icon under the ^ overflow arrow. The user asked
// for it next to the clock, so the first time Windows lists this icon (its
// NotifyIconSettings key carries our GUID) we set IsPromoted=1 = the same switch
// as Settings → Taskbar → Other system tray icons. ONCE per icon GUID (recorded
// in <dataRoot>/tray-promoted.json): explorer itself writes IsPromoted=0 when it
// re-registers an icon, so the registry can't tell "never set" from "the user
// hid it". After that one time the user's choice in Settings wins.
// Verified 2026-11-28: explorer moves the icon out of the overflow at once.
const REG_ROOT = 'HKCU\\Control Panel\\NotifyIconSettings';
const reg = (args) => new Promise((resolve) => {
  execFile('reg.exe', args, { windowsHide: true, timeout: 10000 }, (err, stdout) => resolve(err ? '' : String(stdout || '')));
});
const promotedFile = () => path.join(U.dataRoot(), 'tray-promoted.json');
async function promoteOnce(guid, tries = 4) {
  if (process.platform !== 'win32') return 'skip';
  const done = U.readJson(promotedFile(), {}) || {};
  if (done[guid]) return 'kept';
  for (let i = 0; i < tries; i++) {
    const found = await reg(['query', REG_ROOT, '/s', '/f', guid, '/d']);
    const key = (found.match(/^HKEY_CURRENT_USER\\Control Panel\\NotifyIconSettings\\\d+/m) || [])[0];
    if (key) {
      await reg(['add', key, '/v', 'IsPromoted', '/t', 'REG_DWORD', '/d', '1', '/f']);
      const now = U.readJson(promotedFile(), {}) || {};
      now[guid] = Date.now();
      U.writeJsonAtomic(promotedFile(), now);
      logger.info('tray icon shown next to the clock (IsPromoted=1, first time for this icon)');
      return 'promoted';
    }
    await new Promise((r) => setTimeout(r, 1500)); // explorer writes the key a moment after the icon appears
  }
  return 'not found';
}

function showWin(s) {
  const { win } = s;
  if (win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  s.front(win);
}

function buildMenu(s) {
  const { win } = s;
  const name = (s.wsOf() || {}).name || 'workspace';
  return Menu.buildFromTemplate([
    { label: `Show ${name}`, click: () => showWin(s) },
    { label: 'Hide', enabled: !win.isDestroyed() && win.isVisible(), click: () => { if (!win.isDestroyed()) win.hide(); } },
    { type: 'separator' },
    { label: 'Show in taskbar again', click: () => s.onShowInTaskbar() },
    { type: 'separator' },
    { label: 'Close workspace', click: () => { if (!win.isDestroyed()) win.close(); } },
  ]);
}

function tooltip(s) {
  const name = (s.wsOf() || {}).name || 'VibeSpace';
  return `${name} · VibeSpace${s.label ? ' · ' + s.label : ''}`;
}

async function paint(s) {
  const img = await trayImage(s.wsOf(), s.badgeFile);
  if (on.get(s.winId) !== s) return; // turned off meanwhile
  try { s.tray.setImage(img); s.tray.setToolTip(tooltip(s)); } catch {}
}

// opts: { wsOf() (read fresh: a logo change gives a new icon path),
//         onShowInTaskbar(), front(win), badgeFile?, label? }
function enable(win, opts) {
  if (process.platform !== 'win32' || win.isDestroyed() || on.has(win.id)) return false;
  const ws = opts.wsOf() || {};
  let tray;
  try {
    const guid = trayGuid(ws.id || '');
    tray = new Tray(nativeImage.createFromPath(ws.iconPath || ''), guid);
    promoteOnce(guid.toUpperCase()).catch(() => {});
  } catch (e) {
    // a GUID Windows tied to another path refuses: fall back to a plain icon
    logger.warn('tray with guid failed, using a plain one: ' + e.message);
    tray = new Tray(nativeImage.createFromPath(ws.iconPath || ''));
  }
  const s = {
    tray, win, winId: win.id, wsOf: opts.wsOf, front: opts.front, onShowInTaskbar: opts.onShowInTaskbar,
    badgeFile: opts.badgeFile || null, label: opts.label || '',
  };
  s.onMin = () => { if (!win.isDestroyed()) win.hide(); };
  on.set(win.id, s);
  win.setSkipTaskbar(true);
  win.on('minimize', s.onMin);
  tray.setToolTip(tooltip(s));
  tray.on('click', () => showWin(s));
  // built on each open: Hide is greyed out while the window is hidden
  tray.on('right-click', () => tray.popUpContextMenu(buildMenu(s)));
  paint(s);
  logger.info(`tray mode on: ${ws.name} (${ws.id}) — no taskbar button`);
  return true;
}

function disable(win) {
  const s = win && !win.isDestroyed() && on.get(win.id);
  if (!s) return false;
  on.delete(s.winId);
  try { s.tray.destroy(); } catch {}
  win.removeListener('minimize', s.onMin);
  win.setSkipTaskbar(false);
  if (!win.isVisible()) win.show();
  logger.info(`tray mode off: ${(s.wsOf() || {}).name}`);
  return true;
}

// the window is gone (closed): just drop its tray icon
function forget(winId) {
  const s = on.get(winId);
  if (!s) return;
  on.delete(winId);
  try { s.tray.destroy(); } catch {}
}

// the taskbar badge's state, shown on the tray icon instead
function setBadge(win, badgeFile, label) {
  const s = isOn(win) && on.get(win.id);
  if (!s || (s.badgeFile === (badgeFile || null) && s.label === (label || ''))) return;
  s.badgeFile = badgeFile || null;
  s.label = label || '';
  paint(s);
}

// logo changed: repaint with the new icon path
function refresh(win) {
  const s = isOn(win) && on.get(win.id);
  if (s) paint(s);
}

// tests: the tray behind a window
const trayOf = (win) => (isOn(win) ? on.get(win.id).tray : null);

module.exports = { enable, disable, forget, setBadge, refresh, isOn, trayGuid, trayImage, trayOf, promoteOnce };
