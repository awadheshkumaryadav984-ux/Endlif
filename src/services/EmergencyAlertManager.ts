import { apiUrl } from '../utils/api';
/**
 * ENDLIF EmergencyAlertManager
 * Creates, evaluates, dispatches, and tracks Emergency Safety Alerts.
 * Syncs multi-channel outcomes with the backend scheduled evaluation daemon
 * and records missed check-in alerts in NotificationHistoryService.
 */

import { auth } from '../firebase';
import { EmergencySafetyAlert, RecipientDeliveryRecord, Contact } from '../types';
import { DailyCheckInManager } from './DailyCheckInManager';
import { SafetyCircleManager } from './SafetyCircleManager';
import { LocationService } from './LocationService';
import { NotificationManager } from './NotificationManager';
import { AlertAuditLogger } from './AlertAuditLogger';
import { NotificationHistoryService } from './NotificationHistoryService';
import { SecureStorage } from '../utils/security';

const ACTIVE_ALERT_KEY = 'endlif_current_emergency_alert';

function getScopedAlertKey(): string {
  const uid = auth.currentUser?.uid;
  return uid ? `${ACTIVE_ALERT_KEY}_${uid}` : ACTIVE_ALERT_KEY;
}

class EmergencyAlertManagerClass {
  private currentAlert: EmergencySafetyAlert | null = null;
  private isBroadcasting = false;

  constructor() {
    this.loadActiveAlert();
  }

  private loadActiveAlert() {
    const raw = SecureStorage.getItem(getScopedAlertKey());
    if (raw) {
      try {
        this.currentAlert = JSON.parse(raw);
      } catch {
        this.currentAlert = null;
      }
    } else {
      this.currentAlert = null;
    }
  }

  private persistActiveAlert() {
    const key = getScopedAlertKey();
    if (this.currentAlert) {
      SecureStorage.setItem(key, JSON.stringify(this.currentAlert));
    } else {
      SecureStorage.removeItem(key);
    }
  }

  getCurrentAlert(): EmergencySafetyAlert | null {
    return this.currentAlert;
  }

  isDispatching(): boolean {
    return this.isBroadcasting;
  }

