import type { Product } from '../products/product.types';
import { hasVariants, lineDisplayName, poolKeyOf, stockKey, variantFor } from '../products/productVariations';
import type { ProductAvailability, StockHold } from './order.types';
import { parseLineQuantity } from './SchemaCreateOrder';

/**
 * The probe's HOLDS as one map keyed by STOCK POOL (`poolKeyOf`): a plain or shared-stock product's
 * holds under `stockKey(productId)`, a variation's own pool under `stockKey(productId, variantId)` —
 * exactly where the API put them, so a line finds its pool's explanation with the key it caps by.
 */
export function holdsMapFrom(list: readonly ProductAvailability[]): Map<string, StockHold[]> {
  const map = new Map<string, StockHold[]>();
  list.forEach((item) => {
    if (item.holds?.length) map.set(stockKey(item.productId), item.holds);
    (item.variants ?? []).forEach((variant) => {
      if (variant.holds?.length) map.set(stockKey(item.productId, variant.variantId), variant.holds);
    });
  });
  return map;
}

/** A pair the availability reconcile took OUT of the order (nothing left for the window), with what
 *  the admin had asked for — so the card can still say why it is gone. */
export interface RemovedPair {
  productId: number;
  variantId: number | null;
  quantity: number;
}

/** One entry of the "why isn't everything available" card: a stock POOL the order touches. */
export interface StockConflictEntry {
  /** The pool key — stable across probes, the React key. */
  key: string;
  /** What the admin sees on the line: the product, plus its variation unless the pool is shared. */
  name: string;
  /** Takeable for the window. */
  available: number;
  /** What the order asks of the pool (its lines summed), or what it asked before being removed. */
  requested: number;
  /** The order wants more than the pool can give. */
  short: boolean;
  /** The reconcile removed it: nothing was left for the window. */
  removed: boolean;
  /** Who holds the rest and why — empty when the pool is simply that small. */
  holds: StockHold[];
}

/**
 * Every pool the order touches that has something to EXPLAIN, in line order (removed pairs last):
 *
 * - a pool with HOLDS — other orders have some of its units for these dates. Shown even when the
 *   line still fits, because "why only 30 of 100?" is the question the admin asks before a client
 *   asks for more (owner, 2026-12-02);
 * - a pool the order is SHORT on with no holds at all — then the explanation is that the inventory
 *   simply is that small (or a sale's shelf is that low), which is worth saying rather than leaving
 *   the admin to look for a booking that does not exist;
 * - a pair the reconcile REMOVED — gone from the lines, so without this its reason would vanish too.
 *
 * Silent wherever the figure is unknown (no window yet, a line still choosing its variation) — the
 * card explains a number, and there is no number to explain. Pure.
 */
export function stockConflictEntries(
  lines: ReadonlyArray<{ productId: number | null; variantId: number | null; quantity: string }>,
  removed: readonly RemovedPair[],
  availability: ReadonlyMap<string, number | null>,
  holds: ReadonlyMap<string, StockHold[]>,
  products: ReadonlyMap<number, Product>,
): StockConflictEntry[] {
  const byPool = new Map<string, StockConflictEntry>();
  const consider = (productId: number, variantId: number | null, quantity: number, wasRemoved: boolean): void => {
    const product = products.get(productId);
    if (!product || (hasVariants(product) && variantId == null)) return;
    const available = availability.get(stockKey(productId, variantId));
    if (available == null) return;
    const key = poolKeyOf(product, productId, variantId);
    const existing = byPool.get(key);
    if (existing) {
      // Several lines of ONE shared pool ask for it together (the API sums them the same way). A
      // pair already on the lines is never also "removed" — re-adding it made it a line again.
      if (!wasRemoved) existing.requested += quantity;
      return;
    }
    byPool.set(key, {
      key,
      name: product.sharedStock
        ? product.name
        : lineDisplayName({ productName: product.name, variantLabel: variantFor(product, variantId)?.label }),
      available,
      requested: quantity,
      short: false,
      removed: wasRemoved,
      holds: holds.get(key) ?? [],
    });
  };
  lines.forEach((line) => {
    if (line.productId != null) consider(line.productId, line.variantId, parseLineQuantity(line.quantity) ?? 0, false);
  });
  removed.forEach((pair) => consider(pair.productId, pair.variantId, pair.quantity, true));
  return [...byPool.values()]
    .map((entry) => ({ ...entry, short: entry.requested > entry.available }))
    .filter((entry) => entry.holds.length > 0 || entry.short);
}
