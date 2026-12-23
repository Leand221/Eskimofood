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
  readWhatsAppGatewayConfig,
  resetCatalogDefaults,
  resetZonesDefaults,
  resolveWritableDir,
  sanitizeId,
  sanitizeImageUrl,
  writeLocalStore,
  writeWhatsAppGatewayConfig,
} from './server/localStore.ts';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const AUTH_DIR = resolveWritableDir(
  path.resolve(process.cwd(), 'whatsapp-auth'),
  'eskimofood-whatsapp-auth'
);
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
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const resp = await fetch(
      'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
      { signal: controller.signal }
    );
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} fetching Google public certificates`);
    }
    const certs = (await resp.json()) as Record<string, string>;
    const cacheControl = resp.headers.get('cache-control') || '';
    const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
    const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
    certCache = { certs, expiresAt: now + maxAgeSec * 1000 };
    return certs;
  } catch (err) {
    if (certCache?.certs) {
      return certCache.certs;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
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
  const altHeaderRaw = req.headers['x-firebase-token'];
  const altToken = Array.isArray(altHeaderRaw) ? altHeaderRaw[0] : altHeaderRaw || '';
  const token = authHeader.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : altToken.trim();
  if (!token || token.length > 8192) {
    res.status(401).json({ error: 'Autenticação necessária.' });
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

// --- WhatsApp Dual-Engine Integration (Built-in Baileys + External Evolution API) ---
type WhatsAppStatus = 'disconnected' | 'connecting' | 'qr' | 'connected' | 'error';

interface WhatsAppState {
  mode: 'baileys' | 'evolution';
  status: WhatsAppStatus;
  qrDataUrl: string | null;
  pairingCode: string | null;
  phoneNumber: string | null;
  pushName: string | null;
  lastError: string | null;
  detail: string | null;
  updatedAt: number;
}

const waState: WhatsAppState = {
  mode: readWhatsAppGatewayConfig().mode,
  status: 'disconnected',
  qrDataUrl: null,
  pairingCode: null,
  phoneNumber: null,
  pushName: null,
  lastError: null,
  detail: null,
  updatedAt: Date.now(),
};

let waSocket: ReturnType<typeof baileys.makeWASocket> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempts = 0;
let manualDisconnect = false;
let connectInProgress = false;
let qrEmittedThisAttempt = false;
let qrWaiters: Array<() => void> = [];

function recordUnexpectedServerError(source: string, err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`[Server ${source}]`, err);
  if (connectInProgress || waState.status === 'connecting') {
    connectInProgress = false;
    waSocket = null;
    waState.status = 'error';
    waState.qrDataUrl = null;
    waState.detail = null;
    waState.lastError = `Erro no módulo WhatsApp (${source}): ${msg}`;
    waState.updatedAt = Date.now();
    notifyWaiters();
  }
}

process.on('uncaughtException', (err) => {
  recordUnexpectedServerError('uncaughtException', err);
});

process.on('unhandledRejection', (reason) => {
  recordUnexpectedServerError('unhandledRejection', reason);
});

function notifyWaiters(): void {
  const waiters = qrWaiters;
  qrWaiters = [];
  waiters.forEach((fn) => fn());
}

function waitForQrOrStateChange(timeoutMs = 7000): Promise<void> {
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
    fs.mkdirSync(AUTH_DIR, { recursive: true });
  } catch {
    // Ignore cleanup errors
  }
}

function describeBaileysCloseReason(statusCode: number | undefined, rawMsg?: string): string {
  if (statusCode === 405) {
    return 'O WhatsApp recusou a conexão direta do servidor (código 405). Isso ocorre em hospedagens compartilhadas. Use o modo "API Externa (Evolution API)" nesta mesma aba.';
  }
  if (statusCode === 408 || rawMsg?.toLowerCase().includes('timed out')) {
    return 'Tempo limite esgotado ao conectar com os servidores do WhatsApp (web.whatsapp.net). Verifique se a hospedagem libera conexões WebSocket externas ou use "API Externa".';
  }
  if (statusCode === 401) {
    return 'Sessão desconectada no celular. Clique em "Gerar QR Code WhatsApp" para parear novamente.';
  }
  if (statusCode === 428) {
    return 'A conexão foi interrompida antes de concluir o pareamento. Tente gerar um novo QR Code.';
  }
  return `Não foi possível conectar ao WhatsApp direto deste servidor (${statusCode ? `código ${statusCode}` : rawMsg || 'rede'}). Tente novamente ou use o modo "API Externa".`;
}

async function startBaileysConnection(forceFresh = false): Promise<void> {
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
    return;
  } else if (waSocket && (waState.status === 'connected' || waState.status === 'qr')) {
    return;
  }

  connectInProgress = true;
  qrEmittedThisAttempt = false;
  waState.mode = 'baileys';
  waState.status = 'connecting';
  waState.qrDataUrl = null;
  waState.pairingCode = null;
  waState.lastError = null;
  waState.detail = 'Preparando credenciais da sessão...';
  waState.updatedAt = Date.now();

  try {
    fs.mkdirSync(AUTH_DIR, { recursive: true });
    const { state, saveCreds } = await baileys.useMultiFileAuthState(AUTH_DIR);

    waState.detail = 'Consultando versão compatível do WhatsApp Web...';
    waState.updatedAt = Date.now();
    let version: [number, number, number] = [2, 3000, 1060042243];
    try {
      const latest = await Promise.race([
        baileys.fetchLatestBaileysVersion(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 3500)),
      ]);
      if (Array.isArray(latest.version) && latest.version.length === 3) {
        version = latest.version;
      }
    } catch {
      // Fallback to recent pinned version
    }

    waState.detail = 'Abrindo conexão segura com o WhatsApp Web...';
    waState.updatedAt = Date.now();

    const makeSocket =
      baileys.makeWASocket ||
      (baileys as unknown as { default?: typeof baileys.makeWASocket }).default;
    if (typeof makeSocket !== 'function') {
      throw new Error('Biblioteca Baileys indisponível nesta compilação do servidor.');
    }

    const sock = makeSocket({
      version,
      auth: state,
      logger: pino({ level: 'silent' }),
      browser: baileys.Browsers.ubuntu('Chrome'),
      syncFullHistory: false,
      markOnlineOnConnect: false,
      connectTimeoutMs: 25000,
      qrTimeout: 45000,
      keepAliveIntervalMs: 20000,
    });

    waSocket = sock;
    sock.ev.on('creds.update', saveCreds);

    const wsClient = (sock as unknown as { ws?: { on?: (ev: string, cb: (e: unknown) => void) => void } }).ws;
    wsClient?.on?.('error', (wsErr) => {
      console.error('[WhatsApp WS error]', wsErr);
    });

    sock.ev.on('connection.update', async (update) => {
      if (waSocket !== sock) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        qrEmittedThisAttempt = true;
        try {
          const dataUrl = await QRCode.toDataURL(qr, {
            width: 320,
            margin: 2,
            color: { dark: '#111827', light: '#FFFFFF' },
          });
          waState.mode = 'baileys';
          waState.status = 'qr';
          waState.qrDataUrl = dataUrl;
          waState.lastError = null;
          waState.detail = 'QR Code pronto! Escaneie pelo WhatsApp no celular.';
          waState.updatedAt = Date.now();
          connectInProgress = false;
          notifyWaiters();
        } catch {
          waState.status = 'error';
          waState.lastError = 'Erro ao renderizar imagem do QR Code.';
          waState.detail = null;
          connectInProgress = false;
          notifyWaiters();
        }
      }

      if (connection === 'open') {
        reconnectAttempts = 0;
        connectInProgress = false;
        const rawId = sock.user?.id || '';
        const phone = rawId.split(':')[0]?.split('@')[0] || null;
        waState.mode = 'baileys';
        waState.status = 'connected';
        waState.qrDataUrl = null;
        waState.pairingCode = null;
        waState.phoneNumber = phone;
        waState.pushName = sock.user?.name || 'EskimóFood';
        waState.lastError = null;
        waState.detail = 'Conectado e pronto para enviar comprovantes.';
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
          waState.detail = null;
          waState.lastError = loggedOut ? 'Sessão encerrada no aparelho. Gere um novo QR Code.' : null;
          waState.updatedAt = Date.now();
          notifyWaiters();
          return;
        }

        if (restartRequired) {
          waState.status = 'connecting';
          waState.qrDataUrl = null;
          waState.lastError = null;
          waState.detail = 'Finalizando pareamento com o WhatsApp...';
          waState.updatedAt = Date.now();
          reconnectTimer = setTimeout(() => {
            void startBaileysConnection(false);
          }, 300);
          return;
        }

        const isRegistered = Boolean(state.creds?.registered);
        // If pre-QR connection was actively rejected (405) or failed after QR timeout, surface immediately
        if (statusCode === 405 || (!isRegistered && qrEmittedThisAttempt)) {
          waState.status = 'error';
          waState.qrDataUrl = null;
          waState.detail = null;
          waState.lastError = describeBaileysCloseReason(statusCode, err?.message);
          waState.updatedAt = Date.now();
          notifyWaiters();
          return;
        }

        const maxRetries = isRegistered ? 4 : 1;
        if (reconnectAttempts < maxRetries) {
          reconnectAttempts += 1;
          waState.status = 'connecting';
          waState.lastError = null;
          waState.detail = `Reconectando ao WhatsApp (tentativa ${reconnectAttempts}/${maxRetries})...`;
          waState.updatedAt = Date.now();
          reconnectTimer = setTimeout(() => {
            void startBaileysConnection(false);
          }, 1200 * reconnectAttempts);
        } else {
          waState.status = 'error';
          waState.qrDataUrl = null;
          waState.detail = null;
          waState.lastError = describeBaileysCloseReason(statusCode, err?.message);
          waState.updatedAt = Date.now();
          notifyWaiters();
        }
      }
    });
  } catch (err) {
    waSocket = null;
    connectInProgress = false;
    waState.status = 'error';
    waState.qrDataUrl = null;
    waState.detail = null;
    waState.lastError =
      err instanceof Error ? err.message : 'Falha ao iniciar conexão WhatsApp no servidor.';
    waState.updatedAt = Date.now();
    notifyWaiters();
  }
}

function triggerWhatsAppConnectAsync(forceFresh = false): WhatsAppState {
  waState.mode = 'baileys';
  waState.status = 'connecting';
  if (forceFresh) {
    waState.qrDataUrl = null;
    waState.pairingCode = null;
  }
  waState.lastError = null;
  waState.detail = 'Iniciando conexão com o WhatsApp Web...';
  waState.updatedAt = Date.now();
  void startBaileysConnection(forceFresh);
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
    waState.detail = null;
    waState.updatedAt = Date.now();
  }
}

// --- External HTTP Gateway Helpers (Evolution API v1/v2 Compatible) ---
function sanitizeGatewayUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    const host = u.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '169.254.169.254'
    ) {
      return '';
    }
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function normalizeQrDataUrl(rawBase64: unknown): string | null {
  if (typeof rawBase64 !== 'string' || !rawBase64.trim()) return null;
  const trimmed = rawBase64.trim();
  if (trimmed.startsWith('data:image/')) return trimmed;
  return `data:image/png;base64,${trimmed}`;
}

async function fetchEvolutionJson(
  url: string,
  apiKey: string,
  init: RequestInit = {}
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const resp = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        apikey: apiKey,
        ...(init.headers || {}),
      },
    });
    const text = await resp.text();
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = { raw: text.slice(0, 200) };
    }
    return { ok: resp.ok, status: resp.status, data };
  } finally {
    clearTimeout(timer);
  }
}

async function getEvolutionStatus(): Promise<WhatsAppState> {
  const cfg = readWhatsAppGatewayConfig();
  if (!cfg.apiUrl || !cfg.apiKey || !cfg.instanceName) {
    return {
      mode: 'evolution',
      status: 'disconnected',
      qrDataUrl: null,
      pairingCode: null,
      phoneNumber: null,
      pushName: null,
      lastError: null,
      detail: 'Preencha a URL, Instância e API Key abaixo para conectar.',
      updatedAt: Date.now(),
    };
  }
  try {
    const res = await fetchEvolutionJson(
      `${cfg.apiUrl}/instance/connectionState/${encodeURIComponent(cfg.instanceName)}`,
      cfg.apiKey
    );
    const inst = (res.data.instance || res.data) as Record<string, unknown>;
    const rawState = String(inst?.state || res.data.state || '').toLowerCase();
    if (res.ok && (rawState === 'open' || rawState === 'connected')) {
      return {
        mode: 'evolution',
        status: 'connected',
        qrDataUrl: null,
        pairingCode: null,
        phoneNumber: null,
        pushName: `Evolution · ${cfg.instanceName}`,
        lastError: null,
        detail: 'Gateway externo conectado.',
        updatedAt: Date.now(),
      };
    }
    if (res.status === 404) {
      return {
        mode: 'evolution',
        status: 'disconnected',
        qrDataUrl: null,
        pairingCode: null,
        phoneNumber: null,
        pushName: null,
        lastError: null,
        detail: `Instância "${cfg.instanceName}" pronta para ser criada ao gerar QR Code.`,
        updatedAt: Date.now(),
      };
    }
    return {
      mode: 'evolution',
      status: waState.mode === 'evolution' && waState.status === 'qr' ? 'qr' : 'disconnected',
      qrDataUrl: waState.mode === 'evolution' ? waState.qrDataUrl : null,
      pairingCode: waState.mode === 'evolution' ? waState.pairingCode : null,
      phoneNumber: null,
      pushName: null,
      lastError: res.ok ? null : `Gateway retornou HTTP ${res.status}.`,
      detail: rawState ? `Estado atual: ${rawState}` : null,
      updatedAt: Date.now(),
    };
  } catch (err) {
    return {
      mode: 'evolution',
      status: 'error',
      qrDataUrl: null,
      pairingCode: null,
      phoneNumber: null,
      pushName: null,
      lastError:
        err instanceof Error
          ? `Falha ao consultar API Externa: ${err.message}`
          : 'Falha ao consultar API Externa.',
      detail: null,
      updatedAt: Date.now(),
    };
  }
}

async function connectEvolution(): Promise<WhatsAppState> {
  const cfg = readWhatsAppGatewayConfig();
  if (!cfg.apiUrl || !cfg.apiKey || !cfg.instanceName) {
    return {
      mode: 'evolution',
      status: 'error',
      qrDataUrl: null,
      pairingCode: null,
      phoneNumber: null,
      pushName: null,
      lastError: 'Informe URL da API, Instância e API Key antes de gerar o QR Code.',
      detail: null,
      updatedAt: Date.now(),
    };
  }

  let res = await fetchEvolutionJson(
    `${cfg.apiUrl}/instance/connect/${encodeURIComponent(cfg.instanceName)}`,
    cfg.apiKey
  );

  // Create instance automatically if it does not exist yet
  if (res.status === 404) {
    res = await fetchEvolutionJson(`${cfg.apiUrl}/instance/create`, cfg.apiKey, {
      method: 'POST',
      body: JSON.stringify({
        instanceName: cfg.instanceName,
        qrcode: true,
        integration: 'WHATSAPP-BAILEYS',
      }),
    });
  }

  const qrObj = (res.data.qrcode || res.data) as Record<string, unknown>;
  const qrDataUrl = normalizeQrDataUrl(qrObj?.base64 || res.data.base64);
  const pairingCode =
    typeof qrObj?.pairingCode === 'string'
      ? qrObj.pairingCode
      : typeof res.data.pairingCode === 'string'
        ? res.data.pairingCode
        : null;

  const instState = String(
    ((res.data.instance || {}) as Record<string, unknown>).state || res.data.state || ''
  ).toLowerCase();

  if (instState === 'open' || instState === 'connected') {
    waState.mode = 'evolution';
    waState.status = 'connected';
    waState.qrDataUrl = null;
    waState.pushName = `Evolution · ${cfg.instanceName}`;
    waState.lastError = null;
    waState.detail = 'Gateway externo conectado.';
    waState.updatedAt = Date.now();
    return { ...waState };
  }

  if (res.ok && qrDataUrl) {
    waState.mode = 'evolution';
    waState.status = 'qr';
    waState.qrDataUrl = qrDataUrl;
    waState.pairingCode = pairingCode;
    waState.lastError = null;
    waState.detail = 'QR Code recebido da API Externa. Escaneie pelo celular.';
    waState.updatedAt = Date.now();
    return { ...waState };
  }

  return {
    mode: 'evolution',
    status: 'error',
    qrDataUrl: null,
    pairingCode: null,
    phoneNumber: null,
    pushName: null,
    lastError:
      String(res.data.message || res.data.error || '') ||
      `API Externa retornou HTTP ${res.status} sem QR Code.`,
    detail: null,
    updatedAt: Date.now(),
  };
}

async function sendWhatsAppMessageUnified(phone: string, text: string): Promise<string> {
  const cfg = readWhatsAppGatewayConfig();
  if (cfg.mode === 'evolution') {
    if (!cfg.apiUrl || !cfg.apiKey || !cfg.instanceName) {
      throw new Error('Configure a API Externa antes de enviar mensagens.');
    }
    const candidates = buildPhoneCandidates(phone);
    if (candidates.length === 0) {
      throw new Error('Número de WhatsApp inválido.');
    }
    const res = await fetchEvolutionJson(
      `${cfg.apiUrl}/message/sendText/${encodeURIComponent(cfg.instanceName)}`,
      cfg.apiKey,
      {
        method: 'POST',
        body: JSON.stringify({
          number: candidates[0],
          text,
          options: { delay: 400 },
        }),
      }
    );
    if (!res.ok) {
      throw new Error(
        String(res.data.message || res.data.error || '') ||
          `Erro HTTP ${res.status} na API Externa.`
      );
    }
    return `${candidates[0]}@s.whatsapp.net`;
  }

  if (waState.status !== 'connected' || !waSocket) {
    throw new Error('WhatsApp não conectado via QR Code.');
  }
  const jid = await resolveWhatsAppJid(phone);
  await waSocket.sendMessage(jid, { text });
  return jid;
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
  const cfg = readWhatsAppGatewayConfig();
  res.json({
    ok: true,
    mode: cfg.mode,
    whatsappStatus: waState.status,
    lastError: waState.lastError,
    detail: waState.detail,
    nodeVersion: process.version,
  });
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

app.get('/api/whatsapp/config', requireManager, (_req, res) => {
  const cfg = readWhatsAppGatewayConfig();
  res.json({
    mode: cfg.mode,
    apiUrl: cfg.apiUrl,
    instanceName: cfg.instanceName,
    hasApiKey: Boolean(cfg.apiKey),
    apiKeyPreview:
      cfg.apiKey.length >= 6 ? `••••${cfg.apiKey.slice(-4)}` : cfg.apiKey ? '••••' : '',
  });
});

app.post('/api/whatsapp/config', requireManager, async (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const current = readWhatsAppGatewayConfig();
  const mode = body.mode === 'evolution' ? 'evolution' : 'baileys';

  let apiUrl = current.apiUrl;
  if (body.apiUrl !== undefined) {
    const rawUrl = String(body.apiUrl || '').trim();
    if (!rawUrl) {
      apiUrl = '';
    } else {
      const cleanUrl = sanitizeGatewayUrl(rawUrl);
      if (!cleanUrl) {
        res.status(400).json({
          error: 'Informe uma URL HTTPS/HTTP pública válida para a API Externa.',
        });
        return;
      }
      apiUrl = cleanUrl;
    }
  }

  const instanceRaw =
    body.instanceName !== undefined ? String(body.instanceName || '').trim() : current.instanceName;
  const instanceName = instanceRaw.replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 64) || 'eskimofood';
  const apiKey =
    typeof body.apiKey === 'string' && body.apiKey.trim()
      ? body.apiKey.trim().slice(0, 240)
      : current.apiKey;

  const saved = writeWhatsAppGatewayConfig({
    mode,
    apiUrl,
    instanceName,
    apiKey,
    updatedAt: new Date().toISOString(),
  });

  if (mode === 'evolution') {
    await disconnectWhatsApp().catch(() => undefined);
    waState.mode = 'evolution';
  } else {
    waState.mode = 'baileys';
    waState.lastError = null;
    waState.detail = null;
  }

  res.json({
    mode: saved.mode,
    apiUrl: saved.apiUrl,
    instanceName: saved.instanceName,
    hasApiKey: Boolean(saved.apiKey),
    apiKeyPreview:
      saved.apiKey.length >= 6 ? `••••${saved.apiKey.slice(-4)}` : saved.apiKey ? '••••' : '',
  });
});

app.get('/api/whatsapp/status', requireManager, async (_req, res) => {
  const cfg = readWhatsAppGatewayConfig();
  if (cfg.mode === 'evolution') {
    const status = await getEvolutionStatus();
    res.json(status);
    return;
  }
  res.json({ ...waState, mode: 'baileys' });
});

app.post('/api/whatsapp/connect', requireManager, async (req, res) => {
  try {
    const cfg = readWhatsAppGatewayConfig();
    if (cfg.mode === 'evolution') {
      const state = await connectEvolution();
      res.json(state);
      return;
    }
    const forceFresh = Boolean(req.body?.fresh);
    const state = triggerWhatsAppConnectAsync(forceFresh);
    res.json(state);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Falha ao iniciar conexão do WhatsApp.',
    });
  }
});

app.post('/api/whatsapp/pairing-code', requireManager, async (req, res) => {
  const cfg = readWhatsAppGatewayConfig();
  if (cfg.mode === 'evolution') {
    res.status(400).json({
      error: 'O código de 8 dígitos é apenas para o modo direto no servidor. No modo API Externa, use o botão Gerar QR Code.',
    });
    return;
  }

  const rawPhone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
  const candidates = buildPhoneCandidates(rawPhone);
  if (candidates.length === 0) {
    res.status(400).json({ error: 'Informe um número de WhatsApp válido com DDD.' });
    return;
  }

  triggerWhatsAppConnectAsync(true);
  await waitForQrOrStateChange(9000);

  if (waState.status === 'error' || !waSocket) {
    res.status(500).json({
      error: waState.lastError || 'Não foi possível abrir o túnel com o WhatsApp Web.',
    });
    return;
  }

  try {
    const code = await waSocket.requestPairingCode(candidates[0]);
    const formatted = code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
    waState.pairingCode = formatted;
    waState.detail = 'Código de pareamento gerado. Digite no WhatsApp do celular.';
    waState.updatedAt = Date.now();
    res.json({ ...waState, pairingCode: formatted });
  } catch (err) {
    res.status(500).json({
      error:
        err instanceof Error
          ? err.message
          : 'Erro ao gerar código de pareamento. Tente via QR Code ou API Externa.',
    });
  }
});

app.post('/api/whatsapp/disconnect', requireManager, async (_req, res) => {
  const cfg = readWhatsAppGatewayConfig();
  if (cfg.mode === 'evolution') {
    if (cfg.apiUrl && cfg.apiKey && cfg.instanceName) {
      await fetchEvolutionJson(
        `${cfg.apiUrl}/instance/logout/${encodeURIComponent(cfg.instanceName)}`,
        cfg.apiKey,
        { method: 'DELETE' }
      ).catch(() => undefined);
    }
    waState.mode = 'evolution';
    waState.status = 'disconnected';
    waState.qrDataUrl = null;
    waState.pairingCode = null;
    waState.lastError = null;
    waState.detail = 'Sessão encerrada na API Externa.';
    res.json({ ...waState });
    return;
  }

  await disconnectWhatsApp();
  res.json({ ...waState });
});

app.post('/api/whatsapp/send-test', requireManager, async (req, res) => {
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
    const jid = await sendWhatsAppMessageUnified(phone, text);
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

  try {
    const jid = await sendWhatsAppMessageUnified(sanitized.phone, formattedMessage);
    res.json({ ok: true, jid, messagePreview: formattedMessage });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Falha ao enviar comprovante no WhatsApp.';
    const status = message.includes('não conectado') ? 409 : 500;
    res.status(status).json({
      error: message,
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

  try {
    const jid = await sendWhatsAppMessageUnified(phone, message);
    res.json({ ok: true, jid, messagePreview: message });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Falha ao enviar atualização no WhatsApp.';
    const status = errMsg.includes('não conectado') ? 409 : 500;
    res.status(status).json({
      error: errMsg,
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
    if (
      readWhatsAppGatewayConfig().mode === 'baileys' &&
      fs.existsSync(path.join(AUTH_DIR, 'creds.json'))
    ) {
      void startBaileysConnection(false);
    }
  });
}

void startServer();
