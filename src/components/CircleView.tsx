import React, { useState, useEffect, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Phone,
  MessageSquare,
  Plus,
  Users,
  X,
  Link2,
  Share2,
  Shield,
  ShieldCheck,
  ShieldAlert,
  MoreVertical,
  ChevronLeft,
  Trash2,
  Copy,
  Check,
  Mail,
  Bell,
  PhoneCall,
  Smartphone,
  Settings,
  AlertTriangle,
} from 'lucide-react';
import { Contact } from '../types';
import ThreeDAvatar from './ThreeDAvatar';
import { SafetyCircleManager } from '../services/SafetyCircleManager';
import { NotificationManager } from '../services/NotificationManager';
import { NotificationHistoryService } from '../services/NotificationHistoryService';
import { LocationService } from '../services/LocationService';
import { SMSFallbackService } from '../services/SMSFallbackService';
import { EmailFallbackService } from '../services/EmailFallbackService';
import { FCMService } from '../services/FCMService';
import {
  COUNTRY_DIAL_CODES,
  formatForDisplay,
  isValidE164,
  normalizeToE164,
  validatePhoneNumber,
} from '../services/phoneUtils';
import { getActiveHelplines } from '../data/emergencyHelplines';
import { useFirebaseAuth } from '../contexts/FirebaseContext';
import { SurfaceCard, StatusBadge } from './ui';

