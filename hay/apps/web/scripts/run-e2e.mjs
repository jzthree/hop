import { execSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "../../..");
const port = "4170";
const baseUrl = `http://127.0.0.1:${port}`;
const serverEntry = path.join(root, "apps/server/dist/index.js");
const webDist = path.join(root, "apps/web/dist");

const run = (command, envOverrides = {}) => {
  execSync(command, {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      ...envOverrides
    }
  });
};

const waitForServer = (url, timeoutMs = 15000) => {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const request = http.get(url, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          resolve(true);
          return;
        }
        retry();
      });
      request.on("error", retry);
    };

    const retry = () => {
      if (Date.now() - startedAt > timeoutMs) {
        reject(new Error("Server did not start in time"));
        return;
      }
      setTimeout(attempt, 500);
    };

    attempt();
  });
};

const joinRoom = async (page, name, room) => {
  await page.goto(baseUrl);
  await page.getByLabel("Display name").fill(name);
  await page.getByLabel("Session").fill(room);
  await page.getByRole("button", { name: "Connect" }).click();
  await page.locator(".terminal-frame").waitFor({ state: "visible" });
};

// Pages of agent work fold to one line. Resting at the top must still bring
// the person's earlier words, in the chat and in the agent column, unclicked.
const checkEarlier = async (browser, mode) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.addInitScript(() => {
    window.__HOP_SESSION__ = { room: "earlier-test", name: "Reader", wsUrl: "/ws" };
    sessionStorage.setItem("hop_ui_v1", JSON.stringify({ sideTab: "chat" }));
  });
  const words = "Both builds used the same settings. ".repeat(60);
  const agentWork = (n) => Array.from({ length: 4 }, (_, i) => [
    { id: `p${n}-${i}`, kind: "user", at: 0, origin: "checkback", text: `[hop check-back] [watch] Page ${n}, look ${i}.` },
    { id: `r${n}-${i}`, kind: "assistant", at: 0, markdown: n < 5 ? "Nothing changed." : words }]).flat();
  const tail = [{ id: "now", kind: "user", at: 0, text: "Compare runs" }, ...agentWork(0),
    { id: "next", kind: "user", at: 0, text: "And now?" }, { id: "answer", kind: "assistant", at: 0, markdown: words }];
  let loads = 0;
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname !== "/api/sessions/chat") return route.fulfill({ json: { ok: true, sessions: [], items: [], partners: [], views: [] } });
    if (url.searchParams.has("before")) {
      const n = ++loads;
      return route.fulfill({ json: { ok: true, older: n < 9 ? `c${n}` : null, hasMore: n < 9, items: n < 5 ? agentWork(n) : [ ...agentWork(n),
        { id: `old${n}`, kind: "user", at: 0, text: `Older question ${n}` }, { id: `olda${n}`, kind: "assistant", at: 0, markdown: words.repeat(3) }] } });
    }
    return route.fulfill({ json: url.searchParams.has("rev") ? { ok: true, rev: "1", unchanged: true }
      : { ok: true, rev: "1", agent: "codex", phase: "done", transcriptFound: true, totalItems: tail.length, items: tail, older: "c0", hasMore: true } });
  });
  await page.goto(baseUrl + "/s/earlier-test/");
  await page.locator('[data-chat-id="answer"]').waitFor();
  await page.getByRole("radio", { name: mode, exact: true }).click();
  await page.waitForTimeout(300);
  assert.equal(loads, 0, "nothing loads before the reader scrolls up");
  const list = page.locator(mode === "Side by side" ? ".chat-pane-list" : ".chat-feed");
  await list.hover();
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -600);
  await page.locator('[data-chat-id="old5"]').waitFor({ state: "attached", timeout: 5000 });
  await page.waitForTimeout(500);
  assert.ok(loads < 9, `stops once there is enough to read (${loads} pages)`);
  await page.close();
};

