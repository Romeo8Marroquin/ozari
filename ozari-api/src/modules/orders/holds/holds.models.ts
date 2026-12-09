/**
 * The vocabulary of STOCK HOLDS — the "why" behind a rental availability figure (owner, 2026-12-02).
 *
 * `POST /orders/availability` always answered HOW MANY units of a pool are takeable for a window;
 * the admin building an order could see "30 disponibles" and nothing about where the other 70 went.
 * A hold names the order that has them — by its CLIENT, the way the owner thinks of an order, never
 * by its number — how many it holds, and WHY those units are not free for this window. It is the
 * very same set of rows the availability count subtracts (`buildRentedInWindowWhere`), so the
 * explanation can never disagree with the figure it explains.
 *
 * Admin tier only — shaped through `projectStockHolds`. A client must never learn who rents what.
 */

/**
 * WHY a held order's units are not free for the requested window. Two families, decided by the
 * held order's status flag and then by its ACTUALS (never by a status id):
 *
 * - a `WINDOW` status (booked, not out yet) holds by DATES:
 *   - `OVERLAP` — its rental period overlaps the requested one;
 *   - `TURNAROUND_BEFORE` — it ends before this order starts, but its units are still being washed
 *     when this delivery needs them (`orders.turnaroundMinutes`);
 *   - `TURNAROUND_AFTER` — it starts after this order ends, but THIS order's units would still be in
 *     the wash when it goes out;
 * - an `OUT` status (the units physically left the shelf) holds until they are projected back AND
 *   washed — scheduled pickup + washing while out, actual collection + washing once collected — so
 *   it appears only when that moment is after the window needs them, or when the pickup is overdue
 *   (then for every window — see `overdue`). By WHERE the units are:
 *   - `ON_ROUTE` — on its way to the client (nothing delivered yet);
 *   - `AT_CLIENT` — delivered and not collected yet;
 *   - `AWAITING_READY` — collected and still in the wash when this window starts. (The LIVE shelf
 *     still waits for "Listo"; planning ahead trusts the washing time — owner, 2026-12-08.)
 */
export type StockHoldReasonModel =
  | "OVERLAP"
  | "TURNAROUND_BEFORE"
  | "TURNAROUND_AFTER"
  | "ON_ROUTE"
  | "AT_CLIENT"
  | "AWAITING_READY";

/** One order holding units of ONE stock pool against the requested window. */
export interface StockHoldModel {
  orderId: number;
  /** The order's client — its delivery-name snapshot, decrypted. How the owner recognises an order. */
  clientName: string;
  /** Units of THIS pool the order holds (its lines on the pool summed — a shared pool's variants). */
  quantity: number;
  reason: StockHoldReasonModel;
  /**
   * The hold has outlived its plan: `AT_CLIENT`/`ON_ROUTE` past its pickup time (the collection was
   * never marked — it then holds EVERY window, since when the units come back is unknown), or
   * `AWAITING_READY` past its washing time ("Listo" was never pressed). Present only when true — it
   * is the one case where the admin can free units by updating the other order.
   */
  overdue?: true;
}

/** The held order's columns the classification reads — the `service` half of a held line row. */
export interface HeldOrderModel {
  id: number;
  serviceStatusId: number;
  serviceStart: Date;
  serviceEnd: Date;
  pickupAt: Date | null;
  deliveredAt: Date | null;
  collectedAt: Date | null;
  deliveryNameKms: string;
}

/** A held RENTAL line as the probe fetches it (`heldLineSelect`). */
export interface HeldLineModel {
  productId: number;
  variantId: number | null;
  quantity: number;
  service: HeldOrderModel;
}

/** The requested window and the clock rules it was checked with. */
export interface HoldWindowModel {
  windowStart: Date;
  windowEnd: Date;
  turnaroundMinutes: number;
  /** Decides `overdue` — passed in so the rule stays pure and testable. */
  now: Date;
}
