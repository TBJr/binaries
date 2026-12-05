import { z } from "zod";

export const mailPageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000),
  limit: z.coerce.number().int().min(1).max(50),
});

export const mailboxFolderSchema = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine(
    (value) => !value.includes("\u0000") && !value.includes("\n") && !value.includes("\r"),
    "Invalid folder",
  );

/** IMAP numeric UIDs or Resend receiving UUIDs. */
export const mailUidSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine(
    (value) =>
      /^[1-9]\d*$/.test(value)
        ? Number(value) <= Number.MAX_SAFE_INTEGER
        : /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value),
    "Invalid message",
  );

export const individualSendSchema = z.object({
  senderEmail: z.string().trim().max(320),
  to: z.array(z.string().trim().min(1).max(320)).min(1).max(3),
  cc: z.array(z.string().trim().min(1).max(320)).max(3).default([]),
  bcc: z.array(z.string().trim().min(1).max(320)).max(3).default([]),
  subject: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((value) => !/[\r\n]/.test(value), "Subject cannot contain line breaks"),
  contentJson: z.unknown(),
  draftId: z.string().trim().min(1).max(80).nullable().optional(),
  idempotencyKey: z.string().uuid(),
  confirm: z.literal(true),
});

export const individualSendListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(25).default(10),
});

const testMessageFields = {
  subject: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((value) => !/[\r\n]/.test(value), "Subject cannot contain line breaks"),
  text: z.string().trim().min(1).max(20_000),
  html: z.string().max(100_000).optional(),
  confirm: z.literal(true),
  idempotencyKey: z.string().uuid(),
  recipientMode: z.enum(["single", "test_list"]).default("single"),
  testRecipient: z.string().trim().email().optional(),
  testListId: z.string().uuid().optional(),
};

export const testSendSchema = z.object(testMessageFields).superRefine((value, ctx) => {
  if (value.recipientMode === "test_list") {
    if (!value.testListId) {
      ctx.addIssue({ code: "custom", path: ["testListId"], message: "Choose a test list." });
    }
    return;
  }
  if (!value.testRecipient) {
    ctx.addIssue({
      code: "custom",
      path: ["testRecipient"],
      message: "Choose an authorized test recipient.",
    });
  }
});
