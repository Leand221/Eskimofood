import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import dotenv from 'dotenv';
import pino from 'pino';
import QRCode from 'qrcode';
import * as baileys from '@whiskeysockets/baileys';
import {
  readLocalStore,
  resetCatalogDefaults,
  resetZonesDefaults,
  sanitizeId,
  sanitizeImageUrl,
  writeLocalStore,
} from './server/localStore.ts';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const AUTH_DIR = path.resolve(process.cwd(), 'whatsapp-auth');
const FIREBASE_CONFIG_PATH = path.resolve(process.cwd(), 'firebase-applet-config.json');

interface FirebaseConfigFile {
  projectId: string;
  firestoreDatabaseId: string;
}

const firebaseConfig: FirebaseConfigFile = JSON.parse(
  fs.readFileSync(FIREBASE_CONFIG_PATH, 'utf-8')
);

const PRIMARY_ADMIN_EMAIL = 'leandguitar22@gmail.com';
const EXTRA_ADMIN_EMAILS = (process.env.EXTRA_ADMIN_EMAILS || '')
  .split(',')
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);

// --- Firebase ID Token Cryptographic Verifier (Zero-IAM) ---
interface CertCache {
  certs: Record<string, string>;
  expiresAt: number;
}
let certCache: CertCache | null = null;

async function getGooglePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (certCache && certCache.expiresAt > now) {
    return certCache.certs;
  }
  const resp = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
  );
  if (!resp.ok) {
    throw new Error('Failed to fetch Google public certificates');
  }
  const certs = (await resp.json()) as Record<string, string>;
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  certCache = { certs, expiresAt: now + maxAgeSec * 1000 };
  return certs;
}

function base64UrlDecode(segment: string): Buffer {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  email_verified: boolean;
}

async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseUser> {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid JWT format');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(base64UrlDecode(headerB64).toString('utf-8')) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf-8')) as {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
  };

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported JWT algorithm');
  }

  const certs = await getGooglePublicCerts();
  const cert = certs[header.kid];
  if (!cert) {
    throw new Error('Unknown key ID');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  const signature = base64UrlDecode(sigB64);
  if (!verifier.verify(cert, signature)) {
    throw new Error('Invalid token signature');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.aud !== firebaseConfig.projectId) {
    throw new Error('Invalid audience');
  }
  if (payload.iss !== `https://securetoken.google.com/${firebaseConfig.projectId}`) {
    throw new Error('Invalid issuer');
  }
  if (!payload.sub || !payload.exp || payload.exp <= nowSec) {
    throw new Error('Token expired or missing subject');
  }
  if (!payload.email || payload.email_verified !== true) {
    throw new Error('Verified email required');
  }

  return {
    uid: payload.sub,
    email: payload.email.toLowerCase(),
    email_verified: true,
  };
}

async function isAuthorizedAdmin(user: VerifiedFirebaseUser, rawToken: string): Promise<boolean> {
  if (user.email === PRIMARY_ADMIN_EMAIL || EXTRA_ADMIN_EMAILS.includes(user.email)) {
    return true;
  }
  // Check /admins/{uid} via Firestore REST API using caller's own Bearer token
  try {
    const dbId = firebaseConfig.firestoreDatabaseId || '(default)';
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      firebaseConfig.projectId
    )}/databases/${encodeURIComponent(dbId)}/documents/admins/${encodeURIComponent(user.uid)}`;
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${rawToken}` },
    });
    return resp.ok;
  } catch {
    return false;
  }
}

interface AuthenticatedRequest extends Request {
  adminUser?: VerifiedFirebaseUser;
}

async function requireManager(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Autenticação necessária.' });
    return;
  }
  const token = authHeader.slice(7).trim();
  if (!token || token.length > 8192) {
    res.status(401).json({ error: 'Token inválido.' });
    return;
  }
  try {
    const user = await verifyFirebaseIdToken(token);
    const allowed = await isAuthorizedAdmin(user, token);
    if (!allowed) {
      res.status(403).json({ error: 'Acesso restrito ao gerente da loja.' });
      return;
    }
    req.adminUser = user;
    next();
  } catch (err) {
    console.error('[Auth] Token verification failed:', err instanceof Error ? err.message : err);
    res.status(401).json({ error: 'Sessão expirada ou inválida. Faça login novamente.' });
  }
}

// --- WhatsApp Baileys Integration ---
type WhatsAppStatus = 'disconnected' | 'connecting' | 'qr' | 'connected' | 'error';

interface WhatsAppState {
  status: WhatsAppStatus;
  qrDataUrl: string | null;
  pairingCode: string | null;
  phoneNumber: string | null;
  pushName: string | null;
  lastError: string | null;
  updatedAt: number;
}

