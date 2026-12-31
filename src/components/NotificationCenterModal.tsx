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

  // Push & Devices state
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

  // Dev Test Lab state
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
            const resp = await fetch('/api/fcm/tokens/list', {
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
        title: '🔔 Web Push Notifications Enabled',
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
    navigator.clipboard.writeText(pushStatus.currentToken);
    setCopiedToken(true);
    setTimeout(() => setCopiedToken(false), 2000);
  };

  const runDevTest = async (
    mode: 'self' | 'self_delayed' | 'sos_circle' | 'missed_checkin' | 'invalid_token'
  ) => {
    if (!user) {
      setTestResultLog('Sign in with Google first (Push & Devices tab) to run authenticated FCM tests.');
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

      const resp = await fetch('/api/fcm/test', {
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
          badge: 'bg-rose-500/15 text-rose-600 border-rose-500/30',
          icon: <ShieldAlert className="w-3.5 h-3.5 text-rose-600" />,
        };
      case 'missed_checkin':
        return {
          label: 'Missed Check-in',
          badge: 'bg-amber-500/15 text-amber-700 border-amber-500/30',
          icon: <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />,
        };
      case 'checkin_reminder':
        return {
          label: 'Check-in Reminder',
          badge: 'bg-indigo-500/15 text-indigo-700 border-indigo-500/30',
          icon: <Clock className="w-3.5 h-3.5 text-indigo-600" />,
        };
      default:
        return {
          label: 'General',
          badge: 'bg-slate-500/15 text-slate-700 border-slate-500/30',
          icon: <Info className="w-3.5 h-3.5 text-slate-600" />,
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
          className="fixed inset-0 z-[110] bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            className="bg-white border border-slate-200 rounded-[28px] shadow-2xl max-w-[540px] w-full max-h-[88vh] flex flex-col overflow-hidden text-left text-slate-800"
          >
            {/* Header */}
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-xs">
                  <Bell className="w-4.5 h-4.5" />
                </div>
                <div>
                  <h2 id="notification-center-title" className="text-base font-black text-slate-900 leading-tight">
                    Notification Center &amp; FCM
                  </h2>
                  <p className="text-[10px] font-mono text-slate-500 uppercase tracking-wider">
                    {unreadCount} unread • Web Push HTTP v1
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close notification center"
                className="w-8 h-8 rounded-full bg-slate-200/70 hover:bg-slate-200 text-slate-600 flex items-center justify-center cursor-pointer transition-colors"
                title="Close Notification Center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Primary 3-Tab Switcher */}
            <div className="px-5 pt-3 pb-2 border-b border-slate-100 bg-white">
              <div className="grid grid-cols-3 gap-1.5 bg-slate-100 p-1 rounded-xl text-[11px] font-black">
                <button
                  type="button"
                  onClick={() => setActiveTab('history')}
                  className={`py-2 rounded-lg transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                    activeTab === 'history'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  <Bell className="w-3.5 h-3.5" />
                  <span>History</span>
                  {unreadCount > 0 && (
                    <span className="bg-rose-600 text-white text-[9px] px-1.5 rounded-full">
                      {unreadCount}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTab('devices')}
                  className={`py-2 rounded-lg transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                    activeTab === 'devices'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-500 hover:text-slate-800'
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
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-500 hover:text-slate-800'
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
                  {/* Category filters & Mark all read */}
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {(
                        [
                          { id: 'all', label: 'All' },
                          { id: 'emergency_sos', label: 'SOS Alerts' },
                          { id: 'checkin_reminder', label: 'Reminders' },
                          { id: 'missed_checkin', label: 'Missed Check-in' },
                          { id: 'general', label: 'General' },
                        ] as const
                      ).map((cat) => (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => setCategoryFilter(cat.id)}
                          className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all cursor-pointer border ${
                            categoryFilter === cat.id
                              ? 'bg-slate-900 text-white border-slate-900'
                              : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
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
                        className="text-[10px] font-bold text-indigo-600 hover:text-indigo-700 flex items-center gap-1 cursor-pointer"
                      >
                        <CheckCheck className="w-3.5 h-3.5" />
                        <span>Mark all read</span>
                      </button>
                    )}
                  </div>

                  {/* Notification List */}
                  {filteredNotifications.length === 0 ? (
                    <div className="bg-slate-50 border border-dashed border-slate-200 rounded-2xl p-8 text-center space-y-2">
                      <Bell className="w-8 h-8 text-slate-300 mx-auto" />
                      <p className="text-xs font-bold text-slate-600">
                        No notifications in {categoryFilter === 'all' ? 'history' : NOTIFICATION_CATEGORY_LABELS[categoryFilter]}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        Emergency SOS alerts, daily safety check-in reminders, missed check-in escalations, and push test events appear here.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {filteredNotifications.map((item) => {
                        const meta = getCategoryMeta(item.category);
                        return (
                          <div
                            key={item.id}
                            onClick={() => {
                              if (!item.read) NotificationHistoryService.markAsRead(item.id);
                              if (item.actionScreen) {
                                onClose();
                                onNavigate(item.actionScreen, item.incidentId);
                              }
                            }}
                            className={`p-3.5 rounded-2xl border transition-all cursor-pointer space-y-1.5 ${
                              item.read
                                ? 'bg-slate-50/60 border-slate-200/80 hover:bg-slate-50'
                                : 'bg-indigo-50/50 border-indigo-200 hover:bg-indigo-50/80 shadow-2xs'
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
                                  <span className="inline-flex items-center gap-1 text-[9px] font-black text-indigo-600 uppercase">
                                    <span className="w-2 h-2 rounded-full bg-indigo-600 animate-pulse" />
                                    Unread
                                  </span>
                                )}
                                <span className="text-[9.5px] font-mono text-slate-400">
                                  {new Date(item.createdAt).toLocaleString([], {
                                    month: 'short',
                                    day: 'numeric',
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}
                                </span>
                              </div>
                            </div>

                            <h4 className="text-xs font-black text-slate-900 leading-snug">
                              {item.title}
                            </h4>
                            <p className="text-[11px] text-slate-600 leading-relaxed">
                              {item.message}
                            </p>

                            {(item.actionScreen || item.mapsUrl) && (
                              <div className="pt-1 flex items-center justify-between text-[10px] font-bold text-indigo-600">
                                <span className="flex items-center gap-1">
                                  <ExternalLink className="w-3 h-3" />
                                  {item.incidentId ? `Open Emergency Incident (${item.incidentId})` : 'Open ENDLIF Screen'}
                                </span>
                                <span className="text-[9px] font-mono text-slate-400">
                                  {item.read ? 'Read' : 'Tap to view'}
                                </span>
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
                  {/* Account Authentication Card */}
                  <div className="bg-slate-900 text-white rounded-2xl p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <span className="text-[9px] font-mono uppercase tracking-widest text-indigo-300 block">
                          Firebase Account Identity
                        </span>
                        <p className="text-xs font-black mt-0.5">
                          {user ? user.email || user.displayName : 'Not Signed In'}
                        </p>
                      </div>
                      {user ? (
                        <button
                          type="button"
                          onClick={() => signOutUser()}
                          className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <LogOut className="w-3.5 h-3.5" />
                          <span>Sign Out</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isSigningIn}
                          onClick={() => signInWithGoogle()}
                          className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <LogIn className="w-3.5 h-3.5" />
                          <span>{isSigningIn ? 'Signing in...' : 'Sign in with Google'}</span>
                        </button>
                      )}
                    </div>
                    {authError && (
                      <p className="text-[10px] text-rose-300 font-mono">{authError}</p>
                    )}
                    <p className="text-[10px] text-slate-300 leading-relaxed">
                      Sign in so ENDLIF can bind your device FCM tokens to your verified Firebase identity and verify Safety Circle authorization before sharing emergency alerts or live GPS.
                    </p>
                  </div>

                  {/* Permission & Setup Explanation */}
                  <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-xs font-black text-slate-900">
                          Why Enable Browser Push Notifications?
                        </h3>
                        <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">
                          ENDLIF uses Firebase Cloud Messaging (FCM) to deliver instant SOS alerts, missed safety check-in escalations, and daily check-in reminders even when the app is in the background or closed.
                        </p>
                      </div>
                    </div>

                    {/* Diagnostic Grid */}
                    <div className="grid grid-cols-2 gap-2 text-[10px] font-mono">
                      <div className="bg-white border border-slate-200 rounded-xl p-2.5">
                        <span className="text-slate-400 block">Browser Support</span>
                        <span className={`font-black ${pushStatus.supported ? 'text-emerald-600' : 'text-rose-600'}`}>
                          {pushStatus.supported ? 'Supported' : 'Unsupported'}
                        </span>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-xl p-2.5">
                        <span className="text-slate-400 block">Permission</span>
                        <span
                          className={`font-black uppercase ${
                            pushStatus.permission === 'granted'
                              ? 'text-emerald-600'
                              : pushStatus.permission === 'denied'
                              ? 'text-rose-600'
                              : 'text-amber-600'
                          }`}
                        >
                          {pushStatus.permission}
                        </span>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-xl p-2.5">
                        <span className="text-slate-400 block">VAPID Public Key</span>
                        <span className={`font-black ${pushStatus.vapidConfigured ? 'text-emerald-600' : 'text-amber-600'}`}>
                          {pushStatus.vapidConfigured ? 'Configured' : 'Missing Env Key'}
                        </span>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-xl p-2.5">
                        <span className="text-slate-400 block">This Device Token</span>
                        <span className="font-black text-slate-800 truncate block">
                          {pushStatus.currentToken ? maskFcmToken(pushStatus.currentToken) : 'Not Registered'}
                        </span>
                      </div>
                    </div>

                    {/* Unsupported / Denied guidance */}
                    {!pushStatus.supported && pushStatus.unsupportedReason && (
                      <div className="bg-rose-50 border border-rose-200 rounded-xl p-3 text-[11px] text-rose-800 flex items-start gap-2">
                        <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                        <span>{pushStatus.unsupportedReason}</span>
                      </div>
                    )}

                    {pushStatus.permission === 'denied' && (
                      <div className="bg-rose-50 border border-rose-200 rounded-xl p-3 text-[11px] text-rose-800 space-y-1">
                        <p className="font-black flex items-center gap-1.5">
                          <AlertCircle className="w-4 h-4 text-rose-600" />
                          Notifications Blocked in Browser Settings
                        </p>
                        <p>
                          Click the site settings / lock icon in your browser address bar, set <strong>Notifications</strong> to <strong>Allow</strong>, reload the page, and tap Register Device again.
                        </p>
                      </div>
                    )}

                    {pushActionMessage && (
                      <div
                        className={`rounded-xl p-3 text-[11px] font-mono border flex items-start gap-2 ${
                          pushActionMessage.type === 'success'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-rose-50 border-rose-200 text-rose-800'
                        }`}
                      >
                        {pushActionMessage.type === 'success' ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                        ) : (
                          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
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
                            : 'Enable Web Push & Register Device'}
                        </span>
                      </button>

                      {pushStatus.currentToken && (
                        <>
                          <button
                            type="button"
                            disabled={isRegisteringPush}
                            onClick={handleRefreshToken}
                            className="py-2.5 px-3 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-bold cursor-pointer flex items-center gap-1"
                            title="Rotate / Refresh FCM Token"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${isRegisteringPush ? 'animate-spin' : ''}`} />
                            <span>Refresh</span>
                          </button>
                          <button
                            type="button"
                            onClick={handleCopyToken}
                            className="py-2.5 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer flex items-center gap-1"
                            title="Copy Full FCM Token"
                          >
                            {copiedToken ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Registered Devices List */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 font-mono">
                        Registered Devices ({devices.length})
                      </span>
                      <button
                        type="button"
                        onClick={loadPushDiagnostics}
                        className="text-[10px] font-bold text-indigo-600 hover:text-indigo-700 cursor-pointer flex items-center gap-1"
                      >
                        <RefreshCw className="w-3 h-3" /> Reload
                      </button>
                    </div>

                    {devices.length === 0 ? (
                      <p className="text-[11px] text-slate-400 bg-slate-50 border border-slate-200 rounded-xl p-3 text-center">
                        No devices registered yet for this account.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {devices.map((dev) => (
                          <div
                            key={dev.id}
                            className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="font-black text-slate-900">{dev.platform}</span>
                                {dev.isCurrentDevice && (
                                  <span className="text-[9px] font-mono bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded font-bold">
                                    THIS DEVICE
                                  </span>
                                )}
                              </div>
                              <p className="text-[10px] font-mono text-slate-500 truncate mt-0.5">
                                {dev.maskedToken}
                              </p>
                            </div>
                            <span className="text-[9px] font-mono text-slate-400 shrink-0">
                              {new Date(dev.updatedAt).toLocaleDateString()}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {activeTab === 'test' && (
                <div className="space-y-4">
                  <div className="bg-indigo-50 border border-indigo-200 rounded-2xl p-3.5 text-[11px] text-indigo-950 space-y-1">
                    <p className="font-black flex items-center gap-1.5">
                      <FlaskConical className="w-4 h-4 text-indigo-600" />
                      Development FCM Test Suite (Real FCM HTTP v1)
                    </p>
                    <p className="text-indigo-800 leading-relaxed">
                      These actions dispatch real server-side FCM HTTP v1 pushes via <code>/api/fcm/test</code>. Nothing is mocked—if backend service account credentials or device tokens are missing, the raw server diagnostic is displayed.
                    </p>
                  </div>

                  <div>
                    <label className="block text-[10px] font-black text-slate-500 uppercase tracking-wider mb-1.5 font-mono">
                      Notification Category for Self Test
                    </label>
                    <select
                      value={testCategory}
                      onChange={(e) => setTestCategory(e.target.value as NotificationCategory)}
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-bold text-slate-800 outline-none"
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
                      className="p-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-left space-y-0.5 cursor-pointer disabled:opacity-50"
                    >
                      <span className="text-xs font-black flex items-center gap-1.5">
                        <Send className="w-3.5 h-3.5 text-indigo-400" />
                        Foreground Push Test
                      </span>
                      <span className="text-[10px] text-slate-300 block">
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
                        {countdownSec > 0 ? `Sending in ${countdownSec}s...` : 'Background / Closed Test (5s)'}
                      </span>
                      <span className="text-[10px] text-indigo-100 block">
                        Trigger then switch/close browser within 5s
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
                        Targets only authorized Circle members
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
                        Missed Check-in Push Test
                      </span>
                      <span className="text-[10px] text-amber-100 block">
                        Tests deadline escalation notification
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={isRegisteringPush}
                      onClick={handleRefreshToken}
                      className="p-3 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-800 text-left space-y-0.5 cursor-pointer disabled:opacity-50"
                    >
                      <span className="text-xs font-black flex items-center gap-1.5">
                        <RefreshCw className="w-3.5 h-3.5 text-indigo-600" />
                        Token Refresh Test
                      </span>
                      <span className="text-[10px] text-slate-500 block">
                        Rotates FCM token &amp; updates backend
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={isRunningTest}
                      onClick={() => runDevTest('invalid_token')}
                      className="p-3 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-800 text-left space-y-0.5 cursor-pointer disabled:opacity-50"
                    >
                      <span className="text-xs font-black flex items-center gap-1.5">
                        <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                        Invalid Token Cleanup Test
                      </span>
                      <span className="text-[10px] text-slate-500 block">
                        Verifies stale token detection &amp; removal
                      </span>
                    </button>
                  </div>

                  {testResultLog && (
                    <div className="bg-slate-950 text-emerald-300 rounded-2xl p-3.5 font-mono text-[10px] overflow-x-auto max-h-52">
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
