import {
  dispatcherHeartbeatRedisKey,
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

export type HeartbeatRole = "email-processing" | "campaign-dispatcher";

const WORKER_HEALTH_STATUSES = new Set<WorkerHealthStatus>([
  "connecting",
  "ready",
  "degraded",
  "stopped",
]);

function isWorkerHealthStatus(value: unknown): value is WorkerHealthStatus {
  return typeof value === "string" && WORKER_HEALTH_STATUSES.has(value as WorkerHealthStatus);
}

function heartbeatKey(namespace: string, role: HeartbeatRole) {
  return role === "campaign-dispatcher"
    ? dispatcherHeartbeatRedisKey(namespace)
    : workerHeartbeatRedisKey(namespace);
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
 * Writes a process heartbeat. Prefer passing the worker Redis client so the
 * fail-fast API connection is never used for long-lived heartbeats.
 */
export async function touchWorkerHeartbeat(
  env: QueueEnv = loadQueueEnv(),
  redis?: RedisClient,
  status: WorkerHealthStatus = "ready",
  role: HeartbeatRole = "email-processing",
) {
  if (!isQueueEnabled()) return;
  const client = redis ?? getRedisConnection();
  const key = heartbeatKey(env.QUEUE_NAMESPACE, role);
  const payload: WorkerHeartbeatPayload = {
    status,
    lastSeenAt: new Date().toISOString(),
  };
  await client.set(key, JSON.stringify(payload), "EX", WORKER_HEARTBEAT_TTL_SECONDS);
}

export async function readHeartbeat(
  env: QueueEnv = loadQueueEnv(),
  role: HeartbeatRole = "email-processing",
): Promise<WorkerHealth> {
  if (!isQueueEnabled()) {
    return { status: "stopped", lastSeenAt: null };
  }
  try {
    const redis = getRedisConnection();
    const key = heartbeatKey(env.QUEUE_NAMESPACE, role);
    const raw = await redis.get(key);
    if (!raw) {
      return { status: "stopped", lastSeenAt: null };
    }
    return parseWorkerHeartbeatPayload(raw);
  } catch {
    return { status: "stopped", lastSeenAt: null };
  }
}

export async function readWorkerHeartbeat(env: QueueEnv = loadQueueEnv()): Promise<WorkerHealth> {
  return readHeartbeat(env, "email-processing");
}

export async function readDispatcherHeartbeat(env: QueueEnv = loadQueueEnv()): Promise<WorkerHealth> {
  return readHeartbeat(env, "campaign-dispatcher");
}

export async function touchDispatcherHeartbeat(
  env: QueueEnv = loadQueueEnv(),
  redis?: RedisClient,
  status: WorkerHealthStatus = "ready",
) {
  return touchWorkerHeartbeat(env, redis, status, "campaign-dispatcher");
}
