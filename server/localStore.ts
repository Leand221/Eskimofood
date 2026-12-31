import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_DELIVERY_ZONES,
  DEFAULT_PRODUCT_GROUPS,
  DEFAULT_PRODUCTS,
  DEFAULT_STORE_SETTINGS,
} from '../src/lib/catalog.ts';
import type {
  DeliveryZone,
  Product,
  ProductGroup,
  StoreSettings,
  WhatsAppProviderMode,
} from '../src/types.ts';

export interface LocalStoreData {
  products: Product[];
  productGroups: ProductGroup[];
  deliveryZones: DeliveryZone[];
  settings: StoreSettings;
  updatedAt: string;
}

export interface WhatsAppGatewayConfig {
  mode: WhatsAppProviderMode;
  apiUrl: string;
  instanceName: string;
  apiKey: string;
  updatedAt: string;
}

export function resolveWritableDir(preferredDir: string, tmpFolderName: string): string {
  try {
    fs.mkdirSync(preferredDir, { recursive: true });
    const probe = path.join(preferredDir, `.probe_${process.pid}`);
    fs.writeFileSync(probe, 'ok', 'utf-8');
    fs.unlinkSync(probe);
    return preferredDir;
  } catch {
    const fallbackDir = path.join(os.tmpdir(), tmpFolderName);
    fs.mkdirSync(fallbackDir, { recursive: true });
    return fallbackDir;
  }
}

const DATA_DIR = resolveWritableDir(
  path.resolve(process.cwd(), 'data'),
  'eskimofood-data'
);
const STORE_FILE = path.join(DATA_DIR, 'store.json');
const WA_CONFIG_FILE = path.join(DATA_DIR, 'whatsapp-gateway.json');

function createDefaultStoreData(): LocalStoreData {
  return {
    products: DEFAULT_PRODUCTS.map((p) => ({ ...p })),
    productGroups: DEFAULT_PRODUCT_GROUPS.map((g) => ({ ...g })),
    deliveryZones: DEFAULT_DELIVERY_ZONES.map((z) => ({
      ...z,
      neighborhoods: [...z.neighborhoods],
      cepPrefixes: [...z.cepPrefixes],
    })),
    settings: {
      ...DEFAULT_STORE_SETTINGS,
      freeDeliveryNeighborhoods: [
        ...(DEFAULT_STORE_SETTINGS.freeDeliveryNeighborhoods || []),
      ],
      departureOnlyNeighborhoods: [
        ...(DEFAULT_STORE_SETTINGS.departureOnlyNeighborhoods || []),
      ],
      blockedNeighborhoods: [
        ...(DEFAULT_STORE_SETTINGS.blockedNeighborhoods || []),
      ],
      blockedCities: [...(DEFAULT_STORE_SETTINGS.blockedCities || [])],
      weeklySchedule: DEFAULT_STORE_SETTINGS.weeklySchedule
        ? {
            '0': { ...DEFAULT_STORE_SETTINGS.weeklySchedule['0'] },
            '1': { ...DEFAULT_STORE_SETTINGS.weeklySchedule['1'] },
            '2': { ...DEFAULT_STORE_SETTINGS.weeklySchedule['2'] },
            '3': { ...DEFAULT_STORE_SETTINGS.weeklySchedule['3'] },
            '4': { ...DEFAULT_STORE_SETTINGS.weeklySchedule['4'] },
            '5': { ...DEFAULT_STORE_SETTINGS.weeklySchedule['5'] },
            '6': { ...DEFAULT_STORE_SETTINGS.weeklySchedule['6'] },
          }
        : undefined,
    },
    updatedAt: new Date().toISOString(),
  };
}

export function sanitizeImageUrl(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim().slice(0, 1200);
  if (!trimmed) return fallback;
  if (trimmed.startsWith('/')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return trimmed;
    }
  } catch {
    // Reject invalid URLs
  }
  return fallback;
}

export function sanitizeId(raw: unknown, fallbackPrefix = 'item'): string {
  const clean = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 80);
  return clean.length >= 2
    ? clean
    : `${fallbackPrefix}_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
}

export function readLocalStore(): LocalStoreData {
  try {
    if (!fs.existsSync(STORE_FILE)) {
      const initial = createDefaultStoreData();
      writeLocalStore(initial);
      return initial;
    }
    const raw = fs.readFileSync(STORE_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<LocalStoreData>;
    const defaults = createDefaultStoreData();
    return {
      products: Array.isArray(parsed.products)
        ? parsed.products
        : defaults.products,
      productGroups: Array.isArray(parsed.productGroups)
        ? [...parsed.productGroups].sort(
            (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
          )
        : defaults.productGroups,
      deliveryZones: Array.isArray(parsed.deliveryZones)
        ? parsed.deliveryZones
        : defaults.deliveryZones,
      settings:
        parsed.settings && typeof parsed.settings === 'object'
          ? { ...defaults.settings, ...parsed.settings }
          : defaults.settings,
      updatedAt:
        typeof parsed.updatedAt === 'string'
          ? parsed.updatedAt
          : defaults.updatedAt,
    };
  } catch {
    return createDefaultStoreData();
  }
}

export function writeLocalStore(data: LocalStoreData): LocalStoreData {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const next: LocalStoreData = {
    ...data,
    productGroups: [...data.productGroups].sort(
      (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
    ),
    updatedAt: new Date().toISOString(),
  };
  const tmpFile = `${STORE_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(next, null, 2), 'utf-8');
  fs.renameSync(tmpFile, STORE_FILE);
  return next;
}

export function resetCatalogDefaults(): Pick<
  LocalStoreData,
  'products' | 'productGroups'
> {
  const defaults = createDefaultStoreData();
  return {
    products: defaults.products,
    productGroups: defaults.productGroups,
  };
}

export function resetZonesDefaults(): DeliveryZone[] {
  return createDefaultStoreData().deliveryZones;
}

export function readWhatsAppGatewayConfig(): WhatsAppGatewayConfig {
  const fallback: WhatsAppGatewayConfig = {
    mode: 'baileys',
    apiUrl: '',
    instanceName: 'eskimofood',
    apiKey: '',
    updatedAt: new Date().toISOString(),
  };
  try {
    if (!fs.existsSync(WA_CONFIG_FILE)) return fallback;
    const raw = fs.readFileSync(WA_CONFIG_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<WhatsAppGatewayConfig>;
    return {
      mode: parsed.mode === 'evolution' ? 'evolution' : 'baileys',
      apiUrl: typeof parsed.apiUrl === 'string' ? parsed.apiUrl : '',
      instanceName:
        typeof parsed.instanceName === 'string' && parsed.instanceName.trim()
          ? parsed.instanceName.trim()
          : 'eskimofood',
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
      updatedAt:
        typeof parsed.updatedAt === 'string' ? parsed.updatedAt : fallback.updatedAt,
    };
  } catch {
    return fallback;
  }
}

export function writeWhatsAppGatewayConfig(
  cfg: WhatsAppGatewayConfig
): WhatsAppGatewayConfig {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const next: WhatsAppGatewayConfig = {
    ...cfg,
    updatedAt: new Date().toISOString(),
  };
  const tmpFile = `${WA_CONFIG_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(next, null, 2), 'utf-8');
  fs.renameSync(tmpFile, WA_CONFIG_FILE);
  return next;
}
