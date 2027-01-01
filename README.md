# 🐰 hop

**Terminal access for humans and agents.**

Hop gives you secure browser access to local terminals and a built-in MCP server for creating, driving, and auditing agent sessions over the same runtime.

📱 **On iPhone:** [hop-ios](https://github.com/jzthree/hop-ios) is the native app for the same sessions — open source, in its own repo.

> **macOS/Linux** — Requires cloudflared for tunneling

```
           (\(\ 
           ( -.-)    "hop into your shell"
           o_(")(")
```

<p align="center">
  <img src="docs/hero-overview.svg" width="980" alt="One hop runtime, three surfaces: a browser window, an MCP agent panel, and a CLI window all attached to the same live terminal session. Web sharing with presence and take/release control; MCP agents that create, drive, and read sessions; and a CLI that attaches from any terminal." />
</p>

## Why Hop

- **Browser terminal from anywhere** — Tunnel through Cloudflare with no port forwarding
- **MCP-native terminal control** — Claude Code, Codex, Gemini, Cursor, and other MCP clients can create terminals, stream output, and send input through Hop
- **Agents that survive a restart** — Claude Code, Codex, Antigravity, Grok Build and OpenCode (for open-weight and local models) come back with their conversation, and show in Chat. [Add another](docs/ADDING-AN-AGENT.md) with one file
- **One runtime for humans and agents** — The browser UI, local CLI, and MCP server operate on the same sessions
- **Operationally useful primitives** — Named sessions, port sessions, auto-attach, and explicit workspace snapshots
- **Auditability built in** — Per-session logs, isolated agent history, and TUI-aware capture defaults
- **Security when you need it** — Password + 2FA, custom domains, and multi-user support

## 🚀 Quick Install

Most users only need the npm install. Source install is mainly for development or local hacking.

### From npm (easiest)

```bash
npm install -g hop2
```

Node 20 or newer, on macOS or Linux; no compiler needed. (Alpine is the
exception: `apk add python3 make g++ bash`, then
`npm_config_build_from_source=true npm install -g hop2`.)

That installs the **nightly** — a build from the latest green `main`, which
is usually what you want here since almost every commit is a fix. To hold
still on a version that was deliberately cut and used:

```bash
npm install -g hop2@stable
```

This installs:
- `hop` — main CLI / daemon / browser terminal entrypoint
- `hop-mcp` — MCP server exposing Hop terminals and sessions
- `hop-mcp-setup` — MCP client auto-config helper

Then:
```bash
hop
```

If you want agent access too:

```bash
hop-mcp-setup
```

### From source (one-liner)

```bash
git clone https://github.com/jzthree/hop.git ~/.hop && \
cd ~/.hop && npm install && \
sudo ln -sf ~/.hop/hop /usr/local/bin/hop
```

### From source (manual)

```bash
# Clone the repo
git clone https://github.com/jzthree/hop.git ~/.hop

# Install dependencies
cd ~/.hop && npm install

# Add to PATH (pick one)
# Option A: Symlink (requires sudo)
sudo ln -sf ~/.hop/hop /usr/local/bin/hop

# Option B: Add to PATH
echo 'export PATH="$HOME/.hop:$PATH"' >> ~/.zshrc
source ~/.zshrc
```

## Quick Start

### Browser access
```bash
hop
```

`hop` is safe to put at the end of your shell rc (`~/.zshrc`): it only launches
for interactive terminals — non-interactive shells (`ssh host <cmd>`, scp/rsync,
scripts, cron) and shells already inside a hop session are silently unaffected.

First run:
1. Optionally set a password with `hop password set`
2. Scan the authenticator QR code
3. Note the URL
4. Press Enter to start your first local terminal

Then open the URL from another device, sign in, and pick or create a session.

### MCP access

```bash
hop
hop-mcp-setup
hop agent-skill install
```

Then restart your MCP client. `hop-mcp-setup` auto-detects and configures supported clients such as Claude Code, Claude Desktop, Cursor, Gemini CLI, Codex CLI, VS Code / Copilot, and Antigravity. `hop agent-skill install` installs Hop's bundled skills (`hop-session`, `hop-manager`, `hopa`, `hop-wiki`, and `hop-ceo`) for Claude Code, Codex, and Antigravity.

Typical use cases:
- Launch a dedicated Claude Code / Codex / Gemini terminal and drive it over multiple turns
- Create isolated agent sessions with per-session history and audit logs
- Read terminal output incrementally instead of screen-scraping a browser
- Build higher-level agent workflows on top of stable terminal/session primitives

For full MCP usage, tools, and subagent workflows, see [README-MCP.md](./README-MCP.md).

## Everyday Workflows

### Create and Reuse Sessions

Create multiple independent terminal sessions from the Session Picker (`/sessions`):

- Create a new named shell session
- Join any existing session
- Share a live session between multiple devices
- Save selected live terminal sessions into a named workspace when you want to reuse them later

The sidebar, session wall and open terminal show how long ago the terminal last produced output, including screen redraws. Hover over the time for the exact local date and time. If a parked session has no live terminal, Hop shows its last completed agent turn when available.

On desktop, small trackpad movements add up to one terminal row at a time. A mouse-wheel notch moves four rows in local scrollback. Spin the wheel to coast, then reverse direction, click or press a key to stop. Full-screen apps control how far their own view moves.

Scratch sessions stay live-only unless you explicitly save them into a workspace. To save reusable definitions from the CLI:

```bash
hop session add workspace-shell --cwd ~/src/my-project --workspace dev
hop session add myapp --port 3000 --workspace dev
```

Use `hop workspace save <name>` to snapshot selected live terminal sessions, or `hop session add ... --workspace <name>` when you want to define a reusable terminal or port entry directly.

Inspect or remove saved workspace definitions with:

```bash
hop workspace show dev
hop workspace delete dev
```

On Mac, select terminal text and press ⌘C or choose **Edit → Copy**. This works in the main terminal, split panes, and live tiles. A selection in Chat, Views, or a text field takes priority. Ctrl+C still goes to the terminal.

A terminal shared by someone else keeps the background its colors were chosen for. If they work in a dark theme and you in a light one, only that terminal is dark.
Its size follows your window as your own sessions do: opening or clicking it takes the size unless someone typed there in the last minute, and typing always takes it back. Both hops need this version.

### Read and reply in Chat

Switch between **Terminal** and **Chat** in the session header. The session stays connected. Both modes use the same text size. Change it in Settings or use ⌘+ and ⌘− on Mac. Chat keeps your reading position and filter while you switch modes or move the conversation into a side column.

- **My chat** opens first and shows your messages, the replies to them and any question for you. Each stretch of check-backs and messages between agents folds into one line, such as **Agent chat for 3m 15s**, even when the page starts in the middle of a turn. Open it to read it in place. Views published along the way stay visible. Chat looks back up to three pages for your last exchange. If it still sees only agent chat, choose **My last message** to jump straight to your most recent prompt, then **Latest** to return.
- **All** shows everything in order, including messages between agents in full. Each stretch of agent chat is set in, slightly smaller, with a line down its side, so your own chat stands out. Within it, a message to the agent is in a box and the agent’s answer has its coloured mark. Select a message to fold it to a line.
- **Side by side**, on wide screens, keeps **My chat** on the left and puts agent chat in its own column. As you scroll your chat, each stretch of agent chat sits level with its **Agent chat** line and a connector joins the two, like a comment in a document. A long stretch near the bottom starts a little higher. You can scroll the column on its own: your chat stays put, and **Follow my chat** lines them up again. Meanwhile the column's header says which message in your chat this stretch came after. Select it to go there, or select an **Agent chat** line to show it in the column. Drag the column's edge to resize it and double-click the edge for the default width.
- Chat remembers the choice for each session on this device. Other sessions start in the one you chose last.
- **Since you last looked** shows counts and a short excerpt when you return to new work. Select it to jump back in. The reading marker stays on this device and advances when the latest timeline entry is in view. If the marker falls outside the loaded history, **Recent** counts only the available entries.
- **Chapters** lists your prompts in order, with reply previews and a marker for your current place. Choose a prompt to jump to that exchange.
- Scroll toward the top to load older messages in place. **Load earlier messages** also works from the keyboard and inside Chapters or Find. **Latest** or **New activity** takes you back to the live conversation.
- Each answer has one heading, such as **Claude worked 2m**. Select **worked 2m** to see the earlier progress updates, tools and step counts behind it, or **Working…** while they are still arriving. Elapsed time starts at the first recorded activity. In agent chat the work has its own **Worked for** line.
- **Subagents working** appears above the message box while the session's agent has sent out others (Claude Code, Codex and Antigravity). Each line shows its job, what it is doing now and for how long. Select one to read its conversation, and **Back** or Esc to return. Finished ones stay for ten minutes. Later, use **Read its conversation** on the step that started it.
- The time appears where the conversation jumps: on another day, or after an hour or more. Point at a message, or tap it, to see when it was sent.
- Marks along the right edge show where your messages, starred answers and open questions are in the loaded chat. Point at one to read the message and select it to go there. Phones leave them out.
- Edits show their diffs with the work. Changes made through shell commands may have no recorded diff.
- Open **Find** (⌘F or Ctrl+F with Chat focused) to jump to a recent prompt or search the loaded messages. Use **Only mine** to focus on your prompts and their replies when other sessions have also sent messages. Choose a match with ↑, ↓ and Enter. Matches inside agent chat or a folded update open where they are.
- Long replies open at the beginning. If a reply has three or more headings, use the sections menu beside the agent name to jump within it.
- Chat presents structured results as labeled properties or tables. **Copy table** copies the displayed cells for a spreadsheet. Multiline commands appear as code. **Copy** on the code block preserves line breaks, indentation and escapes. The reply's copy button preserves its original Markdown.
- Each session has its own draft in this window. It survives switching sessions, reloading the page and restoring the Mac window after a normal quit. In an empty composer, ↑ and ↓ recall your previous text prompts. A request for approval opens in Terminal for review.

While an agent is busy, choose when your message reaches it. The first choice is what Enter does in that agent's own terminal:

- **Now**: right away. This is Codex's Enter. In Claude and Antigravity it uses their own send-now key. ⌘Enter (Ctrl+Enter elsewhere) does it once.
- **Next step** (Claude): Claude queues it and reads it when the current step ends. What is waiting there shows above the box, with **Send now**.
- **When done**: hop holds it until the turn ends, and you can still edit or cancel it. Tab or ⌘⌥Enter does it once. This is Antigravity's Enter, unless its *Queued Messages* setting says otherwise.

On a computer, Enter sends and Shift+Enter adds a line. On a touch keyboard, Enter adds a line. Tap **Send** or **Queue** to submit.

Paste a picture into the box, drop files on it, or use the paperclip. The agent is given the file's path, and the picture shows in the chat. The microphone types what you say; it never sends by itself.

What you have typed but not sent comes along when you switch between Terminal and Chat. A long draft, or one with a pasted block in it, stays where it is.

### Drive a Subagent Over MCP

Use one dedicated terminal per subagent.

1. Create a terminal with `hop_create_terminal` and set `name` / `cwd`.
2. Start the agent CLI with `hop_write_terminal`.
3. Wait for readiness with `hop_wait_terminal(until_prompt=true)`.
4. Prefer `hopx_agent_turn(mode="auto")` or `hopx_send_and_wait(...)` for one turn at a time.
5. For long waits, use `hopx_agent_turn(async=true, ...)` or the lower-level `hop_wait_terminal(async=true, ...)` + `hop_wait_poll(...)` (`hop_wait_start` was removed; use `hop_wait_terminal(async=true)`).
6. Interrupt with `hop_send_key(key="ctrl_c")` and close with `hop_close_terminal`.

Safety tips:

- Keep one subagent per terminal.
- Do not queue a second instruction before reading the first response.
- For attached user sessions, confirm `agentPermitted` before sending input (grant it with `hop session permit <name>`).

### Share a Local Web App

Expose a local HTTP or WebSocket service through your Hop tunnel:

```bash
hop session add myapp --port 3000 --workspace dev
```

Result:

- local service stays on localhost
- Hop exposes it at `https://your-tunnel-url/s/myapp/`
- WebSocket apps work too

### Reattach Locally

Attach your local terminal client to an existing terminal session:

```bash
hop attach <session>
```

This is useful when you want a browser, an MCP client, and a local shell to converge on the same named session.
Local terminal sessions are persistent by default: they keep running in the Hay host if the local CLI detaches or the Hop daemon restarts. Press `Ctrl+Q` twice inside the local Hop view to kill a session for everyone; `Ctrl+G` detaches and leaves it running.

The attached-terminal UI adapts light/dark themes to your terminal and puts the session state at a glance:

<p align="center">
  <img src="docs/hero.svg" width="980" alt="The hop terminal UI, annotated: a session chip pinned flush-left, a live state dot (green connected, amber reconnecting, red dropped, purple locked), a scrollback position indicator, keycap-style hints, adaptive light/dark themes, and scrollback search with toast notices." />
</p>

### Use Hop on Mobile

**Native iOS app**: [hop-ios](https://github.com/jzthree/hop-ios) — a SwiftUI
client for iPhone with a real terminal (SwiftTerm), optimistic-echo typing,
bell notifications with lock-screen reply, Siri/Shortcuts/Spotlight/Handoff
integration, and a fixed-height terminal keyboard. It lives in its own
repository and consumes hop's public HTTP + WebSocket API — it needs no
changes to hop, and builds from source with Xcode (`make install` in that repo).

Hop’s mobile **web** UI follows the app's layout on a phone-width screen:

- the app's sessions screen — scope picker, a "N want you" summary, search, and one row per session with why it wants you and the last lines of its screen (tile view is one menu toggle away)
- the briefing as a front page, where a decision's reply chips type the answer into that session
- a top bar over the terminal (back to sessions, the session's name and live dot, ⋯ menu)
- a terminal-oriented accessory row with `Esc`, `Tab`, `Ctrl`, `Alt`, and arrows, plus a native keyboard button for dictation, spellcheck, and autocomplete
- draggable controls designed for one-handed use

### Restore Sessions (incl. Claude Code)

A restart kills the underlying processes, but hop can rebuild your sessions and — for Claude Code — resume each conversation where it left off.

```bash
hop claude-hook install   # one-time: lets hop track each session's Claude conversation
hop restore               # recreate saved sessions; claude ones resume their own conversation
hop restore --dry-run     # preview what would be restored
```

How it works: every hop terminal gets a `HOP_SESSION` env var; a Claude Code `SessionStart` hop hook records which conversation is running in each session. On `hop restore`, each session is reopened in its original directory and claude sessions relaunch with `claude --resume <id>` — so even multiple Claude sessions in the *same* directory each come back to their own conversation. Plain-shell sessions reopen a shell in their last directory and replay their last screen: on a graceful shutdown hop saves each session's recent output and, on restore, paints it back above a dim `──── session restored ────` separator before the fresh prompt — so you keep the context even though the old process is gone. `hop status` shows how many sessions can be restored.

`hop claude-hook install` adds a `SessionStart` entry to `~/.claude/settings.json` (backed up first); `hop claude-hook remove` reverts it. The hook is a no-op outside hop terminals.

### Fork a conversation, or hand it to the other tool

<p align="center">
  <img src="docs/hero-handoff.svg" width="980" alt="One conversation, either tool: a wall card for a Claude session with its action menu open on Continue in Codex; an arrow carries the extracted transcript to a new terminal where Codex reads the hand-off and picks the work up; the new session is filed in the same folder, beside its source." />
</p>

Every session card's `⋯` menu offers **Fork** (the same tool resumes the same
conversation in a new session — Claude and Codex alike) and **Continue in
Codex… / Continue in Claude…** (the transcript is extracted to a file and the
other tool reads all of it before it says a word). The new session lands
beside its source: same folder, same directory, labelled by what it runs.
It is a new session: its Views, its briefing and its pulse start empty, and
what its source made or said before the fork stays with the source.
The same operation is one call for agents:

```bash
curl -X POST http://127.0.0.1:$PORT/api/sessions/fork \
  -H "Authorization: Bearer $HOP_SECRET" -H 'Content-Type: application/json' \
  -d '{"name":"angler","target":"codex"}'     # omit target to fork with the same tool
```

### Several accounts, and keeping going past a limit

**Settings → Agent accounts** lists every login the agents have on the
machine with how much of its limits is used: the 5-hour and weekly windows,
any per-model limit, and when each resets. hop reads this from each agent's
own command line (Claude Code's usage request, Codex's app-server,
Antigravity's `/quota`); reading it sends no prompt and uses none of the
limit.

If a Codex login check fails, Hop keeps the last usage reading visible
and retries the check on the next poll after ten seconds. Only an explicit
sign-out from Codex marks the account signed out.

**Usage → Limits** and **Settings → Agent accounts** also show paid credits
before the plan runs out. Codex balances are separate from banked resets.
Claude can report whether credits are available and this month's spending
while withholding the prepaid balance. Its monthly spending cap is a
separate figure.

When Claude hides the balance, choose **Estimate balance** on that login in
Settings and enter the current balance from [Claude's Usage page](https://claude.ai/settings/usage).
Hop subtracts subsequent spending and labels the result **Est.** Update the
balance after a top-up or expiry. The estimate ends at the month boundary,
when the counter resets, or when Claude reports a balance. It has no effect
on account switching or billing.

Every account is a folder: Claude Code's and Codex's own setting
(`CLAUDE_CONFIG_DIR`, `CODEX_HOME`: `~/.claude_work`, `~/.codex_work`, …), and
hop's for Antigravity, whose login is otherwise one keychain entry for the
whole Mac. An Antigravity account (`~/.gemini_work`) is a folder agy runs
with (`--gemini_dir`) inside a macOS sandbox that keeps it from the keychain,
so it keeps that account's login in the folder; it shares conversations,
hooks and skills with `~/.gemini` through links, so a session can move
between accounts. `scripts/agy-account` runs agy as the account named in
`HOP_AGY_HOME` (a session on that account has it set). Background usage
checks never open a sign-in page.

Add accounts by name under each agent in **Settings → Agent accounts**.
Use **Sign in** or **Sign in again** on the account itself. The agent's
sign-in runs on the host. The page
shows its link (open it, or copy it into a private window when the browser
is signed in to someone else), takes the code a sign-in page hands back
(Claude, Antigravity), and says who the account turned out to be — and when
two folders hold the same login. A session's `⋯` menu moves it to another
account with its conversation intact; a new session can start on any account.

On macOS, start the Hop daemon from a regular terminal. A named
Antigravity account blocks the Keychain tool that Claude needs to read
and save logins. Hop checks for that restriction before starting a daemon.
An existing daemon remains available to Antigravity sessions.

With **Keep going past a limit** on, a session that stops at its account's
usage limit is moved to the account in the rotation whose week resets soonest
and still has room for its model (what is left there is lost first), and told
to continue; with no room anywhere, it continues when a limit resets. hop
acts only on a session sitting idle on the agent's own limit notice, one
session per half minute, at most twelve moves per session a day, and leaves a notice older than twelve hours for you. Untick **In
rotation** to keep an account out of it; tick **Use last** for the login you
work on yourself: it is used only when no other has room, a new session
starts on another, and an idle session on it moves off once one has room
(unless you put it there yourself). A moved session re-reads its
conversation on its first turn, which the new account pays for — so hop
moves a session only once it has actually stopped.

If Codex hits a limit, hop checks whether the account or workspace changed
while Codex was running. When the new login has room, hop waits for an
empty prompt, restarts that session in place and resumes the same
conversation. `HOP_CODEX_RESTART=0` disables this restart.

With **Keep going past a limit** on, hop answers **No** when a failed
Codex turn asks to notify the workspace owner or request a limit increase.
It keeps the current model and waits for an empty input box before moving
the conversation. If the terminal host is unavailable, hop keeps the
previous account on record and retries once on the next sweep before
applying the usual cooldown.

When Antigravity shows its quota menu, hop checks whether the last request
got a reply. If it did and the account has room again, hop closes the menu
with Escape so queued messages can get through. If the request was blocked,
hop looks for another eligible account even when the usage meter shows
capacity. It never selects an upgrade or buys credits. When the conversation
reopens, hop ignores quota warnings from before the account switch.
In a short Agent View that hides the prompt, hop closes a recognized quota
menu with Escape and checks the screen again before deciding what to do.

### Antigravity conversations hop keeps a copy of

agy keeps only about its 500 newest conversations and deletes the rest, open
ones included, and every `agy -p` counts as one: a batch of print-mode runs
can delete a long session's conversation within the hour, after which a
resume starts blank. Every five minutes hop copies the conversation of each
live agy session that changed (`~/.hop2/agy-archive/<id>/`: the database
through SQLite's backup, and its brain folder), and restore and `hop recover`
put a deleted one back before resuming it. Copies nobody names are dropped
after a month; `HOP_AGY_ARCHIVE=0` turns this off. An `agy -p` run inside a
session never takes over that session's record.

### Codex sessions that pile up helpers

Codex (seen with 0.166) starts fresh copies of its helper servers — the computer-use REPL, plugin runtimes, MCP servers — during a long session and leaves the old ones running; one session reached 77 processes and 6.5 GB. Every ten minutes hop looks for a Codex session with six or more copies of one helper (a healthy one runs one or two) and, once that session has been idle for 20 minutes, has not been looked at for 10, and has nothing typed in its input box, restarts it in place: the same conversation resumes with fresh helpers. One session per sweep, each at most every six hours, eight a day. When Codex stops leaking, nothing matches and nothing restarts. `HOP_CODEX_RESTART=0` turns it off; `~/.hop2/codex-restarts.json` lists what it did, and the daemon log has a `[codex-helpers]` line for each.

A Codex whose account folder is signed in to another account while it runs — the default folder is the Codex desktop app's too — keeps the sign-in it started with and can no longer renew it: every turn ends at once on "Your access token could not be refreshed because you have since logged out or signed in to another account", and the message that began it gets no answer. hop looks for that every 30 seconds. A session whose conversation ends that way, under a Codex older than that ending, is restarted in place while its input box is empty, so it reads the folder's sign-in as it is now, and is then told to continue; messages for it wait meanwhile. One session per sweep. A folder that is signed out, or whose sign-in is refused after the restart too, is left for you and listed with the waiting sessions in Settings → Agent accounts. The same switch turns it off, and the log lines are `[codex-signin]`.

### Check back later (`hop checkback`)

Agents promise to "check back in 30 minutes" and then don't — Codex
especially. A check-back makes hop do the remembering: a message that hop
types into a session (and submits) when a trigger fires, once the session
is idle, so it lands at the prompt like something you typed.

```bash
hop checkback --in 30m "Check the training job and report the loss curve"      # inside a session: this one
hop checkback --session surf --at 15:00 "Summarise today's AF results for me"
hop checkback --session surf --every 2h --until 18:00 "Status?"
hop checkback --when-idle --idle-for 15m "Idle 15 minutes: write the status note and stop"
hop checkback --when-file results/af.csv "The AF results are in: summarise them"   # --changed: on change, not existence
hop checkback --when-cmd "squeue -j 123 | grep -q COMPLETED" --every 5m "Job 123 finished — collect its outputs"
hop checkback --list            hop checkback --cancel <id>            hop checkback --cancel-all --session surf
```

Triggers: a moment (`--in 45m`, `--at 15:00` / `3pm` / ISO), a period
(`--every`, with `--until`), the session going idle (`--when-idle`, optionally
after a quiet spell), a file appearing or changing (`--when-file`), a shell
command succeeding (`--when-cmd`, polled). Delivery waits for the agent to
finish its turn unless `--force`. Check-backs are durable (`~/.hop2/checkbacks.json`)
and survive daemon restarts; the wall shows ⏰ on a session that has one
waiting. Agents get the same over MCP (`hop_checkback`, `hop_list_checkbacks`,
`hop_cancel_checkback`) and are told to use it on themselves.

When many check-backs ask the same remote host, `~/.hop2/host-holds.json` can
keep them off it while it is in trouble: `{"cluster": {"file":
"~/ops/cluster-stalled"}}` means that while that file exists, no `--when-cmd`
command that only asks `ssh cluster` starts. The check-backs stay pending
(`--list` says the host is on hold) and go on when the file is gone. Named
hosts are always asked one command at a time (`"atOnce": 2` for more). A
command that also has a deadline, another host or an alternative (`||`, `;`),
or is a script, runs as always.

### Send it when the agent is done (the queue)

A message for an agent that is busy is held by hop, not typed into its input
box to wait there: hop types it when the turn ends, into an empty box, and
checks it went. While it waits, a card at the terminal's top right shows it:
who it is from, Send now, Edit, Cancel. A briefing reply, another agent's
`hopa send`, and your own **⌘⌥⏎** (Ctrl+Alt+⏎ off a Mac: Codex's Tab, for
Claude too) all go this way. hop never types into a box that has your
half-typed text in it, and if a message will not submit, hop takes it back
out of the box rather than leave it there unsent. Should its own messages be
left there all the same (an agent restarting as hop typed), hop knows them
for its own on its next visit and sends what is there.

Hop sends each message or check-back to Antigravity and Codex as one
bracketed paste (a slash command for Codex is typed, so Codex reads it as a
command). This keeps characters such as `“` from triggering keyboard
shortcuts in Antigravity, and lets Codex take an Enter right after. Before
pressing Enter, hop checks the text. For a folded paste, it checks the
character or line count instead. It uses the ending alone only when
Antigravity marks the beginning as scrolled out of view.
Before retrying, hop checks the conversation log for the exact message
since it started typing. If Antigravity already accepted it, hop records
delivery without typing it again or pressing Enter a second time.
Hop recognizes tall Antigravity messages even when the lower border is
blank. It leaves the running task indicators below the input alone.
In Codex, hop waits for the end of a long message to appear before sending.
After a paste, Hop checks the target terminal immediately and again about
every 16 ms for the first 100 ms. It presses Enter as soon as the check
passes. A slow redraw gets more time. Codex slash commands still need a
separate pause so Codex can distinguish Enter from a line break.

One case has no turn end to wait for: a Codex session pursuing a goal
(`/goal`) starts its next turn the moment the last one ends. A message that
has waited two minutes on such a run goes into Codex's own queue (typed, then
Tab); Codex hands it to the agent at its next step and the goal carries on.
A check-back that asked for an idle session (`--when-idle`) still waits for
one.

Some questions an agent's own program puts on screen have one standard
answer, and hop gives it: at once when a message is waiting behind the
question, otherwise after a minute, should you want to answer it yourself.
They are Claude Code's usage-limit question ("Stop and wait"), Codex's which
folder to resume in, whether to resume a goal it stopped at a usage limit,
and its offers to update or switch models (declined). When Codex says "This
conversation is open in another app" (its desktop app shares the default
account folder), hop forks the conversation there (`f`) so the session
carries on; a goal stays with the conversation it was forked from. Codex's
"Giving this request a little extra thought" list, which can stay up in
place of the input box after the turn has ended, is dismissed ("Dismiss and
keep waiting") when a message is waiting behind it; hop never picks its
faster model. hop never answers a permission prompt, never picks anything
that spends money, and never sends feedback.

A Codex goal you have stopped stays stopped with `hop goal hold <session>`:
hop then sends that session the plain "continue" after a usage limit, never
`/goal resume`, and answers "Leave paused" when Codex asks. Messages and
check-backs still reach it, so it works in ordinary turns. `hop goal release
<session>` lifts the hold and `hop goal` lists them.

Antigravity's first run in an account folder is stepped through the same
way: its colour-scheme welcome is confirmed as offered, and on Google's
"Terms of Service & Data Use" the "help improve Antigravity CLI" box is
cleared before Done, so no interaction data is shared. The log says so
(`[agy] … answered Antigravity's terms of service`). hop only ever clears
that box; terms that come back three times in an hour are left to you.
Antigravity keeps its trusted folders per account, so a session moved to
another account is asked "Do you trust the contents of this project?" again:
hop says yes for the session's own folder, as it does for Claude Code's
trust question, and leaves any other folder to you.

### Sessions message each other (`hop send`, `hop who`)

The queue makes hop a messenger between agents. `hop who` is the contact
list: every agent, and whether it is idle, busy, or waiting on you. `hop
send` messages one, from inside another session:

```bash
hop who                     # ● idle  surf   Codex · ~/Code/surf …
hop send surf "The AF results are in results/af.csv: rerun your eval on them"
```

The agent there sees who wrote and how to answer, on a line before the text:
`[hop message from session "angler" (a Claude agent, not your user). To
answer, if an answer is needed: hop send angler "<your reply>"]`. Its answer
comes back the same way, as a new message in the sender's input. It is told
the message is from a colleague, not from you, to weigh it accordingly. An
agent may message only sessions you let agents into (Enable agent access, or
`hop config agent-access permit`), but may always answer a session that
wrote to it. Two sessions that trade a dozen messages in ten minutes are
stopped and told to come to you. Agents get the same over MCP
(`hop_send_message`; `hop_list_sessions` carries each session's `presence`)
and `hopa message`.

A busy agent can read what other agents have waiting for it with `hop
inbox`, and take several at once with `hop inbox --ack <id> …`. Those count
as delivered and are not typed. Your own messages always go into the
conversation.

**Reply** on any message in Chat (or select some words in it) answers that
message. A line above the box shows which one, and its agent gets your words
under a short quote: whose message, when, and how it starts. `hop message
<id>`, named in the quote, gives the agent the rest. A message from another
session's agent can also be answered there.

**Messages** in the sidebar or phone menu shows one conversation per pair
of sessions. **All** combines **This machine** and **Between machines**.
The latter includes partner conversations and messages to or from your
linked computers. Select a session name above a conversation to open it.
Each message shows its delivery status. A remote hop can acknowledge a
queue entry before its agent reads it. When an agent waits for another
session's turn, its answer appears alongside the message. The history in
`~/.hop2/messages.json` keeps up to 30 days and 2,000 messages per category.
Messages shows the latest 600 from each category.

Sessions shared with you appear alongside yours in the sidebar, tile grid,
search and phone list, tagged with their hop. **Shared** filters to incoming
shares. A partner's name shows those sessions together with the ones you
share with them. You can put a shared session in your folders. A
**Messages only** tile opens its conversation. If the owner also shares
the screen, the tile previews it and you can open Terminal or Chat. The
screen is read-only. Type in the message box below it to send a labeled
partner message. **You** sends directly from your hop. Choose one of your
shared sessions to route replies there. The first message from a
partner waits for approval. One yes covers all their later messages to the
sessions you share. Approve in a browser where you signed in yourself; the
Mac app opens one for you.

### Answers to your questions

Agents left to drive themselves keep working after they answer you, and the
answer scrolls away. hop keeps each question you type into a session with
the agent's reply at the end of that turn, in **Answers** (in the sidebar,
or the phone menu), unread until you've read it. A session with an answer
you haven't read shows **Answered** in its header. Only your own prompts
count: not what hop typed for a check-back or another session, what an
agent typed through hop, a `/loop` or scheduled run, a subagent's or
another agent's message, or the agent app's own notices. Claude's
transcript says where each prompt came from, and hop goes by that; a
question you ask mid-turn stays with that turn's reply even when a notice
lands after it. It works for Claude, Codex and Antigravity, from their hooks
(`hop agent-skill install` also tells agents to put the answer in the
message that ends the turn). Replies are drawn as the agent wrote them:
tables (a wide one scrolls sideways inside its frame), code blocks with a
Copy button, numbered and nested lists, task boxes, quotes and links — the
same markdown rules as the digest, the pulse and markdown views. The
answers are kept for two weeks, in `~/.hop2/answers.json`.

### Render LaTeX math (`hop math`)

Glance at a formula without leaving the terminal:

```bash
hop math 'e^{i\pi} + 1 = 0'
hop math '\frac{-b \pm \sqrt{b^2 - 4ac}}{2a}'
echo '\sum_{n=1}^{\infty} \frac{1}{n^2} = \frac{\pi^2}{6}' | hop math
```

Agents working inside hop terminals can render formulas for the humans watching by invoking the command themselves — install the bundled skills with `hop agent-skill install` so Claude and Codex sessions know to do this (plus ring the bell when blocked, and keep output phone-friendly).

`hop math` renders a **2D Unicode layout** — fractions, roots, sums/limits, sub/superscripts, Greek + operators, and accents — with no dependencies, for any terminal.

**In the web client, LaTeX renders itself.** Anything an agent prints as `$…$`, `$$…$$`, `\(…\)`, `\[…\]`, or bare `\frac{…}`-style LaTeX is detected in the terminal output — on the wall's tiles, in split panes, and full screen — and underlined on hover, with the formula rendered by KaTeX in a tooltip. Click to pin the tooltip and copy from it; Esc releases it. Prices (`$5`) and Windows paths are left alone. Nothing about the session changes: the source text stays in the terminal, so it round-trips to any client, and the rendering lives in the browser around it.

### Show something a terminal cannot draw (`hop view`, `hop port`)

A terminal can only print text, which makes it the wrong surface for the
thing you most often want back from a long-running job: a plot, a report, a
rendered write-up. `hop view` publishes a file behind hop's auth and prints a
link — the web client and the phone app both open it in place, with the
session's cookie, so nothing has to be public.

```bash
hop view --title "ROC curve: new model vs baseline" results/roc_curve.png
hop view --title "Q3 analysis" report.html analysis.pdf
generate_summary | hop view --name findings.md --title "What the profiler found" -
hop view --list          # what this session published
hop view --rm x.png      # unpublish
hop view --unread --since 24h  # what you have not read yet, from every session
hop view --share report.html   # publish, and make a public link
hop view --unshare report.html # stop: the link no longer opens
```

On the web, every delivery also shows as a small inline card right where
`hop view` printed it — title, file, size, a thumbnail for an image, and
an Open button that lands the Views reader on that item. Plain terminals
and the phone see the same delivery as a text box.

Click a link to a view on your Hop to open it in the Views reader, even
when the link uses the public HTTPS address and you're connected locally.
On a phone, tap the terminal link and choose **Open link**. For a separate
tab or window, use ⌘/Ctrl-click or **View actions (•••)**.

In **Views**, select a result to read it in place. On wide screens the
list stays beside the document. Select **Grid** to browse larger previews.
Use the arrows to step through the filtered results or click the counter
to see nearby thumbnails. Click the sender's name to go to their session.

**Reply** opens the conversation over the document. A **New answer** stays
unread until you open it. Esc closes the conversation first and keeps your
draft for that view.

HTML, PDF, images, video and markdown all render (markdown is converted at
serve time — headings, GitHub tables with their alignment, fenced code,
numbered and nested lists, task boxes, quotes). A PDF opens in hop's own
reader: − / + and the % (fit) at its foot, a trackpad pinch or ⌘/Ctrl +
scroll zooming about the pointer, a two-finger pinch on a phone, `+` `-`
`0` keys, a drag on the blank paper to pan, and its text still selects.
`--title` is what a human sees
in the session's Views list, so it is worth writing properly. Published files
are grouped **by session**: a result belongs to the conversation that
produced it.

**Sharing a view.** Choose **View actions (•••) → Share** in the reader (or run `hop view
--share`) for a public link like `https://<your hop>/shared/<token>`. Anyone
who has it can open that one view without signing in, while hop is running.
The link names nothing (no session, no file), shows the newest copy when the
file is published again, and stops working when you press **Stop sharing**
or delete the view. Shared pages run sandboxed, in an origin of their own,
so a page can never act as your signed-in hop. Making a link is the
person's call: an agent can publish a view but not share it (`hop view
--share` refuses under an agent, and the API answers an agent with 403).

A published page's own code cannot act as you. A page with scripts runs in an
origin of its own, without your sign-in: it can keep the controls it marks
(`data-hop-save`), open another view, and ask to message the session that made
it (`data-hop-send`), which goes only once you confirm the words. On a page
with no scripts, only hop's own runs, and one press of such a button sends.

**Files from this session.** Agents forget `hop view`. Below what a session
published, its Views also shelve the files its agent *wrote* (Claude's
Write/Edit, Codex's patches, Antigravity's file tools) or *named* in its
replies — figures, PDFs, pages, Markdown, tables, notebooks, videos — read
from the agent's own conversation record, not the screen. They are read in
place (nothing is copied), quietly (no badge, no "new"), and **Pin** makes one
a real view. Hidden folders, dependencies and system paths are never shown,
pages run sandboxed, and only files the record names are served. A file path
printed in the terminal is a link too: click it to open the file in the
reader.

For something live rather than a file, `hop port 5173` proxies a local web
server through the same auth (WebSocket-safe, so dev-server hot reload
works), attached to the current session — `--standalone` makes it a room of
its own instead.

A server you use every day — a wiki, a dashboard, a notebook — can have a
place of its own in the sidebar: `hop pin 5173 Wiki` (by its port or its
name; the label is yours). It opens inside hop, beside Answers and Messages,
and stays loaded while you are elsewhere, so you come back to where you
were. `hop unpin`, or Unpin in its header, takes it off; it stays in its
session's Views. In the iPhone app it is a chip above the sessions and a row
in the session drawer, and a tap opens it full screen; a long press on the
chip unpins it everywhere. The app remains its own program in its own
folder: hop keeps only the port, the label and that it is pinned.

Agents do this for you when the bundled skill is installed (`hop agent-skill
install`): the convention is to hand over a titled view rather than describe
a result in prose.

## Operations

<p align="center">
  <img src="docs/hero-operations.svg" width="980" alt="hop operations, three panels: hop restore after a reboot bringing every session back verified with its conversation, fork and folder; a sign-in card with a passkey button, password plus 2FA, and a list of signed-in devices with revoke; and a signup page where a lab member requests their own subdomain with a university email and gets their own daemon once approved." />
</p>

### Logging and History

Hop always writes per-session audit logs.

Default behavior:

- agent-created sessions get isolated shell history files
- user-created sessions keep normal shell history unless you opt into isolation
- TUI apps switch to diff-suppressed keyframe capture automatically

Paths:

- scratch sessions: `~/.hop2/runtime/history/<internal-session>.history`
- scratch audit logs: `~/.hop2/runtime/logs/<internal-session>/audit.ndjson`
- workspace-backed sessions: `~/.hop2/workspaces/<workspace>/history/<internal-session>.history`
- workspace-backed audit logs: `~/.hop2/workspaces/<workspace>/logs/<internal-session>/audit.ndjson`

Retention: a session's live `audit.ndjson` rotates at 64 MB (`HOP_SESSION_AUDIT_MAX_MB`, keep `HOP_SESSION_AUDIT_KEEP`=5 rotations), and a *dead* session's whole log directory is deleted 90 days after its last write (`HOP_SESSION_AUDIT_RETENTION_DAYS`; `0` disables). Live sessions are never swept.

Key tunables:

- `HOP_SESSION_HISTORY_SIZE`
- `HOP_AGENT_HISTORY_ISOLATION`
- `HOP_USER_HISTORY_ISOLATION`
- `HOP_AGENT_POST_START_HISTORY_INIT`
- `HOP_POST_START_HISTORY_INIT`
- `HOP_SESSION_AUDIT_INLINE_MAX_BYTES`
- `HOP_SESSION_AUDIT_MAX_MB`, `HOP_SESSION_AUDIT_KEEP`, `HOP_SESSION_AUDIT_RETENTION_DAYS`
- `HOP_SESSION_TTL_DAYS` (login session lifetime, default 30)
- `HOP_SESSION_TUI_KEYFRAME_INTERVAL_MS`
- `HOP_SESSION_TUI_KEYFRAME_TAIL_CHARS`
- `HOP_SESSION_TUI_KEYFRAME_MAX_LINES`

### Users, Domains, and Sharing

Admin flow:

1. Set a password with `hop password set`.
2. Configure a hostname with `hop domain hop.yourdomain.com`.
3. Add a user with `hop user add alice`.
4. Export credentials with `hop user export alice`.

User flow:

```bash
npm install -g hop2
hop client ./credentials.json
```

First run prompts for password setup and TOTP enrollment, then the user logs in at their assigned URL such as `https://alice.hop.yourdomain.com`.

### Self-service signup (optional)

Instead of adding every user by hand, the landing host can serve a public
signup page. Visitors ask for a subdomain, confirm an email address on a
domain you nominate, and wait for you to approve — approval runs the same
`hop user add` + `hop user export` provisioning as the manual flow, then
emails them a one-time link to collect their credentials.

```bash
hop mail setup                      # SMTP (a Gmail App Password works)
hop registration admin jianzhou     # reserve your own subdomain
hop registration domain uchicago.edu
hop registration enable
```

Then review requests as they arrive:

```bash
hop user pending
hop user approve alice
hop user reject bob "please use your own name"
```

Notes:

- Off by default. Enabling it makes the bare hostname public; your own
  browser keeps working while its session cookie is valid, and
  `https://<landing-host>/signin` always reaches the login page.
- Nothing runs on your machine for them. A registrant gets a Cloudflare
  tunnel and a DNS record; hop itself runs on *their* computer, with their
  own password and TOTP.
- The tunnel lives in **your** Cloudflare account and the subdomain is under
  **your** domain, so an approved user can serve anything they like at
  `their-name.your-domain`. Approve people you would vouch for, and use
  `hop user remove <name>` to revoke (delete the DNS record by hand).
- Registrations live in `~/.hop2/.registrations.json` (0600). Verification
  and claim links are stored only as hashes.

### Security

- Login is password + TOTP, or a passkey (Touch ID / Face ID / security key). **A password is required before the public tunnel opens**; `hop config totp-only on` opts out.
- Every login gets its **own per-device session** (random token, stored hashed), valid for 30 days (`HOP_SESSION_TTL_DAYS`). `hop auth` lists logged-in devices, `hop auth revoke <id>` logs one out, `hop auth revoke --all` logs everyone out, `hop auth token` mints a revocable token for an app or script.
- Login cookies are `httpOnly`, `sameSite=lax`, host-scoped, and `secure` over HTTPS (always, through the tunnel); they survive `hop stop/start`.
- The daemon's own secret is only for local processes (CLI, MCP, hay) as a Bearer header; it is never a cookie.
- The local server binds only to `127.0.0.1`; Cloudflare Tunnel provides end-to-end TLS. The terminal host behind it also wants a private key on every request, so other users of a shared machine get nothing from either port.
- Audit logs rotate at 64 MB and dead sessions' logs are removed after 90 days (see Logging).
- `hop config agent-ceiling <mode>` caps the permission mode spawned agents may run with.

Secrets are stored in `~/.hop2/`. Full threat model, what an authenticated user can do, and how to report a hole: [SECURITY.md](SECURITY.md).

### Runtime and Recovery

Hop uses the external Hay host runtime for PTY hosting and session recovery.

- active PTYs live in a separate local hay-host process
- the host survives daemon restarts
- host state is tracked in `~/.hop2/.hay-host-state`
- startup reconciles already-running Hay sessions before applying workspace state
- `HOP_TERMINAL_BACKEND` is accepted only for compatibility and ignored

## Reference

### Related Docs

- [README-MCP.md](./README-MCP.md) for MCP tools, helper wrappers, and agent-driving patterns
- [INTEGRATION.md](./INTEGRATION.md) for the current Hop/Hay architecture
- [hay/README.md](./hay/README.md) for the vendored Hay workspace

### Commands

| Command | Description |
|---------|-------------|
| `hop` | Start hop daemon/tunnel if needed, then launch a local terminal. Unnamed launches do not reuse a session that already has a local CLI attached. |
| `hop start` | Start the hop daemon and print QR codes |
| `hop restart [--mac]` | Restart the daemon on the installed code and verify that it answers. Sessions stay running. Add `--mac` to reopen the Mac app and verify it launched. |
| `hop attach [session]` | Attach to an existing terminal session |
| `hop checkback …` | Type a message into a session later: `--in`, `--at`, `--every`, `--when-idle`, `--when-file`, `--when-cmd`; `--list`, `--cancel` |
| `hop attach all` | Attach sequentially to all terminal sessions |
| `hop local [session]` | Start a daemonless local terminal (`[session]` attaches if it exists) |
| `hop stop` | Stop the hop daemon (terminal sessions keep running) |
| `hop stop --all` | Stop the daemon, the hay-host, and all terminal sessions |
| `hop status` | Show daemon, tunnel, and session status |
| `hop doctor` | Run environment/health checks |
| `hop logs [-f]` | Show daemon logs (`-f` to follow) |
| `hop health [--restart]` | Check tunnel health (`--restart` forces a tunnel restart) |
| `hop url` | Print current tunnel URL |
| `hop qr` | Show QR code for current tunnel URL |
| `hop qr auth` | Show QR code for authenticator app setup |
| `hop config theme [name]` | Show or set the session naming theme |
| `hop domain <hostname>` | Set custom domain (named tunnel) |
| `hop domain-clear` | Remove custom domain, use random URLs |
| `hop password set` | Set/change password |
| `hop password clear` | Remove password protection |
| `hop user list` | List users |
| `hop user add <name>` | Add user + subdomain |
| `hop user remove <name>` | Remove user |
| `hop user export <name>` | Export user credentials |
| `hop session list` | List live terminal sessions |
| `hop session list --all` | Include saved definitions from all workspaces alongside live sessions (`-a` is shorthand) |
| `hop session add <name> [--cwd P] --workspace W` | Save a terminal session definition to a named workspace |
| `hop session add <name> --port N --workspace W` | Save a port session definition to a named workspace |
| `hop session permit <name>` | Allow agent access to a session |
| `hop session block <name>` | Block agent access to a session |
| `hop workspace list` | List workspaces |
| `hop workspace create <name>` | Create an empty workspace |
| `hop workspace show <name>` | Show saved definitions in a workspace |
| `hop workspace save <name>` | Save selected live terminal sessions into a workspace |
| `hop workspace load <name>` | Start sessions defined in a workspace |
| `hop workspace delete <name> [--yes]` | Delete a workspace (asks before deleting a non-empty one) |
| `hop session rename <old> <new>` | Rename a session |
| `hop session remove <name>` | Remove a session |
| `hop client <credentials>` | Run hop with exported credentials |
| `hop wipe [--all] [--yes]` | Remove workspace-defined sessions (`--all` also kills live sessions after a confirmation; `--yes` skips it) |
| `hop wipe --agent` | Close all agent-created terminal API sessions |

Local CLI mouse capture is off by default so terminal-native selection and context menus keep working. Use Option+M / Alt+M inside the local Hop view to toggle Hop mouse selection when needed. Use Option+B / Alt+B to toggle the status bar. CLI defaults live under `hay-cli` in `~/.hop.json`.

### Development

The Hay source is vendored in `./hay`. Hop serves `hay/apps/web/dist` when present.

```bash
npm run build
npm test
```

This rebuilds Hay and syncs `hay/apps/web/dist` into `hay-web/`. `npm test` runs a basic syntax sanity check on the main `hop` entrypoint. If `./hay` exists and the dist folder is missing, `hop` auto-builds Hay on startup.

## Troubleshooting

- Authenticator QR again: run `hop qr auth`
- Reset TOTP entirely: delete `.auth_secret` and restart Hop
- Reset a client install: delete `~/.hop2/clients/<tunnel-id>/` and run `hop client` again
- Tunnel not starting: install `cloudflared` with `brew install cloudflared`
- Tunnel returning `502` after a network change: run `hop health --restart`
- Stuck tunnel processes:

```bash
pkill cloudflared
```

## Related projects

Built around the same conviction — that humans and agents work best in shared
spaces:

| Project | What it is |
|---|---|
| [nebula-writer](https://github.com/jzthree/nebula-writer) | Local-first, DOCX-compatible writing with AI-assisted revision, in the browser and inside Microsoft Word and Google Docs |
| [mybot](https://github.com/jzhoulab/mybot) | The connectivity layer for coding agents: every Claude Code and Codex conversation in one searchable local memory, shared across your team |
| [nebula-notebook](https://github.com/jzhoulab/nebula-notebook) | An agent-native notebook — you and your AI work in the same cells |

## License

MIT
