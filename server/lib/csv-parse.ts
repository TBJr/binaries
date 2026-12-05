import { parse } from "csv-parse/sync";

export type ParsedCsv = {
  headers: string[];
  rows: string[][];
};

const GENERIC_PARSE_MESSAGE =
  "The CSV could not be parsed. Check quoting and encoding, then try again.";

const QUOTE_PARSE_MESSAGE =
  'The CSV has invalid quoting. Escape double quotes as "" inside fields, or remove stray quotes, then try again.';

const DELIMITER_PARSE_MESSAGE =
  "The CSV columns could not be detected. Export as CSV (UTF-8) using comma or semicolon separators, then try again.";

const EMPTY_PARSE_MESSAGE =
  "The CSV has no header row. Include a header with an Email column and try again.";

export class CsvParseError extends Error {
  constructor(message = GENERIC_PARSE_MESSAGE) {
    super(message);
    this.name = "CsvParseError";
  }
}

const PARSE_BASE = {
  bom: true,
  relax_column_count: true,
  skip_empty_lines: true,
  trim: true,
  relax_quotes: true,
} as const;

const DELIMITERS = [",", ";", "\t"] as const;

function normalizeCsvText(csvText: string): string {
  return csvText.replace(/[\u201C\u201D]/g, '"');
}

function csvErrorCode(error: unknown): string | undefined {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return undefined;
}

function messageForParseError(error: unknown): string {
  const code = csvErrorCode(error);
  if (
    code === "CSV_QUOTE_NOT_CLOSED" ||
    code === "CSV_INVALID_CLOSING_QUOTE" ||
    code === "INVALID_OPENING_QUOTE" ||
    code === "CSV_NON_TRIMABLE_CHAR_AFTER_CLOSING_QUOTE"
  ) {
    return QUOTE_PARSE_MESSAGE;
  }
  return GENERIC_PARSE_MESSAGE;
}

function parseWithDelimiter(csvText: string, delimiter: string): string[][] {
  return parse(csvText, {
    ...PARSE_BASE,
    delimiter,
  }) as string[][];
}

function maxRowWidth(records: string[][]): number {
  let max = 0;
  for (const row of records) {
    if (row.length > max) max = row.length;
  }
  return max;
}

function scoreRecords(records: string[][]): number {
  if (records.length === 0) return 0;
  const widths = records.map((row) => row.length);
  const max = maxRowWidth(records);
  if (max <= 1) return 1;
  const matching = widths.filter((width) => width === max).length;
  return max * 1000 + matching;
}

function looksCollapsedWithOtherDelimiter(csvText: string, records: string[][]): boolean {
  if (records.length === 0) return false;
  if (maxRowWidth(records) > 1) return false;
  const sample = records
    .slice(0, 5)
    .map((row) => row[0] ?? "")
    .join("\n");
  return /;/.test(sample) || /\t/.test(sample) || /;|\t/.test(csvText.split(/\r?\n/, 3).join("\n"));
}

function parseRecords(csvText: string): string[][] {
  const errors: unknown[] = [];
  let best: string[][] | null = null;
  let bestScore = -1;

  for (const delimiter of DELIMITERS) {
    try {
      const records = parseWithDelimiter(csvText, delimiter);
      const score = scoreRecords(records);
      if (score > bestScore) {
        best = records;
        bestScore = score;
      }
    } catch (error) {
      errors.push(error);
    }
  }

  if (best) {
    if (looksCollapsedWithOtherDelimiter(csvText, best)) {
      throw new CsvParseError(DELIMITER_PARSE_MESSAGE);
    }
    return best;
  }

  throw new CsvParseError(messageForParseError(errors[0]));
}

export function parseCsvText(csvText: string, maxRows: number): ParsedCsv {
  const normalized = normalizeCsvText(csvText);
  let records: string[][];
  try {
    records = parseRecords(normalized);
  } catch (error) {
    if (error instanceof CsvParseError) throw error;
    throw new CsvParseError(messageForParseError(error));
  }

  if (records.length === 0) {
    return { headers: [], rows: [] };
  }

  const headers = records[0].map((cell) => String(cell ?? "").trim());
  if (headers.length === 0 || headers.every((header) => header.length === 0)) {
    throw new CsvParseError(EMPTY_PARSE_MESSAGE);
  }

  const dataRows = records.slice(1, maxRows + 1).map((row) => row.map((cell) => String(cell ?? "")));
  return { headers, rows: dataRows };
}

export function getCell(row: string[], headers: string[], columnName: string): string {
  const index = headers.indexOf(columnName);
  if (index < 0) return "";
  return String(row[index] ?? "").trim();
}
