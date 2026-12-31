import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  Radio, 
  Phone, 
  Volume2, 
  VolumeX, 
  HeartPulse, 
  Terminal, 
  BrainCircuit, 
  MapPin, 
  Copy, 
  ExternalLink, 
  CheckCircle2, 
  Clock, 
  AlertCircle, 
  RefreshCw, 
  MessageSquare, 
  Send, 
  Share2, 
  UserCheck, 
  X,
  ShieldAlert,
  Loader2
} from 'lucide-react';
import { Contact, SosIncident, SosContactNotification, SosNotificationDeliveryStatus } from '../types';
import { SosService } from '../services/SosService';
import { LocationService, LocationSnapshot } from '../services/LocationService';
import { SecureStorage } from '../utils/security';

import { useFirebaseAuth } from '../contexts/FirebaseContext';

interface SosViewProps {
  onCancelSos: () => void;
  contacts?: Contact[];
  viewedIncidentId?: string | null;
}

export default function SosView({ onCancelSos, contacts = [], viewedIncidentId = null }: SosViewProps) {
  const { user, signInWithGoogle } = useFirebaseAuth();
  const isRecipientMode = Boolean(viewedIncidentId);

  // Incident State
  const [incident, setIncident] = useState<SosIncident | null>(() =>
    viewedIncidentId ? null : SosService.getCachedIncident()
  );
  const [incidentId, setIncidentId] = useState<string>(
    viewedIncidentId || incident?.id || 'GENERATING-INCIDENT-ID'
  );
  const [isActivating, setIsActivating] = useState<boolean>(viewedIncidentId ? true : !incident);
  const [activationError, setActivationError] = useState<string | null>(null);

  // GPS & Live Location Stream State
  const [gpsStatus, setGpsStatus] = useState<'ACQUIRING' | 'STREAMING' | 'UNAVAILABLE'>('ACQUIRING');
  const [currentLocation, setCurrentLocation] = useState<{
    latitude: number;
    longitude: number;
    accuracy?: number;
    mapsUrl: string;
    lastUpdated: string;
  } | null>(incident?.currentLocation ? {
    latitude: incident.currentLocation.latitude,
    longitude: incident.currentLocation.longitude,
    accuracy: incident.currentLocation.accuracy,
    mapsUrl: incident.currentLocation.mapsUrl,
    lastUpdated: incident.currentLocation.timestamp
  } : null);
  const [locationUpdatesCount, setLocationUpdatesCount] = useState<number>(incident?.locationHistory?.length || 0);
  const liveWatchIdRef = useRef<number | null>(null);

  // Notifications state
  const [notifications, setNotifications] = useState<SosContactNotification[]>(incident?.notifications || []);
  const [retryingContactId, setRetryingContactId] = useState<string | null>(null);
  const [showTrustedModal, setShowTrustedModal] = useState<boolean>(false);
  const [copiedLink, setCopiedLink] = useState<boolean>(false);

  // Hold-to-Cancel state
  const [cancelHoldProgress, setCancelHoldProgress] = useState(0);
  const [isHolding, setIsHolding] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const holdTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const fadeTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    return () => {
      if (holdTimerRef.current) clearInterval(holdTimerRef.current);
      if (fadeTimerRef.current) clearInterval(fadeTimerRef.current);
    };
  }, []);

  // Soundwave & Voice
  const [pulseBeats, setPulseBeats] = useState<number[]>([14, 22, 10, 26, 18, 8, 24]);
  const [isAchyutaMuted, setIsAchyutaMuted] = useState(false);
  const [emergencyLogs, setEmergencyLogs] = useState<string[]>([]);

  // Safety Circle contacts (never invent fake contacts)
  const validContacts = contacts && contacts.length > 0 ? contacts : [];

  const addLog = (text: string) => {
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    setEmergencyLogs(prev => [`[${time}] ${text}`, ...prev.slice(0, 40)]);
  };

  // Voice Guidance on Emergency SOS Trigger (owner mode only)
  useEffect(() => {
    if (isRecipientMode) return;
    if (window.speechSynthesis && !isAchyutaMuted) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance("Emergency SOS active. Your real-time GPS location and distress beacon are being broadcasted to your Safety Circle. Remain calm and stay in well-lit public surroundings.");
      utter.rate = 1.0;
      utter.pitch = 1.0;
      window.speechSynthesis.speak(utter);
    }
    return () => {
      if (window.speechSynthesis) window.speechSynthesis.cancel();
    };
  }, [isAchyutaMuted, isRecipientMode]);

  // Audio waveform ticker
  useEffect(() => {
    const waveTicker = setInterval(() => {
      setPulseBeats(Array.from({ length: 9 }, () => Math.floor(Math.random() * 24) + 6));
    }, 250);
    return () => clearInterval(waveTicker);
  }, []);

  // Recipient Mode: Load & poll authorized shared SOS incident without triggering a new SOS
  useEffect(() => {
    if (!isRecipientMode || !viewedIncidentId) return;
    let isMounted = true;

    async function loadSharedIncident() {
      const { incident: fetched, error } = await SosService.fetchIncident(viewedIncidentId!);
      if (!isMounted) return;
      if (fetched) {
        setIncident(fetched);
        setIncidentId(fetched.id);
        setNotifications(fetched.notifications || []);
        const loc = fetched.currentLocation || fetched.initialLocation;
        if (loc) {
          setCurrentLocation({
            latitude: loc.latitude,
            longitude: loc.longitude,
            accuracy: loc.accuracy,
            mapsUrl: loc.mapsUrl,
            lastUpdated: loc.timestamp,
          });
          setGpsStatus(fetched.status === 'active' ? 'STREAMING' : 'UNAVAILABLE');
        }
        setLocationUpdatesCount(fetched.locationHistory?.length || 1);
        setActivationError(null);
      } else {
        setActivationError(error || 'Unable to load emergency incident.');
      }
      setIsActivating(false);
    }

    loadSharedIncident();
    const poll = setInterval(loadSharedIncident, 6000);
    return () => {
      isMounted = false;
      clearInterval(poll);
    };
  }, [isRecipientMode, viewedIncidentId, user]);

  // Owner Mode: Primary SOS Activation & Live GPS Streaming
  useEffect(() => {
    if (isRecipientMode) return;
    let isMounted = true;

    async function initEmergencySos() {
      addLog("Initializing Emergency SOS Protocol. Acquiring high-accuracy GPS fix...");

      // 1. Retrieve user profile
      let userName = user?.displayName || 'ENDLIF User';
      const profileStr = SecureStorage.getItem('endlif_user_profile');
      if (profileStr) {
        try {
          const parsed = JSON.parse(profileStr);
          if (parsed?.name) userName = parsed.name;
        } catch (e) {
          console.error(e);
        }
      }

      // 2. Resolve real GPS fix (never invent fallback coordinates)
      let realCoords: { lat: number; lng: number; accuracy: number; mapsUrl: string } | null = null;

      try {
        const snapshot = await LocationService.updateCurrentLocation();
        if (
          snapshot &&
          typeof snapshot.lat === 'number' &&
          typeof snapshot.lng === 'number' &&
          Number.isFinite(snapshot.lat) &&
          Number.isFinite(snapshot.lng)
        ) {
          const accuracy = Math.round(snapshot.accuracyMeters || 0);
          const mapsUrl = `https://www.google.com/maps?q=${snapshot.lat.toFixed(6)},${snapshot.lng.toFixed(6)}`;
          realCoords = { lat: snapshot.lat, lng: snapshot.lng, accuracy, mapsUrl };
          setGpsStatus('STREAMING');
          setCurrentLocation({
            latitude: snapshot.lat,
            longitude: snapshot.lng,
            accuracy,
            mapsUrl,
            lastUpdated: new Date().toISOString()
          });
          addLog(`GPS Fix acquired: ${snapshot.lat.toFixed(5)}°, ${snapshot.lng.toFixed(5)}° (±${accuracy}m).`);
        } else {
          setGpsStatus('UNAVAILABLE');
          addLog("GPS location unavailable. Enable location permissions or call emergency services (112/911) directly and state your location.");
        }
      } catch (err: any) {
        setGpsStatus('UNAVAILABLE');
        addLog(`Geolocation unavailable: ${err.message || 'Permission denied'}. Do not rely on fabricated coordinates.`);
      }

      // 3. Activate SOS on backend ONLY when real GPS coordinates are available
      let activeIncidentId = incident?.id || '';
      if (realCoords) {
        try {
          addLog(`Transmitting emergency distress beacon for ${userName} to server...`);
          const activatedIncident = await SosService.activateSos({
            userName,
            latitude: realCoords.lat,
            longitude: realCoords.lng,
            accuracy: realCoords.accuracy,
            contacts: validContacts
          });

          if (!isMounted) return;

          activeIncidentId = activatedIncident.id;
          setIncident(activatedIncident);
          setIncidentId(activatedIncident.id);
          setNotifications(activatedIncident.notifications);
          setIsActivating(false);
          addLog(`Incident ID confirmed: ${activatedIncident.id}.`);
          addLog(`Dispatched FCM emergency notifications to ${activatedIncident.notifications.length} consenting Safety Circle contacts.`);
        } catch (err: any) {
          console.error("[SosView] Activation failed:", err);
          if (isMounted) {
            setActivationError(err.message || "Failed to establish server connection. Please call local emergency services directly.");
            setIsActivating(false);
            addLog(`Server communication alert: ${err.message}`);
          }
        }
      } else if (isMounted) {
        setActivationError("Real GPS location is unavailable. Please enable location permissions and retry, or call 112 / 911 directly.");
        setIsActivating(false);
      }

      // 4. Start continuous location stream
      const watchId = LocationService.startLiveTracking(async (liveSnapshot: LocationSnapshot) => {
        if (!isMounted) return;

        setCurrentLocation({
          latitude: liveSnapshot.lat,
          longitude: liveSnapshot.lng,
          accuracy: liveSnapshot.accuracyMeters,
          mapsUrl: liveSnapshot.mapsUrl,
          lastUpdated: liveSnapshot.timestamp
        });
        setLocationUpdatesCount(prev => prev + 1);
        setGpsStatus('STREAMING');

        if (activeIncidentId && activeIncidentId.startsWith('INC-')) {
          try {
            await SosService.updateLocation({
              incidentId: activeIncidentId,
              latitude: liveSnapshot.lat,
              longitude: liveSnapshot.lng,
              accuracy: liveSnapshot.accuracyMeters
            });
            addLog(`Location stream synced: ${liveSnapshot.lat.toFixed(4)}°, ${liveSnapshot.lng.toFixed(4)}°`);
          } catch {
            // Tolerant of intermittent network drops
          }
        }
      });

      liveWatchIdRef.current = watchId;
    }

    initEmergencySos();

    return () => {
      isMounted = false;
      if (liveWatchIdRef.current !== null) {
        LocationService.stopLiveTracking(liveWatchIdRef.current);
      }
    };
  }, [isRecipientMode]);

  // Handle Retry Notification for specific contact
  const handleRetryNotification = async (contactId: string) => {
    if (!incidentId || retryingContactId) return;

    setRetryingContactId(contactId);
    addLog(`Retrying emergency dispatch for contact ${contactId}...`);

    try {
      const updatedNotif = await SosService.retryNotification({
        incidentId,
        contactId,
        channel: 'all'
      });

      setNotifications(prev => prev.map(n => n.contactId === contactId ? updatedNotif : n));
      addLog(`Notification retry completed for ${updatedNotif.contactName}: Status is now ${updatedNotif.overallStatus.toUpperCase()}`);
    } catch (err: any) {
      addLog(`Notification retry error: ${err.message}`);
    } finally {
      setRetryingContactId(null);
    }
  };

  // Copy Google Maps link
  const handleCopyLink = () => {
    if (!currentLocation?.mapsUrl) return;
    navigator.clipboard.writeText(currentLocation.mapsUrl);
    setCopiedLink(true);
    addLog("Google Maps emergency location link copied to clipboard.");
    setTimeout(() => setCopiedLink(false), 2500);
  };

  // Hold-to-Cancel controller
  const startCancelHold = (e: React.MouseEvent | React.TouchEvent) => {
    e.preventDefault();
    if (isCancelling) return;
    setIsHolding(true);
    setCancelHoldProgress(0);

    holdTimerRef.current = setInterval(() => {
      setCancelHoldProgress((prev) => {
        if (prev >= 100) {
          clearInterval(holdTimerRef.current!);
          executeCancellation();
          return 100;
        }
        return prev + 5;
      });
    }, 50);
  };

  const stopCancelHold = () => {
    if (isCancelling) return;
    setIsHolding(false);
    if (holdTimerRef.current) {
      clearInterval(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (fadeTimerRef.current) {
      clearInterval(fadeTimerRef.current);
    }
    fadeTimerRef.current = setInterval(() => {
      setCancelHoldProgress((prev) => {
        if (prev <= 0) {
          if (fadeTimerRef.current) {
            clearInterval(fadeTimerRef.current);
            fadeTimerRef.current = null;
          }
          return 0;
        }
        return prev - 15;
      });
    }, 30);
  };

  const executeCancellation = async () => {
    setIsCancelling(true);
    addLog("Cancelling Emergency SOS and broadcasting safety confirmation to Safety Circle...");

    if (liveWatchIdRef.current !== null) {
      LocationService.stopLiveTracking(liveWatchIdRef.current);
    }

    try {
      if (incidentId && incidentId.startsWith('INC-')) {
        await SosService.cancelSos({
          incidentId,
          reason: 'User confirmed safe in app'
        });
        addLog("Server confirmed cancellation and safe resolution.");
      }
    } catch (err: any) {
      console.warn("Cancellation sync notice:", err);
    }

    if (window.navigator?.vibrate) {
      window.navigator.vibrate([100, 50, 100]);
    }

    setTimeout(() => {
      onCancelSos();
    }, 600);
  };

  useEffect(() => {
    return () => {
      if (holdTimerRef.current) clearInterval(holdTimerRef.current);
      if (fadeTimerRef.current) clearInterval(fadeTimerRef.current);
    };
  }, []);

  return (
    <div className="fixed inset-0 h-screen w-screen bg-[#07090f] text-white z-[120] overflow-y-auto overflow-x-hidden flex flex-col items-center select-none font-sans scrollbar-none pb-16">
      
      {/* Pure CSS Emergency Radial Grid Backdrop (works 100% offline, zero external CDN dependency) */}
      <div aria-hidden="true" className="absolute inset-0 z-0 pointer-events-none">
        <div
          className="absolute inset-0 opacity-60"
          style={{
            background:
              'radial-gradient(65% 45% at 50% 10%, rgba(225, 29, 72, 0.28) 0%, rgba(7, 9, 15, 0) 70%)',
          }}
        />
        <div
          className="absolute inset-0 opacity-[0.06]"
          style={{
            backgroundImage:
              'linear-gradient(to right, rgba(248, 113, 113, 0.8) 1px, transparent 1px), linear-gradient(to bottom, rgba(248, 113, 113, 0.8) 1px, transparent 1px)',
            backgroundSize: '36px 36px',
          }}
        />
      </div>

      <main className="relative z-10 w-full max-w-[520px] flex-1 flex flex-col justify-between px-5 pt-10 pb-6 items-center text-center space-y-5">
        
        {/* Top Header Badge */}
        <header className="w-full flex flex-col items-center">
          <div className="bg-rose-500/15 border border-rose-500/50 text-rose-300 px-4 py-1.5 rounded-full mb-3 flex items-center gap-2 shadow-[0_0_20px_rgba(244,63,94,0.25)] animate-pulse">
            <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping" />
            <Radio className="w-3.5 h-3.5 text-rose-400" />
            <span className="text-[10px] font-black uppercase tracking-widest font-mono">
              EMERGENCY NOTIFICATION &amp; TRACKING GRID
            </span>
          </div>

          <h1 className="text-3xl sm:text-4xl font-black text-white tracking-tight leading-tight">
            {isRecipientMode
              ? incident?.status === 'cancelled'
                ? 'SOS INCIDENT RESOLVED'
                : `CIRCLE SOS: ${incident?.userName || 'ALERT'}`
              : 'EMERGENCY SOS ACTIVE'}
          </h1>
          
          <div className="flex items-center gap-2 mt-2">
            <span className="text-[11px] font-mono text-slate-400 uppercase tracking-wider">
              Emergency Incident ID:
            </span>
            <span className="text-xs font-mono font-black text-rose-400 bg-rose-950/50 border border-rose-800/60 px-2 py-0.5 rounded-md">
              {incidentId}
            </span>
          </div>

          {activationError && (
            <div className="mt-3 w-full bg-rose-950/70 border border-rose-700/60 rounded-2xl p-3 text-left text-xs text-rose-200 space-y-2">
              <p className="font-mono font-bold text-rose-300">{activationError}</p>
              {isRecipientMode && !user && (
                <button
                  type="button"
                  onClick={() => signInWithGoogle()}
                  className="px-3 py-1.5 rounded-lg bg-white text-slate-900 font-bold text-[11px] cursor-pointer"
                >
                  Sign in with Google to verify Circle authorization
                </button>
              )}
            </div>
          )}
        </header>

        {/* Live Location Sharing & GPS Stream Status Card */}
        <div className="w-full bg-slate-900/95 border border-slate-800/90 rounded-3xl p-5 shadow-2xl backdrop-blur-md relative overflow-hidden space-y-3.5 text-left">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-center justify-center text-rose-400">
                <MapPin className="w-4 h-4 animate-bounce" />
              </div>
              <div>
                <span className="text-[10px] uppercase font-mono font-bold tracking-widest text-slate-400 block">
                  Current GPS Location
                </span>
                <span className="text-xs font-bold text-white block">
                  {currentLocation ? (
                    `${currentLocation.latitude.toFixed(4)}°, ${currentLocation.longitude.toFixed(4)}° (±${currentLocation.accuracy || 10}m)`
                  ) : (
                    <span className="text-amber-400 flex items-center gap-1.5 animate-pulse">
                      <Loader2 className="w-3 h-3 animate-spin" /> Acquiring GPS...
                    </span>
                  )}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <span className={`w-2 h-2 rounded-full ${gpsStatus === 'STREAMING' ? 'bg-emerald-400 animate-ping' : 'bg-amber-400'}`} />
              <span className="text-[9px] font-mono font-bold text-slate-300">
                {gpsStatus === 'STREAMING' ? 'LIVE STREAM' : 'ACQUIRING'}
              </span>
            </div>
          </div>

          {/* Location streaming telemetry bar */}
          <div className="bg-slate-950/70 border border-slate-800/70 rounded-xl p-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5">
            <div className="min-w-0 flex-1">
              <span className="text-[9px] font-mono uppercase text-slate-400 block">Google Maps Coordinates Link:</span>
              <a 
                href={currentLocation?.mapsUrl || '#'} 
                target="_blank" 
                rel="noreferrer" 
                className="text-xs font-mono text-indigo-400 hover:text-indigo-300 underline truncate block mt-0.5"
              >
                {currentLocation?.mapsUrl || 'Generating location link...'}
              </a>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleCopyLink}
                disabled={!currentLocation?.mapsUrl}
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-mono font-semibold flex items-center gap-1 transition-all cursor-pointer disabled:opacity-50"
              >
                <Copy className="w-3 h-3 text-indigo-400" />
                <span>{copiedLink ? 'Copied!' : 'Copy'}</span>
              </button>

              <a
                href={currentLocation?.mapsUrl || '#'}
                target="_blank"
                rel="noreferrer"
                className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[10px] font-mono font-bold flex items-center gap-1 transition-all shadow-xs"
              >
                <ExternalLink className="w-3 h-3" />
                <span>Open Map</span>
              </a>
            </div>
          </div>

          <div className="flex items-center justify-between text-[9px] font-mono text-slate-400 pt-0.5">
            <span className="flex items-center gap-1">
              <Clock className="w-3 h-3 text-slate-500" /> Continuous live updates active
            </span>
            <span className="text-indigo-400 font-bold">
              {locationUpdatesCount} coordinate pings synced
            </span>
          </div>
        </div>

        {/* Safety Circle Notifications Section */}
        <div className="w-full space-y-3 text-left">
          <div className="flex items-center justify-between pl-1">
            <h3 className="text-[11px] font-black uppercase text-slate-300 tracking-wider font-mono flex items-center gap-2">
              <HeartPulse className="w-4 h-4 text-rose-500" /> Safety Circle Notifications
            </h3>
            <span className="text-[9px] font-mono font-bold text-slate-400 uppercase">
              Real Delivery Status
            </span>
          </div>

          <div className="space-y-2.5 max-h-[220px] overflow-y-auto scrollbar-none pr-0.5">
            {notifications.length === 0 && isActivating ? (
              <div className="bg-slate-900/60 p-5 rounded-2xl border border-slate-800 text-center text-slate-400 text-xs flex flex-col items-center gap-2">
                <Loader2 className="w-5 h-5 text-indigo-400 animate-spin" />
                <span>Dispatching emergency alerts to Safety Circle...</span>
              </div>
            ) : notifications.length === 0 ? (
              <div className="bg-slate-900/60 p-4 rounded-2xl border border-slate-800 text-center text-slate-400 text-xs">
                No Safety Circle contacts configured. Please add contacts in Circle section.
              </div>
            ) : (
              notifications.map((notif) => {
                const isPending = notif.overallStatus === 'pending';
                const isSent = notif.overallStatus === 'sent';
                const isDelivered = notif.overallStatus === 'delivered';
                const isFailed = notif.overallStatus === 'failed';

                let statusBadge = (
                  <span className="bg-amber-500/20 text-amber-300 border border-amber-500/40 px-2 py-0.5 rounded text-[8.5px] font-mono font-bold uppercase flex items-center gap-1">
                    <Clock className="w-2.5 h-2.5 animate-spin" /> Pending
                  </span>
                );

                if (isDelivered) {
                  statusBadge = (
                    <span className="bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 px-2 py-0.5 rounded text-[8.5px] font-mono font-black uppercase flex items-center gap-1">
                      <CheckCircle2 className="w-2.5 h-2.5 text-emerald-400" /> Delivered
                    </span>
                  );
                } else if (isSent) {
                  statusBadge = (
                    <span className="bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 px-2 py-0.5 rounded text-[8.5px] font-mono font-bold uppercase flex items-center gap-1">
                      <Send className="w-2.5 h-2.5 text-indigo-400" /> Sent
                    </span>
                  );
                } else if (isFailed) {
                  statusBadge = (
                    <span className="bg-rose-500/20 text-rose-300 border border-rose-500/40 px-2 py-0.5 rounded text-[8.5px] font-mono font-bold uppercase flex items-center gap-1">
                      <AlertCircle className="w-2.5 h-2.5 text-rose-400" /> Failed
                    </span>
                  );
                }

                return (
                  <div 
                    key={notif.contactId}
                    className="p-3.5 rounded-2xl border bg-slate-900/80 border-slate-800 text-left transition-all space-y-2 hover:border-slate-700"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-black text-white truncate">{notif.contactName}</span>
                          {notif.role && (
                            <span className="text-[8px] font-mono bg-slate-800 text-slate-400 px-1.5 py-0.2 rounded">
                              {notif.role}
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] font-mono text-slate-400 mt-0.5 block truncate">
                          {notif.contactPhone || notif.contactEmail || 'No phone on file'}
                        </span>
                      </div>

                      <div className="shrink-0 flex items-center gap-1.5">
                        {statusBadge}
                      </div>
                    </div>

                    {/* Channels breakdown */}
                    <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[9px] font-mono">
                      <div className="flex items-center gap-2 flex-wrap">
                        {notif.channels.fcm && (
                          <span className={`px-1.5 py-0.5 rounded ${notif.channels.fcm.status === 'delivered' ? 'bg-emerald-950/60 text-emerald-300 border border-emerald-800/60' : 'bg-slate-800 text-slate-300'}`}>
                            FCM Push: {notif.channels.fcm.status}
                            {notif.channels.fcm.deliveredDevices ? ` (${notif.channels.fcm.deliveredDevices} device)` : ''}
                          </span>
                        )}
                        {notif.channels.sms && (
                          <span className={`px-1.5 py-0.5 rounded ${notif.channels.sms.status === 'sent' || notif.channels.sms.status === 'delivered' ? 'bg-emerald-950/60 text-emerald-300 border border-emerald-800/60' : 'bg-slate-800 text-slate-400'}`}>
                            SMS Gateway: {notif.channels.sms.status}
                          </span>
                        )}
                      </div>

                      {/* Action buttons if failed or manual device SMS fallback */}
                      <div className="flex items-center gap-1.5">
                        {isFailed && !isRecipientMode && (
                          <button
                            type="button"
                            onClick={() => handleRetryNotification(notif.contactId)}
                            disabled={retryingContactId === notif.contactId}
                            className="px-2 py-1 rounded-lg bg-rose-950/80 hover:bg-rose-900 border border-rose-800/60 text-rose-300 text-[9px] font-mono font-bold flex items-center gap-1 transition-all cursor-pointer disabled:opacity-50"
                          >
                            <RefreshCw className={`w-2.5 h-2.5 ${retryingContactId === notif.contactId ? 'animate-spin' : ''}`} />
                            <span>Retry</span>
                          </button>
                        )}

                        {notif.contactPhone && (
                          <a
                            href={`sms:${notif.contactPhone.replace(/[^0-9+]/g, '')}?&body=${encodeURIComponent(`🚨 EMERGENCY SOS from ${incident?.userName || 'me'}! Need immediate assistance. Live GPS: ${currentLocation?.mapsUrl || ''}`)}`}
                            className="px-2 py-1 rounded-lg bg-sky-950/70 hover:bg-sky-900/80 border border-sky-800/50 text-sky-300 text-[9px] font-mono font-bold flex items-center gap-1"
                            title="Open native Device SMS"
                          >
                            <MessageSquare className="w-2.5 h-2.5" />
                            <span>Device SMS</span>
                          </a>
                        )}
                      </div>
                    </div>

                    {/* Real delivery failure notice from backend FCM HTTP v1 */}
                    {isFailed && (
                      <p className="text-[8.5px] font-mono text-rose-400/90 leading-tight pt-1">
                        {notif.channels.fcm?.detail || notif.error || 'Recipient has no registered FCM token or backend FCM credentials are unconfigured.'}
                      </p>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Emergency Calling Section (Strictly manual buttons - NO automatic dialing) */}
        <div className="w-full bg-slate-900/90 border border-slate-800 rounded-2xl p-4 text-left space-y-3 shadow-lg">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-mono font-black uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <Phone className="w-3.5 h-3.5 text-rose-400" /> Emergency Calling (Manual Activation)
            </span>
            <span className="text-[8.5px] font-mono text-slate-500 uppercase">
              User triggered only
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <a
              href="tel:112"
              className="py-2.5 px-3 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-mono font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-2 transition-all shadow-md active:scale-98"
            >
              <Phone className="w-3.5 h-3.5" />
              <span>Call Police (112)</span>
            </a>

            <a
              href="tel:108"
              className="py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 font-mono font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-2 transition-all border border-slate-700 active:scale-98"
            >
              <Phone className="w-3.5 h-3.5 text-emerald-400" />
              <span>Call Ambulance (108)</span>
            </a>

            <button
              type="button"
              onClick={() => setShowTrustedModal(true)}
              className="py-2.5 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-mono font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-2 transition-all shadow-md active:scale-98 cursor-pointer"
            >
              <UserCheck className="w-3.5 h-3.5" />
              <span>Call Trusted Contact</span>
            </button>
          </div>
        </div>

        {/* Achyuta Tactical Co-Pilot Card */}
        <div className="w-full bg-slate-900 border border-slate-800 rounded-2xl p-4 text-left space-y-2.5 relative overflow-hidden shadow-lg">
          <div className="absolute top-0 left-0 right-0 h-[2px] bg-gradient-to-r from-red-500 via-amber-500 to-indigo-500" />
          
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <BrainCircuit className="w-4 h-4 text-indigo-400 animate-pulse" />
              <span className="text-[11px] font-mono font-black text-white uppercase tracking-wider">
                Achyuta Tactical Co-Pilot
              </span>
            </div>
            
            <button
              type="button"
              onClick={() => setIsAchyutaMuted(!isAchyutaMuted)}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition-colors cursor-pointer flex items-center gap-1 text-[9px] font-mono"
            >
              {isAchyutaMuted ? (
                <>
                  <VolumeX className="w-3 h-3 text-rose-400" />
                  <span>Unmute Voice</span>
                </>
              ) : (
                <>
                  <Volume2 className="w-3 h-3 text-emerald-400" />
                  <span>Voice Active</span>
                </>
              )}
            </button>
          </div>

          <p className="text-xs text-slate-200 font-sans leading-relaxed">
            🛡️ <strong>Tactical Priority:</strong> Keep phone firmly in hand. Stay on main well-lit thoroughfares. Do not enter isolated alleys or unverified transport. Your live GPS coordinates are streaming directly to your circle.
          </p>

          {/* Soundwave animation */}
          <div className="flex items-end justify-center gap-1.5 pt-1 h-6 rounded-lg bg-slate-950/60">
            {pulseBeats.map((wt, i) => (
              <motion.div 
                key={i} 
                animate={{ height: wt }}
                transition={{ type: 'spring', stiffness: 220, damping: 20 }}
                className="w-1 bg-gradient-to-t from-indigo-500 to-rose-500 rounded-full" 
                style={{ height: '8px' }}
              />
            ))}
          </div>
        </div>

        {/* Live Emergency System Diagnostics Feed */}
        <div className="w-full bg-slate-950/90 border border-slate-900 rounded-2xl p-4 text-left font-mono space-y-1.5">
          <p className="text-[10px] font-black text-slate-500 flex items-center gap-1.5 uppercase tracking-wider">
            <Terminal className="w-3.5 h-3.5 text-indigo-500" /> Emergency System Diagnostics
          </p>
          <div className="text-[9px] text-indigo-400/90 space-y-1 max-h-[80px] overflow-y-auto pr-1 select-text scrollbar-none font-semibold">
            {emergencyLogs.map((log, lidx) => (
              <p key={lidx} className="leading-normal break-all">{log}</p>
            ))}
            <p className="text-slate-600 leading-normal">[Location Watcher] Real-time browser Geolocation watchPosition active.</p>
            <p className="text-slate-600 leading-normal">[Server Link] Express backend emergency incident store synchronized.</p>
          </div>
        </div>

        {/* Cancel or Close View button */}
        <div className="w-full space-y-2.5 pt-1 select-none">
          {isRecipientMode ? (
            <button
              type="button"
              onClick={onCancelSos}
              className="w-full h-14 bg-white hover:bg-slate-100 text-slate-950 font-black text-sm rounded-2xl flex items-center justify-center gap-2 transition-all shadow-xl cursor-pointer border border-slate-200 uppercase tracking-wider font-mono"
            >
              Return to ENDLIF Home
            </button>
          ) : (
            <>
              <motion.button 
                onMouseDown={startCancelHold}
                onMouseUp={stopCancelHold}
                onMouseLeave={stopCancelHold}
                onTouchStart={startCancelHold}
                onTouchEnd={stopCancelHold}
                disabled={isCancelling}
                animate={{ scale: isHolding ? 0.96 : 1 }}
                className="w-full h-15 bg-white hover:bg-slate-100 text-slate-950 font-black text-base rounded-2xl flex items-center justify-center gap-3 relative overflow-hidden transition-all shadow-xl select-none outline-none cursor-pointer border border-slate-200 disabled:opacity-60"
              >
                <div 
                  className="absolute left-0 top-0 bottom-0 bg-rose-500/25 mix-blend-multiply pointer-events-none transition-all duration-75"
                  style={{ width: `${cancelHoldProgress}%` }}
                />

                <span>{isCancelling ? 'Broadcasting Safe Resolution...' : 'Cancel & Dismiss SOS'}</span>

                <div className="relative w-7 h-7 flex items-center justify-center">
                  <svg className="absolute inset-0 w-7 h-7 -rotate-90">
                    <circle cx="14" cy="14" r="12" fill="transparent" stroke="#E2E8F0" strokeWidth="2.5" />
                    <circle 
                      cx="14" 
                      cy="14" 
                      r="12" 
                      fill="transparent" 
                      stroke="#EF4444" 
                      strokeWidth="2.5" 
                      strokeDasharray="75" 
                      strokeDashoffset={75 - (75 * cancelHoldProgress) / 100}
                      className="transition-all duration-75"
                    />
                  </svg>
                  <span className="text-[10px] font-black font-mono text-slate-950">
                    X
                  </span>
                </div>
              </motion.button>

              <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest font-mono">
                {isHolding ? 'RELEASING CANCELLATION BAR...' : 'PRESS AND HOLD BUTTON STEADILY TO DISMISS SYSTEM ALERT'}
              </p>
            </>
          )}
        </div>

      </main>

      {/* Trusted Contact Call Selector Modal (Manual dialing only) */}
      <AnimatePresence>
        {showTrustedModal && (
          <div className="fixed inset-0 z-[150] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-slate-900 border border-slate-800 rounded-3xl p-5 max-w-sm w-full space-y-4 text-left shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <UserCheck className="w-5 h-5 text-indigo-400" />
                  <h4 className="text-sm font-black text-white font-mono uppercase">Call Safety Circle</h4>
                </div>
                <button
                  type="button"
                  onClick={() => setShowTrustedModal(false)}
                  className="p-1 rounded-lg text-slate-400 hover:text-white"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <p className="text-xs text-slate-300 font-sans">
                Select a trusted contact from your Safety Circle to initiate a direct telephone call:
              </p>

              <div className="space-y-2 max-h-56 overflow-y-auto">
                {validContacts.map(contact => (
                  <a
                    key={contact.id}
                    href={contact.phone ? `tel:${contact.phone.replace(/\s+/g, '')}` : '#'}
                    onClick={() => setShowTrustedModal(false)}
                    className="p-3 rounded-xl bg-slate-800 hover:bg-slate-700/80 border border-slate-700/80 flex items-center justify-between text-white transition-all group"
                  >
                    <div>
                      <span className="text-xs font-bold block">{contact.name}</span>
                      <span className="text-[10px] font-mono text-slate-400">{contact.phone || 'No phone'}</span>
                    </div>
                    <div className="w-8 h-8 rounded-lg bg-emerald-600 flex items-center justify-center text-white group-hover:scale-105 transition-transform">
                      <Phone className="w-4 h-4" />
                    </div>
                  </a>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setShowTrustedModal(false)}
                className="w-full py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl font-mono text-xs uppercase font-bold"
              >
                Close
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
