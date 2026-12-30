'use strict';
// Answers — each question a person asks a session, with the agent's reply,
// and, kept apart from those, each turn something else started: another
// session's message, a check-back, a loop, a schedule.
//
// An agent left to drive itself keeps working after it answers, and the
// answer scrolls away under the next turns. hop sees both ends of every
// turn (the agents' hooks: the prompt as it is submitted, the last words
// as the turn ends), so it keeps the pair for its person — no agent has to
// decide what deserves a page of its own. The person's own prompts are
// "from you"; what hop typed for a check-back or another session, what an
// agent typed through hop's terminal API, a session's own loop and the
// like are "from agents" — kept too, on their own tab, so a person can
// review what the agents set each other going on. The agent app's own
// notices are nobody's question and are not kept.
//
// Where the agent app says where a prompt came from (Claude's transcript
// marks a scheduled run, a peer agent's message, a task notice), the hook
// writes it beside the answer, and a turn none of whose prompts came from
// a person is never a question. The text rules below catch the rest.
//
// Pure: the daemon reads the hook files, keeps the typed-input log, and
// does the I/O.

// Kept like mail: read or not, an answer stays in the inbox until its
// person archives it. Archived ones go a month after; past a tab's limit
// the oldest go first, archived ones before read ones before unread.
const ARCHIVE_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const KEEP_MAX = { you: 2000, agents: 1000 };
// A legacy store's schedule: a long prompt (a loop's or a schedule's body,
// which its agent may reword a little each run) kept three times or more.
const SCHEDULE_MIN_RUNS = 3;
const SCHEDULE_MIN_CHARS = 200;
// How far back typed input can explain a prompt (a long paste into a busy
// agent submits late), and how long a repeated prompt reads as a loop.
const TYPED_WINDOW_MS = 15 * 60 * 1000;
const REPEAT_WINDOW_MS = 6 * 60 * 60 * 1000;
// A check-back's record says exactly what was typed, so it explains a prompt
// for longer: a busy agent takes it from its own queue when its turn ends,
// which may be hours. Only a long one: "continue" may be the person's.
const RECORD_WINDOW_MS = 24 * 60 * 60 * 1000;
const RECORD_MIN_CHARS = 40;
const TEXT_MAX = 64 * 1024;

