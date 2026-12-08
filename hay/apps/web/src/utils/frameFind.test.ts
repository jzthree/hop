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
});
