import { describe, expect, it } from "vitest";
import { canGo, emptyTrail, noteAddress } from "./frameHistory";

describe("a framed page's own back and forward", () => {
  it("notes each new place and steps along them", () => {
    let t = emptyTrail();
    for (const h of ["/a", "/a#one", "/b"]) t = noteAddress(t, h);
    expect(t).toEqual({ list: ["/a", "/a#one", "/b"], at: 2 });
    expect(canGo(t, -1)).toBe(true);
    expect(canGo(t, 1)).toBe(false);
    // Back (hop's button or the browser's) lands on the one before: a step, not a new place.
    t = noteAddress(t, "/a#one");
    expect(t.at).toBe(1);
    expect(canGo(t, 1)).toBe(true);
    t = noteAddress(t, "/b");
    expect(t).toEqual({ list: ["/a", "/a#one", "/b"], at: 2 });
  });
  it("a new place after going back drops what was ahead", () => {
    let t = emptyTrail();
    for (const h of ["/a", "/b", "/c"]) t = noteAddress(t, h);
    t = noteAddress(noteAddress(t, "/b"), "/d");
    expect(t).toEqual({ list: ["/a", "/b", "/d"], at: 2 });
  });
  it("a reload, a blank frame and an address swapped in place add nothing", () => {
    let t = noteAddress(noteAddress(emptyTrail(), "/a"), "/b");
    expect(noteAddress(t, "/b")).toBe(t);
    expect(noteAddress(t, "about:blank")).toBe(t);
    t = noteAddress(t, "/b?x=1", true);
    expect(t).toEqual({ list: ["/a", "/b?x=1"], at: 1 });
    expect(canGo(emptyTrail(), -1) || canGo(emptyTrail(), 1)).toBe(false);
  });
});
