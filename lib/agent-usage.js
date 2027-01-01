'use strict';
// How much of an account's limits is used, as each agent's own CLI reports
// it, and what to do when a session stops at one.
//
//   Claude Code   the `get_usage` control request of a headless `claude -p`
//                 (no prompt is sent: nothing is spent)
//   Codex         `account/rateLimits/read` on a private `codex app-server`
//   Antigravity   `agy -p "/quota" --output-format json`
//
// Each answers in about a second. Their replies differ; here they become one
// shape — { plan, meters: [{ id, label, window, percent, resetsAt, model,
// models }] } — that the Accounts page draws and the rotation reads. Pure:
// the daemon runs the CLIs and hands the replies in.

/** A time as ms: ISO text, epoch seconds or epoch ms. Null when there is none. */
function toMs(t) {
    if (t === null || t === undefined || t === '') return null;
    if (typeof t === 'number') return Number.isFinite(t) && t > 0 ? (t < 1e11 ? t * 1000 : t) : null;
    const n = Date.parse(String(t));
    return Number.isFinite(n) ? n : null;
}
const percentOf = (n) => (Number.isFinite(Number(n)) ? Math.max(0, Math.round(Number(n) * 10) / 10) : 0);

const WINDOW_LABEL = { '5h': '5-hour', week: 'Week' };
const meter = (id, window, percent, resetsAt, extra = {}) => ({
    id, window, label: extra.label || WINDOW_LABEL[window] || window,
    percent: percentOf(percent), resetsAt: toMs(resetsAt),
    model: extra.model || null, models: extra.models || null,
    ...(extra.idle ? { idle: true } : {})
});

