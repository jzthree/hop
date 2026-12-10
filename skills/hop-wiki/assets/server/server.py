#!/usr/bin/env python3
"""Hop wiki server: serves pages/ as a mobile- and desktop-friendly reading site with live comments.

Designed to run locally on 127.0.0.1 and be exposed behind hop's own authentication via:
  hop port <port> <name>
"""
import argparse
import base64
import collections
import fcntl
import json
import math
import mimetypes
import os
import re
import subprocess
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAGES = os.path.join(ROOT, "pages")
LEDGER = os.environ.get("WIKI_LEDGER") or os.path.join(ROOT, "ledger")
IMG = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"}
CSP_APP = (
    "default-src 'self'; script-src 'self' https://cdnjs.cloudflare.com; "
    "style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; "
    "frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
)
# An interactive figure (figs/<name>.html, shown in a page by ![what it shows](figs/<name>.html)): its own scripts run,
# in a sandbox with no origin of its own, so it cannot read the wiki's sign-in, its pages or its /api/, and it fetches
# nothing from the network: everything it shows is inside the file (scripts from the usual CDNs excepted).
FIG_HTML_MAX = 15_000_000
CSP_FIG = ("sandbox allow-scripts allow-downloads; default-src 'none'; "
           "script-src 'unsafe-inline' 'unsafe-eval' blob: https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com; "
           "style-src 'unsafe-inline' https://fonts.googleapis.com; font-src data: https://fonts.gstatic.com; "
           "img-src data: blob:; media-src data: blob:; worker-src blob:; connect-src data: blob:; base-uri 'none'; form-action 'none'")
READLOG, ROUND_N = "readlog", 5

STOP = set(
    """a an the of to in on for and or is are was were be been do does did have has had we you i it this that these those with
without what which who whom how why when where can could should would will not no yes our their its as at by from into than then there so
if but about any some more most much many very also just only vs versus against between each per over under after before still yet now new
use used using get got one two tell me my us show know think want need like make made does there here""".split()
)


def wiki_config():
    try:
        cfg = json.load(open(os.path.join(ROOT, "wiki.json"), encoding="utf-8"))
    except Exception:
        cfg = {}
    title = str(cfg.get("title") or "Project Wiki").strip() or "Project Wiki"
    owner = str(cfg.get("owner") or "Owner").strip() or "Owner"
    libs = cfg.get("librarians")
    if isinstance(libs, str):
        libs = [libs]
    libs = [str(x).strip() for x in (libs or ["manager"]) if str(x).strip()]
    primary = libs[0] if libs else "manager"
    wiki_cmd = str(cfg.get("wiki_cmd") or os.path.join(ROOT, "bin", "wiki")).strip()
    return {
        "title": title,
        "owner": owner,
        "librarians": libs,
        "primary_librarian": primary,
        "wiki_cmd": wiki_cmd,
        "wiki_root": ROOT,
        "port": int(cfg.get("port") or 8377),
    }


def read_page(path):
    txt = open(path, encoding="utf-8").read()
    meta, body = {}, txt
    m = re.match(r"^---\n(.*?)\n---\n?(.*)$", txt, re.S)
    if m:
        for line in m.group(1).splitlines():
            if ":" in line:
                k, v = line.split(":", 1)
                meta[k.strip()] = v.split(" #")[0].strip() if k.strip() == "status" else v.strip()
        body = m.group(2)
    return meta, body


def ledger(name, base=None):
    p = os.path.join(base or LEDGER, name + ".jsonl")
    if not os.path.exists(p):
        return []
    out = []
    for l in open(p, encoding="utf-8"):
        if not l.strip():
            continue
        try:
            out.append(json.loads(l))
        except Exception:
            pass
    return out


def append(name, rec, base=None):
    os.makedirs(base or LEDGER, exist_ok=True)
    with open(os.path.join(base or LEDGER, name + ".jsonl"), "a", encoding="utf-8") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")


def strip_details(text):
    pos, out, depth = 0, [], 0
    for m in re.finditer(r"<(/?)details\b[^>]*>", text, flags=re.I):
        if m.group(1) == "":
            if depth == 0:
                out.append(text[pos:m.start()])
            depth += 1
        else:
            if depth > 0:
                depth -= 1
                if depth == 0:
                    out.append(" ")
                    pos = m.end()
    if depth == 0:
        out.append(text[pos:])
    return "".join(out)


def safe(base, relpath):
    p = os.path.realpath(os.path.join(base, relpath))
    return p if p.startswith(os.path.realpath(base) + os.sep) else None


