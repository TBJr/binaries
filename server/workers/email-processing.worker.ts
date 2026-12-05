import { DelayedError, Worker } from "bullmq";

import { eq } from "drizzle-orm";

import { closeDb, createDb } from "../db/index.js";
import { deliveryJobs } from "../db/schema.js";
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
import type { EmailProcessingJobData } from "../queue/job-types.js";
import { closeQueues } from "../queue/queues.js";
import {
  deliverCampaignJob,
  persistDeliveryOutcome,
  TERMINAL_DELIVERY_JOB_STATUSES,
} from "../services/campaign-delivery-processor.js";
import {
  persistSimulationOutcome,
  simulateDeliveryJob,
} from "../services/simulation-processor.js";
import { recordQueueEvent } from "../services/queue-events.js";
import { updateCampaignDeliveryProgress } from "../services/queue-service.js";
import {
  touchWorkerHeartbeat,
  type WorkerHealthStatus,
} from "../services/worker-heartbeat.js";

const env = loadWorkerEnv();
const queueEnv = loadQueueEnv();
const { db } = createDb(env);

let worker: Worker<EmailProcessingJobData> | null = null;
let workerConnection: RedisClient | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let runtimeStatus: WorkerHealthStatus = "connecting";
let shuttingDown = false;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function writeHeartbeat(status: WorkerHealthStatus) {
  if (!workerConnection) return;
  runtimeStatus = status;
  await touchWorkerHeartbeat(queueEnv, workerConnection, status);
}

