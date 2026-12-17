'use strict';
// Claude data feed (RESEARCH-CLAUDE-DATA.md Part D). A localhost HTTP server that
// claude itself posts to, injected via the per-instance --settings file:
//   POST /sl            statusLine JSON (model, context %, cost, 5h/7d limits…)
//   POST /hook/<Event>  HTTP hook bodies (tool calls, permission, stop…)
// The tab is identified by the `x-vs-term` header ($VIBESPACE_TERM_ID, expanded
// by claude from the pty env). Every request gets 200 `{}` at once: a hook reply
// must never block, deny or alter claude's behavior.
//
// The server must be listening BEFORE any agent starts — if it's down, claude
// prints red "hook error / ECONNREFUSED" lines into the TUI on every turn.
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const logger = require('./logger.cjs');
const U = require('./util.cjs');
const accounts = require('./accounts.cjs');

const MAX_BODY = 2 * 1024 * 1024;
const EMIT_MS = 250; // ≤ 4 feed pushes per second per terminal

let server = null;
let port = null;
let resolveTerm = () => null; // termId -> wsId (ptyhost owns the mapping)
let listener = () => {};
let limitsListener = () => {};
let hookListener = () => {}; // raw hook events (index.cjs derives status words from them)
let activityListener = () => {}; // every accepted request (sl tick or hook), state change or not
let accountOf = () => 'login'; // termId -> account id (index.cjs owns the mapping)

const terms = new Map(); // termId -> { wsId, state, timer, lastEmit }
let limits = null; // account-wide 5h/7d rate limits (latest copy from any term)
let limitsKey = '';
let limitsAt = 0; // ms when `limits` was observed (here or by another VibeSpace process)

// Limits are account-wide but each workspace process only sees them from its own
// agents — a window with no running agent would never show the chip. So the latest
// copy is shared through <dataRoot>/limits.json (atomic, written on change only)
// and adopted when it is newer than ours and < 6 h old.
const LIMITS_MAX_AGE = 6 * 3600 * 1000;
const limitsFile = () => path.join(U.dataRoot(), 'limits.json');

function seedLimits() {
  const j = U.readJson(limitsFile(), null);
  if (!j || !j.limits || typeof j.at !== 'number' || j.at <= limitsAt || Date.now() - j.at > LIMITS_MAX_AGE) return false;
  limits = mergeLimits(limits, j.limits) || j.limits; // a window still on older code may write a stale value
  limitsKey = JSON.stringify(limits);
  limitsAt = j.at;
  return true;
}

