import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import {
  MobileOrderLinesOverlay,
  computeDefaultOrderPlan,
  estimateProjectedOrderPnl,
  getMobileSymbolOrderSizing,
} from '../MobileOrderLinesOverlay';
import { matchesNseSector, NSE_DELIVERY_SECTORS } from '../nseSectorCatalog';
import { MobileTradeAlertsScreen } from '../MobileScreens';
import { MobileDrawingOverlay } from '../MobileDrawingOverlay';
import { createDefaultPaperWallets } from '../../services/trading/DualPaperAccounts';
import type { MobileSymbolEntry } from '../mobileMarketFeed';

const TEST_SYMBOL: MobileSymbolEntry = {
  id: 'NSE_OPT:BANKNIFTY:29DEC2026:64300:PE',
  symbol: 'BANKNIFTY 29 DEC 64300 PE',
  displayName: 'BANKNIFTY 29 DEC 64300 PUT (Lot 30)',
  provider: 'NSE',
  productType: 'OPTIONS',
  category: 'INDIAN',
  pricePrecision: 2,
  pipSize: 0.05,
  optionMeta: {
    provider: 'NSE',
    underlying: 'BANKNIFTY',
    expiry: '29DEC2026',
    strike: 64300,
    side: 'PUT',
    lotSize: 30,
    ltp: 825,
    iv: 18,
  },
};

function createMockController() {
  const setScrollEnabled = vi.fn();
  const controller = {
    getPlotAreaBounds: () => ({ left: 0, top: 0, width: 320, height: 400 }),
    priceToCoordinate: (price: number) => Math.max(0, Math.min(400, 400 - (price - 700) * 1.5)),
    coordinateToPrice: (y: number) => 700 + (400 - y) / 1.5,
    setScrollEnabled,
    subscribeAfterPaint: () => () => {},
    subscribeVisibleRangeChange: () => () => {},
    hasAfterPaintSupport: () => true,
    getViewportSyncSignature: () => 'sig-1',
  } as unknown as CandlestickChartController;
  return { controller, setScrollEnabled };
}

