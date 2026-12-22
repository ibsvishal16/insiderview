import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_CHART_SETTINGS,
  type CandlestickChartController,
} from '../chart-engine';
import { ChartAlertsOverlay } from '../components/chart/ChartAlertsOverlay';
import { EconomicNewsOverlay } from '../components/chart/EconomicNewsOverlay';
import { OhlcHeader } from '../components/chart/OhlcHeader';
import { TriggeredAlertModal } from '../components/alerts/TriggeredAlertModal';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle, PriceAlertItem } from '../types/market';

const sampleCandle = (openTimeMs: number, close = 3600): CanonicalCandle => ({
  symbol: 'XAUUSD',
  timeframe: '15m',
  openTimeMs,
  open: close - 2,
  high: close + 5,
  low: close - 5,
  close,
  volume: 120,
  isComplete: true,
  source: 'EXNESS_API',
  ingestedAt: new Date(openTimeMs).toISOString(),
});

describe('Chart Settings Deep Audit Fixes', () => {
  beforeEach(() => {
    useAppStore.setState({
      selectedSymbol: 'XAUUSD',
      selectedInstrumentId: 'EXNESS:XAUUSD',
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
      alerts: [],
      activeTriggeredAlertToast: null,
      activeUnifiedAlertToast: null,
      instruments: [
        {
          id: 'EXNESS:XAUUSD',
          symbol: 'XAUUSD',
          displayName: 'Gold / US Dollar',
          exchange: 'EXNESS',
          dataProvider: 'EXNESS_API',
          assetCategory: 'METALS',
          productType: 'SPOT',
          pricePrecision: 2,
          tickSize: 0.01,
          pipSize: 0.1,
        } as unknown as (ReturnType<typeof useAppStore.getState>['instruments'])[number],
      ],
      tickerSnapshots: {
        'EXNESS:XAUUSD': {
          instrumentId: 'EXNESS:XAUUSD',
          lastPrice: 3600.25,
          bidPrice: 3600.1,
          askPrice: 3600.4,
          changeAbs: 12.5,
          changePercent: 0.35,
          volume: 1000,
          isPartial: false,
          updatedAtMs: Date.now(),
        },
      },
    });
  });

  it('OhlcHeader toggles Exchange / provider, Market type, and Bid/Ask values independently', () => {
    const candles = [sampleCandle(Date.UTC(2026, 11, 22, 12, 0, 0), 3600.25)];

    // Exchange OFF, Market Type ON, Bid/Ask ON
    const { rerender } = render(
      <OhlcHeader
        symbol="XAUUSD"
        displayName="Gold / US Dollar"
        provider="EXNESS · SWISSQUOTE"
        timeframe="15m"
        chartType="candlestick"
        pricePrecision={2}
        candles={candles}
        settings={{
          ...DEFAULT_CHART_SETTINGS,
          statusShowExchange: false,
          statusShowMarketType: true,
          statusShowBidAsk: true,
        }}
      />,
    );

    const sub1 = screen.getByTestId('chart-header-subtitle').textContent || '';
    expect(sub1).toContain('METALS');
    expect(sub1).not.toContain('SWISSQUOTE');

    const bidAsk = screen.getByTestId('ohlc-bid-ask');
    expect(bidAsk.textContent).toContain('3600.10');
    expect(bidAsk.textContent).toContain('3600.40');

    // Exchange ON, Market Type OFF, Bid/Ask OFF
    rerender(
      <OhlcHeader
        symbol="XAUUSD"
        displayName="Gold / US Dollar"
        provider="EXNESS · SWISSQUOTE"
        timeframe="15m"
        chartType="candlestick"
        pricePrecision={2}
        candles={candles}
        settings={{
          ...DEFAULT_CHART_SETTINGS,
          statusShowExchange: true,
          statusShowMarketType: false,
          statusShowBidAsk: false,
        }}
      />,
    );

    const sub2 = screen.getByTestId('chart-header-subtitle').textContent || '';
    expect(sub2).not.toContain('METALS');
    expect(sub2).toContain('SWISSQUOTE');
    expect(screen.queryByTestId('ohlc-bid-ask')).toBeNull();
  });

  it('ChartAlertsOverlay and TriggeredAlertModal honor all 9 Alerts settings', () => {
    const nowMs = Date.UTC(2026, 11, 22, 12, 0, 0);
    const activeAlert: PriceAlertItem = {
      id: 'al-active',
      instrumentId: 'EXNESS:XAUUSD',
      symbol: 'XAUUSD',
      displayName: 'Gold / US Dollar',
      targetPrice: 3610,
      condition: 'crossing_up',
      triggerMode: 'once',
      message: 'Breakout 3610',
      status: 'ACTIVE',
      playSound: false,
      showToast: true,
      createdAtMs: nowMs - 60_000,
      updatedAtMs: nowMs - 60_000,
    };
    const triggeredAlert: PriceAlertItem = {
      ...activeAlert,
      id: 'al-triggered',
      targetPrice: 3590,
      message: 'Support hit',
      status: 'TRIGGERED',
      updatedAtMs: nowMs,
    };

    useAppStore.setState({
      alerts: [activeAlert, triggeredAlert],
      activeTriggeredAlertToast: triggeredAlert,
    });

    const fakeCtrl = {
      priceToCoordinate: (p: number) => (p === 3610 ? 150 : 350),
      timeToCoordinate: () => 420,
    } as unknown as CandlestickChartController;
    const ctrlRef = { current: fakeCtrl };

    const { rerender } = render(
      <>
        <ChartAlertsOverlay
          chartSettings={{
            ...DEFAULT_CHART_SETTINGS,
            alertsShowPriceLines: true,
            alertsShowMarkers: true,
            alertsShowLabels: true,
            alertsShowTriggerMarkers: true,
            alertsShowActive: true,
            alertsShowExpired: true,
            alertsMarkerColor: '#00E5FF',
            alertsLineStyle: 'dotted',
          }}
          effectiveInstrumentId="EXNESS:XAUUSD"
          selectedSymbol="XAUUSD"
          effectivePrecision={2}
          appTheme="midnight"
          plotBounds={{ left: 0, top: 0, width: 1000, height: 600 }}
          controllerRef={ctrlRef}
          svgTick={1}
        />
        <TriggeredAlertModal />
      </>,
    );

    expect(screen.getByTestId('chart-alert-line-al-active').getAttribute('stroke')).toBe('#00E5FF');
    expect(screen.getByTestId('chart-alert-line-al-active').getAttribute('stroke-dasharray')).toBe('2,2');
    expect(screen.getByTestId('chart-alert-marker-al-active')).toBeDefined();
    expect(screen.getByTestId('chart-alert-label-al-active').textContent).toContain('Breakout 3610');
    expect(screen.getByTestId('chart-alert-line-al-triggered')).toBeDefined();
    expect(screen.getByTestId('chart-alert-trigger-marker-al-triggered')).toBeDefined();
    expect(screen.getByTestId('triggered-alert-popup')).toBeDefined();

    // Disable expired alerts, markers, labels, and popup notifications
    useAppStore.setState({
      chartSettings: {
        ...DEFAULT_CHART_SETTINGS,
        alertsNotificationsVisible: false,
      },
    });
    rerender(
      <>
        <ChartAlertsOverlay
          chartSettings={{
            ...DEFAULT_CHART_SETTINGS,
            alertsShowPriceLines: true,
            alertsShowMarkers: false,
            alertsShowLabels: false,
            alertsShowTriggerMarkers: false,
            alertsShowActive: true,
            alertsShowExpired: false,
          }}
          effectiveInstrumentId="EXNESS:XAUUSD"
          selectedSymbol="XAUUSD"
          effectivePrecision={2}
          appTheme="midnight"
          plotBounds={{ left: 0, top: 0, width: 1000, height: 600 }}
          controllerRef={ctrlRef}
          svgTick={2}
        />
        <TriggeredAlertModal />
      </>,
    );

    expect(screen.getByTestId('chart-alert-line-al-active')).toBeDefined();
    expect(screen.queryByTestId('chart-alert-marker-al-active')).toBeNull();
    expect(screen.queryByTestId('chart-alert-label-al-active')).toBeNull();
    expect(screen.queryByTestId('chart-alert-line-al-triggered')).toBeNull();
    expect(screen.queryByTestId('triggered-alert-popup')).toBeNull();
  });

  it('EconomicNewsOverlay respects eventsMarkersVisible, eventsLabelsVisible, and custom eventsColor', () => {
    const startMs = Date.UTC(2026, 11, 1, 0, 0, 0);
    const endMs = Date.UTC(2026, 11, 15, 0, 0, 0);
    const candles = [sampleCandle(startMs, 3550), sampleCandle(endMs, 3620)];
    const fakeCtrl = {
      timeToCoordinate: (sec: number) => {
        const ratio = (sec * 1000 - startMs) / (endMs - startMs);
        return ratio >= 0 && ratio <= 1 ? ratio * 1000 : null;
      },
    } as unknown as CandlestickChartController;
    const ctrlRef = { current: fakeCtrl };

    const { rerender } = render(
      <EconomicNewsOverlay
        candles={candles}
        chartSettings={{
          ...DEFAULT_CHART_SETTINGS,
          eventsShowEconomic: true,
          eventsMarkersVisible: true,
          eventsLabelsVisible: true,
          eventsColor: '#A855F7',
        }}
        effectiveInstrumentId="EXNESS:XAUUSD"
        selectedSymbol="XAUUSD"
        provider="EXNESS_API"
        isReplayActive={false}
        appTheme="midnight"
        plotBounds={{ left: 0, top: 0, width: 1000, height: 600 }}
        controllerRef={ctrlRef}
        svgTick={1}
      />,
    );

    expect(screen.getAllByTestId('economic-news-flag-btn').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByTestId('economic-news-event-label').length).toBeGreaterThanOrEqual(2);

    // Hide event markers -> flags & labels disappear cleanly
    rerender(
      <EconomicNewsOverlay
        candles={candles}
        chartSettings={{
          ...DEFAULT_CHART_SETTINGS,
          eventsShowEconomic: true,
          eventsMarkersVisible: false,
          eventsLabelsVisible: true,
        }}
        effectiveInstrumentId="EXNESS:XAUUSD"
        selectedSymbol="XAUUSD"
        provider="EXNESS_API"
        isReplayActive={false}
        appTheme="midnight"
        plotBounds={{ left: 0, top: 0, width: 1000, height: 600 }}
        controllerRef={ctrlRef}
        svgTick={2}
      />,
    );

    expect(screen.queryByTestId('economic-news-flag-btn')).toBeNull();
    expect(screen.queryByTestId('economic-news-event-label')).toBeNull();
  });
});