const waState: WhatsAppState = {
  status: 'disconnected',
  qrDataUrl: null,
  pairingCode: null,
  phoneNumber: null,
  pushName: null,
  lastError: null,
  updatedAt: Date.now(),
};

let waSocket: ReturnType<typeof baileys.makeWASocket> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempts = 0;
let manualDisconnect = false;
let connectInProgress = false;
let qrWaiters: Array<() => void> = [];

function notifyWaiters(): void {
  const waiters = qrWaiters;
  qrWaiters = [];
  waiters.forEach((fn) => fn());
}

function waitForQrOrStateChange(timeoutMs = 5500): Promise<void> {
  if (waState.status === 'qr' || waState.status === 'connected' || waState.status === 'error') {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      qrWaiters = qrWaiters.filter((fn) => fn !== done);
      resolve();
    }, timeoutMs);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    qrWaiters.push(done);
  });
}

function resetAuthDirectory(): void {
  try {
    if (fs.existsSync(AUTH_DIR)) {
      fs.rmSync(AUTH_DIR, { recursive: true, force: true });
    }
  } catch {
    // Ignore cleanup errors
  }
}

async function connectWhatsApp(forceFresh = false): Promise<WhatsAppState> {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  manualDisconnect = false;

  if (forceFresh) {
    try {
      waSocket?.end(undefined);
    } catch {
      // ignore
    }
    waSocket = null;
    connectInProgress = false;
    reconnectAttempts = 0;
    resetAuthDirectory();
  } else if (connectInProgress) {
    await waitForQrOrStateChange(4000);
    return { ...waState };
  } else if (waSocket && (waState.status === 'connected' || waState.status === 'qr')) {
    return { ...waState };
  }

  connectInProgress = true;
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  waState.status = 'connecting';
  waState.pairingCode = null;
  waState.lastError = null;
  waState.updatedAt = Date.now();

  try {
    fs.mkdirSync(AUTH_DIR, { recursive: true });
  } catch {
    connectInProgress = false;
    waState.status = 'error';
    waState.qrDataUrl = null;
    waState.lastError =
      'Sem permissão para criar a pasta de sessão do WhatsApp (whatsapp-auth) neste servidor.';
    waState.updatedAt = Date.now();
    return { ...waState };
  }

  try {
    const { state, saveCreds } = await baileys.useMultiFileAuthState(AUTH_DIR);
    let version: [number, number, number] = [2, 3000, 1058448691];
    try {
      const latest = await Promise.race([
        baileys.fetchLatestBaileysVersion(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 2000)),
      ]);
      version = latest.version;
    } catch {
      // Fallback to pinned version
    }

    const sock = baileys.makeWASocket({
      version,
      auth: state,
      logger: pino({ level: 'silent' }),
      browser: baileys.Browsers.macOS('Chrome'),
      printQRInTerminal: false,
      syncFullHistory: false,
      markOnlineOnConnect: false,
      connectTimeoutMs: 25000,
    });

    waSocket = sock;
    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      if (waSocket !== sock) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        try {
          const dataUrl = await QRCode.toDataURL(qr, {
            width: 320,
            margin: 2,
            color: { dark: '#111827', light: '#FFFFFF' },
          });
          waState.status = 'qr';
          waState.qrDataUrl = dataUrl;
          waState.lastError = null;
          waState.updatedAt = Date.now();
          connectInProgress = false;
          notifyWaiters();
        } catch {
          waState.lastError = 'Erro ao gerar imagem do QR Code.';
          notifyWaiters();
        }
      }

      if (connection === 'open') {
        reconnectAttempts = 0;
        connectInProgress = false;
        const rawId = sock.user?.id || '';
        const phone = rawId.split(':')[0]?.split('@')[0] || null;
        waState.status = 'connected';
        waState.qrDataUrl = null;
        waState.pairingCode = null;
        waState.phoneNumber = phone;
        waState.pushName = sock.user?.name || 'EskimóFood';
        waState.lastError = null;
        waState.updatedAt = Date.now();
        notifyWaiters();
      }

      if (connection === 'close') {
        const err = lastDisconnect?.error as
          | { message?: string; output?: { statusCode?: number } }
          | undefined;
        const statusCode = err?.output?.statusCode;
        const loggedOut = statusCode === baileys.DisconnectReason.loggedOut;
        const restartRequired = statusCode === baileys.DisconnectReason.restartRequired;

        // Clear current socket reference BEFORE scheduling reconnect
        waSocket = null;
        connectInProgress = false;

        if (manualDisconnect || loggedOut) {
          if (loggedOut) {
            resetAuthDirectory();
          }
          waState.status = 'disconnected';
          waState.qrDataUrl = null;
          waState.pairingCode = null;
          waState.phoneNumber = null;
          waState.pushName = null;
          waState.lastError = loggedOut ? 'Sessão encerrada no aparelho. Gere um novo QR Code.' : null;
          waState.updatedAt = Date.now();
          notifyWaiters();
          return;
        }

        if (restartRequired) {
          // Mandatory post-QR-scan restart handshake (code 515)
          waState.status = 'connecting';
          waState.qrDataUrl = null;
          waState.lastError = null;
          waState.updatedAt = Date.now();
          reconnectTimer = setTimeout(() => {
            void connectWhatsApp(false);
          }, 300);
          return;
        }

        if (reconnectAttempts < 4) {
          reconnectAttempts += 1;
          waState.status = 'connecting';
          waState.lastError = null;
          waState.updatedAt = Date.now();
          reconnectTimer = setTimeout(() => {
            void connectWhatsApp(false);
          }, 1500 * reconnectAttempts);
        } else {
          waState.status = 'error';
          waState.qrDataUrl = null;
          waState.lastError = `Falha ao conectar com WhatsApp (código ${statusCode || 'rede'}). Gere um novo QR Code.`;
          waState.updatedAt = Date.now();
          notifyWaiters();
        }
      }
    });

    await waitForQrOrStateChange(1500);
  } catch (err) {
    waSocket = null;
    connectInProgress = false;
    waState.status = 'error';
    waState.qrDataUrl = null;
    waState.lastError = err instanceof Error ? err.message : 'Falha ao iniciar conexão WhatsApp.';
    waState.updatedAt = Date.now();
  }

  return { ...waState };
}

