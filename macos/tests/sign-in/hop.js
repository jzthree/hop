'use strict';
// A private hop for sign-in.sh: start | code | stop <dir>. Stub agents, no tunnel.
const fs = require('node:fs'), path = require('node:path'), { spawn } = require('node:child_process');
const [what, dir] = process.argv.slice(2), home = path.join(dir, 'home'), bin = path.join(dir, 'bin');
const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(home, f), 'utf8')); } catch (e) { return null; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
    if (what === 'code') return console.log(require('otplib').authenticator.generate(fs.readFileSync(path.join(home, '.auth_secret'), 'utf8').trim()));
    if (what === 'start') {
        fs.mkdirSync(home); fs.mkdirSync(bin);
        for (const b of ['claude', 'codex', 'agy', 'cloudflared']) fs.writeFileSync(path.join(bin, b), '#!/bin/bash\nsleep 600\n', { mode: 0o755 });
        const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(HOP|HAY)_/.test(k)));
        Object.assign(env, { HOME: dir, HOP_HOME: home, HOP_NO_TUNNEL: '1', HOP_NO_UPDATE_CHECK: '1', HOP_ALLOW_TOTP_ONLY: '1', PATH: `${bin}:${process.env.PATH}` });
        const d = spawn(process.execPath, [path.join(__dirname, '../../../hop'), '--daemon'], { env, stdio: 'ignore', detached: true });
        fs.writeFileSync(path.join(dir, 'pid'), String(d.pid)); d.unref();
        for (let i = 0; i < 100; i++) { await wait(200); if (read('.tunnel-state')?.port) return; }
        throw new Error('the private hop did not start');
    }
    const pid = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8')), kill = (p, s) => { try { process.kill(p, s); } catch (e) { /* gone */ } };
    kill(pid, 'SIGTERM'); await wait(1500);
    // What it started, each by the pid it wrote down.
    for (const f of fs.readdirSync(home).filter((x) => /state|pid/.test(x))) for (const k of ['pid', 'keeperPid']) { const p = read(f)?.[k]; if (Number.isInteger(p) && p > 1) kill(p, 'SIGKILL'); }
    kill(pid, 'SIGKILL');
})().catch((e) => { console.error(e.message); process.exit(1); });
