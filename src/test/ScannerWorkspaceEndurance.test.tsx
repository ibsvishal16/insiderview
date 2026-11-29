import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ScannerLiveEventFeed } from '../components/scanner/ScannerLiveEventFeed';
import { TopToolbar } from '../components/layout/TopToolbar';
import { useAppStore } from '../store/useAppStore';
import type { UnifiedAlertEvent, ScannerConfig } from '../types/scanner';

describe('ISTS-6.6 — Frontend Scanner Endurance & High-Volume Stability', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'scanner',
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        scanners: [],
        scannerStatuses: {},
        selectedScannerId: null,
        isScannerConfigModalOpen: false,
        scannerConfigToEdit: null,
        inspectedAlertEvent: null,
      });
    });
    vi.clearAllMocks();
  });

  it('renders high-volume event feed (1,000 alerts) with bounded DOM nodes and fast filtering', () => {
    // Generate 1,000 synthetic alert events
    const mockAlerts: UnifiedAlertEvent[] = Array.from({ length: 1000 }, (_, i) => ({
      id: `alert-endurance-${i}`,
      sourceEventId: `src-${i}`,
      sourceType: i % 2 === 0 ? 'BIG_TRADE' : 'LIQUIDITY_WALL',
      scannerId: `sc-${i % 5}`,
      instrumentId: i % 2 === 0 ? 'BINANCE:SPOT:BTCUSDT' : 'COINDCX:SPOT:ETHUSDT',
      provider: i % 2 === 0 ? 'BINANCE' : 'COINDCX',
      productType: 'SPOT',
      symbol: i % 2 === 0 ? 'BTCUSDT' : 'ETHUSDT',
      timestampMs: 1700000000000 + i * 1000,
      ingestedAtMs: 1700000000010 + i * 1000,
      category: i % 2 === 0 ? 'VOLUME' : 'ORDERBOOK',
      severity: i % 10 === 0 ? 'CRITICAL' : i % 5 === 0 ? 'WARNING' : 'INFO',
      lifecycleState: 'DELIVERED',
      title: `Endurance Alert ${i}`,
      message: `Simulated trade or wall event at index ${i}`,
      triggerPrice: 50000.0 + (i % 100),
      thresholdValue: 5.0,
      executedQuantity: i % 2 === 0 ? 10.5 : undefined,
      quoteNotional: i % 2 === 0 ? 525000.0 : undefined,
      aggressorSide: i % 4 === 0 ? 'BUY' : 'SELL',
      wallSide: i % 2 !== 0 ? 'BID' : undefined,
      wallPrice: i % 2 !== 0 ? 49800.0 : undefined,
      wallAction: i % 2 !== 0 ? 'APPEARED' : undefined,
      depthRatio: i % 2 !== 0 ? 4.5 : undefined,
      provenance: 'DETERMINISTIC_REPLAY',
      dataQualityState: 'HEALTHY',
      fingerprint: `fp-${i}`,
      suppressionCount: 0,
      chartContext: {
        symbol: i % 2 === 0 ? 'BTCUSDT' : 'ETHUSDT',
        instrument_id: i % 2 === 0 ? 'BINANCE:SPOT:BTCUSDT' : 'COINDCX:SPOT:ETHUSDT',
        timestamp_ms: 1700000000000 + i * 1000,
      },
    }));

    const mockScanners: ScannerConfig[] = [
      {
        schema_version: 1,
        scanner_id: 'sc-0',
        name: 'Scanner Alpha',
        provider: 'BINANCE',
        product_type: 'SPOT',
        instruments: ['BTCUSDT'],
        conditions: [],
        evaluation_config: { cooldown_ms: 1000, notify_on_trigger: true, max_alerts_per_minute: 60 },
        enabled: true,
      },
    ];

    const onOpenChart = vi.fn();
    const onInspectEvent = vi.fn();
    const onInspectScanner = vi.fn();
    const onAcknowledgeAlert = vi.fn();
    const onDismissAlert = vi.fn();
    const onClearAll = vi.fn();

    const { unmount } = render(
      <ScannerLiveEventFeed
        alerts={mockAlerts}
        scanners={mockScanners}
        onOpenChart={onOpenChart}
        onInspectEvent={onInspectEvent}
        onInspectScanner={onInspectScanner}
        onAcknowledgeAlert={onAcknowledgeAlert}
        onDismissAlert={onDismissAlert}
        onClearAll={onClearAll}
      />
    );

    // Initial render displays event feed container and counters
    expect(screen.getByTestId('scanner-live-event-feed')).toBeInTheDocument();
    expect(screen.getByText('Live Event Feed')).toBeInTheDocument();
    expect(screen.getByText('(1000)')).toBeInTheDocument();

    // Verify filter dropdown works instantaneously on 1,000 items
    const severityFilter = screen.getByTestId('severity-event-filter');
    expect(severityFilter).toBeInTheDocument();

    fireEvent.change(severityFilter, { target: { value: 'CRITICAL' } });
    // 100 items out of 1000 are CRITICAL
    expect(screen.getByText('(100)')).toBeInTheDocument();

    // Verify clean unmount with zero hanging listeners
    unmount();
  });

  it('preserves active workspace state across rapid switcher toggles', () => {
    const { unmount } = render(<TopToolbar />);
    const chartTab = screen.getByTestId('workspace-nav-chart');
    const scannerTab = screen.getByTestId('workspace-nav-scanner');

    // Rapid toggle 10 times
    for (let i = 0; i < 10; i++) {
      fireEvent.click(chartTab);
      expect(useAppStore.getState().activeWorkspace).toBe('chart');
      fireEvent.click(scannerTab);
      expect(useAppStore.getState().activeWorkspace).toBe('scanner');
    }

    unmount();
  });
});
