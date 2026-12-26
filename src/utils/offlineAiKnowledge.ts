import { checkClientSecurityGuardrail } from './aiSecurityGuard';

export interface OfflineAiChartContext {
  symbol?: string;
  timeframe?: string;
  chartType?: string;
  candleCount?: number;
  activeIndicators?: string[];
  liveSnapshotText?: string;
  positionsSummary?: string;
  journalSummary?: string;
}

export interface OfflineAiReply {
  ok: true;
  modeUsed: 'normal';
  blockedBySecurity?: boolean;
  reply: string;
  suggestedCode: string | null;
  suggestedMode: 'indicator' | 'backtest';
  followUps: string[];
  requiresApiKey?: boolean;
}

interface KnowledgeTopic {
  id: string;
  title: string;
  keywords: readonly string[];
  phrases?: readonly string[];
  answer: string;
  followUps: readonly string[];
  suggestedCode?: string | null;
  suggestedMode?: 'indicator' | 'backtest';
}

export const WELCOME_FOLLOW_UPS: readonly string[] = [
  'Big Trade Bubbles kaise kaam karte hain?',
  'COT Report & Institutional Bias kaise dekhein?',
  'Economic Calendar & News Icons guide',
  'HTF Candles, Period Separators & Templates',
  'Price-Axis + & Sub-Bar Replay kaise use karein?',
  'Show all features',
];

