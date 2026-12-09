import { describe, it, expect, vi, beforeAll, beforeEach, type Mock } from "vitest";
import type { Response } from "express";
import { Prisma } from "@prisma/client";
import {
  createOrder,
  deleteOrder,
  getOrderAvailability,
  getOrderById,
  getOrders,
  getOrdersCatalog,
  updateOrder,
} from "./orders.controller.js";
import { getStorage } from "@helpers/storage.js";
import { getPrismaClient } from "@/services/prisma.service.js";
import { sendOzariSuccess } from "@models/http/ozariSuccessModel.js";
import { sendOzariError } from "@models/http/ozariErrorModel.js";
import { HttpEnum } from "@models/enums/httpEnum.js";
import { encryptKms } from "@helpers/encryption.js";
import { type CustomRequest } from "@models/common/customRequestModel.js";
import {
  DEFAULT_EVIDENCE_BOUNDS,
  SEEDED_STATUS_CATALOG,
} from "@/tests/fixtures/lifecycleCatalog.js";
import { getStatusCatalog } from "./lifecycle/lifecycle.service.js";
import {
  type OrderAvailabilityResponseModel,
  type OrderCatalogResponseModel,
  type OrderDetailEnvelopeModel,
  type OrderListResponseModel,
} from "./orders.models.js";

vi.mock("@/config/logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/config/i18n.js", () => ({ i18next: { t: vi.fn((key: string) => key) } }));
vi.mock("@/services/prisma.service.js", () => ({ getPrismaClient: vi.fn() }));
vi.mock("@models/http/ozariSuccessModel.js", () => ({ sendOzariSuccess: vi.fn() }));
vi.mock("@models/http/ozariErrorModel.js", () => ({ sendOzariError: vi.fn() }));
vi.mock("@/config/auditLogger.js", () => ({
  AuditAction: { ADMIN_ACTION: "ADMIN_ACTION" },
  logAudit: vi.fn(),
}));
vi.mock("@/config/environment.js", () => ({ isDeployedEnvironment: vi.fn(() => false) }));
vi.mock("@helpers/storage.js", () => ({ getStorage: vi.fn() }));
// The lifecycle machine: only its two DB readers are stubbed (with the SEEDED catalog + bounds) —
// every derivation, permission and projection below runs the real engine.
vi.mock("./lifecycle/lifecycle.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lifecycle/lifecycle.service.js")>()),
  getStatusCatalog: vi.fn(async () => SEEDED_STATUS_CATALOG),
  getEvidenceBounds: vi.fn(async () => DEFAULT_EVIDENCE_BOUNDS),
}));

const VALID_ENCRYPTION_KEY =
  "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

beforeAll(() => {
  process.env["ENCRYPTION_KEY"] = VALID_ENCRYPTION_KEY;
});

/** A raw order row as the LIST include fetches it (encrypted snapshots, Decimal money). */
const makeRawOrder = () => ({
  id: 12,
  userId: 4,
  clientRegistryId: null,
  deliveryNameKms: encryptKms("María López"),
  deliveryContactKms: encryptKms("WhatsApp 5555-1234"),
  deliveryAddressKms: encryptKms("Zona 10, 4a avenida 5-55"),
  description: null,
  eventTypeId: 1,
  deliveryAt: new Date("2026-08-01T14:00:00.000Z"),
  pickupAt: new Date("2026-08-02T10:00:00.000Z"),
  deliveredAt: null,
  collectedAt: null,
  readyAt: null,
  serviceStart: new Date("2026-08-01T14:00:00.000Z"),
  serviceEnd: new Date("2026-08-02T10:00:00.000Z"),
  assignedUserId: null,
  totalAmount: new Prisma.Decimal("450.00"),
  deliveryAmount: null,
  depositAmount: null,
  discountAmount: null,
  discountReason: null,
  paidAt: null,
  cancelledAt: null,
  cancelReason: null,
  depositSettledAt: null,
  depositRetainedAmount: null,
  depositRetainedReason: null,
  depositReceivedAt: null,
  depositWaivedAt: null,
  depositWaivedReason: null,
  currencyId: 1,
  serviceStatusId: 1,
  paymentStatusId: 1,
  comment: null,
  invoiceNumberKms: null,
  isActive: true,
  updatedAt: null,
  createdAt: new Date("2026-07-16T12:00:00.000Z"),
  eventType: { id: 1, name: "Evento familiar" },
  serviceStatus: { id: 1, name: "Pendiente" },
  paymentStatus: { id: 1, name: "Pendiente" },
  currency: { id: 1, iso4217Code: "GTQ", name: "Quetzal Guatemalteco", symbol: "Q" },
  assignedUser: null,
  serviceDetails: [{ quantity: 25, isRental: true, securityDeposit: null, replacementPrice: null }],
});

/** The deposit/damage columns of a line with none — spread into every rich line fixture. */
const NO_GUARANTEE = {
  securityDeposit: null,
  replacementPrice: null,
  damagedQuantity: 0,
  damageNote: null,
  // A line without a variation (the variant fields ride with every rich line).
  variantId: null as number | null,
  variantLabel: null as string | null,
  variant: null,
};

/** The same order as the RICH include fetches it (full lines, extras, history, driver). */
const makeRawRichOrder = () => ({
  ...makeRawOrder(),
  assignedUser: null,
  serviceDetails: [
    {
      id: 31,
      productId: 3,
      quantity: 25,
      isRental: true,
      unitaryPrice: new Prisma.Decimal("6.00"),
      parcialPrice: new Prisma.Decimal("150.00"),
      ...NO_GUARANTEE,
      product: { name: "Silla plegable", productImages: [] },
    },
  ],
  serviceExtras: [],
  statusHistory: [
    {
      id: 1,
      createdAt: new Date("2026-07-16T12:00:00.000Z"),
      fromStatus: null,
      toStatus: { id: 1, name: "Pendiente" },
      byUser: { fullNameKms: encryptKms("Romeo Marroquín") },
    },
  ],
  depositHistory: [],
  evidences: [
    {
      id: 9,
      serviceStatusId: 3,
      url: "https://cdn.example.com/orders/evidence/a.webp",
      createdAt: new Date("2026-08-01T15:00:00.000Z"),
    },
  ],
});

function mockPrisma(overrides: Record<string, unknown> = {}) {
  const findMany = vi.fn().mockResolvedValue([makeRawOrder()]);
  const count = vi.fn().mockResolvedValue(1);
  const findFirst = vi.fn().mockResolvedValue(makeRawRichOrder());
  const lookupFindMany = vi.fn().mockResolvedValue([]);
  // The assignable-staff lookups: `findMany` for the catalog, `findFirst` for the create validator.
  const userFindMany = vi.fn().mockResolvedValue([]);
  const userFindFirst = vi.fn().mockResolvedValue({ id: 1 });
  (getPrismaClient as Mock).mockResolvedValue({
    service: { findMany, count, findFirst },
    eventType: { findMany: lookupFindMany },
    serviceStatus: { findMany: lookupFindMany },
    paymentStatus: { findMany: lookupFindMany },
    paymentMethod: { findMany: lookupFindMany },
    contactType: { findMany: lookupFindMany },
    zone: { findMany: lookupFindMany },
    user: { findMany: userFindMany, findFirst: userFindFirst },
    ...overrides,
  });
  return { findMany, count, findFirst, lookupFindMany, userFindMany, userFindFirst };
}

const buildReq = (
  query: Record<string, unknown> = {},
  params: Record<string, string> = {},
): CustomRequest =>
  ({ query, params, user: { userRole: 2, userId: 1 } }) as unknown as CustomRequest;

const successData = <T>(): T => (sendOzariSuccess as Mock).mock.calls[0]?.[3] as T;

beforeEach(() => vi.clearAllMocks());

describe("getOrders", () => {
  it("returns the projected page (agenda: fetch-all + in-memory sort/slice, count unused)", async () => {
    const { findMany, count } = mockPrisma();
    await getOrders(buildReq(), {} as Response);

    const data = successData<OrderListResponseModel>();
    expect(data.orders).toHaveLength(1);
    expect(data.orders[0]).toMatchObject({
      id: 12,
      clientName: "María López",
      isRegistryClient: false,
      // The chip tone and the next step both come from the lifecycle machine.
      status: { id: 1, name: "Pendiente", colorKey: "amber" },
      nextStatus: { id: 5, name: "En ruta" },
      itemCount: 25,
      totalAmount: 450,
      isMine: false, // the admin (userId 1) isn't the assignee (unassigned)
    });
    // The admin may advance it and cancel it (no rewind — it sits at the first step).
    expect(data.orders[0]?.actions.map((action) => action.kind)).toEqual([
      "forward",
      "disruptive",
    ]);
    expect(data.pagination).toEqual({ page: 1, pageSize: 20, total: 1, totalPages: 1 });
    // The agenda fetches every matching row (no orderBy/skip/take) and paginates in memory; the
    // total is the array length, so the DB `count` is never called.
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { isActive: true, cancelledAt: null, readyAt: null } }),
    );
    const call = findMany.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call["orderBy"]).toBeUndefined();
    expect(call["skip"]).toBeUndefined();
    expect(call["take"]).toBeUndefined();
    expect(count).not.toHaveBeenCalled();
  });

  it("floats MINE (assigned to the admin) above the rest, ignoring raw delivery time", async () => {
    mockPrisma({
      service: {
        findMany: vi.fn().mockResolvedValue([
          { ...makeRawOrder(), id: 30, assignedUserId: null, deliveryAt: new Date("2026-08-01T06:00:00.000Z") },
          { ...makeRawOrder(), id: 31, assignedUserId: 1, deliveryAt: new Date("2026-08-01T20:00:00.000Z") },
        ]),
        count: vi.fn(),
      },
    });
    await getOrders(buildReq(), {} as Response); // admin userId 1

    const data = successData<OrderListResponseModel>();
    expect(data.orders.map((o) => o.id)).toEqual([31, 30]); // mine first, though it delivers later
    expect(data.orders[0]?.isMine).toBe(true);
    expect(data.orders[1]?.isMine).toBe(false);
  });

  it("a Driver is row-scoped to their assigned orders, next-action ordered", async () => {
    const findMany = vi.fn().mockResolvedValue([
      { ...makeRawOrder(), id: 20, assignedUserId: 3, deliveryAt: new Date("2026-08-01T18:00:00.000Z") },
      { ...makeRawOrder(), id: 21, assignedUserId: 3, deliveryAt: new Date("2026-08-01T09:00:00.000Z") },
    ]);
    mockPrisma({ service: { findMany, count: vi.fn() } });
    await getOrders(
      { query: {}, params: {}, user: { userRole: 3, userId: 3 } } as unknown as CustomRequest,
      {} as Response,
    );

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ assignedUserId: 3 }) }),
    );
    const data = successData<OrderListResponseModel>();
    expect(data.orders.map((o) => o.id)).toEqual([21, 20]); // soonest next action first
    expect(data.orders.every((o) => o.isMine)).toBe(true);
  });

  it("paginates the in-memory agenda by page/pageSize", async () => {
    mockPrisma({
      service: {
        findMany: vi.fn().mockResolvedValue([
          { ...makeRawOrder(), id: 40, deliveryAt: new Date("2026-08-01T06:00:00.000Z") },
          { ...makeRawOrder(), id: 41, deliveryAt: new Date("2026-08-01T07:00:00.000Z") },
          { ...makeRawOrder(), id: 42, deliveryAt: new Date("2026-08-01T08:00:00.000Z") },
        ]),
        count: vi.fn(),
      },
    });
    await getOrders(buildReq({ page: "2", pageSize: "2" }), {} as Response);

    const data = successData<OrderListResponseModel>();
    expect(data.orders.map((o) => o.id)).toEqual([42]); // the 3rd row lands alone on page 2
    expect(data.pagination).toEqual({ page: 2, pageSize: 2, total: 3, totalPages: 2 });
  });

  it("the history view flips the rows and the direction", async () => {
    const { findMany } = mockPrisma();
    await getOrders(buildReq({ view: "history", page: "2", pageSize: "10" }), {} as Response);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          isActive: true,
          OR: [{ cancelledAt: { not: null } }, { readyAt: { not: null } }],
        },
        orderBy: [{ deliveryAt: "desc" }, { id: "desc" }],
        skip: 10,
        take: 10,
      }),
    );
  });

  it("responds 500 when the query fails", async () => {
    mockPrisma({ service: { findMany: vi.fn().mockRejectedValue(new Error("db down")), count: vi.fn() } });
    await getOrders(buildReq(), {} as Response);

    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.INTERNAL_SERVER_ERROR,
      "orders.getOrders.errorFetchingOrders",
    );
  });
});

