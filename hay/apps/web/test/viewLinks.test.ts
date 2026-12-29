import { describe, expect, it, vi } from "vitest";
import { addOwnHosts, installViewLinkClicks, openTerminalLink, parseViewLink, wantsNewTab } from "../src/utils/viewLinks";

const here = { host: "hop.example.org", origin: "https://hop.example.org" };

describe("parseViewLink", () => {
  it("reads this hop's view links, with or without /inline", () => {
    expect(parseViewLink("https://hop.example.org/view/s_abc/plot%20one.png/inline", here)).toEqual({ session: "s_abc", name: "plot one.png" });
    expect(parseViewLink("https://hop.example.org/view/s_abc/report.md", here)).toEqual({ session: "s_abc", name: "report.md" });
    expect(parseViewLink("/view/s_abc/report.md/inline", here)).toEqual({ session: "s_abc", name: "report.md" });
  });
  it("accepts the daemon's loopback address", () => {
    expect(parseViewLink("http://127.0.0.1:37617/view/s_abc/a.pdf/inline", here)).toEqual({ session: "s_abc", name: "a.pdf" });
  });
  it("tolerates punctuation after /inline without altering filenames", () => {
    for (const suffix of [").", "%29.", "**", "%5D", ";"]) {
      expect(parseViewLink("/view/s_abc/plot(2).pdf/inline" + suffix, here)).toEqual({ session: "s_abc", name: "plot(2).pdf" });
    }
    expect(parseViewLink("/view/s_abc/report.", here)?.name).toBe("report.");
    expect(parseViewLink("ftp://hop.example.org/view/s_abc/a.pdf/inline", here)).toBeNull();
  });
  it("leaves other hosts and other paths alone", () => {
    expect(parseViewLink("https://other.example.org/view/s_abc/a.pdf/inline", here)).toBeNull();
    expect(parseViewLink("https://hop.example.org/s/s_abc/", here)).toBeNull();
    expect(parseViewLink("https://hop.example.org/view/s_abc/a.pdf/download", here)).toBeNull();
    expect(parseViewLink("not a url at all", { host: "x", origin: "x" })).toBeNull();
  });
});

describe("routing view links", () => {
  const href = "https://public.example.org/view/s_abc/two%20plots.pdf/inline";
  it("uses the reader from Open link and ordinary clicks, and preserves explicit external opens", () => {
    addOwnHosts(["public.example.org"]);
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const reader = vi.fn();
    try {
      openTerminalLink(href, reader);
      openTerminalLink(href, reader, { button: 0 });
      expect(reader).toHaveBeenCalledTimes(2);
      expect(reader).toHaveBeenCalledWith("s_abc", "two plots.pdf");
      expect(open).not.toHaveBeenCalled();
      openTerminalLink(href, reader, { metaKey: true });
      openTerminalLink(href.replace("public.", "external."), reader);
      expect(open).toHaveBeenCalledTimes(2);
      expect(open).toHaveBeenCalledWith(href, "_blank", "noopener");
    } finally { open.mockRestore(); }
  });
  it("catches even a stopped click and respects downloads, modifiers, and the gallery's handler", () => {
    addOwnHosts(["public.example.org"]);
    const reader = vi.fn();
    const doc = document.implementation.createHTMLDocument();
    const off = installViewLinkClicks(doc, reader);
    const a = doc.createElement("a");
    a.href = href;
    const child = a.appendChild(doc.createElement("span"));
    doc.body.append(a);
    a.addEventListener("click", (e) => e.stopPropagation());
    const click = (opts = {}) => child.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...opts }));
    expect(click()).toBe(false);
    expect(reader).toHaveBeenCalledWith("s_abc", "two plots.pdf");
    expect(click({ ctrlKey: true })).toBe(true);
    a.className = "vg-card";
    expect(click()).toBe(true);
    a.className = "vg-row on";
    expect(click()).toBe(true);
    a.className = "";
    a.download = "name";
    expect(click()).toBe(true);
    a.removeAttribute("download");
    off();
    expect(click()).toBe(true);
    expect(reader).toHaveBeenCalledTimes(1);
  });
});

describe("wantsNewTab", () => {
  it("is ⌘, Ctrl or a middle click", () => {
    expect(wantsNewTab({ metaKey: true })).toBe(true);
    expect(wantsNewTab({ ctrlKey: true })).toBe(true);
    expect(wantsNewTab({ button: 1 })).toBe(true);
    expect(wantsNewTab({ button: 0 })).toBe(false);
    expect(wantsNewTab(null)).toBe(false);
  });
});
