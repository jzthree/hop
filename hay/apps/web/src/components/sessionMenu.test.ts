import { afterEach, describe, expect, it } from "vitest";
import { sessionMenuItems } from "./sessionMenu";
import { inMacApp, newPlace } from "../utils/nativeApp";

// hop's Mac app opens a hop page asked for "a new tab" in a new hop window:
// there are no tabs there to name.
const deps = {
  ctx: { notice: () => {}, refresh: () => {} },
  folders: [],
  homes: { claude: [], codex: [] },
  isCurrent: () => false,
  onOpen: () => {},
  onStartRename: () => {}
};
const labels = () => sessionMenuItems({ name: "s1", displayName: "s1", type: "terminal" } as never, deps as never)
  .map((i) => ("label" in i ? i.label : null)).filter(Boolean);

describe("opening a session elsewhere", () => {
  afterEach(() => { delete (window as { hopNative?: unknown }).hopNative; });

  it("is a new tab in a browser", () => {
    expect(inMacApp()).toBe(false);
    expect(newPlace()).toBe("new tab");
    expect(labels()).toContain("Open in new tab");
  });

  it("is a new window in the Mac app", () => {
    (window as { hopNative?: unknown }).hopNative = { platform: "mac", version: "1" };
    expect(inMacApp()).toBe(true);
    expect(labels()).toContain("Open in new window");
    expect(labels()).not.toContain("Open in new tab");
  });
});

describe("the account a session runs as", () => {
  const home = (dir: string, label: string, isDefault = false) => ({ dir, label, isDefault, login: { loggedIn: true } });
  const menu = (agent: string) => sessionMenuItems(
    { name: "s1", displayName: "s1", type: "terminal", agent, agentHome: home("/h/.gemini", "default", true) } as never,
    { ...deps, homes: { claude: [], codex: [], antigravity: [home("/h/.gemini", "default", true), home("/h/.gemini_b", "b")] } } as never);
  it("is offered for an Antigravity session with more than one account", () => {
    const item = menu("antigravity").find((i) => "label" in i && String(i.label).startsWith("Account:"));
    expect(item && "items" in item ? item.items?.length : 0).toBe(2);
  });
});
