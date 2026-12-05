// @ts-nocheck
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  bulkContactActionSchema,
  CONTACT_LIMITS,
  isBulkMatchAll,
  listMembersBodySchema,
} from "../validation/contacts.js";

const recordAuditEvent = vi.fn();

vi.mock("../services/audit-log.js", () => ({
  recordAuditEvent: (...args: unknown[]) => recordAuditEvent(...args),
}));

import {
  BulkMatchAllTooLargeError,
  bulkDeleteByFilter,
  bulkSubscribeByFilter,
  bulkUnsubscribeByFilter,
  iterateMatchingContactIdChunks,
} from "../services/contacts.js";
import { addContactsToList, addContactsToListByFilter } from "../services/contact-lists.js";

function uuid(n: number) {
  const hex = n.toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
}

function collectStrings(value: unknown, out: string[] = [], seen = new Set<unknown>()): string[] {
  if (value == null) return out;
  if (typeof value === "string") {
    out.push(value);
    return out;
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    out.push(String(value));
    return out;
  }
  if (value instanceof Date) {
    out.push(value.toISOString());
    return out;
  }
  if (typeof value !== "object") return out;
  if (seen.has(value)) return out;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, seen);
    return out;
  }
  for (const item of Object.values(value as Record<string, unknown>)) {
    collectStrings(item, out, seen);
  }
  const symbols = Object.getOwnPropertySymbols(value);
  for (const sym of symbols) {
    collectStrings((value as Record<symbol, unknown>)[sym], out, seen);
  }
  return out;
}

type ContactFixture = {
  id: string;
  userId: string;
  email: string;
  subscriptionStatus: string;
  createdAt: Date;
};

function makeContacts(count: number, userId = "user-1"): ContactFixture[] {
  return Array.from({ length: count }, (_, index) => ({
    id: uuid(index + 1),
    userId,
    email: `c${index + 1}@example.com`,
    subscriptionStatus: "unknown",
    createdAt: new Date(Date.UTC(2024, 0, 1, 0, 0, index)),
  }));
}