// ---------- pure reducer ----------
const clip = (s, n) => {
  if (typeof s !== 'string') return null;
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// the one line that says what a tool call is about: file path, command, pattern…
function toolDetail(input) {
  if (!input || typeof input !== 'object') return '';
  const v = input.file_path || input.notebook_path || input.command || input.pattern
    || input.path || input.url || input.query || input.subject || input.description || '';
  return clip(String(v).replace(/\s+/g, ' ').trim(), 80) || '';
}

function readLimits(rl) {
  if (!rl || typeof rl !== 'object') return null;
  const win = (w) => (w && num(w.used_percentage) !== null
    ? { pct: w.used_percentage, resetsAt: num(w.resets_at) } // resets_at: epoch seconds
    : null);
  const out = { fiveHour: win(rl.five_hour), sevenDay: win(rl.seven_day) };
  return out.fiveHour || out.sevenDay ? out : null;
}

// One usage window from two readings (2026-12-17): the chip showed 87 %, then
// 57 %, then 87 % again. Every claude process repeats its LAST rate_limits
// reading on every statusLine tick until its next API response, so an agent
// idle since the morning kept posting its old 57 % and each change overwrote
// the shared value. Usage only grows inside a window: a reading for an OLDER
// window (earlier reset) is stale, the same window keeps the higher %, a later
// reset is a new window. A window whose reset has passed is dropped.
function mergeWindow(prev, next, nowSec) {
  const live = (w) => (w && !(w.resetsAt && w.resetsAt <= nowSec) ? w : null);
  const p = live(prev);
  const n = live(next);
  if (!n) return p;
  if (!p) return n;
  if (!n.resetsAt || !p.resetsAt) return n.pct >= p.pct ? n : p;
  if (n.resetsAt > p.resetsAt + 60) return n; // a new window
  if (n.resetsAt < p.resetsAt - 60) return p; // an older window: stale
  return n.pct >= p.pct ? n : p;
}
function mergeLimits(prev, next, now = Date.now()) {
  if (!next) return prev;
  if (!prev) return next;
  const nowSec = now / 1000;
  const out = { fiveHour: mergeWindow(prev.fiveHour, next.fiveHour, nowSec), sevenDay: mergeWindow(prev.sevenDay, next.sevenDay, nowSec) };
  return out.fiveHour || out.sevenDay ? out : null;
}

function emptyState() {
  return {
    model: null, effort: null, context: null, cost: null, linesAdded: 0, linesRemoved: 0,
    sessionId: null, transcriptPath: null, sessionName: null, promptCache: null, rateLimits: null,
    nowDoing: null, attention: null, lastMessage: null, turnStartedAt: null, turnEndedAt: null,
    askAgent: null, // who opened the dialog: a subagent's agent_id, or null = the main thread
    failure: null, subagents: 0, compacting: null, lastCompact: null, todos: null, tasks: [],
    background: [], bgNow: null, turnOpen: false,
    net: null, // waiting for the internet (index.cjs setNet; netwatch.cjs)
  };
}

// What is still RUNNING in the background, from the `background_tasks` list on
// Stop / SubagentStop. Seen live (2.1.289): { id, type: 'subagent' | 'shell',
// status: 'running', description, agent_type?, command? }. A turn can end with
// these alive; claude then wakes itself with a <task-notification> prompt when
// one finishes. null = the event carried no list (older claude).
const BG_FINISHED = /complet|fail|stop|kill|cancel|done|exit/i;
function bgRunning(list, exceptId = null) {
  if (!Array.isArray(list)) return null;
  return list
    .filter(t => t && t.id != null && String(t.id) !== String(exceptId) && !BG_FINISHED.test(String(t.status || '')))
    .slice(0, 20)
    .map(t => ({
      id: String(t.id),
      type: typeof t.type === 'string' && t.type ? t.type : 'task',
      description: clip(String(t.description || ''), 120),
      command: typeof t.command === 'string' && t.command ? clip(t.command, 120) : null,
      agentType: typeof t.agent_type === 'string' ? t.agent_type : null,
    }));
}
// the main turn is over: a Stop arrived and no prompt since (turnOpen, not the
// timestamps: a wake-up prompt can follow a Stop within the same millisecond)
const turnEnded = (s) => !s.turnOpen && Boolean(s.turnEndedAt);

// attention = a real ask: 'permission' | 'question' | 'input'. Notification types
// map onto it; idle_prompt (finished agent idling) and the rest are NOT asks.
const NOTIFY_ATTENTION = {
  permission_prompt: 'permission',
  elicitation_dialog: 'input',
  elicitation_url_dialog: 'input',
  agent_needs_input: 'input',
};
const ASK_TOOLS = new Set(['AskUserQuestion']); // claude's question-with-choices tool

// TaskCreate/TaskUpdate tool calls (PostToolUse) and TaskCreated/TaskCompleted
// hooks all land here; merged by id, 'deleted' removes
function upsertTask(tasks, id, patch) {
  const prev = tasks.find(t => t.id === id);
  if (patch.status === 'deleted') return prev ? tasks.filter(t => t.id !== id) : tasks;
  const next = { id, subject: '', description: null, status: 'pending', activeForm: null, ...prev };
  for (const [k, v] of Object.entries(patch)) if (v !== undefined && v !== null && v !== '') next[k] = v;
  const out = tasks.filter(t => t.id !== id);
  out.push(next);
  out.sort((a, b) => (Number(a.id) - Number(b.id)) || a.id.localeCompare(b.id));
  return out;
}

function failureDetails(body) {
  return typeof body.error_details === 'string' ? body.error_details.trim()
    : (body.error_details && typeof body.error_details.message === 'string' ? body.error_details.message.trim() : '');
}

function failureReason(body) {
  const base = typeof body.error === 'string' && body.error ? body.error.replace(/_/g, ' ') : 'turn failed';
  const det = failureDetails(body);
  return clip(det && det !== base ? `${base}: ${det}` : base, 200);
}

// claude's own wake-up prompt for a finished/failed background task
const isTaskNotification = (p) => typeof p === 'string' && /^\s*<task-notification>/.test(p);

// the raw failure kind + text (accounts.classifyFailure tells a usage limit apart)
function failureOf(body, now) {
  const type = (typeof body.error === 'string' && body.error) || (typeof body.error_type === 'string' && body.error_type) || null;
  const message = failureDetails(body) || (typeof body.message === 'string' ? body.message.trim() : '');
  return { reason: failureReason(body), at: now, type, message: clip(message, 1000) || null };
}

// A finished compaction (2026-10-12: a tab's meter dropped from 95 % to 13 % and
// looked like lost context; it was claude's auto-compact). `after` is filled by
// the first statusLine reading with a context % afterwards. The renderer shows
// it for a while (feedui COMPACT_NOTE_MS).
function compactEntry(c, ctx) {
  return {
    trigger: (c && c.trigger) || null,
    at: (c && c.at) || null,
    before: (c && typeof c.before === 'number') ? c.before : (ctx && typeof ctx.used === 'number' ? ctx.used : null),
    after: null,
  };
}

// The reasoning effort level: the statusLine sends { level: "medium" }, hook
// bodies a plain "high" (captured 2.1.294). One short lower-case word or null.
function readEffort(v) {
  const x = v && typeof v === 'object' ? v.level : v;
  return typeof x === 'string' && /^[a-z]{1,12}$/.test(x) ? x : null;
}

// reduce(state, 'sl', null, body) | reduce(state, 'hook', '<Event>', body)
// Returns the SAME object when nothing changed, so callers can skip the push.
// Every hook body carries session_id too: it is the exact termId → session map
// (index.cjs pins it — /clear, /resume and the picker all switch it).
// transcript_path rides along: a worktree tab's .jsonl is outside the repo's dir.
function reduce(state, kind, event, body, now = Date.now()) {
  const next = reduceCore(state, kind, event, body, now);
  if (kind !== 'hook' || !body) return next;
  const sid = typeof body.session_id === 'string' && body.session_id ? body.session_id : null;
  const tp = typeof body.transcript_path === 'string' && body.transcript_path ? body.transcript_path : null;
  // a subagent's events (agent_id) carry ITS effort, not the main thread's
  const eff = body.agent_id ? null : readEffort(body.effort);
  if ((sid && next.sessionId !== sid) || (tp && next.transcriptPath !== tp) || (eff && next.effort !== eff)) {
    return { ...next, sessionId: sid || next.sessionId, transcriptPath: tp || next.transcriptPath, effort: eff || next.effort };
  }
  return next;
}

function reduceCore(state, kind, event, body, now) {
  const s = state || emptyState();
  if (!body || typeof body !== 'object') return s;
  if (kind === 'sl') {
    const cw = body.context_window || {};
    const cu = cw.current_usage;
    // used_percentage is null until the first model response (and after
    // /compact until the next call): no data, not 0 %
    const pct = num(cw.used_percentage);
    const used = cu
      ? (cu.input_tokens || 0) + (cu.cache_creation_input_tokens || 0) + (cu.cache_read_input_tokens || 0)
      : (num(cw.total_input_tokens) || 0);
    const pc = body.prompt_cache;
    const cost = body.cost || {};
    return {
      ...s,
      model: body.model ? { id: body.model.id || null, name: body.model.display_name || body.model.id || null } : s.model,
      effort: readEffort(body.effort) || s.effort || null,
      context: pct === null ? null : { pct, used, size: num(cw.context_window_size) },
      cost: num(cost.total_cost_usd),
      linesAdded: num(cost.total_lines_added) || 0,
      linesRemoved: num(cost.total_lines_removed) || 0,
      sessionId: body.session_id || s.sessionId,
      transcriptPath: (typeof body.transcript_path === 'string' && body.transcript_path) || s.transcriptPath || null,
      sessionName: body.session_name || null,
      promptCache: pc && typeof pc === 'object'
        ? { warm: Boolean(pc.warm), ttl: pc.ttl || null, expiresAt: num(pc.expires_at), hitRatio: num(pc.hit_ratio) }
        : null,
      // windows can be absent on a tick (seen on the very first one): keep the last
      rateLimits: readLimits(body.rate_limits) || s.rateLimits,
      // a context % again means the compaction is over (PostCompact may not come)
      compacting: pct === null ? s.compacting : null,
      // the first reading after a compaction is its "after" size
      lastCompact: pct !== null && (s.compacting || (s.lastCompact && s.lastCompact.after === null))
        ? { ...(s.lastCompact && s.lastCompact.after === null ? s.lastCompact : compactEntry(s.compacting, s.context)), after: used }
        : s.lastCompact,
    };
  }
  if (kind !== 'hook') return s;
  const lastMsg = typeof body.last_assistant_message === 'string' ? clip(body.last_assistant_message, 2000) : s.lastMessage;
  // An open question/permission is closed only by the thread that asked: a
  // background subagent's tool calls kept clearing the MAIN agent's question
  // (the light left "needs you" seconds after the ask; 2026-10-31).
  const aid = body.agent_id ? String(body.agent_id) : null;
  const sameAsker = (st) => (st.askAgent || null) === aid;
  const dialogOpen = (st) => st.attention === 'permission' || st.attention === 'question';
  // A background subagent keeps calling tools after the main turn ended (its
  // events carry agent_id). That is background activity, not the tab's "now
  // doing": it goes to bgNow and never touches the turn's own state.
  if (body.agent_id && turnEnded(s) && (event === 'PreToolUse' || event === 'PostToolUse' || event === 'PostToolUseFailure')) {
    const next = { ...s, bgNow: event === 'PreToolUse' ? { tool: body.tool_name || '?', detail: toolDetail(body.tool_input) } : null };
    if (dialogOpen(s) && sameAsker(s)) next.attention = null; // its dialog was answered
    return next;
  }
  switch (event) {
    case 'PreToolUse': {
      const next = { ...s, nowDoing: { tool: body.tool_name || '?', detail: toolDetail(body.tool_input) } };
      if (ASK_TOOLS.has(body.tool_name)) { next.attention = 'question'; next.askAgent = aid; }
      // a new tool call OF THE SAME THREAD means its previous dialog is gone
      // (e.g. a denied permission, which fires no PostToolUse)
      else if (dialogOpen(s) && sameAsker(s)) next.attention = null;
      return next;
    }
    case 'PostToolUse':
    case 'PostToolUseFailure': {
      const next = { ...s, nowDoing: null };
      // the tool ran, so its permission dialog / question has been answered
      if (dialogOpen(s) && sameAsker(s)) next.attention = null;
      if (event !== 'PostToolUse') return next;
      const input = body.tool_input || {};
      if (body.tool_name === 'TodoWrite' && Array.isArray(input.todos)) {
        next.todos = input.todos.map(t => ({
          content: clip(String(t.content || ''), 200), status: t.status || 'pending', activeForm: clip(t.activeForm || '', 200) || null,
        }));
      } else if (body.tool_name === 'TaskCreate') {
        // fields seen live: tool_input {subject, description}, tool_response {task: {id, subject}}
        const resp = body.tool_response && typeof body.tool_response === 'object' ? body.tool_response : {};
        const id = resp.task && resp.task.id != null ? String(resp.task.id) : null;
        if (id) {
          next.tasks = upsertTask(s.tasks, id, {
            subject: clip(input.subject || resp.task.subject || '', 200),
            description: clip(input.description || '', 500),
            activeForm: clip(input.activeForm || '', 200),
          });
        }
      } else if (body.tool_name === 'TaskUpdate' && input.taskId != null) {
        // seen live: tool_input {taskId, status}; subject/activeForm when renamed
        next.tasks = upsertTask(s.tasks, String(input.taskId), {
          status: typeof input.status === 'string' ? input.status : undefined,
          subject: clip(input.subject || '', 200),
          activeForm: clip(input.activeForm || '', 200),
        });
      }
      return next;
    }
    case 'PermissionRequest':
      // arrives ~0.1 s after PreToolUse and carries the same tool: keep it as nowDoing
      return { ...s, attention: 'permission', askAgent: aid, nowDoing: { tool: body.tool_name || '?', detail: toolDetail(body.tool_input) } };
    case 'Notification': {
      const a = NOTIFY_ATTENTION[body.notification_type];
      return a && s.attention !== a ? { ...s, attention: a } : s;
    }
    case 'UserPromptSubmit': {
      // claude waking itself (<task-notification>, e.g. "agent X failed") is not
      // the user and proves nothing about the API: a wait for a SUBAGENT's
      // outage stays (index.cjs nudges the main agent once the API is back)
      const keepNet = Boolean(s.net && s.net.kind === 'subagent' && isTaskNotification(body.prompt));
      return { ...s, attention: null, failure: null, net: keepNet ? s.net : null, turnStartedAt: now, turnOpen: true };
    }
    case 'SubagentStart':
      return { ...s, subagents: (s.subagents || 0) + 1 };
    case 'SubagentStop': {
      // also fires for internal agents that never had a SubagentStart: floor at 0.
      // Its background_tasks still lists the agent that is stopping: drop it.
      const bg = bgRunning(body.background_tasks, body.agent_id)
        || (s.background || []).filter(t => t.id !== String(body.agent_id));
      const prev = s.background || [];
      const sameBg = bg.length === prev.length && bg.every((t, i) => t.id === prev[i].id);
      const subagents = Math.max(0, (s.subagents || 0) - 1);
      const bgNow = turnEnded(s) ? null : s.bgNow;
      // nothing changed (an internal agent's stop): same object, so no redraw
      if (sameBg && subagents === (s.subagents || 0) && bgNow === s.bgNow) return s;
      return { ...s, subagents, background: sameBg ? prev : bg, bgNow };
    }
    case 'Stop': {
      // the turn is over, but background subagents / shells may still be running
      const bg = bgRunning(body.background_tasks) || [];
      return {
        ...s, nowDoing: null, attention: null, failure: null, net: null, lastMessage: lastMsg, turnEndedAt: now, turnOpen: false,
        background: bg, bgNow: null, subagents: bg.filter(t => t.type === 'subagent').length,
      };
    }
    case 'StopFailure': {
      // a SUBAGENT failed (agent_id; seen 2026-10-10 in an internet drop): not
      // the tab's failure, and the main turn (if any) goes on. index.cjs handles
      // it straight from the hook (handleSubagentFailure); here the agent only
      // leaves the background list. No `failure`, so no ✕ light and no toast.
      if (body.agent_id) {
        const prev = s.background || [];
        const bg = prev.filter(t => t.id !== String(body.agent_id));
        return bg.length === prev.length ? s : { ...s, background: bg };
      }
      const bg = bgRunning(body.background_tasks) || [];
      return {
        ...s, nowDoing: null, attention: null, lastMessage: lastMsg, turnEndedAt: now, turnOpen: false,
        background: bg, bgNow: null, subagents: bg.filter(t => t.type === 'subagent').length,
        failure: failureOf(body, now),
      };
    }
    case 'TaskCreated':
    case 'TaskCompleted': {
      if (body.task_id == null) return s;
      return {
        ...s,
        tasks: upsertTask(s.tasks, String(body.task_id), {
          subject: clip(body.task_subject || '', 200),
          description: clip(body.task_description || '', 500),
          status: event === 'TaskCompleted' ? 'completed' : undefined,
        }),
      };
    }
    // compaction payloads are unverified live: only trigger is read, defensively.
    // `before` = the last context size seen (the statusLine's, just before it)
    case 'PreCompact':
      return { ...s, compacting: { trigger: typeof body.trigger === 'string' ? body.trigger : null, at: now, before: s.context ? s.context.used : null } };
    case 'PostCompact':
      return s.compacting ? { ...s, compacting: null, lastCompact: compactEntry(s.compacting, s.context) } : s;
    default:
      return s; // collected but not modeled
  }
}

// One line for "why does this agent need you" — tab light tooltip, activity
// strip, toast body. null when the feed has no reason (base state speaks alone).
function attentionText(s) {
  if (!s) return null;
  // a turn that failed because the internet is down: not a failure to act on
  if (s.net) return 'is waiting for the internet: continues automatically when it is back';
  // the claude.ai login session expired (seen live 2026-11-05: "Login reached
  // its time limit · Please run /login"): say what fixes it, not a bare kind
  if (s.failure && s.failure.type === 'authentication_failed') return 'turn failed: the Claude login expired — run /login in this tab';
  if (s.failure) return `turn failed: ${s.failure.reason}`;
  const what = s.nowDoing ? [s.nowDoing.tool, s.nowDoing.detail].filter(Boolean).join(' — ') : '';
  if (s.attention === 'permission') return what ? `needs permission: ${what}` : 'needs permission';
  if (s.attention === 'question') return 'is asking you a question';
  if (s.attention === 'input') return 'needs your input';
  return null;
}

// ---------- emit (throttled per term) ----------
// pushed/snapshotted states carry the computed attention line for the renderer
const withReason = (st) => ({ ...st, reason: attentionText(st) });

function flushTerm(termId) {
  const t = terms.get(termId);
  if (!t) return;
  t.timer = null;
  t.lastEmit = Date.now();
  try { listener(t.wsId, termId, withReason(t.state)); } catch (e) { logger.warn('feed listener: ' + e.message); }
}

function scheduleEmit(termId) {
  const t = terms.get(termId);
  if (!t || t.timer) return;
  const wait = Math.max(0, EMIT_MS - (Date.now() - (t.lastEmit || 0)));
  t.timer = setTimeout(() => flushTerm(termId), wait);
}

// the statusLine windows that are full (>= 100 %) now and were not in this tab's
// previous reading
function becameFull(prevRaw, raw) {
  const full = (w) => Boolean(w && num(w.used_percentage) !== null && w.used_percentage >= 100);
  if (!raw || typeof raw !== 'object') return [];
  return ['five_hour', 'seven_day'].filter(k => full(raw[k]) && !full(prevRaw && prevRaw[k])).map(k => raw[k]);
}

function ingest(termId, kind, event, body) {
  const wsId = resolveTerm(termId);
  if (!wsId) return false; // unknown term (stale claude, other process) — drop
  let t = terms.get(termId);
  if (!t) { t = { wsId, state: emptyState(), timer: null, lastEmit: 0 }; terms.set(termId, t); }
  t.wsId = wsId;
  try { activityListener(termId, kind, event); } catch (e) { logger.warn('activity listener: ' + e.message); }
  if (kind === 'hook') {
    try { hookListener(wsId, termId, event, body); } catch (e) { logger.warn('hook listener: ' + e.message); }
    // the rate-limit StopFailure body is unverified live: record its shape (keys +
    // error fields only, clipped) once per failure
    if (event === 'StopFailure' && body && typeof body === 'object') {
      const f = (v) => (typeof v === 'string' ? JSON.stringify(clip(v, 300)) : v && typeof v === 'object' ? JSON.stringify(v).slice(0, 300) : String(v));
      logger.info(`StopFailure body: term=${termId} keys=[${Object.keys(body).join(',')}] error=${f(body.error)} error_type=${f(body.error_type)} error_details=${f(body.error_details)}`);
    }
  }
  const next = reduce(t.state, kind, event, body);
  if (kind === 'sl') {
    let acct = 'login';
    try { acct = accountOf(termId) || 'login'; } catch {}
    const raw = body && body.rate_limits;
    // a full window (>= 100 %) means this account is out until its reset. Only
    // when this tab's reading just BECAME full: claude repeats its last reading
    // on every tick until its next API response, and such a stale 100 % must not
    // re-mark an account that was reset in the meantime (claude.ai "reset limits").
    const prevRaw = t.rawLimits; // this tab's previous raw reading
    if (raw && typeof raw === 'object') t.rawLimits = raw;
    for (const w of becameFull(prevRaw, raw)) {
      const until = num(w.resets_at) ? w.resets_at * 1000 : Date.now() + 60 * 60 * 1000;
      try { accounts.markExhausted(acct, until, 'limit reached'); } catch (e) { logger.warn('markExhausted: ' + e.message); }
    }
    // token accounts keep their own limits (accounts.json); only the logged-in
    // account's ticks feed the shared chip + limits.json
    // a tick that only repeats this tab's previous reading is no news (claude
    // repeats its last API response's numbers until the next one); a new one
    // merges with the shared value instead of replacing it
    const fresh = JSON.stringify(raw || null) !== JSON.stringify(prevRaw || null);
    const rl = acct === 'login' && fresh ? mergeLimits(limits, readLimits(raw)) : null;
    if (acct !== 'login' && raw) {
      try { accounts.setLimits(acct, raw); } catch (e) { logger.warn('account limits: ' + e.message); }
    }
    const key = rl ? JSON.stringify(rl) : '';
    if (rl && key !== limitsKey) {
      limits = rl;
      limitsKey = key;
      limitsAt = Date.now();
      try { U.ensureDir(U.dataRoot()); U.writeJsonAtomic(limitsFile(), { at: limitsAt, limits }); } catch (e) { logger.warn('limits.json write failed: ' + e.message); }
      try { limitsListener(limits); } catch (e) { logger.warn('limits listener: ' + e.message); }
    }
  }
  if (next === t.state) return true;
  t.state = next;
  scheduleEmit(termId);
  return true;
}

// ---------- background sessions ----------
// Claude Code can send a session to the BACKGROUND (its daemon runs it under
// `claude --bg-pty-host`). That process keeps the env it was started with, so it
// still posts to our feed with the tab's $VIBESPACE_TERM_ID, for days, on the
// account it started on. Seen 2026-10-09: a background agent from 10-06
// re-pinned its tab every few seconds (the tab's real conversation and its own
// alternated), and its weekly-limit failure marked the TAB's account as out.
// Claude's session registry (~/.claude/sessions/<pid>.json) says `kind: "bg"`
// for those, so their events are dropped here. Only a session id that differs
// from the last accepted one for the tab is looked up; normal traffic costs nothing.
const BG_KINDS = new Set(['bg', 'background']);
let sessionsDirOverride = null; // smoke
const sessionsDir = () => sessionsDirOverride
  || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(process.env.USERPROFILE || os.homedir(), '.claude'), 'sessions');
