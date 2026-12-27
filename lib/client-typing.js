'use strict';
// Watch a client's WebSocket for its person TYPING (hay `input` frames),
// without touching the stream. Attaches alone over-count: a browser tab left
// open on a session reconnects all night and every reconnect looked like an
// open. Typing is the honest signal. Terminal auto-replies (cursor reports,
// focus, mouse) are escape sequences, stripped before deciding.
const TERMINAL_SEQ = /\x1b(?:\[[\d;?<>=]*[ -\/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|P[^\x1b]*\x1b\\|[^\[\]P])/g;
function isHumanKeystrokes(data) {
    const rest = String(data || '').replace(TERMINAL_SEQ, '');
    return /[\x20-\x7e\r\x7f\u00a0-\uffff]/.test(rest);
}

/** Read the client's side of the stream as it goes by; onTyping() per typed frame. */
function watchTyping(socket, onTyping) {
    let buf = Buffer.alloc(0);
    let skip = 0;  // bytes of a frame we decided not to read
    socket.on('data', (chunk) => {
        try {
            if (skip) {
                const n = Math.min(skip, chunk.length);
                skip -= n;
                chunk = chunk.subarray(n);
                if (!chunk.length) return;
            }
            buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
            for (;;) {
                if (buf.length < 2) return;
                const b0 = buf[0], b1 = buf[1];
                let len = b1 & 0x7f, off = 2;
                if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
                else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
                const masked = (b1 & 0x80) !== 0;
                const head = off + (masked ? 4 : 0);
                const opcode = b0 & 0x0f;
                const compressed = (b0 & 0x40) !== 0;
                if (opcode !== 1 || compressed || len > 64 * 1024) {
                    // Not a plain text frame we care about: step over it.
                    if (buf.length >= head + len) { buf = buf.subarray(head + len); continue; }
                    skip = head + len - buf.length;
                    buf = Buffer.alloc(0);
                    return;
                }
                if (buf.length < head + len) return;
                const payload = Buffer.from(buf.subarray(head, head + len));
                if (masked) { const m = buf.subarray(off, off + 4); for (let i = 0; i < payload.length; i++) payload[i] ^= m[i & 3]; }
                buf = buf.subarray(head + len);
                const text = payload.toString('utf8');
                if (text.includes('"input"')) {
                    const msg = JSON.parse(text);
                    if (msg && msg.type === 'input' && isHumanKeystrokes(msg.data)) onTyping();
                }
            }
        } catch (e) { buf = Buffer.alloc(0); skip = 0; }  // observe only — never break the stream
    });
}

module.exports = { watchTyping, isHumanKeystrokes };