describe("getOrderById", () => {
  it("returns the full projected detail (decrypted snapshots, lines, history)", async () => {
    const { findFirst } = mockPrisma();
    await getOrderById(buildReq({}, { id: "12" }), {} as Response);

    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 12, isActive: true } }),
    );
    const data = successData<OrderDetailEnvelopeModel>();
    expect(data.order).toMatchObject({
      id: 12,
      clientName: "María López",
      deliveryContact: "WhatsApp 5555-1234",
      deliveryAddress: "Zona 10, 4a avenida 5-55",
      lines: [{ id: 31, productName: "Silla plegable", isRental: true }],
      statusHistory: [
        { id: 1, from: undefined, to: { id: 1, name: "Pendiente" }, byUserName: "Romeo Marroquín" },
      ],
      depositHistory: [],
      // The tracking photos ride along, each tagged with the step it documents.
      evidence: [
        { id: 9, statusId: 3, url: "https://cdn.example.com/orders/evidence/a.webp" },
      ],
    });
  });

  it.each(["abc", "-1", "1.5"])("a malformed id (%s) is a plain 404 without a DB read", async (id) => {
    const { findFirst } = mockPrisma();
    await getOrderById(buildReq({}, { id }), {} as Response);

    expect(findFirst).not.toHaveBeenCalled();
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.NOT_FOUND,
      "orders.getOrderById.orderNotFound",
    );
  });

  it("an unknown id is the same 404", async () => {
    mockPrisma({ service: { findFirst: vi.fn().mockResolvedValue(null) } });
    await getOrderById(buildReq({}, { id: "999" }), {} as Response);

    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.NOT_FOUND,
      "orders.getOrderById.orderNotFound",
    );
  });

  it("row-scopes a DRIVER to their own orders — another worker's is a plain 404", async () => {
    const { findFirst } = mockPrisma();
    await getOrderById(
      { query: {}, params: { id: "12" }, user: { userRole: 3, userId: 7 } } as unknown as CustomRequest,
      {} as Response,
    );
    // The scoping is in the QUERY: an order that isn't theirs simply isn't found, so the answer
    // never confirms that it exists.
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 12, isActive: true, assignedUserId: 7 } }),
    );

    // …while an Admin's query carries no assignee filter at all.
    vi.clearAllMocks();
    const admin = mockPrisma();
    await getOrderById(buildReq({}, { id: "12" }), {} as Response);
    expect(admin.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 12, isActive: true } }),
    );
  });

  it("responds 500 when the lookup fails", async () => {
    mockPrisma({ service: { findFirst: vi.fn().mockRejectedValue(new Error("db down")) } });
    await getOrderById(buildReq({}, { id: "12" }), {} as Response);

    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.INTERNAL_SERVER_ERROR,
      "orders.getOrderById.errorFetchingOrder",
    );
  });
});

// ── createOrder ──────────────────────────────────────────────────────────────────────────────────

const txRentalProduct = {
  id: 3,
  name: "Silla plegable",
  quantity: 40,
  currencyId: 1,
  productBusinessTypeId: 1,
  rentTimeUnitId: 2,
  rentPrice: new Prisma.Decimal("6.00"),
  sellPrice: null,
  securityDeposit: new Prisma.Decimal("40.00"),
  replacementPrice: new Prisma.Decimal("120.00"),
  variants: [] as unknown[],
};
const txSaleProduct = {
  id: 4,
  name: "Vasos desechables",
  quantity: 15,
  currencyId: 1,
  productBusinessTypeId: 2,
  rentTimeUnitId: null,
  rentPrice: null,
  sellPrice: new Prisma.Decimal("3.50"),
  securityDeposit: null,
  replacementPrice: null,
  variants: [] as unknown[],
};

/** The seeded timing rules as `loadOrderTimingPreferences` reads them. */
const TIMING_PREFERENCES = [
  { key: "orders.logisticsSpacingMinutes", value: "60" },
  { key: "orders.turnaroundMinutes", value: "120" },
];

/** One rented-in-window grouped row, as `serviceDetail.groupBy` returns it. */
const rentedRow = (productId: number, rented: number, variantId: number | null = null) => ({
  productId,
  variantId,
  _sum: { quantity: rented },
});

/** One order already on the driver's day, as the logistics candidate query selects it. The actuals
 *  default to unstamped — the events are still to be performed, so they still occupy the day. */
const driverEvent = (
  id: number,
  deliveryAt: string,
  pickupAt: string | null = null,
  performed: { deliveredAt?: string; collectedAt?: string } = {},
) => ({
  id,
  deliveryAt: new Date(deliveryAt),
  pickupAt: pickupAt === null ? null : new Date(pickupAt),
  deliveredAt: performed.deliveredAt ? new Date(performed.deliveredAt) : null,
  collectedAt: performed.collectedAt ? new Date(performed.collectedAt) : null,
  deliveryNameKms: encryptKms("Juan Pérez"),
  assignedUser: { fullNameKms: encryptKms("Ana Ruiz") },
});

/** One held rental LINE, as the availability probe's `serviceDetail.findMany` selects it — a
 *  booked order (status 1, the seeded WINDOW hold) whose dates overlap the probed window. */
const heldLine = (
  productId: number,
  quantity: number,
  variantId: number | null = null,
  service: { id?: number; client?: string } = {},
) => ({
  productId,
  variantId,
  quantity,
  service: {
    id: service.id ?? 77,
    serviceStatusId: 1,
    serviceStart: new Date("2026-08-01T10:00:00.000Z"),
    serviceEnd: new Date("2026-08-01T20:00:00.000Z"),
    pickupAt: new Date("2026-08-01T20:00:00.000Z"),
    deliveredAt: null,
    collectedAt: null,
    deliveryNameKms: encryptKms(service.client ?? "Juan Pérez"),
  },
});

type TxOverrides = {
  products?: unknown[];
  rented?: ReturnType<typeof rentedRow>[];
  /** What the driver-conflict query finds — the widened candidate set, refined in code. */
  driverCandidates?: ReturnType<typeof driverEvent>[];
};

function mockCreateTx(overrides: TxOverrides = {}) {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    product: {
      findMany: vi.fn().mockResolvedValue(overrides.products ?? [txRentalProduct, txSaleProduct]),
      update: vi.fn().mockResolvedValue({}),
    },
    serviceDetail: { groupBy: vi.fn().mockResolvedValue(overrides.rented ?? []) },
    // The two clock rules, read in one query: 60 min between logistics events, 120 min of washing.
    appPreference: { findMany: vi.fn().mockResolvedValue(TIMING_PREFERENCES) },
    service: {
      findMany: vi.fn().mockResolvedValue(overrides.driverCandidates ?? []),
      create: vi.fn().mockResolvedValue({ id: 12 }),
      findUniqueOrThrow: vi.fn().mockResolvedValue(makeRawRichOrder()),
    },
  };
  (getPrismaClient as Mock).mockResolvedValue({
    $transaction: vi.fn(async (callback: (t: typeof tx) => unknown) => callback(tx)),
  });
  return tx;
}

// 25h window → 2 billed days: rental 6 × 25 × 2 = 300; sale 3.50 × 10 = 35; +50 delivery = 385.
const createBody = () => ({
  clientRegistryId: 3,
  eventTypeId: 1,
  deliveryAt: new Date("2026-08-01T14:00:00.000Z"),
  pickupAt: new Date("2026-08-02T15:00:00.000Z"),
  deliveryName: "María López",
  deliveryContact: "WhatsApp 5555-1234",
  deliveryAddress: "Zona 10, 4a avenida 5-55",
  description: undefined,
  comment: undefined,
  deliveryAmount: 50,
  depositAmount: undefined as number | undefined,
  // Absent = the window's own count (25h → 2 days); the admin may agree another figure.
  billedDays: undefined as number | undefined,
  discountAmount: undefined as number | undefined,
  discountReason: undefined as string | undefined,
  // REQUIRED since the logistics pad became a rule about a DRIVER's day (Q-D2): every event has
  // an owner, so the validator refuses a body without one.
  assignedUserId: 1,
  lines: [
    { productId: 3, variantId: null, quantity: 25 },
    { productId: 4, variantId: null, quantity: 10 },
  ],
});

const buildCreateReq = (body: ReturnType<typeof createBody>): CustomRequest =>
  ({ body, query: {}, params: {}, user: { userRole: 2, userId: 1 } }) as unknown as CustomRequest;

