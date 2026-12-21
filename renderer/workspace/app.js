import { $, toast, debounce, confirmBox, isMac, modKey, osLabels, installEditMenu, keyLetter } from './ui/common.js';
import * as tree from './ui/tree.js';
import * as viewer from './ui/viewer.js';
import * as terms from './ui/terms.js';
import * as finder from './ui/finder.js';
import * as diffpane from './ui/diff.js';
import * as search from './ui/search.js';
import { ago } from './ui/history.js';
import * as prefs from './ui/prefs.js';
import { applyTheme } from './ui/themes.js';
import * as limits from './ui/limits.js';
import * as netchip from './ui/netchip.js';
import { pickLogo } from './ui/logopick.js';
import * as appupdate from './ui/appupdate.js';
import * as gitupdate from './ui/gitupdate.js';
import * as inbox from './ui/inbox.js';

const wsId = new URLSearchParams(location.search).get('id');
let ws = null;
let state = {};

function persistNow() {
  if (!ws) return Promise.resolve(false);
  const termsRect = $('#terms-pane').getBoundingClientRect();
  return vs.saveState(wsId, {
    terminals: terms.snapshot(),
    parked: terms.parkedSnapshot() || state.parked || [], // before terms.init: the saved shelf as is
    cloud: terms.cloudSnapshot() || state.cloud || [], // cloud sessions (+ ▾ → Cloud sessions), same rule
    activeTerm: terms.activeTermId(),
    autoResume: $('#auto-resume').checked,
    phoneRemote: $('#phone-remote').checked,
    wtSetup: $('#wt-setup').value.trim(),
    wtCopyEnv: $('#wt-copy-env').checked,
    gitFetch: $('#git-fetch').checked,
    hideTaskbar: $('#hide-taskbar').checked, // main/traymode.cjs (Windows)
    theme: state.theme || 'vibespace',
    termPosition: state.termPosition || 'bottom',
    treeWidth: $('#tree-pane').getBoundingClientRect().width,
    expandedFolders: tree.expandedPaths(),
    sideView,
    termHeight: Math.round(termsRect.height),
    termWidth: Math.round(termsRect.width),
    viewer: viewer.snapshot(),
  });
}
const persist = debounce(persistNow, 350);

// ---------- terminal dock position: bottom <-> right ----------
function layoutTitle() {
  return state.termPosition === 'right'
    ? 'Terminals are on the right — click to move them to the bottom'
    : 'Terminals are at the bottom — click to move them to the right side';
}
function applyTermPosition() {
  const right = state.termPosition === 'right';
  $('#body').classList.toggle('terms-right', right);
  const pane = $('#terms-pane');
  const size = right ? (state.termWidth || 560) : (state.termHeight || 380);
  pane.style.flexBasis = size + 'px';
  $('#btn-layout').title = layoutTitle();
  requestAnimationFrame(() => terms.refitActive());
}

