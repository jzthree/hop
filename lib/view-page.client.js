// Runs inside a published view (added by lib/view-page.js). Two things:
//
// 1. Controls that remember. Any input, select or textarea with
//    data-hop-save="name" is kept by hop with the view, on every device; its
//    session reads them with `hop view --saved`. Radios share one name.
//    <div data-hop-rate="name" data-max="5"></div> draws a rating.
//    From script: hopView.get(name), hopView.set(name, value), hopView.ready.
// 2. Buttons that reach the session. <button data-hop-send="Run the held-out
//    test"> sends those words to the session that made the page, as a reply.
//    From script: hopView.send(text).
// 3. Opened by its link (not inside hop's own reader, which has a reply box):
//    a Reply button, and the conversation with the session that made it.
//
// A page with code of its own runs walled off from hop (lib/view-page.js), so
// there this asks the page around it — hop's reader, or the plain page hop
// puts around it, which runs this same file as the host — and a message goes
// only once its person has confirmed the exact words there.
(() => {
  const me = document.currentScript;
  if (!me || window.hopView) return;
  const session = me.dataset.hopViewSession, name = me.dataset.hopViewName, to = me.dataset.hopViewTo || session;
  const q = new URLSearchParams({ session, name });
  const walled = window.origin === "null";
  let framed = true;
  try { framed = window.top !== window; } catch { /* framed elsewhere */ }
  // Walled off: asked of the page around, answered by id.
  const asked = new Map();
  let askId = 0;
  const ask = (op, more) => new Promise((done, fail) => {
    const id = ++askId;
    const target = walled ? "*" : location.origin;
    const postMsg = () => window.parent.postMessage({ hopView: 1, id, op, ...more }, target);
    // (`again`: the page around may start listening after this one asks. Never a message twice.)
    asked.set(id, { done, fail, again: op === "send" ? null : postMsg });
    postMsg();
    if (op !== "send") setTimeout(() => { if (asked.delete(id)) fail(new TypeError("no answer")); }, 15000);
  });
  if (framed) window.addEventListener("message", (e) => {
    if (e.source !== window.parent || (!walled && e.origin !== location.origin) || !e.data || e.data.hopView !== 1) return;
    if (e.data.cmd === "host") { for (const x of [...asked.values()]) if (x.again) x.again(); return; }
    const a = asked.get(e.data.id);
    if (!a) return;
    asked.delete(e.data.id);
    if (e.data.error) a.fail(e.data.offline ? new TypeError(e.data.error) : new Error(e.data.error)); else a.done(e.data.result);
  });
  const tellParent = (what) => { if (framed) window.parent.postMessage({ hopView: 1, ...what }, walled ? "*" : location.origin); };
  const post = (path, body, keepalive) => fetch(path, {
    method: "POST", credentials: "same-origin", keepalive: !!keepalive,
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session, name, ...body })
  }).then(async (r) => { const d = await r.json().catch(() => null); 
    // Signed out, hop answers with its sign-in page: not a yes.
    if (!r.ok || !d) throw new Error((d && d.error) || (r.ok ? "sign in to hop again" : "hop said no"));
    return d;
  });

  // hop's own bits, out of reach of the page's styles (and the page of theirs).
  const host = document.createElement("div");
  host.setAttribute("data-hop-view-ui", "");
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `<style>
    :host { all: initial; }
    * { box-sizing: border-box; }
    .hop { --bg:#fff; --ink:#1e1b2e; --mute:#645f78; --line:#dcd9e6; --mine:#7c3aed; --bad:#c62a2f;
      position: fixed; z-index: 2147483000; right: max(12px, env(safe-area-inset-right)); bottom: calc(12px + env(safe-area-inset-bottom));
      font: 400 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: var(--ink);
      display: flex; flex-direction: column; align-items: flex-end; gap: 8px; max-width: calc(100vw - 24px); }
    @media (prefers-color-scheme: dark) { .hop:not(.light) { --bg:#211f2a; --ink:#eceaf3; --mute:#a5a0b6; --line:#3b3747; --bad:#ff8b8e; } }
    .hop.dark { --bg:#211f2a; --ink:#eceaf3; --mute:#a5a0b6; --line:#3b3747; --bad:#ff8b8e; }
    [hidden] { display: none !important; }
    button { font-family: inherit; font-size: 14px; font-weight: 600; line-height: 1; cursor: pointer; border-radius: 9px; border: 1px solid var(--line); background: var(--bg); color: var(--ink); min-height: 40px; padding: 0 14px; }
    button:focus-visible, textarea:focus-visible { outline: 2px solid var(--mine); outline-offset: 1px; }
    .pill { border-radius: 20px; box-shadow: 0 2px 10px rgba(0,0,0,.18); }
    .pill.new { background: var(--mine); border-color: var(--mine); color: #fff; }
    .note { background: var(--bg); border: 1px solid var(--line); border-radius: 9px; padding: 6px 12px; font-size: 13px; color: var(--mute); }
    .bad { color: var(--bad); }
    .box { width: min(440px, calc(100vw - 24px)); max-height: min(70vh, 560px); display: flex; flex-direction: column; gap: 8px; background: var(--bg); border: 1px solid var(--line); border-radius: 14px; padding: 12px; box-shadow: 0 6px 28px rgba(0,0,0,.24); }
    .top { display: flex; align-items: center; gap: 8px; } .top b { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .top button { min-height: 32px; border: 0; padding: 0 8px; color: var(--mute); font-weight: 400; }
    .list { overflow-y: auto; min-height: 0; display: flex; flex-direction: column; gap: 10px; overflow-wrap: anywhere; }
    .msg.user { border-left: 2px solid var(--mine); padding-left: 10px; } .msg.user .text { white-space: pre-wrap; }
    .who { font-size: 12px; color: var(--mute); }
    .text > :first-child { margin-top: 2px; } .text > :last-child { margin-bottom: 0; } .text p, .text ul, .text ol { margin: 6px 0; } .text ul, .text ol { padding-left: 20px; }
    .text h1, .text h2, .text h3, .text h4 { font-size: 1em; margin: 8px 0 4px; } .text pre, .text table { display: block; max-width: 100%; overflow-x: auto; font-size: 13px; } .text img { max-width: 100%; }
    .text code { font: .92em ui-monospace, Menlo, monospace; } .text a { color: inherit; }
    .row { display: flex; gap: 8px; align-items: flex-end; }
    textarea { flex: 1; min-width: 0; font: inherit; color: inherit; background: transparent; border: 1px solid var(--line); border-radius: 9px; padding: 9px 11px; resize: none; max-height: 140px; }
    @media (pointer: coarse) { textarea { font-size: 16px; } }
    .send { background: var(--mine); border-color: var(--mine); color: #fff; } .send:disabled { opacity: .5; cursor: default; }
    .ask { border: 1px solid var(--mine); border-radius: 9px; padding: 10px; display: flex; flex-direction: column; gap: 8px; } .words { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 30vh; overflow-y: auto; }
    @media print { .hop { display: none; } }
  </style><div class="hop">
    <div class="note" role="status" hidden></div>
    <section class="box" aria-label="Replies on this view" hidden>
      <div class="top"><b></b><button type="button" class="close">Close</button></div>
      <div class="list"></div>
      <div class="error bad" role="alert" hidden></div>
      <div class="ask" role="alertdialog" aria-label="Send this?" hidden><div class="who">This page wants to send:</div><div class="text words"></div><div class="row"><button type="button" class="yes send">Send</button><button type="button" class="no">Don't send</button></div></div>
      <div class="row write"><textarea rows="1"></textarea><button type="button" class="send" disabled>Send</button></div>
    </section>
    <button type="button" class="pill" hidden>Reply</button>
  </div>`;
  const $ = (s) => root.querySelector(s);
  const theme = new URLSearchParams(location.search).get("theme");
  if (theme === "light" || theme === "dark") $(".hop").classList.add(theme);
  (document.body || document.documentElement).appendChild(host);
  // Typing here is not the page's shortcut.
  for (const t of ["keydown", "keyup", "keypress"]) host.addEventListener(t, (e) => e.stopPropagation());

  // ---- controls that remember ----
  let noteTimer = 0;
  const note = (text, bad) => {
    const n = $(".note");
    clearTimeout(noteTimer);
    n.textContent = text; n.classList.toggle("bad", !!bad); n.hidden = false;
    if (!bad) noteTimer = setTimeout(() => { n.hidden = true; }, 1400);
  };
  const saved = new Map();
  let unsent = {}, sendTimer = 0, busy = false, filling = false, sent = Promise.resolve();
  const flush = (leaving) => {
    clearTimeout(sendTimer);
    sendTimer = 0;
    if (!Object.keys(unsent).length || (busy && !leaving)) return sent;
    const values = unsent;
    unsent = {}; busy = true;
    return sent = (walled ? ask("save", { values }) : post("/api/views/saved", { values }, leaving)).then(() => { note("Saved"); }, (e) => {
      if (!(e instanceof TypeError)) { note(`Not saved: ${e.message}`, true); return; }
      // Kept, and tried again; what was set since wins.
      unsent = { ...values, ...unsent };
      note("Not saved yet: hop didn't answer", true);
      sendTimer = setTimeout(flush, 5000);
    }).finally(() => { busy = false; if (Object.keys(unsent).length && !sendTimer) sendTimer = setTimeout(flush, 300); });
  };
  const save = (key, value, wait) => {
    if (!key) return;
    if (value === null) saved.delete(key); else saved.set(key, value);
    unsent[key] = value;
    clearTimeout(sendTimer);
    sendTimer = setTimeout(flush, wait);
  };
  const keyOf = (el) => el.getAttribute("data-hop-save") || el.name || "";
  const same = (key) => [...document.querySelectorAll("[data-hop-save]")].filter((x) => keyOf(x) === key);
  // Several checkboxes of one name are one list of the ticked ones' values.
  const read = (el) => {
    const key = keyOf(el);
    if (el.type === "checkbox") {
      const all = same(key).filter((x) => x.type === "checkbox");
      return all.length > 1 ? all.filter((x) => x.checked).map((x) => x.value) : el.checked;
    }
    if (el.type === "radio") return el.checked ? el.value : undefined;
    if (el.multiple && el.options) return [...el.selectedOptions].map((o) => o.value);
    if (el.type === "number" || el.type === "range") return el.value === "" ? null : Number(el.value);
    return el.value;
  };
  const KINDS = "input[data-hop-save]:not([type=password]):not([type=file]), select[data-hop-save], textarea[data-hop-save]";
  const fill = (el) => {
    if (!el.matches(KINDS) || el === document.activeElement) return;
    const key = keyOf(el);
    if (!saved.has(key)) return;
    const v = saved.get(key);
    const was = JSON.stringify([el.checked, el.value, read(el)]);
    if (el.type === "checkbox") el.checked = Array.isArray(v) ? v.includes(el.value) : v === true;
    else if (el.type === "radio") el.checked = el.value === String(v);
    else if (el.multiple && el.options) for (const o of el.options) o.selected = Array.isArray(v) && v.includes(o.value);
    else el.value = String(v);
    if (JSON.stringify([el.checked, el.value, read(el)]) === was) return;
    // The page's own filters and counts follow, as if it were done by hand.
    filling = true;
    try { for (const t of ["input", "change"]) el.dispatchEvent(new Event(t, { bubbles: true })); } finally { filling = false; }
  };
  const drawRate = (box) => {
    const key = box.getAttribute("data-hop-rate"), max = Math.min(10, Math.max(2, Number(box.dataset.max) || 5));
    if (!box.dataset.hopDrawn) {
      box.dataset.hopDrawn = "1";
      box.setAttribute("role", "group");
      if (!box.hasAttribute("aria-label")) box.setAttribute("aria-label", key);
      for (let i = 1; i <= max; i++) {
        const b = document.createElement("button");
        b.type = "button"; b.textContent = String(i); b.setAttribute("aria-label", `${i} of ${max}`);
        b.style.cssText = "font-family:inherit;font-size:15px;font-weight:600;line-height:1;min-width:40px;min-height:40px;margin:0 6px 6px 0;border-radius:9px;border:1px solid currentColor;cursor:pointer;color:inherit;background:transparent";
        // The same one again takes it back.
        b.onclick = () => { save(key, saved.get(key) === i ? null : i, 0); drawRate(box); };
        box.appendChild(b);
      }
    }
    [...box.querySelectorAll("button")].forEach((b, i) => {
      const on = saved.get(key) === i + 1;
      b.setAttribute("aria-pressed", String(on));
      b.style.background = on ? "#7c3aed" : "transparent"; b.style.color = on ? "#fff" : "inherit";
    });
  };
  const dress = (at) => {
    if (at.nodeType !== 1 && at !== document) return;
    if (at.matches && at.matches("[data-hop-save]")) fill(at);
    at.querySelectorAll("[data-hop-save]").forEach(fill);
    if (at.matches && at.matches("[data-hop-rate]")) drawRate(at);
    at.querySelectorAll("[data-hop-rate]").forEach(drawRate);
  };
  const onSet = (e) => {
    const el = e.target;
    if (filling || !el || !el.matches || !el.matches(KINDS)) return;
    const v = read(el);
    if (v !== undefined) save(keyOf(el), v, e.type === "input" && /^(textarea|text|search|range|number)$/.test(el.type) ? 700 : 0);
  };
  document.addEventListener("input", onSet, true);
  document.addEventListener("change", onSet, true);
  const fetchSaved = () => fetch(`/api/views/saved?${q}`, { cache: "no-store", credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null));
  const load = () => (walled ? ask("load") : fetchSaved()).then((d) => {
      if (!d || !d.values) return;
      for (const k of [...saved.keys()]) if (!(k in d.values) && !(k in unsent)) saved.delete(k);
      for (const [k, v] of Object.entries(d.values)) if (!(k in unsent)) saved.set(k, v);
      dress(document);
    }).catch(() => { /* as the page has them */ });
  const ready = load();
  // Controls the page draws later.
  const start = () => {
    dress(document);
    new MutationObserver((ms) => { for (const m of ms) m.addedNodes.forEach((n) => { if (n !== host && n.nodeType === 1) dress(n); }); })
      .observe(document.documentElement, { childList: true, subtree: true });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
  window.addEventListener("pagehide", () => flush(true));
  window.hopView = {
    ready, get: (k) => saved.get(k), all: () => Object.fromEntries(saved),
    set: (k, v) => { save(String(k), v === undefined ? null : v, 0); dress(document); },
    send: (text) => sendWords(text)
  };

  // ---- buttons that reach the session ----
  let onSent = () => {};
  // Top-level confirmation in hop's own shadow DOM (set up below when !framed).
  let confirmTop = null;
  const sendWords = (text) => {
    const said = String(text || "").trim().slice(0, 8000);
    if (!said) return Promise.reject(new Error("Nothing to send"));
    // Always confirm the exact words outside the page's CSS before sending:
    // inside ViewsPanel via the parent bridge, or in hop's shadow-DOM dialog at top level.
    const deliver = () => (framed
      ? ask("send", { text: said })
      : confirmTop
        ? confirmTop(said)
        : Promise.reject(new Error("confirmation unavailable")));
    return flush().then(deliver).then(() => { note(`Sent to ${to}`); });
  };
  document.addEventListener("click", (e) => {
    const b = e.target && e.target.closest && e.target.closest("[data-hop-send]");
    // A finger or a key, not a script's click().
    if (!b || !e.isTrusted || b.disabled || b.dataset.hopBusy) return;
    e.preventDefault();
    b.dataset.hopBusy = "1";
    sendWords(b.getAttribute("data-hop-send") || b.textContent).catch((x) => {
      if (x.message !== "cancelled") note(`Not sent: ${x instanceof TypeError ? "hop didn't answer" : x.message}`, true);
    }).finally(() => { delete b.dataset.hopBusy; });
  }, true);

  // Walled off, the page around cannot see in: how far down it was read, and
  // a link to another view, which has no sign-in from here.
  if (walled) {
    let told = -1;
    const pct = () => {
      const d = document.scrollingElement || document.documentElement;
      const p = d.scrollHeight <= innerHeight + 4 ? 100 : Math.round(Math.min(100, (d.scrollTop + innerHeight) / d.scrollHeight * 100));
      if (p !== told) { told = p; tellParent({ op: "seen", pct: p }); }
    };
    setInterval(pct, 1000);
    document.addEventListener("click", (e) => {
      if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target && e.target.closest && e.target.closest("a[href]");
      if (!a || a.hasAttribute("download") || !/\/view\/[^/]+\/[^/]+/.test(a.href)) return;
      e.preventDefault();
      // "other.html", written next to this file, resolves under this page's own address.
      tellParent({ op: "open", href: a.href.replace(/(\/view\/[^/?#]+\/)[^/?#]+\/(?!inline(?:[?#]|$))([^/?#]+)(?=[?#]|$)/, "$1$2/inline") });
    });
  }

  // Inside hop's reader (which says so) its zoom and find work on the page: the
  // gestures and keys are passed out, a search passed in.
  if (walled) {
    let on = false;
    const typing = (el) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || ""));
    const listen = () => {
      // What was under the fingers goes back under them once the page has rewrapped.
      let anchor = null, gesture = 0, touch = 0;
      const zoom = (factor, x, y) => {
        if (!anchor) {
          const el = document.elementFromPoint(x, y), r = el && el !== document.body && el !== document.documentElement && el.getBoundingClientRect();
          if (r && r.width && r.height) anchor = { el, fx: (x - r.left) / r.width, fy: (y - r.top) / r.height, x, y, w: innerWidth };
        }
        tellParent({ op: "zoom", factor });
      };
      addEventListener("resize", () => requestAnimationFrame(() => {
        const a = anchor;
        anchor = null;
        if (!a || !a.el.isConnected) return;
        const r = a.el.getBoundingClientRect(), k = innerWidth / a.w;
        scrollBy(r.left + a.fx * r.width - a.x * k, r.top + a.fy * r.height - a.y * k);
      }));
      const hot = { passive: false };
      addEventListener("wheel", (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const d = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
        if (!gesture) zoom(Math.exp(-Math.max(-25, Math.min(25, d)) / 100), e.clientX, e.clientY);
      }, hot);
      addEventListener("gesturestart", (e) => { e.preventDefault(); if (!touch) gesture = 1; }, hot);
      addEventListener("gesturechange", (e) => { e.preventDefault(); if (gesture && !touch && e.scale > 0) { zoom(e.scale / gesture, e.clientX, e.clientY); gesture = e.scale; } }, hot);
      addEventListener("gestureend", (e) => { e.preventDefault(); gesture = 0; }, hot);
      const apart = (t) => Math.hypot(t[0].screenX - t[1].screenX, t[0].screenY - t[1].screenY);
      addEventListener("touchstart", (e) => { if (e.touches.length === 2) { touch = apart(e.touches); gesture = 0; } }, { passive: true });
      addEventListener("touchmove", (e) => {
        if (!touch || e.touches.length !== 2) return;
        e.preventDefault();
        const [a, b] = e.touches, d = apart(e.touches);
        zoom(d / touch, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
        touch = d;
      }, hot);
      for (const t of ["touchend", "touchcancel"]) addEventListener(t, (e) => { if (e.touches.length < 2) touch = 0; });
      addEventListener("keydown", (e) => {
        const mod = (e.metaKey || e.ctrlKey) && !e.altKey, k = e.key.toLowerCase();
        const find = mod && ((k === "f" && !e.shiftKey) || (finding && k === "g")) || (finding && k === "escape");
        if (!find && (e.altKey || !/^[-+=_0−]$/.test(e.key) || (!mod && typing(e.target)))) return;
        e.preventDefault(); e.stopPropagation();
        tellParent({ op: "key", key: e.key, mod, shift: e.shiftKey });
      }, true);
    };
    // The browser's own search: the current match, painted.
    let finding = false;
    const paint = (r) => {
      try {
        if (!r) { CSS.highlights.delete("hop-find-current"); return; }
        if (!document.getElementById("hop-find-style")) {
          const s = document.createElement("style");
          s.id = "hop-find-style"; s.textContent = "::highlight(hop-find-current){background:#ff9632;color:#111}";
          document.head.appendChild(s);
        }
        CSS.highlights.set("hop-find-current", new Highlight(r));
      } catch { /* an engine without it: the selection shows it */ }
    };
    addEventListener("message", (e) => {
      const m = e.data;
      if (e.source !== window.parent || !m || m.hopView !== 1) return;
      if (m.cmd === "reader" && !on) { on = true; listen(); }
      else if (m.cmd === "find") {
        const q = String(m.q || "").trim(), sel = getSelection();
        finding = !!m.open;
        if (!q) { paint(null); return; }
        // Typing goes on from where it is; Enter from past it.
        if (!m.dir && sel.rangeCount) sel.collapseToStart();
        const hit = window.find(q, false, m.dir < 0, true);
        const r = hit && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
        paint(r);
        tellParent({ op: "found", hit: !!r });
      }
    });
    tellParent({ op: "hello" });
  }

  // ---- reply, on a page opened by its link ----
  if (framed) {
    document.addEventListener("visibilitychange", () => { if (document.hidden) flush(true); else void load(); });
    return;
  }
  const pill = $(".pill"), box = $(".box"), list = $(".list"), text = $("textarea"), send = $(".write .send"), error = $(".error");
  const draftKey = `hop-reply:${session}/${name}`;
  const STATUS = { queued: "waiting for the agent to be free", sent: "sent, being worked on", failed: "not delivered: see the session's queue", cancelled: "taken back" };
  let items = [], sending = false, shown = "";
  $(".top b").textContent = to;
  text.setAttribute("aria-label", `Reply to ${to}`);
  text.placeholder = `Reply to ${to}`;
  try { text.value = sessionStorage.getItem(draftKey) || ""; } catch { /* private window */ }
  const grow = () => { text.style.height = "auto"; text.style.height = `${Math.min(text.scrollHeight + 2, 140)}px`; send.disabled = sending || !text.value.trim(); };
  const draw = () => {
    const open = !box.hidden, fresh = items.filter((i) => i.unread).length;
    pill.hidden = open;
    pill.classList.toggle("new", fresh > 0);
    pill.textContent = fresh ? (fresh === 1 ? "New answer" : `${fresh} new answers`) : items.length ? `Reply (${items.length})` : "Reply";
    const now = JSON.stringify(items.map((i) => [i.id, i.status]));
    if (now !== shown) {
      shown = now;
      list.textContent = "";
      for (const i of items) {
        const m = document.createElement("div"), who = document.createElement("div"), t = document.createElement("div");
        m.className = `msg ${i.role}`; who.className = "who"; t.className = "text";
        const at = new Date(i.at), today = at.toDateString() === new Date().toDateString();
        who.textContent = `${i.role === "user" ? "You" : to} · ${at.toLocaleString([], { ...(today ? {} : { month: "short", day: "numeric" }), hour: "numeric", minute: "2-digit" })}${STATUS[i.status] ? ` · ${STATUS[i.status]}` : ""}`;
        // The agent's words come as hop's own Markdown, all of it escaped.
        if (i.html) t.innerHTML = i.html; else t.textContent = i.text || "The turn ended without words. Open the session to see what it did.";
        t.querySelectorAll("a[href]").forEach((a) => { a.target = "_blank"; a.rel = "noopener"; });
        m.append(who, t); list.appendChild(m);
      }
      list.scrollTop = list.scrollHeight;
    }
    list.hidden = !items.length;
    if (open && fresh && !document.hidden) { items.forEach((i) => { i.unread = false; }); void post("/api/views/threads/seen", {}).catch(() => {}); }
  };
  const talk = () => fetch(`/api/views/threads?${q}&html=1`, { cache: "no-store", credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : null)).then((d) => { if (d && Array.isArray(d.items)) { items = d.items; draw(); } }).catch(() => {});
  const waiting = () => items.some((i) => i.status === "queued" || i.status === "sent");
  setInterval(() => { if (!document.hidden && waiting()) void talk(); }, 3000);
  const show = (on) => { box.hidden = !on; draw(); if (on) { grow(); list.scrollTop = list.scrollHeight; text.focus(); } else pill.focus(); };
  const go = () => {
    const said = text.value.trim();
    if (!said || sending) return;
    sending = true; error.hidden = true; send.textContent = "Sending…"; grow();
    // The page's controls first: the session may read them for this reply.
    flush().then(() => post("/api/views/reply", { text: said })).then((d) => {
      text.value = "";
      try { sessionStorage.removeItem(draftKey); } catch { /* private window */ }
      items = [...items, d.item]; draw();
    }, (e) => { error.textContent = e instanceof TypeError ? "hop didn't answer. Your reply is still here; try again." : e.message; error.hidden = false; })
      .finally(() => { sending = false; send.textContent = "Send"; grow(); });
  };
  onSent = (item) => { items = [...items, item]; if (box.hidden) { box.hidden = false; grow(); } draw(); };

  // The host of a walled-off page: what it asks for, about this view only.
  const frame = me.dataset.hopViewHost ? document.querySelector("iframe") : null;
  let answerAsk = null;
  confirmTop = (words) => new Promise((yes, no) => {
    const clean = String(words || "").trim().slice(0, 8000);
    if (!clean || answerAsk) { no(new Error(clean ? "answer the one before first" : "nothing to send")); return; }
    $(".words").textContent = clean;
    $(".ask").hidden = false; show(true); $(".ask .no").focus();
    answerAsk = (go) => {
      answerAsk = null; $(".ask").hidden = true;
      if (!go) { no(new Error("cancelled")); return; }
      post("/api/views/reply", { text: clean, button: true }).then((d) => { onSent(d.item); yes({ ok: true }); }, no);
    };
  });
  // Its keys are the page's, as if it were the whole tab.
  if (frame) frame.addEventListener("load", () => { if (box.hidden) frame.focus(); });
  if (frame) window.addEventListener("message", (e) => {
    const m = e.data;
    if (e.source !== frame.contentWindow || !m || m.hopView !== 1) return;
    const reply = (p) => p.then((result) => frame.contentWindow.postMessage({ hopView: 1, id: m.id, result }, "*"),
      (x) => frame.contentWindow.postMessage({ hopView: 1, id: m.id, error: x.message, offline: x instanceof TypeError }, "*"));
    if (m.op === "load") reply(fetchSaved());
    else if (m.op === "save") reply(post("/api/views/saved", { values: m.values }, true));
    else if (m.op === "open") { try { const u = new URL(m.href, location.href); if (u.origin === location.origin && /^\/view\/[^/]+\/[^/]+/.test(u.pathname)) location.href = u.href; } catch { /* not a link */ } }
    else if (m.op === "send") reply(confirmTop(m.text));
  });
  if (frame) frame.contentWindow.postMessage({ hopView: 1, cmd: "host" }, "*");
  $(".ask .yes").onclick = () => answerAsk && answerAsk(true);
  $(".ask .no").onclick = () => answerAsk && answerAsk(false);
  pill.onclick = () => show(true);
  $(".close").onclick = () => { if (answerAsk) answerAsk(false); show(false); };
  send.onclick = go;
  text.oninput = () => { grow(); try { if (text.value) sessionStorage.setItem(draftKey, text.value); else sessionStorage.removeItem(draftKey); } catch { /* private window */ } };
  box.onkeydown = (e) => {
    if (e.key === "Escape") { e.preventDefault(); if (answerAsk) answerAsk(false); show(false); return; }
    if (e.target !== text || e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    // On a touch keyboard Enter is a new line, and the button sends.
    if (matchMedia("(pointer: coarse)").matches && !e.metaKey && !e.ctrlKey) return;
    e.preventDefault();
    go();
  };
  document.addEventListener("visibilitychange", () => { if (document.hidden) flush(true); else { void load(); void talk(); } });
  draw();
  void talk();
})();
