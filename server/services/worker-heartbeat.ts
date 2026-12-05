import {
  loadQueueEnv,
  WORKER_HEARTBEAT_TTL_SECONDS,
  workerHeartbeatRedisKey,
  type QueueEnv,
} from "../queue/configuration.js";
import { getRedisConnection, isQueueEnabled } from "../queue/connection.js";

export type WorkerHealthStatus = "active" | "stale" | "unknown";

export type WorkerHealth = {
  status: WorkerHealthStatus;
  lastSeenAt: string | null;
};

export async function touchWorkerHeartbeat(env: QueueEnv = loadQueueEnv()) {
  if (!isQueueEnabled()) return;
  const redis = getRedisConnection();
  const key = workerHeartbeatRedisKey(env.QUEUE_NAMESPACE);
  const now = new Date().toISOString();
  await redis.set(key, now, "EX", WORKER_HEARTBEAT_TTL_SECONDS);
}

export async function readWorkerHeartbeat(env: QueueEnv = loadQueueEnv()): Promise<WorkerHealth> {
  if (!isQueueEnabled()) {
    return { status: "unknown", lastSeenAt: null };
  }
  try {
    const redis = getRedisConnection();
    const key = workerHeartbeatRedisKey(env.QUEUE_NAMESPACE);
    const raw = await redis.get(key);
    if (!raw) {
      return { status: "stale", lastSeenAt: null };
    }
    const parsed = Date.parse(raw);
    if (Number.isNaN(parsed)) {
      return { status: "unknown", lastSeenAt: null };
    }
    const ageMs = Date.now() - parsed;
    const staleAfterMs = WORKER_HEARTBEAT_TTL_SECONDS * 1000;
    return {
      status: ageMs <= staleAfterMs ? "active" : "stale",
      lastSeenAt: new Date(parsed).toISOString(),
    };
  } catch {
    return { status: "unknown", lastSeenAt: null };
  }
}
