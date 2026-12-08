import type { LogisticsEventKindModel } from "../orders/logistics/logistics.models.js";
import type { OrderListItemResponseModel } from "../orders/orders.models.js";

/** A half-open instant range `[from, to)` — every period on this screen is expressed this way, so
 *  an order sitting exactly on a boundary belongs to one month and never to both. */
export interface DateRangeModel {
  from: Date;
  to: Date;
}

/**
 * One of the THREE things the admin has to care about next.
 *
 * It is an ORDER, represented by the single event it still has to perform — never a flat list of
 * events. An order with a delivery at 14:00 and a collection at 14:30 occupies ONE slot showing the
 * delivery; the moment that delivery is confirmed the same order re-enters the queue carrying its
 * collection, and re-sorts against everyone else by that new time. That is what makes the list
 * answer "what do I do now, then next, then after that" instead of listing the same job twice.
 *
 * It extends the ORDER LIST item deliberately: `actions` therefore comes from the lifecycle engine
 * already narrowed to this actor, so the quick action here and the one on the agenda can never
 * disagree about what is allowed.
 */
export interface UpNextItemResponseModel extends OrderListItemResponseModel {
  /** The event this slot is about — which physical trip, and when it is due. */
  event: {
    kind: LogisticsEventKindModel;
    at: Date;
    /** Its time has passed and it still has not happened. The one thing on this screen that is
     *  genuinely wrong rather than merely upcoming. */
    isOverdue: boolean;
    /** Whole minutes until `at` (negative once overdue) — computed server-side against the same
     *  `generatedAt` the rest of the payload uses, so every relative label on the screen agrees. */
    minutesUntil: number;
  };
  /** Where to go, decrypted. `deliveryCoords` is INHERITED from the list item — the lean list now
   *  carries the pin too, so every surface reads it from one projection. */
  deliveryAddress: string;
  /** How to get IN once you are there — the one delivery field the driver reads on arrival. */
  deliveryInstructions?: string;
  deliveryContact: string;
}

/** A money/volume figure for a period, paired with the same figure for the period before it. A
 *  number without its predecessor is trivia; with it, it is a direction. */
export interface StatComparisonModel {
  current: number;
  previous: number;
  /** Percentage change, or ABSENT when `previous` is 0 — "+∞%" and "+100%" are both lies about a
   *  month that started from nothing, so the client renders "sin comparación" instead. */
  deltaPercent?: number;
}

/** One bucket of the trailing-months revenue series. */
export interface RevenuePointModel {
  /** `YYYY-MM` — a stable machine key; the client formats the visible label in its own locale. */
  month: string;
  revenue: number;
  orders: number;
}

/** A product ranked by how much of it actually went out in the period. */
export interface TopProductModel {
  productId: number;
  name: string;
  quantity: number;
  revenue: number;
}

/**
 * One row of tomorrow's DELIVERY SUMMARY (owner, 2026-12-07): how many units of a product — of one
 * variation, when it has them — go out tomorrow, summed across EVERY order delivering then. Rented
 * and sold lines count together: both have to be readied and loaded the same way.
 */
export interface TomorrowProductModel {
  productId: number;
  /** The variation, for a product that has them — each one is listed apart. */
  variantId?: number;
  /** The product's current name. */
  name: string;
  /** The variation's label ("Blanca · Redonda"), from the newest line's snapshot. */
  variantLabel?: string;
  /** Σ units across tomorrow's orders. */
  quantity: number;
  /** The line's photo (`lineImageUrl` — the variation's first, else the product's showcase). */
  imageUrl?: string;
}

/** How many live orders sit in each lifecycle status — the "what is in flight" split. */
export interface StatusSliceModel {
  statusId: number;
  name: string;
  colorKey?: string;
  count: number;
}

/**
 * The security-deposit corner (EPIC-2-ORDERS §12). Deposits and damages are OCCASIONAL, so this is a
 * small block, not a headline: what must not be forgotten (delivered orders whose deposit is still
 * open) and what the month's settlements came to.
 */
