import type { ChatItem } from "../components/ChatView";
import { promptParts } from "./chatTimeline";
import { splitFiles } from "./chatFiles";

// Answering an earlier message. The answer opens with a short quote saying
// which message it is about, and the draft holds that quote as it will be
// sent: it is kept, carried to the terminal and restored with the draft.
// Not a [tag]: this is the person's own message.
export type Spoken = Extract<ChatItem, { kind: "user" | "assistant" }>;
export type ReplyTo = {
  /** Whose it was, as the agent is told: "your message", "the message from X". */
  who: string;
  /** "2026-12-29 14:10", on this device's clock. */
  when: string;
  /** What `hop message` finds it by: its place in the conversation and its time. */
  ref: string;
  words: string;
};

const OPENING = 400;
const PICKED = 1200;
/** Words as a Markdown quote, ready to be answered. */
export const asQuote = (text: string, max = PICKED) => {
  const said = text.replace(/\r/g, "").replace(/\n\s*\n/g, "\n").trim();
  const cut = said.length > max ? said.slice(0, max).replace(/\s+\S{0,40}$/, "") + "…" : said;
  return cut.split("\n").map((l) => "> " + l.replace(/\t/g, " | ")).join("\n");
};

const two = (n: number) => String(n).padStart(2, "0");
const stamp = (at: number) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
export const refOf = (item: Spoken) => item.pos !== undefined && item.at > 0 ? `${item.pos.toString(36)}.${item.at.toString(36)}` : "";
export const placeOf = (ref: string) => {
  const m = /^([0-9a-z]{1,11})\.([0-9a-z]{1,9})$/.exec(ref);
  return m && { pos: parseInt(m[1], 36), at: parseInt(m[2], 36) };
};

const head = (who: string, item: Spoken, ref: string, picked?: string) => {
  const own = item.kind === "assistant" ? item.markdown : splitFiles(splitReply(promptParts(item, false).text).body).text;
  return `> Replying to ${who}${item.at > 0 ? " of " + stamp(item.at) : ""}${ref ? ` (in full: \`hop message ${ref}\`)` : ""}:\n` +
    asQuote(picked || own || "(a picture or file)", picked ? PICKED : OPENING);
};
/** The quote that opens an answer to `item`: the words picked in it, or how it starts. */
export const replyHead = (item: Spoken, picked?: string) => {
  const by = item.kind === "user" && item.by?.replace(/\s+/g, " ").trim();
  return head(item.kind === "assistant" ? "your message"
    : !item.origin || item.origin === "you" ? "my message"
    : by ? `the message from ${by}` : "the scheduled message", item, refOf(item), picked);
};

const HEAD = /^> Replying to ((?:your|my|the) (?:scheduled )?message(?: (?:from|to) [^\n]{1,200}?)?)(?: of (\d{4}-\d\d-\d\d \d\d:\d\d))?(?: \(in full: `hop message ([0-9a-z.]{1,24})`\))?:\n((?:> [^\n]*(?:\n|$))+)\n?/;
/** A message as written, apart from the quote that says what it answers. */
export const splitReply = (text: string): { to: ReplyTo | null; head: string; body: string } => {
  const m = text.startsWith("> Replying to ") ? HEAD.exec(text) : null;
  if (!m) return { to: null, head: "", body: text };
  return {
    to: { who: m[1], when: m[2] ?? "", ref: m[3] ?? "", words: m[4].replace(/^> /gm, "").trim() },
    head: m[0].trimEnd(), body: text.slice(m[0].length)
  };
};
export const joinReply = (quote: string, body: string) => quote ? quote + "\n\n" + body : body;

/** The other agent a quoted message came from. */
export const quotedAgent = (to: ReplyTo) => /^the message from (.+)$/.exec(to.who)?.[1] ?? "";
/** The same quote for that agent itself, who has the message as its own. */
export const headForAuthor = (quote: string, session: string) =>
  quote.replace(/^> Replying to the message from [^\n]*?( of \d{4}-\d\d-\d\d \d\d:\d\d)?(?: \(in full: `[^`\n]*`\))?:\n/, (_, when = "") =>
    `> Replying to your message to ${session}${when}:\n`);
/** Whose message it was, for its reader. */
export const quotedName = (to: ReplyTo, agent: string) =>
  to.who === "your message" ? agent : to.who === "my message" ? "your message"
    : quotedAgent(to) || (/^your message to (.+)$/.exec(to.who)?.[1] ?? "a scheduled message");
