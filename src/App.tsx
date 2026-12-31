import { useState, useEffect, lazy, Suspense } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Bell, ShieldAlert, X } from 'lucide-react';
import { Contact, EndlifNotificationItem, Screen } from './types';
import { INITIAL_CONTACTS } from './data';
import Header from './components/Header';
import BottomNav from './components/BottomNav';
import HomeView from './components/HomeView';
import SosView from './components/SosView';
import { AvatarConfig } from './components/ThreeDAvatar';
import PlexusBackground from './components/PlexusBackground';
import { SecureStorage } from './utils/security';
import { useFirebaseAuth } from './contexts/FirebaseContext';
import { WebPushManager } from './services/WebPushManager';
import { NotificationHistoryService } from './services/NotificationHistoryService';
import { SafetyCircleManager } from './services/SafetyCircleManager';
import { DailyCheckInManager } from './services/DailyCheckInManager';
import { getActiveHelplines } from './data/emergencyHelplines';

const CircleView = lazy(() => import('./components/CircleView'));
const ResourcesView = lazy(() => import('./components/ResourcesView'));
const AssistantView = lazy(() => import('./components/AssistantView'));
const AccountView = lazy(() => import('./components/AccountView'));
const NotificationCenterModal = lazy(() => import('./components/NotificationCenterModal'));
const OnboardingModal = lazy(() => import('./components/OnboardingModal'));

