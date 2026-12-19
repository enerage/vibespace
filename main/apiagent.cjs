'use strict';
// API agent (Windows): the key + the command line for an agent that runs
// Claude Code headless on an Anthropic API key (main/apiagent-cli.cjs).
//
// Why headless: a Max/Ultra plan's monthly API credit covers the Agent SDK
// (`claude -p`) but refuses interactive Claude Code ("Credit balance too low",
// tested 2026-12-19). So this is NOT an account in accounts.cjs: an account
// would give interactive tabs, which that money doesn't pay for.
//
// The key: DPAPI blob <dataRoot>/api-agent-key.dpapi (the same file the CLI
// reads), plus <dataRoot>/api-agent.json { addedAt, tail } for ⚙ to show.
// The key never goes to the renderer and is never logged.
const fs = require('node:fs');
const path = require('node:path');
const U = require('./util.cjs');
const accounts = require('./accounts.cjs');
const logger = require('./logger.cjs');

const KEY_RE = /^sk-ant-[A-Za-z0-9_-]{20,}$/;
const SESSION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODEL_RE = /^[A-Za-z0-9._\-[\]]{1,60}$/;

const keyFile = () => path.join(U.dataRoot(), 'api-agent-key.dpapi');
const metaFile = () => path.join(U.dataRoot(), 'api-agent.json');
const supported = () => process.platform === 'win32';

function state() {
  if (!supported()) return { supported: false, hasKey: false };
  const hasKey = fs.existsSync(keyFile());
  let meta = {};
  if (hasKey) { try { meta = U.readJson(metaFile(), {}) || {}; } catch {} }
  return { supported: true, hasKey, addedAt: meta.addedAt || null, tail: meta.tail || null };
}

async function setKey(raw) {
  if (!supported()) return { ok: false, error: 'API agents are Windows-only for now.' };
  const key = String(raw || '').replace(/\s+/g, '');
  if (!KEY_RE.test(key)) return { ok: false, error: "That doesn't look like an Anthropic API key (it starts with sk-ant-)." };
  if (/^sk-ant-oat/i.test(key)) return { ok: false, error: 'That is a subscription token (sk-ant-oat…): add it under Claude subscription instead.' };
  let blob;
  try { blob = await accounts.encrypt(key); } catch (e) { logger.warn(`api agent: encrypt failed (${e.message})`); return { ok: false, error: 'Could not encrypt the key: ' + e.message }; }
  U.ensureDir(U.dataRoot());
  const tmp = keyFile() + '.tmp';
  fs.writeFileSync(tmp, blob);
  fs.renameSync(tmp, keyFile());
  U.writeJsonAtomic(metaFile(), { addedAt: Date.now(), tail: key.slice(-4) });
  logger.info('api agent: key saved');
  return { ok: true, state: state() };
}

function clearKey() {
  for (const f of [keyFile(), metaFile()]) { try { fs.rmSync(f, { force: true }); } catch {} }
  try { fs.rmSync(metaFile() + '.bak', { force: true }); } catch {}
  logger.info('api agent: key removed');
  return state();
}

// PowerShell single quotes: only ' needs doubling
const psq = (s) => `'${String(s).replace(/'/g, "''")}'`;
// one argument inside Start-Process's -ArgumentList string (Windows PowerShell
// joins the list with spaces and quotes nothing): double quotes, which no
// Windows path, session id or model name we pass can contain
const winArg = (s) => `"${String(s)}"`;

// the line typed into the tab's PowerShell. ELECTRON_RUN_AS_NODE makes our own
// electron/VibeSpace exe a node (no separate node install needed); it is set
// for the call and removed afterwards, and the CLI strips it from claude's env.
// Start-Process -NoNewWindow -Wait, not `& exe`: electron.exe is a
// GUI-subsystem program, so `&` does NOT wait for it and PSReadLine kept
// reading the console beside it, eating keystrokes (seen 2026-12-19).
function command({ resume = null, model = null } = {}, exe = process.execPath, script = path.join(__dirname, 'apiagent-cli.cjs')) {
  if (!supported()) throw new Error('API agents are Windows-only for now.');
  const args = [];
  if (resume) {
    if (!SESSION_RE.test(String(resume))) throw new Error('bad session id');
    args.push('--resume', String(resume));
  }
  if (model) {
    if (!MODEL_RE.test(String(model))) throw new Error('bad model name');
    args.push('--model', String(model));
  }
  if (/"/.test(exe + script)) throw new Error('bad path');
  const list = [script, ...args].map(winArg).join(' ');
  return `& { $env:ELECTRON_RUN_AS_NODE = '1'; $env:API_AGENT_CONSOLE = '1'; `
    + `try { Start-Process -FilePath ${psq(exe)} -ArgumentList ${psq(list)} -NoNewWindow -Wait } `
    + `finally { Remove-Item Env:ELECTRON_RUN_AS_NODE, Env:API_AGENT_CONSOLE -ErrorAction SilentlyContinue } }`;
}

module.exports = { state, setKey, clearKey, command, SESSION_RE, KEY_RE };
