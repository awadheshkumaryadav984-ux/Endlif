import React from 'react';
import ReactMarkdown from 'react-markdown';
import {
  BrainCircuit,
  Copy,
  Check,
  Volume2,
  Square,
  RotateCcw,
  ExternalLink,
  Siren,
  Phone,
  Timer,
  Navigation,
  Share2,
  ShieldCheck,
  AlertTriangle,
  Globe,
} from 'lucide-react';
import type { AchyutaAction, AchyutaMessage, AchyutaSafetyLevel } from './types';

interface AchyutaMessageBubbleProps {
  message: AchyutaMessage;
  isSpeaking: boolean;
  onToggleSpeak: (msg: AchyutaMessage) => void;
  onCopy: (text: string, id: string) => void;
  copiedId: string | null;
  onAction: (action: AchyutaAction) => void;
  onRetry?: () => void;
}

const SAFETY_STYLES: Record<AchyutaSafetyLevel, { border: string; badge: string; label: string }> = {
  normal: {
    border: 'border-slate-800/90',
    badge: 'bg-slate-800 text-slate-300 border-slate-700',
    label: 'Guidance',
  },
  caution: {
    border: 'border-amber-500/40',
    badge: 'bg-amber-500/15 text-amber-300 border-amber-400/35',
    label: 'Caution',
  },
  warning: {
    border: 'border-orange-500/50',
    badge: 'bg-orange-500/15 text-orange-300 border-orange-400/40',
    label: 'Warning',
  },
  critical: {
    border: 'border-rose-500/60',
    badge: 'bg-rose-500/20 text-rose-200 border-rose-400/50',
    label: 'Critical Safety',
  },
};

function ActionIcon({ type }: { type: AchyutaAction['type'] }) {
  switch (type) {
    case 'sos':
      return <Siren className="w-3.5 h-3.5 shrink-0" />;
    case 'call':
      return <Phone className="w-3.5 h-3.5 shrink-0" />;
    case 'timer':
      return <Timer className="w-3.5 h-3.5 shrink-0" />;
    case 'share':
      return <Share2 className="w-3.5 h-3.5 shrink-0" />;
    case 'navigate':
      return <Navigation className="w-3.5 h-3.5 shrink-0" />;
    default:
      return <ShieldCheck className="w-3.5 h-3.5 shrink-0" />;
  }
}

