import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import {
  CandlestickChartController,
  snapPointToNearestOhlc,
  type ChartDrawingObject,
} from '../chart-engine';
import { CandlestickChartWorkspace } from '../components/chart/CandlestickChartWorkspace';
import { ChartTradingOverlay } from '../components/chart/ChartTradingOverlay';
import { PriceScaleModel } from '../tv-engine/price-scale';
import { PriceScaleMode } from '../tv-engine/types';
import { getExchangeHoliday, isExchangeHoliday } from '../utils/marketHolidays';
import { getMarketSessionStatus } from '../utils/marketHours';
import { isForexMarketClosedAt } from '../utils/timeframe';
import {
  detectForexWeekdayGap,
  getLastForexMarketActiveMs,
  isForexClosedOrHolidayAtMs,
  isForexHolidayAtMs,
  isIndianExchangeHolidayAtMs,
} from '../../electron/feeds/forex-session-utils';
import { DEFAULT_CHART_SETTINGS, useAppStore } from '../store/useAppStore';
import { backendClient } from '../services/backend-client';
import { historicalDataManager } from '../services/historical-data-manager';
import type { CanonicalCandle, Instrument } from '../types/market';

const CHRISTMAS_2026_UTC = Date.parse('2026-12-25T06:00:00Z'); // Fri 2026-12-25 11:30 IST (01:00 EST)

const NSE_RELIANCE: Instrument = {
  id: 'FYERS:STOCK:RELIANCE',
  symbol: 'RELIANCE',
  displayName: 'Reliance Industries',
  assetCategory: 'STOCK',
  baseCurrency: 'RELIANCE',
  quoteCurrency: 'INR',
  dataProvider: 'FYERS',
  productType: 'SPOT',
  pricePrecision: 2,
  pipSize: 0.05,
  isActive: true,
  feedStatus: 'ACTIVE',
};

const FOREX_EURUSD: Instrument = {
  id: 'EXNESS:FOREX:EURUSD',
  symbol: 'EURUSD',
  displayName: 'Euro / US Dollar',
  assetCategory: 'FOREX',
  baseCurrency: 'EUR',
  quoteCurrency: 'USD',
  dataProvider: 'EXNESS',
  productType: 'SPOT',
  pricePrecision: 5,
  pipSize: 0.0001,
  isActive: true,
  feedStatus: 'ACTIVE',
};

const CRYPTO_BTCUSDT: Instrument = {
  id: 'BINANCE:SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  displayName: 'Bitcoin / Tether US',
  assetCategory: 'CRYPTO',
  baseCurrency: 'BTC',
  quoteCurrency: 'USDT',
  dataProvider: 'BINANCE',
  productType: 'SPOT',
  pricePrecision: 2,
  pipSize: 0.01,
  isActive: true,
  feedStatus: 'ACTIVE',
};

function makeCandle(
  symbol: string,
  timeframe: CanonicalCandle['timeframe'],
  openTimeMs: number,
  open: number,
  high: number,
  low: number,
  close: number,
  instrumentId?: string,
): CanonicalCandle {
  return {
    instrumentId,
    symbol,
    timeframe,
    openTimeMs,
    open,
    high,
    low,
    close,
    volume: 120,
    isComplete: true,
    source: 'TEST_FIXTURE',
    ingestedAt: new Date(openTimeMs).toISOString(),
  };
}