def pages():
    out = []
    if not os.path.isdir(PAGES):
        return out
    for d, ds, fs in os.walk(PAGES):
        ds[:] = [x for x in ds if x != "figs"]
        for f in fs:
            if f.endswith(".md"):
                p = os.path.join(d, f)
                meta, body = read_page(p)
                rel_p = os.path.relpath(p, PAGES)[:-3].replace(os.sep, "/")
                out.append(
                    {
                        "path": rel_p,
                        "title": meta.get("title", f[:-3]),
                        "owner": meta.get("owner", ""),
                        "summary": meta.get("summary", ""),
                        "status": meta.get("status", "draft"),
                        "mtime": int(os.path.getmtime(p)),
                        "superseded_by": meta.get("superseded_by", ""),
                        "archived_note": meta.get("archived_note", ""),
                        "order": int(meta["order"]) if meta.get("order", "").isdigit() else 50,
                        "words": len(re.findall(r"\w+", strip_details(body))),
                        "total_words": len(re.findall(r"\w+", body)),
                    }
                )
    return sorted(out, key=lambda x: x["path"])


def shelf_raw():
    try:
        return json.load(open(os.path.join(ROOT, "shelves.json"), encoding="utf-8"))
    except Exception:
        return {"budget": {}, "lines": {}, "line_titles": {}, "labels": {}}


def glossary_items():
    try:
        return json.load(open(os.path.join(ROOT, "glossary.json"), encoding="utf-8")).get("items", [])
    except Exception:
        return []


def shelves():
    d = shelf_raw()
    out = {}
    for k, v in d.get("lines", {}).items():
        out[k] = []
        for sh in v:
            ch = str(sh.get("chapter") or (sh.get("pages") or [""])[0])
            out[k].append(
                {
                    "title": str(sh.get("title", "")),
                    "chapter": ch,
                    "pages": [ch] if ch else [str(x) for x in sh.get("pages", [])],
                    "subpages": [str(x) for x in sh.get("subpages", [])],
                }
            )
    return out


def hierarchy_meta():
    d = shelf_raw()
    sh = shelves()
    lines = list(sh.keys())
    nums = {}
    for li, ln in enumerate(lines, 1):
        nums[ln + "/index"] = str(li)
        for ci, c in enumerate(sh.get(ln, []), 1):
            cnum = f"{li}.{ci}"
            if c["chapter"]:
                nums[c["chapter"]] = cnum
            for si, sp in enumerate(c.get("subpages", []), 1):
                nums[sp] = f"{li}.{ci}.{si}"
    return {
        "lines": lines,
        "line_titles": d.get("line_titles", {}),
        "labels": d.get("labels", {}),
        "budget": d.get("budget", {"max_lines": max(5, len(lines)), "max_chapters_per_line": 5, "max_depth": 3}),
        "nums": nums,
    }


def moved():
    m = {r["from"]: r["into"] for r in ledger("redirects") if r.get("from") and r.get("into")}

    def end(x, n=0):
        return end(m[x], n + 1) if x in m and n < 10 else x

    return {k: end(k) for k in m}


def resolve_page_slug(rel_slug, pgs=None, mv=None, sh=None):
    rel_slug = re.sub(r"\.md$", "", str(rel_slug or "").strip().strip("/"))
    if not rel_slug:
        return None
    fp = safe(PAGES, rel_slug + ".md")
    if fp and os.path.isfile(fp):
        return rel_slug
    mv = mv if mv is not None else moved()
    if rel_slug in mv:
        to = mv[rel_slug]
        fp2 = safe(PAGES, to + ".md")
        if fp2 and os.path.isfile(fp2):
            return to
    all_paths = [p["path"] if isinstance(p, dict) else str(p) for p in (pgs if pgs is not None else pages())]
    pset = set(all_paths)
    parts = rel_slug.split("/")
    line = parts[0]
    sh = sh if sh is not None else shelves()
    for ch in sh.get(line, []):
        ch_stem = re.sub(r"/index$", "", ch.get("chapter") or "")
        if ch_stem and rel_slug.startswith(ch_stem + "/"):
            tail = rel_slug[len(ch_stem) + 1:]
            for sp in ch.get("subpages", []):
                sp_no_idx = re.sub(r"/index$", "", sp)
                if sp_no_idx.endswith("/" + tail) and sp in pset:
                    return sp
                cand = sp_no_idx + "/" + tail
                if cand in pset:
                    return cand
                if cand + "/index" in pset:
                    return cand + "/index"
    if len(parts) >= 2:
        leaf = parts[-1]
        cands = [p for p in all_paths if p.split("/")[0] == line and re.sub(r"/index$", "", p).split("/")[-1] == leaf]
        if len(cands) == 1:
            return cands[0]
    return None


def archived_ids():
    arch = set()
    for r in ledger("archived"):
        (arch.discard if r.get("undo") else arch.add)(r.get("id"))
    return arch


def resolved():
    done = set()
    for r in ledger("resolved"):
        (done.discard if r.get("reopen") else done.add)(r.get("to"))
    return done


