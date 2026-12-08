import { describe, expect, it } from "vitest";
import { addOwnHosts, parseViewLink } from "./viewLinks";

describe("a hop view link under another of this hop's names", () => {
  const here = { host: "127.0.0.1:7890", origin: "http://127.0.0.1:7890" };
  it("opens as a link until the name is known to be this hop's, then in the reader", () => {
    const href = "https://hop.example.org/view/s_1/report.html/inline";
    expect(parseViewLink(href, here)).toBeNull();
    addOwnHosts(["HOP.example.org", "", null]);
    expect(parseViewLink(href, here)).toEqual({ session: "s_1", name: "report.html" });
    expect(parseViewLink("https://other.example.org/view/s_1/report.html/inline", here)).toBeNull();
    expect(parseViewLink("https://hop.example.org/settings", here)).toBeNull();
  });
});
