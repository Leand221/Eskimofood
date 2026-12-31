import type {
  DeliveryRecognitionResult,
  DeliveryZone,
  StoreManualOverride,
  StoreOpenStatus,
  StoreSettings,
  WeekdayKey,
  WeeklySchedule,
} from '../types';

export const WEEKDAY_LABELS: Array<{ key: WeekdayKey; short: string; full: string }> = [
  { key: '1', short: 'Seg', full: 'Segunda-feira' },
  { key: '2', short: 'Ter', full: 'Terça-feira' },
  { key: '3', short: 'Qua', full: 'Quarta-feira' },
  { key: '4', short: 'Qui', full: 'Quinta-feira' },
  { key: '5', short: 'Sex', full: 'Sexta-feira' },
  { key: '6', short: 'Sáb', full: 'Sábado' },
  { key: '0', short: 'Dom', full: 'Domingo' },
];

const WEEKDAY_NAME_BY_INDEX: Record<number, string> = {
  0: 'domingo',
  1: 'segunda',
  2: 'terça',
  3: 'quarta',
  4: 'quinta',
  5: 'sexta',
  6: 'sábado',
};

export function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export function parseTimeToMinutes(hhmm?: string): number | null {
  if (!hhmm) return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function sanitizeHHMM(val: string | undefined, fallback: string): string {
  return parseTimeToMinutes(val) !== null ? (val as string).trim() : fallback;
}

export function buildUniformWeeklySchedule(
  openingTime = '09:00',
  closingTime = '22:00'
): WeeklySchedule {
  const open = sanitizeHHMM(openingTime, '09:00');
  const close = sanitizeHHMM(closingTime, '22:00');
  return {
    '0': { open: true, openingTime: open, closingTime: close },
    '1': { open: true, openingTime: open, closingTime: close },
    '2': { open: true, openingTime: open, closingTime: close },
    '3': { open: true, openingTime: open, closingTime: close },
    '4': { open: true, openingTime: open, closingTime: close },
    '5': { open: true, openingTime: open, closingTime: close },
    '6': { open: true, openingTime: open, closingTime: close },
  };
}

export function normalizeWeeklySchedule(
  raw: Partial<WeeklySchedule> | undefined,
  fallbackOpen = '09:00',
  fallbackClose = '22:00'
): WeeklySchedule {
  const openFb = sanitizeHHMM(fallbackOpen, '09:00');
  const closeFb = sanitizeHHMM(fallbackClose, '22:00');
  const keys: WeekdayKey[] = ['0', '1', '2', '3', '4', '5', '6'];
  const out = {} as WeeklySchedule;
  for (const k of keys) {
    const entry = raw?.[k];
    out[k] = {
      open: typeof entry?.open === 'boolean' ? entry.open : true,
      openingTime: sanitizeHHMM(entry?.openingTime, openFb),
      closingTime: sanitizeHHMM(entry?.closingTime, closeFb),
    };
  }
  return out;
}

function formatDurationMinutes(totalMin: number): string {
  const safe = Math.max(0, Math.round(totalMin));
  if (safe < 1) return 'menos de 1 min';
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}min`;
}

function resolveEffectiveMode(
  settings: StoreSettings,
  nowMs: number
): { mode: StoreManualOverride; overrideUntilMs: number | null } {
  let mode: StoreManualOverride = 'auto';
  if (
    settings.manualOverride === 'force_open' ||
    settings.manualOverride === 'force_closed' ||
    settings.manualOverride === 'auto'
  ) {
    mode = settings.manualOverride;
  } else if (settings.manualClosed === true) {
    mode = 'force_closed';
  }

  let overrideUntilMs: number | null = null;
  if (mode !== 'auto' && settings.manualOverrideUntil) {
    const parsed = Date.parse(settings.manualOverrideUntil);
    if (Number.isFinite(parsed)) {
      if (parsed <= nowMs) {
        // Timed manual override has expired -> automatically revert to schedule
        return { mode: 'auto', overrideUntilMs: null };
      }
      overrideUntilMs = parsed;
    }
  }

  return { mode, overrideUntilMs };
}

function findNextOpeningLabel(
  weekly: WeeklySchedule,
  now: Date
): string {
  const nowDay = now.getDay();
  const nowMin = now.getHours() * 60 + now.getMinutes();

  for (let offset = 0; offset <= 7; offset++) {
    const dayIdx = (nowDay + offset) % 7;
    const key = String(dayIdx) as WeekdayKey;
    const sched = weekly[key];
    if (!sched.open) continue;
    const openMin = parseTimeToMinutes(sched.openingTime);
    if (openMin === null) continue;

    if (offset === 0) {
      if (openMin > nowMin) {
        return `Abre hoje às ${sched.openingTime} (em ${formatDurationMinutes(openMin - nowMin)})`;
      }
      continue;
    }
    if (offset === 1) {
      return `Abre amanhã às ${sched.openingTime}`;
    }
    return `Abre ${WEEKDAY_NAME_BY_INDEX[dayIdx]} às ${sched.openingTime}`;
  }
  return 'Sem abertura programada';
}

export function getStoreOpenStatus(
  settings: StoreSettings,
  now: Date = new Date()
): StoreOpenStatus {
  const nowMs = now.getTime();
  const fallbackOpen = sanitizeHHMM(settings.openingTime, '09:00');
  const fallbackClose = sanitizeHHMM(settings.closingTime, '22:00');
  const scheduleEnabled = settings.scheduleEnabled ?? true;
  const weekly = normalizeWeeklySchedule(
    settings.weeklySchedule,
    fallbackOpen,
    fallbackClose
  );
  const todayKey = String(now.getDay()) as WeekdayKey;
  const todaySched = weekly[todayKey];
  const openingTime = todaySched.openingTime;
  const closingTime = todaySched.closingTime;
  const customMsg = (settings.closedMessage || '').trim();

  const { mode, overrideUntilMs } = resolveEffectiveMode(settings, nowMs);
  const untilSuffix =
    overrideUntilMs !== null
      ? ` · Volta ao automático em ${formatDurationMinutes((overrideUntilMs - nowMs) / 60000)}`
      : '';

  // 1. Manual Force Closed (overrides schedule even if within opening hours)
  if (mode === 'force_closed') {
    const nextLabel =
      overrideUntilMs !== null
        ? `Reabre no automático em ${formatDurationMinutes((overrideUntilMs - nowMs) / 60000)}`
        : scheduleEnabled
          ? `Fechada manualmente · Agenda normal: ${openingTime} às ${closingTime}`
          : 'Fechada manualmente até nova liberação';
    return {
      isOpen: false,
      reason: 'manual',
      mode: 'force_closed',
      overrideUntilMs,
      statusLabel: 'Loja fechada no momento',
      detailLabel:
        customMsg ||
        (scheduleEnabled
          ? `Fechada manualmente pelo gerente${untilSuffix}`
          : `Fechada manualmente pelo gerente${untilSuffix || '. Voltamos em breve!'}`),
      nextChangeLabel: nextLabel,
      openingTime,
      closingTime,
      todayScheduleOpen: todaySched.open,
      scheduleEnabled,
      manualClosed: true,
    };
  }

  // 2. Manual Force Open (overrides schedule even outside opening hours or closed day!)
  if (mode === 'force_open') {
    return {
      isOpen: true,
      reason: 'manual_open',
      mode: 'force_open',
      overrideUntilMs,
      statusLabel: 'Loja aberta agora',
      detailLabel:
        overrideUntilMs !== null
          ? `Abertura especial do gerente${untilSuffix}`
          : 'Aberta manualmente pelo gerente para pedidos agora',
      nextChangeLabel:
        overrideUntilMs !== null
          ? `Volta ao automático em ${formatDurationMinutes((overrideUntilMs - nowMs) / 60000)}`
          : 'Aberta manualmente (ignorando horário marcado)',
      openingTime,
      closingTime,
      todayScheduleOpen: todaySched.open,
      scheduleEnabled,
      manualClosed: false,
    };
  }

  // 3. Automatic schedule mode
  if (scheduleEnabled) {
    const nowMin = now.getHours() * 60 + now.getMinutes();

    // Check if we're still inside yesterday's overnight shift
    const prevKey = String((now.getDay() + 6) % 7) as WeekdayKey;
    const prevSched = weekly[prevKey];
    const prevOpenMin = parseTimeToMinutes(prevSched.openingTime);
    const prevCloseMin = parseTimeToMinutes(prevSched.closingTime);
    const inYesterdayOvernight =
      prevSched.open &&
      prevOpenMin !== null &&
      prevCloseMin !== null &&
      prevOpenMin > prevCloseMin &&
      nowMin < prevCloseMin;

    if (inYesterdayOvernight && prevCloseMin !== null) {
      return {
        isOpen: true,
        reason: 'open',
        mode: 'auto',
        overrideUntilMs: null,
        statusLabel: 'Loja aberta',
        detailLabel: `Atendimento estendido até ${prevSched.closingTime}`,
        nextChangeLabel: `Fecha automaticamente às ${prevSched.closingTime} (em ${formatDurationMinutes(prevCloseMin - nowMin)})`,
        openingTime: prevSched.openingTime,
        closingTime: prevSched.closingTime,
        todayScheduleOpen: todaySched.open,
        scheduleEnabled: true,
        manualClosed: false,
      };
    }

    if (!todaySched.open) {
      const nextOpen = findNextOpeningLabel(weekly, now);
      return {
        isOpen: false,
        reason: 'closed_day',
        mode: 'auto',
        overrideUntilMs: null,
        statusLabel: 'Fechada hoje',
        detailLabel: customMsg || `Não abrimos nesta ${WEEKDAY_NAME_BY_INDEX[now.getDay()]}. ${nextOpen}.`,
        nextChangeLabel: nextOpen,
        openingTime,
        closingTime,
        todayScheduleOpen: false,
        scheduleEnabled: true,
        manualClosed: false,
      };
    }

    const openMin = parseTimeToMinutes(openingTime);
    const closeMin = parseTimeToMinutes(closingTime);

    if (openMin !== null && closeMin !== null && openMin !== closeMin) {
      const isInsideHours =
        openMin < closeMin
          ? nowMin >= openMin && nowMin < closeMin
          : nowMin >= openMin || nowMin < closeMin;

      if (!isInsideHours) {
        const nextOpen = findNextOpeningLabel(weekly, now);
        return {
          isOpen: false,
          reason: 'outside_hours',
          mode: 'auto',
          overrideUntilMs: null,
          statusLabel: 'Loja fechada agora',
          detailLabel:
            customMsg ||
            `Horário hoje: ${openingTime} às ${closingTime}. ${nextOpen}.`,
          nextChangeLabel: nextOpen,
          openingTime,
          closingTime,
          todayScheduleOpen: true,
          scheduleEnabled: true,
          manualClosed: false,
        };
      }

      const minutesToClose =
        openMin < closeMin ? closeMin - nowMin : 24 * 60 - nowMin + closeMin;
      return {
        isOpen: true,
        reason: 'open',
        mode: 'auto',
        overrideUntilMs: null,
        statusLabel: 'Loja aberta',
        detailLabel: `Atendimento hoje das ${openingTime} às ${closingTime}`,
        nextChangeLabel: `Fecha automaticamente às ${closingTime} (em ${formatDurationMinutes(minutesToClose)})`,
        openingTime,
        closingTime,
        todayScheduleOpen: true,
        scheduleEnabled: true,
        manualClosed: false,
      };
    }
  }

  return {
    isOpen: true,
    reason: 'open',
    mode: 'auto',
    overrideUntilMs: null,
    statusLabel: 'Loja aberta',
    detailLabel: 'Aberta para pedidos agora',
    nextChangeLabel: 'Horário automático desativado',
    openingTime,
    closingTime,
    todayScheduleOpen: todaySched.open,
    scheduleEnabled,
    manualClosed: false,
  };
}

export function formatBRL(value: number): string {
  return value.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

export function formatKm(value: number): string {
  return `${value.toFixed(2).replace('.', ',')} km`;
}

export function formatPhoneBR(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 11);
  if (digits.length <= 2) return digits;
  if (digits.length <= 7) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  if (digits.length <= 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
}

export function formatCepBR(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 5) return digits;
  return `${digits.slice(0, 5)}-${digits.slice(5)}`;
}

export function buildCoordsMapsUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
}

export function buildAddressMapsUrl(params: {
  street: string;
  number: string;
  neighborhood: string;
  cep: string;
}): string {
  const query = [
    `${params.street}, ${params.number}`,
    params.neighborhood,
    params.cep,
    'Brasil',
  ]
    .filter(Boolean)
    .join(', ');
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

export function parseCoordsString(coords?: string | null): { lat: number; lng: number } | null {
  if (!coords) return null;
  const parts = coords.split(',').map((s) => Number(s.trim()));
  if (parts.length !== 2) return null;
  const [lat, lng] = parts;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

export function calculateHaversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function calculateFuelStats(
  fuelPricePerLiter?: number,
  kmPerLiter?: number
): { costPerKmOneWay: number; costPerKmRoundTrip: number } {
  const price = Math.max(0, Number(fuelPricePerLiter) || 0);
  const efficiency = Math.max(0, Number(kmPerLiter) || 0);
  if (price <= 0 || efficiency <= 0) {
    return { costPerKmOneWay: 0, costPerKmRoundTrip: 0 };
  }
  const costPerKmOneWay = price / efficiency;
  return {
    costPerKmOneWay,
    costPerKmRoundTrip: costPerKmOneWay * 2,
  };
}

export interface FreightBaseConfig {
  fuelPricePerLiter: number;
  kmPerLiter: number;
  roundTrip: boolean;
  routeFactor: number;
  fixedFee: number;
  maintenancePerKm: number;
  marginPercent: number;
}

export interface FreightBaseBreakdown {
  radiusKm: number;
  oneWayRealKm: number;
  totalKm: number;
  litersUsed: number;
  fuelCost: number;
  maintenanceCost: number;
  fixedCost: number;
  breakEvenCost: number;
  marginValue: number;
  rawSuggestedFee: number;
  suggestedFee: number;
}

export function calculateFreightBase(
  radiusKm: number,
  config: FreightBaseConfig
): FreightBaseBreakdown {
  const safeRadius = Math.max(0, Number(radiusKm) || 0);
  const fuelPrice = Math.max(0, Number(config.fuelPricePerLiter) || 0);
  const kmPerLiter = Math.max(0, Number(config.kmPerLiter) || 0);
  const routeFactor = Math.max(1, Math.min(3, Number(config.routeFactor) || 1));
  const fixedCost = Math.max(0, Number(config.fixedFee) || 0);
  const maintenancePerKm = Math.max(0, Number(config.maintenancePerKm) || 0);
  const marginPercent = Math.max(0, Math.min(200, Number(config.marginPercent) || 0));

  const oneWayRealKm = safeRadius * routeFactor;
  const totalKm = config.roundTrip ? oneWayRealKm * 2 : oneWayRealKm;
  const litersUsed = kmPerLiter > 0 ? totalKm / kmPerLiter : 0;
  const fuelCost = litersUsed * fuelPrice;
  const maintenanceCost = totalKm * maintenancePerKm;
  const breakEvenCost = fuelCost + maintenanceCost + fixedCost;
  const marginValue = breakEvenCost * (marginPercent / 100);
  const rawSuggestedFee = breakEvenCost + marginValue;
  const suggestedFee =
    rawSuggestedFee > 0 ? Math.ceil(rawSuggestedFee * 2 - 1e-9) / 2 : 0;

  return {
    radiusKm: safeRadius,
    oneWayRealKm,
    totalKm,
    litersUsed,
    fuelCost,
    maintenanceCost,
    fixedCost,
    breakEvenCost,
    marginValue,
    rawSuggestedFee,
    suggestedFee,
  };
}

export function normalizeWhatsappBrazil(rawPhone: string): string {
  let digits = rawPhone.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (!digits.startsWith('55') && (digits.length === 10 || digits.length === 11)) {
    digits = `55${digits}`;
  }
  return digits;
}

export function buildWhatsappOrderHandoff(params: {
  storeWhatsapp: string;
  orderNumber: string;
  customerName: string;
  customerWhatsapp: string;
  items: { name: string; quantity: number; unitPrice: number }[];
  subtotal: number;
  deliveryFee: number;
  total: number;
  paymentLabel: string;
  changeFor: string;
  addressLine: string;
  cep: string;
  neighborhood: string;
  recognizedZone: string;
  estimatedMinutes: string;
  locationUrl: string;
  locationCoords: string;
}): { waUrl: string; message: string } {
  const itemLines = params.items
    .map(
      (it) =>
        `• ${it.quantity}x ${it.name} — ${formatBRL(it.unitPrice * it.quantity)}`
    )
    .join('\n');

  const feeText = params.deliveryFee === 0 ? 'Grátis' : formatBRL(params.deliveryFee);
  const paymentText =
    params.changeFor && params.paymentLabel.toLowerCase().includes('dinheiro')
      ? `${params.paymentLabel} (Troco para ${params.changeFor})`
      : params.paymentLabel;

  const lines = [
    `*Novo Pedido EskimóFood — #${params.orderNumber}*`,
    ``,
    `*Itens escolhidos:*`,
    itemLines,
    ``,
    `*Subtotal:* ${formatBRL(params.subtotal)}`,
    `*Entrega (${params.recognizedZone}):* ${feeText}`,
    `*Previsão inicial:* ${params.estimatedMinutes}`,
    `*Total a pagar na entrega:* ${formatBRL(params.total)}`,
    ``,
    `*Pagamento na entrega:* ${paymentText}`,
    `*Endereço:* ${params.addressLine}`,
    `*Bairro:* ${params.neighborhood} · *CEP:* ${params.cep}`,
    `*Localização no Maps:* ${params.locationUrl}`,
  ];

  if (params.locationCoords) {
    lines.push(`*Coordenadas GPS:* ${params.locationCoords}`);
  }
  if (params.customerName) {
    lines.push(`*Cliente:* ${params.customerName}`);
  }
  if (params.customerWhatsapp) {
    lines.push(`*WhatsApp do cliente:* ${params.customerWhatsapp}`);
  }

  lines.push(``, `Aguardo a confirmação por aqui no WhatsApp!`);
  const message = lines.join('\n');
  const storeDigits = normalizeWhatsappBrazil(params.storeWhatsapp);
  const waUrl =
    storeDigits.length >= 10
      ? `https://wa.me/${storeDigits}?text=${encodeURIComponent(message)}`
      : `https://wa.me/?text=${encodeURIComponent(message)}`;

  return { waUrl, message };
}

