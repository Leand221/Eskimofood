import fs from 'node:fs';
import path from 'node:path';
import express, { type Router } from 'express';
import pino from 'pino';
import QRCode from 'qrcode';
import * as baileys from '@whiskeysockets/baileys';
import { requireManager } from './auth.ts';
import {
  readWhatsAppGatewayConfig,
  resolveWritableDir,
  writeWhatsAppGatewayConfig,
} from './localStore.ts';
import type { WhatsAppProviderMode, WhatsAppState } from '../src/types.ts';

const AUTH_DIR = resolveWritableDir(
  path.resolve(process.cwd(), 'whatsapp-auth'),
  'eskimofood-whatsapp-auth'
);

const FALLBACK_WA_VERSION: [number, number, number] = [2, 3000, 1060042243];
let cachedWaVersion: { version: [number, number, number]; expiresAt: number } | null = null;

const PAYMENT_LABELS: Record<string, string> = {
  dinheiro: 'Dinheiro na entrega',
  credito: 'Maquininha — Cartão de Crédito',
  debito: 'Maquininha — Cartão de Débito',
  pix: 'Pix na entrega',
};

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
let stateWaiters: Array<() => void> = [];

function notifyWaiters(): void {
  const waiters = stateWaiters;
  stateWaiters = [];
  waiters.forEach((fn) => fn());
}

function waitForQrOrStateChange(timeoutMs = 3000): Promise<void> {
  if (waState.status === 'qr' || waState.status === 'connected' || waState.status === 'error') {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      stateWaiters = stateWaiters.filter((fn) => fn !== done);
      resolve();
    }, timeoutMs);
    stateWaiters.push(done);
  });
}

function resetAuthDirectory(): void {
  try {
    if (fs.existsSync(AUTH_DIR)) {
      fs.rmSync(AUTH_DIR, { recursive: true, force: true });
    }
    fs.mkdirSync(AUTH_DIR, { recursive: true });
  } catch {
    // Ignore cleanup failures
  }
}

function ensureHealthyAuthDir(): void {
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  const credsPath = path.join(AUTH_DIR, 'creds.json');
  if (fs.existsSync(credsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(credsPath, 'utf-8')) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object') {
        resetAuthDirectory();
      }
    } catch {
      resetAuthDirectory();
    }
  }
}

async function getWaWebVersion(): Promise<[number, number, number]> {
  const now = Date.now();
  if (cachedWaVersion && cachedWaVersion.expiresAt > now) {
    return cachedWaVersion.version;
  }
  try {
    const latest = await Promise.race([
      baileys.fetchLatestBaileysVersion(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 1800)),
    ]);
    if (Array.isArray(latest.version) && latest.version.length === 3) {
      const version = latest.version as [number, number, number];
      cachedWaVersion = { version, expiresAt: now + 6 * 60 * 60 * 1000 };
      return version;
    }
  } catch {
    // Fallback to pinned version if version endpoint is slow
  }
  return cachedWaVersion?.version || FALLBACK_WA_VERSION;
}

function describeBaileysCloseReason(statusCode: number | undefined, rawMsg?: string): string {
  if (statusCode === 405) {
    return 'O WhatsApp recusou a conexão direta deste IP de hospedagem (código 405). Use o gateway alternativo (Evolution API) abaixo nesta mesma aba para conectar sem bloqueios.';
  }
  if (statusCode === 408 || rawMsg?.toLowerCase().includes('timed out')) {
    return 'Tempo limite esgotado ao conectar ao WhatsApp Web. Verifique se a hospedagem libera WebSockets externos ou use o gateway alternativo abaixo.';
  }
  if (statusCode === 401) {
    return 'Sessão encerrada no aparelho. Clique em "Gerar QR Code WhatsApp" para parear novamente.';
  }
  if (statusCode === 428) {
    return 'Conexão interrompida antes de concluir o pareamento. Tente gerar o QR Code novamente.';
  }
  return `Falha na conexão direta com o WhatsApp (${statusCode ? `código ${statusCode}` : rawMsg || 'rede'}). Tente novamente ou use o gateway alternativo.`;
}

