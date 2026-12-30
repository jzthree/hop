import { describe, expect, it } from "vitest";
import { levelWith, lineAt } from "./paneLink";

const at = (tops: number[], rest: number) => lineAt(tops.length, (i) => tops[i], 1000, rest);

describe("which line the reader is at", () => {
  it("is the last one above the reading mark", () => {
    expect(at([-900, 100, 700], 5000)).toBe(1);
    expect(at([-900, -200, 700], 5000)).toBe(1);
  });
  it("is the first when none has been reached", () => expect(at([600, 900], 5000)).toBe(0));
  it("reaches the last line at the end of the chat", () => expect(at([-900, 100, 950], 0)).toBe(2));
  it("copes with no lines", () => expect(at([], 0)).toBe(0));
});

describe("where a stretch starts in the pane", () => {
  it("is level with its line", () => expect(levelWith(300, 4000, 1000)).toBe(300));
  it("stays in view when the line has scrolled away", () => expect(levelWith(-500, 4000, 1000)).toBe(0));
  it("starts higher when little of a long one would show", () => expect(levelWith(900, 4000, 1000)).toBe(400));
  it("shows a short one whole", () => expect(levelWith(980, 100, 1000)).toBe(900));
});
