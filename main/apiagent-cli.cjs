'use strict';
// API agent: a Claude Code agent run headless (`claude -p`, stream-json in and
// out) on an Anthropic API key, for days when every subscription is out.
//
// Why headless: the monthly API credit of a Max/Ultra plan covers the Agent SDK
// (headless `claude -p`) but not interactive Claude Code. Tested 2026-12-19 with
// the owner's key: `claude -p` answered, an interactive session got "Credit
// balance too low". Anthropic decides that per request, so this can stop
// working whenever they change it; the error then shows here as it is.
//
// VibeSpace runs it in a tab (+ ▾ → New agent on API credit; tab menu →
// Continue on API credit): main/apiagent.cjs types `<electron> <this file>`
// with ELECTRON_RUN_AS_NODE=1, and the key comes from ⚙ → + Add account →
// Claude API key. By hand: node scripts/api-agent.cjs [--set-key]
//   --resume <id>  continue a conversation (also one from a subscription tab)
//   --model opus|sonnet|haiku|<id> (default opus) · --budget <usd> (stop this run past it)
// Inside VibeSpace (VIBESPACE_TERM_ID set) it prints the session id as an OSC
// 7777 marker that xterm ignores and the tab saves, so a restart resumes it.
//
// Conversations land in the normal ~/.claude/projects, so `claude --resume <id>`
// continues them on a subscription later. Permission mode is `auto` with no one
// to ask: what auto mode blocks is denied and the agent is told so.
// Keys: Enter sends · a line ending in \ continues on the next line ·
// Ctrl+C stops the running turn, Ctrl+C at the prompt (or /exit) quits.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const tty = require('node:tty');
const { spawn, spawnSync } = require('node:child_process');

const dataRoot = process.env.VIBESPACE_HOME || path.join(os.homedir(), '.vibespace');
const KEY_FILE = path.join(dataRoot, 'api-agent-key.dpapi');
const psExe = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const DPAPI_LOAD = "[void][Reflection.Assembly]::LoadWithPartialName('System.Security')";
const ENCRYPT_PS = `${DPAPI_LOAD}; $t = [Console]::In.ReadToEnd().Trim(); `
  + `$b = [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($t), $null, 'CurrentUser'); `
  + `[Console]::Out.Write(-join ($b | ForEach-Object { $_.ToString('x2') }))`;
const DECRYPT_PS = `${DPAPI_LOAD}; $h = [IO.File]::ReadAllText($env:VS_BLOB).Trim(); `
  + `$bytes = [byte[]]::new($h.Length / 2); `
  + `for ($i = 0; $i -lt $bytes.Length; $i++) { $bytes[$i] = [Convert]::ToByte($h.Substring($i * 2, 2), 16) }; `
  + `[Console]::Out.Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, 'CurrentUser')))`;

const C = { dim: (s) => `\x1b[2m${s}\x1b[0m`, cyan: (s) => `\x1b[36m${s}\x1b[0m`, red: (s) => `\x1b[31m${s}\x1b[0m`, green: (s) => `\x1b[32m${s}\x1b[0m`, bold: (s) => `\x1b[1m${s}\x1b[0m` };
const KEY_RE = /^sk-ant-[A-Za-z0-9_-]{20,}$/;

// Typed input. In a VibeSpace tab the CLI runs as our electron exe with
// ELECTRON_RUN_AS_NODE, and electron.exe is a GUI-subsystem program: its fd 0
// is not the console, so process.stdin hits EOF at once (seen 2026-12-19: the
// REPL quit before the first prompt). main sets API_AGENT_CONSOLE=1 and the
// console's own input (CONIN$) is read instead.
function inputStream() {
  if (process.platform === 'win32' && process.env.API_AGENT_CONSOLE === '1' && !tty.isatty(0)) {
    try {
      const fd = fs.openSync('\\\\.\\CONIN$', 'r+');
      if (tty.isatty(fd)) return new tty.ReadStream(fd);
      fs.closeSync(fd);
    } catch {}
  }
  return process.stdin;
}

