import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  Timer,
  Phone,
  ShieldAlert,
  HeartPulse,
  Users,
  BrainCircuit,
  PhoneCall,
  ChevronRight,
  ChevronDown,
  RefreshCw,
} from 'lucide-react';
import type { AuditLogEntry, Contact, EmergencySafetyAlert, Screen } from '../types';
import { DailyCheckInManager, type CheckInState, type CheckInThreshold } from '../services/DailyCheckInManager';
import { EmergencyAlertManager } from '../services/EmergencyAlertManager';
import { SafetyCircleManager } from '../services/SafetyCircleManager';
import { AlertAuditLogger } from '../services/AlertAuditLogger';
import { getActiveHelplines } from '../data/emergencyHelplines';
import { SurfaceCard, StatusBadge } from './ui';

interface HomeViewProps {
  setScreen: (screen: Screen) => void;
  onSosTrigger: () => void;
  lastCheckInTime: string;
  setLastCheckInTime: (val: string) => void;
  profileName?: string;
  contacts?: Contact[];
}

// Isolated leaf clock so the entire HomeView doesn't re-render every second
function LiveClock() {
  const [time, setTime] = useState(() => new Date().toLocaleTimeString([], { hour12: false }));

  useEffect(() => {
    const id = setInterval(() => {
      setTime(new Date().toLocaleTimeString([], { hour12: false }));
    }, 1000);
    return () => clearInterval(id);
  }, []);

  return (
    <span className="text-xl font-black font-mono tabular-nums text-slate-50 tracking-tight">
      {time}
    </span>
  );
}

