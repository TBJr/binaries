import { MailboxError } from "./errors.js";

const RESEND_API_URL = "https://api.resend.com/emails";
const RESEND_DOMAINS_URL = "https://api.resend.com/domains";
const RESEND_TIMEOUT_MS = 8_000;

export type ResendEmailPayload = {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  reply_to?: string;
  subject: string;
  text: string;
  html?: string;
  headers?: Record<string, string>;
};

export type ResendEmailResult =
  | { accepted: true; id: string }
  | { accepted: false; response: string };

export async function sendResendEmail(
  apiKey: string,
  payload: ResendEmailPayload,
  idempotencyKey?: string,
): Promise<ResendEmailResult> {
  let response: Response;
  try {
    response = await fetch(RESEND_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
    });
  } catch (error) {
    console.error("[mail] Resend API request failed", {
      name: error instanceof Error ? error.name : "Error",
    });
    throw new MailboxError(
      "Resend did not confirm whether it accepted the message. Check the provider's delivery logs before retrying.",
      502,
      "SMTP_UNCERTAIN",
    );
  }

  if (!response.ok) {
    if (response.status >= 500) {
      await response.body?.cancel();
      throw new MailboxError(
        "Resend did not confirm whether it accepted the message. Check the provider's delivery logs before retrying.",
        502,
        "SMTP_UNCERTAIN",
      );
    }
    const detail = await readResendErrorDetail(response);
    return {
      accepted: false,
      response: detail
        ? `Resend rejected the message (HTTP ${response.status}: ${detail}).`
        : `Resend rejected the message (HTTP ${response.status}).`,
    };
  }

  let result: unknown;
  try {
    result = await response.json();
  } catch {
    throw new MailboxError(
      "Resend did not confirm whether it accepted the message. Check the provider's delivery logs before retrying.",
      502,
      "SMTP_UNCERTAIN",
    );
  }

  if (
    !result ||
    typeof result !== "object" ||
    !("id" in result) ||
    typeof result.id !== "string" ||
    !result.id
  ) {
    throw new MailboxError(
      "Resend did not confirm whether it accepted the message. Check the provider's delivery logs before retrying.",
      502,
      "SMTP_UNCERTAIN",
    );
  }

  return { accepted: true, id: result.id };
}

function sanitizeResendErrorToken(value: string) {
  return value.replace(/[^\w.\-:/ ]+/g, "").trim().slice(0, 120);
}

async function readResendErrorBody(response: Response): Promise<{ name: string | null; message: string | null }> {
  try {
    const body: unknown = await response.json();
    if (!body || typeof body !== "object") return { name: null, message: null };
    const name =
      "name" in body && typeof body.name === "string" ? sanitizeResendErrorToken(body.name) : null;
    const message =
      "message" in body && typeof body.message === "string"
        ? sanitizeResendErrorToken(body.message)
        : null;
    return { name: name || null, message: message || null };
  } catch {
    // Ignore non-JSON error bodies; fall through to status-based handling.
  }
  return { name: null, message: null };
}

async function readResendErrorName(response: Response) {
  const { name } = await readResendErrorBody(response);
  return name;
}

async function readResendErrorDetail(response: Response) {
  const { name, message } = await readResendErrorBody(response);
  if (name && message) return `${name}: ${message}`;
  return name || message || null;
}

export async function verifyResendConnection(apiKey: string) {
  let response: Response;
  try {
    response = await fetch(RESEND_DOMAINS_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
    });
  } catch (error) {
    console.error("[mail] Resend API verification failed", {
      name: error instanceof Error ? error.name : "Error",
    });
    throw new MailboxError("Could not connect to Resend.", 502, "SMTP_VERIFY_FAILED");
  }

  if (response.ok) {
    await response.body?.cancel();
    return;
  }

  const errorName = await readResendErrorName(response);

  // Send-only keys cannot list domains, but they authenticate and can POST /emails.
  if (response.status === 401 && errorName === "restricted_api_key") {
    return;
  }

  throw new MailboxError(
    response.status === 401
      ? "Resend rejected the API key. Check that the configured key is active and correct."
      : response.status === 403 && errorName === "suspended_api_key"
        ? "This Resend API key is suspended."
        : response.status === 403 && errorName === "restricted_api_key"
          ? "This Resend API key is not active. Check the key on the API Keys page."
          : "Resend could not verify the connection.",
    502,
    "SMTP_VERIFY_FAILED",
  );
}
