import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useAsyncAction } from "./useAsyncAction";

describe("useAsyncAction", () => {
  it("resolves success and clears pending", async () => {
    const { result } = renderHook(() => useAsyncAction());
    let outcome: Awaited<ReturnType<typeof result.current.run>> | undefined;

    await act(async () => {
      outcome = await result.current.run(async () => "ok");
    });

    expect(outcome).toEqual({ ok: true, value: "ok" });
    expect(result.current.pending).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("surfaces failure and clears pending", async () => {
    const { result } = renderHook(() => useAsyncAction("Fallback error"));
    let outcome: Awaited<ReturnType<typeof result.current.run>> | undefined;

    await act(async () => {
      outcome = await result.current.run(async () => {
        throw new Error("Boom");
      });
    });

    expect(outcome).toEqual({ ok: false, error: "Boom" });
    expect(result.current.pending).toBe(false);
    expect(result.current.error).toBe("Boom");
  });

  it("ignores duplicate clicks while pending", async () => {
    const { result } = renderHook(() => useAsyncAction());
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fn = vi.fn(async () => {
      await gate;
      return "done";
    });

    let first!: Promise<Awaited<ReturnType<typeof result.current.run>>>;
    let second!: Awaited<ReturnType<typeof result.current.run>>;

    await act(async () => {
      first = result.current.run(fn);
      await Promise.resolve();
      second = await result.current.run(fn);
    });

    expect(second).toEqual({ ok: false, error: "Action already in progress.", skipped: true });
    expect(fn).toHaveBeenCalledTimes(1);

    await act(async () => {
      release();
      await first;
    });

    expect(fn).toHaveBeenCalledTimes(1);
    expect(result.current.pending).toBe(false);
  });
});
