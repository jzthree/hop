// What a reader looks for first in a reply: how it opens, and whether it
// ends by asking them something.
export type ReplyParts = { before: string; ask: string; after: string };

/** Split off the closing question, if one of the last paragraphs is one. */
export const replyParts = (markdown: string): ReplyParts => {
  const whole = { before: markdown, ask: "", after: "" };
  const blocks: { text: string; at: number }[] = [];
  for (const m of markdown.matchAll(/[^\n](?:.|\n(?!\s*\n))*/g)) blocks.push({ text: m[0], at: m.index });
  // The question itself, or a bold question with a sentence of context after it.
  const asks = (text: string) => (/\?[*_"”’')\]]*\s*$/.test(text) || /\?\*\*/.test(text)) &&
    !/^\s*(?:>|\||#|\x60{3}|~{3})|^\s{2,}/.test(text);
  let end = blocks.length - 1;
  while (end >= Math.max(0, blocks.length - 3) && !asks(blocks[end].text)) end--;
  if (end < 0 || end < blocks.length - 3) return whole;
  let start = end;
  while (start > 0 && asks(blocks[start - 1].text)) start--;
  const from = blocks[start].at, to = blocks[end].at + blocks[end].text.length;
  // Inside a code sample a line ending in ? asks nobody anything.
  if ((markdown.slice(0, from).match(/^ *(?:\x60{3}|~{3})/gm)?.length ?? 0) % 2) return whole;
  return { before: markdown.slice(0, from), ask: markdown.slice(from, to), after: markdown.slice(to) };
};

/** A short opening paragraph can carry the answer; a long one is just text. */
export const opensBriefly = (markdown: string): boolean => {
  const first = markdown.trim().split(/\n\s*\n/, 1)[0];
  return first.length <= 280 && !/^(?:[#>|]|[-*+] |\d+[.)] |\x60{3}|~{3}| )/.test(first);
};

/** More than one paragraph: worth folding. */
export const hasMore = (markdown: string): boolean => /\n\s*\n/.test(markdown.trim());
