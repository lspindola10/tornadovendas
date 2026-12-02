// Service Worker de Web Push — Tornado Fibra ERP Vendas
self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'Tornado Fibra — Novo Cadastro!',
    body: 'Um cliente acabou de preencher o formulário de autoatendimento.',
    url: '/',
    clientId: null,
    tag: 'tornado-new-client',
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    } catch {
      payload.body = event.data.text() || payload.body;
    }
  }

  const options = {
    body: payload.body,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: payload.tag || (payload.clientId ? `client-${payload.clientId}` : 'tornado-push'),
    renotify: true,
    requireInteraction: true,
    vibrate: [200, 100, 200, 100, 200],
    data: {
      url: payload.url || '/',
      clientId: payload.clientId || null,
    },
  };

  event.waitUntil(self.registration.showNotification(payload.title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const data = event.notification.data || {};
  const targetPath = data.clientId
    ? `/?openClient=${encodeURIComponent(data.clientId)}`
    : (data.url || '/');
  const targetUrl = new URL(targetPath, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      // Procura uma aba do painel administrativo já aberta (ignora a aba pública ?mode=cliente)
      for (const client of clientList) {
        const isSameOrigin = client.url.startsWith(self.location.origin);
        const isCustomerPortal = client.url.includes('mode=cliente') || client.url.includes('portal=true');
        if (isSameOrigin && !isCustomerPortal) {
          if (data.clientId) {
            client.postMessage({
              type: 'OPEN_CLIENT_NOTIFICATION',
              clientId: data.clientId,
            });
          }
          if ('focus' in client) {
            return client.focus();
          }
        }
      }

      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
