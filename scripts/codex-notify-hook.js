#!/usr/bin/env node
// Codex `notify` handler for hop — the Codex-side twin of the Claude Stop hook
// (scripts/claude-session-hook.js), giving Codex sessions the same
// turn-completion signal so "notify me when it finishes" works for both agents.
//
// Codex allows exactly ONE notify program, and the user may already have one
// (Codex Computer Use uses it). So this is a WRAPPER: on an agent-turn-complete
// event it bumps the per-turn counter hop reads, then FORWARDS the event to the
// original notify command unchanged, so whatever was there keeps working.
//
// Codex invokes:  <notify[0]> <notify[1..]> <json-payload>
// We are installed as: ["node", "<this script>", "--chain", <orig...>]  (the
// "--chain <orig...>" part is optional). Codex appends the JSON payload as the
// LAST argv element. So:
//   argv = [node, thisScript, "--chain", origCmd, origArg1, ..., <json>]
// Everything between "--chain" and the final element is the original command to
// forward to; the final element is always the JSON payload.
//
// Must NEVER disrupt Codex: it ignores all errors and always exits 0 (after the
// chained program, if any, has been spawned).

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");

function turnsDir() {
  const home = process.env.HOP_HOME || path.join(os.homedir(), ".hop2");
  const dir = path.join(home, "claude-sessions"); // shared with the claude hook; hop reads <internal>.turn here
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
  return dir;
}

// WHICH hop session finished a turn. The environment says HOP_SESSION, but
// under Codex's shared app-server daemon every session's notify ran with
// the FIRST session's environment, so surf's turns were counted against
// Accessibility-fork-codex (233 of them) and its own record sat at 1. The
// thread is the truth: if another session's turn record already names this
// root thread, the turn is that session's. (hop launches codex without the
// daemon now; this keeps the sessions that predate the change honest.)
//
// Retired (2026-10-12): every codex hop launches now carries its own session
// in the per-thread overrides (lib/codex-identity.js), so HOP_SESSION is the
// truth — and the "another record already names this thread" rule did harm:
// once a record held the wrong thread, every later turn of that thread was
// filed there for good. The hand-off session angler-codex-claude-codex lost
// its whole conversation to angler-codex that way, and after a reboot
// angler-codex resumed the hand-off's thread instead of its own. Kept only
// for a launch with no session in its environment.
function resolveHopSession(dir, rootId, envSession) {
  if (envSession) return envSession;
  if (!rootId) return envSession;
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => f.endsWith(".turn")); } catch { return envSession; }
  const owners = [];
  for (const f of names) {
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      if (rec && rec.agent === "codex" && rec.sessionId === rootId) owners.push(f.slice(0, -".turn".length));
    } catch { /* unreadable record */ }
  }
  if (owners.includes(envSession)) return envSession;
  return owners.length === 1 ? owners[0] : envSession;
}

// Codex's shared app-server daemon runs the notify of every thread it
// serves with ITS OWN environment — the session that happened to start it.
// One started inside one session filed another session's turns as its own,
// so that record named the other conversation and `hop recover` there
// brought the wrong one back. Under the daemon
// HOP_SESSION says nothing about the thread. Codex runs this hook through
// whatever notify chain is configured (Computer Use wraps it), so walk up
// to the first codex process and look at how it runs.
function underSharedCodexDaemon() {
  const args = codexProcessArgs();
  return args !== null && /\sapp-server(\s|$)/.test(args);
}
const ps = (what, pid) => execFileSync("ps", ["-o", what, "-p", String(pid)], { encoding: "utf8", timeout: 30000 }).trim();
/** The command line of the first codex process above this hook, or null. */
function codexProcessArgs() {
  let pid = process.ppid;
  for (let i = 0; i < 8 && pid > 1; i++) {
    let row = "";
    try {
      // Nobody waits on this hook, and no answer would file the turn under the
      // wrong session: give a busy machine time.
      row = ps("ppid=,comm=", pid);
    } catch { return null; }
    const m = /^(\d+)\s+(.*)$/.exec(row);
    if (!m) return null;
    // The executable itself, not any command line that mentions it.
    if (path.basename(m[2]) === "codex") { try { return ps("args=", pid); } catch { return null; } }
    pid = Number(m[1]);
  }
  return null;
}

