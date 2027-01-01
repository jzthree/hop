import type { ChatItem, ChatSnapshot, ChatViewLink } from "../components/ChatView";
import { chatText } from "./chatData";
import { replyParts } from "./chatReply";

type Prompt = Extract<ChatItem, { kind: "user" }>;
export const personalPrompt = (item: Prompt): boolean =>
  (!item.origin || item.origin === "you") && !/^\s*\[hop(?: check-back)?\]/i.test(item.text);

// Put routing labels beside the author. A view reply or a Markdown link
// written by the person is part of their message, not an automation tag.
export const promptParts = (item: Prompt, readOnly: boolean) => {
  const tags: string[] = [];
  if (personalPrompt(item)) return { author: readOnly ? "User" : "You", tags, text: item.text };
  let text = item.text;
  let check = item.origin === "checkback";
  let by = item.by;
  for (let i = 0; i < 5; i++) {
    const m = /^\s*\[([A-Za-z][^\]\n]{0,199})\](?!\()\s*/.exec(text);
    if (!m) break;
    const tag = m[1].trim();
    if (/^hop check-back$/i.test(tag)) check = true;
    else if (/^hop$/i.test(tag)) by ||= "hop";
    else if (!by || tag !== by) tags.push(chatText(tag));
    text = text.slice(m[0].length);
  }
  const author = check ? "Check-back" : item.origin === "loop" ? "Scheduled loop" :
    by ? `From ${chatText(by)}` : "From agent";
  return { author, tags, text };
};

// A direct partner message is attributed to the other hop. It belongs in
// the conversation, but never in this reader's chapters or draft history.
const direct = (item: Prompt) => item.origin === "agent" && item.by?.endsWith(" (direct)");
const check = (item: Prompt) => item.origin === "loop" || item.origin === "checkback" || /^\s*\[hop check-back\]/i.test(item.text);

type Answer = Extract<ChatItem, { kind: "assistant" }>;
export type AgentRun = { kind: "run"; id: string; items: ChatItem[] };