function mockBulkDb(options: {
  contacts: ContactFixture[];
  suppressedEmails?: string[];
  lists?: { id: string; userId: string; name?: string }[];
  members?: { listId: string; contactId: string }[];
}) {
  const byId = new Map(options.contacts.map((contact) => [contact.id, { ...contact }]));
  const suppressed = new Set((options.suppressedEmails ?? []).map((email) => email.toLowerCase()));
  const lists = (options.lists ?? []).map((list) => ({
    ...list,
    name: list.name ?? "List",
    description: "",
    isTestList: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  }));
  const members = options.members ?? [];

  function allContacts() {
    return [...byId.values()].sort((a, b) => {
      const byDate = b.createdAt.getTime() - a.createdAt.getTime();
      if (byDate !== 0) return byDate;
      return b.id < a.id ? -1 : b.id > a.id ? 1 : 0;
    });
  }

  function extractUuids(condition: unknown) {
    return collectStrings(condition).filter((value) => /^[0-9a-f-]{36}$/i.test(value));
  }

  function applyKeyset(rows: ContactFixture[], condition: unknown) {
    const strings = collectStrings(condition);
    const dates = strings
      .map((value) => {
        const parsed = Date.parse(value);
        return Number.isNaN(parsed) ? null : new Date(parsed);
      })
      .filter((value): value is Date => value != null);
    const ids = extractUuids(condition).filter((id) => byId.has(id) || id.startsWith("00000000-0000-4000-8000-"));
    if (dates.length === 0 || ids.length === 0) return rows;
    const cursorCreatedAt = dates[dates.length - 1]!;
    const cursorId = ids[ids.length - 1]!;
    return rows.filter(
      (row) =>
        row.createdAt.getTime() < cursorCreatedAt.getTime() ||
        (row.createdAt.getTime() === cursorCreatedAt.getTime() && row.id < cursorId),
    );
  }

  function resolveByIds(condition: unknown) {
    const ids = extractUuids(condition);
    if (ids.length === 0) return allContacts();
    const idSet = new Set(ids);
    return allContacts().filter((row) => idSet.has(row.id));
  }

  const db = {
    select: vi.fn((fields?: Record<string, unknown>) => {
      const selectingCount = Boolean(fields && "count" in fields);
      const selectingId = Boolean(fields && "id" in fields);
      const selectingCreatedAt = Boolean(fields && "createdAt" in fields);
      const selectingEmail = Boolean(fields && "email" in fields);
      const selectingContactId = Boolean(fields && "contactId" in fields);
      let tableKind: "contacts" | "suppressions" | "lists" | "members" = "contacts";

      const chain: Record<string, unknown> = {};
      chain.from = vi.fn((table: unknown) => {
        const blob = collectStrings(table).join(" ").toLowerCase();
        if (blob.includes("suppression")) tableKind = "suppressions";
        else if (blob.includes("contact_list_members") || blob.includes("list_id")) tableKind = "members";
        else if (blob.includes("contact_lists") || blob.includes("is_test_list")) tableKind = "lists";
        else tableKind = "contacts";
        // Prefer Symbol description / name if available
        const name = (table as { [key: symbol]: unknown })?.[Symbol.for("drizzle:Name")];
        if (typeof name === "string") {
          if (name.includes("suppression")) tableKind = "suppressions";
          else if (name.includes("contact_list_members")) tableKind = "members";
          else if (name.includes("contact_lists")) tableKind = "lists";
          else if (name.includes("contacts")) tableKind = "contacts";
        }
        return chain;
      });
      chain.innerJoin = vi.fn(() => chain);
      chain.groupBy = vi.fn(() => chain);
      chain.where = vi.fn((condition: unknown) => {
        const run = async () => {
          if (tableKind === "suppressions") {
            return [...byId.values()]
              .filter((row) => suppressed.has(row.email.toLowerCase()))
              .map((row) => ({ userId: row.userId, email: row.email, id: "suppressed" }));
          }
          if (tableKind === "lists") {
            const ids = extractUuids(condition);
            return lists.filter((list) => ids.length === 0 || ids.includes(list.id));
          }
          if (tableKind === "members") {
            if (selectingContactId) {
              const listIds = extractUuids(condition);
              return members
                .filter((member) => listIds.length === 0 || listIds.includes(member.listId))
                .map((member) => ({ contactId: member.contactId }));
            }
            return members;
          }
          if (selectingCount) return [{ count: byId.size }];
          if (selectingEmail) {
            return resolveByIds(condition).map((row) => ({
              id: row.id,
              userId: row.userId,
              email: row.email,
              subscriptionStatus: row.subscriptionStatus,
            }));
          }
          let rows = applyKeyset(allContacts(), condition);
          // When the condition enumerates specific contact ids (chunk apply), prefer that set.
          const explicitIds = extractUuids(condition).filter((id) => byId.has(id));
          if (explicitIds.length > 0 && !selectingCreatedAt) {
            rows = resolveByIds(condition);
          }
          if (selectingId) {
            return rows.map((row) =>
              selectingCreatedAt ? { id: row.id, createdAt: row.createdAt } : { id: row.id },
            );
          }
          return rows;
        };

        const limited = {
          then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
            run().then(resolve, reject),
          orderBy: vi.fn(() => limited),
          limit: vi.fn((count: number) => ({
            then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
              run()
                .then((rows) => rows.slice(0, count))
                .then(resolve, reject),
            offset: vi.fn(async (offset: number) => (await run()).slice(offset, offset + count)),
          })),
        };
        return Object.assign(run(), limited);
      });
      chain.orderBy = vi.fn(() => chain);
      chain.limit = vi.fn(async (count: number) => {
        if (tableKind === "lists") return lists.slice(0, count);
        return allContacts().slice(0, count);
      });
      return chain;
    }),
    insert: vi.fn(() => {
      const insertChain: Record<string, unknown> = {
        values: vi.fn((values: unknown) => {
          const rows = Array.isArray(values) ? values : [values];
          for (const row of rows) {
            if (row && typeof row === "object" && "listId" in row && "contactId" in row) {
              const member = row as { listId: string; contactId: string };
              if (
                !members.some(
                  (existing) => existing.listId === member.listId && existing.contactId === member.contactId,
                )
              ) {
                members.push({ listId: member.listId, contactId: member.contactId });
              }
            }
          }
          return insertChain;
        }),
        onConflictDoNothing: vi.fn(async () => undefined),
        onConflictDoUpdate: vi.fn(async () => undefined),
      };
      return insertChain;
    }),
    update: vi.fn(() => ({
      set: vi.fn((values: Record<string, unknown>) => ({
        where: vi.fn(async (condition: unknown) => {
          for (const id of extractUuids(condition)) {
            const existing = byId.get(id);
            if (!existing) continue;
            if (typeof values.subscriptionStatus === "string") {
              existing.subscriptionStatus = values.subscriptionStatus;
            }
            byId.set(id, existing);
          }
          return undefined;
        }),
      })),
    })),
    delete: vi.fn(() => {
      let whereCondition: unknown;
      const deleteChain = {
        where: vi.fn((condition: unknown) => {
          whereCondition = condition;
          return deleteChain;
        }),
        returning: vi.fn(async () => {
          const removed = [];
          for (const id of extractUuids(whereCondition)) {
            const existing = byId.get(id);
            if (!existing) continue;
            byId.delete(id);
            removed.push({ id, userId: existing.userId });
          }
          return removed;
        }),
      };
      return deleteChain;
    }),
  };

  return { db, byId, members, lists };
}

describe("bulk matchAll validation", () => {
  it("discriminates matchAll filters from contactIds bodies", () => {
    const matchAll = bulkContactActionSchema.parse({
      matchAll: true,
      status: "unsubscribed",
      scope: "all",
    });
    expect(isBulkMatchAll(matchAll)).toBe(true);

    const byIds = bulkContactActionSchema.parse({
      contactIds: [uuid(1), uuid(2)],
    });
    expect(isBulkMatchAll(byIds)).toBe(false);

    expect(
      bulkContactActionSchema.safeParse({
        contactIds: Array.from({ length: CONTACT_LIMITS.bulkMaxIds + 1 }, (_, i) => uuid(i + 1)),
      }).success,
    ).toBe(false);

    expect(listMembersBodySchema.parse({ matchAll: true, q: "acme" })).toMatchObject({ matchAll: true });
  });
});