let kindScan = { at: 0, kinds: new Map(), pids: new Map() }; // sessionId -> kind / pid
function rescanKinds() {
  const kinds = new Map();
  const pids = new Map();
  try {
    for (const f of fs.readdirSync(sessionsDir())) {
      if (!/^\d+\.json$/.test(f)) continue;
      try {
        const j = JSON.parse(fs.readFileSync(path.join(sessionsDir(), f), 'utf8'));
        if (j && typeof j.sessionId === 'string') {
          kinds.set(j.sessionId, String(j.kind || ''));
          pids.set(j.sessionId, Number(j.pid) || Number(f.slice(0, -5)) || null);
        }
      } catch {} // a registry file being rewritten: next scan
    }
  } catch {} // no registry: nothing is background
  kindScan = { at: Date.now(), kinds, pids };
}
function sessionKind(sid) {
  const age = Date.now() - kindScan.at;
  if (age > 60000 || (!kindScan.kinds.has(sid) && age > 3000)) rescanKinds();
  return kindScan.kinds.get(sid) || null;
}
// Restore/unpark/resume: is this conversation a RUNNING background job right
// now? Claude refuses `claude --resume <id>` on one ("That session is running
// in the background"). A fresh registry read (at most one per 3 s), and the
// job's process must still exist: a crashed job can leave its file behind.
// → { pid } or null
function backgroundSession(sid) {
  if (!sid) return null;
  if (Date.now() - kindScan.at > 3000) rescanKinds();
  if (!BG_KINDS.has(kindScan.kinds.get(sid) || '')) return null;
  const pid = kindScan.pids.get(sid) || null;
  if (pid) {
    try { process.kill(pid, 0); } catch (e) { if (e && e.code === 'ESRCH') return null; } // EPERM = alive
  }
  return { pid };
}
const acceptedSid = new Map(); // termId -> last session id accepted for it
const droppedBg = new Set(); // "termId sid" already logged
function fromBackground(termId, sid) {
  if (!sid || acceptedSid.get(termId) === sid) return false;
  if (BG_KINDS.has(sessionKind(sid))) {
    const k = termId + ' ' + sid;
    if (!droppedBg.has(k)) {
      droppedBg.add(k);
      logger.info(`feed: dropping events of background session ${sid} that still reports as term=${termId}`);
    }
    return true;
  }
  acceptedSid.set(termId, sid);
  return false;
}