function wireLayoutToggle() {
  // lives inside the ⚙ Preferences modal now (same element id, same behavior)
  $('#btn-layout').onclick = () => {
    state.termPosition = state.termPosition === 'right' ? 'bottom' : 'right';
    applyTermPosition();
    persistNow();
    $('#btn-layout').title = layoutTitle();
  };

  // swap this workspace's logo from inside the window (was launcher-only; the
  // window reloads onto the new icon — agents survive and re-attach).
  // The topbar logo image is the natural click target; the 🏷 button labels it.
  const changeLogo = async () => {
    const file = await pickLogo(); // images found in the repo, or Browse… (ui/logopick.js)
    if (!file) return;
    try {
      await vs.updateLogo(wsId, file);
      // on success the window reloads with the new icon — no toast needed
    } catch (e) {
      toast('Logo update failed: ' + (e.message || e), 'err');
    }
  };
  const logoImg = $('#ws-logo');
  logoImg.title = isMac()
    ? 'Change this workspace’s logo (pick an image from the repo or browse). The window and Dock icon update right away.'
    : 'Change this workspace’s logo (pick an image from the repo or browse). The window and taskbar icon update right away.';
  logoImg.onclick = changeLogo;

  // drop an image ON the logo to set it (drag a png from the desktop → logo)
  logoImg.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    logoImg.style.outline = '2px solid var(--accent)';
  });
  logoImg.addEventListener('dragleave', () => { logoImg.style.outline = ''; });
  logoImg.addEventListener('drop', async (e) => {
    e.preventDefault();
    logoImg.style.outline = '';
    const f = e.dataTransfer.files[0];
    if (!f) return;
    const p = vs.dropPath(f);
    if (!p) return;
    try { await vs.updateLogo(wsId, p); } catch (err) { toast('Logo update failed: ' + (err.message || err), 'err'); }
  });

  // ↻ restart onto new VibeSpace code: the button only exists after main detects a
  // source-tree change; restarting relaunches this window and all conversations
  // auto-resume (busy agents get interrupted — the confirm says so)
  const restartBtn = $('#btn-app-restart');
  // ONE restart flow for every entry point: the top-bar ↻ (new VibeSpace code
  // and/or a new Claude Code on disk) and Preferences → "Restart this workspace".
  // Asks only when it would interrupt someone: idle agents → restart at once.
  const restartWorkspace = async (question, btn) => {
    persistNow(); // main needs fresh tab names/ids to answer who is busy
    const r = await vs.ptyBusy(wsId).catch(() => null);
    const names = (r && r.names) || [];
    if (names.length) {
      const msg = `${question}\n\n${names.join(', ')} ${names.length > 1 ? 'are' : 'is'} working right now — ${names.length > 1 ? 'they' : 'it'} will be interrupted and resumed on restart.`;
      if (!(await confirmBox(msg, { ok: 'Restart anyway' }))) return;
    }
    btn.disabled = true;
    try { await vs.appRestart(); } catch { btn.disabled = false; }
  };

  // why the ↻ is showing. Claude Code updates itself in the background, so a
  // "new Claude" here means it's ALREADY on disk — restarting the agents is all
  // that's left, and the app restart does exactly that (0.6.32 merged the old
  // ⟳ "Update & Restart All" into this button).
  // A newer VibeSpace RELEASE (packaged builds, main/appupdate.cjs) takes the
  // same button: "↻ Update to <v>" in the accent colour; the update restarts
  // every window anyway, so it covers the other two reasons too.
  const why = { code: false, claude: null, app: null };
  const paintRestart = () => {
    const show = why.code || Boolean(why.claude) || Boolean(why.app);
    restartBtn.classList.toggle('hidden', !show);
    restartBtn.classList.toggle('accent', Boolean(why.app));
    if (!show) return;
    if (why.app) {
      restartBtn.textContent = appupdate.label(why.app);
      restartBtn.title = appupdate.tooltip(why.app);
      restartBtn.disabled = Boolean(why.app.busy);
      restartBtn.dataset.appUpdate = '1';
      return;
    }
    if (restartBtn.dataset.appUpdate) { delete restartBtn.dataset.appUpdate; restartBtn.disabled = false; }
    restartBtn.textContent = why.code && why.claude ? '↻ Restart · updates ready'
      : why.claude ? `↻ Restart · Claude ${why.claude}`
      : '↻ Restart VibeSpace';
    restartBtn.title = [
      why.code ? 'VibeSpace code changed on disk.' : '',
      why.claude ? `Claude Code ${why.claude} is installed — these agents still run the old version.` : '',
      'Restart this workspace: every agent conversation resumes on the new version.',
    ].filter(Boolean).join('\n');
  };
  const question = () => (why.code && why.claude ? 'Restart to pick up the new VibeSpace code and Claude Code?'
    : why.claude ? `Restart all agents onto Claude Code ${why.claude}?`
    : 'Restart VibeSpace to pick up the new code?');
  restartBtn.onclick = () => {
    if (!why.app) return restartWorkspace(question(), restartBtn);
    appupdate.run(async () => {
      persistNow(); // main needs fresh tab names/ids to answer who is busy
      const r = await vs.ptyBusy(wsId).catch(() => null);
      return (r && r.names) || [];
    });
  };
  restartBtn.oncontextmenu = (e) => { if (why.app) { e.preventDefault(); appupdate.openNotes(); } };
  appupdate.watch((v) => {
    why.app = v && v.enabled && v.update ? v : null;
    paintRestart();
  });
  $('#btn-restart-ws').onclick = () => restartWorkspace('Restart this workspace window?', $('#btn-restart-ws'));
  // launcher "↻ Restart all": the launcher already asked about busy agents
  vs.onRestartAll(() => { persistNow(); vs.appRestart({ quiet: true }).catch(() => {}); });
  vs.onAppUpdateAvailable(() => {
    why.code = true;
    paintRestart();
    toast('New VibeSpace code detected — click ↻ Restart when ready', 'ok');
  });
  vs.onUpdaterState((s) => {
    why.claude = s && s.available && s.diskVersion ? String(s.diskVersion).replace(/\s*\(.*\)$/, '') : null;
    paintRestart();
  });
  document.addEventListener('keydown', (e) => {
    if (modKey(e) && e.shiftKey && keyLetter(e) === 'd') {
      e.preventDefault();
      vs.copyDiagnostics(wsId).then(() =>
        toast('Diagnostics copied — paste it to your agent when reporting an issue', 'ok'));
    }
    if (modKey(e) && e.shiftKey && keyLetter(e) === 'u') {
      e.preventDefault();
      if (!terms.jumpToAttention()) toast('No agent needs attention right now', '');
    }
  });
}