interface CircleViewProps {
  contacts: Contact[];
  setContacts: React.Dispatch<React.SetStateAction<Contact[]>>;
  onBack?: () => void;
  profileName?: string;
  avatar?: any;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'G';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function getDefaultDialForRegion(): string {
  const code = getActiveHelplines().country.code;
  const match = COUNTRY_DIAL_CODES.find((c) => c.code === code);
  return match?.dial || '+91';
}

export default function CircleView({
  contacts,
  setContacts,
  onBack,
  profileName = 'User',
  avatar,
}: CircleViewProps) {
  const { user } = useFirebaseAuth();

  // Add Guardian modal state
  const [showAddModal, setShowAddModal] = useState(false);
  const [newContactName, setNewContactName] = useState('');
  const [newContactRole, setNewContactRole] = useState('Primary Guardian');
  const [newContactDialCode, setNewContactDialCode] = useState<string>(() => getDefaultDialForRegion());
  const [newContactPhone, setNewContactPhone] = useState('');
  const [newContactEmail, setNewContactEmail] = useState('');
  const [newContactConsent, setNewContactConsent] = useState(false);
  const [phoneError, setPhoneError] = useState<string | null>(null);

  // Permissions & Consent manager modal
  const [showPermissionsModal, setShowPermissionsModal] = useState(false);

  // Interactive states
  const [activeMenuId, setActiveMenuId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [isSharingLocation, setIsSharingLocation] = useState(false);

  // Native dialer handoff & multi-channel dispatch modals
  const [activeCallContact, setActiveCallContact] = useState<Contact | null>(null);
  const [activeMsgContact, setActiveMsgContact] = useState<Contact | null>(null);
  const [editablePhone, setEditablePhone] = useState('');
  const [editableEmail, setEditableEmail] = useState('');
  const [copiedMessage, setCopiedMessage] = useState(false);
  const [channelActionStatus, setChannelActionStatus] = useState<Record<string, string>>({});

  const [presetAlertTemplate, setPresetAlertTemplate] = useState(
    `ENDLIF Emergency Safety Alert: Please check in on ${profileName} right away.`
  );

  // Sync template name if profileName updates
  useEffect(() => {
    setPresetAlertTemplate(
      `ENDLIF Emergency Safety Alert: Please check in on ${profileName} right away.`
    );
  }, [profileName]);

  // Listen to circle sync events
  useEffect(() => {
    const handleCircleUpdated = (e: Event) => {
      const customEvent = e as CustomEvent<{ contacts?: Contact[]; syncedAt?: string }>;
      if (customEvent.detail?.contacts) {
        setContacts(customEvent.detail.contacts);
      } else {
        setContacts(SafetyCircleManager.getContacts());
      }
      if (customEvent.detail?.syncedAt) {
        setLastSyncedAt(customEvent.detail.syncedAt);
      }
    };

    window.addEventListener('endlif_circle_updated', handleCircleUpdated);
    return () => window.removeEventListener('endlif_circle_updated', handleCircleUpdated);
  }, [setContacts]);

  // Escape-key dismissal for all modals
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (activeCallContact) setActiveCallContact(null);
      else if (activeMsgContact) setActiveMsgContact(null);
      else if (showPermissionsModal) setShowPermissionsModal(false);
      else if (showAddModal) {
        setShowAddModal(false);
        setPhoneError(null);
      } else if (activeMenuId) {
        setActiveMenuId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeCallContact, activeMsgContact, showPermissionsModal, showAddModal, activeMenuId]);

  // Real metrics derived from local records (never fabricated)
  const alertReadyCount = useMemo(
    () => SafetyCircleManager.getEligibleEmergencyRecipients(contacts).length,
    [contacts]
  );

  const pendingConsentCount = contacts.length - alertReadyCount;

  const alertsTodayCount = useMemo(() => {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    return NotificationHistoryService.getLocalNotifications().filter((n) => {
      if (n.category !== 'emergency_sos' && n.category !== 'missed_checkin') return false;
      if (n.isTest) return false;
      return new Date(n.createdAt).getTime() >= startOfDay.getTime();
    }).length;
  }, [contacts]);

  const showToast = (text: string) => {
    setToast(text);
    setTimeout(() => {
      setToast((cur) => (cur === text ? null : cur));
    }, 3600);
  };

  const handleCreateContact = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newContactName.trim();
    if (!cleanName) return;

    const rawPhone = newContactPhone.trim();
    const validation = validatePhoneNumber(rawPhone, newContactDialCode);
    if (!validation.isValid) {
      setPhoneError(validation.error || 'Enter a valid international phone number.');
      return;
    }

    setPhoneError(null);
    const cleanEmail = newContactEmail.trim().toLowerCase() || undefined;
    const nowIso = new Date().toISOString();

    const newContact: Contact = {
      id: `guardian_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      role: newContactRole,
      status: 'Active',
      avatar: '',
      online: false,
      phone: validation.e164,
      email: cleanEmail,
      hasAppInstalled: false,
      optedIntoEmergency: newContactConsent,
      consentGiven: newContactConsent,
      consentTimestamp: newContactConsent ? nowIso : '',
      preferredChannel: 'sms',
    };

    const updated = SafetyCircleManager.addContact(newContact, newContactDialCode);
    setContacts(updated);
    setNewContactName('');
    setNewContactPhone('');
    setNewContactEmail('');
    setNewContactRole('Primary Guardian');
    setNewContactConsent(false);
    setShowAddModal(false);
    showToast(
      newContactConsent
        ? `${cleanName} added and authorized for emergency alerts.`
        : `${cleanName} added. Enable consent in Permissions before emergency alerts can reach them.`
    );
  };

  const handleToggleConsent = (contact: Contact) => {
    const next = !(contact.consentGiven === true && contact.optedIntoEmergency === true);
    const updated = SafetyCircleManager.recordConsent(contacts, contact.id, next);
    setContacts(updated);
    showToast(
      next
        ? `Emergency alerts enabled for ${contact.name}.`
        : `Emergency alerts paused for ${contact.name}.`
    );
  };

  const handleChannelChange = (contact: Contact, preferredChannel: 'fcm' | 'sms' | 'email') => {
    const updated = SafetyCircleManager.updatePermissions(contacts, contact.id, {
      preferredChannel,
    });
    setContacts(updated);
    showToast(`Preferred channel for ${contact.name} set to ${preferredChannel.toUpperCase()}.`);
  };

  const handleRemoveContact = (id: string, name: string) => {
    const updated = SafetyCircleManager.removeContact(contacts, id);
    setContacts(updated);
    setActiveMenuId(null);
    showToast(`${name} removed from your Safety Circle.`);
  };

  const handleInviteShare = async () => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://endlif.vercel.app';
    const text = `I added you as a trusted guardian in ENDLIF. Open ${origin} and sign in to receive emergency safety alerts reliably.`;
    try {
      if (navigator.share) {
        await navigator.share({ title: 'Join my ENDLIF Safety Circle', text, url: origin });
        showToast('Safety Circle invite shared.');
        return;
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        showToast('Guardian invite message copied to clipboard.');
        return;
      }
      showToast('Copy unavailable on this browser.');
    } catch {
      // User dismissed share sheet
    }
  };

  const handleShareLiveLocation = async () => {
    setIsSharingLocation(true);
    try {
      const snap = await LocationService.updateCurrentLocation();
      if (!snap || !Number.isFinite(snap.lat) || !Number.isFinite(snap.lng)) {
        showToast('Location unavailable. Allow GPS access in your browser settings.');
        return;
      }
      const mapsUrl = snap.mapsUrl || `https://www.google.com/maps?q=${snap.lat.toFixed(6)},${snap.lng.toFixed(6)}`;
      const acc = snap.accuracyMeters ? ` (±${Math.round(snap.accuracyMeters)}m)` : '';
      const text = `My current location from ENDLIF${acc}: ${mapsUrl}`;

      if (navigator.share) {
        await navigator.share({ title: 'ENDLIF Live Location', text, url: mapsUrl });
        showToast('Live GPS location shared.');
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        showToast('Live GPS link copied to clipboard.');
      } else {
        showToast(mapsUrl);
      }
    } catch {
      // User dismissed share sheet or GPS denied
    } finally {
      setIsSharingLocation(false);
    }
  };