async function disconnectWhatsApp(): Promise<void> {
  manualDisconnect = true;
  connectInProgress = false;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  try {
    if (waSocket) {
      await waSocket.logout().catch(() => undefined);
      waSocket.end(undefined);
    }
  } finally {
    waSocket = null;
    resetAuthDirectory();
    waState.status = 'disconnected';
    waState.qrDataUrl = null;
    waState.pairingCode = null;
    waState.phoneNumber = null;
    waState.pushName = null;
    waState.lastError = null;
    waState.updatedAt = Date.now();
  }
}

function buildPhoneCandidates(rawPhone: string): string[] {
  let digits = rawPhone.replace(/\D/g, '');
  if (!digits) return [];
  if (digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (!digits.startsWith('55') && (digits.length === 10 || digits.length === 11)) {
    digits = `55${digits}`;
  }
  const candidates = [digits];
  if (digits.startsWith('55') && digits.length === 13 && digits[4] === '9') {
    candidates.push(digits.slice(0, 4) + digits.slice(5));
  } else if (digits.startsWith('55') && digits.length === 12) {
    candidates.push(`${digits.slice(0, 4)}9${digits.slice(4)}`);
  }
  return candidates;
}

async function resolveWhatsAppJid(rawPhone: string): Promise<string> {
  if (!waSocket) {
    throw new Error('WhatsApp não conectado.');
  }
  const candidates = buildPhoneCandidates(rawPhone);
  if (candidates.length === 0) {
    throw new Error('Número de WhatsApp inválido.');
  }

  for (const candidate of candidates) {
    try {
      const results = await waSocket.onWhatsApp(candidate);
      const match = results?.find((r) => r.exists && r.jid);
      if (match?.jid) {
        return match.jid;
      }
    } catch {
      // Try next candidate
    }
  }
  return `${candidates[0]}@s.whatsapp.net`;
}

function formatBRL(value: number): string {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

const PAYMENT_LABELS: Record<string, string> = {
  dinheiro: 'Dinheiro na entrega',
  credito: 'Maquininha — Cartão de Crédito',
  debito: 'Maquininha — Cartão de Débito',
  pix: 'Pix na entrega',
};

interface ReceiptItemInput {
  name: string;
  quantity: number;
  unitPrice: number;
}

interface SendReceiptBody {
  phone: string;
  orderNumber: string;
  customerName: string;
  items: ReceiptItemInput[];
  subtotal: number;
  deliveryFee: number;
  total: number;
  paymentMethod: string;
  changeFor?: string;
  address: string;
  recognizedZone: string;
  estimatedMinutes: string;
  locationCoords?: string;
  locationUrl?: string;
}

function formatReceiptMessage(body: SendReceiptBody): string {
  const itemLines = body.items
    .slice(0, 30)
    .map(
      (item) =>
        `• ${item.quantity}x ${String(item.name).slice(0, 80)} — ${formatBRL(
          Number(item.unitPrice) * Number(item.quantity)
        )}`
    )
    .join('\n');

  const paymentText =
    body.paymentMethod === 'dinheiro' && body.changeFor
      ? `${PAYMENT_LABELS[body.paymentMethod] || body.paymentMethod} (Troco para ${body.changeFor})`
      : PAYMENT_LABELS[body.paymentMethod] || body.paymentMethod;

  const feeText = body.deliveryFee === 0 ? 'Grátis' : formatBRL(body.deliveryFee);

  const greetingName = body.customerName.trim() || 'Cliente';
  const lines = [
    `*EskimóFood — Pedido Confirmado!*`,
    ``,
    `Olá, *${greetingName}*! Seu pedido *#${body.orderNumber}* foi aceito e já está sendo preparado com todo cuidado.`,
    ``,
    `*Tempo estimado de entrega:* ${body.estimatedMinutes}`,
    ``,
    `*Comprovante do Pedido:*`,
    itemLines,
    ``,
    `*Subtotal:* ${formatBRL(body.subtotal)}`,
    `*Entrega (${body.recognizedZone}):* ${feeText}`,
    `*Total a pagar na entrega:* ${formatBRL(body.total)}`,
    ``,
    `*Pagamento na entrega:* ${paymentText}`,
    `*Endereço:* ${body.address}`,
  ];

  if (body.locationUrl) {
    lines.push(`*Localização no Maps:* ${body.locationUrl}`);
  }
  if (body.locationCoords) {
    lines.push(`*Coordenadas GPS:* ${body.locationCoords}`);
  }

  lines.push(``, `Obrigado por pedir na *EskimóFood*!`);
  return lines.join('\n');
}

// --- Express App ---
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '256kb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, whatsappStatus: waState.status });
});