function wireSplitters() {
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const dragStart = { treeW: 0, termW: 0, termH: 0 };

  // tree | content
  makeSplitter(
    $('#split-v'),
    () => { dragStart.treeW = $('#tree-pane').getBoundingClientRect().width; },
    (dx) => { $('#tree-pane').style.width = clamp(dragStart.treeW + dx, 160, 640) + 'px'; }
  );

  // viewer | terminals — vertical drag when docked bottom, horizontal when right
  makeSplitter(
    $('#split-h'),
    () => {
      const r = $('#terms-pane').getBoundingClientRect();
      dragStart.termW = r.width;
      dragStart.termH = r.height;
    },
    (dx, dy) => {
      const pane = $('#terms-pane');
      if (state.termPosition === 'right') {
        pane.style.flexBasis = clamp(dragStart.termW - dx, 280, window.innerWidth - 560) + 'px';
      } else {
        pane.style.flexBasis = clamp(dragStart.termH - dy, 120, window.innerHeight - 200) + 'px';
      }
    }
  );
}

// Splitter drag: sizes are captured once at drag start and cumulative pointer
// deltas are applied to the frozen value. Deriving each step from the rendered
// size instead feeds flexbox shrink back into the basis and spirals.
// Deltas come from clientX/clientY — movementX/movementY spike unpredictably.
// Listeners live on the WINDOW (capture) for the duration of the drag:
// no setPointerCapture, which misbehaves with injected mouse events.
function makeSplitter(handle, onStart, onDrag) {
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    document.body.classList.add('dragging');
    terms.beginResize();
    onStart();
    const startX = e.clientX;
    const startY = e.clientY;
    let moved = false;
    const move = (ev) => {
      if (ev.clientX === startX && ev.clientY === startY) return;
      moved = true;
      onDrag(ev.clientX - startX, ev.clientY - startY);
    };
    const up = () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      document.body.classList.remove('dragging');
      terms.endResize();
      if (moved) persist();
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
  });
}



// ---------- git: left-pane Files|Git switcher, entry points, branch chip ----------
// The Git view (lists) lives in the left pane like VS Code's Source Control;
// clicking a file there diffs it in the preview's pinned Diff tab.
let sideView = 'files';
function setSideView(v, { save = true } = {}) {
  if (v !== 'files' && v !== 'git' && v !== 'search') return;
  sideView = v;
  for (const b of document.querySelectorAll('#side-tabs button')) b.classList.toggle('active', b.dataset.side === v);
  $('#tree').classList.toggle('hidden', v !== 'files');
  $('#git-side').classList.toggle('hidden', v !== 'git');
  $('#search-side').classList.toggle('hidden', v !== 'search');
  if (v === 'git') diffpane.showSidebar(); else diffpane.hideSidebar();
  if (v === 'search') search.focusInput();
  if (save) persist();
}

// Diff button / branch chip / tree "Git history": show the Git view in a mode.
// Hitting the same entry point again while that mode shows goes back to Files.
function openGitPane(mode, filter) {
  if (filter === undefined && sideView === 'git' && diffpane.currentMode() === mode) { setSideView('files'); return; }
  diffpane.prepare(mode, filter);
  if (sideView !== 'git') setSideView('git'); // showSidebar applies what prepare recorded
}

