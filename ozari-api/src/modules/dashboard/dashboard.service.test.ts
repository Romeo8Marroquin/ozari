import { beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { encryptKms } from "@helpers/encryption.js";
import { encodeCoords } from "@helpers/geo.js";
import { makeProjectionContext } from "@/tests/fixtures/lifecycleCatalog.js";
import {
  TREND_MONTHS,
  UP_NEXT_MAX,
  bucketRevenueByMonth,
  compare,
  dayRange,
  monthKey,
  monthRange,
  nextPendingEvent,
  outstandingFrom,
  percentDelta,
  projectUpNextItem,
  round2,
  selectUpNext,
  summarizeSettlements,
  summarizeTomorrowProducts,
  trailingMonthKeys,
  type DashboardOrderRow,
  type SettledDepositRowModel,
  type TomorrowLineRow,
} from "./dashboard.service.js";

const VALID_ENCRYPTION_KEY =
  "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

beforeAll(() => {
  process.env["ENCRYPTION_KEY"] = VALID_ENCRYPTION_KEY;
});

const DELIVERY_AT = new Date("2026-08-01T14:00:00Z");
const PICKUP_AT = new Date("2026-08-02T10:00:00Z");

const makeRow = (overrides: Partial<DashboardOrderRow> = {}): DashboardOrderRow => ({
  id: 7,
  userId: null,
  clientRegistryId: 3,
  deliveryNameKms: encryptKms("María López"),
  deliveryContactKms: encryptKms("5555-1234"),
  deliveryAddressKms: encryptKms("Zona 10, 4a avenida 5-55"),
  deliveryCoordsKms: null,
  deliveryInstructionsKms: null,
  description: null,
  eventTypeId: 1,
  deliveryAt: DELIVERY_AT,
  pickupAt: PICKUP_AT,
  deliveredAt: null,
  collectedAt: null,
  readyAt: null,
  serviceStart: DELIVERY_AT,
  serviceEnd: PICKUP_AT,
  assignedUserId: 1,
  totalAmount: new Prisma.Decimal("450.00"),
  deliveryAmount: null,
  depositAmount: null,
  discountAmount: null,
  discountReason: null,
  paidAt: null,
  cancelledAt: null,
  cancelReason: null,
  currencyId: 1,
  serviceStatusId: 1,
  paymentStatusId: 1,
  paymentMethodId: null,
  comment: null,
  invoiceNumberKms: null,
  isActive: true,
  updatedAt: null,
  createdAt: new Date("2026-07-16T12:00:00Z"),
  eventType: { id: 1, name: "Evento familiar" },
  serviceStatus: { id: 1, name: "Pendiente" },
  paymentStatus: { id: 1, name: "Pendiente" },
  currency: { id: 1, iso4217Code: "GTQ", name: "Quetzal", symbol: "Q" },
  assignedUser: null,
  serviceDetails: [{ quantity: 2, isRental: true }],
  ...overrides,
});

/** A schedule-shaped order, the only thing `nextPendingEvent` reads. */
const schedule = (overrides: Partial<Parameters<typeof nextPendingEvent>[0]> = {}) => ({
  deliveryAt: DELIVERY_AT,
  pickupAt: PICKUP_AT,
  deliveredAt: null,
  collectedAt: null,
  cancelledAt: null,
  ...overrides,
});

describe("period ranges", () => {
  // Every instant here is written in UTC on purpose: the boundaries are the BUSINESS's midnights
  // (Guatemala, UTC−6 → 06:00Z), whatever zone the test machine or the server runs in. The old local
  // construction passed on a developer's machine in Guatemala and was wrong on Cloud Run (UTC).
  const now = new Date("2026-08-15T15:30:00Z"); // 15 Aug 2026, 09:30 in Guatemala

  it("monthRange is the half-open business month containing `now`", () => {
    expect(monthRange(now)).toEqual({
      from: new Date("2026-08-01T06:00:00Z"),
      to: new Date("2026-09-01T06:00:00Z"),
    });
  });

  it("monthRange walks backwards across a year boundary", () => {
    // -8 months from August 2026 is December 2025.
    expect(monthRange(now, -8)).toEqual({
      from: new Date("2025-12-01T06:00:00Z"),
      to: new Date("2026-01-01T06:00:00Z"),
    });
  });

  it("dayRange is the half-open business day", () => {
    expect(dayRange(now)).toEqual({
      from: new Date("2026-08-15T06:00:00Z"),
      to: new Date("2026-08-16T06:00:00Z"),
    });
  });

  it("an 8:30 p. m. event belongs to TODAY in Guatemala, though it is already tomorrow in UTC", () => {
    // The production bug (2026-11-13): looked at in the afternoon, an evening delivery the same day
    // fell outside a UTC "today" and the card read "Entregas de hoy 0".
    const afternoon = new Date("2026-11-13T21:00:00Z"); // 15:00 in Guatemala
    const eveningDelivery = new Date("2026-11-14T02:30:00Z"); // 20:30 in Guatemala, same day
    const { from, to } = dayRange(afternoon);
    expect(eveningDelivery >= from && eveningDelivery < to).toBe(true);
    // …and last night's 20:30 is NOT today (it used to be, which is how a past collection showed up
    // as "Recolecciones de hoy 1").
    const lastNight = new Date("2026-11-13T02:30:00Z"); // 12 Nov, 20:30 in Guatemala
    expect(lastNight >= from).toBe(false);
  });

  it("the late evening still reads as the same business day (the UTC date already rolled over)", () => {
    expect(dayRange(new Date("2026-11-14T05:59:00Z"))).toEqual({
      from: new Date("2026-11-13T06:00:00Z"),
      to: new Date("2026-11-14T06:00:00Z"),
    });
  });

  it("monthKey is the business month — the 31st at 8:30 p. m. is still that month", () => {
    expect(monthKey(new Date("2026-01-31T12:00:00Z"))).toBe("2026-01");
    expect(monthKey(new Date("2026-12-01T12:00:00Z"))).toBe("2026-12");
    expect(monthKey(new Date("2026-11-01T02:30:00Z"))).toBe("2026-10"); // 31 Oct, 20:30 local
  });

  it("trailingMonthKeys ends on the current month, oldest first, crossing the year", () => {
    expect(trailingMonthKeys(now, 3)).toEqual(["2026-06", "2026-07", "2026-08"]);
    expect(trailingMonthKeys(new Date("2026-02-05T12:00:00Z"), 4)).toEqual([
      "2025-11",
      "2025-12",
      "2026-01",
      "2026-02",
    ]);
  });
});

describe("percentDelta / compare", () => {
  it("is the signed change, rounded to one decimal", () => {
    expect(percentDelta(150, 100)).toBe(50);
    expect(percentDelta(80, 100)).toBe(-20);
    expect(percentDelta(1, 3)).toBe(-66.7);
  });

  it("is ABSENT when the previous period was zero — a growth % from nothing is a lie", () => {
    expect(percentDelta(500, 0)).toBeUndefined();
    expect(percentDelta(0, 0)).toBeUndefined();
  });

  it("compare pairs the two figures and omits the delta rather than sending null", () => {
    expect(compare(150, 100)).toEqual({ current: 150, previous: 100, deltaPercent: 50 });
    expect(compare(150, 0)).toEqual({ current: 150, previous: 0 });
    expect(compare(150, 0)).not.toHaveProperty("deltaPercent");
  });
});

describe("nextPendingEvent", () => {
  it("is the delivery while the order has not been delivered", () => {
    expect(nextPendingEvent(schedule())).toEqual({ at: DELIVERY_AT, kind: "DELIVERY" });
  });

  it("becomes the COLLECTION the moment the delivery is confirmed", () => {
    expect(nextPendingEvent(schedule({ deliveredAt: new Date() }))).toEqual({
      at: PICKUP_AT,
      kind: "COLLECTION",
    });
  });

  it("is null once everything owed has happened", () => {
    expect(
      nextPendingEvent(schedule({ deliveredAt: new Date(), collectedAt: new Date() })),
    ).toBeNull();
  });

  it("is null for a cancelled order — nothing it lists will be performed", () => {
    expect(nextPendingEvent(schedule({ cancelledAt: new Date() }))).toBeNull();
  });

  it("is null for a purchase-only order already delivered (no pickup exists)", () => {
    expect(
      nextPendingEvent(schedule({ pickupAt: null, deliveredAt: new Date() })),
    ).toBeNull();
  });

  it("takes the EARLIEST pending event even when the columns are out of order", () => {
    // Defensive: a corrected pickup earlier than its delivery must not park the order behind it.
    expect(
      nextPendingEvent(
        schedule({ deliveryAt: PICKUP_AT, pickupAt: DELIVERY_AT }),
      ),
    ).toEqual({ at: DELIVERY_AT, kind: "COLLECTION" });
  });
});

describe("selectUpNext", () => {
  const at = (iso: string) => ({ at: new Date(iso), kind: "DELIVERY" as const });

  // The end of the business day the queue is cut at — everything before it is today's work.
  const window = {
    max: UP_NEXT_MAX,
    until: new Date("2026-08-02T06:00:00Z"),
  };

  it("is EMPTY on a day with nothing due — tomorrow is a count, never padding (owner, 2026-11-19)", () => {
    const rows = [
      { id: 1, when: "2026-08-02T16:00:00Z" },
      { id: 2, when: "2026-08-02T09:00:00Z" },
    ];
    expect(selectUpNext(rows, (row) => at(row.when), window)).toEqual([]);
  });

  it("keeps EVERY event due today, overdue ones included, and nothing after", () => {
    // A heavy day: five due before the cut (one overdue from yesterday), one tomorrow.
    const rows = [
      { id: 1, when: "2026-08-01T16:00:00Z" },
      { id: 2, when: "2026-07-31T09:00:00Z" },
      { id: 3, when: "2026-08-01T12:00:00Z" },
      { id: 4, when: "2026-08-01T08:00:00Z" },
      { id: 5, when: "2026-08-02T05:59:00Z" },
      { id: 6, when: "2026-08-02T06:00:00Z" },
    ];
    const picked = selectUpNext(rows, (row) => at(row.when), window);
    expect(picked.map((p) => p.row.id)).toEqual([2, 4, 3, 1, 5]);
  });

  it("caps the queue at the safety ceiling", () => {
    const rows = Array.from({ length: 8 }, (_, index) => ({ id: index + 1 }));
    const picked = selectUpNext(rows, () => at("2026-08-01T09:00:00Z"), { ...window, max: 5 });
    expect(picked.map((p) => p.row.id)).toEqual([1, 2, 3, 4, 5]);
  });

  it("drops rows with nothing pending instead of showing an empty slot", () => {
    const rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const picked = selectUpNext(
      rows,
      (row) => (row.id === 2 ? null : at("2026-08-01T09:00:00Z")),
      window,
    );
    expect(picked.map((p) => p.row.id)).toEqual([1, 3]);
  });

  it("breaks ties on id so the queue does not reshuffle on every refetch", () => {
    const rows = [{ id: 9 }, { id: 4 }];
    const picked = selectUpNext(rows, () => at("2026-08-01T09:00:00Z"), window);
    expect(picked.map((p) => p.row.id)).toEqual([4, 9]);
  });
});

describe("projectUpNextItem", () => {
  const event = { at: DELIVERY_AT, kind: "DELIVERY" as const };

  it("extends the ORDER LIST item, so actions come from the same engine as the agenda", () => {
    const item = projectUpNextItem(
      makeRow(),
      event,
      makeProjectionContext(),
      new Date("2026-08-01T13:30:00Z"),
    );
    expect(item).toMatchObject({
      id: 7,
      clientName: "María López",
      status: { id: 1, name: "Pendiente", colorKey: "amber" },
      deliveryAddress: "Zona 10, 4a avenida 5-55",
      deliveryContact: "5555-1234",
    });
    expect(item.actions.length).toBeGreaterThan(0);
  });

  it("counts down in whole minutes against the payload's instant, not the browser's", () => {
    const item = projectUpNextItem(
      makeRow(),
      event,
      makeProjectionContext(),
      new Date("2026-08-01T13:30:00Z"),
    );
    expect(item.event).toMatchObject({ kind: "DELIVERY", isOverdue: false, minutesUntil: 30 });
  });

  it("flags an event whose time has passed, with a negative countdown", () => {
    const item = projectUpNextItem(
      makeRow(),
      event,
      makeProjectionContext(),
      new Date("2026-08-01T14:45:00Z"),
    );
    expect(item.event).toMatchObject({ isOverdue: true, minutesUntil: -45 });
  });

  it("carries the pin and the arrival instructions when the order has them", () => {
    const item = projectUpNextItem(
      makeRow({
        // ENCRYPTED then encoded, as the column actually stores it. The dashboard used to decode the
        // raw ciphertext (skipping `decryptKms`), which `decodeCoords` totally rejected — so a
        // pinned order silently showed no pin at all. It reads the pin through the LIST projection
        // now, which is the one place that decrypt/decode pair lives.
        deliveryCoordsKms: encryptKms(encodeCoords({ lat: 14.634915, lng: -90.506883 })),
        deliveryInstructionsKms: encryptKms("Portón negro"),
      }),
      event,
      makeProjectionContext(),
      DELIVERY_AT,
    );
    expect(item.deliveryCoords).toEqual({ lat: 14.634915, lng: -90.506883 });
    expect(item.deliveryInstructions).toBe("Portón negro");
  });

  it("has no pin and no instructions when the order carries neither", () => {
    const item = projectUpNextItem(makeRow(), event, makeProjectionContext(), DELIVERY_AT);
    // `deliveryCoords` is now inherited from the LIST projection, which always emits the key (as
    // `undefined`) so every surface reads the pin the same way; the instructions stay omitted.
    expect(item.deliveryCoords).toBeUndefined();
    expect(item).not.toHaveProperty("deliveryInstructions");
  });
});

describe("bucketRevenueByMonth", () => {
  const now = new Date("2026-08-15T18:00:00Z");
  // Mid-month noon UTC — unambiguous in any zone; the boundary case has its own test below.
  const row = (year: number, month: number, amount: string) => ({
    deliveryAt: new Date(Date.UTC(year, month, 10, 12)),
    totalAmount: new Prisma.Decimal(amount),
  });

  it("buckets an evening order on the last day into ITS month, not the next (business zone)", () => {
    const series = bucketRevenueByMonth(
      [{ deliveryAt: new Date("2026-08-01T02:30:00Z"), totalAmount: new Prisma.Decimal("50") }],
      now,
      TREND_MONTHS,
    );
    // 31 July, 20:30 in Guatemala — July's revenue, though it is already August in UTC.
    expect(series.find((point) => point.month === "2026-07")).toEqual({
      month: "2026-07",
      revenue: 50,
      orders: 1,
    });
  });

  it("returns one bucket per month, oldest first, with empty months as explicit zeros", () => {
    const series = bucketRevenueByMonth([row(2026, 7, "100")], now, TREND_MONTHS);
    expect(series).toHaveLength(TREND_MONTHS);
    expect(series[0]?.month).toBe("2025-09");
    expect(series.at(-1)).toEqual({ month: "2026-08", revenue: 100, orders: 1 });
    // A month with no business is a zero bar, never a missing one.
    expect(series[0]).toEqual({ month: "2025-09", revenue: 0, orders: 0 });
  });

  it("sums several orders into the same month without float drift", () => {
    const series = bucketRevenueByMonth(
      [row(2026, 6, "1234.56"), row(2026, 6, "0.01"), row(2026, 6, "0.01")],
      now,
      TREND_MONTHS,
    );
    expect(series.find((point) => point.month === "2026-07")).toEqual({
      month: "2026-07",
      revenue: 1234.58,
      orders: 3,
    });
  });

  it("ignores a row outside the window rather than inventing a 13th bar", () => {
    const series = bucketRevenueByMonth([row(2020, 0, "999")], now, TREND_MONTHS);
    expect(series).toHaveLength(TREND_MONTHS);
    expect(series.every((point) => point.revenue === 0)).toBe(true);
  });
});

describe("outstandingFrom", () => {
  const row = (total: string, deposit: string | null) => ({
    totalAmount: new Prisma.Decimal(total),
    depositAmount: deposit === null ? null : new Prisma.Decimal(deposit),
  });

  it("sums what is still owed, net of deposits", () => {
    expect(outstandingFrom([row("450.00", null), row("300.00", "100.00")])).toEqual({
      amount: 650,
      orders: 2,
    });
  });

  it("skips a fully-covered order instead of counting a zero balance as a debt", () => {
    expect(outstandingFrom([row("200.00", "200.00")])).toEqual({ amount: 0, orders: 0 });
  });

  it("clamps a deposit larger than the total — a slip must not shrink the headline figure", () => {
    expect(outstandingFrom([row("100.00", "250.00"), row("400.00", null)])).toEqual({
      amount: 400,
      orders: 1,
    });
  });

  it("is zero for no rows", () => {
    expect(outstandingFrom([])).toEqual({ amount: 0, orders: 0 });
  });
});

describe("summarizeSettlements", () => {
  const dec = (value: string) => new Prisma.Decimal(value);
  const RECEIVED_AT = new Date("2026-08-01T15:00:00Z");
  /** 5 chairs: a Q40 deposit and a Q120 replacement each (Q200 deposit, RECEIVED), `damaged` of
   *  them broken. */
  const settled = (
    retained: string | null,
    damaged = 0,
    overrides: Partial<SettledDepositRowModel["serviceDetails"][number]> = {},
  ): SettledDepositRowModel => ({
    depositRetainedAmount: retained === null ? null : dec(retained),
    depositReceivedAt: RECEIVED_AT,
    serviceDetails: [
      {
        isRental: true,
        quantity: 5,
        securityDeposit: dec("40"),
        replacementPrice: dec("120"),
        damagedQuantity: damaged,
        ...overrides,
      },
      // A sold line: its snapshot never counts toward the deposit, and it carries no damage.
      { isRental: false, quantity: 3, securityDeposit: null, replacementPrice: null, damagedQuantity: 0 },
    ],
  });

  it("is all zeros for a month with no settlements", () => {
    expect(summarizeSettlements([])).toEqual({
      settled: 0,
      refunded: 0,
      retained: 0,
      replacements: 0,
      balanceDue: 0,
    });
  });

  it("a refund in full gives the whole deposit back", () => {
    expect(summarizeSettlements([settled("0")])).toEqual({
      settled: 1,
      refunded: 200,
      retained: 0,
      replacements: 0,
      balanceDue: 0,
    });
  });

  it("reads a NULL retained amount as nothing retained", () => {
    expect(summarizeSettlements([settled(null)])).toMatchObject({ refunded: 200, retained: 0 });
  });

  it("a retention keeps part of the deposit and refunds the rest", () => {
    expect(summarizeSettlements([settled("75.50")])).toEqual({
      settled: 1,
      refunded: 124.5,
      retained: 75.5,
      replacements: 0,
      balanceDue: 0,
    });
  });

  it("replacements beyond the deposit leave a balance due on top", () => {
    // 2 × Q120 = Q240 against a Q200 deposit ⇒ nothing back, Q40 owed.
    expect(summarizeSettlements([settled("0", 2)])).toEqual({
      settled: 1,
      refunded: 0,
      retained: 0,
      replacements: 240,
      balanceDue: 40,
    });
  });

  it("a deposit NOT received (pending or waived) counts 0: nothing refunded, every claim owed", () => {
    // The row carries no waive column: only `depositReceivedAt` decides — null is nothing in hand.
    const notReceived = { ...settled("30", 1), depositReceivedAt: null };
    expect(summarizeSettlements([notReceived])).toEqual({
      settled: 1,
      refunded: 0,
      // The retention is still charged (capped by the nominal deposit) — on top, as balance due.
      retained: 30,
      replacements: 120,
      balanceDue: 150,
    });
  });

  it("a damaged line without a replacement value prices at zero", () => {
    expect(
      summarizeSettlements([settled("0", 1, { replacementPrice: null })]).replacements,
    ).toBe(0);
  });

  it("totals several settlements, rounded to cents", () => {
    // Prices that float addition cannot represent exactly: 0.1 + 0.2 territory.
    const awkward = (retained: string): SettledDepositRowModel => ({
      depositRetainedAmount: dec(retained),
      depositReceivedAt: RECEIVED_AT,
      serviceDetails: [
        {
          isRental: true,
          quantity: 1,
          securityDeposit: dec("0.30"),
          replacementPrice: dec("0.10"),
          damagedQuantity: 1,
        },
      ],
    });
    const month = summarizeSettlements([awkward("0.10"), awkward("0.20"), settled("0", 2)]);
    expect(month).toEqual({
      settled: 3,
      // 0.30 − (0.10 + 0.10) = 0.10, 0.30 − (0.20 + 0.10) = 0, then the Q200 lost to damage.
      refunded: 0.1,
      retained: 0.3,
      replacements: 240.2,
      balanceDue: 40,
    });
  });
});

describe("summarizeTomorrowProducts", () => {
  /** One of tomorrow's lines, as `tomorrowLineSelect` fetches it (newest first, by contract). */
  const line = (overrides: Partial<TomorrowLineRow> = {}): TomorrowLineRow => ({
    productId: 1,
    variantId: null,
    variantLabel: null,
    quantity: 1,
    product: { name: "Mesa redonda", productImages: [] },
    variant: null,
    ...overrides,
  });
  const chair = (variantId: number, label: string, quantity: number, image?: string) =>
    line({
      productId: 2,
      variantId,
      variantLabel: label,
      quantity,
      product: { name: "Silla Tiffany", productImages: [{ url: "https://cdn/silla.webp" }] },
      variant: {
        values: [
          {
            optionValue: {
              option: { sortOrder: 0 },
              images: image ? [{ url: image }] : [],
            },
          },
        ],
      },
    });

  it("sums the owner's case — 6, 2 and 3 tables over three orders are 11 tables", () => {
    expect(
      summarizeTomorrowProducts([
        line({ quantity: 6 }),
        line({ quantity: 2 }),
        line({ quantity: 3 }),
      ]),
    ).toEqual([{ productId: 1, name: "Mesa redonda", quantity: 11 }]);
  });

  it("counts a SOLD line with the rented ones — both go out on the truck", () => {
    // `isRental` is not even read: a line is a line. Here a rental of 4 and a sale of 2.
    expect(summarizeTomorrowProducts([line({ quantity: 4 }), line({ quantity: 2 })])[0]?.quantity).toBe(6);
  });

  it("keeps each variation apart, with its label and its own photo, else the product's", () => {
    const rows = summarizeTomorrowProducts([
      chair(10, "Blanca", 40, "https://cdn/blanca.webp"),
      chair(11, "Dorada", 20),
      chair(10, "Blanca", 30, "https://cdn/blanca.webp"),
    ]);
    expect(rows).toEqual([
      {
        productId: 2,
        variantId: 10,
        name: "Silla Tiffany",
        variantLabel: "Blanca",
        quantity: 70,
        imageUrl: "https://cdn/blanca.webp",
      },
      {
        productId: 2,
        variantId: 11,
        name: "Silla Tiffany",
        variantLabel: "Dorada",
        quantity: 20,
        imageUrl: "https://cdn/silla.webp",
      },
    ]);
  });

  it("takes the label from the NEWEST line — a renamed variation reads as it does today", () => {
    const [row] = summarizeTomorrowProducts([chair(10, "Marfil", 5), chair(10, "Blanca", 5)]);
    expect(row).toMatchObject({ variantLabel: "Marfil", quantity: 10 });
  });

  it("leads with the biggest PRODUCT, its variations together, and breaks ties by name", () => {
    const rows = summarizeTomorrowProducts([
      line({ productId: 5, quantity: 11, product: { name: "Mantel", productImages: [] } }),
      // The chairs total 90, so both variations lead — the smaller one (20) still before the
      // tablecloths' 11, because a product's variations stay side by side.
      chair(11, "Dorada", 20),
      chair(10, "Blanca", 70),
      line({ quantity: 11 }),
      // Two variations tied on quantity: by label.
      line({ productId: 7, variantId: 3, variantLabel: "Rojo", quantity: 2, product: { name: "Vela", productImages: [] } }),
      line({ productId: 7, variantId: 4, variantLabel: "Azul", quantity: 2, product: { name: "Vela", productImages: [] } }),
      // Same name and quantity as product 7's total, another product: by id. No label: sorts first.
      line({ productId: 6, variantId: 9, quantity: 4, product: { name: "Vela", productImages: [] } }),
    ]);
    expect(rows.map((row) => [row.name, row.variantLabel, row.quantity])).toEqual([
      ["Silla Tiffany", "Blanca", 70],
      ["Silla Tiffany", "Dorada", 20],
      ["Mantel", undefined, 11],
      ["Mesa redonda", undefined, 11],
      ["Vela", undefined, 4],
      ["Vela", "Azul", 2],
      ["Vela", "Rojo", 2],
    ]);
  });

  it("orders two unlabelled variations of one product by id, so a refetch never reshuffles", () => {
    const rows = summarizeTomorrowProducts([
      line({ variantId: 9, quantity: 1 }),
      line({ variantId: 8, quantity: 1 }),
    ]);
    expect(rows.map((row) => row.variantId)).toEqual([8, 9]);
  });

  it("is empty when nothing goes out", () => {
    expect(summarizeTomorrowProducts([])).toEqual([]);
  });
});

describe("round2", () => {
  it("keeps money at cents", () => {
    expect(round2(1234.5600000000002)).toBe(1234.56);
    expect(round2(0.1 + 0.2)).toBe(0.3);
  });
});
