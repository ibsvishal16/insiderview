// @vitest-environment jsdom
import React, { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CHART_SETTINGS } from '../../chart-engine/chart-settings';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import {
  applyMergedCloudSnapshotToDesktopStore,
  buildDesktopSyncSnapshot,
} from '../../components/settings/CloudSyncModal';
import {
  buildSyncEntitiesFromSnapshot,
  mergeRemoteEntitiesIntoSnapshot,
  type CloudSyncLocalSnapshot,
} from '../../services/cloudSyncClient';
import { sanitizeVolumeBubbleSettings } from '../../store/sanitizers';
import { useAppStore } from '../../store/useAppStore';
import {
  DEFAULT_VOLUME_BUBBLE_SETTINGS,
  VOLUME_BUBBLE_MODE_PRESETS,
  type CanonicalCandle,
  type IndicatorTemplate,
  type InstitutionalVolumeBubbleSettings,
} from '../../types/market';
import {
  MobileOverlaysPanel,
  MobileTemplatesPanel,
} from '../app/MobileOverlaysAndTemplatesPanel';
import {
  MOBILE_DEFAULT_SYMBOLS,
  fetchMobileOhlcCandles,
  type MobileSymbolEntry,
} from '../mobileMarketFeed';
import {
  resampleMobileCandles,
  sanitizeAndAlignMobileCandles,
} from '../mobileTimeframeAlign';
import { MobileVolumeBubbleOverlay } from '../MobileVolumeBubbleOverlay';

const TEST_PALETTE = {
  bg: '#0B0F19',
  surface: '#111827',
  surfaceAlt: '#1E293B',
  inputBg: '#0F172A',
  border: '#1F2937',
  borderStrong: '#334155',
  text: '#CBD5E1',
  textStrong: '#F8FAFC',
  muted: '#94A3B8',
  accent: '#2962FF',
  accentSoft: 'rgba(41,98,255,0.16)',
  accentText: '#60A5FA',
  green: '#089981',
  red: '#F23645',
  legendBg: 'rgba(11,15,25,0.86)',
  dangerText: '#FCA5A5',
  warningText: '#FCD34D',
  infoIcon: '#38BDF8',
};

function makeCandlesWithSpike(
  entry: MobileSymbolEntry,
  count = 60,
  withAggressorSplit = true,
): CanonicalCandle[] {
  const baseMs = Date.UTC(2026, 5, 1, 0, 0, 0);
  const stepMs = 15 * 60_000;
  const out: CanonicalCandle[] = [];
  for (let i = 0; i < count; i++) {
    const isSpike = i === count - 6;
    const basePx = entry.symbol === 'XAUUSD' ? 2400 + i * 0.4 : 64000 + i * 25;
    const open = basePx;
    const close = isSpike ? basePx + 18 : basePx + (i % 2 === 0 ? 4 : -3);
    const high = Math.max(open, close) + 6;
    const low = Math.min(open, close) - 5;
    const volume = isSpike ? 1400 : 80 + (i % 7) * 5;
    const buyVolume = isSpike ? 1120 : volume * 0.52;
    const sellVolume = volume - buyVolume;
    out.push({
      instrumentId: entry.id,
      symbol: entry.symbol,
      provider: entry.provider,
      productType: entry.productType,
      timeframe: '15m',
      openTimeMs: baseMs + i * stepMs,
      open,
      high,
      low,
      close,
      volume,
      ...(withAggressorSplit ? { buyVolume, sellVolume } : {}),
      isComplete: true,
      source: 'test',
      ingestedAt: new Date(baseMs + i * stepMs).toISOString(),
    });
  }
  return out;
}

function makeMockController(candles: CanonicalCandle[]): CandlestickChartController {
  const firstSec = Math.floor(candles[0].openTimeMs / 1000);
  const lastSec = Math.floor(candles[candles.length - 1].openTimeMs / 1000);
  const minP = Math.min(...candles.map((c) => c.low));
  const maxP = Math.max(...candles.map((c) => c.high));

  return {
    getPlotAreaBounds: () => ({ left: 0, top: 0, width: 380, height: 320 }),
    getViewportSyncSignature: () => `380x320:${candles.length}`,
    getIsDisposed: () => false,
    getSourceCandleVisibleRange: () => ({ from: 0, to: candles.length - 1 }),
    timeToCoordinate: (sec: number) => {
      if (lastSec <= firstSec) return 190;
      return 20 + ((sec - firstSec) / (lastSec - firstSec)) * 340;
    },
    priceToCoordinate: (price: number) => {
      if (maxP <= minP) return 160;
      return 300 - ((price - minP) / (maxP - minP)) * 280;
    },
    subscribeVisibleRangeChange: () => () => {},
    subscribeAfterPaint: () => () => {},
  } as unknown as CandlestickChartController;
}

