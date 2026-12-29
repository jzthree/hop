import { useSyncExternalStore } from "react";
import { renamer } from "./briefingFeed";

// Names sessions no longer go by → the ones they do (GET /api/session-names,
// from hop's own record of every rename). Lists name a session by its id and
// need none of this; words written before a rename do.

let map = new Map<string, string>();
let say = renamer(map);
let rev = "";
const listeners = new Set<() => void>();

export const setRenames = (renames: Record<string, string>) => {
  map = new Map(Object.entries(renames));
  say = renamer(map);
  listeners.forEach((f) => f());
};
/** The session list says when a name changed; only then is the rest asked for. */
export const noteNamesRev = (next: unknown) => {
  if (typeof next !== "string" || !next || next === rev) return;
  rev = next;
  fetch("/api/session-names", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null))
    .then((d) => { if (d?.renames) setRenames(d.renames); else rev = ""; }).catch(() => { rev = ""; });
};
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
/** Words in today's names. */
export const useSay = () => useSyncExternalStore(subscribe, () => say);
/** A session's name now, from any it had; the word itself when it is nobody's. */
export const useNameNow = () => { const m = useSyncExternalStore(subscribe, () => map); return (name: string) => m.get(name) ?? name; };
