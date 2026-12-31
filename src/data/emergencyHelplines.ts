import { SecureStorage } from '../utils/security';

export interface HelplineNumbers {
  unified: string;
  police: string;
  ambulance: string;
  fire: string;
  women: string;
  child: string;
  disaster: string;
  mentalHealth: string;
}

export interface CountryHelplinePreset {
  code: string;
  name: string;
  flag: string;
  numbers: HelplineNumbers;
}

export const COUNTRY_HELPLINE_PRESETS: CountryHelplinePreset[] = [
  {
    code: 'IN',
    name: 'India',
    flag: '🇮🇳',
    numbers: {
      unified: '112',
      police: '100',
      ambulance: '108',
      fire: '101',
      women: '181',
      child: '1098',
      disaster: '1077',
      mentalHealth: '14416',
    },
  },
  {
    code: 'US',
    name: 'United States',
    flag: '🇺🇸',
    numbers: {
      unified: '911',
      police: '911',
      ambulance: '911',
      fire: '911',
      women: '18007997233',
      child: '18004224453',
      disaster: '911',
      mentalHealth: '988',
    },
  },
  {
    code: 'CA',
    name: 'Canada',
    flag: '🇨🇦',
    numbers: {
      unified: '911',
      police: '911',
      ambulance: '911',
      fire: '911',
      women: '18003639010',
      child: '18006686868',
      disaster: '911',
      mentalHealth: '988',
    },
  },
  {
    code: 'GB',
    name: 'United Kingdom',
    flag: '🇬🇧',
    numbers: {
      unified: '999',
      police: '999',
      ambulance: '999',
      fire: '999',
      women: '08082000247',
      child: '08001111',
      disaster: '999',
      mentalHealth: '116123',
    },
  },
  {
    code: 'EU',
    name: 'European Union',
    flag: '🇪🇺',
    numbers: {
      unified: '112',
      police: '112',
      ambulance: '112',
      fire: '112',
      women: '116006',
      child: '116111',
      disaster: '112',
      mentalHealth: '116123',
    },
  },
  {
    code: 'AU',
    name: 'Australia',
    flag: '🇦🇺',
    numbers: {
      unified: '000',
      police: '000',
      ambulance: '000',
      fire: '000',
      women: '1800737732',
      child: '1800551800',
      disaster: '132500',
      mentalHealth: '131114',
    },
  },
  {
    code: 'SG',
    name: 'Singapore',
    flag: '🇸🇬',
    numbers: {
      unified: '999',
      police: '999',
      ambulance: '995',
      fire: '995',
      women: '18007775555',
      child: '18007770000',
      disaster: '995',
      mentalHealth: '1767',
    },
  },
  {
    code: 'AE',
    name: 'UAE',
    flag: '🇦🇪',
    numbers: {
      unified: '999',
      police: '999',
      ambulance: '998',
      fire: '997',
      women: '800111',
      child: '800700',
      disaster: '999',
      mentalHealth: '8004673',
    },
  },
  {
    code: 'JP',
    name: 'Japan',
    flag: '🇯🇵',
    numbers: {
      unified: '110',
      police: '110',
      ambulance: '119',
      fire: '119',
      women: '0120279338',
      child: '189',
      disaster: '119',
      mentalHealth: '0570064556',
    },
  },
];

const PRESET_KEY = 'endlif_selected_preset';
const CUSTOM_KEY = 'endlif_custom_helplines';

export function getSavedCountryCode(): string {
  const saved = SecureStorage.getItem(PRESET_KEY);
  if (saved && COUNTRY_HELPLINE_PRESETS.some((p) => p.code === saved)) {
    return saved;
  }
  return 'IN';
}

export function getCountryPreset(code?: string): CountryHelplinePreset {
  const target = code || getSavedCountryCode();
  return COUNTRY_HELPLINE_PRESETS.find((p) => p.code === target) || COUNTRY_HELPLINE_PRESETS[0];
}

export function getActiveHelplines(): { country: CountryHelplinePreset; numbers: HelplineNumbers } {
  const country = getCountryPreset();
  const rawCustom = SecureStorage.getItem(CUSTOM_KEY);
  if (rawCustom) {
    try {
      const parsed = JSON.parse(rawCustom);
      return {
        country,
        numbers: {
          ...country.numbers,
          ...Object.fromEntries(
            Object.entries(parsed).filter(([, v]) => typeof v === 'string' && v.trim().length > 0)
          ),
        },
      };
    } catch {
      // Fallback to preset
    }
  }
  return { country, numbers: { ...country.numbers } };
}

export function saveCountryPreset(code: string): CountryHelplinePreset {
  const preset = getCountryPreset(code);
  SecureStorage.setItem(PRESET_KEY, preset.code);
  SecureStorage.removeItem(CUSTOM_KEY);
  window.dispatchEvent(new Event('endlif_helplines_updated'));
  return preset;
}

export function saveCustomHelplines(code: string, numbers: HelplineNumbers): void {
  SecureStorage.setItem(PRESET_KEY, code);
  SecureStorage.setItem(CUSTOM_KEY, JSON.stringify(numbers));
  window.dispatchEvent(new Event('endlif_helplines_updated'));
}
