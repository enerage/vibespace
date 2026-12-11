#!/usr/bin/env node
'use strict';
// Ask a VibeSpace workspace window to open a new agent with a first prompt
// (main/launchqueue.cjs). Plain node, no dependencies; any agent or a Windows
// scheduled task can run it.
//
//   node scripts/queue-agent.cjs --repo D:\Repositories\Foo --name "Foo · 05 task" \
//        --prompt "Read docs/x.md and do it." [--in 3m | --at 2026-11-27T09:00]
//   node scripts/queue-agent.cjs --repo D:RepositoriesFoo --rename "Foo · 05 task" --to "Task"
//   node scripts/queue-agent.cjs --repo D:\Repositories\Foo --close "Task" [--force]
//   node scripts/queue-agent.cjs --repo D:\Repositories\Foo --close-session <claude session id> [--force]
//   node scripts/queue-agent.cjs --repo D:\Repositories\Foo --list-tabs
//   node scripts/queue-agent.cjs --list
//
// --rename renames the ONE open tab with exactly that name (like typing the
// new name yourself: it is never auto-renamed afterwards, and the claude
// session's name follows when the agent is idle). A miss is logged as
// "launch queue: rename … skipped: <why>" in the window's log.
//
// Launches are CLAUDE ONLY by default: while no Claude account has room the
// request waits (log: "launch queue: … waits"), it never starts on the z.ai
// GLM fallback. --allow-glm lets it start on an API endpoint account too.
//
// --close closes the ONE open tab with exactly that name (or whose claude
// session id starts with the given 8+ characters), like clicking its ✕: the
// conversation stays saved and can be resumed. A busy agent (working, waiting
// for an answer, background work running) is skipped unless --force. The
// result is logged as "launch queue: closed …" / "close … skipped: <why>".
// --list-tabs prints the window's agent tabs (name, idle/busy, session id) from
// its board file (needs the window open).
//
// The window of that repo must be open; the request waits for it up to a day.
// The prompt becomes claude's first argument: double quotes, $, backticks and
// line breaks are removed on the way, so keep it one plain line.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const dir = path.join(process.env.VIBESPACE_HOME || path.join(os.homedir(), '.vibespace'), 'launch-queue');

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    out[k] = v;
  }
  return out;
}

// "90s" | "3m" | "2h" → ms
function duration(s) {
  const m = /^(\d+(?:\.\d+)?)\s*(s|m|h)?$/i.exec(String(s || '').trim());
  if (!m) return null;
  return Number(m[1]) * ({ s: 1000, m: 60000, h: 3600000 }[(m[2] || 'm').toLowerCase()]);
}

function fail(msg) {
  console.error('queue-agent: ' + msg);
  process.exit(1);
}

const a = args(process.argv.slice(2));
if (a.list) {
  let names = [];
  try { names = fs.readdirSync(dir).filter(n => n.endsWith('.json')); } catch {}
  for (const n of names) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
      const what = j.kind === 'rename' ? `rename "${j.from}" → "${j.to}"`
        : j.kind === 'close' ? `close ${j.from ? '"' + j.from + '"' : 'session ' + j.session}${j.force ? ' (force)' : ''}` : j.name;
      console.log(`${new Date(j.notBefore).toLocaleString()}  ${what}  (${j.repo})`);
    } catch {}
  }
  if (!names.length) console.log('(queue is empty)');
  process.exit(0);
}

