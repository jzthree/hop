import { useEffect, useRef, useState } from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { attachScrollFlywheel } from "../utils/scrollFlywheel";
import { attachTouchScroll } from "../utils/touchScroll";
import { installTerminalCopy } from "../utils/terminalCopy";
import { darkTerminalTheme, lightTerminalTheme, madeFor } from "../utils/terminalThemes";
import { Prose } from "../utils/prose";
import { readPartnerKey } from "../utils/partnerRoster";
import { relativeTime } from "../utils/switcherModel";

// What a partner's session looks like to its person, where they let you see
// it: its terminal as it moves (scrollable, never typed into), its pages,
// calendar and pulse stories. The conversation is ChatView, read-only.

export const lookUrl = (id: string, what: string) => {
  const k = readPartnerKey(id);
  return `/api/partners/look?${new URLSearchParams({ partner: k?.partner || "", session: k?.session || "", what })}`;
};
const pageUrl = (id: string, name: string, theme: string) => {
  const k = readPartnerKey(id);
  return `/api/partners/page?${new URLSearchParams({ partner: k?.partner || "", session: k?.session || "", name, theme })}`;
};
const get = async (url: string, signal?: AbortSignal) => {
  const r = await fetch(url, { cache: "no-store", signal });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || "Their hop did not answer");
  return d;
};

type Screen = { off?: boolean; reset?: boolean; data?: string; offset?: number; cols?: number; rows?: number };
const FONT = 13;
// The history their hop is asked for with the whole terminal: what it keeps.
const HISTORY = 1000;

