import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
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
  Pencil,
  Plus,
  QrCode,
  ShoppingBag,
  Trash2,
  Truck,
  User,
  X,
} from 'lucide-react';
import { collection, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { DeliveryRadiusMap } from './DeliveryRadiusMap';
import { PAYMENT_LABELS } from '../lib/catalog';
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

type CheckoutStep = 1 | 2 | 3 | 4 | 5;

const CHECKOUT_STEPS: { id: CheckoutStep; shortLabel: string; title: string }[] = [
  { id: 1, shortLabel: 'Sacola', title: '1. Revise sua sacola' },
  { id: 2, shortLabel: 'Dados', title: '2. Quem vai receber?' },
  { id: 3, shortLabel: 'Entrega', title: '3. Onde vamos entregar?' },
  { id: 4, shortLabel: 'Pagamento', title: '4. Pagamento na entrega' },
  { id: 5, shortLabel: 'Confirmar', title: '5. Confira tudo antes de enviar' },
];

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
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const [step, setStep] = useState<CheckoutStep>(1);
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
        city: cepCity,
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
      cepCity,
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
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [step, handoff]);

  useEffect(() => {
    if (items.length === 0 && !handoff) {
      setStep(1);
    }
  }, [items.length, handoff]);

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
        setCepNote('CEP não encontrado automaticamente — digite sua rua e bairro abaixo.');
        return;
      }
      if (result.logradouro) setAddressStreet(result.logradouro);
      if (result.bairro) setAddressNeighborhood(result.bairro);
      if (result.localidade) setCepCity(result.localidade);
      if (result.uf) setCepState(result.uf);
      setCepNote(
        `Endereço preenchido automaticamente${result.localidade ? ` (${result.localidade}/${result.uf})` : ''}. Agora confira o número e a referência.`
      );
    });

    return () => {
      cancelled = true;
    };
  }, [addressCep]);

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
    setStep(1);
    setCopied(false);
    setFormError('');
    onClose();
  }

  function goToStep(targetStep: CheckoutStep) {
    setFormError('');
    setStep(targetStep);
  }

  async function handleCustomerMapAdjust(lat: number, lng: number) {
    setManualPinLocked(true);
    setCustomerLat(lat);
    setCustomerLng(lng);
    const coords = `${lat.toFixed(6)},${lng.toFixed(6)}`;
    setLocationCoords(coords);
    setLocationUrl(buildCoordsMapsUrl(lat, lng));
    setLocationConfirmedInline(false);
    setLocationNote('Pino ajustado no mapa! Agora confira os dados abaixo e marque a confirmação.');

    const rev = await reverseGeocodeCoords(lat, lng);
    if (rev) {
      if (rev.cep && rev.cep.replace(/\D/g, '').length === 8) {
        setAddressCep(rev.cep);
      }
      if (rev.street) setAddressStreet(rev.street);
      if (rev.number) setAddressNumber(rev.number);
      if (rev.neighborhood) setAddressNeighborhood(rev.neighborhood);
      if (rev.city) setCepCity(rev.city);
    }
  }

  function handleGetLocation() {
    if (!navigator.geolocation) {
      setLocationNote('Geolocalização não disponível neste navegador. Preencha seu CEP abaixo.');
      return;
    }
    setLocating(true);
    setLocationConfirmedInline(false);
    setLocationNote('Buscando sua localização pelo GPS...');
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
        setLocationNote('Localização capturada! Confira os campos preenchidos e marque a caixa de confirmação.');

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
          if (rev.city && !cepCity) setCepCity(rev.city);
        }
        setLocating(false);
      },
      () => {
        setLocating(false);
        setLocationNote(
          'Não foi possível acessar o GPS. Sem problemas: digite seu CEP ou toque no mapa abaixo.'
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

  function validateStep2(): boolean {
    setFormError('');
    const cleanName = customerName.trim();
    const cleanPhoneDigits = customerWhatsapp.replace(/\D/g, '');
    if (cleanName.length < 2) {
      setFormError('Digite seu nome completo para sabermos quem vai receber.');
      return false;
    }
    if (cleanPhoneDigits.length < 10) {
      setFormError('Digite seu número de WhatsApp com DDD (ex: 11 99999-8888).');
      return false;
    }
    return true;
  }

  function validateStep3(): boolean {
    setFormError('');
    const cleanCepDigits = addressCep.replace(/\D/g, '');
    const cleanStreet = addressStreet.trim();
    const cleanNumber = addressNumber.trim();
    const cleanNeighborhood = addressNeighborhood.trim();
    const cleanReference = addressComplement.trim();

    if (cleanCepDigits.length !== 8) {
      setFormError('Informe os 8 dígitos do CEP para calcular a entrega.');
      return false;
    }
    if (cleanNeighborhood.length < 2) {
      setFormError('Informe o nome do seu bairro.');
      return false;
    }
    if (cleanStreet.length < 2) {
      setFormError('Informe o nome da sua rua ou avenida.');
      return false;
    }
    if (cleanNumber.length < 1) {
      setFormError('Informe o número do imóvel (ou "S/N" se não houver).');
      return false;
    }
    if (cleanReference.length < 2) {
      setFormError('Informe um ponto de referência ou se é casa/apartamento.');
      return false;
    }
    if (locationCoords && !locationConfirmedInline) {
      setFormError(
        'Marque a caixinha verde confirmando que o endereço e o ponto no mapa estão corretos.'
      );
      return false;
    }
    if (deliveryInfo.isBlocked) {
      setFormError(
        deliveryInfo.blockedReason === 'city'
          ? `No momento não realizamos entregas na cidade "${deliveryInfo.blockedName}".`
          : `No momento não realizamos entregas no bairro "${deliveryInfo.blockedName}".`
      );
      return false;
    }
    return true;
  }

  function validateStep4(): boolean {
    setFormError('');
    if (paymentMethod === 'dinheiro' && changeFor.trim().length < 1) {
      setFormError('Escolha uma opção de troco ou toque em "Não preciso de troco".');
      return false;
    }
    return true;
  }

  function validateAllBeforeSubmit(): boolean {
    if (!storeStatus.isOpen) {
      setFormError(`${storeStatus.statusLabel}. ${storeStatus.detailLabel}`);
      return false;
    }
    if (items.length === 0) {
      setFormError('Adicione pelo menos um sorvete antes de finalizar.');
      return false;
    }
    if (!validateStep2()) {
      setStep(2);
      return false;
    }
    if (!validateStep3()) {
      setStep(3);
      return false;
    }
    if (!validateStep4()) {
      setStep(4);
      return false;
    }
    return true;
  }

  function handleNextStep() {
    setFormError('');
    if (!storeStatus.isOpen) {
      setFormError(`${storeStatus.statusLabel}. ${storeStatus.detailLabel}`);
      return;
    }
    if (step === 1) {
      if (items.length === 0) {
        setFormError('Escolha pelo menos um sorvete antes de continuar.');
        return;
      }
      setStep(2);
      return;
    }
    if (step === 2) {
      if (validateStep2()) setStep(3);
      return;
    }
    if (step === 3) {
      if (validateStep3()) setStep(4);
      return;
    }
    if (step === 4) {
      if (validateStep4()) setStep(5);
    }
  }

  function handleStepTabClick(target: CheckoutStep) {
    if (target <= step) {
      goToStep(target);
      return;
    }
    if (step === 1) {
      if (items.length === 0) return;
      if (target === 2) {
        goToStep(2);
        return;
      }
      if (!validateStep2()) {
        setStep(2);
        return;
      }
    }
    if (step <= 2 && target >= 3) {
      if (!validateStep2()) {
        setStep(2);
        return;
      }
      if (target === 3) {
        goToStep(3);
        return;
      }
    }
    if (step <= 3 && target >= 4) {
      if (!validateStep3()) {
        setStep(3);
        return;
      }
      if (target === 4) {
        goToStep(4);
        return;
      }
    }
    if (step <= 4 && target === 5) {
      if (!validateStep4()) {
        setStep(4);
        return;
      }
      goToStep(5);
    }
  }

  async function handleConfirmAndSubmit() {
    if (!validateAllBeforeSubmit()) return;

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
      setStep(1);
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

  const currentStepMeta =
    CHECKOUT_STEPS.find((s) => s.id === step) || CHECKOUT_STEPS[0];

  return (
    <div
      className="fixed inset-0 z-50 flex items-stretch justify-end bg-neutral-950/60 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Finalização do pedido passo a passo"
    >
      <div className="relative w-full sm:max-w-xl bg-white h-dvh sm:h-full flex flex-col shadow-2xl sm:border-l border-neutral-200 overflow-hidden">
        {/* Compact Guided Top Bar */}
        <div className="shrink-0 bg-white border-b border-neutral-200">
          <div className="flex items-center justify-between gap-2 px-4 sm:px-6 h-14">
            <div className="flex items-center gap-2 min-w-0">
              {!handoff && items.length > 0 && step > 1 ? (
                <button
                  type="button"
                  onClick={() => goToStep((step - 1) as CheckoutStep)}
                  aria-label="Voltar para etapa anterior"
                  className="min-w-[44px] min-h-[44px] -ml-2 flex items-center justify-center rounded-xl text-neutral-700 hover:bg-neutral-100 cursor-pointer shrink-0"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
              ) : handoff ? (
                <MessageCircle className="w-5 h-5 text-green-600 shrink-0" />
              ) : (
                <ShoppingBag className="w-5 h-5 text-red-600 shrink-0" />
              )}

              <div className="min-w-0">
                <h2 className="font-display text-base sm:text-lg font-extrabold text-neutral-900 truncate">
                  {handoff ? 'Finalize no WhatsApp' : currentStepMeta.title}
                </h2>
              </div>
            </div>

            <button
              type="button"
              onClick={handleCloseDrawer}
              aria-label="Fechar sacola"
              className="min-w-[44px] min-h-[44px] -mr-2 flex items-center justify-center rounded-xl text-neutral-500 hover:text-neutral-900 hover:bg-neutral-100 transition-colors cursor-pointer shrink-0"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Didactic Step Bar */}
          {!handoff && items.length > 0 && (
            <nav
              aria-label="Etapas do pedido"
              className="grid grid-cols-5 border-t border-neutral-100 bg-neutral-50/70"
            >
              {CHECKOUT_STEPS.map((s) => {
                const isActive = step === s.id;
                const isCompleted = step > s.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => handleStepTabClick(s.id)}
                    className={`min-h-[40px] px-1 py-1.5 flex flex-col items-center justify-center gap-0.5 text-[11px] font-bold transition-colors border-b-2 cursor-pointer ${
                      isActive
                        ? 'border-red-600 text-red-600 bg-white'
                        : isCompleted
                          ? 'border-emerald-500 text-emerald-700 hover:bg-neutral-100/80'
                          : 'border-transparent text-neutral-400'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1 leading-none tabular-nums">
                      {isCompleted ? (
                        <Check className="w-3 h-3 text-emerald-600" />
                      ) : (
                        <span>{s.id}.</span>
                      )}
                      <span className="truncate">{s.shortLabel}</span>
                    </span>
                  </button>
                );
              })}
            </nav>
          )}
        </div>

        {/* Spacious Scrollable Step Body */}
        <div
          ref={scrollContainerRef}
          className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-5"
        >
          {!storeStatus.isOpen && !handoff && (
            <div className="p-4 rounded-2xl bg-red-50 border border-red-200 flex items-start gap-3 text-red-900">
              <Lock className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <div className="text-xs sm:text-sm space-y-1">
                <p className="font-display font-extrabold text-red-800">
                  {storeStatus.statusLabel}
                </p>
                <p className="text-red-700 leading-relaxed">
                  {storeStatus.detailLabel} O site continua no ar para consulta, mas novos pedidos estão pausados até a reabertura.
                </p>
              </div>
            </div>
          )}

          {handoff ? (
            <div className="py-4 sm:py-6 space-y-6">
              <div className="text-center space-y-2.5">
                <div className="w-16 h-16 mx-auto rounded-full bg-green-100 text-green-700 flex items-center justify-center">
                  <CheckCircle2 className="w-8 h-8" />
                </div>
                <p className="text-xs font-bold text-green-700 uppercase tracking-wide tabular-nums">
                  Pedido #{handoff.orderNumber} registrado
                </p>
                <h3 className="font-display text-2xl font-extrabold text-neutral-900">
                  Falta só 1 toque no WhatsApp!
                </h3>
                <p className="text-sm text-neutral-600 max-w-md mx-auto leading-relaxed">
                  Toque no botão verde abaixo para enviar seu pedido pronto para a nossa loja no WhatsApp.
                </p>
              </div>

              <div className="bg-neutral-50 border border-neutral-200 rounded-2xl p-4 space-y-2.5">
                <div className="flex items-center justify-between text-xs text-neutral-600">
                  <span className="font-semibold">Mensagem já montada</span>
                  <span className="font-display font-extrabold text-base text-red-600 tabular-nums">
                    {formatBRL(handoff.total)}
                  </span>
                </div>
                <pre className="text-xs text-neutral-700 whitespace-pre-wrap font-sans leading-relaxed max-h-52 overflow-y-auto bg-white border border-neutral-200 rounded-xl p-3.5">
                  {handoff.message}
                </pre>
              </div>

              <div className="space-y-3">
                <a
                  href={handoff.waUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full min-h-[52px] inline-flex items-center justify-center gap-2.5 px-5 py-3.5 bg-green-600 hover:bg-green-700 active:scale-[0.99] text-white font-display font-extrabold text-base rounded-2xl transition-all shadow-sm"
                >
                  <MessageCircle className="w-5 h-5" />
                  Abrir Conversa no WhatsApp
                  <ExternalLink className="w-4 h-4" />
                </a>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={handleCopyMessage}
                    className="min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-neutral-100 hover:bg-neutral-200 text-neutral-800 text-xs sm:text-sm font-bold rounded-xl transition-colors cursor-pointer"
                  >
                    {copied ? (
                      <>
                        <Check className="w-4 h-4 text-green-600" />
                        Copiado!
                      </>
                    ) : (
                      <>
                        <Copy className="w-4 h-4" />
                        Copiar texto
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleCloseDrawer}
                    className="min-h-[48px] px-4 py-2.5 border border-neutral-200 hover:bg-neutral-50 text-neutral-700 text-xs sm:text-sm font-bold rounded-xl transition-colors cursor-pointer"
                  >
                    Voltar ao cardápio
                  </button>
                </div>
              </div>
            </div>
          ) : items.length === 0 ? (
            <div className="py-16 text-center space-y-4">
              <div className="w-16 h-16 mx-auto rounded-full bg-red-50 text-red-600 flex items-center justify-center">
                <ShoppingBag className="w-7 h-7" />
              </div>
              <div className="space-y-1">
                <p className="font-display text-lg font-bold text-neutral-900">
                  Sua sacola está vazia
                </p>
                <p className="text-sm text-neutral-500 max-w-xs mx-auto">
                  Escolha seus sorvetes no cardápio e depois preencha seu endereço em poucos passos.
                </p>
              </div>
              <button
                type="button"
                onClick={handleCloseDrawer}
                className="min-h-[48px] px-6 py-3 bg-red-600 hover:bg-red-700 text-white font-display font-bold text-sm rounded-xl cursor-pointer"
              >
                Escolher Sorvetes
              </button>
            </div>
          ) : step === 1 ? (
            /* STEP 1: SACOLA */
            <div className="space-y-4">
              <p className="text-sm text-neutral-600 leading-relaxed">
                Confira as quantidades escolhidas. Na próxima etapa vamos pedir apenas seu nome, endereço e pagamento.
              </p>

              {freeSummary.hasAnyRule && (
                <div
                  className={`rounded-2xl p-4 text-xs sm:text-sm border space-y-1.5 ${
                    deliveryInfo.isFreeDelivery
                      ? 'bg-green-50 border-green-200 text-green-900'
                      : 'bg-yellow-50 border-yellow-300/90 text-neutral-800'
                  }`}
                >
                  {deliveryInfo.isFreeDelivery ? (
                    <span className="font-bold text-green-800 flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-green-600 shrink-0" />
                      {deliveryInfo.freeReason === 'neighborhood'
                        ? 'Entrega GRÁTIS garantida pelo seu bairro!'
                        : deliveryInfo.freeReason === 'quantity'
                          ? `Entrega GRÁTIS liberada (${itemCount} itens na sacola)!`
                          : 'Parabéns! Você ganhou entrega GRÁTIS neste pedido.'}
                    </span>
                  ) : (
                    <>
                      <p className="font-bold text-red-700 flex items-center gap-2">
                        <Truck className="w-4 h-4 shrink-0" />
                        Como ganhar Entrega Grátis:
                      </p>
                      <div className="space-y-1 text-neutral-700">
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

              <ul className="divide-y divide-neutral-100 border border-neutral-200 rounded-2xl overflow-hidden">
                {items.map(({ product, quantity }) => (
                  <li
                    key={product.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 bg-white"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <img
                        src={product.imageUrl}
                        alt={product.name}
                        referrerPolicy="no-referrer"
                        className="w-16 h-16 rounded-xl object-cover bg-neutral-100 shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm sm:text-base font-bold text-neutral-900 line-clamp-2">
                          {product.name}
                        </p>
                        <p className="text-xs sm:text-sm text-neutral-500 mt-0.5 tabular-nums">
                          {formatBRL(product.price)} cada · Total:{' '}
                          <strong className="text-red-600">
                            {formatBRL(product.price * quantity)}
                          </strong>
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-2 pt-1 sm:pt-0">
                      <div className="flex items-center bg-neutral-100 rounded-xl p-1">
                        <button
                          type="button"
                          onClick={() => onDecrement(product.id)}
                          aria-label={`Diminuir ${product.name}`}
                          className="w-10 h-10 flex items-center justify-center rounded-lg bg-white text-neutral-800 hover:bg-neutral-50 shadow-xs cursor-pointer"
                        >
                          <Minus className="w-4 h-4" />
                        </button>
                        <span className="min-w-[36px] text-center text-base font-extrabold text-neutral-900 tabular-nums">
                          {quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => onAdd(product)}
                          aria-label={`Aumentar ${product.name}`}
                          className="w-10 h-10 flex items-center justify-center rounded-lg bg-white text-neutral-800 hover:bg-neutral-50 shadow-xs cursor-pointer"
                        >
                          <Plus className="w-4 h-4" />
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => onRemove(product.id)}
                        aria-label={`Remover ${product.name}`}
                        className="w-11 h-11 flex items-center justify-center rounded-xl text-neutral-400 hover:text-red-600 hover:bg-red-50 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>

              <div className="flex items-center justify-between bg-neutral-50 border border-neutral-200 rounded-2xl px-4 py-3.5 text-sm">
                <span className="text-neutral-600 font-medium">
                  Subtotal ({itemCount} {itemCount === 1 ? 'sorvete' : 'sorvetes'})
                </span>
                <span className="font-display font-extrabold text-base text-neutral-900 tabular-nums">
                  {formatBRL(subtotal)}
                </span>
              </div>

              <button
                type="button"
                onClick={handleCloseDrawer}
                className="w-full min-h-[44px] text-xs sm:text-sm font-bold text-red-600 hover:bg-red-50 rounded-xl transition-colors cursor-pointer"
              >
                + Adicionar mais sabores do cardápio
              </button>
            </div>
          ) : step === 2 ? (
            /* STEP 2: SEUS DADOS */
            <div className="space-y-5">
              <div className="bg-yellow-50 border border-yellow-300/80 rounded-2xl p-4 flex items-start gap-3">
                <User className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                <div className="text-xs sm:text-sm text-neutral-700 leading-relaxed">
                  <p className="font-bold text-neutral-900">
                    Para quem vamos entregar?
                  </p>
                  <p className="mt-0.5">
                    Informe seu nome e WhatsApp para confirmarmos o pedido e avisarmos quando sair para entrega.
                  </p>
                </div>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-bold text-neutral-900 mb-1.5">
                    Seu nome completo *
                  </label>
                  <input
                    type="text"
                    autoComplete="name"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="Ex: Maria Oliveira"
                    className="w-full min-h-[48px] px-4 py-3 text-base sm:text-sm border border-neutral-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-red-600"
                  />
                </div>

                <div>
                  <label className="block text-sm font-bold text-neutral-900 mb-1.5">
                    Seu WhatsApp (com DDD) *
                  </label>
                  <input
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    value={customerWhatsapp}
                    onChange={(e) => setCustomerWhatsapp(formatPhoneBR(e.target.value))}
                    placeholder="(11) 99999-8888"
                    className="w-full min-h-[48px] px-4 py-3 text-base sm:text-sm border border-neutral-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-red-600 tabular-nums"
                  />
                  <p className="text-xs text-neutral-500 mt-1.5">
                    Exemplo: digite os 11 números com DDD — formatamos automaticamente.
                  </p>
                </div>
              </div>
            </div>
          ) : step === 3 ? (
            /* STEP 3: LOCALIZAÇÃO E ENDEREÇO */
            <div className="space-y-5">
              <div className="bg-yellow-50 border border-yellow-300/80 rounded-2xl p-4 space-y-2.5">
                <p className="text-xs sm:text-sm font-bold text-neutral-900">
                  Passo rápido: marque sua casa ou digite o CEP
                </p>
                <p className="text-xs text-neutral-700 leading-relaxed">
                  Use o botão amarelo de GPS para preencher sozinho, ou digite seu CEP logo abaixo que completamos a rua e calculamos a taxa na hora.
                </p>
                <button
                  type="button"
                  onClick={handleGetLocation}
                  disabled={locating}
                  className={`w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl border text-sm font-extrabold transition-colors cursor-pointer ${
                    locationCoords
                      ? 'bg-green-600 text-white border-green-700'
                      : 'bg-yellow-400 hover:bg-yellow-300 border-yellow-500/50 text-red-950'
                  }`}
                >
                  <LocateFixed className="w-5 h-5 shrink-0" />
                  <span>
                    {locating
                      ? 'Buscando GPS...'
                      : locationCoords
                        ? 'Localização GPS capturada!'
                        : 'Usar minha localização atual (GPS)'}
                  </span>
                </button>
                {locationNote && (
                  <p className="text-xs font-medium text-neutral-800">{locationNote}</p>
                )}
              </div>

              {(hasStoreCoords || (customerLat !== null && customerLng !== null)) && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-bold text-neutral-700">
                      Mapa da entrega (toque ou arraste o pino verde):
                    </p>
                  </div>
                  <DeliveryRadiusMap
                    mode="customer"
                    storeLat={settings.storeLat}
                    storeLng={settings.storeLng}
                    customerLat={customerLat}
                    customerLng={customerLng}
                    zones={zones}
                    heightClassName="h-[210px]"
                    onCustomerLocationChange={handleCustomerMapAdjust}
                  />
                </div>
              )}

              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-sm font-bold text-neutral-900">
                        CEP *
                      </label>
                      {cepLoading && (
                        <span className="text-xs font-semibold text-red-600">
                          Buscando...
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={addressCep}
                      onChange={(e) => {
                        setManualPinLocked(false);
                        setAddressCep(formatCepBR(e.target.value));
                      }}
                      placeholder="01001-000"
                      className="w-full min-h-[48px] px-4 py-3 text-base sm:text-sm border border-neutral-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-red-600 tabular-nums"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-bold text-neutral-900 mb-1.5">
                      Bairro *
                    </label>
                    <input
                      type="text"
                      value={addressNeighborhood}
                      onChange={(e) => setAddressNeighborhood(e.target.value)}
                      placeholder="Ex: Centro"
                      className="w-full min-h-[48px] px-4 py-3 text-base sm:text-sm border border-neutral-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-red-600"
                    />
                  </div>
                </div>

                {cepNote && (
                  <p className="text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl px-3.5 py-2.5">
                    {cepNote}
                  </p>
                )}

                <div className="grid grid-cols-3 gap-3">
                  <div className="col-span-2">
                    <label className="block text-sm font-bold text-neutral-900 mb-1.5">
                      Rua / Avenida *
                    </label>
                    <input
                      type="text"
                      value={addressStreet}
                      onChange={(e) => setAddressStreet(e.target.value)}
                      placeholder="Rua das Flores"
                      className="w-full min-h-[48px] px-4 py-3 text-base sm:text-sm border border-neutral-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-red-600"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-bold text-neutral-900 mb-1.5">
                      Número *
                    </label>
                    <input
                      type="text"
                      value={addressNumber}
                      onChange={(e) => setAddressNumber(e.target.value)}
                      placeholder="120"
                      className="w-full min-h-[48px] px-3 py-3 text-base sm:text-sm border border-neutral-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-red-600 tabular-nums"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-bold text-neutral-900 mb-1.5">
                    Casa, Apto e Ponto de Referência *
                  </label>
                  <input
                    type="text"
                    value={addressComplement}
                    onChange={(e) => setAddressComplement(e.target.value)}
                    placeholder="Ex: Casa portão amarelo, em frente à praça"
                    className="w-full min-h-[48px] px-4 py-3 text-base sm:text-sm border border-neutral-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-red-600"
                  />
                </div>
                <div>
                  <label className="block text-sm font-bold text-neutral-900 mb-1.5">
                    Cidade <span className="text-xs font-normal text-neutral-500">(preenchida pelo CEP)</span>
                  </label>
                  <input
                    type="text"
                    value={cepCity}
                    onChange={(e) => setCepCity(e.target.value)}
                    placeholder="Ex: Chapecó"
                    className="w-full min-h-[44px] px-4 py-2.5 text-base sm:text-sm border border-neutral-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-red-600"
                  />
                </div>
              </div>

              {/* Delivery Fee Preview or Blocked Warning */}
              {deliveryInfo.isBlocked ? (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 p-4 bg-red-50 border-2 border-red-300 rounded-2xl text-red-900"
                >
                  <MapPin className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                  <div className="text-xs sm:text-sm">
                    <p className="font-extrabold">Área fora da entrega</p>
                    <p className="mt-0.5">
                      {deliveryInfo.blockedReason === 'city'
                        ? `Não realizamos entregas na cidade "${deliveryInfo.blockedName}".`
                        : `Não realizamos entregas no bairro "${deliveryInfo.blockedName}".`}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3 p-4 bg-neutral-50 border border-neutral-200 rounded-2xl">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <MapPin className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                    <div className="text-xs sm:text-sm min-w-0">
                      <p className="font-bold text-neutral-900 truncate">
                        {deliveryInfo.zoneName}
                      </p>
                      <p className="text-neutral-600 mt-0.5">
                        Previsão: {deliveryInfo.estimatedMinutes}
                        {typeof deliveryInfo.distanceKm === 'number'
                          ? ` · ${formatKm(deliveryInfo.distanceKm)}`
                          : ''}
                      </p>
                    </div>
                  </div>
                  <span className="font-display font-extrabold text-base text-red-600 tabular-nums shrink-0">
                    {deliveryInfo.fee === 0 ? 'Grátis' : formatBRL(deliveryInfo.fee)}
                  </span>
                </div>
              )}

              {locationCoords && (
                <div className="bg-green-50 border-2 border-green-300 rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs sm:text-sm font-extrabold text-green-950">
                      Localização detectada no mapa
                    </span>
                    {locationUrl && (
                      <a
                        href={locationUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-bold text-green-800 hover:underline shrink-0"
                      >
                        Abrir Maps
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                  <p className="text-xs text-green-900 leading-relaxed">
                    {addressStreet || 'Rua não informada'}
                    {addressNumber ? `, ${addressNumber}` : ''}
                    {addressNeighborhood ? ` · ${addressNeighborhood}` : ''}
                    {addressCep ? ` · CEP ${addressCep}` : ''}
                  </p>
                  <label className="flex items-center gap-3 min-h-[44px] px-3.5 py-2.5 bg-white rounded-xl border border-green-300 font-bold text-xs sm:text-sm text-green-950 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={locationConfirmedInline}
                      onChange={(e) => setLocationConfirmedInline(e.target.checked)}
                      className="w-5 h-5 rounded border-green-600 text-green-600 shrink-0"
                    />
                    <span>Confirmo que o endereço e a localização no mapa estão corretos</span>
                  </label>
                </div>
              )}
            </div>
          ) : step === 4 ? (
            /* STEP 4: PAGAMENTO NA ENTREGA */
            <div className="space-y-5">
              <div className="bg-neutral-50 border border-neutral-200 rounded-2xl p-4">
                <p className="font-display text-sm font-bold text-neutral-900">
                  Você só paga quando o entregador chegar
                </p>
                <p className="text-xs sm:text-sm text-neutral-600 mt-1 leading-relaxed">
                  Escolha abaixo como prefere pagar na porta da sua casa. Não pedimos cartão aqui no site.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3">
                {[
                  {
                    id: 'pix' as PaymentMethod,
                    label: 'Pix na entrega',
                    desc: 'Chave ou QR Code direto com o entregador',
                    icon: QrCode,
                  },
                  {
                    id: 'credito' as PaymentMethod,
                    label: 'Maquininha — Cartão de Crédito',
                    desc: 'Levamos a maquininha sem fio até você',
                    icon: CreditCard,
                  },
                  {
                    id: 'debito' as PaymentMethod,
                    label: 'Maquininha — Cartão de Débito',
                    desc: 'Aproxime ou insira seu cartão na entrega',
                    icon: CreditCard,
                  },
                  {
                    id: 'dinheiro' as PaymentMethod,
                    label: 'Dinheiro',
                    desc: 'Pagamento em notas com opção de troco',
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
                      className={`flex items-center gap-3.5 min-h-[64px] p-4 rounded-2xl border-2 text-left transition-colors cursor-pointer ${
                        active
                          ? 'border-red-600 bg-red-50/70 text-neutral-900'
                          : 'border-neutral-200 bg-white text-neutral-700 hover:border-neutral-300'
                      }`}
                    >
                      <div
                        className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                          active
                            ? 'bg-red-600 text-white'
                            : 'bg-neutral-100 text-neutral-500'
                        }`}
                      >
                        <Icon className="w-5 h-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm sm:text-base font-bold text-neutral-900">
                          {option.label}
                        </div>
                        <div className="text-xs text-neutral-600 mt-0.5">
                          {option.desc}
                        </div>
                      </div>
                      {active && (
                        <CheckCircle2 className="w-5 h-5 text-red-600 shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>

              {paymentMethod === 'dinheiro' && (
                <div className="bg-yellow-50 border border-yellow-300 rounded-2xl p-4 space-y-3">
                  <div>
                    <label className="block text-sm font-bold text-neutral-900">
                      Vai precisar de troco para qual nota? *
                    </label>
                    <p className="text-xs text-neutral-600 mt-0.5">
                      Toque em uma opção rápida abaixo ou digite o valor.
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {[
                      'Não preciso de troco',
                      'Troco para R$ 20',
                      'Troco para R$ 50',
                      'Troco para R$ 100',
                    ].map((preset) => {
                      const isPresetActive = changeFor === preset;
                      return (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setChangeFor(preset)}
                          className={`min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                            isPresetActive
                              ? 'bg-red-600 text-white border-red-600'
                              : 'bg-white text-neutral-800 border-neutral-300 hover:border-red-400'
                          }`}
                        >
                          {preset}
                        </button>
                      );
                    })}
                  </div>

                  <input
                    type="text"
                    value={changeFor}
                    onChange={(e) => setChangeFor(e.target.value)}
                    placeholder="Ou digite: Ex: R$ 40,00"
                    className="w-full min-h-[48px] px-4 py-3 text-base sm:text-sm border border-neutral-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-red-600"
                  />
                </div>
              )}
            </div>
          ) : (
            /* STEP 5: REVISAR E CONFIRMAR */
            <div className="space-y-4">
              <div className="bg-yellow-50 border border-yellow-300 rounded-2xl p-4 space-y-1">
                <p className="font-display text-sm font-bold text-neutral-900">
                  Confira seu resumo final
                </p>
                <p className="text-xs sm:text-sm text-neutral-700 leading-relaxed">
                  Se precisar mudar algo, toque em <strong>Alterar</strong>. Depois é só enviar direto para nosso WhatsApp.
                </p>
              </div>

              <div className="border border-neutral-200 rounded-2xl divide-y divide-neutral-100 text-sm bg-white">
                <div className="p-4 flex items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <p className="text-xs font-semibold text-neutral-500">Quem recebe</p>
                    <p className="font-bold text-neutral-900">{customerName.trim()}</p>
                    <p className="text-xs text-neutral-700 tabular-nums">
                      {customerWhatsapp.trim()}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => goToStep(2)}
                    className="min-h-[36px] px-3 inline-flex items-center gap-1 text-xs font-bold text-red-600 hover:bg-red-50 rounded-lg cursor-pointer shrink-0"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    Alterar
                  </button>
                </div>

                <div className="p-4 flex items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <p className="text-xs font-semibold text-neutral-500">
                      Endereço de entrega
                    </p>
                    <p className="font-bold text-neutral-900">
                      {addressStreet.trim()}, {addressNumber.trim()}
                    </p>
                    <p className="text-xs text-neutral-700">
                      {addressComplement.trim()}
                    </p>
                    <p className="text-xs text-neutral-700 tabular-nums">
                      Bairro {addressNeighborhood.trim()} · CEP {addressCep.trim()}
                    </p>
                    {previewLocationUrl && (
                      <a
                        href={previewLocationUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-bold text-red-600 hover:underline pt-1"
                      >
                        <MapPin className="w-3.5 h-3.5" />
                        Ver pino no mapa
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => goToStep(3)}
                    className="min-h-[36px] px-3 inline-flex items-center gap-1 text-xs font-bold text-red-600 hover:bg-red-50 rounded-lg cursor-pointer shrink-0"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    Alterar
                  </button>
                </div>

                <div className="p-4 flex items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <p className="text-xs font-semibold text-neutral-500">
                      Pagamento na entrega
                    </p>
                    <p className="font-bold text-neutral-900">
                      {PAYMENT_LABELS[paymentMethod]}
                    </p>
                    {paymentMethod === 'dinheiro' && changeFor.trim() && (
                      <p className="text-xs text-neutral-700">{changeFor.trim()}</p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => goToStep(4)}
                    className="min-h-[36px] px-3 inline-flex items-center gap-1 text-xs font-bold text-red-600 hover:bg-red-50 rounded-lg cursor-pointer shrink-0"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    Alterar
                  </button>
                </div>

                <div className="p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-neutral-500">
                      Itens ({itemCount})
                    </p>
                    <button
                      type="button"
                      onClick={() => goToStep(1)}
                      className="min-h-[32px] px-2.5 inline-flex items-center gap-1 text-xs font-bold text-red-600 hover:bg-red-50 rounded-lg cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Editar
                    </button>
                  </div>
                  <ul className="space-y-1.5 text-xs sm:text-sm text-neutral-800">
                    {items.map(({ product, quantity }) => (
                      <li key={product.id} className="flex justify-between gap-2">
                        <span>
                          <strong className="tabular-nums">{quantity}x</strong> {product.name}
                        </span>
                        <span className="tabular-nums font-semibold shrink-0">
                          {formatBRL(product.price * quantity)}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <div className="pt-2.5 border-t border-neutral-100 space-y-1 text-xs sm:text-sm">
                    <div className="flex justify-between text-neutral-600">
                      <span>Subtotal</span>
                      <span className="tabular-nums font-medium">{formatBRL(subtotal)}</span>
                    </div>
                    <div className="flex justify-between text-neutral-600">
                      <span>Entrega ({deliveryInfo.zoneName})</span>
                      <span className="tabular-nums font-medium">
                        {deliveryInfo.fee === 0 ? 'Grátis' : formatBRL(deliveryInfo.fee)}
                      </span>
                    </div>
                    <div className="flex justify-between font-display text-base font-extrabold text-neutral-900 pt-1">
                      <span>Total a pagar na entrega</span>
                      <span className="tabular-nums text-red-600">{formatBRL(total)}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {formError && !handoff && (
            <div
              role="alert"
              className="text-xs sm:text-sm font-semibold text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-3 leading-relaxed"
            >
              {formError}
            </div>
          )}
        </div>

        {/* Sleek Bottom Action Bar (Maximizes Mobile Scroll Viewport) */}
        {items.length > 0 && !handoff && (
          <div className="shrink-0 border-t border-neutral-200 bg-white px-4 sm:px-6 py-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-xs sm:text-sm">
              <span className="text-neutral-600 font-medium truncate">
                {step >= 3
                  ? `Total com entrega (${deliveryInfo.fee === 0 ? 'Grátis' : formatBRL(deliveryInfo.fee)})`
                  : `Subtotal (${itemCount} ${itemCount === 1 ? 'item' : 'itens'})`}
              </span>
              <span className="font-display text-base sm:text-lg font-extrabold text-red-600 tabular-nums shrink-0">
                {formatBRL(step >= 3 ? total : subtotal)}
              </span>
            </div>

            {step < 5 ? (
              <div className="flex items-center gap-2.5">
                {step > 1 && (
                  <button
                    type="button"
                    onClick={() => goToStep((step - 1) as CheckoutStep)}
                    className="min-h-[48px] px-4 inline-flex items-center justify-center gap-1.5 border border-neutral-300 bg-white hover:bg-neutral-50 text-neutral-800 text-sm font-bold rounded-xl cursor-pointer shrink-0"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    Voltar
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleNextStep}
                  disabled={!storeStatus.isOpen || (step === 3 && deliveryInfo.isBlocked)}
                  className="flex-1 min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-3 bg-red-600 hover:bg-red-700 active:scale-[0.99] disabled:bg-neutral-300 disabled:text-neutral-600 disabled:cursor-not-allowed text-white font-display font-extrabold text-sm sm:text-base rounded-xl transition-all cursor-pointer"
                >
                  {!storeStatus.isOpen ? (
                    'Loja fechada no momento'
                  ) : step === 3 && deliveryInfo.isBlocked ? (
                    'Área fora da entrega'
                  ) : step === 1 ? (
                    <>
                      Continuar · Seus Dados
                      <ArrowRight className="w-4 h-4" />
                    </>
                  ) : step === 2 ? (
                    <>
                      Continuar · Endereço
                      <ArrowRight className="w-4 h-4" />
                    </>
                  ) : step === 3 ? (
                    <>
                      Continuar · Pagamento
                      <ArrowRight className="w-4 h-4" />
                    </>
                  ) : (
                    <>
                      Revisar Pedido Completo
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => goToStep(4)}
                  className="min-h-[48px] px-4 inline-flex items-center justify-center gap-1.5 border border-neutral-300 bg-white hover:bg-neutral-50 text-neutral-800 text-sm font-bold rounded-xl cursor-pointer shrink-0"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Voltar
                </button>
                <button
                  type="button"
                  disabled={submitting || !storeStatus.isOpen || deliveryInfo.isBlocked}
                  onClick={handleConfirmAndSubmit}
                  className="flex-1 min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-3 bg-green-600 hover:bg-green-700 active:scale-[0.99] disabled:opacity-50 text-white font-display font-extrabold text-sm sm:text-base rounded-xl transition-all cursor-pointer"
                >
                  <MessageCircle className="w-5 h-5" />
                  {!storeStatus.isOpen
                    ? 'Loja fechada no momento'
                    : deliveryInfo.isBlocked
                      ? 'Área fora da entrega'
                      : submitting
                        ? 'Registrando pedido...'
                        : 'Confirmar e Ir ao WhatsApp'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
