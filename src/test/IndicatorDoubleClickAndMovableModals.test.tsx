import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  VdtTripleProfileCanvasOverlay,
  type VdtTripleProfileCanvasHandle,
} from '../components/chart/VdtTripleProfileCanvasOverlay';
import { VdtTripleProfileSettingsModal } from '../components/chart/VdtTripleProfileSettingsModal';
import { OrderflowMarkersSettingsModal } from '../components/chart/OrderflowMarkersSettingsModal';
import { MarketProfileSettingsModal } from '../components/chart/MarketProfileSettingsModal';
import { DeltaProfileSettingsModal } from '../components/chart/DeltaProfileSettingsModal';
import { CompareSymbolModal } from '../components/chart/CompareSymbolModal';
import { HtfCandlesSettingsModal } from '../components/settings/HtfCandlesSettingsModal';
import { EconomicNewsSettingsModal } from '../components/settings/EconomicNewsSettingsModal';
import { TradingSessionsSettingsModal } from '../components/settings/TradingSessionsSettingsModal';
import {
  MarketProfileCanvasOverlay,
  type MarketProfileCanvasHandle,
} from '../components/chart/MarketProfileCanvasOverlay';
import { useAppStore } from '../store/useAppStore';
import {
  DEFAULT_MARKET_PROFILE_SETTINGS,
  DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
  DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS,
  type CanonicalCandle,
} from '../types/market';

function makeMockCtx(): CanvasRenderingContext2D {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    arc: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    setLineDash: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn().mockReturnValue({ width: 40 }),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'middle',
  } as unknown as CanvasRenderingContext2D;
}

function dragHeaderAndVerifyTransform(headerTestId: string, cardTestId: string) {
  const header = screen.getByTestId(headerTestId);
  const card = screen.getByTestId(cardTestId);

  expect(header.style.cursor).toBe('grab');
  expect(card.style.transform).toBe('translate3d(0px, 0px, 0)');

  fireEvent.mouseDown(header, { button: 0, clientX: 200, clientY: 120 });
  fireEvent.mouseMove(window, { clientX: 280, clientY: 165 });
  fireEvent.mouseUp(window);

  expect(card.style.transform).toBe('translate3d(80px, 45px, 0)');
}

function buildTestCandles(): CanonicalCandle[] {
  const t0 = Date.UTC(2026, 11, 26, 10, 0, 0);
  const step = 15 * 60_000;
  const out: CanonicalCandle[] = [];
  for (let i = 0; i < 20; i += 1) {
    const base = 100 + (i < 12 ? (i % 3) * 0.5 : (i - 10) * 1.5);
    out.push({
      symbol: 'BTCUSDT',
      timeframe: '15m',
      openTimeMs: t0 + i * step,
      open: base,
      high: base + 1.5,
      low: base - 1.2,
      close: base + 0.8,
      volume: 800,
      buyVolume: 560,
      sellVolume: 240,
      isComplete: true,
      source: 'test',
      ingestedAt: new Date(t0 + i * step).toISOString(),
    });
  }
  return out;
}

