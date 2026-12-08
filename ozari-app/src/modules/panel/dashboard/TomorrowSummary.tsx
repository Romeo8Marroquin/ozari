import { useTranslation } from 'react-i18next';
import { HiOutlineTruck } from 'react-icons/hi2';
import Collapse from '@components/Collapse';
import CrossfadeImage from '@components/CrossfadeImage';
import MorphSwap from '@components/MorphSwap';
import useMorphOnChange from '../useMorphOnChange';
import type { Dashboard, TomorrowProduct } from './dashboard.types';
import { formatBusinessDay } from './dashboardFormat';

const KEY = 'modules.panel.dashboard.tomorrow';

/** A row's identity: the product, or one of its variations (each is listed apart). */
const rowKey = (product: TomorrowProduct): string =>
  `${product.productId}:${product.variantId ?? ''}`;

/**
 * "Entregas de mañana" — how many orders go OUT tomorrow (owner, 2026-11-19/20), and their DELIVERY
 * SUMMARY: what goes out, per product, so it can be readied today (owner, 2026-12-07). Collections are deliberately not counted — the day ahead is
 * planned around the deliveries — so an order only coming back tomorrow is absent, and one delivering
 * tomorrow counts whenever it comes back. It sits under today's queue: the front door answers "what
 * now" with cards and "what goes out next" with one line and its summary — never more cards.
 *
 * - **The count** is the API's (`tomorrow.deliveries`); a day with nothing to deliver says so in
 *   words rather than printing a zero. The day is named from the API's own period in the business's
 *   zone, so an admin abroad still reads Guatemala's tomorrow.
 * - **"Resumen"** is the API's `tomorrow.products`: every product of those orders summed
 *   across them (6 + 2 + 3 tables = 11), rented and sold alike, each variation apart, biggest product
 *   first — the API's order, never re-sorted here. Each row wears its order line's photo.
 *
 * Nothing here repaints (FRONTEND-DOCTRINE §4): the count cross-fades (`MorphSwap`), the list eases
 * open/shut with the day (`Collapse`), and a refetch that changes it adapts in place — the box eases
 * its height, surviving rows glide to their new cells, new ones rise in (`useMorphOnChange`), a
 * changed total cross-fades, and a photo fades in only once loaded (`CrossfadeImage`). The tiles
 * answer to the CARD's width (`@container`), never the window's.
 */
const TomorrowSummary: React.FC<{ tomorrow: Dashboard['tomorrow'] }> = ({ tomorrow }) => {
  const { t } = useTranslation();
  const { deliveries, products } = tomorrow;
  const keys = products.map(rowKey).join('|');
  const region = useMorphOnChange<HTMLDivElement>(
    products.map((product) => `${rowKey(product)}=${product.quantity}`).join('|'),
    '.prep-flip',
    // Rows only MOVE when the set or its order changes; a new total alone just cross-fades.
    keys,
  );

  return (
    <section
      aria-label={t(`${KEY}.title`)}
      className="card-item @container flex min-w-0 flex-col rounded-card bg-white px-4 py-3 ring-1 ring-black/[0.04]"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        {/* The label is what gives way when the row folds — the figure stays whole. */}
        <div className="flex min-w-0 grow basis-40 items-center gap-2">
          <span className="grid size-7 shrink-0 place-items-center rounded-chip bg-charcoal/[0.05] text-charcoal/60">
            <HiOutlineTruck aria-hidden className="size-4" />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-charcoal">{t(`${KEY}.title`)}</p>
            <p className="truncate text-[11px] text-charcoal/45 first-letter:uppercase">
              {formatBusinessDay(tomorrow.period.from)}
            </p>
          </div>
        </div>

        <MorphSwap swapKey={deliveries}>
          {deliveries === 0 ? (
            <span className="text-xs text-charcoal/50">{t(`${KEY}.none`)}</span>
          ) : (
            <span className="text-base font-bold tabular-nums text-charcoal">
              {t(`${KEY}.orders`, { count: deliveries })}
            </span>
          )}
        </MorphSwap>
      </div>

      <Collapse open={products.length > 0}>
        {products.length > 0 && (
          // Padding, not margin: the fold's inner box clips, and the space must close with it.
          <div className="pt-3">
            <div className="flex min-w-0 flex-col gap-2.5 border-t border-black/[0.06] pt-3">
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-charcoal/50">
                  {t(`${KEY}.summary`)}
                </h3>
                <p className="text-[11px] text-charcoal/40">{t(`${KEY}.summaryHint`)}</p>
              </div>
              <div ref={region} className="min-w-0">
                <ul
                  aria-label={t(`${KEY}.summary`)}
                  className="grid gap-2 @min-[28rem]:grid-cols-2 @min-[46rem]:grid-cols-3 @min-[66rem]:grid-cols-4"
                >
                  {products.map((product) => (
                    <li
                      key={rowKey(product)}
                      data-flip-id={rowKey(product)}
                      className="prep-flip flex min-w-0 items-center gap-3 rounded-control bg-charcoal/[0.03] py-2 pl-2 pr-3"
                    >
                      <CrossfadeImage
                        src={product.imageUrl}
                        className="size-10 shrink-0 rounded-chip ring-1 ring-black/[0.04]"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-charcoal">
                          {product.name}
                        </span>
                        {product.variantLabel && (
                          <span className="block truncate text-[11px] text-charcoal/50">
                            {product.variantLabel}
                          </span>
                        )}
                      </span>
                      <MorphSwap
                        swapKey={product.quantity}
                        className="shrink-0 text-base font-bold tabular-nums text-charcoal"
                      >
                        {product.quantity}
                      </MorphSwap>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        )}
      </Collapse>
    </section>
  );
};

export default TomorrowSummary;