export function getFreeDeliverySummary(
  settings: StoreSettings,
  zones: DeliveryZone[] = []
): {
  minQty: number;
  thresholdBRL: number;
  neighborhoods: string[];
  hasAnyRule: boolean;
} {
  const minQty = Math.max(0, Math.floor(Number(settings.freeDeliveryMinQty ?? 0) || 0));
  const thresholdBRL = Math.max(0, Number(settings.freeDeliveryThreshold ?? 0) || 0);
  const rawList: string[] = [
    ...(Array.isArray(settings.freeDeliveryNeighborhoods)
      ? settings.freeDeliveryNeighborhoods
      : []),
  ];
  zones
    .filter((z) => z.active && z.fee === 0 && Array.isArray(z.neighborhoods))
    .forEach((z) => {
      rawList.push(...z.neighborhoods);
    });

  const seen = new Set<string>();
  const neighborhoods: string[] = [];
  rawList.forEach((nb) => {
    const clean = nb.trim();
    const norm = normalizeText(clean);
    if (norm.length >= 2 && !seen.has(norm)) {
      seen.add(norm);
      neighborhoods.push(clean);
    }
  });

  return {
    minQty,
    thresholdBRL,
    neighborhoods,
    hasAnyRule: minQty > 0 || thresholdBRL > 0 || neighborhoods.length > 0,
  };
}