describe('Mobile Big Trade Bubbles (Institutional Volume Bubbles)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      volumeBubbleSettings: { ...DEFAULT_VOLUME_BUBBLE_SETTINGS },
      chartOverlaysUpdatedAtMs: 0,
    });
  });

  it('toggles Big Trade Bubbles, switches mode presets, updates settings, and resets in MobileOverlaysPanel', () => {
    const btcSymbol = MOBILE_DEFAULT_SYMBOLS.find((s) => s.id === 'BINANCE_FUTURES:BTCUSDT')!;
    let latest: InstitutionalVolumeBubbleSettings = { ...DEFAULT_VOLUME_BUBBLE_SETTINGS };

    const Harness: React.FC = () => {
      const [vb, setVb] = useState<InstitutionalVolumeBubbleSettings>({
        ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
      });
      latest = vb;
      return (
        <MobileOverlaysPanel
          chartSettings={DEFAULT_CHART_SETTINGS}
          onUpdateChartSettings={() => {}}
          volumeBubbleSettings={vb}
          onUpdateVolumeBubbleSettings={(patch) =>
            setVb((prev) => sanitizeVolumeBubbleSettings({ ...prev, ...patch }))
          }
          onResetVolumeBubbleSettings={() =>
            setVb((prev) => ({
              ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
              enabled: prev.enabled,
              hidden: prev.hidden,
            }))
          }
          activeTimeframe="15m"
          activeSymbol={btcSymbol}
          P={TEST_PALETTE}
          isLight={false}
        />
      );
    };

    render(<Harness />);

    const toggleBtn = screen.getByTestId('mobile-toggle-volume-bubbles');
    expect(toggleBtn.textContent).toBe('OFF');
    fireEvent.click(toggleBtn);
    expect(latest.enabled).toBe(true);
    expect(toggleBtn.textContent).toBe('ON ✓');

    // Switch mode to Swing -> applies Swing preset (P98.5 / 2.0x)
    fireEvent.click(screen.getByTestId('mobile-vb-mode-swing'));
    expect(latest.mode).toBe('swing');
    expect(latest.percentileCutoff).toBe(VOLUME_BUBBLE_MODE_PRESETS.swing.percentileCutoff);
    expect(latest.minRelativeVolume).toBe(VOLUME_BUBBLE_MODE_PRESETS.swing.minRelativeVolume);

    // Expand Settings drawer & adjust percentile + toggle option + reset
    fireEvent.click(screen.getByTestId('mobile-vb-settings-toggle'));
    expect(screen.getByTestId('mobile-vb-settings-drawer')).toBeTruthy();

    fireEvent.change(screen.getByTestId('mobile-vb-percentile-slider'), {
      target: { value: '91.5' },
    });
    expect(latest.percentileCutoff).toBe(91.5);

    fireEvent.click(screen.getByTestId('mobile-vb-opt-showInstitutionalRays'));
    expect(latest.showInstitutionalRays).toBe(false);

    fireEvent.click(screen.getByTestId('mobile-vb-reset-btn'));
    expect(latest.enabled).toBe(true);
    expect(latest.mode).toBe(DEFAULT_VOLUME_BUBBLE_SETTINGS.mode);
    expect(latest.percentileCutoff).toBe(DEFAULT_VOLUME_BUBBLE_SETTINGS.percentileCutoff);
  });

  it('displays Bubbles summary tag inside MobileTemplatesPanel when volumeBubblesEnabled is saved', () => {
    const tpl: IndicatorTemplate = {
      id: 'tpl-vb-1',
      name: 'Orderflow Bubbles',
      favorite: true,
      indicators: [],
      overlays: {
        volumeProfileEnabled: false,
        svpEnabled: false,
        pvpEnabled: false,
        vdpEnabled: false,
        marketProfileEnabled: false,
        volumeBubblesEnabled: true,
        volumeBubbleMode: 'day',
        htfCandlesEnabled: false,
        economicNewsEnabled: false,
        periodSeparatorsEnabled: false,
        tradingSessionsEnabled: false,
        showVolume: true,
      },
      createdAt: '2026-06-15T10:00:00.000Z',
      updatedAt: '2026-06-15T10:00:00.000Z',
    };

    render(
      <MobileTemplatesPanel
        templates={[tpl]}
        activeTemplateId={tpl.id}
        cloudSynced={true}
        onSaveTemplate={() => {}}
        onApplyTemplate={() => {}}
        onToggleFavorite={() => {}}
        onDeleteTemplate={() => {}}
        P={TEST_PALETTE}
        isLight={false}
      />,
    );

    expect(screen.getByText('Bubbles')).toBeTruthy();
  });

  it('renders MobileVolumeBubbleOverlay in Tier 1 (Crypto) with touch tap-to-inspect Buyer/Seller % and Tier 2 (Forex) honestly', () => {
    const btcSymbol = MOBILE_DEFAULT_SYMBOLS.find((s) => s.id === 'BINANCE_FUTURES:BTCUSDT')!;
    const xauSymbol = MOBILE_DEFAULT_SYMBOLS.find((s) => s.id === 'EXNESS:FOREX:XAUUSD')!;

    const btcCandles = makeCandlesWithSpike(btcSymbol, 60, true);
    const btcCtrl = makeMockController(btcCandles);

    // Mock 2d canvas context in JSDOM
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue({
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillRect: vi.fn(),
      fillText: vi.fn(),
      strokeText: vi.fn(),
      measureText: () => ({ width: 32 }),
      setLineDash: vi.fn(),
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

    try {
      const { container, rerender } = render(
        <div
          data-testid="mobile-chart-parent"
          style={{ position: 'relative', width: 380, height: 320 }}
        >
          <MobileVolumeBubbleOverlay
            controller={btcCtrl}
            candles={btcCandles}
            activeSymbol={btcSymbol}
            timeframe="15m"
            settings={{
              ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
              enabled: true,
              mode: 'day',
              percentileCutoff: 90,
              minRelativeVolume: 1.5,
            }}
            appTheme="dark"
            initialCloudFootprint={[]}
          />
        </div>,
      );

      const overlay = screen.getByTestId('institutional-volume-bubble-overlay');
      expect(overlay.getAttribute('data-bubble-tier')).toBe('REAL_ORDERFLOW');
      expect(overlay.getAttribute('data-bubble-mode')).toBe('day');

      // Compute exact spike bubble coordinates and simulate a mobile touch tap
      const parentEl = container.firstElementChild as HTMLElement;
      parentEl.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: 380,
          height: 320,
          right: 380,
          bottom: 320,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect;

      const spikeBar = btcCandles[btcCandles.length - 6];
      const sx = btcCtrl.timeToCoordinate(Math.floor(spikeBar.openTimeMs / 1000))!;
      const sy = btcCtrl.priceToCoordinate(spikeBar.close)!;

      fireEvent.touchStart(parentEl, {
        touches: [{ clientX: sx, clientY: sy }],
      });
      fireEvent.touchEnd(parentEl, {
        changedTouches: [{ clientX: sx, clientY: sy }],
      });

      const tooltip = screen.getByTestId('volume-bubble-hover-tooltip');
      expect(tooltip).toBeTruthy();
      expect(screen.getByTestId('vb-tooltip-buyer-seller-bar')).toBeTruthy();
      expect(screen.getByTestId('vb-tooltip-buy-vol')).toBeTruthy();
      expect(screen.getByTestId('vb-tooltip-sell-vol')).toBeTruthy();

      // Dismiss touch-pinned tooltip via its × button
      fireEvent.click(screen.getByTestId('vb-tooltip-dismiss-btn'));
      expect(screen.queryByTestId('volume-bubble-hover-tooltip')).toBeNull();

      // Switch to Forex / Metals (XAUUSD) -> honest Tier 2 OHLC_EFFORT mode
      const xauCandles = makeCandlesWithSpike(xauSymbol, 60, false);
      const xauCtrl = makeMockController(xauCandles);
      rerender(
        <div
          data-testid="mobile-chart-parent"
          style={{ position: 'relative', width: 380, height: 320 }}
        >
          <MobileVolumeBubbleOverlay
            controller={xauCtrl}
            candles={xauCandles}
            activeSymbol={xauSymbol}
            timeframe="15m"
            settings={{
              ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
              enabled: true,
              mode: 'swing',
              percentileCutoff: 90,
              minRelativeVolume: 1.5,
            }}
            appTheme="dark"
            initialCloudFootprint={[]}
          />
        </div>,
      );

      const xauOverlay = screen.getByTestId('institutional-volume-bubble-overlay');
      expect(xauOverlay.getAttribute('data-bubble-tier')).toBe('OHLC_EFFORT');
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    }
  });

  it('preserves real Binance takerBuyBaseAssetVolume (r[9]) as buyVolume/sellVolume across fetch & resampling', async () => {
    const btcSymbol = MOBILE_DEFAULT_SYMBOLS.find((s) => s.id === 'BINANCE_SPOT:BTCUSDT')!;
    const t0 = Date.UTC(2026, 5, 1, 0, 0, 0);
    const mockBinanceRows = [
      [t0, '65000', '65100', '64950', '65080', '100', t0 + 59_999, '0', 50, '72', '0', '0'],
      [t0 + 60_000, '65080', '65200', '65040', '65180', '150', t0 + 119_999, '0', 80, '90', '0', '0'],
    ];

    const res = await fetchMobileOhlcCandles(
      btcSymbol,
      '1m',
      '',
      10,
      async () =>
        new Response(JSON.stringify(mockBinanceRows), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );

    expect(res.source).toBe('binance_direct');
    expect(res.candles).toHaveLength(2);
    expect(res.candles[0].buyVolume).toBeCloseTo(72, 4);
    expect(res.candles[0].sellVolume).toBeCloseTo(28, 4);
    expect(res.candles[1].buyVolume).toBeCloseTo(90, 4);
    expect(res.candles[1].sellVolume).toBeCloseTo(60, 4);

    // Verify sanitizeAndAlignMobileCandles + resampleMobileCandles preserve and sum buy/sell volumes
    const aligned = sanitizeAndAlignMobileCandles(res.candles, btcSymbol, '1m');
    expect(aligned[0].buyVolume).toBeCloseTo(72, 4);
    expect(aligned[0].sellVolume).toBeCloseTo(28, 4);

    const resampled5m = resampleMobileCandles(aligned, '5m', btcSymbol, t0 + 600_000);
    expect(resampled5m).toHaveLength(1);
    expect(resampled5m[0].volume).toBeCloseTo(250, 4);
    expect(resampled5m[0].buyVolume).toBeCloseTo(162, 4);
    expect(resampled5m[0].sellVolume).toBeCloseTo(88, 4);
  });

  it('syncs Big Trade Bubbles two-way between Desktop and Mobile via chart_overlays_v1', () => {
    // 1. Desktop enables Big Trade Bubbles in Day mode at P93
    useAppStore.getState().updateVolumeBubbleSettings({
      enabled: true,
      mode: 'day',
      percentileCutoff: 93,
      minRelativeVolume: 1.8,
    });

    const desktopSnap = buildDesktopSyncSnapshot();
    expect(desktopSnap.chartOverlays?.volumeBubbles?.enabled).toBe(true);
    expect(desktopSnap.chartOverlays?.volumeBubbles?.mode).toBe('day');
    expect(desktopSnap.chartOverlays?.volumeBubbles?.percentileCutoff).toBe(93);

    // 2. Push Desktop snapshot -> Merge into Mobile snapshot
    const desktopEntities = buildSyncEntitiesFromSnapshot(desktopSnap, {}, 'desktop-dev');
    const mobileLocal: CloudSyncLocalSnapshot = {
      drawings: [],
      indicators: [],
      alerts: [],
      watchlists: [],
      preferences: {
        selectedInstrumentId: 'BINANCE_SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        activeTimeframe: '15m',
        activeChartType: 'candlestick',
        updatedAtMs: 1,
      },
    };
    const mergedMobile = mergeRemoteEntitiesIntoSnapshot(mobileLocal, desktopEntities, {});
    expect(mergedMobile.chartOverlays?.volumeBubbles?.enabled).toBe(true);
    expect(mergedMobile.chartOverlays?.volumeBubbles?.mode).toBe('day');
    expect(mergedMobile.chartOverlays?.volumeBubbles?.percentileCutoff).toBe(93);

    // 3. Mobile changes mode to Swing (newer timestamp) -> apply back to Desktop store
    const newerTs = (mergedMobile.chartOverlays?.updatedAtMs ?? Date.now()) + 5_000;
    const mutated = applyMergedCloudSnapshotToDesktopStore({
      ...desktopSnap,
      chartOverlays: {
        overlays: desktopSnap.chartOverlays?.overlays ?? {},
        volumeBubbles: {
          ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
          enabled: true,
          mode: 'swing',
          percentileCutoff: 98.5,
        },
        updatedAtMs: newerTs,
      },
    });

    expect(mutated).toBe(true);
    expect(useAppStore.getState().volumeBubbleSettings.mode).toBe('swing');
    expect(useAppStore.getState().volumeBubbleSettings.percentileCutoff).toBe(98.5);
  });
});
