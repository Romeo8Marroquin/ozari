import type { CurrencyModel } from "@/models/common/currencyModel.js";
import type { CoordsModel } from "@helpers/geo.js";
import type {
  CatalogOptionModel,
  PaginationMeta,
  ZoneCatalogOptionModel,
} from "../products/products.models.js";
import type {
  OrderActionModel,
  PipelineProgressModel,
} from "./lifecycle/lifecycle.models.js";
import type { StockHoldModel } from "./holds/holds.models.js";
import type { DriverAvailabilityModel } from "./logistics/logistics.models.js";

/**
 * The two presentation views of the order list (the frontend's segmented control):
 * - `agenda` — every order that is still WORK: upcoming, en route, delivered-awaiting-pickup, and
 *   collected-awaiting-the-explicit-"listo" press. Soonest delivery first (the day-grouped agenda).
 * - `history` — finished (`readyAt` set) or cancelled orders, newest delivery first.
 */
export type OrderListViewModel = "agenda" | "history";

/**
 * The parsed `GET /orders` query — pagination + the view + an optional status filter. Produced by
 * `parseOrderListQuery` under the clamp-never-reject stance (same as products): bad pagination
 * falls back, an unknown view clamps to `agenda`, a bad status filter drops out.
 */
export interface OrderListQueryModel {
  page: number;
  pageSize: number;
  view: OrderListViewModel;
  /** Optional `service_status` id filter within the view; absent when not filtering. */
  statusId: number | undefined;
}

/** A lookup pair as projected on an order (id + display name). */
export interface OrderLookupModel {
  id: number;
  name: string;
}

/** The order's CURRENT status, carrying its chip tone token so the client renders the colour the
 *  admin configured (never a client-side id→colour map). `colorKey` is absent when unset. */
export interface OrderStatusRefModel extends OrderLookupModel {
  colorKey: string | undefined;
}

/**
 * An order as the AGENDA/HISTORY list renders it — deliberately lean: what the admin needs at a
 * glance (who, what kind of event, where it stands, when, how big, how much). The PII-heavier
 * snapshots (contact, address) and the money breakdown live on the detail response only.
 */
export interface OrderListItemResponseModel {
  id: number;
  /** Decrypted `delivery_name_kms` snapshot — the responsible person captured at order time. */
  clientName: string;
  /** True when the order belongs to a walk-in client registry rather than a platform user. */
  isRegistryClient: boolean;
  eventType: OrderLookupModel;
  status: OrderStatusRefModel;
  /** The MODE-AWARE next pipeline step (a purchase-only order never sees the rental-only ones), or
   *  absent when the order is finished/cancelled. Informational — what WOULD come next; whether the
   *  viewer may take it is `actions`. */
  nextStatus: OrderLookupModel | undefined;
  /** Where the order stands on its OWN (mode-aware) pipeline — the cards' progress rail. Absent when
   *  it sits outside the pipeline (cancelled, or on a status that no longer occupies a slot). */
  progress: PipelineProgressModel | undefined;
  /** Every move the REQUESTING actor may make right now (forward / backward / cancel), each already
   *  carrying its evidence + reason requirements. The client renders its buttons straight from this
   *  — no lifecycle rule is duplicated there, and a role can never see an action it may not take. */
  actions: OrderActionModel[];
  /**
   * Does the order RESERVE anything right now — rental units held by its current status, or sale
   * units not yet cancelled/delivered? Derived from the lifecycle flags, never stored.
   *
   * It exists so a client can state a consequence instead of hedging: deleting an order that holds
   * goods returns them, deleting one that finished or was cancelled changes no inventory at all
   * (those units went back when it reached that state). Both sentences are true only if the UI is
   * told which one applies.
   */
  holdsInventory: boolean;
  paymentStatus: OrderLookupModel;
  /** Is the money in? Derived from `paidAt`, never from a payment-status id — so a client can offer
   *  "record payment" from a fact rather than by comparing a lookup. */
  isPaid: boolean;
  /** The delivery PIN — the one delivery snapshot the lean list carries, so the agenda can offer
   *  navigation on the same rule as the detail. The address TEXT stays on the detail only. */
  deliveryCoords: CoordsModel | undefined;
  deliveryAt: Date;
  /** Absent = purchase-only order (no pickup event — Q-A, 2026-07-16). */
  pickupAt: Date | undefined;
  /** Tracking actuals — absent until the corresponding step is confirmed. */
  deliveredAt: Date | undefined;
  collectedAt: Date | undefined;
  /** The explicit final "listo" press that returned the units to the fleet. */
  readyAt: Date | undefined;
  cancelledAt: Date | undefined;
  /** The assigned driver (the admin is also a driver); absent while unassigned ("Sin asignar"). */
  assignee: { id: number; name: string } | undefined;
  /** True when this order is assigned to the requesting user — the agenda groups MINE vs the rest
   *  and only shows the per-order quick action on `isMine` rows (never on another worker's order). */
  isMine: boolean;
  /** Total units across the order's active lines. */
  itemCount: number;
  totalAmount: number;
  currency: CurrencyModel;
  /** True when the goods are back in the admin's hands to judge but the security deposit / damage
   *  settlement has not been recorded yet: the order carries a deposit or a replaceable rental line,
   *  was delivered, is not cancelled, and has no settlement. Derived, never stored — the agenda and
   *  history flag it so a deposit is never forgotten (EPIC-2-ORDERS §12). */
  depositSettlementPending: boolean;
}

