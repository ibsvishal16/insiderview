import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Bell,
  BookOpen,
  CalendarClock,
  CandlestickChart,
  CircleDot,
  Cloud,
  Code2,
  Compass,
  Keyboard,
  Landmark,
  Layers,
  LayoutTemplate,
  NotebookPen,
  Play,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { APP_VERSION } from '../../utils/appVersion';

export type ManualSectionId =
  | 'overview'
  | 'charting'
  | 'bigTradeBubbles'
  | 'orderflowProfiles'
  | 'htfSeparators'
  | 'templates'
  | 'economicCalendar'
  | 'cotReport'
  | 'replayAndSizing'
  | 'paperJournal'
  | 'alertsAiPython'
  | 'mobileCloudSystem';

interface ManualStep {
  title: string;
  detail: string;
}

interface ManualFeatureCard {
  name: string;
  summary: string;
  tag?: string;
}

export interface ManualSection {
  id: ManualSectionId;
  title: string;
  shortTitle: string;
  subtitle: string;
  badge: string;
  icon: React.ComponentType<{ size?: number; color?: string }>;
  overview: string;
  howToUse: ManualStep[];
  keyFeatures: ManualFeatureCard[];
  proTip: string;
}

export const KEYBOARD_SHORTCUTS: ReadonlyArray<{ keys: string; action: string }> = [
  { keys: 'Ctrl / Cmd + K', action: 'Open Command Palette (Search symbols, timeframes, User Manual & tools)' },
  { keys: 'Shift + F', action: 'Toggle Focus / Zen Mode (maximize chart canvas)' },
  { keys: 'Ctrl / Cmd + Alt + S', action: 'Copy live HiDPI chart snapshot to clipboard' },
  { keys: 'Type digits / text (e.g. 15, 4h, 1D)', action: 'Open Change Interval popup from chart' },
  { keys: 'Mouse Wheel (Chart)', action: 'Zoom timeline around last candle without pushing price off-screen' },
  { keys: 'Mouse Wheel (Price Axis)', action: 'Scale price axis vertically; double-click axis to reset Auto Scale' },
  { keys: 'Hover Right Price Axis → +', action: 'Quickly create Price Alert, Horizontal Line, or Limit/Stop Paper Order' },
  { keys: 'Ctrl / Cmd + Z / Y', action: 'Undo / Redo chart drawings' },
  { keys: 'Delete / Backspace', action: 'Delete currently selected drawing object' },
  { keys: 'Esc', action: 'Cancel active drawing placement or close open popovers/modals' },
];

