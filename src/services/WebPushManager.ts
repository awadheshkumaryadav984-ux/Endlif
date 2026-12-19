/**
 * ENDLIF WebPushManager
 * Handles Firebase Cloud Messaging (FCM) Web Push lifecycle:
 * - Browser support detection & clear error messaging
 * - Permission request with user-friendly explanation
 * - Service Worker registration (/firebase-messaging-sw.js)
 * - FCM device token generation & refresh handling
 * - Persistence in Firestore (users/{uid}/deviceTokens/{tokenId}) + backend registration
 * - Foreground onMessage listener & Notification click navigation
 */

import { getToken, onMessage, deleteToken, Unsubscribe } from 'firebase/messaging';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  deleteDoc,
  setDoc,
  updateDoc,
  serverTimestamp,
  query,
  limit,
} from 'firebase/firestore';
import {
  auth,
  db,
  getFirebaseMessagingInstance,
  isFirebaseMessagingSupported,
  handleFirestoreError,
  OperationType,
} from '../firebase';
import { NotificationCategory, RegisteredDeviceToken } from '../types';
import { NotificationHistoryService } from './NotificationHistoryService';

const DEVICE_TOKEN_LOCAL_KEY = 'endlif_current_fcm_token';
const DEVICE_TOKEN_ID_KEY = 'endlif_current_fcm_token_id';

export type PushPermissionStatus = 'default' | 'granted' | 'denied' | 'unsupported';

export interface WebPushSetupResult {
  success: boolean;
  token?: string;
  tokenId?: string;
  permission: PushPermissionStatus;
  error?: string;
}