describe("createOrder", () => {
  it("creates a confirmed mixed order: server-side pricing, encrypted snapshots, sale decrement, audit row", async () => {
    const tx = mockCreateTx();
    const body = createBody();
    await createOrder(buildCreateReq(body), {} as Response);

    expect(tx.$queryRaw).toHaveBeenCalled();
    const createArg = (tx.service.create as Mock).mock.calls[0]?.[0] as {
      data: Record<string, unknown> & {
        serviceDetails: { create: Array<Record<string, unknown>> };
        statusHistory: { create: Record<string, unknown> };
      };
    };
    expect(createArg.data).toMatchObject({
      clientRegistryId: 3,
      eventTypeId: 1,
      totalAmount: 385,
      deliveryAmount: 50,
      serviceStatusId: 1,
      paymentStatusId: 1,
      assignedUserId: 1,
      deliveryAt: body.deliveryAt,
      pickupAt: body.pickupAt,
      serviceStart: body.deliveryAt,
      serviceEnd: body.pickupAt,
    });
    // PII snapshots are encrypted at rest — never the plaintext.
    expect(createArg.data["deliveryNameKms"]).toBeTruthy();
    expect(createArg.data["deliveryNameKms"]).not.toBe(body.deliveryName);
    // The rental line snapshots its per-unit deposit and replacement value; the sale carries none.
    expect(createArg.data.serviceDetails.create).toEqual([
      {
        productId: 3,
        variantId: null,
        variantLabel: null,
        quantity: 25,
        isRental: true,
        unitaryPrice: 6,
        parcialPrice: 300,
        securityDeposit: 40,
        replacementPrice: 120,
        currencyId: 1,
      },
      {
        productId: 4,
        variantId: null,
        variantLabel: null,
        quantity: 10,
        isRental: false,
        unitaryPrice: 3.5,
        parcialPrice: 35,
        securityDeposit: null,
        replacementPrice: null,
        currencyId: 1,
      },
    ]);
    expect(createArg.data.statusHistory.create).toEqual({ toStatusId: 1, byUserId: 1 });
    // Only the SALE line consumes stock permanently.
    expect(tx.product.update).toHaveBeenCalledTimes(1);
    expect(tx.product.update).toHaveBeenCalledWith({
      where: { id: 4 },
      data: { quantity: { increment: -10 } },
    });
    expect(sendOzariSuccess).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.CREATED,
      "orders.createOrder.orderCreated",
      expect.objectContaining({ order: expect.objectContaining({ id: 12 }) }),
    );
  });

  it("assigns the order to the CHOSEN staff member and checks THEIR day", async () => {
    const tx = mockCreateTx();
    // The assignee (validated as a deliverable user upstream) is used as-is — and is the resource
    // the logistics pad scopes over, so the conflict query asks about that person's day.
    await createOrder(
      buildCreateReq({ ...createBody(), assignedUserId: 7 } as ReturnType<typeof createBody>),
      {} as Response,
    );
    const createArg = (tx.service.create as Mock).mock.calls[0]?.[0] as { data: Record<string, unknown> };
    expect(createArg.data["assignedUserId"]).toBe(7);
    expect(tx.service.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ assignedUserId: 7 }) }),
    );
  });

  it("a purchase-only order never queries rental holds and bills a single day", async () => {
    const tx = mockCreateTx();
    const body = { ...createBody(), pickupAt: undefined, lines: [{ productId: 4, variantId: null, quantity: 10 }] };
    await createOrder(buildCreateReq(body as ReturnType<typeof createBody>), {} as Response);

    expect(tx.serviceDetail.groupBy).not.toHaveBeenCalled();
    const createArg = (tx.service.create as Mock).mock.calls[0]?.[0] as { data: Record<string, unknown> };
    expect(createArg.data).toMatchObject({
      pickupAt: null,
      serviceEnd: body.deliveryAt,
      totalAmount: 85, // 35 + 50 delivery
      // Nothing is rented, so there is no billed-days figure to store.
      billedDays: null,
    });
  });

  it("bills the AGREED days instead of the window, and stores the figure (owner 2026-11-19)", async () => {
    // A 25h window counts 2 days, but the pickup was delayed for the business's convenience: the
    // client agreed ONE day. Rental 6 × 25 × 1 = 150; sale 35; +50 delivery = 235.
    const tx = mockCreateTx();
    await createOrder(buildCreateReq({ ...createBody(), billedDays: 1 }), {} as Response);
    const createArg = (tx.service.create as Mock).mock.calls[0]?.[0] as {
      data: Record<string, unknown> & { serviceDetails: { create: Array<Record<string, unknown>> } };
    };
    expect(createArg.data).toMatchObject({ totalAmount: 235, billedDays: 1 });
    expect(createArg.data.serviceDetails.create[0]).toMatchObject({ parcialPrice: 150 });
  });

  it("stores NULL billed days when none was agreed — the window's own count", async () => {
    const tx = mockCreateTx();
    await createOrder(buildCreateReq(createBody()), {} as Response);
    const createArg = (tx.service.create as Mock).mock.calls[0]?.[0] as { data: Record<string, unknown> };
    expect(createArg.data["billedDays"]).toBeNull();
  });

  it("subtracts a whole-order discount from the total and stores it with its reason", async () => {
    const tx = mockCreateTx();
    await createOrder(
      buildCreateReq({ ...createBody(), discountAmount: 85, discountReason: "Cliente frecuente" }),
      {} as Response,
    );
    const createArg = (tx.service.create as Mock).mock.calls[0]?.[0] as { data: Record<string, unknown> };
    expect(createArg.data).toMatchObject({
      totalAmount: 300, // 385 − 85
      discountAmount: 85,
      discountReason: "Cliente frecuente",
    });
  });

  it("accepts a discount of the WHOLE order (a gift) but refuses one above it with a 400", async () => {
    let tx = mockCreateTx();
    await createOrder(buildCreateReq({ ...createBody(), discountAmount: 385 }), {} as Response);
    expect((tx.service.create as Mock).mock.calls[0]?.[0]).toMatchObject({
      data: { totalAmount: 0 },
    });

    vi.clearAllMocks();
    tx = mockCreateTx();
    await createOrder(buildCreateReq({ ...createBody(), discountAmount: 385.01 }), {} as Response);
    expect(tx.service.create).not.toHaveBeenCalled();
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.BAD_REQUEST,
      "orders.createOrder.discountExceedsTotal",
      undefined,
      { discountExceedsTotal: { maxDiscount: 385 } },
    );
  });

  it("rolls back to a STRUCTURED 409 when the window lacks stock (rental) or shelves lack units (sale)", async () => {
    const tx = mockCreateTx({
      products: [txRentalProduct, { ...txSaleProduct, quantity: 5 }],
      rented: [rentedRow(3, 20)],
    });
    await createOrder(buildCreateReq(createBody()), {} as Response);

    expect(tx.service.create).not.toHaveBeenCalled();
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.CONFLICT,
      "orders.createOrder.stockConflict",
      undefined,
      {
        conflicts: [
          { productId: 3, productName: "Silla plegable", requested: 25, available: 20 },
          { productId: 4, productName: "Vasos desechables", requested: 10, available: 5 },
        ],
      },
    );
  });

  it("rolls back to a 409 naming the driver's clashing event, and says which of ours it blocks", async () => {
    const tx = mockCreateTx({
      driverCandidates: [driverEvent(9, "2026-08-01T14:30:00.000Z")],
    });
    await createOrder(buildCreateReq(createBody()), {} as Response);

    expect(tx.service.create).not.toHaveBeenCalled();
    // The payload is deliberately NOT `conflicts` (that shape belongs to stock and lands on a
    // line's quantity): a driver clash is about the DATES, and carries everything the form needs
    // to say so — which order, when, which of ours it blocks, who is busy, and the real gap.
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.CONFLICT,
      "orders.createOrder.driverConflict",
      undefined,
      {
        driverConflict: {
          orderId: 9,
          at: new Date("2026-08-01T14:30:00.000Z"),
          kind: "DELIVERY",
          blocks: "DELIVERY",
          // WHOSE delivery the driver is busy with — the owner knows orders by client.
          clientName: "Juan Pérez",
          driverName: "Ana Ruiz",
          gapMinutes: 60,
        },
      },
    );
  });

  it("a candidate the SQL over-selected but the pads clear is not a conflict", async () => {
    // Exactly the configured gap away: touching blocks don't overlap ("minimum 1 hour BETWEEN"),
    // and the widened candidate query still returns it — this is the code-side refinement working.
    const tx = mockCreateTx({
      driverCandidates: [driverEvent(9, "2026-08-01T15:00:00.000Z")],
    });
    await createOrder(buildCreateReq(createBody()), {} as Response);

    expect(tx.service.create).toHaveBeenCalled();
    expect(sendOzariError).not.toHaveBeenCalled();
  });

  it("refuses an order whose OWN delivery and collection are too close together", async () => {
    // The hole this epic closes: on create the order isn't in the table yet, so nothing ever
    // compared its two events — a delivery at 14:00 with a collection at 14:15 saved happily,
    // though one driver physically cannot do both. Caught before any query runs.
    const tx = mockCreateTx();
    await createOrder(
      buildCreateReq({
        ...createBody(),
        pickupAt: new Date("2026-08-01T14:15:00.000Z"),
      }),
      {} as Response,
    );

    expect(tx.service.findMany).not.toHaveBeenCalled();
    expect(tx.service.create).not.toHaveBeenCalled();
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.CONFLICT,
      "orders.createOrder.selfOverlap",
      undefined,
      { selfOverlap: { gapMinutes: 60 } },
    );
  });

  it("a product that vanished between validation and the lock is a conflict, not a 500", async () => {
    mockCreateTx({ products: [txRentalProduct] }); // the sale product is gone
    await createOrder(buildCreateReq(createBody()), {} as Response);

    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.CONFLICT,
      "orders.createOrder.stockConflict",
      undefined,
      { conflicts: [{ productId: 4, productName: "#4", requested: 10, available: 0 }] },
    );
  });

  describe("variant lines", () => {
    const value = (name: string, sortOrder: number) => ({
      optionValue: { name, option: { sortOrder } },
    });
    /** Tablecloths for SALE in two colours, each with its own shelf (the product row holds 0). */
    const txVariantSale = {
      ...txSaleProduct,
      id: 7,
      name: "Mantel",
      quantity: 0,
      variants: [
        {
          id: 71,
          quantity: 6,
          rentPrice: null,
          sellPrice: null,
          securityDeposit: null,
          replacementPrice: null,
          values: [value("Rojo", 0)],
        },
        {
          id: 72,
          quantity: 2,
          rentPrice: null,
          sellPrice: new Prisma.Decimal("5.00"),
          securityDeposit: null,
          replacementPrice: null,
          values: [value("Azul", 0)],
        },
      ],
    };
    /** Chairs for RENT in one colour, with its own fleet. */
    const txVariantRental = {
      ...txRentalProduct,
      id: 8,
      name: "Silla Tiffany",
      quantity: 0,
      variants: [
        {
          id: 81,
          quantity: 10,
          rentPrice: null,
          sellPrice: null,
          securityDeposit: null,
          replacementPrice: null,
          values: [value("Dorada", 0)],
        },
      ],
    };

    it("prices per variant, snapshots its label, and takes sale units from the VARIANT's shelf", async () => {
      const tx = mockCreateTx({
        products: [txVariantSale],
        driverCandidates: [],
      }) as ReturnType<typeof mockCreateTx> & { productVariant: { updateMany: Mock } };
      tx.productVariant = { updateMany: vi.fn().mockResolvedValue({}) };
      Object.assign(tx.product, { updateMany: vi.fn().mockResolvedValue({}) });
      await createOrder(
        buildCreateReq({
          ...createBody(),
          pickupAt: undefined,
          lines: [
            { productId: 7, variantId: 71, quantity: 4 },
            { productId: 7, variantId: 72, quantity: 2 },
          ],
        } as unknown as ReturnType<typeof createBody>),
        {} as Response,
      );

      const createArg = (tx.service.create as Mock).mock.calls[0]?.[0] as {
        data: { serviceDetails: { create: Array<Record<string, unknown>> } };
      };
      expect(createArg.data.serviceDetails.create).toEqual([
        expect.objectContaining({ productId: 7, variantId: 71, variantLabel: "Rojo", unitaryPrice: 3.5 }),
        expect.objectContaining({ productId: 7, variantId: 72, variantLabel: "Azul", unitaryPrice: 5 }),
      ]);
      expect(tx.productVariant.updateMany).toHaveBeenCalledWith({
        where: { id: 71, product: { sharedStock: false } },
        data: { quantity: { increment: -4 } },
      });
      expect(tx.productVariant.updateMany).toHaveBeenCalledWith({
        where: { id: 72, product: { sharedStock: false } },
        data: { quantity: { increment: -2 } },
      });
      expect(tx.product.update).not.toHaveBeenCalled();
    });

    it("judges a SHARED pool once, on the SUM of its lines, naming the product", async () => {
      // An arrangement in two configurations of the SAME 3 units, 1 out elsewhere in the window.
      const shared = {
        ...txVariantRental,
        id: 9,
        name: "Arreglo floral",
        quantity: 3,
        sharedStock: true,
        variants: [
          { ...txVariantRental.variants[0]!, id: 91, quantity: 0, values: [value("Sin flores", 0)] },
          { ...txVariantRental.variants[0]!, id: 92, quantity: 0, values: [value("Con flores", 0)] },
        ],
      };
      const tx = mockCreateTx({ products: [shared], rented: [rentedRow(9, 1, 92)] });
      await createOrder(
        buildCreateReq({
          ...createBody(),
          lines: [
            { productId: 9, variantId: 91, quantity: 2 },
            { productId: 9, variantId: 92, quantity: 1 },
          ],
        } as unknown as ReturnType<typeof createBody>),
        {} as Response,
      );
      expect(tx.service.create).not.toHaveBeenCalled();
      expect(sendOzariError).toHaveBeenCalledWith(
        expect.anything(),
        HttpEnum.CONFLICT,
        "orders.createOrder.stockConflict",
        undefined,
        { conflicts: [{ productId: 9, productName: "Arreglo floral", requested: 3, available: 2 }] },
      );
    });

    it("counts a variant's rental holds against ITS fleet, naming it in the 409", async () => {
      const tx = mockCreateTx({
        products: [txVariantRental],
        rented: [rentedRow(8, 7, 81), rentedRow(8, 50, null)],
      });
      await createOrder(
        buildCreateReq({
          ...createBody(),
          lines: [{ productId: 8, variantId: 81, quantity: 4 }],
        } as unknown as ReturnType<typeof createBody>),
        {} as Response,
      );
      expect(tx.service.create).not.toHaveBeenCalled();
      expect(sendOzariError).toHaveBeenCalledWith(
        expect.anything(),
        HttpEnum.CONFLICT,
        "orders.createOrder.stockConflict",
        undefined,
        {
          conflicts: [
            {
              productId: 8,
              productName: "Silla Tiffany",
              variantId: 81,
              variantLabel: "Dorada",
              requested: 4,
              available: 3,
            },
          ],
        },
      );
    });

    it("a variant retired between validation and the lock is a conflict with available 0", async () => {
      mockCreateTx({ products: [txVariantSale] });
      await createOrder(
        buildCreateReq({
          ...createBody(),
          pickupAt: undefined,
          lines: [{ productId: 7, variantId: 79, quantity: 1 }],
        } as unknown as ReturnType<typeof createBody>),
        {} as Response,
      );
      expect(sendOzariError).toHaveBeenCalledWith(
        expect.anything(),
        HttpEnum.CONFLICT,
        "orders.createOrder.stockConflict",
        undefined,
        {
          conflicts: [
            { productId: 7, productName: "Mantel", variantId: 79, requested: 1, available: 0 },
          ],
        },
      );
    });
  });

  it("refuses with a 409 when the lifecycle has no initial step configured", async () => {
    const tx = mockCreateTx();
    (getStatusCatalog as Mock).mockResolvedValueOnce([]);
    await createOrder(buildCreateReq(createBody()), {} as Response);

    // Refusing beats inventing a status — nothing is written.
    expect(tx.service.create).not.toHaveBeenCalled();
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.CONFLICT,
      "orders.createOrder.lifecycleUnconfigured",
    );
  });

  it("responds 500 when the transaction fails for any other reason", async () => {
    (getPrismaClient as Mock).mockResolvedValue({
      $transaction: vi.fn().mockRejectedValue(new Error("db down")),
    });
    await createOrder(buildCreateReq(createBody()), {} as Response);

    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.INTERNAL_SERVER_ERROR,
      "orders.createOrder.errorCreatingOrder",
    );
  });
});

