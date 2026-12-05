// @ts-nocheck
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CONTACT_LIMITS } from "../validation/contacts.js";

const recordAuditEvent = vi.fn();

vi.mock("../services/audit-log.js", () => ({
  recordAuditEvent: (...args: unknown[]) => recordAuditEvent(...args),
}));

import {
  bulkSubscribeContacts,
  listContactIds,
  subscribeContact,
} from "../services/contacts.js";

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
  return out;
}

type ContactFixture = {
  id: string;
  userId: string;
  email: string;
  subscriptionStatus: string;
};

function asContactRow(contact: ContactFixture) {
  return {
    ...contact,
    firstName: "",
    lastName: "",
    company: "",
    phone: "",
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function mockContactsDb(options: {
  contacts: ContactFixture[];
  suppressedEmails?: string[];
}) {
  const suppressed = new Set((options.suppressedEmails ?? []).map((email) => email.toLowerCase()));
  const byId = new Map(options.contacts.map((contact) => [contact.id, { ...contact }]));

  function resolveRows(condition: unknown) {
    const ids = collectStrings(condition).filter((value) => /^[0-9a-f-]{36}$/i.test(value));
    const emails = collectStrings(condition)
      .filter((value) => value.includes("@"))
      .map((value) => value.toLowerCase());
    let rows = [...byId.values()];
    if (ids.length > 0) rows = rows.filter((row) => ids.includes(row.id));
    if (emails.length > 0) rows = rows.filter((row) => emails.includes(row.email.toLowerCase()));
    return rows;
  }

  const db = {
    select: vi.fn((fields?: Record<string, unknown>) => {
      const selectingIdOnly = Boolean(fields && "id" in fields && Object.keys(fields).length === 1);
      const selectingCount = Boolean(fields && "count" in fields);
      let fromSuppression = false;

      const chain: Record<string, unknown> = {};
      chain.from = vi.fn((table: unknown) => {
        const blob = collectStrings(table).join(" ").toLowerCase();
        fromSuppression = blob.includes("suppression");
        return chain;
      });
      chain.where = vi.fn((condition: unknown) => {
        const run = async () => {
          if (fromSuppression) {
            const email = collectStrings(condition)
              .find((value) => value.includes("@"))
              ?.toLowerCase();
            return email && suppressed.has(email) ? [{ id: "suppressed" }] : [];
          }
          if (selectingCount) return [{ count: byId.size }];
          const rows = resolveRows(condition).map(asContactRow);
          if (selectingIdOnly) return rows.map((row) => ({ id: row.id }));
          return rows;
        };
        const promise = run();
        const limited = {
          limit: vi.fn(async (count: number) => (await run()).slice(0, count)),
          orderBy: vi.fn(() => ({
            limit: vi.fn(async (count: number) => (await run()).slice(0, count)),
          })),
        };
        return Object.assign(promise, limited);
      });
      chain.orderBy = vi.fn(() => chain);
      chain.limit = vi.fn(async (count: number) => [...byId.values()].slice(0, count).map(asContactRow));
      return chain;
    }),
    insert: vi.fn(() => ({
      values: vi.fn(async () => undefined),
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => {
        const updateChain = {
          where: vi.fn(() => updateChain),
          returning: vi.fn(async (condition?: unknown) => {
            void condition;
            return [];
          }),
        };
        updateChain.where = vi.fn((condition: unknown) => {
          updateChain.returning = vi.fn(async () => {
            const id = collectStrings(condition).find((value) => /^[0-9a-f-]{36}$/i.test(value));
            if (!id) return [];
            const existing = byId.get(id);
            if (!existing) return [];
            existing.subscriptionStatus = "subscribed";
            byId.set(id, existing);
            return [asContactRow(existing)];
          });
          return updateChain;
        });
        return updateChain;
      }),
    })),
  };

  return { db, byId };
}

describe("contact subscribe and id listing", () => {
  beforeEach(() => {
    recordAuditEvent.mockReset();
    recordAuditEvent.mockResolvedValue(undefined);
  });

  it("subscribes contacts and skips suppressed emails", async () => {
    const { db } = mockContactsDb({
      contacts: [
        {
          id: "11111111-1111-1111-1111-111111111111",
          userId: "user-1",
          email: "ok@example.com",
          subscriptionStatus: "unknown",
        },
        {
          id: "22222222-2222-2222-2222-222222222222",
          userId: "user-1",
          email: "blocked@example.com",
          subscriptionStatus: "unsubscribed",
        },
      ],
      suppressedEmails: ["blocked@example.com"],
    });

    const ok = await subscribeContact(
      db as never,
      "user-1",
      "11111111-1111-1111-1111-111111111111",
      "actor-1",
    );
    expect(ok.changed).toBe(true);
    expect(ok.skipped).toBeNull();
    expect(ok.contact?.subscriptionStatus).toBe("subscribed");

    const bulk = await bulkSubscribeContacts(
      db as never,
      "user-1",
      ["11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"],
      "actor-1",
    );
    expect(bulk.updated).toBe(0);
    expect(bulk.skipped).toEqual([
      { id: "22222222-2222-2222-2222-222222222222", reason: "suppressed" },
    ]);
  });

  it("lists contact ids with total and truncation metadata", async () => {
    const fixtures = [
      {
        id: "11111111-1111-1111-1111-111111111111",
        userId: "user-1",
        email: "a@example.com",
        subscriptionStatus: "unknown",
      },
      {
        id: "22222222-2222-2222-2222-222222222222",
        userId: "user-1",
        email: "b@example.com",
        subscriptionStatus: "unknown",
      },
      {
        id: "33333333-3333-3333-3333-333333333333",
        userId: "user-1",
        email: "c@example.com",
        subscriptionStatus: "unknown",
      },
    ];
    const { db } = mockContactsDb({ contacts: fixtures });

    const result = await listContactIds(db as never, "user-1", { limit: 2 });
    expect(result.contactIds).toHaveLength(2);
    expect(result.total).toBe(3);
    expect(result.truncated).toBe(true);
    expect(CONTACT_LIMITS.bulkMaxIds).toBe(200);
  });
});
