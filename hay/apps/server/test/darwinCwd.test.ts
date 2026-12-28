import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { watchDarwinCwd } from "../src/darwinCwd";

vi.mock("node:child_process", () => ({ execFile: vi.fn() }));

type Reply = (e: { code: number; killed?: boolean } | null, out: string) => void;
const reply = (i: number) => vi.mocked(execFile).mock.calls[i][3] as unknown as Reply;
const record = (pid: number, path: string) => "p" + pid + "\0\nfcwd\0n" + path + "\0\n";
const stops: (() => void)[] = [];
function watch(pid: number) {
  const w = { current: pid, update: vi.fn() };
  const stop = watchDarwinCwd(15000, { pid: () => w.current, update: w.update });
  stops.push(stop);
  return Object.assign(w, { stop });
}

beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); });
afterEach(() => { for (const stop of stops.splice(0)) stop(); vi.useRealTimers(); });

it("batches PIDs and maps replies by PID, including partial success and paths with spaces", () => {
  const a = watch(11), b = watch(22), gone = watch(33), inactive = watch(0);
  vi.advanceTimersByTime(3000);
  expect(execFile).toHaveBeenCalledTimes(1);
  expect(vi.mocked(execFile).mock.calls[0][1]).toEqual(["-a", "-p", "11,22,33", "-d", "cwd", "-F0pn"]);
  reply(0)({ code: 1 }, record(22, "/a b") + record(11, "/c") + record(999, "/other"));
  expect(a.update).toHaveBeenCalledWith("/c");
  expect(b.update).toHaveBeenCalledWith("/a b");
  expect(gone.update).not.toHaveBeenCalled();
  expect(inactive.update).not.toHaveBeenCalled();
});

it("discards closed, replaced and now OSC 7 rooms, with no lingering timers", () => {
  const a = watch(11), b = watch(22), c = watch(33);
  vi.advanceTimersByTime(3000);
  a.stop(); b.current = 44; c.current = 0;
  reply(0)(null, record(11, "/old") + record(22, "/old") + record(33, "/old"));
  for (const w of [a, b, c]) expect(w.update).not.toHaveBeenCalled();
  vi.advanceTimersByTime(15000);
  expect(vi.mocked(execFile).mock.calls[1][1]).toContain("44");
  reply(1)(null, record(44, "/new"));
  expect(b.update).toHaveBeenCalledWith("/new");
  b.stop(); c.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it("skips empty and overlapping polls, drops timed-out output and recovers", () => {
  const a = watch(0);
  vi.advanceTimersByTime(3000);
  expect(execFile).not.toHaveBeenCalled();
  a.current = 11;
  vi.advanceTimersByTime(45000);
  expect(execFile).toHaveBeenCalledTimes(1);
  reply(0)({ code: 1, killed: true }, record(11, "/old"));
  expect(a.update).not.toHaveBeenCalled();
  vi.advanceTimersByTime(15000);
  reply(1)(null, record(11, "/ok"));
  expect(a.update).toHaveBeenCalledWith("/ok");
});