app.get('/api/store/whatsapp-number', (_req, res) => {
  res.json({
    phoneNumber: waState.status === 'connected' ? waState.phoneNumber : null,
  });
});

// --- Local Server Store API (Only Orders go to Firebase Firestore) ---
app.get('/api/catalog', (_req, res) => {
  const data = readLocalStore();
  res.json(data);
});

app.post('/api/admin/product-groups', requireManager, (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const name = String(body.name || '').trim().slice(0, 60);
  if (name.length < 2) {
    res.status(400).json({ error: 'Nome do grupo deve ter pelo menos 2 caracteres.' });
    return;
  }
  const store = readLocalStore();
  const idInput = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : '';
  const slugInput = typeof body.slug === 'string' && body.slug.trim() ? body.slug.trim() : '';
  const rawSlug = (slugInput || name)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50);

  const existingIdx = idInput
    ? store.productGroups.findIndex((g) => g.id === idInput)
    : -1;

  if (existingIdx >= 0) {
    const existing = store.productGroups[existingIdx];
    store.productGroups[existingIdx] = {
      ...existing,
      name,
      active: body.active !== undefined ? Boolean(body.active) : existing.active,
      sortOrder:
        typeof body.sortOrder === 'number' && Number.isFinite(body.sortOrder)
          ? Math.max(0, Math.min(1000, Math.floor(body.sortOrder)))
          : existing.sortOrder,
    };
  } else {
    let slug = rawSlug.length >= 2 ? rawSlug : `grupo_${Date.now()}`;
    if (store.productGroups.some((g) => g.slug === slug)) {
      slug = `${slug.slice(0, 44)}_${Math.floor(100 + Math.random() * 900)}`;
    }
    const nextSort =
      store.productGroups.reduce((max, g) => Math.max(max, g.sortOrder || 0), 0) + 1;
    store.productGroups.push({
      id: sanitizeId(idInput || slug, 'grp'),
      name,
      slug,
      sortOrder: nextSort,
      active: true,
    });
  }

  const saved = writeLocalStore(store);
  res.json(saved);
});

app.delete('/api/admin/product-groups/:id', requireManager, (req, res) => {
  const id = sanitizeId(req.params.id, 'grp');
  const store = readLocalStore();
  store.productGroups = store.productGroups.filter((g) => g.id !== id);
  const saved = writeLocalStore(store);
  res.json(saved);
});

