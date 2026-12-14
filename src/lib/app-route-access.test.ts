import { describe, expect, it } from "vitest";

import { resolveAppRouteAccess } from "@/lib/app-route-access";

const enabledFeatures = {
  compose: true,
  drafts: true,
  campaigns: true,
  recipients: true,
  templates: true,
  history: true,
  roles: true,
  auditLog: true,
};

const superAdminCan = () => true;

function access(pathname: string, overrides: Partial<Parameters<typeof resolveAppRouteAccess>[0]> = {}) {
  return resolveAppRouteAccess({
    pathname,
    mustChangePassword: false,
    twoFactorEnforcementRequired: false,
    permissionsLoaded: true,
    can: superAdminCan,
    features: enabledFeatures,
    ...overrides,
  });
}

describe("resolveAppRouteAccess", () => {
  it("allows a super-admin through role routes when the account gate is clear", () => {
    for (const pathname of ["/app/", "/app/inbox/", "/app/admin/users/", "/app/admin/audit/", "/app/settings/"]) {
      expect(access(pathname)).toEqual({ kind: "allow" });
    }
  });

  it("keeps two-factor setup on the requested path instead of sending the user to profile", () => {
    expect(access("/app/inbox/", { twoFactorEnforcementRequired: true })).toEqual({ kind: "two-factor-setup" });
    expect(access("/app/settings/", { twoFactorEnforcementRequired: true })).toEqual({ kind: "two-factor-setup" });
    expect(access("/app/settings/security/", { twoFactorEnforcementRequired: true })).toEqual({ kind: "allow" });
    expect(access("/app/settings/profile/", { twoFactorEnforcementRequired: true })).toEqual({ kind: "allow" });
  });

  it("denies a disabled feature in place, including when two-factor setup would previously chain back to Settings", () => {
    expect(access("/app/campaigns/", { features: { ...enabledFeatures, campaigns: false } })).toEqual({ kind: "denied" });
    expect(
      access("/app/campaigns/", {
        features: { ...enabledFeatures, campaigns: false },
        twoFactorEnforcementRequired: true,
      }),
    ).toEqual({ kind: "two-factor-setup" });
  });

  it("denies a route when the signed-in user lacks its nav permission", () => {
    expect(access("/app/admin/users/", { can: () => false })).toEqual({ kind: "denied" });
    expect(access("/app/admin/features/", { can: (permission) => permission !== "roles.update" })).toEqual({
      kind: "denied",
    });
  });

  it("redirects password changes once and then stays on that page", () => {
    expect(access("/app/settings/", { mustChangePassword: true })).toEqual({ kind: "password-change" });
    expect(access("/app/change-password/", { mustChangePassword: true })).toEqual({ kind: "allow" });
  });
});
