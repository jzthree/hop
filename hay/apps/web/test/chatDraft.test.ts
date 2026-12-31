import { beforeEach, describe, expect, it, vi } from "vitest";
import { adoptDraft, carryDraft } from "../src/utils/chatDraft";

const key = "hop_chat_draft:s_demo";
const answer = (body: object, ok = true) => {
  const fetchMock = vi.fn().mockResolvedValue({ ok, json: async () => body });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

describe("The unsent message, between Terminal and Chat", () => {
  beforeEach(() => sessionStorage.clear());

  it("comes to Chat, ahead of anything already written there", async () => {
    sessionStorage.setItem(key, "and this");
    answer({ status: "moved", text: "first this" });
    await carryDraft("s_demo", "chat");
    expect(sessionStorage.getItem(key)).toBe("first this\nand this");
  });

  it("goes to the terminal once", async () => {
    sessionStorage.setItem(key, "half a thought");
    const fetchMock = answer({ status: "moved" });
    await carryDraft("s_demo", "terminal");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ name: "s_demo", op: "put", text: "half a thought" });
    expect(sessionStorage.getItem(key)).toBeNull();
  });

  it("is found again when it was filed under the session's name", () => {
    sessionStorage.setItem("hop_chat_draft:garden", "half a thought");
    sessionStorage.setItem(key, "and more");
    adoptDraft(["garden", "s_demo", null], "s_demo");
    expect(sessionStorage.getItem(key)).toBe("half a thought\nand more");
    expect(sessionStorage.getItem("hop_chat_draft:garden")).toBeNull();
    adoptDraft(["garden"], "s_demo");
    expect(sessionStorage.getItem(key)).toBe("half a thought\nand more");
  });

  it("stays when it can't be moved", async () => {
    sessionStorage.setItem(key, "half a thought");
    answer({ status: "left" });
    await carryDraft("s_demo", "terminal");
    expect(sessionStorage.getItem(key)).toBe("half a thought");
    answer({ error: "no" }, false);
    await carryDraft("s_demo", "terminal");
    expect(sessionStorage.getItem(key)).toBe("half a thought");
  });
});
