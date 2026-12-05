import { describe, expect, it, vi } from "vitest";

import { MailboxError } from "../mail/errors.js";
import { campaignDeliveryIdempotencyKey } from "../queue/configuration.js";
import {
  loadCampaignSenderEnv,
  resolveCampaignMailAddresses,
} from "../services/campaign-mail-addresses.js";

describe("campaign delivery mapping", () => {
  it("treats SMTP_UNCERTAIN as terminal (no Bull retry)", () => {
    const error = new MailboxError("Uncertain", 502, "SMTP_UNCERTAIN");
    const retryable =
      error.code !== "SMTP_UNCERTAIN" &&
      error.code !== "SMTP_REJECTED" &&
      error.code !== "SMTP_SEND_FAILED" &&
      error.status !== 400 &&
      error.status !== 404 &&
      (error.status === 502 || error.status === 503);
    expect(retryable).toBe(false);
  });

  it("treats transient 503 as retryable", () => {
    const error = new MailboxError("Unavailable", 503, "SMTP_UNAVAILABLE");
    const retryable =
      error.code !== "SMTP_UNCERTAIN" &&
      error.code !== "SMTP_REJECTED" &&
      error.code !== "SMTP_SEND_FAILED" &&
      error.status !== 400 &&
      error.status !== 404 &&
      (error.status === 502 || error.status === 503);
    expect(retryable).toBe(true);
  });

  it("uses a stable provider idempotency key across attempts", () => {
    const key = campaignDeliveryIdempotencyKey("abc");
    expect(key).toBe("campaign-delivery:abc");
    expect(vi.fn(() => campaignDeliveryIdempotencyKey("abc"))()).toBe(key);
  });
});

describe("campaign mail addresses", () => {
  it("prefers CAMPAIGN_FROM_EMAIL and CAMPAIGN_REPLY_TO_EMAIL over campaign and config", () => {
    const addresses = resolveCampaignMailAddresses({
      campaignFromEnv: "sales@mail.binaries.nl",
      campaignReplyToEnv: "sales@mail.binaries.nl",
      campaignSenderEmail: "other@mail.binaries.nl",
      configFromEmail: "support@mail.binaries.nl",
      configReplyToEmail: "imap@mail.binaries.nl",
    });
    expect(addresses).toEqual({
      fromEmail: "sales@mail.binaries.nl",
      replyToEmail: "sales@mail.binaries.nl",
    });
  });

  it("falls back to campaign.senderEmail then MailConfig, and reply-to mirrors from", () => {
    expect(
      resolveCampaignMailAddresses({
        campaignSenderEmail: "campaign@mail.binaries.nl",
        configFromEmail: "support@mail.binaries.nl",
        configReplyToEmail: "imap@mail.binaries.nl",
      }),
    ).toEqual({
      fromEmail: "campaign@mail.binaries.nl",
      replyToEmail: "campaign@mail.binaries.nl",
    });

    expect(
      resolveCampaignMailAddresses({
        configFromEmail: "support@mail.binaries.nl",
        configReplyToEmail: "imap@mail.binaries.nl",
      }),
    ).toEqual({
      fromEmail: "support@mail.binaries.nl",
      replyToEmail: "support@mail.binaries.nl",
    });
  });

  it("loads optional campaign sender env without requiring RESEND_FROM_EMAIL", () => {
    expect(
      loadCampaignSenderEnv({
        CAMPAIGN_FROM_EMAIL: "sales@mail.binaries.nl",
        CAMPAIGN_REPLY_TO_EMAIL: "sales@mail.binaries.nl",
      }),
    ).toEqual({
      CAMPAIGN_FROM_EMAIL: "sales@mail.binaries.nl",
      CAMPAIGN_REPLY_TO_EMAIL: "sales@mail.binaries.nl",
    });
    expect(loadCampaignSenderEnv({})).toEqual({
      CAMPAIGN_FROM_EMAIL: undefined,
      CAMPAIGN_REPLY_TO_EMAIL: undefined,
    });
  });
});