export function recognizeDeliveryFee(params: {
  neighborhood: string;
  city?: string;
  street: string;
  cep: string;
  subtotal: number;
  itemCount?: number;
  zones: DeliveryZone[];
  settings: StoreSettings;
  customerLat?: number | null;
  customerLng?: number | null;
  locationCoords?: string;
}): DeliveryRecognitionResult {
  const activeZones = params.zones.filter((z) => z.active);
  const radiusZones = activeZones
    .filter((z) => typeof z.maxKm === 'number' && z.maxKm > 0)
    .sort((a, b) => (a.maxKm || 0) - (b.maxKm || 0));

  const normNeighborhood = normalizeText(params.neighborhood);
  const normCity = normalizeText(params.city || '');
  const normStreet = normalizeText(params.street);
  const combinedAddress = `${normNeighborhood} ${normStreet}`.trim();

  // Check excluded/blocked cities first
  const blockedCities = Array.isArray(params.settings.blockedCities)
    ? params.settings.blockedCities
    : [];
  const matchedBlockedCity = blockedCities.find((ct) => {
    const cleanCt = normalizeText(ct);
    if (cleanCt.length < 2) return false;
    if (normCity) {
      return normCity === cleanCt || normCity.includes(cleanCt);
    }
    if (cleanCt.length >= 4 && combinedAddress) {
      const escaped = cleanCt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`\\b${escaped}\\b`, 'i').test(combinedAddress);
    }
    return false;
  });

  if (matchedBlockedCity) {
    const cleanLabel = matchedBlockedCity.trim();
    return {
      fee: 0,
      zoneName: `Não entregamos na cidade: ${cleanLabel}`,
      estimatedMinutes: 'Indisponível',
      isFreeDelivery: false,
      matchedBy: 'blocked',
      isBlocked: true,
      blockedReason: 'city',
      blockedName: cleanLabel,
      distanceKm: null,
      matchedRadiusKm: null,
    };
  }

  // Check excluded/blocked neighborhoods
  const blockedNeighborhoods = Array.isArray(params.settings.blockedNeighborhoods)
    ? params.settings.blockedNeighborhoods
    : [];
  const matchedBlockedNeighborhood =
    combinedAddress.length >= 2
      ? blockedNeighborhoods.find((nb) => {
          const cleanNb = normalizeText(nb);
          if (cleanNb.length < 2) return false;
          if (normNeighborhood === cleanNb) return true;
          return (
            cleanNb.length >= 3 &&
            (normNeighborhood.includes(cleanNb) || combinedAddress.includes(cleanNb))
          );
        })
      : undefined;

  if (matchedBlockedNeighborhood) {
    const cleanLabel = matchedBlockedNeighborhood.trim();
    return {
      fee: 0,
      zoneName: `Não entregamos no bairro: ${cleanLabel}`,
      estimatedMinutes: 'Indisponível',
      isFreeDelivery: false,
      matchedBy: 'blocked',
      isBlocked: true,
      blockedReason: 'neighborhood',
      blockedName: cleanLabel,
      distanceKm: null,
      matchedRadiusKm: null,
    };
  }

  const itemCount = Math.max(0, Math.floor(Number(params.itemCount ?? 0) || 0));
  const freeSummary = getFreeDeliverySummary(params.settings, params.zones);

  const matchedFreeNeighborhood =
    combinedAddress.length >= 2
      ? freeSummary.neighborhoods.find((nb) => {
          const cleanNb = normalizeText(nb);
          return (
            cleanNb.length >= 2 &&
            (normNeighborhood.includes(cleanNb) || combinedAddress.includes(cleanNb))
          );
        })
      : undefined;

  const departureOnlyFee = Math.max(
    0,
    Number(params.settings.departureOnlyFee ?? 0) || 0
  );
  const departureOnlyNeighborhoods = Array.isArray(
    params.settings.departureOnlyNeighborhoods
  )
    ? params.settings.departureOnlyNeighborhoods
    : [];
  const matchedDepartureNeighborhood =
    combinedAddress.length >= 2
      ? departureOnlyNeighborhoods.find((nb) => {
          const cleanNb = normalizeText(nb);
          if (cleanNb.length < 2) return false;
          if (normNeighborhood === cleanNb) return true;
          return (
            cleanNb.length >= 3 &&
            (normNeighborhood.includes(cleanNb) || combinedAddress.includes(cleanNb))
          );
        })
      : undefined;

  const qualifiesByQty =
    freeSummary.minQty > 0 && itemCount >= freeSummary.minQty;
  const qualifiesByThreshold =
    freeSummary.thresholdBRL > 0 && params.subtotal >= freeSummary.thresholdBRL;

  const hasStoreCoords =
    typeof params.settings.storeLat === 'number' &&
    Number.isFinite(params.settings.storeLat) &&
    typeof params.settings.storeLng === 'number' &&
    Number.isFinite(params.settings.storeLng);

  const parsedCoords =
    typeof params.customerLat === 'number' &&
    Number.isFinite(params.customerLat) &&
    typeof params.customerLng === 'number' &&
    Number.isFinite(params.customerLng)
      ? { lat: params.customerLat, lng: params.customerLng }
      : parseCoordsString(params.locationCoords);

  if (hasStoreCoords && parsedCoords && radiusZones.length > 0) {
    const distanceKm = calculateHaversineKm(
      params.settings.storeLat as number,
      params.settings.storeLng as number,
      parsedCoords.lat,
      parsedCoords.lng
    );

    const matchedRadius = radiusZones.find(
      (zone) => distanceKm <= (zone.maxKm as number)
    );

    const estimatedMinutes = matchedRadius
      ? `${matchedRadius.estimatedMinutes}–${matchedRadius.estimatedMinutes + 10} min`
      : params.settings.defaultEstimatedMinutes;

    const baseFee = matchedRadius
      ? matchedRadius.fee
      : params.settings.defaultDeliveryFee;

    const distanceLabel = formatKm(distanceKm);
    const zoneName = matchedRadius
      ? `${matchedRadius.name} · ${distanceLabel}`
      : `Fora dos raios (${distanceLabel})`;

    if (matchedFreeNeighborhood) {
      return {
        fee: 0,
        zoneName: `Bairro grátis: ${matchedFreeNeighborhood} · ${distanceLabel}`,
        estimatedMinutes,
        isFreeDelivery: true,
        matchedBy: 'neighborhood',
        freeReason: 'neighborhood',
        distanceKm,
        matchedRadiusKm: matchedRadius?.maxKm ?? null,
      };
    }

    if (qualifiesByQty) {
      return {
        fee: 0,
        zoneName: `${zoneName} (Grátis p/ ${freeSummary.minQty}+ itens)`,
        estimatedMinutes,
        isFreeDelivery: true,
        matchedBy: 'quantity',
        freeReason: 'quantity',
        distanceKm,
        matchedRadiusKm: matchedRadius?.maxKm ?? null,
      };
    }

    if (qualifiesByThreshold) {
      return {
        fee: 0,
        zoneName: `${zoneName} (Frete grátis)`,
        estimatedMinutes,
        isFreeDelivery: true,
        matchedBy: 'threshold',
        freeReason: 'threshold',
        distanceKm,
        matchedRadiusKm: matchedRadius?.maxKm ?? null,
      };
    }

    if (matchedDepartureNeighborhood) {
      return {
        fee: departureOnlyFee,
        zoneName: `Só saída: ${matchedDepartureNeighborhood.trim()} · ${distanceLabel}`,
        estimatedMinutes,
        isFreeDelivery: departureOnlyFee === 0,
        matchedBy: 'departure',
        distanceKm,
        matchedRadiusKm: matchedRadius?.maxKm ?? null,
      };
    }

    return {
      fee: baseFee,
      zoneName,
      estimatedMinutes,
      isFreeDelivery: baseFee === 0,
      matchedBy: matchedRadius ? 'radius' : 'out_of_radius',
      distanceKm,
      matchedRadiusKm: matchedRadius?.maxKm ?? null,
    };
  }

  // Fallback to neighborhood / CEP matching when coordinates are not yet resolved
  const cepDigits = params.cep.replace(/\D/g, '');

  let matchedZone: DeliveryZone | undefined;
  let matchedBy: 'neighborhood' | 'cep' | 'threshold' | 'default' = 'default';

  if (combinedAddress.length >= 2) {
    matchedZone = activeZones.find((zone) =>
      zone.neighborhoods.some((nb) => {
        const cleanNb = normalizeText(nb);
        return (
          cleanNb.length >= 2 &&
          (normNeighborhood.includes(cleanNb) || combinedAddress.includes(cleanNb))
        );
      })
    );
    if (matchedZone) {
      matchedBy = 'neighborhood';
    }
  }

  if (!matchedZone && cepDigits.length >= 3) {
    matchedZone = activeZones.find((zone) =>
      zone.cepPrefixes.some((prefix) => {
        const cleanPrefix = prefix.replace(/\D/g, '');
        return cleanPrefix.length >= 2 && cepDigits.startsWith(cleanPrefix);
      })
    );
    if (matchedZone) {
      matchedBy = 'cep';
    }
  }

  const baseFee = matchedZone ? matchedZone.fee : params.settings.defaultDeliveryFee;
  const zoneName = matchedZone
    ? matchedZone.name
    : normNeighborhood
      ? `Bairro ${params.neighborhood.trim()}`
      : radiusZones.length > 0 && hasStoreCoords
        ? 'Informe GPS ou endereço para calcular o raio'
        : 'Taxa padrão de entrega';

  const estimatedMinutes = matchedZone
    ? `${matchedZone.estimatedMinutes}–${matchedZone.estimatedMinutes + 10} min`
    : params.settings.defaultEstimatedMinutes;

  if (matchedFreeNeighborhood) {
    return {
      fee: 0,
      zoneName: `Bairro com entrega grátis (${matchedFreeNeighborhood})`,
      estimatedMinutes,
      isFreeDelivery: true,
      matchedBy: 'neighborhood',
      freeReason: 'neighborhood',
      distanceKm: null,
      matchedRadiusKm: null,
    };
  }

  if (qualifiesByQty) {
    return {
      fee: 0,
      zoneName: `${zoneName} (Grátis p/ ${freeSummary.minQty}+ itens)`,
      estimatedMinutes,
      isFreeDelivery: true,
      matchedBy: 'quantity',
      freeReason: 'quantity',
      distanceKm: null,
      matchedRadiusKm: null,
    };
  }

  if (qualifiesByThreshold) {
    return {
      fee: 0,
      zoneName: `${zoneName} (Frete grátis)`,
      estimatedMinutes,
      isFreeDelivery: true,
      matchedBy: 'threshold',
      freeReason: 'threshold',
      distanceKm: null,
      matchedRadiusKm: null,
    };
  }

  if (matchedDepartureNeighborhood) {
    return {
      fee: departureOnlyFee,
      zoneName: `Só saída: ${matchedDepartureNeighborhood.trim()}`,
      estimatedMinutes,
      isFreeDelivery: departureOnlyFee === 0,
      matchedBy: 'departure',
      distanceKm: null,
      matchedRadiusKm: null,
    };
  }

  return {
    fee: baseFee,
    zoneName,
    estimatedMinutes,
    isFreeDelivery: baseFee === 0,
    matchedBy,
    distanceKm: null,
    matchedRadiusKm: null,
  };
}

