export type ProductCategory = string;

export interface ProductGroup {
  id: string;
  name: string;
  slug: string;
  sortOrder: number;
  active: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type PaymentMethod = 'dinheiro' | 'credito' | 'debito' | 'pix';

export type OrderStatus =
  | 'pending'
  | 'accepted'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled';

export interface Product {
  id: string;
  name: string;
  description: string;
  category: ProductCategory;
  price: number;
  originalPrice: number;
  discountPercent: number;
  imageUrl: string;
  isFeatured: boolean;
  isPromo: boolean;
  inStock: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CartItem {
  product: Product;
  quantity: number;
}

export interface OrderItem {
  productId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  imageUrl: string;
}

export interface OrderRecord {
  id: string;
  orderNumber: string;
  customerName: string;
  customerWhatsapp: string;
  addressStreet: string;
  addressNumber: string;
  addressComplement: string;
  addressNeighborhood: string;
  addressCep: string;
  recognizedZone: string;
  locationCoords: string;
  locationUrl: string;
  items: OrderItem[];
  subtotal: number;
  deliveryFee: number;
  total: number;
  paymentMethod: PaymentMethod;
  changeFor: string;
  status: OrderStatus;
  estimatedMinutes: string;
  whatsappSent: boolean;
  createdAt?: { seconds: number; nanoseconds: number } | Date | null;
  updatedAt?: { seconds: number; nanoseconds: number } | Date | null;
}

export interface DeliveryZone {
  id: string;
  name: string;
  neighborhoods: string[];
  cepPrefixes: string[];
  fee: number;
  estimatedMinutes: number;
  maxKm?: number;
  color?: string;
  active: boolean;
  updatedAt?: unknown;
}

export interface StoreSettings {
  storeName: string;
  storeWhatsapp?: string;
  freeDeliveryThreshold: number;
  freeDeliveryMinQty?: number;
  freeDeliveryNeighborhoods?: string[];
  departureOnlyFee?: number;
  departureOnlyNeighborhoods?: string[];
  blockedNeighborhoods?: string[];
  blockedCities?: string[];
  defaultDeliveryFee: number;
  defaultEstimatedMinutes: string;
  storeLat?: number | null;
  storeLng?: number | null;
  storeAddress?: string;
  fuelPricePerLiter?: number;
  kmPerLiter?: number;
  openingTime?: string;
  closingTime?: string;
  scheduleEnabled?: boolean;
  manualClosed?: boolean;
  closedMessage?: string;
  updatedAt?: unknown;
}

export interface StoreOpenStatus {
  isOpen: boolean;
  reason: 'open' | 'manual' | 'outside_hours';
  statusLabel: string;
  detailLabel: string;
  openingTime: string;
  closingTime: string;
  scheduleEnabled: boolean;
  manualClosed: boolean;
}

export interface DeliveryRecognitionResult {
  fee: number;
  zoneName: string;
  estimatedMinutes: string;
  isFreeDelivery: boolean;
  matchedBy:
    | 'blocked'
    | 'radius'
    | 'out_of_radius'
    | 'departure'
    | 'neighborhood'
    | 'cep'
    | 'quantity'
    | 'threshold'
    | 'default';
  freeReason?: 'neighborhood' | 'quantity' | 'threshold';
  isBlocked?: boolean;
  blockedReason?: 'neighborhood' | 'city';
  blockedName?: string;
  distanceKm?: number | null;
  matchedRadiusKm?: number | null;
}

export type WhatsAppProviderMode = 'baileys' | 'evolution';

export interface WhatsAppState {
  mode?: WhatsAppProviderMode;
  status: 'disconnected' | 'connecting' | 'qr' | 'connected' | 'error';
  qrDataUrl: string | null;
  pairingCode?: string | null;
  phoneNumber: string | null;
  pushName: string | null;
  lastError: string | null;
  detail?: string | null;
  updatedAt: number;
}

export interface WhatsAppGatewayConfigSummary {
  mode: WhatsAppProviderMode;
  apiUrl: string;
  instanceName: string;
  hasApiKey: boolean;
  apiKeyPreview: string;
}
