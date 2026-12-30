import { useCallback, useSyncExternalStore } from "react";
import { locateDroppedFiles } from "./fileDrop";

// Pictures and files added to a Chat message. Each is on the hop machine
// before the message goes, and the message names it on a line of its own:
// Claude, Codex and Antigravity all open a path they are given.

export type ChatFile = { id: string; name: string; path?: string; error?: string };

const IMAGE = /\.(png|jpe?g|gif|webp|heic)$/i;
const LINE = /^Attached (?:image|file): (\/.+|[A-Za-z]:\\.+)$/;
export const isImage = (path: string) => IMAGE.test(path);
export const fileName = (path: string) => path.split(/[/\\]/).pop() || path;

export const withFiles = (text: string, files: ChatFile[]) =>
  [text, ...files.flatMap((f) => f.path ? [`Attached ${isImage(f.path) ? "image" : "file"}: ${f.path}`] : [])]
    .filter(Boolean).join("\n");

/** A message as written, and the files named under it. */
export const splitFiles = (text: string): { text: string; paths: string[] } => {
  const lines = text.trimEnd().split("\n");
  const paths: string[] = [];
  while (lines.length) {
    const hit = LINE.exec(lines[lines.length - 1].trim());
    if (!hit) break;
    paths.unshift(hit[1]);
    lines.pop();
  }
  return paths.length ? { text: lines.join("\n").trimEnd(), paths } : { text, paths };
};

/** Where the picture can be seen, when hop holds it. */
export const imageUrl = (session: string, path: string) =>
  isImage(path) && path.includes(`/uploads/${session}/`)
    ? `/api/sessions/upload?name=${encodeURIComponent(session)}&file=${encodeURIComponent(fileName(path))}` : null;

// Kept with the draft: through a switch of session, and a reload.
const memory = new Map<string, ChatFile[]>();
const none: ChatFile[] = [];
const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => { listeners.add(notify); return () => { listeners.delete(notify); }; };
const keyOf = (session: string) => "hop_chat_files:" + session;
const read = (session: string | null) => {
  if (!session) return none;
  if (!memory.has(session)) {
    let kept: ChatFile[] = none;
    try {
      const saved = JSON.parse(sessionStorage.getItem(keyOf(session)) || "[]");
      if (Array.isArray(saved) && saved.length) kept = saved;
    } catch { /* none */ }
    memory.set(session, kept);
  }
  return memory.get(session)!;
};
const update = (session: string, change: (files: ChatFile[]) => ChatFile[]) => {
  const next = change(read(session));
  memory.set(session, next);
  try {
    const kept = next.filter((f) => f.path);
    if (kept.length) sessionStorage.setItem(keyOf(session), JSON.stringify(kept));
    else sessionStorage.removeItem(keyOf(session));
  } catch { /* this visit only */ }
  listeners.forEach((notify) => notify());
};

let count = 0;
export const useChatFiles = (session: string | null) => {
  const files = useSyncExternalStore(subscribe, () => read(session));
  const add = useCallback(async (picked: File[]) => {
    if (!session || !picked.length) return;
    const rows = picked.map((file) => ({ file, id: `f${Date.now()}-${++count}` }));
    update(session, (now) => [...now, ...rows.map(({ file, id }) => ({ id, name: file.name || "Image" }))]);
    const set = (id: string, patch: Partial<ChatFile>) =>
      update(session, (now) => now.map((f) => f.id === id ? { ...f, ...patch } : f));
    // A picture is copied, so Chat can show it. Another file already on the
    // hop machine is named where it is.
    const others = rows.filter(({ file }) => !file.type.startsWith("image/"));
    const located = others.length ? await locateDroppedFiles(session, others.map((r) => r.file)) : [];
    await Promise.all(rows.map(async ({ file, id }) => {
      const there = located[others.findIndex((r) => r.id === id)];
      if (there) { set(id, { path: there }); return; }
      const ext = file.type.startsWith("image/") && !isImage(file.name) ? "." + file.type.slice(6).replace("jpeg", "jpg") : "";
      try {
        const res = await fetch(`/api/sessions/upload?name=${encodeURIComponent(session)}&filename=${encodeURIComponent((file.name || "image") + ext)}`,
          { method: "POST", body: file });
        const data = await res.json().catch(() => null) as { path?: string; error?: string } | null;
        set(id, res.ok && data?.path ? { path: data.path } : { error: data?.error || "Couldn’t add this file" });
      } catch {
        set(id, { error: "Couldn’t reach hop" });
      }
    }));
  }, [session]);
  const remove = useCallback((ids: string[]) => {
    if (session) update(session, (now) => now.filter((f) => !ids.includes(f.id)));
  }, [session]);
  const restore = useCallback((back: ChatFile[]) => {
    if (session && back.length) update(session, (now) => [...back, ...now]);
  }, [session]);
  return { files, add, remove, restore };
};
