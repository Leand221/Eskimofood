import { useMemo, useState } from 'react';
import {
  BarChart3,
  Calendar,
  Check,
  Copy,
  Download,
  ExternalLink,
  Fuel,
  MapPin,
  MessageCircle,
  Package,
  RefreshCw,
  Route,
  Search,
  ShoppingBag,
  Trash2,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import { ORDER_STATUS_LABELS, PAYMENT_LABELS } from '../../lib/catalog';
import {
  buildAddressMapsUrl,
  calculateFuelStats,
  calculateHaversineKm,
  formatBRL,
  formatKm,
  formatPhoneBR,
  normalizeText,
  normalizeWhatsappBrazil,
  parseCoordsString,
} from '../../lib/delivery';
import type {
  DeliveryZone,
  OrderRecord,
  OrderStatus,
  PaymentMethod,
  StoreSettings,
} from '../../types';

interface ManagementTabProps {
  orders: OrderRecord[];
  settings: StoreSettings;
  zones: DeliveryZone[];
  loadingHistory: boolean;
  historyError?: string | null;
  lastSyncedAt?: number | null;
  busyOrderId: string | null;
  onRefreshHistory: () => void;
  onOpenZonesTab: () => void;
  onDeleteOrder: (order: OrderRecord) => void;
}

type ManagementSubTab = 'overview' | 'customers' | 'km' | 'history';
type PeriodFilter = 'today' | '7d' | '30d' | 'all';
type CustomerSort = 'spent' | 'orders' | 'recent' | 'name';

interface EnrichedOrder {
  order: OrderRecord;
  createdAtMs: number;
  dateKey: string;
  dateLabel: string;
  dateTimeLabel: string;
  distanceOneWayKm: number | null;
  distanceRoundTripKm: number | null;
  distanceSource: 'gps' | 'zone_text' | 'zone_radius' | 'none';
  fuelLiters: number | null;
  fuelCost: number | null;
  deliveryBalance: number | null;
  mapsUrl: string;
  whatsappDigits: string;
  itemCount: number;
}

interface CustomerSummary {
  key: string;
  name: string;
  whatsappRaw: string;
  whatsappDigits: string;
  whatsappFormatted: string;
  street: string;
  number: string;
  complement: string;
  neighborhood: string;
  cep: string;
  addressLine: string;
  mapsUrl: string;
  totalOrders: number;
  completedOrders: number;
  cancelledOrders: number;
  totalSpent: number;
  avgTicket: number;
  totalItems: number;
  lastOrderAtMs: number;
  firstOrderAtMs: number;
  distanceOneWayKm: number | null;
  topProducts: Array<{ name: string; quantity: number }>;
  neighborhoods: string[];
}

function getOrderCreatedAtMs(order: OrderRecord): number {
  const ts = order.createdAt as
    | { toMillis?: () => number; seconds?: number; nanoseconds?: number }
    | Date
    | null
    | undefined;
  if (!ts) return 0;
  if (ts instanceof Date) return ts.getTime();
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts.seconds === 'number') return ts.seconds * 1000;
  return 0;
}

function formatDateKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatShortDate(ms: number): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
  });
}

