# Insiderview — Complete User Manual (Desktop, Web & Mobile)

> **Version:** `v0.2.0-beta.59` · Windows Desktop, Web PWA & Android Mobile

Welcome to **Insiderview** — an institutional-grade multi-market charting, orderflow, options analytics, macro intelligence (CFTC COT & Economic Calendar), Quant 2.0 backtesting, live broker execution, and journaling platform across **Windows Desktop**, **Web PWA**, and **Android Mobile**.

---

## 1. Workspace Overview & Navigation

- **Multi-Tab Workspace:** Open parallel charts via the Titlebar **`+`** button, or switch workspaces (`Chart`, `Options`, `Scanner`) from the Top Toolbar. **Trading Journal**, **Economic Calendar**, and **COT Report** open in dedicated full-width top tabs.
- **Maximized Chart Layout & Bottom Workspace Dock:** **Paper Trading ▾** (with 1-click Broker Switcher, Equity & Switch Account), **`Scanner ↗`**, **`Option Chain ↗`**, and **`Trading Journal ↗`** are docked cleanly on the bottom bar so the chart canvas uses maximum screen area.
- **Favorite & Custom Timeframes (Cross-System Synced):**
  - Open the Timeframe dropdown to star/unstar built-in intervals (`1m`–`1M`) or add custom intervals (`3h`, `10m`, `23h`, etc.).
  - Unstarring any built-in or custom timeframe immediately removes it from the top bar and syncs across all signed-in devices via Cloud Sync.
  - Deleting a custom timeframe (`×`) removes it from both the dropdown and favorites with zero orphaned buttons.
- **Timezone Selector:** Click the bottom-right clock pill to search and switch across UTC, IST (`UTC+5:30`), Exchange, New York, London, Tokyo, and global timezones.
- **Multi-Monitor Color Linking:** Use the top-right Color dropdown (`Unlinked`, `Blue`, `Green`, `Red`, `Yellow`, `Purple`) to synchronize symbol selection across multiple chart windows/monitors.
- **Themes & Focus Mode:** Switch between **Dark**, **Light**, **Midnight**, and **Nebula** (Deep Cosmic Indigo with Mint-Teal / Electric-Violet candles & Coral-Rose price pill) themes from the top-right Account menu or Mobile Menu; press `Shift + F` for Focus / Zen Mode or `Ctrl + K` for the Command Palette.

---

## 2. Chart Engine, Candles & Price-Axis `+`

- **TradingView-Style Price-Axis `+` Quick Action:** Hover over any price on the right price axis and click **`+`** to immediately create a **Price Alert**, draw a **Horizontal Line**, or place a **Limit / Stop Paper Order** at that exact hovered price level.
- **Last-Candle Anchored Zoom:** Scrolling with the mouse wheel zooms cleanly around the latest candle without drifting price out of the viewport.
- **Forex NY Rollover Fake BID-Spread Spike Filter:** Automatically repairs artificial BID-spread wicks during the low-liquidity Forex NY rollover window (`21:55–22:20 UTC`) across Desktop, Web, and Mobile so auto-scaling stays crisp and readable.
- **TradingView Axis Tick Density:** Clean 8–10 price labels and readable intraday time cadence (`3h`/`4h`) with zero overlapping text.
- **10 Chart Styles:** Candlestick, Hollow Candles, Volume Candles, Line, Footprint, Heikin Ashi, Renko, Range Bars, Line Break, and Point & Figure (`PnF`).
- **ETH / RTH & Compare Overlay:** Toggle **ETH** (Extended 24h) vs **RTH** (Regular cash session) and use **Compare** to overlay benchmark symbols in Rebased or `%` mode.

---

## 3. Big Trade Bubbles (Institutional Volume Engine)

Available in **Chart Overlay** (Desktop & Web) and **Overlays** (Mobile).