// branch ↑ahead ↓behind chip — polled (cheap: one `git status --porcelain=v2
// --branch` without the untracked scan) on an interval, on window focus and
// after tree changes. A HEAD move also refreshes an open History list, so
// agent commits show up live.
function wireGitChip() {
  const chip = $('#git-chip');
  // always the WHOLE repo's history: a file filter left from the tree menu is cleared
  chip.onclick = () => openGitPane('history', diffpane.historyFiltered() ? null : undefined);
  let busy = false;
  // hidden = minimized OR fully covered (Electron occlusion) — skip polling
  // then, but the first paint and every "visible again" always run
  const update = async (force) => {
    if (busy || (document.hidden && force !== true)) return;
    busy = true;
    try {
      const b = await vs.gitBranch().catch(() => null);
      gitupdate.paint(b); // ⬇ Update pill next to the chip
      if (!b) { chip.classList.add('hidden'); return; }
      chip.classList.remove('hidden');
      const name = b.head || (b.oid ? 'detached @ ' + b.oid.slice(0, 7) : 'no commits');
      chip.innerHTML = '<span class="git-ico"></span>';
      chip.append(name);
      const tip = [b.upstream ? `${name} → ${b.upstream}` : `${name} (no upstream)`];
      if (b.ahead) { chip.append(Object.assign(document.createElement('span'), { className: 'ab up', textContent: '↑' + b.ahead })); tip.push(`${b.ahead} commit${b.ahead > 1 ? 's' : ''} not pushed`); }
      if (b.behind) { chip.append(Object.assign(document.createElement('span'), { className: 'ab down', textContent: '↓' + b.behind })); tip.push(`${b.behind} behind the remote (as of the last fetch)`); }
      if (b.upstream) tip.push(fetchLine(b.fetch));
      chip.classList.toggle('warn', Boolean(b.operation));
      if (b.operation) { chip.append(Object.assign(document.createElement('span'), { className: 'ab op', textContent: b.operation })); tip.push(`Repository is stuck ${b.operation} — finish or abort it in a terminal`); }
      tip.push('Click for commit history');
      chip.title = tip.join('\n');
      diffpane.headMoved(b.oid);
      // uncommitted-file count on the left pane's Git tab (status is cached main-side)
      const st = await vs.gitStatus(ws.repoPath).catch(() => null);
      const n = st ? st.size : 0;
      const badge = $('#side-git-count');
      badge.textContent = n > 99 ? '99+' : String(n);
      badge.classList.toggle('hidden', !n);
    } finally {
      busy = false;
    }
  };
  gitupdate.init({ wsId, refresh: () => update(true), persistNow });
  update(true);
  setInterval(update, 10000);
  window.addEventListener('focus', () => update(true));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) update(true); });
  vs.onTreeChanged(debounce(update, 800));
  // main's background fetch (main/gitfetch.cjs) finished: ↓behind may have moved
  vs.onGitFetched((r) => {
    update(true);
    if (r && r.changed) diffpane.remoteMoved();
  });
}

// chip tooltip line for the background fetch (b.fetch = gitfetch.info, null
// in screenshot mode)
function fetchLine(f) {
  if (!f) return 'Not fetched in the background';
  if (!f.enabled) return 'Background fetch is off (⚙ Preferences)';
  const when = f.at ? `Fetched ${ago(f.at)}` : 'Not fetched yet (every 5 min)';
  return f.failures ? `${when} · last fetch failed: ${f.error || 'unknown error'}` : when;
}

// 📱 away toggle. Presence is machine-wide (main/presence.cjs): while away/idle
// the at-PC marker is gone and claude pushes agents that need you to the phone.
function wirePresence() {
  const btn = $('#btn-away');
  const paint = (p) => {
    if (!p) return;
    const away = p.mode !== 'present';
    btn.classList.toggle('away', away);
    btn.textContent = away ? '📱 Away' : '📱 At PC';
  };
  btn.onclick = async () => {
    const goAway = !btn.classList.contains('away');
    const p = await vs.presenceSet(goAway ? 'away' : 'present').catch(() => null);
    paint(p);
    if (!p || !goAway) return;
    // claude pushes on the transition INTO waiting — agents already waiting stay silent
    const n = terms.agents().filter(a => a.isClaude && !a.dead && a.status === 'waiting').length;
    toast(n
      ? `Away — ${n} agent${n > 1 ? 's' : ''} already waiting won't re-notify your phone; they're in the Claude app's list.`
      : 'Away — phone pushes on', 'ok');
  };
  vs.onPresence(paint);
  vs.presenceGet().then(paint).catch(() => {});
}

