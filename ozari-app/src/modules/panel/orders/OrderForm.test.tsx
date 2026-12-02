import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The map picker is a lazy chunk that pulls in Leaflet, which needs real layout jsdom can't give.
// Its own suite covers it; here it is stubbed to the one thing this form cares about — that a
// confirmed pin lands in the submitted body.
vi.mock('@components/LocationPicker', () => ({
  default: ({ onConfirm }: { onConfirm: (coords: { lat: number; lng: number }) => void }) => (
    <button type="button" onClick={() => onConfirm({ lat: 14.634915, lng: -90.506883 })}>
      confirm-stub
    </button>
  ),
}));

// The four data hooks + the mutation drive every state — mock them.
const { useOrdersCatalog } = vi.hoisted(() => ({ useOrdersCatalog: vi.fn() }));
const { useOrderProducts } = vi.hoisted(() => ({ useOrderProducts: vi.fn() }));
const { useClientRegistries } = vi.hoisted(() => ({ useClientRegistries: vi.fn() }));
const { createOrder, useCreateOrder } = vi.hoisted(() => ({ createOrder: vi.fn(), useCreateOrder: vi.fn() }));
const { updateOrder, useUpdateOrder } = vi.hoisted(() => ({ updateOrder: vi.fn(), useUpdateOrder: vi.fn() }));
const { checkAvailability, useOrderAvailability } = vi.hoisted(() => ({
  checkAvailability: vi.fn(),
  useOrderAvailability: vi.fn(),
}));
vi.mock('./useOrdersCatalog', () => ({ useOrdersCatalog }));
vi.mock('./useOrderProducts', () => ({ useOrderProducts }));
vi.mock('./useClientRegistries', () => ({ useClientRegistries }));
vi.mock('./useCreateOrder', () => ({ useCreateOrder }));
vi.mock('./useUpdateOrder', () => ({ useUpdateOrder }));
vi.mock('./useOrderAvailability', () => ({ useOrderAvailability }));
// The admin's OWN billed-days default (`/account/preferences`): settled on "by the dates" unless a
// test says otherwise.
const { useAccountPreferences } = vi.hoisted(() => ({ useAccountPreferences: vi.fn() }));
vi.mock('../settings/useAccountPreferences', () => ({ useAccountPreferences }));

const { success, error, warning } = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock('@components/notifications/notify', () => ({ notify: { success, error, warning } }));

// The form defaults the "Asignar a" select to the current admin's id (from the token).
const { getStoredUserId } = vi.hoisted(() => ({ getStoredUserId: vi.fn(() => 1) }));
vi.mock('@hooks/useRole', () => ({ getStoredUserId }));

// Stub the registry modal — its own suite covers it; here we only need the create hand-off.
const { newRegistry } = vi.hoisted(() => ({
  newRegistry: {
    id: 9,
    name: 'Nuevo Cliente',
    contacts: [{ id: 1, contactType: { id: 1, name: 'WhatsApp' }, value: '4444-9999', isPrincipal: true }],
    addresses: [{ id: 1, address: 'Hacienda Real, lote 5', isFavorite: true }],
    createdAt: 'x',
  },
}));
vi.mock('./ClientRegistryModal', () => ({
  default: ({
    open,
    onCreated,
    onClose,
    registry,
  }: {
    open: boolean;
    onCreated: (r: unknown) => void;
    onClose: () => void;
    registry?: { id: number; name: string };
  }) =>
    open ? (
      <>
        <button type="button" onClick={() => onCreated(newRegistry)}>
          stub-registry-create
        </button>
        {/* Echoes back the registry it was OPENED on, renamed — exactly what an edit hands over. */}
        <button
          type="button"
          onClick={() => onCreated({ ...registry, name: `${registry?.name ?? ''} (editado)` })}
        >
          stub-registry-edit
        </button>
        <button type="button" onClick={onClose}>
          stub-registry-close
        </button>
      </>
    ) : null,
}));

import { QueryKeys } from '@constants/QueryKeys';
import { StorageKeys } from '@constants/StorageKeys';
import { Storage } from '@utils/storage';
import { PanelNavContext, type PanelNav } from '../PanelNavContext';
import type { Product } from '../products/product.types';
import type { ClientRegistry, OrderCatalog, OrderDetail } from './order.types';
import OrderForm from './OrderForm';
import { createOrderDefaultValues, reconcileToastDuration } from './SchemaCreateOrder';

const KEY = 'modules.panel.orders.create';
/** The draft note is ONE component shared by both create forms — but the order form's draft is the
 *  CART (the order sketch), so it speaks in the sketch's words and offers no switch. */
const DRAFT_KEY = 'modules.panel.formDraft';
const SKETCH_KEY = 'modules.panel.orderSketch';
/** The logistics pad's own namespace — a driver conflict never borrows the stock keys. */
const DKEY = 'modules.panel.orders.driverAvailability';
/** The "why isn't everything available" card — the stock holds, by client. */
const HKEY = 'modules.panel.orders.stockHolds';

const rentalProduct: Product = {
  id: 3,
  name: 'Silla plegable',
  businessType: 'Alquiler',
  businessTypeId: 1,
  category: 'Sillas',
  categoryId: 2,
  currency: { id: 1, iso4217Code: 'GTQ', name: 'Quetzal', symbol: 'Q' },
  rentPrice: 6,
  rentTimeUnit: 'Día',
  rentTimeUnitId: 2,
  images: [],
  details: [],
};
const saleProduct: Product = {
  id: 4,
  name: 'Vasos',
  businessType: 'Venta',
  businessTypeId: 2,
  category: 'Accesorios',
  categoryId: 5,
  currency: { id: 1, iso4217Code: 'GTQ', name: 'Quetzal', symbol: 'Q' },
  sellPrice: 3.5,
  images: [],
  details: [],
};

const registry: ClientRegistry = {
  id: 3,
  name: 'María López',
  notes: 'Cliente frecuente',
  contacts: [
    { id: 1, contactType: { id: 1, name: 'WhatsApp' }, value: '5555-1234', isPrincipal: true },
    { id: 2, contactType: { id: 2, name: 'Teléfono' }, value: '2222-3333', isPrincipal: false },
  ],
  addresses: [
    // The favorite address's zone carries a fee (autofilled); the second has no zone/fee.
    { id: 1, zone: { id: 6, name: 'Zona 10', deliveryFee: 50 }, address: 'Zona 10, 4a avenida 5-55', isFavorite: true },
    { id: 2, address: 'Hacienda Real lote 5', isFavorite: false },
  ],
  preferredPaymentMethod: { id: 1, name: 'Efectivo' },
  createdAt: 'x',
};

const catalog: OrderCatalog = {
  eventTypes: [{ id: 1, name: 'Evento familiar', minLeadHours: 24 }],
  serviceStatuses: [],
  paymentStatuses: [],
  paymentMethods: [{ id: 1, name: 'Efectivo' }, { id: 2, name: 'Transferencia' }],
  contactTypes: [{ id: 1, name: 'WhatsApp' }, { id: 2, name: 'Teléfono' }],
  zones: [{ id: 6, name: 'Zona 10', deliveryFee: 50 }],
  // The deliverable staff the "Asignar a" select offers (id 1 = the current admin, the default).
  assignableUsers: [
    { id: 1, name: 'Romeo Marroquín', role: 'Administrador' },
    { id: 5, name: 'Ana Díaz', role: 'Repartidor' },
  ],
};

type QueryState<T> = { data?: T; isLoading?: boolean; isError?: boolean; refetch?: () => void };
const q = <T,>(state: QueryState<T>) => ({
  data: state.data,
  isLoading: state.isLoading ?? false,
  isError: state.isError ?? false,
  isFetching: false,
  refetch: state.refetch ?? vi.fn(),
});

const setReady = () => {
  useOrdersCatalog.mockReturnValue(q({ data: catalog }));
  useOrderProducts.mockReturnValue(q({ data: [rentalProduct, saleProduct] }));
  useClientRegistries.mockReturnValue(q({ data: [registry] }));
};

const renderForm = (props: { mode?: 'create' | 'edit'; order?: OrderDetail } = {}) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const setData = vi.spyOn(client, 'setQueryData');
  const navigateTo = vi.fn();
  const nav: PanelNav = { navigateTo, pending: null };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <PanelNavContext.Provider value={nav}>{children}</PanelNavContext.Provider>
    </QueryClientProvider>
  );
  const utils = render(<OrderForm {...props} />, { wrapper });
  return { ...utils, invalidate, setData, navigateTo };
};

/** The order the EDIT tests reopen: one rental line, the registry client, a fee already agreed —
 *  and still LIVE, so it reserves its units and the availability caps apply to it. */
const existingOrder = {
  id: 12,
  holdsInventory: true,
  clientRegistryId: 3,
  clientName: 'Cliente de la fiesta',
  eventType: { id: 1, name: 'Evento familiar' },
  deliveryAt: new Date('2026-08-01T14:00:00').toISOString(),
  pickupAt: new Date('2026-08-02T15:00:00').toISOString(),
  deliveryContact: '5555-0000',
  deliveryAddress: 'Salón del club, entrada norte',
  deliveryAmount: 75,
  assignee: { id: 5, name: 'Ana Díaz' },
  paymentMethod: { id: 2, name: 'Transferencia' },
  lines: [{ id: 31, productId: 3, productName: 'Silla plegable', isRental: true, quantity: 25, unitaryPrice: 6, parcialPrice: 300 }],
} as unknown as OrderDetail;

const byId = (container: HTMLElement, id: string) => container.querySelector(`#${id}`) as HTMLElement;

/** The product picker is a PHOTO listbox (`ImageSelect`, portaled to <body>), not a native select:
 *  its rows live in the list its trigger `aria-controls`. */
type Clicker = Pick<ReturnType<typeof userEvent.setup>, 'click' | 'keyboard'>;
const productListbox = (container: HTMLElement, index: number): HTMLElement =>
  document.getElementById(
    byId(container, `order-line-product-${index}`).getAttribute('aria-controls') as string,
  ) as HTMLElement;
/** Open line `index`'s product picker and press the row for `value` (`''` = the "nothing" row). */
const pickProduct = async (user: Clicker, container: HTMLElement, index: number, value: string) => {
  await user.click(byId(container, `order-line-product-${index}`));
  await user.click(productListbox(container, index).querySelector(`[data-value="${value}"]`) as HTMLElement);
};
/** The names line `index`'s product picker offers (opened, read, closed again). */
const productOptions = async (user: Clicker, container: HTMLElement, index: number): Promise<string[]> => {
  await user.click(byId(container, `order-line-product-${index}`));
  const names = within(productListbox(container, index))
    .getAllByRole('option')
    .map((option) => option.textContent ?? '');
  await user.keyboard('{Escape}');
  return names;
};

/** Confirm a pin through the location field without loading Leaflet (see the mock at the top). */
const pickLocation = async (): Promise<void> => {
  await userEvent.click(screen.getByTestId('order-delivery-coords-open'));
  await userEvent.click(await screen.findByRole('button', { name: 'confirm-stub' }));
};
const setDateTime = (input: HTMLElement, value: string) =>
  fireEvent.change(input, { target: { value } });

type Handlers = { onSuccess: () => void; onError: (e: unknown) => void };
const axiosError = (status: number, message?: string, data?: unknown) => ({
  isAxiosError: true,
  response: { status, data: { ...(message ? { message } : {}), ...(data ? { data } : {}) } },
});