  const executeCall = (contact: Contact) => {
    setActiveCallContact(contact);
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate([40, 30, 40]);
    }
    if (contact.phone) {
      NotificationManager.initiateEmergencyCall(contact);
    }
  };

  const openEmergencyChannelsModal = (contact: Contact) => {
    setActiveMsgContact(contact);
    setEditablePhone(contact.phone || '');
    setEditableEmail(contact.email || '');
    setCopiedMessage(false);
    setChannelActionStatus({});
  };

  const handleSendFCM = async () => {
    if (!activeMsgContact) return;
    if (activeMsgContact.consentGiven !== true || activeMsgContact.optedIntoEmergency !== true) {
      setChannelActionStatus((prev) => ({
        ...prev,
        fcm: 'Blocked: enable emergency consent for this guardian in Permissions first.',
      }));
      return;
    }
    setChannelActionStatus((prev) => ({ ...prev, fcm: 'Sending FCM HTTP v1 push...' }));
    const result = await FCMService.sendNotification({
      token: activeMsgContact.fcmToken,
      contactEmail: editableEmail.trim() || activeMsgContact.email,
      memberUid: activeMsgContact.memberUid,
      title: 'ENDLIF Emergency Safety Alert',
      body: presetAlertTemplate,
      data: {
        type: 'DAILY_CHECKIN_EXPIRED',
        category: 'emergency_sos',
        actionScreen: 'sos',
        contactId: activeMsgContact.id,
        senderName: profileName,
      },
    });

    if (result.success) {
      setChannelActionStatus((prev) => ({
        ...prev,
        fcm: result.detail || 'Queued via FCM HTTP v1.',
      }));
      showToast(`FCM push queued for ${activeMsgContact.name}.`);
    } else {
      setChannelActionStatus((prev) => ({ ...prev, fcm: `Failed: ${result.error}` }));
    }
  };

  const handleSendSmsFallback = async () => {
    if (!activeMsgContact) return;
    const normalized = normalizeToE164(editablePhone);
    if (!normalized) {
      setChannelActionStatus((prev) => ({
        ...prev,
        sms: 'Enter a valid E.164 phone number first.',
      }));
      return;
    }
    setChannelActionStatus((prev) => ({ ...prev, sms: 'Opening device SMS app...' }));
    const updatedContact = { ...activeMsgContact, phone: normalized };
    SMSFallbackService.triggerDeviceSms(updatedContact, presetAlertTemplate);
    setChannelActionStatus((prev) => ({ ...prev, sms: 'Device SMS client opened.' }));
  };

  const handleSendEmailFallback = async () => {
    if (!activeMsgContact) return;
    const emailToUse = editableEmail.trim() || activeMsgContact.email;
    if (!emailToUse) {
      setChannelActionStatus((prev) => ({
        ...prev,
        email: 'Enter an email address first.',
      }));
      return;
    }

    setChannelActionStatus((prev) => ({ ...prev, email: 'Sending email alert...' }));
    const updatedContact = { ...activeMsgContact, email: emailToUse };
    const result = await EmailFallbackService.sendEmail(
      updatedContact,
      `URGENT: ENDLIF Safety Alert for ${profileName}`,
      presetAlertTemplate
    );

    if (result.success) {
      setChannelActionStatus((prev) => ({
        ...prev,
        email: result.isSimulation ? 'Simulation email logged.' : 'Email request accepted.',
      }));
    } else {
      setChannelActionStatus((prev) => ({
        ...prev,
        email: result.error || 'Email gateway unavailable — use your mail app directly.',
      }));
    }
  };

  const handleCopyAlertMessage = async () => {
    try {
      await navigator.clipboard?.writeText(presetAlertTemplate);
      setCopiedMessage(true);
      showToast('Emergency alert text copied.');
      setTimeout(() => setCopiedMessage(false), 2200);
    } catch {
      showToast('Could not access clipboard.');
    }
  };

  return (
    <div className="font-sans min-h-screen bg-[#07090f] text-slate-100 pb-28 antialiased relative">
      {/* Header */}
      <header className="sticky top-0 z-40 glass-obsidian px-5 py-4 flex items-center justify-between border-b border-slate-800/80 max-w-[600px] mx-auto w-full">
        <div className="flex items-center gap-3.5">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to Home"
            className="flex items-center justify-center w-10 h-10 rounded-xl bg-[#131a2a] border border-slate-800 text-slate-200 hover:bg-[#1a2337] active:scale-95 transition-all cursor-pointer"
          >
            <ChevronLeft className="w-5 h-5 stroke-[2.5]" />
          </button>
          <div className="text-left">
            <h1 className="text-xl font-black text-slate-50 tracking-tight leading-tight">
              Safety Circle
            </h1>
            <p className="text-[10px] text-indigo-300 font-bold tracking-wider uppercase mt-0.5">
              Trusted guardians &amp; consent
            </p>
          </div>
        </div>

        <div className="flex items-center">
          {avatar ? (
            <div className="w-10 h-10 flex items-center justify-center">
              <ThreeDAvatar config={avatar} size="sm" interactive={false} />
            </div>
          ) : (
            <div className="w-10 h-10 rounded-full border border-indigo-500/30 bg-indigo-500/15 text-indigo-200 flex items-center justify-center text-xs font-black">
              {getInitials(profileName)}
            </div>
          )}
        </div>
      </header>

      <div className="max-w-[600px] mx-auto px-5 py-5 space-y-6">
        {/* Toast */}
        <AnimatePresence>
          {toast && (
            <motion.div
              initial={{ opacity: 0, y: -16, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -10, scale: 0.96 }}
              role="status"
              className="fixed top-20 left-4 right-4 max-w-[560px] mx-auto z-50 bg-[#131a2a] border border-indigo-500/40 text-slate-100 p-3.5 rounded-2xl flex items-center gap-3 shadow-2xl text-xs font-bold"
            >
              <ShieldCheck className="w-4 h-4 text-indigo-400 shrink-0" />
              <span className="flex-1 text-left leading-snug">{toast}</span>
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={() => setToast(null)}
                className="text-slate-400 hover:text-slate-100 cursor-pointer p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Summary Card */}
        <SurfaceCard className="p-5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="flex -space-x-2.5 shrink-0">
              {contacts.slice(0, 4).map((c) => (
                <div
                  key={c.id}
                  className="w-10 h-10 rounded-full border-2 border-[#0f1624] bg-indigo-500/20 text-indigo-200 flex items-center justify-center text-xs font-black"
                  title={c.name}
                >
                  {getInitials(c.name)}
                </div>
              ))}
              {contacts.length === 0 && (
                <div className="w-10 h-10 rounded-full bg-slate-800 border-2 border-[#0f1624] flex items-center justify-center text-slate-400">
                  <Users className="w-4 h-4" />
                </div>
              )}
            </div>

            <div className="min-w-0 text-left space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="font-black text-[15px] text-slate-50 leading-tight">
                  {contacts.length} {contacts.length === 1 ? 'Guardian' : 'Guardians'}
                </h2>
                <StatusBadge tone={alertReadyCount > 0 ? 'safe' : 'warning'}>
                  {alertReadyCount} Alert-Ready
                </StatusBadge>
              </div>
              <p className="text-[10.5px] font-mono text-slate-400 truncate">
                {user
                  ? lastSyncedAt
                    ? `Synced ${new Date(lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                    : 'Cloud sync enabled'
                  : 'Local only — sign in to sync'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="shrink-0 bg-indigo-600 hover:bg-indigo-500 text-white px-4 py-2.5 rounded-xl text-xs font-black transition-all active:scale-95 cursor-pointer flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add</span>
          </button>
        </SurfaceCard>

        {/* Quick Security Actions */}
        <section aria-label="Quick security actions" className="grid grid-cols-4 gap-2.5">
          {[
            {
              id: 'add',
              label: 'Add',
              icon: <Plus className="w-4.5 h-4.5 text-indigo-400" />,
              onClick: () => setShowAddModal(true),
            },
            {
              id: 'invite',
              label: 'Invite',
              icon: <Link2 className="w-4.5 h-4.5 text-emerald-400" />,
              onClick: handleInviteShare,
            },
            {
              id: 'share',
              label: isSharingLocation ? 'Locating…' : 'Share GPS',
              icon: <Share2 className="w-4.5 h-4.5 text-sky-400" />,
              onClick: handleShareLiveLocation,
            },
            {
              id: 'permissions',
              label: 'Permissions',
              icon: <Settings className="w-4.5 h-4.5 text-amber-400" />,
              onClick: () => setShowPermissionsModal(true),
            },
          ].map((action) => (
            <button
              key={action.id}
              type="button"
              disabled={action.id === 'share' && isSharingLocation}
              onClick={action.onClick}
              className="bg-[#0f1624] border border-slate-800 hover:border-slate-700 hover:bg-[#131a2a] transition-all rounded-2xl p-3 flex flex-col items-center justify-center gap-2 cursor-pointer active:scale-95 disabled:opacity-60"
            >
              <div className="w-10 h-10 rounded-xl bg-[#07090f] border border-slate-800 flex items-center justify-center">
                {action.icon}
              </div>
              <span className="text-[10px] font-black text-slate-300 tracking-wide uppercase">
                {action.label}
              </span>
            </button>
          ))}
        </section>

        {/* Pending Consent Banner */}
        {pendingConsentCount > 0 && (
          <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-3.5 flex items-center justify-between gap-3 text-left">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <p className="text-xs text-amber-100 leading-snug">
                <strong>{pendingConsentCount}</strong>{' '}
                {pendingConsentCount === 1 ? 'guardian is' : 'guardians are'} awaiting explicit
                consent and will not receive automated SOS alerts yet.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowPermissionsModal(true)}
              className="shrink-0 text-[10px] font-black uppercase tracking-wider px-2.5 py-1.5 rounded-lg bg-amber-500/20 text-amber-200 hover:bg-amber-500/30 cursor-pointer"
            >
              Review
            </button>
          </div>
        )}

        {/* Guardians List */}
        <section className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-[11px] font-black text-slate-400 tracking-wider uppercase">
              Circle Members ({contacts.length})
            </h2>
            <span className="text-[10px] font-mono text-slate-500">
              {alertReadyCount}/{contacts.length} consented
            </span>
          </div>

          {contacts.length === 0 ? (
            <SurfaceCard className="p-8 text-center border-dashed border-slate-800 space-y-2.5">
              <Users className="w-9 h-9 text-slate-600 mx-auto" />
              <p className="text-sm font-black text-slate-200">No guardians added yet</p>
              <p className="text-xs text-slate-400 max-w-xs mx-auto leading-relaxed">
                Add trusted family or friends with their E.164 phone number and explicit consent so
                SOS and missed check-in alerts can reach them.
              </p>
              <button
                type="button"
                onClick={() => setShowAddModal(true)}
                className="mt-2 inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-black cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Add First Guardian
              </button>
            </SurfaceCard>
          ) : (
            <div className="space-y-3">
              {contacts.map((contact) => {
                const isMenuOpen = activeMenuId === contact.id;
                const isAuthorized =
                  contact.consentGiven === true && contact.optedIntoEmergency === true;

                return (
                  <SurfaceCard
                    key={contact.id}
                    className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 relative"
                  >
                    <div className="flex items-start gap-3.5 min-w-0">
                      <div className="relative shrink-0">
                        <div className="w-12 h-12 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-200 flex items-center justify-center font-black text-sm">
                          {getInitials(contact.name)}
                        </div>
                        <span
                          className={`absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full border-2 border-[#0f1624] ${
                            isAuthorized ? 'bg-emerald-500' : 'bg-amber-500'
                          }`}
                          title={isAuthorized ? 'Alert-ready (consented)' : 'Pending consent'}
                        />
                      </div>

                      <div className="min-w-0 space-y-1 text-left">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-black text-[15px] text-slate-50 truncate">
                            {contact.name}
                          </span>
                          <span className="text-[10px] bg-indigo-500/15 text-indigo-300 border border-indigo-500/25 font-bold px-2 py-0.5 rounded-full">
                            {contact.role || 'Guardian'}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 flex-wrap text-[11px] font-mono text-slate-400">
                          {contact.phone ? (
                            <span>{formatForDisplay(contact.phone)}</span>
                          ) : (
                            <span className="text-slate-500">No phone saved</span>
                          )}
                          {contact.email && (
                            <>
                              <span className="text-slate-700">•</span>
                              <span className="truncate max-w-[180px]">{contact.email}</span>
                            </>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                          <StatusBadge tone={isAuthorized ? 'safe' : 'warning'}>
                            {isAuthorized ? 'Consented' : 'Pending Consent'}
                          </StatusBadge>
                          <span className="text-[9.5px] font-mono uppercase px-2 py-0.5 rounded-md bg-slate-800/80 border border-slate-700/70 text-slate-300">
                            Pref: {(contact.preferredChannel || 'sms').toUpperCase()}
                          </span>
                          {contact.hasAppInstalled && (
                            <span className="text-[9.5px] font-mono uppercase px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/25 text-emerald-300">
                              Push Ready
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex items-center justify-end gap-1.5 self-end sm:self-center relative shrink-0">
                      <button
                        type="button"
                        onClick={() => executeCall(contact)}
                        disabled={!contact.phone}
                        aria-label={`Call ${contact.name}`}
                        className="w-10 h-10 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 transition-all flex items-center justify-center cursor-pointer active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed"
                        title="Native cellular call"
                      >
                        <Phone className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openEmergencyChannelsModal(contact)}
                        aria-label={`Alert options for ${contact.name}`}
                        className="w-10 h-10 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/30 text-indigo-300 transition-all flex items-center justify-center cursor-pointer active:scale-95"
                        title="Multi-channel alert dispatch"
                      >
                        <Bell className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        aria-label={`More options for ${contact.name}`}
                        onClick={() => setActiveMenuId(isMenuOpen ? null : contact.id)}
                        className="w-9 h-9 rounded-xl hover:bg-slate-800 text-slate-400 hover:text-slate-100 transition-colors flex items-center justify-center cursor-pointer"
                      >
                        <MoreVertical className="w-4 h-4" />
                      </button>

                      <AnimatePresence>
                        {isMenuOpen && (
                          <>
                            <div
                              className="fixed inset-0 z-40"
                              onClick={() => setActiveMenuId(null)}
                            />
                            <motion.div
                              initial={{ scale: 0.95, opacity: 0, y: 4 }}
                              animate={{ scale: 1, opacity: 1, y: 0 }}
                              exit={{ scale: 0.95, opacity: 0, y: 4 }}
                              className="absolute right-0 top-11 bg-[#131a2a] border border-slate-700 rounded-2xl p-1.5 w-52 shadow-2xl z-50 text-left space-y-1"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  handleToggleConsent(contact);
                                  setActiveMenuId(null);
                                }}
                                className="w-full flex items-center gap-2 text-slate-200 hover:bg-slate-800 font-bold text-xs p-2.5 rounded-xl cursor-pointer transition-colors"
                              >
                                {isAuthorized ? (
                                  <ShieldAlert className="w-4 h-4 text-amber-400" />
                                ) : (
                                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                                )}
                                {isAuthorized ? 'Pause Emergency Alerts' : 'Authorize Emergency Alerts'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveMenuId(null);
                                  setShowPermissionsModal(true);
                                }}
                                className="w-full flex items-center gap-2 text-slate-200 hover:bg-slate-800 font-bold text-xs p-2.5 rounded-xl cursor-pointer transition-colors"
                              >
                                <Settings className="w-4 h-4 text-indigo-400" />
                                Manage Permissions
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRemoveContact(contact.id, contact.name)}
                                className="w-full flex items-center gap-2 text-rose-400 hover:bg-rose-500/15 font-bold text-xs p-2.5 rounded-xl cursor-pointer transition-colors"
                              >
                                <Trash2 className="w-4 h-4" />
                                Remove Guardian
                              </button>
                            </motion.div>
                          </>
                        )}
                      </AnimatePresence>
                    </div>
                  </SurfaceCard>
                );
              })}
            </div>
          )}
        </section>

        {/* Honest Metrics */}
        <section className="grid grid-cols-2 gap-3.5">
          <SurfaceCard className="p-4 flex flex-col justify-between h-28 text-left">
            <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">
              Alerts Today
            </span>
            <span className="text-3xl font-black font-mono tabular-nums text-slate-50 leading-none">
              {alertsTodayCount}
            </span>
            <span className="text-[10px] text-slate-500 font-medium">
              Live SOS &amp; missed check-ins
            </span>
          </SurfaceCard>

          <SurfaceCard className="p-4 flex flex-col justify-between h-28 text-left">
            <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">
              Alert-Ready
            </span>
            <span className="text-3xl font-black font-mono tabular-nums text-emerald-400 leading-none">
              {alertReadyCount}
            </span>
            <span className="text-[10px] text-slate-500 font-medium">
              Consented &amp; opted-in
            </span>
          </SurfaceCard>
        </section>
      </div>

      {/* Native Dialer Handoff Overlay */}
      <AnimatePresence>
        {activeCallContact && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="dialer-handoff-title"
            className="fixed inset-0 bg-[#07090f]/95 backdrop-blur-md z-50 flex flex-col items-center justify-center p-8 text-center text-slate-100"
          >
            <div className="w-20 h-20 rounded-full bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center mb-6">
              <Phone className="w-9 h-9 text-emerald-400" />
            </div>
            <h3 id="dialer-handoff-title" className="text-2xl font-black tracking-tight">
              {activeCallContact.name}
            </h3>
            <p className="text-sm text-slate-300 font-mono tracking-wider mt-1">
              {activeCallContact.phone ? formatForDisplay(activeCallContact.phone) : 'No phone saved'}
            </p>
            <p className="text-xs text-slate-400 max-w-xs mt-3 leading-relaxed">
              Calls are placed directly through your device&apos;s cellular phone app. If the dialer
              did not open, tap Call Now below.
            </p>
            <div className="flex flex-col gap-3 w-full max-w-xs mt-8">
              {activeCallContact.phone && (
                <a
                  href={`tel:${activeCallContact.phone.replace(/[^\d+]/g, '')}`}
                  className="w-full py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-sm flex items-center justify-center gap-2"
                >
                  <Phone className="w-4 h-4" /> Call Now
                </a>
              )}
              <button
                type="button"
                onClick={() => setActiveCallContact(null)}
                className="w-full py-3.5 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-100 font-bold text-sm cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </AnimatePresence>

      {/* Multi-Channel Dispatch Modal */}
      <AnimatePresence>
        {activeMsgContact && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="dispatch-modal-title"
            className="fixed inset-0 bg-slate-950/80 backdrop-blur-md z-50 flex items-center justify-center p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) setActiveMsgContact(null);
            }}
          >
            <motion.div
              initial={{ scale: 0.96, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.96, opacity: 0 }}
              className="bg-[#0d121d] rounded-[24px] border border-slate-800 p-5 max-w-md w-full shadow-2xl text-left space-y-4 max-h-[90vh] overflow-y-auto"
            >
              <div className="flex justify-between items-center border-b border-slate-800 pb-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-300">
                    <Shield className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 id="dispatch-modal-title" className="font-black text-slate-50 text-[15px] leading-tight">
                      Alert Dispatch Console
                    </h4>
                    <p className="text-[10.5px] text-slate-400 font-mono">
                      {activeMsgContact.name} • {activeMsgContact.role}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="Close dispatch console"
                  onClick={() => setActiveMsgContact(null)}
                  className="text-slate-400 hover:text-slate-100 p-1 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label className="text-[9.5px] font-black text-slate-400 uppercase tracking-widest block font-mono">
                    Phone (E.164)
                  </label>
                  <input
                    type="tel"
                    value={editablePhone}
                    onChange={(e) => setEditablePhone(e.target.value)}
                    placeholder="+919876543210"
                    className="w-full px-3 py-2 bg-[#131a2a] border border-slate-700 font-mono focus:border-indigo-500 rounded-xl text-xs font-bold text-slate-100 outline-none"
                  />
                  <p className="text-[9px] text-slate-500 font-mono">
                    {editablePhone && isValidE164(editablePhone)
                      ? 'Valid E.164'
                      : 'Format: +[country][number]'}
                  </p>
                </div>

                <div className="space-y-1">
                  <label className="text-[9.5px] font-black text-slate-400 uppercase tracking-widest block font-mono">
                    Email Address
                  </label>
                  <input
                    type="email"
                    value={editableEmail}
                    onChange={(e) => setEditableEmail(e.target.value)}
                    placeholder="guardian@example.com"
                    className="w-full px-3 py-2 bg-[#131a2a] border border-slate-700 font-mono focus:border-indigo-500 rounded-xl text-xs font-bold text-slate-100 outline-none"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="text-[9.5px] font-black text-slate-400 uppercase tracking-widest block font-mono">
                    Alert Message
                  </label>
                  <button
                    type="button"
                    onClick={handleCopyAlertMessage}
                    className="text-[10px] text-indigo-400 hover:text-indigo-300 font-bold flex items-center gap-1 cursor-pointer"
                  >
                    {copiedMessage ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedMessage ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <textarea
                  value={presetAlertTemplate}
                  onChange={(e) => setPresetAlertTemplate(e.target.value)}
                  className="w-full h-20 p-2.5 bg-[#131a2a] border border-slate-700 font-mono focus:border-indigo-500 rounded-xl text-xs text-slate-200 outline-none resize-none leading-relaxed"
                />
              </div>

              <div className="space-y-2 pt-1">
                <span className="text-[9.5px] font-black text-slate-400 uppercase tracking-widest block font-mono">
                  Channels
                </span>

                <div className="bg-[#111827] p-3 rounded-xl border border-slate-800 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-bold text-slate-100">
                      <Smartphone className="w-4 h-4 text-emerald-400" />
                      <span>1. FCM Push Notification</span>
                    </div>
                    <button
                      type="button"
                      onClick={handleSendFCM}
                      className="bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-black px-3 py-1.5 rounded-lg cursor-pointer"
                    >
                      Send Push
                    </button>
                  </div>
                  {channelActionStatus.fcm && (
                    <p className="text-[10px] font-mono text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 p-2 rounded-lg">
                      {channelActionStatus.fcm}
                    </p>
                  )}
                </div>

                <div className="bg-[#111827] p-3 rounded-xl border border-slate-800 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-bold text-slate-100">
                      <MessageSquare className="w-4 h-4 text-sky-400" />
                      <span>2. Device SMS Client</span>
                    </div>
                    <button
                      type="button"
                      onClick={handleSendSmsFallback}
                      className="bg-sky-600 hover:bg-sky-500 text-white text-[10px] font-black px-3 py-1.5 rounded-lg cursor-pointer"
                    >
                      Open SMS
                    </button>
                  </div>
                  {channelActionStatus.sms && (
                    <p className="text-[10px] font-mono text-sky-300 bg-sky-500/10 border border-sky-500/20 p-2 rounded-lg">
                      {channelActionStatus.sms}
                    </p>
                  )}
                </div>

                <div className="bg-[#111827] p-3 rounded-xl border border-slate-800 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-bold text-slate-100">
                      <Mail className="w-4 h-4 text-indigo-400" />
                      <span>3. Email Fallback</span>
                    </div>
                    <button
                      type="button"
                      onClick={handleSendEmailFallback}
                      className="bg-indigo-600 hover:bg-indigo-500 text-white text-[10px] font-black px-3 py-1.5 rounded-lg cursor-pointer"
                    >
                      Send Email
                    </button>
                  </div>
                  {channelActionStatus.email && (
                    <p className="text-[10px] font-mono text-indigo-200 bg-indigo-500/10 border border-indigo-500/20 p-2 rounded-lg">
                      {channelActionStatus.email}
                    </p>
                  )}
                </div>

                <div className="bg-[#111827] p-3 rounded-xl border border-slate-800 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-100">
                    <PhoneCall className="w-4 h-4 text-rose-400" />
                    <span>4. Direct Cellular Call</span>
                  </div>
                  <button
                    type="button"
                    disabled={!editablePhone}
                    onClick={() => executeCall({ ...activeMsgContact, phone: normalizeToE164(editablePhone) })}
                    className="bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-black px-3 py-1.5 rounded-lg cursor-pointer disabled:opacity-40"
                  >
                    Dial Now
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Permissions & Consent Manager Modal */}
      <AnimatePresence>
        {showPermissionsModal && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="permissions-modal-title"
            className="fixed inset-0 bg-slate-950/80 backdrop-blur-md z-50 flex items-center justify-center p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) setShowPermissionsModal(false);
            }}
          >
            <motion.div
              initial={{ scale: 0.96, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.96, opacity: 0 }}
              className="bg-[#0d121d] border border-slate-800 rounded-[24px] p-5 max-w-md w-full shadow-2xl text-left space-y-4 max-h-[85vh] overflow-y-auto"
            >
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div>
                  <h3 id="permissions-modal-title" className="text-base font-black text-slate-50">
                    Guardian Permissions
                  </h3>
                  <p className="text-[10.5px] text-slate-400">
                    Control who receives emergency SOS alerts and preferred fallback channel.
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Close permissions manager"
                  onClick={() => setShowPermissionsModal(false)}
                  className="text-slate-400 hover:text-slate-100 p-1 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {contacts.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-6">
                  Add a guardian first to manage permissions.
                </p>
              ) : (
                <div className="space-y-3">
                  {contacts.map((c) => {
                    const isAuthorized = c.consentGiven === true && c.optedIntoEmergency === true;
                    return (
                      <div
                        key={c.id}
                        className="bg-[#111827] border border-slate-800 rounded-2xl p-3.5 space-y-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-black text-slate-100 truncate">{c.name}</p>
                            <p className="text-[10px] font-mono text-slate-400 truncate">
                              {c.phone ? formatForDisplay(c.phone) : c.email || 'No contact info'}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleToggleConsent(c)}
                            aria-pressed={isAuthorized}
                            className={`px-3 py-1.5 rounded-xl text-[10px] font-black cursor-pointer transition-colors ${
                              isAuthorized
                                ? 'bg-emerald-500/20 border border-emerald-500/40 text-emerald-300'
                                : 'bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700'
                            }`}
                          >
                            {isAuthorized ? 'Alerts ON' : 'Alerts OFF'}
                          </button>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px] text-slate-500 font-mono mr-1">Channel:</span>
                          {(['fcm', 'sms', 'email'] as const).map((ch) => (
                            <button
                              key={ch}
                              type="button"
                              onClick={() => handleChannelChange(c, ch)}
                              className={`px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase cursor-pointer border ${
                                (c.preferredChannel || 'sms') === ch
                                  ? 'bg-indigo-600 border-indigo-500 text-white'
                                  : 'bg-[#07090f] border-slate-800 text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              {ch}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Add Guardian Modal */}
      <AnimatePresence>
        {showAddModal && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-guardian-title"
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setShowAddModal(false);
                setPhoneError(null);
              }
            }}
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-[#0d121d] border border-slate-800 max-w-sm w-full p-5 rounded-[24px] shadow-2xl text-left"
            >
              <div className="flex justify-between items-center mb-4">
                <h3 id="add-guardian-title" className="text-lg font-black flex items-center gap-2 text-slate-50">
                  <Users className="w-5 h-5 text-indigo-400" /> Add Guardian
                </h3>
                <button
                  type="button"
                  aria-label="Close add guardian modal"
                  onClick={() => {
                    setShowAddModal(false);
                    setPhoneError(null);
                  }}
                  className="text-slate-400 hover:text-slate-100 cursor-pointer p-1"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleCreateContact} className="space-y-3.5">
                <div>
                  <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Priya Sharma"
                    value={newContactName}
                    onChange={(e) => setNewContactName(e.target.value)}
                    className="w-full bg-[#131a2a] border border-slate-700 focus:border-indigo-500 rounded-xl px-3.5 py-2.5 outline-none text-slate-100 text-xs font-bold"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5">
                    Phone Number (E.164)
                  </label>
                  <div className="flex gap-2">
                    <select
                      aria-label="Country dial code"
                      value={newContactDialCode}
                      onChange={(e) => setNewContactDialCode(e.target.value)}
                      className="w-28 bg-[#131a2a] border border-slate-700 focus:border-indigo-500 rounded-xl px-2 py-2.5 outline-none text-slate-100 font-mono text-xs font-bold cursor-pointer"
                    >
                      {COUNTRY_DIAL_CODES.map((c) => (
                        <option key={c.code} value={c.dial}>
                          {c.code} {c.dial}
                        </option>
                      ))}
                    </select>
                    <input
                      type="tel"
                      required
                      placeholder="9876543210"
                      value={newContactPhone}
                      onChange={(e) => {
                        setNewContactPhone(e.target.value);
                        if (phoneError) setPhoneError(null);
                      }}
                      className="flex-1 min-w-0 bg-[#131a2a] border border-slate-700 focus:border-indigo-500 rounded-xl px-3.5 py-2.5 outline-none text-slate-100 font-mono text-xs font-bold"
                    />
                  </div>
                  {phoneError ? (
                    <p className="text-[10px] text-rose-400 font-bold mt-1 font-mono">{phoneError}</p>
                  ) : (
                    <p className="text-[9.5px] text-slate-500 font-mono mt-1">
                      Preview: {normalizeToE164(newContactPhone, newContactDialCode) || `${newContactDialCode}…`}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5">
                    Email (Optional — for push/email fallback)
                  </label>
                  <input
                    type="email"
                    placeholder="guardian@example.com"
                    value={newContactEmail}
                    onChange={(e) => setNewContactEmail(e.target.value)}
                    className="w-full bg-[#131a2a] border border-slate-700 focus:border-indigo-500 rounded-xl px-3.5 py-2.5 outline-none text-slate-100 font-mono text-xs font-bold"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5">
                    Relationship Role
                  </label>
                  <select
                    value={newContactRole}
                    onChange={(e) => setNewContactRole(e.target.value)}
                    className="w-full bg-[#131a2a] border border-slate-700 focus:border-indigo-500 rounded-xl px-3.5 py-2.5 outline-none text-slate-100 text-xs font-bold cursor-pointer"
                  >
                    <option value="Primary Guardian">Primary Guardian</option>
                    <option value="Secondary Guardian">Secondary Guardian</option>
                    <option value="Family Contact">Family Contact</option>
                    <option value="Trusted Friend">Trusted Friend</option>
                    <option value="Local Neighbor">Local Neighbor</option>
                  </select>
                </div>

                <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#111827] border border-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newContactConsent}
                    onChange={(e) => setNewContactConsent(e.target.checked)}
                    className="mt-0.5 accent-indigo-500 w-4 h-4 shrink-0"
                  />
                  <span className="text-[11px] text-slate-300 leading-snug">
                    This guardian has explicitly agreed to receive my emergency SOS and missed
                    check-in alerts.
                  </span>
                </label>

                <button
                  type="submit"
                  className="w-full py-3 bg-indigo-600 hover:bg-indigo-500 text-white font-black rounded-xl active:scale-95 transition-all cursor-pointer text-xs uppercase tracking-wider"
                >
                  Save Guardian
                </button>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
