import type { Coords } from '@utils/geo';
import type { LogisticsEventKind, OrderCurrency, OrderListItem } from '../orders/order.types';

/**
 * One of the three things the admin has to act on next.
 *
 * It EXTENDS the order list item, which is the whole design: `actions`, `status` and `holdsInventory`
 * arrive from the same backend projection the agenda uses, so the quick action here and the one on a
 * ticket can never offer different moves. What the dashboard adds is the single EVENT this slot is
 * about, plus the delivery snapshots a driver needs to actually get there.
 */
export interface UpNextItem extends OrderListItem {
  event: {
    kind: LogisticsEventKind;
    at: string;
    /** Its time has passed and it still has not happened. */
    isOverdue: boolean;
    /** Whole minutes until `at`, negative once overdue. Computed SERVER-side against the payload's
     *  `generatedAt`, so a device with a skewed clock cannot disagree about what is late. */
    minutesUntil: number;
  };
  deliveryAddress: string;
  deliveryCoords?: Coords;
  deliveryInstructions?: string;
  deliveryContact: string;
}

/** A figure paired with the period before it. `deltaPercent` is ABSENT when the previous period was
 *  zero — the UI must render "sin comparación" rather than invent a percentage. */
export interface StatComparison {
  current: number;
  previous: number;
  deltaPercent?: number;
}

export interface RevenuePoint {
  /** `YYYY-MM` — a machine key; the client formats the visible label. */
  month: string;
  revenue: number;
  orders: number;
}

export interface TopProduct {
  productId: number;
  name: string;
  quantity: number;
  revenue: number;
}

/** One row of tomorrow's delivery summary: units of a product (of one variation) summed across every
 *  order delivering tomorrow — rented and sold alike. */
export interface TomorrowProduct {
  productId: number;
  /** Present only for a product with variations; each one is listed apart. */
  variantId?: number;
  name: string;
  variantLabel?: string;
  quantity: number;
  imageUrl?: string;
}

export interface StatusSlice {
  statusId: number;
  name: string;
  colorKey?: string;
  count: number;
}

export interface Dashboard {
  /** The instant every figure was computed at — the source for "actualizado hace…" and for every
   *  countdown on the screen. */
  generatedAt: string;
  upNext: UpNextItem[];
  /** The BUSINESS day (Guatemala) — the API zones it; the client never re-derives a figure. */
  today: {
    /** Scheduled today, done or not — and how many of those are already done. */
    deliveries: number;
    deliveriesDone: number;
    collections: number;
    collectionsDone: number;
    /** `overdueDeliveries + overdueCollections`. */
    overdue: number;
    overdueDeliveries: number;
    overdueCollections: number;
    /** Neither finished nor cancelled = toDeliver + toCollect + toClose. */
    active: number;
    activeToDeliver: number;
    activeToCollect: number;
    /** The work is done (collected, or a delivered purchase); only "finished" is missing. */
    activeToClose: number;
  };
  /** TOMORROW (the next business day) as ONE count: the live orders still to DELIVER that day —
   *  and their delivery SUMMARY per product. */
  tomorrow: {
    period: { from: string; to: string };
    /** Orders delivering tomorrow — collections never count here. One order, one delivery. */
    deliveries: number;
    /** Those orders' products summed per product/variation, biggest product first (the API's
     *  order — never re-sorted here). Empty when nothing goes out. */
    products: TomorrowProduct[];
  };
  month: {
    period: { from: string; to: string };
    revenue: StatComparison;
    orders: StatComparison;
    averageOrder: StatComparison;
    /** Money actually RECEIVED this month (scoped by `paidAt`, not by delivery date). `revenue` is
     *  what the month's work is worth; this is what came in, and the gap between them is what
     *  `outstanding` totals. */
    collected: StatComparison;
    /** Orders CANCELLED this month — the one figure here reporting work LOST rather than done. */
    cancelled: StatComparison;
  };
  outstanding: {
    amount: number;
    orders: number;
  };
  revenueTrend: RevenuePoint[];
  topProducts: TopProduct[];
  statusSplit: StatusSlice[];
  /** The security-deposit corner — occasional by nature, so a small block, never a headline. */
  deposits: DashboardDeposits;
  currency: OrderCurrency;
}

export interface DashboardDeposits {
  /** Delivered orders whose deposit is still open (the agenda's `depositSettlementPending`).
   *  `items` = the oldest deliveries, capped at 5; `orders`/`amount` count them all. */
  pending: { orders: number; amount: number; items: OrderListItem[] };
  /** Settlements first recorded this month, as they stand now. */
  month: {
    settled: number;
    refunded: number;
    retained: number;
    replacements: number;
    balanceDue: number;
  };
}

export interface DashboardEnvelope {
  dashboard: Dashboard;
}
