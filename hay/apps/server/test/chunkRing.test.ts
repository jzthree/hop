import { describe, expect, it } from "vitest";
import { ChunkRing } from "../src/chunkRing";

describe("ChunkRing", () => {
  it("holds the end of the stream, with offsets that match it", () => {
    let seed = 11;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (const max of [1, 7, 500, 5000]) {
      const ring = new ChunkRing(max);
      let all = "";
      for (let i = 0; i < 6000; i++) {
        const chunk = rnd(300) === 0 ? "y".repeat(rnd(max * 3)) : String(i).slice(-1 - rnd(3));
        ring.push(chunk);
        all += chunk;
        expect(ring.dropped + ring.size).toBe(all.length);
        expect(ring.size).toBeGreaterThanOrEqual(Math.min(max, all.length));
        if (i % 97 === 0) {
          for (const n of [0, 1, rnd(max + 1), max, ring.size, max * 4]) {
            expect(ring.tail(n)).toBe(n === 0 ? "" : all.slice(all.length - Math.min(n, ring.size)));
          }
        }
      }
    }
  });

  it("stays quick when full of tiny chunks", () => {
    const ring = new ChunkRing(400_000);
    for (let i = 0; i < 400_000; i++) ring.push("x");
    const t = performance.now();
    for (let i = 0; i < 100_000; i++) ring.push("x");
    expect(performance.now() - t).toBeLessThan(500); // shift(): several seconds
  });
});