// ── The full edit ────────────────────────────────────────────────────────────────────────────────

/** One SALE line already on the order (10 cups), so the stock-delta rules have something to move. */
const existingSaleLine = {
  id: 32,
  productId: 4,
  quantity: 10,
  isRental: false,
  unitaryPrice: new Prisma.Decimal("3.50"),
  parcialPrice: new Prisma.Decimal("35.00"),
  ...NO_GUARANTEE,
  product: { name: "Vasos desechables", productImages: [] },
};

type UpdateTxOverrides = TxOverrides & {
  /** The order as it stands before the edit; `null` = it doesn't exist (the 404 path). */
  order?: Record<string, unknown> | null;
};

function mockUpdateTx(overrides: UpdateTxOverrides = {}) {
  const existing = overrides.order === undefined ? makeRawRichOrder() : overrides.order;
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    product: {
      findMany: vi.fn().mockResolvedValue(overrides.products ?? [txRentalProduct, txSaleProduct]),
      update: vi.fn().mockResolvedValue({}),
    },
    serviceDetail: {
      groupBy: vi.fn().mockResolvedValue(overrides.rented ?? []),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      update: vi.fn().mockResolvedValue({}),
      create: vi.fn().mockResolvedValue({}),
    },
    // The two clock rules, read in one query: 60 min between logistics events, 120 min of washing.
    appPreference: { findMany: vi.fn().mockResolvedValue(TIMING_PREFERENCES) },
    service: {
      // Loads the order under the lock; the driver-conflict candidates come from `findMany`.
      findFirst: vi.fn().mockResolvedValue(existing),
      findMany: vi.fn().mockResolvedValue(overrides.driverCandidates ?? []),
      update: vi.fn().mockResolvedValue({}),
      findUniqueOrThrow: vi.fn().mockResolvedValue(makeRawRichOrder()),
    },
  };
  (getPrismaClient as Mock).mockResolvedValue({
    $transaction: vi.fn(async (callback: (t: typeof tx) => unknown) => callback(tx)),
  });
  return tx;
}

const buildUpdateReq = (
  body: ReturnType<typeof createBody>,
  id = "12",
): CustomRequest =>
  ({ body, query: {}, params: { id }, user: { userRole: 2, userId: 1 } }) as unknown as CustomRequest;

