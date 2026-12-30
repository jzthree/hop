import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QUIET_MS, READING_MS, watchPageUpdate } from "../src/utils/pageUpdate";

const loaded = "https://hop.example/assets/index-old1.js";
let page = "index-old1.js", stop = () => {};
beforeEach(() => {
  vi.useFakeTimers();
  page = "index-old1.js";
  vi.stubGlobal("fetch", vi.fn(async () => new Response(`<script src="/assets/${page}"></script>`)));
});
afterEach(() => { stop(); document.body.innerHTML = ""; vi.useRealTimers(); vi.unstubAllGlobals(); });
const start = () => { const reload = vi.fn(); const w = watchPageUpdate({ loaded, reload }); stop = w.stop; return { reload, w }; };

it("a page that is watched but left alone takes an update within half a minute of hop coming back", async () => {
  const { reload, w } = start();
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(reload).not.toHaveBeenCalled();
  page = "index-new2.js";
  window.dispatchEvent(new Event("keydown"));
  w.check();
  await vi.advanceTimersByTimeAsync(QUIET_MS - 6000);
  expect(reload).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(12_000);
  expect(reload).toHaveBeenCalledTimes(1);
});

it.each([
  ["words not sent", "<textarea>half a thought</textarea>"],
  ["an open view", "<iframe></iframe>"],
  ["a dialog", '<div role="dialog"></div>']
])("%s holds the update until long after", async (_name, html) => {
  document.body.innerHTML = html;
  page = "index-new2.js";
  const { reload, w } = start();
  w.check();
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(reload).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(READING_MS);
  expect(reload).toHaveBeenCalledTimes(1);
});

it("a terminal's own hidden input, and Chat at its newest message, hold nothing; Chat scrolled up does", async () => {
  document.body.innerHTML = '<div class="xterm"><textarea>ls</textarea></div><div class="chat-feed"></div>';
  const feed = document.querySelector(".chat-feed")!;
  Object.defineProperty(feed, "scrollHeight", { value: 900, configurable: true });
  page = "index-new2.js";
  const { reload, w } = start();
  w.check();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reload).not.toHaveBeenCalled();
  Object.defineProperty(feed, "scrollHeight", { value: 0 });
  await vi.advanceTimersByTimeAsync(6000);
  expect(reload).toHaveBeenCalledTimes(1);
});
