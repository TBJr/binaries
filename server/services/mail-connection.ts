import type { Database } from "../db/index.js";
import { toPublicAccount } from "../mail/configuration.js";
import { MailboxError } from "../mail/errors.js";
import { verifyImap } from "../mail/imap.js";
import type { ConnectionState, MailStatus } from "../mail/public.js";
import { toPublicSubmission } from "../mail/public.js";
import { verifySmtp } from "../mail/smtp.js";
import { insertConnectionCheck, latestConnectionCheck, latestSubmission } from "./mail-records.js";
import { loadActiveMailConfig } from "./mail-provider.js";

const CONNECTION_TEST_INTERVAL_MS = 10_000;
let lastConnectionTestAt = 0;

export async function getMailboxStatus(db: Database): Promise<MailStatus> {
  const { provider, loaded } = await loadActiveMailConfig(db);
  const [check, submission] = await Promise.all([
    latestConnectionCheck(db),
    latestSubmission(db),
  ]);
  const latest = submission ? toPublicSubmission(submission) : null;

  if (!loaded.ok) {
    console.error("[mail] configuration unavailable", loaded.reason);
    return {
      configured: false,
      provider,
      accountEmail: null,
      senderEmail: null,
      testRecipients: [],
      senderName: null,
      incomingConfigured: false,
      outgoing: { status: "not_configured", error: null },
      incoming: { status: "not_configured", error: null },
      lastCheckedAt: check?.checkedAt.toISOString() ?? null,
      latestSubmission: latest,
    };
  }

  const account = toPublicAccount(loaded.config);
  return {
    configured: true,
    provider,
    ...account,
    incomingConfigured: loaded.config.imapConfigured,
    outgoing: {
      status: (check?.smtpStatus as ConnectionState | undefined) ?? "unknown",
      error: check?.smtpError ?? null,
    },
    incoming: {
      status: loaded.config.imapConfigured
        ? (check?.imapStatus as ConnectionState | undefined) ?? "unknown"
        : "not_configured",
      error: loaded.config.imapConfigured ? check?.imapError ?? null : null,
    },
    lastCheckedAt: check?.checkedAt.toISOString() ?? null,
    latestSubmission: latest,
  };
}

export async function testMailboxConnection(db: Database, userId: string) {
  const { loaded } = await loadActiveMailConfig(db);
  if (!loaded.ok) {
    console.error("[mail] configuration unavailable", loaded.reason);
    return { kind: "not_configured" as const };
  }

  const now = Date.now();
  if (now - lastConnectionTestAt < CONNECTION_TEST_INTERVAL_MS) {
    return { kind: "rate_limited" as const };
  }
  lastConnectionTestAt = now;

  const config = loaded.config;
  const [smtpResult, imapResult] = await Promise.allSettled([
    verifySmtp(config),
    config.imapConfigured ? verifyImap(config) : Promise.resolve(),
  ]);

  const smtpError =
    smtpResult.status === "fulfilled"
      ? null
      : smtpResult.reason instanceof MailboxError
        ? smtpResult.reason.message
        : "The outgoing mail server could not complete the request.";
  const imapError = !config.imapConfigured
    ? null
    : imapResult.status === "fulfilled"
      ? null
      : imapResult.reason instanceof MailboxError
        ? imapResult.reason.message
        : "The incoming mail server could not complete the request.";

  await insertConnectionCheck(db, {
    userId,
    smtpStatus: smtpError ? "failed" : "connected",
    imapStatus: !config.imapConfigured ? "not_configured" : imapError ? "failed" : "connected",
    smtpError,
    imapError,
  });

  return { kind: "ok" as const, status: await getMailboxStatus(db) };
}