describe("bulk matchAll services", () => {
  beforeEach(() => {
    recordAuditEvent.mockReset();
    recordAuditEvent.mockResolvedValue(undefined);
  });

  it("subscribes more than 200 matching contacts and skips suppressed", async () => {
    const fixtures = makeContacts(250);
    fixtures[0]!.email = "blocked@example.com";
    const { db, byId } = mockBulkDb({
      contacts: fixtures,
      suppressedEmails: ["blocked@example.com"],
    });

    const result = await bulkSubscribeByFilter(db as never, "user-1", {}, "actor-1");

    expect(result.matched).toBe(250);
    expect(result.updated).toBe(249);
    expect(result.skipped).toEqual([{ id: uuid(1), reason: "suppressed" }]);
    expect([...byId.values()].filter((row) => row.subscriptionStatus === "subscribed")).toHaveLength(249);
  });

  it("unsubscribes and deletes beyond the first 200 matches across chunks", async () => {
    const fixtures = makeContacts(220);
    const { db, byId } = mockBulkDb({ contacts: fixtures });

    const chunks: number[] = [];
    for await (const chunk of iterateMatchingContactIdChunks(db as never, "user-1", {}, 80)) {
      chunks.push(chunk.ids.length);
      expect(chunk.total).toBe(220);
    }
    expect(chunks).toEqual([80, 80, 60]);

    const unsubscribed = await bulkUnsubscribeByFilter(db as never, "user-1", {}, "actor-1");
    expect(unsubscribed.matched).toBe(220);
    expect(unsubscribed.updated).toBe(220);
    expect(unsubscribed.skipped).toBe(0);

    const deleted = await bulkDeleteByFilter(db as never, "user-1", {}, "actor-1");
    expect(deleted.matched).toBe(220);
    expect(deleted.deleted).toBe(220);
    expect(byId.size).toBe(0);
  });

  it("skips already-unsubscribed contacts without duplicate consent withdrawals", async () => {
    const fixtures = makeContacts(5);
    fixtures[0]!.subscriptionStatus = "unsubscribed";
    fixtures[1]!.subscriptionStatus = "unsubscribed";
    fixtures[2]!.subscriptionStatus = "subscribed";
    const { db, byId } = mockBulkDb({ contacts: fixtures });

    const consentInserts: unknown[] = [];
    const originalInsert = db.insert;
    db.insert = vi.fn((table?: unknown) => {
      const chain = originalInsert(table);
      const originalValues = chain.values as (values: unknown) => unknown;
      chain.values = vi.fn((values: unknown) => {
        const rows = Array.isArray(values) ? values : [values];
        if (rows.some((row) => row && typeof row === "object" && "eventType" in row)) {
          consentInserts.push(...rows);
        }
        return originalValues(values);
      });
      return chain;
    });

    const result = await bulkUnsubscribeByFilter(db as never, "user-1", {}, "actor-1");

    expect(result).toEqual({ matched: 5, updated: 3, skipped: 2 });
    expect([...byId.values()].filter((row) => row.subscriptionStatus === "unsubscribed")).toHaveLength(5);
    expect(consentInserts).toHaveLength(3);
    expect(
      consentInserts.every(
        (row) => row && typeof row === "object" && (row as { eventType: string }).eventType === "consent_withdrawn",
      ),
    ).toBe(true);
  });

  it("adds matching contacts to a list idempotently with onConflictDoNothing", async () => {
    const fixtures = makeContacts(210);
    const listId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const { db, members } = mockBulkDb({
      contacts: fixtures,
      lists: [{ id: listId, userId: "user-1" }],
      members: [{ listId, contactId: uuid(1) }],
    });

    const first = await addContactsToListByFilter(db as never, "user-1", listId, {});
    expect(first).toMatchObject({ matched: 210, added: 209, skipped: 1 });
    expect(members).toHaveLength(210);

    const second = await addContactsToList(db as never, "user-1", listId, [uuid(1), uuid(2)]);
    expect(second).toMatchObject({ added: 0, skipped: 2 });
    expect(members).toHaveLength(210);
  });

  it("rejects matchAll sets above the soft ceiling", async () => {
    const fixtures = makeContacts(3);
    const { db } = mockBulkDb({ contacts: fixtures });
    const originalSelect = db.select;
    db.select = vi.fn((fields?: Record<string, unknown>) => {
      if (fields && "count" in fields) {
        return {
          from: () => ({
            where: async () => [{ count: CONTACT_LIMITS.bulkMatchAllMax + 1 }],
          }),
        };
      }
      return originalSelect(fields);
    });

    await expect(bulkSubscribeByFilter(db as never, "user-1", {}, "actor-1")).rejects.toBeInstanceOf(
      BulkMatchAllTooLargeError,
    );
  });
});
