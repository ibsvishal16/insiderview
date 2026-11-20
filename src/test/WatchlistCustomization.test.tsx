import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { useAppStore } from '../store/useAppStore';

describe('Watchlist Typography, Resizable Columns, and Hover Cut Button', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        instruments: [
          {
            id: 'COINDCX:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            displayName: 'Bitcoin / Tether',
            assetCategory: 'CRYPTO',
            baseCurrency: 'BTC',
            quoteCurrency: 'USDT',
            dataProvider: 'COINDCX',
            productType: 'SPOT',
            pipSize: 0.01,
            pricePrecision: 2,
            isActive: true,
            feedStatus: 'ACTIVE',
          },
        ],
        selectedInstrumentId: 'COINDCX:SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        watchlists: [
          {
            id: 'default',
            name: 'Default Watchlist',
            symbols: ['COINDCX:SPOT:BTCUSDT'],
          },
        ],
        activeWatchlistId: 'default',
        rightDockTab: 'watchlist',
        workspaceLayout: {
          watchlistWidth: 320,
          watchlistCollapsed: false,
          leftPanelWidth: 236,
          leftPanelCollapsed: false,
        },
        watchlistViewPrefs: {
          tableView: true,
          showLast: true,
          showChange: false,
          showChangePct: true,
          showVolume: true,
          showLogo: true,
          symbolDisplay: 'ticker',
          columnWidths: {
            last: 56,
            changePct: 46,
            volume: 40,
          },
        },
      });
    });
  });

  it('renders watchlist column header resizers between Symbol, Last, and Chg%', () => {
    render(<RightMarketDock />);

    const resizerLast = screen.getByTestId('wl-col-resizer-last');
    const resizerChgPct = screen.getByTestId('wl-col-resizer-changePct');
    expect(resizerLast).toBeInTheDocument();
    expect(resizerChgPct).toBeInTheDocument();
  });

  it('resizes column horizontally when dragging column resizer', () => {
    render(<RightMarketDock />);
    const resizerLast = screen.getByTestId('wl-col-resizer-last');

    // Simulate drag resize on Last column using mouse events
    act(() => {
      fireEvent.mouseDown(resizerLast, { clientX: 200 });
    });
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 180 })); // dragged 20px wider
    });
    act(() => {
      window.dispatchEvent(new MouseEvent('mouseup'));
    });

    const prefs = useAppStore.getState().watchlistViewPrefs;
    expect(prefs.columnWidths?.last).toBe(76);
  });

  it('renders cut/remove script button within the row action area with hover CSS class rules', () => {
    render(<RightMarketDock />);

    const removeBtn = screen.getByTestId('watchlist-remove-COINDCX:SPOT:BTCUSDT');
    expect(removeBtn).toBeInTheDocument();
    expect(removeBtn.closest('.wl-order-actions')).toBeInTheDocument();

    // Clicking remove removes the symbol from watchlist
    act(() => {
      fireEvent.click(removeBtn);
    });

    const activeWl = useAppStore.getState().watchlists.find((w) => w.id === 'default');
    expect(activeWl?.symbols).not.toContain('COINDCX:SPOT:BTCUSDT');
  });
});
