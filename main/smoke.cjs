'use strict';
// Self-test mode: electron . --smoke   (uses a throwaway VIBESPACE_HOME)
const fs = require('node:fs');
const path = require('node:path');
const U = require('./util.cjs');
const ico = require('./ico.cjs');
const workspaces = require('./workspaces.cjs');
const ptyhost = require('./ptyhost.cjs');
const sessions = require('./sessions.cjs');

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

function ptyEchoTest() {
  return new Promise((resolve) => {
    if (!ptyhost.available()) return resolve({ ok: false, detail: 'node-pty unavailable' });
    let buf = '';
    const marker = `__VIBESPACE_OK_${Date.now()}__`;
    const termId = 'smoke';
    const timer = setTimeout(() => {
      ptyhost.onData(() => {});
      ptyhost.kill(termId);
      resolve({ ok: false, detail: `timeout; got: ${JSON.stringify(buf.slice(0, 200))}` });
    }, 15000);
    ptyhost.onData((id, chunk) => {
      if (id !== termId) return;
      buf += chunk;
      if (buf.includes(marker)) {
        clearTimeout(timer);
        ptyhost.onData(() => {});
        ptyhost.kill(termId);
        resolve({ ok: true, detail: `received echo after ${buf.length} chars` });
      }
    });
    try {
      ptyhost.create(termId, U.BIN_ROOT, 120, 30); // BIN_ROOT: real dir even when packaged (asar cwd = error 267)
    } catch (e) {
      clearTimeout(timer);
      ptyhost.onData(() => {});
      resolve({ ok: false, detail: 'spawn threw: ' + (e && e.message ? e.message : e) });
      return;
    }
    setTimeout(() => ptyhost.write(termId, `echo ${marker}\r`), 700);
  });
}

// Layer 2: output ring buffer must capture pty output (so a reloaded renderer can
// restore scrollback) and list() must reflect the pty lifecycle.
function ptyBufferTest() {
  return new Promise((resolve) => {
    if (!ptyhost.available()) return resolve({ ok: false, detail: 'node-pty unavailable' });
    let buf = '';
    const marker = `__VIBESPACE_BUF_${Date.now()}__`;
    const termId = 'smokebuf';
    const done = (ok, detail, busy = {}) => {
      clearTimeout(timer);
      ptyhost.onData(() => {});
      ptyhost.kill(termId);
      resolve({ ok, detail, ...busy });
    };
    const timer = setTimeout(() => done(false, `timeout; got: ${JSON.stringify(buf.slice(0, 200))}`), 15000);
    ptyhost.onData((id, chunk) => {
      if (id !== termId) return;
      buf += chunk;
      if (!buf.includes(marker)) return;
      const entry = ptyhost.list().find(p => p.termId === termId);
      const hasMarker = Boolean(entry && entry.buffer.includes(marker));
      const listed = ptyhost.list().some(p => p.termId === termId);
      const busyNow = ptyhost.busyNow(); // echo just arrived — must read as busy
      const busyFuture = ptyhost.busyNow({ now: Date.now() + 6000 }); // far future — idle
      // the echo answers our own write: it is output, but not the tab's own work
      // (the restart confirm's "busy" for status-less tabs, ownOutputAge)
      const reacted = ptyhost.ownOutputAge(termId) > ptyhost.outputAge(termId) || Date.now() - wroteAt > 1500;
      ptyhost.kill(termId);
      const goneAfterKill = !ptyhost.list().some(p => p.termId === termId);
      const busyAfterKill = ptyhost.busyNow(); // activity map cleaned with the pty
      done(hasMarker && listed && goneAfterKill,
        `buffer ${hasMarker ? 'captured marker' : 'MISSING marker'}; listed=${listed}; gone-after-kill=${goneAfterKill}`,
        { busyNow, busyFuture, busyAfterKill, reacted });
    });
    try {
      ptyhost.create(termId, U.BIN_ROOT, 120, 30);
    } catch (e) {
      done(false, 'spawn threw: ' + (e && e.message ? e.message : e));
      return;
    }
    let wroteAt = Infinity;
    setTimeout(() => { wroteAt = Date.now(); ptyhost.write(termId, `echo ${marker}\r`); }, 700);
  });
}

// Orphaned MCP servers (2026-09-29: 124 mcp-postgres node processes): claude
// starts MCP stdio servers HIDDEN through `cmd /c`, so they are not attached to
// the pseudoconsole and survived the pty close. Mirror that without claude: a
// "fake claude" in the pty spawns `cmd /c <node> leaf.js` with windowsHide, and
// the leaf ignores stdin EOF. kill() must take the leaf down with the tab and
// leave other tabs' trees alone; killAll() (window close / quit) takes the rest.
async function ptyTreeKillTest() {
  if (!ptyhost.available()) return { ok: false, detail: 'node-pty unavailable' };
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-smoke-tree-'));
  const leafJs = path.join(dir, 'leaf.js');
  const fakeJs = path.join(dir, 'fakeclaude.js');
  fs.writeFileSync(leafJs, [
    "require('fs').writeFileSync(process.argv[2], String(process.pid));",
    "process.stdin.on('data', () => {}); process.stdin.on('end', () => {}); process.stdin.on('error', () => {});",
    'setInterval(() => {}, 1000);',
  ].join('\n'));
  fs.writeFileSync(fakeJs, [
    "const { spawn } = require('child_process');",
    'const c = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `""${process.execPath}" "${process.argv[2]}" "${process.argv[3]}""`],',
    "  { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], windowsVerbatimArguments: true });",
    "c.stdout.on('data', () => {}); c.stderr.on('data', () => {});",
    'setInterval(() => {}, 1000);',
  ].join('\n'));
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const waitFor = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(200); } return fn(); };
  const ids = ['smoketree1', 'smoketree2'];
  const leafPid = {};
  try {
    for (const id of ids) {
      ptyhost.create(id, U.BIN_ROOT, 160, 30);
      const pidFile = path.join(dir, `${id}.pid`);
      await sleep(1200);
      // ELECTRON_RUN_AS_NODE: the Electron binary runs the scripts as plain node
      // (packaged too); the hidden cmd and the leaf inherit it
      ptyhost.write(id, `$env:ELECTRON_RUN_AS_NODE='1'; & "${process.execPath}" "${fakeJs}" "${leafJs}" "${pidFile}"\r`);
      leafPid[id] = await waitFor(() => { try { return Number(fs.readFileSync(pidFile, 'utf8')) || 0; } catch { return 0; } }, 15000);
      if (!leafPid[id]) return { ok: false, detail: `${id}: hidden leaf never started` };
    }
    const [a, b] = ids.map(id => leafPid[id]);
    if (!alive(a) || !alive(b)) return { ok: false, detail: `leaves not alive before kill: ${a}=${alive(a)} ${b}=${alive(b)}` };
    ptyhost.kill(ids[0]);
    const goneA = await waitFor(() => !alive(a), 8000);
    const keptB = alive(b) && ptyhost.alive(ids[1]);
    ptyhost.killAll(); // synchronous tree kill
    const goneB = await waitFor(() => !alive(b), 3000);
    const ok = goneA && keptB && goneB;
    for (const pid of [a, b]) { if (alive(pid)) { try { process.kill(pid); } catch {} } }
    return { ok, detail: `kill(): leaf ${a} gone=${goneA}, other tab's leaf ${b} kept=${keptB}; killAll(): leaf ${b} gone=${goneB}` };
  } catch (err) {
    return { ok: false, detail: 'threw: ' + (err && err.message ? err.message : err) };
  } finally {
    for (const id of ids) ptyhost.kill(id);
    for (const pid of Object.values(leafPid)) { if (pid && alive(pid)) { try { process.kill(pid); } catch {} } }
    setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }, 2000);
  }
}

// macOS twin of the above: under the tab's zsh, `sh -c` starts a child (a), a
// child that ignores TERM and HUP (b: only the SIGKILL round ends it) and an
// orphan (c: its parent exits at once, so launchd adopts it; only the process
// GROUP kill reaches it). kill() must end all three and leave the other tab's
// tree alone; killAll() (window close / quit) ends the rest.
async function ptyTreeKillTestDarwin() {
  if (!ptyhost.available()) return { ok: false, detail: 'node-pty unavailable' };
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-smoke-tree-'));
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const waitFor = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(200); } return fn(); };
  const readPid = (f) => { try { return Number(fs.readFileSync(f, 'utf8').trim()) || 0; } catch { return 0; } };
  const ids = ['smoketree1', 'smoketree2'];
  const pids = {};
  try {
    for (const id of ids) {
      ptyhost.create(id, U.BIN_ROOT, 160, 30);
      await sleep(1500);
      const f = (k) => path.join(dir, `${id}.${k}`);
      ptyhost.write(id, `sh -c 'sleep 600 & echo $! > "${f('a')}"; (trap "" TERM HUP; exec sleep 600) & echo $! > "${f('b')}"; (sleep 600 & echo $! > "${f('c')}"); wait'\r`);
      const got = await waitFor(() => { const v = ['a', 'b', 'c'].map(k => readPid(f(k))); return v.every(Boolean) ? v : null; }, 15000);
      if (!got) return { ok: false, detail: `${id}: the fake tree never started` };
      pids[id] = got;
    }
    const [a, b] = ids.map(id => pids[id]);
    if (![...a, ...b].every(alive)) return { ok: false, detail: `not alive before kill: ${JSON.stringify(pids)}` };
    ptyhost.kill(ids[0]);
    const goneA = await waitFor(() => a.every(p => !alive(p)), 8000);
    const keptB = b.every(alive) && ptyhost.alive(ids[1]);
    ptyhost.killAll(); // synchronous tree kill
    const goneB = await waitFor(() => b.every(p => !alive(p)), 4000);
    return { ok: goneA && keptB && goneB, detail: `kill(): ${a.join(',')} gone=${goneA}, other tab's ${b.join(',')} kept=${keptB}; killAll(): gone=${goneB}` };
  } catch (err) {
    return { ok: false, detail: 'threw: ' + (err && err.message ? err.message : err) };
  } finally {
    for (const id of ids) ptyhost.kill(id);
    for (const p of Object.values(pids).flat()) { if (p && alive(p)) { try { process.kill(p, 'SIGKILL'); } catch {} } }
    setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }, 2000);
  }
}

// create() on a live termId: the old pty's exit (it closes only after its tree
// kill, ~1 s) must not clean up or report the NEW pty as exited
async function ptyRecreateTest() {
  if (!ptyhost.available()) return { ok: false, detail: 'node-pty unavailable' };
  const id = 'smokerecreate';
  try {
    ptyhost.create(id, U.BIN_ROOT, 120, 30);
    await new Promise(r => setTimeout(r, 1200));
    ptyhost.create(id, U.BIN_ROOT, 120, 30); // kills the first
    await new Promise(r => setTimeout(r, 4000));
    const ok = ptyhost.alive(id) && ptyhost.list().some(p => p.termId === id);
    return { ok, detail: `alive after old pty exit: ${ok}` };
  } catch (err) {
    return { ok: false, detail: 'threw: ' + (err && err.message ? err.message : err) };
  } finally {
    ptyhost.kill(id);
  }
}