if (typeof a.repo !== 'string') fail('--repo <path> is required');
if (a['list-tabs']) {
  const home = process.env.VIBESPACE_HOME || path.join(os.homedir(), '.vibespace');
  let reg = null;
  try { reg = JSON.parse(fs.readFileSync(path.join(home, 'workspaces.json'), 'utf8')); } catch { fail('no workspaces.json in ' + home); }
  const norm = (p) => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
  const ws = (reg.workspaces || []).find(w => norm(w.repoPath) === norm(a.repo));
  if (!ws) fail('no VibeSpace workspace for ' + path.resolve(a.repo));
  let b = null;
  try { b = JSON.parse(fs.readFileSync(path.join(home, 'board', ws.id + '.json'), 'utf8')); } catch { fail(`${ws.name}: window not open (no board file)`); }
  const age = Date.now() - (b.updatedAt || 0);
  if (age > 2 * 60 * 1000) console.log(`(board file is ${Math.round(age / 60000)} min old: the window may be closed)`);
  for (const ag of b.agents || []) {
    const busy = ag.status === 'working' ? 'busy: working'
      : ag.status === 'waiting' ? 'busy: waiting for you'
      : ag.background ? 'busy: background work' : 'idle';
    console.log(`${ag.name}  |  ${busy}  |  session ${ag.sessionId || '-'}`);
  }
  if (!(b.agents || []).length) console.log('(no agent tabs)');
  process.exit(0);
}
const closing = a.close !== undefined || a['close-session'] !== undefined;
const renaming = a.rename !== undefined;
if (closing) {
  if (a.close !== undefined && (typeof a.close !== 'string' || !a.close.trim())) fail('--close "<exact tab name>" needs the name');
  if (a['close-session'] !== undefined && !/^[0-9a-f-]{8,40}$/i.test(String(a['close-session']))) fail('--close-session takes a claude session id (8+ hex characters)');
} else if (renaming) {
  if (typeof a.rename !== 'string' || !a.rename.trim()) fail('--rename "<current tab name>" needs the name');
  if (typeof a.to !== 'string' || !a.to.trim()) fail('--to "<new name>" is required with --rename');
} else if (typeof a.prompt !== 'string' || !a.prompt.trim()) fail('--prompt "<first message>" is required');
const repo = path.resolve(a.repo);
if (!fs.existsSync(repo)) fail(`repo not found: ${repo}`);
let notBefore = Date.now();
if (typeof a.in === 'string') {
  const d = duration(a.in);
  if (d === null) fail(`--in takes 90s, 3m or 2h, got "${a.in}"`);
  notBefore += d;
} else if (typeof a.at === 'string') {
  const t = Date.parse(a.at);
  if (!Number.isFinite(t)) fail(`--at takes a date like 2026-11-27T09:00, got "${a.at}"`);
  notBefore = t;
}
const item = closing
  ? {
    id: crypto.randomUUID(), kind: 'close', repo,
    ...(typeof a.close === 'string' ? { from: a.close.trim() } : { session: String(a['close-session']).trim() }),
    force: a.force === true, notBefore, addedAt: Date.now(),
  }
  : renaming
  ? { id: crypto.randomUUID(), kind: 'rename', repo, from: a.rename.trim(), to: a.to.trim(), notBefore, addedAt: Date.now() }
  : {
    id: crypto.randomUUID(),
    repo,
    name: typeof a.name === 'string' ? a.name : 'agent',
    prompt: a.prompt.trim(),
    provider: a['allow-glm'] ? 'any' : 'claude',
    notBefore,
    addedAt: Date.now(),
  };
fs.mkdirSync(dir, { recursive: true });
// write + rename, so the app never reads a half-written request
const tmp = path.join(dir, item.id + '.tmp');
fs.writeFileSync(tmp, JSON.stringify(item, null, 2));
fs.renameSync(tmp, path.join(dir, item.id + '.json'));
console.log(closing
  ? `queued close of ${item.from ? '"' + item.from + '"' : 'session ' + item.session}${item.force ? ' (force)' : ''} for ${repo} (within ~10 s while its window is open; busy agents are skipped unless --force)`
  : renaming
  ? `queued rename "${item.from}" → "${item.to}" for ${repo} (applied within ~10 s while its window is open)`
  : `queued "${item.name}" for ${repo} at ${new Date(notBefore).toLocaleString()}`);