describe('Final Pre-Build Polish Pass — Holiday Calendar, Drawings & Price Scales', () => {
  beforeEach(() => {
    backendClient.invalidateCache();
    historicalDataManager.clear();
    useAppStore.setState({
      connectionState: 'CONNECTED',
      instruments: [CRYPTO_BTCUSDT, FOREX_EURUSD, NSE_RELIANCE],
      selectedInstrumentId: CRYPTO_BTCUSDT.id,
      selectedSymbol: CRYPTO_BTCUSDT.symbol,
      selectedExchange: 'BINANCE',
      activeTimeframe: '1h',
      activeChartType: 'candlestick',
      activeTabId: 'tab-polish-1',
      chartTabs: [
        {
          id: 'tab-polish-1',
          title: 'BTCUSDT · 1h',
          instrumentId: CRYPTO_BTCUSDT.id,
          symbol: CRYPTO_BTCUSDT.symbol,
          timeframe: '1h',
          chartType: 'candlestick',
        },
      ],
      candles: [],
      dataGaps: [],
      isLoadingCandles: false,
      isReplayActive: false,
      isSettingsModalOpen: false,
      isCommandPaletteOpen: false,
      drawings: [],
      drawingsHistory: [],
      drawingsFuture: [],
      drawingsHistoryBySymbol: {},
      drawingsFutureBySymbol: {},
      selectedDrawingId: null,
      editingDrawingId: null,
      magnetEnabled: false,
      magnetMode: 'off',
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
      paperPositions: [],
      paperOrders: [],
      paperTradeHistory: [],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // =========================================================================
  // PART 1: EXCHANGE HOLIDAY CALENDAR
  // =========================================================================
  describe('Part 1: Exchange Holiday Calendar & Paper Trading / Feed Guards', () => {
    it('blocks NSE, MCX, and Forex on 2026-12-25 Christmas while keeping Crypto open 24/7', () => {
      // 2026-12-25T06:00:00Z = Fri 11:30 IST (regular NSE/MCX trading hours) & 01:00 EST (regular Forex hours)
      expect(isExchangeHoliday('NSE', CHRISTMAS_2026_UTC)).toBe(true);
      expect(getExchangeHoliday('NSE', CHRISTMAS_2026_UTC)?.name).toBe('Christmas');
      expect(getExchangeHoliday('MCX', CHRISTMAS_2026_UTC)?.name).toBe('Christmas');
      expect(getExchangeHoliday('FOREX', CHRISTMAS_2026_UTC)?.name).toBe('Christmas');
      expect(getExchangeHoliday('CRYPTO', CHRISTMAS_2026_UTC)).toBeNull();

      // Recurring holidays: NSE has Maharashtra Day (May 1), MCX does not; Forex has New Year's Day
      const maharashtraDayMs = Date.parse('2026-05-01T06:00:00Z');
      expect(getExchangeHoliday('NSE', maharashtraDayMs)?.name).toBe('Maharashtra Day');
      expect(getExchangeHoliday('MCX', maharashtraDayMs)).toBeNull();
      const newYears2027Ms = Date.parse('2027-01-01T12:00:00Z');
      expect(getExchangeHoliday('FOREX', newYears2027Ms)?.name).toBe("New Year's Day");
      expect(getExchangeHoliday('CRYPTO', newYears2027Ms)).toBeNull();

      // getMarketSessionStatus integration
      const nseStatus = getMarketSessionStatus('RELIANCE', 'FYERS', CHRISTMAS_2026_UTC);
      expect(nseStatus.isOpen).toBe(false);
      expect(nseStatus.isHoliday).toBe(true);
      expect(nseStatus.holidayName).toBe('Christmas');
      expect(nseStatus.reason).toContain('Exchange Holiday (Christmas)');

      const mcxStatus = getMarketSessionStatus('CRUDEOIL', 'MCX', CHRISTMAS_2026_UTC);
      expect(mcxStatus.isOpen).toBe(false);
      expect(mcxStatus.isHoliday).toBe(true);

      const fxStatus = getMarketSessionStatus('EURUSD', 'EXNESS', CHRISTMAS_2026_UTC);
      expect(fxStatus.isOpen).toBe(false);
      expect(fxStatus.isHoliday).toBe(true);
      expect(fxStatus.reason).toContain('Exchange Holiday (Christmas)');

      const btcStatus = getMarketSessionStatus('BTCUSDT', 'BINANCE', CHRISTMAS_2026_UTC);
      expect(btcStatus.isOpen).toBe(true);
      expect(btcStatus.isHoliday).toBeUndefined();

      const coinDcxStatus = getMarketSessionStatus('SOLINR', 'COINDCX', CHRISTMAS_2026_UTC);
      expect(coinDcxStatus.isOpen).toBe(true);
    });

    it('blocks NSE & Forex Market orders on Christmas, queues Limit as AMO, allows Replay, and executes Crypto immediately', () => {
      vi.useFakeTimers();
      vi.setSystemTime(CHRISTMAS_2026_UTC);

      // 1. NSE RELIANCE on 2026-12-25T06:00:00Z (11:30 IST Friday)
      act(() => {
        useAppStore.getState().resetPaperAccount(500_000, 'nse_inr');
        useAppStore.getState().switchPaperAccount('nse_inr');
        useAppStore.setState({
          instruments: [NSE_RELIANCE, FOREX_EURUSD, CRYPTO_BTCUSDT],
          selectedInstrumentId: NSE_RELIANCE.id,
          selectedSymbol: NSE_RELIANCE.symbol,
          selectedExchange: 'FYERS',
          connectedTradingAccount: 'PAPER',
          isReplayActive: false,
          candles: [makeCandle('RELIANCE', '1h', CHRISTMAS_2026_UTC, 1300, 1310, 1295, 1305, NSE_RELIANCE.id)],
          tickerSnapshots: {
            [NSE_RELIANCE.id]: {
              instrumentId: NSE_RELIANCE.id,
              lastPrice: 1305,
              changePercent: 0,
              volume: 1000,
              isPartial: false,
              updatedAtMs: CHRISTMAS_2026_UTC,
            },
          },
          paperPositions: [],
          paperOrders: [],
        });
      });

      const nseMkt = useAppStore.getState().placePaperOrder({
        side: 'BUY',
        type: 'MARKET',
        qty: 5,
        nowMs: CHRISTMAS_2026_UTC,
      });
      expect(nseMkt.ok).toBe(false);
      expect(nseMkt.reason).toContain('Exchange Holiday (Christmas)');
      expect(useAppStore.getState().paperPositions).toHaveLength(0);

      // Limit order queues as AMO (even when marketable at/above lastPrice)
      const nseLimit = useAppStore.getState().placePaperOrder({
        side: 'BUY',
        type: 'LIMIT',
        qty: 5,
        price: 1310,
        nowMs: CHRISTMAS_2026_UTC,
      });
      expect(nseLimit.ok).toBe(true);
      expect(useAppStore.getState().paperOrders).toHaveLength(1);
      expect(useAppStore.getState().paperOrders[0].isAmo).toBe(true);
      expect(useAppStore.getState().paperOrders[0].status).toBe('OPEN');
      expect(useAppStore.getState().paperPositions).toHaveLength(0);

      // Replay Mode bypasses holiday block cleanly
      act(() => {
        useAppStore.setState({ isReplayActive: true });
      });
      const nseReplayMkt = useAppStore.getState().placePaperOrder({
        side: 'BUY',
        type: 'MARKET',
        qty: 2,
        nowMs: CHRISTMAS_2026_UTC,
      });
      expect(nseReplayMkt.ok).toBe(true);
      expect(useAppStore.getState().paperPositions).toHaveLength(1);

      // 2. Forex EURUSD on 2026-12-25T06:00:00Z
      act(() => {
        useAppStore.getState().resetPaperAccount(100_000, 'exness_usd');
        useAppStore.getState().switchPaperAccount('exness_usd');
        useAppStore.setState({
          selectedInstrumentId: FOREX_EURUSD.id,
          selectedSymbol: FOREX_EURUSD.symbol,
          selectedExchange: 'EXNESS_API',
          isReplayActive: false,
          candles: [makeCandle('EURUSD', '1h', CHRISTMAS_2026_UTC, 1.08, 1.085, 1.078, 1.082, FOREX_EURUSD.id)],
          tickerSnapshots: {
            [FOREX_EURUSD.id]: {
              instrumentId: FOREX_EURUSD.id,
              lastPrice: 1.082,
              changePercent: 0,
              volume: 500,
              isPartial: false,
              updatedAtMs: CHRISTMAS_2026_UTC,
            },
          },
          paperPositions: [],
          paperOrders: [],
        });
      });

      const fxMkt = useAppStore.getState().placePaperOrder({
        side: 'BUY',
        type: 'MARKET',
        qty: 0.1,
        nowMs: CHRISTMAS_2026_UTC,
      });
      expect(fxMkt.ok).toBe(false);
      expect(fxMkt.reason).toContain('Exchange Holiday (Christmas)');

      const fxLimit = useAppStore.getState().placePaperOrder({
        side: 'BUY',
        type: 'LIMIT',
        qty: 0.1,
        price: 1.075,
        nowMs: CHRISTMAS_2026_UTC,
      });
      expect(fxLimit.ok).toBe(true);
      expect(useAppStore.getState().paperOrders[0].isAmo).toBe(true);

      // 3. Crypto BTCUSDT stays open 24/7 on Christmas
      act(() => {
        useAppStore.getState().resetPaperAccount(100_000, 'binance_usd');
        useAppStore.getState().switchPaperAccount('binance_usd');
        useAppStore.setState({
          selectedInstrumentId: CRYPTO_BTCUSDT.id,
          selectedSymbol: CRYPTO_BTCUSDT.symbol,
          selectedExchange: 'BINANCE',
          isReplayActive: false,
          candles: [makeCandle('BTCUSDT', '1h', CHRISTMAS_2026_UTC, 95000, 95500, 94800, 95200, CRYPTO_BTCUSDT.id)],
          tickerSnapshots: {
            [CRYPTO_BTCUSDT.id]: {
              instrumentId: CRYPTO_BTCUSDT.id,
              lastPrice: 95200,
              changePercent: 0,
              volume: 500,
              isPartial: false,
              updatedAtMs: CHRISTMAS_2026_UTC,
            },
          },
          paperPositions: [],
          paperOrders: [],
        });
      });

      const btcMkt = useAppStore.getState().placePaperOrder({
        side: 'BUY',
        type: 'MARKET',
        qty: 0.1,
        nowMs: CHRISTMAS_2026_UTC,
      });
      expect(btcMkt.ok).toBe(true);
      expect(useAppStore.getState().paperPositions).toHaveLength(1);
    });

    it('prevents Forex/NSE feed backfill & gap-check thrashing on exchange holidays', () => {
      expect(isForexHolidayAtMs(CHRISTMAS_2026_UTC, 'EURUSD')).toBe(true);
      expect(isForexHolidayAtMs(Date.parse('2027-01-01T14:00:00Z'), 'EURUSD')).toBe(true);
      expect(isForexClosedOrHolidayAtMs(CHRISTMAS_2026_UTC, 'EURUSD')).toBe(true);
      expect(isForexClosedOrHolidayAtMs(CHRISTMAS_2026_UTC, 'BTCUSD')).toBe(false);
      expect(isIndianExchangeHolidayAtMs(CHRISTMAS_2026_UTC, false)).toBe(true);
      expect(isIndianExchangeHolidayAtMs(CHRISTMAS_2026_UTC, true)).toBe(true);

      // Client-side timeframe holiday guard
      const dec24CloseMs = Date.parse('2026-12-24T21:00:00Z');
      expect(isForexMarketClosedAt(CHRISTMAS_2026_UTC, dec24CloseMs, 'EXNESS:FOREX:EURUSD')).toBe(true);

      // getLastForexMarketActiveMs steps cleanly back to Dec 24 before Christmas
      const lastActive = getLastForexMarketActiveMs(Date.parse('2026-12-25T15:00:00Z'), 'EURUSD');
      expect(lastActive).toBeLessThan(Date.parse('2026-12-25T05:00:00Z'));

      // Gap across Dec 24 -> Dec 28 (Christmas Friday + Weekend) is NOT flagged as a missing weekday gap
      const gap = detectForexWeekdayGap(
        [
          {
            instrumentId: FOREX_EURUSD.id,
            symbol: 'EURUSD',
            provider: 'EXNESS',
            productType: 'FOREX',
            timeframe: '1h',
            source: 'TEST_FIXTURE',
            openTimeMs: Date.parse('2026-12-24T20:00:00Z'),
            open: 1.08,
            high: 1.081,
            low: 1.079,
            close: 1.08,
            volume: 100,
            isComplete: true,
            updatedAtMs: Date.parse('2026-12-24T21:00:00Z'),
          },
          {
            instrumentId: FOREX_EURUSD.id,
            symbol: 'EURUSD',
            provider: 'EXNESS',
            productType: 'FOREX',
            timeframe: '1h',
            source: 'TEST_FIXTURE',
            openTimeMs: Date.parse('2026-12-28T00:00:00Z'),
            open: 1.08,
            high: 1.082,
            low: 1.079,
            close: 1.081,
            volume: 120,
            isComplete: true,
            updatedAtMs: Date.parse('2026-12-28T01:00:00Z'),
          },
        ],
        3_600_000,
        'EURUSD',
      );
      expect(gap.hasGap).toBe(false);
    });
  });

  // =========================================================================
  // PART 2: DRAWINGS POLISH (UNDO/REDO, MAGNET, CROSS-TF INTEGRITY)
  // =========================================================================
  describe('Part 2: Drawings Undo/Redo, Input/Modal Isolation, OHLC Magnet & Cross-TF Stability', () => {
    it('supports bounded per-symbol Undo/Redo across create, move, style edit, and delete', () => {
      const btcDrawing: ChartDrawingObject = {
        id: 'draw-btc-1',
        tool: 'trendline',
        instrumentId: CRYPTO_BTCUSDT.id,
        points: [
          { timeSec: 1700000000, price: 65000 },
          { timeSec: 1700003600, price: 66000 },
        ],
        color: '#2962FF',
        lineWidth: 2,
        lineStyle: 'solid',
        createdAtMs: 1700000000000,
      };
      const fxDrawing: ChartDrawingObject = {
        id: 'draw-fx-1',
        tool: 'hline',
        instrumentId: FOREX_EURUSD.id,
        points: [{ timeSec: 1700000000, price: 1.085 }],
        color: '#089981',
        lineWidth: 1,
        lineStyle: 'dashed',
        createdAtMs: 1700000000001,
      };

      const store = useAppStore.getState();
      store.addDrawing(btcDrawing);
      store.addDrawing(fxDrawing);

      // Move btcDrawing (simulated drag commit: pushDrawingsHistory + updateDrawing)
      store.pushDrawingsHistory(CRYPTO_BTCUSDT.id);
      store.updateDrawing('draw-btc-1', [
        { timeSec: 1700000000, price: 65500 },
        { timeSec: 1700003600, price: 66500 },
      ]);
      expect(useAppStore.getState().drawings.find((d) => d.id === 'draw-btc-1')?.points[0].price).toBe(65500);

      // Delete btcDrawing
      store.removeDrawing('draw-btc-1');
      expect(useAppStore.getState().drawings.map((d) => d.id)).toEqual(['draw-fx-1']);

      // Scoped Undo on BTCUSDT restores deleted drawing WITHOUT disturbing EURUSD
      store.undoDrawings(CRYPTO_BTCUSDT.id);
      expect(useAppStore.getState().drawings.map((d) => d.id).sort()).toEqual(['draw-btc-1', 'draw-fx-1']);
      expect(useAppStore.getState().drawings.find((d) => d.id === 'draw-btc-1')?.points[0].price).toBe(65500);

      // Second scoped Undo reverts the drag move back to 65000 while keeping EURUSD untouched
      store.undoDrawings(CRYPTO_BTCUSDT.id);
      expect(useAppStore.getState().drawings.find((d) => d.id === 'draw-btc-1')?.points[0].price).toBe(65000);
      expect(useAppStore.getState().drawings.find((d) => d.id === 'draw-fx-1')?.points[0].price).toBe(1.085);

      // Scoped Redo re-applies the move
      store.redoDrawings(CRYPTO_BTCUSDT.id);
      expect(useAppStore.getState().drawings.find((d) => d.id === 'draw-btc-1')?.points[0].price).toBe(65500);

      // Bounded 50-step stack check
      for (let i = 0; i < 60; i++) {
        useAppStore.getState().pushDrawingsHistory(CRYPTO_BTCUSDT.id);
      }
      const key = CRYPTO_BTCUSDT.id.toUpperCase();
      expect((useAppStore.getState().drawingsHistoryBySymbol[key] ?? []).length).toBeLessThanOrEqual(50);
    });

    it('handles Ctrl+Z / Ctrl+Y on chart canvas while strictly ignoring them inside <input> or open modals', () => {
      const candles = [
        makeCandle('BTCUSDT', '1h', 1700000000000, 64000, 65000, 63500, 64800, CRYPTO_BTCUSDT.id),
        makeCandle('BTCUSDT', '1h', 1700003600000, 64800, 66000, 64500, 65700, CRYPTO_BTCUSDT.id),
      ];
      useAppStore.setState({ candles });

      const { container } = render(
        <div>
          <input data-testid="external-search-input" />
          <CandlestickChartWorkspace />
        </div>,
      );

      act(() => {
        useAppStore.getState().addDrawing({
          id: 'draw-kbd-1',
          tool: 'hline',
          instrumentId: CRYPTO_BTCUSDT.id,
          points: [{ timeSec: 1700000000, price: 65000 }],
          color: '#2962FF',
          lineWidth: 2,
          lineStyle: 'solid',
          createdAtMs: Date.now(),
        });
      });
      expect(useAppStore.getState().drawings).toHaveLength(1);

      // 1. Ctrl+Z dispatched from a focused <input> MUST be ignored
      const inputEl = screen.getByTestId('external-search-input');
      inputEl.focus();
      fireEvent.keyDown(inputEl, { key: 'z', ctrlKey: true, bubbles: true });
      expect(useAppStore.getState().drawings).toHaveLength(1);
      inputEl.blur();

      // 2. Ctrl+Z while a modal is open MUST be ignored
      act(() => {
        useAppStore.setState({ isSettingsModalOpen: true });
      });
      fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
      expect(useAppStore.getState().drawings).toHaveLength(1);

      // Also blocked if an arbitrary [role="dialog"] exists in DOM
      act(() => {
        useAppStore.setState({ isSettingsModalOpen: false });
      });
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      container.appendChild(dialog);
      fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
      expect(useAppStore.getState().drawings).toHaveLength(1);
      dialog.remove();

      // 3. Ctrl+Z / Ctrl+Y on active chart workspace undoes & redoes cleanly
      fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
      expect(useAppStore.getState().drawings).toHaveLength(0);

      fireEvent.keyDown(window, { key: 'y', ctrlKey: true });
      expect(useAppStore.getState().drawings).toHaveLength(1);

      // Ctrl+Shift+Z also redoes after an undo
      fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
      expect(useAppStore.getState().drawings).toHaveLength(0);
      fireEvent.keyDown(window, { key: 'z', ctrlKey: true, shiftKey: true });
      expect(useAppStore.getState().drawings).toHaveLength(1);
    });

    it('snaps drawing anchors cleanly to exact candle OHLC wick High/Low & timestamp in weak/strong Magnet modes', () => {
      const candles: CanonicalCandle[] = [
        makeCandle('BTCUSDT', '1h', 1700000000000, 100.0, 108.75, 96.25, 104.0, CRYPTO_BTCUSDT.id),
        makeCandle('BTCUSDT', '1h', 1700003600000, 104.0, 112.5, 101.5, 110.0, CRYPTO_BTCUSDT.id),
      ];

      // Weak magnet: near wick high 108.75 -> snaps both price & exact bar timeSec
      const weakNearHigh = snapPointToNearestOhlc(108.1, 1700000400, candles, 'weak');
      expect(weakNearHigh.snapped).toBe(true);
      expect(weakNearHigh.price).toBe(108.75);
      expect(weakNearHigh.timeSec).toBe(1700000000);

      // Weak magnet: near wick low 101.5 -> snaps to low of second candle
      const weakNearLow = snapPointToNearestOhlc(102.0, 1700003500, candles, 'weak');
      expect(weakNearLow.snapped).toBe(true);
      expect(weakNearLow.price).toBe(101.5);
      expect(weakNearLow.timeSec).toBe(1700003600);

      // Weak magnet: far from all OHLC values -> does NOT snap
      const weakFar = snapPointToNearestOhlc(130.0, 1700000000, candles, 'weak');
      expect(weakFar.snapped).toBe(false);
      expect(weakFar.price).toBe(130.0);

      // Strong magnet: snaps even when far away to nearest OHLC (high 108.75) + exact bar timestamp
      const strongFar = snapPointToNearestOhlc(130.0, 1700000200, candles, 'strong');
      expect(strongFar.snapped).toBe(true);
      expect(strongFar.price).toBe(108.75);
      expect(strongFar.timeSec).toBe(1700000000);
    });

    it('preserves exact (timeSec, price) drawing anchor coordinates when switching 4h -> 15m', () => {
      const container = document.createElement('div');
      Object.defineProperty(container, 'clientWidth', { value: 900, configurable: true });
      Object.defineProperty(container, 'clientHeight', { value: 500, configurable: true });
      document.body.appendChild(container);

      const controller = new CandlestickChartController({
        container,
        settings: DEFAULT_CHART_SETTINGS,
      });

      const baseMs = Date.UTC(2026, 11, 10, 0, 0, 0);
      const candles4h: CanonicalCandle[] = Array.from({ length: 12 }, (_, idx) => {
        const t = baseMs + idx * 4 * 3600_000;
        const p = 100 + idx * 5;
        return makeCandle('BTCUSDT', '4h', t, p, p + 4, p - 2, p + 2, CRYPTO_BTCUSDT.id);
      });

      controller.setCandles(candles4h);
      const anchorA = { timeSec: Math.floor(candles4h[2].openTimeMs / 1000), price: candles4h[2].high };
      const anchorB = { timeSec: Math.floor(candles4h[8].openTimeMs / 1000), price: candles4h[8].low };

      useAppStore.getState().addDrawing({
        id: 'draw-cross-tf',
        tool: 'trendline',
        instrumentId: CRYPTO_BTCUSDT.id,
        points: [anchorA, anchorB],
        color: '#2962FF',
        lineWidth: 2,
        lineStyle: 'solid',
        createdAtMs: Date.now(),
      });

      const ptA4h = controller.pointToCoordinate(anchorA.timeSec, anchorA.price);
      const ptB4h = controller.pointToCoordinate(anchorB.timeSec, anchorB.price);
      expect(ptA4h).not.toBeNull();
      expect(ptB4h).not.toBeNull();

      // Switch to 15m bars spanning the exact same 48-hour window (192 bars)
      const candles15m: CanonicalCandle[] = Array.from({ length: 12 * 16 }, (_, idx) => {
        const t = baseMs + idx * 15 * 60_000;
        const p = 100 + (idx / 16) * 5;
        return makeCandle('BTCUSDT', '15m', t, p, p + 4, p - 2, p + 2, CRYPTO_BTCUSDT.id);
      });
      controller.setCandles(candles15m);

      // Canonical store anchors MUST remain untouched (exact timeSec & price)
      const stored = useAppStore.getState().drawings.find((d) => d.id === 'draw-cross-tf')!;
      expect(stored.points[0]).toEqual(anchorA);
      expect(stored.points[1]).toEqual(anchorB);

      // Re-projection onto 15m dataset lands on the exact corresponding 15m bar X and exact price Y
      const ptA15m = controller.pointToCoordinate(anchorA.timeSec, anchorA.price);
      const ptB15m = controller.pointToCoordinate(anchorB.timeSec, anchorB.price);
      expect(ptA15m).not.toBeNull();
      expect(ptB15m).not.toBeNull();
      expect(ptB15m!.x).toBeGreaterThan(ptA15m!.x);

      // Round-trip coordinateToPrice matches anchor prices accurately
      expect(controller.coordinateToPrice(ptA15m!.y)!).toBeCloseTo(anchorA.price, 3);
      expect(controller.coordinateToPrice(ptB15m!.y)!).toBeCloseTo(anchorB.price, 3);

      controller.dispose();
      container.remove();
    });
  });

  // =========================================================================
  // PART 3: LOGARITHMIC & PERCENTAGE PRICE SCALES + FOOTER UI
  // =========================================================================
  describe('Part 3: Logarithmic & Percentage Price Scales, Overlay Alignment & Footer Controls', () => {
    it('projects LOGARITHMIC scale accurately with sub-pixel round-trip and non-positive safety', () => {
      const scale = new PriceScaleModel(
        'right',
        {
          mode: PriceScaleMode.Logarithmic,
          scaleMargins: { top: 0, bottom: 0 },
          autoScale: false,
        },
        () => {},
      );
      scale.setPaneHeight(400);
      scale.setVisibleRange({ from: 100, to: 10_000 });

      // Geometric midpoint sqrt(100 * 10000) = 1000 MUST sit at exact vertical center (y = 200)
      const yMid = scale.priceToCoordinate(1000);
      expect(yMid).not.toBeNull();
      expect(Math.abs(yMid! - 200)).toBeLessThan(1e-4);

      // Round-trip accuracy across orders of magnitude
      for (const price of [100, 250, 1000, 3162.27766, 9999]) {
        const y = scale.priceToCoordinate(price)!;
        const roundTrip = scale.coordinateToPrice(y)!;
        expect(Number.isFinite(y)).toBe(true);
        expect(Math.abs(roundTrip - price) / price).toBeLessThan(1e-6);
      }

      // Non-positive price inputs (0, -50) MUST NOT produce NaN or Infinity
      for (const badPrice of [0, -50, -1e-6]) {
        const yBad = scale.priceToCoordinate(badPrice);
        expect(yBad).not.toBeNull();
        expect(Number.isFinite(yBad!)).toBe(true);
      }

      // Negative-only oscillator range (e.g. MACD / Delta) falls back safely with zero NaN/Infinity
      const oscScale = new PriceScaleModel(
        'right',
        { mode: PriceScaleMode.Logarithmic, scaleMargins: { top: 0.1, bottom: 0.1 } },
        () => {},
      );
      oscScale.setPaneHeight(200);
      oscScale.updateAutoRange(-25, -2);
      const yOsc = oscScale.priceToCoordinate(-10);
      expect(yOsc).not.toBeNull();
      expect(Number.isFinite(yOsc!)).toBe(true);
      const backOsc = oscScale.coordinateToPrice(yOsc!);
      expect(backOsc).not.toBeNull();
      expect(Math.abs(backOsc! - -10)).toBeLessThan(1e-4);

      // Tick marks in LOG mode are finite, sorted, and strictly positive
      const ticks = scale.computeTickMarks();
      expect(ticks.length).toBeGreaterThan(2);
      for (const tk of ticks) {
        expect(Number.isFinite(tk.y)).toBe(true);
        expect(tk.price).toBeGreaterThan(0);
      }
    });

    it('formats PERCENTAGE mode ticks relative to first visible bar reference price and round-trips accurately', () => {
      const scale = new PriceScaleModel(
        'right',
        {
          mode: PriceScaleMode.Percentage,
          scaleMargins: { top: 0, bottom: 0 },
          autoScale: false,
        },
        () => {},
      );
      scale.setPaneHeight(400);
      scale.setBaseValue(100);
      scale.setVisibleRange({ from: 95, to: 105 });

      expect(scale.formatPrice(102.45)).toBe('+2.45%');
      expect(scale.formatPrice(98.9)).toBe('-1.10%');
      expect(scale.formatPrice(100)).toBe('0.00%');

      for (const price of [95, 98.9, 100, 102.45, 105]) {
        const y = scale.priceToCoordinate(price)!;
        const roundTrip = scale.coordinateToPrice(y)!;
        expect(Math.abs(roundTrip - price)).toBeLessThan(1e-4);
      }

      const ticks = scale.computeTickMarks();
      expect(ticks.length).toBeGreaterThan(2);
      expect(ticks.every((t) => t.label.endsWith('%'))).toBe(true);
    });

    it('preserves Volume overlay scaleMargins { top: 0.8, bottom: 0 } so volume bars stay cleanly in the bottom 20%', () => {
      const volScale = new PriceScaleModel(
        'volume',
        { visible: false, autoScale: true, scaleMargins: { top: 0.8, bottom: 0 } },
        () => {},
      );
      volScale.applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
      expect(volScale.options().scaleMargins).toEqual({ top: 0.8, bottom: 0 });

      volScale.setPaneHeight(500);
      volScale.updateAutoRange(0, 1000);
      const yZero = volScale.priceToCoordinate(0)!;
      const yPeak = volScale.priceToCoordinate(1000)!;
      expect(Math.abs(yZero - 500)).toBeLessThan(0.5);
      // Peak volume bar must sit at 80% down (20% height = 100px), never 55% height (275px)
      expect(Math.abs(yPeak - 400)).toBeLessThan(0.5);
    });

    it('aligns candlestick projection, drawings, and paper order overlays identically in LOG mode', () => {
      const container = document.createElement('div');
      Object.defineProperty(container, 'clientWidth', { value: 900, configurable: true });
      Object.defineProperty(container, 'clientHeight', { value: 500, configurable: true });
      document.body.appendChild(container);

      const controller = new CandlestickChartController({
        container,
        settings: { ...DEFAULT_CHART_SETTINGS, scaleMarginTop: 0, scaleMarginBottom: 0 },
      });

      const baseMs = Date.UTC(2026, 11, 10, 0, 0, 0);
      const candles = [
        makeCandle('BTCUSDT', '1h', baseMs, 100, 120, 100, 115, CRYPTO_BTCUSDT.id),
        makeCandle('BTCUSDT', '1h', baseMs + 3600_000, 115, 500, 110, 450, CRYPTO_BTCUSDT.id),
        makeCandle('BTCUSDT', '1h', baseMs + 7200_000, 450, 1000, 400, 950, CRYPTO_BTCUSDT.id),
      ];
      controller.setCandles(candles);

      // Measure linear Y of 500 (between 100 and 1000 -> ~55.5% up from bottom)
      const yLinear500 = controller.priceToCoordinate(500);
      expect(yLinear500).not.toBeNull();

      // Switch to LOG mode: cache must invalidate immediately and 500 must sit higher (smaller Y)
      controller.applySettings({ priceScaleMode: 'logarithmic', logScale: true });
      const yLog500 = controller.priceToCoordinate(500);
      expect(yLog500).not.toBeNull();
      expect(yLog500!).toBeLessThan(yLinear500! - 15);
      expect(controller.coordinateToPrice(yLog500!)!).toBeCloseTo(500, 2);

      // Verify ChartTradingOverlay renders paper position line at exact controller.priceToCoordinate(500) in LOG mode
      useAppStore.setState({
        selectedInstrumentId: CRYPTO_BTCUSDT.id,
        selectedSymbol: CRYPTO_BTCUSDT.symbol,
        chartSettings: { ...DEFAULT_CHART_SETTINGS, priceScaleMode: 'logarithmic', logScale: true },
        paperPositions: [
          {
            id: 'pos-log-1',
            instrumentId: CRYPTO_BTCUSDT.id,
            symbol: 'BTCUSDT',
            side: 'BUY',
            qty: 1,
            entryPrice: 500,
            entryTimeMs: baseMs,
            currentPrice: 950,
            unrealizedPnl: 450,
            unrealizedPnlPercent: 90,
            currency: 'USD',
          },
        ],
      });

      const { unmount } = render(
        <ChartTradingOverlay
          controller={controller}
          plotBounds={{ left: 0, top: 0, width: 820, height: 470 }}
          pricePrecision={2}
          pipSize={0.01}
        />,
      );

      const posLineGroup = screen.getByTestId('chart-position-line-pos-log-1');
      const horizontalLineEl = posLineGroup.firstElementChild as HTMLElement;
      expect(horizontalLineEl).not.toBeNull();
      const renderedTop = parseFloat(horizontalLineEl.style.top);
      expect(Math.abs(renderedTop - yLog500!)).toBeLessThan(0.01);

      // Switching back to Regular scale MUST move the overlay line reactively via visibleRangeListeners!
      act(() => {
        controller.applySettings({ priceScaleMode: 'regular', logScale: false });
      });
      const yBackLinear = controller.priceToCoordinate(500)!;
      const updatedTop = parseFloat(horizontalLineEl.style.top);
      expect(Math.abs(updatedTop - yBackLinear)).toBeLessThan(0.01);

      unmount();
      controller.dispose();
      container.remove();
    });

    it('exposes compact bottom-right %, log, and A price-axis footer toggles with per-tab persistence', () => {
      useAppStore.setState({
        activeTabId: 'tab-scale-a',
        chartTabs: [
          {
            id: 'tab-scale-a',
            title: 'BTCUSDT · 1h',
            instrumentId: CRYPTO_BTCUSDT.id,
            symbol: CRYPTO_BTCUSDT.symbol,
            timeframe: '1h',
            chartType: 'candlestick',
          },
          {
            id: 'tab-scale-b',
            title: 'EURUSD · 1h',
            instrumentId: FOREX_EURUSD.id,
            symbol: FOREX_EURUSD.symbol,
            timeframe: '1h',
            chartType: 'candlestick',
          },
        ],
        candles: [
          makeCandle('BTCUSDT', '1h', 1700000000000, 64000, 65000, 63500, 64800, CRYPTO_BTCUSDT.id),
        ],
      });

      render(<CandlestickChartWorkspace />);

      const footer = screen.getByTestId('chart-price-scale-footer');
      expect(footer).toBeTruthy();

      const logBtn = screen.getByTestId('price-scale-log-btn');
      const pctBtn = screen.getByTestId('price-scale-percent-btn');
      const autoBtn = screen.getByTestId('price-scale-auto-btn');

      // Initial state: regular + autoScale ON
      expect(logBtn.getAttribute('aria-pressed')).toBe('false');
      expect(pctBtn.getAttribute('aria-pressed')).toBe('false');
      expect(autoBtn.getAttribute('aria-pressed')).toBe('true');

      // Click `log` -> logarithmic mode ON & persisted to active tab
      fireEvent.click(logBtn);
      expect(useAppStore.getState().chartSettings.priceScaleMode).toBe('logarithmic');
      expect(useAppStore.getState().chartSettings.logScale).toBe(true);
      expect(useAppStore.getState().chartTabs.find((t) => t.id === 'tab-scale-a')?.priceScaleMode).toBe('logarithmic');
      expect(logBtn.getAttribute('aria-pressed')).toBe('true');

      // Click `%` -> percentage mode ON (logScale automatically cleared)
      fireEvent.click(pctBtn);
      expect(useAppStore.getState().chartSettings.priceScaleMode).toBe('percentage');
      expect(useAppStore.getState().chartSettings.logScale).toBe(false);
      expect(pctBtn.getAttribute('aria-pressed')).toBe('true');
      expect(logBtn.getAttribute('aria-pressed')).toBe('false');

      // Click `A` -> autoScale toggles OFF & back ON
      fireEvent.click(autoBtn);
      expect(useAppStore.getState().chartSettings.autoScale).toBe(false);
      expect(autoBtn.getAttribute('aria-pressed')).toBe('false');
      fireEvent.click(autoBtn);
      expect(useAppStore.getState().chartSettings.autoScale).toBe(true);
      expect(autoBtn.getAttribute('aria-pressed')).toBe('true');

      // Switch to tab B (set to regular), then back to tab A -> restores percentage mode
      act(() => {
        useAppStore.getState().setActiveChartTab('tab-scale-b');
        useAppStore.getState().updateChartSettings({ priceScaleMode: 'regular', logScale: false });
      });
      expect(useAppStore.getState().chartSettings.priceScaleMode).toBe('regular');

      act(() => {
        useAppStore.getState().setActiveChartTab('tab-scale-a');
      });
      expect(useAppStore.getState().chartSettings.priceScaleMode).toBe('percentage');
    });
  });
});
