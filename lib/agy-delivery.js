'use strict';

const fs = require('fs');
const { antigravityTranscript } = require('../scripts/trajectory-extract');

// Start at the end of this conversation *before* the paste. A previous
// identical message can be in the same second as this one.
function start(rec, dataDir) {
    if (!rec?.sessionId) return null;
    try {
        const file = antigravityTranscript(rec.sessionId, { recorded: rec.transcriptPath, dataDir });
        return { sessionId: rec.sessionId, offset: file ? fs.statSync(file).size : 0, at: Date.now() };
    } catch { return null; }
}

// An Enter from the keyboard can submit the paste while hop is still
// verifying it. Look for that exact request, including its sender line.
function received(attempt, rec, dataDir, text) {
    if (!attempt || !rec || attempt.sessionId !== rec.sessionId || !text) return false;
    let fd;
    try {
        const file = antigravityTranscript(rec.sessionId, { recorded: rec.transcriptPath, dataDir });
        if (!file) return false;
        fd = fs.openSync(file, 'r');
        const len = Math.min(512 * 1024, fs.fstatSync(fd).size - attempt.offset);
        if (!(len > 0)) return false;
        const buf = Buffer.alloc(len);
        const n = fs.readSync(fd, buf, 0, len, attempt.offset);
        for (const line of buf.toString('utf8', 0, n).split('\n')) {
            if (!line.includes('USER_INPUT')) continue;
            let step;
            try { step = JSON.parse(line); } catch { continue; }
            if (step.type !== 'USER_INPUT' || step.source !== 'USER_EXPLICIT' || step.status !== 'DONE'
                || !(Date.parse(step.created_at) >= Math.floor(attempt.at / 1000) * 1000)) continue;
            const content = String(step.content || '');
            const request = /^<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>(?:\n|$)/.exec(content);
            if ((request ? request[1] : content) === text) return true;
        }
    } catch { return false; }
    finally { if (fd !== undefined) fs.closeSync(fd); }
    return false;
}

module.exports = { start, received };
