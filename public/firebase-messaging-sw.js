/* eslint-disable no-undef */
// ENDLIF Firebase Cloud Messaging Service Worker
// Loaded at /firebase-messaging-sw.js

importScripts('https://www.gstatic.com/firebasejs/11.6.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/11.6.0/firebase-messaging-compat.js');
importScripts('/api/fcm/sw-config.js');

if (self.__FIREBASE_WEB_CONFIG__ && self.__FIREBASE_WEB_CONFIG__.projectId) {
  if (!firebase.apps.length) {
    firebase.initializeApp(self.__FIREBASE_WEB_CONFIG__);
  }

  const messaging = firebase.messaging();

  messaging.onBackgroundMessage((payload) => {
    const data = payload.data || {};
    const notification = payload.notification || {};

    const title = notification.title || data.title || 'ENDLIF Safety Alert';
    const body = notification.body || data.body || 'Open ENDLIF to view safety details.';
    const category = data.category || 'general';
    const isEmergency = category === 'emergency_sos' || category === 'missed_checkin';

    const options = {
      body,
      tag: data.dedupKey || data.incidentId || `endlif-${category}-${Date.now()}`,
      renotify: isEmergency,
      requireInteraction: isEmergency,
      vibrate: isEmergency ? [250, 100, 250, 100, 400] : [120, 60, 120],
      data: {
        screen: data.actionScreen || (category === 'emergency_sos' ? 'sos' : 'home'),
        category,
        incidentId: data.incidentId || '',
        mapsUrl: data.mapsUrl || '',
        senderName: data.senderName || '',
        title,
        body,
        url: data.actionUrl || '/',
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
  const targetScreen = data.screen || 'home';
  const params = new URLSearchParams();
  params.set('screen', targetScreen);
  if (data.incidentId) params.set('incidentId', data.incidentId);
  if (data.category) params.set('category', data.category);

  const targetUrl = `/?${params.toString()}`;

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          client.focus();
          client.postMessage({
            type: 'ENDLIF_NOTIFICATION_CLICK',
            payload: data,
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
