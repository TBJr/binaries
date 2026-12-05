import { z } from "zod";

import { normalizeEmail } from "../lib/email-normalization.js";

export type CampaignMailAddressInput = {
  campaignFromEnv?: string | null;
  campaignReplyToEnv?: string | null;
  campaignSenderEmail?: string | null;
  configFromEmail: string;
  /** Optional MailConfig reply-to fallback when campaign reply-to env and From are unavailable. */
  configReplyToEmail?: string;
};

export type CampaignMailAddresses = {
  fromEmail: string;
  replyToEmail: string;
};

const optionalEmail = z.preprocess(
  (value) => (value === "" || value === undefined || value === null ? undefined : value),
  z.string().email().optional(),
);

function cleanEmail(value: string | null | undefined) {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return normalizeEmail(trimmed);
}

/** Read optional campaign sender env without loading the full worker schema. */
export function loadCampaignSenderEnv(env: NodeJS.ProcessEnv = process.env) {
  return {
    CAMPAIGN_FROM_EMAIL: optionalEmail.parse(env.CAMPAIGN_FROM_EMAIL),
    CAMPAIGN_REPLY_TO_EMAIL: optionalEmail.parse(env.CAMPAIGN_REPLY_TO_EMAIL),
  };
}

/**
 * Resolve campaign delivery From / Reply-To without changing transactional mail config.
 * Precedence — From: CAMPAIGN_FROM_EMAIL → campaign.senderEmail → MailConfig.fromEmail
 * Reply-To: CAMPAIGN_REPLY_TO_EMAIL → resolved From → optional MailConfig.email
 */
export function resolveCampaignMailAddresses(input: CampaignMailAddressInput): CampaignMailAddresses {
  const fromEmail =
    cleanEmail(input.campaignFromEnv) ??
    cleanEmail(input.campaignSenderEmail) ??
    normalizeEmail(input.configFromEmail);

  const configReplyToEmail = input.configReplyToEmail
    ? normalizeEmail(input.configReplyToEmail)
    : null;

  const replyToEmail =
    cleanEmail(input.campaignReplyToEnv) ?? fromEmail ?? configReplyToEmail ?? fromEmail;

  return { fromEmail, replyToEmail };
}