// Only the standalone test server and a synthetic conversation. Exercise the
// actual session shell as it restores Chat and crosses both layout breakpoints.
const checkChat = async (browser) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const report = Array.from({ length: 12 }, (_, i) =>
    `## Run ${i + 1}\n\n` + "Both builds used the same settings. ".repeat(12)).join("\n\n");
  const items = [
    { id: "question", kind: "user", at: 0, text: "Compare runs" },
    { id: "edit", kind: "tool", at: 0, name: "apply_patch", category: "edit", label: "Edit src/report.ts",
      status: "done", diff: { path: "src/report.ts", patch: "@@ -1 +1 @@\n-old name\n+new name\n" + " context".repeat(650) } },
    { id: "result", kind: "assistant", at: 0, markdown: "| Build | Time |\n|---|---|\n| Warm | **124 ms** |\n\n" + report +
      "\n\n```sh\ncat report.txt\n```" }
  ];
  await page.addInitScript(() => {
    window.__HOP_SESSION__ = { room: "chat-test", name: "Reader", wsUrl: "/ws" };
    localStorage.setItem("hay_font_size", "13");
    sessionStorage.setItem("hop_ui_v1", JSON.stringify({ sideTab: "chat" }));
  });
  let olderLoads = 0;
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/sessions/chat" && url.searchParams.has("before")) {
      olderLoads++;
      return route.fulfill({ json: { ok: true, older: null, hasMore: false, items: [
        { id: "earlier", kind: "user", at: 0, text: "Explain the earlier result" },
        { id: "detail", kind: "assistant", at: 0, markdown: "This run used a cold cache. ".repeat(120) },
        { id: "automatic", kind: "user", at: 0, origin: "checkback", text: "[hop check-back] [test-watch] Check the comparison." }
      ] } });
    }
    if (path === "/api/sessions/chat" && url.searchParams.has("rev")) {
      return route.fulfill({ json: { ok: true, rev: "1", unchanged: true } });
    }
    if (path === "/api/sessions/chat") return route.fulfill({ json: {
      ok: true, rev: "1", agent: "codex", phase: "done", transcriptFound: true, totalItems: items.length, items, older: "previous", hasMore: true
    } });
    return route.fulfill({ json: { ok: true, sessions: [], items: [], partners: [], views: [] } });
  });
  await page.goto(baseUrl + "/s/chat-test/");
  await page.locator(".footer-dot.connected").waitFor({ state: "attached" });
  await page.getByRole("heading", { name: "Run 6" }).waitFor();
  await page.keyboard.press("Control+f");
  const search = page.getByRole("combobox", { name: "Search messages" });
  await search.fill("Warm 124 ms");
  await search.press("Enter");
  await page.waitForFunction(() => CSS.highlights.get("chat-match")?.size === 1);
  const draft = page.locator(".chat-input");
  await draft.fill("Unsent draft");
  await page.getByRole("combobox", { name: "Jump to section" }).selectOption({ label: "Run 6" });
  const seesSection = () => page.waitForFunction(() => {
    const title = document.querySelectorAll(".chat-assistant-body h4")[5];
    const y = title.getBoundingClientRect().top - document.querySelector(".chat-feed").getBoundingClientRect().top;
    return y > 35 && y < 90;
  });
  await seesSection();
  for (const name of ["All", "My chat"]) {
    await page.getByRole("radio", { name, exact: true }).click();
    await seesSection();
  }
  await page.getByRole("radio", { name: "Side by side" }).click();
  await page.getByRole("complementary", { name: "Agent chat" }).waitFor();
  await seesSection();
  await page.getByRole("radio", { name: "My chat" }).click();
  await seesSection();
  for (const width of [900, 390, 1280]) {
    await page.setViewportSize({ width, height: 720 });
    await page.locator(width >= 1100 ? ".chat-view.in-session" : ".chat-view.sheet").waitFor();
    await seesSection();
    assert.equal(await draft.inputValue(), "Unsent draft");
  }
  const mode = (name) => page.getByRole("group", { name: "Session mode" }).getByRole("button", { name, exact: true });
  assert.equal(await mode("Chat").getAttribute("aria-pressed"), "true");
  await mode("Terminal").click();
  assert.equal(await mode("Terminal").getAttribute("aria-pressed"), "true");
  await page.waitForFunction(() => window.__hay.terminal.textarea === document.activeElement);
  await page.setViewportSize({ width: 900, height: 720 });
  await mode("Chat").click();
  await page.locator(".chat-view.sheet").waitFor();
  await seesSection();
  assert.equal(await draft.inputValue(), "Unsent draft");
  const question = page.locator('[data-chat-id="question"]');
  const before = await question.evaluate((row) => {
    row.parentElement.scrollTop = 16;
    return row.getBoundingClientRect().top;
  });
  await page.locator('[data-chat-id="earlier"]').waitFor({ state: "attached" });
  assert.equal(olderLoads, 1);
  assert.ok(Math.abs(await question.evaluate((row) => row.getBoundingClientRect().top) - before) < 2);
  const run = page.locator(".chat-run-head");
  assert.equal(await run.getAttribute("aria-expanded"), "false");
  await run.click();
  await page.locator('[data-chat-id="automatic"]').waitFor();
  await run.click();
  assert.equal(await page.locator('[data-chat-id="automatic"]').count(), 0);
  await page.getByRole("button", { name: "Chapters" }).click();
  const chapters = page.getByRole("listbox", { name: "Jump to chapter" });
  assert.equal(await chapters.getByRole("option").count(), 2);
  await chapters.getByRole("option", { name: /Explain the earlier result/ }).click();
  await page.waitForFunction(() => document.querySelector(".chat-feed").scrollTop < 15);
  await page.reload();
  await draft.waitFor();
  assert.equal(await draft.inputValue(), "Unsent draft");
  await page.getByRole("heading", { name: "Run 6" }).waitFor();
  assert.equal(await page.locator(".chat-assistant-body").evaluate(el => getComputedStyle(el).fontSize), "13px");
  assert.equal(await page.locator(".chat-assistant-body pre code").evaluate(el => getComputedStyle(el).fontSize), "13px");
  await page.setViewportSize({ width: 390, height: 720 });
  await page.getByRole("radio", { name: "Side by side" }).waitFor({ state: "detached" });
  const edit = page.locator('.chat-activity[data-chat-id="edit"] > .chat-activity-row');
  await edit.click();
  await page.getByText("+new name").waitFor();
  assert.equal(await page.locator(".chat-diff-body").evaluate(el =>
    getComputedStyle(el).fontSize === "13px" && el.scrollWidth <= el.clientWidth + 1), true);
  await edit.click();
  assert.equal(await page.locator(".chat-diff-body").count(), 0);
  await edit.click();
  await page.getByText("+new name").waitFor();
  assert.equal(await draft.inputValue(), "Unsent draft");
  await page.close();
};

