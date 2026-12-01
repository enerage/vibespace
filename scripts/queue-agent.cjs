#!/usr/bin/env node
'use strict';
// Ask a VibeSpace workspace window to open a new agent with a first prompt
// (main/launchqueue.cjs). Plain node, no dependencies; any agent or a Windows
// scheduled task can run it.
//
//   node scripts/queue-agent.cjs --repo D:\Repositories\Foo --name "Foo · 05 task" \
//        --prompt "Read docs/x.md and do it." [--in 3m | --at 2026-11-27T09:00]
//   node scripts/queue-agent.cjs --repo D:RepositoriesFoo --rename "Foo · 05 task" --to "Task"
//   node scripts/queue-agent.cjs --list
//
// --rename renames the ONE open tab with exactly that name (like typing the
// new name yourself: it is never auto-renamed afterwards, and the claude
// session's name follows when the agent is idle). A miss is logged as
// "launch queue: rename … skipped: <why>" in the window's log.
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
      const what = j.kind === 'rename' ? `rename "${j.from}" → "${j.to}"` : j.name;
      console.log(`${new Date(j.notBefore).toLocaleString()}  ${what}  (${j.repo})`);
    } catch {}
  }
  if (!names.length) console.log('(queue is empty)');
  process.exit(0);
}

if (typeof a.repo !== 'string') fail('--repo <path> is required');
const renaming = a.rename !== undefined;
if (renaming) {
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
const item = renaming
  ? { id: crypto.randomUUID(), kind: 'rename', repo, from: a.rename.trim(), to: a.to.trim(), notBefore, addedAt: Date.now() }
  : {
    id: crypto.randomUUID(),
    repo,
    name: typeof a.name === 'string' ? a.name : 'agent',
    prompt: a.prompt.trim(),
    notBefore,
    addedAt: Date.now(),
  };
fs.mkdirSync(dir, { recursive: true });
// write + rename, so the app never reads a half-written request
const tmp = path.join(dir, item.id + '.tmp');
fs.writeFileSync(tmp, JSON.stringify(item, null, 2));
fs.renameSync(tmp, path.join(dir, item.id + '.json'));
console.log(renaming
  ? `queued rename "${item.from}" → "${item.to}" for ${repo} (applied within ~10 s while its window is open)`
  : `queued "${item.name}" for ${repo} at ${new Date(notBefore).toLocaleString()}`);