export default function HomeView({
  setScreen,
  onSosTrigger,
  lastCheckInTime,
  setLastCheckInTime,
  profileName = 'User',
  contacts = [],
}: HomeViewProps) {
  const [isSafeConfirmed, setIsSafeConfirmed] = useState(false);
  const [resetCountdown, setResetCountdown] = useState({ hrs: 12, mins: 0 });
  const [holdProgress, setHoldProgress] = useState(0);
  const [isHolding, setIsHolding] = useState(false);
  const holdIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const fadeIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const sosTriggeredRef = useRef(false);

  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [helplines, setHelplines] = useState(() => getActiveHelplines());

  const [checkInState, setCheckInState] = useState<CheckInState>(() => DailyCheckInManager.getState());
  const [activeAlert, setActiveAlert] = useState<EmergencySafetyAlert | null>(() => EmergencyAlertManager.getCurrentAlert());
  const [isAlertExpanded, setIsAlertExpanded] = useState(false);
  const [showSimulator, setShowSimulator] = useState(false);
  const [showAuditLogs, setShowAuditLogs] = useState(false);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>(() => AlertAuditLogger.getLogs());
  const [isBroadcasting, setIsBroadcasting] = useState(false);
  const [activeContacts, setActiveContacts] = useState<Contact[]>(() => {
    const list = SafetyCircleManager.getContacts();
    return list.length > 0 ? list : contacts;
  });

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    const onHelplines = () => setHelplines(getActiveHelplines());

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('endlif_helplines_updated', onHelplines);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('endlif_helplines_updated', onHelplines);
    };
  }, []);

  useEffect(() => {
    const syncState = () => {
      const state = DailyCheckInManager.getState();
      setCheckInState(state);
      setActiveAlert(EmergencyAlertManager.getCurrentAlert());
      setAuditLogs(AlertAuditLogger.getLogs());
      setActiveContacts(SafetyCircleManager.getContacts());

      const todayStr = new Date().toDateString();
      const savedDate = localStorage.getItem('endlif_last_safe_confirm_date');
      setIsSafeConfirmed(savedDate === todayStr && !state.isSimulation);
    };

    const updateCountdown = () => {
      const now = new Date();
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
      const diffMs = midnight.getTime() - now.getTime();
      setResetCountdown({
        hrs: Math.floor(diffMs / (1000 * 60 * 60)),
        mins: Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60)),
      });
    };

    DailyCheckInManager.checkThreshold();
    syncState();
    updateCountdown();

    const cdTimer = setInterval(updateCountdown, 45000);
    window.addEventListener('endlif_checkin_updated', syncState);
    window.addEventListener('endlif_alert_updated', syncState);
    window.addEventListener('endlif_circle_updated', syncState);
    window.addEventListener('endlif_profile_updated', syncState);

    return () => {
      clearInterval(cdTimer);
      window.removeEventListener('endlif_checkin_updated', syncState);
      window.removeEventListener('endlif_alert_updated', syncState);
      window.removeEventListener('endlif_circle_updated', syncState);
      window.removeEventListener('endlif_profile_updated', syncState);
    };
  }, []);

  // Pure press-and-hold SOS trigger (prevents accidental single-tap triggers)
  const startHold = (e?: React.MouseEvent | React.TouchEvent | React.KeyboardEvent) => {
    if (e) e.preventDefault();
    if (holdIntervalRef.current || sosTriggeredRef.current) return;
    if (fadeIntervalRef.current) {
      clearInterval(fadeIntervalRef.current);
      fadeIntervalRef.current = null;
    }
    setIsHolding(true);
    setHoldProgress(0);

    holdIntervalRef.current = setInterval(() => {
      setHoldProgress((prev) => {
        if (prev >= 100) {
          if (holdIntervalRef.current) {
            clearInterval(holdIntervalRef.current);
            holdIntervalRef.current = null;
          }
          if (!sosTriggeredRef.current) {
            sosTriggeredRef.current = true;
            onSosTrigger();
          }
          return 100;
        }
        return prev + 8;
      });
    }, 60);
  };

  const stopHold = () => {
    setIsHolding(false);
    sosTriggeredRef.current = false;
    if (holdIntervalRef.current) {
      clearInterval(holdIntervalRef.current);
      holdIntervalRef.current = null;
    }
    if (fadeIntervalRef.current) {
      clearInterval(fadeIntervalRef.current);
    }
    fadeIntervalRef.current = setInterval(() => {
      setHoldProgress((prev) => {
        if (prev <= 0) {
          if (fadeIntervalRef.current) {
            clearInterval(fadeIntervalRef.current);
            fadeIntervalRef.current = null;
          }
          return 0;
        }
        return prev - 25;
      });
    }, 20);
  };

  useEffect(() => {
    return () => {
      if (holdIntervalRef.current) clearInterval(holdIntervalRef.current);
      if (fadeIntervalRef.current) clearInterval(fadeIntervalRef.current);
    };
  }, []);

  const handleConfirmSafe = () => {
    DailyCheckInManager.recordCheckIn();
    const now = new Date();
    setLastCheckInTime(now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    setIsSafeConfirmed(true);
    if (window.navigator?.vibrate) window.navigator.vibrate([40, 30, 40]);
  };

  const handleThresholdChange = (newThreshold: CheckInThreshold) => {
    DailyCheckInManager.setThreshold(newThreshold);
    if (window.navigator?.vibrate) window.navigator.vibrate([30]);
  };

  const handleManualRebroadcast = async () => {
    if (isBroadcasting) return;
    setIsBroadcasting(true);
    try {
      await EmergencyAlertManager.evaluateAndTriggerAlert({ forceRebroadcast: true });
    } finally {
      setIsBroadcasting(false);
      setAuditLogs(AlertAuditLogger.getLogs());
    }
  };

  const consentingCount = activeContacts.filter(
    (c) => c.consentGiven === true && c.optedIntoEmergency === true
  ).length;
  const alertActive = checkInState.isThresholdExceeded;
  const firstName = profileName.split(' ')[0] || 'there';

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      className="flex flex-col p-4 sm:p-6 pb-28 max-w-[600px] mx-auto w-full space-y-5 mt-16 text-slate-100"
    >
      {/* Top Readiness Strip */}
      <SurfaceCard padding="md" className="flex items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="text-[11px] font-medium text-slate-400">Welcome back, {firstName}</p>
          <LiveClock />
        </div>
        <div className="flex flex-col items-end gap-1.5">
          <StatusBadge tone={isOnline ? 'safe' : 'warning'} dot pulse={isOnline}>
            {isOnline ? 'Online' : 'Offline'}
          </StatusBadge>
          <span className="text-[11px] font-mono text-slate-400">
            {consentingCount} consenting guardian{consentingCount === 1 ? '' : 's'}
          </span>
        </div>
      </SurfaceCard>

      {/* Primary Safety Status Banner */}
      <SurfaceCard tone={alertActive ? 'danger' : isSafeConfirmed ? 'safe' : 'default'} padding="md">
        <div className="flex items-center gap-3.5">
          <div
            className={`w-11 h-11 rounded-2xl flex items-center justify-center border shrink-0 ${
              alertActive
                ? 'bg-rose-500/20 border-rose-400/40 text-rose-300'
                : isSafeConfirmed
                  ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-300'
                  : 'bg-indigo-500/15 border-indigo-400/35 text-indigo-300'
            }`}
          >
            {alertActive ? (
              <AlertTriangle className="w-5 h-5" />
            ) : (
              <ShieldCheck className="w-5 h-5" />
            )}
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-black tracking-tight text-slate-50 uppercase">
              {alertActive
                ? 'Missed Check-In Alert Active'
                : isSafeConfirmed
                  ? 'Checked In For Today'
                  : 'Daily Check-In Pending'}
            </h2>
            <p className="text-xs text-slate-300 mt-0.5 leading-snug">
              {alertActive
                ? `${checkInState.missedDays} day(s) missed • Threshold: ${checkInState.thresholdDays} days`
                : isSafeConfirmed
                  ? `Last confirmed at ${lastCheckInTime || 'today'} • Resets in ${resetCountdown.hrs}h ${resetCountdown.mins}m`
                  : `Threshold set to ${checkInState.thresholdDays} days. Confirm below to reset.`}
            </p>
          </div>
        </div>
      </SurfaceCard>

      {/* HOLD-TO-ACTIVATE EMERGENCY SOS BEACON (Kept prominent & protected from accidental taps) */}
      <div className="relative flex flex-col items-center justify-center py-6">
        <div
          aria-hidden="true"
          className="absolute w-[240px] h-[240px] rounded-full bg-rose-600/10 emergency-pulse pointer-events-none"
        />
        <motion.button
          type="button"
          onMouseDown={startHold}
          onMouseUp={stopHold}
          onMouseLeave={stopHold}
          onTouchStart={startHold}
          onTouchEnd={stopHold}
          onTouchCancel={stopHold}
          onKeyDown={(e) => {
            if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) startHold(e);
          }}
          onKeyUp={(e) => {
            if (e.key === ' ' || e.key === 'Enter') stopHold();
          }}
          animate={{ scale: isHolding ? 0.94 : 1 }}
          aria-label="Press and hold to activate Emergency SOS"
          className="relative w-[184px] h-[184px] rounded-full bg-gradient-to-br from-[#7f1d1d] via-[#b91c1c] to-[#ef4444] flex flex-col items-center justify-center cursor-pointer shadow-[0_18px_50px_rgba(220,38,38,0.45)] border-4 border-rose-200/80 z-10 select-none outline-none focus-visible:ring-4 focus-visible:ring-rose-300"
          title="Press & hold to activate Emergency SOS"
        >
          <svg className="absolute inset-0 w-full h-full -rotate-90" viewBox="0 0 184 184">
            <circle
              cx="92"
              cy="92"
              r="87"
              fill="transparent"
              stroke="#ffffff"
              strokeWidth="5"
              strokeLinecap="round"
              strokeDasharray="547"
              strokeDashoffset={547 - (547 * holdProgress) / 100}
              className="transition-all duration-75 opacity-95"
            />
          </svg>
          <span className="text-5xl font-black text-white tracking-widest leading-none drop-shadow">
            SOS
          </span>
          <span className="text-[11px] font-bold text-rose-100 mt-2 uppercase tracking-widest">
            {isHolding ? `Holding ${Math.min(100, Math.round(holdProgress))}%` : 'Hold to Alert'}
          </span>
        </motion.button>
        <p className="text-[11px] text-slate-400 mt-4 text-center max-w-xs">
          Hold firmly to acquire live GPS and alert consenting Safety Circle members.
        </p>
      </div>

      {/* Quick One-Tap Emergency Call Strip (Unified Regional Config) */}
      <div className="grid grid-cols-3 gap-2.5">
        <a
          href={`tel:${helplines.numbers.unified}`}
          className="rounded-2xl bg-rose-950/50 hover:bg-rose-900/60 border border-rose-500/40 p-3 flex flex-col items-center gap-1 transition-colors"
        >
          <Phone className="w-4 h-4 text-rose-300" />
          <span className="text-xs font-black text-white tabular-nums">{helplines.numbers.unified}</span>
          <span className="text-[10px] font-semibold text-rose-200 uppercase">Emergency</span>
        </a>
        <a
          href={`tel:${helplines.numbers.police}`}
          className="rounded-2xl bg-[#0d121d] hover:bg-[#131a2a] border border-slate-800 p-3 flex flex-col items-center gap-1 transition-colors"
        >
          <ShieldAlert className="w-4 h-4 text-indigo-400" />
          <span className="text-xs font-black text-slate-100 tabular-nums">{helplines.numbers.police}</span>
          <span className="text-[10px] font-semibold text-slate-400 uppercase">Police</span>
        </a>
        <a
          href={`tel:${helplines.numbers.ambulance}`}
          className="rounded-2xl bg-[#0d121d] hover:bg-[#131a2a] border border-slate-800 p-3 flex flex-col items-center gap-1 transition-colors"
        >
          <HeartPulse className="w-4 h-4 text-emerald-400" />
          <span className="text-xs font-black text-slate-100 tabular-nums">{helplines.numbers.ambulance}</span>
          <span className="text-[10px] font-semibold text-slate-400 uppercase">Ambulance</span>
        </a>
      </div>

      {/* Daily Safety Check-In Card */}
      <SurfaceCard padding="md" className="space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-xs font-black text-slate-300 uppercase tracking-wider font-mono">
              Daily Safety Check-In
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Region: {helplines.country.flag} {helplines.country.name} • Last check-in:{' '}
              <span className="text-slate-200 font-semibold">{lastCheckInTime || 'Not recorded'}</span>
            </p>
          </div>
          <Timer className="w-4.5 h-4.5 text-indigo-400 shrink-0" />
        </div>

        {!isSafeConfirmed ? (
          <button
            type="button"
            onClick={handleConfirmSafe}
            className="w-full h-12 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm flex items-center justify-center gap-2 transition-all active:scale-[0.98] cursor-pointer shadow-md shadow-emerald-950/40"
          >
            <CheckCircle2 className="w-4.5 h-4.5" />
            <span>Confirm I Am Safe Today</span>
          </button>
        ) : (
          <div className="w-full h-12 rounded-2xl bg-emerald-500/15 border border-emerald-400/35 text-emerald-200 font-bold text-sm flex items-center justify-center gap-2">
            <CheckCircle2 className="w-4.5 h-4.5" />
            <span>Safe Check-In Recorded</span>
          </div>
        )}

        {/* Missed Check-In Threshold Accordion */}
        <div className="border-t border-slate-800/80 pt-3">
          <button
            type="button"
            aria-expanded={isAlertExpanded}
            onClick={() => setIsAlertExpanded((v) => !v)}
            className="w-full flex items-center justify-between text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <AlertTriangle className={`w-4 h-4 ${alertActive ? 'text-rose-400' : 'text-amber-400'}`} />
              Missed Check-In Rule ({checkInState.thresholdDays} days)
            </span>
            <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform ${isAlertExpanded ? 'rotate-180' : ''}`} />
          </button>

          <AnimatePresence initial={false}>
            {isAlertExpanded && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="overflow-hidden"
              >
                <div className="pt-3 space-y-3">
                  <div className="grid grid-cols-3 gap-2">
                    {([2, 3, 7] as CheckInThreshold[]).map((days) => (
                      <button
                        key={days}
                        type="button"
                        onClick={() => handleThresholdChange(days)}
                        className={`h-9 rounded-xl border text-xs font-bold font-mono transition-colors cursor-pointer ${
                          checkInState.thresholdDays === days
                            ? 'bg-indigo-600 border-indigo-400/50 text-white'
                            : 'bg-[#131a2a] border-slate-700/80 text-slate-300 hover:border-slate-500'
                        }`}
                      >
                        {days} Days
                      </button>
                    ))}
                  </div>

                  {activeAlert && (
                    <div className="rounded-xl bg-rose-950/50 border border-rose-500/40 p-3 flex items-center justify-between gap-2">
                      <span className="text-xs text-rose-200 font-semibold">
                        Alert status: {activeAlert.status}
                      </span>
                      <button
                        type="button"
                        disabled={isBroadcasting}
                        onClick={handleManualRebroadcast}
                        className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3 h-3 ${isBroadcasting ? 'animate-spin' : ''}`} />
                        Retry
                      </button>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => setShowAuditLogs((v) => !v)}
                    className="text-[11px] font-mono text-indigo-300 hover:text-indigo-200 underline cursor-pointer"
                  >
                    {showAuditLogs ? 'Hide' : 'Show'} Local Event Log ({auditLogs.length})
                  </button>

                  {showAuditLogs && (
                    <div className="max-h-36 overflow-y-auto space-y-1.5 scrollbar-none">
                      {auditLogs.length === 0 ? (
                        <p className="text-[11px] text-slate-500">No events logged yet.</p>
                      ) : (
                        auditLogs.slice(0, 12).map((log) => (
                          <div key={log.id} className="text-[11px] bg-[#131a2a] border border-slate-800 rounded-lg px-2.5 py-1.5">
                            <span className="font-mono text-slate-400">{new Date(log.timestamp).toLocaleTimeString()}</span>{' '}
                            <span className="font-semibold text-slate-200">{log.status}:</span>{' '}
                            <span className="text-slate-400">{log.detail}</span>
                          </div>
                        ))
                      )}
                    </div>
                  )}

                  {import.meta.env.DEV && (
                    <div className="border-t border-slate-800 pt-2">
                      <button
                        type="button"
                        onClick={() => setShowSimulator((v) => !v)}
                        className="text-[10px] font-mono uppercase text-amber-300 cursor-pointer"
                      >
                        {showSimulator ? 'Hide' : 'Show'} Dev Simulator (Local Only)
                      </button>
                      {showSimulator && (
                        <div className="grid grid-cols-2 gap-2 mt-2">
                          <button type="button" onClick={() => DailyCheckInManager.resetSimulation()} className="py-2 rounded-lg bg-slate-800 text-xs text-emerald-300 font-semibold cursor-pointer">
                            Reset Today
                          </button>
                          <button type="button" onClick={() => DailyCheckInManager.simulateMissedDays(2)} className="py-2 rounded-lg bg-slate-800 text-xs text-amber-300 font-semibold cursor-pointer">
                            Simulate 2d
                          </button>
                          <button type="button" onClick={() => DailyCheckInManager.simulateMissedDays(3)} className="py-2 rounded-lg bg-slate-800 text-xs text-amber-300 font-semibold cursor-pointer">
                            Simulate 3d
                          </button>
                          <button type="button" onClick={() => DailyCheckInManager.simulateMissedDays(7)} className="py-2 rounded-lg bg-rose-950 text-xs text-rose-200 font-semibold cursor-pointer">
                            Simulate 7d
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </SurfaceCard>

      {/* Primary Ecosystem Shortcuts */}
      <div className="space-y-2.5">
        <button
          type="button"
          onClick={() => setScreen('assistant')}
          className="w-full text-left bg-[#0d121d] hover:bg-[#131a2a] border border-indigo-500/30 rounded-3xl p-4 flex items-center gap-3.5 transition-colors cursor-pointer"
        >
          <div className="w-11 h-11 rounded-2xl bg-indigo-500/15 border border-indigo-400/35 flex items-center justify-center text-indigo-300 shrink-0">
            <BrainCircuit className="w-5 h-5" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-black text-slate-50">Achyuta AI Companion</p>
            <p className="text-xs text-slate-400 truncate">Streaming safety guidance, helplines &amp; timers</p>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
        </button>

        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => setScreen('circle')}
            className="text-left bg-[#0d121d] hover:bg-[#131a2a] border border-slate-800 rounded-3xl p-4 space-y-2 transition-colors cursor-pointer"
          >
            <Users className="w-5 h-5 text-emerald-400" />
            <div>
              <p className="text-sm font-bold text-slate-50">Safety Circle</p>
              <p className="text-[11px] text-slate-400">{activeContacts.length} contact{activeContacts.length === 1 ? '' : 's'}</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setScreen('resources')}
            className="text-left bg-[#0d121d] hover:bg-[#131a2a] border border-slate-800 rounded-3xl p-4 space-y-2 transition-colors cursor-pointer"
          >
            <PhoneCall className="w-5 h-5 text-rose-400" />
            <div>
              <p className="text-sm font-bold text-slate-50">Emergency Help</p>
              <p className="text-[11px] text-slate-400">Helplines, QR &amp; maps</p>
            </div>
          </button>
        </div>
      </div>
    </motion.div>
  );
}
