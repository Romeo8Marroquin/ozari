import { useTranslation } from 'react-i18next';
import { HiOutlineExclamationTriangle, HiOutlineInformationCircle } from 'react-icons/hi2';
import Collapse from '@components/Collapse';
import useMorphOnChange from '../useMorphOnChange';
import type { StockConflictEntry } from './orderHolds';

const KEY = 'modules.panel.orders.stockHolds';

interface OrderStockConflictsProps {
  /** `stockConflictEntries(...)` — empty folds the card away. */
  entries: StockConflictEntry[];
  /** Opens the holding order (the agenda's own detail page). */
  onViewOrder: (orderId: number) => void;
}

/**
 * The "why isn't everything available" card at the foot of the PRODUCTS section (owner, 2026-12-02).
 * The line hint says HOW MANY are takeable; this says WHERE THE REST ARE — per product, which orders
 * hold units for these dates, named by their CLIENT (the way the owner knows an order), how many, and
 * WHY: dates that overlap, a washing period on either side, units still with a client, or back and
 * waiting for "Listo". It never blocks anything: the order can still be created with what is free.
 *
 * Amber when the order is short on something (it wants more than it can get), neutral when it only
 * explains a figure. It appears and leaves with `Collapse`; a change of contents eases the height
 * (`useMorphOnChange`) instead of shoving the sections below.
 */
const OrderStockConflicts: React.FC<OrderStockConflictsProps> = ({ entries, onViewOrder }) => {
  const { t } = useTranslation();
  const anyShort = entries.some((entry) => entry.short);
  const signature = entries
    .map((entry) => `${entry.key}:${entry.available}:${entry.requested}:${entry.holds.map((h) => `${h.orderId}.${h.quantity}.${h.reason}`).join(',')}`)
    .join('|');
  const region = useMorphOnChange<HTMLDivElement>(signature);

  const summary = (entry: StockConflictEntry): string => {
    if (entry.removed) return t(`${KEY}.removed`, { count: entry.requested });
    if (entry.short) return t(`${KEY}.short`, { available: entry.available, count: entry.requested });
    return t(`${KEY}.available`, { count: entry.available });
  };

  return (
    <Collapse open={entries.length > 0} closedClassName="-mt-5">
      {entries.length > 0 && (
        <section
          aria-label={t(`${KEY}.title`)}
          className={`rounded-control px-4 py-3.5 ring-1 ${
            anyShort ? 'bg-amber-50/70 ring-amber-200/80' : 'bg-charcoal/[0.025] ring-black/[0.05]'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {anyShort ? (
              <HiOutlineExclamationTriangle aria-hidden className="mt-0.5 size-4.5 shrink-0 text-amber-600" />
            ) : (
              <HiOutlineInformationCircle aria-hidden className="mt-0.5 size-4.5 shrink-0 text-charcoal/45" />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-charcoal">{t(`${KEY}.title`)}</p>
              <p className="mt-0.5 text-xs leading-snug text-charcoal/60">{t(`${KEY}.description`)}</p>
            </div>
          </div>
          <div ref={region} className="min-w-0">
            <ul className="mt-3 flex flex-col gap-3">
              {entries.map((entry) => (
                <li key={entry.key} className="min-w-0">
                  <p className="flex flex-wrap items-baseline gap-x-1.5 text-sm">
                    <span className="min-w-0 font-medium break-words text-charcoal">{entry.name}</span>
                    <span className={entry.short ? 'text-amber-800' : 'text-charcoal/60'}>· {summary(entry)}</span>
                  </p>
                  {entry.holds.length > 0 ? (
                    <ul className="mt-1.5 flex flex-col gap-1.5 border-l-2 border-charcoal/10 pl-3">
                      {entry.holds.map((hold) => (
                        <li key={hold.orderId} className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs leading-snug">
                          <span className="min-w-0 text-charcoal/75">
                            <span className="font-semibold break-words text-charcoal">{hold.clientName}</span>
                            {' · '}
                            {t(`${KEY}.units`, { count: hold.quantity })}
                            {' — '}
                            {t(`${KEY}.reasons.${hold.reason}`)}
                            {hold.overdue && (
                              <span className="text-amber-800"> {t(`${KEY}.overdue.${hold.reason}`)}</span>
                            )}
                          </span>
                          <button
                            type="button"
                            onClick={() => onViewOrder(hold.orderId)}
                            className="rounded-chip px-1 font-medium text-charcoal/70 underline decoration-charcoal/30 underline-offset-4 transition-[color,background-color] duration-150 hover:bg-charcoal/[0.04] hover:text-charcoal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-magenta"
                          >
                            {t(`${KEY}.viewOrder`)}
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 text-xs leading-snug text-charcoal/60">{t(`${KEY}.noHolds`)}</p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
    </Collapse>
  );
};

export default OrderStockConflicts;
