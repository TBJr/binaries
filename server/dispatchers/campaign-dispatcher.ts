import { Worker } from "bullmq";

import { closeDb, createDb } from "../db/index.js";
import { loadWorkerEnv } from "../env.js";
import { safeErrorLabel } from "../lib/startup-log.js";
import { getQueueNames, loadQueueEnv } from "../queue/configuration.js";
import {
  closeRedisConnection,
  describeRedisTarget,
  getWorkerRedisConnection,
  waitForRedisReady,
  type RedisClient,
} from "../queue/connection.js";
import type { CampaignDispatchJobData } from "../queue/job-types.js";
import { closeQueues } from "../queue/queues.js";
import { dispatchCampaignJobs } from "../services/queue-service.js";
import { reconcileOrphanedPendingJobs } from "../services/queue-reconciliation.js";
import {
  touchDispatcherHeartbeat,
  type WorkerHealthStatus,
} from "../services/worker-heartbeat.js";

const env = loadWorkerEnv();
const queueEnv = loadQueueEnv();
const { db } = createDb(env);

let worker: Worker<CampaignDispatchJobData> | null = null;
let workerConnection: RedisClient | null = null;
let reconcileTimer: ReturnType<typeof setInterval> | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let runtimeStatus: WorkerHealthStatus = "connecting";
let shuttingDown = false;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function writeHeartbeat(status: WorkerHealthStatus) {
  if (!workerConnection) return;
  runtimeStatus = status;
  await touchDispatcherHeartbeat(queueEnv, workerConnection, status);
}

function safeHeartbeat(status: WorkerHealthStatus) {
  return writeHeartbeat(status).catch((error) => {
    console.error("[dispatcher] heartbeat failed", safeErrorLabel(error));
  });
}

function attachRedisLifecycle(connection: RedisClient) {
  connection.on("error", (error) => {
    if (shuttingDown || runtimeStatus === "stopped") return;
    console.error("[dispatcher] redis degraded", safeErrorLabel(error));
    void safeHeartbeat("degraded");
  });

  connection.on("close", () => {
    if (shuttingDown || runtimeStatus === "stopped") return;
    console.error("[dispatcher] redis connection closed");
    runtimeStatus = "degraded";
  });

  connection.on("ready", () => {
    if (shuttingDown || runtimeStatus === "stopped") return;
    if (runtimeStatus === "degraded") {
      console.info("[dispatcher] redis recovered");
      void safeHeartbeat("ready");
    }
  });
}

async function waitUntilRedisReady() {
  let attempt = 0;
  let delayMs = 200;
  const redisTarget = describeRedisTarget();

  while (!shuttingDown) {
    attempt += 1;
    if (!workerConnection || workerConnection.status === "end") {
      if (workerConnection) {
        workerConnection.disconnect();
      }
      workerConnection = getWorkerRedisConnection();
      attachRedisLifecycle(workerConnection);
    }

    try {
      await waitForRedisReady(workerConnection, {
        timeoutMs: 20_000,
        label: "dispatcher",
      });
      console.info("[dispatcher] redis ready", {
        attempt,
        target: redisTarget.target,
      });
      return;
    } catch (error) {
      console.error("[dispatcher] redis connecting", {
        attempt,
        target: redisTarget.target,
        error: safeErrorLabel(error),
        retryInMs: delayMs,
      });
      await sleep(delayMs);
      delayMs = Math.min(delayMs * 2, 5_000);
    }
  }
}

function startDispatcher(connection: RedisClient) {
  worker = new Worker<CampaignDispatchJobData>(
    getQueueNames(queueEnv).campaignDispatch,
    async (job) => {
      await dispatchCampaignJobs(db, job.data.campaignId);
    },
    {
      connection,
      concurrency: 2,
    },
  );

  worker.on("failed", (job, error) => {
    console.error("[dispatcher] job failed", job?.id, safeErrorLabel(error));
  });

  reconcileTimer = setInterval(() => {
    reconcileOrphanedPendingJobs(db).catch((error) => {
      console.error("[dispatcher] reconciliation failed", safeErrorLabel(error));
    });
  }, 30_000);

  heartbeatTimer = setInterval(() => {
    void safeHeartbeat(runtimeStatus === "degraded" ? "degraded" : "ready");
  }, 20_000);
}

async function bootstrap() {
  runtimeStatus = "connecting";
  console.info("[dispatcher] connecting", {
    target: describeRedisTarget().target,
    mode: queueEnv.QUEUE_SIMULATION_ONLY ? "simulation" : "delivery",
    namespace: queueEnv.QUEUE_NAMESPACE,
  });

  await waitUntilRedisReady();
  if (shuttingDown || !workerConnection) return;

  startDispatcher(workerConnection);
  await safeHeartbeat("ready");

  console.info(
    `[dispatcher] listening mode=${queueEnv.QUEUE_SIMULATION_ONLY ? "simulation" : "delivery"} namespace=${queueEnv.QUEUE_NAMESPACE}`,
  );
}

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.info(`[dispatcher] shutting down (${signal})`);
  if (reconcileTimer) clearInterval(reconcileTimer);
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  await safeHeartbeat("stopped");
  await worker?.close();
  await workerConnection?.quit();
  workerConnection = null;
  await closeQueues();
  await closeRedisConnection();
  await closeDb();
  process.exit(0);
}

if (!queueEnv.QUEUE_ENABLED) {
  console.error("QUEUE_ENABLED=false — dispatcher not started");
  process.exit(1);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

void bootstrap().catch((error) => {
  console.error("[dispatcher] bootstrap failed", safeErrorLabel(error));
  process.exit(1);
});
