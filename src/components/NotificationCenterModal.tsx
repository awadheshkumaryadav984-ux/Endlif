import { apiUrl } from '../utils/api';
import React, { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Bell,
  X,
  CheckCheck,
  ShieldAlert,
  Clock,
  AlertTriangle,
  Info,
  Smartphone,
  RefreshCw,
  Copy,
  Check,
  Send,
  LogIn,
  LogOut,
  FlaskConical,
  Trash2,
  ExternalLink,
  CheckCircle2,
  AlertCircle,
  MapPin,
} from 'lucide-react';
import {
  Contact,
  EndlifNotificationItem,
  NotificationCategory,
  RegisteredDeviceToken,
  Screen,
} from '../types';
import {
  NotificationHistoryService,
  NOTIFICATION_CATEGORY_LABELS,
} from '../services/NotificationHistoryService';
import {
  WebPushManager,
  PushPermissionStatus,
  maskFcmToken,
} from '../services/WebPushManager';
import { useFirebaseAuth } from '../contexts/FirebaseContext';
import { SafetyCircleManager } from '../services/SafetyCircleManager';

interface NotificationCenterModalProps {
  isOpen: boolean;
  onClose: () => void;
  notifications: EndlifNotificationItem[];
  onNavigate: (screen: Screen, incidentId?: string) => void;
  contacts?: Contact[];
}

function getSafeMapsUrl(raw?: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // Invalid URL
  }
  return null;
}

