import { beforeAll, describe, expect, it } from "vitest";
import { RolesEnum } from "@models/enums/rolesEnum.js";
import { encryptKms } from "@helpers/encryption.js";
import { classifyHold, collectStockHolds, projectStockHolds } from "./holds.service.js";
import type { HeldLineModel, HoldWindowModel } from "./holds.models.js";

// The client name is encrypted at rest, so the fixtures need a real key.
beforeAll(() => {
  process.env["ENCRYPTION_KEY"] =
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
});

const at = (iso: string): Date => new Date(iso);
/** The seeded flags: Pendiente (1) holds by WINDOW; En ruta, Entregado, Recolectado (3/4/5) OUT. */
const HOLDING = { out: [3, 4, 5] };
/** The order being built: Saturday 14:00 → Sunday 10:00, two hours of washing. */
const WINDOW: HoldWindowModel = {
  windowStart: at("2026-08-01T14:00:00Z"),
  windowEnd: at("2026-08-02T10:00:00Z"),
  turnaroundMinutes: 120,
  now: at("2026-07-30T12:00:00Z"),
};

/** A held order — booked (status 1), not out yet, with no actuals stamped. */
const order = (overrides: Partial<HeldLineModel["service"]> = {}): HeldLineModel["service"] => ({
  id: 42,
  serviceStatusId: 1,
  serviceStart: at("2026-08-01T10:00:00Z"),
  serviceEnd: at("2026-08-01T20:00:00Z"),
  pickupAt: at("2026-08-01T20:00:00Z"),
  deliveredAt: null,
  collectedAt: null,
  deliveryNameKms: encryptKms("María López"),
  ...overrides,
});

describe("classifyHold", () => {
  it("a booked order whose dates overlap this one's holds by OVERLAP", () => {
    expect(classifyHold(order(), HOLDING, WINDOW)).toEqual({ reason: "OVERLAP", overdue: false });
  });

  it("one that ends BEFORE this delivery holds only by its washing time", () => {
    // Back at 13:00, washed until 15:00 — this 14:00 delivery cannot take those units.
    const held = order({ serviceStart: at("2026-08-01T08:00:00Z"), serviceEnd: at("2026-08-01T13:00:00Z") });
    expect(classifyHold(held, HOLDING, WINDOW).reason).toBe("TURNAROUND_BEFORE");
    // Ending exactly at the delivery is still the washing that joins them, not an overlap.
    expect(classifyHold({ ...held, serviceEnd: WINDOW.windowStart }, HOLDING, WINDOW).reason).toBe(
      "TURNAROUND_BEFORE",
    );
  });

  it("one that starts AFTER this pickup holds by THIS order's washing time", () => {
    // This order's units come back at 10:00 and are washed until 12:00; the booking leaves at 11:00.
    const held = order({ serviceStart: at("2026-08-02T11:00:00Z"), serviceEnd: at("2026-08-02T18:00:00Z") });
    expect(classifyHold(held, HOLDING, WINDOW).reason).toBe("TURNAROUND_AFTER");
    expect(classifyHold({ ...held, serviceStart: WINDOW.windowEnd }, HOLDING, WINDOW).reason).toBe(
      "TURNAROUND_AFTER",
    );
  });

  it("an OUT order holds by WHERE its units are, read from the actuals — never its dates", () => {
    // Far-away start on purpose: an order already out can't "start after" this window, so its
    // reason is where the units are, never a date comparison.
    const out = order({ serviceStatusId: 4, serviceStart: at("2026-07-01T00:00:00Z") });
    expect(classifyHold({ ...out, serviceStatusId: 3 }, HOLDING, WINDOW)).toEqual({
      reason: "ON_ROUTE",
      overdue: false,
    });
    expect(
      classifyHold({ ...out, deliveredAt: at("2026-07-30T09:00:00Z"), pickupAt: at("2026-07-31T09:00:00Z") }, HOLDING, WINDOW),
    ).toEqual({ reason: "AT_CLIENT", overdue: false });
    expect(
      classifyHold({ ...out, serviceStatusId: 5, deliveredAt: at("2026-07-29T09:00:00Z"), collectedAt: at("2026-07-30T11:00:00Z") }, HOLDING, WINDOW),
    ).toEqual({ reason: "AWAITING_READY", overdue: false });
  });

  it("flags OVERDUE holds — a collection never marked, a 'Listo' never pressed", () => {
    const out = order({ serviceStatusId: 4, deliveredAt: at("2026-07-28T09:00:00Z") });
    // Pickup was due yesterday and nobody marked it collected.
    expect(classifyHold({ ...out, pickupAt: at("2026-07-29T09:00:00Z") }, HOLDING, WINDOW)).toEqual({
      reason: "AT_CLIENT",
      overdue: true,
    });
    // A delivered purchase-like row with no pickup can never be overdue on a pickup it lacks.
    expect(classifyHold({ ...out, pickupAt: null }, HOLDING, WINDOW).overdue).toBe(false);
    // Still on the way with the pickup already past: just as late — and, like the query, it then
    // holds every window, so the flag is what explains a hold reaching this far ahead.
    expect(
      classifyHold(
        { ...out, serviceStatusId: 3, deliveredAt: null, pickupAt: at("2026-07-29T09:00:00Z") },
        HOLDING,
        WINDOW,
      ),
    ).toEqual({ reason: "ON_ROUTE", overdue: true });
    // Collected at 08:00 with two hours of washing: ready at 10:00, "Listo" still not pressed at 12:00.
    expect(
      classifyHold({ ...out, serviceStatusId: 5, collectedAt: at("2026-07-30T08:00:00Z") }, HOLDING, WINDOW),
    ).toEqual({ reason: "AWAITING_READY", overdue: true });
  });
});