/** One order line (an active `service_details` row) as the detail page renders it. */
export interface OrderLineResponseModel {
  id: number;
  productId: number;
  productName: string;
  /** The VARIATION ordered (absent for a product without variants) — line identity is
   *  (productId, variantId), so two colours of one product are two lines. */
  variantId?: number | undefined;
  /** The variation's label SNAPSHOT ("Rojo · Redondo"), re-derived on every order save — history
   *  reads it, never the live options. Absent without a variant. */
  variantLabel?: string | undefined;
  /** The line's photo (`lineImageUrl`): the product's primary image, else its first; absent when
   *  the product has none. Live, not a snapshot — it follows the catalog's current gallery. */
  imageUrl: string | undefined;
  /** The line's rent-vs-sale snapshot (how it was ordered, immune to later product edits). */
  isRental: boolean;
  quantity: number;
  unitaryPrice: number;
  parcialPrice: number;
  /** Per-unit refundable deposit snapshot (rental lines only; absent when the product asks none). */
  securityDeposit: number | undefined;
  /** Per-unit replacement value snapshot (rental lines only) — what a lost/broken unit is billed. */
  replacementPrice: number | undefined;
  /** Units recorded as lost/broken by the settlement (0 = none). */
  damagedQuantity: number;
  damageNote: string | undefined;
}

/** One lost/broken entry of a settlement — a line with `damagedQuantity > 0`, priced. */
export interface OrderDamageResponseModel {
  lineId: number;
  productName: string;
  /** The damaged line's variation (absent without one) and its label snapshot. */
  variantId?: number | undefined;
  variantLabel?: string | undefined;
  quantity: number;
  /** The line's replacement-price snapshot — never typed by the admin. */
  unitAmount: number;
  amount: number;
  note: string | undefined;
}

/**
 * What the admin decided after the pickup, with every derived figure (EPIC-2-ORDERS §12). The math
 * lives HERE so the detail page, the agenda and the PDF never re-derive it:
 * claims = retained + damages; the deposit covers what it can (`appliedFromDeposit`), the rest of it
 * goes back (`refundAmount`) and what it cannot cover is owed (`balanceDue`).
 */
export interface OrderDepositSettlementResponseModel {
  settledAt: Date;
  /** Kept from the deposit for partial damage; 0 = fully refunded. */
  retainedAmount: number;
  retainedReason: string | undefined;
  damages: OrderDamageResponseModel[];
  damagesTotal: number;
  claimsTotal: number;
  appliedFromDeposit: number;
  refundAmount: number;
  balanceDue: number;
}

/**
 * The order's security deposit (`OrderDetailResponseModel.securityDeposit`) — present only when the
 * order has something to settle: a rental line with a deposit, or one with a replacement value.
 */