function creditNumber(value) {
    if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

// Claude returns amounts in minor units, either directly or as a money/credits
// pair. A monthly limit is a spending ceiling even if the balance is absent.
function claudeAmount(amount, unit = amount?.currency) {
    if (!amount) return null;
    if (amount.money || amount.credits) return claudeAmount(amount.money) || claudeAmount(amount.credits, 'credits');
    const minor = creditNumber(amount.amount_minor);
    const places = creditNumber(amount.exponent);
    if (!Number.isSafeInteger(minor) || !Number.isInteger(places) || places < 0 || places > 9 ||
        typeof unit !== 'string' || !/^(?:[a-z]{3}|credits)$/i.test(unit)) return null;
    return { value: minor / 10 ** places, unit: unit === 'credits' ? unit : unit.toUpperCase() };
}

function claudeSpend({ spend, extra_usage: extra }) {
    if (!spend && !extra) return null;
    const legacy = (amount_minor) => claudeAmount({ amount_minor, currency: extra?.currency, exponent: extra?.decimal_places });
    const balance = claudeAmount(spend?.balance);
    const canPay = extra?.credits_can_pay === 'yes' ? true : extra?.credits_can_pay === 'no' ? false : null;
    const empty = (extra?.disabled_reason || spend?.disabled_reason) === 'out_of_credits';
    const enabled = extra?.is_enabled ?? spend?.enabled;
    if (!enabled && !balance && !empty && canPay === null && !extra?.credits_ever_enabled) return null;
    return {
        enabled: enabled === true, reached: extra?.spend_limit_reached === true, canPay, empty, balance,
        used: claudeAmount(spend?.used) || claudeAmount(spend?.spent) || legacy(extra?.used_credits),
        limit: claudeAmount(spend?.limit) || claudeAmount(spend?.cap) || legacy(extra?.monthly_limit)
    };
}

// A balance read by the user from Claude Settings is useful only against
// the same login, organization, unit and month's spending counter.
function creditReference(account, value, now = Date.now()) {
    const { login, usageAt, usage } = account || {};
    const s = usage?.spend;
    if (!login?.loggedIn || !login.email || !login.org || !usageAt || now - usageAt > 5 * 60_000 ||
        !s?.used || s.balance || s.empty || s.canPay !== true || !s.enabled ||
        !Number.isFinite(value) || value <= 0 || value > Number.MAX_SAFE_INTEGER / 100) return null;
    return { email: login.email, org: login.org, at: usageAt, used: s.used, value };
}

function estimatedBalance(account, ref, now = Date.now()) {
    if (!ref) return null;
    const reading = creditReference(account, ref.value, now);
    if (!reading || reading.email !== ref.email || reading.org !== ref.org || reading.at < ref.at ||
        reading.used.unit !== ref.used?.unit || reading.used.value < ref.used.value ||
        new Date(ref.at).toISOString().slice(0, 7) !== new Date(now).toISOString().slice(0, 7)) return null;
    const value = Number((ref.value - (reading.used.value - ref.used.value)).toFixed(9));
    // If Claude can still pay, a negative or zero estimate is no longer reliable.
    return value > 0 ? { value, unit: reading.used.unit, asOf: ref.at } : null;
}

/** Claude Code: the `response` of a successful `get_usage` control reply. */
function parseClaudeUsage(resp) {
    if (!resp || typeof resp !== 'object') return null;
    const rl = resp.rate_limits && typeof resp.rate_limits === 'object' ? resp.rate_limits : null;
    const out = { plan: resp.subscription_type || null, available: resp.rate_limits_available === true && !!rl, meters: [], extra: null };
    // These plans always have limits: a reply without them is Claude Code
    // failing to fetch them, not an account that has none. Read as "no
    // limits", it replaced the last good reading and hid a used-up week.
    if (!rl && /^(?:pro|max|ultra|team)$/i.test(out.plan || '')) return null;
    if (!rl) return out;
    if (Array.isArray(rl.limits)) {
        for (const row of rl.limits) {
            if (!row || typeof row !== 'object') continue;
            const name = row.scope?.model?.display_name || row.scope?.surface?.display_name || null;
            if (row.kind === 'session') out.meters.push(meter('session', '5h', row.percent, row.resets_at));
            else if (row.kind === 'weekly_all') out.meters.push(meter('week', 'week', row.percent, row.resets_at));
            else if (row.kind === 'weekly_scoped') out.meters.push(meter(`week:${name || 'scoped'}`, 'week', row.percent, row.resets_at, { label: `${name || 'Scoped'} week`, model: name || 'scoped' }));
            // A meter this hop has never heard of still counts: by its group.
            else out.meters.push(meter(String(row.kind || 'limit'), row.group === 'session' ? '5h' : 'week', row.percent, row.resets_at, { label: name ? `${name} ${row.group || ''}`.trim() : String(row.kind || 'limit').replace(/_/g, ' '), model: name }));
        }
    } else {
        // A server that predates the rows: the named windows.
        const legacy = [['five_hour', 'session', '5h', null], ['seven_day', 'week', 'week', null], ['seven_day_opus', 'week:Opus', 'week', 'Opus'], ['seven_day_sonnet', 'week:Sonnet', 'week', 'Sonnet']];
        for (const [key, id, window, model] of legacy) {
            const w = rl[key];
            if (w && typeof w === 'object') out.meters.push(meter(id, window, w.utilization, w.resets_at, model ? { label: `${model} week`, model } : {}));
        }
    }
    // No 5-hour row means no window is open: nothing used in it yet.
    if (out.available && !out.meters.some((m) => m.id === 'session')) out.meters.unshift(meter('session', '5h', 0, null, { idle: true }));
    const order = (m) => (m.id === 'session' ? 0 : m.id === 'week' ? 1 : 2);
    out.meters.sort((a, b) => order(a) - order(b));
    if (rl.extra_usage && rl.extra_usage.is_enabled === true) out.extra = { enabled: true, reached: rl.extra_usage.spend_limit_reached === true };
    // Keep reporting independent of extra, which drives the account rotation.
    const spend = claudeSpend(rl);
    if (spend) out.spend = spend;
    return out;
}

/** Codex: the results of `account/read` and `account/rateLimits/read`. */
function parseCodexUsage(account, limits) {
    if (!limits || typeof limits !== 'object') return null;
    const snapshots = limits.rateLimitsByLimitId && typeof limits.rateLimitsByLimitId === 'object'
        ? Object.values(limits.rateLimitsByLimitId)
        : (limits.rateLimits ? [limits.rateLimits] : []);
    const rc = limits.rateLimitResetCredits && typeof limits.rateLimitResetCredits === 'object' ? limits.rateLimitResetCredits : null;
    const out = {
        plan: account?.account?.planType || snapshots.find((s) => s?.planType)?.planType || null,
        email: account?.account?.email || null,
        available: snapshots.length > 0, meters: [], reached: null,
        // Banked "full resets": each one empties the account's limits once.
        resets: Number.isFinite(Number(rc?.availableCount)) && rc.availableCount !== null ? Number(rc.availableCount) : null,
        // When the banked resets expire, soonest first (null: not told).
        resetsExpire: Array.isArray(rc?.credits)
            ? rc.credits.filter((c) => c && c.status === 'available').map((c) => toMs(c.expiresAt)).filter(Boolean).sort((a, b) => a - b)
            : null,
        // The backend's own word on whether the plan's included usage may be used now.
        ordinaryAllowed: typeof limits.ordinaryUsageAllowed === 'boolean' ? limits.ordinaryUsageAllowed : null,
        // Past the plan's limits Codex carries on with the account's paid credits.
        credits: null
    };
    for (const snap of snapshots) {
        if (!snap || typeof snap !== 'object') continue;
        const general = !snap.limitId || snap.limitId === 'codex';
        const name = general ? null : (snap.limitName || snap.normalModelSlug || snap.limitId);
        for (const w of [snap.primary, snap.secondary]) {
            if (!w || typeof w !== 'object') continue;
            const mins = Number(w.windowDurationMins) || 0;
            const window = mins >= 1440 ? 'week' : '5h';
            const span = mins >= 10080 ? 'week' : mins >= 1440 ? `${Math.round(mins / 1440)}-day` : mins ? `${Math.round(mins / 60)}-hour` : 'limit';
            out.meters.push(meter(`${snap.limitId || 'codex'}:${mins || 'x'}`, window, w.usedPercent, w.resetsAt, {
                label: name ? `${name} ${span}` : (span === 'week' ? 'Week' : span),
                model: general ? null : (snap.normalModelSlug || name)
            }));
        }
        if (general && snap.rateLimitReachedType) out.reached = snap.rateLimitReachedType;
        if (general && snap.credits && typeof snap.credits === 'object') {
            out.credits = { has: snap.credits.hasCredits === true, unlimited: snap.credits.unlimited === true, balance: creditNumber(snap.credits.balance) };
        }
    }
    out.meters.sort((a, b) => Number(!!a.model) - Number(!!b.model) || (a.window === '5h' ? 0 : 1) - (b.window === '5h' ? 0 : 1));
    return out;
}

/** Antigravity: what `agy -p "/quota" --output-format json` prints. */
function parseAgyQuota(reply) {
    const groups = reply?.command?.data?.groups;
    if (!Array.isArray(groups)) return null;
    const out = { plan: null, available: true, meters: [] };
    for (const g of groups) {
        if (!g || !Array.isArray(g.buckets)) continue;
        const short = String(g.name || 'Models').replace(/\s+models$/i, '');
        const models = String(g.description || '').replace(/^[^:]*:\s*/, '').split(',').map((s) => s.trim()).filter(Boolean);
        for (const b of g.buckets) {
            if (!b || !Number.isFinite(Number(b.remaining_fraction))) continue;
            const window = b.window === '5h' ? '5h' : 'week';
            out.meters.push(meter(String(b.id || `${short}:${window}`), window, (1 - Number(b.remaining_fraction)) * 100, b.reset_time, {
                label: `${short} ${window === '5h' ? '5-hour' : 'week'}`, models: models.length ? models : [short]
            }));
        }
    }
    return out;
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
/**
 * Whether a meter's model name and a session's model are the same family.
 * A Gemini version counts only where both give one: agy 1.6.1 lists "Gemini
 * Neon" for what it still calls gemini-4-neon-xhigh, and read strictly no
 * login served any session's model.
 */
const unversioned = (n) => n.replace(/^gemini\d+(?=[a-z])/, 'gemini');
function namesModel(name, m) {
    const n = norm(name);
    if (m.includes(n) || n.includes(m)) return true;
    if ((unversioned(n) === n) === (unversioned(m) === m)) return false;
    return unversioned(m).includes(unversioned(n)) || unversioned(n).includes(unversioned(m));
}
/**
 * The meters that govern a session running `model`: the account-wide ones,
 * and the scoped ones that name it ("Fable week" for claude-fable-5-2).
 * With no model known, every meter counts — the careful reading.
 */
function metersFor(usage, model) {
    const all = Array.isArray(usage?.meters) ? usage.meters : [];
    const m = norm(model);
    return all.filter((x) => {
        if (!x.model && !x.models) return true;
        if (!m) return true;
        if (x.model) return m.includes(norm(x.model)) || norm(x.model).includes(m);
        return x.models.some((name) => namesModel(name, m));
    });
}

/**
 * Whether a session on this account, running `model`, is at a limit now.
 * { blocked, meter, until, headroom }: `until` is when the blocking window
 * resets (null = unknown); `headroom` the points left on the fullest
 * governing meter. A window whose reset has passed counts as empty.
 */
function blockedFor(usage, model, now = Date.now()) {
    if (!usage || usage.available === false) return { blocked: false, unknown: true, meter: null, until: null, headroom: null };
    // An account whose meters each name their models, none of them this
    // one, does not serve it: no room there, not "nothing used". (A new
    // Antigravity login with a week for Gemini 4 Hydrogen only read as 100%
    // left for Neon; six sessions were moved there in an hour, each stopped
    // again in minutes, on Hydrogen — 2026-12-11.)
    const governing = metersFor(usage, model);
    const all = Array.isArray(usage.meters) ? usage.meters : [];
    if (model && !governing.length && all.length && all.every((x) => x.model || x.models)) {
        return { blocked: true, notServed: true, meter: null, until: null, headroom: 0 };
    }
    let worst = null;
    for (const x of governing) {
        const live = x.resetsAt === null || x.resetsAt > now;
        const used = live ? x.percent : 0;
        if (!worst || used > worst.used) worst = { used, meter: x };
    }
    const used = worst ? worst.used : 0;
    if (used >= 100) return { blocked: true, meter: worst.meter, until: worst.meter.resetsAt, headroom: 0 };
    if (usage.reached || usage.ordinaryAllowed === false) return { blocked: true, meter: null, until: null, headroom: 0 };
    return { blocked: false, meter: worst ? worst.meter : null, until: null, headroom: Math.max(0, 100 - used) };
}

/**
 * Whether a session on this account, past its plan's limit, runs on paid
 * usage instead of stopping: Codex's credits, Claude's extra usage. (Its
 * next turn costs money while another account may have free room.)
 */
function onPaidUsage(usage, model, now = Date.now()) {
    if (!usage || !blockedFor(usage, model, now).blocked) return false;
    if (usage.credits) return usage.credits.has === true && usage.credits.unlimited !== true;
    if (usage.extra) return usage.extra.enabled === true && usage.extra.reached !== true;
    return false;
}

// ---- A session stopped at a limit -----------------------------------------
// Read from the END of its conversation file: the last thing said there is
// the agent's own limit notice, with nothing from anyone after it.

function linesFromEnd(tail) {
    const lines = String(tail || '').split('\n');
    const out = [];
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (!line || line[0] !== '{') continue;
        try { out.push(JSON.parse(line)); } catch (e) { /* the tail's cut first line, or noise */ }
    }
    return out;
}

/** A user record that is only Claude Code's <task-notification> about a background task. */
function isTaskNotification(rec) {
    const c = rec?.message?.content;
    const text = typeof c === 'string' ? c
        : Array.isArray(c) && c.every((b) => b && b.type === 'text') ? c.map((b) => b.text || '').join('') : null;
    return typeof text === 'string' && /^\s*<task-notification>[\s\S]*<\/task-notification>\s*$/.test(text);
}
/** Claude Code's transcript tail → { at, text } when it ends on a usage-limit notice, else null. */
function claudeLimitStop(tail) {
    for (const rec of linesFromEnd(tail)) {
        if (!rec || rec.isSidechain === true) continue;
        if (rec.type !== 'assistant' && rec.type !== 'user') continue;
        // Claude Code's own notices about background tasks (on a relaunch it
        // reports the ones that never finished) are not a turn anyone took.
        if (rec.type === 'user' && isTaskNotification(rec)) continue;
        if (rec.type === 'assistant' && rec.isApiErrorMessage === true && rec.error === 'rate_limit') {
            const text = (Array.isArray(rec.message?.content) ? rec.message.content : [])
                .map((c) => (c && typeof c.text === 'string' ? c.text : '')).join(' ').trim();
            return { at: toMs(rec.timestamp) || 0, text: text.slice(0, 200) };
        }
        return null; // the last word was something else: a reply, or the person's own
    }
    return null;
}

/**
 * Claude Code's transcript tail → { at, text } when its last turn ended on its
 * login being signed out ("Login expired · Please run /login"), else null.
 * The session waits there for good (2026-12-06: 11.5 h) unless moved.
 */
function claudeSignInStop(tail) {
    for (const rec of linesFromEnd(tail)) {
        if (!rec || rec.isSidechain === true) continue;
        if (rec.type !== 'assistant' && rec.type !== 'user') continue;
        if (rec.type === 'user' && isTaskNotification(rec)) continue;
        if (rec.type === 'assistant' && rec.isApiErrorMessage === true && rec.error === 'authentication_failed') {
            const text = (Array.isArray(rec.message?.content) ? rec.message.content : [])
                .map((c) => (c && typeof c.text === 'string' ? c.text : '')).join(' ').trim();
            return { at: toMs(rec.timestamp) || 0, text: (text || 'Login expired').slice(0, 200) };
        }
        return null;
    }
    return null;
}

/**
 * Codex's rollout tail → { at, text } when its last turn ended on the usage
 * limit, else null. `notServed`: it ended because the login's plan does not
 * run the session's model ("The '…' model is not supported when using Codex
 * with a ChatGPT account"), which is how a paid plan that has ended shows:
 * its limits then read as empty, and every turn is refused (2026-12-18).
 */
function codexLimitStop(tail) {
    let stop = null;
    for (const rec of linesFromEnd(tail)) {
        if (!rec || rec.type !== 'event_msg' || !rec.payload) continue;
        const kind = rec.payload.type;
        if (kind === 'task_started' || kind === 'user_message' || kind === 'turn_aborted') break;
        // The last rate-limit snapshot in this failed turn describes the
        // running process's login. Never borrow a plan from an earlier turn.
        if (stop) {
            if (kind === 'task_complete') break;
            if (kind === 'token_count') {
                const plan = rec.payload.rate_limits?.plan_type;
                if (typeof plan === 'string' && plan) stop.codexPlan = plan;
                break;
            }
            continue;
        }
        if (kind === 'task_complete') {
            const err = rec.payload.error;
            if (err?.codex_error_info === 'model_not_found') return { at: toMs(rec.timestamp) || 0, text: String(err.message || '').slice(0, 200), notServed: true };
            if (err?.codex_error_info !== 'usage_limit_exceeded') return null;
            stop = { at: toMs(rec.timestamp) || 0, text: String(err.message || '').slice(0, 200) };
        }
    }
    return stop;
}

/**
 * Codex's rollout tail → { at, text } when its last turn ended because the
 * account folder it runs in was signed out, or signed in to another account,
 * after this Codex had started ("Your access token could not be refreshed
 * because you have since logged out or signed in to another account. Please
 * sign in again."), else null. A running Codex keeps the sign-in it started
 * with, so every turn after that ends the same way, in under a second, until
 * Codex is started again — the message that began the turn gets no answer.
 * (Seen in one long conversation ten times in six weeks; the default folder
 * is the one the Codex desktop app signs in to as well.)
 */
function codexSignInStop(tail) {
    for (const rec of linesFromEnd(tail)) {
        if (!rec || rec.type !== 'event_msg' || !rec.payload) continue;
        const kind = rec.payload.type;
        if (kind === 'task_complete') {
            const err = rec.payload.error;
            const text = String(err?.message || '');
            if (err && err.codex_error_info === 'unauthorized' && /signed in to another account|have since logged out/i.test(text)) return { at: toMs(rec.timestamp) || 0, text: text.slice(0, 200) };
            return null;
        }
        if (kind === 'task_started' || kind === 'user_message' || kind === 'turn_aborted') return null;
    }
    return null;
}

const SIGN_IN_RULES = {
    cooldownMs: 10 * 60_000,  // one restart per session, then leave it be a while
    maxPerDay: 6              // per session: a sign-in that keeps changing is the person's to look at
};
/**
 * What to do about a Codex stopped on codexSignInStop. Starting Codex again
 * makes it read its folder's sign-in as it is now, so: 'restart' it in place
 * (the same conversation), then tell it to 'continue'. Not when the folder is
 * signed out, nor when hop restarted this session already and the turn after
 * that ended the same way with the sign-in unchanged: that sign-in is refused
 * and only the person signing in again helps ('wait', with the reason).
 * `home`: { loggedIn, authAt } — authAt, when the folder's sign-in was last
 * written. `history`: hop's earlier restarts of this session for this, [{ at }].
 */
function planForSignInStop({ stop, home, history = [], now = Date.now(), rules = SIGN_IN_RULES }) {
    if (!home || home.loggedIn !== true) return { action: 'wait', reason: 'its Codex account is signed out — sign in again (Settings → Agent accounts)' };
    const past = (history || []).map((h) => Number(h.at) || 0).filter((at) => at > 0);
    const last = past.reduce((m, at) => Math.max(m, at), 0);
    // Restarted since this stop: the new Codex has the folder's sign-in and only needs telling.
    if (last && (Number(stop.at) || 0) <= last) return { action: 'continue' };
    if (last && !((Number(home.authAt) || 0) > last)) return { action: 'wait', reason: 'its Codex account refuses the sign-in, after a restart too — sign in again (Settings → Agent accounts)' };
    if (last && now - last < rules.cooldownMs) return { action: 'wait', reason: 'restarted a moment ago — the next try waits', until: last + rules.cooldownMs };
    if (past.filter((at) => now - at < 86_400_000).length >= rules.maxPerDay) return { action: 'wait', reason: 'its sign-in changed many times today — restart it yourself once it is settled' };
    return { action: 'restart' };
}

/**
 * Antigravity's screen → { text } when it shows agy's own quota notice near
 * the bottom ("RESOURCE_EXHAUSTED (code 429): Individual quota reached …
 * Resets in 2h18m34s."), else null. agy writes the notice to its log and
 * its screen only, not to the conversation, so the screen is where it is
 * read; the text, resets countdown and all, tells one stop from the next.
 */
function agyLimitStop(screenText) {
    const lines = String(screenText || '').split('\n').map((l) => l.trim()).filter(Boolean).slice(-30);
    // The first offer and its description vary by plan. Identify the picker
    // by its title, selected row, non-billing choices and keyboard controls.
    const menu = lines.slice(-16);
    const title = menu.findIndex(l => /^Antigravity CLI\s+quota limit reached$/i.test(l));
    const keys = menu.findIndex(l => /^Keyboard:\s*↑\/↓ Navigate\s+enter Select\s+esc Close$/i.test(l));
    // In a short Agent View the list takes the place of the prompt and
    // both quota headings. Only the complete picker allows Escape here.
    if (title < 0 && keys >= 8 && keys >= menu.length - 2 && lines.includes('◆ Agent View')
        && /^\? all keys\s+·\s+alt\+\[ list$/.test(menu[keys - 8])
        && /^─{8,}$/.test(menu[keys - 7]) && /^◆\s+\S/.test(menu[keys - 6])) {
        const choices = menu.slice(keys - 5, keys);
        if (choices.filter(l => /^>\s+/.test(l)).length === 1
            && /^(?:>\s+)?Add AI credits$/.test(choices[0]) && choices[1] === 'Purchase top-up credits in your browser'
            && /^(?:>\s+)?Switch model$/.test(choices[2]) && choices[3] === 'Continue with another available model (/model)'
            && /^(?:>\s+)?Not now$/.test(choices[4])) {
            return { text: 'Quota limit reached', quotaMenu: true, agentViewTitle: menu[keys - 6] };
        }
    }
    if (title >= 0 && /^Quota limit reached\b/i.test(menu[title + 1]) && keys > title && keys >= menu.length - 2) {
        const options = menu.slice(title + 2, keys);
        const selected = options.findIndex(l => /^>\s+\S/.test(l));
        const change = options.findIndex(l => /^(?:>\s+)?Switch model$/i.test(l));
        const wait = options.findIndex(l => /^(?:>\s+)?Not now$/i.test(l));
        // Lines about the plan can stand above the first offer ("You are
        // subscribed to the best Google AI plan."), so any row before
        // "Switch model" can be the selected offer.
        if (change > 0 && wait > change && selected >= 0 && (selected <= change || selected === wait)) {
            return { text: 'Quota limit reached', quotaMenu: true };
        }
    }
    for (let i = lines.length - 1; i >= 0; i--) {
        // The same refusal, worded otherwise and with a clock time (agy 1.6.4:
        // "⚠ You've reached your Antigravity Starter Quota limit. Resets 3:55
        // PM."): what a prompt gets once the picker is out of the way.
        if (/^⚠\s*You['’]ve reached your (?:Antigravity\b|Google AI Ultra quota limit\b)/i.test(lines[i])) {
            let end = i + 1;
            while (end < lines.length && end < i + 14 && !/^(?:⚠|>|─)/.test(lines[end])) end++;
            const whole = lines.slice(i, end).join(' ');
            const m = /^.*?\blimit\b\.?(?:\s*Resets\s[^.]*?\d{1,2}:\d{2}\s*[AP]M\.?)?/i.exec(whole);
            if (!m) continue;
            const stop = { text: m[0].replace(/\s+/g, ' ').slice(0, 200) };
            const id = /Error ID:\s*[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}-(\d+)\b/i.exec(whole);
            if (id) stop.errorStep = Number(id[1]);
            return stop;
        }
        if (/Individual quota reached|RESOURCE_EXHAUSTED|quota (?:reached|exceeded|exhausted)/i.test(lines[i])) {
            // In a narrow pane the notice wraps, its countdown ("Resets in
            // 41h14m13s.") on the next line or two; that is what tells which
            // limit it was (meterNamedByStop), so it is read along.
            let text = lines[i];
            for (let j = i + 1; j < Math.min(lines.length, i + 3) && !/resets? in\s+\d/i.test(text); j++) {
                if (!/resets? in\s+\d|^[\w\s.,]+$/i.test(lines[j])) break;
                text += ' ' + lines[j];
            }
            const m = /^(.*?resets? in\s+(?:\d+\s*[dhms]\s*)+\.?)/i.exec(text);
            const stop = { text: (m ? m[1] : lines[i]).replace(/\s+/g, ' ').slice(0, 200) };
            // agy redraws old quota errors on resume. The final number of
            // the error ID is its position in the conversation's step log.
            const id = /Error ID:\s*[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}-(\d+)\b/i.exec(lines.slice(i, i + 4).join(' '));
            if (id) stop.errorStep = Number(id[1]);
            return stop;
        }
    }
    return null;
}

/** When the agent last answered in an Antigravity conversation (its step log's tail), in ms; 0 when it has not. */
function agyLastAnswerAt(tail) {
    let at = 0;
    for (const line of String(tail || '').split('\n')) {
        if (!line.includes('PLANNER_RESPONSE')) continue;
        let step;
        try { step = JSON.parse(line); } catch { continue; }
        if (step.type === 'PLANNER_RESPONSE' && step.status === 'DONE') at = Math.max(at, Date.parse(step.created_at) || 0);
    }
    return at;
}

// A later request in the same conversation supersedes a visible error.
function agyErrorSuperseded(tail, errorStep) {
    for (const line of tail.split('\n')) {
        if (!line.includes('USER_INPUT')) continue;
        let step;
        try { step = JSON.parse(line); } catch { continue; }
        if (step.type === 'USER_INPUT' && step.status === 'DONE' && step.step_index > errorStep) return true;
    }
    return false;
}

// A Stop hook alone is insufficient: on failure agy can report the
// previous reply. Its step log dates responses to the nearest second.
function agyTurnAnswered(tail, promptAt, turnAt) {
    if (!promptAt || !(turnAt >= promptAt)) return false;
    try {
        const step = JSON.parse(String(tail).trimEnd().split('\n').pop());
        const at = Date.parse(step.created_at);
        return step.type === 'PLANNER_RESPONSE' && step.status === 'DONE'
            && typeof step.content === 'string' && !!step.content.trim()
            && at >= Math.floor(promptAt / 1000) * 1000 && at <= turnAt;
    } catch (e) { return false; }
}

/**
 * The end of an Antigravity conversation's step log → { at, text } when its
 * last step is an error agy gave up on ({ type: 'ERROR_MESSAGE', error: "API
 * error (attempt 3): …", created_at }), else null. Not a lost connection
 * (nothing about that is the model's), and not a quota notice, which is a
 * limit stop of its own (agyLimitStop).
 */
function agyErrorStop(tail) {
    const lines = String(tail || '').split('\n').filter((l) => l.trim());
    let rec;
    try { rec = JSON.parse(lines[lines.length - 1] || ''); } catch (e) { return null; }
    if (!rec || rec.type !== 'ERROR_MESSAGE') return null;
    const text = String(rec.error || rec.content || '').replace(/\s+/g, ' ').trim();
    if (!text) return null;
    if (/dial tcp|connection re(?:set|fused)|TLS handshake|stream idle timeout|deadline exceeded|no such host|network/i.test(text)) return null;
    if (/RESOURCE_EXHAUSTED|quota/i.test(text)) return null;
    const at = Date.parse(rec.created_at);
    return Number.isFinite(at) ? { at, text: text.slice(0, 200) } : null;
}

/**
 * agy's id for a model as its settings and screens name it: "Gemini 4 Neon
 * (High)" → "gemini-4-neon-high". From 1.6.1 the names leave the version out
 * ("Gemini Neon (High)") while these families' ids keep it; Helium's id has
 * none either (`agy models` lists both).
 */
const AGY_ID_VERSION = { neon: 4, carbon: 4, hydrogen: 4 };
function agyModelId(name) {
    const id = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return id.replace(/^gemini-([a-z]+)(?=-|$)/, (all, family) => (Object.hasOwn(AGY_ID_VERSION, family) ? `gemini-${AGY_ID_VERSION[family]}-${family}` : all)) || null;
}
/**
 * The model an Antigravity screen's status line shows, its last line ("? for
 * shortcuts   auto · Gemini 4 Neon · high"), as agy's id for it
 * ("gemini-4-neon-high"); null when the line is not on the screen.
 */
function agyShownModel(screen) {
    const lines = (Array.isArray(screen) ? screen : String(screen || '').split('\n')).map((l) => String(l).trim()).filter(Boolean).slice(-6);
    for (let i = lines.length - 1; i >= 0; i--) {
        // The effort ends the line, or more of the status line follows it
        // ("… · Gemini 4 Neon · xhigh · 1 task(s) running").
        const m = /·\s*([A-Z][\w .()]*?)\s*·\s*(low|medium|high|xhigh|max)\s*(?:$|·)/.exec(lines[i]);
        if (m) return agyModelId(`${m[1]} ${m[2]}`);
    }
    return null;
}

// ---- What to do about it ---------------------------------------------------

const DEFAULT_RULES = {
    cooldownMs: 10 * 60_000,     // one action per session, then leave it be a while
    // Keep a session running as long as any account can (Jian, 2026-11-22):
    // these only stop a move or continue that keeps failing from looping.
    maxMovesPerDay: 12,
    maxResumesPerDay: 12,
    minHeadroom: 10,             // a target a few points from its own limit is no target
    maxUsageAgeMs: 10 * 60_000,  // act only on a reading this fresh
    // A reset empties the account for every session on it: the next stopped
    // session there must not spend another on a reading from before it.
    resetCooldownMs: 30 * 60_000,
    // A banked reset this close to expiring goes before free room elsewhere.
    resetExpiringMs: 2 * 86400_000,
    // hop's own spends of banked resets, across one agent's accounts, at
    // least this far apart; 0 = as soon as one is needed. (Six went in 33
    // hours on 2026-11-29/30, with three days of the week left.)
    resetMinGapMs: 0,
    // A session whose model has no room on any account continues on another
    // model that has: [{ match, to }] (CLAUDE_MODEL_FALLBACKS). Empty = never.
    modelFallbacks: [],
    // …and only when its own model has no room anywhere for at least this
    // long: a 5-hour window about to reopen is waited for, since the session
    // stays on the other model until its next stop.
    fallbackMinWaitMs: 2 * 3600_000
};
// Fable has a weekly limit of its own, under the plan's: with that one full on
// every login the plan's week can still run Opus (Jian, 2026-11-30: "opus 5.5
// fallback is acceptable when bridging the gap"). Off unless the person turns
// it on.
const CLAUDE_MODEL_FALLBACKS = [{ match: 'fable', to: 'claude-opus-5-6' }];
// Antigravity counts its Claude models apart from Gemini ("Claude and GPT"):
// with Gemini full on every login an agy conversation can go on, in the same
// agy, on Opus 5.5 (Jian, 2026-11-30: "i would use the opus 5.5 fallback when
// we are out of gemini"). A switch there and back keeps every turn and tool
// call (tried on a scratch conversation, print mode and the TUI).
const AGY_MODEL_FALLBACKS = [{ match: 'gemini', to: 'claude-opus-5-5-high' }];
// The names above are the newest known when this was written. Jian,
// 2026-12-28: "just default to newest opus available" — so a newer one hop
// has seen the agent offer (agy's own list) or run (a Claude session's log)
// takes their place, each agent with its own: agy gets a model later.
const OPUS_RE = /^claude-opus-(\d{1,2})(?:-(\d{1,2}))?(-high)?(?:\[1m\])?$/;
/** The newest Opus among these model names, as `agent` launches it; null when none is one. */
function newestOpus(agent, models) {
    let best = null;
    for (const name of models || []) {
        const m = OPUS_RE.exec(String(name || ''));
        if (!m || !!m[3] !== (agent === 'antigravity')) continue;
        const v = Number(m[1]) * 100 + Number(m[2] || 0);
        if (!best || v > best.v) best = { v, name: String(name).replace('[1m]', '') };
    }
    return best ? best.name : null;
}
/** The agent's fallbacks (rules.modelFallbacks), on the newest Opus: `seen` = { claude, antigravity }. */
function fallbacksFor(agent, seen = {}) {
    const known = agent === 'claude' ? CLAUDE_MODEL_FALLBACKS : agent === 'antigravity' ? AGY_MODEL_FALLBACKS : [];
    return known.map((f) => ({ ...f, to: newestOpus(agent, [f.to, seen?.[agent]]) || f.to }));
}

const fresh = (a, now, rules) => !!a && !!a.usage && Number.isFinite(a.usageAt) && now - a.usageAt <= rules.maxUsageAgeMs;
// Another folder signed in to the same login is the same limits. The same
// email in two workspaces (Codex) or organizations (Claude) is two logins,
// each with its own (`org`, where both are known).
const sameLogin = (a, b) => !!(a && b && a.dir !== b.dir && a.email && b.email && a.email === b.email && !(a.org && b.org && a.org !== b.org));
// A login on the free plan is no place to send work: its empty limits are not
// room, since it does not run the models the sessions use.
const inRotation = (a) => !!a && a.pooled !== false && a.firstRun !== true && a.loggedIn === true && String(a.usage?.plan || '').toLowerCase() !== 'free';

/**
 * Under the pace rule (rules.resetMinGapMs), when hop may next spend a banked
 * reset on any of these accounts; null when it may now. `lastResetAt` on each
 * account is hop's last spend there.
 */
function resetsHeldUntil(accounts, now = Date.now(), rules = DEFAULT_RULES) {
    const gap = Number(rules.resetMinGapMs) || 0;
    if (!(gap > 0)) return null;
    const last = (accounts || []).reduce((m, a) => (Number.isFinite(a?.lastResetAt) ? Math.max(m, a.lastResetAt) : m), 0);
    return last && now - last < gap ? last + gap : null;
}
/**
 * Whether hop may spend one of this account's banked resets now. `heldUntil`
 * (resetsHeldUntil) holds them all, but for one that would expire first.
 */
function canReset(a, now = Date.now(), rules = DEFAULT_RULES, heldUntil = null) {
    if (!inRotation(a) || !fresh(a, now, rules) || !(Number(a.usage.resets) > 0)) return false;
    if (Number.isFinite(a.lastResetAt) && now - a.lastResetAt < rules.resetCooldownMs) return false;
    if (heldUntil) {
        const expires = a.usage.resetsExpire?.[0];
        if (!(Number.isFinite(expires) && expires < heldUntil)) return false;
    }
    return true;
}
/** Its resets are to be used up first: marked so (a plan about to end), or one is about to expire. */
function spendResetsFirst(a, now = Date.now(), rules = DEFAULT_RULES) {
    if (a?.spendFirst === true) return true;
    if (a?.keepLast === true) return false; // its person's to spend, expiring or not
    const t = a?.usage?.resetsExpire?.[0];
    return Number.isFinite(t) && t - now < rules.resetExpiringMs;
}

/** An account as hop lists it (its login nested), as the planners here read it. */
const planAccount = (a) => ({
    dir: a.dir, label: a.label, loggedIn: a.login?.loggedIn === true, email: a.login?.email || null, org: a.login?.org || null,
    pooled: a.pooled !== false, ...(a.firstRun ? { firstRun: true } : {}), spendFirst: a.spendFirst === true, keepLast: a.keepLast === true, usage: a.usage, usageAt: a.usageAt
});

/** When the first weekly window governing `model` resets; null when none is running. */
function weekResetsAt(usage, model, now = Date.now()) {
    const at = metersFor(usage, model).filter((x) => x.window === 'week' && x.resetsAt > now).map((x) => x.resetsAt);
    return at.length ? Math.min(...at) : null;
}
// Resets within the same hour count as together; a week not started yet comes last.
const hourOf = (t) => (t === null ? 1e12 : Math.round(t / 3600_000));

/**
 * The account to move a stopped session to: in the rotation, logged in, not
 * the one it is on (nor the same login in another folder), read recently,
 * with room for the session's model — one marked to be used up first, then
 * one not marked to be used last (`keepLast`: the login its person works on
 * otherwise), then the one whose week resets soonest (what is left there is lost first; the
 * person's rule, 2026-12-18), then the one with the most room. Null when
 * none qualifies.
 */
function pickTarget({ current, accounts, model, now = Date.now(), rules = DEFAULT_RULES }) {
    let best = null;
    for (const a of accounts || []) {
        if (!a || a.dir === current?.dir || !inRotation(a) || sameLogin(a, current)) continue;
        if (!fresh(a, now, rules)) continue;
        const b = blockedFor(a.usage, model, now);
        if (b.unknown || b.blocked || b.headroom < rules.minHeadroom) continue;
        const c = { account: a, headroom: b.headroom, first: a.spendFirst === true, last: a.keepLast === true, resetsAt: weekResetsAt(a.usage, model, now) };
        if (!best || (c.first - best.first || best.last - c.last || hourOf(best.resetsAt) - hourOf(c.resetsAt) || c.headroom - best.headroom) > 0) best = c;
    }
    return best;
}

/**
 * A session's account is past its limit: what gets it running on the plans'
 * own usage again, or null. In order —
 *   its own account's banked reset, when that account's resets go first;
 *   room on an account to be used up first;
 *   a reset on such an account, and a move there;
 *   room on any account;
 *   its own account's reset;
 *   a reset on any account, and a move there;
 *   then the same three on an account to be used last.
 * Free room elsewhere renews every week and is lost unused; a banked reset
 * keeps, unless its plan is ending (spendFirst) or it is about to expire.
 */
function planPastLimit({ own, accounts, model, now = Date.now(), rules = DEFAULT_RULES }) {
    const held = resetsHeldUntil([own, ...(accounts || [])], now, rules);
    const resetHere = canReset(own, now, rules, held);
    if (resetHere && spendResetsFirst(own, now, rules)) return { action: 'reset', target: own, move: false, reason: `spent one of its ${own.usage.resets} banked resets` };
    const pick = pickTarget({ current: own, accounts, model, now, rules });
    if (pick && pick.first) return { action: 'move', target: pick.account, reason: `${Math.round(pick.headroom)}% left there` };
    // Accounts at their own limit with a reset to spend, best first.
    const there = (accounts || [])
        .filter((a) => a && a.dir !== own.dir && !sameLogin(a, own) && canReset(a, now, rules, held) && blockedFor(a.usage, model, now).blocked)
        .sort((a, b) => (spendResetsFirst(b, now, rules) - spendResetsFirst(a, now, rules))
            || ((a.usage.resetsExpire?.[0] || Infinity) - (b.usage.resetsExpire?.[0] || Infinity))
            || (Number(b.usage.resets) - Number(a.usage.resets)));
    const viaReset = (a) => ({ action: 'reset', target: a, move: true, reason: `spent one of its ${a.usage.resets} banked resets` });
    if (there.length && spendResetsFirst(there[0], now, rules)) return viaReset(there[0]);
    const toPick = () => ({ action: 'move', target: pick.account, reason: `${Math.round(pick.headroom)}% left there` });
    const here = () => ({ action: 'reset', target: own, move: false, reason: `spent one of its ${own.usage.resets} banked resets` });
    if (pick && !pick.last) return toPick();
    if (resetHere && own.keepLast !== true) return here();
    const other = there.find((a) => a.keepLast !== true);
    if (other) return viaReset(other);
    if (pick) return toPick();
    if (resetHere) return here();
    if (there.length) return viaReset(there[0]);
    return null;
}

/**
 * A session on an account to be used last, sitting idle: off it once another
 * account has room, however it came to be there (hop's own move, a new
 * session in the default folder, that login signed in to its folder). One
 * its person put there by hand (`session.byHand`) stays.
 * { action: 'move' | 'none', target?, reason }.
 */
function planOffLast({ session, accounts, history = [], now = Date.now(), rules = DEFAULT_RULES }) {
    const own = (accounts || []).find((a) => a.dir === session.homeDir) || null;
    if (!own || own.keepLast !== true) return { action: 'none', reason: 'not on an account to be used last' };
    const moves = history.filter((h) => h && h.kind === 'move').sort((a, b) => b.at - a.at);
    if (session.byHand === true) return { action: 'none', reason: 'its person put it there' };
    // One that cannot be moved (no conversation yet, say) is not tried at every sweep.
    if (history.some((h) => h && h.kind === 'failed' && now - h.at < 3600_000)) return { action: 'none', reason: 'could not be moved a while ago' };
    if (moves.length && now - moves[0].at < rules.cooldownMs) return { action: 'none', reason: 'moved moments ago' };
    if (moves.filter((h) => now - h.at < 24 * 3600_000).length >= rules.maxMovesPerDay) return { action: 'none', reason: 'moved often enough today' };
    const pick = pickTarget({ current: own, accounts, model: session.model, now, rules });
    return pick && !pick.last ? { action: 'move', target: pick.account, reason: `${Math.round(pick.headroom)}% left there` } : { action: 'none', reason: 'no other account has room' };
}

/** The model a session on `model` may fall back to under `rules`, or null. */
function fallbackModel(model, rules = DEFAULT_RULES) {
    const m = norm(model);
    if (!m) return null;
    for (const f of rules.modelFallbacks || []) {
        if (f && f.match && f.to && m.includes(norm(f.match)) && !m.includes(norm(f.to))) return f.to;
    }
    return null;
}
/**
 * No account has room for the session's model, but one has for the model it
 * may fall back to: { action: 'model', model, target, move, reason }, or
 * null. Its own account when that has the room (nothing to carry over), else
 * the one pickTarget would choose. `stay`: its own account or nothing.
 */
function planFallback({ own, accounts, model, now = Date.now(), rules = DEFAULT_RULES, stay = false }) {
    const to = fallbackModel(model, rules);
    if (!to || !own) return null;
    const here = blockedFor(own.usage, to, now);
    if (!here.unknown && !here.blocked && here.headroom >= rules.minHeadroom) {
        return { action: 'model', model: to, target: own, move: false, reason: `no account has room for ${model}; ${Math.round(here.headroom)}% left here for ${to}` };
    }
    if (stay) return null;
    const pick = pickTarget({ current: own, accounts, model: to, now, rules });
    return pick ? { action: 'model', model: to, target: pick.account, move: true, reason: `no account has room for ${model}; ${Math.round(pick.headroom)}% left there for ${to}` } : null;
}

/**
 * One stopped session, decided: { action, target?, move?, reason, until? }.
 *   'resume'  its own account has room again — tell it to continue
 *   'dismiss' Antigravity finished its reply but left the quota menu up
 *   'move'    another account has room — move it there, then continue
 *   'reset'   spend a banked reset on `target` (moving there when `move`),
 *             then continue
 *   'model'   nothing has room for its model, but `target` has for `model`
 *             (rules.modelFallbacks): relaunch it on that model (moving
 *             there when `move`), then continue
 *   'wait'    nothing has room (or it has been moved enough today)
 *   'none'    not now: acted on moments ago, or its account could not be read
 * `history` is this session's earlier actions: [{ at, kind: 'move'|'resume'|'reset'|'model' }].
 * Accounts may carry `spendFirst` (use up its usage and resets before the
 * others') and `lastResetAt` (hop's last reset there).
 */
/**
 * The meter a stop's notice points at by its countdown ("… Resets in
 * 88h27m54s."): a live one governing `model` whose reset falls within half
 * an hour of the stop's. Null when the notice gives no countdown or none fits.
 */
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
/**
 * When a stop's own notice says its limit resets, or null: agy's countdown
 * ("Resets in 85h13m41s"), or Codex's clock ("try again at Dec 18th, 2026
 * 10:59 PM", or just "at 10:59 PM": the CLI's local time, which is this
 * machine's).
 */
function stopResetsAt(stop, now = Date.now()) {
    const text = String(stop?.text || '');
    const at = /try again at\s+(?:([A-Z][a-z]{2})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\s+)?(\d{1,2}):(\d{2})\s*([AP]M)?/i.exec(text);
    if (at) {
        let h = +at[4] % 12;
        if (at[6] && at[6].toUpperCase() === 'PM') h += 12;
        if (!at[6]) h = +at[4];
        if (at[1]) {
            const mon = MONTHS[at[1].toLowerCase()];
            if (mon !== undefined) return new Date(+at[3], mon, +at[2], h, +at[5]).getTime();
        } else {
            const base = new Date(Number(stop.at) || now);
            let t = new Date(base.getFullYear(), base.getMonth(), base.getDate(), h, +at[5]).getTime();
            if (t < base.getTime() - 60_000) t += 86400_000; // a clock time already past today is tomorrow's
            return t;
        }
    }
    // agy's clock ("Resets 3:55 PM."), this machine's time with no date. Past
    // already by more than half a day, it is tomorrow's; past by less, the
    // notice is an old one and says nothing.
    const clock = /\bAntigravity\b.*\blimit\.?\s*Resets\s+(?:at\s+)?(\d{1,2}):(\d{2})\s*([AP])M/i.exec(text);
    if (clock) {
        const from = Number(stop.at) || now;
        const day = new Date(from);
        const t = day.setHours((+clock[1] % 12) + (clock[3].toUpperCase() === 'P' ? 12 : 0), +clock[2], 0, 0);
        if (t >= from) return t;
        return from - t > 12 * 3600_000 ? new Date(t).setDate(new Date(t).getDate() + 1) : null;
    }
    const m = /resets? in\s+(?:(\d+)\s*d\s*)?(?:(\d+)\s*h\s*)?(?:(\d+)\s*m(?!s)\s*)?(?:(\d+)\s*s)?/i.exec(String(stop?.text || ''));
    if (!m || !(m[1] || m[2] || m[3] || m[4])) return null;
    const ms = ((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0)) * 1000;
    return (Number(stop.at) || now) + ms;
}
function meterNamedByStop(stop, usage, model, now = Date.now()) {
    const at = stopResetsAt(stop, now);
    if (!at) return null;
    let best = null;
    for (const x of metersFor(usage, model)) {
        if (!x.resetsAt || x.resetsAt <= now) continue;
        const off = Math.abs(x.resetsAt - at);
        if (off <= 30 * 60_000 && (!best || off < best.off)) best = { off, meter: x };
    }
    return best ? best.meter : null;
}

function planForStop({ stop, session, accounts, history = [], now = Date.now(), rules = DEFAULT_RULES }) {
    const recent = history.filter((h) => h && now - h.at < 24 * 3600_000);
    const last = recent.reduce((m, h) => h.kind === 'failed' && h.retryNextSweep ? m : Math.max(m, h.at), 0);
    const own = (accounts || []).find((a) => a.dir === session.homeDir) || null;
    // Moved here moments ago, and this login has run out since, by a reading
    // from after the stop: nothing to wait for. (Two sessions sat out the
    // cooldown for four minutes with room elsewhere, 2026-12-26.)
    const latest = recent.reduce((m, h) => (!m || h.at > m.at ? h : m), null);
    const ranOutHere = latest?.kind === 'move' && latest.to === session.homeDir && stop.at > latest.at
        && !!own?.usage && own.usageAt >= stop.at && blockedFor(own.usage, session.model, now).blocked;
    if (last && now - last < rules.cooldownMs && !ranOutHere) return { action: 'none', reason: 'acted on moments ago' };
    if (stop.notServed) {
        // Its own login has nothing for it, whatever the meters say. One move:
        // refused there too, the model itself is gone, and that is the person's.
        if (recent.some((h) => h.kind === 'move' && h.why === stop.text)) return { action: 'wait', reason: 'a second login refused its model too: it needs another model', until: null };
        const pick = pickTarget({ current: own || { dir: session.homeDir }, accounts, model: session.model, now, rules });
        return pick ? { action: 'move', target: pick.account, reason: `${Math.round(pick.headroom)}% left there` }
            : { action: 'wait', reason: "its login's plan does not run its model, and no other login has room", until: null };
    }
    if (!own || !own.usage || !Number.isFinite(own.usageAt)) return { action: 'none', reason: "its account's usage could not be read" };
    // Only a reading taken after the stop says anything about it.
    if (own.usageAt < stop.at || now - own.usageAt > rules.maxUsageAgeMs) return { action: 'none', reason: "its account's usage is not read yet" };
    let mine = blockedFor(own.usage, session.model, now);
    if (mine.unknown) return { action: 'none', reason: "its account reports no limits" };
    if (stop.quotaMenu && !mine.blocked) {
        if (stop.answered) return { action: 'dismiss', reason: 'the reply finished and the account has room' };
        // The picker itself blocks input. A positive reading cannot make
        // "continue" work there. Keep the refusal local to this session.
        mine = { blocked: true, until: null };
    }
    // The stop's own notice outranks a meter that rounds short of full
    // (agy refuses with its week at 99%): the meter it names is full.
    const named = !mine.blocked ? meterNamedByStop(stop, own.usage, session.model, now) : null;
    if (named) mine = { blocked: true, meter: named, until: named.resetsAt, headroom: 0 };
    // A limit the meters do not show at all: the notice still says when it
    // resets, and until then the account has no room, whatever the meters
    // say. agy's "Individual quota reached … Resets in 90h" matched none of
    // its account's meters (the week reset 114 h out), so hop read the
    // account as having room and told the session to continue every ten
    // minutes, for days (RNAS2D, 2026-12-14).
    if (!mine.blocked) {
        const until = stopResetsAt(stop, now);
        if (until && until - now > 10 * 60_000) mine = { blocked: true, meter: { id: 'unlisted', label: 'a limit its meters do not show', resetsAt: until }, until, headroom: 0 };
    }
    if (!mine.blocked) {
        if (recent.filter((h) => h.kind === 'resume').length >= rules.maxResumesPerDay) return { action: 'wait', reason: 'continued often enough today', until: null };
        const running = norm(stop.codexPlan), current = norm(own.usage.plan);
        if (stop.loginChanged || (running && current && running !== 'unknown' && current !== 'unknown' && running !== current)) {
            return { action: 'resume', reload: true, reason: 'Codex stopped on a previous login' };
        }
        return { action: 'resume', reason: 'its account has room again' };
    }
    // A relaunch on another model is as much of a jolt as a move: one count.
    if (recent.filter((h) => h.kind === 'move' || h.kind === 'model').length >= rules.maxMovesPerDay) {
        // Moved enough today; a reset on its own account needs no move.
        const plan = canReset(own, now, rules, resetsHeldUntil(accounts, now, rules)) ? { action: 'reset', target: own, move: false, reason: `spent one of its ${own.usage.resets} banked resets` } : null;
        return plan || { action: 'wait', reason: 'moved often enough today', until: mine.until };
    }
    const plan = planPastLimit({ own, accounts, model: session.model, now, rules });
    if (plan) return plan;
    // When the first of them has room again.
    let until = mine.until;
    for (const a of accounts || []) {
        if (a.dir === own.dir || !inRotation(a) || !a.usage) continue;
        const b = blockedFor(a.usage, session.model, now);
        if (b.blocked && b.until && (!until || b.until < until)) until = b.until;
    }
    // Its own model first, a banked reset included; another model only when
    // that is a long way off (or nobody can say when).
    if (!until || until - now >= rules.fallbackMinWaitMs) {
        const fallback = planFallback({ own, accounts, model: session.model, now, rules });
        if (fallback) return fallback;
    }
    // A banked reset kept back by the pace rule goes when the hold lifts.
    const held = resetsHeldUntil(accounts, now, rules);
    if (held && (accounts || []).some((a) => inRotation(a) && Number(a.usage?.resets) > 0)) {
        const hours = Math.round(rules.resetMinGapMs / 360_000) / 10;
        if (!until || held < until) until = held;
        return { action: 'wait', reason: `no account in the rotation has room, and banked resets are spent at most one every ${hours} hours`, until, held };
    }
    return { action: 'wait', reason: 'no account in the rotation has room', until: until || null };
}

/**
 * A session sitting idle on an account past its limit that carries on with
 * paid usage (Codex credits, Claude extra usage): its next turn would cost
 * money while a plan's own usage may be free elsewhere. { action: 'move' |
 * 'reset' | 'none', target?, move?, reason } — nothing is typed afterwards:
 * it was not stopped.
 */
function planForPaid({ session, accounts, history = [], now = Date.now(), rules = DEFAULT_RULES }) {
    const recent = history.filter((h) => h && now - h.at < 24 * 3600_000);
    const last = recent.reduce((m, h) => Math.max(m, h.at), 0);
    if (last && now - last < rules.cooldownMs) return { action: 'none', reason: 'acted on moments ago' };
    const own = (accounts || []).find((a) => a.dir === session.homeDir) || null;
    if (!own || !fresh(own, now, rules)) return { action: 'none', reason: "its account's usage is not read yet" };
    if (!onPaidUsage(own.usage, session.model, now)) return { action: 'none', reason: 'not on paid usage' };
    const plan = planPastLimit({ own, accounts, model: session.model, now, rules });
    if (!plan) return { action: 'none', reason: 'no account has free room' };
    if (plan.action === 'move' || plan.move) {
        if (recent.filter((h) => h.kind === 'move').length >= rules.maxMovesPerDay) return { action: 'none', reason: 'moved often enough today' };
    }
    return plan;
}

/**
 * A message is about to go to a session that has not stopped, but whose
 * account has nothing left for the model it runs: typed there, it would only
 * bring up the limit. → { action: 'move', target } to a login with room, or
 * 'none' (it goes as it is). By the session's own model alone: Fable used up
 * moves nothing off Opus. No banked reset, no other model: those wait for a stop.
 */
function planBeforeDelivery({ session, accounts, history = [], now = Date.now(), rules = DEFAULT_RULES }) {
    if (!session.model) return { action: 'none', reason: 'its model is not known' };
    const recent = history.filter((h) => h && now - h.at < 24 * 3600_000);
    const last = recent.reduce((m, h) => Math.max(m, h.at), 0);
    if (last && now - last < rules.cooldownMs) return { action: 'none', reason: 'acted on moments ago' };
    const own = (accounts || []).find((a) => a.dir === session.homeDir) || null;
    if (!fresh(own, now, rules)) return { action: 'none', reason: "its account's usage is not read yet" };
    if (!blockedFor(own.usage, session.model, now).blocked || own.usage.credits?.unlimited === true) return { action: 'none', reason: 'its account has room' };
    if (recent.filter((h) => h.kind === 'move' || h.kind === 'model').length >= rules.maxMovesPerDay) return { action: 'none', reason: 'moved often enough today' };
    const pick = pickTarget({ current: own, accounts, model: session.model, now, rules });
    return pick ? { action: 'move', target: pick.account, reason: `${Math.round(pick.headroom)}% left there` } : { action: 'none', reason: 'no account in the rotation has room' };
}

module.exports = {
    planBeforeDelivery,
    claudeSignInStop, creditReference, estimatedBalance,
    toMs, parseClaudeUsage, parseCodexUsage, parseAgyQuota, metersFor, blockedFor,
    claudeLimitStop, codexLimitStop, codexSignInStop, planForSignInStop, SIGN_IN_RULES, agyLimitStop, agyLastAnswerAt, agyErrorSuperseded, agyTurnAnswered, agyErrorStop, agyModelId, agyShownModel, onPaidUsage, canReset, resetsHeldUntil, spendResetsFirst,
    meterNamedByStop, stopResetsAt, planAccount, pickTarget, planPastLimit, planFallback, fallbackModel, planForStop, planForPaid, planOffLast, DEFAULT_RULES, CLAUDE_MODEL_FALLBACKS, AGY_MODEL_FALLBACKS, newestOpus, fallbacksFor
};
