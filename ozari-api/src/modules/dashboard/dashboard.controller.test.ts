import { describe, it, expect, vi, beforeAll, beforeEach, type Mock } from "vitest";
import type { Response } from "express";
import { Prisma } from "@prisma/client";
import { getDashboard } from "./dashboard.controller.js";
import { getPrismaClient } from "@/services/prisma.service.js";
import { sendOzariSuccess } from "@models/http/ozariSuccessModel.js";
import { sendOzariError } from "@models/http/ozariErrorModel.js";
import { HttpEnum } from "@models/enums/httpEnum.js";
import { encryptKms } from "@helpers/encryption.js";
import { RolesEnum } from "@models/enums/rolesEnum.js";
import { type CustomRequest } from "@models/common/customRequestModel.js";
import {
  DEFAULT_EVIDENCE_BOUNDS,
  SEEDED_STATUS_CATALOG,
} from "@/tests/fixtures/lifecycleCatalog.js";
import type { DashboardEnvelopeModel } from "./dashboard.models.js";
import { UP_NEXT_MAX } from "./dashboard.service.js";

vi.mock("@/config/logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/config/i18n.js", () => ({ i18next: { t: vi.fn((key: string) => key) } }));
vi.mock("@/services/prisma.service.js", () => ({ getPrismaClient: vi.fn() }));
vi.mock("@models/http/ozariSuccessModel.js", () => ({ sendOzariSuccess: vi.fn() }));
vi.mock("@models/http/ozariErrorModel.js", () => ({ sendOzariError: vi.fn() }));
// Only the lifecycle machine's two DB readers are stubbed — every projection below runs the real
// engine against the SEEDED catalog, so `actions` here is what the agenda would show.
vi.mock("../orders/lifecycle/lifecycle.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../orders/lifecycle/lifecycle.service.js")>()),
  getStatusCatalog: vi.fn(async () => SEEDED_STATUS_CATALOG),
  getEvidenceBounds: vi.fn(async () => DEFAULT_EVIDENCE_BOUNDS),
}));

const VALID_ENCRYPTION_KEY =
  "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

beforeAll(() => {
  process.env["ENCRYPTION_KEY"] = VALID_ENCRYPTION_KEY;
});

const CURRENCY = { id: 1, iso4217Code: "GTQ", name: "Quetzal", symbol: "Q" };

/** A raw order row as the dashboard include fetches it. */
const rawOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 12,
  userId: null,
  clientRegistryId: 3,
  deliveryNameKms: encryptKms("María López"),
  deliveryContactKms: encryptKms("5555-1234"),
  deliveryAddressKms: encryptKms("Zona 10, 4a avenida 5-55"),
  deliveryCoordsKms: null,
  deliveryInstructionsKms: null,
  eventTypeId: 1,
  deliveryAt: new Date("2026-08-01T14:00:00.000Z"),
  pickupAt: new Date("2026-08-02T10:00:00.000Z"),
  deliveredAt: null,
  collectedAt: null,
  readyAt: null,
  assignedUserId: 1,
  totalAmount: new Prisma.Decimal("450.00"),
  depositAmount: null,
  paidAt: null,
  cancelledAt: null,
  depositSettledAt: null,
  depositReceivedAt: null,
  depositWaivedAt: null,
  depositWaivedReason: null,
  currencyId: 1,
  serviceStatusId: 1,
  paymentStatusId: 1,
  isActive: true,
  eventType: { id: 1, name: "Evento familiar" },
  serviceStatus: { id: 1, name: "Pendiente" },
  paymentStatus: { id: 1, name: "Pendiente" },
  currency: CURRENCY,
  assignedUser: null,
  serviceDetails: [{ quantity: 2, isRental: true }],
  ...overrides,
});

interface DashboardMocks {
  deliveries?: unknown[];
  collections?: unknown[];
  counts?: number[];
  trendRows?: unknown[];
  unpaidRows?: unknown[];
  topProducts?: unknown[];
  statusRows?: unknown[];
  pendingDeposits?: unknown[];
  settledDeposits?: unknown[];
  tomorrowLines?: unknown[];
  latestCurrency?: unknown;
  systemCurrency?: unknown;
}

