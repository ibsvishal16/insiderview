import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BookOpen,
  Bot,
  CandlestickChart,
  Code2,
  Command,
  Compass,
  Layers,
  Play,
  Radar,
  Search,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import imgWorkspaceOverview from '../../assets/manual/manual-workspace-overview.jpg';
import imgOrderflowSuite from '../../assets/manual/manual-orderflow-suite.jpg';
import imgOptionsScanner from '../../assets/manual/manual-options-scanner.jpg';
import imgExecutionTools from '../../assets/manual/manual-execution-tools.jpg';
import imgPythonAi from '../../assets/manual/manual-python-ai.jpg';

type ManualSectionId =
  | 'overview'
  | 'charting'
  | 'orderflow'
  | 'options'
  | 'scanner'
  | 'dock'
  | 'execution'
  | 'pythonStudio'
  | 'aiAssistant'
  | 'setup';

interface ManualStep {
  title: string;
  detail: string;
}

interface ManualFeatureCard {
  name: string;
  summary: string;
}

interface ManualSection {
  id: ManualSectionId;
  title: string;
  subtitle: string;
  badge: string;
  icon: React.ComponentType<{ size?: number; color?: string }>;
  image: string;
  imageCaption: string;
  overview: string;
  howToUse: ManualStep[];
  keyFeatures: ManualFeatureCard[];
  proTip: string;
}

const KEYBOARD_SHORTCUTS: ReadonlyArray<{ keys: string; action: string }> = [
  { keys: 'Ctrl / Cmd + Alt + S', action: 'Copy live chart screenshot to clipboard' },
  { keys: 'Mouse Wheel (Chart)', action: 'Zoom timeline horizontally in or out' },
  { keys: 'Mouse Wheel (Price Axis)', action: 'Scale price axis vertically; double-click to reset auto-scale' },
  { keys: 'Enter', action: 'Complete multi-point Path drawing or confirm Text label' },
  { keys: 'Delete / Backspace', action: 'Delete currently selected drawing object' },
  { keys: 'Esc', action: 'Cancel active drawing placement or close open popovers/modals' },
  { keys: 'Left Click Drawing', action: 'Open Floating Quick Toolbar (color, width, style, lock, delete)' },
];

