'use strict';
// Seeing a session on another person's hop, where its person allowed it ("can
// view", off until they say so, per session and partner): its terminal as it
// moves, its conversation, published pages, calendar and pulse stories, as
// they see them. Read-only: nothing here types, sends or changes anything,
// but the terminal's size, which a watcher's window has a say in as any other
// window has (lib/partner-seats.js).
//
// answer(): the owner's hop, asked. createReader(): the other hop, asking;
// what it is told is another person's and is cut to size and plain types.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const WHATS = ['screen', 'chat', 'views', 'page', 'calendar', 'pulse'];
const CHUNK = 2 * 1024 * 1024;
const MAX_PAGE = 60 * 1024 * 1024;
const MAX_ITEMS = 1000;
const MAX_SCREEN = 4 * 1024 * 1024;
// How far back a partner may ask a terminal to go: what a session keeps of it.
const MAX_LINES = 1000;
const HOLD_MS = 8000; // how long a watcher's question waits for something new
const LOOK_MS = 300;
const MAX_WAITING = 8; // per partner
const MAX_VIEWS = 300;
const MAX_WORDS = 20_000;
const CACHE_MAX = 400 * 1024 * 1024;
const fail = (status, message) => Object.assign(new Error(message), { status });
const leadingTurn = (v) => ['agent', 'waiting', 'interrupted'].includes(v) ? { turnStart: v } : {};

