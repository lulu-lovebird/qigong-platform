import { z } from 'zod';
import { e164PhoneRegex, normalizeE164Phone, regionDefaultCountryCode } from './phone-e164.js';

export interface RosterCsvEntry {
  readonly name: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly className: string;
}

export interface RosterCsvRowError {
  readonly row: number;
  readonly reason: string;
}

export interface RosterCsvParseResult {
  readonly totalRows: number;
  readonly entries: RosterCsvEntry[];
  readonly errors: RosterCsvRowError[];
}

const emailSchema = z.string().email().max(254);

const hasControlChars = (value: string) => {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

const parseCsvRows = (input: string): string[][] => {
  const text = input.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field);
  if (row.some((cell) => cell.trim() !== '')) rows.push(row);
  return rows;
};

const normalizeHeader = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');

const headerColumnMap: Readonly<Record<string, keyof RosterCsvEntry>> = {
  name: 'name',
  learnername: 'name',
  姓名: 'name',
  phone: 'phone',
  phonee164: 'phone',
  phonenumber: 'phone',
  電話: 'phone',
  電話號碼: 'phone',
  手機: 'phone',
  手機號碼: 'phone',
  聯絡電話: 'phone',
  email: 'email',
  websiteemail: 'email',
  電子郵件: 'email',
  信箱: 'email',
  class: 'className',
  classname: 'className',
  班別: 'className',
  班級: 'className',
  課程: 'className'
};

export const resolveRosterDefaultCountryCode = (
  regionCode?: string | null,
  fallbackCountryCode = '+886'
): string => {
  if (regionCode && regionCode !== 'other-general') {
    return regionDefaultCountryCode(regionCode);
  }
  return fallbackCountryCode;
};

export const parseLearnerRosterCsv = (
  csvText: string,
  defaultCountryCode = '+886'
): RosterCsvParseResult => {
  const rows = parseCsvRows(csvText);
  if (rows.length === 0) {
    return { totalRows: 0, entries: [], errors: [{ row: 1, reason: 'empty_csv' }] };
  }

  const headerRow = rows[0]!;
  const indices: Partial<Record<keyof RosterCsvEntry, number>> = {};
  headerRow.forEach((rawHeader, idx) => {
    const mapped = headerColumnMap[normalizeHeader(rawHeader)];
    if (mapped && indices[mapped] === undefined) {
      indices[mapped] = idx;
    }
  });

  if (
    indices.name === undefined ||
    indices.phone === undefined ||
    indices.email === undefined ||
    indices.className === undefined
  ) {
    return {
      totalRows: Math.max(0, rows.length - 1),
      entries: [],
      errors: [{ row: 1, reason: 'missing_required_headers' }]
    };
  }

  const deduped = new Map<string, RosterCsvEntry>();
  const errors: RosterCsvRowError[] = [];

  for (let i = 1; i < rows.length; i++) {
    const cols = rows[i]!;
    const rowNumber = i + 1;
    const name = (cols[indices.name] ?? '').trim();
    const rawPhone = (cols[indices.phone] ?? '').trim();
    const email = (cols[indices.email] ?? '').trim().toLowerCase();
    const className = (cols[indices.className] ?? '').trim();

    if (!name || name.length > 150 || hasControlChars(name)) {
      errors.push({ row: rowNumber, reason: 'invalid_name' });
      continue;
    }

    let phone: string | null = null;
    if (rawPhone !== '') {
      const normalizedPhone = normalizeE164Phone(rawPhone, defaultCountryCode);
      if (!e164PhoneRegex.test(normalizedPhone)) {
        errors.push({ row: rowNumber, reason: 'invalid_phone' });
        continue;
      }
      phone = normalizedPhone;
    }

    let validEmail: string | null = null;
    if (email !== '') {
      if (!emailSchema.safeParse(email).success) {
        errors.push({ row: rowNumber, reason: 'invalid_email' });
        continue;
      }
      validEmail = email;
    }

    if (phone === null && validEmail === null) {
      errors.push({ row: rowNumber, reason: 'missing_phone_and_email' });
      continue;
    }

    if (!className || className.length > 150 || hasControlChars(className)) {
      errors.push({ row: rowNumber, reason: 'invalid_class' });
      continue;
    }

    const key = `${name.toLowerCase()}\0${phone ?? ''}\0${validEmail ?? ''}`;
    deduped.set(key, { name, phone, email: validEmail, className });
  }

  return {
    totalRows: rows.length - 1,
    entries: Array.from(deduped.values()),
    errors
  };
};