  /**
   * Evaluates check-in state and dispatches Emergency Safety Alert if threshold is exceeded.
   */
  async evaluateAndTriggerAlert(options?: {
    forceRebroadcast?: boolean;
    customContacts?: Contact[];
    profileName?: string;
  }): Promise<{ alert: EmergencySafetyAlert | null; triggered: boolean }> {
    const checkInState = DailyCheckInManager.getState();

    // If threshold not exceeded, resolve any active alert
    if (!checkInState.isThresholdExceeded) {
      if (this.currentAlert && this.currentAlert.status === 'active') {
        this.resolveAlert();
      }
      return { alert: null, triggered: false };
    }

    // Prevent duplicate broadcasts unless explicitly requested
    if (this.isBroadcasting) {
      return { alert: this.currentAlert, triggered: false };
    }

    if (this.currentAlert && this.currentAlert.status === 'active' && !options?.forceRebroadcast) {
      return { alert: this.currentAlert, triggered: false };
    }

    this.isBroadcasting = true;

    try {
      const contacts = options?.customContacts || SafetyCircleManager.getContacts();
      const eligibleGuardians = SafetyCircleManager.getEligibleEmergencyRecipients(contacts);
      const userName = options?.profileName || auth.currentUser?.displayName || 'ENDLIF User';

      // 1. Resolve Location
      const locationSnapshot = await LocationService.updateCurrentLocation();
      const lastCheckInFormatted = new Date(checkInState.lastCheckInTimestamp).toLocaleString([], {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });

      // 2. Generate canonical alert message
      const { message, isLocationAvailable } = LocationService.generateSafetyAlertMessage({
        userName,
        thresholdDays: checkInState.thresholdDays,
        lastCheckInFormatted,
        locationSnapshot,
      });

      const alertId = `alert_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const alertCreationTime = new Date().toISOString();

      const initialRecipients: RecipientDeliveryRecord[] = eligibleGuardians.map((c) => {
        const hasRealApp = Boolean((c.fcmToken && !c.fcmToken.startsWith('fcm_')) || c.memberUid);
        return {
          contactId: c.id,
          contactName: c.name,
          contactPhone: c.phone,
          contactEmail: c.email,
          hasAppInstalled: hasRealApp,
          channel: hasRealApp ? 'fcm' : c.phone ? 'sms' : 'email',
          status: 'Alert Created',
          timestamp: alertCreationTime,
          detail: 'Emergency alert record created. Preparing automated dispatch queue.',
          isSimulation: checkInState.isSimulation,
        };
      });

      const newAlert: EmergencySafetyAlert = {
        id: alertId,
        userId: auth.currentUser?.uid || 'unauthenticated',
        userName,
        thresholdDays: checkInState.thresholdDays,
        missedDays: checkInState.missedDays,
        lastCheckInTimestamp: checkInState.lastCheckInTimestamp,
        alertCreationTime,
        location: LocationService.formatLocationText(locationSnapshot).text,
        isLocationAvailable,
        message,
        status: 'active',
        isSimulation: checkInState.isSimulation,
        recipients: initialRecipients,
      };

      this.currentAlert = newAlert;
      this.persistActiveAlert();
      this.notifyAlertUpdate();

      AlertAuditLogger.log({
        eventType: 'ALERT_CREATED',
        severity: 'critical',
        actor: 'EmergencyAlertManager',
        channel: 'system',
        status: checkInState.isSimulation ? 'DEVELOPMENT SIMULATION' : 'Alert Created',
        detail: `Missed Check-in Alert initialized for ${userName} (${checkInState.missedDays} days missed). Queueing ${eligibleGuardians.length} guardians.`,
        isSimulation: checkInState.isSimulation,
      });

      NotificationHistoryService.addNotification({
        id: `notif_missed_${alertId}`,
        category: 'missed_checkin',
        title: `Missed Check-in Escalation (${checkInState.missedDays}d)`,
        message: `No safety check-in for ${checkInState.missedDays} days (threshold: ${checkInState.thresholdDays}d). Notifying ${eligibleGuardians.length} consenting Circle member(s).`,
        actionScreen: 'home',
        senderName: userName,
        isTest: checkInState.isSimulation,
      }).catch(() => {});

      // 3. Dispatch across Primary (FCM) and Fallbacks (SMS/Email)
      const updatedRecipients: RecipientDeliveryRecord[] = [];

      for (const guardian of eligibleGuardians) {
        const deliveryOutcome = await NotificationManager.dispatchToRecipient({
          contact: guardian,
          alertId,
          userName,
          thresholdDays: checkInState.thresholdDays,
          missedDays: checkInState.missedDays,
          lastCheckInFormatted,
          locationText: newAlert.location,
          messageText: message,
          isSimulation: checkInState.isSimulation,
        });
        updatedRecipients.push(deliveryOutcome);
      }

      newAlert.recipients = updatedRecipients;
      this.currentAlert = newAlert;
      this.persistActiveAlert();
      this.notifyAlertUpdate();

      await this.syncAlertWithBackend(newAlert);

      return { alert: newAlert, triggered: true };
    } finally {
      this.isBroadcasting = false;
      this.notifyAlertUpdate();
    }
  }

  /**
   * Resets active alert locally AND notifies the backend so server-side escalation clears.
   */
  resolveAlert() {
    if (this.currentAlert) {
      const resolvedId = this.currentAlert.id;
      this.currentAlert.status = 'resolved';
      this.persistActiveAlert();
      this.notifyAlertUpdate();

      this.syncAlertWithBackend({
        ...this.currentAlert,
        id: resolvedId,
        status: 'resolved',
      }).catch(() => {});
    }
  }

  private notifyAlertUpdate() {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('endlif_alert_updated', { detail: this.currentAlert }));
    }
  }

  private async syncAlertWithBackend(alert: EmergencySafetyAlert) {
    if (!auth.currentUser?.uid) return;
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const idToken = await auth.currentUser.getIdToken().catch(() => null);
      if (idToken) headers.Authorization = `Bearer ${idToken}`;
      await fetch(apiUrl('/api/alerts/sync'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ alertId: alert.id, status: alert.status }),
      });
    } catch {
      // Offline tolerance
    }
  }
}

export const EmergencyAlertManager = new EmergencyAlertManagerClass();