const runE2E = async () => {
  const browser = await chromium.launch();
  try {
    await checkChat(browser);
    await Promise.all(["My chat", "All", "Side by side"].map((mode) => checkEarlier(browser, mode)));
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const room = `e2e-${Date.now()}`;
    const page1 = await context.newPage();
    const page2 = await context.newPage();

    await joinRoom(page1, "Alex", room);
    await joinRoom(page2, "Blake", room);

    // Renderer-geometry regression guard: xterm stacks its renderer canvases
    // absolutely at the screen's top-left. A stray CSS override once forced
    // them into flow — the WebGL canvas wrapped one screen-height down and
    // every terminal rendered blank while the buffer stayed correct (so
    // buffer-level asserts alone missed it). Fail fast if any canvas drifts.
    const canvasOffsets = await page1.evaluate(() =>
      [...document.querySelectorAll(".xterm-screen canvas")].map((c) => ({
        top: c.offsetTop, left: c.offsetLeft, pos: getComputedStyle(c).position
      }))
    );
    for (const c of canvasOffsets) {
      assert.equal(c.top, 0, `renderer canvas pushed out of view: ${JSON.stringify(canvasOffsets)}`);
      assert.equal(c.left, 0, `renderer canvas pushed out of view: ${JSON.stringify(canvasOffsets)}`);
      assert.equal(c.pos, "absolute", `renderer canvas must stay position:absolute: ${JSON.stringify(canvasOffsets)}`);
    }

    await page1.locator(".terminal-frame").click();
    await page1.keyboard.type("echo shared");
    await page1.keyboard.press("Enter");

    await page2.waitForFunction(() => {
      return window.__hay?.getBufferText().includes("shared");
    });

    // Switching to an untouched room produces no snapshot. The connection
    // handoff itself must still clear the previous room's screen before the
    // fresh room receives its first output.
    const freshRoom = `${room}-fresh`;
    await page1.evaluate((nextRoom) => {
      window.history.pushState({}, "", `/s/${encodeURIComponent(nextRoom)}/`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, freshRoom);
    await page1.waitForFunction((nextRoom) => {
      const url = new URL(window.location.href);
      const expectedPath = `/s/${encodeURIComponent(String(nextRoom))}/`;
      return url.pathname === expectedPath && document.querySelector(".footer-dot.connected");
    }, freshRoom);
    await page1.locator(".terminal-frame").click();
    await page1.keyboard.type("echo fresh");
    await page1.keyboard.press("Enter");
    await page1.waitForFunction(() => window.__hay?.getBufferText().includes("fresh"));
    const switchedBuffer = await page1.evaluate(() => window.__hay?.getBufferText() || "");
    assert.ok(!switchedBuffer.includes("shared"), `old room output survived session switch: ${JSON.stringify(switchedBuffer)}`);

    // A wall/watch tile may fit an unattended room, but it must not replace
    // the PTY geometry underneath an attached desktop. Claude's alternate
    // screen has no local scrollback, so foreign rows can otherwise be clipped.
    const monitorClaim = await page1.evaluate(async (roomName) => {
      const peer = new WebSocket(
        `ws://${location.host}/ws?room=${encodeURIComponent(roomName)}&name=Wall&source=monitor&replay=0&cols=240&rows=70`
      );
      const nextActiveSize = () => new Promise((resolve) => {
        const handler = (event) => {
          const message = JSON.parse(String(event.data));
          if (message.type !== "active_size") return;
          peer.removeEventListener("message", handler);
          resolve(message);
        };
        peer.addEventListener("message", handler);
      });
      const initialSize = nextActiveSize();
      await new Promise((resolve, reject) => {
        peer.onopen = resolve;
        peer.onerror = reject;
      });
      const before = await initialSize;
      const claimedSize = nextActiveSize();
      peer.send(JSON.stringify({
        type: "resize",
        cols: 240,
        rows: 70,
        claim: "attach",
        user: true
      }));
      const after = await claimedSize;
      peer.close();
      return { before, after };
    }, freshRoom);
    assert.deepEqual(
      { cols: monitorClaim.after.cols, rows: monitorClaim.after.rows },
      { cols: monitorClaim.before.cols, rows: monitorClaim.before.rows },
      `monitor replaced an attached desktop's PTY size: ${JSON.stringify(monitorClaim)}`
    );

    // A resize can collapse scrollback to y=base=0 without xterm emitting an
    // onScroll event. App follow-mode must reconcile that state before the
    // next real room output grows below a viewport parked at 0.
    const followAfterResize = await page1.evaluate(async () => {
      const terminal = window.__hay.terminal;
      const write = (data) => new Promise((resolve) => terminal.write(data, resolve));
      terminal.reset();
      terminal.resize(20, 5);
      await write(Array.from({ length: 20 }, (_, i) => `old-${i}\r\n`).join(""));
      terminal.scrollLines(-2);
      const before = {
        y: terminal.buffer.active.viewportY,
        base: terminal.buffer.active.baseY
      };
      terminal.resize(20, 30);
      const afterResize = {
        y: terminal.buffer.active.viewportY,
        base: terminal.buffer.active.baseY
      };
      return { before, afterResize };
    });
    assert.ok(followAfterResize.before.y < followAfterResize.before.base, "follow-latch setup did not scroll above bottom");
    assert.deepEqual(followAfterResize.afterResize, { y: 0, base: 0 }, "resize did not collapse the test scrollback");

    // Deliver the new rows through the room, so this covers App's actual
    // output/follow path rather than xterm's behavior for a direct test write.
    await page1.evaluate(async ({ roomName, data }) => {
      const peer = new WebSocket(
        `ws://${location.host}/ws?room=${encodeURIComponent(roomName)}&name=FollowPeer&cols=20&rows=30`
      );
      await new Promise((resolve, reject) => {
        peer.onopen = resolve;
        peer.onerror = reject;
      });
      window.__followPeer = peer;
      peer.send(JSON.stringify({ type: "input", data }));
    }, {
      roomName: freshRoom,
      data: Array.from({ length: 15 }, (_, i) => `new-${i}\r\n`).join("")
    });
    await page1.waitForFunction(() => window.__hay.terminal.buffer.active.baseY > 0);
    followAfterResize.afterWrite = await page1.evaluate(() => ({
      y: window.__hay.terminal.buffer.active.viewportY,
      base: window.__hay.terminal.buffer.active.baseY
    }));
    await page1.evaluate(() => window.__followPeer?.close());
    assert.ok(followAfterResize.afterWrite.base > 0, "follow-latch test did not regrow scrollback");
    assert.equal(
      followAfterResize.afterWrite.y,
      followAfterResize.afterWrite.base,
      `terminal stopped following after resize: ${JSON.stringify(followAfterResize)}`
    );

    const roomLock = `e2e-${Date.now()}-lock`;
    const context2 = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page3 = await context2.newPage();
    const page4 = await context2.newPage();

    await joinRoom(page3, "Casey", roomLock);
    await joinRoom(page4, "Drew", roomLock);

    // Lock typing to page3 through the Typing control.
    await page3.getByRole("button", { name: "One at a time" }).evaluate((button) => button.click());
    await page3.waitForFunction(() => {
      return document.querySelector(".control-state")?.textContent?.includes("You have control");
    });
    await page4.locator(".terminal-frame").click();
    await page4.keyboard.type("whoami");
    await page4.keyboard.press("Enter");

    await page4.waitForFunction(() => {
      return document.querySelector(".notice")?.textContent?.includes("Control is locked");
    });
    const notice = await page4.locator(".notice").textContent();
    assert.ok(notice?.includes("Control is locked"));

    await context.close();
    await context2.close();
  } finally {
    await browser.close();
  }
};

run("npm -w packages/shared run build");
run("npm -w apps/server run build");
run("npm -w apps/web run build", { VITE_E2E: "true" });

const server = spawn("node", [serverEntry], {
  cwd: root,
  stdio: "inherit",
  env: {
    ...process.env,
    PORT: port,
    SERVE_WEB: "true",
    WEB_DIST_PATH: webDist,
    PTY_MODE: "mock"
  }
});

try {
  await waitForServer(`${baseUrl}/health`);
  await runE2E();
} finally {
  server.kill("SIGTERM");
}
