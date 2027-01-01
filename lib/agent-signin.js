'use strict';
// Signing in to an agent account from hop's Accounts page.
//
// The daemon runs the agent's own sign-in in a terminal of its own —
//   Claude Code   claude auth login
//   Codex         codex login
//   Antigravity   agy (its first screen asks how to sign in)
// — and the page shows what matters from it: the sign-in link (to open, or
// to copy into a private window when the browser is signed in to someone
// else), a box for the code a sign-in page may hand back, and the CLI's last
// lines. This module reads the CLI's output; it is pure, so it is tested
// without running anything.

/** A terminal's output as plain lines: no colours, cursor moves or links. */
function plainText(raw) {
    return String(raw || '')
        // OSC (window titles, hyperlinks): ESC ] … BEL or ESC \
        .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
        // CSI sequences
        .replace(/\x1b\[[0-9;?<>=!]*[ -/]*[@-~]/g, '')
        // Other two-character escapes (charset, keypad)
        .replace(/\x1b[()*+][A-Za-z0-9]|\x1b[=>78DEHMNOZc]/g, '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}

// Where each agent sends a person to sign in.
const AUTH_URL = {
    claude: /^https:\/\/(?:[a-z0-9-]+\.)*(?:claude\.ai|claude\.com|anthropic\.com)\/\S*(?:oauth|authorize)/i,
    codex: /^https:\/\/auth\.openai\.com\/\S*(?:oauth|authorize)/i,
    antigravity: /^https:\/\/accounts\.google\.com\/\S*oauth/i
};

/** Every https link in the output, including those hidden in terminal hyperlinks. */
function linksIn(raw) {
    const text = String(raw || '');
    const out = [];
    const push = (u) => {
        const clean = u.replace(/[)\]}>"'.,;│|]+$/, '');
        if (clean.length > 12 && !out.includes(clean)) out.push(clean);
    };
    for (const m of text.matchAll(/\x1b\]8;[^;\x07\x1b]*;(https:\/\/[^\x07\x1b]+)(?:\x07|\x1b\\)/g)) push(m[1]);
    for (const m of plainText(text).matchAll(/https:\/\/[^\s"'<>│|]+/g)) push(m[0]);
    return out;
}

/** The sign-in link for an agent: its auth host, the longest (most complete) seen. */
function signInLink(agent, raw) {
    const re = AUTH_URL[agent];
    const found = linksIn(raw).filter((u) => (re ? re.test(u) : /oauth|authorize/i.test(u)));
    return found.sort((a, b) => b.length - a.length)[0] || null;
}

// agy's menu with its marker on signing in with a Google account, whatever it
// calls that: "Google OAuth", or "Continue with Google" since 1.6. Enter takes
// the marked line, so the marker has to be on it.
const GOOGLE_CHOSEN = /^[^\S\n]*[>❯›][^\S\n]*\d+\.[^\n]*\bGoogle\b(?! Cloud)/im;

// The CLI's last lines worth reading: no rules drawn with box characters,
// nothing a page has to scroll sideways for.
const lastLines = (text, n) => text.split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim() && !/^[\s─━═│┃┌┐└┘├┤┬┴┼╭╮╯╰▄▀█░▒▓⣀-⣿.·•-]+$/.test(l))
    .map((l) => (l.length > 200 ? `${l.slice(0, 199)}…` : l))
    .slice(-n);

/** Google's page to verify an account it refused, from agy's screen. */
function verifyLink(raw) {
    const named = plainText(raw).match(/Verify account:\s*(https:\/\/(?:[a-z0-9-]+\.)*google\.com\/[^\s"'<>│|]+)/i);
    return named ? named[1] : linksIn(raw).find((u) => /^https:\/\/accounts\.google\.com\/(?!o\/oauth2)/i.test(u)) || null;
}

/**
 * agy's "Select a plan" menu, once the account is known: its choices, and how
 * far each is from the marked one (the menu moves by arrow keys). Null when
 * there is none, or it isn't drawn whole yet.
 */
function planMenu(raw) {
    const text = plainText(raw);
    const at = text.lastIndexOf('Select a plan');
    if (at < 0) return null;
    const options = [];
    let marked = -1;
    for (const m of text.slice(at).matchAll(/^[^\S\n]*([>❯›])?[^\S\n]*(\d+)\.[^\S\n]+(\S[^\n]*)$/gm)) {
        if (Number(m[2]) !== options.length + 1) break;
        if (m[1]) marked = options.length;
        options.push(m[3].trim().slice(0, 120));
    }
    return marked < 0 ? null : options.map((label, i) => ({ label, moves: i - marked }));
}

/**
 * What a sign-in's output says now:
 *   url            the link to sign in at
 *   wantsCode      the CLI is asking for a code from the sign-in page
 *   chooseMethod   agy's first screen: which way to sign in (a Google account is the one marked)
 *   succeeded      the CLI said it is signed in
 *   lines          its last lines, links shortened, for the page
 */
function readSignIn(agent, raw) {
    const text = plainText(raw);
    const tail = text.slice(-6000);
    const url = signInLink(agent, raw);
    const succeeded = agent === 'claude' ? /Login successful|Successfully logged in|Logged in as/i.test(tail)
        : agent === 'codex' ? /Successfully logged in/i.test(tail)
        : /authenticated successfully as|Signed in as/i.test(tail);
    const wantsCode = !succeeded && /paste (?:the |an |your )?(?:authori[sz]ation )?code|code here|enter (?:the )?code/i.test(tail);
    // (Once its link is out, the choice was made.)
    const chooseMethod = agent === 'antigravity' && !url && /Select login method/i.test(tail) && GOOGLE_CHOSEN.test(tail);
    const lines = lastLines(tail, 14).map((l) => l.replace(/https:\/\/\S{40,}/g, (u) => `${u.slice(0, 36)}…`));
    return { url, wantsCode, chooseMethod, succeeded, lines };
}

// "codex login status" writes to stderr, sometimes alongside warnings.
// A timeout or a broken CLI during an update says nothing about the login.
function codexLoginStatus(stdout, stderr, err) {
    if (err && (err.killed || err.signal || err.code !== 1)) return null;
    const lines = plainText(`${stdout || ''}\n${stderr || ''}`).split('\n').map((line) => line.trim());
    if (lines.some((line) => /^not logged in[.!]?$/i.test(line))) return false;
    if (!err && lines.some((line) => /^logged in(?: (?:using|with|as) .+)?[.!]?$/i.test(line))) return true;
    return null;
}

// This message also goes to the daemon log. Never copy a line that could
// include the authorization code pasted at the prompt.
function loginFailure(agent, raw, exitCode) {
    if (agent === 'claude' && /couldn['’]t save your login\..{0,40}keychain/i.test(plainText(raw).slice(-6000))) {
        return "Claude couldn't save the login. Check that your Mac's login Keychain is unlocked and Hop can access it.";
    }
    return `${agent} login stopped (exit ${exitCode})`;
}

/** A code or line the person typed for the CLI: one line, printable, bounded. */
function cleanInput(text) {
    const s = String(text || '').replace(/[\r\n]+/g, ' ').replace(/[\x00-\x1f\x7f]/g, '').trim();
    return s.length > 0 && s.length <= 2000 ? s : null;
}

module.exports = { verifyLink, planMenu, plainText, linksIn, signInLink, readSignIn, codexLoginStatus, loginFailure, cleanInput, AUTH_URL };
