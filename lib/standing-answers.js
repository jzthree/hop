'use strict';
// Questions an agent's app asks that have one standard answer, and the keys
// that give it. Jian, 2026-11-28: "hop should be able to handle these
// standard options ... automatically from now and keep codex sessions
// running" — Codex had sat 22 hours on "Working directory · resume" after
// hop moved it to another account, 15 messages behind it.
//
// Only what is listed here, and only an answer that changes nothing the
// person chose: the folder the conversation already ran in, the goal Codex
// itself stopped at a limit, the model and the version already in use — or
// the one answer its person named for it (a conversation the desktop app
// has open is forked).
// Never a permission, never anything that spends money (usage credits),
// never a report or feedback sent: those have no rule, so they get no key.
//
// A list is read by column (rows as lib/composer.js screenRows gives them):
// Codex draws some of these over the transcript, with other text on the
// same rows. The ›/❯ is moved onto the wanted option one arrow at a time and
// Enter goes only once a fresh read shows it there. Pure.

const { limitMenuStep } = require('./claude-firstrun');

const UP = '\x1b[A', DOWN = '\x1b[B', ENTER = '\r';

/**
 * Every numbered list on screen with one option selected:
 * [{ options: [{ n, text, row }], selected, col }]. Options are on
 * consecutive rows, numbered 1..n, their numbers in one column, the ›/❯ two
 * columns before the selected one's.
 */
function readMenus(rows) {
    const out = [];
    rows.forEach((line, i) => {
        const re = /([›❯]) (\d{1,2})\. +\S/g;
        for (let m; (m = re.exec(String(line || '')));) {
            const glyphCol = m.index, numCol = m.index + 2;
            const at = (r) => {
                const l = String(rows[r] || '');
                const o = /^(\d{1,2})\. +(\S.*)$/.exec(l.slice(numCol));
                if (!o) return null;
                if (r === i ? l[glyphCol] !== m[1] : l.slice(glyphCol, numCol).trim() !== '') return null;
                return { n: Number(o[1]), text: o[2].replace(/\s+$/, ''), row: r };
            };
            const opts = [at(i)];
            for (let r = i - 1; r >= 0; r--) { const o = at(r); if (!o) break; opts.unshift(o); }
            for (let r = i + 1; r < rows.length; r++) { const o = at(r); if (!o) break; opts.push(o); }
            if (opts.length < 2 || opts.some((o, k) => !o || o.n !== k + 1)) continue;
            out.push({ options: opts, selected: Number(m[2]), col: glyphCol });
        }
    });
    return out;
}

