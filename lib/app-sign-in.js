'use strict';
// The Mac app signs in the way a browser does. A page inside an app may not
// use passkeys, so the app opens hop's public address in the system's sign-in
// window; the passkey (Touch ID) is given there, and the app is handed a code.
//
//   app      makes a secret, opens /app-sign-in?challenge=<sha256 of it>
//   person   Touch ID on that page: always asked, signed in or not, so a page
//            opened by something else on this Mac signs nothing in by itself
//   hop      hop-mac://signed-in?code=<once, a minute>
//   app      trades the code and its secret for a sign-in of its own
//
// The code alone opens nothing: only who made the secret can use it.
const crypto = require('node:crypto');

const CODE_MS = 60_000;
const CALLBACK = 'hop-mac://signed-in';
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER_RE = /^[A-Za-z0-9_-]{43,128}$/;
const sha = (s) => crypto.createHash('sha256').update(s).digest('base64url');

function createAppSignIn({ now = () => Date.now() } = {}) {
    const codes = new Map(); // sha(code) → { challenge, until }
    return {
        validChallenge: (c) => CHALLENGE_RE.test(String(c || '')),
        /** Where the sign-in window goes once the passkey was given. */
        grant(challenge) {
            for (const [k, v] of codes) if (v.until < now()) codes.delete(k);
            const code = crypto.randomBytes(32).toString('base64url');
            codes.set(sha(code), { challenge, until: now() + CODE_MS });
            return `${CALLBACK}?code=${code}`;
        },
        /** True once, for the app that began it. */
        redeem(code, verifier) {
            const key = sha(String(code || '')), c = codes.get(key);
            if (!c) return false;
            codes.delete(key); // one try, right or wrong
            return c.until >= now() && VERIFIER_RE.test(String(verifier || ''))
                && crypto.timingSafeEqual(Buffer.from(sha(verifier)), Buffer.from(c.challenge));
        }
    };
}

/** The page in the sign-in window. `ready`: a passkey is enrolled for this address. */
function page({ challenge, ready }) {
    const body = ready ? `
<h1>Sign in to hop for Mac</h1>
<p>Continue only if you just pressed Sign in in the hop app.</p>
<button id="go" type="button" autofocus>Continue with Touch&nbsp;ID</button>
<p id="err" role="alert"></p>
<script>
const buf = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
const post = (p, d) => fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) }).then((r) => r.json());
const app = ${JSON.stringify(challenge)}, go = document.getElementById('go'), err = document.getElementById('err');
go.addEventListener('click', async () => {
  err.textContent = ''; go.disabled = true;
  try {
    const o = await post('/api/passkeys/login-options', { app });
    if (!o.ok) throw new Error(o.error);
    const pub = { ...o.options, challenge: buf(o.options.challenge), allowCredentials: o.options.allowCredentials.map((c) => ({ ...c, id: buf(c.id) })) };
    const c = await navigator.credentials.get({ publicKey: pub }), r = c.response;
    const d = await post('/api/passkeys/login', { app, token: o.token, response: {
      id: c.id, rawId: b64(c.rawId), type: c.type, authenticatorAttachment: c.authenticatorAttachment || undefined, clientExtensionResults: c.getClientExtensionResults(),
      response: { clientDataJSON: b64(r.clientDataJSON), authenticatorData: b64(r.authenticatorData), signature: b64(r.signature), userHandle: r.userHandle ? b64(r.userHandle) : undefined } } });
    if (!d.ok) throw new Error(d.error);
    location.href = d.next;
    go.textContent = 'Signed in. You can close this window';
  } catch (e) {
    go.disabled = false;
    err.textContent = e.name === 'NotAllowedError' ? 'Not signed in. Try again when you are ready.' : e.message;
  }
});
</script>` : `
<h1>No passkey for this address yet</h1>
<p>Close this window and choose <b>Use a code instead</b> in the hop app. To use Touch ID next time, open hop in a browser and add a passkey in Settings.</p>`;
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in to hop for Mac</title><style>
:root { color-scheme: light dark; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: light-dark(#fafafa, #17171c); color: light-dark(#18181b, #e7e5ee); }
main { box-sizing: border-box; width: 100%; max-width: 400px; padding: 24px; text-align: center; }
h1 { font-size: 22px; margin: 0 0 8px; } p { margin: 0 0 20px; color: light-dark(#5b5770, #a8a4b8); }
button { font: inherit; font-weight: 600; min-height: 48px; width: 100%; border: 0; border-radius: 8px; background: #7c3aed; color: #fff; cursor: pointer; } button:disabled { opacity: .6; cursor: default; }
button:focus-visible { outline: 3px solid light-dark(#c4b5fd, #a78bfa); outline-offset: 2px; }
#err { margin: 14px 0 0; min-height: 1.5em; color: light-dark(#b42318, #ff8a80); }
</style></head><body><main>${body}</main></body></html>`;
}

module.exports = { createAppSignIn, page, CODE_MS, CALLBACK };
