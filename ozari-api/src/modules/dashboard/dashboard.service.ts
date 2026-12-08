import { Prisma } from "@prisma/client";
import {
  businessDayRange,
  businessMonthKey,
  businessMonthRange,
  trailingBusinessMonthKeys,
} from "@helpers/businessTime.js";
import { decryptKms } from "@helpers/encryption.js";
import { pendingLogisticsEvents } from "../orders/logistics/logistics.service.js";
import type { LogisticsEventModel } from "../orders/logistics/logistics.models.js";
import {
  computeSettlementMoney,
  heldDeposit,
  lineImageUrl,
  linePhotoSelect,
  orderListInclude,
  projectOrderListItem,
  stockKey,
  type DepositLineModel,
  type OrderProjectionContextModel,
} from "../orders/orders.service.js";
import type {
  DashboardDepositsModel,
  DateRangeModel,
  RevenuePointModel,
  StatComparisonModel,
  TomorrowProductModel,
  UpNextItemResponseModel,
} from "./dashboard.models.js";

const MINUTE_MS = 60 * 1000;

/**
 * The "up next" queue is TODAY's work and nothing else (owner, 2026-11-19): every order whose next
 * event falls before the end of the business day — overdue ones included, since a late delivery is
 * still today's job — however many there are. The screen shows one row and folds the rest behind
 * "Ver más". What comes AFTER today is not a card: tomorrow is a COUNT and its summary per product
 * (`tomorrow`), and the agenda holds the rest.
 *
 * This is a safety ceiling, per candidate query and on the merged queue — not a business rule. A real
 * day is a handful of events; fifty bounds the payload if orders are left un-advanced for weeks (each
 * one would count as overdue, i.e. "today's work").
 */
export const UP_NEXT_MAX = 50;

/** How many months of history the revenue trend covers, including the current (partial) one. */
export const TREND_MONTHS = 12;

/** How many products the "most rented" ranking lists. */
export const TOP_PRODUCTS_LIMIT = 5;

/**
 * The Prisma `include` for a dashboard order: the LIST shape plus nothing. The delivery snapshots
 * the up-next card needs (address, pin, instructions, contact) are plain columns on `services`, so
 * they arrive with the row itself — reusing `orderListInclude` verbatim is what keeps this endpoint
 * and the agenda projecting orders through the SAME function.
 */
export const dashboardOrderInclude = orderListInclude;

/** An order row as the dashboard fetches it — the list shape plus the encrypted delivery snapshots. */
export type DashboardOrderRow = Prisma.ServiceGetPayload<{
  include: typeof dashboardOrderInclude;
}>;

/**
 * The calendar month containing `now`, shifted by `offsetMonths` (0 = this month, -1 = last month).
 *
 * Half-open `[from, to)` so an order timestamped exactly at midnight on the 1st belongs to the new
 * month and to nothing else. The boundaries are the BUSINESS's midnights (Guatemala), never the
 * server's — Cloud Run is UTC, and building them from the process clock shifted every month by six
 * hours (an 8:30 p. m. order on the 30th counted toward the next month).
 */
export function monthRange(now: Date, offsetMonths = 0): DateRangeModel {
  return businessMonthRange(now, offsetMonths);
}

/** The business day containing `now` (shifted by `offsetDays`: 1 = tomorrow), half-open like every
 *  other range here. "Hoy" on the dashboard is the owner's day — 00:00 to 24:00 in Guatemala —
 *  whatever zone the server runs in. */
export function dayRange(now: Date, offsetDays = 0): DateRangeModel {
  return businessDayRange(now, offsetDays);
}

/** `YYYY-MM` for a date — the trend series' stable machine key (the client formats the label), in
 *  the business's month. */
export function monthKey(date: Date): string {
  return businessMonthKey(date);
}

/**
 * The trailing `count` months ending with the one containing `now`, oldest first. Returned as keys
 * rather than ranges because the bucketing below is a lookup, not a series of comparisons.
 */
export function trailingMonthKeys(now: Date, count: number): string[] {
  return trailingBusinessMonthKeys(now, count);
}

