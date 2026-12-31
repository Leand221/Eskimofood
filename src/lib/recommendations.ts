import type { CartItem, Product } from '../types';

export interface ProductRecommendation {
  product: Product;
  reason: string;
  tag: string;
}

export interface OrderBumpOffer {
  product: Product;
  headline: string;
  subline: string;
  badge: string;
}

const SCOOP_CATEGORIES = new Set([
  'pote_2l',
  'acai',
  'la_sobremesa',
  'napolicup',
  'copinho_gourmet',
  'grego_specialle',
]);

const POPSICLE_CATEGORIES = new Set([
  'fruta_e_creme',
  'skimo_e_brigadeiro',
  'zero_acucar',
  'linha_mais',
  'grand_nevado',
  'barrita_chocotine',
  'diamond',
  'formato_fruta',
  'kids',
  'turma_da_monica',
  'paleta_mexicana',
  'ituzinho',
  'seletto',
]);

const UPGRADE_PRIORITY_CATEGORIES = [
  'pote_2l',
  'la_sobremesa',
  'acai',
  'diamond',
  'seletto',
  'grand_nevado',
  'grego_specialle',
];

function isAvailable(product: Product): boolean {
  return product.inStock !== false;
}

/**
 * Cross-sell: picks complementary products from different categories than what's already in the cart.
 */
export function getCrossSellRecommendations(
  products: Product[],
  cartItems: CartItem[],
  limit = 4,
  excludeIds?: Set<string>
): ProductRecommendation[] {
  const inCartIds = new Set(cartItems.map((i) => i.product.id));
  const cartCategories = new Set(cartItems.map((i) => i.product.category));
  const hasScoopOrAcai = [...cartCategories].some((c) => SCOOP_CATEGORIES.has(c));
  const hasSecos = cartCategories.has('secos');
  const hasPopsicle = [...cartCategories].some((c) => POPSICLE_CATEGORIES.has(c));

  const candidates = products.filter(
    (p) => isAvailable(p) && !inCartIds.has(p.id) && !excludeIds?.has(p.id)
  );
  if (candidates.length === 0) return [];

  const result: ProductRecommendation[] = [];
  const usedIds = new Set<string>();
  const usedCats = new Set<string>();

  const pushMatch = (
    pool: Product[],
    tag: string,
    reason: string,
    maxPerCall = 1
  ) => {
    let added = 0;
    for (const p of pool) {
      if (result.length >= limit || added >= maxPerCall) break;
      if (usedIds.has(p.id)) continue;
      if (usedCats.size < limit && usedCats.has(p.category) && maxPerCall === 1) {
        continue;
      }
      result.push({ product: p, tag, reason });
      usedIds.add(p.id);
      usedCats.add(p.category);
      added++;
    }
  };

  // 1. If cart has pote/açaí/sobremesa and no secos, suggest cobertura/cascão/tub-in first
  if (hasScoopOrAcai && !hasSecos) {
    const toppings = candidates
      .filter((p) => p.category === 'secos')
      .sort((a, b) => {
        const aCob = /cobertura|casc[aã]o/i.test(a.name) ? 0 : 1;
        const bCob = /cobertura|casc[aã]o/i.test(b.name) ? 0 : 1;
        if (aCob !== bCob) return aCob - bCob;
        return a.price - b.price;
      });
    pushMatch(toppings, 'Combina demais', 'Perfeito para acompanhar seu sorvete', 2);
  }

  // 2. If cart has popsicles, suggest a tub-in/cobertura, açaí or pote 2L
  if (hasPopsicle) {
    if (!hasScoopOrAcai) {
      const potes = candidates.filter((p) => p.category === 'pote_2l');
      pushMatch(potes, 'Para a família', 'Leve um pote 2L junto no mesmo frete');
    }
    if (!cartCategories.has('acai')) {
      const acais = candidates.filter((p) => p.category === 'acai');
      pushMatch(acais, 'Combinação top', 'Experimente nosso açaí geladinho');
    }
    if (!hasSecos) {
      const secos = candidates.filter((p) => p.category === 'secos');
      pushMatch(secos, 'Complemento', 'Acompanhamento crocante para o pedido');
    }
  }

  // 3. If cart has secos, suggest pote 2L or la sobremesa to pair with it
  if (hasSecos && !hasScoopOrAcai) {
    const scoops = candidates.filter(
      (p) => p.category === 'pote_2l' || p.category === 'la_sobremesa'
    );
    pushMatch(scoops, 'Par perfeito', 'Vai muito bem com seus complementos', 2);
  }

  // 4. Prioritize promos and featured items from categories not yet in cart
  const promoPool = candidates.filter(
    (p) => (p.isPromo || p.discountPercent > 0) && !cartCategories.has(p.category)
  );
  pushMatch(promoPool, 'Oferta', 'Aproveite com desconto no mesmo frete', 2);

  const featuredPool = candidates.filter(
    (p) => p.isFeatured && !cartCategories.has(p.category)
  );
  pushMatch(featuredPool, 'Mais pedido', 'Sucesso entre os clientes', 2);

  // 5. Fill remaining slots with popular/diverse categories
  const fillPool = candidates
    .filter((p) => !cartCategories.has(p.category))
    .sort((a, b) => Number(b.isPromo) - Number(a.isPromo) || a.price - b.price);
  pushMatch(fillPool, 'Sugestão', 'Adicione em 1 toque', limit);

  // Final fallback even if same category
  if (result.length < limit) {
    const anyPool = candidates.filter((p) => !usedIds.has(p.id));
    pushMatch(anyPool, 'Sugestão', 'Adicione em 1 toque', limit);
  }

  return result.slice(0, limit);
}