- **4 Smart Modes (`⚙` Settings):**
  - **Auto:** Automatically selects Day Mode on `1m–5m` and Swing Mode on `15m–4H+`.
  - **Scalp:** High-frequency raw institutional prints.
  - **Day Mode:** `500ms–2s` directional institutional sweep merge + Rolling **P95** (Top 5%) cutoff + Time-of-Day normalization.
  - **Swing Mode:** Dynamic `ATR` price-bin clustering (`0.05–0.10 × ATR`) + Rolling **P99** (Top 1%) cutoff + `2×` Relative Volume filter.
- **Buyer vs Seller Visual Encoding & Hover Breakdown:**
  - Non-linear square-root/log clamped radius with viewport Top-N LOD and pixel-space collision merging.
  - Solid Green/Red for one-sided aggressive initiative (`|Delta| ≥ 65%`); two-tone split / amber ring for heavy two-sided absorption battle.
  - **Hover any bubble** to see exact **Buy Volume, Sell Volume, Net Delta %, and Trade Count**.
- **Trapped / Absorption Warning Halo:** Post-bubble validation inspects the next 2–3 candles and adds a dashed warning ring when aggressive buyers or sellers get trapped.
- **Key-Level Context Dimming & Swing Institutional Rays:** Optionally highlight bubbles near `VAH / VAL / POC / VWAP` at 100% opacity while dimming chop zones, and extend horizontal rays from Swing mega-bubbles until price cleanly invalidates the zone.

---

## 4. Footprint, Periodic Volume Profile, ATAS Orderflow Trio & V·D·T Triple Profile

- **Liquidity Radar — 5-Venue Wide-Range Ghost-Shadow DOM & Whale Rails (`Indicators` / `Chart Overlays` → Liquidity Radar):**
  - Keeps **95% of your candlestick chart completely clean** while exposing institutional spoofing and deep multi-exchange walls across **±15% price range** (aggregating **Binance, Bybit, OKX, Coinbase & Bitget**):
  - **Ghost-Shadow DOM (Right Edge):** Live resting Bid/Ask bars overlaid on translucent fading Ghost Shadows of recent peak walls (`30s–3m` window) plus zoom-invariant perceptual bar scaling and stacking (`+`) / pulling (`-`) ticks.
  - **Whale-Only Laser Rails & Two-Pass Layering:** Only top canonical-band whale walls render as crisp horizontal rails with wall age timers (`14m`) and non-overlapping priority pills (`❄ ICEBERG` → `⚡ PULLED` → Whale Walls).
  - **Zero-False-Positive Spoof vs Fill Math:** Cross-checks sharp resting drops near price against real executed Time & Sales volume — walls pulled with `<20%` fill trigger fading Amber `⚡ PULLED` alerts, genuinely filled walls (`≥65%` executed) are ignored, and walls absorbing `>115%` of visible peak while reloading highlight as Cyan `❄ ICEBERG`.
- **Right-Dock Institutional Order Book (`Book | DOM`) & Dedicated Time & Sales (`Tape`):**
  - **Order Book (`Book` tab):** Switch seamlessly between **Book** (classic L2 depth ladder with spread, imbalance bar & cumulative depth) and **DOM** (**SuperDOM Price Ladder** with 500-level WebSocket depth + 5-venue outer wings, Bid/Ask resting columns, volume-at-price profile, Session VP, Auto-Center, and 1-click Limit/Market execution).
  - **Time & Sales (`Tape` tab):** Dedicated right-dock live execution tape with aggressive buy/sell color coding, large-print highlighting, and instant symbol synchronization.
- **V·D·T Triple Profile (`v0.2.0-beta.59` — `Indicators` → V·D·T Triple Profile):**
  - Synchronizes **Volume × Delta × Time** profiles across configurable periods (`15m`, `1h`, `4h`, `1D`, `1W`, `1M`, `3M`) with automatic **Triple Confluence** scoring, Low-Volume Node (`LVN`) detection, Volume POC & Time POC markers, and live Footprint delta hydration.
- **ATAS Institutional Orderflow Trio (`v0.2.0-beta.58`):**
  - Combines adaptive ATR-normalized **Big Trade Clusters**, **Absorption Halos**, and **Exhaustion / Sweep Markers** directly on candlesticks without cluttering price action.