// A tile can look at the same read-only screen as the full page. Keep it
// off the local terminal sockets and stop polling when it leaves the wall.
export const PartnerPreview = ({ id, active, canView, covered, theme }: {
  id: string; active: boolean; canView: boolean; covered: boolean; theme?: ITheme;
}) => {
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const enabled = active && canView && !covered;
  useEffect(() => {
    if (!enabled || !box.current) return;
    if (typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [enabled]);
  return (
    <div className="switcher-preview partner-preview" ref={box}>
      {enabled && visible ? <PartnerScreen id={id} theme={theme} preview /> : (
        <span>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
            <path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-6 4v-4a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2Z" />
            <path d="M7 9h10M7 13h6" />
          </svg>
          {!active ? "Offline" : canView ? "View and message" : "Messages only"}
        </span>
      )}
    </div>
  );
};

export const PartnerScreen = ({ id, theme: mine, preview = false, fontSize = FONT }: { id: string; theme?: ITheme; preview?: boolean; fontSize?: number }) => {
  const box = useRef<HTMLDivElement | null>(null);
  const host = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const [note, setNote] = useState<string | null>("Loading its terminal…");
  // Its colours were chosen for its owner's background. This terminal takes
  // that one, whatever the theme around it.
  const [made, setMade] = useState<"dark" | "light" | null>(null);
  const theme: ITheme | undefined = made === "dark" ? darkTerminalTheme : made === "light" ? lightTerminalTheme : mine;

  useEffect(() => {
    if (!host.current || !box.current) return;
    const term = new Terminal({
      cols: 80, rows: 24, scrollback: preview ? 0 : 10_000, disableStdin: true, cursorBlink: false, allowProposedApi: true,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-terminal").trim() || "Menlo, Monaco, 'Courier New', monospace",
      fontSize, lineHeight: 1.3, scrollSensitivity: 4, fastScrollSensitivity: 12, macOptionClickForcesSelection: true, theme,
      linkHandler: { activate: (_e, uri) => { if (/^https?:\/\//.test(uri)) window.open(uri, "_blank", "noopener"); } }
    });
    // The program there may ask for the mouse; here the wheel only scrolls.
    term.parser.registerCsiHandler({ prefix: "?", final: "h" }, (p) => p.length === 1 && [9, 1000, 1002, 1003, 1005, 1006, 1007, 1015].includes(Number(p[0])));
    term.open(host.current);
    if (preview) host.current.inert = true;
    termRef.current = term;
    const removeCopy = !preview && installTerminalCopy(term);
    const removeScroll = !preview && attachScrollFlywheel(host.current, () => termRef.current, {
      linesPerNotch: 4, lineHeightPx: () => (term.options.fontSize || fontSize) * 1.3
    });
    // And by a finger, which xterm leaves to its host.
    const removeTouch = !preview && attachTouchScroll(box.current, () => termRef.current, () => (term.options.fontSize || fontSize) * 1.3);
    // The session's size follows this window as it does for a session of
    // one's own: what fits here is told to their hop, which decides (whoever
    // types there has the size). Opening it and clicking in it ask for it.
    const room = { cols: 0, rows: 0 };
    let asks = true;
    const measure = () => {
      const b = box.current, el = host.current?.querySelector<HTMLElement>(".xterm-screen");
      if (preview || !b || !el || !el.offsetWidth || !b.clientWidth) return false;
      const grown = fontSize / (term.options.fontSize || fontSize);
      const cols = Math.min(500, Math.floor((b.clientWidth - 24) / (el.offsetWidth / term.cols * grown)));
      const rows = Math.min(200, Math.floor((b.clientHeight - 12) / (el.offsetHeight / term.rows * grown)));
      if (cols < 20 || rows < 5 || (room.cols === cols && room.rows === rows)) return false;
      Object.assign(room, { cols, rows });
      return true;
    };
    // While theirs is another size, the text shrinks to show it whole. At
    // phone widths allow panning instead of a few pixels a letter.
    const fit = () => {
      const b = box.current, el = host.current?.querySelector<HTMLElement>(".xterm-screen");
      if (!b || !el || !el.offsetWidth || !b.clientWidth) return;
      if (preview) {
        const scale = Math.min(b.clientWidth / el.offsetWidth, b.clientHeight / el.offsetHeight, 1);
        el.style.transform = `scale(${scale})`;
        el.style.transformOrigin = "top left";
        return;
      }
      const now = term.options.fontSize || fontSize;
      const scale = Math.min((b.clientWidth - 24) / el.offsetWidth, (b.clientHeight - 12) / el.offsetHeight);
      const next = Math.min(fontSize, Math.max(11, Math.floor(now * scale * 2) / 2));
      if (next !== now) term.options.fontSize = next;
    };
    let asking: AbortController | null = null;
    let settled = 0;
    const askAgain = (clicked = false) => {
      window.clearTimeout(settled);
      settled = window.setTimeout(() => { if (measure() || clicked) asking?.abort(); }, 150);
    };
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => { fit(); if (!preview) askAgain(); });
    ro?.observe(box.current);
    const click = () => {
      if (!room.cols || (room.cols === term.cols && room.rows === term.rows)) return;
      asks = true; askAgain(true);
    };
    const shown = box.current;
    if (!preview) shown.addEventListener("pointerup", click);

    const stop = new AbortController();
    let looked = 0;
    const look = () => {
      if (stop.signal.aborted || looked) return;
      looked = window.setTimeout(() => {
        looked = 0;
        const now = madeFor(term.buffer.active, term.rows);
        if (now) setMade(now);
      }, 300);
    };
    let since: number | null = null;
    const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));
    void (async () => {
      while (!stop.signal.aborted) {
        if (document.hidden) { await sleep(1000); continue; }
        try {
          const at = since === null ? "" : `&since=${since}&cols=${term.cols}&rows=${term.rows}`;
          measure();
          const taking = asks && document.hasFocus();
          const mine = room.cols ? `&fitCols=${room.cols}&fitRows=${room.rows}${taking ? "&open=1" : ""}${document.hasFocus() ? "" : "&passive=1"}` : "";
          const one = asking = new AbortController();
          const d = await get(lookUrl(id, "screen") + (preview ? "" : `&lines=${HISTORY}`) + at + mine, one.signal) as Screen;
          if (stop.signal.aborted) return;
          if (mine && taking) asks = false;
          if (d.off) { setNote("It is not running now"); since = null; await sleep(2000); continue; }
          setNote(null);
          if (d.reset) { term.resize(d.cols!, d.rows!); term.write("\x1bc"); }
          if (d.data) term.write(d.data, () => { if (d.reset) fit(); look(); });
          since = d.offset ?? null;
          await sleep(preview ? 5000 : 250);
        } catch (e) {
          if (stop.signal.aborted) return;
          if (asking?.signal.aborted) continue; // to say what fits now
          setNote((e as Error).message || "Their hop did not answer"); since = null;
          await sleep(5000);
        }
      }
    })();
    return () => {
      stop.abort(); asking?.abort(); window.clearTimeout(settled); shown.removeEventListener("pointerup", click); ro?.disconnect(); window.clearTimeout(looked);
      if (removeScroll) removeScroll();
      if (removeTouch) removeTouch();
      if (removeCopy) removeCopy();
      term.dispose(); termRef.current = null;
    };
  }, [id, preview, fontSize]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (termRef.current && theme) termRef.current.options.theme = theme; }, [theme]);

  return (
    <div className="partner-screen" ref={box} style={{ background: theme?.background }}>
      {note && <p className="partner-screen-note" role="status">{note}</p>}
      <div ref={host} aria-label="Its terminal, view only" />
    </div>
  );
};

type Item = { id?: string; name?: string; title?: string; mtime?: number; when?: string; at?: number | null; message?: string; date?: string; body?: string };
const useItems = (id: string, what: string) => {
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const stop = new AbortController();
    const load = () => get(lookUrl(id, what), stop.signal)
      .then((d) => { setItems(d.items || []); setError(null); })
      .catch((e) => { if (!stop.signal.aborted) setError(e.message); });
    void load();
    const t = window.setInterval(() => { if (!document.hidden) void load(); }, 30_000);
    return () => { stop.abort(); window.clearInterval(t); };
  }, [id, what]);
  return { items, state: error && !items ? error : !items ? "Loading…" : null };
};

