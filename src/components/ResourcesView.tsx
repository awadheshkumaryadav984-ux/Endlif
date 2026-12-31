import React, { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Phone,
  ShieldAlert,
  HeartPulse,
  Flame,
  AlertTriangle,
  Users,
  MapPin,
  Share2,
  Copy,
  Check,
  RefreshCw,
  ExternalLink,
  QrCode,
  Settings,
  X,
  Siren,
  Navigation,
  MessageSquare,
  Globe,
  Brain,
} from 'lucide-react';
import type { Contact } from '../types';
import RealQrCode from './RealQrCode';
import { SurfaceCard, StatusBadge } from './ui';
import {
  COUNTRY_HELPLINE_PRESETS,
  getActiveHelplines,
  saveCountryPreset,
  saveCustomHelplines,
  type HelplineNumbers,
} from '../data/emergencyHelplines';

interface ResourcesViewProps {
  contacts?: Contact[];
  onSosTrigger?: () => void;
}

interface GpsFix {
  lat: number;
  lng: number;
  accuracy: number;
  timestamp: string;
}

function formatCoord(value: number, posLabel: string, negLabel: string): string {
  return `${Math.abs(value).toFixed(6)}° ${value >= 0 ? posLabel : negLabel}`;
}

export default function ResourcesView({ contacts = [], onSosTrigger }: ResourcesViewProps) {
  const [helplineState, setHelplineState] = useState(() => getActiveHelplines());
  const { country, numbers } = helplineState;

  // Real GPS fix — starts null (never fabricates San Francisco or ±3m)
  const [gps, setGps] = useState<GpsFix | null>(null);
  const [gpsStatus, setGpsStatus] = useState<'idle' | 'locating' | 'ready' | 'error'>('idle');
  const [gpsError, setGpsError] = useState<string>('');

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showQr, setShowQr] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [draftNumbers, setDraftNumbers] = useState<HelplineNumbers>(numbers);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 3000);
  }, []);

  const refreshGps = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsStatus('error');
      setGpsError('Geolocation is not supported in this browser.');
      return;
    }
    setGpsStatus('locating');
    setGpsError('');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGps({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: Math.round(pos.coords.accuracy || 0),
          timestamp: new Date().toISOString(),
        });
        setGpsStatus('ready');
      },
      (err) => {
        setGpsStatus('error');
        setGpsError(err.message || 'Location permission denied or unavailable.');
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    );
  }, []);

  useEffect(() => {
    refreshGps();
    const syncHelplines = () => setHelplineState(getActiveHelplines());
    window.addEventListener('endlif_helplines_updated', syncHelplines);
    return () => window.removeEventListener('endlif_helplines_updated', syncHelplines);
  }, [refreshGps]);

  useEffect(() => {
    if (!showSettings) return;
    setDraftNumbers(numbers);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowSettings(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showSettings, numbers]);

  const mapsUrl = gps ? `https://www.google.com/maps?q=${gps.lat.toFixed(6)},${gps.lng.toFixed(6)}` : '';
  const appleMapsUrl = gps ? `https://maps.apple.com/?q=${gps.lat.toFixed(6)},${gps.lng.toFixed(6)}` : '';
  const emergencyText = gps
    ? `🚨 Emergency location (via Endlif)\nLat: ${gps.lat.toFixed(6)}, Lng: ${gps.lng.toFixed(6)} (±${gps.accuracy}m)\nMaps: ${mapsUrl}\nTime: ${new Date().toLocaleTimeString()}`
    : '🚨 Emergency alert (via Endlif) — GPS unavailable right now. Please call me immediately.';

  const copyText = async (value: string, key: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      showToast(`${label} copied.`);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2200);
    } catch {
      showToast('Copy failed — please select and copy manually.');
    }
  };

  const handleNativeShare = async () => {
    if (!gps) {
      refreshGps();
      showToast('Enable location first to share GPS coordinates.');
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({ title: 'My Emergency Location', text: emergencyText, url: mapsUrl });
        return;
      } catch {
        // Fall back to clipboard
      }
    }
    copyText(emergencyText, 'share', 'Location alert');
  };

  const handleCountryChange = (code: string) => {
    const preset = saveCountryPreset(code);
    setHelplineState({ country: preset, numbers: { ...preset.numbers } });
    showToast(`Helplines switched to ${preset.name}.`);
  };

  const handleSaveCustom = (e: React.FormEvent) => {
    e.preventDefault();
    saveCustomHelplines(country.code, draftNumbers);
    setHelplineState({ country, numbers: { ...draftNumbers } });
    setShowSettings(false);
    showToast('Custom emergency numbers saved.');
  };

  const primaryPhone = contacts.find((c) => c.phone && c.consentGiven !== false)?.phone?.replace(/[^\d+]/g, '');
  const smsHref = `sms:${primaryPhone || ''}?body=${encodeURIComponent(emergencyText)}`;

  const helplineCards: Array<{ key: keyof HelplineNumbers; label: string; desc: string; icon: React.ReactNode; tone: string }> = [
    { key: 'unified', label: 'Emergency', desc: 'All-in-one dispatch', icon: <Siren className="w-5 h-5" />, tone: 'bg-rose-950/55 border-rose-500/45 text-rose-200' },
    { key: 'police', label: 'Police', desc: 'Law enforcement', icon: <ShieldAlert className="w-5 h-5" />, tone: 'bg-[#0d121d] border-indigo-500/35 text-indigo-300' },
    { key: 'ambulance', label: 'Ambulance', desc: 'Medical response', icon: <HeartPulse className="w-5 h-5" />, tone: 'bg-[#0d121d] border-emerald-500/35 text-emerald-300' },
    { key: 'fire', label: 'Fire', desc: 'Fire & rescue', icon: <Flame className="w-5 h-5" />, tone: 'bg-[#0d121d] border-orange-500/35 text-orange-300' },
    { key: 'women', label: "Women's Line", desc: 'Safety & support', icon: <ShieldAlert className="w-5 h-5" />, tone: 'bg-[#0d121d] border-fuchsia-500/35 text-fuchsia-300' },
    { key: 'child', label: 'Childline', desc: 'Child protection', icon: <Users className="w-5 h-5" />, tone: 'bg-[#0d121d] border-sky-500/35 text-sky-300' },
    { key: 'disaster', label: 'Disaster', desc: 'Rescue & relief', icon: <AlertTriangle className="w-5 h-5" />, tone: 'bg-[#0d121d] border-amber-500/35 text-amber-300' },
    { key: 'mentalHealth', label: 'Crisis / Mental Health', desc: '24/7 confidential', icon: <Brain className="w-5 h-5" />, tone: 'bg-[#0d121d] border-teal-500/35 text-teal-300' },
  ];

  const nearbyLinks = [
    { label: 'Hospitals', query: 'hospitals near me', icon: <HeartPulse className="w-4 h-4 text-emerald-400" /> },
    { label: 'Police Stations', query: 'police station near me', icon: <ShieldAlert className="w-4 h-4 text-indigo-400" /> },
    { label: '24/7 Pharmacies', query: '24 hour pharmacy near me', icon: <Navigation className="w-4 h-4 text-amber-400" /> },
    { label: 'Public Transit', query: 'metro or bus station near me', icon: <MapPin className="w-4 h-4 text-sky-400" /> },
  ];

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      className="flex flex-col p-4 sm:p-6 pb-28 max-w-[600px] mx-auto w-full space-y-5 mt-16 text-slate-100"
    >
      {/* Header & Country Selector */}
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-black text-slate-50 tracking-tight">Emergency Help</h2>
          <p className="text-xs text-slate-400 mt-0.5">Verified regional helplines &amp; real GPS sharing</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {onSosTrigger && (
            <button
              type="button"
              onClick={onSosTrigger}
              className="h-9 px-3 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer"
            >
              <Siren className="w-3.5 h-3.5" /> SOS
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowSettings(true)}
            aria-label="Customize helpline numbers"
            className="w-9 h-9 rounded-xl bg-[#131a2a] hover:bg-[#1a2337] border border-slate-700/80 text-slate-200 flex items-center justify-center cursor-pointer"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Country Preset Pills */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
        <Globe className="w-4 h-4 text-slate-400 shrink-0" />
        {COUNTRY_HELPLINE_PRESETS.map((preset) => (
          <button
            key={preset.code}
            type="button"
            onClick={() => handleCountryChange(preset.code)}
            className={`shrink-0 px-3 py-1.5 rounded-full border text-xs font-bold transition-colors cursor-pointer ${
              country.code === preset.code
                ? 'bg-indigo-600 border-indigo-400/50 text-white'
                : 'bg-[#0d121d] border-slate-800 text-slate-300 hover:border-slate-600'
            }`}
          >
            {preset.flag} {preset.code}
          </button>
        ))}
      </div>

      {/* One-Tap Direct Dial Helplines */}
      <div className="grid grid-cols-2 gap-2.5">
        {helplineCards.map((item) => {
          const num = numbers[item.key];
          const clean = num.replace(/[^\d+]/g, '');
          return (
            <a
              key={item.key}
              href={`tel:${clean}`}
              onClick={() => showToast(`Opening dialer for ${item.label} (${num})`)}
              className={`rounded-2xl border p-3.5 flex items-center justify-between gap-2 transition-all active:scale-[0.98] hover:brightness-110 ${item.tone}`}
            >
              <div className="min-w-0">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-300 truncate">{item.label}</p>
                <p className="text-lg font-black font-mono tabular-nums text-white mt-0.5 truncate">{num}</p>
                <p className="text-[10px] text-slate-400 truncate">{item.desc}</p>
              </div>
              <div className="w-9 h-9 rounded-xl bg-black/25 flex items-center justify-center shrink-0">
                <Phone className="w-4 h-4" />
              </div>
            </a>
          );
        })}
      </div>

      {/* Real GPS Location & Sharing Center */}
      <SurfaceCard padding="md" className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MapPin className="w-4.5 h-4.5 text-indigo-400" />
            <h3 className="text-xs font-black text-slate-200 uppercase tracking-wider font-mono">
              Live GPS &amp; Location Share
            </h3>
          </div>
          <div className="flex items-center gap-2">
            <StatusBadge
              tone={gpsStatus === 'ready' ? 'safe' : gpsStatus === 'locating' ? 'accent' : 'warning'}
              dot
              pulse={gpsStatus === 'locating'}
            >
              {gpsStatus === 'ready' && gps ? `±${gps.accuracy}m` : gpsStatus === 'locating' ? 'Locating' : 'No Fix'}
            </StatusBadge>
            <button
              type="button"
              onClick={refreshGps}
              aria-label="Refresh GPS location"
              className="w-8 h-8 rounded-lg bg-[#131a2a] hover:bg-[#1a2337] border border-slate-700/80 text-slate-200 flex items-center justify-center cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${gpsStatus === 'locating' ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {gps ? (
          <>
            <div className="grid grid-cols-2 gap-2.5 font-mono">
              <div className="bg-[#131a2a] border border-slate-800 rounded-xl p-3">
                <span className="text-[10px] uppercase text-slate-400 block">Latitude</span>
                <span className="text-sm font-bold tabular-nums text-white">{formatCoord(gps.lat, 'N', 'S')}</span>
              </div>
              <div className="bg-[#131a2a] border border-slate-800 rounded-xl p-3">
                <span className="text-[10px] uppercase text-slate-400 block">Longitude</span>
                <span className="text-sm font-bold tabular-nums text-white">{formatCoord(gps.lng, 'E', 'W')}</span>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <button
                type="button"
                onClick={handleNativeShare}
                className="h-10 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Share2 className="w-3.5 h-3.5" /> Share
              </button>
              <button
                type="button"
                onClick={() => copyText(mapsUrl, 'link', 'Maps link')}
                className="h-10 rounded-xl bg-[#131a2a] hover:bg-[#1a2337] border border-slate-700/80 text-slate-100 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {copiedKey === 'link' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                Copy Link
              </button>
              <a
                href={smsHref}
                className="h-10 rounded-xl bg-[#131a2a] hover:bg-[#1a2337] border border-slate-700/80 text-slate-100 text-xs font-bold flex items-center justify-center gap-1.5"
              >
                <MessageSquare className="w-3.5 h-3.5 text-emerald-400" /> SMS
              </a>
              <button
                type="button"
                onClick={() => setShowQr((v) => !v)}
                className={`h-10 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer ${
                  showQr
                    ? 'bg-indigo-500/20 border-indigo-400/50 text-indigo-200'
                    : 'bg-[#131a2a] hover:bg-[#1a2337] border-slate-700/80 text-slate-100'
                }`}
              >
                <QrCode className="w-3.5 h-3.5" /> QR Code
              </button>
            </div>

            {showQr && (
              <div className="flex flex-col items-center gap-2 pt-2">
                <div className="bg-white p-3.5 rounded-2xl border-4 border-slate-800 shadow-lg">
                  <RealQrCode value={mapsUrl} size={160} label="Scannable Google Maps location QR code" />
                </div>
                <p className="text-[11px] text-slate-400 text-center max-w-xs">
                  First responders can scan this QR code with any phone camera to open your exact coordinates.
                </p>
              </div>
            )}

            <div className="flex items-center gap-2 pt-1">
              <a
                href={mapsUrl}
                target="_blank"
                rel="noreferrer noopener"
                className="flex-1 h-9 rounded-xl bg-[#131a2a] hover:bg-[#1a2337] border border-slate-800 text-xs font-semibold text-indigo-300 flex items-center justify-center gap-1.5"
              >
                <ExternalLink className="w-3.5 h-3.5" /> Google Maps
              </a>
              <a
                href={appleMapsUrl}
                target="_blank"
                rel="noreferrer noopener"
                className="flex-1 h-9 rounded-xl bg-[#131a2a] hover:bg-[#1a2337] border border-slate-800 text-xs font-semibold text-slate-300 flex items-center justify-center gap-1.5"
              >
                <ExternalLink className="w-3.5 h-3.5" /> Apple Maps
              </a>
            </div>
          </>
        ) : (
          <div className="rounded-xl bg-amber-950/35 border border-amber-500/35 p-3.5 text-xs text-amber-200 space-y-2">
            <p className="font-semibold">
              {gpsStatus === 'locating'
                ? 'Acquiring real GPS coordinates from your device…'
                : gpsError || 'Location permission is required to display and share coordinates or a QR code.'}
            </p>
            {gpsStatus !== 'locating' && (
              <button
                type="button"
                onClick={refreshGps}
                className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs cursor-pointer"
              >
                Retry GPS Fix
              </button>
            )}
          </div>
        )}
      </SurfaceCard>

      {/* Real Nearby Facilities Deep-Links (Zero Fake Hospitals) */}
      <SurfaceCard padding="md" className="space-y-3">
        <h3 className="text-xs font-black text-slate-300 uppercase tracking-wider font-mono">
          Find Nearby Emergency Places
        </h3>
        <div className="grid grid-cols-2 gap-2">
          {nearbyLinks.map((place) => {
            const href = gps
              ? `https://www.google.com/maps/search/${encodeURIComponent(place.query)}/@${gps.lat.toFixed(5)},${gps.lng.toFixed(5)},14z`
              : `https://www.google.com/maps/search/${encodeURIComponent(place.query)}`;
            return (
              <a
                key={place.label}
                href={href}
                target="_blank"
                rel="noreferrer noopener"
                className="h-11 px-3 rounded-xl bg-[#131a2a] hover:bg-[#1a2337] border border-slate-800 text-xs font-bold text-slate-100 flex items-center gap-2 transition-colors"
              >
                {place.icon}
                <span className="truncate">{place.label}</span>
              </a>
            );
          })}
        </div>
      </SurfaceCard>

      {/* Accessible Custom Helplines Modal */}
      <AnimatePresence>
        {showSettings && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="helpline-settings-title"
            className="fixed inset-0 z-[120] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
            onClick={() => setShowSettings(false)}
          >
            <motion.form
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              onSubmit={handleSaveCustom}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md bg-[#0d121d] border border-slate-700 rounded-3xl p-5 space-y-4 max-h-[88vh] overflow-y-auto shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <h3 id="helpline-settings-title" className="text-base font-black text-slate-50">
                  Custom Helplines ({country.flag} {country.code})
                </h3>
                <button
                  type="button"
                  onClick={() => setShowSettings(false)}
                  aria-label="Close helpline settings"
                  className="w-8 h-8 rounded-full bg-[#131a2a] text-slate-300 flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                {helplineCards.map((item) => (
                  <label key={item.key} className="space-y-1 text-left block">
                    <span className="text-[10px] font-mono uppercase text-slate-400 font-bold">{item.label}</span>
                    <input
                      type="tel"
                      value={draftNumbers[item.key]}
                      onChange={(e) =>
                        setDraftNumbers((prev) => ({ ...prev, [item.key]: e.target.value }))
                      }
                      className="w-full h-10 px-3 rounded-xl bg-[#131a2a] border border-slate-700 text-sm font-mono text-white outline-none focus:border-indigo-400"
                    />
                  </label>
                ))}
              </div>

              <div className="flex items-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    const preset = saveCountryPreset(country.code);
                    setDraftNumbers({ ...preset.numbers });
                    setHelplineState({ country: preset, numbers: { ...preset.numbers } });
                    setShowSettings(false);
                    showToast('Reset to regional defaults.');
                  }}
                  className="flex-1 h-11 rounded-xl bg-[#131a2a] hover:bg-[#1a2337] border border-slate-700 text-xs font-bold text-slate-300 cursor-pointer"
                >
                  Reset Defaults
                </button>
                <button
                  type="submit"
                  className="flex-1 h-11 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-bold text-white cursor-pointer"
                >
                  Save Numbers
                </button>
              </div>
            </motion.form>
          </div>
        )}
      </AnimatePresence>

      {/* Toast */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[140] bg-[#131a2a] border border-slate-700 text-slate-100 text-xs font-semibold px-4 py-2.5 rounded-xl shadow-2xl"
        >
          {toast}
        </div>
      )}
    </motion.div>
  );
}
