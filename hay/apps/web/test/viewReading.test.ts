import { afterEach, describe, expect, it } from "vitest";
import { shownPct } from "../src/utils/viewReading";

const sized = (el: Element, o: Record<string, number>) => { for (const [k, v] of Object.entries(o)) Object.defineProperty(el, k, { value: v, configurable: true }); };
const box = (html: string) => { const d = document.createElement("div"); d.innerHTML = html; document.body.appendChild(d); return d; };
afterEach(() => { document.body.innerHTML = ""; });

describe("how far down a view was shown", () => {
  it("a picture is whole at once; nothing open is not known", () => {
    expect(shownPct(box("<img>"))).toBe(100);
    expect(shownPct(null)).toBeNull();
  });
  it("a PDF by its own scroller, none until its pages are drawn", () => {
    const d = box('<div class="pdf-scroll"></div>');
    expect(shownPct(d)).toBe(0);
    const s = d.firstElementChild!;
    s.appendChild(document.createElement("canvas"));
    sized(s, { scrollHeight: 2000, clientHeight: 500, scrollTop: 500 });
    expect(shownPct(d)).toBe(50);
  });
  it("a page by its scrolling; short enough to fit, all of it; another site's, not known", () => {
    const frame = (doc: unknown, innerHeight = 400) => { const d = box("<iframe></iframe>"), f = d.firstElementChild!; Object.defineProperty(f, "contentDocument", { value: doc }); Object.defineProperty(f, "contentWindow", { value: { innerHeight } }); return d; };
    const page = (scrollHeight: number, scrollTop: number) => ({ readyState: "complete", location: { href: "http://x/view" }, scrollingElement: { scrollHeight, scrollTop } });
    expect(shownPct(frame(page(300, 0)))).toBe(100);
    expect(shownPct(frame(page(4000, 600)))).toBe(25);
    expect(shownPct(frame({ ...page(300, 0), readyState: "loading" }))).toBe(0);
    expect(shownPct(frame(null))).toBeNull();
  });
});