// Mac wording for the static page (index.html): ⌘ and Finder everywhere
// (osLabels), plus the few phrases that name a Windows thing
function macLabels() {
  if (!isMac()) return;
  osLabels(document.body);
  $('#wt-setup-hint').textContent = 'A shell command, runs in the new worktree before claude starts (+ ▾ → New agent in a worktree), visible in its tab. If it fails, claude starts anyway. Empty = none.';
  $('#wt-setup').placeholder = 'e.g. npm ci; cp ../../../.secrets.json .';
  $('#notify-hint').textContent = 'Mac notifications — one choice for all workspaces. Tab lights and the Dock badge always show every state.';
}

async function main() {
  installEditMenu(); // right-click Cut/Copy/Paste in text fields (both platforms)
  macLabels();
  ws = await vs.getWorkspace(wsId);
  if (!ws) {
    toast('Workspace not found — close this window and open the launcher.', 'err');
    return;
  }
  document.title = ws.name;
  $('#ws-name').textContent = ws.name;
  $('#ws-path').textContent = ws.repoPath;
  const logo = $('#ws-logo');
  logo.src = 'app://local/icons/' + encodeURIComponent(ws.iconPath.split(/[\\/]/).pop());
  logo.onerror = () => { logo.style.visibility = 'hidden'; };

  state = (await vs.loadState(wsId)) || {};
  // theme FIRST — before terminals/viewer exist, so xterm and Monaco are born
  // themed (theme-boot.js already replayed the vars pre-paint)
  applyTheme(state.theme || 'vibespace', wsId);
  if (typeof state.autoResume === 'boolean') $('#auto-resume').checked = state.autoResume;
  if (typeof state.phoneRemote === 'boolean') $('#phone-remote').checked = state.phoneRemote;
  if (typeof state.wtSetup === 'string') $('#wt-setup').value = state.wtSetup;
  if (typeof state.wtCopyEnv === 'boolean') $('#wt-copy-env').checked = state.wtCopyEnv;
  if (typeof state.gitFetch === 'boolean') $('#git-fetch').checked = state.gitFetch;
  if (typeof state.hideTaskbar === 'boolean') $('#hide-taskbar').checked = state.hideTaskbar;
  if (isMac()) $('#hide-taskbar-row').classList.add('hidden'); // Windows only for now
  // tray icon → "Show in taskbar again": main already brought the button back
  vs.onHideTaskbar((on) => { $('#hide-taskbar').checked = Boolean(on); persist(); });
  if (state.treeWidth) $('#tree-pane').style.width = state.treeWidth + 'px';
  applyTermPosition();
  wireLayoutToggle();
  prefs.init({
    wsId,
    persist,
    layoutTitle,
    onThemePicked: (id) => { state.theme = id; persistNow(); },
  });

  viewer.init(persist);
  viewer.restore(state.viewer?.openFiles || [], state.viewer?.activePath);
  // git diff review pane: pinned "Changes" tab + Diff toolbar button
  diffpane.init(ws.repoPath, { open: (p, n) => viewer.open(p, n), showEditor: () => viewer.showChangesTab() });
  viewer.setPinnedTab('Diff', (on) => (on ? diffpane.show() : diffpane.hide()));
  viewer.setMenuHooks({ root: ws.repoPath, onHistory: (rel, dir) => openGitPane('history', { rel, dir }) });
  $('#btn-diff').onclick = () => openGitPane('changes');
  for (const b of document.querySelectorAll('#side-tabs button')) b.onclick = () => setSideView(b.dataset.side);
  setSideView(state.sideView === 'git' ? 'git' : 'files', { save: false });
  wireGitChip();
  // Search tab + Ctrl+Shift+F (ui/search.js); a hit opens in the preview at the match
  search.init({
    show: () => setSideView('search'),
    openAt: (p, n, line, col, len) => viewer.openAt(p, n, line, col, len),
    selection: () => viewer.selectionText(),
    focusTerminal: () => { const id = terms.activeTermId(); if (id) terms.activate(id); },
  });
  // second tree:changed subscriber alongside tree.js — preload wraps each cb in its
  // own ipcRenderer.on listener, so both fire
  vs.onTreeChanged(() => viewer.onFilesChanged());
  tree.init(ws.repoPath, (path, name) => viewer.open(path, name), state.expandedFolders, {
    // tabs are keyed by fsList/fsRead paths (backslashes); the tree joins with '/'
    // (a Mac's paths already use '/')
    onRename: (from, to) => (isMac() ? viewer.renameTab(from, to) : viewer.renameTab(from.replace(/\//g, '\\'), to.replace(/\//g, '\\'))),
    // close every open tab at or under the deleted path (separator/case-insensitive)
    onHistory: (rel, dir) => openGitPane('history', { rel, dir }),
    onDeleted: (abs) => {
      const gone = abs.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase() + '/';
      for (const f of viewer.snapshot().openFiles) {
        const open = f.path.replace(/\\/g, '/').toLowerCase();
        if (open + '/' === gone || open.startsWith(gone)) viewer.closeTab(f.path, { force: true });
      }
    },
  });
  finder.init(ws.repoPath, (path, name) => viewer.open(path, name));

  const shot = new URLSearchParams(location.search).get('shot');
  limits.init(wsId); // 5h/7d plan-limit chip (claude data feed)
  netchip.init(); // ⚠ Offline · N waiting (internet outage, main/netwatch.cjs)
  terms.init({
    wsId,
    repoPath: ws.repoPath,
    openFile: (p, n, l) => viewer.openAt(p, n, l), // file:line links → preview
    savedTerminals: state.terminals,
    savedParked: state.parked,
    savedCloud: state.cloud,
    persistNow, // park: the entry is on disk before the agent is stopped
    autoResume: $('#auto-resume').checked,
    remote: () => $('#phone-remote').checked, // read at each launch: applies to new agents
    wtPrefs: () => ({ setup: $('#wt-setup').value.trim(), copyEnv: $('#wt-copy-env').checked }), // read at each new worktree
    wsName: ws.name,
    persist,
    quiet: Boolean(shot),
  });
  inbox.init(); // 📥 replies, failures and questions of this workspace's agents (Ctrl+Shift+M)
  // launch queue (main/launchqueue.cjs, scripts/queue-agent.cjs): a new agent
  // with a first prompt, opened in the background so it doesn't take the screen
  vs.onAgentsLaunch((item) => {
    if (item && item.prompt) terms.newAgentWithTask(item.name || 'agent', item.prompt, { activate: false, exact: Boolean(item.name), account: item.account || null, family: item.family || null });
  });
  // scripts/queue-agent.cjs --rename "<tab>" --to "<new>": like a rename you typed
  vs.onAgentsRename((item) => {
    if (!item || !item.from || !item.to) return;
    const r = terms.renameByName(item.from, item.to);
    if (r !== 'ok') console.warn(`launch queue: rename "${item.from}" → "${item.to}" skipped: ${r}`);
  });
  // queue-agent.cjs --close "<tab>" | --close-session <id> [--force]
  vs.onAgentsClose((item) => {
    if (!item) return;
    const r = terms.closeByCommand(item);
    const what = item.from ? `"${item.from}"` : `session ${item.session}`;
    console.warn(r === 'ok' ? `launch queue: closed ${what}` : `launch queue: close ${what} skipped: ${r}`);
  });
  wirePresence();
  if (shot) viewer.open(ws.repoPath + (isMac() ? '/README.md' : '\\README.md'), 'README.md'); // docs mode: show code in the preview

  wireSplitters();

  const ver = await vs.claudeVersion();
  if (ver) $('#ws-path').title = ver;

  // periodic save so late-discovered session ids land in state.json
  setInterval(persistNow, 5000);
  window.addEventListener('beforeunload', persistNow);
  new ResizeObserver(() => terms.scheduleRefit()).observe($('#term-hosts'));
}

main();