def threads(page=None):
    owner_name = wiki_config()["owner"]
    replies, done, arch = {}, resolved(), archived_ids()
    for r in ledger("replies"):
        replies.setdefault(r["to"], []).append({**r, "archived": r.get("id") in arch})
    out, mv, pgs, sh = [], moved(), pages(), shelves()
    pset = {p["path"] for p in pgs}
    slug_cache = {}
    for kind, name in (("comment", "comments"), ("suggestion", "suggestions"), ("question", "questions")):
        for c in ledger(name):
            cp = c.get("page")
            if cp and cp not in pset:
                if cp not in slug_cache:
                    slug_cache[cp] = resolve_page_slug(cp, pgs, mv, sh)
                if slug_cache[cp]:
                    c = {**c, "page": slug_cache[cp], "was": cp}
            if page is None or c.get("page") == page:
                rs = replies.get(c["id"], [])
                out.append(
                    {
                        **c,
                        "kind": c.get("kind") or kind,
                        "replies": rs,
                        "resolved": c["id"] in done,
                        "archived": c["id"] in arch,
                        "waiting": not rs or rs[-1].get("from") == owner_name,
                    }
                )
    return sorted(out, key=lambda c: c.get("at", ""))


def toks(text):
    out = []
    for t in re.findall(r"[a-z0-9]+", text.lower()):
        if len(t) < 2 or t in STOP:
            continue
        for suf in ("ing", "ed", "es", "s"):
            if len(t) > len(suf) + 3 and t.endswith(suf):
                t = t[:-len(suf)]
                break
        out.append(t)
    return out


def route_question(question):
    cfg = wiki_config()
    libs = set(cfg["librarians"])
    q = list(dict.fromkeys(toks(question)))
    docs = []
    for pg in pages():
        if pg["path"] == "index" or pg["path"].startswith("rules/") or pg.get("status") == "archived" or pg["words"] < 30 or not pg["owner"] or pg["owner"] in libs:
            continue
        _, body = read_page(os.path.join(PAGES, pg["path"] + ".md"))
        docs.append((pg, set(toks(pg["title"] + " " + pg["path"].replace("/", " "))), set(toks(pg["summary"])), collections.Counter(toks(body))))
    n = len(docs) or 1
    df = {t: sum(1 for d in docs if t in d[1] or t in d[2] or t in d[3]) for t in q}
    live = [t for t in q if df[t]]
    scored = []
    for pg, T, S, B in docs:
        s, hit = 0.0, 0
        for t in live:
            w = 4 * (t in T) + 2 * (t in S) + min(B[t], 6) * 0.5
            if w:
                s += math.log(1 + n / df[t]) * w
                hit += 1
        if s:
            scored.append((s * (0.5 + hit / len(live)), hit, pg))
    scored.sort(key=lambda x: -x[0])
    by_owner = {}
    for s, hit, pg in scored:
        e = by_owner.setdefault(pg["owner"], {"session": pg["owner"], "score": 0.0, "hit": hit, "pages": []})
        if len(e["pages"]) < 2:
            e["score"] += s
            e["pages"].append({"path": pg["path"], "title": pg["title"], "summary": pg["summary"]})
    cands = sorted(by_owner.values(), key=lambda e: -e["score"])[:3]
    top = cands[0]["score"] if cands else 0
    cands = [c for c in cands if c["score"] >= 0.5 * top]
    confident = bool(cands) and len(live) >= 1 and cands[0]["hit"] >= max(1, (len(live) + 1) // 2) and (
        len(cands) == 1 or cands[0]["score"] >= 1.25 * cands[1]["score"] or cands[0]["hit"] == len(live)
    )
    have = sorted({pg["owner"] for pg in pages() if pg["owner"] and pg["owner"] not in libs and pg.get("status") != "archived"})
    return {
        "candidates": [{"session": c["session"], "pages": c["pages"]} for c in cands],
        "confident": confident,
        "others": [{"session": o, "part": ""} for o in have],
        "librarian": cfg["primary_librarian"],
    }


def read_map():
    try:
        raw = json.load(open(os.path.join(LEDGER, "read.json"), encoding="utf-8"))
        mv = moved()
        out = {}
        for k, v in raw.items():
            dest = mv.get(k, k)
            out[dest] = max(int(out.get(dest, 0)), int(v))
        return out
    except Exception:
        return {}


def mark_read(entries):
    os.makedirs(LEDGER, exist_ok=True)
    with open(os.path.join(LEDGER, ".read.lock"), "w") as lk:
        fcntl.flock(lk, fcntl.LOCK_EX)
        m = read_map()
        for p, t in entries.items():
            m[p] = max(int(m.get(p, 0)), int(t))
        tmp = os.path.join(LEDGER, "read.json.tmp")
        json.dump(m, open(tmp, "w", encoding="utf-8"))
        os.replace(tmp, os.path.join(LEDGER, "read.json"))
    return m


def _written(p):
    return p.get("status") != "archived" and not (p["status"] == "draft" and p["words"] < 60) and p["path"] != "index" and not p["path"].startswith("rules/")