// ---------- server ----------
function handle(req, res) {
  let done = false;
  const reply = () => {
    if (done) return;
    done = true;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
  };
  if (req.method !== 'POST') { req.resume(); reply(); return; }
  const chunks = [];
  let size = 0;
  let over = false;
  req.on('data', (c) => {
    size += c.length;
    if (size > MAX_BODY) { over = true; chunks.length = 0; return; } // drain, don't keep
    chunks.push(c);
  });
  req.on('error', reply);
  req.on('end', () => {
    reply(); // answer first — parsing/reducing never delays claude
    if (over) return;
    try {
      const termId = String(req.headers['x-vs-term'] || '');
      if (!termId) return;
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return; } // bad JSON: ignore
      if (body && fromBackground(termId, typeof body.session_id === 'string' ? body.session_id : '')) return;
      if (pathname === '/sl') ingest(termId, 'sl', null, body);
      else if (pathname.startsWith('/hook/')) ingest(termId, 'hook', decodeURIComponent(pathname.slice(6)), body);
    } catch (e) {
      logger.warn('feed request failed: ' + e.message);
    }
  });
}

// start({ resolveTerm }) → Promise<{ port }>; port is null if listening failed
// (callers then leave the feed out of the settings file — no ECONNREFUSED spam)
function start(opts = {}) {
  if (typeof opts.resolveTerm === 'function') resolveTerm = opts.resolveTerm;
  seedLimits();
  if (server) return Promise.resolve({ port });
  return new Promise((resolve) => {
    const srv = http.createServer(handle);
    srv.keepAliveTimeout = 5000;
    srv.on('error', (e) => {
      logger.warn('claude feed server error: ' + e.message);
      if (!port) { server = null; resolve({ port: null }); }
    });
    srv.listen(0, '127.0.0.1', () => {
      server = srv;
      port = srv.address().port;
      logger.info(`claude feed listening on 127.0.0.1:${port}`);
      resolve({ port });
    });
  });
}

