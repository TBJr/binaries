import { StatCard } from "@/components/shared/StatCard";
import type { DailySendUsage, WorkerHealth } from "@/lib/queue-api";

function healthLabel(status: WorkerHealth["status"]) {
  if (status === "ready") return "Active";
  if (status === "connecting") return "Connecting";
  if (status === "degraded") return "Degraded";
  return "Stopped";
}

type QueueStatsProps = {
  stats: Record<string, number>;
  simulationOnly?: boolean;
  dailySendUsage?: DailySendUsage | null;
  worker?: WorkerHealth;
  dispatcher?: WorkerHealth;
};

export function QueueStats({
  stats,
  simulationOnly = true,
  dailySendUsage,
  worker,
  dispatcher,
}: QueueStatsProps) {
  const completed = simulationOnly
    ? (stats.simulation_completed ?? 0)
    : (stats.delivered ?? 0) + (stats.simulation_completed ?? 0);
  const failed = simulationOnly
    ? (stats.simulation_failed ?? 0)
    : (stats.send_failed ?? 0) + (stats.simulation_failed ?? 0);

  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <StatCard
        label="Pending / queued"
        value={((stats.pending ?? 0) + (stats.queued ?? 0)).toLocaleString()}
        hint={simulationOnly ? "Waiting for simulation workers" : "Waiting for delivery workers"}
      />
      <StatCard
        label="Processing"
        value={(stats.processing ?? 0).toLocaleString()}
        hint={simulationOnly ? "Currently simulating" : "Currently sending"}
      />
      <StatCard
        label={simulationOnly ? "Simulation completed" : "Delivered"}
        value={completed.toLocaleString()}
        hint={
          simulationOnly
            ? "Not actual email delivery"
            : "Provider accepted the message (not inbox delivery)"
        }
      />
      <StatCard
        label="Failed"
        value={failed.toLocaleString()}
        hint={simulationOnly ? "Terminal simulation errors" : "Terminal send failures"}
      />
      <StatCard
        label="Skipped / deferred"
        value={((stats.skipped ?? 0) + (stats.retry_wait ?? 0)).toLocaleString()}
        hint="Ineligible, paused hold, or waiting on the daily cap"
      />
      <StatCard
        label="Cancelled"
        value={(stats.cancelled ?? 0).toLocaleString()}
        hint={simulationOnly ? "Stopped before simulation" : "Stopped before delivery"}
      />
      {!simulationOnly && dailySendUsage ? (
        <StatCard
          label="Daily send usage"
          value={`${dailySendUsage.used.toLocaleString()} / ${dailySendUsage.cap.toLocaleString()}`}
          hint={`${dailySendUsage.remaining.toLocaleString()} remaining today (UTC)`}
        />
      ) : null}
      {worker ? (
        <StatCard
          label="Email worker"
          value={healthLabel(worker.status)}
          hint={
            worker.lastSeenAt
              ? `Last seen ${new Date(worker.lastSeenAt).toLocaleString()}`
              : "No heartbeat yet"
          }
        />
      ) : null}
      {dispatcher ? (
        <StatCard
          label="Dispatcher"
          value={healthLabel(dispatcher.status)}
          hint={
            dispatcher.lastSeenAt
              ? `Last seen ${new Date(dispatcher.lastSeenAt).toLocaleString()}`
              : "Publishes pending jobs into the email queue"
          }
        />
      ) : null}
    </div>
  );
}
