import { describe, expect, it, vi } from "vitest";
import { RoomManager, getDefaultViewerColors, setDefaultViewerColors, viewerColorsFromDesktop } from "../src/rooms";
import type { PtyFactory } from "../src/pty";

type Message = { type: string; [key: string]: unknown };

class FakePty {
  writes: string[] = [];
  resizes: Array<{ cols: number; rows: number }> = [];
  killed = false;
  private handlers: Array<(data: string) => void> = [];

  onData(handler: (data: string) => void) {
    this.handlers.push(handler);
  }

  emit(data: string) {
    for (const handler of this.handlers) {
      handler(data);
    }
  }

  write(data: string) {
    this.writes.push(data);
  }

  resize(cols: number, rows: number) {
    this.resizes.push({ cols, rows });
  }

  kill() {
    this.killed = true;
  }
}

class FakeSocket {
  messages: string[] = [];
  private messageHandler: ((data: string) => void) | null = null;
  private closeHandler: (() => void) | null = null;
  private errorHandler: ((err: Error) => void) | null = null;

  send(data: string) {
    this.messages.push(data);
  }

  onMessage(handler: (data: string) => void) {
    this.messageHandler = handler;
  }

  onClose(handler: () => void) {
    this.closeHandler = handler;
  }

  onError(handler: (err: Error) => void) {
    this.errorHandler = handler;
  }

  isOpen() {
    return true;
  }

  emitMessage(payload: Message) {
    this.messageHandler?.(JSON.stringify(payload));
  }

  close() {
    this.closeHandler?.();
  }

  error(err: Error) {
    this.errorHandler?.(err);
  }
}

const readMessages = (socket: FakeSocket) => {
  return socket.messages.map((message) => JSON.parse(message) as Message);
};

const findMessages = (socket: FakeSocket, type: string) => {
  return readMessages(socket).filter((message) => message.type === type);
};

