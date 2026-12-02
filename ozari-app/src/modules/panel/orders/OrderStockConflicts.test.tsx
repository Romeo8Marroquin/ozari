import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { StockConflictEntry } from './orderHolds';
import OrderStockConflicts from './OrderStockConflicts';

const K = 'modules.panel.orders.stockHolds';
const card = (): HTMLElement | null => screen.queryByRole('region', { name: `${K}.title` });

const entry = (overrides: Partial<StockConflictEntry> = {}): StockConflictEntry => ({
  key: '3:',
  name: 'Silla plegable',
  available: 30,
  requested: 10,
  short: false,
  removed: false,
  holds: [{ orderId: 77, clientName: 'Juan Pérez', quantity: 70, reason: 'TURNAROUND_BEFORE' }],
  ...overrides,
});

describe('OrderStockConflicts', () => {
  it('is folded away while there is nothing to explain', () => {
    render(<OrderStockConflicts entries={[]} onViewOrder={vi.fn()} />);
    expect(card()).toBeNull();
  });

  it('explains a figure in a NEUTRAL tone, naming the holder by client, and opens its order', async () => {
    const onViewOrder = vi.fn();
    render(<OrderStockConflicts entries={[entry()]} onViewOrder={onViewOrder} />);
    const region = card() as HTMLElement;
    expect(region).toHaveClass('ring-black/[0.05]');
    expect(screen.getByText('Juan Pérez')).toBeInTheDocument();
    expect(screen.getByText(`${K}.reasons.TURNAROUND_BEFORE`, { exact: false })).toBeInTheDocument();
    expect(screen.getByText(`${K}.available`, { exact: false })).toBeInTheDocument();
    // Nothing overdue → no overdue note.
    expect(screen.queryByText(`${K}.overdue`, { exact: false })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: `${K}.viewOrder` }));
    expect(onViewOrder).toHaveBeenCalledWith(77);
  });

  it('turns AMBER when the order is short on something', () => {
    render(
      <OrderStockConflicts
        entries={[entry({ requested: 40, short: true }), entry({ key: '4:', name: 'Vasos', available: 0, requested: 5, short: true, removed: true, holds: [] })]}
        onViewOrder={vi.fn()}
      />,
    );
    expect(card()).toHaveClass('ring-amber-200/80');
    expect(screen.getByText(`${K}.short`, { exact: false })).toHaveClass('text-amber-800');
    expect(screen.getByText(`${K}.removed`, { exact: false })).toBeInTheDocument();
    expect(screen.getByText(`${K}.noHolds`)).toBeInTheDocument();
  });
});
