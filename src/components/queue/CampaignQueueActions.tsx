import { useState } from "react";

import { useAppNotice } from "@/components/notices/AppNotice";
import { Button } from "@/components/ui/button";
import { useAsyncAction } from "@/hooks/useAsyncAction";
import type { Campaign } from "@/lib/campaigns-api";
import {
  enqueueCampaignSimulation,
  pauseCampaignQueue,
  resumeCampaignQueue,
} from "@/lib/queue-api";

type CampaignQueueActionsProps = {
  campaign: Campaign;
  queueEnabled: boolean;
  simulationOnly?: boolean;
  onUpdated?: () => void;
};

export function CampaignQueueActions({
  campaign,
  queueEnabled,
  simulationOnly = true,
  onUpdated,
}: CampaignQueueActionsProps) {
  const { notify } = useAppNotice();
  const action = useAsyncAction("Action failed");
  const [pendingLabel, setPendingLabel] = useState("Working…");

  const canActivate = ["ready", "scheduled"].includes(campaign.status);
  const canPause = ["queued", "processing", "sending"].includes(campaign.status);
  const canResume = campaign.status === "paused";

  const runLabeled = async (label: string, fn: () => Promise<unknown>, successMessage: string) => {
    setPendingLabel(label);
    const result = await action.run(fn);
    if (!result.ok) return;
    notify({ tone: "success", message: successMessage });
    onUpdated?.();
  };

  const enqueue = async () => {
    if (!simulationOnly) {
      const confirmed = window.confirm(
        "This will send real emails to every eligible recipient through the configured mail provider. Continue?",
      );
      if (!confirmed) return;
    }
    await enqueueCampaignSimulation(campaign.id);
  };

  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        {simulationOnly
          ? "Simulation only — no SMTP or outbound email delivery occurs."
          : "Live delivery — workers will send real messages via the configured mail provider. Daily volume is capped by QUEUE_DAILY_SEND_CAP."}
      </p>
      {action.error ? (
        <p className="text-sm text-destructive" role="alert">
          {action.error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {canActivate ? (
          <Button
            size="sm"
            disabled={!queueEnabled || action.pending}
            pending={action.pending && pendingLabel === "Queuing…"}
            pendingLabel="Queuing…"
            onClick={() =>
              void runLabeled(
                "Queuing…",
                enqueue,
                simulationOnly ? "Simulation queue activated." : "Campaign delivery started.",
              )
            }
          >
            {simulationOnly ? "Activate simulation queue" : "Start campaign delivery"}
          </Button>
        ) : null}
        {canPause ? (
          <Button
            size="sm"
            variant="outline"
            disabled={action.pending}
            pending={action.pending && pendingLabel === "Pausing…"}
            pendingLabel="Pausing…"
            onClick={() =>
              void runLabeled(
                "Pausing…",
                () => pauseCampaignQueue(campaign.id),
                simulationOnly ? "Simulation paused." : "Delivery paused.",
              )
            }
          >
            {simulationOnly ? "Pause simulation" : "Pause delivery"}
          </Button>
        ) : null}
        {canResume ? (
          <Button
            size="sm"
            variant="outline"
            disabled={action.pending}
            pending={action.pending && pendingLabel === "Resuming…"}
            pendingLabel="Resuming…"
            onClick={() =>
              void runLabeled(
                "Resuming…",
                () => resumeCampaignQueue(campaign.id),
                simulationOnly ? "Simulation resumed." : "Delivery resumed.",
              )
            }
          >
            {simulationOnly ? "Resume simulation" : "Resume delivery"}
          </Button>
        ) : null}
      </div>
      {!queueEnabled ? (
        <p className="text-xs text-muted-foreground">
          Queue is disabled on the server (QUEUE_ENABLED=false or Redis unavailable).
        </p>
      ) : null}
    </div>
  );
}