- **Advanced Periodic Volume Profile (`Indicators` → Volume Profile → Periodic Volume Profile):**
  - Periods: `15m`, `30m`, `1h`, `2h`, `4h`, `1D`, `1W`, `1M`, `3M` with **Period Multiplier (`1×–12×`)**.
  - Boundary Alignment: `Auto`, `UTC`, `NY Close (17:00 ET)` for Forex, and `IST (09:15)` for NSE India.
  - Full control over Row Size (`10–300`), Value Area `%`, Max Periods, Width `%`, Developing POC/VAH/VAL, and inside/outside VA opacity.
- **Bid × Ask Footprint Engine:** Displays price-level Bid × Ask volumes, POC highlights, and `300%+` Stacked Imbalances with NY/IST daily bucket alignment, fast tail self-heal on forming bars, and full ladder preservation during live ticks.
- **Complete Profile & Orderflow Stack:** `VRVP` (Visible Range), `FRVP` (Fixed Range with 1-click Volume ↔ Delta), `AVP` (Anchored with Volume ↔ Delta), `SVP` (Session), `VDP` (Visible Delta Profile), `CVD`, `Delta Divergence`, `Market Profile (TPO)`, and `Session / Anchored VWAP` (`±1σ/2σ/3σ` bands).

---

## 5. Higher Timeframe (HTF) Candles & Unified Period Separators

- **Higher Timeframe (HTF) Candles (`Chart Overlay` → HTF Candles):**
  - **Single Mode:** Plot the exact timeframe you select (`15m`, `30m`, `1h`, `4h`, `1D`, `1W`, `1M`).
  - **Custom Mode:** Plot up to 3 HTF candles side-by-side (e.g., `1h, 4h, 1D`).
  - **Auto Mode:** Automatically chooses optimal HTF intervals based on the active chart timeframe.
  - Includes live close countdown timer, hover OHLC price tags, optional Open line, and high-contrast Dark/Light theme styling.
- **Unified Period Separators Matrix (`Chart Overlay` → Period Separators):**
  - Configure **Day, Week, Month, and Year** vertical breaks, Open lines, and **Previous Period High/Low** (`PDH/PDL`, `PWH/PWL`, `PMH/PML`, `PYH/PYL`) in one panel with Auto Mode and custom colors, widths, and line styles.

---

## 6. Dedicated Indicator Templates

- Open the dedicated **`Templates ▾`** menu in the Top Toolbar (or **Templates** tab on Mobile) to **Save, Apply, Rename, Star Favorite, and Delete** complete setups.
- Every template captures active Indicators **plus** all Chart Overlays (Big Trade Bubbles + mode, HTF Candles, Periodic/Session/Visible Volume Profile, Period Separators, Economic News, Market Profile) and optionally **Remember Timeframe** & **Remember Chart Type**.
- All templates sync automatically across Desktop, Web, and Mobile via Cloud Sync.

---

## 7. Forex Factory-Style Economic Calendar & Bottom-Chart News Markers

- **Bottom-Chart News Icons (`Chart Overlay` → Economic News):** Compact impact icons pinned neatly at the bottom of the chart with zero cluttered vertical lines. Hover any icon to inspect **Event Title, Currency, Impact, Countdown Timer, Actual, Forecast, and Previous**.
- **Dedicated Full-Tab Economic Calendar (`Right Dock` → Calendar Icon):** Forex Factory-inspired layout with live countdown timers before upcoming events, Date Range picker, Expected Impact filters (`High / Medium / Low / Holiday`), Currency filters (`USD, EUR, GBP, JPY, CAD, AUD, NZD, CHF, CNY`), Event Type filters, and DST-accurate scheduling.

---

## 8. Institutional COT Report (CFTC Commitments of Traders)

