import { apiUrl } from '../utils/api';
/**
 * ENDLIF FCMService
 * Primary Notification Channel: Firebase Cloud Messaging (FCM HTTP v1 via Backend)
 * Sends high-priority push notifications to registered ENDLIF client devices.
 */

import { Contact, AlertDeliveryStatus } from '../types';
import { auth } from '../firebase';
import { AlertAuditLogger } from './AlertAuditLogger';
import { maskPhoneNumber } from './phoneUtils';

export interface FCMPayload {
  title: string;
  body: string;
  data: {
    alertId: string;
    userName: string;
    thresholdDays: string;
    missedDays: string;
    lastCheckIn: string;
    location: string;
    type: 'EMERGENCY_SAFETY_ALERT';
    actionUrl: string;
    category?: string;
  };
}

export interface FCMDispatchResult {
  contactId: string;
  status: AlertDeliveryStatus;
  detail: string;
  fcmMessageId?: string;
  isSimulation: boolean;
}

async function buildAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (auth.currentUser) {
    try {
      const idToken = await auth.currentUser.getIdToken();
      if (idToken) headers.Authorization = `Bearer ${idToken}`;
    } catch {
      // Proceed unauthenticated; server will return clear 401 message
    }
  }
  return headers;
}

export class FCMService {
  /**
   * Dispatches high-priority FCM notification to an opted-in contact via authenticated backend.
   */
  static async sendEmergencyAlert(
    contact: Contact,
    payload: FCMPayload,
    isSimulation = false
  ): Promise<FCMDispatchResult> {
    const maskedPhone = maskPhoneNumber(contact.phone);

    const hasRealToken = Boolean(
      contact.fcmToken &&
      !contact.fcmToken.startsWith('fcm_') &&
      !contact.fcmToken.includes('mock') &&
      !contact.fcmToken.includes('demo')
    );

    if (!hasRealToken && !contact.email && !contact.memberUid) {
      return {
        contactId: contact.id,
        status: 'User Not Reachable',
        detail: 'Recipient has no linked account email or registered FCM device token.',
        isSimulation: false,
      };
    }

    if (contact.optedIntoEmergency === false) {
      return {
        contactId: contact.id,
        status: 'User Not Reachable',
        detail: 'Recipient has disabled emergency push notifications in their preferences.',
        isSimulation: false,
      };
    }

    if (!auth.currentUser) {
      return {
        contactId: contact.id,
        status: 'Delivery Failed',
        detail: 'Sign in with Google to authorize backend FCM HTTP v1 dispatch.',
        isSimulation: false,
      };
    }

    try {
      const headers = await buildAuthHeaders();
      const response = await fetch(apiUrl('/api/notifications/fcm'), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          contactId: contact.id,
          token: hasRealToken ? contact.fcmToken : undefined,
          contactEmail: contact.email,
          memberUid: contact.memberUid,
          payload: {
            ...payload,
            data: {
              ...payload.data,
              category: payload.data?.category || 'missed_checkin',
            },
          },
          isSimulation,
        }),
      });

      const resData = await response.json();

      if (response.status === 401) {
        return {
          contactId: contact.id,
          status: 'Delivery Failed',
          detail: resData.error || 'Authentication required to send FCM notifications.',
          isSimulation: false,
        };
      }

      if (resData.success && resData.status === 'FCM Delivered') {
        AlertAuditLogger.log({
          eventType: 'FCM_DELIVERED',
          severity: 'critical',
          actor: 'FCMService',
          channel: 'fcm',
          recipientMasked: `${contact.name} (${maskedPhone})`,
          status: 'Delivered',
          detail: resData.detail || `FCM message ${resData.messageId || 'ack'} acknowledged by FCM HTTP v1.`,
          isSimulation: Boolean(resData.isSimulation),
        });

        return {
          contactId: contact.id,
          status: 'FCM Delivered',
          detail: resData.detail || `FCM push delivered to device (Message ID: ${resData.messageId || 'OK'})`,
          fcmMessageId: resData.messageId,
          isSimulation: Boolean(resData.isSimulation),
        };
      }

      if (resData.success && resData.status === 'FCM Sent') {
        AlertAuditLogger.log({
          eventType: 'FCM_DISPATCH_ATTEMPT',
          severity: 'warning',
          actor: 'FCMService',
          channel: 'fcm',
          recipientMasked: `${contact.name} (${maskedPhone})`,
          status: 'Sent (Pending Delivery)',
          detail: 'Queued to Firebase Cloud Messaging server.',
          isSimulation: Boolean(resData.isSimulation),
        });

        return {
          contactId: contact.id,
          status: 'FCM Sent',
          detail: 'Queued at FCM gateway; awaiting device receipt acknowledgement.',
          fcmMessageId: resData.messageId,
          isSimulation: Boolean(resData.isSimulation),
        };
      }

      return {
        contactId: contact.id,
        status: resData.status === 'User Not Reachable' ? 'User Not Reachable' : 'Delivery Failed',
        detail: resData.message || 'FCM HTTP v1 delivery failed or recipient not registered.',
        isSimulation: false,
      };
    } catch (err: any) {
      console.error('[FCMService] Dispatch failed:', err);
      return {
        contactId: contact.id,
        status: 'Delivery Failed',
        detail: `Network/Server error: ${err.message || 'connection failed'}`,
        isSimulation: false,
      };
    }
  }

  /**
   * Convenience method to dispatch a notification payload to a contact or token.
   */
  static async sendNotification(options: {
    token?: string;
    contactEmail?: string;
    memberUid?: string;
    title: string;
    body: string;
    data?: Record<string, any>;
    isSimulation?: boolean;
  }): Promise<{ success: boolean; isSimulation: boolean; detail?: string; error?: string }> {
    if (!auth.currentUser) {
      return {
        success: false,
        isSimulation: false,
        error: 'Please sign in first (Quick Start, Email, or Google) to send Safety Alerts.',
      };
    }

    try {
      const headers = await buildAuthHeaders();
      const response = await fetch(apiUrl('/api/notifications/fcm'), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          token: options.token,
          contactEmail: options.contactEmail,
          memberUid: options.memberUid,
          payload: {
            title: options.title,
            body: options.body,
            data: options.data || {},
          },
          isSimulation: options.isSimulation ?? false,
        }),
      });
      const resData = await response.json();
      return {
        success: Boolean(resData.success),
        isSimulation: Boolean(resData.isSimulation),
        detail: resData.detail,
        error: resData.error || resData.message,
      };
    } catch (err: any) {
      return {
        success: false,
        isSimulation: false,
        error: err.message || 'FCM connection failed',
      };
    }
  }
}