app.post('/api/admin/products', requireManager, (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const name = String(body.name || '').trim().slice(0, 100);
  if (name.length < 2) {
    res.status(400).json({ error: 'Nome do produto deve ter pelo menos 2 caracteres.' });
    return;
  }
  const price = Math.max(0, Math.min(10000, Number(body.price) || 0));
  const origRaw = Number(body.originalPrice);
  const originalPrice =
    Number.isFinite(origRaw) && origRaw >= price ? Math.min(10000, origRaw) : price;
  const discountPercent =
    originalPrice > price
      ? Math.min(95, Math.round(((originalPrice - price) / originalPrice) * 100))
      : 0;
  const fallbackImage = '/src/assets/images/product_eskimo_chocolate_1797812883280.jpg';
  const imageUrl = sanitizeImageUrl(body.imageUrl, fallbackImage);

  const store = readLocalStore();
  const id =
    typeof body.id === 'string' && body.id.trim()
      ? sanitizeId(body.id, 'prod')
      : sanitizeId(`prod_${Date.now()}_${Math.floor(Math.random() * 1000)}`, 'prod');

  const item = {
    id,
    name,
    description: String(body.description || '').trim().slice(0, 400),
    category: String(body.category || store.productGroups[0]?.slug || 'classicos')
      .trim()
      .slice(0, 60),
    price: Number(price.toFixed(2)),
    originalPrice: Number(originalPrice.toFixed(2)),
    discountPercent,
    imageUrl,
    isFeatured: Boolean(body.isFeatured),
    isPromo: Boolean(body.isPromo) || discountPercent > 0,
    inStock: body.inStock !== false,
  };

  const idx = store.products.findIndex((p) => p.id === id);
  if (idx >= 0) {
    store.products[idx] = item;
  } else {
    store.products.unshift(item);
  }

  const saved = writeLocalStore(store);
  res.json(saved);
});

app.patch('/api/admin/products/:id', requireManager, (req, res) => {
  const id = sanitizeId(req.params.id, 'prod');
  const body = (req.body || {}) as Record<string, unknown>;
  const store = readLocalStore();
  const idx = store.products.findIndex((p) => p.id === id);
  if (idx < 0) {
    res.status(404).json({ error: 'Produto não encontrado.' });
    return;
  }
  const current = store.products[idx];
  const nextPrice =
    body.price !== undefined
      ? Math.max(0, Math.min(10000, Number(body.price) || 0))
      : current.price;
  const nextOrigRaw =
    body.originalPrice !== undefined
      ? Math.max(0, Math.min(10000, Number(body.originalPrice) || 0))
      : current.originalPrice;
  const nextOrig = nextOrigRaw >= nextPrice ? nextOrigRaw : nextPrice;
  const nextDiscount =
    nextOrig > nextPrice
      ? Math.min(95, Math.round(((nextOrig - nextPrice) / nextOrig) * 100))
      : 0;

  store.products[idx] = {
    ...current,
    price: Number(nextPrice.toFixed(2)),
    originalPrice: Number(nextOrig.toFixed(2)),
    discountPercent:
      typeof body.discountPercent === 'number' && Number.isFinite(body.discountPercent)
        ? Math.max(0, Math.min(95, Math.round(body.discountPercent)))
        : nextDiscount,
    isFeatured:
      body.isFeatured !== undefined ? Boolean(body.isFeatured) : current.isFeatured,
    isPromo:
      body.isPromo !== undefined
        ? Boolean(body.isPromo)
        : current.isPromo || nextDiscount > 0,
    inStock: body.inStock !== undefined ? Boolean(body.inStock) : current.inStock,
  };

  const saved = writeLocalStore(store);
  res.json(saved);
});

app.delete('/api/admin/products/:id', requireManager, (req, res) => {
  const id = sanitizeId(req.params.id, 'prod');
  const store = readLocalStore();
  store.products = store.products.filter((p) => p.id !== id);
  const saved = writeLocalStore(store);
  res.json(saved);
});

app.post('/api/admin/catalog/import-defaults', requireManager, (_req, res) => {
  const store = readLocalStore();
  const defaults = resetCatalogDefaults();
  store.products = defaults.products;
  store.productGroups = defaults.productGroups;
  const saved = writeLocalStore(store);
  res.json(saved);
});

app.post('/api/admin/delivery-zones', requireManager, (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const name = String(body.name || '').trim().slice(0, 80);
  if (name.length < 2) {
    res.status(400).json({ error: 'Nome da zona/raio inválido.' });
    return;
  }
  const store = readLocalStore();
  const id =
    typeof body.id === 'string' && body.id.trim()
      ? sanitizeId(body.id, 'zone')
      : sanitizeId(`radius_${Date.now()}_${Math.floor(Math.random() * 1000)}`, 'zone');

  const neighborhoods = Array.isArray(body.neighborhoods)
    ? body.neighborhoods
        .map((n) => String(n || '').trim().slice(0, 80))
        .filter(Boolean)
        .slice(0, 25)
    : [];
  const cepPrefixes = Array.isArray(body.cepPrefixes)
    ? body.cepPrefixes
        .map((c) => String(c || '').replace(/\D/g, '').slice(0, 12))
        .filter(Boolean)
        .slice(0, 15)
    : [];

  const maxKmRaw = Number(body.maxKm);
  const zone = {
    id,
    name,
    neighborhoods,
    cepPrefixes,
    maxKm:
      Number.isFinite(maxKmRaw) && maxKmRaw >= 0
        ? Math.min(200, Number(maxKmRaw.toFixed(2)))
        : undefined,
    color: String(body.color || '#dc2626').slice(0, 20),
    fee: Number(Math.max(0, Math.min(500, Number(body.fee) || 0)).toFixed(2)),
    estimatedMinutes: Math.max(
      5,
      Math.min(180, Math.round(Number(body.estimatedMinutes) || 25))
    ),
    active: body.active !== false,
  };

  const idx = store.deliveryZones.findIndex((z) => z.id === id);
  if (idx >= 0) {
    store.deliveryZones[idx] = zone;
  } else {
    store.deliveryZones.push(zone);
  }

  const saved = writeLocalStore(store);
  res.json(saved);
});

