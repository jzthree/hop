import { useCallback, useEffect, useState } from "react";
import { addOwnHosts, installViewLinkClicks } from "../utils/viewLinks";
import { ViewsPanel } from "./ViewsPanel";

// `?views=only`: every session's Views and nothing else — the iOS app's
// Views page, opened in a web view like `?chat=` and `?desktop=only`, so the
// phone has the same command center as the Mac (unread, replies under a
// view, buttons that message a session) with no phone build per change.
// "Open session" posts `open:<session>` to the app's `hop` handler and
// Close posts "close"; in a plain browser they go to hop's own pages.

type Info = { name: string; displayName?: string; internalName?: string };

const tellApp = (message: string) => {
  const hop = (window as unknown as { webkit?: { messageHandlers?: { hop?: { postMessage: (m: string) => void } } } }).webkit?.messageHandlers?.hop;
  if (hop) { hop.postMessage(message); return true; }
  return false;
};

export const ViewsOnly = () => {
  const [sessions, setSessions] = useState<Info[]>([]);
  const [opened, setOpened] = useState<{ session?: string; item?: string }>(() => {
    const p = new URLSearchParams(window.location.search);
    return { session: p.get("session") || undefined, item: p.get("item") || undefined };
  });
  const openView = useCallback((session: string, item: string) => setOpened({ session, item }), []);
  useEffect(() => {
    document.documentElement.classList.add("views-only");
    fetch("/api/sessions", { cache: "no-store" }).then((r) => r.json())
      .then((d: { sessions?: Info[] }) => setSessions(d.sessions ?? [])).catch(() => {});
    fetch("/api/instance", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null))
      .then((d) => addOwnHosts(d?.viewHosts)).catch(() => {});
    return installViewLinkClicks(document, openView);
  }, [openView]);
  const close = () => { if (!tellApp("close")) window.location.href = "/"; };
  return (
    <ViewsPanel key={opened.item ? `${opened.session}/${opened.item}` : "views"}
                session={opened.session} item={opened.item} sessions={sessions} placement="modal"
                onOpenView={openView}
                onOpenSession={(key) => { if (!tellApp("open:" + key)) window.location.href = "/?name=" + encodeURIComponent(key); }}
                onClearSession={opened.session ? () => setOpened({}) : undefined}
                onClose={() => (opened.item || opened.session ? setOpened({}) : close())} />
  );
};
