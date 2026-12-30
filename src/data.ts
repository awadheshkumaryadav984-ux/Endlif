import { Contact, EmergencyService } from './types';

export const INITIAL_CONTACTS: Contact[] = [];

export const EMERGENCY_SERVICES: EmergencyService[] = [
  {
    id: 'police',
    name: 'Police',
    dialCode: '911',
    category: 'Dial 911',
    iconName: 'ShieldAlert',
    colorClass: 'text-red-500 bg-red-500/10 hover:bg-red-500/20 active:border-red-500'
  },
  {
    id: 'ambulance',
    name: 'Ambulance',
    dialCode: 'Medical',
    category: 'Medical assistance',
    iconName: 'PlusSquare',
    colorClass: 'text-rose-500 bg-rose-500/10 hover:bg-rose-500/20 active:border-rose-500'
  },
  {
    id: 'fire',
    name: 'Fire Services',
    dialCode: 'Rescue',
    category: 'Fire & rescue',
    iconName: 'Flame',
    colorClass: 'text-orange-500 bg-orange-500/10 hover:bg-orange-500/20 active:border-orange-500'
  },
  {
    id: 'child',
    name: 'Child Helpline',
    dialCode: 'Protection',
    category: 'Child advocacy',
    iconName: 'Baby',
    colorClass: 'text-blue-400 bg-blue-400/10 hover:bg-blue-400/20 active:border-blue-400'
  } as any, // Cast for any icon variations
  {
    id: 'women',
    name: 'Women Helpline',
    dialCode: 'Support',
    category: 'Emergency support',
    iconName: 'UserCheck',
    colorClass: 'text-purple-400 bg-purple-400/10 hover:bg-purple-400/20 active:border-purple-400'
  },
  {
    id: 'disaster',
    name: 'Disaster Helplines',
    dialCode: 'Emergency',
    category: 'Civil response',
    iconName: 'AlertTriangle',
    colorClass: 'text-amber-500 bg-amber-500/10 hover:bg-amber-500/20 active:border-amber-500'
  }
];

export const SUGGESTED_ASSISTANT_PROMPTS = [
  'Someone is following me, what should I do?',
  'What is the emergency police number in Mumbai, India?',
  'What is the current national safety helpline in 2026?',
  'Start a 15-minute safety check-in timer',
  'Find nearest emergency hospital and police station',
  'Explain Endlif Decoy Mode & Covert Defense',
  'Emergency first aid: severe bleeding stabilization',
  'Live weather & natural disaster advisories near me',
  'Alert my Safety Circle with live coordinates'
];
