import { useEffect, useState } from 'react';
import { Check, Eye, IceCreamCone, Minus, Plus } from 'lucide-react';
import { CATEGORY_LABELS } from '../lib/catalog';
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
      className={`group relative flex flex-col bg-white rounded-xl overflow-hidden transition-all duration-150 ${
        compactWidth ? 'w-[144px] sm:w-auto shrink-0 snap-start' : ''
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
      <div className="relative aspect-[16/10] w-full bg-neutral-50 overflow-hidden">
        {!imageFailed && product.imageUrl ? (
          <img
            src={product.imageUrl}
            alt={product.name}
            referrerPolicy="no-referrer"
            onError={() => setImageFailed(true)}
            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.04]"
          />
        ) : (
          <div className="h-full w-full flex flex-col items-center justify-center bg-gradient-to-br from-red-50 to-yellow-50 text-red-600 p-1.5 text-center">
            <IceCreamCone className="w-5 h-5 mb-0.5 opacity-80" />
            <span className="text-[10px] font-medium text-neutral-700 line-clamp-2 leading-tight">
              {product.name}
            </span>
          </div>
        )}

        {hasDiscount && (
          <span className="absolute top-1 left-1 bg-yellow-400 text-red-950 font-display font-extrabold text-[9px] px-1.5 py-0.5 rounded shadow-sm tabular-nums leading-none">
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
            className="absolute top-1 right-1 w-6 h-6 rounded-full bg-white/95 hover:bg-white text-neutral-600 hover:text-red-600 border border-neutral-200/80 shadow-sm flex items-center justify-center transition-colors cursor-pointer"
          >
            <Eye className="w-3 h-3" />
          </button>
        )}

        {!product.inStock && (
          <div className="absolute inset-0 bg-white/80 flex items-center justify-center p-1.5">
            <span className="text-[10px] font-semibold text-neutral-800 bg-white border border-neutral-300 px-2 py-0.5 rounded">
              Esgotado
            </span>
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col p-2 sm:p-2.5">
        <div className="flex items-center gap-1 text-[9px] sm:text-[10px] text-neutral-500 mb-0.5 truncate leading-none">
          <span className="uppercase tracking-wide font-semibold truncate">
            {categoryText}
          </span>
          {product.isFeatured && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-semibold text-red-600 shrink-0">Top</span>
            </>
          )}
        </div>

        <h3 className="font-display text-[11px] sm:text-xs font-bold text-neutral-900 leading-tight line-clamp-2 mb-1">
          {product.name}
        </h3>

        <div className="mt-auto pt-1.5 border-t border-neutral-100 flex flex-col gap-1.5">
          <div className="flex items-baseline gap-1">
            <span className="font-display text-xs sm:text-sm font-extrabold text-red-600 tabular-nums leading-none">
              {formatBRL(product.price)}
            </span>
            {hasDiscount && (
              <span className="text-[9px] text-neutral-400 line-through tabular-nums leading-none">
                {formatBRL(product.originalPrice)}
              </span>
            )}
          </div>

          {product.inStock && (
            <div onClick={(e) => e.stopPropagation()} className="w-full">
              {!storeOpen ? (
                <button
                  type="button"
                  disabled
                  className="w-full h-7 inline-flex items-center justify-center px-2 bg-neutral-100 text-neutral-500 text-[10px] font-semibold rounded-lg cursor-not-allowed whitespace-nowrap"
                >
                  Loja fechada
                </button>
              ) : quantityInCart === 0 ? (
                <button
                  type="button"
                  onClick={handleQuickAdd}
                  className="w-full h-7 inline-flex items-center justify-center gap-1 px-2 bg-red-600 text-white text-[11px] font-bold rounded-lg hover:bg-red-700 active:scale-[0.97] transition-all cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3 h-3" />
                  Adicionar
                </button>
              ) : (
                <div
                  className={`w-full h-7 flex items-center justify-between gap-1 bg-yellow-400 text-red-950 rounded-lg p-0.5 border border-yellow-500/40 ${
                    justAdded ? 'animate-subtle-pop' : ''
                  }`}
                >
                  <button
                    type="button"
                    aria-label={`Remover uma unidade de ${product.name}`}
                    onClick={() => onDecrement(product.id)}
                    className="w-6 h-6 flex items-center justify-center rounded-md hover:bg-yellow-300 transition-colors cursor-pointer"
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                  <span className="min-w-[18px] text-center text-xs font-extrabold tabular-nums inline-flex items-center justify-center">
                    {justAdded ? (
                      <Check className="w-3 h-3 text-red-800" />
                    ) : (
                      quantityInCart
                    )}
                  </span>
                  <button
                    type="button"
                    aria-label={`Adicionar mais uma unidade de ${product.name}`}
                    onClick={handleQuickAdd}
                    className="w-6 h-6 flex items-center justify-center rounded-md hover:bg-yellow-300 transition-colors cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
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
