import { describe, expect, it } from "vitest";
import { hasMore, opensBriefly, replyParts } from "./chatReply";
import { chatText } from "./chatData";

describe("replies", () => {
  it("finds the closing question and keeps every word of the reply", () => {
    const text = "The chart is fixed.\n\n- One\n- Two\n\n**Shall I add the spare?** It adds a line.\n\nOr leave it out?";
    const { before, ask, after } = replyParts(text);
    expect(ask).toBe("**Shall I add the spare?** It adds a line.\n\nOr leave it out?");
    expect(before + ask + after).toBe(text);
    expect(replyParts("Done.\n\nShould I go on?\n\nTests pass.").after).toBe("\n\nTests pass.");
  });
  it("leaves statements, early questions, headings, quotes and code alone", () => {
    for (const text of ["All done.", "Why did it fail?\n\nA.\n\nB.\n\nC.\n\nD.", "Done.\n\n## Why?", "Done.\n\n> Is it?", "```\nfirst\n\nis this ok?\n```"])
      expect(replyParts(text)).toEqual({ before: text, ask: "", after: "" });
  });
  it("knows a short opening paragraph from a list, a heading or a long one", () => {
    expect(opensBriefly("**It works.** All pass.\n\nMore")).toBe(true);
    for (const text of ["# Title\n\nText", "- a\n- b", "1. a", "| a | b |", "x".repeat(281)]) expect(opensBriefly(text)).toBe(false);
    expect(hasMore("One\n\nTwo")).toBe(true);
    expect(hasMore("One\nstill one\n\n")).toBe(false);
  });
  it("keeps empty braces in a script", () => {
    expect(chatText("let n = {}; run({ });")).toBe("let n = {}; run({ });");
    expect(chatText("{}")).toBe("No fields");
  });
});