/** Fill a valid single-rental order (client prefill + event + window + one line), without submit. */
const fillValid = async (container: HTMLElement): Promise<void> => {
  const user = userEvent.setup();
  await user.selectOptions(byId(container, 'order-client'), '3'); // prefills the snapshots
  await user.selectOptions(byId(container, 'order-event-type'), '1');
  setDateTime(byId(container, 'order-delivery-at'), '2026-08-01T14:00');
  await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` }));
  await pickProduct(user, container, 0, '3');
  await user.type(byId(container, 'order-line-quantity-0'), '25');
  await waitFor(() => expect(byId(container, 'order-pickup-at')).toBeInTheDocument());
  setDateTime(byId(container, 'order-pickup-at'), '2026-08-02T15:00');
};

/** Fill a valid order and submit; returns the captured mutation handlers. */
const fillAndSubmit = async (container: HTMLElement): Promise<Handlers> => {
  await fillValid(container);
  await userEvent.click(screen.getByRole('button', { name: `${KEY}.actions.submit` }));
  await waitFor(() => expect(createOrder).toHaveBeenCalled());
  return createOrder.mock.calls[0][1] as Handlers;
};

// Freeze "now" before the fixtures' 2026-08 dates so the delivery's not-in-past rule stays satisfied
// (and the hardcoded future dates don't go stale as the wall clock advances). Restored in afterEach.
const FROZEN_NOW = new Date('2026-07-15T12:00:00').getTime();

beforeEach(() => {
  vi.clearAllMocks();
  // The form autosaves the order sketch (its draft — the cart) to localStorage as it is filled, so
  // without this every test after the first one would mount already carrying the previous test's
  // half-typed order — which is the feature working, and cross-test pollution all the same.
  sessionStorage.clear();
  localStorage.clear();
  vi.spyOn(Date, 'now').mockReturnValue(FROZEN_NOW);
  useCreateOrder.mockReturnValue({ createOrder, isPending: false });
  useUpdateOrder.mockReturnValue({ updateOrder, isPending: false });
  useOrderAvailability.mockReturnValue({ checkAvailability });
  useAccountPreferences.mockReturnValue({ data: { orderBilledDays: null }, isPending: false });
  setReady();
});

/** The `onSuccess` from the most recent `checkAvailability` call. */
const availabilityHandlers = (): { onSuccess: (res: unknown) => void } =>
  checkAvailability.mock.calls[checkAvailability.mock.calls.length - 1][1] as { onSuccess: (res: unknown) => void };
const availabilityResponse = (rows: { productId: number; available: number | null }[]) => ({
  data: { data: { availability: rows } },
});
/** A probe answer carrying the DRIVER half — the logistics pad's side of the same request. */
const driverResponse = (driver: Record<string, unknown>) => ({
  data: { data: { availability: [], driver } },
});
/**
 * Wait for the probe that asks about the FULL window (delivery *and* pickup). Filling the form
 * fires earlier probes for the partial windows, and an answer to one of those is deliberately
 * discarded — it describes a question the form is no longer asking.
 */
const lastProbeBody = (): Record<string, unknown> | undefined => {
  const calls = checkAvailability.mock.calls;
  return calls.length > 0 ? (calls[calls.length - 1][0] as Record<string, unknown>) : undefined;
};
/**
 * The probe is DEBOUNCED (400ms after the window settles), so the default 1s `waitFor` left ~600ms
 * for an edit-mode mount of this whole form — enough on an idle machine, a timeout under a loaded
 * one. The wait states the real budget instead of racing the debounce.
 */
const PROBE_WAIT = { timeout: 5000 };
const waitForProbe = (): Promise<void> =>
  waitFor(() => expect(checkAvailability).toHaveBeenCalled(), PROBE_WAIT);
const waitForFullProbe = (): Promise<void> =>
  waitFor(() => expect(lastProbeBody()?.['pickupAt']).toBeTruthy(), PROBE_WAIT);
afterEach(() => vi.restoreAllMocks());

describe('OrderForm', () => {
  it('shows section skeletons (real card chrome, shimmer bodies) while any query loads', () => {
    useOrderProducts.mockReturnValue(q({ isLoading: true }));
    useOrdersCatalog.mockReturnValue(q({ isLoading: true })); // catalog?. fallbacks exercised
    useClientRegistries.mockReturnValue(q({ isLoading: true })); // registries fallback exercised
    renderForm();
    // The loading state is the FORM view with the section CARD chrome (titles) real, bodies
    // shimmering — NOT the error panel and NOT the raw controls yet.
    expect(screen.getByRole('status')).toHaveAccessibleName(`${KEY}.loading`);
    expect(screen.getByText(`${KEY}.sections.client.title`)).toBeInTheDocument();
    // The interactive body (e.g. the "new client" button) is still a skeleton while loading.
    expect(screen.queryByRole('button', { name: `${KEY}.actions.newClient` })).not.toBeInTheDocument();
    expect(screen.queryByText(`${KEY}.loadError.title`)).not.toBeInTheDocument();
  });

  it('an empty PRODUCT catalog is a friendly nudge (not an error), linking to create a product', async () => {
    const user = userEvent.setup();
    useOrderProducts.mockReturnValue(q({ data: [] })); // loaded, but nothing to order
    const { navigateTo } = renderForm();
    expect(screen.getByText(`${KEY}.emptyProducts.title`)).toBeInTheDocument();
    expect(screen.queryByText(`${KEY}.loadError.title`)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: `${KEY}.emptyProducts.action` }));
    expect(navigateTo).toHaveBeenCalledWith('/panel/productos/nuevo');
  });

  it('an empty REGISTRY list is NOT a blocker — the form still renders', () => {
    useClientRegistries.mockReturnValue(q({ data: [] }));
    renderForm();
    // Registries empty ⇒ the form is fully usable (create a client inline); never the error panel.
    expect(screen.getByRole('button', { name: `${KEY}.actions.newClient` })).toBeInTheDocument();
    expect(screen.queryByText(`${KEY}.loadError.title`)).not.toBeInTheDocument();
    expect(screen.queryByText(`${KEY}.emptyProducts.title`)).not.toBeInTheDocument();
  });

  it('smoothly swaps the whole view when the state changes (form → error → back)', async () => {
    const { rerender } = renderForm(); // starts on the form
    expect(screen.getByRole('button', { name: `${KEY}.actions.newClient` })).toBeInTheDocument();

    // A query fails on a refetch → the view sweeps out and the error panel sweeps in.
    useOrdersCatalog.mockReturnValue(q({ isError: true }));
    rerender(<OrderForm />);
    await waitFor(() => expect(screen.getByText(`${KEY}.loadError.title`)).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: `${KEY}.actions.newClient` })).not.toBeInTheDocument();

    // Recovery → back to the form, same smooth swap.
    setReady();
    rerender(<OrderForm />);
    await waitFor(() => expect(screen.getByRole('button', { name: `${KEY}.actions.newClient` })).toBeInTheDocument());
  });

  it('abandons an in-flight view sweep cleanly on unmount (no stray commit)', async () => {
    const { rerender, unmount } = renderForm();
    useOrdersCatalog.mockReturnValue(q({ isError: true }));
    rerender(<OrderForm />); // starts the sweep to the error view (staggerOut pending)
    unmount(); // the pending sweep's completion must be cancelled — no setState after unmount
    await act(async () => {});
  });

  it('shows the empty-client placeholder when there are no registries', () => {
    useClientRegistries.mockReturnValue(q({ data: [] }));
    const { container } = renderForm();
    expect(within(byId(container, 'order-client')).getByText(`${KEY}.fields.clientEmpty`)).toBeInTheDocument();
  });

  it('a REAL request failure shows the retry panel and retries all three queries', async () => {
    const refetch = vi.fn();
    useOrdersCatalog.mockReturnValue(q({ isError: true, refetch }));
    useOrderProducts.mockReturnValue(q({ data: [rentalProduct], refetch }));
    useClientRegistries.mockReturnValue(q({ data: [registry], refetch }));
    renderForm();
    expect(screen.getByText(`${KEY}.loadError.title`)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: `${KEY}.loadError.retry` }));
    expect(refetch).toHaveBeenCalled();
  });

  it('an all-success load with EMPTY reference data is a config state (preferences), not an error', async () => {
    const user = userEvent.setup();
    // Every request succeeded, but the seeded event types are missing → not a retry situation.
    useOrdersCatalog.mockReturnValue(q({ data: { ...catalog, eventTypes: [] } }));
    const { navigateTo } = renderForm();
    expect(screen.getByText(`${KEY}.configMissing.title`)).toBeInTheDocument();
    expect(screen.queryByText(`${KEY}.loadError.title`)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: `${KEY}.loadError.retry` })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'modules.panel.dataStatus.goToPreferences' }));
    // Straight to the preferences screen, where the missing reference data is actually created.
    expect(navigateTo).toHaveBeenCalledWith('/panel/preferencias');
  });

  it('renders the form sections (no mode fork — the kind is derived from the products)', () => {
    renderForm();
    expect(screen.getByText(`${KEY}.sections.client.title`)).toBeInTheDocument();
    expect(screen.getByText(`${KEY}.sections.lines.title`)).toBeInTheDocument();
    // No rent/sell/both toggle any more.
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
  });

  it('the product picker offers ALL products (rentals + sales) without a mode filter', async () => {
    const user = userEvent.setup();
    const { container } = renderForm();
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` }));
    // Both the rental (id 3) and the sale (id 4) are offered.
    expect(await productOptions(user, container, 0)).toEqual(
      expect.arrayContaining(['Silla plegable', 'Vasos']),
    );
    // Already-picked products are hidden from a second line.
    await pickProduct(user, container, 0, '3');
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` }));
    const second = await productOptions(user, container, 1);
    expect(second).not.toContain('Silla plegable');
    expect(second).toContain('Vasos');
  });

  it("shows each product's COVER photo in the picker, and the line's photo follows the pick", async () => {
    useOrderProducts.mockReturnValue(
      q({
        data: [
          { ...rentalProduct, coverImageUrl: 'https://cdn/silla.webp' },
          saleProduct, // no photo at all → the brand placeholder
        ],
      }),
    );
    const user = userEvent.setup();
    const { container } = renderForm();
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` }));
    const row = byId(container, 'order-line-product-0').closest('[data-order-line]') as HTMLElement;
    // Nothing picked yet: the line's photo slot holds the quiet empty tile.
    expect(row.querySelector('[data-layer="empty"]')).toBeInTheDocument();

    await user.click(byId(container, 'order-line-product-0'));
    const list = productListbox(container, 0);
    expect(list.querySelector('[data-value="3"] img')).toHaveAttribute('src', 'https://cdn/silla.webp');
    expect(list.querySelector('[data-value="4"] [data-layer="brand"]')).toBeInTheDocument();
    await user.click(list.querySelector('[data-value="3"]') as HTMLElement);

    // The line now wears the same cover, laid OVER the empty tile until it has loaded.
    const photo = row.querySelector('img') as HTMLImageElement;
    expect(photo).toHaveAttribute('src', 'https://cdn/silla.webp');
    expect(row.querySelector('[data-layer="empty"]')).toBeInTheDocument();
  });

  it('selecting a client prefills the delivery snapshots', async () => {
    const user = userEvent.setup();
    const { container } = renderForm();
    await user.selectOptions(byId(container, 'order-client'), '3');
    await waitFor(() =>
      expect((byId(container, 'order-delivery-name') as HTMLInputElement).value).toBe('María López'),
    );
    expect((byId(container, 'order-delivery-contact') as HTMLInputElement).value).toBe('5555-1234');
    // The client's own NOTES open the order's comment. Collected on the client and then never shown
    // again, they were information the admin had written down and could not see; the comment is
    // where whoever packs the order actually looks. Editable from there, like every other prefill.
    expect((byId(container, 'order-comment') as HTMLTextAreaElement).value).toBe('Cliente frecuente');
  });

  it('CLEARS the comment for a client with no notes, so nothing rides along', async () => {
    // Same rule as the pin and the arrival instructions: a field prefilled from a client must not
    // keep the previous client's value when the new one has none.
    const user = userEvent.setup();
    useClientRegistries.mockReturnValue(
      q({ data: [registry, { ...registry, id: 4, name: 'Sin notas', notes: undefined }] }),
    );
    const { container } = renderForm();
    await user.selectOptions(byId(container, 'order-client'), '3');
    await waitFor(() =>
      expect((byId(container, 'order-comment') as HTMLTextAreaElement).value).toBe(
        'Cliente frecuente',
      ),
    );

    await user.selectOptions(byId(container, 'order-client'), '4');
    await waitFor(() =>
      expect((byId(container, 'order-comment') as HTMLTextAreaElement).value).toBe(''),
    );
  });

  it('autofills the delivery fee from the client and shows the saved-data pickers', async () => {
    const user = userEvent.setup();
    const { container } = renderForm();
    await user.selectOptions(byId(container, 'order-client'), '3');
    await waitFor(() =>
      expect((byId(container, 'order-delivery-amount') as HTMLInputElement).value).toBe('50'),
    );
    // The client's PREFERRED payment method is deliberately NOT applied: a preference is not a
    // payment, and writing it here made every order claim a method nobody had used yet.
    expect(container.querySelector('#order-payment-method')).toBeNull();
    // Contact channel + delivery zone pre-selected from the client (principal contact / favorite zone).
    expect((byId(container, 'order-delivery-contact-type') as HTMLSelectElement).value).toBe('1');
    expect(byId(container, 'order-delivery-contact')).toHaveAttribute('inputmode', 'tel');
    expect((byId(container, 'order-delivery-zone') as HTMLSelectElement).value).toBe('6');
    // The saved-data quick-fill pickers appear (the client has contacts + addresses).
    expect(byId(container, 'order-saved-contact')).toBeInTheDocument();
    expect(byId(container, 'order-saved-address')).toBeInTheDocument();
  });

  it('flips the saved pickers to custom when the type/zone changes, and re-matches when they align', async () => {
    const user = userEvent.setup();
    const { container } = renderForm();
    await user.selectOptions(byId(container, 'order-client'), '3');
    // The principal contact (type 1 / value 5555-1234) and favorite address (zone 6) auto-match.
    await waitFor(() =>
      expect((byId(container, 'order-saved-contact') as HTMLSelectElement).value).toBe('1'),
    );
    expect((byId(container, 'order-saved-address') as HTMLSelectElement).value).toBe('1');

    // Changing the contact TYPE (value unchanged) no longer matches → the picker shows "custom".
    await user.selectOptions(byId(container, 'order-delivery-contact-type'), '2');
    expect((byId(container, 'order-saved-contact') as HTMLSelectElement).value).toBe('');
    // Restoring the type re-matches the saved contact.
    await user.selectOptions(byId(container, 'order-delivery-contact-type'), '1');
    expect((byId(container, 'order-saved-contact') as HTMLSelectElement).value).toBe('1');

    // Changing the delivery ZONE (address text unchanged) flips the address picker to "custom".
    await user.selectOptions(byId(container, 'order-delivery-zone'), '');
    expect((byId(container, 'order-saved-address') as HTMLSelectElement).value).toBe('');
  });

  it('a delivery zone suggests its fee; clearing the zone leaves the fee untouched', async () => {
    const user = userEvent.setup();
    const { container } = renderForm();
    // Pick a zone with a configured fee → the delivery fee autofills.
    await user.selectOptions(byId(container, 'order-delivery-zone'), '6');
    await waitFor(() =>
      expect((byId(container, 'order-delivery-amount') as HTMLInputElement).value).toBe('50'),
    );
    // Clearing to "no zone" never overwrites the fee (null zone has no fee to apply).
    await user.selectOptions(byId(container, 'order-delivery-zone'), '');
    expect((byId(container, 'order-delivery-amount') as HTMLInputElement).value).toBe('50');
  });

  it('the saved-data pickers fill the snapshot from another saved contact/address; a placeholder pick is a no-op', async () => {
    const user = userEvent.setup();
    const { container } = renderForm();
    await user.selectOptions(byId(container, 'order-client'), '3');
    await waitFor(() =>
      expect((byId(container, 'order-delivery-contact') as HTMLInputElement).value).toBe('5555-1234'),
    );

    // Pick the second saved contact → fills the contact field.
    await user.selectOptions(byId(container, 'order-saved-contact'), '2');
    expect((byId(container, 'order-delivery-contact') as HTMLInputElement).value).toBe('2222-3333');

    // Pick the second saved address (no zone fee) → fills the address, leaves the fee untouched.
    await user.selectOptions(byId(container, 'order-saved-address'), '2');
    expect((byId(container, 'order-delivery-address') as HTMLTextAreaElement).value).toBe('Hacienda Real lote 5');
    expect((byId(container, 'order-delivery-amount') as HTMLInputElement).value).toBe('50');

    // Pick the first saved address (zone fee 50) → refills the fee.
    await user.selectOptions(byId(container, 'order-saved-address'), '1');
    expect((byId(container, 'order-delivery-amount') as HTMLInputElement).value).toBe('50');

    // Selecting the placeholder option on either picker is a no-op (nothing to fill).
    await user.selectOptions(byId(container, 'order-saved-contact'), '');
    expect((byId(container, 'order-delivery-contact') as HTMLInputElement).value).toBe('2222-3333');
    await user.selectOptions(byId(container, 'order-saved-address'), '');
    expect((byId(container, 'order-delivery-address') as HTMLTextAreaElement).value).toBe('Zona 10, 4a avenida 5-55');
  });

  it('never asks for a payment METHOD — money is recorded when it arrives', async () => {
    // The select is gone entirely (owner decision 2026-08-05): it collected a prediction and stored
    // it as a fact, and being prefilled from the client's *preferred* method it stored a preference
    // as one. "Registrar pago" asks once, when the money is actually observed.
    const { container } = renderForm();
    expect(container.querySelector('#order-payment-method')).toBeNull();

    await fillValid(container);
    await userEvent.click(screen.getByRole('button', { name: `${KEY}.actions.submit` }));
    await waitFor(() => expect(createOrder).toHaveBeenCalled());
    expect(createOrder.mock.calls[0][0]).not.toHaveProperty('paymentMethodId');
  }, 20000);

  it('defaults the assignee to the current admin and lets it be reassigned to a driver', async () => {
    const { container } = renderForm();
    await fillValid(container);
    // The "Asignar a" select defaults to the creating admin (id 1) — never unassigned.
    expect((byId(container, 'order-assigned-user') as HTMLSelectElement).value).toBe('1');
    // Reassigning to another deliverable staff member sends that id.
    await userEvent.selectOptions(byId(container, 'order-assigned-user'), '5');
    await userEvent.click(screen.getByRole('button', { name: `${KEY}.actions.submit` }));
    await waitFor(() => expect(createOrder).toHaveBeenCalled());
    expect(createOrder.mock.calls[0][0].assignedUserId).toBe(5);
    // Explicit timeout like every other test that types through this form: the 5s default
    // is not enough once the whole suite runs in parallel.
  }, 20000);

  it('creating a client through the modal seeds the picker cache (prepending the new client) and selects it', async () => {
    const user = userEvent.setup();
    const { setData } = renderForm();
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.newClient` }));
    await user.click(screen.getByRole('button', { name: 'stub-registry-create' }));
    // The new registry is prepended into the picker cache (the select then re-derives its options).
    expect(setData).toHaveBeenCalledWith([QueryKeys.CLIENT_REGISTRIES], expect.any(Function));
    const calls = setData.mock.calls;
    const updater = calls[calls.length - 1]?.[1] as (prev?: ClientRegistry[]) => ClientRegistry[];
    expect(updater([registry])).toEqual([newRegistry, registry]);
    expect(updater(undefined)).toEqual([newRegistry]);
  });

  it('turns the client button into EDIT once a client is chosen, and replaces that row in the cache', async () => {
    const user = userEvent.setup();
    const { container, setData } = renderForm();
    // Nothing selected ⇒ the button creates.
    expect(screen.getByRole('button', { name: `${KEY}.actions.newClient` })).toBeInTheDocument();

    await user.selectOptions(byId(container, 'order-client'), '3');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: `${KEY}.actions.editClient` })).toBeInTheDocument(),
    );
    expect(screen.queryByRole('button', { name: `${KEY}.actions.newClient` })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: `${KEY}.actions.editClient` }));
    await user.click(screen.getByRole('button', { name: 'stub-registry-edit' }));

    // An EDIT replaces the row in place — the same client must never appear twice in the picker.
    const calls = setData.mock.calls;
    const updater = calls[calls.length - 1]?.[1] as (prev?: ClientRegistry[]) => ClientRegistry[];
    const other = { ...registry, id: 99, name: 'Otro Cliente' };
    const next = updater([other, registry]);
    expect(next).toHaveLength(2);
    expect(next[0]).toBe(other); // every OTHER row is left exactly as it was
    expect(next[1]?.name).toBe('María López (editado)');
  });

  it('adds and removes product lines (both dates are always available)', async () => {
    const user = userEvent.setup();
    const { container } = renderForm();
    // Both delivery + pickup are always present (set dates before products if you like).
    expect(byId(container, 'order-delivery-at')).toBeInTheDocument();
    expect(byId(container, 'order-pickup-at')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` }));
    await pickProduct(user, container, 0, '3');
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.removeLine` }));
    expect(byId(container, 'order-line-product-0')).toBeNull();
  });

  it('fades the subtotal on quantity, keeps its last value on clear, and collapses on deselect', async () => {
    const user = userEvent.setup();
    const { container } = renderForm();
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` }));
    await pickProduct(user, container, 0, '3');
    await waitFor(() => expect(screen.getByText(/lineUnitEach/)).toBeInTheDocument());
    // Typing a quantity reveals the subtotal segment; clearing it keeps the last amount painted while
    // it fades out (the segment stays in the DOM, just faded).
    await user.type(byId(container, 'order-line-quantity-0'), '3');
    await waitFor(() => expect(screen.getByText(/lineSubtotal/)).toBeInTheDocument());
    await user.clear(byId(container, 'order-line-quantity-0'));
    expect(screen.getByText(/lineSubtotal/)).toBeInTheDocument();
    // Deselecting the product collapses the note but keeps the last text painted through the animation.
    await pickProduct(user, container, 0, '');
    expect(screen.getByText(/lineUnitEach/)).toBeInTheDocument();
  });

  it('shows a live estimate from the picked products, window, and delivery fee', async () => {
    const user = userEvent.setup();
    const { container } = renderForm();
    setDateTime(byId(container, 'order-delivery-at'), '2026-08-01T14:00');
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` }));
    await pickProduct(user, container, 0, '3');
    await user.type(byId(container, 'order-line-quantity-0'), '25');
    setDateTime(byId(container, 'order-pickup-at'), '2026-08-02T15:00'); // 25h → 2 days
    // 6 × 25 × 2 = 300 — shown as the line subtotal AND the products subtotal.
    await waitFor(() => expect(screen.getAllByText('Q 300.00').length).toBeGreaterThan(0));
    // A typed delivery fee folds into the total (parseMoney → a number, not the 0 fallback).
    await user.type(byId(container, 'order-delivery-amount'), '50');
    await waitFor(() => expect(screen.getByText('Q 350.00')).toBeInTheDocument()); // the total
  });

  it('shows the rentals\' security deposit APART from the total — and only once there is one', async () => {
    useOrderProducts.mockReturnValue(
      q({ data: [{ ...rentalProduct, securityDeposit: 15 }, { ...saleProduct, id: 4 }] }),
    );
    const user = userEvent.setup();
    const { container } = renderForm();
    const depositLine = screen
      .getByText(`${KEY}.estimate.securityDeposit`)
      .closest('[aria-hidden]') as HTMLElement;
    // Collapsed while nothing picked carries a deposit.
    expect(depositLine).toHaveAttribute('aria-hidden', 'true');

    await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` }));
    await pickProduct(user, container, 0, '3');
    await user.type(byId(container, 'order-line-quantity-0'), '25');
    // 15 × 25 = 375 — its own line, and NOT folded into the estimated total (6 × 25 × 1 = 150).
    await waitFor(() => expect(depositLine).toHaveAttribute('aria-hidden', 'false'));
    expect(screen.getByText('Q 375.00')).toBeInTheDocument();
    expect(screen.getByText(`${KEY}.estimate.securityDepositNote`)).toBeInTheDocument();
    expect(screen.queryByText('Q 525.00')).not.toBeInTheDocument();
  });

  it('fetches availability on window change, reconciles picked lines, and annotates the picker', async () => {
    const user = userEvent.setup({ delay: null });
    const { container } = renderForm();
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` }));
    await pickProduct(user, container, 0, '3');
    await user.type(byId(container, 'order-line-quantity-0'), '10');
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` }));
    await pickProduct(user, container, 1, '4');
    await user.type(byId(container, 'order-line-quantity-1'), '10');
    // Setting the FULL window fires the (debounced) probe with delivery + pickup + all product ids.
    setDateTime(byId(container, 'order-delivery-at'), '2026-08-01T14:00');
    setDateTime(byId(container, 'order-pickup-at'), '2026-08-02T15:00');
    await waitForProbe();
    const body = checkAvailability.mock.calls[checkAvailability.mock.calls.length - 1][0];
    expect(body.deliveryAt).toMatch(/^2026-08-01T/);
    expect(body.pickupAt).toMatch(/^2026-08-02T/);
    expect(body.productIds).toEqual([3, 4]);

    // Sufficient (3: 10 ≥ 10) + unknown (4: null rental window) → nothing changes, no toast.
    act(() => availabilityHandlers().onSuccess(availabilityResponse([{ productId: 3, available: 10 }, { productId: 4, available: null }])));
    expect((byId(container, 'order-line-quantity-0') as HTMLInputElement).value).toBe('10');
    expect(warning).not.toHaveBeenCalled();

    // A conflict: product 3 over the window (reduced to 4), product 4 none left (removed) → a toast.
    act(() => availabilityHandlers().onSuccess(availabilityResponse([{ productId: 3, available: 4 }, { productId: 4, available: 0 }])));
    expect((byId(container, 'order-line-quantity-0') as HTMLInputElement).value).toBe('4');
    // Product 4's line is removed — through the same slide-out as the trash button, so it goes a
    // beat later rather than in the same frame.
    await waitFor(() => expect(byId(container, 'order-line-product-1')).toBeNull());
    expect(warning).toHaveBeenCalled();
    // The toast lists each change on its OWN line (adjusted heading + item, removed heading + item),
    // and lingers longer the more it carries (two changes here).
    const [message, options] = warning.mock.calls[warning.mock.calls.length - 1];
    expect(message).toContain(`${KEY}.availability.adjustedHeading`);
    expect(message).toContain(`${KEY}.availability.adjustedItem`);
    expect(message).toContain(`${KEY}.availability.removedHeading`);
    expect(message).toContain('\n'); // one item per row, not a single joined line
    expect(options).toMatchObject({ title: `${KEY}.availability.reconciledTitle`, duration: reconcileToastDuration(2) });

    // The takeable amount now surfaces as a quiet hint UNDER each line's quantity (the dropdown shows
    // only the product name).
    expect(await screen.findByText(`${KEY}.availability.count`)).toBeInTheDocument();
    expect(await productOptions(user, container, 0)).not.toContainEqual(expect.stringMatching(/availability/));

    // And a product with nothing takeable is no longer OFFERED at all. Listing it only to reject the
    // first quantity typed makes the admin discover what is unavailable one product at a time, in
    // front of a client. "Vasos" was just measured at 0 for this window and "Silla plegable" is
    // already on a line, so there is nothing left to add — and the button that would open an empty
    // select is disabled rather than enabled.
    expect(screen.getByRole('button', { name: `${KEY}.actions.addLine` })).toBeDisabled();
  }, 20000);

  it('explains WHO holds the missing units and WHY, by client — even for a line it removed', async () => {
    const user = userEvent.setup({ delay: null });
    const { container, navigateTo } = renderForm();
    const card = (): HTMLElement | null => screen.queryByRole('region', { name: `${HKEY}.title` });
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` }));
    await pickProduct(user, container, 0, '3');
    await user.type(byId(container, 'order-line-quantity-0'), '10');
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` }));
    await pickProduct(user, container, 1, '4');
    await user.type(byId(container, 'order-line-quantity-1'), '10');
    setDateTime(byId(container, 'order-delivery-at'), '2026-08-01T14:00');
    setDateTime(byId(container, 'order-pickup-at'), '2026-08-02T15:00');
    await waitForFullProbe();
    expect(card()).toBeNull();

    // The chairs fit (10 of 12), but two other orders hold the rest — worth knowing before the
    // client asks for more. The cups are gone for this window: the line is removed.
    act(() =>
      availabilityHandlers().onSuccess({
        data: {
          data: {
            availability: [
              {
                productId: 3,
                available: 12,
                holds: [
                  { orderId: 77, clientName: 'Juan Pérez', quantity: 20, reason: 'OVERLAP' },
                  { orderId: 78, clientName: 'Ana Gómez', quantity: 8, reason: 'AT_CLIENT', overdue: true },
                ],
              },
              { productId: 4, available: 0 },
            ],
          },
        },
      }),
    );
    await waitFor(() => expect(byId(container, 'order-line-product-1')).toBeNull());
    const region = card() as HTMLElement;
    expect(within(region).getByText('Juan Pérez')).toBeInTheDocument();
    expect(within(region).getByText('Ana Gómez')).toBeInTheDocument();
    expect(within(region).getByText(`${HKEY}.reasons.OVERLAP`, { exact: false })).toBeInTheDocument();
    expect(within(region).getByText(`${HKEY}.overdue.AT_CLIENT`, { exact: false })).toBeInTheDocument();
    // The removed cups keep their reason — no booking holds them, the shelf is simply that low.
    // (The watched lines drop the removed row a render after its DOM does — hence the async find.)
    expect(await within(region).findByText(`${HKEY}.removed`, { exact: false })).toBeInTheDocument();
    expect(within(region).getByText('Vasos')).toBeInTheDocument();
    expect(within(region).getByText(`${HKEY}.noHolds`)).toBeInTheDocument();

    // A second probe for the SAME window that empties the chairs too keeps both removals.
    act(() => availabilityHandlers().onSuccess(availabilityResponse([{ productId: 3, available: 0 }, { productId: 4, available: 0 }])));
    await waitFor(() => expect(byId(container, 'order-line-product-0')).toBeNull());
    await waitFor(() =>
      expect(within(card() as HTMLElement).getAllByText(`${HKEY}.removed`, { exact: false })).toHaveLength(2),
    );
    expect(within(card() as HTMLElement).getByText('Silla plegable')).toBeInTheDocument();
    expect(within(card() as HTMLElement).getByText('Vasos')).toBeInTheDocument();

    // The holder can be opened straight from the card.
    act(() =>
      availabilityHandlers().onSuccess({
        data: {
          data: {
            availability: [
              { productId: 3, available: 0, holds: [{ orderId: 77, clientName: 'Juan Pérez', quantity: 20, reason: 'OVERLAP' }] },
              { productId: 4, available: 0 },
            ],
          },
        },
      }),
    );
    await user.click(within(card() as HTMLElement).getByRole('button', { name: `${HKEY}.viewOrder` }));
    expect(navigateTo).toHaveBeenCalledWith('/panel/pedidos/77');

    // A new window is a new question: what was removed for the OLD dates stops being explained.
    setDateTime(byId(container, 'order-delivery-at'), '2026-08-05T14:00');
    await waitFor(() => expect(card()).toBeNull());
  }, 30000);

  it('offers a product whose availability is UNKNOWN — unknown is not zero', async () => {
    // A rental with no pickup chosen yet, or a product carrying no baseline, answers `undefined`.
    // Treating that as sold out would hide half the catalogue until the dates are filled in, which
    // is exactly backwards: the dates are usually the last thing typed.
    const user = userEvent.setup({ delay: null });
    const { container } = renderForm();
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` }));
    const options = await productOptions(user, container, 0);
    expect(options).toContain('Silla plegable');
    expect(options).toContain('Vasos');
  });

  it('handles adjust-only, remove-only, and empty availability payloads', async () => {
    const user = userEvent.setup({ delay: null });
    const { container } = renderForm();
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` }));
    await pickProduct(user, container, 0, '3');
    await user.type(byId(container, 'order-line-quantity-0'), '10');
    setDateTime(byId(container, 'order-delivery-at'), '2026-08-01T14:00');
    await waitForProbe();

    // An empty payload → the `?? []` fallback; nothing to reconcile.
    act(() => availabilityHandlers().onSuccess({ data: {} }));
    expect(warning).not.toHaveBeenCalled();
    expect((byId(container, 'order-line-quantity-0') as HTMLInputElement).value).toBe('10');

    // Only an adjustment (over the window, still some left) → reduced, no removal.
    act(() => availabilityHandlers().onSuccess(availabilityResponse([{ productId: 3, available: 6 }])));
    expect((byId(container, 'order-line-quantity-0') as HTMLInputElement).value).toBe('6');
    expect(warning).toHaveBeenCalledTimes(1);

    // Only a removal (nothing left) → the line slides out and is dropped. A second answer landing
    // while it is still leaving neither counts it again nor announces it twice.
    act(() => {
      availabilityHandlers().onSuccess(availabilityResponse([{ productId: 3, available: 0 }]));
      availabilityHandlers().onSuccess(availabilityResponse([{ productId: 3, available: 0 }]));
    });
    await waitFor(() => expect(byId(container, 'order-line-product-0')).toBeNull());
    expect(warning).toHaveBeenCalledTimes(2);
  }, 20000);

  it('skips reconciling lines with no product or no quantity yet', async () => {
    const user = userEvent.setup({ delay: null });
    const { container } = renderForm();
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` }));
    await pickProduct(user, container, 0, '3'); // product, but NO quantity
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` })); // an empty line (no product)
    setDateTime(byId(container, 'order-delivery-at'), '2026-08-01T14:00');
    await waitForProbe();
    // Product 3 is sold out, but its line has no quantity → left alone; the empty line is skipped too.
    act(() => availabilityHandlers().onSuccess(availabilityResponse([{ productId: 3, available: 0 }])));
    expect(byId(container, 'order-line-product-0')).toBeInTheDocument();
    expect(byId(container, 'order-line-product-1')).toBeInTheDocument();
    expect(warning).not.toHaveBeenCalled();
  }, 20000);

  it('carries an OPTIONAL map pin into the body, and omits it when none was set', async () => {
    const { container } = renderForm();
    await fillValid(container);

    // Nothing chosen: the body says nothing about a pin at all.
    await userEvent.click(screen.getByRole('button', { name: `${KEY}.actions.submit` }));
    await waitFor(() => expect(createOrder).toHaveBeenCalled());
    expect(createOrder.mock.calls[0][0]).not.toHaveProperty('deliveryCoords');

    await pickLocation();
    await userEvent.click(screen.getByRole('button', { name: `${KEY}.actions.submit` }));
    await waitFor(() => expect(createOrder).toHaveBeenCalledTimes(2));
    expect(createOrder.mock.calls[1][0]).toMatchObject({
      deliveryCoords: { lat: 14.634915, lng: -90.506883 },
    });

    // …and removing it goes back to sending nothing, rather than leaving a pin nobody wants.
    await userEvent.click(screen.getByTestId('order-delivery-coords-clear'));
    await userEvent.click(screen.getByRole('button', { name: `${KEY}.actions.submit` }));
    await waitFor(() => expect(createOrder).toHaveBeenCalledTimes(3));
    expect(createOrder.mock.calls[2][0]).not.toHaveProperty('deliveryCoords');
  }, 20000);

  it('submits a valid order → invalidates the list, toasts, and navigates', async () => {
    const { container, invalidate, navigateTo } = renderForm();
    const handlers = await fillAndSubmit(container);

    const body = createOrder.mock.calls[0][0];
    expect(body).toMatchObject({
      clientRegistryId: 3,
      eventTypeId: 1,
      deliveryName: 'María López',
      // Defaulted to the creating admin (id 1) — never unassigned.
      assignedUserId: 1,
      lines: [{ productId: 3, quantity: 25 }],
    });
    expect(body.pickupAt).toBeTruthy();

    act(() => handlers.onSuccess());
    expect(invalidate).toHaveBeenCalled();
    expect(success).toHaveBeenCalledWith(`${KEY}.successToast`, { title: `${KEY}.successTitle` });
    expect(navigateTo).toHaveBeenCalledWith('/panel/pedidos');
    // Explicit timeout like every other test that runs `fillAndSubmit`: it types through the whole
    // form, which exceeds the 5s default whenever the machine is busy.
  }, 20000);

  it('maps a stock 409 onto the offending line and shows the banner', async () => {
    const { container } = renderForm();
    const handlers = await fillAndSubmit(container);

    act(() =>
      handlers.onError(
        axiosError(409, 'Sin disponibilidad', { conflicts: [{ productId: 3, productName: 'Silla', requested: 25, available: 10 }] }),
      ),
    );
    expect(await screen.findByText(`${KEY}.errors.lineUnavailable`)).toBeInTheDocument();
    expect(screen.getByText('Sin disponibilidad')).toBeInTheDocument();
  }, 20000);

  it('probes the DRIVER half too, and puts a clash on the date field with a way out', async () => {
    const user = userEvent.setup({ delay: null });
    const { container, navigateTo } = renderForm();
    await fillValid(container);
    await waitForFullProbe();
    // The assignee rides the same request as the products — one keystroke, both answers.
    expect(lastProbeBody()).toMatchObject({ assignedUserId: 1 });
    expect(lastProbeBody()?.['excludeOrderId']).toBeUndefined();

    act(() =>
      availabilityHandlers().onSuccess(
        driverResponse({
          available: false,
          gapMinutes: 60,
          selfOverlap: false,
          driverName: 'Ana Ruiz',
          conflicts: [
            // The same order clashing twice (its delivery AND its collection) is ONE link. (The
            // first carries no name — an older payload — and still words a sentence, never "undefined".)
            { orderId: 42, at: new Date('2026-08-01T14:30:00').toISOString(), kind: 'DELIVERY', blocks: 'DELIVERY' },
            { orderId: 42, at: new Date('2026-08-02T15:20:00').toISOString(), kind: 'COLLECTION', blocks: 'COLLECTION', clientName: 'Juan Pérez' },
          ],
        }),
      ),
    );

    // Submitting re-runs the resolver, which layers the live answer on the schema result: the
    // message lands on the DATE (never on a line's quantity — that is the stock conflict's field)
    // and the save is blocked before it can be refused.
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.submit` }));
    expect((await screen.findAllByText(`${DKEY}.conflict`)).length).toBeGreaterThan(0);
    expect(createOrder).not.toHaveBeenCalled();

    // …and the admin can go look at the order that is in the way — named by its CLIENT, once.
    const links = screen.getAllByRole('button', { name: `${DKEY}.viewClientOrder` });
    expect(links).toHaveLength(1);
    await user.click(links[0]);
    expect(navigateTo).toHaveBeenCalledWith('/panel/pedidos/42');
  }, 20000);

  it('marks the PICKUP when the order’s own two events are too close, with nothing to open', async () => {
    const user = userEvent.setup({ delay: null });
    const { container } = renderForm();
    await fillValid(container);
    await waitForFullProbe();
    act(() =>
      availabilityHandlers().onSuccess(
        driverResponse({ available: false, gapMinutes: 60, selfOverlap: true, conflicts: [] }),
      ),
    );

    await user.click(screen.getByRole('button', { name: `${KEY}.actions.submit` }));
    expect(await screen.findByText(`${DKEY}.selfOverlap`)).toBeInTheDocument();
    // A self-overlap is two dates of THIS order — there is no other order to look at.
    expect(screen.queryByRole('button', { name: `${DKEY}.viewOrder` })).toBeNull();
    expect(createOrder).not.toHaveBeenCalled();
  }, 20000);

  it('a driver answer stops applying the moment the window changes', async () => {
    const user = userEvent.setup({ delay: null });
    const { container } = renderForm();
    await fillValid(container);
    await waitForFullProbe();
    act(() =>
      availabilityHandlers().onSuccess(
        driverResponse({
          available: false,
          gapMinutes: 60,
          selfOverlap: false,
          driverName: 'Ana Ruiz',
          conflicts: [
            { orderId: 42, at: new Date('2026-08-01T14:30:00').toISOString(), kind: 'DELIVERY', blocks: 'COLLECTION' },
          ],
        }),
      ),
    );
    expect(await screen.findByRole('button', { name: `${DKEY}.viewOrder` })).toBeInTheDocument();

    // Moving the delivery asks a different question, so the old answer is discarded immediately —
    // not 400ms later when the next probe lands. Otherwise the form would keep refusing a slot the
    // admin has already left.
    setDateTime(byId(container, 'order-delivery-at'), '2026-08-03T09:00');
    setDateTime(byId(container, 'order-pickup-at'), '2026-08-04T09:00');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: `${DKEY}.viewOrder` })).toBeNull(),
    );
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.submit` }));
    await waitFor(() => expect(createOrder).toHaveBeenCalled());
  }, 20000);

  it('words a logistics 409 from the SERVER’s payload, not from the generic fallback', async () => {
    const { container } = renderForm();
    const handlers = await fillAndSubmit(container);

    act(() =>
      handlers.onError(
        axiosError(409, 'Conflicto', {
          driverConflict: {
            orderId: 42,
            at: new Date('2026-08-01T14:30:00').toISOString(),
            kind: 'DELIVERY',
            blocks: 'DELIVERY',
            clientName: 'Juan Pérez',
            driverName: 'Ana Ruiz',
            gapMinutes: 60,
          },
        }),
      ),
    );
    // The server's own sentence, not "revisa los datos": it knows who, whose order, when and what
    // gap it enforces.
    expect(await screen.findByText(`${DKEY}.saveConflict`)).toBeInTheDocument();

    // A payload without the name still words a sentence (blank rather than "undefined").
    act(() =>
      handlers.onError(
        axiosError(409, 'Conflicto', {
          driverConflict: {
            orderId: 42,
            at: new Date('2026-08-01T14:30:00').toISOString(),
            kind: 'DELIVERY',
            blocks: 'DELIVERY',
            gapMinutes: 60,
          },
        }),
      ),
    );
    expect(await screen.findByText(`${DKEY}.saveConflict`)).toBeInTheDocument();

    act(() => handlers.onError(axiosError(409, 'Conflicto', { selfOverlap: { gapMinutes: 45 } })));
    expect(await screen.findByText(`${DKEY}.saveSelfOverlap`)).toBeInTheDocument();
  }, 20000);

  it('surfaces a 400 inline and a 500 as a toast', async () => {
    const { container } = renderForm();
    const handlers = await fillAndSubmit(container);
    act(() => handlers.onError(axiosError(400, 'Datos inválidos')));
    expect(await screen.findByText('Datos inválidos')).toBeInTheDocument();
    act(() => handlers.onError(axiosError(500)));
    expect(error).toHaveBeenCalled();
    // Explicit timeout like every other test that types through this form: the 5s default
    // is not enough once the whole suite runs in parallel.
  }, 20000);

  it('cancel navigates back to the agenda', async () => {
    const { navigateTo } = renderForm();
    await userEvent.click(screen.getByRole('button', { name: `${KEY}.actions.cancel` }));
    expect(navigateTo).toHaveBeenCalledWith('/panel/pedidos');
  });

  it('ignores a submit while a create is already in flight', async () => {
    useCreateOrder.mockReturnValue({ createOrder, isPending: true });
    const { container } = renderForm();
    await fillValid(container);
    const form = document.getElementById('create-order-form') as HTMLFormElement;
    await act(async () => form.requestSubmit());
    expect(createOrder).not.toHaveBeenCalled();
    // Explicit timeout like every other test that types through this form: the 5s default
    // is not enough once the whole suite runs in parallel.
  }, 20000);

  it('a 409 without structured conflicts still shows the banner (no per-line mapping)', async () => {
    const { container } = renderForm();
    const handlers = await fillAndSubmit(container);
    act(() => handlers.onError(axiosError(409, 'Conflicto')));
    expect(await screen.findByText('Conflicto')).toBeInTheDocument();
    // Explicit timeout like every other test that types through this form: the 5s default
    // is not enough once the whole suite runs in parallel.
  }, 20000);

  it('a conflict for a product not in the order is ignored for line mapping', async () => {
    const { container } = renderForm();
    const handlers = await fillAndSubmit(container);
    act(() =>
      handlers.onError(
        axiosError(409, 'Conflicto', { conflicts: [{ productId: 999, productName: 'Otro', requested: 1, available: 0 }] }),
      ),
    );
    // The banner still shows; no line error is mapped (product 999 isn't in the order).
    expect(await screen.findByText('Conflicto')).toBeInTheDocument();
    expect(screen.queryByText(`${KEY}.errors.lineUnavailable`)).not.toBeInTheDocument();
    // Explicit timeout like every other test that types through this form: the 5s default
    // is not enough once the whole suite runs in parallel.
  }, 20000);

  it('prefill tolerates a client with no contacts or addresses', async () => {
    const bare: ClientRegistry = { id: 7, name: 'Solo Nombre', contacts: [], addresses: [], createdAt: 'x' };
    useClientRegistries.mockReturnValue(q({ data: [bare] }));
    const { container } = renderForm();
    await userEvent.selectOptions(byId(container, 'order-client'), '7');
    await waitFor(() =>
      expect((byId(container, 'order-delivery-name') as HTMLInputElement).value).toBe('Solo Nombre'),
    );
    // No contact/address to prefill — those fields stay empty.
    expect((byId(container, 'order-delivery-contact') as HTMLInputElement).value).toBe('');
  });

  it('closes the registry modal when it asks to close', async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.newClient` }));
    expect(screen.getByRole('button', { name: 'stub-registry-close' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'stub-registry-close' }));
    expect(screen.queryByRole('button', { name: 'stub-registry-close' })).not.toBeInTheDocument();
  });

  it('scales the reconciliation toast duration with the number of changes (capped)', () => {
    expect(reconcileToastDuration(1)).toBe(7600); // base 6000 + one 1600 step
    expect(reconcileToastDuration(3)).toBe(10800); // base + three steps
    expect(reconcileToastDuration(50)).toBe(15000); // capped, never overstays
  });

  it('caps a line quantity at the product availability and blocks an over-stock submit', async () => {
    const user = userEvent.setup({ delay: null });
    // A product carrying an Admin availability baseline — the cap exists even before a window is set.
    useOrderProducts.mockReturnValue(q({ data: [{ ...rentalProduct, available: 5 }] }));
    const { container } = renderForm();
    await user.selectOptions(byId(container, 'order-client'), '3');
    await user.selectOptions(byId(container, 'order-event-type'), '1');
    setDateTime(byId(container, 'order-delivery-at'), '2026-08-01T14:00');
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` }));
    await pickProduct(user, container, 0, '3');
    // The ceiling is STATED under the field (never a native `max`, which would block the submit
    // with the browser's own words and stop an admin correcting paperwork from typing a real number).
    expect(await screen.findByText(`${KEY}.availability.count`)).toBeInTheDocument();
    expect(byId(container, 'order-line-quantity-0')).not.toHaveAttribute('max');
    // Typing over the baseline + submitting is blocked with the per-line "only N available" message.
    await user.type(byId(container, 'order-line-quantity-0'), '9');
    await waitFor(() => expect(byId(container, 'order-pickup-at')).toBeInTheDocument());
    setDateTime(byId(container, 'order-pickup-at'), '2026-08-02T15:00');
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.submit` }));
    expect(await screen.findByText(`${KEY}.errors.lineUnavailable`)).toBeInTheDocument();
    expect(createOrder).not.toHaveBeenCalled();
  }, 20000);
});

describe('OrderForm (edit mode)', () => {
  const EKEY = 'modules.panel.orders.edit';

  it('reopens on the order EXACTLY as it stands, and saving an untouched form sends it back', async () => {
    const { container, invalidate, setData, navigateTo } = renderForm({
      mode: 'edit',
      order: existingOrder,
    });

    // Every value is the order's own — including the client, whose current defaults must NOT
    // overwrite the snapshots that were actually agreed for this event.
    expect(byId(container, 'order-client')).toHaveValue('3');
    expect(byId(container, 'order-delivery-address')).toHaveValue('Salón del club, entrada norte');
    expect(byId(container, 'order-delivery-contact')).toHaveValue('5555-0000');
    // Strings, because these are TEXT inputs the schema parses (see `@utils/numericInput`).
    expect(byId(container, 'order-delivery-amount')).toHaveValue('75');
    expect(byId(container, 'order-assigned-user')).toHaveValue('5');
    expect(byId(container, 'order-line-quantity-0')).toHaveValue('25');

    await userEvent.click(screen.getByRole('button', { name: `${EKEY}.actions.submit` }));
    await waitFor(() => expect(updateOrder).toHaveBeenCalled());
    expect(createOrder).not.toHaveBeenCalled();
    const [payload, handlers] = updateOrder.mock.calls[0] as [
      { orderId: number; body: Record<string, unknown> },
      { onSuccess: (response: unknown) => void; onError: (e: unknown) => void },
    ];
    expect(payload.orderId).toBe(12);
    expect(payload.body).toMatchObject({
      clientRegistryId: 3,
      eventTypeId: 1,
      deliveryName: 'Cliente de la fiesta',
      deliveryAddress: 'Salón del club, entrada norte',
      deliveryAmount: 75,
      assignedUserId: 5,
      lines: [{ productId: 3, quantity: 25 }],
    });
    // An edit can never rewrite how the order was PAID — the field is not in the body at all, so a
    // full-state save cannot erase a recorded payment.
    expect(payload.body).not.toHaveProperty('paymentMethodId');

    // The response IS the re-projected order: it seeds the detail cache so arriving back shows the
    // saved state with no flash of the values we just replaced…
    const saved = { id: 12, clientName: 'Cliente de la fiesta', totalAmount: 675 };
    handlers.onSuccess({ data: { data: { order: saved } } });
    expect(setData).toHaveBeenCalledWith([QueryKeys.ORDER, 12], saved);
    // …and BOTH caches then re-sync from the server (the order may have been advanced meanwhile;
    // the agenda row shows this order's dates, client and total).
    expect(invalidate).toHaveBeenCalledWith({ queryKey: [QueryKeys.ORDERS] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: [QueryKeys.ORDER, 12] });
    expect(success).toHaveBeenCalled();
    expect(navigateTo).toHaveBeenCalledWith('/panel/pedidos/12');
  }, 20000);

  it('still re-syncs when the response carries no envelope', async () => {
    const { setData, invalidate } = renderForm({ mode: 'edit', order: existingOrder });
    await userEvent.click(screen.getByRole('button', { name: `${EKEY}.actions.submit` }));
    await waitFor(() => expect(updateOrder).toHaveBeenCalled());
    const handlers = updateOrder.mock.calls[0][1] as { onSuccess: (r: unknown) => void };

    handlers.onSuccess({ data: {} });
    expect(setData).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: [QueryKeys.ORDER, 12] });
  }, 20000);

  it('lets an EDIT move the delivery date freely — a correction is not a scheduling decision', async () => {
    const { container } = renderForm({ mode: 'edit', order: existingOrder });
    // No native floor: the picker must not fight the rule the schema drops.
    expect(byId(container, 'order-delivery-at')).not.toHaveAttribute('min');

    // A date well before "now" saves without complaint (the pickup rule still applies).
    setDateTime(byId(container, 'order-delivery-at'), '2026-07-01T09:00');
    setDateTime(byId(container, 'order-pickup-at'), '2026-07-02T09:00');
    await userEvent.click(screen.getByRole('button', { name: `${EKEY}.actions.submit` }));
    await waitFor(() => expect(updateOrder).toHaveBeenCalled());
    expect(screen.queryByText(`${KEY}.errors.deliveryInPast`)).not.toBeInTheDocument();
  }, 20000);

  it('routes an edit failure through the same doctrine as create (per-line 409 + inline banner)', async () => {
    renderForm({ mode: 'edit', order: existingOrder });
    await userEvent.click(screen.getByRole('button', { name: `${EKEY}.actions.submit` }));
    await waitFor(() => expect(updateOrder).toHaveBeenCalled());
    const handlers = updateOrder.mock.calls[0][1] as Handlers;

    handlers.onError(
      axiosError(409, undefined, {
        conflicts: [{ productId: 3, productName: 'Silla plegable', requested: 25, available: 4 }],
      }),
    );
    expect(await screen.findByText(`${KEY}.errors.lineUnavailable`)).toBeInTheDocument();
  }, 20000);

  it('an edit that contradicts the recorded deposit settlement lands INLINE with the server\'s words', async () => {
    renderForm({ mode: 'edit', order: existingOrder });
    await userEvent.click(screen.getByRole('button', { name: `${EKEY}.actions.submit` }));
    await waitFor(() => expect(updateOrder).toHaveBeenCalled());
    const handlers = updateOrder.mock.calls[0][1] as Handlers;

    // A bare 409 (no stock list, no logistics payload): nothing maps onto a line — the banner says
    // exactly what the API said (deshaz el registro del depósito primero), never a stock message.
    act(() => handlers.onError(axiosError(409, 'Deshaz el registro del depósito primero.')));
    expect(await screen.findByText('Deshaz el registro del depósito primero.')).toBeInTheDocument();
    expect(screen.queryByText(`${KEY}.errors.lineUnavailable`)).not.toBeInTheDocument();
  }, 20000);

  it('excludes ITSELF from the driver probe — an order cannot block its own dates', async () => {
    renderForm({ mode: 'edit', order: existingOrder });
    await waitForProbe();
    // Without this the order would clash with the two blocks it already occupies, and every edit
    // would open reporting a conflict with itself.
    expect(lastProbeBody()).toMatchObject({ excludeOrderId: 12, assignedUserId: 5 });
  }, 20000);

  it('applies NO stock cap to an order that reserves nothing — paperwork, not a claim', async () => {
    // Cancelled or finished: the server moves no stock for this edit and can never 409 on it, so
    // the form must not cap either. It used to clamp the input's `max`, quote a ceiling in the
    // hint, and silently REDUCE the historical quantity to today's shelf on the next probe.
    const finished = { ...existingOrder, holdsInventory: false } as unknown as OrderDetail;
    const { container } = renderForm({ mode: 'edit', order: finished });
    await waitForProbe();

    act(() => availabilityHandlers().onSuccess(availabilityResponse([{ productId: 3, available: 2 }])));

    expect((byId(container, 'order-line-quantity-0') as HTMLInputElement).value).toBe('25');
    expect(byId(container, 'order-line-quantity-0')).not.toHaveAttribute('max');
    expect(warning).not.toHaveBeenCalled();
    expect(screen.queryByText(`${KEY}.availability.count`)).not.toBeInTheDocument();

    // And it still SAVES: the resolver adds no line error for a quantity above the shelf.
    await userEvent.click(screen.getByRole('button', { name: `${EKEY}.actions.submit` }));
    await waitFor(() => expect(updateOrder).toHaveBeenCalled());
  }, 20000);

  it('keeps capping a LIVE order — the exception is the exception', async () => {
    const { container } = renderForm({ mode: 'edit', order: existingOrder });
    await waitForProbe();

    act(() => availabilityHandlers().onSuccess(availabilityResponse([{ productId: 3, available: 2 }])));

    expect((byId(container, 'order-line-quantity-0') as HTMLInputElement).value).toBe('2');
    expect(warning).toHaveBeenCalled();
  }, 20000);

  it('backs out to the ORDER, not the agenda — you came from the order', async () => {
    const { navigateTo } = renderForm({ mode: 'edit', order: existingOrder });
    await userEvent.click(screen.getByRole('button', { name: `${KEY}.actions.cancel` }));
    expect(navigateTo).toHaveBeenCalledWith('/panel/pedidos/12');
  });
});

describe('OrderForm — silent draft', () => {
  /** A draft good enough to prove restoration, without filling twenty fields. */
  const seedDraft = (over: Record<string, unknown> = {}): void => {
    Storage.set(StorageKeys.ORDER_CREATE_DRAFT, {
      ...createOrderDefaultValues,
      clientRegistryId: 3,
      eventTypeId: 1,
      deliveryName: 'Borrador guardado',
      deliveryContact: '5555-0000',
      deliveryAddress: 'Dirección del borrador',
      deliveryAmount: '77',
      ...over,
    });
  };

  const noteContainer = (): Element | null =>
    screen.getByText(`${SKETCH_KEY}.restored`, { exact: false }).closest('[aria-hidden]');

  it('autosaves as the admin types, so a refresh loses nothing', async () => {
    const { container } = renderForm();
    await userEvent.type(byId(container, 'order-delivery-name'), 'María');
    await waitFor(() =>
      expect(
        Storage.get<{ deliveryName: string }>(StorageKeys.ORDER_CREATE_DRAFT)?.deliveryName,
      ).toBe('María'),
    );
  });

  it('restores a stored draft with a visible note, and discards it on demand', async () => {
    seedDraft();
    const { container } = renderForm();
    expect((byId(container, 'order-delivery-name') as HTMLInputElement).value).toBe(
      'Borrador guardado',
    );
    expect(noteContainer()).toHaveAttribute('aria-hidden', 'false');

    await userEvent.click(screen.getByRole('button', { name: `${SKETCH_KEY}.discard` }));
    // The lines slide out first; the form resets once they have left.
    await waitFor(() => expect((byId(container, 'order-delivery-name') as HTMLInputElement).value).toBe(''));
    await waitFor(() => expect(Storage.get(StorageKeys.ORDER_CREATE_DRAFT)).toBeNull());
    expect(noteContainer()).toHaveAttribute('aria-hidden', 'true');
  });

  it('does NOT let the client prefill overwrite what the draft restored', async () => {
    // The regression this whole seeding-vs-reset design exists to prevent: client 3's saved address
    // is "Hacienda Real …", and mounting with a draft that names the same client must not re-run
    // the prefill and replace the admin's own edits with the client's current defaults.
    seedDraft();
    const { container } = renderForm();
    expect((byId(container, 'order-delivery-address') as HTMLInputElement).value).toBe(
      'Dirección del borrador',
    );
    expect((byId(container, 'order-delivery-amount') as HTMLInputElement).value).toBe('77');
  });

  it('keeps the note collapsed (hidden and inert) when there is no draft to restore', () => {
    renderForm();
    expect(noteContainer()).toHaveAttribute('aria-hidden', 'true');
    expect(noteContainer()).toHaveAttribute('inert');
  });

  it('offers to EMPTY the cart, never to switch it off — the sketch is always kept', () => {
    // The order draft is the admin's cart (owner, 2026-11-09): a cart that can be switched off is a
    // button that silently does nothing, so the product form's "Desactivar borradores" is not here.
    seedDraft();
    renderForm();
    expect(screen.getByRole('button', { name: `${SKETCH_KEY}.discard` })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: `${DRAFT_KEY}.disable` })).not.toBeInTheDocument();
  });

  it('restores LINES the cart put there — the grid builds the very same blank order', async () => {
    // A cart started on the product grid is a pristine order (assignee = the signed-in admin) plus
    // lines; the form opens on exactly that, with the line's product picked and its quantity.
    Storage.set(StorageKeys.ORDER_CREATE_DRAFT, {
      ...createOrderDefaultValues,
      assignedUserId: 1,
      lines: [{ productId: 3, variantId: null, pickedValues: [], quantity: '4', isRental: true }],
    });
    const { container } = renderForm();
    expect(byId(container, 'order-line-product-0')).toHaveTextContent('Silla plegable');
    expect((byId(container, 'order-line-quantity-0') as HTMLInputElement).value).toBe('4');
    expect(noteContainer()).toHaveAttribute('aria-hidden', 'false');

    // "Vaciar pedido": the line slides out, THEN the form resets — and the empty-list note eases in.
    await userEvent.click(screen.getByRole('button', { name: `${SKETCH_KEY}.discard` }));
    await waitFor(() => expect(container.querySelectorAll('[data-order-line]')).toHaveLength(0));
    expect(screen.getByText('modules.panel.orders.create.lines.empty')).toBeInTheDocument();
    expect(Storage.get(StorageKeys.ORDER_CREATE_DRAFT)).toBeNull();
  });

  it('merges the LINES another tab changed, instead of overwriting them on the next autosave', async () => {
    // Tab B's grid added vasos and took the chairs to 6; tab A (this form) must follow — a line that
    // went slides out, one that changed takes the new quantity, one that arrived is appended.
    Storage.set(StorageKeys.ORDER_CREATE_DRAFT, {
      ...createOrderDefaultValues,
      assignedUserId: 1,
      deliveryName: 'Pestaña A',
      lines: [
        { productId: 3, variantId: null, pickedValues: [], quantity: '4', isRental: true },
        { productId: null, variantId: null, pickedValues: [], quantity: '', isRental: false },
      ],
    });
    const { container } = renderForm();
    const fromOtherTab = (lines: unknown[]): void => {
      localStorage.setItem(
        StorageKeys.ORDER_CREATE_DRAFT,
        JSON.stringify({ ...createOrderDefaultValues, assignedUserId: 1, deliveryName: 'Pestaña B', lines }),
      );
      act(() => {
        window.dispatchEvent(new StorageEvent('storage', { key: StorageKeys.ORDER_CREATE_DRAFT }));
      });
    };
    fromOtherTab([
      { productId: 3, variantId: null, pickedValues: [], quantity: '6', isRental: true },
      { productId: 4, variantId: null, pickedValues: [], quantity: '2', isRental: false },
    ]);
    await waitFor(() => expect(byId(container, 'order-line-product-2')).toHaveTextContent('Vasos'));
    expect((byId(container, 'order-line-quantity-0') as HTMLInputElement).value).toBe('6');
    expect((byId(container, 'order-line-quantity-2') as HTMLInputElement).value).toBe('2');
    // The blank row and every other field stay THIS form's own.
    expect(byId(container, 'order-line-product-1')).toBeInTheDocument();
    expect((byId(container, 'order-delivery-name') as HTMLInputElement).value).toBe('Pestaña A');

    // An unrelated key moves nothing.
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: StorageKeys.CSRF }));
    });
    // Tab B emptied its cart (`clear()` → `key: null`): the product lines slide out.
    localStorage.removeItem(StorageKeys.ORDER_CREATE_DRAFT);
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: null }));
    });
    await waitFor(() => expect(container.querySelectorAll('[data-order-line]')).toHaveLength(1));
  });

  it('follows picks another tab made on a GENERIC line', async () => {
    Storage.set(StorageKeys.ORDER_CREATE_DRAFT, {
      ...createOrderDefaultValues,
      assignedUserId: 1,
      lines: [{ productId: 3, variantId: null, pickedValues: [], quantity: '4', isRental: true }],
    });
    const { container } = renderForm();
    localStorage.setItem(
      StorageKeys.ORDER_CREATE_DRAFT,
      JSON.stringify({
        ...createOrderDefaultValues,
        assignedUserId: 1,
        lines: [{ productId: 3, variantId: null, pickedValues: [9], quantity: '4', isRental: true }],
      }),
    );
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: StorageKeys.ORDER_CREATE_DRAFT }));
    });
    // The form's NEXT autosave carries the merged picks (it would have written `[]` back otherwise).
    await userEvent.type(byId(container, 'order-delivery-name'), 'X');
    await waitFor(() => {
      const stored = Storage.get<{ deliveryName: string; lines: { pickedValues: unknown[] }[] }>(
        StorageKeys.ORDER_CREATE_DRAFT,
      );
      expect(stored?.deliveryName).toBe('X');
      expect(stored?.lines[0]?.pickedValues).toEqual([9]);
    });
  });

  it('EDIT never drafts — server state is what an existing order is', async () => {
    // A stale edit draft restored over an order somebody else already changed would silently
    // resurrect old values; a refresh simply reloads the live order instead.
    const { container } = renderForm({ mode: 'edit', order: existingOrder });
    await userEvent.type(byId(container, 'order-delivery-name'), 'X');
    await waitFor(() =>
      expect((byId(container, 'order-delivery-name') as HTMLInputElement).value).toContain('X'),
    );
    expect(Storage.get(StorageKeys.ORDER_CREATE_DRAFT)).toBeNull();
  });

  it('clears the draft once the order actually exists', async () => {
    const { container } = renderForm();
    const handlers = await fillAndSubmit(container);
    act(() => handlers.onSuccess());
    expect(Storage.get(StorageKeys.ORDER_CREATE_DRAFT)).toBeNull();
  });
});

// ── VARIATIONS ──────────────────────────────────────────────────────────────────────────────────
// A tablecloth: Color (Rojo 1, Azul 2) × Tamaño (Redondo 3, Cuadrado 4). Azul · Cuadrado is sold out.
const mantelValue = (id: number, name: string) => ({ id, name, sortOrder: id, images: [] });
const mantel: Product = {
  ...rentalProduct,
  id: 7,
  name: 'Mantel',
  available: 12,
  options: [
    { id: 10, name: 'Color', sortOrder: 0, kind: 'generic' as const, values: [mantelValue(1, 'Rojo'), mantelValue(2, 'Azul')] },
    { id: 11, name: 'Tamaño', sortOrder: 1, kind: 'generic' as const, values: [mantelValue(3, 'Redondo'), mantelValue(4, 'Cuadrado')] },
  ],
  variants: [
    { id: 71, valueIds: [1, 3], label: 'Rojo · Redondo', isDefault: true, rentPrice: 9, available: 5 },
    { id: 72, valueIds: [1, 4], label: 'Rojo · Cuadrado', isDefault: false, rentPrice: 6, available: 3 },
    { id: 73, valueIds: [2, 3], label: 'Azul · Redondo', isDefault: false, rentPrice: 6, available: 4 },
    { id: 74, valueIds: [2, 4], label: 'Azul · Cuadrado', isDefault: false, rentPrice: 6, available: 0 },
  ],
};
// One option, one value, one variation — nothing to choose.
const camino: Product = {
  ...rentalProduct,
  id: 8,
  name: 'Camino de mesa',
  options: [{ id: 20, name: 'Color', sortOrder: 0, kind: 'generic' as const, values: [mantelValue(5, 'Dorado')] }],
  variants: [{ id: 81, valueIds: [5], label: 'Dorado', isDefault: true, rentPrice: 4, available: 9 }],
};

describe('OrderForm — variations', () => {
  beforeEach(() => {
    useOrderProducts.mockReturnValue(q({ data: [rentalProduct, saleProduct, mantel, camino] }));
  });

  const optionValues = (select: HTMLElement) =>
    within(select).getAllByRole('option').map((option) => option.textContent);

  /** Client + event + window, then a line of the given product (no quantity). */
  const startLine = async (container: HTMLElement, productId: string, index = 0): Promise<void> => {
    const user = userEvent.setup();
    if (index === 0) {
      await user.selectOptions(byId(container, 'order-client'), '3');
      await user.selectOptions(byId(container, 'order-event-type'), '1');
      setDateTime(byId(container, 'order-delivery-at'), '2026-08-01T14:00');
      setDateTime(byId(container, 'order-pickup-at'), '2026-08-02T15:00');
    }
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` }));
    await pickProduct(user, container, index, productId);
  };

  it('asks for the variation per option, cascades, prices it, and sends it', async () => {
    const user = userEvent.setup();
    const { container } = renderForm();
    await startLine(container, '7');
    const color = byId(container, 'order-line-0-option-10');
    const size = byId(container, 'order-line-0-option-11');
    expect(optionValues(color)).toEqual([`${KEY}.fields.lineOptionPlaceholder`, 'Rojo', 'Azul']);
    // No variation yet → no stock figure of its own to quote.
    expect(byId(container, 'order-line-quantity-0').closest('div')?.textContent).not.toContain(
      `${KEY}.availability.count`,
    );
    await user.type(byId(container, 'order-line-quantity-0'), '2');

    // Submitting without a variation names the problem on the line.
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.submit` }));
    expect(await screen.findByText(`${KEY}.errors.requiredLineVariant`)).toBeInTheDocument();
    expect(createOrder).not.toHaveBeenCalled();

    // Azul: its sold-out Cuadrado is not offered (cascade + availability). A partial pick re-checks
    // because the error is already showing.
    await user.selectOptions(color, '2');
    expect(optionValues(size)).toEqual([`${KEY}.fields.lineOptionPlaceholder`, 'Redondo']);
    expect(screen.getByText(`${KEY}.errors.requiredLineVariant`)).toBeInTheDocument();

    // Rojo · Redondo resolves the variation: the error clears and its OWN price is quoted.
    await user.selectOptions(color, '1');
    await user.selectOptions(size, '3');
    await waitFor(() =>
      expect(screen.queryByText(`${KEY}.errors.requiredLineVariant`)).not.toBeInTheDocument(),
    );
    expect(screen.getAllByText('Q 9.00').length).toBeGreaterThan(0);

    // Clearing a pick takes the variation away again.
    await user.selectOptions(size, '');
    await user.selectOptions(size, '3');

    await user.click(screen.getByRole('button', { name: `${KEY}.actions.submit` }));
    await waitFor(() => expect(createOrder).toHaveBeenCalled());
    expect(createOrder.mock.calls[0][0].lines).toEqual([{ productId: 7, variantId: 71, quantity: 2 }]);
  });

  it('a SHARED-stock product: its variations draw on ONE pool across lines', async () => {
    // A flower arrangement with or without a balloon — the same 5 arrangements either way.
    const arreglo: Product = {
      ...rentalProduct,
      id: 9,
      name: 'Arreglo',
      available: 5,
      sharedStock: true,
      options: [
        { id: 30, name: 'Extra', sortOrder: 0, kind: 'generic' as const, values: [mantelValue(6, 'Sin globo'), mantelValue(7, 'Con globo')] },
      ],
      variants: [
        { id: 91, valueIds: [6], label: 'Sin globo', isDefault: true, rentPrice: 100, available: 5 },
        { id: 92, valueIds: [7], label: 'Con globo', isDefault: false, rentPrice: 140, available: 5 },
      ],
    };
    useOrderProducts.mockReturnValue(q({ data: [rentalProduct, arreglo] }));
    const user = userEvent.setup();
    const { container } = renderForm();
    await startLine(container, '9');
    await user.selectOptions(byId(container, 'order-line-0-option-30'), '6');
    await user.type(byId(container, 'order-line-quantity-0'), '3');
    await startLine(container, '9', 1);
    await user.selectOptions(byId(container, 'order-line-1-option-30'), '7');
    // Line 1 is quoted what line 0 leaves of the pool.
    await waitFor(() => expect(screen.getAllByText(`${KEY}.availability.count`)).toHaveLength(2));
    // 3 + 3 > 5: each variation alone would have room, the pool does not.
    await user.type(byId(container, 'order-line-quantity-1'), '3');
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.submit` }));
    expect(await screen.findAllByText(`${KEY}.errors.lineUnavailable`)).not.toHaveLength(0);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('a partial pick before any submit stays quiet', async () => {
    const user = userEvent.setup();
    const { container } = renderForm();
    await startLine(container, '7');
    await user.selectOptions(byId(container, 'order-line-0-option-10'), '1');
    expect(screen.queryByText(`${KEY}.errors.requiredLineVariant`)).not.toBeInTheDocument();
  });

  it('identifies lines by PAIR: a second line of the product offers only what is left', async () => {
    const user = userEvent.setup();
    const { container } = renderForm();
    await startLine(container, '7');
    await user.selectOptions(byId(container, 'order-line-0-option-10'), '1');
    await user.selectOptions(byId(container, 'order-line-0-option-11'), '3'); // Rojo · Redondo
    await startLine(container, '7', 1);
    await user.selectOptions(byId(container, 'order-line-1-option-10'), '1');
    // Rojo · Redondo belongs to line 0 → only Cuadrado is left under Rojo.
    expect(optionValues(byId(container, 'order-line-1-option-11'))).toEqual([
      `${KEY}.fields.lineOptionPlaceholder`,
      'Cuadrado',
    ]);
    await user.selectOptions(byId(container, 'order-line-1-option-11'), '4');
    // Line 0 switching to Azul: Azul · Redondo is free, so the size is kept.
    await user.selectOptions(byId(container, 'order-line-0-option-10'), '2');
    expect((byId(container, 'order-line-0-option-11') as HTMLSelectElement).value).toBe('3');
    // Rojo · Redondo freed again; take Azul's last one on a third line → the product is exhausted.
    await startLine(container, '7', 2);
    await user.selectOptions(byId(container, 'order-line-2-option-10'), '1');
    await user.selectOptions(byId(container, 'order-line-2-option-11'), '3');
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` }));
    expect(await productOptions(user, container, 3)).not.toContain('Mantel');
  });

  it('takes the ONLY variation by itself, and a product change resets the pick', async () => {
    const user = userEvent.setup();
    const { container } = renderForm();
    await startLine(container, '8');
    await waitFor(() =>
      expect((byId(container, 'order-line-0-option-20') as HTMLSelectElement).value).toBe('5'),
    );
    await user.type(byId(container, 'order-line-quantity-0'), '1');
    // Its own stock is quoted once the variation is known.
    expect(await screen.findByText(`${KEY}.availability.count`)).toBeInTheDocument();
    await pickProduct(user, container, 0, '3');
    expect(byId(container, 'order-line-0-option-20')).toBeNull();
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.submit` }));
    await waitFor(() => expect(createOrder).toHaveBeenCalled());
    expect(createOrder.mock.calls[0][0].lines).toEqual([{ productId: 3, quantity: 1 }]);
  });

  it('re-checks a typed quantity against the variation once it is picked', async () => {
    const user = userEvent.setup();
    const { container } = renderForm();
    await startLine(container, '7');
    await user.type(byId(container, 'order-line-quantity-0'), '4');
    await user.tab();
    await user.selectOptions(byId(container, 'order-line-0-option-10'), '1');
    await user.selectOptions(byId(container, 'order-line-0-option-11'), '4'); // Rojo · Cuadrado: 3
    expect(await screen.findByText(`${KEY}.errors.lineUnavailable`)).toBeInTheDocument();
  });

  it('reconciles a line against ITS variation and names it with the variation', async () => {
    const user = userEvent.setup();
    const { container } = renderForm();
    await startLine(container, '7');
    await user.selectOptions(byId(container, 'order-line-0-option-10'), '1');
    await user.selectOptions(byId(container, 'order-line-0-option-11'), '3');
    await user.type(byId(container, 'order-line-quantity-0'), '5');
    await startLine(container, '7', 1); // no variation yet → never reconciled
    await user.type(byId(container, 'order-line-quantity-1'), '9');
    await waitForFullProbe();
    act(() =>
      availabilityHandlers().onSuccess({
        data: {
          data: {
            availability: [
              { productId: 7, available: 2, variants: [{ variantId: 71, available: 2 }] },
            ],
          },
        },
      }),
    );
    await waitFor(() =>
      expect((byId(container, 'order-line-quantity-0') as HTMLInputElement).value).toBe('2'),
    );
    expect((byId(container, 'order-line-quantity-1') as HTMLInputElement).value).toBe('9');
    expect(warning).toHaveBeenCalled();
  });

  it('maps a stock 409 onto the line holding that (product, variation) pair', async () => {
    const user = userEvent.setup();
    const { container } = renderForm();
    await startLine(container, '7');
    await user.selectOptions(byId(container, 'order-line-0-option-10'), '1');
    await user.selectOptions(byId(container, 'order-line-0-option-11'), '4');
    await user.type(byId(container, 'order-line-quantity-0'), '1');
    await startLine(container, '7', 1);
    await user.selectOptions(byId(container, 'order-line-1-option-10'), '1');
    await user.selectOptions(byId(container, 'order-line-1-option-11'), '3');
    await user.type(byId(container, 'order-line-quantity-1'), '1');
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.submit` }));
    await waitFor(() => expect(createOrder).toHaveBeenCalled());
    const handlers = createOrder.mock.calls[0][1] as Handlers;
    act(() =>
      handlers.onError(
        axiosError(409, 'Sin disponibilidad', {
          conflicts: [{ productId: 7, productName: 'Mantel', variantId: 71, variantLabel: 'Rojo · Redondo', requested: 1, available: 0 }],
        }),
      ),
    );
    const quantity1 = byId(container, 'order-line-quantity-1');
    await waitFor(() =>
      expect(quantity1.closest('div')?.parentElement?.textContent).toContain(`${KEY}.errors.lineUnavailable`),
    );
    expect(screen.getAllByText(`${KEY}.errors.lineUnavailable`)).toHaveLength(1);
  });
});

describe('OrderForm (edit mode) — variations', () => {
  beforeEach(() => {
    useOrderProducts.mockReturnValue(q({ data: [rentalProduct, saleProduct, mantel, camino] }));
  });

  it('reopens on the line VARIATION and sends it back untouched', async () => {
    const order = {
      ...existingOrder,
      lines: [{ id: 41, productId: 7, productName: 'Mantel', variantId: 72, variantLabel: 'Rojo · Cuadrado', isRental: true, quantity: 2, unitaryPrice: 6, parcialPrice: 12 }],
    } as unknown as OrderDetail;
    const { container } = renderForm({ mode: 'edit', order });
    expect((byId(container, 'order-line-0-option-10') as HTMLSelectElement).value).toBe('1');
    expect((byId(container, 'order-line-0-option-11') as HTMLSelectElement).value).toBe('4');
    await userEvent.click(screen.getByRole('button', { name: 'modules.panel.orders.edit.actions.submit' }));
    await waitFor(() => expect(updateOrder).toHaveBeenCalled());
    expect(updateOrder.mock.calls[0][0].body.lines).toEqual([{ productId: 7, variantId: 72, quantity: 2 }]);
  });

  it('asks again for a RETIRED variation, and drops one from a product that no longer has any', async () => {
    const order = {
      ...existingOrder,
      lines: [
        { id: 41, productId: 7, productName: 'Mantel', variantId: 99, variantLabel: 'Verde', isRental: true, quantity: 1, unitaryPrice: 6, parcialPrice: 6 },
        { id: 42, productId: 3, productName: 'Silla plegable', variantId: 55, variantLabel: 'Negra', isRental: true, quantity: 1, unitaryPrice: 6, parcialPrice: 6 },
      ],
    } as unknown as OrderDetail;
    renderForm({ mode: 'edit', order });
    await userEvent.click(screen.getByRole('button', { name: 'modules.panel.orders.edit.actions.submit' }));
    expect(await screen.findByText(`${KEY}.errors.invalidLineVariant`)).toBeInTheDocument();
    expect(updateOrder).not.toHaveBeenCalled();
  });
});
describe('OrderForm — billed days (filled for the admin, never locked)', () => {
  const billedDays = (container: HTMLElement): HTMLInputElement =>
    byId(container, 'order-billed-days') as HTMLInputElement;

  it('fills them from the dates, and re-derives them on EVERY date change — even after a hand edit', async () => {
    const { container } = renderForm();
    // 01/08 14:00 → 02/08 15:00 is 25 hours: two started days.
    await fillValid(container);
    await waitFor(() => expect(billedDays(container).value).toBe('2'));
    expect(screen.getByText(`${KEY}.fields.billedDaysHintAuto`)).toBeInTheDocument();

    await userEvent.clear(billedDays(container));
    await userEvent.type(billedDays(container), '1');
    // A new window is a new question: the dates win again.
    setDateTime(byId(container, 'order-pickup-at'), '2026-08-04T15:00');
    await waitFor(() => expect(billedDays(container).value).toBe('4'));
  });

  it('sends the AGREED figure, and offers the dates’ own count back in one tap', async () => {
    const { container } = renderForm();
    await fillValid(container);
    await waitFor(() => expect(billedDays(container).value).toBe('2'));
    await userEvent.clear(billedDays(container));
    await userEvent.type(billedDays(container), '1');

    await userEvent.click(screen.getByRole('button', { name: `${KEY}.actions.submit` }));
    await waitFor(() => expect(createOrder).toHaveBeenCalled());
    expect(createOrder.mock.calls[0][0].billedDays).toBe(1);

    await userEvent.click(screen.getByRole('button', { name: `${KEY}.fields.billedDaysUseWindow` }));
    expect(billedDays(container).value).toBe('2');
  });

  it('a FIXED default starts every new order at N, and the dates never touch it', async () => {
    useAccountPreferences.mockReturnValue({ data: { orderBilledDays: 3 }, isPending: false });
    const { container } = renderForm();
    await fillValid(container);
    expect(billedDays(container).value).toBe('3');
    expect(screen.getByText(`${KEY}.fields.billedDaysHintFixed`)).toBeInTheDocument();
    setDateTime(byId(container, 'order-pickup-at'), '2026-08-05T15:00');
    await waitFor(() => expect(lastProbeBody()?.['pickupAt']).toBeTruthy(), PROBE_WAIT);
    expect(billedDays(container).value).toBe('3');
  });

  it('fills nothing until the preference is known, so a fixed default is never pre-empted', async () => {
    useAccountPreferences.mockReturnValue({ data: undefined, isPending: true });
    const { container } = renderForm();
    await fillValid(container);
    expect(billedDays(container).value).toBe('');
    // Blank still prices by the window — the placeholder says how many days that is.
    expect(billedDays(container)).toHaveAttribute('placeholder', '2');
  });

  it('a fixed default comes back with the next order after "Vaciar pedido"', async () => {
    useAccountPreferences.mockReturnValue({ data: { orderBilledDays: 2 }, isPending: false });
    Storage.set(StorageKeys.ORDER_CREATE_DRAFT, {
      ...createOrderDefaultValues,
      assignedUserId: 1,
      lines: [{ productId: 3, variantId: null, pickedValues: [], quantity: '4', isRental: true }],
    });
    const { container } = renderForm();
    await userEvent.click(screen.getByRole('button', { name: `${SKETCH_KEY}.discard` }));
    await waitFor(() => expect(container.querySelectorAll('[data-order-line]')).toHaveLength(0));

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: `${KEY}.actions.addLine` }));
    await pickProduct(user, container, 0, '3');
    await waitFor(() => expect(billedDays(container).value).toBe('2'));
  });

  it('an EDIT reopens on the order’s own billed days, untouched until a date moves', async () => {
    const order = { ...existingOrder, billedDays: 1, windowDays: 2 } as unknown as OrderDetail;
    const { container } = renderForm({ mode: 'edit', order });
    expect(billedDays(container).value).toBe('1');
    setDateTime(byId(container, 'order-pickup-at'), '2026-08-03T15:00');
    await waitFor(() => expect(billedDays(container).value).toBe('3'));
  });
});

describe('OrderForm — the whole-order discount', () => {
  const input = (container: HTMLElement, id: string): HTMLInputElement =>
    byId(container, id) as HTMLInputElement;

  it('subtracts it, says what share it is, opens the reason, and sends both', async () => {
    const { container } = renderForm();
    // 25 chairs × Q6 × 2 days = Q300, + the client's zone fee Q50 = Q350.
    await fillValid(container);
    await userEvent.type(input(container, 'order-discount-amount'), '35');
    expect(await screen.findByText('Q 315.00')).toBeInTheDocument();
    expect(screen.getByText(`${KEY}.estimate.discount`)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`${KEY}.estimate.discountShare`))).toBeInTheDocument();

    await userEvent.type(input(container, 'order-discount-reason'), 'Cliente frecuente');
    await userEvent.click(screen.getByRole('button', { name: `${KEY}.actions.submit` }));
    await waitFor(() => expect(createOrder).toHaveBeenCalled());
    expect(createOrder.mock.calls[0][0]).toMatchObject({ discountAmount: 35, discountReason: 'Cliente frecuente' });
  });

  it('the % helper writes the AMOUNT, and steps aside once the amount is typed by hand', async () => {
    const { container } = renderForm();
    await fillValid(container);
    await userEvent.type(input(container, 'order-discount-percent'), '10');
    expect(input(container, 'order-discount-amount').value).toBe('35');
    expect(input(container, 'order-discount-percent').value).toBe('10');

    await userEvent.type(input(container, 'order-discount-amount'), '0');
    expect(input(container, 'order-discount-percent').value).toBe('');
    // Clearing the percentage clears the amount it wrote.
    await userEvent.type(input(container, 'order-discount-percent'), '5');
    await userEvent.clear(input(container, 'order-discount-percent'));
    expect(input(container, 'order-discount-amount').value).toBe('');
  });

  it('refuses a discount larger than the order, quoting the ceiling, before anything is sent', async () => {
    const { container } = renderForm();
    await fillValid(container);
    await userEvent.type(input(container, 'order-discount-amount'), '400');
    await userEvent.click(screen.getByRole('button', { name: `${KEY}.actions.submit` }));
    expect(await screen.findByText(`${KEY}.errors.discountExceedsTotal`)).toBeInTheDocument();
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('lands the SERVER’s ceiling on the discount field (its prices may have moved)', async () => {
    const { container } = renderForm();
    const handlers = await fillAndSubmit(container);
    act(() =>
      handlers.onError(axiosError(400, 'El descuento es mayor', { discountExceedsTotal: { maxDiscount: 120 } })),
    );
    expect(await screen.findByText(`${KEY}.errors.discountExceedsTotal`)).toBeInTheDocument();
    expect(input(container, 'order-discount-amount')).toBeInTheDocument();
  });

  it('offers no % of nothing, and a discount on an empty order names no share', async () => {
    const { container } = renderForm();
    expect(input(container, 'order-discount-percent')).toBeDisabled();
    await userEvent.type(input(container, 'order-discount-amount'), '10');
    expect(await screen.findByText(`${KEY}.estimate.discount`)).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(`${KEY}.estimate.discountShare`))).not.toBeInTheDocument();
  });
});