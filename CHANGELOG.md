# Changelog

Format: Keep a Changelog-ish. Dates are local (2026-09-26 = initial build day).

## [Unreleased]

### Added
- **All agents leave an account when it is nearly full, and you choose when**
  (⚙ → Accounts → "Agents leave at 95 % of the week", per account). At that %
  every agent on it moves to another Claude account with room as soon as its
  turn ends; before, each one waited about an hour until its prompt cache was
  cold, so an agent in use never left. Agents that were resumed and not used
  yet move too, a paused account empties the same way, and a restart no longer
  puts agents back on a full account. The rest stays free for claude.ai, which
  uses the same limit. A turn that is already running finishes first and can
  go past the %. Needs the automatic order (on by default).
- **↻ Restart all in the launcher.** Restarts every open workspace window,
  a few seconds apart, so every agent starts on the Claude Code installed now
  (e.g. a new version with a new default model). One confirm lists the open
  workspaces and any agent that is working or waiting for you; conversations
  resume as after each window's own ↻ Restart, and windows keep their size.
  Windows still running code from before this button (it worked on only 1 of
  7 on its first use) are closed normally by the launcher and opened again,
  which resumes their agents the same way.
- **Pause an account without deleting it** (⚙ → Accounts → Pause / Resume).
  A paused account keeps its key, but nothing picks it: not new agents, the
  automatic order, the limit switch, scheduled launches or "Continue on". It
  shows "paused" in ⚙ and in + ▾ → New agent on. Agents already on it keep
  going; with the automatic order on, idle ones move to an account with room.
