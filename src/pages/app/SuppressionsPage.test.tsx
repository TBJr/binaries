import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/recipients-api", () => ({
  createSuppression: vi.fn(),
  fetchSuppressions: vi.fn(),
}));

vi.mock("@/components/notices/AppNotice", () => ({
  useAppNotice: () => ({ notify: vi.fn() }),
}));

import { createSuppression, fetchSuppressions } from "@/lib/recipients-api";
import { SuppressionsPage } from "./SuppressionsPage";

function renderPage() {
  return render(
    <MemoryRouter>
      <SuppressionsPage />
    </MemoryRouter>,
  );
}

describe("SuppressionsPage save pending", () => {
  beforeEach(() => {
    vi.mocked(fetchSuppressions).mockResolvedValue({
      suppressions: [],
      pagination: { page: 1, limit: 50, total: 0, totalPages: 1 },
    } as never);
    vi.mocked(createSuppression).mockReset();
  });

  it("shows Saving… and blocks duplicate submits", async () => {
    const user = userEvent.setup();
    let resolveSave!: () => void;
    vi.mocked(createSuppression).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSave = () =>
            resolve({
              suppression: {
                id: "1",
                email: "blocked@example.com",
                reason: "manual_block",
                createdAt: new Date().toISOString(),
              },
            } as never);
        }),
    );

    renderPage();

    await waitFor(() => expect(fetchSuppressions).toHaveBeenCalled());

    await user.click(screen.getByRole("button", { name: "Add suppression" }));
    await user.type(screen.getByLabelText("Email"), "blocked@example.com");
    await user.click(screen.getByRole("button", { name: "Save" }));

    const saving = await screen.findByRole("button", { name: /Saving/i });
    expect(saving).toBeDisabled();
    expect(saving).toHaveAttribute("aria-busy", "true");
    expect(createSuppression).toHaveBeenCalledTimes(1);

    await user.click(saving);
    expect(createSuppression).toHaveBeenCalledTimes(1);

    resolveSave();
    await waitFor(() => expect(screen.queryByRole("button", { name: /Saving/i })).not.toBeInTheDocument());
  });

  it("restores controls and shows an error on failure", async () => {
    const user = userEvent.setup();
    vi.mocked(createSuppression).mockRejectedValue(new Error("Email is required"));

    renderPage();
    await waitFor(() => expect(fetchSuppressions).toHaveBeenCalled());

    await user.click(screen.getByRole("button", { name: "Add suppression" }));
    await user.type(screen.getByLabelText("Email"), "bad@example.com");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Email is required");
    expect(screen.getByRole("button", { name: "Save" })).not.toBeDisabled();
  });
});

