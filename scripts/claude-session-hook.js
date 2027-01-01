#!/usr/bin/env node
// Claude Code hook for hop. Two jobs, chosen by the hook event on stdin:
//
//   SessionStart -> record which Claude conversation belongs to this hop session,
//       at <HOP_HOME>/claude-sessions/<HOP_SESSION>.json
//       ({ sessionId, cwd, source, updatedAt }), so `hop restore` can relaunch it
//       with `claude --resume <id>` from the same cwd.
//
//   Stop -> bump a per-turn completion counter at
//       <HOP_HOME>/claude-sessions/<HOP_SESSION>.turn
//   UserPromptSubmit -> note that a turn just BEGAN, at
//       <HOP_HOME>/claude-sessions/<HOP_SESSION>.prompt
//       (with .turn this is how the wall colours a session "working")
//       ({ sessionId, count, at }). `count` increments once each time Claude
//       finishes a turn, giving a deterministic "agent is done with this turn"
//       signal a driver (the hop MCP) can wait on instead of scraping the screen.
//
// Claude runs this with a JSON payload on stdin that includes `hook_event_name`.
// It is a no-op outside hop (HOP_SESSION unset) and must NEVER disrupt Claude:
// it ignores all errors and always exits 0.

const fs = require("node:fs");
const os = require("node:os");