app.patch('/api/admin/delivery-zones/:id', requireManager, (req, res) => {
  const id = sanitizeId(req.params.id, 'zone');
  const body = (req.body || {}) as Record<string, unknown>;
  const store = readLocalStore();
  const idx = store.deliveryZones.findIndex((z) => z.id === id);
  if (idx < 0) {
    res.status(404).json({ error: 'Raio não encontrado.' });
    return;
  }
  store.deliveryZones[idx] = {
    ...store.deliveryZones[idx],
    active:
      body.active !== undefined
        ? Boolean(body.active)
        : store.deliveryZones[idx].active,
  };
  const saved = writeLocalStore(store);
  res.json(saved);
});

app.delete('/api/admin/delivery-zones/:id', requireManager, (req, res) => {
  const id = sanitizeId(req.params.id, 'zone');
  const store = readLocalStore();
  store.deliveryZones = store.deliveryZones.filter((z) => z.id !== id);
  const saved = writeLocalStore(store);
  res.json(saved);
});

app.post('/api/admin/delivery-zones/import-defaults', requireManager, (_req, res) => {
  const store = readLocalStore();
  store.deliveryZones = resetZonesDefaults();
  const saved = writeLocalStore(store);
  res.json(saved);
});

app.put('/api/admin/settings', requireManager, (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const store = readLocalStore();
  const cur = store.settings;

  const cleanTime = (val: unknown, fallback: string) => {
    if (typeof val !== 'string') return fallback;
    const t = val.trim();
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : fallback;
  };

  const freeNb = Array.isArray(body.freeDeliveryNeighborhoods)
    ? body.freeDeliveryNeighborhoods
        .map((n) => String(n || '').trim().slice(0, 80))
        .filter((n) => n.length >= 2)
        .slice(0, 25)
    : cur.freeDeliveryNeighborhoods || [];

  const latVal = body.storeLat;
  const lngVal = body.storeLng;

  store.settings = {
    storeName: String(body.storeName || cur.storeName || 'EskimóFood')
      .trim()
      .slice(0, 80),
    storeWhatsapp:
      body.storeWhatsapp !== undefined
        ? String(body.storeWhatsapp || '').trim().slice(0, 25)
        : cur.storeWhatsapp || '',
    freeDeliveryThreshold: Math.max(
      0,
      Math.min(10000, Number(body.freeDeliveryThreshold ?? cur.freeDeliveryThreshold) || 0)
    ),
    freeDeliveryMinQty: Math.max(
      0,
      Math.min(1000, Math.floor(Number(body.freeDeliveryMinQty ?? cur.freeDeliveryMinQty) || 0))
    ),
    freeDeliveryNeighborhoods: freeNb,
    defaultDeliveryFee: Math.max(
      0,
      Math.min(500, Number(body.defaultDeliveryFee ?? cur.defaultDeliveryFee) || 0)
    ),
    defaultEstimatedMinutes:
      String(body.defaultEstimatedMinutes || cur.defaultEstimatedMinutes || '30–45 min')
        .trim()
        .slice(0, 30),
    storeLat:
      latVal === null
        ? null
        : typeof latVal === 'number' && Number.isFinite(latVal) && latVal >= -90 && latVal <= 90
          ? latVal
          : cur.storeLat ?? null,
    storeLng:
      lngVal === null
        ? null
        : typeof lngVal === 'number' && Number.isFinite(lngVal) && lngVal >= -180 && lngVal <= 180
          ? lngVal
          : cur.storeLng ?? null,
    storeAddress:
      body.storeAddress !== undefined
        ? String(body.storeAddress || '').trim().slice(0, 200)
        : cur.storeAddress || '',
    fuelPricePerLiter: Number(
      Math.max(0, Math.min(100, Number(body.fuelPricePerLiter ?? cur.fuelPricePerLiter) || 0)).toFixed(2)
    ),
    kmPerLiter: Number(
      Math.max(0, Math.min(200, Number(body.kmPerLiter ?? cur.kmPerLiter) || 0)).toFixed(2)
    ),
    openingTime: cleanTime(body.openingTime, cur.openingTime || '09:00'),
    closingTime: cleanTime(body.closingTime, cur.closingTime || '22:00'),
    scheduleEnabled:
      body.scheduleEnabled !== undefined
        ? Boolean(body.scheduleEnabled)
        : cur.scheduleEnabled ?? true,
    manualClosed:
      body.manualClosed !== undefined
        ? Boolean(body.manualClosed)
        : cur.manualClosed === true,
    closedMessage:
      body.closedMessage !== undefined
        ? String(body.closedMessage || '').trim().slice(0, 160)
        : cur.closedMessage || '',
  };

  const saved = writeLocalStore(store);
  res.json(saved);
});

