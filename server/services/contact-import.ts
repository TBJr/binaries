import { and, eq, inArray } from "drizzle-orm";

import type { Database } from "../db/index.js";
import { contacts, emailSuppressions } from "../db/schema.js";
import { AUDIT_ACTIONS } from "../lib/audit-taxonomy.js";
import { getCell, parseCsvText } from "../lib/csv-parse.js";
import { isValidEmail, normalizeEmail } from "../lib/email-normalization.js";
import { IMPORT_LIMITS } from "../validation/contact-import.js";
import { CONTACT_LIMITS } from "../validation/contacts.js";
import { recordAuditEvent } from "./audit-log.js";

export type ColumnMapping = {
  email: string;
  firstName?: string;
  lastName?: string;
  company?: string;
  phone?: string;
};

/** Max emails per batched existence/suppression/insert round trip. */
export const IMPORT_DB_CHUNK_SIZE = 500;

type CandidateRow = {
  rowNumber: number;
  email: string;
  firstName: string;
  lastName: string;
  company: string;
  phone: string;
};

function mappedColumn(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function chunkArray<T>(items: T[], size: number): T[][] {
  if (items.length === 0) return [];
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

export function previewCsvImport(csvText: string) {
  const parsed = parseCsvText(csvText, IMPORT_LIMITS.previewRows);
  return {
    headers: parsed.headers,
    previewRows: parsed.rows,
    totalDataRows: parseCsvText(csvText, IMPORT_LIMITS.maxRows).rows.length,
  };
}

export async function executeCsvImport(
  db: Database,
  userId: string,
  csvText: string,
  mapping: ColumnMapping,
  actorUserId?: string,
) {
  const parsed = parseCsvText(csvText, IMPORT_LIMITS.maxRows);
  const results = {
    totalRows: parsed.rows.length,
    validRows: 0,
    imported: 0,
    duplicates: 0,
    invalid: 0,
    suppressed: 0,
    errors: [] as { row: number; message: string }[],
  };

  const emailColumn = mappedColumn(mapping.email);
  if (!emailColumn) {
    results.invalid = parsed.rows.length;
    results.errors.push({ row: 0, message: "Email column mapping is required" });
    return results;
  }

  const firstNameColumn = mappedColumn(mapping.firstName);
  const lastNameColumn = mappedColumn(mapping.lastName);
  const companyColumn = mappedColumn(mapping.company);
  const phoneColumn = mappedColumn(mapping.phone);

  const seenInFile = new Set<string>();
  const candidates: CandidateRow[] = [];

  for (let index = 0; index < parsed.rows.length; index += 1) {
    const row = parsed.rows[index];
    const rowNumber = index + 2;
    const rawEmail = getCell(row, parsed.headers, emailColumn);

    if (!rawEmail) {
      results.invalid += 1;
      results.errors.push({ row: rowNumber, message: "Missing email" });
      continue;
    }

    const email = normalizeEmail(rawEmail);
    if (!isValidEmail(email)) {
      results.invalid += 1;
      results.errors.push({ row: rowNumber, message: "Invalid email" });
      continue;
    }

    if (seenInFile.has(email)) {
      results.duplicates += 1;
      continue;
    }
    seenInFile.add(email);

    candidates.push({
      rowNumber,
      email,
      firstName: firstNameColumn
        ? getCell(row, parsed.headers, firstNameColumn).slice(0, CONTACT_LIMITS.firstNameMax)
        : "",
      lastName: lastNameColumn
        ? getCell(row, parsed.headers, lastNameColumn).slice(0, CONTACT_LIMITS.lastNameMax)
        : "",
      company: companyColumn
        ? getCell(row, parsed.headers, companyColumn).slice(0, CONTACT_LIMITS.companyMax)
        : "",
      phone: phoneColumn
        ? getCell(row, parsed.headers, phoneColumn).slice(0, CONTACT_LIMITS.phoneMax)
        : "",
    });
  }

  for (const chunk of chunkArray(candidates, IMPORT_DB_CHUNK_SIZE)) {
    const emails = chunk.map((candidate) => candidate.email);

    let existingEmails: Set<string>;
    let suppressedEmails: Set<string>;
    try {
      const [existingRows, suppressedRows] = await Promise.all([
        db
          .select({ email: contacts.email })
          .from(contacts)
          .where(and(eq(contacts.userId, userId), inArray(contacts.email, emails))),
        db
          .select({ email: emailSuppressions.email })
          .from(emailSuppressions)
          .where(and(eq(emailSuppressions.userId, userId), inArray(emailSuppressions.email, emails))),
      ]);
      existingEmails = new Set(existingRows.map((row) => row.email));
      suppressedEmails = new Set(suppressedRows.map((row) => row.email));
    } catch {
      for (const candidate of chunk) {
        results.invalid += 1;
        results.errors.push({
          row: candidate.rowNumber,
          message: "Could not check for existing contact",
        });
      }
      continue;
    }

    const toInsert: CandidateRow[] = [];
    for (const candidate of chunk) {
      if (existingEmails.has(candidate.email)) {
        results.duplicates += 1;
        continue;
      }
      results.validRows += 1;
      if (suppressedEmails.has(candidate.email)) {
        results.suppressed += 1;
      }
      toInsert.push(candidate);
    }

    if (toInsert.length === 0) continue;

    try {
      const inserted = await db
        .insert(contacts)
        .values(
          toInsert.map((candidate) => ({
            id: crypto.randomUUID(),
            userId,
            email: candidate.email,
            firstName: candidate.firstName,
            lastName: candidate.lastName,
            company: candidate.company,
            phone: candidate.phone,
            subscriptionStatus: suppressedEmails.has(candidate.email) ? "unsubscribed" : "unknown",
          })),
        )
        .onConflictDoNothing({ target: [contacts.userId, contacts.email] })
        .returning({ email: contacts.email });

      const insertedEmails = new Set(inserted.map((row) => row.email));
      results.imported += insertedEmails.size;
      results.duplicates += toInsert.length - insertedEmails.size;
    } catch (error) {
      const pgCode = (error as { code?: string }).code;
      if (pgCode === "23505") {
        results.duplicates += toInsert.length;
        continue;
      }
      for (const candidate of toInsert) {
        results.invalid += 1;
        results.validRows -= 1;
        if (suppressedEmails.has(candidate.email)) {
          results.suppressed -= 1;
        }
        results.errors.push({ row: candidate.rowNumber, message: "Could not import row" });
      }
    }
  }

  try {
    await recordAuditEvent(db, {
      action: AUDIT_ACTIONS.contactsImported,
      category: "CONTACT",
      actorUserId: actorUserId ?? userId,
      resourceType: "contact_import",
      metadata: {
        totalRows: results.totalRows,
        imported: results.imported,
        duplicates: results.duplicates,
        invalid: results.invalid,
        suppressed: results.suppressed,
      },
    });
  } catch (error) {
    console.error("[contacts.import] audit event failed", error);
  }

  return results;
}
