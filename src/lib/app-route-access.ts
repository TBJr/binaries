import { normalizeAppPath } from "@/lib/dashboard-nav";

export type AppRouteAccess =
  | { kind: "allow" }
  | { kind: "password-change" }
  | { kind: "two-factor-setup" }
  | { kind: "denied" };

type RouteRule = {
  prefix: string;
  permission?: string;
  feature?: string;
};

const ROUTE_RULES: RouteRule[] = [
  { prefix: "/app/compose/", feature: "compose" },
  { prefix: "/app/inbox/", permission: "mailbox.read" },
  { prefix: "/app/sent/", permission: "mailbox.read" },
  { prefix: "/app/drafts/", feature: "drafts" },
  { prefix: "/app/campaigns/", feature: "campaigns" },
  { prefix: "/app/recipients/", feature: "recipients" },
  { prefix: "/app/templates/", feature: "templates" },
  { prefix: "/app/history/", feature: "history" },
  { prefix: "/app/admin/users/", permission: "users.read" },
  { prefix: "/app/admin/roles/", permission: "roles.read", feature: "roles" },
  { prefix: "/app/admin/audit-logs/", permission: "audit.read", feature: "auditLog" },
  { prefix: "/app/admin/audit/", permission: "audit.read", feature: "auditLog" },
  { prefix: "/app/admin/features/", permission: "roles.update" },
];

function matchesPrefix(pathname: string, prefix: string) {
  const current = normalizeAppPath(pathname);
  return current === prefix || current.startsWith(prefix);
}

function ruleFor(pathname: string) {
  return ROUTE_RULES.filter((rule) => matchesPrefix(pathname, rule.prefix)).sort(
    (left, right) => right.prefix.length - left.prefix.length,
  )[0];
}

export function isPasswordChangePath(pathname: string) {
  return matchesPrefix(pathname, "/app/change-password/");
}

export function isTwoFactorSetupPath(pathname: string) {
  return (
    matchesPrefix(pathname, "/app/settings/profile/") || matchesPrefix(pathname, "/app/settings/security/")
  );
}

export function resolveAppRouteAccess(input: {
  pathname: string;
  mustChangePassword: boolean;
  twoFactorEnforcementRequired: boolean;
  permissionsLoaded: boolean;
  can: (permission: string) => boolean;
  features: Readonly<Record<string, boolean>>;
}): AppRouteAccess {
  if (input.mustChangePassword) {
    return isPasswordChangePath(input.pathname) ? { kind: "allow" } : { kind: "password-change" };
  }

  if (input.twoFactorEnforcementRequired && !isTwoFactorSetupPath(input.pathname)) {
    return { kind: "two-factor-setup" };
  }

  if (!input.permissionsLoaded) {
    return { kind: "allow" };
  }

  const rule = ruleFor(input.pathname);
  if (!rule) {
    return { kind: "allow" };
  }

  if (rule.feature && input.features[rule.feature] === false) {
    return { kind: "denied" };
  }

  if (rule.permission && !input.can(rule.permission)) {
    return { kind: "denied" };
  }

  return { kind: "allow" };
}
