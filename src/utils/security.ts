const OBFUSCATION_PREFIX = "__OBF_XOR_V1__:";
const LEGACY_ENC_PREFIX = "__ENC_AES256__:";
const OBFUSCATION_SALT = "endlif_local_obfuscation_v3_2026";

// Lightweight reversible local obfuscation (NOT cryptographic AES-256 encryption).
// Protects against casual inspection only; true at-rest protection requires OS/device lock
// or Web Crypto AES-GCM with a user-supplied passphrase.
export function encryptPayload(text: string): string {
  if (!text) return "";
  let result = "";
  for (let i = 0; i < text.length; i++) {
    const charCode = text.charCodeAt(i) ^ OBFUSCATION_SALT.charCodeAt(i % OBFUSCATION_SALT.length);
    result += String.fromCharCode(charCode);
  }
  const bytes = new TextEncoder().encode(result);
  let binary = "";
  bytes.forEach((b) => { binary += String.fromCharCode(b); });
  return OBFUSCATION_PREFIX + btoa(binary);
}

// Decodes obfuscated string (supports legacy __ENC_AES256__: prefix for backward compatibility)
export function decryptPayload(cipher: string): string {
  if (!cipher) return "";
  const prefix = cipher.startsWith(OBFUSCATION_PREFIX)
    ? OBFUSCATION_PREFIX
    : cipher.startsWith(LEGACY_ENC_PREFIX)
      ? LEGACY_ENC_PREFIX
      : null;

  if (!prefix) {
    return cipher; // Plain text
  }

  try {
    const rawBase64 = cipher.substring(prefix.length);
    const binary = atob(rawBase64);
    let decoded = "";
    if (prefix === OBFUSCATION_PREFIX) {
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      decoded = new TextDecoder().decode(bytes);
    } else {
      try {
        decoded = decodeURIComponent(escape(binary));
      } catch {
        decoded = binary;
      }
    }

    let result = "";
    for (let i = 0; i < decoded.length; i++) {
      const charCode = decoded.charCodeAt(i) ^ OBFUSCATION_SALT.charCodeAt(i % OBFUSCATION_SALT.length);
      result += String.fromCharCode(charCode);
    }

    // Legacy payloads encoded with a previous salt decode to garbage control bytes; discard cleanly.
    if (/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFD]/.test(result)) {
      return "";
    }

    return result;
  } catch (err) {
    console.error("Local storage decoding error:", err);
    return "";
  }
}

function isObfuscatedValue(raw: string): boolean {
  return raw.startsWith(OBFUSCATION_PREFIX) || raw.startsWith(LEGACY_ENC_PREFIX);
}

// Wrapper around localStorage with optional local obfuscation
export const SecureStorage = {
  isCryptoShieldActive(): boolean {
    return localStorage.getItem('endlif_crypto_shield_active') === 'true';
  },

  getItem(key: string): string | null {
    const rawValue = localStorage.getItem(key);
    if (!rawValue) return null;

    if (isObfuscatedValue(rawValue)) {
      const decoded = decryptPayload(rawValue);
      if (!decoded) {
        // Auto-clear unreadable legacy/corrupted entry so it does not trigger repeated parse errors
        localStorage.removeItem(key);
        return null;
      }
      return decoded;
    }
    return rawValue;
  },

  setItem(key: string, value: string): void {
    if (this.isCryptoShieldActive() && key !== 'endlif_crypto_shield_active') {
      localStorage.setItem(key, encryptPayload(value));
    } else {
      localStorage.setItem(key, value);
    }
  },

  removeItem(key: string): void {
    localStorage.removeItem(key);
  },

  clearSensitiveSessionData(): void {
    const sensitiveKeys = [
      'endlif_active_sos_incident',
      'endlif_current_emergency_alert',
      'endlif_last_known_location_snapshot',
      'endlif_notification_history',
      'endlif_alert_audit_trail',
    ];
    sensitiveKeys.forEach((k) => localStorage.removeItem(k));
  }
};