export interface OrderSecurityDepositResponseModel {
  /** Σ rental lines' deposit snapshot × quantity — collected on top of the order, never part of its
   *  total. 0 when only replacement values exist. The NOMINAL deposit, whatever was collected. */
  total: number;
  /** The deposit the settlement counts (`heldDeposit`): `total` only when the collection is RECEIVED,
   *  0 while PENDING or WAIVED — every settlement figure is computed from THIS, never from `total`
   *  (only the retention ceiling reads `total`). */
  held: number;
  /** Was the deposit actually collected? Absent when `total` is 0 (nothing to collect). */
  collection: OrderDepositCollectionResponseModel | undefined;
  /** May a settlement be RECORDED (or changed) right now: delivered and not cancelled. Deleting an
   *  existing one is always possible. */
  canSettle: boolean;
  /** Absent until settled. */
  settlement: OrderDepositSettlementResponseModel | undefined;
}

/** One ad-hoc extra (an active `service_extras` row) — every money field may be absent. */
export interface OrderExtraResponseModel {
  id: number;
  name: string;
  description: string | undefined;
  quantity: number | undefined;
  unitaryPrice: number | undefined;
  parcialPrice: number | undefined;
}

/** One status transition from the append-only audit trail (`service_status_history`). */
export interface OrderStatusHistoryResponseModel {
  id: number;
  /** Absent on the creation row (there was no previous status). */
  from: OrderLookupModel | undefined;
  to: OrderLookupModel;
  /** Decrypted full name of the user who moved the order. */
  byUserName: string;
  at: Date;
}

/** Whether the deposit was collected: neither stamp = PENDING, `depositReceivedAt` = RECEIVED,
 *  `depositWaivedAt` = WAIVED (the deposit was not received — the reason says why). */
export type OrderDepositCollectionStatusModel = "PENDING" | "RECEIVED" | "WAIVED";

/** `OrderSecurityDepositResponseModel.collection` — the deposit's COLLECTION, beside its settlement. */
export interface OrderDepositCollectionResponseModel {
  status: OrderDepositCollectionStatusModel;
  /** When it was received / waived; absent while PENDING. */
  at: Date | undefined;
  /** WAIVED only — an internal note, never printed on a client document. */
  reason: string | undefined;
  /** May it be recorded / changed / cleared now: whenever the order is not cancelled — also after
   *  the damage report (its money is computed live, so it follows the collection). */
  canRecord: boolean;
}

/** `PUT /orders/:id/deposit-collection` (and `depositCollection` on the delivery advance). */
export interface DepositCollectionRequestModel {
  received: boolean;
  /** Required when `received` is false (why no deposit was taken); dropped when true. */
  reason: string | undefined;
}

/** What a deposit-history row records: the damage report (first settlement, a later correction, its
 *  undo) or the deposit's collection (received, waived, back to pending). */
export type OrderDepositEventKindModel =
  | "RECORDED"
  | "CORRECTED"
  | "UNDONE"
  | "RECEIVED"
  | "WAIVED"
  | "COLLECTION_CLEARED";

/**
 * One entry of the deposit's append-only trail (`service_deposit_history`) — shown beside the status
 * history so "daños reportados" / "depósito devuelto" appear in the order's timeline. The money is the
 * outcome AS RECORDED THEN (absent on `UNDONE`), so the entry stays true after later corrections.
 */
export interface OrderDepositHistoryEntryResponseModel {
  id: number;
  kind: OrderDepositEventKindModel;
  /** The waive reason on a WAIVED entry (internal, never printed); absent otherwise. */
  note: string | undefined;
  depositTotal: number | undefined;
  claimsTotal: number | undefined;
  refundAmount: number | undefined;
  balanceDue: number | undefined;
  /** Decrypted full name of the user who recorded it. */
  byUserName: string;
  at: Date;
}

/** One tracking photo, tagged with the step it documents. */
export interface OrderEvidenceResponseModel {
  id: number;
  statusId: number;
  url: string;
  at: Date;
}

/**
 * `GET /orders/:id` — everything the detail page needs on top of the list item: the decrypted
 * contact/address snapshots, the billed period, the money breakdown (delivery fee, deposit,
 * discount, payment), the lines/extras, and the status audit trail.
 */
