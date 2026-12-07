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
            id: 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            displayName: 'Bitcoin / Tether',
            assetCategory: 'CRYPTO',
            baseCurrency: 'BTC',
            quoteCurrency: 'USDT',
            dataProvider: 'BINANCE',
            productType: 'SPOT',
            pipSize: 0.01,
            pricePrecision: 2,
            isActive: true,
            feedStatus: 'ACTIVE',
          },
        ],
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        watchlists: [
          {
            id: 'default',
            name: 'Default Watchlist',
            symbols: ['BINANCE:SPOT:BTCUSDT'],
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

    const removeBtn = screen.getByTestId('watchlist-remove-BINANCE:SPOT:BTCUSDT');
    expect(removeBtn).toBeInTheDocument();
    expect(removeBtn.closest('.wl-order-actions')).toBeInTheDocument();

    // Clicking remove removes the symbol from watchlist
    act(() => {
      fireEvent.click(removeBtn);
    });

    const activeWl = useAppStore.getState().watchlists.find((w) => w.id === 'default');
    expect(activeWl?.symbols).not.toContain('BINANCE:SPOT:BTCUSDT');
  });

  it('renders TradingView Symbol/Last/Chg%/Vol column headers and sorts symbols on header click', () => {
    act(() => {
      useAppStore.setState({
        instruments: [
          {
            id: 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            displayName: 'Bitcoin / Tether',
            assetCategory: 'CRYPTO',
            baseCurrency: 'BTC',
            quoteCurrency: 'USDT',
            dataProvider: 'BINANCE',
            productType: 'SPOT',
            pipSize: 0.01,
            pricePrecision: 2,
            isActive: true,
            feedStatus: 'ACTIVE',
          },
          {
            id: 'BINANCE:SPOT:ETHUSDT',
            symbol: 'ETHUSDT',
            displayName: 'Ethereum / Tether',
            assetCategory: 'CRYPTO',
            baseCurrency: 'ETH',
            quoteCurrency: 'USDT',
            dataProvider: 'BINANCE',
            productType: 'SPOT',
            pipSize: 0.01,
            pricePrecision: 2,
            isActive: true,
            feedStatus: 'ACTIVE',
          },
        ],
        watchlists: [
          {
            id: 'default',
            name: 'Default Watchlist',
            symbols: ['BINANCE:SPOT:BTCUSDT', 'BINANCE:SPOT:ETHUSDT'],
          },
        ],
        tickerSnapshots: {
          'BINANCE:SPOT:BTCUSDT': {
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            lastPrice: 60000,
            changeAbs: 100,
            changePercent: 1.5,
            volume: 500,
            isPartial: false,
            updatedAtMs: Date.now(),
          },
          'BINANCE:SPOT:ETHUSDT': {
            instrumentId: 'BINANCE:SPOT:ETHUSDT',
            lastPrice: 3000,
            changeAbs: 50,
            changePercent: 2.5,
            volume: 200,
            isPartial: false,
            updatedAtMs: Date.now(),
          },
        },
      });
    });

    render(<RightMarketDock />);

    expect(screen.getByTestId('wl-sort-symbol')).toHaveTextContent('Symbol');
    expect(screen.getByTestId('wl-sort-last')).toHaveTextContent('Last');
    expect(screen.getByTestId('wl-sort-changePct')).toHaveTextContent('Chg%');

    // Default order: BTCUSDT first, ETHUSDT second
    const itemsBefore = screen.getAllByRole('listitem');
    expect(itemsBefore[0]).toHaveAttribute('data-testid', 'watchlist-item-BTCUSDT');

    // Click Chg% header (desc) -> ETHUSDT (2.5%) comes first
    fireEvent.click(screen.getByTestId('wl-sort-changePct'));
    const itemsDesc = screen.getAllByRole('listitem');
    expect(itemsDesc[0]).toHaveAttribute('data-testid', 'watchlist-item-ETHUSDT');
  });
});
