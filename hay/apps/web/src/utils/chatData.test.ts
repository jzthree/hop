import { describe, expect, it } from "vitest";
import { chatDiffLine, chatParts, chatText, dataText } from "./chatData";

const fence = (s: string, language = "json") => "\x60\x60\x60" + language + "\n" + s + "\n\x60\x60\x60";
const results = [{ name: "Alpha", build_id: 81 }, { name: "Beta", passed: true }];

describe("Readable chat data", () => {
  it("decodes quoted shell scripts without changing regexes, slices or source indentation", () => {
    const script = [
      "python3 - <<'PY'", "import json, glob", "for label, path in [", '    ("Report", "/work/report.json"),',
      "]:", '    print(f"=== {label} ===")', '    print("".join(lines[10:20]))', "PY",
      'grep -rn "left\\|right" /work 2>/dev/null | head -n 25'
    ].join("\n");
    const raw = JSON.stringify(script);
    const block = { kind: "code", lang: "sh", original: script, text: script };
    for (const wrapped of [raw, raw.slice(0, -1) + "”", "“" + raw.slice(1, -1) + "”", JSON.stringify(raw)]) {
      expect(chatParts(wrapped, true)).toEqual([block]);
      expect(chatParts("Inspect " + wrapped + "\nThen stop.")).toEqual(["Inspect ", block, "\nThen stop."]);
      expect(chatParts({ CommandLine: wrapped, cwd: "/work" })).toEqual([block, { kind: "fields", rows: [["Cwd", "/work"]] }]);
    }
    expect(chatParts({ cmd: script })).toEqual([block]);
    expect(chatText(JSON.stringify({ CommandLine: raw }))).toBe("Command Line  " + script);
    expect(chatText(JSON.stringify("A\nB"))).toBe("A\nB");
    expect(chatText("printf '\\n'")).toBe("printf '\\n'");
    expect(chatText('"ordinary words"')).toBe('"ordinary words"');
    expect(chatText('Tell me about "a\\nb"')).toBe('Tell me about "a\\nb"');
  });

  it("renders structured inputs, including one object inside a list, as properties", () => {
    const value = { file_path: "src/app.ts", count: 0, ok: false, report: null, retryAfter: "2s" };
    const shown = [{ kind: "fields", rows: [["File path", "src/app.ts"], ["Count", "0"], ["Ok", "No"], ["Report", "—"], ["Retry After", "2s"]] }];
    expect(chatParts(value)).toEqual(shown);
    expect(chatParts(JSON.stringify([value]))).toEqual(shown);
    expect(chatParts("  " + JSON.stringify(value, null, 2) + "\n")).toEqual(shown);
  });

  it("keeps the full digits of measurements and IDs, string escapes and literal braces", () => {
    const text = chatText('{"job_id":12345678901234567890,"rate":-1.200e-3,"name":"alpha } [x] \\"5\\""}');
    expect(text).toContain("12345678901234567890");
    expect(text).toContain("-1.200e-3");
    expect(text).toContain('alpha } [x] "5"');
  });

  it("combines records and JSON lines into readable tables with missing cells", () => {
    const rows = results.map((r) => JSON.stringify(r)).join("\n");
    for (const input of [results, JSON.stringify(results), rows, fence(rows, "jsonl"), fence(JSON.stringify(results), ""), fence(rows).replace(/\n/g, "\r\n")]) {
      expect(chatParts(input)).toEqual([{ kind: "table", columns: ["Name", "Build ID", "Passed"], rows: [
        ["Alpha", "81", "—"], ["Beta", "—", "Yes"]
      ] }]);
    }
  });

  it("keeps question replies readable and strips hidden routing metadata", () => {
    const raw = "<send_user_message_question_reply>\n" +
      JSON.stringify([{ answer: "Use both", question: "Which?", questionItemId: '["internal","request-id",123]' }]) +
      "\n</send_user_message_question_reply>";
    expect(chatParts(raw)).toEqual([{ kind: "fields", rows: [["Question", "Which?"], ["Answer", "Use both"]] }]);
    expect(chatText(raw)).not.toMatch(/internal|request-id|[{}]/);
  });

  it("keeps ordinary code, citations, Markdown tasks, links and prose unchanged", () => {
    for (const source of ["See [1](https://example.com) and [2].", "Read row[0], list[1:4], obj[\"name\"] and map[key].",
      "- [ ] Open\n- [x] Closed", "if (ready) { run(); }", "See [12:01:07] for the update.",
      "The answer is [42] in that paper.", "A [link](https://example.org)", fence("const v = array[0];", "ts")]) {
      expect(chatParts(source, true)).toEqual([source]);
    }
  });

  it("supports mixed command output, escaped inputs, nested data and embedded code", () => {
    const raw = '{"elapsed_ms":25,"succeeded":true}';
    for (const s of [raw, JSON.stringify(raw), JSON.stringify({ result: raw }), "prefix " + raw + " suffix",
      "LOG " + raw.replace(/"/g, '\\"') + " tail", fence("echo '" + raw + "'", "sh")]) {
      const text = chatText(s);
      expect(text).toContain("Elapsed ms");
      expect(text).toContain("25");
      expect(text).not.toMatch(/[{}]|elapsed_ms/);
    }
    expect(chatText("LOG " + raw.replace(/"/g, '\\"') + " tail")).toMatch(/^LOG .* tail$/);
    expect(chatText(fence("echo '" + raw + "'", "sh"))).toContain("echo");
    expect(chatParts(fence("echo '" + raw + "'", "sh"))[0]).toMatchObject({ kind: "code", original: "echo '" + raw + "'" });
  });

  it("never falls back to encoded data when the end is missing or an export is invalid", () => {
    for (const s of ['{"status":"part…', '[{"items":', fence('{"ok":'), fence("invalid"), fence("null, true"), fence('"report": 1,\n"tail": 4')]) {
      expect(chatText(s)).toContain("Incomplete");
      expect(chatText(s)).not.toMatch(/[{}]|"report"|status/);
    }
    expect(chatText('{"ok":1} and {"oops":')).toContain("Ok");
    expect(chatText('[' + '{"item":['.repeat(9000) + '0' + ']}'.repeat(9000) + ']')).toContain("More nested");
  });

  it("limits large outputs and formats fields in patches", () => {
    const table = chatParts(Array.from({ length: 152 }, (_, i) => ({ index: i })))[0];
    if (typeof table === "string") throw Error();
    expect(dataText(table)).toContain("2 more rows");
    expect(chatDiffLine('+  "has_tests": true,')).toBe("+  Has tests  Yes");
    expect(chatDiffLine("- const v = lst[0];")).toBe("- const v = lst[0];");
  });
});
