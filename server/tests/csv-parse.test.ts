import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { CsvParseError, getCell, parseCsvText } from "../lib/csv-parse.js";

const templatePath = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../public/assets/contact-import-template.csv",
);

describe("csv parse", () => {
  it("parses the reference contact-import template", () => {
    const csv = readFileSync(templatePath, "utf8");
    const parsed = parseCsvText(csv, 100);
    expect(parsed.headers).toEqual(["Email", "First Name", "Last Name", "Company", "Phone"]);
    expect(parsed.rows).toHaveLength(2);
    expect(getCell(parsed.rows[0], parsed.headers, "Email")).toBe("alex@example.com");
    expect(getCell(parsed.rows[0], parsed.headers, "Company")).toBe("Example Company");
    expect(getCell(parsed.rows[1], parsed.headers, "Email")).toBe("only@example.com");
    expect(getCell(parsed.rows[1], parsed.headers, "First Name")).toBe("");
    expect(getCell(parsed.rows[1], parsed.headers, "Phone")).toBe("");
  });

  it("parses quoted commas", () => {
    const csv = `email,first\n"a@example.com","Tom, Jr"`;
    const parsed = parseCsvText(csv, 100);
    expect(parsed.headers).toEqual(["email", "first"]);
    expect(getCell(parsed.rows[0], parsed.headers, "first")).toBe("Tom, Jr");
  });

  it("parses escaped double quotes inside fields", () => {
    const csv = `email,company\n"a@example.com","Acme ""HQ"""`;
    const parsed = parseCsvText(csv, 100);
    expect(getCell(parsed.rows[0], parsed.headers, "company")).toBe('Acme "HQ"');
  });

  it("accepts email-only rows with blank optional cells", () => {
    const csv = "Email,First Name,Last Name,Company,Phone\nsolo@example.com,,,,\n";
    const parsed = parseCsvText(csv, 100);
    expect(parsed.rows).toEqual([["solo@example.com", "", "", "", ""]]);
  });

  it("parses UTF-8 BOM prefixed CSV", () => {
    const csv = "\uFEFFEmail,First Name\nbom@example.com,Bo\n";
    const parsed = parseCsvText(csv, 100);
    expect(parsed.headers).toEqual(["Email", "First Name"]);
    expect(parsed.rows[0]).toEqual(["bom@example.com", "Bo"]);
  });

  it("parses CRLF line endings", () => {
    const csv = "Email,First Name\r\ncrlf@example.com,Chris\r\n";
    const parsed = parseCsvText(csv, 100);
    expect(parsed.headers).toEqual(["Email", "First Name"]);
    expect(parsed.rows[0]).toEqual(["crlf@example.com", "Chris"]);
  });

  it("parses semicolon-delimited Excel exports", () => {
    const csv = "Email;First Name;Company\na@example.com;Alex;Acme\n";
    const parsed = parseCsvText(csv, 100);
    expect(parsed.headers).toEqual(["Email", "First Name", "Company"]);
    expect(parsed.rows[0]).toEqual(["a@example.com", "Alex", "Acme"]);
  });

  it("parses tab-delimited exports", () => {
    const csv = "Email\tFirst Name\na@example.com\tAlex\n";
    const parsed = parseCsvText(csv, 100);
    expect(parsed.headers).toEqual(["Email", "First Name"]);
    expect(parsed.rows[0]).toEqual(["a@example.com", "Alex"]);
  });

  it("normalizes curly/smart quotes used as field wrappers", () => {
    const csv = "Email,Name\n\u201Ca@example.com\u201D,\u201CTom, Jr\u201D\n";
    const parsed = parseCsvText(csv, 100);
    expect(parsed.rows[0]).toEqual(["a@example.com", "Tom, Jr"]);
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

  it("throws an actionable CsvParseError for malformed quotes", () => {
    expect(() => parseCsvText('email\n"bad', 100)).toThrow(CsvParseError);
    expect(() => parseCsvText('email\n"bad', 100)).toThrow(/invalid quoting|Escape double quotes/i);
  });

  it("parses large CSVs without Math.max spread RangeError", () => {
    const rowCount = 100_000;
    const lines = ["Email,First Name"];
    for (let i = 0; i < rowCount; i++) {
      lines.push(`user${i}@example.com,Name${i}`);
    }
    const parsed = parseCsvText(lines.join("\n"), 100);
    expect(parsed.headers).toEqual(["Email", "First Name"]);
    expect(parsed.rows).toHaveLength(100);
    expect(parsed.rows[0]).toEqual(["user0@example.com", "Name0"]);
    expect(parsed.rows[99]).toEqual(["user99@example.com", "Name99"]);
  });

  it("getCell returns empty string for missing columns", () => {
    expect(getCell(["a@example.com"], ["email"], "firstName")).toBe("");
  });
});