describe("updateOrder", () => {
  it("NEVER touches payment — a typo fix must not erase a recorded one", async () => {
    // The same boundary the lifecycle has: this endpoint rewrites what was AGREED, while what
    // HAPPENED (a move, a payment) belongs to its own door. A declarative full-state save that
    // included these would wipe `paidAt` every time somebody corrected an address.
    const tx = mockUpdateTx({ order: makeRawRichOrder() });
    await updateOrder(buildUpdateReq(createBody()), {} as Response);

    const updateArg = (tx.service.update as Mock).mock.calls[0]?.[0] as {
      data: Record<string, unknown>;
    };
    expect(updateArg.data).not.toHaveProperty("paymentMethodId");
    expect(updateArg.data).not.toHaveProperty("paidAt");
    expect(updateArg.data).not.toHaveProperty("paymentStatusId");
  });

  it("re-prices from the NEW window, reconciles the lines by product, and moves sale stock by the DIFFERENCE", async () => {
    const tx = mockUpdateTx({ order: { ...makeRawRichOrder(), serviceDetails: [
      makeRawRichOrder().serviceDetails[0] as object,
      existingSaleLine,
    ] } });
    // 25 → 30 chairs, and the cups drop from 10 to 4.
    const body = {
      ...createBody(),
      lines: [
        { productId: 3, variantId: null, quantity: 30 },
        { productId: 4, variantId: null, quantity: 4 },
      ],
    };
    await updateOrder(buildUpdateReq(body), {} as Response);

    // The surviving product keeps its ROW (and its id) and is re-priced: 6 × 30 × 2 billed days.
    expect(tx.serviceDetail.update).toHaveBeenCalledWith({
      where: { id: 31 },
      data: {
        variantLabel: null,
        quantity: 30,
        isRental: true,
        unitaryPrice: 6,
        parcialPrice: 360,
        securityDeposit: 40,
        replacementPrice: 120,
        currencyId: 1,
      },
    });
    expect(tx.serviceDetail.update).toHaveBeenCalledWith({
      where: { id: 32 },
      data: {
        variantLabel: null,
        quantity: 4,
        isRental: false,
        unitaryPrice: 3.5,
        parcialPrice: 14,
        securityDeposit: null,
        replacementPrice: null,
        currencyId: 1,
      },
    });
    expect(tx.serviceDetail.create).not.toHaveBeenCalled();
    expect(tx.serviceDetail.deleteMany).not.toHaveBeenCalled();
    // Sale stock moves by the DIFFERENCE only: 10 held − 4 now = 6 units back on the shelf.
    expect(tx.product.update).toHaveBeenCalledTimes(1);
    expect(tx.product.update).toHaveBeenCalledWith({
      where: { id: 4 },
      data: { quantity: { increment: 6 } },
    });

    const updateArg = (tx.service.update as Mock).mock.calls[0]?.[0] as {
      data: Record<string, unknown>;
    };
    expect(updateArg.data).toMatchObject({
      clientRegistryId: 3,
      eventTypeId: 1,
      totalAmount: 424, // 360 + 14 + 50 delivery
      deliveryAt: body.deliveryAt,
      serviceEnd: body.pickupAt,
    });
    // Snapshots are re-encrypted, never stored as plaintext.
    expect(updateArg.data["deliveryAddressKms"]).not.toBe(body.deliveryAddress);
    // The lifecycle is untouched: an edit never moves the status or writes history.
    expect(updateArg.data["serviceStatusId"]).toBeUndefined();
    expect(sendOzariSuccess).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.OK,
      "orders.updateOrder.orderUpdated",
      expect.objectContaining({ order: expect.objectContaining({ id: 12 }) }),
    );
  });

  it("re-prices with the AGREED days and rewrites the discount declaratively", async () => {
    const tx = mockUpdateTx({ order: makeRawRichOrder() });
    await updateOrder(
      buildUpdateReq({
        ...createBody(),
        billedDays: 3,
        discountAmount: 20,
        discountReason: "Promoción",
      }),
      {} as Response,
    );
    const updateArg = (tx.service.update as Mock).mock.calls[0]?.[0] as { data: Record<string, unknown> };
    // Rental 6 × 25 × 3 = 450; sale 35; +50 delivery − 20 = 515.
    expect(updateArg.data).toMatchObject({
      totalAmount: 515,
      billedDays: 3,
      discountAmount: 20,
      discountReason: "Promoción",
    });
  });

  it("clears a stored discount when the edit sends none (full-state save)", async () => {
    const tx = mockUpdateTx({ order: makeRawRichOrder() });
    await updateOrder(buildUpdateReq(createBody()), {} as Response);
    const updateArg = (tx.service.update as Mock).mock.calls[0]?.[0] as { data: Record<string, unknown> };
    expect(updateArg.data).toMatchObject({
      discountAmount: null,
      discountReason: null,
      billedDays: null,
    });
  });

  it("refuses an edit whose discount no longer fits under the order (400, nothing written)", async () => {
    const tx = mockUpdateTx({ order: makeRawRichOrder() });
    await updateOrder(buildUpdateReq({ ...createBody(), discountAmount: 1000 }), {} as Response);
    expect(tx.service.update).not.toHaveBeenCalled();
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.BAD_REQUEST,
      "orders.updateOrder.discountExceedsTotal",
      undefined,
      { discountExceedsTotal: { maxDiscount: 385 } },
    );
  });

  it("deletes the rows of products that left the order and gives their sale units back", async () => {
    const tx = mockUpdateTx({
      order: { ...makeRawRichOrder(), serviceDetails: [existingSaleLine] },
    });
    await updateOrder(
      buildUpdateReq({ ...createBody(), lines: [{ productId: 3, variantId: null, quantity: 5 }] }),
      {} as Response,
    );

    expect(tx.serviceDetail.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [32] } } });
    expect(tx.serviceDetail.create).toHaveBeenCalledWith({
      data: {
        variantId: null,
        variantLabel: null,
        quantity: 5,
        isRental: true,
        unitaryPrice: 6,
        parcialPrice: 60,
        securityDeposit: 40,
        replacementPrice: 120,
        currencyId: 1,
        serviceId: 12,
        productId: 3,
      },
    });
    // The whole sale quantity comes back — that product is no longer on the order.
    expect(tx.product.update).toHaveBeenCalledWith({
      where: { id: 4 },
      data: { quantity: { increment: 10 } },
    });
  });

  it("reconciles by (product, VARIANT): a colour swap drops one line, adds the other, and moves each shelf", async () => {
    const value = (name: string) => ({ optionValue: { name, option: { sortOrder: 0 } } });
    const variantSale = {
      ...txSaleProduct,
      id: 7,
      name: "Mantel",
      quantity: 0,
      variants: [
        { id: 71, quantity: 1, rentPrice: null, sellPrice: null, securityDeposit: null, replacementPrice: null, values: [value("Rojo")] },
        { id: 72, quantity: 9, rentPrice: null, sellPrice: null, securityDeposit: null, replacementPrice: null, values: [value("Azul")] },
      ],
    };
    // The order holds 3 red tablecloths; the edit wants 2 blue ones instead.
    const redLine = {
      ...existingSaleLine,
      id: 40,
      productId: 7,
      quantity: 3,
      variantId: 71,
      variantLabel: "Rojo",
      product: { name: "Mantel", productImages: [] },
    };
    const tx = mockUpdateTx({
      order: { ...makeRawRichOrder(), serviceDetails: [redLine] },
      products: [variantSale],
    }) as ReturnType<typeof mockUpdateTx> & { productVariant: { updateMany: Mock } };
    tx.productVariant = { updateMany: vi.fn().mockResolvedValue({}) };
    Object.assign(tx.product, { updateMany: vi.fn().mockResolvedValue({}) });
    await updateOrder(
      buildUpdateReq({
        ...createBody(),
        pickupAt: undefined,
        lines: [{ productId: 7, variantId: 72, quantity: 2 }],
      } as unknown as ReturnType<typeof createBody>),
      {} as Response,
    );

    expect(tx.serviceDetail.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [40] } } });
    expect(tx.serviceDetail.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ productId: 7, variantId: 72, variantLabel: "Azul", quantity: 2 }),
    });
    // The red units return to the RED shelf; the blue ones leave the BLUE shelf.
    expect(tx.productVariant.updateMany).toHaveBeenCalledWith({
      where: { id: 71, product: { sharedStock: false } },
      data: { quantity: { increment: 3 } },
    });
    expect(tx.productVariant.updateMany).toHaveBeenCalledWith({
      where: { id: 72, product: { sharedStock: false } },
      data: { quantity: { increment: -2 } },
    });
    expect(tx.product.update).not.toHaveBeenCalled();
  });

  it("lets a SHARED pool's sale lines swap configurations against the units the order holds", async () => {
    const value = (name: string) => ({ optionValue: { name, option: { sortOrder: 0 } } });
    // One shared shelf of 1 left; the order already holds 3 (as "Sin flores") and wants 2 + 2.
    const sharedSale = {
      ...txSaleProduct,
      id: 9,
      name: "Arreglo",
      quantity: 1,
      sharedStock: true,
      variants: [
        { id: 91, quantity: 0, rentPrice: null, sellPrice: null, securityDeposit: null, replacementPrice: null, values: [value("Sin flores")] },
        { id: 92, quantity: 0, rentPrice: null, sellPrice: null, securityDeposit: null, replacementPrice: null, values: [value("Con flores")] },
      ],
    };
    const heldLine = { ...existingSaleLine, id: 40, productId: 9, quantity: 3, variantId: 91, variantLabel: "Sin flores" };
    mockUpdateTx({ order: { ...makeRawRichOrder(), serviceDetails: [heldLine] }, products: [sharedSale] });
    await updateOrder(
      buildUpdateReq({
        ...createBody(),
        pickupAt: undefined,
        lines: [
          { productId: 9, variantId: 91, quantity: 2 },
          { productId: 9, variantId: 92, quantity: 3 },
        ],
      } as unknown as ReturnType<typeof createBody>),
      {} as Response,
    );
    // 1 on the shelf + 3 held = 4 < 5 asked across both configurations — ONE item for the pool.
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.CONFLICT,
      "orders.updateOrder.stockConflict",
      undefined,
      { conflicts: [{ productId: 9, productName: "Arreglo", requested: 5, available: 4 }] },
    );
  });

  it("lets a VARIANT sale line grow into what the order holds of THAT variant only", async () => {
    const value = (name: string) => ({ optionValue: { name, option: { sortOrder: 0 } } });
    const variantSale = {
      ...txSaleProduct,
      id: 7,
      name: "Mantel",
      quantity: 0,
      variants: [
        { id: 71, quantity: 1, rentPrice: null, sellPrice: null, securityDeposit: null, replacementPrice: null, values: [value("Rojo")] },
      ],
    };
    const redLine = {
      ...existingSaleLine,
      id: 40,
      productId: 7,
      quantity: 3,
      variantId: 71,
      variantLabel: "Rojo",
    };
    mockUpdateTx({
      order: { ...makeRawRichOrder(), serviceDetails: [redLine] },
      products: [variantSale],
    });
    await updateOrder(
      buildUpdateReq({
        ...createBody(),
        pickupAt: undefined,
        lines: [{ productId: 7, variantId: 71, quantity: 5 }],
      } as unknown as ReturnType<typeof createBody>),
      {} as Response,
    );
    // 1 left on the red shelf + 3 this order holds = 4 < 5.
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.CONFLICT,
      "orders.updateOrder.stockConflict",
      undefined,
      {
        conflicts: [
          { productId: 7, productName: "Mantel", variantId: 71, variantLabel: "Rojo", requested: 5, available: 4 },
        ],
      },
    );
  });

  it("409s an edit that would contradict the recorded deposit settlement — nothing is written", async () => {
    // 2 chairs were recorded as broken; dropping the chairs would orphan that damage.
    const damagedChairs = {
      ...(makeRawRichOrder().serviceDetails[0] as object),
      replacementPrice: new Prisma.Decimal("120.00"),
      damagedQuantity: 2,
    };
    const tx = mockUpdateTx({
      order: {
        ...makeRawRichOrder(),
        depositSettledAt: new Date("2026-08-02T12:00:00.000Z"),
        serviceDetails: [damagedChairs, existingSaleLine],
      },
    });
    await updateOrder(
      buildUpdateReq({ ...createBody(), lines: [{ productId: 4, variantId: null, quantity: 10 }], pickupAt: undefined }),
      {} as Response,
    );

    expect(tx.service.update).not.toHaveBeenCalled();
    expect(tx.serviceDetail.deleteMany).not.toHaveBeenCalled();
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.CONFLICT,
      "orders.updateOrder.settlementConflict",
    );
  });

  it("excludes the order from its OWN availability and driver checks", async () => {
    const tx = mockUpdateTx();
    await updateOrder(buildUpdateReq(createBody()), {} as Response);

    // An order is holding its own current lines; without this it would conflict with itself.
    expect(tx.serviceDetail.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          service: expect.objectContaining({ id: { not: 12 } }),
        }),
      }),
    );
    // Same reason on the driver's day: the order already occupies exactly these blocks.
    expect(tx.service.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { not: 12 } }) }),
    );
  });

  it("is a pure PAPERWORK edit on an order whose status reserves nothing", async () => {
    // Listo (6) holds no rental units and the goods were delivered, so nothing is reserved and
    // nothing can be given back — the edit can never fail on availability.
    const tx = mockUpdateTx({
      order: {
        ...makeRawRichOrder(),
        serviceStatusId: 6,
        deliveredAt: new Date("2026-08-01T15:00:00.000Z"),
        serviceDetails: [makeRawRichOrder().serviceDetails[0] as object, existingSaleLine],
      },
      // Even a fully-committed fleet cannot block it: this order competes for nothing.
      rented: [rentedRow(3, 40)],
    });
    await updateOrder(
      buildUpdateReq({ ...createBody(), lines: [{ productId: 3, variantId: null, quantity: 30 }] }),
      {} as Response,
    );

    expect(tx.serviceDetail.groupBy).not.toHaveBeenCalled();
    expect(tx.product.update).not.toHaveBeenCalled();
    expect(tx.service.update).toHaveBeenCalled();
  });

  it("asks the driver's day for NOTHING when the order will never be performed", async () => {
    // A cancelled order occupies nobody: correcting its dates is paperwork about something that is
    // not going to happen. The very clash that refuses a live edit must not refuse this one — the
    // same stance the stock rules take, now applied to the logistics pad too.
    const tx = mockUpdateTx({
      order: {
        ...makeRawRichOrder(),
        cancelledAt: new Date("2026-07-20T10:00:00.000Z"),
        serviceStatusId: 7,
      },
      driverCandidates: [driverEvent(9, "2026-08-01T14:10:00.000Z")],
    });
    await updateOrder(buildUpdateReq(createBody()), {} as Response);

    expect(tx.service.findMany).not.toHaveBeenCalled();
    expect(tx.service.update).toHaveBeenCalled();
  });

  it("still guards the half of a rental that HASN'T happened yet", async () => {
    // Delivered but not collected: the delivery is history, the collection is still a promise the
    // driver has to keep — so the pad is asked about the collection alone, and refuses.
    const tx = mockUpdateTx({
      order: { ...makeRawRichOrder(), deliveredAt: new Date("2026-08-01T14:05:00.000Z") },
      driverCandidates: [
        // Sits right on the (already performed) delivery — must be ignored…
        driverEvent(8, "2026-08-01T14:10:00.000Z"),
        // …while the still-pending collection at 15:00 on the 2nd is refused as usual.
        driverEvent(9, "2026-08-02T15:20:00.000Z"),
      ],
    });
    await updateOrder(buildUpdateReq(createBody()), {} as Response);

    expect(tx.service.update).not.toHaveBeenCalled();
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.CONFLICT,
      "orders.updateOrder.driverConflict",
      undefined,
      expect.objectContaining({
        driverConflict: expect.objectContaining({ orderId: 9, blocks: "COLLECTION" }),
      }),
    );
  });

  it("never 409s on STOCK for an order that reserves nothing, however big the lines get", async () => {
    // The sale branch used to check the shelf even when the order held nothing — refusing a
    // correction that moves no stock whatsoever. 500 cups on a delivered order is paperwork, not a
    // claim on inventory.
    const tx = mockUpdateTx({
      order: {
        ...makeRawRichOrder(),
        deliveredAt: new Date("2026-08-01T15:00:00.000Z"),
        serviceStatusId: 6,
        serviceDetails: [existingSaleLine],
      },
      products: [txRentalProduct, { ...txSaleProduct, quantity: 2 }],
    });
    await updateOrder(
      buildUpdateReq({ ...createBody(), lines: [{ productId: 4, variantId: null, quantity: 500 }], pickupAt: undefined }),
      {} as Response,
    );

    expect(sendOzariError).not.toHaveBeenCalled();
    expect(tx.product.update).not.toHaveBeenCalled();
    expect(tx.service.update).toHaveBeenCalled();
  });

  it("lets a SALE line grow into the units the order itself is already holding", async () => {
    // The shelf shows 15 left, but this order is holding 10 of them — so 25 is reachable, and 26
    // is not. Checking against the raw shelf would have refused a change the business can make.
    const tx = mockUpdateTx({
      order: { ...makeRawRichOrder(), serviceDetails: [existingSaleLine] },
      products: [txRentalProduct, { ...txSaleProduct, quantity: 15 }],
    });
    await updateOrder(
      buildUpdateReq({ ...createBody(), lines: [{ productId: 4, variantId: null, quantity: 25 }], pickupAt: undefined }),
      {} as Response,
    );
    expect(tx.service.update).toHaveBeenCalled();

    vi.clearAllMocks();
    const tooMany = mockUpdateTx({
      order: { ...makeRawRichOrder(), serviceDetails: [existingSaleLine] },
      products: [txRentalProduct, { ...txSaleProduct, quantity: 15 }],
    });
    await updateOrder(
      buildUpdateReq({ ...createBody(), lines: [{ productId: 4, variantId: null, quantity: 26 }], pickupAt: undefined }),
      {} as Response,
    );
    expect(tooMany.service.update).not.toHaveBeenCalled();
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.CONFLICT,
      "orders.updateOrder.stockConflict",
      undefined,
      { conflicts: [{ productId: 4, productName: "Vasos desechables", requested: 26, available: 25 }] },
    );
  });

  it("refuses with a STRUCTURED 409 when the new state outruns the window", async () => {
    const tx = mockUpdateTx({ rented: [rentedRow(3, 35)] });
    await updateOrder(buildUpdateReq(createBody()), {} as Response);

    expect(tx.service.update).not.toHaveBeenCalled();
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.CONFLICT,
      "orders.updateOrder.stockConflict",
      undefined,
      {
        conflicts: [{ productId: 3, productName: "Silla plegable", requested: 25, available: 5 }],
      },
    );
  });

  it("keeps what the order ALREADY holds while the window stays inside its own — no 409", async () => {
    // Same 35 of 40 chairs taken by others (a conflict born after confirmation, e.g. a late
    // pickup), but the edit keeps the order's own window and its 25 chairs: it adds no demand, so a
    // typo fix must save. Only 25 are kept — asking for 26 is new demand and is refused.
    const insideWindow = { ...createBody(), pickupAt: new Date("2026-08-02T10:00:00.000Z") };
    const tx = mockUpdateTx({ rented: [rentedRow(3, 35)] });
    await updateOrder(buildUpdateReq(insideWindow), {} as Response);
    expect(sendOzariError).not.toHaveBeenCalled();
    expect(tx.service.update).toHaveBeenCalled();

    vi.clearAllMocks();
    const more = mockUpdateTx({ rented: [rentedRow(3, 35)] });
    await updateOrder(
      buildUpdateReq({ ...insideWindow, lines: [{ productId: 3, variantId: null, quantity: 26 }] }),
      {} as Response,
    );
    expect(more.service.update).not.toHaveBeenCalled();
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.CONFLICT,
      "orders.updateOrder.stockConflict",
      undefined,
      { conflicts: [{ productId: 3, productName: "Silla plegable", requested: 26, available: 25 }] },
    );
  });

  it("refuses with a 409 when the new window crowds the driver's day", async () => {
    const tx = mockUpdateTx({
      // The clashing event is the other order's COLLECTION — the payload says so, so the form can
      // word it truthfully instead of always saying "entrega".
      driverCandidates: [driverEvent(9, "2026-07-30T09:00:00.000Z", "2026-08-01T14:20:00.000Z")],
    });
    await updateOrder(buildUpdateReq(createBody()), {} as Response);

    expect(tx.service.update).not.toHaveBeenCalled();
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.CONFLICT,
      "orders.updateOrder.driverConflict",
      undefined,
      {
        driverConflict: {
          orderId: 9,
          at: new Date("2026-08-01T14:20:00.000Z"),
          kind: "COLLECTION",
          blocks: "DELIVERY",
          clientName: "Juan Pérez",
          driverName: "Ana Ruiz",
          gapMinutes: 60,
        },
      },
    );
  });

  it("refuses with a 409 when the edited window puts the order's own two events too close", async () => {
    const tx = mockUpdateTx();
    await updateOrder(
      buildUpdateReq({ ...createBody(), pickupAt: new Date("2026-08-01T14:30:00.000Z") }),
      {} as Response,
    );

    expect(tx.service.update).not.toHaveBeenCalled();
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.CONFLICT,
      "orders.updateOrder.selfOverlap",
      undefined,
      { selfOverlap: { gapMinutes: 60 } },
    );
  });

  it("treats a product that vanished before the lock as a conflict, not a 500", async () => {
    mockUpdateTx({ products: [txRentalProduct] });
    await updateOrder(
      buildUpdateReq({ ...createBody(), lines: [{ productId: 4, variantId: null, quantity: 1 }], pickupAt: undefined }),
      {} as Response,
    );

    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.CONFLICT,
      "orders.updateOrder.stockConflict",
      undefined,
      { conflicts: [{ productId: 4, productName: "#4", requested: 1, available: 0 }] },
    );
  });

  it("reassigns to the body's owner and re-checks THAT driver's day", async () => {
    // The form always sends the order's current assignee back, so saving an untouched form is not
    // a reassignment; deliberately changing the picker moves the order — and the pad is then a
    // question about the NEW driver, not the old one.
    const tx = mockUpdateTx({ order: { ...makeRawRichOrder(), assignedUserId: 7 } });
    await updateOrder(
      buildUpdateReq({ ...createBody(), assignedUserId: 5 } as ReturnType<typeof createBody>),
      {} as Response,
    );
    const updateArg = (tx.service.update as Mock).mock.calls[0]?.[0] as {
      data: Record<string, unknown>;
    };
    expect(updateArg.data["assignedUserId"]).toBe(5);
    expect(tx.service.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ assignedUserId: 5 }) }),
    );
  });

  it("answers a plain 404 for a malformed id and for an order that is not there", async () => {
    mockUpdateTx();
    await updateOrder(buildUpdateReq(createBody(), "abc"), {} as Response);
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.NOT_FOUND,
      "orders.updateOrder.orderNotFound",
    );

    vi.clearAllMocks();
    const tx = mockUpdateTx({ order: null });
    await updateOrder(buildUpdateReq(createBody()), {} as Response);
    expect(tx.service.update).not.toHaveBeenCalled();
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.NOT_FOUND,
      "orders.updateOrder.orderNotFound",
    );
  });

  it("responds 500 when the transaction fails for any other reason", async () => {
    (getPrismaClient as Mock).mockResolvedValue({
      $transaction: vi.fn().mockRejectedValue(new Error("db down")),
    });
    await updateOrder(buildUpdateReq(createBody()), {} as Response);

    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.INTERNAL_SERVER_ERROR,
      "orders.updateOrder.errorUpdatingOrder",
    );
  });
});

