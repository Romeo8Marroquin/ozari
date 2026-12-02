import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FormProvider, useFieldArray, useForm, useFormState, useWatch } from 'react-hook-form';
import type { Resolver } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import {
  HiOutlineArrowPath,
  HiOutlinePencilSquare,
  HiOutlinePlus,
  HiOutlineTrash,
  HiOutlineUserPlus,
} from 'react-icons/hi2';
import axios from 'axios';
import Button from '@components/Button';
import CustomInput from '@components/CustomInput';
import CustomInputForm from '@components/CustomInputForm';
import CustomSelect from '@components/CustomSelect';
import CustomSelectForm from '@components/CustomSelectForm';
import CustomTextareaForm from '@components/CustomTextareaForm';
import CrossfadeImage from '@components/CrossfadeImage';
import ImageSelectForm from '@components/ImageSelectForm';
import LocationField from '@components/LocationField';
import FormError from '@components/FormError';
import { notify } from '@components/notifications/notify';
import { QueryKeys } from '@constants/QueryKeys';
import { StorageKeys } from '@constants/StorageKeys';
import { RequiredPatternsContext } from '@contexts/RequiredFieldsContext';
import { getStatus, toFormError } from '@utils/apiError';
import { decimalInput, integerInput } from '@utils/numericInput';
import {
  detailRowIn,
  detailRowOut,
  revealInScroller,
  SECTION_REVEAL_STEP,
  staggerIn,
  staggerOut,
} from '../pageMotion';
import QuoteDocumentButton from '../documents/QuoteDocumentButton';
import FormDraftNote from '../FormDraftNote';
import { usePanelNavigate } from '../PanelNavContext';
import PreferencesCta from '../PreferencesCta';
import type { Product, ProductVariant } from '../products/product.types';
import {
  hasVariants,
  lineDisplayName,
  matchVariant,
  poolKeyOf,
  stockKey,
  variantFor,
} from '../products/productVariations';
import { productCoverUrl } from '../products/productPresentation';
import ProductsStatus from '../products/ProductsStatus';
import AnimatedMessage from '@components/AnimatedMessage';
import Collapse from '@components/Collapse';
import useMorphOnChange from '../useMorphOnChange';
import { currentPicks, linePhotoUrl, nextPicks, valueChoices } from './orderLineVariants';
import SectionReveal from '../products/SectionReveal';
import ClientRegistryModal from './ClientRegistryModal';
import { clearOrderDraft, isMeaningfulOrderDraft, readOrderDraft, saveOrderDraft } from './orderDraft';
import { pristineOrderValues, type SketchLine } from './orderSketch';
import { CHANNEL_INPUT_MODE, contactChannelKind } from '@constants/Regex';
import ContactChannelIcon from './ContactChannelIcon';
import type {
  ClientRegistry,
  DriverAvailability,
  DriverConflict,
  OrderDetail,
  OrderLogisticsConflictData,
  OrderStockConflictItem,
  StockHold,
} from './order.types';
import { holdsMapFrom, stockConflictEntries, type RemovedPair } from './orderHolds';
import OrderStockConflicts from './OrderStockConflicts';
import { formatDateTime } from './orderDayGroups';
import {
  applyDiscount,
  discountFromPercent,
  effectiveBilledDays,
  estimateDepositTotal,
  estimateLineSubtotal,
  estimateOrderTotal,
  formatMoney,
  isRentalProduct,
  lineUnitPrice,
  windowDaysFromStrings,
} from './orderEstimate';
import {
  appendDiscountCeilingError,
  appendDriverConflictErrors,
  appendLineAvailabilityErrors,
  appendLineVariantErrors,
  availabilityMapFrom,
  gapLabelKey,
  createOrderRequiredPatterns,
  createOrderSchema,
  nowDateTimeLocal,
  orderToFormValues,
  parseBilledDays,
  parseDateTime,
  parseLineQuantity,
  parseMoney,
  reconcileToastDuration,
  takeableFor,
  toCreateOrderBody,
  updateOrderSchema,
  type CreateOrderFormType,
} from './SchemaCreateOrder';
import { useAccountPreferences } from '../settings/useAccountPreferences';
import { useClientRegistries } from './useClientRegistries';
import { useCreateOrder } from './useCreateOrder';
import { useOrderAvailability } from './useOrderAvailability';
import { useOrderProducts } from './useOrderProducts';
import { useOrdersCatalog } from './useOrdersCatalog';
import { useUpdateOrder } from './useUpdateOrder';

const FORM_ID = 'create-order-form';
const KEY = 'modules.panel.orders.create';
/** The handful of strings an EDIT phrases differently; every field label is shared with create. */
const EKEY = 'modules.panel.orders.edit';
/** The logistics pad's OWN namespace — never under the stock keys. A product conflict is "we don't
 *  have the units"; a driver conflict is "we can't be there", and mixing the two would confuse both. */
const DKEY = 'modules.panel.orders.driverAvailability';
const SECONDARY_COLOR = '#262626';

/**
 * A line's per-option selects as one REGION: switching the line to another product with options
 * (two selects → three, or the grid re-wrapping) eases the block's height instead of jumping, so the
 * line's subtotal and the next line glide. Its appearance and exit are the surrounding `Collapse`'s.
 */
const LineVariationPicks: React.FC<{ productId: number; children: React.ReactNode }> = ({
  productId,
  children,
}) => {
  const region = useMorphOnChange<HTMLDivElement>(productId);
  return (
    <div ref={region} className="flex flex-col pt-field">
      {children}
    </div>
  );
};

interface OrderFormProps {
  /** `create` (default) posts a new order; `edit` prefills from `order` and saves through PUT. */
  mode?: 'create' | 'edit';
  /** The order being edited — required in `edit` mode, and the source of every default value. */
  order?: OrderDetail;
}

/** A section card matching the panel surface language — each one is a `.reveal-block`. */
const Section: React.FC<{ title: string; description: string; children: React.ReactNode }> = ({
  title,
  description,
  children,
}) => (
  <section className="reveal-block min-w-0 rounded-card border border-charcoal/[0.07] bg-white px-5 py-5 shadow-sm sm:px-6">
    <h3 className="text-base font-semibold text-charcoal">{title}</h3>
    <p className="mb-5 mt-1 text-sm leading-relaxed text-charcoal/55">{description}</p>
    {children}
  </section>
);

/** A catalog usable enough to build an order: at least one event type and one contact type
 *  (zones are optional). An empty payload (unseeded reference data) = a genuine setup problem. */
const isReady = (
  catalog: { eventTypes: unknown[]; contactTypes: unknown[] } | null | undefined,
): boolean => Boolean(catalog && catalog.eventTypes.length > 0 && catalog.contactTypes.length > 0);

/**
 * How a line ENTERS — decided once, as it mounts (`lineEntrance` in the form):
 *  - `none`: it was there when the section's content appeared (a restored cart, an order being
 *    edited) — it rides the section's own reveal; a second, per-row height tween would fight it;
 *  - `grow`: it arrived later on its own (merged in from another tab's cart, the fresh blank row
 *    after "Vaciar pedido") — it grows in, and the page stays exactly where the admin left it;
 *  - `follow`: "Agregar producto" asked for it — it grows in AND the panel follows it into view.
 */
type LineEntrance = 'none' | 'grow' | 'follow';

/**
 * One product line: registers its element (so removal can tween it out) and enters as `entrance`
 * says — the exact `detailRowIn`/`detailRowOut` language as the product form's detail sub-editor.
 * `detailRowIn` no-ops under reduced motion.
 */
const LineRow: React.FC<{
  entrance: () => LineEntrance;
  onRegister: (el: HTMLDivElement | null) => void;
  children: React.ReactNode;
}> = ({ entrance, onRegister, children }) => {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const how = entrance();
    if (how === 'none') return;
    detailRowIn(ref.current);
    // Adding is a request to see it — only when the admin ASKED (revealInScroller's rule): a line
    // that arrived from another tab must not scroll the page under them.
    if (how === 'follow') revealInScroller(ref.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only; the entrance is read once
  }, []);
  return (
    <div
      ref={(el) => {
        ref.current = el;
        onRegister(el);
      }}
      // `pb` groups a line's price note with its OWN row and widens the visual gap to the next row
      // (the flex `gap` between rows stays 20px for the `detailRowOut` collapse math). It's part of
      // the row height, so the enter/exit height animations still swallow it cleanly.
      // `@container`: the line's photo sizes itself by the LINE, not the window (doctrine §10).
      data-order-line
      className="@container flex items-start gap-3 pb-2"
    >
      {children}
    </div>
  );
};

/**
 * A product line's price note (unit + subtotal), collapsing open/closed with the SAME motion as
 * `FormError` — the row height eases via a `grid-rows` 0fr↔1fr trick and the text fades, so it never
 * pops. The last product is kept painted while collapsing (deselecting a product) so the text
 * doesn't vanish mid-animation. `product` is referentially stable per id (a `useMemo` map), so the
 * "adjust state during render" pattern below is loop-free.
 */
const LineSubtotalNote: React.FC<{
  product: Product | undefined;
  /** The line's variation — its EFFECTIVE price is the one quoted (absent = the product's). */
  variant: ProductVariant | undefined;
  quantity: number;
  billedDays: number;
}> = ({ product, variant, quantity, billedDays }) => {
  const { t } = useTranslation();
  // Keep the last product (and its variation) painted while the whole note collapses (deselecting a
  // product). Both are referentially stable per id (memoized catalog rows), so this is loop-free.
  const [displayed, setDisplayed] = useState(product);
  const [displayedVariant, setDisplayedVariant] = useState(variant);
  const [prevProduct, setPrevProduct] = useState(product);
  const [prevVariant, setPrevVariant] = useState(variant);
  if (product !== prevProduct || variant !== prevVariant) {
    setPrevProduct(product);
    setPrevVariant(variant);
    if (product) {
      setDisplayed(product);
      setDisplayedVariant(variant);
    }
  }
  // The subtotal segment shows only with a quantity. Keep its last amount painted while it fades out
  // (clearing the quantity) so the number doesn't jump to 0 mid-fade. `amount` is a primitive, so the
  // adjust-during-render comparison is loop-free.
  const amount =
    product && quantity > 0 ? estimateLineSubtotal(product, quantity, billedDays, variant) : undefined;
  const [displayedAmount, setDisplayedAmount] = useState(amount);
  const [prevAmount, setPrevAmount] = useState(amount);
  if (amount !== prevAmount) {
    setPrevAmount(amount);
    if (amount !== undefined) setDisplayedAmount(amount);
  }

  const open = Boolean(product);
  const showSubtotal = amount !== undefined;
  return (
    <div
      aria-hidden={!open}
      className={`grid transition-[grid-template-rows] duration-300 ease-[var(--ease-settle)] motion-reduce:transition-none ${
        open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
      }`}
    >
      <div className="overflow-hidden">
        {displayed && (
          <p
            className={`px-2 pt-1 text-xs text-charcoal/55 transition-opacity duration-300 ease-in-out motion-reduce:transition-none ${
              open ? 'opacity-100' : 'opacity-0'
            }`}
          >
            <span className="tabular-nums">
              {formatMoney(displayed.currency.symbol, lineUnitPrice(displayed, displayedVariant))}
            </span>{' '}
            {t(`${KEY}.fields.lineUnitEach`)}
            {/* The subtotal segment FADES in/out (inline) instead of popping when a quantity is set. */}
            <span
              className={`transition-opacity duration-300 ease-in-out motion-reduce:transition-none ${
                showSubtotal ? 'opacity-100' : 'opacity-0'
              }`}
            >
              {' · '}
              {t(`${KEY}.fields.lineSubtotal`)}{' '}
              <span className="font-semibold tabular-nums text-charcoal/70">
                {displayedAmount !== undefined ? formatMoney(displayed.currency.symbol, displayedAmount) : ''}
              </span>
            </span>
          </p>
        )}
      </div>
    </div>
  );
};

/** The currency of the first PICKED product's row — never a hardcoded symbol (owner rule 2026-08-04:
 *  every amount wears the symbol of the row it came from). `''` while nothing is picked. */
const currencyOf = (
  lines: readonly { productId: number | null }[],
  productsById: Map<number, Product>,
): string =>
  lines
    .map((line) => (line.productId != null ? productsById.get(line.productId) : undefined))
    .find((product): product is Product => product !== undefined)?.currency.symbol ?? '';

const SKELETON = 'animate-pulse rounded bg-charcoal/10 motion-reduce:animate-none';

/** A section's shimmer body while the form data loads — the card chrome (title/description) stays
 *  REAL; only the value-dependent body shimmers, then `SectionReveal` morphs it to the fields. */
