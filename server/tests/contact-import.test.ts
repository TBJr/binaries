import { beforeEach, describe, expect, it, vi } from "vitest";

import { permissionForRequest } from "../auth/permissions.js";
import { CsvParseError } from "../lib/csv-parse.js";
import { executeCsvImport, previewCsvImport } from "../services/contact-import.js";
import { csvColumnMappingSchema } from "../validation/contact-import.js";

const recordAuditEvent = vi.fn(async () => undefined);

vi.mock("../services/audit-log.js", () => ({
  recordAuditEvent: (...args: unknown[]) => recordAuditEvent(...args),
}));

function collectStrings(value: unknown, out: string[] = [], seen = new Set<unknown>()): string[] {
  if (value == null) return out;
  if (typeof value === "string") {
    out.push(value);
    return out;
  }
  if (typeof value !== "object") return out;
  if (seen.has(value)) return out;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, seen);
    return out;
  }
  const record = value as Record<string | symbol, unknown>;
  for (const item of Object.values(record)) {
    collectStrings(item, out, seen);
  }
  for (const key of Object.getOwnPropertySymbols(record)) {
    collectStrings(record[key], out, seen);
  }
  return out;
}

/**
 * Mock db for contact-import select/insert sequence.
 * Select #1 per candidate row: contacts existence. Select #2: suppressions.
 */
function mockImportDb(options?: {
  existingEmails?: string[];
  suppressedEmails?: string[];
  failOnSelect?: "existing" | "suppressed";
}) {
  const existing = new Set((options?.existingEmails ?? []).map((e) => e.toLowerCase()));
  const suppressed = new Set((options?.suppressedEmails ?? []).map((e) => e.toLowerCase()));
  const inserts: Array<Record<string, unknown>> = [];
  let lookup: "existing" | "suppressed" = "existing";
  let lastEmail = "";

  const db = {
    select: vi.fn(() => {
      const chain = {
        from: vi.fn((table: unknown) => {
          const blob = collectStrings(table).join(" ").toLowerCase();
          lookup = blob.includes("suppression") ? "suppressed" : "existing";
          return chain;
        }),
        where: vi.fn((condition: unknown) => {
          const email = collectStrings(condition).find((value) => value.includes("@"));
          if (email) lastEmail = email.toLowerCase();
          return chain;
        }),
        limit: vi.fn(async () => {
          if (lookup === "existing") {
            if (options?.failOnSelect === "existing") {
              throw new Error("existing lookup failed");
            }
            return existing.has(lastEmail) ? [{ id: "existing" }] : [];
          }
          if (options?.failOnSelect === "suppressed") {
            throw new Error("suppression lookup failed");
          }
          return suppressed.has(lastEmail) ? [{ id: "suppressed" }] : [];
        }),
      };
      return chain;
    }),
    insert: vi.fn(() => ({
      values: vi.fn(async (values: Record<string, unknown>) => {
        inserts.push(values);
      }),
    })),
  };

  return { db, inserts };
}

describe("contact CSV import", () => {
  beforeEach(() => {
    recordAuditEvent.mockReset();
    recordAuditEvent.mockResolvedValue(undefined);
  });

  it("maps import routes to contacts.import", () => {
    expect(permissionForRequest("/api/contacts/import", "POST")).toBe("contacts.import");
    expect(permissionForRequest("/api/contacts/import/preview", "POST")).toBe("contacts.import");
    expect(permissionForRequest("/api/contacts", "POST")).toBe("contacts.create");
  });

  it("treats blank optional mapping fields as omitted", () => {
    const parsed = csvColumnMappingSchema.parse({
      email: " Email ",
      firstName: "",
      lastName: "   ",
      company: undefined,
      phone: "Phone",
    });
    expect(parsed).toEqual({
      email: "Email",
      firstName: undefined,
      lastName: undefined,
      company: undefined,
      phone: "Phone",
    });
  });

  it("previews an email-only CSV", () => {
    const preview = previewCsvImport("email\na@example.com\nb@example.com\n");
    expect(preview.headers).toEqual(["email"]);
    expect(preview.previewRows).toEqual([["a@example.com"], ["b@example.com"]]);
    expect(preview.totalDataRows).toBe(2);
  });

  it("surfaces malformed CSV as CsvParseError from preview", () => {
    expect(() => previewCsvImport('email\n"unclosed')).toThrow(CsvParseError);
  });

  it("imports email-only rows and skips blank optional columns", async () => {
    const { db, inserts } = mockImportDb();
    const result = await executeCsvImport(
      db as never,
      "user-1",
      "email\nok@example.com\nbad\n",
      { email: "email", firstName: "", lastName: undefined },
      "actor-1",
    );

    expect(result.imported).toBe(1);
    expect(result.invalid).toBe(1);
    expect(result.errors).toEqual([{ row: 3, message: "Invalid email" }]);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({
      email: "ok@example.com",
      firstName: "",
      lastName: "",
      company: "",
      phone: "",
      userId: "user-1",
    });
    expect(recordAuditEvent).toHaveBeenCalled();
  });

  it("imports when optional columns are present or blank in the CSV", async () => {
    const { db, inserts } = mockImportDb();
    const result = await executeCsvImport(
      db as never,
      "user-1",
      "email,firstName,company\nalice@example.com,Alice,\nbob@example.com,,Acme\n",
      { email: "email", firstName: "firstName", company: "company" },
    );

    expect(result.imported).toBe(2);
    expect(inserts[0]).toMatchObject({ firstName: "Alice", company: "" });
    expect(inserts[1]).toMatchObject({ firstName: "", company: "Acme" });
  });

  it("counts duplicates and suppressions without throwing", async () => {
    const { db, inserts } = mockImportDb({
      existingEmails: ["dup@example.com"],
      suppressedEmails: ["sub@example.com"],
    });
    const result = await executeCsvImport(
      db as never,
      "user-1",
      "email\ndup@example.com\nsub@example.com\n",
      { email: "email" },
    );

    expect(result.duplicates).toBe(1);
    expect(result.imported).toBe(1);
    expect(result.suppressed).toBe(1);
    expect(inserts[0]).toMatchObject({
      email: "sub@example.com",
      subscriptionStatus: "unsubscribed",
    });
  });

  it("turns select failures into row errors instead of throwing", async () => {
    const { db } = mockImportDb({ failOnSelect: "existing" });
    const result = await executeCsvImport(
      db as never,
      "user-1",
      "email\na@example.com\n",
      { email: "email" },
    );
    expect(result.invalid).toBe(1);
    expect(result.errors[0]?.message).toMatch(/existing contact/i);
  });

  it("returns import results when audit logging fails", async () => {
    recordAuditEvent.mockRejectedValueOnce(new Error("audit down"));
    const { db, inserts } = mockImportDb();
    const result = await executeCsvImport(
      db as never,
      "user-1",
      "email\na@example.com\n",
      { email: "email" },
    );
    expect(result.imported).toBe(1);
    expect(inserts).toHaveLength(1);
  });
});