app.get('/api/whatsapp/status', requireManager, (_req, res) => {
  res.json({ ...waState });
});

app.post('/api/whatsapp/connect', requireManager, async (req, res) => {
  try {
    const forceFresh = Boolean(req.body?.fresh);
    const state = await connectWhatsApp(forceFresh);
    res.json(state);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Falha ao iniciar conexão do WhatsApp.',
    });
  }
});

app.post('/api/whatsapp/pairing-code', requireManager, async (req, res) => {
  const rawPhone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
  const candidates = buildPhoneCandidates(rawPhone);
  if (candidates.length === 0) {
    res.status(400).json({ error: 'Informe um número de WhatsApp válido com DDD.' });
    return;
  }

  await connectWhatsApp(true);
  if (!waSocket) {
    res.status(500).json({ error: 'Não foi possível iniciar sessão do WhatsApp.' });
    return;
  }

  try {
    const code = await waSocket.requestPairingCode(candidates[0]);
    waState.pairingCode = code;
    waState.updatedAt = Date.now();
    res.json({ ...waState, pairingCode: code });
  } catch (err) {
    res.status(500).json({
      error:
        err instanceof Error
          ? err.message
          : 'Erro ao gerar código de pareamento. Tente via QR Code.',
    });
  }
});

app.post('/api/whatsapp/disconnect', requireManager, async (_req, res) => {
  await disconnectWhatsApp();
  res.json({ ...waState });
});

app.post('/api/whatsapp/send-test', requireManager, async (req, res) => {
  if (waState.status !== 'connected' || !waSocket) {
    res.status(409).json({ error: 'Conecte o WhatsApp escaneando o QR Code primeiro.' });
    return;
  }
  const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
  const text =
    typeof req.body?.message === 'string' && req.body.message.trim()
      ? req.body.message.trim().slice(0, 1000)
      : 'Teste de integração EskimóFood: conexão WhatsApp ativa e pronta para enviar comprovantes!';

  if (phone.replace(/\D/g, '').length < 10) {
    res.status(400).json({ error: 'Informe um número de WhatsApp válido com DDD.' });
    return;
  }

  try {
    const jid = await resolveWhatsAppJid(phone);
    await waSocket.sendMessage(jid, { text });
    res.json({ ok: true, jid });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Erro ao enviar mensagem de teste.',
    });
  }
});

app.post('/api/whatsapp/send-receipt', requireManager, async (req, res) => {
  const body = req.body as Partial<SendReceiptBody>;
  if (
    !body ||
    typeof body.phone !== 'string' ||
    typeof body.orderNumber !== 'string' ||
    typeof body.customerName !== 'string' ||
    !Array.isArray(body.items) ||
    body.items.length === 0
  ) {
    res.status(400).json({ error: 'Dados do pedido inválidos para envio do comprovante.' });
    return;
  }

  const sanitized: SendReceiptBody = {
    phone: body.phone.slice(0, 25),
    orderNumber: body.orderNumber.slice(0, 24),
    customerName: body.customerName.slice(0, 100),
    items: body.items.slice(0, 30).map((it) => ({
      name: String(it.name || '').slice(0, 100),
      quantity: Math.max(1, Math.min(99, Number(it.quantity) || 1)),
      unitPrice: Math.max(0, Number(it.unitPrice) || 0),
    })),
    subtotal: Math.max(0, Number(body.subtotal) || 0),
    deliveryFee: Math.max(0, Number(body.deliveryFee) || 0),
    total: Math.max(0, Number(body.total) || 0),
    paymentMethod: String(body.paymentMethod || 'dinheiro').slice(0, 20),
    changeFor: typeof body.changeFor === 'string' ? body.changeFor.slice(0, 40) : '',
    address: String(body.address || '').slice(0, 260),
    recognizedZone: String(body.recognizedZone || 'Entrega padrão').slice(0, 100),
    estimatedMinutes: String(body.estimatedMinutes || '25–35 min').slice(0, 30),
    locationCoords: typeof body.locationCoords === 'string' ? body.locationCoords.slice(0, 60) : '',
    locationUrl: typeof body.locationUrl === 'string' ? body.locationUrl.slice(0, 300) : '',
  };

  const formattedMessage = formatReceiptMessage(sanitized);

  if (waState.status !== 'connected' || !waSocket) {
    res.status(409).json({
      error: 'WhatsApp não conectado via QR Code.',
      fallbackMessage: formattedMessage,
    });
    return;
  }

  try {
    const jid = await resolveWhatsAppJid(sanitized.phone);
    await waSocket.sendMessage(jid, { text: formattedMessage });
    res.json({ ok: true, jid, messagePreview: formattedMessage });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Falha ao enviar comprovante no WhatsApp.',
      fallbackMessage: formattedMessage,
    });
  }
});

