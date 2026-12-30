// Chat renders a transcript, never the transport encoding. Keep the input
// intact for delivery and copying. Search and the reader share these parts.
export type ChatData =
  | { kind: "fields"; rows: [string, string][] }
  | { kind: "table"; columns: string[]; rows: string[][] }
  | { kind: "note"; text: string }
  | { kind: "code"; text: string; original: string; lang: string };
export type ChatPart = string | ChatData;

const MAX_ROWS = 150;
const MAX_FIELDS = 32;
const MAX_DEPTH = 6;
const UNREADABLE = "Incomplete or unreadable structured data";
const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const label = (key: string) => key.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2")
  .replace(/^[a-z]/, (s) => s.toUpperCase()).replace(/\b(id|url|api|cpu|gpu)\b/gi, (s) => s.toUpperCase());

// A question reply contains a routing identifier that itself encodes an
// array. Only the question and selected answer belong in the conversation.
const fields = (record: Record<string, unknown>) =>
  typeof record.question === "string" && "answer" in record && "questionItemId" in record
    ? [["question", record.question], ["answer", record.answer]] as [string, unknown][]
    : Object.entries(record);

export const dataText = (part: ChatData): string => {
  if (part.kind === "fields") return part.rows.map(([name, value]) => name + "  " + value).join("\n");
  if (part.kind === "table") return [part.columns, ...part.rows].map((r) => r.join("  ")).join("\n");
  return part.text;
};

const compact = (value: unknown, depth: number): string => {
  if (value == null) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return String(value);
  if (depth > MAX_DEPTH) return "More nested data";
  if (typeof value === "string") {
    if (/^(?:data:\S+;base64,)?[A-Za-z0-9+/]{512,}={0,2}$/.test(value)) return "Encoded attachment";
    return plainParts(splitData(value, depth + 1)) || "Empty";
  }
  if (Array.isArray(value)) {
    if (!value.length) return "No items";
    return value.slice(0, MAX_ROWS).map((v) => compact(v, depth + 1)).join(" · ") +
      (value.length > MAX_ROWS ? " · " + (value.length - MAX_ROWS) + " more" : "");
  }
  return isRecord(value) ? dataText(properties(value, depth + 1)).replace(/\n/g, " · ") : "—";
};

const properties = (value: Record<string, unknown>, depth: number): ChatData => {
  const entries = fields(value);
  if (!entries.length) return { kind: "note", text: "No fields" };
  const rows: [string, string][] = entries.slice(0, MAX_ROWS).map(([key, v]) =>
    [label(compact(key, depth)), compact(v, depth)]);
  if (entries.length > MAX_ROWS) rows.push(["More fields", String(entries.length - MAX_ROWS)]);
  return { kind: "fields", rows };
};

const present = (value: unknown, depth: number): ChatData => {
  if (isRecord(value)) return properties(value, depth);
  if (Array.isArray(value) && value.length) {
    if (value.length === 1 && isRecord(value[0])) return properties(value[0], depth);
    const sample = value.slice(0, MAX_ROWS);
    if (sample.every(isRecord)) {
      const entries = sample.map((row) => new Map(fields(row)));
      const keys = Array.from(new Set(entries.flatMap((row) => Array.from(row.keys()))));
      if (keys.length && keys.length <= MAX_FIELDS) {
        const rows = entries.map((row) => keys.map((key) => compact(row.get(key), depth)));
        if (value.length > MAX_ROWS) rows.push([(value.length - MAX_ROWS) + " more rows"]);
        return { kind: "table", columns: keys.map((key) => label(compact(key, depth))), rows };
      }
    }
  }
  return { kind: "note", text: compact(value, depth) };
};

const plainParts = (parts: ChatPart[]) => parts.map((part) => typeof part === "string" ? part : dataText(part)).join("");

// Find a balanced payload in mixed log lines, including braces in strings.
// Walk past each candidate once so clipped or very deep output stays cheap.
const endOfData = (text: string, start: number) => {
  let depth = 0, quoted = false;
  const escaped = /^[\s\[{]*\\"/.test(text.slice(start + 1));
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") {
      if (escaped && text[i + 1] === '"') quoted = !quoted;
      else if (escaped && text.startsWith('\\\\"', i + 1)) i += 2;
      i++;
      continue;
    }
    if (c === '"') quoted = !quoted;
    if (quoted) continue;
    if (c === "{" || c === "[") depth++;
    if ((c === "}" || c === "]") && --depth === 0) return i + 1;
  }
  return text.length;
};

// Preserve the digits of identifiers and measurements beyond JS precision.
const parse = (raw: string): unknown => {
  if (raw.length > 512 * 1024) return undefined;
  try {
    return JSON.parse(raw.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
      (token) => token.startsWith('"') ? token : '"' + token + '"'));
  } catch { return undefined; }
};

