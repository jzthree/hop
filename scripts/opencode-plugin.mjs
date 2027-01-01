// hop's part inside OpenCode's window (lib/agents/opencode.js says why it is
// here). Outside a hop terminal it does nothing. Errors are swallowed: it must
// never disturb OpenCode. (Its loader reads every file as an ES module, so
// nothing of hop's is imported: the shared hook is started as a program.)
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CLIP = 20000;
const SAVE_ON = /^session\.(?:inbox\.delivered|text\.ended|reasoning\.ended|tool\.(?:called|success|failed)|step\.(?:ended|failed)|execution\.\w+|message\.content\.updated|shell\.ended)$/;

function setup(context, { node, hook }) {
  const env = process.env;
  if (!env.HOP_SESSION) return;
  // (As lib/agents/opencode.js has it.)
  const transcriptFile = (id) => path.join(env.HOP_HOME || path.join(os.homedir(), ".hop2"), "agent-transcripts", "opencode", `${id}.jsonl`);
  const session = context.data.session;
  let current = null;          // the conversation in this window
  let written = new Map();     // its messages as last written: id → JSON

  const tell = (type, more = {}) => new Promise((done) => {
    const info = session.get(current);
    const child = spawn(node, [hook, "opencode", type], { stdio: ["pipe", "ignore", "ignore"], timeout: 10000 });
    child.on("error", done);
    child.on("close", done);
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ sessionId: current, cwd: info?.location?.directory || null, transcriptPath: transcriptFile(current), model: info?.model?.id || null, ...more }));
  });
  // (Its fields come in another order when they are read back from its server:
  // sorted, so that a reopened conversation is not written again.)
  const clipped = (key, v) => {
    if (typeof v === "string" && v.length > CLIP) return `${v.slice(0, CLIP)}\n…`;
    if (key === "snapshot") return undefined;
    return v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v;
  };

  /** Its messages that changed since, added to the file. */
  function save({ removed = false } = {}) {
    const list = session.message.list(current) || [];
    const lines = [];
    for (const m of list) {
      if (m.type !== "user" && m.type !== "assistant") continue;
      const text = JSON.stringify(m, clipped);
      if (written.get(m.id) !== text) { written.set(m.id, text); lines.push(text); }
    }
    if (removed && list.length) {
      const there = new Set(list.map((m) => m.id));
      for (const id of written.keys()) if (!there.has(id)) { written.delete(id); lines.push(JSON.stringify({ id, gone: true })); }
    }
    if (!lines.length) return;
    const file = transcriptFile(current);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, lines.join("\n") + "\n", { mode: 0o600 });
  }
  const last = (type) => (session.message.list(current) || []).findLast((m) => m.type === type);
  const words = (m) => (m?.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n").trim();

  /** The window may have gone to another conversation. */
  async function follow() {
    const route = context.ui.router.current();
    const id = route?.type === "session" && route.sessionID ? session.root(route.sessionID) || route.sessionID : null;
    if (!id || id === current) return;
    current = id;
    written = new Map();
    try {
      for (const line of fs.readFileSync(transcriptFile(id), "utf8").split("\n")) {
        try { const m = JSON.parse(line); if (m.gone) written.delete(m.id); else written.set(m.id, line); } catch { /* cut short */ }
      }
    } catch { /* new to hop */ }
    await session.message.sync(id).catch(() => {});
    if (current !== id) return;
    save();
    await tell("session");
  }

  async function on(e) {
    await follow();
    const id = e?.data?.sessionID;
    if (!current || !id) return;
    if (/^(?:permission\.asked|form\.created)$/.test(e.type)) {
      if ((session.root(id) || id) === current) {
        await tell("ask", e.type === "form.created" ? { ask: "question", text: "has a question for you" } : { ask: "permission_prompt", text: `wants your permission: ${(e.data.resources || [e.data.action]).join(", ")}` });
      }
      return;
    }
    if (id !== current) return;
    if (SAVE_ON.test(e.type)) save();
    if (e.type === "session.revert.committed") { await session.message.sync(id).catch(() => {}); save({ removed: true }); }
    if (e.type === "session.inbox.delivered") await tell("prompt", { text: last("user")?.text || "" });
    if (e.type === "session.execution.succeeded") await tell("turn", { text: words(last("assistant")) });
    if (e.type === "session.execution.failed") await tell("turn", { text: e.data.error?.message || "", failed: true });
    if (e.type === "session.execution.interrupted") await tell("stopped");
  }
  // One at a time: the list of messages is read after the event is in it.
  let queue = Promise.resolve();
  const next = (work) => { queue = queue.then(() => new Promise((r) => setTimeout(r, 0))).then(work).catch(() => {}); };
  const stop = context.data.listen((m) => { const e = m.details; if (!/\.(?:delta|progress)$/.test(e?.type || "")) next(() => on(e)); });
  const timer = setInterval(() => next(follow), 2000);
  next(follow);
  return () => { clearInterval(timer); stop(); };
}

export default (hop) => ({ id: "hop", setup(context) { try { return setup(context, hop); } catch { /* never disturb OpenCode */ } } });
