// Messages between sessions (GET /api/messages), as conversations: one per
// pair of sessions, newest first, each told in the order it happened.

export type AgentMessage = {
  id: string;
  /** Null when a message has no return session. */
  from: string | null;
  fromName: string | null;
  fromAgent?: string | null;
  to: string;
  toName: string;
  text: string;
  at: number;
  status: "waiting" | "delivered" | "failed" | "cancelled" | "refused" | "held";
  reason?: string;
  /** A check-back set for another session (it goes at a time or event). */
  scheduled?: boolean;
  /** The sender read the answer off the recipient's turn. */
  replyHere?: boolean;
  /** A linked computer may have no return address on a one-way link. */
  viaMachine?: boolean;
  deliveredAt?: number;
  /** On a partner's hop: held for its person, or queued for its turn to end. */
  there?: "held" | "queued";
  reply?: string;
  replyAt?: number;
};

export const OUTSIDE = "(outside)";

export type Thread = {
  key: string;
  /** The two sides, in a stable order: the conversation's left and right. */
  a: string;
  b: string;
  names: Record<string, string>;
  betweenMachines: boolean;
  messages: AgentMessage[];
  lastAt: number;
  /** Messages and send-and-wait answers. */
  count: number;
};

const sideOf = (m: AgentMessage) => m.from ?? OUTSIDE;
// Match the two address formats used by the log, including older entries.
const onAnotherMachine = (key: string) => /^[a-z0-9][a-z0-9-]{0,30}[~/]./.test(key);

/** Conversations, newest first; names as the newest message has them. */
export function threadsOf(messages: AgentMessage[]): Thread[] {
  const by = new Map<string, Thread>();
  for (const m of [...messages].sort((x, y) => x.at - y.at)) {
    const [a, b] = [sideOf(m), m.to].sort();
    const betweenMachines = !!m.viaMachine || onAnotherMachine(a) || onAnotherMachine(b);
    // A one-way link has a label but no address. Keep its senders distinct
    // from each other and from agents outside hop writing to the same session.
    const source = !m.from && m.viaMachine ? `\u0000machine:${m.fromName || ""}` : "";
    const key = `${a}\u0000${b}${source}`;
    const t = by.get(key) ?? { key, a, b, names: {}, messages: [], lastAt: 0, count: 0, betweenMachines };
    // Only a direct send to a partner is the local person's. A sender
    // without a session on a linked computer can also be an outside agent.
    const unnamed = m.viaMachine ? "Another machine" : m.to.includes("/") ? "You" : "an agent outside hop";
    t.names[sideOf(m)] = m.fromName || m.from || unnamed;
    t.names[m.to] = m.toName || m.to;
    t.messages.push(m);
    t.count += m.replyAt ? 2 : 1;
    t.lastAt = Math.max(t.lastAt, m.at, m.replyAt ?? 0);
    by.set(key, t);
  }
  return [...by.values()].sort((x, y) => y.lastAt - x.lastAt);
}

/** What became of a message, in a few words. */
export function statusLine(m: AgentMessage, fmt: (at: number) => string): string {
  switch (m.status) {
    case "waiting": return m.reason ? `Waiting: ${m.reason}` : `Waiting for ${m.toName} to finish its turn`;
    case "delivered": if (m.there) return m.there === "held" ? "Awaiting approval on the other machine" : "Queued on the other machine";
      return m.deliveredAt && m.deliveredAt - m.at > 60_000 ? `Delivered ${fmt(m.deliveredAt)}` : "Delivered";
    case "failed": return `Not delivered${m.reason ? `: ${m.reason}` : ""}`;
    case "cancelled": return "Cancelled before it was delivered";
    case "refused": return `Turned away${m.reason ? `: ${m.reason}` : ""}`;
    case "held": return `Stopped${m.reason ? `: ${m.reason}` : ""}`;
    default: return "";
  }
}

/** The newest moment in the log: a message, or an answer read off a turn. */
export const newestAt = (messages: AgentMessage[]): number =>
  messages.reduce((n, m) => Math.max(n, m.at, m.replyAt ?? 0), 0);