// Claude Code and Codex put these in the user's turn themselves (Codex's
// app asks the thread for a catch-up when its person comes back).
// (and names a new task from its first prompt with a run of its own).
const INTERNAL_RE = /^\s*(Generate a concise, single-line task title of at most \d+ characters|<(task-notification|command-name|command-message|command-args|local-command-stdout|local-command-stderr|system-reminder|bash-input|bash-stdout|bash-stderr|user-prompt-submit-hook)\b|Caveat: The messages below|Write a brief catch-up for a user returning to this task|Your claude\.ai usage limit has reset)/;
// hop's sender line, the CEO's push (it writes in its person's voice), and
// Claude's own agents: a subagent's hand-back, another session's message,
// a coordinator's.
const AGENT_RE = /^\s*(\[hop message from |\[CEO\]|<agent-message\b|Another Claude session sent a message|The coordinator sent a message)/;
// A loop's run: /loop as it fires again (its agent may rewrite the prompt
// each time, so it is never the same words twice), or its sentinel.
const LOOP_RE = /^\s*(\/loop\b|<<autonomous-loop)/;
// hop's own words, tagged (lib/messages.js), and as they were before the tag.
const HOP_RE = /^\s*(\[hop\]|Continue where you left off\b|continue — hop rewound this conversation|Read the ENTIRE file \S+\/(?:handoff-from-|agy-recovery)\S*)/;
const CHECKBACK_RE = /^\s*\[hop check-back\]/;
// Any other prompt that opens with a tag, "[Fleet watch] …", is a schedule's
// or a tool's: a person rarely types one. Not a link, and not what the
// person did in a page or their agent's own marks for what they attached.
const TAG_RE = /^\s*\[([A-Za-z][^\]\n]{0,200})\](?!\()/;
const PERSONS_TAG_RE = /^(Reply on view|Button pressed on view|Image\b|Pasted\b|Request interrupted)|\bcomment\b/i;
/** The tag of a prompt that something other than its person wrote, or null. */
function tagOf(raw) {
    const m = TAG_RE.exec(raw);
    return m && !PERSONS_TAG_RE.test(m[1]) ? m[1].trim() : null;
}
// Where Claude's transcript says a prompt came from: a person, or one of
// these, which are never a person's question. Any other kind (an SDK
// driver, one no one has told hop about yet) leaves it to the text.
const HUMAN_ORIGINS = new Set(['human']);
const AUTOMATIC_ORIGINS = new Set(['scheduled', 'task-notification', 'task_notification', 'peer', 'coordinator', 'auto-continuation', 'auto_continuation', 'system']);

// Claude wraps a paste in <pasted_content id="…"> … </pasted_content id="…">,
// a long one in several pieces with one id. hop delivers by pasting, so
// its messages arrive wrapped: what counts is what is inside.
function unwrapPastes(t) {
    return String(t || '')
        .replace(/\n?<\/pasted_content(?: [^>]*)?>\n*<pasted_content(?: [^>]*)?>\n?/g, '')
        .replace(/<\/?pasted_content(?: [^>]*)?>/g, '\n');
}

const norm = (t) => String(t || '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();

function emptyStore() {
    return { version: 1, items: [] };
}

/**
 * `typedFor(session)`: the check-backs hop typed there (as describe takes
 * them), for turns filed as the person's before a rule could tell.
 */
function normalizeStore(raw, typedFor = () => []) {
    const store = emptyStore();
    if (raw && Array.isArray(raw.items)) {
        const items = raw.items.filter((a) => a && typeof a.id === 'string' && typeof a.session === 'string' && Number.isFinite(a.askedAt))
            .sort((a, b) => a.askedAt - b.askedAt);
        // Kept before hop said where a prompt came from: a schedule's long
        // prompt, kept run after run (its agent rewording it a little), is
        // nobody's question. Twice may be a person sending it again.
        const head = (a) => { const t = norm(unwrapPastes(a.question)); return t.length >= SCHEDULE_MIN_CHARS ? `${a.session}\n${t.slice(0, 80)}` : null; };
        const runs = new Map();
        for (const a of items) if (!a.from && head(a)) runs.set(head(a), (runs.get(head(a)) || 0) + 1);
        for (const a of items) {
            if (a.from === 'agents' || (a.from === 'you' && a.movedAt)) { store.items.push(a); continue; }
            if (a.from === 'you') {
                // Filed as the person's by an older rule: again by this one.
                const d = describe(a.question, { at: a.askedAt, typed: typedFor(a.session).filter((x) => x.record && !x.person) });
                if (d.from === 'agents') store.items.push({ ...a, from: 'agents', source: d.source, by: d.by || null });
                else if (d.from) store.items.push(a);
                continue;
            }
            if ((runs.get(head(a)) || 0) >= SCHEDULE_MIN_RUNS) { store.items.push({ ...a, from: 'agents', source: 'repeat', by: null }); continue; }
            // The rules say now (a loop's run, an agent's message), with the
            // session's earlier questions for the repeat rule.
            const asked = store.items.filter((x) => x.session === a.session).map((x) => ({ at: x.askedAt, text: x.question }));
            const d = describe(a.question, { at: a.askedAt, asked });
            if (d.from) store.items.push({ ...a, from: d.from, source: d.source, by: d.by || null });
        }
    }
    return store;
}

const endedAt = (a) => a.answeredAt || a.askedAt;
const tabOf = (a) => (a.from === 'agents' ? 'agents' : 'you');

/** Archived a month ago: gone. Past a tab's limit: archived first, then read, then unread, oldest first. Returns how many went. */
function prune(store, now = Date.now()) {
    const before = store.items.length;
    const kept = store.items.filter((a) => !(a.archivedAt && now - a.archivedAt > ARCHIVE_KEEP_MS));
    for (const tab of Object.keys(KEEP_MAX)) {
        const inTab = kept.filter((a) => tabOf(a) === tab);
        const over = inTab.length - KEEP_MAX[tab];
        if (over <= 0) continue;
        const rank = (a) => (a.archivedAt ? 0 : a.readAt ? 1 : 2);
        const drop = new Set(inTab.slice().sort((a, b) => rank(a) - rank(b) || endedAt(a) - endedAt(b)).slice(0, over));
        for (let i = kept.length - 1; i >= 0; i--) if (drop.has(kept[i])) kept.splice(i, 1);
    }
    store.items = kept.sort((a, b) => endedAt(a) - endedAt(b));
    return before - store.items.length;
}

/**
 * Whose prompt is this? 'person' — its person typed or sent it; anything
 * else is not the person's question: 'internal' (the agent app's own),
 * 'agent' (another session, the CEO, a subagent), 'loop' (a /loop run),
 * 'typed' (hop or an agent typed it through hop), 'repeat' (the same
 * words again: a schedule).
 *
 * typed: [{ at, text, person, source?, by? }] — what went into this
 * session's terminal through hop (deliveries mark the person's own queued
 * messages; a check-back's record says what it was and who set it);
 * asked: [{ at, text }] — this session's earlier prompts.
 */
function classify(text, ctx = {}) {
    return classifyDetail(text, ctx).kind;
}
function classifyDetail(text, { at = Date.now(), typed = [], asked = [] } = {}) {
    const raw = unwrapPastes(text);
    if (!raw.trim()) return { kind: 'internal' };
    if (INTERNAL_RE.test(raw)) return { kind: 'internal' };
    if (AGENT_RE.test(raw)) return { kind: 'agent' };
    if (LOOP_RE.test(raw)) return { kind: 'loop' };
    if (HOP_RE.test(raw)) return { kind: 'hop' };
    const t = norm(raw);
    const probe = t.slice(0, 200);
    // (A check-back's record is written once its delivery is confirmed: a
    // little after the prompt it typed.)
    const recent = typed.filter((x) => x && at - x.at <= TYPED_WINDOW_MS && x.at <= at + (x.slackMs || 5000));
    // A person's queued message (the web's "send when done", a briefing
    // reply) was typed by hop, but the words are theirs.
    const record = probe.length >= RECORD_MIN_CHARS ? typed.find((x) => x && x.record && !x.person
        && at - x.at <= RECORD_WINDOW_MS && x.at <= at + (x.slackMs || 5000) && norm(x.text).startsWith(probe)) : null;
    if (record) return { kind: 'typed', match: record };
    if (CHECKBACK_RE.test(raw)) return { kind: 'scheduled' };
    const others = recent.filter((x) => !x.person);
    const hit = () => others.find((x) => norm(x.text).includes(probe.slice(0, 60))) || null;
    const tag = tagOf(raw);
    if (tag) return hit()?.by ? { kind: 'typed', match: hit() } : { kind: 'tagged', tag };
    const mine = recent.find((x) => x.person && norm(x.text).includes(probe));
    if (mine) return { kind: 'person', match: mine };
    if (probe && norm(others.map((x) => x.text).join('')).includes(probe)) {
        return { kind: 'typed', match: hit() };
    }
    if (t.length >= 20 && asked.some((x) => x && at - x.at <= REPEAT_WINDOW_MS && x.at < at && norm(x.text) === t)) return { kind: 'repeat' };
    return { kind: 'person' };
}

// "[hop message from session "plotter" (a Claude agent, not your user)…",
// "[hop message from an agent outside hop, not your user] From pulse-bot's…"
const SENDER_RE = /^\s*\[hop message from (?:session "([^"]+)"|(an agent outside hop))[^\]]*\]\s*(?:From ([^:'\n]{1,40}?)(?:'s|:))?/;
// Preserve both parts of an external sender's address in Answers and Chat.
function partnerSender(text) {
    const m = /^\s*\[hop message from (?:session "([^"]+)" on )?([a-z0-9][a-z0-9-]{0,30})'s hop:[^\]]*\]\s*/.exec(text);
    return m ? { by: m[1] ? `${m[2]}/${m[1]}` : `${m[2]} (direct)`, length: m[0].length } : null;
}

/**
 * Where a prompt came from, for the page: { kind, from: 'you' | 'agents' |
 * null (not kept), source, by }. source: 'you', 'queued' (the person's,
 * typed by hop when the agent was free), 'message' (another session, the
 * CEO, an agent outside hop), 'scheduled' (a check-back, or the agent app's
 * own schedule), 'hop' (hop's own words), 'tagged' (it opens with a tag of
 * its own: `by`), 'loop', 'repeat', 'typed' (an agent typed it through hop),
 * or the agent app's own word ('peer', 'task-notification', …).
 */
function describe(text, ctx = {}) {
    const d = classifyDetail(text, ctx);
    const raw = unwrapPastes(text);
    if (d.kind === 'internal') return { kind: d.kind, from: null, source: null, by: null };
    if (d.kind === 'person') return { kind: d.kind, from: 'you', source: d.match ? 'queued' : 'you', by: null };
    if (d.kind === 'agent') {
        const m = SENDER_RE.exec(raw);
        const by = partnerSender(raw)?.by || (m ? (m[1] || (m[3] ? m[3].trim() : null) || 'an agent outside hop') : /^\s*\[CEO\]/.test(raw) ? 'CEO' : null);
        return { kind: d.kind, from: 'agents', source: 'message', by };
    }
    if (d.kind === 'hop') return { kind: d.kind, from: 'agents', source: 'hop', by: 'hop' };
    if (d.kind === 'tagged') return { kind: d.kind, from: 'agents', source: 'tagged', by: d.tag.length > 40 ? `${d.tag.slice(0, 39).trimEnd()}…` : d.tag };
    if (d.kind === 'typed') return { kind: d.kind, from: 'agents', source: d.match?.source || 'typed', by: d.match?.by || null };
    return { kind: d.kind, from: 'agents', source: d.kind, by: null };
}

/**
 * Did a person start any of this turn's prompts? The hook's list of where
 * they came from: true, false (all scheduled, peers, notices), or null —
 * nothing said (Codex, Antigravity, an older Claude): the text decides.
 */
function humanTurn(origins) {
    if (!Array.isArray(origins) || !origins.length) return null;
    if (origins.some((o) => HUMAN_ORIGINS.has(o))) return true;
    return origins.every((o) => AUTOMATIC_ORIGINS.has(o)) ? false : null;
}

/**
 * Unseen turn records inside a hook's `.answer` file (oldest first): when a
 * hook keeps a short `recent` ring, fast back-to-back turns that landed before
 * hop's sweep are all returned in order rather than overwritten by the latest.
 */
function unseenTurns(rec, { lastCount = null, since = 0 } = {}) {
    if (!rec || typeof rec !== 'object') return [];
    if (!Array.isArray(rec.recent) || !rec.recent.length) return [rec];
    const reset = Number.isInteger(lastCount) && Number.isInteger(rec.count) && rec.count < lastCount;
    const base = reset ? 0 : lastCount;
    const list = rec.recent.filter((r) => r && typeof r === 'object');
    let picked = Number.isInteger(base)
        ? list.filter((r) => Number.isInteger(r.count) && r.count > base)
        : list.filter((r) => { const t = Date.parse(r.at); return Number.isFinite(t) && t >= since; });
    picked = picked.slice().sort((a, b) => (a.count || 0) - (b.count || 0) || (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
    if (Number.isInteger(rec.count) && !picked.some((r) => r.count === rec.count) && (!Number.isInteger(base) || rec.count > base)) {
        const { recent: _drop, ...head } = rec;
        picked.push(head);
    }
    return picked.length ? picked : (Number.isInteger(base) ? [] : [rec]);
}

/**
 * Collapse a turn's prompt list into the single question record Answers files
 * (person's questions win over agent/hop notices in the same turn, joining
 * multiple questions from the person with a blank line).
 */
function pickTurnQuestion(prompts, { at = Date.now(), typed = [], asked = [] } = {}) {
    let q = null;
    const list = Array.isArray(prompts) ? prompts : [];
    for (const raw of list) {
        if (typeof raw !== 'string' || !raw.trim()) continue;
        const d = describe(raw, { at, typed, asked });
        if (!d.from) continue;
        const held = q && q.from === 'you';
        if (held && d.from !== 'you') continue;
        q = held ? { ...q, text: `${q.text}\n\n${raw}` } : { text: raw, at, ...d };
    }
    return q;
}

/**
 * Whether a `.prompt` file is fresh enough to explain an answer when hop
 * restarted mid-turn (and therefore holds no in-memory pending prompt): it
 * must be newer than the previous completed turn and match session/agent.
 */
function promptFallbackOk(pf, { answerAt = NaN, lastAnswerAt = 0, sessionId = null, agent = null } = {}) {
    if (!pf || typeof pf !== 'object') return false;
    const hasText = (typeof pf.text === 'string' && pf.text.trim())
        || (Array.isArray(pf.earlier) && pf.earlier.some((e) => e && typeof e.text === 'string' && e.text.trim()));
    if (!hasText) return false;
    const pat = Date.parse(pf.at);
    if (!Number.isFinite(pat) || pat <= lastAnswerAt) return false;
    if (Number.isFinite(answerAt) && pat > answerAt + 5000) return false;
    if (sessionId && pf.sessionId && pf.sessionId !== sessionId) return false;
    if (agent && pf.agent && pf.agent !== agent) return false;
    return true;
}

/** A turn ended with words: kept, unread, in the inbox. Returns the entry. */
function add(store, a, now = Date.now()) {
    const entry = {
        id: String(a.id),
        session: String(a.session),
        agent: a.agent || null,
        from: a.from === 'agents' ? 'agents' : 'you',
        source: a.source || (a.from === 'agents' ? 'typed' : 'you'),
        by: a.by || null,
        question: String(a.question || '').slice(0, 8000),
        askedAt: Number(a.askedAt),
        answer: String(a.answer || '').slice(0, TEXT_MAX),
        answeredAt: Number(a.answeredAt) || now,
        readAt: null,
        archivedAt: null
    };
    store.items = store.items.filter((x) => x.id !== entry.id);
    store.items.push(entry);
    prune(store, now);
    return entry;
}

/** Mark read: these ids, or every answer of a session, or all; `unread`: these ids, not read after all. Returns how many changed. */
function markRead(store, { ids = null, session = null, all = false, unread = false } = {}, now = Date.now()) {
    let n = 0;
    for (const a of store.items) {
        // (An archived one is done with: it is put back in the inbox first.)
        if (unread) { if (a.readAt && !a.archivedAt && ids && ids.includes(a.id)) { a.readAt = null; n++; } continue; }
        if (a.readAt) continue;
        if (all || (ids && ids.includes(a.id)) || (session && a.session === session)) { a.readAt = now; n++; }
    }
    return n;
}

/** Archive these ids (read, out of the inbox), or put them back. Returns how many changed. */
function archive(store, { ids = [], archived = true } = {}, now = Date.now()) {
    let n = 0;
    for (const a of store.items) {
        if (!ids.includes(a.id) || !!a.archivedAt === archived) continue;
        a.archivedAt = archived ? now : null;
        if (archived && !a.readAt) a.readAt = now;
        n++;
    }
    return n;
}

/** Its person says whose turn it was: move these ids to 'you' or 'agents'. Returns how many changed. */
function move(store, { ids = [], from } = {}, now = Date.now()) {
    if (from !== 'you' && from !== 'agents') return 0;
    let n = 0;
    for (const a of store.items) {
        if (!ids.includes(a.id) || tabOf(a) === from) continue;
        a.from = from;
        a.movedAt = now;
        n++;
    }
    return n;
}

/**
 * The person's own questions answered since `since`, not read yet, newest
 * last: what a notification says, so the words are cut short.
 */
function news(store, since) {
    const short = (t, n) => { const s = norm(unwrapPastes(t)); return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s; };
    return store.items.filter((a) => tabOf(a) === 'you' && !a.readAt && !a.archivedAt && a.answeredAt > since)
        .sort((a, b) => a.answeredAt - b.answeredAt)
        .map((a) => ({ id: a.id, session: a.session, question: short(a.question, 120), answer: short(a.answer, 300), answeredAt: a.answeredAt }));
}

/** Unread answers to the person's own questions, per session: { [session]: count }. */
function unreadBySession(store) {
    const out = {};
    for (const a of store.items) if (!a.readAt && !a.archivedAt && a.from !== 'agents') out[a.session] = (out[a.session] || 0) + 1;
    return out;
}

module.exports = { ARCHIVE_KEEP_MS, KEEP_MAX, TYPED_WINDOW_MS, REPEAT_WINDOW_MS, emptyStore, normalizeStore, prune, classify, describe, partnerSender, unwrapPastes, humanTurn, unseenTurns, pickTurnQuestion, promptFallbackOk, add, markRead, archive, move, news, unreadBySession };
