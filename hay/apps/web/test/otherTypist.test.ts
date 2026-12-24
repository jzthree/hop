import { describe, expect, it } from "vitest";
import { hasActiveOtherTypist, STALE_TYPING_MS } from "../src/utils/otherTypist";

// Responsiveness guarantee: local echo is what makes keystrokes feel instant,
// and it must NOT be silently disabled by a stale/ghost "typing" flag. A peer
// that dropped mid-type (crashed tab, evicted-but-lingering ghost) leaves
// typing=true; if that turned echo off, every keystroke would wait a full
// round-trip and typing would lag. These pin the ghost-resilience so a future
// change can't regress it.
describe("type-ahead: active-typist gate", () => {
  const NOW = 1_000_000;
  const seen = (entries: Array<[string, number]>) => new Map(entries);

  it("a peer typing RIGHT NOW suppresses local echo (correct)", () => {
    const clients = [{ id: "me" }, { id: "peer", typing: true }];
    const lastSeen = seen([["peer", NOW - 500]]); // seen typing half a second ago
    expect(hasActiveOtherTypist(clients, "me", lastSeen, NOW)).toBe(true);
  });

  it("a GHOST whose typing flag went stale does NOT suppress echo", () => {
    const clients = [{ id: "me" }, { id: "ghost", typing: true }];
    // Its flag is still true, but we have not seen it typing for a long time.
    const lastSeen = seen([["ghost", NOW - (STALE_TYPING_MS + 5000)]]);
    expect(hasActiveOtherTypist(clients, "me", lastSeen, NOW)).toBe(false);
  });

  it("a peer never seen typing (no timestamp) does not suppress echo", () => {
    const clients = [{ id: "me" }, { id: "peer", typing: true }];
    expect(hasActiveOtherTypist(clients, "me", new Map(), NOW)).toBe(false);
  });

  it("my own typing never suppresses my echo", () => {
    const clients = [{ id: "me", typing: true }];
    const lastSeen = seen([["me", NOW]]);
    expect(hasActiveOtherTypist(clients, "me", lastSeen, NOW)).toBe(false);
  });

  it("no peers typing → echo stays on", () => {
    const clients = [{ id: "me" }, { id: "peer", typing: false }];
    expect(hasActiveOtherTypist(clients, "me", seen([["peer", NOW]]), NOW)).toBe(false);
  });
});
