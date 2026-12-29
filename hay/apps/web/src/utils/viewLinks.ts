// A `hop view` link is `<hop>/view/<session>/<file>[/inline]` — the URL the
// CLI prints and the inline card carries. On THIS hop (the page's own host,
// or loopback: the CLI prints the daemon's local address when no tunnel is
// up) it opens in the Views reader instead of a new browser tab; ⌘/Ctrl-
// click, middle click and the reader's ↗ keep the new tab as a choice.
// Any other host's view link is someone else's hop and opens as a link.

export type ViewLink = { session: string; name: string };
export type OpenView = (session: string, name: string) => void;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

// This hop's other names (/api/instance viewHosts): the page loaded from one
// of them (the Mac app's local address, a second domain) still opens a link
// that carries another in its reader.
const OWN_HOSTS = new Set<string>();
export const addOwnHosts = (hosts: unknown): void => {
  if (Array.isArray(hosts)) hosts.forEach((h) => { if (typeof h === "string" && h) OWN_HOSTS.add(h.toLowerCase()); });
};

export const parseViewLink = (href: string, here: { host: string; origin: string } = window.location): ViewLink | null => {
  let url: URL;
  try { url = new URL(href, here.origin); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.host !== here.host && !LOOPBACK.has(url.hostname) && !OWN_HOSTS.has(url.hostname.toLowerCase())) return null;
  // A terminal or markdown parser can include sentence punctuation. Only
  // clean the fixed /inline suffix, never characters in a real filename.
  const m = /^\/view\/([^/]+)\/([^/]+?)(?:\/inline(?:[).,;:!?*'"\]}>]|%29|%5D|%2A|%22|%27)*)?\/?$/.exec(url.pathname);
  if (!m) return null;
  try {
    return { session: decodeURIComponent(m[1]), name: decodeURIComponent(m[2]) };
  } catch {
    return null;
  }
};

/** A click that asked for a new tab: ⌘ (mac), Ctrl, or the middle button. */
type LinkClick = { metaKey?: boolean; ctrlKey?: boolean; button?: number };
export const wantsNewTab = (event?: LinkClick | null): boolean =>
  !!event && (!!event.metaKey || !!event.ctrlKey || event.button === 1);

/** Keep the external open inside the user gesture, including the phone's Open link menu. */
export const openTerminalLink = (url: string, openView?: OpenView, event?: LinkClick | null): void => {
  const view = openView && !wantsNewTab(event) && parseViewLink(url);
  if (view && openView) openView(view.session, view.name);
  else window.open(url, "_blank", "noopener");
};

/** Catch links before a containing card stops the click. The gallery has its own reader navigation. */
export const installViewLinkClicks = (doc: Document, openView: OpenView) => {
  const onClick = (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || wantsNewTab(e) || e.shiftKey || e.altKey) return;
    const a = (e.target as Element | null)?.closest?.("a[href]");
    // Rows and cards both select within the current reader. Reopening one
    // through App would remount it scoped to the sender and lose the list.
    if (!a || a.hasAttribute("download") || a.matches(".vg-card, .vg-row")) return;
    const view = parseViewLink(a.getAttribute("href") || "");
    if (!view) return;
    e.preventDefault();
    openView(view.session, view.name);
  };
  doc.addEventListener("click", onClick, true);
  return () => doc.removeEventListener("click", onClick, true);
};
