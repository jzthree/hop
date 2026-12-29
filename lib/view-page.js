'use strict';
// What hop adds to a published page as its person opens it: one script
// (view-page.client.js) that keeps the page's data-hop-save controls and,
// on a page opened by its link, offers a reply to the session that made it.
// Only for a browser signed in as the person: a program fetching the file
// gets the file, and a public link never carries it.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SCRIPT_PATH = '/api/views/page-script';
const script = fs.readFileSync(path.join(__dirname, 'view-page.client.js'), 'utf8');
const version = crypto.createHash('sha256').update(script).digest('hex').slice(0, 12);

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Is this a page being opened (a tab or a frame), or hop's phone app, which fetches pages itself and says so? */
function wantsPage(headers = {}) {
    return /^(document|iframe|frame)$/.test(String(headers['sec-fetch-dest'] || '')) || /^[12]$/.test(String(headers['x-hop-page'] || ''));
}

/**
 * hop's phone app fetches a page itself and hands WebKit the bytes, at hop's
 * address and signed in: a wall sent as a header is lost on the way, so for
 * the app every wall is in the bytes. Its builds say so differently ("2",
 * "1", or nothing in a preview); what they share is Apple's own fetcher,
 * which no browser's page is loaded by.
 */
function takesBytes(headers = {}) {
    return /^[12]$/.test(String(headers['x-hop-page'] || '')) || /\bCFNetwork\//.test(String(headers['user-agent'] || ''));
}

/** The script's tag, for the end of a page. */
function tail({ session, name, to }) {
    return `\n<script charset="utf-8" src="${SCRIPT_PATH}?v=${version}" ${data({ session, name, to })}></script>\n`;
}