describe("deleteOrder", () => {
  const KEY = "orders/evidence/a1b2c3d4-e5f6-4789-a0b1-c2d3e4f5a6b7.jpg";

  function mockDeleteTx(order: unknown = {
    id: 12,
    cancelledAt: null,
    deliveredAt: null,
    serviceDetails: [
      { productId: 4, variantId: null, quantity: 10, isRental: false },
      { productId: 3, variantId: null, quantity: 25, isRental: true },
    ],
    evidences: [{ r2Key: KEY }],
  }) {
    const tx = {
      service: { findUnique: vi.fn().mockResolvedValue(order), delete: vi.fn().mockResolvedValue({}) },
      product: { update: vi.fn().mockResolvedValue({}) },
      serviceEvidence: { deleteMany: vi.fn().mockResolvedValue({ count: 1 }) },
      serviceStatusHistory: { deleteMany: vi.fn().mockResolvedValue({ count: 2 }) },
      serviceDepositHistory: { deleteMany: vi.fn().mockResolvedValue({ count: 1 }) },
      serviceDetail: { deleteMany: vi.fn().mockResolvedValue({ count: 2 }) },
      serviceExtra: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    };
    (getPrismaClient as Mock).mockResolvedValue({
      $transaction: vi.fn(async (callback: (t: typeof tx) => unknown) => callback(tx)),
    });
    return tx;
  }

  it("destroys the order and everything that existed only because of it, and gives back SALE stock", async () => {
    const deleteObjects = vi.fn().mockResolvedValue(undefined);
    (getStorage as Mock).mockReturnValue({ deleteObjects });
    const tx = mockDeleteTx();

    await deleteOrder(buildReq({}, { id: "12" }), {} as Response);

    // Sale units come back (the order never happened); the rental line takes nothing back — its
    // hold was derived from the status and vanishes with the row.
    expect(tx.product.update).toHaveBeenCalledTimes(1);
    expect(tx.product.update).toHaveBeenCalledWith({
      where: { id: 4 },
      data: { quantity: { increment: 10 } },
    });
    for (const child of [
      tx.serviceEvidence.deleteMany,
      tx.serviceStatusHistory.deleteMany,
      tx.serviceDepositHistory.deleteMany,
      tx.serviceDetail.deleteMany,
      tx.serviceExtra.deleteMany,
    ]) {
      expect(child).toHaveBeenCalledWith({ where: { serviceId: 12 } });
      // Every child goes BEFORE the order row — the FKs are RESTRICT, so the order would refuse.
      expect((child as Mock).mock.invocationCallOrder[0]).toBeLessThan(
        (tx.service.delete as Mock).mock.invocationCallOrder[0] as number,
      );
    }
    expect(tx.service.delete).toHaveBeenCalledWith({ where: { id: 12 } });
    // The R2 objects go only AFTER the commit — a failure there leaves a sweepable orphan.
    expect(deleteObjects).toHaveBeenCalledWith([KEY]);
    expect(sendOzariSuccess).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.OK,
      "orders.deleteOrder.orderDeleted",
    );
  });

  it("survives a failed object cleanup — the deletion still succeeded", async () => {
    (getStorage as Mock).mockReturnValue({
      deleteObjects: vi.fn().mockRejectedValue(new Error("R2 down")),
    });
    mockDeleteTx();
    await deleteOrder(buildReq({}, { id: "12" }), {} as Response);
    expect(sendOzariSuccess).toHaveBeenCalled();
    expect(sendOzariError).not.toHaveBeenCalled();
  });

  it("never touches storage when the order had no photos", async () => {
    mockDeleteTx({ id: 12, cancelledAt: null, serviceDetails: [], evidences: [] });
    await deleteOrder(buildReq({}, { id: "12" }), {} as Response);
    expect(getStorage).not.toHaveBeenCalled();
    expect(sendOzariSuccess).toHaveBeenCalled();
  });

  it("does NOT restore a DELIVERED order's sale units — the client has them", async () => {
    // Deleting the paperwork of a completed sale can't bring the goods home; restoring would
    // invent stock that physically isn't there.
    const tx = mockDeleteTx({
      id: 12,
      cancelledAt: null,
      deliveredAt: new Date("2026-08-01T14:30:00.000Z"),
      serviceDetails: [{ productId: 4, variantId: null, quantity: 10, isRental: false }],
      evidences: [],
    });
    await deleteOrder(buildReq({}, { id: "12" }), {} as Response);

    expect(tx.product.update).not.toHaveBeenCalled();
    expect(tx.service.delete).toHaveBeenCalled();
  });

  it("does NOT give sale stock back twice when the order was already cancelled", async () => {
    // Cancelling already handed those units back; giving them again would invent stock.
    const tx = mockDeleteTx({
      id: 12,
      cancelledAt: new Date("2026-07-20T10:00:00.000Z"),
      serviceDetails: [{ productId: 4, variantId: null, quantity: 10, isRental: false }],
      evidences: [],
    });
    await deleteOrder(buildReq({}, { id: "12" }), {} as Response);

    expect(tx.product.update).not.toHaveBeenCalled();
    expect(tx.service.delete).toHaveBeenCalledWith({ where: { id: 12 } });
  });

  it("a malformed or unknown id is a plain 404, and a failure is a 500", async () => {
    await deleteOrder(buildReq({}, { id: "abc" }), {} as Response);
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.NOT_FOUND,
      "orders.deleteOrder.orderNotFound",
    );

    vi.clearAllMocks();
    mockDeleteTx(null);
    await deleteOrder(buildReq({}, { id: "99" }), {} as Response);
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.NOT_FOUND,
      "orders.deleteOrder.orderNotFound",
    );

    vi.clearAllMocks();
    (getPrismaClient as Mock).mockResolvedValue({
      $transaction: vi.fn().mockRejectedValue(new Error("db down")),
    });
    await deleteOrder(buildReq({}, { id: "12" }), {} as Response);
    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.INTERNAL_SERVER_ERROR,
      "orders.deleteOrder.errorDeletingOrder",
    );
  });
});

