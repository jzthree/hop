import { useCallback, useEffect, useRef, useState } from "react";
import type { SwitcherSession } from "./switcherModel";

// Sessions other people share with you (GET /api/partners/roster), as rows of
// the one session list: another person's hop is a label on a session, not a
// place to go to.

export type PartnerSession = {
  name: string; about: string; agent: "claude" | "codex" | "antigravity" | null;
  running: boolean; presence: "free" | "busy" | "offline"; waiting?: boolean; view?: boolean; folderId?: string | null;
};
export type Partner = {
  name: string; paired: boolean; paused: boolean;
  /** False once their hop was asked and did not answer. */
  reachable: boolean; loading?: boolean; at: number | null;
  safety?: string | null;
  /** Your sessions (internal names) they can message. */
  shared: string[];
  /** Those of them they can also see. */
  viewable?: string[];
  sessions: PartnerSession[];
};

/** "<partner>/<session>": how a partner's session is addressed everywhere. */
export const partnerKey = (partner: string, session: string) => `${partner}/${session}`;
export const readPartnerKey = (key: string): { partner: string; session: string } | null => {
  const m = /^([a-z0-9][a-z0-9-]{0,30})\/(.+)$/.exec(key);
  return m ? { partner: m[1], session: m[2] } : null;
};

export const partnerRows = (partners: Partner[]): SwitcherSession[] =>
  partners.flatMap((p) => p.sessions.map((s): SwitcherSession => {
    const online = p.paired && !p.paused && p.reachable;
    const off = !online || !s.running;
    return {
      name: partnerKey(p.name, s.name), internalName: partnerKey(p.name, s.name), displayName: s.name, partner: p.name,
      type: "terminal", createdBy: "user", folderId: s.folderId ?? null, active: !off, starting: false,
      partnerView: online && s.view === true,
      agentPhase: !off && s.presence === "busy" ? "working" : null, agent: s.agent, tagline: s.about || undefined
    };
  }));

export type OwnerFilter = { owner: string; pick: (value: string) => void };
export const useOwnerFilter = (partners: Partner[]): OwnerFilter => {
  const [choice, setChoice] = useState(() => {
    try { return localStorage.getItem("hop_rail_hop") || ""; } catch { return ""; }
  });
  const owner = partners.length && (choice === "mine:" || choice === "shared:" || partners.some((p) => p.name === choice)) ? choice : "";
  const pick = (value: string) => {
    setChoice(value);
    try { localStorage.setItem("hop_rail_hop", value); } catch { /* private mode */ }
  };
  return { owner, pick };
};

// The rail, wall and switcher must agree on ownership before sorting or searching.
export const sessionsForOwner = <T extends { name: string; internalName?: string }>(
  sessions: T[], partners: Partner[], owner: string
): (T | SwitcherSession)[] => {
  if (!partners.length || owner === "mine:") return sessions;
  const peer = partners.find((p) => p.name === owner);
  const theirs = partnerRows(peer ? [peer] : partners);
  if (owner === "shared:") return theirs;
  const shared = peer && new Set(peer.shared);
  const mine = shared ? sessions.filter((s) => shared.has(s.internalName || s.name)) : sessions;
  return theirs.length ? [...mine, ...theirs] : mine;
};

/** Why a partner's part of the list is empty or old, in a few words; null when there is nothing to say. */
export const partnerNote = (p: Partner): string | null => {
  if (!p.paired) return "Waiting for them to accept your code";
  if (p.paused) return "Paused";
  if (p.loading) return "Asking their hop…";
  if (!p.reachable) return p.sessions.length ? "Their hop is not answering: as last heard" : "Their hop is not answering";
  return p.sessions.length ? null : "Nothing shared with you yet";
};

const POLL_MS = 30_000;
export const usePartners = () => {
  const [partners, setPartners] = useState<Partner[]>([]);
  const last = useRef("");
  const again = useRef<number | undefined>(undefined);
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/partners/roster", { cache: "no-store" });
      const d = r.ok ? await r.json() : null;
      if (!Array.isArray(d?.partners)) return;
      const text = JSON.stringify(d.partners);
      if (text !== last.current) { last.current = text; setPartners(d.partners); }
      // Being asked for the first time: its answer is a moment away.
      window.clearTimeout(again.current);
      if (d.partners.some((p: Partner) => p.loading)) again.current = window.setTimeout(() => void load(), 2500);
    } catch { /* offline: as it was */ }
  }, []);
  useEffect(() => {
    void load();
    const id = window.setInterval(() => { if (!document.hidden) void load(); }, POLL_MS);
    return () => { window.clearInterval(id); window.clearTimeout(again.current); };
  }, [load]);
  return { partners, reload: load };
};
