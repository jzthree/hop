import { describe, expect, it } from "vitest";
import { RoomManager, isDarkHex } from "../src/rooms";
import type { PtyFactory } from "../src/pty";

class FakePty {
  written: string[] = [];
  private handlers: Array<(data: string) => void> = [];
  onData(handler: (data: string) => void) { this.handlers.push(handler); }
  onExit() {}
  emit(data: string) { for (const h of this.handlers) h(data); }
  write(d: string) { this.written.push(d); }
  resize() {}
  kill() {}
}

const roomWith = () => {
  const pty = new FakePty();
  const manager = new RoomManager((() => pty) as unknown as PtyFactory);
  const room = manager.getRoom(`scheme-${Math.random()}`, { cols: 80, rows: 24 }, "/tmp");
  return { pty, room };
};
const notices = (pty: FakePty) => pty.written.join("").match(/\x1b\[\?997;[12]n/g) || [];

describe("a theme switch reaches the app (DEC mode 2031)", () => {
  it("dark and light are told apart by luminance", () => {
    expect(isDarkHex("0d1117")).toBe(true);
    expect(isDarkHex("ffffff")).toBe(false);
    expect(isDarkHex("fdf6e3")).toBe(false);
  });

  it("an app that asked hears of a flip between dark and light, once each way", () => {
    const { pty, room } = roomWith();
    room.setClientColors("0d1117", "e6edf3");
    pty.emit("\x1b[?2031h");
    room.setClientColors("ffffff", "1f2328");
    expect(notices(pty)).toEqual(["\x1b[?997;2n"]);
    room.setClientColors("f6f8fa", "1f2328"); // still light: nothing
    expect(notices(pty)).toEqual(["\x1b[?997;2n"]);
    room.setClientColors("0d1117", "e6edf3");
    expect(notices(pty)).toEqual(["\x1b[?997;2n", "\x1b[?997;1n"]);
  });

  it("an app that did not ask (or stopped asking) hears nothing", () => {
    const { pty, room } = roomWith();
    room.setClientColors("0d1117");
    room.setClientColors("ffffff");
    expect(notices(pty)).toEqual([]);
    pty.emit("\x1b[?2031h\x1b[?2031l");
    room.setClientColors("0d1117");
    expect(notices(pty)).toEqual([]);
  });

  it("its question, dark or light, is answered with the viewer's", () => {
    const { pty, room } = roomWith();
    room.setClientColors("ffffff");
    pty.emit("\x1b[?996n");
    expect(notices(pty)).toEqual(["\x1b[?997;2n"]);
  });
});
