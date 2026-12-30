import { useMemo, useState, type ReactNode } from "react";
import { chatText } from "../utils/chatData";
import type { ChatItem } from "./ChatView";

type Tool = Extract<ChatItem, { kind: "tool" }>;
export const changesIn = (items: ChatItem[]) => items.filter((it): it is Tool => it.kind === "tool" && it.status !== "error" && !!it.diff?.patch);

// What an answer's work changed, in one line under it. The edits themselves
// are only laid out once asked for.
export const ChatChanges = ({ tools, draw }: { tools: Tool[]; draw: (path: string, lines: string[]) => ReactNode }) => {
  const [open, setOpen] = useState(false);
  const { files, added, removed, cut } = useMemo(() => {
    const files = new Map<string, string[][]>();
    let added = 0, removed = 0, cut = false;
    for (const { diff } of tools) {
      const lines = diff!.patch.split("\n");
      for (const l of lines) {
        if (l[0] === "+" && !l.startsWith("+++")) added++;
        else if (l[0] === "-" && !l.startsWith("---")) removed++;
      }
      if (/… \(truncated\)$/.test(diff!.patch)) cut = true;
      files.set(diff!.path, [...(files.get(diff!.path) ?? []), lines]);
    }
    return { files, added, removed, cut };
  }, [tools]);
  const names = Array.from(files.keys(), (p) => chatText(p.split("/").pop() || p));
  return (
    <div className="chat-changes">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} title={Array.from(files.keys()).join("\n")}>
        <strong>{files.size} file{files.size === 1 ? "" : "s"} changed</strong>
        {/* A long edit reaches Chat cut short, so its lines can't be counted. */}
        {!cut && <span className="chat-changes-n"><span className="add">+{added}</span> <span className="del">−{removed}</span></span>}
        <span className="chat-changes-names">{names.slice(0, 4).join(", ")}{names.length > 4 ? ` and ${names.length - 4} more` : ""}</span>
      </button>
      {open && Array.from(files, ([path, edits]) => edits.map((lines, i) => <div key={path + i}>{draw(i ? "" : path, lines)}</div>))}
    </div>
  );
};
