import { describe, expect, it } from 'vitest';
import type { Product, ProductVariant } from '../products/product.types';
import type { StockHold } from './order.types';
import { holdsMapFrom, stockConflictEntries } from './orderHolds';

const hold = (orderId: number, clientName: string, quantity: number): StockHold => ({
  orderId,
  clientName,
  quantity,
  reason: 'OVERLAP',
});
const variant = (id: number, label: string): ProductVariant => ({ id, valueIds: [id], label, isDefault: false });

const chairs = { id: 3, name: 'Silla plegable' } as Product;
const tablecloth = { id: 8, name: 'Mantel', variants: [variant(81, 'Rojo'), variant(82, 'Azul')] } as Product;
const arch = { id: 9, name: 'Arco', sharedStock: true, variants: [variant(91, 'Con flores'), variant(92, 'Sin flores')] } as Product;
const products = new Map([chairs, tablecloth, arch].map((product) => [product.id, product]));

describe('holdsMapFrom', () => {
  it('keys each pool’s holds where its line will look — the product, or the variation’s own pool', () => {
    const map = holdsMapFrom([
      { productId: 3, available: 4, holds: [hold(77, 'Juan', 6)] },
      { productId: 8, available: 2, variants: [{ variantId: 81, available: 1, holds: [hold(78, 'Ana', 3)] }, { variantId: 82, available: 1 }] },
      // An empty list is "nothing held", not an entry.
      { productId: 5, available: 9, holds: [] },
    ]);
    expect([...map.keys()]).toEqual(['3:', '8:81']);
    expect(map.get('8:81')?.[0]?.clientName).toBe('Ana');
  });
});

describe('stockConflictEntries', () => {
  const availability = new Map<string, number | null>([
    ['3:', 4],
    ['8:81', 1],
    ['8:82', 5],
    ['9:91', 2],
    ['9:92', 2],
    ['5:', null],
  ]);
  const holds = new Map([
    ['3:', [hold(77, 'Juan Pérez', 6)]],
    ['9:', [hold(79, 'Rosa', 3)]],
  ]);

  it('explains a pool with holds even when the line still fits, and flags a short one', () => {
    const entries = stockConflictEntries(
      [{ productId: 3, variantId: null, quantity: '2' }],
      [],
      availability,
      holds,
      products,
    );
    expect(entries).toEqual([
      { key: '3:', name: 'Silla plegable', available: 4, requested: 2, short: false, removed: false, holds: [hold(77, 'Juan Pérez', 6)] },
    ]);
    const short = stockConflictEntries([{ productId: 3, variantId: null, quantity: '9' }], [], availability, holds, products);
    expect(short[0]?.short).toBe(true);
  });

  it('names the variation, and says when a pool is simply that small (short, nothing held)', () => {
    const entries = stockConflictEntries(
      [
        { productId: 8, variantId: 81, quantity: '3' }, // short, no holds → "es todo lo que hay"
        { productId: 8, variantId: 82, quantity: '1' }, // fits, no holds → nothing to explain
      ],
      [],
      availability,
      holds,
      products,
    );
    expect(entries).toEqual([
      { key: '8:81', name: 'Mantel — Rojo', available: 1, requested: 3, short: true, removed: false, holds: [] },
    ]);
  });

  it('sums the lines of ONE shared pool and names the product alone', () => {
    const entries = stockConflictEntries(
      [
        { productId: 9, variantId: 91, quantity: '1' },
        { productId: 9, variantId: 92, quantity: '2' },
      ],
      [],
      availability,
      holds,
      products,
    );
    expect(entries).toEqual([
      { key: '9:', name: 'Arco', available: 2, requested: 3, short: true, removed: false, holds: [hold(79, 'Rosa', 3)] },
    ]);
  });

  it('keeps explaining a REMOVED pair — unless it is a line again', () => {
    const removed = [{ productId: 3, variantId: null, quantity: 10 }];
    expect(stockConflictEntries([], removed, availability, holds, products)).toEqual([
      expect.objectContaining({ key: '3:', removed: true, requested: 10, short: true }),
    ]);
    // Re-added by hand: it is a line, measured as a line — the old request no longer applies.
    expect(
      stockConflictEntries([{ productId: 3, variantId: null, quantity: '1' }], removed, availability, holds, products),
    ).toEqual([expect.objectContaining({ removed: false, requested: 1 })]);
  });

  it('is silent where there is no figure to explain', () => {
    expect(
      stockConflictEntries(
        [
          { productId: null, variantId: null, quantity: '' }, // nothing picked
          { productId: 8, variantId: null, quantity: '2' }, // variation not chosen yet
          { productId: 5, variantId: null, quantity: '2' }, // not loaded in the catalog
          { productId: 3, variantId: null, quantity: 'x' }, // unparsable → asks for 0, still explained
        ],
        [],
        new Map([...availability, ['5:', null]]),
        holds,
        products,
      ).map((entry) => [entry.key, entry.requested]),
    ).toEqual([['3:', 0]]);
    // A rental with no pickup yet has no window figure at all.
    const unknown = new Map(products).set(5, { id: 5, name: 'Mesa' } as Product);
    expect(
      stockConflictEntries([{ productId: 5, variantId: null, quantity: '2' }], [], availability, holds, unknown),
    ).toEqual([]);
  });
});