export const PartnerViews = ({ id, dark, open, onOpen }: { id: string; dark: boolean; open: string | null; onOpen: (name: string | null) => void }) => {
  const { items, state } = useItems(id, "views");
  if (open) {
    const src = pageUrl(id, open, dark ? "dark" : "light");
    return (
      <div className="partner-page">
        <div className="partner-page-bar">
          <button type="button" className="set-btn quiet" onClick={() => onOpen(null)}>‹ All views</button>
          <span title={open}>{items?.find((x) => x.name === open)?.title || open}</span>
          <a className="set-btn quiet" href={`${src}&download=1`}>Download</a>
        </div>
        {/\.(png|jpe?g|gif|webp)$/i.test(open)
          ? <div className="partner-page-image"><img src={src} alt={open} /></div>
          // Another person's page. (No sandbox on a PDF: Chrome then draws nothing; hop's header still walls off the rest.)
          : <iframe src={src} title={open} {...(/\.pdf$/i.test(open) ? {} : { sandbox: "allow-scripts allow-popups allow-popups-to-escape-sandbox" })} />}
      </div>
    );
  }
  if (state) return <p className="msg-empty">{state}</p>;
  if (!items!.length) return <p className="msg-empty">It has published no views.</p>;
  return (
    <ul className="partner-look-list">
      {items!.map((v) => <li key={v.name}><button type="button" onClick={() => onOpen(v.name!)}><b>{v.title}</b><span>{relativeTime(v.mtime || 0, Date.now())}</span></button></li>)}
    </ul>
  );
};

export const PartnerCalendar = ({ id }: { id: string }) => {
  const { items, state } = useItems(id, "calendar");
  if (state) return <p className="msg-empty">{state}</p>;
  if (!items!.length) return <p className="msg-empty">Nothing is scheduled.</p>;
  return (
    <ul className="partner-look-list">
      {items!.map((c, i) => (
        <li key={c.id || i} className="words">
          <b>{[c.at ? new Date(c.at).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : null, c.when].filter(Boolean).join(" · ")}</b>
          <p>{c.message}</p>
        </li>
      ))}
    </ul>
  );
};

export const PartnerPulse = ({ id }: { id: string }) => {
  const { items, state } = useItems(id, "pulse");
  if (state) return <p className="msg-empty">{state}</p>;
  if (!items!.length) return <p className="msg-empty">No pulse stories about it.</p>;
  return (
    <ul className="partner-look-list">
      {items!.map((c, i) => <li key={i} className="words"><b>{c.title}</b><span>{c.date}</span><Prose text={c.body || ""} /></li>)}
    </ul>
  );
};
