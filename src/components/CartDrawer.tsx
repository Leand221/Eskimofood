import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Banknote,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  LocateFixed,
  Lock,
  MapPin,
  MessageCircle,
  Minus,
  Plus,
  QrCode,
  ShoppingBag,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import { collection, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { DeliveryRadiusMap } from './DeliveryRadiusMap';
import { PAYMENT_LABELS } from '../data/catalog';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  buildAddressMapsUrl,
  buildCoordsMapsUrl,
  buildWhatsappOrderHandoff,
  formatBRL,
  formatCepBR,
  formatKm,
  formatPhoneBR,
  forwardGeocodeAddress,
  getFreeDeliverySummary,
  lookupCep,
  recognizeDeliveryFee,
  reverseGeocodeCoords,
} from '../lib/delivery';
import type {
  CartItem,
  DeliveryZone,
  PaymentMethod,
  StoreOpenStatus,
  StoreSettings,
} from '../types';

interface CartDrawerProps {
  open: boolean;
  onClose: () => void;
  items: CartItem[];
  onAdd: (product: CartItem['product']) => void;
  onDecrement: (productId: string) => void;
  onRemove: (productId: string) => void;
  onClearCart: () => void;
  zones: DeliveryZone[];
  settings: StoreSettings;
  storeStatus: StoreOpenStatus;
  connectedStoreWhatsapp?: string | null;
}

interface HandoffState {
  orderNumber: string;
  waUrl: string;
  message: string;
  total: number;
}

