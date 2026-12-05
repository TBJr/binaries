import type { Database } from "../db/index.js";
import { isIncomingMailConfigured, toPublicAccount } from "../mail/configuration.js";
import { MailboxError } from "../mail/errors.js";
import { verifyImap } from "../mail/imap.js";
import type { ConnectionState, MailStatus } from "../mail/public.js";
import { toPublicSubmission } from "../mail/public.js";
import { isResendInboundConfigured, verifyResendReceiving } from "../mail/resend-receiving.js";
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
  const incomingConfigured = isIncomingMailConfigured(loaded.config);
  return {
    configured: true,
    provider,
    ...account,
    incomingConfigured,
    outgoing: {
      status: (check?.smtpStatus as ConnectionState | undefined) ?? "unknown",
      error: check?.smtpError ?? null,
    },
    incoming: {
      status: incomingConfigured
        ? (check?.imapStatus as ConnectionState | undefined) ?? "unknown"
        : "not_configured",
      error: incomingConfigured ? check?.imapError ?? null : null,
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
  const incomingProbe = isResendInboundConfigured(config)
    ? verifyResendReceiving(config)
    : config.imapConfigured
      ? verifyImap(config)
      : Promise.resolve();
  const [smtpResult, incomingResult] = await Promise.allSettled([verifySmtp(config), incomingProbe]);

  const smtpError =
    smtpResult.status === "fulfilled"
      ? null
      : smtpResult.reason instanceof MailboxError
        ? smtpResult.reason.message
        : "The outgoing mail server could not complete the request.";
  const incomingConfigured = isIncomingMailConfigured(config);
  const imapError = !incomingConfigured
    ? null
    : incomingResult.status === "fulfilled"
      ? null
      : incomingResult.reason instanceof MailboxError
        ? incomingResult.reason.message
        : "The incoming mail server could not complete the request.";

  await insertConnectionCheck(db, {
    userId,
    smtpStatus: smtpError ? "failed" : "connected",
    imapStatus: !incomingConfigured ? "not_configured" : imapError ? "failed" : "connected",
    smtpError,
    imapError,
  });

  return { kind: "ok" as const, status: await getMailboxStatus(db) };
}
