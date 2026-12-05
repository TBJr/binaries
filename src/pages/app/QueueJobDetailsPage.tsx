import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";

import { QueueStatusBadge } from "@/components/queue/QueueStatusBadge";
import { PageMeta } from "@/components/layout/PageMeta";
import { AppPageContainer } from "@/components/shared/AppPageContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  deliveryJobStageMessage,
  fetchQueueJob,
  fetchQueueOverview,
  QueueApiError,
  retryQueueJob,
  type DeliveryJob,
  type QueueJobEvent,
} from "@/lib/queue-api";

export function QueueJobDetailsPage() {
  const { jobId } = useParams<{ jobId: string }>();
  const [job, setJob] = useState<DeliveryJob | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [events, setEvents] = useState<QueueJobEvent[]>([]);
  const [simulationOnly, setSimulationOnly] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    if (!jobId) return;
    Promise.all([fetchQueueJob(jobId), fetchQueueOverview().catch(() => null)])
      .then(([res, overview]) => {
        setJob(res.job);
        setEmail(res.recipientEmail);
        setEvents(res.events ?? []);
        if (overview) setSimulationOnly(overview.simulationOnly);
      })
      .catch((err) => {
        setError(err instanceof QueueApiError ? err.message : "Job not found");
      });
  }, [jobId]);

  const retry = async () => {
    if (!jobId) return;
    setRetrying(true);
    try {
      await retryQueueJob(jobId);
      const res = await fetchQueueJob(jobId);
      setJob(res.job);
      setEmail(res.recipientEmail);
      setEvents(res.events ?? []);
      setError(null);
    } catch (err) {
      setError(err instanceof QueueApiError ? err.message : "Retry failed");
    } finally {
      setRetrying(false);
    }
  };

  if (!job && !error) {
    return (
      <AppPageContainer>
        <Skeleton className="h-64 w-full" />
      </AppPageContainer>
    );
  }

  const canRetry =
    job &&
    ["simulation_failed", "send_failed", "retry_wait", "pending"].includes(job.status);

  return (
    <>
      <PageMeta
        title="Queue job | Binaries.nl"
        description="Campaign queue job details."
        canonicalPath={`/app/queue/jobs/${jobId}/`}
      />
      <AppPageContainer>
        <PageHeader
          className="mb-4"
          title="Queue job"
          description={
            job
              ? deliveryJobStageMessage(job.status, { simulationOnly })
              : "Processing details for this queue job."
          }
          actions={
            <Button asChild variant="outline">
              <Link to="/app/queue/">Back to queue</Link>
            </Button>
          }
        />
        {error && (
          <p className="mb-3 text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        {job && (
          <div className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="flex min-w-0 flex-wrap items-center gap-2">
                  <QueueStatusBadge status={job.status} />
                  <span className="min-w-0 break-all font-mono text-sm">{job.id}</span>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <p>
                  Campaign:{" "}
                  <Link className="underline" to={`/app/campaigns/${job.campaignId}/`}>
                    {job.campaignId}
                  </Link>
                </p>
                <p className="break-all">Recipient: {email ?? "—"}</p>
                <p>
                  Attempts: {job.attemptCount}/{job.maxAttempts}
                </p>
                {job.bullmqJobId ? (
                  <p className="break-all">
                    <span className="text-muted-foreground">BullMQ job id:</span> {job.bullmqJobId}
                  </p>
                ) : (
                  <p className="text-muted-foreground">
                    No BullMQ job id yet — still waiting for queue publish.
                  </p>
                )}
                {job.providerMessageId ? (
                  <p className="break-all">
                    <span className="text-muted-foreground">Provider message id (Resend):</span>{" "}
                    {job.providerMessageId}
                  </p>
                ) : (
                  <p className="text-muted-foreground">No provider message id stored yet.</p>
                )}
                {job.lastErrorCode ? (
                  <p>
                    <span className="text-muted-foreground">Error code:</span> {job.lastErrorCode}
                  </p>
                ) : null}
                {job.lastErrorMessage && (
                  <p className="text-destructive">Last error: {job.lastErrorMessage}</p>
                )}
                {job.skipReason && <p>Skip reason: {job.skipReason}</p>}
                {job.status === "delivered" ? (
                  <p className="text-xs text-muted-foreground">
                    Delivered means the provider accepted the request. Check Resend’s Sending view
                    with the provider message id above.
                  </p>
                ) : null}
                {canRetry ? (
                  <Button size="sm" variant="outline" disabled={retrying} onClick={() => void retry()}>
                    {retrying
                      ? "Requeueing…"
                      : job.status === "pending"
                        ? "Publish to email queue"
                        : "Retry job"}
                  </Button>
                ) : null}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Recent events</CardTitle>
              </CardHeader>
              <CardContent>
                {events.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No queue events recorded yet.</p>
                ) : (
                  <ul className="space-y-2 text-sm">
                    {events.map((event) => (
                      <li key={event.id} className="border-b border-border/60 pb-2 last:border-0">
                        <p className="font-medium">{event.eventType}</p>
                        <p className="text-xs text-muted-foreground">
                          {new Date(event.createdAt).toLocaleString()}
                        </p>
                        {event.metadata ? (
                          <pre className="mt-1 overflow-x-auto text-xs text-muted-foreground">
                            {JSON.stringify(event.metadata)}
                          </pre>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
        )}
      </AppPageContainer>
    </>
  );
}