const BodySkeleton: React.FC<{ rows: number }> = ({ rows }) => (
  <div className="flex flex-col gap-5">
    {Array.from({ length: rows }).map((_, i) => (
      <span key={i} aria-hidden className={`block h-11 w-full ${SKELETON}`} />
    ))}
  </div>
);

/**
 * The whole-view swap (form ↔ error ↔ empty-products), riding the panel vocabulary instead of a
 * hard React replace: the current view's `.reveal-block`s sweep OUT, then the next view commits and
 * sweeps IN — the same doctrine as the product form's loader. The initial mount renders its target
 * directly (the page entrance owns that motion); reduced motion swaps instantly in the helpers.
 */
type OrderFormView = 'form' | 'error' | 'config' | 'emptyProducts';
function useOrderViewSwap(
  target: OrderFormView,
  root: React.RefObject<HTMLDivElement | null>,
): OrderFormView {
  const [rendered, setRendered] = useState(target);
  const isInitial = useRef(true);

  useEffect(() => {
    if (target === rendered) return;
    let cancelled = false;
    void staggerOut(root.current, '.reveal-block').then(() => {
      if (!cancelled) setRendered(target);
    });
    return () => {
      cancelled = true;
    };
  }, [target, rendered, root]);

  useLayoutEffect(() => {
    if (isInitial.current) {
      isInitial.current = false;
      return;
    }
    staggerIn(root.current, '.reveal-block');
  }, [rendered, root]);

  return rendered;
}

/**
 * The admin order-creation form (the WhatsApp/phone walk-in flow). Owns its errors per the form
 * doctrine (`skipErrorNotification` + `toFormError`): the 400 validation and the 409 stock/spacing
 * conflict land inline — a stock 409's `data.conflicts` maps back onto the offending line's
 * quantity field with the real available count (EPIC-2 §8) — while ambient failures toast.
 *
 * In **edit** mode the very same form is prefilled from the order and saves through
 * `PUT /orders/:id` — one component, because an edit describes exactly the same thing a create does
 * and two copies would drift. What differs is only: where the defaults come from, which mutation
 * runs, the submit label, and where a save lands (back on the order, not on the agenda).
 *
 * Step zero is the MODE fork (rent / buy / both), which filters the product picker and, together
 * with which lines are rentals, decides whether a pickup exists (Q-A). Selecting a client registry
 * prefills the delivery snapshots (editable — parties rarely happen at the client's home); a "new
 * client" button opens {@link ClientRegistryModal} inline. Pricing is derived SERVER-SIDE; the form
 * shows an on-brand ESTIMATE (mirrors the backend formula) so the admin can quote on the phone.
 */
