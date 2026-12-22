import { useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { collection, doc, limit, onSnapshot, query } from 'firebase/firestore';
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  CreditCard,
  Flame,
  Home,
  Lock,
  MessageCircle,
  Search,
  ShoppingBag,
  Sparkles,
  Truck,
  X,
} from 'lucide-react';
import { CartDrawer } from './components/CartDrawer';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ManagerPanel } from './components/ManagerPanel';
import { ProductCard } from './components/ProductCard';
import { ProductQuickViewModal } from './components/ProductQuickViewModal';
import {
  BRAND_ASSETS,
  CATEGORY_LABELS,
  DEFAULT_DELIVERY_ZONES,
  DEFAULT_PRODUCT_GROUPS,
  DEFAULT_PRODUCTS,
  DEFAULT_STORE_SETTINGS,
} from './data/catalog';
import { formatBRL, getFreeDeliverySummary, getStoreOpenStatus } from './lib/delivery';
import { auth, db, handleFirestoreError, OperationType } from './lib/firebase';
import type {
  CartItem,
  DeliveryZone,
  Product,
  ProductGroup,
  StoreSettings,
} from './types';

function shouldStartInManager(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.location.hash === '#gerente' ||
    window.location.search.includes('gerente=1')
  );
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [viewMode, setViewMode] = useState<'store' | 'manager'>(() =>
    shouldStartInManager() ? 'manager' : 'store'
  );
  const [firestoreProducts, setFirestoreProducts] = useState<Product[]>([]);
  const [firestoreGroups, setFirestoreGroups] = useState<ProductGroup[]>([]);
  const [firestoreZones, setFirestoreZones] = useState<DeliveryZone[]>([]);
  const [storeSettings, setStoreSettings] = useState<StoreSettings>(
    DEFAULT_STORE_SETTINGS
  );
  const [connectedStoreWhatsapp, setConnectedStoreWhatsapp] = useState<string | null>(
    null
  );

  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [cartOpen, setCartOpen] = useState(false);
  const [inspectedProduct, setInspectedProduct] = useState<Product | null>(null);
  const [activeMobileTab, setActiveMobileTab] = useState<'home' | 'promo'>('home');
  const [clockTick, setClockTick] = useState<number>(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => {
      setClockTick(Date.now());
    }, 30000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  // Fetch active WhatsApp phone number of the store for direct customer WhatsApp handoff
  useEffect(() => {
    let cancelled = false;
    fetch('/api/store/whatsapp-number')
      .then((resp) => (resp.ok ? resp.json() : null))
      .then((data: { phoneNumber?: string | null } | null) => {
        if (!cancelled && data?.phoneNumber) {
          setConnectedStoreWhatsapp(data.phoneNumber);
        }
      })
      .catch(() => {
        // Ignore if server offline
      });
    return () => {
      cancelled = true;
    };
  }, [viewMode]);

  // Hidden manager access via URL hash (#gerente) or Ctrl+Shift+G on desktop
  useEffect(() => {
    function handleHashChange() {
      if (window.location.hash === '#gerente') {
        setViewMode('manager');
      }
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        setViewMode((prev) => (prev === 'manager' ? 'store' : 'manager'));
      }
    }
    window.addEventListener('hashchange', handleHashChange);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('hashchange', handleHashChange);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  useEffect(() => {
    const productsQuery = query(collection(db, 'products'), limit(100));
    const unsubProducts = onSnapshot(
      productsQuery,
      (snap) => {
        const list: Product[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<Product, 'id'>),
        }));
        setFirestoreProducts(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, 'products');
      }
    );

    const groupsQuery = query(collection(db, 'productGroups'), limit(50));
    const unsubGroups = onSnapshot(
      groupsQuery,
      (snap) => {
        const list: ProductGroup[] = snap.docs
          .map((d) => ({
            id: d.id,
            ...(d.data() as Omit<ProductGroup, 'id'>),
          }))
          .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
        setFirestoreGroups(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, 'productGroups');
      }
    );

    const zonesQuery = query(collection(db, 'deliveryZones'), limit(50));
    const unsubZones = onSnapshot(
      zonesQuery,
      (snap) => {
        const list: DeliveryZone[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<DeliveryZone, 'id'>),
        }));
        setFirestoreZones(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, 'deliveryZones');
      }
    );

    const unsubSettings = onSnapshot(
      doc(db, 'settings', 'store'),
      (snap) => {
        if (snap.exists()) {
          setStoreSettings(snap.data() as StoreSettings);
        }
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, 'settings/store');
      }
    );

    return () => {
      unsubProducts();
      unsubGroups();
      unsubZones();
      unsubSettings();
    };
  }, []);

  const hasFirestoreProducts = firestoreProducts.length > 0;
  const hasFirestoreGroups = firestoreGroups.length > 0;
  const hasFirestoreZones = firestoreZones.length > 0;
  const products = hasFirestoreProducts ? firestoreProducts : DEFAULT_PRODUCTS;
  const productGroups = hasFirestoreGroups ? firestoreGroups : DEFAULT_PRODUCT_GROUPS;
  const zones = hasFirestoreZones ? firestoreZones : DEFAULT_DELIVERY_ZONES;

  const groupLabelMap = useMemo(() => {
    const map: Record<string, string> = { ...CATEGORY_LABELS };
    productGroups.forEach((g) => {
      map[g.slug] = g.name;
    });
    return map;
  }, [productGroups]);

  const promoProducts = useMemo(
    () => products.filter((p) => p.isPromo || p.discountPercent > 0),
    [products]
  );

  const featuredProducts = useMemo(
    () => products.filter((p) => p.isFeatured),
    [products]
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {
      all: products.length,
      promo: promoProducts.length,
    };
    products.forEach((p) => {
      counts[p.category] = (counts[p.category] || 0) + 1;
    });
    return counts;
  }, [products, promoProducts]);

  const storefrontCategoryTabs = useMemo(() => {
    const base = [
      { key: 'all', label: 'Todos', count: categoryCounts.all || 0 },
      { key: 'promo', label: 'Promoções', count: categoryCounts.promo || 0 },
    ];
    const dynamic = productGroups
      .filter((g) => g.active !== false)
      .map((g) => ({
        key: g.slug,
        label: g.name,
        count: categoryCounts[g.slug] || 0,
      }));
    return [...base, ...dynamic];
  }, [productGroups, categoryCounts]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((p) => {
      const matchesCat =
        selectedCategory === 'all' ||
        (selectedCategory === 'promo'
          ? p.isPromo || p.discountPercent > 0
          : p.category === selectedCategory);
      const matchesSearch =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q);
      return matchesCat && matchesSearch;
    });
  }, [products, selectedCategory, searchQuery]);

  const isFilteringCatalog =
    selectedCategory !== 'all' || searchQuery.trim().length > 0;

  const cartMap = useMemo(() => {
    const map = new Map<string, number>();
    cart.forEach((item) => map.set(item.product.id, item.quantity));
    return map;
  }, [cart]);

  const cartCount = useMemo(
    () => cart.reduce((sum, item) => sum + item.quantity, 0),
    [cart]
  );

  const cartSubtotal = useMemo(
    () => cart.reduce((sum, item) => sum + item.product.price * item.quantity, 0),
    [cart]
  );

  const storeStatus = useMemo(
    () => getStoreOpenStatus(storeSettings, new Date(clockTick)),
    [storeSettings, clockTick]
  );

  const freeDeliverySummary = useMemo(
    () => getFreeDeliverySummary(storeSettings, zones),
    [storeSettings, zones]
  );

  const freeDeliveryProgress = useMemo(() => {
    const qtyUnlocked =
      freeDeliverySummary.minQty > 0 && cartCount >= freeDeliverySummary.minQty;
    const thresholdUnlocked =
      freeDeliverySummary.thresholdBRL > 0 &&
      cartSubtotal >= freeDeliverySummary.thresholdBRL;
    const unlocked = qtyUnlocked || thresholdUnlocked;

    let percent = 0;
    if (unlocked) {
      percent = 100;
    } else if (freeDeliverySummary.minQty > 0 && freeDeliverySummary.thresholdBRL > 0) {
      const qtyRatio = cartCount / freeDeliverySummary.minQty;
      const valRatio = cartSubtotal / freeDeliverySummary.thresholdBRL;
      percent = Math.min(99, Math.round(Math.max(qtyRatio, valRatio) * 100));
    } else if (freeDeliverySummary.minQty > 0) {
      percent = Math.min(
        99,
        Math.round((cartCount / freeDeliverySummary.minQty) * 100)
      );
    } else if (freeDeliverySummary.thresholdBRL > 0) {
      percent = Math.min(
        99,
        Math.round((cartSubtotal / freeDeliverySummary.thresholdBRL) * 100)
      );
    }

    const itemsRemaining =
      freeDeliverySummary.minQty > 0
        ? Math.max(0, freeDeliverySummary.minQty - cartCount)
        : 0;
    const valueRemaining =
      freeDeliverySummary.thresholdBRL > 0
        ? Math.max(0, freeDeliverySummary.thresholdBRL - cartSubtotal)
        : 0;

    return {
      unlocked,
      percent,
      itemsRemaining,
      valueRemaining,
    };
  }, [cartCount, cartSubtotal, freeDeliverySummary]);

  function addToCart(product: Product, qtyToAdd = 1) {
    if (!storeStatus.isOpen) return;
    const increment = Math.max(1, Math.floor(qtyToAdd));
    setCart((prev) => {
      const existing = prev.find((it) => it.product.id === product.id);
      if (existing) {
        return prev.map((it) =>
          it.product.id === product.id
            ? { ...it, quantity: Math.min(99, it.quantity + increment) }
            : it
        );
      }
      return [...prev, { product, quantity: Math.min(99, increment) }];
    });
  }

  function decrementCart(productId: string) {
    setCart((prev) =>
      prev
        .map((it) =>
          it.product.id === productId ? { ...it, quantity: it.quantity - 1 } : it
        )
        .filter((it) => it.quantity > 0)
    );
  }

  function removeFromCart(productId: string) {
    setCart((prev) => prev.filter((it) => it.product.id !== productId));
  }

  function openManagerPortal() {
    setViewMode('manager');
    if (window.location.hash !== '#gerente') {
      window.history.replaceState(null, '', '#gerente');
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function exitManagerPortal() {
    setViewMode('store');
    if (window.location.hash === '#gerente') {
      window.history.replaceState(
        null,
        '',
        window.location.pathname + window.location.search
      );
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  const activeCategoryLabel =
    storefrontCategoryTabs.find((t) => t.key === selectedCategory)?.label ||
    'Cardápio Eskimó';

  return (
    <ErrorBoundary>
      <div className="min-h-screen flex flex-col bg-white text-neutral-900">
        {viewMode === 'manager' ? (
          <main className="flex-1 bg-neutral-100 min-h-screen">
            <ManagerPanel
              user={user}
              authReady={authReady}
              products={products}
              hasFirestoreProducts={hasFirestoreProducts}
              productGroups={productGroups}
              hasFirestoreGroups={hasFirestoreGroups}
              zones={zones}
              hasFirestoreZones={hasFirestoreZones}
              settings={storeSettings}
              onExitManager={exitManagerPortal}
            />
          </main>
        ) : (
          <>
            {/* Strict 1-Row 3-Zone Top Navigation Bar (56px) */}
            <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-neutral-200/80">
              <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4 sm:gap-8">
                <a
                  href="#top"
                  onClick={(e) => {
                    e.preventDefault();
                    setActiveMobileTab('home');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0"
                >
                  <img
                    src={BRAND_ASSETS.logo}
                    alt="Eskimó Sorvetes"
                    className="h-8 sm:h-9 w-auto object-contain"
                  />
                  <span className="font-display text-lg sm:text-xl font-extrabold tracking-tight">
                    <span className="text-red-600">Eskimó</span>
                    <span className="text-amber-500">Food</span>
                  </span>
                </a>

                <nav className="hidden md:flex items-center gap-6 text-sm font-semibold text-neutral-600">
                  <a
                    href="#promocoes"
                    className="hover:text-red-600 transition-colors whitespace-nowrap shrink-0"
                  >
                    Ofertas
                  </a>
                  <a
                    href="#destaques"
                    className="hover:text-red-600 transition-colors whitespace-nowrap shrink-0"
                  >
                    Mais Pedidos
                  </a>
                  <a
                    href="#catalogo"
                    className="hover:text-red-600 transition-colors whitespace-nowrap shrink-0"
                  >
                    Cardápio
                  </a>
                  <a
                    href="#como-pedir"
                    className="hover:text-red-600 transition-colors whitespace-nowrap shrink-0"
                  >
                    Entrega e Pagamento
                  </a>
                </nav>

                <div className="flex items-center shrink-0">
                  <button
                    type="button"
                    onClick={() => setCartOpen(true)}
                    className={`inline-flex items-center gap-2 min-h-[40px] px-3.5 sm:px-4 py-2 text-xs sm:text-sm font-bold rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                      storeStatus.isOpen
                        ? 'bg-red-600 hover:bg-red-700 text-white'
                        : 'bg-neutral-900 hover:bg-neutral-800 text-yellow-300'
                    }`}
                  >
                    {storeStatus.isOpen ? (
                      <ShoppingBag className="w-4 h-4" />
                    ) : (
                      <Lock className="w-4 h-4" />
                    )}
                    <span className="sm:hidden">
                      {!storeStatus.isOpen
                        ? 'Fechada'
                        : cartCount > 0
                          ? `${cartCount} · ${formatBRL(cartSubtotal)}`
                          : 'Sacola'}
                    </span>
                    <span className="hidden sm:inline">
                      {!storeStatus.isOpen
                        ? 'Loja Fechada'
                        : cartCount > 0
                          ? `Sacola (${cartCount}) · ${formatBRL(cartSubtotal)}`
                          : 'Minha Sacola'}
                    </span>
                  </button>
                </div>
              </div>
            </header>

            {!storeStatus.isOpen && (
              <div className="bg-neutral-900 text-white border-b border-yellow-400/40">
                <div className="max-w-6xl mx-auto px-4 sm:px-6 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs">
                  <div className="flex items-center gap-2 font-bold text-yellow-300">
                    <Lock className="w-4 h-4 shrink-0" />
                    <span>{storeStatus.statusLabel}</span>
                  </div>
                  <p className="text-neutral-200">{storeStatus.detailLabel}</p>
                </div>
              </div>
            )}

            <main id="top" className="flex-1 pb-24 md:pb-12">
              {/* Signature Eskimó Hero Showcase */}
              <section className="max-w-6xl mx-auto px-3 sm:px-6 pt-3 sm:pt-6 pb-3">
                <div className="relative overflow-hidden rounded-3xl bg-red-600 text-white border border-red-700/40">
                  {/* Sunlit Yellow Brand Graphic Backdrop */}
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute -right-12 -bottom-16 sm:-right-10 sm:-bottom-20 w-56 h-56 sm:w-80 sm:h-80 lg:w-96 lg:h-96 rounded-full bg-yellow-400"
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute -left-24 -top-24 w-64 h-64 rounded-full bg-red-500/50"
                  />

                  <div className="relative z-10 grid grid-cols-12 items-center gap-2 sm:gap-6 px-5 py-6 sm:p-9 lg:p-11">
                    <div className="col-span-8 sm:col-span-7 space-y-3 sm:space-y-4">
                      <p className="inline-flex items-center gap-1.5 text-[11px] sm:text-xs font-bold text-yellow-300 tracking-wide">
                        <Clock className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {storeStatus.isOpen
                            ? `Aberta agora · ${storeStatus.detailLabel}`
                            : `${storeStatus.statusLabel} · ${storeStatus.detailLabel}`}
                        </span>
                      </p>

                      <h1 className="font-display text-[24px] sm:text-4xl lg:text-[44px] font-extrabold leading-[1.06] tracking-tight [text-wrap:balance]">
                        {storeStatus.isOpen
                          ? 'Sorvete Eskimó geladinho na sua porta em minutos.'
                          : 'Loja fechada agora — confira os sabores para o próximo horário!'}
                      </h1>

                      {/* Unboxed 3-step customer flow overview */}
                      <p className="text-xs sm:text-sm text-red-50 font-medium leading-relaxed max-w-xl">
                        {storeStatus.isOpen ? (
                          <>
                            <span className="font-bold text-yellow-300">1</span>{' '}
                            Escolha os sabores{' '}
                            <span className="mx-1 text-red-200" aria-hidden="true">
                              ·
                            </span>{' '}
                            <span className="font-bold text-yellow-300">2</span>{' '}
                            Informe endereço e pagamento{' '}
                            <span className="mx-1 text-red-200" aria-hidden="true">
                              ·
                            </span>{' '}
                            <span className="font-bold text-yellow-300">3</span>{' '}
                            Confirme no WhatsApp
                          </>
                        ) : (
                          `${storeStatus.detailLabel} Explore nossas promoções e preços atualizados abaixo.`
                        )}
                      </p>

                      <div className="flex flex-wrap items-center gap-2.5 pt-1">
                        <a
                          href="#promocoes"
                          onClick={() => {
                            setActiveMobileTab('promo');
                            setSelectedCategory('all');
                            setSearchQuery('');
                          }}
                          className="inline-flex items-center gap-2 min-h-[44px] sm:min-h-[48px] px-4 sm:px-6 py-2.5 bg-yellow-400 hover:bg-yellow-300 active:scale-[0.98] text-red-950 font-display font-extrabold text-xs sm:text-sm rounded-xl transition-all whitespace-nowrap shadow-sm"
                        >
                          <Sparkles className="w-4 h-4 shrink-0" />
                          Ver Promoções
                          <ArrowRight className="w-4 h-4 shrink-0" />
                        </a>

                        {storeStatus.isOpen && (
                          <button
                            type="button"
                            onClick={() => {
                              if (cartCount > 0) {
                                setCartOpen(true);
                              } else {
                                document
                                  .getElementById('catalogo')
                                  ?.scrollIntoView({ behavior: 'smooth' });
                              }
                            }}
                            className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[48px] px-4 py-2.5 border border-white/40 hover:bg-white/10 text-white font-display font-bold text-xs sm:text-sm rounded-xl transition-colors whitespace-nowrap cursor-pointer tabular-nums"
                          >
                            {cartCount > 0
                              ? `Finalizar (${cartCount} ${cartCount === 1 ? 'item' : 'itens'})`
                              : 'Ver Cardápio'}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="col-span-4 sm:col-span-5 flex justify-end items-end self-end">
                      <img
                        src={BRAND_ASSETS.mascot}
                        alt="Pedrinho mascote oficial Eskimó Sorvetes"
                        className="w-32 sm:w-52 lg:w-64 h-auto object-contain drop-shadow-xl select-none"
                      />
                    </div>
                  </div>
                </div>
              </section>

              {/* Free Delivery Progress & Neighborhood Strip */}
              {freeDeliverySummary.hasAnyRule && (
                <section className="max-w-6xl mx-auto px-3 sm:px-6 pb-2">
                  <div className="bg-yellow-50 border border-yellow-300/90 rounded-2xl px-4 py-3 sm:px-5 sm:py-3.5 space-y-2.5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="flex items-start sm:items-center gap-2.5">
                        <div className="w-8 h-8 rounded-xl bg-red-600 text-white flex items-center justify-center shrink-0">
                          <Truck className="w-4 h-4" />
                        </div>
                        <div className="text-xs sm:text-sm leading-snug text-neutral-900">
                          <span className="font-display font-extrabold uppercase tracking-wide text-red-700 mr-1.5">
                            Entrega Grátis:
                          </span>
                          <span className="font-medium text-neutral-800">
                            {[
                              freeDeliverySummary.minQty > 0
                                ? `a partir de ${freeDeliverySummary.minQty} ${
                                    freeDeliverySummary.minQty === 1 ? 'item' : 'itens'
                                  }`
                                : null,
                              freeDeliverySummary.thresholdBRL > 0
                                ? `pedidos acima de ${formatBRL(
                                    freeDeliverySummary.thresholdBRL
                                  )}`
                                : null,
                              freeDeliverySummary.neighborhoods.length > 0
                                ? `bairros: ${freeDeliverySummary.neighborhoods.join(
                                    ', '
                                  )}`
                                : null,
                            ]
                              .filter(Boolean)
                              .join(' · ou ')}
                          </span>
                        </div>
                      </div>

                      {cartCount > 0 && (
                        <div className="flex items-center gap-2 self-start sm:self-center shrink-0">
                          {freeDeliveryProgress.unlocked ? (
                            <button
                              type="button"
                              onClick={() => setCartOpen(true)}
                              className="inline-flex items-center gap-1.5 text-xs font-extrabold text-emerald-700 hover:text-emerald-800 cursor-pointer tabular-nums"
                            >
                              <CheckCircle2 className="w-4 h-4" />
                              Entrega grátis liberada — Finalizar
                            </button>
                          ) : (
                            <span className="text-xs font-bold text-red-700 tabular-nums">
                              {freeDeliveryProgress.itemsRemaining > 0
                                ? `Faltam ${freeDeliveryProgress.itemsRemaining} ${
                                    freeDeliveryProgress.itemsRemaining === 1
                                      ? 'item'
                                      : 'itens'
                                  } p/ frete grátis`
                                : freeDeliveryProgress.valueRemaining > 0
                                  ? `Faltam ${formatBRL(
                                      freeDeliveryProgress.valueRemaining
                                    )} p/ frete grátis`
                                  : null}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {(freeDeliverySummary.minQty > 0 ||
                      freeDeliverySummary.thresholdBRL > 0) &&
                      cartCount > 0 && (
                        <div
                          aria-label="Progresso para entrega grátis"
                          className="h-1.5 w-full bg-yellow-200/90 rounded-full overflow-hidden"
                        >
                          <div
                            style={{ width: `${freeDeliveryProgress.percent}%` }}
                            className={`h-full rounded-full transition-all duration-300 ${
                              freeDeliveryProgress.unlocked
                                ? 'bg-emerald-600'
                                : 'bg-red-600'
                            }`}
                          />
                        </div>
                      )}
                  </div>
                </section>
              )}

              {/* Search & Horizontal Category Rail */}
              <section className="max-w-6xl mx-auto px-3 sm:px-6 pt-3 pb-2 space-y-3">
                <div className="relative">
                  <Search className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Buscar picolé, Skimo, pote 2L, paleta, açaí..."
                    className="w-full min-h-[44px] pl-10 pr-10 py-2.5 text-sm bg-neutral-50 border border-neutral-200 rounded-2xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-red-600"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      aria-label="Limpar busca"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full hover:bg-neutral-200/70 text-neutral-500 flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-hide">
                  {storefrontCategoryTabs.map(({ key, label, count }) => {
                    const active = selectedCategory === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setSelectedCategory(key)}
                        className={`min-h-[40px] px-3.5 py-2 text-xs sm:text-sm font-bold rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1.5 tabular-nums ${
                          active
                            ? 'bg-red-600 text-white'
                            : 'bg-neutral-100 text-neutral-700 hover:bg-neutral-200'
                        }`}
                      >
                        <span>{label}</span>
                        <span
                          className={`text-[11px] font-semibold ${
                            active ? 'text-yellow-300' : 'text-neutral-500'
                          }`}
                        >
                          {count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>

              {isFilteringCatalog ? (
                /* Focused Instant Results when user selects a group or searches */
                <section id="catalogo" className="py-4 sm:py-6">
                  <div className="max-w-6xl mx-auto px-3 sm:px-6 space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-bold text-red-600">
                          {searchQuery.trim()
                            ? `Resultados para "${searchQuery.trim()}"`
                            : 'Categoria selecionada'}
                        </p>
                        <h2 className="font-display text-xl sm:text-2xl font-extrabold text-neutral-900">
                          {activeCategoryLabel}
                        </h2>
                      </div>

                      <div className="flex items-center gap-3">
                        <span className="text-xs text-neutral-500 tabular-nums">
                          {filteredProducts.length}{' '}
                          {filteredProducts.length === 1 ? 'item' : 'itens'}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedCategory('all');
                            setSearchQuery('');
                          }}
                          className="text-xs font-bold text-red-600 hover:text-red-700 cursor-pointer whitespace-nowrap"
                        >
                          Ver tudo
                        </button>
                      </div>
                    </div>

                    {filteredProducts.length === 0 ? (
                      <div className="py-12 px-4 text-center border border-neutral-200 rounded-2xl space-y-3">
                        <p className="text-sm font-medium text-neutral-600">
                          Nenhum sorvete encontrado para esta busca.
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedCategory('all');
                            setSearchQuery('');
                          }}
                          className="inline-flex items-center justify-center min-h-[40px] px-4 py-2 bg-red-600 text-white text-xs font-bold rounded-xl hover:bg-red-700 cursor-pointer"
                        >
                          Mostrar todo o cardápio
                        </button>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 md:grid-cols-3 gap-3 sm:gap-5">
                        {filteredProducts.map((product) => (
                          <ProductCard
                            key={`filtered-${product.id}`}
                            product={product}
                            groupLabel={groupLabelMap[product.category]}
                            quantityInCart={cartMap.get(product.id) || 0}
                            storeOpen={storeStatus.isOpen}
                            onAdd={addToCart}
                            onDecrement={decrementCart}
                            onInspect={setInspectedProduct}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </section>
              ) : (
                <>
                  {/* 1. Promoções de Hoje (Horizontal Snap Carousel on Mobile -> 3-Col Grid on Desktop) */}
                  {promoProducts.length > 0 && (
                    <section
                      id="promocoes"
                      className="bg-yellow-50/75 border-y border-yellow-200/80 py-6 sm:py-9 my-2"
                    >
                      <div className="max-w-6xl mx-auto px-3 sm:px-6 space-y-4">
                        <div className="flex items-end justify-between gap-2">
                          <div>
                            <p className="text-xs font-bold text-red-600">
                              Ofertas com Desconto
                            </p>
                            <h2 className="font-display text-xl sm:text-2xl font-extrabold text-neutral-900">
                              Promoções de Hoje
                            </h2>
                          </div>
                          <span className="text-xs text-neutral-600 sm:hidden">
                            Deslize para ver mais
                          </span>
                          <span className="hidden sm:inline text-xs text-neutral-600">
                            Toque no sabor para adicionar
                          </span>
                        </div>

                        <div className="flex overflow-x-auto snap-x snap-mandatory gap-3 pb-2 -mx-3 px-3 scrollbar-hide md:mx-0 md:px-0 md:pb-0 md:grid md:grid-cols-3 md:gap-5">
                          {promoProducts.slice(0, 6).map((product) => (
                            <ProductCard
                              key={`promo-${product.id}`}
                              product={product}
                              groupLabel={groupLabelMap[product.category]}
                              quantityInCart={cartMap.get(product.id) || 0}
                              storeOpen={storeStatus.isOpen}
                              onAdd={addToCart}
                              onDecrement={decrementCart}
                              onInspect={setInspectedProduct}
                              compactWidth
                            />
                          ))}
                        </div>
                      </div>
                    </section>
                  )}

                  {/* 2. Os Mais Pedidos Eskimó */}
                  {featuredProducts.length > 0 && (
                    <section id="destaques" className="py-6 sm:py-9">
                      <div className="max-w-6xl mx-auto px-3 sm:px-6 space-y-4">
                        <div className="flex items-end justify-between gap-2">
                          <div>
                            <p className="text-xs font-bold text-red-600">
                              Preferidos dos clientes
                            </p>
                            <h2 className="font-display text-xl sm:text-2xl font-extrabold text-neutral-900">
                              Mais Pedidos
                            </h2>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 md:grid-cols-3 gap-3 sm:gap-5">
                          {featuredProducts.slice(0, 6).map((product) => (
                            <ProductCard
                              key={`feat-${product.id}`}
                              product={product}
                              groupLabel={groupLabelMap[product.category]}
                              quantityInCart={cartMap.get(product.id) || 0}
                              storeOpen={storeStatus.isOpen}
                              onAdd={addToCart}
                              onDecrement={decrementCart}
                              onInspect={setInspectedProduct}
                            />
                          ))}
                        </div>
                      </div>
                    </section>
                  )}

                  {/* 3. Cardápio Completo */}
                  <section
                    id="catalogo"
                    className="py-6 sm:py-9 border-t border-neutral-100"
                  >
                    <div className="max-w-6xl mx-auto px-3 sm:px-6 space-y-4">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <p className="text-xs font-bold text-red-600">
                            Todos os sabores disponíveis
                          </p>
                          <h2 className="font-display text-xl sm:text-2xl font-extrabold text-neutral-900">
                            Cardápio Completo
                          </h2>
                        </div>
                        <span className="text-xs text-neutral-500 tabular-nums">
                          {products.length} itens
                        </span>
                      </div>

                      <div className="grid grid-cols-2 md:grid-cols-3 gap-3 sm:gap-5">
                        {products.map((product) => (
                          <ProductCard
                            key={product.id}
                            product={product}
                            groupLabel={groupLabelMap[product.category]}
                            quantityInCart={cartMap.get(product.id) || 0}
                            storeOpen={storeStatus.isOpen}
                            onAdd={addToCart}
                            onDecrement={decrementCart}
                            onInspect={setInspectedProduct}
                          />
                        ))}
                      </div>
                    </div>
                  </section>
                </>
              )}

              {/* 4. Entrega & Pagamento na Porta */}
              <section
                id="como-pedir"
                className="bg-neutral-50 border-t border-neutral-200/80 py-8 sm:py-10 mt-4"
              >
                <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-5">
                  <div>
                    <p className="text-xs font-bold text-red-600">
                      Prático do início ao fim
                    </p>
                    <h2 className="font-display text-lg sm:text-xl font-extrabold text-neutral-900">
                      Como funciona seu pedido na EskimóFood
                    </h2>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-6">
                    <div className="bg-white border border-neutral-200 rounded-2xl p-4 sm:p-5 space-y-2">
                      <div className="w-9 h-9 rounded-xl bg-red-50 text-red-600 flex items-center justify-center">
                        <Truck className="w-4 h-4" />
                      </div>
                      <h3 className="font-display text-sm sm:text-base font-bold text-neutral-900">
                        Entrega calculada na hora
                      </h3>
                      <p className="text-xs sm:text-sm text-neutral-600 leading-relaxed">
                        Calculamos a taxa pelo seu CEP, bairro ou localização no mapa e
                        aplicamos entrega grátis automaticamente quando liberado.
                      </p>
                    </div>

                    <div className="bg-white border border-neutral-200 rounded-2xl p-4 sm:p-5 space-y-2">
                      <div className="w-9 h-9 rounded-xl bg-yellow-100 text-red-800 flex items-center justify-center">
                        <CreditCard className="w-4 h-4" />
                      </div>
                      <h3 className="font-display text-sm sm:text-base font-bold text-neutral-900">
                        Pague somente na entrega
                      </h3>
                      <p className="text-xs sm:text-sm text-neutral-600 leading-relaxed">
                        Aceitamos Pix, Cartão de Crédito, Débito na maquininha ou
                        Dinheiro — com campo para informar troco na hora.
                      </p>
                    </div>

                    <div className="bg-white border border-neutral-200 rounded-2xl p-4 sm:p-5 space-y-2">
                      <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center">
                        <MessageCircle className="w-4 h-4" />
                      </div>
                      <h3 className="font-display text-sm sm:text-base font-bold text-neutral-900">
                        Confirmação direto no WhatsApp
                      </h3>
                      <p className="text-xs sm:text-sm text-neutral-600 leading-relaxed">
                        Sem senha nem cadastro demorado: você revisa os dados e envia
                        seu pedido pronto direto para a nossa equipe no WhatsApp.
                      </p>
                    </div>
                  </div>
                </div>
              </section>
            </main>

            {/* Discreet Footer with Hidden Manager Entry */}
            <footer className="border-t border-neutral-200 bg-white py-6 pb-24 md:pb-8">
              <div className="max-w-6xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-neutral-500">
                <div className="flex items-center gap-2">
                  <img
                    src={BRAND_ASSETS.logo}
                    alt="Eskimó"
                    className="h-5 w-auto object-contain opacity-90"
                  />
                  <span>EskimóFood · Delivery Oficial de Sorvetes</span>
                </div>
                <button
                  type="button"
                  onClick={openManagerPortal}
                  className="text-[11px] text-neutral-400 hover:text-neutral-600 transition-colors cursor-pointer"
                >
                  Administração
                </button>
              </div>
            </footer>

            {/* Desktop Floating Checkout CTA when bag has items and store is open */}
            {storeStatus.isOpen && cartCount > 0 && !cartOpen && (
              <div className="hidden md:block fixed bottom-5 right-6 z-40">
                <button
                  type="button"
                  onClick={() => setCartOpen(true)}
                  className="inline-flex items-center gap-3 px-5 py-3.5 bg-red-600 hover:bg-red-700 text-white rounded-2xl shadow-xl font-display font-extrabold text-sm transition-all active:scale-[0.98] cursor-pointer tabular-nums"
                >
                  <ShoppingBag className="w-4 h-4" />
                  <span>
                    {cartCount} {cartCount === 1 ? 'item' : 'itens'} ·{' '}
                    {formatBRL(cartSubtotal)}
                  </span>
                  <span className="bg-yellow-400 text-red-950 px-2.5 py-1 rounded-lg text-xs font-extrabold inline-flex items-center gap-1">
                    Endereço e Pagamento
                    <ArrowRight className="w-3.5 h-3.5" />
                  </span>
                </button>
              </div>
            )}

            {/* Mobile Fixed Bottom Bar (56px, within 15% cap) */}
            <nav
              aria-label="Navegação rápida"
              className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-14 bg-white/95 backdrop-blur-md border-t border-neutral-200 grid grid-cols-3 items-center"
            >
              <button
                type="button"
                onClick={() => {
                  setActiveMobileTab('home');
                  setSelectedCategory('all');
                  setSearchQuery('');
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className={`flex flex-col items-center justify-center h-full cursor-pointer ${
                  activeMobileTab === 'home' ? 'text-red-600' : 'text-neutral-500'
                }`}
              >
                <Home className="w-5 h-5" />
                <span className="text-[10px] font-semibold mt-0.5">Cardápio</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setActiveMobileTab('promo');
                  setSelectedCategory('all');
                  setSearchQuery('');
                  setTimeout(() => {
                    document
                      .getElementById('promocoes')
                      ?.scrollIntoView({ behavior: 'smooth' });
                  }, 50);
                }}
                className={`flex flex-col items-center justify-center h-full cursor-pointer ${
                  activeMobileTab === 'promo' ? 'text-red-600' : 'text-neutral-500'
                }`}
              >
                <Flame className="w-5 h-5" />
                <span className="text-[10px] font-semibold mt-0.5">Ofertas</span>
              </button>

              <button
                type="button"
                onClick={() => setCartOpen(true)}
                className={`flex flex-col items-center justify-center h-full cursor-pointer ${
                  storeStatus.isOpen
                    ? 'bg-red-600 text-white'
                    : 'bg-neutral-900 text-yellow-300'
                }`}
              >
                {storeStatus.isOpen ? (
                  <ShoppingBag className="w-5 h-5" />
                ) : (
                  <Lock className="w-5 h-5" />
                )}
                <span className="text-[10px] font-bold mt-0.5 tabular-nums">
                  {!storeStatus.isOpen
                    ? 'Loja Fechada'
                    : cartCount > 0
                      ? `${cartCount} · ${formatBRL(cartSubtotal)}`
                      : 'Sacola / Pedir'}
                </span>
              </button>
            </nav>
          </>
        )}

        <ProductQuickViewModal
          product={inspectedProduct}
          groupLabel={
            inspectedProduct ? groupLabelMap[inspectedProduct.category] : undefined
          }
          quantityInCart={inspectedProduct ? cartMap.get(inspectedProduct.id) || 0 : 0}
          storeOpen={storeStatus.isOpen}
          onClose={() => setInspectedProduct(null)}
          onAddMultiple={addToCart}
        />

        <CartDrawer
          open={cartOpen}
          onClose={() => setCartOpen(false)}
          items={cart}
          onAdd={addToCart}
          onDecrement={decrementCart}
          onRemove={removeFromCart}
          onClearCart={() => setCart([])}
          zones={zones}
          settings={storeSettings}
          storeStatus={storeStatus}
          connectedStoreWhatsapp={connectedStoreWhatsapp}
        />
      </div>
    </ErrorBoundary>
  );
}
