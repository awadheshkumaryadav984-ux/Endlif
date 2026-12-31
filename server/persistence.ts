/**
 * ENDLIF Backend Persistence Layer (Cloud Run / Firestore Admin)
 * Persists server-authoritative device tokens, check-in monitors, and SOS incidents
 * to the named Firestore database so restarts and Cloud Run scale-to-zero do not lose safety state.
 * Gracefully falls back to in-memory operation when Admin credentials are unavailable locally.
 */

import { App as AdminApp } from "firebase-admin/app";
import { getFirestore as getAdminFirestore, Firestore } from "firebase-admin/firestore";

export interface PersistenceStatus {
  mode: "firestore" | "memory_fallback";
  databaseId: string;
  hydrated: boolean;
  lastError?: string;
}

const COLLECTIONS = {
  TOKENS: "serverTokens",
  CHECKINS: "serverCheckIns",
  SOS_INCIDENTS: "serverSosIncidents",
} as const;

export function createPersistenceStore(params: {
  getApp: () => AdminApp | null;
  hasWriteCredentials: () => boolean;
  databaseId?: string;
}) {
  const databaseId = params.databaseId || "(default)";
  let cachedDb: Firestore | null = null;
  let disabledByCredentialError = false;
  let hydrated = false;
  let lastError: string | undefined;

  function markError(err: any): void {
    const msg = err?.message || String(err);
    lastError = msg;
    if (msg.includes("Could not load the default credentials") || msg.includes("NO_ADC_FOUND")) {
      disabledByCredentialError = true;
    }
  }

  function getDb(): Firestore | null {
    if (disabledByCredentialError || !params.hasWriteCredentials()) return null;
    if (cachedDb) return cachedDb;
    const app = params.getApp();
    if (!app) return null;
    try {
      cachedDb = params.databaseId ? getAdminFirestore(app, params.databaseId) : getAdminFirestore(app);
      return cachedDb;
    } catch (err: any) {
      markError(err);
      return null;
    }
  }

  function getStatus(): PersistenceStatus {
    const db = getDb();
    return {
      mode: db ? "firestore" : "memory_fallback",
      databaseId,
      hydrated,
      ...(lastError ? { lastError } : {}),
    };
  }

  async function saveTokens(uid: string, entries: any[]): Promise<void> {
    const db = getDb();
    if (!db || !uid) return;
    try {
      if (entries.length === 0) {
        await db.collection(COLLECTIONS.TOKENS).doc(uid).delete();
      } else {
        await db.collection(COLLECTIONS.TOKENS).doc(uid).set({
          uid,
          entries,
          updatedAt: new Date().toISOString(),
        });
      }
      lastError = undefined;
    } catch (err: any) {
      markError(err);
      console.warn("[Persistence] Failed to save device tokens:", lastError);
    }
  }

  async function saveCheckInMonitor(uid: string, monitor: any): Promise<void> {
    const db = getDb();
    if (!db || !uid) return;
    try {
      await db.collection(COLLECTIONS.CHECKINS).doc(uid).set({
        ...monitor,
        updatedAt: new Date().toISOString(),
      });
      lastError = undefined;
    } catch (err: any) {
      markError(err);
      console.warn("[Persistence] Failed to save check-in monitor:", lastError);
    }
  }

  async function saveSosIncident(incidentId: string, incident: any): Promise<void> {
    const db = getDb();
    if (!db || !incidentId) return;
    try {
      await db.collection(COLLECTIONS.SOS_INCIDENTS).doc(incidentId).set({
        ...incident,
        updatedAt: new Date().toISOString(),
      });
      lastError = undefined;
    } catch (err: any) {
      markError(err);
      console.warn("[Persistence] Failed to save SOS incident:", lastError);
    }
  }

  async function hydrateAll(targets: {
    userDeviceTokens: Map<string, any[]>;
    emailToUidIndex: Map<string, string>;
    checkInMonitors: Map<string, any>;
    sosIncidents: Map<string, any>;
    userActiveSos: Map<string, string>;
  }): Promise<void> {
    const db = getDb();
    if (!db) {
      hydrated = false;
      return;
    }

    try {
      const [tokensSnap, checkInsSnap, sosSnap] = await Promise.all([
        db.collection(COLLECTIONS.TOKENS).get(),
        db.collection(COLLECTIONS.CHECKINS).get(),
        db.collection(COLLECTIONS.SOS_INCIDENTS).where("status", "==", "active").get(),
      ]);

      tokensSnap.forEach((doc) => {
        const data = doc.data();
        if (Array.isArray(data.entries)) {
          targets.userDeviceTokens.set(doc.id, data.entries);
          for (const entry of data.entries) {
            if (typeof entry?.email === "string" && entry.email.includes("@")) {
              targets.emailToUidIndex.set(entry.email.toLowerCase(), doc.id);
            }
          }
        }
      });

      checkInsSnap.forEach((doc) => {
        const data = doc.data();
        if (data?.userId && data?.lastCheckInTimestamp) {
          targets.checkInMonitors.set(doc.id, data);
          if (typeof data.userEmail === "string" && data.userEmail.includes("@")) {
            targets.emailToUidIndex.set(data.userEmail.toLowerCase(), doc.id);
          }
        }
      });

      sosSnap.forEach((doc) => {
        const data = doc.data();
        if (data?.id && data?.userId) {
          targets.sosIncidents.set(doc.id, data);
          if (data.status === "active") {
            targets.userActiveSos.set(data.userId, doc.id);
          }
        }
      });

      hydrated = true;
      lastError = undefined;
      console.log(
        `[Persistence] Hydrated from Firestore (${databaseId}): ${tokensSnap.size} token docs, ${checkInsSnap.size} check-in monitors, ${sosSnap.size} active SOS.`
      );
    } catch (err: any) {
      hydrated = false;
      lastError = err?.message || String(err);
      console.warn("[Persistence] Hydration skipped/failed (continuing with in-memory state):", lastError);
    }
  }

  async function deleteUserData(uid: string): Promise<void> {
    const db = getDb();
    if (!db || !uid) return;
    try {
      await Promise.allSettled([
        db.collection(COLLECTIONS.TOKENS).doc(uid).delete(),
        db.collection(COLLECTIONS.CHECKINS).doc(uid).delete(),
      ]);
      lastError = undefined;
    } catch (err: any) {
      markError(err);
      console.warn("[Persistence] Failed to delete user data:", lastError);
    }
  }

  return {
    getStatus,
    saveTokens,
    saveCheckInMonitor,
    saveSosIncident,
    deleteUserData,
    hydrateAll,
  };
}
