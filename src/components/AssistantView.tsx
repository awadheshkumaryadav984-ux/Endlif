import { apiUrl } from '../utils/api';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  BrainCircuit,
  Send,
  Square,
  Mic,
  MicOff,
  History,
  Plus,
  Siren,
  Phone,
  Share2,
  Timer,
  MapPin,
  X,
  CheckCircle2,
  Users,
} from 'lucide-react';
import type { Contact, Screen } from '../types';
import { useFirebaseAuth } from '../contexts/FirebaseContext';
import { AchyutaMessageBubble } from './achyuta/AchyutaMessageBubble';
import { AchyutaHistoryDrawer } from './achyuta/AchyutaHistoryDrawer';
import { QUICK_SAFETY_PROMPTS, buildOfflineSafetyResponse } from './achyuta/safetyWorkflows';
import {
  loadConversations,
  saveConversations,
  createNewConversation,
  deriveConversationTitle,
} from './achyuta/conversationStore';
import type {
  AchyutaAction,
  AchyutaConversation,
  AchyutaMessage,
  RealGpsFix,
} from './achyuta/types';

interface AssistantViewProps {
  setScreen: (screen: Screen) => void;
  onSosTrigger: () => void;
  contacts?: Contact[];
}

export default function AssistantView({
  setScreen,
  onSosTrigger,
  contacts = [],
}: AssistantViewProps) {
  const { user } = useFirebaseAuth();
  const uid = user?.uid || null;

  const [conversations, setConversations] = useState<AchyutaConversation[]>(() =>
    loadConversations(uid)
  );
  const [activeConvId, setActiveConvId] = useState<string>(() => {
    const initial = loadConversations(uid);
    return initial[0]?.id || '';
  });
  const [input, setInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Voice input / TTS output state
  const [isListening, setIsListening] = useState(false);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const recognitionRef = useRef<any>(null);

  // Real GPS fix (starts null — never invents coordinates)
  const [gpsFix, setGpsFix] = useState<RealGpsFix | null>(null);
  const [gpsState, setGpsState] = useState<'idle' | 'locating' | 'ready' | 'error'>('idle');

  // Stable Safety Check-In Timer state (single interval, not recreated per second)
  const [timerSecondsLeft, setTimerSecondsLeft] = useState<number>(0);
  const [timerExpired, setTimerExpired] = useState(false);
  const [isTimerRunning, setIsTimerRunning] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const activeConversation =
    conversations.find((c) => c.id === activeConvId) || conversations[0];
  const messages = activeConversation?.messages || [];

  const consentingCount = contacts.filter(
    (c) => c.consentGiven === true && c.optedIntoEmergency === true
  ).length;

  const showToast = useCallback((text: string) => {
    setToast(text);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3200);
  }, []);

  // Reload user-scoped conversations when auth user changes
  useEffect(() => {
    const loaded = loadConversations(uid);
    setConversations(loaded);
    setActiveConvId(loaded[0]?.id || '');
  }, [uid]);

  // Persist conversations
  useEffect(() => {
    saveConversations(conversations, uid);
  }, [conversations, uid]);

  // Auto-scroll to latest message
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, isStreaming]);

  // Acquire real GPS coordinates on mount (optional, non-blocking)
  const refreshLocation = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsState('error');
      return;
    }
    setGpsState('locating');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude, accuracy } = pos.coords;
        setGpsFix({
          lat: latitude,
          lng: longitude,
          accuracy: Math.round(accuracy || 0),
          timestamp: new Date().toISOString(),
          mapsUrl: `https://www.google.com/maps?q=${latitude.toFixed(6)},${longitude.toFixed(6)}`,
        });
        setGpsState('ready');
      },
      () => {
        setGpsState('error');
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 }
    );
  }, []);

  useEffect(() => {
    refreshLocation();
    return () => {
      abortRef.current?.abort();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
      try {
        recognitionRef.current?.stop();
      } catch {
        // Ignore stop errors
      }
    };
  }, [refreshLocation]);

  // Single stable interval for Safety Timer
  useEffect(() => {
    if (!isTimerRunning) return;
    const id = setInterval(() => {
      setTimerSecondsLeft((prev) => {
        if (prev <= 1) {
          clearInterval(id);
          setIsTimerRunning(false);
          setTimerExpired(true);
          if (window.navigator?.vibrate) {
            window.navigator.vibrate([250, 100, 250, 100, 400]);
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [isTimerRunning]);

  const startSafetyTimer = (minutes: number) => {
    setTimerExpired(false);
    setTimerSecondsLeft(Math.max(1, Math.round(minutes)) * 60);
    setIsTimerRunning(true);
    showToast(`Safety timer started for ${minutes} min.`);
  };

  const cancelSafetyTimer = () => {
    setIsTimerRunning(false);
    setTimerExpired(false);
    setTimerSecondsLeft(0);
    showToast('Safety timer cancelled.');
  };

  const formatTimer = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const shareLocation = async () => {
    if (!gpsFix) {
      refreshLocation();
      showToast('Acquiring GPS fix first — ensure location permission is enabled.');
      return;
    }
    const text = `My current location (via Endlif): ${gpsFix.mapsUrl}`;
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({ title: 'My Location (Endlif)', text, url: gpsFix.mapsUrl });
        showToast('Location shared.');
        return;
      } catch {
        // Fall back to clipboard
      }
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        showToast('Google Maps link copied to clipboard.');
      } catch {
        showToast(`Copy link manually: ${gpsFix.mapsUrl}`);
      }
    } else {
      showToast(`Copy link manually: ${gpsFix.mapsUrl}`);
    }
  };

  const updateActiveMessages = useCallback(
    (updater: (prev: AchyutaMessage[]) => AchyutaMessage[], newTitle?: string) => {
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== activeConversation?.id) return c;
          return {
            ...c,
            title: newTitle || c.title,
            updatedAt: new Date().toISOString(),
            messages: updater(c.messages),
          };
        })
      );
    },
    [activeConversation?.id]
  );

  const sendPrompt = useCallback(
    async (rawText: string) => {
      const prompt = rawText.trim();
      if (!prompt || isStreaming || !activeConversation) return;

      const userMsg: AchyutaMessage = {
        id: `u_${Date.now()}`,
        role: 'user',
        text: prompt,
        timestamp: new Date().toISOString(),
      };
      const assistantMsgId = `a_${Date.now() + 1}`;
      const placeholderMsg: AchyutaMessage = {
        id: assistantMsgId,
        role: 'assistant',
        text: '',
        timestamp: new Date().toISOString(),
        safetyLevel: 'normal',
        isStreaming: true,
      };

      const isFirstUserMsg = !messages.some((m) => m.role === 'user');
      const nextTitle = isFirstUserMsg ? deriveConversationTitle(prompt) : undefined;
      const historyPayload = messages
        .filter((m) => m.id !== 'welcome' && m.text.trim())
        .slice(-14)
        .map((m) => ({ role: m.role === 'user' ? 'user' : 'model', text: m.text }));

      setInput('');
      setIsStreaming(true);
      updateActiveMessages((prev) => [...prev, userMsg, placeholderMsg], nextTitle);

      const controller = new AbortController();
      abortRef.current = controller;

      const patchAssistant = (patch: Partial<AchyutaMessage> | ((m: AchyutaMessage) => AchyutaMessage)) => {
        updateActiveMessages((prev) =>
          prev.map((m) => {
            if (m.id !== assistantMsgId) return m;
            return typeof patch === 'function' ? patch(m) : { ...m, ...patch };
          })
        );
      };

      try {
        const res = await fetch(apiUrl('/api/achyuta/stream'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            prompt,
            history: historyPayload,
            context: {
              screen: 'assistant',
              isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
              gpsAvailable: Boolean(gpsFix),
              circleCount: consentingCount,
              countryCode: 'IN',
            },
          }),
        });

        if (!res.ok || !res.body) {
          throw new Error(`HTTP ${res.status}`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let currentEvent = 'message';

        const processBlock = (block: string) => {
          const lines = block.split('\n');
          let dataLine = '';
          for (const line of lines) {
            if (line.startsWith('event:')) {
              currentEvent = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLine += line.slice(5).trim();
            }
          }
          if (!dataLine) return;

          let payload: any;
          try {
            payload = JSON.parse(dataLine);
          } catch {
            return;
          }

          if (currentEvent === 'meta') {
            patchAssistant({
              model: payload.model,
              source: payload.source,
              safetyLevel: payload.safetyLevel || 'normal',
              isSearchGrounded: Boolean(payload.isSearchGrounded),
            });
          } else if (currentEvent === 'delta' && typeof payload.text === 'string') {
            patchAssistant((m) => ({ ...m, text: m.text + payload.text }));
          } else if (currentEvent === 'sources') {
            patchAssistant({
              groundingSources: Array.isArray(payload.groundingSources) ? payload.groundingSources : [],
              groundingQueries: Array.isArray(payload.groundingQueries) ? payload.groundingQueries : [],
              isSearchGrounded: Array.isArray(payload.groundingSources) && payload.groundingSources.length > 0,
            });
          } else if (currentEvent === 'actions') {
            patchAssistant({
              actions: Array.isArray(payload.actions) ? payload.actions : [],
              tacticalSummary: payload.tacticalSummary,
              safetyLevel: payload.safetyLevel || 'normal',
            });
          } else if (currentEvent === 'error') {
            patchAssistant({ error: payload.error });
          } else if (currentEvent === 'done') {
            patchAssistant({ isStreaming: false });
          }
          currentEvent = 'message';
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split('\n\n');
          buffer = parts.pop() || '';
          for (const part of parts) {
            processBlock(part);
          }
        }
        if (buffer.trim()) processBlock(buffer);
        patchAssistant({ isStreaming: false });
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          patchAssistant((m) => ({
            ...m,
            isStreaming: false,
            text: m.text || 'Generation stopped.',
          }));
        } else {
          const fallback = buildOfflineSafetyResponse(prompt);
          patchAssistant({
            isStreaming: false,
            source: 'offline_local',
            model: 'none',
            safetyLevel: fallback.safetyLevel,
            tacticalSummary: fallback.tacticalSummary,
            text: fallback.reply,
            actions: fallback.actions,
            error: 'Could not reach live Achyuta AI backend — showing verified offline safety guidance.',
          });
        }
      } finally {
        abortRef.current = null;
        setIsStreaming(false);
      }
    },
    [activeConversation, consentingCount, gpsFix, isStreaming, messages, updateActiveMessages]
  );

  const handleStopStream = () => {
    abortRef.current?.abort();
  };

  const handleRetryLast = (msgIndex: number) => {
    for (let i = msgIndex - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        sendPrompt(messages[i].text);
        return;
      }
    }
  };

  const handleAction = (action: AchyutaAction) => {
    switch (action.type) {
      case 'sos':
        onSosTrigger();
        break;
      case 'timer':
        startSafetyTimer(action.minutes || 15);
        break;
      case 'share':
        shareLocation();
        break;
      case 'navigate':
        if (action.screen) setScreen(action.screen);
        break;
      case 'call':
        if (action.phone) {
          window.location.href = `tel:${action.phone.replace(/[^\d+]/g, '')}`;
        }
        break;
      default:
        break;
    }
  };

  const handleCopy = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      showToast('Copy failed — please select and copy manually.');
    }
  };

  const handleToggleSpeak = (msg: AchyutaMessage) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      showToast('Text-to-speech is not supported in this browser.');
      return;
    }
    if (speakingMsgId === msg.id) {
      window.speechSynthesis.cancel();
      setSpeakingMsgId(null);
      return;
    }
    window.speechSynthesis.cancel();
    const cleanText = msg.text.replace(/[#*`>_-]/g, ' ').replace(/\s+/g, ' ').trim();
    const utter = new SpeechSynthesisUtterance(cleanText);
    utter.rate = 1.0;
    utter.onend = () => setSpeakingMsgId(null);
    utter.onerror = () => setSpeakingMsgId(null);
    setSpeakingMsgId(msg.id);
    window.speechSynthesis.speak(utter);
  };

  const handleToggleVoiceInput = () => {
    const SpeechRec =
      typeof window !== 'undefined'
        ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
        : null;

    if (!SpeechRec) {
      showToast('Voice input is not supported in this browser.');
      return;
    }

    if (isListening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // Ignore
      }
      setIsListening(false);
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.lang = 'en-IN';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      rec.onstart = () => setIsListening(true);
      rec.onresult = (event: any) => {
        const transcript = event?.results?.[0]?.[0]?.transcript;
        setIsListening(false);
        if (transcript && typeof transcript === 'string' && transcript.trim()) {
          sendPrompt(transcript.trim());
        }
      };
      rec.onerror = () => {
        setIsListening(false);
        showToast('Could not capture voice audio. Check microphone permissions.');
      };
      rec.onend = () => setIsListening(false);
      recognitionRef.current = rec;
      rec.start();
    } catch {
      setIsListening(false);
      showToast('Unable to start microphone.');
    }
  };

  const handleNewChat = () => {
    const fresh = createNewConversation();
    setConversations((prev) => [fresh, ...prev].slice(0, 25));
    setActiveConvId(fresh.id);
  };

  const handleDeleteChat = (id: string) => {
    setConversations((prev) => {
      const next = prev.filter((c) => c.id !== id);
      if (next.length === 0) {
        const fresh = createNewConversation();
        setActiveConvId(fresh.id);
        return [fresh];
      }
      if (id === activeConvId) {
        setActiveConvId(next[0].id);
      }
      return next;
    });
  };

  const handleClearAllChats = () => {
    const fresh = createNewConversation();
    setConversations([fresh]);
    setActiveConvId(fresh.id);
    setIsHistoryOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendPrompt(input);
    }
  };

  return (
    <div className="flex flex-col max-w-[600px] mx-auto w-full pt-18 pb-24 px-4 min-h-screen text-slate-100">
      {/* Compact Obsidian AI Status Header */}
      <div className="bg-[#0d121d] border border-slate-800/90 rounded-2xl p-3.5 mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-indigo-500/15 border border-indigo-400/35 flex items-center justify-center text-indigo-300 shrink-0">
            <BrainCircuit className="w-4.5 h-4.5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-black text-slate-50 truncate">Achyuta AI</h2>
              <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-400/30 text-emerald-300 font-bold">
                Streaming
              </span>
            </div>
            <div className="flex items-center gap-3 text-[10px] font-mono text-slate-400 mt-0.5 flex-wrap">
              <span className="inline-flex items-center gap-1">
                <MapPin className={`w-3 h-3 ${gpsState === 'ready' ? 'text-emerald-400' : 'text-amber-400'}`} />
                {gpsState === 'ready' && gpsFix ? `GPS ±${gpsFix.accuracy}m` : gpsState === 'locating' ? 'Locating…' : 'GPS Off'}
              </span>
              <span className="inline-flex items-center gap-1">
                <Users className="w-3 h-3 text-indigo-400" />
                {consentingCount} consenting
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleNewChat}
            aria-label="New conversation"
            className="w-8 h-8 rounded-xl bg-[#131a2a] hover:bg-[#1a2337] border border-slate-700/80 text-slate-200 flex items-center justify-center cursor-pointer"
            title="New Safety Chat"
          >
            <Plus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setIsHistoryOpen(true)}
            aria-label="Open conversation history"
            className="w-8 h-8 rounded-xl bg-[#131a2a] hover:bg-[#1a2337] border border-slate-700/80 text-slate-200 flex items-center justify-center cursor-pointer"
            title="Conversation History"
          >
            <History className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Real Safety Timer Active / Expired Banner */}
      {(isTimerRunning || timerExpired) && (
        <div
          role="status"
          aria-live="polite"
          className={`mb-3 rounded-2xl p-3.5 border flex items-center justify-between gap-3 ${
            timerExpired
              ? 'bg-rose-950/70 border-rose-500/60 text-rose-100'
              : 'bg-indigo-950/50 border-indigo-400/40 text-indigo-100'
          }`}
        >
          <div className="flex items-center gap-2.5">
            <Timer className={`w-5 h-5 shrink-0 ${timerExpired ? 'text-rose-400 animate-pulse' : 'text-indigo-300'}`} />
            <div>
              <p className="text-xs font-black uppercase tracking-wider">
                {timerExpired ? 'Safety Timer Expired — Are You Safe?' : 'Active Safety Timer'}
              </p>
              <p className="text-xs font-mono tabular-nums text-slate-200">
                {timerExpired ? 'Tap I am Safe or activate SOS below.' : `${formatTimer(timerSecondsLeft)} remaining`}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {timerExpired && (
              <button
                type="button"
                onClick={onSosTrigger}
                className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer"
              >
                SOS
              </button>
            )}
            <button
              type="button"
              onClick={cancelSafetyTimer}
              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer flex items-center gap-1"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{timerExpired ? "I'm Safe" : 'Cancel'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Panic-Readable Emergency Action Strip */}
      <div className="grid grid-cols-4 gap-2 mb-3">
        <button
          type="button"
          onClick={onSosTrigger}
          className="h-11 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer shadow-md shadow-rose-950/40"
        >
          <Siren className="w-3.5 h-3.5 shrink-0" /> SOS
        </button>
        <a
          href="tel:112"
          className="h-11 rounded-xl bg-[#131a2a] hover:bg-[#1a2337] border border-slate-700/80 text-slate-100 text-xs font-bold flex items-center justify-center gap-1.5"
        >
          <Phone className="w-3.5 h-3.5 text-emerald-400 shrink-0" /> 112
        </a>
        <button
          type="button"
          onClick={shareLocation}
          className="h-11 rounded-xl bg-[#131a2a] hover:bg-[#1a2337] border border-slate-700/80 text-slate-100 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Share2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" /> GPS
        </button>
        <button
          type="button"
          onClick={() => startSafetyTimer(15)}
          className="h-11 rounded-xl bg-[#131a2a] hover:bg-[#1a2337] border border-slate-700/80 text-slate-100 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Timer className="w-3.5 h-3.5 text-amber-400 shrink-0" /> 15m
        </button>
      </div>

      {/* Scrollable Conversation Stream */}
      <div className="flex-1 overflow-y-auto space-y-4 pr-0.5 pb-4 min-h-[260px] scrollbar-none">
        {messages.map((msg, idx) => (
          <AchyutaMessageBubble
            key={msg.id}
            message={msg}
            isSpeaking={speakingMsgId === msg.id}
            onToggleSpeak={handleToggleSpeak}
            onCopy={handleCopy}
            copiedId={copiedId}
            onAction={handleAction}
            onRetry={msg.role === 'assistant' && msg.id !== 'welcome' ? () => handleRetryLast(idx) : undefined}
          />
        ))}
        <div ref={messagesEndRef} />
      </div>

      {/* Quick Safety Workflow Prompts */}
      <div className="flex gap-2 overflow-x-auto pb-2.5 scrollbar-none">
        {QUICK_SAFETY_PROMPTS.map((qp) => (
          <button
            key={qp.id}
            type="button"
            disabled={isStreaming}
            onClick={() => sendPrompt(qp.prompt)}
            className={`shrink-0 px-3 py-1.5 rounded-full border text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
              qp.tone === 'danger'
                ? 'bg-rose-950/50 border-rose-500/35 text-rose-200 hover:bg-rose-900/50'
                : qp.tone === 'caution'
                  ? 'bg-amber-950/40 border-amber-500/30 text-amber-200 hover:bg-amber-900/40'
                  : 'bg-[#131a2a] border-slate-700/80 text-slate-200 hover:bg-[#1a2337]'
            }`}
          >
            {qp.label}
          </button>
        ))}
      </div>

      {/* Composer Bar */}
      <div className="bg-[#0d121d] border border-slate-700/80 rounded-2xl p-2 flex items-end gap-2 shadow-lg shadow-black/30">
        <button
          type="button"
          onClick={handleToggleVoiceInput}
          aria-label={isListening ? 'Stop voice input' : 'Start voice input'}
          className={`w-10 h-10 rounded-xl shrink-0 flex items-center justify-center transition-colors cursor-pointer ${
            isListening
              ? 'bg-rose-600 text-white mic-anim-ring'
              : 'bg-[#131a2a] hover:bg-[#1a2337] text-slate-300 border border-slate-700/70'
          }`}
        >
          {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
        </button>

        <textarea
          ref={inputRef}
          rows={1}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Ask Achyuta about safety, routes, helplines, or first aid…"
          className="flex-1 bg-transparent text-sm text-slate-100 placeholder:text-slate-500 resize-none py-2.5 px-1 outline-none max-h-28"
          aria-label="Message Achyuta AI"
        />

        {isStreaming ? (
          <button
            type="button"
            onClick={handleStopStream}
            aria-label="Stop generating"
            className="w-10 h-10 rounded-xl bg-rose-600 hover:bg-rose-500 text-white shrink-0 flex items-center justify-center cursor-pointer"
          >
            <Square className="w-4 h-4 fill-current" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => sendPrompt(input)}
            disabled={!input.trim()}
            aria-label="Send message"
            className="w-10 h-10 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white shrink-0 flex items-center justify-center cursor-pointer transition-colors"
          >
            <Send className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Inline Toast */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[140] bg-[#131a2a] border border-slate-700 text-slate-100 text-xs font-semibold px-4 py-2.5 rounded-xl shadow-2xl flex items-center gap-2 max-w-[90vw]"
        >
          <span>{toast}</span>
          <button type="button" onClick={() => setToast(null)} aria-label="Dismiss notification" className="text-slate-400 hover:text-white cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* History Drawer */}
      <AchyutaHistoryDrawer
        isOpen={isHistoryOpen}
        conversations={conversations}
        activeId={activeConversation?.id || ''}
        onClose={() => setIsHistoryOpen(false)}
        onSelect={setActiveConvId}
        onNewChat={handleNewChat}
        onDelete={handleDeleteChat}
        onClearAll={handleClearAllChats}
      />
    </div>
  );
}
