import type { Database } from "../db/index.js";
import { user } from "../db/schema.js";

import { parseRoleKeys } from "../auth/permissions.js";

/** Stable system user that owns the shared organization data pool. */
export const ORG_WORKSPACE_USER_ID = "org_workspace";
export const ORG_WORKSPACE_EMAIL = "workspace@system.local";
export const ORG_WORKSPACE_NAME = "Organization workspace";

export function isSuperAdminRole(role?: string | null) {
  return parseRoleKeys(role).includes("super-admin");
}

/** Admin roles can inspect recipient lists owned by any account. */
export function canViewAllRecipients(role?: string | null) {
  const roles = parseRoleKeys(role);
  return roles.includes("admin") || roles.includes("super-admin");
}

/** Only administrator roles may perform destructive system actions. */
export function canDeleteSystemData(role?: string | null) {
  return isSuperAdminRole(role);
}

/**
 * Resolve which user id owns contacts/lists/suppressions for this actor.
 * All signed-in accounts share the organization workspace pool.
 */
export function resolveRecipientOwnerId(_actor?: { id: string; role?: string | null }): string {
  return ORG_WORKSPACE_USER_ID;
}

/** Resolve which user id owns campaigns and campaign queue jobs. */
export function resolveCampaignOwnerId(_actor?: { id: string; role?: string | null }): string {
  return ORG_WORKSPACE_USER_ID;
}

/** Worker/async path: shared workspace owns recipients for every account. */
export async function resolveRecipientOwnerIdForUserId(
  _db: Database,
  userId: string,
): Promise<string> {
  if (userId === ORG_WORKSPACE_USER_ID) return ORG_WORKSPACE_USER_ID;
  return ORG_WORKSPACE_USER_ID;
}

/** Worker/async path: shared workspace owns campaigns for every account. */
export async function resolveCampaignOwnerIdForUserId(
  _db: Database,
  userId: string,
): Promise<string> {
  if (userId === ORG_WORKSPACE_USER_ID) return ORG_WORKSPACE_USER_ID;
  return ORG_WORKSPACE_USER_ID;
}

export async function ensureOrgWorkspaceUser(db: Database) {
  await db
    .insert(user)
    .values({
      id: ORG_WORKSPACE_USER_ID,
      name: ORG_WORKSPACE_NAME,
      email: ORG_WORKSPACE_EMAIL,
      emailVerified: true,
      role: "user",
      banned: true,
      banReason: "system_workspace",
      mustChangePassword: false,
      twoFactorEnabled: false,
    })
    .onConflictDoNothing();
}