/** Wires the prisma client so the controller's ONE `Promise.all` resolves deterministically. */
const mockPrisma = (mocks: DashboardMocks = {}) => {
  // In `Promise.all` order: deliveries today, of which done; collections today, of which done;
  // overdue deliveries, overdue collections; active, of which to deliver, of which to collect;
  // TOMORROW's deliveries; cancelled this month, cancelled last month.
  const counts = mocks.counts ?? [4, 1, 2, 0, 1, 0, 9, 5, 3, 4, 3, 5];
  const count = vi.fn();
  counts.forEach((value) => count.mockResolvedValueOnce(value));
  const findMany = vi
    .fn()
    // Order matters: it mirrors the Promise.all — pending deliveries, pending collections, trend,
    // unpaid, open deposits, settlements this month.
    .mockResolvedValueOnce(mocks.deliveries ?? [])
    .mockResolvedValueOnce(mocks.collections ?? [])
    .mockResolvedValueOnce(mocks.trendRows ?? [])
    .mockResolvedValueOnce(mocks.unpaidRows ?? [])
    .mockResolvedValueOnce(mocks.pendingDeposits ?? [])
    .mockResolvedValueOnce(mocks.settledDeposits ?? []);
  const client = {
    service: {
      findMany,
      count,
      // In `Promise.all` order: this month's revenue, last month's, this month's CASH IN, last
      // month's. The last two are scoped by `paidAt`, so they deliberately do not equal the first
      // two — an order delivered in one month and settled in the next belongs to both figures.
      aggregate: vi
        .fn()
        .mockResolvedValueOnce({
          _sum: { totalAmount: new Prisma.Decimal("12400") },
          _count: { _all: 28 },
        })
        .mockResolvedValueOnce({
          _sum: { totalAmount: new Prisma.Decimal("9800") },
          _count: { _all: 24 },
        })
        .mockResolvedValueOnce({ _sum: { totalAmount: new Prisma.Decimal("10500") } })
        .mockResolvedValueOnce({ _sum: { totalAmount: new Prisma.Decimal("8400") } }),
      groupBy: vi.fn(async () => mocks.statusRows ?? []),
      findFirst: vi.fn(async () =>
        "latestCurrency" in mocks ? mocks.latestCurrency : { currency: CURRENCY },
      ),
    },
    serviceDetail: {
      groupBy: vi.fn(async () => mocks.topProducts ?? []),
      // Tomorrow's lines — the delivery summary's only read.
      findMany: vi.fn(async () => mocks.tomorrowLines ?? []),
    },
    product: { findMany: vi.fn(async () => [{ id: 3, name: "Silla Tiffany" }]) },
    // `in`, not `??`: a test that deliberately passes `null` here is asserting "no currency exists",
    // and `??` treats null as nullish and would hand back the default instead.
    currency: {
      findFirst: vi.fn(async () =>
        "systemCurrency" in mocks ? mocks.systemCurrency : CURRENCY,
      ),
    },
  };
  (getPrismaClient as Mock).mockResolvedValue(client);
  return client;
};

const req = { user: { userId: 1, userRole: RolesEnum.Admin } } as unknown as CustomRequest;
const res = {} as Response;

const sentDashboard = (): DashboardEnvelopeModel["dashboard"] =>
  ((sendOzariSuccess as Mock).mock.calls[0][3] as DashboardEnvelopeModel).dashboard;

beforeEach(() => vi.clearAllMocks());

