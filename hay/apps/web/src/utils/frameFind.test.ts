import { describe, expect, it } from "vitest";
import { findPattern, findRanges } from "./frameFind";

const page = (html: string): Document => {
  const doc = document.implementation.createHTMLDocument("t");
  doc.body.innerHTML = html;
  return doc;
};

describe("find in a framed page", () => {
  it("reads the query literally, case ignored, any white space for a space", () => {
    expect(findPattern("  ")).toBeNull();
    expect("a.b a+b".match(findPattern("a.b")!)).toEqual(["a.b"]);
    expect("Peak   width\nPEAK\twidth".match(findPattern("peak width")!)).toHaveLength(2);
  });
  it("finds matches in reading order, across elements, and never in a script or style", () => {
    const doc = page("<h1>Splice <b>site</b> map</h1><p>the splice\n  site, again</p><script>var x = 'splice site';</script><style>.splice site{}</style>");
    const ranges = findRanges(doc, "splice site");
    expect(ranges.map((r) => r.toString().replace(/\s+/g, " "))).toEqual(["Splice site", "splice site"]);
    expect(ranges[0].startContainer.parentElement?.tagName).toBe("H1");
    expect(ranges[0].endContainer.parentElement?.tagName).toBe("B");
    expect(findRanges(doc, "absent")).toEqual([]);
    expect(findRanges(doc, "")).toEqual([]);
  });

  it("matches the spaces in a Chat table row or line break without matching copy controls", () => {
    const doc = page("<p>outside</p><article><p>First<br>run</p><table><tr><td>Warm <b>start</b></td><td>124 ms</td><td>72 ms</td></tr></table><button><span>Copy table</span></button></article>");
    const root = doc.querySelector("article")!;
    const hits = findRanges(doc, "Warm start 124 ms", root);
    expect(hits).toHaveLength(1);
    expect(hits[0].startContainer.parentElement).toBe(root.querySelector("td"));
    expect(hits[0].endContainer.parentElement).toBe(root.querySelector("td:nth-child(2)"));
    expect(findRanges(doc, "first run", root)).toHaveLength(1);
    expect(findRanges(doc, "start124", root)).toEqual([]);
    expect(findRanges(doc, "copy", root)).toEqual([]);
    expect(findRanges(doc, "outside", root)).toEqual([]);
  });
});