export interface DashboardDepositsModel {
  /** Delivered, not cancelled, carrying a deposit (> 0) not recorded as "no recibido", and not
   *  settled yet — the same predicate as the list's `depositSettlementPending`. `items` are the oldest deliveries first,
   *  capped at `PENDING_DEPOSITS_LIMIT`; `orders`/`amount` count them all. */
  pending: {
    orders: number;
    /** Σ of their HELD deposits (`heldDeposit` — only a RECEIVED one counts; a pending one counts 0)
     *  — money in hand that is not the business's yet. */
    amount: number;
    items: OrderListItemResponseModel[];
  };
  /** Settlements FIRST recorded this month (scoped by `depositSettledAt`), as they stand now. */
  month: {
    settled: number;
    /** Σ deposit given back to clients. */
    refunded: number;
    /** Σ deposit kept for partial damage. */
    retained: number;
    /** Σ lost/broken units at their replacement value. */
    replacements: number;
    /** Σ what the deposits could not cover — billed to clients on top. */
    balanceDue: number;
  };
}

export interface DashboardCurrencyModel {
  id: number;
  iso4217Code: string;
  name: string;
  symbol: string;
}

/**
 * The whole admin dashboard in ONE response. Deliberately one call rather than six: every figure
 * here is a snapshot of the same instant (`generatedAt`), so the screen can never show a revenue
 * total from one moment beside a counter from another — and a dashboard that fans out into six
 * requests pays six cold-start round trips on a scale-to-zero backend.
 */
export interface DashboardResponseModel {
  /** The instant every figure below was computed at. The client's "actualizado hace…" and every
   *  countdown derive from this, never from the browser clock, so a skewed device still agrees with
   *  the server about what is overdue. */
  generatedAt: Date;
  upNext: UpNextItemResponseModel[];
  /** "Hoy" is the BUSINESS day (Guatemala, `@helpers/businessTime`), never the server's UTC day. */
  today: {
    /** Deliveries SCHEDULED today, done or not. */
    deliveries: number;
    /** …of which already delivered (`deliveredAt`). */
    deliveriesDone: number;
    /** Collections SCHEDULED today, done or not. */
    collections: number;
    /** …of which already collected (`collectedAt`). */
    collectionsDone: number;
    /** Pending events whose time has already passed (= `overdueDeliveries + overdueCollections`). */
    overdue: number;
    overdueDeliveries: number;
    overdueCollections: number;
    /** Orders neither finished nor cancelled — the real "open work" number. */
    active: number;
    /** Open and not delivered yet. */
    activeToDeliver: number;
    /** Open, delivered, with a pickup not collected yet. */
    activeToCollect: number;
    /** Open with the work done (collected, or a delivered purchase) — only "finished" is missing. */
    activeToClose: number;
  };
  /**
   * TOMORROW (owner, 2026-11-19/20): the orders to DELIVER on the next business day — live, not
   * delivered yet — as ONE count, plus their delivery SUMMARY per product (owner, 2026-12-07). Collections are
   * deliberately left out: the day ahead is planned around what goes OUT. An order has one delivery,
   * so `deliveries` is orders and deliveries at once.
   */
  tomorrow: {
    /** The business day counted (Guatemala midnights), so the client can name it. */
    period: DateRangeModel;
    /** Live orders whose delivery falls tomorrow and has not happened yet. */
    deliveries: number;
    /** THOSE orders' products, summed per product/variation — the next day's delivery summary.
     *  Biggest product first, its variations together. Empty when nothing goes out. */
    products: TomorrowProductModel[];
  };
  month: {
    period: DateRangeModel;
    revenue: StatComparisonModel;
    orders: StatComparisonModel;
    averageOrder: StatComparisonModel;
    /**
     * Money actually RECEIVED this month — scoped by `paidAt`, which is the one figure on this
     * screen that is not scoped by delivery date, and deliberately so.
     *
     * `revenue` is what the month's work is WORTH; this is what came in. They differ by exactly the
     * lag a small rental business lives with — an order delivered in July and settled in August
     * counts as July's revenue and August's cash — and the gap between them is the thing
     * `outstanding` is the running total of. Reporting only the first two would have shown a good
     * month while the bank account said otherwise.
     */
    collected: StatComparisonModel;
    /** Orders CANCELLED this month (scoped by delivery date, like every figure here). Excluded from
     *  `revenue`/`orders` by the LIVE filter — counted separately because a cancellation is the one
     *  number on this screen that reports work LOST rather than done. */
    cancelled: StatComparisonModel;
  };
  /** Money on orders that have gone out and are not marked paid — the number a small business
   *  actually chases. */
  outstanding: {
    amount: number;
    orders: number;
  };
  revenueTrend: RevenuePointModel[];
  topProducts: TopProductModel[];
  statusSplit: StatusSliceModel[];
  deposits: DashboardDepositsModel;
  currency: DashboardCurrencyModel;
}

export interface DashboardEnvelopeModel {
  dashboard: DashboardResponseModel;
}
