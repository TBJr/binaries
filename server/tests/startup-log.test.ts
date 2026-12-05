import { afterEach, describe, expect, it, vi } from "vitest";

import { getStartupInstanceId, logApiRequest, logStartup } from "../lib/startup-log.js";

describe("startup and request logs", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("tags startup stages with a stable isolate instance id", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const instance = getStartupInstanceId();
    expect(instance).toMatch(/^[0-9a-f-]{8}$/i);
    expect(getStartupInstanceId()).toBe(instance);

    logStartup("test stage");
    const startup = info.mock.calls.map((call) => String(call[0])).find((line) => line.includes("test stage"));
    expect(startup).toContain("[startup] test stage");
    expect(startup).toContain(`instance=${instance}`);
  });

  it("logs request correlation without secrets", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    logApiRequest({
      method: "GET",
      path: "/api/build-version",
      status: 200,
      durationMs: 12,
      requestId: "req-1",
      vercelId: "iad1::abc",
      coldStart: false,
    });
    const line = String(info.mock.calls[0]?.[0] ?? "");
    expect(line).toContain("[request] GET /api/build-version");
    expect(line).toContain("status=200");
    expect(line).toContain("durationMs=12");
    expect(line).toContain("requestId=req-1");
    expect(line).toContain("coldStart=false");
    expect(line).toContain("vercel=iad1::abc");
    expect(line).toContain(`instance=${getStartupInstanceId()}`);
  });
});