// Crash-safe write: temp + fsync + atomic rename. Records are the restore
// inventory — an un-fsynced page cache at power loss must not be able to
// take a conversation's identity with it (the 07-29 thermal-sleep crash
// erased three days of plainly-written files while fsynced ones survived).
function writeDurable(file, data) {
  try {
    const tmp = `${file}.tmp-${process.pid}`;
    const fd = fs.openSync(tmp, "w", 0o600);
    try {
      fs.writeSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch {
    try { fs.writeFileSync(file, data, { mode: 0o600 }); } catch { /* never disrupt claude */ }
  }
}

const path = require("node:path");
const { execFileSync } = require("node:child_process");

// The full command line claude was ACTUALLY started with (alias expansion has
// already happened in argv), so `hop restore` can relaunch with the same
// flags (--dangerously-skip-permissions etc.) instead of a bare `claude`.
// The hook may run under a shell claude spawned, so walk up a few parents.
function claudeLaunchCmd() {
  try {
    let pid = process.ppid;
    for (let hop = 0; hop < 4 && pid > 1; hop++) {
      const out = execFileSync("ps", ["-o", "ppid=,command=", "-p", String(pid)], {
        encoding: "utf8", timeout: 5000 // a loaded Mac took over 1.5 s: a script's `claude -p` then passed for the person's
      }).trim();
      const m = out.match(/^\s*(\d+)\s+(.*)$/s);
      if (!m) return null;
      const cmd = m[2].trim();
      const word = (cmd.split(/\s+/)[0] || "").replace(/^-/, "");
      const base = word.split("/").pop() || "";
      if (/^claude[\w.-]*$/.test(base)) return cmd;
      if (base === "node" && /claude/i.test(cmd)) return cmd;
      if (!/^(sh|bash|zsh|dash|fish|ksh|env)$/.test(base)) return null; // unknown ancestor — stop
      pid = Number(m[1]);
    }
  } catch { /* never break claude */ }
  return null;
}

// A headless claude (`-p`/`--print`, stream-json piping, --no-session-
// persistence) is tooling, never the terminal's conversation: a classifier
// the room's own claude shells out to, a batch job, a test. It has nothing
// to resume - with --no-session-persistence there is no transcript at all -
// and its Stops are not the user's turns. The nested-claude guards cannot
// see it when it runs in the room's OWN directory (the parked-rival rule
// keys on a different cwd): on 2026-08-19 a furniture-classifier `claude
// -p ... --no-session-persistence` spawned inside the `room` session took
// over its record, and two days later `hop restore` found "no transcript
// on this host" and reopened a plain shell over a live conversation.
function isHeadlessLaunch(cmd) {
  if (typeof cmd !== "string" || !cmd) return false;
  const tokens = cmd.split(/\s+/);
  for (const t of tokens) {
    if (t === "-p" || t === "--print") return true;
    if (t === "--no-session-persistence") return true;
    if (/^--(input|output)-format(=|$)/.test(t)) return true;
  }
  return false;
}

function sessionsDir() {
  const home = process.env.HOP_HOME || path.join(os.homedir(), ".hop2");
  const dir = path.join(home, "claude-sessions");
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
  return dir;
}

// The transcript store is not a workspace. A cwd inside any claude config's
// projects directory (~/.claude*/projects/<encoded>) means SOMETHING resumed
// this conversation from where its transcript lives — salvage tooling, a
// script poking at history — and recording it poisons the whole downstream
// chain: `hop restore` relaunches there, fork inherits it (the
// Accessibility-fork incident: forked session opened in
// ~/.claude/projects/-Users-jianzhou), and each propagates it further.
function isTranscriptStorePath(cwd) {
  return /[\\/]\.claude[^\\/]*[\\/]projects([\\/]|$)/.test(String(cwd || ""));
}

function recordSession(dir, hopSession, payload, launchCmd) {
  const sessionId = typeof payload.session_id === "string" ? payload.session_id : "";
  if (!sessionId) return;
  let cwd = typeof payload.cwd === "string" ? payload.cwd : process.cwd();
  // The payload's cwd is claude's CURRENT directory, which follows the
  // conversation's own shell: a claude launched in ~ whose Bash tool cd'd
  // into ~/Code/x reports ~/Code/x from then on. That is fine for a launch
  // (`startup`: a fresh process stands where it was started) and poison for
  // a compaction, which is the same process, mid-flight, wherever its shell
  // has wandered. Recording the drifted directory on compact made `hop
  // restore` compare it against the room's real directory, conclude the
  // record belonged to some OTHER claude, and drop the room to a plain
  // shell — a 975-turn conversation discarded as an intruder (angler,
  // 2026-08-21). A conversation's home never moves: keep the incumbent's.
  const incumbent = () => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, `${hopSession}.json`), "utf8")); }
    catch { return null; }
  };
  if (payload.source === "compact") {
    const prev = incumbent();
    if (prev && prev.cwd && !isTranscriptStorePath(prev.cwd)) cwd = prev.cwd;
  }
  if (isTranscriptStorePath(cwd)) {
    // Keep the incumbent record's cwd if there is one — the conversation
    // itself is still real (same or new id), only the location is junk.
    const prev = incumbent();
    if (prev && prev.cwd && !isTranscriptStorePath(prev.cwd)) cwd = prev.cwd;
  }
  const record = JSON.stringify({
    sessionId,
    cwd,
    source: payload.source || null,
    // Which Claude config this conversation lives in (e.g. a `claude-fable`
    // wrapper with CLAUDE_CONFIG_DIR=~/.claude_fable). `hop restore` must
    // replay it, or `claude --resume <id>` looks in the wrong config and fails.
    configDir: process.env.CLAUDE_CONFIG_DIR || null,
    // Resolved argv of the running claude (flags survive even when they came
    // from a shell alias, which a rebuilt/prefixed command would not expand).
    launchCmd,
    updatedAt: new Date().toISOString()
  });
  // One file per hop session avoids concurrent-write races between sessions.
  const file = path.join(dir, `${hopSession}.json`);
  // Second nested-claude guard, for the case the env check above cannot see:
  // hop SCRUBS CLAUDE_CODE_* when it spawns a session shell, so a claude
  // started by a tool/MCP inside this session may carry no parent id at all.
  // Such a claude almost always runs in a DIFFERENT directory than the
  // session's own conversation (an agent workspace, a scratch tree). Never
  // let it silently take over an existing record: keep the incumbent and
  // park this one alongside for diagnosis. A genuine re-launch in the same
  // directory (the normal case — user quits claude and starts it again)
  // still updates the record.
  try {
    const prevRaw = fs.readFileSync(file, "utf8");
    const prev = JSON.parse(prevRaw);
    if (prev && prev.sessionId && prev.sessionId !== sessionId && prev.cwd && prev.cwd !== cwd) {
      try {
        writeDurable(path.join(dir, `${hopSession}.other.json`), record);
      } catch { /* ignore */ }
      return;
    }
  } catch { /* no incumbent (or unreadable) — record normally */ }
  try {
    writeDurable(file, record);
  } catch { /* ignore */ }
}