export function AchyutaMessageBubble({
  message,
  isSpeaking,
  onToggleSpeak,
  onCopy,
  copiedId,
  onAction,
  onRetry,
}: AchyutaMessageBubbleProps) {
  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-indigo-600 text-white px-4 py-3 text-sm leading-relaxed shadow-md shadow-indigo-950/40">
          <p className="whitespace-pre-wrap break-words">{message.text}</p>
        </div>
      </div>
    );
  }

  const level = message.safetyLevel || 'normal';
  const style = SAFETY_STYLES[level];
  const hasSources = Array.isArray(message.groundingSources) && message.groundingSources.length > 0;

  return (
    <div className="flex items-start gap-2.5">
      <div
        className={`w-8 h-8 rounded-xl shrink-0 flex items-center justify-center border mt-0.5 ${
          level === 'critical'
            ? 'bg-rose-500/20 border-rose-400/40 text-rose-300'
            : 'bg-indigo-500/15 border-indigo-400/35 text-indigo-300'
        }`}
      >
        {level === 'critical' ? <AlertTriangle className="w-4 h-4" /> : <BrainCircuit className="w-4 h-4" />}
      </div>

      <div className={`flex-1 min-w-0 rounded-2xl rounded-tl-sm bg-[#0d121d] border ${style.border} p-4 space-y-3 shadow-md shadow-black/20`}>
        {/* Top Meta Bar */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[11px] font-bold text-slate-200">Achyuta AI</span>
            <span className={`px-2 py-0.5 rounded-full border text-[10px] font-mono font-bold uppercase tracking-wider ${style.badge}`}>
              {style.label}
            </span>
            {hasSources && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-emerald-300 text-[10px] font-mono font-bold uppercase">
                <Globe className="w-2.5 h-2.5" /> Grounded
              </span>
            )}
          </div>
          {message.model && message.model !== 'none' && (
            <span className="text-[10px] font-mono text-slate-500">{message.model}</span>
          )}
        </div>

        {/* Tactical Summary */}
        {message.tacticalSummary && level !== 'normal' && (
          <div
            className={`text-xs font-semibold px-3 py-2 rounded-xl border ${
              level === 'critical'
                ? 'bg-rose-950/50 border-rose-500/35 text-rose-200'
                : 'bg-amber-950/40 border-amber-500/30 text-amber-200'
            }`}
          >
            {message.tacticalSummary}
          </div>
        )}

        {/* Markdown Body */}
        <div className="text-sm text-slate-100 leading-relaxed space-y-2 [&_p]:mb-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:space-y-1 [&_strong]:text-white [&_strong]:font-bold [&_a]:text-indigo-300 [&_a]:underline [&_code]:bg-slate-800 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:rounded [&_code]:text-xs">
          {message.text ? (
            <ReactMarkdown>{message.text}</ReactMarkdown>
          ) : (
            <span className="text-slate-400 italic text-xs">Thinking…</span>
          )}
          {message.isStreaming && (
            <span className="inline-block w-2 h-4 bg-indigo-400 animate-pulse ml-1 align-middle rounded-xs" />
          )}
        </div>

        {/* Verified Error Notice */}
        {message.error && (
          <p className="text-[11px] text-amber-300 bg-amber-950/40 border border-amber-500/30 rounded-xl px-3 py-2">
            {message.error}
          </p>
        )}

        {/* Verified Grounding Sources */}
        {hasSources && (
          <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
            <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold">
              Sources
            </span>
            <div className="flex flex-wrap gap-1.5">
              {message.groundingSources!.map((src, i) => (
                <a
                  key={`${src.uri}_${i}`}
                  href={src.uri}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#131a2a] hover:bg-[#1a2337] border border-slate-700/80 text-[11px] text-indigo-300 transition-colors max-w-[240px] truncate"
                >
                  <ExternalLink className="w-3 h-3 shrink-0" />
                  <span className="truncate">{src.title}</span>
                </a>
              ))}
            </div>
          </div>
        )}

        {/* Action Workflow Chips */}
        {Array.isArray(message.actions) && message.actions.length > 0 && !message.isStreaming && (
          <div className="flex flex-wrap gap-2 pt-1">
            {message.actions.map((action) => {
              const isDanger = action.type === 'sos' || (action.type === 'call' && level === 'critical');
              const btnClass = isDanger
                ? 'bg-rose-600 hover:bg-rose-500 text-white border-rose-400/40'
                : 'bg-[#131a2a] hover:bg-[#1a2337] text-indigo-200 border-slate-700/80';

              if (action.type === 'call' && action.phone) {
                return (
                  <a
                    key={action.id}
                    href={`tel:${action.phone.replace(/[^\d+]/g, '')}`}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold transition-colors ${btnClass}`}
                  >
                    <ActionIcon type={action.type} />
                    <span>{action.label}</span>
                  </a>
                );
              }

              return (
                <button
                  key={action.id}
                  type="button"
                  onClick={() => onAction(action)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold transition-colors cursor-pointer ${btnClass}`}
                >
                  <ActionIcon type={action.type} />
                  <span>{action.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Message Utilities */}
        {!message.isStreaming && message.text && (
          <div className="flex items-center gap-1 pt-1 border-t border-slate-800/60">
            <button
              type="button"
              onClick={() => onCopy(message.text, message.id)}
              aria-label="Copy response"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] text-slate-400 hover:text-slate-100 hover:bg-slate-800/70 transition-colors cursor-pointer"
            >
              {copiedId === message.id ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedId === message.id ? 'Copied' : 'Copy'}</span>
            </button>
            <button
              type="button"
              onClick={() => onToggleSpeak(message)}
              aria-label={isSpeaking ? 'Stop reading aloud' : 'Read aloud'}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] transition-colors cursor-pointer ${
                isSpeaking
                  ? 'text-indigo-300 bg-indigo-500/15'
                  : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/70'
              }`}
            >
              {isSpeaking ? <Square className="w-3 h-3 fill-current" /> : <Volume2 className="w-3.5 h-3.5" />}
              <span>{isSpeaking ? 'Stop' : 'Speak'}</span>
            </button>
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                aria-label="Regenerate response"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] text-slate-400 hover:text-slate-100 hover:bg-slate-800/70 transition-colors cursor-pointer ml-auto"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Retry</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