describe("getDashboard", () => {
  it("answers the whole screen in one payload, from a single instant", async () => {
    const client = mockPrisma();
    await getDashboard(req, res);

    expect(sendOzariSuccess).toHaveBeenCalledWith(
      res,
      HttpEnum.OK,
      expect.any(String),
      expect.any(Object),
    );
    const dashboard = sentDashboard();
    expect(dashboard.generatedAt).toBeInstanceOf(Date);
    expect(dashboard.today).toEqual({
      deliveries: 4,
      deliveriesDone: 1,
      collections: 2,
      collectionsDone: 0,
      overdue: 1,
      overdueDeliveries: 1,
      overdueCollections: 0,
      active: 9,
      activeToDeliver: 5,
      activeToCollect: 3,
      // The remainder: collected (or a delivered purchase) but not marked finished — still open.
      activeToClose: 1,
    });
    // "Hoy" is the BUSINESS day: the today-counts are scoped to Guatemala's midnights (06:00Z), never
    // the server's UTC day — the production bug (2026-11-13) where an 8:30 p. m. delivery was
    // counted on tomorrow.
    const firstCount = (client.service.count as Mock).mock.calls[0]?.[0] as {
      where: { deliveryAt: { gte: Date; lt: Date } };
    };
    const { gte, lt } = firstCount.where.deliveryAt;
    expect(gte.getUTCHours()).toBe(6);
    expect(lt.getTime() - gte.getTime()).toBe(24 * 60 * 60 * 1000);
    expect(gte.getTime()).toBeLessThanOrEqual(dashboard.generatedAt.getTime());
    expect(lt.getTime()).toBeGreaterThan(dashboard.generatedAt.getTime());
    // "Mañana" is ONE count: the orders to DELIVER tomorrow (owner, 2026-11-20).
    expect(dashboard.tomorrow).toEqual({ period: expect.any(Object), deliveries: 4, products: [] });
    // …the NEXT business day, starting exactly where today ends.
    expect(dashboard.tomorrow.period.from).toEqual(lt);
    expect(dashboard.tomorrow.period.to.getTime() - lt.getTime()).toBe(24 * 60 * 60 * 1000);
    const tomorrowWhere = (
      (client.service.count as Mock).mock.calls[9]?.[0] as { where: Record<string, unknown> }
    ).where;
    // Scoped by the DELIVERY date and still pending; a live order. The owner's case: an order
    // delivering and collecting tomorrow counts, one delivering tomorrow and collecting in four days
    // counts, and one only collected tomorrow (delivered days ago) does NOT — so there is no
    // `pickupAt` in the filter at all.
    expect(tomorrowWhere).toEqual({
      isActive: true,
      cancelledAt: null,
      deliveryAt: { gte: lt, lt: dashboard.tomorrow.period.to },
      deliveredAt: null,
    });
    // The SUMMARY reads the very same orders: the lines of exactly that `where`.
    expect(client.serviceDetail.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { isActive: true, quantity: { gt: 0 }, service: tomorrowWhere },
        orderBy: { id: "desc" },
      }),
    );
    expect(dashboard.currency).toEqual(CURRENCY);
    // Nothing open, nothing settled: the deposit corner is all zeros, never absent.
    expect(dashboard.deposits).toEqual({
      pending: { orders: 0, amount: 0, items: [] },
      month: { settled: 0, refunded: 0, retained: 0, replacements: 0, balanceDue: 0 },
    });
  });

  it("sums tomorrow's lines into the delivery SUMMARY — 6 + 2 + 3 tables are 11", async () => {
    const table = (quantity: number) => ({
      productId: 4,
      variantId: null,
      variantLabel: null,
      quantity,
      product: { name: "Mesa redonda", productImages: [{ url: "https://cdn/mesa.webp" }] },
      variant: null,
    });
    mockPrisma({ tomorrowLines: [table(6), table(2), table(3)] });
    await getDashboard(req, res);
    expect(sentDashboard().tomorrow.products).toEqual([
      { productId: 4, name: "Mesa redonda", quantity: 11, imageUrl: "https://cdn/mesa.webp" },
    ]);
  });

  it("counts EVERY open deposit but lists only the oldest few, as projected list items", async () => {
    const dec = (value: string) => new Prisma.Decimal(value);
    const delivered = new Date("2026-07-31T10:00:00.000Z");
    // Seven open deposits of Q31.35 each, RECEIVED at the door (3 × Q10.45; the replacement-only
    // line adds no deposit and the sold line's snapshot never counts).
    const pendingDeposits = Array.from({ length: 7 }, (_, index) =>
      rawOrder({
        id: 100 + index,
        deliveredAt: delivered,
        depositReceivedAt: delivered,
        serviceDetails: [
          { quantity: 3, isRental: true, securityDeposit: dec("10.45"), replacementPrice: null },
          { quantity: 1, isRental: true, securityDeposit: null, replacementPrice: dec("80") },
          { quantity: 9, isRental: false, securityDeposit: dec("99"), replacementPrice: null },
        ],
      }),
    );
    // An eighth still PENDING collection: it awaits its decision but holds no money — it counts as an
    // order and adds nothing to the amount in hand (owner 2026-10-28: only a RECEIVED deposit is in
    // hand). A WAIVED one or a replacement-only order never reaches this list (the query below).
    pendingDeposits.push(
      rawOrder({
        id: 201,
        deliveredAt: delivered,
        serviceDetails: [
          { quantity: 3, isRental: true, securityDeposit: dec("10.45"), replacementPrice: dec("80") },
        ],
      }),
    );
    const client = mockPrisma({
      pendingDeposits,
      settledDeposits: [
        {
          depositRetainedAmount: dec("50"),
          depositReceivedAt: delivered,
          serviceDetails: [
            {
              isRental: true,
              quantity: 5,
              securityDeposit: dec("40"),
              replacementPrice: dec("120"),
              damagedQuantity: 2,
            },
          ],
        },
      ],
    });
    await getDashboard(req, res);

    const { deposits } = sentDashboard();
    expect(deposits.pending.orders).toBe(8);
    // 7 × 31.35 HELD (the pending one counts 0), rounded to cents (float addition would otherwise
    // leak `219.45000000000002`).
    expect(deposits.pending.amount).toBe(219.45);
    expect(deposits.pending.items.map((item) => item.id)).toEqual([100, 101, 102, 103, 104]);
    // Real list items — the same projection as the agenda, flag included.
    expect(deposits.pending.items[0]).toMatchObject({
      clientName: "María López",
      depositSettlementPending: true,
    });
    // The month block runs the shared formula: 50 + 2 × 120 against Q200 ⇒ Q90 owed.
    expect(deposits.month).toEqual({
      settled: 1,
      refunded: 0,
      retained: 50,
      replacements: 240,
      balanceDue: 90,
    });
    // The open-deposit query IS the list's pending predicate, oldest delivery first.
    expect(client.service.findMany).toHaveBeenNthCalledWith(
      5,
      expect.objectContaining({
        where: expect.objectContaining({
          deliveredAt: { not: null },
          depositSettledAt: null,
          depositWaivedAt: null,
          cancelledAt: null,
          // A deposit, never a replacement value alone (owner 2026-11-13).
          serviceDetails: {
            some: {
              isActive: true,
              isRental: true,
              quantity: { gt: 0 },
              securityDeposit: { gt: 0 },
            },
          },
        }),
        orderBy: [{ deliveredAt: "asc" }, { id: "asc" }],
      }),
    );
    expect(client.service.findMany).toHaveBeenNthCalledWith(
      6,
      expect.objectContaining({
        where: expect.objectContaining({
          depositSettledAt: { gte: expect.any(Date), lt: expect.any(Date) },
        }),
      }),
    );
  });

  it("merges the two indexed queries into ONE queue ordered by the next event", async () => {
    // A pending DELIVERY at 14:00 and, on a different order, a pending COLLECTION at 09:00. The
    // collection is sooner, so it must lead — which is the whole reason the two sets are merged
    // rather than concatenated.
    const client = mockPrisma({
      deliveries: [rawOrder({ id: 12, deliveryAt: new Date("2026-08-01T14:00:00.000Z") })],
      collections: [
        rawOrder({
          id: 8,
          deliveredAt: new Date("2026-07-31T10:00:00.000Z"),
          pickupAt: new Date("2026-08-01T09:00:00.000Z"),
        }),
      ],
    });
    await getDashboard(req, res);

    const { upNext } = sentDashboard();
    expect(upNext.map((item) => [item.id, item.event.kind])).toEqual([
      [8, "COLLECTION"],
      [12, "DELIVERY"],
    ]);
    // Each card carries what a driver needs and the engine's own action list.
    expect(upNext[0]?.deliveryAddress).toBe("Zona 10, 4a avenida 5-55");
    expect(upNext[0]?.actions.length).toBeGreaterThan(0);
    // Both candidate sets are TODAY's (overdue included) — bounded in SQL by the end of the business
    // day — read up to the safety ceiling: a heavy day shows every event due today, and nothing
    // after it (owner, 2026-11-19).
    expect(client.service.findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({ deliveredAt: null, deliveryAt: { lt: expect.any(Date) } }),
        take: UP_NEXT_MAX,
        orderBy: { deliveryAt: "asc" },
      }),
    );
    expect(client.service.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({ collectedAt: null, pickupAt: { lt: expect.any(Date) } }),
        take: UP_NEXT_MAX,
        orderBy: { pickupAt: "asc" },
      }),
    );
  });

  it("leaves a candidate due AFTER today out of the queue, even if the query returned it", async () => {
    // Defence in depth: `selectUpNext` applies the same cut the SQL does.
    const later = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    mockPrisma({ deliveries: [rawOrder({ id: 30, deliveryAt: later, pickupAt: null })] });
    await getDashboard(req, res);
    expect(sentDashboard().upNext).toEqual([]);
  });

  it("compares the month with the previous one and shapes the derived figures", async () => {
    mockPrisma();
    await getDashboard(req, res);

    const { month } = sentDashboard();
    expect(month.revenue).toEqual({ current: 12400, previous: 9800, deltaPercent: 26.5 });
    expect(month.orders).toEqual({ current: 28, previous: 24, deltaPercent: 16.7 });
    expect(month.averageOrder.current).toBe(442.86);
    // CASH IN is its own figure, scoped by `paidAt` rather than by delivery date — so it is
    // deliberately NOT the revenue total. The gap between the two is what `outstanding` tracks.
    expect(month.collected).toEqual({ current: 10500, previous: 8400, deltaPercent: 25 });
    // Cancellations are excluded from revenue and from "in progress" — counted here so the screen
    // reports work LOST as well as work done.
    expect(month.cancelled).toEqual({ current: 3, previous: 5, deltaPercent: -40 });
  });

  it("ranks top products, naming a deleted one by id rather than dropping the row", async () => {
    mockPrisma({
      topProducts: [
        { productId: 3, _sum: { quantity: 240, parcialPrice: new Prisma.Decimal("4800") } },
        { productId: 99, _sum: { quantity: 10, parcialPrice: new Prisma.Decimal("100") } },
      ],
    });
    await getDashboard(req, res);

    expect(sentDashboard().topProducts).toEqual([
      { productId: 3, name: "Silla Tiffany", quantity: 240, revenue: 4800 },
      { productId: 99, name: "#99", quantity: 10, revenue: 100 },
    ]);
  });

  it("handles a groupBy row with no summed quantity as zero", async () => {
    mockPrisma({ topProducts: [{ productId: 3, _sum: { quantity: null, parcialPrice: null } }] });
    await getDashboard(req, res);
    expect(sentDashboard().topProducts[0]).toMatchObject({ quantity: 0, revenue: 0 });
  });

  it("names the status split from the lifecycle catalog, busiest first", async () => {
    mockPrisma({
      statusRows: [
        { serviceStatusId: 3, _count: { _all: 3 } },
        { serviceStatusId: 1, _count: { _all: 6 } },
        { serviceStatusId: 404, _count: { _all: 1 } },
      ],
    });
    await getDashboard(req, res);

    expect(sentDashboard().statusSplit).toEqual([
      { statusId: 1, name: "Pendiente", colorKey: "amber", count: 6 },
      { statusId: 3, name: "Entregado", colorKey: "emerald", count: 3 },
      // A status the catalog no longer publishes still has live orders — name it rather than lose them.
      { statusId: 404, name: "#404", count: 1 },
    ]);
  });

  it("falls back to the seeded currency on a database with no orders yet", async () => {
    mockPrisma({ latestCurrency: null });
    await getDashboard(req, res);
    expect(sentDashboard().currency).toEqual(CURRENCY);
  });

  it("500s when no currency is configured at all, rather than formatting nothing", async () => {
    mockPrisma({ latestCurrency: null, systemCurrency: null });
    await getDashboard(req, res);

    expect(sendOzariSuccess).not.toHaveBeenCalled();
    expect(sendOzariError).toHaveBeenCalledWith(
      res,
      HttpEnum.INTERNAL_SERVER_ERROR,
      expect.any(String),
    );
  });

  it("500s on an unexpected failure without leaking it", async () => {
    (getPrismaClient as Mock).mockRejectedValue(new Error("db down"));
    await getDashboard(req, res);

    expect(sendOzariError).toHaveBeenCalledWith(
      res,
      HttpEnum.INTERNAL_SERVER_ERROR,
      expect.any(String),
    );
  });

  it("defaults the actor when the request somehow carries no user", async () => {
    mockPrisma();
    await getDashboard({} as CustomRequest, res);
    expect(sendOzariSuccess).toHaveBeenCalled();
  });
});