const OFFLINE_TOPICS: readonly KnowledgeTopic[] = [
  {
    id: 'delta_code',
    title: 'Delta Bars Python Indicator Code',
    phrases: ['delta bar', 'delta code', 'delta python'],
    keywords: ['delta', 'code', 'python', 'indicator', 'script'],
    suggestedMode: 'indicator',
    suggestedCode:
      'bar_delta = delta\ndelta_ema = ta.ema(bar_delta, 14)\nplot(bar_delta, name="Delta Bars", plot_type="bar", up_color="#089981", down_color="#F23645", overlay=False)\nplot(delta_ema, name="Delta EMA 14", color="#FACC15", width=2, overlay=False)\n',
    answer:
      'Yeh raha **Delta Bars + 14 EMA** Python indicator template — neeche **"Load in Python Studio"** click karke seedha chart par plot kar sakte hain.',
    followUps: ['EMA crossover strategy ka python code do', 'Footprint & Imbalance kaise dekhein?'],
  },
  {
    id: 'ema_strategy_code',
    title: 'EMA Crossover Python Backtest Strategy',
    phrases: ['ema crossover', 'ema strategy', 'crossover code'],
    keywords: ['ema', 'cross', 'crossover', 'strategy', 'backtest', 'code', 'python'],
    suggestedMode: 'backtest',
    suggestedCode:
      'fast = ta.ema(close, 9)\nslow = ta.ema(close, 21)\nplot(fast, name="EMA 9", color="#22D3EE", width=2, overlay=True)\nplot(slow, name="EMA 21", color="#F59E0B", width=2, overlay=True)\nbacktest(long_entry=ta.crossover(fast, slow), long_exit=ta.crossunder(fast, slow), stop_loss_pct=1.5, take_profit_pct=3.5)\n',
    answer:
      'Yeh raha **EMA 9/21 Crossover Strategy** template (`1.5% SL`, `3.5% TP`). Python Studio mein run karke instant equity curve aur win-rate check karein.',
    followUps: ['RSI aur VWAP pullback strategy ka code do', 'Supertrend strategy ka python code do'],
  },
  {
    id: 'rsi_vwap_code',
    title: 'RSI + VWAP Pullback Python Strategy',
    phrases: ['rsi vwap', 'rsi aur vwap', 'vwap pullback'],
    keywords: ['rsi', 'vwap', 'pullback', 'strategy', 'backtest', 'code', 'python'],
    suggestedMode: 'backtest',
    suggestedCode:
      'v = ta.vwap(high, low, close, volume)\nr = ta.rsi(close, 14)\nplot(v, name="VWAP", color="#06B6D4", width=2, overlay=True)\nlong_entry = (close > v) & ta.crossover(r, 40)\nlong_exit = ta.crossunder(close, v) | (r > 72)\nbacktest(long_entry=long_entry, long_exit=long_exit, stop_loss_pct=1.2, take_profit_pct=2.8)\n',
    answer:
      'Yeh raha **RSI (14) + VWAP Pullback Strategy** template — trend ke direction mein VWAP ke upar oversold bounce pakadne ke liye.',
    followUps: ['EMA crossover strategy ka python code do', 'How to set RSI & Trendline alerts?'],
  },
  {
    id: 'supertrend_code',
    title: 'Supertrend Python Strategy',
    phrases: ['supertrend code', 'supertrend strategy'],
    keywords: ['supertrend', 'code', 'python', 'strategy', 'backtest'],
    suggestedMode: 'backtest',
    suggestedCode:
      'st = ta.supertrend(high, low, close, period=10, multiplier=3.0)\nplot(st, name="Supertrend (10,3)", color="#10B981", width=2, overlay=True)\nbacktest(long_entry=ta.crossover(close, st), long_exit=ta.crossunder(close, st), stop_loss_pct=2.0, take_profit_pct=5.0)\n',
    answer:
      'Yeh raha **Supertrend (10, 3) Trend-Following Strategy** Python template.',
    followUps: ['How to use MTF Indicators?', 'How to set Supertrend Flip alert?'],
  },
  {
    id: 'quant_2_0',
    title: 'Quant 2.0 Backtest Loop, Prop Firms & Monte Carlo',
    phrases: [
      'quant agent',
      'quant 2',
      'backtest loop',
      'prop firm',
      'prop firms',
      'monte carlo',
      'stress test',
      'stress-test',
      'never seen',
      'unseen data',
      'auto alert',
    ],
    keywords: ['quant', 'gauntlet', 'montecarlo', 'ftmo', 'the5ers', 'fundingpips', 'unseen', 'oos'],
    answer:
      '### Quant 2.0 (Backtest Loop · Free Local Engine)\n\n' +
      '1. **Pre-Loop 3-Step Wizard (`Configure Plan`):** Direction (`Long & Short` / `Long Only` / `Short Only`), interactive draggable **`70% Backtested` / `30% Never seen`** Unseen OOS split, aur custom Criteria Gates (`PF`, `DD`, `Win %`, `Sharpe`, `Recovery`) set karein.\n' +
      '2. **4-Pillar Gauntlet:** Har strategy attempt `Runs` → `Gate 2` → `Gate 3` → `Never seen` pillars se guzarta hai aur real-time `Attempts`, `Failed`, `Passed` track karta hai.\n' +
      '3. **Institutional Report & Prop Firms:** **`Open report`** mein `Performance`, `Trades Analysis`, `Trades Log`, aur **`Prop Firms`** (FTMO, The5ers, FundingPips, FundedNext, Topstep, Apex) + **2,000-Run Monte Carlo Stress-Test** aur `0.25x–2x` Position Size Optimizer milta hai.\n' +
      '4. **1-Click Actions:** **`Add to chart`** se winning strategy lines + Buy/Sell markers live chart par plot ho jaate hain, aur **`Auto-Alert`** se In-app + Telegram alert lag jaata hai.',
    followUps: [
      'create a strategy above 70% winrate',
      'Big Trade Bubbles kaise kaam karte hain?',
      'COT Report & Institutional Bias kaise dekhein?',
    ],
  },
  {
    id: 'indicator_controls_shortcuts',
    title: 'Indicator Select, Delete Key & Legend Collapse',
    phrases: [
      'delete indicator',
      'remove indicator',
      'collapse indicator',
      'hide indicator',
      'indicator legend',
    ],
    keywords: ['collapse', 'trash', 'legend', 'strikethrough', 'backspace'],
    answer:
      '### Indicator Management & Legend Controls\n\n' +
      '• **Click-to-Select + `Delete`/`Backspace`:** Kisi bhi indicator pill, sub-pane (`RSI`, `MACD`, `Volume`, `COT`), ya overlay (`SVP`, `PVP`, `Big Trade Bubbles`, `Python Strategy`) par click karein aur keyboard se **`Delete`** ya **`Backspace`** press karke turant hata dein.\n' +
      '• **Legend Collapse (`⌃` / `⌄`):** Top-left indicator stack ke neeche compact chevron button se saare indicator names collapse kar sakte hain (chart space maximize hota hai, active indicators intact rehte hain).\n' +
      '• **Clean Hide (`👁`):** Hide karne par indicator ka naam clean muted rehta hai (koi strikethrough cut line nahi aati).',
    followUps: [
      'Indicator Templates kaise save karein?',
      'Quant Agent & Backtest Loop kaise use karein?',
      'Show all features',
    ],
  },
  {
    id: 'big_trade_bubbles',
    title: 'Big Trade Bubbles (Institutional Volume Bubbles)',
    phrases: [
      'big trade bubble',
      'volume bubble',
      'institutional bubble',
      'trapped ring',
      'institutional ray',
      'buyer seller bubble',
    ],
    keywords: [
      'bubble',
      'bubbles',
      'sweep',
      'sweeps',
      'trapped',
      'absorption',
      'percentile',
      'p95',
      'p99',
      'notional',
      'ray',
      'rays',
    ],
    answer:
      '**Big Trade Bubbles (`Chart Overlay` → Big Trade Bubbles | Desktop, Web & Mobile):**\n' +
      '• **4 Smart Modes:** `Auto` (timeframe-aware), `Scalp` (raw high-frequency blocks), **`Day`** (`500ms–2s` directional institutional sweep merge + Rolling `P95` + Time-of-Day norm), aur **`Swing`** (dynamic `ATR` price-bin clustering + `P99` + `2×` Relative Volume).\n' +
      '• **Buyer vs Seller Breakdown:** Har bubble **Split Fill / Delta Pie** dikhata hai (`Buy %` vs `Sell %` — solid Green/Red agar `|Delta| ≥ 65%`, two-tone Amber battle split agar balanced). Kisi bhi bubble par **hover** karein to exact **Buy Volume, Sell Volume, Net Delta & Trade Count** dikhta hai.\n' +
      '• **Trapped / Absorption Ring:** Agar bade Green bubble ke baad agle 2–3 candles niche close hon (ya Red bubble ke baad upar), to dashed warning ring automatically buyers/sellers trap highlight karti hai.\n' +
      '• **Swing Institutional Rays & Key-Level Context:** Swing mode mein untested mega-bubbles se horizontal ray extend hoti hai jab tak price use clean break na kar de. Optional **Key-Level Dimming** sirf `VAH/VAL/POC/VWAP` ke paas wale bubbles ko 100% highlight rakhta hai.\n' +
      '• **Anti-Clutter Engine:** Square-root/log clamped radius + viewport Top-N LOD + pixel-space collision merging.',
    followUps: [
      'Advanced Periodic Volume Profile (PVP) kaise use karein?',
      'Footprint & Imbalance kaise dekhein?',
      'HTF Candles, Period Separators & Templates',
    ],
  },
  {
    id: 'periodic_volume_profile',
    title: 'Advanced Periodic Volume Profile (PVP)',
    phrases: [
      'periodic volume profile',
      'periodic vp',
      'pvp settings',
      'developing poc',
      'period boundary',
    ],
    keywords: ['pvp', 'periodic', 'multiplier', 'boundary', 'developing'],
    answer:
      '**Advanced Periodic Volume Profile (`Indicators` → Volume Profile → Periodic Volume Profile):**\n' +
      '• Chart ko fixed calendar/time periods mein tod kar har period ka independent **Volume Profile (`POC`, `VAH`, `VAL`)** aur **Developing POC/VA** draw karta hai.\n' +
      '• **Customizable Periods:** `15m`, `30m`, `1h`, `2h`, `4h`, `1D`, `1W`, `1M`, `3M` + **Period Multiplier (`1×–12×`)** (e.g. 2-Week ya 3-Day composite profiles).\n' +
      '• **Boundary Alignment:** `Auto` (exchange-aware), `UTC`, `NY Close (17:00 ET)` Forex ke liye, aur `IST (09:15)` NSE India ke liye.\n' +
      '• **Settings (`⚙`):** Row size (`10–300`), Value Area `%`, Max Periods, histogram width, inside/outside VA opacity aur POC/Developing POC colors.',
    followUps: [
      'Volume Profile, Delta Profile & VWAP kya hai?',
      'Big Trade Bubbles kaise kaam karte hain?',
      'Indicator Templates kaise save karein?',
    ],
  },
  {
    id: 'htf_candles',
    title: 'Higher Timeframe (HTF) Candles Overlay',
    phrases: [
      'htf candle',
      'htf candles',
      'higher timeframe candle',
      'higher timeframe overlay',
      'candle overlay',
    ],
    keywords: ['htf', 'htfcandles', 'countdown', 'translucent'],
    answer:
      '**Higher Timeframe (`HTF`) Candles Overlay (`Chart Overlay` → HTF Candles | Desktop, Web & Mobile):**\n' +
      '• Lower timeframe chart (jaise `5m` ya `15m`) ke right side par live **Higher Timeframe candles** (`15m`, `30m`, `1h`, `4h`, `1D`, `1W`, `1M`) plot karta hai.\n' +
      '• **3 Modes (`⚙` Settings):** **`Single`** (aap jo exact timeframe choose karein wahi show hoga), **`Custom`** (ek saath multiple HTF candles, jaise `1h, 4h, 1D`), ya **`Auto`** (current chart timeframe ke hisaab se auto-selected).\n' +
      '• **Pro Visuals:** Live HTF close countdown timer, hover par HTF `O/H/L/C` price levels, optional Open line, custom right offset, aur Dark/Light theme high-contrast colors.',
    followUps: [
      'Unified Period Separators Matrix kya hai?',
      'Indicator Templates kaise save karein?',
      'Big Trade Bubbles kaise kaam karte hain?',
    ],
  },
  {
    id: 'period_separators',
    title: 'Unified Period Separators Matrix (Day / Week / Month / Year + Prev H/L)',
    phrases: [
      'period separator',
      'period separators',
      'day break',
      'week break',
      'previous day high',
      'prev day high low',
      'pdh pdl',
    ],
    keywords: ['separator', 'separators', 'pdh', 'pdl', 'pwh', 'pwl', 'pmh', 'pml', 'breaks'],
    answer:
      '**Unified Period Separators Matrix (`Chart Overlay` → Period Separators | Desktop, Web & Mobile):**\n' +
      '• Ek hi panel mein **Day, Week, Month aur Year** sabhi session breaks aur key reference levels toggle kar sakte hain:\n' +
      '  • **Vertical Breaks & Open Lines:** Day / Week / Month / Year session start lines aur Open price levels.\n' +
      '  • **Previous Period High / Low:** Previous Day (`PDH/PDL`), Previous Week (`PWH/PWL`), Previous Month (`PMH/PML`) aur Previous Year High/Low levels.\n' +
      '  • **Auto Mode:** Timeframe ke hisaab se clutter-free optimal breaks auto-select karta hai (ya manual matrix mein sab individually control karein with custom color, width & line style).',
    followUps: [
      'HTF Candles Overlay kaise use karein?',
      'Indicator Templates kaise save karein?',
      'What is ETH / RTH?',
    ],
  },
  {
    id: 'indicator_templates',
    title: 'Dedicated Indicator Templates (Top Toolbar + Cloud Sync)',
    phrases: [
      'indicator template',
      'indicator templates',
      'save template',
      'apply template',
      'templates menu',
    ],
    keywords: ['template', 'templates', 'preset', 'presets'],
    answer:
      '**Dedicated `Templates` Section (Top Toolbar → `Templates ▾` | Mobile → `Templates` Tab):**\n' +
      '• Indicators se alag ek clean dedicated menu jahan aap apna poora chart setup 1 click mein save aur switch kar sakte hain.\n' +
      '• **Kya Save Hota Hai:** Active Indicators, **Big Trade Bubbles** (mode sahit), **HTF Candles**, **Periodic/Session/Visible Volume Profile**, **Period Separators**, **Economic News**, **Market Profile**, plus optional **Remember Timeframe** aur **Remember Chart Type**.\n' +
      '• **Features:** Save, 1-Click Apply, Rename, Star Favorite, Delete — aur **Cloud Sync** ke through Desktop, Web aur Mobile par automatically sync hota hai.',
    followUps: [
      'Cross-System Cloud Sync & Mobile App features',
      'Big Trade Bubbles kaise kaam karte hain?',
      'HTF Candles Overlay kaise use karein?',
    ],
  },
  {
    id: 'economic_calendar',
    title: 'Forex Factory-Style Economic Calendar & Bottom-Chart News Markers',
    phrases: [
      'economic calendar',
      'economic news',
      'forex factory',
      'news icon',
      'news markers',
      'actual forecast previous',
      'high impact news',
    ],
    keywords: ['calendar', 'news', 'economic', 'fomc', 'cpi', 'nfp', 'pce', 'forecast', 'actual', 'impact'],
    answer:
      '**Forex Factory-Style Economic Calendar & Chart News Markers:**\n' +
      '• **On-Chart Bottom News Icons (`Chart Overlay` → Economic News):** Chart ke bottom par clean compact impact icons dikhte hain (bina cluttered vertical lines ya top-right overlap ke). Icon par mouse hover karte hi full card khulta hai jisme **Event Name, Currency, Impact, Countdown Timer, Actual, Forecast aur Previous** values dikhti hain.\n' +
      '• **Dedicated Full-Tab Economic Calendar (Right Dock → Calendar Icon):** Naye top tab mein exact Forex Factory-style calendar khulta hai — har upcoming news ke aage live **Countdown Timer**, **Date Range Picker**, **Expected Impact Filter** (High / Medium / Low / Holiday), **Currency Filter** (`USD/EUR/GBP/JPY/CAD/AUD/NZD/CHF/CNY`), **Event Type Filter**, aur color-coded Actual vs Forecast surprises ke saath.',
    followUps: [
      'COT Report & Institutional Bias kaise dekhein?',
      'HTF Candles Overlay kaise use karein?',
      'Show all features',
    ],
  },
  {
    id: 'cot_report',
    title: 'Institutional COT Report (CFTC Commitments of Traders)',
    phrases: [
      'cot report',
      'commitments of traders',
      'cftc',
      'institutional bias',
      'managed money',
      'leveraged funds',
      'cot sub pane',
      'cot index',
    ],
    keywords: ['cot', 'cftc', 'commercials', 'noncommercial', 'dealers', 'positioning'],
    answer:
      '**Institutional COT Report (`Right Dock` → COT Icon | `Chart Overlay` → COT Sub-Pane):**\n' +
      '• Har week publish hone wale official **CFTC Commitments of Traders (COT)** data ke basis par institutional smart-money bias track karta hai (Forex Majors, Gold/Silver, Crude Oil, US Indices, BTC/ETH futures).\n' +
      '• **Dedicated Full-Tab COT Dashboard:** Managed Money / Leveraged Funds / Asset Managers / Commercials breakdown, **Net Position**, **Weekly Change**, **Open Interest**, aur **COT Index (0–100%)** extreme positioning signals.\n' +
      '• **Automatic Pair Bias & Inversion:** Forex pairs par dono currencies ke institutional bias compare karta hai aur USD-base pairs (`USDJPY`, `USDCAD`, `USDCHF`) par curve ko automatically invert karke accurate chart direction dikhata hai.\n' +
      '• **On-Chart COT Sub-Pane:** Chart ke neeche multi-week institutional net positioning curve directly price action ke saath align karke dekh sakte hain.',
    followUps: [
      'Economic Calendar & News Icons guide',
      'Big Trade Bubbles kaise kaam karte hain?',
      'Price-Axis + & Sub-Bar Replay kaise use karein?',
    ],
  },
  {
    id: 'price_axis_subbar_replay',
    title: 'Price-Axis `+` Quick Action & Smooth Multi-Timeframe Sub-Bar (`SUB`) Replay',
    phrases: [
      'price axis plus',
      'price axis button',
      'sub bar replay',
      'sub-bar replay',
      'smooth replay',
      'bar replay',
      'replay mode',
    ],
    keywords: ['replay', 'sub-bar', 'subbar', 'axis', 'quick-action'],
    answer:
      '**TradingView-Style Price-Axis `+` & Smooth Sub-Bar (`SUB`) Bar Replay:**\n' +
      '• **Price-Axis `+` Quick Action:** Right price axis par kisi bhi price level par hover karein → **`+` button** click karein aur turant us exact price par **Create Alert**, **Draw Horizontal Line**, ya **Place Limit / Stop Paper Order** execute karein.\n' +
      '• **Smooth Multi-Timeframe `SUB` Bar Replay (Top Toolbar → `Replay`):**\n' +
      '  1. Historical candle par click karke cut-point select karein.\n' +
      '  2. Replay Control Bar mein **`SUB` (Sub-Bar)** mode choose karein — ab `15m`, `1h`, `4h` ya `1D` candles real lower-timeframe sub-bars (`1m`/`5m`) se step-by-step live wicks aur body banate hue smoothly replay hoti hain!\n' +
      '  3. Speed slider, Step Forward/Backward, aur Paper Trading ke saath live practice karein.',
    followUps: [
      'How to use R:R Position Sizer?',
      'How do Hotkeys & Trading Journal work?',
      'How to set Trendline & Telegram Alerts?',
    ],
  },
  {
    id: 'cloud_sync_mobile',
    title: 'Cross-System Cloud Sync, Favorite Timeframes Sync & Mobile Save to Gallery',
    phrases: [
      'cloud sync',
      'save to gallery',
      'mobile app',
      'android apk',
      'share chart',
      'favorite timeframe',
      'custom timeframe',
      'rollover spike',
    ],
    keywords: ['cloud', 'gallery', 'mobile', 'android', 'pwa', 'favorite', 'timeframes', 'timezone'],
    answer:
      '**Cross-System Cloud Sync, Timeframe Sync & Mobile App Parity:**\n' +
      '• **Automatic Two-Way Cloud Sync (Desktop ↔ Web ↔ Mobile):** Drawings, Indicators, Alerts, Watchlists, Dual Paper Accounts (`USD` + `INR`), Indicator Templates, Chart Overlays + Big Trade Bubbles, aur **Favorite & Custom Timeframes** sab devices par automatically sync hote hain.\n' +
      '• **Clean Favorite & Custom Timeframes:** Dropdown se kisi bhi built-in ya custom timeframe ka star hatane par woh turant top bar se hide ho jata hai aur sabhi connected systems par sync ho jata hai.\n' +
      '• **Mobile Chart Share → Save to Gallery:** Mobile chart share button par ab HiDPI preview sheet khulti hai jahan se aap 1-tap **`Save to Gallery`** (`Pictures/Insiderview` Android MediaStore par bina extra permission ke, ya Web PNG download) ya **`Share Chart`** kar sakte hain.\n' +
      '• **TradingView Chart Polish:** Last-candle anchored zoom, TradingView-exact axis tick density, aur automatic **Forex NY Rollover fake BID-spread spike filter** (`CADCHF`, FX pairs par clean chart clarity).',
    followUps: [
      'Indicator Templates kaise save karein?',
      'Big Trade Bubbles kaise kaam karte hain?',
      'Paper Trading, Journal & Live Brokers guide',
    ],
  },
  {
    id: 'eth_rth',
    title: 'ETH vs RTH (Extended vs Regular Trading Hours)',
    phrases: ['eth rth', 'eth aur rth', 'regular trading hours', 'extended trading hours', 'session filter'],
    keywords: ['eth', 'rth', 'session', 'extended', 'regular', 'hours'],
    answer:
      '**`ETH` vs `RTH` Button (Top Toolbar):**\n' +
      '• **`ETH` (Extended Trading Hours — Default):** Poora 24-hour session data dikhata hai (overnight + pre-market + regular + after-hours). Crypto (`24×7`) aur Forex (`24×5`) ke liye best.\n' +
      '• **`RTH` (Regular Trading Hours):** Sirf main liquid cash market hours dikhata hai (NSE: `09:15–15:30 IST`, US/Global main session) aur off-hours noise filter kar deta hai.\n' +
      '• **Use Case:** Intraday VWAP aur Session Volume Profile sirf high-volume regular hours par dekhne ke liye `RTH` click karein.',
    followUps: ['How does Compare Symbol Overlay work?', 'Volume Profile, Delta Profile & VWAP kya hai?'],
  },
  {
    id: 'compare_overlay',
    title: 'Compare Symbol Overlay (Benchmark Curve)',
    phrases: ['compare symbol', 'compare overlay', 'benchmark'],
    keywords: ['compare', 'benchmark', 'rebased', 'outperform'],
    answer:
      '**`Compare` Button (Compare Symbol Overlay):**\n' +
      '• Apne chart par kisi bhi benchmark (`NIFTY`, `BTCUSDT`, `ETHUSDT`, `EURUSD`, `XAUUSD`) ki curve overlay karta hai:\n' +
      '• **Rebased Mode:** Benchmark ko primary price ke same starting point par rebase karta hai.\n' +
      '• **Percentage (`%`) Mode:** Separate `%` scale par exact relative return dikhata hai.',
    followUps: ['What is ETH / RTH?', 'How to use MTF Indicators?'],
  },
  {
    id: 'color_linking',
    title: 'Top-Right Color Channel Linking (Unlinked / Blue / Green / Red / Yellow)',
    phrases: ['color link', 'unlinked', 'red blue green', 'multi monitor', 'pop out', 'symbol link'],
    keywords: ['unlinked', 'blue', 'green', 'red', 'yellow', 'purple', 'color', 'link', 'linked', 'monitor', 'popout', 'sync'],
    answer:
      '**Top-Right Color Link Dropdown (`Unlinked / Blue / Green / Red / Yellow / Purple`):**\n' +
      '• Yeh **Multi-Window & Multi-Monitor Symbol Sync** ke liye hai.\n' +
      '• **Same Color = Auto-Sync:** Agar 2 windows ya charts dono **`Blue`** par hain, to ek mein symbol change karte hi (`BTCUSDT` → `ETHUSDT` ya `RELIANCE` → `TCS`) dusre mein automatically wahi symbol load ho jata hai.\n' +
      '• **Alag Colors = Independent Groups:** Example: `Blue` = Stocks (`1D` + `15m`), `Green` = Crypto (`4h` + `5m`).\n' +
      '• **`Unlinked`:** Window independent rehti hai — koi dusra chart iska symbol change nahi karega.',
    followUps: ['How do Hotkeys & Bar Replay work?', 'How to check Live FPS & Export Diagnostics?'],
  },
  {
    id: 'mtf_indicators',
    title: 'Multi-Timeframe (MTF) Indicators',
    phrases: ['multi timeframe', 'higher timeframe', 'mtf indicator'],
    keywords: ['mtf', 'htf', 'timeframe', 'resample', 'higher'],
    answer:
      '**Multi-Timeframe (`MTF`) Indicators Kaise Use Karein:**\n' +
      '• Chart par koi bhi indicator lagayein (EMA, SMA, Supertrend, RSI, MACD, BB, VWAP, ATR).\n' +
      '• Indicator row ke **Gear (`⚙`)** icon ya name par **double-click** karein → **Options** tab ke top par **`Timeframe (MTF)`** dropdown se `5m / 15m / 30m / 1h / 4h / 1D / 1W` select karein.\n' +
      '• Indicator causal non-repainting step-projection ke saath lower timeframe chart par `[1h]` ya `[1D]` badge ke saath plot ho jata hai!',
    followUps: ['How to hide/show indicators on chart?', 'How does Compare Symbol Overlay work?'],
  },
  {
    id: 'position_sizer',
    title: 'On-Chart R:R Position Sizer & TradingView Long/Short Tool',
    phrases: ['position sizer', 'risk reward', 'long position', 'short position', '1 click trade', 'auto qty'],
    keywords: ['sizer', 'risk', 'qty', 'quantity', 'rr', 'r:r', 'position', 'sl', 'tp', 'lot'],
    answer:
      '**On-Chart R:R Position Sizer & TradingView-Style Long/Short Tool:**\n' +
      '1. Left toolbar se **Long Position** ya **Short Position** draw karein aur Entry / SL / TP adjust karein — Target, Entry & Stop pills clean TradingView style mein sirf **hover / select** par show hote hain aur chart par click karte hi cleanly hide ho jaate hain.\n' +
      '2. Drawing select karte hi upar **Quick Toolbar** mein milta hai:\n' +
      '   • **Risk % Dropdown (`0.25%` – `5%`):** Account Equity ke hisaab se exact `Qty` auto-calculate hoti hai (`NSE Stocks/F&O` ke liye automatic integer step).\n' +
      '   • **Live `R:R` ratio** (jaise `1:2.5`) aur smart order type badge (**`MKT` / `LMT` / `STP`**).\n' +
      '   • **1-Click `Buy / Sell <qty>` Button:** Direct SL & TP ke saath Paper ya Connected Live Broker par Risk Manager safety ke saath order place karta hai!',
    followUps: ['Paper Trading vs Live Broker kaise switch kare?', 'Price-Axis + & Sub-Bar Replay kaise use karein?'],
  },
  {
    id: 'alerts_telegram',
    title: 'Price, Trendline, Indicator Alerts & Telegram Bot Delivery',
    phrases: ['telegram alert', 'trendline alert', 'indicator alert', 'desktop alert', 'bot token'],
    keywords: ['alert', 'alerts', 'telegram', 'notification', 'trendline', 'rsi', 'cross', 'botfather', 'sound'],
    answer:
      '**Upgraded Alerts (Price + Trendline + Indicator + Telegram):**\n' +
      '• **Sloped Trendline / Ray Alert:** Koi bhi Horizontal Line, Ray, ya **Trendline** select karein → Quick Toolbar mein **Alarm (`⏰+`)** icon click karein (dynamic slope par real-time breakout catch karta hai).\n' +
      '• **Indicator Alerts:** Alerts panel → **`+ New Alert`** → **Alert Source** mein `RSI`, `EMA Cross`, `Supertrend Flip`, `VWAP Cross`, ya `MACD Signal Crossover` choose karein.\n' +
      '• **Telegram & Desktop Delivery:** Alert dialog ke **Notifications** tab mein **Desktop OS Notification** aur **Telegram Bot** (`@BotFather` Token + Chat ID + **Test** button) enable karein.',
    followUps: ['How to use R:R Position Sizer?', 'How to hide/show indicators on chart?'],
  },
  {
    id: 'atas_orderflow_trio',
    title: 'ATAS Orderflow Trio (HVN Profile · Imbalance Levels · Heavy Absorption)',
    phrases: [
      'hvn profile',
      'imbalance levels',
      'heavy absorption',
      'atas orderflow',
      'orderflow trio',
      'stacked rays',
    ],
    keywords: ['hvn', 'imbalance', 'absorption', 'mitigated', 'untested', 'atas', 'wick'],
    answer:
      '**ATAS-Style Orderflow Trio (`Indicators` → `HVN Profile`, `Imbalance Levels`, `Heavy Absorption`):**\n' +
      '• **1. HVN Profile (High Volume Node Zones):** High-volume institutional clusters ko horizontal split-fill bars (`Vol | %`, e.g. `113 | 66%`) mein extend karta hai — price zone todte hi bar cleanly auto-stop ho jata hai.\n' +
      '• **2. Imbalance Levels (Stacked Rays):** Untested stacked Buy/Sell imbalances ko glowing horizontal rays (`5x | 29`, `8x | 27`) ke roop mein right extend karta hai — ideal reversal & Take-Profit targets.\n' +
      '• **3. Heavy Absorption (Wick Circles):** Rejection wicks par glowing circles (Red @ bottom = passive buyers absorbing sells, Green @ top = passive sellers absorbing buys) + extra outer halo ring jab HVN/Imbalance confluence ho!\n' +
      '• **Confluence Playbook:** Location (`HVN Zone`) + Trigger (`Heavy Absorption` circle) + Target (opposite untested `Imbalance Level` ray).',
    followUps: ['Big Trade Bubbles kaise kaam karte hain?', 'Footprint & Imbalance kaise dekhein?'],
  },
  {
    id: 'footprint_orderflow',
    title: 'Footprint Clusters, Imbalance & Delta Divergence',
    phrases: ['footprint chart', 'delta divergence', 'stacked imbalance'],
    keywords: ['footprint', 'imbalance', 'cluster', 'bid', 'ask', 'auction', 'orderflow'],
    answer:
      '**Footprint & Orderflow Suite Guide:**\n' +
      '• Top toolbar → Chart Type **`Footprint`** select karein aur zoom in karein taaki har price level par **Bid × Ask** volume, **POC**, aur **Stacked Imbalances (300%+)** clearly dikhein.\n' +
      '• **Indicators** mein orderflow overlay **Delta Divergence (`DIV ↑/↓`)** aur **CVD** bhi available hain.',
    followUps: ['Volume Profile, Delta Profile & VWAP kya hai?', 'Chart & Bar Types (Renko/UniRenko) guide'],
  },
  {
    id: 'volume_delta_profile_vwap',
    title: 'Volume Profile (VRVP/FRVP/AVP/SVP/PVP), Delta Profile & VWAP',
    phrases: [
      'volume profile',
      'delta profile',
      'anchored vwap',
      'market profile',
      'profile levels',
      'explain the profile',
    ],
    keywords: ['vrvp', 'frvp', 'avp', 'svp', 'tpo', 'vdp', 'cvd', 'vwap', 'avwap', 'poc', 'vah', 'val'],
    answer:
      '**Volume Profile, Delta Profile & VWAP (`Indicators` Left Sidebar):**\n' +
      '• **Volume Profile Tab:** `VRVP` (Visible Range), `FRVP` (2-point Fixed Range, 1-click Volume ↔ Delta), `AVP` (Anchored, 1-click Volume ↔ Delta), `SVP` (Session), **Advanced `PVP` (Periodic Volume Profile — `15m–3M` + `1×–12×` multiplier + UTC/NY/IST boundary)**, aur `Market Profile (TPO)`.\n' +
      '• **Delta Profile Tab:** `Visible Delta Profile`, `CVD`, aur `Delta Divergence`.\n' +
      '• **VWAP Tab:** `Session VWAP` (`UTC / Exchange / NSE IST`) aur `Anchored VWAP` (`±1σ/2σ/3σ` bands).',
    followUps: ['Advanced Periodic Volume Profile (PVP) kaise use karein?', 'Big Trade Bubbles kaise kaam karte hain?'],
  },
  {
    id: 'chart_bar_types',
    title: 'Chart & Bar Types (Candles, Footprint, Renko, Range, PnF)',
    phrases: ['chart type', 'bar type', 'mean renko', 'uni renko', 'heikin ashi', 'point and figure'],
    keywords: ['renko', 'unirenko', 'heikin', 'range', 'pnf', 'line-break', 'hollow'],
    answer:
      '**Chart & Bar Types (Top Toolbar Chart Type Menu):**\n' +
      '• **Time-Based:** Candles, Hollow Candles, Volume Candles, Heikin Ashi, Line.\n' +
      '• **Price / Orderflow Driven:** Footprint, Renko (Classic / Mean / Uni), Range, Point & Figure (`PnF`), aur Line Break.\n' +
      '• **Tip:** Intraday/Swing noise kam karne ke liye **Heikin Ashi** ya **Renko** (ATR box size) best rehta hai.',
    followUps: ['What is ETH / RTH?', 'Footprint & Imbalance kaise dekhein?'],
  },
  {
    id: 'hide_indicators_python',
    title: 'Hide/Show Indicators (`👁`), Sidebar & Python Studio',
    phrases: ['hide indicator', 'python studio', 'eye button', 'delete indicator'],
    keywords: ['hide', 'eye', 'visible', 'studio', 'sidebar', 'remove', 'delete', 'trash'],
    answer:
      '**Indicator Controls & Python Studio:**\n' +
      '• Chart ke top-left par har active indicator/overlay ke aage **`👁 / 🚫` (Hide/Show)**, **`⚙` (Settings)**, aur **`×` (Remove)** buttons hain — bina delete kiye kisi bhi indicator ko temporarily hide kar sakte hain.\n' +
      '• **`Indicators`** modal ke left sidebar mein sabse neeche **`</> Python Studio`** button hai jahan aap custom Python indicators aur strategy backtests likh aur run kar sakte hain.',
    followUps: ['How to use MTF Indicators?', 'EMA crossover strategy ka python code do'],
  },
  {
    id: 'replay_hotkeys_journal',
    title: 'Hotkey Manager, Trading Journal Tab & Bottom Paper Panel',
    phrases: ['hotkey manager', 'trading journal', 'keyboard shortcuts'],
    keywords: ['hotkey', 'hotkeys', 'shortcut', 'shortcuts', 'journal', 'backtest'],
    answer:
      '**Hotkeys, Full-Tab Trading Journal & Bottom Paper Trading:**\n' +
      '• **Trading Journal (Bottom Bar → `Trading Journal`):** Dedicated full-screen top tab mein open hota hai jahan aap Paper, Live aur Manual trades ka PnL, R-Multiple, Equity Curve, Setup/Emotion analytics, screenshots aur notes track kar sakte hain.\n' +
      '• **Paper Trading (Bottom Bar → `Paper Trading`):** Chart space maximize karne ke liye bottom dock mein compact layout; Equity aur **Switch Account** (`PAPER USD` / `PAPER INR` / Live Brokers) isi panel ke andar milte hain.\n' +
      '• **Hotkeys (Top-Right):** Apne custom keyboard shortcuts view aur customize karein; **User Manual** ke liye Profile menu ya `Ctrl+K` → **User Manual** kholein.',
    followUps: ['Price-Axis + & Sub-Bar Replay kaise use karein?', 'Paper Trading vs Live Broker kaise switch kare?'],
  },
  {
    id: 'system_fps_diagnostics',
    title: 'System Health, Live FPS & 1-Click Export Diagnostics',
    phrases: ['export diagnostics', 'live fps', 'system health', 'storage manager'],
    keywords: ['fps', 'diagnostics', 'diagnostic', 'system', 'ram', 'webgl', 'storage', 'compact', 'lag'],
    answer:
      '**System Health, Live FPS & Export Diagnostics (Bottom-Right `System` Button):**\n' +
      '• **`Render Rate (Live)`:** Real-time `FPS` aur `frame ms` dikhata hai (`< 16.6ms` = smooth 60 FPS).\n' +
      '• **`Chart GPU Engine` & `RAM`:** WebGL2 GPU status, Event-Loop lag, aur SQLite WAL/DuckDB health.\n' +
      '• **`Export Diagnostics`:** 1-click sanitized JSON report download karta hai (saare API keys/tokens automatically `[REDACTED]` rehte hain).\n' +
      '• **`Data & Storage`:** Local 30 GB FIFO rollover, DB compaction, aur footprint cache management.',
    followUps: ['Show all features', 'What are Unlinked / Blue / Green colors?'],
  },
  {
    id: 'paper_brokers',
    title: 'Paper Trading (USD/INR), Live Brokers (FYERS / CoinDCX / Exness) & Risk Manager',
    phrases: ['paper trading', 'live broker', 'risk manager', 'switch account'],
    keywords: ['paper', 'broker', 'fyers', 'coindcx', 'exness', 'account', 'equity', 'margin'],
    answer:
      '**Paper Trading & Connected Brokers (Bottom Bar → `Paper Trading`):**\n' +
      '• Bottom **`Paper Trading`** panel ke andar hi aapko **Equity** aur **`Switch Account`** milta hai — Dual Paper Wallets (**Global/Crypto/Forex USD** + **NSE India INR**) aur live brokers (**`FYERS`**, **`CoinDCX`**, **`Exness`**) ke beech instantly switch karein.\n' +
      '• **Risk Manager Safety:** Daily max loss aur trade limits enforce karta hai; live money trade karne se pehle setups ko hamesha Paper mode + **Sub-Bar Replay** mein test karein.',
    followUps: ['How to use R:R Position Sizer?', 'Price-Axis + & Sub-Bar Replay kaise use karein?'],
  },
];

