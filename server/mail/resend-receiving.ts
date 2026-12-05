import { normalizeEmail } from "../lib/email-normalization.js";
import type { MailConfig } from "./configuration.js";
import { MailboxError } from "./errors.js";
import { sanitizeInboundHtml } from "./html.js";
import type {
  PublicAttachment,
  PublicFolder,
  PublicMessage,
  PublicMessageList,
  PublicMessageSummary,
} from "./public.js";

const RESEND_RECEIVING_URL = "https://api.resend.com/emails/receiving";
const RESEND_TIMEOUT_MS = 10_000;
const RESEND_USER_AGENT = "binaries-nl-mailbox/1.0";

export const RESEND_INBOX_FOLDER_PATH = "resend-inbox";

export type ResendReceivedAttachment = {
  id: string;
  filename?: string | null;
  content_type?: string | null;
  size?: number | null;
};

export type ResendReceivedEmailSummary = {
  id: string;
  to?: string[];
  from?: string;
  created_at?: string;
  subject?: string | null;
  message_id?: string | null;
  attachments?: ResendReceivedAttachment[];
  received_for?: string[];
};

export type ResendReceivedEmailDetail = ResendReceivedEmailSummary & {
  html?: string | null;
  text?: string | null;
};

function inboundAddresses(config: Pick<MailConfig, "resendInboundEmail">) {
  const inbound = config.resendInboundEmail?.trim();
  if (!inbound) {
    throw new MailboxError("Resend inbound email is not configured.", 503, "INBOUND_NOT_CONFIGURED");
  }
  return inbound;
}

export function isResendInboundConfigured(config: Pick<MailConfig, "resendApiKey" | "resendInboundEmail">) {
  return Boolean(config.resendApiKey?.trim() && config.resendInboundEmail?.trim());
}

export function addressMatchesInbound(inboundEmail: string, candidates: Array<string | null | undefined>) {
  const target = normalizeEmail(inboundEmail);
  return candidates.some((value) => {
    if (!value?.trim()) return false;
    // Resend may return "Name <addr@host>" or bare addresses.
    const bare = value.includes("<") ? value.replace(/^.*<([^>]+)>.*$/, "$1") : value;
    return normalizeEmail(bare) === target;
  });
}

export function receivedEmailMatchesInbound(
  inboundEmail: string,
  email: Pick<ResendReceivedEmailSummary, "to" | "received_for">,
) {
  const pool = [...(email.to ?? []), ...(email.received_for ?? [])];
  return addressMatchesInbound(inboundEmail, pool);
}

async function resendGet<T>(apiKey: string, url: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "User-Agent": RESEND_USER_AGENT,
      },
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
    });
  } catch (error) {
    console.error("[mail] Resend receiving request failed", {
      name: error instanceof Error ? error.name : "Error",
    });
    throw new MailboxError("Could not load received mail from Resend.", 502, "RESEND_RECEIVING_FAILED");
  }

  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) {
      throw new MailboxError(
        "Resend rejected the API key for receiving mail. Use a key with receiving access (not send-only).",
        502,
        "RESEND_RECEIVING_FORBIDDEN",
      );
    }
    if (response.status === 404) {
      throw new MailboxError("That message could not be found.", 404, "MESSAGE_MISSING");
    }
    throw new MailboxError("Could not load received mail from Resend.", 502, "RESEND_RECEIVING_FAILED");
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new MailboxError("Could not load received mail from Resend.", 502, "RESEND_RECEIVING_FAILED");
  }
}

export async function listReceivedEmails(options: {
  apiKey: string;
  to: string;
  limit?: number;
  after?: string;
}) {
  const params = new URLSearchParams();
  params.set("to", options.to);
  params.set("limit", String(Math.min(100, Math.max(1, options.limit ?? 20))));
  if (options.after) params.set("after", options.after);

  const payload = await resendGet<{
    object?: string;
    has_more?: boolean;
    data?: ResendReceivedEmailSummary[];
  }>(options.apiKey, `${RESEND_RECEIVING_URL}?${params.toString()}`);

  return {
    hasMore: Boolean(payload.has_more),
    data: Array.isArray(payload.data) ? payload.data : [],
  };
}