export function recordWhatsAppCrash(source: string, err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`[WhatsApp ${source}]`, err);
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
  waState.detail = 'Preparando sessão segura do WhatsApp...';
  waState.updatedAt = Date.now();

  try {
    ensureHealthyAuthDir();
    const { state, saveCreds } = await baileys.useMultiFileAuthState(AUTH_DIR);

    waState.detail = 'Conectando aos servidores do WhatsApp Web...';
    waState.updatedAt = Date.now();

    const version = await getWaWebVersion();
    const makeSocket =
      baileys.makeWASocket ||
      (baileys as unknown as { default?: typeof baileys.makeWASocket }).default;

    if (typeof makeSocket !== 'function') {
      throw new Error('Módulo interno do WhatsApp indisponível nesta build.');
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

    const wsClient = (
      sock as unknown as { ws?: { on?: (ev: string, cb: (e: unknown) => void) => void } }
    ).ws;
    wsClient?.on?.('error', (wsErr) => {
      console.error('[WhatsApp WS]', wsErr);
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
          waState.lastError = 'Falha ao renderizar imagem do QR Code.';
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
        waState.detail = 'Conectado e pronto para enviar comprovantes automaticamente.';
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
          waState.lastError = loggedOut
            ? 'Sessão encerrada no celular. Gere um novo QR Code.'
            : null;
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
          }, 250);
          return;
        }

        const isRegistered = Boolean(state.creds?.registered);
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
          waState.detail = `Reconectando ao WhatsApp (${reconnectAttempts}/${maxRetries})...`;
          waState.updatedAt = Date.now();
          reconnectTimer = setTimeout(() => {
            void startBaileysConnection(false);
          }, 1000 * reconnectAttempts);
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

async function disconnectBaileys(): Promise<void> {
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
    notifyWaiters();
  }
}

// --- Optional External Gateway (Evolution API v1/v2) ---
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
      detail: 'Preencha a URL, Instância e API Key do gateway externo.',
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
          ? `Falha ao consultar gateway externo: ${err.message}`
          : 'Falha ao consultar gateway externo.',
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
    waState.detail = 'QR Code recebido. Escaneie pelo celular.';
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
      `Gateway retornou HTTP ${res.status} sem QR Code.`,
    detail: null,
    updatedAt: Date.now(),
  };
}

// --- Phone Normalization & Messaging Helpers ---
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

async function sendWhatsAppText(phone: string, text: string): Promise<string> {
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
          options: { delay: 300 },
        }),
      }
    );
    if (!res.ok) {
      throw new Error(
        String(res.data.message || res.data.error || '') ||
          `Erro HTTP ${res.status} no gateway externo.`
      );
    }
    return `${candidates[0]}@s.whatsapp.net`;
  }

  if (waState.status !== 'connected' || !waSocket) {
    throw new Error('WhatsApp não conectado. Gere o QR Code na aba WhatsApp API.');
  }
  const jid = await resolveWhatsAppJid(phone);
  await waSocket.sendMessage(jid, { text });
  return jid;
}

