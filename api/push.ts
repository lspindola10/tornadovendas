import type { IncomingMessage, ServerResponse } from 'http';
import crypto from 'crypto';
import * as webpushNs from 'web-push';
import type { PushSubscription as WebPushSubscription } from 'web-push';
import { initializeApp, getApps, cert, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getAuth, type Auth } from 'firebase-admin/auth';

const webpush = ((webpushNs as any).default || webpushNs) as typeof webpushNs;

const PLAN_LABELS: Record<string, string> = {
  '100M': '100 Mega (Plano Bronze)',
  '300M': '300 Mega (Plano Prata)',
  '500M': '500 Mega (Plano Ouro)',
  '600M': '600 Mega',
  '1G': '1 Giga',
};

const MASTER_ADMIN_EMAIL = 'leo.alves.spindola@gmail.com';

interface PushSubscriptionData {
  endpoint: string;
  expirationTime?: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
}

interface PushRequestBody {
  action: 'subscribe' | 'unsubscribe' | 'test' | 'notify-new-client';
  subscription?: PushSubscriptionData;
  endpoint?: string;
  deviceInfo?: string;
  clientId?: string;
}

function getVapidConfig() {
  const publicKey = (process.env.VAPID_PUBLIC_KEY || process.env.VITE_VAPID_PUBLIC_KEY || '').trim();
  const privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject = (process.env.VAPID_SUBJECT || 'mailto:suporte@tornado.net.br').trim();
  return {
    publicKey,
    privateKey,
    subject,
    configured: Boolean(publicKey && privateKey),
  };
}

function parseServiceAccount(): Record<string, any> | null {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT?.trim();
  if (raw) {
    try {
      if (raw.startsWith('{')) {
        return JSON.parse(raw);
      }
      // Suporta também string em Base64 (muito comum na Vercel)
      const decoded = Buffer.from(raw, 'base64').toString('utf8');
      if (decoded.trim().startsWith('{')) {
        return JSON.parse(decoded);
      }
    } catch (err) {
      console.error('[Push API] Erro ao fazer parse de FIREBASE_SERVICE_ACCOUNT:', err);
      return null;
    }
  }

  // Fallback para variáveis separadas
  const projectId = process.env.FIREBASE_PROJECT_ID?.trim();
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n').trim();
  if (projectId && clientEmail && privateKey) {
    return {
      project_id: projectId,
      client_email: clientEmail,
      private_key: privateKey,
    };
  }

  return null;
}

let cachedAdmin: { app: App; db: Firestore; auth: Auth } | null = null;

function getFirebaseAdmin() {
  if (cachedAdmin) return cachedAdmin;

  const serviceAccount = parseServiceAccount();
  if (!serviceAccount) {
    return null;
  }

  const existing = getApps().find((a) => a.name === 'tornado-push-admin');
  const app = existing || initializeApp(
    {
      credential: cert(serviceAccount as any),
      projectId: serviceAccount.project_id || 'cadastros-tornado-fibra',
    },
    'tornado-push-admin'
  );

  const db = getFirestore(app);
  const auth = getAuth(app);
  cachedAdmin = { app, db, auth };
  return cachedAdmin;
}

function hashEndpoint(endpoint: string): string {
  return crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 32);
}

async function verifyBearerUser(authHeader: string | undefined, admin: { db: Firestore; auth: Auth }) {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new Error('Autenticação necessária para gerenciar notificações push.');
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  const decoded = await admin.auth.verifyIdToken(idToken);

  const userDoc = await admin.db.collection('users').doc(decoded.uid).get();
  const userData = userDoc.exists ? userDoc.data() : null;
  const isMaster = decoded.email?.toLowerCase() === MASTER_ADMIN_EMAIL;

  if (!isMaster && userData?.status !== 'approved') {
    throw new Error('Sua conta ainda não está aprovada para receber notificações.');
  }

  return {
    uid: decoded.uid,
    email: decoded.email || userData?.email || '',
    name: userData?.name || decoded.name || decoded.email || 'Colaborador',
    role: isMaster ? 'admin' : (userData?.role || 'employee'),
  };
}

function configureWebPush() {
  const vapid = getVapidConfig();
  if (!vapid.configured) {
    throw new Error('Chaves VAPID não configuradas no servidor (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY).');
  }
  webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
}

