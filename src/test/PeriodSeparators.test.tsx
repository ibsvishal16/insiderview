import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_CHART_SETTINGS,
  buildPeriodSeparators,
  buildPeriodicBreaks,
  dedupePeriodicBreaksForRender,
  extractPeriodAnchorOpens,
  formatPriceLevel,
  getMarketPeriodKeys,
  getOrBuildPeriodBoundaryIndex,
  getUtcPeriodKeys,
  isPeriodTierAllowedForTimeframe,
  resolveAutoBreakTier,
  resolveEffectivePeriodMarketMode,
  resolvePeriodMarketMode,
  sanitizeChartSettings,
} from '../chart-engine';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { ChartSettingsModal } from '../components/chart/ChartSettingsModal';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle } from '../types/market';

describe('Period Separators Engine & Settings', () => {
  it('has default state showPeriodSeparators = false', () => {
    expect(DEFAULT_CHART_SETTINGS.showPeriodSeparators).toBe(false);
  });

  it('sanitizes and persists showPeriodSeparators', () => {
    const sanitizedDefault = sanitizeChartSettings({});
    expect(sanitizedDefault.showPeriodSeparators).toBe(false);

    const sanitizedOn = sanitizeChartSettings({ showPeriodSeparators: true });
    expect(sanitizedOn.showPeriodSeparators).toBe(true);

    const sanitizedOff = sanitizeChartSettings({ showPeriodSeparators: false });
    expect(sanitizedOff.showPeriodSeparators).toBe(false);

    // Invalid non-boolean value falls back to default false
    const sanitizedInvalid = sanitizeChartSettings({ showPeriodSeparators: 'yes' as unknown as boolean });
    expect(sanitizedInvalid.showPeriodSeparators).toBe(false);
  });

  it('calculates getUtcPeriodKeys accurately for day, week (Mon) and month', () => {
    // 2026-11-12 12:00:00 UTC (Thursday)
    const tMs = Date.UTC(2026, 10, 12, 12, 0, 0);
    const keys = getUtcPeriodKeys(tMs);

    expect(keys.dayKey).toBe(Math.floor(tMs / 86_400_000));
    // Week should start on Monday
    const d = new Date(tMs);
    expect(d.getUTCDay()).toBe(4); // Thursday
    const monDiff = (d.getUTCDay() + 6) % 7; // 3 days since Monday
    expect(keys.weekKey).toBe(keys.dayKey - monDiff);
    expect(keys.monthKey).toBe(2026 * 12 + 10);
  });

  it('formats price levels cleanly with specified precision', () => {
    expect(formatPriceLevel(73450.5, 2)).toBe('73,450.50');
    expect(formatPriceLevel(73450, 2)).toBe('73,450.00');
    expect(formatPriceLevel(1.23456, 4)).toBe('1.2346');
  });

  it('returns empty separators and open levels when candles array is empty or dimensions are 0', () => {
    const res = buildPeriodSeparators({
      candles: [],
      timeframe: '15m',
      plotWidth: 1000,
      plotHeight: 600,
      pricePrecision: 2,
      timeToCoordinate: () => 100,
      priceToCoordinate: () => 200,
    });
    expect(res.verticalSeparators).toEqual([]);
    expect(res.openLevels).toEqual([]);

    const resZeroWidth = buildPeriodSeparators({
      candles: [
        {
          symbol: 'BTCUSDT',
          timeframe: '15m',
          openTimeMs: 1000,
          open: 100,
          high: 110,
          low: 90,
          close: 105,
          volume: 10,
          isComplete: true,
          source: 'TEST',
          ingestedAt: new Date().toISOString(),
        },
      ],
      timeframe: '15m',
      plotWidth: 0,
      plotHeight: 600,
      pricePrecision: 2,
      timeToCoordinate: () => 100,
      priceToCoordinate: () => 200,
    });
    expect(resZeroWidth.verticalSeparators).toEqual([]);
    expect(resZeroWidth.openLevels).toEqual([]);
  });

  it('generates Day, Week, and Month vertical separators and DO, WO, MO horizontal levels on intraday timeframes', () => {
    // Generate 3 days spanning end of month into new month: Oct 31, Nov 01, Nov 02, 2026
    const baseMs = Date.UTC(2026, 9, 31, 23, 0, 0); // 2026-10-31 23:00 UTC (Saturday)
    const candles: CanonicalCandle[] = [];
    // 1-hour interval candles across 72 hours
    for (let i = 0; i < 72; i++) {
      const openTimeMs = baseMs + i * 3600 * 1000;
      candles.push({
        symbol: 'BTCUSDT',
        timeframe: '1h',
        openTimeMs,
        open: 70000 + i * 50,
        high: 70000 + i * 50 + 30,
        low: 70000 + i * 50 - 20,
        close: 70000 + i * 50 + 10,
        volume: 100 + i,
        isComplete: true,
        source: 'TEST',
        ingestedAt: new Date().toISOString(),
      });
    }

    const res = buildPeriodSeparators({
      candles,
      timeframe: '1h',
      plotWidth: 1200,
      plotHeight: 700,
      pricePrecision: 2,
      timeToCoordinate: (tSec) => ((tSec - Math.floor(baseMs / 1000)) / (72 * 3600)) * 1200,
      priceToCoordinate: (price) => 700 - ((price - 70000) / 4000) * 700,
    });

    // Check vertical separators: should contain ONLY current month, week, and day boundaries (exactly 3)
    expect(res.verticalSeparators.length).toBe(3);
    const hasMonth = res.verticalSeparators.some((v) => v.kind === 'month');
    const hasWeek = res.verticalSeparators.some((v) => v.kind === 'week');
    const hasDay = res.verticalSeparators.some((v) => v.kind === 'day');

    expect(hasMonth).toBe(true);
    expect(hasWeek).toBe(true);
    expect(hasDay).toBe(true);

    // Check open levels: should contain ONLY current MO, WO, and DO (exactly 3)
    expect(res.openLevels.length).toBe(3);
    const hasMO = res.openLevels.some((l) => l.kind === 'MO');
    const hasWO = res.openLevels.some((l) => l.kind === 'WO');
    const hasDO = res.openLevels.some((l) => l.kind === 'DO');

    expect(hasMO).toBe(true);
    expect(hasWO).toBe(true);
    expect(hasDO).toBe(true);

    // Check labels and formatting
    const moLevel = res.openLevels.find((l) => l.kind === 'MO');
    expect(moLevel?.label).toMatch(/^MO /);
    expect(moLevel?.color).toBe('#2962FF'); // Month is Blue solid
    expect(moLevel?.dashArray).toBe('');

    const woLevel = res.openLevels.find((l) => l.kind === 'WO');
    expect(woLevel?.label).toMatch(/^WO /);
    expect(woLevel?.color).toBe('#089981'); // Week is Green solid
    expect(woLevel?.dashArray).toBe('');

    const doLevel = res.openLevels.find((l) => l.kind === 'DO');
    expect(doLevel?.label).toMatch(/^DO /);
    expect(doLevel?.color).toBe('#F23645'); // Day is Red solid
    expect(doLevel?.dashArray).toBe('');
  });

  it('hides same-or-higher timeframe tiers on 1D/1W/1M while supporting separate MO, WO, DO toggles on lower timeframes', () => {
    const baseMs = Date.UTC(2026, 9, 1, 0, 0, 0);
    const dailyCandles: CanonicalCandle[] = [];
    for (let i = 0; i < 60; i++) {
      const openTimeMs = baseMs + i * 86_400_000;
      dailyCandles.push({
        symbol: 'BTCUSDT',
        timeframe: '1D',
        openTimeMs,
        open: 70000 + i * 100,
        high: 70000 + i * 100 + 50,
        low: 70000 + i * 100 - 50,
        close: 70000 + i * 100 + 20,
        volume: 1000,
        isComplete: true,
        source: 'TEST',
        ingestedAt: new Date().toISOString(),
      });
    }

    // On 1D: Day (DO) MUST be hidden (same timeframe), while Week (WO) and Month (MO) render
    const resOn1D = buildPeriodSeparators({
      candles: dailyCandles,
      timeframe: '1D',
      plotWidth: 1200,
      plotHeight: 700,
      pricePrecision: 2,
      showDayOpen: true,
      showWeekOpen: true,
      showMonthOpen: true,
      timeToCoordinate: () => 200,
      priceToCoordinate: () => 300,
    });

    expect(resOn1D.verticalSeparators.map((v) => v.kind)).toEqual(['month', 'week']);
    expect(resOn1D.openLevels.map((l) => l.kind)).toEqual(['MO', 'WO']);
    expect(resOn1D.openLevels.some((l) => l.kind === 'DO')).toBe(false);

    // On 1W: Day (DO) and Week (WO) MUST be hidden; only Month (MO) renders
    const resOn1W = buildPeriodSeparators({
      candles: dailyCandles,
      timeframe: '1W',
      plotWidth: 1200,
      plotHeight: 700,
      pricePrecision: 2,
      showDayOpen: true,
      showWeekOpen: true,
      showMonthOpen: true,
      timeToCoordinate: () => 200,
      priceToCoordinate: () => 300,
    });
    expect(resOn1W.verticalSeparators.map((v) => v.kind)).toEqual(['month']);
    expect(resOn1W.openLevels.map((l) => l.kind)).toEqual(['MO']);

    // On 1M: Day, Week, and Month MUST ALL be hidden
    const resOn1M = buildPeriodSeparators({
      candles: dailyCandles,
      timeframe: '1M',
      plotWidth: 1200,
      plotHeight: 700,
      pricePrecision: 2,
      showDayOpen: true,
      showWeekOpen: true,
      showMonthOpen: true,
      timeToCoordinate: () => 200,
      priceToCoordinate: () => 300,
    });
    expect(resOn1M.verticalSeparators).toHaveLength(0);
    expect(resOn1M.openLevels).toHaveLength(0);

    // On 4h (lower than 1D/1W/1M): all 3 tiers render and can be toggled independently
    const candles4h: CanonicalCandle[] = [];
    for (let i = 0; i < 240; i++) {
      candles4h.push({
        symbol: 'BTCUSDT',
        timeframe: '4h',
        openTimeMs: baseMs + i * 4 * 3_600_000,
        open: 70000 + i * 10,
        high: 70000 + i * 10 + 50,
        low: 70000 + i * 10 - 50,
        close: 70000 + i * 10 + 20,
        volume: 1000,
        isComplete: true,
        source: 'TEST',
        ingestedAt: new Date().toISOString(),
      });
    }

    const resNoMonth = buildPeriodSeparators({
      candles: candles4h,
      timeframe: '4h',
      plotWidth: 1200,
      plotHeight: 700,
      pricePrecision: 2,
      showDayOpen: true,
      showWeekOpen: true,
      showMonthOpen: false,
      timeToCoordinate: () => 200,
      priceToCoordinate: () => 300,
    });
    expect(resNoMonth.openLevels.some((l) => l.kind === 'MO')).toBe(false);
    expect(resNoMonth.openLevels.some((l) => l.kind === 'WO')).toBe(true);
    expect(resNoMonth.openLevels.some((l) => l.kind === 'DO')).toBe(true);
    expect(resNoMonth.verticalSeparators.some((v) => v.kind === 'month')).toBe(false);

    const resNoDay = buildPeriodSeparators({
      candles: candles4h,
      timeframe: '4h',
      plotWidth: 1200,
      plotHeight: 700,
      pricePrecision: 2,
      showDayOpen: false,
      showWeekOpen: true,
      showMonthOpen: true,
      timeToCoordinate: () => 200,
      priceToCoordinate: () => 300,
    });
    expect(resNoDay.openLevels.some((l) => l.kind === 'DO')).toBe(false);
    expect(resNoDay.openLevels.some((l) => l.kind === 'WO')).toBe(true);
    expect(resNoDay.openLevels.some((l) => l.kind === 'MO')).toBe(true);
  });

  it('supports independent V (vertical) and H (horizontal) toggling on lower timeframes', () => {
    const baseMs = Date.UTC(2026, 9, 25, 0, 0, 0);
    const candles: CanonicalCandle[] = [];
    for (let i = 0; i < 60; i++) {
      candles.push({
        symbol: 'BTCUSDT',
        timeframe: '4h',
        openTimeMs: baseMs + i * 4 * 3_600_000,
        open: 70000 + i * 10,
        high: 70050,
        low: 69950,
        close: 70020,
        volume: 100,
        isComplete: true,
        source: 'TEST',
        ingestedAt: new Date().toISOString(),
      });
    }

    // Only vertical lines enabled, horizontal levels disabled
    const resVerticalOnly = buildPeriodSeparators({
      candles,
      timeframe: '4h',
      plotWidth: 1000,
      plotHeight: 600,
      pricePrecision: 2,
      showMonthVertical: true,
      showMonthHorizontal: false,
      showWeekVertical: true,
      showWeekHorizontal: false,
      showDayVertical: true,
      showDayHorizontal: false,
      timeToCoordinate: () => 200,
      priceToCoordinate: () => 300,
    });
    expect(resVerticalOnly.verticalSeparators.length).toBe(3);
    expect(resVerticalOnly.openLevels.length).toBe(0);

    // Only horizontal lines enabled, vertical lines disabled
    const resHorizontalOnly = buildPeriodSeparators({
      candles,
      timeframe: '4h',
      plotWidth: 1000,
      plotHeight: 600,
      pricePrecision: 2,
      showMonthVertical: false,
      showMonthHorizontal: true,
      showWeekVertical: false,
      showWeekHorizontal: true,
      showDayVertical: false,
      showDayHorizontal: true,
      timeToCoordinate: () => 200,
      priceToCoordinate: () => 300,
    });
    expect(resHorizontalOnly.verticalSeparators.length).toBe(0);
    expect(resHorizontalOnly.openLevels.length).toBe(3);
  });

  describe('Layers Menu UI Toggle', () => {
    beforeEach(() => {
      useAppStore.setState({
        chartSettings: {
          ...DEFAULT_CHART_SETTINGS,
          showPeriodSeparators: false,
          showMonthVertical: true,
          showMonthHorizontal: true,
          showWeekVertical: true,
          showWeekHorizontal: true,
          showDayVertical: true,
          showDayHorizontal: true,
        },
      });
    });

    it('renders Layers button in right rail and toggles Period Separators ON/OFF', () => {
      render(<RightMarketDock />);

      const layersBtn = screen.getByTestId('chart-layers-dropdown-btn');
      expect(layersBtn).toBeDefined();

      // Open Layers menu and expand Period Separators section
      fireEvent.click(layersBtn);

      const popover = screen.getByTestId('chart-layers-popover');
      expect(popover).toBeDefined();
      const periodsSectionBtn = screen.getByTestId('layers-section-periods');
      expect(periodsSectionBtn.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(periodsSectionBtn);
      expect(periodsSectionBtn.getAttribute('aria-expanded')).toBe('true');

      const toggleRow = screen.getByTestId('layer-toggle-period-separators');
      expect(toggleRow).toBeDefined();
      expect(toggleRow.textContent).toContain('Period Separators');
      expect(toggleRow.textContent).toContain('OFF');

      // Click to toggle ON
      act(() => {
        fireEvent.click(toggleRow);
      });

      expect(useAppStore.getState().chartSettings.showPeriodSeparators).toBe(true);
      expect(toggleRow.textContent).toContain('ON');

      // Click to toggle OFF
      act(() => {
        fireEvent.click(toggleRow);
      });

      expect(useAppStore.getState().chartSettings.showPeriodSeparators).toBe(false);
      expect(toggleRow.textContent).toContain('OFF');
    });

    it('provides V and H buttons in Layers menu to toggle vertical and horizontal lines independently', () => {
      render(<RightMarketDock />);

      // Open Layers menu and expand Period Separators section
      fireEvent.click(screen.getByTestId('chart-layers-dropdown-btn'));
      fireEvent.click(screen.getByTestId('layers-section-periods'));

      // Initially turn master ON
      act(() => {
        fireEvent.click(screen.getByTestId('layer-toggle-period-separators'));
      });
      expect(useAppStore.getState().chartSettings.showPeriodSeparators).toBe(true);

      const btnVMonth = screen.getByTestId('layer-btn-v-month');
      const btnHMonth = screen.getByTestId('layer-btn-h-month');
      const btnVWeek = screen.getByTestId('layer-btn-v-week');
      const btnHWeek = screen.getByTestId('layer-btn-h-week');
      const btnVDay = screen.getByTestId('layer-btn-v-day');
      const btnHDay = screen.getByTestId('layer-btn-h-day');

      expect(btnVMonth).toBeDefined();
      expect(btnHMonth).toBeDefined();
      expect(btnVWeek).toBeDefined();
      expect(btnHWeek).toBeDefined();
      expect(btnVDay).toBeDefined();
      expect(btnHDay).toBeDefined();

      // Toggle Month Vertical OFF
      act(() => {
        fireEvent.click(btnVMonth);
      });
      expect(useAppStore.getState().chartSettings.showMonthVertical).toBe(false);
      expect(useAppStore.getState().chartSettings.showMonthHorizontal).toBe(true);

      // Toggle Month Horizontal OFF
      act(() => {
        fireEvent.click(btnHMonth);
      });
      expect(useAppStore.getState().chartSettings.showMonthHorizontal).toBe(false);

      // Week and Day remain active
      expect(useAppStore.getState().chartSettings.showWeekVertical).toBe(true);
      expect(useAppStore.getState().chartSettings.showWeekHorizontal).toBe(true);
      expect(useAppStore.getState().chartSettings.showDayVertical).toBe(true);
      expect(useAppStore.getState().chartSettings.showDayHorizontal).toBe(true);

      // Toggle Day Vertical OFF
      act(() => {
        fireEvent.click(btnVDay);
      });
      expect(useAppStore.getState().chartSettings.showDayVertical).toBe(false);
      expect(useAppStore.getState().chartSettings.showDayHorizontal).toBe(true);
    });
  });

  describe('Period Anchor Opens (Multi-Timeframe Consistency)', () => {
    it('extractPeriodAnchorOpens extracts accurate DO, WO, MO from daily candles', () => {
      // 45 daily candles: Oct 1, 2026 to Nov 14, 2026
      const baseMs = Date.UTC(2026, 9, 1, 0, 0, 0); // 2026-10-01 00:00:00 UTC
      const dailyCandles: CanonicalCandle[] = [];
      for (let i = 0; i < 45; i++) {
        const openTimeMs = baseMs + i * 86_400_000;
        dailyCandles.push({
          symbol: 'XAUUSDT',
          timeframe: '1D',
          openTimeMs,
          open: 3800 + i * 5,
          high: 3850 + i * 5,
          low: 3790 + i * 5,
          close: 3810 + i * 5,
          volume: 1000,
          isComplete: true,
          source: 'BINANCE',
          ingestedAt: new Date().toISOString(),
        });
      }

      const anchors = extractPeriodAnchorOpens(dailyCandles);

      // Latest candle is index 44: Oct 1 + 44 days = Nov 14, 2026
      expect(anchors.dayOpen).toBe(3800 + 44 * 5); // 4020
      expect(anchors.dayOpenTimeSec).toBe(Math.floor((baseMs + 44 * 86_400_000) / 1000));

      // Nov 1, 2026 is index 31: Oct 1 + 31 days
      const nov1Ms = Date.UTC(2026, 10, 1, 0, 0, 0);
      const nov1Index = Math.floor((nov1Ms - baseMs) / 86_400_000);
      expect(anchors.monthOpen).toBe(3800 + nov1Index * 5); // 3955
      expect(anchors.monthOpenTimeSec).toBe(Math.floor(nov1Ms / 1000));

      // Nov 14 is a Saturday (day 6). Monday of that week was Nov 9 (index 39)
      const nov9Ms = Date.UTC(2026, 10, 9, 0, 0, 0);
      const nov9Index = Math.floor((nov9Ms - baseMs) / 86_400_000);
      expect(anchors.weekOpen).toBe(3800 + nov9Index * 5);
      expect(anchors.weekOpenTimeSec).toBe(Math.floor(nov9Ms / 1000));
    });

    it('uses anchorOpens on 15m/30m timeframe where buffer does not contain 1st of month', () => {
      // Intraday 15m candles covering only Nov 8 to Nov 13 (no Nov 1 in buffer)
      const nov8Ms = Date.UTC(2026, 10, 8, 0, 0, 0);
      const intradayCandles: CanonicalCandle[] = [];
      for (let i = 0; i < 100; i++) {
        intradayCandles.push({
          symbol: 'XAUUSDT',
          timeframe: '15m',
          openTimeMs: nov8Ms + i * 15 * 60 * 1000,
          open: 4100 - i * 2, // starts at 4100 on Nov 8
          high: 4105 - i * 2,
          low: 4095 - i * 2,
          close: 4098 - i * 2,
          volume: 50,
          isComplete: true,
          source: 'BINANCE',
          ingestedAt: new Date().toISOString(),
        });
      }

      // The authentic Month Open is 3892.50 (from Nov 1 00:00 UTC)
      const nov1Sec = Math.floor(Date.UTC(2026, 10, 1, 0, 0, 0) / 1000);
      const res = buildPeriodSeparators({
        candles: intradayCandles,
        timeframe: '15m',
        plotWidth: 1000,
        plotHeight: 600,
        pricePrecision: 2,
        anchorOpens: {
          monthOpen: 3892.50,
          monthOpenTimeSec: nov1Sec,
          weekOpen: 4062.74,
          weekOpenTimeSec: Math.floor(Date.UTC(2026, 10, 9, 0, 0, 0) / 1000),
          dayOpen: 3887.68,
          dayOpenTimeSec: Math.floor(Date.UTC(2026, 10, 13, 0, 0, 0) / 1000),
        },
        timeToCoordinate: (tSec) => {
          // Nov 1 is off-screen (prior to Nov 8)
          if (tSec <= nov1Sec) return null;
          return 500;
        },
        priceToCoordinate: (price) => {
          // Simple coordinate mapping: 3892.50 is visible on screen at y = 450
          if (price === 3892.50) return 450;
          if (price === 4062.74) return 200;
          if (price === 3887.68) return 460;
          return 300;
        },
      });

      // MO level should exist and be set to authentic 3892.50, NOT 4100 (candles[0])
      const moLevel = res.openLevels.find((l) => l.kind === 'MO');
      expect(moLevel).toBeDefined();
      expect(moLevel?.price).toBe(3892.50);
      expect(moLevel?.label).toBe('MO 3,892.50');
      expect(moLevel?.y).toBe(450.5);
      // Because Nov 1 is off-screen, startX spans from 0 across the entire plot
      expect(moLevel?.startX).toBe(0);
      expect(moLevel?.endX).toBe(1000);

      // Vertical Month separator should NOT be drawn because Nov 1 is off-screen
      const monthVert = res.verticalSeparators.find((v) => v.kind === 'month');
      expect(monthVert).toBeUndefined();
    });
  });

  describe('Periodic Breaks Engine (Day Break, Week Break, Month Break - Marks All Periods)', () => {
    it('has accurate default values for Day, Week, and Month breaks', () => {
      expect(DEFAULT_CHART_SETTINGS.showDayBreak).toBe(false);
      expect(DEFAULT_CHART_SETTINGS.dayBreakColor).toBe('#F23645');
      expect(DEFAULT_CHART_SETTINGS.dayBreakWidth).toBe(1);
      expect(DEFAULT_CHART_SETTINGS.dayBreakStyle).toBe('dashed');

      expect(DEFAULT_CHART_SETTINGS.showWeekBreak).toBe(false);
      expect(DEFAULT_CHART_SETTINGS.weekBreakColor).toBe('#089981');
      expect(DEFAULT_CHART_SETTINGS.weekBreakWidth).toBe(1);
      expect(DEFAULT_CHART_SETTINGS.weekBreakStyle).toBe('dashed');

      expect(DEFAULT_CHART_SETTINGS.showMonthBreak).toBe(false);
      expect(DEFAULT_CHART_SETTINGS.monthBreakColor).toBe('#2962FF');
      expect(DEFAULT_CHART_SETTINGS.monthBreakWidth).toBe(1);
      expect(DEFAULT_CHART_SETTINGS.monthBreakStyle).toBe('dashed');
    });

    it('sanitizes and clamps break width and styles within safe bounds', () => {
      const sanitized = sanitizeChartSettings({
        showDayBreak: true,
        dayBreakWidth: 4,
        dayBreakColor: '#FF9800',
        dayBreakStyle: 'dashed',
        showWeekBreak: true,
        weekBreakWidth: 20, // Clamped to 10 max
        weekBreakColor: '#00BCD4',
        weekBreakStyle: 'dotted',
        showMonthBreak: true,
        monthBreakWidth: -5, // Clamped to 1 min
        monthBreakColor: '#9C27B0',
        monthBreakStyle: 'invalid' as unknown as 'solid', // Invalid fallback
      });

      expect(sanitized.showDayBreak).toBe(true);
      expect(sanitized.dayBreakWidth).toBe(4);
      expect(sanitized.dayBreakColor).toBe('#FF9800');
      expect(sanitized.dayBreakStyle).toBe('dashed');

      expect(sanitized.showWeekBreak).toBe(true);
      expect(sanitized.weekBreakWidth).toBe(10);
      expect(sanitized.weekBreakColor).toBe('#00BCD4');
      expect(sanitized.weekBreakStyle).toBe('dotted');

      expect(sanitized.showMonthBreak).toBe(true);
      expect(sanitized.monthBreakWidth).toBe(1);
      expect(sanitized.monthBreakColor).toBe('#9C27B0');
      expect(sanitized.monthBreakStyle).toBe('dashed');
    });

    it('buildPeriodicBreaks marks ALL day, week, and month boundaries across historical candles', () => {
      // 4 days of 1-hour candles: spans end of month and a week boundary
      // Oct 30 (Fri), Oct 31 (Sat), Nov 1 (Sun), Nov 2 (Mon)
      const baseMs = Date.UTC(2026, 9, 30, 0, 0, 0);
      const candles: CanonicalCandle[] = [];
      for (let i = 0; i < 96; i++) {
        candles.push({
          symbol: 'BTCUSDT',
          timeframe: '1h',
          openTimeMs: baseMs + i * 3600_000,
          open: 50000 + i * 10,
          high: 50100 + i * 10,
          low: 49900 + i * 10,
          close: 50050 + i * 10,
          volume: 10,
          isComplete: true,
          source: 'TEST',
          ingestedAt: new Date().toISOString(),
        });
      }

      const breaks = buildPeriodicBreaks({
        candles,
        plotWidth: 1000,
        plotHeight: 600,
        showDayBreak: true,
        dayBreakColor: '#F23645',
        dayBreakWidth: 2,
        dayBreakStyle: 'solid',
        showWeekBreak: true,
        weekBreakColor: '#089981',
        weekBreakWidth: 3,
        weekBreakStyle: 'dashed',
        showMonthBreak: true,
        monthBreakColor: '#2962FF',
        monthBreakWidth: 4,
        monthBreakStyle: 'dotted',
        timeToCoordinate: () => 500,
      });

      // Day breaks should mark all subsequent days (3 transitions: Oct 31, Nov 1, Nov 2)
      const dayBreaks = breaks.filter((b) => b.kind === 'day');
      expect(dayBreaks.length).toBe(3);
      expect(dayBreaks[0].color).toBe('#F23645');
      expect(dayBreaks[0].strokeWidth).toBe(2);
      expect(dayBreaks[0].dashArray).toBe('');

      // Month break should mark Nov 1
      const monthBreaks = breaks.filter((b) => b.kind === 'month');
      expect(monthBreaks.length).toBe(1);
      expect(monthBreaks[0].color).toBe('#2962FF');
      expect(monthBreaks[0].strokeWidth).toBe(4);
      expect(monthBreaks[0].dashArray).toBe('2,2');

      // Week break should mark Nov 2 (Monday)
      const weekBreaks = breaks.filter((b) => b.kind === 'week');
      expect(weekBreaks.length).toBe(1);
      expect(weekBreaks[0].color).toBe('#089981');
      expect(weekBreaks[0].strokeWidth).toBe(3);
      expect(weekBreaks[0].dashArray).toBe('4,4');
    });

    it('ChartSettingsModal renders Day Break, Week Break, Month Break controls with width steppers, color pickers, and style selectors', () => {
      useAppStore.setState({
        isSettingsModalOpen: true,
        settingsModalSection: 'scales',
        chartSettings: {
          ...DEFAULT_CHART_SETTINGS,
          showDayBreak: true,
          dayBreakWidth: 2,
          dayBreakColor: '#F23645',
          dayBreakStyle: 'dashed',
          showWeekBreak: true,
          showMonthBreak: true,
        },
      });

      render(<ChartSettingsModal />);

      // Verify Day Break controls
      const dayColorBtn = screen.getByTestId('setting-day-break-color');
      expect(dayColorBtn).toBeDefined();

      const dayWidthValue = screen.getByTestId('setting-day-break-width-value');
      expect(dayWidthValue.textContent).toBe('2px');

      const dayWidthIncrease = screen.getByTestId('setting-day-break-width-increase');
      const dayWidthDecrease = screen.getByTestId('setting-day-break-width-decrease');

      // Click to increase Day Break width to 3px
      act(() => {
        fireEvent.click(dayWidthIncrease);
      });
      expect(useAppStore.getState().chartSettings.dayBreakWidth).toBe(3);
      expect(screen.getByTestId('setting-day-break-width-value').textContent).toBe('3px');

      // Click to decrease Day Break width back to 2px
      act(() => {
        fireEvent.click(dayWidthDecrease);
      });
      expect(useAppStore.getState().chartSettings.dayBreakWidth).toBe(2);
      expect(screen.getByTestId('setting-day-break-width-value').textContent).toBe('2px');

      // Style select
      const dayStyleSelect = screen.getByTestId('setting-day-break-style') as HTMLSelectElement;
      expect(dayStyleSelect.value).toBe('dashed');

      act(() => {
        fireEvent.change(dayStyleSelect, { target: { value: 'solid' } });
      });
      expect(useAppStore.getState().chartSettings.dayBreakStyle).toBe('solid');
    });

    it('Layers menu displays both Period Separators (MO, WO, DO) and Period Breaks (Day Break, Week Break, Month Break)', () => {
      useAppStore.setState({
        chartSettings: {
          ...DEFAULT_CHART_SETTINGS,
          showPeriodSeparators: true,
          showDayVertical: true,
          showDayBreak: false,
          showWeekBreak: false,
          showMonthBreak: false,
          dayBreakColor: '#FF5722',
          weekBreakColor: '#4CAF50',
          monthBreakColor: '#2196F3',
        },
      });

      render(<RightMarketDock />);

      // Open Layers menu and expand Period Separators section
      fireEvent.click(screen.getByTestId('chart-layers-dropdown-btn'));
      fireEvent.click(screen.getByTestId('layers-section-periods'));

      // Original Period Separator (Current Day DO, Week WO, Month MO)
      const monthRow = screen.getByTestId('layer-row-month');
      expect(monthRow.textContent).toContain('Month (MO)');

      const weekRow = screen.getByTestId('layer-row-week');
      expect(weekRow.textContent).toContain('Week (WO)');

      const dayRow = screen.getByTestId('layer-row-day');
      expect(dayRow.textContent).toContain('Day (DO)');

      // New Periodic Breaks (Day Break, Week Break, Month Break)
      const dayBreakRow = screen.getByTestId('layer-row-day-break');
      expect(dayBreakRow.textContent).toContain('Day Break');
      const btnDayBreak = screen.getByTestId('layer-btn-day-break');
      expect(btnDayBreak.textContent).toBe('OFF');

      // Toggle Day Break ON
      act(() => {
        fireEvent.click(btnDayBreak);
      });
      expect(useAppStore.getState().chartSettings.showDayBreak).toBe(true);
      expect(btnDayBreak.textContent).toBe('ON');

      // Week Break toggle
      const btnWeekBreak = screen.getByTestId('layer-btn-week-break');
      expect(btnWeekBreak.textContent).toBe('OFF');
      act(() => {
        fireEvent.click(btnWeekBreak);
      });
      expect(useAppStore.getState().chartSettings.showWeekBreak).toBe(true);

      // Month Break toggle
      const btnMonthBreak = screen.getByTestId('layer-btn-month-break');
      expect(btnMonthBreak.textContent).toBe('OFF');
      act(() => {
        fireEvent.click(btnMonthBreak);
      });
      expect(useAppStore.getState().chartSettings.showMonthBreak).toBe(true);
    });
  });

  describe('Deep Audit Regressions: Rollover Accuracy, Stale Anchors, Forex NY, NSE IST & Caching', () => {
    const makeCandle = (
      symbol: string,
      timeframe: string,
      openTimeMs: number,
      open: number,
    ): CanonicalCandle => ({
      symbol,
      timeframe,
      openTimeMs,
      open,
      high: open + 25,
      low: open - 25,
      close: open + 5,
      volume: 100,
      isComplete: true,
      source: 'TEST',
      ingestedAt: new Date(openTimeMs).toISOString(),
    });

    it('matches native Date UTC day/week/month keys across leap years and year boundaries with zero Date allocations', () => {
      const sampleTimestamps = [
        Date.UTC(1970, 0, 1, 0, 0, 0),
        Date.UTC(2024, 1, 28, 23, 59, 0),
        Date.UTC(2024, 1, 29, 0, 0, 0), // leap day
        Date.UTC(2024, 2, 1, 0, 0, 0),
        Date.UTC(2026, 9, 31, 23, 0, 0),
        Date.UTC(2026, 10, 1, 0, 0, 0),
        Date.UTC(2026, 11, 20, 23, 59, 0), // Sunday
        Date.UTC(2026, 11, 21, 0, 0, 0), // Monday
        Date.UTC(2026, 11, 31, 23, 59, 0),
        Date.UTC(2027, 0, 1, 0, 0, 0),
      ];
      for (const ts of sampleTimestamps) {
        const d = new Date(ts);
        const expectedDay = Math.floor(ts / 86_400_000);
        const expectedDowMon0 = (d.getUTCDay() + 6) % 7;
        const expectedWeek = expectedDay - expectedDowMon0;
        const expectedMonth = d.getUTCFullYear() * 12 + d.getUTCMonth();

        const fast = getUtcPeriodKeys(ts);
        expect(fast.dayKey).toBe(expectedDay);
        expect(fast.weekKey).toBe(expectedWeek);
        expect(fast.monthKey).toBe(expectedMonth);
      }
    });

    it('rejects stale 1D anchorOpens (last week/yesterday) on live Monday intraday chart while preserving valid same-month MO', () => {
      // Stale 1D candles ending Sunday Dec 20, 2026 (week of Mon Dec 14)
      const dec1Ms = Date.UTC(2026, 11, 1, 0, 0, 0);
      const staleDaily: CanonicalCandle[] = [];
      for (let d = 0; d < 20; d++) {
        staleDaily.push(makeCandle('BTCUSDT', '1D', dec1Ms + d * 86_400_000, 80000 + d * 100));
      }
      const staleAnchors = extractPeriodAnchorOpens(staleDaily, {
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
      });
      // Confirm stale anchors point to Mon Dec 14 (day idx 13 -> 81300) and Sun Dec 20 (day idx 19 -> 81900)
      expect(staleAnchors.weekOpen).toBe(81300);
      expect(staleAnchors.dayOpen).toBe(81900);
      expect(staleAnchors.monthOpen).toBe(80000);

      // Live 4h candles already into Monday Dec 21, 2026 (Dec 19 .. Dec 21 12:00 UTC)
      const dec19Ms = Date.UTC(2026, 11, 19, 0, 0, 0);
      const monDec21Ms = Date.UTC(2026, 11, 21, 0, 0, 0);
      const live4h: CanonicalCandle[] = [];
      for (let h = 0; h <= 60; h += 4) {
        const t = dec19Ms + h * 3_600_000;
        live4h.push(makeCandle('BTCUSDT', '4h', t, t === monDec21Ms ? 88888 : 85000 + h));
      }

      const res = buildPeriodSeparators({
        candles: live4h,
        timeframe: '4h',
        plotWidth: 1000,
        plotHeight: 600,
        pricePrecision: 2,
        anchorOpens: staleAnchors,
        marketContext: { symbol: 'BTCUSDT', provider: 'BINANCE' },
        timeToCoordinate: (tSec) => {
          const offset = tSec - Math.floor(dec19Ms / 1000);
          return (offset / (60 * 3600)) * 1000;
        },
        priceToCoordinate: () => 250,
      });

      // Week & Day MUST mark Monday Dec 21 (88888), NOT stale Dec 14 (81300) or Dec 20 (81900)!
      const weekVert = res.verticalSeparators.find((v) => v.kind === 'week');
      const dayVert = res.verticalSeparators.find((v) => v.kind === 'day');
      const monthVert = res.verticalSeparators.find((v) => v.kind === 'month');
      expect(weekVert?.timeMs).toBe(monDec21Ms);
      expect(dayVert?.timeMs).toBe(monDec21Ms);
      expect(monthVert).toBeUndefined(); // Dec 1 is before candles[0]

      const wo = res.openLevels.find((l) => l.kind === 'WO');
      const doLvl = res.openLevels.find((l) => l.kind === 'DO');
      const mo = res.openLevels.find((l) => l.kind === 'MO');
      expect(wo?.price).toBe(88888);
      expect(doLvl?.price).toBe(88888);
      // Same-month Dec 1 MO from 1D anchor IS still valid and spans from x=0
      expect(mo?.price).toBe(80000);
      expect(mo?.startX).toBe(0);
    });

    it('marks Forex NY 17:00 rollover accurately for EST (Sun 22:00 UTC) and EDT (Sun 21:00 UTC) across intraday, 1D, and Periodic Breaks', () => {
      const fxCtx = {
        instrumentId: 'EXNESS:XAUUSD',
        symbol: 'XAUUSD',
        provider: 'EXNESS_API',
      };
      expect(resolvePeriodMarketMode(fxCtx)).toBe('FOREX_NY');

      // EST winter: Fri Dec 18 20:00..21:00 UTC -> Weekend -> Sun Dec 20 22:00 UTC (NY Mon open!) -> Mon Dec 21 00:00..04:00 UTC
      const sunEstOpenMs = Date.UTC(2026, 11, 20, 22, 0, 0);
      const monUtcMidMs = Date.UTC(2026, 11, 21, 0, 0, 0);
      const estCandles: CanonicalCandle[] = [
        makeCandle('XAUUSD', '1h', Date.UTC(2026, 11, 18, 20, 0, 0), 2610),
        makeCandle('XAUUSD', '1h', Date.UTC(2026, 11, 18, 21, 0, 0), 2612),
        makeCandle('XAUUSD', '1h', sunEstOpenMs, 2635.5), // True Forex Week Open!
        makeCandle('XAUUSD', '1h', Date.UTC(2026, 11, 20, 23, 0, 0), 2638),
        makeCandle('XAUUSD', '1h', monUtcMidMs, 2642),
        makeCandle('XAUUSD', '1h', Date.UTC(2026, 11, 21, 1, 0, 0), 2644),
      ];

      const coordBySec = new Map<number, number>(
        estCandles.map((c, idx) => [Math.floor(c.openTimeMs / 1000), 100 + idx * 80]),
      );

      const estRes = buildPeriodSeparators({
        candles: estCandles,
        timeframe: '1h',
        plotWidth: 1000,
        plotHeight: 600,
        pricePrecision: 2,
        marketContext: fxCtx,
        timeToCoordinate: (sec) => coordBySec.get(sec) ?? null,
        priceToCoordinate: () => 200,
      });

      const estWeekVert = estRes.verticalSeparators.find((v) => v.kind === 'week');
      const estWo = estRes.openLevels.find((l) => l.kind === 'WO');
      expect(estWeekVert?.timeMs).toBe(sunEstOpenMs);
      expect(estWeekVert?.x).toBe(260.5); // Exact x of Sun 22:00 UTC candle (idx 2)
      expect(estWo?.price).toBe(2635.5);

      const estBreaks = buildPeriodicBreaks({
        candles: estCandles,
        plotWidth: 1000,
        plotHeight: 600,
        marketContext: fxCtx,
        showDayBreak: true,
        dayBreakColor: '#F23645',
        dayBreakWidth: 1,
        dayBreakStyle: 'dashed',
        showWeekBreak: true,
        weekBreakColor: '#089981',
        weekBreakWidth: 1,
        weekBreakStyle: 'dashed',
        showMonthBreak: false,
        monthBreakColor: '#2962FF',
        monthBreakWidth: 1,
        monthBreakStyle: 'dashed',
        timeToCoordinate: (sec) => coordBySec.get(sec) ?? null,
      });
      const fxWeekBreaks = estBreaks.filter((b) => b.kind === 'week');
      const fxDayBreaks = estBreaks.filter((b) => b.kind === 'day');
      expect(fxWeekBreaks.length).toBe(1);
      expect(fxWeekBreaks[0].timeMs).toBe(sunEstOpenMs);
      expect(fxDayBreaks.length).toBe(1); // Mon 00:00 UTC is NOT a new NY day!
      expect(fxDayBreaks[0].timeMs).toBe(sunEstOpenMs);

      // EDT summer: Sun Jul 5, 2026 21:00 UTC is NY Mon open!
      const sunEdtOpenMs = Date.UTC(2026, 6, 5, 21, 0, 0);
      const edtCandles: CanonicalCandle[] = [
        makeCandle('EURUSD', '1h', Date.UTC(2026, 6, 3, 20, 0, 0), 1.081),
        makeCandle('EURUSD', '1h', sunEdtOpenMs, 1.0845),
        makeCandle('EURUSD', '1h', Date.UTC(2026, 6, 6, 0, 0, 0), 1.086),
      ];
      const edtRes = buildPeriodSeparators({
        candles: edtCandles,
        timeframe: '1h',
        plotWidth: 1000,
        plotHeight: 600,
        pricePrecision: 4,
        marketContext: 'EXNESS:EURUSD',
        timeToCoordinate: () => 300,
        priceToCoordinate: () => 250,
      });
      expect(edtRes.verticalSeparators.find((v) => v.kind === 'week')?.timeMs).toBe(sunEdtOpenMs);
      expect(edtRes.openLevels.find((l) => l.kind === 'WO')?.price).toBe(1.0845);

      // Forex 1D bars stamped at 22:00 UTC (Sun Dec 20 22:00 = Mon bar, Mon Dec 21 22:00 = Tue bar)
      const fxDaily22Utc: CanonicalCandle[] = [
        makeCandle('XAUUSD', '1D', Date.UTC(2026, 11, 17, 22, 0, 0), 2600), // Fri Dec 18
        makeCandle('XAUUSD', '1D', Date.UTC(2026, 11, 20, 22, 0, 0), 2635.5), // Mon Dec 21
        makeCandle('XAUUSD', '1D', Date.UTC(2026, 11, 21, 22, 0, 0), 2650), // Tue Dec 22
      ];
      const fxAnchors = extractPeriodAnchorOpens(fxDaily22Utc, fxCtx);
      // Week Open MUST be Monday (2635.5), NOT shifted +1 day to Tuesday (2650)!
      expect(fxAnchors.weekOpen).toBe(2635.5);
      expect(fxAnchors.weekOpenTimeSec).toBe(Math.floor(Date.UTC(2026, 11, 20, 22, 0, 0) / 1000));
    });

    it('marks Indian NSE/FYERS IST weeks accurately and locks vertical line X onto plotted 09:15 IST candle instead of 00:00 UTC 1D anchor', () => {
      const nseCtx = {
        instrumentId: 'FYERS:NSE:NIFTY50-INDEX',
        symbol: 'NIFTY50-INDEX',
        provider: 'FYERS',
      };
      expect(resolvePeriodMarketMode(nseCtx)).toBe('INDIA_IST');

      // NSE 1D bars stamped at 00:00 IST (18:30 UTC previous day)
      const fri1dIstMs = Date.UTC(2026, 11, 17, 18, 30, 0); // Fri Dec 18 00:00 IST
      const mon1dIstMs = Date.UTC(2026, 11, 20, 18, 30, 0); // Mon Dec 21 00:00 IST
      const tue1dIstMs = Date.UTC(2026, 11, 21, 18, 30, 0); // Tue Dec 22 00:00 IST
      const nseDaily: CanonicalCandle[] = [
        makeCandle('NIFTY50-INDEX', '1D', fri1dIstMs, 24100),
        makeCandle('NIFTY50-INDEX', '1D', mon1dIstMs, 24320),
        makeCandle('NIFTY50-INDEX', '1D', tue1dIstMs, 24450),
      ];
      const nseAnchors = extractPeriodAnchorOpens(nseDaily, nseCtx);
      // Mon 00:00 IST (Sun 18:30 UTC) MUST be recognized as Monday Week Open (NOT shifted to Tuesday!)
      expect(nseAnchors.weekOpen).toBe(24320);
      expect(nseAnchors.dayOpen).toBe(24450);

      // NSE 15m intraday bars: Fri 15:15 IST (09:45 UTC) -> Mon 09:15 IST (03:45 UTC) -> Tue 09:15 IST
      const fri1515Ms = Date.UTC(2026, 11, 18, 9, 45, 0);
      const mon0915Ms = Date.UTC(2026, 11, 21, 3, 45, 0);
      const tue0915Ms = Date.UTC(2026, 11, 22, 3, 45, 0);
      const nseIntraday: CanonicalCandle[] = [
        makeCandle('NIFTY50-INDEX', '15m', fri1515Ms, 24150),
        makeCandle('NIFTY50-INDEX', '15m', mon0915Ms, 24320),
        makeCandle('NIFTY50-INDEX', '15m', tue0915Ms, 24450),
      ];

      // Strictly only returns coordinates for actual plotted intraday timestamps (NOT 1D 18:30 UTC!)
      const exactPlottedCoords = new Map<number, number>([
        [Math.floor(fri1515Ms / 1000), 200],
        [Math.floor(mon0915Ms / 1000), 420],
        [Math.floor(tue0915Ms / 1000), 680],
      ]);

      const nseRes = buildPeriodSeparators({
        candles: nseIntraday,
        timeframe: '15m',
        plotWidth: 1000,
        plotHeight: 600,
        pricePrecision: 2,
        anchorOpens: nseAnchors,
        marketContext: nseCtx,
        timeToCoordinate: (sec) => exactPlottedCoords.get(sec) ?? null,
        priceToCoordinate: () => 300,
      });

      const weekVert = nseRes.verticalSeparators.find((v) => v.kind === 'week');
      const dayVert = nseRes.verticalSeparators.find((v) => v.kind === 'day');
      const wo = nseRes.openLevels.find((l) => l.kind === 'WO');
      const doLvl = nseRes.openLevels.find((l) => l.kind === 'DO');

      expect(weekVert?.timeMs).toBe(mon0915Ms);
      expect(weekVert?.x).toBe(420.5);
      expect(wo?.startX).toBe(420);
      expect(wo?.price).toBe(24320);
      expect(dayVert?.timeMs).toBe(tue0915Ms);
      expect(dayVert?.x).toBe(680.5);
      expect(doLvl?.startX).toBe(680);
    });

    it('never draws fake Week or Month lines on mid-week candles[0] when no 1D anchor is available', () => {
      // Intraday 15m chart starting Wednesday Dec 16, 2026 10:00 UTC -> Thu Dec 17 12:00 UTC
      const wedMs = Date.UTC(2026, 11, 16, 10, 0, 0);
      const thuMs = Date.UTC(2026, 11, 17, 0, 0, 0);
      const midWeekCandles: CanonicalCandle[] = [];
      for (let i = 0; i < 100; i++) {
        midWeekCandles.push(makeCandle('BTCUSDT', '15m', wedMs + i * 15 * 60_000, 90000 + i));
      }

      const res = buildPeriodSeparators({
        candles: midWeekCandles,
        timeframe: '15m',
        plotWidth: 1000,
        plotHeight: 600,
        pricePrecision: 2,
        timeToCoordinate: () => 400,
        priceToCoordinate: () => 250,
      });

      // Only Day crossed a true boundary (Wed -> Thu 00:00 UTC); Week & Month must NOT draw fake Wed lines!
      expect(res.verticalSeparators.map((v) => v.kind)).toEqual(['day']);
      expect(res.verticalSeparators[0].timeMs).toBe(thuMs);
      expect(res.openLevels.map((l) => l.kind)).toEqual(['DO']);
    });

    it('caches WeakMap boundary index across pan/zoom calls and invalidates automatically on in-place candle mutation', () => {
      const baseMs = Date.UTC(2026, 11, 14, 0, 0, 0); // Monday
      const arr: CanonicalCandle[] = [
        makeCandle('BTCUSDT', '1D', baseMs, 85000),
        makeCandle('BTCUSDT', '1D', baseMs + 86_400_000, 86000),
      ];

      const idx1 = getOrBuildPeriodBoundaryIndex(arr, 'CRYPTO_UTC');
      const idx2 = getOrBuildPeriodBoundaryIndex(arr, 'CRYPTO_UTC');
      expect(idx1).not.toBeNull();
      expect(idx2).toBe(idx1); // Exact same cached object reference (O(1) hit)

      // Mutate in place (push next week's Monday candle)
      const nextMonMs = baseMs + 7 * 86_400_000;
      arr.push(makeCandle('BTCUSDT', '1D', nextMonMs, 89000));
      const idx3 = getOrBuildPeriodBoundaryIndex(arr, 'CRYPTO_UTC');
      expect(idx3).not.toBe(idx1);
      expect(idx3?.weekBoundaries.length).toBe(2);
      expect(idx3?.latestKeys.weekKey).toBe(getMarketPeriodKeys(nextMonMs, 'CRYPTO_UTC').weekKey);
    });
  });

  describe('All-in-One Period Matrix: Year (YO), Prev H/L, Auto (TV), Alignment & Presets', () => {
    const makeCandle = (
      openTimeMs: number,
      open: number,
      high = open + 50,
      low = open - 50,
    ): CanonicalCandle => ({
      symbol: 'BTCUSDT',
      timeframe: '1D',
      openTimeMs,
      open,
      high,
      low,
      close: open + 10,
      volume: 100,
      isComplete: true,
      source: 'TEST',
      ingestedAt: new Date(openTimeMs).toISOString(),
    });

    it('resolves TradingView Auto Break tier cleanly per timeframe', () => {
      expect(resolveAutoBreakTier('1m')).toBe('day');
      expect(resolveAutoBreakTier('5m')).toBe('day');
      expect(resolveAutoBreakTier('15m')).toBe('day');
      expect(resolveAutoBreakTier('30m')).toBe('week');
      expect(resolveAutoBreakTier('1h')).toBe('week');
      expect(resolveAutoBreakTier('4h')).toBe('week');
      expect(resolveAutoBreakTier('1D')).toBe('month');
      expect(resolveAutoBreakTier('1W')).toBe('year');
      expect(resolveAutoBreakTier('1M')).toBe('year');
    });

    it('resolves period alignment overrides (auto / utc / ny / ist) and sanitizes new period settings', () => {
      expect(resolveEffectivePeriodMarketMode('utc', { symbol: 'XAUUSD', provider: 'EXNESS_API' })).toBe('CRYPTO_UTC');
      expect(resolveEffectivePeriodMarketMode('ny', { symbol: 'BTCUSDT', provider: 'BINANCE' })).toBe('FOREX_NY');
      expect(resolveEffectivePeriodMarketMode('ist', { symbol: 'BTCUSDT', provider: 'BINANCE' })).toBe('INDIA_IST');
      expect(resolveEffectivePeriodMarketMode('auto', { symbol: 'XAUUSD', provider: 'EXNESS_API' })).toBe('FOREX_NY');

      const sanitized = sanitizeChartSettings({
        showYearVertical: true,
        showYearHorizontal: true,
        showPrevDayHighLow: true,
        showPrevWeekHighLow: true,
        showYearBreak: true,
        periodSeparatorAutoMode: true,
        periodSeparatorOpacity: 0.02, // clamped to 0.15
        periodSeparatorAlignment: 'ny',
        yearSeparatorColor: '#ffaa00',
      });
      expect(sanitized.showYearVertical).toBe(true);
      expect(sanitized.showYearHorizontal).toBe(true);
      expect(sanitized.showPrevDayHighLow).toBe(true);
      expect(sanitized.showPrevWeekHighLow).toBe(true);
      expect(sanitized.showYearBreak).toBe(true);
      expect(sanitized.periodSeparatorAutoMode).toBe(true);
      expect(sanitized.periodSeparatorOpacity).toBe(0.15);
      expect(sanitized.periodSeparatorAlignment).toBe('ny');
      expect(sanitized.yearSeparatorColor).toBe('#FFAA00');
    });

    it('renders Year Open (YO) + Previous Period High/Low (PDH/PDL, PYH/PYL) and Year Breaks across year boundary', () => {
      // Dec 28, 2025 -> Jan 5, 2026 (9 daily candles crossing year, month, week, day)
      const baseMs = Date.UTC(2025, 11, 28, 0, 0, 0);
      const dailyCandles: CanonicalCandle[] = [];
      for (let i = 0; i < 9; i++) {
        const t = baseMs + i * 86_400_000;
        const o = 90000 + i * 200;
        dailyCandles.push(makeCandle(t, o, o + 350, o - 250));
      }

      const anchors = extractPeriodAnchorOpens(dailyCandles, 'CRYPTO_UTC');
      // Jan 1, 2026 is index 4 (Dec 28 + 4 days)
      expect(anchors.yearOpen).toBe(90000 + 4 * 200);
      // Prev day is index 7 (Jan 4), high = 91400 + 350 = 91750, low = 91400 - 250 = 91150
      expect(anchors.prevDayHigh).toBe(91750);
      expect(anchors.prevDayLow).toBe(91150);
      // Prev year (2025) max high is index 3 (Dec 31): 90600 + 350 = 90950, min low is index 0 (Dec 28): 90000 - 250 = 89750
      expect(anchors.prevYearHigh).toBe(90950);
      expect(anchors.prevYearLow).toBe(89750);

      const res = buildPeriodSeparators({
        candles: dailyCandles,
        timeframe: '4h',
        plotWidth: 1000,
        plotHeight: 600,
        pricePrecision: 2,
        anchorOpens: anchors,
        showYearVertical: true,
        showYearHorizontal: true,
        showPrevDayHighLow: true,
        showPrevYearHighLow: true,
        showMonthVertical: false,
        showMonthHorizontal: false,
        showWeekVertical: false,
        showWeekHorizontal: false,
        showDayVertical: false,
        showDayHorizontal: false,
        timeToCoordinate: () => 400,
        priceToCoordinate: () => 250,
      });

      expect(res.verticalSeparators.map((v) => v.kind)).toEqual(['year']);
      const kinds = res.openLevels.map((l) => l.kind);
      expect(kinds).toContain('YO');
      expect(kinds).toContain('PYH');
      expect(kinds).toContain('PYL');
      expect(kinds).toContain('PDH');
      expect(kinds).toContain('PDL');
      expect(res.openLevels.find((l) => l.kind === 'PDH')?.price).toBe(91750);
      expect(res.openLevels.find((l) => l.kind === 'PDL')?.price).toBe(91150);

      // Auto (TV) mode on 1W timeframe activates Year Break automatically
      const autoYearBreaks = buildPeriodicBreaks({
        candles: dailyCandles,
        plotWidth: 1000,
        plotHeight: 600,
        timeframe: '1W',
        autoMode: true,
        showDayBreak: false,
        dayBreakColor: '#F23645',
        dayBreakWidth: 1,
        dayBreakStyle: 'dashed',
        showWeekBreak: false,
        weekBreakColor: '#089981',
        weekBreakWidth: 1,
        weekBreakStyle: 'dashed',
        showMonthBreak: false,
        monthBreakColor: '#2962FF',
        monthBreakWidth: 1,
        monthBreakStyle: 'dashed',
        timeToCoordinate: () => 400,
      });
      expect(autoYearBreaks.length).toBe(1);
      expect(autoYearBreaks[0].kind).toBe('year');
    });

    it('strictly hides All History Breaks on same or higher timeframes and shows them only on lower timeframes', () => {
      // Check helper matrix across standard, lowercase, and equivalent custom timeframes
      expect(isPeriodTierAllowedForTimeframe('day', '5s')).toBe(true);
      expect(isPeriodTierAllowedForTimeframe('day', '100T')).toBe(true);
      expect(isPeriodTierAllowedForTimeframe('day', '1m')).toBe(true);
      expect(isPeriodTierAllowedForTimeframe('day', '4h')).toBe(true);
      expect(isPeriodTierAllowedForTimeframe('day', '12h')).toBe(true);
      expect(isPeriodTierAllowedForTimeframe('day', '1D')).toBe(false);
      expect(isPeriodTierAllowedForTimeframe('day', '1d')).toBe(false);
      expect(isPeriodTierAllowedForTimeframe('day', '24h')).toBe(false);
      expect(isPeriodTierAllowedForTimeframe('day', '1440m')).toBe(false);
      expect(isPeriodTierAllowedForTimeframe('day', '2D')).toBe(false);
      expect(isPeriodTierAllowedForTimeframe('day', '1W')).toBe(false);
      expect(isPeriodTierAllowedForTimeframe('day', '1M')).toBe(false);

      expect(isPeriodTierAllowedForTimeframe('week', '1D')).toBe(true);
      expect(isPeriodTierAllowedForTimeframe('week', '3D')).toBe(true);
      expect(isPeriodTierAllowedForTimeframe('week', '1W')).toBe(false);
      expect(isPeriodTierAllowedForTimeframe('week', '1w')).toBe(false);
      expect(isPeriodTierAllowedForTimeframe('week', '7D')).toBe(false);
      expect(isPeriodTierAllowedForTimeframe('week', '168h')).toBe(false);
      expect(isPeriodTierAllowedForTimeframe('week', '2W')).toBe(false);
      expect(isPeriodTierAllowedForTimeframe('week', '1M')).toBe(false);

      expect(isPeriodTierAllowedForTimeframe('month', '1D')).toBe(true);
      expect(isPeriodTierAllowedForTimeframe('month', '1W')).toBe(true);
      expect(isPeriodTierAllowedForTimeframe('month', '2W')).toBe(true);
      expect(isPeriodTierAllowedForTimeframe('month', '1M')).toBe(false);
      expect(isPeriodTierAllowedForTimeframe('month', '3M')).toBe(false);
      expect(isPeriodTierAllowedForTimeframe('month', '30D')).toBe(false);
      expect(isPeriodTierAllowedForTimeframe('month', '12M')).toBe(false);

      // Build 65 daily-spaced candles spanning Oct 1 -> Dec 4, 2026 (crosses days, weeks, and 2 months)
      const baseMs = Date.UTC(2026, 9, 1, 0, 0, 0);
      const spanCandles: CanonicalCandle[] = [];
      for (let i = 0; i < 65; i++) {
        spanCandles.push(makeCandle(baseMs + i * 86_400_000, 70000 + i * 50));
      }

      const commonArgs = {
        candles: spanCandles,
        plotWidth: 1200,
        plotHeight: 600,
        showDayBreak: true,
        dayBreakColor: '#F23645',
        dayBreakWidth: 1,
        dayBreakStyle: 'dashed' as const,
        showWeekBreak: true,
        weekBreakColor: '#089981',
        weekBreakWidth: 1,
        weekBreakStyle: 'dashed' as const,
        showMonthBreak: true,
        monthBreakColor: '#2962FF',
        monthBreakWidth: 1,
        monthBreakStyle: 'dashed' as const,
        timeToCoordinate: (sec: number) => ((sec - baseMs / 1000) / (65 * 86400)) * 1000 + 50,
      };

      // On 4h (< 1D): Day, Week, and Month breaks ALL render
      const on4h = buildPeriodicBreaks({ ...commonArgs, timeframe: '4h' });
      expect(on4h.some((b) => b.kind === 'day')).toBe(true);
      expect(on4h.some((b) => b.kind === 'week')).toBe(true);
      expect(on4h.some((b) => b.kind === 'month')).toBe(true);

      // On 1D (same TF as Day): Day break MUST NOT render; Week & Month breaks DO render
      const on1D = buildPeriodicBreaks({ ...commonArgs, timeframe: '1D' });
      expect(on1D.some((b) => b.kind === 'day')).toBe(false);
      expect(on1D.some((b) => b.kind === 'week')).toBe(true);
      expect(on1D.some((b) => b.kind === 'month')).toBe(true);

      // Equivalent custom timeframes (1d, 24h, 1440m) also hide Day break
      for (const tf of ['1d', '24h', '1440m', '2D']) {
        const res = buildPeriodicBreaks({ ...commonArgs, timeframe: tf });
        expect(res.some((b) => b.kind === 'day')).toBe(false);
        expect(res.some((b) => b.kind === 'week')).toBe(true);
        expect(res.some((b) => b.kind === 'month')).toBe(true);
      }

      // Even if timeframe param is omitted, inferred from candles[0].timeframe ('1D')
      const inferred1D = buildPeriodicBreaks({ ...commonArgs });
      expect(inferred1D.some((b) => b.kind === 'day')).toBe(false);
      expect(inferred1D.some((b) => b.kind === 'week')).toBe(true);

      // On 1W / 1w / 7D / 168h: Day & Week breaks MUST NOT render; Month break DOES render
      for (const tf of ['1W', '1w', '7D', '168h', '2W']) {
        const res = buildPeriodicBreaks({ ...commonArgs, timeframe: tf });
        expect(res.some((b) => b.kind === 'day')).toBe(false);
        expect(res.some((b) => b.kind === 'week')).toBe(false);
        expect(res.some((b) => b.kind === 'month')).toBe(true);
      }

      // On 1M / 3M / 30D: Day, Week, AND Month breaks MUST ALL be hidden
      for (const tf of ['1M', '3M', '30D']) {
        const res = buildPeriodicBreaks({ ...commonArgs, timeframe: tf });
        expect(res).toHaveLength(0);
      }

      // dedupePeriodicBreaksForRender always preserves highest priority tier regardless of input order
      const deduped = dedupePeriodicBreaksForRender(
        [
          { id: 'd1', kind: 'day', x: 200.5, timeMs: 1000, timeSec: 1, color: '#F23645', strokeWidth: 1, dashArray: '4,4' },
          { id: 'm1', kind: 'month', x: 200.5, timeMs: 1000, timeSec: 1, color: '#2962FF', strokeWidth: 1, dashArray: '4,4' },
          { id: 'w1', kind: 'week', x: 200.5, timeMs: 1000, timeSec: 1, color: '#089981', strokeWidth: 1, dashArray: '4,4' },
          { id: 'w2', kind: 'week', x: 400.5, timeMs: 2000, timeSec: 2, color: '#089981', strokeWidth: 1, dashArray: '4,4' },
          { id: 'nan', kind: 'day', x: Number.NaN, timeMs: 3000, timeSec: 3, color: '#F23645', strokeWidth: 1, dashArray: '4,4' },
        ],
        [400.5],
      );
      expect(deduped).toHaveLength(1);
      expect(deduped[0].kind).toBe('month');
    });

    it('RightMarketDock renders clean original Period Separators flyout without Matrix presets/Year/H-L clutter and clears stale autoMode', () => {
      useAppStore.setState({
        activeTimeframe: '15m',
        chartSettings: {
          ...DEFAULT_CHART_SETTINGS,
          periodSeparatorAutoMode: true,
        },
      });

      render(<RightMarketDock />);
      fireEvent.click(screen.getByTestId('chart-layers-dropdown-btn'));
      fireEvent.click(screen.getByTestId('layers-section-periods'));

      // Clean original controls are present
      expect(screen.getByTestId('layer-toggle-period-separators')).toBeTruthy();
      expect(screen.getByTestId('layer-btn-v-month')).toBeTruthy();
      expect(screen.getByTestId('layer-btn-h-month')).toBeTruthy();
      expect(screen.getByTestId('layer-btn-v-week')).toBeTruthy();
      expect(screen.getByTestId('layer-btn-h-week')).toBeTruthy();
      expect(screen.getByTestId('layer-btn-v-day')).toBeTruthy();
      expect(screen.getByTestId('layer-btn-h-day')).toBeTruthy();
      expect(screen.getByTestId('layer-btn-day-break')).toBeTruthy();
      expect(screen.getByTestId('layer-btn-week-break')).toBeTruthy();
      expect(screen.getByTestId('layer-btn-month-break')).toBeTruthy();

      // Removed beta.51 Matrix presets, Year, H/L, Rollover & Opacity clutter must NOT exist
      expect(screen.queryByTestId('layer-period-preset-auto')).toBeNull();
      expect(screen.queryByTestId('layer-period-preset-intraday')).toBeNull();
      expect(screen.queryByTestId('layer-period-preset-swing')).toBeNull();
      expect(screen.queryByTestId('layer-period-preset-off')).toBeNull();
      expect(screen.queryByTestId('layer-btn-hl-year')).toBeNull();
      expect(screen.queryByTestId('layer-btn-year-break')).toBeNull();
      expect(screen.queryByTestId('layer-period-align-ny')).toBeNull();
      expect(screen.queryByTestId('layer-period-opacity-slider')).toBeNull();

      // Clicking Day Break turns it ON and clears stale periodSeparatorAutoMode
      act(() => {
        fireEvent.click(screen.getByTestId('layer-btn-day-break'));
      });
      const s = useAppStore.getState().chartSettings;
      expect(s.showDayBreak).toBe(true);
      expect(s.periodSeparatorAutoMode).toBe(false);
    });
  });
});