- **Agents on your plan's API credit, for when every subscription is out**
  (Windows). ⚙ → + Add account → **Claude API key** saves the key (encrypted
  for this Windows user). Then **+ ▾ → New agent on API credit** opens an
  agent tab marked "$ API credit", and a normal agent's right-click menu has
  **Continue on API credit**: the same conversation continues there. Its menu
  has **Continue on Claude subscription** to go back once a subscription has
  room again, and a restart resumes it like any agent. Why headless: the
  monthly API credit of a Max/Ultra plan pays for Claude Code run headless
  (`claude -p`, Anthropic's Agent SDK) but not for interactive Claude Code:
  tested 2026-12-19, an interactive session on the key got "Credit balance
  too low", the headless one worked. These tabs show each step and the
  running cost, but no tab lights, phone control or claude.ai connectors, and
  risky actions are refused instead of asked (auto mode). A line ending in
  `\` continues on the next line (it says so the first time, since a lone
  `\` looked like a hang), and Ctrl+C drops lines typed so far. Each turn
  shows its own estimated cost and the conversation's size; a resumed
  conversation used to show its whole history's cost as "this run" ($279.68
  for a turn that cost about $4.53). **Pasting works:** multi-line text used
  to be sent line by line (the first line went to the agent alone, the rest
  printed "still working"); now it shows as `[pasted #1 · 12 lines]` in the
  prompt and goes out whole when you press Enter. Anything typed while the
  agent works is queued and sent when its turn ends.

### Fixed
- **Resumed agents follow your default model.** After Claude Code made
  `opus[1m]` mean Opus 5.6, every restarted agent still ran Opus 5.5:
  `claude --resume` keeps a conversation's own model. A resumed Claude
  conversation now starts with `--model <your default>` (or the tab's own
  opus/sonnet/haiku choice), so a restart moves it to the new model. Each
  conversation re-reads its context once when its model changes.
- **Picking "Default" in a z.ai tab no longer changes the model of your
  Claude tabs.** Claude Code saves every /model pick as the default for new
  sessions, for ALL tabs. VibeSpace already undid that when a z.ai tab
  switched model, but choosing "Default" (or typing `/model opus`) while the
  tab was already on that model gave no switch signal, so the change stayed
  and the next Claude tab could start on another model. Now VibeSpace also
  checks which tab ran /model at that moment (from the tab's conversation
  file) and undoes the change when only a z.ai tab did.
- **The usage chip no longer jumps back to an old number** (it showed 87 %,
  then 57 %, then 87 % again). An agent that had been idle for hours kept
  reporting the usage it last saw, and that overwrote the current value. Now
  usage only goes up within a week (or 5-hour window), an older window's
  reading is ignored, and a new window starts fresh. Claude Code's own
  /usage said 88 % at that moment (2026-12-17).
- **Queued agents never start on z.ai GLM by surprise.** An agent opened by
  the launch queue (`scripts/queue-agent.cjs`, scheduled tasks) only starts on
  a Claude account. While none has room it waits in the queue (logged as
  "launch queue: … waits", dropped a day after it was due) instead of falling
  back to GLM. `--allow-glm` lets a request use an API endpoint account too.
  Seen: a weekly scheduled launch fired while the Claude login was out, ran on
  GLM all week and died on GLM's weekly limit (2026-12-12).
- **New agents never fall back to an API account (z.ai GLM) by themselves.**
  When every Claude account is out of usage, a new agent still starts on
  Claude (and says it's out) instead of silently using the z.ai key, which may
  be shared with other things (here: a live product). An API account is used
  when you pick it ("New agent on …"), or on a PC with no Claude account at
  all. A tab running on an API account now shows a yellow ⚠ account pill
  (2026-12-12).
- **"Get a token" no longer makes a key for the wrong account.** It opened
  claude's sign-in in your normal browser, which is already signed in to your
  main claude.ai account, so the "second account" key quietly belonged to the
  first one (and nothing can tell which account a key belongs to afterwards).
  On Windows the sign-in now opens in a private window of your default
  browser (Edge InPrivate, Chrome/Brave incognito, Firefox private): sign in
  there with the account you are adding. An unknown browser gets the link to
  copy instead (2026-12-03).

## [0.8.0] — 2026-12-02

### Added
- **Rename open agent tabs by command.** `node scripts/queue-agent.cjs --repo
  <repo> --rename "<current name>" --to "<new name>"` renames the one tab with
  exactly that name, within ~10 s, as if you had typed it (never auto-renamed
  afterwards; the claude session's name follows when the agent is idle).
  Lets an agent shorten a batch of tab names it launched (2026-12-01).
- **Close open agent tabs by command, and list them.** `--close "<tab name>"`
  or `--close-session <claude session id>` closes that one tab like its ✕ (the
  conversation stays saved and resumable; a worktree tab's worktree is kept).
  An agent that is working, waiting for you or running background work is
  skipped unless `--force`. `--list-tabs` prints each agent tab's name,
  idle/busy and session id (2026-12-02).
- **Hide a workspace from the taskbar** (⚙ → Hide from taskbar, per workspace,
  Windows). The window drops its taskbar button and gets an icon next to the
  clock instead, with the same agent-state dot as the taskbar badge (a red lock
  for a permission, a ? for a question…). Click it to bring the window up;
  minimizing hides the window there; right-click it for Show / Hide / Show in
  taskbar again / Close workspace. The first time, VibeSpace moves the icon out
  of Windows 11's ^ overflow; after that, Settings → Taskbar decides (2026-11-28).
- **Right-click menu on preview tabs.** Right-click a file tab for Close, Close
  others, Close to the right, Close saved, Close all, Copy path, Copy relative
  path, Copy file name, Reveal in File Explorer and Git history; right-click the
  empty part of the bar for Close saved / Close all. Files with unsaved edits get
  one confirm naming them, and "Keep open" leaves just those (2026-11-28).
- **Launch queue: open agents with a first prompt from outside the window.**
  `node scripts/queue-agent.cjs --repo <repo> --name <tab name> --prompt <first
  message> [--in 3m | --at <date>]` asks that repo's window to open a normal,
  interactive agent tab with that name and first message, without switching
  to it. Use it from another agent to start a batch of sessions spaced out, or
  from a Windows scheduled task for a weekly one (2026-11-27).
- **Ready for strangers.** A new README for people who have never seen VibeSpace,
  a PRIVACY.md that lists everything it changes on your system and every
  address it contacts (checked against the code), no personal or client names
  in the docs or code comments, and self-tests that pass on any PC (they used
  real conversations from the dev PC). The Mac guide points at 0.7.4 (2026-11-06).
- **♥ Sponsor.** Preferences (⚙) has a "Support VibeSpace" row that opens the
  GitHub Sponsors page, and the repo has a FUNDING.yml for GitHub's Sponsor
  button (2026-11-06).

### Changed
- **z.ai accounts use GLM-5.4** (z.ai's new main model, 2026-11-23, with vision).
  New z.ai accounts get it as the main model; an existing account still on
  the old default GLM-5.3 moves to GLM-5.4 once, when a window starts on this
  version. A model you set yourself is never changed. GLM-5.3 Flash stays the
  fast model. z.ai tabs no longer send Claude Code's experimental beta headers
  and attribution block: GLM-5.4 answers them with "overloaded" (529) errors
  (a z.ai bug, open since its launch week) (2026-12-02).
- **The taskbar icon shows every agent state, like the tab lights.** Amber while
  an agent works, red with a lock / ? / ✕ for a permission, a question or a
  failed turn, a dashed ring while waiting for the internet, a blue ring for
  background work, green for a turn that finished while you weren't looking.
  It shows the most urgent agent of the window and stays until that changes:
  before, the last event won, so another agent finishing hid a question, and
  working agents showed nothing (2026-11-28).
- **The usage check for a "—" account asks Claude Code itself.** It used to take
  the account's Claude sign-in token and call Anthropic's usage address with
  it; Anthropic's terms allow that token only inside Claude Code. VibeSpace now
  runs Claude Code's own `/usage` and reads the numbers it prints, so the token
  never leaves Claude Code. The chip looks the same (2026-11-06).

### Fixed
- **A z.ai weekly/monthly or 5-hour quota now counts as "out of usage".**
  z.ai's own message ("Weekly/Monthly Limit Exhausted. Your limit will reset
  at 2026-12-06 10:10:59") wasn't recognized, so the account never showed as
  out, its reset time wasn't shown and new agents could still start on it.
  The reset is read in z.ai's time zone (UTC+8) (2026-12-02).
- **Folders named out, dist, build, coverage, target, test-results or
  playwright-report now show in the file tree** (dimmed) and refresh live. The
  tree hid every folder with those names, so a repo that keeps its
  deliverables in `out/` showed nothing there while Explorer did. Ctrl+P and
  Search still skip them. node_modules, .git, .next and the other caches stay
  hidden. Also: when Windows drops file-change events in a burst, the tree
  now refreshes instead of missing them (2026-11-28).
- **An account move can no longer type a broken resume command.** After moving an
  agent to another account, VibeSpace types `claude --resume …` into the tab's
  shell. A stray character already on the shell line got glued in front
  ("bclaude --resume …" → "not recognized"), and the agent stayed down for
  days. The line is now emptied first (Esc in PowerShell, Ctrl+E Ctrl+U on a
  Mac) (2026-11-26).
- **An expired claude.ai login no longer attracts agents to a dead account.**
  When the login session hit its time limit ("Login reached its time limit ·
  Please run /login", StopFailure `error=authentication_failed`, seen live
  2026-11-05 after MAIN 2 sat unused for hours), the failing tab only got a
  generic ✕ — and the automatic account order kept ranking the login first
  and moving idle tabs onto it, where they failed the same way. Now:
  - the account is marked out for 24 h ("login expired"), so ranking and
    auto-move skip it; the first successful turn after you run `/login`
    clears the mark by itself;
  - the tab light, activity strip, toast and inbox reason say what to do
    ("turn failed: the Claude login expired — run /login in this tab")
    instead of "authentication failed".

## [0.7.4] — 2026-11-03

### Added
- **📥 Inbox: what your agents said, without the noise** (Ctrl/Cmd+Shift+M).
  One list per workspace window with each of its agents' final reply in
  full, failed turns, and questions or permission prompts that wait for you
  (pinned under "Needs you"). Each window shows only its own workspace, so
  each 📥 count is that window's; the taskbar badges already point at the
  other windows (changed 2026-10-21, before release: it first showed every
  workspace in every window).
  - Unread marks and a count on the button. A reply counts as read when you
    open it, or when you next type into that agent's tab.
  - Each reply shows what you asked. Turns an agent started by itself
    (a background task finished) or that another session started are
    tagged, so you can tell them apart.
  - Filters: All, Unread. **Open tab** jumps to the agent.
  - A question also shows what the agent wrote right before asking. With
    Claude's focus view on, that text never shows in the terminal (a turn
    that ends in a question has no final message), so an explanation you
    asked for could vanish behind the next question (2026-10-22).
  - Kept for 30 days, also after a window closes.
  - Why: with many agents the final reply got buried under tool lines,
    background notices and turns other sessions started.
- **An account showing "—" in the limit chip fetches its own usage** (Windows).
  With no agent on an account, claude never reports its usage, so the chip
  had nothing to show. VibeSpace now asks Claude once (the same source as
  claude's `/usage`; no model request, nothing billed), at most every 30 min
  per account while it shows "—". The /login always works; a token account
  needs its "Send to cloud" sign-in, since a setup-token may not read usage.

### Fixed
- **A question keeps its "needs you" light while background agents work.** An
  agent with subagents running in the background asked you something, but
  each tool call of those subagents counted as "the question was answered",
  so the tab went back to amber within seconds. Now only the agent that
  asked can close its question (2026-10-31).
- **The automatic account order no longer tries to close agents that have scheduled
  tasks.** Moving an agent to another account means /exit, and for an agent with
  scheduled tasks or background work Claude asks "Exit and stop tasks / Move to
  background / Stay". That box stayed on screen and came back every 30 min.
  VibeSpace now answers Stay itself and leaves that agent on its account until
  it is started again (2026-10-29).
- **Ctrl+V, Ctrl+C and every Ctrl shortcut work on a Bulgarian keyboard.**
  With a non-Latin layout active, the V key reports "м", not "v", so paste
  (and Ctrl+P, Ctrl+F, Ctrl+Shift+M/B/U/D, Ctrl+S) never matched and the key
  went to the terminal instead. Shortcuts now fall back to the physical key
  (2026-10-26).
- **↻ Restart no longer says an idle agent is working.** Moving the mouse
  over a Claude tab makes Claude redraw, and that redraw counted as "working"
  for an agent that hadn't started a turn since the last restart ("Candidate
  BUG is working", 2026-10-22). Output caused by your own mouse or keys no
  longer counts.

### Changed
- **The limit chip's hover says why an account is skipped.** The automatic
  order prefers the soonest weekly reset only among accounts with room; an
  account at 95%+ hands new agents to the next one. MAIN at 99% looked like
  a wrong choice (2026-10-29); its hover now says "this week is 99% used
  (agents move off at 95%), back Mon 12:31".
- **The limit chip's hover explains a "—".** An account with no recent reading
  now says when its weekly limit last reset, that no agent has run on it
  since, and which account new agents use first and why (its week resets
  sooner). "the /login account" now reads "signed in with /login". A "—"
  looked like a bug (2026-10-22).

## [0.7.3] — 2026-10-19

### Added
- **"⬇ Update (N)" when the project has new commits on GitHub.** The branch
  chip's small ↓N had no button. Now a pill next to it brings the commits in
  with one click; its tooltip lists them.
  - It only fast-forwards: git applies the whole update or nothing, so there is
    never a half-done merge.
  - Local work is kept. If a file was changed here AND in the update, an
    untracked file would be overwritten, or both sides have commits, nothing
    is changed: a box lists why and offers **Ask an agent**, which opens a new
    agent with the merge task (it commits your work first, merges, doesn't
    push).
  - Asks first only when an agent is working (files change under it).
  - When the background fetch can't sign in (a private repo cloned with GitHub
    Desktop, for example), the pill says **⚠ Can't check for updates**, and a
    click asks an agent to set up the sign-in, instead of staying silent. A
    successful update click also clears that warning at once (it used to wait
    for the next background round, up to 30 min).

## [0.7.2] — 2026-10-19

### Added
- **Right-click in a text field: Cut / Copy / Paste / Select All** (Mac and
  Windows, workspace and launcher). Electron shows no menu there by itself, so
  "right-click → Paste" into the z.ai key box did nothing on a Mac. Terminals
  and the code preview keep their own right-click.

## [0.7.1] — 2026-10-19

### Added
- **One-click updates for the installed app** (macOS and Windows):
  - **When:** an installed VibeSpace checks GitHub Releases every 6 hours (all
    releases, not only "latest"). When a newer one exists, ↻ turns into
    "↻ Update to <version>" and each window shows one notice.
  - **What a click does:** it downloads the new version, checks its SHA-256 and
    closes every VibeSpace window (state saved; busy agents get the usual
    confirm). Then it swaps the app and reopens the same workspaces, with their
    agents resumed.
  - **macOS:** the bundle is replaced in place. VibeSpace downloads it itself,
    so there's no quarantine and no second "Open Anyway". If the app can't be
    replaced (read-only, or run from the dmg), the download opens in Finder
    instead.
  - **Windows:** the installer runs silently into the same folder.
  - Squirrel/electron-updater can't do this for an ad-hoc-signed Mac app, so
    VibeSpace has its own updater (`main/appupdate.cjs`).
  - Versions reach installed apps only when they are released.
- **z.ai tabs: a clean `/model` list.** Instead of "Custom Opus/Sonnet/Haiku
  model" plus Fable, a z.ai tab offers "GLM-5.3 (full)" and "GLM-5.3 Flash
  (fast)". Existing z.ai accounts get it too. The Fable slot also points at
  GLM, so a Claude model name never reaches z.ai.

### Fixed
- **Picking a model in a z.ai tab changed the default of every Claude tab.**
  Claude's `/model` saves the pick as the global default in
  `~/.claude/settings.json`, so testing Flash in a z.ai tab made new Claude
  tabs start on "sonnet". VibeSpace now puts the previous default back within
  about a second, and the z.ai tab keeps its own pick (also across restarts).
  On a PC with only z.ai accounts the pick is kept as the default.
- On macOS, the file tree watcher's smoke test no longer races the start of
  FSEvents (the app was fine; the test wrote before the watch was live).

## [0.7.0] — 2026-10-18

### Added
- **VibeSpace runs on macOS** (Apple Silicon and Intel, macOS 13+). Phase 1 of
  the port (RESEARCH-MAC.md) covers terminals, agents, every account kind, session
  tracking, worktrees, the Git pane, the file tree, preview, the Dock icon and
  badge, and Mac keys and menu:
  - Terminals run your own zsh (or bash) as a login shell. The `claude`
    function that adds tracking comes in through a VibeSpace `ZDOTDIR` that
    loads your own rc files first. Prompts are detected by a private OSC
    marker, not a prompt pattern.
  - An app opened from the Dock gets only `/usr/bin:/bin`, so VibeSpace reads
    your login shell's PATH once at start (with fallbacks).
  - Extra Claude accounts and z.ai keys are stored in the Keychain
    (`/usr/bin/security`, never on a command line). Claude's own login is
    found through its Keychain item.
  - Closing a tab ends its whole process tree (MCP servers included), as on
    Windows.
  - Keys: ⌘C/⌘V copy and paste, Ctrl+C/Ctrl+V go to Claude (interrupt, image
    paste), ⌘ for app shortcuts (⌘P, ⌘F, ⌘⇧B…), Option+Shift+←/→ selects by
    word. Labels show ⌘ and Finder.
  - Each workspace has its own Dock tile with the repo's logo. A dot badge and
    one bounce show when an agent needs you.
  - The download is a dmg, ad-hoc signed (no Apple developer account yet), so
    the first launch needs Open Anyway in System Settings once
    (GETTING-STARTED-MAC.md).
  - GitHub Actions builds both architectures on every push to `mac-port` and
    `main`. It runs the full smoke on the unpackaged and the packaged app, real
    window included.
  - Not on Mac yet (phase 2): a separate pinnable Dock icon per repo, Send to
    cloud, the Finder right-click entry.
- **Image, video and audio preview** (both platforms). Clicking a picture,
  video or sound in the tree shows it in the preview instead of "binary file":
  - Images are fitted on a checkerboard; a click toggles 100 %.
  - Videos and sounds get native controls and seek instantly (Range requests).
  - SVGs open as images, with a **Source** button for their XML.
  - The files are served by a new `vsfile://` scheme, only from inside the
    window's repo, read fresh from disk every time.

### Fixed
- The limit-switch resume prompt also strips curly quotes and control
  characters from account names (PowerShell treats curly quotes as quotes).

## [0.6.61] — 2026-10-15

### Changed
- **After a usage-limit switch, the agent is told what happened.** VibeSpace
  used to resume it with a bare `continue`, so an agent whose subagents had
  died on the limit planned to wait days for the reset while it was already
  running on the other account. It now resumes with: "continue - VibeSpace
  moved this conversation to the account <name> because the previous one hit
  its <weekly limit>. This account has room, so restart any subagents or
  background agents that failed on that limit." A matching rule went into the
  global CLAUDE.md for every agent.

## [0.6.60] — 2026-10-13

### Fixed
- **Shift+← after typing a space selected nothing** (it just moved the
  caret, and the next press started the selection from the wrong spot). Claude
  doesn't draw trailing spaces, so the caret looked like it was outside the
  prompt. Checked live on claude 2.1.296: Claude still has no keyboard
  selection of its own (Shift+↑/↓ only extend a selection that already
  exists), so VibeSpace's Shift+arrow selection stays.
- **Starting a Shift+arrow selection no longer overwrites your clipboard.**
  Claude copies a mouse selection when it's released, and the selection starts
  with a tiny synthetic drag, so your clipboard became 1-2 characters. VibeSpace
  now puts your clipboard back right after (within ~70 ms of Claude's copy),
  and never touches it when you copy something yourself (Ctrl+C on the
  selection, a real mouse drag). Verified live on claude 2.1.296.

## [0.6.59] — 2026-10-12

### Added
- **"auto-compacted 15:09 · 975k → 134k" after Claude compacts a
  conversation.** The status bar and the tab's hover card show it for 30
  minutes, so a context meter that drops from red to 13 % explains itself.
  Seen on another project's VIDEO tab: it looked like a VibeSpace restart had
  dropped context, but Claude had auto-compacted at the user's next message
  (975,307 tokens before). Restarts never shorten a conversation: they resume
  the same id with its full history. The log gets a `compact:` line too.

### Fixed
- **A workspace window opened from 0.6.59's first commit would have shown no
  terminals**: a misplaced `export` dropped one function the tab code imports,
  so the module graph failed to load. Caught by an investigation agent before
  any window restarted onto it. New self-test: every named import between the
  renderer's modules must really be exported (`node --check` can't see this).

## [0.6.58] — 2026-10-12

### Added
- **Send to cloud.** + ▾ → **Send to cloud…** starts a Claude Code cloud
  session (`claude --cloud`) on the account you pick: write the task, choose
  the account (only accounts signed in for cloud are listed; the one new
  agents start on is preselected), and the dialog shows the branch the cloud
  will clone. Cloud sessions clone the repo from GitHub, so unpushed commits
  get a warning ("cloud clones GitHub at main: push first"). The session runs
  in a visible ☁ tab; its link is picked up from the output and kept.
- **Cloud sessions list** in the + ▾ menu: age, task and account per session.
  Click opens it on claude.ai, **↩ Bring back** continues it here in a new tab
  (`claude --teleport`; refused with a message while you have uncommitted
  changes), **✕** forgets it (it stays on claude.ai).
- **Cloud sign-in per account.** ⚙ Preferences → Accounts: each Claude
  account shows **Set up cloud…** or **Cloud ready ✓**. Extra (token)
  accounts can't start cloud sessions with their token, so Set up opens a tab
  with Claude's own sign-in for that account, kept in a cloud-only folder that
  normal agents never use. The logged-in account just uses its normal login.

### Notes
- Cloud tabs are plain terminals: no status lights, feed, resume on restart
  or account moves. The tab's tooltip says so.
- Your own `~/.claude` (settings, skills, MCP servers) doesn't travel to a
  cloud session; the repo's `.claude/` does.

### Added (2026-10-12)
- `assets/ps/cloud-send.ps1`: lets an AGENT start a cloud session on an
  account's cloud login by itself (it opens its own console window, because
  `claude --cloud` needs a real terminal). It runs hidden and closes itself,
  marks the repo as trusted first (a hidden launch in a repo the cloud login
  had never trusted hung forever on claude's trust prompt; found by the agent of
  another repo), stops after 2 min, and logs every run to `~/.vibespace/cloud/sent.log`
  (claude's error text of a failed run goes to `~/.vibespace/cloud/logs/`).

### Verified
- **Live on MAIN (2026-10-12):** cloud sign-in, then + ▾ → Send to cloud…
  created a real cloud session; VibeSpace picked up its link and listed it.


## [0.6.57] — 2026-10-10

### Fixed
- **A subagent that fails no longer toasts "failed" on its tab.** In the
  2026-10-10 drop, background subagents failed while their main agents were
  idle: each one toasted, and nothing waited for the internet because a
  subagent writes its error into its own transcript. Now a subagent failure
  never marks the tab as failed. If the internet caused it, the tab waits
  ("⚠ Offline · N waiting"), and once the API answers again the idle main
  agent gets ONE message: "The internet is back. Continue, and restart any
  agent that failed because of the outage." It is skipped when the main agent
  is already working (it restarted things itself) or is asking you something.

## [0.6.56] — 2026-10-10

### Added
- **The status bar under the terminal shows the reasoning effort next to the
  model**: `Opus 5 · high` (also in the tab's peek card). It comes from
  claude's own status line (`effort.level`) and follows `/effort` or `/model`
  changes; a subagent's different effort never replaces the main one.

## [0.6.55] — 2026-10-09

### Fixed
- **Two agents started a few seconds apart can no longer swap conversations.**
  The launch-timing guess gave the second tab the first tab's conversation
  until the data feed corrected it, so a restart in between would have put two
  agents on one conversation. Agents with the data feed (all of them since
  0.6.16) are now tracked only by their own session id; the guess stays for
  old agents only and can no longer take an id another tab owns. An agent that
  crashes right after its first message still keeps its conversation.
- **A tab whose conversation runs in Claude's background** no longer ends at a
  refused resume ("That session is running in the background"): it opens as a
  plain terminal with a note and an **Attach** button, and keeps the
  conversation id so a later restart resumes it once the job is stopped.
- **One toast per batch of automatic account moves** ("Moved 4 agents to
  MAIN …") instead of one per agent.
- **Worktree setup commands may contain `#`, quotes or several lines**, and a
  setup that fails or doesn't even parse still starts claude (with the yellow
  warning). Before, a `#` commented out the claude command.
- **A `/model` switch survives a restart even before you send a message**: the
  resume then passes that model, and the tab's model tag always follows what
  claude actually reports.

## [0.6.54] — 2026-10-09

### Added
- **Internet drops no longer flood you with "turn failed" toasts.** A turn
  that failed because the API can't be reached ("Can't reach the API server
  (ENOTFOUND)", "Connection refused", "Request timed out", confirmed by a
  quick reachability check) gets no toast and no badge. The tab light turns
  into a dashed amber ring ("waiting for internet"), and the header shows
  **⚠ Offline · N waiting**.
- **Agents continue by themselves when the internet is back.** Once the API
  answers twice in a row, each waiting agent gets `continue`, a few seconds
  apart. Never over a prompt you typed since the failure, a half-typed prompt
  or an open dialog. At most 3 automatic continues per agent per outage; after
  that it is a normal failed turn. Every step is logged as `net:`.

## [0.6.53] — 2026-10-09

### Added
- **Automatic account order** (⚙ Preferences → Accounts, on by default): the
  Claude account whose WEEKLY limit resets soonest goes first, because an
  allowance not used before its reset is lost. Example: MAIN (82 % left,
  resets Monday) now carries the agents before MAIN 2 (29 % left, resets next
  Thursday). Each account's row says why ("resets Mon 15:00 · 82 % left",
  "5h full until 07:30", "no reading yet"). The reset times come from each
  account's own readings, projected forward week by week.
  - New agents start on the top account. Running agents move there only when
    idle (nothing typed, no dialog, no background work) AND their prompt cache
    is already cold, so a move never costs a full-price re-read. A moved tab
    stays put for 30 min unless its account runs out of room.
  - An account at 95 % of its 5-hour or weekly window passes agents to the
    next one; they come back after the reset.
  - While it's on, the manual arrows and "Move all here" are disabled; turn it
    off for the old manual order. Endpoint accounts (z.ai) keep their manual
    place and never move automatically.
- **The header shows the 7-day countdown too** (`7d 18% · 3d12h`), and ▸ marks
  the account new agents start on.

### Fixed
- Opening ⚙ Preferences no longer logs "opts.layoutLabel is not a function".
- **A moved agent could be left as a plain shell.** When an account move's
  `/exit` took longer than 15 s, the move gave up; claude then left anyway,
  and the retry read the empty shell as "you quit claude by hand" and never
  restarted it (another workspace, 2026-10-09). Now it waits up to another 60 s for the
  exit it asked for, and an empty shell after OUR `/exit` (nothing typed since)
  is relaunched on the new account.
- **A background agent no longer impersonates its old tab.** An agent sent to
  Claude's background on 10-06 kept the tab's id and went on reporting as
  "WTF BUGS": the tab's conversation flipped between the two every few seconds
  and its weekly-limit failure marked MAIN as out ("out · resets Thu" on both
  accounts). Events from sessions Claude's registry marks as background are
  now dropped.

## [0.6.52] — 2026-10-08

### Added
- **The plan-limit chip shows every Claude account side by side**, each with
  its label: `Main 5h 32% · 2h06m 7d 11% │ Work out · resets 09:30`. Before,
  it showed only the logged-in account, with nothing saying so. An account out
  of usage shows `out · resets …` in red; one with no reading yet shows `—`.
  z.ai accounts get no group (they report no limits). With a single account
  it looks as before. The tooltip names the account and says how old its
  reading is (an extra account's numbers only refresh while one of its agents
  runs). On a narrow window the countdowns and bars drop first.
- **Search tab** in the left pane (Files | Git | **Search**, or Ctrl+Shift+F,
  which takes the preview's selection). Full-text search with match case /
  whole word / regex toggles, results grouped by file with the match
  highlighted. Clicking a hit opens the file in the preview with the match
  selected; Esc goes back to the terminal. Built on `git grep` (tracked and
  untracked files, agent worktrees skipped); a folder that isn't a git repo
  gets a bounded plain scan.
- **+ ▾ → New agent with model: Opus / Sonnet / Haiku.** The tab shows a small
  model tag, and a `/model` switch inside the session updates it. A restart
  resumes the conversation on its own model (claude's `--resume` already keeps
  it, verified on 2.1.294), so `--model` is only added to a fresh claude.
- **Worktree setup command** (⚙ Preferences, per workspace): runs in a NEW
  worktree tab before claude starts, visible in the terminal, e.g. `npm ci`.
  If it fails, claude starts anyway with a yellow warning. Optional: copy the
  repo root's untracked `.env*` files into each new worktree (never
  overwrites). Restore and unpark never run it again.
- **Background `git fetch`** every 5 minutes keeps the branch chip's ↓behind
  current. It never prompts for credentials, skips a round while a commit,
  merge or rebase is in progress, and backs off after failures. The chip's
  tooltip says "Fetched Nm ago". Off switch per workspace in ⚙ Preferences.

### Fixed
- **Closing a tab or a window now also stops the hidden processes its agent
  started** (MCP servers such as mcp-postgres). They used to survive as
  orphans: 124 of them (~6.4 GB) were found on 2026-09-29. Closing the
  terminal alone only ends processes attached to it, and claude starts its MCP
  servers in their own hidden console. Now the whole process tree under the
  tab's shell is killed first (`taskkill /T /F`), then the terminal closes.
  Closing a window waits about 1 s for this. Smoke 115/115 (2 new tests).
- **Launcher: Remove workspace and Remove right-click menu ask in an in-page
  box** instead of a native confirm, so the launcher keeps keyboard focus
  afterwards (same `confirmBox` as the workspace windows; Esc cancels).

## [0.6.51] — 2026-10-07

### Added
- **GETTING-STARTED.md**: a one-page setup guide for new users (Git for
  Windows, Claude Code, the installer, the SmartScreen warning, first project,
  adding a z.ai key, first agent). README's Install section points to it.
- **A fresh installer**, `VibeSpace Setup 0.6.51.exe`. `package.json` had said
  0.6.0 since 0.6.0, so it now carries the real version. Packaged smoke 113/113.


### Fixed
- A GLM conversation picked from "All conversations…" in a Claude tab is now
  matched to your z.ai account by its model name, and moves there. Before, it
  was known to be "not Claude" but not WHICH account, so it was refused.

### Verified
- **z.ai works end to end, live** (isolated test, your real accounts
  untouched): add with the key only → the key stored only encrypted → a real
  request answered by `glm-5.3[1m]` through the tab settings file → the
  conversation recognized as GLM from its transcript → resumed on z.ai with its
  memory intact → the key file deleted after.

## [0.6.50] — 2026-10-07

### Changed
- **Adding an account: pick the provider, paste the key.** ⚙ Preferences →
  Accounts → **+ Add account** asks "Which subscription?":
  - **Claude subscription:** step by step. "Get a token" runs the login in a
    tab, then you paste the `sk-ant-oat01-…` line. A browser code or a random
    paste gets a clear hint instead.
  - **z.ai (GLM):** just the API key. The URL, the GLM models (1M context) and
    the timeout come from a preset, with the models editable under "Advanced".
  - **Other compatible API:** the old paste-your-settings box, for power users.
  - Secret fields are always emptied after an add, an error, Back or closing
    Preferences. Smoke 113/113. Not yet clicked through in a live window.

## [0.6.49] — 2026-10-07

### Added
- **z.ai GLM (and other Anthropic-compatible APIs) as an account.** ⚙ Preferences
  → Accounts → "Add an API endpoint". Paste the same `env` block you use in
  Claude's settings (base URL, auth token, model names).
  - It's stored encrypted (Windows DPAPI). The key never goes into a log, the
    state files or the repo.
  - Known typos are fixed for you, with a note (`ANCHROPIC_…` → `ANTHROPIC_…`).
    Only Claude-related variables are accepted.
  - **New conversations only.** A conversation never moves between Claude and
    GLM (it doesn't work there): not by auto-switch, Move all here, Continue on,
    restore or unpark. VibeSpace remembers which provider each conversation
    started on. It reads that from the model in the transcript, so even an old
    Claude conversation picked in a GLM tab is recognized and moved back to
    Claude.
  - **+ ▾ → New agent on <account>** starts one agent on the account you choose.
  - **Without a Claude login on the PC** (someone who only has z.ai), the
    login account is skipped and new agents start on the endpoint.
  - Endpoint agents have no phone control and no claude.ai connectors.
  - Removing an endpoint whose conversations are still saved leaves them parked
    or as plain tabs with a note. Nothing is ever resumed on the wrong provider.
  - Smoke 111/111, two independent reviews (all findings fixed). Not yet run
    against the real z.ai API: that's the first live test.

## [0.6.48] — 2026-10-06

### Fixed
- **The last terminal line is no longer clipped at the bottom.** The terminal
  box counted its own padding as usable height, so the terminal was fitted
  about half a row too tall and Claude's bottom status line could be cut off.
  (A fix another session left uncommitted in the working tree for days; every
  restarted window was already running it. Checked before committing: 60 rows
  × 15 px = 900 px inside 914 px of space.)

## [0.6.47] — 2026-10-06

### Added
- **Move all agents to another account in one click.** ⚙ Preferences → Accounts
  → **Move all here** on an account's row. That account becomes the first choice
  for new agents, and every open agent in ALL workspaces moves to it.
  - Nothing is interrupted. Idle agents move right away, one at a time. An agent
    that is working, waiting for an answer, compacting, running background
    tasks or has something typed in its prompt moves after its next finished
    turn. Until then its chip shows "→ <account>".
  - Right-click → "Continue on <account>" still moves a single agent now.
  - The request ends by itself: after 12 hours, when that account runs out of
    usage, or when you reorder the accounts by hand.
  - A tab where claude was exited by hand is never typed into. Only its account
    is changed, for the next `claude` you start there.
  - Not available for an account that is out of usage or has lost its token.
  - Smoke 99/99 and an independent review (7 findings, all fixed). The move
    itself has NOT been run live yet. Needs ↻ Restart in each window.

### Fixed
- A tab rename could be pasted onto a prompt you had drafted while the agent
  was still working. Renames now wait for an empty prompt too.

## [0.6.46] — 2026-10-06

### Fixed
- **An account that came back early no longer stays "out until …".** A limit
  can end before its recorded reset: the "reset limits" offer on claude.ai did
  that on 2026-10-06, and ⚙ → Accounts still showed "out until Thu 02:00" for a
  20x at 4 % used. Now the mark clears itself as soon as an agent on that
  account finishes a turn that started after the limit was seen.
  - A tab that only repeats its old 100 % reading no longer re-marks the
    account. Only a reading that just became full counts.
  - The "reset" button in Accounts still clears it by hand.
  - Smoke 99/99. Takes effect in each window after ↻ Restart.

## [0.6.45] — 2026-10-06

### Added
- **A "background" state for agent tabs.** When Claude's turn has finished but
  subagents or shell commands it started are still running, the tab now shows
  a spinning blue ring instead of the solid green "done". The tooltip, the
  status bar under the terminal and the agent board say what is running, for
  example `2 in background: subagent: Research X, shell: npm test`. Claude
  continues by itself when they finish, so this is "not waiting on you".
- On the agent board a tab with a running background subagent stays in
  **Working** ("turn finished · …"). A tab with only background shell commands
  stays in **Done** with the list underneath, because a shell can be a test run
  (Claude continues) or a dev server (it never ends and Claude is waiting for you).

### Fixed
- A background subagent's tool calls no longer flip a finished tab back to
  amber "working", where it then stayed until the next turn ended. Only the
  main thread's own events decide working / done.
- A permission prompt from a background subagent, once answered, returns the
  tab to its previous state instead of "working".

- How it was verified: the events of a real Claude run (one background shell,
  one background subagent) were captured and replayed through a running window.
  The tab went working → background (subagent + shell) → background (shell) →
  done, with Claude's two self-wake-ups in between. Before the change the same
  run showed done, then working from the subagent's tool call. Smoke 99/99.

## [0.6.44] — 2026-10-06

### Fixed
- **The file tree no longer jumps to the top.** Every file change on disk
  (agents write files all the time) and every window focus rebuilt the tree by
  emptying it and filling it again. The folders load asynchronously, but the
  scroll position was put back at once, while the tree was still empty, so the
  browser clamped it to 0. The new tree is now built off-screen and swapped in
  when it is complete, and the scroll position is read at the swap.
- Side effects of the same fix: no more blank flash during a refresh, and the
  selected file keeps its highlight after a refresh (it was lost for files
  inside folders).
- Verified live. Before: scrolled to 900, one file changed on disk, scroll 0.
  After: scroll stayed put through a file change, a burst of 12 new files, a
  delete, a focus refresh and a Files/Git switch, with the new rows showing up
  and the highlight kept.

## [0.6.43] — 2026-10-06

### Added
- **Agent tabs name themselves.** A tab still called `agent-N` takes the
  conversation's name shortly after your first message: Claude's own session
  title (for example "Login page timeout"), shortened to 30 characters. A
  conversation that already has a name from `/rename` uses that instead. The
  new name is also sent to Claude as `/rename <workspace> · <name>` when the
  agent is idle, so the phone and the resume list show the same thing.
- Rules: it happens once per tab; a name you type yourself is never
  overwritten (even if you type `agent-9`); worktree tabs, plain terminals and
  already-named tabs are left alone; two tabs never get the same name.
- Restored tabs that are still `agent-N` pick up their conversation's title a
  few seconds after the window opens.
- Verified live with a real Claude session: one message, and the tab went from
  "agent-1" to "Login page timeout" 23 s after the session started, with the
  `/rename` sent by itself. A hand-typed name survived a reload, and a restored
  `agent-5` took its title on open. Smoke 98/98.

## [0.6.42] — 2026-10-05

### Changed
- **The activity strip is now a status bar below the terminal** (it sat between
  the tabs and the terminal). Claude's prompt and mode line are at the bottom,
  so the agent's state, context %, model and tasks are next to where you type,
  and the top keeps its room for wrapped tab rows. The task checklist opens
  upward from it. Checked in both dock positions. Takes effect after one
  ↻ Restart.

## [0.6.41] — 2026-10-04

### Fixed
- **A new logo now shows on the taskbar right away.** The taskbar button kept
  the old icon after a logo change, even after the window was reopened (seen
  on one workspace: new logo in the window and in the Start Menu folder, old
  purple "C" on the taskbar). Two causes, both fixed:
  - Windows caches a taskbar button's icon by file path, and the icon was
    always rebuilt at the same path. Every logo change now gets a new icon
    file name (`<id>.v<stamp>.ico`); older ones are cleaned up.
  - The taskbar only reads the icon when it creates the button. After a logo
    change the window is moved to a throwaway app identity and back, which
    makes the taskbar build a new button. No visible blink.
- Verified live with taskbar screenshots: eight logo changes in a row each
  showed the new icon at once. Not yet verified for a workspace that is
  PINNED to the taskbar (pinning can't be scripted on Windows 11).
- A workspace whose taskbar icon is already stale (that one) needs its logo
  picked once more after the restart. Smoke 97/97.

## [0.6.40] — 2026-10-04

### Changed
- **Changing the logo starts in the repo.** Clicking the logo (top left) now
  opens a picker that shows the images found in this repo, most logo-like
  first (`logo.*`, favicons, app icons; screenshots and banners last). Click
  one to use it. **Browse…** is still there for any other file, and it now
  opens in the repo folder instead of wherever Windows last was. Dropping an
  image on the logo works as before.
- The search never looks in `node_modules`, build output (`dist`, `.next`,
  `build`…), dot-folders or agent worktrees, skips files over 2 MB, and is
  capped in depth, folder count and time. On real repos it took under a second
  (a large project repo: 312 images, 0.9 s) and put the real logo first.
- Verified live: the picker listed the repo's images and not the copy planted
  in `node_modules`, Browse… opened in the repo folder, and picking an image
  replaced the icon and reloaded the window with agents re-attached.
  Smoke 96/96.

## [0.6.39] — 2026-10-04

### Added
- **Select text in Claude's prompt with the keyboard.** Shift+←/→ selects by
  character, Ctrl+Shift+←/→ by word, Shift+Home/End to the start/end of the
  line. Then Backspace or Delete removes the selection, Ctrl+C copies it, and
  typing replaces it. Claude Code itself can't start a selection from the
  keyboard (anthropics/claude-code#80734; it's the same in Windows Terminal),
  but in fullscreen mode it has a mouse selection that it extends with
  Shift+arrows. So VibeSpace starts one for it with a synthetic mouse drag at
  the caret (`renderer/workspace/ui/inputsel.js`).
- Limits: one prompt line at a time (it doesn't cross into a wrapped or second
  line), and a line containing emoji or other wide characters falls back to
  Claude's normal behaviour. Plain shell tabs are untouched, so PowerShell's
  own Shift+arrow selection still works there.
- Verified live against Claude Code 2.1.289 with real key presses: single
  character left and right, word left and right, shrink, Home/End, collapse,
  Backspace, Delete, type-to-replace and Ctrl+C.

## [0.6.38] — 2026-10-03

### Added
- **Park an agent and bring it back later.** Tab right-click → **Park** stops
  the agent and puts it on a shelf with its name, worktree, model and last
  reply. Its memory, MCP servers and tab are freed; the conversation is kept.
  **Unpark** opens it in a new tab with `claude --resume <id>` (about 5 s, and
  Claude redraws the conversation). Park is greyed out until the agent has
  saved a conversation ("Nothing saved yet: send a message first"). Parking a
  working or waiting agent asks first; an idle one parks at once.
- **🅿 n chip** after the tabs: hover or click it for the parked list. Hover an
  entry for a card with the name, ⎇ branch, model, "parked 5 days ago" and the
  last reply (scrollable). Click = unpark; ✕ = forget, with no confirm (the
  conversation stays in Claude's own history and *All conversations…*).
- Parked agents survive window close, ↻ Restart, a crash and a damaged
  state.json (`.bak` restore), and are **never auto-resumed**: a restart keeps
  them parked. A parked worktree agent keeps its worktree, and *Kept
  worktrees* shows it as "🅿 parked as <name>" (click = unpark), not as an
  orphan.
- The agent board has a **Parked (n)** strip: click a chip to unpark, hover for
  the same card.
- The instance log's `tabs:` trail logs `parked` / `unparked` / `forgot` lines
  and lists parked agents when a window opens.

### Changed
- **One "+ ▾" menu instead of three buttons.** The tab bar is now
  `[+ Claude][▾]` and `▦ Board`. The menu: *New agent*, *New agent in a
  worktree*, *New terminal*, then **Resume**: parked agents (newest first, 10,
  then *More parked…*), *All conversations…* (Claude's picker, formerly
  ↺ Resume) and *Kept worktrees (n)*. Right-click on + Claude opens the same
  menu (it used to start the picker directly). The separate ↺ Resume and
  + Terminal buttons are gone. Smoke 95/95. Takes effect after one ↻ Restart.

## [0.6.37] — 2026-10-02

### Fixed
- **Closing a worktree tab can no longer delete unmerged work when git can't
  answer.** If VibeSpace couldn't read the worktree's status or compare its
  branch with the base (git error, base branch deleted, main tree on a detached
  HEAD), that used to count as "nothing unmerged", and the tab close would remove
  the worktree and its branch. Now "couldn't check" is reported as a reason to
  keep it, and the discard confirm says so too. Found in review of 0.6.36.
- **Worktree files no longer show up twice** in the file tree and Ctrl+P:
  `.claude/worktrees/` (each worktree is a full checkout) is hidden there and in
  the tree watcher. Smoke 91/91. Takes effect after one ↻ Restart.

## [0.6.36] — 2026-10-02

### Added
- **Worktree tabs: an agent in its own git worktree**, so parallel agents never
  touch each other's files. The **+ Claude** button has a **▾** caret: *New
  agent*, *New agent in a worktree*, *Resume a conversation…*. A worktree agent
  gets `<repo>\.claude\worktrees\<name>` on branch `vs/<name>`, made from the
  repo's current HEAD (a dirty main tree is fine: its uncommitted changes stay
  there). The tab's shell runs in the worktree too. A toast says what isn't
  shared (node_modules, .env, build output).
- Worktree tabs show a **⎇** badge. The tab tooltip, the activity strip, the
  peek card and the board card show `⎇ vs/agent-5 · from main`. The worktree is
  saved with the tab and restored into it. If its folder is gone, the tab
  opens as a plain terminal at the repo root with a toast, and never resumes
  into the wrong folder.
- Tab menu on a worktree tab: **Ask agent to merge back** (only while the agent
  is idle; it sends the agent a commit-and-merge prompt, so git writes stay with
  agents) and **Open worktree folder in Explorer**.
- **Closing a worktree tab** removes the worktree and its branch when nothing
  would be lost ("worktree agent-5 removed (nothing unmerged)"). Otherwise it
  keeps them and says why ("kept: 2 commits not merged · 3 uncommitted files").
  Kept worktrees are listed under **▾ → Worktrees (n)**: *Open agent here*
  (Claude's resume picker in that folder), *Remove* (only when clean), and
  *Remove and discard…* (a confirm box lists exactly what is lost).
- `.claude/worktrees/` is ignored locally through `.git/info/exclude` (never
  `.gitignore`), so the main tree's git status stays clean.
- Session tracking follows worktree tabs: the feed's `transcript_path` pins the
  conversation even though it lives in the worktree's own `~/.claude/projects`
  dir, and the restore check looks there too.
- Verified live in a throwaway home and repo, with a real Haiku claude: the
  caret menu opened a ⎇ tab in the worktree with real mouse clicks; the feed
  pinned the session from the worktree's project dir; a restart restored the
  tab into the worktree and resumed the conversation; closing it removed the
  worktree and branch; a second worktree with a commit was kept with its
  reason, then *Remove and discard…* removed it after the confirm. Smoke 90/90.

## [0.6.35] — 2026-10-02

### Added
- **Typing-lag log.** When a typed key takes over 0.5 s to show up, the
  instance log gets a `lag:` line saying where the time went: key→screen total,
  how long claude/the shell took to echo it, whole-machine CPU %, and whether
  VibeSpace's main process was blocked. A blocked window (renderer) and a
  blocked main process get their own lines. At most one line per tab per 15 s.
  Prompted by "I type and nothing shows": at that moment all 16 cores were at
  100 % from agents' vitest and tsc runs in other repos, and VibeSpace itself
  used about 0.2 of a core. Verified live: a key typed into a busy shell logged
  `key→screen 2274ms · claude/pty echo 2269ms · cpu 100% · main loop ok`.
  Smoke 84/84.

## [0.6.34] — 2026-10-02

### Fixed
- **Mixed-up characters in Claude Code after an emoji.** xterm counted emoji
  such as 😀 ✅ as 1 cell wide, while Claude Code and Windows' ConPTY count
  them as 2. Every emoji shifted the rest of its row by one column, so Claude's
  partial redraws landed in the wrong cells and left scrambled leftovers. Every
  terminal now loads xterm's Unicode 11 width table (`@xterm/addon-unicode11`,
  the same as VS Code's default). Verified live: rows with emoji now line up
  with plain-text rows. Research and the other, less likely causes are in
  RESEARCH-TERMINAL-GARBLE.md.

## [0.6.33] — 2026-10-02

### Added
- **File Explorer from the tree's right-click menu.** On a file: **Reveal in
  File Explorer** (opens its folder with the file selected). On a folder:
  **Open in File Explorer** (opens the folder itself) and **Reveal in File
  Explorer**. On empty space in the tree: **Open in File Explorer** for the repo
  root. Opening is limited to folders inside the workspace, since Windows
  would *run* a file handed to it this way.
- Verified live with real right-clicks: each Explorer window opened at the right
  place with the right item selected. Smoke 83/83.

## [0.6.32] — 2026-10-01

### Changed
- **One ↻ Restart button instead of two.** Claude Code updates itself in the
  background, so by the time the old ⟳ "Update & Restart All" button appeared,
  the new version was already on disk. Its extra `claude update` run did
  nothing, and restarting is all that's left. ↻ now shows up for new VibeSpace
  code **or** a new Claude Code, and its label says why: "↻ Restart VibeSpace",
  "↻ Restart · Claude 2.1.x", or "↻ Restart · updates ready". The ⟳ button, its
  "Updating Claude Code…" modal and the `claude update` step are gone.
- **Restart only asks when it would interrupt someone.** If no agent is
  working, ↻ (and Preferences → Restart this workspace) restarts immediately.
  If one is busy, the confirm box names it ("Restart anyway").
- Verified live: the label for each reason, the busy agent named in the
  confirm, and an idle restart with no dialog. Smoke 83/83.

### Fixed (repair, no code)
- The 2026-10-01 reboot also zeroed the state files of two more
  workspaces (all-NUL, the same damage as the other two). Both were
  rebuilt from the `tabs:` audit log while their windows were closed, so they
  resume `bee1d73d…` / `7e1eb1dd…` on open (layout back to default). Broken
  files kept as `state.json.corrupt-*`.

## [0.6.31] — 2026-10-01

### Fixed
- **A Windows shutdown/restart no longer touches the saved workspace.** When
  Windows announces the session is ending, VibeSpace saves every window's state
  and geometry one last time and then **freezes** the state files. Windows can
  kill the terminal processes before VibeSpace itself, and those exits used to
  look like "tabs closed", which could save an empty tab list over the good
  state. The same freeze applies to a normal quit.
- Verified live via the main-process inspector: after the session-end event, a
  terminal was killed and its tab vanished from the UI, but the saved state
  still listed all three tabs.

## [0.6.30] — 2026-10-01

### Fixed
- **A PC restart could wipe a workspace's saved state.** After a reboot,
  a workspace came back with one fresh agent (its conversation
  `0d10d298…` not resumed) and the terminal at the bottom instead of the right.
  - Cause: `state.json` is rewritten every ~5 s. The new file was renamed into
    place before its bytes reached the disk, so the reboot left it unreadable.
    The read failed silently, the window fell back to defaults, and those
    defaults were saved over the file.
  - Fix, for every JSON file VibeSpace writes (workspace state, the workspace
    list, window geometry, notification and account settings…):
    - The new file is flushed to disk before it replaces the old one.
    - The previous good copy is kept as `<file>.bak`. An unreadable file is
      restored from it automatically, and the damaged file is kept as
      `<file>.corrupt-<time>`.
    - The log gets a `json:` warning when this happens.
  - `state.json` is now only written when something actually changed.
  - Smoke 83/83 (simulated reboot damage restores from `.bak`).

## [0.6.29] — 2026-10-01

### Added
- **Several Claude subscriptions, automatic switch on usage limit.**
  - ⚙ Preferences → **Accounts**: your logged-in account plus any extra Max/Pro
    accounts. To add one, log into it in your browser, run `claude setup-token`
    (the "Open a setup-token tab" button does it), and paste the token.
    - Tokens are encrypted with Windows DPAPI in `~/.vibespace/accounts/`. They are
      never written in plain text, to a terminal or to logs.
    - Order = preference. New agents start on the first account that still has room.
  - **Auto-switch.** When an agent's turn dies on "You've hit your weekly/5-hour
    limit", that account is marked out until its exact reset time. The reset
    comes from claude's own `quotaLimits` record in the transcript. The same
    conversation then continues on the next account with `claude --resume <id>
    "continue"`, in the same tab, with an in-app notice.
    - What doesn't switch: short 429s, overloaded, and "out of usage credits".
    - At most 3 switches per tab in 10 min.
  - Each agent tab shows a small account chip (only when you have 2+ accounts).
    Right-click → "Continue on <account>" moves an agent by hand.
  - Token accounts get no phone control: Claude's Remote Control only works on
    the `/login` account.
  - Smoke 82/82. The live limit → switch run is still pending.

## [0.6.28] — 2026-10-01

### Added
- **Restart this workspace, any time** (⚙ Preferences → "Restart this workspace").
  The ↻ button in the top bar still only appears when there's new VibeSpace
  code. The Preferences row is always there, for a stuck UI, after a settings
  change, or whenever you want. It's the same flow as ↻: any busy agents are
  named in the confirm box, then the window relaunches maximized and focused,
  and every conversation resumes. Verified live in a throwaway workspace.

## [0.6.27] — 2026-10-01

### Changed
- **Many agents: tabs wrap onto extra rows** instead of hiding off-screen behind a
  sideways scroll. While tabs and buttons fit they share one line. Once they
  don't, the tabs get their own full-width rows under the + Claude / ↺ Resume /
  + Terminal / ▦ Board buttons (docked right, the buttons used to squeeze the tabs
  into one column). Capped at 3 rows; past that the tab area scrolls so the
  terminal keeps its room. The terminal refits once when the row count changes.
  Drag-to-reorder works across rows. Verified with 3/14/20 tabs, both docks, and
  a real mouse drag from row 1 to row 2. Takes effect after one ↻ Restart.

## [0.6.3] — 2026-09-28

### Added
- **⚙ Preferences modal** — the header keeps only 📨 Sync Docs, ↻/⟳ (when
  relevant) and ⚙; terminal dock (bottom/right), auto-resume, logs folder and
  the new theme picker moved inside. New settings = one row + one state key.
- **20 per-workspace color themes** (15 dark + 5 light): full palette swap —
  UI, xterm ANSI set, and the Monaco base all follow, `color-scheme` flips so
  native scrollbars/inputs match. Applied instantly, saved in workspace state,
  replayed pre-paint on window open (no default-theme flash). The default
  `VibeSpace Dark` is the pre-theme palette, byte-exact. Style.css literals
  were tokenized into theme vars; accent/ok/danger glows derive via
  `color-mix()`.

## [0.6.0] — 2026-09-27 (evening)

### Added
- **Editor tabs**: the preview pane is now a tabbed editor — every opened file
  gets a pill (dirty dot, × and middle-click close with an unsaved-changes
  confirm), each tab remembers its own cursor/scroll and Edit/Read-only state,
  and open tabs + the active one survive window reloads via workspace state.
  Files edited on disk by agents refresh in place (unsaved edits always win);
  files deleted on disk close silently. Binary/too-large files open as
  placeholder tabs.
- **Tree file operations**: right-click the tree — New file / New folder
  (rows, folders, and the pane background for repo root), Rename (F2 too), and
  Delete to the **Recycle Bin** with a confirm. Name entry uses a small modal
  (Electron has no native prompt). Renames rekey open editor tabs (unsaved
  edits follow the file); deletes force-close tabs under the path. Git colors
  refresh immediately after each operation.
- **Clickable file:line links in terminals**: claude's output mentioning
  `D:\repo\src\app.js:42` or `src/app.js:42` lights up — click to open the
  file in the preview at that line (relative paths resolve against the
  terminal's cwd, then the repo root; quoted paths with spaces work). Uses
  xterm's link-provider API, no new dependency. Known limit: unquoted paths
  containing spaces don't linkify.
- **⟳ Changes tab (git diff review)**: a pinned tab at the end of the strip
  (or the Diff toolbar button) opens a side-by-side Monaco diff of all
  uncommitted changes — worktree + index vs HEAD, untracked included, binary
  and huge files skipped, CRLF normalized so Windows checkouts diff cleanly.
  Per-file "open in tab" and refresh; 3 s cache, busted by tree operations.

### Changed
- **fs IPC is now jailed to the workspace**: `fs:write` and `fs:copyInto`
  destinations must live inside the sending window's own repo root (path
  resolve + case-insensitive prefix check) — previously any absolute path was
  writable. New `fs:create/mkdir/rename/delete` channels carry the same jail
  (`main/util.cjs` `jailed()`). Smoke grows to 42 checks: jail accept/reject,
  fsops round-trip incl. a real Recycle-Bin move, and a temp-git-repo diff
  fixture.

## [0.6.2] — 2026-09-28 (evening)

### Fixed — 0.6.1's PATH rebuild silently did nothing in the case it was for
- **`reg` was called by name**, so from a mangled PATH (the exact case the rebuild
  exists for) it wasn't found, the registry read returned '' and only the inherited
  junk survived. Now `execFileSync` on `%SystemRoot%\System32\reg.exe`, no shell.
- **`repairPath` itself injected the mangled entries**: its literals
  `'C:\Windows\System32\WindowsPowerShell\v1.0'` are JS escapes ("C:Windows…" plus
  a vertical-tab char from `\v`). Now built with `path.join` from `SystemRoot`.
- **Drive-relative entries dropped**: `C:Windows` passed the exists-check (statSync
  resolves it to C:\Windows); rebuild now requires `path.win32.isAbsolute`.
- Smoke: new check rebuilds FROM a mangled PATH — the old check ran from a healthy
  shell where `reg` resolved, which is why 0.6.1 passed while broken. 45/45.
- Symptom it fixes: agent terminals with a 5-entry PATH (`C:WindowsSystem32…`),
  node/npm/pnpm/python/git not found by name. Needs one VibeSpace restart.

## [0.6.26] — 2026-10-01

### Fixed
- **Renaming an agent tab now renames it on your phone too.** Before, the
  phone name was fixed when claude started, so a renamed tab still showed up as
  "VibeSpace · agent-1". The rename is sent to claude as `/rename <workspace> ·
  <name>`, which updates the Remote Control name and the `/resume` list title.
  It waits until the agent has finished its turn and you haven't typed since,
  so it never lands inside a half-typed prompt or a dialog. Verified live:
  `/rename` from the tab renamed the phone session, and a pasted `/rename` runs
  as a command.

## [0.6.25] — 2026-09-30

### Added
- **Choose which notifications you get** (⚙ Preferences → Notifications).
  Three switches for the Windows pop-ups:
  - **An agent needs your answer** (permission prompt or question): on.
  - **Something went wrong** (a failed turn): on.
  - **An agent finished its turn**: **off by default**. With many agents it
    fired constantly.

  The choice is machine-wide: one setting for every workspace, applied at once
  in all open windows (`<dataRoot>/notify.json`). Tab lights and the taskbar
  badge are unchanged and still show every state. A skipped pop-up is logged as
  `toast skipped`. Takes effect after one ↻ Restart per window. Smoke 74/74.

## [0.6.24] — 2026-09-29

### Fixed
- **Space stopped typing in every agent tab until you alt-tabbed twice.**
  - Cause, from the keydiag logs: every episode started right after a native
    `confirm()` box (Close tab, ↻ Restart). On Windows, Electron's window gets
    no real focus event after that box closes. Key presses still arrive, but
    typed characters are never generated until the window is re-focused.
  - xterm sends letters straight from the key press, but a plain Space only
    from the typed character. That's why letters kept working and Space didn't.
  - Every native dialog in workspace windows is now an in-app `confirmBox()`:
    close tab, ↻ Restart, ⟳ Update, tree delete, and close unsaved file.
    Enter = OK, Esc = cancel, and focus goes straight back to the terminal.

### Added
- **Tab ↔ conversation audit trail in the instance log** (`main/tablog.cjs`):
  - On window open: every tab, with its kind (claude/plain) and session ID.
  - After that, one line per change: new tab, closed tab, rename, session
    `— → <id>`, and kind changes.
  - Plus `claude launch` / `claude resume` lines.
  - **Warning:** a tab that looks like an agent (claude tab, or it has a live
    feed) but still has no conversation ID after 3 minutes is logged once as
    "a restart would NOT resume it". That's the state the IMPROVE UI tab sat
    in, unnoticed, for 12 hours.
  - Grep the log for `tabs:`.

## [0.6.23] — 2026-09-29

### Fixed
- **A claude you type yourself in a VibeSpace tab is now tracked like one
  VibeSpace launched.** Before, typing plain `claude` or `claude --resume <id>`
  started it without our hook settings. That meant no status lights, no session
  tracking and no phone control, so a restart reopened a fresh claude instead of
  that conversation. Every VibeSpace terminal now has a `claude` wrapper that
  adds `--settings` and the `--remote-control` name when they're missing.
  Subcommands (`claude update`, `attach`, …) and `-p` runs pass through
  untouched. Verified live: a hand-typed `claude --resume <id>` resumed the
  conversation, connected Remote Control and ran our hooks. Smoke 72/72.
- Background: a conversation first started from VS Code or cmd with a lowercase
  `d:\` is hidden from claude's `/resume` picker and refuses to open there
  ("This conversation is from a different directory"). That is Claude Code bug
  anthropics/claude-code#90588. `claude --resume <id>` is not affected.

Takes effect for new tabs after one ↻ Restart.

## [0.6.22] — 2026-09-29

### Fixed
- **"UserPromptSubmit hook … timed out after 10s" is gone. Your prompt is no
  longer held up to 10 s.**
  - The status hooks used to start a Git Bash process on every prompt and
    every tool call just to write `working`/`done` to a file. Claude waits for
    those hooks, and when the machine was busy a cold bash start took more
    than 10 s.
  - VibeSpace now writes the same words itself when the claude data feed's
    HTTP hooks arrive: nothing is spawned, and it answers in under 1 ms.
  - Lights, toasts, the taskbar badge and the busy check read the same status
    files, so they behave exactly as before.
  - The Git Bash hooks are only used if the feed server couldn't start.
- Verified live: submitting a prompt → working, end of turn → done, and a
  question from Claude → red "waiting" within 2 s, staying red while it waits.
  That last one is the "orange dot while stuck on a question" report; the fix
  came with 0.6.19's attention arbitration.
  Takes effect after one ↻ Restart. Smoke 71/71.

## [0.6.21] — 2026-09-29

### Added
- **Phone control:** agent tabs launch with `claude --remote-control "<workspace> · <tab>"`,
  so every agent shows up in the Claude phone app (Code tab). From the phone you
  can read the transcript, answer questions, approve prompts and send follow-ups
  to the same local session. Per-workspace opt-out in ⚙ ("Phone control"). While
  connected, transcripts sync to Anthropic. Applies to agents started after the
  change, so restart a workspace to pick it up.
- **📱 At PC / Away** header button. Claude only pushes to the phone while you're
  away. Away switches on when the screen locks or after 10 min idle, and back on
  unlock or when you return. The manual toggle waits until you've really been
  gone ≥ 2 min before your return flips it back. The state is machine-wide
  (`main/presence.cjs` drives claude's `CLAUDE_CLIENT_PRESENCE_FILE` marker).
  Going away warns about agents already waiting, because those won't re-notify
  the phone. Windows toasts are unchanged. Smoke 70/70.

## [0.6.20] — 2026-09-29

### Added
- **Prompt-cache chip** on finished agents, in the activity strip, peek card and
  board. `cache warm · 3:12` counts down live and turns amber in the last minute.
  After that it shows `cache cold`: the next message re-reads the whole context,
  which is slower and costs more. It hides while the agent works.
- **Compaction states**: the strip and board say "compacting context…" while
  claude compacts. An idle agent at 85 %+ context shows "auto-compact soon".
- **Background agents on the board** (agents started with `claude --bg` in this
  repo): name, state and age, plus **Attach**, which opens `claude attach <id>` in
  a new tab. The list refreshes every 15 s while the board is open. Closing the
  tab leaves the agent running.
- **↺ Resume button** next to + Claude. It opens Claude's picker in a new tab so
  you can continue an earlier conversation, and the pick is saved to that tab. It
  does the same as right-clicking + Claude, which still works.

### Changed
- **Permission prompts turn the light red at once.** Before, it took about 6 s,
  because only claude's "user is away" notification set it. The toast and
  taskbar badge move with the light, and the late notification no longer toasts
  a second time. When you approve, the light goes back to amber.
- **Session tracking is exact.** Each tab's conversation id now comes straight
  from claude's own data, tagged with the tab. `/clear` or `/resume` inside a tab,
  and two agents started at the same moment, are tracked correctly, so ↻ Restart
  and restore resume the right conversation. Agents started before 0.6.16 keep
  the old timing-based guess.
- **A conversation picked in the resume picker is saved right away**, as is one
  switched to with `/resume <id>`. You don't have to send a message first, so
  "pick, then restart before typing" no longer loses the pick. Verified live:
  claude reports the picked id about 1 s after the pick.

Takes effect after one ↻ Restart. Smoke 67/67.

## [0.6.19] — 2026-09-29

### Added
- **Agent board** (▦ Board next to + Terminal, or **Ctrl+Shift+B**). It covers
  the terminal area only, so the preview stays usable and the agents keep
  running underneath.
  - Every agent in this window appears as a card in one of four columns: **Needs
    you** · **Working** · **Done** (newest first) · **Other**. Empty columns
    shrink to a header with a count. In a narrow pane the columns stack.
  - A card shows the light, name and model, then one line: what the agent is
    doing, why it needs you, or the start of its last reply. Below that come
    context, cost, lines +/−, tasks with the current one, time working or since
    done, and subagents.
  - Click a card to jump to its tab. Esc or ✕ closes the board.
  - **Quick reply** on finished and failed agents: type, press Enter, and the
    text goes to that agent as if you typed it. Permission and question waits
    have no reply box, because typed text plus Enter could pick "Yes". You
    approve those in the terminal.
  - **Other workspaces**: other open VibeSpace windows are listed at the bottom
    with their agents as small chips. Click a row to switch to that window.
- The tab menu's **Agent info** panel now shows model, context (tokens), cost,
  lines, tasks and session name when the tab has feed data.

### Fixed
- **Opening a workspace that was already open briefly started a second copy.**
  The copy opened a window and spawned the saved agents' terminals for about 2 s
  before quitting. The launcher's Open button hit this whenever the workspace
  was already open. Now the copy just hands off focus and exits.
- The tab bar no longer slides tabs under the + Claude / + Terminal buttons
  when space runs out; the tabs scroll instead.

Takes effect after one ↻ Restart. Smoke 63/63.

## [0.6.18] — 2026-09-29

### Changed
- **Right-clicking an agent tab opens an options menu.** It used to start a
  rename. The menu has:
  - **Rename…**; double-clicking the name still renames directly.
  - **Agent info…**: a panel with name, kind, status, session ID,
    `claude --resume <id>`, the transcript path
    (`%USERPROFILE%\.claude\projects\…\<id>.jsonl`), folder and terminal
    ID. Each has its own Copy button, plus **Copy all** for a paste-ready block.
  - **Copy name**, **Copy session ID** and **Copy resume command**. The last
    two are greyed out until the conversation exists (after the first message).
  - **Close**, which asks the same confirm as ✕.
- The tree's right-click menu now uses the same shared helper
  (`common.js showMenu`, with separators and disabled items).

## [0.6.17] — 2026-09-29

### Added
- **Richer agent lights.** A red light with a lock means the agent needs
  permission, and a red light with a "?" means it's asking you a question. A
  red ✕ means the turn failed, for example on a rate limit or API error. It
  shows even when the light would otherwise say done. Hover the light for the
  reason, e.g. "needs permission: Bash — npm test".
- **Toasts say why**: "agent-2 needs permission: Bash — npm test". A failed
  turn now toasts and turns the taskbar badge red. Before, it left the light
  amber.
- **Activity strip** above the active terminal, one line:
  - while working: `● agent-2 · Edit src/app.js · 1m12s`
  - when finished: `done 3m ago · "first line of the reply"`; click the reply to
    read it
  - when it needs you: the reason, in red
  - on the right: context bar, model, `3/7 tasks` (click for the checklist) and
    the number of running subagents
- **Peek card**: hover an agent tab for about ⅓ s to see its state, model,
  context and cost, what it's doing now, its task list and the start of its
  last reply. It never takes focus from the terminal, and Esc closes it.
- **Task pill on tabs** (`3/7`) whenever the agent tracks tasks or todos. It
  hides a minute after an all-done turn ends.

### Changed
- The plan-limit chip now shows in every window, including windows with no
  running agent. Processes share the latest limits through
  `~/.vibespace/limits.json`, and data older than 6 h is ignored. A window whose
  reset time has passed shows — instead of a stale %.
- The "Claude is waiting for your input" idle nudge no longer counts as the
  agent needing you.

Tabs without feed data (plain terminals, agents started before 0.6.16) look
exactly as before. Takes effect after one ↻ Restart. Smoke 62/62.

## [0.6.16] — 2026-09-29

### Added
- **Context meter on every agent tab.** A thin bar along the tab's bottom edge
  shows how full the context window is: green under 60 %, amber under 85 %, red
  above that. It appears after the agent's first reply. Hover the tab name for
  the model, context % (used/total tokens), session cost and lines +/−.
- **Plan-limit chip in the top bar**: `5h ▰▰▱ 42% · 1h12m   7d ▰▱▱ 18%`.
  - It shows your Claude plan usage for the 5-hour and 7-day windows, with a
    countdown to the 5-hour reset.
  - Hover it for the exact reset times.
  - It turns red when a window reaches 90 %.
  - It stays hidden until claude reports limits (API-key accounts never do).
- **Claude data feed** behind both (`main/claudefeed.cjs`):
  - A local server receives claude's status line and HTTP hooks.
  - Both are injected through the `--settings` file every agent already gets.
  - It also collects "now doing", attention, last reply and tasks for the
    next UI steps.
  - The existing status lights don't depend on it.
  - If you have your own statusLine, it keeps working: VibeSpace passes the same
    data to it and shows its output.

Takes effect after one ↻ Restart; running agents pick it up when relaunched.
Smoke 60/60.

## [0.6.15] — 2026-09-29

### Changed
- **Git moved to the left sidebar, like VS Code's Source Control.** The left
  pane now has **Files | Git** tabs. The Git tab shows a yellow count of
  uncommitted files.
  - The **Changes / History** lists live in that Git tab.
  - Clicking a file opens its diff in the preview's pinned **Diff** tab.
    Switching the sidebar to Git never covers the file you're reading.
  - The Changes list refreshes by itself while visible, as agents edit files.
  - The sidebar view is remembered per workspace.
  - The branch chip always opens full-repo History (clearing a file filter).
    The Diff button and tree → Git history open the sidebar too, and pressing
    the same entry point again goes back to Files.

## [0.6.14] — 2026-09-29

### Added
- **Git history.** The pinned preview tab is now **Git**, with two modes:
  - **Changes** is the old uncommitted diff.
  - **History** is new:
    - A searchable commit list with branch/tag pills.
    - A yellow ↑ on commits not pushed yet.
    - An `agent` badge on commits with a `Co-Authored-By: Claude` trailer.
    - A blue dot on commits that are new since you last looked.
    - Click a commit to see its message and changed files (+/− counts,
      renames shown as `old → new`). Click a file for its before/after in the
      diff editor.
    - Merge commits diff against their first parent.
- **Branch chip in the top bar**: `main ↑2 ↓1`.
  - Shows unpushed/behind counts and a red warning when the repo is stuck
    mid-merge or mid-rebase.
  - Click it for History.
  - It updates every 10 s, on focus and on file changes. When an agent
    commits, the History list refreshes on its own.
- **Tree → right-click → Git history** on any file or folder. File history
  follows renames.

### Fixed
- **The Changes tab always said "Not a git repository".** Its security check
  (`U.jailed`) only accepts paths strictly *inside* the repo, so it rejected
  the repo root itself.
- **Our background git calls could make an agent's commit fail** with
  `index.lock exists`, because `git status` briefly locks the index. All
  read-only git calls now run with `GIT_OPTIONAL_LOCKS=0` (and never prompt
  for credentials).
- The "no changes" placeholder no longer covers the file list and swallows its
  clicks.

Read-only by design: nothing in the Git pane writes to the repo. Takes effect
after one ↻ Restart. Smoke 57/57.

## [0.6.13] — 2026-09-29

### Fixed
- **Dropping files onto a terminal pastes their paths** (Windows Terminal style:
  full path, quoted if it has spaces, several files space-separated). Drop an
  image from Explorer onto a Claude tab and Claude attaches it. Dropped text
  pastes as-is. Before this the terminal had no drop handler and nothing happened.
  Takes effect after one ↻ Restart.

## [0.6.12] — 2026-09-29

### Changed
- **↻ Restart brings the window back maximized and focused.** The relaunch passes
  `--restarted`; the new window maximizes and is brought to the front (with an
  always-on-top nudge if Windows' focus-stealing rules would leave it behind).
- **Windows remember their geometry** per workspace (`instances/<id>/window.json`:
  normal bounds + maximized), restored on every open; bounds that are no longer on
  any display are ignored. Windows are created hidden and shown on
  `ready-to-show` (no white flash). Verified: restarted → maximized+focused;
  normal reopen → maximized restored.

## [0.6.11] — 2026-09-29

### Fixed
- **"Some agents seem busy" false alarm on ↻ Restart** with one idle (green) agent.
  The check counted any terminal input/output in the last 5 s — and with Claude's
  mouse tracking on, merely moving the mouse toward the button sends input. Now a
  tab with a status light is busy only while its light is **working** *and* it's
  still producing output (a stuck light after an interrupt doesn't count); tabs
  without a light count recent OUTPUT only. Input never counts. The confirm names
  the busy agents. Verified via CDP: green + activity → not busy; amber + output →
  names the agent; amber but silent 16 s → not busy.
- **Status hooks capped at 10 s** (`timeout: 10`). A cold Git Bash start under load
  once took ~30 s (Claude's default cap) and, because UserPromptSubmit hooks block
  the prompt, delayed the user's message by 30 s. Root cause not reproducible
  (warm runs ~100 ms, broken-env runs too); the cap bounds the worst case.

## [0.6.10] — 2026-09-29

### Fixed
- **Preview header overflowed when the pane was squeezed**: at 240px its content
  needed 458px and all four buttons (Edit/Save/⌕/Diff) were pushed out of view.
  Now the buttons never shrink, the path gives way first, the file name ellipsizes,
  and below 420px (container query on `#viewer`) the path hides and buttons go
  compact. Measured via CDP at 220/240/300/420/700px: no overflow, no clipped
  buttons.

## [0.6.9] — 2026-09-29

### Fixed — the actual cause of "node / python / MCP servers not found" in terminals
- ptyhost copied the environment (`{ ...process.env }`) and then read/wrote
  `env.PATH`. On Windows the variable is `Path`; in a plain object copy `Path` and
  `PATH` are **two keys**, so every terminal got the full `Path` *plus* a stripped
  `PATH` (`.local\bin` + 3 System dirs) — and the stripped one won. Result: node,
  python, pnpm and stdio MCP servers launched by bare name (`mcp-postgres`, `node
  …/index.js` → pg-*, raze, reddit-rss "CONNECTION_CLOSED") all failed inside
  VibeSpace terminals. The 0.6.1 registry rebuild was correct but never reached
  ptys because of this. Now the pty env always has exactly one `Path` key.
- Smoke: 50 — incl. a real pty that must resolve `node` by name with the user npm
  dir on PATH, launched from a deliberately stripped shell.
- Existing terminals keep their broken env until their window is restarted.

## [0.6.8] — 2026-09-29

### Changed — attention toasts name the workspace AND the agent
- Toast title is now **`<workspace> · <agent tab name>`** (was the literal
  "VibeSpace — <tab>"), body "<agent> finished its turn" / "<agent> needs your
  input", with the workspace's logo as the toast icon. Click still focuses the
  window and the exact tab.
- Toasts now also fire when the window is focused but you're on a *different* tab
  (only suppressed when you're looking at that exact agent). The renderer reports
  the active tab to main (`activeTerm` in state).
- Note for users with a global Claude notify hook: it can skip its own toast when
  `$env:VIBESPACE_TERM_STATUS` is set (every VibeSpace terminal has it) to avoid
  duplicate toasts — done for the owner's `~/.claude/notifications/notify.ps1`.

## [0.6.7] — 2026-09-29

### Fixed
- **Right-click paste pasted twice in Claude tabs.** Once past its trust screen,
  Claude Code enables full mouse tracking (`?1000/1002/1003/1006h`), so xterm
  forwards the right-click to Claude — which pastes from the clipboard itself —
  and our own contextmenu handler pasted again. Right-click now leaves pasting to
  the program whenever it tracks the mouse (`term.modes.mouseTrackingMode`);
  plain shells keep VibeSpace's paste. Reproduced and verified via CDP-driven real
  right-clicks: Claude tab 2 → 1, PowerShell tab 1 → 1.
- **Ctrl+Shift+C never interrupts** — it copies a selection or does nothing
  (Windows Terminal convention); plain Ctrl+C without a selection still interrupts.

## [0.6.6] — 2026-09-28

### Removed
- **📨 Sync Docs button and its broadcast transport** (`main/broadcast.cjs`, IPC,
  preload bridge, smoke test). "Update all docs" is a standing rule for agents
  (CLAUDE.md "How we work" + the `/sync-docs` skill), not a UI feature.

## [0.6.5] — 2026-09-28

### Fixed — new/re-logo'd workspaces showing the VibeSpace logo when pinned
- **Default workspace icon is now a per-name letter mark** (colored rounded square
  + initial) instead of the VibeSpace app logo. A brand-new workspace wearing the
  app's own logo looked like VibeSpace itself — and a pin made in that first
  second froze that image (reverts the 0.5.x "new workspaces default to app.ico").
- **Logo swaps rewrite taskbar pins too** (`User Pinned\TaskBar\*.lnk` matched by
  `--workspace=<id>`), not only Start Menu/Desktop shortcuts, and re-announce the
  window's AppDetails. Pins cache their icon at pin time; nothing refreshed them.

## [0.6.4] — 2026-09-28

### Fixed — pinned workspaces showing the Electron logo (root cause)
- Pinning a **running** workspace window whose AppID had no Start Menu shortcut
  (anyone who never used the launcher's Pin button) made Windows invent a junk
  `Electron.lnk` — the pin showed the Electron logo and relaunched nothing. Found
  4 of 7 workspaces in this state.
- Every workspace window now **claims its taskbar identity** at open:
  `setAppDetails` (AppID, icon, relaunch command, display name — pinning the
  running window now yields a correct pin), **auto-creates its Start Menu
  shortcut** if missing, and **deletes junk `Electron*.lnk` strays** that target
  our exe with no arguments (never other apps' shortcuts). Smoke: 48.

## [0.6.3] — 2026-09-28

### Added — the knowledge system is a standing rule, not a button
- **DECISIONS.md** — flat append-only decision log, seeded with every major
  decision to date (hot-reload opt-in, pty attach, status hooks, PATH rebuild,
  live tree, picker pinning, …).
- **CLAUDE.md "How we work"** — every agent in this repo records decisions /
  changelog entries / lessons / TODOs / memory **as they happen**; "update all
  docs" runs `/sync-docs`; the 📨 button is optional sugar. A task isn't done
  until the docs are current.

## [0.6.2] — 2026-09-28

### Added — resume an existing conversation on purpose
- **Right-click `+ Claude` → "resume conversation…"**: the new tab opens claude's
  interactive `--resume` picker instead of a blank session.
- **Picked conversations get pinned**: the tracker now recognizes picker-launched
  tabs and pins the OLD session file that comes alive (appends after launch on a
  file born before it) — so restarts resume the conversation you actually chose,
  never a stray blank one. Excludes files owned by other tabs; most-recent-write
  wins. In-tab `/resume` (typed mid-session) is still untracked — see TODO.

## [0.6.1] — 2026-09-28

### Fixed — the stripped/mangled PATH class of bugs, for real
- **PATH is rebuilt from the registry (machine + user) at app boot.** Windows
  launched through agent-spawned chains inherit a broken PATH — stripped (only 2
  entries) or mangled (backslashes eaten: "C:Windows") — which broke `node`,
  `python`, `git` by name in every terminal AND every process VibeSpace spawns.
  `util.rebuildPath()` unions the authoritative registry PATH with whatever was
  inherited, expands %vars%, dedupes, and drops entries that don't exist on disk
  (mangled and %unset% leftovers die there). Applied to the process env at the
  very top of index.cjs, so ptys, git status, claude --version, builds —
  everything downstream — gets the full PATH. Existing windows need one restart
  (agents auto-resume) to heal; this replaces the 0.3.2 System32-only band-aid.

## [0.6.0] — 2026-09-28

### Added — "update all docs" system
- **📨 Sync Docs button** (workspace topbar): broadcasts `/sync-docs` to every
  Claude agent tab in every open workspace — one click, all agents sync. Transport
  is a watched trigger file (`~/.vibespace/broadcast/cmd.txt`), so workspaces
  running as separate processes all receive it, including the sender's own agents.
- **`/sync-docs` skill** (`.claude/skills/sync-docs`): the docs ritual — CHANGELOG,
  DECISIONS.md (new, flat decision log), CLAUDE.md lessons, TODO re-triage, README
  drift check, and agent memory updates. Docs and memory only, never code.
  Copy the skill folder into other repos to enroll them.

## [0.5.5] — 2026-09-27 (afternoon, part 2)

### Added
- **Drag to reorder tabs**: grab a tab and drop it anywhere in the bar — order
  persists in the workspace state. Follows the splitter drag rules (window
  capture listeners, no `setPointerCapture`); a 4 px threshold keeps clicks
  and the double-click rename from ever starting a drag.
- **Drag & drop into the tree**: drop files from Explorer onto any folder row
  (green highlight) or the tree background (repo root) — files are COPIED in,
  never overwriting (`name (2).ext` collision rename). The live tree watcher
  picks them up immediately.
- **Drop an image on the workspace logo** (top-left) to set it as the workspace
  logo — same flow as the 🏷 button / clicking the logo.

### Changed
- **Removed the duplicate 🏷 Logo… header button** — the top-left workspace
  logo already changes it on click (and accepts dropped images); the button's
  re-pin hint moved into the logo's tooltip.
- **Red light no longer cries wolf**: the idle "waiting for your input" nudge
  (fires ~60 s after an agent finishes) used to flip finished tabs from green
  to red, making both colors mean the same thing. The Notification hook now
  reads the notification JSON on stdin and drops the idle nudge — **red =
  agent demands input** (permission, question, choice), **green = task
  completed** (stays green while idle), orange = working. Applies to
  terminals launched after the update; running agents pick it up on restart.

### Fixed
- **Tab rename fought you for focus**: clicks inside the rename input bubbled
  to the tab's click handler → `activateTab` → `term.focus()`, ripping focus
  to the claude terminal mid-typing; and committing never rebuilt the bar
  (the mid-rename redraw guard saw the still-mounted input), leaving a stuck,
  un-focusable input as the tab face. The input now stops mouse-event
  propagation and removes itself before the rebuild.

## [0.5.4] — 2026-09-27 (afternoon)

### Added
- **Live file tree**: a recursive repo watcher (main/treewatch.cjs, ignores
  node_modules et al., 700 ms debounce) pushes `tree:changed` → the tree rebuilds
  from disk, preserving expanded folders, the selected file, and scroll position.
  The window also rebuilds on focus. Files created by agents or external tools now
  appear immediately. Ignore rules unified in util (`IGNORED_NAMES/SUFFIXES`,
  `isIgnoredPath`) and shared by tree, Ctrl+P index, and watcher. Smoke: 22.

## [0.5.3] — 2026-09-27 (midday)

### Added
- **`--screenshot=<path>` docs mode**: opens a workspace, stages demo terminal
  content + status lights, captures the window to PNG, exits. Produced
  assets/screenshot.png for the README. (capturePage needs a VISIBLE painted
  window — hidden windows fail with UnknownVizError; the mode shows the window.)
- Terminal restore keeps saved termIds (stable pty/session ids across restarts).

### Fixed
- **Agent tab rename was a lottery while agents ran**: the tab bar redrew on every
  status change / session capture, destroying the rename input mid-typing. The bar
  now skips redraws while a rename is live; tabs rename on **right-click** as well
  as double-click (tooltip says so).
- **"Electron" name/icon hijacking a workspace's taskbar identity**: pinning a
  *running* window in dev mode makes Windows drop a junk `Electron.lnk` (bare
  electron.exe target, no icon) into the Start Menu root, which shadows the
  workspace's real AUMID registration. Diagnosis + removal documented in WORKLOG.
  shortcuts.cjs now spawns Windows PowerShell by absolute path (bare
  `powershell.exe` fails in stripped-PATH chains, which would silently break
  shortcut creation/refresh).

### Added
- **🏷 Logo… button in the workspace window's top bar** — swap the workspace logo
  from inside the window (was launcher-only, which nobody found). The window
  reloads onto the new icon; agents survive and re-attach (0.4.0 attach), and the
  taskbar pin refreshes on the next re-pin. The topbar **logo image itself is
  clickable** for the same action (hover outline marks it). Logo swaps also re-write
  existing .lnk files and nudge the Windows icon cache (`ie4uinit -show`), so pinned
  taskbar icons refresh without a manual re-pin.

## [0.5.2] — 2026-09-27 (morning, part 2)

### Added
- **↻ Restart VibeSpace button** — appears automatically when the source tree
  changes under a running window (fingerprint of main/preload/renderer: file
  count + size + newest mtime, probed at window open and every 30 s; dev runs
  only). Click → busy-aware confirm → the app relaunches itself onto the new code
  and every agent conversation auto-resumes. This replaces default-on hot reload
  with "automatic detection, manual restart". Verified live: a touched renderer
  file triggered detection and the notification within one probe cycle.

## [0.5.1] — 2026-09-27 (morning)

### Changed
- **⟳ Update & Restart All only appears when there's something to restart onto.**
  Claude Code auto-updates itself in the background, so the button's job is the clean
  restart of all agents onto the new version — it is hidden by default and shows
  only when the on-disk version no longer matches what this window's agents were
  started on (baseline at window open; disk re-probed every 5 min; re-baselined
  after a restart-all). Smoke: 18 self-tests (version parse/compare added).

## [0.5.0] — 2026-09-27 (overnight session, part 2)

### Added — agent supervision (RESEARCH-USER-PAIN.md shortlist)
- **Per-tab agent status lights** — claude tabs are launched with injected hooks
  (`claude --settings <per-instance file>`, merged with the user's own settings)
  that append working/waiting/done to a per-terminal status file. Live dot on the
  tab: amber pulse = working, red pulse = waiting for you, green = finished.
- **Attention toasts + taskbar badge** — when the workspace window is unfocused,
  waiting/done raises a Windows notification; clicking it focuses the window AND
  the exact tab. Taskbar overlay dot clears when the window is focused.
- **Ctrl+Shift+U** — jump to the next tab that needs you (waiting first, then done).
- Unread tabs render bold until visited.

### Added — daily-driver QoL
- **Ctrl+P fuzzy file finder** — palette over the whole repo (same ignore rules as
  the tree, index cached 5 s); Enter opens in the preview. Works even while a
  terminal has focus.
- **Ctrl+F terminal search** — find bar for the active terminal
  (@xterm/addon-search; Enter/Shift+Enter cycle, Esc closes; Monaco keeps its own).
- **Session picker on dead resume** — a saved session whose .jsonl is gone opens
  claude's interactive `--resume` picker instead of silently erroring.
- **Tree git colors** — `git status --porcelain` (3 s cache main-side) colors
  modified/added/untracked/deleted files and their parent folders; refreshed every
  30 s while the window is focused. Graceful: no git / not a repo → no colors.
- **Expanded folders remembered** per workspace; ignore list extended
  (playwright-report, test-results, .tsbuildinfo, .eslintcache, …).

### Packaging
- **electron-builder**: `npm run dist` (NSIS installer) / `npm run dist:dir`
  (unpacked). Installer built and validated: **16/16 smoke from the packaged
  binary** plus a clean packaged workspace boot. `npmRebuild: false` — node-pty's
  installed prebuilds are copied (source rebuild fails in winpty's gyp without a
  full VS toolchain). Not installed anywhere; shortcut migration remains manual.

### Fixed
- Packaged builds: ptys cannot spawn with an asar cwd (error 267) — `U.BIN_ROOT`
  is a real directory next to the exe when packaged; smoke uses it for pty cwds.

Smoke: 16 self-tests.

## [0.4.0] — 2026-09-26/27 (overnight session)

### Added — agent survival layer (RESEARCH-HOTRELOAD.md Layers 2+3)
- **Ptys survive renderer reloads** — the flagship fix. Live ptys (and the claude
  processes inside them) are no longer killed when a window reloads: ptyhost keeps a
  256 KB output ring per terminal, and the reloaded renderer re-attaches via the new
  `pty:list` IPC — same termIds, scrollback restored from the buffer, no respawn, no
  `claude --resume` round-trip. Applies to dev hot reload, logo swaps, and
  renderer-crash recovery (`render-process-gone` no longer kills anything).
  Verified E2E: the claude.exe PID was identical across a real `--watch` reload.
- **Busy-guard** (`devwatch` + `ptyhost.busyNow`): the opt-in watcher defers its
  reload/relaunch while any terminal had output or input in the last 5 s — a `main/`
  save waits for agents to go idle instead of interrupting mid-run.
- Smoke: 13 self-tests (ring buffer lifecycle + busyNow signal).

### Fixed
- ptyhost: `write()` now records activity (the reload guard needs input too);
  removed a stray `\+` PATH-entry strip from repairPath.

## [0.3.0] — 2026-09-26 (late)

### Changed
- **Dev hot reload is now opt-in** (`--watch` CLI flag or `VIBESPACE_WATCH=1` env;
  `npm run dev`). Previously every unpackaged process — launcher and all workspace
  windows — watched the source tree, so one save reloaded/relaunched *every* open
  instance and interrupted every agent running inside VibeSpace. Normal windows now
  never watch; `VIBESPACE_NO_WATCH=1` still force-disables. A watched launcher
  propagates the flag to workspaces it spawns. Full analysis + follow-up fix layers
  (ptys surviving reloads) in RESEARCH-HOTRELOAD.md.

### Added
- Smoke tests for the devwatch gate (10 self-tests now). Note: the pty echo test must
  run from a normal shell — inside a Claude pty, stripped PATH + nested ConPTY break it
  (see CLAUDE.md).

## [0.3.2] — 2026-09-26 (late night, hook-error investigation)

### Changed
- **Terminal PATH repair**: every pty now guarantees System32 / WindowsPowerShell /
  Windows on its PATH even when the window was spawned from an environment with a
  stripped PATH (e.g. an agent shell). Root cause of "hook errors only in VibeSpace"
  reports: Claude Code runs hooks via Git Bash, and a bare `node`/`powershell` only
  resolves if the inherited PATH is complete. Plugin/hook commands were also switched
  to absolute paths earlier (vercel plugin hooks, notify.ps1 hooks) — after both fixes
  the errors did not recur.

## [0.3.1] — 2026-09-26 (late night, review pass)

### Fixed
- **Session tracking was dead for fresh repos**: the tracker resolved the Claude projects
  dir once at window open and bailed (without even its poll timer) when it didn't exist —
  but Claude Code only creates that dir on the conversation's first message. Brand-new
  repos (e.g. right-clicked into existence) never got session capture until the window
  was reopened. The dir is now re-resolved on every scan until it appears.
- **Logo swap orphaned every running agent**: `ws:updateLogo` reloaded the window without
  killing its ptys. Mitigated by kill-before-reload (tabs auto-resume); the full no-kill
  fix remains Layer 2 in RESEARCH-HOTRELOAD.md.
- Smoke suite: 11 self-tests now (fresh-repo capture included). Note for agents writing
  tests: build Windows paths with `String.fromCharCode(92)` in generated code —
  heredoc/escape chains silently turn `` into a vertical tab and make paths
  drive-relative, which `path.resolve()` then mutates asymmetrically.

## [0.2.1] — 2026-09-26 (night)

### Added
- **Terminal copy/paste** (Windows-Terminal-style): Ctrl+C copies when text is selected
  and interrupts when it isn't; Ctrl+V / Ctrl+Shift+V paste; right-click copies the
  selection or pastes; Ctrl+Insert / Shift+Insert supported. Clipboard goes through
  main-process IPC (Electron `clipboard`) — no web permission prompts.

## [0.2.0] — 2026-09-26 (evening)

### Added
- **Explorer right-click → "Open with VibeSpace"** on folders and folder backgrounds
  (HKCU registry, per-user). `--open-repo=<path>` CLI mode auto-creates the workspace and
  opens it. Managed from the launcher (🧩 Right-click menu button).
- **"VibeSpace Launcher" shortcut** (Desktop + Start Menu) as the always-available entry point.
- **⇄ Layout toggle** — terminal dock bottom ↔ right (three vertical panes:
  tree | preview | agent conversation). Position and pane sizes persisted per workspace.
- **Logging & diagnostics**: per-instance log files in `~/.vibespace/logs/` (rotated at
  1 MB) capturing boot, pty spawn/exit, session capture, `claude update` output, renderer
  warnings/errors, crashes; console tee; 🐞 Logs button; **Ctrl+Shift+D** copies a full
  diagnostics bundle (versions + state + log tails) to the clipboard.
- **Dev hot reload**: saving `renderer/`/`preload/` reloads open windows (agent terminals
  killed + auto-resumed from state); saving `main/` relaunches the app with the same args.
  Dev-only, `VIBESPACE_NO_WATCH=1` to disable.
- **Logo… button** on launcher cards — swap a workspace's logo anytime
  (window icon updates live; re-pin the shortcut to refresh its icon).

### Fixed
- **Stale-code bug (the "cannot resize at all" report):** the `app://` protocol used
  `net.fetch(file://…)`, which serves cached responses — hot reloads shipped mixed
  old/new bundles and the drag handler died on a missing function. The protocol now reads
  from disk and serves with `Cache-Control: no-store`.
- **Splitter resize**: original version derived each drag step from the pane's *rendered*
  size, which flexbox shrink fed back into itself (spiraling sizes = the "glitchy" feel).
  Now: size captured once at drag start + cumulative `clientX/clientY` deltas applied to
  the frozen value; drag listeners on the window (no `setPointerCapture` — misbehaves with
  remote-control injected input); terminal pane owns its size (`flex: 0 1 auto`) so the
  divider tracks the pointer 1:1; xterm refit throttled to 120 ms during drags.
- **File tree collapse**: `.hidden` class had no CSS rule in the workspace stylesheet —
  folders could be expanded but never collapsed.
- **Monaco icon font** blocked by CSP (`font-src` now allows `data:`).
- `claude` spawn deprecation noise: updater now spawns `claude.exe` directly.
- GPU/renderer hardening: hardware acceleration disabled (blank-window instability on
  remote-display setups), renderer auto-restart on `render-process-gone`.

## [0.1.0] — 2026-09-26 (initial build)

### Added
- Per-repo **workspace windows**, each its own process with a unique
  **AppUserModelID** (`vibespace.workspace.<id>`) — the Chrome-profile mechanism —
  so every repo pins to the taskbar as its own app.
- **Launcher** — create workspaces (name / repo folder / logo png/ico/svg/jpg/webp),
  open, pin, remove. Logos become multi-size Windows `.ico` (16/32/48 BMP + 256 PNG).
- **.lnk generator** (`assets/ps/set-shortcut.ps1`) — shortcut + AUMID written via
  shell property store (`IPropertyStore`, `PKEY_AppUserModel_ID`); verified with
  `Get-StartApps`.
- **Workspace window**: file tree (lazy, ignore-list), Monaco preview with
  read-only-by-default + Edit/Ctrl+S light editing, resizable panes.
- **Agent terminals**: xterm.js over node-pty (PowerShell, ConPTY), named tabs,
  `+ Claude` / `+ Terminal`, per-tab session capture.
- **Session tracking**: watches `~/.claude/projects/<munged-path>/` for the `.jsonl`
  created on a conversation's first message; terminal→session association bounded by
  neighbouring claude launches; survives restarts.
- **⟳ Update & Restart All**: one `claude update`, then every terminal relaunched with
  `claude --resume <session-id>`.
- **State persistence**: tabs (name/cwd/session id), layout sizes, auto-resume flag —
  per workspace, enriched main-side with discovered session ids.
- **Smoke tests** (`npm run smoke`): munge, live session discovery, ico build, registry
  CRUD, pty echo — 8/8.
