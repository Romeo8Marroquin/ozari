import {
  ORDER_ADDRESS_MIN_LENGTH,
  ORDER_DISCOUNT_REASON_MAX_LENGTH,
  ORDER_LONGTEXT_MAX_LENGTH,
  ORDER_MAX_BILLED_DAYS,
  ORDER_MAX_LINES,
  ORDER_TEXT_MAX_LENGTH,
  ORDER_TEXT_MIN_LENGTH,
  PRODUCT_MAX_AMOUNT,
  PRODUCT_MAX_QUANTITY,
} from '@constants/Regex';
import getZodRequiredPatterns from '@utils/getZodRequiredPatterns';
import { t } from 'i18next';
import type { ResolverResult } from 'react-hook-form';
import { z } from 'zod';
import type { Product } from '../products/product.types';
import { hasVariants, stockKey, variantFor } from '../products/productVariations';
import type { DriverAvailability, DriverConflict, ProductAvailability } from './order.types';

const KEY = 'modules.panel.orders.create.errors';

/** Parses a MONEY text input: `''` = absent; else a non-negative number within the ceiling; `null`
 *  when present-but-invalid (the schema turns `null` into a field error). Mirrors the product form. */
export const parseMoney = (value: string): number | undefined | null => {
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > PRODUCT_MAX_AMOUNT) return null;
  return parsed;
};

/** Parses a per-line QUANTITY: a required integer within `[1, PRODUCT_MAX_QUANTITY]`. */
export const parseLineQuantity = (value: string): number | null => {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > PRODUCT_MAX_QUANTITY) return null;
  return parsed;
};

/** Parses the AGREED billed days: `''` = absent (the window's own count applies); else a whole number
 *  within `[1, ORDER_MAX_BILLED_DAYS]`; `null` when present-but-invalid. Mirrors the API validator. */
export const parseBilledDays = (value: string): number | undefined | null => {
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > ORDER_MAX_BILLED_DAYS) return null;
  return parsed;
};

