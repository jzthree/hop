import { useCallback, useEffect, useRef, useState } from "react";
import type { AccountsOverview } from "../utils/accounts";

// Every account's usage, for the usage mark (the sidebar's and the top
// bar's pies) and the panel (⌘⇧U). Read every three minutes while the mark
// is on screen, every minute while the panel is open; the daemon keeps each
// reading a minute and shares it, so this never asks an agent's CLI more
// often than Settings → Agent accounts does.
export function useUsage({ enabled, active }: { enabled: boolean; active: boolean }) {
  const [data, setData] = useState<AccountsOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const load = useCallback((refresh = false) => {
    setBusy(true);
    return fetch(`/api/accounts${refresh ? "?refresh=1" : ""}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!alive.current) return; if (d && d.agents) { setData(d); setFailed(false); } else setFailed(true); })
      .catch(() => { if (alive.current) setFailed(true); })
      .finally(() => { if (alive.current) { setBusy(false); setNow(Date.now()); } });
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void load();
    const t = window.setInterval(() => { if (!document.hidden) void load(); }, active ? 60_000 : 180_000);
    return () => window.clearInterval(t);
  }, [enabled, active, load]);
  // Reset times and "checked 2m ago" move on between readings.
  useEffect(() => {
    if (!enabled) return;
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, [enabled]);

  return { data, failed, busy, now, load };
}
