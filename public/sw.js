self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'SuniO Reminder',
    body: 'You have a scheduled reminder.',
    section: 'reminders',
    targetId: null,
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    } catch {
      payload.body = event.data.text() || payload.body;
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/pwa-192x192.png',
      badge: '/favicon-48x48.png',
      tag: payload.tag || (payload.targetId ? `sunio-reminder-${payload.targetId}` : 'sunio-reminder'),
      data: {
        section: payload.section || 'reminders',
        targetId: payload.targetId || null,
      },
      requireInteraction: false,
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const targetUrl = `/?section=${encodeURIComponent(data.section || 'reminders')}${
    data.targetId ? `&highlight=${encodeURIComponent(String(data.targetId))}` : ''
  }`;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.postMessage({
            type: 'SUNIO_NAVIGATE',
            section: data.section || 'reminders',
            targetId: data.targetId || null,
          });
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
