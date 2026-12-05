import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/queue-api", () => ({
  enqueueCampaignSimulation: vi.fn(),
  pauseCampaignQueue: vi.fn(),
  resumeCampaignQueue: vi.fn(),
  QueueApiError: class QueueApiError extends Error {},
}));

vi.mock("@/components/notices/AppNotice", () => ({
  useAppNotice: () => ({ notify: vi.fn() }),
}));

import { enqueueCampaignSimulation } from "@/lib/queue-api";
import type { Campaign } from "@/lib/campaigns-api";
import { CampaignQueueActions } from "./CampaignQueueActions";

const campaign = {
  id: "camp_1",
  status: "ready",
  eligibleRecipientCount: 12,
} as Campaign;

describe("CampaignQueueActions", () => {
  beforeEach(() => {
    vi.mocked(enqueueCampaignSimulation).mockReset();
  });

  it("shows Queuing… and ignores duplicate activate clicks", async () => {
    const user = userEvent.setup();
    let resolveEnqueue!: () => void;
    vi.mocked(enqueueCampaignSimulation).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveEnqueue = () => resolve({} as never);
        }),
    );

    render(<CampaignQueueActions campaign={campaign} queueEnabled simulationOnly />);

    await user.click(screen.getByRole("button", { name: /Activate simulation queue/i }));
    const queuing = await screen.findByRole("button", { name: /Queuing/i });
    expect(queuing).toBeDisabled();
    expect(enqueueCampaignSimulation).toHaveBeenCalledTimes(1);

    await user.click(queuing);
    expect(enqueueCampaignSimulation).toHaveBeenCalledTimes(1);

    resolveEnqueue();
    await waitFor(() => expect(screen.getByRole("button", { name: /Activate simulation queue/i })).toBeEnabled());
  });

  it("shows an error and re-enables on failure", async () => {
    const user = userEvent.setup();
    vi.mocked(enqueueCampaignSimulation).mockRejectedValue(new Error("Queue unavailable"));

    render(<CampaignQueueActions campaign={campaign} queueEnabled simulationOnly />);
    await user.click(screen.getByRole("button", { name: /Activate simulation queue/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Queue unavailable");
    expect(screen.getByRole("button", { name: /Activate simulation queue/i })).toBeEnabled();
  });

  it("requires live confirmation with audience and daily cap before enqueue", async () => {
    const user = userEvent.setup();
    vi.mocked(enqueueCampaignSimulation).mockResolvedValue({} as never);

    render(
      <CampaignQueueActions
        campaign={campaign}
        queueEnabled
        simulationOnly={false}
        eligibleRecipientCount={12}
        dailySendCap={2000}
        dailySendUsage={{ used: 10, cap: 2000, remaining: 1990 }}
        worker={{ status: "active", lastSeenAt: new Date().toISOString() }}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Start campaign delivery/i }));
    expect(enqueueCampaignSimulation).not.toHaveBeenCalled();

    expect(await screen.findByRole("heading", { name: /Send real campaign emails/i })).toBeInTheDocument();
    expect(screen.getByText(/12 eligible recipients/i)).toBeInTheDocument();
    expect(screen.getByText(/Daily send cap:/i)).toHaveTextContent(/2,000/);
    expect(screen.getAllByText(/1,990 remaining today/i).length).toBeGreaterThan(0);

    await user.click(screen.getByRole("button", { name: /Send real emails/i }));
    await waitFor(() => expect(enqueueCampaignSimulation).toHaveBeenCalledWith("camp_1"));
  });
});
