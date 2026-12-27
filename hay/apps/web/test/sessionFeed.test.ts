import { describe, expect, it } from "vitest";
import { createSessionFeed, sameItems } from "../src/utils/sessionFeed";
// @ts-expect-error the daemon's own module, plain JavaScript
import listDelta from "../../../../lib/list-delta.js";
const { createListDelta } = listDelta;

const server = () => {
  let ask = createListDelta({ keyOf: (s: any) => s.name });
  const state = { list: [{ name: "a", n: 1 }, { name: "b", n: 1 }] as any[], calls: 0, restart() { ask = createListDelta({ keyOf: (s: any) => s.name }); } };
  const answer = (url: string) => {
    state.calls++;
    const d = ask(state.list, new URL(url, "http://x").searchParams.get("have"));
    return JSON.parse(`{"rev":"${d.rev}",${d.since ? `"since":"${d.since}",` : ""}${d.keys ? `"keys":${d.keys},` : ""}"sessions":${d.items},"active":["a"]}`);
  };
  return { state, answer };
};

describe("the session feed", () => {
  it("keeps every unchanged session the same object, through changes, moves and a daemon restart", async () => {
    const { state, answer } = server();
    const feed = createSessionFeed(async (u) => answer(u));
    const one = await feed.load();
    expect(one.active).toEqual(["a"]);
    state.list = [{ name: "c" }, { name: "b", n: 2 }, { name: "a", n: 1 }];
    const two = await feed.load();
    expect(two.sessions).toEqual(state.list);
    expect(two.sessions[2]).toBe(one.sessions[0]);
    state.restart();
    const three = await feed.load();
    expect(sameItems(two.sessions, three.sessions)).toBe(two.sessions);
    state.list = [{ name: "a", n: 1 }];
    expect((await feed.load()).sessions).toEqual(state.list);
  });

  it("an answer that arrives late never undoes a newer one", async () => {
    const { state, answer } = server();
    let hold: Promise<void> | null = null;
    const feed = createSessionFeed(async (u) => { const a = answer(u); if (hold) await hold; return a; });
    await feed.load();
    let release = () => {};
    state.list[0] = { name: "a", n: 2 };
    hold = new Promise((r) => { release = r; });
    const slow = feed.load();
    hold = null;
    state.list[0] = { name: "a", n: 3 };
    await feed.load();
    release();
    expect((await slow).sessions[0]).toEqual({ name: "a", n: 3 });
  });

  it("reads a daemon that sends whole lists as before", async () => {
    const feed = createSessionFeed(async () => ({ sessions: [{ name: "a" }] }));
    expect((await feed.load()).sessions).toEqual([{ name: "a" }]);
  });
});
