import { EventEmitter } from "node:events";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getRedisClientStatus,
  waitForRedisReady,
  type RedisClient,
} from "../queue/connection.js";

function createFakeRedis(initialStatus: string) {
  const emitter = new EventEmitter();
  const client = Object.assign(emitter, {
    status: initialStatus,
    off: emitter.off.bind(emitter),
    once: emitter.once.bind(emitter),
  }) as unknown as RedisClient & EventEmitter;

  return {
    client,
    setStatus(next: string) {
      client.status = next as RedisClient["status"];
    },
    emitReady() {
      client.status = "ready";
      emitter.emit("ready");
    },
    emitEnd() {
      client.status = "end";
      emitter.emit("end");
    },
  };
}

describe("waitForRedisReady", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves immediately when the client is already ready", async () => {
    const fake = createFakeRedis("ready");
    await expect(waitForRedisReady(fake.client, { timeoutMs: 50 })).resolves.toBeUndefined();
    expect(getRedisClientStatus(fake.client)).toBe("ready");
  });

  it("resolves when the ready event fires while connecting", async () => {
    const fake = createFakeRedis("connecting");
    const pending = waitForRedisReady(fake.client, { timeoutMs: 1_000, label: "test" });
    queueMicrotask(() => fake.emitReady());
    await expect(pending).resolves.toBeUndefined();
    expect(getRedisClientStatus(fake.client)).toBe("ready");
  });

  it("times out cleanly when Redis never becomes ready", async () => {
    vi.useFakeTimers();
    const fake = createFakeRedis("connecting");
    const pending = waitForRedisReady(fake.client, { timeoutMs: 100, label: "test" });
    const expectation = expect(pending).rejects.toThrow(/Redis not ready within 100ms/);
    await vi.advanceTimersByTimeAsync(100);
    await expectation;
  });

  it("rejects when the connection ends before ready", async () => {
    const fake = createFakeRedis("connecting");
    const pending = waitForRedisReady(fake.client, { timeoutMs: 1_000, label: "test" });
    queueMicrotask(() => fake.emitEnd());
    await expect(pending).rejects.toThrow(/ended before ready/);
  });
});

describe("worker bootstrap readiness gating", () => {
  it("starts the queue worker only after Redis readiness resolves", async () => {
    const order: string[] = [];
    const fake = createFakeRedis("connecting");

    const ready = waitForRedisReady(fake.client, { timeoutMs: 1_000 }).then(() => {
      order.push("redis-ready");
    });
    queueMicrotask(() => {
      order.push("before-worker");
      fake.emitReady();
    });
    await ready;
    order.push("start-worker");

    expect(order).toEqual(["before-worker", "redis-ready", "start-worker"]);
  });
});
