import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import dotenv from 'dotenv';
import { requireManager, warmFirebaseCertCache } from './server/auth.ts';
import {
  readLocalStore,
  resetCatalogDefaults,
  resetZonesDefaults,
  sanitizeId,
  sanitizeImageUrl,
  writeLocalStore,
} from './server/localStore.ts';
import {
  autoResumeWhatsAppOnBoot,
  createWhatsAppRouter,
  getWhatsAppHealthSnapshot,
  recordWhatsAppCrash,
} from './server/whatsapp.ts';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;

process.on('uncaughtException', (err) => {
  recordWhatsAppCrash('uncaughtException', err);
});

process.on('unhandledRejection', (reason) => {
  recordWhatsAppCrash('unhandledRejection', reason);
});

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '256kb' }));

// --- Public Health & Store Endpoints ---
app.get('/api/health', (_req, res) => {
  const wa = getWhatsAppHealthSnapshot();
  res.json({
    ok: true,
    mode: wa.mode,
    whatsappStatus: wa.whatsappStatus,
    lastError: wa.lastError,
    detail: wa.detail,
    uptimeSec: Math.round(process.uptime()),
    nodeVersion: process.version,
  });
});

app.get('/api/store/whatsapp-number', (_req, res) => {
  const wa = getWhatsAppHealthSnapshot();
  res.json({ phoneNumber: wa.phoneNumber });
});

app.get('/api/catalog', (_req, res) => {
  res.json(readLocalStore());
});

// --- Embedded WhatsApp API Router (/api/whatsapp/*) ---
app.use('/api/whatsapp', createWhatsAppRouter());

// --- Manager Catalog, Delivery Zones & Store Settings Endpoints ---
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

  res.json(writeLocalStore(store));
});

app.delete('/api/admin/product-groups/:id', requireManager, (req, res) => {
  const id = sanitizeId(req.params.id, 'grp');
  const store = readLocalStore();
  store.productGroups = store.productGroups.filter((g) => g.id !== id);
  res.json(writeLocalStore(store));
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

  res.json(writeLocalStore(store));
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

  res.json(writeLocalStore(store));
});

app.delete('/api/admin/products/:id', requireManager, (req, res) => {
  const id = sanitizeId(req.params.id, 'prod');
  const store = readLocalStore();
  store.products = store.products.filter((p) => p.id !== id);
  res.json(writeLocalStore(store));
});

app.post('/api/admin/catalog/import-defaults', requireManager, (_req, res) => {
  const store = readLocalStore();
  const defaults = resetCatalogDefaults();
  store.products = defaults.products;
  store.productGroups = defaults.productGroups;
  res.json(writeLocalStore(store));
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

  res.json(writeLocalStore(store));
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
  res.json(writeLocalStore(store));
});

app.delete('/api/admin/delivery-zones/:id', requireManager, (req, res) => {
  const id = sanitizeId(req.params.id, 'zone');
  const store = readLocalStore();
  store.deliveryZones = store.deliveryZones.filter((z) => z.id !== id);
  res.json(writeLocalStore(store));
});

app.post('/api/admin/delivery-zones/import-defaults', requireManager, (_req, res) => {
  const store = readLocalStore();
  store.deliveryZones = resetZonesDefaults();
  res.json(writeLocalStore(store));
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

  const departureNb = Array.isArray(body.departureOnlyNeighborhoods)
    ? body.departureOnlyNeighborhoods
        .map((n) => String(n || '').trim().slice(0, 80))
        .filter((n) => n.length >= 2)
        .slice(0, 100)
    : cur.departureOnlyNeighborhoods || [];

  const blockedNb = Array.isArray(body.blockedNeighborhoods)
    ? body.blockedNeighborhoods
        .map((n) => String(n || '').trim().slice(0, 80))
        .filter((n) => n.length >= 2)
        .slice(0, 100)
    : cur.blockedNeighborhoods || [];

  const blockedCt = Array.isArray(body.blockedCities)
    ? body.blockedCities
        .map((n) => String(n || '').trim().slice(0, 80))
        .filter((n) => n.length >= 2)
        .slice(0, 100)
    : cur.blockedCities || [];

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
    departureOnlyFee: Number(
      Math.max(0, Math.min(500, Number(body.departureOnlyFee ?? cur.departureOnlyFee ?? 0) || 0)).toFixed(2)
    ),
    departureOnlyNeighborhoods: departureNb,
    blockedNeighborhoods: blockedNb,
    blockedCities: blockedCt,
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
    manualOverride: (() => {
      const ov = body.manualOverride;
      if (ov === 'auto' || ov === 'force_open' || ov === 'force_closed') {
        return ov;
      }
      if (body.manualClosed !== undefined) {
        return body.manualClosed ? 'force_closed' : 'auto';
      }
      if (
        cur.manualOverride === 'auto' ||
        cur.manualOverride === 'force_open' ||
        cur.manualOverride === 'force_closed'
      ) {
        return cur.manualOverride;
      }
      return cur.manualClosed ? 'force_closed' : 'auto';
    })(),
    manualOverrideUntil: (() => {
      const nextOv =
        body.manualOverride === 'auto' ||
        body.manualOverride === 'force_open' ||
        body.manualOverride === 'force_closed'
          ? body.manualOverride
          : body.manualClosed !== undefined
            ? body.manualClosed
              ? 'force_closed'
              : 'auto'
            : cur.manualOverride || (cur.manualClosed ? 'force_closed' : 'auto');
      if (nextOv === 'auto') return null;
      if (body.manualOverrideUntil === null || body.manualOverrideUntil === '') {
        return null;
      }
      if (typeof body.manualOverrideUntil === 'string') {
        const ms = Date.parse(body.manualOverrideUntil);
        return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
      }
      return cur.manualOverrideUntil || null;
    })(),
    manualClosed: (() => {
      const ov = body.manualOverride;
      if (ov === 'force_closed') return true;
      if (ov === 'force_open' || ov === 'auto') return false;
      return body.manualClosed !== undefined
        ? Boolean(body.manualClosed)
        : cur.manualClosed === true;
    })(),
    weeklySchedule: (() => {
      const raw = body.weeklySchedule as Record<string, Record<string, unknown>> | undefined;
      const fallbackOpen = cleanTime(body.openingTime, cur.openingTime || '09:00');
      const fallbackClose = cleanTime(body.closingTime, cur.closingTime || '22:00');
      const keys = ['0', '1', '2', '3', '4', '5', '6'] as const;
      const out: Record<string, { open: boolean; openingTime: string; closingTime: string }> = {};
      for (const k of keys) {
        const entry = raw && typeof raw === 'object' ? raw[k] : undefined;
        const curEntry = cur.weeklySchedule?.[k];
        out[k] = {
          open:
            entry && typeof entry.open === 'boolean'
              ? entry.open
              : curEntry && typeof curEntry.open === 'boolean'
                ? curEntry.open
                : true,
          openingTime: cleanTime(
            entry?.openingTime,
            curEntry?.openingTime || fallbackOpen
          ),
          closingTime: cleanTime(
            entry?.closingTime,
            curEntry?.closingTime || fallbackClose
          ),
        };
      }
      return out as typeof cur.weeklySchedule;
    })(),
    closedMessage:
      body.closedMessage !== undefined
        ? String(body.closedMessage || '').trim().slice(0, 160)
        : cur.closedMessage || '',
  };

  res.json(writeLocalStore(store));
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
    warmFirebaseCertCache();
    autoResumeWhatsAppOnBoot();
  });
}

void startServer();
