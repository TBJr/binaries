import { beforeEach, describe, expect, it, vi } from "vitest";

import { WORKER_HEARTBEAT_TTL_SECONDS } from "../queue/configuration.js";
import {
  parseWorkerHeartbeatPayload,
  touchDispatcherHeartbeat,
  touchWorkerHeartbeat,
  type WorkerHealthStatus,
} from "../services/worker-heartbeat.js";

vi.mock("../queue/connection.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../queue/connection.js")>();
  return {
    ...actual,
    isQueueEnabled: () => true,
    getRedisConnection: () => {
      throw new Error("getRedisConnection should not be used for worker heartbeats in these tests");
    },
  };
});

describe("parseWorkerHeartbeatPayload", () => {
  const now = Date.parse("2026-05-01T12:00:00.000Z");

  it("parses JSON heartbeat payloads", () => {
    const raw = JSON.stringify({
      status: "ready",
      lastSeenAt: "2026-05-01T11:59:30.000Z",
    });
    expect(parseWorkerHeartbeatPayload(raw, now)).toEqual({
      status: "ready",
      lastSeenAt: "2026-05-01T11:59:30.000Z",
    });
  });

  it("treats expired JSON heartbeats as stopped", () => {
    const raw = JSON.stringify({
      status: "ready",
      lastSeenAt: "2026-05-01T11:00:00.000Z",
    });
    expect(parseWorkerHeartbeatPayload(raw, now)).toEqual({
      status: "stopped",
      lastSeenAt: "2026-05-01T11:00:00.000Z",
    });
  });

  it("maps legacy ISO payloads to ready when fresh", () => {
    expect(parseWorkerHeartbeatPayload("2026-05-01T11:59:45.000Z", now)).toEqual({
      status: "ready",
      lastSeenAt: "2026-05-01T11:59:45.000Z",
    });
  });

  it("maps expired legacy ISO payloads to stopped", () => {
    expect(parseWorkerHeartbeatPayload("2026-05-01T10:00:00.000Z", now)).toEqual({
      status: "stopped",
      lastSeenAt: "2026-05-01T10:00:00.000Z",
    });
  });

  it("returns stopped for unparseable payloads", () => {
    expect(parseWorkerHeartbeatPayload("not-a-heartbeat", now)).toEqual({
      status: "stopped",
      lastSeenAt: null,
    });
  });

  it("preserves connecting degraded and stopped statuses while fresh", () => {
    for (const status of ["connecting", "degraded", "stopped"] as WorkerHealthStatus[]) {
      const lastSeenAt = "2026-05-01T11:59:50.000Z";
      expect(parseWorkerHeartbeatPayload(JSON.stringify({ status, lastSeenAt }), now)).toEqual({
        status,
        lastSeenAt,
      });
    }
  });
});

describe("touchWorkerHeartbeat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("writes JSON status payloads with TTL via the provided Redis client", async () => {
    const set = vi.fn(async () => "OK");
    const redis = { set };

    await touchWorkerHeartbeat(
      {
        QUEUE_ENABLED: true,
        QUEUE_SIMULATION_ONLY: false,
        QUEUE_DAILY_SEND_CAP: 2000,
        QUEUE_NAMESPACE: "binaries",
        QUEUE_WORKER_CONCURRENCY: 2,
        QUEUE_MAX_JOBS_PER_SECOND: 5,
        QUEUE_MAX_ATTEMPTS: 3,
        QUEUE_JOB_RETENTION_DAYS: 7,
        QUEUE_SIMULATION_DELAY_MS: 0,
        REDIS_URL: "redis://127.0.0.1:6379",
      },
      redis as never,
      "ready",
    );

    expect(set).toHaveBeenCalledTimes(1);
    const call = set.mock.calls[0] as unknown as [string, string, string, number];
    expect(call[0]).toBe("binaries:worker:email-processing:heartbeat");
    expect(call[2]).toBe("EX");
    expect(call[3]).toBe(WORKER_HEARTBEAT_TTL_SECONDS);
    const parsed = JSON.parse(call[1]) as { status: string; lastSeenAt: string };
    expect(parsed.status).toBe("ready");
    expect(Number.isNaN(Date.parse(parsed.lastSeenAt))).toBe(false);
  });

  it("writes dispatcher heartbeats under a distinct Redis key", async () => {
    const set = vi.fn(async () => "OK");
    await touchDispatcherHeartbeat(
      {
        QUEUE_ENABLED: true,
        QUEUE_SIMULATION_ONLY: false,
        QUEUE_DAILY_SEND_CAP: 2000,
        QUEUE_NAMESPACE: "binaries",
        QUEUE_WORKER_CONCURRENCY: 2,
        QUEUE_MAX_JOBS_PER_SECOND: 5,
        QUEUE_MAX_ATTEMPTS: 3,
        QUEUE_JOB_RETENTION_DAYS: 7,
        QUEUE_SIMULATION_DELAY_MS: 0,
        REDIS_URL: "redis://127.0.0.1:6379",
      },
      { set } as never,
      "ready",
    );
    const call = set.mock.calls[0] as unknown as [string, string, string, number];
    expect(call[0]).toBe("binaries:worker:campaign-dispatcher:heartbeat");
  });

  it("surfaces Redis write failures to the caller without using the API connection", async () => {
    const redis = {
      set: vi.fn(async () => {
        throw new Error("Stream isn't writeable and enableOfflineQueue options is false");
      }),
    };

    await expect(
      touchWorkerHeartbeat(
        {
          QUEUE_ENABLED: true,
          QUEUE_SIMULATION_ONLY: false,
          QUEUE_DAILY_SEND_CAP: 2000,
          QUEUE_NAMESPACE: "binaries",
          QUEUE_WORKER_CONCURRENCY: 2,
          QUEUE_MAX_JOBS_PER_SECOND: 5,
          QUEUE_MAX_ATTEMPTS: 3,
          QUEUE_JOB_RETENTION_DAYS: 7,
          QUEUE_SIMULATION_DELAY_MS: 0,
          REDIS_URL: "redis://127.0.0.1:6379",
        },
        redis as never,
        "ready",
      ),
    ).rejects.toThrow(/Stream isn't writeable/);
  });
});

describe("worker status transitions", () => {
  it("models connecting → ready → degraded → ready → stopped heartbeat payloads", () => {
    const now = Date.parse("2026-05-01T12:00:00.000Z");
    const lastSeenAt = "2026-05-01T11:59:55.000Z";
    const sequence: WorkerHealthStatus[] = [
      "connecting",
      "ready",
      "degraded",
      "ready",
      "stopped",
    ];

    for (const status of sequence) {
      expect(
        parseWorkerHeartbeatPayload(JSON.stringify({ status, lastSeenAt }), now).status,
      ).toBe(status);
    }
  });
});
