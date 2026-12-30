/**
 * ENDLIF DailyCheckInManager
 * Manages daily safety verification timestamps, warning thresholds (2, 3, 7 days),
 * safe development simulation mode, Firestore sync, and backend daemon state sync.
 */

import { doc, getDoc, setDoc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { SecureStorage } from '../utils/security';
import { AlertAuditLogger } from './AlertAuditLogger';
import { NotificationHistoryService } from './NotificationHistoryService';

export type CheckInThreshold = 2 | 3 | 7;

export interface CheckInState {
  lastCheckInTimestamp: string;
  thresholdDays: CheckInThreshold;
  isSafeConfirmedToday: boolean;
  missedDays: number;
  isThresholdExceeded: boolean;
  isSimulation: boolean;
  simulatedMissedDays?: number;
  lastSyncTimestamp: string;
}

const STORAGE_KEYS = {
  LAST_TIMESTAMP: 'endlif_last_safe_confirm_timestamp',
  LAST_DATE_STR: 'endlif_last_safe_confirm_date',
  THRESHOLD: 'endlif_checkin_threshold',
  SIMULATION_ACTIVE: 'endlif_simulation_mode_active',
  SIMULATION_DAYS: 'endlif_simulation_days_missed',
  LAST_REMINDER_DATE: 'endlif_last_checkin_reminder_date',
};

class DailyCheckInManagerClass {
  private thresholdDays: CheckInThreshold = 2;
  private lastCheckInTimestamp: string;
  private isSimulationActive = false;
  private simulatedDaysMissed = 0;

  constructor() {
    this.lastCheckInTimestamp = this.loadInitialTimestamp();
    this.thresholdDays = this.loadInitialThreshold();
    this.loadSimulationState();
  }

  private loadInitialTimestamp(): string {
    let ts = SecureStorage.getItem(STORAGE_KEYS.LAST_TIMESTAMP);
    if (!ts) {
      ts = new Date().toISOString();
      SecureStorage.setItem(STORAGE_KEYS.LAST_TIMESTAMP, ts);
      localStorage.setItem(STORAGE_KEYS.LAST_DATE_STR, new Date().toDateString());
    }
    return ts;
  }

  private loadInitialThreshold(): CheckInThreshold {
    const saved = SecureStorage.getItem(STORAGE_KEYS.THRESHOLD);
    if (saved === '3') return 3;
    if (saved === '7') return 7;
    return 2;
  }

  private loadSimulationState() {
    this.isSimulationActive = localStorage.getItem(STORAGE_KEYS.SIMULATION_ACTIVE) === 'true';
    const days = parseInt(localStorage.getItem(STORAGE_KEYS.SIMULATION_DAYS) || '0', 10);
    this.simulatedDaysMissed = isNaN(days) ? 0 : days;
  }

  /**
   * Calculates current state, accounting for development simulation if active.
   */
  getState(): CheckInState {
    const todayStr = new Date().toDateString();
    const savedDateStr = localStorage.getItem(STORAGE_KEYS.LAST_DATE_STR);
    const isSafeToday = savedDateStr === todayStr && !this.isSimulationActive;

    let missedDays = 0;
    if (this.isSimulationActive) {
      missedDays = this.simulatedDaysMissed;
    } else {
      const last = new Date(this.lastCheckInTimestamp).getTime();
      const now = Date.now();
      const diffMs = now - last;
      missedDays = diffMs > 0 ? Math.floor(diffMs / (1000 * 60 * 60 * 24)) : 0;
    }

    const isThresholdExceeded = missedDays >= this.thresholdDays;

    return {
      lastCheckInTimestamp: this.lastCheckInTimestamp,
      thresholdDays: this.thresholdDays,
      isSafeConfirmedToday: isSafeToday,
      missedDays,
      isThresholdExceeded,
      isSimulation: this.isSimulationActive,
      simulatedMissedDays: this.isSimulationActive ? this.simulatedDaysMissed : undefined,
      lastSyncTimestamp: new Date().toISOString(),
    };
  }

  /**
   * Checks current threshold status and records daily check-in reminder if unconfirmed.
   */
  checkThreshold(): CheckInState {
    const state = this.getState();
    const todayStr = new Date().toDateString();
    const lastReminderDate = localStorage.getItem(STORAGE_KEYS.LAST_REMINDER_DATE);

    if (!state.isSafeConfirmedToday && !state.isThresholdExceeded && lastReminderDate !== todayStr) {
      localStorage.setItem(STORAGE_KEYS.LAST_REMINDER_DATE, todayStr);
      NotificationHistoryService.addNotification({
        id: `reminder_${new Date().toISOString().slice(0, 10)}`,
        category: 'checkin_reminder',
        title: '⏰ Daily Safety Check-in Reminder',
        message: `Verify your daily ENDLIF safety check-in. Escalation threshold is set to ${state.thresholdDays} days.`,
        actionScreen: 'home',
      }).catch(() => {});
    }

    return state;
  }

  /**
   * Records a user's successful daily safety check-in.
   */
  recordCheckIn(): CheckInState {
    const now = new Date();
    this.lastCheckInTimestamp = now.toISOString();
    this.isSimulationActive = false;
    this.simulatedDaysMissed = 0;

    SecureStorage.setItem(STORAGE_KEYS.LAST_TIMESTAMP, this.lastCheckInTimestamp);
    localStorage.setItem(STORAGE_KEYS.LAST_DATE_STR, now.toDateString());
    localStorage.removeItem(STORAGE_KEYS.SIMULATION_ACTIVE);
    localStorage.removeItem(STORAGE_KEYS.SIMULATION_DAYS);

    AlertAuditLogger.log({
      eventType: 'CHECK_IN_RECORDED',
      severity: 'info',
      actor: 'User',
      channel: 'system',
      status: 'Verified',
      detail: `Daily safety check-in verified at ${now.toLocaleTimeString()}. Warning threshold reset.`,
      isSimulation: false,
    });

    NotificationHistoryService.addNotification({
      category: 'checkin_reminder',
      title: '✅ Safety Check-in Confirmed',
      message: `Daily safety status verified at ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. Your ${this.thresholdDays}-day timer has been reset.`,
      actionScreen: 'home',
      read: true,
    }).catch(() => {});

    this.notifyStateChange();
    this.syncWithBackend();

    return this.getState();
  }

  /**
   * Updates warning threshold (2, 3, or 7 days).
   */
  setThreshold(days: CheckInThreshold): CheckInState {
    this.thresholdDays = days;
    SecureStorage.setItem(STORAGE_KEYS.THRESHOLD, days.toString());

    AlertAuditLogger.log({
      eventType: 'THRESHOLD_CHANGED',
      severity: 'info',
      actor: 'User',
      channel: 'system',
      status: 'Updated',
      detail: `Safety alert threshold configured to ${days} days.`,
      isSimulation: false,
    });

    this.notifyStateChange();
    this.syncWithBackend();

    return this.getState();
  }

  /**
   * Safe Development Simulation: Simulates 2, 3, or 7 days missed.
   * Explicitly labeled as DEVELOPMENT SIMULATION in UI and audit logs.
   */
  simulateMissedDays(days: 2 | 3 | 7): CheckInState {
    this.isSimulationActive = true;
    this.simulatedDaysMissed = days;

    const simulatedDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000 - 60 * 60 * 1000);
    this.lastCheckInTimestamp = simulatedDate.toISOString();

    localStorage.setItem(STORAGE_KEYS.SIMULATION_ACTIVE, 'true');
    localStorage.setItem(STORAGE_KEYS.SIMULATION_DAYS, days.toString());
    localStorage.setItem(STORAGE_KEYS.LAST_DATE_STR, simulatedDate.toDateString());
    SecureStorage.setItem(STORAGE_KEYS.LAST_TIMESTAMP, this.lastCheckInTimestamp);

    AlertAuditLogger.log({
      eventType: 'SIMULATION_EXECUTED',
      severity: 'warning',
      actor: 'DevSimulator',
      channel: 'system',
      status: 'DEVELOPMENT SIMULATION',
      detail: `Simulated ${days} days missed. Threshold: ${this.thresholdDays} days.`,
      isSimulation: true,
    });

    this.notifyStateChange();
    // Never sync simulated missed days into the live backend escalation daemon
    return this.getState();
  }

  /**
   * Clears development simulation and resets to actual status.
   */
  resetSimulation(): CheckInState {
    this.isSimulationActive = false;
    this.simulatedDaysMissed = 0;
    localStorage.removeItem(STORAGE_KEYS.SIMULATION_ACTIVE);
    localStorage.removeItem(STORAGE_KEYS.SIMULATION_DAYS);

    const now = new Date();
    this.lastCheckInTimestamp = now.toISOString();
    SecureStorage.setItem(STORAGE_KEYS.LAST_TIMESTAMP, this.lastCheckInTimestamp);
    localStorage.setItem(STORAGE_KEYS.LAST_DATE_STR, now.toDateString());

    this.notifyStateChange();
    this.syncWithBackend();
    return this.getState();
  }

  private notifyStateChange() {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('endlif_checkin_updated', { detail: this.getState() }));
      window.dispatchEvent(new Event('endlif_profile_updated'));
    }
  }

  async syncWithBackend() {
    let profileName = auth.currentUser?.displayName || '';
    if (!profileName) {
      try {
        const parsed = JSON.parse(SecureStorage.getItem('endlif_user_profile') || '{}');
        if (parsed?.name) profileName = parsed.name;
      } catch {
        // Ignore
      }
    }

    if (!this.isSimulationActive && auth.currentUser?.uid && auth.currentUser.emailVerified) {
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        const idToken = await auth.currentUser.getIdToken().catch(() => null);
        if (idToken) headers.Authorization = `Bearer ${idToken}`;
        await fetch('/api/checkin/record', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            lastCheckInTimestamp: this.lastCheckInTimestamp,
            thresholdDays: this.thresholdDays,
            isSimulation: false,
            userName: profileName || 'ENDLIF User',
          }),
        });
      } catch {
        // Background worker handles persistent fallback
      }
    }

    if (auth.currentUser?.uid && auth.currentUser.emailVerified) {
      const path = `users/${auth.currentUser.uid}/checkInStatus/current`;
      try {
        const statusRef = doc(db, 'users', auth.currentUser.uid, 'checkInStatus', 'current');
        const snap = await getDoc(statusRef);
        if (snap.exists()) {
          await updateDoc(statusRef, {
            thresholdDays: this.thresholdDays,
            lastCheckInTimestamp: this.lastCheckInTimestamp.slice(0, 64),
            isSimulation: this.isSimulationActive,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(statusRef, {
            ownerUid: auth.currentUser.uid,
            thresholdDays: this.thresholdDays,
            lastCheckInTimestamp: this.lastCheckInTimestamp.slice(0, 64),
            isSimulation: this.isSimulationActive,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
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

export const DailyCheckInManager = new DailyCheckInManagerClass();
