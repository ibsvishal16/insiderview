import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart2,
  Check,
  ChevronRight,
  Code2,
  Layers,
  Pencil,
  Search,
  Settings,
  Star,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type { IndicatorTypeId, PythonScriptDefinition } from '../../types/market';

export type IndicatorCategoryPill =
  | 'all'
  | 'favorites'
  | 'indicators'
  | 'profiles'
  | 'delta_profiles'
  | 'vwap'
  | 'my_indicators'
  | 'my_strategies';

export type IndicatorSubTab = 'all' | 'overlays' | 'oscillators';

const OSCILLATOR_SCRIPT_IDS = new Set<string>([
  'rsi',
  'macd',
  'atr',
  'adx',
  'stoch',
  'stoch_rsi',
  'ttm_squeeze',
  'mfi',
  'obv',
  'cci',
  'williams_r',
  'rvol',
  'cmf',
  'ad_line',
  'ao',
  'roc',
  'bbw',
  'bb_pct_b',
  'volume',
  'cvd',
  'cftc_cot_report',
]);

interface ScriptItem {
  id: string;
  name: string;
  category: 'indicators' | 'profiles' | 'delta_profiles' | 'vwap';
  alsoInIndicators?: boolean;
  alsoInDeltaProfiles?: boolean;
  indicatorTypeId?: IndicatorTypeId;
  isAction?:
    | 'frvp'
    | 'vrvp'
    | 'svp'
    | 'pvp'
    | 'avp'
    | 'vdp'
    | 'tpo'
    | 'vdt_profile'
    | 'frvdt'
    | 'liquidity_radar'
    | 'fifty_two_week_hl'
    | 'cpr_pivots'
    | 'prev_hlc'
    | 'orb'
    | 'bos_choch'
    | 'fvg'
    | 'ob_eqhl'
    | 'auto_sr'
    | 'auto_fib'
    | 'candle_patterns'
    | 'linreg_channel'
    | 'zigzag'
    | 'avwap'
    | 'volume_bubbles'
    | 'hvn_profile'
    | 'imbalance_levels'
    | 'heavy_absorption'
    | 'htf_candles'
    | 'economic_news'
    | 'cot_report'
    | 'sweep_divergence_markers'
    | 'compare_symbol_overlay';
  description?: string;
}