describe("getOrdersCatalog", () => {
  it("returns the reference lists + assignable staff (minLeadHours, zone fee, decrypted names)", async () => {
    const eventTypes = [{ id: 1, name: "Evento familiar", minLeadHours: 24 }];
    const statuses = [{ id: 1, name: "Pendiente" }];
    const methods = [{ id: 1, name: "Efectivo" }];
    // One zone with a configured fee (Decimal → number), one without (null → omitted). Returned by
    // the DB in id order; the controller re-sorts by ZONE NUMBER (Zona 1 before Zona 10).
    const zoneRows = [
      { id: 6, name: "Zona 10", deliveryFee: 50 },
      { id: 1, name: "Zona 1", deliveryFee: null },
    ];
    // The assignable staff (Admin + Driver) — encrypted names, decrypted + sorted alphabetically.
    const userRows = [
      { id: 2, fullNameKms: encryptKms("Romeo Marroquín"), role: { name: "Administrador" } },
      { id: 3, fullNameKms: encryptKms("Ana Díaz"), role: { name: "Repartidor" } },
    ];
    mockPrisma({
      eventType: { findMany: vi.fn().mockResolvedValue(eventTypes) },
      paymentStatus: { findMany: vi.fn().mockResolvedValue(statuses) },
      paymentMethod: { findMany: vi.fn().mockResolvedValue(methods) },
      contactType: { findMany: vi.fn().mockResolvedValue([{ id: 1, name: "WhatsApp" }]) },
      zone: { findMany: vi.fn().mockResolvedValue(zoneRows) },
      user: { findMany: vi.fn().mockResolvedValue(userRows) },
    });
    await getOrdersCatalog(buildReq(), {} as Response);

    const data = successData<OrderCatalogResponseModel>();
    // The statuses come from the lifecycle catalog, in PIPELINE order with the off-ramp last, each
    // carrying its declared behavior and RESOLVED evidence counts.
    expect(
      data.serviceStatuses.map((status) => [status.name, status.sortOrder]),
    ).toEqual([
      ["Pendiente", 1],
      ["En ruta", 2],
      ["Entregado", 3],
      ["Recolectado", 4],
      ["Listo", 5],
      ["Cancelado", undefined],
    ]);
    expect(data.serviceStatuses[2]).toEqual({
      id: 3,
      name: "Entregado",
      sortOrder: 3,
      isInitial: false,
      isDisruptive: false,
      inventoryHold: "OUT",
      requiresEvidence: true,
      minEvidence: 1,
      maxEvidence: 10,
      appliesTo: "ALL",
      tracksEvent: "DELIVERY",
      colorKey: "emerald",
    });
    expect(data).toEqual({
      eventTypes,
      serviceStatuses: data.serviceStatuses,
      paymentStatuses: statuses,
      paymentMethods: methods,
      contactTypes: [{ id: 1, name: "WhatsApp" }],
      zones: [
        { id: 1, name: "Zona 1" },
        { id: 6, name: "Zona 10", deliveryFee: 50 },
      ],
      // Alphabetical by decrypted name: Ana Díaz before Romeo Marroquín.
      assignableUsers: [
        { id: 3, name: "Ana Díaz", role: "Repartidor" },
        { id: 2, name: "Romeo Marroquín", role: "Administrador" },
      ],
    });
  });

  it("scopes every lookup to active rows in id order, and assignable staff to the deliverable roles", async () => {
    const { lookupFindMany, userFindMany } = mockPrisma();
    await getOrdersCatalog(buildReq(), {} as Response);

    // 5 seeded lookups (the statuses now come from the lifecycle catalog, not a raw lookup query);
    // each call carries the active-only filter and id order.
    expect(lookupFindMany).toHaveBeenCalledTimes(5);
    for (const call of lookupFindMany.mock.calls) {
      expect(call[0]).toMatchObject({ where: { isActive: true }, orderBy: { id: "asc" } });
    }
    // The assignable-staff query is scoped to active Admin(2)/Driver(3) users.
    expect(userFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { isActive: true, roleId: { in: [2, 3] } } }),
    );
  });

  it("responds 500 when a lookup fails", async () => {
    mockPrisma({ eventType: { findMany: vi.fn().mockRejectedValue(new Error("db down")) } });
    await getOrdersCatalog(buildReq(), {} as Response);

    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.INTERNAL_SERVER_ERROR,
      "orders.catalog.errorFetchingCatalog",
    );
  });
});

