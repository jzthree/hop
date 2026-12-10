import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { SessionBadges, badgesTitle } from "./SessionBadges";

describe("a session's badges (hop badge)", () => {
  it("draws one chip per badge, coloured by its tone", () => {
    render(<SessionBadges badges={[
      { key: "ci", text: "build red", tone: "bad", link: null },
      { key: "gpu", text: "6 running · 2 queued", tone: "ok", link: null }
    ]} />);
    expect(screen.getByText("build red").className).toContain("tone-bad");
    expect(screen.getByText("6 running · 2 queued").className).toContain("tone-ok");
  });

  it("a badge with a link opens it, and the click does not open the session under it", () => {
    const openSession = vi.fn();
    render(<div onClick={openSession}><SessionBadges badges={[{ key: "gpu", text: "1 failed", tone: "bad", link: "https://example.org/job/1" }]} /></div>);
    const a = screen.getByText("1 failed") as HTMLAnchorElement;
    expect(a.tagName).toBe("A");
    expect(a.getAttribute("rel")).toContain("noopener");
    fireEvent.click(a);
    expect(openSession).not.toHaveBeenCalled();
  });

  it("nothing at all when there are none", () => {
    const { container } = render(<SessionBadges badges={undefined} />);
    expect(container.innerHTML).toBe("");
    expect(badgesTitle([{ key: "a", text: "x", tone: null, link: null }, { key: "b", text: "y", tone: null, link: null }])).toBe("x\ny");
  });
});