// Pastes. Every line break in pasted text reached readline as Enter, so the
// first line went to the agent on its own and the rest printed "still
// working" lines (2026-12-19, "I tried to paste and got a lot of new lines").
// A paste is kept whole: bracketed paste (ESC[200~ … ESC[201~) when the
// terminal sends it, else a burst (a chunk with a line break and more text
// after it, plus whatever follows within 40 ms). Multi-line text becomes a
// placeholder in the prompt, "[pasted #1 · 12 lines]", and goes out in full
// when you press Enter, like Claude Code's own "[Pasted text #1]".
const PASTE_RE = /\[pasted #(\d+) · \d+ lines\]/g;
function pasteAware(src, onPaste) {
  const { PassThrough } = require('node:stream');
  const out = new PassThrough();
  out.isTTY = Boolean(src.isTTY);
  out.setRawMode = (m) => { if (typeof src.setRawMode === 'function') src.setRawMode(m); return out; };
  let bracketed = false;
  let burst = null; // pending burst text
  let timer = null;
  const flushBurst = () => { timer = null; const s = burst; burst = null; if (s !== null) out.write(onPaste(s)); };
  src.on('data', (chunk) => {
    let s = chunk.toString('utf8');
    while (s.length) {
      if (bracketed) {
        const j = s.indexOf('\x1b[201~');
        burst = (burst || '') + (j < 0 ? s : s.slice(0, j));
        if (j < 0) return;
        s = s.slice(j + 6);
        bracketed = false;
        flushBurst();
        continue;
      }
      const i = s.indexOf('\x1b[200~');
      if (i >= 0) {
        if (i > 0) out.write(s.slice(0, i));
        if (burst !== null) { clearTimeout(timer); flushBurst(); }
        s = s.slice(i + 6);
        bracketed = true;
        burst = '';
        continue;
      }
      if (burst !== null) { burst += s; clearTimeout(timer); timer = setTimeout(flushBurst, 40); return; }
      // a typed Enter is a lone "\r"; text around a line break = pasted
      if (/[\r\n]./.test(s)) { burst = s; timer = setTimeout(flushBurst, 40); return; }
      out.write(s);
      return;
    }
  });
  src.on('end', () => { if (burst !== null) flushBurst(); out.end(); });
  return out;
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function saveKey(key) {
  const r = spawnSync(psExe(), ['-NoProfile', '-NonInteractive', '-Command', ENCRYPT_PS], { input: key, encoding: 'utf8', windowsHide: true });
  const blob = (r.stdout || '').trim();
  if (r.status !== 0 || !/^[0-9a-f]{40,}$/i.test(blob)) throw new Error('could not encrypt the key (DPAPI)');
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.writeFileSync(KEY_FILE + '.tmp', blob);
  fs.renameSync(KEY_FILE + '.tmp', KEY_FILE);
}

function loadKey() {
  if (process.env.API_AGENT_KEY && KEY_RE.test(process.env.API_AGENT_KEY.trim())) return process.env.API_AGENT_KEY.trim();
  if (!fs.existsSync(KEY_FILE)) return null;
  const r = spawnSync(psExe(), ['-NoProfile', '-NonInteractive', '-Command', DECRYPT_PS], { encoding: 'utf8', windowsHide: true, env: { ...process.env, VS_BLOB: KEY_FILE } });
  const key = (r.stdout || '').trim();
  return r.status === 0 && KEY_RE.test(key) ? key : null;
}

// ---- cost + context (pure parts are exported for smoke) ----
// claude's result.total_cost_usd is the SESSION's running cost, and a resume
// RESTORES it from the transcript's last {"type":"cost-state","totalCostUSD"}
// line, which also counts the conversation's earlier turns on a subscription
// (seen 2026-12-19: one turn on a resumed 640k-token conversation showed
// "$279.68" = restored 275.15 + 4.53 for the turn). So a turn's cost is the
// difference between two totals, the first one measured from that restored base.
function lastCostState(text) {
  let base = 0;
  for (const line of String(text || '').split('\n')) {
    if (!line.includes('"cost-state"')) continue;
    try { const j = JSON.parse(line); if (j && j.type === 'cost-state' && typeof j.totalCostUSD === 'number') base = j.totalCostUSD; } catch {}
  }
  return base;
}
// tokens the model reads per step = everything sent: fresh + cached + newly cached
function contextOf(usage) {
  if (!usage) return 0;
  return (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0);
}
const kTokens = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : Math.round(n / 1000) + 'k');
const money = (n) => (n < 0.995 ? '$' + n.toFixed(3) : '$' + n.toFixed(2));
// claude's own path: ~/.claude/projects/<cwd, every non-alphanumeric char → ->/<id>.jsonl
function transcriptFile(cwd, id) {
  return path.join(os.homedir(), '.claude', 'projects', String(cwd).replace(/[^a-zA-Z0-9]/g, '-'), id + '.jsonl');
}
// the tail is enough: claude appends a cost-state line at the end of each process
function tailOf(file, bytes = 4 * 1024 * 1024) {
  let fd = null;
  try {
    const st = fs.statSync(file);
    const len = Math.min(st.size, bytes);
    const buf = Buffer.alloc(len);
    fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, len, st.size - len);
    return buf.toString('utf8');
  } catch { return ''; } finally { if (fd !== null) try { fs.closeSync(fd); } catch {} }
}
// the last main-thread request's context size in a transcript tail
function lastContext(text) {
  let ctx = 0;
  for (const line of String(text || '').split('\n')) {
    if (!line.includes('"assistant"') || !line.includes('"usage"')) continue;
    try { const j = JSON.parse(line); if (j && j.type === 'assistant' && !j.isSidechain && j.message && j.message.usage) ctx = contextOf(j.message.usage) || ctx; } catch {}
  }
  return ctx;
}

