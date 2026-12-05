import { afterEach, describe, expect, it, vi } from "vitest";

import type { MailConfig } from "../mail/configuration.js";
import {
  listResendInboxMessages,
  readResendInboxMessage,
  receivedEmailMatchesInbound,
} from "../mail/resend-receiving.js";

function baseConfig(overrides: Partial<MailConfig> = {}): MailConfig {
  return {
    provider: "resend",
    smtpHost: "smtp.resend.com",
    smtpPort: 465,
    smtpSecure: true,
    smtpUser: "resend",
    smtpPassword: "re_test",
    imapHost: "mail.spacemail.com",
    imapPort: 993,
    imapSecure: true,
    imapConfigured: false,
    resendInboundEmail: "sales@mail.binaries.nl",
    email: "sales@mail.binaries.nl",
    password: "",
    resendApiKey: "re_test",
    fromEmail: "support@mail.binaries.nl",
    testRecipients: [],
    senderName: "Binaries.nl",
    ...overrides,
  };
}

describe("receivedEmailMatchesInbound", () => {
  it("matches the configured sales address and rejects other Resend inboxes", () => {
    expect(
      receivedEmailMatchesInbound("sales@mail.binaries.nl", {
        to: ["sales@mail.binaries.nl"],
      }),
    ).toBe(true);
    expect(
      receivedEmailMatchesInbound("sales@mail.binaries.nl", {
        to: ["security@binaries.nl"],
      }),
    ).toBe(false);
    expect(
      receivedEmailMatchesInbound("sales@mail.binaries.nl", {
        to: ["Security Name <security@binaries.nl>"],
        received_for: ["sales@mail.binaries.nl"],
      }),
    ).toBe(true);
  });
});

describe("listResendInboxMessages", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("always queries Resend with the configured to filter and drops other addresses", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        urls.push(url);
        return Response.json({
          object: "list",
          has_more: false,
          data: [
            {
              id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              to: ["sales@mail.binaries.nl"],
              from: "customer@example.com",
              subject: "Quote request",
              created_at: "2026-12-05T12:00:00.000Z",
            },
            {
              id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
              to: ["security@binaries.nl"],
              from: "alert@example.com",
              subject: "Should not appear",
              created_at: "2026-12-05T11:00:00.000Z",
            },
          ],
        });
      }),
    );

    const result = await listResendInboxMessages(baseConfig(), 1, 25);
    expect(urls[0]).toContain("/emails/receiving?");
    expect(urls[0]).toContain("to=sales%40mail.binaries.nl");
    expect(result.inboxAddress).toBe("sales@mail.binaries.nl");
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]?.uid).toBe("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    expect(result.messages[0]?.to).toContain("sales@mail.binaries.nl");
    expect(JSON.stringify(result.messages)).not.toContain("security@binaries.nl");
  });
});

describe("readResendInboxMessage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("rejects detail for messages that are not addressed to the inbound mailbox", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          to: ["security@binaries.nl"],
          from: "alert@example.com",
          subject: "Secret",
          text: "nope",
          html: "<p>nope</p>",
          attachments: [],
        }),
      ),
    );

    await expect(
      readResendInboxMessage(baseConfig(), "cccccccc-cccc-4ccc-8ccc-cccccccccccc"),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("returns body and attachments for matching sales inbound mail", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          to: ["sales@mail.binaries.nl"],
          from: "customer@example.com",
          subject: "Hello",
          text: "Body text",
          html: "<p>Body text</p>",
          created_at: "2026-12-05T12:00:00.000Z",
          attachments: [
            {
              id: "att-1",
              filename: "quote.pdf",
              content_type: "application/pdf",
              size: 128,
            },
          ],
        }),
      ),
    );

    const message = await readResendInboxMessage(baseConfig(), "dddddddd-dddd-4ddd-8ddd-dddddddddddd");
    expect(message.uid).toBe("dddddddd-dddd-4ddd-8ddd-dddddddddddd");
    expect(message.to).toContain("sales@mail.binaries.nl");
    expect(message.text).toContain("Body text");
    expect(message.attachments).toEqual([
      { name: "quote.pdf", contentType: "application/pdf", size: 128 },
    ]);
  });
});