async function sendPushToSubscriptions(
  db: Firestore,
  docs: FirebaseFirestore.QueryDocumentSnapshot[],
  payload: {
    title: string;
    body: string;
    url?: string;
    clientId?: string;
    tag?: string;
  }
) {
  configureWebPush();

  const jsonPayload = JSON.stringify(payload);
  let sent = 0;
  let failed = 0;
  let removed = 0;

  await Promise.allSettled(
    docs.map(async (docSnap) => {
      const data = docSnap.data();
      if (!data?.endpoint || !data?.keys?.p256dh || !data?.keys?.auth) {
        return;
      }

      const sub: WebPushSubscription = {
        endpoint: data.endpoint,
        keys: {
          p256dh: data.keys.p256dh,
          auth: data.keys.auth,
        },
      };

      try {
        await webpush.sendNotification(sub, jsonPayload, {
          TTL: 60 * 60 * 12, // 12 horas na fila se o celular estiver offline
          urgency: 'high',
        });
        sent += 1;
      } catch (err: any) {
        failed += 1;
        const statusCode = err?.statusCode;
        // 404 ou 410 = inscrição expirada/revogada -> limpa automaticamente do banco
        if (statusCode === 404 || statusCode === 410) {
          try {
            await docSnap.ref.delete();
            removed += 1;
          } catch (delErr) {
            console.warn('[Push API] Erro ao remover inscrição expirada:', delErr);
          }
        } else {
          console.warn('[Push API] Falha ao enviar push para', docSnap.id, statusCode, err?.body || err?.message);
        }
      }
    })
  );

  return { sent, failed, removed, total: docs.length };
}

export async function handlePushGet() {
  const vapid = getVapidConfig();
  const firebaseConfigured = Boolean(parseServiceAccount());
  return {
    success: true,
    configured: vapid.configured && firebaseConfigured,
    vapidConfigured: vapid.configured,
    firebaseConfigured,
    publicKey: vapid.publicKey || null,
  };
}

