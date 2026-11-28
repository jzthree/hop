'use strict';
// Token use of every conversation on this machine, from the agents' own
// records: Claude Code's transcripts (<account>/projects/**/*.jsonl) and
// Codex's rollouts (<account>/sessions/**/rollout-*.jsonl). No network, no
// credentials. What hop's usage panel shows for the last day, week and
// month, by agent, by account and by session — what pellet's session
// history did (reader/session_usage.py), with hop's accounts and sessions.
//
// Pure: scripts/session-usage-index.js reads the files and keeps the index.

const crypto = require('crypto');
const path = require('path');

const DAY_MS = 86_400_000;
const WINDOW_DAYS = 30;
const PERIODS = [1, 7, 30];
const TOP_SESSIONS = 200;

// API list prices per million tokens: [input, cached input read, output].
// pellet's snapshot (reader/token_rates.py, verified 2026-09-13); these are
// estimates of what the tokens would cost on the API, not quota. A model
// not listed is unpriced (its tokens counted under `unpriced`), never guessed.
const RATES = {
    codex: {
        'gpt-6-astra': [250, 25, 1250], 'gpt-5.6-sol': [100, 10, 500],
        'gpt-5.6-terra': [50, 5, 300], 'gpt-5.6-luna': [5, 0.5, 30],
        'gpt-5.5': [125, 12.5, 750], 'gpt-5.4': [62.5, 6.25, 375],
        'gpt-5.4-mini': [18.75, 1.875, 113]
    },
    claude: {
        'claude-fable-5-1': [10, 0.25, 50], 'claude-mythos-5-1': [10, 0.25, 50],
        'claude-fable-5': [10, 1, 50], 'claude-mythos-5': [10, 1, 50],
        'claude-opus-5': [5, 0.5, 25], 'claude-opus-4-8': [5, 0.5, 25],
        'claude-opus-4-7': [5, 0.5, 25], 'claude-opus-4-6': [5, 0.5, 25],
        'claude-opus-4-5': [5, 0.5, 25], 'claude-opus-4-1': [15, 1.5, 75],
        'claude-opus-4': [15, 1.5, 75], 'claude-sonnet-5': [2, 0.2, 10],
        'claude-sonnet-4-6': [3, 0.3, 15], 'claude-sonnet-4-5': [3, 0.3, 15],
        'claude-sonnet-4': [3, 0.3, 15], 'claude-haiku-4-5': [1, 0.1, 5],
        'claude-haiku-3-5': [0.8, 0.08, 4]
    }
};

/**
 * What these tokens would cost on the API, in dollars, or null (a model
 * without a listed price, or counts that do not add up). counts: [input
 * (cache reads and writes included), output, cached (read), written].
 * Claude: `usage` gives the cache writes' lifetime (1 h writes cost twice
 * the input rate, 5 min ones 1.25×) and fast mode. Codex: `tier` fast or
 * priority costs 2.5× (2× on gpt-5.4).
 */
function estimateCost(provider, model, counts, { usage = null, tier = null } = {}) {
    const name = String(model || '').replace(/-\d{8}$/, '');
    const rates = (RATES[provider] || {})[name];
    if (!rates) return null;
    const [inp, out, cached, written] = counts;
    if (cached > inp || (provider === 'claude' && cached + written > inp)) return null;
    const [base, read, output] = rates;
    if (provider === 'codex') {
        const mult = tier === 'fast' || tier === 'priority' ? (name === 'gpt-5.4' ? 2 : 2.5) : 1;
        return ((inp - cached) * base + cached * read + out * output) * mult / 1e6;
    }
    const ttl = (usage && usage.cache_creation) || {};
    const hour = Math.min(written, Math.max(0, Number(ttl.ephemeral_1h_input_tokens) || 0));
    const mult = usage && usage.speed === 'fast' && (name === 'claude-opus-5' || name === 'claude-opus-4-8') ? 2 : 1;
    // A write with no lifetime given costs the 5 min rate.
    return ((inp - cached - written) * base + cached * read + (written - hour) * base * 1.25 + hour * base * 2 + out * output) * mult / 1e6;
}

const num = (v) => (Number.isInteger(v) && v >= 0 && v < 1e15 ? v : 0);
const toMs = (iso) => { const t = typeof iso === 'string' ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : null; };

