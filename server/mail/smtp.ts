import { createTransport, type SendMailOptions } from "nodemailer";

import { assertAllRecipientsAuthorized, assertAuthorizedParties, type MailConfig } from "./configuration.js";
import { withMailDeadline } from "./deadline.js";
import { sendResendEmail, verifyResendConnection } from "./resend.js";
import { normalizeEmail } from "../lib/email-normalization.js";
import { friendlyMailError, MailboxError, redactSecrets, safeErrorDetails } from "./errors.js";

const MAIL_TIMEOUTS = {
  connectionMs: 5_000,
  greetingMs: 5_000,
  socketMs: 8_000,
  totalMs: 12_000,
} as const;

export type SmtpSubmitResult = {
  accepted: boolean;
  messageId: string;
  /** Provider-native id (e.g. Resend `id`); omit for SMTP. */
  providerId?: string;
  acceptedRecipients: string[];
  rejectedRecipients: string[];
  response: string;
};

export type CompiledSubmission = SmtpSubmitResult & { raw: Buffer };

function smtpTransport(config: MailConfig) {
  return createTransport({
    host: config.smtpHost,
    port: config.smtpPort,
    secure: config.smtpSecure,
    requireTLS: !config.smtpSecure,
    auth: {
      user: config.smtpUser,
      pass: config.smtpPassword,
    },
    forceAuth: true,
    connectionTimeout: MAIL_TIMEOUTS.connectionMs,
    greetingTimeout: MAIL_TIMEOUTS.greetingMs,
    socketTimeout: MAIL_TIMEOUTS.socketMs,
    tls: {
      minVersion: "TLSv1.2",
      servername: config.smtpHost,
    },
  });
}

function compileMessage(mail: SendMailOptions) {
  const compiler = createTransport({
    streamTransport: true,
    buffer: true,
    newline: "unix",
  });
  return compiler
    .sendMail(mail)
    .then((compiled) => {
      if (!Buffer.isBuffer(compiled.message)) {
        throw new MailboxError("The message could not be prepared.", 502, "COMPOSE_FAILED");
      }
      return compiled.message;
    })
    .finally(() => compiler.close());
}