export default function NotificationCenterModal({
  isOpen,
  onClose,
  notifications,
  onNavigate,
  contacts = [],
}: NotificationCenterModalProps) {
  const { user, signInWithGoogle, signOutUser, getIdToken, isSigningIn, authError } = useFirebaseAuth();

  const [activeTab, setActiveTab] = useState<'history' | 'devices' | 'test'>('history');
  const [categoryFilter, setCategoryFilter] = useState<'all' | NotificationCategory>('all');

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const [pushStatus, setPushStatus] = useState<{
    supported: boolean;
    permission: PushPermissionStatus;
    currentToken: string | null;
    vapidConfigured: boolean;
    unsupportedReason?: string;
  }>({
    supported: true,
    permission: 'default',
    currentToken: null,
    vapidConfigured: false,
  });
  const [devices, setDevices] = useState<RegisteredDeviceToken[]>([]);
  const [isRegisteringPush, setIsRegisteringPush] = useState(false);
  const [pushActionMessage, setPushActionMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);

  const [testCategory, setTestCategory] = useState<NotificationCategory>('general');
  const [isRunningTest, setIsRunningTest] = useState(false);
  const [countdownSec, setCountdownSec] = useState(0);
  const [testResultLog, setTestResultLog] = useState<string | null>(null);

  const loadPushDiagnostics = useCallback(async () => {
    const status = await WebPushManager.getStatus();
    setPushStatus(status);

    if (user) {
      const firestoreDevices = await WebPushManager.listRegisteredDevices();
      if (firestoreDevices.length > 0) {
        setDevices(firestoreDevices);
      } else {
        try {
          const idToken = await getIdToken();
          if (idToken) {
            const resp = await fetch(apiUrl('/api/fcm/tokens/list'), {
              headers: { Authorization: `Bearer ${idToken}` },
            });
            const data = await resp.json();
            if (data.success && Array.isArray(data.devices)) {
              setDevices(
                data.devices.map((d: any, idx: number) => ({
                  id: `srv_${idx}`,
                  token: '',
                  maskedToken: d.maskedToken,
                  userId: user.uid,
                  platform: d.platform,
                  userAgent: '',
                  createdAt: d.updatedAt,
                  updatedAt: d.updatedAt,
                }))
              );
            }
          }
        } catch {
          // Ignore network fallback error
        }
      }
    } else {
      setDevices([]);
    }
  }, [user, getIdToken]);

  useEffect(() => {
    if (isOpen) {
      loadPushDiagnostics();
    }
  }, [isOpen, loadPushDiagnostics]);

  useEffect(() => {
    if (countdownSec <= 0) return;
    const timer = setTimeout(() => setCountdownSec((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdownSec]);

  const handleEnableWebPush = async () => {
    setIsRegisteringPush(true);
    setPushActionMessage(null);
    const res = await WebPushManager.enableAndRegisterDevice();
    setIsRegisteringPush(false);

    if (res.success && res.token) {
      setPushActionMessage({
        type: 'success',
        text: `Device registered for FCM Web Push (${maskFcmToken(res.token)}).`,
      });
      await NotificationHistoryService.addNotification({
        category: 'general',
        title: 'Web Push Notifications Enabled',
        message: `This device is now registered with Firebase Cloud Messaging (${maskFcmToken(res.token)}).`,
        actionScreen: 'home',
        read: true,
      });
    } else {
      setPushActionMessage({
        type: 'error',
        text: res.error || 'Could not enable Web Push notifications.',
      });
    }
    await loadPushDiagnostics();
  };

  const handleRefreshToken = async () => {
    setIsRegisteringPush(true);
    setPushActionMessage(null);
    const res = await WebPushManager.refreshDeviceToken();
    setIsRegisteringPush(false);

    if (res.success && res.token) {
      setPushActionMessage({
        type: 'success',
        text: `FCM token rotated and synced (${maskFcmToken(res.token)}).`,
      });
    } else {
      setPushActionMessage({
        type: 'error',
        text: res.error || 'Token refresh failed.',
      });
    }
    await loadPushDiagnostics();
  };

  const handleCopyToken = () => {
    if (!pushStatus.currentToken) return;
    navigator.clipboard.writeText(pushStatus.currentToken).catch(() => {});
    setCopiedToken(true);
    setTimeout(() => setCopiedToken(false), 2000);
  };

  const runDevTest = async (
    mode: 'self' | 'self_delayed' | 'sos_circle' | 'missed_checkin' | 'invalid_token'
  ) => {
    if (!user) {
      setTestResultLog('Sign in first (Quick Start, Email, or Google) to run push notification tests.');
      return;
    }

    setIsRunningTest(true);
    setTestResultLog(null);

    try {
      const idToken = await getIdToken();
      if (!idToken) {
        setTestResultLog('Could not obtain Firebase ID token.');
        setIsRunningTest(false);
        return;
      }

      if (mode === 'missed_checkin') {
        await SafetyCircleManager.syncWithBackend(contacts.length > 0 ? contacts : SafetyCircleManager.getContacts());
      }

      const apiMode = mode === 'self_delayed' ? 'self' : mode;
      const delayMs = mode === 'self_delayed' ? 5000 : 0;
      if (delayMs > 0) setCountdownSec(5);

      const resp = await fetch(apiUrl('/api/fcm/test'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          mode: apiMode,
          category: testCategory,
          delayMs,
          contacts: contacts.length > 0 ? contacts : SafetyCircleManager.getContacts(),
        }),
      });

      const data = await resp.json();
      setTestResultLog(JSON.stringify(data, null, 2));
    } catch (err: any) {
      setTestResultLog(`Test request error: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsRunningTest(false);
    }
  };

  const filteredNotifications =
    categoryFilter === 'all'
      ? notifications
      : notifications.filter((n) => n.category === categoryFilter);

  const unreadCount = notifications.filter((n) => !n.read).length;

  const getCategoryMeta = (cat: NotificationCategory) => {
    switch (cat) {
      case 'emergency_sos':
        return {
          label: 'Emergency SOS',
          badge: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
          icon: <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />,
        };
      case 'missed_checkin':
        return {
          label: 'Missed Check-in',
          badge: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
          icon: <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />,
        };
      case 'checkin_reminder':
        return {
          label: 'Check-in Reminder',
          badge: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
          icon: <Clock className="w-3.5 h-3.5 text-indigo-400" />,
        };
      default:
        return {
          label: 'General',
          badge: 'bg-slate-700/40 text-slate-300 border-slate-700/60',
          icon: <Info className="w-3.5 h-3.5 text-slate-400" />,
        };
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="notification-center-title"
          className="fixed inset-0 z-[110] bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-3 sm:p-5"
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            className="bg-[#0d121d] border border-slate-800 rounded-[28px] shadow-2xl max-w-[540px] w-full max-h-[88vh] flex flex-col overflow-hidden text-left text-slate-100"
          >
            {/* Header */}
            <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between bg-[#0f1624]">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-indigo-500/20 border border-indigo-500/30 text-indigo-300 flex items-center justify-center">
                  <Bell className="w-4.5 h-4.5" />
                </div>
                <div>
                  <h2 id="notification-center-title" className="text-base font-black text-slate-50 leading-tight">
                    Notification Center
                  </h2>
                  <p className="text-[10px] font-mono text-slate-400 uppercase tracking-wider">
                    {unreadCount} unread • Safety Alerts
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close notification center"
                className="w-8 h-8 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center cursor-pointer transition-colors"
                title="Close Notification Center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Tab Switcher */}
            <div className="px-5 pt-3 pb-2 border-b border-slate-800/70 bg-[#0d121d]">
              <div className={`grid ${import.meta.env.DEV ? 'grid-cols-3' : 'grid-cols-2'} gap-1.5 bg-[#07090f] p-1 rounded-xl border border-slate-800/80 text-[11px] font-black`}>
                <button
                  type="button"
                  onClick={() => setActiveTab('history')}
                  className={`py-2 rounded-lg transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                    activeTab === 'history'
                      ? 'bg-[#1a2337] text-slate-50 border border-slate-700/80'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  <Bell className="w-3.5 h-3.5" />
                  <span>History</span>
                  {unreadCount > 0 && (
                    <span className="bg-rose-600 text-white text-[9px] px-1.5 rounded-full tabular-nums">
                      {unreadCount}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTab('devices')}
                  className={`py-2 rounded-lg transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                    activeTab === 'devices'
                      ? 'bg-[#1a2337] text-slate-50 border border-slate-700/80'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>Push &amp; Devices</span>
                </button>

                {import.meta.env.DEV && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('test')}
                    className={`py-2 rounded-lg transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                      activeTab === 'test'
                        ? 'bg-[#1a2337] text-slate-50 border border-slate-700/80'
                        : 'text-slate-400 hover:text-slate-200 border border-transparent'
                    }`}
                  >
                    <FlaskConical className="w-3.5 h-3.5" />
                    <span>Dev Test</span>
                  </button>
                )}
              </div>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {activeTab === 'history' && (
                <>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {(
                        [
                          { id: 'all', label: 'All' },
                          { id: 'emergency_sos', label: 'SOS' },
                          { id: 'checkin_reminder', label: 'Reminders' },
                          { id: 'missed_checkin', label: 'Missed' },
                          { id: 'general', label: 'General' },
                        ] as const
                      ).map((cat) => (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => setCategoryFilter(cat.id)}
                          className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all cursor-pointer border ${
                            categoryFilter === cat.id
                              ? 'bg-indigo-600 text-white border-indigo-500'
                              : 'bg-[#131a2a] text-slate-300 border-slate-800 hover:bg-[#1a2337]'
                          }`}
                        >
                          {cat.label}
                        </button>
                      ))}
                    </div>

                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={() => NotificationHistoryService.markAllAsRead()}
                        className="text-[10px] font-bold text-indigo-400 hover:text-indigo-300 flex items-center gap-1 cursor-pointer"
                      >
                        <CheckCheck className="w-3.5 h-3.5" />
                        <span>Mark all read</span>
                      </button>
                    )}
                  </div>

                  {filteredNotifications.length === 0 ? (
                    <div className="bg-[#111827]/70 border border-dashed border-slate-800 rounded-2xl p-8 text-center space-y-2">
                      <Bell className="w-8 h-8 text-slate-600 mx-auto" />
                      <p className="text-xs font-bold text-slate-300">
                        No notifications in {categoryFilter === 'all' ? 'history' : NOTIFICATION_CATEGORY_LABELS[categoryFilter]}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Emergency SOS alerts, check-in reminders, and escalations appear here.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {filteredNotifications.map((item) => {
                        const meta = getCategoryMeta(item.category);
                        const safeMapsUrl = getSafeMapsUrl(item.mapsUrl);
                        return (
                          <div
                            key={item.id}
                            onClick={() => {
                              if (!item.read) NotificationHistoryService.markAsRead(item.id);
                              if (item.actionScreen) {
                                onClose();
                                onNavigate(item.actionScreen, item.incidentId);
                              } else if (safeMapsUrl) {
                                window.open(safeMapsUrl, '_blank', 'noopener,noreferrer');
                              }
                            }}
                            className={`p-3.5 rounded-2xl border transition-all cursor-pointer space-y-1.5 ${
                              item.read
                                ? 'bg-[#111827]/80 border-slate-800/80 hover:border-slate-700'
                                : 'bg-indigo-950/35 border-indigo-500/40 hover:border-indigo-400/60'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[9px] font-black uppercase border ${meta.badge}`}
                              >
                                {meta.icon}
                                {meta.label}
                              </span>
                              <div className="flex items-center gap-2">
                                {!item.read && (
                                  <span className="inline-flex items-center gap-1 text-[9px] font-black text-indigo-400 uppercase">
                                    <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                                    Unread
                                  </span>
                                )}
                                <span className="text-[9.5px] font-mono text-slate-500 tabular-nums">
                                  {new Date(item.createdAt).toLocaleString([], {
                                    month: 'short',
                                    day: 'numeric',
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}
                                </span>
                              </div>
                            </div>

                            <h4 className="text-xs font-black text-slate-100 leading-snug">
                              {item.title}
                            </h4>
                            <p className="text-[11px] text-slate-400 leading-relaxed">
                              {item.message}
                            </p>

                            {(item.actionScreen || safeMapsUrl) && (
                              <div className="pt-1.5 flex items-center justify-between gap-2 flex-wrap">
                                {item.actionScreen ? (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-indigo-400">
                                    <ExternalLink className="w-3 h-3" />
                                    {item.incidentId ? `Open Incident (${item.incidentId})` : 'Open Screen'}
                                  </span>
                                ) : (
                                  <span />
                                )}

                                {safeMapsUrl && (
                                  <a
                                    href={safeMapsUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (!item.read) NotificationHistoryService.markAsRead(item.id);
                                    }}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/25 text-[10px] font-bold transition-colors"
                                  >
                                    <MapPin className="w-3 h-3" />
                                    Open Maps
                                  </a>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}

              {activeTab === 'devices' && (
                <div className="space-y-4">
                  {/* Account Identity Card */}
                  <div className="bg-[#131a2a] border border-slate-800 rounded-2xl p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="text-[9px] font-mono uppercase tracking-widest text-indigo-300 block">
                          Firebase Account Identity
                        </span>
                        <p className="text-xs font-black text-slate-100 mt-0.5 truncate">
                          {user ? user.email || user.displayName : 'Not Signed In'}
                        </p>
                      </div>
                      {user ? (
                        <button
                          type="button"
                          onClick={() => signOutUser()}
                          className="shrink-0 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <LogOut className="w-3.5 h-3.5" />
                          <span>Sign Out</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isSigningIn}
                          onClick={() => signInWithGoogle()}
                          className="shrink-0 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <LogIn className="w-3.5 h-3.5" />
                          <span>{isSigningIn ? 'Signing in...' : 'Sign in'}</span>
                        </button>
                      )}
                    </div>
                    {authError && (
                      <p className="text-[10px] text-rose-400 font-mono">{authError}</p>
                    )}
                    <p className="text-[10px] text-slate-400 leading-relaxed">
                      {user?.isAnonymous
                        ? 'You are using Guest mode. Alerts work on this device — add an email or Google account anytime to sync across phones.'
                        : 'Your device is linked to your Endlif account so Safety Circle alerts arrive reliably.'}
                    </p>
                  </div>

                  {/* Safety Alerts Setup Card */}
                  <div className="bg-[#111827] border border-slate-800 rounded-2xl p-4 space-y-3">
                    <div>
                      <h3 className="text-xs font-black text-slate-100">
                        Safety Alerts on This Device
                      </h3>
                      <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                        Allow notifications so SOS alerts and missed check-in warnings reach you even when Endlif is in the background.
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-[10px] font-mono">
                      <div className="bg-[#07090f] border border-slate-800 rounded-xl p-2.5">
                        <span className="text-slate-500 block">Alerts Status</span>
                        <span
                          className={`font-black uppercase ${
                            pushStatus.permission === 'granted'
                              ? 'text-emerald-400'
                              : pushStatus.permission === 'denied'
                              ? 'text-rose-400'
                              : 'text-amber-400'
                          }`}
                        >
                          {pushStatus.permission === 'granted'
                            ? 'Enabled'
                            : pushStatus.permission === 'denied'
                            ? 'Blocked'
                            : 'Not Enabled'}
                        </span>
                      </div>
                      <div className="bg-[#07090f] border border-slate-800 rounded-xl p-2.5">
                        <span className="text-slate-500 block">Device Readiness</span>
                        <span className={`font-black ${pushStatus.supported ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {pushStatus.supported ? 'Ready' : 'Unsupported'}
                        </span>
                      </div>
                      {import.meta.env.DEV && (
                        <>
                          <div className="bg-[#07090f] border border-slate-800 rounded-xl p-2.5">
                            <span className="text-slate-500 block">VAPID Public Key</span>
                            <span className={`font-black ${pushStatus.vapidConfigured ? 'text-emerald-400' : 'text-amber-400'}`}>
                              {pushStatus.vapidConfigured ? 'Configured' : 'Missing Key'}
                            </span>
                          </div>
                          <div className="bg-[#07090f] border border-slate-800 rounded-xl p-2.5">
                            <span className="text-slate-500 block">This Device Token</span>
                            <span className="font-black text-slate-200 truncate block">
                              {pushStatus.currentToken ? maskFcmToken(pushStatus.currentToken) : 'Not Registered'}
                            </span>
                          </div>
                        </>
                      )}
                    </div>

                    {!pushStatus.supported && pushStatus.unsupportedReason && (
                      <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl p-3 text-[11px] text-rose-200 flex items-start gap-2">
                        <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                        <span>{pushStatus.unsupportedReason}</span>
                      </div>
                    )}

                    {pushStatus.permission === 'denied' && (
                      <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl p-3 text-[11px] text-rose-200 space-y-1">
                        <p className="font-black flex items-center gap-1.5">
                          <AlertCircle className="w-4 h-4 text-rose-400" />
                          Notifications Blocked in Browser Settings
                        </p>
                        <p className="text-rose-300/90">
                          Click the site settings icon in your address bar, set <strong>Notifications</strong> to <strong>Allow</strong>, reload, and tap Register again.
                        </p>
                      </div>
                    )}

                    {pushActionMessage && (
                      <div
                        className={`rounded-xl p-3 text-[11px] font-mono border flex items-start gap-2 ${
                          pushActionMessage.type === 'success'
                            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                            : 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                        }`}
                      >
                        {pushActionMessage.type === 'success' ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                        ) : (
                          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                        )}
                        <span>{pushActionMessage.text}</span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={isRegisteringPush || !pushStatus.supported}
                        onClick={handleEnableWebPush}
                        className="flex-1 py-2.5 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-black transition-all cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
                      >
                        <Bell className="w-3.5 h-3.5" />
                        <span>
                          {isRegisteringPush
                            ? 'Registering...'
                            : pushStatus.currentToken
                            ? 'Sync Device Token'
                            : 'Enable Safety Alerts'}
                        </span>
                      </button>

                      {pushStatus.currentToken && (
                        <>
                          <button
                            type="button"
                            disabled={isRegisteringPush}
                            onClick={handleRefreshToken}
                            className="py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold cursor-pointer flex items-center gap-1"
                            title="Rotate / Refresh FCM Token"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${isRegisteringPush ? 'animate-spin' : ''}`} />
                            <span>Refresh</span>
                          </button>
                          <button
                            type="button"
                            onClick={handleCopyToken}
                            aria-label="Copy FCM token"
                            className="py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold cursor-pointer flex items-center gap-1"
                            title="Copy Full FCM Token"
                          >
                            {copiedToken ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Registered Devices */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 font-mono">
                        Registered Devices ({devices.length})
                      </span>
                      <button
                        type="button"
                        onClick={loadPushDiagnostics}
                        className="text-[10px] font-bold text-indigo-400 hover:text-indigo-300 cursor-pointer flex items-center gap-1"
                      >
                        <RefreshCw className="w-3 h-3" /> Reload
                      </button>
                    </div>

                    {devices.length === 0 ? (
                      <p className="text-[11px] text-slate-500 bg-[#111827] border border-slate-800 rounded-xl p-3 text-center">
                        No devices registered yet for this account.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {devices.map((dev) => (
                          <div
                            key={dev.id}
                            className="bg-[#111827] border border-slate-800 rounded-xl p-3 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="font-black text-slate-100">{dev.platform}</span>
                                {dev.isCurrentDevice && (
                                  <span className="text-[9px] font-mono bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 px-1.5 py-0.5 rounded font-bold">
                                    THIS DEVICE
                                  </span>
                                )}
                              </div>
                              <p className="text-[10px] font-mono text-slate-400 truncate mt-0.5">
                                {dev.maskedToken}
                              </p>
                            </div>
                            <span className="text-[9px] font-mono text-slate-500 shrink-0 tabular-nums">
                              {new Date(dev.updatedAt).toLocaleDateString()}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {activeTab === 'test' && import.meta.env.DEV && (
                <div className="space-y-4">
                  <div className="bg-indigo-500/10 border border-indigo-500/30 rounded-2xl p-3.5 text-[11px] text-indigo-200 space-y-1">
                    <p className="font-black flex items-center gap-1.5 text-indigo-100">
                      <FlaskConical className="w-4 h-4 text-indigo-400" />
                      Development FCM Test Suite
                    </p>
                    <p className="text-indigo-200/80 leading-relaxed">
                      Dispatches real server-side FCM HTTP v1 requests via <code>/api/fcm/test</code>.
                    </p>
                  </div>

                  <div>
                    <label className="block text-[10px] font-black text-slate-400 uppercase tracking-wider mb-1.5 font-mono">
                      Notification Category
                    </label>
                    <select
                      value={testCategory}
                      onChange={(e) => setTestCategory(e.target.value as NotificationCategory)}
                      className="w-full bg-[#111827] border border-slate-700 rounded-xl px-3 py-2.5 text-xs font-bold text-slate-100 outline-none"
                    >
                      <option value="general">General Application Notification</option>
                      <option value="checkin_reminder">Safety Check-in Reminder</option>
                      <option value="missed_checkin">Missed Check-in Alert</option>
                      <option value="emergency_sos">Emergency SOS Alert</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={isRunningTest}
                      onClick={() => runDevTest('self')}
                      className="p-3 rounded-xl bg-[#131a2a] hover:bg-[#1a2337] border border-slate-700 text-slate-100 text-left space-y-0.5 cursor-pointer disabled:opacity-50"
                    >
                      <span className="text-xs font-black flex items-center gap-1.5">
                        <Send className="w-3.5 h-3.5 text-indigo-400" />
                        Foreground Push Test
                      </span>
                      <span className="text-[10px] text-slate-400 block">
                        Sends immediately while tab is active
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={isRunningTest}
                      onClick={() => runDevTest('self_delayed')}
                      className="p-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-left space-y-0.5 cursor-pointer disabled:opacity-50"
                    >
                      <span className="text-xs font-black flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5" />
                        {countdownSec > 0 ? `Sending in ${countdownSec}s...` : 'Background Test (5s)'}
                      </span>
                      <span className="text-[10px] text-indigo-100 block">
                        Switch tabs within 5s to verify SW
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={isRunningTest}
                      onClick={() => runDevTest('sos_circle')}
                      className="p-3 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-left space-y-0.5 cursor-pointer disabled:opacity-50"
                    >
                      <span className="text-xs font-black flex items-center gap-1.5">
                        <ShieldAlert className="w-3.5 h-3.5" />
                        Circle SOS Push Test
                      </span>
                      <span className="text-[10px] text-rose-100 block">
                        Targets consenting Circle members
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={isRunningTest}
                      onClick={() => runDevTest('missed_checkin')}
                      className="p-3 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-left space-y-0.5 cursor-pointer disabled:opacity-50"
                    >
                      <span className="text-xs font-black flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        Missed Check-in Test
                      </span>
                      <span className="text-[10px] text-amber-100 block">
                        Tests escalation notification
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={isRegisteringPush}
                      onClick={handleRefreshToken}
                      className="p-3 rounded-xl bg-[#131a2a] hover:bg-[#1a2337] border border-slate-700 text-slate-100 text-left space-y-0.5 cursor-pointer disabled:opacity-50"
                    >
                      <span className="text-xs font-black flex items-center gap-1.5">
                        <RefreshCw className="w-3.5 h-3.5 text-indigo-400" />
                        Token Refresh Test
                      </span>
                      <span className="text-[10px] text-slate-400 block">
                        Rotates FCM token &amp; syncs
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={isRunningTest}
                      onClick={() => runDevTest('invalid_token')}
                      className="p-3 rounded-xl bg-[#131a2a] hover:bg-[#1a2337] border border-slate-700 text-slate-100 text-left space-y-0.5 cursor-pointer disabled:opacity-50"
                    >
                      <span className="text-xs font-black flex items-center gap-1.5">
                        <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                        Invalid Token Cleanup
                      </span>
                      <span className="text-[10px] text-slate-400 block">
                        Verifies stale token removal
                      </span>
                    </button>
                  </div>

                  {testResultLog && (
                    <div className="bg-[#07090f] border border-slate-800 text-emerald-300 rounded-2xl p-3.5 font-mono text-[10px] overflow-x-auto max-h-52">
                      <pre className="whitespace-pre-wrap break-all">{testResultLog}</pre>
                    </div>
                  )}
                </div>
              )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
