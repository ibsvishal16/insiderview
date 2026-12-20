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
  reply: string;
  suggestedCode: string | null;
  suggestedMode: 'indicator' | 'backtest';
  followUps: string[];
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
  'What is ETH / RTH?',
  'How does Compare Symbol Overlay work?',
  'What are Unlinked / Blue / Green colors?',
  'How to use R:R Position Sizer?',
  'How to set Trendline & Telegram Alerts?',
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
    title: 'On-Chart R:R Position Sizer & 1-Click Trade Execution',
    phrases: ['position sizer', 'risk reward', 'long position', 'short position', '1 click trade', 'auto qty'],
    keywords: ['sizer', 'risk', 'qty', 'quantity', 'rr', 'r:r', 'position', 'sl', 'tp', 'lot'],
    answer:
      '**On-Chart R:R Position Sizer → 1-Click Trade Execution:**\n' +
      '1. Left toolbar se **Long Position** ya **Short Position** draw karein aur Entry / SL / TP adjust karein.\n' +
      '2. Drawing select karte hi upar **Quick Toolbar** mein milta hai:\n' +
      '   • **Risk % Dropdown (`0.25%` – `5%`):** Account Equity ke hisaab se exact `Qty` auto-calculate hoti hai (`NSE Stocks/F&O` ke liye automatic integer step).\n' +
      '   • **Live `R:R` ratio** (jaise `1:2.5`) aur smart order type badge (**`MKT` / `LMT` / `STP`**).\n' +
      '   • **1-Click `Buy / Sell <qty>` Button:** Direct SL & TP ke saath Paper ya Connected Live Broker par Risk Manager safety ke saath order place karta hai!',
    followUps: ['Paper Trading vs Live Broker kaise switch kare?', 'How to set Trendline & Telegram Alerts?'],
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
    id: 'footprint_orderflow',
    title: 'Footprint Clusters, Imbalance & Volume Bubbles',
    phrases: ['footprint chart', 'volume bubbles', 'delta divergence'],
    keywords: ['footprint', 'imbalance', 'cluster', 'bubbles', 'bid', 'ask', 'auction', 'orderflow'],
    answer:
      '**Footprint & Orderflow Suite Guide:**\n' +
      '• Top toolbar → Chart Type **`Footprint`** select karein aur zoom in karein taaki har price level par **Bid × Ask** volume, **POC**, aur **Stacked Imbalances (300%+)** clearly dikhein.\n' +
      '• **Indicators** mein orderflow overlays bhi available hain: **Volume Bubbles** aur **Delta Divergence (`DIV ↑/↓`)**.',
    followUps: ['Volume Profile, Delta Profile & VWAP kya hai?', 'Chart & Bar Types (Renko/UniRenko) guide'],
  },
  {
    id: 'volume_delta_profile_vwap',
    title: 'Volume Profile, Delta Profile & VWAP Panels',
    phrases: ['volume profile', 'delta profile', 'anchored vwap', 'market profile'],
    keywords: ['vrvp', 'frvp', 'avp', 'svp', 'tpo', 'vdp', 'cvd', 'vwap', 'avwap', 'poc', 'vah', 'val'],
    answer:
      '**Volume Profile, Delta Profile & VWAP (`Indicators` Left Sidebar):**\n' +
      '• **Volume Profile Tab:** `VRVP` (Visible Range), `FRVP` (2-point Fixed Range, 1-click Volume ↔ Delta), `AVP` (Anchored, 1-click Volume ↔ Delta), `SVP` (Session), aur `Market Profile (TPO)`.\n' +
      '• **Delta Profile Tab:** `Visible Delta Profile`, `CVD`, aur `Delta Divergence`.\n' +
      '• **VWAP Tab:** `Session VWAP` (`UTC / Exchange / NSE IST`) aur `Anchored VWAP` (`±1σ/2σ/3σ` bands).',
    followUps: ['Footprint & Imbalance kaise dekhein?', 'How to use R:R Position Sizer?'],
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
    title: 'Bar Replay, Hotkey Manager & Trading Journal',
    phrases: ['bar replay', 'hotkey manager', 'trading journal', 'keyboard shortcuts'],
    keywords: ['replay', 'hotkey', 'hotkeys', 'shortcut', 'shortcuts', 'journal', 'backtest'],
    answer:
      '**Bar Replay, Hotkeys & Trading Journal:**\n' +
      '• **Replay (Top Toolbar):** Kisi bhi historical candle par click karke bar-by-bar market replay practice karein (Paper trading ke saath).\n' +
      '• **Hotkeys (Top-Right):** Apne custom keyboard shortcuts view aur customize karein.\n' +
      '• **Trading Journal (Bottom Panel):** Apne paper aur live trades ka PnL, R:R, screenshots aur notes track karein.',
    followUps: ['Paper Trading vs Live Broker kaise switch kare?', 'What are Unlinked / Blue / Green colors?'],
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
    title: 'Paper Trading, Live Brokers (FYERS / CoinDCX / Exness) & Risk Manager',
    phrases: ['paper trading', 'live broker', 'risk manager', 'switch account'],
    keywords: ['paper', 'broker', 'fyers', 'coindcx', 'exness', 'account', 'equity', 'margin'],
    answer:
      '**Paper Trading & Connected Brokers:**\n' +
      '• Bottom-right **`Switch Account`** se aap **`PAPER`** (virtual \\$100,000 practice account) aur live brokers (**`FYERS`**, **`CoinDCX`**, **`Exness`**) ke beech switch kar sakte hain.\n' +
      '• **Risk Manager Safety:** Daily max loss aur trade limits enforce karta hai; live money trade karne se pehle setups ko hamesha Paper mode mein test karein.',
    followUps: ['How to use R:R Position Sizer?', 'How do Hotkeys & Bar Replay work?'],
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

const GREETING_RE = /^(hi+|hey+|hello+|namaste|namaskar|hola|good\s*(morning|afternoon|evening)|yo)\b[!.,?\s]*$/i;
const THANKS_RE = /^(thanks|thank\s*you|thx|ty|shukriya|dhanyawad|ok|okay|thik\s*hai|nice|great|awesome|cool|got\s*it)\b[!.,?\s]*$/i;
const IDENTITY_RE = /(who\s+are\s+you|what\s+are\s+you|tum\s+kaun|aap\s+kaun|what\s+can\s+you\s+do|introduce\s+yourself)/i;

export function answerOfflineInsiderviewQuestion(
  prompt: string,
  chartCtx?: OfflineAiChartContext,
): OfflineAiReply {
  const cleaned = (prompt || '').trim();
  const lower = cleaned.toLowerCase();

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
        'Main aapko chart buttons (`ETH/RTH`, `Compare`, `Color Linking`), indicators (`SMC`, `CPR/ORB`, `MTF`, `Footprint`, `Volume/Delta Profile`, `VWAP`), Position Sizer, Telegram Alerts, aur Python Strategy code mein instant help karta hoon — bina kisi API key ke!',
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
    const posLine =
      chartCtx.positionsSummary && !chartCtx.positionsSummary.startsWith('No open')
        ? `\n\n**Active Positions:**\n${chartCtx.positionsSummary}`
        : '';
    return {
      ok: true,
      modeUsed: 'normal',
      suggestedCode: null,
      suggestedMode: 'indicator',
      reply:
        `**Entry & Exit Trade Plan (${chartCtx.symbol || 'Chart'} · ${chartCtx.timeframe || ''})**\n` +
        `${chartCtx.liveSnapshotText}${posLine}\n\n` +
        '• **Long Setup Plan:** Wait for pullback/retest near **VWAP / EMA9** or **Swing Low** with bullish volume confirmation. Place SL `1× ATR` below the structure low and target **Swing High** (`TP1 ≥ 1:2 R:R`).\n' +
        '• **Short Setup Plan:** Look for rejection near **Swing High** or breakdown below **VWAP** with bearish delta. Place SL `1× ATR` above resistance and target **Swing Low** (`TP1 ≥ 1:2 R:R`).\n' +
        '• **Tip:** Use **"Mark key levels on this chart"** to plot these levels directly on your chart, then drop the **R:R Position Sizer** tool for automatic risk-based Qty.',
      followUps: ['Mark key levels on this chart', 'Rate my current setup', 'How to use R:R Position Sizer?'],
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
    const isBull = chartCtx.liveSnapshotText.includes('BULLISH');
    const isBear = chartCtx.liveSnapshotText.includes('BEARISH');
    const grade = isBull || isBear ? '7.5 / 10 (Trending Structure)' : '5.5 / 10 (Range / Choppy — Wait for Breakout)';
    const indList =
      Array.isArray(chartCtx.activeIndicators) && chartCtx.activeIndicators.length > 0
        ? chartCtx.activeIndicators.join(', ')
        : 'Clean Price Action (No extra indicators)';
    const posLine =
      chartCtx.positionsSummary && !chartCtx.positionsSummary.startsWith('No open')
        ? `\n• **Open Positions:** ${chartCtx.positionsSummary}`
        : '';
    const journalLine =
      chartCtx.journalSummary && !chartCtx.journalSummary.startsWith('No closed')
        ? `\n\n**Your Journal Edge Check:**\n${chartCtx.journalSummary}`
        : '';
    return {
      ok: true,
      modeUsed: 'normal',
      suggestedCode: null,
      suggestedMode: 'indicator',
      reply:
        `**Setup Rating (${chartCtx.symbol || 'Chart'} · ${chartCtx.timeframe || ''}): ${grade}**\n` +
        `${chartCtx.liveSnapshotText}\n` +
        `• **Active Chart Stack:** ${indList}${posLine}${journalLine}\n\n` +
        '• **Checklist before clicking Buy/Sell:** Confirm alignment with higher timeframe (`MTF`), verify `R:R ≥ 1:2`, and avoid chasing extended candles far from `VWAP`.',
      followUps: ['Plan entry and exit', 'Review my Trading Journal performance', 'Mark key levels on this chart'],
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
    const posLine = chartCtx.positionsSummary && !chartCtx.positionsSummary.startsWith('No open')
      ? `\n\n**Open Positions:**\n${chartCtx.positionsSummary}`
      : '';
    return {
      ok: true,
      modeUsed: 'normal',
      suggestedCode: null,
      suggestedMode: 'indicator',
      reply:
        `**Live Chart Structure Analysis (${chartCtx.symbol || 'Chart'} · ${chartCtx.timeframe || ''})**\n` +
        `${chartCtx.liveSnapshotText}${posLine}\n\n` +
        '• **Actionable Note:** Swing High/Low ke paas Volume Bubbles split ring aur Footprint stacked imbalance confirm karke entry lein. Deeper visual candle-pattern review ke liye **Gemini API** mode me **"Analyze Chart"** click karein.',
      followUps: ['Plan entry and exit', 'Rate my current setup', 'Review my Trading Journal performance'],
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
  return {
    ok: true,
    modeUsed: 'normal',
    suggestedCode: null,
    suggestedMode: 'indicator',
    reply:
      `**Hello! I am Insiderview Assistant (${sym} · ${tf}) — Free Built-In Guide**\n` +
      'Aap mujhse software ke kisi bhi feature ke baare mein Hinglish ya English mein pooch sakte hain:\n' +
      '• **`ETH / RTH`** — Extended vs Regular Trading Hours session filter\n' +
      '• **`Compare`** — Benchmark symbol overlay (Rebased & `%` mode)\n' +
      '• **Color Linking (`Unlinked / Blue / Green / Red`)** — Multi-monitor symbol sync\n' +
      '• **`MTF` Indicators** — Higher timeframe indicators (`1h`, `4h`, `1D`, `1W`)\n' +
      '• **R:R Position Sizer** — Auto Risk % Qty & 1-Click `Buy/Sell` with SL/TP\n' +
      '• **Alerts & Telegram** — Price, Sloped Trendline, RSI/EMA/Supertrend & Telegram Bot\n' +
      '• **Footprint, Volume Profile, Delta Profile, VWAP & Chart Types (`Renko/UniRenko`)**\n' +
      '• **System Health (`Live FPS` + `Export Diagnostics`), Replay, Hotkeys & Python Code Templates**',
    followUps: [...WELCOME_FOLLOW_UPS],
  };
}
