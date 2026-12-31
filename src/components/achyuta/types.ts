export type AchyutaSafetyLevel = 'normal' | 'caution' | 'warning' | 'critical';

export interface AchyutaAction {
  id: string;
  label: string;
  type: 'timer' | 'sos' | 'call' | 'navigate' | 'share' | 'info';
  minutes?: number;
  phone?: string;
  screen?: 'home' | 'circle' | 'resources' | 'account';
}

export interface AchyutaGroundingSource {
  title: string;
  uri: string;
}

export interface AchyutaMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  safetyLevel?: AchyutaSafetyLevel;
  tacticalSummary?: string;
  actions?: AchyutaAction[];
  groundingSources?: AchyutaGroundingSource[];
  groundingQueries?: string[];
  isSearchGrounded?: boolean;
  model?: string;
  source?: 'gemini' | 'ai_unconfigured' | 'ai_unavailable' | 'offline_local';
  isStreaming?: boolean;
  error?: string;
}

export interface AchyutaConversation {
  id: string;
  title: string;
  updatedAt: string;
  messages: AchyutaMessage[];
}

export interface RealGpsFix {
  lat: number;
  lng: number;
  accuracy: number;
  timestamp: string;
  mapsUrl: string;
}