export interface OrderDetailResponseModel extends OrderListItemResponseModel {
  /** The walk-in client registry this order belongs to — the IDENTITY, as opposed to the snapshot
   *  texts below. Absent on the (future) platform-user variant. The edit form needs it to reopen on
   *  the right client; the list projection deliberately doesn't carry it (nothing there uses it). */
  clientRegistryId: number | undefined;
  /** Decrypted snapshots captured at order time (never live registry/user data). */
  deliveryContact: string;
  deliveryAddress: string;
  /** The delivery's map pin, when one was set — what the driver's "open in maps" button uses.
   *  Absent is normal and never blocking: the button falls back to searching the address text. */
  deliveryCoords: CoordsModel | undefined;
  /** How to get in on arrival, as agreed for THIS order. Shown to whoever opens the order. */
  deliveryInstructions: string | undefined;
  description: string | undefined;
  comment: string | undefined;
  /** Fee actually charged for this delivery (admin-set, distance-based); absent = no fee. */
  deliveryAmount: number | undefined;
  /** Anticipo (partial deposit) recorded so far. */
  depositAmount: number | undefined;
  /** How the order is paid (Efectivo / Transferencia); absent until chosen. */
  paymentMethod: OrderLookupModel | undefined;
  /** The whole-order discount, already subtracted from `totalAmount`; absent = none. */
  discountAmount: number | undefined;
  /** Why it was granted — CLIENT-FACING: the documents print it under the discount row. */
  discountReason: string | undefined;
  paidAt: Date | undefined;
  cancelReason: string | undefined;
  /** The delivery→pickup window (the logistics period the rental occupies). */
  serviceStart: Date;
  serviceEnd: Date;
  /**
   * The days the rental lines were BILLED for — the admin's agreed figure when one was set, else the
   * window's own count (`computeBilledDays`). Absent on a purchase-only order (nothing is rented).
   * Never re-derive it from the window on a client: the two differ exactly when the admin agreed to
   * charge fewer (or more) days than the logistics window spans.
   */
  billedDays: number | undefined;
  /** The window's own day count — present with `billedDays`, so a screen can say when they differ. */
  windowDays: number | undefined;
  lines: OrderLineResponseModel[];
  extras: OrderExtraResponseModel[];
  /** The refundable deposit + damage settlement; absent when no line can carry either. */
  securityDeposit: OrderSecurityDepositResponseModel | undefined;
  statusHistory: OrderStatusHistoryResponseModel[];
  /** The deposit's trail, chronological — top-level (not inside `securityDeposit`) because an undone
   *  settlement on an order later edited out of qualifying still has history worth showing. */
  depositHistory: OrderDepositHistoryEntryResponseModel[];
  /** Tracking photos, each tagged with the step it documents (the detail page groups by `statusId`).
   *  Absent entries are normal: a rewound step drops its photos, and old evidence is purged by the
   *  retention policy — the step is still proven by its history row. */
  evidence: OrderEvidenceResponseModel[];
  createdAt: Date;
}

export interface OrderListResponseModel {
  orders: OrderListItemResponseModel[];
  pagination: PaginationMeta;
}

/** The `GET /orders/:id` payload envelope (mirrors products' `{ product: … }` convention). */
export interface OrderDetailEnvelopeModel {
  order: OrderDetailResponseModel;
}

/** An event type as the order form's select consumes it — the lead-time rides along. */
export interface EventTypeCatalogOptionModel extends CatalogOptionModel {
  minLeadHours: number;
}

/**
 * A staff member an order can be ASSIGNED to — the "deliverable" roles (**Admin + Driver** today;
 * the set widens as more delivering roles land, in ONE place: `ASSIGNABLE_ROLES`). The create form's
 * "Asignar a" select consumes these, defaulting to the creating admin. `role` (the role's display
 * name) rides along so the picker can disambiguate people and future UIs can group by role.
 */
export interface AssignableUserModel {
  id: number;
  name: string;
  role: string;
}

/**
 * A lifecycle status as the catalog publishes it — the seeded lookup PLUS its declared behavior, so
 * the client can render tones, order the filter chips like the real pipeline, and know what a step
 * will demand before offering it. Evidence counts are RESOLVED (per-status override already merged
 * with the global preference), so no consumer needs the globals. Pipeline steps carry `sortOrder`;
 * disruptive off-ramps (Cancelado) leave it absent.
 */
