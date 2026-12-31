/**
 * ENDLIF SafetyCircleManager
 * Manages trusted guardians, enforces E.164 phone standard, ensures privacy storage,
 * syncs authorized members to Firestore & backend, and preserves explicit emergency consent.
 */

import { doc, getDoc, setDoc, updateDoc, deleteDoc, deleteField, serverTimestamp } from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { Contact } from '../types';
import { SecureStorage } from '../utils/security';
import { validatePhoneNumber, maskPhoneNumber, normalizeToE164 } from './phoneUtils';
import { AlertAuditLogger } from './AlertAuditLogger';

const SAFETY_CIRCLE_STORAGE_KEY = 'endlif_safety_circle_encrypted';

function getScopedCircleKey(): string {
  const uid = auth.currentUser?.uid;
  return uid ? `${SAFETY_CIRCLE_STORAGE_KEY}_${uid}` : SAFETY_CIRCLE_STORAGE_KEY;
}

export class SafetyCircleManager {
  /**
   * Loads all stored Safety Circle contacts from UID-scoped encrypted storage.
   */
  static getContacts(fallback: Contact[] = []): Contact[] {
    const raw =
      SecureStorage.getItem(getScopedCircleKey()) ||
      (!auth.currentUser?.uid ? SecureStorage.getItem(SAFETY_CIRCLE_STORAGE_KEY) : null);
    if (!raw) {
      return fallback.map((c) => this.sanitizeContact(c));
    }
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map((c) => this.sanitizeContact(c));
      }
      return fallback;
    } catch {
      return fallback;
    }
  }

  /**
   * Saves contacts to UID-scoped encrypted storage and syncs to Firestore & backend.
   */
  static saveContacts(contacts: Contact[]): void {
    const sanitized = contacts.map((c) => this.sanitizeContact(c));
    SecureStorage.setItem(getScopedCircleKey(), JSON.stringify(sanitized));

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('endlif_circle_updated', {
          detail: { contacts: sanitized, syncedAt: new Date().toISOString() },
        })
      );
    }

    AlertAuditLogger.log({
      eventType: 'SAFETY_CIRCLE_UPDATED',
      severity: 'info',
      actor: 'SafetyCircleManager',
      channel: 'system',
      status: 'Updated',
      detail: `Safety Circle synced with ${sanitized.length} guardians.`,
      isSimulation: false,
    });

    this.syncWithBackend(sanitized);
    this.syncWithFirestore(sanitized);
  }

  /**
   * Sanitizes a contact: ensures E.164 phone validation, strict consent defaults, and honest presence/app flags.
   */
  static sanitizeContact(contact: Partial<Contact>, defaultCountryCode = ''): Contact {
    const normalized = contact.phone ? normalizeToE164(contact.phone, defaultCountryCode) : '';
    const phoneValidation = validatePhoneNumber(normalized, defaultCountryCode);
    const hasRealToken = Boolean(
      contact.fcmToken &&
        !contact.fcmToken.startsWith('fcm_') &&
        !contact.fcmToken.includes('mock') &&
        !contact.fcmToken.includes('demo')
    );
    const hasAppInstalled = Boolean(hasRealToken || contact.memberUid);
    const validPhone = phoneValidation.isValid ? phoneValidation.e164 : '';
    const cleanEmail = contact.email ? contact.email.trim().toLowerCase() : undefined;

    return {
      id: contact.id || `guardian_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: (contact.name || 'Guardian').trim(),
      role: (contact.role || 'Primary Guardian').trim(),
      status: contact.status || 'Active',
      avatar: contact.avatar || '',
      // Never fabricate online presence — only true when explicitly backed by real presence state
      online: contact.online === true,
      phone: validPhone,
      email: cleanEmail,
      memberUid: contact.memberUid ? contact.memberUid.trim() : undefined,
      fcmToken: hasRealToken ? contact.fcmToken : undefined,
      hasAppInstalled,
      optedIntoEmergency: contact.optedIntoEmergency === true,
      consentGiven: contact.consentGiven === true,
      consentTimestamp: contact.consentTimestamp || '',
      preferredChannel:
        contact.preferredChannel ||
        (hasAppInstalled ? 'fcm' : validPhone ? 'sms' : cleanEmail ? 'email' : 'sms'),
    };
  }

  /**
   * Adds or updates a guardian with explicit E.164 validation.
   */
  static upsertContact(
    current: Contact[],
    updated: Contact,
    defaultCountryCode = ''
  ): { contacts: Contact[]; error?: string } {
    if (updated.phone) {
      const val = validatePhoneNumber(updated.phone, defaultCountryCode);
      if (!val.isValid) {
        return { contacts: current, error: val.error };
      }
      updated.phone = val.e164;
    }

    const index = current.findIndex((c) => c.id === updated.id);
    const sanitized = this.sanitizeContact(updated, defaultCountryCode);
    let newContacts: Contact[];
    if (index >= 0) {
      newContacts = [...current];
      newContacts[index] = sanitized;
    } else {
      newContacts = [...current, sanitized];
    }

    this.saveContacts(newContacts);
    return { contacts: newContacts };
  }

  /**
   * Adds a new guardian to the circle.
   */
  static addContact(contact: Partial<Contact>, defaultCountryCode = ''): Contact[] {
    const current = this.getContacts();
    const sanitized = this.sanitizeContact(contact, defaultCountryCode);
    const updated = [...current, sanitized];
    this.saveContacts(updated);
    return updated;
  }

  /**
   * Updates emergency permissions / preferred channel for a single guardian.
   */
  static updatePermissions(
    current: Contact[],
    id: string,
    patch: Partial<Pick<Contact, 'optedIntoEmergency' | 'consentGiven' | 'preferredChannel'>>
  ): Contact[] {
    const updated = current.map((c) => {
      if (c.id !== id) return c;
      const nextConsent = patch.consentGiven ?? c.consentGiven;
      return {
        ...c,
        ...patch,
        consentGiven: nextConsent === true,
        optedIntoEmergency: (patch.optedIntoEmergency ?? c.optedIntoEmergency) === true,
        consentTimestamp:
          patch.consentGiven !== undefined ? new Date().toISOString() : c.consentTimestamp,
      };
    });
    this.saveContacts(updated);
    return updated;
  }

  /**
   * Removes a contact by ID (or from a provided list).
   */
  static removeContact(idOrContacts: string | Contact[], maybeId?: string): Contact[] {
    let removedId = '';
    let filtered: Contact[];
    if (typeof idOrContacts === 'string') {
      removedId = idOrContacts;
      const current = this.getContacts();
      filtered = current.filter((c) => c.id !== idOrContacts);
    } else {
      removedId = maybeId || '';
      filtered = idOrContacts.filter((c) => c.id !== removedId);
    }

    this.saveContacts(filtered);

    if (removedId && auth.currentUser?.uid && auth.currentUser.emailVerified) {
      const safeId = removedId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
      const path = `users/${auth.currentUser.uid}/circleMembers/${safeId}`;
      deleteDoc(doc(db, 'users', auth.currentUser.uid, 'circleMembers', safeId)).catch((err) => {
        try {
          handleFirestoreError(err, OperationType.DELETE, path);
        } catch {
          // Logged
        }
      });
    }

    return filtered;
  }

  /**
   * Records explicit consent for a contact.
   */
  static recordConsent(current: Contact[], id: string, consent: boolean): Contact[] {
    return this.updatePermissions(current, id, {
      consentGiven: consent,
      optedIntoEmergency: consent,
    });
  }

  /**
   * Returns contacts eligible to receive emergency alerts (strict explicit consent + opt-in).
   */
  static getEligibleEmergencyRecipients(contacts: Contact[]): Contact[] {
    return contacts.filter((c) => c.consentGiven === true && c.optedIntoEmergency === true);
  }

  /**
   * Masks a contact phone for privacy.
   */
  static getMaskedPhone(contact: Contact): string {
    return maskPhoneNumber(contact.phone);
  }

  static async syncWithBackend(contacts?: Contact[]): Promise<{ success: boolean; syncedAt?: string }> {
    const list = contacts || this.getContacts();
    if (!auth.currentUser?.uid || !auth.currentUser.emailVerified) {
      return { success: false };
    }

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const idToken = await auth.currentUser.getIdToken().catch(() => null);
      if (idToken) headers.Authorization = `Bearer ${idToken}`;
      const res = await fetch('/api/checkin/circle', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          contacts: list,
          userName: auth.currentUser?.displayName || undefined,
        }),
      });
      if (!res.ok) return { success: false };
      const data = await res.json().catch(() => ({}));
      return { success: Boolean(data?.success), syncedAt: data?.syncedAt || new Date().toISOString() };
    } catch {
      return { success: false };
    }
  }

  private static async syncWithFirestore(contacts: Contact[]) {
    if (!auth.currentUser?.uid || !auth.currentUser.emailVerified) return;
    const uid = auth.currentUser.uid;
    for (const c of contacts.slice(0, 20)) {
      const safeId = c.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
      const path = `users/${uid}/circleMembers/${safeId}`;
      try {
        const memberRef = doc(db, 'users', uid, 'circleMembers', safeId);
        const snap = await getDoc(memberRef);
        const baseFields = {
          name: c.name.slice(0, 120),
          role: (c.role || 'Primary Guardian').slice(0, 80),
          optedIntoEmergency: c.optedIntoEmergency === true,
          consentGiven: c.consentGiven === true,
          preferredChannel: c.preferredChannel || 'sms',
          updatedAt: serverTimestamp(),
        };

        if (snap.exists()) {
          await updateDoc(memberRef, {
            ...baseFields,
            phone: c.phone ? c.phone.slice(0, 32) : deleteField(),
            email: c.email ? c.email.toLowerCase().slice(0, 254) : deleteField(),
            memberUid: c.memberUid ? c.memberUid.slice(0, 128) : deleteField(),
          });
        } else {
          await setDoc(memberRef, {
            ownerUid: uid,
            ...baseFields,
            ...(c.phone ? { phone: c.phone.slice(0, 32) } : {}),
            ...(c.email ? { email: c.email.toLowerCase().slice(0, 254) } : {}),
            ...(c.memberUid ? { memberUid: c.memberUid.slice(0, 128) } : {}),
            createdAt: serverTimestamp(),
          });
        }
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.WRITE, path);
        } catch {
          // Non-fatal
        }
      }
    }
  }
}