/**
 * One Claude transcript record → an event, or null. Each assistant message
 * carries its usage; Claude Code writes a message's content blocks as
 * several records with the same message id (the index keeps the largest
 * counts). A subagent's records are real spend and count, under the main
 * session's id (their sessionId field). `fallback` names the session when
 * a record has none (the file's name).
 */
function claudeEvent(obj, fallback = {}) {
    if (!obj || obj.type !== 'assistant') return null;
    const message = obj.message || {};
    const u = message.usage;
    if (!message.id || !u || typeof u !== 'object') return null;
    const ts = toMs(obj.timestamp);
    if (ts === null) return null;
    const cached = num(u.cache_read_input_tokens);
    const written = num(u.cache_creation_input_tokens);
    const counts = [num(u.input_tokens) + cached + written, num(u.output_tokens), cached, written];
    if (!counts.some(Boolean)) return null;
    const model = message.model || 'unknown';
    return {
        id: `claude:${message.id}`, provider: 'claude',
        session: obj.sessionId || obj.session_id || fallback.session || null,
        cwd: obj.cwd || fallback.cwd || null, ts, model,
        input: counts[0], output: counts[1], cached, written,
        cost: estimateCost('claude', model, counts, { usage: u })
    };
}

const CODEX_KEYS = ['input_tokens', 'output_tokens', 'cached_input_tokens', 'cache_write_input_tokens'];

/**
 * One Codex rollout record → an event, or null, carrying `state` (the
 * file's thread id, folder, model and last cumulative total) from record
 * to record — and from run to run, so a file read on from where it was
 * left counts as if read whole. token_count records repeat the same
 * cumulative total often (a quota update): those are no new tokens. The
 * delta is against the last total in this file; with none (the start of a
 * read past the window), or a total that went backwards, the record's own
 * last_token_usage. Codex input already includes its cache reads.
 */
function codexEvent(obj, state) {
    if (!obj || typeof obj !== 'object') return null;
    const payload = obj.payload || {};
    if (obj.type === 'session_meta') {
        state.session = payload.id || payload.session_id || state.session || null;
        if (payload.cwd) state.cwd = payload.cwd;
        return null;
    }
    if (obj.type === 'turn_context') {
        if (payload.model) state.model = payload.model;
        state.tier = payload.service_tier || null;
        if (payload.cwd) state.cwd = payload.cwd;
        return null;
    }
    if (obj.type !== 'event_msg' || payload.type !== 'token_count') return null;
    const ts = toMs(obj.timestamp);
    if (ts === null) return null;
    const info = payload.info || {};
    const total = info.total_token_usage, last = info.last_token_usage;
    if (!total || typeof total !== 'object' || !last || typeof last !== 'object') return null;
    const current = CODEX_KEYS.map((k) => num(total[k]));
    const previous = Array.isArray(state.total) ? state.total : null;
    state.total = current;
    if (previous && current.every((v, i) => v === previous[i])) return null;
    const counts = !previous || current.some((v, i) => v < previous[i])
        ? CODEX_KEYS.map((k) => num(last[k]))
        : current.map((v, i) => v - previous[i]);
    if (!counts.some(Boolean)) return null;
    const model = state.model || 'unknown';
    // The same record in a copy of the rollout is the same event.
    const id = crypto.createHash('sha256').update(JSON.stringify([obj.timestamp, current, CODEX_KEYS.map((k) => num(last[k]))])).digest('hex');
    return {
        id: `codex:${id}`, provider: 'codex', session: state.session || null, cwd: state.cwd || null, ts, model,
        input: counts[0], output: counts[1], cached: counts[2], written: counts[3],
        cost: estimateCost('codex', model, counts, { tier: state.tier })
    };
}

/**
 * Which copy of a conversation an event belongs to. hop copies a
 * conversation's file into the new account's folder when it moves a
 * session, so what ran before the move is in both: an event goes to the
 * copy made most recently at or before it (`born`: the file's creation
 * time), else the oldest copy. True when `cand` is the better home than
 * `cur` for an event at `ts`.
 * (A move back into a folder that still had the old file overwrites it in
 * place, keeping its old creation time: what runs after that is put on
 * the later copy. Rare; accepted.)
 */
function betterCopy(cur, cand, ts) {
    const ok = (b) => Number.isFinite(b) && b <= ts;
    if (ok(cand.born) && (!ok(cur.born) || cand.born > cur.born)) return true;
    if (!ok(cand.born) && !ok(cur.born) && cand.born < cur.born) return true;
    return false;
}