// What looks like a key, a token or a password is hidden. (A net, not a
// promise: said so where viewing is turned on.)
const SECRETS = [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]{0,8000}?-----END [A-Z ]*PRIVATE KEY-----|[\s\S]{0,4000})/g,
    /\b(?:sk|pk|rk)[-_](?:[A-Za-z0-9]+[-_])*[A-Za-z0-9_-]{16,}/g,
    /\b(?:gh[pousr]_|github_pat_|glpat-|xox[abprs]-|hf_|npm_|hopi_|AIza|xapp-|ya29\.|whsec_|dop_v1_|AGE-SECRET-KEY-)[A-Za-z0-9_-]{16,}/g,
    /\bA[KS]IA[0-9A-Z]{16}\b/g,
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g
];
const VALUE = `[^\\s"'\`,;\\x00-\\x1f]`;
// (A digit within 200 characters: looking to the end each time takes time that grows with the square of the text.)
const NAMED = new RegExp(`((?:pass(?:word|wd|phrase)["']?\\s*[:=]|(?:secret|token|(?:api|access|secret|private)[-_ ]?key|authorization|cookie|credentials?)["']?\\s*[:=](?=\\s*(?:bearer\\s+|basic\\s+)?["']?${VALUE}{0,200}\\d)|--(?:pass(?:word|wd|phrase)|secret|token|api-?key)(?=\\s)|\\bbearer(?=\\s+${VALUE}{0,200}\\d))\\s*(?:bearer\\s+|basic\\s+)?["']?)(${VALUE}{8,})`, 'gi');
const IN_URL = /(:\/\/[^\s\/:@'"]{0,100}:)([^\s\/@'"]{3,200})(?=@)/g; // https://user:password@host
const hide = (s, by) => SECRETS.reduce((t, re) => t.replace(re, by), s).replace(IN_URL, (m, a, v) => a + by(v)).replace(NAMED, (m, a, v) => a + by(v));
const mask = (s) => hide(String(s ?? ''), () => '[hidden]');
/** On a screen every character keeps its place, and the terminal's own codes stay whole. */
const CODE = /(\x1b\[[0-9;:?]*[ -/]*[@-~])/;
const dots = (m) => (/^-----BEGIN/.test(m) ? m.split(CODE).map((x, i) => (i % 2 ? x : x.replace(/[A-Za-z0-9+/=]{16,}/g, (y) => '•'.repeat(y.length)))).join('') : '•'.repeat(m.length));
// Once across the codes, once between them: "\x1b[31msk-…" has no word edge before the key.
const maskScreen = (s) => hide(String(s ?? ''), dots).split(CODE).map((x, i) => (i % 2 ? x : hide(x, dots))).join('');
const words = (s, n = MAX_WORDS) => { const t = mask(s); return t.length > n ? `${t.slice(0, n)}\n…` : t; };
const deep = (v) => (typeof v === 'string' ? words(v) : Array.isArray(v) ? v.map(deep) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => {
    // {"password": "…"}: the name is outside the words.
    const named = typeof x === 'string' ? mask(`${k}=${x}`) : null;
    return [k, named !== null && named === `${k}=[hidden]` ? '[hidden]' : deep(x)];
})) : v);

/** A conversation's item with its secrets hidden, and only this session's own pages linked. */
function chatItem(it, session) {
    const { views, ...rest } = it;
    const own = (views || []).filter((v) => v && v.session === session).map((v) => ({ name: String(v.name) }));
    return { ...deep(rest), id: String(it.id), at: Number(it.at) || 0, ...(own.length ? { views: own } : {}) };
}
// A key can begin in what was already sent, or before where the asker says it
// is: what is new is hidden with this much of what came before it in view.
const BEFORE = 9000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const waiting = new Map(); // partner → questions being held

/** The terminal: a whole screen first, then what was printed since, as it comes. */
async function screenOf({ screen, output, allowed }, partner, session, input) {
    // History is asked for, never sent unasked: a tile wants the screen alone.
    const asked = Math.floor(Number(input.lines));
    const lines = input.lines === undefined || input.lines === null || !Number.isFinite(asked) ? undefined : Math.max(0, Math.min(MAX_LINES, asked));
    const whole = async () => {
        let s = await screen(session, lines);
        // More than the other side reads is cut at its end, which is the screen: send that without the history.
        if (lines !== undefined && s && typeof s.data === 'string' && s.data.length > MAX_SCREEN) s = await screen(session);
        return s && typeof s.data === 'string' ? { reset: true, data: maskScreen(s.data), offset: s.offset, cols: s.cols, rows: s.rows } : { off: true };
    };
    const since = Math.floor(Number(input.since));
    if (!Number.isFinite(since) || since < 0 || input.since === null) return whole();
    const n = waiting.get(partner) || 0;
    const until = Date.now() + (n < MAX_WAITING ? HOLD_MS : 0);
    waiting.set(partner, n + 1);
    try {
        for (;;) {
            const o = await output(session, Math.max(0, since - BEFORE));
            if (!o) return { off: true };
            const fresh = o.offset - since;
            if (o.reset || fresh < 0 || o.cols !== input.cols || o.rows !== input.rows) return whole();
            if (fresh && o.data) return { data: maskScreen(o.data).slice(-fresh), offset: o.offset, cols: o.cols, rows: o.rows };
            if (Date.now() >= until) return { data: '', offset: o.offset, cols: o.cols, rows: o.rows };
            await wait(LOOK_MS);
            // Taken back while it waited: nothing more is said.
            if (!allowed()) return null;
        }
    } finally { waiting.set(partner, waiting.get(partner) - 1); }
}

/**
 * The owner's side. `find(partner, name)`: the internal name of a session that
 * partner may view, or null. The rest read this hop: screen(session),
 * output(session, since), chat(session, limit),
 * views(session) → [{ name, title, mtime, bytes, file }], calendar(session),
 * pulse(session).
 */
async function answer({ find, sit = async () => {}, screen, output, chat, views, calendar, pulse, log = () => {} }, partner, input) {
    const asked = String((input && input.session) || '');
    const session = find(partner, asked);
    // The same words whether it is not shared, not viewable, or not there.
    const closed = { status: 403, body: { error: 'That session is not open for you to view' } };
    if (!session) return closed;
    const what = String(input.what || '');
    if (!WHATS.includes(what)) return { status: 400, body: { error: 'Not something a partner can view' } };
    const ok = (body) => ({ status: 200, body: { ok: true, ...body } });
    if (what === 'screen') {
        if (input.since === undefined || input.since === null) log(`[partner] ${partner} is viewing ${session}`);
        if (input.fit && typeof input.fit === 'object') await sit(partner, session, input.fit);
        const d = await screenOf({ screen, output, allowed: () => find(partner, asked) === session }, partner, session, input);
        return d ? ok(d) : closed;
    }
    if (what === 'chat') {
        const d = await chat(session, Math.max(1, Math.min(MAX_ITEMS, Math.floor(Number(input.limit)) || 160)));
        const body = {
            agent: d.agent || null, model: d.model || null, phase: d.phase || null, asking: !!d.asking,
            found: !!d.transcriptFound, more: !!d.hasMore, total: Number(d.totalItems) || 0, ...leadingTurn(d.turnStart),
            items: (d.items || []).map((x) => chatItem(x, session))
        };
        const rev = crypto.createHash('sha256').update(JSON.stringify(body)).digest('base64url').slice(0, 22);
        return ok(input.rev === rev ? { rev, unchanged: true } : { rev, ...body });
    }
    if (what === 'calendar') return ok({ items: (await calendar(session)).slice(0, 200).map((c) => ({ ...c, message: words(c.message, 2000) })) });
    if (what === 'pulse') return ok({ items: (await pulse(session)).slice(0, 60).map((c) => ({ ...c, title: words(c.title, 300), body: words(c.body, 8000) })) });
    const list = await views(session);
    if (what === 'views') return ok({ items: list.slice(0, MAX_VIEWS).map(({ name, title, mtime, bytes }) => ({ name, title: words(title || name, 300), mtime, bytes })) });
    // A page, in parts. Only one of the published ones, by its listed name.
    const v = list.find((x) => x.name === input.name);
    if (!v) return { status: 404, body: { error: 'That page is no longer published' } };
    const fd = fs.openSync(v.file, 'r');
    try {
        const st = fs.fstatSync(fd);
        if (!st.isFile()) return { status: 404, body: { error: 'That page is no longer published' } };
        if (st.size > MAX_PAGE) return { status: 413, body: { error: `Too large to view from here (${Math.round(st.size / 1048576)} MB)` } };
        const stamp = `${st.size}-${Math.round(st.mtimeMs)}`;
        const from = Math.max(0, Math.floor(Number(input.from) || 0));
        if (from === 0) log(`[partner] ${partner} opened a view of ${session}: ${v.name}`);
        if (input.have === stamp) return ok({ stamp, size: st.size, unchanged: true });
        const buf = Buffer.alloc(Math.max(0, Math.min(CHUNK, st.size - from)));
        const n = buf.length ? fs.readSync(fd, buf, 0, buf.length, from) : 0;
        return ok({ stamp, size: st.size, from, data: buf.subarray(0, n).toString('base64') });
    } finally { fs.closeSync(fd); }
}

// ---- the other side ----
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
const num = (v) => (Number.isFinite(v) ? v : 0);
const list = (d) => (Array.isArray(d && d.items) ? d.items : []).filter((x) => x && typeof x === 'object');
const item = (x, id) => {
    const base = { id: str(x.id, 200), at: num(x.at) };
    const views = (Array.isArray(x.views) ? x.views : []).slice(0, 20).filter((v) => v && str(v.name, 300)).map((v) => ({ session: id, name: str(v.name, 300), href: '' }));
    const more = views.length ? { views } : {};
    const took = num(x.durationMs) > 0 ? { durationMs: x.durationMs } : {};
    const long = MAX_WORDS + 10;
    if (x.kind === 'user') return [{ ...base, kind: 'user', text: str(x.text, long), ...(['you', 'agent', 'checkback', 'loop'].includes(x.origin) ? { origin: x.origin } : {}), ...(x.by ? { by: str(x.by, 100) } : {}) }];
    if (x.kind === 'thinking') return [{ ...base, kind: 'thinking', text: str(x.text, long), ...took }];
    if (x.kind === 'assistant') return [{ ...base, kind: 'assistant', markdown: str(x.markdown, long), ...(x.progress === true ? { progress: true } : {}), ...more }];
    if (x.kind === 'tool') return [{
        ...base, kind: 'tool', name: str(x.name, 100), label: str(x.label, 300), status: ['running', 'error'].includes(x.status) ? x.status : 'done',
        ...(['read', 'edit', 'exec', 'search'].includes(x.category) ? { category: x.category } : {}), ...took,
        ...(x.input && ['string', 'object'].includes(typeof x.input) ? { input: x.input } : {}), ...(typeof x.output === 'string' ? { output: str(x.output, long) } : {}),
        ...(x.diff && typeof x.diff === 'object' ? { diff: { path: str(x.diff.path, 1000), patch: str(x.diff.patch, long) } } : {}), ...more
    }];
    return [];
};
const CLEAN = {
    screen: (d) => {
        const size = (v, max) => Math.max(2, Math.min(max, Math.floor(num(v)) || 2));
        return d.off === true ? { off: true } : { reset: d.reset === true, data: str(d.data, MAX_SCREEN), offset: num(d.offset), cols: size(d.cols, 1000), rows: size(d.rows, 500) };
    },
    // As /api/sessions/chat answers for a session of this hop, so the same page reads it.
    chat: (d, id) => (d.unchanged === true ? { ok: true, rev: str(d.rev, 40), unchanged: true } : {
        ok: true, session: id, displayName: id, rev: str(d.rev, 40), agent: str(d.agent, 20) || null, model: str(d.model, 60) || null,
        phase: d.phase === 'working' ? 'working' : null, transcriptFound: d.found === true, hasMore: d.more === true, totalItems: num(d.total),
        pendingAsk: d.asking === true ? { reason: '', at: 0 } : null, ...leadingTurn(d.turnStart),
        items: list(d).slice(-MAX_ITEMS).flatMap((x) => item(x, id))
    }),
    views: (d) => ({ items: list(d).slice(0, MAX_VIEWS).filter((x) => str(x.name, 300)).map((x) => ({ name: str(x.name, 300), title: str(x.title, 310) || str(x.name, 300), mtime: num(x.mtime), bytes: num(x.bytes) })) }),
    calendar: (d) => ({ items: list(d).slice(0, 200).map((x) => ({ id: str(x.id, 100), when: str(x.when, 200), at: num(x.at) || null, message: str(x.message, 2010) })) }),
    pulse: (d) => ({ items: list(d).slice(0, 60).map((x) => ({ date: str(x.date, 20), title: str(x.title, 310), body: str(x.body, 8010) })) })
};

/** `call(partner, body)` → { status, body }; `dir`: where opened pages are kept. */
function createReader({ call, dir }) {
    const ask = async (partner, body) => {
        const r = await call(partner, body);
        if (r.status === 404 && /partner can ask/.test(String(r.body && r.body.error))) throw fail(409, 'Their hop needs an update before you can view sessions');
        if (r.status !== 200 || !r.body || typeof r.body !== 'object') throw fail(r.status === 200 ? 502 : r.status || 502, str(r.body && r.body.error, 200) || 'Their hop did not answer');
        return r.body;
    };
    const folder = (partner, session) => path.join(dir, partner, crypto.createHash('sha256').update(session).digest('hex').slice(0, 24));
    const trim = () => {
        const all = [];
        const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { const s = fs.statSync(p); all.push([p, s.size, s.atimeMs]); } } };
        try { walk(dir); } catch (e) { return; }
        let total = all.reduce((n, x) => n + x[1], 0);
        for (const [p, size] of all.sort((a, b) => a[2] - b[2])) { if (total <= CACHE_MAX) break; fs.rmSync(p, { force: true }); total -= size; }
    };
    return {
        /** `more`: { since, cols, rows, lines, fit } for the screen, { rev, limit } for the conversation. */
        async read(partner, session, what, more = {}) {
            if (!Object.hasOwn(CLEAN, what)) throw fail(400, 'Not something to view');
            return CLEAN[what](await ask(partner, { ...more, session, what }), `${partner}/${session}`);
        },
        /** One published page as a file here. Their hop is asked every time: a kept copy opens only while it is still allowed. */
        async page(partner, session, name) {
            const home = folder(partner, session);
            const ext = /\.[A-Za-z0-9]{1,8}$/.exec(name)?.[0].toLowerCase() || '';
            const file = path.join(home, crypto.createHash('sha256').update(name).digest('hex').slice(0, 32) + ext);
            let have = null;
            try { if (fs.existsSync(file)) have = fs.readFileSync(`${file}.stamp`, 'utf8'); } catch (e) { /* read again */ }
            let first;
            try { first = await ask(partner, { session, what: 'page', name, ...(have ? { have } : {}) }); } catch (e) {
                if (e.status === 403) fs.rmSync(home, { recursive: true, force: true });
                else if (e.status === 404) for (const f of [file, `${file}.stamp`]) fs.rmSync(f, { force: true });
                throw e;
            }
            if (first.unchanged === true && have && first.stamp === have) return file;
            const size = num(first.size), stamp = str(first.stamp, 60);
            if (size > MAX_PAGE || size < 0) throw fail(413, 'Too large to view from here');
            const parts = [];
            let got = 0;
            for (let d = first; ; d = await ask(partner, { session, what: 'page', name, from: got })) {
                const b = Buffer.from(str(d.data, CHUNK * 2), 'base64');
                if (d.stamp !== stamp) throw fail(409, 'The page changed while it was being read. Open it again');
                // Every part is whole: one of a few bytes each would be asked for without end.
                if (b.length !== Math.min(CHUNK, size - got)) throw fail(502, 'Their hop sent something else than the page');
                parts.push(b); got += b.length;
                if (got >= size) break;
            }
            fs.mkdirSync(home, { recursive: true, mode: 0o700 });
            const tmp = `${file}.tmp-${crypto.randomBytes(4).toString('hex')}`;
            fs.writeFileSync(tmp, Buffer.concat(parts), { mode: 0o600 });
            fs.renameSync(tmp, file);
            fs.writeFileSync(`${file}.stamp`, stamp, { mode: 0o600 });
            trim();
            return file;
        },
        forget(partner) { fs.rmSync(path.join(dir, partner), { recursive: true, force: true }); }
    };
}