const MANUAL_SECTIONS: ReadonlyArray<ManualSection> = [
  {
    id: 'overview',
    title: 'Terminal Overview & Key Features',
    subtitle: 'Complete tour of the 6 core Insiderview Desktop regions & core architecture',
    badge: 'START HERE',
    icon: Compass,
    image: imgWorkspaceOverview,
    imageCaption: '6 Core Regions: (1) Top Command Bar, (2) Left Drawing Tools, (3) Chart Canvas, (4) Right Market Dock, (5) Bottom Paper Trading & Status Bar.',
    overview:
      'Insiderview Desktop is an institutional-grade multi-market charting, orderflow, options analytics, and paper-trading terminal built for Crypto (Binance Spot & Deribit Options), NSE India Equity/F&O (FYERS), and Forex/CFD (Exness). Every workspace stays synchronized in real time via a local Python analytics engine and WebSocket streams.',
    howToUse: [
      {
        title: '1. Switch Workspaces & Multi-Chart Tabs',
        detail: 'Use the Titlebar (+) button to open parallel symbol tabs, or switch between Chart, Options, and Scanner from the Top Command Toolbar.',
      },
      {
        title: '2. Search Any Market Instrument',
        detail: 'Click the Symbol Pill (e.g. SOLUSD / BTCUSDT) in the Top Bar to filter across Crypto Spot/Futures, NSE Stocks/Indices, and Forex pairs, and star favorites directly into your Watchlists.',
      },
      {
        title: '3. Customize Layout & Live UI Style',
        detail: 'Click your User Name pill → UI Design Style to switch live between 6 layout presets (Aura Bento, Quant Cockpit, Zen Floating Canvas, Studio Sidebar, Command Deck, Bento Matrix OS) plus Dark, Light, or Midnight themes.',
      },
    ],
    keyFeatures: [
      { name: 'Real-Time Multi-Feed Engine', summary: 'Live Binance crypto streams, FYERS NSE tick recording, and Exness FX quotes.' },
      { name: 'Institutional Orderflow Suite', summary: 'Bid × Ask Footprint, Footprint (Intrabar), L2 Heatmap, FRVP/SVP/AVP/PVP, and CVD.' },
      { name: 'Dedicated Options & Payoff', summary: 'Live Deribit & NSE Option Chains with IV, Greeks, OI walls, and multi-leg Payoff graphs.' },
      { name: '11-Tool Market Scanner', summary: 'Orderflow Screener, Smart Strike Picker, OI/GEX Walls, FII/DII Flow, Sector Rotation & more.' },
      { name: 'Paper Trading & Bar Replay', summary: 'Practice entries with SL/TP and live unrealized PnL on real-time or historical replayed candles.' },
      { name: 'Python Strategy Tester & Custom Indicators', summary: 'Write sandboxed Python scripts using ta.* functions to plot lines/Delta bars and run multi-year backtests.' },
      { name: 'Dual-Mode Gemini AI Assistant', summary: 'Works both Offline (Normal Mode, no API key) and Live via Google Gemini API with 1-click Load in Python Studio.' },
      { name: 'Offline-Ready Desktop App', summary: 'Local SQLite candle/footprint storage, PNG chart snapshots, and manual/folder .exe updates.' },
    ],
    proTip: 'Press the star icon beside any Timeframe or Chart Type in the Top Bar dropdowns to pin your most-used intervals and views to the quick bar.',
  },
  {
    id: 'charting',
    title: 'Chart Types, Timeframes & Drawings',
    subtitle: '14 chart modes, custom intervals, precision drawing tools & quick toolbar',
    badge: 'CHARTING',
    icon: CandlestickChart,
    image: imgWorkspaceOverview,
    imageCaption: 'Switch between Candlestick, Heikin Ashi, Renko, Range/Volume/Delta Bars, and Footprint modes while annotating with Left Bar tools.',
    overview:
      'Analyze price action using classic OHLC styles, noise-filtering Renko/Range/Volume/Delta bars, or full Footprint orderflow candles. Every drawn annotation persists per symbol/workspace and responds smoothly to zoom, pan, and theme changes.',
    howToUse: [
      {
        title: '1. Select Chart Type & Custom Timeframe',
        detail: 'Open the Chart Type icon in the Top Bar to pick Candlestick, Hollow, Heikin Ashi, Renko, Range/Volume/Delta Bars, or Footprint. Use the Timeframe menu to create custom intervals like 15s, 45m, or 2h.',
      },
      {
        title: '2. Place Drawings & Anchored Tools',
        detail: 'Pick any tool from the Left Drawing Bar: Trendline/Ray/Horizontal Line, Pitchfork/Channel/Fib Retracement, FRVP/FRDP, Anchored VWAP (±σ bands), Long/Short R:R Position, Text, or Trader Stickers.',
      },
      {
        title: '3. Edit Quickly with Magnet & Floating Bar',
        detail: 'Enable Weak/Strong Magnet for automatic OHLC wick snapping. Single-click any finished drawing to adjust colors, thickness, dashed style, clone, lock, or delete from the floating quick toolbar.',
      },
    ],
    keyFeatures: [
      { name: '14 Chart Representations', summary: 'Candlestick, Bar, Line, Area, Baseline, Heikin Ashi, Renko, Range, Volume, Delta & Footprint.' },
      { name: 'Anchored VWAP & Profiles', summary: 'Drop AVP, ADP, or Anchored VWAP from any swing high/low with standard-deviation bands.' },
      { name: 'Long & Short Risk Planner', summary: 'Visual Stop Loss, Target, Risk/Reward ratio, and auto-computed position PnL projection.' },
      { name: 'Chart Settings & Templates', summary: 'Customize candle/wick/grid/watermark colors and save presets for instant reuse.' },
    ],
    proTip: 'Double-click the right Price Scale anytime to snap the chart back to automatic vertical scaling after manual vertical dragging.',
  },
  {
    id: 'orderflow',
    title: 'Footprint, Heatmap & Volume Profiles',
    subtitle: 'Reading institutional absorption, imbalances, resting L2 walls & POCs',
    badge: 'ORDERFLOW PRO',
    icon: Layers,
    image: imgOrderflowSuite,
    imageCaption: 'Orderflow Suite: Bid × Ask Footprint cells with yellow POC & stacked imbalances, L2 Liquidity Heatmap slabs, Volume Profile, and CVD.',
    overview:
      'See inside every candle instead of guessing from price alone. Insiderview combines real-time trade classification (taker buy vs taker sell), tick-level footprint clusters, Level-2 resting order book depth heatmaps, and multi-session Volume/Delta Profiles.',
    howToUse: [
      {
        title: '1. Activate Footprint or Footprint (Intrabar)',
        detail: 'In the Top Bar Chart Type selector, choose Footprint (profile beside candle) or Footprint (Intrabar) (Bid × Ask clusters aligned around candle). Zoom in to reveal numeric cell volumes and Bar Stats footer.',
      },
      {
        title: '2. Configure Orderflow Signals (⚙️)',
        detail: 'Click the Settings icon on the top-left Footprint pill to customize Imbalance Ratio (2x–5x), Stacked Imbalance zones, POC highlight, Naked POC (nPOC), Absorption (ABS), Exhaustion (EXH), Unfinished Business (UB), and Bar Stats rows.',
      },
      {
        title: '3. Toggle L2 Liquidity Heatmap',
        detail: 'Open Right Dock → Layers and turn on Liquidity Heatmap. Cyan/emerald slabs mark resting Bid support and amber/red slabs mark Ask resistance, with live Wall Age (⏱) and ABSORB / PULLED cues.',
      },
    ],
    keyFeatures: [
      { name: 'Bid × Ask, Volume & Delta Modes', summary: 'Switch cell styling between Bid×Ask split, Total Volume histogram, or Signed Delta strength.' },
      { name: 'Stacked Imbalances & nPOC', summary: 'Auto-extends unmitigated institutional S/R zones and Naked POC lines forward in price.' },
      { name: 'Bookmap-Style L2 Heatmap', summary: 'Zoom-invariant price bucketing, anti-spoof Min Wall Age filter, and Fresh Wall dashed cues.' },
      { name: 'FRVP / SVP / PVP / AVP', summary: 'Session, Periodic, Fixed-Range, and Anchored Volume/Delta profiles with Value Area (70%) shading.' },
    ],
    proTip: 'Use the Anti-Spoof filter (Min Wall Age = 30s or 120s) in the Heatmap HUD settings to hide fleeting spoof orders and focus only on persistent institutional walls.',
  },
  {
    id: 'options',
    title: 'Options Terminal & Strategy Payoff',
    subtitle: 'Live Greeks, IV surface, OI walls & interactive multi-leg payoff curves',
    badge: 'OPTIONS',
    icon: Activity,
    image: imgOptionsScanner,
    imageCaption: 'Options Chain strike ladder with Call/Put OI & Greeks paired with visual Expiry Strategy Payoff curves and Breakeven analytics.',
    overview:
      'Trade Crypto Options (Deribit BTC/ETH/SOL) and Indian NSE Index/Stock Options (NIFTY, BANKNIFTY, FINNIFTY & F&O equities via FYERS) from a unified Options workspace built for fast strike selection and risk modeling.',
    howToUse: [
      {
        title: '1. Open the Options Workspace',
        detail: 'Click Options in the Top Navigation Bar. Pick your underlying (BTC, ETH, NIFTY, BANKNIFTY, etc.) and select an Expiry date from the top strip.',
      },
      {
        title: '2. Inspect Strike OI, IV & Greeks',
        detail: 'Compare Call vs Put Open Interest bars, Change in OI, Implied Volatility (IV%), Delta, Gamma, Theta, Vega, and Bid/Ask quotes centered automatically around the ATM strike.',
      },
      {
        title: '3. Build & Simulate Payoffs',
        detail: 'Head to Scanner → Strategy Payoff (or Smart Strike Picker) to load Bull Call Spread, Straddle, Strangle, Iron Condor, or custom multi-leg positions and inspect Max Profit, Max Loss, Breakevens, and expiry P&L curve.',
      },
    ],
    keyFeatures: [
      { name: 'ATM-Centered Chain Ladder', summary: 'Instant strike filtering around spot price with Call/Put side-by-side metrics.' },
      { name: '1-Click Strike Charting', summary: 'Launch any individual Call or Put option contract directly on the main chart canvas.' },
      { name: 'Multi-Leg Payoff Builder', summary: 'Combine Buy/Sell Call & Put legs across strikes with live Greeks & payoff curves.' },
      { name: 'NSE & Crypto Coverage', summary: 'Unified support for Deribit crypto options and FYERS NSE derivatives.' },
    ],
    proTip: 'Use Smart Strike Picker when you already have a directional view (Bullish/Bearish) and fixed capital budget — it ranks liquid strikes automatically.',
  },
  {
    id: 'scanner',
    title: '11-Tool Market Scanner Suite',
    subtitle: 'Live Orderflow Screener, NSE Movers, GEX Walls, FII/DII & Sector Rotation',
    badge: 'SCANNER',
    icon: Radar,
    image: imgOptionsScanner,
    imageCaption: 'Scanner Workspace: Scan Crypto (Binance) & NSE F&O for real-time orderflow signals, OI/GEX walls, FII/DII flows, and Sector Rotation.',
    overview:
      'Skip manual chart flipping. The dedicated Scanner workspace runs 11 specialized market screeners across Crypto and Indian NSE F&O markets, linking every detected signal directly back to a chart or option strike.',
    howToUse: [
      {
        title: '1. Open Scanner & Pick a Module',
        detail: 'Click Scanner in the Top Bar and select any tool from the left list: Orderflow Screener, Smart Strike Picker, Strategy Payoff, NSE Top 10 Movers, OI & GEX Wall Scanner, FII/DII Flow, Sector Rotation, F&O Buildup, Delivery % + Vol, F&O Ban & MWPL, or Results & Events.',
      },
      {
        title: '2. Run Live Orderflow Screening',
        detail: 'Select Orderflow Screener, toggle Crypto (Binance) or NSE F&O, filter by Stacked Imbalance, Absorption, CVD Divergence, L2 Wall, or Pace Burst, and click Scan Live.',
      },
      {
        title: '3. Jump Straight to Action',
        detail: 'Click Footprint Chart on any Orderflow Screener row or Strikes on NSE scanners to jump straight to that symbol chart or Smart Strike Picker.',
      },
    ],
    keyFeatures: [
      { name: 'Live Orderflow Screener', summary: 'Detects stacked imbalances, absorption, CVD divergence, resting L2 walls, and pace spikes.' },
      { name: 'OI & GEX Wall Scanner', summary: 'Surfaces heavy Call/Put Open Interest walls acting as magnetic targets or barriers.' },
      { name: 'FII/DII & Sector Rotation', summary: 'Tracks institutional net cash/F&O positioning alongside India VIX & sectoral rotation.' },
      { name: 'F&O Buildup, Delivery & Ban', summary: 'Identifies Long Buildup, Short Covering, high Delivery% accumulation, and MWPL ban alerts.' },
    ],
    proTip: 'For NSE Orderflow Screener, keep an NSE symbol chart open with FYERS live feed connected so the local SQLite footprint recorder captures real tick clusters.',
  },
  {
    id: 'dock',
    title: 'Right Dock: Watchlist, Indicators, DOM & Alerts',
    subtitle: 'Managing watchlists, technical indicators, Order Book, Tape & chart Layers',
    badge: 'RIGHT DOCK',
    icon: Sparkles,
    image: imgWorkspaceOverview,
    imageCaption: 'Right Vertical Dock provides instant access to List (Watchlists), Alerts, Indicators, Book (L2 DOM), Time & Sales, and Layers.',
    overview:
      'The collapsible, drag-resizable Right Market Dock keeps market breadth, technical indicators, real-time Level-2 order depth, trade tape, alerts, and visual overlay toggles one click away without cluttering the chart.',
    howToUse: [
      {
        title: '1. Organize Multi-Asset Watchlists (List)',
        detail: 'Create custom watchlist folders, switch between card and table columns, or load preset Crypto/Forex/Indian watchlists. Drag the left border of the dock to resize it cleanly.',
      },
      {
        title: '2. Add Technical & Orderflow Indicators',
        detail: 'Click Indicators to search and add EMA, SMA, RSI, MACD, Bollinger Bands, SuperTrend, VWAP, Session VWAP, CVD, Open Interest, Volume Bubbles, Market Sessions, or TPO Market Profile.',
      },
      {
        title: '3. Monitor DOM, Time & Sales, Alerts & Layers',
        detail: 'Inspect live bids/asks in Book, filter large prints in Time and Sales, create price Alerts, and toggle chart overlays (Heatmap, Profiles, Grid, Sessions) inside Layers.',
      },
    ],
    keyFeatures: [
      { name: 'Smart Watchlists', summary: 'Multi-collection symbol lists with live % change, table/card layout, and quick add (+).' },
      { name: 'Full Indicator Engine', summary: 'Overlay & oscillator indicators with independent settings modals and color styling.' },
      { name: 'L2 Book & Trade Tape', summary: 'Real-time order book depth ladder and time-stamped aggressor Time & Sales feed.' },
      { name: 'Persistent Price Alerts', summary: 'Desktop alert triggers with audio/modal notifications when target prices cross.' },
    ],
    proTip: 'Use Layers → Profile Mode to switch between Session Volume Profile (SVP) and Periodic Profile (PVP) without adding extra scripts.',
  },
  {
    id: 'execution',
    title: 'Bar Replay, Paper Trading & Snapshots',
    subtitle: 'Risk-free simulated execution, historical replay practice & split grids',
    badge: 'EXECUTION',
    icon: Play,
    image: imgExecutionTools,
    imageCaption: 'Execution Tools: Buy/Sell quick ticket, Paper Trading Positions & PnL bar, Bar Replay player, Multi-Chart Splits, and UI Styles.',
    overview:
      'Test setups in real market conditions or rewind history with zero capital risk. Combined with multi-chart split views and instant PNG snapshots, you can execute, journal, and review trades smoothly.',
    howToUse: [
      {
        title: '1. Place Simulated Paper Orders',
        detail: 'Use the floating Buy / Sell widget on the chart (or open the bottom Paper Trading drawer) to submit Market, Limit, or Stop orders with Stop Loss and Take Profit levels.',
      },
      {
        title: '2. Practice with Bar Replay',
        detail: 'Click Replay in the Top Toolbar, then click any historical bar on the chart. Use Play, Pause, Step Forward, and Speed controls in the Replay bar to step through candles and place paper trades.',
      },
      {
        title: '3. Split Layouts & Chart Snapshots',
        detail: 'Click the Layout icon in the Top Bar for 1x, 2x, 3x, or 4x multi-chart grids. Use User Name → Chart Snapshot (or Ctrl+Alt+S) to download or copy a crisp PNG screenshot.',
      },
    ],
    keyFeatures: [
      { name: 'Full Paper Trading Desk', summary: 'Tracks open positions, unrealized/realized PnL, order history, and account equity reset.' },
      { name: 'Interactive Bar Replay', summary: 'Rewind candlesticks, orderflow footprints, and L2 heatmap snapshots to test timing.' },
      { name: 'Synced Multi-Chart Splits', summary: 'Compare multiple timeframes or symbols simultaneously in 2x, 3x, or 4x workspace layouts.' },
      { name: '1-Click PNG Snapshots', summary: 'Instant chart export via Download (.PNG) or Clipboard Copy for trade journaling.' },
    ],
    proTip: 'You can reset or inspect your simulated equity anytime from the bottom Paper Trading panel without affecting any live broker credentials.',
  },
  {
    id: 'pythonStudio',
    title: 'Python Strategy Tester & Custom Indicators',
    subtitle: 'Write Python indicators (Line & Delta Bars), run Days/Months/Years backtests & view equity curves',
    badge: 'PYTHON STUDIO',
    icon: Code2,
    image: imgPythonAi,
    imageCaption: 'Python Script Studio & Strategy Backtester: Code editor with ta.* helpers, Days/Months/Years history range, Delta histogram bars & equity metrics.',
    overview:
      'Build custom technical/orderflow indicators and full trading strategies directly in Python without leaving the terminal. Scripts run inside a secure AST-verified local sandbox with preloaded OHLCV + Delta arrays (`open`, `high`, `low`, `close`, `volume`, `delta`, `time`) and built-in `ta.*` helpers.',
    howToUse: [
      {
        title: '1. Open Python Script Studio & Pick Mode',
        detail: 'Click Python Strategy Tester in the bottom bar (or Indicators → Open Python Studio). Choose Custom Indicator mode to plot overlays/Delta Bars on the chart, or Strategy Backtest mode to simulate entries, exits, fees, and equity curves.',
      },
      {
        title: '2. Select Template, Write Python & Choose Backtest Range',
        detail: 'Load ready templates (EMA Crossover Strategy, Delta Bars Histogram, Supertrend + VWAP) or write custom code. Use the Backtest History Range strip to pick Chart, 1M, 3M, 6M, 1Y, Custom Length (Days / Months / Years), or Custom Start/End Dates — historical candles backfill automatically.',
      },
      {
        title: '3. Compile / Run, Inspect Results & Clear Anytime',
        detail: 'Click Compile & Run Script to plot lines/histograms (`plot_type="line"` or `"bar"`) and Buy/Sell signal arrows directly on the live chart, then review Summary Metrics (Net PnL, Win Rate, Max Drawdown, Sharpe), Trade List, and Equity Curve. Use Clear to wipe the editor or Clear Chart to remove plotted Python overlays.',
      },
    ],
    keyFeatures: [
      { name: 'Custom Line & Delta Bar Plots', summary: 'Render overlays or lower-pane colored histograms like Delta Bars (`plot("Delta", delta, plot_type="bar")`).' },
      { name: 'Multi-Range Strategy Backtester', summary: 'Backtest over Days, Months, or Years with configurable Initial Capital, Fee bps, Slippage bps, Stop Loss & Take Profit.' },
      { name: 'Built-in `ta.*` Sandbox API', summary: 'Use `ta.sma`, `ta.ema`, `ta.rsi`, `ta.vwap`, `ta.atr`, `ta.macd`, `ta.bollinger`, `ta.supertrend`, `ta.crossover`, and `ta.crossunder` safely.' },
      { name: 'Save, Toggle & Manage Scripts', summary: 'Save scripts to local SQLite, toggle chart overlay visibility per script, or jump into Ask Gemini AI to generate new code.' },
    ],
    proTip: 'Click the Built-in API Docs button inside Python Studio anytime to view copy-ready `plot()`, `signal()`, `backtest()`, and `ta.*` signatures.',
  },
  {
    id: 'aiAssistant',
    title: 'Gemini AI Assistant (API + Normal Mode)',
    subtitle: 'Software training, live chart context help & 1-click Python code generation with or without an API key',
    badge: 'GEMINI AI',
    icon: Bot,
    image: imgPythonAi,
    imageCaption: 'Dual-Mode Gemini AI Assistant: Switch seamlessly between Normal (No API Key) offline mode, Google Gemini API mode, or Open Gemini Web.',
    overview:
      'Your built-in Insiderview Copilot helps you learn any terminal feature and write working Python indicators or backtest strategies. It works in two modes so you are never blocked: zero-key Normal Mode works out of the box offline, while Gemini API Mode connects directly to Google Gemini models with your API key.',
    howToUse: [
      {
        title: '1. Launch Gemini AI from User Menu, Bottom Strip or Python Studio',
        detail: 'Open via User Name → Gemini AI Assistant, the Gemini AI pill on the bottom bar, or Ask Gemini AI inside Python Script Studio. Your active Symbol, Timeframe, Chart Type, and enabled indicators attach automatically as context.',
      },
      {
        title: '2. Use Normal Mode (No API Key) or Gemini API Mode',
        detail: 'In Normal (No API Key) mode, ask how tools work (Footprint, Heatmap, Options, Scanner) or ask for runnable Python scripts (EMA Crossover, Delta Bars, RSI+VWAP) — or click Open Gemini Web to copy a pre-formatted chart prompt and open gemini.google.com free. For live cloud Gemini API answers, switch to Gemini API, open API Settings, paste your AIza... key, select a model (gemini-2.5-flash / gemini-2.5-pro / gemini-2.0-flash), and Save.',
      },
      {
        title: '3. Load Generated Code into Python Studio in 1 Click',
        detail: 'Whenever the assistant returns Python indicator or strategy code, click Load in Python Studio on the code card to open the editor pre-filled with that script — then simply click Compile & Run.',
      },
    ],
    keyFeatures: [
      { name: 'Zero-Key Normal Offline Mode', summary: 'Built-in Insiderview trainer + runnable Python generator for EMA Crossover, Delta Bars, RSI+VWAP & Bollinger strategies.' },
      { name: 'Google Gemini API Integration', summary: 'Supports `gemini-2.5-flash`, `gemini-2.5-pro`, and `gemini-2.0-flash` with encrypted/masked local SQLite key storage.' },
      { name: 'Open Gemini Web Helper', summary: 'Copies your live symbol, timeframe, active indicators & Python sandbox API docs to clipboard and opens Gemini Web.' },
      { name: '1-Click Load in Python Studio', summary: 'Transfers AI-generated indicator or strategy scripts directly into Python Studio without manual copy-paste.' },
    ],
    proTip: 'Use the Quick Ask chips at the top of the Gemini AI window for instant Footprint/Heatmap guides or starter Python scripts.',
  },
  {
    id: 'setup',
    title: 'Brokers, Updates & Keyboard Shortcuts',
    subtitle: 'FYERS, Exness & Crypto feeds, offline .exe updates & power shortcuts',
    badge: 'SETUP & KEYS',
    icon: Settings,
    image: imgExecutionTools,
    imageCaption: 'Configure FYERS (NSE India) and Exness (Forex) under Broker Connections, manage offline updates, and master keyboard shortcuts.',
    overview:
      'Crypto market feeds from Binance work immediately without API keys. Connect FYERS for Indian NSE stocks/indices/options, or Exness for Forex pairs, and keep the app updated offline or from a shared folder.',
    howToUse: [
      {
        title: '1. Connect FYERS (Indian NSE) or Exness (Forex)',
        detail: 'Click your User Name pill → Broker Connections → choose FYERS Indian Market Settings or Exness Forex Settings, save credentials/OAuth, and test connection.',
      },
      {
        title: '2. GitHub Auto-Updates & Offline Installer',
        detail: 'Open User Name → App Updates & Version. Enter your GitHub repo (owner/repo) and click Save & Check so every new GitHub Release shows an in-app notification badge/toast with 1-click download & install (plus optional Local Folder or Manual .exe install).',
      },
      {
        title: '3. Master Speed Shortcuts',
        detail: 'Combine mouse-wheel price/time zooming with Enter, Delete, Esc, and Ctrl+Alt+S shortcuts listed in the table below for rapid charting.',
      },
    ],
    keyFeatures: [
      { name: 'Zero-Key Crypto Feeds', summary: 'Binance Spot and Deribit Futures & Options public REST & WebSocket streams active immediately.' },
      { name: 'FYERS NSE Integration', summary: 'Live Indian NSE equities, index charts, option chains, and local footprint tick recording.' },
      { name: 'Exness Forex/CFD Bridge', summary: 'Dedicated MT5/API settings panel for Forex & commodity quote feeds.' },
      { name: 'Offline Folder & .EXE Updater', summary: 'Works cleanly without cloud dependency—verify version, SHA/size, and run installer safely.' },
    ],
    proTip: 'All broker credentials and session tokens stay protected in the local backend/Electron boundary—never exposed to browser webviews.',
  },
];