- **Dedicated Full-Tab COT Dashboard (`Right Dock` → COT Icon):** Weekly CFTC institutional positioning across Forex Majors, Gold, Silver, Crude Oil, US Indices, and BTC/ETH futures — showing Managed Money / Leveraged Funds / Asset Managers / Commercials Long, Short, Net Position, Weekly Change, Open Interest, and **COT Index (`0–100%`)**.
- **Automatic Institutional Pair Bias & Inversion:** Computes pair bias for Forex symbols and automatically inverts the positioning curve on USD-base pairs (`USDJPY`, `USDCAD`, `USDCHF`) so slope matches chart direction.
- **On-Chart COT Sub-Pane (`Chart Overlay`):** Plots multi-week institutional positioning directly below your candles.

---

## 9. Smooth Multi-Timeframe Sub-Bar (`SUB`) Replay & Position Sizer

- **Smooth Sub-Bar (`SUB`) Bar Replay (`Top Toolbar` → `Replay`):** Select a historical cut-point and enable **`SUB`** mode to replay higher-timeframe candles (`15m`, `1h`, `4h`, `1D`) smoothly wick-by-wick using real lower-timeframe sub-bars (`1m`/`5m`) alongside Paper Trading.
- **TradingView-Exact Long / Short Position Tool:** Target, Entry, and Stop labels use clean transparent styling that appears on hover or selection and auto-hides immediately when clicking the chart.
- **Auto Risk % Position Sizer:** Selecting a Long/Short drawing reveals the Floating Quick Toolbar with Risk % (`0.25%–5%`), automatic Account Equity-based Qty calculation, live `R:R` ratio, `MKT/LMT/STP` badge, and 1-click SL/TP order execution.

---

## 10. Unified 13-Broker Hub, Live Trading Desk & Full-Tab Trading Journal

- **Paper Trading (Bottom Bar → `Trading Panel`):** Dual simulated wallets (**USD** for Crypto/Forex & **INR** for NSE India) with Account Equity, **Switch Account**, and quick risk-sized entries.
- **Unified 13-Broker Hub (`Trading Panel` → `Connect` across Desktop, Web & Mobile):**
  - **Supported Brokers:** **Angel One** (SmartAPI), **Dhan**, **Zerodha**, **Motilal Oswal**, **Groww**, **Sai**, **CoinDCX** (Spot & Futures), **Delta Exchange**, **MetaTrader 5 (MT5)**, **Samco**, **5paisa**, **Upstox**, and **FYERS API v3** (automated TOTP), plus built-in **Paper Trading** and **Community Broker Request Voting**.
  - **Live Trading Desk & Risk Guard:** Full **Order Ticket**, live **Positions / Orders / Holdings** tabs, 1-click **SL / TP Modify**, **Bracket / OCO** presets, **Cancel All** & **Flatten All**, pre-trade **Order Confirmation**, and configurable **Daily Loss Limit & Max Quantity Risk Guard**.
- **Full-Tab Trading Journal (Bottom Bar → `Trading Journal`):** Opens in a dedicated top tab with Manual/Paper/Live trade logging, chart snapshots, Planned Risk & **R-Multiple**, Setup & Emotion analytics, cumulative Equity Curve, and formula-safe CSV export.

---

## 11. Alerts, Python Studio, Insider Pulse, Quant 2.0 & AI Assistant

- **Alerts & Telegram Bot:** Create Price, dynamic **Sloped Trendline / Ray**, and Indicator (`RSI`, `EMA Cross`, `Supertrend Flip`, `VWAP Cross`, `MACD`) alerts with Desktop OS, Mobile Push (FCM), and **Telegram Bot** (`@BotFather` Token + Chat ID) delivery.
- **Insider Pulse (`v0.2.0-beta.55`):** Real-time multi-factor market regime, orderflow delta, and momentum pulse radar across active watchlists.
- **Quant 2.0 Backtest Loop & 1-Prompt Live Strategy Builder (`v0.2.0-beta.57`):**
  - Launch from the AI Assistant footer (`Backtest Loop`) or describe a target-driven strategy in plain English/Hinglish.
  - **3-Step Wizard & 4-Pillar Out-of-Sample Gauntlet:** Interactive Unseen % split, criteria gates (`Profit Factor`, `Win Rate`, `Max DD`, `Sharpe Ratio`), and 0–100 robustness scoring.
  - **Prop Firm Evaluator & 2,000-Run Bootstrap Monte Carlo Stress-Test:** Full **Phase 1 + Phase 2 Verification** simulation for 2-Step challenges, compounded returns, empirical funded-stage payout survival odds, and `0.25x–2x` position-size sweeps.
  - **1-Click Deploy:** Plot winning strategies directly onto the chart or auto-create live Telegram/Desktop alerts.
