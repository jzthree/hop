import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Prose, plainText, proseBlocks } from "../src/utils/prose";
import { chatParts, chatText } from "../src/utils/chatData";

afterEach(cleanup);

describe("Prose", () => {
  it("draws paragraphs, bullets, emphasis, code and links — and never HTML", () => {
    const { container } = render(<Prose text={"First **bold** and `code`.\nsame paragraph\n\n- one\n- [two](https://example.org)\n\n<script>alert(1)</script>"} />);
    expect(container.querySelectorAll("p").length).toBe(2);
    expect(container.querySelector("strong")!.textContent).toBe("bold");
    expect(container.querySelector("code")!.textContent).toBe("code");
    expect(container.querySelectorAll("li").length).toBe(2);
    const a = container.querySelector("a")!;
    expect(a.getAttribute("href")).toBe("https://example.org");
    expect(a.getAttribute("target")).toBe("_blank");
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
  });
  it("does not turn a javascript: link into a link", () => {
    const { container } = render(<Prose text={"[x](javascript:alert(1))"} />);
    expect(container.querySelector("a")).toBeNull();
  });
  it("a link to a view cannot lead elsewhere in hop", () => {
    const { container } = render(<Prose text={"[a](/view/s_1/plot.html) [b](/view/../api/x) [c](/view/%2e%2e/api/x) [d](/view/..\\api)"} />);
    expect([...container.querySelectorAll("a")].map((x) => x.textContent)).toEqual(["a"]);
  });
  it("copies as plain text", () => {
    expect(plainText("**a** `b` [c](https://d)")).toBe("a b c (https://d)");
  });
});

describe("what an answer says stays as written", () => {
  it("keeps ranges, vectors and code marks, and shows a text drawing whole", () => {
    expect(chatText("The gate stays in [0, 1], not [0.5,2].")).toBe("The gate stays in [0, 1], not [0.5,2].");
    expect(chatParts('Pass `["a", "b"]` to it.', true)).toEqual(['Pass `["a", "b"]` to it.']);
    const drawing = "┌────────────┐\n│ g in [0,1] │\n└────────────┘";
    expect(chatParts("Before\n```text\n" + drawing + "\n```\nAfter [0, 1]", true)).toEqual([
      "Before\n", { kind: "code", lang: "text", text: drawing, original: drawing }, "\nAfter [0, 1]"]);
    const { container } = render(<>{proseBlocks("```\n" + drawing + "\n```", {})}</>);
    expect(container.querySelector<HTMLElement>(".prose-code.drawn")?.style.getPropertyValue("--columns")).toBe("14");
  });
});