// The agent's final words for this turn: the Stop payload's
// last_assistant_message when Claude Code provides it, else the last
// assistant text block in the transcript tail. Bounded and best-effort —
// a hook must never slow claude down or fail it.
function lastAssistantMessage(payload, { full = false } = {}) {
  // The notification line: one line, short. The answer (Answers in the
  // web): the words as written, up to 64 KB.
  const clip = full ? (t) => String(t).trim().slice(0, 64 * 1024) : (t) => String(t).replace(/\s+/g, " ").trim().slice(0, 600);
  if (typeof payload.last_assistant_message === "string" && payload.last_assistant_message.trim()) {
    return clip(payload.last_assistant_message);
  }
  const tp = typeof payload.transcript_path === "string" ? payload.transcript_path : "";
  if (!tp) return "";
  try {
    const fd = fs.openSync(tp, "r");
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 256 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    const lines = buf.toString("utf8").split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      let rec;
      try { rec = JSON.parse(lines[i]); } catch { continue; }
      if (!rec || rec.type !== "assistant" || !rec.message) continue;
      const content = rec.message.content;
      const text = Array.isArray(content)
        ? content.filter((c) => c && c.type === "text" && typeof c.text === "string").map((c) => c.text).join(" ")
        : (typeof content === "string" ? content : "");
      if (text.trim()) return clip(text);
    }
  } catch { /* no transcript */ }
  return "";
}