function levenshteinWithin1(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let diffs = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
    } else {
      diffs += 1;
      if (diffs > 1) return false;
      if (a.length > b.length) {
        i += 1;
      } else if (b.length > a.length) {
        j += 1;
      } else {
        i += 1;
        j += 1;
      }
    }
  }
  if (i < a.length || j < b.length) diffs += 1;
  return diffs <= 1;
}

/**
 * Converts the raw machine telemetry string (`liveSnapshotText`) into a super clean,
 * beginner-friendly human summary.
 */
function parseSimpleChartTelemetry(raw: string): {
  price: string | null;
  change: string | null;
  biasWord: 'Bullish' | 'Bearish' | 'Sideways';
  biasExplain: string;
  swingHigh: string | null;
  swingLow: string | null;
  vwap: string | null;
  vwapDist: string | null;
  ema9: string | null;
  ema21: string | null;
  rsiVal: number | null;
  rsiText: string;
  atr: string | null;
} {
  const price = /Last:\s*([^\s(]+)/i.exec(raw)?.[1] ?? null;
  const change = /Window Chg:\s*([^)]+)\)/i.exec(raw)?.[1] ?? null;
  const swingHigh = /Swing High=([^,\s]+)/i.exec(raw)?.[1] ?? null;
  const swingLow = /Swing Low=([^,\s]+)/i.exec(raw)?.[1] ?? null;
  const vwap = /VWAP=([^\s(,]+)/i.exec(raw)?.[1] ?? null;
  const vwapDist = /\(([-+]?[\d.]+%)\s*from VWAP\)/i.exec(raw)?.[1] ?? null;
  const ema9Raw = /EMA9=([^,\s]+)/i.exec(raw)?.[1] ?? null;
  const ema21Raw = /EMA21=([^,\s]+)/i.exec(raw)?.[1] ?? null;
  const ema9 = ema9Raw && ema9Raw !== 'n/a' ? ema9Raw : null;
  const ema21 = ema21Raw && ema21Raw !== 'n/a' ? ema21Raw : null;
  const rsiRaw = /RSI\(14\)=([^,\s]+)/i.exec(raw)?.[1] ?? null;
  const rsiNum = rsiRaw && rsiRaw !== 'n/a' ? Number(rsiRaw) : NaN;
  const rsiVal = Number.isFinite(rsiNum) ? rsiNum : null;
  const atrRaw = /ATR\(14\)=([^\s,\n]+)/i.exec(raw)?.[1] ?? null;
  const atr = atrRaw && atrRaw !== 'n/a' ? atrRaw : null;

  const isBull = /Trend Bias:\s*(?:SHORT-TERM\s+)?BULLISH/i.test(raw);
  const isBear = /Trend Bias:\s*(?:SHORT-TERM\s+)?BEARISH/i.test(raw);
  const biasWord: 'Bullish' | 'Bearish' | 'Sideways' = isBull
    ? 'Bullish'
    : isBear
      ? 'Bearish'
      : 'Sideways';

  let biasExplain = 'Price is moving in a range — wait for a clear breakout.';
  if (biasWord === 'Bullish') {
    biasExplain =
      ema9 && ema21
        ? `Buyers in control (price is above EMA 9 \`${ema9}\` & EMA 21 \`${ema21}\`).`
        : 'Buyers are currently stronger on recent candles.';
  } else if (biasWord === 'Bearish') {
    biasExplain =
      ema9 && ema21
        ? `Sellers in control (price is below EMA 9 \`${ema9}\` & EMA 21 \`${ema21}\`).`
        : 'Sellers are currently stronger on recent candles.';
  }

  let rsiText = 'Normal momentum';
  if (rsiVal !== null) {
    if (rsiVal >= 70) rsiText = `Overbought (\`RSI ${rsiVal.toFixed(1)}\` — watch for pullback)`;
    else if (rsiVal <= 30) rsiText = `Oversold (\`RSI ${rsiVal.toFixed(1)}\` — watch for bounce)`;
    else if (rsiVal >= 55) rsiText = `Bullish momentum (\`RSI ${rsiVal.toFixed(1)}\`)`;
    else if (rsiVal <= 45) rsiText = `Weak / Bearish momentum (\`RSI ${rsiVal.toFixed(1)}\`)`;
    else rsiText = `Neutral (\`RSI ${rsiVal.toFixed(1)}\` — balanced buyers & sellers)`;
  }

  return {
    price,
    change,
    biasWord,
    biasExplain,
    swingHigh,
    swingLow,
    vwap,
    vwapDist,
    ema9,
    ema21,
    rsiVal,
    rsiText,
    atr,
  };
}