const ALL_SCRIPTS: ScriptItem[] = [
  // DELTA PROFILES (Dedicated Delta Profile & Orderflow Delta Panel)
  {
    id: 'delta_profile',
    name: 'Delta Profile (Z-Score, Imbalance & Absorption)',
    category: 'delta_profiles',
    alsoInIndicators: true,
    isAction: 'vdp',
    description:
      'Quantitative Delta Profile with Z-Score/MAD climax detection, 300% diagonal & stacked imbalances, passive absorption, Δ-VA 70%, entropy & centroids',
  },
  // VOLUME PROFILES (Volume & Market Profiles)
  {
    id: 'liquidity_radar',
    name: 'Liquidity Radar (Spoof-Aware DOM & Whale Rails)',
    category: 'profiles',
    alsoInIndicators: true,
    alsoInDeltaProfiles: true,
    isAction: 'liquidity_radar',
    description:
      'Ultra-clean institutional liquidity radar: Right-edge Ghost-Shadow DOM, top Whale-Only Laser Rails with age timers, real Spoof Pull alerts (⚡ PULLED) cross-checked vs executed tape volume, and Iceberg absorption badges (❄ ICEBERG)',
  },
  {
    id: 'vdt_triple_profile',
    name: 'V·D·T Triple Profile (Volume · Delta · Time)',
    category: 'profiles',
    alsoInDeltaProfiles: true,
    isAction: 'vdt_profile',
    description:
      'Synchronized 3-column Volume, Net Delta & Time (TPO) profile with Visible, Session & Periodic (15m–3M) modes, Auto Triple-Confluence Zones & dashed POC',
  },
  {
    id: 'fixed_range_vdt',
    name: 'Fixed Range V·D·T Profile (Drag on Chart)',
    category: 'profiles',
    alsoInDeltaProfiles: true,
    isAction: 'frvdt',
    description:
      'Drag across any chart range to plot synchronized Volume · Delta · Time columns, Triple-Confluence Zones, dashed POC & Context tag',
  },
  {
    id: 'market_profile_tpo',
    name: 'Market Profile (TPO Profile)',
    category: 'profiles',
    isAction: 'tpo',
    description: '30-min TPO letters (A-Z), Value Area 70%, Initial Balance & POC',
  },
  {
    id: 'visible_range_vp',
    name: 'Visible range volume profile',
    category: 'profiles',
    isAction: 'vrvp',
    description: 'Volume profile calculated across the visible viewport candles',
  },
  {
    id: 'fixed_range_vp',
    name: 'Fixed range volume profile',
    category: 'profiles',
    isAction: 'frvp',
    description: 'Unified two-point range profile with 1-click Volume & Delta mode switching',
  },
  {
    id: 'anchored_volume_profile',
    name: 'Anchored volume profile',
    category: 'profiles',
    isAction: 'avp',
    description: 'Unified single-point anchored profile forward in time with Volume & Delta modes',
  },
  {
    id: 'periodic_volume_profile',
    name: 'Periodic volume profile',
    category: 'profiles',
    isAction: 'pvp',
    description:
      'Advanced multi-period volume profile (15m–3M, custom multiplier, NY/IST/UTC alignment, HVN/LVN, nPOC & dPOC)',
  },
  {
    id: 'session_volume_profile',
    name: 'Session volume profile',
    category: 'profiles',
    isAction: 'svp',
    description: 'Automatic daily session volume profile with Value Area & POC',
  },

  // INDICATORS (Clean Real-Trading Technical & Orderflow Indicators)
  {
    id: 'sma',
    name: 'Simple Moving Average (SMA)',
    category: 'indicators',
    indicatorTypeId: 'sma',
    description: 'Arithmetic moving average calculating average price over a period',
  },
  {
    id: 'ema',
    name: 'Exponential Moving Average (EMA)',
    category: 'indicators',
    indicatorTypeId: 'ema',
    description: 'Weighted moving average giving higher priority to recent price data',
  },
  {
    id: 'bb',
    name: 'Bollinger Bands (BB)',
    category: 'indicators',
    indicatorTypeId: 'bb',
    description: 'Volatility bands placed above and below a moving average',
  },
  {
    id: 'vwap',
    name: 'Session VWAP (UTC / Exchange / IST)',
    category: 'vwap',
    alsoInIndicators: true,
    indicatorTypeId: 'vwap',
    description: 'Volume-Weighted Average Price resetting at UTC, Exchange, or NSE 09:15 IST session open',
  },
  {
    id: 'anchored_vwap',
    name: 'Anchored VWAP (±1σ/2σ/3σ Bands)',
    category: 'vwap',
    alsoInIndicators: true,
    isAction: 'avwap',
    description: 'Click any candle to anchor cumulative VWAP with dynamic standard-deviation bands forward',
  },
  {
    id: 'rsi',
    name: 'Relative Strength Index (RSI)',
    category: 'indicators',
    indicatorTypeId: 'rsi',
    description: 'Momentum oscillator measuring the speed and change of price moves',
  },
  {
    id: 'macd',
    name: 'MACD (Moving Average Convergence Divergence)',
    category: 'indicators',
    indicatorTypeId: 'macd',
    description: 'Trend-following momentum oscillator with MACD line, signal line, and histogram',
  },
  {
    id: 'atr',
    name: 'Average True Range (ATR)',
    category: 'indicators',
    indicatorTypeId: 'atr',
    description: 'Market volatility indicator measuring price range fluctuations with Wilder smoothing',
  },
  {
    id: 'supertrend',
    name: 'Supertrend',
    category: 'indicators',
    indicatorTypeId: 'supertrend',
    description: 'Dynamic volatility trailing stop indicator based on ATR and median price',
  },
  {
    id: 'volume',
    name: 'Volume Histogram',
    category: 'indicators',
    indicatorTypeId: 'volume',
    description: 'Trading volume bars rendered beneath candles with 20-period MA',
  },
  {
    id: 'cvd',
    name: 'Cumulative Volume Delta (CVD with Auto-Divergence)',
    category: 'indicators',
    alsoInDeltaProfiles: true,
    indicatorTypeId: 'cvd',
    description: 'Cumulative aggressor delta tracking divergence against price highs/lows',
  },
  {
    id: 'institutional_volume_bubbles',
    name: 'Big Trade Bubbles',
    category: 'indicators',
    alsoInDeltaProfiles: true,
    isAction: 'volume_bubbles',
    description:
      'Institutional Big Trade Bubbles (Day/Swing/Scalp) with USD notional, Time-of-Day P95/P99 seasonality, Live Absorption & Trapped halos, Untested ATR rays & Buyers vs Sellers breakdown',
  },
  {
    id: 'hvn_profile',
    name: 'HVN Profile (Orderflow Zones)',
    category: 'indicators',
    alsoInIndicators: true,
    alsoInDeltaProfiles: true,
    isAction: 'hvn_profile',
    description:
      'ATAS-style High Volume Node horizontal zones with Volume | % split fill bars that automatically extend right until broken/mitigated',
  },
  {
    id: 'imbalance_levels',
    name: 'Imbalance Levels (Stacked Rays)',
    category: 'indicators',
    alsoInIndicators: true,
    alsoInDeltaProfiles: true,
    isAction: 'imbalance_levels',
    description:
      'ATAS-style untested Stacked Buy/Sell Imbalance horizontal rays (e.g. 5x | 29, 8x | 27) extending right as precision targets until mitigated',
  },
  {
    id: 'heavy_absorption',
    name: 'Heavy Absorption (Wick Circles)',
    category: 'indicators',
    alsoInIndicators: true,
    alsoInDeltaProfiles: true,
    isAction: 'heavy_absorption',
    description:
      'ATAS-style glowing wick-anchored absorption circles showing absorbed volume where passive limit orders trap aggressive market flow (with HVN confluence ring)',
  },
  {
    id: 'atas_sweep_divergence',
    name: 'Delta Divergence Markers (On-Chart)',
    category: 'indicators',
    alsoInIndicators: true,
    alsoInDeltaProfiles: true,
    isAction: 'sweep_divergence_markers',
    description: 'Plots Swing Delta Divergences (DIV ↑ / DIV ↓) directly on the price chart for intraday & swing reversals',
  },
  {
    id: 'htf_candles_overlay',
    name: 'HTF Candles Overlay (Multi-Timeframe)',
    category: 'indicators',
    isAction: 'htf_candles',
    description:
      'Live Higher-Timeframe candles (15m / 1H / 4H / 1D / 1W / 1M) on the right chart margin with countdown timer & hover H/O/L guides',
  },
  {
    id: 'economic_news_markers',
    name: 'Economic News & Event Markers (CPI / NFP / FOMC / RBI)',
    category: 'indicators',
    isAction: 'economic_news',
    description:
      'High-impact macro news markers on the chart timeline with hover details, symbol-aware currency filters & upcoming event countdown',
  },
  {
    id: 'cftc_cot_report',
    name: 'CFTC COT Report (Institutional Positioning & COT Index)',
    category: 'indicators',
    isAction: 'cot_report',
    description:
      'Official CFTC Commitments of Traders lower sub-pane (Legacy Specs/Commercials & TFF/Disaggregated Hedge Funds, Net Contracts & 0–100% COT Index)',
  },
  {
    id: 'compare_symbol_overlay',
    name: 'Compare Symbol Overlay (Benchmark Curve)',
    category: 'indicators',
    alsoInIndicators: true,
    isAction: 'compare_symbol_overlay',
    description: 'Overlays a benchmark symbol (NIFTY, BTCUSDT, EURUSD, Gold) on the price chart in Rebased or % Change mode',
  },
  {
    id: 'fifty_two_week_hl',
    name: '52-Week High / Low (52W H/L Levels)',
    category: 'indicators',
    alsoInIndicators: true,
    isAction: 'fifty_two_week_hl',
    description:
      'Marks rolling 52-Week High, Low & optional 50% Midpoint across all timeframes with double-click movable settings, line style customization, exact coordinates & timeframe visibility rules',
  },
  {
    id: 'cpr_pivots',
    name: 'CPR & Pivot Points (Standard / Camarilla / Fib)',
    category: 'indicators',
    alsoInIndicators: true,
    isAction: 'cpr_pivots',
    description:
      'Central Pivot Range (TC / PP / BC) with Standard, Camarilla & Fibonacci R1–R4 / S1–S4 levels, Virgin CPR & Narrow CPR detection',
  },
  {
    id: 'prev_hlc',
    name: 'Previous Day / Week / Month H/L (PDH / PDL / PWH / PWL)',
    category: 'indicators',
    alsoInIndicators: true,
    isAction: 'prev_hlc',
    description:
      'Auto-marks Previous Day High/Low/Close (PDH/PDL/PDC), Previous Week (PWH/PWL) & Previous Month (PMH/PML) with 1D history hydration & custom coordinates',
  },
  {
    id: 'orb',
    name: 'Opening Range Breakout (ORB — 5m / 15m / 30m / 1h)',
    category: 'indicators',
    alsoInIndicators: true,
    isAction: 'orb',
    description:
      'Marks Session Opening Range High/Low (ORH/ORL), shaded ORB box, 50% Midpoint & ±1R/±2R breakout targets for NSE, Forex & Crypto',
  },
  {
    id: 'bos_choch',
    name: 'Market Structure (BOS & CHoCH)',
    category: 'indicators',
    alsoInIndicators: true,
    isAction: 'bos_choch',
    description:
      'Auto Break of Structure (BOS), Change of Character (CHoCH) & HH / HL / LH / LL swing pivot labels with wick or close confirmation',
  },
  {
    id: 'fvg',
    name: 'Fair Value Gaps (FVG)',
    category: 'indicators',
    alsoInIndicators: true,
    isAction: 'fvg',
    description:
      'Bullish & Bearish 3-candle institutional imbalance boxes with ATR filter, 50% Consequent Encroachment midline & automatic mitigation tracking',
  },
  {
    id: 'ob_eqhl',
    name: 'Order Blocks & Equal Highs/Lows (OB + EQH/EQL)',
    category: 'indicators',
    alsoInIndicators: true,
    isAction: 'ob_eqhl',
    description:
      'BOS/CHoCH-anchored institutional Order Blocks plus Equal Highs (EQH) / Equal Lows (EQL) liquidity rails & live sweep detection',
  },
  {
    id: 'auto_sr',
    name: 'Auto Support & Resistance (Multi-Touch S/R Zones)',
    category: 'indicators',
    alsoInIndicators: true,
    isAction: 'auto_sr',
    description:
      'Algorithmic multi-touch pivot clustering into major Support, Resistance & S/R Flip zones with touch counts & custom coordinates',
  },
  {
    id: 'ema_ribbon',
    name: 'Multi-EMA Ribbon (9 / 20 / 50 / 200 EMA)',
    category: 'indicators',
    indicatorTypeId: 'ema_ribbon',
    description: 'Plots 4 customizable Exponential Moving Averages (9, 20, 50, 200) together on one clean overlay',
  },
  {
    id: 'ichimoku',
    name: 'Ichimoku Cloud (Ichimoku Kinko Hyo)',
    category: 'indicators',
    indicatorTypeId: 'ichimoku',
    description: 'Full 5-line Ichimoku system: Tenkan-sen, Kijun-sen, forward-shifted Senkou Span A/B & Chikou Span',
  },
  {
    id: 'psar',
    name: 'Parabolic SAR (PSAR)',
    category: 'indicators',
    indicatorTypeId: 'psar',
    description: 'Wilder Parabolic Stop-And-Reverse trailing stop indicator',
  },
  {
    id: 'adx',
    name: 'ADX + DI (Average Directional Index)',
    category: 'indicators',
    indicatorTypeId: 'adx',
    description: 'Trend-strength oscillator plotting ADX, +DI and -DI with 25 trend threshold guide',
  },
  {
    id: 'stoch',
    name: 'Stochastic Oscillator (%K / %D)',
    category: 'indicators',
    indicatorTypeId: 'stoch',
    description: 'Momentum oscillator comparing close to N-bar High–Low range with 80/20 overbought/oversold guides',
  },
  {
    id: 'stoch_rsi',
    name: 'Stochastic RSI (Stoch RSI)',
    category: 'indicators',
    indicatorTypeId: 'stoch_rsi',
    description: 'Applies Stochastic formula to Wilder RSI for fast momentum reversal detection',
  },
  // Tier 3 Pro Technical Overlays & Oscillators
  {
    id: 'keltner',
    name: 'Keltner Channels (KC)',
    category: 'indicators',
    indicatorTypeId: 'keltner',
    description: 'EMA/SMA basis with ATR volatility channel envelopes & shaded band fill',
  },
  {
    id: 'donchian',
    name: 'Donchian Channels (DC)',
    category: 'indicators',
    indicatorTypeId: 'donchian',
    description: 'N-bar Highest High, Lowest Low & Midline breakout channel with shaded fill',
  },
  {
    id: 'chandelier',
    name: 'Chandelier Exit (CE)',
    category: 'indicators',
    indicatorTypeId: 'chandelier',
    description: 'ATR-based volatility trailing stop for Long & Short trend exits',
  },
  {
    id: 'hma',
    name: 'Hull Moving Average (HMA)',
    category: 'indicators',
    indicatorTypeId: 'hma',
    description: 'Ultra-low-lag weighted moving average for responsive trend detection',
  },
  {
    id: 'wma',
    name: 'Weighted Moving Average (WMA)',
    category: 'indicators',
    indicatorTypeId: 'wma',
    description: 'Linearly weighted moving average emphasizing recent closing prices',
  },
  {
    id: 'dema',
    name: 'Double Exponential Moving Average (DEMA)',
    category: 'indicators',
    indicatorTypeId: 'dema',
    description: 'Double-smoothed EMA (2·EMA − EMA(EMA)) reducing moving-average lag',
  },
  {
    id: 'ttm_squeeze',
    name: 'TTM Squeeze (Momentum + Compression Dots)',
    category: 'indicators',
    indicatorTypeId: 'ttm_squeeze',
    description: 'Bollinger-inside-Keltner volatility squeeze dots with Linear Regression momentum histogram',
  },
  {
    id: 'mfi',
    name: 'Money Flow Index (MFI)',
    category: 'indicators',
    indicatorTypeId: 'mfi',
    description: 'Volume-weighted RSI oscillator (0–100) with 80/20 overbought/oversold guides',
  },
  {
    id: 'obv',
    name: 'On-Balance Volume (OBV)',
    category: 'indicators',
    indicatorTypeId: 'obv',
    description: 'Cumulative volume flow indicator with customizable Signal SMA',
  },
  {
    id: 'cci',
    name: 'Commodity Channel Index (CCI)',
    category: 'indicators',
    indicatorTypeId: 'cci',
    description: 'Mean-deviation cyclical oscillator with +100 / 0 / -100 reference bands',
  },
  {
    id: 'williams_r',
    name: 'Williams %R (%R)',
    category: 'indicators',
    indicatorTypeId: 'williams_r',
    description: 'Fast momentum oscillator (-100 to 0) with -20 / -80 overbought/oversold guides',
  },
  // Tier 4 High-Impact Overlays & Oscillators
  {
    id: 'auto_fib',
    name: 'Auto Fibonacci Retracement (Golden Pocket + Extensions)',
    category: 'indicators',
    alsoInIndicators: true,
    isAction: 'auto_fib',
    description:
      'Auto-anchors swing High–Low with 0.236 / 0.382 / 0.5 / 0.618 Golden Pocket / 0.786 retracements & 1.272 / 1.618 extensions',
  },
  {
    id: 'candle_patterns',
    name: 'Candlestick Pattern Recognition (Engulfing / Pin Bar / Stars)',
    category: 'indicators',
    alsoInIndicators: true,
    isAction: 'candle_patterns',
    description:
      'Auto-tags Bull/Bear Engulfing, Hammer, Shooting Star, Morning/Evening Star, Inside Bar & Doji directly on candles',
  },
  {
    id: 'linreg_channel',
    name: 'Linear Regression Channel (±1σ / ±2σ + R²)',
    category: 'indicators',
    alsoInIndicators: true,
    isAction: 'linreg_channel',
    description:
      'Best-fit OLS regression trend channel with parallel ±1σ/±2σ rails, shaded band & live Pearson R² correlation readout',
  },
  {
    id: 'zigzag',
    name: 'ZigZag Swing Structure (% Move & Pivot Price)',
    category: 'indicators',
    alsoInIndicators: true,
    isAction: 'zigzag',
    description:
      'Clean swing-to-swing structure legs in % Deviation or ATR mode with leg % change, points delta & pivot price tags',
  },
  {
    id: 'rvol',
    name: 'Relative Volume (RVOL — Time-of-Day Surge)',
    category: 'indicators',
    indicatorTypeId: 'rvol',
    description: 'Compares bar volume against same time-of-day historical average with 2.0x breakout spike highlights',
  },
  {
    id: 'cmf',
    name: 'Chaikin Money Flow (CMF)',
    category: 'indicators',
    indicatorTypeId: 'cmf',
    description: 'Volume-weighted institutional buying/selling pressure oscillator (-1 to +1)',
  },
  {
    id: 'ad_line',
    name: 'Accumulation / Distribution (A/D Line)',
    category: 'indicators',
    indicatorTypeId: 'ad_line',
    description: 'Cumulative Money Flow Volume with customizable Signal SMA',
  },
  {
    id: 'ao',
    name: 'Awesome Oscillator (AO)',
    category: 'indicators',
    indicatorTypeId: 'ao',
    description: 'Bill Williams 5/34 HL2 SMA momentum histogram around zero line',
  },
  {
    id: 'roc',
    name: 'Rate of Change (ROC %)',
    category: 'indicators',
    indicatorTypeId: 'roc',
    description: 'Percentage price velocity momentum oscillator around zero line',
  },
  {
    id: 'bbw',
    name: 'Bollinger Band Width (BBW %)',
    category: 'indicators',
    indicatorTypeId: 'bbw',
    description: 'Normalized percentage width of Bollinger Bands for volatility squeeze & expansion tracking',
  },
  {
    id: 'bb_pct_b',
    name: 'Bollinger %B (%B)',
    category: 'indicators',
    indicatorTypeId: 'bb_pct_b',
    description: 'Price position inside Bollinger Bands (0 = Lower Band, 0.5 = Basis, 1 = Upper Band)',
  },
];