// Where this turn's prompts came from, as Claude's transcript says: a
// person ("human" — hop's own deliveries are typed, so they count here too;
// hop tells those apart), a scheduled run ("scheduled": /loop, a cron), a
// peer agent ("peer"), a task notice ("task-notification"), a coordinator,
// an auto-continuation after a usage limit… The turn is
// the prompts since the last turn ended (or the person's last interrupt).
// null when the transcript says nothing (an older Claude, no transcript).
function turnOrigins(payload, sinceMs) {
  const tp = typeof payload.transcript_path === "string" ? payload.transcript_path : "";
  if (!tp) return null;
  try {
    const fd = fs.openSync(tp, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const kinds = new Set();
      // Back from the end in pieces until the turn's start is in sight: a
      // long turn (a loop's run, hours of tool output) starts tens of MB
      // back, and a scheduled run read as "unknown" was taken for the
      // person's question.
      const CHUNK = 4 * 1024 * 1024, MAX = 64 * 1024 * 1024;
      let end = size, carry = "", bounded = false;
      scan: while (end > 0 && size - end < MAX) {
        const start = Math.max(0, end - CHUNK);
        const buf = Buffer.alloc(end - start);
        fs.readSync(fd, buf, 0, buf.length, start);
        const lines = (buf.toString("utf8") + carry).split("\n");
        // The first piece may be the end of a line that starts further back.
        carry = start > 0 ? lines.shift() : "";
        end = start;
        if (start === 0) bounded = true;
        for (let i = lines.length - 1; i >= 0; i--) {
          if (!lines[i].includes('"type":"user"')) continue;
          let rec;
          try { rec = JSON.parse(lines[i]); } catch { continue; }
          if (!rec || rec.type !== "user" || !rec.message) continue;
          const t = Date.parse(rec.timestamp);
          if (Number.isFinite(sinceMs) && Number.isFinite(t) && t < sinceMs) { bounded = true; break scan; }
          const content = rec.message.content;
          if (Array.isArray(content) && content.some((c) => c && c.type === "tool_result")) continue;
          const text = typeof content === "string" ? content
            : (Array.isArray(content) ? content.filter((c) => c && c.type === "text").map((c) => c.text).join("") : "");
          // An interrupt ends what came before: a question the person stopped
          // is not this turn's.
          if (/^\[Request interrupted by user/.test(text)) { bounded = true; break scan; }
          if (!rec.promptId || rec.turnCompanion) continue;
          if (rec.scheduledTaskId || rec.wakeupSource) kinds.add("scheduled");
          else if (rec.origin && typeof rec.origin.kind === "string") kinds.add(rec.origin.kind);
          else if (typeof rec.turnOrigin === "string") kinds.add(rec.turnOrigin);
          else kinds.add("unknown");
        }
      }
      // A turn longer than what was read: its first prompt is out of sight.
      if (!bounded && kinds.size) kinds.add("unknown");
      return kinds.size ? [...kinds] : null;
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

function bumpTurn(dir, hopSession, payload) {
  const file = path.join(dir, `${hopSession}.turn`);
  let count = 0;
  let prevAt = NaN;
  try {
    const prev = JSON.parse(fs.readFileSync(file, "utf8"));
    if (prev && Number.isInteger(prev.count) && prev.count >= 0) count = prev.count;
    if (prev && typeof prev.at === "string") prevAt = Date.parse(prev.at);
  } catch { /* missing/corrupt -> start at 0 */ }
  const lastMessage = lastAssistantMessage(payload);
  const record = JSON.stringify({
    sessionId: typeof payload.session_id === "string" ? payload.session_id : null,
    count: count + 1,
    at: new Date().toISOString(),
    // What the agent said at the end of the turn — the line a notification
    // should carry ("finished: <this>"), not just "Finished a turn".
    ...(lastMessage ? { lastMessage } : {})
  });
  try {
    writeDurable(file, record);
  } catch { /* ignore */ }
  // The turn's last words in full, beside the counter: hop pairs them with
  // the question its person asked (Answers). Kept apart from .turn, which
  // every session list reads.
  try {
    const text = lastAssistantMessage(payload, { full: true });
    const origins = turnOrigins(payload, prevAt);
    writeDurable(path.join(dir, `${hopSession}.answer`), JSON.stringify({
      sessionId: typeof payload.session_id === "string" ? payload.session_id : null,
      count: count + 1,
      at: new Date().toISOString(),
      text,
      ...(origins ? { origins } : {})
    }));
  } catch { /* ignore */ }
}

// A turn just began: the human (or a driver) submitted a prompt. With the
// Stop record this brackets the turn, so the wall can colour a session
// "working" from the first second instead of guessing from output — and
// keeps colouring it through a long silent think. Overwritten each prompt.
function notePrompt(dir, hopSession, payload) {
  const file = path.join(dir, `${hopSession}.prompt`);
  const now = Date.now();
  // The prompts just before this one, too: a burst (a question, then a
  // task notice a second later) must not hide the question from hop,
  // which looks every few seconds.
  let earlier = [];
  try {
    const prev = JSON.parse(fs.readFileSync(file, "utf8"));
    if (prev && typeof prev.text === "string") {
      earlier = [...(Array.isArray(prev.earlier) ? prev.earlier : []), { at: prev.at, text: prev.text.slice(0, 2000) }]
        .filter((x) => x && typeof x.text === "string" && now - Date.parse(x.at) <= 60_000).slice(-3);
    }
  } catch { /* none yet */ }
  const record = JSON.stringify({
    sessionId: typeof payload.session_id === "string" ? payload.session_id : null,
    at: new Date(now).toISOString(),
    // What was asked: hop tells its person's questions from a driver's.
    ...(typeof payload.prompt === "string" && payload.prompt.trim() ? { text: payload.prompt.slice(0, 4000) } : {}),
    ...(earlier.length ? { earlier } : {})
  });
  try { writeDurable(file, record); } catch { /* ignore */ }
}

// The agent is ASKING the human something — a permission prompt, an
// AskUserQuestion dialog, a plan awaiting approval — and will sit there until
// answered. Recorded per hop session as `<session>.ask` {count, at, type,
// message}: the daemon folds the count into bellSeq (always on — a question
// is worth a buzz by definition) and passes the message through, so the
// phone can say WHAT is being asked. Claude reports these two ways:
// the Notification event (permission_prompt / elicitation_dialog — the
// idle_prompt and auth_success types are not questions) and PreToolUse for
// the two tools that open a dialog (AskUserQuestion carries the question
// text itself; ExitPlanMode is a plan waiting for approval).
function bumpAsk(dir, hopSession, payload, event) {
  let type = "", message = "";
  if (event === "Notification") {
    type = typeof payload.notification_type === "string" ? payload.notification_type : "notification";
    if (type === "idle_prompt" || type === "auth_success") return;
    message = typeof payload.message === "string" && payload.message
      ? payload.message
      : (typeof payload.title === "string" && payload.title ? payload.title : "needs your attention");
  } else if (event === "PermissionRequest") {
    // Codex (hooks.json): fires before Codex asks to approve a command or
    // network access. tool_input.description is Codex's own one-line reason.
    type = "permission";
    const ti = payload.tool_input && typeof payload.tool_input === "object" ? payload.tool_input : {};
    const tool = typeof payload.tool_name === "string" ? payload.tool_name : "";
    message = typeof ti.description === "string" && ti.description ? ti.description
      : (typeof ti.command === "string" && ti.command ? `wants to run: ${ti.command}`
      : (tool ? `needs your approval for ${tool}` : "needs your approval"));
  } else if (event === "PreToolUse") {
    const tool = typeof payload.tool_name === "string" ? payload.tool_name : "";
    if (tool === "AskUserQuestion") {
      type = "question";
      const qs = Array.isArray(payload.tool_input?.questions) ? payload.tool_input.questions : [];
      message = qs.map((q) => (q && typeof q.question === "string" ? q.question : ""))
        .filter(Boolean).join(" · ") || "has a question for you";
    } else if (tool === "ExitPlanMode") {
      type = "plan";
      message = "has a plan ready for your approval";
    } else return;
  } else return;
  const file = path.join(dir, `${hopSession}.ask`);
  let count = 0;
  try {
    const prev = JSON.parse(fs.readFileSync(file, "utf8"));
    if (prev && Number.isInteger(prev.count) && prev.count >= 0) count = prev.count;
  } catch { /* first ask */ }
  try {
    writeDurable(file, JSON.stringify({
      sessionId: typeof payload.session_id === "string" ? payload.session_id : null,
      count: count + 1,
      at: new Date().toISOString(),
      type,
      message: String(message).replace(/\s+/g, " ").trim().slice(0, 300)
    }));
  } catch { /* ignore */ }
}
function main() {
  const hopSession = process.env.HOP_SESSION;
  if (!hopSession || !/^[A-Za-z0-9_-]+$/.test(hopSession)) return; // not a hop session

  // Grok runs the hooks in ~/.claude/settings.json too, this one among them.
  // Filed here, its conversation would come back as a Claude one that does
  // not exist. Grok has a hook of its own (scripts/agent-hook.js).
  if (process.env.GROK_SESSION_ID && process.env.GROK_HOOK_EVENT) return;

  let raw = "";
  try { raw = fs.readFileSync(0, "utf8"); } catch { return; }
  let payload;
  try { payload = JSON.parse(raw || "{}"); } catch { return; }
  if (!payload || typeof payload !== "object") return;

  // Nested-claude guard: a claude spawned from ANOTHER claude's tool shell
  // (e.g. a headless test run by an orchestrating Claude Code) inherits this
  // terminal's HOP_SESSION — but it is not the terminal's primary conversation.
  // Its env carries the PARENT's CLAUDE_CODE_SESSION_ID; when that is set and
  // differs from this process's own session id, recording would clobber the
  // terminal's record (wrong cwd + an unresumable conversation on `hop
  // restore`) and its Stops would fake turn completions. Skip both. hop scrubs
  // these markers when spawning session shells, so each session's primary
  // claude (and every fleet worker in its own session) still records normally.
  const parentSessionId = process.env.CLAUDE_CODE_SESSION_ID;
  const ownSessionId = typeof payload.session_id === "string" ? payload.session_id : "";
  if (parentSessionId && ownSessionId && parentSessionId !== ownSessionId) return;

  // Third guard, for the case neither env check can see: a headless claude
  // in the room's own directory. Its argv tells the truth even when its
  // environment does not. Neither recorded nor counted.
  const launchCmd = claudeLaunchCmd();
  if (isHeadlessLaunch(launchCmd)) return;

  const event = typeof payload.hook_event_name === "string" ? payload.hook_event_name : "";
  const dir = sessionsDir();
  // Only the main agent's Stop bumps the turn counter. SubagentStop (a Task-tool
  // sub-agent finishing) is intentionally not registered/handled, so it never
  // signals a premature "turn done".
  if (event === "Stop") {
    bumpTurn(dir, hopSession, payload);
  } else if (event === "UserPromptSubmit") {
    notePrompt(dir, hopSession, payload);
  } else if (event === "Notification" || event === "PreToolUse" || event === "PermissionRequest") {
    bumpAsk(dir, hopSession, payload, event);
  } else {
    recordSession(dir, hopSession, payload, launchCmd); // SessionStart (default)
  }
}

try { main(); } catch { /* never break claude */ }
process.exit(0);
