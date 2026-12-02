'use strict';
// Open a sign-in link in a PRIVATE window of the default browser (Windows,
// 2026-12-03). Why: "Get a token" runs `claude setup-token`, which opens the
// browser where you are already signed in to claude.ai, so the key it makes
// belongs to THAT account. The owner's second-subscription key and its cloud
// sign-in both came out as his main account this way, and nothing can tell a
// key's account afterwards (a setup-token can't read its profile: `claude auth
// status` shows no email for it). A private window starts signed out.
const { execFile, spawn } = require('node:child_process');
const path = require('node:path');

// only Anthropic's own sign-in pages are ever opened this way
const ALLOWED = /^https:\/\/(claude\.ai|console\.anthropic\.com|platform\.claude\.com)\/oauth\/authorize\?/;
const isSignInUrl = (u) => typeof u === 'string' && u.length < 4000 && ALLOWED.test(u) && !/[\s"'`<>]/.test(u);

// the private-window switch per browser exe (lower-case basename)
const FLAGS = {
  'msedge.exe': '--inprivate',
  'chrome.exe': '--incognito',
  'brave.exe': '--incognito',
  'vivaldi.exe': '--incognito',
  'chromium.exe': '--incognito',
  'opera.exe': '--private',
  'firefox.exe': '-private-window',
  'librewolf.exe': '-private-window',
};

// pure: `"C:\…\msedge.exe" --single-argument %1` → { exe, flag } | null
function parseOpenCommand(cmd) {
  const s = String(cmd || '').trim();
  const m = /^"([^"]+\.exe)"/i.exec(s) || /^(\S+\.exe)/i.exec(s);
  if (!m) return null;
  const exe = m[1];
  const flag = FLAGS[path.win32.basename(exe).toLowerCase()];
  return flag ? { exe, flag } : null;
}

const reg = (args) => new Promise((resolve) => {
  execFile('reg.exe', args, { windowsHide: true, timeout: 5000 }, (err, out) => resolve(err ? '' : String(out || '')));
});

// the default https handler's exe + its private switch, or null
async function defaultBrowser() {
  if (process.platform !== 'win32') return null;
  const choice = await reg(['query', 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice', '/v', 'ProgId']);
  const progId = (/ProgId\s+REG_SZ\s+(\S+)/i.exec(choice) || [])[1];
  if (!progId || !/^[\w.-]+$/.test(progId)) return null;
  const cmd = await reg(['query', `HKCR\\${progId}\\shell\\open\\command`, '/ve']);
  const line = (/REG_(?:EXPAND_)?SZ\s+(.+)$/im.exec(cmd) || [])[1];
  const b = parseOpenCommand(line);
  return b ? { ...b, progId } : null;
}

// → { ok: true, browser } | { ok: false, why }
async function open(url) {
  if (!isSignInUrl(url)) return { ok: false, why: 'not a sign-in link' };
  const b = await defaultBrowser();
  if (!b) return { ok: false, why: 'no known default browser' };
  try {
    const child = spawn(b.exe, [b.flag, url], { detached: true, stdio: 'ignore', windowsHide: false });
    child.on('error', () => {});
    child.unref();
    return { ok: true, browser: path.win32.basename(b.exe, '.exe') };
  } catch (e) {
    return { ok: false, why: e.message };
  }
}

module.exports = { open, defaultBrowser, parseOpenCommand, isSignInUrl, FLAGS };
