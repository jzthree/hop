import { Terminal } from "@xterm/xterm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { codexDraftSelection, installTerminalCopy, type TerminalClipboardOptions } from "../src/utils/terminalCopy";

const dispose: Array<() => void> = [];
afterEach(() => {
  dispose.splice(0).forEach((fn) => fn());
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

function pane(text: string, options?: TerminalClipboardOptions) {
  const element = document.createElement("div");
  element.className = "xterm";
  const input = element.appendChild(document.createElement("textarea"));
  input.className = "xterm-helper-textarea";
  document.body.append(element);
  const term = { element, getSelection: vi.fn(() => text) };
  const remove = installTerminalCopy(term, undefined, options);
  dispose.push(remove);
  return { ...term, input, remove };
}

function clipboardEvent(type: "copy" | "cut" | "paste", target: EventTarget = document.body, text = "") {
  const data = { setData: vi.fn(), getData: vi.fn(() => text) };
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: data });
  target.dispatchEvent(event);
  return { writes: data.setData.mock.calls, handled: event.defaultPrevented };
}

const copy = (target: EventTarget = document.body) => clipboardEvent("copy", target);

describe("terminal copy", () => {
  it("copies the active pane exactly once and follows it when WebKit targets the page", () => {
    const a = pane("one");
    const b = pane("two\nlines ");
    const native = vi.fn();
    b.element.addEventListener("copy", native);
    a.input.focus();
    b.input.focus();
    expect(copy(b.input).writes).toEqual([["text/plain", "two\nlines "]]);
    expect(native).not.toHaveBeenCalled();
    b.input.blur();
    expect(document.body.dispatchEvent(new Event("beforecopy", { bubbles: true, cancelable: true }))).toBe(false);
    expect(copy().writes).toEqual([["text/plain", "two\nlines "]]);
    expect(a.getSelection).not.toHaveBeenCalled();
    b.getSelection.mockReturnValue("");
    expect(copy().handled).toBe(false);
  });

  it("follows a pointer selection in a read-only tile and forgets it when leaving the tile", () => {
    const a = pane("tile");
    a.element.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(copy().writes).toEqual([["text/plain", "tile"]]);
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(copy().handled).toBe(false);
    a.input.focus();
    a.input.blur();
    a.element.setAttribute("inert", "");
    expect(copy().handled).toBe(false);
    a.element.removeAttribute("inert");
    a.remove();
    expect(copy().handled).toBe(false);
  });

  it("leaves text, input selections and empty fields to native copy", () => {
    const a = pane("old");
    a.input.focus();
    const prose = document.body.appendChild(document.createElement("p"));
    prose.textContent = "a message";
    document.getSelection()?.selectAllChildren(prose);
    expect(copy(prose).handled).toBe(false);
    document.getSelection()?.removeAllRanges();
    const editor = document.body.appendChild(document.createElement("input"));
    editor.value = "draft";
    editor.focus();
    editor.select();
    expect(copy(editor).handled).toBe(false);
    editor.setSelectionRange(0, 0);
    expect(copy().handled).toBe(false);
    expect(a.getSelection).not.toHaveBeenCalled();
  });

  it("routes cut and paste for an editable box selection and WebKit page-targeted paste", () => {
    let canCut = true;
    let writable = true;
    const cut = vi.fn(() => true);
    const paste = vi.fn((_text: string, fallback: boolean) => fallback);
    const a = pane("selected", { canCut: () => canCut, cut, canPaste: () => writable, paste });

    // Focused in xterm helper textarea: cut copies and deletes; paste with no box replace lets xterm handle it.
    a.input.focus();
    expect(document.body.dispatchEvent(new Event("beforecut", { bubbles: true, cancelable: true }))).toBe(false);
    const cutRes = clipboardEvent("cut", a.input);
    expect(cutRes.handled).toBe(true);
    expect(cutRes.writes).toEqual([["text/plain", "selected"]]);
    expect(cut).toHaveBeenCalledTimes(1);

    // Outside an editable box, cut is ignored.
    canCut = false;
    expect(clipboardEvent("cut", a.input).handled).toBe(false);

    // Focused paste where replace handler declines: does not preventDefault so xterm runs once.
    const xtermPaste = vi.fn();
    a.element.addEventListener("paste", xtermPaste);
    expect(clipboardEvent("paste", a.input, "hello").handled).toBe(false);
    expect(paste).toHaveBeenCalledWith("hello", false);
    expect(xtermPaste).toHaveBeenCalledTimes(1);

    // Focused paste where box replace accepts: cancels so xterm does not double-paste.
    paste.mockImplementationOnce(() => true);
    expect(clipboardEvent("paste", a.input, "replaced").handled).toBe(true);
    expect(xtermPaste).toHaveBeenCalledTimes(1);

    // WebKit drops focus onto document.body: beforepaste enables Edit → Paste and paste delivers once.
    a.input.blur();
    expect(document.body.dispatchEvent(new Event("beforepaste", { bubbles: true, cancelable: true }))).toBe(false);
    expect(clipboardEvent("paste", document.body, "from-page").handled).toBe(true);
    expect(paste).toHaveBeenLastCalledWith("from-page", true);

    // Read-only tile does not accept page-targeted paste.
    writable = false;
    expect(document.body.dispatchEvent(new Event("beforepaste", { bubbles: true, cancelable: true }))).toBe(true);
    expect(clipboardEvent("paste", document.body, "nope").handled).toBe(false);

    // Native input fields still keep their own paste.
    writable = true;
    const editor = document.body.appendChild(document.createElement("input"));
    editor.focus();
    expect(clipboardEvent("paste", editor, "native").handled).toBe(false);
  });
});

describe("Codex editor selection", () => {
  async function screen(output: string) {
    const term = new Terminal({ cols: 30, rows: 8 });
    dispose.push(() => term.dispose());
    await new Promise<void>((done) => term.write(output, done));
    return term;
  }

  it("copies reverse-video draft cells at either end of the selection, keeping spaces and wide characters", async () => {
    const term = await screen("› ab\x1b[7mcdefg \x1b[27msample\x1b[1;11H");
    expect(codexDraftSelection(term)).toBe("cdefg ");
    const wide = await screen("› \x1b[7m界!\x1b[27m\x1b[1;3H");
    expect(codexDraftSelection(wide)).toBe("界!");
    const multi = await screen("› a\x1b[7mbc\x1b[27m\r\n  \x1b[7mxyz\x1b[27m");
    expect(codexDraftSelection(multi)).toBe("bc\nxyz");
  });

  it("ignores output, status highlights and old or disjoint selections", async () => {
    for (const text of ["\x1b[7moutput", "› hi\r\n\x1b[7mstatus", "› \x1b[7mabc\x1b[27mdef",
      "› \x1b[7ma\x1b[27mb\x1b[7mc"]) {
      expect(codexDraftSelection(await screen(text))).toBe("");
    }
  });
});
