import { useEffect, useMemo, useState } from 'react';
import { IceCreamCone, Lock, Minus, Plus, ShoppingBag, Sparkles, X } from 'lucide-react';
import { CATEGORY_LABELS } from '../lib/catalog';
import { formatBRL } from '../lib/delivery';
import {
  getCrossSellRecommendations,
  getProductUpsell,
} from '../lib/recommendations';
import type { Product } from '../types';

interface ProductQuickViewModalProps {
  product: Product | null;
  allProducts?: Product[];
  groupLabel?: string;
  quantityInCart: number;
  storeOpen: boolean;
  onClose: () => void;
  onAddMultiple: (product: Product, qty: number) => void;
}

export function ProductQuickViewModal({
  product,
  allProducts = [],
  groupLabel,
  quantityInCart,
  storeOpen,
  onClose,
  onAddMultiple,
}: ProductQuickViewModalProps) {
  const [qtyToAdd, setQtyToAdd] = useState(1);
  const [imageFailed, setImageFailed] = useState(false);

  const upsell = useMemo(
    () => (product ? getProductUpsell(allProducts, product) : null),
    [allProducts, product]
  );

  const crossSells = useMemo(() => {
    if (!product || allProducts.length === 0) return [];
    const exclude = new Set<string>([product.id]);
    if (upsell) exclude.add(upsell.product.id);
    return getCrossSellRecommendations(
      allProducts,
      [{ product, quantity: 1 }],
      2,
      exclude
    );
  }, [allProducts, product, upsell]);

  useEffect(() => {
    setQtyToAdd(1);
    setImageFailed(false);
  }, [product?.id]);

  useEffect(() => {
    if (!product) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [product, onClose]);

  if (!product) return null;

  const hasDiscount =
    product.discountPercent > 0 && product.originalPrice > product.price;
  const savings = hasDiscount
    ? Math.max(0, product.originalPrice - product.price)
    : 0;
  const categoryText =
    groupLabel || CATEGORY_LABELS[product.category] || product.category || 'Eskimó';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="quick-view-title"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-lg bg-white rounded-t-3xl sm:rounded-3xl overflow-hidden shadow-2xl animate-sheet-up max-h-[90vh] flex flex-col"
      >
        <div className="sm:hidden pt-3 pb-1 flex justify-center">
          <div className="w-10 h-1.5 rounded-full bg-neutral-300" />
        </div>

        <div className="relative aspect-[4/3] w-full bg-neutral-50 overflow-hidden shrink-0">
          {!imageFailed && product.imageUrl ? (
            <img
              src={product.imageUrl}
              alt={product.name}
              referrerPolicy="no-referrer"
              onError={() => setImageFailed(true)}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="h-full w-full flex flex-col items-center justify-center bg-gradient-to-br from-red-50 to-yellow-50 text-red-600 p-6 text-center">
              <IceCreamCone className="w-12 h-12 mb-2 opacity-80" />
              <span className="text-sm font-semibold text-neutral-700">
                {product.name}
              </span>
            </div>
          )}

          {hasDiscount && (
            <span className="absolute top-3 left-3 bg-yellow-400 text-red-950 font-display font-extrabold text-xs px-2.5 py-1 rounded-lg shadow-sm tabular-nums">
              -{product.discountPercent}% OFF
            </span>
          )}

          <button
            type="button"
            aria-label="Fechar detalhes"
            onClick={onClose}
            className="absolute top-3 right-3 w-10 h-10 rounded-full bg-white/95 hover:bg-white text-neutral-800 shadow-md flex items-center justify-center cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 sm:p-6 space-y-4 overflow-y-auto">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-neutral-500">
              {categoryText}
              {product.isFeatured ? ' · Mais pedido' : ''}
              {quantityInCart > 0 ? ` · ${quantityInCart} na sacola` : ''}
            </p>
            <h2
              id="quick-view-title"
              className="font-display text-xl sm:text-2xl font-extrabold text-neutral-900 mt-1"
            >
              {product.name}
            </h2>
            <p className="text-sm text-neutral-600 leading-relaxed mt-2">
              {product.description || 'Sorvete oficial Eskimó geladinho direto para sua casa.'}
            </p>
          </div>

          <div className="flex items-baseline justify-between pt-3 border-t border-neutral-100">
            <div>
              {hasDiscount && (
                <p className="text-xs text-neutral-400 line-through tabular-nums">
                  {formatBRL(product.originalPrice)}
                </p>
              )}
              <p className="font-display text-2xl font-extrabold text-red-600 tabular-nums">
                {formatBRL(product.price)}
              </p>
            </div>
            {savings > 0 && (
              <p className="text-xs font-bold text-emerald-700 tabular-nums">
                Você economiza {formatBRL(savings * qtyToAdd)}
              </p>
            )}
          </div>

          {!product.inStock ? (
            <div className="py-3 px-4 rounded-xl bg-neutral-100 text-neutral-600 text-sm font-semibold text-center">
              Produto temporariamente esgotado
            </div>
          ) : !storeOpen ? (
            <div className="py-3 px-4 rounded-xl bg-neutral-900 text-yellow-300 text-sm font-semibold flex items-center justify-center gap-2">
              <Lock className="w-4 h-4" />
              Loja fechada no momento
            </div>
          ) : (
            <div className="flex items-center gap-3 pt-1">
              <div className="flex items-center border border-neutral-200 rounded-xl bg-neutral-50 h-12 px-1">
                <button
                  type="button"
                  aria-label="Diminuir quantidade"
                  onClick={() => setQtyToAdd((q) => Math.max(1, q - 1))}
                  className="w-10 h-10 flex items-center justify-center rounded-lg hover:bg-neutral-200/70 text-neutral-700 cursor-pointer"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <span className="w-8 text-center font-display font-extrabold text-base text-neutral-900 tabular-nums">
                  {qtyToAdd}
                </span>
                <button
                  type="button"
                  aria-label="Aumentar quantidade"
                  onClick={() => setQtyToAdd((q) => Math.min(30, q + 1))}
                  className="w-10 h-10 flex items-center justify-center rounded-lg hover:bg-neutral-200/70 text-neutral-700 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  onAddMultiple(product, qtyToAdd);
                  onClose();
                }}
                className="flex-1 h-12 bg-red-600 hover:bg-red-700 active:scale-[0.98] text-white font-display font-extrabold text-sm rounded-xl flex items-center justify-between px-4 transition-all cursor-pointer tabular-nums"
              >
                <span className="inline-flex items-center gap-2">
                  <ShoppingBag className="w-4 h-4" />
                  Adicionar
                </span>
                <span>{formatBRL(product.price * qtyToAdd)}</span>
              </button>
            </div>
          )}

          {storeOpen && (upsell || crossSells.length > 0) && (
            <div className="pt-3 border-t border-neutral-100 space-y-2.5">
              {upsell && (
                <div className="bg-yellow-50/90 border border-yellow-300 rounded-2xl p-3 flex items-center gap-3">
                  <img
                    src={upsell.product.imageUrl}
                    alt={upsell.product.name}
                    referrerPolicy="no-referrer"
                    className="w-12 h-12 rounded-xl object-cover bg-white shrink-0 border border-yellow-200"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="inline-flex items-center gap-1 text-[10px] font-extrabold uppercase tracking-wide text-red-700">
                      <Sparkles className="w-3 h-3" />
                      {upsell.tag}
                    </p>
                    <p className="text-xs font-bold text-neutral-900 truncate">
                      {upsell.product.name}
                    </p>
                    <p className="text-[11px] text-neutral-600 truncate">
                      {upsell.reason}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onAddMultiple(upsell.product, 1)}
                    className="shrink-0 px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white text-[11px] font-bold rounded-lg cursor-pointer tabular-nums"
                  >
                    + {formatBRL(upsell.product.price)}
                  </button>
                </div>
              )}

              {crossSells.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-bold text-neutral-700">
                    Combine no mesmo pedido:
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {crossSells.map(({ product: rec }) => (
                      <div
                        key={rec.id}
                        className="flex items-center gap-2 p-2 rounded-xl border border-neutral-200 bg-neutral-50/60"
                      >
                        <img
                          src={rec.imageUrl}
                          alt={rec.name}
                          referrerPolicy="no-referrer"
                          className="w-10 h-10 rounded-lg object-cover bg-white shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="text-[11px] font-bold text-neutral-900 line-clamp-1">
                            {rec.name}
                          </p>
                          <button
                            type="button"
                            onClick={() => onAddMultiple(rec, 1)}
                            className="text-[11px] font-extrabold text-red-600 hover:underline cursor-pointer tabular-nums"
                          >
                            + {formatBRL(rec.price)}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