export function CartDrawer({
  open,
  onClose,
  items,
  onAdd,
  onDecrement,
  onRemove,
  onClearCart,
  zones,
  settings,
  storeStatus,
  connectedStoreWhatsapp,
}: CartDrawerProps) {
  const [customerName, setCustomerName] = useState('');
  const [customerWhatsapp, setCustomerWhatsapp] = useState('');
  const [addressCep, setAddressCep] = useState('');
  const [addressStreet, setAddressStreet] = useState('');
  const [addressNumber, setAddressNumber] = useState('');
  const [addressComplement, setAddressComplement] = useState('');
  const [addressNeighborhood, setAddressNeighborhood] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('pix');
  const [changeFor, setChangeFor] = useState('');
  const [cepLoading, setCepLoading] = useState(false);
  const [cepNote, setCepNote] = useState('');
  const [cepCity, setCepCity] = useState('');
  const [cepState, setCepState] = useState('');
  const [customerLat, setCustomerLat] = useState<number | null>(null);
  const [customerLng, setCustomerLng] = useState<number | null>(null);
  const [manualPinLocked, setManualPinLocked] = useState(false);
  const [locationCoords, setLocationCoords] = useState('');
  const [locationUrl, setLocationUrl] = useState('');
  const [locating, setLocating] = useState(false);
  const [locationNote, setLocationNote] = useState('');
  const [locationConfirmedInline, setLocationConfirmedInline] = useState(false);
  const [reviewStep, setReviewStep] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [handoff, setHandoff] = useState<HandoffState | null>(null);
  const [copied, setCopied] = useState(false);

  const subtotal = useMemo(
    () => items.reduce((sum, item) => sum + item.product.price * item.quantity, 0),
    [items]
  );

  const itemCount = useMemo(
    () => items.reduce((sum, item) => sum + item.quantity, 0),
    [items]
  );

  const freeSummary = useMemo(
    () => getFreeDeliverySummary(settings, zones),
    [settings, zones]
  );

  const deliveryInfo = useMemo(
    () =>
      recognizeDeliveryFee({
        neighborhood: addressNeighborhood,
        street: addressStreet,
        cep: addressCep,
        subtotal,
        itemCount,
        zones,
        settings,
        customerLat,
        customerLng,
        locationCoords,
      }),
    [
      addressNeighborhood,
      addressStreet,
      addressCep,
      subtotal,
      itemCount,
      zones,
      settings,
      customerLat,
      customerLng,
      locationCoords,
    ]
  );

  const total = subtotal + (items.length > 0 ? deliveryInfo.fee : 0);

  const missingForFreeDelivery =
    freeSummary.thresholdBRL > 0
      ? Math.max(0, freeSummary.thresholdBRL - subtotal)
      : 0;
  const missingQtyForFreeDelivery =
    freeSummary.minQty > 0 ? Math.max(0, freeSummary.minQty - itemCount) : 0;

  useEffect(() => {
    const digits = addressCep.replace(/\D/g, '');
    if (digits.length !== 8) {
      setCepNote('');
      setCepCity('');
      setCepState('');
      return;
    }

    let cancelled = false;
    setCepLoading(true);
    setCepNote('');

    lookupCep(digits).then((result) => {
      if (cancelled) return;
      setCepLoading(false);
      if (!result) {
        setCepNote('CEP não encontrado automaticamente; preencha seu bairro.');
        return;
      }
      if (result.logradouro) setAddressStreet(result.logradouro);
      if (result.bairro) setAddressNeighborhood(result.bairro);
      if (result.localidade) setCepCity(result.localidade);
      if (result.uf) setCepState(result.uf);
      setCepNote(
        `Endereço reconhecido${result.localidade ? ` (${result.localidade}/${result.uf})` : ''}.`
      );
    });

    return () => {
      cancelled = true;
    };
  }, [addressCep]);

  // Automatically geocode typed address when user hasn't pinned GPS yet so radius fee calculates
  useEffect(() => {
    if (manualPinLocked) return;
    const cepDigits = addressCep.replace(/\D/g, '');
    if (cepDigits.length !== 8 && addressStreet.trim().length < 3) return;

    let cancelled = false;
    const timer = setTimeout(async () => {
      const geo = await forwardGeocodeAddress({
        street: addressStreet.trim(),
        number: addressNumber.trim(),
        neighborhood: addressNeighborhood.trim(),
        city: cepCity,
        state: cepState,
        cep: cepDigits.length === 8 ? addressCep.trim() : undefined,
      });
      if (cancelled || !geo) return;
      setCustomerLat(geo.lat);
      setCustomerLng(geo.lng);
      setLocationCoords(`${geo.lat.toFixed(6)},${geo.lng.toFixed(6)}`);
      setLocationUrl(buildCoordsMapsUrl(geo.lat, geo.lng));
    }, 650);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    manualPinLocked,
    addressCep,
    addressStreet,
    addressNumber,
    addressNeighborhood,
    cepCity,
    cepState,
  ]);

  if (!open) return null;

  const hasStoreCoords =
    typeof settings.storeLat === 'number' &&
    Number.isFinite(settings.storeLat) &&
    typeof settings.storeLng === 'number' &&
    Number.isFinite(settings.storeLng);

  const previewLocationUrl =
    locationUrl ||
    (addressCep.replace(/\D/g, '').length === 8 &&
    addressStreet.trim() &&
    addressNumber.trim() &&
    addressNeighborhood.trim()
      ? buildAddressMapsUrl({
          street: addressStreet.trim(),
          number: addressNumber.trim(),
          neighborhood: addressNeighborhood.trim(),
          cep: addressCep.trim(),
        })
      : '');

  function handleCloseDrawer() {
    setHandoff(null);
    setReviewStep(false);
    setCopied(false);
    setFormError('');
    onClose();
  }

  async function handleCustomerMapAdjust(lat: number, lng: number) {
    setManualPinLocked(true);
    setCustomerLat(lat);
    setCustomerLng(lng);
    const coords = `${lat.toFixed(6)},${lng.toFixed(6)}`;
    setLocationCoords(coords);
    setLocationUrl(buildCoordsMapsUrl(lat, lng));
    setLocationConfirmedInline(false);
    setLocationNote('Ponto ajustado no mapa! Confirme os dados abaixo.');

    const rev = await reverseGeocodeCoords(lat, lng);
    if (rev) {
      if (rev.cep && rev.cep.replace(/\D/g, '').length === 8) {
        setAddressCep(rev.cep);
      }
      if (rev.street) setAddressStreet(rev.street);
      if (rev.number) setAddressNumber(rev.number);
      if (rev.neighborhood) setAddressNeighborhood(rev.neighborhood);
    }
  }

  function handleGetLocation() {
    if (!navigator.geolocation) {
      setLocationNote('Geolocalização não disponível neste navegador.');
      return;
    }
    setLocating(true);
    setLocationConfirmedInline(false);
    setLocationNote('Obtendo localização GPS...');
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords;
        const coords = `${latitude.toFixed(6)},${longitude.toFixed(6)}`;
        const url = buildCoordsMapsUrl(latitude, longitude);
        setManualPinLocked(true);
        setCustomerLat(latitude);
        setCustomerLng(longitude);
        setLocationCoords(coords);
        setLocationUrl(url);
        setLocationNote('Localização GPS capturada! Confira o mapa e confirme seus dados abaixo.');

        const rev = await reverseGeocodeCoords(latitude, longitude);
        if (rev) {
          if (rev.cep && rev.cep.replace(/\D/g, '').length === 8) {
            setAddressCep(rev.cep);
          }
          if (rev.street && !addressStreet) setAddressStreet(rev.street);
          if (rev.number && !addressNumber) setAddressNumber(rev.number);
          if (rev.neighborhood && !addressNeighborhood) {
            setAddressNeighborhood(rev.neighborhood);
          }
        }
        setLocating(false);
      },
      () => {
        setLocating(false);
        setLocationNote(
          'Permissão de GPS negada. Preencha o CEP/endereço ou toque no mapa abaixo para marcar onde você está.'
        );
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  }

  async function handleCopyMessage() {
    if (!handoff) return;
    try {
      await navigator.clipboard.writeText(handoff.message);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // Ignore clipboard failure
    }
  }

  function validateOrderForm(): boolean {
    setFormError('');

    if (!storeStatus.isOpen) {
      setFormError(`${storeStatus.statusLabel}. ${storeStatus.detailLabel}`);
      return false;
    }

    if (items.length === 0) {
      setFormError('Adicione pelo menos um sorvete antes de finalizar.');
      return false;
    }

    const cleanName = customerName.trim();
    const cleanPhoneDigits = customerWhatsapp.replace(/\D/g, '');
    const cleanCepDigits = addressCep.replace(/\D/g, '');
    const cleanStreet = addressStreet.trim();
    const cleanNumber = addressNumber.trim();
    const cleanNeighborhood = addressNeighborhood.trim();
    const cleanReference = addressComplement.trim();

    if (cleanName.length < 2) {
      setFormError('Informe seu nome completo para o pedido.');
      return false;
    }
    if (cleanPhoneDigits.length < 10) {
      setFormError('Informe seu número de WhatsApp com DDD.');
      return false;
    }
    if (cleanCepDigits.length !== 8) {
      setFormError('O CEP é obrigatório (informe os 8 dígitos do CEP).');
      return false;
    }
    if (cleanStreet.length < 2 || cleanNumber.length < 1 || cleanNeighborhood.length < 2) {
      setFormError('Preencha bairro, rua e número para a entrega.');
      return false;
    }
    if (cleanReference.length < 2) {
      setFormError('Informe o ponto de referência ou tipo de imóvel (Casa, Apto, etc.).');
      return false;
    }
    if (locationCoords && !locationConfirmedInline) {
      setFormError('Confirme os dados da localização capturada marcando a caixa de confirmação.');
      return false;
    }
    if (paymentMethod === 'dinheiro' && changeFor.trim().length < 1) {
      setFormError('Informe para quanto precisa de troco ou toque em "Não preciso de troco".');
      return false;
    }

    return true;
  }

  function handleProceedToReview(e: React.FormEvent) {
    e.preventDefault();
    if (!validateOrderForm()) return;
    setReviewStep(true);
  }

  async function handleConfirmAndSubmit() {
    if (!validateOrderForm()) {
      setReviewStep(false);
      return;
    }

    const cleanName = customerName.trim();
    const cleanStreet = addressStreet.trim();
    const cleanNumber = addressNumber.trim();
    const cleanNeighborhood = addressNeighborhood.trim();
    const cleanReference = addressComplement.trim();

    const finalLocationUrl =
      locationUrl ||
      buildAddressMapsUrl({
        street: cleanStreet,
        number: cleanNumber,
        neighborhood: cleanNeighborhood,
        cep: addressCep.trim(),
      });

    setSubmitting(true);
    const orderRef = doc(collection(db, 'orders'));
    const orderNumber = `ESK-${Math.floor(1000 + Math.random() * 9000)}`;

    const orderItems = items.slice(0, 30).map((it) => ({
      productId: it.product.id,
      name: it.product.name.slice(0, 100),
      quantity: it.quantity,
      unitPrice: Number(it.product.price.toFixed(2)),
      imageUrl: it.product.imageUrl.slice(0, 1200),
    }));

    const storeWhatsappNumber =
      (settings.storeWhatsapp && settings.storeWhatsapp.trim()) ||
      connectedStoreWhatsapp ||
      '';

    const addressLine = `${cleanStreet}, ${cleanNumber} — ${cleanReference}`;

    const waHandoff = buildWhatsappOrderHandoff({
      storeWhatsapp: storeWhatsappNumber,
      orderNumber,
      customerName: cleanName,
      customerWhatsapp: customerWhatsapp.trim(),
      items: orderItems,
      subtotal,
      deliveryFee: deliveryInfo.fee,
      total,
      paymentLabel: PAYMENT_LABELS[paymentMethod] || paymentMethod,
      changeFor: paymentMethod === 'dinheiro' ? changeFor.trim() : '',
      addressLine,
      cep: addressCep.trim(),
      neighborhood: cleanNeighborhood,
      recognizedZone: deliveryInfo.zoneName,
      estimatedMinutes: deliveryInfo.estimatedMinutes,
      locationUrl: finalLocationUrl,
      locationCoords,
    });

    try {
      await setDoc(orderRef, {
        orderNumber,
        customerName: cleanName.slice(0, 100),
        customerWhatsapp: customerWhatsapp.trim().slice(0, 25),
        addressStreet: cleanStreet.slice(0, 150),
        addressNumber: cleanNumber.slice(0, 20),
        addressComplement: cleanReference.slice(0, 100),
        addressNeighborhood: cleanNeighborhood.slice(0, 100),
        addressCep: addressCep.trim().slice(0, 12),
        recognizedZone: deliveryInfo.zoneName.slice(0, 100),
        locationCoords: locationCoords.slice(0, 60),
        locationUrl: finalLocationUrl.slice(0, 300),
        items: orderItems,
        subtotal: Number(subtotal.toFixed(2)),
        deliveryFee: Number(deliveryInfo.fee.toFixed(2)),
        total: Number(total.toFixed(2)),
        paymentMethod,
        changeFor: paymentMethod === 'dinheiro' ? changeFor.trim().slice(0, 40) : '',
        status: 'pending',
        estimatedMinutes: deliveryInfo.estimatedMinutes.slice(0, 30),
        whatsappSent: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      onClearCart();
      setReviewStep(false);
      setHandoff({
        orderNumber,
        waUrl: waHandoff.waUrl,
        message: waHandoff.message,
        total,
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `orders/${orderRef.id}`);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-stretch justify-end bg-neutral-950/55 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Sacola, endereço obrigatório e confirmação do pedido"
    >
      <div className="relative w-full sm:max-w-xl bg-white h-[92dvh] sm:h-full rounded-t-3xl sm:rounded-none flex flex-col shadow-2xl border-t sm:border-t-0 sm:border-l border-neutral-200 overflow-hidden">
        <div className="sm:hidden w-10 h-1.5 bg-neutral-300 rounded-full mx-auto mt-2.5 mb-0.5 shrink-0" />
        <div className="flex items-center justify-between px-5 sm:px-6 py-3.5 sm:py-4 border-b border-neutral-200">
          <div className="flex items-center gap-2.5">
            {handoff ? (
              <MessageCircle className="w-5 h-5 text-green-600" />
            ) : (
              <ShoppingBag className="w-5 h-5 text-red-600" />
            )}
            <h2 className="font-display text-base sm:text-lg font-bold text-neutral-900">
              {handoff
                ? 'Continue no WhatsApp'
                : reviewStep
                  ? 'Confirmar Dados do Pedido'
                  : 'Endereço e Pagamento'}
            </h2>
          </div>
          <button
            type="button"
            onClick={handleCloseDrawer}
            aria-label="Fechar sacola"
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-neutral-500 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {!storeStatus.isOpen && !handoff && (
            <div className="p-4 rounded-2xl bg-red-50 border border-red-200 flex items-start gap-3 text-red-900">
              <Lock className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <div className="text-xs space-y-1">
                <p className="font-display font-extrabold text-sm text-red-800">
                  {storeStatus.statusLabel}
                </p>
                <p className="text-red-700 leading-relaxed">
                  {storeStatus.detailLabel} O site continua no ar para consulta, mas novos pedidos estão pausados até a reabertura.
                </p>
              </div>
            </div>
          )}
          {handoff ? (
            <div className="py-6 space-y-6">
              <div className="text-center space-y-2.5">
                <div className="w-16 h-16 mx-auto rounded-full bg-green-100 text-green-700 flex items-center justify-center">
                  <CheckCircle2 className="w-8 h-8" />
                </div>
                <p className="text-xs font-bold text-green-700 uppercase tracking-wide">
                  Pedido #{handoff.orderNumber} confirmado
                </p>
                <h3 className="font-display text-xl font-extrabold text-neutral-900">
                  Agora é tudo pelo WhatsApp!
                </h3>
                <p className="text-sm text-neutral-600 max-w-md mx-auto leading-relaxed">
                  Toque no botão abaixo para abrir o WhatsApp com seus sorvetes, endereço, localização GPS e pagamento já preenchidos.
                </p>
              </div>

              <div className="bg-neutral-50 border border-neutral-200 rounded-2xl p-4 space-y-2">
                <div className="flex items-center justify-between text-xs text-neutral-600">
                  <span>Resumo pronto para envio</span>
                  <span className="font-display font-bold text-sm text-red-600 tabular-nums">
                    {formatBRL(handoff.total)}
                  </span>
                </div>
                <pre className="text-[11px] text-neutral-700 whitespace-pre-wrap font-sans leading-relaxed max-h-48 overflow-y-auto bg-white border border-neutral-200 rounded-xl p-3">
                  {handoff.message}
                </pre>
              </div>

              <div className="space-y-2.5">
                <a
                  href={handoff.waUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-3.5 bg-green-600 hover:bg-green-700 text-white font-display font-extrabold text-sm rounded-xl transition-colors"
                >
                  <MessageCircle className="w-5 h-5" />
                  Abrir Conversa no WhatsApp Agora
                  <ExternalLink className="w-4 h-4" />
                </a>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={handleCopyMessage}
                    className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-neutral-100 hover:bg-neutral-200 text-neutral-800 text-xs font-bold rounded-xl transition-colors cursor-pointer"
                  >
                    {copied ? (
                      <>
                        <Check className="w-4 h-4 text-green-600" />
                        Resumo Copiado!
                      </>
                    ) : (
                      <>
                        <Copy className="w-4 h-4" />
                        Copiar Resumo
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleCloseDrawer}
                    className="min-h-[44px] px-4 py-2.5 border border-neutral-200 hover:bg-neutral-50 text-neutral-700 text-xs font-bold rounded-xl transition-colors cursor-pointer"
                  >
                    Fazer Novo Pedido
                  </button>
                </div>
              </div>
            </div>
          ) : items.length === 0 ? (
            <div className="py-16 text-center">
              <div className="w-14 h-14 mx-auto mb-4 rounded-full bg-red-50 text-red-600 flex items-center justify-center">
                <ShoppingBag className="w-6 h-6" />
              </div>
              <p className="font-display text-base font-semibold text-neutral-900 mb-1">
                Sua sacola está vazia
              </p>
              <p className="text-sm text-neutral-500">
                Toque em qualquer sorvete na tela inicial para escolher seus produtos.
              </p>
            </div>
          ) : reviewStep ? (
            <div className="space-y-5">
              <div className="bg-yellow-50 border border-yellow-300 rounded-2xl p-4 space-y-1">
                <p className="font-display text-sm font-bold text-neutral-900">
                  Confira todos os seus dados antes de enviar
                </p>
                <p className="text-xs text-neutral-700">
                  Verifique seu nome, WhatsApp, endereço, localização no mapa e forma de pagamento.
                </p>
              </div>

              <div className="border border-neutral-200 rounded-2xl divide-y divide-neutral-100 text-sm">
                <div className="p-4 space-y-1">
                  <p className="text-xs font-semibold text-neutral-500">Cliente</p>
                  <p className="font-semibold text-neutral-900">{customerName.trim()}</p>
                  <p className="text-xs text-neutral-700 tabular-nums">{customerWhatsapp.trim()}</p>
                </div>

                <div className="p-4 space-y-1.5">
                  <p className="text-xs font-semibold text-neutral-500">
                    Endereço e Localização Confirmada
                  </p>
                  <p className="font-semibold text-neutral-900">
                    {addressStreet.trim()}, {addressNumber.trim()}
                  </p>
                  <p className="text-xs text-neutral-700">
                    Referência: {addressComplement.trim()}
                  </p>
                  <p className="text-xs text-neutral-700 tabular-nums">
                    Bairro: {addressNeighborhood.trim()} · CEP: {addressCep.trim()}
                  </p>
                  {locationCoords && (
                    <p className="text-xs font-medium text-green-700 tabular-nums">
                      GPS capturado: {locationCoords}
                    </p>
                  )}
                  {previewLocationUrl && (
                    <a
                      href={previewLocationUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-bold text-red-600 hover:underline pt-1"
                    >
                      <MapPin className="w-3.5 h-3.5" />
                      Ver ponto no Google Maps
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>

                <div className="p-4 space-y-1">
                  <p className="text-xs font-semibold text-neutral-500">
                    Pagamento na entrega
                  </p>
                  <p className="font-semibold text-neutral-900">
                    {PAYMENT_LABELS[paymentMethod]}
                    {paymentMethod === 'dinheiro' && changeFor.trim()
                      ? ` · Troco: ${changeFor.trim()}`
                      : ''}
                  </p>
                </div>

                <div className="p-4 space-y-2">
                  <p className="text-xs font-semibold text-neutral-500">Itens selecionados</p>
                  <ul className="space-y-1 text-xs text-neutral-800">
                    {items.map(({ product, quantity }) => (
                      <li key={product.id} className="flex justify-between gap-2">
                        <span>
                          <strong className="tabular-nums">{quantity}x</strong> {product.name}
                        </span>
                        <span className="tabular-nums font-medium">
                          {formatBRL(product.price * quantity)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          ) : (
            <>
              {freeSummary.hasAnyRule && (
                <div
                  className={`rounded-xl p-3.5 text-xs border space-y-1 ${
                    deliveryInfo.isFreeDelivery
                      ? 'bg-green-50 border-green-200 text-green-900'
                      : 'bg-yellow-50 border-yellow-300/80 text-neutral-800'
                  }`}
                >
                  {deliveryInfo.isFreeDelivery ? (
                    <span className="font-bold text-green-800 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-green-600 shrink-0" />
                      {deliveryInfo.freeReason === 'neighborhood'
                        ? 'Entrega GRÁTIS garantida pelo seu bairro!'
                        : deliveryInfo.freeReason === 'quantity'
                          ? `Entrega GRÁTIS liberada (${itemCount} itens no pedido)!`
                          : 'Parabéns! Você ganhou entrega GRÁTIS neste pedido.'}
                    </span>
                  ) : (
                    <>
                      <p className="font-bold text-red-700 flex items-center gap-1.5">
                        <Truck className="w-4 h-4 shrink-0" />
                        Como ganhar Entrega Grátis:
                      </p>
                      <div className="space-y-0.5 text-neutral-700">
                        {freeSummary.minQty > 0 && (
                          <p>
                            • Faltam{' '}
                            <strong className="text-red-700 tabular-nums">
                              {missingQtyForFreeDelivery}{' '}
                              {missingQtyForFreeDelivery === 1 ? 'item' : 'itens'}
                            </strong>{' '}
                            (grátis a partir de {freeSummary.minQty} itens)
                          </p>
                        )}
                        {freeSummary.thresholdBRL > 0 && (
                          <p>
                            • Ou adicione{' '}
                            <strong className="text-red-700 tabular-nums">
                              {formatBRL(missingForFreeDelivery)}
                            </strong>{' '}
                            (acima de {formatBRL(freeSummary.thresholdBRL)})
                          </p>
                        )}
                        {freeSummary.neighborhoods.length > 0 && (
                          <p>
                            • Ou entrega grátis nos bairros:{' '}
                            <strong className="text-neutral-900">
                              {freeSummary.neighborhoods.join(', ')}
                            </strong>
                          </p>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}

              <ul className="divide-y divide-neutral-100 border border-neutral-200 rounded-xl overflow-hidden">
                {items.map(({ product, quantity }) => (
                  <li
                    key={product.id}
                    className="flex items-center gap-3 p-3.5 bg-white"
                  >
                    <img
                      src={product.imageUrl}
                      alt={product.name}
                      referrerPolicy="no-referrer"
                      className="w-14 h-14 rounded-lg object-cover bg-neutral-100 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-neutral-900 truncate">
                        {product.name}
                      </p>
                      <p className="text-xs text-neutral-500 tabular-nums">
                        {formatBRL(product.price)} cada
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onDecrement(product.id)}
                        aria-label={`Diminuir ${product.name}`}
                        className="w-7 h-7 flex items-center justify-center rounded-md border border-neutral-200 text-neutral-700 hover:bg-neutral-100 cursor-pointer"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="min-w-[20px] text-center text-sm font-semibold tabular-nums">
                        {quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => onAdd(product)}
                        aria-label={`Aumentar ${product.name}`}
                        className="w-7 h-7 flex items-center justify-center rounded-md border border-neutral-200 text-neutral-700 hover:bg-neutral-100 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemove(product.id)}
                        aria-label={`Remover ${product.name}`}
                        className="w-7 h-7 flex items-center justify-center rounded-md text-neutral-400 hover:text-red-600 cursor-pointer ml-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>

              <form id="checkout-form" onSubmit={handleProceedToReview} className="space-y-5">
                <div className="space-y-3">
                  <h3 className="font-display text-sm font-bold text-neutral-900">
                    1. Seus dados obrigatórios *
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-neutral-700 mb-1">
                        Nome completo *
                      </label>
                      <input
                        type="text"
                        required
                        minLength={2}
                        value={customerName}
                        onChange={(e) => setCustomerName(e.target.value)}
                        placeholder="Ex: Maria Oliveira"
                        className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-neutral-700 mb-1">
                        WhatsApp (com DDD) *
                      </label>
                      <input
                        type="tel"
                        required
                        minLength={14}
                        value={customerWhatsapp}
                        onChange={(e) => setCustomerWhatsapp(formatPhoneBR(e.target.value))}
                        placeholder="(11) 99999-8888"
                        className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600 tabular-nums"
                      />
                    </div>
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-display text-sm font-bold text-neutral-900">
                      2. Localização e Endereço Completo *
                    </h3>
                    {cepLoading && (
                      <span className="text-xs text-red-600 font-medium">
                        Buscando CEP...
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={handleGetLocation}
                    disabled={locating}
                    className={`w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
                      locationCoords
                        ? 'bg-green-50 border-green-300 text-green-800'
                        : 'bg-yellow-400 hover:bg-yellow-300 border-yellow-500/40 text-red-950'
                    }`}
                  >
                    <LocateFixed className="w-4 h-4 shrink-0" />
                    <span>
                      {locating
                        ? 'Pegando sua localização GPS...'
                        : locationCoords
                          ? `Localização GPS capturada (${locationCoords})`
                          : 'Pegar minha localização atual (GPS)'}
                    </span>
                  </button>

                  {locationNote && (
                    <p className="text-xs text-neutral-600">{locationNote}</p>
                  )}

                  {(hasStoreCoords || (customerLat !== null && customerLng !== null)) && (
                    <div className="space-y-1.5">
                      <DeliveryRadiusMap
                        mode="customer"
                        storeLat={settings.storeLat}
                        storeLng={settings.storeLng}
                        customerLat={customerLat}
                        customerLng={customerLng}
                        zones={zones}
                        heightClassName="h-[200px]"
                        onCustomerLocationChange={handleCustomerMapAdjust}
                      />
                      <p className="text-[11px] text-neutral-500">
                        Toque no mapa ou arraste o pino verde para ajustar sua localização exata.
                      </p>
                    </div>
                  )}

                  {locationCoords && (
                    <div className="bg-green-50 border border-green-200 rounded-xl p-3.5 space-y-2.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-green-900">
                          Localização no mapa — confirme os dados detectados:
                        </span>
                        {locationUrl && (
                          <a
                            href={locationUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-bold text-green-800 hover:underline shrink-0"
                          >
                            Ver no Maps
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                      <p className="text-green-900">
                        {addressStreet || 'Rua não preenchida'}
                        {addressNumber ? `, ${addressNumber}` : ''}
                        {addressNeighborhood ? ` · ${addressNeighborhood}` : ''}
                        {addressCep ? ` · CEP ${addressCep}` : ''}
                      </p>
                      {typeof deliveryInfo.distanceKm === 'number' && (
                        <p className="text-green-800 font-semibold tabular-nums">
                          Distância da loja: {formatKm(deliveryInfo.distanceKm)} · Taxa calculada:{' '}
                          {deliveryInfo.fee === 0 ? 'Grátis' : formatBRL(deliveryInfo.fee)}
                        </p>
                      )}
                      <label className="flex items-center gap-2 font-semibold text-green-950 cursor-pointer pt-0.5">
                        <input
                          type="checkbox"
                          checked={locationConfirmedInline}
                          onChange={(e) => setLocationConfirmedInline(e.target.checked)}
                          className="rounded border-green-500 text-green-600"
                        />
                        Confirmo que o endereço e a localização estão corretos
                      </label>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-neutral-700 mb-1">
                        CEP *
                      </label>
                      <input
                        type="text"
                        required
                        minLength={9}
                        value={addressCep}
                        onChange={(e) => {
                          setManualPinLocked(false);
                          setAddressCep(formatCepBR(e.target.value));
                        }}
                        placeholder="01001-000"
                        className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600 tabular-nums"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-neutral-700 mb-1">
                        Bairro *
                      </label>
                      <input
                        type="text"
                        required
                        minLength={2}
                        value={addressNeighborhood}
                        onChange={(e) => setAddressNeighborhood(e.target.value)}
                        placeholder="Ex: Centro, Moema, Vila Nova..."
                        className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600"
                      />
                    </div>
                  </div>

                  {cepNote && (
                    <p className="text-xs text-neutral-600">{cepNote}</p>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                    <div className="sm:col-span-3">
                      <label className="block text-xs font-medium text-neutral-700 mb-1">
                        Rua / Avenida *
                      </label>
                      <input
                        type="text"
                        required
                        minLength={2}
                        value={addressStreet}
                        onChange={(e) => setAddressStreet(e.target.value)}
                        placeholder="Rua das Flores"
                        className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-neutral-700 mb-1">
                        Número *
                      </label>
                      <input
                        type="text"
                        required
                        minLength={1}
                        value={addressNumber}
                        onChange={(e) => setAddressNumber(e.target.value)}
                        placeholder="120"
                        className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600 tabular-nums"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-neutral-700 mb-1">
                      Ponto de referência / Casa ou Apto *
                    </label>
                    <input
                      type="text"
                      required
                      minLength={2}
                      value={addressComplement}
                      onChange={(e) => setAddressComplement(e.target.value)}
                      placeholder="Ex: Casa portão amarelo, Apto 42..."
                      className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-3 p-3 bg-neutral-50 border border-neutral-200 rounded-xl text-xs">
                    <div className="flex items-center gap-2 text-neutral-700 min-w-0">
                      <MapPin className="w-4 h-4 text-red-600 shrink-0" />
                      <div className="truncate">
                        <span className="font-semibold text-neutral-900">
                          {deliveryInfo.zoneName}
                        </span>
                        <span className="mx-1.5 text-neutral-400">·</span>
                        <span>Previsão: {deliveryInfo.estimatedMinutes}</span>
                      </div>
                    </div>
                    <span className="font-display font-bold text-sm text-neutral-900 tabular-nums shrink-0">
                      {deliveryInfo.fee === 0 ? 'Grátis' : formatBRL(deliveryInfo.fee)}
                    </span>
                  </div>
                </div>

                <div className="space-y-3">
                  <div>
                    <h3 className="font-display text-sm font-bold text-neutral-900">
                      3. Pagamento somente na entrega *
                    </h3>
                    <p className="text-xs text-neutral-500 mt-0.5">
                      Você só paga ao receber seus sorvetes Eskimó em casa.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {[
                      {
                        id: 'pix' as PaymentMethod,
                        label: 'Pix na entrega',
                        desc: 'QR Code na hora com o entregador',
                        icon: QrCode,
                      },
                      {
                        id: 'credito' as PaymentMethod,
                        label: 'Maquininha — Crédito',
                        desc: 'Levamos a maquininha até você',
                        icon: CreditCard,
                      },
                      {
                        id: 'debito' as PaymentMethod,
                        label: 'Maquininha — Débito',
                        desc: 'Aproxime ou insira na entrega',
                        icon: CreditCard,
                      },
                      {
                        id: 'dinheiro' as PaymentMethod,
                        label: 'Dinheiro',
                        desc: 'Pague em espécie ao receber',
                        icon: Banknote,
                      },
                    ].map((option) => {
                      const Icon = option.icon;
                      const active = paymentMethod === option.id;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          onClick={() => setPaymentMethod(option.id)}
                          className={`flex items-start gap-2.5 p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                            active
                              ? 'border-red-600 bg-red-50/70 text-neutral-900'
                              : 'border-neutral-200 bg-white text-neutral-700 hover:border-neutral-300'
                          }`}
                        >
                          <Icon
                            className={`w-4 h-4 mt-0.5 shrink-0 ${
                              active ? 'text-red-600' : 'text-neutral-400'
                            }`}
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-neutral-900">
                              {option.label}
                            </div>
                            <div className="text-[11px] text-neutral-500 mt-0.5">
                              {option.desc}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {paymentMethod === 'dinheiro' && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label className="block text-xs font-medium text-neutral-700">
                          Troco para quanto? *
                        </label>
                        <button
                          type="button"
                          onClick={() => setChangeFor('Não preciso de troco')}
                          className="text-[11px] font-semibold text-red-600 hover:underline cursor-pointer"
                        >
                          Não preciso de troco
                        </button>
                      </div>
                      <input
                        type="text"
                        required
                        value={changeFor}
                        onChange={(e) => setChangeFor(e.target.value)}
                        placeholder="Ex: R$ 50,00 ou Não preciso de troco"
                        className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600"
                      />
                    </div>
                  )}
                </div>

                {formError && (
                  <p className="text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    {formError}
                  </p>
                )}
              </form>
            </>
          )}
        </div>

        {items.length > 0 && !handoff && (
          <div className="border-t border-neutral-200 bg-neutral-50 px-6 py-4 space-y-3">
            <div className="space-y-1.5 text-sm">
              <div className="flex justify-between text-neutral-600">
                <span>Subtotal dos sorvetes</span>
                <span className="tabular-nums font-medium">{formatBRL(subtotal)}</span>
              </div>
              <div className="flex justify-between text-neutral-600">
                <span className="flex items-center gap-1.5">
                  <Truck className="w-3.5 h-3.5 text-red-600" />
                  Entrega ({deliveryInfo.zoneName})
                </span>
                <span className="tabular-nums font-medium">
                  {deliveryInfo.fee === 0 ? 'Grátis' : formatBRL(deliveryInfo.fee)}
                </span>
              </div>
              <div className="flex justify-between font-display text-base font-bold text-neutral-900 pt-1.5 border-t border-neutral-200">
                <span>Total a pagar na entrega</span>
                <span className="tabular-nums text-red-600">{formatBRL(total)}</span>
              </div>
            </div>

            {reviewStep ? (
              <div className="flex gap-2.5">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setReviewStep(false)}
                  className="min-h-[48px] inline-flex items-center justify-center gap-1.5 px-4 py-3 border border-neutral-300 bg-white hover:bg-neutral-100 text-neutral-800 text-xs sm:text-sm font-bold rounded-xl transition-colors cursor-pointer whitespace-nowrap"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Editar
                </button>
                <button
                  type="button"
                  disabled={submitting || !storeStatus.isOpen}
                  onClick={handleConfirmAndSubmit}
                  className="flex-1 min-h-[48px] inline-flex items-center justify-center gap-2 py-3 px-5 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white font-display font-extrabold text-sm rounded-xl transition-colors cursor-pointer"
                >
                  <MessageCircle className="w-4 h-4" />
                  {!storeStatus.isOpen
                    ? 'Loja fechada no momento'
                    : submitting
                      ? 'Enviando pedido...'
                      : `Confirmar Dados e Ir ao WhatsApp`}
                </button>
              </div>
            ) : (
              <button
                type="submit"
                form="checkout-form"
                disabled={!storeStatus.isOpen}
                className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 py-3.5 px-5 bg-red-600 hover:bg-red-700 disabled:bg-neutral-300 disabled:text-neutral-600 disabled:cursor-not-allowed text-white font-display font-extrabold text-sm rounded-xl transition-colors cursor-pointer"
              >
                {storeStatus.isOpen
                  ? `Revisar e Confirmar Dados · ${formatBRL(total)}`
                  : 'Loja fechada — Pedidos pausados'}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
