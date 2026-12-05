import { z } from "zod";

export const IMPORT_LIMITS = {
  maxFileBytes: 2_000_000,
  maxRows: 10_000,
  previewRows: 25,
} as const;

const optionalMappedColumn = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  });

export const csvColumnMappingSchema = z.object({
  email: z.string().trim().min(1),
  firstName: optionalMappedColumn,
  lastName: optionalMappedColumn,
  company: optionalMappedColumn,
  phone: optionalMappedColumn,
});

export const importPreviewSchema = z.object({
  csvText: z.string().min(1).max(IMPORT_LIMITS.maxFileBytes),
});

export const importContactsSchema = z.object({
  csvText: z.string().min(1).max(IMPORT_LIMITS.maxFileBytes),
  mapping: csvColumnMappingSchema,
});
