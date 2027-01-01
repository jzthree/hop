'use strict';
/**
 * The flags of a recorded launch worth keeping on a resume. `alone` are kept
 * as they are, `valued` with their value, each once (the later one stands).
 * Reading stops at the first word that is not a flag of these or another
 * `--flag value`: from there on it is a prompt, whose words are not flags.
 */
function keptFlags(launchCmd, { alone = [], valued = [], skip = [] }) {
    const argv = String(launchCmd || '').trim().split(/\s+/).slice(1);
    const keep = new Map();
    for (let i = 0; i < argv.length; i++) {
        const [flag, inline] = argv[i].split(/=(.*)/s);
        if (!flag.startsWith('-')) break;
        if (alone.includes(flag)) keep.set(flag, flag);
        else if (valued.includes(flag) || skip.includes(flag)) {
            const v = inline ?? argv[++i];
            // (Plain words only: this goes back into a shell.)
            if (valued.includes(flag) && v && /^[\w.:@/+-]+$/.test(v)) keep.set(flag, `${flag} ${v}`);
        }
    }
    return [...keep.values()];
}
module.exports = { keptFlags };