export const MANUAL_SECTIONS: ReadonlyArray<ManualSection> = [
  {
    id: 'overview',
    title: 'Workspace Overview & Navigation',
    shortTitle: 'Workspace & Tabs',
    subtitle: 'Full-screen chart layout, top workspace tabs, bottom trading dock & multi-monitor sync',
    badge: 'START HERE',
    icon: Compass,
    overview:
      'Insiderview is a multi-market charting, orderflow, options, macro (COT & Economic Calendar), and journaling terminal built for Crypto (Binance & CoinDCX), NSE India Equities/F&O (FYERS), and Forex/Metals/Oil (Swissquote · Dukascopy). Paper Trading and Trading Journal sit on the bottom bar to maximize chart space.',
    howToUse: [
      {
        title: '1. Multi-Tab & Workspace Navigation',
        detail:
          'Use the Titlebar (+) button to open parallel chart tabs, or switch between Chart, Options, and Scanner from the Top Toolbar. Trading Journal, Economic Calendar, and COT Report open as clean dedicated full-width top tabs.',
      },
      {
        title: '2. Favorite & Custom Timeframes (Synced Across Devices)',
        detail:
          'Open the Timeframe dropdown to star/unstar any built-in interval or build custom timeframes (e.g., 3h, 10m, 23h). Unstarring immediately hides a timeframe from the top strip and syncs automatically to your other systems via Cloud Sync.',
      },
      {
        title: '3. Timezone Selector & Multi-Monitor Color Linking',
        detail:
          'Click the bottom-right clock pill to search and switch timezones (UTC, IST, Exchange, New York, London, Tokyo). Use the top-right Color Link dropdown (Unlinked / Blue / Green / Red / Yellow / Purple) to synchronize symbol selection across multiple windows or monitors.',
      },
    ],
    keyFeatures: [
      { name: 'Maximized Chart & Bottom Workspace Dock', summary: 'Paper Trading ▾ (quick broker switcher), Scanner ↗, Option Chain ↗, and Trading Journal ↗ sit cleanly on the bottom bar.' },
      { name: 'Searchable Timezone Picker', summary: 'Instant search across UTC, IST, Exchange, New York, London & global market timezones.' },
      { name: 'Synced Favorite Timeframes', summary: 'Starred and custom timeframes sync two-way across Desktop, Web, and Mobile with zero orphaned pills.', tag: 'NEW' },
      { name: 'Multi-Window Color Linking', summary: 'Link windows by color group so switching symbols on one chart updates all linked charts instantly.' },
      { name: 'Dark, Light, Midnight & Nebula Themes', summary: 'High-contrast workspace themes including the new cosmic-indigo Nebula palette from the Account menu.', tag: 'NEW' },
      { name: 'Command Palette (Ctrl+K) & Zen Mode', summary: 'Jump to any symbol, timeframe, panel, or the User Manual in milliseconds.' },
    ],
    proTip:
      'Unstar every timeframe in the dropdown if you prefer a minimal TradingView header — only the active timeframe trigger button will remain visible.',
  },
  {
    id: 'charting',
    title: 'Chart Engine, Candles & Price-Axis +',
    shortTitle: 'Charting & Axis +',
    subtitle: 'TradingView-grade candle clarity, last-candle zoom anchor, rollover spike filter & Price-Axis +',
    badge: 'CHARTING',
    icon: CandlestickChart,
    overview:
      'The custom canvas chart engine renders crisp TradingView-proportional candles, stable last-candle anchored zooming, readable price/time axis tick density, and automatic Forex NY Rollover fake BID-spread spike filtering.',
    howToUse: [
      {
        title: '1. Hover Price-Axis + Quick Action',
        detail:
          'Move your cursor over any price level on the right price axis and click the floating (+) button to immediately add a Price Alert, draw a Horizontal Line, or place a Limit/Stop Paper Order at that exact price.',
      },
      {
        title: '2. Switch Chart Types, Compare & ETH/RTH',
        detail:
          'Choose from 10 chart styles (Candles, Hollow, Volume Candles, Heikin Ashi, Line, Footprint, Renko, Range, Line Break, Point & Figure). Use Compare to overlay a benchmark curve (Rebased or % mode), and toggle ETH vs RTH for Extended vs Regular Trading Hours.',
      },
      {
        title: '3. Clean Forex & Multi-Market Clarity',
        detail:
          'During the low-liquidity Forex NY rollover window (21:55–22:20 UTC), artificial BID-side spread spikes are automatically repaired so vertical auto-scaling stays crisp and readable like OANDA/TradingView.',
      },
    ],
    keyFeatures: [
      { name: 'Price-Axis + Quick Action', summary: '1-click Alert, Horizontal Line, or Limit/Stop Paper Order directly from the hovered price scale level.', tag: 'NEW' },
      { name: 'Last-Candle Anchored Zoom', summary: 'Scroll wheel zooms smoothly around the latest candle without drifting price out of view.', tag: 'NEW' },
      { name: 'Forex Rollover Spike Filter', summary: 'Repairs artificial NY rollover BID-spread wicks on Desktop, Web & Mobile for clean auto-scaling.', tag: 'NEW' },
      { name: 'TradingView Axis Density', summary: 'Balanced 8–10 price ticks and clean 3h/4h intraday time spacing with zero label clutter.', tag: 'NEW' },
      { name: '10 Chart & Orderflow Styles', summary: 'Candlestick, Hollow, Volume Candles, Footprint, Heikin Ashi, Renko, Range, PnF, Line Break & Line.' },
      { name: 'ETH / RTH & Compare Overlay', summary: 'Filter regular liquid cash sessions or compare relative performance against NIFTY, BTC, EURUSD or Gold.' },
    ],
    proTip:
      'Double-click the right price axis anytime to snap back to automatic vertical scaling, or drag the price axis up/down for manual scale zoom.',
  },
  {
    id: 'bigTradeBubbles',
    title: 'Big Trade Bubbles (Institutional Volume)',
    shortTitle: 'Big Trade Bubbles',
    subtitle: '5-layer institutional print engine for Scalp, Day & Swing trading with Buy/Sell Delta split',
    badge: 'NEW · ORDERFLOW',
    icon: CircleDot,
    overview:
      'Big Trade Bubbles (inside Chart Overlay on Desktop/Web and Overlays on Mobile) transforms raw tick clutter into high-conviction institutional orderflow footprints across Scalp, Day, and Swing timeframes without blocking the main UI thread.',
    howToUse: [
      {
        title: '1. Enable & Select Mode (Auto / Scalp / Day / Swing)',
        detail:
          'Open Chart Overlay (Right Dock Layers icon or Indicators → Chart Overlay) → toggle Big Trade Bubbles ON → click Settings (⚙) to pick Auto, Scalp, Day (1m–5m directional 500ms–2s sweep merge + P95 + Time-of-Day norm), or Swing (15m–4H ATR price-bin clustering + P99 + 2× Relative Volume).',
      },
      {
        title: '2. Read Buyer vs Seller Split & Hover Breakdown',
        detail:
          'Bubble radius scales non-linearly (clamped square-root/log). Solid Green/Red indicates aggressive one-sided initiative (|Delta| ≥ 65%); two-tone Amber split shows heavy buyer-vs-seller absorption battle. Hover any bubble to inspect exact Buy Volume, Sell Volume, Net Delta % and trade count.',
      },
      {
        title: '3. Spot Trapped Traders & Institutional Rays',
        detail:
          'Enable Trapped / Absorption Ring to automatically mark large Green bubbles followed by 2–3 lower closes (or Red bubbles followed by higher closes) with a dashed warning halo. In Swing Mode, enable Institutional Rays to project horizontal lines from mega-bubbles until price invalidates them.',
      },
    ],
    keyFeatures: [
      { name: 'Day Sweep & Swing ATR Clustering', summary: 'Merges rapid 500ms–2s algo sweeps in Day mode and dynamic ATR price-bins in Swing mode.', tag: 'NEW' },
      { name: 'Adaptive Rolling Percentile', summary: 'Rolling P95 (Day) / P99 (Swing) cutoff with Time-of-Day normalization and 2× Relative Volume gate.', tag: 'NEW' },
      { name: 'Buyer vs Seller Delta Split + Tooltip', summary: 'Split pie fill visual encoding plus exact Buyer/Seller volumes on mouse hover.', tag: 'NEW' },
      { name: 'Trapped / Absorption Warning Halo', summary: 'Post-bubble validation checks subsequent candles to highlight trapped aggressive entries.', tag: 'NEW' },
      { name: 'Key-Level Context Dimming', summary: 'Optional mode keeps bubbles near VAH, VAL, POC, or VWAP at 100% opacity while dimming chop zones.', tag: 'NEW' },
      { name: 'Viewport Top-N & Collision Merging', summary: 'Clamped sizing, zoom-adaptive Top-N LOD, and overlapping bubble merge prevent chart clutter.', tag: 'NEW' },
    ],
    proTip:
      'Leave Mode on Auto when switching between 3m intraday and 1H/4H swing charts — the engine automatically switches from Day sweep aggregation to Swing ATR clustering.',
  },
  {
    id: 'orderflowProfiles',
    title: 'Footprint & Advanced Periodic Volume Profile',
    shortTitle: 'Footprint & Profiles',
    subtitle: 'Bid × Ask Footprint clusters, Advanced PVP, VRVP/FRVP/AVP/SVP, Delta Profile & VWAP',
    badge: 'ORDERFLOW',
    icon: BarChart3,
    overview:
      'Analyze executed volume at every price level with Bid × Ask Footprint bars, Stacked Imbalances, Delta Divergence, CVD, Market Profile (TPO), Session/Anchored VWAP, and the Advanced Periodic Volume Profile (PVP).',
    howToUse: [
      {
        title: '1. Launch Advanced Periodic Volume Profile (PVP)',
        detail:
          'Open Indicators → Volume Profile → enable Periodic Volume Profile. Open Settings (⚙) to pick Period (15m, 30m, 1h, 2h, 4h, 1D, 1W, 1M, 3M), Period Multiplier (1×–12×), Session Boundary (Auto, UTC, NY Close 17:00 ET, or NSE IST 09:15), Max Periods, and Developing POC/VAH/VAL.',
      },
      {
        title: '2. Inspect Footprint Bars & Live Tail Coverage',
        detail:
          'Switch Chart Type to Footprint and zoom in to see Bid × Ask rows, POC highlights, and 300%+ Stacked Imbalances. The engine preserves full daily price-level ladders even while live ticks stream into the forming candle.',
      },
      {
        title: '3. Combine with FRVP, AVP, Delta Profile & VWAP',
        detail:
          'Use FRVP (2-click Fixed Range) and AVP (Anchored) with 1-click Volume ↔ Delta switching, plus Visible Delta Profile (VDP), CVD, Delta Divergence, and Session/Anchored VWAP with ±1σ/2σ/3σ bands.',
      },
    ],
    keyFeatures: [
      { name: '5-Venue Wide-Range Liquidity Radar', summary: 'Aggregates Binance, Bybit, OKX, Coinbase & Bitget resting depth (±15%) with Ghost-Shadow DOM, Whale Rails, ⚡ PULLED spoof & ❄ ICEBERG alerts.', tag: 'NEW' },
      { name: 'Institutional SuperDOM Ladder & Tape', summary: 'Right-dock Order Book with Book | DOM switch (500-level ladder + auto-center + 1-click Buy/Sell) and dedicated Time & Sales Tape tab.', tag: 'NEW' },
      { name: 'Advanced Periodic Volume Profile (PVP)', summary: '15m–3M periods, 1×–12× multiplier, Auto/UTC/NY/IST boundaries, Developing POC & customizable VA opacity.', tag: 'NEW' },
      { name: 'Fast Bid × Ask Footprint Engine', summary: 'NY/IST aligned daily clusters, instant tail self-heal on forming bars, and zero blank-ladder wipes.' },
      { name: 'VRVP, FRVP, AVP, SVP & V·D·T Profile', summary: 'Visible, Fixed Range, Anchored, Session Volume Profiles & Volume-Delta-Time Triple Confluence profiles.' },
      { name: 'Delta Profile, CVD, TPO & VWAP', summary: 'Track net aggressive buying/selling pressure, Market Profile (TPO), and Session/Anchored VWAP ±1σ/2σ/3σ bands.' },
    ],
    proTip:
      'For Forex pairs like EURUSD and XAUUSD, set Periodic Volume Profile boundary to Auto or NY Close (17:00 ET) so weekly and daily profiles align with institutional New York rollover.',
  },
  {
    id: 'htfSeparators',
    title: 'HTF Candles & Unified Period Separators',
    shortTitle: 'HTF & Separators',
    subtitle: 'Higher Timeframe candle overlays with live countdown + all-in-one Day/Week/Month/Year matrix',
    badge: 'NEW · OVERLAYS',
    icon: Layers,
    overview:
      'Keep higher-timeframe market structure and session boundaries visible right on your execution chart without switching tabs. Both overlays work seamlessly across Desktop, Web, and Mobile with Cloud Sync.',
    howToUse: [
      {
        title: '1. Configure Higher Timeframe (HTF) Candles',
        detail:
          'Open Chart Overlay → toggle HTF Candles ON → open Settings (⚙). Pick Single mode to plot the exact timeframe you select (e.g. 4h or 1D), Custom mode to stack up to 3 timeframes (e.g. 1h, 4h, 1D), or Auto mode for chart-adaptive HTF candles.',
      },
      {
        title: '2. Inspect Live HTF Countdown & Hover Levels',
        detail:
          'Translucent HTF candles appear to the right of live price with high-contrast Dark & Light theme colors, a live close countdown timer, optional Open line, and hover OHLC price tags.',
      },
      {
        title: '3. Customize Unified Period Separators Matrix',
        detail:
          'Open Chart Overlay → Period Separators → toggle Auto Mode or independently enable Day, Week, Month, and Year vertical breaks, Open lines, and Previous Period High/Low (PDH/PDL, PWH/PWL, PMH/PML, PYH/PYL) with custom colors, widths, and dash styles.',
      },
    ],
    keyFeatures: [
      { name: 'Single / Custom / Auto HTF Candles', summary: 'Plot any chosen higher timeframe candle beside live price with zero chart-switching lag.', tag: 'NEW' },
      { name: 'Live HTF Countdown & Hover OHLC', summary: 'See remaining bar time and exact HTF Open/High/Low/Close levels on hover.', tag: 'NEW' },
      { name: 'All-in-One Period Separators Matrix', summary: 'Control Day, Week, Month & Year breaks, opens, and Previous High/Low lines from one unified modal.', tag: 'NEW' },
      { name: 'Light & Dark Theme High Contrast', summary: 'Overlay colors automatically remain legible across Dark, Midnight, and Light themes.', tag: 'NEW' },
    ],
    proTip:
      'Combine 1D HTF Candles with Previous Day High/Low (PDH/PDL) on a 15m chart to immediately spot daily candle expansion and liquidity sweeps.',
  },
  {
    id: 'templates',
    title: 'Dedicated Indicator Templates',
    shortTitle: 'Templates',
    subtitle: 'Separate top-bar Templates menu to save, star & cloud-sync complete chart setups',
    badge: 'NEW · WORKFLOW',
    icon: LayoutTemplate,
    overview:
      'The dedicated Templates section sits right beside Indicators in the Top Toolbar (and as a Templates tab on Mobile), allowing you to snapshot your entire indicator + overlay stack and switch strategies in a single click.',
    howToUse: [
      {
        title: '1. Save Your Active Setup as a Template',
        detail:
          'Configure your indicators and chart overlays (Big Trade Bubbles, HTF Candles, Periodic VP, Period Separators, Economic News, Market Profile), then click Templates ▾ → Save Indicator Template.',
      },
      {
        title: '2. Optional Timeframe & Chart Type Memory',
        detail:
          'Check Remember Timeframe and/or Remember Chart Type if you want applying the template (for example, "Intraday Footprint" or "Swing COT + Bubbles") to also switch your chart interval and bar style automatically.',
      },
      {
        title: '3. Apply, Favorite, Rename & Cloud Sync',
        detail:
          'Star your go-to templates to keep them pinned at the top, rename or delete anytime, and access the exact same templates on your Desktop, Web browser, and Android mobile app via two-way Cloud Sync.',
      },
    ],
    keyFeatures: [
      { name: 'Separate Top-Bar Templates Menu', summary: 'Dedicated workspace dropdown independent from Indicators for clean 1-click setup switching.', tag: 'NEW' },
      { name: 'Full Overlay Snapshot Capture', summary: 'Captures Indicators + Big Trade Bubbles, HTF Candles, PVP/SVP/VRVP, Period Separators & Economic News.', tag: 'NEW' },
      { name: 'Remember Timeframe & Chart Style', summary: 'Optionally lock interval and bar style (e.g., 5m Footprint vs 4h Candlesticks) inside each template.', tag: 'NEW' },
      { name: 'Cross-Device LWW Cloud Sync', summary: 'Creates, favorites, edits, and deletions sync reliably across Desktop, Web, and Mobile.', tag: 'NEW' },
    ],
    proTip:
      'Create two clean templates — "Day Execution" (5m + Day Big Trade Bubbles + PDH/PDL + 1H HTF) and "Swing Macro" (4H + Swing Bubbles + Periodic VP + COT) — to switch workflows in 1 click.',
  },
  {
    id: 'economicCalendar',
    title: 'Economic Calendar & Chart News Markers',
    shortTitle: 'Economic Calendar',
    subtitle: 'Forex Factory-style full-tab calendar with live timers + clean bottom-chart news icons',
    badge: 'NEW · MACRO',
    icon: CalendarClock,
    overview:
      'Stay ahead of high-impact macro releases (CPI, NFP, FOMC, Core PCE, GDP, Central Bank speeches) with a Forex Factory-inspired full-tab Economic Calendar and clutter-free bottom-chart news markers.',
    howToUse: [
      {
        title: '1. Enable Clean Bottom-Chart News Icons',
        detail:
          'Toggle Economic News ON in Chart Overlay. Compact impact badges appear neatly at the bottom of the chart without distracting full-height vertical lines or top-right header overlap.',
      },
      {
        title: '2. Hover Any Chart News Icon for Full Details',
        detail:
          'Move your mouse over a bottom news icon to see the rich tooltip with Event Title, Currency, Impact level, Countdown Timer, Actual, Forecast, and Previous readings.',
      },
      {
        title: '3. Open the Dedicated Full-Tab Economic Calendar',
        detail:
          'Click the Calendar icon on the Right Dock to launch the full-screen Forex Factory-style Calendar tab featuring live countdown timers next to upcoming releases, Date Range picker, Expected Impact checkboxes (High / Medium / Low / Holiday), Currency filters, and Event Type filters.',
      },
    ],
    keyFeatures: [
      { name: 'Forex Factory-Style Full Tab', summary: 'Exact clean tabular layout with live countdown timers, Date Range picker, and Actual/Forecast/Previous columns.', tag: 'NEW' },
      { name: 'Impact, Currency & Category Filters', summary: 'Filter High/Medium/Low/Holiday impact, 9 major currencies (USD..CNY), and Growth/Inflation/Employment/Central Bank types.', tag: 'NEW' },
      { name: 'Bottom-Pinned Chart News Icons', summary: 'Zero vertical-line clutter; hover any bottom icon to inspect Actual, Forecast & Previous instantly.', tag: 'NEW' },
      { name: 'DST-Aware Macro Schedule', summary: 'Accurate US, EU & UK Daylight Saving Time alignment across ECB, BOE, Fed & global releases.', tag: 'NEW' },
    ],
    proTip:
      'Filter to High Impact only before London/NY open to instantly see exact countdown timers for volatility catalysts affecting your active Forex or Index pair.',
  },
  {
    id: 'cotReport',
    title: 'Institutional COT Report (CFTC)',
    shortTitle: 'COT Report',
    subtitle: 'Weekly CFTC Commitments of Traders institutional positioning, COT Index & on-chart sub-pane',
    badge: 'NEW · MACRO',
    icon: Landmark,
    overview:
      'Trade aligned with institutional smart money using official weekly CFTC Commitments of Traders (COT) data across Forex Majors, Gold, Silver, Crude Oil, US Indices, and Crypto Futures.',
    howToUse: [
      {
        title: '1. Open the Dedicated COT Report Tab',
        detail:
          'Click the COT icon on the Right Dock to open the full Institutional COT Dashboard. Compare Managed Money, Leveraged Funds, Asset Managers, and Commercials net positioning, weekly delta, Open Interest, and 0–100% COT Index.',
      },
      {
        title: '2. Read Automatic Institutional Pair Bias',
        detail:
          'For Forex pairs (e.g., EURUSD, GBPJPY, USDJPY), Insiderview automatically pairs both underlying CFTC futures contracts and computes the combined institutional bias.',
      },
      {
        title: '3. Add the On-Chart COT Sub-Pane Overlay',
        detail:
          'Enable the COT Sub-Pane from Chart Overlay / Indicators to plot multi-week institutional net positioning directly below price candles. USD-base pairs (USDJPY, USDCAD, USDCHF) automatically invert the futures curve so upward slope always matches bullish chart direction.',
      },
    ],
    keyFeatures: [
      { name: 'Weekly CFTC Positioning Breakdown', summary: 'Managed Money / Leveraged Funds / Asset Managers / Commercials Long, Short, Net & Weekly Change.', tag: 'NEW' },
      { name: 'COT Index (0–100%) Extremes', summary: 'Highlights institutional crowding and multi-year bullish/bearish positioning extremes.', tag: 'NEW' },
      { name: 'Auto Forex Pair Bias & Inversion', summary: 'Combines base & quote currencies and auto-inverts USDJPY/USDCAD/USDCHF curves to match chart direction.', tag: 'NEW' },
      { name: 'On-Chart COT Sub-Pane', summary: 'Synchronized multi-week institutional curve plotted below your swing chart with symbol auto-detection.', tag: 'NEW' },
    ],
    proTip:
      'Use Weekly COT Institutional Bias for higher-timeframe directional conviction, then execute pullbacks using Swing Big Trade Bubbles and Periodic Volume Profile.',
  },
  {
    id: 'replayAndSizing',
    title: 'Sub-Bar Replay & R:R Position Sizer',
    shortTitle: 'Replay & R:R Tool',
    subtitle: 'Smooth multi-timeframe SUB candle replay + TradingView-exact Long/Short risk calculator',
    badge: 'EXECUTION',
    icon: Play,
    overview:
      'Practice strategies realistically with Multi-Timeframe Sub-Bar Replay and size every live or paper entry precisely using the on-chart Long/Short Position Sizer with TradingView-clean hover labels.',
    howToUse: [
      {
        title: '1. Run Smooth Sub-Bar (SUB) Bar Replay',
        detail:
          'Click Replay in the Top Toolbar, click any historical bar as your starting cut-point, and select SUB mode in the Replay Control Bar. Higher-timeframe bars (15m, 1h, 4h, 1D) build smoothly wick-by-wick using real lower-timeframe sub-bars (1m/5m).',
      },
      {
        title: '2. Draw TradingView-Clean Long / Short Setups',
        detail:
          'Select Long Position or Short Position from the Left Drawing Bar and place Entry, Stop Loss, and Target. Labels stay cleanly hidden while charting and appear smoothly on hover or selection — clicking the chart background hides them immediately.',
      },
      {
        title: '3. Auto-Size Quantity & Execute in 1 Click',
        detail:
          'Select your Long/Short drawing to open the Floating Quick Toolbar: pick Risk % (0.25%–5%) to auto-calculate exact position Qty from Account Equity, inspect live R:R and MKT/LMT/STP badge, and click Buy/Sell to place the order with SL & TP attached.',
      },
    ],
    keyFeatures: [
      { name: 'Smooth Multi-Timeframe SUB Replay', summary: 'Replays higher-TF candles smoothly using real lower-TF sub-bars for realistic intra-bar price action.', tag: 'NEW' },
      { name: 'TradingView Hover Long/Short Labels', summary: 'Clean transparent Target/Entry/Stop overlays that show on hover/selection and auto-hide on chart click.', tag: 'NEW' },
      { name: 'Auto Risk % Position Sizer', summary: 'Computes exact Qty from Account Equity & SL distance (with NSE integer lot/share rounding).' },
      { name: '1-Click SL/TP Order Execution', summary: 'Dispatches bracketed Paper or Live Broker orders with Risk Manager daily-loss guardrails.' },
    ],
    proTip:
      'Combine SUB Bar Replay with Paper Trading to test how you react to real intra-bar wick sweeps before risking live capital.',
  },
  {
    id: 'paperJournal',
    title: 'Paper Trading, Live Brokers & Journal',
    shortTitle: 'Paper & Journal',
    subtitle: 'Bottom-bar Paper Trading (Dual USD/INR), FYERS/CoinDCX/Exness & full-tab Trading Journal',
    badge: 'TRADING',
    icon: NotebookPen,
    overview:
      'Execute simulated trades in Dual Paper Wallets (USD for Crypto/Forex & INR for NSE India), connect live brokers securely, and audit your edge in a dedicated full-tab Trading Journal.',
    howToUse: [
      {
        title: '1. Manage Paper & Live Accounts from the Bottom Panel',
        detail:
          'Click Paper Trading on the bottom bar to expand the trading dock. Account Equity and Switch Account live cleanly inside the Paper Trading panel so the status bar stays uncluttered.',
      },
      {
        title: '2. Connect Live Brokers (Unified 13-Broker Hub)',
        detail:
          'Click the Paper Trading ▾ switcher on the bottom bar (or Account Menu → Broker Connections) to connect Angel One, Dhan, Zerodha, Motilal Oswal, Groww, Sai, CoinDCX, Delta Exchange, MT5, Samco, 5paisa, Upstox, or FYERS API v3.',
      },
      {
        title: '3. Review Performance in the Full-Tab Trading Journal',
        detail:
          'Click Trading Journal on the bottom bar to open the full-screen Journal tab. Log Paper, Live, or Manual trades with chart snapshots, Planned Risk (R-Multiple), Setup tags, Emotion tags, and inspect your cumulative Equity Curve.',
      },
    ],
    keyFeatures: [
      { name: 'Dual USD & INR Paper Wallets', summary: 'Separate simulated USD (Crypto/Forex) and INR (NSE Stocks/Options) balances synced via Cloud Sync.' },
      { name: 'Dedicated Full-Tab Trading Journal', summary: 'Opens in a spacious top tab with Win Rate, Profit Factor, Avg R-Multiple, Setup & Emotion breakdowns.', tag: 'NEW' },
      { name: 'Bottom-Dock Equity & Account Switcher', summary: 'Maximizes chart area while keeping Equity and Switch Account inside the Paper Trading panel.', tag: 'NEW' },
      { name: 'Dedicated Options & 11-Tool Scanner', summary: 'Live NSE & Crypto Option Chains with Payoff Builder plus Smart Strike Picker, OI/GEX Walls & FII/DII.' },
    ],
    proTip:
      'Ask the AI Assistant "Review my Trading Journal" anytime to automatically pinpoint your highest-expectancy setup and costliest trading emotion.',
  },
  {
    id: 'alertsAiPython',
    title: 'Alerts, Python Studio & Gemini AI',
    shortTitle: 'Alerts, Python & AI',
    subtitle: 'Sloped trendline & Telegram alerts, zero-server Python Studio & Dual-Mode Gemini AI Assistant',
    badge: 'INTELLIGENCE',
    icon: Sparkles,
    overview:
      'Automate monitoring with dynamic sloped trendline, indicator, and Telegram alerts; write local Python indicators and strategy backtests; and use the Dual-Mode AI Assistant (100% Free Built-In Guide + Gemini API Chart Vision).',
    howToUse: [
      {
        title: '1. Set Price, Trendline, Indicator & Telegram Alerts',
        detail:
          'Select any Horizontal Line, Ray, or sloped Trendline and click the Alarm (⏰+) button — or open Alerts → + New Alert for RSI, EMA Cross, Supertrend Flip, VWAP Cross, or MACD alerts. Enable Desktop OS and Telegram Bot (@BotFather Token + Chat ID) notifications.',
      },
      {
        title: '2. Build & Backtest Strategies in Python Studio',
        detail:
          'Open Indicators → Python Studio (or Right Dock </> icon) to write indicators and backtests using open, high, low, close, volume, delta, and ta.* functions (ta.ema, ta.rsi, ta.vwap, ta.supertrend, ta.crossover, plot, backtest) with zero external server required.',
      },
      {
        title: '3. Use Dual-Mode Gemini AI Assistant',
        detail:
          'Click the Right Dock Sparkles icon (or Account Menu → Gemini AI Assistant). Free Normal Mode answers all Insiderview feature questions, evaluates live chart bias/plans, reviews your Journal, plots 3 key levels directly on your chart ("Mark key levels on this chart"), and generates Python code. Add a Google Gemini API key in Settings for visual chart screenshot analysis.',
      },
    ],
    keyFeatures: [
      { name: 'Dynamic Trendline & Indicator Alerts', summary: 'Evaluates sloped trendlines in real time plus RSI, EMA, Supertrend, VWAP & MACD conditions.' },
      { name: 'Telegram Bot & Desktop Delivery', summary: 'Instant push alerts to Telegram with built-in Test button and OS desktop notifications.' },
      { name: 'Zero-Server Local Python Studio', summary: 'Plot custom indicators/histograms and run multi-bar strategy backtests with equity & win-rate stats.' },
      { name: 'Upgraded AI Assistant + Mark Key Levels', summary: 'Knows every new feature (Bubbles, COT, Calendar, HTF, PVP, Templates, SUB Replay) and plots Resistance/VWAP/Support directly onto your chart.', tag: 'NEW' },
    ],
    proTip:
      'In Free Normal Mode, click "Mark key levels on this chart" inside Gemini AI to instantly draw labeled Swing Resistance, VWAP Equilibrium, and Swing Support lines.',
  },
  {
    id: 'mobileCloudSystem',
    title: 'Mobile App, Save to Gallery & Cloud Sync',
    shortTitle: 'Mobile & Cloud Sync',
    subtitle: 'Android APK & Web PWA parity, 1-click Save to Gallery, 2-way Cloud Sync & System Diagnostics',
    badge: 'CROSS-PLATFORM',
    icon: Cloud,
    overview:
      'Carry your entire workspace seamlessly between Windows Desktop, Web PWA, and Android Mobile APK with automatic conflict-free two-way Cloud Sync and built-in performance diagnostics.',
    howToUse: [
      {
        title: '1. Save Mobile Charts Directly to Device Gallery',
        detail:
          'On Mobile / Android APK, tap the Share Chart icon to open the HiDPI Chart Preview sheet. Tap Save to Gallery to store the PNG straight into Pictures/Insiderview (Android Scoped MediaStore, zero extra permissions) or tap Share Chart to send via WhatsApp/Telegram.',
      },
      {
        title: '2. Automatic Two-Way Cloud Sync',
        detail:
          'Sign in with the same Insiderview Cloud account across Desktop, Web, and Mobile. Drawings, Indicators, Alerts, Watchlists, Dual Paper Accounts (USD/INR), Indicator Templates, Chart Overlays + Big Trade Bubbles, and Favorite/Custom Timeframes sync automatically in the background.',
      },
      {
        title: '3. Monitor Live FPS & Export Diagnostics',
        detail:
          'Click the bottom-right System button on Desktop to inspect real-time Render FPS, frame time (ms), GPU WebGL2 status, RAM, local SQLite/DuckDB storage rollover (30 GB FIFO), or download a 1-click sanitized Diagnostics JSON report.',
      },
    ],
    keyFeatures: [
      { name: 'Mobile Save to Gallery + HiDPI Preview', summary: 'Saves crisp chart snapshots directly to Pictures/Insiderview on Android or downloads PNG on Web.', tag: 'NEW' },
      { name: 'Full Mobile Overlay Parity', summary: 'Mobile app supports Big Trade Bubbles, HTF Candles, Period Separators, Economic News, Templates & Custom Timeframes.', tag: 'NEW' },
      { name: 'Cross-System Timeframe & Overlay Sync', summary: 'Adding/removing favorite or custom timeframes, templates, and overlays syncs cleanly across all signed-in devices.', tag: 'NEW' },
      { name: 'Live FPS & Sanitized Diagnostics', summary: 'Real-time render telemetry, database compaction, and redacted JSON diagnostic export.' },
    ],
    proTip:
      'Use Account Menu → Check for Updates... on Desktop (or the in-app updater on Android) to stay on the latest unified 3-platform release.',
  },
];

