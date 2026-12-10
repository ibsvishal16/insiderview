import { describe, it, expect, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { TickMarkType, type UTCTimestamp } from '../tv-engine';
import {
  formatBottomAxisTick,
  formatCrosshairAxisTime,
} from '../chart-engine/CandlestickChartController';
import {
  TRADINGVIEW_TIMEZONES,
  formatStatusBarTimezoneClock,
  getLiveUtcOffsetLabel,
  getLiveUtcOffsetMinutes,
  resolveExchangeIanaTimezone,
  toChartTimezoneId,
  toV2TimezoneSelection,
} from '../utils/timezones';
import { StatusBar } from '../components/layout/StatusBar';
import { useAppStore } from '../store/useAppStore';

describe('TradingView Timezone System & StatusBar Picker', () => {
  beforeEach(() => {
    useAppStore.getState().updateChartSettings({ timezone: 'UTC' });
  });

  it('computes DST-accurate UTC offsets across winter and summer dates', () => {
    const winterDate = new Date(Date.UTC(2026, 0, 15, 12, 0, 0)); // Jan 15 (standard time)
    const summerDate = new Date(Date.UTC(2026, 6, 15, 12, 0, 0)); // Jul 15 (DST)

    expect(getLiveUtcOffsetMinutes('UTC', winterDate)).toBe(0);
    expect(getLiveUtcOffsetMinutes('Asia/Kolkata', winterDate)).toBe(330);
    expect(getLiveUtcOffsetMinutes('Asia/Kolkata', summerDate)).toBe(330);
    expect(getLiveUtcOffsetMinutes('America/New_York', winterDate)).toBe(-300);
    expect(getLiveUtcOffsetMinutes('America/New_York', summerDate)).toBe(-240);
    expect(getLiveUtcOffsetMinutes('Europe/London', winterDate)).toBe(0);
    expect(getLiveUtcOffsetMinutes('Europe/London', summerDate)).toBe(60);

    expect(getLiveUtcOffsetLabel('Asia/Kolkata', winterDate)).toBe('UTC+5:30');
    expect(getLiveUtcOffsetLabel('America/New_York', winterDate)).toBe('UTC-5');
    expect(getLiveUtcOffsetLabel('America/New_York', summerDate)).toBe('UTC-4');
  });

  it('resolves native Exchange timezone dynamically by market/provider', () => {
    expect(resolveExchangeIanaTimezone({ dataProvider: 'FYERS', exchange: 'NSE' })).toBe('Asia/Kolkata');
    expect(resolveExchangeIanaTimezone({ dataProvider: 'SAMCO', exchange: 'MCX' })).toBe('Asia/Kolkata');
    expect(resolveExchangeIanaTimezone({ exchange: 'NASDAQ' })).toBe('America/New_York');
    expect(resolveExchangeIanaTimezone({ exchange: 'CME' })).toBe('America/New_York');
    expect(resolveExchangeIanaTimezone({ dataProvider: 'BINANCE', exchange: 'BINANCE_FUTURES' })).toBe('UTC');
    expect(resolveExchangeIanaTimezone({ dataProvider: 'EXNESS_API', exchange: 'SWISSQUOTE' })).toBe('UTC');

    // Canonical Instrument shape (id, providerSymbol, assetCategory without `exchange` field)
    expect(
      resolveExchangeIanaTimezone({
        id: 'FYERS:NSE:RELIANCE-EQ',
        providerSymbol: 'NSE:RELIANCE-EQ',
        assetCategory: 'INDIAN_EQUITY',
      }),
    ).toBe('Asia/Kolkata');
    expect(
      resolveExchangeIanaTimezone({
        id: 'CME:ES1!',
        providerSymbol: 'CME:ES',
      }),
    ).toBe('America/New_York');
  });

  it('round-trips all 26 TradingView timezones and preserves EXCH/LOCAL/IANA selections', () => {
    const sampleDate = new Date(Date.UTC(2026, 0, 15, 12, 0, 0));
    for (const tz of TRADINGVIEW_TIMEZONES) {
      const v2Sel = toV2TimezoneSelection(tz.id, sampleDate, 'Asia/Kolkata');
      expect(toChartTimezoneId(v2Sel), `round-trip ${tz.id}`).toBe(tz.id);
    }
    expect(toChartTimezoneId({ mode: 'IANA', iana: 'Europe/Zurich' })).toBe('Europe/Zurich');
    expect(toChartTimezoneId({ mode: 'OFFSET', label: 'EXCH', offsetMinutes: 330 })).toBe('EXCHANGE');
    expect(toChartTimezoneId({ mode: 'OFFSET', label: 'LOCAL', offsetMinutes: 0 })).toBe('LOCAL');
  });

  it('formats chart X-axis ticks and crosshair timestamps accurately in selected & EXCHANGE timezones', () => {
    // 2026-01-15 10:00:00 UTC -> 15:30 IST, 05:00 New York (EST), 19:00 Tokyo (JST)
    const tsSec = Math.floor(Date.UTC(2026, 0, 15, 10, 0, 0) / 1000) as UTCTimestamp;

    expect(formatBottomAxisTick(tsSec, TickMarkType.Time, undefined, { timezone: 'UTC' })).toBe('10:00');
    expect(formatBottomAxisTick(tsSec, TickMarkType.Time, undefined, { timezone: 'Asia/Kolkata' })).toBe('15:30');
    expect(formatBottomAxisTick(tsSec, TickMarkType.Time, undefined, { timezone: 'America/New_York' })).toBe('05:00');
    expect(formatBottomAxisTick(tsSec, TickMarkType.Time, undefined, { timezone: 'Asia/Tokyo' })).toBe('19:00');
    expect(
      formatBottomAxisTick(tsSec, TickMarkType.Time, undefined, {
        timezone: 'EXCHANGE',
        exchangeTimezone: 'Asia/Kolkata',
      }),
    ).toBe('15:30');

    expect(formatCrosshairAxisTime(tsSec, undefined, 'Asia/Kolkata')).toContain('15:30');
    expect(formatCrosshairAxisTime(tsSec, undefined, 'America/New_York')).toContain('05:00');
    expect(formatCrosshairAxisTime(tsSec, undefined, 'EXCHANGE', false, 'Asia/Kolkata')).toContain('15:30');
  });

  it('formats compact TradingView status bar clock text cleanly', () => {
    const sampleDate = new Date(Date.UTC(2026, 0, 15, 10, 5, 9));
    expect(formatStatusBarTimezoneClock('UTC', sampleDate).fullText).toBe('10:05:09 (UTC)');
    expect(formatStatusBarTimezoneClock('Asia/Kolkata', sampleDate).fullText).toBe('15:35:09 IST (UTC+5:30)');
    expect(formatStatusBarTimezoneClock('America/New_York', sampleDate).fullText).toBe('05:05:09 (UTC-5)');
    expect(formatStatusBarTimezoneClock('EXCHANGE', sampleDate, 'Asia/Kolkata').fullText).toBe('15:35:09 (UTC+5:30)');
    expect(TRADINGVIEW_TIMEZONES.length).toBeGreaterThanOrEqual(24);
  });

  it('opens searchable StatusBar timezone popover and syncs chartSettings.timezone & v2TimezoneSelection', () => {
    render(<StatusBar />);

    const clockBtn = screen.getByTestId('statusbar-utc-clock');
    expect(clockBtn).toHaveTextContent('(UTC)');

    fireEvent.click(clockBtn);
    expect(screen.getByTestId('statusbar-timezone-popover')).toBeInTheDocument();

    // Search for Tokyo and select via Enter
    const searchInput = screen.getByTestId('statusbar-timezone-search');
    fireEvent.change(searchInput, { target: { value: 'tokyo' } });
    expect(screen.getByTestId('tz-option-Asia/Tokyo')).toBeInTheDocument();
    expect(screen.queryByTestId('tz-option-America/New_York')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('tz-option-Asia/Tokyo'));
    expect(screen.queryByTestId('statusbar-timezone-popover')).not.toBeInTheDocument();
    expect(useAppStore.getState().chartSettings.timezone).toBe('Asia/Tokyo');
    const v2Tz = useAppStore.getState().v2TimezoneSelection;
    expect(v2Tz.mode).toBe('OFFSET');
    if (v2Tz.mode === 'OFFSET') {
      expect(v2Tz.offsetMinutes).toBe(540);
    }
    expect(clockBtn).toHaveTextContent('(UTC+9)');

    // Re-open and use 1-click quick pill for New York
    fireEvent.click(clockBtn);
    fireEvent.click(screen.getByTestId('tz-quick-America/New_York'));
    expect(useAppStore.getState().chartSettings.timezone).toBe('America/New_York');
    expect(clockBtn.textContent).toMatch(/\(UTC-[45]\)/);
  });
});