function resendFrom(config: MailConfig, fromEmail = config.fromEmail) {
  const name = config.senderName.replace(/["\\]/g, "\\$&");
  return `"${name}" <${fromEmail}>`;
}

function resendIdempotencyKey(messageId: string) {
  return messageId.replace(/[<>]/g, "");
}

function isUncertainSmtpError(error: unknown) {
  const code = (error as { code?: string }).code ?? "";
  return ["ETIMEDOUT", "ESOCKET", "ECONNECTION", "ECONNRESET", "ETLS", "EDNS"].includes(code);
}

/**
 * Submit one composer message through the configured mailbox.
 * Bcc is on the envelope only, not in the To or Cc headers of the delivered message.
 */
export async function submitComposerMessage(
  config: MailConfig,
  message: {
    subject: string;
    text: string;
    html: string;
    to: string[];
    cc: string[];
    bcc: string[];
    messageId: string;
  },
): Promise<CompiledSubmission> {
  const from = config.fromEmail;
  const envelopeTo = [...new Set([...message.to, ...message.cc, ...message.bcc].map((e) => normalizeEmail(e)))];
  assertAllRecipientsAuthorized(config, { from, to: envelopeTo });

  const shared = {
    from: { name: config.senderName, address: from },
    replyTo: config.email,
    to: message.to,
    cc: message.cc.length > 0 ? message.cc : undefined,
    subject: message.subject,
    text: message.text,
    html: message.html,
    messageId: message.messageId,
    date: new Date(),
    disableFileAccess: true,
    disableUrlAccess: true,
  } satisfies SendMailOptions;

  let deliveryRaw: Buffer;
  let sentRaw: Buffer;
  try {
    deliveryRaw = await compileMessage(shared);
    sentRaw = await compileMessage({
      ...shared,
      bcc: message.bcc.length > 0 ? message.bcc : undefined,
    });
  } catch (error) {
    if (error instanceof MailboxError) throw error;
    throw new MailboxError("The message could not be prepared.", 502, "COMPOSE_FAILED");
  }

  if (config.provider === "resend") {
    const submitted = await sendResendEmail(
      config.resendApiKey,
      {
        from: resendFrom(config),
        to: message.to,
        ...(message.cc.length > 0 ? { cc: message.cc } : {}),
        ...(message.bcc.length > 0 ? { bcc: message.bcc } : {}),
        reply_to: config.email,
        subject: message.subject,
        text: message.text,
        html: message.html,
        headers: { "Message-ID": message.messageId },
      },
      resendIdempotencyKey(message.messageId),
    );
    const recipients = [...new Set(envelopeTo)];
    return {
      accepted: submitted.accepted,
      messageId: message.messageId,
      ...(submitted.accepted ? { providerId: submitted.id } : {}),
      acceptedRecipients: submitted.accepted ? recipients : [],
      rejectedRecipients: submitted.accepted ? [] : recipients,
      response: submitted.accepted ? `Resend accepted message ${submitted.id}.` : submitted.response,
      raw: sentRaw,
    };
  }

  const transport = smtpTransport(config);
  try {
    const info = await withMailDeadline(
      transport.sendMail({
        envelope: { from, to: envelopeTo },
        raw: deliveryRaw,
        disableFileAccess: true,
        disableUrlAccess: true,
      }),
      MAIL_TIMEOUTS.totalMs,
      () => new MailboxError(
        "The outgoing server did not confirm whether it accepted the message.",
        502,
        "SMTP_UNCERTAIN",
      ),
    );
    const acceptedRecipients = addressList(info.accepted);
    const rejectedRecipients = addressList(info.rejected);
    const accepted =
      rejectedRecipients.length === 0 &&
      envelopeTo.every((recipient) =>
        acceptedRecipients.some((entry) => entry.toLowerCase() === recipient),
      );
    return {
      accepted,
      messageId: message.messageId,
      acceptedRecipients,
      rejectedRecipients,
      response: redactSecrets(info.response ?? "", [config.resendApiKey]),
      raw: sentRaw,
    };
  } catch (error) {
    if (error instanceof MailboxError) throw error;
    const rejected = addressList((error as { rejected?: unknown }).rejected);
    const code = (error as { code?: string }).code;
    if (code === "EENVELOPE" || rejected.length > 0) {
      return {
        accepted: false,
        messageId: message.messageId,
        acceptedRecipients: addressList((error as { accepted?: unknown }).accepted),
        rejectedRecipients: rejected,
        response: redactSecrets(
          error instanceof Error ? error.message : "The outgoing server rejected the message.",
          [config.smtpPassword],
        ),
        raw: sentRaw,
      };
    }
    console.error("[mail] composer smtp send failed", safeErrorDetails(error, [config.smtpPassword]));
    if (isUncertainSmtpError(error)) {
      throw new MailboxError(
        "The outgoing server did not confirm whether it accepted the message.",
        502,
        "SMTP_UNCERTAIN",
      );
    }
    throw new MailboxError(friendlyMailError(error, "smtp"), 502, "SMTP_SEND_FAILED");
  } finally {
    transport.close();
  }
}

export async function verifySmtp(config: MailConfig) {
  if (config.provider === "resend") {
    await verifyResendConnection(config.resendApiKey);
    return;
  }

  const transport = smtpTransport(config);
  try {
    await withMailDeadline(
      transport.verify(),
      MAIL_TIMEOUTS.totalMs,
      () => new MailboxError("The outgoing mail server connection timed out.", 502, "SMTP_VERIFY_FAILED"),
    );
  } catch (error) {
    console.error("[mail] smtp verify failed", safeErrorDetails(error, [config.smtpPassword]));
    throw new MailboxError(friendlyMailError(error, "smtp"), 502, "SMTP_VERIFY_FAILED");
  } finally {
    transport.close();
  }
}

function addressList(value: unknown) {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((entry): entry is string => typeof entry === "string");
}

export async function submitAuthorizedMessage(
  config: MailConfig,
  message: { subject: string; text: string; html: string; to: string; idempotencyKey?: string },
): Promise<CompiledSubmission> {
  const to = normalizeEmail(message.to);
  assertAuthorizedParties(config, { from: config.fromEmail, to });
  return submitSingleRecipientMessage(config, { ...message, to });
}

/**
 * One SMTP message, one envelope recipient, no Cc or Bcc.
 * Caller must already have authorized the address. Test-list members are not
 * on the environment allowlist; single-recipient tests still use
 * submitAuthorizedMessage.
 *
 * Optional `from` / `replyTo` override MailConfig for campaign delivery only;
 * Settings tests and composer keep the default config addresses.
 */
export async function submitSingleRecipientMessage(
  config: MailConfig,
  message: {
    subject: string;
    text: string;
    html: string;
    to: string;
    idempotencyKey?: string;
    from?: string;
    replyTo?: string;
  },
): Promise<CompiledSubmission> {
  const to = normalizeEmail(message.to);
  const fromEmail = normalizeEmail(message.from?.trim() || config.fromEmail);
  const replyToEmail = normalizeEmail(message.replyTo?.trim() || config.email);
  const domain = fromEmail.split("@")[1] ?? "localhost";
  const messageId = `<${crypto.randomUUID()}@${domain}>`;
  const mail: SendMailOptions = {
    from: { name: config.senderName, address: fromEmail },
    replyTo: replyToEmail,
    to,
    subject: message.subject,
    text: message.text,
    html: message.html,
    messageId,
    date: new Date(),
    disableFileAccess: true,
    disableUrlAccess: true,
  };

  const compiler = createTransport({
    streamTransport: true,
    buffer: true,
    newline: "unix",
  });

  let raw: Buffer;
  try {
    const compiled = await compiler.sendMail(mail);
    if (!Buffer.isBuffer(compiled.message)) {
      throw new MailboxError("The message could not be prepared.", 502, "COMPOSE_FAILED");
    }
    raw = compiled.message;
  } catch (error) {
    if (error instanceof MailboxError) {
      throw error;
    }
    throw new MailboxError("The message could not be prepared.", 502, "COMPOSE_FAILED");
  } finally {
    compiler.close();
  }

  if (config.provider === "resend") {
    const submitted = await sendResendEmail(
      config.resendApiKey,
      {
        from: resendFrom(config, fromEmail),
        to: [to],
        reply_to: replyToEmail,
        subject: message.subject,
        text: message.text,
        html: message.html,
        headers: { "Message-ID": messageId },
      },
      message.idempotencyKey ?? resendIdempotencyKey(messageId),
    );
    return {
      accepted: submitted.accepted,
      messageId,
      ...(submitted.accepted ? { providerId: submitted.id } : {}),
      acceptedRecipients: submitted.accepted ? [to] : [],
      rejectedRecipients: submitted.accepted ? [] : [to],
      response: submitted.accepted ? `Resend accepted message ${submitted.id}.` : submitted.response,
      raw,
    };
  }

  const transport = smtpTransport(config);
  try {
    const info = await withMailDeadline(
      transport.sendMail({
        envelope: {
          from: fromEmail,
          to,
        },
        raw,
        disableFileAccess: true,
        disableUrlAccess: true,
      }),
      MAIL_TIMEOUTS.totalMs,
      () => new MailboxError(
        "The outgoing server did not confirm whether it accepted the message.",
        502,
        "SMTP_UNCERTAIN",
      ),
    );
    const acceptedRecipients = addressList(info.accepted);
    const rejectedRecipients = addressList(info.rejected);
    const accepted = acceptedRecipients.some((recipient) => normalizeEmail(recipient) === to);
    return {
      accepted: accepted && rejectedRecipients.length === 0,
      messageId,
      acceptedRecipients,
      rejectedRecipients,
      response: redactSecrets(info.response ?? "", [config.resendApiKey]),
      raw,
    };
  } catch (error) {
    if (error instanceof MailboxError) throw error;
    const rejected = addressList((error as { rejected?: unknown }).rejected);
    const code = (error as { code?: string }).code;
    if (code === "EENVELOPE" || rejected.length > 0) {
      return {
        accepted: false,
        messageId,
        acceptedRecipients: addressList((error as { accepted?: unknown }).accepted),
        rejectedRecipients: rejected,
        response: redactSecrets(
          error instanceof Error ? error.message : "The outgoing server rejected the message.",
          [config.resendApiKey],
        ),
        raw,
      };
    }
    console.error("[mail] smtp send failed", safeErrorDetails(error, [config.resendApiKey]));
    if (isUncertainSmtpError(error)) {
      throw new MailboxError(
        "The outgoing server did not confirm whether it accepted the message.",
        502,
        "SMTP_UNCERTAIN",
      );
    }
    throw new MailboxError(friendlyMailError(error, "smtp"), 502, "SMTP_SEND_FAILED");
  } finally {
    transport.close();
  }
}
