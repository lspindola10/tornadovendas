import type { IncomingMessage, ServerResponse } from 'http';
import crypto from 'crypto';
import * as webpushNs from 'web-push';
import type { PushSubscription as WebPushSubscription } from 'web-push';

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

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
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

function parseServiceAccount(): ServiceAccount | null {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT?.trim();
  if (raw) {
    try {
      let parsed: any = null;
      if (raw.startsWith('{')) {
        parsed = JSON.parse(raw);
      } else {
        const decoded = Buffer.from(raw, 'base64').toString('utf8');
        if (decoded.trim().startsWith('{')) {
          parsed = JSON.parse(decoded);
        }
      }
      if (parsed?.client_email && parsed?.private_key) {
        return {
          project_id: parsed.project_id || 'cadastros-tornado-fibra',
          client_email: parsed.client_email,
          private_key: String(parsed.private_key).replace(/\\n/g, '\n'),
        };
      }
    } catch (err) {
      console.error('[Push API] Erro ao fazer parse de FIREBASE_SERVICE_ACCOUNT:', err);
      return null;
    }
  }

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

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

// Cache de Access Token OAuth2 da Conta de Serviço em memória
let cachedToken: { token: string; expiresAt: number } | null = null;

async function getGoogleAccessToken(sa: ServiceAccount): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.expiresAt > nowSec + 120) {
    return cachedToken.token;
  }

  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimSet = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/identitytoolkit',
      aud: 'https://oauth2.googleapis.com/token',
      iat: nowSec,
      exp: nowSec + 3600,
    })
  );

  const unsignedJwt = `${header}.${claimSet}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsignedJwt);
  signer.end();
  const signature = base64UrlEncode(signer.sign(sa.private_key));
  const assertion = `${unsignedJwt}.${signature}`;

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });

  const tokenData: any = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(
      `Falha ao autenticar Conta de Serviço do Firebase: ${tokenData.error_description || tokenData.error || tokenRes.status}`
    );
  }

  cachedToken = {
    token: tokenData.access_token,
    expiresAt: nowSec + Number(tokenData.expires_in || 3600),
  };

  return cachedToken.token;
}

// Conversores Firestore REST <-> JS
function toFsValue(val: any): Record<string, any> {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFsValue) } };
  }
  if (typeof val === 'object') {
    return { mapValue: { fields: toFsFields(val) } };
  }
  return { stringValue: String(val) };
}

function toFsFields(obj: Record<string, any>): Record<string, any> {
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      fields[k] = toFsValue(v);
    }
  }
  return fields;
}

function fromFsValue(val: any): any {
  if (!val || typeof val !== 'object') return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) {
    return Array.isArray(val.arrayValue?.values) ? val.arrayValue.values.map(fromFsValue) : [];
  }
  if ('mapValue' in val) {
    return fromFsFields(val.mapValue?.fields || {});
  }
  return undefined;
}

function fromFsFields(fields: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(fields || {})) {
    out[k] = fromFsValue(v);
  }
  return out;
}

function fsDocBaseUrl(projectId: string) {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents`;
}

async function fsGetDoc(sa: ServiceAccount, token: string, collection: string, docId: string) {
  const url = `${fsDocBaseUrl(sa.project_id)}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 404) return null;
  const data: any = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(`Erro Firestore GET (${res.status}): ${data?.error?.message || 'falha'}`);
  }
  return { id: docId, data: fromFsFields(data?.fields || {}) };
}

async function fsSetDoc(
  sa: ServiceAccount,
  token: string,
  collection: string,
  docId: string,
  docData: Record<string, any>
) {
  const url = `${fsDocBaseUrl(sa.project_id)}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields: toFsFields(docData) }),
  });
  if (!res.ok) {
    const data: any = await res.json().catch(() => null);
    throw new Error(`Erro Firestore SET (${res.status}): ${data?.error?.message || 'falha'}`);
  }
}

async function fsPatchFields(
  sa: ServiceAccount,
  token: string,
  collection: string,
  docId: string,
  partialData: Record<string, any>
) {
  const keys = Object.keys(partialData).filter((k) => partialData[k] !== undefined);
  const maskParams = keys.map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
  const url = `${fsDocBaseUrl(sa.project_id)}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}?${maskParams}`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields: toFsFields(partialData) }),
  });
  if (!res.ok) {
    const data: any = await res.json().catch(() => null);
    throw new Error(`Erro Firestore PATCH (${res.status}): ${data?.error?.message || 'falha'}`);
  }
}

async function fsDeleteDoc(sa: ServiceAccount, token: string, collection: string, docId: string) {
  const url = `${fsDocBaseUrl(sa.project_id)}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`;
  const res = await fetch(url, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok && res.status !== 404) {
    const data: any = await res.json().catch(() => null);
    throw new Error(`Erro Firestore DELETE (${res.status}): ${data?.error?.message || 'falha'}`);
  }
}