def reading_order(pgs):
    have, out = {p["path"]: p for p in pgs}, {}
    sh = shelves()
    lines = [ln for ln in sh if ln != "rules"]
    for p in pgs:
        ln = p["path"].split("/")[0]
        if "/" in p["path"] and ln != "rules" and ln not in lines:
            lines.append(ln)
    for line in lines:
        seq, mine = [], sorted((p for p in pgs if p["path"].split("/")[0] == line), key=lambda p: (p["order"], p["title"]))

        def add(x):
            if x in have and x not in seq:
                seq.append(x)

        add(line + "/index")
        for ch_obj in sh.get(line, []):
            ch = ch_obj.get("chapter") or (ch_obj.get("pages") or [""])[0]
            if ch:
                add(ch)
            for sp in ch_obj.get("subpages", []):
                add(sp)
            if ch:
                stem = re.sub(r"/index$", "", ch) + "/"
                for k in mine:
                    if k["path"].startswith(stem):
                        add(k["path"])
        for k in mine:
            add(k["path"])
        out[line] = seq
    return out


def queue(pgs, rd):
    have, per = {p["path"]: p for p in pgs}, []
    for _, seq in reading_order(pgs).items():
        un = [x for x in seq if _written(have[x]) and rd.get(x, 0) < have[x]["mtime"]]
        changed = sorted((x for x in un if rd.get(x)), key=lambda x: -have[x]["mtime"])
        per.append(changed + [x for x in un if not rd.get(x)])
    out = []
    for i in range(max([len(x) for x in per] or [0])):
        out += [x[i] for x in per if i < len(x)]
    return out


def progress(pgs=None):
    pgs = pgs or pages()
    mv = moved()
    rd, have = read_map(), {p["path"]: p for p in pgs}
    day = lambda t: time.strftime("%Y-%m-%d", time.localtime(t))
    today, per_day = day(time.time()), {}
    log = []
    for r in ledger(READLOG):
        rp = mv.get(r.get("p", ""), r.get("p", ""))
        if rp in have:
            log.append({**r, "p": rp})
    for r in log:
        per_day.setdefault(day(r.get("t", 0)), set()).add(r["p"])
    acts = {}
    for name in ("comments", "questions"):
        for c in ledger(name):
            d_k = c.get("at", "")[:10]
            acts[d_k] = acts.get(d_k, 0) + 1
    q = queue(pgs, rd)
    rnd_path = os.path.join(LEDGER, "round.json")
    try:
        rnd = json.load(open(rnd_path, encoding="utf-8"))
    except Exception:
        rnd = {}
    rnd_pages = list(dict.fromkeys(mv.get(x, x) for x in rnd.get("pages", [])))
    if rnd.get("day") != today or not [x for x in rnd_pages if x in have]:
        rnd = {"day": today, "at": int(time.time()), "pages": q[:ROUND_N]}
        rnd_pages = rnd["pages"]
        os.makedirs(LEDGER, exist_ok=True)
        tmp = rnd_path + ".tmp"
        json.dump(rnd, open(tmp, "w", encoding="utf-8"))
        os.replace(tmp, rnd_path)
    read_today = per_day.get(today, set())
    since = {r["p"] for r in log if r.get("t", 0) >= rnd.get("at", 0)}
    rpages = [{"path": x, "done": x in since or rd.get(x, 0) >= have[x]["mtime"]} for x in rnd_pages if x in have]
    days, now = [], time.time()
    for i in range(27, -1, -1):
        d = day(now - i * 86400)
        days.append({"d": d, "n": len(per_day.get(d, ())), "c": acts.get(d, 0)})
    streak = 0
    for i, x in enumerate(reversed(days)):
        active, weekend = x["n"] + x["c"] > 0, time.localtime(now - i * 86400).tm_wday >= 5
        if active:
            streak += 1
        elif i and not weekend:
            break
    return {"round": rpages, "goal": ROUND_N, "today": len(read_today), "next": q[:12], "days": days, "streak": streak}


def progress_read_map():
    try:
        return json.load(open(os.path.join(LEDGER, "progress_read.json"), encoding="utf-8"))
    except Exception:
        return {}


def set_progress_read(item_id, ts_val):
    os.makedirs(LEDGER, exist_ok=True)
    with open(os.path.join(LEDGER, ".read.lock"), "w") as lk:
        fcntl.flock(lk, fcntl.LOCK_EX)
        m = progress_read_map()
        if ts_val is None:
            m.pop(item_id, None)
        else:
            m[item_id] = int(ts_val)
        tmp = os.path.join(LEDGER, "progress_read.json.tmp")
        json.dump(m, open(tmp, "w", encoding="utf-8"))
        os.replace(tmp, os.path.join(LEDGER, "progress_read.json"))
    return m


def _parse_ts(at_str):
    try:
        return int(time.mktime(time.strptime(at_str[:16], "%Y-%m-%d %H:%M")))
    except Exception:
        return 0