/** A datetime-local input value ('2026-08-01T14:00') → a Date, or `null` when unparseable/empty. */
export const parseDateTime = (value: string): Date | null => {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

/**
 * Grace absorbed when checking the delivery isn't in the PAST: the picker is minute-granular and the
 * admin needs a moment to finish + submit, so a delivery chosen as "now" and saved seconds later
 * still passes. Mirrors the backend validator's `DELIVERY_PAST_GRACE_MS`.
 */
export const DELIVERY_PAST_GRACE_MS = 2 * 60 * 1000;

/**
 * The current local instant as a `datetime-local` value ('YYYY-MM-DDTHH:mm') — the delivery picker's
 * `min`, so the native calendar itself won't offer a past date (the schema + backend still guard it).
 */
export function nowDateTimeLocal(): string {
  const now = new Date(Date.now());
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

const moneyField = (invalidMessage: string) =>
  z.string().refine((value) => parseMoney(value) !== null, invalidMessage);

const requiredText = (min: number, max: number, requiredMessage: string, invalidMessage: string) =>
  z
    .string()
    .trim()
    .nonempty(requiredMessage)
    .refine((value) => value.length >= min && value.length <= max, invalidMessage);

/**
 * Mirrors the backend create-order validator (`ozari-api/.../orders.validator.ts`): both sides must
 * accept/reject the same values — the backend is the security boundary, this is the UX mirror.
 * `isRental` rides on each line (set by the product picker from the catalog) so the pickup rule is
 * self-contained: a pickup is required exactly when the order carries a rental line, and forbidden
 * otherwise (Q-A). The admin has NO lead-time restriction (unlike a future client flow) — only the
 * pickup-after-delivery ordering. Numeric text inputs (quantity, money) stay strings and are parsed
 * here + on submit; selects hold numeric ids directly.
 */
const baseCreateOrderSchema = z.object({
  clientRegistryId: z.number({ error: t(`${KEY}.requiredClient`) }),
  eventTypeId: z.number({ error: t(`${KEY}.requiredEventType`) }),
  deliveryAt: z
    .string()
    .trim()
    .nonempty(t(`${KEY}.requiredDeliveryAt`))
    .refine((value) => parseDateTime(value) !== null, t(`${KEY}.invalidDeliveryAt`))
    // Not in the past (mirrors the backend). Skipped when unparseable — the refine above owns that.
    .refine((value) => {
      const parsed = parseDateTime(value);
      return parsed === null || parsed.getTime() >= Date.now() - DELIVERY_PAST_GRACE_MS;
    }, t(`${KEY}.deliveryInPast`)),
  // Non-optional strings defaulting to '' (never undefined — the form always registers them): the
  // presence/ordering rule lives in the superRefine, which reads '' as "absent". Keeping these
  // non-optional means the watched values are plain strings, so the UI never optional-chains them.
  pickupAt: z.string(),
  deliveryName: requiredText(
    ORDER_TEXT_MIN_LENGTH,
    ORDER_TEXT_MAX_LENGTH,
    t(`${KEY}.requiredDeliveryName`),
    t(`${KEY}.invalidDeliveryName`),
  ),
  deliveryContact: requiredText(
    ORDER_TEXT_MIN_LENGTH,
    ORDER_TEXT_MAX_LENGTH,
    t(`${KEY}.requiredDeliveryContact`),
    t(`${KEY}.invalidDeliveryContact`),
  ),
  // FORM-ONLY (never sent): the delivery contact's channel drives the leading icon + keyboard, and
  // the delivery zone drives the fee SUGGESTION. Both default from the chosen client but are freely
  // editable; the snapshot the API stores is the contact TEXT + the (editable) delivery fee.
  deliveryContactTypeId: z.number().nullable(),
  deliveryZoneId: z.number().nullable(),
  // The OPTIONAL map pin beside the address. `nullable`, never required, and validated only for
  // SHAPE — the picker can't produce an off-globe pair, and the API re-checks anyway.
  deliveryCoords: z.object({ lat: z.number(), lng: z.number() }).nullable(),
  // How to get IN on arrival. Prefilled from the chosen client address, then owned by the order —
  // a venue's gate instructions are often specific to THIS event ("entrada de servicio, atrás").
  deliveryInstructions: z
    .string()
    .trim()
    .max(ORDER_LONGTEXT_MAX_LENGTH, t(`${KEY}.invalidDeliveryInstructions`)),
  deliveryAddress: requiredText(
    ORDER_ADDRESS_MIN_LENGTH,
    ORDER_LONGTEXT_MAX_LENGTH,
    t(`${KEY}.requiredDeliveryAddress`),
    t(`${KEY}.invalidDeliveryAddress`),
  ),
  description: z
    .string()
    .refine((v) => v.trim().length <= ORDER_LONGTEXT_MAX_LENGTH, t(`${KEY}.invalidDescription`)),
  comment: z
    .string()
    .refine((v) => v.trim().length <= ORDER_LONGTEXT_MAX_LENGTH, t(`${KEY}.invalidComment`)),
  deliveryAmount: moneyField(t(`${KEY}.invalidDeliveryAmount`)),
  depositAmount: moneyField(t(`${KEY}.invalidDepositAmount`)),
  // The days the rental lines are BILLED for. Filled from the dates (or from the admin's own default
  // — `/account/preferences`) and freely editable: a pickup delayed for the business's convenience is
  // not more rental. `''` = the window's own count. Only sent when something is rented.
  billedDays: z.string().refine((value) => parseBilledDays(value) !== null, t(`${KEY}.invalidBilledDays`)),
  // A whole-order DISCOUNT (an amount — the % helper beside it only converts) and why. Whether it
  // fits under the order's total needs the catalog's prices, so that ceiling lives in the resolver
  // (`appendDiscountCeilingError`), like the API's own post-pricing check. The reason is client-facing
  // (it prints under the discount row) and is only sent beside a discount.
  discountAmount: moneyField(t(`${KEY}.invalidDiscountAmount`)),
  discountReason: z
    .string()
    .refine(
      (value) => value.trim().length <= ORDER_DISCOUNT_REASON_MAX_LENGTH && !/[\r\n]/.test(value),
      t(`${KEY}.invalidDiscountReason`),
    ),
  // NOTE — no `paymentMethodId` (owner decision 2026-08-05). It records how the order was actually
  // PAID, which has not happened while this form is open; it is collected once, by "Registrar pago".
  // Who the order is assigned to — REQUIRED, exactly like the backend validator (Q-D2, owner
  // decision 2026-07-30: "unassigned" is deleted rather than modelled, because the logistics pad is
  // a rule about a DRIVER's day). The select defaults to the creating admin, so the form never
  // produces an unassigned order. The options are the catalog's `assignableUsers`.
  assignedUserId: z.number({ error: t(`${KEY}.requiredAssignee`) }),
  lines: z
    .array(
      z.object({
        productId: z.number({ error: t(`${KEY}.requiredLineProduct`) }),
        // The VARIATION the line takes (`null` = none chosen / the product has none). Required
        // exactly when the product has variations — the resolver checks it against the catalog
        // (`requiredLineVariant`), because the schema alone cannot see the product.
        variantId: z.number().nullable(),
        // FORM-ONLY (never sent): the per-option value picks while the combination is incomplete,
        // one entry per option in option order. Once complete they resolve to `variantId`.
        pickedValues: z.array(z.number().nullable()),
        quantity: z
          .string()
          .refine((value) => parseLineQuantity(value) !== null, t(`${KEY}.invalidLineQuantity`)),
        // Set by the product picker from the catalog; drives the pickup rule, dropped on submit.
        isRental: z.boolean(),
      }),
    )
    .min(1, t(`${KEY}.requiredLines`))
    .max(ORDER_MAX_LINES, t(`${KEY}.tooManyLines`)),
});

/**
 * The EDIT schema — identical except that the delivery date is free (owner decision, 2026-07-29).
 * "Not in the past" is a rule about SCHEDULING something new; an order being corrected already
 * happened, or is being moved for a reason the admin knows and the form doesn't. The pickup rule is
 * untouched, so a rental's collection still has to come after its delivery whatever the date.
 * The backend's update validator drops the same guard — the two mirrors stay in step.
 */
const baseUpdateOrderSchema = baseCreateOrderSchema.extend({
  deliveryAt: z
    .string()
    .trim()
    .nonempty(t(`${KEY}.requiredDeliveryAt`))
    .refine((value) => parseDateTime(value) !== null, t(`${KEY}.invalidDeliveryAt`)),
});

/** The cross-field rules both schemas share (duplicate lines, pickup coherence). */
const orderCrossFieldRules = (
  data: z.infer<typeof baseCreateOrderSchema>,
  ctx: z.RefinementCtx,
): void => {
  // No duplicate LINES in one order (mirrors the backend; the picker already hides picked ones). A
  // line's identity is the (product, variation) PAIR — the same tablecloth in two colours is two
  // lines, the same colour twice is a duplicate.
  const seen = new Set<string>();
  data.lines.forEach((line, index) => {
    const key = stockKey(line.productId, line.variantId);
    if (seen.has(key)) {
      ctx.addIssue({ code: 'custom', path: ['lines', index, 'productId'], message: t(`${KEY}.duplicateLineProduct`) });
    }
    seen.add(key);
  });

  // Pickup coherence (Q-A): required + after delivery when any rental line exists; forbidden else.
  const anyRental = data.lines.some((line) => line.isRental);
  const pickup = data.pickupAt.trim();
  if (anyRental) {
    const pickupDate = parseDateTime(pickup);
    if (pickup === '') {
      ctx.addIssue({ code: 'custom', path: ['pickupAt'], message: t(`${KEY}.requiredPickupAt`) });
    } else if (pickupDate === null) {
      ctx.addIssue({ code: 'custom', path: ['pickupAt'], message: t(`${KEY}.invalidPickupAt`) });
    } else {
      const deliveryDate = parseDateTime(data.deliveryAt);
      if (deliveryDate && pickupDate.getTime() <= deliveryDate.getTime()) {
        ctx.addIssue({ code: 'custom', path: ['pickupAt'], message: t(`${KEY}.pickupBeforeDelivery`) });
      }
    }
  }
  // A purchase-only order carries no pickup — the UI hides the field, so a value here is stale.
};

export const createOrderSchema = baseCreateOrderSchema.superRefine(orderCrossFieldRules);
export const updateOrderSchema = baseUpdateOrderSchema.superRefine(orderCrossFieldRules);

export type CreateOrderFormType = z.infer<typeof createOrderSchema>;

export const createOrderDefaultValues: CreateOrderFormType = {
  clientRegistryId: null as unknown as number, // null = the client select opens on its placeholder
  eventTypeId: null as unknown as number,
  deliveryAt: '',
  pickupAt: '',
  deliveryName: '',
  deliveryContact: '',
  deliveryContactTypeId: null,
  deliveryZoneId: null,
  deliveryAddress: '',
  // `null`, not `undefined`: RHF's `setValue`/`reset` IGNORE `undefined` and fall back to the
  // default, so the empty-selection sentinel is null end to end (the products-form lesson).
  deliveryCoords: null,
  deliveryInstructions: '',
  description: '',
  comment: '',
  deliveryAmount: '',
  depositAmount: '',
  billedDays: '',
  discountAmount: '',
  discountReason: '',
  // null = unset; the form overrides it with the current admin's id (from the token) on mount.
  assignedUserId: null as unknown as number,
  lines: [],
};

/** The `POST /orders` body — ISO dates, numbers where the API wants numbers, absent fields omitted. */
export interface CreateOrderBody {
  clientRegistryId: number;
  eventTypeId: number;
  deliveryAt: string;
  pickupAt?: string;
  deliveryName: string;
  deliveryContact: string;
  deliveryAddress: string;
  deliveryCoords?: { lat: number; lng: number };
  deliveryInstructions?: string;
  description?: string;
  comment?: string;
  deliveryAmount?: number;
  depositAmount?: number;
  /** The agreed billed days — only with a `pickupAt` (absent = the window's own count). */
  billedDays?: number;
  discountAmount?: number;
  /** Only beside a discount. */
  discountReason?: string;
  assignedUserId: number;
  /** `variantId` only on a line of a product with variations (omitted otherwise). */
  lines: { productId: number; variantId?: number; quantity: number }[];
}

/** Maps the validated form values to the API body (money truncated to cents, like the backend). */
export function toCreateOrderBody(data: CreateOrderFormType): CreateOrderBody {
  const money = (value: string): number | undefined => {
    const parsed = parseMoney(value);
    return parsed === undefined || parsed === null ? undefined : Math.trunc(parsed * 100) / 100;
  };
  const anyRental = data.lines.some((line) => line.isRental);
  const description = data.description.trim();
  const comment = data.comment.trim();
  /* v8 ignore next -- parseDateTime is guaranteed non-null by the schema; the `?? new Date()` documents that */
  const deliveryAt = (parseDateTime(data.deliveryAt) ?? new Date()).toISOString();
  const pickup = anyRental ? parseDateTime(data.pickupAt) : null;
  // A figure only means something beside a pickup (the API refuses one on a purchase-only order).
  const billedDays = pickup ? parseBilledDays(data.billedDays) : undefined;
  // Zero is "no discount" — and a reason without one is simply dropped, never sent: the field it
  // explains is gone, and the API would refuse the pair.
  const discount = money(data.discountAmount);
  const discountReason = data.discountReason.trim();
  return {
    clientRegistryId: data.clientRegistryId,
    eventTypeId: data.eventTypeId,
    deliveryAt,
    ...(pickup && { pickupAt: pickup.toISOString() }),
    deliveryName: data.deliveryName.trim(),
    deliveryContact: data.deliveryContact.trim(),
    deliveryAddress: data.deliveryAddress.trim(),
    // Omitted entirely when there is no pin — the API treats absent and null alike, and sending
    // `null` for the overwhelmingly common case would only make the payload noisier.
    ...(data.deliveryCoords && { deliveryCoords: data.deliveryCoords }),
    ...(data.deliveryInstructions.trim() !== '' && {
      deliveryInstructions: data.deliveryInstructions.trim(),
    }),
    ...(description && { description }),
    ...(comment && { comment }),
    ...(money(data.deliveryAmount) !== undefined && { deliveryAmount: money(data.deliveryAmount) }),
    ...(money(data.depositAmount) !== undefined && { depositAmount: money(data.depositAmount) }),
    ...(billedDays != null && { billedDays }),
    ...(discount !== undefined &&
      discount > 0 && {
        discountAmount: discount,
        ...(discountReason !== '' && { discountReason }),
      }),
    assignedUserId: data.assignedUserId,
    lines: data.lines.map((line) => ({
      productId: line.productId,
      ...(line.variantId != null && { variantId: line.variantId }),
      /* v8 ignore next -- parseLineQuantity is guaranteed non-null by the schema */
      quantity: parseLineQuantity(line.quantity) ?? 1,
    })),
  };
}

/** An ISO instant → the `datetime-local` value ('YYYY-MM-DDTHH:mm') the pickers hold, in LOCAL time
 *  (the field has no timezone, and the order was scheduled in the business's own clock). */
export function toDateTimeLocal(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * An existing order → the form's values, for the EDIT page. The mirror of {@link toCreateOrderBody}:
 * every field the form owns is restored, so saving without touching anything sends exactly what is
 * already stored.
 *
 * Two fields are deliberately NOT restored — `deliveryContactTypeId` and `deliveryZoneId`. They are
 * form AIDS (they pick the contact icon/keyboard and suggest a delivery fee), never part of the
 * order: what an order records is the snapshot TEXT that was agreed. Reopening on the generic icon
 * with no zone pre-selected is honest; guessing them from the registry would silently rewrite the
 * agreed fee the moment a zone was chosen.
 */
export function orderToFormValues(order: {
  clientRegistryId?: number;
  eventType: { id: number };
  deliveryAt: string;
  pickupAt?: string;
  clientName: string;
  deliveryContact: string;
  deliveryAddress: string;
  deliveryCoords?: { lat: number; lng: number };
  deliveryInstructions?: string;
  description?: string;
  comment?: string;
  deliveryAmount?: number;
  depositAmount?: number;
  billedDays?: number;
  discountAmount?: number;
  discountReason?: string;
  paymentMethod?: { id: number };
  assignee?: { id: number };
  lines: { productId: number; variantId?: number; quantity: number; isRental: boolean }[];
}): CreateOrderFormType {
  return {
    ...createOrderDefaultValues,
    clientRegistryId: order.clientRegistryId as unknown as number,
    eventTypeId: order.eventType.id,
    deliveryAt: toDateTimeLocal(order.deliveryAt),
    pickupAt: order.pickupAt ? toDateTimeLocal(order.pickupAt) : '',
    deliveryName: order.clientName,
    deliveryContact: order.deliveryContact,
    deliveryAddress: order.deliveryAddress,
    // The snapshot the order was saved with — an edit reopens on ITS pin, not on the registry's
    // (which may have moved since), exactly like every other snapshot field here.
    deliveryCoords: order.deliveryCoords ?? null,
    deliveryInstructions: order.deliveryInstructions ?? '',
    description: order.description ?? '',
    comment: order.comment ?? '',
    deliveryAmount: order.deliveryAmount != null ? String(order.deliveryAmount) : '',
    depositAmount: order.depositAmount != null ? String(order.depositAmount) : '',
    // The days the order was BILLED for (the API resolves an un-agreed one to the window's count),
    // so an untouched save re-sends the figure the client was quoted.
    billedDays: order.billedDays != null ? String(order.billedDays) : '',
    discountAmount: order.discountAmount != null ? String(order.discountAmount) : '',
    discountReason: order.discountReason ?? '',
    assignedUserId: order.assignee?.id as unknown as number,
    lines: order.lines.map((line) => ({
      productId: line.productId,
      variantId: line.variantId ?? null,
      pickedValues: [],
      quantity: String(line.quantity),
      isRental: line.isRental,
    })),
  };
}

export const createOrderRequiredPatterns = getZodRequiredPatterns(baseCreateOrderSchema);

const RECONCILE_TOAST_BASE_MS = 6000;
const RECONCILE_TOAST_STEP_MS = 1600;
const RECONCILE_TOAST_MAX_MS = 15000;
/** The availability-reconciliation toast lists each changed product on its own line, so it lingers
 *  longer the more it carries — a generous base plus a step per row, capped so it never overstays. */
export const reconcileToastDuration = (changeCount: number): number =>
  Math.min(RECONCILE_TOAST_BASE_MS + changeCount * RECONCILE_TOAST_STEP_MS, RECONCILE_TOAST_MAX_MS);

/**
 * The probe's answer as ONE map keyed by `stockKey(productId, variantId)`: each product's own amount
 * (for a product with variations, their sum) AND each variation's — so a line looks up exactly the
 * pair it holds.
 */
export function availabilityMapFrom(list: ProductAvailability[]): Map<string, number | null> {
  const map = new Map<string, number | null>();
  list.forEach((item) => {
    map.set(stockKey(item.productId), item.available);
    (item.variants ?? []).forEach((variant) =>
      map.set(stockKey(item.productId, variant.variantId), variant.available),
    );
  });
  return map;
}

/**
 * Resolves how many of a product — or of ONE of its variations — the admin may still pick: the
 * fetched per-WINDOW amount when it's known (`POST /orders/availability`, keyed by the pair), else
 * the current stock/fleet count (the pre-window baseline, so the cap exists even before dates are
 * set): the variation's own `available` when the line names one, else the product's. `undefined` =
 * unknown (not in the probe and no baseline, or a rental with no pickup yet) → left to the server.
 */
export function takeableFor(
  productId: number,
  variantId: number | null | undefined,
  windowAvailability: Map<string, number | null>,
  products: Map<number, Pick<Product, 'available' | 'variants'>>,
): number | undefined {
  const windowValue = windowAvailability.get(stockKey(productId, variantId));
  if (windowValue != null) return windowValue;
  const product = products.get(productId);
  if (variantId != null) return product ? variantFor(product, variantId)?.available : undefined;
  return product?.available;
}

/**
 * Layers the VARIATION rules the schema cannot see (it does not know the catalog), mirroring the
 * API's 400s: a line whose product has variations must name one (`required` — `variantRequired`),
 * and the one it names must still be OFFERED (`invalid` — `invalidLineVariant`: an edited order
 * whose variation was retired since). A product without variations never carries one (the form
 * clears it), and a line already erroring on its product is left alone. Pure, like its siblings.
 */
export function appendLineVariantErrors(
  values: CreateOrderFormType,
  result: ResolverResult<CreateOrderFormType>,
  products: Map<number, Pick<Product, 'variants'>>,
  messages: { required: string; invalid: string },
): ResolverResult<CreateOrderFormType> {
  const baseLines = result.errors.lines as unknown as
    | ({ productId?: unknown; variantId?: unknown } | undefined)[]
    | undefined;
  const extra = new Map<number, string>();
  values.lines.forEach((line, index) => {
    if (line.productId == null || baseLines?.[index]?.productId) return;
    const product = products.get(line.productId);
    if (!product || !hasVariants(product)) return;
    if (line.variantId == null) extra.set(index, messages.required);
    else if (!variantFor(product, line.variantId)) extra.set(index, messages.invalid);
  });
  if (extra.size === 0) return result;
  const lines: ({ variantId?: unknown } | undefined)[] = [];
  values.lines.forEach((_, index) => {
    const own = baseLines?.[index];
    const message = extra.get(index);
    if (own || message) {
      lines[index] = {
        ...(own ?? {}),
        ...(message ? { variantId: { type: 'variant', message } } : {}),
      };
    }
  });
  return {
    values: {},
    errors: { ...result.errors, lines },
  } as ResolverResult<CreateOrderFormType>;
}

/**
 * Layers the discount CEILING the schema cannot see: a discount may bring the order to zero, never
 * below — mirroring the API's post-pricing `400 discountExceedsTotal`. `gross` is the live estimate of
 * lines + delivery (the caller prices it from the catalog). A schema error already on the field is
 * kept. Pure, like its siblings; `message` receives the ceiling so the copy can quote it.
 */
export function appendDiscountCeilingError(
  values: CreateOrderFormType,
  result: ResolverResult<CreateOrderFormType>,
  gross: number,
  message: (maxDiscount: number) => string,
): ResolverResult<CreateOrderFormType> {
  if ((result.errors as Record<string, unknown>)['discountAmount']) return result;
  const discount = parseMoney(values.discountAmount);
  if (discount == null || discount <= gross) return result;
  return {
    values: {},
    errors: {
      ...result.errors,
      discountAmount: { type: 'discountCeiling', message: message(gross) },
    },
  } as ResolverResult<CreateOrderFormType>;
}

// ── The logistics pad (driver availability) ──────────────────────────────────────────────────────

/** The i18n leaf a gap of `minutes` reads as — whole hours say "1 hora", anything else stays in
 *  minutes. Returned as `{ key, count }` so the caller interpolates with its own `t` (and the
 *  contract checker sees a real plural key). NEVER hardcode "1 hora": the admin can change it. */
export function gapLabelKey(minutes: number): { key: string; count: number } {
  return minutes > 0 && minutes % 60 === 0
    ? { key: 'gapHours', count: minutes / 60 }
    : { key: 'gapMinutes', count: minutes };
}

/**
 * The messages `appendDriverConflictErrors` needs. Both are FUNCTIONS OF THE ANSWER's own data —
 * each clash names its own moment, and the gap is whatever the admin configured — so the caller
 * memoizes them on `t` alone and never has to rebuild them per probe.
 */
export interface DriverConflictMessages {
  /** One clash, worded from the answer: WHOSE order (`clientName`), which event of it, when. */
  conflict: (conflict: DriverConflict, driverName: string) => string;
  /** This order's own delivery and collection are too close together. */
  selfOverlap: (gapMinutes: number) => string;
}

/**
 * Layers the LIVE driver-availability answer onto the resolver result — the same shape as
 * {@link appendLineAvailabilityErrors}, and for the same reason: it must survive every
 * revalidation, which a `setError` would not.
 *
 * **Where it lands is the whole point.** A stock problem is about a LINE ("no hay unidades") and
 * belongs on that line's quantity; a driver problem is about the DATES ("no podemos estar ahí") and
 * belongs on the delivery / pickup inputs. `blocks` says which of the two events each conflict
 * hits, so the message appears on the field the admin has to change — never on both. A self-overlap
 * is about the pair, so it marks the pickup: that is the one the admin moves.
 *
 * Pure, and silent when there is nothing to say: an absent probe answer (never run, still in
 * flight, or failed) leaves the result untouched — availability is advisory and the save's 409 is
 * the real guard.
 */
export function appendDriverConflictErrors(
  driver: DriverAvailability | undefined,
  result: ResolverResult<CreateOrderFormType>,
  messages: DriverConflictMessages,
): ResolverResult<CreateOrderFormType> {
  if (!driver || driver.available) return result;
  const errors: Record<string, { type: string; message: string }> = {};
  if (driver.selfOverlap) {
    errors['pickupAt'] = {
      type: 'driver',
      message: messages.selfOverlap(driver.gapMinutes ?? 0),
    };
  }
  (driver.conflicts ?? []).forEach((conflict) => {
    const field = conflict.blocks === 'COLLECTION' ? 'pickupAt' : 'deliveryAt';
    // A field already carrying a message keeps it: the schema's own errors (and the self-overlap,
    // which is the more specific fault) are never overwritten by a later conflict.
    if (!errors[field] && !(result.errors as Record<string, unknown>)[field]) {
      errors[field] = {
        type: 'driver',
        message: messages.conflict(conflict, driver.driverName ?? ''),
      };
    }
  });
  if (Object.keys(errors).length === 0) return result;
  return {
    values: {},
    errors: { ...result.errors, ...errors },
  } as ResolverResult<CreateOrderFormType>;
}

/**
 * Layers a LIVE availability cap on top of the mirrored schema result: any line whose quantity
 * exceeds what's takeable for the current window gets a `quantity` error, so the form blocks the same
 * over-stock the backend rejects with a 409 — but as the admin types, not only on submit. A schema
 * error already on a line is never overwritten, and an `undefined` cap (unknown window / rental with
 * no pickup) is left to the server. Pure: the resolver wrapper feeds it the live caps.
 *
 * `poolOf` names the stock POOL a line draws from (`poolKeyOf`): lines of a SHARED-stock product's
 * different variations compete for one pool, so each line's cap is the pool's takeable amount minus
 * what the OTHER lines of that pool already take (the API sums them the same way). Without it every
 * line is its own pool.
 */
export function appendLineAvailabilityErrors(
  values: CreateOrderFormType,
  result: ResolverResult<CreateOrderFormType>,
  capFor: (line: { productId: number; variantId: number | null }) => number | undefined,
  message: (available: number) => string,
  poolOf: (line: { productId: number; variantId: number | null }) => string = (line) =>
    stockKey(line.productId, line.variantId),
): ResolverResult<CreateOrderFormType> {
  const baseLines = result.errors.lines as unknown as
    | ({ quantity?: unknown } | undefined)[]
    | undefined;
  const pools = values.lines.map((line) =>
    line.productId == null ? null : poolOf({ productId: line.productId, variantId: line.variantId ?? null }),
  );
  const taken = new Map<string, number>();
  values.lines.forEach((line, index) => {
    const pool = pools[index];
    if (pool !== null) taken.set(pool, (taken.get(pool) ?? 0) + (parseLineQuantity(line.quantity) ?? 0));
  });
  const extra: Record<number, { type: string; message: string }> = {};
  values.lines.forEach((line, index) => {
    if (line.productId == null || baseLines?.[index]?.quantity) return;
    const cap = capFor({ productId: line.productId, variantId: line.variantId ?? null });
    const quantity = parseLineQuantity(line.quantity);
    if (cap == null || quantity == null) return;
    // What THIS line may take: the pool's amount less what its siblings in the pool already take.
    /* v8 ignore next -- `?? 0`: a line with a product always counted into its pool above */
    const left = Math.max(0, cap - ((taken.get(pools[index] as string) ?? 0) - quantity));
    if (quantity > left) {
      extra[index] = { type: 'availability', message: message(left) };
    }
  });
  if (Object.keys(extra).length === 0) return result;
  // Rebuild `lines` as a sparse array carrying the schema's own line errors plus ours, so RHF resolves
  // `errors.lines[i].quantity` for the offending fields and treats the form as invalid (empty values).
  const lines: ({ quantity?: unknown } | undefined)[] = [];
  values.lines.forEach((_, index) => {
    const own = baseLines?.[index];
    const mine = extra[index];
    if (own || mine) lines[index] = { ...(own ?? {}), ...(mine ? { quantity: mine } : {}) };
  });
  return {
    values: {},
    errors: { ...result.errors, lines },
  } as ResolverResult<CreateOrderFormType>;
}