/**
 * Upsell for Product Quick View: suggests a higher-value / family-size / premium upgrade.
 */
export function getProductUpsell(
  products: Product[],
  currentProduct: Product
): ProductRecommendation | null {
  const candidates = products.filter(
    (p) =>
      isAvailable(p) &&
      p.id !== currentProduct.id &&
      p.price > currentProduct.price
  );
  if (candidates.length === 0) return null;

  // Prefer higher-tier categories if viewing a smaller item
  for (const cat of UPGRADE_PRIORITY_CATEGORIES) {
    if (cat === currentProduct.category) continue;
    const match = candidates
      .filter((p) => p.category === cat)
      .sort((a, b) => a.price - b.price)[0];
    if (match) {
      if (cat === 'pote_2l') {
        return {
          product: match,
          tag: 'Rende muito mais',
          reason: 'Ideal para dividir com a família e aproveitar o frete',
        };
      }
      if (cat === 'la_sobremesa') {
        return {
          product: match,
          tag: 'Upgrade especial',
          reason: 'Sobremesa completa para deixar o momento ainda melhor',
        };
      }
      if (cat === 'acai') {
        return {
          product: match,
          tag: 'Vale experimentar',
          reason: 'Açaí cremoso pronto para entrega',
        };
      }
      return {
        product: match,
        tag: 'Linha premium',
        reason: 'Sabor especial com cobertura irresistível',
      };
    }
  }

  const nextBest = candidates.sort((a, b) => a.price - b.price)[0];
  return {
    product: nextBest,
    tag: 'Aproveite mais',
    reason: 'Leve uma opção maior ou especial',
  };
}

/**
 * Free-delivery / ticket upsell for Cart Step 1: picks 1–2 items that unlock free delivery or offer great value.
 */