const blank = () => ({ input: 0, output: 0, cached: 0, written: 0, cost: 0, unpriced: 0 });
function addTo(acc, e) {
    acc.input += e.input; acc.output += e.output; acc.cached += e.cached; acc.written += e.written;
    if (e.cost === null || e.cost === undefined) acc.unpriced += e.input + e.output;
    else acc.cost += e.cost;
}
const round = (acc) => ({ ...acc, cost: Math.round(acc.cost * 100) / 100 });

/**
 * The last day, week and month. events: [{ provider, session, dir, cwd,
 * ts, input, output, cached, written, model, cost }]. opts.sessions maps
 * `${provider}:${conversation id}` to the hop session it ran in
 * ({ internalName, name }); opts.pending/errors/scanned are the index's
 * word on how complete it is.
 */
function report(events, now = Date.now(), opts = {}) {
    const sessionsMap = opts.sessions || new Map();
    const lookup = (k) => (sessionsMap instanceof Map ? sessionsMap.get(k) : sessionsMap[k]) || null;
    const periods = PERIODS.map((days) => {
        const from = now - days * DAY_MS;
        const totals = new Map(), accounts = new Map(), sessions = new Map();
        for (const e of events) {
            if (!e || e.ts < from || e.ts > now + 60_000) continue;
            const sid = `${e.provider}:${e.session || '?'}`;
            if (!totals.has(e.provider)) totals.set(e.provider, { provider: e.provider, ids: new Set(), ...blank() });
            const t = totals.get(e.provider); addTo(t, e); t.ids.add(sid);
            const ak = `${e.provider}\n${e.dir || ''}`;
            if (!accounts.has(ak)) accounts.set(ak, { provider: e.provider, dir: e.dir || null, ids: new Set(), ...blank() });
            const a = accounts.get(ak); addTo(a, e); a.ids.add(sid);
            if (!sessions.has(sid)) sessions.set(sid, { provider: e.provider, id: e.session || null, dir: e.dir || null, cwd: e.cwd || null, lastActive: 0, models: new Set(), ...blank() });
            const s = sessions.get(sid); addTo(s, e);
            s.models.add(e.model);
            // Named by where it ran last: the account and folder it is on now.
            if (e.ts >= s.lastActive) { s.lastActive = e.ts; if (e.dir) s.dir = e.dir; if (e.cwd) s.cwd = e.cwd; }
        }
        const tokens = (x) => x.input + x.output;
        // By tokens: the newest models often have no listed price, so a
        // ranking by dollars buried them. Every hop session is listed; the
        // largest runs outside hop (`codex exec`, the apps) fill the rest,
        // and all of those are summed apart.
        const list = [...sessions.values()]
            .sort((a, b) => tokens(b) - tokens(a) || b.cost - a.cost || String(a.id).localeCompare(String(b.id)));
        const top = opts.top || TOP_SESSIONS;
        const inHop = (s) => !!lookup(`${s.provider}:${s.id}`);
        const hopRows = list.filter(inHop);
        const others = list.filter((s) => !inHop(s));
        const shown = [...hopRows, ...others.slice(0, Math.max(0, top - hopRows.length))]
            .sort((a, b) => tokens(b) - tokens(a) || String(a.id).localeCompare(String(b.id)));
        const outside = blank();
        for (const s of others) for (const k of Object.keys(outside)) outside[k] += s[k] || 0;
        return {
            days,
            totals: [...totals.values()].map(({ ids, ...t }) => ({ ...round(t), sessions: ids.size })),
            accounts: [...accounts.values()].sort((a, b) => tokens(b) - tokens(a) || b.cost - a.cost).map(({ ids, ...a }) => ({ ...round(a), sessions: ids.size })),
            sessionCount: sessions.size,
            outside: { ...round(outside), sessions: others.length },
            sessions: shown.map((s) => {
                const hop = lookup(`${s.provider}:${s.id}`);
                return {
                    ...round(s), models: [...s.models].sort(),
                    project: s.cwd ? path.basename(s.cwd) : null,
                    ...(hop ? { hopSession: { internalName: hop.internalName, name: hop.name || hop.internalName } } : {})
                };
            })
        };
    });
    return {
        checked: now,
        pending: opts.pending || 0,
        errors: opts.errors || 0,
        ...(opts.scanned ? { scanned: opts.scanned } : {}),
        periods
    };
}

module.exports = { DAY_MS, WINDOW_DAYS, PERIODS, RATES, estimateCost, claudeEvent, codexEvent, betterCopy, report };