interface SidebarCategoryTab {
  id: IndicatorCategoryPill;
  label: string;
  section: 'top' | 'built_in' | 'personal';
  icon: React.ComponentType<{ size?: number; className?: string; fill?: string; stroke?: string; strokeWidth?: number }>;
}

const CATEGORY_TABS: SidebarCategoryTab[] = [
  { id: 'all', label: 'All Indicators', section: 'top', icon: BarChart2 },
  { id: 'favorites', label: 'Favorites', section: 'top', icon: Star },
  { id: 'indicators', label: 'Indicators', section: 'built_in', icon: BarChart2 },
  { id: 'profiles', label: 'Volume Profile', section: 'built_in', icon: Layers },
  { id: 'delta_profiles', label: 'Delta Profile', section: 'built_in', icon: Activity },
  { id: 'vwap', label: 'VWAP', section: 'built_in', icon: TrendingUp },
  { id: 'my_indicators', label: 'My Indicator', section: 'personal', icon: Code2 },
  { id: 'my_strategies', label: 'My Strategy', section: 'personal', icon: TrendingUp },
];

export const IndicatorsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isIndicatorsModalOpen);
  const setIndicatorsModalOpen = useAppStore((s) => s.setIndicatorsModalOpen);
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';
  const isMidnight = appTheme === 'midnight';
  const isNebula = appTheme === 'nebula';

  const indicators = useAppStore((s) => s.indicators);
  const addIndicator = useAppStore((s) => s.addIndicator);
  const toggleVolumeProfile = useAppStore((s) => s.toggleVolumeProfile);
  const volumeProfileSettings = useAppStore((s) => s.volumeProfileSettings);
  const svpSettings = useAppStore((s) => s.svpSettings);
  const pvpSettings = useAppStore((s) => s.pvpSettings);
  const volumeBubbleSettings = useAppStore((s) => s.volumeBubbleSettings);
  const vdpSettings = useAppStore((s) => s.vdpSettings);
  const toggleSVP = useAppStore((s) => s.toggleSVP);
  const togglePVP = useAppStore((s) => s.togglePVP);
  const toggleVolumeBubbles = useAppStore((s) => s.toggleVolumeBubbles);
  const setVolumeBubbleSettingsModalOpen = useAppStore((s) => s.setVolumeBubbleSettingsModalOpen);
  const toggleVDP = useAppStore((s) => s.toggleVDP);
  const isMarketProfileActive = useAppStore((s) => s.isMarketProfileActive);
  const toggleMarketProfile = useAppStore((s) => s.toggleMarketProfile);
  const vdtProfileSettings = useAppStore((s) => s.vdtProfileSettings);
  const toggleVdtProfile = useAppStore((s) => s.toggleVdtProfile);
  const openVdtProfileSettingsModal = useAppStore((s) => s.openVdtProfileSettingsModal);
  const liquidityRadarSettings = useAppStore((s) => s.liquidityRadarSettings);
  const toggleLiquidityRadar = useAppStore((s) => s.toggleLiquidityRadar);
  const openLiquidityRadarSettingsModal = useAppStore((s) => s.openLiquidityRadarSettingsModal);
  const fiftyTwoWeekSettings = useAppStore((s) => s.fiftyTwoWeekSettings);
  const toggleFiftyTwoWeek = useAppStore((s) => s.toggleFiftyTwoWeek);
  const openFiftyTwoWeekSettingsModal = useAppStore((s) => s.openFiftyTwoWeekSettingsModal);
  const cprPivotsSettings = useAppStore((s) => s.cprPivotsSettings);
  const toggleCprPivots = useAppStore((s) => s.toggleCprPivots);
  const prevHighLowSettings = useAppStore((s) => s.prevHighLowSettings);
  const togglePrevHighLow = useAppStore((s) => s.togglePrevHighLow);
  const orbSettings = useAppStore((s) => s.orbSettings);
  const toggleOrb = useAppStore((s) => s.toggleOrb);
  const openTier1LevelsSettingsModal = useAppStore((s) => s.openTier1LevelsSettingsModal);
  const bosChochSettings = useAppStore((s) => s.bosChochSettings);
  const toggleBosChoch = useAppStore((s) => s.toggleBosChoch);
  const fvgSettings = useAppStore((s) => s.fvgSettings);
  const toggleFvg = useAppStore((s) => s.toggleFvg);
  const obEqhlSettings = useAppStore((s) => s.obEqhlSettings);
  const toggleObEqhl = useAppStore((s) => s.toggleObEqhl);
  const autoSrSettings = useAppStore((s) => s.autoSrSettings);
  const toggleAutoSr = useAppStore((s) => s.toggleAutoSr);
  const openTier2SmcSettingsModal = useAppStore((s) => s.openTier2SmcSettingsModal);
  const autoFibSettings = useAppStore((s) => s.autoFibSettings);
  const toggleAutoFib = useAppStore((s) => s.toggleAutoFib);
  const candlePatternsSettings = useAppStore((s) => s.candlePatternsSettings);
  const toggleCandlePatterns = useAppStore((s) => s.toggleCandlePatterns);
  const linRegChannelSettings = useAppStore((s) => s.linRegChannelSettings);
  const toggleLinRegChannel = useAppStore((s) => s.toggleLinRegChannel);
  const zigZagSettings = useAppStore((s) => s.zigZagSettings);
  const toggleZigZag = useAppStore((s) => s.toggleZigZag);
  const openTier4OverlaySettingsModal = useAppStore((s) => s.openTier4OverlaySettingsModal);
  const setActiveDrawingTool = useAppStore((s) => s.setActiveDrawingTool);
  const openMarketProfileSettingsModal = useAppStore((s) => s.openMarketProfileSettingsModal);
  const openFRVPSettingsModal = useAppStore((s) => s.openFRVPSettingsModal);
  const openDeltaProfileSettingsModal = useAppStore((s) => s.openDeltaProfileSettingsModal);
  const openIndicatorSettingsModal = useAppStore((s) => s.openIndicatorSettingsModal);
  const setPythonStudioOpen = useAppStore((s) => s.setPythonStudioOpen);
  const openPythonStudioWithDraft = useAppStore((s) => s.openPythonStudioWithDraft);
  const customScripts = useAppStore((s) => s.customScripts);
  const removeCustomScript = useAppStore((s) => s.removeCustomScript);
  const activePythonOverlays = useAppStore((s) => s.activePythonOverlays);
  const setActivePythonOverlay = useAppStore((s) => s.setActivePythonOverlay);
  const removeActivePythonOverlay = useAppStore((s) => s.removeActivePythonOverlay);

  const favoriteIndicators = useAppStore((s) => s.favoriteIndicators);
  const toggleFavoriteIndicator = useAppStore((s) => s.toggleFavoriteIndicator);
  const orderflowMarkersSettings = useAppStore((s) => s.orderflowMarkersSettings);
  const updateOrderflowMarkersSettings = useAppStore((s) => s.updateOrderflowMarkersSettings);
  const compareOverlayConfig = useAppStore((s) => s.compareOverlayConfig);
  const updateCompareOverlayConfig = useAppStore((s) => s.updateCompareOverlayConfig);
  const setCompareModalOpen = useAppStore((s) => s.setCompareModalOpen);
  const setOrderflowMarkersSettingsModalOpen = useAppStore(
    (s) => s.setOrderflowMarkersSettingsModalOpen,
  );
  const drawings = useAppStore((s) => s.drawings);
  const setSelectedDrawingId = useAppStore((s) => s.setSelectedDrawingId);
  const chartSettings = useAppStore((s) => s.chartSettings);
  const updateChartSettings = useAppStore((s) => s.updateChartSettings);

  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<IndicatorCategoryPill>('all');
  const [activeSubTab, setActiveSubTab] = useState<IndicatorSubTab>('all');
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const modalFontFamily =
    "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, Ubuntu, sans-serif";

  const themeColors = {
    cardBg: isNebula ? '#0D132B' : isMidnight ? '#101520' : isDark ? '#191E2B' : '#FFFFFF',
    sidebarBg: isNebula ? '#090D1F' : isMidnight ? '#101520' : isDark ? '#191E2B' : '#FFFFFF',
    border: isNebula ? '#1B2342' : isMidnight ? '#171D2B' : isDark ? '#232938' : '#EBEBEB',
    headingText: isNebula ? '#F0F4FF' : isMidnight ? '#F0F3FA' : isDark ? '#F0F3FA' : '#0F0F0F',
    text: isNebula ? '#CCD5EC' : isMidnight ? '#D1D4DC' : isDark ? '#D1D4DC' : '#131722',
    subText: isNebula ? '#7C89AC' : isMidnight ? '#787B86' : isDark ? '#787B86' : '#787B86',
    inputBg: isNebula ? '#060917' : isMidnight ? '#080B11' : isDark ? '#11151F' : '#FFFFFF',
    inputBorder: isNebula ? '#28335C' : isMidnight ? '#242D40' : isDark ? '#2C3345' : '#EBEBEB',
    inputText: isNebula ? '#F0F4FF' : isMidnight ? '#F0F3FA' : isDark ? '#F0F3FA' : '#131722',
    tabActiveBg: isNebula ? '#182040' : isMidnight ? '#192030' : isDark ? '#232938' : '#F0F0F0',
    tabActiveText: isNebula ? '#FFFFFF' : isMidnight ? '#FFFFFF' : isDark ? '#FFFFFF' : '#0F0F0F',
    tabHoverBg: isNebula ? '#131A36' : isMidnight ? '#151B29' : isDark ? '#202634' : '#F5F5F5',
    rowHoverBg: isNebula ? 'rgba(124, 92, 255, 0.14)' : isDark ? 'rgba(255, 255, 255, 0.05)' : '#F2F5FA',
    headerBg: isNebula ? '#0D132B' : isMidnight ? '#101520' : isDark ? '#191E2B' : '#FFFFFF',
  };

  useEffect(() => {
    if (isOpen) {
      setPos(null);
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 50);
    } else {
      setSearchQuery('');
    }
  }, [isOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!useAppStore.getState().isIndicatorsModalOpen) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        setIndicatorsModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setIndicatorsModalOpen]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      const maxW = typeof window !== 'undefined' ? window.innerWidth : 1200;
      const maxH = typeof window !== 'undefined' ? window.innerHeight : 800;
      const cardHeight = cardRef.current ? cardRef.current.offsetHeight : 540;
      const cardWidth = cardRef.current ? cardRef.current.offsetWidth : 660;
      const maxX = Math.max(10, maxW - cardWidth - 16);
      const maxY = Math.max(10, maxH - cardHeight - 16);
      setPos({
        x: Math.max(10, Math.min(maxX, dragRef.current.origX + dx)),
        y: Math.max(10, Math.min(maxY, dragRef.current.origY + dy)),
      });
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const myIndicatorScripts = useMemo(
    () => customScripts.filter((s) => s.mode !== 'backtest'),
    [customScripts],
  );
  const myStrategyScripts = useMemo(
    () => customScripts.filter((s) => s.mode === 'backtest'),
    [customScripts],
  );

  const filteredCustomScripts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (activeCategory === 'my_indicators') {
      return q
        ? myIndicatorScripts.filter((s) => s.name.toLowerCase().includes(q))
        : myIndicatorScripts;
    }
    if (activeCategory === 'my_strategies') {
      return q
        ? myStrategyScripts.filter((s) => s.name.toLowerCase().includes(q))
        : myStrategyScripts;
    }
    if (q) {
      return customScripts.filter((s) => s.name.toLowerCase().includes(q));
    }
    return [];
  }, [activeCategory, customScripts, myIndicatorScripts, myStrategyScripts, searchQuery]);

  const filteredItems = useMemo(() => {
    if (activeCategory === 'my_indicators' || activeCategory === 'my_strategies') {
      return [];
    }
    const q = searchQuery.trim().toLowerCase();
    let base: ScriptItem[];
    if (q) {
      base = ALL_SCRIPTS.filter(
        (item) =>
          item.name.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q) ||
          (item.description && item.description.toLowerCase().includes(q)),
      );
    } else if (activeCategory === 'all') {
      base = [...ALL_SCRIPTS];
    } else if (activeCategory === 'favorites') {
      base = ALL_SCRIPTS.filter((item) => favoriteIndicators.includes(item.id));
    } else if (activeCategory === 'indicators') {
      base = ALL_SCRIPTS.filter((item) => item.category === 'indicators' || item.alsoInIndicators);
    } else if (activeCategory === 'delta_profiles') {
      base = ALL_SCRIPTS.filter((item) => item.category === 'delta_profiles' || item.alsoInDeltaProfiles);
    } else {
      base = ALL_SCRIPTS.filter((item) => item.category === activeCategory);
    }

    if (activeSubTab === 'oscillators') {
      base = base.filter((item) => OSCILLATOR_SCRIPT_IDS.has(item.id));
    } else if (activeSubTab === 'overlays') {
      base = base.filter((item) => !OSCILLATOR_SCRIPT_IDS.has(item.id));
    }

    return [...base].sort((a, b) => a.name.localeCompare(b.name));
  }, [searchQuery, activeCategory, activeSubTab, favoriteIndicators]);

  // Counts for tabs
  const counts = useMemo(() => {
    return {
      all: ALL_SCRIPTS.length,
      favorites: ALL_SCRIPTS.filter((i) => favoriteIndicators.includes(i.id)).length,
      indicators: ALL_SCRIPTS.filter((i) => i.category === 'indicators' || i.alsoInIndicators).length,
      profiles: ALL_SCRIPTS.filter((i) => i.category === 'profiles').length,
      delta_profiles: ALL_SCRIPTS.filter((i) => i.category === 'delta_profiles' || i.alsoInDeltaProfiles).length,
      vwap: ALL_SCRIPTS.filter((i) => i.category === 'vwap').length,
      my_indicators: myIndicatorScripts.length,
      my_strategies: myStrategyScripts.length,
    };
  }, [favoriteIndicators, myIndicatorScripts.length, myStrategyScripts.length]);

  const [applyingCustomId, setApplyingCustomId] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleApplyCustomScript = async (script: PythonScriptDefinition) => {
    const alreadyApplied = activePythonOverlays.some((o) => o.scriptId === script.id);
    if (alreadyApplied) {
      removeActivePythonOverlay(script.id);
      return;
    }
    setApplyingCustomId(script.id);
    try {
      const st = useAppStore.getState();
      const targetInstId = st.selectedInstrumentId;
      const targetTf = st.activeTimeframe;
      const baseCandles = Array.isArray(st.candles) ? st.candles : [];
      const live = st.latestLiveCandle;
      const safeCandles =
        live &&
        baseCandles.length > 0 &&
        live.timeframe === targetTf &&
        (!live.instrumentId || live.instrumentId === targetInstId || live.symbol === st.selectedSymbol)
          ? baseCandles[baseCandles.length - 1].openTimeMs === live.openTimeMs
            ? [...baseCandles.slice(0, -1), live]
            : live.openTimeMs > baseCandles[baseCandles.length - 1].openTimeMs
              ? [...baseCandles, live]
              : baseCandles
          : baseCandles;
      const res = await backendClient.runPythonScript({
        code: script.code,
        candles: safeCandles.map((c) => ({
          openTimeMs: c.openTimeMs,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
          ...(typeof c.buyVolume === 'number' ? { buyVolume: c.buyVolume } : {}),
          ...(typeof c.sellVolume === 'number' ? { sellVolume: c.sellVolume } : {}),
        })),
        symbol: st.selectedSymbol,
        timeframe: targetTf,
        instrumentId: targetInstId,
        mode: script.mode,
      });
      const stNow = useAppStore.getState();
      if (stNow.selectedInstrumentId !== targetInstId || stNow.activeTimeframe !== targetTf) {
        return;
      }
      if (res?.ok) {
        setActivePythonOverlay(
          script.id,
          script.name,
          Array.isArray(res.plots) ? res.plots : [],
          Array.isArray(res.markers) ? res.markers : [],
        );
      } else if (res?.error) {
        console.warn('[IndicatorsModal] Custom script execution failed:', res.error);
      }
    } catch (err) {
      console.warn('[IndicatorsModal] Custom script execution threw:', err);
    } finally {
      setApplyingCustomId(null);
    }
  };

  const handleItemClick = (item: ScriptItem) => {
    if (item.isAction === 'frvp') {
      setActiveDrawingTool('frvp');
      setIndicatorsModalOpen(false);
      return;
    }
    if (item.isAction === 'frvdt') {
      setActiveDrawingTool('frvdt');
      setIndicatorsModalOpen(false);
      return;
    }
    if (item.isAction === 'avp') {
      setActiveDrawingTool('avp');
      setIndicatorsModalOpen(false);
      return;
    }
    if (item.isAction === 'avwap') {
      setActiveDrawingTool('avwap');
      setIndicatorsModalOpen(false);
      return;
    }
    if (item.isAction === 'vrvp') {
      toggleVolumeProfile();
      return;
    }
    if (item.isAction === 'svp') {
      toggleSVP();
      return;
    }
    if (item.isAction === 'pvp') {
      togglePVP();
      return;
    }
    if (item.isAction === 'volume_bubbles') {
      toggleVolumeBubbles();
      return;
    }
    if (item.isAction === 'htf_candles') {
      updateChartSettings({
        showHtfCandles: !chartSettings.showHtfCandles,
        htfCandlesHidden: false,
      });
      return;
    }
    if (item.isAction === 'economic_news') {
      const nextOn = !chartSettings.eventsShowEconomic;
      updateChartSettings({
        eventsShowEconomic: nextOn,
        economicNewsHidden: false,
        ...(nextOn ? { eventsMarkersVisible: true } : {}),
      });
      return;
    }
    if (item.isAction === 'cot_report') {
      const nextOn = !chartSettings.showCotSubPane;
      updateChartSettings({
        showCotSubPane: nextOn,
        cotSubPaneHidden: false,
      });
      return;
    }
    if (item.isAction === 'vdp') {
      toggleVDP();
      return;
    }
    if (item.isAction === 'tpo') {
      toggleMarketProfile();
      return;
    }
    if (item.isAction === 'vdt_profile') {
      toggleVdtProfile();
      return;
    }
    if (item.isAction === 'liquidity_radar') {
      toggleLiquidityRadar();
      return;
    }
    if (item.isAction === 'fifty_two_week_hl') {
      toggleFiftyTwoWeek();
      return;
    }
    if (item.isAction === 'cpr_pivots') {
      toggleCprPivots();
      return;
    }
    if (item.isAction === 'prev_hlc') {
      togglePrevHighLow();
      return;
    }
    if (item.isAction === 'orb') {
      toggleOrb();
      return;
    }
    if (item.isAction === 'bos_choch') {
      toggleBosChoch();
      return;
    }
    if (item.isAction === 'fvg') {
      toggleFvg();
      return;
    }
    if (item.isAction === 'ob_eqhl') {
      toggleObEqhl();
      return;
    }
    if (item.isAction === 'auto_sr') {
      toggleAutoSr();
      return;
    }
    if (item.isAction === 'auto_fib') {
      toggleAutoFib();
      return;
    }
    if (item.isAction === 'candle_patterns') {
      toggleCandlePatterns();
      return;
    }
    if (item.isAction === 'linreg_channel') {
      toggleLinRegChannel();
      return;
    }
    if (item.isAction === 'zigzag') {
      toggleZigZag();
      return;
    }
    if (item.isAction === 'hvn_profile') {
      updateOrderflowMarkersSettings({
        hvnProfileEnabled: !orderflowMarkersSettings.hvnProfileEnabled,
        hvnProfileHidden: false,
      });
      return;
    }
    if (item.isAction === 'imbalance_levels') {
      updateOrderflowMarkersSettings({
        imbalanceLevelsEnabled: !orderflowMarkersSettings.imbalanceLevelsEnabled,
        imbalanceLevelsHidden: false,
      });
      return;
    }
    if (item.isAction === 'heavy_absorption') {
      updateOrderflowMarkersSettings({
        heavyAbsorptionEnabled: !orderflowMarkersSettings.heavyAbsorptionEnabled,
        heavyAbsorptionHidden: false,
      });
      return;
    }
    if (item.isAction === 'sweep_divergence_markers') {
      updateOrderflowMarkersSettings({
        divergenceMarkersEnabled: !orderflowMarkersSettings.divergenceMarkersEnabled,
        divergenceMarkersHidden: false,
        sweepMarkersEnabled: false,
      });
      return;
    }
    if (item.isAction === 'compare_symbol_overlay') {
      updateCompareOverlayConfig({ enabled: !compareOverlayConfig.enabled, hidden: false });
      return;
    }
    if (item.indicatorTypeId) {
      addIndicator(item.indicatorTypeId);
      return;
    }
  };

  const handleOpenSettings = (e: React.MouseEvent, item: ScriptItem) => {
    e.stopPropagation();
    if (item.isAction === 'tpo') {
      if (!isMarketProfileActive) {
        toggleMarketProfile();
      }
      openMarketProfileSettingsModal();
      return;
    }
    if (item.isAction === 'vdt_profile') {
      if (!vdtProfileSettings.enabled) {
        toggleVdtProfile();
      }
      setIndicatorsModalOpen(false);
      openVdtProfileSettingsModal();
      return;
    }
    if (item.isAction === 'liquidity_radar') {
      if (!liquidityRadarSettings.enabled) {
        toggleLiquidityRadar();
      }
      setIndicatorsModalOpen(false);
      openLiquidityRadarSettingsModal();
      return;
    }
    if (item.isAction === 'fifty_two_week_hl') {
      if (!fiftyTwoWeekSettings.enabled) {
        toggleFiftyTwoWeek();
      }
      setIndicatorsModalOpen(false);
      openFiftyTwoWeekSettingsModal();
      return;
    }
    if (item.isAction === 'cpr_pivots') {
      if (!cprPivotsSettings.enabled) toggleCprPivots();
      setIndicatorsModalOpen(false);
      openTier1LevelsSettingsModal('cpr');
      return;
    }
    if (item.isAction === 'prev_hlc') {
      if (!prevHighLowSettings.enabled) togglePrevHighLow();
      setIndicatorsModalOpen(false);
      openTier1LevelsSettingsModal('prev_hlc');
      return;
    }
    if (item.isAction === 'orb') {
      if (!orbSettings.enabled) toggleOrb();
      setIndicatorsModalOpen(false);
      openTier1LevelsSettingsModal('orb');
      return;
    }
    if (item.isAction === 'bos_choch') {
      if (!bosChochSettings.enabled) toggleBosChoch();
      setIndicatorsModalOpen(false);
      openTier2SmcSettingsModal('bos_choch');
      return;
    }
    if (item.isAction === 'fvg') {
      if (!fvgSettings.enabled) toggleFvg();
      setIndicatorsModalOpen(false);
      openTier2SmcSettingsModal('fvg');
      return;
    }
    if (item.isAction === 'ob_eqhl') {
      if (!obEqhlSettings.enabled) toggleObEqhl();
      setIndicatorsModalOpen(false);
      openTier2SmcSettingsModal('ob_eqhl');
      return;
    }
    if (item.isAction === 'auto_sr') {
      if (!autoSrSettings.enabled) toggleAutoSr();
      setIndicatorsModalOpen(false);
      openTier2SmcSettingsModal('auto_sr');
      return;
    }
    if (item.isAction === 'auto_fib') {
      if (!autoFibSettings.enabled) toggleAutoFib();
      setIndicatorsModalOpen(false);
      openTier4OverlaySettingsModal('auto_fib');
      return;
    }
    if (item.isAction === 'candle_patterns') {
      if (!candlePatternsSettings.enabled) toggleCandlePatterns();
      setIndicatorsModalOpen(false);
      openTier4OverlaySettingsModal('candle_patterns');
      return;
    }
    if (item.isAction === 'linreg_channel') {
      if (!linRegChannelSettings.enabled) toggleLinRegChannel();
      setIndicatorsModalOpen(false);
      openTier4OverlaySettingsModal('linreg_channel');
      return;
    }
    if (item.isAction === 'zigzag') {
      if (!zigZagSettings.enabled) toggleZigZag();
      setIndicatorsModalOpen(false);
      openTier4OverlaySettingsModal('zigzag');
      return;
    }
    if (item.isAction === 'frvdt') {
      setIndicatorsModalOpen(false);
      openVdtProfileSettingsModal();
      return;
    }
    if (item.isAction === 'vrvp' || item.isAction === 'svp' || item.isAction === 'pvp') {
      if (item.isAction === 'vrvp' && !volumeProfileSettings.enabled) toggleVolumeProfile();
      if (item.isAction === 'svp' && !svpSettings.enabled) toggleSVP();
      if (item.isAction === 'pvp' && !pvpSettings.enabled) togglePVP();
      openFRVPSettingsModal(item.isAction);
      return;
    }
    if (item.isAction === 'frvp' || item.isAction === 'avp') {
      const existing = drawings.find((d) => d.tool === item.isAction);
      if (existing) {
        useAppStore.getState().setSelectedDrawingId(existing.id);
      }
      openFRVPSettingsModal(item.isAction);
      return;
    }
    if (item.isAction === 'vdp') {
      if (!vdpSettings.enabled) toggleVDP();
      openDeltaProfileSettingsModal('vdp');
      return;
    }
    if (item.isAction === 'volume_bubbles') {
      if (!volumeBubbleSettings.enabled) toggleVolumeBubbles();
      setIndicatorsModalOpen(false);
      setVolumeBubbleSettingsModalOpen(true);
      return;
    }
    if (item.isAction === 'htf_candles') {
      if (!chartSettings.showHtfCandles) {
        updateChartSettings({ showHtfCandles: true, htfCandlesHidden: false });
      }
      setIndicatorsModalOpen(false);
      window.dispatchEvent(new CustomEvent('insiderview:open-htf-settings'));
      return;
    }
    if (item.isAction === 'economic_news') {
      if (!chartSettings.eventsShowEconomic) {
        updateChartSettings({
          eventsShowEconomic: true,
          economicNewsHidden: false,
          eventsMarkersVisible: true,
        });
      }
      setIndicatorsModalOpen(false);
      window.dispatchEvent(new CustomEvent('insiderview:open-economic-news-settings'));
      return;
    }
    if (item.isAction === 'cot_report') {
      if (!chartSettings.showCotSubPane) {
        updateChartSettings({
          showCotSubPane: true,
          cotSubPaneHidden: false,
        });
      }
      setIndicatorsModalOpen(false);
      window.dispatchEvent(new CustomEvent('insiderview:open-cot-report'));
      return;
    }
    if (item.isAction === 'avwap') {
      const existingAvwap = drawings.find((d) => d.tool === 'avwap');
      if (existingAvwap) {
        setSelectedDrawingId(existingAvwap.id);
      } else {
        setActiveDrawingTool('avwap');
      }
      setIndicatorsModalOpen(false);
      return;
    }
    if (item.isAction === 'hvn_profile') {
      updateOrderflowMarkersSettings({ hvnProfileEnabled: true, hvnProfileHidden: false });
      setIndicatorsModalOpen(false);
      setOrderflowMarkersSettingsModalOpen(true);
      return;
    }
    if (item.isAction === 'imbalance_levels') {
      updateOrderflowMarkersSettings({ imbalanceLevelsEnabled: true, imbalanceLevelsHidden: false });
      setIndicatorsModalOpen(false);
      setOrderflowMarkersSettingsModalOpen(true);
      return;
    }
    if (item.isAction === 'heavy_absorption') {
      updateOrderflowMarkersSettings({ heavyAbsorptionEnabled: true, heavyAbsorptionHidden: false });
      setIndicatorsModalOpen(false);
      setOrderflowMarkersSettingsModalOpen(true);
      return;
    }
    if (item.isAction === 'sweep_divergence_markers') {
      updateOrderflowMarkersSettings({
        divergenceMarkersEnabled: true,
        divergenceMarkersHidden: false,
        sweepMarkersEnabled: false,
      });
      setIndicatorsModalOpen(false);
      setOrderflowMarkersSettingsModalOpen(true);
      return;
    }
    if (item.isAction === 'compare_symbol_overlay') {
      if (!compareOverlayConfig.enabled) {
        updateCompareOverlayConfig({ enabled: true, hidden: false });
      }
      setIndicatorsModalOpen(false);
      setCompareModalOpen(true);
      return;
    }
    if (item.indicatorTypeId) {
      const existing = indicators.find((ind) => ind.typeId === item.indicatorTypeId);
      if (existing) {
        openIndicatorSettingsModal(existing.id);
      } else {
        addIndicator(item.indicatorTypeId);
        const state = useAppStore.getState();
        const newlyAdded =
          state.indicators.find((ind) => ind.typeId === item.indicatorTypeId) ||
          state.indicators[state.indicators.length - 1];
        if (newlyAdded) {
          openIndicatorSettingsModal(newlyAdded.id);
        }
      }
    }
  };

  const isItemActiveOnChart = (item: ScriptItem): boolean => {
    if (item.isAction === 'vrvp') {
      return Boolean(volumeProfileSettings.enabled);
    }
    if (item.isAction === 'svp') {
      return Boolean(svpSettings.enabled);
    }
    if (item.isAction === 'pvp') {
      return Boolean(pvpSettings.enabled);
    }
    if (item.isAction === 'volume_bubbles') {
      return Boolean(volumeBubbleSettings.enabled);
    }
    if (item.isAction === 'htf_candles') {
      return Boolean(chartSettings.showHtfCandles);
    }
    if (item.isAction === 'economic_news') {
      return Boolean(chartSettings.eventsShowEconomic);
    }
    if (item.isAction === 'cot_report') {
      return Boolean(chartSettings.showCotSubPane);
    }
    if (item.isAction === 'vdp') {
      return Boolean(vdpSettings.enabled);
    }
    if (item.isAction === 'tpo') {
      return Boolean(isMarketProfileActive);
    }
    if (item.isAction === 'vdt_profile') {
      return Boolean(vdtProfileSettings.enabled);
    }
    if (item.isAction === 'liquidity_radar') {
      return Boolean(liquidityRadarSettings.enabled);
    }
    if (item.isAction === 'fifty_two_week_hl') {
      return Boolean(fiftyTwoWeekSettings.enabled);
    }
    if (item.isAction === 'cpr_pivots') {
      return Boolean(cprPivotsSettings.enabled);
    }
    if (item.isAction === 'prev_hlc') {
      return Boolean(prevHighLowSettings.enabled);
    }
    if (item.isAction === 'orb') {
      return Boolean(orbSettings.enabled);
    }
    if (item.isAction === 'bos_choch') {
      return Boolean(bosChochSettings.enabled);
    }
    if (item.isAction === 'fvg') {
      return Boolean(fvgSettings.enabled);
    }
    if (item.isAction === 'ob_eqhl') {
      return Boolean(obEqhlSettings.enabled);
    }
    if (item.isAction === 'auto_sr') {
      return Boolean(autoSrSettings.enabled);
    }
    if (item.isAction === 'auto_fib') {
      return Boolean(autoFibSettings.enabled);
    }
    if (item.isAction === 'candle_patterns') {
      return Boolean(candlePatternsSettings.enabled);
    }
    if (item.isAction === 'linreg_channel') {
      return Boolean(linRegChannelSettings.enabled);
    }
    if (item.isAction === 'zigzag') {
      return Boolean(zigZagSettings.enabled);
    }
    if (item.isAction === 'hvn_profile') {
      return Boolean(orderflowMarkersSettings.hvnProfileEnabled);
    }
    if (item.isAction === 'imbalance_levels') {
      return Boolean(orderflowMarkersSettings.imbalanceLevelsEnabled);
    }
    if (item.isAction === 'heavy_absorption') {
      return Boolean(orderflowMarkersSettings.heavyAbsorptionEnabled);
    }
    if (item.isAction === 'sweep_divergence_markers') {
      return Boolean(orderflowMarkersSettings.divergenceMarkersEnabled);
    }
    if (item.isAction === 'compare_symbol_overlay') {
      return Boolean(compareOverlayConfig.enabled);
    }
    if (item.isAction === 'frvp') {
      return drawings.some((d) => d.tool === 'frvp');
    }
    if (item.isAction === 'frvdt') {
      return drawings.some((d) => d.tool === 'frvdt');
    }
    if (item.isAction === 'avp') {
      return drawings.some((d) => d.tool === 'avp');
    }
    if (item.isAction === 'avwap') {
      return drawings.some((d) => d.tool === 'avwap');
    }
    if (item.indicatorTypeId) {
      return indicators.some((ind) => ind.typeId === item.indicatorTypeId && ind.enabled);
    }
    return false;
  };

  return (
    <div
      data-testid="indicators-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          setIndicatorsModalOpen(false);
        }
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(0, 0, 0, 0.55)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        ref={cardRef}
        data-testid="indicators-modal"
        style={{
          position: pos ? 'fixed' : 'relative',
          left: pos ? `${pos.x}px` : undefined,
          top: pos ? `${pos.y}px` : undefined,
          margin: pos ? 0 : 'auto',
          background: themeColors.cardBg,
          border: `1px solid ${themeColors.border}`,
          borderRadius: 10,
          boxShadow: isDark
            ? '0 22px 54px rgba(0, 0, 0, 0.78), 0 0 0 1px rgba(255, 255, 255, 0.04)'
            : '0 20px 48px rgba(0, 0, 0, 0.16)',
          width: 724,
          maxWidth: '94vw',
          height: 556,
          maxHeight: '86vh',
          display: 'flex',
          flexDirection: 'column',
          color: themeColors.text,
          fontFamily: modalFontFamily,
          fontSize: 13,
          fontWeight: 400,
          lineHeight: '18px',
          WebkitFontSmoothing: 'antialiased',
          MozOsxFontSmoothing: 'grayscale',
          overflow: 'hidden',
          userSelect: 'none',
        }}
      >
        {/* Header (Draggable — clean minimal Indicators title + X) */}
        <div
          data-testid="indicators-modal-header"
          onMouseDown={(e) => {
            if ((e.target as HTMLElement).closest('button') || (e.target as HTMLElement).closest('input')) return;
            e.preventDefault();
            const rect = cardRef.current?.getBoundingClientRect();
            if (!rect) return;
            dragRef.current = {
              startX: e.clientX,
              startY: e.clientY,
              origX: pos ? pos.x : rect.left,
              origY: pos ? pos.y : rect.top,
            };
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 18px 10px',
            background: themeColors.headerBg,
            cursor: 'move',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              data-testid="indicators-modal-title"
              style={{
                fontSize: 16,
                fontWeight: 600,
                lineHeight: '22px',
                letterSpacing: '-0.01em',
                color: themeColors.headingText,
                fontFamily: modalFontFamily,
              }}
            >
              Indicators
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              data-testid="indicators-modal-close-btn"
              title="Close (Esc)"
              onClick={() => setIndicatorsModalOpen(false)}
              style={{
                background: 'transparent',
                border: 'none',
                color: themeColors.subText,
                cursor: 'pointer',
                padding: 4,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 6,
                transition: 'background-color 0.15s, color 0.15s',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = isDark ? 'rgba(255, 255, 255, 0.08)' : '#F2F2F2';
                e.currentTarget.style.color = themeColors.headingText;
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'transparent';
                e.currentTarget.style.color = themeColors.subText;
              }}
            >
              <X size={18} strokeWidth={1.6} />
            </button>
          </div>
        </div>

        {/* Full-Width Sleek Search Bar (Exact blue focus ring right below header) */}
        <div style={{ padding: '4px 18px 12px', borderBottom: `1px solid ${themeColors.border}` }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              background: themeColors.inputBg,
              border: `1px solid ${themeColors.inputBorder}`,
              borderRadius: 6,
              height: 36,
              padding: '0 12px',
              gap: 9,
              transition: 'border-color 0.15s, box-shadow 0.15s',
            }}
            onFocus={(e) => {
              e.currentTarget.style.borderColor = '#2962FF';
              e.currentTarget.style.boxShadow = '0 0 0 1px rgba(41, 98, 255, 0.25)';
            }}
            onBlur={(e) => {
              e.currentTarget.style.borderColor = themeColors.inputBorder;
              e.currentTarget.style.boxShadow = 'none';
            }}
          >
            <Search size={15} strokeWidth={1.7} color={themeColors.subText} />
            <input
              ref={searchInputRef}
              type="text"
              data-testid="indicators-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search"
              style={{
                background: 'transparent',
                border: 'none',
                outline: 'none',
                color: themeColors.inputText,
                fontFamily: modalFontFamily,
                fontSize: 13,
                fontWeight: 400,
                lineHeight: '18px',
                width: '100%',
              }}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                style={{
                  background: 'none',
                  border: 'none',
                  color: themeColors.subText,
                  cursor: 'pointer',
                  padding: 2,
                  display: 'flex',
                  alignItems: 'center',
                }}
              >
                <X size={14} strokeWidth={1.6} />
              </button>
            )}
          </div>
        </div>

        {/* Modal Body: Left Sidebar (Categories) + Right Content Area */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'row',
            flex: 1,
            minHeight: 0,
            overflow: 'hidden',
          }}
        >
          {/* Left Sidebar: All Indicators top -> Favorites -> Built-in -> Personal */}
          <div
            data-testid="indicators-pill-row"
            style={{
              width: 198,
              minWidth: 198,
              background: themeColors.sidebarBg,
              borderRight: `1px solid ${themeColors.border}`,
              padding: '10px 0 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: 1,
              overflowY: 'auto',
            }}
          >
            {(
              [
                { section: 'top', heading: null },
                { section: 'built_in', heading: 'Built-in' },
                { section: 'personal', heading: 'Personal' },
              ] as const
            ).map(({ section, heading }) => {
              const sectionTabs = CATEGORY_TABS.filter((t) => t.section === section);
              return (
                <React.Fragment key={section}>
                  {heading && (
                    <div
                      style={{
                        fontSize: 11.5,
                        fontWeight: 400,
                        lineHeight: '16px',
                        color: themeColors.subText,
                        padding: '12px 16px 5px',
                        fontFamily: modalFontFamily,
                      }}
                    >
                      {heading}
                    </div>
                  )}
                  {sectionTabs.map((tab) => {
                    const isActive = activeCategory === tab.id;
                    const count = counts[tab.id];
                    const Icon = tab.icon;

                    return (
                      <button
                        key={tab.id}
                        type="button"
                        data-testid={`indicators-pill-${tab.id}`}
                        onClick={() => {
                          setActiveCategory(tab.id);
                          if (tab.id === 'my_indicators' || tab.id === 'my_strategies') {
                            setActiveSubTab('all');
                          }
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          width: '100%',
                          padding: '8px 14px 8px 16px',
                          border: 'none',
                          borderRadius: 0,
                          background: isActive ? themeColors.tabActiveBg : 'transparent',
                          color: isActive ? themeColors.tabActiveText : themeColors.text,
                          cursor: 'pointer',
                          fontFamily: modalFontFamily,
                          fontSize: 13,
                          fontWeight: isActive ? 600 : 400,
                          lineHeight: '18px',
                          letterSpacing: '0',
                          transition: 'background-color 0.12s ease, color 0.12s ease',
                          textAlign: 'left',
                        }}
                        onMouseEnter={(e) => {
                          if (!isActive) {
                            e.currentTarget.style.backgroundColor = themeColors.tabHoverBg;
                          }
                        }}
                        onMouseLeave={(e) => {
                          if (!isActive) {
                            e.currentTarget.style.backgroundColor = 'transparent';
                          }
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                          <Icon
                            size={15}
                            strokeWidth={1.6}
                            fill={tab.id === 'favorites' && isActive ? '#FFB703' : 'none'}
                            stroke={
                              tab.id === 'favorites' && isActive
                                ? '#FFB703'
                                : isActive
                                  ? themeColors.headingText
                                  : themeColors.subText
                            }
                          />
                          <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {tab.label}
                          </span>
                          {(tab.id !== 'favorites' || count > 0) && (
                            <span
                              style={{
                                fontSize: 12,
                                fontWeight: 400,
                                color: themeColors.subText,
                                fontVariantNumeric: 'tabular-nums',
                              }}
                            >
                              ({count})
                            </span>
                          )}
                        </div>

                        {isActive && (
                          <ChevronRight size={14} strokeWidth={1.7} color={themeColors.subText} />
                        )}
                      </button>
                    );
                  })}
                </React.Fragment>
              );
            })}

            <div
              style={{
                height: 1,
                background: themeColors.border,
                margin: '10px 14px 8px',
              }}
            />

            <button
              type="button"
              data-testid="open-python-studio-btn"
              onClick={() => {
                setIndicatorsModalOpen(false);
                setPythonStudioOpen(
                  true,
                  activeCategory === 'my_strategies' ? 'backtest' : 'indicator',
                );
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 9,
                width: '100%',
                padding: '8px 16px',
                border: 'none',
                borderRadius: 0,
                background: 'transparent',
                color: isDark ? '#5B9CF6' : '#2962FF',
                cursor: 'pointer',
                fontFamily: modalFontFamily,
                fontSize: 13,
                fontWeight: 400,
                lineHeight: '18px',
                transition: 'background-color 0.12s ease',
                textAlign: 'left',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = themeColors.tabHoverBg;
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'transparent';
              }}
            >
              <Code2 size={15} strokeWidth={1.6} />
              <span>Custom Script</span>
            </button>
          </div>

          {/* Right Main Content Area: Sub-Tabs (All | Overlays | Oscillators) + Script name + List */}
          <div
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              minWidth: 0,
              overflow: 'hidden',
              background: themeColors.cardBg,
            }}
          >
            {/* Sub-filter underline tabs (All | Overlays | Oscillators) */}
            {activeCategory !== 'my_indicators' && activeCategory !== 'my_strategies' && (
              <div
                data-testid="indicators-subtabs"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 18,
                  padding: '0 20px',
                  borderBottom: `1px solid ${themeColors.border}`,
                }}
              >
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'overlays', label: 'Overlays' },
                    { id: 'oscillators', label: 'Oscillators' },
                  ] as const
                ).map((sub) => {
                  const isActive = activeSubTab === sub.id;
                  return (
                    <button
                      key={sub.id}
                      type="button"
                      data-testid={`indicators-subtab-${sub.id}`}
                      onClick={() => setActiveSubTab(sub.id)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        borderBottom: isActive
                          ? `2px solid ${themeColors.headingText}`
                          : '2px solid transparent',
                        color: isActive ? themeColors.headingText : themeColors.subText,
                        fontFamily: modalFontFamily,
                        fontSize: 13,
                        fontWeight: isActive ? 600 : 400,
                        lineHeight: '18px',
                        letterSpacing: '0',
                        padding: '11px 0 9px',
                        cursor: 'pointer',
                        transition: 'color 0.12s ease',
                      }}
                    >
                      {sub.label}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Subtle Column Header: Script name */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '12px 20px 6px 46px',
                fontSize: 11.5,
                fontWeight: 400,
                lineHeight: '16px',
                fontFamily: modalFontFamily,
                color: themeColors.subText,
              }}
            >
              <span>Script name</span>
            </div>

            {/* Script Items List */}
            <div
              data-testid="indicators-modal-list"
              onMouseLeave={() => setHoveredId(null)}
              style={{
                padding: '2px 10px 14px 10px',
                overflowY: 'auto',
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                gap: 1,
              }}
            >
              {filteredItems.length === 0 && filteredCustomScripts.length === 0 ? (
                activeCategory === 'my_indicators' || activeCategory === 'my_strategies' ? (
                  <div
                    data-testid={`empty-${activeCategory}-state`}
                    style={{
                      padding: '44px 24px',
                      textAlign: 'center',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 10,
                    }}
                  >
                    <div
                      style={{
                        width: 46,
                        height: 46,
                        borderRadius: '50%',
                        background: 'rgba(41, 98, 255, 0.14)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Code2 size={22} color="#38BDF8" />
                    </div>
                    <div style={{ fontSize: 14.5, fontWeight: 600, color: themeColors.text }}>
                      No scripts in {activeCategory === 'my_strategies' ? 'My Strategy' : 'My Indicator'} yet
                    </div>
                    <div style={{ fontSize: 12, color: themeColors.subText, maxWidth: 340, lineHeight: '18px' }}>
                      Write a script in Custom Script and click <strong>Add to chart</strong> (Compile) to automatically save it here.
                    </div>
                    <button
                      type="button"
                      data-testid={`create-${activeCategory}-btn`}
                      onClick={() => {
                        setIndicatorsModalOpen(false);
                        setPythonStudioOpen(true, activeCategory === 'my_strategies' ? 'backtest' : 'indicator');
                      }}
                      style={{
                        marginTop: 4,
                        padding: '7px 14px',
                        borderRadius: 6,
                        border: 'none',
                        background: '#2962FF',
                        color: '#FFFFFF',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      Open Custom Script
                    </button>
                  </div>
                ) : activeCategory === 'favorites' && !searchQuery ? (
                  <div
                    data-testid="no-favorites-state"
                    style={{
                      padding: '48px 24px',
                      textAlign: 'center',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 10,
                    }}
                  >
                    <div
                      style={{
                        width: 48,
                        height: 48,
                        borderRadius: '50%',
                        background: isDark ? 'rgba(255, 183, 3, 0.12)' : 'rgba(255, 183, 3, 0.16)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        marginBottom: 4,
                      }}
                    >
                      <Star size={24} fill="#FFB703" stroke="#FFB703" />
                    </div>
                    <div style={{ fontSize: 15, fontWeight: 600, color: themeColors.text }}>
                      No Favorite Scripts Yet
                    </div>
                    <div style={{ fontSize: 12, color: themeColors.subText, maxWidth: 320, lineHeight: '18px' }}>
                      Click the star icon next to any technical indicator or volume profile to add it to your favorites for quick access.
                    </div>
                  </div>
                ) : (
                  <div style={{ padding: '36px 16px', textAlign: 'center', color: themeColors.subText, fontSize: 13 }}>
                    No scripts found matching &ldquo;{searchQuery}&rdquo;
                  </div>
                )
              ) : (
                <>
                  {filteredCustomScripts.map((script) => {
                    const isHovered = hoveredId === script.id;
                    const isApplied = activePythonOverlays.some((o) => o.scriptId === script.id);
                    const isBusy = applyingCustomId === script.id;
                    const isStrat = script.mode === 'backtest';

                    return (
                      <div
                        key={script.id}
                        data-testid={`my-script-row-${script.id}`}
                        onClick={() => void handleApplyCustomScript(script)}
                        onMouseEnter={() => setHoveredId(script.id)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '9px 12px',
                          borderRadius: 6,
                          cursor: isBusy ? 'wait' : 'pointer',
                          backgroundColor: isHovered ? themeColors.rowHoverBg : 'transparent',
                          transition: 'background-color 0.12s ease',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 }}>
                          <Code2 size={16} strokeWidth={1.5} color={isStrat ? '#089981' : '#2962FF'} />
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                            <span
                              style={{
                                fontFamily: modalFontFamily,
                                fontSize: 13,
                                color: isHovered ? themeColors.headingText : themeColors.text,
                                fontWeight: 400,
                                lineHeight: '18px',
                                letterSpacing: '0',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {script.name}
                            </span>
                            <span
                              style={{
                                fontSize: 10,
                                fontWeight: 600,
                                textTransform: 'uppercase',
                                letterSpacing: '0.4px',
                                padding: '1px 6px',
                                borderRadius: 4,
                                background: isStrat ? 'rgba(16, 185, 129, 0.15)' : 'rgba(56, 189, 248, 0.15)',
                                color: isStrat ? '#10B981' : '#38BDF8',
                              }}
                            >
                              {isStrat ? 'My Strategy' : 'My Indicator'}
                            </span>
                          </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end' }}>
                          {isApplied && (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                fontSize: 11,
                                color: '#089981',
                                background: 'rgba(8, 153, 129, 0.12)',
                                border: '1px solid rgba(8, 153, 129, 0.25)',
                                borderRadius: 4,
                                padding: '2px 8px',
                                fontWeight: 600,
                              }}
                            >
                              <Check size={12} strokeWidth={2.5} />
                              Applied
                            </span>
                          )}
                          <button
                            type="button"
                            data-testid={`my-script-edit-${script.id}`}
                            title={`Edit ${script.name} in Custom Script`}
                            aria-label={`Edit ${script.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setIndicatorsModalOpen(false);
                              openPythonStudioWithDraft({
                                id: script.id,
                                name: script.name,
                                mode: script.mode,
                                code: script.code,
                              });
                            }}
                            style={{
                              background: 'transparent',
                              border: 'none',
                              borderRadius: 4,
                              padding: 4,
                              cursor: 'pointer',
                              color: isHovered ? themeColors.text : themeColors.subText,
                              display: 'inline-flex',
                              alignItems: 'center',
                            }}
                          >
                            <Pencil size={14} />
                          </button>
                          <button
                            type="button"
                            data-testid={`my-script-delete-${script.id}`}
                            title={`Delete ${script.name}`}
                            aria-label={`Delete ${script.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              removeCustomScript(script.id);
                              void backendClient.deletePythonScript(script.id).catch(() => {});
                            }}
                            style={{
                              background: 'transparent',
                              border: 'none',
                              borderRadius: 4,
                              padding: 4,
                              cursor: 'pointer',
                              color: isHovered ? '#F23645' : themeColors.subText,
                              display: 'inline-flex',
                              alignItems: 'center',
                            }}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  {filteredItems.map((item) => {
                  const isHovered = hoveredId === item.id;
                  const isApplied = isItemActiveOnChart(item);
                  const isFav = favoriteIndicators.includes(item.id);

                  return (
                    <div
                      key={item.id}
                      data-testid={`script-row-${item.id}`}
                      onClick={() => handleItemClick(item)}
                      onMouseEnter={() => setHoveredId(item.id)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '8px 10px',
                        borderRadius: 6,
                        cursor: 'pointer',
                        backgroundColor: isHovered ? themeColors.rowHoverBg : 'transparent',
                        transition: 'background-color 0.1s ease',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 }}>
                        {/* Favorite Star Button — always subtly visible outline like reference */}
                        <button
                          type="button"
                          data-testid={`script-fav-btn-${item.id}`}
                          aria-label={isFav ? 'Remove from favorites' : 'Add to favorites'}
                          title={isFav ? 'Remove from favorites' : 'Add to favorites'}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleFavoriteIndicator(item.id);
                          }}
                          style={{
                            background: 'transparent',
                            border: 'none',
                            padding: 3,
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            borderRadius: 4,
                            opacity: isFav ? 1 : isHovered ? 0.9 : 0.45,
                            color: isFav ? '#FFB703' : themeColors.subText,
                            transition: 'opacity 0.12s ease, transform 0.12s ease, color 0.12s ease',
                            flexShrink: 0,
                          }}
                          onMouseEnter={(e) => {
                            e.currentTarget.style.transform = 'scale(1.12)';
                          }}
                          onMouseLeave={(e) => {
                            e.currentTarget.style.transform = 'scale(1)';
                          }}
                        >
                          <Star
                            size={14}
                            fill={isFav ? '#FFB703' : 'none'}
                            stroke={isFav ? '#FFB703' : 'currentColor'}
                            strokeWidth={isFav ? 1 : 1.5}
                          />
                        </button>

                        <span
                          style={{
                            fontFamily: modalFontFamily,
                            fontSize: 13,
                            color: isHovered ? themeColors.headingText : themeColors.text,
                            fontWeight: 400,
                            lineHeight: '18px',
                            letterSpacing: '0',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.name}
                        </span>
                      </div>

                      {/* Right Action: Applied Status badge + subtle Settings button */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end', flexShrink: 0 }}>
                        {isApplied && (
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              fontSize: 11,
                              color: '#089981',
                              background: 'rgba(8, 153, 129, 0.12)',
                              border: '1px solid rgba(8, 153, 129, 0.25)',
                              borderRadius: 4,
                              padding: '1px 7px',
                              fontWeight: 600,
                            }}
                          >
                            <Check size={11} strokeWidth={2.5} />
                            Applied
                          </span>
                        )}

                        <button
                          type="button"
                          data-testid={`script-settings-btn-${item.id}`}
                          title={`Settings for ${item.name}`}
                          aria-label={`Settings for ${item.name}`}
                          onClick={(e) => handleOpenSettings(e, item)}
                          style={{
                            background: isHovered
                              ? isDark
                                ? 'rgba(255, 255, 255, 0.08)'
                                : 'rgba(0, 0, 0, 0.06)'
                              : 'transparent',
                            border: 'none',
                            borderRadius: 4,
                            padding: 4,
                            cursor: 'pointer',
                            opacity: isHovered ? 1 : 0.35,
                            color: isHovered ? themeColors.text : themeColors.subText,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            transition: 'all 0.12s ease',
                          }}
                          onMouseEnter={(e) => {
                            e.currentTarget.style.color = '#2962FF';
                          }}
                          onMouseLeave={(e) => {
                            e.currentTarget.style.color = isHovered ? themeColors.text : themeColors.subText;
                          }}
                        >
                          <Settings size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