/** Pulse stories about one session: those whose follow-up is that session's. */
function pulseFor(feed, session) {
    const out = [];
    for (const p of [...(feed?.pulses || []), ...(feed?.history || [])]) {
        const mine = new Set((p?.actions || []).filter((a) => a && a.target_internal_name === session).map((a) => a.id));
        for (const s of p?.sections || []) if (s && s.id && mine.has(s.id)) out.push({ date: String(p.date || ''), title: String(s.title || ''), body: String(s.body || '') });
    }
    return out.sort((a, b) => b.date.localeCompare(a.date));
}

/** What is coming up for a session, without the commands and paths it waits on. */
function calendarFor(items, session, automations = [], now = Date.now()) {
    const min = (ms) => Math.max(1, Math.round(ms / 60_000));
    return items.filter((c) => c.session === session && c.status === 'pending' && !c.queued).map((c) => {
        const t = c.trigger || {};
        const at = t.kind === 'at' ? t.at : t.kind === 'every' ? t.next : null;
        const when = t.kind === 'every' ? `every ${min(t.everyMs)} min` : t.kind === 'idle' ? 'when it is idle' : t.kind === 'file' ? 'when a file changes' : t.kind === 'cmd' ? 'when a check passes' : '';
        return { id: String(c.id), when, at: at || null, message: String(c.message || '') };
    }).concat(automations.map((a) => ({ id: String(a.id || a.name || ''), when: 'Codex automation', at: Number(a.next || a.nextRunAt) || null, message: String(a.name || a.prompt || '') })))
        .sort((a, b) => (a.at || Infinity) - (b.at || Infinity) || 0);
}

module.exports = { answer, createReader, mask, maskScreen, pulseFor, calendarFor, WHATS, CHUNK, MAX_PAGE };