// ---- what a page's own code can reach ----
// A page's own script must not act as the person reading it: hop's origin
// carries their sign-in. Most pages have none, and stay in hop's origin (the
// reader zooms, searches and follows them) under a policy that runs no script
// but hop's. A page with code of its own runs in an origin of its own, where
// hop's cookies never go; what it may ask for goes through the page around it
// (view-page.client.js): its own controls, another view, a message its person
// confirms. The test errs towards "has code": a miss runs no script at all.
const ACTIVE_RE = /<script|<(?:iframe|object|embed|frame|portal|base|form)\b|<meta\b[^>]*http-equiv\b|(?:[\s/"'])on[a-z]+\s*=|javascript\s*:|\ssrcdoc\s*=/i;
const isActive = (html) => ACTIVE_RE.test(String(html).replace(/data:[a-z/+\-0-9.;=]+,[A-Za-z0-9+/=]+/gi, 'data:'));
const SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals allow-downloads';
const WALLED = { 'Content-Security-Policy': `sandbox ${SANDBOX}` };
const stillPolicy = (nonce) => `script-src ${nonce ? `'nonce-${nonce}'` : "'none'"}; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'`;
const notebookPolicy = (nonce) => `script-src ${nonce ? `'nonce-${nonce}'` : "'none'"}; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'`;

// Walled off, storage and changing the address throw: pages that keep a
// choice or a place there work, without keeping it.
const SHIM = `<script>(()=>{for(const k of ["localStorage","sessionStorage"]){try{window[k].length}catch{const m=new Map();const s={getItem:(x)=>m.has(String(x))?m.get(String(x)):null,setItem:(x,v)=>{m.set(String(x),String(v))},removeItem:(x)=>{m.delete(String(x))},clear:()=>m.clear(),key:(i)=>[...m.keys()][i]??null,get length(){return m.size}};try{Object.defineProperty(window,k,{value:s,configurable:true})}catch{}}}
for(const k of ["pushState","replaceState"]){const f=history[k];history[k]=function(s,t,u){try{return f.call(history,s,t,u)}catch{return f.call(history,s,t)}}}})()</script>`;
/**
 * `add` at the head of a page: after its doctype (before it, the page would
 * be drawn by old rules), and before anything else at all. What comes first
 * is not read as a comment here: a browser may end one sooner than we do, and
 * a policy after the page's first element is no policy.
 */
function atHead(html, add) {
    const m = /^\uFEFF?\s*<!doctype[^>]*>/i.exec(html);
    if (m) return m[0] + add + html.slice(m[0].length);
    return (/^\uFEFF?\s*<!--[\s\S]*?<!doctype/i.test(html) ? '<!doctype html>' : '') + add + html;
}

/** `policy` inside the page itself, for one whose headers are lost on the way (takesBytes). */
const inBytes = (html, policy) => atHead(html, `<meta http-equiv="Content-Security-Policy" content="${esc(policy)}">`);

/** A page's bytes with a policy in them that runs no script at all: for one hop cannot take apart (another encoding, too big, a link's page). */
const stillPrefix = () => `<!doctype html><meta http-equiv="Content-Security-Policy" content="${esc(stillPolicy(null))}">`;

const inline = (p) => JSON.stringify(p).replace(/</g, '\\u003c');
const data = ({ session, name, to }) => `data-hop-view-session="${esc(session)}" data-hop-view-name="${esc(name)}" data-hop-view-to="${esc(to || session)}"`;

/**
 * A published HTML page as its person's browser gets it: { body, headers }.
 * `view`: { session, name, to, title }. `top`: opened by its link, so a page
 * with code of its own is framed by one that has the reply box. `bare`: for
 * hop's phone app, which hands WebKit the bytes without their headers.
 */
function page(html, view, { top = false, bare = false } = {}) {
    if (!isActive(html)) {
        const nonce = crypto.randomBytes(12).toString('base64');
        const policy = stillPolicy(nonce);
        const end = tail(view).replace('<script ', `<script nonce="${nonce}" `);
        return { headers: { 'Content-Security-Policy': policy }, body: (bare ? inBytes(html, policy) : html) + end };
    }
    // Its own origin has no sign-in to fetch hop's script with: it carries it.
    const walled = atHead(html, SHIM) + `\n<script ${data(view)}>${script}</script>\n`;
    if (!top) return { headers: WALLED, body: walled };
    const src = bare ? `srcdoc="${esc(walled)}"` : '';
    return {
        headers: {},
        body: `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>${esc(view.title || view.name)}</title>
<style>:root{color-scheme:light dark}body{margin:0;overflow:hidden;background:light-dark(#fff,#17171c)}iframe{border:0;display:block;width:100vw;height:100vh;height:100dvh}</style></head><body>
<iframe title="${esc(view.title || view.name)}" sandbox="${SANDBOX}" ${src}></iframe>${bare ? '' : `<script>document.querySelector('iframe').src = ${inline(`${view.url}?raw=1`)} + location.hash</script>`}
${tail(view).replace('<script ', '<script data-hop-view-host="1" ')}</body></html>`
    };
}

// An image or a PDF opened by its link has no page to add to: it gets one.
// Not on a phone or tablet, whose browsers show a framed PDF's first page only.
const FRAMED = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp']);
function wantsShell(headers = {}, ext) {
    return headers['sec-fetch-dest'] === 'document' && FRAMED.has(ext) && !/iPhone|iPad|Android|Mobile/i.test(String(headers['user-agent'] || ''));
}
function shell({ title, url, ext, tail: end }) {
    const raw = `${url}?raw=1`;
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<script>if (navigator.maxTouchPoints > 1) location.replace(${inline(raw)} + location.hash)</script>
<style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;background:light-dark(#f4f4f6,#17171c)}
iframe{border:0;width:100vw;height:100vh;display:block}img{max-width:100vw;max-height:100vh;cursor:zoom-in}img.full{max-width:none;max-height:none;cursor:zoom-out}</style></head><body>
${ext === '.pdf'
        ? `<iframe title="${esc(title)}"></iframe><script>document.querySelector('iframe').src = ${inline(raw)} + location.hash</script>`
        : `<img src="${esc(raw)}" alt="${esc(title)}" onclick="this.classList.toggle('full')">`}
${end}</body></html>`;
}

module.exports = { WALLED, isActive, stillPolicy, notebookPolicy, inBytes, page, SCRIPT_PATH, script, version, wantsPage, takesBytes, stillPrefix, tail, wantsShell, shell };
