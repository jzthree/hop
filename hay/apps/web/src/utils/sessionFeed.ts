// The session list, asked for as what changed since the last answer
// (lib/list-delta.js in the daemon) and kept whole here.
//
// Every session keeps the SAME raw object until the server sends a new one, so
// whoever builds something from it can tell at a glance that nothing changed.

type Raw = Record<string, any>;
export type SessionListData = Raw & { sessions: Raw[] };

const revNumber = (rev: string) => Number(rev.split(".")[1]) || 0;
const revEpoch = (rev: string) => rev.split(".")[0];

export const createSessionFeed = (get: (url: string) => Promise<Raw>) => {
  let rev: string | null = null;
  let rows = new Map<string, Raw>();
  let keys: string[] = [];

  const whole = (data: Raw): SessionListData => ({ ...data, sessions: keys.map((k) => rows.get(k)).filter((r): r is Raw => !!r) });

  const load = async (again = false): Promise<SessionListData> => {
    const data = await get(`/api/sessions?have=${encodeURIComponent((!again && rev) || "0")}`);
    const list: Raw[] = Array.isArray(data.sessions) ? data.sessions : [];
    // An older daemon, or a server that does not count changes: the list as it is.
    if (typeof data.rev !== "string") { rev = null; return { ...data, sessions: list }; }
    if (!data.since) {
      const old = rows;
      rows = new Map(list.map((s) => {
        const was = old.get(String(s.name));
        return [String(s.name), was && JSON.stringify(was) === JSON.stringify(s) ? was : s];
      }));
      keys = [...rows.keys()];
      rev = data.rev;
      return whole(data);
    }
    // Changes to a list this page no longer has (the daemon restarted while
    // the question was out): ask for all of it.
    if (!rev || revEpoch(data.since) !== revEpoch(rev)) return load(true);
    // An answer overtaken by a newer one says nothing new.
    if (revNumber(data.rev) >= revNumber(rev)) {
      for (const s of list) rows.set(String(s.name), s);
      if (Array.isArray(data.keys)) {
        keys = data.keys.map(String);
        const there = new Set(keys);
        for (const k of [...rows.keys()]) if (!there.has(k)) rows.delete(k);
        if (keys.some((k) => !rows.has(k))) return load(true);
      }
      rev = data.rev;
    }
    return whole(data);
  };
  return { load: () => load() };
};

/** `next`, or `cur` itself when it holds the very same items: setting it then redraws nothing. */
export const sameItems = <T,>(cur: T[], next: T[]): T[] =>
  cur.length === next.length && next.every((x, i) => x === cur[i]) ? cur : next;
