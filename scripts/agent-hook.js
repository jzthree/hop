#!/usr/bin/env node
// The hook of every agent described in lib/agents/: `node agent-hook.js
// <agent> <event>`, the event's JSON on stdin. It files what hop needs to
// know in ~/.hop2/claude-sessions/, where the other agents' records are:
//
//   <session>.agent    which conversation the session holds (restore, Chat)
//   <session>.prompt   a turn began
//   <session>.turn     a turn ended (count, last words)
//   <session>.answer   the last words in full (Answers)
//   <session>.ask      it is asking its person something
//
// A no-op outside hop. It must never disturb the agent: errors are
// swallowed, nothing is printed, and it always exits 0.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
function write(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, "w", 0o600);
  try { fs.writeSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

/**
 * The agent's own process above this hook: { cmd, tty }. An agent without a
 * terminal is a background service, whose environment may be another
 * session's: nothing it says is filed.
 */
function agentAbove(agents, id) {
  let pid = process.ppid;
  for (let i = 0; i < 5 && pid > 1; i++) {
    const out = execFileSync("/bin/ps", ["-o", "ppid=,tty=,args=", "-p", String(pid)], { encoding: "utf8", timeout: 5000 });
    const m = /^\s*(\d+)\s+(\S+)\s+(.*)$/s.exec(out.trim());
    if (!m) return null;
    const cmd = m[3].trim();
    const found = agents.byLaunch(cmd) || agents.byLaunch(cmd.replace(/^\S*(?:node|bun)\s+/, ""));
    if (found && found.id === id) return { cmd: cmd.replace(/^\S*(?:node|bun)\s+/, ""), tty: /^\?+$/.test(m[2]) ? null : m[2] };
    pid = Number(m[1]);
  }
  return null;
}

function file(dir, session, agent, ev, launchCmd, now = Date.now()) {
  const at = new Date(now).toISOString();
  const to = (ext) => path.join(dir, `${session}.${ext}`);
  const base = { sessionId: ev.sessionId, agent: agent.id, at };
  const rec = readJson(to("agent"));
  // The conversation, when it is not the one on file. (What is known of it
  // later, its file or its model, is added; its start is not moved.)
  if (!rec || rec.sessionId !== ev.sessionId || rec.agent !== agent.id || ev.type === "session") {
    write(to("agent"), {
      agent: agent.id, sessionId: ev.sessionId, cwd: ev.cwd || process.cwd(), home: ev.home || null, launchCmd,
      transcriptPath: ev.transcriptPath || null, model: ev.model || null, updatedAt: at
    });
  } else if ((ev.transcriptPath && ev.transcriptPath !== rec.transcriptPath) || (ev.model && ev.model !== rec.model)) {
    write(to("agent"), { ...rec, transcriptPath: ev.transcriptPath || rec.transcriptPath, model: ev.model || rec.model });
  }
  if (ev.type === "prompt") {
    write(to("prompt"), { ...base, ...(ev.text ? { text: String(ev.text).slice(0, 4000) } : {}) });
  } else if (ev.type === "turn" || ev.type === "stopped") {
    const prev = readJson(to("turn"));
    const count = (Number.isInteger(prev?.count) && prev.count >= 0 ? prev.count : 0) + (ev.type === "turn" ? 1 : 0);
    const text = String(ev.text || "").trim();
    const short = text.replace(/\s+/g, " ").slice(0, 600);
    write(to("turn"), { ...base, count, ...(short ? { lastMessage: short } : {}) });
    const asked = readJson(to("prompt"));
    const question = asked?.sessionId === ev.sessionId && typeof asked.text === "string" ? asked.text : "";
    if (ev.type === "turn" && !ev.failed) write(to("answer"), { ...base, count, text: text.slice(0, 64 * 1024), ...(question ? { question } : {}) });
  } else if (ev.type === "ask") {
    const prev = readJson(to("ask"));
    write(to("ask"), { ...base, count: (Number.isInteger(prev?.count) ? prev.count : 0) + 1, type: ev.ask, message: String(ev.text || "").slice(0, 300) });
  }
}

function main(id, event, raw, env = process.env, above = agentAbove) {
  const session = env.HOP_SESSION;
  if (!session || !/^[A-Za-z0-9_-]+$/.test(session)) return;
  const agents = require("../lib/agents");
  const agent = agents.get(id);
  const payload = JSON.parse(raw || "{}");
  const ev = agent && payload && agent.hook.event(event, payload, env);
  if (!ev || !agents.validRecord({ agent: id, sessionId: ev.sessionId })) return;
  const proc = above(agents, id);
  if (!proc || !proc.tty || !agent.interactive(proc.cmd)) return;
  const dir = path.join(env.HOP_HOME || path.join(os.homedir(), ".hop2"), "claude-sessions");
  fs.mkdirSync(dir, { recursive: true });
  file(dir, session, agent, ev, proc.cmd);
}

if (require.main === module) {
  try { main(process.argv[2], process.argv[3], fs.readFileSync(0, "utf8")); } catch { /* never disturb the agent */ }
  process.exit(0);
}
module.exports = { main, file };
