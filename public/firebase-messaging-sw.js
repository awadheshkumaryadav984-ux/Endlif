/* eslint-disable no-undef */
// ENDLIF Firebase Cloud Messaging Service Worker
// Loaded at /firebase-messaging-sw.js

importScripts('https://www.gstatic.com/firebasejs/11.6.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/11.6.0/firebase-messaging-compat.js');

try {
  importScripts('/api/fcm/sw-config.js');
} catch {
  self.__FIREBASE_WEB_CONFIG__ = null;
}

function toSafeRelativeUrl(raw) {
  if (!raw || typeof raw !== 'string') return '/';
  try {
    const parsed = new URL(raw, self.location.origin);
    if (parsed.origin === self.location.origin) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch {
    // Fallback to root
  }
  return '/';
}

const ALLOWED_SCREENS = new Set(['home', 'circle', 'resources', 'assistant', 'sos', 'account']);

if (self.__FIREBASE_WEB_CONFIG__ && self.__FIREBASE_WEB_CONFIG__.projectId) {
  if (!firebase.apps.length) {
    firebase.initializeApp(self.__FIREBASE_WEB_CONFIG__);
  }

  const messaging = firebase.messaging();

  messaging.onBackgroundMessage((payload) => {
    // Skip manual display if FCM already included a notification block (prevents duplicates)
    if (payload.notification && (payload.notification.title || payload.notification.body)) {
      return;
    }

    const data = payload.data || {};
    const title = data.title || 'ENDLIF Safety Alert';
    const body = data.body || 'Open ENDLIF to view safety details.';
    const category = data.category || 'general';
    const rawScreen = data.actionScreen || (category === 'emergency_sos' ? 'sos' : 'home');
    const safeScreen = ALLOWED_SCREENS.has(rawScreen) ? rawScreen : 'home';
    const isEmergency = category === 'emergency_sos' || category === 'missed_checkin';

    const options = {
      body,
      tag: data.dedupKey || data.incidentId || `endlif-${category}-${Date.now()}`,
      renotify: isEmergency,
      requireInteraction: isEmergency,
      vibrate: isEmergency ? [250, 100, 250, 100, 400] : [120, 60, 120],
      data: {
        screen: safeScreen,
        category,
        incidentId: data.incidentId || '',
        mapsUrl: typeof data.mapsUrl === 'string' && data.mapsUrl.startsWith('https://') ? data.mapsUrl : '',
        senderName: data.senderName || '',
        title,
        body,
        url: toSafeRelativeUrl(data.actionUrl),
      },
      actions: [
        { action: 'open_endlif', title: isEmergency ? 'Open Emergency View' : 'Open ENDLIF' },
      ],
    };

    return self.registration.showNotification(title, options);
  });
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const data = event.notification.data || {};
  const targetScreen = ALLOWED_SCREENS.has(data.screen) ? data.screen : 'home';
  const params = new URLSearchParams();
  params.set('screen', targetScreen);
  if (data.incidentId) params.set('incidentId', data.incidentId);
  if (data.category) params.set('category', data.category);

  const targetUrl = `/?${params.toString()}`;

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client && client.url && client.url.startsWith(self.location.origin)) {
          client.focus();
          client.postMessage({
            type: 'ENDLIF_NOTIFICATION_CLICK',
            payload: { ...data, screen: targetScreen },
          });
          return;
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
    })
  );
});
