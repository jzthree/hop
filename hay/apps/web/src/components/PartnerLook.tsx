import { useEffect, useRef, useState } from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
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
const FONT = 13, MIN_FONT = 5;

export const PartnerScreen = ({ id, theme }: { id: string; theme?: ITheme }) => {
  const box = useRef<HTMLDivElement | null>(null);
  const host = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const [note, setNote] = useState<string | null>("Loading its terminal…");

  useEffect(() => {
    if (!host.current || !box.current) return;
    const term = new Terminal({
      cols: 80, rows: 24, scrollback: 10_000, disableStdin: true, cursorBlink: false, allowProposedApi: true,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-terminal").trim() || "Menlo, Monaco, 'Courier New', monospace",
      fontSize: FONT, lineHeight: 1.3, scrollSensitivity: 4, fastScrollSensitivity: 12, macOptionClickForcesSelection: true, theme,
      linkHandler: { activate: (_e, uri) => { if (/^https?:\/\//.test(uri)) window.open(uri, "_blank", "noopener"); } }
    });
    // The program there may ask for the mouse; here the wheel only scrolls.
    term.parser.registerCsiHandler({ prefix: "?", final: "h" }, (p) => p.length === 1 && [9, 1000, 1002, 1003, 1005, 1006, 1007, 1015].includes(Number(p[0])));
    term.open(host.current);
    termRef.current = term;
    // Their size, whole: the letters shrink to fit this window.
    const fit = () => {
      const b = box.current, el = host.current?.querySelector<HTMLElement>(".xterm-screen");
      if (!b || !el || !el.offsetWidth || !b.clientWidth) return;
      const now = term.options.fontSize || FONT;
      const scale = Math.min((b.clientWidth - 24) / el.offsetWidth, (b.clientHeight - 12) / el.offsetHeight);
      const next = Math.max(MIN_FONT, Math.min(FONT, Math.floor(now * scale * 2) / 2));
      if (next !== now) term.options.fontSize = next;
    };
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    ro?.observe(box.current);

    const stop = new AbortController();
    let since: number | null = null;
    const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));
    void (async () => {
      while (!stop.signal.aborted) {
        if (document.hidden) { await sleep(1000); continue; }
        try {
          const at = since === null ? "" : `&since=${since}&cols=${term.cols}&rows=${term.rows}`;
          const d = await get(lookUrl(id, "screen") + at, stop.signal) as Screen;
          if (stop.signal.aborted) return;
          if (d.off) { setNote("It is not running now"); since = null; await sleep(2000); continue; }
          setNote(null);
          if (d.reset) { term.resize(d.cols!, d.rows!); term.write("\x1bc"); }
          if (d.data) term.write(d.data, d.reset ? fit : undefined);
          since = d.offset ?? null;
          await sleep(250);
        } catch (e) {
          if (stop.signal.aborted) return;
          setNote((e as Error).message || "Their hop did not answer"); since = null;
          await sleep(5000);
        }
      }
    })();
    return () => { stop.abort(); ro?.disconnect(); term.dispose(); termRef.current = null; };
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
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
