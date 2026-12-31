import type { AchyutaConversation, AchyutaMessage } from './types';

const MAX_CONVERSATIONS = 25;
const MAX_MESSAGES_PER_CONVO = 60;

function getStorageKey(uid?: string | null): string {
  return uid ? `endlif_achyuta_convos_${uid}` : 'endlif_achyuta_convos_guest';
}

export function createWelcomeMessage(): AchyutaMessage {
  return {
    id: 'welcome',
    role: 'assistant',
    timestamp: new Date().toISOString(),
    safetyLevel: 'normal',
    source: 'gemini',
    text: "Hello, I'm **Achyuta AI** — your personal safety companion in Endlif.\n\nAsk me for safety planning, transit precautions, emergency helplines, or first-aid guidance. For immediate danger, use **Emergency SOS** or call **112** directly below.",
    actions: [
      { id: 'welcome_timer', label: 'Start 15m Timer', type: 'timer', minutes: 15 },
      { id: 'welcome_help', label: 'Emergency Help', type: 'navigate', screen: 'resources' },
      { id: 'welcome_circle', label: 'Safety Circle', type: 'navigate', screen: 'circle' },
    ],
  };
}

export function createNewConversation(): AchyutaConversation {
  return {
    id: `conv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    title: 'New Safety Chat',
    updatedAt: new Date().toISOString(),
    messages: [createWelcomeMessage()],
  };
}

export function loadConversations(uid?: string | null): AchyutaConversation[] {
  if (typeof window === 'undefined') return [createNewConversation()];
  try {
    const raw = localStorage.getItem(getStorageKey(uid));
    if (!raw) return [createNewConversation()];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return [createNewConversation()];
    return parsed
      .filter((c: any) => c && typeof c.id === 'string' && Array.isArray(c.messages))
      .slice(0, MAX_CONVERSATIONS);
  } catch {
    return [createNewConversation()];
  }
}

export function saveConversations(conversations: AchyutaConversation[], uid?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const trimmed = conversations.slice(0, MAX_CONVERSATIONS).map((c) => ({
      ...c,
      messages: c.messages.slice(-MAX_MESSAGES_PER_CONVO).map((m) => ({
        ...m,
        isStreaming: false,
      })),
    }));
    localStorage.setItem(getStorageKey(uid), JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export function deriveConversationTitle(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return 'New Safety Chat';
  return clean.length > 42 ? `${clean.slice(0, 42)}…` : clean;
}
