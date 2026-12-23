import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BellRing,
  Check,
  CheckCircle2,
  Clock,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  FolderPlus,
  Fuel,
  Image as ImageIcon,
  KeyRound,
  LocateFixed,
  Lock,
  LogOut,
  Mail,
  MapPin,
  MessageCircle,
  Package,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Send,
  Trash2,
  Truck,
  Unlock,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { DeliveryRadiusMap } from './DeliveryRadiusMap';
import {
  BRAND_ASSETS,
  CATEGORY_LABELS,
  DEFAULT_DELIVERY_ZONES,
  DEFAULT_PRODUCT_GROUPS,
  DEFAULT_PRODUCTS,
  DEFAULT_STORE_SETTINGS,
  IMAGE_GALLERY_OPTIONS,
  ORDER_STATUS_LABELS,
  PAYMENT_LABELS,
  PRODUCT_IMAGES,
  RADIUS_COLOR_PALETTE,
} from '../data/catalog';
import {
  calculateFuelStats,
  formatBRL,
  formatPhoneBR,
  forwardGeocodeAddress,
  getStoreOpenStatus,
  lookupCep,
  normalizeText,
  reverseGeocodeCoords,
} from '../lib/delivery';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
  PRIMARY_ADMIN_EMAIL,
} from '../lib/firebase';
import type {
  DeliveryZone,
  OrderRecord,
  OrderStatus,
  Product,
  ProductCategory,
  ProductGroup,
  StoreSettings,
  WhatsAppGatewayConfigSummary,
  WhatsAppProviderMode,
  WhatsAppState,
} from '../types';

interface ManagerPanelProps {
  user: User | null;
  authReady: boolean;
  products: Product[];
  hasFirestoreProducts: boolean;
  productGroups: ProductGroup[];
  hasFirestoreGroups: boolean;
  zones: DeliveryZone[];
  hasFirestoreZones: boolean;
  settings: StoreSettings;
  onCatalogUpdated?: (data: {
    products?: Product[];
    productGroups?: ProductGroup[];
    deliveryZones?: DeliveryZone[];
    settings?: StoreSettings;
  }) => void;
  onExitManager: () => void;
}

type ManagerTab = 'orders' | 'products' | 'zones' | 'hours' | 'whatsapp';

const ETA_OPTIONS = ['15–25 min', '20–30 min', '25–35 min', '35–45 min', '45–60 min'];
const ORDER_TTL_MS = 24 * 60 * 60 * 1000;

function getOrderCreatedAtMs(order: OrderRecord, fallbackMs: number): number {
  const ts = order.createdAt as
    | { toMillis?: () => number; seconds?: number; nanoseconds?: number }
    | Date
    | null
    | undefined;
  if (!ts) return fallbackMs;
  if (ts instanceof Date) return ts.getTime();
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts.seconds === 'number') return ts.seconds * 1000;
  return fallbackMs;
}

function formatOrderAgeAndExpiry(createdAtMs: number, nowMs: number): {
  ageLabel: string;
  remainingLabel: string;
} {
  const elapsedMs = Math.max(0, nowMs - createdAtMs);
  const elapsedMin = Math.floor(elapsedMs / 60000);
  const ageLabel =
    elapsedMin < 1
      ? 'Recebido agora'
      : elapsedMin < 60
        ? `Há ${elapsedMin} min`
        : `Há ${Math.floor(elapsedMin / 60)}h ${elapsedMin % 60}m`;

  const remainingMs = Math.max(0, ORDER_TTL_MS - elapsedMs);
  const remainingTotalMin = Math.ceil(remainingMs / 60000);
  const remH = Math.floor(remainingTotalMin / 60);
  const remM = remainingTotalMin % 60;
  const remainingLabel = `Apaga em ${remH}h ${String(remM).padStart(2, '0')}m`;

  return { ageLabel, remainingLabel };
}

let sharedOrderAudioCtx: AudioContext | null = null;

function getOrCreateOrderAudioCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedOrderAudioCtx || sharedOrderAudioCtx.state === 'closed') {
    sharedOrderAudioCtx = new AudioCtx();
  }
  if (sharedOrderAudioCtx.state === 'suspended') {
    void sharedOrderAudioCtx.resume().catch(() => {
      // Autoplay blocked until next user gesture
    });
  }
  return sharedOrderAudioCtx;
}

function playNewOrderChime() {
  try {
    const ctx = getOrCreateOrderAudioCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime;
    // Two-bar upbeat delivery doorbell chime (A5 -> D6 -> E6, twice)
    const sequence = [
      { freq: 880, offset: 0, dur: 0.16 },
      { freq: 1174.66, offset: 0.13, dur: 0.16 },
      { freq: 1318.51, offset: 0.26, dur: 0.28 },
      { freq: 880, offset: 0.56, dur: 0.16 },
      { freq: 1174.66, offset: 0.69, dur: 0.16 },
      { freq: 1318.51, offset: 0.82, dur: 0.34 },
    ];
    sequence.forEach(({ freq, offset, dur }) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + offset);
      gain.gain.setValueAtTime(0.001, now + offset);
      gain.gain.linearRampToValueAtTime(0.24, now + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.02);
    });
  } catch {
    // Ignore audio autoplay blocks
  }
}

const RADIUS_BG_CLASS: Record<string, string> = {
  '#16a34a': 'bg-green-600',
  '#d97706': 'bg-amber-600',
  '#dc2626': 'bg-red-600',
  '#2563eb': 'bg-blue-600',
  '#9333ea': 'bg-purple-600',
  '#0d9488': 'bg-teal-600',
};

function getRadiusColorClass(hex?: string): string {
  return (hex && RADIUS_BG_CLASS[hex]) || 'bg-red-600';
}