const asText = (value: ChatData) => dataText(value).replace(/\s*\n\s*/g, " · ");

// Decode the enclosing string, never individual backslashes. A script can
// contain its own escaped quotes, regular expressions and literal \n tokens.
const unquote = (source: string) => {
  if (source.length > 512 * 1024 || !/^\s*["“]/.test(source)) return source;
  let text = source;
  for (let i = 0; i < 2; i++) {
    const raw = text.trim();
    if (!/^["“]/.test(raw) || !/["”]$/.test(raw) || !(/\\[nr"]/.test(raw) || /^["“]\s*[\[{]/.test(raw))) break;
    try {
      const value: unknown = JSON.parse(raw.replace(/^“|”$/g, '"'));
      if (typeof value !== "string") break;
      text = value;
    } catch { break; }
  }
  return text;
};

const standsAlone = (source: string, start: number, end: number) =>
  /^[ \t]*(?:\r?\n|$)/.test(source.slice(end, end + 200)) && !source.slice(source.lastIndexOf("\n", start - 1) + 1, start).trim();
const inCodeSpan = (source: string, at: number) =>
  source.slice(source.lastIndexOf("\n", at - 1) + 1, at).split("\x60").length % 2 === 0;

// Leave prose, source-code subscripts, Markdown links and task boxes alone.
const splitData = (source: string, depth = 0, markdown = false): ChatPart[] => {
  source = unquote(source);
  if (!/[\[{]/.test(source)) return [source];
  if (depth > MAX_DEPTH) return [{ kind: "note", text: "More nested data" }];
  const text = source.trim();
  const parts: ChatPart[] = [];
  const start = /\{(?=\s*(?:\\?"|}))|\[(?=\s*(?:\\?"|[{\[\]]|true\b|false\b|null\b|-?\d))/g;
  let last = 0, chunk = "", count = 0;
  for (let match = start.exec(source); match; match = start.exec(source)) {
    const i = match.index;
    const end = endOfData(source, i);
    start.lastIndex = end;
    const raw = source.slice(i, end);
    const list = raw[0] === "[";
    if (list && (source[end] === "(" || (text !== raw && /^\[\s*\d*\s*\]$/.test(raw)) ||
        (i && /[\w$.)\]]/.test(source[i - 1]) && /^\["[^"]*"\]$/.test(raw)))) continue;
    // Empty braces inside a sentence or a script are punctuation, not data.
    if (text !== raw && /^\{\s*\}$/.test(raw)) continue;
    // A range or a vector in a sentence, and anything in code marks, means
    // what it says: [0, 1] is not two separate values.
    if (list && text !== raw && /^\[[\s\d.,eE+-]*\]$/.test(raw) && !standsAlone(source, i, end)) continue;
    if (markdown && !raw.includes("\n") && inCodeSpan(source, i)) continue;
    let value = parse(raw);
    // Some tools return JSON inside an already escaped log line.
    if (value === undefined && raw.includes('\\"')) {
      try { value = parse(JSON.parse('"' + raw + '"')); } catch { /* clipped */ }
    }
    if (value === undefined && list && !/^\[\s*(?:\\?"|\{|\[\s*["{]|-?\d+\s*,)/.test(raw)) continue;
    if (++count > MAX_ROWS) {
      if (chunk.trim()) parts.push(chunk);
      parts.push({ kind: "note", text: "Additional structured results omitted" });
      return parts;
    }
    chunk += source.slice(last, i);
    last = end;
    const part = value === undefined ? { kind: "note" as const, text: UNREADABLE } : present(value, depth + 1);
    const standalone = /^[ \t]*(?:\r?\n|$)/.test(source.slice(end)) && !chunk.slice(chunk.lastIndexOf("\n") + 1).trim();
    if (standalone) {
      if (chunk.trim()) parts.push(chunk);
      parts.push(part);
      chunk = "";
    } else {
      const display = asText(part);
      chunk += markdown ? display.replace(/[\\\x60*_[\]<>|~]/g, "\\$&") : display;
    }
  }
  if (!last) return [source];
  chunk += source.slice(last);
  if (chunk.trim()) parts.push(chunk);
  return parts;
};

const commandBlock = (original: string): ChatData => ({
  kind: "code", lang: "sh", original, text: plainParts(splitData(original))
});

const linesOfData = (source: string, markdown: boolean): ChatPart[] => {
  // A sequence of records from an export or command can use a single header.
  if (source.length <= 512 * 1024 && /^\s*\{[^\n]+\}\s*\n\s*\{/.test(source)) {
    const rows = source.trim().split(/\r?\n/).filter((line) => line.trim()).map(parse);
    if (rows.length > 1 && rows.every(isRecord)) return [present(rows, 1)];
  }
  // A command sometimes arrives as a quoted value pasted into a sentence.
  // Separate it before the Markdown and data parsers see any code inside.
  if (source.length <= 512 * 1024 && source.includes("\\n") && !/^\s*[\[{]/.test(source)) {
    const parts: ChatPart[] = [];
    let cursor = 0;
    const quoted = /(^|[\s(])(["“](?:[^"”\\\r\n]|\\.)*["”])(?=$|[\s).,!?])/g;
    for (const m of source.matchAll(quoted)) {
      const script = unquote(m[2]);
      if (!script.includes("\n") || !/^\s*(?:#!|[\w./-]+\s+[^\n]*<<|(?:python[\d.]*|[bz]?sh|node|perl|ruby|grep|rg|git|cat|echo|printf|cd|export|set)\s)/.test(script)) continue;
      const start = m.index! + m[1].length;
      if (start > cursor) parts.push(...splitData(source.slice(cursor, start), 0, markdown));
      parts.push(commandBlock(script));
      cursor = start + m[2].length;
    }
    if (cursor) {
      if (cursor < source.length) parts.push(...splitData(source.slice(cursor), 0, markdown));
      return parts;
    }
  }
  return splitData(source, 0, markdown);
};

export const chatParts = (input: unknown, markdown = false): ChatPart[] => {
  if (isRecord(input)) {
    const key = ["CommandLine", "cmd", "command"].find((key) => typeof input[key] === "string");
    if (key) {
      const script = unquote(input[key] as string);
      if (script.includes("\n")) {
        const rest = Object.fromEntries(Object.entries(input).filter(([name]) => name !== key));
        return [commandBlock(script), ...(Object.keys(rest).length ? [present(rest, 1)] : [])];
      }
    }
  }
  if (typeof input !== "string") return [present(input, 1)];
  const source = input.replace(/<\/?send_user_message_question_reply>\s*/g, "");
  if (!/\x60{3}|~{3}/.test(source)) return linesOfData(source, markdown);
  const parts: ChatPart[] = [];
  const fence = /^ *(\x60{3,}|~{3,})([^\r\n]*)\r?$/gm;
  let cursor = 0;
  for (let m = fence.exec(source); m; m = fence.exec(source)) {
    const lang = m[2].trim().split(/\s+/, 1)[0];
    const close = new RegExp("^ *" + m[1][0] + "{" + m[1].length + ",}[ \\t]*\\r?$", "gm");
    const start = Math.min(fence.lastIndex + 1, source.length);
    close.lastIndex = start;
    const closing = close.exec(source);
    const body = source.slice(start, closing?.index).trimEnd();
    fence.lastIndex = closing ? close.lastIndex : source.length;
    const declared = /^(?:json[cl5]?|ndjson|application\/json)$/i.test(lang);
    // A drawing is laid out by column. Show every character of it.
    if (isDrawing(body)) {
      if (m.index > cursor) parts.push(...linesOfData(source.slice(cursor, m.index), markdown));
      parts.push({ kind: "code", lang, text: body, original: body });
      cursor = fence.lastIndex;
      continue;
    }
    const content = linesOfData(body, false);
    const structured = content.every((part) => typeof part !== "string");
    if (!declared && content.length === 1 && content[0] === body) continue;
    if (m.index > cursor) parts.push(...linesOfData(source.slice(cursor, m.index), markdown));
    if (structured && (declared || !lang)) parts.push(...content);
    else if (declared) {
      const value = parse(body);
      parts.push(value === undefined ? { kind: "note", text: UNREADABLE } : present(value, 1));
    } else parts.push({ kind: "code", lang, text: plainParts(content), original: body });
    cursor = fence.lastIndex;
  }
  if (cursor < source.length) parts.push(...linesOfData(source.slice(cursor), markdown));
  return parts;
};

export const isDrawing = (text: string) => /[\u2500-\u259f]|^\s*\+[-=]{3,}/m.test(text);

export const chatText = (text: string) => plainParts(chatParts(text));

// A patch may contain only one field of a structured document. Keep its
// addition/deletion marker and show the property that changed.
export const chatDiffLine = (line: string) => {
  const field = /^([+ -]?\s*)"((?:[^"\\]|\\.)+)"\s*:\s*(.*?)[,]?\s*$/.exec(line);
  if (!field) return chatText(line);
  const value = parse(field[3]);
  const displayed = value === undefined ? chatText(field[3]) : compact(value, 1);
  return field[1] + label(chatText(field[2])) + "  " + displayed;
};
