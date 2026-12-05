import { beforeEach, describe, expect, it, vi } from "vitest";

import { permissionForRequest } from "../auth/permissions.js";
import { CsvParseError } from "../lib/csv-parse.js";
import {
  executeCsvImport,
  IMPORT_DB_CHUNK_SIZE,
  previewCsvImport,
} from "../services/contact-import.js";
import { csvColumnMappingSchema } from "../validation/contact-import.js";

const recordAuditEvent = vi.fn();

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
 * Mock db for batched contact-import selects/inserts.
 * Selects resolve by table (contacts vs suppressions) and return matching emails from the where clause.
 */
function mockImportDb(options?: {
  existingEmails?: string[];
  suppressedEmails?: string[];
  failOnSelect?: "existing" | "suppressed";
  conflictEmails?: string[];
}) {
  const existing = new Set((options?.existingEmails ?? []).map((e) => e.toLowerCase()));
  const suppressed = new Set((options?.suppressedEmails ?? []).map((e) => e.toLowerCase()));
  const conflicts = new Set((options?.conflictEmails ?? []).map((e) => e.toLowerCase()));
  const inserts: Array<Record<string, unknown>> = [];
  let selectCount = 0;
  let insertCount = 0;

  const db = {
    select: vi.fn(() => {
      selectCount += 1;
      let lookup: "existing" | "suppressed" = "existing";
      const chain = {
        from: vi.fn((table: unknown) => {
          const blob = collectStrings(table).join(" ").toLowerCase();
          lookup = blob.includes("suppression") ? "suppressed" : "existing";
          return chain;
        }),
        where: vi.fn(async (condition: unknown) => {
          const whereEmails = collectStrings(condition)
            .filter((value) => value.includes("@"))
            .map((value) => value.toLowerCase());

          if (lookup === "existing") {
            if (options?.failOnSelect === "existing") {
              throw new Error("existing lookup failed");
            }
            return whereEmails.filter((email) => existing.has(email)).map((email) => ({ email }));
          }
          if (options?.failOnSelect === "suppressed") {
            throw new Error("suppression lookup failed");
          }
          return whereEmails.filter((email) => suppressed.has(email)).map((email) => ({ email }));
        }),
      };
      return chain;
    }),
    insert: vi.fn(() => {
      insertCount += 1;
      let lastBatch: Record<string, unknown>[] = [];
      const insertChain = {
        values: vi.fn((values: Record<string, unknown> | Record<string, unknown>[]) => {
          lastBatch = Array.isArray(values) ? values : [values];
          inserts.push(...lastBatch);
          return insertChain;
        }),
        onConflictDoNothing: vi.fn(() => insertChain),
        returning: vi.fn(async () =>
          lastBatch
            .filter((row) => !conflicts.has(String(row.email ?? "").toLowerCase()))
            .map((row) => {
              const email = String(row.email ?? "").toLowerCase();
              existing.add(email);
              return { email };
            }),
        ),
      };
      return insertChain;
    }),
  };

  return {
    db,
    inserts,
    getSelectCount: () => selectCount,
    getInsertCount: () => insertCount,
  };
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
      subscriptionStatus: "unknown",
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

  it("counts insert conflicts as duplicates for safe retries", async () => {
    const { db, inserts } = mockImportDb({
      conflictEmails: ["race@example.com"],
    });
    const result = await executeCsvImport(
      db as never,
      "user-1",
      "email\nrace@example.com\nnew@example.com\n",
      { email: "email" },
    );

    expect(result.imported).toBe(1);
    expect(result.duplicates).toBe(1);
    expect(inserts).toHaveLength(2);
  });

  it("turns batched select failures into row errors instead of throwing", async () => {
    const { db } = mockImportDb({ failOnSelect: "existing" });
    const result = await executeCsvImport(
      db as never,
      "user-1",
      "email\na@example.com\nb@example.com\n",
      { email: "email" },
    );
    expect(result.invalid).toBe(2);
    expect(result.errors.every((error) => /existing contact/i.test(error.message))).toBe(true);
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

  it("batches DB work for large imports well below 3N round trips", async () => {
    const rowCount = 2000;
    const lines = ["email", ...Array.from({ length: rowCount }, (_, i) => `user${i}@example.com`)];
    const { db, getSelectCount, getInsertCount } = mockImportDb();
    const result = await executeCsvImport(db as never, "user-1", `${lines.join("\n")}\n`, {
      email: "email",
    });

    expect(result.imported).toBe(rowCount);
    const selectCount = getSelectCount();
    const insertCount = getInsertCount();
    const expectedChunks = Math.ceil(rowCount / IMPORT_DB_CHUNK_SIZE);
    // 2 selects (contacts + suppressions) + 1 insert per chunk
    expect(selectCount).toBe(expectedChunks * 2);
    expect(insertCount).toBe(expectedChunks);
    expect(selectCount + insertCount).toBeLessThan(rowCount);
    expect(selectCount + insertCount).toBeLessThan(rowCount * 0.1);
  });
});