export function ManagerPanel({
  user,
  authReady,
  products,
  productGroups,
  zones,
  settings,
  onCatalogUpdated,
  onExitManager,
}: ManagerPanelProps) {
  const [isAdminVerified, setIsAdminVerified] = useState(false);
  const [checkingAdmin, setCheckingAdmin] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authSuccess, setAuthSuccess] = useState('');
  const [authMode, setAuthMode] = useState<'login' | 'register' | 'reset'>('login');
  const [loginEmail, setLoginEmail] = useState<string>(PRIMARY_ADMIN_EMAIL);
  const [loginPassword, setLoginPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [verificationTick, setVerificationTick] = useState(0);

  const [activeTab, setActiveTab] = useState<ManagerTab>('orders');
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [ordersFilter, setOrdersFilter] = useState<'all' | OrderStatus>('all');
  const [etaSelection, setEtaSelection] = useState<Record<string, string>>({});
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const initialOrdersLoadedRef = useRef(false);
  const seenOrderIdsRef = useRef<Set<string>>(new Set());
  const purgingExpiredRef = useRef(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return window.localStorage.getItem('eskimofood_manager_sound') !== 'off';
  });
  const soundEnabledRef = useRef(soundEnabled);
  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(
        'eskimofood_manager_sound',
        soundEnabled ? 'on' : 'off'
      );
    }
  }, [soundEnabled]);
  const [orderNotice, setOrderNotice] = useState<{
    type: 'success' | 'warning';
    text: string;
    waFallbackUrl?: string;
  } | null>(null);

  // WhatsApp Dual-Engine API state
  const [waState, setWaState] = useState<WhatsAppState>({
    mode: 'baileys',
    status: 'disconnected',
    qrDataUrl: null,
    phoneNumber: null,
    pushName: null,
    lastError: null,
    detail: null,
    updatedAt: Date.now(),
  });
  const [waConfig, setWaConfig] = useState<WhatsAppGatewayConfigSummary>({
    mode: 'baileys',
    apiUrl: '',
    instanceName: 'eskimofood',
    hasApiKey: false,
    apiKeyPreview: '',
  });
  const [waApiKeyDraft, setWaApiKeyDraft] = useState('');
  const [savingWaConfig, setSavingWaConfig] = useState(false);
  const [waConfigNotice, setWaConfigNotice] = useState('');
  const [waLoading, setWaLoading] = useState(false);
  const [waServerOffline, setWaServerOffline] = useState(false);
  const [waOfflineReason, setWaOfflineReason] = useState('');
  const [checkingWaHealth, setCheckingWaHealth] = useState(false);
  const waConsecutiveFailuresRef = useRef(0);
  const [pairingPhone, setPairingPhone] = useState('');
  const [testPhone, setTestPhone] = useState('');
  const [testStatusMsg, setTestStatusMsg] = useState('');

  // Product Groups & Quick Catalog State
  const [productSearch, setProductSearch] = useState('');
  const [selectedGroupFilter, setSelectedGroupFilter] = useState<string>('all');
  const [showGroupBar, setShowGroupBar] = useState(false);
  const [editingGroup, setEditingGroup] = useState<ProductGroup | null>(null);
  const [groupNameInput, setGroupNameInput] = useState('');
  const [savingGroup, setSavingGroup] = useState(false);
  const [inlinePriceDrafts, setInlinePriceDrafts] = useState<
    Record<string, { price: string; originalPrice: string }>
  >({});
  const [savingInlineId, setSavingInlineId] = useState<string | null>(null);
  const [catalogNotice, setCatalogNotice] = useState('');

  // Product Form Modal
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [showProductForm, setShowProductForm] = useState(false);
  const [prodName, setProdName] = useState('');
  const [prodDesc, setProdDesc] = useState('');
  const [prodCat, setProdCat] = useState<ProductCategory>('classicos');
  const [prodOriginalPrice, setProdOriginalPrice] = useState('');
  const [prodPrice, setProdPrice] = useState('');
  const [prodImageUrl, setProdImageUrl] = useState(PRODUCT_IMAGES.eskimoChocolate);
  const [prodImagePreviewError, setProdImagePreviewError] = useState(false);
  const [prodFeatured, setProdFeatured] = useState(false);
  const [prodPromo, setProdPromo] = useState(false);
  const [prodInStock, setProdInStock] = useState(true);
  const [savingProduct, setSavingProduct] = useState(false);
  const [inlineModalGroupOpen, setInlineModalGroupOpen] = useState(false);
  const [inlineModalGroupName, setInlineModalGroupName] = useState('');

  // Circular Radius Zones, Store Map & Fuel Calculator
  const [editingZoneId, setEditingZoneId] = useState<string | null>(null);
  const [zoneName, setZoneName] = useState('');
  const [radiusKmInput, setRadiusKmInput] = useState('1');
  const [zoneFee, setZoneFee] = useState('5.00');
  const [zoneMinutes, setZoneMinutes] = useState('20');
  const [zoneColor, setZoneColor] = useState(RADIUS_COLOR_PALETTE[0]);
  const [zoneNeighborhoods, setZoneNeighborhoods] = useState('');
  const [zoneCeps, setZoneCeps] = useState('');
  const [savingZone, setSavingZone] = useState(false);

  const [storeLatInput, setStoreLatInput] = useState<number | null>(
    settings.storeLat ?? null
  );
  const [storeLngInput, setStoreLngInput] = useState<number | null>(
    settings.storeLng ?? null
  );
  const [storeAddressInput, setStoreAddressInput] = useState(
    settings.storeAddress || ''
  );
  const [storeSearchQuery, setStoreSearchQuery] = useState('');
  const [locatingStore, setLocatingStore] = useState(false);
  const [storeLocationNote, setStoreLocationNote] = useState('');

  const [fuelPriceInput, setFuelPriceInput] = useState(
    String(settings.fuelPricePerLiter ?? 6.19)
  );
  const [kmPerLiterInput, setKmPerLiterInput] = useState(
    String(settings.kmPerLiter ?? 35)
  );

  const [storeWhatsappInput, setStoreWhatsappInput] = useState(
    settings.storeWhatsapp || ''
  );
  const [freeThresholdInput, setFreeThresholdInput] = useState(
    String(settings.freeDeliveryThreshold)
  );
  const [freeMinQtyInput, setFreeMinQtyInput] = useState(
    String(settings.freeDeliveryMinQty ?? 0)
  );
  const [freeNeighborhoodsInput, setFreeNeighborhoodsInput] = useState(
    Array.isArray(settings.freeDeliveryNeighborhoods)
      ? settings.freeDeliveryNeighborhoods.join(', ')
      : ''
  );
  const [defaultFeeInput, setDefaultFeeInput] = useState(
    String(settings.defaultDeliveryFee)
  );
  const [defaultEtaInput, setDefaultEtaInput] = useState(
    settings.defaultEstimatedMinutes
  );
  const [openingTimeInput, setOpeningTimeInput] = useState(
    settings.openingTime || '09:00'
  );
  const [closingTimeInput, setClosingTimeInput] = useState(
    settings.closingTime || '22:00'
  );
  const [scheduleEnabledInput, setScheduleEnabledInput] = useState(
    settings.scheduleEnabled ?? true
  );
  const [manualClosedInput, setManualClosedInput] = useState(
    settings.manualClosed === true
  );
  const [closedMessageInput, setClosedMessageInput] = useState(
    settings.closedMessage || ''
  );
  const [togglingStoreOpen, setTogglingStoreOpen] = useState(false);
  const [hoursNotice, setHoursNotice] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);
  const [deliveryNotice, setDeliveryNotice] = useState('');

  useEffect(() => {
    setStoreWhatsappInput(settings.storeWhatsapp || '');
    setFreeThresholdInput(String(settings.freeDeliveryThreshold));
    setFreeMinQtyInput(String(settings.freeDeliveryMinQty ?? 0));
    setFreeNeighborhoodsInput(
      Array.isArray(settings.freeDeliveryNeighborhoods)
        ? settings.freeDeliveryNeighborhoods.join(', ')
        : ''
    );
    setDefaultFeeInput(String(settings.defaultDeliveryFee));
    setDefaultEtaInput(settings.defaultEstimatedMinutes);
    setStoreLatInput(settings.storeLat ?? null);
    setStoreLngInput(settings.storeLng ?? null);
    setStoreAddressInput(settings.storeAddress || '');
    setFuelPriceInput(String(settings.fuelPricePerLiter ?? 6.19));
    setKmPerLiterInput(String(settings.kmPerLiter ?? 35));
    setOpeningTimeInput(settings.openingTime || '09:00');
    setClosingTimeInput(settings.closingTime || '22:00');
    setScheduleEnabledInput(settings.scheduleEnabled ?? true);
    setManualClosedInput(settings.manualClosed === true);
    setClosedMessageInput(settings.closedMessage || '');
  }, [settings]);

  // Verify admin privileges
  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      setIsAdminVerified(false);
      return;
    }

    const currentUser = auth.currentUser || user;
    const email = currentUser.email?.toLowerCase() || '';
    if (currentUser.emailVerified && email === PRIMARY_ADMIN_EMAIL) {
      setIsAdminVerified(true);
      return;
    }

    if (!currentUser.emailVerified) {
      setIsAdminVerified(false);
      return;
    }

    let cancelled = false;
    setCheckingAdmin(true);
    getDoc(doc(db, 'admins', currentUser.uid))
      .then((snap) => {
        if (cancelled) return;
        setIsAdminVerified(snap.exists());
      })
      .catch(() => {
        if (!cancelled) setIsAdminVerified(false);
      })
      .finally(() => {
        if (!cancelled) setCheckingAdmin(false);
      });

    return () => {
      cancelled = true;
    };
  }, [authReady, user, verificationTick]);

  const purgeExpiredOrders = useCallback(async () => {
    if (!authReady || !user || !isAdminVerified || purgingExpiredRef.current) return;
    purgingExpiredRef.current = true;
    try {
      const cutoff = Timestamp.fromMillis(Date.now() - ORDER_TTL_MS);
      for (let round = 0; round < 5; round++) {
        const expiredSnap = await getDocs(
          query(
            collection(db, 'orders'),
            where('createdAt', '<=', cutoff),
            limit(200)
          )
        );
        if (expiredSnap.empty) break;
        const batch = writeBatch(db);
        expiredSnap.docs.forEach((docSnap) => {
          batch.delete(docSnap.ref);
        });
        await batch.commit();
        if (expiredSnap.size < 200) break;
      }
    } catch {
      // Non-fatal background cleanup error
    } finally {
      purgingExpiredRef.current = false;
    }
  }, [authReady, user, isAdminVerified]);

  // Keep current time updated every 30s so 24h expirations hide promptly on screen
  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 30000);
    return () => clearInterval(timer);
  }, []);

  // Run automatic 24h Firebase cleanup on manager login and every 5 minutes
  useEffect(() => {
    if (!authReady || !user || !isAdminVerified) return;
    void purgeExpiredOrders();
    const timer = setInterval(() => {
      void purgeExpiredOrders();
    }, 5 * 60 * 1000);
    return () => clearInterval(timer);
  }, [authReady, user, isAdminVerified, purgeExpiredOrders]);

  // Live orders listener (manager only) — instant WebChannel push
  useEffect(() => {
    if (!authReady || !user || !isAdminVerified) return;

    initialOrdersLoadedRef.current = false;
    seenOrderIdsRef.current = new Set();

    const ordersQuery = query(
      collection(db, 'orders'),
      orderBy('createdAt', 'desc'),
      limit(100)
    );

    const unsubscribe = onSnapshot(
      ordersQuery,
      (snapshot) => {
        const currentNow = Date.now();
        setNowMs(currentNow);
        const list: OrderRecord[] = snapshot.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<OrderRecord, 'id'>),
        }));

        if (!initialOrdersLoadedRef.current) {
          list.forEach((o) => seenOrderIdsRef.current.add(o.id));
          initialOrdersLoadedRef.current = true;
        } else {
          const newPending = list.filter(
            (o) => !seenOrderIdsRef.current.has(o.id) && o.status === 'pending'
          );
          list.forEach((o) => seenOrderIdsRef.current.add(o.id));
          if (newPending.length > 0) {
            if (soundEnabledRef.current) {
              playNewOrderChime();
              if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
                navigator.vibrate?.([200, 100, 200]);
              }
            }
            setOrderNotice({
              type: 'success',
              text: `Novo pedido recebido em tempo real: #${newPending[0].orderNumber} (${newPending[0].customerName || 'Cliente'})!`,
            });
          }
        }

        const hasExpiredInSnap = list.some(
          (o) => currentNow - getOrderCreatedAtMs(o, currentNow) >= ORDER_TTL_MS
        );
        if (hasExpiredInSnap) {
          setTimeout(() => {
            void purgeExpiredOrders();
          }, 0);
        }

        setOrders(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, 'orders');
      }
    );

    return unsubscribe;
  }, [authReady, user, isAdminVerified, purgeExpiredOrders]);

  const fetchWithTimeout = useCallback(
    async (input: RequestInfo | URL, init: RequestInit = {}, timeoutMs = 15000) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        return await fetch(input, { ...init, signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
    },
    []
  );

  const parseApiJson = useCallback(async <T,>(resp: Response): Promise<T & { error?: string }> => {
    const contentType = resp.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      if (resp.status === 200 || resp.status === 404 || resp.status === 405) {
        throw new Error(
          '__STATIC_API__:O servidor Node.js (/api) não está ativo nesta hospedagem. Na Hostinger, confirme o Arquivo de entrada como server.js e o Comando de construção como npm run build.'
        );
      }
      throw new Error(
        `__TRANSIENT_API__:O servidor WhatsApp respondeu HTTP ${resp.status} (reiniciando ou indisponível momentaneamente). Reconectando...`
      );
    }
    try {
      return (await resp.json()) as T & { error?: string };
    } catch {
      throw new Error(
        `__TRANSIENT_API__:Resposta inválida do servidor WhatsApp (HTTP ${resp.status}).`
      );
    }
  }, []);

  const isConnectivityError = useCallback((err: unknown): boolean => {
    if (!(err instanceof Error)) return false;
    return (
      err.message.startsWith('__STATIC_API__:') ||
      err.message.startsWith('__TRANSIENT_API__:') ||
      err.name === 'AbortError' ||
      err instanceof TypeError
    );
  }, []);

  const formatWaFetchError = useCallback((err: unknown, fallback: string): string => {
    if (err instanceof Error && err.message.startsWith('__STATIC_API__:')) {
      return err.message.slice('__STATIC_API__:'.length);
    }
    if (err instanceof Error && err.message.startsWith('__TRANSIENT_API__:')) {
      return err.message.slice('__TRANSIENT_API__:'.length);
    }
    if (err instanceof Error && err.name === 'AbortError') {
      return 'Tempo limite excedido ao aguardar o servidor Node.js (/api/whatsapp). Tentando reconectar...';
    }
    if (err instanceof TypeError) {
      return 'Falha de rede ao acessar /api/whatsapp. Verifique sua conexão ou aguarde o servidor responder.';
    }
    return err instanceof Error && err.message ? err.message : fallback;
  }, []);

  const fetchWaConfig = useCallback(async () => {
    if (!user || !isAdminVerified) return;
    try {
      const token = await user.getIdToken();
      const resp = await fetchWithTimeout('/api/whatsapp/config', {
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Firebase-Token': token,
        },
      });
      const data = await parseApiJson<WhatsAppGatewayConfigSummary>(resp);
      waConsecutiveFailuresRef.current = 0;
      setWaServerOffline(false);
      setWaOfflineReason('');
      if (resp.ok) {
        setWaConfig(data);
      }
    } catch {
      // Handled by fetchWaStatus when WhatsApp tab is active
    }
  }, [user, isAdminVerified, fetchWithTimeout, parseApiJson]);

  const fetchWaStatus = useCallback(async () => {
    if (!user || !isAdminVerified) return;
    try {
      const token = await user.getIdToken();
      const resp = await fetchWithTimeout('/api/whatsapp/status', {
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Firebase-Token': token,
        },
      });
      const data = await parseApiJson<WhatsAppState>(resp);
      waConsecutiveFailuresRef.current = 0;
      setWaServerOffline(false);
      setWaOfflineReason('');
      if (resp.ok) {
        setWaState(data);
      } else {
        setWaState((prev) => ({
          ...prev,
          status: 'error',
          lastError: data.error || `Erro HTTP ${resp.status} ao consultar WhatsApp.`,
        }));
      }
    } catch (err) {
      if (activeTab === 'whatsapp') {
        const msg = formatWaFetchError(
          err,
          'Servidor WhatsApp (/api) indisponível nesta hospedagem.'
        );
        const isStaticMissing =
          err instanceof Error && err.message.startsWith('__STATIC_API__:');
        waConsecutiveFailuresRef.current += 1;
        if (isStaticMissing || waConsecutiveFailuresRef.current >= 2) {
          setWaServerOffline(true);
          setWaOfflineReason(msg);
          setWaState((prev) => ({
            ...prev,
            status: prev.status === 'connected' ? 'disconnected' : 'error',
            qrDataUrl: null,
            lastError: msg,
          }));
        }
      }
    }
  }, [user, isAdminVerified, activeTab, fetchWithTimeout, parseApiJson, formatWaFetchError]);

  const handleTestWaServerHealth = useCallback(async () => {
    setCheckingWaHealth(true);
    try {
      const resp = await fetchWithTimeout('/api/health', {}, 10000);
      const data = await parseApiJson<{ ok?: boolean }>(resp);
      if (resp.ok && data.ok) {
        waConsecutiveFailuresRef.current = 0;
        setWaServerOffline(false);
        setWaOfflineReason('');
        await fetchWaConfig();
        await fetchWaStatus();
      } else {
        setWaOfflineReason(`Servidor respondeu HTTP ${resp.status} sem confirmação de saúde.`);
      }
    } catch (err) {
      setWaServerOffline(true);
      setWaOfflineReason(
        formatWaFetchError(err, 'Sem resposta do servidor Node.js (/api/health).')
      );
    } finally {
      setCheckingWaHealth(false);
    }
  }, [fetchWithTimeout, parseApiJson, fetchWaConfig, fetchWaStatus, formatWaFetchError]);

  useEffect(() => {
    if (!user || !isAdminVerified) return;
    void fetchWaConfig();
    void fetchWaStatus();
  }, [user, isAdminVerified, fetchWaConfig, fetchWaStatus]);

  // Poll WhatsApp status every 1s while QR/connecting or on WhatsApp tab; auto-recover every 3s if temporarily offline
  useEffect(() => {
    if (!user || !isAdminVerified) return;
    if (waServerOffline) {
      if (activeTab !== 'whatsapp') return;
      const recoveryTimer = setInterval(() => {
        void (async () => {
          try {
            const resp = await fetchWithTimeout('/api/health', {}, 8000);
            const data = await parseApiJson<{ ok?: boolean }>(resp);
            if (resp.ok && data.ok) {
              waConsecutiveFailuresRef.current = 0;
              setWaServerOffline(false);
              setWaOfflineReason('');
              void fetchWaConfig();
              void fetchWaStatus();
            }
          } catch {
            // Keep waiting for server recovery
          }
        })();
      }, 3000);
      return () => clearInterval(recoveryTimer);
    }

    const shouldPoll =
      activeTab === 'whatsapp' ||
      waState.status === 'connecting' ||
      waState.status === 'qr';
    if (!shouldPoll) return;

    const timer = setInterval(() => {
      void fetchWaStatus();
    }, 1000);
    return () => clearInterval(timer);
  }, [
    user,
    isAdminVerified,
    waServerOffline,
    activeTab,
    waState.status,
    fetchWithTimeout,
    parseApiJson,
    fetchWaConfig,
    fetchWaStatus,
  ]);

  function formatEmailAuthError(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err);
    if (raw.includes('auth/operation-not-allowed')) {
      return 'Ative o login por "E-mail/senha" no Firebase Console (Authentication → Sign-in method → E-mail/senha → Ativar).';
    }
    if (raw.includes('auth/email-already-in-use')) {
      return 'Este e-mail já possui conta cadastrada. Use "Entrar" ou clique em "Definir / Esqueci senha" para criar uma senha por e-mail.';
    }
    if (
      raw.includes('auth/invalid-credential') ||
      raw.includes('auth/wrong-password') ||
      raw.includes('auth/user-not-found')
    ) {
      return 'E-mail ou senha inválidos. Se ainda não criou senha para este e-mail, clique em "Definir / Esqueci senha" ou "Primeiro acesso".';
    }
    if (raw.includes('auth/weak-password')) {
      return 'A senha precisa ter pelo menos 6 caracteres.';
    }
    if (raw.includes('auth/invalid-email')) {
      return 'Digite um endereço de e-mail válido.';
    }
    if (raw.includes('auth/too-many-requests')) {
      return 'Muitas tentativas em sequência. Aguarde alguns instantes e tente novamente.';
    }
    return raw || 'Não foi possível concluir o acesso por e-mail.';
  }

  async function handleEmailAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
    setAuthSuccess('');

    const cleanEmail = loginEmail.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setAuthError('Digite um e-mail válido.');
      return;
    }

    if (authMode !== 'reset' && loginPassword.length < 6) {
      setAuthError('Digite sua senha com pelo menos 6 caracteres.');
      return;
    }

    setAuthSubmitting(true);
    try {
      if (authMode === 'login') {
        const cred = await signInWithEmailAndPassword(
          auth,
          cleanEmail,
          loginPassword
        );
        if (!cred.user.emailVerified) {
          await sendEmailVerification(cred.user).catch(() => undefined);
          setAuthSuccess(
            `Enviamos um link de confirmação para ${cleanEmail}. Clique no link do e-mail para liberar o painel.`
          );
        }
      } else if (authMode === 'register') {
        const cred = await createUserWithEmailAndPassword(
          auth,
          cleanEmail,
          loginPassword
        );
        if (!cred.user.emailVerified) {
          await sendEmailVerification(cred.user);
          setAuthSuccess(
            `Conta criada! Enviamos um link de confirmação para ${cleanEmail}. Confira sua caixa de entrada ou spam.`
          );
        }
      } else {
        await sendPasswordResetEmail(auth, cleanEmail);
        setAuthSuccess(
          `Enviamos um link para definir ou redefinir sua senha em ${cleanEmail}. Confira sua caixa de entrada ou spam e depois entre por aqui.`
        );
        setAuthMode('login');
      }
    } catch (err) {
      setAuthError(formatEmailAuthError(err));
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function handleResendVerification() {
    if (!auth.currentUser) return;
    setAuthError('');
    setAuthSuccess('');
    setAuthSubmitting(true);
    try {
      await sendEmailVerification(auth.currentUser);
      setAuthSuccess(
        `Novo link de confirmação enviado para ${auth.currentUser.email}.`
      );
    } catch (err) {
      setAuthError(formatEmailAuthError(err));
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function handleRefreshVerification() {
    if (!auth.currentUser) return;
    setAuthError('');
    setAuthSuccess('');
    setAuthSubmitting(true);
    try {
      await auth.currentUser.reload();
      await auth.currentUser.getIdToken(true);
      setVerificationTick((t) => t + 1);
      if (!auth.currentUser.emailVerified) {
        setAuthError(
          'Seu e-mail ainda aparece como não confirmado. Clique no link enviado para sua caixa de entrada e tente novamente.'
        );
      }
    } catch (err) {
      setAuthError(formatEmailAuthError(err));
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function handleSwitchWaMode(nextMode: WhatsAppProviderMode) {
    if (!user) return;
    setSavingWaConfig(true);
    setWaConfigNotice('');
    try {
      const token = await user.getIdToken();
      const resp = await fetchWithTimeout('/api/whatsapp/config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Firebase-Token': token,
        },
        body: JSON.stringify({ mode: nextMode }),
      });
      const data = await parseApiJson<WhatsAppGatewayConfigSummary>(resp);
      waConsecutiveFailuresRef.current = 0;
      setWaServerOffline(false);
      setWaOfflineReason('');
      if (resp.ok) {
        setWaConfig(data);
        await fetchWaStatus();
      } else {
        setWaConfigNotice(data.error || 'Não foi possível alternar o modo.');
      }
    } catch (err) {
      const msg = formatWaFetchError(err, 'Erro ao salvar modo WhatsApp.');
      if (isConnectivityError(err)) {
        setWaServerOffline(true);
        setWaOfflineReason(msg);
      }
      setWaConfigNotice(msg);
    } finally {
      setSavingWaConfig(false);
    }
  }

  async function handleSaveEvolutionConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    setSavingWaConfig(true);
    setWaConfigNotice('');
    try {
      const token = await user.getIdToken();
      const resp = await fetchWithTimeout('/api/whatsapp/config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Firebase-Token': token,
        },
        body: JSON.stringify({
          mode: 'evolution',
          apiUrl: waConfig.apiUrl,
          instanceName: waConfig.instanceName,
          apiKey: waApiKeyDraft.trim() || undefined,
        }),
      });
      const data = await parseApiJson<WhatsAppGatewayConfigSummary>(resp);
      waConsecutiveFailuresRef.current = 0;
      setWaServerOffline(false);
      setWaOfflineReason('');
      if (resp.ok) {
        setWaConfig(data);
        setWaApiKeyDraft('');
        setWaConfigNotice('Configuração da API Externa salva! Agora clique em "Gerar QR Code".');
        await fetchWaStatus();
      } else {
        setWaConfigNotice(data.error || 'Erro ao salvar configuração da API.');
      }
    } catch (err) {
      const msg = formatWaFetchError(err, 'Erro ao comunicar com o servidor.');
      if (isConnectivityError(err)) {
        setWaServerOffline(true);
        setWaOfflineReason(msg);
      }
      setWaConfigNotice(msg);
    } finally {
      setSavingWaConfig(false);
    }
  }

  async function handleConnectWhatsApp(fresh = false) {
    if (!user) return;
    setWaLoading(true);
    setTestStatusMsg('');
    try {
      const token = await user.getIdToken();
      const resp = await fetchWithTimeout('/api/whatsapp/connect', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Firebase-Token': token,
        },
        body: JSON.stringify({ fresh }),
      });
      const data = await parseApiJson<WhatsAppState>(resp);
      waConsecutiveFailuresRef.current = 0;
      setWaServerOffline(false);
      setWaOfflineReason('');
      if (resp.ok) {
        setWaState(data);
      } else {
        setWaState((prev) => ({
          ...prev,
          status: 'error',
          qrDataUrl: null,
          lastError: data.error || 'Não foi possível iniciar o QR Code.',
        }));
      }
    } catch (err) {
      const msg = formatWaFetchError(
        err,
        'Erro de rede ao conectar com o servidor WhatsApp.'
      );
      if (isConnectivityError(err)) {
        setWaServerOffline(true);
        setWaOfflineReason(msg);
      }
      setWaState((prev) => ({
        ...prev,
        status: 'error',
        qrDataUrl: null,
        lastError: msg,
      }));
    } finally {
      setWaLoading(false);
    }
  }

  async function handleRequestPairingCode(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    setWaLoading(true);
    try {
      const token = await user.getIdToken();
      const resp = await fetchWithTimeout('/api/whatsapp/pairing-code', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Firebase-Token': token,
        },
        body: JSON.stringify({ phone: pairingPhone }),
      });
      const data = await parseApiJson<WhatsAppState>(resp);
      waConsecutiveFailuresRef.current = 0;
      setWaServerOffline(false);
      setWaOfflineReason('');
      if (resp.ok) {
        setWaState(data);
      } else {
        setWaState((prev) => ({
          ...prev,
          status: 'error',
          lastError: data.error || 'Falha ao gerar código de pareamento.',
        }));
      }
    } catch (err) {
      const msg = formatWaFetchError(err, 'Erro ao solicitar código de pareamento.');
      if (isConnectivityError(err)) {
        setWaServerOffline(true);
        setWaOfflineReason(msg);
      }
      setWaState((prev) => ({
        ...prev,
        status: 'error',
        lastError: msg,
      }));
    } finally {
      setWaLoading(false);
    }
  }

  async function handleDisconnectWhatsApp() {
    if (!user) return;
    setWaLoading(true);
    try {
      const token = await user.getIdToken();
      const resp = await fetchWithTimeout('/api/whatsapp/disconnect', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Firebase-Token': token,
        },
      });
      const data = await parseApiJson<WhatsAppState>(resp);
      waConsecutiveFailuresRef.current = 0;
      setWaServerOffline(false);
      setWaOfflineReason('');
      if (resp.ok) {
        setWaState(data);
      }
    } catch (err) {
      const msg = formatWaFetchError(err, 'Erro ao desconectar WhatsApp.');
      if (isConnectivityError(err)) {
        setWaServerOffline(true);
        setWaOfflineReason(msg);
      }
      setWaState((prev) => ({
        ...prev,
        status: 'error',
        lastError: msg,
      }));
    } finally {
      setWaLoading(false);
    }
  }

  async function handleSendTestWhatsApp(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    setTestStatusMsg('Enviando mensagem de teste...');
    try {
      const token = await user.getIdToken();
      const resp = await fetchWithTimeout('/api/whatsapp/send-test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Firebase-Token': token,
        },
        body: JSON.stringify({ phone: testPhone }),
      });
      const data = await parseApiJson<{ ok?: boolean }>(resp);
      waConsecutiveFailuresRef.current = 0;
      setWaServerOffline(false);
      setWaOfflineReason('');
      if (resp.ok && data.ok) {
        setTestStatusMsg('Mensagem de teste enviada com sucesso!');
      } else {
        setTestStatusMsg(data.error || 'Não foi possível enviar.');
      }
    } catch (err) {
      const msg = formatWaFetchError(err, 'Erro de comunicação com o servidor WhatsApp.');
      if (isConnectivityError(err)) {
        setWaServerOffline(true);
        setWaOfflineReason(msg);
      }
      setTestStatusMsg(msg);
    }
  }

  async function updateOrderStatus(
    order: OrderRecord,
    newStatus: OrderStatus,
    notifyWhatsapp = true
  ) {
    if (!user) return;
    setBusyOrderId(order.id);
    setOrderNotice(null);

    const chosenEta = etaSelection[order.id] || order.estimatedMinutes || '25–35 min';
    const orderRef = doc(db, 'orders', order.id);

    try {
      await updateDoc(orderRef, {
        status: newStatus,
        estimatedMinutes: chosenEta,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      setBusyOrderId(null);
      handleFirestoreError(error, OperationType.UPDATE, `orders/${order.id}`);
      return;
    }

    const phoneDigits = order.customerWhatsapp.replace(/\D/g, '');
    if (notifyWhatsapp && phoneDigits.length < 10) {
      setOrderNotice({
        type: 'success',
        text: `Pedido #${order.orderNumber} atualizado para "${ORDER_STATUS_LABELS[newStatus]}". Como o cliente iniciou o atendimento direto no WhatsApp da loja, continue a conversa por lá.`,
      });
      setBusyOrderId(null);
      return;
    }

    if (notifyWhatsapp && phoneDigits.length >= 10) {
      try {
        const token = await user.getIdToken();
        const isAcceptance = newStatus === 'accepted';
        const fullAddress = [
          `${order.addressStreet}, ${order.addressNumber}`,
          order.addressComplement,
          order.addressNeighborhood,
          order.addressCep,
        ]
          .filter(Boolean)
          .join(' — ');

        const endpoint = isAcceptance
          ? '/api/whatsapp/send-receipt'
          : '/api/whatsapp/send-status';
        const payload = isAcceptance
          ? {
              phone: order.customerWhatsapp,
              orderNumber: order.orderNumber,
              customerName: order.customerName || 'Cliente',
              items: order.items,
              subtotal: order.subtotal,
              deliveryFee: order.deliveryFee,
              total: order.total,
              paymentMethod: order.paymentMethod,
              changeFor: order.changeFor,
              address: fullAddress,
              recognizedZone: order.recognizedZone,
              estimatedMinutes: chosenEta,
              locationCoords: order.locationCoords || '',
              locationUrl: order.locationUrl || '',
            }
          : {
              phone: order.customerWhatsapp,
              orderNumber: order.orderNumber,
              customerName: order.customerName || 'Cliente',
              status: newStatus,
              estimatedMinutes: chosenEta,
              total: order.total,
              paymentMethod: order.paymentMethod,
            };

        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            'X-Firebase-Token': token,
          },
          body: JSON.stringify(payload),
        });

        const result = await parseApiJson<{
          ok?: boolean;
          fallbackMessage?: string;
        }>(resp);

        if (resp.ok && result.ok) {
          if (isAcceptance && !order.whatsappSent) {
            await updateDoc(orderRef, {
              whatsappSent: true,
              updatedAt: serverTimestamp(),
            });
          }

          setOrderNotice({
            type: 'success',
            text: `Pedido #${order.orderNumber} (${ORDER_STATUS_LABELS[newStatus]}) notificado com sucesso no WhatsApp de ${order.customerName || 'Cliente'}!`,
          });
        } else {
          const waPhone = phoneDigits.startsWith('55') ? phoneDigits : `55${phoneDigits}`;
          const encoded = encodeURIComponent(result.fallbackMessage || '');
          setOrderNotice({
            type: 'warning',
            text: `Pedido #${order.orderNumber} atualizado! WhatsApp QR não conectado (${result.error || 'desconectado'}). Conecte na aba WhatsApp QR ou envie manualmente:`,
            waFallbackUrl: `https://wa.me/${waPhone}?text=${encoded}`,
          });
        }
      } catch {
        setOrderNotice({
          type: 'warning',
          text: `Pedido #${order.orderNumber} atualizado, mas houve falha ao acionar o serviço WhatsApp.`,
        });
      }
    }

    setBusyOrderId(null);
  }

  function slugifyGroupName(name: string): string {
    const clean = normalizeText(name)
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 50);
    return clean.length >= 2 ? clean : `grupo_${Date.now()}`;
  }

  async function adminApiRequest(
    path: string,
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    body?: Record<string, unknown>
  ) {
    if (!user) {
      throw new Error('Faça login como gerente primeiro.');
    }
    const token = await user.getIdToken();
    const resp = await fetch(path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Firebase-Token': token,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = (await resp.json()) as {
      error?: string;
      products?: Product[];
      productGroups?: ProductGroup[];
      deliveryZones?: DeliveryZone[];
      settings?: StoreSettings;
    };
    if (!resp.ok) {
      throw new Error(data.error || 'Erro ao salvar dados no servidor.');
    }
    onCatalogUpdated?.(data);
    return data;
  }

  async function createProductGroupByName(rawName: string): Promise<string | null> {
    const cleanName = rawName.trim().slice(0, 60);
    if (cleanName.length < 2) return null;

    setSavingGroup(true);
    try {
      if (editingGroup) {
        await adminApiRequest('/api/admin/product-groups', 'POST', {
          id: editingGroup.id,
          name: cleanName,
          slug: editingGroup.slug,
          sortOrder: editingGroup.sortOrder,
          active: true,
        });
        setCatalogNotice(`Grupo "${cleanName}" atualizado!`);
        setEditingGroup(null);
        setGroupNameInput('');
        setShowGroupBar(false);
        return editingGroup.slug;
      }

      const saved = await adminApiRequest('/api/admin/product-groups', 'POST', {
        name: cleanName,
      });
      const created = saved.productGroups?.find((g) => g.name === cleanName);
      setCatalogNotice(`Grupo "${cleanName}" criado!`);
      setGroupNameInput('');
      setShowGroupBar(false);
      return created?.slug || slugifyGroupName(cleanName);
    } catch (error) {
      setCatalogNotice(
        error instanceof Error ? error.message : 'Erro ao salvar grupo.'
      );
      return null;
    } finally {
      setSavingGroup(false);
    }
  }

  async function handleSaveGroupForm(e: React.FormEvent) {
    e.preventDefault();
    await createProductGroupByName(groupNameInput);
  }

  async function handleDeleteGroup(group: ProductGroup) {
    try {
      await adminApiRequest(
        `/api/admin/product-groups/${encodeURIComponent(group.id)}`,
        'DELETE'
      );
      if (selectedGroupFilter === group.slug) {
        setSelectedGroupFilter('all');
      }
      setCatalogNotice(`Grupo "${group.name}" removido.`);
    } catch (error) {
      setCatalogNotice(
        error instanceof Error ? error.message : 'Erro ao remover grupo.'
      );
    }
  }

  function openNewProductModal() {
    setEditingProduct(null);
    setProdName('');
    setProdDesc('');
    setProdCat(
      selectedGroupFilter !== 'all' &&
        selectedGroupFilter !== 'promo' &&
        selectedGroupFilter !== 'out'
        ? selectedGroupFilter
        : productGroups[0]?.slug || 'classicos'
    );
    setProdOriginalPrice('');
    setProdPrice('');
    setProdImageUrl(PRODUCT_IMAGES.eskimoChocolate);
    setProdImagePreviewError(false);
    setProdFeatured(false);
    setProdPromo(false);
    setProdInStock(true);
    setInlineModalGroupOpen(false);
    setInlineModalGroupName('');
    setShowProductForm(true);
  }

  function openEditProductModal(product: Product) {
    setEditingProduct(product);
    setProdName(product.name);
    setProdDesc(product.description);
    setProdCat(product.category);
    setProdOriginalPrice(String(product.originalPrice));
    setProdPrice(String(product.price));
    setProdImageUrl(product.imageUrl);
    setProdImagePreviewError(false);
    setProdFeatured(product.isFeatured);
    setProdPromo(product.isPromo);
    setProdInStock(product.inStock);
    setInlineModalGroupOpen(false);
    setInlineModalGroupName('');
    setShowProductForm(true);
  }

  async function handleSaveProduct(e: React.FormEvent) {
    e.preventDefault();
    const priceNum = Math.max(0, Number(prodPrice.replace(',', '.')) || 0);
    const origNumRaw = prodOriginalPrice
      ? Math.max(0, Number(prodOriginalPrice.replace(',', '.')) || 0)
      : priceNum;
    const origNum = origNumRaw >= priceNum ? origNumRaw : priceNum;
    const discountPct =
      origNum > priceNum
        ? Math.min(95, Math.round(((origNum - priceNum) / origNum) * 100))
        : 0;

    setSavingProduct(true);
    try {
      await adminApiRequest('/api/admin/products', 'POST', {
        id: editingProduct?.id,
        name: prodName.trim().slice(0, 100),
        description: prodDesc.trim().slice(0, 400),
        category: prodCat,
        price: Number(priceNum.toFixed(2)),
        originalPrice: Number(origNum.toFixed(2)),
        discountPercent: discountPct,
        imageUrl: prodImageUrl.trim().slice(0, 1200) || PRODUCT_IMAGES.eskimoChocolate,
        isFeatured: prodFeatured,
        isPromo: prodPromo || discountPct > 0,
        inStock: prodInStock,
      });
      setCatalogNotice(`Produto "${prodName.trim()}" salvo!`);
      setShowProductForm(false);
    } catch (error) {
      setCatalogNotice(
        error instanceof Error ? error.message : 'Erro ao salvar produto.'
      );
    } finally {
      setSavingProduct(false);
    }
  }

  async function persistQuickProductUpdate(
    prod: Product,
    updates: Partial<
      Pick<
        Product,
        'price' | 'originalPrice' | 'discountPercent' | 'isFeatured' | 'isPromo' | 'inStock'
      >
    >
  ) {
    setSavingInlineId(prod.id);
    const nextPrice = updates.price ?? prod.price;
    const nextOrigRaw = updates.originalPrice ?? prod.originalPrice;
    const nextOrig = nextOrigRaw >= nextPrice ? nextOrigRaw : nextPrice;
    const nextDiscount =
      nextOrig > nextPrice
        ? Math.min(95, Math.round(((nextOrig - nextPrice) / nextOrig) * 100))
        : 0;

    try {
      await adminApiRequest(
        `/api/admin/products/${encodeURIComponent(prod.id)}`,
        'PATCH',
        {
          price: Number(nextPrice.toFixed(2)),
          originalPrice: Number(nextOrig.toFixed(2)),
          discountPercent: updates.discountPercent ?? nextDiscount,
          isFeatured: updates.isFeatured ?? prod.isFeatured,
          isPromo:
            updates.isPromo !== undefined
              ? updates.isPromo
              : prod.isPromo || nextDiscount > 0,
          inStock: updates.inStock ?? prod.inStock,
        }
      );
      setInlinePriceDrafts((prev) => {
        const copy = { ...prev };
        delete copy[prod.id];
        return copy;
      });
    } catch (error) {
      setCatalogNotice(
        error instanceof Error ? error.message : 'Erro ao atualizar produto.'
      );
    } finally {
      setSavingInlineId(null);
    }
  }

  async function handleSaveInlinePrices(prod: Product) {
    const draft = inlinePriceDrafts[prod.id];
    if (!draft) return;
    const priceNum = Math.max(0, Number(draft.price.replace(',', '.')) || 0);
    const origNumRaw = draft.originalPrice.trim()
      ? Math.max(0, Number(draft.originalPrice.replace(',', '.')) || 0)
      : priceNum;
    const origNum = origNumRaw >= priceNum ? origNumRaw : priceNum;
    await persistQuickProductUpdate(prod, {
      price: priceNum,
      originalPrice: origNum,
    });
    setCatalogNotice(`Preço de "${prod.name}" atualizado!`);
  }

  async function handleDeleteProduct(productId: string) {
    try {
      await adminApiRequest(
        `/api/admin/products/${encodeURIComponent(productId)}`,
        'DELETE'
      );
      setCatalogNotice('Produto removido.');
    } catch (error) {
      setCatalogNotice(
        error instanceof Error ? error.message : 'Erro ao remover produto.'
      );
    }
  }

  async function handleImportDefaultCatalog() {
    try {
      await adminApiRequest('/api/admin/catalog/import-defaults', 'POST');
      setCatalogNotice('Catálogo e grupos iniciais restaurados!');
    } catch (error) {
      setCatalogNotice(
        error instanceof Error ? error.message : 'Erro ao restaurar catálogo.'
      );
    }
  }

  async function handleImportDefaultZones() {
    try {
      await adminApiRequest('/api/admin/delivery-zones/import-defaults', 'POST');
      setDeliveryNotice('Raios padrão (1 km R$ 5 / 3 km R$ 7 / 5 km R$ 10) restaurados!');
    } catch (error) {
      setDeliveryNotice(
        error instanceof Error ? error.message : 'Erro ao restaurar raios.'
      );
    }
  }

  async function handleUseStoreGps() {
    if (!navigator.geolocation) {
      setStoreLocationNote('Geolocalização não disponível neste navegador.');
      return;
    }
    setLocatingStore(true);
    setStoreLocationNote('Capturando localização atual da loja...');
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords;
        setStoreLatInput(latitude);
        setStoreLngInput(longitude);
        const rev = await reverseGeocodeCoords(latitude, longitude);
        const addrLabel = rev
          ? [rev.street, rev.number, rev.neighborhood, rev.cep]
              .filter(Boolean)
              .join(', ')
          : `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
        setStoreAddressInput(addrLabel.slice(0, 200));
        setStoreLocationNote(
          'Localização da loja marcada no mapa! Clique em "Salvar Localização da Loja e Regras".'
        );
        setLocatingStore(false);
      },
      () => {
        setLocatingStore(false);
        setStoreLocationNote(
          'Não foi possível obter o GPS. Digite o endereço/CEP abaixo ou clique direto no mapa.'
        );
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  async function handleSearchStoreAddress(e: React.FormEvent) {
    e.preventDefault();
    const raw = storeSearchQuery.trim();
    if (!raw) return;
    setLocatingStore(true);
    setStoreLocationNote('Localizando endereço da loja no mapa...');

    const digits = raw.replace(/\D/g, '');
    let geo: { lat: number; lng: number; displayName: string } | null = null;
    if (digits.length === 8) {
      const via = await lookupCep(digits);
      if (via) {
        geo = await forwardGeocodeAddress({
          street: via.logradouro,
          neighborhood: via.bairro,
          city: via.localidade,
          state: via.uf,
          cep: digits,
        });
      }
    }
    if (!geo) {
      geo = await forwardGeocodeAddress({ query: `${raw}, Brasil` });
    }

    if (geo) {
      setStoreLatInput(geo.lat);
      setStoreLngInput(geo.lng);
      setStoreAddressInput(raw.slice(0, 200));
      setStoreLocationNote(
        'Ponto da loja encontrado! Você pode arrastar o marcador vermelho para ajustar e depois salvar.'
      );
    } else {
      setStoreLocationNote(
        'Endereço não encontrado automaticamente. Clique direto no mapa para posicionar a loja.'
      );
    }
    setLocatingStore(false);
  }

  async function handleMapStoreMove(lat: number, lng: number) {
    setStoreLatInput(lat);
    setStoreLngInput(lng);
    setStoreLocationNote('Ponto da loja ajustado! Clique em "Salvar Localização e Gasolina" para gravar.');
    const rev = await reverseGeocodeCoords(lat, lng);
    if (rev) {
      const addrLabel = [rev.street, rev.number, rev.neighborhood, rev.cep]
        .filter(Boolean)
        .join(', ');
      if (addrLabel) {
        setStoreAddressInput(addrLabel.slice(0, 200));
      }
    }
  }

  function resetRadiusForm() {
    setEditingZoneId(null);
    setZoneName('');
    const nextKm =
      zones.reduce((max, z) => Math.max(max, z.maxKm || 0), 0) + 2 || 1;
    setRadiusKmInput(String(nextKm));
    setZoneFee(String((5 + nextKm).toFixed(2)));
    setZoneMinutes(String(Math.min(90, 15 + nextKm * 5)));
    setZoneColor(
      RADIUS_COLOR_PALETTE[zones.length % RADIUS_COLOR_PALETTE.length]
    );
    setZoneNeighborhoods('');
    setZoneCeps('');
  }

  function startEditRadius(zone: DeliveryZone) {
    setEditingZoneId(zone.id);
    setZoneName(zone.name);
    setRadiusKmInput(String(zone.maxKm ?? 1));
    setZoneFee(String(zone.fee.toFixed(2)));
    setZoneMinutes(String(zone.estimatedMinutes));
    setZoneColor(zone.color || RADIUS_COLOR_PALETTE[0]);
    setZoneNeighborhoods(zone.neighborhoods.join(', '));
    setZoneCeps(zone.cepPrefixes.join(', '));
  }

  async function handleSaveZone(e: React.FormEvent) {
    e.preventDefault();
    setSavingZone(true);
    setDeliveryNotice('');

    const kmNum = Math.max(0.2, Math.min(200, Number(radiusKmInput.replace(',', '.')) || 1));
    const feeNum = Math.max(0, Number(zoneFee.replace(',', '.')) || 0);
    const minNum = Math.max(5, Math.min(180, Number(zoneMinutes) || 25));
    const autoName = `${zones.length + 1}º Raio — até ${kmNum} km`;
    const finalName = (zoneName.trim() || autoName).slice(0, 80);

    const neighborhoods = zoneNeighborhoods
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 25);
    const cepPrefixes = zoneCeps
      .split(',')
      .map((s) => s.replace(/\D/g, '').trim())
      .filter(Boolean)
      .slice(0, 15);

    try {
      await adminApiRequest('/api/admin/delivery-zones', 'POST', {
        id: editingZoneId || undefined,
        name: finalName,
        neighborhoods,
        cepPrefixes,
        maxKm: Number(kmNum.toFixed(2)),
        color: zoneColor.slice(0, 20),
        fee: Number(feeNum.toFixed(2)),
        estimatedMinutes: minNum,
        active: true,
      });
      setDeliveryNotice(
        editingZoneId
          ? `Raio "${finalName}" atualizado no mapa!`
          : `Raio "${finalName}" adicionado ao mapa!`
      );
      resetRadiusForm();
    } catch (error) {
      setDeliveryNotice(
        error instanceof Error ? error.message : 'Erro ao salvar raio.'
      );
    } finally {
      setSavingZone(false);
    }
  }

  async function handleToggleZoneActive(zone: DeliveryZone) {
    try {
      await adminApiRequest(
        `/api/admin/delivery-zones/${encodeURIComponent(zone.id)}`,
        'PATCH',
        { active: !zone.active }
      );
    } catch (error) {
      setDeliveryNotice(
        error instanceof Error ? error.message : 'Erro ao alterar raio.'
      );
    }
  }

  async function handleDeleteZone(zoneId: string) {
    try {
      await adminApiRequest(
        `/api/admin/delivery-zones/${encodeURIComponent(zoneId)}`,
        'DELETE'
      );
      if (editingZoneId === zoneId) {
        resetRadiusForm();
      }
      setDeliveryNotice('Raio removido do mapa.');
    } catch (error) {
      setDeliveryNotice(
        error instanceof Error ? error.message : 'Erro ao remover raio.'
      );
    }
  }

  function buildSettingsPayload(overrides?: { manualClosed?: boolean }) {
    const fuelNum = Math.max(
      0,
      Math.min(100, Number(fuelPriceInput.replace(',', '.')) || 0)
    );
    const kmLNum = Math.max(
      0,
      Math.min(200, Number(kmPerLiterInput.replace(',', '.')) || 0)
    );
    const cleanOpen = /^([01]\d|2[0-3]):[0-5]\d$/.test(openingTimeInput.trim())
      ? openingTimeInput.trim()
      : '09:00';
    const cleanClose = /^([01]\d|2[0-3]):[0-5]\d$/.test(closingTimeInput.trim())
      ? closingTimeInput.trim()
      : '22:00';

    const freeNbList = freeNeighborhoodsInput
      .split(/[,;\n]/)
      .map((s) => s.trim().slice(0, 80))
      .filter((s) => s.length >= 2)
      .slice(0, 25);

    const minQtyNum = Math.max(
      0,
      Math.min(1000, Math.floor(Number(freeMinQtyInput.replace(',', '.')) || 0))
    );

    return {
      storeName: DEFAULT_STORE_SETTINGS.storeName,
      storeWhatsapp: storeWhatsappInput.trim().slice(0, 25),
      freeDeliveryThreshold: Math.max(
        0,
        Number(freeThresholdInput.replace(',', '.')) || 0
      ),
      freeDeliveryMinQty: minQtyNum,
      freeDeliveryNeighborhoods: freeNbList,
      defaultDeliveryFee: Math.max(0, Number(defaultFeeInput.replace(',', '.')) || 0),
      defaultEstimatedMinutes: defaultEtaInput.trim().slice(0, 30) || '30–45 min',
      storeLat: storeLatInput,
      storeLng: storeLngInput,
      storeAddress: storeAddressInput.trim().slice(0, 200),
      fuelPricePerLiter: Number(fuelNum.toFixed(2)),
      kmPerLiter: Number(kmLNum.toFixed(2)),
      openingTime: cleanOpen,
      closingTime: cleanClose,
      scheduleEnabled: Boolean(scheduleEnabledInput),
      manualClosed:
        overrides?.manualClosed !== undefined
          ? overrides.manualClosed
          : Boolean(manualClosedInput),
      closedMessage: closedMessageInput.trim().slice(0, 160),
    };
  }

  async function handleSaveSettings(e?: React.FormEvent) {
    if (e) e.preventDefault();
    setSavingSettings(true);
    setDeliveryNotice('');
    setHoursNotice('');

    try {
      await adminApiRequest('/api/admin/settings', 'PUT', buildSettingsPayload());
      setDeliveryNotice('Localização da loja, cálculo da gasolina e regras salvos!');
      setHoursNotice('Horário de funcionamento e status da loja salvos!');
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : 'Erro ao salvar configurações.';
      setDeliveryNotice(msg);
      setHoursNotice(msg);
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleToggleManualClosed() {
    const nextClosed = !manualClosedInput;
    setTogglingStoreOpen(true);
    setHoursNotice('');
    setManualClosedInput(nextClosed);

    try {
      await adminApiRequest(
        '/api/admin/settings',
        'PUT',
        buildSettingsPayload({ manualClosed: nextClosed })
      );
      setOrderNotice({
        type: nextClosed ? 'warning' : 'success',
        text: nextClosed
          ? 'Loja fechada manualmente! O site continua no ar, mas os clientes veem que a loja está fechada.'
          : 'Loja reaberta! Clientes podem fazer pedidos normalmente dentro do horário configurado.',
      });
      setHoursNotice(
        nextClosed
          ? 'Loja fechada manualmente com sucesso.'
          : 'Loja reaberta para atendimento!'
      );
    } catch (error) {
      setManualClosedInput(!nextClosed);
      setHoursNotice(
        error instanceof Error ? error.message : 'Erro ao alterar status da loja.'
      );
    } finally {
      setTogglingStoreOpen(false);
    }
  }

  async function handleDeleteOrderNow(order: OrderRecord) {
    setBusyOrderId(order.id);
    try {
      await deleteDoc(doc(db, 'orders', order.id));
      setOrderNotice({
        type: 'success',
        text: `Pedido #${order.orderNumber} apagado do Firebase.`,
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `orders/${order.id}`);
    } finally {
      setBusyOrderId(null);
    }
  }

  const active24hOrders = useMemo(
    () =>
      orders.filter(
        (o) => nowMs - getOrderCreatedAtMs(o, nowMs) < ORDER_TTL_MS
      ),
    [orders, nowMs]
  );

  const filteredOrders = useMemo(() => {
    if (ordersFilter === 'all') return active24hOrders;
    return active24hOrders.filter((o) => o.status === ordersFilter);
  }, [active24hOrders, ordersFilter]);

  const pendingCount = useMemo(
    () => active24hOrders.filter((o) => o.status === 'pending').length,
    [active24hOrders]
  );

  const activeDeliveryCount = useMemo(
    () =>
      active24hOrders.filter(
        (o) => o.status === 'accepted' || o.status === 'out_for_delivery'
      ).length,
    [active24hOrders]
  );

  const deliveredCount = useMemo(
    () => active24hOrders.filter((o) => o.status === 'delivered').length,
    [active24hOrders]
  );

  const totalRevenue = useMemo(
    () =>
      active24hOrders
        .filter((o) => o.status !== 'cancelled')
        .reduce((sum, o) => sum + o.total, 0),
    [active24hOrders]
  );

  const liveStoreStatus = useMemo(
    () => getStoreOpenStatus(settings, new Date(nowMs)),
    [settings, nowMs]
  );

  // Unlock browser AudioContext on first manager interaction so order chimes always ring
  useEffect(() => {
    if (!isAdminVerified || typeof window === 'undefined') return;
    const unlock = () => {
      if (soundEnabledRef.current) {
        getOrCreateOrderAudioCtx();
      }
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, [isAdminVerified]);

  // Repeat alert chime every 15s and highlight browser tab while pending orders await acceptance
  useEffect(() => {
    if (!isAdminVerified || typeof document === 'undefined') return;
    const baseTitle = 'EskimóFood — Delivery de Sorvetes Eskimó';
    document.title =
      pendingCount > 0
        ? `(${pendingCount} ${pendingCount === 1 ? 'NOVO' : 'NOVOS'}) EskimóFood — Gerente`
        : baseTitle;

    if (pendingCount === 0 || !soundEnabled) {
      return () => {
        document.title = baseTitle;
      };
    }

    const timer = setInterval(() => {
      playNewOrderChime();
    }, 15000);

    return () => {
      clearInterval(timer);
      document.title = baseTitle;
    };
  }, [isAdminVerified, pendingCount, soundEnabled]);

  // Unauthenticated or Non-Admin Gate
  if (!authReady || checkingAdmin) {
    return (
      <div className="max-w-md mx-auto my-20 p-8 bg-white border border-neutral-200 rounded-2xl text-center">
        <p className="text-sm text-neutral-600">Verificando acesso do gerente...</p>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="max-w-md mx-auto my-12 px-4">
        <div className="p-6 sm:p-8 bg-white border border-neutral-200 rounded-3xl shadow-sm space-y-5">
          <div className="text-center space-y-2">
            <img
              src={BRAND_ASSETS.logo}
              alt="Eskimó Sorvetes"
              className="h-12 w-auto mx-auto object-contain"
            />
            <h2 className="font-display text-xl font-extrabold text-neutral-900">
              Central do Gerente · EskimóFood
            </h2>
            <p className="text-sm text-neutral-600 leading-relaxed">
              {authMode === 'login'
                ? 'Entre somente com seu e-mail autorizado e senha para acessar de qualquer domínio ou computador.'
                : authMode === 'register'
                  ? 'Cadastre seu e-mail autorizado com uma senha de acesso.'
                  : 'Receba no seu e-mail o link para criar ou redefinir sua senha.'}
            </p>
          </div>

          <div className="grid grid-cols-3 gap-1 bg-neutral-100 p-1 rounded-xl text-xs font-bold">
            <button
              type="button"
              onClick={() => {
                setAuthMode('login');
                setAuthError('');
                setAuthSuccess('');
              }}
              className={`min-h-[38px] rounded-lg transition-colors cursor-pointer ${
                authMode === 'login'
                  ? 'bg-white text-red-600 shadow-xs'
                  : 'text-neutral-600 hover:text-neutral-900'
              }`}
            >
              Entrar
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode('register');
                setAuthError('');
                setAuthSuccess('');
              }}
              className={`min-h-[38px] rounded-lg transition-colors cursor-pointer ${
                authMode === 'register'
                  ? 'bg-white text-red-600 shadow-xs'
                  : 'text-neutral-600 hover:text-neutral-900'
              }`}
            >
              1º Acesso
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode('reset');
                setAuthError('');
                setAuthSuccess('');
              }}
              className={`min-h-[38px] rounded-lg transition-colors cursor-pointer ${
                authMode === 'reset'
                  ? 'bg-white text-red-600 shadow-xs'
                  : 'text-neutral-600 hover:text-neutral-900'
              }`}
            >
              Definir Senha
            </button>
          </div>

          {authError && (
            <p className="text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-xl p-3 leading-relaxed">
              {authError}
            </p>
          )}

          {authSuccess && (
            <p className="text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-3 leading-relaxed">
              {authSuccess}
            </p>
          )}

          <form onSubmit={handleEmailAuthSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-bold text-neutral-700 mb-1.5">
                E-mail do gerente
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  placeholder="leandguitar22@gmail.com"
                  className="w-full min-h-[46px] pl-10 pr-4 py-2.5 text-base sm:text-sm border border-neutral-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-600"
                />
              </div>
            </div>

            {authMode !== 'reset' && (
              <div>
                <label className="block text-xs font-bold text-neutral-700 mb-1.5">
                  Senha
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    autoComplete={
                      authMode === 'login' ? 'current-password' : 'new-password'
                    }
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="Mínimo 6 caracteres"
                    className="w-full min-h-[46px] pl-10 pr-11 py-2.5 text-base sm:text-sm border border-neutral-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-600"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-9 h-9 flex items-center justify-center text-neutral-500 hover:text-neutral-800 cursor-pointer"
                  >
                    {showPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={authSubmitting}
              className="w-full min-h-[48px] py-3 px-4 bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white font-display font-extrabold text-sm rounded-xl transition-colors cursor-pointer"
            >
              {authSubmitting
                ? 'Aguarde...'
                : authMode === 'login'
                  ? 'Entrar com E-mail'
                  : authMode === 'register'
                    ? 'Criar Conta por E-mail'
                    : 'Enviar Link para Definir Senha'}
            </button>
          </form>

          <button
            type="button"
            onClick={onExitManager}
            className="w-full min-h-[40px] py-2 px-4 text-sm font-medium text-neutral-600 hover:text-neutral-900 cursor-pointer"
          >
            Voltar para a vitrine
          </button>
        </div>
      </div>
    );
  }

  if (!user.emailVerified) {
    return (
      <div className="max-w-md mx-auto my-12 px-4">
        <div className="p-6 sm:p-8 bg-white border border-neutral-200 rounded-3xl shadow-sm text-center space-y-4">
          <div className="w-12 h-12 mx-auto rounded-2xl bg-yellow-100 text-red-700 flex items-center justify-center">
            <Mail className="w-6 h-6" />
          </div>
          <h2 className="font-display text-lg font-extrabold text-neutral-900">
            Confirme seu e-mail para liberar o acesso
          </h2>
          <p className="text-sm text-neutral-600 leading-relaxed">
            Enviamos um link de verificação para <strong>{user.email}</strong>. Abra seu e-mail, clique no link e depois toque no botão abaixo.
          </p>
          {authError && (
            <p className="text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-xl p-3">
              {authError}
            </p>
          )}
          {authSuccess && (
            <p className="text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-3">
              {authSuccess}
            </p>
          )}
          <div className="flex flex-col gap-2.5 pt-1">
            <button
              type="button"
              disabled={authSubmitting}
              onClick={handleRefreshVerification}
              className="w-full min-h-[46px] px-4 py-2.5 bg-red-600 hover:bg-red-700 text-white font-display font-bold text-sm rounded-xl cursor-pointer"
            >
              {authSubmitting ? 'Verificando...' : 'Já confirmei meu e-mail — Entrar'}
            </button>
            <button
              type="button"
              disabled={authSubmitting}
              onClick={handleResendVerification}
              className="w-full min-h-[42px] px-4 py-2 border border-neutral-300 hover:bg-neutral-50 text-neutral-800 text-xs font-bold rounded-xl cursor-pointer"
            >
              Reenviar link de confirmação
            </button>
            <button
              type="button"
              onClick={() => signOut(auth)}
              className="w-full py-2 text-xs font-semibold text-neutral-500 hover:text-neutral-900 cursor-pointer"
            >
              Trocar e-mail
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!isAdminVerified) {
    return (
      <div className="max-w-md mx-auto my-16 p-8 bg-white border border-neutral-200 rounded-2xl text-center space-y-4">
        <h2 className="font-display text-lg font-bold text-neutral-900">
          Acesso não autorizado
        </h2>
        <p className="text-sm text-neutral-600">
          A conta <strong>{user.email}</strong> não possui permissão de gerência na EskimóFood.
        </p>
        <div className="flex justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => signOut(auth)}
            className="px-4 py-2 text-xs font-semibold bg-neutral-900 text-white rounded-lg cursor-pointer"
          >
            Trocar conta
          </button>
          <button
            type="button"
            onClick={onExitManager}
            className="px-4 py-2 text-xs font-semibold border border-neutral-200 rounded-lg cursor-pointer"
          >
            Ir para a vitrine
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-neutral-100">
      {/* Desktop Top Admin Bar */}
      <header className="bg-white border-b border-neutral-200 sticky top-0 z-30">
        <div className="max-w-[1440px] mx-auto px-6 h-16 flex items-center justify-between gap-6">
          <div className="flex items-center gap-3 whitespace-nowrap shrink-0">
            <img
              src={BRAND_ASSETS.logo}
              alt="Eskimó Sorvetes"
              className="h-9 w-auto object-contain"
            />
            <div className="flex items-baseline gap-2">
              <span className="font-display text-lg font-extrabold text-neutral-900">
                EskimóFood
              </span>
              <span className="text-xs font-semibold text-neutral-500">
                Central do Gerente
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 text-xs">
            <button
              type="button"
              disabled={togglingStoreOpen}
              onClick={handleToggleManualClosed}
              className={`inline-flex items-center gap-1.5 px-3 py-2 font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap border ${
                manualClosedInput
                  ? 'bg-green-600 hover:bg-green-700 border-green-700 text-white'
                  : liveStoreStatus.isOpen
                    ? 'bg-red-50 hover:bg-red-100 border-red-200 text-red-700'
                    : 'bg-amber-50 hover:bg-amber-100 border-amber-200 text-amber-800'
              }`}
              title={
                manualClosedInput
                  ? 'Clique para reabrir a loja para pedidos'
                  : 'Clique para fechar a loja temporariamente agora'
              }
            >
              {manualClosedInput ? (
                <>
                  <Unlock className="w-3.5 h-3.5" />
                  {togglingStoreOpen ? 'Reabrindo...' : 'Reabrir Loja'}
                </>
              ) : (
                <>
                  <Lock className="w-3.5 h-3.5" />
                  {togglingStoreOpen ? 'Fechando...' : 'Dar uma Fechada'}
                </>
              )}
            </button>
            <span className="hidden lg:inline text-neutral-600">
              WhatsApp API:{' '}
              <strong
                className={
                  waState.status === 'connected' ? 'text-green-700' : 'text-amber-700'
                }
              >
                {waState.status === 'connected'
                  ? `Conectado${waState.phoneNumber ? ` (+${waState.phoneNumber})` : ''}`
                  : 'Desconectado'}
              </strong>
            </span>
            <span className="hidden xl:inline text-neutral-500">{user.email}</span>
            <button
              type="button"
              onClick={onExitManager}
              className="px-3.5 py-2 font-semibold text-neutral-700 bg-neutral-100 hover:bg-neutral-200 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              Ver Loja Celular
            </button>
            <button
              type="button"
              onClick={() => signOut(auth)}
              className="inline-flex items-center gap-1.5 px-3 py-2 font-semibold text-red-700 hover:bg-red-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sair
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-[1440px] w-full mx-auto px-6 py-6 flex-1">
        {/* Desktop KPI Row */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
          <div className="bg-white border border-neutral-200 rounded-xl p-4">
            <p className="text-xs text-neutral-500">Novos Pedidos</p>
            <p className="font-display text-2xl font-extrabold text-red-600 tabular-nums mt-1">
              {pendingCount}
            </p>
          </div>
          <div className="bg-white border border-neutral-200 rounded-xl p-4">
            <p className="text-xs text-neutral-500">Em Preparo / Rota</p>
            <p className="font-display text-2xl font-extrabold text-amber-600 tabular-nums mt-1">
              {activeDeliveryCount}
            </p>
          </div>
          <div className="bg-white border border-neutral-200 rounded-xl p-4">
            <p className="text-xs text-neutral-500">Pedidos Entregues</p>
            <p className="font-display text-2xl font-extrabold text-green-700 tabular-nums mt-1">
              {deliveredCount}
            </p>
          </div>
          <div className="bg-white border border-neutral-200 rounded-xl p-4">
            <p className="text-xs text-neutral-500">Volume Total</p>
            <p className="font-display text-2xl font-extrabold text-neutral-900 tabular-nums mt-1">
              {formatBRL(totalRevenue)}
            </p>
          </div>
        </div>

        <div className="flex flex-col lg:flex-row gap-6">
          {/* Desktop Sidebar */}
          <aside className="w-full lg:w-64 shrink-0 space-y-2">
            <nav className="grid grid-cols-2 lg:grid-cols-1 gap-1.5 bg-white border border-neutral-200 rounded-xl p-2">
              {[
                {
                  id: 'orders' as ManagerTab,
                  label:
                    pendingCount > 0
                      ? `Pedidos (${pendingCount} novos)`
                      : 'Pedidos ao Vivo',
                  icon: Package,
                },
                { id: 'products' as ManagerTab, label: 'Produtos & Preços', icon: Edit3 },
                { id: 'zones' as ManagerTab, label: 'Mapa, Raios & Gasolina', icon: Truck },
                {
                  id: 'hours' as ManagerTab,
                  label: liveStoreStatus.isOpen
                    ? 'Horário (Aberta)'
                    : 'Horário (Fechada)',
                  icon: Clock,
                },
                { id: 'whatsapp' as ManagerTab, label: 'WhatsApp QR API', icon: QrCode },
              ].map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveTab(item.id)}
                    className={`flex items-center gap-2.5 px-3.5 py-2.5 rounded-lg text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-red-600 text-white'
                        : 'text-neutral-700 hover:bg-neutral-100'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </nav>

            <div className="hidden lg:block bg-white border border-neutral-200 rounded-xl p-4 text-xs text-neutral-600 space-y-1.5">
              <p className="font-semibold text-neutral-900">Atalho rápido</p>
              <p>
                Acesse direto no computador pelo link <code className="font-mono text-red-600">#gerente</code> ou pressionando <code className="font-mono">Ctrl+Shift+G</code>.
              </p>
            </div>
          </aside>

          {/* Main Desktop Workspace */}
          <div className="flex-1 min-w-0 space-y-6">
          {orderNotice && (
            <div
              className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl border text-sm ${
                orderNotice.type === 'success'
                  ? 'bg-green-50 border-green-200 text-green-900'
                  : 'bg-yellow-50 border-yellow-300 text-neutral-900'
              }`}
            >
              <span>{orderNotice.text}</span>
              <div className="flex items-center gap-2 shrink-0">
                {orderNotice.waFallbackUrl && (
                  <a
                    href={orderNotice.waFallbackUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-green-600 text-white text-xs font-semibold rounded-lg hover:bg-green-700 whitespace-nowrap"
                  >
                    Enviar via WhatsApp Web
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setOrderNotice(null)}
                  className="p-1 text-neutral-500 hover:text-neutral-900 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* TAB 1: ORDERS */}
          {activeTab === 'orders' && (
            <section className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h1 className="font-display text-2xl font-bold text-neutral-900">
                    Pedidos Recebidos (Últimas 24 horas)
                  </h1>
                  <p className="text-sm text-neutral-500">
                    Chegada instantânea em tempo real. Todos os pedidos — aceitos ou não — ficam disponíveis por 24h e são apagados automaticamente do Firebase.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const next = !soundEnabled;
                      setSoundEnabled(next);
                      if (next) {
                        playNewOrderChime();
                      }
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
                      soundEnabled
                        ? 'bg-yellow-50 border-yellow-300 text-red-800 hover:bg-yellow-100'
                        : 'bg-neutral-100 border-neutral-300 text-neutral-600 hover:bg-neutral-200'
                    }`}
                  >
                    {soundEnabled ? (
                      <>
                        <Volume2 className="w-3.5 h-3.5 text-red-600" />
                        Som: Ativo
                      </>
                    ) : (
                      <>
                        <VolumeX className="w-3.5 h-3.5" />
                        Som: Mudo
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setSoundEnabled(true);
                      playNewOrderChime();
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg border border-neutral-300 bg-white hover:bg-neutral-50 text-neutral-800 cursor-pointer whitespace-nowrap"
                  >
                    <BellRing className="w-3.5 h-3.5 text-red-600" />
                    Testar Som
                  </button>

                  <div className="flex flex-wrap gap-1 p-1 bg-neutral-200/70 rounded-lg">
                    {(
                      [
                        ['all', 'Todos'],
                        ['pending', 'Novos'],
                        ['accepted', 'Preparando'],
                        ['out_for_delivery', 'Em Rota'],
                        ['delivered', 'Entregues'],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setOrdersFilter(val)}
                        className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                          ordersFilter === val
                            ? 'bg-white text-neutral-900 shadow-sm'
                            : 'text-neutral-600 hover:text-neutral-900'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {filteredOrders.length === 0 ? (
                <div className="p-12 bg-white border border-neutral-200 rounded-2xl text-center">
                  <Package className="w-8 h-8 text-neutral-400 mx-auto mb-3" />
                  <p className="font-display font-semibold text-neutral-900">
                    Nenhum pedido nas últimas 24 horas neste filtro
                  </p>
                  <p className="text-sm text-neutral-500 mt-1">
                    Novos pedidos enviados pelos clientes aparecem aqui na hora e são removidos automaticamente após 24h.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                  {filteredOrders.map((order) => {
                    const isBusy = busyOrderId === order.id;
                    const selectedEta =
                      etaSelection[order.id] || order.estimatedMinutes || '25–35 min';
                    const createdAtMs = getOrderCreatedAtMs(order, nowMs);
                    const { ageLabel, remainingLabel } = formatOrderAgeAndExpiry(
                      createdAtMs,
                      nowMs
                    );
                    return (
                      <div
                        key={order.id}
                        className="bg-white border border-neutral-200 rounded-2xl p-5 space-y-4"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-neutral-100">
                          <div>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-500">
                              <span className="font-mono font-bold text-sm text-neutral-900 tabular-nums">
                                #{order.orderNumber}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span
                                className={`font-semibold ${
                                  order.status === 'pending'
                                    ? 'text-red-600'
                                    : order.status === 'delivered'
                                      ? 'text-green-700'
                                      : 'text-amber-700'
                                }`}
                              >
                                {ORDER_STATUS_LABELS[order.status]}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-1 text-neutral-500 tabular-nums">
                                <Clock className="w-3 h-3" />
                                {ageLabel} · {remainingLabel}
                              </span>
                              {order.whatsappSent && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="text-green-700 font-medium">
                                    WhatsApp enviado
                                  </span>
                                </>
                              )}
                            </div>
                            <h3 className="font-display text-base font-bold text-neutral-900 mt-1">
                              {order.customerName || 'Cliente via WhatsApp'}
                              {order.customerWhatsapp
                                ? ` · ${order.customerWhatsapp}`
                                : ' · Enviado no WhatsApp da loja'}
                            </h3>
                          </div>

                          <div className="flex items-start gap-2">
                            <div className="text-right">
                              <span className="text-xs text-neutral-500 block">
                                {PAYMENT_LABELS[order.paymentMethod]}
                                {order.paymentMethod === 'dinheiro' && order.changeFor
                                  ? ` (Troco: ${order.changeFor})`
                                  : ''}
                              </span>
                              <span className="font-display text-lg font-bold text-red-600 tabular-nums">
                                {formatBRL(order.total)}
                              </span>
                            </div>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleDeleteOrderNow(order)}
                              title="Apagar pedido do Firebase agora"
                              aria-label={`Apagar pedido #${order.orderNumber}`}
                              className="p-1.5 text-neutral-400 hover:text-red-600 rounded-lg hover:bg-neutral-100 cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                          <div className="space-y-1">
                            <p className="text-xs font-semibold text-neutral-500">
                              Itens do Pedido
                            </p>
                            <ul className="space-y-1 text-neutral-800">
                              {order.items.map((item, idx) => (
                                <li
                                  key={`${order.id}-${idx}`}
                                  className="flex justify-between text-xs"
                                >
                                  <span>
                                    <strong className="tabular-nums">{item.quantity}x</strong>{' '}
                                    {item.name}
                                  </span>
                                  <span className="tabular-nums font-medium">
                                    {formatBRL(item.unitPrice * item.quantity)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </div>

                          <div className="space-y-1 text-xs text-neutral-700">
                            <p className="font-semibold text-neutral-500">
                              Endereço de Entrega
                            </p>
                            <p className="text-neutral-900 font-medium">
                              {order.addressStreet}, {order.addressNumber}
                              {order.addressComplement ? ` — ${order.addressComplement}` : ''}
                            </p>
                            <p>
                              Bairro: {order.addressNeighborhood}{' '}
                              {order.addressCep ? `· CEP ${order.addressCep}` : ''}
                            </p>
                            <p className="text-neutral-500">
                              Região: {order.recognizedZone} · Taxa:{' '}
                              <span className="tabular-nums font-semibold">
                                {order.deliveryFee === 0
                                  ? 'Grátis'
                                  : formatBRL(order.deliveryFee)}
                              </span>
                            </p>
                            {order.locationUrl && (
                              <div className="flex flex-wrap items-center gap-2 pt-1.5">
                                <a
                                  href={order.locationUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 text-red-600 hover:text-red-700 font-semibold"
                                >
                                  <MapPin className="w-3.5 h-3.5" />
                                  Abrir Localização no Maps
                                </a>
                                <a
                                  href={`https://wa.me/?text=${encodeURIComponent(
                                    `Entrega EskimóFood #${order.orderNumber}\nCliente: ${order.customerName} (${order.customerWhatsapp})\nEndereço: ${order.addressStreet}, ${order.addressNumber} - ${order.addressNeighborhood} (CEP ${order.addressCep})\nLocalização: ${order.locationUrl}`
                                  )}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 text-green-700 hover:text-green-800 font-semibold"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                  Enviar Rota no WhatsApp
                                </a>
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-neutral-100">
                          <div className="flex items-center gap-2">
                            <label className="text-xs font-medium text-neutral-600">
                              Previsão:
                            </label>
                            <select
                              value={selectedEta}
                              onChange={(e) =>
                                setEtaSelection((prev) => ({
                                  ...prev,
                                  [order.id]: e.target.value,
                                }))
                              }
                              className="text-xs border border-neutral-300 rounded-lg px-2.5 py-1.5 bg-white"
                            >
                              {ETA_OPTIONS.map((opt) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            {order.customerWhatsapp.replace(/\D/g, '').length >= 10 && (
                              <a
                                href={`https://wa.me/${
                                  order.customerWhatsapp.replace(/\D/g, '').startsWith('55')
                                    ? order.customerWhatsapp.replace(/\D/g, '')
                                    : `55${order.customerWhatsapp.replace(/\D/g, '')}`
                                }`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1.5 px-3 py-2 bg-green-50 hover:bg-green-100 text-green-800 border border-green-200 text-xs font-bold rounded-lg transition-colors whitespace-nowrap"
                              >
                                <MessageCircle className="w-3.5 h-3.5" />
                                Abrir WhatsApp
                              </a>
                            )}

                            {order.status === 'pending' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => updateOrderStatus(order, 'accepted', true)}
                                className="inline-flex items-center gap-1.5 px-4 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-xs font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                              >
                                <MessageCircle className="w-3.5 h-3.5" />
                                {isBusy
                                  ? 'Processando...'
                                  : 'Aceitar e Enviar no WhatsApp'}
                              </button>
                            )}

                            {order.status === 'accepted' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  updateOrderStatus(order, 'out_for_delivery', true)
                                }
                                className="inline-flex items-center gap-1.5 px-4 py-2 bg-yellow-400 hover:bg-yellow-500 text-red-950 text-xs font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                              >
                                <Truck className="w-3.5 h-3.5" />
                                Saiu p/ Entrega (WhatsApp)
                              </button>
                            )}

                            {(order.status === 'accepted' ||
                              order.status === 'out_for_delivery') && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => updateOrderStatus(order, 'delivered', true)}
                                className="inline-flex items-center gap-1.5 px-4 py-2 bg-green-600 hover:bg-green-700 text-white text-xs font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Entregue (WhatsApp)
                              </button>
                            )}

                            {order.status !== 'delivered' &&
                              order.status !== 'cancelled' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => updateOrderStatus(order, 'cancelled', true)}
                                  className="px-3 py-2 text-xs font-semibold text-neutral-600 hover:text-red-700 border border-neutral-200 rounded-lg cursor-pointer whitespace-nowrap"
                                >
                                  Cancelar
                                </button>
                              )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* TAB 2: PRODUCTS & GROUPS */}
          {activeTab === 'products' && (
            <section className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="font-display text-2xl font-bold text-neutral-900">
                    Produtos, Grupos & Preços
                  </h1>
                  <p className="text-sm text-neutral-500">
                    Crie grupos, cole URLs de fotos com prévia e ajuste preços ou promoções direto na lista.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {products.length === 0 && (
                    <button
                      type="button"
                      onClick={handleImportDefaultCatalog}
                      className="px-4 py-2 bg-yellow-400 hover:bg-yellow-500 text-red-950 text-xs font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                    >
                      Restaurar Catálogo Inicial
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setEditingGroup(null);
                      setGroupNameInput('');
                      setShowGroupBar((prev) => !prev);
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <FolderPlus className="w-4 h-4" />
                    Novo Grupo
                  </button>
                  <button
                    type="button"
                    onClick={openNewProductModal}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-4 h-4" />
                    Novo Produto
                  </button>
                </div>
              </div>

              {catalogNotice && (
                <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-green-50 border border-green-200 text-green-900 text-xs font-semibold rounded-xl">
                  <span>{catalogNotice}</span>
                  <button
                    type="button"
                    onClick={() => setCatalogNotice('')}
                    className="p-1 text-green-700 hover:text-green-950 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              {/* Quick Group Create/Rename Form */}
              {showGroupBar && (
                <form
                  onSubmit={handleSaveGroupForm}
                  className="bg-white border border-neutral-200 rounded-2xl p-4 flex flex-wrap items-center gap-3"
                >
                  <span className="text-xs font-bold text-neutral-800 whitespace-nowrap">
                    {editingGroup ? `Renomear "${editingGroup.name}":` : 'Nome do novo grupo:'}
                  </span>
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={60}
                    value={groupNameInput}
                    onChange={(e) => setGroupNameInput(e.target.value)}
                    placeholder="Ex: Açaí Premium, Kits Festa, Potes 1L..."
                    className="flex-1 min-w-[220px] px-3 py-2 text-sm border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600"
                  />
                  <button
                    type="submit"
                    disabled={savingGroup}
                    className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-lg cursor-pointer whitespace-nowrap"
                  >
                    {savingGroup
                      ? 'Salvando...'
                      : editingGroup
                        ? 'Salvar Nome'
                        : 'Criar Grupo'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowGroupBar(false);
                      setEditingGroup(null);
                      setGroupNameInput('');
                    }}
                    className="px-3 py-2 text-xs font-semibold text-neutral-600 hover:text-neutral-900 cursor-pointer"
                  >
                    Cancelar
                  </button>
                </form>
              )}

              {/* Groups Management Strip */}
              <div className="bg-white border border-neutral-200 rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-bold text-neutral-700">
                    Grupos na Vitrine ({productGroups.length})
                  </p>
                  <span className="text-[11px] text-neutral-500">
                    Clique em um grupo para filtrar ou edite o nome
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {productGroups.map((grp) => {
                    const count = products.filter((p) => p.category === grp.slug).length;
                    const active = selectedGroupFilter === grp.slug;
                    return (
                      <div
                        key={grp.id}
                        className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs transition-colors ${
                          active
                            ? 'bg-red-600 border-red-600 text-white'
                            : 'bg-neutral-50 border-neutral-200 text-neutral-800'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedGroupFilter(active ? 'all' : grp.slug)
                          }
                          className="font-semibold cursor-pointer whitespace-nowrap tabular-nums"
                        >
                          {grp.name} ({count})
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingGroup(grp);
                            setGroupNameInput(grp.name);
                            setShowGroupBar(true);
                          }}
                          aria-label={`Renomear grupo ${grp.name}`}
                          className={`p-0.5 rounded cursor-pointer ${
                            active
                              ? 'text-red-100 hover:text-white'
                              : 'text-neutral-400 hover:text-neutral-700'
                          }`}
                        >
                          <Edit3 className="w-3 h-3" />
                        </button>
                        {count === 0 && (
                          <button
                            type="button"
                            onClick={() => handleDeleteGroup(grp)}
                            aria-label={`Remover grupo ${grp.name}`}
                            className={`p-0.5 rounded cursor-pointer ${
                              active
                                ? 'text-red-100 hover:text-white'
                                : 'text-neutral-400 hover:text-red-600'
                            }`}
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Search & Quick Filter Bar */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="relative flex-1 max-w-md">
                  <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={productSearch}
                    onChange={(e) => setProductSearch(e.target.value)}
                    placeholder="Buscar produto por nome ou descrição..."
                    className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-neutral-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-600"
                  />
                </div>
                <div className="flex flex-wrap gap-1 p-1 bg-neutral-200/70 rounded-lg">
                  {(
                    [
                      ['all', `Todos (${products.length})`],
                      [
                        'promo',
                        `Promoções (${products.filter((p) => p.isPromo || p.discountPercent > 0).length})`,
                      ],
                      ['out', `Esgotados (${products.filter((p) => !p.inStock).length})`],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setSelectedGroupFilter(val)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                        selectedGroupFilter === val
                          ? 'bg-white text-neutral-900 shadow-sm'
                          : 'text-neutral-600 hover:text-neutral-900'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Fast Inline Price & Toggle Table */}
              <div className="bg-white border border-neutral-200 rounded-2xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-neutral-200 bg-neutral-50 text-xs text-neutral-600">
                        <th className="py-3 px-4 font-semibold">Produto & Grupo</th>
                        <th className="py-3 px-3 font-semibold">Preço Normal (R$)</th>
                        <th className="py-3 px-3 font-semibold">Preço Venda (R$)</th>
                        <th className="py-3 px-3 font-semibold">Vitrine</th>
                        <th className="py-3 px-3 font-semibold">Estoque</th>
                        <th className="py-3 px-4 font-semibold text-right">Ações</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-100">
                      {products
                        .filter((prod) => {
                          const q = productSearch.trim().toLowerCase();
                          const matchesSearch =
                            !q ||
                            prod.name.toLowerCase().includes(q) ||
                            prod.description.toLowerCase().includes(q);
                          const matchesFilter =
                            selectedGroupFilter === 'all' ||
                            (selectedGroupFilter === 'promo'
                              ? prod.isPromo || prod.discountPercent > 0
                              : selectedGroupFilter === 'out'
                                ? !prod.inStock
                                : prod.category === selectedGroupFilter);
                          return matchesSearch && matchesFilter;
                        })
                        .map((prod) => {
                          const draft = inlinePriceDrafts[prod.id];
                          const origStr = draft?.originalPrice ?? String(prod.originalPrice);
                          const saleStr = draft?.price ?? String(prod.price);
                          const saleNum = Math.max(0, Number(saleStr.replace(',', '.')) || 0);
                          const origNum = Math.max(
                            saleNum,
                            Number(origStr.replace(',', '.')) || saleNum
                          );
                          const liveDiscount =
                            origNum > saleNum
                              ? Math.min(
                                  95,
                                  Math.round(((origNum - saleNum) / origNum) * 100)
                                )
                              : 0;
                          const isSavingRow = savingInlineId === prod.id;
                          const groupLabel =
                            productGroups.find((g) => g.slug === prod.category)?.name ||
                            CATEGORY_LABELS[prod.category] ||
                            prod.category;

                          return (
                            <tr key={prod.id} className="hover:bg-neutral-50/60">
                              <td className="py-3 px-4">
                                <div className="flex items-center gap-3">
                                  <img
                                    src={prod.imageUrl}
                                    alt={prod.name}
                                    referrerPolicy="no-referrer"
                                    className="w-11 h-11 rounded-lg object-cover bg-neutral-100 shrink-0 border border-neutral-200"
                                  />
                                  <div className="min-w-0">
                                    <p className="font-semibold text-neutral-900 truncate max-w-[240px]">
                                      {prod.name}
                                    </p>
                                    <p className="text-xs text-neutral-500">{groupLabel}</p>
                                  </div>
                                </div>
                              </td>

                              <td className="py-3 px-3">
                                <input
                                  type="text"
                                  aria-label={`Preço normal de ${prod.name}`}
                                  value={origStr}
                                  onChange={(e) =>
                                    setInlinePriceDrafts((prev) => ({
                                      ...prev,
                                      [prod.id]: {
                                        price: prev[prod.id]?.price ?? String(prod.price),
                                        originalPrice: e.target.value,
                                      },
                                    }))
                                  }
                                  className="w-24 px-2.5 py-1.5 text-xs border border-neutral-300 rounded-lg tabular-nums bg-white"
                                />
                              </td>

                              <td className="py-3 px-3">
                                <div className="flex items-center gap-2">
                                  <input
                                    type="text"
                                    aria-label={`Preço venda de ${prod.name}`}
                                    value={saleStr}
                                    onChange={(e) =>
                                      setInlinePriceDrafts((prev) => ({
                                        ...prev,
                                        [prod.id]: {
                                          price: e.target.value,
                                          originalPrice:
                                            prev[prod.id]?.originalPrice ??
                                            String(prod.originalPrice),
                                        },
                                      }))
                                    }
                                    className="w-24 px-2.5 py-1.5 text-xs font-bold text-red-600 border border-neutral-300 rounded-lg tabular-nums bg-white"
                                  />
                                  {liveDiscount > 0 && (
                                    <span className="text-[11px] font-bold text-amber-700 tabular-nums whitespace-nowrap">
                                      -{liveDiscount}%
                                    </span>
                                  )}
                                  {draft && (
                                    <button
                                      type="button"
                                      disabled={isSavingRow}
                                      onClick={() => handleSaveInlinePrices(prod)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-green-600 hover:bg-green-700 text-white text-[11px] font-bold rounded-lg cursor-pointer whitespace-nowrap"
                                    >
                                      <Check className="w-3 h-3" />
                                      {isSavingRow ? '...' : 'Salvar'}
                                    </button>
                                  )}
                                </div>
                              </td>

                              <td className="py-3 px-3">
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={isSavingRow}
                                    onClick={() =>
                                      persistQuickProductUpdate(prod, {
                                        isPromo: !prod.isPromo,
                                      })
                                    }
                                    className={`px-2.5 py-1 text-[11px] font-bold rounded-lg border cursor-pointer whitespace-nowrap ${
                                      prod.isPromo
                                        ? 'bg-yellow-400 border-yellow-500/50 text-red-950'
                                        : 'bg-white border-neutral-200 text-neutral-500 hover:text-neutral-800'
                                    }`}
                                  >
                                    Promo
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isSavingRow}
                                    onClick={() =>
                                      persistQuickProductUpdate(prod, {
                                        isFeatured: !prod.isFeatured,
                                      })
                                    }
                                    className={`px-2.5 py-1 text-[11px] font-bold rounded-lg border cursor-pointer whitespace-nowrap ${
                                      prod.isFeatured
                                        ? 'bg-red-600 border-red-600 text-white'
                                        : 'bg-white border-neutral-200 text-neutral-500 hover:text-neutral-800'
                                    }`}
                                  >
                                    Destaque
                                  </button>
                                </div>
                              </td>

                              <td className="py-3 px-3">
                                <button
                                  type="button"
                                  disabled={isSavingRow}
                                  onClick={() =>
                                    persistQuickProductUpdate(prod, {
                                      inStock: !prod.inStock,
                                    })
                                  }
                                  className={`px-2.5 py-1 text-[11px] font-bold rounded-lg border cursor-pointer whitespace-nowrap ${
                                    prod.inStock
                                      ? 'bg-green-50 border-green-200 text-green-800'
                                      : 'bg-red-50 border-red-200 text-red-700'
                                  }`}
                                >
                                  {prod.inStock ? 'Disponível' : 'Esgotado'}
                                </button>
                              </td>

                              <td className="py-3 px-4 text-right">
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => openEditProductModal(prod)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-neutral-700 hover:text-red-600 border border-neutral-200 rounded-lg hover:bg-neutral-50 cursor-pointer whitespace-nowrap"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                    Editar
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteProduct(prod.id)}
                                    className="p-1.5 text-neutral-500 hover:text-red-600 rounded-lg hover:bg-neutral-100 cursor-pointer"
                                    aria-label={`Remover ${prod.name}`}
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          )}

          {/* TAB 3: STORE MAP, CIRCULAR DELIVERY RADII & FUEL CALCULATOR */}
          {activeTab === 'zones' && (() => {
            const fuelPriceNum = Math.max(0, Number(fuelPriceInput.replace(',', '.')) || 0);
            const kmPerLiterNum = Math.max(0, Number(kmPerLiterInput.replace(',', '.')) || 0);
            const fuelStats = calculateFuelStats(fuelPriceNum, kmPerLiterNum);
            const sortedZones = [...zones].sort(
              (a, b) => (a.maxKm ?? 999) - (b.maxKm ?? 999)
            );
            const previewKmNum = Math.max(0, Number(radiusKmInput.replace(',', '.')) || 0);
            const hasStorePin =
              typeof storeLatInput === 'number' && typeof storeLngInput === 'number';

            return (
              <section className="space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h1 className="font-display text-2xl font-bold text-neutral-900">
                      Mapa da Loja, Raios Circulares & Gasolina
                    </h1>
                    <p className="text-sm text-neutral-500">
                      Defina o ponto da sorveteria no mapa, adicione raios circulares por km e calcule sua média de combustível por quilômetro.
                    </p>
                  </div>
                  {zones.length === 0 && (
                    <button
                      type="button"
                      onClick={handleImportDefaultZones}
                      className="px-4 py-2 bg-yellow-400 hover:bg-yellow-500 text-red-950 text-xs font-bold rounded-lg cursor-pointer whitespace-nowrap"
                    >
                      Restaurar Raios Exemplo (1km / 3km / 5km)
                    </button>
                  )}
                </div>

                {deliveryNotice && (
                  <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-green-50 border border-green-200 text-green-900 text-xs font-semibold rounded-xl">
                    <span>{deliveryNotice}</span>
                    <button
                      type="button"
                      onClick={() => setDeliveryNotice('')}
                      className="p-1 text-green-700 hover:text-green-950 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {/* Interactive Map + Store Location + Fuel Cost Panel */}
                <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
                  {/* Left: Interactive OpenStreetMap with Store Pin & Circular Radii */}
                  <div className="xl:col-span-7 bg-white border border-neutral-200 rounded-2xl p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="font-display text-base font-bold text-neutral-900">
                          1. Localização da Loja e Visualização dos Raios
                        </h2>
                        <p className="text-xs text-neutral-500">
                          Busque o CEP/endereço, use o GPS ou clique no mapa para marcar onde fica a loja.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={handleUseStoreGps}
                        disabled={locatingStore}
                        className="inline-flex items-center gap-1.5 px-3 py-2 bg-yellow-400 hover:bg-yellow-500 text-red-950 text-xs font-bold rounded-lg cursor-pointer whitespace-nowrap"
                      >
                        <LocateFixed className="w-3.5 h-3.5" />
                        {locatingStore ? 'Localizando...' : 'Usar GPS Atual'}
                      </button>
                    </div>

                    <form onSubmit={handleSearchStoreAddress} className="flex gap-2">
                      <div className="relative flex-1">
                        <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={storeSearchQuery}
                          onChange={(e) => setStoreSearchQuery(e.target.value)}
                          placeholder="Buscar endereço ou CEP da loja (ex: Av. Paulista, 1000 ou 01310-100)"
                          className="w-full pl-9 pr-3 py-2 text-sm border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={locatingStore}
                        className="px-4 py-2 bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-bold rounded-lg cursor-pointer whitespace-nowrap"
                      >
                        Buscar no Mapa
                      </button>
                    </form>

                    <DeliveryRadiusMap
                      mode="manager"
                      storeLat={storeLatInput}
                      storeLng={storeLngInput}
                      zones={sortedZones}
                      previewRadiusKm={previewKmNum > 0 ? previewKmNum : null}
                      heightClassName="h-[390px]"
                      onStoreLocationChange={handleMapStoreMove}
                    />

                    <div className="flex flex-wrap items-center justify-between gap-3 bg-neutral-50 border border-neutral-200 rounded-xl p-3 text-xs">
                      <div className="space-y-0.5 min-w-0 flex-1">
                        <p className="font-bold text-neutral-900">
                          {hasStorePin
                            ? 'Ponto da loja definido'
                            : 'Loja ainda não marcada — clique no mapa acima'}
                        </p>
                        <p className="text-neutral-600 truncate">
                          {storeAddressInput ||
                            (hasStorePin
                              ? `${storeLatInput?.toFixed(5)}, ${storeLngInput?.toFixed(5)}`
                              : 'Sem endereço salvo')}
                        </p>
                        {storeLocationNote && (
                          <p className="text-green-700 font-medium">{storeLocationNote}</p>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={savingSettings}
                        onClick={() => handleSaveSettings()}
                        className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-lg cursor-pointer whitespace-nowrap"
                      >
                        {savingSettings ? 'Salvando...' : 'Salvar Localização da Loja'}
                      </button>
                    </div>
                  </div>

                  {/* Right: Fuel Calculator (Gasolina / Km) + General Rules */}
                  <div className="xl:col-span-5 space-y-6">
                    <form
                      onSubmit={handleSaveSettings}
                      className="bg-white border border-neutral-200 rounded-2xl p-5 space-y-4"
                    >
                      <div className="flex items-center gap-2">
                        <div className="w-8 h-8 rounded-lg bg-yellow-100 text-amber-800 flex items-center justify-center shrink-0">
                          <Fuel className="w-4 h-4" />
                        </div>
                        <div>
                          <h2 className="font-display text-base font-bold text-neutral-900">
                            2. Custo da Gasolina e Média por Km
                          </h2>
                          <p className="text-xs text-neutral-500">
                            Informe o preço do litro e quantos km o veículo faz por litro.
                          </p>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-neutral-700 mb-1">
                            Valor da gasolina (R$/L)
                          </label>
                          <input
                            type="text"
                            value={fuelPriceInput}
                            onChange={(e) => setFuelPriceInput(e.target.value)}
                            placeholder="6,19"
                            className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-neutral-700 mb-1">
                            Faz quantos km/litro?
                          </label>
                          <input
                            type="text"
                            value={kmPerLiterInput}
                            onChange={(e) => setKmPerLiterInput(e.target.value)}
                            placeholder="35"
                            className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg tabular-nums"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-3 bg-yellow-50 border border-yellow-200 rounded-xl p-3.5">
                        <div>
                          <p className="text-[11px] font-medium text-neutral-600">
                            Média por km (só ida)
                          </p>
                          <p className="font-display text-lg font-extrabold text-red-700 tabular-nums mt-0.5">
                            {formatBRL(fuelStats.costPerKmOneWay)}/km
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] font-medium text-neutral-600">
                            Média por km (ida e volta)
                          </p>
                          <p className="font-display text-lg font-extrabold text-neutral-900 tabular-nums mt-0.5">
                            {formatBRL(fuelStats.costPerKmRoundTrip)}/km
                          </p>
                        </div>
                      </div>

                      <div className="pt-2 border-t border-neutral-100 space-y-3">
                        <p className="text-xs font-bold text-neutral-800">
                          Regras Gerais & WhatsApp da Loja
                        </p>
                        <div className="grid grid-cols-2 gap-3">
                          <div className="col-span-2">
                            <div className="flex items-center justify-between gap-2 mb-1">
                              <label className="block text-xs font-medium text-neutral-700">
                                WhatsApp da Loja (receber pedidos)
                              </label>
                              {waState.phoneNumber && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setStoreWhatsappInput(
                                      formatPhoneBR(waState.phoneNumber || '')
                                    )
                                  }
                                  className="text-[11px] font-semibold text-red-600 hover:underline cursor-pointer"
                                >
                                  Usar conectado
                                </button>
                              )}
                            </div>
                            <input
                              type="tel"
                              value={storeWhatsappInput}
                              onChange={(e) =>
                                setStoreWhatsappInput(formatPhoneBR(e.target.value))
                              }
                              placeholder="(11) 99999-8888"
                              className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg tabular-nums"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-neutral-700 mb-1">
                              Entrega grátis a partir de (qtd. itens)
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={1000}
                              value={freeMinQtyInput}
                              onChange={(e) => setFreeMinQtyInput(e.target.value)}
                              placeholder="Ex: 6 (0 = desativado)"
                              className="w-full px-3 py-2 text-sm font-bold text-red-700 border border-neutral-300 rounded-lg tabular-nums"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-neutral-700 mb-1">
                              Frete grátis acima de (R$)
                            </label>
                            <input
                              type="text"
                              value={freeThresholdInput}
                              onChange={(e) => setFreeThresholdInput(e.target.value)}
                              className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg tabular-nums"
                            />
                          </div>
                          <div className="col-span-2">
                            <label className="block text-xs font-medium text-neutral-700 mb-1">
                              Bairros com entrega grátis (separados por vírgula)
                            </label>
                            <input
                              type="text"
                              value={freeNeighborhoodsInput}
                              onChange={(e) => setFreeNeighborhoodsInput(e.target.value)}
                              placeholder="Ex: Centro, Vila Nova, Jardim América"
                              className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-neutral-700 mb-1">
                              Taxa fora dos raios (R$)
                            </label>
                            <input
                              type="text"
                              value={defaultFeeInput}
                              onChange={(e) => setDefaultFeeInput(e.target.value)}
                              className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg tabular-nums"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-neutral-700 mb-1">
                              Previsão padrão de entrega
                            </label>
                            <input
                              type="text"
                              value={defaultEtaInput}
                              onChange={(e) => setDefaultEtaInput(e.target.value)}
                              className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg"
                            />
                          </div>
                        </div>
                      </div>

                      <button
                        type="submit"
                        disabled={savingSettings}
                        className="w-full py-2.5 px-4 bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-bold rounded-lg cursor-pointer"
                      >
                        {savingSettings
                          ? 'Salvando...'
                          : 'Salvar Localização, Gasolina e Regras'}
                      </button>
                    </form>
                  </div>
                </div>

                {/* Circular Radius Builder */}
                <form
                  onSubmit={handleSaveZone}
                  className="bg-white border border-neutral-200 rounded-2xl p-5 space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="font-display text-base font-bold text-neutral-900">
                        {editingZoneId
                          ? 'Editar Raio Circular de Entrega'
                          : '3. Adicionar Novo Raio Circular (Km e Valor)'}
                      </h2>
                      <p className="text-xs text-neutral-500">
                        Ex.: 1º Raio até 1 km por R$ 5,00; 2º Raio até 3 km por R$ 7,00. O círculo aparece em tempo real no mapa.
                      </p>
                    </div>
                    {previewKmNum > 0 && fuelStats.costPerKmRoundTrip > 0 && (
                      <div className="px-3 py-1.5 bg-neutral-100 rounded-lg text-xs text-neutral-700 tabular-nums">
                        Custo gasolina até {previewKmNum} km (ida e volta):{' '}
                        <strong className="text-neutral-900">
                          {formatBRL(previewKmNum * fuelStats.costPerKmRoundTrip)}
                        </strong>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-neutral-700 mb-1">
                        Raio máximo (km) *
                      </label>
                      <input
                        type="text"
                        required
                        value={radiusKmInput}
                        onChange={(e) => setRadiusKmInput(e.target.value)}
                        placeholder="Ex: 1 ou 3"
                        className="w-full px-3 py-2 text-sm font-bold border border-neutral-300 rounded-lg tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-neutral-700 mb-1">
                        Valor da entrega (R$) *
                      </label>
                      <input
                        type="text"
                        required
                        value={zoneFee}
                        onChange={(e) => setZoneFee(e.target.value)}
                        placeholder="Ex: 5,00"
                        className="w-full px-3 py-2 text-sm font-bold text-red-600 border border-neutral-300 rounded-lg tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-neutral-700 mb-1">
                        Tempo estimado (min) *
                      </label>
                      <input
                        type="number"
                        required
                        min={5}
                        max={180}
                        value={zoneMinutes}
                        onChange={(e) => setZoneMinutes(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg tabular-nums"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-neutral-700 mb-1">
                        Nome do raio (opcional)
                      </label>
                      <input
                        type="text"
                        value={zoneName}
                        onChange={(e) => setZoneName(e.target.value)}
                        placeholder={`Ex: ${zones.length + 1}º Raio — até ${radiusKmInput || '1'} km`}
                        className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium text-neutral-600">
                        Cor do círculo no mapa:
                      </span>
                      {RADIUS_COLOR_PALETTE.map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => setZoneColor(c)}
                          aria-label={`Selecionar cor ${c}`}
                          className={`w-6 h-6 rounded-full border-2 cursor-pointer transition-transform ${getRadiusColorClass(c)} ${
                            zoneColor === c
                              ? 'border-neutral-900 scale-110'
                              : 'border-white'
                          }`}
                        />
                      ))}
                    </div>

                    <div className="flex items-center gap-2">
                      {editingZoneId && (
                        <button
                          type="button"
                          onClick={resetRadiusForm}
                          className="px-3.5 py-2 text-xs font-semibold text-neutral-600 hover:text-neutral-900 cursor-pointer"
                        >
                          Cancelar Edição
                        </button>
                      )}
                      <button
                        type="submit"
                        disabled={savingZone}
                        className="inline-flex items-center gap-1.5 px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-lg cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                        {savingZone
                          ? 'Salvando...'
                          : editingZoneId
                            ? 'Salvar Alterações do Raio'
                            : 'Adicionar Raio ao Mapa'}
                      </button>
                    </div>
                  </div>
                </form>

                {/* Active Circular Radii List */}
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                  {sortedZones.map((zone) => {
                    const radiusKm = zone.maxKm ?? 0;
                    const fuelEstRoundTrip = radiusKm * fuelStats.costPerKmRoundTrip;
                    const netMargin = zone.fee - fuelEstRoundTrip;
                    return (
                      <div
                        key={zone.id}
                        className={`bg-white border rounded-xl p-4 flex flex-col justify-between gap-3 ${
                          zone.active ? 'border-neutral-200' : 'border-neutral-200 opacity-60'
                        }`}
                      >
                        <div className="space-y-1.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className={`w-3 h-3 rounded-full shrink-0 ${getRadiusColorClass(zone.color)}`}
                              />
                              <h3 className="font-display font-bold text-sm text-neutral-900 truncate">
                                {zone.name}
                              </h3>
                            </div>
                            <span className="font-display font-extrabold text-base text-red-600 tabular-nums shrink-0">
                              {formatBRL(zone.fee)}
                            </span>
                          </div>

                          <p className="text-xs text-neutral-700 tabular-nums">
                            {radiusKm > 0
                              ? `Raio circular: até ${radiusKm} km · Previsão: ${zone.estimatedMinutes}–${zone.estimatedMinutes + 10} min`
                              : `Zona por bairro/CEP · Previsão: ${zone.estimatedMinutes}–${zone.estimatedMinutes + 10} min`}
                          </p>

                          {radiusKm > 0 && fuelStats.costPerKmRoundTrip > 0 && (
                            <p className="text-[11px] text-neutral-500 tabular-nums">
                              Gasolina est. (ida/volta): {formatBRL(fuelEstRoundTrip)} · Sobra:{' '}
                              <strong
                                className={
                                  netMargin >= 0 ? 'text-green-700' : 'text-red-700'
                                }
                              >
                                {formatBRL(netMargin)}
                              </strong>
                            </p>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-2 border-t border-neutral-100">
                          <button
                            type="button"
                            onClick={() => handleToggleZoneActive(zone)}
                            className={`px-2.5 py-1 text-[11px] font-bold rounded-lg border cursor-pointer ${
                              zone.active
                                ? 'bg-green-50 border-green-200 text-green-800'
                                : 'bg-neutral-100 border-neutral-200 text-neutral-600'
                            }`}
                          >
                            {zone.active ? 'Ativo' : 'Pausado'}
                          </button>

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => startEditRadius(zone)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-neutral-700 hover:text-red-600 border border-neutral-200 rounded-lg cursor-pointer"
                            >
                              <Edit3 className="w-3 h-3" />
                              Editar
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteZone(zone.id)}
                              className="p-1.5 text-neutral-400 hover:text-red-600 cursor-pointer"
                              aria-label={`Remover raio ${zone.name}`}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })()}

          {/* TAB 4: STORE OPENING/CLOSING HOURS & MANUAL CLOSE */}
          {activeTab === 'hours' && (
            <section className="space-y-6">
              <div>
                <h1 className="font-display text-2xl font-bold text-neutral-900">
                  Horário de Funcionamento & Fechamento Rápido
                </h1>
                <p className="text-sm text-neutral-500">
                  Configure a hora de abrir e fechar automaticamente ou dê uma fechada manual a qualquer momento — o site continua no ar mostrando que a loja está fechada.
                </p>
              </div>

              {hoursNotice && (
                <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-green-50 border border-green-200 text-green-900 text-xs font-semibold rounded-xl">
                  <span>{hoursNotice}</span>
                  <button
                    type="button"
                    onClick={() => setHoursNotice('')}
                    className="p-1 text-green-700 hover:text-green-950 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              {/* Live Store Status & 1-Click Manual Close */}
              <div
                className={`border rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                  liveStoreStatus.isOpen
                    ? 'bg-green-50 border-green-200'
                    : 'bg-red-50 border-red-200'
                }`}
              >
                <div className="space-y-1">
                  <p
                    className={`text-xs font-bold uppercase tracking-wide ${
                      liveStoreStatus.isOpen ? 'text-green-800' : 'text-red-700'
                    }`}
                  >
                    Status Atual na Vitrine
                  </p>
                  <h2 className="font-display text-xl font-extrabold text-neutral-900">
                    {liveStoreStatus.isOpen
                      ? 'Loja Aberta para Pedidos'
                      : liveStoreStatus.reason === 'manual'
                        ? 'Loja Fechada Manualmente pelo Gerente'
                        : 'Loja Fechada (Fora do Horário)'}
                  </h2>
                  <p className="text-sm text-neutral-700">{liveStoreStatus.detailLabel}</p>
                </div>

                <button
                  type="button"
                  disabled={togglingStoreOpen}
                  onClick={handleToggleManualClosed}
                  className={`inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-extrabold rounded-xl shadow-sm transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    manualClosedInput
                      ? 'bg-green-600 hover:bg-green-700 text-white'
                      : 'bg-red-600 hover:bg-red-700 text-white'
                  }`}
                >
                  {manualClosedInput ? (
                    <>
                      <Unlock className="w-4 h-4" />
                      {togglingStoreOpen ? 'Reabrindo...' : 'Reabrir Loja Agora'}
                    </>
                  ) : (
                    <>
                      <Lock className="w-4 h-4" />
                      {togglingStoreOpen
                        ? 'Fechando...'
                        : 'Dar uma Fechada Agora'}
                    </>
                  )}
                </button>
              </div>

              {/* Automatic Opening & Closing Schedule Form */}
              <form
                onSubmit={handleSaveSettings}
                className="bg-white border border-neutral-200 rounded-2xl p-6 space-y-5"
              >
                <div className="flex items-start justify-between gap-4 pb-4 border-b border-neutral-100">
                  <div>
                    <h3 className="font-display text-base font-bold text-neutral-900">
                      Horário Automático de Abertura e Fechamento
                    </h3>
                    <p className="text-xs text-neutral-500 mt-0.5">
                      Fora deste horário, o site continua visível para os clientes verem os sorvetes, mas os pedidos ficam pausados automaticamente.
                    </p>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs font-bold text-neutral-800 cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      checked={scheduleEnabledInput}
                      onChange={(e) => setScheduleEnabledInput(e.target.checked)}
                      className="rounded border-neutral-300 text-red-600"
                    />
                    Ativar horário automático
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-neutral-700 mb-1.5">
                      Horário de Abertura *
                    </label>
                    <input
                      type="time"
                      required
                      value={openingTimeInput}
                      onChange={(e) => setOpeningTimeInput(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-base font-bold border border-neutral-300 rounded-xl tabular-nums focus:outline-none focus:ring-2 focus:ring-red-600"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-neutral-700 mb-1.5">
                      Horário de Fechamento *
                    </label>
                    <input
                      type="time"
                      required
                      value={closingTimeInput}
                      onChange={(e) => setClosingTimeInput(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-base font-bold border border-neutral-300 rounded-xl tabular-nums focus:outline-none focus:ring-2 focus:ring-red-600"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-neutral-700 mb-1.5">
                    Aviso personalizado quando a loja estiver fechada (opcional)
                  </label>
                  <input
                    type="text"
                    maxLength={160}
                    value={closedMessageInput}
                    onChange={(e) => setClosedMessageInput(e.target.value)}
                    placeholder="Ex: Estamos reabastecendo os freezers! Voltamos já já às 14h."
                    className="w-full px-3.5 py-2.5 text-sm border border-neutral-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-600"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-neutral-100">
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-red-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={manualClosedInput}
                      onChange={(e) => setManualClosedInput(e.target.checked)}
                      className="rounded border-neutral-300 text-red-600"
                    />
                    Manter loja fechada manualmente (mesmo dentro do horário)
                  </label>

                  <button
                    type="submit"
                    disabled={savingSettings}
                    className="px-5 py-2.5 bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-bold rounded-xl cursor-pointer"
                  >
                    {savingSettings ? 'Salvando...' : 'Salvar Horário e Aviso'}
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* TAB 5: WHATSAPP QR API */}
          {activeTab === 'whatsapp' && (
            <section className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-neutral-900">
                    Integração WhatsApp via QR Code
                  </h1>
                  <p className="text-sm text-neutral-500">
                    Conecte o WhatsApp da sorveteria direto pelo servidor ou usando uma API Externa (Evolution API).
                  </p>
                </div>

                <div className="inline-flex bg-neutral-100 p-1 rounded-xl border border-neutral-200 self-start">
                  <button
                    type="button"
                    disabled={savingWaConfig}
                    onClick={() => handleSwitchWaMode('baileys')}
                    className={`px-3.5 py-2 text-xs font-bold rounded-lg transition-colors cursor-pointer ${
                      waConfig.mode === 'baileys'
                        ? 'bg-white text-neutral-900 shadow-xs'
                        : 'text-neutral-600 hover:text-neutral-900'
                    }`}
                  >
                    QR Direto (Servidor)
                  </button>
                  <button
                    type="button"
                    disabled={savingWaConfig}
                    onClick={() => handleSwitchWaMode('evolution')}
                    className={`px-3.5 py-2 text-xs font-bold rounded-lg transition-colors cursor-pointer ${
                      waConfig.mode === 'evolution'
                        ? 'bg-white text-neutral-900 shadow-xs'
                        : 'text-neutral-600 hover:text-neutral-900'
                    }`}
                  >
                    API Externa (Evolution)
                  </button>
                </div>
              </div>

              {waServerOffline && (
                <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 text-xs text-amber-900 space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <p className="font-bold text-sm">
                      Conexão momentaneamente sem resposta no servidor (`/api/whatsapp`)
                    </p>
                    <button
                      type="button"
                      disabled={checkingWaHealth}
                      onClick={() => void handleTestWaServerHealth()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-900 hover:bg-amber-800 disabled:opacity-60 text-white text-xs font-bold rounded-lg cursor-pointer self-start"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${checkingWaHealth ? 'animate-spin' : ''}`} />
                      {checkingWaHealth ? 'Testando...' : 'Testar Conexão Agora'}
                    </button>
                  </div>
                  {(waOfflineReason || waState.lastError) && (
                    <p className="font-medium text-amber-950 bg-amber-100/80 border border-amber-200 rounded-lg px-3 py-2">
                      Diagnóstico: {waOfflineReason || waState.lastError}
                    </p>
                  )}
                  <p>
                    Tentando reconectar automaticamente a cada 3 segundos. Se persistir na Hostinger, confirme o <strong>Arquivo de entrada</strong> como <code>server.js</code> e o <strong>Comando de construção</strong> como <code>npm run build</code>. Enquanto isso, o envio manual pelo botão <strong>WhatsApp (wa.me)</strong> segue funcionando normalmente.
                  </p>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-white border border-neutral-200 rounded-2xl p-6 flex flex-col items-center text-center space-y-4">
                  {waState.status === 'connected' ? (
                    <>
                      <div className="w-16 h-16 rounded-full bg-green-100 text-green-700 flex items-center justify-center">
                        <CheckCircle2 className="w-8 h-8" />
                      </div>
                      <div>
                        <h2 className="font-display text-lg font-bold text-neutral-900">
                          WhatsApp Conectado
                        </h2>
                        <p className="text-sm text-neutral-600 mt-1 tabular-nums">
                          {waState.pushName || 'EskimóFood'}
                          {waState.phoneNumber ? ` · +${waState.phoneNumber}` : ''}
                        </p>
                        {waState.detail && (
                          <p className="text-xs text-green-700 mt-1">{waState.detail}</p>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={waLoading}
                        onClick={handleDisconnectWhatsApp}
                        className="px-4 py-2 bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-bold rounded-lg cursor-pointer"
                      >
                        Desconectar Aparelho
                      </button>
                    </>
                  ) : waState.status === 'qr' && waState.qrDataUrl ? (
                    <>
                      <img
                        src={waState.qrDataUrl}
                        alt="QR Code de conexão WhatsApp EskimóFood"
                        className="w-64 h-64 border border-neutral-200 rounded-xl p-2 bg-white"
                      />
                      <div className="space-y-1">
                        <p className="font-display font-bold text-sm text-neutral-900">
                          Escaneie com o WhatsApp da loja
                        </p>
                        <p className="text-xs text-neutral-600">
                          WhatsApp &rarr; Aparelhos conectados &rarr; Conectar aparelho
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={waLoading}
                        onClick={() => handleConnectWhatsApp(true)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold border border-neutral-300 rounded-lg hover:bg-neutral-50 cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Atualizar QR Code
                      </button>
                    </>
                  ) : (
                    <>
                      <div className="w-16 h-16 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center">
                        <QrCode className="w-8 h-8" />
                      </div>
                      <div>
                        <h2 className="font-display text-lg font-bold text-neutral-900">
                          {waState.status === 'connecting'
                            ? 'Conectando ao WhatsApp...'
                            : 'WhatsApp Desconectado'}
                        </h2>
                        <p className="text-xs text-neutral-600 mt-1 max-w-sm">
                          {waState.lastError ||
                            waState.detail ||
                            (waConfig.mode === 'evolution'
                              ? 'Salve a URL, Instância e API Key ao lado e clique abaixo para gerar o QR Code.'
                              : 'Clique abaixo para gerar o QR Code e vincular o número da EskimóFood.')}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={waLoading || waState.status === 'connecting'}
                        onClick={() => handleConnectWhatsApp(true)}
                        className="px-5 py-2.5 bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-sm font-bold rounded-xl transition-colors cursor-pointer"
                      >
                        {waState.status === 'connecting'
                          ? 'Iniciando sessão...'
                          : 'Gerar QR Code WhatsApp'}
                      </button>

                      {waState.status === 'error' && waConfig.mode === 'baileys' && (
                        <button
                          type="button"
                          onClick={() => handleSwitchWaMode('evolution')}
                          className="text-xs font-bold text-red-600 hover:underline cursor-pointer"
                        >
                          Hospedagem bloqueou conexão direta? Usar API Externa (Evolution) &rarr;
                        </button>
                      )}

                      {waConfig.mode === 'baileys' && (
                        <form
                          onSubmit={handleRequestPairingCode}
                          className="w-full pt-4 mt-2 border-t border-neutral-100 space-y-2.5 text-left"
                        >
                          <p className="text-xs font-semibold text-neutral-700">
                            Ou conectar pelo número (código de 8 dígitos):
                          </p>
                          <div className="flex gap-2">
                            <input
                              type="tel"
                              required
                              value={pairingPhone}
                              onChange={(e) => setPairingPhone(formatPhoneBR(e.target.value))}
                              placeholder="(11) 99999-8888"
                              className="flex-1 px-3 py-2 text-xs border border-neutral-300 rounded-lg tabular-nums"
                            />
                            <button
                              type="submit"
                              disabled={waLoading}
                              className="px-3.5 py-2 bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-bold rounded-lg cursor-pointer whitespace-nowrap"
                            >
                              Gerar Código
                            </button>
                          </div>
                          {waState.pairingCode && (
                            <div className="p-3 bg-yellow-50 border border-yellow-300 rounded-xl text-center">
                              <p className="text-[11px] text-neutral-700">
                                Digite este código no WhatsApp &rarr; Aparelhos conectados &rarr; Conectar com número:
                              </p>
                              <p className="font-mono text-xl font-extrabold tracking-widest text-red-600 mt-1">
                                {waState.pairingCode}
                              </p>
                            </div>
                          )}
                        </form>
                      )}
                    </>
                  )}
                </div>

                <div className="space-y-6">
                  {waConfig.mode === 'evolution' && (
                    <form
                      onSubmit={handleSaveEvolutionConfig}
                      className="bg-white border border-neutral-200 rounded-2xl p-6 space-y-4"
                    >
                      <div>
                        <h2 className="font-display text-base font-bold text-neutral-900">
                          Configurar API Externa (Evolution API)
                        </h2>
                        <p className="text-xs text-neutral-500 mt-1">
                          Ideal se a hospedagem compartilhada dormir ou bloquear WebSockets diretos. A conexão fica 100% estável via HTTPS.
                        </p>
                      </div>

                      <div className="space-y-3">
                        <div>
                          <label className="block text-xs font-medium text-neutral-700 mb-1">
                            URL da API (https://...)
                          </label>
                          <input
                            type="url"
                            required
                            value={waConfig.apiUrl}
                            onChange={(e) =>
                              setWaConfig((prev) => ({ ...prev, apiUrl: e.target.value }))
                            }
                            placeholder="https://sua-evolution-api.com"
                            className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg"
                          />
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs font-medium text-neutral-700 mb-1">
                              Nome da Instância
                            </label>
                            <input
                              type="text"
                              required
                              value={waConfig.instanceName}
                              onChange={(e) =>
                                setWaConfig((prev) => ({
                                  ...prev,
                                  instanceName: e.target.value,
                                }))
                              }
                              placeholder="eskimofood"
                              className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-neutral-700 mb-1">
                              API Key {waConfig.hasApiKey ? `(${waConfig.apiKeyPreview})` : '*'}
                            </label>
                            <input
                              type="password"
                              required={!waConfig.hasApiKey}
                              value={waApiKeyDraft}
                              onChange={(e) => setWaApiKeyDraft(e.target.value)}
                              placeholder={
                                waConfig.hasApiKey
                                  ? 'Deixe em branco para manter'
                                  : 'Cole sua apikey'
                              }
                              className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg"
                            />
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-3">
                        <button
                          type="submit"
                          disabled={savingWaConfig}
                          className="px-4 py-2.5 bg-neutral-900 hover:bg-neutral-800 disabled:opacity-60 text-white text-xs font-bold rounded-lg cursor-pointer"
                        >
                          {savingWaConfig ? 'Salvando...' : 'Salvar Configuração API'}
                        </button>
                        {waConfigNotice && (
                          <p className="text-xs font-medium text-neutral-700">
                            {waConfigNotice}
                          </p>
                        )}
                      </div>
                    </form>
                  )}

                  <div className="bg-white border border-neutral-200 rounded-2xl p-6 space-y-5">
                    <div>
                      <h2 className="font-display text-base font-bold text-neutral-900">
                        Testar Envio de Mensagem
                      </h2>
                      <p className="text-xs text-neutral-500 mt-1">
                        Envie uma mensagem rápida para validar a entrega instantânea antes de abrir a loja.
                      </p>
                    </div>

                    <form onSubmit={handleSendTestWhatsApp} className="space-y-3">
                      <div>
                        <label className="block text-xs font-medium text-neutral-700 mb-1">
                          Número WhatsApp de destino
                        </label>
                        <input
                          type="tel"
                          required
                          value={testPhone}
                          onChange={(e) => setTestPhone(formatPhoneBR(e.target.value))}
                          placeholder="(11) 99999-8888"
                          className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg tabular-nums"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={waState.status !== 'connected'}
                        className="inline-flex items-center gap-2 px-4 py-2.5 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-bold rounded-lg cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        Enviar Mensagem de Teste
                      </button>
                      {testStatusMsg && (
                        <p className="text-xs font-medium text-neutral-700">
                          {testStatusMsg}
                        </p>
                      )}
                    </form>

                    <div className="pt-4 border-t border-neutral-100 text-xs text-neutral-600 space-y-1.5">
                      <p className="font-semibold text-neutral-900">
                        O que o cliente recebe ao aceitar o pedido:
                      </p>
                      <p>• Número do pedido e confirmação imediata</p>
                      <p>• Tempo estimado de entrega selecionado por você</p>
                      <p>• Comprovante detalhado com itens, taxa de entrega e total</p>
                      <p>• Forma de pagamento escolhida na entrega e endereço</p>
                    </div>
                  </div>
                </div>
              </div>
            </section>
          )}
          </div>
        </div>
      </div>

      {/* Product Add/Edit Modal with Dynamic Group & Live Photo URL Preview */}
      {showProductForm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-neutral-950/55 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-3xl bg-white rounded-2xl border border-neutral-200 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-neutral-200">
              <div>
                <h2 className="font-display text-lg font-bold text-neutral-900">
                  {editingProduct ? 'Editar Produto Eskimó' : 'Novo Produto Eskimó'}
                </h2>
                <p className="text-xs text-neutral-500">
                  Escolha ou crie um grupo, informe os preços e cole a URL da foto com prévia imediata.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowProductForm(false)}
                className="p-1.5 text-neutral-500 hover:text-neutral-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={handleSaveProduct}
              className="p-6 max-h-[82vh] overflow-y-auto grid grid-cols-1 lg:grid-cols-12 gap-6"
            >
              {/* Left Column: Product Details & Pricing */}
              <div className="lg:col-span-7 space-y-4">
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">
                    Nome do produto *
                  </label>
                  <input
                    type="text"
                    required
                    value={prodName}
                    onChange={(e) => setProdName(e.target.value)}
                    placeholder="Ex: Eskimó Chocolate Branco 70g"
                    className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label className="block text-xs font-medium text-neutral-700">
                      Grupo do produto *
                    </label>
                    <button
                      type="button"
                      onClick={() => setInlineModalGroupOpen((prev) => !prev)}
                      className="text-[11px] font-bold text-red-600 hover:underline cursor-pointer"
                    >
                      {inlineModalGroupOpen ? 'Cancelar novo grupo' : '+ Criar novo grupo'}
                    </button>
                  </div>

                  {inlineModalGroupOpen ? (
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={inlineModalGroupName}
                        onChange={(e) => setInlineModalGroupName(e.target.value)}
                        placeholder="Nome do grupo (ex: Copos & Cascões)"
                        className="flex-1 px-3 py-2 text-sm border border-neutral-300 rounded-lg"
                      />
                      <button
                        type="button"
                        disabled={savingGroup || inlineModalGroupName.trim().length < 2}
                        onClick={async () => {
                          const slug = await createProductGroupByName(inlineModalGroupName);
                          if (slug) {
                            setProdCat(slug);
                            setInlineModalGroupName('');
                            setInlineModalGroupOpen(false);
                          }
                        }}
                        className="px-3.5 py-2 bg-neutral-900 text-white text-xs font-bold rounded-lg cursor-pointer whitespace-nowrap"
                      >
                        {savingGroup ? '...' : 'Criar'}
                      </button>
                    </div>
                  ) : (
                    <select
                      value={prodCat}
                      onChange={(e) => setProdCat(e.target.value as ProductCategory)}
                      className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-red-600"
                    >
                      {productGroups.map((grp) => (
                        <option key={grp.slug} value={grp.slug}>
                          {grp.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-neutral-700 mb-1">
                      Preço normal (R$)
                    </label>
                    <input
                      type="text"
                      value={prodOriginalPrice}
                      onChange={(e) => setProdOriginalPrice(e.target.value)}
                      placeholder="12,90"
                      className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-neutral-700 mb-1">
                      Preço de venda (R$) *
                    </label>
                    <input
                      type="text"
                      required
                      value={prodPrice}
                      onChange={(e) => setProdPrice(e.target.value)}
                      placeholder="8,90"
                      className="w-full px-3 py-2 text-sm font-bold text-red-600 border border-neutral-300 rounded-lg tabular-nums"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">
                    Descrição curta *
                  </label>
                  <textarea
                    rows={2}
                    required
                    value={prodDesc}
                    onChange={(e) => setProdDesc(e.target.value)}
                    placeholder="Sabor, cobertura, peso ou quantidade..."
                    className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg"
                  />
                </div>

                <div className="flex flex-wrap gap-4 pt-1 text-xs font-medium text-neutral-800">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={prodFeatured}
                      onChange={(e) => setProdFeatured(e.target.checked)}
                      className="rounded border-neutral-300 text-red-600"
                    />
                    Produto em destaque
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={prodPromo}
                      onChange={(e) => setProdPromo(e.target.checked)}
                      className="rounded border-neutral-300 text-red-600"
                    />
                    Mostrar em promoções
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={prodInStock}
                      onChange={(e) => setProdInStock(e.target.checked)}
                      className="rounded border-neutral-300 text-red-600"
                    />
                    Disponível em estoque
                  </label>
                </div>
              </div>

              {/* Right Column: Photo URL + Quick Gallery + Live Card Preview */}
              <div className="lg:col-span-5 space-y-4">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-1.5 text-xs font-bold text-neutral-800">
                      <ImageIcon className="w-3.5 h-3.5 text-red-600" />
                      URL da Foto do Produto
                    </label>
                    {prodImageUrl && (
                      <button
                        type="button"
                        onClick={() => {
                          setProdImageUrl('');
                          setProdImagePreviewError(false);
                        }}
                        className="text-[11px] font-semibold text-neutral-500 hover:text-red-600 cursor-pointer"
                      >
                        Limpar URL
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    value={prodImageUrl}
                    onChange={(e) => {
                      setProdImageUrl(e.target.value);
                      setProdImagePreviewError(false);
                    }}
                    placeholder="https://exemplo.com/foto-sorvete.jpg"
                    className="w-full px-3 py-2 text-xs border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600"
                  />
                  {prodImagePreviewError && prodImageUrl.trim() && (
                    <p className="text-[11px] text-amber-700 font-medium">
                      Não foi possível carregar essa URL. Verifique se é um link direto de imagem.
                    </p>
                  )}
                </div>

                <div>
                  <p className="text-[11px] font-semibold text-neutral-500 mb-1.5">
                    Ou toque para usar foto pronta Eskimó:
                  </p>
                  <div className="grid grid-cols-6 gap-1.5">
                    {IMAGE_GALLERY_OPTIONS.map((opt) => {
                      const active = prodImageUrl === opt.url;
                      return (
                        <button
                          key={opt.url}
                          type="button"
                          title={opt.label}
                          onClick={() => {
                            setProdImageUrl(opt.url);
                            setProdImagePreviewError(false);
                          }}
                          className={`aspect-square rounded-lg overflow-hidden border-2 transition-all cursor-pointer ${
                            active
                              ? 'border-red-600 ring-2 ring-red-600/30'
                              : 'border-neutral-200 hover:border-neutral-400'
                          }`}
                        >
                          <img
                            src={opt.url}
                            alt={opt.label}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Live Storefront Card Preview */}
                <div className="space-y-1.5">
                  <p className="text-[11px] font-semibold text-neutral-500">
                    Prévia na tela do cliente:
                  </p>
                  <div className="border border-neutral-200 rounded-xl overflow-hidden bg-white">
                    <div className="relative aspect-[4/3] bg-neutral-100">
                      {prodImageUrl.trim() && !prodImagePreviewError ? (
                        <img
                          src={prodImageUrl.trim()}
                          alt={prodName || 'Prévia do produto'}
                          referrerPolicy="no-referrer"
                          onError={() => setProdImagePreviewError(true)}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex flex-col items-center justify-center text-neutral-400 text-xs">
                          <ImageIcon className="w-6 h-6 mb-1" />
                          Prévia da foto
                        </div>
                      )}
                      {(() => {
                        const s = Math.max(0, Number(prodPrice.replace(',', '.')) || 0);
                        const o = Math.max(
                          s,
                          Number(prodOriginalPrice.replace(',', '.')) || s
                        );
                        const d =
                          o > s ? Math.min(95, Math.round(((o - s) / o) * 100)) : 0;
                        return d > 0 ? (
                          <div className="absolute top-2 left-2 bg-yellow-400 text-red-950 font-display font-extrabold text-[11px] px-2 py-0.5 rounded-md tabular-nums">
                            -{d}%
                          </div>
                        ) : null;
                      })()}
                    </div>
                    <div className="p-3 space-y-1">
                      <p className="text-[11px] text-neutral-500">
                        {productGroups.find((g) => g.slug === prodCat)?.name || prodCat}
                      </p>
                      <p className="font-display text-sm font-bold text-neutral-900 truncate">
                        {prodName || 'Nome do sorvete'}
                      </p>
                      <p className="font-display text-base font-extrabold text-red-600 tabular-nums">
                        {formatBRL(Math.max(0, Number(prodPrice.replace(',', '.')) || 0))}
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              <div className="lg:col-span-12 flex justify-end gap-2 pt-3 border-t border-neutral-100">
                <button
                  type="button"
                  onClick={() => setShowProductForm(false)}
                  className="px-4 py-2 text-xs font-semibold text-neutral-600 hover:text-neutral-900 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingProduct}
                  className="px-5 py-2.5 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-lg cursor-pointer"
                >
                  {savingProduct ? 'Salvando...' : 'Salvar Produto'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
