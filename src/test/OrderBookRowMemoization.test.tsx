import React, { useState } from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { OrderBookRow, areOrderBookRowPropsEqual, type OrderBookRowProps } from '../components/layout/OrderBookRow';

describe('OrderBookRow Component & Memoization Tests (OPT-01)', () => {
  beforeEach(() => {
    if (typeof window !== 'undefined') {
      delete (window as any).__orderBookRowRenderCounts;
    }
  });

  const baseProps: OrderBookRowProps = {
    side: 'ask',
    price: 65100.5,
    quantity: 1.25,
    total: 10.5,
    barWidthPct: 45,
    pricePrecision: 2,
    qtyPrecision: 4,
    textColor: '#d1d4dc',
    subTextColor: '#787b86',
    sideColor: '#F23645',
    barBgColor: 'rgba(242, 54, 69, 0.12)',
    testId: 'orderbook-ask-row-0',
  };

  describe('areOrderBookRowPropsEqual Comparator Audit', () => {
    it('returns true when all visual props are identical', () => {
      expect(areOrderBookRowPropsEqual(baseProps, { ...baseProps })).toBe(true);
    });

    it('returns false when price changes', () => {
      expect(areOrderBookRowPropsEqual(baseProps, { ...baseProps, price: 65101.0 })).toBe(false);
    });

    it('returns false when quantity changes', () => {
      expect(areOrderBookRowPropsEqual(baseProps, { ...baseProps, quantity: 1.5 })).toBe(false);
    });

    it('returns false when cumulative total changes', () => {
      expect(areOrderBookRowPropsEqual(baseProps, { ...baseProps, total: 12.0 })).toBe(false);
    });

    it('returns false when barWidthPct changes', () => {
      expect(areOrderBookRowPropsEqual(baseProps, { ...baseProps, barWidthPct: 50 })).toBe(false);
    });

    it('returns false when pricePrecision changes', () => {
      expect(areOrderBookRowPropsEqual(baseProps, { ...baseProps, pricePrecision: 4 })).toBe(false);
    });

    it('returns false when qtyPrecision changes', () => {
      expect(areOrderBookRowPropsEqual(baseProps, { ...baseProps, qtyPrecision: 2 })).toBe(false);
    });

    it('returns false when side changes (ask -> bid)', () => {
      expect(areOrderBookRowPropsEqual(baseProps, { ...baseProps, side: 'bid' })).toBe(false);
    });

    it('returns false when sideColor changes', () => {
      expect(areOrderBookRowPropsEqual(baseProps, { ...baseProps, sideColor: '#089981' })).toBe(false);
    });

    it('returns false when barBgColor changes', () => {
      expect(areOrderBookRowPropsEqual(baseProps, { ...baseProps, barBgColor: 'rgba(8, 153, 129, 0.12)' })).toBe(false);
    });

    it('returns false when textColor changes', () => {
      expect(areOrderBookRowPropsEqual(baseProps, { ...baseProps, textColor: '#ffffff' })).toBe(false);
    });

    it('returns false when subTextColor changes', () => {
      expect(areOrderBookRowPropsEqual(baseProps, { ...baseProps, subTextColor: '#aaaaaa' })).toBe(false);
    });

    it('returns false when testId changes', () => {
      expect(areOrderBookRowPropsEqual(baseProps, { ...baseProps, testId: 'orderbook-ask-row-1' })).toBe(false);
    });
  });

  describe('React.memo Component Execution & Re-render Prevention', () => {
    it('renders initial values correctly in the DOM', () => {
      render(<OrderBookRow {...baseProps} />);
      const row = screen.getByTestId('orderbook-ask-row-0');
      expect(row).toBeInTheDocument();
      expect(row).toHaveTextContent('65100.50');
      expect(row).toHaveTextContent('1.2500');
      expect(row).toHaveTextContent('10.5000');

      const counts = (window as any).__orderBookRowRenderCounts;
      expect(counts.totalRenders).toBe(1);
      expect(counts.byTestId['orderbook-ask-row-0']).toBe(1);
    });

    it('prevents re-render when parent re-renders with identical props', () => {
      let triggerParentRender: () => void;
      const ParentHarness: React.FC = () => {
        const [, setTick] = useState(0);
        triggerParentRender = () => setTick((t) => t + 1);
        return <OrderBookRow {...baseProps} />;
      };

      render(<ParentHarness />);
      const counts1 = (window as any).__orderBookRowRenderCounts.totalRenders;
      expect(counts1).toBe(1);

      act(() => {
        triggerParentRender();
      });

      const counts2 = (window as any).__orderBookRowRenderCounts.totalRenders;
      expect(counts2).toBe(1); // Memoization strictly prevented re-render!
    });

    it('triggers re-render and updates DOM when price changes', () => {
      let updateRow: (newProps: Partial<OrderBookRowProps>) => void;
      const ParentHarness: React.FC = () => {
        const [props, setProps] = useState(baseProps);
        updateRow = (np) => setProps((prev) => ({ ...prev, ...np }));
        return <OrderBookRow {...props} />;
      };

      render(<ParentHarness />);
      expect(screen.getByTestId('orderbook-ask-row-0')).toHaveTextContent('65100.50');
      expect((window as any).__orderBookRowRenderCounts.totalRenders).toBe(1);

      act(() => {
        updateRow({ price: 65102.75 });
      });

      expect(screen.getByTestId('orderbook-ask-row-0')).toHaveTextContent('65102.75');
      expect((window as any).__orderBookRowRenderCounts.totalRenders).toBe(2);
    });

    it('triggers re-render when quantity and total change', () => {
      let updateRow: (newProps: Partial<OrderBookRowProps>) => void;
      const ParentHarness: React.FC = () => {
        const [props, setProps] = useState(baseProps);
        updateRow = (np) => setProps((prev) => ({ ...prev, ...np }));
        return <OrderBookRow {...props} />;
      };

      render(<ParentHarness />);
      expect((window as any).__orderBookRowRenderCounts.totalRenders).toBe(1);

      act(() => {
        updateRow({ quantity: 2.5, total: 11.75 });
      });

      expect(screen.getByTestId('orderbook-ask-row-0')).toHaveTextContent('2.5000');
      expect(screen.getByTestId('orderbook-ask-row-0')).toHaveTextContent('11.7500');
      expect((window as any).__orderBookRowRenderCounts.totalRenders).toBe(2);
    });

    it('triggers re-render when depth bar percentage changes', () => {
      let updateRow: (newProps: Partial<OrderBookRowProps>) => void;
      const ParentHarness: React.FC = () => {
        const [props, setProps] = useState(baseProps);
        updateRow = (np) => setProps((prev) => ({ ...prev, ...np }));
        return <OrderBookRow {...props} />;
      };

      const { container } = render(<ParentHarness />);
      const barDiv = container.querySelector('[data-testid="orderbook-ask-row-0"] > div');
      expect(barDiv).toHaveStyle({ width: '45%' });

      act(() => {
        updateRow({ barWidthPct: 80 });
      });

      expect(barDiv).toHaveStyle({ width: '80%' });
      expect((window as any).__orderBookRowRenderCounts.totalRenders).toBe(2);
    });
  });

  describe('Multi-Row Ladder Selective Re-render Verification', () => {
    it('only re-renders modified rows while preserving unchanged rows across commits', () => {
      let updateTopRowOnly: () => void;
      const LadderHarness: React.FC = () => {
        const [rows, setRows] = useState<OrderBookRowProps[]>([
          { ...baseProps, testId: 'orderbook-ask-row-0', price: 65100, quantity: 1.0, total: 1.0 },
          { ...baseProps, testId: 'orderbook-ask-row-1', price: 65101, quantity: 2.0, total: 3.0 },
          { ...baseProps, testId: 'orderbook-ask-row-2', price: 65102, quantity: 3.0, total: 6.0 },
        ]);

        updateTopRowOnly = () => {
          setRows((prev) => [
            { ...prev[0], quantity: 1.5, total: 1.5 }, // ONLY row 0 modified
            prev[1], // row 1 unchanged
            prev[2], // row 2 unchanged
          ]);
        };

        return (
          <div>
            {rows.map((r, idx) => (
              <OrderBookRow key={`ask-${idx}`} {...r} />
            ))}
          </div>
        );
      };

      render(<LadderHarness />);
      const counts = (window as any).__orderBookRowRenderCounts;
      expect(counts.totalRenders).toBe(3);
      expect(counts.byTestId['orderbook-ask-row-0']).toBe(1);
      expect(counts.byTestId['orderbook-ask-row-1']).toBe(1);
      expect(counts.byTestId['orderbook-ask-row-2']).toBe(1);

      // Trigger update modifying ONLY row 0
      act(() => {
        updateTopRowOnly();
      });

      // Total renders should now be 4: row 0 rendered once more, rows 1 and 2 skipped!
      expect(counts.totalRenders).toBe(4);
      expect(counts.byTestId['orderbook-ask-row-0']).toBe(2);
      expect(counts.byTestId['orderbook-ask-row-1']).toBe(1); // Skipped!
      expect(counts.byTestId['orderbook-ask-row-2']).toBe(1); // Skipped!

      // Verify DOM has updated data for row 0 and no stale data
      expect(screen.getByTestId('orderbook-ask-row-0')).toHaveTextContent('1.5000');
      expect(screen.getByTestId('orderbook-ask-row-1')).toHaveTextContent('2.0000');
      expect(screen.getByTestId('orderbook-ask-row-2')).toHaveTextContent('3.0000');
    });
  });
});