function formatBRL(value: number): string {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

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

export function getWhatsAppHealthSnapshot(): {
  mode: WhatsAppProviderMode;
  whatsappStatus: WhatsAppState['status'];
  phoneNumber: string | null;
  lastError: string | null;
  detail: string | null;
} {
  return {
    mode: readWhatsAppGatewayConfig().mode,
    whatsappStatus: waState.status,
    phoneNumber: waState.status === 'connected' ? waState.phoneNumber : null,
    lastError: waState.lastError,
    detail: waState.detail ?? null,
  };
}

export function autoResumeWhatsAppOnBoot(): void {
  if (
    readWhatsAppGatewayConfig().mode === 'baileys' &&
    fs.existsSync(path.join(AUTH_DIR, 'creds.json'))
  ) {
    void startBaileysConnection(false);
  }
}

export function createWhatsAppRouter(): Router {
  const router = express.Router();

  router.get('/config', requireManager, (_req, res) => {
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

  router.post('/config', requireManager, async (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const current = readWhatsAppGatewayConfig();
    const mode: WhatsAppProviderMode = body.mode === 'evolution' ? 'evolution' : 'baileys';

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
      body.instanceName !== undefined
        ? String(body.instanceName || '').trim()
        : current.instanceName;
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
      await disconnectBaileys().catch(() => undefined);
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

  router.get('/status', requireManager, async (_req, res) => {
    const cfg = readWhatsAppGatewayConfig();
    if (cfg.mode === 'evolution') {
      const status = await getEvolutionStatus();
      res.json(status);
      return;
    }
    res.json({ ...waState, mode: 'baileys' });
  });

  router.post('/connect', requireManager, async (req, res) => {
    try {
      const cfg = readWhatsAppGatewayConfig();
      if (cfg.mode === 'evolution') {
        const state = await connectEvolution();
        res.json(state);
        return;
      }
      const forceFresh = Boolean(req.body?.fresh);
      waState.mode = 'baileys';
      waState.status = 'connecting';
      if (forceFresh) {
        waState.qrDataUrl = null;
        waState.pairingCode = null;
      }
      waState.lastError = null;
      waState.detail = 'Iniciando conexão direta com o WhatsApp Web...';
      waState.updatedAt = Date.now();

      void startBaileysConnection(forceFresh);
      await waitForQrOrStateChange(3000);
      res.json({ ...waState });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Falha ao iniciar conexão do WhatsApp.',
      });
    }
  });

  router.post('/pairing-code', requireManager, async (req, res) => {
    const cfg = readWhatsAppGatewayConfig();
    if (cfg.mode === 'evolution') {
      res.status(400).json({
        error: 'O código de 8 dígitos é apenas para o modo integrado do servidor. No gateway externo, use o QR Code.',
      });
      return;
    }

    const rawPhone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    const candidates = buildPhoneCandidates(rawPhone);
    if (candidates.length === 0) {
      res.status(400).json({ error: 'Informe um número de WhatsApp válido com DDD.' });
      return;
    }

    waState.mode = 'baileys';
    waState.status = 'connecting';
    waState.qrDataUrl = null;
    waState.pairingCode = null;
    waState.lastError = null;
    waState.detail = 'Preparando código de pareamento de 8 dígitos...';
    waState.updatedAt = Date.now();

    void startBaileysConnection(true);
    await waitForQrOrStateChange(9000);

    if (getWhatsAppHealthSnapshot().whatsappStatus === 'error' || !waSocket) {
      res.status(500).json({
        error: waState.lastError || 'Não foi possível abrir conexão com o WhatsApp Web.',
      });
      return;
    }

    try {
      const code = await waSocket.requestPairingCode(candidates[0]);
      const formatted = code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
      waState.pairingCode = formatted;
      waState.detail = 'Código gerado! Digite no WhatsApp do celular.';
      waState.updatedAt = Date.now();
      res.json({ ...waState, pairingCode: formatted });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Erro ao gerar código de pareamento. Tente via QR Code.',
      });
    }
  });

  router.post('/disconnect', requireManager, async (_req, res) => {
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
      waState.detail = 'Sessão encerrada no gateway externo.';
      res.json({ ...waState });
      return;
    }

    await disconnectBaileys();
    res.json({ ...waState });
  });

  router.post('/send-test', requireManager, async (req, res) => {
    const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    const text =
      typeof req.body?.message === 'string' && req.body.message.trim()
        ? req.body.message.trim().slice(0, 1000)
        : 'Teste EskimóFood: API do WhatsApp integrada e pronta para enviar comprovantes!';

    if (phone.replace(/\D/g, '').length < 10) {
      res.status(400).json({ error: 'Informe um número de WhatsApp válido com DDD.' });
      return;
    }

    try {
      const jid = await sendWhatsAppText(phone, text);
      res.json({ ok: true, jid });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Erro ao enviar mensagem de teste.',
      });
    }
  });

  router.post('/send-receipt', requireManager, async (req, res) => {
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
      const jid = await sendWhatsAppText(sanitized.phone, formattedMessage);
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

  router.post('/send-status', requireManager, async (req, res) => {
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
      const jid = await sendWhatsAppText(phone, message);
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

  return router;
}