describe("collectStockHolds", () => {
  const line = (
    productId: number,
    variantId: number | null,
    quantity: number,
    service: HeldLineModel["service"] = order(),
  ): HeldLineModel => ({ productId, variantId, quantity, service });

  it("groups per POOL and per ORDER, naming the client, largest holder first", () => {
    const products = new Map([
      [3, { id: 3, sharedStock: false }],
      [9, { id: 9, sharedStock: true }],
    ]);
    const juan = order({ id: 7, deliveryNameKms: encryptKms("Juan Pérez") });
    const holds = collectStockHolds(
      [
        line(3, null, 5),
        line(3, null, 20, juan),
        // A shared pool: one order's two configurations are ONE hold on the product's pool.
        line(9, 91, 1),
        line(9, 92, 2),
        // A product the probe did not load keeps the line's own identity (like `sumByPool`).
        line(11, 111, 4),
      ],
      products,
      HOLDING,
      WINDOW,
    );

    expect(holds.get("3:")).toEqual([
      { orderId: 7, clientName: "Juan Pérez", quantity: 20, reason: "OVERLAP" },
      { orderId: 42, clientName: "María López", quantity: 5, reason: "OVERLAP" },
    ]);
    expect(holds.get("9:")).toEqual([
      { orderId: 42, clientName: "María López", quantity: 3, reason: "OVERLAP" },
    ]);
    expect(holds.get("11:111")).toEqual([
      { orderId: 42, clientName: "María López", quantity: 4, reason: "OVERLAP" },
    ]);
  });

  it("breaks quantity ties by order id, so the list never shuffles between probes", () => {
    const holds = collectStockHolds(
      [line(3, null, 5, order({ id: 50 })), line(3, null, 5, order({ id: 8 }))],
      new Map([[3, { id: 3, sharedStock: false }]]),
      HOLDING,
      WINDOW,
    );
    expect(holds.get("3:")?.map((hold) => hold.orderId)).toEqual([8, 50]);
  });

  it("marks an overdue hold, and only then", () => {
    const late = order({
      serviceStatusId: 4,
      deliveredAt: at("2026-07-28T09:00:00Z"),
      pickupAt: at("2026-07-29T09:00:00Z"),
    });
    const holds = collectStockHolds([line(3, null, 6, late)], new Map(), HOLDING, WINDOW);
    expect(holds.get("3:")).toEqual([
      { orderId: 42, clientName: "María López", quantity: 6, reason: "AT_CLIENT", overdue: true },
    ]);
  });
});

describe("projectStockHolds", () => {
  const holds = [{ orderId: 42, clientName: "María López", quantity: 5, reason: "OVERLAP" as const }];

  it("gives the ADMIN who holds the units and why", () => {
    expect(projectStockHolds({ role: RolesEnum.Admin }, holds)).toEqual({ holds });
  });

  it("tells anyone else NOTHING — never another client's name, nor that a booking exists", () => {
    expect(projectStockHolds({ role: RolesEnum.Client }, holds)).toEqual({});
    expect(projectStockHolds({ role: RolesEnum.Driver }, holds)).toEqual({});
  });

  it("omits the field when nothing is held", () => {
    expect(projectStockHolds({ role: RolesEnum.Admin }, [])).toEqual({});
    expect(projectStockHolds({ role: RolesEnum.Admin }, undefined)).toEqual({});
  });
});