function hashTokenId(token: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < token.length; i++) {
    const ch = token.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const combined = (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  return `tok_${combined}`;
}

export function maskFcmToken(token: string): string {
  if (!token || token.length < 16) return token || 'none';
  return `${token.slice(0, 8)}...${token.slice(-6)}`;
}

class WebPushManagerClass {
  private foregroundUnsubscribe: Unsubscribe | null = null;
  private swMessageListenerAttached = false;

  async getStatus(): Promise<{
    supported: boolean;
    permission: PushPermissionStatus;
    currentToken: string | null;
    vapidConfigured: boolean;
    unsupportedReason?: string;
  }> {
    if (typeof window === 'undefined') {
      return {
        supported: false,
        permission: 'unsupported',
        currentToken: null,
        vapidConfigured: false,
        unsupportedReason: 'Push notifications require a browser environment.',
      };
    }

    const hasNotificationApi = 'Notification' in window;
    const hasServiceWorker = 'serviceWorker' in navigator;
    const hasPushManager = 'PushManager' in window;
    const firebaseSupported = await isFirebaseMessagingSupported();

    const supported = hasNotificationApi && hasServiceWorker && hasPushManager && firebaseSupported;
    const vapidKey = await this.resolveVapidPublicKey();

    if (!supported) {
      return {
        supported: false,
        permission: 'unsupported',
        currentToken: localStorage.getItem(DEVICE_TOKEN_LOCAL_KEY),
        vapidConfigured: Boolean(vapidKey),
        unsupportedReason:
          'This browser or context does not support Web Push notifications (requires HTTPS or localhost, Service Workers, and Push API; iOS requires adding to Home Screen).',
      };
    }

    return {
      supported: true,
      permission: Notification.permission as PushPermissionStatus,
      currentToken: localStorage.getItem(DEVICE_TOKEN_LOCAL_KEY),
      vapidConfigured: Boolean(vapidKey),
    };
  }

  private sanitizeVapidPublicKey(raw: string): string {
    const cleaned = (raw || '').trim().replace(/^["']|["']$/g, '');
    if (
      !cleaned ||
      cleaned.startsWith('{') ||
      cleaned.includes('PRIVATE KEY') ||
      /\s/.test(cleaned) ||
      cleaned.length < 60
    ) {
      return '';
    }
    return /^[A-Za-z0-9_-]+$/.test(cleaned) ? cleaned : '';
  }

  async resolveVapidPublicKey(): Promise<string> {
    const viteKey = this.sanitizeVapidPublicKey(import.meta.env.VITE_FIREBASE_VAPID_KEY || '');
    if (viteKey) return viteKey;

    try {
      const resp = await fetch('/api/fcm/public-config');
      if (resp.ok) {
        const data = await resp.json();
        const serverPublicKey = this.sanitizeVapidPublicKey(String(data?.vapidPublicKey || ''));
        if (serverPublicKey) return serverPublicKey;
      }
    } catch {
      // Ignore network fallback failure
    }
    return '';
  }

  private getPlatformLabel(): string {
    const ua = navigator.userAgent || '';
    if (/Android/i.test(ua)) return 'Android Web';
    if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS Web';
    if (/Mac OS X/i.test(ua)) return 'macOS Browser';
    if (/Windows/i.test(ua)) return 'Windows Browser';
    if (/Linux/i.test(ua)) return 'Linux Browser';
    return 'Web Browser';
  }

  /**
   * Requests browser notification permission, registers Service Worker, obtains FCM token,
   * and syncs token to Firestore + backend.
   */
  async enableAndRegisterDevice(): Promise<WebPushSetupResult> {
    const status = await this.getStatus();
    if (!status.supported) {
      return {
        success: false,
        permission: 'unsupported',
        error: status.unsupportedReason || 'Web Push notifications are not supported in this browser.',
      };
    }

    if (!auth.currentUser) {
      return {
        success: false,
        permission: status.permission,
        error: 'Please sign in with Google first so this device token can be securely linked to your ENDLIF account.',
      };
    }

    const vapidKey = await this.resolveVapidPublicKey();
    if (!vapidKey) {
      return {
        success: false,
        permission: status.permission,
        error:
          'VAPID public key is not configured. Set VITE_FIREBASE_VAPID_KEY (or FIREBASE_VAPID_KEY) from Firebase Console > Project Settings > Cloud Messaging > Web Push certificates.',
      };
    }

    let permission: NotificationPermission = Notification.permission;
    if (permission === 'default') {
      permission = await Notification.requestPermission();
    }

    if (permission !== 'granted') {
      return {
        success: false,
        permission: permission as PushPermissionStatus,
        error:
          permission === 'denied'
            ? 'Notification permission was denied. Open your browser site settings (lock icon near the URL bar), allow Notifications for this site, and try again.'
            : 'Notification permission prompt was dismissed.',
      };
    }

    try {
      const registration = await navigator.serviceWorker.register('/firebase-messaging-sw.js', {
        scope: '/',
      });
      await navigator.serviceWorker.ready;

      const messaging = await getFirebaseMessagingInstance();
      if (!messaging) {
        return {
          success: false,
          permission: 'unsupported',
          error: 'Firebase Messaging could not initialize in this browser.',
        };
      }

      const previousToken = localStorage.getItem(DEVICE_TOKEN_LOCAL_KEY);
      const token = await getToken(messaging, {
        vapidKey,
        serviceWorkerRegistration: registration,
      });

      if (!token) {
        return {
          success: false,
          permission: 'granted',
          error: 'FCM did not return a registration token for this browser.',
        };
      }

      const tokenId = await this.persistToken(token, previousToken);
      this.attachForegroundListener();
      this.attachServiceWorkerClickListener();

      return {
        success: true,
        permission: 'granted',
        token,
        tokenId,
      };
    } catch (err: any) {
      return {
        success: false,
        permission: Notification.permission as PushPermissionStatus,
        error: err?.message || 'Failed to register device for FCM Web Push.',
      };
    }
  }

  /**
   * Forces token refresh: deletes old token from FCM & backend, obtains a new one,
   * and updates Firestore & backend.
   */
  async refreshDeviceToken(): Promise<WebPushSetupResult> {
    const messaging = await getFirebaseMessagingInstance();
    const oldToken = localStorage.getItem(DEVICE_TOKEN_LOCAL_KEY);
    if (messaging && oldToken) {
      try {
        await deleteToken(messaging);
      } catch {
        // Proceed with fresh getToken even if deleteToken failed
      }
    }
    if (oldToken) {
      await this.unregisterTokenFromBackend(oldToken);
      if (auth.currentUser?.uid) {
        const oldId = hashTokenId(oldToken);
        try {
          await deleteDoc(doc(db, 'users', auth.currentUser.uid, 'deviceTokens', oldId));
        } catch {
          // Ignore if already deleted
        }
      }
    }
    localStorage.removeItem(DEVICE_TOKEN_LOCAL_KEY);
    localStorage.removeItem(DEVICE_TOKEN_ID_KEY);
    return this.enableAndRegisterDevice();
  }

  /**
   * Silently syncs token on startup / visibility change when already granted and signed in.
   */
  async syncIfAlreadyGranted(): Promise<string | null> {
    if (typeof window === 'undefined') return null;
    if (!auth.currentUser) return null;
    if (!('Notification' in window) || Notification.permission !== 'granted') return null;

    const vapidKey = await this.resolveVapidPublicKey();
    if (!vapidKey) return null;

    try {
      const registration = await navigator.serviceWorker.register('/firebase-messaging-sw.js', {
        scope: '/',
      });
      const messaging = await getFirebaseMessagingInstance();
      if (!messaging) return null;

      const previousToken = localStorage.getItem(DEVICE_TOKEN_LOCAL_KEY);
      const token = await getToken(messaging, {
        vapidKey,
        serviceWorkerRegistration: registration,
      });

      if (token) {
        await this.persistToken(token, previousToken);
        this.attachForegroundListener();
        this.attachServiceWorkerClickListener();
        return token;
      }
    } catch {
      // Silent background sync tolerance
    }
    return null;
  }

  private async persistToken(token: string, previousToken: string | null): Promise<string> {
    const user = auth.currentUser;
    const tokenId = hashTokenId(token);
    localStorage.setItem(DEVICE_TOKEN_LOCAL_KEY, token);
    localStorage.setItem(DEVICE_TOKEN_ID_KEY, tokenId);

    if (user && user.emailVerified) {
      const path = `users/${user.uid}/deviceTokens/${tokenId}`;
      try {
        if (previousToken && previousToken !== token) {
          const oldId = hashTokenId(previousToken);
          await deleteDoc(doc(db, 'users', user.uid, 'deviceTokens', oldId)).catch(() => {});
        }
        const tokenRef = doc(db, 'users', user.uid, 'deviceTokens', tokenId);
        const existingSnap = await getDoc(tokenRef);
        if (existingSnap.exists()) {
          await updateDoc(tokenRef, {
            token,
            platform: this.getPlatformLabel(),
            userAgent: (navigator.userAgent || '').slice(0, 400),
            email: (user.email || '').toLowerCase().slice(0, 254),
            active: true,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(tokenRef, {
            ownerUid: user.uid,
            token,
            platform: this.getPlatformLabel(),
            userAgent: (navigator.userAgent || '').slice(0, 400),
            email: (user.email || '').toLowerCase().slice(0, 254),
            active: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.WRITE, path);
        } catch {
          // Logged cleanly
        }
      }

      // Sync to backend registry using verified Firebase ID token
      try {
        const idToken = await user.getIdToken();
        await fetch('/api/fcm/tokens/register', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            token,
            previousToken: previousToken && previousToken !== token ? previousToken : undefined,
            platform: this.getPlatformLabel(),
            userAgent: (navigator.userAgent || '').slice(0, 400),
          }),
        });
      } catch {
        // Network retry tolerated
      }
    }

    return tokenId;
  }

  private async unregisterTokenFromBackend(token: string) {
    if (!auth.currentUser) return;
    try {
      const idToken = await auth.currentUser.getIdToken();
      await fetch('/api/fcm/tokens/unregister', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ token }),
      });
    } catch {
      // Ignore
    }
  }

  async listRegisteredDevices(): Promise<RegisteredDeviceToken[]> {
    const user = auth.currentUser;
    if (!user) return [];
    const currentToken = localStorage.getItem(DEVICE_TOKEN_LOCAL_KEY);
    const path = `users/${user.uid}/deviceTokens`;

    try {
      const q = query(collection(db, 'users', user.uid, 'deviceTokens'), limit(20));
      const snap = await getDocs(q);
      return snap.docs.map((d) => {
        const data = d.data();
        const tok = String(data.token || '');
        return {
          id: d.id,
          token: tok,
          maskedToken: maskFcmToken(tok),
          userId: user.uid,
          userEmail: data.email,
          platform: data.platform || 'Web Browser',
          userAgent: data.userAgent || '',
          createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : new Date().toISOString(),
          updatedAt: data.updatedAt?.toDate ? data.updatedAt.toDate().toISOString() : new Date().toISOString(),
          isCurrentDevice: Boolean(currentToken && tok === currentToken),
        };
      });
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch {
        // Logged
      }
      return [];
    }
  }

  async attachForegroundListener(): Promise<void> {
    if (this.foregroundUnsubscribe) return;
    const messaging = await getFirebaseMessagingInstance();
    if (!messaging) return;

    this.foregroundUnsubscribe = onMessage(messaging, async (payload) => {
      const data = payload.data || {};
      const title = payload.notification?.title || data.title || 'ENDLIF Safety Notification';
      const body = payload.notification?.body || data.body || '';
      const category = (data.category as NotificationCategory) || 'general';

      const item = await NotificationHistoryService.addNotification({
        id: data.notificationId || undefined,
        category,
        title,
        message: body,
        actionScreen: (data.actionScreen as any) || (category === 'emergency_sos' ? 'sos' : 'home'),
        incidentId: data.incidentId || undefined,
        senderName: data.senderName || undefined,
        mapsUrl: data.mapsUrl || undefined,
        isTest: data.isTest === 'true',
      });

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('endlif_foreground_fcm', {
            detail: { item, payload },
          })
        );
      }
    });
  }

  attachServiceWorkerClickListener(): void {
    if (this.swMessageListenerAttached || typeof navigator === 'undefined' || !navigator.serviceWorker) {
      return;
    }
    this.swMessageListenerAttached = true;

    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type === 'ENDLIF_NOTIFICATION_CLICK') {
        const payload = event.data.payload || {};
        window.dispatchEvent(
          new CustomEvent('endlif_notification_navigate', {
            detail: payload,
          })
        );
      }
    });
  }

  getCurrentDeviceToken(): string | null {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(DEVICE_TOKEN_LOCAL_KEY);
  }
}

export const WebPushManager = new WebPushManagerClass();
