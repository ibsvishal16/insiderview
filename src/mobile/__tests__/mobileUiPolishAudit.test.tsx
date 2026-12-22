import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  MobileMenuScreen,
  MobileTradeAlertsScreen,
  MobileWatchlistScreen,
  type MobilePalette,
} from '../MobileScreens';
import { MobileDrawingSettingsModal } from '../MobileSettingsModals';
import { MobileDrawingOverlay } from '../MobileDrawingOverlay';
import { MobileCandleCountdownBadge } from '../app/mobileAppConstants';
import { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import { PriceScaleModel } from '../../tv-engine/price-scale';
import { MobileOptionStrikeSheet } from '../MobileOptionStrikeSheet';
import { MobileBrokerConnectModal } from '../MobileBrokerConnectModal';
import type { MobileSymbolEntry } from '../mobileMarketFeed';
import { fetchWatchlistLiveQuotes } from '../mobileMarketFeed';
import { createDefaultPaperWallets } from '../../services/trading/DualPaperAccounts';

const DARK_PALETTE: MobilePalette = {
  bg: '#0B0F19',
  surface: '#131722',
  surfaceAlt: '#1A2030',
  inputBg: '#0B0F19',
  border: '#1E2536',
  borderStrong: '#2A3245',
  text: '#E5E7EB',
  textStrong: '#F8FAFC',
  muted: '#94A3B8',
  accent: '#2962FF',
  accentSoft: 'rgba(41, 98, 255, 0.18)',
  accentText: '#93C5FD',
  green: '#26A69A',
  red: '#EF5350',
  legendBg: 'rgba(11, 15, 25, 0.78)',
  dangerText: '#FCA5A5',
  warningText: '#F59E0B',
  infoIcon: '#38BDF8',
};

const LIGHT_PALETTE: MobilePalette = {
  bg: '#F8FAFC',
  surface: '#FFFFFF',
  surfaceAlt: '#F1F5F9',
  inputBg: '#FFFFFF',
  border: '#E2E8F0',
  borderStrong: '#CBD5E1',
  text: '#0F172A',
  textStrong: '#020617',
  muted: '#64748B',
  accent: '#2962FF',
  accentSoft: 'rgba(41, 98, 255, 0.10)',
  accentText: '#1D4ED8',
  green: '#059669',
  red: '#DC2626',
  legendBg: 'rgba(255, 255, 255, 0.88)',
  dangerText: '#B91C1C',
  warningText: '#B45309',
  infoIcon: '#0284C7',
};

const TEST_SYMBOLS: MobileSymbolEntry[] = [
  {
    id: 'BINANCE:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether Spot',
    provider: 'BINANCE_SPOT',
    productType: 'SPOT',
    category: 'CRYPTO',
    pricePrecision: 2,
    pipSize: 0.01,
  },
  {
    id: 'COINDCX:FUTURES:ETHUSDT',
    symbol: 'ETHUSDT',
    displayName: 'Ethereum Perp',
    provider: 'COINDCX_FUTURES',
    productType: 'FUTURES',
    category: 'CRYPTO',
    pricePrecision: 2,
    pipSize: 0.01,
  },
];

describe('Mobile UI Polish Audit — Swipe Physics, Sparklines & Theme Contrast', () => {
  it('supports downward swipe-to-dismiss on MobileOptionStrikeSheet while snapping back on short drags', () => {
    const onClose = vi.fn();
    render(
      <MobileOptionStrikeSheet
        palette={DARK_PALETTE}
        provider="NSE"
        underlying="NIFTY"
        spotPrice={24500}
        isLiveMarket={true}
        hapticsEnabled={false}
        initialSide="CALL"
        row={{
          strike: 24500,
          isAtm: true,
          distanceFromSpotPct: 0,
          call: {
            symbol: 'NIFTY26DEC24500CE',
            strike: 24500,
            side: 'CALL',
            expiry: '26DEC2026',
            dte: 4,
            ltp: 184.5,
            bid: 184.0,
            ask: 185.0,
            iv: 14.2,
            delta: 0.52,
            theta: -18.4,
            gamma: 0.002,
            vega: 11.2,
            oi: 250000,
            oiChange: 12000,
            oiChangePct: 5.04,
            volume: 880000,
            isItm: true,
          },
          put: {
            symbol: 'NIFTY26DEC24500PE',
            strike: 24500,
            side: 'PUT',
            expiry: '26DEC2026',
            dte: 4,
            ltp: 162.2,
            bid: 161.8,
            ask: 162.6,
            iv: 14.8,
            delta: -0.48,
            theta: -17.9,
            gamma: 0.002,
            vega: 11.1,
            oi: 210000,
            oiChange: -4000,
            oiChangePct: -1.8,
            volume: 740000,
            isItm: false,
          },
        }}
        onClose={onClose}
        onOpenStrikeChart={vi.fn()}
        onOpenUnderlyingChart={vi.fn()}
        onPlacePaperOrder={vi.fn()}
      />,
    );

    const handle = screen.getByTestId('strike-sheet-drag-handle');
    // Short drag (+20px) snaps back cleanly without closing
    fireEvent.touchStart(handle, { touches: [{ clientY: 100 }] });
    fireEvent.touchMove(handle, { touches: [{ clientY: 120 }] });
    fireEvent.touchEnd(handle);
    expect(onClose).not.toHaveBeenCalled();

    // Downward swipe >= 72px dismisses sheet cleanly
    fireEvent.touchStart(handle, { touches: [{ clientY: 100 }] });
    fireEvent.touchMove(handle, { touches: [{ clientY: 195 }] });
    fireEvent.touchEnd(handle);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('supports downward swipe-to-dismiss on MobileBrokerConnectModal', () => {
    const onClose = vi.fn();
    render(
      <MobileBrokerConnectModal
        open={true}
        brokerId="dhan"
        palette={DARK_PALETTE}
        workerUrl="https://worker.example.com"
        authToken="jwt-token"
        connection={null}
        hapticsEnabled={false}
        onUpdated={vi.fn()}
        onClose={onClose}
      />,
    );

    const handle = screen.getByTestId('broker-sheet-drag-handle');
    fireEvent.touchStart(handle, { touches: [{ clientY: 120 }] });
    fireEvent.touchMove(handle, { touches: [{ clientY: 220 }] });
    fireEvent.touchEnd(handle);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows shimmer skeletons before Watchlist quotes arrive and renders real OHLC mini sparklines once populated', () => {
    const { rerender } = render(
      <MobileWatchlistScreen
        palette={LIGHT_PALETTE}
        symbols={TEST_SYMBOLS}
        activeInstrumentId={TEST_SYMBOLS[0].id}
        quotes={{}}
        favorites={[]}
        onToggleFavorite={vi.fn()}
        onSelectSymbol={vi.fn()}
        onRefreshQuotes={vi.fn()}
      />,
    );

    expect(screen.getByTestId('watchlist-price-skeleton-BINANCE:SPOT:BTCUSDT')).toBeInTheDocument();
    expect(screen.queryByTestId('watchlist-sparkline')).not.toBeInTheDocument();

    rerender(
      <MobileWatchlistScreen
        palette={LIGHT_PALETTE}
        symbols={TEST_SYMBOLS}
        activeInstrumentId={TEST_SYMBOLS[0].id}
        quotes={{
          'BINANCE:SPOT:BTCUSDT': {
            price: 94250,
            open: 92100,
            high: 94800,
            low: 91800,
            changePct: 2.33,
          },
        }}
        favorites={[]}
        onToggleFavorite={vi.fn()}
        onSelectSymbol={vi.fn()}
        onRefreshQuotes={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('watchlist-price-skeleton-BINANCE:SPOT:BTCUSDT')).not.toBeInTheDocument();
    expect(screen.getByTestId('watchlist-sparkline')).toBeInTheDocument();
    expect(screen.getByText('94250.00')).toBeInTheDocument();
    expect(screen.getByText('+2.33%')).toBeInTheDocument();
  });

  it('uses high-contrast Light-theme semantic colors on Pending Orders in MobileTradeAlertsScreen', () => {
    render(
      <MobileTradeAlertsScreen
        palette={LIGHT_PALETTE}
        activeSymbol={TEST_SYMBOLS[0]}
        livePrice={94250}
        activePaperAccountId="binance_usd"
        onSelectPaperAccount={vi.fn()}
        paperWallets={createDefaultPaperWallets()}
        paperEquity={100000}
        openUnrealizedPnl={0}
        positions={[]}
        pendingOrders={[
          {
            id: 'ord_light_1',
            accountId: 'binance_usd',
            currency: 'USD',
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            side: 'LONG',
            orderType: 'BUY_LIMIT',
            qty: 0.1,
            limitPrice: 93500,
            slPrice: 92500,
            tpPrice: 96000,
            pricePrecision: 2,
            createdAtMs: Date.now() - 5000,
          },
        ]}
        closedTrades={[]}
        quotes={{ 'BINANCE:SPOT:BTCUSDT': { price: 94250, changePct: 1.5 } }}
        onClosePosition={vi.fn()}
        onCancelPendingOrder={vi.fn()}
        onResetPaperAccount={vi.fn()}
        onOpenChartSymbol={vi.fn()}
        alertsCount={0}
        renderAlertsBody={() => null}
      />,
    );

    const badge = screen.getByText(/BUY LIMIT/i);
    // Light theme infoIcon is #0284C7 => rgb(2, 132, 199), never washed-out #38BDF8
    expect(badge.style.color).toBe('rgb(2, 132, 199)');
  });

  it('prevents CSS Flexbox from collapsing the Indian Brokers dropdown inside MobileMenuScreen', () => {
    render(
      <MobileMenuScreen
        palette={DARK_PALETTE}
        cloudState={{
          serverUrl: 'https://worker.example.com',
          user: { id: 'u1', email: 'trader@example.com', displayName: 'Trader' },
          token: null,
          deviceId: 'dev_test',
          autoSyncEnabled: true,
          lastSyncedAtMs: Date.now(),
          syncing: false,
          lastSyncError: null,
          tombstones: {},
        }}
        theme="dark"
        onChangeTheme={vi.fn()}
        hapticsEnabled={true}
        onToggleHaptics={vi.fn()}
        drawingsCount={3}
        indicatorsCount={2}
        alertsCount={1}
        favoritesCount={4}
        onSignOut={vi.fn()}
      />,
    );

    const menuRoot = screen.getByTestId('mobile-screen-menu');
    // Outer scroll host must NOT be flex-direction: column (prevents Chromium overflow:hidden 0px squash)
    expect(menuRoot.style.display).not.toBe('flex');
    expect(menuRoot.style.overflowY).toBe('auto');
    expect(['0', '0px']).toContain(menuRoot.style.minHeight);

    const brokersCard = screen.getByTestId('mobile-menu-indian-brokers');
    expect(brokersCard.style.flexShrink).toBe('0');

    const toggle = screen.getByTestId('mobile-menu-indian-brokers-toggle');
    expect(toggle.style.minHeight).toBe('58px');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('mobile-menu-indian-brokers-list')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-broker-card-dhan')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-broker-card-sahi')).toBeInTheDocument();
  });

  it('populates missing Binance Spot & Binance Futures Watchlist quotes via 24hr fallbacks with OHLC data', async () => {
    const entries: MobileSymbolEntry[] = [
      {
        id: 'BINANCE_SPOT:BNBUSDT',
        symbol: 'BNBUSDT',
        displayName: 'BNB / USDT (Spot)',
        provider: 'BINANCE_SPOT',
        productType: 'SPOT',
        category: 'CRYPTO',
        pricePrecision: 2,
        pipSize: 0.01,
      },
      {
        id: 'BINANCE_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        displayName: 'BTC / USDT Perpetual',
        provider: 'BINANCE_FUTURES',
        productType: 'FUTURES',
        category: 'CRYPTO',
        pricePrecision: 1,
        pipSize: 0.1,
      },
    ];

    const mockFetch = vi.fn(async (input: string) => {
      if (input.includes('/api/market/tickers')) {
        return new Response(JSON.stringify({ ok: true, tickers: {} }), { status: 200 });
      }
      if (input.includes('data-api.binance.vision/api/v3/ticker/24hr')) {
        return new Response(
          JSON.stringify([
            {
              symbol: 'BNBUSDT',
              lastPrice: '612.40',
              openPrice: '598.00',
              highPrice: '618.00',
              lowPrice: '595.00',
              priceChangePercent: '2.41',
            },
          ]),
          { status: 200 },
        );
      }
      if (input.includes('fapi.binance.com/fapi/v1/ticker/24hr')) {
        return new Response(
          JSON.stringify([
            {
              symbol: 'BTCUSDT',
              lastPrice: '44120.5',
              openPrice: '45200.0',
              highPrice: '45400.0',
              lowPrice: '43900.0',
              priceChangePercent: '-2.39',
            },
          ]),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const quotes = await fetchWatchlistLiveQuotes(
      entries,
      'https://edge.test',
      mockFetch as unknown as typeof fetch,
      { scopes: ['CRYPTO'] },
    );

    expect(quotes['BINANCE_SPOT:BNBUSDT']?.price).toBe(612.4);
    expect(quotes['BINANCE_SPOT:BNBUSDT']?.high).toBe(618);
    expect(quotes['BINANCE_FUTURES:BTCUSDT']?.price).toBe(44120.5);
    expect(quotes['BINANCE_FUTURES:BTCUSDT']?.changePct).toBe(-2.39);
  });

  it('supports compact corner-aligned mobile PriceScaleModel without widening Desktop defaults', () => {
    const mobileScale = new PriceScaleModel(
      'right',
      { visible: true, minimumWidth: 54, labelAlign: 'edge', compactPadding: true },
      () => {},
    );
    expect(mobileScale.options().labelAlign).toBe('edge');
    expect(mobileScale.options().compactPadding).toBe(true);
    expect(mobileScale.width()).toBe(54);
    mobileScale.setMeasuredWidth(48);
    expect(mobileScale.width()).toBe(54);

    const desktopScale = new PriceScaleModel('right', { visible: true }, () => {});
    expect(desktopScale.options().labelAlign).toBe('inner');
    expect(desktopScale.options().compactPadding).toBe(false);
    expect(desktopScale.width()).toBe(68);
  });

  it('renders MobileCandleCountdownBadge with Desktop-style live seconds pinned flush to right corner', () => {
    const fakeCtrl = {
      getPlotAreaBounds: () => ({ left: 0, top: 0, width: 336, height: 420 }),
      priceToCoordinate: () => 210,
      subscribeAfterPaint: () => () => {},
      subscribeVisibleRangeChange: () => () => {},
    } as unknown as import('../../chart-engine/CandlestickChartController').CandlestickChartController;

    const hostEl = document.createElement('div');
    Object.defineProperty(hostEl, 'clientWidth', { value: 390, configurable: true });
    Object.defineProperty(hostEl, 'clientHeight', { value: 446, configurable: true });
    const hostRef = { current: hostEl };
    const nowAligned = Math.floor(Date.now() / 3_600_000) * 3_600_000;

    render(
      <MobileCandleCountdownBadge
        controller={fakeCtrl}
        timeframe="1h"
        symbol={TEST_SYMBOLS[0]}
        latestBar={{
          instrumentId: TEST_SYMBOLS[0].id,
          symbol: TEST_SYMBOLS[0].symbol,
          provider: TEST_SYMBOLS[0].provider,
          productType: 'SPOT',
          timeframe: '1h',
          openTimeMs: nowAligned,
          open: 45200,
          high: 45500,
          low: 45100,
          close: 45416.9,
          volume: 100,
          isComplete: false,
          source: 'binance',
          ingestedAt: new Date().toISOString(),
        }}
        liveQuotePrice={45416.9}
        chartType="candlestick"
        isOnline={true}
        chartHostRef={hostRef}
        green="#089981"
        red="#F23645"
        scaleTextSize={11}
        priceScalePosition="right"
      />,
    );

    const badge = screen.getByTestId('mobile-candle-countdown');
    expect(badge.textContent || '').toMatch(/^\d{2}:\d{2}:\d{2}$/);
    expect(badge.style.right).toBe('0px');
    expect(badge.style.textAlign).toBe('right');
    expect(badge.style.backgroundColor).toBe('rgb(8, 153, 129)');
  });

  it('opens a line thickness dropdown in MobileDrawingSettingsModal when tapping the line control', () => {
    const onUpdate = vi.fn();
    render(
      <MobileDrawingSettingsModal
        open={true}
        drawing={{
          id: 'drw-thick-test',
          instrumentId: TEST_SYMBOLS[0].id,
          tool: 'trendline',
          points: [
            { timeSec: 1700000000, price: 45000 },
            { timeSec: 1700003600, price: 46000 },
          ],
          color: '#38BDF8',
          lineWidth: 2,
          lineStyle: 'solid',
          createdAtMs: 1700000000000,
          updatedAtMs: 1700000000000,
        }}
        palette={DARK_PALETTE}
        onUpdate={onUpdate}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('mobile-drawing-settings-width-dropdown')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-drawing-line-width-trigger'));
    expect(screen.getByTestId('mobile-drawing-settings-width-dropdown')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-drawing-width-3'));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ lineWidth: 3 }));
    expect(screen.queryByTestId('mobile-drawing-settings-width-dropdown')).not.toBeInTheDocument();
  });

  it('includes weekday (Mon/Tue/etc.) on Mobile vertical line bottom time-axis badge', () => {
    const host = document.createElement('div');
    Object.defineProperty(host, 'clientWidth', { value: 390, configurable: true });
    Object.defineProperty(host, 'clientHeight', { value: 500, configurable: true });
    const ctrl = new CandlestickChartController({ container: host });
    const monSec = Math.floor(Date.UTC(2026, 11, 21, 7, 0, 0) / 1000);
    const tueSec = Math.floor(Date.UTC(2026, 11, 22, 3, 30, 0) / 1000);

    expect(ctrl.formatChartAxisTimestamp(monSec, '1h')).toBe('Mon 21 Dec 07:00');
    expect(ctrl.formatChartAxisTimestamp(tueSec, '23h')).toBe('Tue 22 Dec 03:30');
    expect(ctrl.formatChartAxisTimestamp(tueSec, '1D')).toBe("Tue 22 Dec '26");
    ctrl.destroy();

    const fakeCtrl = {
      getPlotAreaBounds: () => ({ left: 0, top: 0, width: 336, height: 420 }),
      timeToCoordinate: () => 180,
      priceToCoordinate: () => 200,
      pointToCoordinate: () => ({ x: 180, y: 200 }),
      subscribeAfterPaint: () => () => {},
      subscribeVisibleRangeChange: () => () => {},
      formatChartAxisTimestamp: (ts: number, tf?: string) =>
        tf === '1D' ? "Tue 22 Dec '26" : `Tue 22 Dec ${ts > 0 ? '03:30' : '00:00'}`,
    } as unknown as CandlestickChartController;

    const { container } = render(
      <MobileDrawingOverlay
        controller={fakeCtrl}
        instrumentId={TEST_SYMBOLS[0].id}
        symbol={TEST_SYMBOLS[0].symbol}
        timeframe="23h"
        pricePrecision={2}
        activeTool="cursor"
        selectedDrawingId={null}
        drawings={[
          {
            id: 'vline-weekday-1',
            instrumentId: TEST_SYMBOLS[0].id,
            tool: 'vline',
            points: [{ timeSec: tueSec, price: 45000 }],
            color: '#2962FF',
            lineWidth: 2,
            lineStyle: 'solid',
            createdAtMs: tueSec * 1000,
          },
        ]}
        onAddDrawing={vi.fn()}
        onUpdateDrawing={vi.fn()}
        onSelectDrawing={vi.fn()}
        onOpenDrawingSettings={vi.fn()}
      />,
    );

    expect(container.textContent).toContain('Tue 22 Dec 03:30');
  });
});