function formatDateTimeBR(ms: number): string {
  if (!ms) return 'Sem data';
  return new Date(ms).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function parseKmFromText(text?: string): number | null {
  if (!text) return null;
  const match = /([\d]+[.,]?[\d]*)\s*km\b/i.exec(text);
  if (!match) return null;
  const val = Number(match[1].replace(',', '.'));
  return Number.isFinite(val) && val > 0 && val < 500 ? val : null;
}

function csvCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

function downloadCsvFile(filename: string, headers: string[], rows: Array<Array<string | number | null | undefined>>) {
  const lines = [
    headers.map(csvCell).join(';'),
    ...rows.map((row) => row.map(csvCell).join(';')),
  ];
  const content = `\uFEFF${lines.join('\r\n')}`;
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function formatNumberCsv(value: number | null | undefined, decimals = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  return value.toFixed(decimals).replace('.', ',');
}

function buildOrderAddressLine(order: OrderRecord): string {
  const main = [order.addressStreet, order.addressNumber].filter(Boolean).join(', ');
  const parts = [
    main,
    order.addressComplement ? `(${order.addressComplement})` : '',
    order.addressNeighborhood,
    order.addressCep ? `CEP ${order.addressCep}` : '',
  ].filter(Boolean);
  return parts.join(' · ') || 'Endereço não informado';
}

export function ManagementTab({
  orders,
  settings,
  zones,
  loadingHistory,
  historyError,
  lastSyncedAt,
  busyOrderId,
  onRefreshHistory,
  onOpenZonesTab,
  onDeleteOrder,
}: ManagementTabProps) {
  const [subTab, setSubTab] = useState<ManagementSubTab>('overview');
  const [period, setPeriod] = useState<PeriodFilter>('30d');
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerSort, setCustomerSort] = useState<CustomerSort>('spent');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [historySearch, setHistorySearch] = useState('');
  const [historyStatusFilter, setHistoryStatusFilter] = useState<'all' | OrderStatus>('all');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const hasStoreCoords =
    typeof settings.storeLat === 'number' &&
    Number.isFinite(settings.storeLat) &&
    typeof settings.storeLng === 'number' &&
    Number.isFinite(settings.storeLng);

  const fuelPrice = Math.max(0, Number(settings.fuelPricePerLiter) || 0);
  const kmPerLiter = Math.max(0, Number(settings.kmPerLiter) || 0);
  const hasFuelConfig = fuelPrice > 0 && kmPerLiter > 0;
  const fuelStats = useMemo(
    () => calculateFuelStats(fuelPrice, kmPerLiter),
    [fuelPrice, kmPerLiter]
  );

  const periodCutoffMs = useMemo(() => {
    const now = new Date();
    if (period === 'today') {
      return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    }
    if (period === '7d') return Date.now() - 7 * 24 * 60 * 60 * 1000;
    if (period === '30d') return Date.now() - 30 * 24 * 60 * 60 * 1000;
    return 0;
  }, [period]);

  const enrichedOrders = useMemo<EnrichedOrder[]>(() => {
    const activeRadiusZones = zones.filter(
      (z) => z.active && typeof z.maxKm === 'number' && z.maxKm > 0
    );

    return orders
      .map((order) => {
        const createdAtMs = getOrderCreatedAtMs(order);
        let distanceOneWayKm: number | null = null;
        let distanceSource: EnrichedOrder['distanceSource'] = 'none';

        const customerCoords = parseCoordsString(order.locationCoords);
        if (hasStoreCoords && customerCoords) {
          distanceOneWayKm = calculateHaversineKm(
            settings.storeLat as number,
            settings.storeLng as number,
            customerCoords.lat,
            customerCoords.lng
          );
          distanceSource = 'gps';
        } else {
          const parsedFromZone = parseKmFromText(order.recognizedZone);
          if (parsedFromZone !== null) {
            distanceOneWayKm = parsedFromZone;
            distanceSource = 'zone_text';
          } else {
            const normZone = normalizeText(order.recognizedZone || '');
            const normNeighborhood = normalizeText(order.addressNeighborhood || '');
            const matchedZone =
              activeRadiusZones.find(
                (z) => normZone && normZone.includes(normalizeText(z.name))
              ) ||
              activeRadiusZones.find(
                (z) =>
                  normNeighborhood &&
                  z.neighborhoods.some((nb) => {
                    const cleanNb = normalizeText(nb);
                    return (
                      cleanNb.length >= 2 &&
                      (normNeighborhood.includes(cleanNb) || cleanNb.includes(normNeighborhood))
                    );
                  })
              );
            if (matchedZone && typeof matchedZone.maxKm === 'number') {
              distanceOneWayKm = matchedZone.maxKm;
              distanceSource = 'zone_radius';
            }
          }
        }

        const distanceRoundTripKm =
          distanceOneWayKm !== null ? distanceOneWayKm * 2 : null;
        const fuelLiters =
          distanceRoundTripKm !== null && hasFuelConfig
            ? distanceRoundTripKm / kmPerLiter
            : null;
        const fuelCost =
          distanceRoundTripKm !== null && hasFuelConfig
            ? distanceRoundTripKm * fuelStats.costPerKmOneWay
            : null;
        const deliveryBalance =
          fuelCost !== null ? (Number(order.deliveryFee) || 0) - fuelCost : null;

        const mapsUrl =
          order.locationUrl ||
          buildAddressMapsUrl({
            street: order.addressStreet || '',
            number: order.addressNumber || '',
            neighborhood: order.addressNeighborhood || '',
            cep: order.addressCep || '',
          });

        const itemCount = Array.isArray(order.items)
          ? order.items.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0)
          : 0;

        return {
          order,
          createdAtMs,
          dateKey: createdAtMs ? formatDateKey(createdAtMs) : 'sem-data',
          dateLabel: formatShortDate(createdAtMs),
          dateTimeLabel: formatDateTimeBR(createdAtMs),
          distanceOneWayKm,
          distanceRoundTripKm,
          distanceSource,
          fuelLiters,
          fuelCost,
          deliveryBalance,
          mapsUrl,
          whatsappDigits: normalizeWhatsappBrazil(order.customerWhatsapp || ''),
          itemCount,
        };
      })
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
  }, [
    orders,
    zones,
    hasStoreCoords,
    settings.storeLat,
    settings.storeLng,
    hasFuelConfig,
    kmPerLiter,
    fuelStats.costPerKmOneWay,
  ]);

  const periodOrders = useMemo(
    () =>
      periodCutoffMs === 0
        ? enrichedOrders
        : enrichedOrders.filter((e) => e.createdAtMs >= periodCutoffMs),
    [enrichedOrders, periodCutoffMs]
  );

  const validPeriodOrders = useMemo(
    () => periodOrders.filter((e) => e.order.status !== 'cancelled'),
    [periodOrders]
  );

  const cancelledPeriodOrders = useMemo(
    () => periodOrders.filter((e) => e.order.status === 'cancelled'),
    [periodOrders]
  );

  const salesMetrics = useMemo(() => {
    const revenue = validPeriodOrders.reduce((s, e) => s + (Number(e.order.total) || 0), 0);
    const subtotal = validPeriodOrders.reduce(
      (s, e) => s + (Number(e.order.subtotal) || 0),
      0
    );
    const deliveryFees = validPeriodOrders.reduce(
      (s, e) => s + (Number(e.order.deliveryFee) || 0),
      0
    );
    const itemsSold = validPeriodOrders.reduce((s, e) => s + e.itemCount, 0);
    const deliveredCount = validPeriodOrders.filter(
      (e) => e.order.status === 'delivered'
    ).length;
    const avgTicket = validPeriodOrders.length > 0 ? revenue / validPeriodOrders.length : 0;
    const cancelRate =
      periodOrders.length > 0
        ? (cancelledPeriodOrders.length / periodOrders.length) * 100
        : 0;

    const ordersWithKm = validPeriodOrders.filter((e) => e.distanceOneWayKm !== null);
    const exactGpsCount = ordersWithKm.filter((e) => e.distanceSource === 'gps').length;
    const estimatedKmCount = ordersWithKm.length - exactGpsCount;
    const totalOneWayKm = ordersWithKm.reduce(
      (s, e) => s + (e.distanceOneWayKm || 0),
      0
    );
    const totalRoundTripKm = totalOneWayKm * 2;
    const avgOneWayKm = ordersWithKm.length > 0 ? totalOneWayKm / ordersWithKm.length : 0;
    const totalFuelLiters =
      hasFuelConfig && totalRoundTripKm > 0 ? totalRoundTripKm / kmPerLiter : 0;
    const totalFuelCost =
      hasFuelConfig && totalRoundTripKm > 0
        ? totalRoundTripKm * fuelStats.costPerKmOneWay
        : 0;
    const deliveryNetProfit = hasFuelConfig ? deliveryFees - totalFuelCost : 0;

    return {
      revenue,
      subtotal,
      deliveryFees,
      itemsSold,
      deliveredCount,
      validCount: validPeriodOrders.length,
      cancelledCount: cancelledPeriodOrders.length,
      totalCount: periodOrders.length,
      avgTicket,
      cancelRate,
      ordersWithKmCount: ordersWithKm.length,
      exactGpsCount,
      estimatedKmCount,
      totalOneWayKm,
      totalRoundTripKm,
      avgOneWayKm,
      totalFuelLiters,
      totalFuelCost,
      deliveryNetProfit,
    };
  }, [
    validPeriodOrders,
    cancelledPeriodOrders.length,
    periodOrders.length,
    hasFuelConfig,
    kmPerLiter,
    fuelStats.costPerKmOneWay,
  ]);

  const paymentBreakdown = useMemo(() => {
    const methods: PaymentMethod[] = ['pix', 'credito', 'debito', 'dinheiro'];
    const map = new Map<PaymentMethod, { count: number; total: number }>();
    methods.forEach((m) => map.set(m, { count: 0, total: 0 }));
    validPeriodOrders.forEach((e) => {
      const m = e.order.paymentMethod || 'dinheiro';
      const current = map.get(m) || { count: 0, total: 0 };
      current.count += 1;
      current.total += Number(e.order.total) || 0;
      map.set(m, current);
    });
    const maxTotal = Math.max(
      1,
      ...Array.from(map.values()).map((v) => v.total)
    );
    return methods.map((method) => {
      const data = map.get(method) || { count: 0, total: 0 };
      const pct =
        salesMetrics.revenue > 0 ? (data.total / salesMetrics.revenue) * 100 : 0;
      return {
        method,
        label: PAYMENT_LABELS[method] || method,
        count: data.count,
        total: data.total,
        pct,
        barPct: data.total > 0 ? Math.max(4, (data.total / maxTotal) * 100) : 0,
      };
    });
  }, [validPeriodOrders, salesMetrics.revenue]);

  const dailySales = useMemo(() => {
    const map = new Map<string, { label: string; revenue: number; orders: number; km: number }>();
    validPeriodOrders.forEach((e) => {
      if (!e.createdAtMs) return;
      const cur = map.get(e.dateKey) || {
        label: e.dateLabel,
        revenue: 0,
        orders: 0,
        km: 0,
      };
      cur.revenue += Number(e.order.total) || 0;
      cur.orders += 1;
      cur.km += e.distanceRoundTripKm || 0;
      map.set(e.dateKey, cur);
    });
    const list = Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-14)
      .map(([key, val]) => ({ key, ...val }));
    const maxRev = Math.max(1, ...list.map((d) => d.revenue));
    return list.map((d) => ({
      ...d,
      barPct: d.revenue > 0 ? Math.max(6, (d.revenue / maxRev) * 100) : 0,
    }));
  }, [validPeriodOrders]);

  const topProducts = useMemo(() => {
    const map = new Map<string, { name: string; quantity: number; revenue: number }>();
    validPeriodOrders.forEach((e) => {
      (e.order.items || []).forEach((it) => {
        const key = it.productId || normalizeText(it.name);
        const cur = map.get(key) || { name: it.name, quantity: 0, revenue: 0 };
        const qty = Number(it.quantity) || 0;
        cur.quantity += qty;
        cur.revenue += qty * (Number(it.unitPrice) || 0);
        map.set(key, cur);
      });
    });
    const list = Array.from(map.values())
      .sort((a, b) => b.quantity - a.quantity || b.revenue - a.revenue)
      .slice(0, 12);
    const maxQty = Math.max(1, ...list.map((p) => p.quantity));
    return list.map((p) => ({
      ...p,
      barPct: p.quantity > 0 ? Math.max(6, (p.quantity / maxQty) * 100) : 0,
    }));
  }, [validPeriodOrders]);

  const zoneBreakdown = useMemo(() => {
    const map = new Map<
      string,
      {
        name: string;
        orders: number;
        revenue: number;
        feeSum: number;
        kmSum: number;
        kmCount: number;
      }
    >();
    validPeriodOrders.forEach((e) => {
      const label = (e.order.addressNeighborhood || '').trim() || 'Não informado';
      const key = normalizeText(label) || 'nao-informado';
      const cur = map.get(key) || {
        name: label,
        orders: 0,
        revenue: 0,
        feeSum: 0,
        kmSum: 0,
        kmCount: 0,
      };
      cur.orders += 1;
      cur.revenue += Number(e.order.total) || 0;
      cur.feeSum += Number(e.order.deliveryFee) || 0;
      if (e.distanceOneWayKm !== null) {
        cur.kmSum += e.distanceOneWayKm;
        cur.kmCount += 1;
      }
      map.set(key, cur);
    });
    return Array.from(map.values())
      .sort((a, b) => b.revenue - a.revenue || b.orders - a.orders)
      .slice(0, 12);
  }, [validPeriodOrders]);

  // Customer CRM built from ALL loaded orders (so you never lose a customer when switching periods)
  const customers = useMemo<CustomerSummary[]>(() => {
    const map = new Map<
      string,
      CustomerSummary & { productCounts: Map<string, { name: string; quantity: number }>; nbSet: Set<string> }
    >();

    enrichedOrders.forEach((e) => {
      const o = e.order;
      const phoneKey = e.whatsappDigits;
      const nameNorm = normalizeText(o.customerName || '');
      const streetNorm = normalizeText(o.addressStreet || '');
      const key =
        phoneKey.length >= 10
          ? `wa:${phoneKey}`
          : nameNorm || streetNorm
            ? `addr:${nameNorm}|${streetNorm}`
            : `order:${o.id}`;

      let cur = map.get(key);
      if (!cur) {
        cur = {
          key,
          name: (o.customerName || '').trim() || 'Cliente sem nome',
          whatsappRaw: o.customerWhatsapp || '',
          whatsappDigits: phoneKey,
          whatsappFormatted: phoneKey
            ? formatPhoneBR(phoneKey.startsWith('55') ? phoneKey.slice(2) : phoneKey)
            : o.customerWhatsapp || 'Não informado',
          street: o.addressStreet || '',
          number: o.addressNumber || '',
          complement: o.addressComplement || '',
          neighborhood: o.addressNeighborhood || '',
          cep: o.addressCep || '',
          addressLine: buildOrderAddressLine(o),
          mapsUrl: e.mapsUrl,
          totalOrders: 0,
          completedOrders: 0,
          cancelledOrders: 0,
          totalSpent: 0,
          avgTicket: 0,
          totalItems: 0,
          lastOrderAtMs: e.createdAtMs,
          firstOrderAtMs: e.createdAtMs || Number.MAX_SAFE_INTEGER,
          distanceOneWayKm: e.distanceOneWayKm,
          topProducts: [],
          neighborhoods: [],
          productCounts: new Map(),
          nbSet: new Set(),
        };
        map.set(key, cur);
      }

      // enrichedOrders is sorted newest-first, so the first hit already holds the most recent address/name
      cur.totalOrders += 1;
      if (o.status === 'cancelled') {
        cur.cancelledOrders += 1;
      } else {
        cur.totalSpent += Number(o.total) || 0;
        cur.totalItems += e.itemCount;
        if (o.status === 'delivered') cur.completedOrders += 1;
        (o.items || []).forEach((it) => {
          const pKey = it.productId || normalizeText(it.name);
          const pc = cur!.productCounts.get(pKey) || { name: it.name, quantity: 0 };
          pc.quantity += Number(it.quantity) || 0;
          cur!.productCounts.set(pKey, pc);
        });
      }
      if (e.createdAtMs > cur.lastOrderAtMs) cur.lastOrderAtMs = e.createdAtMs;
      if (e.createdAtMs && e.createdAtMs < cur.firstOrderAtMs) {
        cur.firstOrderAtMs = e.createdAtMs;
      }
      if (cur.distanceOneWayKm === null && e.distanceOneWayKm !== null) {
        cur.distanceOneWayKm = e.distanceOneWayKm;
      }
      if (o.addressNeighborhood?.trim()) {
        cur.nbSet.add(o.addressNeighborhood.trim());
      }
    });

    return Array.from(map.values()).map((c) => {
      const validOrdersCount = Math.max(0, c.totalOrders - c.cancelledOrders);
      const topProducts = Array.from(c.productCounts.values())
        .sort((a, b) => b.quantity - a.quantity)
        .slice(0, 3);
      return {
        key: c.key,
        name: c.name,
        whatsappRaw: c.whatsappRaw,
        whatsappDigits: c.whatsappDigits,
        whatsappFormatted: c.whatsappFormatted,
        street: c.street,
        number: c.number,
        complement: c.complement,
        neighborhood: c.neighborhood,
        cep: c.cep,
        addressLine: c.addressLine,
        mapsUrl: c.mapsUrl,
        totalOrders: c.totalOrders,
        completedOrders: c.completedOrders,
        cancelledOrders: c.cancelledOrders,
        totalSpent: c.totalSpent,
        avgTicket: validOrdersCount > 0 ? c.totalSpent / validOrdersCount : 0,
        totalItems: c.totalItems,
        lastOrderAtMs: c.lastOrderAtMs,
        firstOrderAtMs: c.firstOrderAtMs === Number.MAX_SAFE_INTEGER ? 0 : c.firstOrderAtMs,
        distanceOneWayKm: c.distanceOneWayKm,
        topProducts,
        neighborhoods: Array.from(c.nbSet),
      };
    });
  }, [enrichedOrders]);

  const filteredCustomers = useMemo(() => {
    const q = normalizeText(customerSearch);
    const list = customers.filter((c) => {
      if (!q) return true;
      const haystack = normalizeText(
        `${c.name} ${c.whatsappFormatted} ${c.whatsappDigits} ${c.addressLine} ${c.neighborhood} ${c.cep}`
      );
      return haystack.includes(q);
    });
    return [...list].sort((a, b) => {
      if (customerSort === 'spent') return b.totalSpent - a.totalSpent;
      if (customerSort === 'orders') return b.totalOrders - a.totalOrders;
      if (customerSort === 'recent') return b.lastOrderAtMs - a.lastOrderAtMs;
      return a.name.localeCompare(b.name, 'pt-BR');
    });
  }, [customers, customerSearch, customerSort]);

  const recurringCustomersCount = useMemo(
    () => customers.filter((c) => c.totalOrders - c.cancelledOrders >= 2).length,
    [customers]
  );

  const filteredHistoryOrders = useMemo(() => {
    const q = normalizeText(historySearch);
    return periodOrders.filter((e) => {
      if (historyStatusFilter !== 'all' && e.order.status !== historyStatusFilter) {
        return false;
      }
      if (!q) return true;
      const itemNames = (e.order.items || []).map((i) => i.name).join(' ');
      const haystack = normalizeText(
        `${e.order.orderNumber} ${e.order.customerName} ${e.order.customerWhatsapp} ${e.order.addressNeighborhood} ${e.order.addressStreet} ${itemNames}`
      );
      return haystack.includes(q);
    });
  }, [periodOrders, historySearch, historyStatusFilter]);

  function handleCopyText(key: string, text: string) {
    if (!navigator.clipboard) return;
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    });
  }

  function handleExportOrdersCsv() {
    downloadCsvFile(
      `eskimofood-vendas-${period}-${formatDateKey(Date.now())}.csv`,
      [
        'Pedido',
        'Data/Hora',
        'Status',
        'Cliente',
        'WhatsApp',
        'Rua',
        'Numero',
        'Complemento',
        'Bairro',
        'CEP',
        'Regiao/Raio',
        'Origem Distancia',
        'KM Ida',
        'KM Ida e Volta',
        'Itens',
        'Subtotal (R$)',
        'Taxa Entrega (R$)',
        'Total (R$)',
        'Gasolina Est. (R$)',
        'Saldo Entrega (R$)',
        'Pagamento',
      ],
      periodOrders.map((e) => [
        e.order.orderNumber,
        e.dateTimeLabel,
        ORDER_STATUS_LABELS[e.order.status] || e.order.status,
        e.order.customerName,
        e.order.customerWhatsapp,
        e.order.addressStreet,
        e.order.addressNumber,
        e.order.addressComplement,
        e.order.addressNeighborhood,
        e.order.addressCep,
        e.order.recognizedZone,
        e.distanceSource === 'gps'
          ? 'GPS exato'
          : e.distanceSource === 'zone_text'
            ? 'Registrado no pedido'
            : e.distanceSource === 'zone_radius'
              ? 'Estimado pelo raio'
              : 'Sem distancia',
        formatNumberCsv(e.distanceOneWayKm),
        formatNumberCsv(e.distanceRoundTripKm),
        (e.order.items || []).map((i) => `${i.quantity}x ${i.name}`).join(' | '),
        formatNumberCsv(e.order.subtotal),
        formatNumberCsv(e.order.deliveryFee),
        formatNumberCsv(e.order.total),
        formatNumberCsv(e.fuelCost),
        formatNumberCsv(e.deliveryBalance),
        PAYMENT_LABELS[e.order.paymentMethod] || e.order.paymentMethod,
      ])
    );
  }

  function handleExportCustomersCsv() {
    downloadCsvFile(
      `eskimofood-clientes-${formatDateKey(Date.now())}.csv`,
      [
        'Nome',
        'WhatsApp',
        'Endereco',
        'Numero',
        'Complemento',
        'Bairro',
        'CEP',
        'Distancia Ida (km)',
        'Total Pedidos',
        'Entregues',
        'Cancelados',
        'Total Gasto (R$)',
        'Ticket Medio (R$)',
        'Itens Comprados',
        'Ultimo Pedido',
        'Produtos Favoritos',
      ],
      filteredCustomers.map((c) => [
        c.name,
        c.whatsappFormatted,
        c.street,
        c.number,
        c.complement,
        c.neighborhood,
        c.cep,
        formatNumberCsv(c.distanceOneWayKm),
        c.totalOrders,
        c.completedOrders,
        c.cancelledOrders,
        formatNumberCsv(c.totalSpent),
        formatNumberCsv(c.avgTicket),
        c.totalItems,
        formatDateTimeBR(c.lastOrderAtMs),
        c.topProducts.map((p) => `${p.quantity}x ${p.name}`).join(' | '),
      ])
    );
  }

  const periodLabels: Array<{ id: PeriodFilter; label: string }> = [
    { id: 'today', label: 'Hoje' },
    { id: '7d', label: '7 dias' },
    { id: '30d', label: '30 dias' },
    { id: 'all', label: 'Tudo' },
  ];

  const subTabs: Array<{ id: ManagementSubTab; label: string; icon: typeof BarChart3; count?: number }> = [
    { id: 'overview', label: 'Vendas & Resumo', icon: BarChart3 },
    { id: 'customers', label: 'Clientes', icon: Users, count: customers.length },
    { id: 'km', label: 'KM & Combustível', icon: Route },
    { id: 'history', label: 'Histórico', icon: Calendar, count: periodOrders.length },
  ];

  return (
    <section className="space-y-5">
      {/* Header & Top Actions */}
      <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-neutral-900">
            Gestão, Vendas & Clientes
          </h1>
          <p className="text-sm text-neutral-500 mt-0.5">
            Faturamento completo, lista de clientes com contato e endereço, quilometragem rodada e saldo das entregas.
            {lastSyncedAt
              ? ` Atualizado às ${new Date(lastSyncedAt).toLocaleTimeString('pt-BR', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}.`
              : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={loadingHistory}
            onClick={onRefreshHistory}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-lg border border-neutral-300 bg-white hover:bg-neutral-50 text-neutral-800 disabled:opacity-60 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingHistory ? 'animate-spin' : ''}`} />
            {loadingHistory ? 'Atualizando...' : 'Atualizar dados'}
          </button>

          <button
            type="button"
            onClick={subTab === 'customers' ? handleExportCustomersCsv : handleExportOrdersCsv}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-lg bg-red-600 hover:bg-red-700 text-white cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            {subTab === 'customers' ? 'Exportar Clientes (CSV)' : 'Exportar Vendas (CSV)'}
          </button>
        </div>
      </div>

      {historyError && (
        <div className="p-3.5 rounded-xl border border-yellow-300 bg-yellow-50 text-sm text-neutral-900">
          {historyError}
        </div>
      )}

      {/* Navigation Switcher & Period Filter */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-white border border-neutral-200 rounded-xl p-2.5">
        <div className="flex flex-wrap gap-1">
          {subTabs.map((tab) => {
            const Icon = tab.icon;
            const active = subTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-red-600 text-white'
                    : 'text-neutral-700 hover:bg-neutral-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{tab.label}</span>
                {typeof tab.count === 'number' && (
                  <span
                    className={`tabular-nums px-1.5 py-0.5 rounded text-[10px] ${
                      active ? 'bg-white/20 text-white' : 'bg-neutral-200 text-neutral-700'
                    }`}
                  >
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {subTab !== 'customers' && (
          <div className="flex items-center gap-1 p-1 bg-neutral-100 rounded-lg self-start lg:self-auto">
            {periodLabels.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPeriod(p.id)}
                className={`px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  period === p.id
                    ? 'bg-white text-neutral-900 shadow-sm'
                    : 'text-neutral-600 hover:text-neutral-900'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Warning banner if missing GPS or Fuel config on overview / km tabs */}
      {(subTab === 'overview' || subTab === 'km') && (!hasStoreCoords || !hasFuelConfig) && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl bg-yellow-50 border border-yellow-300 text-sm text-neutral-900">
          <div className="space-y-0.5">
            <p className="font-bold">Melhore a precisão do cálculo de KM e gasolina</p>
            <p className="text-xs text-neutral-700">
              {!hasStoreCoords && 'Defina o ponto da loja no mapa para calcular distância exata via GPS. '}
              {!hasFuelConfig && 'Informe o preço da gasolina e o consumo (km/L) para calcular custo e lucro líquido das entregas.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenZonesTab}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-bold rounded-lg cursor-pointer whitespace-nowrap self-start sm:self-auto"
          >
            <MapPin className="w-3.5 h-3.5" />
            Configurar Mapa & Gasolina
          </button>
        </div>
      )}

      {/* SUB-TAB 1: OVERVIEW & SALES */}
      {subTab === 'overview' && (
        <div className="space-y-5">
          {/* KPI Grid */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white border border-neutral-200 rounded-xl p-4 space-y-1">
              <div className="flex items-center justify-between text-xs font-semibold text-neutral-500">
                <span>Faturamento</span>
                <TrendingUp className="w-4 h-4 text-red-600" />
              </div>
              <p className="font-display text-xl sm:text-2xl font-bold text-neutral-900 tabular-nums">
                {formatBRL(salesMetrics.revenue)}
              </p>
              <p className="text-[11px] text-neutral-500 tabular-nums">
                Produtos: {formatBRL(salesMetrics.subtotal)}
              </p>
            </div>

            <div className="bg-white border border-neutral-200 rounded-xl p-4 space-y-1">
              <div className="flex items-center justify-between text-xs font-semibold text-neutral-500">
                <span>Pedidos válidos</span>
                <ShoppingBag className="w-4 h-4 text-amber-500" />
              </div>
              <p className="font-display text-xl sm:text-2xl font-bold text-neutral-900 tabular-nums">
                {salesMetrics.validCount}
              </p>
              <p className="text-[11px] text-neutral-500 tabular-nums">
                {salesMetrics.deliveredCount} entregues · {salesMetrics.cancelledCount} cancel. ({salesMetrics.cancelRate.toFixed(0)}%)
              </p>
            </div>

            <div className="bg-white border border-neutral-200 rounded-xl p-4 space-y-1">
              <div className="flex items-center justify-between text-xs font-semibold text-neutral-500">
                <span>Ticket médio</span>
                <Wallet className="w-4 h-4 text-green-600" />
              </div>
              <p className="font-display text-xl sm:text-2xl font-bold text-neutral-900 tabular-nums">
                {formatBRL(salesMetrics.avgTicket)}
              </p>
              <p className="text-[11px] text-neutral-500 tabular-nums">
                {salesMetrics.itemsSold} itens vendidos
              </p>
            </div>

            <div className="bg-white border border-neutral-200 rounded-xl p-4 space-y-1">
              <div className="flex items-center justify-between text-xs font-semibold text-neutral-500">
                <span>KM rodado (ida+volta)</span>
                <Route className="w-4 h-4 text-red-600" />
              </div>
              <p className="font-display text-xl sm:text-2xl font-bold text-neutral-900 tabular-nums">
                {formatKm(salesMetrics.totalRoundTripKm)}
              </p>
              <p className="text-[11px] text-neutral-500 tabular-nums">
                {hasFuelConfig
                  ? `Gasolina est.: ${formatBRL(salesMetrics.totalFuelCost)}`
                  : `${salesMetrics.ordersWithKmCount} pedidos c/ distância`}
              </p>
            </div>
          </div>

          {/* Secondary Highlight Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="bg-white border border-neutral-200 rounded-xl p-4 flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold text-neutral-500">Taxas de entrega</p>
                <p className="font-display text-lg font-bold text-neutral-900 tabular-nums mt-0.5">
                  {formatBRL(salesMetrics.deliveryFees)}
                </p>
              </div>
              {hasFuelConfig && (
                <div className="text-right">
                  <p className="text-[11px] font-semibold text-neutral-500">Saldo pós-gasolina</p>
                  <p
                    className={`font-display text-sm font-bold tabular-nums ${
                      salesMetrics.deliveryNetProfit >= 0 ? 'text-green-700' : 'text-red-600'
                    }`}
                  >
                    {formatBRL(salesMetrics.deliveryNetProfit)}
                  </p>
                </div>
              )}
            </div>

            <div className="bg-white border border-neutral-200 rounded-xl p-4 flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold text-neutral-500">Clientes cadastrados</p>
                <p className="font-display text-lg font-bold text-neutral-900 tabular-nums mt-0.5">
                  {customers.length}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSubTab('customers')}
                className="text-xs font-bold text-red-600 hover:underline cursor-pointer"
              >
                Ver clientes
              </button>
            </div>

            <div className="bg-white border border-neutral-200 rounded-xl p-4 flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold text-neutral-500">Clientes recorrentes</p>
                <p className="font-display text-lg font-bold text-neutral-900 tabular-nums mt-0.5">
                  {recurringCustomersCount}
                </p>
              </div>
              <p className="text-xs text-neutral-500 tabular-nums">
                {customers.length > 0
                  ? `${Math.round((recurringCustomersCount / customers.length) * 100)}% do total`
                  : '0%'}
              </p>
            </div>
          </div>

          {/* Daily Revenue & Payment Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 bg-white border border-neutral-200 rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-base font-bold text-neutral-900">
                  Faturamento por dia
                </h2>
                <span className="text-xs text-neutral-500">Últimos 14 dias com venda</span>
              </div>

              {dailySales.length === 0 ? (
                <p className="text-sm text-neutral-500 py-8 text-center">
                  Nenhuma venda registrada no período selecionado.
                </p>
              ) : (
                <div className="overflow-x-auto pb-1">
                  <div className="min-w-[340px] flex items-end gap-2 h-44 pt-6 border-b border-neutral-200">
                    {dailySales.map((day) => (
                      <div
                        key={day.key}
                        className="flex-1 min-w-[36px] flex flex-col items-center justify-end h-full gap-1 group"
                      >
                        <span className="text-[10px] font-bold text-neutral-700 tabular-nums truncate max-w-full">
                          {formatBRL(day.revenue).replace(',00', '')}
                        </span>
                        <div
                          className="w-full max-w-[36px] bg-red-600 group-hover:bg-red-700 rounded-t-md transition-all"
                          style={{ height: `${day.barPct}%` }}
                          title={`${day.label}: ${formatBRL(day.revenue)} (${day.orders} pedidos, ${formatKm(day.km)})`}
                        />
                        <span className="text-[10px] font-medium text-neutral-500 tabular-nums">
                          {day.label}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="bg-white border border-neutral-200 rounded-2xl p-5 space-y-4">
              <h2 className="font-display text-base font-bold text-neutral-900">
                Formas de pagamento
              </h2>
              <div className="space-y-3">
                {paymentBreakdown.map((item) => (
                  <div key={item.method} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-neutral-800">
                        {item.label}{' '}
                        <span className="text-neutral-400 font-normal">({item.count})</span>
                      </span>
                      <span className="font-bold text-neutral-900 tabular-nums">
                        {formatBRL(item.total)}{' '}
                        <span className="text-neutral-500 font-normal">
                          ({item.pct.toFixed(0)}%)
                        </span>
                      </span>
                    </div>
                    <div className="h-2 w-full bg-neutral-100 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-amber-400 rounded-full transition-all"
                        style={{ width: `${item.barPct}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Top Products & Neighborhood Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white border border-neutral-200 rounded-2xl p-5 space-y-4">
              <h2 className="font-display text-base font-bold text-neutral-900">
                Produtos mais vendidos
              </h2>
              {topProducts.length === 0 ? (
                <p className="text-sm text-neutral-500 py-6 text-center">
                  Sem itens vendidos neste período.
                </p>
              ) : (
                <div className="space-y-3">
                  {topProducts.map((prod, idx) => (
                    <div key={`${prod.name}-${idx}`} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-neutral-900 truncate">
                          <span className="text-neutral-400 font-mono mr-1.5">
                            {idx + 1}.
                          </span>
                          {prod.name}
                        </span>
                        <span className="shrink-0 tabular-nums text-neutral-700">
                          <strong className="text-neutral-900">{prod.quantity} un.</strong> ·{' '}
                          {formatBRL(prod.revenue)}
                        </span>
                      </div>
                      <div className="h-1.5 w-full bg-neutral-100 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-red-600 rounded-full"
                          style={{ width: `${prod.barPct}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-white border border-neutral-200 rounded-2xl p-5 space-y-4">
              <h2 className="font-display text-base font-bold text-neutral-900">
                Vendas & distância por bairro
              </h2>
              {zoneBreakdown.length === 0 ? (
                <p className="text-sm text-neutral-500 py-6 text-center">
                  Sem entregas registradas neste período.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left text-neutral-500 border-b border-neutral-200">
                        <th className="py-2 pr-2 font-semibold">Bairro</th>
                        <th className="py-2 px-2 font-semibold text-right">Ped.</th>
                        <th className="py-2 px-2 font-semibold text-right">Dist. méd.</th>
                        <th className="py-2 pl-2 font-semibold text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-100">
                      {zoneBreakdown.map((z) => (
                        <tr key={z.name}>
                          <td className="py-2 pr-2 font-semibold text-neutral-900">
                            {z.name}
                          </td>
                          <td className="py-2 px-2 text-right tabular-nums text-neutral-700">
                            {z.orders}
                          </td>
                          <td className="py-2 px-2 text-right tabular-nums text-neutral-600">
                            {z.kmCount > 0 ? formatKm(z.kmSum / z.kmCount) : '—'}
                          </td>
                          <td className="py-2 pl-2 text-right tabular-nums font-bold text-neutral-900">
                            {formatBRL(z.revenue)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: CUSTOMERS CRM */}
      {subTab === 'customers' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={customerSearch}
                onChange={(e) => setCustomerSearch(e.target.value)}
                placeholder="Buscar cliente por nome, WhatsApp, bairro, rua ou CEP..."
                className="w-full pl-9 pr-3 py-2.5 text-sm bg-white border border-neutral-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500/30 focus:border-red-500"
              />
            </div>
            <select
              value={customerSort}
              onChange={(e) => setCustomerSort(e.target.value as CustomerSort)}
              className="px-3 py-2.5 text-sm bg-white border border-neutral-300 rounded-xl font-semibold text-neutral-800 cursor-pointer"
            >
              <option value="spent">Ordenar: Maior gasto</option>
              <option value="orders">Ordenar: Mais pedidos</option>
              <option value="recent">Ordenar: Mais recente</option>
              <option value="name">Ordenar: Nome (A–Z)</option>
            </select>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-white border border-neutral-200 rounded-xl p-3.5">
              <p className="text-[11px] font-semibold text-neutral-500">Total de clientes</p>
              <p className="font-display text-xl font-bold text-neutral-900 tabular-nums mt-0.5">
                {customers.length}
              </p>
            </div>
            <div className="bg-white border border-neutral-200 rounded-xl p-3.5">
              <p className="text-[11px] font-semibold text-neutral-500">Recorrentes (2+ ped.)</p>
              <p className="font-display text-xl font-bold text-red-600 tabular-nums mt-0.5">
                {recurringCustomersCount}
              </p>
            </div>
            <div className="bg-white border border-neutral-200 rounded-xl p-3.5">
              <p className="text-[11px] font-semibold text-neutral-500">Com WhatsApp</p>
              <p className="font-display text-xl font-bold text-green-700 tabular-nums mt-0.5">
                {customers.filter((c) => c.whatsappDigits.length >= 10).length}
              </p>
            </div>
            <div className="bg-white border border-neutral-200 rounded-xl p-3.5">
              <p className="text-[11px] font-semibold text-neutral-500">Ticket médio cliente</p>
              <p className="font-display text-xl font-bold text-neutral-900 tabular-nums mt-0.5">
                {formatBRL(
                  customers.length > 0
                    ? customers.reduce((s, c) => s + c.totalSpent, 0) / customers.length
                    : 0
                )}
              </p>
            </div>
          </div>

          {filteredCustomers.length === 0 ? (
            <div className="bg-white border border-neutral-200 rounded-2xl p-10 text-center">
              <Users className="w-8 h-8 text-neutral-400 mx-auto mb-2" />
              <p className="font-display font-semibold text-neutral-900">
                Nenhum cliente encontrado
              </p>
              <p className="text-sm text-neutral-500 mt-1">
                Todos os clientes que fizerem pedido aparecerão automaticamente aqui com contato e endereço completo.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
              {filteredCustomers.map((c) => (
                <article
                  key={c.key}
                  className="bg-white border border-neutral-200 rounded-2xl p-4 sm:p-5 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-neutral-100">
                    <div className="min-w-0">
                      <h3 className="font-display text-base font-bold text-neutral-900 truncate">
                        {c.name}
                      </h3>
                      <p className="text-xs text-neutral-600 tabular-nums mt-0.5">
                        {c.whatsappFormatted}
                        {c.distanceOneWayKm !== null && (
                          <span className="text-neutral-400">
                            {' '}
                            · {formatKm(c.distanceOneWayKm)} da loja
                          </span>
                        )}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-display text-lg font-bold text-red-600 tabular-nums">
                        {formatBRL(c.totalSpent)}
                      </p>
                      <p className="text-[11px] text-neutral-500 tabular-nums">
                        {c.totalOrders} {c.totalOrders === 1 ? 'pedido' : 'pedidos'} · Méd.{' '}
                        {formatBRL(c.avgTicket)}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2 text-xs text-neutral-700">
                    <div className="flex items-start gap-2">
                      <MapPin className="w-3.5 h-3.5 text-red-600 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <p className="font-medium text-neutral-900">{c.addressLine}</p>
                        {c.lastOrderAtMs > 0 && (
                          <p className="text-[11px] text-neutral-500 mt-0.5">
                            Último pedido: {formatDateTimeBR(c.lastOrderAtMs)}
                          </p>
                        )}
                      </div>
                    </div>

                    {c.topProducts.length > 0 && (
                      <div className="pt-1">
                        <p className="text-[11px] font-semibold text-neutral-500 mb-1">
                          Mais pedidos por este cliente:
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {c.topProducts.map((p) => (
                            <span
                              key={p.name}
                              className="px-2 py-0.5 bg-neutral-100 text-neutral-800 rounded text-[11px] font-medium"
                            >
                              {p.quantity}x {p.name}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {c.whatsappDigits.length >= 10 && (
                      <a
                        href={`https://wa.me/${c.whatsappDigits}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-green-600 hover:bg-green-700 text-white text-xs font-bold rounded-lg whitespace-nowrap"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                        Chamar no WhatsApp
                      </a>
                    )}
                    {c.whatsappDigits.length >= 10 && (
                      <button
                        type="button"
                        onClick={() => handleCopyText(c.key, c.whatsappFormatted)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-neutral-100 hover:bg-neutral-200 text-neutral-800 text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
                      >
                        {copiedKey === c.key ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-green-700" />
                            Copiado
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            Copiar telefone
                          </>
                        )}
                      </button>
                    )}
                    <a
                      href={c.mapsUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-neutral-300 hover:bg-neutral-50 text-neutral-800 text-xs font-semibold rounded-lg whitespace-nowrap"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Abrir no Maps
                    </a>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 3: KM & FUEL */}
      {subTab === 'km' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white border border-neutral-200 rounded-xl p-4 space-y-1">
              <div className="flex items-center justify-between text-xs font-semibold text-neutral-500">
                <span>KM total (ida + volta)</span>
                <Route className="w-4 h-4 text-red-600" />
              </div>
              <p className="font-display text-xl sm:text-2xl font-bold text-neutral-900 tabular-nums">
                {formatKm(salesMetrics.totalRoundTripKm)}
              </p>
              <p className="text-[11px] text-neutral-500 tabular-nums">
                Só ida: {formatKm(salesMetrics.totalOneWayKm)} · Méd.:{' '}
                {formatKm(salesMetrics.avgOneWayKm)}/entrega
              </p>
            </div>

            <div className="bg-white border border-neutral-200 rounded-xl p-4 space-y-1">
              <div className="flex items-center justify-between text-xs font-semibold text-neutral-500">
                <span>Gasolina estimada</span>
                <Fuel className="w-4 h-4 text-amber-500" />
              </div>
              <p className="font-display text-xl sm:text-2xl font-bold text-neutral-900 tabular-nums">
                {hasFuelConfig ? formatBRL(salesMetrics.totalFuelCost) : '—'}
              </p>
              <p className="text-[11px] text-neutral-500 tabular-nums">
                {hasFuelConfig
                  ? `${salesMetrics.totalFuelLiters.toFixed(2).replace('.', ',')} L · ${formatBRL(fuelPrice)}/L · ${kmPerLiter} km/L`
                  : 'Configure preço e km/L'}
              </p>
            </div>

            <div className="bg-white border border-neutral-200 rounded-xl p-4 space-y-1">
              <div className="flex items-center justify-between text-xs font-semibold text-neutral-500">
                <span>Taxas cobradas</span>
                <Wallet className="w-4 h-4 text-green-600" />
              </div>
              <p className="font-display text-xl sm:text-2xl font-bold text-neutral-900 tabular-nums">
                {formatBRL(salesMetrics.deliveryFees)}
              </p>
              <p className="text-[11px] text-neutral-500 tabular-nums">
                {salesMetrics.exactGpsCount} GPS exato · {salesMetrics.estimatedKmCount} estim.
              </p>
            </div>

            <div className="bg-white border border-neutral-200 rounded-xl p-4 space-y-1">
              <div className="flex items-center justify-between text-xs font-semibold text-neutral-500">
                <span>Saldo de entrega</span>
                <TrendingUp className="w-4 h-4 text-red-600" />
              </div>
              <p
                className={`font-display text-xl sm:text-2xl font-bold tabular-nums ${
                  !hasFuelConfig
                    ? 'text-neutral-400'
                    : salesMetrics.deliveryNetProfit >= 0
                      ? 'text-green-700'
                      : 'text-red-600'
                }`}
              >
                {hasFuelConfig ? formatBRL(salesMetrics.deliveryNetProfit) : '—'}
              </p>
              <p className="text-[11px] text-neutral-500">
                Taxas recebidas − gasolina est.
              </p>
            </div>
          </div>

          <div className="bg-white border border-neutral-200 rounded-2xl overflow-hidden">
            <div className="p-4 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold text-neutral-900">
                Detalhamento por entrega ({validPeriodOrders.length})
              </h2>
              <button
                type="button"
                onClick={onOpenZonesTab}
                className="text-xs font-bold text-red-600 hover:underline cursor-pointer"
              >
                Ajustar raios & valor da gasolina
              </button>
            </div>

            {validPeriodOrders.length === 0 ? (
              <p className="text-sm text-neutral-500 p-8 text-center">
                Nenhuma entrega válida neste período.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-neutral-50 text-neutral-600 border-b border-neutral-200">
                    <tr className="text-left">
                      <th className="py-2.5 px-3 font-semibold">Pedido</th>
                      <th className="py-2.5 px-3 font-semibold">Cliente / Bairro</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Ida</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Ida+Volta</th>
                      <th className="py-2.5 px-3 font-semibold">Cálculo</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Taxa</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Gasolina</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Saldo</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Maps</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100">
                    {validPeriodOrders.map((e) => (
                      <tr key={e.order.id} className="hover:bg-neutral-50/70">
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className="font-mono font-bold text-neutral-900">
                            #{e.order.orderNumber}
                          </span>
                          <span className="block text-[11px] text-neutral-500 tabular-nums">
                            {e.dateLabel}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 min-w-[160px]">
                          <p className="font-semibold text-neutral-900 truncate">
                            {e.order.customerName || 'Cliente'}
                          </p>
                          <p className="text-[11px] text-neutral-500 truncate">
                            {e.order.addressNeighborhood || e.order.recognizedZone || '—'}
                          </p>
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums whitespace-nowrap text-neutral-700">
                          {e.distanceOneWayKm !== null ? formatKm(e.distanceOneWayKm) : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums whitespace-nowrap font-bold text-neutral-900">
                          {e.distanceRoundTripKm !== null
                            ? formatKm(e.distanceRoundTripKm)
                            : '—'}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold ${
                              e.distanceSource === 'gps'
                                ? 'bg-green-100 text-green-800'
                                : e.distanceSource === 'none'
                                  ? 'bg-neutral-100 text-neutral-500'
                                  : 'bg-yellow-100 text-amber-800'
                            }`}
                          >
                            {e.distanceSource === 'gps'
                              ? 'GPS exato'
                              : e.distanceSource === 'zone_text'
                                ? 'Do pedido'
                                : e.distanceSource === 'zone_radius'
                                  ? 'Raio est.'
                                  : 'Sem dados'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums whitespace-nowrap text-neutral-800">
                          {formatBRL(e.order.deliveryFee)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums whitespace-nowrap text-neutral-700">
                          {e.fuelCost !== null ? formatBRL(e.fuelCost) : '—'}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right tabular-nums whitespace-nowrap font-bold ${
                            e.deliveryBalance === null
                              ? 'text-neutral-400'
                              : e.deliveryBalance >= 0
                                ? 'text-green-700'
                                : 'text-red-600'
                          }`}
                        >
                          {e.deliveryBalance !== null ? formatBRL(e.deliveryBalance) : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <a
                            href={e.mapsUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-red-600 hover:underline font-semibold"
                          >
                            Ver
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUB-TAB 4: FULL ORDER HISTORY */}
      {subTab === 'history' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Buscar por #pedido, cliente, bairro, rua ou produto..."
                className="w-full pl-9 pr-3 py-2.5 text-sm bg-white border border-neutral-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500/30 focus:border-red-500"
              />
            </div>
            <select
              value={historyStatusFilter}
              onChange={(e) =>
                setHistoryStatusFilter(e.target.value as 'all' | OrderStatus)
              }
              className="px-3 py-2.5 text-sm bg-white border border-neutral-300 rounded-xl font-semibold text-neutral-800 cursor-pointer"
            >
              <option value="all">Todos os status</option>
              <option value="pending">Novos</option>
              <option value="accepted">Preparando</option>
              <option value="out_for_delivery">Em rota</option>
              <option value="delivered">Entregues</option>
              <option value="cancelled">Cancelados</option>
            </select>
          </div>

          {filteredHistoryOrders.length === 0 ? (
            <div className="bg-white border border-neutral-200 rounded-2xl p-10 text-center">
              <Package className="w-8 h-8 text-neutral-400 mx-auto mb-2" />
              <p className="font-display font-semibold text-neutral-900">
                Nenhum pedido encontrado neste filtro
              </p>
              <p className="text-sm text-neutral-500 mt-1">
                Todos os pedidos ficam preservados no histórico mesmo após saírem da fila ao vivo de 24 horas.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredHistoryOrders.map((e) => {
                const o = e.order;
                const isDeleting = busyOrderId === o.id;
                const confirming = confirmDeleteId === o.id;
                return (
                  <article
                    key={o.id}
                    className="bg-white border border-neutral-200 rounded-2xl p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2 pb-2.5 border-b border-neutral-100">
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-mono font-bold text-neutral-900">
                            #{o.orderNumber}
                          </span>
                          <span className="text-neutral-300">·</span>
                          <span
                            className={`font-bold ${
                              o.status === 'delivered'
                                ? 'text-green-700'
                                : o.status === 'cancelled'
                                  ? 'text-neutral-500'
                                  : o.status === 'pending'
                                    ? 'text-red-600'
                                    : 'text-amber-700'
                            }`}
                          >
                            {ORDER_STATUS_LABELS[o.status] || o.status}
                          </span>
                          <span className="text-neutral-300">·</span>
                          <span className="text-neutral-500 tabular-nums">
                            {e.dateTimeLabel}
                          </span>
                          {e.distanceRoundTripKm !== null && (
                            <>
                              <span className="text-neutral-300">·</span>
                              <span className="text-neutral-600 tabular-nums">
                                {formatKm(e.distanceRoundTripKm)} (ida+volta)
                              </span>
                            </>
                          )}
                        </div>
                        <p className="font-display text-sm font-bold text-neutral-900">
                          {o.customerName || 'Cliente sem nome'}
                          {o.customerWhatsapp ? ` · ${o.customerWhatsapp}` : ''}
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <div className="text-right">
                          <span className="block text-[11px] text-neutral-500">
                            {PAYMENT_LABELS[o.paymentMethod] || o.paymentMethod}
                          </span>
                          <span className="font-display text-base font-bold text-red-600 tabular-nums">
                            {formatBRL(o.total)}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      <ul className="space-y-1 text-neutral-800">
                        {(o.items || []).map((item, idx) => (
                          <li key={`${o.id}-h-${idx}`} className="flex justify-between gap-2">
                            <span className="truncate">
                              <strong className="tabular-nums">{item.quantity}x</strong>{' '}
                              {item.name}
                            </span>
                            <span className="tabular-nums text-neutral-600 shrink-0">
                              {formatBRL(item.unitPrice * item.quantity)}
                            </span>
                          </li>
                        ))}
                      </ul>
                      <div className="space-y-1 text-neutral-600">
                        <p className="text-neutral-900 font-medium">
                          {buildOrderAddressLine(o)}
                        </p>
                        <p className="tabular-nums">
                          Entrega: {o.deliveryFee === 0 ? 'Grátis' : formatBRL(o.deliveryFee)}
                          {e.fuelCost !== null && ` · Gasolina est.: ${formatBRL(e.fuelCost)}`}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {e.whatsappDigits.length >= 10 && (
                          <a
                            href={`https://wa.me/${e.whatsappDigits}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-green-600 hover:bg-green-700 text-white text-xs font-semibold rounded-lg"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            WhatsApp
                          </a>
                        )}
                        <a
                          href={e.mapsUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1 border border-neutral-300 bg-white hover:bg-neutral-50 text-neutral-800 text-xs font-semibold rounded-lg"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          Maps
                        </a>
                      </div>

                      {confirming ? (
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] font-semibold text-red-700">
                            Apagar do histórico?
                          </span>
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() => {
                              setConfirmDeleteId(null);
                              onDeleteOrder(o);
                            }}
                            className="px-2.5 py-1 bg-red-600 text-white text-xs font-bold rounded-lg hover:bg-red-700 cursor-pointer"
                          >
                            Sim, apagar
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2.5 py-1 bg-neutral-100 text-neutral-700 text-xs font-semibold rounded-lg hover:bg-neutral-200 cursor-pointer"
                          >
                            Cancelar
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(o.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-neutral-400 hover:text-red-600 hover:bg-neutral-100 rounded-lg text-xs font-semibold cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Excluir
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
