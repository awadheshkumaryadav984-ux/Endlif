import { apiUrl } from '../utils/api';
/**
 * ENDLIF SosService
 * Manages the client-side lifecycle of an Emergency SOS session:
 * - Activates SOS on backend with GPS coordinates and Safety Circle contacts
 * - Syncs SOS incidents to Firestore (strictly scoped to owner & authorized Circle members)
 * - Streams continuous live GPS updates during active emergency
 * - Communicates with server for real FCM HTTP v1 delivery statuses & SMS fallback
 * - Provides retry capabilities and safe resolution cancellation
 */

import { doc, getDoc, setDoc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { Contact, SosIncident, SosContactNotification } from '../types';
import { SecureStorage } from '../utils/security';
import { NotificationHistoryService } from './NotificationHistoryService';

const ACTIVE_SOS_INCIDENT_KEY = 'endlif_active_sos_incident';

export interface ActivateSosParams {
  userId?: string;
  userName: string;
  latitude: number;
  longitude: number;
  accuracy?: number;
  contacts: Contact[];
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (auth.currentUser) {
    try {
      const idToken = await auth.currentUser.getIdToken();
      if (idToken) headers.Authorization = `Bearer ${idToken}`;
    } catch {
      // Fall back cleanly
    }
  }
  return headers;
}

export class SosService {
  /**
   * Activates Emergency SOS on backend and persists authorized incident in Firestore.
   */
  static async activateSos(params: ActivateSosParams): Promise<SosIncident> {
    const payload = {
      userId: auth.currentUser?.uid || params.userId || 'local_anonymous',
      userName: params.userName || auth.currentUser?.displayName || 'ENDLIF User',
      latitude: params.latitude,
      longitude: params.longitude,
      accuracy: params.accuracy || 10,
      timestamp: new Date().toISOString(),
      contacts: params.contacts,
    };

    const headers = await getAuthHeaders();
    const response = await fetch(apiUrl('/api/sos/activate'), {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      throw new Error(errData.error || `Server returned error status ${response.status}`);
    }

    const data = await response.json();
    const incident: SosIncident = data.incident;

    // Cache active incident locally for recovery if browser reloads
    SecureStorage.setItem(ACTIVE_SOS_INCIDENT_KEY, JSON.stringify(incident));

    // Persist authorized incident record to Firestore if signed in with verified email
    if (auth.currentUser?.uid && auth.currentUser.emailVerified && !data.isDuplicateReused) {
      const eligibleContacts = params.contacts.filter(
        (c) => c.consentGiven === true && c.optedIntoEmergency === true
      );

      const authorizedUids = Array.from(
        new Set(
          eligibleContacts
            .map((c) => c.memberUid)
            .filter((v): v is string => typeof v === 'string' && v.length > 0)
        )
      ).slice(0, 20);

      const authorizedEmails = Array.from(
        new Set(
          eligibleContacts
            .map((c) => c.email?.trim().toLowerCase())
            .filter((v): v is string => typeof v === 'string' && v.length > 0)
        )
      ).slice(0, 20);

      const path = `sosIncidents/${incident.id}`;
      try {
        await setDoc(doc(db, 'sosIncidents', incident.id), {
          ownerUid: auth.currentUser.uid,
          userName: incident.userName.slice(0, 120),
          status: incident.status,
          latitude: incident.initialLocation.latitude,
          longitude: incident.initialLocation.longitude,
          accuracy: incident.initialLocation.accuracy ?? 0,
          mapsUrl: incident.initialLocation.mapsUrl.slice(0, 500),
          alertMessage: incident.alertMessage.slice(0, 2000),
          authorizedUids,
          authorizedEmails,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.CREATE, path);
        } catch {
          // Non-fatal to primary SOS flow; structured error logged
        }
      }
    }

    // Record local SOS activation event in Notification History
    NotificationHistoryService.addNotification({
      id: `notif_sos_${incident.id}`,
      category: 'emergency_sos',
      title: `🚨 Emergency SOS Active (${incident.id})`,
      message: `Live GPS shared (${incident.initialLocation.mapsUrl}). Dispatched alerts to ${incident.notifications.length} consenting Safety Circle member(s).`,
      actionScreen: 'sos',
      incidentId: incident.id,
      senderName: incident.userName,
      mapsUrl: incident.initialLocation.mapsUrl,
      read: true,
    }).catch(() => {});

    return incident;
  }

  /**
   * Streams continuous location updates to backend incident & Firestore.
   */
  static async updateLocation(params: {
    incidentId: string;
    latitude: number;
    longitude: number;
    accuracy?: number;
  }): Promise<{ mapsUrl: string; updatedAt: string }> {
    const headers = await getAuthHeaders();
    const response = await fetch(apiUrl('/api/sos/location'), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        incidentId: params.incidentId,
        latitude: params.latitude,
        longitude: params.longitude,
        accuracy: params.accuracy,
        timestamp: new Date().toISOString(),
      }),
    });

    if (!response.ok) {
      throw new Error(`Failed to update emergency location: ${response.status}`);
    }

    const data = await response.json();

    if (auth.currentUser?.uid && auth.currentUser.emailVerified && data.location?.mapsUrl) {
      const path = `sosIncidents/${params.incidentId}`;
      try {
        await updateDoc(doc(db, 'sosIncidents', params.incidentId), {
          latitude: params.latitude,
          longitude: params.longitude,
          accuracy: Math.round(params.accuracy ?? 0),
          mapsUrl: String(data.location.mapsUrl).slice(0, 500),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.UPDATE, path);
        } catch {
          // Tolerate transient Firestore failures during continuous location stream
        }
      }
    }

    return data.location;
  }

  /**
   * Retries notification for a specific contact on the backend.
   */
  static async retryNotification(params: {
    incidentId: string;
    contactId: string;
    channel?: 'sms' | 'fcm' | 'all';
  }): Promise<SosContactNotification> {
    const headers = await getAuthHeaders();
    const response = await fetch(apiUrl('/api/sos/retry-notification'), {
      method: 'POST',
      headers,
      body: JSON.stringify(params),
    });

    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(err.error || `Retry failed with status ${response.status}`);
    }

    const data = await response.json();
    return data.notification;
  }

  /**
   * Cancels the active Emergency SOS incident and notifies Safety Circle that user is safe.
   */
  static async cancelSos(params: {
    incidentId: string;
    reason?: string;
  }): Promise<SosIncident> {
    const headers = await getAuthHeaders();
    const response = await fetch(apiUrl('/api/sos/cancel'), {
      method: 'POST',
      headers,
      body: JSON.stringify(params),
    });

    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(err.error || `Failed to cancel SOS: ${response.status}`);
    }

    const data = await response.json();

    // Clear local active incident cache only after backend confirmed cancellation
    SecureStorage.removeItem(ACTIVE_SOS_INCIDENT_KEY);

    if (auth.currentUser?.uid && auth.currentUser.emailVerified) {
      const path = `sosIncidents/${params.incidentId}`;
      try {
        await updateDoc(doc(db, 'sosIncidents', params.incidentId), {
          status: 'cancelled',
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.UPDATE, path);
        } catch {
          // Non-fatal
        }
      }
    }

    return data.incident;
  }

  /**
   * Checks if an active incident is stored locally.
   */
  static getCachedIncident(): SosIncident | null {
    const raw = SecureStorage.getItem(ACTIVE_SOS_INCIDENT_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  /**
   * Retrieves live status of an incident (strictly authorized for Owner & Circle members).
   */
  static async fetchIncident(incidentId: string): Promise<{ incident: SosIncident | null; error?: string }> {
    try {
      const headers = await getAuthHeaders();
      const response = await fetch(apiUrl(`/api/sos/incident/${encodeURIComponent(incidentId)}`), {
        headers,
      });

      if (response.status === 403 || response.status === 401) {
        const errData = await response.json().catch(() => ({}));
        return { incident: null, error: errData.error || 'Access denied for this emergency incident.' };
      }

      if (response.ok) {
        const data = await response.json();
        if (data.incident) return { incident: data.incident };
      }
    } catch {
      // Fallback to Firestore if backend memory restarted
    }

    if (auth.currentUser?.uid && auth.currentUser.emailVerified) {
      const path = `sosIncidents/${incidentId}`;
      try {
        const snap = await getDoc(doc(db, 'sosIncidents', incidentId));
        if (snap.exists()) {
          const d = snap.data();
          const createdAt = d.createdAt?.toDate ? d.createdAt.toDate().toISOString() : new Date().toISOString();
          const updatedAt = d.updatedAt?.toDate ? d.updatedAt.toDate().toISOString() : createdAt;
          return {
            incident: {
              id: snap.id,
              userId: d.ownerUid,
              userName: d.userName,
              status: d.status,
              activatedAt: createdAt,
              initialLocation: {
                latitude: d.latitude,
                longitude: d.longitude,
                accuracy: d.accuracy,
                mapsUrl: d.mapsUrl,
                timestamp: createdAt,
              },
              currentLocation: {
                latitude: d.latitude,
                longitude: d.longitude,
                accuracy: d.accuracy,
                mapsUrl: d.mapsUrl,
                timestamp: updatedAt,
              },
              locationHistory: [
                {
                  latitude: d.latitude,
                  longitude: d.longitude,
                  accuracy: d.accuracy,
                  timestamp: updatedAt,
                },
              ],
              notifications: [],
              alertMessage: d.alertMessage,
            },
          };
        }
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.GET, path);
        } catch {
          return { incident: null, error: 'You do not have permission to view this emergency incident.' };
        }
      }
    }

    return { incident: null, error: 'Incident not found or access denied.' };
  }
}
