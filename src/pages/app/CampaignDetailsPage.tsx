import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";

import { CampaignStatusBadge } from "@/components/campaigns/CampaignStatusBadge";
import { EmailPreview } from "@/components/composer/EmailPreview";
import { PageMeta } from "@/components/layout/PageMeta";
import { AppPageContainer } from "@/components/shared/AppPageContainer";
import { PageHeader } from "@/components/shared/PageHeader";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { CampaignQueueActions } from "@/components/queue/CampaignQueueActions";
import {
  CampaignApiError,
  duplicateCampaign,
  fetchCampaign,
  updateCampaign,
  type Campaign,
  type CampaignEvent,
} from "@/lib/campaigns-api";
import {
  fetchCampaignQueueSummary,
  fetchQueueOverview,
  type CampaignQueueSummary,
} from "@/lib/queue-api";

function jobCountMap(summary: CampaignQueueSummary | null) {
  const map: Record<string, number> = {};
  for (const row of summary?.jobCounts ?? []) {
    map[row.status] = row.count;
  }
  return map;
}

export function CampaignDetailsPage() {
  const { campaignId } = useParams<{ campaignId: string }>();
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [events, setEvents] = useState<CampaignEvent[]>([]);
  const [eligibleCount, setEligibleCount] = useState(0);
  const [sourceCount, setSourceCount] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [queueEnabled, setQueueEnabled] = useState(false);
  const [simulationOnly, setSimulationOnly] = useState(true);
  const [queueSummary, setQueueSummary] = useState<CampaignQueueSummary | null>(null);

  const load = useCallback(() => {
    if (!campaignId) return;
    fetchCampaign(campaignId)
      .then((detail) => {
        setCampaign(detail.campaign);
        setEvents(detail.events);
        setEligibleCount(detail.snapshotEligibleCount);
        setSourceCount(detail.recipientSources.length);
        setError(null);
      })
      .catch((err) => {
        setError(err instanceof CampaignApiError ? err.message : "Campaign not found");
      });
    fetchCampaignQueueSummary(campaignId)
      .then(setQueueSummary)
      .catch(() => setQueueSummary(null));
  }, [campaignId]);

  useEffect(() => {
    load();
    fetchQueueOverview()
      .then((res) => {
        setQueueEnabled(res.queueEnabled);
        setSimulationOnly(res.simulationOnly);
      })
      .catch(() => setQueueEnabled(false));
  }, [load]);

  useEffect(() => {
    if (!campaignId) return;
    const timer = setInterval(() => {
      fetchCampaignQueueSummary(campaignId)
        .then(setQueueSummary)
        .catch(() => undefined);
    }, 5000);
    return () => clearInterval(timer);
  }, [campaignId]);

  const revertToDraft = async () => {
    if (!campaign) return;
    setBusy(true);
    try {
      const { campaign: updated } = await updateCampaign(campaign.id, {
        expectedRevision: campaign.revision,
        revertToDraft: true,
      });
      setCampaign(updated);
      load();
    } catch (err) {
      setError(err instanceof CampaignApiError ? err.message : "Could not revert campaign");
    } finally {
      setBusy(false);
    }
  };

  const handleDuplicate = async () => {
    if (!campaign) return;
    setBusy(true);
    try {
      const { campaign: copy } = await duplicateCampaign(campaign.id);
      window.location.href = `/app/campaigns/${copy.id}/edit/`;
    } catch (err) {
      setError(err instanceof CampaignApiError ? err.message : "Could not duplicate");
    } finally {
      setBusy(false);
    }
  };

  if (!campaign && !error) {
    return (
      <AppPageContainer>
        <Skeleton className="h-64 w-full" />
      </AppPageContainer>
    );
  }

  return (
    <>
      <PageMeta
        title="Campaign details | Binaries.nl"
        description="View campaign preparation details and history."
        canonicalPath={`/app/campaigns/${campaignId}/`}
      />
      <AppPageContainer>
        <PageHeader
          title={campaign?.name || "Untitled campaign"}
          description={campaign?.description || "Campaign details and preparation history."}
          meta={campaign ? <CampaignStatusBadge status={campaign.status} /> : null}
          actions={
            <>
              <Button asChild variant="outline">
                <Link to="/app/campaigns/">All campaigns</Link>
              </Button>
              {campaign?.status === "draft" && (
                <Button asChild>
                  <Link to={`/app/campaigns/${campaign.id}/edit/`}>Edit</Link>
                </Button>
              )}
              {campaign && ["ready", "scheduled"].includes(campaign.status) && (
                <Button
                  variant="outline"
                  pending={busy}
                  pendingLabel="Reverting…"
                  onClick={() => void revertToDraft()}
                >
                  Revert to draft
                </Button>
              )}
              {campaign && (
                <Button
                  variant="outline"
                  pending={busy}
                  pendingLabel="Duplicating…"
                  onClick={() => void handleDuplicate()}
                >
                  Duplicate
                </Button>
              )}
            </>
          }
        />

        {error && <p className="text-sm text-destructive">{error}</p>}

        {campaign && (
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Email content</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <p><span className="text-muted-foreground">Subject:</span> {campaign.subject || "—"}</p>
                <p>
                  <span className="text-muted-foreground">From:</span>{" "}
                  {[campaign.senderName, campaign.senderEmail].filter(Boolean).join(" · ") || "—"}
                </p>
                <Button type="button" size="sm" variant="outline" onClick={() => setPreviewOpen(true)}>
                  Preview snapshot
                </Button>
                <p className="text-xs text-muted-foreground">
                  Content is frozen from draft {campaign.sourceDraftId ?? "—"} (revision {campaign.contentRevision}).
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Recipients</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <p>{sourceCount} recipient source(s) selected</p>
                <p>{eligibleCount} eligible recipients in last snapshot</p>
                <p className="text-xs text-muted-foreground">
                  Eligibility may change if contacts unsubscribe or are suppressed later.
                </p>
              </CardContent>
            </Card>
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle>{simulationOnly ? "Simulation queue" : "Delivery queue"}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <CampaignQueueActions
                  campaign={campaign}
                  queueEnabled={queueEnabled}
                  simulationOnly={simulationOnly}
                  eligibleRecipientCount={eligibleCount}
                  dailySendCap={queueSummary?.dailySendCap}
                  dailySendUsage={queueSummary?.dailySendUsage}
                  worker={queueSummary?.worker}
                  onUpdated={load}
                />
                {queueSummary ? (
                  <div className="space-y-3 border-t pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-medium">Job outcomes</p>
                      <Button asChild size="sm" variant="outline">
                        <Link to={`/app/queue/?campaignId=${campaign.id}`}>View jobs in queue</Link>
                      </Button>
                    </div>
                    {!simulationOnly ? (
                      <p className="text-xs text-muted-foreground">
                        Delivered means Resend accepted the message. Match provider message IDs in Resend’s
                        Sending view.
                      </p>
                    ) : null}
                    <ul className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
                      {Object.entries(jobCountMap(queueSummary)).map(([status, count]) => (
                        <li key={status} className="rounded-md border px-3 py-2">
                          <span className="text-muted-foreground">{status.replaceAll("_", " ")}</span>
                          <span className="ml-2 font-medium tabular-nums">{count}</span>
                        </li>
                      ))}
                    </ul>
                    {(queueSummary.recentErrors?.length ?? 0) > 0 ? (
                      <div className="space-y-2">
                        <p className="text-sm font-medium">Recent failures / skips</p>
                        <ul className="space-y-2 text-sm">
                          {queueSummary.recentErrors?.map((row) => (
                            <li key={row.id} className="border-b pb-2">
                              <Link className="font-mono text-xs underline" to={`/app/queue/jobs/${row.id}/`}>
                                {row.id.slice(0, 8)}…
                              </Link>
                              <span className="mx-2 text-muted-foreground">{row.status}</span>
                              <span className="text-destructive">
                                {row.lastErrorMessage || row.skipReason || row.lastErrorCode || "—"}
                              </span>
                              {row.providerMessageId ? (
                                <p className="break-all text-xs text-muted-foreground">
                                  Provider id: {row.providerMessageId}
                                </p>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </CardContent>
            </Card>
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle>Schedule</CardTitle>
              </CardHeader>
              <CardContent className="text-sm text-muted-foreground">
                {campaign.scheduledAt
                  ? `Intended delivery: ${new Date(campaign.scheduledAt).toLocaleString()} (${campaign.scheduleTimezone ?? "timezone not set"}) — not automatically executed.`
                  : "No intended schedule configured."}
              </CardContent>
            </Card>
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle>Recent events</CardTitle>
              </CardHeader>
              <CardContent>
                {events.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No events recorded yet.</p>
                ) : (
                  <ul className="space-y-2 text-sm">
                    {events.map((event) => {
                      const actorLabel = event.actorName || event.actorEmail || event.actorUserId;
                      return (
                        <li key={event.id} className="flex flex-wrap justify-between gap-2 border-b pb-2">
                          <span>
                            {event.eventType}
                            {actorLabel ? (
                              <span className="text-muted-foreground"> · {actorLabel}</span>
                            ) : null}
                          </span>
                          <span className="text-muted-foreground">
                            {new Date(event.createdAt).toLocaleString()}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {campaign && (
          <EmailPreview
            open={previewOpen}
            onOpenChange={setPreviewOpen}
            senderName={campaign.senderName}
            senderEmail={campaign.senderEmail}
            subject={campaign.subject}
            bodyHtml={campaign.bodyHtml}
          />
        )}
      </AppPageContainer>
    </>
  );
}