export function getFreeDeliveryUpsellProducts(
  products: Product[],
  cartItems: CartItem[],
  missingBRL: number,
  missingQty: number,
  limit = 2
): Product[] {
  const inCartIds = new Set(cartItems.map((i) => i.product.id));
  const pool = products.filter((p) => isAvailable(p) && !inCartIds.has(p.id));
  if (pool.length === 0) return [];

  if (missingBRL > 0 && missingBRL <= 40) {
    // Pick the closest items >= missingBRL so a single tap unlocks free shipping
    const unlocksInOne = pool
      .filter((p) => p.price >= missingBRL)
      .sort((a, b) => a.price - b.price);
    if (unlocksInOne.length >= limit) {
      return unlocksInOne.slice(0, limit);
    }
    const highestUnder = pool
      .filter((p) => p.price < missingBRL)
      .sort((a, b) => b.price - a.price);
    return [...unlocksInOne, ...highestUnder].slice(0, limit);
  }

  if (missingQty > 0 && missingQty <= 3) {
    // Low-ticket favorites so hitting minimum qty for free delivery is effortless
    return pool
      .sort((a, b) => {
        const aSeco = a.category === 'secos' ? 0 : 1;
        const bSeco = b.category === 'secos' ? 0 : 1;
        if (aSeco !== bSeco) return aSeco - bSeco;
        return a.price - b.price;
      })
      .slice(0, limit);
  }

  return [];
}

/**
 * Order Bump for Checkout Steps 4 & 5: one irresistible, low-ticket impulse add-on.
 */
export function getOrderBumpOffer(
  products: Product[],
  cartItems: CartItem[],
  alreadySelectedBumpId?: string | null
): OrderBumpOffer | null {
  const inCartIds = new Set(cartItems.map((i) => i.product.id));

  // If the customer already ticked the bump, keep showing that exact product so they can untick it
  if (alreadySelectedBumpId) {
    const kept = products.find(
      (p) => p.id === alreadySelectedBumpId && isAvailable(p)
    );
    if (kept) {
      return {
        product: kept,
        badge: 'Adicionado ao pedido',
        headline: `Incluir ${kept.name} por só ${kept.price.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`,
        subline: 'Toque para remover este adicional se mudar de ideia.',
      };
    }
  }

  const available = products.filter(
    (p) => isAvailable(p) && !inCartIds.has(p.id)
  );
  if (available.length === 0) return null;

  const cartHasScoops = cartItems.some((i) =>
    SCOOP_CATEGORIES.has(i.product.category)
  );

  // Best order bump: Cobertura / Tub-in / Cascão (secos), ideally <= R$ 12
  const secoBump = available
    .filter((p) => p.category === 'secos' && p.price <= 15)
    .sort((a, b) => {
      if (cartHasScoops) {
        const aCob = /cobertura|casc[aã]o/i.test(a.name) ? 0 : 1;
        const bCob = /cobertura|casc[aã]o/i.test(b.name) ? 0 : 1;
        if (aCob !== bCob) return aCob - bCob;
      }
      return a.price - b.price;
    })[0];

  if (secoBump) {
    const isCobertura = /cobertura/i.test(secoBump.name);
    const isCascao = /casc[aã]o/i.test(secoBump.name);
    return {
      product: secoBump,
      badge: 'Oferta de última hora',
      headline: isCobertura
        ? `Levar ${secoBump.name} junto?`
        : isCascao
          ? `Quer incluir ${secoBump.name}?`
          : `Adicione ${secoBump.name} ao seu pedido!`,
      subline: isCobertura
        ? 'Deixa qualquer sorvete ou açaí ainda mais gostoso sem pagar frete extra.'
        : isCascao
          ? 'Perfeito para servir os potes em casa sem pagar mais frete.'
          : 'Crocante, prático e aproveita a mesma entrega.',
    };
  }

  // Fallback: discounted or affordable favorite (<= R$ 10)
  const impulse =
    available
      .filter((p) => (p.isPromo || p.discountPercent > 0) && p.price <= 12)
      .sort((a, b) => a.price - b.price)[0] ||
    available
      .filter((p) => p.price <= 10)
      .sort((a, b) => a.price - b.price)[0] ||
    available.sort((a, b) => a.price - b.price)[0];

  if (!impulse) return null;

  return {
    product: impulse,
    badge: 'Aproveite o mesmo frete',
    headline: `Levar também ${impulse.name}?`,
    subline: 'Toque na caixinha para incluir sem aumentar o valor da entrega.',
  };
}