// agent · kind · need: every one on screen · last (optional): what the
// screen ends on, for a list that takes the input box's place · options:
// each the start of exactly one option · pick(ctx, options): the start of
// the option to choose, or null (the person's) · said: for the log and
// beside the waiting message.
const RULES = [
    {
        // codex resume, started in another folder than the one Codex has on
        // record for the conversation. That record is the account folder's
        // own: after a move between accounts it can be an old one, while hop
        // starts Codex where the conversation's history says it last worked
        // (ctx.threadCwd). So: the current folder when it is that one and
        // the "session" one is not; otherwise the session's, Codex's own
        // default (a session opened by hand in another folder).
        agent: 'codex', kind: 'resume-folder',
        need: [/Working directory · resume/],
        options: [/^Use session directory \(/, /^Use current directory \(/],
        pick: (ctx, options) => {
            const dir = (re) => { const o = options.find((x) => re.test(x.text)); const m = o && /\((\/.*)\)$/.exec(o.text); return m ? m[1].replace(/\/+$/, '') || '/' : null; };
            const session = dir(/^Use session directory \(/), current = dir(/^Use current directory \(/);
            const real = ctx.threadCwd ? String(ctx.threadCwd).replace(/\/+$/, '') || '/' : null;
            return real && current === real && session !== real ? /^Use current directory \(/ : /^Use session directory \(/;
        },
        said: (ctx, want) => (/^Use current/.test(want.text)
            ? "Codex's which-folder question (Use current directory: where the conversation last worked)"
            : "Codex's which-folder question (Use session directory)")
    },
    {
        // A goal Codex itself stopped at a usage limit is picked up again on
        // the account hop moved it to; one its person paused, or that is
        // blocked or out of its budget, stays as they left it. So does one
        // its person told hop to hold (`hop goal hold`, ctx.goalHeld),
        // whatever Codex's own status for it says.
        agent: 'codex', kind: 'goal',
        need: [/Resume paused goal\?/],
        options: [/^Resume goal\b/, /^Leave paused\b/],
        pick: (ctx) => (ctx.goalHeld ? /^Leave paused\b/
            : ctx.goalStatus === 'usage_limited' ? /^Resume goal\b/
            : ['paused', 'blocked', 'budget_limited'].includes(ctx.goalStatus) ? /^Leave paused\b/ : null),
        said: (ctx) => (ctx.goalHeld ? "Codex's paused-goal question (Leave paused: this session's goal is on hold)"
            : ctx.goalStatus === 'usage_limited' ? "Codex's paused-goal question (Resume goal: it stopped at a usage limit)"
            : "Codex's paused-goal question (Leave paused, as it was)")
    },
    {
        // The update runs npm under every running Codex; not now.
        agent: 'codex', kind: 'update',
        need: [/Update available/],
        options: [/^Update now\b/, /^Skip$/],
        pick: () => /^Skip$/,
        said: "Codex's update offer (Skip)"
    },
    {
        agent: 'codex', kind: 'rate-limit-model',
        need: [/Approaching rate limits/],
        options: [/^Switch to /, /^Keep current model$/],
        pick: () => /^Keep current model$/,
        said: "Codex's offer to switch models near a limit (Keep current model)"
    },
    {
        // A response held for extra checks. "No action is required. Codex
        // will keep waiting, and this menu will close when the response is
        // ready" — but Codex 0.172 can leave it up after the turn has ended,
        // in place of the input box, and then nothing can be typed. Dismiss
        // is the answer that changes nothing; never the faster model (a new
        // attempt on another model is its person's choice), never the link.
        agent: 'codex', kind: 'extra-thought',
        need: [/Giving this request a little extra thought/],
        last: /No action is required\. Codex will keep waiting/,
        options: [/^Dismiss and keep waiting$/, /^Learn more$/],
        pick: () => /^Dismiss and keep waiting$/,
        said: "Codex's extra-thought notice (Dismiss and keep waiting)"
    },
    {
        agent: 'codex', kind: 'new-model',
        need: [],
        options: [/^Try new model\b/, /^Use existing model\b/],
        pick: () => /^Use existing model\b/,
        said: "Codex's new-model offer (Use existing model)"
    }
];

// Codex, started on a conversation that its desktop app also has open (the
// default account folder is the app's own, so a session hop moves there can
// meet this), stops before its input box:
//
//       This conversation is open in another app          r to retry
//       Close it there and press R to continue here.
//
//    r retry   f fork   ←/esc command center   ⌃c/q exit   ⌃t transcript
//
// Jian, 2026-11-29: "codex session restart only stuck at a state that it is
// opened in the other app (the gui) in this case i would just choose the
// fork it (f). to keep it running". The notice ends the screen, its keys on
// the last row: the same words higher up are a conversation about it.
const OPEN_ELSEWHERE_RE = /This conversation is open in another app/;
const OPEN_ELSEWHERE_KEYS_RE = /\br retry\b.*\bf fork\b/;
function openElsewhere(lines) {
    const shown = lines.filter((l) => l.trim());
    if (shown.length < 2 || !OPEN_ELSEWHERE_KEYS_RE.test(shown[shown.length - 1])) return false;
    return shown.slice(-4, -1).some((l) => OPEN_ELSEWHERE_RE.test(l));
}

// These replace the composer. The account sweep must also confirm a failed
// turn. Use the explicit No shortcut even if Yes is highlighted.
function codexLimitKey(rows) {
    const end = (rows || []).filter((r) => r.trim()).slice(-16);
    if (!/^enter select · esc back$/i.test(end.at(-1)?.trim())) return null;
    // A long option or its description can wrap on narrow terminals.
    const lines = [];
    for (const row of end) {
        if (/^ {4,}\S/.test(row) && /^(?:[›❯] |  )\d+\. /.test(lines.at(-1))) lines[lines.length - 1] += ' ' + row.trim();
        else lines.push(row);
    }
    for (const { options } of readMenus(lines)) {
        const question = lines.slice(0, options[0].row).map((r) => r.trim()).join(' ');
        const [first, second, third] = options;
        if (options.at(-1).row !== lines.length - 2) continue;
        if (options.length === 2 && first.text === 'Yes (y)' && second.text === 'No (default) (n)' &&
            (question.endsWith('Your workspace is out of credits. Ask your workspace owner to add more. Notify owner?') ||
             question.endsWith('Request a limit increase from your owner to continue using codex. Request increase?'))) return 'n';
        // Codex can put its model offer directly behind the owner question.
        if (options.length === 3 && /Approaching rate limits Switch to \S+ for lower credit usage\?$/.test(question) &&
            first.text.startsWith('Switch to ') && second.text === 'Keep current model' &&
            third.text.startsWith('Keep current model (never show again)')) return '\x1b';
    }
    return null;
}

// Claude Code 2.1.339, resuming a conversation under another login than the
// one that started it (which is what hop's move between accounts does),
// asks twice before its input box:
//
//      This session belongs to another account
//      Started as    another account
//      Logged in as  <login>
//      ❯ Exit Claude Code
//        Change login
//        Copy to <login> and continue
//      Enter to confirm · Esc to exit
//
//      Copy this session to <login>?
//      Continuing this conversation in a new account shares its history, …
//        Continue
//      ❯ Go Back
//      Enter to confirm · Esc to cancel
//
// Jian, 2026-12-07: "yes hop answers the questions so we can keep
// automatically switching accounts". Only for a session hop itself moved
// (ctx.accountMoved); met any other way, the question is its person's
// (`hold`: no keys, and no typing into it either).
const ACCOUNT_DIALOGS = [
    { head: /^\s*This session belongs to another account\s*$/, want: /^Copy to \S.* and continue$/, others: [/^Exit Claude Code$/, /^Change login$/], more: true,
        said: "Claude Code's question about a session from another account (Copy to this login and continue)" },
    { head: /^\s*Copy this session to \S.*\?\s*$/, want: /^Continue$/, others: [/^Go Back$/], more: false,
        said: "Claude Code's question whether to copy the session to this login (Continue)" }
];
function accountCopyStep(shown, ctx = {}) {
    let end = shown.length - 1;
    while (end >= 0 && !/Enter to confirm/i.test(shown[end])) end--;
    if (end < 0) return null;
    for (const d of ACCOUNT_DIALOGS) {
        let head = end - 1;
        while (head >= 0 && end - head <= 8 && !d.head.test(shown[head])) head--;
        if (head < 0 || end - head > 8) continue;
        const rows = shown.slice(head + 1, end).map((l) => { const m = /^\s*(❯)?\s*(\S.*?)\s*$/.exec(l); return m ? { on: !!m[1], text: m[2] } : null; }).filter(Boolean);
        const opts = rows.filter((r) => d.want.test(r.text) || d.others.some((re) => re.test(r.text)));
        const want = opts.findIndex((r) => d.want.test(r.text)), at = opts.findIndex((r) => r.on);
        if (opts.length !== d.others.length + 1 || want < 0 || at < 0 || opts.filter((r) => r.on).length !== 1) continue;
        if (!ctx.accountMoved) return { kind: 'account-copy', hold: true, said: d.said, selected: at + 1, want: want + 1, keys: '', ready: false };
        const n = want - at;
        return { kind: 'account-copy', said: d.said, selected: at + 1, want: want + 1, more: d.more, keys: n === 0 ? ENTER : (n > 0 ? DOWN : UP).repeat(Math.abs(n)), ready: n === 0 };
    }
    return null;
}

// Claude Code, when Opus 5.5's safeguards stop a response, pauses the
// session and offers the earlier model in its place:
//
//      Session paused
//      Opus 5.5's safeguards flagged this session. You may be seeing this
//      for the first time: … can sometimes flag biology-research-adjacent
//      work. … Edit and retry, or continue with Opus 5.
//      Details: `[bio]`
//      ❯ 1. Switch to Opus 5
//        2. Edit prompt and retry with Opus 5.5
//      enter to confirm · esc to cancel
//
// Jian, 2026-12-15: "we do not accept downgrade to opus 5 and just
// continue". Esc declines the switch and leaves the session on its model,
// the input box back; hop then sends "continue" (and after three of these
// in one session, replaces it with a fresh one: see the daemon). Never the
// switch, never the edit.
const SAFEGUARD_HEAD_RE = /^\s*Session paused\s*$/;
const SAFEGUARD_END_RE = /enter to confirm · esc to cancel/i;
function safeguardStep(shown) {
    let end = shown.length - 1;
    while (end >= 0 && shown.length - 1 - end < 3 && !SAFEGUARD_END_RE.test(shown[end])) end--;
    if (end < 0 || shown.length - 1 - end >= 3) return null;
    let head = end - 1;
    while (head >= 0 && end - head <= 30 && !SAFEGUARD_HEAD_RE.test(shown[head])) head--;
    if (head < 0 || end - head > 30) return null;
    const body = shown.slice(head + 1, end);
    const text = body.join(' ').replace(/\s+/g, ' ');
    if (!/safeguards flagged this session/.test(text)) return null;
    const opt = (n) => body.map((l) => new RegExp(`^\\s*(❯)?\\s*${n}\\. +(\\S.*?)\\s*$`).exec(l)).find(Boolean);
    const one = opt(1), two = opt(2);
    if (!one || !two || !/^Switch to \S/.test(one[2]) || !/^Edit prompt and retry\b/.test(two[2])) return null;
    const category = (/Details: `\[([\w-]+)\]`/.exec(text) || [])[1] || null;
    const offered = one[2].replace(/^Switch to /, '');
    const model = (/^(.+?)'s safeguards flagged this session/.exec(text.trim()) || [])[1] || null;
    return {
        kind: 'safeguard', category, offered, model,
        said: `Claude Code's offer to switch to ${offered} after ${model ? model + "'s" : 'its'} safeguards flagged the session${category ? ` [${category}]` : ''} (Esc: declined, stays on its model)`,
        selected: one[1] ? 1 : two[1] ? 2 : 0, want: 0, keys: '\x1b', ready: true
    };
}

/**
 * The standard question on screen and the keys for it, or null:
 * { kind, said, selected, want, keys, ready }. `ready`: the wanted option is
 * selected and `keys` is Enter; otherwise `keys` are the arrows that bring
 * the selection to it (read again before Enter).
 * rows: the visible rows, index = column. ctx: { goalStatus, goalHeld,
 * threadCwd, accountMoved } — the status of the Codex thread's goal in the account folder
 * it runs in, whether its person put the session's goal on hold, and the
 * folder its history says it last worked in.
 */
function standingStep(rows, agent, ctx = {}) {
    const lines = (rows || []).map((l) => String(l || ''));
    const text = lines.join('\n');
    if (agent === 'claude') {
        const shown = lines.filter((l) => l.trim());
        const safeguard = safeguardStep(shown);
        if (safeguard) return safeguard;
        // The question takes the input box's place, so its "Enter to confirm"
        // ends the screen. The same words higher up, a box below them, are a
        // conversation about it (hop looks for it every 30 s, message or not).
        if (!shown.slice(-3).some((l) => /Enter to confirm/i.test(l))) return null;
        const copy = accountCopyStep(shown, ctx);
        if (copy) return copy;
        const step = limitMenuStep(shown.join('\n'));
        return step ? { kind: 'limit', said: "Claude Code's usage-limit question (1. Stop and wait)", selected: step.selected, want: 1, keys: step.keys, ready: step.selected === 1 } : null;
    }
    if (agent === 'codex' && openElsewhere(lines)) {
        return { kind: 'open-elsewhere', said: "Codex's notice that the conversation is open in another app (f: forked here)", selected: 0, want: 0, keys: 'f', ready: true };
    }
    // (`last`: nothing under it but the rest of its own sentence — no input
    // box, which a conversation about the list would have below it.)
    const shown = lines.filter((l) => l.trim());
    const endsOn = (re) => {
        let i = shown.length - 1;
        while (i >= 0 && !re.test(shown[i])) i--;
        return i >= 0 && shown.length - 1 - i <= 2 && !shown.slice(i + 1).some((l) => /^\s*[›❯>]/.test(l));
    };
    const rules = RULES.filter((r) => r.agent === agent && r.need.every((re) => re.test(text)) && (!r.last || endsOn(r.last)));
    if (!rules.length) return null;
    const menus = readMenus(lines);
    for (const rule of rules) {
        for (const menu of menus) {
            const one = (re) => { const hit = menu.options.filter((o) => re.test(o.text)); return hit.length === 1 ? hit[0] : null; };
            if (!rule.options.every(one)) continue;
            const pick = rule.pick(ctx, menu.options);
            const want = pick && one(pick);
            if (!want) return null; // the question is up, the answer is the person's
            const n = want.n - menu.selected;
            return {
                kind: rule.kind, said: typeof rule.said === 'function' ? rule.said(ctx, want) : rule.said,
                selected: menu.selected, want: want.n,
                keys: n === 0 ? ENTER : (n > 0 ? DOWN : UP).repeat(Math.abs(n)), ready: n === 0
            };
        }
    }
    return null;
}

/**
 * A list to choose from drawn anywhere on screen with its keys named under
 * it ("enter select · esc back"): an app's question, whatever it asks. Its
 * box, if one still shows below, takes no typing while this is up.
 */
function listOnScreen(rows) {
    const lines = (rows || []).map((l) => String(l || ''));
    return readMenus(lines).some((menu) => {
        const last = menu.options[menu.options.length - 1].row;
        for (let r = last + 1; r <= Math.min(lines.length - 1, last + 3); r++) {
            if (/\b(enter|esc)\b/i.test(lines[r].slice(Math.max(0, menu.col - 2)))) return true;
        }
        return false;
    });
}

module.exports = { readMenus, standingStep, listOnScreen, openElsewhere, codexLimitKey, accountCopyStep, safeguardStep, RULES };