function stop() {
  if (server) { try { server.close(); } catch {} }
  server = null;
  port = null;
}

// ---------- settings injection (called by index.cjs ensureHookSettings) ----------
// Adds a statusLine command and HTTP hooks posting here, ON TOP of the existing
// command hooks (lights/toasts/badge keep working if the feed fails). No server →
// no feed entries at all: a dead port prints red ECONNREFUSED lines in the TUI.
const HOOK_EVENTS = [
  'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest',
  'Notification', 'Stop', 'StopFailure', 'SubagentStart', 'SubagentStop', 'PreCompact',
  'PostCompact', 'TaskCreated', 'TaskCompleted',
  // SessionStart never fires as an HTTP hook (verified live) — not listed
];

// the user's own statusLine command (~/.claude/settings.json), if any — ours
// replaces it for the session (--settings wins), so we hand its stdin on
function userStatusLineCommand(home = os.homedir()) {
  let s = null;
  try { s = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')); } catch {}
  const sl = s && s.statusLine;
  return sl && sl.type === 'command' && typeof sl.command === 'string' && sl.command.trim() ? sl.command : null;
}

// Runs in Git Bash. curl stays silent (stdout IS the visible status row), so with
// no user statusLine the row stays empty. NO refreshInterval: countdowns tick in
// the UI, and a spawn every few seconds × N agents is waste.
function statusLineCommand(p, userCmd) {
  const post = `curl -s -m 2 -X POST -H "x-vs-term: $VIBESPACE_TERM_ID" -H "Content-Type: application/json" --data-binary @- http://127.0.0.1:${p}/sl >/dev/null 2>&1`;
  if (!userCmd) return `${post}; exit 0`;
  // hand-off: the same stdin goes to the user's command, and ITS output is the row
  const quoted = "'" + userCmd.replace(/'/g, "'\\''") + "'";
  return `vs_user=${quoted}; vs_json=$(cat); printf '%s' "$vs_json" | ${post}; printf '%s' "$vs_json" | eval "$vs_user"`;
}

const httpHook = (p, ev) => ({
  type: 'http',
  url: `http://127.0.0.1:${p}/hook/${ev}`,
  headers: { 'x-vs-term': '$VIBESPACE_TERM_ID' },
  allowedEnvVars: ['VIBESPACE_TERM_ID'],
  timeout: 3, // the server answers at once; this only bounds a wedged main
});

function addSettings(settings, opts = {}) {
  const p = opts.port !== undefined ? opts.port : port;
  if (!p) return settings;
  const userCmd = opts.userCommand !== undefined ? opts.userCommand : userStatusLineCommand();
  settings.statusLine = { type: 'command', command: statusLineCommand(p, userCmd) };
  settings.hooks = settings.hooks || {};
  for (const ev of HOOK_EVENTS) {
    settings.hooks[ev] = [...(settings.hooks[ev] || []), { hooks: [httpHook(p, ev)] }];
  }
  return settings;
}

// API endpoint tabs only (ptyhost.writeEndpointSettings): PostModelSwitch says
// which tab switched model and to what ({ from_model, to_model,
// requested_model, source: 'picker'|'command'|… }, verified as an HTTP hook on
// 2.1.303). It fires only when the model really changes. main's model guard
// uses it to undo the global default claude saves on a /model pick there.
function modelSwitchHooks(p = port) {
  return p ? { PostModelSwitch: [{ hooks: [httpHook(p, 'PostModelSwitch')] }] } : {};
}

// a pty exited: its agent is gone, so is its feed
function forget(termId) {
  const t = terms.get(termId);
  if (t && t.timer) clearTimeout(t.timer);
  terms.delete(termId);
}

// the tab moved to another account: the old account's windows must not be read
// as the new one's (a 100 % window would mark the new account exhausted)
function clearRateLimits(termId) {
  const t = terms.get(termId);
  if (t && t.state && t.state.rateLimits) t.state = { ...t.state, rateLimits: null };
  if (t) t.rawLimits = null;
}

// Internet outage (index.cjs): the tab's failed turn waits for the network
// ({ since, failedAt, tries, target, kind? }) or not (null). kind 'subagent' =
// only a subagent failed: the renderer nudges the idle main agent instead of
// typing `continue`. It rides on the feed state so the renderer, the board and
// a reload see it like any other detail; the next UserPromptSubmit / Stop
// clears it in the reducer (a <task-notification> prompt keeps a subagent wait).
function setNet(termId, net) {
  const t = terms.get(termId);
  if (!t || !t.state) return false;
  if (!net && !t.state.net) return false;
  t.state = { ...t.state, net: net || null };
  scheduleEmit(termId);
  return true;
}

// every term state of a workspace + the account limits (renderer reload/re-attach)
function snapshot(wsId) {
  const out = {};
  for (const [termId, t] of terms) if (t.wsId === wsId) out[termId] = withReason(t.state);
  seedLimits(); // another process may have seen newer limits
  return { terms: out, limits, limitsAt: limits ? limitsAt : null };
}

module.exports = {
  mergeLimits, // smoke
  readEffort, // smoke
  fromBackground, // smoke
  backgroundSession,
  _setSessionsDir: (d) => { sessionsDirOverride = d; kindScan = { at: 0, kinds: new Map(), pids: new Map() }; acceptedSid.clear(); },
  start,
  stop,
  forget,
  clearRateLimits,
  setNet,
  _becameFull: becameFull,
  snapshot,
  reduce,
  failureOf,
  isTaskNotification,
  attentionText,
  addSettings,
  modelSwitchHooks,
  stateOf: (termId) => (terms.get(termId) || {}).state || null,
  port: () => port,
  limits: () => limits,
  onData: (fn) => { listener = fn; },
  onLimits: (fn) => { limitsListener = fn; },
  onHook: (fn) => { hookListener = fn; },
  onActivity: (fn) => { activityListener = fn; },
  setAccountResolver: (fn) => { accountOf = typeof fn === 'function' ? fn : () => 'login'; },
};
