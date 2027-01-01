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
  await page.locator('[data-chat-id="old5"]').waitFor({ state: "attached", timeout: 20000 });
  await page.waitForTimeout(500);
  assert.ok(loads < 9, `stops once there is enough to read (${loads} pages)`);
  await page.close();
};

// Agent chat stays level with the line it belongs to, until the reader scrolls
// it on its own.
const checkBeside = async (browser) => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 800 } });
  await page.addInitScript(() => {
    window.__HOP_SESSION__ = { room: "beside-test", name: "Reader", wsUrl: "/ws" };
    sessionStorage.setItem("hop_ui_v1", JSON.stringify({ sideTab: "chat" }));
  });
  const words = "Both builds used the same settings. ".repeat(50);
  const turn = (n) => [
    { id: `q${n}`, kind: "user", at: 0, text: `Question ${n}` }, { id: `a${n}`, kind: "assistant", at: 0, markdown: `${words}\n\n${words}` },
    ...Array.from({ length: 5 }, (_, i) => [
      { id: `p${n}-${i}`, kind: "user", at: 0, origin: "checkback", text: `[hop check-back] [watch] Part ${n}, look ${i}.` },
      { id: `r${n}-${i}`, kind: "assistant", at: 0, markdown: words }]).flat()];
  let items = [1, 2, 3, 4].flatMap(turn).concat([{ id: "q", kind: "user", at: 0, text: "And now?" }, { id: "a", kind: "assistant", at: 0, markdown: words }]);
  let rev = "1";
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname !== "/api/sessions/chat") return route.fulfill({ json: { ok: true, sessions: [], items: [], partners: [], views: [] } });
    return route.fulfill({ json: url.searchParams.get("rev") === rev ? { ok: true, rev, unchanged: true }
      : { ok: true, rev, agent: "codex", phase: "done", transcriptFound: true, totalItems: items.length, items, older: null, hasMore: false } });
  });
  await page.goto(baseUrl + "/s/beside-test/");
  await page.locator('[data-chat-id="a"]').waitFor();
  await page.getByRole("radio", { name: "Side by side", exact: true }).click();
  await page.locator(".chat-pane section.beside").waitFor();
  const look = () => page.evaluate(() => {
    const top = (el) => el.getBoundingClientRect().top;
    const line = document.querySelector(".chat-feed .beside"), stretch = document.querySelector(".chat-pane .beside");
    return { run: line.dataset.runId, same: line.dataset.runId === stretch.dataset.runId, off: Math.abs(top(line) - top(stretch)),
      joined: !!document.querySelector(".chat-pane-wire path").getAttribute("d"),
      feed: document.querySelector(".chat-feed").scrollTop, pane: document.querySelector(".chat-pane-list").scrollTop };
  });
  const settle = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 50)))));
  const lines = page.locator(".chat-feed .chat-run");
  const seen = new Set();
  for (const n of [0, 1, 2]) {
    await lines.nth(n).evaluate((el) => { const f = el.parentElement; f.scrollTop += el.getBoundingClientRect().top - f.getBoundingClientRect().top - 200; });
    await settle();
    const now = await look();
    assert.ok(now.same && now.joined && now.off <= 2, `line ${n} is level with its agent chat: ${JSON.stringify(now)}`);
    seen.add(now.run);
  }
  assert.equal(seen.size, 3);

  const before = await look();
  await page.locator(".chat-pane-list").hover();
  await page.mouse.wheel(0, -1500);
  const follow = page.getByRole("button", { name: "Follow my chat" });
  await follow.waitFor();
  await page.waitForTimeout(300);
  const apart = await look();
  assert.equal(apart.feed, before.feed, "the chat stays put while the pane scrolls");
  assert.ok(apart.same && apart.run !== before.run, "the line of the stretch being read is the marked one");
  // New agent chat must not take the reader's place in the pane.
  items = items.concat(turn(5).slice(2)); rev = "2";
  await page.waitForFunction(() => document.querySelectorAll(".chat-pane section").length === 5, null, { timeout: 15000 });
  await settle();
  assert.ok(Math.abs((await look()).pane - apart.pane) <= 2, "new agent chat leaves the pane where it was");
  await follow.click();
  await settle();
  assert.ok((await look()).off <= 2, "following lines them up again");
  await follow.waitFor({ state: "detached" });

  // Picking a line shows its agent chat.
  const last = await page.evaluate(() => document.querySelectorAll(".chat-feed .chat-run")[3].dataset.runId);
  await lines.nth(3).locator(".chat-run-head").click();
  await settle();
  const picked = await look();
  assert.ok(picked.same && picked.run === last, "the picked line's agent chat is shown");
  await page.close();
};