// A one-shot `codex exec` started from a hop session's shell — a script's
// model call (an evaluation harness runs thousands) — inherits HOP_SESSION
// but is not that session's conversation. Recording it put each call's
// prompt in Answers as the person's own question, and pointed the session's
// record at a thread restore would bring back instead of its own. Its
// rollout says how it was started (session_meta: originator "codex_exec",
// source "exec"); with no rollout, the codex process above this hook does.
function isExecRun(threadId) {
  const meta = threadMeta(threadId);
  if (meta) return meta.originator === "codex_exec" || meta.source === "exec";
  const args = codexProcessArgs();
  return args !== null && /\sexec(\s|$)/.test(args);
}
/** A thread's session_meta payload (its rollout's first line), or null. */
function threadMeta(id) {
  const file = id ? findRollout(id) : null;
  if (!file) return null;
  try {
    const fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(65536);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const text = buf.toString("utf8", 0, n);
    const nl = text.indexOf("\n");
    const meta = JSON.parse(nl >= 0 ? text.slice(0, nl) : text);
    return meta && meta.payload && typeof meta.payload === "object" ? meta.payload : null;
  } catch { return null; }
}

// A sub-agent's rollout names its parent in its first line (session_meta →
// parent_thread_id). Walk up to the root, reading only that line of each
// file — a long thread's rollout runs to hundreds of MB. Any failure leaves
// the id as given; hop resolves it again at restore time.
function findRollout(id) {
  // The account's own root: a session running as another Codex login keeps
  // its rollouts under that CODEX_HOME.
  const root = path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "sessions");
  const walk = (dir, depth) => {
    let names = [];
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
    for (const e of names) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth < 3) { const hit = walk(p, depth + 1); if (hit) return hit; }
      else if (e.isFile() && e.name.endsWith(".jsonl") && e.name.includes(id)) return p;
    }
    return null;
  };
  return walk(root, 0);
}
function rootThreadId(id) {
  let cur = id;
  for (let hops = 0; hops < 8 && cur; hops++) {
    const file = findRollout(cur);
    if (!file) return cur;
    let parent = null;
    try {
      const fd = fs.openSync(file, "r");
      const buf = Buffer.alloc(65536);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      const text = buf.toString("utf8", 0, n);
      const meta = JSON.parse(text.slice(0, text.indexOf("\n") >= 0 ? text.indexOf("\n") : text.length));
      parent = meta && meta.payload && typeof meta.payload.parent_thread_id === "string" ? meta.payload.parent_thread_id : null;
    } catch { return cur; }
    if (!parent || parent === cur) return cur;
    cur = parent;
  }
  return cur;
}

