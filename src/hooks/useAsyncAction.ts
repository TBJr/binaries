import { useCallback, useRef, useState } from "react";

export type AsyncActionResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; skipped?: boolean };

function messageFromError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  return fallback;
}

/**
 * Shared pending-state helper for user-triggered async actions.
 * Prevents duplicate submissions and always clears pending in `finally`.
 */
export function useAsyncAction(fallbackError = "Something went wrong. Please try again.") {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef(false);

  const clearError = useCallback(() => setError(null), []);

  const run = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<AsyncActionResult<T>> => {
      if (pendingRef.current) {
        return { ok: false, error: "Action already in progress.", skipped: true };
      }

      pendingRef.current = true;
      setPending(true);
      setError(null);

      try {
        const value = await fn();
        return { ok: true, value };
      } catch (caught) {
        const message = messageFromError(caught, fallbackError);
        setError(message);
        return { ok: false, error: message };
      } finally {
        pendingRef.current = false;
        setPending(false);
      }
    },
    [fallbackError],
  );

  return { pending, error, clearError, run, setError };
}
