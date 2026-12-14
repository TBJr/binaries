import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HelmetProvider } from "react-helmet-async";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProtectedRoute } from "@/components/auth/ProtectedRoute";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { notifyAccountSecurityUpdated } from "@/lib/account-security-events";

const harness = vi.hoisted(() => ({
  role: "super-admin",
  emailVerified: true,
  security: {
    mustChangePassword: false,
    twoFactorEnforcementRequired: false,
  },
  permissions: [] as string[],
  features: {
    compose: true,
    drafts: true,
    campaigns: true,
    recipients: true,
    templates: true,
    history: true,
    roles: true,
    auditLog: true,
  } as Record<string, boolean>,
}));

vi.mock("@/lib/auth-client", () => ({
  authClient: {
    useSession: () => ({
      data: {
        user: {
          id: "super-1",
          name: "Demo Super Admin",
          email: "demo-super-admin@mail.binaries.nl",
          emailVerified: harness.emailVerified,
          role: harness.role,
        },
      },
      isPending: false,
    }),
    signOut: vi.fn(async () => ({})),
    getSession: vi.fn(async () => ({})),
  },
}));

function installMatchMedia() {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

function renderWorkspace(path: string) {
  const router = createMemoryRouter(
    [
      {
        path: "/app/",
        element: (
          <ProtectedRoute>
            <DashboardLayout />
          </ProtectedRoute>
        ),
        children: [
          { index: true, element: <h1>Dashboard</h1> },
          { path: "inbox/", element: <h1>Inbox</h1> },
          { path: "admin/users/", element: <h1>Users</h1> },
          { path: "admin/audit/", element: <h1>Audit</h1> },
          { path: "settings/", element: <h1>Mailbox</h1> },
          { path: "settings/profile/", element: <h1>Profile</h1> },
          { path: "settings/security/", element: <h1>Security</h1> },
          { path: "campaigns/", element: <h1>Campaigns</h1> },
          { path: "change-password/", element: <h1>Change password</h1> },
        ],
      },
    ],
    { initialEntries: [path] },
  );

  render(
    <HelmetProvider>
      <RouterProvider router={router} />
    </HelmetProvider>,
  );

  return router;
}

function expectPath(router: ReturnType<typeof renderWorkspace>, path: string) {
  expect(router.state.location.pathname.replace(/\/$/, "") || "/").toBe(path.replace(/\/$/, "") || "/");
}

async function openNav(name: string) {
  const link = screen.getAllByRole("link", { name }).find((candidate) =>
    (candidate.getAttribute("href") ?? "").startsWith("/app/"),
  );
  expect(link, name).toBeTruthy();
  await userEvent.click(link!);
}

describe("super-admin navigation", () => {
  beforeEach(() => {
    installMatchMedia();
    harness.role = "super-admin";
    harness.emailVerified = true;
    harness.security = { mustChangePassword: false, twoFactorEnforcementRequired: false };
    harness.permissions = [];
    harness.features = {
      compose: true,
      drafts: true,
      campaigns: true,
      recipients: true,
      templates: true,
      history: true,
      roles: true,
      auditLog: true,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/account/security")) {
          return Response.json({
            security: {
              mustChangePassword: harness.security.mustChangePassword,
              twoFactorEnabled: !harness.security.twoFactorEnforcementRequired,
              twoFactorEnforcementRequired: harness.security.twoFactorEnforcementRequired,
              twoFactorEnforcementAfter: null,
              isSuperAdmin: harness.role.split(",").includes("super-admin"),
            },
          });
        }
        if (url.includes("/api/me")) {
          return Response.json({
            user: { role: harness.role },
            permissions: harness.permissions,
            features: { features: harness.features, allowListCreation: true },
          });
        }
        return Response.json({});
      }),
    );
  });

  it("leaves Settings for Dashboard, Inbox, Users, and Audit", async () => {
    const router = renderWorkspace("/app/settings/");
    expect(await screen.findByRole("heading", { name: "Mailbox" })).toBeInTheDocument();

    await openNav("Dashboard");
    expect(await screen.findByRole("heading", { name: "Dashboard" })).toBeInTheDocument();
    expectPath(router, "/app/");

    await openNav("Inbox");
    expect(await screen.findByRole("heading", { name: "Inbox" })).toBeInTheDocument();
    expectPath(router, "/app/inbox/");

    await openNav("Users");
    expect(await screen.findByRole("heading", { name: "Users" })).toBeInTheDocument();
    expectPath(router, "/app/admin/users/");

    await openNav("Audit log");
    expect(await screen.findByRole("heading", { name: "Audit" })).toBeInTheDocument();
    expectPath(router, "/app/admin/audit/");
  });

  it("explains two-factor setup without replacing Inbox or Mailbox Settings", async () => {
    harness.security.twoFactorEnforcementRequired = true;
    const router = renderWorkspace("/app/inbox/");

    expect(await screen.findByRole("heading", { name: "Two-factor authentication required" })).toBeInTheDocument();
    expectPath(router, "/app/inbox/");
    expect(screen.queryByRole("heading", { name: "Inbox" })).not.toBeInTheDocument();

    await openNav("Mailbox");
    expect(await screen.findByRole("heading", { name: "Two-factor authentication required" })).toBeInTheDocument();
    expectPath(router, "/app/settings/");
    expect(screen.queryByRole("heading", { name: "Profile" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("link", { name: "Open security settings" }));
    expect(await screen.findByRole("heading", { name: "Security" })).toBeInTheDocument();
    expectPath(router, "/app/settings/security/");
    expect(screen.queryByRole("heading", { name: "Two-factor authentication required" })).not.toBeInTheDocument();
  });

  it("shows access denied for a disabled feature and still opens the dashboard", async () => {
    harness.features.campaigns = false;
    const router = renderWorkspace("/app/campaigns/");

    expect(await screen.findByRole("heading", { name: "Access denied" })).toBeInTheDocument();
    expectPath(router, "/app/campaigns/");

    await userEvent.click(screen.getByRole("link", { name: "Go to Dashboard" }));
    expect(await screen.findByRole("heading", { name: "Dashboard" })).toBeInTheDocument();
    expectPath(router, "/app/");
    expect(screen.queryByRole("heading", { name: "Profile" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Mailbox" })).not.toBeInTheDocument();
  });

  it("does not chain a disabled feature through the dashboard into Settings", async () => {
    harness.features.campaigns = false;
    harness.security.twoFactorEnforcementRequired = true;
    const router = renderWorkspace("/app/campaigns/");

    expect(await screen.findByRole("heading", { name: "Two-factor authentication required" })).toBeInTheDocument();
    expectPath(router, "/app/campaigns/");
    expect(screen.queryByRole("heading", { name: "Profile" })).not.toBeInTheDocument();
  });

  it("shows access denied for a missing permission without leaving the page", async () => {
    harness.role = "viewer";
    const router = renderWorkspace("/app/admin/users/");

    expect(await screen.findByRole("heading", { name: "Access denied" })).toBeInTheDocument();
    expectPath(router, "/app/admin/users/");
  });

  it("allows a later page after two-factor enrollment clears the gate", async () => {
    harness.security.twoFactorEnforcementRequired = true;
    const router = renderWorkspace("/app/inbox/");
    expect(await screen.findByRole("heading", { name: "Two-factor authentication required" })).toBeInTheDocument();

    harness.security.twoFactorEnforcementRequired = false;
    notifyAccountSecurityUpdated();

    expect(await screen.findByRole("heading", { name: "Inbox" })).toBeInTheDocument();
    expectPath(router, "/app/inbox/");

    await openNav("Users");
    expect(await screen.findByRole("heading", { name: "Users" })).toBeInTheDocument();
    expectPath(router, "/app/admin/users/");
  });

  it("sends a required password change to the change-password page once", async () => {
    harness.security.mustChangePassword = true;
    const router = renderWorkspace("/app/settings/");
    await waitFor(() => expectPath(router, "/app/change-password/"));
    expect(await screen.findByRole("heading", { name: "Change password" })).toBeInTheDocument();
  });
});
