/**
 * ENDLIF AlertAuditLogger
 * Local client event logging for safety actions, check-in transitions, and delivery attempts.
 * Authoritative audit logs are generated server-side only.
 */

import { AuditLogEntry } from '../types';
import { SecureStorage } from '../utils/security';

const AUDIT_STORAGE_KEY = 'endlif_alert_audit_trail';
const MAX_LOCAL_LOGS = 100;

class AlertAuditLoggerClass {
  private logs: AuditLogEntry[] = [];

  constructor() {
    this.loadLogs();
  }

  private loadLogs() {
    const raw = SecureStorage.getItem(AUDIT_STORAGE_KEY);
    if (raw) {
      try {
        this.logs = JSON.parse(raw);
      } catch {
        this.logs = [];
      }
    }
  }

  private persistLogs() {
    try {
      if (this.logs.length > MAX_LOCAL_LOGS) {
        this.logs = this.logs.slice(0, MAX_LOCAL_LOGS);
      }
      SecureStorage.setItem(AUDIT_STORAGE_KEY, JSON.stringify(this.logs));
    } catch (e) {
      console.error('[AlertAuditLogger] Failed to persist logs:', e);
    }
  }

  /**
   * Records a local client event for UI display.
   */
  log(entry: Omit<AuditLogEntry, 'id' | 'timestamp'>): AuditLogEntry {
    const newEntry: AuditLogEntry = {
      id: `audit_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      ...entry
    };

    this.logs.unshift(newEntry);
    this.persistLogs();

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('endlif_audit_updated', { detail: newEntry }));
    }

    return newEntry;
  }

  getLogs(filter?: { isSimulation?: boolean; eventType?: AuditLogEntry['eventType'] }): AuditLogEntry[] {
    if (!filter) return [...this.logs];
    return this.logs.filter(l => {
      if (filter.isSimulation !== undefined && l.isSimulation !== filter.isSimulation) return false;
      if (filter.eventType && l.eventType !== filter.eventType) return false;
      return true;
    });
  }

  clearLogs() {
    this.logs = [];
    SecureStorage.removeItem(AUDIT_STORAGE_KEY);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('endlif_audit_updated'));
    }
  }
}

export const AlertAuditLogger = new AlertAuditLoggerClass();