export default function App() {
  const { user } = useFirebaseAuth();

  const [screen, setScreen] = useState<Screen>('home');
  const [viewedIncidentId, setViewedIncidentId] = useState<string | null>(null);
  const [contacts, setContacts] = useState<Contact[]>(INITIAL_CONTACTS);
  const [lastCheckInTime, setLastCheckInTime] = useState<string>(() => {
    const state = DailyCheckInManager.getState();
    return state.lastCheckInTimestamp
      ? new Date(state.lastCheckInTimestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : '';
  });

  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  const [decoyModeActive, setDecoyModeActive] = useState<boolean>(
    () => localStorage.getItem('endlif_decoy_active') === 'true'
  );
  const [showOnboarding, setShowOnboarding] = useState<boolean>(
    () => typeof window !== 'undefined' && localStorage.getItem('endlif_onboarding_complete') !== 'true'
  );
  const [unifiedNumber, setUnifiedNumber] = useState<string>(
    () => getActiveHelplines().numbers.unified
  );

  const [profile, setProfile] = useState({ name: 'User', gender: '' });
  const [avatar, setAvatar] = useState<AvatarConfig>({
    character: 'elephant',
    theme: 'ruby',
    accessory: 'helmet',
    aura: 'shield',
    motionStyle: 'run',
  });

  // Notification History & Foreground Push Banner State
  const [notifications, setNotifications] = useState<EndlifNotificationItem[]>(() =>
    NotificationHistoryService.getLocalNotifications()
  );
  const [isNotificationModalOpen, setIsNotificationModalOpen] = useState(false);
  const [foregroundBanner, setForegroundBanner] = useState<EndlifNotificationItem | null>(null);

  // Track real browser connectivity, Decoy Mode, and helpline region changes
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    const onDecoyUpdate = () => setDecoyModeActive(localStorage.getItem('endlif_decoy_active') === 'true');
    const onHelplinesUpdate = () => setUnifiedNumber(getActiveHelplines().numbers.unified);

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('endlif_decoy_updated', onDecoyUpdate);
    window.addEventListener('endlif_helplines_updated', onHelplinesUpdate);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('endlif_decoy_updated', onDecoyUpdate);
      window.removeEventListener('endlif_helplines_updated', onHelplinesUpdate);
    };
  }, []);

  // Read deep-link parameters (?screen=sos&incidentId=...) from Service Worker openWindow
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const screenParam = params.get('screen') as Screen | null;
    const incidentParam = params.get('incidentId');
    if (screenParam && ['home', 'circle', 'resources', 'assistant', 'sos', 'account'].includes(screenParam)) {
      if (screenParam === 'sos' && incidentParam) {
        setViewedIncidentId(incidentParam);
      }
      setScreen(screenParam);
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, []);

  // Sync Firebase User -> WebPushManager, Circle, Check-in, & Firestore Notification History
  useEffect(() => {
    let unsubNotifications: (() => void) | null = null;

    if (user) {
      if (user.displayName) {
        setProfile((prev) => ({
          ...prev,
          name: prev.name === 'User' ? user.displayName || prev.name : prev.name,
        }));
      }

      WebPushManager.syncIfAlreadyGranted();
      WebPushManager.attachServiceWorkerClickListener();
      SafetyCircleManager.syncWithBackend(contacts);
      DailyCheckInManager.syncWithBackend();

      unsubNotifications = NotificationHistoryService.subscribeToUserNotifications(user.uid, (items) => {
        setNotifications(items);
      });
    } else {
      setNotifications(NotificationHistoryService.getLocalNotifications());
    }

    return () => {
      if (unsubNotifications) unsubNotifications();
    };
  }, [user]);

  // Listen for Notification History updates, Foreground FCM messages, and SW clicks
  useEffect(() => {
    const handleNotifUpdate = (e: Event) => {
      const ce = e as CustomEvent<EndlifNotificationItem[]>;
      if (Array.isArray(ce.detail)) {
        setNotifications(ce.detail);
      } else {
        setNotifications(NotificationHistoryService.getLocalNotifications());
      }
    };

    const handleForegroundFcm = (e: Event) => {
      const ce = e as CustomEvent<{ item: EndlifNotificationItem }>;
      if (ce.detail?.item) {
        setForegroundBanner(ce.detail.item);
        setTimeout(() => {
          setForegroundBanner((prev) => (prev?.id === ce.detail.item.id ? null : prev));
        }, 9000);
      }
    };

    const handleNotificationClickNav = (e: Event) => {
      const ce = e as CustomEvent<{ screen?: Screen; incidentId?: string }>;
      const targetScreen = ce.detail?.screen || 'home';
      if (targetScreen === 'sos' && ce.detail?.incidentId) {
        setViewedIncidentId(ce.detail.incidentId);
      } else if (targetScreen !== 'sos') {
        setViewedIncidentId(null);
      }
      setScreen(targetScreen);
    };

    const handleOpenNotificationsModal = () => {
      setIsNotificationModalOpen(true);
    };

    window.addEventListener('endlif_notifications_updated', handleNotifUpdate);
    window.addEventListener('endlif_foreground_fcm', handleForegroundFcm);
    window.addEventListener('endlif_notification_navigate', handleNotificationClickNav);
    window.addEventListener('endlif_open_notifications', handleOpenNotificationsModal);

    return () => {
      window.removeEventListener('endlif_notifications_updated', handleNotifUpdate);
      window.removeEventListener('endlif_foreground_fcm', handleForegroundFcm);
      window.removeEventListener('endlif_notification_navigate', handleNotificationClickNav);
      window.removeEventListener('endlif_open_notifications', handleOpenNotificationsModal);
    };
  }, []);

  // Toggle contacts based on decoy state
  useEffect(() => {
    if (decoyModeActive) {
      setContacts([
        { id: 'decoy1', name: 'Papa Pizza Delivery Hub', role: 'Commercial Vendor', status: 'Active', avatar: '', online: true, phone: '+1 (555) 018-3561' },
        { id: 'decoy2', name: 'Supervisor (Main Desk)', role: 'Professional Office', status: 'Active', avatar: '', online: true, phone: '+1 (555) 012-9442' },
      ]);
    } else {
      const savedCircle = SafetyCircleManager.getContacts();
      if (savedCircle.length > 0) {
        setContacts(savedCircle);
      } else {
        const savedContacts = SecureStorage.getItem('endlif_contacts');
        if (savedContacts) {
          try {
            setContacts(JSON.parse(savedContacts));
          } catch {
            setContacts(INITIAL_CONTACTS);
          }
        } else {
          setContacts(INITIAL_CONTACTS);
        }
      }
    }
  }, [decoyModeActive]);

  useEffect(() => {
    const loadProfile = () => {
      const saved = SecureStorage.getItem('endlif_user_profile');
      if (saved) {
        try {
          const parsed = JSON.parse(saved);
          if (parsed && typeof parsed === 'object' && parsed.name) {
            setProfile({
              name: parsed.name,
              gender: parsed.gender || 'Female',
            });
          }
        } catch {
          SecureStorage.removeItem('endlif_user_profile');
        }
      }

      const savedAvatar = SecureStorage.getItem('endlif_user_avatar');
      if (savedAvatar) {
        try {
          const parsedAvatar = JSON.parse(savedAvatar);
          if (parsedAvatar && typeof parsedAvatar === 'object') {
            setAvatar(parsedAvatar);
          }
        } catch {
          SecureStorage.removeItem('endlif_user_avatar');
        }
      }
    };

    loadProfile();
    window.addEventListener('endlif_profile_updated', loadProfile);

    const handleNavigate = (e: Event) => {
      const customEvent = e as CustomEvent;
      if (customEvent.detail) {
        setScreen(customEvent.detail);
      }
    };
    window.addEventListener('endlif_navigate', handleNavigate);

    return () => {
      window.removeEventListener('endlif_profile_updated', loadProfile);
      window.removeEventListener('endlif_navigate', handleNavigate);
    };
  }, []);

  // Trigger SOS view (owner mode)
  const triggerSos = () => {
    setViewedIncidentId(null);
    setScreen('sos');
    if (window.navigator?.vibrate) {
      window.navigator.vibrate([200, 100, 200, 100, 500]);
    }
  };

  const cancelSos = () => {
    setViewedIncidentId(null);
    setScreen('home');
    if (window.navigator?.vibrate) {
      window.navigator.vibrate([100, 100]);
    }
  };

  const handleNotificationNavigation = (targetScreen: Screen, incidentId?: string) => {
    if (targetScreen === 'sos' && incidentId) {
      setViewedIncidentId(incidentId);
    } else if (targetScreen !== 'sos') {
      setViewedIncidentId(null);
    }
    setScreen(targetScreen);
  };

  const getHeaderTitle = (): string => {
    switch (screen) {
      case 'home':
        return 'Endlif';
      case 'circle':
        return 'Safety Circle';
      case 'resources':
        return 'Emergency Help';
      case 'assistant':
        return 'Achyuta AI';
      case 'account':
        return 'Safety Profile';
      default:
        return 'Endlif';
    }
  };

  const renderActiveScreen = () => {
    switch (screen) {
      case 'home':
        return (
          <HomeView
            setScreen={setScreen}
            onSosTrigger={triggerSos}
            lastCheckInTime={lastCheckInTime}
            setLastCheckInTime={setLastCheckInTime}
            profileName={profile.name}
            contacts={contacts}
          />
        );
      case 'circle':
        return (
          <CircleView
            contacts={contacts}
            setContacts={setContacts}
            onBack={() => setScreen('home')}
            profileName={profile.name}
            avatar={avatar}
          />
        );
      case 'resources':
        return <ResourcesView contacts={contacts} onSosTrigger={triggerSos} />;
      case 'assistant':
        return (
          <AssistantView
            setScreen={setScreen}
            onSosTrigger={triggerSos}
            contacts={contacts}
          />
        );
      case 'account':
        return <AccountView setScreen={setScreen} />;
      default:
        return (
          <HomeView
            setScreen={setScreen}
            onSosTrigger={triggerSos}
            lastCheckInTime={lastCheckInTime}
            setLastCheckInTime={setLastCheckInTime}
            profileName={profile.name}
            contacts={contacts}
          />
        );
    }
  };

  const showAmbientMesh = screen === 'resources';
  const unreadNotificationsCount = notifications.filter((n) => !n.read).length;

  return (
    <div className="min-h-screen flex flex-col font-sans overflow-x-hidden transition-colors duration-300 relative bg-[#07090f] text-slate-100">
      {/* Subtle top obsidian ambient radial highlight */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-0 h-[360px] z-0"
        style={{
          background:
            'radial-gradient(60% 100% at 50% 0%, rgba(99, 102, 241, 0.14) 0%, rgba(7, 9, 15, 0) 75%)',
        }}
      />
      {!isOnline && (
        <div
          role="alert"
          className="fixed top-0 left-0 right-0 z-[150] bg-amber-600 text-white px-4 py-2 text-xs font-bold flex items-center justify-between gap-3 shadow-md"
        >
          <span>Offline mode — cloud alerts cannot be sent. Use direct cellular call or SMS.</span>
          <a
            href={`tel:${unifiedNumber.replace(/[^\d+]/g, '')}`}
            className="shrink-0 bg-white text-amber-900 px-2.5 py-1 rounded-lg font-black text-[11px] hover:bg-amber-50"
          >
            Call {unifiedNumber}
          </a>
        </div>
      )}
      <AnimatePresence>
        {showAmbientMesh && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.5 }}
            className="fixed inset-0 z-0 pointer-events-none"
          >
            <PlexusBackground />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Foreground FCM Live Alert Toast */}
      <AnimatePresence>
        {foregroundBanner && (
          <motion.div
            initial={{ opacity: 0, y: -24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -24 }}
            className="fixed top-16 left-3 right-3 max-w-[560px] mx-auto z-[130] bg-slate-900 border border-indigo-500/40 text-white rounded-2xl p-3.5 shadow-2xl flex items-start gap-3 text-left"
          >
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                foregroundBanner.category === 'emergency_sos'
                  ? 'bg-rose-600 text-white'
                  : 'bg-indigo-600 text-white'
              }`}
            >
              {foregroundBanner.category === 'emergency_sos' ? (
                <ShieldAlert className="w-4.5 h-4.5" />
              ) : (
                <Bell className="w-4.5 h-4.5" />
              )}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-xs font-black leading-tight">{foregroundBanner.title}</p>
              <p className="text-[11px] text-slate-300 mt-0.5 line-clamp-2">{foregroundBanner.message}</p>
              <div className="flex items-center gap-2 mt-2">
                <button
                  type="button"
                  onClick={() => {
                    NotificationHistoryService.markAsRead(foregroundBanner.id);
                    handleNotificationNavigation(
                      foregroundBanner.actionScreen || 'home',
                      foregroundBanner.incidentId
                    );
                    setForegroundBanner(null);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-[10px] font-black cursor-pointer"
                >
                  Open Screen
                </button>
                <button
                  type="button"
                  onClick={() => setIsNotificationModalOpen(true)}
                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[10px] font-bold text-slate-200 cursor-pointer"
                >
                  Notification Center
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setForegroundBanner(null)}
              className="text-slate-400 hover:text-white p-1 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Universal Screen Header (Not drawn during active high-stakes SOS view or Circle view) */}
      {screen !== 'sos' && screen !== 'circle' && (
        <Header
          title={getHeaderTitle()}
          showBack={screen !== 'home'}
          onBack={() => setScreen('home')}
          onProfileClick={() => setScreen('account')}
          onNotificationsClick={() => setIsNotificationModalOpen(true)}
          unreadNotificationsCount={unreadNotificationsCount}
          profileName={profile.name}
          profileGender={profile.gender}
          avatar={avatar}
          isDark={true}
        />
      )}

      {/* Main Container Stage */}
      <main className="flex-1 w-full max-w-[600px] mx-auto flex flex-col justify-center">
        <AnimatePresence mode="wait">
          {screen === 'sos' ? (
            <motion.div
              key="sos-active-view"
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="absolute inset-0 z-50 overflow-hidden"
            >
              <SosView
                onCancelSos={cancelSos}
                contacts={contacts}
                viewedIncidentId={viewedIncidentId}
              />
            </motion.div>
          ) : (
            <motion.div
              key={screen}
              initial={{ opacity: 0, x: 10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -10 }}
              transition={{ duration: 0.15 }}
              className="relative flex-1 w-full"
            >
              <Suspense
                fallback={
                  <div className="flex-1 flex items-center justify-center py-24 text-xs font-mono text-slate-400">
                    Loading view…
                  </div>
                }
              >
                {renderActiveScreen()}
              </Suspense>
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      {/* Bottom navigation bar */}
      <BottomNav activeScreen={screen} setScreen={setScreen} />

      {/* Categorized Notification History, Push Setup & Dev Test Center */}
      {isNotificationModalOpen && (
        <Suspense fallback={null}>
          <NotificationCenterModal
            isOpen={isNotificationModalOpen}
            onClose={() => setIsNotificationModalOpen(false)}
            notifications={notifications}
            onNavigate={handleNotificationNavigation}
            contacts={contacts}
          />
        </Suspense>
      )}

      {/* First-run 1-screen onboarding (Name, Country, optional Email / Guest / Google) */}
      {showOnboarding && (
        <Suspense fallback={null}>
          <OnboardingModal
            onComplete={({ name }) => {
              setProfile((prev) => ({ ...prev, name }));
              setShowOnboarding(false);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
