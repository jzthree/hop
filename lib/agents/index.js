'use strict';
// Agents hop supports through one file each (docs/ADDING-AN-AGENT.md).
//
// Claude Code, Codex and Antigravity are built into hop: accounts, usage
// limits, moving a session between logins. Any other agent CLI is described
// by a file in this folder and gets the rest from it: its conversation comes
// back after a restart, the wall shows working / done, Chat reads it, hop's
// messages are typed into its box, and a conversation can be continued in it.
//
// What such a file exports:
//   id, name, title, command   'grok', 'Grok', 'Grok Build', 'grok' (what one types)
//   color                      { light, dark }: its colour in Chat
//   enter                      'queue' or 'now': what Enter does while it works
//   stopKey                    the key that stops its turn (a list: one after the other)
//   queueKey                   optional, where Enter is 'now': the key that waits for the turn's end
//   sendQueuedKey, queuedOnScreen   optional, where Enter queues: the key that sends the queue now,
//                              and the words on its screen while it would
//   interactive(launchCmd)     is this launch its full-screen app (not a script's one-off run)?
//   exists(rec)                can it still open this conversation?
//   resume(rec, bin)           the command line that reopens it
//   fork(rec, bin)             optional: the command line that opens a copy of it (else a new
//                              conversation reads the old one)
//   start(prompt, bin)         the command line that starts it on a prompt
//   transcript(rec)            the conversation's JSONL file, or null
//   parse(rows, out, tools)    its lines → Chat items (lib/session-chat.js)
//   readScreen({screen,state}) { box, menu, working }. box: true where lib/composer.js reads its
//                              input box right, { text, rows, collapsed } where this reads it,
//                              null while there is none; menu: a question is up
//   hook                       { install(), remove(), installed(), event(name, payload, env) }
//   agentProcess               optional: matches its own process in `ps` (default: `command`)

const fs = require('fs');
const path = require('path');

const BUILT_IN = ['claude', 'codex', 'antigravity'];
const all = ['grok', 'opencode'].map((id) => require(`./${id}`));
const byId = new Map(all.map((a) => [a.id, a]));

const get = (id) => byId.get(id) || null;
const ids = () => all.map((a) => a.id);
const isKnown = (id) => BUILT_IN.includes(id) || byId.has(id);
const base = (word) => path.basename(String(word || '').trim().replace(/^-/, ''));
/** The agent a program name (or path) belongs to. */
const byProgram = (word) => all.find((a) => a.command === base(word) || a.agentProcess?.test(base(word))) || null;
/** The agent a command line starts, past `VAR=x` and `command`. */
function byLaunch(cmd) {
    const words = String(cmd || '').trim().split(/\s+/);
    while (words.length && (/^[A-Za-z_]\w*=/.test(words[0]) || words[0] === 'command')) words.shift();
    return byProgram(words[0]);
}
/** The program to start: HOP_GROK_BIN and the like name a stand-in (tests). */
const binOf = (agent, env = process.env) => env[`HOP_${agent.id.toUpperCase()}_BIN`] || agent.command;

const quote = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;
const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };

/** The record a session's hook left: { agent, sessionId, cwd, launchCmd, transcriptPath, home, model, updatedAt }. */
const validRecord = (rec) => (rec && byId.has(rec.agent) && typeof rec.sessionId === 'string' && /^[A-Za-z0-9_-]{6,80}$/.test(rec.sessionId) ? rec : null);

/** How the conversation is reopened: { command, cwd, agent } or, when it is gone, { command: null, cwd, warning }. */
function restorePlan(rec, cwd, env = process.env) {
    const agent = get(rec.agent);
    if (!agent.exists(rec)) {
        return { command: null, cwd, warning: `${agent.title} conversation ${rec.sessionId.slice(0, 8)}… is no longer on this computer — opening a plain shell instead` };
    }
    return { command: agent.resume(rec, binOf(agent, env)), cwd, agent: agent.id };
}

module.exports = { all, get, ids, isKnown, byProgram, byLaunch, binOf, quote, isFile, validRecord, restorePlan, BUILT_IN };
