import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";

vi.mock("@/lib/authorization", () => ({
  useAuthorization: () => ({ can: () => true }),
}));

vi.mock("@/lib/auth-client", () => ({
  authClient: {
    useSession: () => ({ data: { user: { id: "u1", role: "admin" } } }),
  },
}));

vi.mock("@/components/admin/SignupCodesPanel", () => ({
  SignupCodesPanel: () => null,
}));

import { UsersPage } from "./UsersPage";

describe("UsersPage invite pending", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/admin/roles")) {
          return Response.json({ roles: [{ id: "r1", key: "editor", name: "Editor" }] });
        }
        if (url.includes("/api/admin/users?") || url.endsWith("/api/admin/users")) {
          return Response.json({
            users: [],
            stats: { total: 0, active: 0, suspended: 0, pendingInvitations: 0 },
          });
        }
        if (url.includes("/api/admin/invitations")) {
          return Response.json({ invitations: [] });
        }
        if (url.includes("/api/admin/users/invite") && init?.method === "POST") {
          await new Promise((resolve) => setTimeout(resolve, 50));
          return Response.json({ invitation: { deliveryStatus: "sent" } });
        }
        return Response.json({});
      }),
    );
  });

  it("shows Sending… while inviting and recovers after success", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <UsersPage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByRole("button", { name: /Invite/i })).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: /Invite/i }));

    await user.type(screen.getByLabelText("Email"), "new@example.com");
    await user.click(screen.getByRole("button", { name: "Send invitation" }));

    expect(await screen.findByRole("button", { name: /Sending/i })).toBeDisabled();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Send invitation" })).toBeEnabled(),
    );
  });
});
