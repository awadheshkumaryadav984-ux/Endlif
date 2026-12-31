import React, { useState } from 'react';
import { motion } from 'motion/react';
import { ShieldCheck, Globe, User, Mail, Lock, ArrowRight, AlertTriangle } from 'lucide-react';
import { COUNTRY_HELPLINE_PRESETS, getSavedCountryCode, saveCountryPreset } from '../data/emergencyHelplines';
import { useFirebaseAuth } from '../contexts/FirebaseContext';
import { SecureStorage } from '../utils/security';

interface OnboardingModalProps {
  onComplete: (data: { name: string; countryCode: string; email?: string }) => void;
}

export default function OnboardingModal({ onComplete }: OnboardingModalProps) {
  const { signInAsGuest, signInWithEmail, signUpWithEmail, signInWithGoogle, isSigningIn, authError, clearAuthError } =
    useFirebaseAuth();

  const [mode, setMode] = useState<'quick' | 'email_signup' | 'email_signin'>('quick');
  const [name, setName] = useState('');
  const [countryCode, setCountryCode] = useState(() => getSavedCountryCode() || 'IN');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const selectedCountry =
    COUNTRY_HELPLINE_PRESETS.find((c) => c.code === countryCode) || COUNTRY_HELPLINE_PRESETS[0];

  const finishOnboarding = (finalName: string, finalEmail?: string) => {
    const cleanName = finalName.trim() || 'User';
    saveCountryPreset(countryCode);
    try {
      const existingRaw = SecureStorage.getItem('endlif_user_profile');
      const existing = existingRaw ? JSON.parse(existingRaw) : {};
      SecureStorage.setItem(
        'endlif_user_profile',
        JSON.stringify({
          ...existing,
          name: cleanName,
          ...(finalEmail ? { email: finalEmail.trim().toLowerCase() } : {}),
        })
      );
      localStorage.setItem('endlif_onboarding_complete', 'true');
    } catch {
      // Safe fallback
    }
    onComplete({ name: cleanName, countryCode, email: finalEmail?.trim() || undefined });
  };

  const handleQuickStart = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    clearAuthError();
    const cleanName = name.trim();
    if (!cleanName) {
      setLocalError('Please enter your name so guardians can recognize you.');
      return;
    }

    // Quietly create a Guest session if possible so UID-based push & cloud sync work seamlessly.
    // Even if Anonymous auth isn't enabled yet or device is offline, let the user right into the app!
    await signInAsGuest(cleanName).catch(() => null);
    finishOnboarding(cleanName, email || undefined);
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    clearAuthError();

    if (!email.trim() || !password) {
      setLocalError('Please enter both your email and password.');
      return;
    }

    if (mode === 'email_signup') {
      const cleanName = name.trim() || email.split('@')[0];
      const user = await signUpWithEmail(email, password, cleanName);
      if (user) {
        finishOnboarding(cleanName, email);
      }
    } else {
      const user = await signInWithEmail(email, password);
      if (user) {
        finishOnboarding(user.displayName || name || email.split('@')[0], user.email || email);
      }
    }
  };

  const handleGoogle = async () => {
    setLocalError(null);
    clearAuthError();
    const user = await signInWithGoogle();
    if (user) {
      finishOnboarding(user.displayName || name || 'User', user.email || undefined);
    }
  };

  const displayError = localError || authError;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
      className="fixed inset-0 z-[140] bg-[#07090f]/95 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto"
    >
      <motion.div
        initial={{ opacity: 0, y: 18, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        className="w-full max-w-md bg-[#0d121d] border border-slate-800 rounded-[28px] p-6 shadow-2xl text-left space-y-5 my-auto"
      >
        {/* Brand Header */}
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-indigo-500/20 border border-indigo-500/35 flex items-center justify-center text-indigo-300 shrink-0">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <h1 id="onboarding-title" className="text-xl font-black text-slate-50 tracking-tight leading-tight">
              Welcome to Endlif
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Personal safety, ready in 10 seconds.
            </p>
          </div>
        </div>

        {/* Mode Switcher */}
        <div className="grid grid-cols-3 gap-1 bg-[#07090f] p-1 rounded-xl border border-slate-800 text-[11px] font-black">
          <button
            type="button"
            onClick={() => {
              setMode('quick');
              setLocalError(null);
              clearAuthError();
            }}
            className={`py-2 rounded-lg transition-all cursor-pointer ${
              mode === 'quick'
                ? 'bg-[#1a2337] text-slate-50 border border-slate-700'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            }`}
          >
            Quick Start
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('email_signup');
              setLocalError(null);
              clearAuthError();
            }}
            className={`py-2 rounded-lg transition-all cursor-pointer ${
              mode === 'email_signup'
                ? 'bg-[#1a2337] text-slate-50 border border-slate-700'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            }`}
          >
            Create Account
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('email_signin');
              setLocalError(null);
              clearAuthError();
            }}
            className={`py-2 rounded-lg transition-all cursor-pointer ${
              mode === 'email_signin'
                ? 'bg-[#1a2337] text-slate-50 border border-slate-700'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            }`}
          >
            Sign In
          </button>
        </div>

        {/* Shared Country Selector */}
        <div className="space-y-1.5">
          <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
            <Globe className="w-3.5 h-3.5 text-indigo-400" />
            Country (sets emergency numbers)
          </label>
          <select
            value={countryCode}
            onChange={(e) => setCountryCode(e.target.value)}
            className="w-full bg-[#131a2a] border border-slate-700/80 focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-xs font-bold text-slate-100 outline-none cursor-pointer"
          >
            {COUNTRY_HELPLINE_PRESETS.map((c) => (
              <option key={c.code} value={c.code}>
                {c.flag} {c.name} — Emergency {c.numbers.unified}
              </option>
            ))}
          </select>
          <p className="text-[10px] font-mono text-emerald-400">
            Active emergency line: {selectedCountry.numbers.unified} • Ambulance: {selectedCountry.numbers.ambulance}
          </p>
        </div>

        {/* Forms */}
        {mode === 'quick' ? (
          <form onSubmit={handleQuickStart} className="space-y-3.5">
            <div className="space-y-1.5">
              <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-indigo-400" />
                Your Name
              </label>
              <input
                type="text"
                required
                placeholder="Enter your name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full bg-[#131a2a] border border-slate-700/80 focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-xs font-bold text-slate-100 outline-none placeholder:text-slate-500"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
                <Mail className="w-3.5 h-3.5 text-slate-500" />
                Email (optional)
              </label>
              <input
                type="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full bg-[#131a2a] border border-slate-700/80 focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-xs font-bold text-slate-100 outline-none placeholder:text-slate-500"
              />
            </div>

            {displayError && (
              <p className="text-[11px] text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-xl px-3 py-2">
                {displayError}
              </p>
            )}

            <button
              type="submit"
              disabled={isSigningIn}
              className="w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 cursor-pointer transition-all active:scale-[0.99] disabled:opacity-60"
            >
              <span>{isSigningIn ? 'Setting up…' : 'Open Endlif'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        ) : (
          <form onSubmit={handleEmailSubmit} className="space-y-3">
            {mode === 'email_signup' && (
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-indigo-400" />
                  Your Name
                </label>
                <input
                  type="text"
                  required
                  placeholder="Enter your name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full bg-[#131a2a] border border-slate-700/80 focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-xs font-bold text-slate-100 outline-none placeholder:text-slate-500"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
                <Mail className="w-3.5 h-3.5 text-indigo-400" />
                Email Address
              </label>
              <input
                type="email"
                required
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full bg-[#131a2a] border border-slate-700/80 focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-xs font-bold text-slate-100 outline-none placeholder:text-slate-500"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-indigo-400" />
                Password
              </label>
              <input
                type="password"
                required
                minLength={6}
                placeholder="Minimum 6 characters"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full bg-[#131a2a] border border-slate-700/80 focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-xs font-bold text-slate-100 outline-none placeholder:text-slate-500"
              />
            </div>

            {displayError && (
              <p className="text-[11px] text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-xl px-3 py-2">
                {displayError}
              </p>
            )}

            <button
              type="submit"
              disabled={isSigningIn}
              className="w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 cursor-pointer transition-all disabled:opacity-60"
            >
              <span>
                {isSigningIn
                  ? 'Please wait…'
                  : mode === 'email_signup'
                  ? 'Create Account & Start'
                  : 'Sign In & Start'}
              </span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        )}

        {/* Optional Google Button */}
        <div className="pt-1 space-y-3">
          <div className="flex items-center gap-3">
            <span className="h-px flex-1 bg-slate-800" />
            <span className="text-[10px] font-mono uppercase text-slate-500">or</span>
            <span className="h-px flex-1 bg-slate-800" />
          </div>

          <button
            type="button"
            disabled={isSigningIn}
            onClick={handleGoogle}
            className="w-full py-2.5 rounded-xl bg-[#131a2a] hover:bg-[#1a2337] border border-slate-700 text-slate-100 text-xs font-bold cursor-pointer transition-colors disabled:opacity-60"
          >
            Continue with Google
          </button>
        </div>

        {/* Store-required Emergency Disclaimer */}
        <div className="bg-amber-500/10 border border-amber-500/25 rounded-xl p-3 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <p className="text-[10.5px] text-amber-100/90 leading-relaxed">
            Endlif helps you reach trusted guardians faster, but does not replace official emergency
            services. In immediate danger, dial <strong>{selectedCountry.numbers.unified}</strong> directly.
          </p>
        </div>
      </motion.div>
    </div>
  );
}
