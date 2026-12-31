/**
 * Resolves API URLs cleanly for both web (Vercel relative `/api/*` proxy)
 * and native mobile builds (Capacitor Android/iOS using `VITE_API_BASE_URL`).
 */
const RAW_API_BASE =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL
    ? String(import.meta.env.VITE_API_BASE_URL).trim()
    : '';

export const API_BASE_URL = RAW_API_BASE.replace(/\/+$/, '');

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return API_BASE_URL ? `${API_BASE_URL}${normalizedPath}` : normalizedPath;
}