// Words not sent yet stay in the box while the session's id is learned, while
// hop restarts and leaves it off the list, and when it is renamed.
// A step that arrives under a mouse at rest: the row it is on is the lit one.
const checkHover = async (browser) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.addInitScript(() => {
    window.__HOP_SESSION__ = { room: "hover-test", name: "Reader", wsUrl: "/ws" };
    sessionStorage.setItem("hop_ui_v1", JSON.stringify({ sideTab: "chat" }));
  });
  const step = (n) => ({ id: "t" + n, kind: "tool", at: n, name: "read", category: "read", label: "Read file " + n, output: "x", status: "done" });
  let items = [{ id: "q", kind: "user", at: 0, text: "Read them" }, ...[1, 2, 3, 4].map(step)], rev = "1";
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname !== "/api/sessions/chat") return route.fulfill({ json: { ok: true, sessions: [], items: [], partners: [], views: [] } });
    return route.fulfill({ json: url.searchParams.get("rev") === rev ? { ok: true, rev, unchanged: true }
      : { ok: true, rev, agent: "claude", phase: "working", transcriptFound: true, totalItems: items.length, items, older: null, hasMore: false } });
  });
  await page.goto(baseUrl + "/s/hover-test/");
  await page.locator(".chat-activity-row").click();
  const box = await page.locator('[data-chat-id="t3"] .chat-tool-head').boundingBox();
  await page.mouse.move(box.x + 200, box.y + box.height / 2);
  const lit = () => page.evaluate(([x, y]) => {
    const rows = [...document.querySelectorAll(".chat-tool-head")];
    const under = document.elementFromPoint(x, y).closest(".chat-tool-head");
    const on = rows.filter((r) => !/, 0\)$/.test(getComputedStyle(r).backgroundColor));
    return { right: on.length === 1 && on[0] === under, name: under?.innerText.split("\n")[0] };
  }, [box.x + 200, box.y + box.height / 2]);
  assert.deepEqual(await lit(), { right: true, name: "Read file 3" });
  items = [...items.slice(0, 2), { ...step(9), at: 1 }, ...items.slice(2)]; rev = "2";
  await page.locator('[data-chat-id="t9"]').waitFor();
  await page.waitForTimeout(150);
  assert.deepEqual(await lit(), { right: true, name: "Read file 2" });
  await page.mouse.move(box.x + 210, box.y + box.height * 1.5);
  assert.equal(await page.locator("[data-rows-moved], [data-under-mouse]").count(), 0);
  await page.close();
};

// The subagents above the message box, and one's conversation over the chat.
const checkSubagents = async (browser) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.addInitScript(() => {
    window.__HOP_SESSION__ = { room: "sub-test", name: "Reader", wsUrl: "/ws" };
    sessionStorage.setItem("hop_ui_v1", JSON.stringify({ sideTab: "chat" }));
  });
  const chat = (items, phase) => ({ json: { ok: true, rev: "1", agent: "claude", phase, transcriptFound: true, totalItems: items.length, items, older: null, hasMore: false } });
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("rev") === "1") return route.fulfill({ json: { ok: true, rev: "1", unchanged: true } });
    if (url.pathname === "/api/sessions/subagents") return route.fulfill({ json: { ok: true, agents: [
      { id: "a1", name: "Check the notes", state: "running", startedAt: Date.now() - 90_000, at: Date.now(), step: "Read notes.md" }] } });
    if (url.pathname === "/api/sessions/subagent") return route.fulfill(chat([
      { id: "s1", kind: "user", at: 0, origin: "agent", by: "sub-test", text: "Read the notes" },
      { id: "s2", kind: "assistant", at: 0, markdown: "Two notes " + url.searchParams.get("id") }], "working"));
    if (url.pathname === "/api/sessions/chat") return route.fulfill(chat([
      { id: "q", kind: "user", at: 0, text: "Check everything" },
      { id: "t", kind: "tool", at: 0, name: "Agent", label: "Agent: Check the notes", status: "done", sub: "call_1" },
      { id: "a", kind: "assistant", at: 0, markdown: "On it" }], "done"));
    return route.fulfill({ json: { ok: true, sessions: [], items: [], partners: [], views: [] } });
  });
  await page.goto(baseUrl + "/s/sub-test/");
  const line = page.locator(".chat-agent");
  await line.waitFor();
  await page.locator(".chat-input").first().fill("Unsent");
  assert.match(await line.innerText(), /Check the notes[\s\S]*Read notes\.md[\s\S]*1m 3\ds/);
  const panel = page.getByRole("dialog", { name: "Subagent: Check the notes" });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 720 });
    await line.click();
    await panel.getByText("Two notes a1").waitFor();
    const back = panel.getByRole("button", { name: "Back" });
    const at = await back.boundingBox(), all = await panel.boundingBox();
    assert.ok(at.x - all.x < 40, "Back is at the left");
    await back.click();
    await panel.waitFor({ state: "detached" });
  }
  await page.locator('[data-work-id="t"] .chat-worked').click();
  await page.getByRole("button", { name: "Read its conversation" }).click();
  await panel.getByText("Two notes call_1").waitFor();
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });
  assert.equal(await page.locator(".chat-input").inputValue(), "Unsent");
  await page.close();
};

