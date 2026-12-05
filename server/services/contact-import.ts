import { and, eq } from "drizzle-orm";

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

function mappedColumn(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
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

    let existing: { id: string } | undefined;
    try {
      const [found] = await db
        .select({ id: contacts.id })
        .from(contacts)
        .where(and(eq(contacts.userId, userId), eq(contacts.email, email)))
        .limit(1);
      existing = found;
    } catch {
      results.invalid += 1;
      results.errors.push({ row: rowNumber, message: "Could not check for existing contact" });
      continue;
    }

    if (existing) {
      results.duplicates += 1;
      continue;
    }

    results.validRows += 1;

    let suppressed: { id: string } | undefined;
    try {
      const [found] = await db
        .select({ id: emailSuppressions.id })
        .from(emailSuppressions)
        .where(and(eq(emailSuppressions.userId, userId), eq(emailSuppressions.email, email)))
        .limit(1);
      suppressed = found;
    } catch {
      results.invalid += 1;
      results.errors.push({ row: rowNumber, message: "Could not check suppression list" });
      continue;
    }

    const firstName = firstNameColumn
      ? getCell(row, parsed.headers, firstNameColumn).slice(0, CONTACT_LIMITS.firstNameMax)
      : "";
    const lastName = lastNameColumn
      ? getCell(row, parsed.headers, lastNameColumn).slice(0, CONTACT_LIMITS.lastNameMax)
      : "";
    const company = companyColumn
      ? getCell(row, parsed.headers, companyColumn).slice(0, CONTACT_LIMITS.companyMax)
      : "";
    const phone = phoneColumn
      ? getCell(row, parsed.headers, phoneColumn).slice(0, CONTACT_LIMITS.phoneMax)
      : "";

    const status = suppressed ? "unsubscribed" : "unknown";
    if (suppressed) {
      results.suppressed += 1;
    }

    try {
      await db.insert(contacts).values({
        id: crypto.randomUUID(),
        userId,
        email,
        firstName,
        lastName,
        company,
        phone,
        subscriptionStatus: status,
      });
      results.imported += 1;
    } catch (error) {
      const pgCode = (error as { code?: string }).code;
      if (pgCode === "23505") {
        results.duplicates += 1;
      } else {
        results.invalid += 1;
        results.errors.push({ row: rowNumber, message: "Could not import row" });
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
