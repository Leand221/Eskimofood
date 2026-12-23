import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';

interface FirebaseConfigFile {
  projectId: string;
  firestoreDatabaseId: string;
}

const FIREBASE_CONFIG_PATH = path.resolve(process.cwd(), 'firebase-applet-config.json');
const firebaseConfig: FirebaseConfigFile = JSON.parse(
  fs.readFileSync(FIREBASE_CONFIG_PATH, 'utf-8')
);

const PRIMARY_ADMIN_EMAIL = 'leandguitar22@gmail.com';
const EXTRA_ADMIN_EMAILS = (process.env.EXTRA_ADMIN_EMAILS || '')
  .split(',')
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);

interface CertCache {
  certs: Record<string, string>;
  expiresAt: number;
}
let certCache: CertCache | null = null;
const adminUidCache = new Map<string, { allowed: boolean; expiresAt: number }>();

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

export function warmFirebaseCertCache(): void {
  void getGooglePublicCerts().catch(() => undefined);
}

function base64UrlDecode(segment: string): Buffer {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  email_verified: boolean;
}

export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseUser> {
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
    email?: string;
    email_verified?: boolean;
  };

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported JWT algorithm');
  }

  let certs = await getGooglePublicCerts();
  let cert = certs[header.kid];
  if (!cert) {
    // Key rotation: invalidate cache once and refetch
    certCache = null;
    certs = await getGooglePublicCerts();
    cert = certs[header.kid];
    if (!cert) {
      throw new Error('Unknown key ID');
    }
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

  const cached = adminUidCache.get(user.uid);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.allowed;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const dbId = firebaseConfig.firestoreDatabaseId || '(default)';
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      firebaseConfig.projectId
    )}/databases/${encodeURIComponent(dbId)}/documents/admins/${encodeURIComponent(user.uid)}`;
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${rawToken}` },
      signal: controller.signal,
    });
    const allowed = resp.ok;
    adminUidCache.set(user.uid, { allowed, expiresAt: Date.now() + 5 * 60 * 1000 });
    return allowed;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export interface AuthenticatedRequest extends Request {
  adminUser?: VerifiedFirebaseUser;
}

export async function requireManager(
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