function claudeExe() {
  const r = spawnSync('where.exe', ['claude.exe'], { encoding: 'utf8', windowsHide: true });
  const first = (r.stdout || '').split(/\r?\n/).map(s => s.trim()).find(Boolean);
  return first || 'claude.exe';
}

// one-line summary of a tool call
function toolLine(name, input) {
  const i = input || {};
  const pick = i.command || i.file_path || i.path || i.pattern || i.url || i.query || i.description || i.prompt || '';
  const s = String(pick).replace(/\s+/g, ' ');
  return `${name}(${s.length > 110 ? s.slice(0, 110) + '…' : s})`;
}

function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(b => (b && b.type === 'text' ? b.text : '')).join('\n');
  return '';
}

async function main() {
  if (process.argv.includes('--set-key')) {
    const rl = readline.createInterface({ input: inputStream(), output: process.stdout });
    const key = (await new Promise(res => rl.question('Paste the API key (sk-ant-…) and press Enter: ', res))).replace(/\s+/g, '');
    rl.close();
    if (!KEY_RE.test(key)) { console.log(C.red('That does not look like an Anthropic API key.')); process.exit(1); }
    saveKey(key);
    console.log(C.green(`Saved (encrypted for this Windows user) in ${KEY_FILE}`));
    return;
  }
  const key = loadKey();
  if (!key) { console.log(C.red('No API key yet: ⚙ → + Add account → Claude API key (or node scripts/api-agent.cjs --set-key)')); process.exit(1); }

  const model = arg('--model') || 'opus';
  const resume = arg('--resume');
  const budget = arg('--budget');
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--permission-mode', 'auto', '--permission-prompts', 'none', '--model', model];
  if (resume) args.push('--resume', resume);
  if (budget) args.push('--max-budget-usd', String(Number(budget)));

  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_BASE_URL|ANTHROPIC_API_KEY|CLAUDE_CONFIG_DIR|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT|CLAUDE_CODE_CHILD_SESSION|API_AGENT_KEY|API_AGENT_CONSOLE|ELECTRON_RUN_AS_NODE)$/i.test(k)) delete env[k];
  }
  env.ANTHROPIC_API_KEY = key;

  // detached = its own hidden console on Windows: claude can't write stray lines
  // into ours or read our keystrokes; it talks only through the pipes. A tab
  // close still ends it (ptyhost kills the whole process tree).
  const child = spawn(claudeExe(), args, { cwd: process.cwd(), env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform === 'win32' });
  let sessionId = resume || null;
  let busy = false;
  // cost baseline: what claude will report before this process spent anything
  let costBase = 0;
  if (resume) {
    const tail = tailOf(transcriptFile(process.cwd(), resume));
    costBase = lastCostState(tail);
    const ctx = lastContext(tail);
    if (ctx >= 150000) console.log(C.dim(`(this conversation is ${kTokens(ctx)} tokens long: every step re-reads it, so each step costs more than in a fresh agent)`));
  }
  const costStart = costBase;
  let turnContext = 0;
  let closed = false;
  let initShown = false;
  const pastes = new Map(); // n -> full pasted text, until it is sent
  let pasteNo = 0;
  const onPaste = (raw) => {
    const text = raw.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
    if (!text.includes('\n')) return text; // one line: typed in as is, Enter still yours
    pasteNo += 1;
    pastes.set(pasteNo, text);
    return `[pasted #${pasteNo} · ${text.split('\n').length} lines]`;
  };
  const rl = readline.createInterface({ input: pasteAware(inputStream(), onPaste), output: process.stdout, prompt: C.cyan('› ') });
  // ask the terminal for bracketed paste; off again on exit, the shell sets its own
  if (process.stdout.isTTY) {
    process.stdout.write('\x1b[?2004h');
    process.on('exit', () => { try { process.stdout.write('\x1b[?2004l'); } catch {} });
  }
  const send = (obj) => { if (!closed) child.stdin.write(JSON.stringify(obj) + '\n'); };

  console.log(C.bold('API agent') + C.dim(` · ${process.cwd()} · model ${model}${resume ? ` · resuming ${resume}` : ''}${budget ? ` · budget $${budget}` : ''}`));
  console.log(C.dim('Enter sends · end a line with \\ to continue · Ctrl+C stops a turn · /exit quits'));

  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      handle(m);
    }
  });
  let errBuf = '';
  child.stderr.on('data', (c) => { errBuf += c.toString('utf8'); if (errBuf.length > 20000) errBuf = errBuf.slice(-20000); });
  child.on('close', (code) => {
    closed = true;
    if (errBuf.trim()) console.log(C.red(errBuf.trim().split(/\r?\n/).slice(-8).join('\n')));
    console.log(C.dim(`\nclaude exited (${code}).${sessionId ? ` Conversation ${sessionId}: the tab menu continues it here or on a Claude subscription (claude --resume ${sessionId}).` : ''}`));
    process.exit(code || 0);
  });

  function handle(m) {
    if (m.type === 'system' && m.subtype === 'init') {
      // claude repeats init at every turn: show it once
      if (initShown) return;
      initShown = true;
      sessionId = m.session_id || sessionId;
      const src = m.apiKeySource || '?';
      console.log(C.dim(`session ${sessionId} · ${m.model || model} · key: ${src} · permissions: ${m.permissionMode || '?'}`));
      if (src !== 'ANTHROPIC_API_KEY') console.log(C.red(`Warning: claude says the key source is "${src}", not the API key.`));
      if (process.env.VIBESPACE_TERM_ID && /^[0-9a-f-]{36}$/i.test(sessionId || '')) process.stdout.write(`\x1b]7777;vibespace-api-session;${sessionId}\x07`);
      return;
    }
    if (m.type === 'assistant' && m.message && Array.isArray(m.message.content)) {
      if (m.parent_tool_use_id) return; // a subagent's own steps
      turnContext = contextOf(m.message.usage) || turnContext;
      for (const b of m.message.content) {
        if (b.type === 'text' && b.text.trim()) console.log('\n' + b.text.trim());
        else if (b.type === 'tool_use') console.log(C.green('⏺ ') + toolLine(b.name, b.input));
      }
      return;
    }
    if (m.type === 'user' && m.message && Array.isArray(m.message.content)) {
      if (m.parent_tool_use_id) return;
      for (const b of m.message.content) {
        if (b.type !== 'tool_result') continue;
        const t = resultText(b.content).trim();
        const first = t.split(/\r?\n/)[0] || '';
        const n = t ? t.split(/\r?\n/).length : 0;
        console.log(C.dim(`  ⎿ ${b.is_error ? 'error: ' : ''}${first.slice(0, 140)}${n > 1 ? ` (+${n - 1} lines)` : ''}`));
      }
      return;
    }
    if (m.type === 'result') {
      busy = false;
      let costText = '';
      if (typeof m.total_cost_usd === 'number') {
        const turn = Math.max(0, m.total_cost_usd - costBase);
        costBase = m.total_cost_usd;
        costText = ` · ≈${money(turn)} this turn · ≈${money(Math.max(0, m.total_cost_usd - costStart))} since this tab started`;
      }
      const bad = m.is_error || (m.subtype && m.subtype !== 'success');
      if (bad) console.log(C.red(`\n${m.subtype || 'error'}${m.result ? ': ' + String(m.result).slice(0, 400) : ''}`));
      console.log(C.dim(`\n· turn done · ${m.num_turns || '?'} steps${costText}${turnContext ? ` · context ${kTokens(turnContext)}` : ''} (estimate)`));
      turnContext = 0;
      if (queued.length && !closing && !closed) {
        const next = queued.join('\n\n');
        queued = [];
        pastes.clear();
        console.log(C.dim('(sending what you queued)'));
        busy = true;
        send({ type: 'user', message: { role: 'user', content: next } });
        return;
      }
      if (closing) child.stdin.end(); else rl.prompt();
    }
  }

  let closing = false;
  rl.on('close', () => { closing = true; if (!busy) child.stdin.end(); });
  let pending = [];
  let contHinted = false;
  let queued = [];
  const expand = (s) => s.replace(PASTE_RE, (m, n) => (pastes.has(Number(n)) ? pastes.get(Number(n)) : m));
  rl.on('line', (line) => {
    if (busy) {
      // typed (or pasted) during a turn: kept and sent when the turn ends
      const q = expand(line).trim();
      if (q) { queued.push(q); console.log(C.dim('(queued: sent when this turn ends · Ctrl+C stops the turn)')); }
      return;
    }
    if (line.endsWith('\\')) {
      pending.push(line.slice(0, -1));
      // a lone "\" looked like a hang ("… " and nothing else, 2026-12-19): say once what it does
      if (!contHinted) { contHinted = true; console.log(C.dim('(more lines: end a line without \\ to send it all, or Ctrl+C to drop it)')); }
      process.stdout.write(C.dim('… '));
      return;
    }
    pending.push(line);
    const text = expand(pending.join('\n')).trim();
    pending = [];
    pastes.clear();
    if (!text) { rl.prompt(); return; }
    if (text === '/exit' || text === '/quit') { child.stdin.end(); return; }
    busy = true;
    send({ type: 'user', message: { role: 'user', content: text } });
  });
  let lastSigint = 0;
  rl.on('SIGINT', () => {
    if (busy) {
      send({ type: 'control_request', request_id: `int-${Date.now()}`, request: { subtype: 'interrupt' } });
      if (queued.length) { queued = []; console.log(C.dim('\n(queued message dropped)')); }
      console.log(C.dim('\n(stopping the turn…)'));
      if (Date.now() - lastSigint < 2000) child.kill();
      lastSigint = Date.now();
      return;
    }
    if (pending.length || rl.line) { pending = []; pastes.clear(); rl.line = ''; rl.cursor = 0; console.log(C.dim('\n(dropped)')); rl.prompt(); return; }
    child.stdin.end();
  });
  rl.prompt();
}

// run only as a program (scripts/api-agent.cjs or this file), never when smoke require()s the pure parts
if (/(api-agent|apiagent-cli)\.cjs$/i.test(process.argv[1] || '')) {
  main().catch((e) => { console.error(C.red(e.message)); process.exit(1); });
}
module.exports = { lastCostState, lastContext, contextOf, transcriptFile };
