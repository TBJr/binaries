import {
  loadQueueEnv,
  WORKER_HEARTBEAT_TTL_SECONDS,
  workerHeartbeatRedisKey,
  type QueueEnv,
} from "../queue/configuration.js";
import {
  getRedisConnection,
  isQueueEnabled,
  type RedisClient,
} from "../queue/connection.js";

export type WorkerHealthStatus = "connecting" | "ready" | "degraded" | "stopped";

export type WorkerHealth = {
  status: WorkerHealthStatus;
  lastSeenAt: string | null;
};

export type WorkerHeartbeatPayload = {
  status: WorkerHealthStatus;
  lastSeenAt: string;
};

const WORKER_HEALTH_STATUSES = new Set<WorkerHealthStatus>([
  "connecting",
  "ready",
  "degraded",
  "stopped",
]);

function isWorkerHealthStatus(value: unknown): value is WorkerHealthStatus {
  return typeof value === "string" && WORKER_HEALTH_STATUSES.has(value as WorkerHealthStatus);
}

export function parseWorkerHeartbeatPayload(
  raw: string,
  nowMs: number = Date.now(),
): WorkerHealth {
  const staleAfterMs = WORKER_HEARTBEAT_TTL_SECONDS * 1000;

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      const lastSeenAt = typeof record.lastSeenAt === "string" ? record.lastSeenAt : null;
      const status = isWorkerHealthStatus(record.status) ? record.status : null;
      if (lastSeenAt && status) {
        const parsedAt = Date.parse(lastSeenAt);
        if (Number.isNaN(parsedAt)) {
          return { status: "stopped", lastSeenAt: null };
        }
        if (nowMs - parsedAt > staleAfterMs) {
          return { status: "stopped", lastSeenAt: new Date(parsedAt).toISOString() };
        }
        return { status, lastSeenAt: new Date(parsedAt).toISOString() };
      }
    }
  } catch {
    // Legacy ISO-only payloads fall through.
  }

  const legacyAt = Date.parse(raw);
  if (Number.isNaN(legacyAt)) {
    return { status: "stopped", lastSeenAt: null };
  }
  if (nowMs - legacyAt > staleAfterMs) {
    return { status: "stopped", lastSeenAt: new Date(legacyAt).toISOString() };
  }
  return { status: "ready", lastSeenAt: new Date(legacyAt).toISOString() };
}

/**
 * Writes the worker heartbeat. Prefer passing the worker Redis client so the
 * fail-fast API connection is never used for long-lived worker heartbeats.
 */
export async function touchWorkerHeartbeat(
  env: QueueEnv = loadQueueEnv(),
  redis?: RedisClient,
  status: WorkerHealthStatus = "ready",
) {
  if (!isQueueEnabled()) return;
  const client = redis ?? getRedisConnection();
  const key = workerHeartbeatRedisKey(env.QUEUE_NAMESPACE);
  const payload: WorkerHeartbeatPayload = {
    status,
    lastSeenAt: new Date().toISOString(),
  };
  await client.set(key, JSON.stringify(payload), "EX", WORKER_HEARTBEAT_TTL_SECONDS);
}

export async function readWorkerHeartbeat(env: QueueEnv = loadQueueEnv()): Promise<WorkerHealth> {
  if (!isQueueEnabled()) {
    return { status: "stopped", lastSeenAt: null };
  }
  try {
    const redis = getRedisConnection();
    const key = workerHeartbeatRedisKey(env.QUEUE_NAMESPACE);
    const raw = await redis.get(key);
    if (!raw) {
      return { status: "stopped", lastSeenAt: null };
    }
    return parseWorkerHeartbeatPayload(raw);
  } catch {
    return { status: "stopped", lastSeenAt: null };
  }
}