// hooks (from index.cjs): openWorkspaceWindow(ws) opens a real workspace window
// (screenshot mode) and restorePtyData() re-wires pty output to windows; both
// used by the macOS window test
async function runSmoke(hooks = {}) {
  U.ensureDir(U.dataRoot());
  U.ensureDir(path.join(U.dataRoot(), 'icons'));

  // 1. munge (pure: both platforms' paths everywhere)
  const munged = U.mungeClaudeDir('D:\\Repositories\\MyProject');
  check('claude dir munge', munged === 'D--Repositories-MyProject', munged);
  const mungedMac = U.mungeClaudeDir('/Users/x/Repo');
  check('claude dir munge (macOS path)', mungedMac === '-Users-x-Repo', mungedMac);

  // 2. session store discovery in the real ~/.claude/projects, on a fixture
  // this test creates (two fake transcripts for a repo path that is never
  // created) and removes after step 5, so it runs on any machine
  const storeRepo = path.join(require('node:os').tmpdir(), 'vibespace-smoke-store-' + U.randId(6));
  const storeDir = path.join(U.claudeProjectsDir(), U.mungeClaudeDir(path.resolve(storeRepo)));
  const storeIds = ['11111111-aaaa-4000-8000-000000000001', '22222222-bbbb-4000-8000-000000000002'];
  fs.mkdirSync(storeDir, { recursive: true });
  for (const id of storeIds) fs.writeFileSync(path.join(storeDir, id + '.jsonl'), '{}\n');
  const dir = U.resolveClaudeProjectDir(storeRepo);
  {
    const jsonl = dir ? fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).length : 0;
    check('session store dir found (fixture)', Boolean(dir), dir || 'not found');
    check('session store has sessions (fixture)', jsonl === storeIds.length, `${jsonl} sessions`);
  }

  // 3. ico build (default + from generated png)
  const sharp = require('sharp');
  const tmpPng = path.join(U.dataRoot(), 'smoke-logo.png');
  await sharp({ create: { width: 128, height: 128, channels: 4, background: { r: 110, g: 80, b: 255, alpha: 1 } } }).png().toFile(tmpPng);
  const outIco = path.join(U.dataRoot(), 'smoke.ico');
  await ico.buildIcoFromImage(tmpPng, outIco);
  const buf = fs.readFileSync(outIco);
  const headerOk = buf.readUInt16LE(0) === 0 && buf.readUInt16LE(2) === 1 && buf.readUInt16LE(4) > 0;
  check('ico build', headerOk && buf.length > 1000, `${buf.length} bytes, count=${buf.readUInt16LE(4)}`);

  // 4. registry CRUD
  const smokeRepoPath = require('node:os').tmpdir(); // exists on every machine
  const ws = await workspaces.create({ name: 'Smoke Repo', repoPath: smokeRepoPath, logoPath: tmpPng });
  check('workspace create', Boolean(workspaces.get(ws.id)) && ws.iconPath && fs.existsSync(ws.iconPath), ws.id);
  {
    // a logo change must land at a NEW icon path (Windows caches taskbar icons by
    // path); the first icon stays, older versioned ones are pruned. Same scheme
    // on macOS with .png (workspaces.ICON_EXT)
    const first = ws.iconPath;
    const a = await workspaces.updateLogo(ws.id, tmpPng, 1_000_000);
    const pathA = a.iconPath;
    const b = await workspaces.updateLogo(ws.id, tmpPng, 2_000_000);
    const pathB = b.iconPath;
    const c = await workspaces.updateLogo(ws.id, tmpPng, 3_000_000);
    const versioned = (p) => path.basename(p).startsWith(ws.id + '.v') && p.endsWith(workspaces.ICON_EXT);
    check('logo change gets a new icon path each time; old versions pruned',
      pathA !== first && pathB !== pathA && c.iconPath !== pathB && versioned(pathA) && versioned(c.iconPath)
      && fs.existsSync(c.iconPath) && fs.existsSync(pathB) && !fs.existsSync(pathA) && fs.existsSync(first)
      && workspaces.get(ws.id).iconPath === c.iconPath,
      JSON.stringify([first, pathA, pathB, c.iconPath].map(p => path.basename(p))));
  }
  check('workspace remove', workspaces.remove(ws.id) && !workspaces.get(ws.id));

  // 5. session tracker assign logic (simulated on the step-2 fixture dir)
  if (dir) {
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl'))
      .map(f => { const st = fs.statSync(path.join(dir, f)); return { id: f.slice(0, -6), born: st.birthtimeMs }; })
      .sort((a, b) => b.born - a.born);
    const newest = files[0];
    sessions.start('smoke-ws', storeRepo);
    sessions.pinSession('smoke-ws', 't1', newest.id);
    check('session pin + lookup', sessions.getSession('smoke-ws', 't1') === newest.id, newest.id);
    check('session exists check', sessions.sessionExists('smoke-ws', newest.id) === true && sessions.sessionExists('smoke-ws', 'deadbeef-0000-0000-0000-000000000000') === false, newest.id);
    sessions.stop('smoke-ws');
  }
  try { fs.rmSync(storeDir, { recursive: true, force: true }); } catch {}

  // 6. fresh-repo session tracking: dir appears only AFTER claude's first message
  {
    const sessions = require('./sessions.cjs');
    // fake repo path (never created): a drive path on Windows, a home path on macOS
    const BS = String.fromCharCode(92);
    const fakeRoot = process.platform === 'win32' ? 'D:' + BS + 'Repositories' : path.join(require('node:os').homedir(), 'Repositories');
    const fakeRepo = path.join(fakeRoot, 'vibespace-smoke-fresh-' + U.randId(6));
    sessions.start('smoke-fresh', fakeRepo); // no dir exists yet
    sessions.trackClaudeStart('smoke-fresh', 't1');
    const mungedDir = path.join(U.claudeProjectsDir(), U.mungeClaudeDir(fakeRepo));
    fs.mkdirSync(mungedDir, { recursive: true });
    fs.writeFileSync(path.join(mungedDir, '11111111-2222-3333-4444-555555555555.jsonl'), '{}');
    sessions._scan('smoke-fresh');
    const got = sessions.getSession('smoke-fresh', 't1');
    check('fresh-repo session capture (late dir)', got === '11111111-2222-3333-4444-555555555555', `got=${got}`);
    sessions.stop('smoke-fresh');
    try { fs.rmSync(mungedDir, { recursive: true, force: true }); } catch {}
  }

  // 7. devwatch gate: hot reload must be opt-in
  {
    const dw = require('./devwatch.cjs');
    const dwArgs = {
      app: { isPackaged: false },
      BrowserWindow: { getAllWindows: () => [] },
      ptyhost: { killAll: () => {} },
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      root: U.ROOT,
    };
    const hadWatch = process.env.VIBESPACE_WATCH;
    delete process.env.VIBESPACE_WATCH;
    check('devwatch off by default', dw.start(dwArgs) === false);
    process.env.VIBESPACE_WATCH = '1';
    let started = false;
    try { started = dw.start(dwArgs); } catch { started = false; }
    check('devwatch on with VIBESPACE_WATCH=1', started === true);
    if (hadWatch) process.env.VIBESPACE_WATCH = hadWatch; else delete process.env.VIBESPACE_WATCH;
  }

  // 11. git porcelain parsing (tree colors)
  {
    const gs = require('./gitstatus.cjs');
    const sample = ' M foo.txt\0?? bar/baz.ts\0A  staged.py\0D  gone.md\0R  renamed-new.ts\0renamed-old.ts\0';
    const parsed = gs._parsePorcelain(sample);
    const okParsed = parsed.get('foo.txt') === 'M' && parsed.get('bar/baz.ts') === 'U'
      && parsed.get('staged.py') === 'A' && parsed.get('gone.md') === 'D'
      && parsed.get('renamed-new.ts') === 'M' && !parsed.has('renamed-old.ts');
    check('git porcelain parse (M/A/U/D/rename)', okParsed, JSON.stringify([...parsed.entries()]));
  }

  // 10. status file watcher (supervision signal from injected claude hooks)
  {
    // crash-safe JSON: a reboot-damaged file (NUL bytes) restores the last good
    // copy from .bak, is kept for diagnosis, and is reported — never silent
    {
      const os = require('node:os');
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vibespace-json-'));
      const f = path.join(d, 'state.json');
      const seen = [];
      U.onCorruptJson((m) => seen.push(m));
      U.writeJsonAtomic(f, { v: 1 });
      U.writeJsonAtomic(f, { v: 2 });
      fs.writeFileSync(f, Buffer.alloc(256)); // what a hard reboot can leave behind
      const back = U.readJson(f, {});
      const kept = fs.readdirSync(d).some((n) => n.startsWith('state.json.corrupt-'));
      U.writeJsonAtomic(f, { v: 3 });
      const after = U.readJson(f, {});
      U.onCorruptJson(null);
      check('json survives reboot damage (.bak restore, kept, reported)', back.v === 1 && kept && seen.length === 1 && after.v === 3,
        JSON.stringify({ back, kept, seen: seen.length, after }));
      try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }
    // notification prefs: defaults toast only when you're needed; junk ignored
    {
      const np = require('./notifyprefs.cjs');
      const d = np._normalize(null);
      const mixed = np._normalize({ done: true, waiting: 'yes', failed: false, extra: 1 });
      check('notify prefs defaults + normalize', d.waiting === true && d.failed === true && d.done === false
        && mixed.done === true && mixed.waiting === true && mixed.failed === false && !('extra' in mixed), JSON.stringify({ d, mixed }));
    }
    const statusMod = require('./status.cjs');
    // tab ↔ conversation audit trail (tablog): open snapshot, session change,
    // close, and the one-time "looks like an agent but untracked" warning
    {
      const tl = require('./tablog.cjs');
      const t0 = 1_000_000;
      const open = tl.diff('smk', [{ termId: 'a', name: 'A', isClaude: true, claudeSessionId: null }, { termId: 'b', name: 'B', isClaude: false }], t0);
      const pin = tl.diff('smk', [{ termId: 'a', name: 'A', isClaude: true, claudeSessionId: 's1' }, { termId: 'b', name: 'B', isClaude: false }], t0 + 1000);
      const gone = tl.diff('smk', [{ termId: 'b', name: 'B', isClaude: false }], t0 + 2000);
      const late = t0 + tl.UNTRACKED_AFTER_MS + 5000;
      const w1 = tl.audit('smk', null, { hasFeed: (id) => id === 'b' }, late);
      const w2 = tl.audit('smk', null, { hasFeed: (id) => id === 'b' }, late + 1000);
      tl.forget('smk');
      check('tab log: open/session/close + untracked warning once',
        open[0] === 'open: 2 tabs' && pin.some(l => l.includes('session — → s1')) && gone.some(l => l.startsWith('- "A"'))
        && w1.length === 1 && w1[0].includes('"B"') && w1[0].includes('live claude feed') && w2.length === 0,
        JSON.stringify({ open, pin, gone, w1, w2 }));
    }
    // parked agents: tablog shelf lines, main's state merge + the .bak round
    // trip keep `parked`, restore never turns a parked entry into a tab
    {
      const tl = require('./tablog.cjs');
      const P = (id, name, sid) => ({ id, name, claudeSessionId: sid, parkedAt: 1 });
      const o = tl.diff('smkp', [{ termId: 'a', name: 'A', isClaude: true, claudeSessionId: 's1' }], 0, [P('p0', 'old', 's0')]);
      const pk = tl.diff('smkp', [], 1, [P('p0', 'old', 's0'), P('p1', 'A', 's1')]);
      const un = tl.diff('smkp', [{ termId: 'b', name: 'A', isClaude: true, claudeSessionId: 's1' }], 2, [P('p0', 'old', 's0')]);
      const fg = tl.diff('smkp', [{ termId: 'b', name: 'A', isClaude: true, claudeSessionId: 's1' }], 3, []);
      tl.forget('smkp');
      check('tab log: parked / unparked / forgot lines + parked in the open snapshot',
        o[0] === 'open: 1 tab, 1 parked' && o.includes('  parked "old" session=s0')
        && pk.includes('parked "A" session=s1') && pk.some(l => l.startsWith('- "A"'))
        && un.includes('unparked "A" session=s1') && fg.includes('forgot "old" session=s0'),
        JSON.stringify({ o, pk, un, fg }));

      const os = require('node:os');
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vibespace-park-'));
      sessions.start('smk-park', d);
      sessions.pinSession('smk-park', 't1', 'live-sid');
      const shelf = [{ id: 'p1', name: 'agent-3', cwd: d, isClaude: true, claudeSessionId: 'parked-sid', worktree: null, account: null, parkedAt: 5, lastMessage: 'hi', model: 'Haiku' }];
      const merged = sessions.enrichState('smk-park', { terminals: [{ termId: 't1', name: 'a1', claudeSessionId: null }], parked: shelf });
      const kept = sessions.enrichState('smk-park', { terminals: [] }, shelf); // a snapshot without the key
      const fresh = sessions.enrichState('smk-park', { terminals: [] }, null);
      sessions.stop('smk-park');
      const f = path.join(d, 'state.json');
      U.writeJsonAtomic(f, merged);
      U.writeJsonAtomic(f, { ...merged, terminals: [] });
      fs.writeFileSync(f, Buffer.alloc(128)); // reboot damage → .bak
      U.onCorruptJson(() => {});
      const back = U.readJson(f, {});
      U.onCorruptJson(null);
      check('parked survives main\'s state merge + writeJsonAtomic/.bak round trip',
        merged.terminals[0].claudeSessionId === 'live-sid' && JSON.stringify(merged.parked) === JSON.stringify(shelf)
        && JSON.stringify(kept.parked) === JSON.stringify(shelf) && Array.isArray(fresh.parked) && fresh.parked.length === 0
        && back.parked && back.parked[0].claudeSessionId === 'parked-sid' && back.parked[0].lastMessage === 'hi',
        JSON.stringify({ merged: merged.parked, kept: kept.parked, back: back.parked }));

      // the last reply of a transcript with no feed: last assistant TEXT, tail only
      const tx = path.join(d, 'tx.jsonl');
      fs.writeFileSync(tx, [
        JSON.stringify({ type: 'assistant', message: { model: 'claude-haiku-4-5', content: [{ type: 'text', text: 'first reply' }] } }),
        JSON.stringify({ type: 'user', message: { content: 'go on' } }),
        JSON.stringify({ type: 'assistant', message: { model: 'claude-haiku-4-5', content: [{ type: 'text', text: 'PONG\nline two' }] } }),
        JSON.stringify({ type: 'assistant', message: { model: 'claude-haiku-4-5', content: [{ type: 'tool_use', name: 'Bash', input: {} }] } }),
        JSON.stringify({ type: 'assistant', isApiErrorMessage: true, message: { content: [{ type: 'text', text: 'API Error' }] } }),
        '',
      ].join('\n'));
      const lr = sessions.lastReplyOf(tx);
      check('parked: last reply from the transcript tail (skips tool-only + API error lines)',
        lr && lr.text === 'PONG\nline two' && lr.model === 'claude-haiku-4-5', JSON.stringify(lr));

      const pkm = await import(require('node:url').pathToFileURL(path.join(U.ROOT, 'renderer', 'workspace', 'ui', 'parked.js')).href);
      const saved = [
        { termId: 'a', name: 'agent-1', claudeSessionId: 'live' },
        { termId: 'b', name: 'agent-3', claudeSessionId: 'parked-sid' }, // crash between save and kill
        { termId: 'c', name: 'term-1', claudeSessionId: null },
      ];
      const plan = pkm.restorable(saved, [...shelf, { name: 'junk' }]).map(t => t.termId).join(',');
      const norm = pkm.normalizeParked([{ id: 'x', name: 'old', claudeSessionId: 'o', parkedAt: 1 }, ...shelf, { claudeSessionId: 'o', parkedAt: 9 }, null, { name: 'no-sid' }]);
      const names = [pkm.uniqueName('agent-3', ['agent-1']), pkm.uniqueName('agent-3', ['agent-3', 'agent-3-2'])];
      const entry = pkm.makeEntry({ name: 'n', cwd: 'C:\\r', sessionId: 's', worktree: null, account: 'login', model: 'sonnet' }, { lastMessage: 'x'.repeat(3000), model: 'Haiku', now: 7 });
      check('parked: restore skips the shelf (never auto-resumed), normalize, -2 names, entry shape',
        plan === 'a,c' && norm.map(e => e.name).join(',') === 'agent-3,old' && names.join(',') === 'agent-3,agent-3-3'
        && entry.claudeSessionId === 's' && entry.parkedAt === 7 && entry.lastMessage.length === 2000 && entry.isClaude === true
        && entry.modelArg === 'sonnet' && entry.model === 'Haiku', // the tab's --model is kept apart from the display name
        JSON.stringify({ plan, norm: norm.map(e => e.name), names, len: entry.lastMessage.length }));
      try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }
    // tab auto-name: claude's title / the /rename name from a transcript →
    // a short, unique tab name; a default-looking /rename name is ignored
    {
      const os = require('node:os');
      const ss = require('./sessions.cjs');
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vibespace-title-'));
      const f = path.join(d, 't.jsonl');
      const line = (o) => JSON.stringify(o) + '\n';
      fs.writeFileSync(f, line({ type: 'user', message: { content: 'hi' } })
        + line({ type: 'ai-title', aiTitle: 'Tab rename focus loss', sessionId: 's' })
        + line({ type: 'assistant', message: { content: 'x'.repeat(400) } })
        + line({ type: 'ai-title', aiTitle: 'Tab rename focus loss', sessionId: 's' }));
      const onlyAi = ss.titlesOf(f);
      fs.appendFileSync(f, line({ type: 'custom-title', customTitle: 'My Repo · agent-3', sessionId: 's' }));
      const defaultCustom = ss.tabNameFrom(ss.titlesOf(f), 'My Repo', []);
      fs.appendFileSync(f, line({ type: 'custom-title', customTitle: 'My Repo · MULTISUB', sessionId: 's' }));
      const custom = ss.tabNameFrom(ss.titlesOf(f), 'My Repo', []);
      const long = ss.tabNameFrom({ ai: 'Click and add spacing availability issue in the calendar' }, '', []);
      const dup = ss.tabNameFrom({ ai: 'Login page timeout' }, '', ['login page timeout', 'Login page timeout 2']);
      const other = ss.tabNameFrom({ custom: 'Someone · Else' }, 'My Repo', []);
      check('tab auto-name from transcript titles (ai, /rename, shorten, unique)',
        onlyAi.ai === 'Tab rename focus loss' && onlyAi.custom === null
        && defaultCustom.name === 'Tab rename focus loss' && defaultCustom.from === 'ai'
        && custom.name === 'MULTISUB' && custom.from === 'custom'
        && long.name.length <= 30 && long.name.endsWith('…') && long.name.startsWith('Click and add spacing')
        && dup.name === 'Login page timeout 3' && other.name === 'Someone · Else'
        && ss.tabNameFrom({ ai: null, custom: null }, 'x', []) === null && ss.tabNameFrom(ss.titlesOf(path.join(d, 'missing.jsonl')), 'x', []) === null,
        JSON.stringify({ onlyAi, defaultCustom, custom, long, dup, other }));
      try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }
    // Search tab (textsearch): git grep in this repo (file + line + column of a
    // known definition), then the non-git walk fallback in a throwaway folder
    {
      const os = require('node:os');
      const ts = require('./textsearch.cjs');
      const needle = 'function ' + 'writeJsonAtomic('; // split: smoke.cjs itself must not match
      let ok = true;
      let detail = 'packaged: the repo is not on disk';
      if (U.ROOT === U.BIN_ROOT) {
        const want = fs.readFileSync(path.join(U.ROOT, 'main', 'util.cjs'), 'utf8').split('\n').findIndex(l => l.includes(needle)) + 1;
        const r = await ts.search(U.ROOT, { query: needle, caseSensitive: true });
        const f = r && r.files && r.files.find(x => x.rel === 'main/util.cjs');
        const h = f && f.hits[0];
        ok = Boolean(r && r.engine === 'git' && h && want > 0 && h.line === want && h.col === 1 && h.len === needle.length
          && !r.files.some(x => /node_modules|\.claude\/worktrees/.test(x.rel)));
        detail = JSON.stringify({ engine: r && r.engine, want, got: h ? [h.line, h.col, h.len] : null, files: r && r.files ? r.files.map(x => x.rel) : r });
      }
      check('text search: git grep finds a known line in this repo', ok, detail);
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vibespace-search-'));
      const put = (rel, data) => { const p = path.join(d, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };
      put('src/a.txt', 'nothing\nSay Needle, then needles <b>\n');
      put('node_modules/pkg/b.txt', 'needle');
      put('.claude/worktrees/x/c.txt', 'needle');
      put('bin.dat', Buffer.from([110, 101, 101, 100, 108, 101, 0, 1]));
      const all = await ts.search(d, { query: 'needle' });
      const word = await ts.search(d, { query: 'needle', wholeWord: true });
      const bad = await ts.search(d, { query: '(', regex: true });
      try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
      const h = all && all.files && all.files[0] && all.files[0].hits[0];
      check('text search: non-git walk (ignore rules, binary skipped, ranges, whole word, bad regex)',
        all && all.engine === 'walk' && all.files.length === 1 && all.files[0].rel === 'src/a.txt'
        && h.line === 2 && h.col === 5 && JSON.stringify(h.ranges) === '[[4,10],[17,23]]'
        && word.hitCount === 1 && JSON.stringify(word.files[0].hits[0].ranges) === '[[4,10]]'
        && Boolean(bad && bad.error),
        JSON.stringify({ all, word: word && word.files, bad }));
    }
    // logo picker scan (logoscan): ranks the logo first, never looks in
    // node_modules / build output / dot-folders, drops unreadable images
    {
      const os = require('node:os');
      const ls = require('./logoscan.cjs');
      const sharp = require('sharp');
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vibespace-logo-'));
      const png = async (w, h) => sharp({ create: { width: w, height: h, channels: 4, background: { r: 90, g: 120, b: 255, alpha: 1 } } }).png().toBuffer();
      const put = (rel, buf) => { const f = path.join(d, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); };
      const sq = await png(128, 128);
      put('public/logo.png', sq);
      put('public/favicon-32.png', await png(32, 32));
      put('docs/screenshot.png', await png(800, 500));
      put('src/assets/banner-logo.png', await png(900, 120));
      put('node_modules/pkg/logo.png', sq);
      put('.next/static/logo.png', sq);
      put('dist/logo.png', sq);
      put('.claude/worktrees/x/public/logo.png', sq);
      put('public/broken-logo.png', Buffer.from('this is not an image, but it is long enough to pass the size floor. '.repeat(3)));
      const found = await ls.scan(d);
      const rels = found.map(c => c.rel);
      check('logo scan: logo first, node_modules/build/dot-folders skipped, broken image dropped',
        rels[0] === 'public/logo.png' && rels.includes('public/favicon-32.png') && rels.includes('docs/screenshot.png')
        && rels.indexOf('docs/screenshot.png') > rels.indexOf('public/favicon-32.png')
        && !rels.some(r => /node_modules|\.next|^dist\/|\.claude|broken/.test(r))
        && found[0].w === 128 && found[0].thumb.startsWith('data:image/png;base64,')
        && ls.score('public/logo.svg') > ls.score('src/components/hero-banner.png'),
        JSON.stringify(rels));
      try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }
    // typing-lag log (lagmon): echo timer, threshold, throttle, key filter
    {
      const lm = require('./lagmon.cjs');
      const t0 = 2_000_000;
      lm.noteInput('lagT', 'x', t0);
      lm.noteInput('lagT', 'y', t0 + 100); // still pending: first key wins
      lm.noteOutput('lagT', t0 + 1300);
      const fast = lm.report({ kind: 'typing', termId: 'lagT', name: 'A', ms: 120 }, t0 + 1400);
      const slow = lm.report({ kind: 'typing', termId: 'lagT', name: 'A', ms: 1400 }, t0 + 1400);
      const again = lm.report({ kind: 'typing', termId: 'lagT', name: 'A', ms: 900 }, t0 + 5000);
      const later = lm.report({ kind: 'typing', termId: 'lagT', name: 'A', ms: 900 }, t0 + 20000);
      lm.forget('lagT');
      check('typing-lag log: echo time, threshold, throttle',
        fast === null && /typing "A" \(lagT\) key→screen 1400ms · claude\/pty echo 1300ms/.test(slow || '') && again === null
        && /\(\+1 more since last line\)/.test(later || '') && lm._isKey('a') && lm._isKey('\x7f') && !lm._isKey('\x1b[A') && !lm._isKey('paste'),
        JSON.stringify({ fast, slow, again, later }));
    }
    // HTTP-hook → status word (replaces the blocking Git Bash echo hooks)
    const w = statusMod.wordForHook;
    check('status word from HTTP hooks', w('UserPromptSubmit', {}) === 'working' && w('PreToolUse', { tool_name: 'Bash' }) === 'working'
      && w('Stop', {}) === 'done' && w('Notification', { message: 'Claude needs your permission to use Bash' }) === 'waiting'
      && w('Notification', { message: 'Claude is waiting for your input' }) === null && w('PostToolUse', {}) === null);
    // background work: a turn that ends with subagents / shells still running.
    // The event shapes are the ones captured from claude 2.1.289 (2026-10-06).
    {
      const cf = require('./claudefeed.cjs');
      const at = require('./attention.cjs');
      const sub = { id: 'a03c', type: 'subagent', status: 'running', description: 'Sleep 20 then reply', agent_type: 'general-purpose' };
      const sh = { id: 'bdue', type: 'shell', status: 'running', description: 'Sleep in background', command: 'sleep 40' };
      let s = cf.reduce(undefined, 'hook', 'UserPromptSubmit', {});
      s = cf.reduce(s, 'hook', 'PreToolUse', { tool_name: 'Agent', tool_input: {} });
      s = cf.reduce(s, 'hook', 'SubagentStart', { agent_id: 'a03c' });
      const during = cf.reduce(s, 'hook', 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'x' }, agent_id: 'a03c' }); // foreground: still the turn's "now"
      s = cf.reduce(s, 'hook', 'Stop', { last_assistant_message: 'started', background_tasks: [sub, sh] });
      const ended = s;
      s = cf.reduce(s, 'hook', 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'sleep 20' }, agent_id: 'a03c' });
      const subTool = s;
      s = cf.reduce(s, 'hook', 'SubagentStop', { agent_id: 'a03c', background_tasks: [sub, sh] }); // still lists itself
      const subDone = s;
      s = cf.reduce(s, 'hook', 'UserPromptSubmit', { prompt: '<task-notification>' });
      const woke = s;
      s = cf.reduce(s, 'hook', 'Stop', { background_tasks: [{ ...sh, status: 'completed' }] });
      const old = cf.reduce(cf.reduce(undefined, 'hook', 'UserPromptSubmit', {}), 'hook', 'Stop', {}); // older claude: no list
      // a background subagent asks for permission AFTER the turn ended: answered → back to done, not working
      const t = at.newTerm();
      at.fileStatus(t, 'done');
      const ask = at.feedState(t, { attention: 'permission', turnEndedAt: 5 });
      const back = at.feedState(t, { attention: null, turnEndedAt: 5 });
      const t2 = at.newTerm();
      at.fileStatus(t2, 'working');
      at.feedState(t2, { attention: 'permission', turnEndedAt: null });
      const back2 = at.feedState(t2, { attention: null, turnEndedAt: null });
      check('background work: Stop keeps running tasks, subagent tools never flip the turn',
        during.nowDoing && during.nowDoing.tool === 'Bash' && !during.bgNow
        && ended.background.length === 2 && ended.background[1].command === 'sleep 40' && ended.subagents === 1 && !ended.nowDoing
        && subTool.bgNow && subTool.bgNow.tool === 'Bash' && !subTool.nowDoing
        && subDone.background.length === 1 && subDone.background[0].type === 'shell' && !subDone.bgNow
        && woke.background.length === 1 && woke.turnOpen === true
        && s.background.length === 0 && old.background.length === 0
        && w('PreToolUse', { tool_name: 'Bash', agent_id: 'a03c' }) === null && w('PreToolUse', { tool_name: 'Bash' }) === 'working'
        && ask.apply === 'waiting' && back.apply === 'done' && back2.apply === 'working',
        JSON.stringify({ ended: ended.background.map(x => x.type), subDone: subDone.background.map(x => x.type), back: back.apply, back2: back2.apply }));
    }
    const dir = path.join(U.dataRoot(), 'status-smoke');
    let got = null;
    statusMod.onData((wsId, termId, st) => { got = { wsId, termId, st }; });
    statusMod.start('smoke-ws', dir);
    fs.writeFileSync(path.join(dir, 't9.status'), 'idle-noise\nworking\n'); // last line wins
    // up to 3 s: FSEvents on a loaded Mac runner took longer than 900 ms
    for (let i = 0; i < 30 && !got; i++) await new Promise(r => setTimeout(r, 100));
    check('status watcher emits last status line', got && got.wsId === 'smoke-ws' && got.termId === 't9' && got.st === 'working', JSON.stringify(got));
    statusMod.stop('smoke-ws');
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }

  // 12. claude version parse/compare (⟳ button visibility logic)
  {
    const up = require('./updater.cjs');
    check('claude version parse', JSON.stringify(up._parseVersion('2.1.283 (Claude Code)')) === '[2,1,283]', JSON.stringify(up._parseVersion('2.1.283 (Claude Code)')));
    check('claude version changed compare', up._versionChanged('2.1.283 (x)', '2.2.0 (y)') === true && up._versionChanged('2.1.283 (x)', '2.1.283 (y)') === false && up._versionChanged(null, '2.2.0') === false, 'major/minor/patch + null-safety');
  }

  // 13. source fingerprint (↻ restart-button detection)
  {
    const ss = require('./srcstate.cjs');
    check('source fingerprint of repo', typeof ss.fingerprint(U.ROOT) === 'string', ss.fingerprint(U.ROOT));
    const fpRoot = path.join(U.dataRoot(), 'fp-test', 'main');
    fs.mkdirSync(fpRoot, { recursive: true });
    fs.writeFileSync(path.join(fpRoot, 'a.cjs'), '1');
    const before = ss.fingerprint(path.join(U.dataRoot(), 'fp-test'));
    fs.writeFileSync(path.join(fpRoot, 'a.cjs'), 'longer content changes size+mtime');
    const after = ss.fingerprint(path.join(U.dataRoot(), 'fp-test'));
    check('source fingerprint detects change', before !== after, `${before} -> ${after}`);
    try { fs.rmSync(path.join(U.dataRoot(), 'fp-test'), { recursive: true, force: true }); } catch {}
  }

  // 14. tree watcher (live file-tree refresh) + ignore-path filter
  {
    const tw = require('./treewatch.cjs');
    const dir = path.join(U.dataRoot(), 'treewatch-smoke', 'src');
    fs.mkdirSync(dir, { recursive: true });
    let fired = 0;
    let ignoredFired = false;
    tw.onData((wsId) => { if (wsId === 'tw-ws') fired++; if (wsId === 'tw-bad') ignoredFired = true; });
    tw.start('tw-ws', path.join(U.dataRoot(), 'treewatch-smoke'));
    // macOS: an FSEvents stream starts asynchronously and misses writes made in
    // its first moments (arm64 runner: fired=0). The app reads the tree from disk
    // after starting the watch, so only later writes matter: let it settle.
    if (process.platform === 'darwin') await new Promise(r => setTimeout(r, 1000));
    fs.writeFileSync(path.join(dir, 'new-file.ts'), 'x');
    const deadline = Date.now() + 4000;
    while (!fired && Date.now() < deadline) await new Promise(r => setTimeout(r, 150));
    check('tree watcher fires on new file', fired > 0, `fired=${fired}`);
    check('ignore-path filter', U.isIgnoredPath('src/node_modules/pkg/x.js') === true && U.isIgnoredPath('a/b.tsbuildinfo') === true && U.isIgnoredPath('src/new-file.ts') === false
      && U.isIgnoredPath('.claude/worktrees/agent-5/src/a.js') === true && U.isIgnoredPath('.claude/settings.json') === false
      && U.isIgnoredPath('src/worktrees/a.js') === false, '');
    // out/, dist/, build/… are shown in the tree and watched, but stay out of Ctrl+P/search
    check('output folders: tree shows + watches them, index still skips them',
      !U.TREE_HIDDEN_NAMES.has('out') && U.TREE_HIDDEN_NAMES.has('node_modules') && U.IGNORED_NAMES.has('out')
      && U.isWatchIgnored('out/shot.png') === false && U.isWatchIgnored('app/dist/a.js') === false
      && U.isWatchIgnored('node_modules/x/a.js') === true && U.isWatchIgnored('.claude/worktrees/a/b.js') === true
      && U.isIgnoredPath('out/shot.png') === true, '');
    tw.stop('tw-ws');
    try { fs.rmSync(path.join(U.dataRoot(), 'treewatch-smoke'), { recursive: true, force: true }); } catch {}
    void ignoredFired;
  }

  // 15. drag-drop copy (collision-safe)
  {
    const srcDir = path.join(U.dataRoot(), 'copyin-smoke');
    fs.mkdirSync(srcDir, { recursive: true });
    const src = path.join(srcDir, 'logo.png');
    fs.writeFileSync(src, 'pngdata');
    const dest = path.join(srcDir, 'dest');
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(dest, 'logo.png'), 'existing');
    const n1 = U.copyIn(src, dest);
    const n2 = U.copyIn(src, dest);
    check('copyIn collision-safe rename', n1 === 'logo (2).png' && n2 === 'logo (3).png' && fs.readFileSync(path.join(dest, 'logo.png'), 'utf8') === 'existing', `${n1}, ${n2}`);
    try { fs.rmSync(srcDir, { recursive: true, force: true }); } catch {}
  }

  // 16. tree file operations: jail guard + fsops create/mkdir/rename/remove
  {
    const os = require('node:os');
    const fsops = require('./fsops.cjs');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vibespace-fsops-'));
    const nested = path.join(root, 'sub');
    fs.mkdirSync(nested);

    // jail guard
    const inside = path.join(root, 'sub', 'x.txt');
    check('jailed accepts nested path', U.jailed(root, inside) === path.resolve(inside), U.jailed(root, inside) || 'null');
    check('jailed rejects .. escape', U.jailed(root, path.join(root, '..', 'escape.txt')) === null);
    const sibling = path.join(path.dirname(root), path.basename(root) + 'suffix'); // D:\a vs D:\ab
    check('jailed rejects sibling-prefix path', U.jailed(root, sibling) === null, sibling);
    const otherDrive = (root[0].toUpperCase() === 'Q' ? 'Z' : 'Q') + ':\\elsewhere\\file.txt';
    check('jailed rejects other-drive path', U.jailed(root, otherDrive) === null, otherDrive);

    // create + guards
    const made = fsops.create(root, nested, 'newfile.ts');
    check('fsops.create makes empty file', made.path === path.join(nested, 'newfile.ts') && fs.existsSync(made.path) && fs.statSync(made.path).size === 0, made.path);
    let threw = false; try { fsops.create(root, nested, 'newfile.ts'); } catch { threw = true; }
    check('fsops.create refuses existing target', threw);
    threw = false; try { fsops.create(root, nested, 'a/b.ts'); } catch { threw = true; }
    check('fsops.create refuses name with separator', threw);
    threw = false; try { fsops.create(root, path.dirname(root), 'x.ts'); } catch { threw = true; }
    check('fsops.create refuses dir outside root', threw);

    // mkdir
    const md = fsops.mkdir(root, nested, 'newdir');
    check('fsops.mkdir makes dir', fs.existsSync(md.path) && fs.statSync(md.path).isDirectory(), md.path);

    // rename + guard
    const renamed = path.join(nested, 'renamed.ts');
    check('fsops.rename moves inside jail', fsops.rename(root, made.path, renamed) === true && fs.existsSync(renamed) && !fs.existsSync(made.path));
    threw = false; try { fsops.rename(root, renamed, path.join(path.dirname(root), 'stolen.ts')); } catch { threw = true; }
    check('fsops.rename refuses destination outside root', threw);

    // remove: real Recycle-Bin move (smoke runs inside app whenReady, so
    // shell.trashItem is available); guards are sync throws.
    let gone = null;
    try { gone = await fsops.remove(root, renamed); } catch (err) { gone = err; }
    check('fsops.remove trashes via shell.trashItem', gone === true && !fs.existsSync(renamed), gone instanceof Error ? gone.message : 'ok');
    threw = false; try { await fsops.remove(root, path.join(path.dirname(root), 'other.txt')); } catch { threw = true; }
    check('fsops.remove refuses outside root', threw);
    threw = false; try { await fsops.remove(root, path.join(root, 'nope.txt')); } catch { threw = true; }
    check('fsops.remove refuses nonexistent', threw);

    try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
  }

  // 16b. media preview: vsfile:// (main/mediaserve.cjs) on a temp repo — every
  //      platform. The handler is driven directly (the registered one only
  //      serves workspaces with a window in this process); net.fetch then
  //      proves the scheme itself is registered.
  {
    const os = require('node:os');
    const ms = require('./mediaserve.cjs');
    const mu = await import(require('node:url').pathToFileURL(path.join(U.ROOT, 'renderer', 'workspace', 'ui', 'mediaurl.js')).href);
    // mkdtemp path as-is (macOS: /var/… is a symlink to /private/var/…)
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'vibespace-media-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'vibespace-media-out-'));
    try {
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
      const mp4 = Buffer.alloc(100);
      for (let i = 0; i < mp4.length; i++) mp4[i] = i;
      fs.mkdirSync(path.join(repo, 'ads', 'week 1'), { recursive: true });
      const pngFile = path.join(repo, 'ads', 'week 1', 'logo #1.png'); // space + '#' must survive the URL
      const mp4File = path.join(repo, 'ads', 'clip.mp4');
      fs.writeFileSync(pngFile, png);
      fs.writeFileSync(mp4File, mp4);
      fs.writeFileSync(path.join(repo, 'notes.txt'), 'x');
      fs.writeFileSync(path.join(outside, 'secret.png'), png);
      const h = ms.handler((id) => (id === 'smoke-media' ? repo : null));
      const get = (url, headers = {}) => h(new Request(url, { headers }));
      const url = (f) => mu.mediaUrl('smoke-media', f, 1234);

      const r1 = await get(url(pngFile));
      const b1 = Buffer.from(await r1.arrayBuffer());
      const r2 = await get(url(mp4File));
      const b2 = Buffer.from(await r2.arrayBuffer());
      check('media: full GET 200 with type, length, no-store (png + mp4)',
        r1.status === 200 && r1.headers.get('content-type') === 'image/png' && b1.equals(png)
        && r1.headers.get('content-length') === String(png.length) && r1.headers.get('cache-control') === 'no-store'
        && r2.status === 200 && r2.headers.get('content-type') === 'video/mp4' && b2.equals(mp4) && r2.headers.get('accept-ranges') === 'bytes',
        `${r1.status} ${r1.headers.get('content-type')} ${b1.length}B / ${r2.status} ${r2.headers.get('content-type')} ${b2.length}B`);

      const r3 = await get(url(mp4File), { Range: 'bytes=0-9' });
      const b3 = Buffer.from(await r3.arrayBuffer());
      const r4 = await get(url(mp4File), { Range: 'bytes=90-' });
      const b4 = Buffer.from(await r4.arrayBuffer());
      const r5 = await get(url(mp4File), { Range: 'bytes=500-' });
      check('media: Range → 206 + Content-Range + exact bytes; past the end → 416',
        r3.status === 206 && r3.headers.get('content-range') === 'bytes 0-9/100' && r3.headers.get('content-length') === '10'
        && b3.equals(mp4.subarray(0, 10)) && r4.status === 206 && b4.equals(mp4.subarray(90))
        && r5.status === 416 && r5.headers.get('content-range') === 'bytes */100',
        `${r3.status} ${r3.headers.get('content-range')} ${b3.length}B; ${r4.status} ${b4.length}B; ${r5.status}`);

      const out = await get(url(path.join(outside, 'secret.png')));
      const base = mu.mediaUrl('smoke-media', repo); // no ?v= — segments get appended
      const dots = await get(base + '/../' + encodeURIComponent(path.basename(outside)) + '/secret.png');
      const dots2 = await get(base + '/%2e%2e/' + encodeURIComponent(path.basename(outside)) + '/secret.png');
      const smuggled = await get(base + '/..%2F' + encodeURIComponent(path.basename(outside)) + '%2Fsecret.png');
      const txt = await get(url(path.join(repo, 'notes.txt')));
      const otherWs = await h(new Request(mu.mediaUrl('not-this-process', pngFile)));
      const missing = await get(url(path.join(repo, 'nope.png')));
      check('media: outside the repo, .. traversal, non-media, foreign workspace, missing → rejected',
        out.status === 403 && dots.status === 403 && dots2.status === 403 && smuggled.status === 404
        && txt.status === 403 && otherWs.status === 404 && missing.status === 404,
        JSON.stringify({ out: out.status, dots: dots.status, dots2: dots2.status, smuggled: smuggled.status, txt: txt.status, otherWs: otherWs.status, missing: missing.status }));

      // a link inside the repo pointing out (junction on Windows: no admin needed)
      let linkStatus = 'skipped';
      try {
        fs.symlinkSync(outside, path.join(repo, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
        linkStatus = (await get(url(path.join(repo, 'linked', 'secret.png')))).status;
      } catch (e) { linkStatus = 'skipped: ' + e.code; }
      check('media: symlink/junction escape → 403 (realpath)', linkStatus === 403 || String(linkStatus).startsWith('skipped'), String(linkStatus));

      // pure path/range logic, both platforms' path rules on any machine
      const win = 'D:\\Users\\Ad Maker\\Kampagne #2\\b%20ild.png';
      const mac = '/Users/ad maker/Desktop/über?.mp4';
      const back = (u, p) => { const r = ms.parseUrl(u, p); return r && r.wsId === 'w-1' ? r.file : null; };
      const rt = back(mu.mediaUrl('w-1', win, 5), path.win32) === win && back(mu.mediaUrl('w-1', win.replace(/\\/g, '/')), path.win32) === win
        && back(mu.mediaUrl('w-1', mac, 5), path.posix) === mac;
      const segRefused = [['C%3A', '..', 'x.png'], ['C%3A', 'a%5Cb.png'], ['C%3A', 'f.png%3Astream'], ['%5C%5Cserver', 'x.png'], ['C%3A', '%00.png']]
        .every(s => ms.pathFromSegments(s, path.win32) === null) && ms.pathFromSegments(['Users', '..', 'x'], path.posix) === null
        && ms.pathFromSegments(['%E0%A4%A'], path.posix) === null;
      const pr = (hdr, size) => JSON.stringify(ms.parseRange(hdr, size));
      const ranges = pr('bytes=0-9', 100) === '{"start":0,"end":9}' && pr('bytes=95-200', 100) === '{"start":95,"end":99}'
        && pr('bytes=-10', 100) === '{"start":90,"end":99}' && pr('bytes=-500', 100) === '{"start":0,"end":99}'
        && pr('bytes=100-', 100) === '"unsatisfiable"' && pr('bytes=-0', 100) === '"unsatisfiable"' && pr('bytes=0-', 0) === '"unsatisfiable"'
        && pr(null, 100) === 'null' && pr('bytes=5-2', 100) === 'null' && pr('bytes=0-1,4-5', 100) === 'null' && pr('items=0-1', 100) === 'null';
      const kinds = ms.kindOf('a.PNG') === 'image' && ms.kindOf('x.svg') === 'image' && ms.kindOf('c.mov') === 'video'
        && ms.kindOf('s.m4a') === 'audio' && ms.kindOf('n.txt') === null && ms.kindOf('z.zip') === null;
      check('media: URL round-trip (Windows + macOS paths), segment guards, Range parsing, kinds',
        rt && segRefused && ranges && kinds, JSON.stringify({ rt, segRefused, ranges, kinds }));

      // the real registration answers (no window of this ws here → 404, not a network error)
      if (process.versions.electron) {
        let st = null;
        try { st = (await require('electron').net.fetch(mu.mediaUrl('smoke-none', pngFile))).status; } catch (e) { st = 'threw: ' + e.message; }
        check('media: vsfile:// scheme registered (net.fetch reaches the handler)', st === 404, String(st));
      }
    } finally {
      // drop the link itself first, never through it
      const link = path.join(repo, 'linked');
      try { fs.unlinkSync(link); } catch { try { fs.rmdirSync(link); } catch {} }
      try { fs.rmSync(repo, { recursive: true, force: true }); } catch {}
      try { fs.rmSync(outside, { recursive: true, force: true }); } catch {}
    }
  }

  // 17. gitdiff: CRLF normalization + end-to-end pairs on a temp git repo
  {
    const os = require('node:os');
    const gitdiff = require('./gitdiff.cjs');
    check('gitdiff _normalize strips CRLF', gitdiff._normalize('a\r\nb\r\n') === 'a\nb\n' && gitdiff._normalize('a\nb') === 'a\nb');
    const gitOk = await new Promise((res) => {
      const p = require('node:child_process').spawn('git', ['--version'], { windowsHide: true });
      p.on('error', () => res(false));
      p.on('close', (c) => res(c === 0));
    });
    if (!gitOk) {
      check('gitdiff end-to-end (git on PATH)', true, 'skipped — git not on PATH');
    } else {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vibespace-gitdiff-'));
      const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'vibespace-nogit-'));
      const exec = (args) => new Promise((res) => {
        const p = require('node:child_process').spawn('git', args, { cwd: root, windowsHide: true });
        p.on('error', () => res(false));
        p.on('close', (c) => res(c === 0));
      });
      await exec(['init']);
      await exec(['config', 'user.email', 'smoke@vibespace.local']);
      await exec(['config', 'user.name', 'VibeSpace Smoke']);
      fs.writeFileSync(path.join(root, 'a.txt'), 'one\r\ntwo\r\n');
      fs.writeFileSync(path.join(root, 'del.txt'), 'bye');
      await exec(['add', 'a.txt', 'del.txt']);
      await exec(['commit', '-m', 'init']);
      fs.writeFileSync(path.join(root, 'a.txt'), 'one\r\nTWO\r\n'); // modify
      const d1 = await gitdiff.diff(root);
      const by1 = Object.fromEntries((d1?.files || []).map(f => [f.rel, f]));
      check('gitdiff modified pair (normalized)', by1['a.txt'] && by1['a.txt'].status === 'M'
        && by1['a.txt'].original.includes('two') && by1['a.txt'].modified.includes('TWO')
        && !by1['a.txt'].original.includes('\r'), JSON.stringify(by1['a.txt'] || null).slice(0, 80));
      fs.writeFileSync(path.join(root, 'untracked.txt'), 'fresh');
      fs.rmSync(path.join(root, 'del.txt')); // delete
      const d2 = await gitdiff.diff(root, { refresh: true });
      const by2 = Object.fromEntries((d2?.files || []).map(f => [f.rel, f]));
      check('gitdiff deleted file empty modified', by2['del.txt'] && by2['del.txt'].status === 'D' && by2['del.txt'].modified === '', JSON.stringify(by2['del.txt'] || null));
      check('gitdiff untracked counts as added', by2['untracked.txt'] && by2['untracked.txt'].status === 'U' && by2['untracked.txt'].original === '' && by2['untracked.txt'].modified === 'fresh', JSON.stringify(by2['untracked.txt'] || null));
      check('gitdiff non-repo resolves null', (await gitdiff.diff(empty)) === null);

      // 17b. githistory (History tab): log, agent trailer, rename-aware commit
      // files, before/after pair, branch chip data, non-repo → null
      const gh = require('./githistory.cjs');
      await exec(['add', '-A']);
      await exec(['commit', '-m', 'second']);
      await exec(['mv', 'a.txt', 'b.txt']);
      await exec(['commit', '-m', 'rename a\n\nCo-Authored-By: Claude <noreply@anthropic.com>']);
      const lg = await gh.log(root, { limit: 2 });
      check('githistory log pages + agent trailer', lg && lg.commits.length === 2 && lg.more === true
        && lg.commits[0].subject === 'rename a' && lg.commits[0].agent === true && lg.commits[1].agent === false,
      JSON.stringify(lg && lg.commits.map(c => [c.subject, c.agent])));
      const cm = lg && await gh.commit(root, lg.commits[0].sha);
      const ren = cm && cm.files.find(f => f.status === 'R');
      check('githistory commit detects rename', ren && ren.from === 'a.txt' && ren.rel === 'b.txt', JSON.stringify(cm && cm.files));
      const second = lg && await gh.commit(root, lg.commits[1].sha);
      const mod = second && second.files.find(f => f.rel === 'a.txt');
      const pair = mod && await gh.commitFileDiff(root, second.sha, mod);
      check('githistory before/after pair', pair && pair.original === 'one\ntwo\n' && pair.modified === 'one\nTWO\n', JSON.stringify(pair));
      const fh = await gh.log(root, { path: 'b.txt', follow: true });
      check('githistory file history follows renames', fh && fh.commits.length === 3, String(fh && fh.commits.length));
      const br = await gh.branch(root);
      check('githistory branch info', br && br.head && br.oid === lg.commits[0].sha && br.upstream === null && br.operation === null, JSON.stringify(br));
      check('githistory non-repo resolves null', (await gh.log(empty)) === null && (await gh.branch(empty)) === null);
      check('githistory rejects bad sha', (await gh.commit(root, '--output=x')) === null);

      // 17b2. background fetch (main/gitfetch.cjs): a bare remote + two clones;
      // a push from clone B shows up as behind=1 in clone A after ONE round.
      // Then an auth-requiring remote (local 401 server) must fail fast, with no
      // prompt and no askpass program run (env AND core.askPass point at a marker).
      {
        const gf = require('./gitfetch.cjs');
        const cp = require('node:child_process');
        const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vibespace-fetch-'));
        const g = (cwd, args) => cp.spawnSync('git', args, { cwd, windowsHide: true, encoding: 'utf8' }).status === 0;
        const bare = path.join(d, 'remote.git');
        const a = path.join(d, 'a');
        const b = path.join(d, 'b');
        let setup = g(d, ['init', '-q', '--bare', bare]);
        for (const c of [a, b]) {
          setup = setup && g(d, ['clone', '-q', bare, c]) && g(c, ['config', 'user.email', 'smoke@vibespace.local'])
            && g(c, ['config', 'user.name', 'VibeSpace Smoke']) && g(c, ['checkout', '-q', '-B', 'main']);
        }
        fs.writeFileSync(path.join(a, 'one.txt'), '1');
        setup = setup && g(a, ['add', '.']) && g(a, ['commit', '-qm', 'one']) && g(a, ['push', '-q', '-u', 'origin', 'main'])
          && g(b, ['pull', '-q', 'origin', 'main']);
        fs.writeFileSync(path.join(b, 'two.txt'), '2');
        setup = setup && g(b, ['add', '.']) && g(b, ['commit', '-qm', 'two']) && g(b, ['push', '-q', 'origin', 'main']);
        const before = await gh.branch(a);
        const r1 = await gf.fetchOnce(a);
        const after = await gh.branch(a);
        check('gitfetch one round → behind = 1', setup && before && before.behind === 0 && r1.ok && r1.changed
          && after && after.behind === 1 && !fs.existsSync(path.join(a, '.git', 'FETCH_HEAD')),
        JSON.stringify({ setup, r1, behind: after && after.behind }));
        fs.writeFileSync(path.join(a, '.git', 'index.lock'), '');
        const r2 = await gf.fetchOnce(a);
        fs.rmSync(path.join(a, '.git', 'index.lock'), { force: true });
        check('gitfetch skips while index.lock exists', r2.skipped === 'index.lock present', JSON.stringify(r2));
        check('gitfetch skips a repo without upstream', (await gf.fetchOnce(root)).skipped === 'no upstream');

        // 17b3. ⬇ Update (main/gitpull.cjs) on the same clones: a is behind by
        // one (two.txt). Fast-forward keeps unrelated local work; a file
        // changed on both sides, an untracked file the update would create and
        // commits on both sides are all refused with NOTHING changed.
        {
          const gp = require('./gitpull.cjs');
          const head = (c) => cp.spawnSync('git', ['rev-parse', 'HEAD'], { cwd: c, encoding: 'utf8' }).stdout.trim();
          const inc = await gp.incoming(a);
          check('gitpull incoming lists the waiting commit', inc && inc.count === 1 && inc.subjects[0] === 'two', JSON.stringify(inc));
          fs.writeFileSync(path.join(a, 'one.txt'), '1 local'); // tracked edit the update doesn't touch
          fs.writeFileSync(path.join(a, 'mine.txt'), 'untracked');
          const p1 = await gp.fastForward(a);
          check('gitpull fast-forward keeps unrelated local work', p1.ok && p1.count === 1 && fs.existsSync(path.join(a, 'two.txt'))
            && fs.readFileSync(path.join(a, 'one.txt'), 'utf8') === '1 local' && fs.existsSync(path.join(a, 'mine.txt'))
            && (await gh.branch(a))?.behind === 0, JSON.stringify(p1));
          // the click's fetch clears a failing schedule ("Can't check" must not outlive a sign-in fix)
          const sched = gf.start('smoke-pull', a, { firstMs: 3600000 });
          sched.failures = 3; sched.error = 'could not read Username';
          check('gitpull with nothing new is up to date', (await gp.fastForward(a)).upToDate === true);
          const inf = gf.info('smoke-pull');
          gf.stop('smoke-pull');
          check('gitpull fetch clears the background fetch failure state', inf && inf.failures === 0 && !inf.error && inf.at, JSON.stringify(inf));
          // b changes one.txt too → a's edit is in the way
          fs.writeFileSync(path.join(b, 'one.txt'), '1 from b');
          g(b, ['commit', '-qam', 'one from b']) && g(b, ['push', '-q', 'origin', 'main']);
          let h0 = head(a);
          const p2 = await gp.fastForward(a);
          check('gitpull refuses a file changed on both sides, changes nothing', !p2.ok && p2.reason === 'local-changes'
            && p2.tracked.join() === 'one.txt' && !p2.untracked.length && head(a) === h0
            && fs.readFileSync(path.join(a, 'one.txt'), 'utf8') === '1 local', JSON.stringify(p2));
          // b adds three.txt while a has an untracked three.txt
          g(a, ['checkout', '-q', '--', 'one.txt']);
          fs.writeFileSync(path.join(b, 'three.txt'), '3');
          g(b, ['add', '.']) && g(b, ['commit', '-qm', 'three']) && g(b, ['push', '-q', 'origin', 'main']);
          fs.writeFileSync(path.join(a, 'three.txt'), 'mine');
          h0 = head(a);
          const p3 = await gp.fastForward(a);
          check('gitpull refuses an untracked file the update would create', !p3.ok && p3.reason === 'local-changes'
            && p3.untracked.join() === 'three.txt' && head(a) === h0 && fs.readFileSync(path.join(a, 'three.txt'), 'utf8') === 'mine', JSON.stringify(p3));
          fs.rmSync(path.join(a, 'three.txt'));
          // commits on both sides
          fs.writeFileSync(path.join(a, 'four.txt'), '4');
          g(a, ['add', 'four.txt']) && g(a, ['commit', '-qm', 'four']);
          h0 = head(a);
          const p4 = await gp.fastForward(a);
          check('gitpull refuses diverged history', !p4.ok && p4.reason === 'diverged' && p4.ahead === 1 && p4.behind === 2 && head(a) === h0, JSON.stringify(p4));
          fs.writeFileSync(path.join(a, '.git', 'index.lock'), '');
          const p5 = await gp.fastForward(a, { fetch: false });
          fs.rmSync(path.join(a, '.git', 'index.lock'), { force: true });
          check('gitpull waits while an agent commits (index.lock)', !p5.ok && p5.reason === 'busy', JSON.stringify(p5));
          check('gitpull refuses a branch without upstream', (await gp.fastForward(root, { fetch: false })).reason === 'no-upstream');
          const ps = gp._parseStatus(' M a b.txt\0R  new.txt\0old.txt\0?? x.txt\0');
          check('gitpull status parser skips rename sources', JSON.stringify(ps.map(e => e.path)) === '["a b.txt","new.txt","x.txt"]', JSON.stringify(ps));
          check('gitpull auth error detection', gp.isAuthError("fatal: could not read Username for 'https://github.com': terminal prompts disabled")
            && gp.isAuthError('remote: Repository not found.') && !gp.isAuthError('Could not resolve host: github.com'));
        }

        const marker = path.join(d, 'askpass-ran.txt');
        const askpass = path.join(d, 'askpass.cmd');
        fs.writeFileSync(askpass, `@echo off\r\necho ran>>"${marker}"\r\necho secret\r\n`);
        const http = require('node:http');
        const srv = http.createServer((req, res) => { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="smoke"' }); res.end(); });
        await new Promise((res) => srv.listen(0, '127.0.0.1', res));
        g(a, ['remote', 'set-url', 'origin', `http://127.0.0.1:${srv.address().port}/private.git`]);
        g(a, ['config', 'core.askPass', askpass.replace(/\\/g, '/')]);
        const saved = { GIT_ASKPASS: process.env.GIT_ASKPASS, SSH_ASKPASS: process.env.SSH_ASKPASS };
        process.env.GIT_ASKPASS = askpass;
        process.env.SSH_ASKPASS = askpass;
        const t0 = Date.now();
        const r3 = await gf.fetchOnce(a, { timeout: 45000 });
        const ms = Date.now() - t0;
        for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
        srv.close();
        check('gitfetch auth-required remote fails fast, no prompt', r3.ok === false && !r3.timedOut && ms < 40000 && !fs.existsSync(marker),
          `${ms} ms, askpass ran=${fs.existsSync(marker)}: ${r3.error}`);
        try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
      }

      // 17c. worktree tabs (main/worktrees.cjs) on a dirty main tree
      {
        const wt = require('./worktrees.cjs');
        fs.writeFileSync(path.join(root, 'b.txt'), 'main tree edit'); // dirty main tree
        const a = await wt.create(root, 'Agent 5');
        const b = await wt.create(root, 'agent-5'); // folder + branch taken → -2
        const excl = fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8').split(/\r?\n/).filter(l => l === '/.claude/worktrees/').length;
        const st = await new Promise((res) => {
          let out = '';
          const p = require('node:child_process').spawn('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: root, windowsHide: true });
          p.stdout.on('data', (d) => { out += d; });
          p.on('close', () => res(out));
        });
        check('worktrees.create: path/branch/base, unique -2, exclude line once, main status clean of it',
          a.ok && a.name === 'agent-5' && a.branch === 'vs/agent-5' && a.path === path.join(root, '.claude', 'worktrees', 'agent-5') && fs.existsSync(path.join(a.path, 'a.txt')) === false
          && fs.existsSync(path.join(a.path, 'b.txt')) && fs.readFileSync(path.join(a.path, 'b.txt'), 'utf8') !== 'main tree edit'
          && b.ok && b.name === 'agent-5-2' && b.base === a.base && excl === 1 && !st.includes('.claude'),
          JSON.stringify({ a: a.ok && [a.name, a.branch, a.base], b: b.ok && b.name, excl, st }));
        // work in b: one commit + one uncommitted file
        const inB = (args) => new Promise((res) => {
          const p = require('node:child_process').spawn('git', args, { cwd: b.path, windowsHide: true });
          p.on('close', (c) => res(c === 0));
        });
        fs.writeFileSync(path.join(b.path, 'new.txt'), 'x');
        await inB(['add', 'new.txt']);
        await inB(['commit', '-m', 'wt work']);
        fs.writeFileSync(path.join(b.path, 'loose.txt'), 'y');
        const ls = await wt.list(root);
        const la = ls && ls.find(w => w.name === 'agent-5');
        const lb = ls && ls.find(w => w.name === 'agent-5-2');
        check('worktrees.list: dirty/ahead/merged/exists', la && la.dirty === 0 && la.ahead === 0 && la.merged && la.exists
          && lb && lb.dirty === 1 && lb.ahead === 1 && !lb.merged && lb.loss === '1 commit not merged · 1 uncommitted file',
          JSON.stringify(ls && ls.map(w => [w.name, w.dirty, w.ahead, w.merged, w.loss])));
        // an unknown count (git failed / base branch gone) must read as a loss, never as "safe to delete"
        const closed = [wt.lossText({ ahead: null, dirty: 0 }), wt.lossText({ ahead: 0, dirty: null }), wt.lossText({ ahead: 0, merged: true, dirty: 0 })];
        check('worktrees.lossText fails closed on unknown counts', closed[0] !== '' && closed[1] !== '' && closed[2] === '', JSON.stringify(closed));
        const refused = await wt.remove(root, 'agent-5-2');
        const safe = await wt.remove(root, 'agent-5');
        const discarded = await wt.remove(root, 'agent-5-2', { discard: true });
        const branches = await new Promise((res) => {
          let out = '';
          const p = require('node:child_process').spawn('git', ['branch', '--list', 'vs/*'], { cwd: root, windowsHide: true });
          p.stdout.on('data', (d) => { out += d; });
          p.on('close', () => res(out.trim()));
        });
        const left = await wt.list(root);
        check('worktrees.remove: safe refuses work, removes clean, discard forces, branches deleted',
          refused.ok === false && refused.kept === true && /1 commit not merged/.test(refused.reason)
          && safe.ok && !fs.existsSync(a.path) && discarded.ok && !fs.existsSync(b.path) && branches === '' && left && left.length === 0,
          JSON.stringify({ refused, safe, discarded, branches, left: left && left.length }));
        check('worktrees on a non-repo: create refuses, list null', (await wt.create(empty, 'x')).ok === false && (await wt.list(empty)) === null);
        // copyEnv: untracked .env* from the repo root, a tracked one never overwritten
        const inRoot = (args) => new Promise((res) => {
          const p = require('node:child_process').spawn('git', args, { cwd: root, windowsHide: true });
          p.on('close', (c) => res(c === 0));
        });
        fs.writeFileSync(path.join(root, '.env.example'), 'tracked');
        await inRoot(['add', '.env.example']);
        await inRoot(['commit', '-m', 'env example']);
        fs.writeFileSync(path.join(root, '.env.example'), 'local edit');
        fs.writeFileSync(path.join(root, '.env'), 'SECRET=1');
        const c = await wt.create(root, 'env-agent', { copyEnv: true });
        const plain = await wt.create(root, 'env-plain');
        const rd = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
        check('worktrees.create copyEnv: untracked .env* copied, tracked kept, off by default',
          c.ok && JSON.stringify(c.copied) === '[".env"]' && rd(path.join(c.path, '.env')) === 'SECRET=1'
          && rd(path.join(c.path, '.env.example')) === 'tracked'
          && plain.ok && plain.copied.length === 0 && rd(path.join(plain.path, '.env')) === null,
          JSON.stringify({ c: c.ok && c.copied, plain: plain.ok && plain.copied }));
        if (c.ok) await wt.remove(root, c.name, { discard: true });
        if (plain.ok) await wt.remove(root, plain.name, { discard: true });
      }
      try { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(empty, { recursive: true, force: true }); } catch {}
    }
  }

  // 17. PATH rebuild from registry (the stripped/mangled-PATH class of bugs);
  //     macOS: from the login shell, merged with fixed fallbacks, never empty
  if (process.platform === 'darwin') {
    const rebuilt = U.rebuildPath('/usr/bin:/bin:.:/usr/bin/');
    const parts = rebuilt.split(':');
    check('PATH rebuild (macOS): login-shell PATH + fallbacks, deduped, no relative entries',
      parts.includes('/usr/bin') && parts.includes('/bin') && parts.length === new Set(parts).size && !parts.includes('.') && !parts.includes(''),
      `${parts.length} entries: ${rebuilt.slice(0, 200)}`);
    const t0 = Date.now();
    const noShell = U.rebuildPath('', { shell: '/nonexistent/zsh' });
    check('PATH rebuild (macOS): a broken login shell still gives a usable PATH', noShell.split(':').includes('/usr/bin') && Date.now() - t0 < 4000, noShell);
  }
  if (process.platform === 'win32') {
    const rebuilt = U.rebuildPath('C:\\Windows;C:\\Windows;junk;C:Windows');
    const parts = rebuilt.split(';');
    const dupes = parts.length !== new Set(parts.map(p => p.toLowerCase())).size;
    check('PATH rebuild: registry entries + dedupe', rebuilt.toLowerCase().includes('windows\\system32') && !dupes && !parts.includes('junk'), `${parts.length} entries`);
    // the real-world case: rebuild must work FROM a mangled PATH (reg.exe unreachable by name)
    const saved = process.env.PATH;
    process.env.PATH = 'C:Windows;C:WindowsSystem32';
    let fromMangled = '';
    try { fromMangled = U.rebuildPath(); } finally { process.env.PATH = saved; }
    check('PATH rebuild works from a mangled PATH', fromMangled.toLowerCase().includes('windows\\system32') && fromMangled.split(';').length > 3 && !fromMangled.split(';').includes('C:Windows'), `${fromMangled.split(';').length} entries`);
  }

  // 18. picker resume pinning (right-click + Claude → claude --resume)
  {
    const now = Date.now();
    const files = [
      { id: 'fresh', born: now - 1000, mtime: now - 500 },              // born after launch — not it
      { id: 'old-idle', born: now - 900000, mtime: now - 800000 },      // old but never touched — not it
      { id: 'old-picked', born: now - 900000, mtime: now - 1000 },      // old, appends since launch — IT
      { id: 'taken', born: now - 900000, mtime: now - 10 },             // newer appends but owned by another tab
    ];
    const picked = sessions._pickResumed(files, now - 60000, new Set(['taken']));
    check('picker resume picks the revived old conversation', picked && picked.id === 'old-picked', `picked=${picked && picked.id}`);
    const none = sessions._pickResumed([{ id: 'x', born: now - 5000, mtime: now - 4000 }], now - 60000, new Set());
    check('picker resume ignores fresh sessions', none === null, `got=${none && none.id}`);
  }

  // 19. junk "Electron.lnk" cleanup (pinned-before-shortcut taskbar bug)
  if (process.platform === 'win32') {
    const { shell } = require('electron');
    const shortcutsMod = require('./shortcuts.cjs');
    const realAppData = process.env.APPDATA;
    const fakeAppData = path.join(U.dataRoot(), 'fake-appdata');
    const progs = path.join(fakeAppData, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    fs.mkdirSync(progs, { recursive: true });
    process.env.APPDATA = fakeAppData;
    try {
      shell.writeShortcutLink(path.join(progs, 'Electron.lnk'), { target: process.execPath });           // junk: our exe, no args
      shell.writeShortcutLink(path.join(progs, 'Electron (2).lnk'), { target: process.execPath, args: '--workspace=x' }); // has args: keep
      shell.writeShortcutLink(path.join(progs, 'Other.lnk'), { target: process.execPath });              // not Electron*: keep
      const removed = shortcutsMod.removeJunkElectronLinks(process.execPath);
      const kept = fs.readdirSync(progs).sort().join(',');
      check('junk Electron.lnk cleanup (only bare strays)', removed.join(',') === 'Electron.lnk' && kept === 'Electron (2).lnk,Other.lnk', `removed=${removed} kept=${kept}`);
    } finally {
      process.env.APPDATA = realAppData;
      try { fs.rmSync(fakeAppData, { recursive: true, force: true }); } catch {}
    }
  }

  // 20. default workspace icon = per-name letter mark (never the app logo)
  {
    const icoMod = require('./ico.cjs');
    const a = path.join(U.dataRoot(), 'mark-a.ico');
    const b = path.join(U.dataRoot(), 'mark-b.ico');
    await icoMod.buildDefaultIco(a, 'Rocket');
    await icoMod.buildDefaultIco(b, 'Falcon');
    const ha = require('node:crypto').createHash('sha1').update(fs.readFileSync(a)).digest('hex');
    const hb = require('node:crypto').createHash('sha1').update(fs.readFileSync(b)).digest('hex');
    const appIco = path.join(U.ROOT, 'assets', 'app.ico');
    const happ = fs.existsSync(appIco) ? require('node:crypto').createHash('sha1').update(fs.readFileSync(appIco)).digest('hex') : '';
    check('default icons are per-workspace letter marks', ha !== hb && ha !== happ && fs.statSync(a).size > 1000, `${ha.slice(0, 8)} vs ${hb.slice(0, 8)}`);
  }

  // 21. terminal env has ONE path key and resolves user-PATH tools by name
  //     (the Path/PATH duplicate-key bug that broke node/python/MCP servers)
  if (process.platform === 'darwin') {
    // case-sensitive env: PATH is set, "Path" is a different variable and stays
    const e = ptyhost._withSinglePath({ Path: 'other', PATH: 'old', Other: '1' }, 'final');
    check('pty env (macOS) sets PATH only, case-sensitive', e.PATH === 'final' && e.Path === 'other' && e.Other === '1', JSON.stringify(e));
    const r = await new Promise((resolve) => {
      let buf = '';
      const termId = 'smokeenv';
      const marker = `__ENV_${Date.now()}__`;
      const timer = setTimeout(() => { ptyhost.onData(() => {}); ptyhost.kill(termId); resolve({ ok: false, detail: 'timeout: ' + buf.slice(-200) }); }, 20000);
      ptyhost.onData((id, chunk) => {
        if (id !== termId) return;
        buf += chunk;
        const flat = buf.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r?\n/g, '');
        // the echoed command has a quote right after "GIT="; the OUTPUT does not
        const m = flat.match(new RegExp(marker + 'GIT=([^"|]*)\\|USRBIN=(\\d)\\|' + marker + 'END'));
        if (!m) return;
        clearTimeout(timer);
        ptyhost.onData(() => {});
        ptyhost.kill(termId);
        resolve({ ok: /\/git$/.test(m[1].trim()) && m[2] === '1', detail: `git=${m[1].trim() || 'NOT FOUND'} usrBinOnPath=${m[2]}` });
      });
      try { ptyhost.create(termId, U.BIN_ROOT, 200, 30); } catch (err) { clearTimeout(timer); resolve({ ok: false, detail: 'spawn: ' + err.message }); return; }
      setTimeout(() => ptyhost.write(termId, `echo "${marker}GIT=""$(command -v git)""|USRBIN=""$([[ ":$PATH:" == *:/usr/bin:* ]] && echo 1 || echo 0)""|${marker}END"\r`), 1500);
    });
    check('terminal (macOS login zsh) has a full PATH: git by name, /usr/bin', r.ok, r.detail);
  }
  if (process.platform === 'win32') {
    const e = ptyhost._withSinglePath({ Path: 'full', PATH: 'stripped', path: 'x', Other: '1' }, 'final');
    const pathKeys = Object.keys(e).filter(k => k.toUpperCase() === 'PATH');
    check('pty env collapses to a single Path key', pathKeys.length === 1 && e.Path === 'final' && e.Other === '1', pathKeys.join(','));
    const r = await new Promise((resolve) => {
      let buf = '';
      const termId = 'smokeenv';
      const marker = `__ENV_${Date.now()}__`;
      const timer = setTimeout(() => { ptyhost.onData(() => {}); ptyhost.kill(termId); resolve({ ok: false, detail: 'timeout: ' + buf.slice(-200) }); }, 20000);
      ptyhost.onData((id, chunk) => {
        if (id !== termId) return;
        buf += chunk;
        const flat = buf.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r?\n/g, '');
        // the typed command echoes the marker too; the OUTPUT is "NODE=<path>|…"
        // with no quote after "=" — wait for that form specifically
        const m = flat.match(new RegExp(marker + 'NODE=([^"|]*)\\|NPMDIR=(\\d+)\\|' + marker + 'END'));
        if (!m) return;
        clearTimeout(timer);
        ptyhost.onData(() => {});
        ptyhost.kill(termId);
        resolve({ ok: /node\.exe$/i.test(m[1].trim()) && Number(m[2]) > 0, detail: `node=${m[1].trim() || 'NOT FOUND'} npmDirsOnPath=${m[2]}` });
      });
      try { ptyhost.create(termId, U.BIN_ROOT, 200, 30); } catch (err) { clearTimeout(timer); resolve({ ok: false, detail: 'spawn: ' + err.message }); return; }
      setTimeout(() => ptyhost.write(termId, `Write-Output ("${marker}NODE=" + (Get-Command node -ErrorAction SilentlyContinue).Source + "|NPMDIR=" + (($env:Path -split ';') -match 'Roaming\\\\npm').Count + "|${marker}END")\r`), 900);
    });
    check('terminal resolves node by name (full user PATH reaches ptys)', r.ok, r.detail);
  }

  // 22. claude data feed (claudefeed.cjs): reducer on real probe payloads (claude
  //     2.1.284 statusLine + hook bodies, trimmed) + server round-trip
  {
    const feed = require('./claudefeed.cjs');
    const slFirst = { session_id: 'sess-1', model: { id: 'claude-opus-5-5[1m]', display_name: 'Opus 5.5 (1M context)' },
      cost: { total_cost_usd: 0, total_lines_added: 0, total_lines_removed: 0 },
      context_window: { total_input_tokens: 0, total_output_tokens: 0, context_window_size: 1000000, current_usage: null, used_percentage: null, remaining_percentage: null },
      rate_limits: { five_hour: { used_percentage: 11, resets_at: 1790693400 }, seven_day: { used_percentage: 7, resets_at: 1791205200 } } };
    const slLater = { ...slFirst, session_name: 'Bash probe and task creation',
      cost: { total_cost_usd: 0.2978514, total_duration_ms: 22634, total_api_duration_ms: 7722, total_lines_added: 3, total_lines_removed: 1 },
      context_window: { total_input_tokens: 54422, total_output_tokens: 389, context_window_size: 1000000,
        current_usage: { input_tokens: 2, output_tokens: 389, cache_creation_input_tokens: 35663, cache_read_input_tokens: 18757 }, used_percentage: 5, remaining_percentage: 95 },
      prompt_cache: { warm: true, caching_observed: true, ttl: '1h', expires_at: 1790682660, hit_ratio: 0.34 } };
    let s = feed.reduce(null, 'sl', null, slFirst);
    const firstOk = s.context === null && s.model.name === 'Opus 5.5 (1M context)' && s.rateLimits.fiveHour.pct === 11 && s.rateLimits.fiveHour.resetsAt === 1790693400;
    s = feed.reduce(s, 'sl', null, slLater);
    const laterOk = s.context && s.context.pct === 5 && s.context.used === 54422 && s.context.size === 1000000
      && s.cost === 0.2978514 && s.linesAdded === 3 && s.linesRemoved === 1 && s.sessionName === 'Bash probe and task creation'
      && s.promptCache.expiresAt === 1790682660;
    s = feed.reduce(s, 'hook', 'PreToolUse', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'echo probe', description: 'Print probe' }, tool_use_id: 'toolu_1' });
    const doingOk = s.nowDoing && s.nowDoing.tool === 'Bash' && s.nowDoing.detail === 'echo probe';
    s = feed.reduce(s, 'hook', 'PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'echo probe' } });
    const permOk = s.attention === 'permission';
    s = feed.reduce(s, 'hook', 'Stop', { hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'done', background_tasks: [] }, 12345);
    const stopOk = s.nowDoing === null && s.attention === null && s.lastMessage === 'done' && s.turnEndedAt === 12345;
    s = feed.reduce(s, 'hook', 'TaskCreated', { task_id: '1', task_subject: 'alpha', task_description: 'Task alpha' });
    s = feed.reduce(s, 'hook', 'TaskCompleted', { task_id: '1', task_subject: 'alpha' });
    const taskOk = s.tasks.length === 1 && s.tasks[0].subject === 'alpha' && s.tasks[0].status === 'completed';
    const same = feed.reduce(s, 'hook', 'InstructionsLoaded', { file_path: 'x' }) === s; // unmodeled → no push
    check('claude feed reducer (statusLine + hooks)', firstOk && laterOk && doingOk && permOk && stopOk && taskOk && same,
      JSON.stringify({ firstOk, laterOk, doingOk, permOk, stopOk, taskOk, same }));

    // phase 2: TaskCreate/TaskUpdate tool calls, StopFailure, question attention,
    // idle_prompt ignored, subagent counting, turnStartedAt
    let p = feed.reduce(null, 'hook', 'UserPromptSubmit', { prompt: 'x' }, 1000);
    const turnOk = p.turnStartedAt === 1000;
    p = feed.reduce(p, 'hook', 'PostToolUse', { tool_name: 'TaskCreate', tool_input: { subject: 'alpha', description: 'Task alpha' }, tool_response: { task: { id: '1', subject: 'alpha' } } });
    p = feed.reduce(p, 'hook', 'TaskCreated', { task_id: '1', task_subject: 'alpha', task_description: 'Task alpha' }); // no duplicate
    p = feed.reduce(p, 'hook', 'PostToolUse', { tool_name: 'TaskCreate', tool_input: { subject: 'beta' }, tool_response: { task: { id: '2', subject: 'beta' } } });
    p = feed.reduce(p, 'hook', 'PostToolUse', { tool_name: 'TaskUpdate', tool_input: { taskId: '1', status: 'in_progress', activeForm: 'Doing alpha' }, tool_response: { success: true } });
    p = feed.reduce(p, 'hook', 'PostToolUse', { tool_name: 'TaskUpdate', tool_input: { taskId: '2', status: 'completed' } });
    const tasksOk = p.tasks.length === 2 && p.tasks[0].status === 'in_progress' && p.tasks[0].activeForm === 'Doing alpha' && p.tasks[1].status === 'completed';
    p = feed.reduce(p, 'hook', 'PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [] } });
    const askOk = p.attention === 'question' && feed.attentionText(p) === 'is asking you a question';
    p = feed.reduce(p, 'hook', 'PostToolUse', { tool_name: 'AskUserQuestion', tool_input: {} });
    const askClearOk = p.attention === null;
    const idle = feed.reduce(p, 'hook', 'Notification', { message: 'Claude is waiting for your input', notification_type: 'idle_prompt' });
    const idleOk = idle === p && idle.attention === null;
    p = feed.reduce(p, 'hook', 'SubagentStart', { agent_id: 'a' });
    p = feed.reduce(p, 'hook', 'SubagentStart', { agent_id: 'b' });
    p = feed.reduce(p, 'hook', 'SubagentStop', { agent_id: 'a' });
    const subOk = p.subagents === 1;
    p = feed.reduce(p, 'hook', 'StopFailure', { error: 'rate_limit', error_details: 'Too many requests' }, 2000);
    const failOk = p.failure && p.failure.reason === 'rate limit: Too many requests' && p.failure.at === 2000 && p.subagents === 0
      && feed.attentionText(p) === 'turn failed: rate limit: Too many requests';
    p = feed.reduce(p, 'hook', 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
    p = feed.reduce(p, 'hook', 'PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
    const failStays = Boolean(p.failure); // only the next prompt clears it
    p = feed.reduce(p, 'hook', 'UserPromptSubmit', { prompt: 'retry' }, 3000);
    const failCleared = p.failure === null && p.attention === null && p.turnStartedAt === 3000;
    p = feed.reduce(p, 'hook', 'PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
    const permText = feed.attentionText(p) === 'needs permission: Bash — npm test';
    const sub0 = feed.reduce(p, 'hook', 'SubagentStop', {}); // floor at 0
    check('claude feed reducer phase 2 (tasks, failure, question, idle, subagents)',
      turnOk && tasksOk && askOk && askClearOk && idleOk && subOk && failOk && failStays && failCleared && permText && sub0 === p,
      JSON.stringify({ turnOk, tasksOk, askOk, askClearOk, idleOk, subOk, failOk, failStays, failCleared, permText, sub0: sub0 === p }));

    // an expired claude.ai login (StopFailure error=authentication_failed, seen
    // live 2026-11-05: "Login reached its time limit · Please run /login") says
    // the fix, not a bare kind (light tooltip, strip, toast body)
    {
      const q = feed.reduce(null, 'hook', 'StopFailure', { error: 'authentication_failed' }, 2000);
      check('claude feed: a login-expiry failure says run /login',
        Boolean(q.failure && q.failure.type === 'authentication_failed')
        && feed.attentionText(q) === 'turn failed: the Claude login expired — run /login in this tab',
        feed.attentionText(q) || 'no text');
    }

    // a dialog is closed only by the thread that opened it: a background
    // subagent's tool calls must not clear the main agent's question
    {
      let a = feed.reduce(null, 'hook', 'UserPromptSubmit', { prompt: 'x' });
      a = feed.reduce(a, 'hook', 'PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [] } });
      const q1 = a.attention;
      a = feed.reduce(a, 'hook', 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' }, agent_id: 'sub1' });
      a = feed.reduce(a, 'hook', 'PostToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' }, agent_id: 'sub1' });
      const q2 = a.attention;
      a = feed.reduce(a, 'hook', 'PostToolUse', { tool_name: 'AskUserQuestion', tool_input: {} });
      const q3 = a.attention;
      a = feed.reduce(a, 'hook', 'PermissionRequest', { tool_name: 'Bash', tool_input: {}, agent_id: 'sub2' });
      a = feed.reduce(a, 'hook', 'PostToolUse', { tool_name: 'Read', tool_input: {} });
      const p1 = a.attention;
      a = feed.reduce(a, 'hook', 'PostToolUse', { tool_name: 'Bash', tool_input: {}, agent_id: 'sub2' });
      const r = { q1: q1 === 'question', subKeeps: q2 === 'question', mainCloses: q3 === null, subPerm: p1 === 'permission', subCloses: a.attention === null };
      check('claude feed: a question/permission is closed only by the thread that asked (subagent tools keep it open)', Object.values(r).every(Boolean), JSON.stringify(r));
    }

    // round-trip: POST /sl with x-vs-term → listener fires with the parsed context %
    const { port } = await feed.start({ resolveTerm: (id) => (id === 'smoke-t1' ? 'smoke-ws' : null) });
    const post = (p, term, body) => new Promise((resolve) => {
      const req = require('node:http').request({ host: '127.0.0.1', port, path: p, method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(term ? { 'x-vs-term': term } : {}) } }, (res) => {
        let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b }));
      });
      req.on('error', (e) => resolve({ status: 0, body: e.message }));
      req.end(typeof body === 'string' ? body : JSON.stringify(body));
    });
    let got = null;
    let limitsGot = null;
    feed.onData((wsId, termId, st) => { got = { wsId, termId, pct: st.context && st.context.pct }; });
    feed.onLimits((l) => { limitsGot = l; });
    const r1 = await post('/sl', 'smoke-t1', slLater);
    const r2 = await post('/hook/Stop', 'nobody', { last_assistant_message: 'x' }); // unknown term: 200 + drop
    const r3 = await post('/sl', 'smoke-t1', '{not json'); // bad JSON: 200 + ignore
    const deadline = Date.now() + 2000;
    while (!got && Date.now() < deadline) await new Promise(r => setTimeout(r, 50));
    const snap = feed.snapshot('smoke-ws');
    check('claude feed server round-trip (/sl → listener)', Boolean(port) && r1.status === 200 && r1.body === '{}' && r2.status === 200 && r3.status === 200
      && got && got.wsId === 'smoke-ws' && got.termId === 'smoke-t1' && got.pct === 5
      && limitsGot && limitsGot.sevenDay.pct === 7 && snap.terms['smoke-t1'] && !snap.terms.nobody,
    `port=${port} got=${JSON.stringify(got)} limits=${Boolean(limitsGot)}`);
    // settings injection: command hooks kept first, http hooks appended, statusLine
    // without refreshInterval; the user's statusLine is handed its stdin
    const cmdHook = { hooks: [{ type: 'command', command: 'echo done >> "$VIBESPACE_TERM_STATUS"', timeout: 10 }] };
    const st = feed.addSettings({ hooks: { Stop: [cmdHook] } }, { port: 4242, userCommand: null });
    const handed = feed.addSettings({ hooks: {} }, { port: 4242, userCommand: "node 'my sl.js'" });
    const noPort = feed.addSettings({ hooks: {} }, { port: null });
    check('claude feed settings injection (keeps command hooks, hand-off)', st.hooks.Stop[0] === cmdHook
      && st.hooks.Stop[1].hooks[0].url === 'http://127.0.0.1:4242/hook/Stop' && st.hooks.Stop[1].hooks[0].headers['x-vs-term'] === '$VIBESPACE_TERM_ID'
      && !st.hooks.SessionStart && st.statusLine.refreshInterval === undefined && /\/sl >\/dev\/null 2>&1; exit 0$/.test(st.statusLine.command)
      && handed.statusLine.command.includes(`vs_user='node '\\''my sl.js'\\'''`) && !noPort.statusLine && !noPort.hooks.Stop,
    st.statusLine.command.slice(0, 60));
    // account limits shared across processes via <dataRoot>/limits.json: written on
    // change; a newer file (another process) is adopted; > 6 h old is ignored
    const lf = path.join(U.dataRoot(), 'limits.json');
    const written = U.readJson(lf, null);
    const other = { fiveHour: { pct: 55, resetsAt: 1790693400 }, sevenDay: { pct: 20, resetsAt: 1791205200 } };
    U.writeJsonAtomic(lf, { at: Date.now() - 7 * 3600 * 1000, limits: { fiveHour: { pct: 99, resetsAt: 1 }, sevenDay: null } });
    const ignoredOld = feed.snapshot('smoke-ws').limits.sevenDay.pct === 7;
    U.writeJsonAtomic(lf, { at: Date.now() + 1000, limits: other });
    const adopted = feed.snapshot('smoke-ws').limits.fiveHour.pct === 55;
    check('claude feed limits.json share (write, adopt newer, ignore > 6 h)',
      Boolean(written && written.limits && written.limits.fiveHour.pct === 11 && typeof written.at === 'number') && ignoredOld && adopted,
      JSON.stringify({ written: Boolean(written), ignoredOld, adopted }));
    feed.forget('smoke-t1');
    feed.onData(() => {});
    feed.onLimits(() => {});
    feed.stop();
  }

  // 24. phase 5: prompt-cache countdown + compaction (reducer), instant attention
  //     arbitration (attention.cjs), exact session pin from the feed, bg filter
  {
    const feed = require('./claudefeed.cjs');
    // A — cache countdown math lives in the renderer module (pure export)
    const fu = await import(require('node:url').pathToFileURL(path.join(U.ROOT, 'renderer', 'workspace', 'ui', 'feedui.js')).href);
    const nowMs = 1790679068000;
    const warm = fu.cacheInfo({ warm: true, expiresAt: 1790679068 + 192 }, nowMs);
    const amber = fu.cacheInfo({ warm: true, expiresAt: 1790679068 + 45 }, nowMs);
    const hour = fu.cacheInfo({ warm: true, expiresAt: 1790679068 + 3592 }, nowMs);
    const cold = fu.cacheInfo({ warm: true, expiresAt: 1790679068 - 1 }, nowMs);
    const none = fu.cacheInfo(null, nowMs);
    const cacheOk = warm.text === 'cache warm · 3:12' && !warm.amber && amber.amber && amber.text === 'cache warm · 0:45'
      && hour.text === 'cache warm · 59:52' && cold.state === 'cold' && cold.text === 'cache cold' && none === null;
    let c = feed.reduce(null, 'sl', null, { context_window: { used_percentage: 88 }, prompt_cache: { warm: true, ttl: '1h', expires_at: 1790682660 } });
    c = feed.reduce(c, 'hook', 'PreCompact', { trigger: 'auto' }, 7);
    const compOn = c.compacting && c.compacting.trigger === 'auto' && c.compacting.at === 7 && c.promptCache.expiresAt === 1790682660;
    const c2 = feed.reduce(c, 'hook', 'PostCompact', {});
    const c3 = feed.reduce(c, 'sl', null, { context_window: { used_percentage: 12 } }); // context % back = done
    const c4 = feed.reduce(c, 'hook', 'PreCompact', null); // missing body: no crash, no change
    check('prompt-cache countdown + compaction state', cacheOk && compOn && c2.compacting === null && c3.compacting === null && c4 === c,
      JSON.stringify({ cacheOk, warm: warm.text, hour: hour.text, compOn }));

    // B — instant attention: feed flips to waiting, the stale PreToolUse `working`
    // line is ignored, the late Notification `waiting` doesn't toast twice, the
    // approved tool hands back `working`, a Stop is never clobbered
    const at = require('./attention.cjs');
    const t = at.newTerm();
    const steps = [];
    steps.push(at.fileStatus(t, 'working'));                                             // PreToolUse hook
    steps.push(at.feedState(t, { attention: 'permission', turnEndedAt: null }));         // PermissionRequest
    steps.push(at.fileStatus(t, 'working'));                                             // slow hook line lands late
    steps.push(at.fileStatus(t, 'waiting'));                                             // permission_prompt ~6 s later
    steps.push(at.feedState(t, { attention: null, turnEndedAt: null }));                 // PostToolUse: approved, runs
    const bOk = steps[0].apply === 'working' && steps[1].apply === 'waiting' && steps[1].notify === true
      && steps[2].apply === null && steps[3].apply === 'waiting' && steps[3].notify === false
      && steps[4].apply === 'working' && steps[4].notify === false; // the approved tool runs
    const t2 = at.newTerm();
    at.fileStatus(t2, 'working');
    const q1 = at.feedState(t2, { attention: 'question', turnEndedAt: 1 });
    const q2 = at.feedState(t2, { attention: null, turnEndedAt: 1 });                     // answered → working
    const t3 = at.newTerm();
    at.fileStatus(t3, 'working');
    at.feedState(t3, { attention: 'permission', turnEndedAt: 1 });
    const s3 = at.feedState(t3, { attention: null, turnEndedAt: 2 });                     // turn ended: leave it to Stop's `done`
    const d3 = at.fileStatus(t3, 'done');
    const t4 = at.newTerm();
    at.fileStatus(t4, 'done');
    const f4 = at.feedState(t4, { attention: null, failure: { reason: 'x' }, turnEndedAt: 3 }); // failure is not an ask
    check('instant attention override + one toast per episode', bOk && q1.apply === 'waiting' && q2.apply === 'working' && q2.notify === false
      && s3.apply === null && d3.apply === 'done' && d3.notify === true && f4.apply === null,
    JSON.stringify(steps.map(r => r.apply + (r.notify ? '!' : ''))));

    // C — exact session pin from the feed (only once the transcript exists; the
    // timing heuristic never overrides it afterwards)
    // fake repo paths (never created): a drive path on Windows, a home path on macOS
    const BS = String.fromCharCode(92);
    const fakeRoot = process.platform === 'win32' ? 'D:' + BS + 'Repositories' : path.join(require('node:os').homedir(), 'Repositories');
    const repo = path.join(fakeRoot, 'vibespace-smoke-feedsess-' + U.randId(6));
    const dir = path.join(U.claudeProjectsDir(), U.mungeClaudeDir(repo));
    fs.mkdirSync(dir, { recursive: true });
    sessions.start('smoke-fs', repo);
    sessions.trackClaudeStart('smoke-fs', 't1');
    const idA = 'aaaaaaaa-0000-4000-8000-000000000001';
    const idB = 'bbbbbbbb-0000-4000-8000-000000000002';
    const early = sessions.pinFromFeed('smoke-fs', 't1', idA);                            // no transcript yet
    fs.writeFileSync(path.join(dir, idA + '.jsonl'), '{}');
    const pinA = sessions.pinFromFeed('smoke-fs', 't1', idA) && sessions.getSession('smoke-fs', 't1') === idA;
    fs.writeFileSync(path.join(dir, idB + '.jsonl'), '{}');                               // /clear → new session
    const s = feed.reduce(feed.reduce(null, 'sl', null, { session_id: idA }), 'hook', 'UserPromptSubmit', { session_id: idB });
    const pinB = s.sessionId === idB && sessions.pinFromFeed('smoke-fs', 't1', s.sessionId) && sessions.getSession('smoke-fs', 't1') === idB;
    sessions.trackClaudeStart('smoke-fs', 't1');                                           // relaunch in the same tab
    fs.writeFileSync(path.join(dir, 'cccccccc-0000-4000-8000-000000000003.jsonl'), '{}');
    sessions._scan('smoke-fs');
    const kept = sessions.getSession('smoke-fs', 't1') === idB && sessions.pinFromFeed('smoke-fs', 't1', idB) === false;
    sessions.stop('smoke-fs');
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    check('session pinned from feed session_id (/clear re-pins, heuristic never overrides)', early === false && pinA && pinB && kept,
      JSON.stringify({ early, pinA, pinB, kept }));

    // C1 — feed-launched claudes are NEVER guessed by timing. Two launches in the
    // same moment: a transcript is born at the first message, inside the LAST
    // launch's window, so the guess used to give agent-2 agent-1's conversation
    // (a restart then resumed it twice). The feed's own id, remembered while the
    // file doesn't exist yet, pins each tab once its file appears (a claude that
    // dies with no later tick keeps its conversation).
    {
      const r1 = path.join(fakeRoot, 'vibespace-smoke-feedlaunch-' + U.randId(6));
      const d1 = path.join(U.claudeProjectsDir(), U.mungeClaudeDir(r1));
      fs.mkdirSync(d1, { recursive: true });
      const fA = 'a1a1a1a1-0000-4000-8000-000000000011';
      const fB = 'b2b2b2b2-0000-4000-8000-000000000012';
      sessions.start('smoke-fl', r1);
      sessions.trackClaudeStart('smoke-fl', 'ag1', { feedLaunch: true });
      sessions.trackClaudeStart('smoke-fl', 'ag2', { feedLaunch: true });
      const earlyB = sessions.pinFromFeed('smoke-fl', 'ag2', fB, path.join(d1, fB + '.jsonl')); // launch tick, no file yet
      fs.writeFileSync(path.join(d1, fA + '.jsonl'), '{}');                                    // agent-1's first message
      sessions._scan('smoke-fl');
      const noGuess = sessions.getSession('smoke-fl', 'ag1') === null && sessions.getSession('smoke-fl', 'ag2') === null;
      const pinA1 = sessions.pinFromFeed('smoke-fl', 'ag1', fA) && sessions.getSession('smoke-fl', 'ag1') === fA;
      fs.writeFileSync(path.join(d1, fB + '.jsonl'), '{}');                                    // agent-2 writes, then no tick
      sessions._scan('smoke-fl');
      const pendingPinned = sessions.getSession('smoke-fl', 'ag2') === fB;
      const announced = sessions.pinFromFeed('smoke-fl', 'ag2', fB) === true && sessions.pinFromFeed('smoke-fl', 'ag2', fB) === false;
      const saved = sessions.enrichState('smoke-fl', { terminals: [{ termId: 'ag1' }, { termId: 'ag2' }] }).terminals.map(t => t.claudeSessionId);
      sessions.stop('smoke-fl');
      try { fs.rmSync(d1, { recursive: true, force: true }); } catch {}
      check('feed launches: no timing guess, each tab pinned by its own feed id (pending until written)',
        earlyB === false && noGuess && pinA1 && pendingPinned && announced && saved[0] === fA && saved[1] === fB,
        JSON.stringify({ earlyB, noGuess, pinA1, pendingPinned, announced, saved }));

      // C1b — a claude WITHOUT the feed still gets the timing guess, which never
      // takes an id the feed named for another tab; a feed pin then wins over it
      const r2 = path.join(fakeRoot, 'vibespace-smoke-nofeed-' + U.randId(6));
      const d2 = path.join(U.claudeProjectsDir(), U.mungeClaudeDir(r2));
      fs.mkdirSync(d2, { recursive: true });
      const nE = 'e5e5e5e5-0000-4000-8000-000000000015';
      const nC = 'c3c3c3c3-0000-4000-8000-000000000013';
      const nF = 'f6f6f6f6-0000-4000-8000-000000000016';
      sessions.start('smoke-nf', r2);
      sessions.trackClaudeStart('smoke-nf', 'old1');                                       // no feed
      sessions.pinFromFeed('smoke-nf', 'typed', nE, path.join(d2, nE + '.jsonl'));         // hand-typed claude (feed, untracked launch)
      fs.writeFileSync(path.join(d2, nE + '.jsonl'), '{}');
      fs.writeFileSync(path.join(d2, nC + '.jsonl'), '{}');
      sessions._scan('smoke-nf');
      const guessed = sessions.getSession('smoke-nf', 'old1') === nC;
      const typedOwn = sessions.getSession('smoke-nf', 'typed') === nE;
      fs.writeFileSync(path.join(d2, nF + '.jsonl'), '{}');
      const feedWins = sessions.pinFromFeed('smoke-nf', 'old1', nF) === true;
      sessions._scan('smoke-nf');
      const stays = sessions.getSession('smoke-nf', 'old1') === nF;
      sessions.stop('smoke-nf');
      try { fs.rmSync(d2, { recursive: true, force: true }); } catch {}
      check('no-feed launch: timing guess still assigns, skips feed-named ids, feed pin wins',
        guessed && typedOwn && feedWins && stays, JSON.stringify({ guessed, typedOwn, feedWins, stays }));
    }

    // C2 — worktree tabs: the transcript lives in munged(<worktree>), outside
    // the repo's dir. The feed's transcript_path pins it; sessionExists finds
    // it with the tab's cwd; the timing heuristic never hands an offRepo term a
    // repo-dir file.
    {
      const wtCwd = path.join(repo, '.claude', 'worktrees', 'agent-1');
      const repoDir = path.join(U.claudeProjectsDir(), U.mungeClaudeDir(repo));
      const wtDir = path.join(U.claudeProjectsDir(), U.mungeClaudeDir(wtCwd));
      fs.mkdirSync(repoDir, { recursive: true });
      fs.mkdirSync(wtDir, { recursive: true });
      const idW = 'dddddddd-0000-4000-8000-000000000004';
      const tp = path.join(wtDir, idW + '.jsonl');
      sessions.start('smoke-wt', repo);
      sessions.trackClaudeStart('smoke-wt', 'tw', { offRepo: true });
      fs.writeFileSync(path.join(repoDir, 'eeeeeeee-0000-4000-8000-000000000005.jsonl'), '{}'); // a repo-root agent's file
      sessions._scan('smoke-wt');
      const notStolen = sessions.getSession('smoke-wt', 'tw') === null;
      const st = feed.reduce(null, 'hook', 'UserPromptSubmit', { session_id: idW, transcript_path: tp });
      const tooEarly = sessions.pinFromFeed('smoke-wt', 'tw', st.sessionId, st.transcriptPath); // not written yet
      fs.writeFileSync(tp, '{}');
      const wrongName = sessions.pinFromFeed('smoke-wt', 'tw', 'ffffffff-0000-4000-8000-000000000006', tp); // stale path
      const pinned = sessions.pinFromFeed('smoke-wt', 'tw', st.sessionId, st.transcriptPath) && sessions.getSession('smoke-wt', 'tw') === idW;
      const slTp = feed.reduce(null, 'sl', null, { session_id: idW, transcript_path: tp }).transcriptPath === tp;
      check('worktree tab: pin from transcript_path outside the repo dir (offRepo skips heuristic)',
        st.transcriptPath === tp && slTp && notStolen && tooEarly === false && wrongName === false && pinned,
        JSON.stringify({ slTp, notStolen, tooEarly, wrongName, pinned }));
      const withCwd = sessions.sessionExists('smoke-wt', idW, wtCwd);
      const repoOnly = sessions.sessionExists('smoke-wt', idW);
      const lowerCwd = sessions.sessionExists('smoke-wt', idW, wtCwd.toLowerCase());
      check('worktree tab: sessionExists checks the worktree cwd\'s project dir', withCwd === true && repoOnly === false && lowerCwd === true,
        JSON.stringify({ withCwd, repoOnly, lowerCwd }));
      sessions.stop('smoke-wt');
      for (const d of [repoDir, wtDir]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
    }

    // D — background agents: only kind=background under the repo, newest first
    const bg = require('./bgagents.cjs');
    const list = [
      { id: '6ce06036', kind: 'background', cwd: path.join(repo, 'sub'), startedAt: 2, name: 'fix it', status: 'busy', state: 'working' },
      { id: 'aa11bb22', kind: 'background', cwd: repo, startedAt: 3, name: 'newer', status: 'idle', state: 'done' },
      { sessionId: 'x', kind: 'interactive', cwd: repo, startedAt: 4, name: 'tab' },
      { id: 'dd33ee44', kind: 'background', cwd: repo + 'suffix', startedAt: 5 },        // sibling prefix: not ours
      { id: 'bad id!', kind: 'background', cwd: repo, startedAt: 6 },
    ];
    const got = bg.filterBg(list, repo).map(a => a.id);
    check('background agents filter (kind, cwd under repo, id check)', JSON.stringify(got) === '["aa11bb22","6ce06036"]', JSON.stringify(got));
  }

  // 22b. background sessions (Claude's daemon, `kind: "bg"` in ~/.claude/sessions)
  //      keep the tab's $VIBESPACE_TERM_ID: their feed events must be dropped
  {
    const feed = require('./claudefeed.cjs');
    const os = require('node:os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-sessreg-'));
    fs.writeFileSync(path.join(dir, '111.json'), JSON.stringify({ pid: 111, sessionId: 'sess-tab', kind: 'interactive' }));
    fs.writeFileSync(path.join(dir, '222.json'), JSON.stringify({ pid: 222, sessionId: 'sess-bg', kind: 'bg' }));
    fs.writeFileSync(path.join(dir, '222.0123abcd.key'), 'not json');
    feed._setSessionsDir(dir);
    const r = {
      tabAccepted: feed.fromBackground('t-bg', 'sess-tab') === false,
      bgDropped: feed.fromBackground('t-bg', 'sess-bg') === true,
      tabStillAccepted: feed.fromBackground('t-bg', 'sess-tab') === false,
      unknownAccepted: feed.fromBackground('t-bg', 'sess-new') === false, // a fresh /clear session not registered yet
      noSid: feed.fromBackground('t-bg', '') === false,
    };
    // restore/unpark: a saved conversation that is a RUNNING background job is
    // not resumed (claude refuses); a job whose process is gone doesn't count
    fs.writeFileSync(path.join(dir, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'sess-live-bg', kind: 'bg' }));
    fs.writeFileSync(path.join(dir, '999999.json'), JSON.stringify({ pid: 999999, sessionId: 'sess-dead-bg', kind: 'bg' }));
    feed._setSessionsDir(dir); // fresh scan
    r.liveBg = JSON.stringify(feed.backgroundSession('sess-live-bg')) === JSON.stringify({ pid: process.pid });
    r.deadBg = feed.backgroundSession('sess-dead-bg') === null;
    r.interactiveNot = feed.backgroundSession('sess-tab') === null && feed.backgroundSession('') === null;
    feed._setSessionsDir(null);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    check('feed drops background-session events reporting as a tab; restore spots a running bg job', Object.values(r).every(Boolean), JSON.stringify(r));
  }

  // 22c. text typed into / read from a tab's shell (renderer/workspace/ui/shellcmd.js):
  //      the worktree setup runs as its own script block, so a `#`, quotes or a
  //      syntax error in it never stop claude; claude's "running in the
  //      background" refusal is recognised; automatic moves get one toast per burst
  {
    const sc = await import(require('node:url').pathToFileURL(path.join(U.ROOT, 'renderer', 'workspace', 'ui', 'shellcmd.js')).href);
    const am = await import(require('node:url').pathToFileURL(path.join(U.ROOT, 'renderer', 'workspace', 'ui', 'automove.js')).href);
    const os = require('node:os');
    // the PowerShell run is Windows-only (the zsh/bash twins: 22c-posix below)
    let out = '';
    let got = [true];
    if (process.platform === 'win32') {
      const cases = [
        ['echo one # comment', false], [`echo "it's" 'say "hi"'`, false], ['echo \u2018smart\u2019', false],
        ['cmd /c exit 3', true], ["throw 'boom'", true], ['echo (', true],
      ];
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-setup-'));
      const file = path.join(dir, 'setup.ps1');
      fs.writeFileSync(file, '\ufeff' + cases.map(([s], i) => `Write-Output 'CASE-${i}'; ` + sc.setupPrefix(s) + `Write-Output 'CLAUDE-${i}'`).join('\r\n') + '\r\n', 'utf8');
      const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const run = require('node:child_process').spawnSync(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { encoding: 'utf8', timeout: 30000, windowsHide: true });
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
      out = String(run.stdout || '') + String(run.stderr || '');
      got = cases.map(([, fails], i) => {
        const part = out.split(`CASE-${i}`)[1] || '';
        const seg = part.split(`CASE-${i + 1}`)[0];
        return seg.includes(`CLAUDE-${i}`) && /worktree setup command failed/.test(seg) === fails;
      });
    }
    const refusal = sc.bgRefusal('\x1b[31mThat session is running in the\r\n background (6ce06036).\x1b[0m Run `claude attach 6ce06036` or `claude stop 6ce06036` first');
    const lines = am.autoMoveSummary(['a1', 'a2', 'a3', 'a4'].map(name => ({ name, to: 'main', toLabel: 'MAIN', why: 'cache cold' })));
    const r = {
      setup: got.every(Boolean) ? true : got.join(','),
      refusal: Boolean(refusal && refusal.job === '6ce06036') && sc.bgRefusal('tests are running in the background') === null,
      oneToast: lines.length === 1 && lines[0] === 'Moved 4 agents to MAIN (automatic order: cache cold): a1, a2, a3 +1',
      // claude's /exit confirm for a session with scheduled tasks (a move must Stay)
      exitBlocked: sc.exitBlocked('\x1b[1m Background work is running\x1b[0m\r\n   The following will stop when you exit:\r\n   scheduled task · Runs once in 1d\r\n  1. Exit and stop tasks\r\n  2. Move to background and exit\r\n❯ 3. Stay')
        && !sc.exitBlocked('Background work is running in another tab') && !sc.exitBlocked('Goodbye!'),
    };
    check('shell text: setup script block (# / quotes / errors still start claude), bg refusal, /exit confirm, one toast per burst',
      Object.values(r).every(v => v === true), JSON.stringify(r) + (got.every(Boolean) ? '' : ' out=' + out.slice(0, 400)));
  }

  // automatic moves off an account without room (2026-12-26): as soon as the
  // turn ends, warm cache or not; an unused resumed agent too; never a busy one
  {
    const am = await import(require('node:url').pathToFileURL(path.join(U.ROOT, 'renderer', 'workspace', 'ui', 'automove.js')).href);
    const T = 1e12;
    const st = (room) => ({ auto: true, ranked: room ? ['login', 'b'] : ['b', 'login'], accounts: [{ id: 'login', family: 'anthropic', room }, { id: 'b', family: 'anthropic', room: true }] });
    const warm = { promptCache: { expiresAt: T / 1000 + 1800 } };
    const base = { isClaude: true, sessionId: 's', account: 'login', launchedAt: T - 3600e3 };
    const idle = { ...base, status: 'done', doneAt: T - 60e3 };
    const go = (tab, state, feed = warm, bgCount = 0) => { const d = am.autoDecision(tab, feed, state, T, { family: 'anthropic', bgCount }); return d.to === 'b' && d.wait === null; };
    const better = { ...st(true), ranked: ['b', 'login'] }; // has room, b only resets sooner
    const r = {
      fullMovesWarm: go(idle, st(false)),
      roomWaitsForCache: !go(idle, better) && go(idle, better, { promptCache: { expiresAt: T / 1000 - 1 } }),
      busyStays: !go({ ...idle, status: 'working' }, st(false)) && !go({ ...idle, status: 'waiting' }, st(false)) && !go({ ...idle, draft: true }, st(false)) && !go(idle, st(false), warm, 1),
      unusedMoves: go(base, st(false)) && !go(base, better),
      unusedLimits: !go({ ...base, launchedAt: T - 5000 }, st(false)) && !go({ ...base, lastInputAt: T - 1000 }, st(false)) && !go({ ...base, launchedAt: 0, draft: true }, st(false)) && !go(base, st(false), { attention: {} }),
      nowhereToGo: !go(idle, { ...st(false), accounts: st(false).accounts.map(a => ({ ...a, room: false })) }),
      text: /agents leave at 90 %/.test(am.roomText({ blockedBy: '7d', weeklyPct: 91, leaveAt: 90 })) && am.roomText({ blockedBy: '7d', weeklyPct: 96, leaveAt: 95 }) === '7d full',
      replies: ['\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[12;5R', '\x1b[?0u', '\x1bP>|xterm.js(6.0.0)\x1b\\', '\x1b]11;rgb:00/00/00\x07'].every(am.isTermReply)
        && !['a', '\r', '\x1b', '\x1b[A', '\x1b[1;5C', '\x1b[Z', '\x1bP', '\x1b[200~x', '\x1b[3~'].some(am.isTermReply),
    };
    check('account auto: off a full account right after the turn (warm cache too), unused agents too, busy ones stay', Object.values(r).every(Boolean), JSON.stringify(r));
  }

  // "Get a token" (2026-12-03): claude's sign-in link out of the setup-token
  // output (OSC 8 hyperlink, as claude 2.1.334 prints it with a BROWSER that
  // can't start) and the private-window switch of the default browser
  {
    const sc = await import(require('node:url').pathToFileURL(path.join(U.ROOT, 'renderer', 'workspace', 'ui', 'shellcmd.js')).href);
    const pb = require('./privatebrowser.cjs');
    const E = '\x1b';
    const out = `Browser didn't open?Use the URLbelowtosignin(c to copy)${E}]8;id=u-1;https://claude.ai/oauth/authorize?code=true&client_id=c&state=s${E}\\https://claude.ai/oauth/auth\r\norize?code=true${E}]8;;${E}\\`;
    const r = {
      osc: sc.signInUrl(out) === 'https://claude.ai/oauth/authorize?code=true&client_id=c&state=s',
      plain: sc.signInUrl('open https://claude.ai/oauth/authorize?x=1 here') === 'https://claude.ai/oauth/authorize?x=1',
      otherHost: sc.signInUrl('https://claude.ai.evil.example/oauth/authorize?x=1') === null,
      edge: JSON.stringify(pb.parseOpenCommand('"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --single-argument %1')) === JSON.stringify({ exe: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', flag: '--inprivate' }),
      chrome: (pb.parseOpenCommand('"C:\\x\\chrome.exe" -- "%1"') || {}).flag === '--incognito',
      firefox: (pb.parseOpenCommand('"C:\\x\\firefox.exe" -osint -url "%1"') || {}).flag === '-private-window',
      unknown: pb.parseOpenCommand('"C:\\x\\notepad.exe" %1') === null,
      onlySignIn: pb.isSignInUrl('https://claude.ai/oauth/authorize?a=1') && !pb.isSignInUrl('https://example.com/oauth/authorize?a=1') && !pb.isSignInUrl('https://claude.ai/oauth/authorize?a=1" --x'),
    };
    check('Get a token: sign-in link read from claude, private-window switch per browser', Object.values(r).every(Boolean), JSON.stringify(r));
  }

  // 22c-posix. the macOS twins in shellcmd.js (zsh/bash): pure string checks on
  //      every platform; on darwin the lines also RUN under /bin/zsh and
  //      /bin/bash: the setup goes through eval in a subshell (# / quotes /
  //      errors / cd still start claude in place, with the warning only on
  //      failure), and the cloud line runs the real claude from PATH (a shim
  //      that prints argv + env), never the tab's `claude` function, with the
  //      task as ONE unchanged argument and the token variables unset for the
  //      call only
  {
    const sc = await import(require('node:url').pathToFileURL(path.join(U.ROOT, 'renderer', 'workspace', 'ui', 'shellcmd.js')).href);
    const os = require('node:os');
    const UNSET = 'command env -u CLAUDE_CODE_OAUTH_TOKEN -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN -u ANTHROPIC_BASE_URL';
    const typed = [sc.setupPrefix('npm ci\n\tcp ../x .', 'darwin'), sc.cloudSendLine('a\nb\tc\x1bd', { platform: 'darwin' }), sc.cloudLoginLine({ platform: 'darwin' })];
    let junk = false;
    try { sc.teleportLine('session_x; rm -rf ~', { platform: 'darwin' }); } catch { junk = true; }
    const r = {
      quote: sc.shQuote("it's $HOME `x` !!") === "'it'\\''s $HOME `x` !!'" && sc.shQuote('') === "''",
      string: sc.shString('a\nb\tc\x1b\r\nd') === "'a'$'\\n''b'$'\\t''c'$'\\n''d'" && sc.shString('') === "''" && sc.shString('\n') === "$'\\n'",
      setup: sc.setupPrefix('', 'darwin') === '' && sc.setupPrefix(' \n ', 'darwin') === ''
        && sc.setupPrefix('npm ci\ncp ../x .', 'darwin') === "( eval 'npm ci'$'\\n''cp ../x .' ) || printf '\\033[33m%s\\033[0m\\n' 'VibeSpace: the worktree setup command failed; starting claude anyway'; ",
      claude: sc.cloudSendLine("it's", { platform: 'darwin', configDir: '/Users/a b/cloud/max-2' }) === `${UNSET} CLAUDE_CONFIG_DIR='/Users/a b/cloud/max-2' claude '--cloud' 'it'\\''s'`
        && sc.teleportLine('session_01ABCdefGHIjkl', { platform: 'darwin' }) === `${UNSET} claude '--teleport' 'session_01ABCdefGHIjkl'`
        && sc.cloudLoginLine({ platform: 'darwin' }) === `${UNSET} claude`,
      noControl: typed.every(l => !/[\x00-\x1f\x7f]/.test(l)),
      junk,
      winUnchanged: sc.setupPrefix('x', 'win32').startsWith('$vsE = $Error.Count;') && sc.realClaudeLine([], { platform: 'win32' }).startsWith('$vsX = '),
    };
    if (process.platform === 'darwin') {
      const cp = require('node:child_process');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-posix-'));
      const bin = path.join(dir, 'bin');
      fs.mkdirSync(bin);
      const probe = path.join(dir, 'probe.js');
      fs.writeFileSync(probe, "process.stdout.write('VSARGS[' + Buffer.from(JSON.stringify({ a: process.argv.slice(2), cfg: process.env.CLAUDE_CONFIG_DIR || null, tok: process.env.CLAUDE_CODE_OAUTH_TOKEN || null, base: process.env.ANTHROPIC_BASE_URL || null })).toString('base64') + ']\\n')");
      // the real claude on PATH: electron as node runs the probe with claude's args
      fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexec "$VS_NODE" "$VS_PROBE" "$@"\n', { mode: 0o755 });
      const cfg = path.join(dir, "cloud dir", "it's");
      const tasks = [
        'fix "the" login bug # not a comment, $HOME and $(whoami) stay text',
        'line one\nline two\twith a tab\n/path/ends\\',
        "it's ‘smart’ and `ticked` and !! !$ \\\"escaped\\\"",
      ];
      const setups = [
        ['echo one # comment', false], [`echo "it's" 'say "hi"'`, false], ['echo ‘smart’ !x $(echo sub)', false],
        ['false', true], ['exit 3', true], ['echo (', true], ['cd /\necho two\nfalse\necho last', false],
      ];
      let script = 'claude() { echo WRAPPER-CALLED; }\n'; // the tab's wrapper must never run
      tasks.forEach((t, i) => {
        script += `echo TASK-${i}; ` + sc.cloudSendLine(t, { platform: 'darwin', configDir: i === 1 ? null : cfg })
          + `; echo "AFTER[$CLAUDE_CODE_OAUTH_TOKEN|$CLAUDE_CONFIG_DIR|$ANTHROPIC_BASE_URL]"\n`;
      });
      setups.forEach(([s], i) => { script += `echo SETUP-${i}; ` + sc.setupPrefix(s, 'darwin') + `echo "CLAUDE-${i} [$PWD]"\n`; });
      script += 'echo SETUP-END\n';
      const env = { ...process.env, PATH: bin + ':' + (process.env.PATH || '/usr/bin:/bin'), VS_NODE: process.execPath, VS_PROBE: probe,
        ELECTRON_RUN_AS_NODE: '1', CLAUDE_CODE_OAUTH_TOKEN: 'tok-smoke', ANTHROPIC_BASE_URL: 'http://smoke.invalid' };
      delete env.CLAUDE_CONFIG_DIR;
      for (const sh of ['/bin/zsh', '/bin/bash']) {
        const run = cp.spawnSync(sh, ['-c', script], { encoding: 'utf8', timeout: 30000, env, cwd: dir });
        const out = String(run.stdout || '') + String(run.stderr || '');
        const args = tasks.map((t, i) => {
          const seg = (out.split(`TASK-${i}\n`)[1] || '').split(`TASK-${i + 1}\n`)[0];
          const m = /VSARGS\[([A-Za-z0-9+/=]+)\]/.exec(seg);
          let x = null;
          try { x = JSON.parse(Buffer.from(m[1], 'base64').toString('utf8')); } catch {}
          const after = /AFTER\[([^\]]*)\]/.exec(seg);
          return Boolean(x && x.a.length === 2 && x.a[0] === '--cloud' && x.a[1] === t.trim()
            && x.cfg === (i === 1 ? null : cfg) && x.tok === null && x.base === null
            && after && after[1] === 'tok-smoke||http://smoke.invalid' && !seg.includes('WRAPPER-CALLED'));
        });
        const setup = setups.map(([, fails], i) => {
          const seg = (out.split(`SETUP-${i}\n`)[1] || '').split(i + 1 < setups.length ? `SETUP-${i + 1}\n` : 'SETUP-END')[0];
          return seg.includes(`CLAUDE-${i} [`) && !seg.includes(`CLAUDE-${i} [/]`) && /worktree setup command failed/.test(seg) === fails;
        });
        const key = path.basename(sh);
        r[key] = args.every(Boolean) && setup.every(Boolean) ? true : `args ${args.join(',')} setup ${setup.join(',')} out=${out.slice(0, 500)}`;
      }
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
    check('shell text (zsh/bash): POSIX quoting, setup via eval in a subshell, real claude via env (task = one arg, token vars unset)',
      Object.values(r).every(v => v === true), JSON.stringify(r));
  }

  // 22d. reasoning effort (statusLine { level }, hook string; subagents ignored)
  {
    const feed = require('./claudefeed.cjs');
    let s = feed.reduce(null, 'sl', null, { model: { id: 'claude-opus-5', display_name: 'Opus 5' }, effort: { level: 'medium' } });
    const fromSl = s.effort === 'medium';
    s = feed.reduce(s, 'hook', 'PreToolUse', { session_id: 'x', effort: 'high', agent_id: 'sub1' });
    const subIgnored = s.effort === 'medium';
    s = feed.reduce(s, 'hook', 'Stop', { session_id: 'x', effort: 'high' });
    const fromHook = s.effort === 'high';
    s = feed.reduce(s, 'sl', null, { model: { id: 'm' } });
    const kept = s.effort === 'high';
    const r = { fromSl, subIgnored, fromHook, kept, junk: feed.readEffort('<b>') === null };
    check('feed keeps the reasoning effort level (strip: "Opus 5 · high")', Object.values(r).every(Boolean), JSON.stringify(r));
  }
  // the login usage chip: an idle agent's repeated old reading must not pull the
  // shared % back down (seen 87 → 57 → 87, 2026-12-17)
  {
    const feed = require('./claudefeed.cjs');
    const now = Date.UTC(2026, 11, 17, 4, 0);
    const R = Math.floor(now / 1000) + 4 * 86400;
    const cur = { fiveHour: null, sevenDay: { pct: 87, resetsAt: R } };
    const pick = (n) => JSON.stringify(feed.mergeLimits(cur, n, now));
    const r = {
      lowerSameWindow: pick({ fiveHour: null, sevenDay: { pct: 57, resetsAt: R } }) === JSON.stringify(cur),
      olderWindow: pick({ fiveHour: null, sevenDay: { pct: 99, resetsAt: R - 7 * 86400 + 3600 } }) === JSON.stringify(cur),
      higher: JSON.parse(pick({ fiveHour: null, sevenDay: { pct: 88, resetsAt: R } })).sevenDay.pct === 88,
      newWindow: JSON.parse(pick({ fiveHour: null, sevenDay: { pct: 2, resetsAt: R + 7 * 86400 } })).sevenDay.pct === 2,
      fiveHourAdded: JSON.parse(pick({ fiveHour: { pct: 40, resetsAt: Math.floor(now / 1000) + 3600 }, sevenDay: null })).fiveHour.pct === 40,
      passedDropped: feed.mergeLimits({ fiveHour: { pct: 90, resetsAt: Math.floor(now / 1000) - 60 }, sevenDay: null }, { fiveHour: null, sevenDay: { pct: 5, resetsAt: R } }, now).fiveHour === null,
    };
    check('login usage: readings merge per window (never older, never lower in the same window)', Object.values(r).every(Boolean), JSON.stringify(r));
  }

  // 22f. API endpoint tabs' /model (z.ai GLM): the picker rows, slot names and
  //      Fable slot derived from the account env at settings-write time (the
  //      account's own keys win), the PostModelSwitch hook for endpoint tabs
  //      only, and the model guard's pure parts: who caused a change of the
  //      global `model`, and a patch that touches only that member
  {
    const acc = require('./accounts.cjs');
    const feed = require('./claudefeed.cjs');
    const mg = require('./modelguard.cjs');
    const zenv = { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'k', ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.3[1m]', ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.3-flash[1m]', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-5.3-flash[1m]' };
    const z = acc.endpointTabSettings(zenv);
    const own = acc.endpointTabSettings({ ...zenv, ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: 'Mine', ANTHROPIC_DEFAULT_FABLE_MODEL: 'glm-x' });
    const gen = acc.endpointTabSettings({ ANTHROPIC_BASE_URL: 'https://api.example.ai/anthropic', ANTHROPIC_MODEL: 'kimi-k2', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'kimi-k2-turbo' });
    const none = acc.endpointTabSettings({ ANTHROPIC_BASE_URL: 'https://x.io' });
    const opts = (s) => (s.modelPicker ? s.modelPicker.options.map(o => `${o.model}=${o.label}`).join('|') : null);
    const r = {
      zaiRows: z.modelPicker && z.modelPicker.replaceBuiltInOptions === true && opts(z) === 'glm-5.3[1m]=GLM-5.3 (full)|glm-5.3-flash[1m]=GLM-5.3 Flash (fast)',
      zaiDesc: z.modelPicker && z.modelPicker.options[0].description === 'z.ai · the previous full model · 1M context',
      zaiNames: z.env.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME === 'GLM-5.3 (full)' && z.env.ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME === 'GLM-5.3 Flash (fast)',
      fable: z.env.ANTHROPIC_DEFAULT_FABLE_MODEL === 'glm-5.3[1m]' && z.env.ANTHROPIC_DEFAULT_FABLE_MODEL_NAME === 'GLM-5.3 (full)',
      noSecretNoOverride: !('ANTHROPIC_AUTH_TOKEN' in z.env) && !('ANTHROPIC_DEFAULT_OPUS_MODEL' in z.env),
      ownWins: !('ANTHROPIC_DEFAULT_SONNET_MODEL_NAME' in own.env) && !('ANTHROPIC_DEFAULT_FABLE_MODEL' in own.env) && opts(own).includes('glm-5.3-flash[1m]=Mine'),
      generic: opts(gen) === 'kimi-k2=kimi-k2|kimi-k2-turbo=kimi-k2-turbo' && gen.modelPicker.options[1].description === 'api.example.ai · small model'
        && !('ANTHROPIC_DEFAULT_OPUS_MODEL_NAME' in gen.env) && gen.env.ANTHROPIC_DEFAULT_FABLE_MODEL === 'kimi-k2',
      noModels: none.modelPicker === null && Object.keys(none.env).length === 0,
      hookShape: (() => { const h = feed.modelSwitchHooks(4321).PostModelSwitch; return Boolean(h && h[0].hooks[0].type === 'http' && h[0].hooks[0].url === 'http://127.0.0.1:4321/hook/PostModelSwitch' && h[0].hooks[0].headers['x-vs-term'] === '$VIBESPACE_TERM_ID'); })(),
      noPortNoHook: Object.keys(feed.modelSwitchHooks(null)).length === 0,
    };
    // the real per-tab file: base hooks + extras + env, PostModelSwitch only via opts
    const baseF = path.join(U.ensureDir(U.dataRoot()), 'smoke-ep-base.json');
    U.writeJsonAtomic(baseF, { hooks: { Stop: [{ hooks: [{ type: 'http', url: 'x' }] }] }, statusLine: { type: 'command', command: 'c' } });
    const tf = ptyhost.writeEndpointSettings('smokeepmodel', 'smoke-acct', baseF, zenv, { hooks: feed.modelSwitchHooks(4321) });
    const tj = JSON.parse(fs.readFileSync(tf, 'utf8'));
    const plain = JSON.parse(fs.readFileSync(ptyhost.writeEndpointSettings('smokeepmodel2', 'smoke-acct', baseF, zenv), 'utf8'));
    r.tabFile = Boolean(tj.modelPicker && tj.env.ANTHROPIC_DEFAULT_FABLE_MODEL === 'glm-5.3[1m]' && tj.env.ANTHROPIC_AUTH_TOKEN === 'k'
      && tj.hooks.Stop && tj.hooks.PostModelSwitch && tj.statusLine && !plain.hooks.PostModelSwitch);
    ptyhost.clearEndpointSettings('smokeepmodel', 'smoke-acct');
    ptyhost.clearEndpointSettings('smokeepmodel2', 'smoke-acct');
    check('endpoint tab /model: GLM-only picker rows, slot names, Fable → opus model, own keys win, PostModelSwitch hook', Object.values(r).every(Boolean), JSON.stringify(r));

    const M = { opus: 'glm-5.3[1m]', sonnet: 'glm-5.3-flash[1m]', haiku: 'glm-5.3-flash[1m]' };
    const t0 = 1e9;
    const ep = (kind, extra = {}) => ({ termId: 'z1', at: t0 + 300, endpoint: true, models: M, kind, ...extra });
    const cl = (kind) => ({ termId: 'c1', at: t0 + 200, endpoint: false, models: null, kind });
    const d = (prev, next, signals) => mg.decide({ prev, next, at: t0, signals });
    const g = {
      switchExact: d('opus[1m]', 'glm-5.3-flash[1m]', [ep('switch', { to: 'glm-5.3-flash[1m]', requested: 'glm-5.3-flash[1m]' })]).restore === true,
      switchAlias: d('opus[1m]', 'sonnet', [ep('switch', { to: 'glm-5.3-flash[1m]', requested: null })]).restore === true,
      switchOther: d('opus[1m]', 'sonnet', [ep('switch', { to: 'glm-5.3[1m]', requested: 'opus' })]).restore === false,
      defaultWithSwitch: d('opus[1m]', undefined, [ep('switch', { to: 'glm-5.3[1m]' })]).restore === true,
      idWithActivity: d('opus[1m]', 'glm-5.3[1m]', [ep('activity')]).restore === true,
      idNoSignal: d('opus[1m]', 'glm-5.3[1m]', []).restore === false,
      aliasActivityOnly: d('opus[1m]', 'opus', [ep('activity')]).restore === false, // a Claude tab could have saved it
      claudeSwitched: d('opus[1m]', 'glm-5.3[1m]', [ep('activity'), cl('switch')]).restore === false,
      tooOld: d('opus[1m]', 'glm-5.3-flash[1m]', [{ ...ep('switch', { to: 'glm-5.3-flash[1m]' }), at: t0 - mg.WINDOW_MS - 1 }]).restore === false,
      unchanged: d('opus[1m]', 'opus[1m]', [ep('switch', { to: 'x' })]).restore === false,
      claudeIdNeverEndpoint: d('opus[1m]', 'claude-opus-5-5', [ep('activity')]).restore === false && mg.isClaudeName('fable[1m]') && !mg.isClaudeName('glm-5.3'),
      resolve: mg.resolveFor('fable', M) === 'glm-5.3' && mg.resolveFor('haiku[1m]', M) === 'glm-5.3-flash' && mg.resolveFor(undefined, M) === null,
      // z.ai-only machine (no /login, no token account): a GLM pick is meant to be the default
      // "Default" / an alias picked while already on that model: no switch, only the endpoint tab's /model line
      defaultNoSwitchRan: mg.decide({ prev: 'opus[1m]', next: undefined, at: t0, signals: [ep('activity')], commands: [{ termId: 'z1', endpoint: true, at: t0 - 400 }] }).restore === true
        && mg.decide({ prev: 'opus[1m]', next: 'opus', at: t0, commands: [{ termId: 'z1', endpoint: true, at: t0 + 1500 }] }).restore === true,
      defaultNoSwitchNotLooked: d('opus[1m]', undefined, [ep('activity')]).restore === false,
      claudeAlsoRan: mg.decide({ prev: 'opus[1m]', next: undefined, at: t0, commands: [{ termId: 'z1', endpoint: true, at: t0 }, { termId: 'c1', endpoint: false, at: t0 + 100 }] }).restore === false,
      commandTooOld: mg.decide({ prev: 'opus[1m]', next: undefined, at: t0, commands: [{ termId: 'z1', endpoint: true, at: t0 - mg.COMMAND_SLACK_MS - 1 }] }).restore === false,
      commandLines: (() => {
        const ts = new Date(t0).toISOString();
        const tail = 'cut line}\n' + [
          { type: 'user', isSidechain: false, timestamp: ts, message: { role: 'user', content: '<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args></command-args>' } },
          { type: 'user', isSidechain: false, timestamp: ts, message: { role: 'user', content: '<local-command-stdout>Set model to `Opus 5.5` and saved as your default for new sessions</local-command-stdout>' } },
          { type: 'user', isSidechain: true, timestamp: ts, message: { role: 'user', content: '<command-name>/model</command-name>' } },
          { type: 'user', isSidechain: false, timestamp: ts, message: { role: 'user', content: 'please run <command-name>/model</command-name> later' } },
        ].map(x => JSON.stringify(x)).join('\n');
        const got = mg.modelCommandTimes(tail);
        return got.length === 1 && got[0] === t0;
      })(),
      noClaudeAccount: mg.decide({ prev: 'opus[1m]', next: 'glm-5.3-flash[1m]', at: t0, claudeAccount: false, signals: [ep('switch', { to: 'glm-5.3-flash[1m]' })] }).restore === false
        && mg.decide({ prev: 'opus[1m]', next: 'glm-5.3[1m]', at: t0, claudeAccount: false, signals: [ep('activity')] }).restore === false
        && mg.decide({ prev: 'opus[1m]', next: undefined, at: t0, claudeAccount: false, commands: [{ termId: 'z1', endpoint: true, at: t0 }] }).restore === false
        && typeof acc.hasClaudeAccount() === 'boolean',
    };
    check('model guard: undoes a global model saved by an endpoint tab (its switch / its GLM id / only it ran /model), never a Claude tab\'s', Object.values(g).every(Boolean), JSON.stringify(g));

    const src = '{\n  "env": { "model": "keep" },\n  "model": "glm-5.3[1m]",\n  "theme": "dark"\n}\n';
    const crlf = '{\r\n\t"a": 1,\r\n\t"model": "sonnet"\r\n}\r\n';
    const p = {
      replace: mg.patchModel(src, 'opus[1m]') === src.replace('"glm-5.3[1m]"', '"opus[1m]"'),
      removeMiddle: mg.patchModel(src, undefined) === '{\n  "env": { "model": "keep" },\n  "theme": "dark"\n}\n',
      removeLast: mg.patchModel(crlf, undefined) === '{\r\n\t"a": 1\r\n}\r\n',
      removeOnly: JSON.stringify(JSON.parse(mg.patchModel('{"model":"x"}', undefined))) === '{}',
      insert: mg.patchModel('{\n    "theme": "dark"\n}', 'opus[1m]') === '{\n    "model": "opus[1m]",\n    "theme": "dark"\n}',
      insertEmpty: JSON.parse(mg.patchModel('{}', 'opus')).model === 'opus',
      nestedUntouched: JSON.parse(mg.patchModel(src, 'opus')).env.model === 'keep',
      bom: JSON.parse(mg.patchModel('﻿{"model":"a","b":[1,{"model":2}]}', 'c').slice(1)).b[1].model === 2,
      quotes: JSON.parse(mg.patchModel('{"x":"a\\"model\\":1","model":"y"}', 'z')).x === 'a"model":1',
    };
    check('model guard: rewrites only the top-level "model" member (formatting, line ends, other keys kept)', Object.values(p).every(Boolean), JSON.stringify(p));
  }

  // 22i. A resumed Claude conversation follows the default model (2026-12-21):
  //      claude --resume keeps the conversation's old model otherwise
  {
    const tm = await import(require('node:url').pathToFileURL(path.join(U.ROOT, 'renderer', 'workspace', 'ui', 'shellcmd.js')).href).catch((e) => ({ err: e.message }));
    const f = tm.resumeModelFor;
    const c = typeof f !== 'function' ? { loaded: tm.err || 'no export' } : {
      dflt: f(null, 'anthropic', 'opus[1m]') === 'opus[1m]',
      aliasGets1m: f('opus', 'anthropic', 'opus[1m]') === 'opus[1m]' && f('sonnet', 'anthropic', 'opus') === 'sonnet',
      pinnedKeeps: f('claude-opus-5-5', 'anthropic', 'opus[1m]') === null,
      endpointKeeps: f(null, 'endpoint:api.z.ai', 'opus[1m]') === null,
      noDefault: f(null, 'anthropic', null) === null && f(null, 'anthropic', 'bad model;x') === null,
    };
    check('resume follows the default model (alias + [1m], pinned ids and endpoints keep theirs)', Object.values(c).every(v => v === true), JSON.stringify(c));
  }

  // 22h. Restart all (2026-12-21, main/restartall.cjs): a window restarts only
  //      for a request newer than its start and younger than 2 min that lists
  //      it, after index × 4 s; open workspaces come from fresh board files
  {
    const ra = require('./restartall.cjs');
    const T = 1e12;
    const r = { at: T, order: ['a', 'b', 'c'] };
    const fresh = Date.now();
    const bdir = path.join(U.dataRoot(), 'board');
    fs.mkdirSync(bdir, { recursive: true });
    U.writeJsonAtomic(path.join(bdir, 'zz-smoke-open.json'), { wsId: 'zz-smoke-open', name: 'Smoke open', updatedAt: fresh, agents: [{ name: 'a1', status: 'working' }, { name: 'a2', status: 'done' }] });
    U.writeJsonAtomic(path.join(bdir, 'zz-smoke-stale.json'), { wsId: 'zz-smoke-stale', name: 'Smoke stale', updatedAt: fresh - 10 * 60e3, agents: [] });
    const open = ra.openWorkspaces();
    const mine = open.find(w => w.wsId === 'zz-smoke-open');
    const c = {
      first: ra.delayFor(r, 'a', T, T - 1) === 0,
      third: ra.delayFor(r, 'c', T + 1000, T - 1) === 2 * ra.STAGGER_MS - 1000,
      notListed: ra.delayFor(r, 'x', T, T - 1) === null,
      olderThanMe: ra.delayFor(r, 'a', T, T + 5) === null,
      expired: ra.delayFor(r, 'a', T + ra.REQUEST_TTL_MS + 1, T - 1) === null,
      openBusy: Boolean(mine) && mine.busy.length === 1 && mine.busy[0].name === 'a1',
      staleSkipped: !open.some(w => w.wsId === 'zz-smoke-stale'),
    };
    for (const f of ['zz-smoke-open.json', 'zz-smoke-stale.json']) { try { fs.rmSync(path.join(bdir, f), { force: true }); fs.rmSync(path.join(bdir, f + '.bak'), { force: true }); } catch {} }
    check('Restart all: stagger per window, only fresh requests that list it, open = fresh board files', Object.values(c).every(Boolean), JSON.stringify(c));
  }

  // 22g. API agent (2026-12-19, main/apiagent.cjs): the typed PowerShell line
  //      runs our own exe as node with the script and its args intact (a quote
  //      in the path too), ELECTRON_RUN_AS_NODE only for the call; bad session
  //      ids / model names are refused; macOS: not offered
  {
    const aa = require('./apiagent.cjs');
    // cost per turn: a resume restores the transcript's last cost-state total
    // (earlier turns, subscription ones too), so the CLI subtracts it
    {
      const cli = require('./apiagent-cli.cjs');
      const tail = 'cut}\n' + [
        { type: 'cost-state', sessionId: 's', totalCostUSD: 100.5 },
        { type: 'assistant', isSidechain: false, message: { usage: { input_tokens: 10, cache_read_input_tokens: 600000, cache_creation_input_tokens: 5000 } } },
        { type: 'cost-state', sessionId: 's', totalCostUSD: 275.15 },
        { type: 'assistant', isSidechain: true, message: { usage: { input_tokens: 1, cache_read_input_tokens: 9, cache_creation_input_tokens: 0 } } },
      ].map(x => JSON.stringify(x)).join('\n');
      const c = {
        base: cli.lastCostState(tail) === 275.15 && cli.lastCostState('') === 0,
        context: cli.lastContext(tail) === 605010,
        path: cli.transcriptFile('D:\\Repositories\\Foo', 'abc').endsWith(path.join('.claude', 'projects', 'D--Repositories-Foo', 'abc.jsonl')),
        notRunOnRequire: typeof cli.lastCostState === 'function',
      };
      check('API agent: per-turn cost subtracts the restored session total; context = fresh + cached + newly cached', Object.values(c).every(Boolean), JSON.stringify(c));
    }
    if (process.platform === 'win32') {
      const os = require('node:os');
      const { execFileSync } = require('node:child_process');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-api'agent-"));
      const script = path.join(dir, 'fake-cli.cjs');
      fs.writeFileSync(script, "process.stdout.write(JSON.stringify({ args: process.argv.slice(2), run: process.env.ELECTRON_RUN_AS_NODE || null }))");
      const sid = '0b5c2a3e-1111-4222-8333-944445555666';
      const line = aa.command({ resume: sid, model: 'sonnet' }, process.execPath, script);
      let got = null;
      let after = 'x';
      try {
        const out = execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
          ['-NoProfile', '-NonInteractive', '-Command', line + "; '|AFTER=' + [string]$env:ELECTRON_RUN_AS_NODE"], { encoding: 'utf8', timeout: 30000, windowsHide: true });
        const m = /^(\{.*\})\s*\|AFTER=(.*)$/s.exec(out.trim());
        if (m) { got = JSON.parse(m[1]); after = m[2].trim(); }
      } catch {}
      const throws = (o) => { try { aa.command(o, process.execPath, script); return false; } catch { return true; } };
      const r = {
        args: Boolean(got) && JSON.stringify(got.args) === JSON.stringify(['--resume', sid, '--model', 'sonnet']),
        runAsNode: Boolean(got) && got.run === '1',
        clearedAfter: after === '',
        badSession: throws({ resume: 'x; calc' }) && throws({ resume: '0b5c2a3e-1111-4222-8333-94444555566' }),
        badModel: throws({ model: "opus'; calc" }) && !throws({ model: 'opus[1m]' }),
        noArgs: !aa.command({}, 'C:\\a b\\x.exe', 'C:\\s.cjs').includes('--'),
        state: aa.state().supported === true,
      };
      fs.rmSync(dir, { recursive: true, force: true });
      check('API agent: typed line runs our exe as node with intact args, ELECTRON_RUN_AS_NODE only for the call, bad ids refused', Object.values(r).every(Boolean), JSON.stringify(r));
    } else {
      let threw = false;
      try { aa.command({}); } catch { threw = true; }
      check('API agent: not offered on macOS', aa.state().supported === false && threw);
    }
  }

  // 22e. Send to cloud (0.6.58): the typed line runs the REAL claude through
  //      Process.Start with a command line built by crtQuote, so a task with
  //      quotes / # / $ / line breaks arrives as ONE unchanged argument (checked
  //      with electron-as-node standing in for claude.exe), CLAUDE_CONFIG_DIR is
  //      set and the token/endpoint variables are absent for the call only;
  //      the session id/URL is found in ANSI-laden output; main's state merge
  //      and tablog keep the `cloud` list; cloud readiness = credentials file
  {
    const sc = await import(require('node:url').pathToFileURL(path.join(U.ROOT, 'renderer', 'workspace', 'ui', 'shellcmd.js')).href);
    const cm = await import(require('node:url').pathToFileURL(path.join(U.ROOT, 'renderer', 'workspace', 'ui', 'cloud.js')).href);
    const cloudMain = require('./cloud.cjs');
    const os = require('node:os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-cloud-'));
    const cfg = path.join(dir, 'cloud', 'max-2');
    const tasks = [
      `fix "the" login bug # not a comment, $env:USERNAME stays text`,
      `line one\nline two\twith a tab\nC:\\path\\ends\\`,
      `it's ‘smart’ and \`ticked\` and \\"escaped\\"`,
    ];
    // the PowerShell run is Windows-only (the zsh/bash twin: 22c-posix)
    let out = '';
    let got = [true];
    if (process.platform === 'win32') {
      // the stand-in for claude.exe: electron as node prints its argv + the env it got
      const probe = "process.stdout.write('VSARGS[' + Buffer.from(JSON.stringify({ a: process.argv.slice(1), cfg: process.env.CLAUDE_CONFIG_DIR || null, tok: process.env.CLAUDE_CODE_OAUTH_TOKEN || null, base: process.env.ANTHROPIC_BASE_URL || null })).toString('base64') + ']')";
      const lines = tasks.map((t, i) => `Write-Output 'CASE-${i}'; `
        + sc.realClaudeLine(['-e', probe, '--', '--cloud', sc.cloudTask(t)], { exe: process.execPath, configDir: i === 1 ? null : cfg })
        + `; Write-Output ('AFTER[' + $env:CLAUDE_CODE_OAUTH_TOKEN + '|' + $env:CLAUDE_CONFIG_DIR + '|' + $env:ANTHROPIC_BASE_URL + ']')`);
      const file = path.join(dir, 'cloud.ps1');
      fs.writeFileSync(file, '\ufeff' + lines.join('\r\n') + '\r\n', 'utf8');
      const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLAUDE_CODE_OAUTH_TOKEN: 'tok-smoke', ANTHROPIC_BASE_URL: 'http://smoke.invalid' };
      delete env.CLAUDE_CONFIG_DIR;
      const run = require('node:child_process').spawnSync(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { encoding: 'utf8', timeout: 60000, windowsHide: true, env });
      out = String(run.stdout || '') + String(run.stderr || '');
      got = tasks.map((t, i) => {
        const seg = (out.split(`CASE-${i}`)[1] || '').split(`CASE-${i + 1}`)[0];
        const m = /VSARGS\[([A-Za-z0-9+/=]+)\]/.exec(seg);
        let r = null;
        try { r = JSON.parse(Buffer.from(m[1], 'base64').toString('utf8')); } catch {}
        const after = /AFTER\[([^\]]*)\]/.exec(seg);
        return Boolean(r && r.a.length === 2 && r.a[0] === '--cloud' && r.a[1] === t.trim()
          && r.cfg === (i === 1 ? null : cfg) && r.tok === null && r.base === null
          && after && after[1] === 'tok-smoke||http://smoke.invalid');
      });
    }
    const ansi = "PS D:\\Repos\\x> \x1b[?25l\x1b[32m✓\x1b[0m Created cloud session\r\n  \x1b]8;;https://claude.ai/code/session_01ABCdefGHIjklMNOpqrSTuv\x07\x1b[4mhttps://claude.ai/code/session_01ABCdefGHIjklMNOpqrSTuv\x1b[24m\x1b]8;;\x07.\r\n";
    const hit = sc.cloudSession(ansi);
    const echoed = 'see https://claude.ai/code/session_AAAAbbbbCCCC1111';
    const parse = Boolean(hit && hit.id === 'session_01ABCdefGHIjklMNOpqrSTuv' && hit.url === 'https://claude.ai/code/session_01ABCdefGHIjklMNOpqrSTuv')
      && sc.cloudSession(`--cloud '${echoed}'\r\n\x1b[2mclaude --teleport \x1b[0msession_ZZZZyyyyXXXX9999\r\n`, { exclude: echoed })?.id === 'session_ZZZZyyyyXXXX9999'
      && sc.cloudSession('Opening https://claude.ai/code in your browser') === null;
    let junk = false;
    try { sc.teleportLine('session_x; Remove-Item'); } catch { junk = true; }
    const noEnc = !/EncodedCommand/i.test(sc.cloudSendLine('x')) && !/[\r\n]/.test(sc.cloudSendLine('a\nb'));

    const entry = cm.makeEntry({ id: 'session_01ABCdefGHIjklMNOpqrSTuv', url: hit && hit.url, task: 'fix it', account: 'max-2', branch: 'main', now: 7 });
    const merged = sessions.enrichState('smk-cloud', { terminals: [], parked: [], cloud: [entry] });
    const kept = sessions.enrichState('smk-cloud', { terminals: [], parked: [] }, null, [entry]); // a snapshot without the key
    const fresh = sessions.enrichState('smk-cloud', { terminals: [] });
    const tl = require('./tablog.cjs');
    const l0 = tl.diff('smkc', [], 0, [], [entry]);
    const l1 = tl.diff('smkc', [], 1, [], []);
    tl.forget('smkc');
    const merge = JSON.stringify(merged.cloud) === JSON.stringify([entry]) && JSON.stringify(kept.cloud) === JSON.stringify([entry])
      && Array.isArray(fresh.cloud) && fresh.cloud.length === 0
      && cm.normalizeCloud([entry, { id: 'nope' }, { ...entry, startedAt: 1 }]).length === 1
      && l0[0] === 'open: 0 tabs, 1 cloud' && l0[1].includes('cloud session_01ABCdefGHIjklMNOpqrSTuv "fix it" account=max-2')
      && l1.some(l => l.startsWith('cloud - session_01ABCdefGHIjklMNOpqrSTuv'));

    cloudMain._setRoot(path.join(dir, 'cloud'));
    const before = cloudMain.readiness('max-2').ready;
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(path.join(cfg, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'max2@example.com' } }));
    const viaJson = cloudMain.readiness('max-2');
    fs.writeFileSync(path.join(cfg, '.credentials.json'), '{}');
    const ready = before === false && viaJson.ready && viaJson.email === 'max2@example.com' && cloudMain.readiness('max-2').ready
      && cloudMain.dirFor('login') === null && cloudMain.dirFor('max-2') === cfg && !cloudMain.readinessFrom({ claudeJson: { primaryApiKey: 'x' } }).ready
      && cloudMain.isWebUrl('https://claude.ai/code/x') && !cloudMain.isWebUrl('file:///C:/x') && !cloudMain.isWebUrl('javascript:alert(1)');
    cloudMain._setRoot(null);
    const gh = require('./githistory.cjs');
    const dirty = gh._parseDirty('M  a.txt\0R  new.txt\0old.txt\0 D gone.txt\0') === 3 && gh._parseDirty('') === 0;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    const r = { quoting: got.every(Boolean) ? true : got.join(','), parse, junk, noEnc, merge, ready, dirty };
    check('send to cloud: real claude via Process.Start (task = one arg, env cleared + restored), id/URL parse, state merge + tablog keep `cloud`, readiness',
      Object.values(r).every(v => v === true), JSON.stringify(r) + (got.every(Boolean) ? '' : ' out=' + out.slice(0, 600)));
  }

  // 22e. compaction note: before (last context) / after (first reading after it)
  {
    const feed = require('./claudefeed.cjs');
    const sl = (used, pct) => ({ context_window: { used_percentage: pct, context_window_size: 1000000, current_usage: { input_tokens: used } } });
    let s = feed.reduce(null, 'sl', null, sl(950791, 95));
    s = feed.reduce(s, 'hook', 'PreCompact', { trigger: 'auto' }, 1000);
    s = feed.reduce(s, 'hook', 'PostCompact', { trigger: 'auto' });
    s = feed.reduce(s, 'sl', null, sl(133517, 13));
    let t = feed.reduce(null, 'sl', null, sl(900000, 90));
    t = feed.reduce(t, 'hook', 'PreCompact', { trigger: 'manual' }, 5);
    t = feed.reduce(t, 'sl', null, sl(120000, 12)); // no PostCompact
    const r = {
      auto: JSON.stringify(s.lastCompact) === JSON.stringify({ trigger: 'auto', at: 1000, before: 950791, after: 133517 }),
      noPost: t.lastCompact && t.lastCompact.after === 120000 && t.lastCompact.before === 900000 && t.compacting === null,
    };
    check('feed remembers a compaction (auto-compacted · 951k → 134k note)', Object.values(r).every(Boolean), JSON.stringify(r));
  }

  // 22f. renderer modules link: every `import { a, b } from './x.js'` names
  //      something x.js really exports. `node --check` can't see this, and a
  //      missing export blanks the whole workspace window (0.6.59: a misplaced
  //      `export` dropped feedui.compactSoon and windows opened with no terminals)
  {
    const roots = [path.join(__dirname, '..', 'renderer', 'workspace'), path.join(__dirname, '..', 'renderer', 'workspace', 'ui'), path.join(__dirname, '..', 'renderer', 'launcher')];
    const exportsOf = (file) => {
      const src = fs.readFileSync(file, 'utf8');
      const names = new Set();
      for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
      for (const m of src.matchAll(/^export\s*\{([^}]*)\}/gm)) for (const n of m[1].split(',')) { const k = n.trim().split(/\s+as\s+/).pop().trim(); if (k) names.add(k); }
      return names;
    };
    const missing = [];
    let checked = 0;
    for (const dir of roots) {
      for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.js'))) {
        const file = path.join(dir, f);
        const src = fs.readFileSync(file, 'utf8');
        for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'(\.[^']+\.js)'/g)) {
          const target = path.join(dir, m[2]);
          if (!fs.existsSync(target)) { missing.push(`${f}: ${m[2]} (file missing)`); continue; }
          const ex = exportsOf(target);
          for (const n of m[1].split(',')) {
            const name = n.trim().split(/\s+as\s+/)[0].trim();
            if (!name) continue;
            checked++;
            if (!ex.has(name)) missing.push(`${f}: ${name} from ${m[2]}`);
          }
        }
      }
    }
    check('renderer modules: every named import is exported', missing.length === 0 && checked > 20, missing.length ? missing.join('; ') : `${checked} imports ok`);
  }

  // 23. agent board summary (main/board.cjs): shape, write, other-workspace read
  //     with freshness filter, delete on close
  {
    const board = require('./board.cjs');
    const feed = require('./claudefeed.cjs');
    let fs1 = feed.reduce(null, 'hook', 'UserPromptSubmit', {}, 1);
    fs1 = feed.reduce(fs1, 'hook', 'PostToolUse', { tool_name: 'TaskCreate', tool_input: { subject: 'a' }, tool_response: { task: { id: '1' } } });
    fs1 = feed.reduce(fs1, 'hook', 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
    fs1 = feed.reduce(fs1, 'hook', 'PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
    const terminals = [{ termId: 'a1', name: 'agent-1', isClaude: true }, { termId: 's1', name: 'term-1', isClaude: false }];
    const make = () => board.buildSummary({ wsId: 'smoke-board', name: 'Smoke', terminals,
      statusOf: (id) => (id === 'a1' ? 'waiting' : undefined), feedOf: (id) => (id === 'a1' ? fs1 : null), reasonOf: feed.attentionText, now: 5 });
    const sum = make();
    const a = sum.agents[0];
    const shapeOk = sum.name === 'Smoke' && sum.updatedAt === 5 && sum.agents.length === 1 && a.name === 'agent-1' && a.status === 'waiting'
      && a.reason === 'needs permission: Bash — npm test' && a.nowDoing === 'Bash npm test' && a.tasks.done === 0 && a.tasks.total === 1 && a.failed === false;
    board.start('smoke-board', () => ({ ...make(), updatedAt: Date.now() }));
    await new Promise(r => setTimeout(r, 300));
    const file = board._file('smoke-board');
    const written = U.readJson(file, null);
    // another (fresh) workspace + a stale one; readOthers from a third id sees only the fresh
    U.writeJsonAtomic(board._file('smoke-stale'), { ...sum, wsId: 'smoke-stale', name: 'Stale', updatedAt: Date.now() - 3 * 60 * 1000 });
    const seen = board.readOthers('someone-else').map(w => w.wsId);
    const selfHidden = !board.readOthers('smoke-board').some(w => w.wsId === 'smoke-board');
    board.stop('smoke-board');
    const deleted = !fs.existsSync(file);
    try { fs.rmSync(board._file('smoke-stale'), { force: true }); } catch {}
    check('agent board summary (shape, write, fresh-only read, delete on close)',
      shapeOk && written && written.agents.length === 1 && seen.includes('smoke-board') && !seen.includes('smoke-stale') && selfHidden && deleted,
      JSON.stringify({ shapeOk, written: Boolean(written), seen, selfHidden, deleted }));
  }

  // 23b. inbox (main/inbox.cjs): the pure reducer (replies, origins, questions,
  //      permissions, read-on-your-prompt, cap/prune), the machine-wide read
  //      marks merged across writers, and the store → list round trip
  {
    const inbox = require('./inbox.cjs');
    const ev = (event, body, now, extra = {}) => ({ wsId: 'w1', wsName: 'WS', termId: 't1', tabName: 'agent-1', event, body, now, ...extra });
    const find = (st, id) => st.entries.find(e => e.id === id);
    let r = inbox.reduce(inbox.newState(), ev('UserPromptSubmit', { prompt: 'Fix the bug please' }, 1));
    r = inbox.reduce(r.state, ev('Stop', { last_assistant_message: 'Done. **Fixed**', session_id: 'S1' }, 2, { id: 'e1' }));
    const e1 = find(r.state, 'e1');
    const sub = inbox.reduce(r.state, ev('Stop', { last_assistant_message: 'mine', agent_id: 'a1' }, 3));
    r = inbox.reduce(r.state, ev('UserPromptSubmit', { prompt: '<task-notification>\n<task-id>x</task-id>' }, 4));
    const bgRead = r.read.length;
    r = inbox.reduce(r.state, ev('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] } }, 5, { id: 'q1' }));
    const qOpen = find(r.state, 'q1');
    r = inbox.reduce(r.state, ev('PostToolUse', { tool_name: 'AskUserQuestion' }, 6));
    const qClosed = find(r.state, 'q1');
    const qRead = r.read.includes('q1'); // answered = no longer unread
    r = inbox.reduce(r.state, ev('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm   test' } }, 7, { id: 'p1' }));
    const perm = find(r.state, 'p1');
    r = inbox.reduce(r.state, ev('StopFailure', { error: 'rate_limit', last_assistant_message: "You've hit your weekly limit" }, 8, { id: 'f1' }));
    const fail = find(r.state, 'f1');
    r = inbox.reduce(r.state, ev('UserPromptSubmit', { prompt: '<cross-session-message from="uds:x" from-name="vibespace-e2">hi' }, 9));
    r = inbox.reduce(r.state, ev('Stop', { last_assistant_message: 'ok' }, 10, { id: 'e2' }));
    r = inbox.reduce(r.state, ev('Stop', { last_assistant_message: 'other tab' }, 11, { termId: 't2', id: 'o1' }));
    r = inbox.reduce(r.state, ev('PermissionRequest', { tool_name: 'Edit', tool_input: { file_path: 'a.js' } }, 12, { id: 'p2' }));
    const you = inbox.reduce(r.state, ev('UserPromptSubmit', { prompt: 'next' }, 13));
    const DAY = 24 * 3600 * 1000;
    const many = [{ id: 'old', termId: 't', at: 0 }];
    for (let i = 0; i < 305; i++) many.push({ id: 'n' + i, termId: 't', at: 40 * DAY - 1000 + i });
    const capped = inbox.capEntries(many, 40 * DAY);
    const rules = {
      reply: Boolean(e1) && e1.kind === 'reply' && e1.text === 'Done. **Fixed**' && e1.prompt === 'Fix the bug please' && e1.origin === 'you' && e1.sessionId === 'S1' && e1.tabName === 'agent-1',
      subagentIgnored: !sub.changed && sub.state.entries.length === 1,
      question: Boolean(qOpen) && qOpen.open === true && qOpen.text === 'Which?\n- A\n- B' && qOpen.origin === 'background' && bgRead === 0 && qClosed.open === false && qRead,
      permission: Boolean(perm) && perm.kind === 'permission' && perm.text === 'Bash: npm test',
      failure: Boolean(fail) && fail.kind === 'failed' && /rate limit/.test(fail.text) && /weekly limit/.test(fail.text) && find(r.state, 'p1').open === false,
      peer: find(r.state, 'e2').origin === 'peer' && find(r.state, 'e2').from === 'vibespace-e2',
      youMarksRead: you.read.includes('e1') && you.read.includes('p2') && !you.read.includes('o1') && find(you.state, 'p2').open === false,
      capPrune: capped.length === inbox.MAX_ENTRIES && !capped.some(e => e.id === 'old') && capped[capped.length - 1].id === 'n304',
    };
    check('inbox reducer (reply + prompt/origin, subagents skipped, question/permission open → closed, your prompt reads, cap/prune)', Object.values(rules).every(Boolean), JSON.stringify(rules));

    // two processes writing the read marks: each write re-reads and merges
    const rfile = inbox._readFile();
    inbox.commitRead(['smoke-x1']);
    const other = U.readJson(rfile, { read: {} });
    U.writeJsonAtomic(rfile, { read: { ...other.read, 'smoke-y1': Date.now(), 'smoke-stale': Date.now() - 31 * DAY } }); // another process
    inbox.commitRead(['smoke-x2'], ['smoke-x1']);
    const merged = U.readJson(rfile, { read: {} }).read;
    const pure = inbox.mergeRead({ a: 1, gone: 1 }, ['b'], ['a'], 31 * DAY);
    check('inbox read marks merge across writers (+ 30-day prune)',
      Boolean(merged['smoke-y1'] && merged['smoke-x2']) && !merged['smoke-x1'] && !merged['smoke-stale'] && pure.b === 31 * DAY && !('a' in pure) && !('gone' in pure),
      JSON.stringify(Object.keys(merged)));

    // store → list of ONE workspace (another workspace's file never shows)
    inbox.noteHook('smoke-inbox', 'tA', 'UserPromptSubmit', { prompt: 'hello' }, { wsName: 'Smoke', tabName: 'agent-1' });
    inbox.noteHook('smoke-inbox', 'tA', 'Stop', { last_assistant_message: 'y'.repeat(500) }, { wsName: 'Smoke', tabName: 'agent-1' });
    U.ensureDir(path.dirname(inbox._file('smoke-inbox-b')));
    U.writeJsonAtomic(inbox._file('smoke-inbox-b'), { wsId: 'smoke-inbox-b', wsName: 'B', entries: [{ id: 'smoke-b1', wsId: 'smoke-inbox-b', termId: 'tb', at: Date.now() - 5, kind: 'reply', text: 'from B', open: false }] });
    const l1 = inbox.list('smoke-inbox');
    const mine = l1.entries.find(e => e.wsId === 'smoke-inbox');
    const c1 = inbox.unreadCount('smoke-inbox');
    inbox.markRead(mine ? [mine.id] : []);
    const l2 = inbox.list('smoke-inbox');
    const full = mine ? await inbox.get('smoke-inbox', mine.id) : null;
    const noCross = (await inbox.get('smoke-inbox', 'smoke-b1')) === null && inbox.list(null).entries.length === 0;
    inbox.closeWorkspace('smoke-inbox');
    const onDisk = U.readJson(inbox._file('smoke-inbox'), null);
    for (const f of [inbox._file('smoke-inbox'), inbox._file('smoke-inbox-b')]) { try { fs.rmSync(f, { force: true }); fs.rmSync(f + '.bak', { force: true }); } catch {} }
    check('inbox store → list (this workspace only, previews + get, read flags, kept on close)',
      Boolean(mine) && mine.long === true && mine.text === undefined && mine.preview.length <= 300 && l1.entries.length === 1 && !l1.entries.some(e => e.id === 'smoke-b1')
        && c1 === 1 && l1.unread === 1 && l2.unread === 0 && noCross && Boolean(full) && full.text.length === 500 && Boolean(onDisk) && onDisk.entries.length === 1,
      JSON.stringify({ n: l1.entries.length, unread: [c1, l1.unread, l2.unread], noCross, onDisk: Boolean(onDisk) }));

    // the text an agent wrote right before its question (hidden by focus view):
    // that step's text blocks only, not earlier steps', not subagents'
    const J = (o) => JSON.stringify(o);
    const tl = [
      J({ type: 'assistant', message: { content: [{ type: 'text', text: 'Checking the logs.' }] } }),
      J({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't0', content: 'ok' }] } }),
      J({ type: 'attachment', attachment: {} }),
      J({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'hm' }] } }),
      J({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'subagent words' }] } }),
      J({ type: 'assistant', message: { content: [{ type: 'text', text: "Here's the plain version." }] } }),
      J({ type: 'assistant', message: { content: [{ type: 'text', text: 'Same line.' }, { type: 'tool_use', id: 'tq', name: 'AskUserQuestion', input: {} }] } }),
      '{broken',
    ];
    const tb = inbox.textBeforeTool(tl, 'tq');
    const tbNoId = inbox.textBeforeTool(tl, '');
    const tbMissing = inbox.textBeforeTool(tl, 'other');
    const tfile = path.join(require('node:os').tmpdir(), `vs-smoke-before-${process.pid}.jsonl`);
    fs.writeFileSync(tfile, tl.join('\n') + '\n');
    const tbFile = await inbox.readBefore(tfile, 'tq');
    const tbNone = await inbox.readBefore(tfile + '.missing.jsonl', 'tq');
    try { fs.rmSync(tfile, { force: true }); } catch {}
    const qe = inbox.reduce(null, { wsId: 'w', termId: 't', event: 'PreToolUse', now: 1, body: { tool_name: 'AskUserQuestion', tool_input: { questions: [] }, tool_use_id: 'tq', transcript_path: tfile } }).state.entries[0];
    // taskbar badge (main/taskbadge.cjs): each tab's kind like its light; the
    // window shows the most urgent; green only for a turn finished unseen
    {
      const tb = require('./taskbadge.cjs');
      await tb.ensureIcons();
      const kinds = {
        q: tb.tabKind('waiting', { attention: 'question' }),
        p: tb.tabKind('waiting', { attention: 'permission' }),
        f: tb.tabKind('done', { failure: { error: 'x' } }),
        w: tb.tabKind('working', {}),
        bg: tb.tabKind('done', { background: [{ id: 1 }] }),
        net: tb.tabKind('done', { net: { since: 1 } }),
        idle: tb.tabKind('done', {}),
      };
      const rules = {
        kinds: JSON.stringify(kinds) === JSON.stringify({ q: 'question', p: 'perm', f: 'failed', w: 'working', bg: 'bg', net: 'net', idle: null }),
        urgentWins: tb.aggregate(['working', null, 'question', 'bg'], true) === 'question',
        workingOverDone: tb.aggregate(['working', null], true) === 'working',
        doneOnlyUnseen: tb.aggregate([null, null], true) === 'done' && tb.aggregate([null], false) === null,
        icons: tb.ORDER.every(k => Boolean(tb.iconFor(k))),
      };
      check('taskbar badge: tab kinds like the lights, most urgent wins, green only when unseen, icons built', Object.values(rules).every(Boolean), JSON.stringify({ rules, kinds }));
    }

    // ⚙ Hide from taskbar (main/traymode.cjs): the tray icon's GUID is a valid
    // UUID, stable per workspace + exe (Windows keeps the user's show/hide
    // choice by it), and differs between workspaces and between exes
    {
      const tm = require('./traymode.cjs');
      const g1 = tm.trayGuid('alpha-1', 'C:\\x\\electron.exe');
      const rules = {
        format: /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(g1),
        stable: g1 === tm.trayGuid('alpha-1', 'C:\\X\\Electron.exe'),
        perWorkspace: g1 !== tm.trayGuid('beta-2', 'C:\\x\\electron.exe'),
        perExe: g1 !== tm.trayGuid('alpha-1', 'C:\\y\\VibeSpace.exe'),
      };
      check('tray mode: per-workspace tray GUID is a stable UUID, distinct per workspace and exe', Object.values(rules).every(Boolean), JSON.stringify({ rules, g1 }));
    }

    // launch queue (main/launchqueue.cjs): only due requests for this repo,
    // oldest first; expired ones split off; a claimed file is gone
    {
      const lq = require('./launchqueue.cjs');
      const now = Date.now();
      const tmpd = require('node:os').tmpdir();
      const repo = path.join(tmpd, 'vs-lq-repo');
      const items = [
        { repo, name: 'later', prompt: 'p', notBefore: now + 60000, addedAt: now },
        { repo, name: 'second', prompt: 'p', notBefore: now - 1000, addedAt: now - 2000 },
        { repo: repo.toUpperCase() + '\\', name: 'first', prompt: 'p', notBefore: now - 5000, addedAt: now - 5000 },
        { repo: path.join(tmpd, 'other'), name: 'other', prompt: 'p', notBefore: 0, addedAt: now },
        { repo, name: 'old', prompt: 'p', notBefore: now - 2 * lq.MAX_AGE, addedAt: now - 2 * lq.MAX_AGE },
      ];
      const r = lq.pick(items, repo, now);
      const sent = [];
      const d = lq.dir();
      U.ensureDir(d);
      const f = path.join(d, `smoke-${process.pid}.json`);
      fs.writeFileSync(f, JSON.stringify({ id: 'x', repo, name: 'smoke', prompt: 'hello there', notBefore: 0, addedAt: Date.now() }));
      // Claude-only (default): no Claude account with room → it waits, file kept
      lq.tick(() => [{ wsId: 'smoke-lq-wait', repoPath: repo, send: (it) => sent.push(it), claudeAccount: () => null }]);
      const waited = sent.length === 0 && fs.existsSync(f);
      lq.tick(() => [{ wsId: 'smoke-lq', repoPath: repo, send: (it) => sent.push(it), claudeAccount: () => 'login' }]);
      // a rename request (queue-agent.cjs --rename): goes out at once, even right after a launch
      const renamed = [];
      const f2 = path.join(d, `smoke-${process.pid}-r.json`);
      fs.writeFileSync(f2, JSON.stringify({ id: 'y', kind: 'rename', repo, from: 'PF · 01 old', to: 'Agency Sales', notBefore: 0, addedAt: Date.now() }));
      lq.tick(() => [{ wsId: 'smoke-lq', repoPath: repo, send: (it) => sent.push(it), rename: (it) => renamed.push(it) }]);
      const rules = {
        renamed: renamed.length === 1 && renamed[0].from === 'PF · 01 old' && renamed[0].to === 'Agency Sales' && sent.length === 1 && !fs.existsSync(f2),
        renameNeedsTo: lq.parseItem({ kind: 'rename', repo, from: 'x' }) === null,
        // close (queue-agent.cjs --close / --close-session): name or a hex session id, force only when true
        close: (() => {
          const c1 = lq.parseItem({ kind: 'close', repo, from: 'Polish' });
          const c2 = lq.parseItem({ kind: 'close', repo, session: 'ABCDEF12-3456', force: true });
          return c1 && c1.kind === 'close' && c1.from === 'Polish' && c1.force === false
            && c2 && c2.session === 'abcdef12-3456' && c2.force === true
            && lq.parseItem({ kind: 'close', repo }) === null
            && lq.parseItem({ kind: 'close', repo, session: 'x; rm -rf' }) === null;
        })(),
        order: r.due.map(i => i.name).join(',') === 'first,second',
        expired: r.expired.length === 1 && r.expired[0].name === 'old',
        noPrompt: lq.parseItem({ repo, name: 'n' }) === null,
        delivered: sent.length === 1 && sent[0].name === 'smoke' && sent[0].prompt === 'hello there',
        claudeOnly: waited && sent[0].account === 'login' && sent[0].family === 'anthropic'
          && lq.parseItem({ repo, name: 'n', prompt: 'p' }).provider === 'claude' && lq.parseItem({ repo, name: 'n', prompt: 'p', provider: 'any' }).provider === 'any',
        claimed: !fs.existsSync(f) && !fs.readdirSync(d).some(n => n.startsWith(`smoke-${process.pid}`)),
      };
      try { fs.rmSync(f, { force: true }); fs.rmSync(f2, { force: true }); } catch {}
      check('launch queue: due requests for this repo only, oldest first, expired split off, claimed file removed, renames delivered at once', Object.values(rules).every(Boolean), JSON.stringify(rules));
    }

    // usage probe (main/usageprobe.cjs): claude's own /usage text → status-line
    // shape (VibeSpace never uses the token itself); which chip rows show "—"
    {
      const up = require('./usageprobe.cjs');
      const now = new Date(2026, 9, 22, 12, 0).getTime(); // local time: parseReset reads the machine's zone
      const txt = ['\u001b[1mYou are currently using your subscription\u001b[0m', '', 'Current session: 29% used · resets Oct 22, 4pm (Europe/Berlin)', 'Current week (all models): 49% used · resets Oct 26, 2pm (Europe/Berlin)', 'Current week (Fable): 0% used · resets Oct 26, 2pm (Europe/Berlin)'].join(String.fromCharCode(10));
      const raw = up.fromUsageText(txt, now);
      const noSession = up.fromUsageText('Current week (all models): 0% used · resets Nov 12, 1am (Europe/Berlin)', now);
      const nowS = now / 1000;
      const rules = {
        parsed: Boolean(raw) && raw.five_hour.used_percentage === 29 && raw.five_hour.resets_at === new Date(2026, 9, 22, 16, 0).getTime() / 1000
          && raw.seven_day.used_percentage === 49 && raw.seven_day.resets_at === new Date(2026, 9, 26, 14, 0).getTime() / 1000,
        noSession: Boolean(noSession) && noSession.five_hour.used_percentage === 0 && noSession.five_hour.resets_at === null && noSession.seven_day.used_percentage === 0,
        junk: up.fromUsageText('Login reached its time limit') === null && up.fromUsageText(null) === null,
        blankNone: up.isBlank({ limits: null }) === true,
        blankStale: up.isBlank({ limits: { seven_day: { used_percentage: 100, resets_at: nowS - 60 } } }, now) === true,
        notBlank: up.isBlank({ limits: { seven_day: { used_percentage: 48, resets_at: nowS + 3600 } } }, now) === false,
      };
      check('usage probe: claude /usage text → status-line shape; blank rows = no reading or every reset passed', Object.values(rules).every(Boolean), JSON.stringify({ rules, raw }));
    }

    check('inbox: a question keeps the text written right before it (focus view hides it)',
      tb === "Here's the plain version.\n\nSame line." && tbNoId === tb && tbMissing === null && tbFile === tb && tbNone === ''
        && qe.toolUseId === 'tq' && qe.transcript === tfile,
      J({ tb, tbNoId, tbMissing, tbFile, tbNone }));
  }

  // 23c. inbox reader markdown (renderer/workspace/ui/minimd.js): escapes
  //      everything, code fences stay verbatim, lists nest, links are text
  {
    const md = await import(require('node:url').pathToFileURL(path.join(U.ROOT, 'renderer', 'workspace', 'ui', 'minimd.js')).href);
    const html = md.renderMarkdown('<script>alert(1)</script> **b** `<i>`\n\n```\n<b>**raw**</b>\n```\n- a\n  - nested\n1. one\n\n> q\n\n[x](https://e.com/?a=1&b=2) snake_case');
    const rules = {
      escaped: !/<script|<i>|<b>/.test(html) && html.includes('&lt;script&gt;alert(1)&lt;/script&gt;') && html.includes('<code>&lt;i&gt;</code>'),
      bold: html.includes('<strong>b</strong>'),
      fence: html.includes('<pre class="md-code"><code>&lt;b&gt;**raw**&lt;/b&gt;</code></pre>'),
      lists: html.includes('<ul><li>a<ul><li>nested</li></ul></li></ul><ol><li>one</li></ol>'),
      quote: html.includes('<blockquote><p>q</p></blockquote>'),
      link: html.includes('x <span class="md-url">(https://e.com/?a=1&amp;b=2)</span>') && !html.includes('href'),
      snake: html.includes('snake_case'),
    };
    check('inbox markdown (escapes HTML, fences verbatim, nested lists, links as text)', Object.values(rules).every(Boolean), JSON.stringify(rules));
  }

  // 23. away mode (presence.cjs): pure transitions + marker path + pty env. Never
  //     start()/set() here — that would touch the shared presence state
  {
    const presence = require('./presence.cjs');
    const d = presence.decide;
    const eq = (r, mode, armed) => r.mode === mode && r.armed === armed;
    const rules = {
      presentToIdle: eq(d('present', 600, false), 'idle', false) && eq(d('present', 599, false), 'present', false),
      awayStaysUnarmed: eq(d('away', 0, false), 'away', false),
      awayArms: eq(d('away', 120, false), 'away', true),
      armedStaysAway: eq(d('away', 60, true), 'away', true),
      armedReturns: eq(d('away', 29, true), 'present', false),
      idleReturns: eq(d('idle', 29, false), 'present', false) && eq(d('idle', 30, false), 'idle', false),
    };
    check('presence.decide transitions', Object.values(rules).every(Boolean), JSON.stringify(rules));
    const marker = presence.markerPath();
    check('presence marker lives under dataRoot', marker === path.join(U.dataRoot(), 'presence', 'at-pc'), marker);
    const r = await new Promise((resolve) => {
      let buf = '';
      const termId = 'smokepres';
      const tag = `__PRES_${Date.now()}__`;
      const timer = setTimeout(() => { ptyhost.onData(() => {}); ptyhost.kill(termId); resolve({ ok: false, detail: 'timeout: ' + buf.slice(-200) }); }, 20000);
      ptyhost.onData((id, chunk) => {
        if (id !== termId) return;
        buf += chunk;
        const flat = buf.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r?\n/g, '');
        // the echoed command has a quote right after "P="; the OUTPUT does not
        const m = flat.match(new RegExp(tag + 'P=([^"|]*)\\|' + tag + 'END'));
        if (!m) return;
        clearTimeout(timer);
        ptyhost.onData(() => {});
        ptyhost.kill(termId);
        resolve({ ok: m[1].trim().toLowerCase() === marker.toLowerCase(), detail: m[1].trim() || 'NOT SET' });
      });
      try { ptyhost.create(termId, U.BIN_ROOT, 200, 30); } catch (err) { clearTimeout(timer); resolve({ ok: false, detail: 'spawn: ' + err.message }); return; }
      if (process.platform === 'darwin') setTimeout(() => ptyhost.write(termId, `echo "${tag}P=""$CLAUDE_CLIENT_PRESENCE_FILE""|${tag}END"\r`), 1500);
      else setTimeout(() => ptyhost.write(termId, `Write-Output ("${tag}P=" + $env:CLAUDE_CLIENT_PRESENCE_FILE + "|${tag}END")\r`), 900);
    });
    check('pty env carries CLAUDE_CLIENT_PRESENCE_FILE', r.ok, r.detail);
  }

  // 23b. the shell's `claude` wrapper (ptyhost CLAUDE_WRAPPER): a hand-typed claude
  //      gets --remote-control + --settings; subcommands / -p / flags already given
  //      pass through untouched. Dry-run prints the final args instead of launching.
  {
    const cases = [
      ['claude --resume abc', '--resume|abc|--remote-control|WS · t1|--settings|S.json'],
      ['claude', '--remote-control|WS · t1|--settings|S.json'],
      ['claude --model sonnet', '--model|sonnet|--remote-control|WS · t1|--settings|S.json'], // the tab model (terms.js claudeCommand): passed once, never doubled
      ['claude update', 'update'],
      ['claude -p hi', '-p|hi'],
      ['claude --settings X.json --remote-control N', '--settings|X.json|--remote-control|N'],
    ];
    const r = await new Promise((resolve) => {
      let buf = '';
      const termId = 'smokewrap';
      const done = (ok, detail) => { clearTimeout(timer); ptyhost.onData(() => {}); ptyhost.kill(termId); resolve({ ok, detail }); };
      const timer = setTimeout(() => done(false, 'timeout: ' + buf.slice(-300)), 20000);
      ptyhost.onData((id, chunk) => {
        if (id !== termId) return;
        buf += chunk;
        const flat = buf.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r?\n/g, '');
        // outputs only: the echoed command lines never contain "VSCLAUDE["
        const got = [...flat.matchAll(/VSCLAUDE\[([^\]]*)\]/g)].map(m => m[1]);
        if (got.length < cases.length) return;
        const bad = cases.filter((c, i) => got[i] !== c[1]).map(c => c[0]);
        done(bad.length === 0, bad.length ? 'wrong: ' + bad.join('; ') + ' got=' + JSON.stringify(got) : got.length + ' cases');
      });
      try { ptyhost.create(termId, U.BIN_ROOT, 200, 30, null, { settingsPath: 'S.json', rcLabel: 'WS · t1' }); } catch (err) { done(false, 'spawn: ' + err.message); return; }
      const dry = process.platform === 'darwin' ? 'export VIBESPACE_CLAUDE_DRYRUN=1; ' : '$env:VIBESPACE_CLAUDE_DRYRUN=1; ';
      setTimeout(() => ptyhost.write(termId, dry + cases.map(c => c[0]).join('; ') + '\r'), process.platform === 'darwin' ? 1500 : 900);
    });
    check('pty `claude` wrapper adds tracking flags (hand-typed claude)', r.ok, r.detail);
  }

  // 23c. macOS process-tree walk (pure, every platform): one `ps` snapshot,
  //      claude = argv[0] claude* / versions/<v> / node running claude; a tree
  //      kill takes descendants + their groups, never a shell's group or claude's
  //      daemon
  {
    const snap = ptyhost._parsePs([
      '    1     0     1 /sbin/launchd',
      '  600     1   600 /bin/zsh -l -i',
      '  610   600   610 claude --resume abc',
      '  620   610   610 node /x/mcp-server.js',
      '  640   600   640 sleep 60',
      '  650   600   600 cat',
      '  660   610   660 claude daemon run',
      '  700     1   700 /bin/zsh -l -i',
      '  710   700   710 node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js',
      '  720   700   720 /Users/v/.local/share/claude/versions/2.1.296 --resume x',
      '  730   700   730 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --x',
    ].join('\n'));
    const sorted = (a) => JSON.stringify([...a].sort((x, y) => x - y));
    const t = ptyhost._treeTargets(snap, [600], { shellPids: [600] });
    const t2 = ptyhost._treeTargets(snap, [610], { includeRoots: true, shellPids: [600] });
    const w = {
      parsed: snap.length === 11 && snap[10].args.startsWith('/Applications/Google Chrome.app'),
      claude600: sorted(ptyhost._claudePidsIn(snap, 600)) === '[610]',
      claude700: sorted(ptyhost._claudePidsIn(snap, 700)) === '[710,720]',
      none: ptyhost._claudePidsIn(snap, 640).length === 0,
      names: ptyhost._isClaudeProc('/opt/homebrew/bin/claude --x') && !ptyhost._isClaudeProc('grep claude') && !ptyhost._isClaudeProc('node /x/mcp.js'),
      tree: sorted(t.pids) === '[610,620,640,650]' && sorted(t.pgids) === '[610,640]',
      claudeTree: sorted(t2.pids) === '[610,620]' && sorted(t2.pgids) === '[610]',
      prompt: ptyhost._endsAtPrompt('x\r\n' + ptyhost._promptMark + 'v@mac ~ % ', 'darwin') && !ptyhost._endsAtPrompt('x\r\nv@mac ~ % ', 'darwin'),
    };
    check('macOS process-tree walk + prompt marker (pure)', Object.values(w).every(Boolean), JSON.stringify(w));
  }

  // 23d. macOS shell: our rc files parse (zsh -n / bash -n), the zsh `claude()`
  //      per account kind (login → RC, missing Keychain token, endpoint swaps
  //      --settings and refuses a foreign one, plain runs untouched), and the
  //      precmd prompt marker after a command
  if (process.platform === 'darwin') {
    const cp = require('node:child_process');
    const dir = ptyhost._shellInitDir();
    const syn = ['.zshenv', '.zprofile', '.zshrc', '.zlogin', 'bashrc'].map((f) => {
      const r = cp.spawnSync(f === 'bashrc' ? '/bin/bash' : '/bin/zsh', ['-n', path.join(dir, f)], { encoding: 'utf8', timeout: 10000 });
      return r.status === 0 ? '' : `${f}: ${(r.stderr || r.error?.message || '').trim()}`;
    }).filter(Boolean);
    check('macOS rc files written and parse (zsh -n, bash -n)', syn.length === 0, syn.join('; ') || dir);

    const dryRun = (termId, prep, typed, want, refuse = null) => new Promise((resolve) => {
      let buf = '';
      const done = (ok, detail) => { clearTimeout(timer); ptyhost.onData(() => {}); ptyhost.kill(termId); resolve({ ok, detail }); };
      const timer = setTimeout(() => done(false, 'timeout: ' + buf.slice(-300)), 20000);
      ptyhost.onData((id, chunk) => {
        if (id !== termId) return;
        buf += chunk;
        const flat = buf.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r?\n/g, '');
        const got = [...flat.matchAll(/VS(?:ACCT|CLAUDE)\[[^\]]*\]/g)].map(m => m[0]);
        if (got.length < want.length || (refuse && !flat.includes(refuse))) return;
        const ok = got.length === want.length && want.every((x, i) => got[i] === x);
        done(ok, ok ? `${got.length} lines${refuse ? ' + refusal' : ''}` : 'got=' + JSON.stringify(got));
      });
      try { ptyhost.create(termId, U.BIN_ROOT, 400, 30, 'smoke-mac', { settingsPath: 'S.json', rcLabel: 'WS · t1' }); } catch (err) { done(false, 'spawn: ' + err.message); return; }
      prep(termId);
      setTimeout(() => ptyhost.write(termId, 'export VIBESPACE_CLAUDE_DRYRUN=1; ' + typed + '\r'), 1500);
    });
    const r1 = await dryRun('smokemacacct', (id) => ptyhost.setAccount(id, 'login'),
      'claude; claude -p hi; printf %s ghost-zz99 > "$VIBESPACE_ACCOUNT_FILE"; claude --resume abc',
      ['VSACCT[login]', 'VSCLAUDE[--remote-control|WS · t1|--settings|S.json]', 'VSCLAUDE[-p|hi]',
        'VSACCT[ghost-zz99|missing]', 'VSCLAUDE[--resume|abc|--settings|S.json]']);
    check('macOS `claude` wrapper dry-run (login → RC, plain -p untouched, missing Keychain token → no RC)', r1.ok, r1.detail);
    const epsFile = ptyhost.endpointSettingsFor('smoke-mac', 'smokemacep');
    const r2 = await dryRun('smokemacep', (id) => { ptyhost.setAccount(id, 'smoke-ep'); ptyhost.writeEndpointSettings(id, 'smoke-mac', null, { ANTHROPIC_BASE_URL: 'https://example.invalid' }); },
      "claude; claude --resume abc --settings 'S.json'; claude --settings '/other.json'",
      ['VSACCT[smoke-ep|endpoint]', `VSCLAUDE[--settings|${epsFile}]`, 'VSACCT[smoke-ep|endpoint]', `VSCLAUDE[--resume|abc|--settings|${epsFile}]`],
      "endpoint account 'smoke-ep': start claude without --settings");
    check('macOS `claude` wrapper dry-run (endpoint swaps --settings, refuses a foreign one)', r2.ok && !fs.existsSync(epsFile), r2.detail);

    // the precmd marker: a finished command → 'prompt'; idle with no claude → 'gone'
    const termId = 'smokemacprompt';
    let w1 = null;
    let w2 = null;
    let marked = false;
    let at = null;
    try {
      ptyhost.create(termId, U.BIN_ROOT, 120, 30);
      await new Promise(r => setTimeout(r, 1500));
      const p1 = ptyhost.waitClaudeExit(termId, 8000);
      ptyhost.write(termId, 'echo waited\r');
      w1 = await p1;
      at = ptyhost.atPrompt(termId);
      marked = (ptyhost.list().find(p => p.termId === termId)?.buffer || '').includes(ptyhost._promptMark);
      await new Promise(r => setTimeout(r, 2500));
      w2 = await ptyhost.waitClaudeExit(termId, 600);
    } catch (err) {
      w1 = w1 || { how: 'error: ' + err.message };
    }
    ptyhost.kill(termId);
    check('macOS prompt marker: printed by precmd, ends a wait as prompt; no claude → gone',
      w1 && w1.how === 'prompt' && w2 && w2.how === 'gone' && marked && at === true, JSON.stringify({ w1, w2, marked, at }));
  }

  // 25. accounts (main/accounts.cjs): reset parsing, usage-limit classification,
  //     store order/exhaustion/pick, DPAPI token blob, wrapper account dry-run,
  //     transcript fallback, claude-exit wait. Fake tokens only; never printed.
  {
    const acc = require('./accounts.cjs');
    const L = (y, mo, d, h, mi = 0) => new Date(y, mo, d, h, mi, 0, 0).getTime();
    const now = L(2026, 9, 1, 12); // Oct 1 2026, 12:00 local
    const pr = {
      dateComma: acc.parseReset('You\'ve hit your weekly limit · resets Oct 5, 3pm (Europe/Berlin)', now) === L(2026, 9, 5, 15),
      dateAt: acc.parseReset('resets Oct 5 at 3:30pm', now) === L(2026, 9, 5, 15, 30),
      timeTz: acc.parseReset('hit your session limit · resets 3pm (Europe/Berlin)', now) === L(2026, 9, 1, 15),
      time24: acc.parseReset('resets 15:00', now) === L(2026, 9, 1, 15),
      tomorrow: acc.parseReset('resets 9am', now) === L(2026, 9, 2, 9),
      nextYear: acc.parseReset('resets Jan 3, 3pm', now) === L(2027, 0, 3, 15),
      recentPast: acc.parseReset('resets Sep 30, 3pm', now) === L(2026, 8, 30, 15),
      none: acc.parseReset('resets soon', now) === null && acc.parseReset('', now) === null,
    };
    check('accounts.parseReset (4 forms + day/year rollover)', Object.values(pr).every(Boolean), JSON.stringify(pr));

    // z.ai's Coding Plan quota 429 (seen live 2026-12-02): a usage limit, reset in
    // UTC+8; and the preset's GLM-5.4 default + upgrade from the old one
    {
      const zNow = Date.UTC(2026, 11, 2, 18, 0);
      const zText = 'API Error: Request rejected (429) · [1310][Weekly/Monthly Limit Exhausted. Your limit will reset at 2026-12-06 10:10:59][2026120300065420edf72b73974c55]';
      const z = acc.classifyFailure({ type: 'rate_limit', message: '' }, null, zText, zNow, null);
      const zr = {
        limit: z.usageLimit === true && z.reason === 'weekly/monthly limit',
        utc8: z.until === Date.UTC(2026, 11, 6, 2, 10, 59),
        pastIsNull: acc.parseZaiReset(zText, Date.UTC(2026, 11, 7)) === null,
        notOn5xx: acc.classifyFailure({ type: 'server_error', message: '' }, null, zText.replace('429', '500').replace('[1310]', ''), zNow).usageLimit === false,
        preset54: acc.PRESETS.zai.env.ANTHROPIC_DEFAULT_OPUS_MODEL === 'glm-5.4[1m]' && acc.PRESETS.zai.upgrades['glm-5.3[1m]'] === 'glm-5.4[1m]',
        label54: acc.endpointTabSettings({ ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.4[1m]' }).env.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME === 'GLM-5.4 (full)',
        // GLM-5.4 returns 529 to claude's beta headers / attribution block (zai-org/GLM-5#183)
        noBetas: (() => { const e = acc.endpointTabSettings({ ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.4[1m]' }).env; const o = acc.endpointTabSettings({ ANTHROPIC_BASE_URL: 'https://example.com/api', ANTHROPIC_DEFAULT_OPUS_MODEL: 'x' }).env; return e.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS === '1' && e.CLAUDE_CODE_ATTRIBUTION_HEADER === '0' && !('CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS' in o); })(),
      };
      check('z.ai: quota 429 is a usage limit (reset read as UTC+8), preset on GLM-5.4', Object.values(zr).every(Boolean), JSON.stringify({ zr, z }));
    }

    const weekly = acc.classifyFailure({ type: 'rate_limit', message: 'You\'ve hit your weekly limit · resets Oct 5, 3pm (Europe/Berlin)' }, null, null, now);
    const viaTranscript = acc.classifyFailure({ type: 'rate_limit', message: null }, null, 'You\'ve hit your 5-hour limit · resets 3:30pm', now);
    const credits = acc.classifyFailure({ type: 'rate_limit', message: 'You\'re out of usage credits · usage limit for this model' }, null, null, now);
    const overloaded = acc.classifyFailure({ type: 'server_error', message: '529 Overloaded' }, null, null, now);
    const plainRate = acc.classifyFailure({ type: 'rate_limit', message: 'Too many requests' }, null, null, now);
    const in3h = Math.floor(now / 1000) + 3 * 3600;
    const full = acc.classifyFailure({ type: 'unknown', message: '' }, { five_hour: { used_percentage: 100, resets_at: in3h }, seven_day: { used_percentage: 40, resets_at: 1 } }, null, now);
    // a 100 % window whose reset already passed is stale: not a limit (529 must not switch)
    const stale = acc.classifyFailure({ type: 'server_error', message: '529 Overloaded' }, { five_hour: { used_percentage: 100, resets_at: Math.floor(now / 1000) - 60 } }, null, now);
    const shortRate = acc.classifyFailure({ type: 'rate_limit', message: 'Rate limit reached for requests' }, null, null, now);
    const fullReduced = acc.classifyFailure({ type: null, message: '' }, { fiveHour: { pct: 30, resetsAt: 1 }, sevenDay: { pct: 100, resetsAt: 1791205200 } }, null, now);
    const quota = acc.classifyFailure({ type: 'rate_limit', message: null }, null, 'You\'ve hit your weekly limit · resets Oct 5, 3pm (Europe/Berlin)', now, { status: 'rejected', resetsAt: 1791205260, type: 'seven_day' });
    const quotaCredits = acc.classifyFailure({ type: 'rate_limit', message: 'You\'re out of usage credits' }, null, null, now, { status: 'rejected', resetsAt: 1791205260 });
    const cf = {
      quota: quota.usageLimit && quota.until === 1791205260 * 1000,
      quotaCredits: quotaCredits.usageLimit === false,
      weekly: weekly.usageLimit && weekly.until === L(2026, 9, 5, 15) && weekly.reason === 'weekly limit',
      viaTranscript: viaTranscript.usageLimit && viaTranscript.until === L(2026, 9, 1, 15, 30) && viaTranscript.reason === '5-hour limit',
      credits: credits.usageLimit === false,
      overloaded: overloaded.usageLimit === false,
      plainRate: plainRate.usageLimit === false,
      full: full.usageLimit && full.until === in3h * 1000,
      stale: stale.usageLimit === false,
      shortRate: shortRate.usageLimit === false,
      fullReduced: fullReduced.usageLimit && fullReduced.until === 1791205200 * 1000,
    };
    check('accounts.classifyFailure (weekly limit, credits, 529, rate_limits 100 %)', Object.values(cf).every(Boolean), JSON.stringify(cf));

    // automatic order (rankRows, pure): soonest weekly reset first among the
    // Claude accounts with room; endpoints keep their manual slots
    {
      const T = L(2026, 9, 9, 12); // Fri Oct 9 2026, 12:00 local
      const S = (ms) => Math.floor(ms / 1000);
      const mon = S(L(2026, 9, 12, 15)), thu = S(L(2026, 9, 15, 15));
      const row = (id, limits, extra = {}) => ({ id, family: 'anthropic', usable: true, exhaustedUntil: null, limits, ...extra });
      const w = (pct, resetsAt) => ({ used_percentage: pct, resets_at: resetsAt });
      const real = acc.rankRows([row('login', { seven_day: w(71, thu) }), row('main', { seven_day: w(18, mon) })], T);
      const passedAt = S(T) - 86400;
      const proj = acc.rankRows([row('a', { seven_day: w(99, passedAt) }), row('b', { seven_day: w(50, S(T) + 3 * 86400) })], T);
      const five = { seven_day: w(18, mon), five_hour: w(97, S(T) + 2 * 3600) };
      const capped = acc.rankRows([row('login', { seven_day: w(71, thu) }), row('main', five)], T);
      const back = acc.rankRows([row('login', { seven_day: w(71, thu) }), row('main', five)], T + 2 * 3600e3 + 1000);
      const unknown = acc.rankRows([row('u1', null), row('k', { seven_day: w(30, thu) }), row('u2', null)], T);
      const ep = (id) => ({ id, family: 'endpoint:api.z.ai', usable: true, exhaustedUntil: null, limits: null });
      const mixed = acc.rankRows([ep('z1'), row('login', { seven_day: w(71, thu) }), ep('z2'), row('main', { seven_day: w(18, mon) })], T);
      const out = acc.rankRows([row('x', null, { usable: false }), row('o', { seven_day: w(5, mon) }, { usable: false, exhaustedUntil: T + 3600e3 }), row('k', { seven_day: w(40, thu) })], T);
      const rk = {
        realCase: real.ranked.join() === 'main,login' && real.info.main.room && real.info.main.weeklyResetAt === mon,
        projected: proj.ranked.join() === 'b,a' && proj.info.a.weeklyResetAt === passedAt + 7 * 86400 && proj.info.a.weeklyPct === 0 && proj.info.a.room,
        fiveCapDrops: capped.ranked.join() === 'login,main' && capped.info.main.blockedBy === '5h' && capped.info.main.roomAt === S(T) + 2 * 3600 && !capped.info.main.room,
        fiveCapReturns: back.ranked.join() === 'main,login' && back.info.main.room && back.info.main.fivePct === 0,
        unknownAfterKnown: unknown.ranked.join() === 'k,u1,u2',
        endpointsKeepSlots: mixed.ranked.join() === 'z1,main,z2,login' && mixed.info.z1.weeklyResetAt === null,
        outAndUnavailableLast: out.ranked.join() === 'k,o,x' && out.info.o.blockedBy === 'out' && out.info.x.blockedBy === 'unavailable',
        pausedLast: (() => { const r = acc.rankRows([row('p', { seven_day: w(5, mon) }, { paused: true }), row('x', null, { usable: false }), row('k', { seven_day: w(40, thu) })], T); return r.ranked.join() === 'k,x,p' && r.info.p.blockedBy === 'paused' && !r.info.p.room; })(),
        weekFull: acc.rankRows([row('a', { seven_day: w(96, mon) }), row('b', { seven_day: w(10, thu) })], T).ranked.join() === 'b,a',
        leaveAt: (() => { const rows = (n) => [row('login', { seven_day: w(91, mon) }, { leaveAt: n }), row('main', { seven_day: w(5, thu) })]; const r = acc.rankRows(rows(90), T); return r.ranked.join() === 'main,login' && r.info.login.blockedBy === '7d' && acc.rankRows(rows(95), T).ranked.join() === 'login,main'; })(),
        nextChange: acc._nextRankChange(capped, T) === (S(T) + 2 * 3600) * 1000,
      };
      check('accounts.rankRows (automatic order: soonest weekly reset, 5h spill/return, projection, endpoints)', Object.values(rk).every(Boolean), JSON.stringify(rk));
    }
    // the checks below are the manual order's ("Move all here", ↑/↓): automatic off
    acc.setAuto(false);

    // macOS secret store (main/keychain.cjs): the `security -i` command line is
    // pure and checked on every platform against a port of Apple's own parser;
    // the Keychain round-trip runs on darwin only, with throwaway service names
    // (never Claude's real item). A locked/missing keychain (CI) is a SKIP.
    const kc = require('./keychain.cjs');
    {
      const tok = 'sk-ant-oat01-SmokeFake_' + 'a'.repeat(30) + '-x';
      const odd = ['say "hi"', 'back\\slash\\', '', "it's", ' lead and trail ', '"', '\\"'];
      const args = ['add-generic-password', '-U', '-s', 'VibeSpace-account-main-ab12', '-a', 'vibespace', '-w', tok, ...odd];
      const line = kc.commandLine(args);
      const throws = (fn) => { try { fn(); return false; } catch { return true; } };
      const nfc = 'café', nfd = 'café';
      const q = {
        roundtrip: line.endsWith('\n') && !line.slice(0, -1).includes('\n') && JSON.stringify(kc.splitLine(line.slice(0, -1))) === JSON.stringify(args),
        rejects: throws(() => kc.quoteArg('a\nb')) && throws(() => kc.quoteArg('tab\there')) && throws(() => kc.quoteArg('café')),
        tooLong: throws(() => kc.commandLine(['add-generic-password', '-w', 'x'.repeat(kc.MAX_LINE)])) && !throws(() => kc.commandLine(['-w', 'x'.repeat(3000)])),
        names: kc.tokenService('main-ab12') === 'VibeSpace-account-main-ab12' && kc.endpointService('zai-cd34') === 'VibeSpace-endpoint-zai-cd34' && kc.ACCOUNT === 'vibespace',
        claudeNames: kc.claudeService(null) === 'Claude Code-credentials'
          && kc.claudeService('/Users/test/.claude-work') === 'Claude Code-credentials-' + require('node:crypto').createHash('sha256').update('/Users/test/.claude-work').digest('hex').slice(0, 8)
          && /^Claude Code-credentials-[0-9a-f]{8}$/.test(kc.claudeService('/x')) && kc.claudeService('/x') !== kc.claudeService('/x/')
          && kc.claudeService('/Users/' + nfd) === kc.claudeService('/Users/' + nfc)
          && kc.claudeLoginService({}) === 'Claude Code-credentials' && kc.claudeLoginService({ CLAUDE_CONFIG_DIR: '' }) === 'Claude Code-credentials'
          && kc.claudeLoginService({ CLAUDE_CONFIG_DIR: '/a' }) === kc.claudeService('/a')
          && kc.claudeLoginService({ CLAUDE_CONFIG_DIR: '/a', CLAUDE_SECURESTORAGE_CONFIG_DIR: '' }) === 'Claude Code-credentials'
          && kc.claudeLoginService({ CLAUDE_CONFIG_DIR: '/a', CLAUDE_SECURESTORAGE_CONFIG_DIR: '/b' }) === kc.claudeService('/b'),
        unavailable: kc.unavailableKind('security: SecKeychainItemCreateFromContent (<default>): User interaction is not allowed.') === 'interaction_not_allowed'
          && kc.unavailableKind('The specified item could not be found in the keychain.') === null,
      };
      check('keychain: security -i command line (Apple parser round-trip, ASCII only, length cap), item names, Claude item hash', Object.values(q).every(Boolean), JSON.stringify(q));
    }
    let keychainSkip = null;
    if (process.platform === 'darwin') {
      const cloudMain = require('./cloud.cjs');
      const os = require('node:os');
      const svc = `VibeSpace-smoke-${U.randId(8)}`;
      const svc2 = `${svc}-env`;
      const loginSvc = `${svc}-login`;
      const cloudRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-kc-'));
      cloudMain._setRoot(cloudRoot);
      const cloudSvc = cloudMain.keychainServiceOf('kcsmoke');
      const tok = 'sk-ant-oat01-SmokeKeychain_' + U.randId(24);
      const r = {};
      try {
        await kc.write(svc, tok);
        r.readBack = (await kc.read(svc)) === tok;
        r.exists = kc.exists(svc, kc.ACCOUNT, { maxAgeMs: 0 }) && kc.exists(svc, null, { maxAgeMs: 0 });
        // exactly what the darwin `claude` wrapper runs for a token account
        const w = require('node:child_process').spawnSync('/usr/bin/security', ['find-generic-password', '-s', svc, '-a', 'vibespace', '-w'], { encoding: 'utf8', timeout: 10000 });
        r.wrapperRead = w.status === 0 && String(w.stdout).replace(/\n$/, '') === tok;
        await kc.write(svc, tok + 'U'); // -U updates in place
        r.updated = (await kc.read(svc)) === tok + 'U';
        const text = 'ANTHROPIC_BASE_URL=https://x.io/api\nANTHROPIC_AUTH_TOKEN=a "q" \'s\' b\\c $HOME `x`\nAPI_TIMEOUT_MS=5';
        await kc.write(svc2, Buffer.from(text, 'utf8').toString('base64'));
        r.base64 = Buffer.from(await kc.read(svc2), 'base64').toString('utf8') === text;
        // login detection: a throwaway item stands in for Claude's
        acc._setLoginService(loginSvc);
        await kc.write(loginSvc, '{}', 'claude-code-user');
        r.loginViaKeychain = acc.state().accounts.find(a => a.id === 'login').available === true;
        kc.remove(loginSvc, 'claude-code-user');
        acc._setLoginService(null);
        // cloud readiness: the item named after the cloud dir's hash
        const cloudBefore = cloudMain.readiness('kcsmoke').ready;
        await kc.write(cloudSvc, '{}', 'claude-code-user');
        r.cloudViaKeychain = cloudBefore === false && cloudMain.readiness('kcsmoke').ready === true && !fs.existsSync(path.join(cloudRoot, 'kcsmoke'));
        kc.remove(cloudSvc, 'claude-code-user');
        r.cloudGone = cloudMain.readiness('kcsmoke').ready === false;
        r.removed = kc.remove(svc) && !kc.exists(svc, kc.ACCOUNT, { maxAgeMs: 0 }) && (await kc.read(svc)) === null && kc.remove(svc);
      } catch (e) {
        if (kc.unavailableKind(e.message)) keychainSkip = e.message; else r.error = e.message;
      } finally {
        acc._setLoginService(null);
        cloudMain._setRoot(null);
        for (const [s, a] of [[svc], [svc2], [loginSvc, 'claude-code-user'], [cloudSvc, 'claude-code-user']]) { try { kc.remove(s, a); } catch {} }
        try { fs.rmSync(cloudRoot, { recursive: true, force: true }); } catch {}
      }
      if (keychainSkip) console.log(`SKIP  keychain round-trip (darwin)  — ${keychainSkip}`);
      else {
        check('keychain round-trip (darwin): argv-free add → read back → wrapper read → -U update → base64 env → login + cloud detection → delete',
          Object.values(r).every(v => v === true), JSON.stringify(r).split(tok).join('<tok>'));
      }
    }
    // checks that need a working secret store: a SKIP (not a FAIL) when the
    // darwin keychain is unavailable
    const kcCheck = (name, ok, detail) => (keychainSkip ? console.log(`SKIP  ${name}  — keychain unavailable: ${keychainSkip}`) : check(name, ok, detail));
    // darwin CI has no Claude login: pin the /login as present for the store
    // checks (Windows keeps testing the real one)
    let credPin = null;
    if (process.platform === 'darwin') {
      credPin = path.join(U.dataRoot(), 'smoke-credentials.json');
      fs.writeFileSync(credPin, '{}');
      acc._setCredentialsPath(credPin);
    }

    // store + secret: add → DPAPI blob (Windows) / Keychain item (darwin) → the
    // pty wrapper's own read gives the same token back
    const fakeToken = 'sk-ant-oat01-' + 'SmokeFakeToken_' + U.randId(24) + '-x';
    const s0 = acc.state();
    const bad = await acc.add('Nope', 'not-a-token');
    const added = await acc.add('Second Max', '  ' + fakeToken + '\n');
    const id2 = added.ok ? added.state.accounts[1].id : null;
    const blob = id2 ? acc.blobPath(id2) : null;
    const blobText = blob && fs.existsSync(blob) ? fs.readFileSync(blob, 'utf8') : '';
    const decrypted = await new Promise((resolve) => {
      if (!blob) { resolve(''); return; }
      if (process.platform === 'darwin') {
        // the exact command the darwin wrapper runs (the item name is the contract)
        require('node:child_process').execFile('/usr/bin/security', ['find-generic-password', '-s', kc.tokenService(id2), '-a', 'vibespace', '-w'],
          { timeout: 20000 }, (err, out) => resolve(String(out || '').trim()));
        return;
      }
      // the exact snippet the pty wrapper runs
      const ps = `$blob = $env:VS_SMOKE_BLOB; ${acc.DECRYPT_PS}; [Console]::Out.Write($tok)`;
      require('node:child_process').execFile(acc._psExe(), ['-NoProfile', '-NonInteractive', '-Command', ps],
        { windowsHide: true, timeout: 20000, env: acc._psEnv({ VS_SMOKE_BLOB: blob }) }, (err, out) => resolve(String(out || '').trim()));
    });
    const dp = {
      loginFirst: s0.accounts.length === 1 && s0.accounts[0].id === 'login' && s0.accounts[0].kind === 'login' && s0.pick === 'login',
      badRejected: bad.ok === false && typeof bad.error === 'string',
      added: Boolean(added.ok && id2 && id2 !== 'login' && added.state.accounts[1].kind === 'token' && added.state.accounts[1].label === 'Second Max'),
      blobOpaque: process.platform === 'darwin'
        ? !fs.existsSync(blob || '') && acc._service(id2 || 'x') === kc.tokenService(id2) && !JSON.stringify(acc.state()).includes(fakeToken)
        : blobText.length > 100 && !blobText.includes(fakeToken) && !JSON.stringify(acc.state()).includes(fakeToken),
      roundtrip: decrypted === fakeToken,
    };
    kcCheck(process.platform === 'darwin' ? 'accounts Keychain token item (add → item → wrapper read round-trip, never in state)'
      : 'accounts DPAPI token blob (add → blob → decrypt round-trip, never in state)', Object.values(dp).every(Boolean),
      JSON.stringify({ ...dp, roundtrip: dp.roundtrip ? 'ok' : 'MISMATCH' }));

    if (id2) {
      const t0 = Date.now();
      const st = {};
      st.pickLogin = acc.pick() === 'login' && acc.pick('login') === id2;
      acc.markExhausted('login', t0 + 3600e3, 'weekly limit');
      const sx = acc.state();
      st.exhausted = sx.pick === id2 && sx.accounts[0].exhaustedUntil === t0 + 3600e3 && sx.accounts[0].reason === 'weekly limit';
      st.onlyExtends = acc.markExhausted('login', t0 + 60e3, 'shorter') === false && acc.state().accounts[0].exhaustedUntil === t0 + 3600e3;
      st.expiry = acc.pick(null, t0 + 2 * 3600e3) === 'login' && acc.state(t0 + 2 * 3600e3).accounts[0].exhaustedUntil === null;
      acc.markExhausted(id2, t0 + 7200e3, 'session limit');
      // every account out: nothing has room, but a new agent's default stays a Claude account
      st.allOut = acc.pick() === null && acc.state().pick !== null && acc.familyOf(acc.state().pick) === 'anthropic';
      acc.clear(id2);
      st.cleared = acc.pick() === id2;
      // paused: kept, never picked; with the login out a new agent's default is
      // still the (out) login, never the paused account; resume = pickable again
      const leave = (id) => acc.state().accounts.find(a => a.id === id).leaveAt;
      acc.setLeaveAt(id2, 90);
      st.leaveAt = leave(id2) === 90 && leave('login') === 95 && (acc.setLeaveAt(id2, 400), leave(id2) === 95) && (acc.setLeaveAt(id2, NaN), leave(id2) === 95);
      acc.setPaused(id2, true);
      const sp = acc.state();
      const row2 = sp.accounts.find(a => a.id === id2);
      st.paused = acc.pick('login') === null && row2.paused === true && row2.available === false && row2.note === 'paused' && acc.isPaused(id2);
      acc.markExhausted('login', t0 + 3600e3, 'weekly limit');
      st.pausedNotDefault = acc.state().pick === 'login' && acc.pick() === null;
      acc.clear('login');
      acc.setPaused(id2, false);
      st.resumed = acc.pick('login') === id2 && acc.state().accounts.find(a => a.id === id2).paused === false;
      acc.clear('login');
      // early recovery (claude.ai "reset limits"): only a turn that STARTED after
      // the limit evidence clears the mark
      acc.markExhausted('login', t0 + 3600e3, 'weekly limit');
      const eAt = acc.exhaustedAt('login');
      st.proofOld = eAt >= t0 && acc.clearIfProven('login', eAt - 1) === false && acc.pick() === id2;
      st.proofNew = acc.clearIfProven('login', eAt + 1) === true && acc.pick() === 'login' && acc.exhaustedAt('login') === null;
      // a tab repeating its old 100 % reading must not re-mark the account
      const bf = require('./claudefeed.cjs')._becameFull;
      const w100 = { five_hour: { used_percentage: 40, resets_at: 1 }, seven_day: { used_percentage: 100, resets_at: 1791417600 } };
      st.tickFresh = bf(null, w100).length === 1 && bf({ seven_day: { used_percentage: 97 } }, w100)[0].resets_at === 1791417600;
      st.tickStale = bf(w100, w100).length === 0 && bf(w100, { seven_day: { used_percentage: 4 } }).length === 0;
      acc.move(id2, -1);
      st.moved = acc.state().accounts.map(a => a.id).join(',') === `${id2},login` && acc.pick() === id2;
      acc.move(id2, -1); // already first: no-op
      acc.move('login', -1);
      st.movedBack = acc.state().accounts.map(a => a.id).join(',') === `login,${id2}`;
      // "move all agents here": first in the order + a standing request; refused
      // for an account that is out
      const sw = acc.switchAll(id2);
      st.switchAll = sw.accounts[0].id === id2 && sw.switchAll && sw.switchAll.to === id2 && sw.switchAll.at >= t0 && sw.pick === id2;
      acc.markExhausted('login', Date.now() + 3600e3, 'weekly limit');
      let refused = false;
      try { acc.switchAll('login'); } catch { refused = true; }
      st.switchAllRefused = refused && acc.state().switchAll.to === id2;
      acc.clear('login');
      // retired when its account runs out, and by a manual reorder
      acc.markExhausted(id2, Date.now() + 3600e3, 'weekly limit');
      st.switchAllRetired = acc.state().switchAll === null;
      acc.clear(id2);
      acc.switchAll(id2);
      acc.move('login', -1);
      st.switchAllReorder = acc.state().switchAll === null && acc.state().accounts[0].id === 'login';
      st.switchAllTtl = (acc.switchAll(id2), acc.state(Date.now() + 13 * 3600e3).switchAll === null);
      acc.move('login', -1);
      acc.rename(id2, 'Work Max');
      acc.remove('login'); // cannot be removed
      st.renamed = acc.labelOf(id2) === 'Work Max' && acc.has('login');
      acc.setLimits(id2, { five_hour: { used_percentage: 42, resets_at: 1790693400 } });
      st.limits = acc.state().accounts[1].limits && acc.state().accounts[1].limits.five_hour.used_percentage === 42;
      check('accounts store (pick, exhaustion only extends, expiry, order/move, rename, limits)', Object.values(st).every(Boolean), JSON.stringify(st));

      // automatic order through the store: its own file (default on), pick and
      // state follow the ranking, "Move all here" refused while it is on
      {
        const au = {};
        const sNow = Math.floor(Date.now() / 1000);
        const loginOk = acc.state().accounts.find(a => a.id === 'login').available;
        au.offInFile = acc.readAuto() === false && JSON.parse(fs.readFileSync(acc._files().auto, 'utf8')).auto === false
          && !fs.readFileSync(acc._files().accounts, 'utf8').includes('"auto"');
        acc.setLimits(id2, { seven_day: { used_percentage: 18, resets_at: sNow + 120 } });
        au.offManual = acc.state().ranked.join() === `login,${id2}` && (!loginOk || acc.pick() === 'login');
        const sOn = acc.setAuto(true);
        au.on = sOn.auto === true && sOn.ranked[0] === id2 && acc.pick() === id2 && sOn.accounts.find(a => a.id === id2).weeklyResetAt === sNow + 120;
        let refused = false;
        try { acc.switchAll(id2); } catch { refused = true; }
        au.switchAllRefused = refused && acc.state().switchAll === null;
        acc.setLimits(id2, { seven_day: { used_percentage: 18, resets_at: sNow + 120 }, five_hour: { used_percentage: 97, resets_at: sNow + 3600 } });
        const sCap = acc.state();
        au.fiveCap = sCap.accounts.find(a => a.id === id2).blockedBy === '5h' && sCap.accounts.find(a => a.id === id2).room === false
          && (!loginOk || (sCap.ranked[0] === 'login' && acc.pick() === 'login'));
        fs.rmSync(acc._files().auto, { force: true });
        fs.rmSync(acc._files().auto + '.bak', { force: true });
        au.defaultOn = acc.readAuto() === true;
        acc.setAuto(false);
        check('accounts automatic order (own file, default on, pick follows rank, 5h cap, no Move all)', Object.values(au).every(Boolean), JSON.stringify(au));
      }

      // wrapper dry-run with an account file: login keeps --remote-control, a token
      // account gets none, a missing blob says so. The pty start clears a stale file.
      // (PowerShell on Windows, the zsh claude() on macOS)
      const r = (process.platform !== 'win32' && process.platform !== 'darwin') ? null : await new Promise((resolve) => {
        let buf = '';
        const termId = 'smokeacct';
        const stale = ptyhost.accountFileFor('smoke-acct', termId);
        fs.mkdirSync(path.dirname(stale), { recursive: true });
        fs.writeFileSync(stale, id2);
        const done = (ok, detail) => { clearTimeout(timer); ptyhost.onData(() => {}); ptyhost.kill(termId); resolve({ ok, detail }); };
        const timer = setTimeout(() => done(false, 'timeout: ' + buf.slice(-300)), 20000);
        const want = [`VSACCT[login]`, 'VSCLAUDE[--remote-control|WS · t1|--settings|S.json]',
          `VSACCT[${id2}|token]`, 'VSCLAUDE[--resume|abc|--settings|S.json]',
          'VSACCT[ghost-zz99|missing]', 'VSCLAUDE[--settings|S.json]'];
        ptyhost.onData((id, chunk) => {
          if (id !== termId) return;
          buf += chunk;
          const flat = buf.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r?\n/g, '');
          const got = [...flat.matchAll(/VS(?:ACCT|CLAUDE)\[[^\]]*\]/g)].map(m => m[0]);
          if (got.length < want.length) return;
          const ok = want.every((w, i) => got[i] === w);
          done(ok, ok ? `${got.length} lines` : 'got=' + JSON.stringify(got));
        });
        try { ptyhost.create(termId, U.BIN_ROOT, 220, 30, 'smoke-acct', { settingsPath: 'S.json', rcLabel: 'WS · t1' }); } catch (err) { done(false, 'spawn: ' + err.message); return; }
        const clearedOnCreate = !fs.existsSync(stale);
        if (!clearedOnCreate) { done(false, 'stale account file survived pty create'); return; }
        const setFile = ptyhost.setAccount(termId, 'login');
        const setOk = fs.readFileSync(setFile, 'utf8') === 'login' && setFile === stale;
        if (!setOk) { done(false, 'setAccount wrote ' + setFile); return; }
        if (process.platform === 'darwin') {
          const setTo = (v) => `printf %s '${v}' > "$VIBESPACE_ACCOUNT_FILE"`;
          setTimeout(() => ptyhost.write(termId, `export VIBESPACE_CLAUDE_DRYRUN=1; claude; ${setTo(id2)}; claude --resume abc; ${setTo('ghost-zz99')}; claude\r`), 1500);
        } else {
          const setTo = (v) => `Set-Content -NoNewline -LiteralPath $env:VIBESPACE_ACCOUNT_FILE -Value '${v}'`;
          setTimeout(() => ptyhost.write(termId, `$env:VIBESPACE_CLAUDE_DRYRUN=1; claude; ${setTo(id2)}; claude --resume abc; ${setTo('ghost-zz99')}; claude\r`), 900);
        }
      });
      if (r) check('pty `claude` wrapper per-account dry-run (login → RC, token → no RC, missing blob)', r.ok, r.detail);

      acc.remove(id2);
      check(`accounts remove deletes the token ${process.platform === 'darwin' ? 'Keychain item' : 'blob'}`, !acc.has(id2) && !fs.existsSync(blob)
        && (process.platform !== 'darwin' || !kc.exists(kc.tokenService(id2), kc.ACCOUNT, { maxAgeMs: 0 })));
    }

    // 25b. API endpoint accounts (z.ai GLM, …): lenient env parser, the whole env
    //      as one DPAPI blob, provider families + family-bound pick, no secret in
    //      state/log, login unusable without credentials, and the wrapper setting
    //      the vars for ONE call (a fake claude.cmd reports what it saw). Fake key.
    {
      const fakeKey = 'fake-' + 'SmokeEndpointKey_' + U.randId(16);
      const block = '{\n'
        + `  "ANTHROPIC_AUTH_TOKEN": "${fakeKey}",\r\n`
        + '  "ANTHROPIC_BASE_URL": "https://api.z.ai/api/anthropic",\n'
        + '  "ANCHROPIC_DEFAULT_HAIKU_MODEL": "glm-5.3-flash[1m]",\n'
        + '  "ANTHROPIC_DEFAULT_SONNET_MODEL": "glm-5.3-flash[1m]",\n'
        + '  "ANTHROPIC_DEFAULT_OPUS_MODEL": "glm-5.3[1m]",\n'
        + '  "CLAUDE_CODE_AUTO_COMPACT_WINDOW": "900000", // compact late\n'
        + '  "API_TIMEOUT_MS": 3000000,\n'
        + '  "CLAUDE_CODE_EFFORT_LEVEL": "max",\n'
        + '}';
      const p = acc._parseEndpointEnv(block);
      const kv = acc._parseEndpointEnv(`ANTHROPIC_BASE_URL=https://open.bigmodel.cn/api/anthropic\r\nANTHROPIC_API_KEY=${fakeKey}=x\n# comment\nAPI_TIMEOUT_MS="5"`);
      const noBase = acc._parseEndpointEnv(`{ "ANTHROPIC_AUTH_TOKEN": "${fakeKey}" }`);
      const pathKey = acc._parseEndpointEnv('ANTHROPIC_BASE_URL=https://x.io\nANTHROPIC_AUTH_TOKEN=k\nPATH=C:\\evil');
      const oauth = acc._parseEndpointEnv('"ANTHROPIC_BASE_URL": "https://x.io", "ANTHROPIC_AUTH_TOKEN": "k", "CLAUDE_CODE_OAUTH_TOKEN": "sk-ant-oat01-x"');
      const pe = {
        block: Boolean(p.ok && Object.keys(p.env).length === 8 && p.env.ANTHROPIC_DEFAULT_HAIKU_MODEL === 'glm-5.3-flash[1m]'
          && !('ANCHROPIC_DEFAULT_HAIKU_MODEL' in p.env) && p.env.API_TIMEOUT_MS === '3000000' && p.env.ANTHROPIC_AUTH_TOKEN === fakeKey),
        typoNote: Boolean(p.ok && p.notes.length === 1 && p.notes[0] === 'ANCHROPIC_DEFAULT_HAIKU_MODEL → ANTHROPIC_DEFAULT_HAIKU_MODEL'),
        keyValue: Boolean(kv.ok && kv.env.ANTHROPIC_API_KEY === fakeKey + '=x' && kv.env.API_TIMEOUT_MS === '5' && Object.keys(kv.env).length === 3),
        noBase: !noBase.ok && /ANTHROPIC_BASE_URL is missing/.test(noBase.error) && !noBase.error.includes(fakeKey),
        pathRejected: !pathKey.ok && /^PATH is not allowed/.test(pathKey.error),
        oauthRejected: !oauth.ok && /^CLAUDE_CODE_OAUTH_TOKEN is not allowed/.test(oauth.error),
      };
      check('accounts endpoint env parser (settings block + typo + trailing comma, KEY=VALUE, errors)', Object.values(pe).every(Boolean), JSON.stringify(pe));

      // darwin: the endpoint's Keychain item (base64) instead of the blob file
      const kcEnv = async (id) => { const b = id ? await kc.read(kc.endpointService(id)).catch(() => null) : null; return b ? Buffer.from(b, 'base64').toString('utf8') : ''; };
      const decrypt = (blobFile, id) => process.platform === 'darwin' ? kcEnv(id) : new Promise((resolve) => {
        const ps = `$blob = $env:VS_SMOKE_BLOB; ${acc.DECRYPT_PS}; [Console]::Out.Write($tok)`;
        require('node:child_process').execFile(acc._psExe(), ['-NoProfile', '-NonInteractive', '-Command', ps],
          { windowsHide: true, timeout: 20000, env: acc._psEnv({ VS_SMOKE_BLOB: blobFile }) }, (err, out) => resolve(String(out || '')));
      });
      const tokAdd = await acc.add('Smoke Max', 'sk-ant-oat01-' + 'SmokeFakeToken_' + U.randId(24) + '-y');
      const epAdd = await acc.addEndpoint('Smoke GLM', block);
      const tokId = tokAdd.ok ? (tokAdd.state.accounts.find(a => a.label === 'Smoke Max') || {}).id : null;
      const epId = epAdd.ok ? (epAdd.state.accounts.find(a => a.kind === 'endpoint') || {}).id : null;
      const epBlob = epId ? acc.blobPath(epId) : null;
      const epText = epBlob && fs.existsSync(epBlob) ? fs.readFileSync(epBlob, 'utf8') : '';
      const dec = epBlob ? await decrypt(epBlob, epId) : '';
      const logger = require('./logger.cjs');
      const logText = (() => {
        try { return fs.readdirSync(logger.logsDir()).map(f => fs.readFileSync(path.join(logger.logsDir(), f), 'utf8')).join('\n'); } catch { return ''; }
      })();
      const row = (acc.state().accounts.find(a => a.id === epId)) || {};
      const nz = acc._normalize({ accounts: { e1: { label: 'E', kind: 'endpoint', baseUrl: 'https://api.z.ai/api/anthropic', models: { opus: 'glm-5.3' } }, t1: { label: 'T', kind: 'odd' } } });
      const ep = {
        added: Boolean(tokId && epId && epAdd.notes && epAdd.notes.length === 1),
        roundtrip: dec === acc._envText(p.env) && dec.includes('ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic\n'),
        blobOpaque: process.platform === 'darwin'
          ? !fs.existsSync(epBlob || '') && kc.exists(kc.endpointService(epId), kc.ACCOUNT, { maxAgeMs: 0 })
          : epText.length > 100 && !epText.includes(fakeKey),
        noSecret: !JSON.stringify(acc.state()).includes(fakeKey) && !JSON.stringify(epAdd).includes(fakeKey)
          && !fs.readFileSync(path.join(U.dataRoot(), 'accounts.json'), 'utf8').includes(fakeKey) && !logText.includes(fakeKey),
        row: row.kind === 'endpoint' && row.family === 'endpoint:api.z.ai' && row.host === 'api.z.ai'
          && Boolean(row.models && row.models.opus === 'glm-5.3[1m]' && row.models.haiku === 'glm-5.3-flash[1m]') && row.available === true,
        families: acc.familyOf('login') === 'anthropic' && acc.familyOf(tokId) === 'anthropic' && acc.familyOf('ghost-zz99') === 'anthropic'
          && acc.familyOf(epId) === 'endpoint:api.z.ai',
        normalize: nz.accounts.e1.kind === 'endpoint' && nz.accounts.e1.baseUrl === 'https://api.z.ai/api/anthropic'
          && nz.accounts.e1.models.opus === 'glm-5.3' && nz.accounts.t1.kind === 'token',
      };
      kcCheck(`accounts endpoint add (${process.platform === 'darwin' ? 'Keychain' : 'DPAPI'} env blob round-trip, family, models, never the key in state/json/log)`, Object.values(ep).every(Boolean),
        JSON.stringify({ ...ep, roundtrip: ep.roundtrip ? 'ok' : 'MISMATCH' }));

      // provider presets: pick z.ai, paste only the key. Same store path as a
      // pasted block; label de-duplicated; model overrides applied. Fake keys.
      {
        const list = acc.presets();
        const z = list.find(x => x.id === 'zai') || {};
        const pr = {
          zai: z.name === 'z.ai (GLM)' && z.label === 'z.ai GLM' && typeof z.keyHint === 'string'
            && Boolean(z.models && z.models.opus === 'glm-5.4[1m]' && z.models.sonnet === 'glm-5.3-flash[1m]' && z.models.haiku === 'glm-5.3-flash[1m]'),
          noSecrets: !/AUTH_TOKEN|API_KEY|"env"|api\.z\.ai/.test(JSON.stringify(list)),
        };
        check('accounts presets() lists z.ai without env or secrets', Object.values(pr).every(Boolean), JSON.stringify(pr));

        const zKey = 'fake-' + 'SmokePresetKey_' + U.randId(20);
        const errOf = async (...args) => { const r = await acc.addPreset(...args); return r.ok ? null : r.error; };
        const pa = {};
        const sk = await errOf('zai', '', 'sk-ant-oat01-' + U.randId(30));
        pa.claudeTokenRejected = sk === "That's a Claude token: add it under Claude subscription";
        pa.emptyRejected = Boolean(await errOf('zai', '', '   '));
        pa.shortRejected = Boolean(await errOf('zai', '', 'abc123'));
        pa.spaceRejected = Boolean(await errOf('zai', '', zKey + ' x'));
        pa.badModelRejected = Boolean(await errOf('zai', '', zKey, { models: { opus: 'glm 5' } }));
        pa.unknownPreset = Boolean(await errOf('nope', '', zKey));
        const a1 = await acc.addPreset('zai', '', '  ' + zKey + '\n');
        const a2 = await acc.addPreset('zai', '  ', zKey, { models: { sonnet: 'glm-smoke-x', haiku: '' } });
        const r1 = a1.ok ? (acc.state().accounts.find(x => x.id === a1.id) || {}) : {};
        const r2 = a2.ok ? (acc.state().accounts.find(x => x.id === a2.id) || {}) : {};
        pa.added = Boolean(a1.ok && a2.ok);
        pa.labels = r1.label === 'z.ai GLM' && r2.label === 'z.ai GLM 2' && a2.label === 'z.ai GLM 2';
        pa.row = r1.kind === 'endpoint' && r1.family === 'endpoint:api.z.ai' && r1.baseUrl === 'https://api.z.ai/api/anthropic' && r1.preset === 'zai'
          && Boolean(r1.models && r1.models.opus === 'glm-5.4[1m]' && r1.models.sonnet === 'glm-5.3-flash[1m]' && r1.models.haiku === 'glm-5.3-flash[1m]');
        pa.override = Boolean(r2.models && r2.models.sonnet === 'glm-smoke-x' && r2.models.opus === 'glm-5.4[1m]' && r2.models.haiku === 'glm-5.3-flash[1m]');
        pa.pastedZaiIsPreset = (acc.state().accounts.find(x => x.id === epId) || {}).preset === 'zai'; // a pasted z.ai block is z.ai too
        const b2 = a2.ok ? acc.blobPath(a2.id) : null;
        const dec2 = b2 ? await decrypt(b2, a2.id) : '';
        pa.blob = dec2.includes(`ANTHROPIC_AUTH_TOKEN=${zKey}`) && dec2.includes('ANTHROPIC_DEFAULT_SONNET_MODEL=glm-smoke-x')
          && dec2.includes('ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic') && dec2.includes('CLAUDE_CODE_AUTO_COMPACT_WINDOW=900000')
          && dec2.includes('API_TIMEOUT_MS=3000000') && (process.platform === 'darwin' ? !fs.existsSync(b2) : !fs.readFileSync(b2, 'utf8').includes(zKey));
        const files = acc._files();
        const logNow = (() => {
          try { return fs.readdirSync(logger.logsDir()).map(f => fs.readFileSync(path.join(logger.logsDir(), f), 'utf8')).join('\n'); } catch { return ''; }
        })();
        pa.noKey = !JSON.stringify(acc.state()).includes(zKey) && !JSON.stringify([a1, a2]).includes(zKey)
          && !fs.readFileSync(files.accounts, 'utf8').includes(zKey) && !fs.readFileSync(files.endpoints, 'utf8').includes(zKey) && !logNow.includes(zKey);
        // a new agent's default is never the endpoint while a Claude account is
        // here, even with every Claude account out of usage (2026-12-12)
        {
          const claudeIds = acc.state().accounts.filter(x => x.family === 'anthropic').map(x => x.id);
          for (const cid of claudeIds) acc.markExhausted(cid, Date.now() + 3600e3, 'weekly limit');
          const st2 = acc.state();
          const claudeHere = st2.accounts.some(x => x.family === 'anthropic' && x.exhaustedUntil);
          const dp = acc.defaultPick();
          pa.noGlmDefault = !a1.ok || (claudeHere ? acc.familyOf(dp) === 'anthropic' && st2.pick === dp : true);
          for (const cid of claudeIds) acc.clear(cid);
        }
        if (a1.ok) acc.remove(a1.id);
        if (a2.ok) acc.remove(a2.id);
        pa.removed = !(a1.ok && acc.has(a1.id)) && !(a2.ok && acc.has(a2.id));
        kcCheck('accounts addPreset z.ai (key only, preset models + override, " 2" label, Claude/empty key rejected, key never stored in clear)',
          Object.values(pa).every(Boolean), JSON.stringify(pa));
      }

      if (tokId && epId) {
        const now = Date.now();
        const zai = 'endpoint:api.z.ai';
        const fp = {};
        fp.order = acc.state().accounts.map(a => a.id).join(',') === `login,${tokId},${epId}`;
        fp.anyFamily = acc.pick() === 'login' && acc.pick('login') === tokId;
        fp.endpointOnly = acc.pick(null, now, { family: zai }) === epId && acc.pick(epId, now, { family: zai }) === null;
        acc.markExhausted(tokId, now + 3600e3, 'weekly limit');
        // a Claude conversation never lands on the endpoint, even with every Claude account out
        fp.claudeOnly = acc.pick('login', Date.now(), { family: 'anthropic' }) === null && acc.pick('login') === epId;
        acc.clear(tokId);
        // only an endpoint, no Claude login on this PC: new agents start on the endpoint
        acc._setCredentialsPath(path.join(U.dataRoot(), 'no-such-home', '.credentials.json'));
        const sNo = acc.state();
        const loginRow = sNo.accounts.find(a => a.id === 'login');
        fp.notLoggedIn = loginRow.available === false && loginRow.note === 'not logged in' && acc.pick() === tokId;
        acc.markExhausted(tokId, Date.now() + 3600e3, 'weekly limit');
        // the only Claude account is out: the raw pick would be the endpoint, but a
        // new agent's default stays on Claude (never an endpoint by automatic choice)
        fp.friendCase = acc.pick() === epId && acc.state().pick === tokId;
        let refused = false;
        try { acc.switchAll('login'); } catch { refused = true; }
        fp.switchAllRefused = refused;
        acc.clear(tokId);
        acc._setCredentialsPath(credPin);
        fp.loggedInAgain = acc.pick() === 'login' && acc.state().accounts.find(a => a.id === 'login').available === true;
        check('accounts provider families (family-bound pick, no /login without credentials)', Object.values(fp).every(Boolean), JSON.stringify(fp));
        // a conversation's provider comes from its transcript's model when it has
        // replies: an old Claude conversation picked in an endpoint tab stays Claude's
        const tdir2 = path.join(U.dataRoot(), 'fam-tx');
        fs.mkdirSync(tdir2, { recursive: true });
        const txC = path.join(tdir2, 'c.jsonl');
        const txG = path.join(tdir2, 'g.jsonl');
        const txN = path.join(tdir2, 'n.jsonl');
        fs.writeFileSync(txC, ['{"type":"user","message":{}}', '{"type":"assistant","message":{"model":"<synthetic>"}}', '{"type":"assistant","message":{"model":"claude-opus-5-5"}}'].join('\n'));
        fs.writeFileSync(txG, ['{"type":"user"}', '{"type":"assistant","message":{"model":"glm-5.3"}}'].join('\n'));
        fs.writeFileSync(txN, '{"type":"user"}\n');
        const zf = 'endpoint:api.z.ai';
        const tf = {
          claudeInEndpointTab: acc.familyForNewSession(txC, zf) === 'anthropic',
          glmInClaudeTab: ['endpoint:unknown', zf].includes(acc.familyForNewSession(txG, 'anthropic')), // zf when a z.ai account with that model exists
          glmInEndpointTab: acc.familyForNewSession(txG, zf) === zf,
          freshTakesTab: acc.familyForNewSession(txN, zf) === zf && acc.familyForNewSession(null, 'anthropic') === 'anthropic',
        };
        // the registry survives a damaged file (.bak)
        acc.noteSessionFamily('famsmoke-1', zf);
        acc.noteSessionFamily('famsmoke-2', 'anthropic');
        fs.writeFileSync(acc._files().families, '\0\0\0');
        tf.registryBak = acc.sessionFamily('famsmoke-1') === zf || acc.sessionFamily('famsmoke-2') === 'anthropic';
        check('conversation provider from the transcript model; registry restored from .bak', Object.values(tf).every(Boolean), JSON.stringify(tf));
        try { fs.rmSync(tdir2, { recursive: true, force: true }); } catch {}

        // endpoint accounts live in their own file + blob name: a window on OLDER
        // main code (every non-login account → kind 'token', blob <id>.dpapi
        // read as an OAuth token) never sees one. An entry left in accounts.json
        // by the first 0.6.49 build is moved on read.
        {
          const files = acc._files();
          const oldNormalize = (raw) => { // the pre-0.6.49 rule, copied
            const out = {};
            for (const [id, a] of Object.entries((raw && raw.accounts) || {})) {
              if (!a || typeof a !== 'object' || id === 'login') continue;
              out[id] = { label: String(a.label || id), kind: 'token' };
            }
            return out;
          };
          const rawAcc = JSON.parse(fs.readFileSync(files.accounts, 'utf8'));
          const rawEps = JSON.parse(fs.readFileSync(files.endpoints, 'utf8'));
          const old = oldNormalize(rawAcc);
          const own = {
            notInAccountsJson: !(epId in rawAcc.accounts) && rawAcc.order.includes(epId),
            oldCodeBlind: !(epId in old) && (tokId in old),
            ownFile: Boolean(rawEps[epId] && rawEps[epId].baseUrl === 'https://api.z.ai/api/anthropic' && rawEps[epId].models.opus === 'glm-5.3[1m]')
              && !JSON.stringify(rawEps).includes(fakeKey) && !(tokId in rawEps),
            blobName: process.platform === 'darwin'
              ? acc._service(epId) === kc.endpointService(epId) && kc.exists(kc.endpointService(epId), kc.ACCOUNT, { maxAgeMs: 0 })
                && !kc.exists(kc.tokenService(epId), kc.ACCOUNT, { maxAgeMs: 0 })
              : epBlob === files.endpointBlob(epId) && fs.existsSync(epBlob) && !fs.existsSync(files.tokenBlob(epId)),
          };
          // the 0.6.49 blob-file migration exists on Windows only (no Mac build had it)
          if (process.platform === 'win32') {
            const legacy = JSON.parse(fs.readFileSync(files.accounts, 'utf8'));
            legacy.accounts.mig1 = { label: 'Mig', kind: 'endpoint', baseUrl: 'https://mig.example/api', models: { opus: 'm1' } };
            legacy.order.push('mig1');
            fs.writeFileSync(files.accounts, JSON.stringify(legacy, null, 2) + '\n');
            fs.writeFileSync(files.tokenBlob('mig1'), 'ab'.repeat(60));
            const migRow = acc.state().accounts.find(a => a.id === 'mig1') || {};
            const afterAcc = JSON.parse(fs.readFileSync(files.accounts, 'utf8'));
            const afterEps = JSON.parse(fs.readFileSync(files.endpoints, 'utf8'));
            own.migrated = migRow.kind === 'endpoint' && migRow.family === 'endpoint:mig.example' && migRow.available === true
              && !('mig1' in afterAcc.accounts) && afterAcc.order.includes('mig1') && Boolean(afterEps.mig1) && Boolean(afterEps[epId])
              && fs.existsSync(files.endpointBlob('mig1')) && !fs.existsSync(files.tokenBlob('mig1'));
            acc.remove('mig1');
            own.migRemoved = !acc.has('mig1') && !fs.existsSync(files.endpointBlob('mig1')) && !('mig1' in JSON.parse(fs.readFileSync(files.endpoints, 'utf8')));
          }
          check('endpoint accounts in their own file + blob name, invisible to older main code (+ migration)', Object.values(own).every(Boolean), JSON.stringify(own));
        }

        // the endpoint path: MAIN decrypts the env (endpointEnv) and writes the
        // tab's own claude settings (hooks + env); the wrapper only swaps its
        // --settings for that file and adds no --remote-control. It never
        // decrypts endpoint settings itself (Defender flagged that, 2026-10-07).
        const env2 = await acc.endpointEnv(epId).catch(() => null);
        const baseS = path.join(U.dataRoot(), 'smoke-hooks.json');
        fs.writeFileSync(baseS, JSON.stringify({ hooks: { Stop: [] }, statusLine: { type: 'command', command: 'x' } }));
        const epsFile = ptyhost.endpointSettingsFor('smoke-acct', 'smokeendpoint');
        let keptAtKill = null; // was the tab's settings file there just before kill()?
        const refuse = 'start claude without --settings';
        const r = (process.platform !== 'win32' && process.platform !== 'darwin') ? null : await new Promise((resolve) => {
          let buf = '';
          const termId = 'smokeendpoint';
          const done = (ok, detail) => { clearTimeout(timer); ptyhost.onData(() => {}); keptAtKill = fs.existsSync(epsFile); ptyhost.kill(termId); resolve({ ok, detail }); };
          const timer = setTimeout(() => done(false, 'timeout: ' + buf.slice(-300).split(fakeKey).join('<key>')), 25000);
          if (!env2 || env2.ANTHROPIC_AUTH_TOKEN !== fakeKey) { done(false, 'endpointEnv did not decrypt'); return; }
          try { ptyhost.create(termId, U.BIN_ROOT, 400, 30, 'smoke-acct', { settingsPath: baseS, rcLabel: 'WS · t1' }); } catch (err) { done(false, 'spawn: ' + err.message); return; }
          ptyhost.setAccount(termId, epId);
          const eps = ptyhost.writeEndpointSettings(termId, 'smoke-acct', baseS, env2);
          let written = null;
          try { written = JSON.parse(fs.readFileSync(eps, 'utf8')); } catch {}
          const fileOk = Boolean(written && written.env && written.env.ANTHROPIC_BASE_URL === 'https://api.z.ai/api/anthropic'
            && written.env.ANTHROPIC_AUTH_TOKEN === fakeKey && written.hooks && written.statusLine);
          const want = [`VSACCT[${epId}|endpoint]`, `VSCLAUDE[--settings|${eps}]`, `VSACCT[${epId}|endpoint]`, `VSCLAUDE[--resume|abc|--settings|${eps}]`];
          ptyhost.onData((id, chunk) => {
            if (id !== termId) return;
            buf += chunk;
            const flat = buf.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r?\n/g, '');
            const got = [...flat.matchAll(/VS(?:ACCT|CLAUDE)\[[^\]]*\]/g)].map(m => m[0]);
            if (got.length < want.length || !flat.includes(refuse)) return;
            // the third claude brought its own --settings: refused, nothing run
            const refused = flat.includes(`endpoint account '${epId}': ${refuse}`) && got.length === want.length;
            const ok = fileOk && refused && want.every((w, i) => got[i] === w) && !flat.includes(fakeKey);
            done(ok, ok ? `${got.length} lines + refusal` : 'fileOk=' + fileOk + ' refused=' + refused + ' got=' + JSON.stringify(got).split(fakeKey).join('<key>'));
          });
          // plain `claude`, the way claudeCommand types it (explicit hook
          // --settings), then one with someone else's --settings
          if (process.platform === 'darwin') setTimeout(() => ptyhost.write(termId, `export VIBESPACE_CLAUDE_DRYRUN=1; claude; claude --resume abc --settings '${baseS}'; claude --settings '/other.json'\r`), 1500);
          else setTimeout(() => ptyhost.write(termId, `$env:VIBESPACE_CLAUDE_DRYRUN=1; claude; claude --resume abc --settings '${baseS}'; claude --settings 'C:\\other.json'\r`), 900);
        });
        if (r) check('endpoint account: main writes the tab settings, wrapper swaps --settings, refuses a foreign --settings, no RC, no key in output', r.ok, r.detail);
        // kill() itself deletes the tab's settings file (it holds the key); its
        // onExit no longer knows the workspace. Main start clears an instance's
        // leftovers (no pty survives a restart), account files stay.
        const cdir = path.join(U.dataRoot(), 'instances', 'smoke-clean', 'accounts');
        fs.mkdirSync(cdir, { recursive: true });
        for (const f of ['t1.settings.json', 't2.settings.json.123.tmp', 't1.account']) fs.writeFileSync(path.join(cdir, f), 'x');
        const cleared = ptyhost.clearInstanceEndpointSettings('smoke-clean');
        const left = fs.readdirSync(cdir).join(',');
        check('pty kill removes the endpoint settings file; main start clears stale ones',
          (!r || (keptAtKill === true && !fs.existsSync(epsFile))) && cleared === 2 && left === 't1.account', JSON.stringify({ keptAtKill, gone: !fs.existsSync(epsFile), cleared, left }));
        // leaving the account deletes the file (it holds the key)
        const epsPath = ptyhost.endpointSettingsFor('smoke-acct', 'smokeendpoint');
        ptyhost.writeEndpointSettings('smokeendpoint', 'smoke-acct', null, { ANTHROPIC_BASE_URL: 'x' });
        ptyhost.clearEndpointSettings('smokeendpoint', 'smoke-acct');
        check('endpoint settings file removed when the tab leaves the account', !fs.existsSync(epsPath));
        try { fs.rmSync(baseS, { force: true }); } catch {}

        // accounts:setTerm's helper: never a silent /login fallback. Unknown ids
        // and endpoints whose settings can't be decrypted THROW; concurrent
        // callers share one decrypt.
        {
          const ft = {};
          const lg = await acc.forTerm('login');
          ft.login = lg.id === 'login' && lg.env === null && (await acc.forTerm(null)).id === 'login';
          ft.token = (await acc.forTerm(tokId)).env === null;
          let unk = null;
          try { await acc.forTerm('ghost-zz99'); } catch (e) { unk = e.message; }
          ft.unknownThrows = unk === 'that account no longer exists';
          acc._forgetEnv(epId);
          const sp0 = acc._decryptSpawns();
          const all = await Promise.all([acc.forTerm(epId), acc.forTerm(epId), acc.endpointEnv(epId)]).catch(() => null);
          ft.oneDecrypt = Boolean(all) && acc._decryptSpawns() - sp0 === 1 && all[0].env.ANTHROPIC_AUTH_TOKEN === fakeKey
            && all[2].ANTHROPIC_AUTH_TOKEN === fakeKey && all[0].env !== all[1].env;
          // the secret: the blob file (Windows) or the Keychain item (darwin)
          const epSvc = kc.endpointService(epId);
          const goodBlob = process.platform === 'darwin' ? await kc.read(epSvc) : fs.readFileSync(epBlob, 'utf8');
          const putSecret = (v) => (process.platform === 'darwin' ? kc.write(epSvc, v) : fs.writeFileSync(epBlob, v));
          await putSecret('ab'.repeat(64)); // damaged blob
          acc._forgetEnv(epId);
          let bad = null;
          try { await acc.forTerm(epId); } catch (e) { bad = e.message; }
          ft.undecryptableThrows = Boolean(bad && bad.startsWith('Smoke GLM: ') && /could not be decrypted/.test(bad));
          const sp1 = acc._decryptSpawns();
          try { await acc.forTerm(epId); } catch {}
          ft.failureNotCached = acc._decryptSpawns() - sp1 === 1;
          if (process.platform === 'darwin') kc.remove(epSvc); else fs.rmSync(epBlob, { force: true });
          let gone = null;
          try { await acc.forTerm(epId); } catch (e) { gone = e.message; }
          ft.missingThrows = Boolean(gone && /missing/.test(gone));
          await putSecret(goodBlob); // the remove check below needs it back
          check('accounts.forTerm (setTerm): unknown or undecryptable endpoint throws, one decrypt per id', Object.values(ft).every(Boolean),
            JSON.stringify(ft).split(fakeKey).join('<key>'));
        }
      }

      // conversation families: the first family a conversation ran on wins;
      // the file keeps the newest N
      {
        const files = acc._files();
        const sidA = 'aaaaaaaa-0000-4000-8000-000000000001';
        const reg = {};
        reg.firstWins = acc.noteSessionFamily(sidA, 'endpoint:api.z.ai') === 'endpoint:api.z.ai'
          && acc.noteSessionFamily(sidA, 'anthropic') === 'endpoint:api.z.ai' && acc.sessionFamily(sidA) === 'endpoint:api.z.ai';
        reg.unknown = acc.sessionFamily('bbbbbbbb-0000') === null && acc.sessionFamily('..\\x') === null
          && acc.sessionFamily('__proto__') === null && acc.noteSessionFamily('', 'anthropic') === null;
        acc._setFamiliesMax(5);
        for (let i = 0; i < 6; i++) acc.noteSessionFamily(`s-${i}`, 'anthropic');
        acc._setFamiliesMax(null);
        let onDisk = {};
        try { onDisk = JSON.parse(fs.readFileSync(files.families, 'utf8')); } catch {}
        reg.pruned = Object.keys(onDisk).join(',') === 's-1,s-2,s-3,s-4,s-5' && acc.sessionFamily(sidA) === null && acc.sessionFamily('s-5') === 'anthropic';
        check('conversation family registry (first family wins, oldest pruned)', Object.values(reg).every(Boolean), JSON.stringify(reg));
      }

      // the expanded wrapper must stay valid Windows PowerShell 5.1
      if (process.platform === 'win32') {
        const wf = path.join(U.dataRoot(), 'wrapper-smoke.ps1');
        fs.writeFileSync(wf, ptyhost._wrapper);
        const parsed = await new Promise((resolve) => {
          const ps = '$t = [IO.File]::ReadAllText($env:VS_SMOKE_PS); $e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput($t, [ref]$null, [ref]$e); '
            + "[Console]::Out.Write([string]$e.Count + '|' + (($e | ForEach-Object { $_.Message }) -join '; '))";
          require('node:child_process').execFile(acc._psExe(), ['-NoProfile', '-NonInteractive', '-Command', ps],
            { windowsHide: true, timeout: 20000, env: acc._psEnv({ VS_SMOKE_PS: wf }) }, (err, out) => resolve(String(out || (err && err.message) || '').trim()));
        });
        check('pty `claude` wrapper parses in Windows PowerShell 5.1', parsed === '0|', parsed);
        try { fs.rmSync(wf, { force: true }); } catch {}
      }
      // macOS: the zsh and bash claude() texts parse (the rc files get their own check in 23d)
      if (process.platform === 'darwin') {
        const bad = ['zsh', 'bash'].map((sh) => {
          const r = require('node:child_process').spawnSync(`/bin/${sh}`, ['-n'], { input: ptyhost._wrapperPosix[sh], encoding: 'utf8', timeout: 10000 });
          return r.status === 0 ? '' : `${sh}: ${(r.stderr || '').trim()}`;
        }).filter(Boolean);
        check('pty `claude` wrapper parses in zsh and bash', bad.length === 0, bad.join('; '));
      }

      if (tokId) acc.remove(tokId);
      if (epId) acc.remove(epId);
      kcCheck(`accounts remove deletes the endpoint ${process.platform === 'darwin' ? 'Keychain item' : 'blob'}`, !acc.has(epId) && !(epBlob && fs.existsSync(epBlob))
        && (process.platform !== 'darwin' || !epId || !kc.exists(kc.endpointService(epId), kc.ACCOUNT, { maxAgeMs: 0 })));
    }
    acc._setCredentialsPath(null);
    if (credPin) { try { fs.rmSync(credPin, { force: true }); } catch {} }

    // transcript fallback: the LAST api-error line, read from the tail only
    {
      const tdir = path.join(U.dataRoot(), 'tx-smoke');
      fs.mkdirSync(tdir, { recursive: true });
      const line = (o) => JSON.stringify(o) + '\n';
      const apiErr = (text, ts) => line({ type: 'assistant', timestamp: ts, message: { role: 'assistant', content: [{ type: 'text', text }] }, error: 'rate_limit', isApiErrorMessage: true, apiErrorStatus: 429 });
      const tf = path.join(tdir, 'a.jsonl');
      fs.writeFileSync(tf, line({ type: 'user', pad: 'x'.repeat(300 * 1024) })
        + apiErr('older error', '2026-10-01T09:00:00.000Z')
        + line({ type: 'user', message: { content: 'hi' } })
        + apiErr('You\'ve hit your weekly limit · resets Oct 5, 3pm (Europe/Berlin)', '2026-10-01T10:00:00.000Z')
        + line({ type: 'system', subtype: 'x' }));
      const nf = path.join(tdir, 'b.jsonl');
      fs.writeFileSync(nf, line({ type: 'user' }));
      const got = acc.lastApiErrorText(tf);
      const ok = got && got.error === 'rate_limit' && got.text.startsWith('You\'ve hit your weekly limit') && got.timestamp === Date.parse('2026-10-01T10:00:00.000Z')
        && acc.lastApiErrorText(nf) === null && acc.lastApiErrorText(path.join(tdir, 'missing.jsonl')) === null;
      check('accounts.lastApiErrorText (last api-error line, tail read)', Boolean(ok), JSON.stringify(got));
      try { fs.rmSync(tdir, { recursive: true, force: true }); } catch {}
    }

    // claude-exit wait: a PowerShell prompt (macOS: our precmd marker) after the call resolves 'prompt'; no
    // output and no claude under the shell resolves 'timeout'
    {
      const termId = 'smokewait';
      let w1 = null;
      let w2 = null;
      try {
        ptyhost.create(termId, U.BIN_ROOT, 120, 30);
        await new Promise(r => setTimeout(r, 1500));
        const p1 = ptyhost.waitClaudeExit(termId, 8000);
        ptyhost.write(termId, 'echo waited\r');
        w1 = await p1;
        // let the prompt finish redrawing: a late chunk would end the next wait as
        // 'prompt' instead of exercising the process scan (seen once under load)
        await new Promise(r => setTimeout(r, 2500));
        w2 = await ptyhost.waitClaudeExit(termId, 600);
      } catch (err) {
        w1 = w1 || { how: 'error: ' + err.message };
      }
      ptyhost.kill(termId);
      check('pty waitClaudeExit (prompt seen → prompt; idle, no claude → gone)', w1 && w1.how === 'prompt' && w2 && w2.how === 'gone',
        JSON.stringify({ w1, w2 }));
    }
  }

  // 25. internet outage (netwatch.cjs): failure classifier on real texts, the
  //     probe watcher's offline → 2 successes → online cycle, the feed's `net`
  //     state and the light it gives
  {
    const nw = require('./netwatch.cjs');
    const isNet = (error, text) => nw.isNetworkFailure({ error, transcriptText: text });
    const seen = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)";
    const yes = isNet('server_error', seen) && isNet('unknown', 'API Error: Connection error.') && isNet(null, 'TypeError: fetch failed')
      && isNet('server_error', 'getaddrinfo EAI_AGAIN api.anthropic.com') && isNet('server_error', 'connect ECONNREFUSED 127.0.0.1:443')
      && isNet('server_error', 'read ECONNRESET') && isNet('server_error', 'connect ETIMEDOUT 160.79.104.10:443') && isNet('server_error', 'connect ENETUNREACH')
      // seen live from claude 2.1.295 (-p, base URL refused / API_TIMEOUT_MS hit)
      && isNet('server_error', 'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)')
      && isNet('server_error', 'Request timed out');
    const no = !isNet('rate_limit', "You've hit your weekly limit · resets Oct 12, 3pm")
      && !isNet('server_error', 'API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}')
      && !isNet('overloaded_error', 'API Error: Connection error.') && !isNet('server_error', 'API Error: 529 Overloaded')
      && !isNet('authentication_failed', 'API Error: 401 network') && !isNet('server_error', 'API Error: 401 {"error":{"message":"OAuth token has expired"}}')
      && !isNet('server_error', '') && !isNet('server_error', null);
    const sure = nw.unambiguous(seen) && nw.unambiguous('getaddrinfo ENOTFOUND api.anthropic.com') && !nw.unambiguous('API Error: Connection error.') && !nw.unambiguous('read ECONNRESET') && !nw.unambiguous('Request timed out')
      && !nw.unambiguous('API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)');
    const prev = process.env.VIBESPACE_NET_PROBE;
    delete process.env.VIBESPACE_NET_PROBE;
    const tA = nw.targetFor(null), tZ = nw.targetFor('https://api.z.ai/api/anthropic'), tH = nw.targetFor('http://10.0.0.5:8080/x');
    process.env.VIBESPACE_NET_PROBE = '127.0.0.1:5999';
    const tO = nw.targetFor('https://api.z.ai/api/anthropic');
    if (prev === undefined) delete process.env.VIBESPACE_NET_PROBE; else process.env.VIBESPACE_NET_PROBE = prev;
    const targetsOk = tA.key === 'api.anthropic.com:443' && tZ.key === 'api.z.ai:443' && tH.key === '10.0.0.5:8080' && tO.key === '127.0.0.1:5999';
    check('net: outage classifier (real texts) + probe targets', yes && no && sure && targetsOk, JSON.stringify({ yes, no, sure, targetsOk }));

    // watcher: fake probe, short timing
    nw._reset();
    nw._setTiming({ offlineMs: 30, confirmMs: 10 });
    let up = false;
    const events = [];
    nw._setProbe(async () => ({ ok: up, why: up ? '' : 'ENOTFOUND', ms: 1 }));
    nw.onChange((ev) => events.push(ev.kind + (ev.waiters ? ':' + ev.waiters.join(',') : '')));
    const tgt = nw.parseTarget('api.example.test:443');
    nw.wait('n1', tgt);
    nw.wait('n2', tgt);
    const off = nw.status();
    await new Promise(r => setTimeout(r, 120)); // several failed probes: still offline
    const stillOff = nw.status().offline;
    up = true;
    await new Promise(r => setTimeout(r, 150));
    const onAfter = nw.status();
    nw.wait('n3', tgt);
    nw.release('n3'); // nothing waits: probing stops, the target is forgotten
    const idle = nw.status();
    nw._reset();
    nw._setProbe(null);
    nw._setTiming({ offlineMs: 15000, confirmMs: 3000 });
    nw.onChange(() => {});
    check('net: watcher offline → probes → online after 2 successes → stops when nothing waits',
      off.offline && off.targets[0].waiting === 2 && stillOff && !onAfter.offline
      && JSON.stringify(events) === JSON.stringify(['offline', 'online:n1,n2', 'offline', 'idle']) && !idle.offline,
      JSON.stringify({ events, off: off.offline, stillOff, on: !onAfter.offline }));

    // real probe: a listening local port answers, a closed one doesn't
    const http = require('node:http');
    const srv = http.createServer((q, s) => s.end());
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    const pOk = await nw.probeOnce(nw.parseTarget(`127.0.0.1:${port}`), 2000);
    await new Promise(r => srv.close(r));
    const pBad = await nw.probeOnce(nw.parseTarget(`127.0.0.1:${port}`), 2000);
    check('net: probe = DNS + TCP connect (open port ok, closed port fails)', pOk.ok && !pBad.ok, JSON.stringify({ pOk, pBad }));

    // feed state: `net` rides on the snapshot, a prompt / Stop clears it;
    // the light says "waiting for the internet", not failed
    const feed = require('./claudefeed.cjs');
    let s = feed.reduce(null, 'hook', 'StopFailure', { error: 'server_error' }, 5);
    s = { ...s, net: { since: 1, failedAt: 5, tries: 0, target: 'api.anthropic.com:443' } };
    const txt = feed.attentionText(s);
    const cleared = feed.reduce(s, 'hook', 'UserPromptSubmit', {}, 6).net === null && feed.reduce(s, 'hook', 'Stop', {}, 6).net === null;
    const fu = await import(require('node:url').pathToFileURL(path.join(U.ROOT, 'renderer', 'workspace', 'ui', 'feedui.js')).href);
    const light = fu.lightDetail({ ...s, reason: txt }, 'working');
    const plain = fu.lightDetail({ ...s, net: null, reason: 'turn failed: server error' }, 'working');
    check('net: feed state + light (dashed "waiting for the internet", not failed)',
      /internet/.test(txt) && cleared && light.cls === 'net' && /continues automatically/.test(light.title) && plain.cls === 'failed',
      JSON.stringify({ txt, cleared, light, plain: plain.cls }));

    // 25b. a SUBAGENT's failure (agent_id; real body shape + text, 2026-10-10)
    //      is never the tab's: no feed.failure (= no toast, no ✕), the main
    //      turn stays open, the agent leaves the background list. Offline text
    //      → 'net' (wait), ambiguous/none → probe, other errors → no wait.
    const subBody = { session_id: 's1', transcript_path: 'C:\\x\\s1.jsonl', cwd: 'C:\\x', prompt_id: 'p', agent_id: 'a6f083dd57828c487', agent_type: 'builder-opus', effort: 'high', hook_event_name: 'StopFailure', error: 'server_error', last_assistant_message: '' };
    let m = feed.reduce(null, 'hook', 'UserPromptSubmit', { prompt: 'go' }, 10);
    m = { ...m, nowDoing: { tool: 'Bash', detail: 'x' }, background: [{ id: 'a6f083dd57828c487', type: 'subagent', status: 'running' }, { id: 'b2', type: 'shell', status: 'running' }] };
    const afterSub = feed.reduce(m, 'hook', 'StopFailure', subBody, 11);
    const subQuiet = !afterSub.failure && afterSub.turnOpen === true && afterSub.nowDoing && afterSub.background.length === 1
      && afterSub.background[0].id === 'b2' && feed.attentionText(afterSub) === null;
    const vNet = nw.subagentVerdict('server_error', seen);
    const vProbe = nw.subagentVerdict('server_error', 'API Error: Connection error.');
    const vNone = nw.subagentVerdict('server_error', '');
    const vOther = nw.subagentVerdict('server_error', 'API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}');
    const vRate = nw.subagentVerdict('rate_limit', "You've hit your weekly limit");
    const verdicts = vNet === 'net' && vProbe === 'probe' && vNone === 'probe' && vOther === 'other' && vRate === 'other';
    // a subagent-outage wait survives claude waking itself, not the user / a normal Stop
    const w = { ...afterSub, turnOpen: false, net: { since: 1, failedAt: 11, kind: 'subagent', target: 't' } };
    const keepsOnWake = feed.reduce(w, 'hook', 'UserPromptSubmit', { prompt: '<task-notification>\n<task-id>a6f</task-id>\n<status>failed</status>' }, 12).net !== null;
    const userClears = feed.reduce(w, 'hook', 'UserPromptSubmit', { prompt: 'hi' }, 12).net === null && feed.reduce(w, 'hook', 'Stop', {}, 12).net === null;
    const mainWakeClears = feed.reduce({ ...w, net: { ...w.net, kind: undefined } }, 'hook', 'UserPromptSubmit', { prompt: '<task-notification>x' }, 12).net === null;
    check('net: subagent failure → no feed failure/toast, turn stays open; verdicts (offline text = wait, none = probe, other = no wait); wake keeps the wait',
      subQuiet && verdicts && keepsOnWake && userClears && mainWakeClears,
      JSON.stringify({ subQuiet, vNet, vProbe, vNone, vOther, vRate, keepsOnWake, userClears, mainWakeClears }));

    // 25c. the subagent's own transcript, next to the conversation's
    const sess = require('./sessions.cjs');
    const mainT = path.join('C:\\Users\\u\\.claude\\projects\\D--Repo', '415b8132-a884-45a7-ae4e-42a2dd05a039.jsonl');
    const want = path.join('C:\\Users\\u\\.claude\\projects\\D--Repo', '415b8132-a884-45a7-ae4e-42a2dd05a039', 'subagents', 'agent-a6f083dd57828c487.jsonl');
    const pMain = sess.subagentTranscriptPath(mainT, 'a6f083dd57828c487');
    const pSelf = sess.subagentTranscriptPath(want, 'a6f083dd57828c487');
    const pBadIds = [sess.subagentTranscriptPath(mainT, '..\\..\\evil'), sess.subagentTranscriptPath(mainT, ''), sess.subagentTranscriptPath(null, 'a1'),
      sess.subagentTranscriptPath(path.join('C:\\x', 'agent-other.jsonl'), 'a1'), sess.subagentTranscriptPath('C:\\x\\s1.txt', 'a1')];
    // and the real error line is found there (accounts.lastApiErrorText on a written copy)
    const subDir = path.join(U.dataRoot(), 'smoke-subagent', 's1', 'subagents');
    fs.mkdirSync(subDir, { recursive: true });
    const subFile = path.join(subDir, 'agent-a6f083dd57828c487.jsonl');
    fs.writeFileSync(subFile, JSON.stringify({ isSidechain: true, agentId: 'a6f083dd57828c487', type: 'assistant', timestamp: '2026-10-10T10:19:16.994Z', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: seen }] }, error: 'server_error', isApiErrorMessage: true }) + '\n');
    const found = sess.subagentTranscriptPath(path.join(U.dataRoot(), 'smoke-subagent', 's1.jsonl'), 'a6f083dd57828c487');
    const txSub = found === subFile ? require('./accounts.cjs').lastApiErrorText(found) : null;
    check('net: subagent transcript = <session>/subagents/agent-<agent_id>.jsonl (+ its API error line)',
      pMain === want && pSelf === want && pBadIds.every(x => x === null) && txSub && txSub.error === 'server_error' && txSub.text === seen
      && nw.subagentVerdict(txSub.error, txSub.text) === 'net',
      JSON.stringify({ pMain, pSelf, pBadIds, found, txSub }));
  }

  // 8. pty echo (powershell; the login zsh on macOS)
  const echo = await ptyEchoTest();
  check(process.platform === 'darwin' ? 'pty spawn + echo (zsh)' : 'pty spawn + echo (powershell)', echo.ok, echo.detail);

  // 9. pty ring buffer + list (Layer 2: reloads must not kill agents)
  const ring = await ptyBufferTest();
  check('pty ring buffer + list lifecycle', ring.ok, ring.detail);
  check('pty busyNow guard signal (Layer 3)', ring.busyNow === true && ring.busyFuture === false && ring.busyAfterKill === false,
    `now=${ring.busyNow} future=${ring.busyFuture} afterKill=${ring.busyAfterKill}`);
  check('pty output that answers input is not own work (mouse-move redraws, echoes)', ring.reacted === true, `reacted=${ring.reacted}`);

  // 9b. tab close kills hidden grandchildren (orphaned MCP servers) + id reuse
  if (process.platform === 'win32') {
    const tree = await ptyTreeKillTest();
    check('pty kill takes hidden grandchildren (MCP servers) down, per tab', tree.ok, tree.detail);
  }
  if (process.platform === 'darwin') {
    const tree = await ptyTreeKillTestDarwin();
    check('pty kill takes the whole tree down (TERM-ignoring child, orphan in the group), per tab', tree.ok, tree.detail);
  }
  const recreate = await ptyRecreateTest();
  check('pty re-create on a live id survives the old pty exit', recreate.ok, recreate.detail);

  // ICNS container (pure; the bundle icon for macOS packaging, scripts/make-icns.cjs)
  {
    const pngs = new Map(ico.ICNS_TYPES.map(([, size]) => [size, Buffer.from(`png${size}`)]));
    const icns = ico.buildIcns(pngs);
    let at = 8;
    const types = [];
    while (at + 8 <= icns.length) {
      const len = icns.readUInt32BE(at + 4);
      types.push(icns.toString('ascii', at, at + 4));
      if (len < 8) break;
      at += len;
    }
    check('icns container: header, total length, one chunk per type',
      icns.toString('ascii', 0, 4) === 'icns' && icns.readUInt32BE(4) === icns.length && at === icns.length
      && types.join(',') === ico.ICNS_TYPES.map(([t]) => t).join(','), types.join(','));
  }

  // macOS app identity: Dock icon PNG from a logo (never .ico), app.dock, the
  // Windows-only shortcut/registry entry points answer "not supported"
  if (process.platform === 'darwin') {
    const { app, nativeImage } = require('electron');
    const sharpMac = require('sharp');
    const logo = path.join(U.dataRoot(), 'smoke-mac-logo.png');
    await sharpMac({ create: { width: 300, height: 200, channels: 4, background: { r: 30, g: 160, b: 90, alpha: 1 } } }).png().toFile(logo);
    const wsMac = await workspaces.create({ name: 'Smoke Mac', repoPath: require('node:os').tmpdir(), logoPath: logo });
    const meta = await sharpMac(wsMac.iconPath).metadata().catch(() => ({}));
    const img = nativeImage.createFromPath(wsMac.iconPath);
    check('mac: workspace icon is a 1024 px PNG nativeImage can read',
      wsMac.iconPath.endsWith('.png') && meta.format === 'png' && meta.width === 1024 && meta.height === 1024 && !img.isEmpty(),
      `${path.basename(wsMac.iconPath)} ${meta.format} ${meta.width}x${meta.height} empty=${img.isEmpty()}`);
    const upd = await workspaces.updateLogo(wsMac.id, logo, 4_000_000);
    check('mac: logo change gets a new versioned .png', upd.iconPath !== wsMac.iconPath && upd.iconPath.endsWith('.png') && fs.existsSync(upd.iconPath), path.basename(upd.iconPath));
    const icoLogo = path.join(U.dataRoot(), 'smoke-mac-logo.ico');
    await ico.buildIcoFromImage(logo, icoLogo);
    let fromIco = null;
    try { fromIco = await workspaces.updateLogo(wsMac.id, icoLogo, 5_000_000); } catch (e) { fromIco = { error: e.message }; }
    check('mac: an .ico logo becomes a PNG icon (sharp can\'t read .ico)', Boolean(fromIco && fromIco.iconPath && fromIco.iconPath.endsWith('.png') && fs.existsSync(fromIco.iconPath)), JSON.stringify(fromIco && (fromIco.error || path.basename(fromIco.iconPath))));
    let dockErr = null;
    try { app.dock.setIcon(upd.iconPath); app.dock.setBadge('•'); app.dock.setBadge(''); } catch (e) { dockErr = e.message; }
    check('mac: app.dock.setIcon / setBadge do not throw', dockErr === null, dockErr || 'ok');
    const shortcutsMod = require('./shortcuts.cjs');
    const cm = require('./contextmenu.cjs');
    let sc = null;
    try {
      sc = await shortcutsMod.create({ workspace: wsMac, targetPath: process.execPath, targetArgs: '', workingDir: U.BIN_ROOT });
    } catch (e) { sc = { threw: e.message }; }
    const lsc = await shortcutsMod.createLauncherShortcut({ targetPath: process.execPath, workingDir: U.BIN_ROOT }).catch(e => ({ threw: e.message }));
    const quiet = shortcutsMod.removeJunkElectronLinks(process.execPath).length === 0 && (await shortcutsMod.ensureStartMenu({ workspace: wsMac })) === false
      && (await shortcutsMod.refreshIcons({ workspace: wsMac })) === true;
    shortcutsMod.removeShortcuts(wsMac);
    check('mac: shortcut + right-click menu entry points answer "not supported" (no throw)',
      sc && sc.unsupported === true && sc.ok === false && lsc && lsc.unsupported === true && quiet
      && cm.isInstalled() === false && cm.install({ targetPath: process.execPath, rootDir: U.BIN_ROOT }) === false && cm.uninstall() === true,
      JSON.stringify({ sc, lsc, quiet }));
    workspaces.remove(wsMac.id);
  }

  // packaged self-update (main/appupdate.cjs): pure parts everywhere, a local
  // feed + download everywhere, an end-to-end bundle swap on darwin
  try {
    await require('./smoke-appupdate.cjs')(check);
  } catch (e) {
    check('app update: smoke block ran', false, 'threw: ' + (e && e.stack ? e.stack : e));
  }

  // macOS: a REAL workspace window (renderer + preload + one plain terminal),
  // captured with webContents.capturePage (no Screen Recording permission
  // needed) to VIBESPACE_SMOKE_SHOT (CI artifact) or the smoke home
  if (process.platform === 'darwin' && typeof hooks.openWorkspaceWindow === 'function') {
    const os = require('node:os');
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-smoke-win-'));
    fs.writeFileSync(path.join(repo, 'README.md'), '# VibeSpace smoke\n\nA throwaway repo for the macOS window test.\n');
    const wsWin = await workspaces.create({ name: 'Smoke Window', repoPath: repo });
    U.ensureDir(path.join(U.dataRoot(), 'instances', wsWin.id));
    U.writeJsonAtomic(path.join(U.dataRoot(), 'instances', wsWin.id, 'state.json'), {
      terminals: [{ termId: 'smokewin1', name: 'shell', cwd: repo, isClaude: false, claudeSessionId: null }],
      autoResume: false,
    });
    const out = process.env.VIBESPACE_SMOKE_SHOT || path.join(U.dataRoot(), 'smoke-window.png');
    let detail = '';
    let ok = false;
    try {
      if (typeof hooks.restorePtyData === 'function') hooks.restorePtyData(); // the pty tests above replaced it
      const win = hooks.openWorkspaceWindow(wsWin);
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 20000);
        win.webContents.once('did-finish-load', () => { clearTimeout(t); resolve(); });
      });
      win.show();
      await new Promise(r => setTimeout(r, 5000)); // terminal spawned + painted
      let png = null;
      for (let i = 0; i < 5 && !png; i++) {
        if (i) await new Promise(r => setTimeout(r, 800));
        try {
          const buf = (await win.webContents.capturePage()).toPNG();
          if (buf.length > 1000) png = buf;
        } catch (e) { detail = e.message; }
      }
      if (png) {
        U.ensureDir(path.dirname(out));
        fs.writeFileSync(out, png);
        ok = true;
        detail = `${out} (${png.length} bytes)`;
        console.log('SCREENSHOT_SAVED: ' + out);
      } else {
        detail = 'capturePage never produced pixels' + (detail ? ': ' + detail : '');
      }
    } catch (e) {
      detail = 'threw: ' + (e && e.message ? e.message : e);
    }
    check('mac: workspace window opens and captures a screenshot', ok, detail);
  }

  const failed = results.filter(r => !r.ok);
  const skipped = results.filter(r => r.ok && /^skipped\b/.test(r.detail || '')).length;
  console.log(`\nSMOKE RESULT: ${results.length - failed.length}/${results.length} passed${skipped ? ` (${skipped} of them skipped on ${process.platform})` : ''}`);
  return failed.length === 0;
}

module.exports = runSmoke;
