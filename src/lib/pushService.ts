import { auth } from './firebase';

export interface PushStatusInfo {
  supported: boolean;
  iosNeedsInstall: boolean;
  permission: NotificationPermission | 'unsupported';
  subscribed: boolean;
  endpoint: string | null;
  serverConfigured: boolean;
  vapidConfigured: boolean;
  firebaseConfigured: boolean;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.('(display-mode: standalone)')?.matches ||
    (window.navigator as any).standalone === true;
}

export function isIosNeedsPwaInstall(): boolean {
  return isIosDevice() && !isStandalonePwa();
}

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

function getDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Desconhecido';
  const ua = navigator.userAgent;
  const isMobile = /Android|iPhone|iPad|iPod/i.test(ua);
  let os = 'Desktop';
  if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Mac/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = 'Navegador';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  return `${isMobile ? 'Celular' : 'PC'} • ${os} (${browser})`;
}

export async function registerPushServiceWorker(): Promise<ServiceWorkerRegistration> {
  if (!('serviceWorker' in navigator)) {
    throw new Error('Service Worker não suportado neste navegador.');
  }
  await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  return navigator.serviceWorker.ready;
}

async function fetchServerPushConfig(): Promise<{
  configured: boolean;
  vapidConfigured: boolean;
  firebaseConfigured: boolean;
  publicKey: string | null;
}> {
  try {
    const res = await fetch('/api/push', { method: 'GET' });
    if (!res.ok) {
      return { configured: false, vapidConfigured: false, firebaseConfigured: false, publicKey: null };
    }
    const data = await res.json();
    return {
      configured: Boolean(data.configured),
      vapidConfigured: Boolean(data.vapidConfigured),
      firebaseConfigured: Boolean(data.firebaseConfigured),
      publicKey: data.publicKey || null,
    };
  } catch {
    return { configured: false, vapidConfigured: false, firebaseConfigured: false, publicKey: null };
  }
}

export async function getPushStatus(): Promise<PushStatusInfo> {
  const iosNeedsInstall = isIosNeedsPwaInstall();
  const supported = isPushSupported();
  const serverCfg = await fetchServerPushConfig();

  if (!supported) {
    return {
      supported: false,
      iosNeedsInstall,
      permission: 'unsupported',
      subscribed: false,
      endpoint: null,
      serverConfigured: serverCfg.configured,
      vapidConfigured: serverCfg.vapidConfigured,
      firebaseConfigured: serverCfg.firebaseConfigured,
    };
  }

  let subscribed = false;
  let endpoint: string | null = null;

  try {
    const existingReg = await navigator.serviceWorker.getRegistration('/');
    if (existingReg) {
      const sub = await existingReg.pushManager.getSubscription();
      if (sub) {
        subscribed = Notification.permission === 'granted';
        endpoint = sub.endpoint;
      }
    }
  } catch (err) {
    console.warn('[Push] Erro ao consultar inscrição local:', err);
  }

  return {
    supported: true,
    iosNeedsInstall,
    permission: Notification.permission,
    subscribed,
    endpoint,
    serverConfigured: serverCfg.configured,
    vapidConfigured: serverCfg.vapidConfigured,
    firebaseConfigured: serverCfg.firebaseConfigured,
  };
}

async function getAuthToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Faça login no painel para gerenciar notificações Push.');
  }
  return user.getIdToken();
}

export async function enablePushNotifications(): Promise<{ endpoint: string }> {
  if (isIosNeedsPwaInstall()) {
    throw new Error(
      'No iPhone/iPad, toque em Compartilhar ➔ "Adicionar à Tela de Início" e abra o app pelo ícone criado para ativar notificações Push.'
    );
  }

  if (!isPushSupported()) {
    throw new Error('Este navegador não suporta notificações Push.');
  }

  const serverCfg = await fetchServerPushConfig();
  if (!serverCfg.publicKey || !serverCfg.vapidConfigured) {
    throw new Error('Chaves VAPID ainda não configuradas na Vercel (VAPID_PUBLIC_KEY e VAPID_PRIVATE_KEY).');
  }
  if (!serverCfg.firebaseConfigured) {
    throw new Error('Falta configurar a variável FIREBASE_SERVICE_ACCOUNT na Vercel para ativar o servidor Push.');
  }

  let permission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
  }

  if (permission !== 'granted') {
    throw new Error(
      'Permissão de notificações bloqueada no navegador. Clique no cadeado ao lado da URL para liberar.'
    );
  }

  const registration = await registerPushServiceWorker();
  let subscription = await registration.pushManager.getSubscription();

  // Se já existir uma assinatura mas de uma chave antiga, tenta reutilizar; se falhar, recria
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(serverCfg.publicKey),
    });
  }

  const idToken = await getAuthToken();
  const subJson = subscription.toJSON();

  const res = await fetch('/api/push', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      action: 'subscribe',
      subscription: subJson,
      deviceInfo: getDeviceLabel(),
    }),
  });

  const data = await res.json();
  if (!res.ok || !data.success) {
    throw new Error(data.error || 'Falha ao salvar inscrição Push no servidor.');
  }

  return { endpoint: subscription.endpoint };
}

export async function syncExistingPushSubscription(): Promise<boolean> {
  if (!isPushSupported() || Notification.permission !== 'granted' || !auth.currentUser) {
    return false;
  }

  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    if (!reg) return false;
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return false;

    const idToken = await auth.currentUser.getIdToken();
    const res = await fetch('/api/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        action: 'subscribe',
        subscription: sub.toJSON(),
        deviceInfo: getDeviceLabel(),
      }),
    });

    return res.ok;
  } catch {
    return false;
  }
}

export async function disablePushNotifications(): Promise<void> {
  if (!isPushSupported()) return;

  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = reg ? await reg.pushManager.getSubscription() : null;

  if (sub) {
    try {
      const idToken = await getAuthToken();
      await fetch('/api/push', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action: 'unsubscribe',
          endpoint: sub.endpoint,
        }),
      });
    } catch (err) {
      console.warn('[Push] Erro ao remover inscrição do servidor:', err);
    }

    await sub.unsubscribe();
  }
}

export async function sendTestPushNotification(): Promise<{ sent: number; failed: number }> {
  const idToken = await getAuthToken();
  const reg = isPushSupported() ? await navigator.serviceWorker.getRegistration('/') : null;
  const sub = reg ? await reg.pushManager.getSubscription() : null;

  const res = await fetch('/api/push', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      action: 'test',
      endpoint: sub?.endpoint,
    }),
  });

  const data = await res.json();
  if (!res.ok || !data.success) {
    throw new Error(data.error || 'Falha ao enviar notificação de teste.');
  }

  return { sent: data.sent || 0, failed: data.failed || 0 };
}

export async function notifyNewClientPush(clientId: string): Promise<void> {
  try {
    await fetch('/api/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'notify-new-client',
        clientId,
      }),
    });
  } catch (err) {
    // Nunca interrompe o cadastro do cliente se o serviço de push falhar
    console.warn('[Push] Falha silenciosa ao notificar novo cadastro:', err);
  }
}
