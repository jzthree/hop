/* Hop wiki reader. Pages are Markdown; every paragraph can take a comment that the browser delivers to the owning session via hop. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var state = { tree: [], shelves: {}, outline: {}, hier: null, open: {}, v: null, page: null, blocks: {}, path: null, thr: {}, newsFilter: '', mapOpen: true, mapUnread: false };
  var CFG = { title: 'Project Wiki', owner: 'Owner', librarians: ['manager'], primary_librarian: 'manager', wiki_cmd: 'bin/wiki', wiki_root: '.' };

  function isLib(x) { return (CFG.librarians || []).indexOf(x) >= 0; }
  function libLabel(x) { return isLib(x) ? 'the librarian (' + x + ')' : x; }
  function lineTitle(ln) {
    if (ln === 'rules') return 'Rulings';
    if (state.hier && state.hier.line_titles && state.hier.line_titles[ln]) return state.hier.line_titles[ln];
    return String(ln || '').replace(/[-_]+/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); });
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function get(u) { return fetch(u, { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }); }
  function post(u, body) {
    var read = function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j._status = r.status; return j; }); };
    return fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Wiki': '1' }, body: JSON.stringify(body) }).then(read)
      .catch(function () { return {}; })
      .then(function (j) {
        if (j.ok) return j;
        var b64 = btoa(unescape(encodeURIComponent(JSON.stringify(body)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        return fetch('api/comment-get?d=' + b64, { headers: { 'X-Wiki': '1' }, cache: 'no-store' }).then(read).catch(function () { return { error: 'offline' }; });
      });
  }
  function ago(sec) {
    var d = Date.now() / 1000 - sec;
    if (d < 90) return 'just now'; if (d < 3600) return Math.round(d / 60) + ' min ago';
    if (d < 86400) return Math.round(d / 3600) + ' h ago'; return Math.round(d / 86400) + ' d ago';
  }
  function oldBlocks(p) { try { return JSON.parse(localStorage.getItem('hopWikiB:' + p) || 'null'); } catch (e) { return null; } }
  function saveBlocks(p, o) { try { localStorage.setItem('hopWikiB:' + p, JSON.stringify(Object.keys(o))); } catch (e) { /* storage unavailable */ } }
  function readAt(path) { return (state.read || {})[path] || 0; }
  function written(p) { return p && p.status !== 'archived' && !(p.status === 'draft' && p.words < 60) && p.path !== 'index' && p.path.indexOf('rules/') !== 0; }
  function isUnread(p) { return written(p) && readAt(p.path) < p.mtime; }
  function unreadPages() { return state.tree.filter(isUnread); }
  function markSeen(p, m) {
    if (readAt(p) >= m) return;
    state.read = state.read || {}; state.read[p] = Math.floor(Date.now() / 1000);
    post('api/comment', { read: [p] }).then(function (r) { if (r.read) { state.read = r.read; if (r.prog) state.prog = r.prog; renderNav(); } });
  }

  var PLACE_TTL = 3 * 3600, DRAFT_TTL = 2 * 86400, HEAD = 56, back = null;
  function lsGet(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function lsSet(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  function nowS() { return Math.floor(Date.now() / 1000); }
  function topBlock() {
    var bl = $('art').querySelectorAll('.blk');
    for (var i = 0; i < bl.length; i++) { var r = bl[i].getBoundingClientRect(); if (r.bottom > HEAD) return { i: i, off: Math.round(HEAD - r.top) }; }
    return null;
  }
  function savePlace() {
    if (back || !state.v) return;
    lsSet('hopWikiPlace', { h: location.hash || '#/', y: Math.round(window.scrollY), b: topBlock(), t: nowS() });
  }
  function applyBack() {
    if (!back) return;
    var bl = $('art').querySelectorAll('.blk'), el = back.b && bl[back.b.i];
    if (el) window.scrollBy(0, el.getBoundingClientRect().top - (HEAD - back.b.off)); else window.scrollTo(0, back.y || 0);
  }
  function endBack() { if (back) { back = null; savePlace(); } }
  function drafts() {
    var all = lsGet('hopWikiDrafts') || {}, now = nowS(), out = {};
    Object.keys(all).forEach(function (k) { var d = all[k]; if (d && d.text && now - d.t < DRAFT_TTL) out[k] = d; });
    return out;
  }
  function setDraft(key, d) { var all = drafts(); if (d) all[key] = d; else delete all[key]; lsSet('hopWikiDrafts', all); }
  function draft(fits) {
    var all = drafts(), best = null;
    Object.keys(all).forEach(function (k) { var d = all[k]; if (fits(d) && (!best || d.t > best.t)) best = d; });
    return best;
  }
  function reopenDraft() {
    var d = draft(function (x) { return !!(x.p && state.page && x.p === state.page.path); }); if (!d || document.querySelector('.composer')) return;
    var at = $('pagecomment');
    if (d.quote) Array.prototype.some.call($('art').querySelectorAll('.blk'), function (blk) {
      var t = (blk.firstChild && blk.firstChild.textContent || '').trim().replace(/\s+/g, ' ');
      if (t && t.slice(0, 300) === d.quote) { at = blk; return true; }
      return false;
    });
    if (at) composer(at, { heading: d.heading || '', quote: d.quote || '' }, d);
  }

  function mins(p) { return Math.max(1, Math.round((p.words || 0) / 230)); }
  function lineStat(line) {
    var o = { all: 0, cur: 0, changed: 0, unopened: 0 };
    state.tree.forEach(function (p) {
      if (!written(p) || (line && p.path.split('/')[0] !== line)) return;
      o.all++; if (!isUnread(p)) o.cur++; else if (readAt(p.path)) o.changed++; else o.unopened++;
    });
    return o;
  }
  function bar(st) {
    var w = function (n) { return st.all ? (100 * n / st.all).toFixed(1) : 0; };
    return '<span class="bar">' + (st.cur ? '<i class="b1" style="width:' + w(st.cur) + '%"></i>' : '') + (st.changed ? '<i class="b2" style="width:' + w(st.changed) + '%"></i>' : '') + '</span>';
  }
  function roundState(cur) {
    var pr = state.prog || {}, round = (pr.round || []).filter(function (r) { return byPath(r.path); });
    var left = round.filter(function (r) { return !r.done && r.path !== cur; });
    var inRound = {}; round.forEach(function (r) { inRound[r.path] = 1; });
    var more = (pr.next || []).filter(function (x) { return x !== cur && !inRound[x] && byPath(x) && isUnread(byPath(x)); });
    return { round: round, left: left, done: round.length - left.length, more: more };
  }
  function what(p) { var top = p.path.split('/')[0]; return lineTitle(top) + ' · ' + (readAt(p.path) ? 'changed since you read it' : mins(p) + ' min'); }
  function progPanel() {
    var pr = state.prog; if (!pr) return '';
    var rs = roundState(null), all = lineStat(null);
    if (!all.all) return '';
    var h = '<div class="prog ui">';
    if (rs.round.length) {
      var fin = !rs.left.length;
      h += '<div class="ph"><b>Today\'s round</b><span class="pn">' + (fin ? '<i class="ok">✓</i> done' : rs.done + ' of ' + rs.round.length + ' read') + '</span></div>';
      rs.round.forEach(function (r) {
        var p = byPath(r.path), top = p.path.split('/')[0];
        h += '<a class="ritem' + (r.done ? ' done' : '') + '" href="#/p/' + esc(p.path) + '"><i class="ck">' + (r.done ? '✓' : '') + '</i><span class="rn">' + esc(p.title) + '<span class="rm">' + (r.done ? esc(lineTitle(top)) : esc(what(p))) + '</span></span></a>';
      });
      if (fin && rs.more.length) h += '<a class="keep" href="#/p/' + esc(rs.more[0]) + '">Keep going: ' + esc(byPath(rs.more[0]).title) + '</a>';
    } else if (!(all.changed + all.unopened)) h += '<div class="ph"><b><i class="ok">✓</i> You are caught up</b><span class="pn">nothing has changed since you read it</span></div>';
    var opened = all.cur + all.changed;
    h += '<div class="ph sub"><b>Read so far</b><span class="pn">' + opened + ' of ' + all.all + ' pages' + (pr.today ? ' · ' + pr.today + ' today' : '') + '</span></div>' +
      '<div class="pl one">' + bar(all) + '</div>' +
      '<div class="pleg"><span><i class="k b1"></i>' + all.cur + ' read</span>' + (all.changed ? '<span><i class="k b2"></i>' + all.changed + ' changed since you read ' + (all.changed === 1 ? 'it' : 'them') + '</span>' : '') + '<span><i class="k b0"></i>' + all.unopened + ' not opened</span></div>' +
      '<details class="byline"' + (state.byLine ? ' open' : '') + '><summary>By line</summary>';
    lineOrder().forEach(function (line) {
      var st = lineStat(line); if (!st.all) return;
      h += '<a class="pl" href="#/p/' + esc(line) + '/index"><span class="pln">' + esc(lineTitle(line)) + '</span>' + bar(st) + '<span class="plc">' + (st.cur === st.all ? '<i class="ok">✓</i> ' : '') + (st.cur + st.changed) + ' / ' + st.all + '</span></a>';
    });
    h += '</details>';
    var days = pr.days || [], cells = '';
    days.forEach(function (d, i) {
      var lv = d.n >= 5 ? 3 : d.n >= 3 ? 2 : d.n >= 1 ? 1 : 0, dt = new Date(d.d + 'T12:00:00');
      var lab = dt.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) + ': ' + (d.n ? d.n + ' page' + (d.n === 1 ? '' : 's') + ' read' : 'no pages read') + (d.c ? ', ' + d.c + ' comment' + (d.c === 1 ? '' : 's') + ' or question' + (d.c === 1 ? '' : 's') : '');
      cells += '<i class="c l' + lv + (d.c && !d.n ? ' cm' : '') + (i === days.length - 1 ? ' now' : '') + (dt.getDay() === 1 && i ? ' wk' : '') + '" title="' + esc(lab) + '" data-lab="' + esc(lab) + '"></i>';
    });
    var cap = 'Pages read per day, last 4 weeks' + (pr.streak >= 2 ? ' · ' + pr.streak + ' days in a row' : '');
    h += '<div class="strip">' + cells + '</div><div class="scap" data-cap="' + esc(cap) + '">' + esc(cap) + '</div></div>';
    return h;
  }
  function wireProg(root) {
    var cap = root.querySelector('.scap'); if (!cap) return;
    var bl = root.querySelector('.byline'); if (bl) bl.ontoggle = function () { state.byLine = bl.open; };
    root.querySelectorAll('.strip .c').forEach(function (c) {
      c.onclick = function () { var on = c.classList.contains('sel'); root.querySelectorAll('.strip .c.sel').forEach(function (x) { x.classList.remove('sel'); }); if (!on) c.classList.add('sel'); cap.textContent = on ? cap.getAttribute('data-cap') : c.getAttribute('data-lab'); };
    });
  }
  function nextCard(cur) {
    if (!state.prog) return '';
    var rs = roundState(cur), inRound = rs.round.some(function (r) { return r.path === cur; });
    if (rs.left.length) {
      var p = byPath(rs.left[0].path);
      return '<a class="nextup ui" href="#/p/' + esc(p.path) + '"><span class="nl">Today\'s round · ' + rs.done + ' of ' + rs.round.length + ' read</span><b>Next: ' + esc(p.title) + '</b><span class="nm">' + esc(what(p)) + '</span></a>';
    }
    var h = '<div class="nextup ui' + (rs.round.length ? ' fin' : '') + '">';
    if (rs.round.length) h += '<span class="nl"><i class="ok">✓</i> Today\'s round is done' + (inRound ? ': ' + rs.round.length + ' pages' : '') + '</span>';
    if (rs.more.length) { var q = byPath(rs.more[0]); h += '<a href="#/p/' + esc(q.path) + '"><b>' + (rs.round.length ? 'Keep going: ' : 'Next unread: ') + esc(q.title) + '</b><span class="nm">' + esc(what(q)) + '</span></a>'; }
    else if (!rs.round.length) return '';
    return h + '</div>';
  }
  function hash(s) { var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return String(h); }
  function byPath(p) { for (var i = 0; i < state.tree.length; i++) if (state.tree[i].path === p) return state.tree[i]; return null; }
  function canonPath(p, title) {
    if (!p || byPath(p)) return p;
    var parts = String(p).replace(/^\/+|\/+$/g, '').split('/'), ln = parts[0], leaf = parts[parts.length - 1];
    var hits = state.tree.filter(function (x) { return x.path.split('/')[0] === ln && stem(x.path).split('/').pop() === leaf; });
    if (hits.length === 1) return hits[0].path;
    if (title) {
      var th = state.tree.filter(function (x) { return x.path.split('/')[0] === ln && x.title === title; });
      if (th.length === 1) return th[0].path;
    }
    return p;
  }
  function stem(p) { return p.replace(/\/index$/, ''); }
  function shortLabel(p) {
    if (state.hier && state.hier.labels && state.hier.labels[p]) return state.hier.labels[p];
    var tp = byPath(p);
    return tp ? tp.title : p;
  }
  function lineOrder() {
    var seen = {}, out = [];
    if (state.hier && state.hier.lines && state.hier.lines.length) {
      state.hier.lines.forEach(function (k) { if (k !== 'rules' && !seen[k]) { seen[k] = 1; out.push(k); } });
    }
    Object.keys(state.shelves).forEach(function (k) { if (k !== 'rules' && !seen[k]) { seen[k] = 1; out.push(k); } });
    state.tree.map(function (p) { return p.path.split('/')[0]; }).sort().forEach(function (k) { if (k !== 'index' && k !== 'rules' && !seen[k] && state.tree.some(function (p) { return p.path.indexOf(k + '/') === 0; })) { seen[k] = 1; out.push(k); } });
    return out;
  }

  function buildOutline(pages, shelves) {
    var nodes = Object.create(null);
    pages.forEach(function (p) {
      nodes[p.path] = { page: p, label: shortLabel(p.path), parent: null, children: [], role: p.path === 'index' ? 'home' : 'other', num: '' };
    });
    function attach(path, par, role, num, label) {
      var n = nodes[path], pn = nodes[par];
      if (!n || !pn || n.parent || path === par) return;
      n.parent = par; n.role = role;
      if (num) n.num = num;
      if (label) n.label = label;
      pn.children.push(n);
    }
    pages.forEach(function (p) {
      if (p.path !== 'index' && p.path.indexOf('/') < 0) attach(p.path, 'index', 'roadmap', '', p.title);
    });
    if (nodes['rules/index']) attach('rules/index', 'index', 'rules', '', 'Rulings');
    lineOrder().forEach(function (line, li) {
      var lnum = String(li + 1), ov = line + '/index';
      attach(ov, 'index', 'line', lnum, lineTitle(line));
      (shelves[line] || []).forEach(function (sh, ci) {
        var chPath = sh.chapter || (sh.pages && sh.pages[0]) || '', cnum = lnum + '.' + (ci + 1);
        attach(chPath, ov, 'chapter', cnum, sh.title || shortLabel(chPath));
        var subIdx = 0;
        (sh.subpages || []).forEach(function (sp) {
          if (nodes[sp] && nodes[sp].page.status === 'archived') return;
          subIdx++;
          attach(sp, chPath, 'study', cnum + '.' + subIdx, shortLabel(sp));
        });
      });
    });
    pages.slice().sort(function (a, b) { return a.order - b.order || (a.title < b.title ? -1 : 1); }).forEach(function (p) {
      var n = nodes[p.path];
      if (!n || p.path === 'index' || n.parent) return;
      if (p.status === 'archived') { attach(p.path, 'index', 'archived', '', shortLabel(p.path)); return; }
      var parts = stem(p.path).split('/');
      parts.pop();
      var dir = parts.join('/'), par = nodes[dir + '/index'] ? dir + '/index' : nodes[dir] ? dir : (parts[0] && nodes[parts[0] + '/index'] ? parts[0] + '/index' : 'index');
      var pRole = nodes[par] ? nodes[par].role : '';
      var role = pRole === 'chapter' ? 'study' : pRole === 'study' ? 'detail' : 'unshelved';
      var idx = nodes[par] ? nodes[par].children.length + 1 : 1;
      var num = nodes[par] && nodes[par].num ? (role === 'study' ? nodes[par].num + '.' + idx : nodes[par].num + '.' + String.fromCharCode(96 + Math.min(idx, 26))) : '';
      attach(p.path, par, role, num, shortLabel(p.path));
    });
    return nodes;
  }
  function nodeOf(p) { return (state.outline && state.outline[p]) || null; }
  function hnum(p) { var n = nodeOf(p); return (n && n.num) || (state.hier && state.hier.nums && state.hier.nums[p]) || ''; }
  function ancestors(p) {
    var out = [], n = nodeOf(p), guard = 0;
    while (n && n.parent && guard++ < 8) { n = nodeOf(n.parent); if (n) out.unshift(n); }
    return out;
  }
  function subtreePages(n, out) {
    out = out || [];
    n.children.forEach(function (c) { out.push(c.page); subtreePages(c, out); });
    return out;
  }
  function chaptersOf(line) {
    var ov = nodeOf(line + '/index');
    if (!ov) return [];
    return ov.children.map(function (cn) {
      return { num: cn.num, label: cn.label, page: cn.page, node: cn, subpages: cn.children.map(function (sn) { return sn.page; }) };
    });
  }
  function navOpen() { try { return JSON.parse(localStorage.getItem('hopWikiNavOpen') || '{}') || {}; } catch (e) { return state.navOpen || {}; } }
  function chapOpen() { try { return JSON.parse(localStorage.getItem('hopWikiChapOpen') || '{}') || {}; } catch (e) { return state.chapOpen || {}; } }

  function renderNav() {
    var html = '', nun = unreadPages().length, lines = lineOrder();
    var nb = $('navbtn'); if (nb) nb.innerHTML = 'Contents' + (nun ? '<span class="badge">' + nun + '</span>' : '');
    var qn = state.questions || { open: 0, answered: 0 };
    var maxC = (state.hier && state.hier.budget && state.hier.budget.max_chapters_per_line) || 5;
    html += '<a href="#/"' + (state.path === 'index' ? ' class="cur"' : '') + '>Home &amp; catch-up</a>';
    state.tree.forEach(function (p) {
      if (p.path !== 'index' && p.path.indexOf('/') < 0 && p.status !== 'archived') {
        html += '<a href="#/p/' + esc(p.path) + '"' + (state.path === p.path ? ' class="cur"' : '') + '>' + esc(p.title) + (isUnread(p) ? '<span class="dot" title="unread"></span>' : '') + '</a>';
      }
    });
    html += '<a href="#/map"' + (state.path === '#map' ? ' class="cur"' : '') + '>Site map<span class="more">' + lines.length + ' × ≤' + maxC + '</span></a>' +
      '<a href="#/unread"' + (state.path === '#unread' ? ' class="cur"' : '') + '>Unread' + (nun ? '<span class="badge">' + nun + '</span>' : '') + '</a>' +
      '<a href="#/ask"' + (state.path === '#ask' ? ' class="cur"' : '') + '>Ask a question' + (qn.answered ? '<span class="n">' + qn.answered + ' answered</span>' : '') + (qn.open ? '<span class="n">' + qn.open + ' waiting</span>' : '') + '</a>' +
      '<a href="#/comments"' + (state.path === '#comments' ? ' class="cur"' : '') + '>All comments</a>' +
      '<a href="#/glossary"' + (state.path === '#glossary' ? ' class="cur"' : '') + '>Glossary' + (state.glossary && state.glossary.length ? '<span class="more">' + state.glossary.length + '</span>' : '') + '</a>' +
      (function () { var na = state.tree.filter(function (p) { return p.status === 'archived'; }).length; return '<a href="#/archive"' + (state.path === '#archive' ? ' class="cur"' : '') + '>Archive' + (na ? '<span class="more">' + na + '</span>' : '') + '</a>'; })() +
      (byPath('rules/index') ? '<a href="#/p/rules/index"' + (state.path === 'rules/index' ? ' class="cur"' : '') + '>Rulings</a>' : '');

    if (lines.length) html += '<div class="nav-sec">' + lines.length + ' line' + (lines.length === 1 ? '' : 's') + ' · ≤' + maxC + ' chapters each</div>';
    var cur = typeof state.path === 'string' ? state.path : '';
    var trail = ancestors(cur).map(function (n) { return n.page.path; });
    var curLine = cur.charAt(0) === '#' || cur === 'index' || cur.indexOf('rules/') === 0 ? null : cur.split('/')[0];
    var openLines = navOpen(), openChaps = chapOpen();

    lines.forEach(function (line, idx) {
      var lnum = idx + 1, mine = state.tree.filter(function (p) { return p.path.split('/')[0] === line; });
      var isOpen = line === curLine || openLines[line] === 1 || lines.length === 1, nu = mine.filter(isUnread).length;
      var st = lineStat(line), chs = chaptersOf(line);
      html += '<button type="button" class="line tog" data-line="' + esc(line) + '" aria-expanded="' + isOpen + '"><span class="tw">' + (isOpen ? '▾' : '▸') + '</span>' +
        '<span class="lnum">' + lnum + '</span><span class="lname">' + esc(lineTitle(line)) + '</span>' +
        '<span class="cnt">' + (st.all && st.cur === st.all ? '<i class="ok">✓</i>' : (st.cur + st.changed) + '/' + st.all) + '</span>' +
        (!isOpen && nu ? '<span class="dot" title="unread updates"></span>' : '') + '</button>';
      if (!isOpen) return;
      var ov = byPath(line + '/index');
      if (ov) {
        var ovOpen = state.open[ov.path] || 0;
        html += '<a href="#/p/' + esc(ov.path) + '" class="nav-ov' + (ov.path === cur ? ' cur' : '') + '">' +
          'Overview' + (isUnread(ov) ? '<span class="dot" title="changed since you last read it"></span>' : '') +
          (ovOpen ? '<span class="n">' + ovOpen + ' open</span>' : '') + '</a>';
      }
      chs.forEach(function (ch) {
        var t = ch.page, kids = ch.subpages, allDesc = subtreePages(ch.node);
        var activeInChap = cur === t.path || trail.indexOf(t.path) >= 0;
        var isChapOpen = kids.length > 0 && (activeInChap || openChaps[t.path] === 1);
        var hasUnread = isUnread(t) || (!isChapOpen && allDesc.some(isUnread));
        var nOpen = state.open[t.path] || 0;
        if (!isChapOpen) allDesc.forEach(function (k) { nOpen += state.open[k.path] || 0; });
        html += '<div class="chap-row">' +
          '<button type="button" class="ctog' + (kids.length ? '' : ' empty') + '" data-chap="' + esc(t.path) + '" title="' + (isChapOpen ? 'Hide sub-pages' : 'Show ' + kids.length + ' sub-pages') + '">' + (isChapOpen ? '▾' : '▸') + '</button>' +
          '<a href="#/p/' + esc(t.path) + '" class="' + (t.path === cur ? 'cur ' : '') + (t.status === 'draft' ? 'draft' : '') + '" title="' + esc(t.title) + '">' +
          (ch.num ? '<span class="hnum">' + esc(ch.num) + '</span>' : '') + esc(ch.label) +
          (kids.length ? '<span class="more">' + kids.length + '</span>' : '') +
          (hasUnread ? '<span class="dot"></span>' : '') +
          (nOpen ? '<span class="n">' + nOpen + ' open</span>' : '') + '</a></div>';
        if (isChapOpen) {
          html += '<div class="sub-rail">';
          ch.node.children.forEach(function (sn) {
            var k = sn.page, dKids = sn.children, activeInStudy = cur === k.path || trail.indexOf(k.path) >= 0;
            var kUn = isUnread(k) || (!activeInStudy && dKids.some(function (dn) { return isUnread(dn.page); }));
            var kOpen = state.open[k.path] || 0;
            if (!activeInStudy) dKids.forEach(function (dn) { kOpen += state.open[dn.page.path] || 0; });
            html += '<a href="#/p/' + esc(k.path) + '" class="' + (k.path === cur ? 'cur ' : '') + (k.status === 'draft' ? 'draft' : '') + '" title="' + esc(k.title) + '">' +
              (sn.num ? '<span class="hnum">' + esc(sn.num) + '</span>' : '') + esc(sn.label) +
              (dKids.length && !activeInStudy ? '<span class="more">+' + dKids.length + '</span>' : '') +
              (kUn ? '<span class="dot"></span>' : '') +
              (kOpen ? '<span class="n">' + kOpen + ' open</span>' : '') + '</a>';
            if (activeInStudy && dKids.length) {
              dKids.forEach(function (dn) {
                var dp = dn.page, dOpen = state.open[dp.path] || 0;
                html += '<a href="#/p/' + esc(dp.path) + '" class="sub-det ' + (dp.path === cur ? 'cur ' : '') + (dp.status === 'draft' ? 'draft' : '') + '" title="' + esc(dp.title) + '">' +
                  (dn.num ? '<span class="hnum">' + esc(dn.num) + '</span>' : '') + esc(dn.label) +
                  (isUnread(dp) ? '<span class="dot"></span>' : '') +
                  (dOpen ? '<span class="n">' + dOpen + ' open</span>' : '') + '</a>';
              });
            }
          });
          html += '</div>';
        }
      });
    });
    $('nav').innerHTML = html;
    Array.prototype.forEach.call($('nav').querySelectorAll('.line.tog'), function (el) {
      el.onclick = function () {
        var k = el.getAttribute('data-line'), o = navOpen();
        if (k === curLine) return;
        if (o[k]) delete o[k]; else o[k] = 1;
        try { localStorage.setItem('hopWikiNavOpen', JSON.stringify(o)); } catch (e) { state.navOpen = o; }
        renderNav();
      };
    });
    Array.prototype.forEach.call($('nav').querySelectorAll('.ctog'), function (btn) {
      btn.onclick = function (e) {
        e.preventDefault(); e.stopPropagation();
        var k = btn.getAttribute('data-chap'), o = chapOpen();
        if (cur === k || trail.indexOf(k) >= 0) return;
        if (o[k]) delete o[k]; else o[k] = 1;
        try { localStorage.setItem('hopWikiChapOpen', JSON.stringify(o)); } catch (ex) { state.chapOpen = o; }
        renderNav();
      };
    });
  }

  var VIEW_TEXT = { md: 'md', markdown: 'md', csv: 'csv', tsv: 'tsv', json: 'json', txt: 'txt', log: 'txt' };
  var VIEW_IMG = { png: 1, jpg: 1, jpeg: 1, gif: 1, webp: 1, svg: 1 };
  function fileExt(u) { var p = String(u).split('#')[0].split('?')[0], m = p.match(/\.([A-Za-z0-9]+)$/); return m ? m[1].toLowerCase() : ''; }
  function viewable(u) { var e = fileExt(u); return !!(VIEW_TEXT[e] || VIEW_IMG[e]); }
  function viewTarget(h, norm) {
    if (!h || h.charAt(0) === '#' || !viewable(h)) return null;
    if (/^https?:/i.test(h)) { try { var u = new URL(h); return u.origin === location.origin ? u.href : null; } catch (e) { return null; } }
    if (h.charAt(0) === '/') return location.origin + h;
    if (/^[a-z][a-z0-9+.-]*:/i.test(h)) return null;
    if (VIEW_TEXT[fileExt(h)] === 'md') return null;
    return 'files/' + norm(h);
  }
  function parseDelim(text, sep) {
    var rows = [], row = [], f = '', q = false, i, c;
    for (i = 0; i < text.length; i++) {
      c = text.charAt(i);
      if (q) { if (c === '"') { if (text.charAt(i + 1) === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
      if (c === '"' && f === '') q = true;
      else if (c === sep) { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text.charAt(i + 1) === '\n') i++; row.push(f); f = ''; rows.push(row); row = []; }
      else f += c;
    }
    if (f !== '' || row.length) { row.push(f); rows.push(row); }
    return rows;
  }
  function tableHtml(head, rows, total) {
    var MAX = 1000, h = '<div class="scroll"><table><thead><tr>' + head.map(function (x) { return '<th>' + esc(x) + '</th>'; }).join('') + '</tr></thead><tbody>';
    rows.slice(0, MAX).forEach(function (r) { h += '<tr>' + r.map(function (x) { return '<td>' + esc(x == null ? '' : typeof x === 'object' ? JSON.stringify(x) : x) + '</td>'; }).join('') + '</tr>'; });
    h += '</tbody></table></div>';
    if (total > MAX) h += '<p class="meta">First ' + MAX + ' of ' + total + ' rows.</p>';
    return h;
  }
  function renderView(url, soft) {
    if (soft && state.viewing === url) return;
    state.viewing = url; state.figResize = null;
    var name = decodeURIComponent(url.split('#')[0].split('?')[0].split('/').pop() || url), kind = VIEW_TEXT[fileExt(url)];
    $('art').innerHTML = '<div class="meta ui"><a href="#" id="vback">← Back</a> · ' + esc(name) + ' · <a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">original file</a></div>' +
      '<h1>' + esc(name) + '</h1><div id="vbody"><p class="meta">Loading…</p></div>';
    $('vback').onclick = function (e) { e.preventDefault(); if (history.length > 1) history.back(); else location.hash = '#/'; };
    window.scrollTo(0, 0);
    var body = $('vbody');
    if (!kind) {
      var h1 = $('art').querySelector('h1'); if (h1) h1.remove();
      body.innerHTML = '<div class="figbar ui"><button type="button" id="zfit">Fit window</button><button type="button" id="zone">Full size</button>' +
        '<button type="button" id="zout" aria-label="Zoom out">−</button><span class="zv" id="zval"></span><button type="button" id="zin" aria-label="Zoom in">+</button>' +
        '<button type="button" id="zfs">Full screen</button><span class="hint">Drag or scroll to move. Click figure to toggle fit / full size.</span></div>' +
        '<div class="figstage" id="vstage"><img id="vimg" src="' + esc(url) + '" alt="' + esc(name) + '" draggable="false"></div>';
      var im = $('vimg'), stage = $('vstage'), z = 1, fitMode = false, nat = null;
      var inFs = function () { return (document.fullscreenElement || document.webkitFullscreenElement) === stage; };
      var size = function () { stage.style.height = inFs() ? '100%' : Math.max(240, window.innerHeight - (stage.getBoundingClientRect().top + window.scrollY) - 12) + 'px'; };
      var fitZ = function () { return Math.max(0.02, Math.min((stage.clientWidth - 2) / nat.w, (stage.clientHeight - 2) / nat.h)); };
      var apply = function (nz, cx, cy) {
        if (!nat) return;
        var r = stage.getBoundingClientRect(), a = im.getBoundingClientRect();
        if (cx == null) { cx = r.left + stage.clientWidth / 2; cy = r.top + stage.clientHeight / 2; }
        var fx = a.width ? (cx - a.left) / a.width : 0, fy = a.height ? (cy - a.top) / a.height : 0;
        z = Math.max(Math.min(fitZ(), 0.25), Math.min(8, nz));
        im.style.width = Math.max(1, Math.round(nat.w * z)) + 'px';
        var b = im.getBoundingClientRect();
        stage.scrollLeft += (b.left + fx * b.width) - cx; stage.scrollTop += (b.top + fy * b.height) - cy;
        $('zval').textContent = Math.round(z * 100) + '%';
      };
      var fit = function () { fitMode = true; apply(fitZ()); };
      var start = function () {
        if (nat || !im.naturalWidth || state.viewing !== url) return;
        nat = { w: im.naturalWidth, h: im.naturalHeight };
        size();
        var f = fitZ();
        if (f >= 1) { fitMode = true; apply(Math.min(f, 2)); } else apply(1);
        stage.scrollLeft = 0; stage.scrollTop = 0;
      };
      im.addEventListener('load', start); if (im.complete) start();
      im.addEventListener('error', function () { stage.outerHTML = '<p class="empty">Could not open this figure. <a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">Try the original</a>.</p>'; });
      $('zfit').onclick = fit;
      $('zone').onclick = function () { fitMode = false; apply(1); };
      $('zin').onclick = function () { fitMode = false; apply(z * 1.25); };
      $('zout').onclick = function () { fitMode = false; apply(z / 1.25); };
      var fsb = $('zfs'), reqFs = stage.requestFullscreen || stage.webkitRequestFullscreen;
      if (!reqFs) fsb.hidden = true; else fsb.onclick = function () { reqFs.call(stage); };
      state.figResize = function () { if (state.viewing !== url || !nat) return; size(); if (fitMode) apply(fitZ()); };
      stage.addEventListener('wheel', function (e) { if (!(e.ctrlKey || e.metaKey) || !nat) return; e.preventDefault(); fitMode = false; apply(z * Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY); }, { passive: false });
      var drag = null, moved = false;
      stage.addEventListener('pointerdown', function (e) {
        var r = stage.getBoundingClientRect();
        if (e.pointerType !== 'mouse' || e.button !== 0 || e.clientX - r.left > stage.clientWidth || e.clientY - r.top > stage.clientHeight) return;
        drag = { x: e.clientX, y: e.clientY, l: stage.scrollLeft, t: stage.scrollTop, id: e.pointerId }; moved = false;
      });
      stage.addEventListener('pointermove', function (e) {
        if (!drag) return;
        var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (!moved) { if (Math.abs(dx) + Math.abs(dy) < 5) return; moved = true; stage.classList.add('pan'); try { stage.setPointerCapture(drag.id); } catch (err) { /* fine */ } }
        stage.scrollLeft = drag.l - dx; stage.scrollTop = drag.t - dy;
      });
      var drop = function () { if (!drag) return; drag = null; stage.classList.remove('pan'); };
      stage.addEventListener('pointerup', drop); stage.addEventListener('pointercancel', drop);
      stage.addEventListener('click', function (e) {
        if (moved) { moved = false; return; }
        if (!nat || (e.target !== im && e.target !== stage)) return;
        var f = fitZ();
        if (Math.abs(z - f) < 0.01 * f) { fitMode = false; apply(f < 1 ? 1 : Math.min(8, f * 2), e.clientX, e.clientY); } else fit();
      });
      return;
    }
    fetch(url, { credentials: 'same-origin', cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.text(); }).then(function (text) {
      if (state.viewing !== url) return;
      var CAP = 2000000, cut = text.length > CAP;
      if (cut) text = text.slice(0, CAP);
      var note = cut ? '<p class="meta">Showing the first 2 MB.</p>' : '';
      if (kind === 'md') {
        var box = document.createElement('div'); box.className = 'vmd';
        box.innerHTML = (window.marked && window.DOMPurify) ? window.DOMPurify.sanitize(window.marked.parse(text, { gfm: true, breaks: false }), { FORBID_TAGS: ['style', 'form', 'input', 'iframe', 'script', 'object', 'embed'], FORBID_ATTR: ['style', 'onerror', 'onclick'] }) : '<pre>' + esc(text) + '</pre>';
        box.querySelectorAll('table').forEach(function (t) { var w = document.createElement('div'); w.className = 'scroll'; t.replaceWith(w); w.appendChild(t); });
        var t1 = box.firstElementChild; if (t1 && t1.tagName === 'H1') { $('art').querySelector('h1').textContent = t1.textContent; t1.remove(); }
        body.innerHTML = note; body.appendChild(box);
      } else if (kind === 'csv' || kind === 'tsv') {
        var first = text.split('\n', 1)[0], sep = kind === 'tsv' || (first.split('\t').length > first.split(',').length) ? '\t' : ',';
        var rows = parseDelim(text, sep).filter(function (r) { return r.length > 1 || r[0] !== ''; });
        body.innerHTML = note + (rows.length ? tableHtml(rows[0], rows.slice(1), rows.length - 1) : '<p class="empty">Empty table.</p>');
      } else if (kind === 'json') {
        var j = null; try { j = JSON.parse(text); } catch (e) { j = undefined; }
        if (Array.isArray(j) && j.length && j.every(function (x) { return x && typeof x === 'object' && !Array.isArray(x); })) {
          var keys = []; j.slice(0, 1000).forEach(function (x) { Object.keys(x).forEach(function (k) { if (keys.indexOf(k) < 0 && keys.length < 60) keys.push(k); }); });
          body.innerHTML = note + tableHtml(keys, j.map(function (x) { return keys.map(function (k) { return x[k]; }); }), j.length);
        } else body.innerHTML = note + '<div class="scroll"><pre>' + esc(j === undefined ? text : JSON.stringify(j, null, 2)) + '</pre></div>';
      } else body.innerHTML = note + '<div class="scroll"><pre>' + esc(text) + '</pre></div>';
    }).catch(function (e) {
      if (state.viewing !== url) return;
      body.innerHTML = '<p class="empty">Could not open this file (' + esc(e.message || e) + '). <a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">Try the original</a>.</p>';
    });
  }

  // An interactive figure: ![what it shows](figs/name.html) or ![what it shows](figs/name.html "height=900").
  // It runs in a sandboxed frame (the server gives it no origin: it cannot reach the wiki's sign-in or /api/).
  // The frame starts at a phone-friendly height; a figure may ask for its own with
  // parent.postMessage({ wikiFigHeight: <px> }, '*'). The reader's theme is sent to it on load and on change as
  // { wikiTheme: 'dark' | 'light' }. ⤢ fills the window with it (Esc returns); ↗ opens it on its own.
  function embedFigure(im, url) {
    var alt = im.getAttribute('alt') || 'Interactive figure';
    var hm = /height\s*=\s*(\d+)/.exec(im.getAttribute('title') || '');
    var fig = document.createElement('figure'); fig.className = 'wembed';
    var bar = document.createElement('div'); bar.className = 'wembed-bar ui';
    var cap = document.createElement('span'); cap.className = 'wembed-cap'; cap.textContent = alt;
    var full = document.createElement('button'); full.type = 'button'; full.className = 'wembed-btn'; full.textContent = '⤢'; full.title = 'Fill the window (Esc to return)'; full.setAttribute('aria-label', full.title);
    var open = document.createElement('a'); open.className = 'wembed-btn'; open.href = url; open.target = '_blank'; open.rel = 'noopener noreferrer'; open.textContent = '↗'; open.title = 'Open on its own'; open.setAttribute('aria-label', open.title);
    bar.appendChild(cap); bar.appendChild(full); bar.appendChild(open);
    var fr = document.createElement('iframe');
    fr.setAttribute('sandbox', 'allow-scripts allow-downloads');
    fr.setAttribute('loading', 'lazy'); fr.setAttribute('title', alt); fr.setAttribute('referrerpolicy', 'no-referrer');
    fr.src = url;
    if (hm) fr.style.height = Math.max(200, Math.min(4000, +hm[1])) + 'px';
    fr.addEventListener('load', function () { sendTheme(fr); });
    full.addEventListener('click', function () { fig.classList.toggle('full'); document.body.classList.toggle('wembed-open', fig.classList.contains('full')); });
    fig.appendChild(bar); fig.appendChild(fr);
    var p = im.parentNode;
    if (p && p.tagName === 'P' && p.textContent.trim() === '' && p.children.length === 1) p.replaceWith(fig); else im.replaceWith(fig);
  }
  function themeNow() {
    var t = document.documentElement.getAttribute('data-theme');
    return t === 'dark' || t === 'light' ? t : (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  }
  function sendTheme(fr) { try { fr.contentWindow.postMessage({ wikiTheme: themeNow() }, '*'); } catch (e) { /* gone */ } }
  function allEmbeds() { return Array.prototype.slice.call(document.querySelectorAll('figure.wembed iframe')); }
  new MutationObserver(function () { allEmbeds().forEach(sendTheme); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  if (window.matchMedia) { try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () { allEmbeds().forEach(sendTheme); }); } catch (e) { /* old engine */ } }
  window.addEventListener('message', function (ev) {
    var d = ev.data; if (!d || typeof d !== 'object' || typeof d.wikiFigHeight !== 'number') return;
    allEmbeds().forEach(function (fr) {
      if (fr.contentWindow === ev.source && !fr.closest('figure.full')) fr.style.height = Math.max(200, Math.min(6000, Math.round(d.wikiFigHeight))) + 'px';
    });
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape') return;
    var f = document.querySelector('figure.wembed.full'); if (!f) return;
    f.classList.remove('full'); document.body.classList.remove('wembed-open'); ev.stopPropagation();
  }, true);

  function md(text, base) {
    if (!window.marked || !window.DOMPurify) return '<pre>' + esc(text) + '</pre>';
    var html = window.DOMPurify.sanitize(window.marked.parse(text, { gfm: true, breaks: false }), { FORBID_TAGS: ['style', 'form', 'input', 'iframe', 'script', 'object', 'embed'], FORBID_ATTR: ['style', 'onerror', 'onclick'] });
    var box = document.createElement('div'); box.innerHTML = html;
    var dir = base.indexOf('/') >= 0 ? base.slice(0, base.lastIndexOf('/') + 1) : '';
    function norm(rel) {
      var parts = (dir + rel).split('/'), out = [];
      parts.forEach(function (x) { if (x === '..') out.pop(); else if (x && x !== '.') out.push(x); });
      return out.join('/');
    }
    box.querySelectorAll('img').forEach(function (im) {
      var src = im.getAttribute('src') || '';
      if (/^(https?:|data:|\/\/)/.test(src)) { im.replaceWith(document.createTextNode('[external image not shown]')); return; }
      if (/\.html?$/i.test(src.split('#')[0])) { embedFigure(im, 'files/' + norm(src)); return; }
      im.setAttribute('src', 'files/' + norm(src)); im.setAttribute('loading', 'lazy');
      if (!im.closest('a')) { var a = document.createElement('a'); a.href = '#/v/' + encodeURIComponent('files/' + norm(src)); a.className = 'figlink'; a.title = 'Open at full size'; im.replaceWith(a); a.appendChild(im); }
    });
    box.querySelectorAll('a').forEach(function (a) {
      var h = a.getAttribute('href') || '';
      var v = viewTarget(h, norm);
      if (v) a.setAttribute('href', '#/v/' + encodeURIComponent(v));
      else if (/^https?:/.test(h)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
      else if (h.charAt(0) !== '#') {
        var hBase = h.split('#')[0];
        a.setAttribute('href', '#/p/' + norm(hBase.replace(/\.md$/, '').replace(/\/$/, '/index')));
      }
    });
    box.querySelectorAll('table').forEach(function (t) { var w = document.createElement('div'); w.className = 'scroll'; t.replaceWith(w); w.appendChild(t); });
    annotateGlossary(box);
    return box;
  }

  var GKIND = { benchmark: 'Benchmark', metric: 'Metric', method: 'Method', concept: 'Concept', architecture: 'Architecture', shorthand: 'Shorthand' };
  function escRx(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function buildGlossaryMatcher(items) {
    if (!items || !items.length) return null;
    var exact = Object.create(null), lower = Object.create(null), pats = [];
    items.forEach(function (it, idx) {
      (it.match || [it.term]).forEach(function (m) {
        if (!m || m.length < 2) return;
        exact[m] = idx;
        if (!(m.length <= 4 && m === m.toUpperCase())) lower[m.toLowerCase()] = idx;
        pats.push(m);
      });
    });
    pats.sort(function (a, b) { return b.length - a.length; });
    if (!pats.length) return null;
    var rx = new RegExp('(^|[^A-Za-z0-9_/-])(' + pats.map(escRx).join('|') + ')(?![A-Za-z0-9_/-])', 'gi');
    return { rx: rx, exact: exact, lower: lower, items: items };
  }
  function annotateGlossary(box) {
    var gm = state.gmatcher; if (!gm) return;
    var seen = Object.create(null), nodes = [];
    var tw = document.createTreeWalker(box, NodeFilter.SHOW_TEXT, null);
    var cur;
    while ((cur = tw.nextNode())) {
      if (!cur.nodeValue || cur.nodeValue.trim().length < 2) continue;
      var p = cur.parentElement;
      if (!p || p.closest('a, code, pre, h1, h2, h3, h4, h5, h6, summary, button, .ui')) continue;
      nodes.push(cur);
    }
    nodes.forEach(function (tn) {
      var txt = tn.nodeValue, pos = 0, frag = null;
      gm.rx.lastIndex = 0;
      var m;
      while ((m = gm.rx.exec(txt))) {
        var pre = m[1] || '', word = m[2], wStart = m.index + pre.length;
        var idx = gm.exact[word];
        if (idx === undefined) idx = gm.lower[word.toLowerCase()];
        if (idx === undefined || seen[idx]) continue;
        seen[idx] = 1;
        if (!frag) frag = document.createDocumentFragment();
        if (wStart > pos) frag.appendChild(document.createTextNode(txt.slice(pos, wStart)));
        var sp = document.createElement('span');
        sp.className = 'gterm'; sp.tabIndex = 0; sp.setAttribute('data-gidx', String(idx));
        sp.textContent = word;
        frag.appendChild(sp);
        pos = wStart + word.length;
      }
      if (frag) {
        if (pos < txt.length) frag.appendChild(document.createTextNode(txt.slice(pos)));
        tn.parentNode.replaceChild(frag, tn);
      }
    });
  }
  function gcardHtml(it) {
    var isJ = it.kind === 'shorthand';
    var ln = it.line === 'shared' ? 'All lines' : lineTitle(it.line);
    return '<div class="gcard' + (isJ ? ' jargon' : '') + '"><div class="gc-hd"><b>' + esc(it.term) + '</b>' +
      '<span class="chip' + (isJ ? ' wait' : '') + '">' + esc(GKIND[it.kind] || it.kind) + ' · ' + esc(ln) + '</span></div>' +
      '<div class="gc-p">' + esc(it.plain) + '</div>' +
      '<div class="gc-ft">' + (it.match && it.match.length > 1 ? '<span>Matches on pages: ' + esc(it.match.join(', ')) + '</span>' : '') +
      (it.page ? '<a href="#/p/' + esc(it.page) + '">Reference page →</a>' : '') + '</div></div>';
  }
  function showGpop(el) {
    var pop = $('gpop'); if (!pop || !state.glossary) return;
    var it = state.glossary[Number(el.getAttribute('data-gidx'))]; if (!it) return;
    var isJ = it.kind === 'shorthand';
    pop.innerHTML = '<div class="gp-hd"><b>' + esc(it.term) + '</b><span class="chip' + (isJ ? ' wait' : '') + '">' + esc(GKIND[it.kind] || it.kind) + '</span></div>' +
      '<p class="gp-p">' + esc(it.plain) + '</p>' +
      '<div class="gp-ft">' + (it.page ? '<a href="#/p/' + esc(it.page) + '">Read page →</a>' : '') + '<a href="#/glossary">Full glossary →</a></div>';
    pop.hidden = false;
    var r = el.getBoundingClientRect(), pw = pop.offsetWidth || 320, ph = pop.offsetHeight || 130;
    var left = Math.max(12, Math.min(r.left, window.innerWidth - pw - 12));
    var top = (r.bottom + ph + 16 < window.innerHeight || r.top < ph + 16) ? (r.bottom + 6) : (r.top - ph - 6);
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(Math.max(8, top)) + 'px';
  }
  function hideGpop() { var pop = $('gpop'); if (pop) pop.hidden = true; }

  function sentChip(to, d) {
    if (/^sent/.test(d)) return '<span class="chip ok">typed into ' + esc(to) + '</span>';
    if (/^queued/.test(d)) return '<span class="chip wait">queued for ' + esc(to) + ': goes when its turn ends</span>';
    return '<span class="chip fail">not delivered' + (d ? ': ' + esc(d) : '') + '</span>';
  }
  function chip(c) {
    if (c.kind === 'rule') {
      var ccBad = c.cc && c.cc_delivery && !/^(sent|queued|same)/.test(c.cc_delivery);
      return (c.to ? sentChip(c.to, c.delivery) : '') + ' <span class="chip' + (ccBad ? ' fail' : '') + '">general rule: ' + (ccBad ? 'copy to librarian not delivered' : 'copied to ' + esc(c.cc || CFG.primary_librarian)) + '</span>';
    }
    if (c.kind === 'suggestion') return '<span class="chip">suggestion</span>';
    if (c.kind === 'question') {
      var answered = {}, again = {};
      c.replies.forEach(function (r) { if (r.from === CFG.owner) again[r.sent_to] = 1; else { answered[r.from] = 1; delete again[r.from]; } });
      return (c.to || []).map(function (to) {
        var dq = (c.delivery || {})[to] || '', who = isLib(to) ? libLabel(to) : to;
        if (answered[to] && again[to]) return '<span class="chip wait">' + esc(who) + ': you replied, waiting</span>';
        if (answered[to]) return '<span class="chip ok">' + esc(who) + ': answered</span>';
        if (/^sent/.test(dq)) return '<span class="chip">asked ' + esc(who) + '</span>';
        if (/^queued/.test(dq)) return '<span class="chip wait">queued for ' + esc(who) + '</span>';
        return '<span class="chip fail">not delivered to ' + esc(who) + (dq ? ': ' + esc(dq.slice(0, 90)) : '') + '</span>';
      }).join(' ');
    }
    return sentChip(c.to, c.delivery || '');
  }
  function repliesBlockHtml(replies, last, end, rb) {
    var vis = (replies || []).filter(function (r) { return !r.archived; });
    var arch = (replies || []).filter(function (r) { return r.archived; });
    function oneRep(r, isArch) {
      var who = r.from === CFG.owner ? 'You' : (isLib(r.from) ? libLabel(r.from) : r.from);
      var btn = isArch
        ? '<button type="button" class="abtn" data-unarch="' + esc(r.id) + '" title="Show this reply again">Restore</button>'
        : '<button type="button" class="abtn" data-arch="' + esc(r.id) + '" title="Archive / hide this reply">Archive</button>';
      return '<div class="rep"><div class="rep-hd"><span class="who">' + esc(who) + '</span> · ' + esc(r.at) +
        (r.from === CFG.owner ? ' ' + sentChip(r.sent_to, r.delivery || '') : '') + btn + '</div><div>' + esc(r.text) + '</div>' +
        (!isArch && rb && last && last[r.from] === r.id && r.id !== end ? rb(r.id) : '') + '</div>';
    }
    var h = '', KEEP = 2;
    if (vis.length > KEEP) {
      var old = vis.slice(0, vis.length - KEEP);
      h += '<details class="earl-rep"><summary>Show ' + old.length + ' earlier repl' + (old.length === 1 ? 'y' : 'ies') + '</summary>';
      old.forEach(function (r) { h += oneRep(r, false); });
      h += '</details>';
      vis = vis.slice(vis.length - KEEP);
    }
    vis.forEach(function (r) { h += oneRep(r, false); });
    if (arch.length) {
      h += '<details class="earl-rep arch"><summary>' + arch.length + ' archived repl' + (arch.length === 1 ? 'y' : 'ies') + '</summary>';
      arch.forEach(function (r) { h += oneRep(r, true); });
      h += '</details>';
    }
    return h;
  }
  function threadHtml(c) {
    state.thr[c.id] = c;
    var visReps = (c.replies || []).filter(function (r) { return !r.archived; });
    var last = {}, any = false, n = visReps.length;
    visReps.forEach(function (r) { if (r.from !== CFG.owner) { last[r.from] = r.id; any = true; } });
    var end = n && visReps[n - 1].from !== CFG.owner ? visReps[n - 1].id : null;
    var rb = function (id) { return '<button type="button" class="rbtn" data-reply="' + esc(id) + '" data-thread="' + esc(c.id) + '">Reply</button>'; };
    var turn = !any || c.kind === 'question' ? '' : (c.waiting ? ' <span class="chip wait">you replied: waiting</span>' : ' <span class="chip ok">answered</span>');
    var isDone = c.resolved || c.archived;
    var h = '<div class="thread' + (isDone ? ' done' : '') + '" data-id="' + esc(c.id) + '"><span class="who">' + (c.kind === 'suggestion' ? esc(c.from) : 'You') + '</span> · ' + esc(c.at) + ' ' + chip(c) +
      turn + '<div' + (c.kind === 'question' ? ' class="qtext"' : '') + '>' + esc(c.text) + '</div>';
    h += repliesBlockHtml(c.replies, last, end, rb);
    h += '<div class="acts">' + (end && !isDone ? rb(end) : '') +
      (c.resolved ? '' : '<button type="button" data-resolve="' + esc(c.id) + '">Done</button>') +
      (c.archived ? '<button type="button" data-unarch="' + esc(c.id) + '">Restore thread</button>' : '<button type="button" data-arch="' + esc(c.id) + '" title="Hide this thread">Archive</button>') +
      '</div>';
    return h + '</div>';
  }
  function typing() { var t = document.querySelector('.composer:not(.ask) textarea'); return !!(t && t.value.trim()); }
  function closeBox(el) { el.remove(); if (state.pending) { state.pending = false; load(true); } }
  function cut(t, n) { t = String(t || '').trim().replace(/\s+/g, ' '); return t.length > n ? t.slice(0, n) + '…' : t; }

  function sendToSession(name, text, app) {
    return fetch('/api/sessions/send', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Wiki': '1' }, body: JSON.stringify(app ? { name: name, text: text, app: app } : { name: name, text: text }) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return j.ok ? (j.status || 'sent') : (j.error || ('hop said ' + r.status)); }); })
      .catch(function (e) { return 'could not reach hop (' + e.message + ')'; });
  }

  function replyBox(btn, saved) {
    var c = state.thr[btn.getAttribute('data-thread')], rid = btn.getAttribute('data-reply');
    var r = c && c.replies.filter(function (x) { return x.id === rid; })[0]; if (!r) return;
    var old = document.querySelector('.composer:not(.ask)'); if (old) old.remove();
    var el = document.createElement('div'); el.className = 'composer';
    el.innerHTML = '<textarea placeholder="Your reply. It is typed into the session that wrote this answer."></textarea>' +
      '<div class="row"><button type="button" class="go">Send to ' + esc(isLib(r.from) ? libLabel(r.from) : r.from) + '</button><button type="button" class="x">Cancel</button><span class="msg"></span></div>';
    btn.insertAdjacentElement('afterend', el);
    var ta = el.querySelector('textarea'), msg = el.querySelector('.msg'), go = el.querySelector('.go');
    if (saved) { ta.value = saved.text; msg.textContent = 'your unsent reply, kept'; } else ta.focus();
    ta.addEventListener('input', function () { msg.textContent = ''; setDraft('r|' + rid, ta.value.trim() ? { re: rid, th: c.id, h: location.hash || '#/', text: ta.value, t: nowS() } : null); });
    el.querySelector('.x').onclick = function () { setDraft('r|' + rid, null); closeBox(el); };
    var sentReply = null;
    go.onclick = function () {
      var text = ta.value.trim(); if (!text) return;
      var reuse = sentReply && sentReply.text === text;
      var id = reuse ? sentReply.id : 'f_' + Array.from(crypto.getRandomValues(new Uint8Array(4))).map(function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
      var pg = c.page ? byPath(c.page) : null, lib = isLib(r.from), W = CFG.wiki_cmd || 'bin/wiki';
      var sub = lib ? '' : ' Delegate wiki edits to a subagent so your main work is not interrupted.';
      var typed = '[' + CFG.title + ' reply from ' + CFG.owner + '] Reply to your answer' +
        (c.kind === 'question' ? ' on the question: "' + cut(c.text, 260) + '"'
          : ' on page "' + (pg ? pg.title : c.page) + '" (' + c.page + ')' + (c.heading ? ', section "' + c.heading + '"' : '') +
            '. Original ' + (c.kind === 'suggestion' ? 'suggestion from ' + c.from : 'comment') + ': "' + cut(c.text, 260) + '"') +
        '. You answered: "' + cut(r.text, 300) + '". Reply: ' + text + '  —' + sub +
        (c.kind === 'question'
          ? ' Answer in the same thread with: ' + W + ' reply ' + c.id + ' "<answer>"'
          : ' If this asks for a change, revise the page in ' + CFG.wiki_root + ' (style: ' + W + ' guide), save it, and reply with: ' + W + ' reply ' + c.id + ' "<what changed, or the answer>".');
      go.disabled = true; msg.textContent = 'sending…';
      var step = (reuse && /^(sent|queued)/.test(sentReply.delivery || '')) ? Promise.resolve(sentReply.delivery) : sendToSession(r.from, typed);
      step.then(function (st) {
        sentReply = { id: id, text: text, delivery: st };
        return post('api/comment', { followup: true, id: id, to: c.id, re: rid, text: text, session: r.from, delivery: st });
      }).then(function (res) {
        if (res.ok) { setDraft('r|' + rid, null); state.pending = false; el.remove(); load(true); } else { msg.textContent = 'not saved: ' + (res.error || res._status); go.disabled = false; }
      });
    };
  }
  function reopenReply() {
    var d = draft(function (x) { return !!(x.re && x.h === (location.hash || '#/') && $('art').querySelector('[data-reply="' + x.re + '"]')); }); if (!d || document.querySelector('.composer:not(.ask)')) return;
    var b = $('art').querySelector('[data-reply="' + d.re + '"]'); if (b) replyBox(b, d);
  }

  function composer(after, info, saved) {
    var old = document.querySelector('.composer:not(.ask)'); if (old) old.remove();
    var pg = state.page, owner = pg.meta.owner || '', realPath = canonPath(pg.path, pg.meta.title);
    var dkey = 'c|' + realPath + '|' + (info.quote || info.heading || '');
    var CC = CFG.primary_librarian || 'manager';
    var el = document.createElement('div'); el.className = 'composer';
    el.innerHTML = '<textarea placeholder="Your comment. It is typed into the hop session that owns this page."></textarea>' +
      '<div class="row"><button type="button" class="go">Send to ' + esc(owner || 'owner') + '</button><button type="button" class="x">Cancel</button>' +
      '<label><input type="checkbox" class="rule"> general rule: also copy ' + esc(CC) + ' to record it on Rulings</label><span class="msg"></span></div>';
    after.insertAdjacentElement('afterend', el);
    var ta = el.querySelector('textarea'), rl = el.querySelector('.rule');
    var keep = function () { setDraft(dkey, ta.value.trim() ? { p: realPath, heading: info.heading || '', quote: info.quote || '', text: ta.value, rule: rl.checked, t: nowS() } : null); };
    if (saved) { ta.value = saved.text; rl.checked = !!saved.rule; el.querySelector('.msg').textContent = 'your unsent comment, kept'; } else ta.focus();
    ta.addEventListener('input', function () { el.querySelector('.msg').textContent = ''; keep(); }); rl.onchange = keep;
    el.querySelector('.x').onclick = function () { setDraft(dkey, null); closeBox(el); };
    var sentComment = null;
    el.querySelector('.go').onclick = function () {
      var text = ta.value.trim(); if (!text) return;
      var rule = el.querySelector('.rule').checked, msg = el.querySelector('.msg');
      var targetPath = canonPath(pg.path, pg.meta.title), W = CFG.wiki_cmd || 'bin/wiki';
      var reuse = sentComment && sentComment.text === text && sentComment.rule === rule;
      var id = reuse ? sentComment.id : 'c_' + Array.from(crypto.getRandomValues(new Uint8Array(4))).map(function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
      el.querySelector('.go').disabled = true; msg.textContent = 'sending…';
      var typed = '[' + CFG.title + ' comment from ' + CFG.owner + '] Page "' + (pg.meta.title || targetPath) + '" (' + targetPath + ')' +
        (info.heading ? ', section "' + info.heading + '"' : '') + (info.quote ? ', on: "' + info.quote.slice(0, 220) + '"' : '') +
        '. Comment: ' + text + '  — Delegate wiki edits to a subagent so your main work is not interrupted. Revise the page in ' + CFG.wiki_root + ' (style: ' + W + ' guide), save it, then reply with: ' + W + ' reply ' + id + ' "<what changed, or the answer>".';
      var okd = /^(sent|queued|no owner|same)/;
      var ruleToOwner = rule ? (owner === CC
        ? ' Ticked as a general rule: also record these words verbatim on pages/rules/index.md.'
        : ' Ticked as a general rule and copied to ' + CC + ' to record on pages/rules/index.md; apply it as written.') : '';
      var typedCc = '[' + CFG.title + ' general rule from ' + CFG.owner + '] Ticked "general rule" on a comment to ' + (owner || 'an unowned page') + '. Page "' + (pg.meta.title || targetPath) + '" (' + targetPath + ')' +
        (info.heading ? ', section "' + info.heading + '"' : '') + (info.quote ? ', on: "' + info.quote.slice(0, 220) + '"' : '') +
        '. Words: ' + text + '  — ' + (owner ? 'The comment also went to ' + owner + '. ' : '') +
        'Record these words verbatim on pages/rules/index.md, notify relevant sessions, then mark recorded: ' + W + ' --as ' + CC + ' reply ' + id + ' "<where it is recorded>".';
      var prevD = reuse ? (sentComment.delivery || '') : '', prevC = reuse ? (sentComment.cc_delivery || '') : '';
      var pOwner = okd.test(prevD) ? Promise.resolve(prevD) : (!owner ? Promise.resolve('no owner') : sendToSession(owner, typed + ruleToOwner));
      var pCc = !rule ? Promise.resolve('') : (owner === CC ? Promise.resolve('same') : (okd.test(prevC) ? Promise.resolve(prevC) : sendToSession(CC, typedCc)));
      Promise.all([pOwner, pCc]).then(function (ds) {
        var delivery = ds[0], ccd = ds[1];
        sentComment = { id: id, text: text, rule: rule, delivery: delivery, cc_delivery: ccd };
        return post('api/comment', { id: id, page: targetPath, heading: info.heading || '', quote: info.quote || '', text: text, rule: rule, to: owner, delivery: delivery, cc: rule ? CC : '', cc_delivery: ccd });
      }).then(function (r) {
        if (r.ok) {
          setDraft(dkey, null); state.pending = false; el.remove();
          if (r.page && r.page !== pg.path) { location.replace('#/p/' + r.page); load(false); }
          else load(true);
        } else { msg.textContent = 'not saved: ' + (r.error || r._status); el.querySelector('.go').disabled = false; }
      });
    };
  }

  function crumbLabel(p) {
    if (p === 'index') return 'Home';
    if (p === 'rules/index') return 'Rulings';
    var n = nodeOf(p);
    if (n && n.role === 'line') return (n.num ? n.num + '. ' : '') + n.label;
    return (n && n.num ? n.num + ' ' : '') + (n ? n.label : shortLabel(p));
  }
  function levelBadgeHtml(p) {
    if (p === 'index') {
      var nCh = lineOrder().reduce(function (a, l) { return a + chaptersOf(l).length; }, 0);
      var nSt = Object.keys(state.outline || {}).filter(function (k) { return state.outline[k].role === 'study'; }).length;
      return '<span class="lvl-pill ui">' + lineOrder().length + ' line' + (lineOrder().length === 1 ? '' : 's') + ' · ' + nCh + ' chapter' + (nCh === 1 ? '' : 's') + ' · ' + nSt + ' stud' + (nSt === 1 ? 'y' : 'ies') + '</span>';
    }
    if (p === 'rules/index') return '<span class="lvl-pill ui">Standing rulings</span>';
    var n = nodeOf(p), ln = p.split('/')[0];
    if (!n) return '';
    if (n.role === 'roadmap') return '<span class="lvl-pill ui">Overview</span>';
    if (n.role === 'line') {
      var chs = chaptersOf(ln), maxC = (state.hier && state.hier.budget && state.hier.budget.max_chapters_per_line) || 5;
      return '<span class="lvl-pill ui">Line ' + esc(n.num) + ' of ' + lineOrder().length + ' · ' + chs.length + '/' + maxC + ' chapters</span>';
    }
    if (n.role === 'chapter') {
      var kids = n.children;
      return '<span class="lvl-pill ui">Chapter ' + esc(n.num) + (kids.length ? ' · ' + kids.length + ' stud' + (kids.length === 1 ? 'y' : 'ies') : '') + '</span>';
    }
    if (n.role === 'study' || n.role === 'detail') {
      var pn = nodeOf(n.parent), sibs = pn ? pn.children : [], idx = -1;
      sibs.forEach(function (s, i) { if (s.page.path === p) idx = i + 1; });
      return '<span class="lvl-pill ui">' + (n.role === 'detail' ? 'Companion ' : 'Study ') + esc(n.num || '') + (idx > 0 ? ' (' + idx + ' of ' + sibs.length + ')' : '') + '</span>';
    }
    return '';
  }
  function siblingBarHtml(p) {
    var n = nodeOf(p);
    if (!n || (n.role !== 'study' && n.role !== 'detail')) return '';
    var pn = nodeOf(n.parent), sibs = pn ? pn.children : [];
    if (!pn || !sibs.length) return '';
    var parTag = n.role === 'detail' ? 'Study ' : 'Chapter ';
    var h = '<div class="sib-bar ui"><span class="shd">In <a href="#/p/' + esc(pn.page.path) + '">' + parTag + esc(pn.num ? pn.num + ' · ' : '') + esc(pn.label) + '</a></span><div class="sib-pills">';
    sibs.forEach(function (sn) {
      var s = sn.page;
      h += '<a class="sib-pill' + (s.path === p ? ' cur' : '') + '" href="#/p/' + esc(s.path) + '" title="' + esc(s.title) + '">' +
        (isUnread(s) && s.path !== p ? '<i class="udot"></i>' : '') + (sn.num ? esc(sn.num) + ' ' : '') + esc(sn.label) + '</a>';
    });
    return h + '</div></div>';
  }
  function chapterCardHtml(ch) {
    var t = ch.page, kids = ch.subpages, allDesc = subtreePages(ch.node), anyUn = isUnread(t) || allDesc.some(isUnread);
    var h = '<div class="chap-card ui' + (anyUn ? ' unread' : '') + '">' +
      '<div class="ch-top"><span><b>' + (ch.num ? 'Chapter ' + esc(ch.num) + ' · ' : '') + esc(ch.label) + '</b></span>' +
      '<span>' + (kids.length ? kids.length + ' stud' + (kids.length === 1 ? 'y' : 'ies') : 'chapter') + '</span></div>' +
      '<a class="ch-main" href="#/p/' + esc(t.path) + '"><b>' + (isUnread(t) ? '<i class="udot"></i>' : '') +
      esc(t.title) + (t.status === 'draft' ? ' <span class="chip draft">draft</span>' : '') + '</b><span>' + esc(t.summary) + '</span></a>';
    if (kids.length) {
      h += '<div class="chap-subs">';
      ch.node.children.forEach(function (sn) {
        var k = sn.page, subUn = isUnread(k) || sn.children.some(function (dn) { return isUnread(dn.page); });
        h += '<a class="chap-sub' + (subUn ? ' unread' : '') + '" href="#/p/' + esc(k.path) + '" title="' + esc(k.title) + '">' +
          (subUn ? '<i class="udot"></i>' : '') + (sn.num ? '<span class="hnum">' + esc(sn.num) + '</span>' : '') + esc(sn.label) +
          (sn.children.length ? ' <i class="more">+' + sn.children.length + '</i>' : '') + '</a>';
      });
      h += '</div>';
    }
    return h + '</div>';
  }

  function renderPage(pg, soft) {
    var art = $('art'), prev = state.blocks[pg.path] || null, now = {};
    if (!soft) { var ob = oldBlocks(pg.path); state.fresh = ob ? ob.reduce(function (m, k) { m[k] = 1; return m; }, {}) : null; }
    var nfresh = 0, meta = pg.meta;
    var crumbs = ancestors(pg.path).map(function (an) {
      var home = an.page.path === 'index';
      return '<a href="#/' + (home ? '' : 'p/' + esc(an.page.path)) + '">' + esc(crumbLabel(an.page.path)) + '</a>';
    });
    var top = document.createElement('div');
    top.innerHTML = '<div class="hier-bar"><div class="crumb">' + (crumbs.length ? crumbs.join(' › ') : 'Home &amp; catch-up') + '</div>' + levelBadgeHtml(pg.path) + '</div>' +
      '<h1>' + esc(meta.title || pg.path) + '</h1><div class="meta">' +
      (meta.status && meta.status !== 'current' ? '<span class="chip ' + esc(meta.status) + '">' + esc(meta.status) + '</span>' : '') +
      '<span>curated by ' + esc(meta.owner || 'unassigned') + '</span><span>updated ' + ago(pg.mtime) + '</span>' +
      (pg.path === 'index' ? '<span>· <a href="#/map">site map</a></span>' : '') + '</div>' +
      siblingBarHtml(pg.path) +
      (meta.status === 'archived' ? '<div class="arch-ban ui"><b>Archived record</b> — preserved for historical provenance and excluded from active reading.' +
        (meta.superseded_by ? ' Current page: <a href="#/p/' + esc(meta.superseded_by) + '">' + esc((byPath(meta.superseded_by) && byPath(meta.superseded_by).title) || meta.superseded_by) + '</a>.' : '') +
        (meta.archived_note ? ' ' + esc(meta.archived_note) : '') + ' · <a href="#/archive">All archived pages</a></div>' : '') +
      (pg.path === 'index' ? '<div id="hometop" class="ui"></div>' : '');
    var body = md(pg.md, pg.path), frag = document.createDocumentFragment(), heading = '', first = true;
    frag.appendChild(top);
    var kids = typeof body === 'string' ? [] : Array.prototype.slice.call(body.children);
    if (typeof body === 'string') { var raw = document.createElement('div'); raw.innerHTML = body; frag.appendChild(raw); }
    var anchored = {};
    kids.forEach(function (node) {
      var text = (node.textContent || '').trim().replace(/\s+/g, ' ');
      if (/^H[1-6]$/.test(node.tagName)) heading = text;
      var blk = document.createElement('div'); blk.className = 'blk' + (first && node.tagName === 'P' ? ' lead' : ''); first = false;
      var key = hash(node.tagName + text); now[key] = 1;
      if (soft && prev && !prev[key]) { blk.className += ' changed'; setTimeout(function () { blk.classList.remove('changed'); }, 60); }
      if (state.fresh && !state.fresh[key] && node.tagName !== 'DETAILS') { blk.className += ' fresh'; nfresh++; }
      blk.appendChild(node);
      if (node.tagName !== 'DETAILS') {
        var b = document.createElement('button'); b.type = 'button'; b.className = 'cbtn'; b.title = 'Comment on this'; b.textContent = '✎';
        var info = { heading: heading, quote: text.slice(0, 300) };
        b.onclick = function () { composer(blk, info); };
        blk.appendChild(b);
        pg.threads.forEach(function (th) {
          if (anchored[th.id] || !th.quote || th.resolved || th.archived) return;
          if (text && (text.indexOf(th.quote.slice(0, 60)) === 0 || th.quote.indexOf(text.slice(0, 60)) === 0)) { anchored[th.id] = 1; b.classList.add('has'); blk._threads = (blk._threads || []).concat([th]); }
        });
      }
      frag.appendChild(blk);
      var bTh = blk._threads || [];
      if (bTh.length > 2) {
        var bOld = document.createElement('details'); bOld.className = 'hist ui';
        bOld.innerHTML = '<summary>Show ' + (bTh.length - 2) + ' earlier inline comment' + (bTh.length - 2 === 1 ? '' : 's') + '</summary>' + bTh.slice(0, bTh.length - 2).map(threadHtml).join('');
        frag.appendChild(bOld);
        bTh = bTh.slice(bTh.length - 2);
      }
      bTh.forEach(function (th) { var d = document.createElement('div'); d.innerHTML = threadHtml(th); frag.appendChild(d.firstChild); });
    });
    var rest = pg.threads.filter(function (th) { return !anchored[th.id]; });
    var tail = document.createElement('div');
    var h = pg.path === 'index' ? '<div id="hometail" class="ui"></div>' : '';
    var curNode = nodeOf(pg.path);
    var lineOf = curNode && curNode.role === 'line' ? pg.path.split('/')[0] : null;
    if (lineOf) {
      var lChs = chaptersOf(lineOf), maxC = (state.hier && state.hier.budget && state.hier.budget.max_chapters_per_line) || 5;
      if (lChs.length) {
        h += '<div class="kids"><h4>Chapters in this line (' + lChs.length + ' of ' + maxC + ' max)</h4>';
        lChs.forEach(function (ch) { h += chapterCardHtml(ch); });
        h += '</div>';
      }
    } else if (curNode && curNode.role !== 'home' && curNode.children.length) {
      var secHead = curNode.role === 'chapter' ? 'Studies in Chapter ' + esc(curNode.num) + ' (' + curNode.children.length + ')' : 'Companion pages (' + curNode.children.length + ')';
      h += '<div class="kids"><h4>' + secHead + '</h4>';
      curNode.children.forEach(function (cn) {
        var k = cn.page, more = cn.children.length;
        h += '<a class="kid' + (isUnread(k) ? ' unread' : '') + '" href="#/p/' + esc(k.path) + '"><b>' +
          (isUnread(k) ? '<i class="udot"></i>' : '') + (cn.num ? '<span class="hnum">' + esc(cn.num) + '</span> ' : '') + esc(k.title) +
          (k.status === 'draft' ? ' <span class="chip draft">draft</span>' : '') + '</b><span>' + esc(k.summary) +
          (more ? ' <i class="more">+' + more + ' detail page' + (more > 1 ? 's' : '') + '</i>' : '') + ' · curated by ' + esc(k.owner) + '</span></a>';
      });
      h += '</div>';
    }
    if (pg.path !== 'index') h += nextCard(pg.path);
    function restItemHtml(th) {
      return (th.quote ? '<div class="thread q" style="border:0;background:none;padding:0;margin:8px 0 0"><span class="q">on: “' + esc(th.quote.slice(0, 140)) + '”</span></div>' : '') + threadHtml(th);
    }
    var activeRest = rest.filter(function (th) { return !th.resolved && !th.archived; }).slice().reverse();
    var doneRest = rest.filter(function (th) { return th.resolved || th.archived; }).slice().reverse();
    var MAX_THR = 3;
    h += '<div class="kids"><h4>Comments on this page' + (activeRest.length ? ' (' + activeRest.length + ' open)' : '') + '</h4><div id="pagecomment"><button type="button" id="pc" class="ui">Comment on the whole page</button></div>';
    activeRest.slice(0, MAX_THR).forEach(function (th) { h += restItemHtml(th); });
    if (activeRest.length > MAX_THR) {
      var olderOpen = activeRest.slice(MAX_THR);
      h += '<details class="hist"><summary>Show ' + olderOpen.length + ' older open thread' + (olderOpen.length === 1 ? '' : 's') + '</summary>';
      olderOpen.forEach(function (th) { h += restItemHtml(th); });
      h += '</details>';
    }
    if (doneRest.length) {
      h += '<details class="hist"><summary>' + doneRest.length + ' archived or resolved thread' + (doneRest.length === 1 ? '' : 's') + '</summary>';
      doneRest.forEach(function (th) { h += restItemHtml(th); });
      h += '</details>';
    }
    h += '</div>';
    if (pg.history && pg.history.length) {
      h += '<details class="hist"><summary>History</summary>';
      pg.history.forEach(function (x) { h += '<div>' + esc(x.at) + ' · ' + esc(x.by) + ' · ' + esc(x.what) + '</div>'; });
      h += '</details>';
    }
    tail.innerHTML = h; frag.appendChild(tail);
    var y = window.scrollY;
    if (soft && typing()) { state.pending = true; return; }
    art.innerHTML = ''; art.appendChild(frag);
    var pc = $('pc'); if (pc) pc.onclick = function () { composer($('pagecomment'), { heading: '', quote: '' }); };
    art.querySelectorAll('[data-resolve]').forEach(function (b) { b.onclick = function () { post('api/comment', { resolve: b.getAttribute('data-resolve') }).then(function () { load(true); }); }; });
    state.blocks[pg.path] = now; saveBlocks(pg.path, now);
    if (nfresh) { var note = document.createElement('div'); note.className = 'freshnote ui'; note.textContent = nfresh + ' part' + (nfresh > 1 ? 's' : '') + ' changed since you last read this page (marked with a bar)'; var mt = art.querySelector('.meta'); if (mt) mt.insertAdjacentElement('afterend', note); }
    if (pg.path === 'index' || lineOf) latest(pg.path === 'index' ? null : lineOf);
    if (soft) window.scrollTo(0, y); else window.scrollTo(0, 0);
    reopenDraft(); reopenReply(); applyBack();
    if (back) art.querySelectorAll('img').forEach(function (im) { if (!im.complete) im.addEventListener('load', applyBack); });
    document.title = (meta.title || CFG.title) + ' · ' + CFG.title;
    markSeen(pg.path, pg.mtime);
  }

  function groupUpdates(updates) {
    var map = {}, out = [];
    updates.forEach(function (x) {
      var key = x.at.slice(0, 10) + '|' + x.line + '|' + x.by;
      if (!map[key]) { map[key] = { head: x, earlier: [] }; out.push(map[key]); }
      else map[key].earlier.push(x);
    });
    return out;
  }
  function latest(line) {
    var currentPage = state.path;
    get('api/news').then(function (r) {
      if (state.path !== currentPage) return;
      state.lastNews = r;
      drawLatest(line, r);
    }).catch(function () { /* optional */ });
  }
  function top5Html(t5) {
    if (!t5) return '';
    var items = t5.items || [], dism = t5.dismissed || [], rem = t5.remaining || 0;
    if (!items.length && !dism.length) return '';
    var h = '<div class="top5-box"><div class="top5-hd"><b>Top 5 recent progress</b><span>' +
      (items.length ? 'mark read to rotate in next' + (rem ? ' · +' + rem + ' more' : '') : '<i class="ok">✓</i> all caught up on highlights') + '</span></div>';
    items.forEach(function (it, idx) {
      var pnum = hnum(it.page);
      h += '<div class="t5-card"><span class="t5-rank">' + (idx + 1) + '</span>' +
        '<a class="t5-body" href="#/p/' + esc(it.page) + '">' +
        '<span class="t5-meta">' + esc(lineTitle(it.line)) + (it.ts ? ' · ' + ago(it.ts) : '') + '</span>' +
        '<span class="t5-hl">' + esc(it.headline) + '</span>' +
        (it.detail ? '<span class="t5-det">' + esc(it.detail) + '</span>' : '') +
        '<span class="t5-pg">' + (pnum ? esc(pnum) + ' ' : '') + esc(shortLabel(it.page)) + ' →</span></a>' +
        '<button type="button" class="t5-read" data-pread="' + esc(it.id) + '" title="Mark read">✓ Read</button></div>';
    });
    if (dism.length) {
      h += '<details class="top5-done"><summary>Marked read (' + dism.length + ') · undo</summary>';
      dism.forEach(function (it) {
        h += '<div class="t5-card" style="padding:5px 0"><a class="t5-body" href="#/p/' + esc(it.page) + '"><span class="t5-det">' + esc(it.headline) + '</span></a>' +
          '<button type="button" class="t5-read" data-punread="' + esc(it.id) + '">Undo</button></div>';
      });
      h += '</details>';
    }
    return h + '</div>';
  }
  function drawLatest(line, r) {
    if (!r) return;
    var qn = state.questions || { open: 0, answered: 0 }, cm = state.comments || { open: 0, answered: 0 }, nun = unreadPages().length;
    if (!line) {
      var ht = $('hometop');
      if (ht) {
        var th = '<form id="askbar" class="askbar"><input id="askin" type="text" autocomplete="off" placeholder="Ask a question across the wiki"><button type="submit">Ask</button></form>';
        if (qn.answered || qn.open) th += '<a class="asknote" href="#/ask">' + (qn.answered ? qn.answered + ' question' + (qn.answered > 1 ? 's' : '') + ' answered' : '') + (qn.answered && qn.open ? ' · ' : '') + (qn.open ? qn.open + ' waiting' : '') + '</a>';
        if (cm.answered || cm.open) th += '<a class="asknote" href="#/comments">' + (cm.answered ? cm.answered + ' comment' + (cm.answered > 1 ? 's' : '') + ' answered' : '') + (cm.answered && cm.open ? ' · ' : '') + (cm.open ? cm.open + ' waiting' : '') + '</a>';
        th += '<div id="top5wrap">' + top5Html(r.top5) + '</div>';
        ht.innerHTML = th;
        var ab = $('askbar'); if (ab) ab.onsubmit = function (e) { e.preventDefault(); location.hash = '#/ask/' + encodeURIComponent($('askin').value.trim()); };
      }
    }
    var filt = line || state.newsFilter || '';
    var items = r.items.filter(function (x) { return !filt || x.line === filt; });
    var h = '<div class="latest ui">';
    if (!line && r.leads && r.leads.length) {
      h += '<h2>Lines (3-level hierarchy)</h2>';
      r.leads.forEach(function (l) {
        var chs = chaptersOf(l.line), u = isUnread(byPath(l.path));
        h += '<div class="chap-card' + (u ? ' unread' : '') + '">' +
          '<div class="ch-top"><span><b>Line ' + esc(l.num) + ' · ' + esc(lineTitle(l.line)) + '</b></span>' +
          '<span>' + chs.length + ' of ' + l.max_chapters + ' chapters · updated ' + ago(l.mtime) + '</span></div>' +
          '<a class="ch-main" href="#/p/' + esc(l.path) + '"><b>' + (u ? '<i class="udot"></i>' : '') + esc(l.title) + '</b>' +
          '<span>' + esc(l.lead.replace(/[*_`]/g, '')) + '</span></a>';
        if (chs.length) {
          h += '<div class="chap-subs">';
          chs.forEach(function (ch) {
            var cu = isUnread(ch.page) || ch.subpages.some(isUnread);
            h += '<a class="chap-sub' + (cu ? ' unread' : '') + '" href="#/p/' + esc(ch.page.path) + '" title="' + esc(ch.page.title) + '">' +
              (cu ? '<i class="udot"></i>' : '') + '<span class="hnum">' + esc(ch.num) + '</span>' + esc(ch.label) +
              (ch.subpages.length ? ' <i class="more">(' + ch.subpages.length + ')</i>' : '') + '</a>';
          });
          h += '</div>';
        }
        h += '</div>';
      });
      h += progPanel() + (nun ? '<a class="asknote" href="#/unread">All ' + nun + ' unread page' + (nun === 1 ? '' : 's') + '</a>' : '');
    }
    h += '<h2>Latest updates' + (line ? ' in this line' : ' (grouped by session)') + '</h2>';
    if (!line && lineOrder().length > 1) {
      h += '<div class="fbar"><button type="button" class="fpill' + (!filt ? ' on' : '') + '" data-lf="">All lines</button>';
      lineOrder().forEach(function (ln, idx) {
        h += '<button type="button" class="fpill' + (filt === ln ? ' on' : '') + '" data-lf="' + esc(ln) + '">' + (idx + 1) + '. ' + esc(lineTitle(ln)) + '</button>';
      });
      h += '</div>';
    }
    var today = new Date(), fmt = function (d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); };
    var t0 = fmt(today), y0 = fmt(new Date(today.getTime() - 864e5)), day = null, shown = 0;
    var updates = items.filter(function (x) { return !x.pages.every(function (p) { return p.new; }); });
    var created = items.filter(function (x) { return x.pages.every(function (p) { return p.new; }); });
    var groups = groupUpdates(updates).slice(0, line ? 10 : 18);
    function newsRow(x) {
      var un = x.pages.some(function (p) { return written(byPath(p.path)) && readAt(p.path) < x.ts - 60; });
      var pg0 = x.pages[0], pnum = hnum(pg0.path);
      return '<a class="news ' + (un ? 'unread' : 'read') + '" href="#/p/' + esc(pg0.path) + '"><span class="t">' +
        (un ? '<i class="udot"></i>' : '') + esc(x.at.slice(11)) + (line ? '' : ' · ' + esc(lineTitle(x.line))) + ' · ' + esc(x.by) + '</span>' +
        '<span class="s">' + esc(x.text) + '</span><span class="w">' + (pnum ? esc(pnum) + ' ' : '') + esc(pg0.title) + '</span></a>';
    }
    groups.forEach(function (g) {
      var x = g.head, d = x.at.slice(0, 10);
      if (d !== day) { day = d; h += '<div class="day">' + (d === t0 ? 'Today' : d === y0 ? 'Yesterday' : d) + '</div>'; }
      h += '<div class="news-grp">' + newsRow(x);
      if (g.earlier.length) {
        h += '<details class="earl"><summary>+' + g.earlier.length + ' earlier save' + (g.earlier.length > 1 ? 's' : '') + ' that day from ' + esc(x.by) + '</summary>';
        g.earlier.forEach(function (ex) { h += newsRow(ex); });
        h += '</details>';
      }
      h += '</div>';
      shown++;
    });
    if (!shown) h += '<p class="empty">No updates yet.</p>';
    if (created.length) {
      var n = created.reduce(function (a, x) { return a + x.pages.length; }, 0);
      var nu = 0; created.forEach(function (x) { x.pages.forEach(function (p) { if (isUnread(byPath(p.path))) nu++; }); });
      h += '<details' + (shown ? '' : ' open') + '><summary>' + n + ' newly added page' + (n > 1 ? 's' : '') + (nu ? ' · ' + nu + ' unread' : '') + '</summary>';
      created.forEach(function (x) { x.pages.forEach(function (p) { var u = isUnread(byPath(p.path)); h += '<a class="news ' + (u ? 'unread' : 'read') + '" href="#/p/' + esc(p.path) + '"><span class="t">' + (u ? '<i class="udot"></i>' : '') + esc(x.at.slice(5)) + (line ? '' : ' · ' + esc(lineTitle(x.line))) + '</span><span class="s"><b>' + esc(p.title) + '.</b> ' + esc(p.summary) + '</span></a>'; }); });
      h += '</details>';
    }
    h += '</div>';
    var old = document.querySelector('.latest'); if (old) old.remove();
    var box = document.createElement('div'); box.innerHTML = h;
    if (line) {
      var kids = $('art').querySelector('.kids');
      if (kids) kids.insertAdjacentElement('beforebegin', box.firstChild); else $('art').appendChild(box.firstChild);
    } else {
      var htail = $('hometail');
      if (htail) { htail.innerHTML = ''; htail.appendChild(box.firstChild); }
      else $('art').appendChild(box.firstChild);
    }
    wireProg($('art'));
    Array.prototype.forEach.call($('art').querySelectorAll('[data-lf]'), function (btn) {
      btn.onclick = function () { state.newsFilter = btn.getAttribute('data-lf') || ''; drawLatest(null, r); };
    });
    applyBack();
  }

  function renderAsk(prefill) {
    var art = $('art');
    art.innerHTML = '<h1>Ask a question</h1><div class="meta">The wiki matches your question to page owners; choose which hop session(s) receive it.</div>' +
      '<div class="composer ask"><textarea id="askq" placeholder="Ask about any finding, experiment, or component…"></textarea>' +
      '<div id="askroute"></div><div class="row"><button type="button" class="go" id="askgo">Ask</button><span class="msg" id="askmsg"></span></div></div>' +
      '<div id="qlist"></div>';
    document.title = 'Ask · ' + CFG.title;
    var ta = $('askq'), box = $('askroute'), picked = null, cur = { candidates: [], others: [], librarian: CFG.primary_librarian, confident: false }, timer = null, seq = 0;
    function row(session, label, sub, on) {
      return '<label class="rt"><input type="checkbox" data-s="' + esc(session) + '"' + (on ? ' checked' : '') + '><span><b>' + label + '</b><span class="sub">' + sub + '</span></span></label>';
    }
    function draw() {
      var on = picked || {}, h = '';
      if (!picked) { on = {}; if (cur.confident && cur.candidates.length) on[cur.candidates[0].session] = 1; else on[cur.librarian] = 1; }
      if (cur.candidates.length) {
        h += '<div class="rh">Matching page owners</div>';
        cur.candidates.forEach(function (c) {
          h += row(c.session, esc(c.pages[0].title), 'curated by ' + esc(c.session) + ' · <a href="#/p/' + esc(c.pages[0].path) + '" target="_blank" rel="noopener">open page</a>', on[c.session]);
        });
      } else if (ta.value.trim().length > 8) h += '<div class="rh">No page matches these words yet</div>';
      h += row(cur.librarian, 'Librarian (' + esc(cur.librarian) + ')', 'answers from the wiki or routes your question to the right session', on[cur.librarian]);
      var shown = {}; cur.candidates.forEach(function (c) { shown[c.session] = 1; });
      var rest = cur.others.filter(function (o) { return !shown[o.session]; });
      if (rest.length) {
        var anyOn = rest.some(function (o) { return on[o.session]; });
        h += '<details' + (anyOn ? ' open' : '') + '><summary>Other sessions</summary>';
        rest.forEach(function (o) { h += row(o.session, esc(o.session), esc(o.part || ''), on[o.session]); });
        h += '</details>';
      }
      box.innerHTML = h;
      box.querySelectorAll('input').forEach(function (i) { i.onchange = function () { picked = {}; box.querySelectorAll('input:checked').forEach(function (x) { picked[x.getAttribute('data-s')] = 1; }); }; });
    }
    function lookup() {
      var my = ++seq, v = ta.value.trim();
      get('api/route?q=' + encodeURIComponent(v)).then(function (r) { if (my === seq) { cur = r; draw(); } }).catch(function () { /* keep */ });
    }
    ta.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(lookup, 350); lsSet('hopWikiAsk', ta.value.trim() ? { text: ta.value, t: nowS() } : null); });
    var kept = lsGet('hopWikiAsk');
    if (prefill) ta.value = prefill; else if (kept && kept.text && nowS() - kept.t < DRAFT_TTL) ta.value = kept.text;
    lookup();
    $('askgo').onclick = function () {
      var text = ta.value.trim(), msg = $('askmsg'); if (!text) { ta.focus(); return; }
      var to = []; box.querySelectorAll('input:checked').forEach(function (x) { to.push(x.getAttribute('data-s')); });
      if (!to.length) { msg.textContent = 'select at least one session'; return; }
      var id = 'q_' + Array.from(crypto.getRandomValues(new Uint8Array(4))).map(function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
      var why = {}; cur.candidates.forEach(function (c) { why[c.session] = c.pages[0]; });
      var W = CFG.wiki_cmd || 'bin/wiki';
      $('askgo').disabled = true; msg.textContent = 'sending…';
      Promise.all(to.map(function (name) {
        var typed = name === cur.librarian
          ? '[' + CFG.title + ' question from ' + CFG.owner + ', for librarian] ' + text + '  — Answer from the wiki or pass it to the session that knows, then reply with: ' + W + ' reply ' + id + ' "<answer>"'
          : '[' + CFG.title + ' question from ' + CFG.owner + '] ' + text + '  — Routed via "' + (why[name] ? why[name].title : 'your pages') + '". Delegate longer lookups to a subagent; answer in 2-5 plain sentences with key numbers and baselines, update the page if needed, and reply with: ' + W + ' reply ' + id + ' "<answer>"';
        return sendToSession(name, typed).then(function (st) { return [name, st]; });
      })).then(function (res) {
        var delivery = {}; res.forEach(function (x) { delivery[x[0]] = x[1]; });
        return post('api/comment', { question: true, id: id, text: text, to: to, delivery: delivery, pages: cur.candidates.map(function (c) { return c.pages[0].path; }) });
      }).then(function (r) {
        $('askgo').disabled = false;
        if (r.ok) { ta.value = ''; lsSet('hopWikiAsk', null); picked = null; msg.textContent = ''; lookup(); questions(); load(true); } else msg.textContent = 'not saved: ' + (r.error || r._status);
      });
    };
    questions();
  }
  function questions() {
    var el = $('qlist'); if (!el) return;
    get('api/threads').then(function (r) {
      var qs = r.threads.filter(function (t) { return t.kind === 'question'; }).reverse();
      var open = qs.filter(function (t) { return !t.resolved && !t.archived; }), done = qs.filter(function (t) { return t.resolved || t.archived; });
      var h = '<div class="kids"><h4>Questions</h4>';
      if (!qs.length) h += '<p class="empty">None yet.</p>';
      open.slice(0, 3).forEach(function (t) { h += threadHtml(t); });
      if (open.length > 3) { h += '<details class="hist"><summary>Show ' + (open.length - 3) + ' older open question' + (open.length - 3 === 1 ? '' : 's') + '</summary>'; open.slice(3).forEach(function (t) { h += threadHtml(t); }); h += '</details>'; }
      if (done.length) { h += '<details class="hist"><summary>' + done.length + ' archived or done</summary>'; done.forEach(function (t) { h += threadHtml(t); }); h += '</details>'; }
      el.innerHTML = h + '</div>'; reopenReply();
      el.querySelectorAll('[data-resolve]').forEach(function (b) { b.onclick = function () { post('api/comment', { resolve: b.getAttribute('data-resolve') }).then(function () { questions(); load(true); }); }; });
    });
  }

  function renderUnread() {
    var ps = unreadPages().sort(function (a, b) { return b.mtime - a.mtime; });
    get('api/news').catch(function () { return { items: [] }; }).then(function (r) {
      var last = {}; r.items.forEach(function (x) { if (!x.pages.every(function (q) { return q.new; })) x.pages.forEach(function (q) { if (!last[q.path]) last[q.path] = x; }); });
      var h = '<h1>Unread</h1><div class="meta">' + (ps.length ? ps.length + ' page' + (ps.length === 1 ? '' : 's') + ' changed since you last read ' + (ps.length === 1 ? 'it' : 'them') : 'Nothing unread.') + '</div>';
      h += progPanel() + '<div class="ui">';
      ps.forEach(function (p) {
        var n = last[p.path], top = p.path.split('/')[0];
        h += '<a class="news unread" href="#/p/' + esc(p.path) + '"><span class="t"><i class="udot"></i>' + esc(lineTitle(top)) + ' · ' + ago(p.mtime) + ' · ' + (readAt(p.path) ? 'changed' : 'not opened yet') + '</span>' +
          '<span class="s"><b>' + esc(p.title) + '</b></span><span class="w2">' + esc(n && readAt(p.path) < n.ts ? n.text : p.summary) + '</span></a>';
      });
      h += '</div>';
      if (ps.length) h += '<p style="margin-top:16px"><button type="button" id="allread" class="ui plain">Mark all as read</button></p>';
      $('art').innerHTML = h; document.title = 'Unread · ' + CFG.title; wireProg($('art')); applyBack();
      var ar = $('allread'); if (ar) ar.onclick = function () { ar.disabled = true; post('api/comment', { read: 'all' }).then(function () { load(false); }); };
    });
  }

  function renderComments() {
    get('api/threads').then(function (r) {
      r.threads = r.threads.filter(function (t) { return t.kind !== 'question'; });
      var open = r.threads.filter(function (t) { return !t.resolved && !t.archived; }).reverse(), done = r.threads.filter(function (t) { return t.resolved || t.archived; }).reverse();
      var h = '<h1>All comments</h1><div class="meta">' + open.length + ' open · ' + done.length + ' archived or done</div>';
      function cRow(t) {
        var p = byPath(t.page);
        return '<div class="crumb" style="margin-top:12px"><a href="#/p/' + esc(t.page) + '">' + esc(p ? p.title : t.page) + '</a>' + (t.heading ? ' › ' + esc(t.heading) : '') + '</div>' + threadHtml(t);
      }
      open.forEach(function (t) { h += cRow(t); });
      if (done.length) {
        h += '<details class="hist" style="margin-top:16px"><summary>' + done.length + ' archived or resolved thread' + (done.length === 1 ? '' : 's') + '</summary>';
        done.forEach(function (t) { h += cRow(t); });
        h += '</details>';
      }
      if (!r.threads.length) h += '<p class="empty">No comments yet. Tap the pencil beside any paragraph.</p>';
      $('art').innerHTML = h; document.title = 'All comments · ' + CFG.title; reopenReply(); applyBack();
      $('art').querySelectorAll('[data-resolve]').forEach(function (b) { b.onclick = function () { post('api/comment', { resolve: b.getAttribute('data-resolve') }).then(renderComments); }; });
    });
  }

  function renderMap() {
    var maxC = (state.hier && state.hier.budget && state.hier.budget.max_chapters_per_line) || 5;
    var nCh = lineOrder().reduce(function (a, l) { return a + chaptersOf(l).length; }, 0);
    var nSt = Object.keys(state.outline || {}).filter(function (k) { return state.outline[k].role === 'study'; }).length;
    var h = '<div class="hier-bar"><div class="crumb"><a href="#/">Home</a> › Site map</div><span class="lvl-pill ui">Explicit 3-level hierarchy</span></div>' +
      '<h1>Site map</h1><div class="meta"><span>' + lineOrder().length + ' lines</span><span>' + nCh + ' chapters (cap ≤' + maxC + '/line)</span><span>' + nSt + ' study sub-pages</span></div>' +
      '<div class="fbar ui">' +
      '<button type="button" class="fpill' + (state.mapOpen ? ' on' : '') + '" id="maptog">' + (state.mapOpen ? 'Showing sub-pages' : 'Chapters only') + '</button>' +
      '<button type="button" class="fpill' + (state.mapUnread ? ' on' : '') + '" id="mapun">Unread only</button>' +
      '</div>';
    lineOrder().forEach(function (ln, li) {
      var lnum = li + 1, ov = byPath(ln + '/index'), chs = chaptersOf(ln);
      if (state.mapUnread) {
        var anyLineUn = (ov && isUnread(ov)) || chs.some(function (c) { return isUnread(c.page) || subtreePages(c.node).some(isUnread); });
        if (!anyLineUn) return;
      }
      h += '<div class="map-line ui"><h2><a href="#/p/' + esc(ln) + '/index">' + lnum + '. ' + esc(lineTitle(ln)) + '</a>' +
        '<span class="lvl-pill"><i class="ok">✓</i> ' + chs.length + '/' + maxC + ' chapters</span></h2>';
      if (ov && (!state.mapUnread || isUnread(ov))) {
        h += '<div style="font-size:13.5px;color:var(--ink2);margin-bottom:4px"><a href="#/p/' + esc(ov.path) + '">' + (isUnread(ov) ? '<i class="udot"></i>' : '') + '<b>Overview:</b> ' + esc(ov.title) + '</a></div>';
      }
      chs.forEach(function (ch) {
        var t = ch.page, visSub = ch.node.children.filter(function (sn) { return !state.mapUnread || isUnread(sn.page) || sn.children.some(function (dn) { return isUnread(dn.page); }); });
        if (state.mapUnread && !isUnread(t) && !visSub.length) return;
        h += '<div class="map-ch"><div><a href="#/p/' + esc(t.path) + '">' + (isUnread(t) ? '<i class="udot"></i>' : '') +
          '<b>' + esc(ch.num) + ' ' + esc(ch.label) + '</b> — ' + esc(t.title) + '</a> <span style="font-size:12px;color:var(--muted)">· ' + mins(t) + ' min · ' + esc(t.owner) + '</span></div>';
        if (state.mapOpen && visSub.length) {
          h += '<div class="map-subs">';
          visSub.forEach(function (sn) {
            var k = sn.page;
            h += '<a class="map-sub" href="#/p/' + esc(k.path) + '">' + (isUnread(k) ? '<i class="udot"></i>' : '') +
              '<span class="hnum">' + esc(sn.num) + '</span> <b>' + esc(sn.label) + ':</b> ' + esc(k.title) +
              (sn.children.length ? ' <span class="more">(+' + sn.children.length + ' detail)</span>' : '') +
              ' <span style="font-size:12px;color:var(--muted)">· ' + mins(k) + ' min</span></a>';
          });
          h += '</div>';
        }
        h += '</div>';
      });
      h += '</div>';
    });
    $('art').innerHTML = h;
    document.title = 'Site map · ' + CFG.title;
    var mt = $('maptog'); if (mt) mt.onclick = function () { state.mapOpen = !state.mapOpen; renderMap(); };
    var mu = $('mapun'); if (mu) mu.onclick = function () { state.mapUnread = !state.mapUnread; renderMap(); };
    applyBack();
  }

  function renderGlossary() {
    var items = state.glossary || [];
    var fk = state.gKind || '', fl = state.gLine || '', fq = (state.gQ || '').toLowerCase().trim();
    var h = '<div class="hier-bar"><div class="crumb"><a href="#/">Home</a> › Glossary</div><span class="lvl-pill ui">Plain-English reference</span></div>' +
      '<h1>Glossary</h1>' +
      '<div class="meta"><span>' + items.length + ' term' + (items.length === 1 ? '' : 's') + '</span><span>dotted terms on any page open an inline definition on tap or hover</span></div>' +
      '<div class="ui"><input id="gqin" type="search" value="' + esc(state.gQ || '') + '" placeholder="Filter terms…" style="width:100%;font-size:15px;padding:8px 11px;border:1px solid var(--rule);border-radius:8px;background:var(--panel);color:var(--ink);margin-bottom:8px">' +
      '<div class="fbar">' +
      [['', 'All (' + items.length + ')'], ['shorthand', 'Shorthand'], ['benchmark', 'Benchmarks'], ['metric', 'Metrics'], ['method', 'Methods'], ['concept', 'Concepts'], ['architecture', 'Architecture']].map(function (kv) {
        return '<button type="button" class="fpill' + (fk === kv[0] ? ' on' : '') + '" data-gk="' + kv[0] + '">' + kv[1] + '</button>';
      }).join('') + '</div>' +
      '<div class="fbar" style="margin-bottom:12px">' +
      [['', 'All lines'], ['shared', 'Shared']].concat(lineOrder().map(function (ln, i) { return [ln, (i + 1) + '. ' + lineTitle(ln)]; })).map(function (kv) {
        return '<button type="button" class="fpill' + (fl === kv[0] ? ' on' : '') + '" data-gl="' + kv[0] + '">' + esc(kv[1]) + '</button>';
      }).join('') + '</div></div><div id="glist">';
    var shown = items.filter(function (it) {
      if (fk && it.kind !== fk) return false;
      if (fl && it.line !== fl) return false;
      if (fq && (it.term + ' ' + it.plain + ' ' + (it.match || []).join(' ')).toLowerCase().indexOf(fq) < 0) return false;
      return true;
    });
    h += shown.length ? shown.map(gcardHtml).join('') : '<p class="empty">No glossary entries yet. Add terms with <code>wiki glossary --add ...</code>.</p>';
    h += '</div>';
    $('art').innerHTML = h; document.title = 'Glossary · ' + CFG.title;
    var gin = $('gqin');
    if (gin) gin.oninput = function () {
      state.gQ = this.value;
      var qlow = state.gQ.toLowerCase().trim();
      var sub = items.filter(function (it) {
        if (state.gKind && it.kind !== state.gKind) return false;
        if (state.gLine && it.line !== state.gLine) return false;
        if (qlow && (it.term + ' ' + it.plain + ' ' + (it.match || []).join(' ')).toLowerCase().indexOf(qlow) < 0) return false;
        return true;
      });
      $('glist').innerHTML = sub.length ? sub.map(gcardHtml).join('') : '<p class="empty">No glossary entries match this filter.</p>';
    };
    Array.prototype.forEach.call($('art').querySelectorAll('[data-gk]'), function (b) { b.onclick = function () { state.gKind = b.getAttribute('data-gk') || ''; renderGlossary(); }; });
    Array.prototype.forEach.call($('art').querySelectorAll('[data-gl]'), function (b) { b.onclick = function () { state.gLine = b.getAttribute('data-gl') || ''; renderGlossary(); }; });
  }

  function renderArchive() {
    var arch = state.tree.filter(function (p) { return p.status === 'archived'; });
    var h = '<div class="hier-bar"><div class="crumb"><a href="#/">Home</a> › Archive</div><span class="lvl-pill ui">Historical records</span></div>' +
      '<h1>Archived pages</h1><div class="meta"><span>' + arch.length + ' archived page' + (arch.length === 1 ? '' : 's') + '</span>' +
      '<span>Preserved for provenance after live pages reached a settled answer (excluded from unread counts)</span></div>';
    if (!arch.length) {
      h += '<p class="empty">No pages archived yet. Retire settled exploratory pages with <code>wiki archive</code> so live pages stay concise.</p>';
    } else {
      var known = {}; lineOrder().forEach(function (l) { known[l] = 1; });
      lineOrder().concat(['other']).forEach(function (ln) {
        var sub = arch.filter(function (p) { var l0 = p.path.split('/')[0]; return ln === 'other' ? !known[l0] : l0 === ln; });
        if (!sub.length) return;
        h += '<div class="kids"><h4>' + esc(ln === 'other' ? 'Other' : lineTitle(ln)) + ' (' + sub.length + ')</h4>';
        sub.forEach(function (p) {
          var sup = p.superseded_by ? ' · superseded by ' + ((byPath(p.superseded_by) && byPath(p.superseded_by).title) || p.superseded_by) : '';
          h += '<a class="kid" href="#/p/' + esc(p.path) + '"><b>' + esc(p.title) + ' <span class="chip archived">archived</span></b>' +
            '<span>' + esc(p.summary) + esc(sup) + ' · ' + (p.total_words || p.words || 0) + ' words</span></a>';
        });
        h += '</div>';
      });
    }
    $('art').innerHTML = h; document.title = 'Archive · ' + CFG.title;
  }

  function route() {
    var h = location.hash || '#/';
    if (h === '#/map') return '#map';
    if (h === '#/glossary') return '#glossary';
    if (h === '#/archive') return '#archive';
    if (h === '#/comments') return '#comments';
    if (h.indexOf('#/ask') === 0) return '#ask';
    if (h === '#/unread') return '#unread';
    var v = h.match(/^#\/v\/(.+)$/); if (v) { try { return '#view:' + decodeURIComponent(v[1]); } catch (e) { return 'index'; } }
    var m = h.match(/^#\/p\/(.+)$/); return m ? decodeURIComponent(m[1]) : 'index';
  }
  function applyConfig(cfg) {
    if (!cfg) return;
    CFG = cfg;
    var br = $('brand'); if (br && cfg.title) br.textContent = cfg.title;
  }
  function load(soft) {
    state.path = route();
    var isView = state.path.indexOf('#view:') === 0;
    document.body.classList.toggle('viewing', isView);
    if (!isView) state.figResize = null;
    hideGpop();
    return get('api/tree').then(function (t) {
      if (t.config) applyConfig(t.config);
      state.tree = t.pages; state.shelves = t.shelves || {}; state.hier = t.hierarchy || null; state.glossary = t.glossary || [];
      state.gmatcher = buildGlossaryMatcher(state.glossary); state.outline = buildOutline(t.pages, state.shelves);
      state.open = t.open; state.v = t.v; state.questions = t.questions; state.comments = t.comments; state.read = t.read || {}; state.prog = t.prog || null;
      $('live').textContent = 'live'; $('live').className = 'on';
      if (state.path.indexOf('#view:') === 0) { renderNav(); return renderView(state.path.slice(6), soft); }
      state.viewing = null;
      if (state.path === '#map') { renderNav(); return renderMap(); }
      if (state.path === '#glossary') { renderNav(); return renderGlossary(); }
      if (state.path === '#archive') { renderNav(); return renderArchive(); }
      if (state.path === '#unread') { renderNav(); return renderUnread(); }
      if (state.path === '#comments') { renderNav(); if (soft && typing()) { state.pending = true; return; } return renderComments(); }
      if (state.path === '#ask') {
        renderNav();
        if (soft && $('askq')) { if (typing()) { state.pending = true; return; } return questions(); }
        var m = (location.hash || '').match(/^#\/ask\/(.+)$/), pre = '';
        try { pre = m ? decodeURIComponent(m[1]) : ''; } catch (e) { pre = ''; }
        return renderAsk(pre);
      }
      return get('api/page?path=' + encodeURIComponent(state.path)).then(function (pg) {
        if (pg.redirect) { location.replace('#/p/' + pg.redirect); return; }
        state.page = pg; renderPage(pg, soft); renderNav();
      }).catch(function () { renderNav(); $('art').innerHTML = '<h1>No such page</h1><p><a href="#/">Home</a></p>'; });
    }).catch(function () { $('live').textContent = 'offline'; $('live').className = ''; });
  }

  var qt = null;
  $('q').addEventListener('input', function () {
    clearTimeout(qt); var v = this.value.trim();
    qt = setTimeout(function () {
      if (v.length < 2) { load(false); return; }
      get('api/search?q=' + encodeURIComponent(v)).then(function (r) {
        var h = '<h1>Search: ' + esc(v) + '</h1>';
        if (r.glossary && r.glossary.length) h += '<div class="kids" style="margin-top:8px"><h4>Glossary</h4>' + r.glossary.map(gcardHtml).join('') + '</div><div class="kids"><h4>Pages</h4>';
        r.hits.forEach(function (x) { h += '<a class="kid" href="#/p/' + esc(x.path) + '"><b>' + esc(x.title) + (x.status === 'archived' ? ' <span class="chip archived">archived</span>' : '') + '</b><span>' + esc(x.line) + '</span></a>'; });
        if (r.glossary && r.glossary.length) h += '</div>';
        $('art').innerHTML = h + ((r.hits.length || (r.glossary && r.glossary.length)) ? '' : '<p class="empty">Nothing found.</p>');
      });
    }, 250);
  });
  $('navbtn').onclick = function () { $('nav').classList.toggle('open'); };
  document.addEventListener('click', function (e) {
    if (!e.target.closest) return;
    var gt = e.target.closest('.gterm');
    if (gt) { e.preventDefault(); showGpop(gt); return; }
    if (!e.target.closest('#gpop')) hideGpop();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') hideGpop(); });
  var ghover = null;
  $('art').addEventListener('mouseover', function (e) {
    if (!e.target.closest || !window.matchMedia || !window.matchMedia('(hover: hover)').matches) return;
    var gt = e.target.closest('.gterm');
    clearTimeout(ghover);
    if (gt) ghover = setTimeout(function () { showGpop(gt); }, 180);
  });
  $('art').addEventListener('click', function (e) {
    if (!e.target.closest) return;
    var b = e.target.closest('[data-pread]');
    if (b) { b.disabled = true; return post('api/comment', { progress_read: b.getAttribute('data-pread') }).then(function (res) { if (res.top5) { if (state.lastNews) state.lastNews.top5 = res.top5; var w = $('top5wrap'); if (w) w.innerHTML = top5Html(res.top5); } }); }
    b = e.target.closest('[data-punread]');
    if (b) { b.disabled = true; return post('api/comment', { progress_unread: b.getAttribute('data-punread') }).then(function (res) { if (res.top5) { if (state.lastNews) state.lastNews.top5 = res.top5; var w = $('top5wrap'); if (w) w.innerHTML = top5Html(res.top5); } }); }
    b = e.target.closest('[data-arch]');
    if (b) { b.disabled = true; return post('api/comment', { archive: b.getAttribute('data-arch') }).then(function () { load(true); }); }
    b = e.target.closest('[data-unarch]');
    if (b) { b.disabled = true; return post('api/comment', { archive: b.getAttribute('data-unarch'), undo: true }).then(function () { load(true); }); }
    b = e.target.closest('[data-reply]'); if (b) return replyBox(b);
  });
  ['resize', 'orientationchange'].forEach(function (ev) { window.addEventListener(ev, function () { if (state.figResize) state.figResize(); }); });
  ['fullscreenchange', 'webkitfullscreenchange'].forEach(function (ev) { document.addEventListener(ev, function () { if (state.figResize) state.figResize(); }); });
  window.addEventListener('hashchange', function () { $('nav').classList.remove('open'); $('q').value = ''; var p = load(false); if (p && p.then) p.then(savePlace); });
  setInterval(function () {
    if (document.hidden) return;
    get('api/version').then(function (r) {
      $('live').textContent = 'live'; $('live').className = 'on';
      if (r.app) {
        var ae = document.activeElement;
        var typingNow = $('q').value.trim() || ($('askin') && $('askin').value.trim()) || (ae && /^(TEXTAREA|INPUT)$/.test(ae.tagName));
        if (!state.app) state.app = r.app;
        else if (r.app !== state.app && !typingNow) { location.reload(); return; }
      }
      if (state.v && r.v !== state.v && !$('q').value.trim() && !($('askin') && $('askin').value.trim())) load(true);
    }).catch(function () { $('live').textContent = 'offline'; $('live').className = ''; });
  }, 4000);
  (function () {
    var pl = lsGet('hopWikiPlace');
    if (location.hash || !pl || !pl.h || nowS() - pl.t > PLACE_TTL) return;
    back = pl;
    if (pl.h !== '#/') try { history.replaceState(null, '', pl.h); } catch (e) { back = null; }
    ['touchstart', 'wheel', 'keydown', 'mousedown'].forEach(function (ev) { window.addEventListener(ev, endBack, { passive: true, once: true }); });
    setTimeout(endBack, 5000);
  })();
  var st = null;
  window.addEventListener('scroll', function () { clearTimeout(st); st = setTimeout(savePlace, 250); }, { passive: true });
  window.addEventListener('pagehide', savePlace);
  document.addEventListener('visibilitychange', function () { if (document.hidden) savePlace(); });
  load(false);
})();