function buildSimpleChartSummaryLines(rawSnapshot: string): {
  overviewBlock: string;
  levelsBlock: string;
  parsed: ReturnType<typeof parseSimpleChartTelemetry>;
} {
  const p = parseSimpleChartTelemetry(rawSnapshot);
  const overview: string[] = [];
  if (p.price) {
    overview.push(
      `• **Price:** \`${p.price}\`${p.change ? ` (${p.change})` : ''}`,
    );
  }
  overview.push(`• **Trend:** **${p.biasWord}** — ${p.biasExplain}`);
  overview.push(`• **Momentum:** ${p.rsiText}`);
  if (p.vwap) {
    const posWord = p.vwapDist && p.vwapDist.startsWith('-') ? 'below' : 'above';
    overview.push(
      `• **VWAP:** \`${p.vwap}\`${p.vwapDist ? ` (price is ${p.vwapDist} ${posWord} VWAP)` : ''}`,
    );
  }

  const levels: string[] = [];
  if (p.swingHigh) levels.push(`• **Resistance (High):** \`${p.swingHigh}\``);
  if (p.swingLow) levels.push(`• **Support (Low):** \`${p.swingLow}\``);
  if (p.atr) levels.push(`• **Avg Candle Move (ATR):** \`±${p.atr}\``);

  return {
    overviewBlock: overview.join('\n'),
    levelsBlock: levels.join('\n'),
    parsed: p,
  };
}

