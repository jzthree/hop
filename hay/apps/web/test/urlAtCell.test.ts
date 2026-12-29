import { describe, expect, it } from "vitest";
import { oscUrlAtCell, urlAtCell } from "../src/utils/urlAtCell";

const COLS = 42;
const pad = (s: string) => s.padEnd(COLS, " ");
const buf = (rows: Array<[string, boolean?]>) => {
  const lines = rows.map(([text, wrapped]) => ({ text: pad(text), wrapped: !!wrapped }));
  return { get: (r: number) => lines[r] ?? null, length: lines.length };
};

describe("urlAtCell", () => {
  it("finds a URL on one row and trims trailing punctuation", () => {
    const b = buf([["see https://example.com/a/b, then"]]);
    expect(urlAtCell(b.get, b.length, COLS, 0, 10)).toBe("https://example.com/a/b");
    expect(urlAtCell(b.get, b.length, COLS, 0, 2)).toBeNull();
  });

  it("joins rows the terminal soft-wrapped (isWrapped), like the addon does", () => {
    const b = buf([["https://example.com/0123456789012345678901"], ["23456789/tail ok", true]]);
    expect(urlAtCell(b.get, b.length, COLS, 0, 5)).toBe("https://example.com/012345678901234567890123456789/tail");
    expect(urlAtCell(b.get, b.length, COLS, 1, 3)).toBe("https://example.com/012345678901234567890123456789/tail");
  });

  it("joins a HARD break a TUI made at the right edge (Codex): no wrapped flag, continuation indented", () => {
    // Row 0 fills the width; row 1 is positioned by the app with an indent.
    const b = buf([["https://auth.example.com/authorize?client="], ["  abcdef&state=xyz"]]);
    expect(b.get(0)!.text.replace(/\s+$/, "").length).toBe(COLS);
    expect(urlAtCell(b.get, b.length, COLS, 0, 12)).toBe("https://auth.example.com/authorize?client=abcdef&state=xyz");
    // A click on the continuation row resolves to the same URL.
    expect(urlAtCell(b.get, b.length, COLS, 1, 6)).toBe("https://auth.example.com/authorize?client=abcdef&state=xyz");
  });

  it("does not glue an unrelated next row onto a URL that merely ends at the edge", () => {
    const b = buf([["https://example.com/0123456789012345678901"], ["Then the agent continued."]]);
    expect(b.get(0)!.text.replace(/\s+$/, "").length).toBe(COLS);
    expect(urlAtCell(b.get, b.length, COLS, 0, 5)).toBe("https://example.com/0123456789012345678901");
  });

  it("recognizes all rows of a view with a padded hard break and a short /inline tail", () => {
    const first = "  https://hop.example.org/view/s_12345678";
    const second = "  /" + "a".repeat(COLS - 3 - ".html/inli".length) + ".html/inli";
    const b = buf([[first], [second], ["  ne."]]);
    const href = first.trim() + second.trim() + "ne";
    for (const row of [0, 1, 2]) expect(urlAtCell(b.get, b.length, COLS, row, 3)).toBe(href);
  });

  it("keeps a second URL on its own line", () => {
    const href = "https://example.com/0123456789012345678901";
    const b = buf([[href], ["https://hop.example.org/view/s/x/inline"]]);
    expect(urlAtCell(b.get, b.length, COLS, 0, 3)).toBe(href);
  });

  it("does not append the next bullet to a complete view at the edge", () => {
    const href = "https://hop.example.org/view/s/plot/inline";
    const b = buf([[href], ["- another item"]]);
    expect(urlAtCell(b.get, b.length, COLS, 0, 12)).toBe(href);
  });

  it("a long unpunctuated remainder still joins; a short word does not", () => {
    const b = buf([["https://example.com/0123456789012345678901"], ["  abcdefghijklmnop rest"]]);
    expect(urlAtCell(b.get, b.length, COLS, 0, 5)).toBe("https://example.com/0123456789012345678901abcdefghijklmnop");
    const c = buf([["https://example.com/0123456789012345678901"], ["  docs are here"]]);
    expect(urlAtCell(c.get, c.length, COLS, 0, 5)).toBe("https://example.com/0123456789012345678901");
  });

  it("prose glued to the end is not part of the URL", () => {
    const b = buf([["(at https://x.test/v/a.html/inline)\u2014all"]]);
    expect(urlAtCell(b.get, b.length, COLS, 0, 8)).toBe("https://x.test/v/a.html/inline");
    const c = buf([["see https://x.test/a\u3002\u7136\u540e"]]);
    expect(urlAtCell(c.get, c.length, COLS, 0, 8)).toBe("https://x.test/a");
  });

  it("a closing bracket stays when the URL opened it", () => {
    const b = buf([["https://x.test/Foo_(bar)."]]);
    expect(urlAtCell(b.get, b.length, COLS, 0, 5)).toBe("https://x.test/Foo_(bar)");
    const c = buf([["(https://x.test/Foo_(bar))"]]);
    expect(urlAtCell(c.get, c.length, COLS, 0, 5)).toBe("https://x.test/Foo_(bar)");
  });

  it("returns null with no URL under the cell", () => {
    const b = buf([["nothing here"]]);
    expect(urlAtCell(b.get, b.length, COLS, 0, 3)).toBeNull();
  });
});

describe("oscUrlAtCell — the OSC 8 target under a title (Codex's markdown links)", () => {
  const fakeTerm = (urlId: number | undefined, uri: string | undefined) => ({
    buffer: { active: { getLine: (r: number) => (r === 3 ? { getCell: (c: number) => (c === 5 ? { extended: { urlId } } : {}) } : undefined) } },
    _core: { _oscLinkService: { getLinkData: (id: number) => (id === 7 ? { uri } : undefined) } }
  });
  it("resolves the link's URL from the cell's link id", () => {
    expect(oscUrlAtCell(fakeTerm(7, "https://hop.zhoulab.io/view/s_1/plan.html/inline"), 3, 5)).toBe("https://hop.zhoulab.io/view/s_1/plan.html/inline");
  });
  it("nothing for a plain cell, another row, a non-http target, or an xterm without the internals", () => {
    expect(oscUrlAtCell(fakeTerm(7, "https://x.test/"), 3, 6)).toBeNull();
    expect(oscUrlAtCell(fakeTerm(7, "https://x.test/"), 2, 5)).toBeNull();
    expect(oscUrlAtCell(fakeTerm(undefined, "https://x.test/"), 3, 5)).toBeNull();
    expect(oscUrlAtCell(fakeTerm(7, "file:///etc/hosts"), 3, 5)).toBeNull();
    expect(oscUrlAtCell({ buffer: { active: { getLine: () => ({ getCell: () => ({ extended: { urlId: 7 } }) }) } } }, 3, 5)).toBeNull();
  });
});