describe('All Indicator Settings Modals Movable Drag & Double-Click Settings Hit-Testing', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      vdtProfileSettings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true },
      isVdtProfileSettingsOpen: false,
      orderflowMarkersSettings: { ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS },
      isOrderflowMarkersSettingsModalOpen: false,
      isMarketProfileSettingsOpen: false,
      isDeltaProfileSettingsModalOpen: false,
      isCompareModalOpen: false,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('makes V·D·T, Orderflow Trio, Market Profile, Delta Profile, Compare, HTF, Economic News & Trading Sessions modals movable by header drag', () => {
    // 1. V·D·T Triple Profile Settings Modal
    render(
      <VdtTripleProfileSettingsModal
        open={true}
        settings={{ ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true }}
        onUpdate={vi.fn()}
        onReset={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    dragHeaderAndVerifyTransform('vdt-profile-settings-header', 'vdt-profile-settings-card');
    cleanup();

    // 2. ATAS Orderflow Trio & Markers Settings Modal
    useAppStore.setState({ isOrderflowMarkersSettingsModalOpen: true });
    render(<OrderflowMarkersSettingsModal />);
    dragHeaderAndVerifyTransform(
      'orderflow-markers-settings-header',
      'orderflow-markers-settings-card',
    );
    cleanup();

    // 3. Market Profile (TPO) Settings Modal
    useAppStore.setState({ isMarketProfileSettingsOpen: true });
    render(<MarketProfileSettingsModal />);
    dragHeaderAndVerifyTransform('market-profile-settings-header', 'market-profile-settings-card');
    cleanup();

    // 4. Delta Profile Settings Modal (VDP / FRDP / ADP)
    useAppStore.setState({
      isDeltaProfileSettingsModalOpen: true,
      deltaProfileSettingsModalTarget: 'vdp',
    });
    render(<DeltaProfileSettingsModal />);
    dragHeaderAndVerifyTransform('delta-profile-settings-header', 'delta-profile-settings-card');
    cleanup();

    // 5. Compare Symbol Modal
    useAppStore.setState({ isCompareModalOpen: true });
    render(<CompareSymbolModal />);
    dragHeaderAndVerifyTransform('compare-symbol-modal-header', 'compare-symbol-modal');
    cleanup();

    // 6. HTF Candles Settings Modal
    render(<HtfCandlesSettingsModal isOpen={true} onClose={vi.fn()} />);
    dragHeaderAndVerifyTransform('htf-candles-settings-header', 'htf-candles-settings-card');
    cleanup();

    // 7. Economic News Settings Modal
    render(<EconomicNewsSettingsModal isOpen={true} onClose={vi.fn()} />);
    dragHeaderAndVerifyTransform('economic-news-settings-header', 'economic-news-settings-card');
    cleanup();

    // 8. Trading Sessions Settings Modal
    render(<TradingSessionsSettingsModal isOpen={true} onClose={vi.fn()} />);
    dragHeaderAndVerifyTransform(
      'trading-sessions-settings-header',
      'trading-sessions-settings-card',
    );
  });

  it('opens V·D·T Profile settings on legend double-click and exposes accurate canvas hitTestPoint for chart double-click', async () => {
    const candles = buildTestCandles();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(makeMockCtx());

    const controllerRef = {
      current: {
        priceToCoordinate: (p: number) => 420 - ((p - 98) / 22) * 360,
        timeToCoordinate: (sec: number) =>
          30 + ((sec * 1000 - candles[0].openTimeMs) / (20 * 15 * 60_000)) * 520,
        getSourceCandleVisibleRange: () => ({ from: 0, to: candles.length - 1 }),
      },
    } as never;

    const portalHost = document.createElement('div');
    document.body.appendChild(portalHost);
    const onOpenSettings = vi.fn();
    const vdtRef = React.createRef<VdtTripleProfileCanvasHandle>();

    render(
      <VdtTripleProfileCanvasOverlay
        ref={vdtRef}
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 480 }}
        candles={candles}
        footprintCandlesMapRef={{ current: new Map() }}
        instrument={null}
        settings={{ ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: true }}
        appTheme="dark"
        timeframe="15m"
        onOpenSettings={onOpenSettings}
        hudPortalContainer={portalHost}
      />,
    );

    // Double-clicking the legend row opens V·D·T settings
    fireEvent.doubleClick(screen.getByTestId('vdt-profile-legend-row'));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    // Double-clicking hide button inside legend row does NOT bubble to open settings
    fireEvent.doubleClick(screen.getByTestId('vdt-legend-toggle-hide'));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    // Canvas hitTestPoint hits the right-side 3-column stack (near x=800, y=240) and misses empty top-left (x=20, y=20)
    await waitFor(() => {
      expect(vdtRef.current?.hitTestPoint(800, 240)).toBe(true);
    });
    expect(vdtRef.current?.hitTestPoint(20, 20)).toBe(false);

    portalHost.remove();
  });

  it('exposes accurate Market Profile (TPO) canvas hitTestPoint for chart double-click', () => {
    const candles = buildTestCandles();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(makeMockCtx());

    const controllerRef = {
      current: {
        priceToCoordinate: (p: number) => 420 - ((p - 98) / 22) * 360,
        timeToCoordinate: (sec: number) =>
          40 + ((sec * 1000 - candles[0].openTimeMs) / (20 * 15 * 60_000)) * 520,
        getBarSpacing: () => 12,
      },
    } as never;

    const mpRef = React.createRef<MarketProfileCanvasHandle>();

    render(
      <MarketProfileCanvasOverlay
        ref={mpRef}
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 480 }}
        active={true}
        candles={candles}
        instrument={null}
        settings={{ ...DEFAULT_MARKET_PROFILE_SETTINGS, enabled: true, sessionMode: 'visible_range' }}
        appTheme="dark"
      />,
    );

    // Visible TPO profile renders from x=8 rightward inside the candle price span
    expect(mpRef.current?.hitTestPoint(40, 260)).toBe(true);
    // Far right empty whitespace misses
    expect(mpRef.current?.hitTestPoint(880, 20)).toBe(false);
  });
});