- **Local Zero-Server Python Studio (`Right Dock` → `</>`):** Author custom indicators and strategy backtests (`ta.ema`, `ta.rsi`, `ta.vwap`, `ta.supertrend`, `ta.crossover`, `plot`, `backtest`) locally without any external server.
- **Dual-Mode AI Assistant & Workers AI Tape Analyst (`Right Dock` → Sparkles Icon):**
  - **Free Normal Mode (No API Key):** Built-in guide for every Insiderview feature, live chart bias & entry/exit plan, Workers AI tape commentary, Trading Journal audit, 1-click **"Mark key levels on this chart"**, and instant Python code templates.
  - **Gemini API Mode:** Add your Google Gemini API key in Settings for live multimodal chart screenshot analysis and custom strategy generation.

---

## 12. Mobile App, Save to Gallery, Cloud Sync & System Health

- **Mobile Chart Share → Save to Gallery:** Tapping Share on Mobile opens a HiDPI chart preview sheet with **1-Click Save to Gallery** (`Pictures/Insiderview` via Android Scoped MediaStore, zero runtime permissions; PNG download on Web) and **Share Chart**.
- **Full Mobile Feature Parity:** Android APK & Web PWA include Big Trade Bubbles, HTF Candles, Period Separators, Economic News Markers, Indicator Templates, Custom Timeframes, Option Chains, and Dual Paper Trading.
- **Two-Way Cloud Sync (`Desktop ↔ Web ↔ Mobile`):** Automatically syncs Drawings, Indicators, Alerts, Watchlists, Dual Paper Accounts (`USD`/`INR`), Indicator Templates, Chart Overlays + Big Trade Bubbles, and Favorite/Custom Timeframes.
- **System Health & Diagnostics (`Bottom-Right System Button`):** Monitor live Render FPS, frame time (ms), GPU WebGL2, RAM, configurable local storage rollover, and export a PII-scrubbed JSON diagnostic bundle.

---

## 13. Privacy, Data Portability (DPDP / GDPR) & Regulatory Disclosures

- **Self-Service Data Export & Account Deletion:** Signed-in users can export all synced workspace records (`GET /api/auth/account/export`) or permanently delete their cloud account and associated tokens/alerts/votes at `/account-delete`.
- **DPDP Act (India) Grievance Officer:** Privacy and data-erasure requests can be submitted via our Grievance Officer contact listed on `/privacy` and `/terms`.
- **SEBI & Hypothetical Backtest Disclaimer:** Insiderview is a technical charting, analytics, backtesting, and self-directed broker-connectivity terminal. It is **not** a SEBI-registered Investment Adviser or Research Analyst, and does not provide personalized investment advice or guaranteed returns. Backtest results, Quant 2.0 scores, Prop Firm evaluations, and Monte Carlo simulations are hypothetical and past/simulated performance does not guarantee future results.

---

## Keyboard & Mouse Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl / Cmd + K` | Open Command Palette (symbols, timeframes, User Manual, commands) |
| `Shift + F` | Toggle Focus / Zen Mode |
| `Ctrl / Cmd + Alt + S` | Copy HiDPI chart snapshot to clipboard |
| `Hover Price Axis → +` | Quick Alert, Horizontal Line, or Limit/Stop Paper Order |
| `Mouse Wheel (Chart)` | Zoom timeline around last candle |
| `Double-Click Price Axis` | Reset vertical Auto Scale |
| `Ctrl / Cmd + Z` / `Y` | Undo / Redo drawings |
| `Delete / Backspace` | Delete selected drawing |
| `Esc` | Cancel drawing placement or close open modal/menu |
