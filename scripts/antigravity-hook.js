#!/usr/bin/env node
// Antigravity CLI (`agy`) hooks for hop — the twin of the Claude hook
// (scripts/claude-session-hook.js), so an agy session in a hop terminal is
// known to hop the same way: which conversation it holds (for `hop restore`
// and `hop recover`), when a turn starts and when it is done (the wall's
// working / done colours, "notify me when it finishes").
//
// Installed by `hop antigravity-hook install` into ~/.gemini/config/hooks.json
// as `node <this> <Event>` for SessionStart, PreInvocation and Stop. agy
// passes the event's JSON on stdin (camelCase: conversationId,
// workspacePaths, transcriptPath, …) and reads a JSON reply on stdout.
//
// Records go where the other agents' do, ~/.hop2/claude-sessions/: the
// conversation in <session>.agy (its own file: hop reads <session>.json as a
// Claude conversation), turns in the shared <session>.turn / .prompt tagged
// agent: "antigravity". Must never disrupt agy: every error is swallowed and
// a valid reply is always printed.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const AGENT = "antigravity";

function sessionsDir() {
  const home = process.env.HOP_HOME || path.join(os.homedir(), ".hop2");
  const dir = path.join(home, "claude-sessions");
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
  return dir;
}

// Atomic, so a reader never sees half a record.
function writeDurable(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };

// The command line of the agy this hook runs under (its parent), so restore
// can keep the flags it was started with.
const isAgy = (cmd) => /(^|\/)agy(\s|$)|antigravity/.test(cmd);
/** One process's command line out of `pgrep -lf` output ("<pid> <args>" a line), or null. */
function argsFromPgrep(out, pid) {
  const head = `${pid} `;
  const line = String(out || "").split("\n").find((l) => l.startsWith(head));
  return line ? line.slice(head.length).trim() || null : null;
}
function agyLaunchCmd() {
  const { execFileSync } = require("node:child_process");
  // Twice: a judge batch's dozens of agy runs a minute can keep `ps` past
  // its timeout once.
  for (const timeout of [2000, 4000]) {
    try {
      const cmd = execFileSync("ps", ["-o", "args=", "-p", String(process.ppid)], { encoding: "utf8", timeout }).trim();
      return isAgy(cmd) ? cmd : null;
    } catch (e) {
      // Not allowed to run at all: no second try will be.
      if (e && (e.code === "EPERM" || e.code === "EACCES")) break;
    }
  }
  // An agy on one of hop's Antigravity accounts runs in a sandbox
  // (scripts/agy-account), where `ps` — a setuid program — cannot start:
  // every hook of such a session returned here with nothing filed, so hop
  // never heard of its turns, its model or a conversation begun there
  // (found 2026-11-30, a day after the first such account). pgrep reads the
  // same command lines and needs no privilege. (-a: agy is this hook's
  // parent, and pgrep leaves its own ancestors out unless told not to.)
  try {
    const out = execFileSync("/usr/bin/pgrep", ["-alf", "agy|antigravity"], { encoding: "utf8", timeout: 4000 });
    const cmd = argsFromPgrep(out, process.ppid);
    return cmd && isAgy(cmd) ? cmd : null;
  } catch { /* not known */ }
  return null;
}

/**
 * The conversation a helper (subagent) works for, at the top of its tree;
 * a top-level conversation's own id; null when agy has not written it yet;
 * "" when there is no store to ask. agy runs these hooks for its helpers
 * too, in the session's own environment. Filed like the session's own, a
 * helper took over the record, and the next relaunch (an account move)
 * reopened the helper in place of the conversation: eight sessions,
 * 2026-12-26. The store's one metadata row has the top's id as field 6.
 */
