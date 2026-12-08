import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { TomorrowProduct } from './dashboard.types';
import TomorrowSummary from './TomorrowSummary';

const KEY = 'modules.panel.dashboard.tomorrow';
const period = { from: '2026-11-20T06:00:00.000Z', to: '2026-11-21T06:00:00.000Z' };

const TABLES: TomorrowProduct = { productId: 4, name: 'Mesa redonda', quantity: 11 };
const WHITE_CHAIRS: TomorrowProduct = {
  productId: 2,
  variantId: 10,
  name: 'Silla Tiffany',
  variantLabel: 'Blanca',
  quantity: 70,
  imageUrl: 'https://cdn.test/blanca.webp',
};

const summaryList = () => screen.getByRole('list', { name: `${KEY}.summary` });

describe('TomorrowSummary', () => {
  it('shows ONE figure — the orders going out tomorrow — under the named day', () => {
    render(<TomorrowSummary tomorrow={{ period, deliveries: 2, products: [] }} />);
    expect(screen.getByRole('region', { name: `${KEY}.title` })).toBeInTheDocument();
    // The day the API counted, named — so "mañana" is never ambiguous near midnight.
    expect(screen.getByText(/viernes/)).toBeInTheDocument();
    expect(screen.getByText(`${KEY}.orders`)).toBeInTheDocument();
    expect(screen.queryByText(`${KEY}.none`)).not.toBeInTheDocument();
  });

  it('says a day with nothing to deliver in words rather than a zero, with no list', () => {
    render(<TomorrowSummary tomorrow={{ period, deliveries: 0, products: [] }} />);
    expect(screen.getByText(`${KEY}.none`)).toBeInTheDocument();
    expect(screen.queryByText(`${KEY}.orders`)).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: `${KEY}.summary` })).not.toBeInTheDocument();
  });

  it('SUMMARIZES the deliveries — each product once, with the total of every order, in the API’s order', () => {
    render(
      <TomorrowSummary tomorrow={{ period, deliveries: 3, products: [WHITE_CHAIRS, TABLES] }} />,
    );
    expect(screen.getByRole('heading', { name: `${KEY}.summary` })).toBeInTheDocument();
    const rows = within(summaryList()).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual(['Silla TiffanyBlanca70', 'Mesa redonda11']);
  });

  it('eases the list in when a refetch brings tomorrow’s first order, and adapts a changed total', () => {
    const { rerender } = render(
      <TomorrowSummary tomorrow={{ period, deliveries: 0, products: [] }} />,
    );
    rerender(<TomorrowSummary tomorrow={{ period, deliveries: 1, products: [TABLES] }} />);
    expect(within(summaryList()).getByText('11')).toBeInTheDocument();
    // Another order adds chairs (a new row) and two more tables (the same row, a new total).
    rerender(
      <TomorrowSummary
        tomorrow={{ period, deliveries: 2, products: [WHITE_CHAIRS, { ...TABLES, quantity: 13 }] }}
      />,
    );
    const rows = within(summaryList()).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[1]).getByText('13')).toBeInTheDocument();
  });

  it('folds the list away when the last order stops going out tomorrow', () => {
    const { container, rerender } = render(
      <TomorrowSummary tomorrow={{ period, deliveries: 1, products: [TABLES] }} />,
    );
    rerender(<TomorrowSummary tomorrow={{ period, deliveries: 0, products: [] }} />);
    // Closed = inert and hidden from assistive tech (reduced motion drops it at once).
    expect(container.querySelector('[inert]')).not.toBeNull();
    expect(screen.queryByRole('list', { name: `${KEY}.summary` })).not.toBeInTheDocument();
  });
});