def _news_score(text, ts, now_s):
    low = text.lower()
    skip_rx = r"\bstep\s+\d[\d,]*\s*/\s*\d[\d,]*\b|\b\d+\s+orphan\s+figures?\b|\bmerged\s+\S+\s+into\b"
    if re.search(skip_rx, low):
        return -1.0
    sc = 20.0
    sc += 6.0 * min(3, len(re.findall(r"(?<![a-z0-9])\d*\.\d{2,}", text)))
    if re.search(r"\b(vs\.?|against|compared with|surpass\w*|beats?|exceed\w*|clears?|outperform\w*|ties?)\b", low):
        sc += 12.0
    if re.search(r"\b(held[- ]out|unseen|validation|benchmark|auprc|auroc|latency|throughput|accuracy|mae|r2|r²)\b", low):
        sc += 10.0
    if re.search(r"\b(complete[sd]?|reduces?|cuts?|lowers?|lifts?|improves?|fixes?)\b", low):
        sc += 6.0
    age_h = max(0.0, (now_s - ts) / 3600.0) if ts else 48.0
    sc += max(0.0, 18.0 - age_h * 0.6)
    return sc


def top_progress(pgs=None, rd=None, k=5):
    pgs = pgs or pages()
    titles = {p["path"]: p for p in pgs}
    mv = moved()
    rd = rd if rd is not None else read_map()
    pread = progress_read_map()
    now_s = time.time()

    try:
        hl_data = json.load(open(os.path.join(ROOT, "highlights.json"), encoding="utf-8"))
    except Exception:
        hl_data = {}

    pool = []
    for idx, it in enumerate(hl_data.get("items", [])):
        pg = mv.get(it.get("page", ""), it.get("page", ""))
        if pg not in titles:
            continue
        ts = _parse_ts(it.get("at", "")) or titles[pg]["mtime"]
        pool.append(
            {
                "id": it["id"],
                "page": pg,
                "page_title": titles[pg]["title"],
                "line": pg.split("/")[0],
                "at": it.get("at", ""),
                "ts": ts,
                "headline": it.get("headline", ""),
                "detail": it.get("detail", ""),
                "curated": True,
                "score": 100.0 - idx * 2.0,
            }
        )

    for r in reversed(ledger("news")):
        if r.get("minor"):
            continue
        ps = [mv.get(y, y) for y in r.get("pages", [])]
        ps = [x for x in ps if x in titles and x.split("/")[0] not in ("index", "rules")]
        if not ps:
            continue
        pg = ps[0]
        ts = _parse_ts(r.get("at", ""))
        exc = _news_score(r.get("text", ""), ts, now_s)
        if exc < 0:
            continue
        pool.append(
            {
                "id": "np_" + r["id"],
                "page": pg,
                "page_title": titles[pg]["title"],
                "line": pg.split("/")[0],
                "at": r.get("at", ""),
                "ts": ts,
                "headline": r.get("text", "").strip(),
                "detail": "",
                "by": r.get("by", ""),
                "curated": False,
                "score": min(exc, 60.0),
            }
        )

    pool.sort(key=lambda x: (-x["score"], -x["ts"]))
    unread_cands, seen_pages, dismissed_list, seen_ids = [], set(), [], set()
    for it in pool:
        if it["id"] in seen_ids:
            continue
        seen_ids.add(it["id"])
        if it["id"] in pread:
            dismissed_list.append({**it, "read_at": pread[it["id"]]})
            continue
        if rd.get(it["page"], 0) >= it["ts"] and it["ts"] > 0:
            continue
        if it["page"] in seen_pages:
            continue
        seen_pages.add(it["page"])
        unread_cands.append(it)

    top, used_ids, seen_lines = [], set(), set()
    top_cut = (unread_cands[0]["score"] - 18.0) if unread_cands else 0.0
    for it in unread_cands:
        if len(top) >= k or it["score"] < top_cut:
            break
        if it["line"] not in seen_lines:
            seen_lines.add(it["line"])
            used_ids.add(it["id"])
            top.append(it)
    for it in unread_cands:
        if len(top) >= k:
            break
        if it["id"] not in used_ids:
            used_ids.add(it["id"])
            top.append(it)

    dismissed_list.sort(key=lambda x: -x["read_at"])
    return {"items": top, "remaining": max(0, len(unread_cands) - len(top)), "dismissed": dismissed_list[:8]}


def app_build():
    try:
        return str(max(int(os.path.getmtime(os.path.join(ROOT, "server", f))) for f in ("app.js", "app.html")))
    except OSError:
        return ""


def version():
    v = 0
    for base in (PAGES, LEDGER):
        if not os.path.isdir(base):
            continue
        for d, _, fs in os.walk(base):
            for f in fs:
                if f.startswith(("read.json", ".read.lock", "readlog.jsonl", "round.json", "progress_read.json")):
                    continue
                try:
                    v = max(v, os.stat(os.path.join(d, f)).st_mtime_ns)
                except OSError:
                    pass
    for cfg_f in ("wiki.json", "shelves.json", "highlights.json", "glossary.json"):
        try:
            v = max(v, os.stat(os.path.join(ROOT, cfg_f)).st_mtime_ns)
        except OSError:
            pass
    return str(v)