export interface ViaCepAddress {
  logradouro?: string;
  bairro?: string;
  localidade?: string;
  uf?: string;
  erro?: boolean;
}

export async function lookupCep(cep: string): Promise<ViaCepAddress | null> {
  const digits = cep.replace(/\D/g, '');
  if (digits.length !== 8) return null;
  try {
    const resp = await fetch(`https://viacep.com.br/ws/${digits}/json/`);
    if (!resp.ok) return null;
    const data = (await resp.json()) as ViaCepAddress;
    if (data.erro) return null;
    return data;
  } catch {
    return null;
  }
}

export interface ReverseGeocodedAddress {
  cep?: string;
  street?: string;
  number?: string;
  neighborhood?: string;
  city?: string;
  displayName?: string;
}

export async function reverseGeocodeCoords(
  lat: number,
  lng: number
): Promise<ReverseGeocodedAddress | null> {
  try {
    const resp = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1&accept-language=pt-BR`
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      display_name?: string;
      address?: {
        postcode?: string;
        road?: string;
        pedestrian?: string;
        house_number?: string;
        suburb?: string;
        neighbourhood?: string;
        quarter?: string;
        city_district?: string;
        city?: string;
        town?: string;
        village?: string;
        municipality?: string;
      };
    };
    const addr = data.address;
    if (!addr) return null;
    return {
      cep: addr.postcode ? formatCepBR(addr.postcode) : undefined,
      street: addr.road || addr.pedestrian,
      number: addr.house_number,
      neighborhood:
        addr.suburb || addr.neighbourhood || addr.quarter || addr.city_district,
      city: addr.city || addr.town || addr.village || addr.municipality,
      displayName: data.display_name,
    };
  } catch {
    return null;
  }
}

export type GeocodePrecision = 'exact' | 'street' | 'neighborhood' | 'cep';

export interface ForwardGeocodeResult {
  lat: number;
  lng: number;
  displayName: string;
  precision: GeocodePrecision;
}

function classifyNominatimPrecision(
  item: { addresstype?: string; type?: string; class?: string },
  fallback: GeocodePrecision
): GeocodePrecision {
  const kind = `${item.addresstype || ''} ${item.type || ''}`.toLowerCase();
  if (
    /\b(house|building|house_number|apartment|residential_building|shop|amenity|office)\b/.test(
      kind
    )
  ) {
    return 'exact';
  }
  if (/\b(road|street|residential|living_street|pedestrian|highway|avenue)\b/.test(kind)) {
    return 'street';
  }
  if (/\b(suburb|neighbourhood|quarter|city_district)\b/.test(kind)) {
    return 'neighborhood';
  }
  if (/\b(postcode)\b/.test(kind)) {
    return 'cep';
  }
  return fallback;
}

export async function forwardGeocodeAddress(params: {
  query?: string;
  street?: string;
  number?: string;
  neighborhood?: string;
  city?: string;
  state?: string;
  cep?: string;
}): Promise<ForwardGeocodeResult | null> {
  const rawQuery = params.query?.trim();
  const candidates: Array<{ url: string; label: string; fallback: GeocodePrecision }> = [];
  const base =
    'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=br&addressdetails=1&accept-language=pt-BR';

  if (rawQuery) {
    candidates.push({
      url: `${base}&q=${encodeURIComponent(rawQuery)}`,
      label: rawQuery,
      fallback: 'street',
    });
  } else {
    const cleanStreet = params.street?.trim() || '';
    const cleanNumber = params.number?.trim() || '';
    const cleanNeighborhood = params.neighborhood?.trim() || '';
    const cleanCity = params.city?.trim() || '';
    const cleanState = params.state?.trim() || '';
    const cleanCep = params.cep?.replace(/\D/g, '') || '';
    const formattedCep = cleanCep.length === 8 ? formatCepBR(cleanCep) : '';

    // 1. Structured search with house number (highest Nominatim accuracy)
    if (cleanStreet && (cleanCity || formattedCep)) {
      const sp = new URLSearchParams();
      sp.set('street', cleanNumber ? `${cleanNumber} ${cleanStreet}` : cleanStreet);
      if (cleanCity) sp.set('city', cleanCity);
      if (cleanState) sp.set('state', cleanState);
      if (formattedCep) sp.set('postalcode', formattedCep);
      sp.set('country', 'Brasil');
      candidates.push({
        url: `${base}&${sp.toString()}`,
        label: [cleanStreet, cleanNumber, cleanNeighborhood, cleanCity].filter(Boolean).join(', '),
        fallback: cleanNumber ? 'exact' : 'street',
      });
    }

    // 2. Full free-text query including number and neighborhood
    const streetLine = [cleanStreet, cleanNumber].filter(Boolean).join(', ');
    const fullParts = [
      streetLine,
      cleanNeighborhood,
      cleanCity,
      cleanState,
      formattedCep,
      'Brasil',
    ].filter(Boolean);
    if (fullParts.length > 1) {
      const label = fullParts.join(', ');
      candidates.push({
        url: `${base}&q=${encodeURIComponent(label)}`,
        label,
        fallback: cleanNumber ? 'street' : 'neighborhood',
      });
    }

    // 3. Street + city (without number)
    const fallbackParts = [
      cleanStreet || cleanNeighborhood,
      cleanCity,
      cleanState,
      'Brasil',
    ].filter(Boolean);
    if (fallbackParts.length > 1) {
      const label = fallbackParts.join(', ');
      candidates.push({
        url: `${base}&q=${encodeURIComponent(label)}`,
        label,
        fallback: cleanStreet ? 'street' : 'neighborhood',
      });
    }

    // 4. CEP fallback
    if (formattedCep) {
      const label = `${formattedCep}, Brasil`;
      candidates.push({
        url: `${base}&q=${encodeURIComponent(label)}`,
        label,
        fallback: 'cep',
      });
    }
  }

  for (const candidate of candidates) {
    try {
      const resp = await fetch(candidate.url);
      if (!resp.ok) continue;
      const results = (await resp.json()) as Array<{
        lat?: string;
        lon?: string;
        display_name?: string;
        addresstype?: string;
        type?: string;
        class?: string;
      }>;
      const first = results?.[0];
      if (!first) continue;
      const lat = Number(first.lat);
      const lng = Number(first.lon);
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        return {
          lat,
          lng,
          displayName: first.display_name || candidate.label,
          precision: classifyNominatimPrecision(first, candidate.fallback),
        };
      }
    } catch {
      // Try next candidate
    }
  }

  return null;
}
