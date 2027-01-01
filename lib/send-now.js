'use strict';
// What Enter does while an agent works, and the key that sends right away.
//
//   Codex        Enter joins the turn now. Tab queues.
//   Claude       Enter queues: read after the current step. Ctrl+X Ctrl+S
//                sends what is queued now (2.1.275 on; before that, Ctrl+S
//                alone would stash the draft, so it is never pressed there).
//   Antigravity  Enter queues until the turn ends, unless its own setting
//                says otherwise. Option+M does the opposite of the setting.
const agents = require('./agents');
const CLAUDE_SEND_NOW = ['\x18', '\x13'];
const CLAUDE_SEND_NOW_SINCE = [2, 1, 275];

function claudeSendsNow(version) {
    const v = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version || ''));
    if (!v) return false;
    for (let i = 0; i < 3; i++) {
        const d = Number(v[i + 1]) - CLAUDE_SEND_NOW_SINCE[i];
        if (d) return d > 0;
    }
    return true;
}
const agySendsNow = (settings) => settings?.queuedMessages === 'send-immediately';

/** 'now' or 'queue': what the agent's own Enter does during a turn. */
const onEnter = (agent, agySettings) => agents.get(agent)?.enter === 'now' || agent === 'codex' || (agent === 'antigravity' && agySendsNow(agySettings)) ? 'now' : 'queue';

/** The key that submits what hop typed. (Claude's own send-now key follows its Enter.) */
function submitKey({ agent, busy, sendNow, agySettings }) {
    if (busy && !sendNow && agents.get(agent)?.queueKey) return agents.get(agent).queueKey;
    if (busy && agent === 'codex' && !sendNow) return '\t';
    if (busy && agent === 'antigravity' && sendNow && !agySendsNow(agySettings)) return '\x1bm';
    return '\r';
}

module.exports = { CLAUDE_SEND_NOW, claudeSendsNow, agySendsNow, onEnter, submitKey };
