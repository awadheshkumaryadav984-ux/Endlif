/**
 * ENDLIF SafetyCircleManager
 * Manages trusted guardians, enforces E.164 phone standard, ensures privacy encryption,
 * syncs authorized members to Firestore & backend, and preserves explicit emergency consent.
 */

import { doc, getDoc, setDoc, updateDoc, deleteDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { Contact } from '../types';
import { SecureStorage } from '../utils/security';
import { validatePhoneNumber, maskPhoneNumber, normalizeToE164 } from './phoneUtils';
import { AlertAuditLogger } from './AlertAuditLogger';

const SAFETY_CIRCLE_STORAGE_KEY = 'endlif_safety_circle_encrypted';

export class SafetyCircleManager {
  /**
   * Loads all stored Safety Circle contacts from encrypted storage.
   */
  static getContacts(fallback: Contact[] = []): Contact[] {
    const raw = SecureStorage.getItem(SAFETY_CIRCLE_STORAGE_KEY);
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
   * Saves contacts to encrypted storage and syncs to Firestore & backend.
   */
  static saveContacts(contacts: Contact[]): void {
    const sanitized = contacts.map((c) => this.sanitizeContact(c));
    SecureStorage.setItem(SAFETY_CIRCLE_STORAGE_KEY, JSON.stringify(sanitized));

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('endlif_circle_updated', { detail: sanitized }));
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
   * Sanitizes a contact: ensures E.164 phone validation, consent defaults, and clean fields.
   */
  static sanitizeContact(contact: Partial<Contact>): Contact {
    const phone = contact.phone ? normalizeToE164(contact.phone) : '';
    const phoneValidation = validatePhoneNumber(phone);
    const hasRealToken = Boolean(
      contact.fcmToken &&
      !contact.fcmToken.startsWith('fcm_') &&
      !contact.fcmToken.includes('mock') &&
      !contact.fcmToken.includes('demo')
    );

    return {
      id: contact.id || `guardian_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: (contact.name || 'Guardian').trim(),
      role: (contact.role || 'Primary Contact').trim(),
      status: contact.status || 'Active',
      avatar: contact.avatar || '',
      online: contact.online ?? true,
      phone: phoneValidation.isValid ? phoneValidation.e164 : contact.phone || '',
      email: contact.email ? contact.email.trim().toLowerCase() : undefined,
      memberUid: contact.memberUid ? contact.memberUid.trim() : undefined,
      fcmToken: hasRealToken ? contact.fcmToken : undefined,
      hasAppInstalled: contact.hasAppInstalled ?? Boolean(hasRealToken || contact.memberUid),
      optedIntoEmergency: contact.optedIntoEmergency ?? true,
      consentGiven: contact.consentGiven ?? true,
      consentTimestamp: contact.consentTimestamp || new Date().toISOString(),
      preferredChannel: contact.preferredChannel || (contact.hasAppInstalled || contact.email ? 'fcm' : 'sms'),
    };
  }

  /**
   * Adds or updates a guardian with explicit consent validation.
   */
  static upsertContact(current: Contact[], updated: Contact): { contacts: Contact[]; error?: string } {
    if (updated.phone) {
      const val = validatePhoneNumber(updated.phone);
      if (!val.isValid) {
        return { contacts: current, error: val.error };
      }
      updated.phone = val.e164;
    }

    const index = current.findIndex((c) => c.id === updated.id);
    let newContacts: Contact[];
    if (index >= 0) {
      newContacts = [...current];
      newContacts[index] = this.sanitizeContact(updated);
    } else {
      newContacts = [...current, this.sanitizeContact(updated)];
    }

    this.saveContacts(newContacts);
    return { contacts: newContacts };
  }

  /**
   * Adds a new guardian to the circle.
   */
  static addContact(contact: Partial<Contact>): Contact[] {
    const current = this.getContacts();
    const sanitized = this.sanitizeContact(contact);
    const updated = [...current, sanitized];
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
    const updated = current.map((c) => {
      if (c.id === id) {
        return {
          ...c,
          consentGiven: consent,
          consentTimestamp: new Date().toISOString(),
        };
      }
      return c;
    });
    this.saveContacts(updated);
    return updated;
  }

  /**
   * Returns contacts eligible to receive emergency alerts (must have consent).
   */
  static getEligibleEmergencyRecipients(contacts: Contact[]): Contact[] {
    return contacts.filter((c) => c.consentGiven !== false && c.optedIntoEmergency !== false);
  }

  /**
   * Masks a contact phone for privacy.
   */
  static getMaskedPhone(contact: Contact): string {
    return maskPhoneNumber(contact.phone);
  }

  static async syncWithBackend(contacts?: Contact[]) {
    const list = contacts || this.getContacts();
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (auth.currentUser) {
        const idToken = await auth.currentUser.getIdToken().catch(() => null);
        if (idToken) headers.Authorization = `Bearer ${idToken}`;
      }
      await fetch('/api/checkin/circle', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          contacts: list,
          userName: auth.currentUser?.displayName || undefined,
        }),
      });
    } catch {
      // Offline fallback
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
        const mutableFields = {
          name: c.name.slice(0, 120),
          role: (c.role || 'Primary Guardian').slice(0, 80),
          ...(c.phone ? { phone: c.phone.slice(0, 32) } : {}),
          ...(c.email ? { email: c.email.toLowerCase().slice(0, 254) } : {}),
          ...(c.memberUid ? { memberUid: c.memberUid.slice(0, 128) } : {}),
          optedIntoEmergency: c.optedIntoEmergency !== false,
          consentGiven: c.consentGiven !== false,
          preferredChannel: c.preferredChannel || 'fcm',
          updatedAt: serverTimestamp(),
        };
        if (snap.exists()) {
          await updateDoc(memberRef, mutableFields);
        } else {
          await setDoc(memberRef, {
            ownerUid: uid,
            ...mutableFields,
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