/**
 * Percentage change from `previous` to `current`, or `undefined` when `previous` is 0.
 *
 * The absence is the point: every "+100%" or "+∞%" badge on a month that started from nothing is a
 * lie dressed as insight. The client renders "sin comparación" when this is absent, which is both
 * true and useful. Rounded to one decimal — more precision than that is noise on a monthly figure.
 */
export function percentDelta(current: number, previous: number): number | undefined {
  if (previous === 0) {
    return undefined;
  }
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

/** Pairs a figure with its predecessor and the delta between them. */
export function compare(current: number, previous: number): StatComparisonModel {
  const delta = percentDelta(current, previous);
  return { current, previous, ...(delta !== undefined && { deltaPercent: delta }) };
}

/**
 * The one event an order still has to perform NEXT, or `null` when it has none (finished, cancelled,
 * or a purchase-only order already delivered).
 *
 * Built on {@link pendingLogisticsEvents}, which is the single source of "what is still owed" — the
 * same predicate the driver-availability pad uses. That reuse is what makes the dashboard agree with
 * the calendar automatically: a rewind clears an actual, the event becomes pending again, and it
 * reappears here without this file knowing anything about statuses.
 */
export function nextPendingEvent(order: {
  deliveryAt: Date;
  pickupAt: Date | null;
  deliveredAt: Date | null;
  collectedAt: Date | null;
  cancelledAt: Date | null;
}): LogisticsEventModel | null {
  const pending = pendingLogisticsEvents(order);
  if (pending.length === 0) {
    return null;
  }
  return pending.reduce((earliest, event) =>
    event.at.getTime() < earliest.at.getTime() ? event : earliest,
  );
}

/**
 * The up-next queue, earliest next event first: EVERY order whose next pending event falls before
 * `until` (the end of the business day — so today's work and everything overdue), capped at `max`.
 * A quiet day is an EMPTY queue, never padded with tomorrow (owner, 2026-11-19).
 *
 * Orders with nothing pending drop out entirely. Ties break by order id so the list is stable across
 * refetches — two deliveries scheduled for the same minute must not swap places every 60 seconds.
 */
export function selectUpNext<T extends { id: number }>(
  rows: readonly T[],
  eventOf: (row: T) => LogisticsEventModel | null,
  { max, until }: { max: number; until: Date },
): { row: T; event: LogisticsEventModel }[] {
  return rows
    .flatMap((row) => {
      const event = eventOf(row);
      return event && event.at.getTime() < until.getTime() ? [{ row, event }] : [];
    })
    .sort(
      (a, b) => a.event.at.getTime() - b.event.at.getTime() || a.row.id - b.row.id,
    )
    .slice(0, max);
}

/**
 * Projects one up-next slot: the ORDER LIST item (so `actions`, `status` and `holdsInventory` come
 * from the very same projection the agenda uses) plus the event this slot is about and the delivery
 * snapshots the driver needs to actually get there.
 *
 * `minutesUntil` is computed against `now` — the payload's `generatedAt` — and not left to the
 * browser: a device with a skewed clock would otherwise disagree with the server about what is
 * overdue, and "overdue" is the one label on this screen that must be trusted.
 */
export function projectUpNextItem(
  order: DashboardOrderRow,
  event: LogisticsEventModel,
  context: OrderProjectionContextModel,
  now: Date,
): UpNextItemResponseModel {
  return {
    ...projectOrderListItem(order, context),
    event: {
      kind: event.kind,
      at: event.at,
      isOverdue: event.at.getTime() < now.getTime(),
      minutesUntil: Math.round((event.at.getTime() - now.getTime()) / MINUTE_MS),
    },
    deliveryAddress: decryptKms(order.deliveryAddressKms),
    ...(order.deliveryInstructionsKms && {
      deliveryInstructions: decryptKms(order.deliveryInstructionsKms),
    }),
    deliveryContact: decryptKms(order.deliveryContactKms),
  };
}

/**
 * Buckets raw `(deliveryAt, totalAmount)` pairs into the trailing-months series, oldest first, with
 * empty months present as zeros — a gap in a bar chart must read as "no business that month", never
 * as a missing bar the eye skips over.
 *
 * Bucketing happens in memory ON PURPOSE rather than as a `date_trunc` group-by: at this business's
 * scale a year is a few hundred rows, and keeping it here makes the month boundaries obey exactly
 * the same {@link monthKey} rule as the rest of the screen instead of Postgres's timezone handling.
 * **The trigger to move it into SQL** is the year's order count reaching a few thousand — at which
 * point it becomes one `date_trunc('month', delivery_at)` group-by and this function's tests become
 * that query's contract.
 */
export function bucketRevenueByMonth(
  rows: readonly { deliveryAt: Date; totalAmount: Prisma.Decimal }[],
  now: Date,
  months: number,
): RevenuePointModel[] {
  const series = new Map<string, RevenuePointModel>(
    trailingMonthKeys(now, months).map((month) => [
      month,
      { month, revenue: 0, orders: 0 },
    ]),
  );
  for (const row of rows) {
    const bucket = series.get(monthKey(row.deliveryAt));
    // A row outside the window can only appear if the query and this call disagree about the range;
    // ignoring it keeps the series honest rather than inventing a 13th bar.
    if (bucket) {
      bucket.revenue = round2(bucket.revenue + Number(row.totalAmount));
      bucket.orders += 1;
    }
  }
  return [...series.values()];
}

/**
 * The `select` for one of tomorrow's order lines: its identity (product + variation), how many, the
 * variation's label snapshot, and what `lineImageUrl` reads — so the delivery summary shows each
 * product with the very photo its order line shows.
 */
export const tomorrowLineSelect = {
  productId: true,
  variantId: true,
  variantLabel: true,
  quantity: true,
  ...linePhotoSelect,
} satisfies Prisma.ServiceDetailSelect;

/** A line fetched with `tomorrowLineSelect`. */
export type TomorrowLineRow = Prisma.ServiceDetailGetPayload<{ select: typeof tomorrowLineSelect }>;

/**
 * Tomorrow's DELIVERY SUMMARY (owner, 2026-12-07): every line of every order delivering tomorrow,
 * summed per product and variation — three orders of 6, 2 and 3 tables are "11 tables". Rented and
 * sold lines count together (both have to be readied and loaded); two variations of one product stay apart
 * (white and gold chairs are not interchangeable on the truck).
 *
 * Expects the lines NEWEST first: the first line seen for a row gives its label and photo, so a
 * variation renamed since an older order still reads as it does today.
 *
 * Sorted by the PRODUCT's total, biggest first — the big jobs lead — with its variations kept
 * together (biggest first), and names breaking ties so the list never reshuffles between refetches.
 */
export function summarizeTomorrowProducts(
  lines: readonly TomorrowLineRow[],
): TomorrowProductModel[] {
  // Each row points at its PRODUCT's running total, so the sort reads it without a second pass.
  const products = new Map<number, { total: number }>();
  const entries = new Map<
    string,
    { row: TomorrowProductModel; variantId: number | null; product: { total: number } }
  >();
  for (const line of lines) {
    let product = products.get(line.productId);
    if (!product) {
      product = { total: 0 };
      products.set(line.productId, product);
    }
    product.total += line.quantity;
    const key = stockKey(line.productId, line.variantId);
    const entry = entries.get(key);
    if (entry) {
      entry.row.quantity += line.quantity;
      continue;
    }
    const imageUrl = lineImageUrl(line);
    entries.set(key, {
      row: {
        productId: line.productId,
        ...(line.variantId !== null && { variantId: line.variantId }),
        name: line.product.name,
        ...(line.variantLabel && { variantLabel: line.variantLabel }),
        quantity: line.quantity,
        ...(imageUrl && { imageUrl }),
      },
      variantId: line.variantId,
      product,
    });
  }
  return [...entries.values()]
    .sort(
      (a, b) =>
        b.product.total - a.product.total ||
        a.row.name.localeCompare(b.row.name, "es") ||
        a.row.productId - b.row.productId ||
        b.row.quantity - a.row.quantity ||
        (a.row.variantLabel ?? "").localeCompare(b.row.variantLabel ?? "", "es") ||
        // Only two variations of one product get here, so neither id is null.
        Number(a.variantId) - Number(b.variantId),
    )
    .map((entry) => entry.row);
}

/** How many open-deposit orders the dashboard lists by name (the count covers them all). */
export const PENDING_DEPOSITS_LIMIT = 5;

/** The `select` for a settled order: exactly what `summarizeSettlements` re-derives the outcome from. */
export const settledDepositSelect = {
  depositRetainedAmount: true,
  // Only a RECEIVED collection holds the deposit (`heldDeposit`) — the summary must know it.
  depositReceivedAt: true,
  serviceDetails: {
    where: { isActive: true },
    select: {
      isRental: true,
      quantity: true,
      securityDeposit: true,
      replacementPrice: true,
      damagedQuantity: true,
    },
  },
} satisfies Prisma.ServiceSelect;

/** A settled order as the month summary reads it: the retention + its lines' snapshots and damage. */
export interface SettledDepositRowModel {
  depositRetainedAmount: Prisma.Decimal | null;
  depositReceivedAt: Date | null;
  serviceDetails: readonly (DepositLineModel & { damagedQuantity: number })[];
}

/**
 * The dashboard's deposit corner: EVERY open deposit counted and summed, the oldest few listed
 * through the agenda's own projection, and the month's settlements totalled.
 */
export function projectDeposits(
  pendingRows: readonly DashboardOrderRow[],
  settledRows: readonly SettledDepositRowModel[],
  context: OrderProjectionContextModel,
): DashboardDepositsModel {
  return {
    pending: {
      orders: pendingRows.length,
      // The HELD deposits — only a RECEIVED one is "in hand"; a pending or waived one counts 0.
      amount: round2(pendingRows.reduce((sum, row) => sum + heldDeposit(row), 0)),
      items: pendingRows
        .slice(0, PENDING_DEPOSITS_LIMIT)
        .map((row) => projectOrderListItem(row, context)),
    },
    month: summarizeSettlements(settledRows),
  };
}

/**
 * Totals the month's settlements through the SAME formula the order detail uses
 * (`computeSettlementMoney`), so the dashboard can never disagree with any single order.
 */
export function summarizeSettlements(
  rows: readonly SettledDepositRowModel[],
): DashboardDepositsModel["month"] {
  const month = { settled: rows.length, refunded: 0, retained: 0, replacements: 0, balanceDue: 0 };
  for (const row of rows) {
    const retained = Number(row.depositRetainedAmount ?? 0);
    const replacements = round2(
      row.serviceDetails.reduce(
        (sum, line) => sum + Number(line.replacementPrice ?? 0) * line.damagedQuantity,
        0,
      ),
    );
    const money = computeSettlementMoney(heldDeposit(row), retained, replacements);
    month.refunded = round2(month.refunded + money.refundAmount);
    month.retained = round2(month.retained + retained);
    month.replacements = round2(month.replacements + replacements);
    month.balanceDue = round2(month.balanceDue + money.balanceDue);
  }
  return month;
}

/** Money rounded to cents — repeated float addition otherwise surfaces as `1234.5600000000002`. */
export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * What is still owed to the business: the total of orders that are not cancelled and not marked
 * paid, minus whatever deposit was already taken. Clamped at zero per order — a deposit larger than
 * the total is a data-entry slip, and surfacing it as negative "por cobrar" would quietly reduce the
 * headline figure instead of showing the real one.
 */
export function outstandingFrom(
  rows: readonly { totalAmount: Prisma.Decimal; depositAmount: Prisma.Decimal | null }[],
): { amount: number; orders: number } {
  let amount = 0;
  let orders = 0;
  for (const row of rows) {
    const owed = Number(row.totalAmount) - Number(row.depositAmount ?? 0);
    if (owed > 0) {
      amount = round2(amount + owed);
      orders += 1;
    }
  }
  return { amount, orders };
}