async function fsListDocs(sa: ServiceAccount, token: string, collection: string) {
  const url = `${fsDocBaseUrl(sa.project_id)}/${encodeURIComponent(collection)}?pageSize=500`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 404) return [];
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Erro Firestore LIST (${res.status}): ${data?.error?.message || 'falha'}`);
  }
  const docs: Array<{ id: string; data: Record<string, any> }> = [];
  for (const item of data.documents || []) {
    const id = String(item.name || '').split('/').pop() || '';
    if (id) {
      docs.push({ id, data: fromFsFields(item.fields || {}) });
    }
  }
  return docs;
}

function hashEndpoint(endpoint: string): string {
  return crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 32);
}

async function verifyBearerUser(authHeader: string | undefined, sa: ServiceAccount, accessToken: string) {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new Error('Autenticação necessária para gerenciar notificações push.');
  }
  const idToken = authHeader.slice('Bearer '.length).trim();

  // Verifica o ID Token diretamente na API oficial do Firebase Auth (sem jwks-rsa/jose)
  const verifyRes = await fetch(
    `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/accounts:lookup`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ idToken }),
    }
  );

  const verifyData: any = await verifyRes.json().catch(() => null);
  if (!verifyRes.ok || !verifyData?.users?.length) {
    throw new Error('Sessão inválida ou expirada. Faça login novamente para ativar o Push.');
  }

  const fbUser = verifyData.users[0];
  const uid = String(fbUser.localId);
  const email = String(fbUser.email || '');

  const userDoc = await fsGetDoc(sa, accessToken, 'users', uid);
  const userData = userDoc?.data || null;
  const isMaster = email.toLowerCase() === MASTER_ADMIN_EMAIL;

  if (!isMaster && userData?.status !== 'approved') {
    throw new Error('Sua conta ainda não está aprovada para receber notificações.');
  }

  return {
    uid,
    email: email || userData?.email || '',
    name: userData?.name || fbUser.displayName || email || 'Colaborador',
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
  sa: ServiceAccount,
  accessToken: string,
  docs: Array<{ id: string; data: Record<string, any> }>,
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
      const data = docSnap.data;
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
          TTL: 60 * 60 * 12, // 12h na fila caso o celular esteja offline
          urgency: 'high',
        });
        sent += 1;
      } catch (err: any) {
        failed += 1;
        const statusCode = err?.statusCode;
        // 404 ou 410 = inscrição expirada/revogada -> limpa automaticamente do banco
        if (statusCode === 404 || statusCode === 410) {
          try {
            await fsDeleteDoc(sa, accessToken, 'push_subscriptions', docSnap.id);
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

  const sa = parseServiceAccount();
  if (!sa) {
    throw new Error(
      'Servidor de Push pendente de configuração: adicione FIREBASE_SERVICE_ACCOUNT nas variáveis de ambiente da Vercel.'
    );
  }

  const accessToken = await getGoogleAccessToken(sa);

  if (action === 'subscribe') {
    const user = await verifyBearerUser(authHeader, sa, accessToken);
    const sub = body.subscription;
    if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) {
      throw new Error('Objeto de inscrição Push inválido.');
    }

    const subId = hashEndpoint(sub.endpoint);
    const now = new Date().toISOString();

    await fsSetDoc(sa, accessToken, 'push_subscriptions', subId, {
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
    });

    return { success: true, id: subId };
  }

  if (action === 'unsubscribe') {
    const user = await verifyBearerUser(authHeader, sa, accessToken);
    const endpoint = body.endpoint || body.subscription?.endpoint;
    if (!endpoint) {
      throw new Error('Endpoint da inscrição não informado.');
    }

    const subId = hashEndpoint(endpoint);
    const existing = await fsGetDoc(sa, accessToken, 'push_subscriptions', subId);
    if (existing && (existing.data?.userId === user.uid || user.role === 'admin')) {
      await fsDeleteDoc(sa, accessToken, 'push_subscriptions', subId);
    }

    return { success: true };
  }

  if (action === 'test') {
    const user = await verifyBearerUser(authHeader, sa, accessToken);
    let docs: Array<{ id: string; data: Record<string, any> }> = [];

    if (body.endpoint) {
      const subId = hashEndpoint(body.endpoint);
      const snap = await fsGetDoc(sa, accessToken, 'push_subscriptions', subId);
      if (snap && (snap.data?.userId === user.uid || user.role === 'admin')) {
        docs = [snap];
      }
    }

    if (docs.length === 0) {
      const allSubs = await fsListDocs(sa, accessToken, 'push_subscriptions');
      docs = allSubs.filter((d) => d.data?.userId === user.uid);
    }

    if (docs.length === 0) {
      throw new Error('Nenhuma inscrição Push encontrada para este dispositivo. Reative o sininho.');
    }

    const result = await sendPushToSubscriptions(sa, accessToken, docs, {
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

    const clientSnap = await fsGetDoc(sa, accessToken, 'clients', clientId);
    if (!clientSnap) {
      throw new Error('Cadastro não encontrado.');
    }

    const client = clientSnap.data || {};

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

    // Marca antes do envio para evitar duplicidade
    await fsPatchFields(sa, accessToken, 'clients', clientId, {
      pushNotifiedAt: new Date().toISOString(),
    });

    const subsDocs = await fsListDocs(sa, accessToken, 'push_subscriptions');
    if (subsDocs.length === 0) {
      return { success: true, sent: 0, total: 0 };
    }

    const planLabel = PLAN_LABELS[String(client.planId)] || String(client.planId || 'Fibra Óptica');
    const locationPart = [client.neighborhood, client.city].filter(Boolean).join(' • ');

    const result = await sendPushToSubscriptions(sa, accessToken, subsDocs, {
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