const checkDraft = async (browser) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.addInitScript(() => {
    window.__HOP_SESSION__ = { room: "garden", name: "Reader", wsUrl: "/ws" };
    sessionStorage.setItem("hop_ui_v1", JSON.stringify({ sideTab: "chat" }));
  });
  let list = [], asked = 0;
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/sessions") asked++;
    return route.fulfill({ json: url.pathname !== "/api/sessions/chat" ? { ok: true, sessions: list, items: [], partners: [], views: [] }
      : { ok: true, rev: "1", agent: "codex", phase: "done", transcriptFound: true, totalItems: 1, items: [{ id: "a", kind: "assistant", at: 0, markdown: "Hi." }], hasMore: false } });
  });
  const known = (displayName) => [{ name: "s_0123456789", internalName: "s_0123456789", displayName, active: true }];
  const box = page.locator(".chat-input");
  const listed = async (next) => {
    list = next;
    const from = asked;
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    for (let i = 0; i < 150 && asked < from + 2; i++) await page.waitForTimeout(100);
    assert.ok(asked >= from + 2, "the list was read again");
    await page.waitForTimeout(100);
  };
  await page.goto(baseUrl + "/s/garden/");
  await box.click();
  await page.keyboard.type("half a thought");
  await listed(known("garden"));
  assert.equal(await box.inputValue(), "half a thought", "kept once the id is known");
  await box.click();
  await page.keyboard.press("End");
  await page.keyboard.type(", and");
  for (const next of [[], known("orchard"), []]) {
    await listed(next);
    await page.keyboard.type(" more");
  }
  assert.equal(await box.inputValue(), "half a thought, and more more more", "kept, with the cursor in it");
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
  // Resizing with scrollback must keep a terminal that was following at
  // the bottom, even when the narrower layout has room for more rows.
  await page.evaluate(() => new Promise((done) => window.__hay.terminal.write("Background line\r\n".repeat(80), done)));
  for (const width of [900, 390, 1280]) {
    await page.setViewportSize({ width, height: 720 });
    await page.locator(width >= 1100 ? ".chat-view.in-session" : ".chat-view.sheet").waitFor();
    await seesSection();
    assert.equal(await draft.inputValue(), "Unsent draft");
  }
  const mode = (name) => page.getByRole("group", { name: "Session mode" }).getByRole("button", { name, exact: true });
  assert.equal(await mode("Chat").getAttribute("aria-pressed"), "true");
  // The browser terminal keeps parsing behind Chat, including through the
  // resizes above. Its next paint should be the current screen on return.
  const hidden = await page.evaluate(async () => {
    const { terminal, getBufferText } = window.__hay;
    const tick = () => new Promise((done) => requestAnimationFrame(done));
    await tick(); await tick();
    window.__hay.paints = 0;
    window.__hay.paintListener = terminal.onRender(() => { window.__hay.paints++; });
    await new Promise((done) => terminal.write("\r\nUpdate under Chat", done));
    await tick(); await tick();
    const buf = terminal.buffer.active;
    return { parsed: getBufferText().includes("Update under Chat"), following: buf.viewportY === buf.baseY, paints: window.__hay.paints };
  });
  assert.deepEqual(hidden, { parsed: true, following: true, paints: 0 });
  await mode("Terminal").click();
  assert.equal(await mode("Terminal").getAttribute("aria-pressed"), "true");
  await page.waitForFunction(() => window.__hay.terminal.textarea === document.activeElement);
  await page.waitForFunction(() => window.__hay.paints > 0);
  await page.evaluate(() => window.__hay.paintListener.dispose());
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
  // The Latest button comes and goes over the text, which never shifts for it.
  const latest = page.getByRole("button", { name: "Jump to latest" }), feedHeight = () => page.locator(".chat-feed").evaluate((el) => el.clientHeight);
  await latest.waitFor();
  const withLatest = await feedHeight();
  await latest.click();
  await latest.waitFor({ state: "detached" });
  assert.equal(await feedHeight(), withLatest);
  await page.reload();
  await draft.waitFor();
  assert.equal(await draft.inputValue(), "Unsent draft");
  await page.getByRole("heading", { name: "Run 6" }).waitFor();
  assert.equal(await page.locator(".chat-assistant-body").evaluate(el => getComputedStyle(el).fontSize), "13px");
  assert.equal(await page.locator(".chat-assistant-body pre code").evaluate(el => getComputedStyle(el).fontSize), "13px");
  await page.setViewportSize({ width: 390, height: 720 });
  await page.getByRole("radio", { name: "Side by side" }).waitFor({ state: "detached" });
  const edit = page.locator('[data-work-id="edit"] .chat-worked');
  await edit.click();
  await page.getByText("+new name").waitFor();
  assert.equal(await page.locator(".chat-diff-body").evaluate(el =>
    getComputedStyle(el).fontSize === "13px" && el.scrollWidth <= el.clientWidth + 1), true);
  // The heading, its work and the time fit a phone's width, and the button stays put.
  const y = () => edit.evaluate((el) => Math.round(el.getBoundingClientRect().top));
  assert.equal(await page.locator(".chat-feed").evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  const opened = await y();
  await edit.click();
  assert.equal(await y(), opened, "the heading stays where it was pressed");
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
    await Promise.all([...["My chat", "All", "Side by side"].map((mode) => checkEarlier(browser, mode)), checkBeside(browser), checkDraft(browser), checkSubagents(browser), checkHover(browser)]);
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