function safeHeartbeat(status: WorkerHealthStatus) {
  return writeHeartbeat(status).catch((error) => {
    console.error("[worker:email-processing] heartbeat failed", safeErrorLabel(error));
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
        label: "worker:email-processing",
      });
      console.info("[worker:email-processing] redis ready", {
        attempt,
        target: redisTarget.target,
      });
      return;
    } catch (error) {
      console.error("[worker:email-processing] redis connecting", {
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

async function processJob(
  deliveryJobId: string,
  bullJob: { token?: string; moveToDelayed: (timestamp: number, token?: string) => Promise<void> },
) {
  const [job] = await db.select().from(deliveryJobs).where(eq(deliveryJobs.id, deliveryJobId)).limit(1);
  if (!job) return;

  if (TERMINAL_DELIVERY_JOB_STATUSES.has(job.status)) {
    console.info("[worker:email-processing] skip terminal job", {
      deliveryJobId,
      status: job.status,
    });
    return;
  }

  const attemptNumber = job.attemptCount + 1;
  const startedAt = new Date();

  await db
    .update(deliveryJobs)
    .set({
      status: "processing",
      startedAt: job.startedAt ?? startedAt,
      attemptCount: attemptNumber,
      updatedAt: startedAt,
    })
    .where(eq(deliveryJobs.id, deliveryJobId));

  await recordQueueEvent(db, {
    campaignId: job.campaignId,
    deliveryJobId,
    eventType: "job_processing_started",
    metadata: { attemptNumber },
  });

  console.info("[worker:email-processing] processing", {
    deliveryJobId,
    campaignId: job.campaignId,
    attemptNumber,
    mode: queueEnv.QUEUE_SIMULATION_ONLY ? "simulation" : "delivery",
  });

  try {
    if (queueEnv.QUEUE_SIMULATION_ONLY) {
      const result = await simulateDeliveryJob(db, deliveryJobId);
      await persistSimulationOutcome(db, deliveryJobId, result, attemptNumber);
      console.info("[worker:email-processing] simulation outcome", {
        deliveryJobId,
        outcome: result.outcome,
      });
    } else {
      const result = await deliverCampaignJob(db, deliveryJobId);
      await persistDeliveryOutcome(db, deliveryJobId, result, attemptNumber);
      console.info("[worker:email-processing] delivery outcome", {
        deliveryJobId,
        outcome: result.outcome,
        ...(result.outcome === "completed"
          ? { providerMessageId: result.providerMessageId }
          : {}),
        ...(result.outcome === "failed" ? { code: result.code } : {}),
        ...(result.outcome === "skipped" || result.outcome === "deferred"
          ? { reason: result.reason }
          : {}),
      });
    }
  } catch (error) {
    if (error instanceof Error && error.message === "DELIVERY_DEFER_CAP") {
      const delayMs =
        typeof (error as Error & { delayMs?: unknown }).delayMs === "number"
          ? Math.max(1_000, (error as Error & { delayMs: number }).delayMs)
          : 60_000;
      await bullJob.moveToDelayed(Date.now() + delayMs, bullJob.token);
      throw new DelayedError();
    }
    if (
      error instanceof Error &&
      (error.message === "SIMULATION_RETRY" || error.message === "DELIVERY_RETRY")
    ) {
      throw error;
    }
    throw error;
  }
  await updateCampaignDeliveryProgress(db, job.campaignId);
  await safeHeartbeat(runtimeStatus === "degraded" ? "degraded" : "ready");
}

function attachRedisLifecycle(connection: RedisClient) {
  connection.on("error", (error) => {
    if (shuttingDown || runtimeStatus === "stopped") return;
    console.error("[worker:email-processing] redis degraded", safeErrorLabel(error));
    void safeHeartbeat("degraded");
  });

  connection.on("close", () => {
    if (shuttingDown || runtimeStatus === "stopped") return;
    console.error("[worker:email-processing] redis connection closed");
    runtimeStatus = "degraded";
  });

  connection.on("ready", () => {
    if (shuttingDown || runtimeStatus === "stopped") return;
    // Only promote to ready after the worker was already running and degraded.
    // Startup readiness is marked explicitly after BullMQ Worker construction.
    if (runtimeStatus === "degraded") {
      console.info("[worker:email-processing] redis recovered");
      void safeHeartbeat("ready");
    }
  });
}

function startQueueWorker(connection: RedisClient) {
  worker = new Worker<EmailProcessingJobData>(
    getQueueNames(queueEnv).emailProcessing,
    async (bullJob) => {
      await processJob(bullJob.data.deliveryJobId, bullJob);
    },
    {
      connection,
      concurrency: queueEnv.QUEUE_WORKER_CONCURRENCY,
      limiter: {
        max: queueEnv.QUEUE_MAX_JOBS_PER_SECOND,
        duration: 1000,
      },
    },
  );

  worker.on("failed", (job, error) => {
    console.error("[worker:email-processing] job failed", job?.id, safeErrorLabel(error));
  });

  heartbeatTimer = setInterval(() => {
    void safeHeartbeat(runtimeStatus === "degraded" ? "degraded" : "ready");
  }, 20_000);
}

async function bootstrap() {
  runtimeStatus = "connecting";
  console.info("[worker:email-processing] connecting", {
    target: describeRedisTarget().target,
    mode: queueEnv.QUEUE_SIMULATION_ONLY ? "simulation" : "delivery",
    namespace: queueEnv.QUEUE_NAMESPACE,
  });

  await waitUntilRedisReady();

  if (shuttingDown || !workerConnection) return;

  startQueueWorker(workerConnection);
  await safeHeartbeat("ready");

  console.info(
    `[worker:email-processing] listening mode=${queueEnv.QUEUE_SIMULATION_ONLY ? "simulation" : "delivery"} namespace=${queueEnv.QUEUE_NAMESPACE} cap=${queueEnv.QUEUE_DAILY_SEND_CAP}`,
  );
}

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.info(`[worker:email-processing] shutting down (${signal})`);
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
  console.error("QUEUE_ENABLED=false — worker not started");
  process.exit(1);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

void bootstrap().catch((error) => {
  console.error("[worker:email-processing] bootstrap failed", safeErrorLabel(error));
  process.exit(1);
});