export async function getReceivedEmail(apiKey: string, id: string) {
  return resendGet<ResendReceivedEmailDetail>(apiKey, `${RESEND_RECEIVING_URL}/${encodeURIComponent(id)}`);
}

export async function verifyResendReceiving(config: MailConfig) {
  const to = inboundAddresses(config);
  await listReceivedEmails({ apiKey: config.resendApiKey, to, limit: 1 });
}

function formatAddressList(values: string[] | undefined, fallback: string) {
  if (!values?.length) return fallback;
  return values.join(", ");
}

function mapAttachment(attachment: ResendReceivedAttachment): PublicAttachment {
  return {
    name: attachment.filename?.trim() || "attachment",
    contentType: attachment.content_type?.trim() || "application/octet-stream",
    size: typeof attachment.size === "number" && attachment.size >= 0 ? attachment.size : 0,
  };
}

function summarizeReceived(email: ResendReceivedEmailSummary): PublicMessageSummary {
  return {
    uid: email.id,
    subject: email.subject?.trim() || "(No subject)",
    from: email.from?.trim() || "Unknown sender",
    to: formatAddressList(email.to, "Unknown recipient"),
    date: email.created_at ?? null,
    seen: true,
    preview: email.subject?.trim() || null,
  };
}

function inboxFolder(inboundEmail: string, messageCount: number | null): PublicFolder {
  return {
    path: RESEND_INBOX_FOLDER_PATH,
    name: `Inbox (${inboundEmail})`,
    specialUse: "\\Inbox",
    selectable: true,
    messages: messageCount,
  };
}

/**
 * Page through Resend receiving with a fixed `to` filter. Resend is cursor-based;
 * we walk forward until the requested page window is filled.
 */
export async function listResendInboxMessages(
  config: MailConfig,
  page: number,
  limit: number,
): Promise<PublicMessageList> {
  const inbound = inboundAddresses(config);
  const targetCount = page * limit;
  const collected: ResendReceivedEmailSummary[] = [];
  let after: string | undefined;
  let hasMore = false;

  while (collected.length < targetCount) {
    const batchLimit = Math.min(100, Math.max(limit, targetCount - collected.length));
    const batch = await listReceivedEmails({
      apiKey: config.resendApiKey,
      to: inbound,
      limit: batchLimit,
      after,
    });
    const matched = batch.data.filter((email) => receivedEmailMatchesInbound(inbound, email));
    collected.push(...matched);
    hasMore = batch.hasMore;
    if (!batch.hasMore || batch.data.length === 0) {
      hasMore = false;
      break;
    }
    after = batch.data[batch.data.length - 1]?.id;
    if (!after) break;
  }

  const start = (page - 1) * limit;
  const pageItems = collected.slice(start, start + limit);
  // If we filled the window and Resend reported more, or we truncated local matched rows.
  const moreAfterPage = hasMore || collected.length > start + pageItems.length;
  const total = moreAfterPage ? start + pageItems.length + 1 : start + pageItems.length;
  const folder = inboxFolder(inbound, moreAfterPage ? null : total);

  return {
    folder,
    folders: [folder],
    messages: pageItems.map(summarizeReceived),
    inboxAddress: inbound,
    pagination: {
      page,
      limit,
      total,
      totalPages: moreAfterPage ? page + 1 : Math.max(1, page),
    },
  };
}

export async function readResendInboxMessage(config: MailConfig, id: string): Promise<PublicMessage> {
  const inbound = inboundAddresses(config);
  const email = await getReceivedEmail(config.resendApiKey, id);
  if (!receivedEmailMatchesInbound(inbound, email)) {
    throw new MailboxError("That message could not be found.", 404, "MESSAGE_MISSING");
  }

  const text = email.text?.trim() || "";
  const html = email.html?.trim() ? sanitizeInboundHtml(email.html) : "";

  return {
    uid: email.id,
    folder: RESEND_INBOX_FOLDER_PATH,
    subject: email.subject?.trim() || "(No subject)",
    from: email.from?.trim() || "Unknown sender",
    to: formatAddressList(email.to, inbound),
    date: email.created_at ?? null,
    seen: true,
    text: text || (html ? "" : "This message has no text content."),
    html,
    bodyLimited: false,
    attachments: (email.attachments ?? []).map(mapAttachment),
  };
}