describe('Mobile Deep Audit Fixes & 120Hz Optimizations (v0.2.0-beta.26)', () => {
  it('uses GPU translate3d positioning, batches 120Hz drags locally, and commits once on pointerup', () => {
    const { controller, setScrollEnabled } = createMockController();
    const sizing = getMobileSymbolOrderSizing(TEST_SYMBOL, 825);
    const draft = computeDefaultOrderPlan(TEST_SYMBOL, 'LONG', 825, 'LIMIT');
    const onUpdateDraftPlan = vi.fn();

    // Synchronous rAF stub so local preview updates deterministically in test
    const origRaf = window.requestAnimationFrame;
    const origCaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(performance.now());
      return 1;
    }) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = vi.fn();

    try {
      render(
        <MobileOrderLinesOverlay
          controller={controller}
          activeSymbol={TEST_SYMBOL}
          livePrice={825}
          orderQty={1}
          sizing={sizing}
          quotes={{ [TEST_SYMBOL.id]: { price: 825, changePct: 0.4 } }}
          hapticsEnabled={false}
          draftPlan={draft}
          onUpdateDraftPlan={onUpdateDraftPlan}
          onConfirmDraftPlan={vi.fn()}
          pendingOrders={[]}
          onUpdatePendingOrder={vi.fn()}
          onCancelPendingOrder={vi.fn()}
          openPositions={[]}
          onUpdatePositionSlTp={vi.fn()}
          onClosePosition={vi.fn()}
        />,
      );

      const slLine = screen.getByTestId('mobile-order-line-draft-sl');
      // GPU-composited translate3d instead of layout-thrashing top offset
      expect(slLine.style.transform).toContain('translate3d(');
      expect(slLine.style.top).toBe('0px');

      const pill = slLine.querySelector('div[style*="cursor: ns-resize"]') as HTMLElement;
      expect(pill).toBeTruthy();

      fireEvent.pointerDown(pill, { pointerId: 7, clientY: 220 });
      expect(setScrollEnabled).toHaveBeenCalledWith(false);

      // Fire 20 rapid 120Hz pointer moves — parent MobileApp callback must NOT be spammed!
      act(() => {
        for (let i = 1; i <= 20; i += 1) {
          const moveEv = new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientY: 220 + i * 3 });
          Object.defineProperty(moveEv, 'pointerId', { value: 7 });
          window.dispatchEvent(moveEv);
        }
      });
      expect(onUpdateDraftPlan).not.toHaveBeenCalled();

      // Release commits the final dragged price exactly ONCE to MobileApp
      act(() => {
        const upEv = new MouseEvent('pointerup', { bubbles: true, cancelable: true, clientY: 280 });
        Object.defineProperty(upEv, 'pointerId', { value: 7 });
        window.dispatchEvent(upEv);
      });
      expect(onUpdateDraftPlan).toHaveBeenCalledTimes(1);
      expect(setScrollEnabled).toHaveBeenLastCalledWith(true);
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCaf;
    }
  });

  it('cleans up window drag listeners and restores chart scroll if unmounted mid-drag', () => {
    const { controller, setScrollEnabled } = createMockController();
    const sizing = getMobileSymbolOrderSizing(TEST_SYMBOL, 825);
    const draft = computeDefaultOrderPlan(TEST_SYMBOL, 'LONG', 825, 'LIMIT');
    const onUpdateDraftPlan = vi.fn();

    const { unmount } = render(
      <MobileOrderLinesOverlay
        controller={controller}
        activeSymbol={TEST_SYMBOL}
        livePrice={825}
        orderQty={1}
        sizing={sizing}
        quotes={{}}
        hapticsEnabled={false}
        draftPlan={draft}
        onUpdateDraftPlan={onUpdateDraftPlan}
        onConfirmDraftPlan={vi.fn()}
        pendingOrders={[]}
        onUpdatePendingOrder={vi.fn()}
        onCancelPendingOrder={vi.fn()}
        openPositions={[]}
        onUpdatePositionSlTp={vi.fn()}
        onClosePosition={vi.fn()}
      />,
    );

    const tpLine = screen.getByTestId('mobile-order-line-draft-tp');
    const pill = tpLine.querySelector('div[style*="cursor: ns-resize"]') as HTMLElement;
    fireEvent.pointerDown(pill, { pointerId: 9, clientY: 140 });
    expect(setScrollEnabled).toHaveBeenCalledWith(false);

    // Unmount mid-drag (e.g. hardware Back or tab switch)
    unmount();
    expect(setScrollEnabled).toHaveBeenLastCalledWith(true);

    // Subsequent window events must NOT fire leaked listeners
    fireEvent.pointerMove(window, { pointerId: 9, clientY: 180 });
    fireEvent.pointerUp(window, { pointerId: 9, clientY: 180 });
    expect(onUpdateDraftPlan).not.toHaveBeenCalled();
  });

  it('guards estimateProjectedOrderPnl against zero, negative, and NaN inputs', () => {
    const sizing = getMobileSymbolOrderSizing(TEST_SYMBOL, 825);
    expect(
      estimateProjectedOrderPnl({
        symbol: TEST_SYMBOL,
        side: 'LONG',
        entryPrice: 0,
        targetPrice: 800,
        qtyInput: 1,
        sizing,
        quotes: {},
      }),
    ).toEqual({ netPnl: 0, currency: 'INR' });

    expect(
      estimateProjectedOrderPnl({
        symbol: TEST_SYMBOL,
        side: 'LONG',
        entryPrice: 825,
        targetPrice: Number.NaN,
        qtyInput: 1,
        sizing,
        quotes: {},
      }),
    ).toEqual({ netPnl: 0, currency: 'INR' });
  });

  it('classifies unmapped NSE stocks under OTHER sector so no F&O stock vanishes from sector dropdown', () => {
    expect(NSE_DELIVERY_SECTORS.some((s) => s.id === 'OTHER')).toBe(true);
    expect(matchesNseSector('HDFCBANK', 'BANK')).toBe(true);
    expect(matchesNseSector('HDFCBANK', 'OTHER')).toBe(false);
    expect(matchesNseSector('NEWIPO2026', 'OTHER')).toBe(true);
    expect(matchesNseSector('NEWIPO2026', 'ALL')).toBe(true);
  });

  it('renders SL and TP closed trade badges and counts pending orders in broker tabs', () => {
    const palette = {
      bg: '#0B0F19',
      surface: '#111827',
      surfaceAlt: '#1E293B',
      border: '#1F2937',
      borderStrong: '#334155',
      text: '#E2E8F0',
      textStrong: '#F8FAFC',
      muted: '#94A3B8',
      accent: '#2962FF',
      accentSoft: 'rgba(41,98,255,0.18)',
      accentText: '#60A5FA',
      green: '#10B981',
      red: '#F23645',
      inputBg: '#0F172A',
      legendBg: 'rgba(11,15,25,0.9)',
      canvasBg: '#0B0F19',
      gridColor: '#1E293B',
      crosshair: '#64748B',
    };

    render(
      <MobileTradeAlertsScreen
        palette={palette}
        activeSymbol={TEST_SYMBOL}
        livePrice={825}
        quotes={{}}
        paperWallets={createDefaultPaperWallets()}
        paperEquity={500_000}
        openUnrealizedPnl={0}
        activePaperAccountId="nse_inr"
        onSelectPaperAccount={vi.fn()}
        positions={[]}
        pendingOrders={[
          {
            id: 'ord_1',
            accountId: 'nse_inr',
            currency: 'INR',
            instrumentId: TEST_SYMBOL.id,
            symbol: TEST_SYMBOL.symbol,
            side: 'LONG',
            orderType: 'BUY_LIMIT',
            qty: 30,
            lots: 1,
            lotSize: 30,
            limitPrice: 800,
            slPrice: 760,
            tpPrice: 890,
            pricePrecision: 2,
            createdAtMs: Date.now(),
          },
        ]}
        closedTrades={[
          {
            id: 'cl_sl',
            accountId: 'nse_inr',
            currency: 'INR',
            instrumentId: TEST_SYMBOL.id,
            symbol: TEST_SYMBOL.symbol,
            side: 'LONG',
            qty: 30,
            lots: 1,
            lotSize: 30,
            entryPrice: 820,
            exitPrice: 790,
            pnl: -940,
            reason: 'SL',
            closedAtMs: Date.now(),
          },
          {
            id: 'cl_tp',
            accountId: 'nse_inr',
            currency: 'INR',
            instrumentId: TEST_SYMBOL.id,
            symbol: TEST_SYMBOL.symbol,
            side: 'LONG',
            qty: 30,
            lots: 1,
            lotSize: 30,
            entryPrice: 820,
            exitPrice: 880,
            pnl: 1760,
            reason: 'TP',
            closedAtMs: Date.now(),
          },
        ]}
        onClosePosition={vi.fn()}
        onCancelPendingOrder={vi.fn()}
        onResetPaperAccount={vi.fn()}
        onSetPaperAccountBalance={vi.fn()}
        onOpenChartSymbol={vi.fn()}
        alertsCount={0}
        renderAlertsBody={() => null}
      />,
    );

    expect(screen.getByTestId('mobile-closed-reason-sl-cl_sl')).toHaveTextContent('SL');
    expect(screen.getByTestId('mobile-closed-reason-tp-cl_tp')).toHaveTextContent('TP');
    expect(screen.getByTestId('mobile-paper-acct-nse_inr').textContent).toContain('1');
  });

  it('snaps Vertical Line (vline) strictly candle-to-candle on both tap placement and touch/pointer drag', () => {
    const candleTimes = [1_700_000_000, 1_700_000_900, 1_700_001_800, 1_700_002_700];
    const coordinateToPoint = vi.fn(
      (plotX: number, plotY: number, _clampInside?: boolean, preciseTime = false) => {
        const logical = plotX / 40; // 40px per candle
        const price = 1000 - plotY;
        if (preciseTime) {
          // Continuous fractional timestamp between candles (must NOT be used for vline!)
          const left = Math.max(0, Math.min(candleTimes.length - 1, Math.floor(logical)));
          const right = Math.min(candleTimes.length - 1, left + 1);
          const frac = Math.max(0, Math.min(1, logical - left));
          return { timeSec: candleTimes[left] + (candleTimes[right] - candleTimes[left]) * frac, price };
        }
        // Candle-snapped exact candle timestamp
        const snappedIdx = Math.max(0, Math.min(candleTimes.length - 1, Math.round(logical)));
        return { timeSec: candleTimes[snappedIdx], price };
      },
    );
    const mockCtrl = {
      getPlotAreaBounds: () => ({ left: 0, top: 0, width: 320, height: 400 }),
      coordinateToPoint,
      pointToCoordinate: (timeSec: number, price: number) => {
        const idx = candleTimes.indexOf(timeSec);
        return { x: (idx >= 0 ? idx : 1) * 40, y: 1000 - price };
      },
      timeToCoordinate: (timeSec: number) => {
        const idx = candleTimes.indexOf(timeSec);
        return (idx >= 0 ? idx : 1) * 40;
      },
      priceToCoordinate: (price: number) => 1000 - price,
      setScrollEnabled: vi.fn(),
      subscribeAfterPaint: () => () => {},
      subscribeVisibleRangeChange: () => () => {},
      hasAfterPaintSupport: () => true,
      getViewportSyncSignature: () => 'v1',
      formatChartAxisTimestamp: () => '10:15',
    } as unknown as CandlestickChartController;

    const onAddDrawing = vi.fn();
    const { rerender } = render(
      <MobileDrawingOverlay
        controller={mockCtrl}
        instrumentId="BINANCE_SPOT:BTCUSDT"
        pricePrecision={2}
        drawings={[]}
        activeTool="vline"
        onAddDrawing={onAddDrawing}
      />,
    );

    // 1. Tap mid-way between candle 1 (x=40) and candle 2 (x=80) at x=64 -> must snap cleanly to candle 2!
    const svg = screen.getByTestId('mobile-drawing-overlay');
    act(() => {
      const downEv = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 64, clientY: 120 });
      Object.defineProperty(downEv, 'pointerId', { value: 1 });
      svg.dispatchEvent(downEv);
    });
    expect(onAddDrawing).toHaveBeenCalledTimes(1);
    const createdVline = onAddDrawing.mock.calls[0][0];
    expect(createdVline.tool).toBe('vline');
    expect(candleTimes).toContain(createdVline.points[0].timeSec);
    expect(createdVline.points[0].timeSec).toBe(candleTimes[2]);

    // 2. Drag the placed vline to x=114 (between candle 2 and candle 3) -> must snap cleanly to candle 3!
    const onUpdateDrawing = vi.fn();
    rerender(
      <MobileDrawingOverlay
        controller={mockCtrl}
        instrumentId="BINANCE_SPOT:BTCUSDT"
        pricePrecision={2}
        drawings={[createdVline]}
        activeTool="cursor"
        selectedDrawingId={createdVline.id}
        onAddDrawing={onAddDrawing}
        onUpdateDrawing={onUpdateDrawing}
      />,
    );
    const vlineHit = svg.querySelector('line[stroke="transparent"]') as SVGLineElement;
    expect(vlineHit).toBeTruthy();

    const origRaf = window.requestAnimationFrame;
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(performance.now());
      return 1;
    }) as typeof window.requestAnimationFrame;
    try {
      act(() => {
        const dragDown = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 80, clientY: 150 });
        Object.defineProperty(dragDown, 'pointerId', { value: 2 });
        vlineHit.dispatchEvent(dragDown);
      });
      act(() => {
        const mv = new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: 114, clientY: 150 });
        Object.defineProperty(mv, 'pointerId', { value: 2 });
        window.dispatchEvent(mv);
      });
      act(() => {
        const up = new MouseEvent('pointerup', { bubbles: true, cancelable: true, clientX: 114, clientY: 150 });
        Object.defineProperty(up, 'pointerId', { value: 2 });
        window.dispatchEvent(up);
      });
    } finally {
      window.requestAnimationFrame = origRaf;
    }

    expect(onUpdateDrawing).toHaveBeenCalledTimes(1);
    const draggedVline = onUpdateDrawing.mock.calls[0][0];
    expect(candleTimes).toContain(draggedVline.points[0].timeSec);
    expect(draggedVline.points[0].timeSec).toBe(candleTimes[3]);
  });
});
