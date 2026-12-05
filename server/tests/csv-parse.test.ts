import { describe, expect, it } from "vitest";

import { CsvParseError, getCell, parseCsvText } from "../lib/csv-parse.js";

describe("csv parse", () => {
  it("parses quoted commas", () => {
    const csv = `email,first\n"a@example.com","Tom, Jr"`;
    const parsed = parseCsvText(csv, 100);
    expect(parsed.headers).toEqual(["email", "first"]);
    expect(getCell(parsed.rows[0], parsed.headers, "first")).toBe("Tom, Jr");
  });

  it("returns empty headers for empty input", () => {
    expect(parseCsvText("", 100)).toEqual({ headers: [], rows: [] });
  });

  it("returns headers with no data rows for header-only CSV", () => {
    expect(parseCsvText("email,firstName\n", 100)).toEqual({
      headers: ["email", "firstName"],
      rows: [],
    });
  });

  it("throws CsvParseError for malformed quotes", () => {
    expect(() => parseCsvText('email\n"bad', 100)).toThrow(CsvParseError);
  });

  it("getCell returns empty string for missing columns", () => {
    expect(getCell(["a@example.com"], ["email"], "firstName")).toBe("");
  });
});