function rootConversation(payload) {
  const id = String(payload.conversationId || "");
  const m = /^(.*)\/brain\/[^/]+\//.exec(typeof payload.transcriptPath === "string" ? payload.transcriptPath : "");
  if (!m || !/^[\w-]+$/.test(id)) return "";
  const warn = process.emitWarning;
  try {
    process.emitWarning = () => {}; // node:sqlite calls itself experimental on stderr
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(path.join(m[1], "conversations", `${id}.db`), { readOnly: true });
    let row;
    try { row = db.prepare("select data from trajectory_metadata_blob where id = 'main'").get(); } finally { db.close(); }
    const buf = Buffer.from(row.data);
    let i = 0;
    const varint = () => { let n = 0, k = 1, c; do { c = buf[i++]; n += (c & 127) * k; k *= 128; } while (c > 127); return n; };
    while (i < buf.length) {
      const key = varint(), field = Math.floor(key / 8), wire = key % 8;
      if (wire === 0) varint();
      else if (wire === 1) i += 8;
      else if (wire === 5) i += 4;
      else if (wire === 2) {
        const n = varint();
        if (field === 6) return buf.toString("utf8", i, i + n);
        i += n;
      } else return null;
    }
  } catch (e) { return e && e.code === "ERR_UNKNOWN_BUILTIN_MODULE" ? "" : null; } finally { process.emitWarning = warn; }
  return null;
}

// The conversation's own directory: the first workspace path, else where agy runs.
function workspaceOf(payload) {
  const w = Array.isArray(payload.workspacePaths) ? payload.workspacePaths.find((p) => typeof p === "string" && p) : null;
  return w || process.cwd();
}

function recordSession(dir, hopSession, payload, launchCmd) {
  const conversationId = typeof payload.conversationId === "string" ? payload.conversationId : "";
  if (!conversationId || !launchCmd || notInteractive(launchCmd)) return;
  writeDurable(path.join(dir, `${hopSession}.agy`), JSON.stringify({
    sessionId: conversationId,
    agent: AGENT,
    cwd: workspaceOf(payload),
    source: "startup",
    configDir: null,
    launchCmd,
    transcriptPath: typeof payload.transcriptPath === "string" ? payload.transcriptPath : null,
    // The model hop shows beside the session (every hook payload names it).
    model: modelOf(payload),
    updatedAt: new Date().toISOString()
  }));
}

const modelOf = (payload) => (typeof payload.modelName === "string" && payload.modelName ? payload.modelName.slice(0, 80) : null);

// The account folder a launch names (`--gemini_dir <dir>`), "" for none (the default).
function launchHomeOf(cmd) {
  const m = /(?:^|\s)--gemini_dir(?:=|\s+)(\S+)/.exec(String(cmd || "").split(/\s(?:-i|--prompt-interactive|-p|--print|--prompt)(?:\s|=|$)/)[0]);
  return m ? m[1].replace(/^'(.*)'$/, "$1") : "";
}
/**
 * The same conversation reopened as another account (hop moved it, or it was
 * started again by hand with another --gemini_dir): the record takes the new
 * launch, so hop knows which account it runs as. Only then — a launch that
 * differs in nothing else is left alone (hop edits the recorded --model).
 */
function noteAccount(dir, hopSession, payload, cmd) {
  const file = path.join(dir, `${hopSession}.agy`);
  const rec = readJson(file);
  if (!rec || rec.sessionId !== payload.conversationId) return;
  if (launchHomeOf(rec.launchCmd) === launchHomeOf(cmd)) return;
  writeDurable(file, JSON.stringify({ ...rec, launchCmd: cmd, updatedAt: new Date().toISOString() }));
}

/** A /model switch mid-conversation: the record follows it (the rest of the record kept). */
function noteModel(dir, hopSession, payload) {
  const model = modelOf(payload);
  if (!model) return;
  const file = path.join(dir, `${hopSession}.agy`);
  const rec = readJson(file);
  if (!rec || rec.sessionId !== payload.conversationId || rec.model === model) return;
  writeDurable(file, JSON.stringify({ ...rec, model }));
}

