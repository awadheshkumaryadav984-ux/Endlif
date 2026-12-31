/**
 * ENDLIF NotificationHistoryService
 * Manages categorized notification history (Emergency SOS alerts, Safety check-in reminders,
 * Missed check-in alerts, and General notifications) with Firestore sync + local cache.
 */

import {
  collection,
  doc,
  getDoc,
  query,
  orderBy,
  limit,
  onSnapshot,
  setDoc,
  updateDoc,
  writeBatch,
  serverTimestamp,
} from 'firebase/firestore';
import { db, auth, handleFirestoreError, OperationType } from '../firebase';
import { EndlifNotificationItem, NotificationCategory } from '../types';
import { SecureStorage } from '../utils/security';

const LOCAL_NOTIF_KEY = 'endlif_notification_history';
const MAX_LOCAL_NOTIFS = 100;

function getScopedNotifKey(): string {
  const uid = auth.currentUser?.uid;
  return uid ? `${LOCAL_NOTIF_KEY}_${uid}` : LOCAL_NOTIF_KEY;
}

export const NOTIFICATION_CATEGORY_LABELS: Record<NotificationCategory, string> = {
  emergency_sos: 'Emergency SOS Alerts',
  checkin_reminder: 'Safety Check-in Reminders',
  missed_checkin: 'Missed Check-in Alerts',
  general: 'General Notifications',
};

class NotificationHistoryServiceClass {
  private loadLocal(): EndlifNotificationItem[] {
    try {
      const raw = SecureStorage.getItem(getScopedNotifKey());
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private saveLocal(items: EndlifNotificationItem[]) {
    try {
      SecureStorage.setItem(getScopedNotifKey(), JSON.stringify(items.slice(0, MAX_LOCAL_NOTIFS)));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('endlif_notifications_updated', { detail: items }));
      }
    } catch {
      // Ignore storage quota issues
    }
  }

  getLocalNotifications(): EndlifNotificationItem[] {
    return this.loadLocal();
  }

  getUnreadCount(items?: EndlifNotificationItem[]): number {
    const list = items || this.loadLocal();
    return list.filter((n) => !n.read).length;
  }

  async addNotification(input: {
    id?: string;
    category: NotificationCategory;
    title: string;
    message: string;
    actionScreen?: EndlifNotificationItem['actionScreen'];
    incidentId?: string;
    senderName?: string;
    mapsUrl?: string;
    isTest?: boolean;
    read?: boolean;
  }): Promise<EndlifNotificationItem> {
    const uid = auth.currentUser?.uid || 'unauthenticated';
    const notifId = input.id || `notif_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const nowIso = new Date().toISOString();

    const item: EndlifNotificationItem = {
      id: notifId,
      userId: uid,
      category: input.category,
      title: input.title.slice(0, 200),
      message: input.message.slice(0, 2000),
      createdAt: nowIso,
      read: Boolean(input.read),
      actionScreen: input.actionScreen,
      incidentId: input.incidentId,
      senderName: input.senderName,
      mapsUrl: input.mapsUrl,
      isTest: Boolean(input.isTest),
    };

    const current = this.loadLocal().filter((n) => n.id !== notifId);
    this.saveLocal([item, ...current]);

    if (auth.currentUser?.uid && auth.currentUser.emailVerified) {
      const path = `users/${auth.currentUser.uid}/notifications/${notifId}`;
      try {
        const notifRef = doc(db, 'users', auth.currentUser.uid, 'notifications', notifId);
        const snap = await getDoc(notifRef);
        if (!snap.exists()) {
          await setDoc(notifRef, {
            ownerUid: auth.currentUser.uid,
            category: item.category,
            title: item.title,
            message: item.message,
            read: item.read,
            ...(item.actionScreen ? { actionScreen: item.actionScreen } : {}),
            ...(item.incidentId ? { incidentId: item.incidentId } : {}),
            ...(item.senderName ? { senderName: item.senderName.slice(0, 120) } : {}),
            ...(item.mapsUrl ? { mapsUrl: item.mapsUrl.slice(0, 500) } : {}),
            isTest: Boolean(item.isTest),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.WRITE, path);
        } catch {
          // Keep local record if offline/rules issue logged
        }
      }
    }

    return item;
  }

  async markAsRead(notificationId: string): Promise<void> {
    const current = this.loadLocal();
    const updated = current.map((n) => (n.id === notificationId ? { ...n, read: true } : n));
    this.saveLocal(updated);

    if (auth.currentUser?.uid && auth.currentUser.emailVerified) {
      const path = `users/${auth.currentUser.uid}/notifications/${notificationId}`;
      try {
        await updateDoc(doc(db, 'users', auth.currentUser.uid, 'notifications', notificationId), {
          read: true,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.UPDATE, path);
        } catch {
          // Logged
        }
      }
    }
  }

  async markAllAsRead(): Promise<void> {
    const current = this.loadLocal();
    const unreadIds = current.filter((n) => !n.read).map((n) => n.id);
    const updated = current.map((n) => ({ ...n, read: true }));
    this.saveLocal(updated);

    if (auth.currentUser?.uid && auth.currentUser.emailVerified && unreadIds.length > 0) {
      const path = `users/${auth.currentUser.uid}/notifications`;
      try {
        const batch = writeBatch(db);
        unreadIds.slice(0, 50).forEach((id) => {
          batch.update(doc(db, 'users', auth.currentUser!.uid, 'notifications', id), {
            read: true,
            updatedAt: serverTimestamp(),
          });
        });
        await batch.commit();
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.UPDATE, path);
        } catch {
          // Logged
        }
      }
    }
  }

  subscribeToUserNotifications(
    uid: string,
    onUpdate: (items: EndlifNotificationItem[]) => void
  ): () => void {
    const path = `users/${uid}/notifications`;
    const q = query(
      collection(db, 'users', uid, 'notifications'),
      orderBy('createdAt', 'desc'),
      limit(50)
    );

    return onSnapshot(
      q,
      (snapshot) => {
        const firestoreItems: EndlifNotificationItem[] = snapshot.docs.map((d) => {
          const data = d.data();
          const createdTs = data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : new Date().toISOString();
          return {
            id: d.id,
            userId: uid,
            category: data.category || 'general',
            title: data.title || 'ENDLIF Notification',
            message: data.message || '',
            createdAt: createdTs,
            read: Boolean(data.read),
            actionScreen: data.actionScreen,
            incidentId: data.incidentId,
            senderName: data.senderName,
            mapsUrl: data.mapsUrl,
            isTest: Boolean(data.isTest),
          };
        });
        this.saveLocal(firestoreItems);
        onUpdate(firestoreItems);
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, path);
        } catch {
          // Logged
        }
      }
    );
  }
}

export const NotificationHistoryService = new NotificationHistoryServiceClass();