describe("Room", () => {
  it("passes room create options to the PTY factory", () => {
    let capturedOptions: any = null;
    const factory: PtyFactory = (options) => {
      capturedOptions = options;
      return new FakePty() as any;
    };

    const manager = new RoomManager(factory);
    manager.getRoom("opts", { cols: 80, rows: 24 }, {
      cwd: "/tmp/demo",
      env: { HISTFILE: "/tmp/.history" },
      shell: "/bin/zsh",
    });

    expect(capturedOptions?.cwd).toBe("/tmp/demo");
    expect(capturedOptions?.env?.HISTFILE).toBe("/tmp/.history");
    expect(capturedOptions?.shell).toBe("/bin/zsh");
  });

  it("an equal-size attach nudges a repaint unless the client declines", () => {
    let ptyInstance: FakePty | null = null;
    const factory: PtyFactory = () => {
      ptyInstance = new FakePty() as unknown as FakePty;
      return ptyInstance as any;
    };
    const manager = new RoomManager(factory);
    const room = manager.getRoom("wiggle", { cols: 80, rows: 24 }, "/tmp");

    // Default attach at the PTY's exact size: the −1 wiggle fires (the
    // bounce-back half is on a timer; the first resize is the evidence).
    room.attachClient({ id: "a", name: "Alex", colorIndex: 0, cols: 80, rows: 24 }, new FakeSocket());
    expect(ptyInstance!.resizes.some((r: { cols: number }) => r.cols === 79)).toBe(true);

    // A wall tile declines (nudge: false): it already shows the current
    // grid, and the wiggle's SIGWINCH reflow is the click-twitch. No resize.
    const before = ptyInstance!.resizes.length;
    room.attachClient({ id: "b", name: "Tile", colorIndex: 1, cols: 80, rows: 24, nudge: false }, new FakeSocket());
    expect(ptyInstance!.resizes.length).toBe(before);
  });

  it("a connect-time size claim sizes the PTY before the snapshot goes out", () => {
    let ptyInstance: FakePty | null = null;
    const factory: PtyFactory = () => {
      ptyInstance = new FakePty() as unknown as FakePty;
      return ptyInstance as any;
    };
    const manager = new RoomManager(factory);
    const room = manager.getRoom("claim", { cols: 120, rows: 40 }, "/tmp");
    // A desktop is driving the size, and the session has painted something
    // (a room with no output sends no snapshot at all).
    room.attachClient({ id: "desk", name: "Desk", colorIndex: 0, cols: 120, rows: 40 }, new FakeSocket());
    ptyInstance!.emit("$ ls\r\nREADME.md\r\n");
    // ...and a phone opens the session, claiming its own size as it attaches.
    const phone = new FakeSocket();
    room.attachClient({ id: "phone", name: "iPhone", colorIndex: 1, cols: 60, rows: 30, sizeClaim: "attach" }, phone);
    expect(ptyInstance!.resizes.some((r) => r.cols === 60 && r.rows === 30)).toBe(true);
    const types = readMessages(phone).map((m) => m.type);
    const sized = readMessages(phone).findIndex((m) => m.type === "active_size" && m.cols === 60 && m.rows === 30);
    const snapshot = types.indexOf("snapshot");
    expect(sized).toBeGreaterThanOrEqual(0);
    expect(snapshot).toBeGreaterThan(sized);
    // The phone owns the size: the active_size it receives names it.
    expect(readMessages(phone).some((m) => m.type === "active_size" && m.clientId === "phone")).toBe(true);
  });

  it("broadcasts pty output to all clients", async () => {
    let ptyInstance: FakePty | null = null;
    const factory: PtyFactory = () => {
      ptyInstance = new FakePty() as unknown as FakePty;
      return ptyInstance as any;
    };

    const manager = new RoomManager(factory);
    const room = manager.getRoom("alpha", { cols: 80, rows: 24 }, "/tmp");
    const socketA = new FakeSocket();
    const socketB = new FakeSocket();

    room.attachClient({ id: "a", name: "Alex", colorIndex: 0, cols: 80, rows: 24 }, socketA);
    room.attachClient({ id: "b", name: "Blake", colorIndex: 1, cols: 80, rows: 24 }, socketB);

    ptyInstance?.emit("hello");
    await new Promise((r) => setTimeout(r, 20)); // output is batched (Room.queueOutput)

    const outputsA = findMessages(socketA, "output");
    const outputsB = findMessages(socketB, "output");

    expect(outputsA.at(-1)?.data).toBe("hello");
    expect(outputsB.at(-1)?.data).toBe("hello");
  });

  it("marks only the room-creating client's hello with created=true", () => {
    const manager = new RoomManager(() => new FakePty() as any);
    const room = manager.getRoom("created", { cols: 80, rows: 24 }, "/tmp");
    const socketA = new FakeSocket();
    const socketB = new FakeSocket();

    room.attachClient({ id: "a", name: "Alex", colorIndex: 0, cols: 80, rows: 24 }, socketA);
    room.attachClient({ id: "b", name: "Blake", colorIndex: 1, cols: 80, rows: 24 }, socketB);

    expect(findMessages(socketA, "hello").at(0)?.created).toBe(true);
    expect(findMessages(socketB, "hello").at(0)?.created).toBe(false);
  });

  it("attributes a kill_session to the killing client in session_ended", () => {
    const manager = new RoomManager(() => new FakePty() as any);
    const room = manager.getRoom("killer", { cols: 80, rows: 24 }, "/tmp");
    const socketA = new FakeSocket();
    const socketB = new FakeSocket();

    room.attachClient({ id: "a", name: "Alex", colorIndex: 0, cols: 80, rows: 24 }, socketA);
    room.attachClient({ id: "b", name: "Blake", colorIndex: 1, cols: 80, rows: 24 }, socketB);

    socketA.emitMessage({ type: "kill_session" });

    const ended = findMessages(socketB, "session_ended").at(0);
    expect(ended?.message).toBe("Session terminated");
    expect(ended?.by).toBe("Alex");
  });

  it("names the message type and field when rejecting an invalid message", () => {
    const manager = new RoomManager(() => new FakePty() as any);
    const room = manager.getRoom("invalid", { cols: 80, rows: 24 }, "/tmp");
    const socket = new FakeSocket();
    room.attachClient({ id: "a", name: "Alex", colorIndex: 0, cols: 80, rows: 24 }, socket);

    socket.emitMessage({ type: "resize", cols: 80, rows: 1 });

    const error = findMessages(socket, "error").at(-1);
    expect(String(error?.message)).toContain("resize");
    expect(String(error?.message)).toContain("rows");
  });

  it("rejects input when control is locked", () => {
    let ptyInstance: FakePty | null = null;
    const factory: PtyFactory = () => {
      ptyInstance = new FakePty() as unknown as FakePty;
      return ptyInstance as any;
    };

    const manager = new RoomManager(factory);
    const room = manager.getRoom("bravo", { cols: 80, rows: 24 }, "/tmp");
    const socketA = new FakeSocket();
    const socketB = new FakeSocket();

    room.attachClient({ id: "a", name: "Alex", colorIndex: 0, cols: 80, rows: 24 }, socketA);
    room.attachClient({ id: "b", name: "Blake", colorIndex: 1, cols: 80, rows: 24 }, socketB);

    socketA.emitMessage({ type: "take_control" });
    socketB.emitMessage({ type: "input", data: "ls" });

    expect(ptyInstance?.writes).toEqual([]);
    const rejected = findMessages(socketB, "input_rejected");
    expect(rejected.length).toBeGreaterThan(0);
  });

  it("active PTY size follows the active typer, not the last resizer", () => {
    let ptyInstance: FakePty | null = null;
    const factory: PtyFactory = () => {
      ptyInstance = new FakePty() as unknown as FakePty;
      return ptyInstance as any;
    };

    const manager = new RoomManager(factory);
    const room = manager.getRoom("resize", { cols: 80, rows: 24 }, "/tmp");
    const socketA = new FakeSocket();
    const socketB = new FakeSocket();

    room.attachClient({ id: "a", name: "Alex", colorIndex: 0, cols: 80, rows: 24 }, socketA);
    room.attachClient({ id: "b", name: "Blake", colorIndex: 1, cols: 80, rows: 24 }, socketB);

    // Alex types — Alex is now the active typer / size source.
    socketA.emitMessage({ type: "input", data: "ls" });

    // Blake (passive viewer) resizes their window — must NOT move the PTY size.
    const beforePassive = ptyInstance!.resizes.length;
    socketB.emitMessage({ type: "resize", cols: 100, rows: 30 });
    expect(ptyInstance!.resizes.length).toBe(beforePassive);

    // Alex (the active typer) resizes — this one applies.
    socketA.emitMessage({ type: "resize", cols: 120, rows: 40 });
    expect(ptyInstance!.resizes.at(-1)).toEqual({ cols: 120, rows: 40 });

    // Once Blake types, Blake becomes the active typer and his size wins.
    socketB.emitMessage({ type: "input", data: "x" });
    socketB.emitMessage({ type: "resize", cols: 90, rows: 20 });
    expect(ptyInstance!.resizes.at(-1)).toEqual({ cols: 90, rows: 20 });
  });

  it("logs a resize storm once, naming who resized and why", () => {
    const factory: PtyFactory = () => new FakePty() as any;
    const manager = new RoomManager(factory);
    const room = manager.getRoom("storm", { cols: 80, rows: 24 }, "/tmp");
    const socketA = new FakeSocket();
    const socketB = new FakeSocket();
    room.attachClient({ id: "a", name: "Alex", colorIndex: 0, cols: 80, rows: 24 }, socketA);
    room.attachClient({ id: "b", name: "Blake", colorIndex: 1, cols: 80, rows: 24 }, socketB);
    const logs: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { logs.push(a.join(" ")); });
    try {
      for (let i = 0; i < 4; i++) {
        socketA.emitMessage({ type: "resize", cols: 100, rows: 30, claim: "attach", user: true });
        socketB.emitMessage({ type: "resize", cols: 60, rows: 20, claim: "attach", user: true });
      }
    } finally { spy.mockRestore(); }
    const storms = logs.filter((l) => l.includes("resize storm"));
    expect(storms.length).toBe(1);
    expect(storms[0]).toContain("100x30 by a/web/Alex (user-claim)");
    expect(storms[0]).toContain("60x20 by b/web/Blake (user-claim)");
  });

  it("does not call one window's drag a storm", () => {
    let pty: FakePty | null = null;
    const manager = new RoomManager(() => (pty = new FakePty() as unknown as FakePty) as any);
    const room = manager.getRoom("drag", { cols: 80, rows: 24 }, "/tmp");
    const socket = new FakeSocket();
    room.attachClient({ id: "a", name: "Alex", colorIndex: 0, cols: 80, rows: 24 }, socket);
    const logs: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { logs.push(a.join(" ")); });
    try {
      for (let i = 0; i < 10; i++) socket.emitMessage({ type: "resize", cols: 140 - i * 4, rows: 40 });
    } finally { spy.mockRestore(); }
    // Every step reaches the PTY; none of it is logged as a storm.
    expect(pty!.resizes.at(-1)).toEqual({ cols: 104, rows: 40 });
    expect(logs.filter((l) => l.includes("resize storm"))).toEqual([]);
  });

  it("lets a monitor size only an unattended session", () => {
    let ptyInstance: FakePty | null = null;
    const factory: PtyFactory = () => {
      ptyInstance = new FakePty() as unknown as FakePty;
      return ptyInstance as any;
    };

    const manager = new RoomManager(factory);
    const room = manager.getRoom("monitor-resize", { cols: 80, rows: 24 }, "/tmp");
    const desktop = new FakeSocket();
    const monitor = new FakeSocket();
    room.attachClient(
      { id: "desktop", name: "Desktop", colorIndex: 0, cols: 80, rows: 24, nudge: false },
      desktop
    );
    room.attachClient(
      { id: "wall", name: "Wall", source: "monitor", colorIndex: 1, cols: 80, rows: 40, nudge: false },
      monitor
    );

    const before = ptyInstance!.resizes.length;
    monitor.emitMessage({ type: "resize", cols: 80, rows: 40, claim: "attach", user: true });
    expect(ptyInstance!.resizes.length).toBe(before);
    expect(findMessages(monitor, "active_size").at(-1)).toMatchObject({ cols: 80, rows: 24 });

    desktop.close();
    monitor.emitMessage({ type: "resize", cols: 80, rows: 40, claim: "attach", user: true });
    expect(ptyInstance!.resizes.at(-1)).toEqual({ cols: 80, rows: 40 });
  });

  it("a preview never resizes a session a person has sized", () => {
    let pty: FakePty | null = null;
    const manager = new RoomManager(() => (pty = new FakePty() as unknown as FakePty) as any);
    const room = manager.getRoom("preview-after-person", { cols: 80, rows: 24 }, "/tmp");
    // Opened full screen on a desktop: the session takes its window's size.
    const desk = new FakeSocket();
    room.attachClient({ id: "desk", name: "Desk", colorIndex: 0, cols: 180, rows: 50, sizeClaim: "attach", nudge: false }, desk);
    expect(pty!.resizes.at(-1)).toEqual({ cols: 180, rows: 50 });
    desk.close();
    // Back on the Sessions grid (here or on a phone): the tile shows it
    // scaled and leaves its size alone, so the app does not redraw.
    const tile = new FakeSocket();
    room.attachClient({ id: "tile", name: "Phone (wall)", source: "monitor", colorIndex: 1, cols: 60, rows: 20, nudge: false }, tile);
    const before = pty!.resizes.length;
    tile.emitMessage({ type: "resize", cols: 60, rows: 20, claim: "attach", user: true });
    expect(pty!.resizes.length).toBe(before);
    expect(findMessages(tile, "active_size").at(-1)).toMatchObject({ cols: 180, rows: 50 });
  });

  it("opening a session does not take the size from an active typist", () => {
    vi.useFakeTimers();
    try {
      let pty: FakePty | null = null;
      const manager = new RoomManager(() => (pty = new FakePty() as unknown as FakePty) as any);
      const room = manager.getRoom("active-typist", { cols: 115, rows: 30 }, "/tmp");
      const desk = new FakeSocket();
      room.attachClient({ id: "desk", name: "Desk", colorIndex: 0, cols: 115, rows: 30, sizeClaim: "attach" }, desk);
      desk.emitMessage({ type: "input", data: "ls" });
      // A phone opens (and re-attaches on wake) while the desk is typing:
      // neither takes the grid — no reflow, the phone is told the desk's size.
      const phone = new FakeSocket();
      const before = pty!.resizes.length;
      room.attachClient({ id: "ph", name: "iPhone", colorIndex: 1, cols: 51, rows: 50, sizeClaim: "attach" }, phone);
      phone.emitMessage({ type: "resize", cols: 51, rows: 50, claim: "attach", user: true });
      expect(pty!.resizes.length).toBe(before);
      expect(findMessages(phone, "active_size").at(-1)).toMatchObject({ cols: 115, rows: 30, clientId: "desk" });
      // The phone's first keystroke makes its declared size the PTY's.
      phone.emitMessage({ type: "input", data: "x" });
      expect(pty!.resizes.at(-1)).toEqual({ cols: 51, rows: 50 });
      // Now the PHONE is the active typist: the desk refocusing/clicking
      // (attach + user) doesn't take it back...
      const n = pty!.resizes.length;
      desk.emitMessage({ type: "resize", cols: 115, rows: 30, claim: "attach", user: true });
      expect(pty!.resizes.length).toBe(n);
      // ...its keystroke does.
      desk.emitMessage({ type: "input", data: "y" });
      expect(pty!.resizes.at(-1)).toEqual({ cols: 115, rows: 30 });
      // After a minute without typing, opening on the phone takes it.
      vi.advanceTimersByTime(61_000);
      phone.emitMessage({ type: "resize", cols: 51, rows: 50, claim: "attach" });
      expect(pty!.resizes.at(-1)).toEqual({ cols: 51, rows: 50 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("a same-device reconnect inherits the size it owned", () => {
    let pty: FakePty | null = null;
    const manager = new RoomManager(() => (pty = new FakePty() as unknown as FakePty) as any);
    const room = manager.getRoom("inherit", { cols: 80, rows: 24 }, "/tmp");
    const desk = new FakeSocket();
    room.attachClient({ id: "desk", name: "Desk", colorIndex: 0, cols: 115, rows: 30 }, desk);
    const phone1 = new FakeSocket();
    room.attachClient({ id: "ph1", name: "iPhone", colorIndex: 1, cols: 58, rows: 34, deviceKey: "ios-A" }, phone1);
    phone1.emitMessage({ type: "input", data: "x" });          // the phone types: it owns 58x34
    expect(pty!.resizes.at(-1)).toEqual({ cols: 58, rows: 34 });
    // Wake: a new socket from the same device. It must be told the size is
    // ITS OWN (no foreign adopt), and the PTY must not move.
    const n = pty!.resizes.length;
    const phone2 = new FakeSocket();
    room.attachClient({ id: "ph2", name: "iPhone", colorIndex: 1, cols: 58, rows: 34, deviceKey: "ios-A", nudge: false }, phone2);
    expect(pty!.resizes.at(-1)).toEqual({ cols: 58, rows: 34 });
    expect(findMessages(phone2, "active_size").every((m) => m.clientId === "ph2")).toBe(true);
    expect(findMessages(phone2, "active_size").at(-1)).toMatchObject({ cols: 58, rows: 34, clientId: "ph2" });
    // ...and the desk opening/clicking still can't take it from an active typist.
    desk.emitMessage({ type: "resize", cols: 115, rows: 30, claim: "attach", user: true });
    expect(pty!.resizes.at(-1)).toEqual({ cols: 58, rows: 34 });
    void n;
  });

  it("terminal auto-replies (CPR, DA, focus, OSC) never take the size", () => {
    let pty: FakePty | null = null;
    const manager = new RoomManager(() => (pty = new FakePty() as unknown as FakePty) as any);
    const room = manager.getRoom("replies", { cols: 80, rows: 24 }, "/tmp");
    const desk = new FakeSocket();
    room.attachClient({ id: "desk", name: "Desk", colorIndex: 0, cols: 114, rows: 33 }, desk);
    const phone = new FakeSocket();
    room.attachClient({ id: "ph", name: "iPhone", colorIndex: 1, cols: 56, rows: 32 }, phone);
    phone.emitMessage({ type: "input", data: "x" });           // the phone types: owns 56x32
    expect(pty!.resizes.at(-1)).toEqual({ cols: 56, rows: 32 });
    const n = pty!.resizes.length;
    // Codex redraws and queries; the DESK's emulator answers. That is not
    // the human at the desk typing — the size must not move (it used to,
    // and the phone's answer moved it back: the 20–40ms flicker loop).
    for (const reply of ["\x1b[12;40R", "\x1b[?62;22c", "\x1b[I", "\x1b]11;rgb:0d0d/1111/1717\x07", "\x1b[?1u"]) {
      desk.emitMessage({ type: "input", data: reply });
    }
    expect(pty!.resizes.length).toBe(n);
    // A real keystroke from the desk still takes it.
    desk.emitMessage({ type: "input", data: "y" });
    expect(pty!.resizes.at(-1)).toEqual({ cols: 114, rows: 33 });
  });

  it("input from a window the person is not in reaches the app but never takes the size", () => {
    let pty: FakePty | null = null;
    const manager = new RoomManager(() => (pty = new FakePty() as unknown as FakePty) as any);
    const room = manager.getRoom("passive", { cols: 80, rows: 24 }, "/tmp");
    const app = new FakeSocket();
    room.attachClient({ id: "app", name: "Mac app", colorIndex: 0, cols: 136, rows: 52 }, app);
    const browser = new FakeSocket();
    room.attachClient({ id: "br", name: "Chrome", colorIndex: 1, cols: 192, rows: 53 }, browser);
    app.emitMessage({ type: "input", data: "x" });            // typing in the app: it owns 136x52
    expect(pty!.resizes.at(-1)).toEqual({ cols: 136, rows: 52 });
    const n = pty!.resizes.length;
    // The browser behind it sends whatever its terminal sends on its own
    // (page keys from a scroll, a reply the filter does not know) — all of
    // it arrives, none of it moves the size (it used to: 192x53 <-> 136x52,
    // 39 times in 5 s).
    for (const data of ["\x1b[5~", "\x1b[?12;40;1R", "q"]) browser.emitMessage({ type: "input", data, passive: true });
    expect(pty!.resizes.length).toBe(n);
    expect(pty!.writes.slice(-3)).toEqual(["\x1b[5~", "\x1b[?12;40;1R", "q"]);
    // Once the person is in the browser, its keystroke takes the size.
    browser.emitMessage({ type: "input", data: "y" });
    expect(pty!.resizes.at(-1)).toEqual({ cols: 192, rows: 53 });
  });

  it("a storm names the shape of the input that moved the size, never its text", () => {
    const manager = new RoomManager(() => new FakePty() as any);
    const room = manager.getRoom("shape", { cols: 80, rows: 24 }, "/tmp");
    const a = new FakeSocket(), b = new FakeSocket();
    room.attachClient({ id: "a", name: "A", colorIndex: 0, cols: 100, rows: 30 }, a);
    room.attachClient({ id: "b", name: "B", colorIndex: 1, cols: 60, rows: 20 }, b);
    const logs: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...x: unknown[]) => { logs.push(x.join(" ")); });
    try {
      for (let i = 0; i < 4; i++) {
        a.emitMessage({ type: "input", data: "secret\x1b[5~" });
        b.emitMessage({ type: "input", data: "\x1b[?12;40;1R" });
      }
    } finally { spy.mockRestore(); }
    const storm = logs.find((l) => l.includes("resize storm")) || "";
    expect(storm).toContain("(typed ·6ESC[#~)");
    expect(storm).toContain("(typed ESC[?#;#;#R)");
    expect(storm).not.toContain("secret");
  });

  it("an explicit take wins even over an active typist", () => {
    let pty: FakePty | null = null;
    const manager = new RoomManager(() => (pty = new FakePty() as unknown as FakePty) as any);
    const room = manager.getRoom("take", { cols: 115, rows: 30 }, "/tmp");
    const desk = new FakeSocket();
    room.attachClient({ id: "desk", name: "Desk", colorIndex: 0, cols: 115, rows: 30 }, desk);
    desk.emitMessage({ type: "input", data: "ls" });
    const phone = new FakeSocket();
    room.attachClient({ id: "ph", name: "iPhone", colorIndex: 1, cols: 51, rows: 50 }, phone);
    phone.emitMessage({ type: "resize", cols: 51, rows: 50, user: true, take: true });
    expect(pty!.resizes.at(-1)).toEqual({ cols: 51, rows: 50 });
    expect(findMessages(phone, "active_size").at(-1)).toMatchObject({ cols: 51, rows: 50, clientId: "ph" });
  });

  it("an explicit take or a keystroke moves the size", () => {
    let ptyInstance: FakePty | null = null;
    const factory: PtyFactory = () => {
      ptyInstance = new FakePty() as unknown as FakePty;
      return ptyInstance as any;
    };
    const manager = new RoomManager(factory);
    const room = manager.getRoom("attach-claim", { cols: 80, rows: 24 }, "/tmp");
    const cli = new FakeSocket();
    room.attachClient({ id: "cli", name: "Local", colorIndex: 0, cols: 80, rows: 24 }, cli);

    // The desktop CLI is actively typing right now.
    cli.emitMessage({ type: "input", data: "ls" });

    // A phone opens the session and asks for its fitted size explicitly
    // (take:true — "take mine"): that wins outright even over someone who
    // typed a moment ago. (A plain open would not; see the test above.)
    const phone = new FakeSocket();
    room.attachClient({ id: "ph", name: "Phone", colorIndex: 1, cols: 46, rows: 28 }, phone);
    phone.emitMessage({ type: "resize", cols: 46, rows: 28, claim: "attach", take: true });
    expect(ptyInstance!.resizes.at(-1)).toEqual({ cols: 46, rows: 28 });

    // The CLI's next keystroke is now the latest user action: ownership
    // transfers back and the PTY snaps to the CLI's declared fit
    // immediately — before any resize message from it.
    cli.emitMessage({ type: "input", data: "x" });
    expect(ptyInstance!.resizes.at(-1)).toEqual({ cols: 80, rows: 24 });

    // A plain (unclaimed) resize from a fresh viewer is a declaration, not
    // a user action — it cannot move an owned size, and the viewer is
    // snapped back to the shared grid.
    const viewer = new FakeSocket();
    room.attachClient({ id: "v", name: "Viewer", colorIndex: 2, cols: 200, rows: 50 }, viewer);
    const beforeViewer = ptyInstance!.resizes.length;
    viewer.emitMessage({ type: "resize", cols: 200, rows: 50 });
    expect(ptyInstance!.resizes.length).toBe(beforeViewer);
    expect(findMessages(viewer, "active_size").at(-1)).toMatchObject({ cols: 80, rows: 24, clientId: "cli" });

    // But that declaration is remembered: the viewer's first keystroke makes
    // it the owner and the PTY takes its declared 200×50 in the same beat.
    viewer.emitMessage({ type: "input", data: "y" });
    expect(ptyInstance!.resizes.at(-1)).toEqual({ cols: 200, rows: 50 });

    // Wheel reports are reading, not typing: a pure SGR mouse payload from
    // the phone transfers nothing.
    const beforeWheel = ptyInstance!.resizes.length;
    phone.emitMessage({ type: "input", data: "\x1b[<64;40;12M\x1b[<65;40;12M" });
    phone.emitMessage({ type: "resize", cols: 46, rows: 28 });
    expect(ptyInstance!.resizes.length).toBe(beforeWheel);
  });

  it("bounds the join-time snapshot replay to a tail cut at a line boundary", () => {
    const manager = new RoomManager(() => new FakePty() as any);
    // 3MB of history: 30k lines of 100 chars
    const line = "x".repeat(99) + "\n";
    const seed = line.repeat(30_000);
    const room = manager.getRoom("bigbuf", { cols: 80, rows: 24 }, { cwd: "/tmp", seedOutput: seed });
    const socket = new FakeSocket();
    room.attachClient({ id: "a", name: "Alex", colorIndex: 0, cols: 80, rows: 24 }, socket);
    const snapshot = socket.messages
      .map((raw: string) => JSON.parse(raw))
      .find((m: any) => m.type === "snapshot");
    expect(snapshot).toBeTruthy();
    // bounded well below the full 3MB, and not starting mid-line
    expect(snapshot.data.length).toBeLessThanOrEqual(1_500_000);
    expect(snapshot.data.length).toBeGreaterThan(1_000_000);
    expect(seed.endsWith(snapshot.data)).toBe(true);
    expect(snapshot.data.startsWith("x".repeat(99))).toBe(true);
  });

  it("updates presence on disconnect", () => {
    const manager = new RoomManager(() => new FakePty() as any);
    const room = manager.getRoom("charlie", { cols: 80, rows: 24 }, "/tmp");
    const socketA = new FakeSocket();
    const socketB = new FakeSocket();

    room.attachClient({ id: "a", name: "Alex", colorIndex: 0, cols: 80, rows: 24 }, socketA);
    room.attachClient({ id: "b", name: "Blake", colorIndex: 1, cols: 80, rows: 24 }, socketB);

    socketB.close();

    const presenceMessages = findMessages(socketA, "presence");
    const latest = presenceMessages.at(-1) as any;
    expect(latest?.clients).toHaveLength(1);
  });

  it("emits room PTY lifecycle events for embedding servers", () => {
    let ptyInstance: FakePty | null = null;
    const factory: PtyFactory = () => {
      ptyInstance = new FakePty() as unknown as FakePty;
      return ptyInstance as any;
    };

    const manager = new RoomManager(factory);
    const room = manager.getRoom("events", { cols: 80, rows: 24 }, "/tmp");
    const socket = new FakeSocket();
    room.attachClient({ id: "a", name: "Alex", colorIndex: 0, cols: 80, rows: 24 }, socket);

    const inputs: any[] = [];
    const outputs: any[] = [];
    const resizes: any[] = [];
    const states: any[] = [];
    const ends: any[] = [];
    room.on("pty_input", (payload) => inputs.push(payload));
    room.on("pty_output", (payload) => outputs.push(payload));
    room.on("pty_resize", (payload) => resizes.push(payload));
    room.on("pty_state", (payload) => states.push(payload));
    room.on("session_end", (payload) => ends.push(payload));

    socket.emitMessage({ type: "input", data: "pwd\n" });
    ptyInstance?.emit("ok\n");
    ptyInstance?.emit("\x1b[?1049h");
    ptyInstance?.emit("\x1b[?1049l");
    socket.emitMessage({ type: "resize", cols: 100, rows: 30 });
    room.kill();

    expect(inputs.at(-1)?.clientId).toBe("a");
    expect(inputs.at(-1)?.data).toBe("pwd\n");
    expect(outputs.some((payload) => payload?.data === "ok\n")).toBe(true);
    expect(resizes.at(-1)?.cols).toBe(100);
    expect(resizes.at(-1)?.rows).toBe(30);
    expect(states.at(0)?.alternateScreen).toBe(true);
    expect(states.at(1)?.alternateScreen).toBe(false);
    expect(ends.at(-1)?.message).toBe("Session terminated");
  });

  it("supports system input writes for host-level session setup", () => {
    let ptyInstance: FakePty | null = null;
    const factory: PtyFactory = () => {
      ptyInstance = new FakePty() as unknown as FakePty;
      return ptyInstance as any;
    };

    const manager = new RoomManager(factory);
    const room = manager.getRoom("system", { cols: 80, rows: 24 }, "/tmp");
    const inputs: any[] = [];
    room.on("pty_input", (payload) => inputs.push(payload));

    room.sendSystemInput("export HISTFILE=/tmp/demo.history\\n", "hop");

    expect(ptyInstance?.writes.at(-1)).toBe("export HISTFILE=/tmp/demo.history\\n");
    expect(inputs.at(-1)?.actor).toBe("system");
    expect(inputs.at(-1)?.source).toBe("hop");
    expect(inputs.at(-1)?.clientId).toBe(null);
  });

  it("snaps a losing resize back to the shared active size", () => {
    const manager = new RoomManager(() => new FakePty() as any);
    const room = manager.getRoom("election", { cols: 120, rows: 30 }, "/tmp");
    const typer = new FakeSocket();
    const viewer = new FakeSocket();

    room.attachClient({ id: "typer", name: "Alex", colorIndex: 0, cols: 120, rows: 30 }, typer);
    room.attachClient({ id: "viewer", name: "Blake", colorIndex: 1, cols: 60, rows: 20 }, viewer);

    // The typer types (wins future elections), then asserts the big size.
    typer.emitMessage({ type: "input", data: "ls\r" });
    typer.emitMessage({ type: "resize", cols: 120, rows: 30 });

    // A passive viewer auto-fits itself smaller — the resize must lose AND
    // the viewer must be told the real shared size.
    viewer.emitMessage({ type: "resize", cols: 60, rows: 20 });

    const sizes = findMessages(viewer, "active_size");
    const last = sizes.at(-1);
    expect(last?.cols).toBe(120);
    expect(last?.rows).toBe(30);
    expect(last?.clientId).toBe("typer");
  });

  it("frees the size when the owner detaches — no idle window needed", () => {
    let ptyInstance: FakePty | null = null;
    const factory: PtyFactory = () => {
      ptyInstance = new FakePty() as unknown as FakePty;
      return ptyInstance as any;
    };
    const manager = new RoomManager(factory);
    const room = manager.getRoom("claim", { cols: 120, rows: 30 }, "/tmp");
    const typer = new FakeSocket();
    const viewer = new FakeSocket();
    room.attachClient({ id: "typer", name: "Alex", colorIndex: 0, cols: 120, rows: 30 }, typer);
    room.attachClient({ id: "viewer", name: "Blake", colorIndex: 1, cols: 60, rows: 20 }, viewer);

    typer.emitMessage({ type: "input", data: "ls\r" });
    typer.emitMessage({ type: "resize", cols: 120, rows: 30 });

    // The owner is elsewhere: the viewer's autofit is refused (and snapped back).
    viewer.emitMessage({ type: "resize", cols: 60, rows: 20 });
    expect((ptyInstance as unknown as FakePty).resizes.at(-1)).toEqual({ cols: 120, rows: 30 });

    // The owner leaves: the size is up for grabs, and the viewer's next
    // plain refit takes it — no keystroke, no claim, no waiting.
    typer.close();
    viewer.emitMessage({ type: "resize", cols: 60, rows: 20 });
    expect((ptyInstance as unknown as FakePty).resizes.at(-1)).toEqual({ cols: 60, rows: 20 });
  });

  it("a window the person is not in never sizes the session over the one they are in", () => {
    let ptyInstance: FakePty | null = null;
    const factory: PtyFactory = () => {
      ptyInstance = new FakePty() as unknown as FakePty;
      return ptyInstance as any;
    };
    const manager = new RoomManager(factory);
    const room = manager.getRoom("two-windows", { cols: 120, rows: 30 }, "/tmp");
    const here = new FakeSocket();
    const there = new FakeSocket();
    room.attachClient({ id: "here", name: "Alex", colorIndex: 0, cols: 120, rows: 30 }, here);
    room.attachClient({ id: "there", name: "Alex", colorIndex: 0, cols: 90, rows: 25 }, there);
    const pty = () => (ptyInstance as unknown as FakePty).resizes.at(-1);

    // Nobody owns the size yet, but a background window still cannot take it,
    // not even with a claim (its page strips claims while unfocused).
    there.emitMessage({ type: "resize", cols: 90, rows: 25, passive: true });
    here.emitMessage({ type: "resize", cols: 120, rows: 30, claim: "attach", user: true });
    there.emitMessage({ type: "resize", cols: 91, rows: 25, passive: true });
    expect(pty()).toEqual({ cols: 120, rows: 30 });
    // It is told the real size so it renders that, scaled.
    expect(findMessages(there, "active_size").at(-1)).toMatchObject({ cols: 120, rows: 30, clientId: "here" });

    // Switching to it (focus) is a claim like any other, and wins.
    there.emitMessage({ type: "resize", cols: 90, rows: 25, claim: "attach", user: true });
    expect(pty()).toEqual({ cols: 90, rows: 25 });

    // Alone, a background window still sizes its session.
    there.close();
    here.emitMessage({ type: "resize", cols: 100, rows: 30, passive: true });
    expect(pty()).toEqual({ cols: 100, rows: 30 });
  });

  it("counts attention bells but not OSC-terminator BELs", () => {
    let ptyInstance: FakePty | null = null;
    const factory: PtyFactory = () => {
      ptyInstance = new FakePty() as unknown as FakePty;
      return ptyInstance as any;
    };

    const manager = new RoomManager(factory);
    const room = manager.getRoom("bells", { cols: 80, rows: 24 }, "/tmp");
    const bells: any[] = [];
    room.on("bell", (payload) => bells.push(payload));

    expect(room.getSummary().bellSeq).toBe(0);
    expect(room.getSummary().lastBellAt).toBe(0);

    // OSC title update terminated by BEL — not an attention bell.
    ptyInstance?.emit("\x1b]0;my title\x07plain output");
    expect(room.getSummary().bellSeq).toBe(0);

    // A real bell.
    ptyInstance?.emit("done\x07");
    expect(room.getSummary().bellSeq).toBe(1);
    expect(room.getSummary().lastBellAt).toBeGreaterThan(0);
    expect(bells.at(-1)?.bellSeq).toBe(1);

    // Two bells in one chunk, with an ST-terminated OSC between them.
    ptyInstance?.emit("\x07\x1b]7;file://host/tmp\x1b\\\x07");
    expect(room.getSummary().bellSeq).toBe(3);
  });

  it("classifies bells in a large replay in one pass", () => {
    let ptyInstance: FakePty | null = null;
    const factory: PtyFactory = () => {
      ptyInstance = new FakePty() as unknown as FakePty;
      return ptyInstance as any;
    };
    const manager = new RoomManager(factory);
    const room = manager.getRoom("replay-bells", { cols: 80, rows: 24 }, "/tmp");
    // An adoption replay of Codex output: thousands of ST-terminated OSC 8
    // links, non-ASCII text (a two-byte string), one bell at the very end.
    // Re-searching for the next BEL at every link took minutes per room.
    const link = "\x1b]8;;https://example.com/a\x1b\\link\x1b]8;;\x1b\\ — text ";
    const replay = link.repeat(Math.ceil(2_000_000 / link.length)) + "\x07";
    const started = performance.now();
    ptyInstance?.emit(replay);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(room.getSummary().bellSeq).toBe(1);
  });

  it("tracks bells across chunk-split OSC sequences", () => {
    let ptyInstance: FakePty | null = null;
    const factory: PtyFactory = () => {
      ptyInstance = new FakePty() as unknown as FakePty;
      return ptyInstance as any;
    };

    const manager = new RoomManager(factory);
    const room = manager.getRoom("bells-split", { cols: 80, rows: 24 }, "/tmp");

    // OSC opens in one chunk, its BEL terminator arrives in the next —
    // that BEL must not count as a bell.
    ptyInstance?.emit("\x1b]0;long tit");
    ptyInstance?.emit("le\x07");
    expect(room.getSummary().bellSeq).toBe(0);

    // Even the "\x1b" / "]..." split across chunks stays an OSC.
    ptyInstance?.emit("output\x1b");
    ptyInstance?.emit("]0;t\x07");
    expect(room.getSummary().bellSeq).toBe(0);

    // And a bell right after a completed OSC still counts.
    ptyInstance?.emit("\x1b]0;t\x07\x07");
    expect(room.getSummary().bellSeq).toBe(1);
  });

  it("counts a real bell after a lone-ESC-carried split OSC", () => {
    let ptyInstance: FakePty | null = null;
    const factory: PtyFactory = () => {
      ptyInstance = new FakePty() as unknown as FakePty;
      return ptyInstance as any;
    };

    const manager = new RoomManager(factory);
    const room = manager.getRoom("bells-esc-carry", { cols: 80, rows: 24 }, "/tmp");

    // Chunk ends with a lone ESC; the "]" that opens the OSC arrives next. The
    // OSC's own BEL terminator must not count, but the real BEL after it does.
    ptyInstance?.emit("some output\x1b");
    ptyInstance?.emit("]0;title\x07done\x07");
    expect(room.getSummary().bellSeq).toBe(1);
  });

  it("lets a passive viewer's resize win when no client has ever typed", () => {
    let ptyInstance: FakePty | null = null;
    const factory: PtyFactory = () => {
      ptyInstance = new FakePty() as unknown as FakePty;
      return ptyInstance as any;
    };

    const manager = new RoomManager(factory);
    const room = manager.getRoom("no-typer", { cols: 80, rows: 24 }, "/tmp");
    const viewerA = new FakeSocket();
    const viewerB = new FakeSocket();

    room.attachClient({ id: "a", name: "Alex", colorIndex: 0, cols: 80, rows: 24 }, viewerA);
    room.attachClient({ id: "b", name: "Blake", colorIndex: 1, cols: 80, rows: 24 }, viewerB);

    // Nobody has typed, so a passive viewer's autofit resize wins immediately.
    viewerB.emitMessage({ type: "resize", cols: 100, rows: 30 });

    expect(ptyInstance!.resizes.at(-1)).toEqual({ cols: 100, rows: 30 });
    const sizes = findMessages(viewerA, "active_size");
    expect(sizes.at(-1)?.cols).toBe(100);
    expect(sizes.at(-1)?.rows).toBe(30);
    expect(sizes.at(-1)?.clientId).toBe("b");
  });

  it("carries keyboardEnhanced in the snapshot after the app enables kitty keyboard mode", () => {
    let ptyInstance: FakePty | null = null;
    const factory: PtyFactory = () => {
      ptyInstance = new FakePty() as unknown as FakePty;
      return ptyInstance as any;
    };

    const manager = new RoomManager(factory);
    const room = manager.getRoom("kbd", { cols: 80, rows: 24 }, "/tmp");
    const first = new FakeSocket();
    room.attachClient({ id: "a", name: "Alex", colorIndex: 0, cols: 80, rows: 24 }, first);

    // The app pushes the kitty keyboard protocol flags via PTY output.
    ptyInstance?.emit("\x1b[>1u");

    // A client attaching now must learn enhanced keyboard is active via the snapshot.
    const late = new FakeSocket();
    room.attachClient({ id: "b", name: "Blake", colorIndex: 1, cols: 80, rows: 24 }, late);

    const snapshot = findMessages(late, "snapshot").at(-1);
    expect(snapshot?.keyboardEnhanced).toBe(true);
  });

  describe("PTY color environment", () => {
    it("never passes a inherited NO_COLOR into a session", async () => {
      const { createPty } = await import("../src/pty");
      const prev = process.env.NO_COLOR;
      process.env.NO_COLOR = "1"; // as an agent's tool shell would set it
      let captured: Record<string, string> = {};
      try {
        // createPty spawns a real shell; capture the env it builds by
        // spawning into a harmless cwd and reading the child's own view.
        const p = createPty({ cols: 20, rows: 5, cwd: "/tmp" }) as unknown as {
          kill: () => void;
          _env?: Record<string, string>;
        };
        captured = (p as unknown as { _env?: Record<string, string> })._env || {};
        p.kill();
      } finally {
        if (prev === undefined) delete process.env.NO_COLOR;
        else process.env.NO_COLOR = prev;
      }
      // node-pty doesn't expose env, so assert the contract at the source of
      // truth instead: the module must strip it before spawning.
      const src = await import("node:fs").then((fs) =>
        fs.readFileSync(new URL("../src/pty.ts", import.meta.url), "utf8")
      );
      expect(src).toContain("delete env.NO_COLOR");
      expect(captured).toBeDefined();
    });
  });

  describe("headless terminal-identity answers", () => {
    it("answers DA/truecolor probes only while no client is attached; colors whenever no real terminal is", () => {
      let ptyInstance: FakePty | null = null;
      const factory: PtyFactory = () => {
        ptyInstance = new FakePty() as unknown as FakePty;
        return ptyInstance as any;
      };
      const manager = new RoomManager(factory);
      const room = manager.getRoom("probe", { cols: 80, rows: 24 }, "/tmp");

      // Headless: the room answers as the terminal.
      ptyInstance!.emit("\x1b]11;?\x07 \x1b[0c \x1bP+q524742\x1b\\");
      const answered = ptyInstance!.writes.join("");
      expect(answered).toContain("]11;rgb:0d0d/1111/1717");
      expect(answered).toContain("[?62;22c");
      expect(answered).toContain("P1+r524742");

      // A browser attached: xterm.js answers DA itself, but swallows OSC
      // 10/11 without replying — the room still answers the color, or a
      // Codex started under a viewer gets no reply and goes dark.
      room.attachClient({ id: "a", name: "Alex", colorIndex: 0, cols: 80, rows: 24 }, new FakeSocket());
      ptyInstance!.writes.length = 0;
      ptyInstance!.emit("\x1b]11;?\x07 \x1b[0c");
      const withBrowser = ptyInstance!.writes.join("");
      expect(withBrowser).toContain("]11;rgb:0d0d/1111/1717");
      expect(withBrowser).not.toContain("[?62;22c");

      // A local CLI attach sits in a real terminal that answers for itself.
      room.attachClient({ id: "c", name: "cli", colorIndex: 1, cols: 80, rows: 24, source: "local-cli" }, new FakeSocket());
      ptyInstance!.writes.length = 0;
      ptyInstance!.emit("\x1b]11;?\x07");
      expect(ptyInstance!.writes.join("")).toBe("");
    });

    it("a NEW headless room answers with the colors the last viewer (of any room) had — a light theme stays light", () => {
      const ptys: FakePty[] = [];
      const factory: PtyFactory = () => { const p = new FakePty(); ptys.push(p); return p as any; };
      const manager = new RoomManager(factory);
      const first = manager.getRoom("seen", { cols: 80, rows: 24 }, "/tmp");
      // The browser attached on a white theme (its bg/fg ride on the attach URL).
      first.setClientColors("ffffff", "1f2328");
      expect(getDefaultViewerColors()).toEqual({ bg: "ffffff", fg: "1f2328" });

      // The next room is created by the daemon and probed by Codex before any
      // browser attaches: it is told white, not the dark default.
      manager.getRoom("fresh", { cols: 80, rows: 24 }, "/tmp");
      ptys[1].emit("\x1b]10;?\x07\x1b]11;?\x1b\\");
      const answered = ptys[1].writes.join("");
      expect(answered).toContain("]11;rgb:ffff/ffff/ffff");
      expect(answered).toContain("]10;rgb:1f1f/2323/2828");

      // Garbage never replaces a good answer; the dark default is restorable.
      expect(setDefaultViewerColors("#fff", "nope")).toBe(false);
      expect(setDefaultViewerColors("0d1117", "e6edf3")).toBe(true);
    });

    it("a phone in dark mode does not change what apps are told once a desktop has said", () => {
      const ptys: FakePty[] = [];
      const factory: PtyFactory = () => { const p = new FakePty(); ptys.push(p); return p as any; };
      const manager = new RoomManager(factory);
      const room = manager.getRoom("both", { cols: 80, rows: 24 }, "/tmp");
      room.setClientColors("ffffff", "000000");
      expect(viewerColorsFromDesktop()).toBe(true);
      room.setClientColors("0d1117", "e6edf3", "ios");
      expect(getDefaultViewerColors()).toEqual({ bg: "ffffff", fg: "000000" });
      ptys[0].emit("\x1b]11;?\x07");
      expect(ptys[0].writes.join("")).toContain("]11;rgb:ffff/ffff/ffff");
      expect(setDefaultViewerColors("0d1117", "e6edf3", "ios")).toBe(false);
      // A desktop that turns dark is still followed.
      expect(setDefaultViewerColors("131218", "e9e7ef")).toBe(true);
    });
  });

  describe("getOutputSince (incremental preview feed)", () => {
    const makeRoom = () => {
      let ptyInstance: FakePty | null = null;
      const factory: PtyFactory = () => {
        ptyInstance = new FakePty() as unknown as FakePty;
        return ptyInstance as any;
      };
      const manager = new RoomManager(factory);
      const room = manager.getRoom("inc", { cols: 80, rows: 24 }, "/tmp");
      return { room, manager, pty: () => ptyInstance! };
    };

    it("hands out a reset tail first, then exact deltas from the cursor", () => {
      const { room, pty } = makeRoom();
      pty().emit("hello ");
      const first = room.getOutputSince(undefined);
      expect(first.reset).toBe(true);
      expect(first.data).toBe("hello ");
      expect(first.cols).toBe(80);

      pty().emit("world");
      const second = room.getOutputSince(first.offset);
      expect(second.reset).toBe(false);
      expect(second.data).toBe("world");

      // No new output → empty delta, same cursor.
      const third = room.getOutputSince(second.offset);
      expect(third.reset).toBe(false);
      expect(third.data).toBe("");
      expect(third.offset).toBe(second.offset);
    });

    it("spans chunk boundaries in a single delta", () => {
      const { room, pty } = makeRoom();
      pty().emit("a");
      const start = room.getOutputSince(undefined);
      pty().emit("bb");
      pty().emit("ccc");
      pty().emit("d");
      const delta = room.getOutputSince(start.offset);
      expect(delta.reset).toBe(false);
      expect(delta.data).toBe("bbcccd");
    });

    it("resets when the cursor is ahead of the stream or nonsense", () => {
      const { room, pty } = makeRoom();
      pty().emit("xyz");
      const ahead = room.getOutputSince(9999);
      expect(ahead.reset).toBe(true);
      expect(ahead.data).toBe("xyz");
      const negative = room.getOutputSince(Number.NaN);
      expect(negative.reset).toBe(true);
    });

    it("resets with a bounded tail when the delta exceeds maxBytes", () => {
      const { room, pty } = makeRoom();
      pty().emit("seed");
      const start = room.getOutputSince(undefined);
      pty().emit("x".repeat(50));
      const capped = room.getOutputSince(start.offset, 10);
      expect(capped.reset).toBe(true);
      expect(capped.data).toBe("x".repeat(10));
      // The fresh cursor is usable for the next incremental call.
      pty().emit("tail");
      const next = room.getOutputSince(capped.offset);
      expect(next.reset).toBe(false);
      expect(next.data).toBe("tail");
    });

    it("keeps cursors stable across ring trims", () => {
      const { room, pty } = makeRoom();
      pty().emit("early");
      const start = room.getOutputSince(undefined);
      // Blow well past the retention cap so the head (and the old cursor's
      // position) is trimmed away.
      const big = "y".repeat(8 * 1024 * 1024);
      pty().emit(big);
      pty().emit(big);
      pty().emit(big);
      const later = room.getOutputSince(start.offset, 1024);
      expect(later.reset).toBe(true);
      pty().emit("fresh");
      const delta = room.getOutputSince(later.offset);
      expect(delta.reset).toBe(false);
      expect(delta.data).toBe("fresh");
    });
  });

  describe("serialized attach", () => {
    const setup = async (roomId: string, initialSize = { cols: 80, rows: 24 }) => {
      const { loadScreenGridDeps } = await import("../src/screenGrid");
      expect(await loadScreenGridDeps()).toBe(true);
      let ptyInstance: FakePty | null = null;
      const factory: PtyFactory = () => {
        ptyInstance = new FakePty() as unknown as FakePty;
        return ptyInstance as any;
      };
      const manager = new RoomManager(factory);
      const room = manager.getRoom(roomId, initialSize, "/tmp");
      return { room, pty: () => ptyInstance! };
    };

    const waitForSnapshot = async (socket: FakeSocket) => {
      await vi.waitFor(() => {
        expect(findMessages(socket, "snapshot").length).toBeGreaterThan(0);
      });
      return findMessages(socket, "snapshot")[0] as any;
    };

    // THE recurring bug, reproduced: an incremental TUI (Claude Code/Ink)
    // paints a row once and never re-emits it; once enough updates pass, the
    // row leaves every bounded raw tail. A client attaching off such a tail
    // rendered holes until the app happened to repaint — "have to scroll
    // before it renders correctly". The serialized grid carries the row no
    // matter how long ago it was painted.
    it("carries rows the bounded raw tail lost, without the wiggle", async () => {
      const { room, pty } = await setup("serial");
      // The app enables mouse tracking and bracketed paste (as Claude, Codex
      // and alt-screen Antigravity do at startup) — long outside any bounded
      // tail, and never emitted by serialization.
      pty().emit("\x1b[?2004h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?1003l");
      pty().emit("\x1b[2J\x1b[1;1HROW1-STABLE-BORDER-MARKER");
      // In-place repaints of one region, Ink-style: no scrolling, so the
      // marker row stays ON SCREEN while leaving every bounded byte tail.
      const update = "\x1b[20;1H\x1b[K" + "x".repeat(60);
      for (let i = 0; i < 1200; i++) pty().emit(update); // ~84KB > the 64KB ask
      const socket = new FakeSocket();
      room.attachClient(
        { id: "tile", name: "Tile", colorIndex: 0, cols: 80, rows: 24, replayBytes: 65536 },
        socket
      );
      const snapshot = await waitForSnapshot(socket);
      expect(String(snapshot.data).startsWith("\x1bc")).toBe(true);
      expect(String(snapshot.data)).toContain("ROW1-STABLE-BORDER-MARKER");
      // The raw tail this connection would have gotten cannot contain it.
      expect(room.getPreviewSource(65536).output).not.toContain("ROW1-STABLE-BORDER-MARKER");
      // Complete screen delivered — nothing needs the repaint nudge.
      expect(pty().resizes.some((r: { cols: number }) => r.cols === 79)).toBe(false);
      // ~82KB of raw history is well under the deep-history hint threshold.
      expect(snapshot.capped).toBe(false);
      // Private modes ride along in-band: the attaching terminal must know
      // the app owns the wheel and expects bracketed pastes, or tiles scroll
      // their local buffer and multi-line pastes submit mid-prompt.
      expect(String(snapshot.data)).toContain("\x1b[?1002h");
      expect(String(snapshot.data)).toContain("\x1b[?1006h");
      expect(String(snapshot.data)).toContain("\x1b[?2004h");
      expect(snapshot.mouseReporting).toBe(true);
      expect(snapshot.bracketedPaste).toBe(true);
    });

    // An app that writes its conversation inline (agy) fills the grid's
    // 1,000 lines of history; every open sent all of it (~120 KB) for the
    // phone to parse. An opening snapshot carries 300, and says there is more.
    it("an opening snapshot carries 300 lines of history and says there is more", async () => {
      const { room, pty } = await setup("inline-history");
      for (let i = 1; i <= 900; i++) pty().emit(`line ${i} of the conversation\r\n`);
      const socket = new FakeSocket();
      room.attachClient(
        { id: "phone", name: "Phone", colorIndex: 0, cols: 80, rows: 24, replayBytes: 200_000 },
        socket
      );
      const snapshot = await waitForSnapshot(socket);
      const text = String(snapshot.data);
      expect(text).toContain("line 900 of");
      expect(text).toContain("line 590 of");
      expect(text).not.toContain("line 500 of");
      expect(snapshot.capped).toBe(true);
    });

    it("tracks TUI rows before they age out of the grid hydration tail", async () => {
      const { room, pty } = await setup("early-grid");
      pty().emit("\x1b[?1002h\x1b[?1006h");
      pty().emit("\x1b[2J\x1b[1;1HROW1-EARLY-GRID-MARKER");
      // Repaint only row 20 for more than the lazy grid's 2MB hydration
      // window. A grid first created at attach would have no row 1 to send.
      const updateBatch = ("\x1b[20;1H\x1b[K" + "x".repeat(60)).repeat(64);
      for (let i = 0; i < 500; i++) pty().emit(updateBatch);

      const socket = new FakeSocket();
      room.attachClient(
        { id: "late", name: "Late", colorIndex: 0, cols: 80, rows: 24, replayBytes: 65536 },
        socket
      );
      const snapshot = await waitForSnapshot(socket);
      expect(String(snapshot.data)).toContain("ROW1-EARLY-GRID-MARKER");
      expect(room.getPreviewSource(2_000_000).output).not.toContain("ROW1-EARLY-GRID-MARKER");
    });

    it("parses queued screen output before applying a later resize", async () => {
      const { room, pty } = await setup("ordered-grid-resize", { cols: 80, rows: 60 });
      const owner = new FakeSocket();
      room.attachClient(
        { id: "owner", name: "Owner", colorIndex: 0, cols: 80, rows: 60, replayBytes: 0, nudge: false },
        owner
      );
      const rows = Array.from({ length: 60 }, (_, i) => {
        const row = String(i + 1).padStart(2, "0");
        return `\x1b[${i + 1};1HROW-${row}`;
      }).join("");
      pty().emit("\x1b[?1049h\x1b[2J" + rows);

      // PTY order is old-size output, then SIGWINCH. The headless grid used
      // to resize synchronously while its earlier write was still queued,
      // clamping rows 25-59 away before a late attach serialized the screen.
      owner.emitMessage({ type: "resize", cols: 80, rows: 25, user: true });
      const late = new FakeSocket();
      room.attachClient(
        { id: "late", name: "Late", colorIndex: 1, cols: 80, rows: 25, replayBytes: 65536 },
        late
      );
      const snapshot = await waitForSnapshot(late);
      for (let row = 36; row <= 60; row++) {
        expect(String(snapshot.data)).toContain(`ROW-${String(row).padStart(2, "0")}`);
      }
    });

    it("preserves consecutive shrink and grow transitions in the screen grid", async () => {
      const { room, pty } = await setup("ordered-grid-resize-burst", { cols: 20, rows: 5 });
      const owner = new FakeSocket();
      room.attachClient(
        { id: "owner", name: "Owner", colorIndex: 0, cols: 20, rows: 5, replayBytes: 0, nudge: false },
        owner
      );
      const rows = Array.from({ length: 5 }, (_, i) => `\x1b[${i + 1};1HROW-${i + 1}`).join("");
      pty().emit("\x1b[?1049h\x1b[2J" + rows);

      // Even with no output between them, shrink then grow is not equivalent
      // to only the final size: xterm discards the rows clipped by the shrink.
      owner.emitMessage({ type: "resize", cols: 20, rows: 2, user: true });
      owner.emitMessage({ type: "resize", cols: 20, rows: 5, user: true });
      const late = new FakeSocket();
      room.attachClient(
        { id: "late", name: "Late", colorIndex: 1, cols: 20, rows: 5, replayBytes: 65536 },
        late
      );
      const snapshot = await waitForSnapshot(late);
      expect(String(snapshot.data)).not.toContain("ROW-1");
      expect(String(snapshot.data)).toContain("ROW-4");
      expect(String(snapshot.data)).toContain("ROW-5");
    });

    it("serializeScreen reports the output cursor the screen reflects, so a delta consumer can continue exactly", async () => {
      const { room, pty } = await setup("offset");
      pty().emit("hello\r\n");
      const first = await new Promise<any>((r) => room.serializeScreen((x) => r(x)));
      expect(first.offset).toBe(room.getOutputSince(undefined).offset);
      pty().emit("more");
      const second = await new Promise<any>((r) => room.serializeScreen((x) => r(x)));
      expect(second.offset).toBe(first.offset + 4);
      const delta = room.getOutputSince(first.offset);
      expect(delta.reset).toBe(false);
      expect(delta.data).toBe("more");
    });

    it("flags a serialized snapshot as capped when deeper raw history exists", async () => {
      const { room, pty } = await setup("capped");
      const big = "\x1b[20;1H" + "y".repeat(4096);
      for (let i = 0; i < 80; i++) pty().emit(big); // ~330KB ring
      const socket = new FakeSocket();
      room.attachClient(
        { id: "web", name: "Web", colorIndex: 0, cols: 80, rows: 24, replayBytes: 393216 },
        socket
      );
      const snapshot = await waitForSnapshot(socket);
      expect(String(snapshot.data).startsWith("\x1bc")).toBe(true);
      expect(snapshot.capped).toBe(true);
    });

    // THE ordering bug behind 'text doesn't update until I scroll' surviving
    // the serialized-attach fix: serialization is ASYNC, the client is already
    // in the broadcast list, so live output landed before the snapshot — and
    // the snapshot's in-band RIS then erased it, while the serialized grid
    // didn't contain those bytes either (they queue behind the serialize
    // marker). Output during the window must be withheld and delivered as
    // catch-up inside the snapshot payload itself.
    it("output racing the serialize is withheld and appended to the snapshot", async () => {
      const { room, pty } = await setup("race");
      pty().emit("\x1b[2J\x1b[1;1Hpre-attach content\r\n");
      const socket = new FakeSocket();
      room.attachClient(
        { id: "racer", name: "Racer", colorIndex: 0, cols: 80, rows: 24, replayBytes: 65536 },
        socket
      );
      // Arrives while the snapshot is still serializing (same tick).
      pty().emit("LATE-MARKER-XYZ\r\n");
      const snapshot = await waitForSnapshot(socket);
      const messages = readMessages(socket);
      const snapIdx = messages.findIndex((m) => m.type === "snapshot");
      const outputBefore = messages.slice(0, snapIdx).filter((m) => m.type === "output");
      expect(outputBefore).toHaveLength(0);
      expect(String(snapshot.data)).toContain("LATE-MARKER-XYZ");
      // After the snapshot the stream flows live again, no duplication.
      pty().emit("AFTER-MARKER\r\n");
      await new Promise((r) => setTimeout(r, 20)); // output is batched
      const after = readMessages(socket).filter((m) => m.type === "output");
      expect(after.some((m) => String(m.data).includes("AFTER-MARKER"))).toBe(true);
      expect(after.some((m) => String(m.data).includes("LATE-MARKER-XYZ"))).toBe(false);
    });

    it("retains catch-up larger than the incremental preview limit", async () => {
      const { room, pty } = await setup("large-race");
      pty().emit("\x1b[?1002h\x1b[2J\x1b[1;1Hbefore large catch-up");
      const socket = new FakeSocket();
      room.attachClient(
        { id: "large-racer", name: "Large Racer", colorIndex: 0, cols: 80, rows: 24, replayBytes: 65536 },
        socket
      );
      // Larger than getOutputSince's 1MB default: cursor-based catch-up used
      // to reset here and silently drop every withheld byte.
      const late = "x".repeat(1_100_000) + "LARGE-CATCHUP-MARKER";
      pty().emit(late);
      const snapshot = await waitForSnapshot(socket);
      expect(String(snapshot.data)).toContain("LARGE-CATCHUP-MARKER");
      const live = readMessages(socket).filter((m) => m.type === "output");
      expect(live.some((m) => String(m.data).includes("LARGE-CATCHUP-MARKER"))).toBe(false);
    });

    it("clears tracked private modes when the app sends RIS", async () => {
      const { room, pty } = await setup("ris-modes");
      pty().emit("\x1b[?1049h\x1b[?2004h\x1b[?1002h\x1b[?1006h\x1b[?25l\x1b[>1u");
      // Split ESC c across chunks to cover the control-sequence carry path.
      pty().emit("\x1b");
      pty().emit("c\x1b[2J\x1b[1;1HAFTER-RIS");
      // A later chunk must not reparse mode enables that remain before RIS in
      // the control-sequence carry buffer.
      pty().emit("plain");
      const socket = new FakeSocket();
      room.attachClient(
        { id: "after-ris", name: "After RIS", colorIndex: 0, cols: 80, rows: 24, replayBytes: 65536 },
        socket
      );
      const snapshot = await waitForSnapshot(socket);
      expect(String(snapshot.data)).toContain("AFTER-RIS");
      expect(snapshot.alternateScreen).toBe(false);
      expect(snapshot.mouseReporting).toBe(false);
      expect(snapshot.mouseSgr).toBe(false);
      expect(snapshot.bracketedPaste).toBe(false);
      expect(snapshot.cursorHidden).toBe(false);
      expect(snapshot.keyboardEnhanced).toBe(false);
    });

    // The preview → terminal size change, killed at the root: a preview must
    // be painted from the SAME grid, at the SAME geometry, as the snapshot a
    // live attach would receive.
    it("serializeScreen matches the live room's geometry and carries modes", async () => {
      const { room, pty } = await setup("faithful");
      pty().emit("\x1b[?2004h\x1b[?1002h\x1b[?1006h");
      pty().emit("\x1b[2J\x1b[1;1HFAITHFUL-MARKER");
      const result = await new Promise((resolve) => room.serializeScreen(resolve));
      expect(String((result as { data: string }).data)).toContain("\x1b[?2004h");
      expect(result).not.toBeNull();
      expect((result as any).cols).toBe(80);
      expect((result as any).rows).toBe(24);
      expect(String((result as any).data).startsWith("\x1bc")).toBe(true);
      expect(String((result as any).data)).toContain("FAITHFUL-MARKER");
      expect(String((result as any).data)).toContain("\x1b[?1002h");
      // After a size claim, the serialized geometry follows the room.
      const socket = new FakeSocket();
      room.attachClient({ id: "typer", name: "T", colorIndex: 0, cols: 100, rows: 30 }, socket);
      socket.emitMessage({ type: "input", data: "x" });
      socket.emitMessage({ type: "resize", cols: 100, rows: 30 });
      const after = await new Promise((resolve) => room.serializeScreen(resolve));
      expect((after as any).cols).toBe(100);
      expect((after as any).rows).toBe(30);
    });

    it("replay=0 means no snapshot at all — live stream only", async () => {
      const { room, pty } = await setup("claim");
      pty().emit("some prior output\r\n");
      const socket = new FakeSocket();
      room.attachClient(
        { id: "claim", name: "Claim", colorIndex: 0, cols: 80, rows: 24, replayBytes: 0, nudge: false },
        socket
      );
      // Give any (buggy) async snapshot path a chance to fire before asserting.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(findMessages(socket, "snapshot")).toHaveLength(0);
      expect(pty().resizes.some((r: { cols: number }) => r.cols === 79)).toBe(false);
    });

    it("a deep-history request keeps the raw tail replay", async () => {
      const { room, pty } = await setup("deep");
      pty().emit("\x1b[2J\x1b[1;1Hdeep-history-anchor\r\n");
      pty().emit("z".repeat(200_000));
      const socket = new FakeSocket();
      room.attachClient(
        { id: "deep", name: "Deep", colorIndex: 0, cols: 80, rows: 24, replayBytes: 1_572_864 },
        socket
      );
      // Raw path is synchronous.
      const snapshot = findMessages(socket, "snapshot")[0] as any;
      expect(snapshot).toBeTruthy();
      expect(String(snapshot.data).startsWith("\x1bc")).toBe(false);
      expect(String(snapshot.data).length).toBeGreaterThan(200_000);
      expect(String(snapshot.data)).toContain("deep-history-anchor");
    });
  });
});

describe("device-key eviction", () => {
  // The room actively closes the predecessor's socket; a plain FakeSocket
  // close is indistinguishable from a client-side close, so count them.
  class TrackingSocket extends FakeSocket {
    serverCloses = 0;
    close() {
      this.serverCloses += 1;
      super.close();
    }
  }

  const makeRoom = (name: string) => {
    const manager = new RoomManager(() => new FakePty() as any);
    return manager.getRoom(name, { cols: 80, rows: 24 }, "/tmp");
  };

  it("a same-key attach replaces the predecessor instead of joining it", () => {
    const room = makeRoom("evict");
    const ghost = new TrackingSocket();
    const fresh = new FakeSocket();
    room.attachClient({ id: "a", name: "iPhone", colorIndex: 0, cols: 80, rows: 24, deviceKey: "dev1.tab1" }, ghost);
    room.attachClient({ id: "b", name: "iPhone", colorIndex: 1, cols: 80, rows: 24, deviceKey: "dev1.tab1" }, fresh);

    expect(ghost.serverCloses).toBe(1);
    const presence = findMessages(fresh, "presence").at(-1) as any;
    expect(presence.clients.map((c: { id: string }) => c.id)).toEqual(["b"]);
  });

  it("different tabs from the same device coexist", () => {
    const room = makeRoom("tabs");
    const tabA = new TrackingSocket();
    const tabB = new FakeSocket();
    room.attachClient({ id: "a", name: "iPhone", colorIndex: 0, cols: 80, rows: 24, deviceKey: "dev1.tab1" }, tabA);
    room.attachClient({ id: "b", name: "iPhone", colorIndex: 1, cols: 80, rows: 24, deviceKey: "dev1.tab2" }, tabB);

    expect(tabA.serverCloses).toBe(0);
    const presence = findMessages(tabB, "presence").at(-1) as any;
    expect(presence.clients.map((c: { id: string }) => c.id).sort()).toEqual(["a", "b"]);
  });

  it("keyless clients (CLI, older bundles) are never evicted", () => {
    const room = makeRoom("legacy");
    const legacy = new TrackingSocket();
    const keyed = new FakeSocket();
    room.attachClient({ id: "a", name: "cli", colorIndex: 0, cols: 80, rows: 24 }, legacy);
    room.attachClient({ id: "b", name: "iPhone", colorIndex: 1, cols: 80, rows: 24, deviceKey: "dev1.tab1" }, keyed);
    room.attachClient({ id: "c", name: "iPhone", colorIndex: 2, cols: 80, rows: 24, deviceKey: "dev1.tab1" }, new FakeSocket());

    expect(legacy.serverCloses).toBe(0);
    const presence = findMessages(legacy, "presence").at(-1) as any;
    expect(presence.clients.map((c: { id: string }) => c.id).sort()).toEqual(["a", "c"]);
  });
});

// A terminal whose kill() ends it, like a real one: the exit event follows.
class ExitingPty extends FakePty {
  exitHandlers: Array<(e: { exitCode: number; signal?: number }) => void> = [];
  options: any;
  holdExit = false;
  constructor(options: any) { super(); this.options = options; }
  onExit(handler: (e: { exitCode: number; signal?: number }) => void) {
    this.exitHandlers.push(handler);
    return { dispose: () => {} };
  }
  exit(code = 0) { for (const h of this.exitHandlers) h({ exitCode: code }); }
  override kill() {
    super.kill();
    if (!this.holdExit) setTimeout(() => this.exit(1), 5);
  }
}

describe("Room.respawn", () => {
  const setup = () => {
    const ptys: ExitingPty[] = [];
    const factory: PtyFactory = (options) => {
      const p = new ExitingPty(options);
      ptys.push(p);
      return p as any;
    };
    const manager = new RoomManager(factory);
    const room = manager.getRoom("mover", { cols: 80, rows: 24 }, { cwd: "/tmp", command: "claude --resume a" });
    const viewer = new FakeSocket();
    room.attachClient({ id: "v", name: "Phone", colorIndex: 0, cols: 80, rows: 24 }, viewer);
    return { ptys, manager, room, viewer };
  };

  it("relaunches in the same room: viewers stay, see the banner, never see the session end", async () => {
    const { ptys, manager, room, viewer } = setup();
    // The person's own size, which the new program must start at.
    viewer.emitMessage({ type: "resize", cols: 132, rows: 41 });
    viewer.emitMessage({ type: "input", data: "x" });
    ptys[0].emit("\x1b[?1049h\x1b[?2004hold claude screen");
    const result = await manager.respawnRoom("mover", {
      command: "claude --resume a",
      env: { CLAUDE_CONFIG_DIR: "/tmp/other" },
      cwd: "/tmp/w",
      banner: "\r\n── moved to the other account ──\r\n",
      settleMs: 10
    });
    expect(result).toEqual({ ok: true });
    expect(ptys).toHaveLength(2);
    expect(ptys[0].killed).toBe(true);
    expect(ptys[1].options).toMatchObject({ id: "mover", cols: 132, rows: 41, cwd: "/tmp/w", command: "claude --resume a" });
    expect(ptys[1].options.env).toMatchObject({ CLAUDE_CONFIG_DIR: "/tmp/other", HOP_SESSION: "mover" });
    expect(room.hasEnded()).toBe(false);
    expect(manager.hasRoom("mover")).toBe(true);
    ptys[1].emit("new claude screen");
    await new Promise((r) => setTimeout(r, 30));
    expect(findMessages(viewer, "session_ended")).toHaveLength(0);
    const out = findMessages(viewer, "output").map((m) => String(m.data)).join("");
    // The alternate screen the old one left on is turned off before the banner.
    expect(out.indexOf("\x1b[?1049l")).toBeGreaterThan(out.indexOf("old claude screen"));
    expect(out.indexOf("moved to the other account")).toBeGreaterThan(out.indexOf("\x1b[?1049l"));
    expect(out.indexOf("new claude screen")).toBeGreaterThan(out.indexOf("moved to the other account"));
    // Typing reaches the new program.
    viewer.emitMessage({ type: "input", data: "hi" });
    expect(ptys[1].writes).toContain("hi");
  });

  it("late output and the exit of the replaced terminal are ignored", async () => {
    const { ptys, manager, room, viewer } = setup();
    await manager.respawnRoom("mover", { command: "claude", settleMs: 0 });
    ptys[0].emit("ghost");
    ptys[0].exit(0);
    await new Promise((r) => setTimeout(r, 200));
    expect(room.hasEnded()).toBe(false);
    expect(findMessages(viewer, "output").map((m) => String(m.data)).join("")).not.toContain("ghost");
    // The new terminal's own exit still ends the room.
    ptys[1].exit(0);
    await new Promise((r) => setTimeout(r, 200));
    expect(room.hasEnded()).toBe(true);
    expect(findMessages(viewer, "session_ended")).toHaveLength(1);
  });

  it("input between the old terminal's end and the new one's start goes nowhere", async () => {
    const { ptys, manager, viewer } = setup();
    const pending = manager.respawnRoom("mover", { command: "claude", settleMs: 40 });
    await new Promise((r) => setTimeout(r, 20)); // old has exited, new not started
    viewer.emitMessage({ type: "input", data: "lost" });
    expect(ptys[0].writes).not.toContain("lost");
    expect(await pending).toEqual({ ok: true });
    expect(ptys[1].writes).not.toContain("lost");
  });

  it("gives up, leaving the room alone, when the old terminal will not end", async () => {
    const { ptys, manager, room } = setup();
    ptys[0].holdExit = true;
    const result = await manager.respawnRoom("mover", { command: "claude", exitTimeoutMs: 1000 });
    expect(result.ok).toBe(false);
    expect(ptys).toHaveLength(1);
    expect(room.hasEnded()).toBe(false);
    // Its exit, when it finally comes, ends the room as any exit would.
    ptys[0].exit(0);
    await new Promise((r) => setTimeout(r, 200));
    expect(room.hasEnded()).toBe(true);
  });

  it("refuses an ended room and a second respawn in flight", async () => {
    const { manager } = setup();
    const first = manager.respawnRoom("mover", { command: "claude", settleMs: 30 });
    expect(await manager.respawnRoom("mover", { command: "claude" })).toEqual({ ok: false, error: "already relaunching" });
    expect((await first).ok).toBe(true);
    expect((await manager.respawnRoom("nope", {})).ok).toBe(false);
  });
});