export interface OrderStatusCatalogOptionModel extends CatalogOptionModel {
  sortOrder: number | undefined;
  isInitial: boolean;
  isDisruptive: boolean;
  /** `NONE` | `WINDOW` | `OUT` — how a rental line in this status affects the fleet. */
  inventoryHold: string;
  requiresEvidence: boolean;
  minEvidence: number;
  maxEvidence: number;
  /** `ALL` | `RENTAL` | `SALE` — which order modes walk this step. */
  appliesTo: string;
  /** `DELIVERY` | `COLLECTION` — the actual this step stamps; absent when it tracks none. */
  tracksEvent: string | undefined;
  colorKey: string | undefined;
}

/**
 * The reference data the orders section needs (`GET /orders/catalog`): every ACTIVE row of the
 * seeded lookups — event types (with their client lead-times), the status vocabularies for
 * filters/chips, and the contact types + zones the client-registry form consumes.
 */
export interface OrderCatalogResponseModel {
  eventTypes: EventTypeCatalogOptionModel[];
  /** The lifecycle statuses, pipeline order first then the off-ramps, each with its flags. */
  serviceStatuses: OrderStatusCatalogOptionModel[];
  paymentStatuses: CatalogOptionModel[];
  /** How an order is paid — Efectivo / Transferencia (owner 2026-07-23; card door open). */
  paymentMethods: CatalogOptionModel[];
  contactTypes: CatalogOptionModel[];
  /** Each zone carries its default `deliveryFee` (the order form's fee suggestion). */
  zones: ZoneCatalogOptionModel[];
  /** The staff the order can be assigned to (deliverable roles) — the "Asignar a" select options. */
  assignableUsers: AssignableUserModel[];
}

/** One requested order line — the server derives EVERYTHING else (rent-vs-sale, prices) from the
 *  product row at creation time; a client-sent price is never trusted. */
export interface CreateOrderLineRequestModel {
  productId: number;
  /** REQUIRED (an active variant of that product) when the product has active variants; forbidden
   *  (absent/null) when it has none. Line identity = (productId, variantId). */
  variantId: number | null;
  quantity: number;
}

/**
 * `POST /orders` — the admin's order-on-behalf creation (the WhatsApp/phone flow). Identity is a
 * **client registry** (walk-in client) — the ONLY variant mounted today. The platform-user variant
 * (`userId` instead of `clientRegistryId`, for the admin creating on behalf of a registered
 * client, and later the client's own self-service flow) is a DOCUMENTED DOOR: it reuses this exact
 * shape + machinery and only widens the identity validation — never a second endpoint.
 *
 * The delivery snapshot fields (`deliveryName`/`deliveryContact`/`deliveryAddress`) arrive as
 * TEXT: the form prefills them from the chosen registry (or the admin types a one-off venue —
 * parties rarely happen at the client's home address), and the order records what was actually
 * agreed (the snapshot doctrine). Dates are parsed to `Date` by the validator.
 */
export interface CreateOrderRequestModel {
  clientRegistryId: number;
  eventTypeId: number;
  deliveryAt: Date;
  /** Required when the order carries ANY rental line; forbidden for a purchase-only order (Q-A). */
  pickupAt: Date | undefined;
  deliveryName: string;
  deliveryContact: string;
  deliveryAddress: string;
  /** The OPTIONAL map pin for this delivery, snapshotted like the text beside it (editing the
   *  registry address later must never move a past order). Absent = navigate by the text. */
  deliveryCoords: CoordsModel | undefined;
  /** How to get IN once there — prefilled from the chosen address, freely editable per order
   *  (a venue's gate instructions are often specific to THIS event). */
  deliveryInstructions: string | undefined;
  description: string | undefined;
  comment: string | undefined;
  /** Delivery fee actually charged — admin-set, distance-based (free inside Hacienda Real). */
  deliveryAmount: number | undefined;
  /** Anticipo (partial deposit) taken at creation, when any. */
  depositAmount: number | undefined;
  /**
   * The days the rental lines are billed for, when the admin AGREED a figure other than the window's
   * (a pickup delayed for the business's own convenience is not more rental). Only with a pickup;
   * absent = the window's own count. Applies to per-day (Día) products only, like the window did.
   */
  billedDays: number | undefined;
  /** A whole-order discount, subtracted from lines + delivery; may never exceed them. */
  discountAmount: number | undefined;
  /** Why — printed on the client's documents. Only with a discount. */
  discountReason: string | undefined;
  /**
   * The staff member the order is assigned to (an active Admin/Driver) — **required** (Q-D2, owner
   * decision 2026-07-30). The column is nullable and the API used to default it to the creating
   * admin, which made "unassigned" a state that could not happen but was still modelled. Since the
   * logistics pad is a rule about a DRIVER's day, every event needs an owner: requiring it at the
   * validator deletes the ambiguity instead of modelling it.
   */
  assignedUserId: number;
  lines: CreateOrderLineRequestModel[];
}

