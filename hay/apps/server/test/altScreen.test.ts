// A full-screen program started after the terminal got shorter, which then
// gets taller: each row must stay its own (see hay-shared's altScreen.ts).
import { beforeAll, describe, expect, it } from "vitest";
import { createScreenGrid, loadScreenGridDeps } from "../src/screenGrid";

beforeAll(async () => { expect(await loadScreenGridDeps()).toBe(true); });

const plain = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

describe("the alternate screen after a resize while it was not in use", () => {
  it("does not repeat a write in other rows", async () => {
    const grid = createScreenGrid(70, 70)!;
    grid.resize(70, 42);
    // Full screen, scrolled past its last row, the cursor near the top.
    grid.write("\x1b[?1049h" + "\n".repeat(80) + "\x1b[4;1H");
    grid.write("x");
    grid.resize(155, 53);
    // The program redraws, scrolls a little, and writes one row.
    grid.write("\x1b[H\x1b[2J\x1b[30S\x1b[H\x1b[2J\x1b[20;1HONLY ONCE");
    const data = await new Promise<string | null>((r) => grid.serialize(r, 0));
    grid.dispose();
    expect(plain(data ?? "").split("ONLY ONCE").length - 1).toBe(1);
  });
});
