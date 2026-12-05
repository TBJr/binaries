export type DeliveryJobStatus =
  | "pending"
  | "queued"
  | "processing"
  | "retry_wait"
  | "simulation_completed"
  | "simulation_failed"
  | "delivered"
  | "send_failed"
  | "skipped"
  | "cancelled";

export type DeliveryJob = {
  id: string;
  campaignId: string;
  campaignRecipientId: string;
  status: DeliveryJobStatus;
  attemptCount: number;
  maxAttempts: number;
  scheduledAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  skipReason: string | null;
  providerMessageId?: string | null;
  updatedAt: string;
  recipientEmail: string | null;
};

export type DailySendUsage = {
  used: number;
  cap: number;
  remaining: number;
};

export type WorkerHealth = {
  status: "connecting" | "ready" | "degraded" | "stopped";
  lastSeenAt: string | null;
};

export type QueueOverview = {
  stats: Record<string, number>;
  queueEnabled: boolean;
  simulationOnly: boolean;
  dailySendCap?: number;
  dailySendUsage?: DailySendUsage | null;
  worker?: WorkerHealth;
};

export type CampaignQueueSummary = {
  campaign: {
    id: string;
    status: string;
    queuePaused: boolean;
    queueGeneration: number;
    enqueuedAt: string | null;
    eligibleRecipientCount?: number | null;
  };
  jobCounts: Array<{ status: string; count: number }>;
  recentErrors?: Array<{
    id: string;
    status: string;
    lastErrorCode: string | null;
    lastErrorMessage: string | null;
    skipReason: string | null;
    providerMessageId: string | null;
    updatedAt: string;
  }>;
  simulationOnly: boolean;
  dailySendCap?: number;
  dailySendUsage?: DailySendUsage | null;
  worker?: WorkerHealth;
};

export class QueueApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "QueueApiError";
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const message = typeof payload.error === "string" ? payload.error : "Request failed";
    throw new QueueApiError(message, response.status);
  }
  return payload as T;
}

export function fetchQueueOverview() {
  return request<QueueOverview>("/api/queue/overview");
}

/** @deprecated Prefer enqueueCampaignQueue — name kept for call sites. */
export function enqueueCampaignQueue(campaignId: string) {
  return enqueueCampaignSimulation(campaignId);
}

export function fetchQueueJobs(params: {
  page?: number;
  limit?: number;
  status?: DeliveryJobStatus;
  q?: string;
  campaignId?: string;
}) {
  const search = new URLSearchParams();
  if (params.page) search.set("page", String(params.page));
  if (params.limit) search.set("limit", String(params.limit));
  if (params.status) search.set("status", params.status);
  if (params.q) search.set("q", params.q);
  if (params.campaignId) search.set("campaignId", params.campaignId);
  const qs = search.toString();
  return request<{
    jobs: DeliveryJob[];
    pagination: { page: number; limit: number; total: number; totalPages: number };
  }>(`/api/queue/jobs${qs ? `?${qs}` : ""}`);
}

export function fetchQueueJob(id: string) {
  return request<{ job: DeliveryJob; recipientEmail: string | null; events: unknown[] }>(
    `/api/queue/jobs/${id}`,
  );
}

export function fetchCampaignQueueSummary(campaignId: string) {
  return request<CampaignQueueSummary>(`/api/campaigns/${campaignId}/queue`);
}

export function enqueueCampaignSimulation(campaignId: string) {
  return request<{ campaign: unknown; created: number; totalJobs: number; simulationOnly: boolean }>(
    `/api/campaigns/${campaignId}/enqueue`,
    { method: "POST" },
  );
}

export function pauseCampaignQueue(campaignId: string) {
  return request(`/api/campaigns/${campaignId}/pause`, { method: "POST" });
}

export function resumeCampaignQueue(campaignId: string) {
  return request(`/api/campaigns/${campaignId}/resume`, { method: "POST" });
}

export function retryQueueJob(jobId: string) {
  return request(`/api/queue/jobs/${jobId}/retry`, { method: "POST" });
}
