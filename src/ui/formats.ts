import type { Ajv } from 'ajv';

/**
 * Formatted text inputs of the Screen Designer (email, phone, URL, national ID). The patterns are
 * shared by the value schema (server) and the browser check, so both agree.
 */

/** Thai mobile / landline number: 0 and 8-9 digits, or +66 and 8-9 digits (no spaces or dashes). */
export const PHONE_PATTERN = '^(0[0-9]{8,9}|\\+66[0-9]{8,9})$';
/** Web address: http or https only (never javascript: or data:). */
export const URL_PATTERN = '^https?://[^\\s]+$';
export const NATIONAL_ID_PATTERN = '^[0-9]{13}$';
/** Pragmatic address check shared with the browser (the server uses the stricter ajv-formats `email`). */
export const EMAIL_PATTERN = '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$';

/** Thai national ID: 13 digits whose last digit is a mod-11 check digit of the first twelve. */
export function isThaiNationalId(v: string): boolean {
  if (!/^[0-9]{13}$/.test(v)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(v[i]) * (13 - i);
  return (11 - (sum % 11)) % 10 === Number(v[12]);
}

/** 1-2345-67890-12-3 */
export function formatNationalId(v: unknown): string {
  return typeof v === 'string' && /^[0-9]{13}$/.test(v) ? `${v[0]}-${v.slice(1, 5)}-${v.slice(5, 10)}-${v.slice(10, 12)}-${v[12]}` : typeof v === 'string' ? v : '—';
}

/** Adds the formats the screen components use to an Ajv instance. */
export function addUiFormats(ajv: Ajv): void {
  ajv.addFormat('thai-national-id', { type: 'string', validate: isThaiNationalId });
}