export const UserManualModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isUserManualModalOpen);
  const setIsOpen = useAppStore((s) => s.setUserManualModalOpen);
  const setPythonStudioOpen = useAppStore((s) => s.setPythonStudioOpen);
  const setAiAssistantOpen = useAppStore((s) => s.setAiAssistantOpen);
  const appTheme = useAppStore((s) => s.appTheme);
  const isLight = appTheme === 'light';

  const [activeId, setActiveId] = useState<ManualSectionId>('overview');
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, setIsOpen]);

  const filteredSections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return MANUAL_SECTIONS;
    return MANUAL_SECTIONS.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.subtitle.toLowerCase().includes(q) ||
        s.overview.toLowerCase().includes(q) ||
        s.howToUse.some((st) => st.title.toLowerCase().includes(q) || st.detail.toLowerCase().includes(q)) ||
        s.keyFeatures.some((f) => f.name.toLowerCase().includes(q) || f.summary.toLowerCase().includes(q)),
    );
  }, [searchQuery]);

  const activeSection = useMemo(
    () =>
      filteredSections.find((s) => s.id === activeId) ??
      filteredSections[0] ??
      MANUAL_SECTIONS[0],
    [filteredSections, activeId],
  );

  if (!isOpen) return null;

  const palette = {
    overlay: isLight ? 'rgba(15, 23, 42, 0.45)' : 'rgba(2, 6, 23, 0.78)',
    bg: isLight ? '#FFFFFF' : '#0F1629',
    sidebarBg: isLight ? '#F8FAFC' : '#0B1020',
    cardBg: isLight ? '#F8FAFC' : '#161F36',
    border: isLight ? '#E2E8F0' : 'rgba(148, 163, 184, 0.16)',
    text: isLight ? '#0F172A' : '#F1F5F9',
    subText: isLight ? '#475569' : '#94A3B8',
    accent: '#2962FF',
    accentSoft: isLight ? 'rgba(41, 98, 255, 0.10)' : 'rgba(41, 98, 255, 0.18)',
  };

  return (
    <div
      data-testid="user-manual-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Insiderview Desktop User Manual"
      onClick={(e) => {
        if (e.target === e.currentTarget) setIsOpen(false);
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1300,
        background: palette.overlay,
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <div
        data-testid="user-manual-modal"
        style={{
          width: 'min(1040px, 95vw)',
          height: 'min(760px, 90vh)',
          background: palette.bg,
          border: `1px solid ${palette.border}`,
          borderRadius: 12,
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.55)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: palette.text,
        }}
      >
        {/* Top Modal Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 18px',
            borderBottom: `1px solid ${palette.border}`,
            background: palette.sidebarBg,
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 32,
                height: 32,
                borderRadius: 8,
                background: palette.accentSoft,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <BookOpen size={17} color="#38BDF8" />
            </div>
            <div>
              <div style={{ fontSize: 15, fontWeight: 600 }}>Insiderview Desktop — Complete User Manual</div>
              <div style={{ fontSize: 11.5, color: palette.subText }}>
                Step-by-step guide, visual diagrams &amp; key features for every tool
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '5px 10px',
                borderRadius: 6,
                border: `1px solid ${palette.border}`,
                background: palette.bg,
                width: 220,
              }}
            >
              <Search size={14} color={palette.subText} />
              <input
                type="text"
                data-testid="user-manual-search"
                placeholder="Search feature or tool..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{
                  border: 'none',
                  outline: 'none',
                  background: 'transparent',
                  color: palette.text,
                  fontSize: 12,
                  width: '100%',
                }}
              />
            </div>

            <button
              type="button"
              data-testid="user-manual-close-btn"
              aria-label="Close User Manual"
              onClick={() => setIsOpen(false)}
              style={{
                border: `1px solid ${palette.border}`,
                background: palette.bg,
                color: palette.subText,
                width: 30,
                height: 30,
                borderRadius: 6,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Body: Left Chapter Rail + Right Detailed Content */}
        <div style={{ flex: 1, display: 'flex', minHeight: 0, overflow: 'hidden' }}>
          {/* Left Navigation */}
          <nav
            aria-label="Manual Chapters"
            style={{
              width: 255,
              flexShrink: 0,
              borderRight: `1px solid ${palette.border}`,
              background: palette.sidebarBg,
              padding: 10,
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            {filteredSections.length === 0 ? (
              <div style={{ padding: 12, fontSize: 12, color: palette.subText }}>
                No matching guide section found.
              </div>
            ) : (
              filteredSections.map((sec, idx) => {
                const Icon = sec.icon;
                const isActive = activeSection.id === sec.id;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    data-testid={`manual-nav-${sec.id}`}
                    onClick={() => setActiveId(sec.id)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 9,
                      width: '100%',
                      padding: '9px 10px',
                      borderRadius: 7,
                      border: `1px solid ${isActive ? palette.accent : 'transparent'}`,
                      background: isActive ? palette.accentSoft : 'transparent',
                      color: isActive ? palette.text : palette.subText,
                      cursor: 'pointer',
                      textAlign: 'left',
                      transition: 'all 0.12s ease',
                    }}
                  >
                    <Icon size={15} color={isActive ? '#38BDF8' : palette.subText} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 12.5, fontWeight: isActive ? 600 : 400, lineHeight: 1.25 }}>
                        {idx + 1}. {sec.title}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </nav>

          {/* Right Reading Pane */}
          <div
            data-testid="user-manual-content"
            style={{
              flex: 1,
              minWidth: 0,
              overflowY: 'auto',
              padding: '20px 24px 28px',
              display: 'flex',
              flexDirection: 'column',
              gap: 18,
            }}
          >
            {/* Title + Badge */}
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <span
                  style={{
                    display: 'inline-block',
                    fontSize: 10,
                    fontWeight: 600,
                    letterSpacing: '0.06em',
                    padding: '2px 8px',
                    borderRadius: 999,
                    background: palette.accentSoft,
                    color: '#38BDF8',
                    marginBottom: 6,
                  }}
                >
                  {activeSection.badge}
                </span>
                <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600 }}>{activeSection.title}</h2>
                <p style={{ margin: '4px 0 0', fontSize: 13, color: palette.subText }}>
                  {activeSection.subtitle}
                </p>
              </div>
              {activeSection.id === 'pythonStudio' && (
                <button
                  type="button"
                  data-testid="manual-launch-python-studio-btn"
                  onClick={() => {
                    setIsOpen(false);
                    setPythonStudioOpen(true, 'backtest');
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '7px 12px',
                    borderRadius: 7,
                    border: 'none',
                    background: '#0284C7',
                    color: '#FFFFFF',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <Code2 size={14} />
                  <span>Open Python Studio</span>
                </button>
              )}
              {activeSection.id === 'aiAssistant' && (
                <button
                  type="button"
                  data-testid="manual-launch-ai-assistant-btn"
                  onClick={() => {
                    setIsOpen(false);
                    setAiAssistantOpen(true);
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '7px 12px',
                    borderRadius: 7,
                    border: 'none',
                    background: '#059669',
                    color: '#FFFFFF',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <Bot size={14} />
                  <span>Open Gemini AI</span>
                </button>
              )}
            </div>

            {/* Visual Guide Illustration */}
            <figure
              style={{
                margin: 0,
                borderRadius: 10,
                overflow: 'hidden',
                border: `1px solid ${palette.border}`,
                background: '#080c16',
              }}
            >
              <img
                src={activeSection.image}
                alt={activeSection.title}
                data-testid={`manual-image-${activeSection.id}`}
                style={{
                  display: 'block',
                  width: '100%',
                  maxHeight: 290,
                  objectFit: 'cover',
                }}
              />
              <figcaption
                style={{
                  padding: '8px 12px',
                  fontSize: 11.5,
                  color: '#94A3B8',
                  borderTop: `1px solid ${palette.border}`,
                  background: isLight ? '#F1F5F9' : '#0B1020',
                }}
              >
                {activeSection.imageCaption}
              </figcaption>
            </figure>

            {/* Overview */}
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 8,
                background: palette.cardBg,
                border: `1px solid ${palette.border}`,
                fontSize: 13,
                lineHeight: 1.55,
              }}
            >
              {activeSection.overview}
            </div>

            {/* How to Use Step-by-Step */}
            <div>
              <h3 style={{ margin: '0 0 10px', fontSize: 14, fontWeight: 600 }}>How to Use</h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {activeSection.howToUse.map((step) => (
                  <div
                    key={step.title}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 8,
                      border: `1px solid ${palette.border}`,
                      background: palette.cardBg,
                    }}
                  >
                    <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 3 }}>{step.title}</div>
                    <div style={{ fontSize: 12.5, color: palette.subText, lineHeight: 1.5 }}>{step.detail}</div>
                  </div>
                ))}
              </div>
            </div>

            {/* Key Features */}
            <div>
              <h3 style={{ margin: '0 0 10px', fontSize: 14, fontWeight: 600 }}>Key Features</h3>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                  gap: 10,
                }}
              >
                {activeSection.keyFeatures.map((feat) => (
                  <div
                    key={feat.name}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 8,
                      border: `1px solid ${palette.border}`,
                      background: palette.cardBg,
                    }}
                  >
                    <div style={{ fontSize: 12.5, fontWeight: 600, color: '#38BDF8', marginBottom: 4 }}>
                      {feat.name}
                    </div>
                    <div style={{ fontSize: 12, color: palette.subText, lineHeight: 1.45 }}>
                      {feat.summary}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Shortcuts Table (in Setup & Shortcuts tab) */}
            {activeSection.id === 'setup' && (
              <div>
                <h3
                  style={{
                    margin: '0 0 10px',
                    fontSize: 14,
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <Command size={15} color="#38BDF8" />
                  <span>Keyboard &amp; Mouse Shortcuts</span>
                </h3>
                <div
                  style={{
                    borderRadius: 8,
                    border: `1px solid ${palette.border}`,
                    overflow: 'hidden',
                  }}
                >
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                    <tbody>
                      {KEYBOARD_SHORTCUTS.map((sc) => (
                        <tr key={sc.keys} style={{ borderBottom: `1px solid ${palette.border}` }}>
                          <td style={{ padding: '8px 12px', width: '36%', fontWeight: 600 }}>
                            <code
                              style={{
                                padding: '2px 7px',
                                borderRadius: 4,
                                background: palette.accentSoft,
                                color: '#38BDF8',
                                fontSize: 11.5,
                              }}
                            >
                              {sc.keys}
                            </code>
                          </td>
                          <td style={{ padding: '8px 12px', color: palette.subText }}>{sc.action}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Pro Tip */}
            <div
              style={{
                padding: '10px 14px',
                borderRadius: 8,
                border: '1px solid rgba(16, 185, 129, 0.35)',
                background: 'rgba(16, 185, 129, 0.08)',
                fontSize: 12.5,
                lineHeight: 1.5,
              }}
            >
              <strong style={{ color: '#10B981' }}>Pro Tip: </strong>
              <span>{activeSection.proTip}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
