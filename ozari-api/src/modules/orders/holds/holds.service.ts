import { Prisma } from "@prisma/client";
import { decryptKms } from "@helpers/encryption.js";
import { RolesEnum } from "@models/enums/rolesEnum.js";
import type { ActorContextModel } from "../lifecycle/lifecycle.models.js";
import { poolKey, stockKey } from "../orders.service.js";
import type {
  HeldLineModel,
  HeldOrderModel,
  HoldWindowModel,
  StockHoldModel,
  StockHoldReasonModel,
} from "./holds.models.js";

const MINUTE_MS = 60 * 1000;

/**
 * The held-line SELECT — what the availability probe reads instead of a bare `groupBy`: the same
 * rows `buildRentedInWindowWhere` matches (so the count and its explanation are ONE query and can
 * never disagree), plus the held order's dates, actuals and client snapshot the "why" needs.
 */
export const heldLineSelect = {
  productId: true,
  variantId: true,
  quantity: true,
  service: {
    select: {
      id: true,
      serviceStatusId: true,
      serviceStart: true,
      serviceEnd: true,
      pickupAt: true,
      deliveredAt: true,
      collectedAt: true,
      deliveryNameKms: true,
    },
  },
} satisfies Prisma.ServiceDetailSelect;

/**
 * WHY one held order's units are not free for the window — see `StockHoldReasonModel`.
 *
 * An `OUT` status was matched because its units are not back (and washed) in time for the window —
 * or because its pickup is overdue — so its reason is WHERE the units physically are, read from the
 * ACTUALS (collected → in the wash, delivered → with the client, neither → on the way). A
 * `WINDOW` status holds by its dates, which `buildRentedInWindowWhere` already matched on three
 * possible grounds — this tells them apart: the periods overlap, or one of the two orders' WASHING
 * time is what joins them. Pure; `now` only decides `overdue`, with the SAME strict bound the query
 * uses for "the pickup passed and nobody marked it".
 */
export function classifyHold(
  order: Omit<HeldOrderModel, "id" | "deliveryNameKms">,
  holding: { out: readonly number[] },
  window: HoldWindowModel,
): { reason: StockHoldReasonModel; overdue: boolean } {
  if (holding.out.includes(order.serviceStatusId)) {
    if (order.collectedAt) {
      const washedAt = order.collectedAt.getTime() + window.turnaroundMinutes * MINUTE_MS;
      return { reason: "AWAITING_READY", overdue: washedAt < window.now.getTime() };
    }
    // Still out: late once the pickup passed with no collection marked — which is also what makes
    // the query hold it for EVERY window, so the flag tells the admin why it reaches this far.
    const overdue = order.pickupAt !== null && order.pickupAt < window.now;
    return { reason: order.deliveredAt ? "AT_CLIENT" : "ON_ROUTE", overdue };
  }
  if (order.serviceEnd <= window.windowStart) {
    return { reason: "TURNAROUND_BEFORE", overdue: false };
  }
  if (order.serviceStart >= window.windowEnd) {
    return { reason: "TURNAROUND_AFTER", overdue: false };
  }
  return { reason: "OVERLAP", overdue: false };
}

/**
 * Groups the held lines into holds PER STOCK POOL (keyed like `poolKey`, so the probe reads them with
 * the very key it counts by): one entry per order per pool — a shared pool sums an order's lines of
 * every configuration — largest holder first, `orderId` breaking ties so the list never shuffles.
 * A product absent from `productById` keeps the line's own identity, exactly like `sumByPool`.
 */
export function collectStockHolds(
  rows: readonly HeldLineModel[],
  productById: ReadonlyMap<number, { id: number; sharedStock: boolean }>,
  holding: { out: readonly number[] },
  window: HoldWindowModel,
): Map<string, StockHoldModel[]> {
  const byPool = new Map<string, Map<number, StockHoldModel>>();
  for (const row of rows) {
    const product = productById.get(row.productId);
    const key = product ? poolKey(product, row.variantId) : stockKey(row.productId, row.variantId);
    const orders = byPool.get(key) ?? new Map<number, StockHoldModel>();
    const existing = orders.get(row.service.id);
    if (existing) {
      existing.quantity += row.quantity;
    } else {
      const { reason, overdue } = classifyHold(row.service, holding, window);
      orders.set(row.service.id, {
        orderId: row.service.id,
        clientName: decryptKms(row.service.deliveryNameKms),
        quantity: row.quantity,
        reason,
        ...(overdue && { overdue: true as const }),
      });
    }
    byPool.set(key, orders);
  }
  return new Map(
    [...byPool].map(([key, orders]) => [
      key,
      [...orders.values()].sort((a, b) => b.quantity - a.quantity || a.orderId - b.orderId),
    ]),
  );
}

/**
 * The ONE place a pool's holds reach the response — the tiering rule, mirroring
 * `projectDriverAvailability`. **Admin** runs the business and sees who holds what and why;
 * **anyone else** learns nothing (`{}`): a future client tier must never learn another client's
 * name, a count of what is rented, or that a booking exists at all (EPIC-2-ORDERS §10.C). An empty
 * list is omitted too, so "nothing held" reads as the field's absence.
 */
export function projectStockHolds(
  actor: Pick<ActorContextModel, "role">,
  holds: readonly StockHoldModel[] | undefined,
): { holds?: StockHoldModel[] } {
  if (actor.role !== RolesEnum.Admin || !holds || holds.length === 0) {
    return {};
  }
  return { holds: [...holds] };
}
