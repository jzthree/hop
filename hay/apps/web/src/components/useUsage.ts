import { useCallback, useEffect, useRef, useState } from "react";
import type { AccountsOverview } from "../utils/accounts";

// Every account's usage, for the panel (⌘⇧U; hop for Mac's menu bar shows
// the same page). The last reading is on show at once — kept in this
// browser, and the daemon's own last one (?cached=1, however old, with each
// account's age) — while a new one is read: opening the panel asks for it.
// Read every minute while the panel is open (every three while a caller
// keeps it enabled with the panel shut); the daemon keeps each reading a
// minute and shares it, so the agents' CLIs are asked no more often than
// Settings → Agent accounts asks them.

const SAVED_KEY = "hop_usage_last";
const loadSaved = (): AccountsOverview | null => {
  try { const d = JSON.parse(localStorage.getItem(SAVED_KEY) || "null"); return d && d.agents ? d : null; } catch { return null; }
};

export function useUsage({ enabled, active }: { enabled: boolean; active: boolean }) {
  const [data, setData] = useState<AccountsOverview | null>(loadSaved);
  const [failed, setFailed] = useState(false);
  // A new reading is on its way (the one shown is the last).
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const alive = useRef(true);
  const seq = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const take = (d: AccountsOverview) => {
    setData(d);
    setFailed(false);
    try { localStorage.setItem(SAVED_KEY, JSON.stringify(d)); } catch { /* a nicety */ }
  };
  const get = (q: string) => fetch(`/api/accounts${q}`, { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => (d && d.agents ? (d as AccountsOverview) : null))
    .catch(() => null);

  const load = useCallback((refresh = false) => {
    const mine = ++seq.current;
    let fresh = false;
    setBusy(true);
    // The daemon's last reading first, at once; the new one replaces it.
    if (!refresh) {
      void get("?cached=1").then((d) => { if (d && !fresh && alive.current && seq.current === mine) take(d); });
    }
    return get(refresh ? "?refresh=1" : "").then((d) => {
      fresh = true;
      if (!alive.current) return;
      if (d) take(d); else setFailed(true);
    }).finally(() => { if (alive.current && seq.current === mine) { setBusy(false); setNow(Date.now()); } });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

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
