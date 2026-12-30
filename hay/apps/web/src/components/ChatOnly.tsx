import { useCallback, useEffect, useState } from "react";
import { ChatView } from "./ChatView";

// `?chat=<session>`: one session's Chat and nothing else — what the iOS app
// opens in a web view, the same way it opens `?desktop=only`. No terminal
// sockets, no wall. The app hears "terminal" (switch back to the terminal)
// through its `hop` message handler; a view chip's window.open is caught by
// the app too. In a plain browser, Terminal goes to the session's page.

type Info = { name?: string; displayName?: string; internalName?: string; answersUnread?: boolean;
  queued?: Parameters<typeof ChatView>[0]["queued"]; queuedCount?: number };

const tellApp = (message: string) => {
  const hop = (window as unknown as { webkit?: { messageHandlers?: { hop?: { postMessage: (m: string) => void } } } }).webkit?.messageHandlers?.hop;
  if (hop) { hop.postMessage(message); return true; }
  return false;
};

export const ChatOnly = ({ session }: { session: string }) => {
  const params = new URLSearchParams(window.location.search);
  const size = Number(params.get("size")) || 14;
  const [info, setInfo] = useState<Info | null>(null);
  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/sessions", { cache: "no-store" });
      const data = await res.json() as { sessions?: Info[] };
      setInfo(data.sessions?.find((s) => (s.internalName || s.name) === session) ?? null);
    } catch { /* the chat itself says when hop is away */ }
  }, [session]);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(timer);
  }, [refresh]);
  const toTerminal = () => {
    if (!tellApp("terminal")) window.location.href = "/?name=" + encodeURIComponent(session);
  };
  const queueOp = async (op: "now" | "edit" | "retry" | "cancel", id: string, text?: string) => {
    const url = op === "cancel" ? "/api/checkbacks/cancel" : `/api/queue/${op}`;
    await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, text }) }).catch(() => {});
    void refresh();
  };
  return (
    <ChatView session={session} sessionLabel={params.get("label") || info?.displayName || info?.name || session}
              fontSize={size} placement="sheet"
              queued={info?.queued} queuedCount={info?.queuedCount} onQueueOp={queueOp}
              onOpenTerminal={toTerminal} onClose={toTerminal}
              onSent={() => void refresh()}
              onRead={() => {
                if (!info?.answersUnread) return;
                void fetch("/api/answers/read", { method: "POST", headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ session }) }).then(refresh).catch(() => {});
              }} />
  );
};