export async function handlePushPost(body: PushRequestBody, authHeader?: string) {
  const action = body?.action;
  if (!action) {
    throw new Error('Ação não informada.');
  }

  const admin = getFirebaseAdmin();
  if (!admin) {
    throw new Error(
      'Servidor de Push pendente de configuração: adicione FIREBASE_SERVICE_ACCOUNT nas variáveis de ambiente da Vercel.'
    );
  }

  if (action === 'subscribe') {
    const user = await verifyBearerUser(authHeader, admin);
    const sub = body.subscription;
    if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) {
      throw new Error('Objeto de inscrição Push inválido.');
    }

    const subId = hashEndpoint(sub.endpoint);
    const now = new Date().toISOString();

    await admin.db.collection('push_subscriptions').doc(subId).set(
      {
        endpoint: sub.endpoint,
        keys: {
          p256dh: sub.keys.p256dh,
          auth: sub.keys.auth,
        },
        userId: user.uid,
        userName: user.name,
        userEmail: user.email,
        role: user.role,
        deviceInfo: (body.deviceInfo || '').slice(0, 200),
        updatedAt: now,
      },
      { merge: true }
    );

    return { success: true, id: subId };
  }

  if (action === 'unsubscribe') {
    const user = await verifyBearerUser(authHeader, admin);
    const endpoint = body.endpoint || body.subscription?.endpoint;
    if (!endpoint) {
      throw new Error('Endpoint da inscrição não informado.');
    }

    const subId = hashEndpoint(endpoint);
    const docRef = admin.db.collection('push_subscriptions').doc(subId);
    const snap = await docRef.get();
    if (snap.exists) {
      const data = snap.data();
      if (data?.userId === user.uid || user.role === 'admin') {
        await docRef.delete();
      }
    }

    return { success: true };
  }

  if (action === 'test') {
    const user = await verifyBearerUser(authHeader, admin);
    let docs: FirebaseFirestore.QueryDocumentSnapshot[] = [];

    if (body.endpoint) {
      const subId = hashEndpoint(body.endpoint);
      const snap = await admin.db.collection('push_subscriptions').doc(subId).get();
      if (snap.exists && (snap.data()?.userId === user.uid || user.role === 'admin')) {
        docs = [snap as unknown as FirebaseFirestore.QueryDocumentSnapshot];
      }
    }

    if (docs.length === 0) {
      const querySnap = await admin.db
        .collection('push_subscriptions')
        .where('userId', '==', user.uid)
        .get();
      docs = querySnap.docs;
    }

    if (docs.length === 0) {
      throw new Error('Nenhuma inscrição Push encontrada para este dispositivo. Reative o sininho.');
    }

    const result = await sendPushToSubscriptions(admin.db, docs, {
      title: 'Tornado Fibra — Push Ativo!',
      body: `Olá ${user.name.split(' ')[0]}! Notificações de novos cadastros estão funcionando neste dispositivo.`,
      url: '/',
      tag: 'tornado-push-test',
    });

    return { success: true, ...result };
  }

  if (action === 'notify-new-client') {
    const clientId = (body.clientId || '').trim();
    if (!clientId) {
      throw new Error('ID do cliente não informado.');
    }

    const clientRef = admin.db.collection('clients').doc(clientId);
    const clientSnap = await clientRef.get();
    if (!clientSnap.exists) {
      throw new Error('Cadastro não encontrado.');
    }

    const client = clientSnap.data() || {};

    // Só dispara push para cadastros recentes de autoatendimento que ainda não foram notificados
    if (!client.selfRegistered || client.isNewNotification === false) {
      return { success: true, skipped: true, reason: 'not-self-registered' };
    }

    if (client.pushNotifiedAt) {
      return { success: true, skipped: true, reason: 'already-notified' };
    }

    // Evita reenvio retroativo de cadastros antigos (> 15 minutos)
    if (client.createdAt) {
      const ageMs = Date.now() - new Date(client.createdAt).getTime();
      if (!isNaN(ageMs) && ageMs > 15 * 60 * 1000) {
        return { success: true, skipped: true, reason: 'expired-window' };
      }
    }

    // Marca antes do envio para evitar condição de corrida / duplicidade
    await clientRef.update({ pushNotifiedAt: new Date().toISOString() });

    const subsSnap = await admin.db.collection('push_subscriptions').get();
    if (subsSnap.empty) {
      return { success: true, sent: 0, total: 0 };
    }

    const planLabel = PLAN_LABELS[String(client.planId)] || String(client.planId || 'Fibra Óptica');
    const locationPart = [client.neighborhood, client.city].filter(Boolean).join(' • ');

    const result = await sendPushToSubscriptions(admin.db, subsSnap.docs, {
      title: 'Tornado Fibra — Novo Cadastro!',
      body: `${client.name || 'Novo cliente'} solicitou ${planLabel}${locationPart ? ` (${locationPart})` : ''}. Toque para conferir!`,
      url: `/?openClient=${encodeURIComponent(clientId)}`,
      clientId,
      tag: `new-client-${clientId}`,
    });

    return { success: true, ...result };
  }

  throw new Error(`Ação desconhecida: ${action}`);
}

export default async function handler(req: IncomingMessage & { body?: any }, res: ServerResponse) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.statusCode = 200;
    res.end();
    return;
  }

  if (req.method === 'GET') {
    try {
      const result = await handlePushGet();
      res.statusCode = 200;
      res.end(JSON.stringify(result));
    } catch (err: any) {
      res.statusCode = 500;
      res.end(JSON.stringify({ success: false, error: err?.message || 'Erro ao consultar configuração Push' }));
    }
    return;
  }

  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.end(JSON.stringify({ success: false, error: 'Method Not Allowed' }));
    return;
  }

  try {
    let payload: PushRequestBody;
    if (req.body) {
      payload = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    } else {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      }
      const rawBody = Buffer.concat(chunks).toString('utf8');
      payload = JSON.parse(rawBody || '{}');
    }

    const authHeader =
      typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;

    const result = await handlePushPost(payload, authHeader);
    res.statusCode = 200;
    res.end(JSON.stringify(result));
  } catch (err: any) {
    console.error('[Push API] Erro:', err);
    res.statusCode = 400;
    res.end(
      JSON.stringify({
        success: false,
        error: err?.message || 'Erro interno ao processar notificação Push.',
      })
    );
  }
}
