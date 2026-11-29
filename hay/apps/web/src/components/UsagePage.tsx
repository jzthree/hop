import { useEffect } from "react";
import { UsagePanel } from "./UsagePanel";
import { useUsage } from "./useUsage";

// `?usage=only`: the usage panel and nothing else — what hop for Mac shows
// in a popover from its menu-bar pies (pellet's job, now hop's). No
// terminals, no sockets. What it cannot do itself (Settings, a session) it
// asks the app for; in a plain browser those go to hop's own pages.

type NativeBridge = { post?: (m: Record<string, unknown>) => void };
const native = (): NativeBridge | null => (window as unknown as { hopNative?: NativeBridge }).hopNative || null;
const ask = (m: Record<string, unknown>, fallback: () => void) => {
  const n = native();
  if (n?.post) n.post(m); else fallback();
};

export const UsagePage = () => {
  const usage = useUsage({ enabled: true, active: true });
  useEffect(() => {
    // The theme chosen in hop, as hop's own pages apply it.
    let mode = "system";
    try { mode = localStorage.getItem("hay_theme") || "system"; } catch { /* system */ }
    if (mode === "light" || mode === "dark") document.documentElement.setAttribute("data-theme", mode);
    document.title = "hop · Usage";
  }, []);
  // hop for Mac asks for a new reading each time its popover opens.
  useEffect(() => {
    const w = window as { __hopUsageRefresh?: () => void };
    w.__hopUsageRefresh = () => { void usage.load(); };
    return () => { delete w.__hopUsageRefresh; };
  }, [usage.load]);
  return (
    <UsagePanel
      page
      data={usage.data} failed={usage.failed} busy={usage.busy} now={usage.now}
      isMac={/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)}
      onReload={(refresh) => { void usage.load(refresh); }}
      onClose={() => ask({ type: "usage-close" }, () => { window.location.href = "/"; })}
      onOpenSettings={() => ask({ type: "usage-settings" }, () => { window.location.href = "/?settings=1"; })}
      onOpenSession={(internalName) => ask({ type: "usage-open", path: `/s/${encodeURIComponent(internalName)}/` },
        () => { window.location.href = `/s/${encodeURIComponent(internalName)}/`; })}
    />
  );
};
