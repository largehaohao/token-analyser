import { describe, expect, it } from "vitest";
import { escapeCsvCell, formatCsv } from "./csv";

describe("csv helpers", () => {
  it("leaves plain strings and numbers untouched", () => {
    expect(escapeCsvCell("gpt-5")).toBe("gpt-5");
    expect(escapeCsvCell(42)).toBe("42");
    expect(escapeCsvCell(null)).toBe("");
    expect(escapeCsvCell(undefined)).toBe("");
  });

  it("quotes cells containing commas, quotes, or newlines per RFC 4180", () => {
    expect(escapeCsvCell("a, b")).toBe('"a, b"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell("line1\nline2")).toBe('"line1\nline2"');
  });

  it("formats headers and rows into valid CSV lines", () => {
    const csv = formatCsv(
      ["model", "tokens", "note"],
      [
        ["gpt-5", 1200, "plain"],
        ["claude-4, fast", 3400, 'quoted "x"'],
      ],
    );
    expect(csv).toBe(
      'model,tokens,note\ngpt-5,1200,plain\n"claude-4, fast",3400,"quoted ""x"""',
    );
  });
});