/** One lost/broken entry in a settlement request — the price is NEVER sent (the line's snapshot). */
export interface SettleOrderDamageRequestModel {
  lineId: number;
  quantity: number;
  note: string | undefined;
}

/**
 * `PUT /orders/:id/settlement` — the settlement's FINAL state (declarative, like every write here):
 * a line absent from `damages` has no damage. `retainedReason` is required exactly when something
 * is retained, and stripped when nothing is.
 */
export interface SettleOrderRequestModel {
  retainedAmount: number;
  retainedReason: string | undefined;
  damages: SettleOrderDamageRequestModel[];
}

/** One line the requested window cannot satisfy — the 409 payload the form renders (EPIC-2 §8). */
export interface OrderStockConflictItemModel {
  productId: number;
  productName: string;
  /** The conflicting line's variation (absent without one) — the form maps the conflict by
   *  (productId, variantId). A retired/vanished variant conflicts with `available: 0`. */
  variantId?: number;
  variantLabel?: string;
  requested: number;
  /** Units actually takeable for the requested window (rentals) or remaining stock (sales). */
  available: number;
}

/**
 * `POST /orders/availability` — the ADMIN's live per-window availability probe (EPIC-2 §10.C/§11.B):
 * the order form calls it when the delivery/pickup window is set so the product picker can annotate
 * each product's takeable amount and reconcile already-picked lines. Admin gets EXACT counts (they
 * run the business — see §11.A); a future CLIENT tier returns only a capped orderable amount.
 */
export interface OrderAvailabilityRequestModel {
  deliveryAt: Date;
  /** Absent = no rental window yet — rentals return `null` (unknown until a pickup is set). */
  pickupAt: Date | undefined;
  productIds: number[];
  /** The driver the order would be assigned to. Absent ⇒ the `driver` block is omitted entirely —
   *  the form simply has nothing to say yet, and nagging about a field the admin has not reached
   *  is worse than silence (EPIC-2-DRIVER-AVAILABILITY §4.4). */
  assignedUserId: number | undefined;
  /** The order being EDITED, excluded from the driver check: it already holds its own two events
   *  and would otherwise always report a conflict with itself. */
  excludeOrderId: number | undefined;
}

/** One product's availability for the requested window. */
export interface ProductAvailabilityModel {
  productId: number;
  /** Rentals: fleet minus what's held in the window; sales: current stock. `null` = a rental with
   *  no pickup window yet (can't be computed until a pickup is chosen). For a product WITH
   *  variants: the sum over `variants` (`null` under the same rule). */
  available: number | null;
  /** Present only for a product with variants: true = its variants SHARE one pool (each reports
   *  it, and `available` is that pool, not a sum) — the form caps the SUM of its lines. */
  sharedStock?: boolean;
  /** Per ACTIVE variant, same rules — present only for a product with variants. A variant's own
   *  pool carries its own `holds`; a SHARED pool's holds sit on the product instead. */
  variants?: { variantId: number; available: number | null; holds?: StockHoldModel[] }[];
  /**
   * **Admin tier** — WHO holds this product's pool against the window and WHY (`projectStockHolds`):
   * the explanation of the gap between the fleet and `available`, read from the very rows the count
   * subtracts. Present for a rental with a window whose pool is the product's own (no variants, or
   * `sharedStock`), and only when something is held.
   */
  holds?: StockHoldModel[];
}

export interface OrderAvailabilityResponseModel {
  availability: ProductAvailabilityModel[];
  /**
   * Whether the assigned DRIVER can actually be there — a different question from "do we have the
   * units", answered on the same keystroke because the form needs both. Absent when no
   * `assignedUserId` was sent. Always shaped by `projectDriverAvailability`, never inline.
   */
  driver?: DriverAvailabilityModel;
}