describe("getOrderAvailability", () => {
  const availabilityReq = (body: Record<string, unknown>): CustomRequest =>
    ({ body, query: {}, params: {}, user: { userRole: 2, userId: 1 } }) as unknown as CustomRequest;
  const window = { deliveryAt: new Date("2026-08-01T14:00:00.000Z"), pickupAt: new Date("2026-08-02T10:00:00.000Z") };

  it("computes availability: sale = stock; rental = fleet minus what's held in the window", async () => {
    const heldFindMany = vi.fn().mockResolvedValue([
      // Two orders on the same chairs: 15 + 5 = 20 held → 30 - 20 = 10.
      heldLine(3, 15, null, { id: 77, client: "Juan Pérez" }),
      heldLine(3, 5, null, { id: 78, client: "Ana Gómez" }),
    ]);
    (getPrismaClient as Mock).mockResolvedValue({
      product: {
        findMany: vi.fn().mockResolvedValue([
          { id: 3, quantity: 30, productBusinessTypeId: 1, variants: [] }, // rental, held
          { id: 5, quantity: 15, productBusinessTypeId: 1, variants: [] }, // rental, none held → 15
          { id: 4, quantity: 120, productBusinessTypeId: 2, variants: [] }, // sale → stock
        ]),
      },
      serviceDetail: { findMany: heldFindMany },
      // The probe answers with the same clock rules the create enforces (washing included).
      appPreference: { findMany: vi.fn().mockResolvedValue(TIMING_PREFERENCES) },
    });
    await getOrderAvailability(availabilityReq({ ...window, productIds: [3, 5, 4] }), {} as Response);

    // ONE read gives the count and its explanation — the held lines with their orders.
    expect(heldFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ select: expect.objectContaining({ service: expect.anything() }) }),
    );
    const data = successData<OrderAvailabilityResponseModel>();
    expect(data.availability).toEqual([
      {
        productId: 3,
        available: 10,
        // WHO has the other 20 and WHY — by client, largest first (Admin tier).
        holds: [
          { orderId: 77, clientName: "Juan Pérez", quantity: 15, reason: "OVERLAP" },
          { orderId: 78, clientName: "Ana Gómez", quantity: 5, reason: "OVERLAP" },
        ],
      },
      // Nothing held → no `holds` at all.
      { productId: 5, available: 15 },
      { productId: 4, available: 120 },
    ]);
    // No assignee in the body ⇒ no driver block at all: the form has nothing to say until the
    // admin has reached that field, and nagging about it would be worse than silence.
    expect(data.driver).toBeUndefined();
  });

  /** The probe with its driver half wired: products resolve, `service.findMany` is the widened
   *  candidate query the code-side pads then refine, and `findUnique` is the order being edited
   *  (its actuals decide which of ITS events still occupy a day). */
  /** The order being EDITED as the probe reads it: actuals, status, held window and active lines. */
  const editedOrder = (overrides: Record<string, unknown> = {}) => ({
    deliveredAt: null,
    collectedAt: null,
    cancelledAt: null,
    serviceStatusId: 1,
    serviceStart: window.deliveryAt,
    serviceEnd: window.pickupAt,
    serviceDetails: [],
    ...overrides,
  });
  const mockAvailabilityPrisma = (
    candidates: ReturnType<typeof driverEvent>[],
    editing: Record<string, unknown> = {},
  ) => {
    const findMany = vi.fn().mockResolvedValue(candidates);
    (getPrismaClient as Mock).mockResolvedValue({
      product: {
        findMany: vi.fn().mockResolvedValue([{ id: 4, quantity: 120, productBusinessTypeId: 2, variants: [] }]),
      },
      serviceDetail: { findMany: vi.fn().mockResolvedValue([]) },
      appPreference: { findMany: vi.fn().mockResolvedValue(TIMING_PREFERENCES) },
      service: { findMany, findUnique: vi.fn().mockResolvedValue(editedOrder(editing)) },
    });
    return { findMany };
  };

  it("answers the DRIVER half when an assignee is sent — scoped to that person's day", async () => {
    const { findMany } = mockAvailabilityPrisma([driverEvent(42, "2026-08-01T14:30:00.000Z")]);
    await getOrderAvailability(
      availabilityReq({ ...window, productIds: [4], assignedUserId: 2, excludeOrderId: 12 }),
      {} as Response,
    );

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ assignedUserId: 2, id: { not: 12 } }),
      }),
    );
    // Admin tier: exact counts, exactly like the product half — the admin runs the business.
    expect(successData<OrderAvailabilityResponseModel>().driver).toEqual({
      available: false,
      gapMinutes: 60,
      selfOverlap: false,
      conflicts: [
        {
          orderId: 42,
          at: new Date("2026-08-01T14:30:00.000Z"),
          kind: "DELIVERY",
          blocks: "DELIVERY",
          // ...and WHOSE order the driver is busy with, so the form names the client.
          clientName: "Juan Pérez",
        },
      ],
      // The probe names the driver too, so its copy and the save's 409 read the same.
      driverName: "Ana Ruiz",
    });
  });

  it("an EDIT asks the SAME question the save asks — its own units and blocks excluded", async () => {
    const heldFindMany = vi.fn().mockResolvedValue([]);
    const findMany = vi.fn().mockResolvedValue([]);
    (getPrismaClient as Mock).mockResolvedValue({
      product: {
        findMany: vi.fn().mockResolvedValue([{ id: 3, quantity: 30, productBusinessTypeId: 1, variants: [] }]),
      },
      serviceDetail: { findMany: heldFindMany },
      appPreference: { findMany: vi.fn().mockResolvedValue(TIMING_PREFERENCES) },
      service: { findMany, findUnique: vi.fn().mockResolvedValue(editedOrder()) },
    });
    await getOrderAvailability(
      availabilityReq({ ...window, productIds: [3], assignedUserId: 2, excludeOrderId: 12 }),
      {} as Response,
    );

    // Without the exclusion the probe would answer a STRICTER question than the save: the order
    // competing with its own held units, so the form would cap lines the server was about to
    // accept — and the reconcile would quietly shrink the admin's own quantities.
    expect(heldFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          service: expect.objectContaining({ id: { not: 12 } }),
        }),
      }),
    );
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { not: 12 } }) }),
    );
  });

  it("an EDIT never reports less than what the order already holds for its own window", async () => {
    // The 2026-12-08 bug, second half: a conflict born AFTER confirmation (another order's pickup
    // running late) must not strip the edited order's lines the moment its edit opens. 63 chairs
    // held, every other unit taken by a late pickup → the pool still answers 63 for this order.
    const lines = [{ productId: 3, variantId: null, quantity: 63, isRental: true }];
    const mockEdit = (requestWindow: { deliveryAt: Date; pickupAt: Date }) => {
      (getPrismaClient as Mock).mockResolvedValue({
        product: {
          findMany: vi.fn().mockResolvedValue([{ id: 3, quantity: 100, productBusinessTypeId: 1, variants: [] }]),
        },
        serviceDetail: {
          findMany: vi.fn().mockResolvedValue([heldLine(3, 100, null, { id: 77, client: "Lorena Ruiz" })]),
        },
        appPreference: { findMany: vi.fn().mockResolvedValue(TIMING_PREFERENCES) },
        service: { findUnique: vi.fn().mockResolvedValue(editedOrder({ serviceDetails: lines })) },
      });
      return getOrderAvailability(
        availabilityReq({ ...requestWindow, productIds: [3], excludeOrderId: 12 }),
        {} as Response,
      );
    };

    await mockEdit(window);
    expect(successData<OrderAvailabilityResponseModel>().availability[0]).toMatchObject({
      productId: 3,
      available: 63,
    });

    // Moving the pickup OUTSIDE the held window is a new question: the full count applies.
    vi.clearAllMocks();
    await mockEdit({ ...window, pickupAt: new Date("2026-08-03T10:00:00.000Z") });
    expect(successData<OrderAvailabilityResponseModel>().availability[0]).toMatchObject({
      productId: 3,
      available: 0,
    });
  });

  it("an edited order that reserves nothing (cancelled) keeps no floor", async () => {
    (getPrismaClient as Mock).mockResolvedValue({
      product: {
        findMany: vi.fn().mockResolvedValue([{ id: 3, quantity: 100, productBusinessTypeId: 1, variants: [] }]),
      },
      serviceDetail: { findMany: vi.fn().mockResolvedValue([heldLine(3, 100)]) },
      appPreference: { findMany: vi.fn().mockResolvedValue(TIMING_PREFERENCES) },
      service: {
        findUnique: vi.fn().mockResolvedValue(
          editedOrder({
            cancelledAt: new Date("2026-07-20T10:00:00.000Z"),
            serviceDetails: [{ productId: 3, variantId: null, quantity: 63, isRental: true }],
          }),
        ),
      },
    });
    await getOrderAvailability(
      availabilityReq({ ...window, productIds: [3], excludeOrderId: 12 }),
      {} as Response,
    );
    expect(successData<OrderAvailabilityResponseModel>().availability[0]).toMatchObject({
      available: 0,
    });
  });

  it("answers FREE, without asking, for an order that occupies nobody's day", async () => {
    // Editing a cancelled order: the save refuses nothing, so the probe must promise nothing —
    // otherwise the form would block a submit the server would have accepted.
    const { findMany } = mockAvailabilityPrisma([driverEvent(42, "2026-08-01T14:30:00.000Z")], {
      deliveredAt: null,
      collectedAt: null,
      cancelledAt: new Date("2026-07-20T10:00:00.000Z"),
    });
    await getOrderAvailability(
      availabilityReq({ ...window, productIds: [4], assignedUserId: 2, excludeOrderId: 12 }),
      {} as Response,
    );

    expect(findMany).not.toHaveBeenCalled();
    expect(successData<OrderAvailabilityResponseModel>().driver).toEqual({
      available: true,
      gapMinutes: 60,
      selfOverlap: false,
      conflicts: [],
    });
  });

  it("an event that already HAPPENED no longer occupies its driver", async () => {
    // The other order's delivery is done; the driver is free again at that hour. A completed
    // morning must not reserve the afternoon.
    mockAvailabilityPrisma([
      driverEvent(42, "2026-08-01T14:30:00.000Z", null, {
        deliveredAt: "2026-08-01T14:35:00.000Z",
      }),
    ]);
    await getOrderAvailability(
      availabilityReq({ ...window, productIds: [4], assignedUserId: 2 }),
      {} as Response,
    );

    expect(successData<OrderAvailabilityResponseModel>().driver).toMatchObject({
      available: true,
      conflicts: [],
    });
  });

  it("reports the order's own two events colliding, with a free driver", async () => {
    mockAvailabilityPrisma([]);
    await getOrderAvailability(
      availabilityReq({
        deliveryAt: window.deliveryAt,
        pickupAt: new Date("2026-08-01T14:30:00.000Z"),
        productIds: [4],
        assignedUserId: 2,
      }),
      {} as Response,
    );

    const driver = successData<OrderAvailabilityResponseModel>().driver;
    expect(driver).toMatchObject({ available: false, selfOverlap: true, conflicts: [] });
  });

  it("returns null for rentals when there is NO pickup window (skips the held-lines query)", async () => {
    const heldFindMany = vi.fn();
    (getPrismaClient as Mock).mockResolvedValue({
      product: { findMany: vi.fn().mockResolvedValue([{ id: 3, quantity: 30, productBusinessTypeId: 1, variants: [] }]) },
      serviceDetail: { findMany: heldFindMany },
      // The probe answers with the same clock rules the create enforces (washing included).
      appPreference: { findMany: vi.fn().mockResolvedValue(TIMING_PREFERENCES) },
    });
    await getOrderAvailability(availabilityReq({ deliveryAt: window.deliveryAt, pickupAt: undefined, productIds: [3] }), {} as Response);

    expect(heldFindMany).not.toHaveBeenCalled();
    expect(successData<OrderAvailabilityResponseModel>().availability).toEqual([{ productId: 3, available: null }]);
  });

  it("answers per VARIANT pool, the product's `available` being their sum", async () => {
    const heldFindMany = vi.fn().mockResolvedValue([
      heldLine(8, 4, 81), // 10 - 4 = 6
      heldLine(8, 9, 82, { id: 78, client: "Ana Gómez" }), // 5 - 9 → floored at 0
    ]);
    (getPrismaClient as Mock).mockResolvedValue({
      product: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 8,
            quantity: 0,
            productBusinessTypeId: 1,
            variants: [
              { id: 81, quantity: 10 },
              { id: 82, quantity: 5 },
              { id: 83, quantity: 2 }, // nothing held → 2
            ],
          },
          { id: 7, quantity: 0, productBusinessTypeId: 2, variants: [{ id: 71, quantity: 6 }] },
        ]),
      },
      serviceDetail: { findMany: heldFindMany },
      appPreference: { findMany: vi.fn().mockResolvedValue(TIMING_PREFERENCES) },
    });
    await getOrderAvailability(availabilityReq({ ...window, productIds: [8, 7] }), {} as Response);

    expect(successData<OrderAvailabilityResponseModel>().availability).toEqual([
      {
        productId: 8,
        available: 8,
        sharedStock: false,
        // Each variant's own pool explains itself — a red tablecloth's holder is not the blue one's.
        variants: [
          {
            variantId: 81,
            available: 6,
            holds: [{ orderId: 77, clientName: "Juan Pérez", quantity: 4, reason: "OVERLAP" }],
          },
          {
            variantId: 82,
            available: 0,
            holds: [{ orderId: 78, clientName: "Ana Gómez", quantity: 9, reason: "OVERLAP" }],
          },
          { variantId: 83, available: 2 },
        ],
      },
      { productId: 7, available: 6, sharedStock: false, variants: [{ variantId: 71, available: 6 }] },
    ]);
  });

  it("a variant RENTAL without a window answers null for each variant and for the product", async () => {
    (getPrismaClient as Mock).mockResolvedValue({
      product: {
        findMany: vi.fn().mockResolvedValue([
          { id: 8, quantity: 0, productBusinessTypeId: 1, variants: [{ id: 81, quantity: 10 }] },
        ]),
      },
      serviceDetail: { findMany: vi.fn() },
      appPreference: { findMany: vi.fn().mockResolvedValue(TIMING_PREFERENCES) },
    });
    await getOrderAvailability(
      availabilityReq({ deliveryAt: window.deliveryAt, pickupAt: undefined, productIds: [8] }),
      {} as Response,
    );
    expect(successData<OrderAvailabilityResponseModel>().availability).toEqual([
      { productId: 8, available: null, sharedStock: false, variants: [{ variantId: 81, available: null }] },
    ]);
  });

  it("answers a SHARED pool once: the product and every variant report it (all configurations' holds)", async () => {
    const heldFindMany = vi.fn().mockResolvedValue([heldLine(9, 1, 91), heldLine(9, 2, 92)]);
    (getPrismaClient as Mock).mockResolvedValue({
      product: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 9,
            quantity: 5,
            sharedStock: true,
            productBusinessTypeId: 1,
            variants: [
              { id: 91, quantity: 0 },
              { id: 92, quantity: 0 },
            ],
          },
        ]),
      },
      serviceDetail: { findMany: heldFindMany },
      appPreference: { findMany: vi.fn().mockResolvedValue(TIMING_PREFERENCES) },
    });
    await getOrderAvailability(availabilityReq({ ...window, productIds: [9] }), {} as Response);

    expect(successData<OrderAvailabilityResponseModel>().availability).toEqual([
      {
        productId: 9,
        available: 2,
        sharedStock: true,
        variants: [
          { variantId: 91, available: 2 },
          { variantId: 92, available: 2 },
        ],
        // ONE pool, so ONE explanation on the product: the order's two configurations summed.
        holds: [{ orderId: 77, clientName: "Juan Pérez", quantity: 3, reason: "OVERLAP" }],
      },
    ]);
  });

  it("responds 500 when the query fails", async () => {
    (getPrismaClient as Mock).mockResolvedValue({
      product: { findMany: vi.fn().mockRejectedValue(new Error("db down")) },
    });
    await getOrderAvailability(availabilityReq({ ...window, productIds: [3] }), {} as Response);

    expect(sendOzariError).toHaveBeenCalledWith(
      expect.anything(),
      HttpEnum.INTERNAL_SERVER_ERROR,
      "orders.availability.error",
    );
  });
});
