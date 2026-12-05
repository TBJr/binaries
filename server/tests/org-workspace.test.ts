import { describe, expect, it } from "vitest";

import {
  ORG_WORKSPACE_USER_ID,
  resolveCampaignOwnerId,
  resolveCampaignOwnerIdForUserId,
  resolveRecipientOwnerId,
  resolveRecipientOwnerIdForUserId,
} from "../lib/org-workspace.js";

describe("resolveRecipientOwnerId", () => {
  it("maps every signed-in role to the shared workspace id", () => {
    expect(resolveRecipientOwnerId({ id: "sa-1", role: "super-admin" })).toBe(ORG_WORKSPACE_USER_ID);
    expect(resolveRecipientOwnerId({ id: "admin-1", role: "admin" })).toBe(ORG_WORKSPACE_USER_ID);
    expect(resolveRecipientOwnerId({ id: "cm-1", role: "campaign-manager" })).toBe(
      ORG_WORKSPACE_USER_ID,
    );
    expect(resolveRecipientOwnerId({ id: "editor-1", role: "editor" })).toBe(ORG_WORKSPACE_USER_ID);
    expect(resolveRecipientOwnerId({ id: "viewer-1", role: "viewer" })).toBe(ORG_WORKSPACE_USER_ID);
    expect(resolveRecipientOwnerId({ id: "user-1", role: null })).toBe(ORG_WORKSPACE_USER_ID);
  });
});

describe("resolveCampaignOwnerId", () => {
  it("shares campaign ownership across users", () => {
    expect(resolveCampaignOwnerId({ id: "a", role: "admin" })).toBe(ORG_WORKSPACE_USER_ID);
    expect(resolveCampaignOwnerId({ id: "b", role: "viewer" })).toBe(ORG_WORKSPACE_USER_ID);
  });
});

describe("resolveRecipientOwnerIdForUserId", () => {
  it("always resolves to the workspace id for real accounts", async () => {
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ id: "editor-9", role: "editor" }],
          }),
        }),
      }),
    };
    await expect(resolveRecipientOwnerIdForUserId(db as never, "editor-9")).resolves.toBe(
      ORG_WORKSPACE_USER_ID,
    );
  });

  it("keeps the workspace id for the workspace principal", async () => {
    await expect(
      resolveRecipientOwnerIdForUserId({} as never, ORG_WORKSPACE_USER_ID),
    ).resolves.toBe(ORG_WORKSPACE_USER_ID);
  });
});

describe("resolveCampaignOwnerIdForUserId", () => {
  it("resolves campaign ownership to the workspace", async () => {
    await expect(resolveCampaignOwnerIdForUserId({} as never, "anyone")).resolves.toBe(
      ORG_WORKSPACE_USER_ID,
    );
  });
});

describe("shared pool ownership contract", () => {
  it("gives two different users the same recipient and campaign owner ids", () => {
    const recipientA = resolveRecipientOwnerId({ id: "samuel", role: "campaign-manager" });
    const recipientB = resolveRecipientOwnerId({ id: "thomas", role: "viewer" });
    expect(recipientA).toBe(recipientB);
    expect(recipientA).toBe(ORG_WORKSPACE_USER_ID);

    const campaignA = resolveCampaignOwnerId({ id: "samuel", role: "campaign-manager" });
    const campaignB = resolveCampaignOwnerId({ id: "thomas", role: "viewer" });
    expect(campaignA).toBe(campaignB);
    expect(campaignA).toBe(ORG_WORKSPACE_USER_ID);
  });
});