// The agent's last words, from the transcript's tail: agy's step log puts the
// model's words in the content of a PLANNER_RESPONSE step (tool output is a
// GENERIC step). Anything else that looks like a model/assistant message is
// taken too, in case the format moves.
function lastMessage(payload, { full = false } = {}) {
  const cut = (t) => (full ? t.trim().slice(0, 64 * 1024) : t.replace(/\s+/g, " ").trim().slice(0, 600));
  const tp = typeof payload.transcriptPath === "string" ? payload.transcriptPath : "";
  if (!tp) return "";
  try {
    const fd = fs.openSync(tp, "r");
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 256 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    const lines = buf.toString("utf8").split("\n");
    const textOf = (v) => (typeof v === "string" ? v
      : Array.isArray(v) ? v.map(textOf).join(" ")
      : v && typeof v === "object" ? textOf(v.text ?? v.content ?? v.parts ?? "") : "");
    for (let i = lines.length - 1; i >= 0; i--) {
      let rec;
      try { rec = JSON.parse(lines[i]); } catch { continue; }
      if (rec && rec.type === "PLANNER_RESPONSE") {
        const said = typeof rec.content === "string" ? cut(rec.content) : "";
        if (said) return said;
        continue;
      }
      const role = String(rec?.role || rec?.type || rec?.message?.role || rec?.source || "").toLowerCase();
      if (!/model|assistant|agent/.test(role)) continue;
      const text = cut(textOf(rec.message ?? rec.content ?? rec.text ?? rec.parts ?? ""));
      if (text) return text;
    }
  } catch { /* no transcript */ }
  return "";
}

// What was asked: agy's hook payload carries no prompt, so the transcript's
// last USER_INPUT step, its <USER_REQUEST> without the metadata agy appends.
// For Answers, which pairs it with the turn's last words (as for Codex).
function lastUserInput(payload) {
  const tp = typeof payload.transcriptPath === "string" ? payload.transcriptPath : "";
  if (!tp) return "";
  try {
    const fd = fs.openSync(tp, "r");
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 2 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    const lines = buf.toString("utf8").split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes("USER_INPUT")) continue;
      let rec;
      try { rec = JSON.parse(lines[i]); } catch { continue; }
      if (!rec || rec.type !== "USER_INPUT" || typeof rec.content !== "string") continue;
      const m = /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(rec.content);
      return (m ? m[1] : rec.content.replace(/<ADDITIONAL_METADATA>[\s\S]*$/, "")).trim().slice(0, 64 * 1024);
    }
  } catch { /* no transcript */ }
  return "";
}

function bumpTurn(dir, hopSession, payload) {
  const file = path.join(dir, `${hopSession}.turn`);
  const prev = readJson(file);
  const count = prev && Number.isInteger(prev.count) && prev.count >= 0 ? prev.count : 0;
  const said = lastMessage(payload);
  writeDurable(file, JSON.stringify({
    sessionId: typeof payload.conversationId === "string" ? payload.conversationId : null,
    agent: AGENT,
    count: count + 1,
    at: new Date().toISOString(),
    ...(said ? { lastMessage: said } : {})
  }));
  // The last words in full, for Answers (see the Claude hook).
  try {
    writeDurable(path.join(dir, `${hopSession}.answer`), JSON.stringify({
      sessionId: typeof payload.conversationId === "string" ? payload.conversationId : null,
      agent: AGENT, count: count + 1, at: new Date().toISOString(), text: lastMessage(payload, { full: true }),
      question: lastUserInput(payload) || undefined
    }));
  } catch { /* never disrupt agy */ }
}

function notePrompt(dir, hopSession, payload) {
  writeDurable(path.join(dir, `${hopSession}.prompt`), JSON.stringify({
    sessionId: typeof payload.conversationId === "string" ? payload.conversationId : null,
    agent: AGENT,
    at: new Date().toISOString(),
    ...(typeof payload.prompt === "string" && payload.prompt.trim() ? { text: payload.prompt.slice(0, 4000) } : {})
  }));
}

/** What agy is told back: nothing to inject, and a Stop is allowed to stop. */
function reply(event) {
  return event === "Stop" ? { decision: "stop" } : {};
}