def history(path):
    try:
        r = subprocess.run(
            ["git", "-C", ROOT, "log", "-8", "--format=%ad|%an|%s", "--date=format:%b %d %H:%M", "--", os.path.join("pages", path + ".md")],
            capture_output=True,
            text=True,
            timeout=5,
        )
        return [dict(zip(("at", "by", "what"), l.split("|", 2))) for l in r.stdout.splitlines() if l.count("|") >= 2]
    except Exception:
        return []


class WikiHandler(BaseHTTPRequestHandler):
    server_version = "hopwiki"

    def log_message(self, *a):
        pass

    def send_json(self, code, body, ctype="application/json", extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False)
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype + ("; charset=utf-8" if ctype.startswith("text/") or ctype == "application/json" else ""))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def parse_route(self):
        u = urllib.parse.urlparse(self.path)
        path = re.sub(r"^/s/[^/]+", "", u.path) or "/"
        return path, urllib.parse.parse_qs(u.query)

    def do_GET(self):
        path, q = self.parse_route()
        if path in ("/", "/index.html"):
            return self.send_json(200, open(os.path.join(ROOT, "server", "app.html"), encoding="utf-8").read(), "text/html", {"Content-Security-Policy": CSP_APP})
        if path == "/app.js":
            return self.send_json(200, open(os.path.join(ROOT, "server", "app.js"), encoding="utf-8").read(), "text/javascript")
        if path == "/api/config":
            return self.send_json(200, wiki_config())
        if path == "/api/version":
            return self.send_json(200, {"v": version(), "app": app_build()})
        if path == "/api/tree":
            open_n = {}
            qs, cm = {"open": 0, "answered": 0}, {"open": 0, "answered": 0}
            for t in threads():
                if t["resolved"] or t.get("archived"):
                    continue
                if t["kind"] == "question":
                    qs["open" if t["waiting"] else "answered"] += 1
                    continue
                if t["kind"] == "comment":
                    cm["open" if t["waiting"] else "answered"] += 1
                if t["waiting"]:
                    open_n[t["page"]] = open_n.get(t["page"], 0) + 1
            pgs = pages()
            return self.send_json(
                200,
                {
                    "v": version(),
                    "config": wiki_config(),
                    "pages": pgs,
                    "shelves": shelves(),
                    "hierarchy": hierarchy_meta(),
                    "glossary": glossary_items(),
                    "open": open_n,
                    "questions": qs,
                    "comments": cm,
                    "prog": progress(pgs),
                    "read": read_map(),
                },
            )
        if path == "/api/route":
            return self.send_json(200, route_question((q.get("q") or [""])[0][:2000]))
        if path == "/api/page":
            rel_slug = (q.get("path") or [""])[0].strip("/")
            p = safe(PAGES, rel_slug + ".md")
            if not p or not os.path.isfile(p):
                to = resolve_page_slug(rel_slug)
                if to and to != rel_slug:
                    return self.send_json(200, {"redirect": to})
                return self.send_json(404, {"error": "no such page"})
            meta, body = read_page(p)
            return self.send_json(
                200,
                {
                    "path": rel_slug,
                    "meta": meta,
                    "md": body,
                    "mtime": int(os.path.getmtime(p)),
                    "threads": threads(rel_slug),
                    "history": history(rel_slug),
                },
            )
        if path == "/api/news":
            titles = {pg["path"]: pg for pg in pages()}
            mv = moved()
            sh = shelves()
            hm = hierarchy_meta()
            noise_rx = re.compile(r"(\bstep\s+\d[\d,]*\s*/\s*\d[\d,]*\b|\b\d+\s+orphan\s+figures?\b)", re.I)
            items = []
            for r in ledger("news"):
                if r.get("minor") or noise_rx.search(r.get("text", "")):
                    continue
                ps = list(dict.fromkeys(x for x in (mv.get(y, y) for y in r.get("pages", [])) if x in titles))
                if not ps:
                    continue
                ln0 = ps[0].split("/")[0]
                if ln0 in ("index", "rules"):
                    continue
                ts = _parse_ts(r.get("at", ""))
                new_mapped = {mv.get(y, y) for y in r.get("new", [])}
                items.append(
                    {
                        "id": r["id"],
                        "at": r["at"],
                        "ts": ts,
                        "by": r["by"],
                        "text": r["text"],
                        "line": ln0,
                        "pages": [{"path": x, "title": titles[x]["title"], "summary": titles[x]["summary"], "new": x in new_mapped} for x in ps],
                    }
                )
            leads = []
            ordered_lines = hm.get("lines") or list(sh.keys())
            for li, ln in enumerate(ordered_lines, 1):
                ov_path = f"{ln}/index"
                pg = titles.get(ov_path)
                if pg and pg["status"] != "draft":
                    _, body = read_page(os.path.join(PAGES, ov_path + ".md"))
                    lead = next((x.strip() for x in re.split(r"\n\s*\n", body) if x.strip() and not x.strip().startswith(("#", "!", "<", "|"))), "")
                    leads.append(
                        {
                            "line": ln,
                            "num": str(li),
                            "line_title": hm["line_titles"].get(ln, ln),
                            "chapters": len(sh.get(ln, [])),
                            "max_chapters": hm["budget"].get("max_chapters_per_line", 5),
                            "path": pg["path"],
                            "title": pg["title"],
                            "lead": lead,
                            "mtime": pg["mtime"],
                        }
                    )
            return self.send_json(200, {"items": items[::-1][:160], "leads": leads, "top5": top_progress(list(titles.values()))})
        if path == "/api/threads":
            return self.send_json(200, {"threads": threads()})
        if path == "/api/search":
            needle = (q.get("q") or [""])[0].lower().strip()
            hits, ghits = [], []
            if len(needle) >= 2:
                for gi in glossary_items():
                    hay = " ".join([gi.get("term", ""), gi.get("plain", "")] + gi.get("match", [])).lower()
                    if needle in hay:
                        ghits.append(gi)
                for pg in pages():
                    _, body = read_page(os.path.join(PAGES, pg["path"] + ".md"))
                    for l in (pg["title"] + "\n" + pg["summary"] + "\n" + body).splitlines():
                        if needle in l.lower():
                            hits.append({"path": pg["path"], "title": pg["title"], "status": pg.get("status", ""), "line": l.strip()[:200]})
                            break
            return self.send_json(200, {"hits": hits[:40], "glossary": ghits[:8]})
        if path == "/api/comment-get":
            try:
                d = json.loads(base64.urlsafe_b64decode((q.get("d") or [""])[0] + "=="))
            except Exception:
                return self.send_json(400, {"error": "bad request"})
            return self.handle_comment(d)
        if path.startswith("/files/"):
            rel_f = urllib.parse.unquote(path[len("/files/"):]).strip("/")
            p = safe(PAGES, rel_f)
            if (not p or not os.path.isfile(p)) and "/" in rel_f:
                ln0 = rel_f.split("/")[0]
                p = safe(PAGES, os.path.join(ln0, "figs", os.path.basename(rel_f)))
            allowed_ext = IMG | {".csv", ".tsv", ".json", ".txt", ".md"}
            if p and os.path.isfile(p) and os.path.splitext(p)[1].lower() in (".html", ".htm") \
                    and os.path.basename(os.path.dirname(p)) == "figs" and os.path.getsize(p) <= FIG_HTML_MAX:
                return self.send_json(200, open(p, "rb").read(), "text/html", {"Content-Security-Policy": CSP_FIG})
            if not p or not os.path.isfile(p) or os.path.splitext(p)[1].lower() not in allowed_ext:
                return self.send_json(404, "not found", "text/plain")
            return self.send_json(
                200,
                open(p, "rb").read(),
                mimetypes.guess_type(p)[0] or "application/octet-stream",
                {"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox", "Cache-Control": "max-age=30"},
            )
        self.send_json(404, "not found", "text/plain")

    def do_POST(self):
        path, _ = self.parse_route()
        try:
            n = int(self.headers.get("Content-Length") or 0)
            if n > 20000:
                return self.send_json(413, {"error": "too long"})
            d = json.loads(self.rfile.read(n) or b"{}")
        except Exception:
            return self.send_json(400, {"error": "bad request"})
        if self.headers.get("Sec-Fetch-Site") not in ("same-origin",) or self.headers.get("X-Wiki") != "1":
            return self.send_json(403, {"error": "comments must be submitted from the wiki page"})
        if path == "/api/comment":
            return self.handle_comment(d)
        self.send_json(404, {"error": "not found"})

    def handle_comment(self, d):
        if self.headers.get("Sec-Fetch-Site") != "same-origin" or self.headers.get("X-Wiki") != "1":
            return self.send_json(403, {"error": "comments must be submitted from the wiki page"})
        now = time.strftime("%Y-%m-%d %H:%M")
        owner_name = wiki_config()["owner"]
        if d.get("resolve"):
            append("resolved", {"to": str(d.get("resolve"))[:24], "at": now})
            return self.send_json(200, {"ok": True})
        if d.get("archive"):
            append("archived", {"id": str(d.get("archive"))[:24], "undo": bool(d.get("undo")), "at": now})
            return self.send_json(200, {"ok": True})
        if d.get("progress_read"):
            set_progress_read(str(d.get("progress_read"))[:40], int(time.time()))
            return self.send_json(200, {"ok": True, "top5": top_progress()})
        if d.get("progress_unread"):
            set_progress_read(str(d.get("progress_unread"))[:40], None)
            return self.send_json(200, {"ok": True, "top5": top_progress()})
        if d.get("read") is not None:
            pgs_list = pages()
            now_s, valid, src = int(time.time()), {pg["path"] for pg in pgs_list}, d["read"]
            mv, sh = moved(), shelves()

            def norm_read(x):
                s = str(x).strip("/")
                return s if s in valid else resolve_page_slug(s, pgs_list, mv, sh)

            if src == "all":
                ent = {p: now_s for p in valid}
            elif isinstance(src, dict):
                ent = {}
                for p, t in src.items():
                    if isinstance(t, (int, float)):
                        rp = norm_read(p)
                        if rp:
                            ent[rp] = max(ent.get(rp, 0), min(int(t), now_s))
            else:
                ent = {}
                for p in (src if isinstance(src, list) else [src]):
                    rp = norm_read(p)
                    if rp:
                        ent[rp] = now_s
                for p in ent:
                    append(READLOG, {"t": now_s, "p": p})
            rd = mark_read(ent)
            return self.send_json(200, {"ok": True, "read": rd, "prog": progress(pgs_list), "top5": top_progress(pgs_list, rd=rd)})
        if d.get("followup"):
            fid, root, text = str(d.get("id", "")), str(d.get("to", "")), str(d.get("text", "")).strip()
            if any(r.get("id") == fid for r in ledger("replies")):
                return self.send_json(200, {"ok": True})
            known = any(c["id"] == root for name in ("comments", "suggestions", "questions") for c in ledger(name))
            if not re.fullmatch(r"f_[0-9a-f]{8}", fid) or not text or not known:
                return self.send_json(400, {"error": "bad reply"})
            append(
                "replies",
                {
                    "id": fid,
                    "to": root,
                    "re": str(d.get("re", ""))[:20],
                    "from": owner_name,
                    "at": now,
                    "text": text[:6000],
                    "sent_to": str(d.get("session", ""))[:200],
                    "delivery": str(d.get("delivery", ""))[:200],
                },
            )
            if root in resolved():
                append("resolved", {"to": root, "at": now, "reopen": True})
            return self.send_json(200, {"ok": True})
        if d.get("question"):
            qid, text = str(d.get("id", "")), str(d.get("text", "")).strip()
            if any(c["id"] == qid for c in ledger("questions")):
                return self.send_json(200, {"ok": True})
            if not re.fullmatch(r"q_[0-9a-f]{8}", qid) or not text:
                return self.send_json(400, {"error": "bad question"})
            dl = d.get("delivery") if isinstance(d.get("delivery"), dict) else {}
            pgs_list, mv, sh = pages(), moved(), shelves()
            q_pages = [resolve_page_slug(x, pgs_list, mv, sh) or str(x)[:200] for x in (d.get("pages") or [])][:8]
            append(
                "questions",
                {
                    "id": qid,
                    "page": "",
                    "text": text[:6000],
                    "at": now,
                    "kind": "question",
                    "to": [str(x)[:200] for x in (d.get("to") or [])][:8],
                    "delivery": {str(k)[:200]: str(v)[:200] for k, v in dl.items()},
                    "pages": q_pages,
                },
            )
            return self.send_json(200, {"ok": True})
        cid, raw_page, text = str(d.get("id", "")), str(d.get("page", "")).strip("/"), str(d.get("text", "")).strip()
        if any(c["id"] == cid for c in ledger("comments")):
            return self.send_json(200, {"ok": True})
        real_page = resolve_page_slug(raw_page)
        if not re.fullmatch(r"c_[0-9a-f]{8}", cid) or not text or not real_page:
            return self.send_json(400, {"error": "bad comment"})
        rec = {
            "id": cid,
            "page": real_page,
            "heading": str(d.get("heading", ""))[:200],
            "quote": str(d.get("quote", ""))[:400],
            "text": text[:6000],
            "at": now,
            "kind": "rule" if d.get("rule") else "comment",
            "to": str(d.get("to", ""))[:200],
            "delivery": str(d.get("delivery", ""))[:200],
        }
        if d.get("rule"):
            rec["cc"], rec["cc_delivery"] = str(d.get("cc", ""))[:200], str(d.get("cc_delivery", ""))[:200]
        if raw_page and raw_page != real_page:
            rec["was"] = raw_page[:200]
        append("comments", rec)
        return self.send_json(200, {"ok": True, "page": real_page})


def main():
    global ROOT, PAGES, LEDGER
    ap = argparse.ArgumentParser(description="Hop wiki HTTP server")
    ap.add_argument("--root", default=ROOT, help="wiki root directory")
    ap.add_argument("--host", default="127.0.0.1", help="bind host (default: 127.0.0.1)")
    ap.add_argument("--port", type=int, default=0, help="HTTP port (default: wiki.json port or 8377)")
    args = ap.parse_args()
    ROOT = os.path.abspath(args.root)
    PAGES = os.path.join(ROOT, "pages")
    LEDGER = os.environ.get("WIKI_LEDGER") or os.path.join(ROOT, "ledger")
    port = args.port or int(os.environ.get("WIKI_PORT") or wiki_config()["port"])
    srv = ThreadingHTTPServer((args.host, port), WikiHandler)
    srv.serve_forever()


if __name__ == "__main__":
    main()
