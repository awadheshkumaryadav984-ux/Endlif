import type { AchyutaAction, AchyutaSafetyLevel } from './types';

export interface QuickPrompt {
  id: string;
  label: string;
  prompt: string;
  tone: 'neutral' | 'caution' | 'danger';
}

export const QUICK_SAFETY_PROMPTS: QuickPrompt[] = [
  {
    id: 'walking_home',
    label: 'Walking home late',
    prompt: 'I am walking home alone late at night. What safety steps should I take right now?',
    tone: 'caution',
  },
  {
    id: 'being_followed',
    label: 'I think I am being followed',
    prompt: 'I think someone is following me right now. Tell me immediate steps to stay safe.',
    tone: 'danger',
  },
  {
    id: 'medical_help',
    label: 'First-aid & medical emergency',
    prompt: 'Someone near me needs urgent medical help. What should I do while calling an ambulance?',
    tone: 'danger',
  },
  {
    id: 'india_helplines',
    label: 'Emergency numbers in India',
    prompt: 'List verified emergency helpline numbers in India for police, ambulance, women, and mental health.',
    tone: 'neutral',
  },
  {
    id: 'cab_safety',
    label: 'Cab / rideshare safety',
    prompt: 'What quick precautions should I take before and during a solo cab or rideshare trip?',
    tone: 'caution',
  },
];

export interface LocalSafetyFallback {
  safetyLevel: AchyutaSafetyLevel;
  tacticalSummary: string;
  reply: string;
  actions: AchyutaAction[];
}

export function buildOfflineSafetyResponse(prompt: string): LocalSafetyFallback {
  const text = prompt.toLowerCase();

  if (/\b(suicide|kill myself|end my life|self[- ]?harm|want to die|hurt myself|hopeless)\b/.test(text)) {
    return {
      safetyLevel: 'critical',
      tacticalSummary: 'Immediate 24/7 confidential crisis support is available.',
      actions: [
        { id: 'call_telemanas', label: 'Call Tele-MANAS (14416)', type: 'call', phone: '14416' },
        { id: 'call_988', label: 'Call/Text 988 (US/CA)', type: 'call', phone: '988' },
        { id: 'call_112', label: 'Emergency (112)', type: 'call', phone: '112' },
        { id: 'open_circle', label: 'Open Safety Circle', type: 'navigate', screen: 'circle' },
      ],
      reply:
        "You don't have to face this alone. Free, confidential help is available **24/7**:\n\n- **India (Tele-MANAS):** **14416** or **1800-891-4416**\n- **US/CA:** Call or text **988**\n- **UK (Samaritans):** **116 123**\n- **Immediate danger:** Call **112** or reach a trusted person in your Safety Circle.",
    };
  }

  if (/\b(follow|stalk|attack|threat|danger|unsafe|intruder|cornered|chasing)\b/.test(text)) {
    return {
      safetyLevel: 'critical',
      tacticalSummary: 'Move to a lit, populated place and keep 112 / SOS ready.',
      actions: [
        { id: 'activate_sos', label: 'Activate Emergency SOS', type: 'sos' },
        { id: 'call_112', label: 'Call Police (112)', type: 'call', phone: '112' },
        { id: 'share_gps', label: 'Share GPS Link', type: 'share' },
        { id: 'start_timer_5', label: 'Start 5m Timer', type: 'timer', minutes: 5 },
      ],
      reply:
        "You appear to be offline, so here are immediate verified safety steps:\n\n1. **Move into a bright, busy public place** (shop, station, lobby). Do **not** go straight home.\n2. **Call 112** immediately.\n3. **Activate Emergency SOS** below to alert consenting Safety Circle members when signal is available.",
    };
  }

  if (/\b(medical|heart attack|bleeding|choking|ambulance|unconscious|stroke|seizure)\b/.test(text)) {
    return {
      safetyLevel: 'critical',
      tacticalSummary: 'Call emergency medical services immediately.',
      actions: [
        { id: 'call_112', label: 'Call Emergency (112)', type: 'call', phone: '112' },
        { id: 'call_108', label: 'Ambulance India (108)', type: 'call', phone: '108' },
        { id: 'share_gps', label: 'Share Location', type: 'share' },
      ],
      reply:
        "**Call 112 / 108 (India) or your local emergency number immediately.**\n\n- Apply firm direct pressure to severe bleeding.\n- Place an unconscious but breathing person gently on their side (recovery position).\n- Stay on the line with the dispatcher.",
    };
  }

  return {
    safetyLevel: 'normal',
    tacticalSummary: 'Offline mode — core SOS, timer, and direct call tools remain ready.',
    actions: [
      { id: 'start_timer_15', label: 'Start 15m Timer', type: 'timer', minutes: 15 },
      { id: 'open_help', label: 'Emergency Help', type: 'navigate', screen: 'resources' },
      { id: 'call_112', label: 'Call 112', type: 'call', phone: '112' },
    ],
    reply:
      "You're currently offline (or Achyuta AI could not connect). You can still use **Emergency SOS**, **Safety Timers**, **Regional Helplines**, and direct calling (**112**).",
  };
}
