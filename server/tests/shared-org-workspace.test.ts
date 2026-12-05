import { describe, expect, it } from "vitest";

import { ROLE_TEMPLATES, permissionForRequest } from "../auth/permissions.js";
import {
  ORG_WORKSPACE_USER_ID,
  resolveCampaignOwnerId,
  resolveRecipientOwnerId,
} from "../lib/org-workspace.js";
import { permissionsForUser } from "../services/access-control.js";
import { createCampaign, listCampaigns } from "../services/campaigns.js";
import { serializeCampaignEvent as serializeEvent } from "../services/campaign-audit.js";

function emptyRoleLookupDb() {
  return {
    select: () => ({
      from: () => ({
        innerJoin: () => ({
          where: async () => [],
        }),
        where: async () => [],
      }),
    }),
  };
}

describe("shared org role templates", () => {
  it("lets campaign managers update shared recipients and lists", () => {
    const perms = ROLE_TEMPLATES["campaign-manager"].permissions;
    expect(perms).toContain("contacts.update");
    expect(perms).toContain("lists.create");
    expect(perms).toContain("lists.update");
    expect(perms).not.toContain("contacts.delete");
    expect(perms).not.toContain("lists.delete");
    expect(perms).not.toContain("campaigns.delete");
  });

  it("keeps destructive deletes on super-admin only via templates", () => {
    expect(ROLE_TEMPLATES.admin.permissions).not.toContain("contacts.delete");
    expect(ROLE_TEMPLATES.admin.permissions).toContain("contacts.export");
    expect(ROLE_TEMPLATES.viewer.permissions).not.toContain("contacts.update");
    expect(ROLE_TEMPLATES.viewer.permissions).toContain("contacts.read");
    expect(ROLE_TEMPLATES.viewer.permissions).toContain("campaigns.read");
  });

  it("returns template permissions without stripping recipient mutations", async () => {
    const permissions = await permissionsForUser(emptyRoleLookupDb() as never, {
      id: "cm-1",
      role: "campaign-manager",
    });
    expect(permissions.has("contacts.update")).toBe(true);
    expect(permissions.has("lists.update")).toBe(true);
    expect(permissions.has("campaigns.create")).toBe(true);
    expect(permissions.has("contacts.delete")).toBe(false);
  });

  it("denies viewer mutate permissions while allowing read", async () => {
    const permissions = await permissionsForUser(emptyRoleLookupDb() as never, {
      id: "viewer-1",
      role: "viewer",
    });
    expect(permissions.has("contacts.read")).toBe(true);
    expect(permissions.has("campaigns.read")).toBe(true);
    expect(permissions.has("contacts.update")).toBe(false);
    expect(permissions.has("campaigns.create")).toBe(false);
    expect(permissionForRequest("/api/contacts/x", "PATCH")).toBe("contacts.update");
    expect(permissionForRequest("/api/campaigns", "POST")).toBe("campaigns.create");
  });
});

describe("shared campaign ownership", () => {
  it("creates campaigns under the workspace owner while recording the actor", async () => {
    const inserted: Record<string, unknown>[] = [];
    const events: Record<string, unknown>[] = [];
    const db = {
      insert: () => ({
        values: (value: Record<string, unknown>) => {
          if ("eventType" in value) {
            events.push(value);
            return { returning: async () => [value] };
          }
          inserted.push(value);
          return {
            returning: async () => [
              {
                ...value,
                revision: 1,
                status: "draft",
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ],
          };
        },
      }),
    };

    const ownerId = resolveCampaignOwnerId({ id: "creator-1", role: "campaign-manager" });
    const row = await createCampaign(
      db as never,
      ownerId,
      { name: "Shared launch" },
      "creator-1",
    );

    expect(ownerId).toBe(ORG_WORKSPACE_USER_ID);
    expect(row.userId).toBe(ORG_WORKSPACE_USER_ID);
    expect(inserted[0]?.userId).toBe(ORG_WORKSPACE_USER_ID);
    expect(events[0]?.actorUserId).toBe("creator-1");
  });

  it("lists campaigns for any teammate using the shared owner id", async () => {
    const sharedCampaign = {
      id: "camp-1",
      userId: ORG_WORKSPACE_USER_ID,
      name: "Team campaign",
      description: "",
      status: "draft",
      revision: 1,
      updatedAt: new Date(),
      createdAt: new Date(),
      eligibleRecipientCount: 0,
      scheduledAt: null,
      scheduleTimezone: null,
      senderName: null,
      senderEmail: null,
      subject: null,
      bodyHtml: null,
      bodyText: null,
      contentJson: null,
      contentRevision: 0,
      sourceDraftId: null,
      queueGeneration: 0,
      queuePaused: false,
      enqueuedAt: null,
    };

    const listDb = {
      select: (fields?: Record<string, unknown>) => {
        const isCount = Boolean(fields && "count" in fields);
        return {
          from: () => ({
            where: () => {
              if (isCount) {
                return Promise.resolve([{ count: 1 }]);
              }
              return {
                orderBy: () => ({
                  limit: () => ({
                    offset: async () => [sharedCampaign],
                  }),
                }),
              };
            },
          }),
        };
      },
    };

    const viewerOwner = resolveCampaignOwnerId({ id: "viewer-2", role: "viewer" });
    const result = await listCampaigns(listDb as never, viewerOwner, { page: 1, limit: 25 });
    expect(viewerOwner).toBe(ORG_WORKSPACE_USER_ID);
    expect(result.campaigns).toHaveLength(1);
    expect(result.campaigns[0]?.id).toBe("camp-1");
    expect(result.pagination.total).toBe(1);
  });
});

describe("campaign event actor serialization", () => {
  it("includes actor identity when provided", () => {
    const serialized = serializeEvent(
      {
        id: "evt-1",
        campaignId: "camp-1",
        actorUserId: "user-42",
        eventType: "campaign_created",
        metadata: null,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      } as never,
      { actorEmail: "alice@example.com", actorName: "Alice" },
    );
    expect(serialized.actorUserId).toBe("user-42");
    expect(serialized.actorEmail).toBe("alice@example.com");
    expect(serialized.actorName).toBe("Alice");
  });
});

describe("recipient owner sharing", () => {
  it("gives create and read actors the same recipient owner", () => {
    const creator = resolveRecipientOwnerId({ id: "a", role: "campaign-manager" });
    const viewer = resolveRecipientOwnerId({ id: "b", role: "viewer" });
    expect(creator).toBe(viewer);
    expect(creator).toBe(ORG_WORKSPACE_USER_ID);
  });
});
