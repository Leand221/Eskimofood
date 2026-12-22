import { useEffect, useState } from 'react';
import { Check, Eye, IceCreamCone, Minus, Plus } from 'lucide-react';
import { CATEGORY_LABELS } from '../data/catalog';
import { formatBRL } from '../lib/delivery';
import type { Product } from '../types';

interface ProductCardProps {
  product: Product;
  groupLabel?: string;
  quantityInCart: number;
  storeOpen?: boolean;
  onAdd: (product: Product) => void;
  onDecrement: (productId: string) => void;
  onInspect?: (product: Product) => void;
  compactWidth?: boolean;
}

export function ProductCard({
  product,
  groupLabel,
  quantityInCart,
  storeOpen = true,
  onAdd,
  onDecrement,
  onInspect,
  compactWidth = false,
}: ProductCardProps) {
  const [imageFailed, setImageFailed] = useState(false);
  const [justAdded, setJustAdded] = useState(false);

  const hasDiscount =
    product.discountPercent > 0 && product.originalPrice > product.price;
  const canOrder = product.inStock && storeOpen;
  const categoryText =
    groupLabel || CATEGORY_LABELS[product.category] || product.category || 'Eskimó';

  useEffect(() => {
    if (!justAdded) return;
    const timer = setTimeout(() => setJustAdded(false), 550);
    return () => clearTimeout(timer);
  }, [justAdded]);

  function handleQuickAdd() {
    if (!canOrder) return;
    onAdd(product);
    setJustAdded(true);
  }

  return (
    <article
      onClick={handleQuickAdd}
      className={`group relative flex flex-col bg-white rounded-2xl overflow-hidden transition-all duration-150 ${
        compactWidth ? 'w-[228px] sm:w-auto shrink-0 snap-start' : ''
      } ${
        quantityInCart > 0
          ? 'border border-red-400 shadow-sm'
          : 'border border-neutral-200'
      } ${
        canOrder
          ? 'cursor-pointer active:scale-[0.985] hover:shadow-md hover:border-red-300'
          : product.inStock
            ? 'cursor-default'
            : 'opacity-65 cursor-not-allowed'
      }`}
    >
      <div className="relative aspect-[4/3] w-full bg-neutral-50 overflow-hidden">
        {!imageFailed && product.imageUrl ? (
          <img
            src={product.imageUrl}
            alt={product.name}
            referrerPolicy="no-referrer"
            onError={() => setImageFailed(true)}
            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
          />
        ) : (
          <div className="h-full w-full flex flex-col items-center justify-center bg-gradient-to-br from-red-50 to-yellow-50 text-red-600 p-3 text-center">
            <IceCreamCone className="w-8 h-8 mb-1.5 opacity-80" />
            <span className="text-[11px] font-medium text-neutral-700 line-clamp-2">
              {product.name}
            </span>
          </div>
        )}

        {hasDiscount && (
          <span className="absolute top-2.5 left-2.5 bg-yellow-400 text-red-950 font-display font-extrabold text-[11px] px-2 py-0.5 rounded-md shadow-sm tabular-nums">
            -{product.discountPercent}%
          </span>
        )}

        {onInspect && product.inStock && (
          <button
            type="button"
            aria-label={`Ver detalhes de ${product.name}`}
            onClick={(e) => {
              e.stopPropagation();
              onInspect(product);
            }}
            className="absolute top-2 right-2 w-8 h-8 rounded-full bg-white/90 hover:bg-white text-neutral-700 hover:text-red-600 border border-neutral-200/80 shadow-sm flex items-center justify-center transition-colors cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" />
          </button>
        )}

        {!product.inStock && (
          <div className="absolute inset-0 bg-white/80 flex items-center justify-center p-2">
            <span className="text-xs font-semibold text-neutral-800 bg-white border border-neutral-300 px-2.5 py-1 rounded-lg">
              Esgotado
            </span>
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col p-3.5 sm:p-4">
        <div className="flex items-center gap-1.5 text-[11px] text-neutral-500 mb-1 truncate">
          <span className="uppercase tracking-wide font-semibold truncate">
            {categoryText}
          </span>
          {product.isFeatured && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-semibold text-red-600 shrink-0">Mais pedido</span>
            </>
          )}
        </div>

        <h3 className="font-display text-sm sm:text-base font-bold text-neutral-900 leading-snug line-clamp-2 mb-1">
          {product.name}
        </h3>

        <p className="hidden sm:line-clamp-2 text-xs text-neutral-600 leading-relaxed mb-3 flex-1">
          {product.description}
        </p>

        <div className="mt-auto pt-2.5 border-t border-neutral-100 flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div className="flex items-baseline sm:flex-col gap-1.5 sm:gap-0">
            {hasDiscount && (
              <span className="text-[11px] text-neutral-400 line-through tabular-nums">
                {formatBRL(product.originalPrice)}
              </span>
            )}
            <span className="font-display text-base sm:text-lg font-extrabold text-red-600 tabular-nums">
              {formatBRL(product.price)}
            </span>
          </div>

          {product.inStock && (
            <div onClick={(e) => e.stopPropagation()} className="w-full sm:w-auto shrink-0">
              {!storeOpen ? (
                <button
                  type="button"
                  disabled
                  className="w-full sm:w-auto min-h-[40px] sm:min-h-[38px] inline-flex items-center justify-center px-3 py-2 bg-neutral-100 text-neutral-500 text-xs font-semibold rounded-xl cursor-not-allowed whitespace-nowrap"
                >
                  Loja fechada
                </button>
              ) : quantityInCart === 0 ? (
                <button
                  type="button"
                  onClick={handleQuickAdd}
                  className="w-full sm:w-auto min-h-[40px] sm:min-h-[38px] inline-flex items-center justify-center gap-1 px-3.5 py-2 bg-red-600 text-white text-xs font-bold rounded-xl hover:bg-red-700 active:scale-[0.97] transition-all cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Adicionar
                </button>
              ) : (
                <div
                  className={`w-full sm:w-auto min-h-[40px] sm:min-h-[38px] flex items-center justify-between sm:justify-center gap-1 bg-yellow-400 text-red-950 rounded-xl p-1 border border-yellow-500/40 ${
                    justAdded ? 'animate-subtle-pop' : ''
                  }`}
                >
                  <button
                    type="button"
                    aria-label={`Remover uma unidade de ${product.name}`}
                    onClick={() => onDecrement(product.id)}
                    className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-yellow-300 transition-colors cursor-pointer"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="min-w-[24px] text-center text-sm font-extrabold tabular-nums inline-flex items-center justify-center gap-0.5">
                    {justAdded ? (
                      <Check className="w-3.5 h-3.5 text-red-800" />
                    ) : (
                      quantityInCart
                    )}
                  </span>
                  <button
                    type="button"
                    aria-label={`Adicionar mais uma unidade de ${product.name}`}
                    onClick={handleQuickAdd}
                    className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-yellow-300 transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}
