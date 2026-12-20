import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import {
  computeMarketProfile,
  getTpoBracketLetter,
  getTpoBracketColor,
} from '../chart-engine/market-profile';
import {
  computeMarketProfileSessionLayouts,
  MarketProfileCanvasOverlay,
  type MarketProfileCanvasHandle,
} from '../components/chart/MarketProfileCanvasOverlay';
import { MarketProfileSettingsModal } from '../components/chart/MarketProfileSettingsModal';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { useAppStore } from '../store/useAppStore';
import {
  DEFAULT_MARKET_PROFILE_SETTINGS,
  type CanonicalCandle,
  type Instrument,
} from '../types/market';

function makeCandle(data: {
  openTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}): CanonicalCandle {
  return {
    symbol: 'BTCUSDT',
    timeframe: '5m',
    source: 'TEST',
    ingestedAt: '2026-11-23T12:00:00Z',
    isComplete: true,
    ...data,
  };
}

describe('Institutional ATAS-Grade Market Profile (TPO)', () => {
  const dummyInstrument: Instrument = {
    id: 'binance:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'BTC / USDT',
    dataProvider: 'binance',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    pricePrecision: 2,
    quantityPrecision: 4,
    pipSize: 0.1,
    isActive: true,
    feedStatus: 'CONNECTED',
  };

  beforeEach(() => {
    useAppStore.setState({
      isMarketProfileActive: true,
      marketProfileSettings: { ...DEFAULT_MARKET_PROFILE_SETTINGS, enabled: true },
      isMarketProfileSettingsOpen: false,
    });
  });

  describe('TPO Calculation Engine', () => {
    it('correctly maps 30-minute brackets to institutional letters A-Z, a-z', () => {
      expect(getTpoBracketLetter(0)).toBe('A');
      expect(getTpoBracketLetter(1)).toBe('B');
      expect(getTpoBracketLetter(25)).toBe('Z');
      expect(getTpoBracketLetter(26)).toBe('a');
      expect(getTpoBracketLetter(51)).toBe('z');
    });

    it('returns valid color for rainbow, dark, gradient and monochrome schemes', () => {
      expect(getTpoBracketColor(0, 'rainbow')).toBeDefined();
      expect(getTpoBracketColor(0, 'atas_dark')).toBeDefined();
      expect(getTpoBracketColor(0, 'gradient')).toBeDefined();
      expect(getTpoBracketColor(0, 'monochrome')).toBe('#D1D4DC');
    });

    it('partitions candles into 30-min brackets and computes TPO rows, POC, and 70% Value Area', () => {
      const baseMs = 1700000000000;
      const candles: CanonicalCandle[] = [
        // Bracket 1 (A): 00:00 to 00:30
        makeCandle({ openTimeMs: baseMs, open: 100, high: 105, low: 95, close: 102, volume: 10 }),
        makeCandle({ openTimeMs: baseMs + 5 * 60000, open: 102, high: 108, low: 100, close: 106, volume: 15 }),
        // Bracket 2 (B): 00:30 to 01:00
        makeCandle({ openTimeMs: baseMs + 35 * 60000, open: 106, high: 110, low: 102, close: 104, volume: 20 }),
        makeCandle({ openTimeMs: baseMs + 40 * 60000, open: 104, high: 107, low: 103, close: 105, volume: 12 }),
        // Bracket 3 (C): 01:00 to 01:30
        makeCandle({ openTimeMs: baseMs + 65 * 60000, open: 105, high: 106, low: 101, close: 103, volume: 8 }),
      ];

      const result = computeMarketProfile(candles, DEFAULT_MARKET_PROFILE_SETTINGS, 2, 1.0);
      expect(result).not.toBeNull();
      if (!result) return;

      expect(result.sessions.length).toBeGreaterThanOrEqual(1);
      const session = result.sessions[0];
      expect(session.brackets.length).toBeGreaterThanOrEqual(2);
      expect(session.brackets[0].letter).toBe('A');
      expect(session.brackets[1].letter).toBe('B');

      // Profile price range
      expect(session.highPrice).toBe(110);
      expect(session.lowPrice).toBe(95);

      // TPO POC and Value Area
      expect(session.tpoPocPrice).toBeGreaterThanOrEqual(95);
      expect(session.tpoPocPrice).toBeLessThanOrEqual(110);
      expect(session.vahPrice).toBeGreaterThanOrEqual(session.valPrice);
      expect(session.vahPrice).toBeLessThanOrEqual(session.highPrice);
      expect(session.valPrice).toBeGreaterThanOrEqual(session.lowPrice);

      // Initial Balance (A + B)
      expect(session.ibHigh).toBe(110);
      expect(session.ibLow).toBe(95);
      expect(session.ibExtensions).not.toBeNull();
      if (session.ibExtensions) {
        expect(session.ibExtensions.ext1_5High).toBeGreaterThan(session.ibHigh!);
        expect(session.ibExtensions.ext1_5Low).toBeLessThan(session.ibLow!);
      }
    });

    it('identifies Single Prints (Buying and Selling Tails) correctly', () => {
      const baseMs = 1700000000000;
      // High extreme only visited by bracket B, Low extreme only visited by bracket A
      const candles: CanonicalCandle[] = [
        makeCandle({ openTimeMs: baseMs, open: 100, high: 105, low: 90, close: 102, volume: 10 }),
        makeCandle({ openTimeMs: baseMs + 35 * 60000, open: 102, high: 115, low: 100, close: 104, volume: 10 }),
        makeCandle({ openTimeMs: baseMs + 65 * 60000, open: 104, high: 105, low: 100, close: 101, volume: 10 }),
      ];

      const result = computeMarketProfile(candles, DEFAULT_MARKET_PROFILE_SETTINGS, 2, 1.0);
      expect(result).not.toBeNull();
      if (!result) return;

      const session = result.sessions[0];
      expect(session.singlePrints.length).toBeGreaterThan(0);
      const tail = session.singlePrints.find((sp) => sp.type === 'BUYING_TAIL' || sp.type === 'SELLING_TAIL');
      expect(tail).toBeDefined();
    });

    it('identifies Poor High and Poor Low when extremes have multiple TPOs', () => {
      const baseMs = 1700000000000;
      // Both brackets A and B hit the exact same high 110 (poor high / blunt auction)
      const candles: CanonicalCandle[] = [
        makeCandle({ openTimeMs: baseMs, open: 100, high: 110, low: 95, close: 105, volume: 10 }),
        makeCandle({ openTimeMs: baseMs + 35 * 60000, open: 105, high: 110, low: 95, close: 104, volume: 10 }),
      ];

      const result = computeMarketProfile(candles, DEFAULT_MARKET_PROFILE_SETTINGS, 2, 1.0);
      expect(result).not.toBeNull();
      if (!result) return;

      const session = result.sessions[0];
      expect(session.poorHigh || session.poorLow).toBe(true);
    });
  });

  describe('MarketProfileCanvasOverlay Component', () => {
    const mockController = {
      priceToCoordinate: (price: number) => 500 - price * 2,
      timeToCoordinate: (timeSec: number) => (timeSec * 1000 - 1700000000000) / 1000,
      visibleTimeRange: () => ({ from: 1700000000000, to: 1700010000000 }),
    } as unknown as CandlestickChartController;

    const dummyCandles: CanonicalCandle[] = [
      makeCandle({ openTimeMs: 1700000000000, open: 100, high: 110, low: 95, close: 105, volume: 10 }),
      makeCandle({ openTimeMs: 1700000000000 + 35 * 60000, open: 105, high: 108, low: 98, close: 102, volume: 12 }),
    ];

    it('renders the canvas and the interactive HUD pill', () => {
      const onUpdateSettings = vi.fn();
      const onToggleOff = vi.fn();
      const onOpenSettings = vi.fn();

      render(
        <MarketProfileCanvasOverlay
          controllerRef={{ current: mockController as CandlestickChartController }}
          plotBounds={{ left: 50, top: 20, width: 800, height: 600 }}
          active={true}
          candles={dummyCandles}
          instrument={dummyInstrument}
          settings={{ ...DEFAULT_MARKET_PROFILE_SETTINGS, enabled: true }}
          appTheme="dark"
          svgTick={1}
          onUpdateSettings={onUpdateSettings}
          onToggleOff={onToggleOff}
          onOpenSettings={onOpenSettings}
        />,
      );

      // HUD title pill
      expect(screen.getByTestId('market-profile-hud')).toBeInTheDocument();
      expect(screen.getByText('TPO Profile')).toBeInTheDocument();

      // Mode button toggles between Merged and Split
      const modeBtn = screen.getByTestId('tpo-mode-toggle');
      expect(modeBtn).toHaveTextContent('Merged');
      fireEvent.click(modeBtn);
      expect(onUpdateSettings).toHaveBeenCalledWith({ mode: 'split' });

      // Settings button
      const settingsBtn = screen.getByTestId('market-profile-settings-btn');
      fireEvent.click(settingsBtn);
      expect(onOpenSettings).toHaveBeenCalled();

      // Close button
      const closeBtn = screen.getByTestId('market-profile-close-btn');
      fireEvent.click(closeBtn);
      expect(onToggleOff).toHaveBeenCalled();
    });

    it('opens settings on double-clicking the market profile overlay or HUD', () => {
      const onOpenSettings = vi.fn();

      render(
        <MarketProfileCanvasOverlay
          controllerRef={{ current: mockController as CandlestickChartController }}
          plotBounds={{ left: 50, top: 20, width: 800, height: 600 }}
          active={true}
          candles={dummyCandles}
          instrument={dummyInstrument}
          settings={{ ...DEFAULT_MARKET_PROFILE_SETTINGS, enabled: true }}
          appTheme="dark"
          svgTick={1}
          onOpenSettings={onOpenSettings}
        />,
      );

      // Double-click on overlay container
      const overlay = screen.getByTestId('market-profile-overlay');
      fireEvent.doubleClick(overlay);
      expect(onOpenSettings).toHaveBeenCalledTimes(1);

      // Double-click on HUD pill
      const hud = screen.getByTestId('market-profile-hud');
      fireEvent.doubleClick(hud);
      expect(onOpenSettings).toHaveBeenCalledTimes(2);
    });

    it('does not render when active is false', () => {
      const { container } = render(
        <MarketProfileCanvasOverlay
          controllerRef={{ current: mockController as CandlestickChartController }}
          plotBounds={{ left: 50, top: 20, width: 800, height: 600 }}
          active={false}
          candles={dummyCandles}
          instrument={dummyInstrument}
          settings={DEFAULT_MARKET_PROFILE_SETTINGS}
          appTheme="dark"
          svgTick={1}
          onUpdateSettings={vi.fn()}
          onToggleOff={vi.fn()}
          onOpenSettings={vi.fn()}
        />,
      );
      expect(container.firstChild).toBeNull();
    });

    it('keeps adjacent zoomed-out 4h daily sessions strictly non-overlapping and aligned to their candles', () => {
      // Simulate BNBUSDT 4h across 3 UTC days (Dec 11, Dec 12, Dec 13 partial day)
      const dayMs = 24 * 60 * 60 * 1000;
      const fourH = 4 * 60 * 60 * 1000;
      const dec11 = Date.UTC(2026, 11, 11, 0, 0, 0);
      const candles4h: CanonicalCandle[] = [];
      for (let d = 0; d < 2; d++) {
        for (let b = 0; b < 6; b++) {
          candles4h.push(
            makeCandle({
              openTimeMs: dec11 + d * dayMs + b * fourH,
              open: 448 + b,
              high: 454 + b,
              low: 444 + b,
              close: 450 + b,
              volume: 500,
            }),
          );
        }
      }
      // Partial latest day (Dec 13) with a single 4h bar
      candles4h.push(
        makeCandle({
          openTimeMs: dec11 + 2 * dayMs,
          open: 450,
          high: 455,
          low: 445,
          close: 449.79,
          volume: 467,
        }),
      );

      const result = computeMarketProfile(
        candles4h,
        { ...DEFAULT_MARKET_PROFILE_SETTINGS, enabled: true, sessionMode: 'daily' },
        2,
        0.1,
      );
      expect(result).not.toBeNull();
      expect(result!.sessions).toHaveLength(3);

      // 4h zoomed-out coordinate mapping: 4.5px per 4h bar (~27px per UTC day), anchored near right side of 900px plot
      const dec11Sec = Math.floor(dec11 / 1000);
      const barSpacing = 4.5;
      const timeToCoordinate = (tSec: number) => 700 + ((tSec - dec11Sec) / (4 * 3600)) * barSpacing;

      const layouts = computeMarketProfileSessionLayouts({
        sessions: result!.sessions,
        sessionMode: 'daily',
        widthPercent: 70,
        plotWidth: 900,
        barSpacing,
        timeToCoordinate,
      });

      expect(layouts).toHaveLength(3);
      // Session X starts must align directly over Dec 11 (~700), Dec 12 (~727), Dec 13 (~754)
      expect(layouts[0].sessionStartX).toBeCloseTo(700 - barSpacing * 0.5, 1);
      expect(layouts[1].sessionStartX).toBeCloseTo(727 - barSpacing * 0.5, 1);
      expect(layouts[2].sessionStartX).toBeCloseTo(754 - barSpacing * 0.5, 1);

      // Strict non-overlap: historical day profiles and level lines must stop BEFORE the next day starts
      expect(layouts[0].sessionStartX + layouts[0].availableWidth).toBeLessThan(layouts[1].sessionStartX);
      expect(layouts[0].lineEndX).toBeLessThan(layouts[1].sessionStartX);
      expect(layouts[1].sessionStartX + layouts[1].availableWidth).toBeLessThan(layouts[2].sessionStartX);
      expect(layouts[1].lineEndX).toBeLessThan(layouts[2].sessionStartX);

      // Latest partial single-candle day still gets a crisp readable width
      expect(layouts[2].isLatestSession).toBe(true);
      expect(layouts[2].availableWidth).toBeGreaterThanOrEqual(12);
    });

    it('subscribes to visible range changes and redraws via imperative requestDraw when chart pans or zooms', () => {
      let rangeListener: (() => void) | null = null;
      const unsubSpy = vi.fn();
      let panOffsetPx = 0;
      const timeCoordSpy = vi.fn((timeSec: number) => 400 + panOffsetPx + (timeSec - 1700000000) / 60);
      const mockCtx = {
        setTransform: vi.fn(),
        clearRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        fillRect: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(),
        setLineDash: vi.fn(),
        fillText: vi.fn(),
        measureText: vi.fn(() => ({ width: 48 })),
      };
      const getContextSpy = vi
        .spyOn(HTMLCanvasElement.prototype, 'getContext')
        .mockReturnValue(mockCtx as unknown as CanvasRenderingContext2D);

      const reactiveController = {
        priceToCoordinate: (price: number) => 500 - price * 2,
        timeToCoordinate: timeCoordSpy,
        getBarSpacing: () => 8,
        subscribeVisibleRangeChange: (cb: () => void) => {
          rangeListener = cb;
          return unsubSpy;
        },
      } as unknown as CandlestickChartController;

      const overlayRef = React.createRef<MarketProfileCanvasHandle>();
      const { unmount } = render(
        <MarketProfileCanvasOverlay
          ref={overlayRef}
          controllerRef={{ current: reactiveController }}
          plotBounds={{ left: 0, top: 0, width: 800, height: 600 }}
          active={true}
          candles={dummyCandles}
          instrument={dummyInstrument}
          settings={{ ...DEFAULT_MARKET_PROFILE_SETTINGS, enabled: true }}
          appTheme="dark"
          svgTick={1}
        />,
      );

      expect(rangeListener).not.toBeNull();
      const initialCalls = timeCoordSpy.mock.calls.length;
      expect(initialCalls).toBeGreaterThan(0);

      // Simulate user panning the chart horizontally -> requestDraw must re-project coordinates immediately
      panOffsetPx = 180;
      overlayRef.current?.requestDraw();
      expect(timeCoordSpy.mock.calls.length).toBeGreaterThan(initialCalls);

      unmount();
      expect(unsubSpy).toHaveBeenCalledTimes(1);
      getContextSpy.mockRestore();
    });
  });

  describe('MarketProfileSettingsModal Component', () => {
    it('renders the modal when open and allows navigation across all tabs', () => {
      useAppStore.setState({ isMarketProfileSettingsOpen: true });

      render(<MarketProfileSettingsModal />);

      expect(screen.getByTestId('market-profile-settings-modal')).toBeInTheDocument();
      expect(screen.getByText(/Market Profile & TPO Settings/i)).toBeInTheDocument();

      // Tab navigation
      const styleTab = screen.getByTestId('mp-tab-style');
      fireEvent.click(styleTab);
      expect(screen.getByText('TPO Color Palette')).toBeInTheDocument();

      const vaTab = screen.getByTestId('mp-tab-levels');
      fireEvent.click(vaTab);
      expect(screen.getByText('Show TPO Point of Control (POC)')).toBeInTheDocument();
      expect(screen.getByText('Show Value Area Boundaries (VAH / VAL)')).toBeInTheDocument();
      expect(screen.getByText('Initial Balance Bracket (IBH / IBL)')).toBeInTheDocument();

      const dualTab = screen.getByTestId('mp-tab-volume');
      fireEvent.click(dualTab);
      expect(screen.getByText('Enable Dual Profile (TPO + Volume)')).toBeInTheDocument();

      const orderflowTab = screen.getByTestId('mp-tab-signals');
      fireEvent.click(orderflowTab);
      expect(screen.getByText('Highlight Single Prints (Tails)')).toBeInTheDocument();
      expect(screen.getByText('Detect Poor Highs & Poor Lows')).toBeInTheDocument();

      // Apply button updates store
      const applyBtn = screen.getByTestId('market-profile-modal-apply');
      fireEvent.click(applyBtn);
      expect(useAppStore.getState().isMarketProfileSettingsOpen).toBe(false);
    });

    it('closes modal on close or cancel button', () => {
      useAppStore.setState({ isMarketProfileSettingsOpen: true });
      render(<MarketProfileSettingsModal />);

      const closeHeaderBtn = screen.getByTestId('market-profile-modal-close');
      fireEvent.click(closeHeaderBtn);
      expect(useAppStore.getState().isMarketProfileSettingsOpen).toBe(false);
    });
  });

  describe('RightMarketDock Layers Popover Integration', () => {
    it('toggles Market Profile ON and opens settings from Layers popover', () => {
      useAppStore.setState({ isMarketProfileActive: false, isMarketProfileSettingsOpen: false });
      render(<RightMarketDock />);

      const layersBtn = screen.getByTestId('chart-layers-dropdown-btn');
      fireEvent.click(layersBtn);
      fireEvent.click(screen.getByTestId('layers-section-volumeProfile'));

      const tpoToggle = screen.getByTestId('layer-toggle-market-profile');
      expect(tpoToggle).toBeInTheDocument();

      fireEvent.click(tpoToggle);
      expect(useAppStore.getState().isMarketProfileActive).toBe(true);

      const settingsBtn = screen.getByTestId('layer-market-profile-settings-btn');
      fireEvent.click(settingsBtn);
      expect(useAppStore.getState().isMarketProfileSettingsOpen).toBe(true);
    });
  });
});
