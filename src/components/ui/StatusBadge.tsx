import React from 'react';

type BadgeTone = 'neutral' | 'accent' | 'safe' | 'warning' | 'danger';

interface StatusBadgeProps {
  tone?: BadgeTone;
  dot?: boolean;
  pulse?: boolean;
  className?: string;
  children: React.ReactNode;
}

const TONE_CLASSES: Record<BadgeTone, { wrap: string; dot: string }> = {
  neutral: { wrap: 'bg-slate-800/80 border-slate-700/80 text-slate-300', dot: 'bg-slate-400' },
  accent: { wrap: 'bg-indigo-500/15 border-indigo-400/35 text-indigo-300', dot: 'bg-indigo-400' },
  safe: { wrap: 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300', dot: 'bg-emerald-400' },
  warning: { wrap: 'bg-amber-500/15 border-amber-400/35 text-amber-300', dot: 'bg-amber-400' },
  danger: { wrap: 'bg-rose-500/15 border-rose-400/40 text-rose-300', dot: 'bg-rose-400' },
};

export function StatusBadge({
  tone = 'neutral',
  dot = false,
  pulse = false,
  className = '',
  children,
}: StatusBadgeProps) {
  const styles = TONE_CLASSES[tone];
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[10px] font-mono font-bold uppercase tracking-wider leading-none ${styles.wrap} ${className}`}
    >
      {dot && (
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${styles.dot} ${pulse ? 'animate-pulse' : ''}`} />
      )}
      {children}
    </span>
  );
}