const OrderForm: React.FC<OrderFormProps> = ({ mode = 'create', order }) => {
  const { t } = useTranslation();
  const panelNavigate = usePanelNavigate();
  const queryClient = useQueryClient();
  const catalogQuery = useOrdersCatalog();
  const productsQuery = useOrderProducts();
  const registriesQuery = useClientRegistries();
  const { createOrder, isPending: isCreating } = useCreateOrder();
  const { updateOrder, isPending: isUpdating } = useUpdateOrder();
  const { checkAvailability } = useOrderAvailability();
  const isEdit = mode === 'edit' && order !== undefined;
  const isSaving = isCreating || isUpdating;
  // Does this order still RESERVE goods? An order that was cancelled, or finished so its units are
  // back on the shelf (or sold and gone), is pure paperwork on the server: its edit moves no stock
  // and can never 409 on availability. The form has to mirror that, not merely tolerate it —
  // otherwise it caps quantities and silently shrinks lines the API was about to accept. The driver
  // half needs no flag: the probe already answers "free" for an order that occupies nobody's day.
  const enforcesStock = !isEdit || order.holdsInventory;

  const [registryModalOpen, setRegistryModalOpen] = useState(false);
  const [formError, setFormError] = useState<string | undefined>(undefined);
  // The discount's % helper (form-only, never stored): what was typed, and the gross + amount it
  // produced — so it shows only while it still describes the order on screen.
  const [discountPercent, setDiscountPercent] = useState<
    { text: string; gross: number; amount: string } | undefined
  >(undefined);
  // Per-product takeable amounts for the current window (null = a rental with no pickup yet). Drives
  // the picker annotations + the line reconciliation; empty until a valid delivery date is set.
  // Keyed by `stockKey(productId, variantId)`: each product's own amount AND each variation's.
  const [availability, setAvailability] = useState<Map<string, number | null>>(new Map());
  // WHO holds each pool's other units for the window, and WHY (the same probe, Admin tier) — keyed
  // by pool like `availability`, it feeds the "why isn't everything available" card.
  const [holds, setHolds] = useState<Map<string, StockHold[]>>(new Map());
  // The pairs the reconcile REMOVED (nothing left for the window), tagged with the window they were
  // removed for: their line is gone, so without this their reason would vanish with them. A new
  // window is a new question, so a changed window simply stops showing them (derived, never cleared).
  const [removedPairs, setRemovedPairs] = useState<{ window: string; pairs: RemovedPair[] }>({
    window: '',
    pairs: [],
  });
  // Whether the assigned DRIVER can be there — the other half of the same probe. Stored WITH the
  // window+assignee it answers, so a changed date invalidates it by derivation (below) instead of
  // by a clearing effect: the answer stops applying the instant the question changes, not 400ms
  // later when the next probe lands.
  const [driverAnswer, setDriverAnswer] = useState<
    { signature: string; value: DriverAvailability | undefined } | undefined
  >(undefined);

  const catalog = catalogQuery.data;
  const products = useMemo(() => productsQuery.data ?? [], [productsQuery.data]);
  const registries = useMemo(() => registriesQuery.data ?? [], [registriesQuery.data]);
  const productsById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  // A resolver that runs the mirrored schema, then layers the LIVE per-window availability cap on top
  // (refs so it always reads the freshest amounts without rebuilding the resolver on every probe). This
  // blocks an over-stock line as the admin types — the same limit the backend enforces with a 409. The
  // refs are synced in an effect (validation only fires on user interaction, well after it commits).
  const availabilityRef = useRef(availability);
  const productsByIdRef = useRef(productsById);
  const driverRef = useRef<DriverAvailability | undefined>(undefined);
  useEffect(() => {
    availabilityRef.current = availability;
    productsByIdRef.current = productsById;
  }, [availability, productsById]);
  // An EDIT may move the delivery anywhere, including into the past (owner decision 2026-07-29):
  // the order already happened, or is being corrected for a reason the form can't know. Creating
  // still refuses a past date. The pickup-after-delivery rule holds in both.
  const zodResolve = useMemo(
    () => zodResolver(mode === 'edit' ? updateOrderSchema : createOrderSchema),
    [mode],
  );
  // The configured gap, in words ("1 hora", "45 minutos") — never a hardcoded hour, because the
  // admin can change the preference and copy that lies about a setting is worse than copy that omits it.
  const gapText = useCallback(
    (minutes: number): string => {
      const { key, count } = gapLabelKey(minutes);
      return t(`${DKEY}.${key}`, { count });
    },
    [t],
  );
  // Pure functions of the ANSWER's own data (who is busy, when, what gap was configured), so they
  // depend on nothing but `t` and never have to be rebuilt as probes come and go.
  const driverMessages = useMemo(
    () => ({
      // WHOSE order the driver is busy with, and with which of its events — the owner knows an
      // order by its client, never by its number.
      conflict: (conflict: DriverConflict, driverName: string): string =>
        t(`${DKEY}.conflict`, {
          event: t(`${DKEY}.eventKind.${conflict.kind}`),
          client: conflict.clientName ?? '',
          driver: driverName,
          time: formatDateTime(conflict.at),
        }),
      selfOverlap: (gapMinutes: number): string =>
        t(`${DKEY}.selfOverlap`, { gap: gapText(gapMinutes) }),
    }),
    [t, gapText],
  );
  const resolver = useCallback<Resolver<CreateOrderFormType>>(
    async (values, context, options) => {
      const result = await zodResolve(values, context, options);
      // Two live caps layered on the mirrored schema, each landing where its problem lives: the
      // stock one on the offending LINE, the driver one on the DATES. The stock cap applies only
      // while the order actually reserves something — the server's own stance.
      const withLines = enforcesStock
        ? appendLineAvailabilityErrors(
            values,
            result,
            (line) =>
              takeableFor(line.productId, line.variantId, availabilityRef.current, productsByIdRef.current),
            (available) => t(`${KEY}.errors.lineUnavailable`, { available }),
            // A SHARED-stock product's variations compete for one pool (the API sums them).
            (line) => poolKeyOf(productsByIdRef.current.get(line.productId), line.productId, line.variantId),
          )
        : result;
      // The variation rule needs the CATALOG (does this product have variations, is the one picked
      // still offered?), so it lives here rather than in the schema — on the line, like the API's 400.
      const withVariants = appendLineVariantErrors(values, withLines, productsByIdRef.current, {
        required: t(`${KEY}.errors.requiredLineVariant`),
        invalid: t(`${KEY}.errors.invalidLineVariant`),
      });
      const withDriver = appendDriverConflictErrors(driverRef.current, withVariants, driverMessages);
      // The discount ceiling needs the PRICES (the API's own check runs after pricing): a discount
      // may bring the order to zero, never below — the gross is the same estimate the card shows.
      const anyRentalLine = values.lines.some((line) => line.isRental);
      const gross = estimateOrderTotal(
        values.lines.flatMap((line) =>
          line.productId != null
            ? [{ productId: line.productId, variantId: line.variantId, quantity: line.quantity }]
            : [],
        ),
        productsByIdRef.current,
        effectiveBilledDays({ ...values, anyRental: anyRentalLine }),
        parseMoney(values.deliveryAmount) ?? 0,
      );
      return appendDiscountCeilingError(values, withDriver, gross, (maxDiscount) =>
        t(`${KEY}.errors.discountExceedsTotal`, {
          max: formatMoney(currencyOf(values.lines, productsByIdRef.current), maxDiscount),
        }),
      );
    },
    [zodResolve, t, driverMessages, enforcesStock],
  );

  // CREATE: the "Asignar a" select defaults to the CREATING admin (the token's userId), so a created
  // order is never unassigned and the admin's own orders read as `isMine` on the agenda. A null id
  // (defensive — an admin always has one) leaves the select on its placeholder, which the required
  // rule then blocks on submit.
  // EDIT: every value comes from the order itself, so saving an untouched form sends exactly what is
  // already stored. Computed once — RHF captures defaults at mount, and the edit page only mounts
  // this component once the order has loaded.
  // What a PRISTINE create form looks like — the yardstick the autosave measures against, and where
  // "vaciar" returns to. Kept separate from `defaultValues` because those may BE a restored draft,
  // and comparing a draft against itself would read as "untouched" and delete it. The SAME blank
  // order a cart started on the product grid builds on (`pristineOrderValues`).
  const pristineDefaults = useMemo<CreateOrderFormType>(() => pristineOrderValues(), []);
  // The draft — the order SKETCH, the admin's cart (`orderSketch.ts`) — is read ONCE per mount (the
  // form itself is the source of truth once mounted; another tab's changes to the LINES are merged
  // in below); its presence drives the "restored" note until discarded. Create-only, for the same
  // reason the product form's is: server state is authoritative on an edit, and a stale edit draft
  // would silently resurrect values somebody else may have already changed. Always on: the cart
  // cannot be switched off (owner, 2026-11-09).
  //
  // Seeded into `defaultValues` rather than `reset()` into the form after mount, and that is
  // load-bearing: seeding means no watcher ever observes a CHANGE, so none of the prefill effects
  // fire. A `reset()` would look identical and then let the client-selection effect below overwrite
  // the restored contact, address, pin, instructions and fee with the client's CURRENT defaults —
  // silently rewriting the admin's own work.
  const [storedDraft] = useState(() => (mode === 'edit' ? null : readOrderDraft()));
  const [draftRestored, setDraftRestored] = useState(Boolean(storedDraft));
  const defaultValues = useMemo<CreateOrderFormType>(
    () => (order ? orderToFormValues(order) : (storedDraft ?? pristineDefaults)),
    [order, storedDraft, pristineDefaults],
  );
  const methods = useForm<CreateOrderFormType>({
    resolver,
    defaultValues,
    mode: 'onTouched',
  });
  const { handleSubmit, control, setValue, getValues, setError, reset, getFieldState, trigger } =
    methods;
  // The per-line variation errors render under the option selects (which are not RHF fields), so
  // they are read from the form state directly.
  const { errors: formErrors } = useFormState({ control, name: 'lines' });
  // The whole form, watched, so the draft mirrors every keystroke. One subscription for the lot —
  // the alternative is one per field, and the draft has to be complete to be worth restoring.
  const liveValues = useWatch({ control });
  const lines = useFieldArray({ control, name: 'lines' });

  // A removed line tweens OUT before RHF drops it (`detailRowOut`), so the list shrinks smoothly.
  // A ref-mirror of the fields gives the exit handler the LIVE index at completion (indices may
  // shift meanwhile); the `index !== -1` check makes a double-remove a safe no-op, so no guard.
  const lineRowRefs = useRef(new Map<string, HTMLDivElement>());
  const latestLineFields = useRef(lines.fields);
  useEffect(() => {
    latestLineFields.current = lines.fields;
  }, [lines.fields]);
  // The rows already sliding out — the availability reconcile must not count (or announce) a line a
  // previous probe already took away while its exit is still playing.
  const leavingLines = useRef(new Set<string>());
  const removeLine = useCallback(
    (id: string): void => {
      leavingLines.current.add(id);
      /* v8 ignore next -- `?? null`: a rendered row always has its element registered */
      void detailRowOut(lineRowRefs.current.get(id) ?? null).then(() => {
        leavingLines.current.delete(id);
        const index = latestLineFields.current.findIndex((row) => row.id === id);
        /* v8 ignore next -- defensive: only reachable if the row already left (a raced double-remove) */
        if (index === -1) return;
        lines.remove(index);
        // Mirror the removal NOW: two rows leaving together finish in the same tick, before the
        // re-render refreshes the mirror, and the second would otherwise remove a stale index.
        latestLineFields.current = latestLineFields.current.filter((row) => row.id !== id);
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- lines.remove is a stable RHF method
    [],
  );
  // Rows mounted with the section's content ride its reveal; the flag flips (in a PASSIVE effect,
  // after those rows' layout effects have read it) once the content is up — see `LineEntrance`.
  const linesSettled = useRef(false);
  // Set by "Agregar producto", claimed by the ONE row that click mounts.
  const followAddedLine = useRef(false);
  const lineEntrance = useCallback((): LineEntrance => {
    if (!linesSettled.current) return 'none';
    const follow = followAddedLine.current;
    followAddedLine.current = false;
    return follow ? 'follow' : 'grow';
  }, []);

  // Live line values drive the mode filter, the per-line isRental sync, the pickup rule, and the
  // estimate. `useWatch` (not `watch()`) keeps the React Compiler able to memoize this component.
  const lineValues = useWatch({ control, name: 'lines' });
  const deliveryAt = useWatch({ control, name: 'deliveryAt' });
  const pickupAt = useWatch({ control, name: 'pickupAt' });
  const deliveryAmountRaw = useWatch({ control, name: 'deliveryAmount' });
  const deliveryContactValue = useWatch({ control, name: 'deliveryContact' });
  const deliveryAddressValue = useWatch({ control, name: 'deliveryAddress' });
  const deliveryCoords = useWatch({ control, name: 'deliveryCoords' });
  const deliveryContactTypeId = useWatch({ control, name: 'deliveryContactTypeId' });
  const deliveryZoneId = useWatch({ control, name: 'deliveryZoneId' });
  // WHOSE day the events would occupy — re-probed on every change, because the logistics pad is a
  // question about that person, not about the business.
  const assignedUserId = useWatch({ control, name: 'assignedUserId' });
  const billedDaysRaw = useWatch({ control, name: 'billedDays' });
  const discountAmountRaw = useWatch({ control, name: 'discountAmount' });

  // ── Billed days: filled for the admin, never locked ─────────────────────────────────────────────
  // The admin's OWN default (`/account/preferences`, follows them to every device): `null` = "by the
  // dates" — the field is re-derived from the window EVERY time a date changes, even after a manual
  // edit (a new window is a new question); N = a new order starts at N days and the dates never touch
  // it. Either way the field stays editable. Until the answer arrives nothing is filled, so a fixed
  // default is never pre-empted by a window count it would then have to fight.
  const accountPreferences = useAccountPreferences();
  const preferencesSettled = !accountPreferences.isPending;
  const fixedBilledDays = accountPreferences.data?.orderBilledDays ?? null;
  // The window the field was last filled for. `null` = never filled yet: a fresh create (or a cart
  // that carries no figure) gets its first fill once the preference is known. An edit — or a draft
  // that already holds a figure — starts "filled" for its own window, so opening it changes nothing.
  const lastFilledWindow = useRef<string | null>(
    isEdit || (storedDraft?.billedDays ?? '') !== '' ? `${defaultValues.deliveryAt}|${defaultValues.pickupAt}` : null,
  );
  useEffect(() => {
    if (!preferencesSettled) return;
    const windowKey = `${deliveryAt}|${pickupAt}`;
    if (windowKey === lastFilledWindow.current) return;
    const firstFill = lastFilledWindow.current === null;
    lastFilledWindow.current = windowKey;
    if (fixedBilledDays !== null) {
      if (firstFill) setValue('billedDays', String(fixedBilledDays));
      return;
    }
    const windowDays = windowDaysFromStrings(deliveryAt, pickupAt);
    if (windowDays !== undefined) setValue('billedDays', String(windowDays), { shouldValidate: true });
  }, [preferencesSettled, fixedBilledDays, deliveryAt, pickupAt, setValue]);

  // The exact question the driver answer belongs to. Deriving `driver` from it means a stale answer
  // simply stops applying — nothing to clear, and no window where the form blocks a slot the admin
  // has already moved away from.
  const probeSignature = [deliveryAt, pickupAt, assignedUserId].join('|');
  const driver =
    driverAnswer?.signature === probeSignature ? driverAnswer.value : undefined;
  useEffect(() => {
    driverRef.current = driver;
  }, [driver]);

  // Keep each line's isRental flag in sync with its picked product (the schema's pickup rule reads
  // it). Converges — only writes when the flag actually differs, so it never loops.
  useEffect(() => {
    lineValues.forEach((line, index) => {
      if (line.productId == null) return;
      const product = productsById.get(line.productId);
      /* v8 ignore next -- a line only ever holds a loaded product's id; the `: false` is defensive */
      const rental = product ? isRentalProduct(product) : false;
      if (line.isRental !== rental) {
        setValue(`lines.${index}.isRental`, rental);
      }
      // A product WITHOUT variations never carries one (the API's 400 `variantForbidden`) — e.g. an
      // edited order whose product dropped its options since. There is nothing to choose, so the
      // stale id is simply cleared rather than reported.
      if (product && !hasVariants(product) && line.variantId != null) {
        setValue(`lines.${index}.variantId`, null);
      }
    });
  }, [lineValues, productsById, setValue]);

  // A PRODUCT change on a line resets its variation (the picks belong to the old product) and, when
  // the new product offers exactly one variation, takes it — there is nothing to choose. Tracked per
  // row id, so rows present at mount (an edit, a restored draft) are only recorded, never reset.
  const lineProductSeen = useRef(new Map<string, number | null>());
  useEffect(() => {
    lines.fields.forEach((row, index) => {
      /* v8 ignore next -- `?? null`: RHF yields a value for every rendered row */
      const productId = lineValues[index]?.productId ?? null;
      const seen = lineProductSeen.current;
      const changed = seen.has(row.id) && seen.get(row.id) !== productId;
      seen.set(row.id, productId);
      if (!changed) return;
      const product = productId != null ? productsById.get(productId) : undefined;
      const only = product?.variants?.length === 1 ? product.variants[0] : undefined;
      setValue(`lines.${index}.pickedValues`, []);
      setValue(`lines.${index}.variantId`, only?.id ?? null);
    });
  }, [lines.fields, lineValues, productsById, setValue]);

  const anyRental = lineValues.some((line) => line.isRental);

  // Selecting a client prefills the delivery snapshots from their principal contact + favorite
  // address (overwriting on a real change — a new client loads their defaults; the admin edits
  // freely afterwards for a one-off venue). Never fires on the initial mount.
  const registriesById = useMemo(
    () => new Map(registries.map((r) => [r.id, r])),
    [registries],
  );
  const clientRegistryId = useWatch({ control, name: 'clientRegistryId' });
  // Seeded with the order's OWN client when editing — or a restored DRAFT's — so the prefill below
  // sees no change on mount. An existing order's snapshots are what was actually agreed, and a
  // draft's are what the admin typed; overwriting either with the client's current defaults would
  // silently rewrite the contact, address, pin, instructions and delivery fee.
  const previousRegistryId = useRef<number | null>(
    order?.clientRegistryId ?? storedDraft?.clientRegistryId ?? null,
  );
  useEffect(() => {
    if (clientRegistryId == null || clientRegistryId === previousRegistryId.current) return;
    previousRegistryId.current = clientRegistryId;
    const registry = registriesById.get(clientRegistryId);
    if (!registry) return;
    const contact = registry.contacts.find((c) => c.isPrincipal) ?? registry.contacts[0];
    const address = registry.addresses.find((a) => a.isFavorite) ?? registry.addresses[0];
    setValue('deliveryName', registry.name, { shouldValidate: true });
    if (contact) {
      setValue('deliveryContact', contact.value, { shouldValidate: true });
      // The contact's channel (drives the icon + keyboard; editable). Null clears to the generic.
      setValue('deliveryContactTypeId', contact.contactType.id);
    }
    if (address) setValue('deliveryAddress', address.address, { shouldValidate: true });
    // The saved address's pin comes along with its text — the two describe the same place, and
    // prefilling one without the other would leave the order pointing at the wrong pair. `null`
    // (not undefined) so an address WITHOUT a pin actively clears a previous client's.
    setValue('deliveryCoords', address?.coords ?? null);
    // Arrival instructions travel with the address for the same reason the pin does — and an
    // address WITHOUT them clears whatever a previous client's left behind.
    setValue('deliveryInstructions', address?.instructions ?? '');
    // Delivery zone (drives the fee suggestion; editable) + the fee itself: the favorite address's
    // explicit price, else its zone's default fee — clear when neither exists so a prior client's
    // fee never lingers. All editable afterwards.
    setValue('deliveryZoneId', address?.zone?.id ?? null);
    const fee = address?.domicilePrice ?? address?.zone?.deliveryFee;
    setValue('deliveryAmount', fee != null ? String(fee) : '', { shouldValidate: true });
    // The client's own NOTES open the order's comment. They are the standing facts about this client
    // ("cliente frecuente", "cobrar al terminar") and the comment is where the person packing the
    // order actually looks — collected on the client, then never shown again, they were information
    // the admin had written down and could not see. Prefilled like the address and the instructions,
    // and editable in exactly the same way: this is where the note STARTS, not what it must stay.
    // Empty CLEARS, so a previous client's notes never ride along on the next one's order.
    setValue('comment', registry.notes ?? '');
    // The client's PREFERRED payment method is deliberately not applied to the order: a preference
    // is not a payment, and writing it here made every order claim a method nobody had used yet.
  }, [clientRegistryId, registriesById, setValue]);

  // Silent autosave (create only). Every change persists the sketch — and the header's cart count
  // follows it keystroke by keystroke; a form back at its PRISTINE state clears it instead, so an
  // untouched visit never leaves residue. `useWatch` (not `watch()`) so the React Compiler can still
  // memoize this component.
  useEffect(() => {
    if (isEdit) return;
    const current = liveValues as CreateOrderFormType;
    if (isMeaningfulOrderDraft(current, pristineDefaults)) saveOrderDraft(current);
    else clearOrderDraft();
  }, [liveValues, isEdit, pristineDefaults]);

  // ANOTHER TAB changed the sketch's lines (its grid, its detail page, or a second form): merge them
  // into this form instead of letting this form's next autosave silently overwrite them. Only the
  // product lines, matched by their (product, variation) pair: one that went is slid out like a
  // removal by hand, one that changed takes the new quantity (and picks), one that arrived is
  // appended. Blank rows and every other field are this form's own. Only the browser's `storage`
  // event — this tab's own writes are the form's, never news to it.
  const mergeSketchLines = useCallback(
    (external: readonly SketchLine[]): void => {
      const pending = external.filter((line) => line.productId != null);
      const current = getValues('lines');
      current.forEach((line, index) => {
        /* v8 ignore next -- `?.id ?? ''`: RHF keeps one field per value */
        const id = latestLineFields.current[index]?.id ?? '';
        if (line.productId == null || leavingLines.current.has(id)) return;
        const at = pending.findIndex(
          (other) => other.productId === line.productId && (other.variantId ?? null) === (line.variantId ?? null),
        );
        if (at === -1) {
          removeLine(id);
          return;
        }
        const [incoming] = pending.splice(at, 1);
        if (incoming.quantity !== line.quantity) {
          setValue(`lines.${index}.quantity`, incoming.quantity, {
            shouldValidate: getFieldState(`lines.${index}.quantity`).isTouched,
          });
        }
        if (JSON.stringify(incoming.pickedValues) !== JSON.stringify(line.pickedValues)) {
          setValue(`lines.${index}.pickedValues`, incoming.pickedValues);
        }
      });
      pending.forEach((line) => lines.append(line, { shouldFocus: false }));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- lines.append is a stable RHF method
    [getValues, setValue, getFieldState, removeLine],
  );
  useEffect(() => {
    if (isEdit) return undefined;
    const fromOtherTab = (event: StorageEvent): void => {
      if (event.key !== null && event.key !== StorageKeys.ORDER_CREATE_DRAFT) return;
      mergeSketchLines(readOrderDraft()?.lines ?? []);
    };
    window.addEventListener('storage', fromOtherTab);
    return () => window.removeEventListener('storage', fromOtherTab);
  }, [isEdit, mergeSketchLines]);

  // The note describes what was restored — the order in progress, which the cart may have filled.
  const showDraftNote = draftRestored;

  const discardDraft = (): void => {
    // Move focus off the note's button BEFORE its container turns aria-hidden/inert — Chrome
    // refuses (and warns about) aria-hidden on an ancestor of the focused element.
    /* v8 ignore next -- activeElement is always the clicked button here; blur() is a no-op guard */
    (document.activeElement as HTMLElement | null)?.blur?.();
    clearOrderDraft();
    setDraftRestored(false);
    // Emptying the cart takes its lines AWAY, so they leave the way a removed line does — all
    // together, sliding out while their space closes — and only then does the form reset (which
    // would otherwise make every row vanish in one frame). Marked as leaving meanwhile, so an
    // availability answer landing mid-exit neither counts nor announces them.
    const leaving = [...lineRowRefs.current];
    leaving.forEach(([id]) => leavingLines.current.add(id));
    void Promise.all(leaving.map(([, row]) => detailRowOut(row))).then(() => {
      leaving.forEach(([id]) => leavingLines.current.delete(id));
      // A fresh order starts where every fresh order does: the admin's own default days, if any.
      reset({
        ...pristineDefaults,
        billedDays: fixedBilledDays !== null ? String(fixedBilledDays) : '',
      });
      lastFilledWindow.current = `${pristineDefaults.deliveryAt}|${pristineDefaults.pickupAt}`;
    });
  };

  // Reconcile the picked lines against fresh availability (the "adjust to available + notify" rule):
  // a line over its window availability is REDUCED to what's takeable, or REMOVED when nothing is
  // left; a toast summarises the changes. Lines with UNKNOWN availability (a rental with no pickup
  // yet, or a product not in the response) are left untouched. Stable deps (RHF's `getValues`/
  // `setValue`/`lines.remove` are memoized; `productsById` is a `useMemo`), so the fetch effect below
  // that depends on it never re-fires spuriously.
  const reconcileAvailability = useCallback(
    (map: Map<string, number | null>, windowKey: string): void => {
      const current = getValues('lines');
      // Capture each change as structured data (name + old → new) so the toast can lay them out one
      // per line. Iterate bottom-up so the toast reads top-down once reversed.
      const adjusted: { name: string; from: number; to: number }[] = [];
      const removed: string[] = [];
      // What was removed, as PAIRS — the stock card keeps explaining why they are gone.
      const removedNow: RemovedPair[] = [];
      // A line already sliding out (an earlier probe emptied it) is gone as far as this one cares.
      /* v8 ignore next -- `?.id ?? ''`: RHF keeps one field per value */
      const leaving = (index: number): boolean => leavingLines.current.has(latestLineFields.current[index]?.id ?? '');
      // What each line may keep, top-down: a SHARED-stock product's lines draw on one pool, so the
      // first lines keep theirs and the later ones get what is left (each pool counted once).
      const left = new Map<string, number>();
      const allowed = current.map((line, index) => {
        if (line.productId == null || leaving(index)) return null;
        const product = productsById.get(line.productId);
        // A line of a product WITH variations reconciles against ITS variation (or the shared pool)
        // — the product's own figure is their sum, which says nothing about this colour. No
        // variation picked yet ⇒ nothing to reconcile.
        if (product && hasVariants(product) && line.variantId == null) return null;
        const available = map.get(stockKey(line.productId, line.variantId));
        if (available == null) return null;
        const pool = poolKeyOf(product, line.productId, line.variantId);
        const remaining = left.get(pool) ?? available;
        const keep = Math.min(parseLineQuantity(line.quantity) ?? 0, remaining);
        left.set(pool, remaining - keep);
        return remaining;
      });
      for (let index = current.length - 1; index >= 0; index -= 1) {
        const line = current[index];
        const available = allowed[index];
        if (line.productId == null || available == null) continue;
        const product = productsById.get(line.productId);
        const qty = parseLineQuantity(line.quantity);
        if (qty == null || qty <= available) continue;
        // `?? ''` / `product ?`: a line with availability holds a loaded product.
        /* v8 ignore start */
        const name = lineDisplayName({
          productName: product?.name ?? '',
          variantLabel: product ? variantFor(product, line.variantId)?.label : undefined,
        });
        /* v8 ignore stop */
        if (available === 0) {
          // Slides out like a line removed by hand — nothing leaves the list abruptly. The live
          // index is re-resolved when the exit ends, so the walk's indices stay valid meanwhile.
          /* v8 ignore next -- `?.id ?? ''`: RHF keeps one field per value */
          removeLine(latestLineFields.current[index]?.id ?? '');
          removed.push(name);
          removedNow.push({ productId: line.productId, variantId: line.variantId ?? null, quantity: qty });
        } else {
          setValue(`lines.${index}.quantity`, String(available), { shouldValidate: true });
          adjusted.push({ name, from: qty, to: available });
        }
      }
      if (removedNow.length > 0) {
        // Merged into what this SAME window already removed (a later probe — an assignee change —
        // must not forget an earlier removal); a different window starts over.
        setRemovedPairs((prev) => ({
          window: windowKey,
          pairs: [...(prev.window === windowKey ? prev.pairs : []), ...removedNow.reverse()],
        }));
      }
      if (adjusted.length === 0 && removed.length === 0) return;
      // Reverse back to natural top-to-bottom order (we walked the lines bottom-up), then build a
      // multi-line body: a heading per group and each product on its own `\n`-separated row.
      adjusted.reverse();
      removed.reverse();
      const rows: string[] = [];
      if (adjusted.length > 0) {
        rows.push(t(`${KEY}.availability.adjustedHeading`));
        adjusted.forEach(({ name, from, to }) =>
          rows.push(t(`${KEY}.availability.adjustedItem`, { name, from, to })),
        );
      }
      if (removed.length > 0) {
        rows.push(t(`${KEY}.availability.removedHeading`));
        removed.forEach((name) => rows.push(t(`${KEY}.availability.removedItem`, { name })));
      }
      notify.warning(rows.join('\n'), {
        title: t(`${KEY}.availability.reconciledTitle`),
        duration: reconcileToastDuration(adjusted.length + removed.length),
      });
    },
    [getValues, productsById, setValue, t, removeLine],
  );

  // Fetch availability whenever the WINDOW changes (debounced): a valid delivery date is enough for
  // sales, and the pickup adds the rental window. On success, store the amounts (picker annotations)
  // and reconcile the picked lines. Availability is ADVISORY — a probe failure stays silent (the
  // create still re-checks under the lock), so the mutation carries `skipErrorNotification`.
  useEffect(() => {
    const delivery = parseDateTime(deliveryAt);
    if (!delivery) return undefined;
    const pickup = parseDateTime(pickupAt);
    const productIds = products.map((product) => product.id);
    const timer = window.setTimeout(() => {
      checkAvailability(
        {
          deliveryAt: delivery.toISOString(),
          ...(pickup && { pickupAt: pickup.toISOString() }),
          productIds,
          // The driver half rides the SAME request: the form needs both answers on one keystroke,
          // and an edit must exclude itself or it would always clash with its own two blocks.
          ...(assignedUserId != null && { assignedUserId }),
          ...(isEdit && { excludeOrderId: order.id }),
        },
        {
          onSuccess: (response) => {
            const list = response.data.data?.availability ?? [];
            const map = availabilityMapFrom(list);
            setAvailability(map);
            setHolds(holdsMapFrom(list));
            // Adjusting the picked lines is a WRITE to the admin's form, so it happens only where
            // the cap is real. Editing an order that reserves nothing must never see its historical
            // quantities quietly reduced to today's shelf.
            if (enforcesStock) reconcileAvailability(map, `${deliveryAt}|${pickupAt}`);
            // Tagged with the question it answers, so a window changed mid-flight discards it.
            setDriverAnswer({ signature: probeSignature, value: response.data.data?.driver });
          },
        },
      );
    }, 400);
    return () => window.clearTimeout(timer);
  }, [
    deliveryAt,
    pickupAt,
    assignedUserId,
    probeSignature,
    isEdit,
    order?.id,
    products,
    checkAvailability,
    reconcileAvailability,
    enforcesStock,
  ]);

  const onRegistrySaved = (registry: ClientRegistry): void => {
    // Patch the picker cache so the client is current immediately — REPLACING the row when it was an
    // edit (the same id must not appear twice), prepending when it's new. Then select it: on a create
    // that's what makes the prefill effect fill the snapshots; on an edit the id is already selected,
    // so nothing moves and the order keeps the snapshot texts it owns.
    queryClient.setQueryData<ClientRegistry[]>([QueryKeys.CLIENT_REGISTRIES], (prev) => {
      if (!prev) return [registry];
      const index = prev.findIndex((row) => row.id === registry.id);
      if (index === -1) return [registry, ...prev];
      return prev.map((row) => (row.id === registry.id ? registry : row));
    });
    setValue('clientRegistryId', registry.id, { shouldValidate: true });
  };

  // A stock 409 lists exactly which lines lack units — map each back onto its quantity field with
  // the real available count, so the admin can adjust in place (the backend is the guard).
  const applyStockConflicts = (conflicts: OrderStockConflictItem[]): void => {
    const current = getValues('lines');
    conflicts.forEach((conflict) => {
      // The (product, variation) PAIR — a short "Rojo" must not mark the "Azul" line too.
      const index = current.findIndex(
        (line) =>
          line.productId === conflict.productId &&
          (line.variantId ?? null) === (conflict.variantId ?? null),
      );
      if (index !== -1) {
        setError(`lines.${index}.quantity`, {
          message: t(`${KEY}.errors.lineUnavailable`, { available: conflict.available }),
        });
      }
    });
  };

  // The logistics half of a 409, worded from the SERVER's payload: which driver, when, and the gap
  // it actually configured. Returns undefined when the conflict was about something else (stock),
  // so the caller falls through to its normal inline/toast routing.
  const describeLogisticsConflict = (
    payload: OrderLogisticsConflictData | undefined,
  ): string | undefined => {
    if (payload?.selfOverlap) {
      return t(`${DKEY}.saveSelfOverlap`, { gap: gapText(payload.selfOverlap.gapMinutes) });
    }
    if (payload?.driverConflict) {
      return t(`${DKEY}.saveConflict`, {
        event: t(`${DKEY}.eventKind.${payload.driverConflict.kind}`),
        client: payload.driverConflict.clientName ?? '',
        driver: payload.driverConflict.driverName ?? '',
        time: formatDateTime(payload.driverConflict.at),
        gap: gapText(payload.driverConflict.gapMinutes),
      });
    }
    return undefined;
  };

  const onSubmit = (data: CreateOrderFormType): void => {
    if (isSaving) return;
    setFormError(undefined);
    const body = toCreateOrderBody(data);
    // Both flows share every failure path — the 400 contract and the 409 conflicts are identical,
    // because the endpoints validate against the same contract. Only the destination differs: a new
    // order lands on the agenda, an edited one returns to the order you were looking at.
    const onError = (error: unknown): void => {
      // A 409 says WHICH rule refused, and each one lands somewhere different: stock conflicts map
      // onto the offending lines' quantities, a logistics one is about the dates and gets its own
      // sentence in the banner (the generic "revisa los datos" would waste what the server told us).
      if (axios.isAxiosError(error) && getStatus(error) === 409) {
        const payload = (
          error.response?.data as {
            data?: { conflicts?: OrderStockConflictItem[] } & OrderLogisticsConflictData;
          }
        )?.data;
        if (payload?.conflicts?.length) applyStockConflicts(payload.conflicts);
        const logistics = describeLogisticsConflict(payload);
        if (logistics) {
          setFormError(logistics);
          return;
        }
      }
      // The discount ceiling is only knowable after the SERVER priced the lines (its catalog may have
      // moved since this form loaded): it lands on the discount itself, quoting the server's ceiling.
      const ceiling = axios.isAxiosError(error) && getStatus(error) === 400
        ? (error.response?.data as { data?: { discountExceedsTotal?: { maxDiscount: number } } })?.data
            ?.discountExceedsTotal
        : undefined;
      if (ceiling) {
        setError('discountAmount', {
          message: t(`${KEY}.errors.discountExceedsTotal`, {
            max: formatMoney(currencySymbol, ceiling.maxDiscount),
          }),
        });
        return;
      }
      const { inline, toast } = toFormError(error, t(`${KEY}.errors.submitFallback`));
      if (inline) setFormError(inline);
      if (toast) notify.error(toast);
    };

    if (isEdit) {
      updateOrder(
        { orderId: order.id, body },
        {
          onSuccess: (response) => {
            // The response IS the re-projected order (re-priced, re-derived actions, everything) —
            // seed the detail cache with it so arriving back shows the saved state immediately,
            // with no flash of the values we just replaced. The invalidations then re-sync from the
            // server in the background: the ORDER because a concurrent advance may have moved it,
            // and the AGENDA because its row shows this order's dates, client and total.
            const saved = response.data.data?.order;
            if (saved) queryClient.setQueryData([QueryKeys.ORDER, order.id], saved);
            void queryClient.invalidateQueries({ queryKey: [QueryKeys.ORDERS] });
            void queryClient.invalidateQueries({ queryKey: [QueryKeys.ORDER, order.id] });
            notify.success(t(`${EKEY}.successToast`), { title: t(`${EKEY}.successTitle`) });
            panelNavigate(`/panel/pedidos/${order.id}`);
          },
          onError,
        },
      );
      return;
    }
    createOrder(body, {
      onSuccess: () => {
        clearOrderDraft();
        void queryClient.invalidateQueries({ queryKey: [QueryKeys.ORDERS] });
        notify.success(t(`${KEY}.successToast`), { title: t(`${KEY}.successTitle`) });
        panelNavigate('/panel/pedidos');
      },
      onError,
    });
  };

  const requiredPatternsValue = useMemo(
    () => ({ requiredPatterns: createOrderRequiredPatterns }),
    [],
  );

  const isLoading = catalogQuery.isLoading || productsQuery.isLoading || registriesQuery.isLoading;
  const isFetching = catalogQuery.isFetching || productsQuery.isFetching || registriesQuery.isFetching;
  // Four distinct outcomes, each with the RIGHT affordance (never a blanket "retry"):
  //  - `requestError`  — a request actually failed (network / 5xx / …) → RETRY (+ the interceptor's
  //     own ambient notification already fired, per the app-wide error doctrine).
  //  - `configMissing` — every request SUCCEEDED but the seeded reference/preference data is empty
  //     (no event types / contact types) → this is a setup gap, not a failure to retry → route to
  //     PREFERENCES (bound later; Settings is the placeholder home).
  //  - `emptyProducts` — loaded fine but the catalog is empty → a friendly "create a product" nudge
  //     (you can't build an order without products). An empty REGISTRY list is NOT a blocker.
  //  - otherwise `form` — whose section cards skeleton-reveal until `dataReady`.
  const requestError = catalogQuery.isError || productsQuery.isError || registriesQuery.isError;
  const catalogUsable = isReady(catalog);
  const configMissing = !isLoading && !requestError && !catalogUsable;
  const dataReady = !isLoading && !requestError && catalogUsable;
  useEffect(() => {
    if (dataReady) linesSettled.current = true;
  }, [dataReady]);
  const emptyProducts = dataReady && products.length === 0;
  const refetchAll = (): void => {
    void catalogQuery.refetch();
    void productsQuery.refetch();
    void registriesQuery.refetch();
  };

  const targetView: OrderFormView = requestError
    ? 'error'
    : configMissing
      ? 'config'
      : emptyProducts
        ? 'emptyProducts'
        : 'form';
  const viewRoot = useRef<HTMLDivElement>(null);
  const renderedView = useOrderViewSwap(targetView, viewRoot);

  // The estimate's currency comes from the first PICKED product — never a hardcoded symbol. Before
  // anything is picked there is no currency to name and the estimate is zero, so it renders bare
  // rather than asserting a currency the order has not chosen yet (owner rule 2026-08-04: no view
  // hardcodes "Q"; every amount wears the symbol of the row it came from).
  const currencySymbol = currencyOf(lineValues, productsById);
  // The days the rental lines are priced for — the AGREED figure when the field holds a valid one,
  // else the window's own count (exactly the API's `resolveBilledDays`) — and the window's count on
  // its own, which the field's hint offers back when the two differ.
  const billedDays = effectiveBilledDays({ deliveryAt, pickupAt, billedDays: billedDaysRaw, anyRental });
  const windowDays = windowDaysFromStrings(deliveryAt, pickupAt);
  // The money breakdown: the products subtotal on its own, the delivery fee, the discount, and the
  // total the client pays.
  const linesSubtotal = estimateOrderTotal(
    lineValues.flatMap((line) =>
      line.productId != null
        ? [{ productId: line.productId, variantId: line.variantId, quantity: line.quantity }]
        : [],
    ),
    productsById,
    billedDays,
    0,
  );
  const deliveryFee = parseMoney(deliveryAmountRaw) ?? 0;
  const gross = Math.round((linesSubtotal + deliveryFee) * 100) / 100;
  const discount = parseMoney(discountAmountRaw) ?? 0;
  const estimate = applyDiscount(gross, discount);
  // The % helper's text is FORM-ONLY and remembers the gross it was typed against: once the lines or
  // the fee move, the percentage it shows would describe a different order, so it simply stops
  // showing (derived — nothing to clear). The stored value is always the AMOUNT.
  // Likewise once the amount is typed by hand: the percentage it no longer matches disappears.
  const percentShown =
    discountPercent && discountPercent.gross === gross && discountPercent.amount === discountAmountRaw
      ? discountPercent.text
      : '';
  const onDiscountPercent = (text: string): void => {
    const amount = discountFromPercent(text, gross) ?? '';
    setDiscountPercent({ text, gross, amount });
    setValue('discountAmount', amount, { shouldValidate: true, shouldDirty: true, shouldTouch: true });
  };
  // The refundable guarantee the picked rentals carry — collected APART from the order and given
  // back at pickup, so it is shown beside the total and never added into it.
  const depositTotal = estimateDepositTotal(
    lineValues.flatMap((line) =>
      line.productId != null
        ? [{ productId: line.productId, variantId: line.variantId, quantity: line.quantity }]
        : [],
    ),
    productsById,
  );

  // Saved-data quick-fill: the selected client's contacts/addresses become picker options that fill
  // the (always-editable) snapshot fields. The picker's value is DERIVED from the current text —
  // matching a saved row shows it, editing to a one-off shows the placeholder — so there's no
  // convergent effect to keep in sync.
  const selectedRegistry = clientRegistryId != null ? registriesById.get(clientRegistryId) : undefined;
  // A saved item matches (and the picker auto-selects it) only when EVERY field lines up — the
  // contact's type AND value, the address's text AND zone. Changing any one flips it to "custom".
  const savedContactId = selectedRegistry?.contacts.find(
    (c) => c.value === deliveryContactValue && c.contactType.id === deliveryContactTypeId,
  )?.id;
  const savedAddressId = selectedRegistry?.addresses.find(
    (a) => a.address === deliveryAddressValue && (a.zone?.id ?? null) === deliveryZoneId,
  )?.id;
  const contactKind = contactChannelKind(deliveryContactTypeId);
  const pickSavedContact = (value: string): void => {
    const contact = selectedRegistry?.contacts.find((c) => String(c.id) === value);
    if (contact) {
      setValue('deliveryContact', contact.value, { shouldValidate: true });
      setValue('deliveryContactTypeId', contact.contactType.id);
    }
  };
  const pickSavedAddress = (value: string): void => {
    const address = selectedRegistry?.addresses.find((a) => String(a.id) === value);
    if (!address) return;
    setValue('deliveryAddress', address.address, { shouldValidate: true });
    setValue('deliveryZoneId', address.zone?.id ?? null);
    // The pin and the arrival instructions travel with the text — see the prefill effect. A saved
    // address without them CLEARS what was there, so the order never keeps details belonging to a
    // different place.
    setValue('deliveryCoords', address.coords ?? null);
    setValue('deliveryInstructions', address.instructions ?? '');
    const fee = address.domicilePrice ?? address.zone?.deliveryFee;
    if (fee != null) setValue('deliveryAmount', String(fee), { shouldValidate: true });
  };
  // Choosing a delivery zone (for a one-off venue) suggests that zone's fee — editable afterwards.
  const pickDeliveryZone = (value: string): void => {
    const zoneId = value === '' ? null : Number(value);
    setValue('deliveryZoneId', zoneId);
    /* v8 ignore next -- `?? []`: the catalog is always loaded before the zone select is interactive */
    const fee = (catalog?.zones ?? []).find((z) => z.id === zoneId)?.deliveryFee;
    if (fee != null) setValue('deliveryAmount', String(fee), { shouldValidate: true });
  };

  // The orders the driver's day is already taken by — the thing the admin may want to open, one
  // link per ORDER (its delivery and its collection can both clash), named by its client. Empty for
  // a self-overlap: there is no other order to look at, only two dates to move.
  const clashingOrders = [
    ...new Map((driver?.conflicts ?? []).map((conflict) => [conflict.orderId, conflict.clientName])),
  ];

  // The "why isn't everything available" card: every pool the order touches that has something to
  // explain. Only where the cap is real — an order that reserves nothing has nothing to explain.
  const windowKey = `${deliveryAt}|${pickupAt}`;
  const stockEntries = enforcesStock
    ? stockConflictEntries(
        lineValues,
        removedPairs.window === windowKey ? removedPairs.pairs : [],
        availability,
        holds,
        productsById,
      )
    : [];

  // Every (product, variation) PAIR a line already holds — a line's identity. A product without
  // variations is its own single pair (`stockKey(id)`).
  const usedPairs = new Set(
    lineValues.flatMap((line) =>
      line.productId != null ? [stockKey(line.productId, line.variantId)] : [],
    ),
  );
  // The picker offers ALL products (rent + sale) — the order's kind is DERIVED from what's picked (any
  // rental line ⇒ a pickup is required); no upfront mode fork. Already-picked products are hidden. The
  // dropdown shows the product's name beside its COVER photo (the grid tile's, so the admin picks by
  // sight what they browse by sight); the takeable amount lives as a quiet hint under its quantity.
  //
  // Nothing takeable ⇒ NOT OFFERED (owner decision 2026-08-26). Listing a sold-out product only to
  // reject it the moment a quantity is typed makes the admin do the work of discovering what is
  // unavailable, one product at a time, in front of a client. The exception is a product the line
  // ALREADY holds: hiding that would silently empty the select and lose what was picked — the
  // quantity's own error says why it cannot stay.
  // `takeableFor` answers `undefined` for UNKNOWN — a rental with no pickup chosen yet, or a product
  // carrying no baseline. Unknown is not zero, so it stays on offer: refusing to list something we
  // simply have not measured would hide half the catalogue until the dates are filled in.
  //
  // With VARIATIONS the unit of offer is the pair: a product stays on offer while SOME variation of
  // it is still unused by the other lines and takeable — the tablecloth leaves the list only once
  // every colour is either picked or gone.
  const pairOfferable = (productId: number, variantId?: number): boolean => {
    if (!enforcesStock) return true;
    const takeable = takeableFor(productId, variantId, availability, productsById);
    return takeable === undefined || takeable > 0;
  };
  /** The pairs of `product` a NEW pick could still take (unused + offerable). */
  const freePairs = (product: Product): number =>
    hasVariants(product)
      ? (product.variants as ProductVariant[]).filter(
          (variant) =>
            !usedPairs.has(stockKey(product.id, variant.id)) && pairOfferable(product.id, variant.id),
        ).length
      : !usedPairs.has(stockKey(product.id)) && pairOfferable(product.id)
        ? 1
        : 0;
  const optionsFor = (currentId: number | null | undefined) =>
    products
      .filter((product) => product.id === currentId || freePairs(product) > 0)
      .map((product) => ({ value: product.id, label: product.name, imageUrl: productCoverUrl(product) }));
  // "Agregar producto" is capped by what could actually be added, not by the raw catalog — otherwise
  // the button stays enabled and opens a select with nothing in it. The free pairs are counted
  // against the lines still WAITING for one (no product yet, or a product whose variation is not
  // chosen — each of those will take one of them).
  const waitingLines = lineValues.filter((line) => {
    if (line.productId == null) return true;
    const product = productsById.get(line.productId);
    return product !== undefined && hasVariants(product) && !variantFor(product, line.variantId);
  }).length;
  const canAddLine = waitingLines < products.reduce((sum, product) => sum + freePairs(product), 0);
  // The takeable ceiling for a line's PAIR — the window amount once probed, else the variation's (or
  // product's) current availability. It feeds the resolver's per-line cap and the hint under the
  // field, and it must be ABSENT wherever the cap isn't real: on an order that reserves nothing
  // there is no ceiling, and the hint would otherwise quote a number that is not one. A product with
  // variations has no figure of its own to quote until the variation is chosen.
  // A SHARED-stock product's variations draw on one pool, so the figure is what the OTHER lines of that
  // pool leave over (`index` = this line).
  const availableFor = (
    line: { productId: number | null; variantId: number | null } | undefined,
    index: number,
  ): number | undefined => {
    if (line?.productId == null || !enforcesStock) return undefined;
    const product = productsById.get(line.productId);
    if (product && hasVariants(product) && line.variantId == null) return undefined;
    const takeable = takeableFor(line.productId, line.variantId, availability, productsById);
    if (takeable === undefined || !product?.sharedStock) return takeable;
    const pool = poolKeyOf(product, line.productId, line.variantId);
    const others = lineValues.reduce(
      (sum, other, at) =>
        at !== index && other.productId != null && poolKeyOf(product, other.productId, other.variantId) === pool
          ? sum + (parseLineQuantity(other.quantity) ?? 0)
          : sum,
      0,
    );
    return Math.max(0, takeable - others);
  };
  // A quiet hint under the quantity: how many of the picked product are takeable (the window amount
  // once dated, else its general availability). Empty until a product is chosen — and the field's own
  // "only N available" error replaces it — so the number surfaces once, right where it's relevant.
  const availabilityHint = (
    line: { productId: number | null; variantId: number | null } | undefined,
    index: number,
  ): string => {
    const amount = availableFor(line, index);
    if (amount == null) return '';
    return amount === 0 ? t(`${KEY}.availability.soldOut`) : t(`${KEY}.availability.count`, { count: amount });
  };
  // May line `index` take `variant`? Its own variation always; any other only while no other line
  // holds that pair and it is offerable.
  const selectableFor =
    (index: number, product: Product) =>
    (variant: ProductVariant): boolean =>
      variant.id === lineValues[index]?.variantId ||
      (!usedPairs.has(stockKey(product.id, variant.id)) && pairOfferable(product.id, variant.id));

  // One option select changed: the picks cascade (later picks that no longer lead anywhere clear),
  // and a COMPLETE set resolves to its variation — else the line holds no variation yet. The error
  // is re-checked only when it can CLEAR or is already showing: half-way through picking a colour
  // and a size, "elige la variación" would be nagging, not help.
  const pickLineValue = (index: number, product: Product, optionIndex: number, raw: string): void => {
    const line = getValues(`lines.${index}`);
    const picks = nextPicks(
      product,
      currentPicks(product, line),
      optionIndex,
      raw === '' ? null : Number(raw),
      selectableFor(index, product),
    );
    const match = matchVariant(product, picks);
    setValue(`lines.${index}.pickedValues`, picks);
    const variantPath = `lines.${index}.variantId` as const;
    setValue(variantPath, match?.id ?? null, {
      shouldValidate: match !== undefined || getFieldState(variantPath).invalid,
    });
    // The quantity's live cap is per variation — re-check it once the admin has typed one.
    if (getFieldState(`lines.${index}.quantity`).isTouched) void trigger(`lines.${index}.quantity`);
  };

  // The section cards' bodies skeleton-reveal until every query has landed (a warm cache reveals
  // instantly). `loading` is per-section; the cards cascade via `SECTION_REVEAL_STEP`.
  const revealing = !dataReady;

  return (
    <div ref={viewRoot} className="flex w-full flex-1 flex-col">
      {isLoading && <span role="status" aria-label={t(`${KEY}.loading`)} className="sr-only" />}

      {renderedView === 'error' ? (
        // A REAL request failure → retry (the interceptor already surfaced an ambient notice).
        <div className="reveal-block flex flex-1 flex-col">
          <ProductsStatus
            tone="error"
            title={t(`${KEY}.loadError.title`)}
            description={t(`${KEY}.loadError.description`)}
            action={
              <Button
                variant="soft"
                color={SECONDARY_COLOR}
                size="sm"
                loading={isFetching}
                startIcon={<HiOutlineArrowPath className="size-4" />}
                onClick={refetchAll}
              >
                {t(`${KEY}.loadError.retry`)}
              </Button>
            }
          />
        </div>
      ) : renderedView === 'config' ? (
        // Requests SUCCEEDED but the seeded reference data is missing — a setup gap, not a failure
        // to retry. Route to preferences (bound later; Settings is the placeholder home).
        <div className="reveal-block flex flex-1 flex-col">
          <ProductsStatus
            tone="config"
            title={t(`${KEY}.configMissing.title`)}
            description={t(`${KEY}.configMissing.description`)}
            action={<PreferencesCta />}
          />
        </div>
      ) : renderedView === 'emptyProducts' ? (
        // NOT an error — there's simply nothing to order yet. Friendly nudge to the catalog.
        <div className="reveal-block flex flex-1 flex-col">
          <ProductsStatus
            tone="empty"
            title={t(`${KEY}.emptyProducts.title`)}
            description={t(`${KEY}.emptyProducts.description`)}
            action={
              <Button
                size="sm"
                startIcon={<HiOutlinePlus className="size-4" />}
                onClick={() => panelNavigate('/panel/productos/nuevo')}
              >
                {t(`${KEY}.emptyProducts.action`)}
              </Button>
            }
          />
        </div>
      ) : (
        <RequiredPatternsContext.Provider value={requiredPatternsValue}>
          <FormProvider {...methods}>
            {/* `noValidate` for the same reason the preferences forms carry it: the browser's own
                constraint validation would block the submit with an untranslated bubble, and the
                mirrored message — plus the `touched` flip that reveals it — would never run. The
                numeric fields no longer declare bounds, but the `datetime-local` pickers still
                report `badInput` for a half-typed date, which is exactly that case. */}
            <form
              id={FORM_ID}
              noValidate
              onSubmit={handleSubmit(onSubmit)}
              aria-busy={isLoading}
              className="flex flex-col gap-6"
            >
              {/* The order SKETCH — the cart — always kept, so the note offers to empty it but
                  never to switch it off. */}
              <FormDraftNote
                visible={showDraftNote}
                onDiscard={discardDraft}
                restoredLabel={t('modules.panel.orderSketch.restored')}
                discardLabel={t('modules.panel.orderSketch.discard')}
                canDisable={false}
              />

              {/* CLIENT — pick a walk-in registry or create one inline. */}
              <Section title={t(`${KEY}.sections.client.title`)} description={t(`${KEY}.sections.client.description`)}>
                <SectionReveal loading={revealing} skeleton={<BodySkeleton rows={1} />}>
                  <div className="reveal-item flex flex-col gap-3 sm:flex-row sm:items-start">
                    <div className="min-w-0 flex-1">
                      <CustomSelectForm<CreateOrderFormType>
                        id="order-client"
                        name="clientRegistryId"
                        label={t(`${KEY}.fields.clientLabel`)}
                        placeholderOption={
                          registries.length === 0
                            ? t(`${KEY}.fields.clientEmpty`)
                            : t(`${KEY}.fields.clientPlaceholder`)
                        }
                        options={registries.map((r) => ({ value: r.id, label: r.name }))}
                      />
                    </div>
                    {/* ONE button, two acts: with a client chosen it EDITS that client, otherwise it
                        creates one. The admin is already looking at the client here, so sending them
                        to a separate screen to fix a phone number would be the long way round. */}
                    <Button
                      variant="soft"
                      color={SECONDARY_COLOR}
                      size="sm"
                      startIcon={
                        selectedRegistry ? (
                          <HiOutlinePencilSquare className="size-4" />
                        ) : (
                          <HiOutlineUserPlus className="size-4" />
                        )
                      }
                      onClick={() => setRegistryModalOpen(true)}
                      className="shrink-0 sm:mt-0.5"
                    >
                      {t(selectedRegistry ? `${KEY}.actions.editClient` : `${KEY}.actions.newClient`)}
                    </Button>
                  </div>
                </SectionReveal>
              </Section>

              {/* EVENT + DATES — always both dates (set them before products if you like). Pickup is
                  REQUIRED only when the order carries a rental; ignored for a purchase-only order. */}
              <Section title={t(`${KEY}.sections.event.title`)} description={t(`${KEY}.sections.event.description`)}>
                <SectionReveal loading={revealing} delaySeconds={SECTION_REVEAL_STEP} skeleton={<BodySkeleton rows={2} />}>
                  <div className="flex flex-col gap-5">
                    <div className="reveal-item">
                      <CustomSelectForm<CreateOrderFormType>
                        id="order-event-type"
                        name="eventTypeId"
                        label={t(`${KEY}.fields.eventTypeLabel`)}
                        placeholderOption={t(`${KEY}.fields.eventTypePlaceholder`)}
                        options={(catalog?.eventTypes ?? []).map((e) => ({ value: e.id, label: e.name }))}
                      />
                    </div>
                    <div className="reveal-item grid gap-5 sm:grid-cols-2">
                      <CustomInputForm<CreateOrderFormType>
                        id="order-delivery-at"
                        name="deliveryAt"
                        type="datetime-local"
                        // CREATE: never a past delivery (the admin's one date rule) — the schema and
                        // the backend also guard it; this just stops the native picker offering
                        // earlier slots. EDIT: no floor at all — an order being corrected may be
                        // moved anywhere, so the picker must not fight the rule the schema drops.
                        {...(!isEdit && { min: nowDateTimeLocal() })}
                        label={t(`${KEY}.fields.deliveryAtLabel`)}
                        aria-label={t(`${KEY}.fields.deliveryAtLabel`)}
                      />
                      <CustomInputForm<CreateOrderFormType>
                        id="order-pickup-at"
                        name="pickupAt"
                        type="datetime-local"
                        min={deliveryAt || undefined}
                        optionalLabel={!anyRental}
                        label={t(`${KEY}.fields.pickupAtLabel`)}
                        aria-label={t(`${KEY}.fields.pickupAtLabel`)}
                        instructions={t(`${KEY}.fields.pickupAtHint`)}
                      />
                    </div>
                    {/* The BILLED days — only where something is rented (a purchase bills once).
                        Filled for the admin (by the dates, or by their own default) and always
                        editable; when it no longer matches the dates, the way back is one tap. */}
                    {/* The fold clips, and a floating label paints ABOVE its box — so the content
                        carries `pt-field` for it, and the wrapper's `-mt-field` hands that space
                        back to the column's gap. Folded, `-mt-1` swallows the remaining 4px. */}
                    <div className="reveal-item -mt-field">
                    <Collapse open={anyRental} closedClassName="-mt-1">
                      {anyRental && (
                        <div className="flex flex-col gap-1 pt-field">
                          <div className="sm:max-w-[calc(50%-0.625rem)]">
                            <CustomInputForm<CreateOrderFormType>
                              id="order-billed-days"
                              name="billedDays"
                              {...integerInput}
                              label={t(`${KEY}.fields.billedDaysLabel`)}
                              aria-label={t(`${KEY}.fields.billedDaysLabel`)}
                              placeholder={windowDays !== undefined ? String(windowDays) : undefined}
                              instructions={
                                fixedBilledDays !== null
                                  ? t(`${KEY}.fields.billedDaysHintFixed`, { count: fixedBilledDays })
                                  : t(`${KEY}.fields.billedDaysHintAuto`)
                              }
                            />
                          </div>
                          <Collapse
                            open={windowDays !== undefined && parseBilledDays(billedDaysRaw) !== windowDays}
                          >
                            {windowDays !== undefined && (
                              // `p-0.5`: the fold clips, and the focus ring paints outside the button.
                              <div className="p-0.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setValue('billedDays', String(windowDays), {
                                      shouldValidate: true,
                                      shouldDirty: true,
                                    })
                                  }
                                  className="rounded-chip px-2 py-1 text-sm font-medium text-charcoal/70 underline decoration-charcoal/30 underline-offset-4 transition-[color,background-color] duration-150 hover:bg-charcoal/[0.04] hover:text-charcoal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-magenta"
                                >
                                  {t(`${KEY}.fields.billedDaysUseWindow`, { count: windowDays })}
                                </button>
                              </div>
                            )}
                          </Collapse>
                        </div>
                      )}
                    </Collapse>
                    </div>
                    {/* The date fields already carry the message; this only offers the way OUT of
                        it — the admin can look at the orders that are in the way, each named by
                        its client. Rendered only for a real conflict with an order (a
                        self-overlap has nothing to open). */}
                    {clashingOrders.length > 0 && (
                      <div className="reveal-item flex flex-wrap gap-x-2 gap-y-1">
                        {clashingOrders.map(([orderId, clientName]) => (
                          <button
                            key={orderId}
                            type="button"
                            onClick={() => panelNavigate(`/panel/pedidos/${orderId}`)}
                            className="rounded-chip px-2 py-1 text-left text-sm font-medium text-charcoal/70 underline decoration-charcoal/30 underline-offset-4 transition-[color,background-color] duration-150 hover:bg-charcoal/[0.04] hover:text-charcoal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-magenta"
                          >
                            {clientName
                              ? t(`${DKEY}.viewClientOrder`, { client: clientName })
                              : t(`${DKEY}.viewOrder`)}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </SectionReveal>
              </Section>

              {/* PRODUCTS — the lines. */}
              <Section title={t(`${KEY}.sections.lines.title`)} description={t(`${KEY}.sections.lines.description`)}>
                <SectionReveal loading={revealing} delaySeconds={SECTION_REVEAL_STEP * 3} skeleton={<BodySkeleton rows={2} />}>
                  <div className="reveal-item flex flex-col gap-5">
                    {/* Eases in once the last line has slid out (and away as the first arrives),
                        instead of popping into the space the line just closed. `-mb-5` swallows
                        the column gap it owns while folded. */}
                    <Collapse open={lines.fields.length === 0} closedClassName="-mb-5">
                      {lines.fields.length === 0 && (
                        <p className="text-sm text-charcoal/45">{t(`${KEY}.lines.empty`)}</p>
                      )}
                    </Collapse>
                    {lines.fields.map((row, index) => {
                      // Live per-line price: unit (rent/sale) and subtotal (unit × qty × billed days
                      // for a Día rental; once otherwise) — shown once a product is picked.
                      const lineProduct =
                        lineValues[index]?.productId != null
                          ? productsById.get(lineValues[index].productId)
                          : undefined;
                      const lineQty = parseLineQuantity(lineValues[index]?.quantity ?? '') ?? 0;
                      const lineVariant = lineProduct
                        ? variantFor(lineProduct, lineValues[index]?.variantId)
                        : undefined;
                      // `?? []`: a product with variations declares its options.
                      /* v8 ignore start */
                      const lineOptions =
                        lineProduct && hasVariants(lineProduct) ? (lineProduct.options ?? []) : [];
                      /* v8 ignore stop */
                      const picks =
                        lineProduct && lineOptions.length > 0
                          ? currentPicks(lineProduct, {
                              /* v8 ignore next -- `?? null`: RHF yields a value for every rendered row */
                              variantId: lineValues[index]?.variantId ?? null,
                              pickedValues: lineValues[index]?.pickedValues,
                            })
                          : [];
                      const variantError = (
                        formErrors.lines as unknown as
                          | ({ variantId?: { message?: string } } | undefined)[]
                          | undefined
                      )?.[index]?.variantId?.message;
                      return (
                        <LineRow
                          key={row.id}
                          entrance={lineEntrance}
                          onRegister={(el) => {
                            if (el) lineRowRefs.current.set(row.id, el);
                            else lineRowRefs.current.delete(row.id);
                          }}
                        >
                          {/* WHICH one, at a glance — the comprobante's line photo, live. It follows
                              the picks (the product's cover, then the colour as soon as one is
                              chosen) and never cuts: every change is a cross-fade, and a cleared
                              product fades back to the empty tile. The slot is there from the
                              start, so a photo arriving moves nothing. `-mt-*` lifts its top to the
                              floated label's, so the photo spans label + field. */}
                          <CrossfadeImage
                            src={lineProduct ? linePhotoUrl(lineProduct, picks) : null}
                            empty={lineProduct === undefined}
                            className="-mt-2 size-12 rounded-control ring-1 ring-black/[0.04] @min-[30rem]:-mt-3 @min-[30rem]:size-14"
                          />
                          <div className="@container flex min-w-0 flex-1 flex-col">
                            {/* Below `sm` these stack, and the quantity field's label would land on
                                the product select's availability hint — hence `gap-y-field`, while
                                the columns keep their tighter gap. */}
                            <div className="grid gap-x-3 gap-y-field sm:grid-cols-[minmax(0,1fr)_minmax(0,130px)]">
                              {/* Photo rows, not a native select: only Chromium's customizable picker
                                  can put an image in an <option>, and the phones are exactly the
                                  ones that could not. */}
                              <ImageSelectForm<CreateOrderFormType>
                                id={`order-line-product-${index}`}
                                name={`lines.${index}.productId`}
                                label={t(`${KEY}.fields.lineProductLabel`)}
                                placeholderOption={t(`${KEY}.fields.lineProductPlaceholder`)}
                                options={optionsFor(lineValues[index]?.productId)}
                              />
                              <CustomInputForm<CreateOrderFormType>
                                id={`order-line-quantity-${index}`}
                                name={`lines.${index}.quantity`}
                                // Whole units, digits-only keypad, no `min`/`max`/`step`: the cap is
                                // the LIVE availability one (`appendLineAvailabilityErrors` + the
                                // hint below), which is a moving number the browser cannot know and
                                // would only block the submit over, in its own untranslated words.
                                {...integerInput}
                                instructions={availabilityHint(lineValues[index], index)}
                                label={t(`${KEY}.fields.lineQuantityLabel`)}
                                aria-label={t(`${KEY}.fields.lineQuantityLabel`)}
                              />
                            </div>
                            {/* The VARIATION: one select per option, cascading (each offers only
                                the values the earlier picks still lead to). They measure the LINE,
                                not the window — one column on a phone-width line, then two or
                                three — and `gap-y-field`/`mt-field` clear each floating label. */}
                            {/* They APPEAR and LEAVE with the product (Collapse — the last selects stay
                                painted while the row closes), and a switch between two products
                                with options eases the block's height (LineVariationPicks). The
                                spacing is padding INSIDE the fold, so a closed block takes none. */}
                            <Collapse open={lineProduct !== undefined && lineOptions.length > 0}>
                            {lineProduct && lineOptions.length > 0 && (
                              <LineVariationPicks productId={lineProduct.id}>
                                <div className="grid gap-x-3 gap-y-field @min-[26rem]:grid-cols-2 @min-[40rem]:grid-cols-3">
                                  {lineOptions.map((option, optionIndex) => (
                                    <div key={option.id} className="min-w-0">
                                      <CustomSelect
                                        id={`order-line-${index}-option-${option.id}`}
                                        label={option.name}
                                        placeholderOption={t(`${KEY}.fields.lineOptionPlaceholder`, {
                                          option: option.name,
                                        })}
                                        error={Boolean(variantError)}
                                        value={picks[optionIndex] ?? ''}
                                        onChange={(event) =>
                                          pickLineValue(index, lineProduct, optionIndex, event.target.value)
                                        }
                                        options={valueChoices(
                                          lineProduct,
                                          picks,
                                          optionIndex,
                                          selectableFor(index, lineProduct),
                                        ).map((value) => ({ value: value.id, label: value.name }))}
                                      />
                                    </div>
                                  ))}
                                </div>
                                <AnimatedMessage
                                  id={`order-line-${index}-variant-error`}
                                  errorMessage={variantError}
                                />
                              </LineVariationPicks>
                            )}
                            </Collapse>
                            <LineSubtotalNote
                              product={lineProduct}
                              variant={lineVariant}
                              quantity={lineQty}
                              billedDays={billedDays}
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => removeLine(row.id)}
                            aria-label={t(`${KEY}.actions.removeLine`)}
                            className="mt-1.5 grid size-9 shrink-0 cursor-pointer place-items-center rounded-chip text-charcoal/45 transition-[color,background-color,box-shadow] duration-200 hover:bg-red-50 hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-magenta"
                          >
                            <HiOutlineTrash aria-hidden className="size-4.5" />
                          </button>
                        </LineRow>
                      );
                    })}
                    <div className="self-start">
                      <Button
                        variant="soft"
                        color={SECONDARY_COLOR}
                        size="sm"
                        disabled={!canAddLine}
                        startIcon={<HiOutlinePlus className="size-4" />}
                        onClick={() => {
                          // The row this click mounts follows itself into view (`LineEntrance`).
                          followAddedLine.current = true;
                          lines.append(
                            {
                              productId: null as unknown as number,
                              variantId: null,
                              pickedValues: [],
                              quantity: '',
                              isRental: false,
                            },
                            { shouldFocus: false },
                          );
                        }}
                      >
                        {t(`${KEY}.actions.addLine`)}
                      </Button>
                    </div>
                    {/* WHY the figures are what they are: which orders (by client) hold the other
                        units for these dates and for what reason. Informative — the order can still
                        be created with whatever is free. */}
                    <OrderStockConflicts
                      entries={stockEntries}
                      onViewOrder={(orderId) => panelNavigate(`/panel/pedidos/${orderId}`)}
                    />
                  </div>
                </SectionReveal>
              </Section>

              {/* DELIVERY snapshot — prefilled from the client, editable for one-off venues. */}
              <Section title={t(`${KEY}.sections.delivery.title`)} description={t(`${KEY}.sections.delivery.description`)}>
                <SectionReveal loading={revealing} delaySeconds={SECTION_REVEAL_STEP * 4} skeleton={<BodySkeleton rows={3} />}>
                  <div className="flex flex-col gap-5">
                    {/* Who HANDLES the delivery — the deliverable staff (Admin + Driver), defaulting
                        to the creating admin, so the order is never unassigned. */}
                    <div className="reveal-item">
                      <CustomSelectForm<CreateOrderFormType>
                        id="order-assigned-user"
                        name="assignedUserId"
                        label={t(`${KEY}.fields.assignToLabel`)}
                        placeholderOption={t(`${KEY}.fields.assignToPlaceholder`)}
                        options={(catalog?.assignableUsers ?? []).map((u) => ({
                          value: u.id,
                          label: `${u.name} · ${u.role}`,
                        }))}
                      />
                      <p className="mt-1 px-2 text-xs text-charcoal/45">{t(`${KEY}.fields.assignToHint`)}</p>
                    </div>
                    <div className="reveal-item">
                      <CustomInputForm<CreateOrderFormType>
                        id="order-delivery-name"
                        name="deliveryName"
                        type="text"
                        label={t(`${KEY}.fields.deliveryNameLabel`)}
                        placeholder={t(`${KEY}.fields.deliveryNamePlaceholder`)}
                        aria-label={t(`${KEY}.fields.deliveryNameLabel`)}
                      />
                    </div>
                    {selectedRegistry && selectedRegistry.contacts.length > 0 && (
                      <div className="reveal-item">
                        <CustomSelect
                          id="order-saved-contact"
                          optionalLabel
                          label={t(`${KEY}.fields.savedContactLabel`)}
                          placeholderOption={t(`${KEY}.fields.savedCustom`)}
                          value={savedContactId ?? ''}
                          onChange={(e) => pickSavedContact(e.target.value)}
                          options={selectedRegistry.contacts.map((c) => ({
                            value: c.id,
                            label: `${c.contactType.name}: ${c.value}`,
                          }))}
                        />
                      </div>
                    )}
                    {/* Contact channel (icon + keyboard) + the value — default from the client, editable. */}
                    <div className="reveal-item grid gap-5 sm:grid-cols-[minmax(0,190px)_minmax(0,1fr)]">
                      <CustomSelectForm<CreateOrderFormType>
                        id="order-delivery-contact-type"
                        name="deliveryContactTypeId"
                        optionalLabel
                        label={t(`${KEY}.fields.deliveryContactTypeLabel`)}
                        placeholderOption={t(`${KEY}.fields.deliveryContactTypePlaceholder`)}
                        options={(catalog?.contactTypes ?? []).map((c) => ({ value: c.id, label: c.name }))}
                      />
                      <CustomInputForm<CreateOrderFormType>
                        id="order-delivery-contact"
                        name="deliveryContact"
                        type="text"
                        inputMode={CHANNEL_INPUT_MODE[contactKind]}
                        icon={<ContactChannelIcon kind={contactKind} />}
                        label={t(`${KEY}.fields.deliveryContactLabel`)}
                        placeholder={t(`${KEY}.fields.deliveryContactPlaceholder`)}
                        aria-label={t(`${KEY}.fields.deliveryContactLabel`)}
                      />
                    </div>
                    {selectedRegistry && selectedRegistry.addresses.length > 0 && (
                      <div className="reveal-item">
                        <CustomSelect
                          id="order-saved-address"
                          optionalLabel
                          label={t(`${KEY}.fields.savedAddressLabel`)}
                          placeholderOption={t(`${KEY}.fields.savedCustom`)}
                          value={savedAddressId ?? ''}
                          onChange={(e) => pickSavedAddress(e.target.value)}
                          options={selectedRegistry.addresses.map((a) => ({
                            value: a.id,
                            label: a.address,
                          }))}
                        />
                      </div>
                    )}
                    <div className="reveal-item">
                      <CustomTextareaForm<CreateOrderFormType>
                        id="order-delivery-address"
                        name="deliveryAddress"
                        autoGrow
                        label={t(`${KEY}.fields.deliveryAddressLabel`)}
                        placeholder={t(`${KEY}.fields.deliveryAddressPlaceholder`)}
                        aria-label={t(`${KEY}.fields.deliveryAddressLabel`)}
                      />
                    </div>
                    {/* How to get IN once there — prefilled from the client's saved address, then
                        owned by the order (a venue's gate is often specific to THIS event). It is
                        the one delivery field the DRIVER reads, so it sits with the address. */}
                    <div className="reveal-item">
                      <CustomTextareaForm<CreateOrderFormType>
                        id="order-delivery-instructions"
                        name="deliveryInstructions"
                        autoGrow
                        optionalLabel
                        label={t(`${KEY}.fields.deliveryInstructionsLabel`)}
                        placeholder={t(`${KEY}.fields.deliveryInstructionsPlaceholder`)}
                        aria-label={t(`${KEY}.fields.deliveryInstructionsLabel`)}
                      />
                    </div>
                    {/* The OPTIONAL pin, directly under the text it belongs to — the two describe
                        the same place, and separating them would invite them to disagree. */}
                    <div className="reveal-item">
                      <LocationField
                        id="order-delivery-coords"
                        value={deliveryCoords ?? undefined}
                        onChange={(coords) => setValue('deliveryCoords', coords ?? null)}
                        addressText={deliveryAddressValue}
                      />
                    </div>
                    {/* Delivery zone (for a one-off venue) — suggests the zone's fee, editable below. */}
                    <div className="reveal-item">
                      <CustomSelect
                        id="order-delivery-zone"
                        optionalLabel
                        label={t(`${KEY}.fields.deliveryZoneLabel`)}
                        placeholderOption={t(`${KEY}.fields.deliveryZonePlaceholder`)}
                        value={deliveryZoneId ?? ''}
                        onChange={(e) => pickDeliveryZone(e.target.value)}
                        options={(catalog?.zones ?? []).map((z) => ({ value: z.id, label: z.name }))}
                      />
                      <p className="mt-1 px-2 text-xs text-charcoal/45">{t(`${KEY}.fields.deliveryZoneHint`)}</p>
                    </div>
                    <div className="reveal-item">
                      <CustomTextareaForm<CreateOrderFormType>
                        id="order-comment"
                        name="comment"
                        autoGrow
                        optionalLabel
                        label={t(`${KEY}.fields.commentLabel`)}
                        placeholder={t(`${KEY}.fields.commentPlaceholder`)}
                        aria-label={t(`${KEY}.fields.commentLabel`)}
                      />
                    </div>
                  </div>
                </SectionReveal>
              </Section>

              {/* MONEY — the admin-set delivery fee + optional deposit, and the live estimate. */}
              <Section title={t(`${KEY}.sections.money.title`)} description={t(`${KEY}.sections.money.description`)}>
                <SectionReveal loading={revealing} delaySeconds={SECTION_REVEAL_STEP * 5} skeleton={<BodySkeleton rows={2} />}>
                  <div className="flex flex-col gap-5">
                    <div className="reveal-item grid gap-5 sm:grid-cols-2">
                      <CustomInputForm<CreateOrderFormType>
                        id="order-delivery-amount"
                        name="deliveryAmount"
                        {...decimalInput}
                        optionalLabel
                        label={t(`${KEY}.fields.deliveryAmountLabel`)}
                        placeholder={t(`${KEY}.fields.moneyPlaceholder`)}
                        aria-label={t(`${KEY}.fields.deliveryAmountLabel`)}
                        instructions={t(`${KEY}.fields.deliveryAmountHint`)}
                      />
                      <CustomInputForm<CreateOrderFormType>
                        id="order-deposit-amount"
                        name="depositAmount"
                        {...decimalInput}
                        optionalLabel
                        label={t(`${KEY}.fields.depositAmountLabel`)}
                        placeholder={t(`${KEY}.fields.moneyPlaceholder`)}
                        aria-label={t(`${KEY}.fields.depositAmountLabel`)}
                      />
                    </div>
                    {/* The whole-order DISCOUNT: an amount (what the order stores) with a % helper
                        that only converts — typing 10 there writes 10 % of the current gross into
                        the amount. Per-product offers are a documented door (EPIC-2-ORDERS §13). */}
                    <div className="reveal-item grid gap-5 sm:grid-cols-[minmax(0,1fr)_minmax(0,8rem)]">
                      <CustomInputForm<CreateOrderFormType>
                        id="order-discount-amount"
                        name="discountAmount"
                        {...decimalInput}
                        optionalLabel
                        label={t(`${KEY}.fields.discountAmountLabel`)}
                        placeholder={t(`${KEY}.fields.moneyPlaceholder`)}
                        aria-label={t(`${KEY}.fields.discountAmountLabel`)}
                        instructions={t(`${KEY}.fields.discountAmountHint`)}
                      />
                      <CustomInput
                        id="order-discount-percent"
                        {...decimalInput}
                        optionalLabel
                        label={t(`${KEY}.fields.discountPercentLabel`)}
                        aria-label={t(`${KEY}.fields.discountPercentLabel`)}
                        placeholder="0"
                        value={percentShown}
                        disabled={gross <= 0}
                        onChange={(event) => onDiscountPercent(event.target.value)}
                      />
                    </div>
                    {/* Why — printed under the discount row of the client's documents, so it only
                        exists beside a discount (a reason left behind is dropped on save). The fold
                        clips, hence `pt-field` for the floating label inside it. */}
                    <div className="reveal-item -mt-field">
                      <Collapse open={discount > 0} closedClassName="-mt-1">
                        {discount > 0 && (
                          <div className="pt-field">
                            <CustomInputForm<CreateOrderFormType>
                              id="order-discount-reason"
                              name="discountReason"
                              type="text"
                              optionalLabel
                              label={t(`${KEY}.fields.discountReasonLabel`)}
                              placeholder={t(`${KEY}.fields.discountReasonPlaceholder`)}
                              aria-label={t(`${KEY}.fields.discountReasonLabel`)}
                              instructions={t(`${KEY}.fields.discountReasonHint`)}
                            />
                          </div>
                        )}
                      </Collapse>
                    </div>
                    {/* The payment METHOD is deliberately absent here (owner decision 2026-08-05):
                        it records how the order was actually PAID, and at this point nobody has paid
                        anything. Asking now collected a guess and stored it as a fact — and, since
                        it was prefilled from the client's *preferred* method, stored a preference as
                        one. It is asked for exactly once, in "Registrar pago", at the moment the
                        money is actually observed. */}
                    {/* Breakdown: products subtotal + delivery fee → total (all estimated). */}
                    <div className="reveal-item flex flex-col gap-2 rounded-control bg-charcoal/[0.03] px-4 py-3">
                      <div className="flex items-center justify-between text-sm text-charcoal/60">
                        <span>{t(`${KEY}.estimate.productsSubtotal`)}</span>
                        <span className="tabular-nums">{formatMoney(currencySymbol, linesSubtotal)}</span>
                      </div>
                      <div className="flex items-center justify-between text-sm text-charcoal/60">
                        <span>{t(`${KEY}.estimate.deliveryFee`)}</span>
                        <span className="tabular-nums">{formatMoney(currencySymbol, deliveryFee)}</span>
                      </div>
                      {/* The discount line eases in with the first discount (`-mt-2` swallows the
                          column gap while folded), and says what share of the order it is. */}
                      <Collapse open={discount > 0} closedClassName="-mt-2">
                        {discount > 0 && (
                          <div className="flex items-center justify-between gap-3 text-sm text-charcoal/60">
                            <span className="min-w-0">
                              {t(`${KEY}.estimate.discount`)}
                              {gross > 0 && (
                                <span className="text-charcoal/40">
                                  {' · '}
                                  {t(`${KEY}.estimate.discountShare`, {
                                    percent: Math.round((Math.min(discount, gross) / gross) * 1000) / 10,
                                  })}
                                </span>
                              )}
                            </span>
                            <span className="shrink-0 tabular-nums">
                              {`− ${formatMoney(currencySymbol, discount)}`}
                            </span>
                          </div>
                        )}
                      </Collapse>
                      <div className="mt-1 flex items-center justify-between border-t border-charcoal/10 pt-2">
                        <span className="text-sm font-medium text-charcoal/70">{t(`${KEY}.estimate.label`)}</span>
                        <span aria-live="polite" className="text-lg font-bold tabular-nums text-charcoal">
                          {formatMoney(currencySymbol, estimate)}
                        </span>
                      </div>
                      {/* The security deposit: its own line UNDER the total, outside it — it is a
                          refundable guarantee, not a price. Always mounted, collapsed by
                          `grid-rows` while no picked rental carries one, so picking the first such
                          product eases the line in rather than shoving the card. */}
                      <div
                        aria-hidden={depositTotal <= 0}
                        // `-mt-2` cancels the column's gap while collapsed; the line brings its own.
                        className={`-mt-2 grid transition-[grid-template-rows,opacity] duration-300 ease-[var(--ease-settle)] motion-reduce:transition-none ${
                          depositTotal > 0 ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
                        }`}
                      >
                        <div className="min-h-0 overflow-hidden">
                          <div className="mt-2 flex flex-wrap items-start justify-between gap-x-4 gap-y-0.5 border-t border-dashed border-charcoal/10 pt-2">
                            <div className="min-w-0 grow basis-48">
                              <p className="text-sm text-charcoal/70">{t(`${KEY}.estimate.securityDeposit`)}</p>
                              <p className="text-xs text-charcoal/45">{t(`${KEY}.estimate.securityDepositNote`)}</p>
                            </div>
                            <span className="shrink-0 text-sm font-semibold tabular-nums text-charcoal/80">
                              {formatMoney(currencySymbol, depositTotal)}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                    <p className="reveal-item text-xs text-charcoal/45">{t(`${KEY}.estimate.note`)}</p>
                  </div>
                </SectionReveal>
              </Section>

              <div className="reveal-block flex flex-col">
                <FormError id="create-order-error" message={formError} />
                <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                  <Button
                    variant="soft"
                    color={SECONDARY_COLOR}
                    fullWidth
                    disabled={isSaving}
                    onClick={() =>
                      panelNavigate(isEdit ? `/panel/pedidos/${order.id}` : '/panel/pedidos')
                    }
                    className="sm:w-auto"
                  >
                    {t(`${KEY}.actions.cancel`)}
                  </Button>
                  {/* CREATE only. On an edit the order already exists, so what the client should be
                      handed is its comprobante — offered on the detail page — and a "cotización" for
                      something already agreed would only muddy which document is authoritative. */}
                  {!isEdit && (
                    <QuoteDocumentButton
                      productsById={productsById}
                      registries={registries}
                      eventTypes={catalog?.eventTypes ?? []}
                      disabled={!dataReady || isSaving}
                    />
                  )}
                  <Button
                    type="submit"
                    form={FORM_ID}
                    color={SECONDARY_COLOR}
                    fullWidth
                    disabled={!dataReady}
                    loading={isSaving}
                    className="sm:w-auto"
                  >
                    {t(isEdit ? `${EKEY}.actions.submit` : `${KEY}.actions.submit`)}
                  </Button>
                </div>
              </div>
            </form>
          </FormProvider>
        </RequiredPatternsContext.Provider>
      )}

      <ClientRegistryModal
        open={registryModalOpen}
        onClose={() => setRegistryModalOpen(false)}
        registry={selectedRegistry}
        onCreated={onRegistrySaved}
        contactTypes={catalog?.contactTypes ?? []}
        zones={catalog?.zones ?? []}
        paymentMethods={catalog?.paymentMethods ?? []}
      />
    </div>
  );
};

export default OrderForm;
