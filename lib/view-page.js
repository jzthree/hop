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
    return /^(document|iframe|frame)$/.test(String(headers['sec-fetch-dest'] || '')) || headers['x-hop-page'] === '1';
}

/** The script's tag, for the end of a page. */
function tail({ session, name, to }) {
    return `\n<script charset="utf-8" src="${SCRIPT_PATH}?v=${version}" data-hop-view-session="${esc(session)}" data-hop-view-name="${esc(name)}" data-hop-view-to="${esc(to || session)}"></script>\n`;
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
<script>if (navigator.maxTouchPoints > 1) location.replace(${JSON.stringify(raw).replace(/</g, '\\u003c')} + location.hash)</script>
<style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;background:light-dark(#f4f4f6,#17171c)}
iframe{border:0;width:100vw;height:100vh;display:block}img{max-width:100vw;max-height:100vh;cursor:zoom-in}img.full{max-width:none;max-height:none;cursor:zoom-out}</style></head><body>
${ext === '.pdf'
        ? `<iframe title="${esc(title)}"></iframe><script>document.querySelector('iframe').src = ${JSON.stringify(raw).replace(/</g, '\\u003c')} + location.hash</script>`
        : `<img src="${esc(raw)}" alt="${esc(title)}" onclick="this.classList.toggle('full')">`}
${end}</body></html>`;
}

module.exports = { SCRIPT_PATH, script, version, wantsPage, tail, wantsShell, shell };
