import { z } from "zod";

import { assertRedisProtocolUrl } from "./redis-url.js";

export type QueueNamePair = {
  campaignDispatch: string;
  emailProcessing: string;
};

export function queueNamesFromNamespace(namespace: string): QueueNamePair {
  const ns = namespace.trim() || "kivorenta";
  return {
    campaignDispatch: `${ns}-campaign-dispatch`,
    emailProcessing: `${ns}-email-processing`,
  };
}

export const DELIVERY_JOB_STATUSES = [
  "pending",
  "queued",
  "processing",
  "retry_wait",
  "simulation_completed",
  "simulation_failed",
  "delivered",
  "send_failed",
  "skipped",
  "cancelled",
] as const;

export type DeliveryJobStatus = (typeof DELIVERY_JOB_STATUSES)[number];

export const queueEnvSchema = z
  .object({
    QUEUE_ENABLED: z
      .preprocess((value) => {
        if (value === undefined || value === "") return false;
        if (value === false || value === "false" || value === "0") return false;
        if (value === true || value === "true" || value === "1") return true;
        return Boolean(value);
      }, z.boolean())
      .default(false),
    QUEUE_SIMULATION_ONLY: z
      .preprocess((value) => {
        if (value === undefined || value === "") return true;
        if (value === false || value === "false" || value === "0") return false;
        if (value === true || value === "true" || value === "1") return true;
        return true;
      }, z.boolean())
      .default(true),
    REDIS_URL: z.string().optional(),
    QUEUE_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(2),
    QUEUE_MAX_JOBS_PER_SECOND: z.coerce.number().int().min(1).max(1000).default(5),
    QUEUE_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(3),
    QUEUE_JOB_RETENTION_DAYS: z.coerce.number().int().min(1).max(90).default(7),
    QUEUE_SIMULATION_DELAY_MS: z.coerce.number().int().min(0).max(5000).default(25),
    QUEUE_DAILY_SEND_CAP: z.coerce.number().int().min(1).max(1_000_000).default(2000),
    QUEUE_NAMESPACE: z.string().max(40).default("kivorenta"),
  })
  .superRefine((data, ctx) => {
    if (data.QUEUE_ENABLED && !data.REDIS_URL?.trim()) {
      ctx.addIssue({
        code: "custom",
        message: "REDIS_URL is required when QUEUE_ENABLED=true",
        path: ["REDIS_URL"],
      });
    }
    if (data.QUEUE_ENABLED && data.REDIS_URL?.trim()) {
      try {
        assertRedisProtocolUrl(data.REDIS_URL.trim());
      } catch (error) {
        ctx.addIssue({
          code: "custom",
          message: error instanceof Error ? error.message : "Invalid REDIS_URL",
          path: ["REDIS_URL"],
        });
      }
    }
  });

export type QueueEnv = z.infer<typeof queueEnvSchema>;

export function loadQueueEnv(): QueueEnv {
  const parsed = queueEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join("; ");
    throw new Error(`Invalid queue environment: ${message}`);
  }
  return parsed.data;
}

export function getQueueNames(env: QueueEnv = loadQueueEnv()): QueueNamePair {
  return queueNamesFromNamespace(env.QUEUE_NAMESPACE);
}

export function bullmqJobRetentionMs(days: number) {
  return days * 24 * 60 * 60 * 1000;
}

/** Stable Resend/SMTP idempotency key for a delivery job (must not change across retries). */
export function campaignDeliveryIdempotencyKey(deliveryJobId: string) {
  return `campaign-delivery:${deliveryJobId}`;
}

export function dailySendCapRedisKey(namespace: string, utcDate = new Date()) {
  const day = utcDate.toISOString().slice(0, 10);
  return `${namespace.trim() || "kivorenta"}:daily-sends:${day}`;
}

export function workerHeartbeatRedisKey(namespace: string) {
  return `${namespace.trim() || "kivorenta"}:worker:email-processing:heartbeat`;
}

export function dispatcherHeartbeatRedisKey(namespace: string) {
  return `${namespace.trim() || "kivorenta"}:worker:campaign-dispatcher:heartbeat`;
}

export const WORKER_HEARTBEAT_TTL_SECONDS = 60;
