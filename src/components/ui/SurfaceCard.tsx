import React from 'react';

type CardTone = 'default' | 'elevated' | 'accent' | 'safe' | 'warning' | 'danger';

interface SurfaceCardProps extends React.HTMLAttributes<HTMLDivElement> {
  tone?: CardTone;
  padding?: 'none' | 'sm' | 'md' | 'lg';
}

const TONE_CLASSES: Record<CardTone, string> = {
  default: 'bg-[#0d121d] border border-slate-800/80 text-slate-100',
  elevated: 'bg-[#131a2a] border border-slate-700/70 text-slate-100 shadow-lg shadow-black/25',
  accent: 'bg-gradient-to-br from-[#11172a] to-[#0d121d] border border-indigo-500/30 text-slate-100',
  safe: 'bg-gradient-to-br from-emerald-950/50 to-[#0d121d] border border-emerald-500/30 text-emerald-50',
  warning: 'bg-gradient-to-br from-amber-950/45 to-[#0d121d] border border-amber-500/35 text-amber-50',
  danger: 'bg-gradient-to-br from-rose-950/60 to-[#0d121d] border border-rose-500/40 text-rose-50',
};

const PADDING_CLASSES = {
  none: '',
  sm: 'p-3.5',
  md: 'p-5',
  lg: 'p-6',
};

export function SurfaceCard({
  tone = 'default',
  padding = 'md',
  className = '',
  children,
  ...rest
}: SurfaceCardProps) {
  return (
    <div
      className={`rounded-3xl transition-colors ${TONE_CLASSES[tone]} ${PADDING_CLASSES[padding]} ${className}`}
      {...rest}
    >
      {children}
    </div>
  );
}
