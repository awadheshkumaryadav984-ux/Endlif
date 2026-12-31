/**
 * ENDLIF Phone Utilities
 * Standards-compliant E.164 phone number formatting, validation, and privacy masking.
 * Supports explicit country dial codes (India +91, US/CA +1, UK +44, AU +61, SG +65, AE +971, etc.)
 * without silently overriding international numbers.
 */

// Strict E.164 regex: Starts with +, followed by 7 to 15 digits (country code + subscriber number)
const E164_REGEX = /^\+[1-9]\d{6,14}$/;

export interface CountryDialCode {
  code: string;
  dial: string;
  label: string;
}

export const COUNTRY_DIAL_CODES: CountryDialCode[] = [
  { code: 'IN', dial: '+91', label: 'India (+91)' },
  { code: 'US', dial: '+1', label: 'US / Canada (+1)' },
  { code: 'GB', dial: '+44', label: 'UK (+44)' },
  { code: 'EU', dial: '+49', label: 'Germany (+49)' },
  { code: 'AU', dial: '+61', label: 'Australia (+61)' },
  { code: 'SG', dial: '+65', label: 'Singapore (+65)' },
  { code: 'AE', dial: '+971', label: 'UAE (+971)' },
  { code: 'JP', dial: '+81', label: 'Japan (+81)' },
];

export interface PhoneValidationResult {
  isValid: boolean;
  e164: string;
  countryCode: string | null;
  formatted: string;
  error?: string;
}

/**
 * Normalizes a phone string into clean E.164 format.
 * Only prepends a country code when `defaultCountryCode` is explicitly provided
 * (or the number already starts with `+` / `00`).
 */
export function normalizeToE164(raw: string, defaultCountryCode = ''): string {
  if (!raw) return '';
  const trimmed = raw.trim();

  if (trimmed.startsWith('+')) {
    const digits = trimmed.slice(1).replace(/\D/g, '');
    return digits ? `+${digits}` : '';
  }

  if (trimmed.startsWith('00')) {
    const digits = trimmed.slice(2).replace(/\D/g, '');
    return digits ? `+${digits}` : '';
  }

  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';

  const prefix = defaultCountryCode
    ? defaultCountryCode.startsWith('+')
      ? defaultCountryCode
      : `+${defaultCountryCode}`
    : '';

  if (prefix) {
    if (digits.length === 10) {
      return `${prefix}${digits}`;
    }
    if (digits.length === 11 && digits.startsWith('0')) {
      return `${prefix}${digits.slice(1)}`;
    }
    return `${prefix}${digits}`;
  }

  return `+${digits}`;
}

export const toE164 = normalizeToE164;
export const isValidE164 = (raw: string, defaultCountryCode = ''): boolean =>
  validatePhoneNumber(raw, defaultCountryCode).isValid;

/**
 * Validates whether a phone number strictly matches international E.164 format.
 */
export function validatePhoneNumber(raw: string, defaultCountryCode = ''): PhoneValidationResult {
  if (!raw || !raw.trim()) {
    return {
      isValid: false,
      e164: '',
      countryCode: null,
      formatted: '',
      error: 'Phone number is required.',
    };
  }

  const trimmed = raw.trim();
  if (!trimmed.startsWith('+') && !trimmed.startsWith('00') && !defaultCountryCode) {
    return {
      isValid: false,
      e164: '',
      countryCode: null,
      formatted: raw,
      error: 'Select a country code or include a leading + (e.g. +919876543210 or +14155552671).',
    };
  }

  const e164 = normalizeToE164(trimmed, defaultCountryCode);

  if (!E164_REGEX.test(e164)) {
    return {
      isValid: false,
      e164,
      countryCode: null,
      formatted: raw,
      error: 'Must be a valid international number in E.164 format (e.g. +919876543210 or +14155552671).',
    };
  }

  let countryCode: string | null = null;
  if (e164.startsWith('+91')) countryCode = 'IN (+91)';
  else if (e164.startsWith('+1')) countryCode = 'US/CA (+1)';
  else if (e164.startsWith('+44')) countryCode = 'UK (+44)';
  else if (e164.startsWith('+61')) countryCode = 'AU (+61)';
  else if (e164.startsWith('+971')) countryCode = 'AE (+971)';
  else if (e164.startsWith('+65')) countryCode = 'SG (+65)';
  else if (e164.startsWith('+49')) countryCode = 'DE (+49)';
  else if (e164.startsWith('+81')) countryCode = 'JP (+81)';
  else countryCode = `INTL (${e164.slice(0, 4)})`;

  return {
    isValid: true,
    e164,
    countryCode,
    formatted: formatForDisplay(e164),
  };
}

/**
 * Pretty-formats an E.164 phone number for readable UI display.
 */
export function formatForDisplay(e164: string): string {
  if (!e164) return '';
  if (e164.startsWith('+91') && e164.length === 13) {
    return `+91 ${e164.slice(3, 8)} ${e164.slice(8)}`;
  }
  if (e164.startsWith('+1') && e164.length === 12) {
    return `+1 (${e164.slice(2, 5)}) ${e164.slice(5, 8)}-${e164.slice(8)}`;
  }
  if (e164.startsWith('+44') && e164.length >= 12) {
    return `+44 ${e164.slice(3, 7)} ${e164.slice(7)}`;
  }
  return e164;
}

/**
 * Privacy Shield: Masks phone numbers in logs and public UI views.
 */
export function maskPhoneNumber(phone?: string): string {
  if (!phone) return 'Confidential';
  const clean = normalizeToE164(phone);
  if (clean.length < 8) return '••••••••';

  const prefix = clean.slice(0, clean.startsWith('+91') ? 5 : 4);
  const suffix = clean.slice(-3);
  return `${prefix}••••${suffix}`;
}