export const UserManualModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isUserManualModalOpen);
  const setIsOpen = useAppStore((s) => s.setUserManualModalOpen);
  const appTheme = useAppStore((s) => s.appTheme);
  const updaterVersion = useAppStore((s) => s.updaterState?.currentVersion || APP_VERSION);

  const [activeSectionId, setActiveSectionId] = useState<ManualSectionId>('overview');
  const [searchQuery, setSearchQuery] = useState('');
  const [showShortcuts, setShowShortcuts] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    const focusTimer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 30);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.clearTimeout(focusTimer);
    };
  }, [isOpen, setIsOpen]);

  const filteredSections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return MANUAL_SECTIONS;
    return MANUAL_SECTIONS.filter((sec) => {
      if (
        sec.title.toLowerCase().includes(q) ||
        sec.shortTitle.toLowerCase().includes(q) ||
        sec.subtitle.toLowerCase().includes(q) ||
        sec.overview.toLowerCase().includes(q) ||
        sec.proTip.toLowerCase().includes(q)
      ) {
        return true;
      }
      if (
        sec.howToUse.some(
          (s) => s.title.toLowerCase().includes(q) || s.detail.toLowerCase().includes(q),
        )
      ) {
        return true;
      }
      return sec.keyFeatures.some(
        (f) => f.name.toLowerCase().includes(q) || f.summary.toLowerCase().includes(q),
      );
    });
  }, [searchQuery]);

  const activeSection = useMemo(() => {
    const exact = filteredSections.find((s) => s.id === activeSectionId);
    return exact ?? filteredSections[0] ?? MANUAL_SECTIONS[0];
  }, [filteredSections, activeSectionId]);

  useEffect(() => {
    if (contentRef.current) {
      contentRef.current.scrollTop = 0;
    }
  }, [activeSection.id, showShortcuts]);

  if (!isOpen) return null;

  const isLight = appTheme === 'light';
  const isMidnight = appTheme === 'midnight';
  const isNebula = appTheme === 'nebula';
  const bg = isLight ? '#FFFFFF' : isNebula ? '#090D1F' : isMidnight ? '#090D16' : '#111622';
  const sidebarBg = isLight ? '#F8FAFC' : isNebula ? '#060917' : isMidnight ? '#070A12' : '#0D111B';
  const cardBg = isLight ? '#F8FAFC' : isNebula ? '#10162E' : isMidnight ? '#0F1524' : '#161D2C';
  const borderCol = isLight ? '#E2E8F0' : 'rgba(148, 163, 184, 0.16)';
  const textPrimary = isLight ? '#0F172A' : '#E2E8F0';
  const textMuted = isLight ? '#64748B' : '#94A3B8';
  const accent = '#2962FF';
  const ActiveIcon = activeSection.icon;

  return (
    <div
      data-testid="user-manual-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="user-manual-modal-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          setIsOpen(false);
        }
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10045,
        backgroundColor: 'rgba(2, 6, 23, 0.66)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 18,
      }}
    >
      <div
        data-testid="user-manual-modal"
        style={{
          width: 'min(1040px, 96vw)',
          height: 'min(740px, 90vh)',
          backgroundColor: bg,
          border: `1px solid ${borderCol}`,
          borderRadius: 12,
          boxShadow: isLight
            ? '0 24px 64px rgba(15, 23, 42, 0.22)'
            : '0 28px 72px rgba(0, 0, 0, 0.72)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: textPrimary,
          fontFamily: 'var(--font-ui)',
        }}
      >
        {/* Top Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '12px 16px',
            borderBottom: `1px solid ${borderCol}`,
            backgroundColor: sidebarBg,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <div
              style={{
                width: 30,
                height: 30,
                borderRadius: 8,
                background: 'linear-gradient(135deg, #2962FF 0%, #38BDF8 100%)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <BookOpen size={16} color="#FFFFFF" />
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <h2
                  id="user-manual-modal-title"
                  style={{ margin: 0, fontSize: 15, fontWeight: 700, color: textPrimary }}
                >
                  Insiderview User Manual
                </h2>
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    padding: '2px 7px',
                    borderRadius: 999,
                    background: isLight ? '#EFF6FF' : 'rgba(41, 98, 255, 0.18)',
                    color: isLight ? '#1D4ED8' : '#60A5FA',
                    border: `1px solid ${isLight ? '#BFDBFE' : 'rgba(96, 165, 250, 0.25)'}`,
                  }}
                >
                  v{updaterVersion}
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: textMuted }}>
                Complete feature guide for Desktop, Web &amp; Mobile
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '0 10px',
                height: 32,
                width: 'min(260px, 38vw)',
                borderRadius: 8,
                border: `1px solid ${borderCol}`,
                backgroundColor: bg,
              }}
            >
              <Search size={13} color={textMuted} />
              <input
                ref={searchInputRef}
                type="text"
                data-testid="user-manual-search-input"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setShowShortcuts(false);
                }}
                placeholder="Search features (COT, Bubbles, HTF...)"
                style={{
                  border: 'none',
                  outline: 'none',
                  background: 'transparent',
                  color: textPrimary,
                  fontSize: 12,
                  width: '100%',
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear manual search"
                  onClick={() => setSearchQuery('')}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: textMuted,
                    cursor: 'pointer',
                    padding: 0,
                    display: 'inline-flex',
                  }}
                >
                  <X size={13} />
                </button>
              )}
            </div>

            <button
              type="button"
              data-testid="user-manual-shortcuts-btn"
              onClick={() => setShowShortcuts((v) => !v)}
              style={{
                height: 32,
                padding: '0 10px',
                borderRadius: 8,
                border: `1px solid ${showShortcuts ? accent : borderCol}`,
                backgroundColor: showShortcuts
                  ? isLight
                    ? '#EFF6FF'
                    : 'rgba(41, 98, 255, 0.18)'
                  : bg,
                color: showShortcuts ? (isLight ? '#1D4ED8' : '#60A5FA') : textPrimary,
                fontSize: 12,
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                cursor: 'pointer',
              }}
            >
              <Keyboard size={14} />
              <span>Shortcuts</span>
            </button>

            <button
              type="button"
              data-testid="user-manual-close-btn"
              aria-label="Close User Manual"
              onClick={() => setIsOpen(false)}
              style={{
                width: 32,
                height: 32,
                borderRadius: 8,
                border: `1px solid ${borderCol}`,
                backgroundColor: bg,
                color: textMuted,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Body: Left Chapter Navigation + Right Content */}
        <div style={{ display: 'flex', flex: 1, minHeight: 0, overflow: 'hidden' }}>
          {/* Sidebar */}
          <nav
            aria-label="User Manual Chapters"
            style={{
              width: 242,
              flexShrink: 0,
              borderRight: `1px solid ${borderCol}`,
              backgroundColor: sidebarBg,
              overflowY: 'auto',
              padding: '10px 8px',
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
            }}
          >
            {filteredSections.length === 0 ? (
              <div style={{ padding: '16px 10px', fontSize: 12, color: textMuted }}>
                No manual sections matched &ldquo;{searchQuery}&rdquo;.
              </div>
            ) : (
              filteredSections.map((sec) => {
                const Icon = sec.icon;
                const selected = !showShortcuts && activeSection.id === sec.id;
                const isNew = sec.badge.startsWith('NEW');
                return (
                  <button
                    key={sec.id}
                    type="button"
                    data-testid={`manual-nav-${sec.id}`}
                    onClick={() => {
                      setShowShortcuts(false);
                      setActiveSectionId(sec.id);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 9,
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: selected
                        ? `1px solid ${isLight ? '#BFDBFE' : 'rgba(59, 130, 246, 0.35)'}`
                        : '1px solid transparent',
                      backgroundColor: selected
                        ? isLight
                          ? '#EFF6FF'
                          : 'rgba(41, 98, 255, 0.16)'
                        : 'transparent',
                      color: selected ? (isLight ? '#1D4ED8' : '#93C5FD') : textPrimary,
                      fontSize: 12.5,
                      fontWeight: selected ? 700 : 500,
                      textAlign: 'left',
                      cursor: 'pointer',
                      width: '100%',
                    }}
                  >
                    <Icon size={15} color={selected ? accent : textMuted} />
                    <span
                      style={{
                        flex: 1,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {sec.shortTitle}
                    </span>
                    {isNew && (
                      <span
                        style={{
                          fontSize: 9,
                          fontWeight: 700,
                          padding: '1px 5px',
                          borderRadius: 4,
                          backgroundColor: isLight ? '#DCFCE7' : 'rgba(16, 185, 129, 0.18)',
                          color: isLight ? '#15803D' : '#34D399',
                        }}
                      >
                        NEW
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </nav>

          {/* Main Reader Pane */}
          <div
            ref={contentRef}
            data-testid="user-manual-content"
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: '20px 24px 28px',
              display: 'flex',
              flexDirection: 'column',
              gap: 18,
            }}
          >
            {showShortcuts ? (
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
                  <Keyboard size={20} color={accent} />
                  <div>
                    <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                      Keyboard &amp; Chart Mouse Shortcuts
                    </h3>
                    <div style={{ fontSize: 12, color: textMuted }}>
                      Customize additional shortcuts anytime via Top-Right Hotkeys Manager.
                    </div>
                  </div>
                </div>
                <div
                  style={{
                    border: `1px solid ${borderCol}`,
                    borderRadius: 10,
                    overflow: 'hidden',
                  }}
                >
                  {KEYBOARD_SHORTCUTS.map((row, idx) => (
                    <div
                      key={row.keys}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 16,
                        padding: '10px 14px',
                        backgroundColor: idx % 2 === 0 ? cardBg : bg,
                        borderBottom:
                          idx < KEYBOARD_SHORTCUTS.length - 1 ? `1px solid ${borderCol}` : 'none',
                      }}
                    >
                      <kbd
                        style={{
                          fontSize: 11.5,
                          fontWeight: 700,
                          padding: '3px 8px',
                          borderRadius: 6,
                          border: `1px solid ${borderCol}`,
                          backgroundColor: bg,
                          color: isLight ? '#1E3A8A' : '#93C5FD',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {row.keys}
                      </kbd>
                      <span style={{ fontSize: 12.5, color: textPrimary, flex: 1, textAlign: 'right' }}>
                        {row.action}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <>
                {/* Chapter Hero */}
                <div
                  style={{
                    padding: '16px 18px',
                    borderRadius: 10,
                    border: `1px solid ${borderCol}`,
                    backgroundColor: cardBg,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                    <ActiveIcon size={18} color={accent} />
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 800,
                        letterSpacing: '0.06em',
                        padding: '2px 7px',
                        borderRadius: 999,
                        backgroundColor: activeSection.badge.startsWith('NEW')
                          ? isLight
                            ? '#DCFCE7'
                            : 'rgba(16, 185, 129, 0.18)'
                          : isLight
                            ? '#EFF6FF'
                            : 'rgba(41, 98, 255, 0.18)',
                        color: activeSection.badge.startsWith('NEW')
                          ? isLight
                            ? '#15803D'
                            : '#34D399'
                          : isLight
                            ? '#1D4ED8'
                            : '#60A5FA',
                      }}
                    >
                      {activeSection.badge}
                    </span>
                  </div>
                  <h3 style={{ margin: '0 0 4px', fontSize: 19, fontWeight: 700 }}>
                    {activeSection.title}
                  </h3>
                  <div style={{ fontSize: 12.5, color: textMuted, marginBottom: 10 }}>
                    {activeSection.subtitle}
                  </div>
                  <p style={{ margin: 0, fontSize: 13, lineHeight: 1.58, color: textPrimary }}>
                    {activeSection.overview}
                  </p>
                </div>

                {/* Step-by-Step Usage */}
                <div>
                  <div
                    style={{
                      fontSize: 11.5,
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                      color: textMuted,
                      marginBottom: 8,
                    }}
                  >
                    How to Use
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {activeSection.howToUse.map((step) => (
                      <div
                        key={step.title}
                        style={{
                          padding: '11px 14px',
                          borderRadius: 9,
                          border: `1px solid ${borderCol}`,
                          backgroundColor: bg,
                        }}
                      >
                        <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 4 }}>
                          {step.title}
                        </div>
                        <div style={{ fontSize: 12.5, lineHeight: 1.55, color: textMuted }}>
                          {step.detail}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Feature Cards */}
                <div>
                  <div
                    style={{
                      fontSize: 11.5,
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                      color: textMuted,
                      marginBottom: 8,
                    }}
                  >
                    Key Capabilities
                  </div>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))',
                      gap: 10,
                    }}
                  >
                    {activeSection.keyFeatures.map((feat) => (
                      <div
                        key={feat.name}
                        style={{
                          padding: '11px 13px',
                          borderRadius: 9,
                          border: `1px solid ${borderCol}`,
                          backgroundColor: cardBg,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 6,
                            marginBottom: 4,
                          }}
                        >
                          <span style={{ fontSize: 12.5, fontWeight: 700, color: textPrimary }}>
                            {feat.name}
                          </span>
                          {feat.tag && (
                            <span
                              style={{
                                fontSize: 9,
                                fontWeight: 800,
                                padding: '1px 5px',
                                borderRadius: 4,
                                backgroundColor: isLight ? '#DCFCE7' : 'rgba(16, 185, 129, 0.18)',
                                color: isLight ? '#15803D' : '#34D399',
                                flexShrink: 0,
                              }}
                            >
                              {feat.tag}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 12, lineHeight: 1.48, color: textMuted }}>
                          {feat.summary}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Pro Tip */}
                <div
                  style={{
                    padding: '11px 14px',
                    borderRadius: 9,
                    border: `1px solid ${isLight ? '#BFDBFE' : 'rgba(56, 189, 248, 0.28)'}`,
                    backgroundColor: isLight ? '#EFF6FF' : 'rgba(56, 189, 248, 0.08)',
                    fontSize: 12.5,
                    lineHeight: 1.5,
                    color: isLight ? '#1E3A8A' : '#BAE6FD',
                  }}
                >
                  <strong>Pro Tip:</strong> {activeSection.proTip}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

// Keep icon imports referenced for tree-shaking clarity
export const MANUAL_EXTRA_ICONS = { Activity, Bell, Code2 };
