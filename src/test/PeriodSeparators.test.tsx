import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_CHART_SETTINGS,
  buildPeriodSeparators,
  buildPeriodicBreaks,
  extractPeriodAnchorOpens,
  formatPriceLevel,
  getUtcPeriodKeys,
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

  it('renders Day Open (DO) on Daily timeframe and supports separate MO, WO, DO toggles', () => {
    const baseMs = Date.UTC(2026, 9, 1, 0, 0, 0);
    const candles: CanonicalCandle[] = [];
    for (let i = 0; i < 60; i++) {
      const openTimeMs = baseMs + i * 86_400_000;
      candles.push({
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

    // By default, on 1D with all toggles ON, all 3 tiers render
    const resAll = buildPeriodSeparators({
      candles,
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

    expect(resAll.verticalSeparators.length).toBe(3);
    expect(resAll.openLevels.length).toBe(3);
    expect(resAll.openLevels.some((l) => l.kind === 'DO')).toBe(true);
    expect(resAll.openLevels.some((l) => l.kind === 'WO')).toBe(true);
    expect(resAll.openLevels.some((l) => l.kind === 'MO')).toBe(true);

    // Turn off Month Open (MO)
    const resNoMonth = buildPeriodSeparators({
      candles,
      timeframe: '1D',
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

    // Turn off Day Open (DO)
    const resNoDay = buildPeriodSeparators({
      candles,
      timeframe: '1D',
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

  it('supports independent V (vertical) and H (horizontal) toggling', () => {
    const baseMs = Date.UTC(2026, 9, 1, 0, 0, 0);
    const candles: CanonicalCandle[] = [];
    for (let i = 0; i < 30; i++) {
      candles.push({
        symbol: 'BTCUSDT',
        timeframe: '1D',
        openTimeMs: baseMs + i * 86_400_000,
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
      timeframe: '1D',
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
      timeframe: '1D',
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
});