// Same crash-safe write + same {sessionId, count, at} shape the Claude hook
// uses, so hop's finishBump() reads one number regardless of which agent wrote.
function bumpTurn(payload) {
  const envSession = process.env.HOP_SESSION;
  if (!envSession || !/^[A-Za-z0-9_-]+$/.test(envSession)) return; // not a hop session
  const dir = turnsDir();
  const rawThread = (payload && typeof payload["thread-id"] === "string") ? payload["thread-id"]
             : (payload && typeof payload.thread_id === "string") ? payload.thread_id
             : (payload && typeof payload.session_id === "string") ? payload.session_id : null;
  if (isExecRun(rawThread)) return; // a script's one-shot call, not this session's conversation
  let rootId = rootThreadId(rawThread);
  // Under the shared daemon the environment is another session's: the
  // turn goes only to a record that already names this thread, else nowhere.
  const hopSession = underSharedCodexDaemon() ? resolveHopSession(dir, rootId, null) : resolveHopSession(dir, rootId, envSession);
  if (!hopSession) return;
  const file = path.join(dir, `${hopSession}.turn`);
  let count = 0;
  let prev = null;
  try {
    prev = JSON.parse(fs.readFileSync(file, "utf8"));
    if (prev && Number.isInteger(prev.count) && prev.count >= 0) count = prev.count;
  } catch { /* missing/corrupt -> start at 0 */ }
  // A thread Codex never saved cannot be the conversation. Codex's helper
  // threads (the approval "guardian", among others) finish turns and notify
  // like any other, but have no rollout — recording one replaced the real
  // thread, and restore then had nothing to resume (alphagenome came back a
  // bare shell). Keep the saved thread already on record.
  if (rootId && !findRollout(rootId) && prev && typeof prev.sessionId === "string"
      && prev.sessionId !== rootId && findRollout(prev.sessionId)) {
    rootId = prev.sessionId;
  }
  const rec = JSON.stringify({
    // The thread id is the conversation (and the rollout file's name); the
    // turn id names one turn and matches nothing on disk. With multi-agent
    // codex the thread that finished may be a SUB-agent, which cannot be
    // resumed on its own — record the root, which can.
    sessionId: rootId,
    count: count + 1,
    at: new Date().toISOString(),
    agent: "codex",
    // Codex hands its final message to notify: the notification's text.
    ...(typeof payload?.["last-assistant-message"] === "string" && payload["last-assistant-message"].trim()
      ? { lastMessage: payload["last-assistant-message"].replace(/\s+/g, " ").trim().slice(0, 600) } : {})
  });
  const durable = (f, data) => {
    try {
      const tmp = `${f}.tmp-${process.pid}`;
      const fd = fs.openSync(tmp, "w", 0o600);
      try { fs.writeSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, f);
    } catch {
      try { fs.writeFileSync(f, data, { mode: 0o600 }); } catch { /* never disrupt codex */ }
    }
  };
  durable(file, rec);
  // The turn's question and last words in full, for Answers: Codex hands
  // notify both (its prompt start has no hook of its own).
  try {
    const inputs = Array.isArray(payload?.["input-messages"]) ? payload["input-messages"].filter((t) => typeof t === "string") : [];
    const said = typeof payload?.["last-assistant-message"] === "string" ? payload["last-assistant-message"].trim().slice(0, 64 * 1024) : "";
    durable(path.join(dir, `${hopSession}.answer`), JSON.stringify({
      sessionId: rootId, agent: "codex", count: count + 1, at: new Date().toISOString(), text: said,
      // The turn's own: the last of them (Codex may hand over the thread's
      // earlier messages with it).
      ...(inputs.length ? { question: inputs[inputs.length - 1].slice(0, 4000) } : {})
    }));
  } catch { /* never disrupt codex */ }
}

function main() {
  const rest = process.argv.slice(2);
  if (rest.length === 0) return;
  const json = rest[rest.length - 1];              // Codex always appends the payload last
  let chain = [];
  const ci = rest.indexOf("--chain");
  if (ci !== -1) chain = rest.slice(ci + 1, rest.length - 1); // between --chain and the payload

  let payload = null;
  try { payload = JSON.parse(json); } catch { /* not JSON — still forward */ }

  // Diagnosable without a full run: record the last event type we saw. A
  // finish that never fires usually means Codex names the event differently —
  // this file says what it actually sent. Single line, overwritten each time.
  try {
    const home = process.env.HOP_HOME || path.join(os.homedir(), ".hop2");
    fs.writeFileSync(path.join(home, "codex-notify-last.json"),
      JSON.stringify({ at: new Date().toISOString(), type: payload && payload.type,
                       session: process.env.HOP_SESSION || null }), { mode: 0o600 });
  } catch { /* diagnostics are optional */ }

  // The finish event. Codex's turn-complete type is "agent-turn-complete";
  // accept any *-turn-complete for forward-compatibility.
  const type = payload && typeof payload.type === "string" ? payload.type : "";
  if (/turn[-_]?complete/i.test(type) || type === "agent-turn-complete") {
    try { bumpTurn(payload); } catch { /* never disrupt codex */ }
  }

  // Forward to the original notify program EXACTLY as Codex would have called
  // it: origCmd origArgs... <json>. Detached-ish but inheriting stdio so it
  // behaves identically to being Codex's direct notify.
  if (chain.length > 0) {
    try {
      const [cmd, ...args] = chain;
      const child = spawn(cmd, [...args, json], { stdio: "inherit" });
      child.on("error", () => {});
      // Don't hang Codex waiting on the chained program.
      child.unref();
    } catch { /* the bump already happened; forwarding is best-effort */ }
  }
}

try { main(); } catch { /* never break codex */ }
process.exit(0);
