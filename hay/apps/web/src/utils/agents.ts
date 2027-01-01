import { useSyncExternalStore } from "react";

/**
 * The agents a session can run. Claude Code, Codex and Antigravity are built
 * in; the rest are what the daemon says it knows (lib/agents/, one file each),
 * so a new one needs nothing here.
 */
export type AgentInfo = { id: string; name: string; command: string; color?: { light: string; dark: string }; enter?: "now" | "queue"; installed: boolean };

const BUILT_IN: AgentInfo[] = [
  { id: "claude", name: "Claude", command: "claude", installed: true },
  { id: "codex", name: "Codex", command: "codex", installed: true },
  { id: "antigravity", name: "Antigravity", command: "agy", installed: true }
];
let known = BUILT_IN;
let offered = BUILT_IN;
const listeners = new Set<() => void>();

const COLOR_RE = /^#[0-9a-f]{6}$/i;
const ID_RE = /^[a-z][a-z0-9-]{1,30}$/;
let sheet: CSSStyleSheet | null = null;
function paint(more: AgentInfo[]) {
  if (typeof document === "undefined" || !("adoptedStyleSheets" in document)) return;
  const own = more.filter((a) => a.color && COLOR_RE.test(a.color.light) && COLOR_RE.test(a.color.dark));
  const css = (theme: "light" | "dark", under: string) => own.map((a) => `${under} .chat-view[data-agent="${a.id}"] { --chat-agent: ${a.color![theme]}; }`).join("\n");
  try {
    if (!sheet) { sheet = new CSSStyleSheet(); document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]; }
    sheet.replaceSync(`${css("light", ":root")}\n@media (prefers-color-scheme: dark) {\n${css("dark", ":root:not([data-theme=\"light\"])")}\n}\n${css("dark", ":root[data-theme=\"dark\"]")}`);
  } catch { /* an old browser: Chat's own colour stands */ }
}

export function setAgents(list: unknown) {
  const more = (Array.isArray(list) ? list : []).filter((a): a is AgentInfo =>
    !!a && typeof a.id === "string" && ID_RE.test(a.id) && typeof a.name === "string" && typeof a.command === "string" && !BUILT_IN.some((b) => b.id === a.id));
  const next = [...BUILT_IN, ...more];
  if (JSON.stringify(next) === JSON.stringify(known)) return;
  known = next;
  offered = next.filter((a) => a.installed);
  paint(more);
  listeners.forEach((f) => f());
}

export const agentInfo = (id?: string | null) => known.find((a) => a.id === id) || null;
/** What to call an agent: by its name, or its id with a capital until the daemon has said. */
export const agentName = (id: string) => agentInfo(id)?.name || id.charAt(0).toUpperCase() + id.slice(1);
/** The agents to offer where one is chosen: those installed on hop's computer. */
export const agentsOffered = () => offered;
export const isAgentId = (id: unknown): id is string => typeof id === "string" && ID_RE.test(id);

const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const useAgents = () => useSyncExternalStore(subscribe, agentsOffered, agentsOffered);

export const loadAgents = () =>
  fetch("/api/agents", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((d) => { if (d) setAgents(d.agents); }).catch(() => { /* the built-in ones */ });
