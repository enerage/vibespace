import { $, el, toast, confirmBox, isMac } from './common.js';
import { THEMES, applyTheme, currentTheme } from './themes.js';
import { openSetupTokenTab, openCloudSetupTab, onCloudReadyChanged } from './terms.js';
import { roomText } from './automove.js';

// Preferences modal (⚙ in the top bar). Absorbs the header controls that
// cluttered it — terminal layout, logs folder, auto-resume — and owns the
// theme picker. New settings = one row here + one key in the state snapshot.

export function init(opts) {
  // opts: { wsId, onThemePicked(id), layoutTitle: () => string }
  const modal = $('#prefs-modal');

  const close = () => { modal.classList.add('hidden'); clearSecrets(); };
  modal.tabIndex = -1; // so Esc works right after opening via the header button
  // notification switches: machine-wide (main/notifyprefs.cjs), so they are
  // re-read every time the modal opens — another workspace may have changed them
  const NOTIFY = ['waiting', 'failed', 'done'];
  const loadNotify = async () => {
    const p = await vs.notifyGet().catch(() => null);
    if (!p) return;
    for (const k of NOTIFY) $('#notify-' + k).checked = Boolean(p[k]);
  };
  for (const k of NOTIFY) {
    $('#notify-' + k).addEventListener('change', (e) => {
      vs.notifySet({ [k]: e.target.checked }).catch(() => toast('Could not save the notification setting', 'err'));
    });
  }

  $('#btn-prefs').onclick = () => {
    modal.classList.remove('hidden');
    modal.focus();
    markActiveTheme();
    loadNotify();
    loadAccounts();
    $('#btn-layout').title = opts.layoutTitle(); // title lives on the modal's copy now
  };
  modal.addEventListener('mousedown', (e) => { if (e.target === modal) close(); });
  modal.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

  // accounts: machine-wide (main/accounts.cjs) — loaded on open, live while open.
  // Cloud sign-in per account (main/cloud.cjs) is read with them: a file check.
  let cloudReady = {}; // accountId -> { ready, email, own }
  const loadCloud = () => vs.cloudState().then((c) => { cloudReady = c || {}; }).catch(() => {});
  const loadAccounts = () => Promise.all([vs.accountsList(), loadCloud()]).then(([st]) => renderAccounts(st)).catch(() => {}).then(renderApiKey);
  onCloudReadyChanged(() => { if (!modal.classList.contains('hidden')) loadAccounts(); });
  vs.onAccountsChanged((st) => { if (!modal.classList.contains('hidden')) renderAccounts(st); });
  const msgIn = (sel, msg) => {
    const e = $(sel);
    e.textContent = msg || '';
    e.classList.toggle('hidden', !msg);
  };
  const acctErr = (msg) => msgIn('#acct-error', msg);
  // automatic order (main/accounts.cjs rankRows): machine-wide, its own file
  $('#acct-auto').addEventListener('change', (e) => {
    vs.accountsSetAuto(e.target.checked).then(renderAccounts).catch((err) => {
      toast('Could not save the account order setting: ' + (err.message || err), 'err');
      loadAccounts();
    });
  });

  // "+ Add account" panel: step 1 picks the provider, step 2 asks for one key.
  // Every secret field is emptied after each try, on Back, Cancel and close.
  const SECRET_FIELDS = ['#acct-token', '#acct-zai-key', '#acct-ep-env', '#acct-api-key'];
  const clearSecrets = () => { for (const s of SECRET_FIELDS) $(s).value = ''; };
  const panel = $('#acct-panel');
  const showStep = (step) => {
    for (const s of panel.querySelectorAll('.acct-step')) s.classList.toggle('hidden', s.dataset.step !== step);
    for (const s of ['#acct-error', '#acct-zai-error', '#acct-ep-error', '#acct-api-error']) msgIn(s, '');
    const first = { claude: '#acct-label', zai: '#acct-zai-key', other: '#acct-ep-label', apikey: '#acct-api-key' }[step];
    if (first) $(first).focus();
  };
  const closePanel = () => {
    clearSecrets();
    panel.classList.add('hidden');
    $('#acct-open-add').classList.remove('hidden');
  };
  $('#acct-open-add').onclick = () => {
    msgIn('#acct-ep-note', '');
    panel.classList.remove('hidden');
    $('#acct-open-add').classList.add('hidden');
    showStep('choose');
  };
  for (const b of panel.querySelectorAll('.acct-choice')) b.onclick = () => showStep(b.dataset.choice);
  for (const b of panel.querySelectorAll('.acct-back')) b.onclick = () => { clearSecrets(); showStep('choose'); };
  panel.querySelector('.acct-cancel').onclick = closePanel;
  const added = (label, notes) => {
    closePanel();
    const fixed = Array.isArray(notes) && notes.length ? 'Fixed: ' + notes.join(' · ') : '';
    toast(`Added ${label}` + (fixed ? ` · ${fixed}` : ''));
    if (fixed) msgIn('#acct-ep-note', fixed);
  };

  // Claude subscription: a `claude setup-token` token
  const addAccount = async () => {
    const label = $('#acct-label').value.trim();
    const token = $('#acct-token').value.trim();
    if (!label) { acctErr('Give the account a label'); return; }
    if (!token) { acctErr('Paste the token from the setup-token tab'); return; }
    if (!/^sk-ant-/.test(token)) {
      acctErr("That doesn't look like a Claude token. Paste the line starting with sk-ant-oat01- from the setup-token tab (not the browser code).");
      $('#acct-token').value = '';
      return;
    }
    acctErr('');
    $('#acct-add-btn').disabled = true;
    try {
      const r = await vs.accountsAdd(label, token);
      if (r && r.ok) {
        $('#acct-label').value = '';
        $('#acct-token').value = '';
        renderAccounts(r.state);
        added(label);
      } else acctErr((r && r.error) || 'Could not add the account');
    } catch (e) {
      acctErr(e.message || String(e));
    } finally {
      $('#acct-token').value = ''; // never leave a token sitting in the field
      $('#acct-add-btn').disabled = false;
    }
  };
  $('#acct-add-btn').onclick = addAccount;
  for (const id of ['#acct-label', '#acct-token']) {
    $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addAccount(); } });
  }
  $('#btn-setup-token').onclick = () => { close(); openSetupTokenTab(); };

  // z.ai (GLM): a provider preset (main/accounts.cjs PRESETS) + just the key.
  // The models are prefilled from the preset; only changed ones are sent.
  let zai = null; // { id, label, keyHint, models } from main
  const MODELS = ['opus', 'sonnet', 'haiku'];
  vs.accountsPresets().then((list) => {
    zai = (Array.isArray(list) && list.find(p => p.id === 'zai')) || null;
    if (!zai) return;
    $('#acct-zai-label').placeholder = zai.label;
    $('#acct-zai-key').placeholder = zai.keyHint || 'API key';
    for (const m of MODELS) $('#acct-zai-' + m).value = (zai.models && zai.models[m]) || '';
  }).catch(() => {});
  const addZai = async () => {
    const key = $('#acct-zai-key').value.trim();
    const errMsg = (m) => msgIn('#acct-zai-error', m);
    if (!zai) { errMsg('The z.ai preset is not available'); return; }
    if (!key) { errMsg('Paste the API key'); return; }
    const models = {};
    for (const m of MODELS) {
      const v = $('#acct-zai-' + m).value.trim();
      if (v && v !== ((zai.models && zai.models[m]) || '')) models[m] = v;
    }
    errMsg('');
    $('#acct-zai-add-btn').disabled = true;
    try {
      const r = await vs.accountsAddPreset('zai', $('#acct-zai-label').value.trim(), key, models);
      if (r && r.ok) {
        $('#acct-zai-label').value = '';
        renderAccounts(r.state);
        added(r.label || zai.label);
      } else errMsg((r && r.error) || 'Could not add the account');
    } catch (e) {
      errMsg(e.message || String(e));
    } finally {
      $('#acct-zai-key').value = ''; // it is the secret
      $('#acct-zai-add-btn').disabled = false;
    }
  };
  $('#acct-zai-add-btn').onclick = addZai;
  for (const id of ['#acct-zai-label', '#acct-zai-key']) {
    $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addZai(); } });
  }

  // Claude API key (main/apiagent.cjs): one key for headless API agents. Not an
  // account: the plan's API credit refuses interactive Claude Code.
  if (isMac()) $('#acct-choice-apikey').classList.add('hidden');
  const addApiKey = async () => {
    const key = $('#acct-api-key').value.trim();
    const errMsg = (m) => msgIn('#acct-api-error', m);
    if (!key) { errMsg('Paste the API key'); return; }
    errMsg('');
    $('#acct-api-add-btn').disabled = true;
    try {
      const r = await vs.apiAgentSetKey(key);
      if (r && r.ok) { added('Claude API key'); renderApiKey(); } else errMsg((r && r.error) || 'Could not save the key');
    } catch (e) {
      errMsg(e.message || String(e));
    } finally {
      $('#acct-api-key').value = ''; // it is the secret
      $('#acct-api-add-btn').disabled = false;
    }
  };
  $('#acct-api-add-btn').onclick = addApiKey;
  $('#acct-api-key').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addApiKey(); } });
  // its row under the accounts list: shown once a key is saved
  async function renderApiKey() {
    const row = $('#acct-apikey-row');
    const st = await vs.apiAgentState().catch(() => null);
    row.innerHTML = '';
    row.classList.toggle('hidden', !(st && st.hasKey));
    if (!st || !st.hasKey) return;
    const info = el('div');
    info.append(el('div', 'prefs-label', 'Claude API key'),
      el('div', 'prefs-hint', `sk-ant-…${st.tail || ''} · headless agents only (+ ▾ → New agent on API credit) · paid from the API credit`));
    const actions = el('div', 'acct-actions');
    const rm = el('button', 'btn small ghost', '✕');
    rm.title = 'Remove the key';
    rm.onclick = async () => {
      if (!(await confirmBox('Remove the Claude API key?\nIt is deleted from this PC; API agents running now keep going until they close.', { ok: 'Remove', danger: true }))) return;
      await vs.apiAgentClearKey().catch((e) => toast('Could not remove the key: ' + (e.message || e), 'err'));
      renderApiKey();
    };
    actions.append(rm);
    row.append(info, actions);
  }

  // Other compatible API (advanced): label + the pasted env block, secret
  // included. The block goes to main once and the textarea is emptied after EVERY try.
  const addEndpoint = async () => {
    const label = $('#acct-ep-label').value.trim();
    const text = $('#acct-ep-env').value;
    msgIn('#acct-ep-note', '');
    if (!label) { msgIn('#acct-ep-error', 'Give the endpoint a label'); return; }
    if (!text.trim()) { msgIn('#acct-ep-error', 'Paste the env block (ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN, …)'); return; }
    msgIn('#acct-ep-error', '');
    $('#acct-ep-add-btn').disabled = true;
    try {
      const r = await vs.accountsAddEndpoint(label, text);
      if (r && r.ok) {
        $('#acct-ep-label').value = '';
        renderAccounts(r.state);
        added(label, r.notes);
      } else msgIn('#acct-ep-error', (r && r.error) || 'Could not add the endpoint');
    } catch (e) {
      msgIn('#acct-ep-error', e.message || String(e));
    } finally {
      $('#acct-ep-env').value = ''; // it holds a secret
      $('#acct-ep-add-btn').disabled = false;
    }
  };
  $('#acct-ep-add-btn').onclick = addEndpoint;
  $('#acct-ep-label').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addEndpoint(); } });
  $('#acct-ep-env').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (isMac() ? e.metaKey : e.ctrlKey)) { e.preventDefault(); addEndpoint(); } });

  // rows that moved out of the header
  $('#btn-logs').onclick = () => vs.openLogs();
  // opens in the default browser (main checks it is a plain https link)
  $('#btn-sponsor').onclick = () => vs.cloudOpenUrl('https://github.com/sponsors/enerage');
  $('#auto-resume').addEventListener('change', opts.persist);
  $('#phone-remote').addEventListener('change', opts.persist);
  // new-worktree setup (per workspace, state.json): read when a worktree is made
  $('#wt-setup').addEventListener('input', opts.persist);
  $('#wt-setup').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } });
  $('#wt-copy-env').addEventListener('change', opts.persist);
  $('#git-fetch').addEventListener('change', opts.persist); // main reads it at each fetch round
  $('#hide-taskbar').addEventListener('change', opts.persist); // main applies it on the save (traymode.cjs)

  // theme swatch grid — click = instant live preview, persisted by the caller
  const grid = $('#theme-grid');
  for (const t of THEMES) {
    const card = el('button', 'theme-card');
    card.type = 'button';
    card.dataset.theme = t.id;
    card.title = t.name + (t.mode === 'light' ? ' (light)' : '');
    const bar = el('span', 'theme-bar');
    for (const c of t.swatch) {
      const dot = el('span', 'theme-dot');
      dot.style.background = c;
      bar.appendChild(dot);
    }
    const name = el('span', 'theme-name', t.name);
    card.append(bar, name);
    card.onclick = () => {
      applyTheme(t.id, opts.wsId);
      opts.onThemePicked(t.id);
      markActiveTheme();
    };
    grid.appendChild(card);
  }

  function renderAccounts(st) {
    if (!st || !Array.isArray(st.accounts)) return;
    const list = $('#acct-list');
    if (list.querySelector('.acct-rename')) return; // mid-rename: a change push would kill the input
    list.innerHTML = '';
    const act = (p) => p.then((s) => renderAccounts(s)).catch((e) => toast('Accounts: ' + (e.message || e), 'err'));
    // automatic order: rows in ranked order, each with its reason; the manual
    // controls (↑/↓, Move all here) are off while it decides
    const auto = st.auto === true;
    $('#acct-auto').checked = auto;
    const ranked = auto && Array.isArray(st.ranked) ? st.ranked : null;
    const rows = ranked ? ranked.map(id => st.accounts.find(a => a.id === id)).filter(Boolean) : st.accounts;
    const top = ranked ? rows.find(a => a.family === 'anthropic' && a.room !== false && a.available !== false) : null;
    $('#acct-order-hint').textContent = auto
      ? 'Order set automatically (soonest weekly reset first, then the order below). Automatic order is on: turn it off to reorder by hand or move all agents.'
      : 'New agents start on the first available account; when one runs out, its agents continue on the next.';
    const AUTO_OFF_HINT = 'Automatic order is on: turn it off to choose by hand';
    rows.forEach((a, i) => {
      const row = el('div', 'prefs-row acct-row');
      const info = el('div');
      info.style.minWidth = '0';
      const nameLine = el('div', 'acct-name');
      const name = el('div', 'prefs-label', a.label);
      name.title = 'Double-click to rename';
      const edit = el('button', 'btn small ghost', '✎');
      edit.title = 'Rename';
      const rename = () => {
        const input = el('input', 'acct-rename');
        input.value = a.label;
        input.maxLength = 40;
        name.replaceWith(input);
        edit.remove();
        input.focus();
        input.select();
        let done = false;
        const finish = (save) => {
          if (done) return;
          done = true;
          const v = input.value.trim();
          input.remove(); // let renderAccounts rebuild
          if (save && v && v !== a.label) act(vs.accountsRename(a.id, v));
          else loadAccounts();
        };
        input.onblur = () => finish(true);
        input.onkeydown = (e) => {
          e.stopPropagation(); // Esc must cancel the rename, not close the modal
          if (e.key === 'Enter') finish(true);
          if (e.key === 'Escape') finish(false);
        };
      };
      name.ondblclick = rename;
      edit.onclick = rename;
      nameLine.append(name, edit);
      const out = a.exhaustedUntil && a.exhaustedUntil > Date.now();
      const paused = Boolean(a.paused);
      // not logged in (the /login of someone with only an endpoint), no blob…
      const missing = !out && !paused && a.available === false && !a.exhaustedUntil;
      const hint = el('div', 'prefs-hint');
      const kindText = a.kind === 'login' ? 'logged in · phone control · connectors'
        : a.kind === 'endpoint' && a.preset === 'zai' ? ['z.ai GLM', a.models && a.models.opus, 'new conversations only', 'no phone'].filter(Boolean).join(' · ')
        : a.kind === 'endpoint' ? ['endpoint', a.host || '?', a.models && a.models.opus, 'new conversations only'].filter(Boolean).join(' · ')
          : 'token · no phone control · no claude.ai connectors';
      if (a.kind === 'login' && missing) {
        hint.append(el('span', 'acct-out', a.note === 'not logged in' ? 'not logged in on this PC' : 'unavailable'));
      } else {
        hint.append(el('span', '', kindText), document.createTextNode(' · '));
        const status = el('span', out || missing || paused ? 'acct-out' : '', paused ? 'paused: not used until you resume it' : out ? `out until ${untilText(a.exhaustedUntil)}` : missing ? 'unavailable' : 'available');
        if (out && a.reason) status.title = a.reason;
        hint.append(status);
      }
      info.append(nameLine, hint);
      if (auto) {
        const why = el('div', 'prefs-hint acct-rank' + (a === top ? ' top' : ''),
          (a === top ? '▸ new agents start here · ' : '') + roomText(a));
        why.title = a.kind === 'endpoint'
          ? 'API endpoints keep the manual order and never take over Claude conversations'
          : 'Claude accounts with room come first, the one whose 7-day limit resets soonest on top. An account at its "agents leave at" % of the week (or 95 % of the 5 hours) goes last until that window resets.';
        info.append(why);
        // the share of the week kept free (claude.ai uses the same limit)
        if (a.family === 'anthropic') {
          const line = el('label', 'prefs-hint acct-leave', 'Agents leave at ');
          const sel = el('select');
          const cur = a.leaveAt || 95;
          for (const n of [...new Set([95, 90, 85, 80, 70, 60, 50, cur])].sort((x, y) => y - x)) {
            const o = el('option', '', `${n} %`);
            o.value = String(n);
            sel.appendChild(o);
          }
          sel.value = String(cur);
          sel.onchange = () => act(vs.accountsSetLeaveAt(a.id, Number(sel.value)));
          line.append(sel, document.createTextNode(' of the week'));
          line.title = 'At this % every agent on this account moves to another Claude account with room as soon as its turn ends, and new agents start there.\nThe rest stays free for claude.ai, which uses the same limit. A turn that is already running finishes first and can go past it.';
          info.append(line);
        }
      }

      const actions = el('div', 'acct-actions');
      // cloud sessions need a claude.ai sign-in: the /login is one; a token
      // account signs in once in its own cloud-only config (never used by agents)
      // (Send to cloud is Windows-only for now: no cloud sign-in on a Mac)
      if ((a.kind === 'login' || a.kind === 'token') && !isMac()) {
        const c = cloudReady[a.id];
        const ok = Boolean(c && c.ready);
        const cb = el('button', 'btn small ghost acct-cloud' + (ok ? ' ready' : ''), ok ? 'Cloud ready ✓' : 'Set up cloud…');
        cb.title = ok
          ? `Send to cloud signs in as ${c.email || 'this account'}${c.own ? " (this account's own cloud sign-in)" : ' (the normal login)'}.\nClick to sign in again.`
          : a.kind === 'login'
            ? "Cloud sessions (+ ▾ → Send to cloud…) use this login. It isn't signed in to claude.ai yet: opens a tab where you type /login."
            : "Cloud sessions can't use a setup-token. Opens a tab with claude's own sign-in for this account, kept in a cloud-only config that agents never use.";
        cb.onclick = () => { close(); openCloudSetupTab(a.id); };
        actions.append(cb);
      }
      if (out) {
        const reset = el('button', 'btn small ghost', 'reset');
        reset.title = 'Forget the limit — agents may use this account again';
        reset.onclick = () => act(vs.accountsClear(a.id));
        actions.append(reset);
      }
      if (st.accounts.length >= 2) {
        const all = el('button', 'btn small ghost', 'Move all here');
        all.title = auto ? AUTO_OFF_HINT
          : paused ? 'This account is paused'
          : out ? 'This account is out of usage right now'
          : missing ? 'This account is unavailable on this PC'
            : 'Make this the first choice and move every open agent to it, in all workspaces.\nIdle agents move now, one at a time. Busy ones move when their turn ends. Nothing is interrupted.'
              + '\nOnly agents of the same provider move: a conversation never moves between Claude and an API endpoint.';
        all.disabled = Boolean(auto || out || missing || paused);
        all.onclick = () => act(vs.accountsSwitchAll(a.id));
        actions.append(all);
      }
      // pause = keep the account and its key, but nothing picks it until resumed
      const pz = el('button', 'btn small ghost', paused ? 'Resume' : 'Pause');
      pz.title = paused
        ? 'Use this account again: new agents, the automatic order and the limit switch may pick it'
        : "Keep this account but stop using it: no new agent, move or limit switch picks it until you resume it. Agents already on it keep going; with the automatic order on, idle ones move off it."
          + '\nNothing is deleted.';
      pz.onclick = () => act(vs.accountsSetPaused(a.id, !paused));
      actions.append(pz);
      const up = el('button', 'btn small ghost', '↑');
      up.title = auto ? AUTO_OFF_HINT : 'Prefer this account';
      up.disabled = auto || i === 0;
      up.onclick = () => act(vs.accountsMove(a.id, -1));
      const down = el('button', 'btn small ghost', '↓');
      down.title = auto ? AUTO_OFF_HINT : 'Prefer it less';
      down.disabled = auto || i === rows.length - 1;
      down.onclick = () => act(vs.accountsMove(a.id, +1));
      actions.append(up, down);
      if (a.kind === 'token' || a.kind === 'endpoint') {
        const rm = el('button', 'btn small ghost', '✕');
        rm.title = 'Remove this account';
        rm.onclick = async () => {
          const what = a.kind === 'endpoint' ? 'Its stored settings (with the key) are' : 'Its stored token is';
          if (!(await confirmBox(`Remove the account "${a.label}"?\n${what} deleted from this PC; agents running on it keep going until they close.`, { ok: 'Remove', danger: true }))) return;
          act(vs.accountsRemove(a.id));
        };
        actions.append(rm);
      }
      row.append(info, actions);
      list.appendChild(row);
    });
  }

  function markActiveTheme() {
    const cur = currentTheme().id;
    for (const card of grid.children) card.classList.toggle('active', card.dataset.theme === cur);
  }
}

// "Mon 15:00" for an exhaustion deadline (local time)
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function untilText(ms) {
  const d = new Date(ms);
  return `${DAYS[d.getDay()]} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