// Migrate all endlif localStorage keys between obfuscated and plain text
export function migrateLocalStorageKeys(obfuscate: boolean) {
  const targetKeys = [
    'endlif_user_profile',
    'endlif_user_avatar',
    'endlif_emergency_services',
    'endlif_selected_preset',
    'endlif_last_safe_confirm_date',
    'endlif_last_safe_confirm_timestamp',
    'endlif_checkin_threshold',
    'endlif_contacts',
    'endlif_active_sos_incident',
    'endlif_current_emergency_alert',
    'endlif_safety_circle_encrypted',
    'endlif_notification_history',
    'endlif_last_known_location_snapshot',
    'endlif_alert_audit_trail',
  ];

  targetKeys.forEach((key) => {
    const rawVal = localStorage.getItem(key);
    if (!rawVal) return;

    const alreadyObfuscated = isObfuscatedValue(rawVal);

    if (obfuscate && !alreadyObfuscated) {
      localStorage.setItem(key, encryptPayload(rawVal));
    } else if (!obfuscate && alreadyObfuscated) {
      localStorage.setItem(key, decryptPayload(rawVal));
    }
  });

  localStorage.setItem('endlif_crypto_shield_active', obfuscate ? 'true' : 'false');
  window.dispatchEvent(new Event('endlif_profile_updated'));
}

export interface SecurityAuditResult {
  title: string;
  category: 'Encryption' | 'Anti-Tampering' | 'Device Sandbox' | 'Intruder Guard';
  status: 'passed' | 'warning' | 'critical';
  details: string;
  remedy?: string;
}

export interface IntruderLog {
  id: string;
  timestamp: string;
  attemptDetails?: string;
  pinEntered?: string;
  coords: { lat: number; lng: number } | null;
  snapshotUrl?: string;
}

// Accurate client-side browser security & readiness checks (no fabricated TLS/SQLite claims)
export function performSandboxAudit(): SecurityAuditResult[] {
  const results: SecurityAuditResult[] = [];

  // Check 1: Local storage obfuscation setting
  const shieldEnabled = SecureStorage.isCryptoShieldActive();
  results.push({
    title: "Local Storage Obfuscation",
    category: "Encryption",
    status: shieldEnabled ? "passed" : "warning",
    details: shieldEnabled
      ? "Local browser records are obfuscated with reversible XOR + Base64 encoding. Note: this deters casual viewing only — keep your device locked with a PIN or biometrics for strong protection."
      : "Local safety profile and contacts are stored as readable JSON in browser localStorage.",
    remedy: shieldEnabled ? undefined : "Enable Storage Obfuscation in Security Controls and keep a device screen lock active."
  });

  // Check 2: Secure Transport (HTTPS)
  const isHttps = window.location.protocol === 'https:';
  const isLocalhost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
  results.push({
    title: "HTTPS Transport Security",
    category: "Device Sandbox",
    status: isHttps ? "passed" : isLocalhost ? "warning" : "critical",
    details: isHttps
      ? "Page loaded over HTTPS. Browser enforces transport encryption for API and Firebase traffic."
      : isLocalhost
        ? "Running on local development HTTP (acceptable locally, must use HTTPS in production)."
        : "Page loaded over insecure HTTP. Credentials and GPS coordinates could be intercepted.",
    remedy: isHttps ? undefined : "Access Endlif strictly over HTTPS."
  });

  // Check 3: Network & Service Worker Readiness
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
  const swSupported = typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
  results.push({
    title: "Network & Push Readiness",
    category: "Intruder Guard",
    status: isOnline && swSupported ? "passed" : "warning",
    details: !isOnline
      ? "Device appears offline. Cloud alerts cannot be sent — rely on direct cellular phone calls or SMS."
      : swSupported
        ? "Online with Service Worker support available for background safety notifications."
        : "Online, but this browser does not support Service Workers for background push alerts.",
    remedy: !isOnline ? "Reconnect to mobile data or Wi-Fi, or use direct emergency dialing." : undefined
  });

  // Check 4: Framing / Clickjacking Posture (top-level is safer)
  const isTopLevel = window.self === window.top;
  results.push({
    title: "Top-Level Window Context",
    category: "Anti-Tampering",
    status: isTopLevel ? "passed" : "warning",
    details: isTopLevel
      ? "Running as a top-level window (not embedded inside an external iframe)."
      : "App is running embedded inside an iframe, which can restrict permissions or create clickjacking risk.",
    remedy: isTopLevel ? undefined : "Open Endlif directly in its own browser tab or installed window."
  });

  return results;
}

export const SIMULATED_INTRUDER_AVATARS: string[] = [];