const GREETING_RE = /^(hi+|hey+|hello+|namaste|namaskar|hola|good\s*(morning|afternoon|evening)|yo)\b[!.,?\s]*$/i;
const THANKS_RE = /^(thanks|thank\s*you|thx|ty|shukriya|dhanyawad|ok|okay|thik\s*hai|nice|great|awesome|cool|got\s*it)\b[!.,?\s]*$/i;
const IDENTITY_RE = /(who\s+are\s+you|what\s+are\s+you|tum\s+kaun|aap\s+kaun|what\s+can\s+you\s+do|introduce\s+yourself)/i;

export function answerOfflineInsiderviewQuestion(
  prompt: string,
  chartCtx?: OfflineAiChartContext,
): OfflineAiReply {
  const cleaned = (prompt || '').trim();
  const lower = cleaned.toLowerCase();

  // 0. Client-side Security Firewall (blocks DB, credentials, source/architecture, security/jailbreak queries)
  const securityCheck = checkClientSecurityGuardrail(cleaned);
  if (securityCheck.blocked && securityCheck.refusalReply) {
    return {
      ok: true,
      modeUsed: 'normal',
      blockedBySecurity: true,
      suggestedCode: null,
      suggestedMode: 'indicator',
      reply: securityCheck.refusalReply,
      followUps: [
        'Analyze live OHLC, Order Bubbles, Bid/Ask, Heatmap, Orderflow & Time & Sales',
        'Big Trade Bubbles kaise kaam karte hain?',
        'Show all features',
      ],
    };
  }

  // 1. Friendly Website-Style Conversational Intents
  if (GREETING_RE.test(cleaned)) {
    return {
      ok: true,
      modeUsed: 'normal',
      suggestedCode: null,
      suggestedMode: 'indicator',
      reply:
        'Hello! I am **Insiderview Assistant**. How can I help you today?\n\n' +
        'Aap mujhse Insiderview Desktop ke kisi bhi feature, button, indicator, chart type, alert ya trading tool ke baare mein pooch sakte hain — 100% Free!',
      followUps: [...WELCOME_FOLLOW_UPS],
    };
  }

  if (THANKS_RE.test(cleaned)) {
    return {
      ok: true,
      modeUsed: 'normal',
      suggestedCode: null,
      suggestedMode: 'indicator',
      reply:
        "You're welcome! Agar Insiderview Desktop ke kisi aur feature, indicator ya setting ke baare mein poochhna ho, to bas yahan message kar dein.",
      followUps: ['Show all features', 'How to set Trendline & Telegram Alerts?', 'How to use R:R Position Sizer?'],
    };
  }

  if (IDENTITY_RE.test(cleaned)) {
    return {
      ok: true,
      modeUsed: 'normal',
      suggestedCode: null,
      suggestedMode: 'indicator',
      reply:
        'Hello! I am **Insiderview Assistant** — aapke **Insiderview Desktop** software ka built-in free AI guide.\n\n' +
        'Main aapko **Big Trade Bubbles**, **COT Report**, **Forex Factory Economic Calendar**, **HTF Candles**, **Period Separators**, **Advanced Periodic Volume Profile**, **Indicator Templates**, **Price-Axis `+` & Sub-Bar Replay**, **Footprint/VWAP/MTF**, **Position Sizer**, **Telegram Alerts**, **Cloud Sync & Mobile Save-to-Gallery**, aur **Python Strategy code** mein instant help karta hoon — bina kisi API key ke!',
      followUps: [...WELCOME_FOLLOW_UPS],
    };
  }

  const tokens = lower.split(/[^a-z0-9:+]+/).filter(Boolean);
  const tokenSet = new Set(tokens);

  const asksForCode =
    lower.includes('code') ||
    lower.includes('python') ||
    lower.includes('script') ||
    lower.includes('backtest');

  // Direct data-driven live chart structure / bullish-bearish / latest / plan / setup rating in Free Normal Mode
  const asksPlanEntryExit =
    !asksForCode &&
    Boolean(chartCtx?.liveSnapshotText) &&
    (lower.includes('plan entry') ||
      lower.includes('entry and exit') ||
      lower.includes('entry exit') ||
      lower.includes('stop loss') ||
      lower.includes('trade plan'));

  if (asksPlanEntryExit && chartCtx?.liveSnapshotText) {
    const { overviewBlock, levelsBlock, parsed } = buildSimpleChartSummaryLines(chartCtx.liveSnapshotText);
    const posLine =
      chartCtx.positionsSummary && !chartCtx.positionsSummary.startsWith('No open')
        ? `\n\n### Open Position\n${chartCtx.positionsSummary}`
        : '';
    const buyZone = parsed.vwap || parsed.swingLow || 'Support';
    const sellZone = parsed.swingHigh || parsed.vwap || 'Resistance';
    return {
      ok: true,
      modeUsed: 'normal',
      suggestedCode: null,
      suggestedMode: 'indicator',
      reply:
        `### Simple Trade Plan (${chartCtx.symbol || 'Chart'} · ${chartCtx.timeframe || ''})\n\n` +
        `${overviewBlock}\n\n` +
        `### Key Levels\n${levelsBlock}${posLine}\n\n` +
        `### Entry & Exit Idea\n` +
        `• **Buy Setup:** Wait for a bounce near \`${buyZone}\` · SL below \`${parsed.swingLow || 'Support'}\` · Target \`${parsed.swingHigh || 'Resistance'}\`.\n` +
        `• **Sell Setup:** Wait for rejection near \`${sellZone}\` · SL above \`${parsed.swingHigh || 'Resistance'}\` · Target \`${parsed.swingLow || 'Support'}\`.`,
      followUps: ['Mark key levels on this chart', 'Rate my current setup'],
    };
  }

  const asksRateSetup =
    !asksForCode &&
    Boolean(chartCtx?.liveSnapshotText) &&
    (lower.includes('rate my') ||
      lower.includes('rate current setup') ||
      lower.includes('grade my setup') ||
      lower.includes('setup score'));

  if (asksRateSetup && chartCtx?.liveSnapshotText) {
    const { overviewBlock, levelsBlock, parsed } = buildSimpleChartSummaryLines(chartCtx.liveSnapshotText);
    const grade =
      parsed.biasWord === 'Sideways'
        ? '5.5 / 10 — Sideways (Wait for Breakout)'
        : '7.5 / 10 — Trending Structure';
    const posLine =
      chartCtx.positionsSummary && !chartCtx.positionsSummary.startsWith('No open')
        ? `\n• **Open Positions:** ${chartCtx.positionsSummary}`
        : '';
    const journalLine =
      chartCtx.journalSummary && !chartCtx.journalSummary.startsWith('No closed')
        ? `\n\n### Journal Edge\n${chartCtx.journalSummary}`
        : '';
    return {
      ok: true,
      modeUsed: 'normal',
      suggestedCode: null,
      suggestedMode: 'indicator',
      reply:
        `### Setup Rating (${chartCtx.symbol || 'Chart'} · ${chartCtx.timeframe || ''}): ${grade}\n\n` +
        `${overviewBlock}${posLine}\n\n` +
        `### Key Levels\n${levelsBlock}${journalLine}\n\n` +
        `• Confirm higher-timeframe alignment, keep \`1:2\` minimum R:R, and avoid chasing far from VWAP.`,
      followUps: ['Plan entry and exit', 'Mark key levels on this chart'],
    };
  }

  const asksLiveChartReview =
    !asksForCode &&
    Boolean(chartCtx?.liveSnapshotText) &&
    (lower.includes('analyze chart') ||
      lower.includes('analyze current chart') ||
      lower.includes('live chart') ||
      lower.includes('chart structure') ||
      lower.includes('current structure') ||
      lower.includes('current bias') ||
      lower.includes('current price') ||
      lower.includes('bullish or bearish') ||
      lower.includes("what's the latest") ||
      lower.includes('whats the latest') ||
      lower.includes('latest on'));

  if (asksLiveChartReview && chartCtx?.liveSnapshotText) {
    const { overviewBlock, levelsBlock, parsed } = buildSimpleChartSummaryLines(chartCtx.liveSnapshotText);
    const posLine =
      chartCtx.positionsSummary && !chartCtx.positionsSummary.startsWith('No open')
        ? `\n\n### Open Positions\n${chartCtx.positionsSummary}`
        : '';
    const bullWatch = parsed.vwap || parsed.swingHigh || 'Resistance';
    const bearWatch = parsed.swingLow || 'Support';
    return {
      ok: true,
      modeUsed: 'normal',
      suggestedCode: null,
      suggestedMode: 'indicator',
      reply:
        `### Live Chart Structure Analysis (${chartCtx.symbol || 'Chart'} · ${chartCtx.timeframe || ''})\n\n` +
        `${overviewBlock}\n\n` +
        `### Key Levels\n${levelsBlock}${posLine}\n\n` +
        `### What to Watch\n` +
        `• **Bullish:** Clean move above \`${bullWatch}\`.\n` +
        `• **Bearish:** Breakdown below \`${bearWatch}\`.`,
      followUps: ['Mark key levels on this chart', 'Plan entry and exit'],
    };
  }

  // Direct data-driven Trading Journal audit in Free Normal Mode
  const asksJournalReview =
    !asksForCode &&
    Boolean(chartCtx?.journalSummary) &&
    (lower.includes('review my journal') ||
      lower.includes('journal performance') ||
      lower.includes('journal review') ||
      lower.includes('trading mistakes') ||
      lower.includes('meri mistakes') ||
      lower.includes('analyze my journal'));

  if (asksJournalReview && chartCtx?.journalSummary) {
    return {
      ok: true,
      modeUsed: 'normal',
      suggestedCode: null,
      suggestedMode: 'indicator',
      reply:
        '**Trading Journal Performance Review:**\n' +
        `${chartCtx.journalSummary}\n\n` +
        '• **Coaching Focus:** Apne Best Setup par size concentrate karein, weakest setup / negative-emotion trades par hard daily stop lagayein, aur har trade me Planned Risk enter karke **R-Multiple** track karein.',
      followUps: ['Analyze current chart structure', 'How to use R:R Position Sizer?'],
    };
  }

  // Market predictions, directional forecasts & live trade opinions require Gemini API (not static software docs)
  const asksMarketPredictionOrAdvice =
    !asksForCode &&
    /\bwill\b.*\b(rally|pump|dump|crash|drop|fall|rise|go\s+up|go\s+down|breakout|hit)\b|\bshould\s+i\s+(buy|sell|long|short|hold)\b|\b(buy|sell)\s+karu\b|\b(upar|neeche)\s+jayega\b|\bprice\s+prediction\b|\bmarket\s+prediction\b|\btomorrow\b.*\b(market|gold|btc|nifty|forex)\b/i.test(
      lower,
    );

  if (asksMarketPredictionOrAdvice) {
    return {
      ok: true,
      modeUsed: 'normal',
      suggestedCode: null,
      suggestedMode: 'indicator',
      requiresApiKey: true,
      reply:
        '### Gemini API Required for Live Macro / Directional Forecasts\n\n' +
        'News-impact predictions, macro forecasts, aur custom Buy/Sell advice built-in **Free Software Guide** mein nahi aate.\n\n' +
        '• **Free Built-In:** Live **Market Tape AI (`15/day`)**, `Backtest Loop`, 1-prompt Strategy Builder, `Economic Calendar`, `COT Report`, aur `Mark key levels` 100% Free hain.\n' +
        '• **With Gemini API Key:** Live macro/news reasoning, Chart Vision analysis, aur open-ended AI answers unlock ho jaate hain.\n\n' +
        'Agar chahein toh **API** mode par switch karke apni Gemini key connect karein.',
      followUps: [
        'COT Report & Institutional Bias kaise dekhein?',
        'Economic Calendar & News Icons guide',
        'Backtest Loop kaise use karein?',
      ],
    };
  }

  let bestScore = 0;
  let bestTopic: KnowledgeTopic | null = null;
  const matchedTopics: Array<{ topic: KnowledgeTopic; score: number }> = [];

  for (const topic of OFFLINE_TOPICS) {
    let score = 0;
    if (topic.phrases) {
      for (const phrase of topic.phrases) {
        if (lower.includes(phrase)) {
          score += 6;
        }
      }
    }
    for (const kw of topic.keywords) {
      if (tokenSet.has(kw)) {
        score += 3;
      } else if (kw.length >= 4 && lower.includes(kw)) {
        score += 2;
      } else if (kw.length >= 5 && tokens.some((tok) => tok.length >= 5 && levenshteinWithin1(tok, kw))) {
        score += 2;
      }
    }
    if (topic.suggestedCode && !asksForCode && !lower.includes('strategy')) {
      score = Math.floor(score / 3);
    }
    if (score > 0) {
      matchedTopics.push({ topic, score });
      if (score > bestScore) {
        bestScore = score;
        bestTopic = topic;
      }
    }
  }

  matchedTopics.sort((a, b) => b.score - a.score);
  if (
    matchedTopics.length >= 2 &&
    !asksForCode &&
    matchedTopics[0].score >= 3 &&
    matchedTopics[1].score >= 3 &&
    !matchedTopics[0].topic.suggestedCode &&
    !matchedTopics[1].topic.suggestedCode
  ) {
    const mergedFollowUps = Array.from(
      new Set([...matchedTopics[0].topic.followUps, ...matchedTopics[1].topic.followUps]),
    ).slice(0, 3);
    return {
      ok: true,
      modeUsed: 'normal',
      suggestedCode: null,
      suggestedMode: 'indicator',
      reply: `${matchedTopics[0].topic.answer}\n\n---\n\n${matchedTopics[1].topic.answer}`,
      followUps: mergedFollowUps,
    };
  }

  if (bestTopic && bestScore >= 2) {
    return {
      ok: true,
      modeUsed: 'normal',
      suggestedCode: bestTopic.suggestedCode ?? null,
      suggestedMode: bestTopic.suggestedMode ?? 'indicator',
      reply: bestTopic.answer,
      followUps: [...bestTopic.followUps],
    };
  }

  const sym = chartCtx?.symbol || 'BTCUSDT';
  const tf = chartCtx?.timeframe || '15m';

  // Explicit "show all features / what can you do" -> clean Free software directory
  const asksFeatureOverview =
    /\bshow\s+all\s+features\b|\bwhat\s+can\s+you\s+do\b|\ball\s+features\b|\bkya\s+kya\s+kar\s+sakte\b|\bsoftware\s+guide\b|\bhelp\b/i.test(
      lower,
    );

  if (asksFeatureOverview) {
    return {
      ok: true,
      modeUsed: 'normal',
      suggestedCode: null,
      suggestedMode: 'indicator',
      reply:
        `### Insiderview Free Built-In Software Guide (${sym} · ${tf})\n\n` +
        'Aap mujhse Insiderview ke kisi bhi tool ke baare mein Hinglish ya English mein pooch sakte hain — **100% Free**:\n\n' +
        '• **Live Market Tape AI (15/day Free)** — Live OHLC, Order Bubbles, Bid/Ask, Heatmap, Orderflow & Time & Sales analysis\n' +
        '• **1-Prompt Strategy Builder & Backtest Loop** — Type any strategy to auto-plot + backtest with Equity Curve, Unseen OOS %, Prop Firms & 2,000-run Monte Carlo\n' +
        '• **Big Trade Bubbles** — `Auto` / `Scalp` / `Day` / `Swing` modes, Buy/Sell Delta split, Trapped ring & Institutional Rays\n' +
        '• **Institutional COT Report & Economic Calendar** — Weekly CFTC bias, COT Sub-Pane, Forex Factory Calendar & chart News icons\n' +
        '• **Orderflow & Profiles** — Footprint, Volume Profile (`SVP`/`PVP`/`FRVP`), Delta Profile, Market Profile (`TPO`) & VWAP\n' +
        '• **HTF Candles, Period Separators & Templates** — Multi-TF overlays, `PDH/PDL` breaks, legend collapse & Cloud Sync\n' +
        '• **Price-Axis `+` & Sub-Bar (`SUB`) Replay** — Hover price axis for instant Alert/Order & realistic lower-TF bar replay\n' +
        '• **Live Trading & Alerts** — `FYERS`, `CoinDCX`, `Exness`, Paper Trading, R:R Position Sizer & Telegram Bot alerts',
      followUps: [...WELCOME_FOLLOW_UPS],
    };
  }

  // Anything outside built-in Insiderview software docs / live chart telemetry -> explain API option cleanly
  return {
    ok: true,
    modeUsed: 'normal',
    suggestedCode: null,
    suggestedMode: 'indicator',
    requiresApiKey: true,
    reply:
      `### Advanced AI Query — Gemini API Optional\n\n` +
      `Yeh query built-in **Free Software Guide** se bahar hai (open-ended AI reasoning, macro/news research, ya Chart Vision ke liye **API** mode chahiye).\n\n` +
      '• **Free Built-In (No Key Needed):** Live **Market Tape AI (`15/day`)**, `Backtest Loop`, 1-prompt Strategy Builder, `Mark key levels`, aur saare software guides.\n' +
      '• **With Gemini API Key:** Chart Vision screenshot analysis, direct Voice Talk, custom Python coding, aur koi bhi open-ended market/orderflow sawaal.',
    followUps: [
      'What can you do?',
      'Backtest Loop kaise use karein?',
      'Big Trade Bubbles kaise kaam karte hain?',
    ],
  };
}