// "No action needed" is the opposite of asking for some.
const unneeded = /\b(?:no|without) (?:(?:further|other|more|additional|immediate|new|user|human|decision|approval|action|input|or|and) )*(?:decision|approval|action)s? (?:is |are )?(?:needed|required)\b|\b(?:no longer|not|don['’]t|doesn['’]t) (?:need|require|waiting for) your\b/gi;
export const addressed = ({ markdown }: Answer) => {
  if (markdown.includes("?") && replyParts(markdown).ask) return true;
  const said = markdown.replace(unneeded, "");
  return /\b(?:you asked|as requested|your (?:original |earlier )?(?:question|request)|following up on your|(?:need|require|waiting for) your (?:input|decision|approval|permission|confirmation)|please (?:approve|choose|confirm)|(?:decision|approval|action) (?:needed|required))\b/i.test(said) ||
    // Its own correction opens a line; a "self-correction" it was told of doesn't.
    /^[\s*_#>]*(?:\w+ ){0,2}correction\b/im.test(said) ||
    /\b(?:i was wrong|retract(?:ing)?|changes? (?:my|the|our) (?:recommendation|conclusion))\b/i.test(said);
};

// The transcript has origins on prompts, but no reply-to IDs. Keep the
// first answer after a personal prompt even if a timer interrupts the turn.
// If neither the page nor its leading turn has a known origin, stay visible.
export const conversation = (items: ChatItem[], turnStart?: ChatSnapshot["turnStart"]) => {
  const out: (ChatItem | AgentRun)[] = [];
  let background = turnStart === "agent" || turnStart === "interrupted";
  let waiting = turnStart === "waiting" || turnStart === "interrupted";
  const aside = (item: ChatItem) => {
    const last = out[out.length - 1];
    if (last?.kind === "run") last.items.push(item);
    else out.push({ kind: "run", id: item.id, items: [item] });
  };
  for (const item of items) {
    // A subagent handing its work back is part of the job it was sent on:
    // what is said next still answers whoever asked for that job.
    if (item.kind === "user" && item.report) { aside(item); continue; }
    if (item.kind === "user") {
      background = !personalPrompt(item) && !direct(item);
      if (!background) waiting = true;
    }
    if (item.kind === "assistant" && !item.progress && waiting) {
      waiting = false;
      background = false;
    }
    if (!background || (item.kind === "assistant" && addressed(item))) {
      out.push(item);
      continue;
    }
    aside(item);
  }
  return out;
};

export const viewLinks = (items: ChatItem[]) => {
  const views = new Map<string, ChatViewLink>();
  for (const item of items) {
    if (item.kind === "assistant" || item.kind === "tool") {
      for (const v of item.views ?? []) views.set(v.href, v);
    }
  }
  return [...views.values()];
};

const count = (n: number, label: string, many = label + "s") => n ? n + " " + (n === 1 ? label : many) : "";
const notable = /\b(?:completed|finished|deployed|shipped|published|passed|failed|blocked|regressed|recovered|resolved|cancelled|crashed|timed out|findings?|conclusion|regression|results?(?=:))\b/i;
export const excerpt = (text: string) => {
  const clean = text.replace(/^\s*(?:#+|[-*])\s+/gm, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/(?:\x60|\*\*|__)/g, "").replace(/\s+/g, " ").trim();
  return clean.length > 240 ? clean.slice(0, 239) + "…" : clean;
};

// Quote observed text. A successful tool call doesn't mean the job passed.
export const activitySummary = (items: ChatItem[]) => {
  let checks = 0, messages = 0, replies = 0, steps = 0;
  let latest = "", result = "", live = "";
  // Only decode the messages used for the preview. A run can span many
  // loaded pages and is revisited as the live transcript grows.
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === "user") {
      if (personalPrompt(item)) continue;
      const scheduled = check(item);
      if (scheduled) checks++;
      else messages++;
      if (!live || (!result && !scheduled && notable.test(item.text))) {
        const { author, text } = promptParts(item, false);
        const preview = excerpt(chatText(text));
        live ||= preview;
        if (!scheduled && !result && notable.test(preview)) result = author + " · " + preview;
      }
    } else if (item.kind === "assistant") {
      if (!item.progress) replies++;
      if (live && (latest || item.progress) && (result || !notable.test(item.markdown))) continue;
      const text = chatText(item.markdown);
      live ||= excerpt(text);
      if (!item.progress) latest ||= excerpt(text);
      if (!result) {
        const line = text.split("\n").find((s) => notable.test(s));
        if (line) result = excerpt(line);
      }
    } else if (item.kind === "tool") {
      steps++;
      live ||= excerpt(chatText(item.label));
    }
  }
  const counts = [count(checks, "check"), count(messages, "message"), count(replies, "reply", "replies"), count(steps, "step")]
    .filter(Boolean).join(" · ");
  return { counts, latest, live, result };
};

export const spell = (ms: number) => {
  const seconds = Math.round(ms / 1000);
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return parts.map((n, i) => n ? n + ["h", "m", "s"][i] : "").filter(Boolean).join(" ") || "<1s";
};

// A run can cover a night of check-backs. Add up the turns, not the waits
// between them.
export const runBrief = (items: ChatItem[]) => {
  let messages = 0, ms = 0, start = 0, end = 0;
  for (const item of items) {
    if (item.kind === "user") {
      messages++;
      ms += end - start;
      start = end = item.at;
    } else if (item.at > 0) {
      start ||= item.at;
      end = Math.max(end, item.at + (item.kind === "tool" ? item.durationMs || 0 : 0));
    }
  }
  ms += end - start;
  return { messages, time: ms > 0 ? spell(ms) : "" };
};

type Spoken = Extract<ChatItem, { kind: "user" | "assistant" }>;
export type RunPlace = { run: AgentRun; before?: Spoken };
// Agent chat on its own needs its place in the conversation: what was said
// just before each run.
export const placeRuns = (entries: (ChatItem | AgentRun)[]): RunPlace[] => {
  const out: RunPlace[] = [];
  let last: Spoken | undefined;
  for (const entry of entries) {
    if (entry.kind === "run") out.push({ run: entry, before: last });
    else if (entry.kind === "user" || entry.kind === "assistant") last = entry;
  }
  return out;
};
