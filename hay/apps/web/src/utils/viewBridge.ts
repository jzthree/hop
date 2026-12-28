import { useEffect, useRef, type RefObject } from "react";
import { parseViewLink } from "./viewLinks";

// What a published page inside the reader may ask of hop. A page with code of
// its own runs walled off, in an origin of its own (lib/view-page.js), and
// asks by message (lib/view-page.client.js): its own controls, another view,
// and a message to its session, which its person confirms first. Always about
// the view on show, whatever the message says; only from its own frame.

export type OpenView = (session: string, name: string) => void;
type Shown = { session: string; name: string };
type Ask = { hopView?: number; id?: number; op?: string; values?: unknown; text?: unknown; href?: unknown; pct?: unknown };
export type Proposal = { text: string; answer: (sent: Promise<unknown> | null) => void };

const send = async (path: string, init?: RequestInit) => {
  const r = await fetch(path, { credentials: "same-origin", cache: "no-store", ...init });
  const d = await r.json().catch(() => null) as { error?: string } | null;
  if (!r.ok || !d) throw new Error(d?.error || (r.ok ? "sign in to hop again" : "hop said no"));
  return d;
};

export const useViewBridge = (view: Shown | null, box: RefObject<HTMLElement | null>, on: {
  open?: OpenView;
  /** The page wants these words sent; null: none (another view). */
  propose: (p: Proposal | null) => void;
  /** A page without code of its own sent its person's reply itself. */
  sent: () => void;
}) => {
  const now = useRef(on);
  now.current = on;
  const key = view ? `${view.session}/${view.name}` : null;
  useEffect(() => {
    if (!view) return;
    let pending = false;
    const onMessage = (e: MessageEvent) => {
      const m = e.data as Ask | null;
      if (!m || typeof m !== "object" || m.hopView !== 1) return;
      const frame = [...(box.current?.querySelectorAll("iframe") || [])].find((f) => f.contentWindow === e.source);
      if (!frame) return;
      const reply = (p: Promise<unknown>) => p.then(
        (result) => ({ result }), (x: Error) => ({ error: x.message, offline: x instanceof TypeError })
      ).then((r) => frame.contentWindow?.postMessage({ hopView: 1, id: m.id, ...r }, "*"));
      if (m.op === "load") void reply(send(`/api/views/saved?${new URLSearchParams({ session: view.session, name: view.name })}`));
      else if (m.op === "save") {
        void reply(send("/api/views/saved", {
          method: "POST", keepalive: true, headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ session: view.session, name: view.name, values: m.values })
        }));
      } else if (m.op === "open") {
        const link = parseViewLink(String(m.href || ""));
        if (link) now.current.open?.(link.session, link.name);
      } else if (m.op === "seen") frame.dataset.shownPct = String(Math.max(0, Math.min(100, Number(m.pct) || 0)));
      else if (m.op === "sent" && e.origin === window.location.origin) now.current.sent();
      else if (m.op === "send") {
        const text = String(m.text || "").trim().slice(0, 8000);
        void reply(new Promise((yes, no) => {
          if (!text || pending) { no(new Error(text ? "answer the one before first" : "nothing to send")); return; }
          pending = true;
          now.current.propose({ text, answer: (sent) => {
            pending = false;
            now.current.propose(null);
            if (sent) sent.then(() => yes({ ok: true }), no); else no(new Error("cancelled"));
          } });
        }));
      }
    };
    window.addEventListener("message", onMessage);
    return () => { window.removeEventListener("message", onMessage); now.current.propose(null); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
};
