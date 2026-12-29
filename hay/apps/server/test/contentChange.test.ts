import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContentChange, printsText, RESIZE_QUIET_MS, type ScreenText } from "../src/contentChange";
import { createScreenGrid, loadScreenGridDeps } from "../src/screenGrid";

const START = 1_000_000;
const setup = (screen: ScreenText | null, startedAt = 0) => {
  const state = { screen };
  const content = new ContentChange((cb) => cb(state.screen), Date.now, startedAt);
  return { state, content };
};
const full = (text: string): ScreenText => ({ text, fullScreen: true });

describe("when the content of a terminal changed", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(START); });
  afterEach(() => vi.useRealTimers());

  it("a cursor put back with no text is not a change", () => {
    const { content } = setup(null);
    const idleFrame = "\x1b[?2026h\x1b[39m\x1b[49m\x1b[0m\x1b[47;3H\x1b[?25h\x1b[?2026l";
    expect(printsText(idleFrame)).toBe(false);
    expect(printsText("\x1b]0;⠇ a title\x07")).toBe(false);
    content.output(idleFrame);
    vi.advanceTimersByTime(60_000);
    expect(content.changedAt).toBe(0);
  });

  it("new words are; the same words again, a spinner or a counter are not", () => {
    const { state, content } = setup(full("one"));
    content.output("one");
    vi.advanceTimersByTime(3_000);
    expect(content.changedAt).toBe(START);
    content.output("one");
    vi.advanceTimersByTime(3_000);
    state.screen = full("⠋ one 42% (1:07)");
    content.output("42");
    vi.advanceTimersByTime(3_000);
    expect(content.changedAt).toBe(START);
    state.screen = full("one two");
    content.output("two");
    vi.advanceTimersByTime(3_000);
    expect(content.changedAt).toBe(START + 9_000);
    // A notice that comes and goes: the second time it is nothing new.
    state.screen = full("one");
    content.output("one");
    vi.advanceTimersByTime(3_000);
    expect(content.changedAt).toBe(START + 9_000);
  });

  it("numbers count in a plain shell", () => {
    const { state, content } = setup({ text: "step 1", fullScreen: false });
    content.output("step 1");
    vi.advanceTimersByTime(3_000);
    state.screen = { text: "step 2", fullScreen: false };
    content.output("step 2");
    vi.advanceTimersByTime(3_000);
    expect(content.changedAt).toBe(START + 3_000);
  });

  it("the same words laid out again after a resize are not a change, what follows is", () => {
    const { state, content } = setup(full("a long line"));
    content.baseline();
    vi.advanceTimersByTime(RESIZE_QUIET_MS + 3_000);
    content.resized();
    state.screen = full("a long l…");
    content.output("a long l…");
    vi.advanceTimersByTime(RESIZE_QUIET_MS + 3_000);
    expect(content.changedAt).toBe(0);
    const at = Date.now();
    state.screen = full("done");
    content.output("done");
    vi.advanceTimersByTime(3_000);
    expect(content.changedAt).toBe(at);
  });

  it("with no screen to read, a relayout stays passed over", () => {
    const { content } = setup(null);
    content.resized();
    content.output("words");
    vi.advanceTimersByTime(RESIZE_QUIET_MS + 10_000);
    expect(content.changedAt).toBe(0);
  });
});

it("the grid tells the words on its screen and whether it is full-screen", async () => {
  await loadScreenGridDeps();
  const grid = createScreenGrid(20, 3)!;
  const read = () => new Promise((r) => grid.screenText!(r));
  grid.write("a\r\nb\r\nc\r\nd");
  expect(await read()).toEqual({ text: "b\nc\nd", fullScreen: false });
  grid.write("\x1b[?1049h\x1b[H\x1b[31mhello\x1b[0m");
  expect(await read()).toEqual({ text: "hello\n\n", fullScreen: true });
  grid.dispose();
});