// `agy -p …` run inside a room — a script's judge calls, a quick check — is
// not the room's agent. Filed, it took over the room's record: a restore then
// resumed a one-shot judge run instead of the room's conversation (seen
// 2026-11-20, a batch of judge runs started from one room).
function isPrintMode(cmd) {
  return typeof cmd === "string" && /(^|\s)(-p|--print|--prompt)(=\S*)?(\s|$)/.test(cmd);
}
// agy's subcommands — `agy acp` is the protocol server an app (nebula-writer)
// runs from a session's shell; the others list, install or update. None is
// the session's own conversation: filing `agy acp` made a Claude session read
// as agy (Tab, Answers, and what a restore would bring back), 2026-11-26.
const AGY_SUBCOMMANDS = new Set(["acp", "agent", "agents", "changelog", "help", "install", "mcp", "mic-serve", "models", "plugin", "plugins", "update"]);
function isSubcommand(cmd) {
  if (typeof cmd !== "string") return false;
  // Right after the program: `agy -i update the docs` is a prompt, not `agy update`.
  const argv = cmd.trim().split(/\s+/);
  // …or after the account folder hop's launcher names first (`agy --gemini_dir <dir> acp`).
  const at = argv[1] === "--gemini_dir" ? 3 : /^--gemini_dir=/.test(argv[1] || "") ? 2 : 1;
  return argv.length > at && AGY_SUBCOMMANDS.has(argv[at]);
}
/** Only agy's interactive TUI is a session's conversation. */
function notInteractive(cmd) {
  return isPrintMode(cmd) || isSubcommand(cmd);
}

function main(event, raw, env = process.env, launchCmd = agyLaunchCmd) {
  const hopSession = env.HOP_SESSION;
  if (!hopSession || !/^[A-Za-z0-9_-]+$/.test(hopSession)) return;
  let payload;
  try { payload = JSON.parse(raw || "{}"); } catch { return; }
  if (!payload || typeof payload !== "object") return;
  // Asked once, and used for the record too. It was asked twice: when the
  // first `ps` failed under load the print-mode check passed, and the
  // second filed a judge's `agy -p` as the room's agent (2026-11-22).
  // Not known is not filed: the next hook event of a real session files it.
  const cmd = launchCmd();
  if (!cmd || notInteractive(cmd)) return;
  const dir = sessionsDir();
  // A helper's events are not the session's, unless agy was opened on that
  // very conversation. Not known yet: never in place of another's record.
  const id = payload.conversationId;
  const root = id && !cmd.includes(id) ? rootConversation(payload) : "";
  if (root ? root !== id : root === null && (readJson(path.join(dir, `${hopSession}.agy`)) || { sessionId: id }).sessionId !== id) return;
  if (event === "SessionStart") recordSession(dir, hopSession, payload, cmd);
  else if (event === "PreInvocation") {
    // A turn begins with its first model call; later calls are the same turn.
    if (!Number(payload.invocationNum)) notePrompt(dir, hopSession, payload);
    // A resumed conversation has no SessionStart of its own in some builds:
    // the first call also files the record when none names this conversation.
    const rec = readJson(path.join(dir, `${hopSession}.agy`));
    if (!rec || rec.sessionId !== payload.conversationId) recordSession(dir, hopSession, payload, cmd);
    else {
      noteAccount(dir, hopSession, payload, cmd);
      noteModel(dir, hopSession, payload);
    }
  } else if (event === "Stop") {
    // Done only when agy says it is fully idle (not between sub-steps).
    if (payload.fullyIdle !== false) bumpTurn(dir, hopSession, payload);
  }
}

if (require.main === module) {
  const event = process.argv[2] || "";
  let raw = "";
  try { raw = fs.readFileSync(0, "utf8"); } catch { /* no stdin */ }
  try { main(event, raw); } catch { /* never break agy */ }
  try { process.stdout.write(JSON.stringify(reply(event))); } catch { /* ignore */ }
  process.exit(0);
}

module.exports = {
  lastUserInput, rootConversation, main, reply, isPrintMode, notInteractive, argsFromPgrep, launchHomeOf, AGENT };