app.post('/api/whatsapp/send-status', requireManager, async (req, res) => {
  const body = req.body as {
    phone?: string;
    orderNumber?: string;
    customerName?: string;
    status?: string;
    estimatedMinutes?: string;
    total?: number;
    paymentMethod?: string;
  };

  if (!body || typeof body.phone !== 'string' || typeof body.orderNumber !== 'string') {
    res.status(400).json({ error: 'Dados inválidos para notificação no WhatsApp.' });
    return;
  }

  const phone = body.phone.slice(0, 25);
  if (phone.replace(/\D/g, '').length < 10) {
    res.status(400).json({ error: 'Cliente sem número de WhatsApp cadastrado.' });
    return;
  }

  const orderNumber = body.orderNumber.slice(0, 24);
  const name = (typeof body.customerName === 'string' && body.customerName.trim()
    ? body.customerName.trim()
    : 'Cliente'
  ).slice(0, 100);
  const eta = String(body.estimatedMinutes || '25–35 min').slice(0, 30);
  const totalFormatted = formatBRL(Math.max(0, Number(body.total) || 0));
  const paymentLabel =
    PAYMENT_LABELS[String(body.paymentMethod || '')] || String(body.paymentMethod || 'na entrega');

  let message = '';
  if (body.status === 'out_for_delivery') {
    message = [
      `*EskimóFood — Saiu para Entrega!*`,
      ``,
      `Olá, *${name}*! Seu pedido *#${orderNumber}* já está a caminho.`,
      `*Previsão:* ${eta}`,
      `*Pagamento na entrega:* ${paymentLabel} (${totalFormatted})`,
      ``,
      `Qualquer detalhe da entrega, responda por aqui no WhatsApp!`,
    ].join('\n');
  } else if (body.status === 'delivered') {
    message = [
      `*EskimóFood — Pedido Entregue!*`,
      ``,
      `Olá, *${name}*! Confirmamos a entrega do seu pedido *#${orderNumber}*.`,
      `Obrigado por escolher a *EskimóFood*!`,
    ].join('\n');
  } else if (body.status === 'cancelled') {
    message = [
      `*EskimóFood — Pedido Cancelado*`,
      ``,
      `Olá, *${name}*! Seu pedido *#${orderNumber}* foi cancelado.`,
      `Responda aqui no WhatsApp caso queira refazer ou tirar dúvidas.`,
    ].join('\n');
  } else {
    res.status(400).json({ error: 'Status de pedido não suportado para notificação.' });
    return;
  }

  if (waState.status !== 'connected' || !waSocket) {
    res.status(409).json({
      error: 'WhatsApp não conectado via QR Code.',
      fallbackMessage: message,
    });
    return;
  }

  try {
    const jid = await resolveWhatsAppJid(phone);
    await waSocket.sendMessage(jid, { text: message });
    res.json({ ok: true, jid, messagePreview: message });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Falha ao enviar atualização no WhatsApp.',
      fallbackMessage: message,
    });
  }
});

async function startServer() {
  const distDir = path.resolve(process.cwd(), 'dist');
  const hasBuiltDist = fs.existsSync(path.join(distDir, 'index.html'));
  const isDevCommand =
    process.env.npm_lifecycle_event === 'dev' ||
    process.env.DISABLE_HMR === 'true';
  const useProductionAssets =
    process.env.NODE_ENV === 'production' || (!isDevCommand && hasBuiltDist);

  if (!useProductionAssets) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.all('/api/*', (_req, res) => {
      res.status(404).json({ error: 'Endpoint da API não encontrado.' });
    });
    app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
      if (req.path.startsWith('/api/')) {
        console.error('[API Error]', err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'Erro interno no servidor da API.' });
        return;
      }
      next(err);
    });
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`EskimóFood server running on http://0.0.0.0:${PORT}`);
    if (fs.existsSync(path.join(AUTH_DIR, 'creds.json'))) {
      void connectWhatsApp(false);
    }
  });
}

void startServer();
