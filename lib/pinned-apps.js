'use strict';
// Apps in the sidebar. A local web server shown through hop (`hop port`) is
// reachable from that session's Views; one its person uses every day — a
// wiki, a dashboard, a notebook — can be pinned (`hop pin`) and then has a
// place of its own in the sidebar strip, beside Answers and Messages, opening
// inside hop. The app stays its own program in its own folder: hop knows a
// port, a label and that it is pinned (kept with the port in ports.json).
// Nothing of any one app is in hop.
// Pure, so it is tested without the daemon.

const LABEL_MAX = 24;

/** A label for the strip: one line, 24 characters at most; `fallback` when there is none. */
function cleanLabel(label, fallback = null) {
    const t = String(label ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX).trim();
    return t || fallback;
}

/** What to call a port session nobody labelled: its name without the session it was shown from ("s_ab12-team-wiki" → "team-wiki"). */
function defaultLabel(name, cfg) {
    const shown = String(cfg?.displayName || name || '');
    const owner = cfg?.attachedTo ? `${cfg.attachedTo}-` : '';
    return cleanLabel(owner && shown.startsWith(owner) ? shown.slice(owner.length) : shown, 'App');
}

/**
 * The port session `ref` names in a store's { name: config }: by its name,
 * the name it is shown under, or its port number. { name } or { error }.
 */
function findPort(sessions, ref) {
    const want = String(ref ?? '').trim();
    if (!want) return { error: 'Which server? Give its name or its port.' };
    const ports = Object.entries(sessions || {}).filter(([, cfg]) => cfg && cfg.type === 'port');
    const named = ports.filter(([name, cfg]) => name === want || cfg.displayName === want);
    if (named.length === 1) return { name: named[0][0] };
    const lc = want.toLowerCase();
    const loose = ports.filter(([name, cfg]) => name.toLowerCase() === lc || String(cfg.displayName || '').toLowerCase() === lc
        || defaultLabel(name, cfg).toLowerCase() === lc);
    if (loose.length === 1) return { name: loose[0][0] };
    const byPort = /^\d{1,5}$/.test(want) ? ports.filter(([, cfg]) => cfg.port === Number(want)) : [];
    if (byPort.length === 1) return { name: byPort[0][0] };
    if (loose.length > 1 || byPort.length > 1) return { error: `More than one server matches "${want}": ${[...loose, ...byPort].map(([name, cfg]) => cfg.displayName || name).join(', ')}. Give its full name.` };
    return { error: `No server shown with hop port matches "${want}". Show it first: hop port <port> [name].` };
}

/** The pinned apps of a store's { name: config }, in the order they were pinned: [{ name, label, target, port }]. */
function pinnedApps(sessions) {
    return Object.entries(sessions || {})
        .filter(([, cfg]) => cfg && cfg.type === 'port' && cfg.pin && cleanLabel(cfg.pin.label))
        .sort((a, b) => (Number(a[1].pin.at) || 0) - (Number(b[1].pin.at) || 0) || a[0].localeCompare(b[0]))
        .map(([name, cfg]) => ({
            name, label: cleanLabel(cfg.pin.label), port: cfg.port,
            // Where the proxy serves it (by the name it is shown under, as its Views row links it).
            target: `/s/${encodeURIComponent(cfg.displayName || name)}/`
        }));
}

module.exports = { LABEL_MAX, cleanLabel, defaultLabel, findPort, pinnedApps };
