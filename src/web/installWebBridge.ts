/**
 * Insiderview Web Runtime Bridge (`installWebBridge`).
 *
 * Implements `window.insiderview` (`InsiderviewBridge`) natively in the browser so the
 * EXACT SAME `src/App.tsx` (100% TradingView-style Desktop == Web parity) runs seamlessly on
 * Cloudflare Pages (`https://insiderview-web.pages.dev`) without Electron:
 *  - Auth: Live Cloudflare Worker + D1 (Google OAuth, 6-Digit Email OTP, Email+Password, Forgot Password)
 *  - Market Data: Multi-year historical OHLC via Cloudflare Edge (Binance/KuCoin/Bybit/OKX + Dukascopy) + IndexedDB cache
 *  - Live Streaming: Native Browser Binance WebSocket + Cloudflare Edge Quote Poller emitting `live_candle_update` & `live_quote_update`
 *  - Profiles: Browser-side Volume Profile & Delta Profile computation
 *  - Workspace Persistence: Per-user scoped localStorage + automatic 2-way Cloudflare D1 Cloud Sync with Desktop
 *  - AI Assistant: Free built-in Insiderview Assistant + optional Gemini REST API
 */

import {
  mergeLiveEconomicCalendarFeeds,
  parseForexFactoryFeedItems,
  parseTradingViewEconomicEvents,
  type EconomicNewsEvent,
} from '../chart-engine/economic-news';
import {
  buildCftcSocrataQueryPaths,
  mergeCftcRawDatasets,
  type CotReportFeedResponse,
} from '../chart-engine/cot-report';
import {
  DEFAULT_CLOUD_SYNC_URL,
  sharedCloudSyncClient,
  type CloudSyncUser,
} from '../services/cloudSyncClient';
import { CLIENT_SECURITY_REFUSAL_REPLY, checkClientSecurityGuardrail } from '../utils/aiSecurityGuard';
import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GEMINI_MODELS,
  STRICT_GEMINI_TAPE_SYSTEM_INSTRUCTION,
  parseAndSortGeminiModelList,
  redactGeminiSecrets,
  sanitizeGeminiHistory,
  scrubGeminiOutputForLeaks,
} from '../utils/geminiPolicy';
import {
  fetchMobileOhlcCandles,
  fetchWatchlistLiveQuotes,
  subscribeMobileLiveCandle,
  timeframeToMs,
  type MobileSymbolEntry,
} from '../mobile/mobileMarketFeed';
import {
  hasUnexpectedCandleTimeGap,
  loadCachedWebCandles,
  mergeAndDedupeCandles,
  saveCachedWebCandles,
} from '../mobile/webHistoryCache';
import { sanitizeAndAlignMobileCandles } from '../mobile/mobileTimeframeAlign';
import { isSecondsTimeframe } from '../utils/timeframe';
import type {
  AiChatResponse,
  AiConfigStatus,
  AppUpdaterState,
  AuthSessionResponse,
  BackendStatus,
  CanonicalCandle,
  CorporateEventsResponse,
  DeliveryScanResponse,
  ExnessConfigView,
  ExnessConnectionTestResult,
  FiiDiiFlowResponse,
  FoBanMwplResponse,
  FoBuildupScanResponse,
  FootprintAvailability,
  FootprintLatestResponse,
  FootprintQueryResponse,
  ForexBootstrapSyncStatus,
  FyersConfigView,
  FyersConnectionTestResult,
  InsiderviewBridge,
  Instrument,
  LiveBrokerId,
  NseTopMoversResponse,
  OptionChainSnapshot,
  OptionWallScanResponse,
  OrderBookHistorySnapshot,
  OrderBookSnapshotView,
  OrderflowScannerResponse,
  SectorRotationResponse,
  StorageInventoryReport,
  Timeframe,
  TimeSalesResponse,
  TradingBrokerAccountSummary,
} from '../types/market';
import { mergeCandlePreservingRange } from '../utils/candle-merge';

import {
  APP_VERSION,
  compareAppSemver,
  GITHUB_RELEASES_OWNER,
  GITHUB_RELEASES_REPO,
  normalizeReleaseVersion,
} from '../utils/appVersion';

const WEB_APP_VERSION = APP_VERSION;
const WEB_WORKSPACE_PREFIX = 'insiderview_web_ws_v1:';
const WEB_GLOBAL_SETTINGS_KEY = 'insiderview_web_settings_v1';
const WEB_AI_CONFIG_KEY = 'insiderview_web_ai_cfg_v1';
const WEB_SCRIPTS_KEY = 'insiderview_web_scripts_v1';
const WEB_CATALOG_CACHE_KEY = 'insiderview_web_catalog_v4';
const WEB_CATALOG_CACHE_TTL_MS = 30 * 60_000;

interface StoredWorkspaceEntry {
  value: Record<string, unknown>;
  version: number;
  updatedAt: string;
  updatedAtMs?: number;
}

type StreamListener = (event: {
  type: string;
  seq: number;
  timestampMs: number;
  payload: Record<string, unknown>;
}) => void;

const CURATED_WEB_INSTRUMENTS: Instrument[] = [
  // Binance Spot (Top 25 Crypto)
  makeInst('BINANCE:SPOT:BTCUSDT', 'BTCUSDT', 'Bitcoin / Tether (Spot)', 'CRYPTO', 'BTC', 'USDT', 'BINANCE', 'SPOT', 'B-BTC_USDT', 0.01, 2),
  makeInst('BINANCE:SPOT:ETHUSDT', 'ETHUSDT', 'Ethereum / Tether (Spot)', 'CRYPTO', 'ETH', 'USDT', 'BINANCE', 'SPOT', 'B-ETH_USDT', 0.01, 2),
  makeInst('BINANCE:SPOT:SOLUSDT', 'SOLUSDT', 'Solana / Tether (Spot)', 'CRYPTO', 'SOL', 'USDT', 'BINANCE', 'SPOT', 'B-SOL_USDT', 0.01, 2),
  makeInst('BINANCE:SPOT:BNBUSDT', 'BNBUSDT', 'BNB / Tether (Spot)', 'CRYPTO', 'BNB', 'USDT', 'BINANCE', 'SPOT', 'B-BNB_USDT', 0.01, 2),
  makeInst('BINANCE:SPOT:XRPUSDT', 'XRPUSDT', 'XRP / Tether (Spot)', 'CRYPTO', 'XRP', 'USDT', 'BINANCE', 'SPOT', 'B-XRP_USDT', 0.0001, 4),
  makeInst('BINANCE:SPOT:DOGEUSDT', 'DOGEUSDT', 'Dogecoin / Tether (Spot)', 'CRYPTO', 'DOGE', 'USDT', 'BINANCE', 'SPOT', 'B-DOGE_USDT', 0.00001, 5),
  makeInst('BINANCE:SPOT:ADAUSDT', 'ADAUSDT', 'Cardano / Tether (Spot)', 'CRYPTO', 'ADA', 'USDT', 'BINANCE', 'SPOT', 'B-ADA_USDT', 0.0001, 4),
  makeInst('BINANCE:SPOT:AVAXUSDT', 'AVAXUSDT', 'Avalanche / Tether (Spot)', 'CRYPTO', 'AVAX', 'USDT', 'BINANCE', 'SPOT', 'B-AVAX_USDT', 0.01, 2),
  makeInst('BINANCE:SPOT:LINKUSDT', 'LINKUSDT', 'Chainlink / Tether (Spot)', 'CRYPTO', 'LINK', 'USDT', 'BINANCE', 'SPOT', 'B-LINK_USDT', 0.001, 3),
  makeInst('BINANCE:SPOT:SUIUSDT', 'SUIUSDT', 'Sui / Tether (Spot)', 'CRYPTO', 'SUI', 'USDT', 'BINANCE', 'SPOT', 'B-SUI_USDT', 0.0001, 4),
  makeInst('BINANCE:SPOT:TONUSDT', 'TONUSDT', 'Toncoin / Tether (Spot)', 'CRYPTO', 'TON', 'USDT', 'BINANCE', 'SPOT', 'B-TON_USDT', 0.001, 3),
  makeInst('BINANCE:SPOT:DOTUSDT', 'DOTUSDT', 'Polkadot / Tether (Spot)', 'CRYPTO', 'DOT', 'USDT', 'BINANCE', 'SPOT', 'B-DOT_USDT', 0.001, 3),
  makeInst('BINANCE:SPOT:LTCUSDT', 'LTCUSDT', 'Litecoin / Tether (Spot)', 'CRYPTO', 'LTC', 'USDT', 'BINANCE', 'SPOT', 'B-LTC_USDT', 0.01, 2),
  makeInst('BINANCE:SPOT:TRXUSDT', 'TRXUSDT', 'TRON / Tether (Spot)', 'CRYPTO', 'TRX', 'USDT', 'BINANCE', 'SPOT', 'B-TRX_USDT', 0.0001, 4),
  makeInst('BINANCE:SPOT:UNIUSDT', 'UNIUSDT', 'Uniswap / Tether (Spot)', 'CRYPTO', 'UNI', 'USDT', 'BINANCE', 'SPOT', 'B-UNI_USDT', 0.001, 3),
  makeInst('BINANCE:SPOT:AAVEUSDT', 'AAVEUSDT', 'Aave / Tether (Spot)', 'CRYPTO', 'AAVE', 'USDT', 'BINANCE', 'SPOT', 'B-AAVE_USDT', 0.01, 2),
  makeInst('BINANCE:SPOT:NEARUSDT', 'NEARUSDT', 'NEAR Protocol / Tether (Spot)', 'CRYPTO', 'NEAR', 'USDT', 'BINANCE', 'SPOT', 'B-NEAR_USDT', 0.001, 3),
  makeInst('BINANCE:SPOT:ARBUSDT', 'ARBUSDT', 'Arbitrum / Tether (Spot)', 'CRYPTO', 'ARB', 'USDT', 'BINANCE', 'SPOT', 'B-ARB_USDT', 0.0001, 4),
  makeInst('BINANCE:SPOT:OPUSDT', 'OPUSDT', 'Optimism / Tether (Spot)', 'CRYPTO', 'OP', 'USDT', 'BINANCE', 'SPOT', 'B-OP_USDT', 0.001, 3),
  makeInst('BINANCE:SPOT:APTUSDT', 'APTUSDT', 'Aptos / Tether (Spot)', 'CRYPTO', 'APT', 'USDT', 'BINANCE', 'SPOT', 'B-APT_USDT', 0.01, 2),
  makeInst('BINANCE:SPOT:INJUSDT', 'INJUSDT', 'Injective / Tether (Spot)', 'CRYPTO', 'INJ', 'USDT', 'BINANCE', 'SPOT', 'B-INJ_USDT', 0.01, 2),
  makeInst('BINANCE:SPOT:PEPEUSDT', 'PEPEUSDT', 'Pepe / Tether (Spot)', 'CRYPTO', 'PEPE', 'USDT', 'BINANCE', 'SPOT', 'B-PEPE_USDT', 0.00000001, 8),
  makeInst('BINANCE:SPOT:SHIBUSDT', 'SHIBUSDT', 'Shiba Inu / Tether (Spot)', 'CRYPTO', 'SHIB', 'USDT', 'BINANCE', 'SPOT', 'B-SHIB_USDT', 0.00000001, 8),
  makeInst('BINANCE:SPOT:PAXGUSDT', 'PAXGUSDT', 'PAX Gold / Tether (Spot)', 'CRYPTO', 'PAXG', 'USDT', 'BINANCE', 'SPOT', 'B-PAXG_USDT', 0.1, 1),
  makeInst('BINANCE:SPOT:BCHUSDT', 'BCHUSDT', 'Bitcoin Cash / Tether (Spot)', 'CRYPTO', 'BCH', 'USDT', 'BINANCE', 'SPOT', 'B-BCH_USDT', 0.1, 1),

  // Binance USD-M Perpetual Futures (Top 10)
  makeInst('BINANCE:FUTURES:BTCUSDT', 'BTCUSDT', 'BTC / USDT Perpetual Futures', 'CRYPTO', 'BTC', 'USDT', 'BINANCE', 'FUTURES', 'BTCUSDT', 0.1, 1),
  makeInst('BINANCE:FUTURES:ETHUSDT', 'ETHUSDT', 'ETH / USDT Perpetual Futures', 'CRYPTO', 'ETH', 'USDT', 'BINANCE', 'FUTURES', 'ETHUSDT', 0.01, 2),
  makeInst('BINANCE:FUTURES:SOLUSDT', 'SOLUSDT', 'SOL / USDT Perpetual Futures', 'CRYPTO', 'SOL', 'USDT', 'BINANCE', 'FUTURES', 'SOLUSDT', 0.01, 2),
  makeInst('BINANCE:FUTURES:BNBUSDT', 'BNBUSDT', 'BNB / USDT Perpetual Futures', 'CRYPTO', 'BNB', 'USDT', 'BINANCE', 'FUTURES', 'BNBUSDT', 0.01, 2),
  makeInst('BINANCE:FUTURES:XRPUSDT', 'XRPUSDT', 'XRP / USDT Perpetual Futures', 'CRYPTO', 'XRP', 'USDT', 'BINANCE', 'FUTURES', 'XRPUSDT', 0.0001, 4),
  makeInst('BINANCE:FUTURES:DOGEUSDT', 'DOGEUSDT', 'DOGE / USDT Perpetual Futures', 'CRYPTO', 'DOGE', 'USDT', 'BINANCE', 'FUTURES', 'DOGEUSDT', 0.00001, 5),
  makeInst('BINANCE:FUTURES:SUIUSDT', 'SUIUSDT', 'SUI / USDT Perpetual Futures', 'CRYPTO', 'SUI', 'USDT', 'BINANCE', 'FUTURES', 'SUIUSDT', 0.0001, 4),
  makeInst('BINANCE:FUTURES:AVAXUSDT', 'AVAXUSDT', 'AVAX / USDT Perpetual Futures', 'CRYPTO', 'AVAX', 'USDT', 'BINANCE', 'FUTURES', 'AVAXUSDT', 0.01, 2),
  makeInst('BINANCE:FUTURES:LINKUSDT', 'LINKUSDT', 'LINK / USDT Perpetual Futures', 'CRYPTO', 'LINK', 'USDT', 'BINANCE', 'FUTURES', 'LINKUSDT', 0.001, 3),
  makeInst('BINANCE:FUTURES:ADAUSDT', 'ADAUSDT', 'ADA / USDT Perpetual Futures', 'CRYPTO', 'ADA', 'USDT', 'BINANCE', 'FUTURES', 'ADAUSDT', 0.0001, 4),

  // CoinDCX Spot & Futures (core seeds before full live cloud catalog hydrates ~1,700+ CoinDCX pairs)
  makeInst('COINDCX:SPOT:BTCUSDT', 'BTCUSDT', 'BTC/USDT Spot (CoinDCX)', 'CRYPTO', 'BTC', 'USDT', 'COINDCX', 'SPOT', 'B-BTC_USDT', 0.01, 2),
  makeInst('COINDCX:SPOT:ETHUSDT', 'ETHUSDT', 'ETH/USDT Spot (CoinDCX)', 'CRYPTO', 'ETH', 'USDT', 'COINDCX', 'SPOT', 'B-ETH_USDT', 0.01, 2),
  makeInst('COINDCX:SPOT:SOLUSDT', 'SOLUSDT', 'SOL/USDT Spot (CoinDCX)', 'CRYPTO', 'SOL', 'USDT', 'COINDCX', 'SPOT', 'B-SOL_USDT', 0.01, 2),
  makeInst('COINDCX:SPOT:BTCINR', 'BTCINR', 'BTC/INR Spot (CoinDCX)', 'CRYPTO', 'BTC', 'INR', 'COINDCX', 'SPOT', 'I-BTC_INR', 0.01, 2),
  makeInst('COINDCX:SPOT:ETHINR', 'ETHINR', 'ETH/INR Spot (CoinDCX)', 'CRYPTO', 'ETH', 'INR', 'COINDCX', 'SPOT', 'I-ETH_INR', 0.01, 2),
  makeInst('COINDCX:FUTURES:BTCUSDT', 'BTCUSDT', 'BTC/USDT Perp (CoinDCX)', 'CRYPTO', 'BTC', 'USDT', 'COINDCX', 'FUTURES', 'B-BTC_USDT', 0.1, 1),
  makeInst('COINDCX:FUTURES:ETHUSDT', 'ETHUSDT', 'ETH/USDT Perp (CoinDCX)', 'CRYPTO', 'ETH', 'USDT', 'COINDCX', 'FUTURES', 'B-ETH_USDT', 0.01, 2),
  makeInst('COINDCX:FUTURES:SOLUSDT', 'SOLUSDT', 'SOL/USDT Perp (CoinDCX)', 'CRYPTO', 'SOL', 'USDT', 'COINDCX', 'FUTURES', 'B-SOL_USDT', 0.01, 2),

  // All 32 Forex, Metals, Energy & Crypto-CFD (exact Desktop Swissquote · Dukascopy parity)
  makeInst('EXNESS:FOREX:BTCUSD', 'BTCUSD', 'Bitcoin / US Dollar', 'FOREX', 'BTC', 'USD', 'EXNESS_API', 'FOREX', 'BTCUSD', 0.01, 2),
  makeInst('EXNESS:FOREX:ETHUSD', 'ETHUSD', 'Ethereum / US Dollar', 'FOREX', 'ETH', 'USD', 'EXNESS_API', 'FOREX', 'ETHUSD', 0.01, 2),
  makeInst('EXNESS:FOREX:XAUUSD', 'XAUUSD', 'Gold / US Dollar', 'FOREX', 'XAU', 'USD', 'EXNESS_API', 'FOREX', 'XAUUSD', 0.01, 2),
  makeInst('EXNESS:FOREX:XAGUSD', 'XAGUSD', 'Silver / US Dollar', 'FOREX', 'XAG', 'USD', 'EXNESS_API', 'FOREX', 'XAGUSD', 0.001, 3),
  makeInst('EXNESS:FOREX:USOIL', 'USOIL', 'US Crude Oil (WTI)', 'FOREX', 'USOIL', 'USD', 'EXNESS_API', 'FOREX', 'USOIL', 0.01, 2),
  makeInst('EXNESS:FOREX:EURUSD', 'EURUSD', 'Euro / US Dollar', 'FOREX', 'EUR', 'USD', 'EXNESS_API', 'FOREX', 'EURUSD', 0.0001, 5),
  makeInst('EXNESS:FOREX:GBPUSD', 'GBPUSD', 'British Pound / US Dollar', 'FOREX', 'GBP', 'USD', 'EXNESS_API', 'FOREX', 'GBPUSD', 0.0001, 5),
  makeInst('EXNESS:FOREX:NZDUSD', 'NZDUSD', 'New Zealand Dollar / US Dollar', 'FOREX', 'NZD', 'USD', 'EXNESS_API', 'FOREX', 'NZDUSD', 0.0001, 5),
  makeInst('EXNESS:FOREX:AUDUSD', 'AUDUSD', 'Australian Dollar / US Dollar', 'FOREX', 'AUD', 'USD', 'EXNESS_API', 'FOREX', 'AUDUSD', 0.0001, 5),
  makeInst('EXNESS:FOREX:EURGBP', 'EURGBP', 'Euro / British Pound', 'FOREX', 'EUR', 'GBP', 'EXNESS_API', 'FOREX', 'EURGBP', 0.0001, 5),
  makeInst('EXNESS:FOREX:EURAUD', 'EURAUD', 'Euro / Australian Dollar', 'FOREX', 'EUR', 'AUD', 'EXNESS_API', 'FOREX', 'EURAUD', 0.0001, 5),
  makeInst('EXNESS:FOREX:GBPAUD', 'GBPAUD', 'British Pound / Australian Dollar', 'FOREX', 'GBP', 'AUD', 'EXNESS_API', 'FOREX', 'GBPAUD', 0.0001, 5),
  makeInst('EXNESS:FOREX:USDCAD', 'USDCAD', 'US Dollar / Canadian Dollar', 'FOREX', 'USD', 'CAD', 'EXNESS_API', 'FOREX', 'USDCAD', 0.0001, 5),
  makeInst('EXNESS:FOREX:NZDCAD', 'NZDCAD', 'New Zealand Dollar / Canadian Dollar', 'FOREX', 'NZD', 'CAD', 'EXNESS_API', 'FOREX', 'NZDCAD', 0.0001, 5),
  makeInst('EXNESS:FOREX:GBPCAD', 'GBPCAD', 'British Pound / Canadian Dollar', 'FOREX', 'GBP', 'CAD', 'EXNESS_API', 'FOREX', 'GBPCAD', 0.0001, 5),
  makeInst('EXNESS:FOREX:EURCAD', 'EURCAD', 'Euro / Canadian Dollar', 'FOREX', 'EUR', 'CAD', 'EXNESS_API', 'FOREX', 'EURCAD', 0.0001, 5),
  makeInst('EXNESS:FOREX:AUDCAD', 'AUDCAD', 'Australian Dollar / Canadian Dollar', 'FOREX', 'AUD', 'CAD', 'EXNESS_API', 'FOREX', 'AUDCAD', 0.0001, 5),
  makeInst('EXNESS:FOREX:EURJPY', 'EURJPY', 'Euro / Japanese Yen', 'FOREX', 'EUR', 'JPY', 'EXNESS_API', 'FOREX', 'EURJPY', 0.01, 3),
  makeInst('EXNESS:FOREX:NZDJPY', 'NZDJPY', 'New Zealand Dollar / Japanese Yen', 'FOREX', 'NZD', 'JPY', 'EXNESS_API', 'FOREX', 'NZDJPY', 0.01, 3),
  makeInst('EXNESS:FOREX:GBPJPY', 'GBPJPY', 'British Pound / Japanese Yen', 'FOREX', 'GBP', 'JPY', 'EXNESS_API', 'FOREX', 'GBPJPY', 0.01, 3),
  makeInst('EXNESS:FOREX:USDJPY', 'USDJPY', 'US Dollar / Japanese Yen', 'FOREX', 'USD', 'JPY', 'EXNESS_API', 'FOREX', 'USDJPY', 0.01, 3),
  makeInst('EXNESS:FOREX:CADJPY', 'CADJPY', 'Canadian Dollar / Japanese Yen', 'FOREX', 'CAD', 'JPY', 'EXNESS_API', 'FOREX', 'CADJPY', 0.01, 3),
  makeInst('EXNESS:FOREX:CHFJPY', 'CHFJPY', 'Swiss Franc / Japanese Yen', 'FOREX', 'CHF', 'JPY', 'EXNESS_API', 'FOREX', 'CHFJPY', 0.01, 3),
  makeInst('EXNESS:FOREX:AUDJPY', 'AUDJPY', 'Australian Dollar / Japanese Yen', 'FOREX', 'AUD', 'JPY', 'EXNESS_API', 'FOREX', 'AUDJPY', 0.01, 3),
  makeInst('EXNESS:FOREX:USDCHF', 'USDCHF', 'US Dollar / Swiss Franc', 'FOREX', 'USD', 'CHF', 'EXNESS_API', 'FOREX', 'USDCHF', 0.0001, 5),
  makeInst('EXNESS:FOREX:EURCHF', 'EURCHF', 'Euro / Swiss Franc', 'FOREX', 'EUR', 'CHF', 'EXNESS_API', 'FOREX', 'EURCHF', 0.0001, 5),
  makeInst('EXNESS:FOREX:CADCHF', 'CADCHF', 'Canadian Dollar / Swiss Franc', 'FOREX', 'CAD', 'CHF', 'EXNESS_API', 'FOREX', 'CADCHF', 0.0001, 5),
  makeInst('EXNESS:FOREX:GBPCHF', 'GBPCHF', 'British Pound / Swiss Franc', 'FOREX', 'GBP', 'CHF', 'EXNESS_API', 'FOREX', 'GBPCHF', 0.0001, 5),
  makeInst('EXNESS:FOREX:AUDCHF', 'AUDCHF', 'Australian Dollar / Swiss Franc', 'FOREX', 'AUD', 'CHF', 'EXNESS_API', 'FOREX', 'AUDCHF', 0.0001, 5),
  makeInst('EXNESS:FOREX:NZDCHF', 'NZDCHF', 'New Zealand Dollar / Swiss Franc', 'FOREX', 'NZD', 'CHF', 'EXNESS_API', 'FOREX', 'NZDCHF', 0.0001, 5),
  makeInst('EXNESS:FOREX:GBPNZD', 'GBPNZD', 'British Pound / New Zealand Dollar', 'FOREX', 'GBP', 'NZD', 'EXNESS_API', 'FOREX', 'GBPNZD', 0.0001, 5),
  makeInst('EXNESS:FOREX:EURNZD', 'EURNZD', 'Euro / New Zealand Dollar', 'FOREX', 'EUR', 'NZD', 'EXNESS_API', 'FOREX', 'EURNZD', 0.0001, 5),
  makeInst('EXNESS:FOREX:AUDNZD', 'AUDNZD', 'Australian Dollar / New Zealand Dollar', 'FOREX', 'AUD', 'NZD', 'EXNESS_API', 'FOREX', 'AUDNZD', 0.0001, 5),

  // Indian NSE Indices & Top Liquid F&O Equities (via Cloudflare Edge NSE/Yahoo Proxy)
  makeInst('FYERS:INDEX:NIFTY50', 'NIFTY50', 'NIFTY 50 Index', 'INDEX', 'NIFTY', 'INR', 'FYERS', 'INDEX', 'NSE:NIFTY50-INDEX', 0.05, 2),
  makeInst('FYERS:INDEX:BANKNIFTY', 'BANKNIFTY', 'NIFTY BANK Index', 'INDEX', 'BANKNIFTY', 'INR', 'FYERS', 'INDEX', 'NSE:NIFTYBANK-INDEX', 0.05, 2),
  makeInst('FYERS:INDEX:INDIAVIX', 'INDIAVIX', 'India VIX Volatility', 'INDEX', 'INDIAVIX', 'INR', 'FYERS', 'INDEX', 'NSE:INDIAVIX-INDEX', 0.01, 2),
  makeInst('FYERS:INDEX:FINNIFTY', 'FINNIFTY', 'NIFTY Financial Services', 'INDEX', 'FINNIFTY', 'INR', 'FYERS', 'INDEX', 'NSE:FINNIFTY-INDEX', 0.05, 2),
  makeInst('FYERS:INDEX:MIDCPNIFTY', 'MIDCPNIFTY', 'NIFTY Midcap Select', 'INDEX', 'MIDCPNIFTY', 'INR', 'FYERS', 'INDEX', 'NSE:MIDCPNIFTY-INDEX', 0.05, 2),
  makeInst('FYERS:STOCK:RELIANCE', 'RELIANCE', 'Reliance Industries Ltd', 'STOCK', 'RELIANCE', 'INR', 'FYERS', 'STOCK', 'NSE:RELIANCE-EQ', 0.05, 2),
  makeInst('FYERS:STOCK:HDFCBANK', 'HDFCBANK', 'HDFC Bank Ltd', 'STOCK', 'HDFCBANK', 'INR', 'FYERS', 'STOCK', 'NSE:HDFCBANK-EQ', 0.05, 2),
  makeInst('FYERS:STOCK:TCS', 'TCS', 'Tata Consultancy Services', 'STOCK', 'TCS', 'INR', 'FYERS', 'STOCK', 'NSE:TCS-EQ', 0.05, 2),
  makeInst('FYERS:STOCK:ICICIBANK', 'ICICIBANK', 'ICICI Bank Ltd', 'STOCK', 'ICICIBANK', 'INR', 'FYERS', 'STOCK', 'NSE:ICICIBANK-EQ', 0.05, 2),
  makeInst('FYERS:STOCK:INFY', 'INFY', 'Infosys Ltd', 'STOCK', 'INFY', 'INR', 'FYERS', 'STOCK', 'NSE:INFY-EQ', 0.05, 2),
  makeInst('FYERS:STOCK:SBIN', 'SBIN', 'State Bank of India', 'STOCK', 'SBIN', 'INR', 'FYERS', 'STOCK', 'NSE:SBIN-EQ', 0.05, 2),
  makeInst('FYERS:STOCK:TATAMOTORS', 'TATAMOTORS', 'Tata Motors Ltd', 'STOCK', 'TATAMOTORS', 'INR', 'FYERS', 'STOCK', 'NSE:TATAMOTORS-EQ', 0.05, 2),
  makeInst('FYERS:STOCK:BAJFINANCE', 'BAJFINANCE', 'Bajaj Finance Ltd', 'STOCK', 'BAJFINANCE', 'INR', 'FYERS', 'STOCK', 'NSE:BAJFINANCE-EQ', 0.05, 2),
  makeInst('FYERS:STOCK:LT', 'LT', 'Larsen & Toubro Ltd', 'STOCK', 'LT', 'INR', 'FYERS', 'STOCK', 'NSE:LT-EQ', 0.05, 2),
  makeInst('FYERS:STOCK:ITC', 'ITC', 'ITC Ltd', 'STOCK', 'ITC', 'INR', 'FYERS', 'STOCK', 'NSE:ITC-EQ', 0.05, 2),
];

function makeInst(
  id: string,
  symbol: string,
  displayName: string,
  assetCategory: Instrument['assetCategory'],
  baseCurrency: string,
  quoteCurrency: string,
  dataProvider: Instrument['dataProvider'],
  productType: Instrument['productType'],
  providerPair: string,
  pipSize: number,
  pricePrecision: number,
): Instrument {
  return {
    id,
    symbol,
    displayName,
    assetCategory,
    baseCurrency,
    quoteCurrency,
    dataProvider,
    productType,
    providerPair,
    pipSize,
    pricePrecision,
    isActive: true,
    feedStatus: 'DISCOVERED_ACTIVE',
  };
}

function toMobileSymbolEntry(inst: Instrument): MobileSymbolEntry {
  let provider: MobileSymbolEntry['provider'] = 'BINANCE_SPOT';
  if (inst.dataProvider === 'FYERS' || inst.dataProvider === 'NSE') {
    provider = 'FYERS';
  } else if (inst.dataProvider === 'EXNESS_API' || inst.productType === 'FOREX') {
    provider = 'EXNESS_API';
  } else if (inst.dataProvider === 'COINDCX' || String(inst.dataProvider).startsWith('COINDCX_')) {
    provider = inst.productType === 'FUTURES' || String(inst.dataProvider) === 'COINDCX_FUTURES'
      ? 'COINDCX_FUTURES'
      : 'COINDCX_SPOT';
  } else if (inst.productType === 'FUTURES') {
    provider = 'BINANCE_FUTURES';
  }
  const category: MobileSymbolEntry['category'] =
    provider === 'FYERS'
      ? 'INDIAN'
      : inst.symbol === 'XAUUSD' || inst.symbol === 'XAGUSD' || inst.symbol === 'USOIL'
        ? 'METALS'
        : inst.assetCategory === 'FOREX'
          ? 'FOREX'
          : 'CRYPTO';
  return {
    id: inst.id,
    symbol: inst.symbol,
    displayName: inst.displayName,
    provider,
    productType: inst.productType || 'SPOT',
    category,
    pricePrecision: inst.pricePrecision,
    pipSize: inst.pipSize,
    providerPair: inst.providerPair,
  };
}

const memoryWorkspaceStore = new Map<string, Record<string, StoredWorkspaceEntry>>();

function isAllowedExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol === 'https:') return true;
    return (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    );
  } catch {
    return false;
  }
}

/**
 * Opens a new tab/window without passing `'noopener,noreferrer'` in `windowFeatures`,
 * because browsers return `null` per spec even when allowed; clears `.opener` immediately instead.
 */
function openWindowSafely(url: string, target = '_blank', features?: string): boolean {
  if (typeof window === 'undefined' || typeof window.open !== 'function') {
    return false;
  }
  const win = features ? window.open(url, target, features) : window.open(url, target);
  if (win) {
    try {
      win.opener = null;
    } catch {
      // Cross-origin opener assignment may throw in strict sandboxes
    }
  }
  return Boolean(win);
}

function normalizeStoredWorkspaceMap(
  rawMap: Record<string, unknown>,
): Record<string, StoredWorkspaceEntry> {
  const normalized: Record<string, StoredWorkspaceEntry> = {};
  for (const [k, rawEntry] of Object.entries(rawMap)) {
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) continue;
    const rec = rawEntry as Record<string, unknown>;
    if (
      'value' in rec &&
      rec.value &&
      typeof rec.value === 'object' &&
      !Array.isArray(rec.value) &&
      typeof rec.version === 'number'
    ) {
      const updatedAt = typeof rec.updatedAt === 'string' ? rec.updatedAt : '';
      const parsedMs =
        typeof rec.updatedAtMs === 'number' && Number.isFinite(rec.updatedAtMs)
          ? rec.updatedAtMs
          : updatedAt
            ? Date.parse(updatedAt) || 0
            : 0;
      normalized[k] = {
        value: rec.value as Record<string, unknown>,
        version: Number.isFinite(rec.version) ? Math.max(0, Math.floor(rec.version)) : 0,
        updatedAt,
        updatedAtMs: parsedMs,
      };
    } else {
      // Legacy raw localStorage workspace entry (stored without metadata envelope)
      normalized[k] = {
        value: rec,
        version: 0,
        updatedAt: '',
        updatedAtMs: 0,
      };
    }
  }
  return normalized;
}

function readUserWorkspaceMap(userId: string): Record<string, StoredWorkspaceEntry> {
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function') {
      const raw = localStorage.getItem(`${WEB_WORKSPACE_PREFIX}${userId}`);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const normalized = normalizeStoredWorkspaceMap(parsed);
          memoryWorkspaceStore.set(userId, normalized);
          return { ...normalized };
        }
      }
    }
  } catch {
    // Private browsing / restricted storage fallback
  }
  const mem = memoryWorkspaceStore.get(userId);
  return mem ? { ...mem } : {};
}

function writeUserWorkspaceMap(userId: string, map: Record<string, StoredWorkspaceEntry>): void {
  memoryWorkspaceStore.set(userId, { ...map });
  if (typeof localStorage === 'undefined' || typeof localStorage.setItem !== 'function') return;
  const serialized = JSON.stringify(map);
  try {
    localStorage.setItem(`${WEB_WORKSPACE_PREFIX}${userId}`, serialized);
  } catch {
    // Reclaim quota from disposable symbol catalog cache before retrying critical user workspace write
    try {
      for (let i = localStorage.length - 1; i >= 0; i -= 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith('insiderview_web_catalog')) {
          localStorage.removeItem(k);
        }
      }
      localStorage.setItem(`${WEB_WORKSPACE_PREFIX}${userId}`, serialized);
    } catch {
      // Final fallback remains in memoryWorkspaceStore
    }
  }
}

function isJwtTokenExpired(token: string): boolean {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return true;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const json = JSON.parse(atob(padded)) as { exp?: number };
    if (typeof json.exp === 'number' && Number.isFinite(json.exp)) {
      return json.exp * 1000 <= Date.now() + 5_000;
    }
    return false;
  } catch {
    return true;
  }
}

function buildAuthSessionResponse(
  cloudUser: CloudSyncUser,
  cloudToken: string,
  providerLabel: string,
  rememberMe = true,
): AuthSessionResponse {
  const workspace = readUserWorkspaceMap(cloudUser.id);
  const nowIso = new Date().toISOString();
  return {
    ok: true,
    authenticated: true,
    hasRegisteredUsers: true,
    authProvider: providerLabel,
    cloudSyncActive: true,
    rememberMe,
    expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    legacyImportAvailable: false,
    legacyKeys: [],
    user: {
      id: cloudUser.id,
      fullName: cloudUser.displayName || cloudUser.email.split('@')[0] || 'Trader',
      email: cloudUser.email,
      termsAcceptedAt: nowIso,
      termsVersion: '1.0',
      isActive: true,
      createdAt: nowIso,
      updatedAt: nowIso,
      lastLoginAt: nowIso,
      version: 1,
    },
    workspace,
    cloudToken,
    cloudRefreshToken: sharedCloudSyncClient.getState().refreshToken ?? null,
    cloudUser,
  };
}

function computeBrowserVolumeProfile(
  candles: readonly CanonicalCandle[],
  rowsCount: number,
  valueAreaPercent: number,
  instrumentId: string,
  symbol: string,
  timeframe: string,
): Record<string, unknown> {
  if (candles.length === 0) {
    return { instrumentId, symbol, timeframe, hasData: false, rows: [], totalVolume: 0 };
  }
  let minLow = Number.POSITIVE_INFINITY;
  let maxHigh = Number.NEGATIVE_INFINITY;
  for (const c of candles) {
    if (c.low < minLow) minLow = c.low;
    if (c.high > maxHigh) maxHigh = c.high;
  }
  const bins = Math.max(12, Math.min(120, Math.floor(rowsCount || 40)));
  const span = Math.max(maxHigh - minLow, 1e-8);
  const step = span / bins;
  const volArr = new Float64Array(bins);
  const buyArr = new Float64Array(bins);
  const sellArr = new Float64Array(bins);

  let totalVolume = 0;
  for (const c of candles) {
    const vol = Math.max(0, c.volume || 0);
    if (vol <= 0) continue;
    totalVolume += vol;
    const isBull = c.close >= c.open;
    const bodyRatio = c.high > c.low ? Math.min(0.85, Math.max(0.15, (c.close - c.low) / (c.high - c.low))) : 0.5;
    const buyShare = isBull ? Math.max(0.55, bodyRatio) : Math.min(0.45, bodyRatio);
    const lowIdx = Math.max(0, Math.min(bins - 1, Math.floor((c.low - minLow) / step)));
    const highIdx = Math.max(0, Math.min(bins - 1, Math.floor((c.high - minLow) / step)));
    const touched = highIdx - lowIdx + 1;
    const perBin = vol / touched;
    for (let i = lowIdx; i <= highIdx; i += 1) {
      volArr[i] += perBin;
      buyArr[i] += perBin * buyShare;
      sellArr[i] += perBin * (1 - buyShare);
    }
  }

  let pocIdx = 0;
  for (let i = 1; i < bins; i += 1) {
    if (volArr[i] > volArr[pocIdx]) pocIdx = i;
  }
  const targetVa = totalVolume * Math.max(0.1, Math.min(0.99, (valueAreaPercent || 70) / 100));
  let vaAcc = volArr[pocIdx];
  let vaLowIdx = pocIdx;
  let vaHighIdx = pocIdx;
  while (vaAcc < targetVa && (vaLowIdx > 0 || vaHighIdx < bins - 1)) {
    const upVol = vaHighIdx < bins - 1 ? volArr[vaHighIdx + 1] : -1;
    const dnVol = vaLowIdx > 0 ? volArr[vaLowIdx - 1] : -1;
    if (upVol >= dnVol && vaHighIdx < bins - 1) {
      vaHighIdx += 1;
      vaAcc += volArr[vaHighIdx];
    } else if (vaLowIdx > 0) {
      vaLowIdx -= 1;
      vaAcc += volArr[vaLowIdx];
    } else {
      break;
    }
  }

  const rows = Array.from({ length: bins }, (_, i) => ({
    price: Number((minLow + (i + 0.5) * step).toFixed(6)),
    priceLow: minLow + i * step,
    priceHigh: minLow + (i + 1) * step,
    volume: volArr[i],
    buyVolume: buyArr[i],
    sellVolume: sellArr[i],
    delta: buyArr[i] - sellArr[i],
    inValueArea: i >= vaLowIdx && i <= vaHighIdx,
    isPoc: i === pocIdx,
  }));

  return {
    instrumentId,
    symbol,
    timeframe,
    hasData: totalVolume > 0,
    source: 'web_ohlc_estimate',
    totalVolume,
    pocPrice: rows[pocIdx]?.price ?? 0,
    vahPrice: rows[vaHighIdx]?.priceHigh ?? maxHigh,
    valPrice: rows[vaLowIdx]?.priceLow ?? minLow,
    minPrice: minLow,
    maxPrice: maxHigh,
    rows,
  };
}

export function resolveWebBinanceOrderflowTarget(
  inst: Pick<Instrument, 'id' | 'symbol' | 'providerSymbol' | 'dataProvider' | 'productType'>,
): {
  binanceSymbol: string;
  isFutures: boolean;
  providerTag: 'BINANCE_SPOT' | 'BINANCE_FUTURES';
} | null {
  const provUpper = String(inst.dataProvider || '').toUpperCase();
  const cleanId = String(inst.id || '').toUpperCase();
  const cleanSym = String(inst.symbol || '')
    .toUpperCase()
    .replace(/^B-/, '')
    .replace(/[^A-Z0-9]/g, '');

  if (provUpper === 'BINANCE' || provUpper === 'BINANCE_SPOT' || provUpper === 'BINANCE_FUTURES') {
    if (!cleanSym) return null;
    const isFutures = provUpper === 'BINANCE_FUTURES' || inst.productType === 'FUTURES';
    return {
      binanceSymbol: cleanSym,
      isFutures,
      providerTag: isFutures ? 'BINANCE_FUTURES' : 'BINANCE_SPOT',
    };
  }

  // EXNESS:FOREX:BTCUSD & EXNESS:FOREX:ETHUSD are already powered by Binance Spot candles/quotes
  if (
    (provUpper === 'EXNESS' || provUpper === 'EXNESS_API' || cleanId.startsWith('EXNESS:')) &&
    (cleanSym === 'BTCUSD' || cleanSym === 'ETHUSD')
  ) {
    return {
      binanceSymbol: `${cleanSym}T`,
      isFutures: false,
      providerTag: 'BINANCE_SPOT',
    };
  }

  // CoinDCX USDT Spot/Futures pairs (e.g. B-BTC_USDT / BTCUSDT) mirror Binance USDT liquidity
  if (provUpper === 'COINDCX') {
    const rawPair = String(inst.providerSymbol || inst.symbol || '')
      .toUpperCase()
      .replace(/^B-/, '')
      .replace(/[^A-Z0-9]/g, '');
    if (rawPair.endsWith('USDT') && rawPair.length > 4) {
      const isFutures = inst.productType === 'FUTURES';
      return {
        binanceSymbol: rawPair,
        isFutures,
        providerTag: isFutures ? 'BINANCE_FUTURES' : 'BINANCE_SPOT',
      };
    }
  }

  return null;
}

export function createWebBridge(): InsiderviewBridge {
  const startedAtMs = Date.now();
  const catalog: Instrument[] = [...CURATED_WEB_INSTRUMENTS];
  const catalogById = new Map<string, Instrument>();
  const registerCatalogInstrument = (inst: Instrument, pushToList: boolean) => {
    const idKey = inst.id.toUpperCase();
    if (pushToList && catalogById.has(idKey)) return false;
    if (pushToList) catalog.push(inst);
    catalogById.set(idKey, inst);
    // Also index Desktop-style provider aliases (e.g. BINANCE_SPOT:BTCUSDT, COINDCX_FUTURES:BTCUSDT)
    const prov = String(inst.dataProvider || '').toUpperCase();
    const prod = String(inst.productType || 'SPOT').toUpperCase();
    const sym = inst.symbol.toUpperCase();
    if (prov === 'BINANCE') {
      catalogById.set(`BINANCE_${prod === 'FUTURES' ? 'FUTURES' : 'SPOT'}:${sym}`, inst);
    } else if (prov === 'COINDCX') {
      catalogById.set(`COINDCX_${prod === 'FUTURES' ? 'FUTURES' : 'SPOT'}:${sym}`, inst);
    }
    return true;
  };
  for (const seed of catalog) {
    registerCatalogInstrument(seed, false);
  }
  const MAX_MEM_CANDLE_SERIES = 16;
  const latestCandleCache = new Map<string, CanonicalCandle[]>();
  const getCachedCandleSeries = (key: string): CanonicalCandle[] | undefined => {
    const hit = latestCandleCache.get(key);
    if (hit !== undefined) {
      latestCandleCache.delete(key);
      latestCandleCache.set(key, hit);
    }
    return hit;
  };
  const setCachedCandleSeries = (key: string, series: CanonicalCandle[]) => {
    if (latestCandleCache.has(key)) {
      latestCandleCache.delete(key);
    } else if (latestCandleCache.size >= MAX_MEM_CANDLE_SERIES) {
      const oldest = latestCandleCache.keys().next().value;
      if (oldest !== undefined) latestCandleCache.delete(oldest);
    }
    latestCandleCache.set(key, series);
  };
  const fetchJsonWithTimeout = async <T,>(url: string, timeoutMs = 12_000): Promise<T | null> => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: controller?.signal,
      });
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch {
      return null;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  };
  const inFlightCandleRequests = new Map<string, ReturnType<InsiderviewBridge['candles']['get']>>();
  const quotesBatchCache = new Map<string, { expiresAtMs: number; result: Awaited<ReturnType<NonNullable<NonNullable<InsiderviewBridge['quotes']>['batch']>>> }>();
  const streamListeners = new Set<StreamListener>();
  const statusListeners = new Set<(status: BackendStatus) => void>();
  const updaterListeners = new Set<(state: AppUpdaterState) => void>();
  const activeStreams = new Map<
    string,
    {
      stop: () => void;
      restart: () => void;
      owners: Set<string>;
      entry: MobileSymbolEntry;
      timeframe: Timeframe;
      state: 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'DISCONNECTED';
      transport: 'WEBSOCKET' | 'REST_FALLBACK';
    }
  >();
  let eventSeq = 1;
  let fullCatalogSyncPromise: Promise<number> | null = null;
  let fullCatalogSyncedOnce = false;
  let linkChannel: BroadcastChannel | null = null;
  const linkListeners = new Set<(payload: Record<string, unknown>) => void>();

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      linkChannel = new BroadcastChannel('insiderview_web_link_bus_v1');
      linkChannel.onmessage = (ev) => {
        if (ev.data && typeof ev.data === 'object') {
          for (const cb of linkListeners) {
            try {
              cb(ev.data as Record<string, unknown>);
            } catch {
              // Ignore listener errors
            }
          }
        }
      };
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('beforeunload', () => {
          try {
            linkChannel?.close();
          } catch {
            // Ignore close errors
          }
          linkChannel = null;
        });
      }
    } catch {
      linkChannel = null;
    }
  }

  const emitStreamEvent = (type: string, payload: Record<string, unknown>) => {
    const evt = {
      type,
      seq: eventSeq++,
      timestampMs: Date.now(),
      payload,
    };
    for (const cb of streamListeners) {
      try {
        cb(evt);
      } catch {
        // Ignore individual listener errors
      }
    }
  };

  const resolveInstrument = (instrumentId?: string, symbol?: string): Instrument => {
    const rawId = String(instrumentId || '').trim().toUpperCase();
    if (rawId) {
      const exact = catalogById.get(rawId);
      if (exact) return exact;
    }
    const rawCandidate = String(symbol || rawId || 'BTCUSDT').trim().toUpperCase();
    const cleanSym = rawCandidate.replace(
      /^(?:(?:BINANCE|BINANCE_SPOT|BINANCE_FUTURES|COINDCX|COINDCX_SPOT|COINDCX_FUTURES|EXNESS|EXNESS_API|SWISSQUOTE|FYERS|NSE|BSE|DERIBIT|FOREX|SPOT|FUTURES|METALS|INDEX|STOCK|EQUITY|OPTIONS|OPTION):)+/i,
      '',
    );
    const wantsFutures =
      rawId.includes(':FUTURES:') ||
      rawId.startsWith('BINANCE_FUTURES:') ||
      rawId.startsWith('COINDCX_FUTURES:');
    const wantsForex = rawId.startsWith('EXNESS:') || rawId.includes(':FOREX:') || rawId.startsWith('SWISSQUOTE:');
    const wantsCoinDcx =
      rawId.startsWith('COINDCX:') ||
      rawId.startsWith('COINDCX_SPOT:') ||
      rawId.startsWith('COINDCX_FUTURES:') ||
      rawId.startsWith('COINDCX_OPT:');
    const wantsNse =
      rawId.startsWith('FYERS:') ||
      rawId.startsWith('NSE:') ||
      rawCandidate.startsWith('FYERS:') ||
      rawCandidate.startsWith('NSE:') ||
      cleanSym === 'NIFTY' ||
      cleanSym === 'NIFTY 50' ||
      cleanSym === 'NIFTY50' ||
      cleanSym === 'BANKNIFTY' ||
      cleanSym === 'NIFTY BANK' ||
      cleanSym === 'INDIAVIX' ||
      cleanSym === 'INDIA VIX' ||
      cleanSym === 'FINNIFTY' ||
      cleanSym === 'MIDCPNIFTY' ||
      cleanSym === 'SENSEX';
    const isCryptoOptionContract = /^[A-Z0-9_]+-\d{1,2}[A-Z]{3}\d{2}-\d+(?:\.\d+)?-[CP]$/.test(cleanSym);

    if (isCryptoOptionContract) {
      return makeInst(
        `COINDCX:OPTIONS:${cleanSym}`,
        cleanSym,
        `${cleanSym} (CoinDCX Option)`,
        'OPTIONS',
        cleanSym.split('-')[0] || 'BTC',
        'USD',
        'COINDCX',
        'OPTIONS',
        cleanSym,
        0.05,
        2,
      );
    }

    const bySym = catalog.find((i) => {
      if (i.symbol.toUpperCase() !== cleanSym) return false;
      if (wantsCoinDcx && wantsFutures) return i.dataProvider === 'COINDCX' && i.productType === 'FUTURES';
      if (wantsCoinDcx) return i.dataProvider === 'COINDCX' && i.productType !== 'FUTURES';
      if (wantsFutures) return i.productType === 'FUTURES';
      if (wantsForex) return i.dataProvider === 'EXNESS_API';
      if (wantsNse) return i.dataProvider === 'FYERS' || i.dataProvider === 'NSE';
      return true;
    }) || catalog.find((i) => i.symbol.toUpperCase() === cleanSym);
    if (bySym) return bySym;

    if (wantsNse) {
      const normNse =
        cleanSym === 'NIFTY 50' || cleanSym === 'NIFTY'
          ? 'NIFTY50'
          : cleanSym === 'NIFTY BANK' || cleanSym === 'NIFTYBANK'
            ? 'BANKNIFTY'
            : cleanSym === 'INDIA VIX'
              ? 'INDIAVIX'
              : cleanSym;
      const isIdx =
        rawId.includes(':INDEX:') ||
        normNse === 'NIFTY50' ||
        normNse === 'BANKNIFTY' ||
        normNse === 'INDIAVIX' ||
        normNse === 'FINNIFTY' ||
        normNse === 'MIDCPNIFTY' ||
        normNse === 'SENSEX' ||
        normNse.startsWith('NIFTY');
      return makeInst(
        rawId || `FYERS:${isIdx ? 'INDEX' : 'STOCK'}:${normNse}`,
        normNse,
        `${normNse} (NSE)`,
        isIdx ? 'INDEX' : 'STOCK',
        normNse,
        'INR',
        'FYERS',
        isIdx ? 'INDEX' : 'STOCK',
        `NSE:${normNse}${isIdx ? '-INDEX' : '-EQ'}`,
        0.05,
        2,
      );
    }

    // Synthesize Forex pair cleanly without polluting catalog (supports arbitrary 6-char Dukascopy pairs)
    if (wantsForex || /^[A-Z]{6}$/.test(cleanSym)) {
      const isJpy = cleanSym.endsWith('JPY');
      const isMetal = cleanSym.startsWith('XAU') || cleanSym.startsWith('XAG') || cleanSym === 'USOIL';
      return makeInst(
        rawId || `EXNESS:FOREX:${cleanSym}`,
        cleanSym,
        `${cleanSym.slice(0, 3)} / ${cleanSym.slice(3)}`,
        'FOREX',
        cleanSym.slice(0, 3),
        cleanSym.slice(3),
        'EXNESS_API',
        'FOREX',
        cleanSym,
        isJpy || isMetal ? 0.01 : 0.0001,
        isJpy ? 3 : isMetal ? 2 : 5,
      );
    }

    if (wantsCoinDcx) {
      const quote = cleanSym.endsWith('INR') ? 'INR' : cleanSym.endsWith('USDC') ? 'USDC' : cleanSym.endsWith('BTC') ? 'BTC' : 'USDT';
      const base = cleanSym.endsWith(quote) && cleanSym.length > quote.length ? cleanSym.slice(0, -quote.length) : cleanSym;
      const pair = quote === 'INR' ? `I-${base}_INR` : `B-${base}_${quote}`;
      return makeInst(
        rawId || `COINDCX:${wantsFutures ? 'FUTURES' : 'SPOT'}:${cleanSym}`,
        cleanSym,
        `${base}/${quote} ${wantsFutures ? 'Perp' : 'Spot'} (CoinDCX)`,
        'CRYPTO',
        base,
        quote,
        'COINDCX',
        wantsFutures ? 'FUTURES' : 'SPOT',
        pair,
        quote === 'INR' ? 0.01 : 0.001,
        quote === 'INR' ? 2 : 3,
      );
    }

    if (wantsFutures) {
      const base = cleanSym.replace(/USDT$/, '');
      return makeInst(
        rawId || `BINANCE:FUTURES:${cleanSym}`,
        cleanSym,
        `${base} / USDT Perpetual`,
        'CRYPTO',
        base,
        'USDT',
        'BINANCE',
        'FUTURES',
        cleanSym,
        0.001,
        3,
      );
    }

    // Dynamic Binance Spot fallback without mutating catalog (prevents catalog count churn & unsupported symbol pollution)
    const base = cleanSym.replace(/USDT$/, '');
    return makeInst(
      rawId || `BINANCE:SPOT:${cleanSym}`,
      cleanSym,
      `${base} / USDT (Spot)`,
      'CRYPTO',
      base,
      'USDT',
      'BINANCE',
      'SPOT',
      cleanSym,
      0.0001,
      4,
    );
  };

  const getWorkerUrl = () => sharedCloudSyncClient.getState().serverUrl || DEFAULT_CLOUD_SYNC_URL;

  const getStatusPayload = (): BackendStatus => ({
    state: 'CONNECTED',
    port: 0,
    uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
    lastCheckedAt: new Date().toISOString(),
    errorMessage: null,
    database: {
      connected: true,
      path: 'Cloudflare Edge + Browser IndexedDB',
      journalMode: 'cloud_edge',
      foreignKeys: true,
      schemaVersion: 'web-edge-v1',
      instrumentCount: catalog.length,
    },
  });

  const notifyStatusListeners = () => {
    const payload = getStatusPayload();
    for (const cb of statusListeners) {
      try {
        cb(payload);
      } catch {
        // Ignore individual listener errors
      }
    }
  };

  // Hydrate cached full multi-exchange catalog synchronously (0ms repeat visits!)
  const isTestEnv =
    typeof process !== 'undefined' && (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true');
  if (!isTestEnv) {
    try {
      if (typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function') {
        const raw = localStorage.getItem(WEB_CATALOG_CACHE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as { savedAtMs?: number; instruments?: Instrument[] };
          if (
            parsed &&
            typeof parsed.savedAtMs === 'number' &&
            Date.now() - parsed.savedAtMs < WEB_CATALOG_CACHE_TTL_MS &&
            Array.isArray(parsed.instruments) &&
            parsed.instruments.length > 100
          ) {
            for (const item of parsed.instruments) {
              if (item && typeof item.id === 'string' && typeof item.symbol === 'string') {
                registerCatalogInstrument(item, true);
              }
            }
          }
        }
      }
    } catch {
      // Ignore private browsing / corrupted cache
    }
  }

  // Fetch full live catalog (Binance Spot/Futures + CoinDCX Spot/Futures + all 32 Forex + NSE) via Cloudflare Edge
  const syncFullCloudCatalog = (forceRefresh = false): Promise<number> => {
    if (isTestEnv || typeof fetch !== 'function' || typeof window === 'undefined') {
      return Promise.resolve(catalog.length);
    }
    if (fullCatalogSyncPromise && !forceRefresh) {
      return fullCatalogSyncPromise;
    }
    const baseUrl = getWorkerUrl().trim().replace(/\/+$/, '');
    if (!baseUrl) return Promise.resolve(catalog.length);

    const run = (async () => {
      try {
        const qs = forceRefresh ? '?refresh=true' : '';
        const json = await fetchJsonWithTimeout<{
          ok?: boolean;
          instruments?: Array<{
            id: string;
            symbol: string;
            displayName: string;
            assetCategory: Instrument['assetCategory'];
            baseCurrency: string;
            quoteCurrency: string;
            dataProvider: Instrument['dataProvider'];
            productType: Instrument['productType'];
            providerPair: string;
            pipSize: number;
            pricePrecision: number;
          }>;
        }>(`${baseUrl}/api/market/instruments${qs}`, 10_000);
        if (!json?.ok || !Array.isArray(json.instruments) || json.instruments.length === 0) {
          return catalog.length;
        }
        let added = 0;
        for (const item of json.instruments) {
          if (!item?.id || !item?.symbol) continue;
          const built = makeInst(
            item.id,
            item.symbol,
            item.displayName || item.symbol,
            item.assetCategory || 'CRYPTO',
            item.baseCurrency || item.symbol,
            item.quoteCurrency || 'USDT',
            item.dataProvider || 'BINANCE',
            item.productType || 'SPOT',
            item.providerPair || item.symbol,
            typeof item.pipSize === 'number' && item.pipSize > 0 ? item.pipSize : 0.01,
            typeof item.pricePrecision === 'number' && item.pricePrecision >= 0 ? item.pricePrecision : 2,
          );
          if (registerCatalogInstrument(built, true)) {
            added += 1;
          }
        }
        fullCatalogSyncedOnce = true;
        try {
          if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
            localStorage.setItem(
              WEB_CATALOG_CACHE_KEY,
              JSON.stringify({ savedAtMs: Date.now(), instruments: catalog }),
            );
          }
        } catch {
          // Ignore quota errors
        }
        if (added > 0) {
          notifyStatusListeners();
        }
        return catalog.length;
      } catch {
        return catalog.length;
      } finally {
        fullCatalogSyncPromise = null;
      }
    })();

    fullCatalogSyncPromise = run;
    return run;
  };

  const emptyBrokerSummary = (broker: LiveBrokerId): TradingBrokerAccountSummary => ({
    broker,
    connected: false,
    accountId: '',
    displayName: broker,
    authMode: 'oauth',
    hasSessionToken: false,
    hasAppCredentials: false,
    hasApiCredentials: false,
    appIdMasked: '',
    apiKeyMasked: '',
    redirectUri: '',
    partnerLoginUrl: '',
    server: '',
    executionBaseUrl: '',
    balanceSummary: '',
    connectedAt: null,
    expiresAt: null,
    lastError: 'Live broker order execution requires Insiderview Desktop.',
    isolatedFromChartFeed: true,
  });

  const bridge: InsiderviewBridge = {
    __isWebRuntime: true,

    system: {
      getStatus: async () => getStatusPayload(),
      getDiagnostics: async () => ({
        runtime: 'INSIDERVIEW_WEB_CLOUDFLARE',
        cloudWorkerUrl: getWorkerUrl(),
        catalogCount: catalog.length,
        activeStreams: activeStreams.size,
        uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
      }),
      getAboutInfo: async () => ({
        appName: 'Insiderview Web',
        version: WEB_APP_VERSION,
        setupType: 'Cloudflare Pages Web Edition (Same Engine as Desktop)',
        commit: 'web-live',
        date: new Date().toISOString().slice(0, 10),
        electron: 'Web Browser',
        chromium: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 48) : 'Browser',
        node: 'Cloudflare Edge Worker',
        v8: 'Native Browser JS',
        chartEngine: 'Insiderview Canvas 2D 60 FPS Engine',
        duckdb: 'Browser IndexedDB + Cloudflare D1',
        os: typeof navigator !== 'undefined' ? navigator.platform || 'Web' : 'Web',
      }),
      getHealthTelemetry: async () => ({
        watchdog: {
          startedAtMs,
          uptimeSec: Math.floor((Date.now() - startedAtMs) / 1000),
          eventLoopLagP50Ms: 1,
          eventLoopLagP95Ms: 2,
          eventLoopLagP99Ms: 4,
          eventLoopLagMaxMs: 8,
          mainRssMb: 0,
          mainHeapUsedMb: 0,
          rendererRssMb: 0,
          memoryPressureState: 'NORMAL',
          memoryMitigationsTriggered: 0,
          lastMitigationAtMs: null,
          workerState: 'ONLINE',
          workerRestarts: 0,
          workerTasksCompleted: eventSeq,
          unresponsiveCount: 0,
          isRendererUnresponsive: false,
          lastCheckedAtMs: Date.now(),
        },
        storage: {
          duckdb: {
            candleRows: Array.from(latestCandleCache.values()).reduce((a, b) => a + b.length, 0),
            timeSalesRows: 0,
            largeOrderRows: 0,
            parquetFilesCount: 0,
            parquetTotalBytes: 0,
          },
        },
        liveBatcher: {
          totalEventsEmitted: eventSeq,
          totalCoalescedDrops: 0,
        },
        timestampMs: Date.now(),
      }),
      forceReconnectFeeds: async () => {
        for (const s of activeStreams.values()) {
          s.restart();
        }
        return { polledCount: activeStreams.size };
      },
      compactAndArchive: async (options) => {
        const maxBarsPerSeries = 2_000;
        const cutoffMs =
          typeof options?.pruneOlderThanDays === 'number' &&
          Number.isFinite(options.pruneOlderThanDays) &&
          options.pruneOlderThanDays > 0
            ? Date.now() - Math.floor(options.pruneOlderThanDays) * 86_400_000
            : 0;
        let prunedRows = 0;
        for (const [cacheKey, series] of Array.from(latestCandleCache.entries())) {
          let filtered = cutoffMs > 0 ? series.filter((bar) => bar.openTimeMs >= cutoffMs) : series;
          if (filtered.length > maxBarsPerSeries) {
            filtered = filtered.slice(filtered.length - maxBarsPerSeries);
          }
          const removed = series.length - filtered.length;
          if (removed > 0) {
            prunedRows += removed;
            setCachedCandleSeries(cacheKey, filtered);
          }
        }
        return {
          exportedFiles: 0,
          prunedRows,
          evictedQuotaFiles: 0,
          totalBytesAfter: 0,
        };
      },
      archiveCloudHotBuffer: async () => ({
        ok: false,
        totalFetched: 0,
        totalArchived: 0,
        errors: ['Cloud hot-buffer local archival requires Insiderview Desktop.'],
      }),
      clearFootprintClusters: async () => ({ deletedRows: 0 }),
      onStatusChanged: (callback) => {
        statusListeners.add(callback);
        const timer = window.setTimeout(() => callback(getStatusPayload()), 10);
        return () => {
          statusListeners.delete(callback);
          window.clearTimeout(timer);
        };
      },
    },

    exness: (() => {
      const webExnessConfig = (): ExnessConfigView => ({
        enabled: false,
        environment: 'demo',
        accountId: '',
        hasApiKey: false,
        maskedApiKey: '',
        hasApiSecret: false,
        maskedApiSecret: '',
        restBaseUrl: '',
        wsUrl: '',
        symbolSuffix: '',
        isReady: false,
        status: {
          connected: false,
          state: 'UNAVAILABLE',
          mode: 'CLOUDFLARE_EDGE',
          message: 'Direct Exness broker config requires Insiderview Desktop; Web uses Cloudflare edge market feeds.',
        },
      });
      return {
        getConfig: async () => webExnessConfig(),
        saveConfig: async () => webExnessConfig(),
        testConnection: async (): Promise<ExnessConnectionTestResult> => ({
          success: false,
          state: 'UNAVAILABLE',
          message: 'Direct Exness MT5 connection testing requires Insiderview Desktop.',
          error: 'Unsupported on Web/PWA',
        }),
        disconnect: async () => webExnessConfig(),
      };
    })(),

    fyers: (() => {
      const webFyersConfig = (): FyersConfigView => ({
        enabled: false,
        configured: false,
        appId: '',
        appIdMasked: '',
        fyersId: '',
        hasSecretKey: false,
        hasPin: false,
        hasTotpKey: false,
        hasSession: false,
        tokenMasked: null,
        tokenExpiresAt: null,
        redirectUri: '',
        lastError: 'Direct FYERS broker login requires Insiderview Desktop.',
        cooldownRemainingSec: 0,
      });
      return {
        getConfig: async () => webFyersConfig(),
        saveConfig: async () => webFyersConfig(),
        testConnection: async (): Promise<FyersConnectionTestResult> => ({
          success: false,
          authenticated: false,
          message: 'Direct FYERS connection testing requires Insiderview Desktop.',
          error: 'Unsupported on Web/PWA',
        }),
        browserLogin: async (): Promise<FyersConnectionTestResult> => ({
          success: false,
          authenticated: false,
          message: 'FYERS Browser OAuth requires Insiderview Desktop.',
          error: 'Unsupported on Web/PWA',
        }),
        completeAuthCode: async (): Promise<FyersConnectionTestResult> => ({
          success: false,
          authenticated: false,
          message: 'FYERS auth code exchange requires Insiderview Desktop.',
          error: 'Unsupported on Web/PWA',
        }),
        disconnect: async () => webFyersConfig(),
        searchOptions: async (params) => {
          const search = String(params?.search || '').trim().toUpperCase();
          const underlying = String(params?.underlying || '').trim().toUpperCase();
          const limit = Math.max(1, Math.min(200, Math.floor(params?.limit ?? 50)));
          const matches = catalog.filter((inst) => {
            if (inst.dataProvider !== 'FYERS' && inst.dataProvider !== 'NSE') return false;
            if (inst.productType !== 'OPTIONS') return false;
            if (underlying && !inst.baseCurrency.toUpperCase().includes(underlying) && !inst.symbol.toUpperCase().includes(underlying)) {
              return false;
            }
            if (search && !inst.symbol.toUpperCase().includes(search) && !inst.displayName.toUpperCase().includes(search)) {
              return false;
            }
            return true;
          });
          return {
            totalMatches: matches.length,
            count: Math.min(matches.length, limit),
            totalCatalog: catalog.length,
            instruments: matches.slice(0, limit),
          };
        },
      };
    })(),

    footprint: {
      get: async (params): Promise<FootprintQueryResponse> => {
        const inst = resolveInstrument(params.instrumentId, params.symbol);
        const tf = (params.timeframe || '15m') as Timeframe;
        return {
          instrumentId: inst.id,
          symbol: inst.symbol,
          provider: inst.dataProvider,
          productType: inst.productType || 'SPOT',
          timeframe: tf,
          tickSize: inst.pipSize || 0.01,
          count: 0,
          candles: [],
          hasData: false,
          historicalFootprintAvailable: false,
          aggressorMethod: 'UNAVAILABLE',
          provenance: 'UNSUPPORTED_WEB_PWA',
          limitation: 'Real-time & historical Footprint cluster storage requires Insiderview Desktop.',
          availability: {
            instrumentId: inst.id,
            timeframe: tf,
            hasCapturedFootprint: false,
            capturedCandleCount: 0,
            capturedClusterCount: 0,
            earliestCandleMs: null,
            latestCandleMs: null,
            retentionDays: 0,
            retentionCutoffMs: 0,
            historicalFootprintAvailable: false,
            historicalLimitation: 'Footprint cluster capture requires Insiderview Desktop.',
            requestedRangeHasMissingHistory: true,
            recordedGaps: [],
          },
        };
      },
      getInner: async (params): Promise<FootprintQueryResponse> => bridge.footprint!.get(params),
      latest: async (params): Promise<FootprintLatestResponse> => {
        const inst = resolveInstrument(params.instrumentId, params.symbol);
        const tf = (params.timeframe || '15m') as Timeframe;
        return {
          instrumentId: inst.id,
          symbol: inst.symbol,
          provider: inst.dataProvider,
          productType: inst.productType || 'SPOT',
          timeframe: tf,
          available: false,
          candle: null,
          provenance: 'UNSUPPORTED_WEB_PWA',
          historicalFootprintAvailable: false,
          limitation: 'Footprint cluster capture requires Insiderview Desktop.',
        };
      },
      availability: async (params): Promise<FootprintAvailability> => {
        const inst = resolveInstrument(params.instrumentId, params.symbol);
        const tf = (params.timeframe || '15m') as Timeframe;
        return {
          instrumentId: inst.id,
          timeframe: tf,
          hasCapturedFootprint: false,
          capturedCandleCount: 0,
          capturedClusterCount: 0,
          earliestCandleMs: null,
          latestCandleMs: null,
          retentionDays: 0,
          retentionCutoffMs: 0,
          historicalFootprintAvailable: false,
          historicalLimitation: 'Footprint cluster capture requires Insiderview Desktop.',
          requestedRangeHasMissingHistory: true,
          recordedGaps: [],
        };
      },
    },

    orderbook: {
      get: async (params): Promise<OrderBookSnapshotView> => {
        const inst = resolveInstrument(params.instrumentId, params.symbol);
        const requestedDepth = Math.max(5, Math.min(5_000, Math.floor(params.depth ?? 100)));
        const aggStep =
          typeof params.aggregationStep === 'number' && Number.isFinite(params.aggregationStep) && params.aggregationStep > 0
            ? params.aggregationStep
            : 0;
        const provUpper = String(inst.dataProvider || '').toUpperCase();
        const binanceTarget =
          !isTestEnv && typeof fetch === 'function' ? resolveWebBinanceOrderflowTarget(inst) : null;
        const isBinanceCrypto = Boolean(binanceTarget);
        const isBinanceFutures = Boolean(binanceTarget?.isFutures);
        const isIndianNse =
          !isTestEnv &&
          typeof fetch === 'function' &&
          (provUpper === 'FYERS' || provUpper === 'NSE' || provUpper === 'BSE');

        const inferTickFromLevels = (
          bRows: ReadonlyArray<{ price: number }>,
          aRows: ReadonlyArray<{ price: number }>,
          fallback: number,
        ): number => {
          const prices: number[] = [];
          for (let i = 0; i < Math.min(bRows.length, 20); i += 1) prices.push(bRows[i].price);
          for (let i = 0; i < Math.min(aRows.length, 20); i += 1) prices.push(aRows[i].price);
          if (prices.length >= 2) {
            prices.sort((a, b) => a - b);
            let minDiff = Infinity;
            for (let i = 1; i < prices.length; i += 1) {
              const d = prices[i] - prices[i - 1];
              if (d > 1e-10 && d < minDiff) minDiff = d;
            }
            if (Number.isFinite(minDiff) && minDiff > 0) {
              return Number(minDiff.toPrecision(4));
            }
          }
          return fallback > 0 ? fallback : 0.01;
        };

        if (isIndianNse) {
          const depthUrl = `${getWorkerUrl().replace(/\/+$/, '')}/api/market/depth?symbol=${encodeURIComponent(inst.symbol)}`;
          const rawNse = await fetchJsonWithTimeout<{
            ok?: boolean;
            bids?: Array<{ price: number; qty?: number; quantity?: number; orders?: number }>;
            asks?: Array<{ price: number; qty?: number; quantity?: number; orders?: number }>;
          }>(depthUrl, 4_000);
          if (rawNse?.ok && (Array.isArray(rawNse.bids) || Array.isArray(rawNse.asks))) {
            const toLevels = (
              rows: Array<{ price: number; qty?: number; quantity?: number; orders?: number }>,
              side: 'BID' | 'ASK',
            ) => {
              const map = new Map<number, { qty: number; ord: number; hasOrd: boolean }>();
              for (let i = 0; i < rows.length; i += 1) {
                const p = Number(rows[i].price);
                const q = Number(rows[i].quantity ?? rows[i].qty ?? 0);
                if (!Number.isFinite(p) || p <= 0 || !Number.isFinite(q) || q <= 0) continue;
                const bp =
                  aggStep > 0
                    ? Number(
                        ((side === 'BID' ? Math.floor(p / aggStep + 1e-9) : Math.ceil(p / aggStep - 1e-9)) * aggStep).toFixed(6),
                      )
                    : p;
                const ord = typeof rows[i].orders === 'number' && Number.isFinite(rows[i].orders) ? Math.trunc(rows[i].orders!) : 0;
                const cur = map.get(bp);
                if (cur) {
                  cur.qty += q;
                  cur.ord += ord;
                  if (rows[i].orders !== undefined) cur.hasOrd = true;
                } else {
                  map.set(bp, { qty: q, ord, hasOrd: rows[i].orders !== undefined });
                }
              }
              const sorted = Array.from(map.entries())
                .sort((a, b) => (side === 'BID' ? b[0] - a[0] : a[0] - b[0]))
                .slice(0, requestedDepth);
              let cum = 0;
              return sorted.map(([price, entry]) => {
                cum += entry.qty;
                return entry.hasOrd
                  ? { price, quantity: entry.qty, total: cum, orderCount: entry.ord }
                  : { price, quantity: entry.qty, total: cum };
              });
            };
            const bids = toLevels(Array.isArray(rawNse.bids) ? rawNse.bids : [], 'BID');
            const asks = toLevels(Array.isArray(rawNse.asks) ? rawNse.asks : [], 'ASK');
            if (bids.length > 0 || asks.length > 0) {
              const nowMs = Date.now();
              const effectiveTick = aggStep > 0 ? aggStep : inferTickFromLevels(bids, asks, inst.pipSize || 0.05);
              const bestBid = bids[0]?.price ?? null;
              const bestAsk = asks[0]?.price ?? null;
              const spread = bestBid !== null && bestAsk !== null ? Number(Math.max(0, bestAsk - bestBid).toFixed(4)) : null;
              const midpoint = bestBid !== null && bestAsk !== null ? Number(((bestAsk + bestBid) * 0.5).toFixed(4)) : null;
              const spreadPct = spread !== null && midpoint && midpoint > 0 ? Number(((spread / midpoint) * 100).toFixed(6)) : null;
              const windowMinBidIdx = bids.length > 0 ? Math.round(bids[bids.length - 1].price / effectiveTick) : 0;
              const windowMaxAskIdx = asks.length > 0 ? Math.round(asks[asks.length - 1].price / effectiveTick) : 0;
              return {
                instrumentId: inst.id,
                symbol: inst.symbol,
                provider: 'FYERS',
                productType: inst.productType || 'SPOT',
                tickSize: effectiveTick,
                status: 'SYNCHRONIZED',
                statusReason: null,
                sequence: null,
                exchangeTimestampMs: nowMs,
                updatedAtMs: nowMs,
                requestedDepth,
                supportedMaxDepth: 50,
                aggregationStep: aggStep,
                rawBidCount: bids.length,
                rawAskCount: asks.length,
                bestBid,
                bestAsk,
                spread,
                spreadPct,
                midpoint,
                totalBidQty: bids.length > 0 ? bids[bids.length - 1].total : 0,
                totalAskQty: asks.length > 0 ? asks[asks.length - 1].total : 0,
                bids,
                asks,
                depthCapability: 'SHALLOW_5',
                windowMinBidIdx,
                windowMaxAskIdx,
                metrics: { snapshotCount: 1, updateCount: 1, gapResyncCount: 0, staleEventsCount: 0 },
              };
            }
          }
        }

        if (isBinanceCrypto && binanceTarget) {
          const cleanSym = binanceTarget.binanceSymbol;
          // Binance Futures /fapi/v1/depth ONLY accepts [5, 10, 20, 50, 100, 500, 1000] (other values return HTTP 400!)
          const snapFuturesLimit = (d: number): number =>
            d <= 5 ? 5 : d <= 10 ? 10 : d <= 20 ? 20 : d <= 50 ? 50 : d <= 100 ? 100 : d <= 500 ? 500 : 1_000;
          const limitsToTry = isBinanceFutures
            ? Array.from(new Set([snapFuturesLimit(requestedDepth), 100, 50]))
            : requestedDepth > 1_000
              ? [Math.min(5_000, requestedDepth), 1_000, 200]
              : [Math.min(1_000, requestedDepth), 200];
          const depthEndpoints = isBinanceFutures
            ? ['https://fapi.binance.com/fapi/v1/depth']
            : ['https://data-api.binance.vision/api/v3/depth', 'https://api.binance.com/api/v3/depth'];
          for (const depthEndpointBase of depthEndpoints) {
          for (const lim of limitsToTry) {
            const raw = await fetchJsonWithTimeout<{
              lastUpdateId?: number;
              bids?: Array<[string, string]>;
              asks?: Array<[string, string]>;
            }>(`${depthEndpointBase}?symbol=${encodeURIComponent(cleanSym)}&limit=${lim}`, lim > 1_000 ? 6_000 : 3_500);
            if (raw && (Array.isArray(raw.bids) || Array.isArray(raw.asks))) {
              const bucketSide = (
                rows: Array<[string, string]>,
                side: 'BID' | 'ASK',
              ) => {
                const map = new Map<number, number>();
                for (let i = 0; i < rows.length; i += 1) {
                  const p = Number(rows[i][0]);
                  const q = Number(rows[i][1]);
                  if (!Number.isFinite(p) || !Number.isFinite(q) || p <= 0 || q <= 0) continue;
                  const bp =
                    aggStep > 0
                      ? Number(
                          ((side === 'BID' ? Math.floor(p / aggStep) : Math.ceil(p / aggStep)) * aggStep).toFixed(8),
                        )
                      : p;
                  map.set(bp, (map.get(bp) ?? 0) + q);
                }
                const sorted = Array.from(map.entries())
                  .sort((a, b) => (side === 'BID' ? b[0] - a[0] : a[0] - b[0]))
                  .slice(0, requestedDepth);
                let cum = 0;
                return sorted.map(([price, quantity]) => {
                  cum += quantity;
                  return { price, quantity, total: cum };
                });
              };
              const bids = bucketSide(Array.isArray(raw.bids) ? raw.bids : [], 'BID');
              const asks = bucketSide(Array.isArray(raw.asks) ? raw.asks : [], 'ASK');
              if (bids.length > 0 || asks.length > 0) {
                const nowMs = Date.now();
                const bestBid = bids.length > 0 ? bids[0].price : null;
                const bestAsk = asks.length > 0 ? asks[0].price : null;
                const spread = bestBid !== null && bestAsk !== null ? Number((bestAsk - bestBid).toFixed(8)) : null;
                const midpoint = bestBid !== null && bestAsk !== null ? Number(((bestAsk + bestBid) * 0.5).toFixed(8)) : null;
                const spreadPct = spread !== null && midpoint && midpoint > 0 ? Number(((spread / midpoint) * 100).toFixed(6)) : null;
                const effectiveTick =
                  aggStep > 0 ? aggStep : inferTickFromLevels(bids, asks, inst.pipSize || 0.01);
                return {
                  instrumentId: inst.id,
                  symbol: inst.symbol,
                  provider: binanceTarget.providerTag,
                  productType: inst.productType || (isBinanceFutures ? 'FUTURES' : 'SPOT'),
                  tickSize: effectiveTick,
                  status: 'SYNCHRONIZED',
                  statusReason: null,
                  sequence: typeof raw.lastUpdateId === 'number' ? raw.lastUpdateId : null,
                  exchangeTimestampMs: nowMs,
                  updatedAtMs: nowMs,
                  requestedDepth,
                  supportedMaxDepth: 5_000,
                  aggregationStep: aggStep,
                  rawBidCount: Array.isArray(raw.bids) ? raw.bids.length : 0,
                  rawAskCount: Array.isArray(raw.asks) ? raw.asks.length : 0,
                  bestBid,
                  bestAsk,
                  spread,
                  spreadPct,
                  midpoint,
                  totalBidQty: bids.length > 0 ? bids[bids.length - 1].total : 0,
                  totalAskQty: asks.length > 0 ? asks[asks.length - 1].total : 0,
                  bids,
                  asks,
                  depthCapability: 'FULL_1000',
                  metrics: { snapshotCount: 1, updateCount: 1, gapResyncCount: 0, staleEventsCount: 0 },
                };
              }
            }
          }
          }
        }

        return {
          instrumentId: inst.id,
          symbol: inst.symbol,
          provider: inst.dataProvider,
          productType: inst.productType || 'SPOT',
          tickSize: aggStep > 0 ? aggStep : inst.pipSize || 0.01,
          status: 'UNAVAILABLE',
          statusReason: 'Level 2 order book stream requires Insiderview Desktop.',
          sequence: null,
          exchangeTimestampMs: null,
          updatedAtMs: null,
          requestedDepth,
          supportedMaxDepth: 0,
          aggregationStep: aggStep,
          rawBidCount: 0,
          rawAskCount: 0,
          bestBid: null,
          bestAsk: null,
          spread: null,
          spreadPct: null,
          midpoint: null,
          totalBidQty: 0,
          totalAskQty: 0,
          bids: [],
          asks: [],
          metrics: { snapshotCount: 0, updateCount: 0, gapResyncCount: 0, staleEventsCount: 0 },
        };
      },
      resync: async (params): Promise<OrderBookSnapshotView> => bridge.orderbook!.get(params),
      history: async (): Promise<OrderBookHistorySnapshot[]> => [],
    },

    timesales: {
      get: async (params): Promise<TimeSalesResponse> => {
        const inst = resolveInstrument(params.instrumentId, params.symbol);
        const provUpper = String(inst.dataProvider || '').toUpperCase();
        const binanceTarget =
          !isTestEnv && typeof fetch === 'function' ? resolveWebBinanceOrderflowTarget(inst) : null;
        const isBinanceCrypto = Boolean(binanceTarget);
        const isBinanceFutures = Boolean(binanceTarget?.isFutures);
        const safeLimit = Math.max(1, Math.min(1000, Math.floor(params.limit ?? 100)));

        if (isBinanceCrypto && binanceTarget) {
          const cleanSym = binanceTarget.binanceSymbol;
          const baseUrls = isBinanceFutures
            ? ['https://fapi.binance.com/fapi/v1/aggTrades']
            : ['https://data-api.binance.vision/api/v3/aggTrades', 'https://api.binance.com/api/v3/aggTrades'];
          let rawTrades: Array<{
            a?: number;
            p?: string;
            q?: string;
            T?: number;
            m?: boolean;
          }> | null = null;
          for (const baseUrl of baseUrls) {
            rawTrades = await fetchJsonWithTimeout<
              Array<{
                a?: number; // Aggregate tradeId
                p?: string; // Price
                q?: string; // Quantity
                T?: number; // Timestamp ms
                m?: boolean; // True = buyer is maker -> aggressor is SELL
              }>
            >(`${baseUrl}?symbol=${encodeURIComponent(cleanSym)}&limit=${safeLimit}`, 3_500);
            if (Array.isArray(rawTrades)) break;
          }

          if (Array.isArray(rawTrades)) {
            const nowMs = Date.now();
            const providerTag = binanceTarget.providerTag;
            const trades = rawTrades
              .map((t) => {
                const price = Number(t.p);
                const quantity = Number(t.q);
                const ts = Number(t.T);
                if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(ts)) {
                  return null;
                }
                return {
                  tradeId: String(t.a ?? `${ts}:${price}:${quantity}`),
                  hasExplicitTradeId: typeof t.a === 'number',
                  instrumentId: inst.id,
                  symbol: inst.symbol,
                  provider: providerTag,
                  productType: inst.productType || (isBinanceFutures ? 'FUTURES' : 'SPOT'),
                  price,
                  quantity,
                  timestampMs: ts,
                  receiveTimestampMs: nowMs,
                  aggressorSide: (t.m ? 'SELL' : 'BUY') as 'BUY' | 'SELL',
                  isOutOfOrder: false,
                  isDelayed: false,
                  source: 'BINANCE_AGG_TRADES',
                };
              })
              .filter((x): x is NonNullable<typeof x> => x !== null)
              .sort((a, b) => b.timestampMs - a.timestampMs);

            return {
              instrumentId: inst.id,
              symbol: inst.symbol,
              provider: providerTag,
              productType: inst.productType || (isBinanceFutures ? 'FUTURES' : 'SPOT'),
              available: true,
              reason: null,
              count: trades.length,
              trades,
            };
          }
        }

        return {
          instrumentId: inst.id,
          symbol: inst.symbol,
          provider: inst.dataProvider,
          productType: inst.productType || 'SPOT',
          available: false,
          reason:
            provUpper === 'EXNESS' || provUpper === 'EXNESS_API'
              ? 'Exness OTC Forex/CFD is a quote-only feed without exchange trade tape.'
              : 'Live tick-by-tick Time & Sales for this feed requires Insiderview Desktop.',
          count: 0,
          trades: [],
        };
      },
    },

    storage: {
      getTelemetry: async () => ({
        runtime: 'INSIDERVIEW_WEB_PWA',
        cachedSeriesCount: latestCandleCache.size,
        candleRows: Array.from(latestCandleCache.values()).reduce((sum, bars) => sum + bars.length, 0),
        timestampMs: Date.now(),
      }),
      getInventory: async (): Promise<StorageInventoryReport | null> => null,
      setQuota: async (params) => {
        const quotaGb = Math.max(1, Math.floor(params?.quotaGb ?? 10));
        const quotaBytes = quotaGb * 1024 * 1024 * 1024;
        return {
          quotaGb,
          quotaBytes,
          enforcement: {
            enforced: false,
            quotaBytes,
            evictedFiles: 0,
            bytesFreed: 0,
            totalBytesBefore: 0,
            totalBytesAfter: 0,
          },
        };
      },
      purgeSymbol: async (params) => {
        const target = String(params?.instrumentId || '').trim().toUpperCase();
        let deletedCandleRows = 0;
        if (target) {
          for (const [k, bars] of Array.from(latestCandleCache.entries())) {
            if (k.toUpperCase().startsWith(`${target}::`) || k.toUpperCase() === target) {
              deletedCandleRows += bars.length;
              latestCandleCache.delete(k);
            }
          }
        }
        return {
          instrumentId: target,
          deletedCandleRows,
          deletedTickRows: 0,
          deletedLargeOrderRows: 0,
          deletedFootprintRows: 0,
          deletedParquetFiles: 0,
          bytesFreed: 0,
        };
      },
      backupWorkspace: async () => ({
        success: false,
        backupPath: null,
        sizeBytes: 0,
        backupCount: 0,
        createdAtMs: Date.now(),
        error: 'Local SQLite workspace backup files require Insiderview Desktop; Web uses Cloudflare Cloud Sync.',
      }),
      compactAndArchive: async (options) => bridge.system.compactAndArchive!(options),
      archiveCloudHotBuffer: async (params) => bridge.system.archiveCloudHotBuffer!(params),
      getLargeOrders: async () => ({ count: 0, events: [] }),
      archiveParquet: async () => ({ exportedFiles: [], prunedRows: 0 }),
      ingestCandles: async () => ({ ingested: 0 }),
      ingestTimeSales: async () => ({ ingested: 0 }),
    },

    forexSync: {
      getStatus: async (): Promise<ForexBootstrapSyncStatus | null> => null,
      pause: async (): Promise<ForexBootstrapSyncStatus | null> => null,
      resume: async (): Promise<ForexBootstrapSyncStatus | null> => null,
      prioritize: async (): Promise<ForexBootstrapSyncStatus | null> => null,
    },

    instruments: {
      list: async (filter) => {
        if (!fullCatalogSyncedOnce && !isTestEnv) {
          const syncTask = syncFullCloudCatalog(false);
          // Never block initial chart/splash boot waiting on full ~2,000-script catalog;
          // only await briefly (up to 1.2s) if user actively entered a search query while catalog is still hydrating.
          if (catalog.length < 200 && Boolean(filter?.search?.trim())) {
            await Promise.race([
              syncTask,
              new Promise((resolve) => setTimeout(resolve, 1_200)),
            ]);
          } else {
            void syncTask;
          }
        }
        const cat = filter?.category?.trim().toUpperCase();
        const prov = filter?.provider?.trim().toUpperCase();
        const prod = filter?.productType?.trim().toUpperCase();
        const q = filter?.search?.trim().toUpperCase();
        const filtered = catalog.filter((inst) => {
          if (cat && cat !== 'ALL' && inst.assetCategory.toUpperCase() !== cat) return false;
          if (prov && prov !== 'ALL' && !inst.dataProvider.toUpperCase().includes(prov)) return false;
          if (prod && prod !== 'ALL' && (inst.productType || 'SPOT').toUpperCase() !== prod) return false;
          if (q) {
            return (
              inst.symbol.toUpperCase().includes(q) ||
              inst.displayName.toUpperCase().includes(q) ||
              inst.assetCategory.toUpperCase().includes(q)
            );
          }
          return true;
        });
        return { count: filtered.length, instruments: filtered };
      },
      refresh: async () => {
        await syncFullCloudCatalog(true);
        return { refreshed: true, count: catalog.length, instruments: [...catalog] };
      },
      providerStatus: async () => ({
        transport: activeStreams.size > 0 ? 'WEBSOCKET' : 'CLOUDFLARE_EDGE',
        ws: {
          activeStreams: activeStreams.size,
          ticksPerSec: 0,
          avgLatencyMs: 25,
          sequenceGapsDetected: 0,
          reconnectCount: 0,
        },
        BINANCE: { state: 'CONNECTED', mode: 'WEB_LIVE' },
        COINDCX: { state: 'CONNECTED', mode: 'CLOUDFLARE_EDGE' },
        EXNESS_API: { state: 'CONNECTED', mode: 'CLOUDFLARE_EDGE' },
        FYERS: { state: 'CONNECTED', mode: 'CLOUDFLARE_EDGE' },
      }),
    },

    candles: {
      get: async (params) => {
        const inst = resolveInstrument(params.instrumentId, params.symbol);
        const tf = (params.timeframe || '15m') as Timeframe;
        const requestedLimit = params.limit || 500;
        const isLightProbe = !params.endTimeMs && requestedLimit <= 5;
        const limit = isLightProbe
          ? Math.max(2, requestedLimit)
          : Math.max(50, Math.min(1_000, requestedLimit));
        const entry = toMobileSymbolEntry(inst);
        const cacheKey = `${inst.id}::${tf}`;
        const hasEndTime =
          typeof params.endTimeMs === 'number' && Number.isFinite(params.endTimeMs) && params.endTimeMs > 0;
        const reqKey = `${cacheKey}::${hasEndTime ? Math.floor(params.endTimeMs!) : 'latest'}::${limit}`;
        const existingInFlight = inFlightCandleRequests.get(reqKey);
        if (existingInFlight) {
          return existingInFlight;
        }

        const run = (async () => {
          // Historical left-scroll backfill request (`endTimeMs` set!)
          if (hasEndTime) {
            const endMs = Math.floor(params.endTimeMs!);
            // Fast 0ms RAM/IndexedDB hit if we already cached a full page strictly older than endMs
            let memSeries = getCachedCandleSeries(cacheKey) || [];
            if (memSeries.length === 0) {
              memSeries = await loadCachedWebCandles(inst.id, tf).catch(() => [] as CanonicalCandle[]);
              if (memSeries.length > 0) setCachedCandleSeries(cacheKey, memSeries);
            }
            const olderCached = memSeries.filter((c) => c.openTimeMs <= endMs);
            const cacheContiguousWithEnd =
              olderCached.length > 0 &&
              !hasUnexpectedCandleTimeGap(
                olderCached[olderCached.length - 1].openTimeMs,
                endMs,
                tf,
                inst.id,
              );
            if (cacheContiguousWithEnd && olderCached.length >= Math.min(limit, 80)) {
              const page = olderCached.slice(-limit);
              return {
                instrumentId: inst.id,
                symbol: inst.symbol,
                timeframe: tf,
                count: page.length,
                candles: page,
                gaps: [],
                hasMoreBefore: true,
                coverage: {
                  instrumentId: inst.id,
                  symbol: inst.symbol,
                  provider: inst.dataProvider,
                  productType: inst.productType || 'SPOT',
                  timeframe: tf,
                  isAggregated: false,
                  sourceTimeframe: tf,
                  requestedEndMs: endMs,
                  earliestCandleMs: page[0]?.openTimeMs ?? null,
                  latestCandleMs: page[page.length - 1]?.openTimeMs ?? null,
                  retrievedCount: page.length,
                  gapsDetected: 0,
                },
              };
            }

            try {
              const hist = await fetchMobileOhlcCandles(
                entry,
                tf,
                getWorkerUrl(),
                limit,
                undefined,
                endMs,
              );
              const normalized = hist.candles.map((c) => ({
                ...c,
                instrumentId: inst.id,
                symbol: inst.symbol,
                provider: inst.dataProvider,
                productType: inst.productType,
              }));
              const prev = getCachedCandleSeries(cacheKey) || [];
              const { merged: rawMerged } = mergeAndDedupeCandles(normalized, prev, 8_000, {
                timeframe: tf,
                instrumentId: inst.id,
              });
              const merged = sanitizeAndAlignMobileCandles(rawMerged, entry, tf);
              setCachedCandleSeries(cacheKey, merged);
              void saveCachedWebCandles(inst.id, tf, merged);
              return {
                instrumentId: inst.id,
                symbol: inst.symbol,
                timeframe: tf,
                count: normalized.length,
                candles: normalized,
                gaps: [],
                hasMoreBefore: normalized.length >= 5,
                coverage: {
                  instrumentId: inst.id,
                  symbol: inst.symbol,
                  provider: inst.dataProvider,
                  productType: inst.productType || 'SPOT',
                  timeframe: tf,
                  isAggregated: false,
                  sourceTimeframe: tf,
                  requestedEndMs: endMs,
                  earliestCandleMs: normalized[0]?.openTimeMs ?? null,
                  latestCandleMs: normalized[normalized.length - 1]?.openTimeMs ?? null,
                  retrievedCount: normalized.length,
                  gapsDetected: 0,
                },
              };
            } catch (err) {
              // Keep hasMoreBefore: true on transient network errors so next scroll can retry!
              return {
                instrumentId: inst.id,
                symbol: inst.symbol,
                timeframe: tf,
                count: 0,
                candles: [],
                gaps: [],
                hasMoreBefore: true,
                error: err instanceof Error ? err.message : 'Unable to fetch historical candles',
              };
            }
          }

          // Lightweight price probe (e.g., 2-bar quote refresh): never read/write 8,000 IndexedDB rows!
          if (isLightProbe) {
            try {
              const fresh = await fetchMobileOhlcCandles(entry, tf, getWorkerUrl(), limit);
              const normalizedFresh = fresh.candles.map((c) => ({
                ...c,
                instrumentId: inst.id,
                symbol: inst.symbol,
                provider: inst.dataProvider,
                productType: inst.productType,
              }));
              return {
                instrumentId: inst.id,
                symbol: inst.symbol,
                timeframe: tf,
                count: normalizedFresh.length,
                candles: normalizedFresh,
                gaps: [],
                hasMoreBefore: normalizedFresh.length > 0,
              };
            } catch (err) {
              return {
                instrumentId: inst.id,
                symbol: inst.symbol,
                timeframe: tf,
                count: 0,
                candles: [],
                gaps: [],
                hasMoreBefore: true,
                error: err instanceof Error ? err.message : 'Unable to fetch OHLC candles',
              };
            }
          }

          // Initial or refresh candle load: combine IndexedDB cache + fresh network fetch.
          // Skip IndexedDB read/write for sub-minute Seconds timeframes (1s..45s) where bars turn stale
          // within seconds, avoiding 50-150ms serialization overhead and stale IDB pollution.
          const isSecondsSeries = isSecondsTimeframe(tf);
          const rawCached = isSecondsSeries
            ? ([] as CanonicalCandle[])
            : await loadCachedWebCandles(inst.id, tf).catch(() => [] as CanonicalCandle[]);
          const cached = rawCached.length > 0 ? sanitizeAndAlignMobileCandles(rawCached, entry, tf) : [];
          try {
            const fresh = await fetchMobileOhlcCandles(entry, tf, getWorkerUrl(), limit);
            const normalizedFresh = fresh.candles.map((c) => ({
              ...c,
              instrumentId: inst.id,
              symbol: inst.symbol,
              provider: inst.dataProvider,
              productType: inst.productType,
            }));
            // Drop any stale cached tail bars strictly newer than fresh's latest timestamp
            // (prevents old zombie holiday/bad-quote bars in IndexedDB from outliving clean fresh history)
            const freshLatestMs =
              normalizedFresh.length > 0
                ? normalizedFresh[normalizedFresh.length - 1].openTimeMs
                : Number.POSITIVE_INFINITY;
            const trimmedCached =
              normalizedFresh.length > 0
                ? cached.filter((c) => c.openTimeMs <= freshLatestMs)
                : cached;
            const { merged: rawMerged } = mergeAndDedupeCandles(trimmedCached, normalizedFresh, 8_000, {
              timeframe: tf,
              instrumentId: inst.id,
            });
            const merged = sanitizeAndAlignMobileCandles(rawMerged, entry, tf);
            setCachedCandleSeries(cacheKey, merged);
            if (!isSecondsSeries) {
              void saveCachedWebCandles(inst.id, tf, merged);
            }
            const sliced = merged.slice(-Math.max(limit, 500));
            return {
              instrumentId: inst.id,
              symbol: inst.symbol,
              timeframe: tf,
              count: sliced.length,
              candles: sliced,
              gaps: [],
              hasMoreBefore: sliced.length > 0,
              coverage: {
                instrumentId: inst.id,
                symbol: inst.symbol,
                provider: inst.dataProvider,
                productType: inst.productType || 'SPOT',
                timeframe: tf,
                isAggregated: false,
                sourceTimeframe: tf,
                earliestCandleMs: sliced[0]?.openTimeMs ?? null,
                latestCandleMs: sliced[sliced.length - 1]?.openTimeMs ?? null,
                retrievedCount: sliced.length,
                gapsDetected: 0,
              },
            };
          } catch (err) {
            if (cached.length > 0) {
              setCachedCandleSeries(cacheKey, cached);
              return {
                instrumentId: inst.id,
                symbol: inst.symbol,
                timeframe: tf,
                count: cached.length,
                candles: cached,
                gaps: [],
                hasMoreBefore: true,
              };
            }
            return {
              instrumentId: inst.id,
              symbol: inst.symbol,
              timeframe: tf,
              count: 0,
              candles: [],
              gaps: [],
              hasMoreBefore: true,
              error: err instanceof Error ? err.message : 'Unable to fetch OHLC candles',
            };
          }
        })();

        inFlightCandleRequests.set(reqKey, run);
        try {
          return await run;
        } finally {
          inFlightCandleRequests.delete(reqKey);
        }
      },
      cancel: async () => ({ ok: true }),
    },

    stream: {
      subscribe: async (params) => {
        const inst = resolveInstrument(params.instrumentId, params.symbol);
        const tf = (params.timeframe || '15m') as Timeframe;
        const entry = toMobileSymbolEntry(inst);
        const streamKey = `${inst.id}::${tf}`;
        const channelName = `${inst.symbol}@kline_${tf}`;
        const pRec = params as unknown as Record<string, unknown>;
        const streamType = String(pRec.streamType || '').toUpperCase();
        const ownerId =
          typeof params.ownerId === 'string' && params.ownerId.trim()
            ? params.ownerId.trim()
            : '__default__';

        // On Web, OrderBookPanel & TimeSalesPanel pass DEPTH/TRADES or ownerId matching orderbook/tape:
        // never spawn a duplicate kline WS (or let their unmount kill the primary chart's WS!).
        const isNonKlinePanel =
          streamType === 'DEPTH' ||
          streamType === 'TRADES' ||
          streamType === 'ORDERBOOK' ||
          /orderbook|depth|timesales|tape/i.test(ownerId);
        if (isNonKlinePanel) {
          return {
            ok: true,
            subscribed: streamKey,
            streamState: 'CONNECTED',
            channelName,
          };
        }

        if (params.exclusiveView) {
          for (const [k, s] of activeStreams.entries()) {
            if (k !== streamKey) {
              s.owners.delete(ownerId);
              if (s.owners.size === 0) {
                s.stop();
                activeStreams.delete(k);
              }
            }
          }
        }

        const existingStream = activeStreams.get(streamKey);
        const defaultTransport: 'WEBSOCKET' | 'REST_FALLBACK' =
          entry.provider === 'BINANCE_SPOT' || entry.provider === 'BINANCE_FUTURES'
            ? 'WEBSOCKET'
            : 'REST_FALLBACK';
        if (existingStream) {
          existingStream.owners.add(ownerId);
        } else {
          const cacheKey = `${inst.id}::${tf}`;
          let prevOpenTimeMs: number | null = null;
          let prevBar: CanonicalCandle | null = null;
          let currentStop: () => void = () => {};

          const streamRecord = {
            stop: () => currentStop(),
            restart: () => startUnderlying(),
            owners: new Set([ownerId]),
            entry,
            timeframe: tf,
            state: 'CONNECTING' as 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'DISCONNECTED',
            transport: defaultTransport,
          };

          const emitStreamStatus = (
            nextState: 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'DISCONNECTED',
            transport: 'WEBSOCKET' | 'REST_FALLBACK',
            lastError: string | null = null,
          ) => {
            streamRecord.state = nextState;
            streamRecord.transport = transport;
            emitStreamEvent('stream_status_changed', {
              instrumentId: inst.id,
              symbol: inst.symbol,
              provider: inst.dataProvider,
              productType: inst.productType,
              timeframe: tf,
              channelName,
              adapterStatus: {
                state: nextState,
                active_channels: [channelName],
                last_error: lastError,
              },
              transport,
            });
          };

          const startUnderlying = () => {
            currentStop();
            streamRecord.state = 'CONNECTING';
            // Pass tick timeframes directly: subscribeMobileLiveCandle opens lean trade-only @aggTrade
            // WebSocket streams (50% lower bandwidth vs dual @aggTrade + @kline_1m) while still firing onTradeTick!
            currentStop = subscribeMobileLiveCandle(
              entry,
              tf,
              getWorkerUrl(),
              () => {
                const arr = latestCandleCache.get(cacheKey);
                return arr && arr.length > 0 ? arr[arr.length - 1] : prevBar;
              },
              (rawLive) => {
                const liveCandle: CanonicalCandle = {
                  ...rawLive,
                  instrumentId: inst.id,
                  symbol: inst.symbol,
                  provider: inst.dataProvider,
                  productType: inst.productType,
                  timeframe: tf,
                };

                const existing = getCachedCandleSeries(cacheKey) || [];
                let effectiveCandle = liveCandle;
                let wasRollover = false;
                let completedCandle: CanonicalCandle | undefined;

                if (existing.length > 0) {
                  const last = existing[existing.length - 1];
                  if (liveCandle.openTimeMs < last.openTimeMs) {
                    // Drop out-of-order stale frame instead of overwriting newer cached history
                    return;
                  }
                  if (liveCandle.openTimeMs === last.openTimeMs) {
                    const merged = mergeCandlePreservingRange(last, liveCandle);
                    effectiveCandle = merged;
                    if (merged !== last) {
                      // Mutate forming candle in place to avoid cloning up to 8,000 candles on every WS tick
                      existing[existing.length - 1] = merged;
                    }
                  } else {
                    if (existing.length >= 8_000) {
                      existing.splice(0, existing.length - 7_999);
                    }
                    existing.push(liveCandle);
                    setCachedCandleSeries(cacheKey, existing);
                  }
                } else {
                  setCachedCandleSeries(cacheKey, [liveCandle]);
                }

                wasRollover =
                  prevOpenTimeMs !== null && effectiveCandle.openTimeMs > prevOpenTimeMs;
                completedCandle =
                  wasRollover && prevBar ? { ...prevBar, isComplete: true } : undefined;
                if (prevOpenTimeMs === null || effectiveCandle.openTimeMs >= prevOpenTimeMs) {
                  prevOpenTimeMs = effectiveCandle.openTimeMs;
                  prevBar = effectiveCandle;
                }

                if (streamRecord.state !== 'CONNECTED') {
                  emitStreamStatus('CONNECTED', streamRecord.transport, null);
                }

                emitStreamEvent('live_candle_update', {
                  instrumentId: inst.id,
                  symbol: inst.symbol,
                  provider: inst.dataProvider,
                  productType: inst.productType,
                  timeframe: tf,
                  candle: effectiveCandle,
                  completedCandle,
                  wasRollover,
                });
              },
              {
                onQuoteTick: (q) => {
                  if (streamRecord.state !== 'CONNECTED') {
                    emitStreamStatus('CONNECTED', streamRecord.transport, null);
                  }
                  const bid = q.bid && q.bid > 0 ? q.bid : q.price;
                  const ask = q.ask && q.ask > 0 ? q.ask : q.price;
                  emitStreamEvent('live_quote_update', {
                    instrumentId: inst.id,
                    symbol: inst.symbol,
                    mid: q.price,
                    bid,
                    ask,
                    lastPrice: q.price,
                    timestampMs: q.updatedAtMs,
                    updatedAtMs: q.updatedAtMs,
                    source: entry.provider === 'EXNESS_API' ? 'swissquote_edge' : 'binance_ws',
                  });
                },
                onTradeTick: (t) => {
                  if (streamRecord.state !== 'CONNECTED') {
                    emitStreamStatus('CONNECTED', streamRecord.transport, null);
                  }
                  emitStreamEvent('live_trade_update', {
                    instrumentId: inst.id,
                    symbol: inst.symbol,
                    provider: inst.dataProvider,
                    price: t.price,
                    qty: t.qty,
                    side: t.side,
                    timestampMs: t.timestampMs,
                    source: t.source,
                  });
                },
                onStateChange: (nextState, transport) => {
                  const mappedTransport: 'WEBSOCKET' | 'REST_FALLBACK' =
                    transport === 'WEBSOCKET' ? 'WEBSOCKET' : 'REST_FALLBACK';
                  const mappedState =
                    nextState === 'CONNECTED' || nextState === 'RECONNECTING' || nextState === 'DISCONNECTED'
                      ? nextState
                      : 'CONNECTING';
                  emitStreamStatus(
                    mappedState,
                    mappedTransport,
                    mappedState === 'RECONNECTING' ? 'Reconnecting live stream...' : null,
                  );
                },
              },
            );
          };

          startUnderlying();
          activeStreams.set(streamKey, streamRecord);
        }

        const currentStreamState = activeStreams.get(streamKey)?.state ?? 'CONNECTING';
        const currentTransport = activeStreams.get(streamKey)?.transport ?? defaultTransport;
        if (currentStreamState !== 'CONNECTED') {
          emitStreamEvent('stream_status_changed', {
            instrumentId: inst.id,
            symbol: inst.symbol,
            provider: inst.dataProvider,
            productType: inst.productType,
            timeframe: tf,
            channelName,
            adapterStatus: {
              state: currentStreamState,
              active_channels: [channelName],
              last_error: null,
            },
            transport: currentTransport,
          });
        }

        return {
          ok: true,
          subscribed: streamKey,
          streamState: currentStreamState,
          channelName,
        };
      },

      unsubscribe: async (params) => {
        const ownerId =
          typeof params.ownerId === 'string' && params.ownerId.trim()
            ? params.ownerId.trim()
            : null;
        if (ownerId && /orderbook|depth|timesales|tape/i.test(ownerId)) {
          return { ok: true };
        }
        const prefix = `${params.instrumentId}::${params.timeframe || ''}`;
        for (const [k, s] of activeStreams.entries()) {
          const matches =
            k === prefix ||
            (!params.timeframe && Boolean(params.instrumentId) && k.startsWith(`${params.instrumentId}::`));
          if (!matches) continue;
          if (ownerId) {
            s.owners.delete(ownerId);
            if (s.owners.size === 0) {
              s.stop();
              activeStreams.delete(k);
            }
          } else {
            s.owners.delete('__default__');
            if (s.owners.size === 0) {
              s.stop();
              activeStreams.delete(k);
            }
          }
        }
        return { ok: true };
      },

      releaseOwner: async (params) => {
        const rawOwner = typeof params === 'string' ? params : params?.ownerId;
        const cleanOwner = typeof rawOwner === 'string' ? rawOwner.trim() : '';
        if (!cleanOwner) return { ok: true };
        for (const [k, s] of activeStreams.entries()) {
          if (typeof params === 'object' && params?.instrumentId && !k.startsWith(`${params.instrumentId}::`)) {
            continue;
          }
          s.owners.delete(cleanOwner);
          if (s.owners.size === 0) {
            s.stop();
            activeStreams.delete(k);
          }
        }
        return { ok: true };
      },
      getLeases: async () => ({ count: activeStreams.size, leases: Array.from(activeStreams.keys()) }),
      getStatus: async () => {
        const streams = Array.from(activeStreams.values());
        const anyConnected = streams.some((s) => s.state === 'CONNECTED');
        const anyConnecting = streams.some((s) => s.state === 'CONNECTING' || s.state === 'RECONNECTING');
        const computedState =
          streams.length === 0 ? 'CONNECTED' : anyConnected ? 'CONNECTED' : anyConnecting ? 'CONNECTING' : 'DISCONNECTED';
        return {
          connected: computedState === 'CONNECTED',
          state: computedState,
          activeSubscriptions: activeStreams.size,
          transport: 'WEBSOCKET',
        } as unknown as import('../types/market').MarketStreamStatus;
      },
      notifyNetworkOnline: async () => {
        for (const s of activeStreams.values()) {
          s.restart();
        }
        return { ok: true, polledLeases: activeStreams.size };
      },
      confirmAlertDelivery: async () => ({ acknowledged: true }),
      onEvent: (cb) => {
        streamListeners.add(cb);
        return () => {
          streamListeners.delete(cb);
        };
      },
      dispatchStreamEvent: (ev) => {
        emitStreamEvent(ev.type, ev.payload);
      },
    },

    quotes: {
      batch: async (params) => {
        const subset: Instrument[] = [];
        const seenIds = new Set<string>();
        if (params?.symbols && params.symbols.length > 0) {
          for (const rawKey of params.symbols) {
            const upper = rawKey.trim().toUpperCase();
            if (!upper) continue;
            // Exact ID match first, else preferred Spot/Forex match by bare symbol
            const exact = catalogById.get(upper);
            if (exact) {
              if (!seenIds.has(exact.id)) {
                seenIds.add(exact.id);
                subset.push(exact);
              }
              continue;
            }
            const spotOrForex =
              catalog.find(
                (i) => i.symbol.toUpperCase() === upper && i.productType !== 'FUTURES',
              ) || catalog.find((i) => i.symbol.toUpperCase() === upper);
            if (spotOrForex && !seenIds.has(spotOrForex.id)) {
              seenIds.add(spotOrForex.id);
              subset.push(spotOrForex);
            }
          }
        } else {
          subset.push(...catalog.slice(0, 48));
        }

        const batchKey = subset.map((i) => i.id).sort().join(',');
        const cachedBatch = quotesBatchCache.get(batchKey);
        if (cachedBatch && cachedBatch.expiresAtMs > Date.now()) {
          return cachedBatch.result;
        }
        const mobileEntries = subset.map(toMobileSymbolEntry);
        const rawQuotes = await fetchWatchlistLiveQuotes(mobileEntries, getWorkerUrl(), undefined, {
          visibleEntryIds: mobileEntries.slice(0, 12).map((e) => e.id),
        });
        const nowMs = Date.now();
        const quotes: Record<
          string,
          {
            key: string;
            instrumentId: string;
            symbol: string;
            lastPrice: number;
            bid?: number;
            ask?: number;
            changeAbs: number;
            changePercent: number;
            volume: number;
            source: string;
            updatedAtMs: number;
          }
        > = {};

        for (const inst of subset) {
          const hit = rawQuotes[inst.id];
          if (!hit) continue;
          const pct = hit.changePct ?? 0;
          const changeAbs = pct !== 0 ? (hit.price * pct) / (100 + pct) : 0;
          const quoteEntry = {
            key: inst.id,
            instrumentId: inst.id,
            symbol: inst.symbol,
            lastPrice: hit.price,
            ...(typeof hit.bid === 'number' && hit.bid > 0 ? { bid: hit.bid } : {}),
            ...(typeof hit.ask === 'number' && hit.ask > 0 ? { ask: hit.ask } : {}),
            changeAbs,
            changePercent: pct,
            volume: typeof hit.volume === 'number' && Number.isFinite(hit.volume) ? hit.volume : 0,
            source:
              inst.dataProvider === 'EXNESS_API' || inst.dataProvider === 'FYERS' || inst.dataProvider === 'NSE'
                ? 'cloudflare_edge'
                : 'binance_ticker',
            updatedAtMs: nowMs,
          };
          quotes[inst.id] = quoteEntry;
          // Also index by bare symbol (preferring Spot/Forex over Futures) so Scanner/Banner lookups always hit!
          if (!quotes[inst.symbol] || inst.productType !== 'FUTURES') {
            quotes[inst.symbol] = quoteEntry;
          }
          if (inst.symbol === 'NIFTY50') quotes['NIFTY 50'] = quoteEntry;
          if (inst.symbol === 'BANKNIFTY') quotes['NIFTY BANK'] = quoteEntry;
          if (inst.symbol === 'INDIAVIX') quotes['INDIA VIX'] = quoteEntry;
        }
        const result = { quotes, updatedAtMs: nowMs };
        if (quotesBatchCache.size >= 24) {
          const oldestKey = quotesBatchCache.keys().next().value;
          if (oldestKey !== undefined) quotesBatchCache.delete(oldestKey);
        }
        quotesBatchCache.set(batchKey, { expiresAtMs: nowMs + 2_500, result });
        return result;
      },
    },

    options: {
      chain: async (params) => {
        const underlying = String(params?.underlying || 'BTC').trim().toUpperCase();
        const rawProv = String(params?.provider || 'COINDCX').trim().toUpperCase();
        const provider = rawProv === 'NSE' || rawProv === 'FYERS' ? rawProv : 'COINDCX';
        const expiry = String(params?.expiry || '').trim();
        const spot = params?.spotPrice ?? params?.spot_price;
        const workerBase = getWorkerUrl().replace(/\/+$/, '');
        const qs = new URLSearchParams({ underlying, provider });
        if (expiry) qs.set('expiry', expiry);
        if (typeof spot === 'number' && Number.isFinite(spot) && spot > 0) {
          qs.set('spot_price', String(spot));
        }

        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 11_000) : null;
        try {
          const res = await fetch(`${workerBase}/api/options/chain?${qs.toString()}`, {
            headers: { Accept: 'application/json' },
            signal: controller?.signal,
          });
          if (res.ok) {
            const parsed = (await res.json()) as OptionChainSnapshot;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.status === 'string') {
              return parsed;
            }
          }
        } catch {
          // Fall through to clean unavailable snapshot
        } finally {
          if (timer !== null) clearTimeout(timer);
        }

        return {
          underlying,
          provider,
          spotPrice: typeof spot === 'number' && Number.isFinite(spot) && spot > 0 ? spot : 0,
          spotChange24hPct: 0,
          status: 'UNAVAILABLE',
          statusReason: 'Unable to reach Insiderview Cloud Option Chain Edge service right now.',
          coverageStatus: 'UNAVAILABLE',
          availableExpiries: [],
          availableExpiriesMeta: [],
          selectedExpiry: '',
          dte: 0,
          strikes: [],
          totalCallOi: 0,
          totalPutOi: 0,
          pcrRatio: 0,
          maxPainStrike: null,
          updatedAtMs: Date.now(),
          source: 'NONE',
          dataProvenance: 'UNAVAILABLE',
          isStale: false,
        };
      },
    },

    scanner: {
      nseMovers: async (params) => {
        const universe = String(params?.universe || 'NIFTY').trim();
        const limit = Math.max(1, Math.min(25, Math.floor(params?.limit ?? 10)));
        const workerBase = getWorkerUrl().replace(/\/+$/, '');
        const qs = new URLSearchParams({ universe, limit: String(limit) });
        const parsed = await fetchJsonWithTimeout<NseTopMoversResponse>(
          `${workerBase}/api/scanner/nse-movers?${qs.toString()}`,
        );
        if (parsed) return parsed;
        return {
          universe,
          limit,
          gainers: [],
          losers: [],
          status: 'UNAVAILABLE',
          source: 'CLOUDFLARE_EDGE',
          updatedAtMs: Date.now(),
          error: 'Unable to fetch NSE Top Movers right now.',
        };
      },

      optionWalls: async (params) => {
        const market = (String(params?.market || 'ALL').toUpperCase() === 'NSE'
          ? 'NSE'
          : String(params?.market || 'ALL').toUpperCase() === 'CRYPTO'
            ? 'CRYPTO'
            : 'ALL') as 'ALL' | 'NSE' | 'CRYPTO';
        const thresholdPct = Math.max(0.1, Math.min(15.0, Number(params?.thresholdPct ?? 1.0) || 1.0));
        const wallFilter = String(params?.wallFilter || 'ALL').toUpperCase();
        const workerBase = getWorkerUrl().replace(/\/+$/, '');
        const qs = new URLSearchParams({
          market,
          thresholdPct: String(thresholdPct),
          wallFilter,
        });
        if (params?.forceRefresh) qs.set('forceRefresh', 'true');
        const parsed = await fetchJsonWithTimeout<OptionWallScanResponse>(
          `${workerBase}/api/scanner/option-walls?${qs.toString()}`,
        );
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Array.isArray(parsed.results)) {
          return parsed;
        }
        return {
          market,
          wallFilter,
          thresholdPct,
          summary: {
            scannedCount: 0,
            matchedCount: 0,
            atOiSupport: 0,
            atOiResistance: 0,
            atGexPutWall: 0,
            atGexCallWall: 0,
          },
          results: [],
          updatedAtMs: Date.now(),
          error: 'Unable to scan option walls right now.',
        };
      },

      fiiDii: async (params) => {
        const days = Math.max(5, Math.min(30, Math.round(Number(params?.days ?? 15) || 15)));
        const workerBase = getWorkerUrl().replace(/\/+$/, '');
        const qs = new URLSearchParams({ days: String(days) });
        if (params?.refresh) qs.set('refresh', 'true');
        const parsed = await fetchJsonWithTimeout<FiiDiiFlowResponse>(
          `${workerBase}/api/scanner/fii-dii?${qs.toString()}`,
        );
        if (parsed) return parsed;
        return {
          days,
          latestCashDate: null,
          latestFnoDate: null,
          latestCash: null,
          latestParticipants: [],
          summary: {
            cashSessionCount: 0,
            fnoSessionCount: 0,
            fiiIdxFutLongPct: 0,
            fiiIdxFutBias: 'NEUTRAL',
            fiiIdxFutNet: 0,
            fiiIdxFutNetChange: 0,
            diiIdxFutNet: 0,
            clientIdxFutLongPct: 0,
            fii5dCashNetCr: 0,
            dii5dCashNetCr: 0,
          },
          history: [],
          dataProvenance: 'UNAVAILABLE',
          statusReason: 'Unable to reach FII/DII Edge service right now.',
          updatedAtMs: Date.now(),
        };
      },

      sectorRotation: async (params) => {
        const timeframe = (params?.timeframe === '1W' || params?.timeframe === '1M' ? params.timeframe : '1D') as
          | '1D'
          | '1W'
          | '1M';
        const workerBase = getWorkerUrl().replace(/\/+$/, '');
        const qs = new URLSearchParams({ timeframe });
        if (params?.refresh) qs.set('refresh', 'true');
        const parsed = await fetchJsonWithTimeout<SectorRotationResponse>(
          `${workerBase}/api/scanner/sector-rotation?${qs.toString()}`,
        );
        if (parsed) return parsed;
        return {
          timeframe,
          benchmark: { index: 'NIFTY 50', last: 0, pct1d: 0, pct1w: 0, pct1m: 0, pct1y: 0, advances: 0, declines: 0 },
          summary: { totalSectors: 0, inflowCount: 0, outflowCount: 0, topInflowSector: null, topOutflowSector: null },
          sectors: [],
          dataProvenance: 'UNAVAILABLE',
          statusReason: 'Unable to reach Sector Rotation Edge service right now.',
          updatedAtMs: Date.now(),
        };
      },

      foBuildup: async (params) => {
        const horizon = (params?.horizon === '5D' ? '5D' : '1D') as '1D' | '5D';
        const bucketFilter = String(params?.bucketFilter || 'ALL').toUpperCase();
        const scope = String(params?.scope || 'ALL').toUpperCase();
        const workerBase = getWorkerUrl().replace(/\/+$/, '');
        const qs = new URLSearchParams({ horizon, bucketFilter, scope });
        if (params?.refresh) qs.set('refresh', 'true');
        const parsed = await fetchJsonWithTimeout<FoBuildupScanResponse>(
          `${workerBase}/api/scanner/fo-buildup?${qs.toString()}`,
        );
        if (parsed) return parsed;
        return {
          horizon,
          bucketFilter,
          scope,
          tradeDate: null,
          baseDate: null,
          summary: { totalCount: 0, longBuildupCount: 0, shortCoveringCount: 0, shortBuildupCount: 0, longUnwindingCount: 0 },
          items: [],
          dataProvenance: 'UNAVAILABLE',
          statusReason: 'Unable to reach F&O Buildup Edge service right now.',
          updatedAtMs: Date.now(),
        };
      },

      delivery: async (params) => {
        const universe = (params?.universe === 'ALL' ? 'ALL' : 'FO') as 'FO' | 'ALL';
        const minDelivPct = Math.max(10, Math.min(99, Number(params?.minDelivPct ?? 50) || 50));
        const minVolRatio = Math.max(0.1, Math.min(20, Number(params?.minVolRatio ?? 1.0) || 1.0));
        const signalFilter = String(params?.signalFilter || 'ALL').toUpperCase();
        const workerBase = getWorkerUrl().replace(/\/+$/, '');
        const qs = new URLSearchParams({
          universe,
          minDelivPct: String(minDelivPct),
          minVolRatio: String(minVolRatio),
          signalFilter,
        });
        if (params?.refresh) qs.set('refresh', 'true');
        const parsed = await fetchJsonWithTimeout<DeliveryScanResponse>(
          `${workerBase}/api/scanner/delivery?${qs.toString()}`,
        );
        if (parsed) return parsed;
        return {
          universe,
          minDelivPct,
          minVolRatio,
          signalFilter,
          tradeDate: null,
          baselineDays: 0,
          summary: {
            scannedCount: 0,
            matchedCount: 0,
            strongAccumulationCount: 0,
            highDeliveryCount: 0,
            distributionCount: 0,
            avgDelivPct: 0,
          },
          items: [],
          dataProvenance: 'UNAVAILABLE',
          statusReason: 'Unable to reach Delivery Scanner Edge service right now.',
          updatedAtMs: Date.now(),
        };
      },

      foBan: async (params) => {
        const viewFilter = (params?.viewFilter || 'ALL_WATCHLIST') as FoBanMwplResponse['viewFilter'];
        const sortBy = (params?.sortBy === 'OI_SPURT' ? 'OI_SPURT' : 'MWPL_PCT') as FoBanMwplResponse['sortBy'];
        const workerBase = getWorkerUrl().replace(/\/+$/, '');
        const qs = new URLSearchParams({ viewFilter, sortBy });
        if (params?.refresh) qs.set('refresh', 'true');
        const parsed = await fetchJsonWithTimeout<FoBanMwplResponse>(
          `${workerBase}/api/scanner/fo-ban?${qs.toString()}`,
        );
        if (parsed) return parsed;
        return {
          viewFilter,
          sortBy,
          banTradeDate: null,
          mwplDate: null,
          bannedSymbols: [],
          summary: {
            totalScripts: 0,
            bannedCount: 0,
            possibleEntrantCount: 0,
            nearBanExitCount: 0,
            oiSpurtsCount: 0,
            topSpurtSymbol: null,
            topSpurtPct: 0,
          },
          items: [],
          dataProvenance: 'UNAVAILABLE',
          statusReason: 'Unable to reach F&O Ban / MWPL Edge service right now.',
          updatedAtMs: Date.now(),
        };
      },

      events: async (params) => {
        const windowDays = params?.windowDays === 7 || params?.windowDays === 15 ? params.windowDays : 30;
        const universe = (params?.universe === 'FO' ? 'FO' : 'ALL') as CorporateEventsResponse['universe'];
        const categoryFilter = (params?.categoryFilter || 'ALL') as CorporateEventsResponse['categoryFilter'];
        const workerBase = getWorkerUrl().replace(/\/+$/, '');
        const qs = new URLSearchParams({
          windowDays: String(windowDays),
          universe,
          categoryFilter,
        });
        if (params?.refresh) qs.set('refresh', 'true');
        const parsed = await fetchJsonWithTimeout<CorporateEventsResponse>(
          `${workerBase}/api/scanner/events?${qs.toString()}`,
        );
        if (parsed) return parsed;
        return {
          windowDays,
          universe,
          categoryFilter,
          summary: { totalCount: 0, foCount: 0, criticalCount: 0, resultsCount: 0, corpActionCount: 0 },
          items: [],
          dataProvenance: 'UNAVAILABLE',
          statusReason: 'Unable to reach Corporate Events Edge service right now.',
          updatedAtMs: Date.now(),
        };
      },

      economicNews: async (params?: { refresh?: boolean }) => {
        const isLocalDev =
          typeof window !== 'undefined' &&
          (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost');

        if (isLocalDev) {
          const now = Date.now();
          const DAY_MS = 86_400_000;
          const fromIso = encodeURIComponent(new Date(now - 60 * DAY_MS).toISOString());
          const toIso = encodeURIComponent(new Date(now + 35 * DAY_MS).toISOString());
          const tvPath = `/__tv_econ_proxy/events?from=${fromIso}&to=${toIso}&countries=US,EU,GB,JP,IN,AU,CA,CH,NZ,CN`;
          const [tvRaw, ffThisRaw, ffNextRaw] = await Promise.all([
            fetchJsonWithTimeout<unknown>(tvPath, 6500),
            fetchJsonWithTimeout<unknown>('/__economic_news_proxy/ff_calendar_thisweek.json', 4500),
            fetchJsonWithTimeout<unknown>('/__economic_news_proxy/ff_calendar_nextweek.json', 4500),
          ]);
          const tvEvents = parseTradingViewEconomicEvents(tvRaw);
          const ffEvents = [
            ...parseForexFactoryFeedItems(ffThisRaw, { includeHolidays: true }),
            ...parseForexFactoryFeedItems(ffNextRaw, { includeHolidays: true }),
          ];
          const merged = mergeLiveEconomicCalendarFeeds(tvEvents, ffEvents);
          return {
            items: merged,
            source: merged.length > 0 ? 'LIVE_FEED' : 'UNAVAILABLE',
            updatedAtMs: Date.now(),
          };
        }

        const collected: EconomicNewsEvent[] = [];
        const seen = new Set<string>();
        const workerBase = getWorkerUrl().replace(/\/+$/, '');
        const qs = params?.refresh ? '?refresh=true' : '';
        const parsed = await fetchJsonWithTimeout<{
          items?: EconomicNewsEvent[];
        }>(`${workerBase}/api/scanner/economic-news${qs}`, 6500);
        if (parsed && Array.isArray(parsed.items)) {
          for (const ev of parsed.items) {
            if (ev && !seen.has(ev.id)) {
              seen.add(ev.id);
              collected.push(ev);
            }
          }
        }

        collected.sort((a, b) => a.timeMs - b.timeMs);
        return {
          items: collected,
          source: collected.length > 0 ? 'LIVE_FEED' : 'UNAVAILABLE',
          updatedAtMs: Date.now(),
        };
      },

      cotReport: async (params?: { refresh?: boolean }): Promise<CotReportFeedResponse> => {
        const isLocalDev =
          typeof window !== 'undefined' &&
          (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost');

        if (isLocalDev) {
          const { legacyPath, disaggPath, tffPath } = buildCftcSocrataQueryPaths(1150);
          const [legacyRaw, disaggRaw, tffRaw] = await Promise.all([
            fetchJsonWithTimeout<unknown>(`/__cftc_proxy${legacyPath}`, 9000),
            fetchJsonWithTimeout<unknown>(`/__cftc_proxy${disaggPath}`, 9000),
            fetchJsonWithTimeout<unknown>(`/__cftc_proxy${tffPath}`, 9000),
          ]);
          return mergeCftcRawDatasets(legacyRaw, disaggRaw, tffRaw);
        }

        const workerBase = getWorkerUrl().replace(/\/+$/, '');
        const qs = params?.refresh ? '?refresh=true' : '';
        const parsed = await fetchJsonWithTimeout<CotReportFeedResponse>(
          `${workerBase}/api/scanner/cot-report${qs}`,
          10000,
        );
        if (parsed && Array.isArray(parsed.markets)) {
          return {
            markets: parsed.markets,
            latestReportDate: parsed.latestReportDate ?? null,
            source: parsed.markets.length > 0 ? 'CFTC_LIVE' : 'UNAVAILABLE',
            updatedAtMs: parsed.updatedAtMs || Date.now(),
          };
        }
        return {
          markets: [],
          latestReportDate: null,
          source: 'UNAVAILABLE',
          updatedAtMs: Date.now(),
        };
      },

      orderflow: async (params) => {
        const market = (params?.market === 'NSE' ? 'NSE' : 'CRYPTO') as 'CRYPTO' | 'NSE';
        const signalFilter = (params?.signalFilter || 'ALL') as OrderflowScannerResponse['signalFilter'];
        const workerBase = getWorkerUrl().replace(/\/+$/, '');
        const qs = new URLSearchParams({ market, signalFilter });
        if (params?.refresh) qs.set('refresh', 'true');
        const parsed = await fetchJsonWithTimeout<OrderflowScannerResponse>(
          `${workerBase}/api/scanner/orderflow?${qs.toString()}`,
        );
        if (parsed) return parsed;
        return {
          market,
          signalFilter,
          updatedAt: new Date().toISOString(),
          items: [],
          summary: {
            scannedCount: 0,
            signalsCount: 0,
            bullishCount: 0,
            bearishCount: 0,
            nseRecordedCandles: 0,
            nseRecordedSymbols: 0,
          },
          status: 'EMPTY',
        };
      },
    },

    volumeProfile: {
      get: async (params) => {
        const inst = resolveInstrument(params.instrumentId, params.symbol);
        const tf = (params.timeframe || '15m') as Timeframe;
        const cacheKey = `${inst.id}::${tf}`;
        let bars = getCachedCandleSeries(cacheKey) || [];
        if (bars.length === 0) {
          const res = await bridge.candles.get({
            instrumentId: inst.id,
            symbol: inst.symbol,
            timeframe: tf,
            limit: params.limit || 250,
          });
          bars = res.candles;
        }
        if (params.startTimeMs || params.endTimeMs) {
          bars = bars.filter(
            (b) =>
              (!params.startTimeMs || b.openTimeMs >= params.startTimeMs) &&
              (!params.endTimeMs || b.openTimeMs <= params.endTimeMs),
          );
        }
        return computeBrowserVolumeProfile(
          bars,
          params.rows || 40,
          params.valueAreaPercent || 70,
          inst.id,
          inst.symbol,
          tf,
        );
      },
    },

    deltaProfile: {
      get: async (params) => {
        const inst = resolveInstrument(params.instrumentId, params.symbol);
        const tf = (params.timeframe || '15m') as Timeframe;
        const vp = await bridge.volumeProfile!.get({
          instrumentId: inst.id,
          symbol: inst.symbol,
          timeframe: tf,
          startTimeMs: params.startTimeMs,
          endTimeMs: params.endTimeMs,
          limit: params.limit || 250,
          rows: 36,
        });
        return vp;
      },
    },

    auth: {
      getSession: async () => {
        const cs = sharedCloudSyncClient.getState();
        if ((!cs.token && !cs.refreshToken) || !cs.user) {
          return { ok: true, authenticated: false, hasRegisteredUsers: true };
        }
        if (!cs.token || isJwtTokenExpired(cs.token)) {
          if (cs.refreshToken) {
            const rotated = await sharedCloudSyncClient.refreshSession();
            const refreshedState = sharedCloudSyncClient.getState();
            if (rotated && refreshedState.user) {
              return buildAuthSessionResponse(refreshedState.user, rotated, 'CLOUD_SYNC');
            }
          }
          sharedCloudSyncClient.logout();
          return { ok: true, authenticated: false, hasRegisteredUsers: true };
        }
        return buildAuthSessionResponse(cs.user, cs.token, 'CLOUD_SYNC');
      },

      login: async (params) => {
        try {
          if (params.serverUrl) sharedCloudSyncClient.setServerUrl(params.serverUrl);
          sharedCloudSyncClient.setRememberSession(params.rememberMe !== false);
          const user = await sharedCloudSyncClient.login(params.email, params.password);
          const token = sharedCloudSyncClient.getState().token || '';
          return buildAuthSessionResponse(user, token, 'CLOUD_SYNC', params.rememberMe !== false);
        } catch (err) {
          return {
            ok: false,
            authenticated: false,
            error: err instanceof Error ? err.message : 'Invalid email or password.',
          };
        }
      },

      register: async (params) => {
        try {
          if (params.serverUrl) sharedCloudSyncClient.setServerUrl(params.serverUrl);
          sharedCloudSyncClient.setRememberSession(params.rememberMe !== false);
          const user = await sharedCloudSyncClient.register(params.email, params.password, params.fullName);
          const token = sharedCloudSyncClient.getState().token || '';
          return buildAuthSessionResponse(user, token, 'CLOUD_SYNC', params.rememberMe !== false);
        } catch (err) {
          return {
            ok: false,
            authenticated: false,
            error: err instanceof Error ? err.message : 'Could not create account.',
          };
        }
      },

      logout: async () => {
        try {
          if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(WEB_AI_CONFIG_KEY);
          localStorage.removeItem(WEB_AI_CONFIG_KEY);
        } catch {
          // Ignore storage cleanup error
        }
        sharedCloudSyncClient.logout();
        return { status: 'LOGGED_OUT', revoked: true };
      },

      loginWithCloudToken: async (params) => {
        try {
          const origin = (params.serverUrl || getWorkerUrl()).replace(/\/+$/, '');
          const res = await fetch(`${origin}/api/auth/me`, {
            method: 'GET',
            headers: { Accept: 'application/json', Authorization: `Bearer ${params.cloudToken}` },
          });
          const data = (await res.json()) as { ok?: boolean; user?: CloudSyncUser; error?: string };
          if (!res.ok || !data.ok || !data.user) {
            return { ok: false, authenticated: false, error: data.error || 'Token verification failed.' };
          }
          sharedCloudSyncClient.setRememberSession(params.rememberMe !== false);
          const refreshTok =
            typeof (params as { refreshToken?: string | null }).refreshToken === 'string'
              ? (params as { refreshToken?: string | null }).refreshToken
              : null;
          sharedCloudSyncClient.adoptSession(params.cloudToken, data.user, refreshTok);
          return buildAuthSessionResponse(
            data.user,
            params.cloudToken,
            params.provider || 'CLOUD_SYNC',
            params.rememberMe !== false,
          );
        } catch (err) {
          return {
            ok: false,
            authenticated: false,
            error: err instanceof Error ? err.message : 'Cloud sign-in failed.',
          };
        }
      },

      verifyEmailOtpAndLogin: async (params) => {
        try {
          if (params.serverUrl) sharedCloudSyncClient.setServerUrl(params.serverUrl);
          sharedCloudSyncClient.setRememberSession(params.rememberMe !== false);
          const res = await sharedCloudSyncClient.verifyEmailOtp(params.email, params.code);
          return buildAuthSessionResponse(res.user, res.token, 'EMAIL_OTP', params.rememberMe !== false);
        } catch (err) {
          return {
            ok: false,
            authenticated: false,
            error: err instanceof Error ? err.message : 'Invalid verification code.',
          };
        }
      },

      pollGoogleOAuthAndLogin: async (params) => {
        try {
          if (params.serverUrl) sharedCloudSyncClient.setServerUrl(params.serverUrl);
          sharedCloudSyncClient.setRememberSession(params.rememberMe !== false);
          const poll = await sharedCloudSyncClient.pollGoogleOAuth(params.state);
          if (poll.status === 'pending') {
            return { ok: true, status: 'pending' };
          }
          if (poll.status === 'completed') {
            return {
              ok: true,
              status: 'completed',
              cloudToken: poll.token,
              cloudRefreshToken: sharedCloudSyncClient.getState().refreshToken ?? null,
              cloudUser: poll.user,
              session: buildAuthSessionResponse(poll.user, poll.token, 'GOOGLE', params.rememberMe !== false),
            };
          }
          return { ok: false, status: poll.status, error: poll.error };
        } catch (err) {
          return {
            ok: false,
            status: 'error',
            error: err instanceof Error ? err.message : 'Google Sign-In failed.',
          };
        }
      },

      resetPasswordWithEmailOtp: async (params) => {
        try {
          if (params.serverUrl) sharedCloudSyncClient.setServerUrl(params.serverUrl);
          const res = await sharedCloudSyncClient.resetPasswordWithOtp(
            params.email,
            params.code,
            params.newPassword,
          );
          return {
            ...buildAuthSessionResponse(res.user, res.token, 'EMAIL_OTP'),
            passwordReset: true,
          };
        } catch (err) {
          return {
            ok: false,
            authenticated: false,
            error: err instanceof Error ? err.message : 'Unable to reset password.',
          };
        }
      },

      openExternalOAuth: async (url) =>
        isAllowedExternalUrl(url)
          ? openWindowSafely(url, 'insiderview_google_oauth', 'width=520,height=680')
          : false,

      importLegacyWorkspace: async () => ({
        imported: false,
        importedKeys: [],
        workspace: {},
      }),
    },

    workspace: {
      getAll: async () => {
        const uid = sharedCloudSyncClient.getState().user?.id || 'web_guest';
        return { userId: uid, settings: readUserWorkspaceMap(uid) };
      },
      saveKey: async (params) => {
        const uid = sharedCloudSyncClient.getState().user?.id || 'web_guest';
        const map = readUserWorkspaceMap(uid);
        const prev = map[params.key];
        const currentVersion = prev?.version ?? 0;
        if (
          typeof params.expectedVersion === 'number' &&
          Number.isFinite(params.expectedVersion)
        ) {
          const expectedVersion = Math.floor(params.expectedVersion);
          if (expectedVersion !== currentVersion) {
            return {
              ok: false,
              conflict: true,
              code: 'VERSION_CONFLICT',
              error: `Workspace version conflict for "${params.key}": expected ${expectedVersion}, current ${currentVersion}.`,
              key: params.key,
              expectedVersion,
              currentVersion,
              version: currentVersion,
              updatedAt: prev?.updatedAt ?? null,
              updatedAtMs: prev?.updatedAtMs ?? null,
            };
          }
        }
        const nextVersion = currentVersion + 1;
        const nowMs = Date.now();
        const updatedAt = new Date(nowMs).toISOString();
        map[params.key] = { value: params.value, version: nextVersion, updatedAt, updatedAtMs: nowMs };
        writeUserWorkspaceMap(uid, map);
        return { ok: true, key: params.key, version: nextVersion, updatedAt, updatedAtMs: nowMs };
      },
    },

    settings: {
      get: async (key) => {
        try {
          const raw = localStorage.getItem(WEB_GLOBAL_SETTINGS_KEY);
          const obj = raw ? (JSON.parse(raw) as Record<string, StoredWorkspaceEntry>) : {};
          const hit = obj[key];
          if (hit) {
            return { key, exists: true, value: hit.value, updatedAt: hit.updatedAt };
          }
        } catch {
          // Ignore
        }
        return { key, exists: false, value: null, updatedAt: null };
      },
      set: async (key, value) => {
        const updatedAt = new Date().toISOString();
        try {
          const raw = localStorage.getItem(WEB_GLOBAL_SETTINGS_KEY);
          const obj = raw ? (JSON.parse(raw) as Record<string, StoredWorkspaceEntry>) : {};
          obj[key] = { value, version: (obj[key]?.version || 0) + 1, updatedAt };
          localStorage.setItem(WEB_GLOBAL_SETTINGS_KEY, JSON.stringify(obj));
        } catch {
          // Ignore
        }
        return { key, value, category: 'web', updatedAt };
      },
    },

    ai: {
      getConfig: async (): Promise<AiConfigStatus> => {
        try {
          const raw =
            (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(WEB_AI_CONFIG_KEY) : null) ??
            localStorage.getItem(WEB_AI_CONFIG_KEY);
          const cfg = raw ? (JSON.parse(raw) as { apiKey?: string; model?: string; defaultMode?: 'api' | 'normal' }) : {};
          const hasKey = Boolean(cfg.apiKey && cfg.apiKey.trim().length > 8);
          return {
            hasApiKey: hasKey,
            maskedKey: hasKey ? `${cfg.apiKey!.slice(0, 4)}••••${cfg.apiKey!.slice(-4)}` : '',
            model: cfg.model || DEFAULT_GEMINI_MODEL,
            defaultMode: cfg.defaultMode || (hasKey ? 'api' : 'normal'),
            supportedModels: [...DEFAULT_GEMINI_MODELS],
          };
        } catch {
          return {
            hasApiKey: false,
            maskedKey: '',
            model: DEFAULT_GEMINI_MODEL,
            defaultMode: 'normal',
            supportedModels: [...DEFAULT_GEMINI_MODELS],
          };
        }
      },
      listModels: async (payload) => {
        let storedKey = '';
        try {
          const raw =
            (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(WEB_AI_CONFIG_KEY) : null) ??
            localStorage.getItem(WEB_AI_CONFIG_KEY);
          storedKey = raw ? (JSON.parse(raw) as { apiKey?: string }).apiKey || '' : '';
        } catch {
          storedKey = '';
        }
        const apiKey = payload?.apiKey?.trim() || storedKey;
        if (!apiKey) {
          return { ok: true, synced: false, models: [...DEFAULT_GEMINI_MODELS] };
        }
        const listController = new AbortController();
        const listTimer = setTimeout(() => listController.abort(), 12_000);
        try {
          const res = await fetch(
            'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100',
            {
              method: 'GET',
              headers: { 'x-goog-api-key': apiKey },
              signal: listController.signal,
            },
          );
          if (!res.ok) {
            return {
              ok: false,
              synced: false,
              models: [...DEFAULT_GEMINI_MODELS],
              error: `HTTP ${res.status}`,
            };
          }
          const json = (await res.json().catch(() => null)) as {
            models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
          } | null;
          return {
            ok: true,
            synced: true,
            models: parseAndSortGeminiModelList(json?.models),
          };
        } catch (err) {
          return {
            ok: false,
            synced: false,
            models: [...DEFAULT_GEMINI_MODELS],
            error: redactGeminiSecrets(err instanceof Error ? err.message : 'Unable to sync Gemini models'),
          };
        } finally {
          clearTimeout(listTimer);
        }
      },
      saveConfig: async (payload) => {
        const cur = await bridge.ai!.getConfig!();
        let nextKey = '';
        try {
          const raw =
            (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(WEB_AI_CONFIG_KEY) : null) ??
            localStorage.getItem(WEB_AI_CONFIG_KEY);
          const parsed = raw ? (JSON.parse(raw) as { apiKey?: string }) : {};
          nextKey = parsed.apiKey || '';
        } catch {
          nextKey = '';
        }
        if (payload.clearApiKey) nextKey = '';
        else if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) nextKey = payload.apiKey.trim();
        const nextCfg = {
          apiKey: nextKey,
          model: payload.model || cur.model,
          defaultMode: payload.defaultMode || cur.defaultMode,
        };
        try {
          // Prefer sessionStorage for API keys in Web mode (avoids persistent plaintext key in localStorage)
          const store = typeof sessionStorage !== 'undefined' ? sessionStorage : localStorage;
          store.setItem(WEB_AI_CONFIG_KEY, JSON.stringify(nextCfg));
          if (typeof sessionStorage !== 'undefined') {
            try { localStorage.removeItem(WEB_AI_CONFIG_KEY); } catch {}
          }
        } catch {
          // Ignore
        }
        return { ...(await bridge.ai!.getConfig!()), ok: true };
      },
      chat: async (payload): Promise<AiChatResponse> => {
        const cfg = await bridge.ai!.getConfig!();
        let storedKey = '';
        try {
          const raw =
            (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(WEB_AI_CONFIG_KEY) : null) ??
            localStorage.getItem(WEB_AI_CONFIG_KEY);
          storedKey = raw ? (JSON.parse(raw) as { apiKey?: string }).apiKey || '' : '';
        } catch {
          storedKey = '';
        }
        const effectiveKey = payload.apiKey?.trim() || storedKey;
        const useApi = (payload.mode === 'api' || (payload.mode !== 'normal' && cfg.defaultMode === 'api')) && Boolean(effectiveKey);
        if (useApi && effectiveKey) {
          // Layer 4 + Layer 1: Sanitize history & scan combined history + message + chartContext
          const safeHistory = sanitizeGeminiHistory(payload.history);
          const combinedProbe = `${safeHistory.map((h) => h.text).join(' ')} ${payload.message || ''}`.trim();
          const ctxProbe = [
            payload.chartContext?.symbol || '',
            payload.chartContext?.timeframe || '',
            (payload.chartContext?.activeIndicators || []).slice(0, 16).join(' '),
            payload.chartContext?.marketTapeText || '',
            payload.chartContext?.liveSnapshotText || '',
          ]
            .filter(Boolean)
            .join(' ');
          if (
            (combinedProbe && checkClientSecurityGuardrail(combinedProbe).blocked) ||
            (ctxProbe && checkClientSecurityGuardrail(ctxProbe).blocked)
          ) {
            return {
              ok: true,
              modeUsed: 'api',
              blockedBySecurity: true,
              reply: CLIENT_SECURITY_REFUSAL_REPLY,
              suggestedCode: null,
              suggestedMode: 'indicator',
            };
          }
          if (payload.imageBase64 && payload.imageBase64.length > 4_500_000) {
            return {
              ok: false,
              modeUsed: 'api',
              reply: 'Chart Vision image is too large (>3.3 MB). Please retry with a smaller chart view.',
              error: 'Image payload too large',
              suggestedCode: null,
              suggestedMode: 'indicator',
            };
          }
          if (payload.audioBase64 && payload.audioBase64.length > 6_000_000) {
            return {
              ok: false,
              modeUsed: 'api',
              reply: 'Voice clip is too large (>4.5 MB). Please record a shorter clip (under 45 seconds).',
              error: 'Audio payload too large',
              suggestedCode: null,
              suggestedMode: 'indicator',
            };
          }
          try {
            const requestedModel = payload.model || cfg.model || DEFAULT_GEMINI_MODEL;
            // Layer 2: Strict Market-Tape-Only telemetry (ZERO positions/journal/credentials)
            const tapeBlock =
              payload.chartContext?.marketTapeText?.trim() ||
              payload.chartContext?.liveSnapshotText?.trim() ||
              '';
            const ctxParts = [
              payload.chartContext
                ? `Active Chart: ${payload.chartContext.symbol || ''} ${payload.chartContext.timeframe || ''} (${payload.chartContext.chartType || ''}), ActiveOverlays: ${(payload.chartContext.activeIndicators || []).slice(0, 16).join(', ') || 'None'}.`
                : '',
              tapeBlock.slice(0, 3800),
            ].filter(Boolean);
            const ctxNote = ctxParts.join('\n');
            const priorContextBlock =
              safeHistory.length > 0
                ? `\n\nRECENT TRADER FOLLOW-UP CONTEXT (previous user questions):\n${safeHistory.map((h, idx) => `${idx + 1}. ${h.text}`).join('\n')}`
                : '';
            const effectivePrompt =
              payload.message?.trim() ||
              (payload.audioBase64
                ? 'Listen to the attached voice question from the trader (Hinglish/Hindi/English) and answer strictly using the live Market Tape telemetry provided.'
                : 'Analyze the active chart and live Market Tape.');
            const userParts: Array<Record<string, unknown>> = [
              { text: `${ctxNote}${priorContextBlock}\n\nTrader Request:\n${effectivePrompt}`.trim() },
            ];
            if (payload.imageBase64) {
              userParts.push({
                inline_data: {
                  mime_type: payload.imageMimeType || 'image/jpeg',
                  data: payload.imageBase64,
                },
              });
            }
            if (payload.audioBase64) {
              userParts.push({
                inline_data: {
                  mime_type:
                    payload.audioMimeType && payload.audioMimeType.startsWith('audio/')
                      ? payload.audioMimeType
                      : 'audio/webm',
                  data: payload.audioBase64,
                },
              });
            }
            const reqBody = JSON.stringify({
              systemInstruction: {
                parts: [{ text: STRICT_GEMINI_TAPE_SYSTEM_INSTRUCTION }],
              },
              contents: [{ role: 'user', parts: userParts }],
            });
            const fetchGeminiWithTimeout = async (targetModel: string) => {
              const ctrl = new AbortController();
              const timer = setTimeout(() => ctrl.abort(), 30_000);
              try {
                return await fetch(
                  `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent`,
                  {
                    method: 'POST',
                    headers: {
                      'Content-Type': 'application/json',
                      'x-goog-api-key': effectiveKey,
                    },
                    body: reqBody,
                    signal: ctrl.signal,
                  },
                );
              } finally {
                clearTimeout(timer);
              }
            };
            // Layer 3: Official Gemini `systemInstruction` Security Lock + 1-hop fallback for preview/unavailable models
            let usedModel = requestedModel;
            let res = await fetchGeminiWithTimeout(usedModel);
            let rawText = await res.text();
            if (
              !res.ok &&
              (res.status === 404 || (res.status === 400 && /not found|not supported|invalid model|unknown model/i.test(rawText))) &&
              usedModel !== DEFAULT_GEMINI_MODEL
            ) {
              usedModel = DEFAULT_GEMINI_MODEL;
              res = await fetchGeminiWithTimeout(usedModel);
              rawText = await res.text();
            }
            type GeminiApiResponseBody = {
              candidates?: Array<{ content?: { parts?: Array<{ text?: string }> }; finishReason?: string }>;
              error?: { message?: string };
            };
            let data: GeminiApiResponseBody | null = null;
            try {
              data = rawText ? (JSON.parse(rawText) as GeminiApiResponseBody) : null;
            } catch {
              data = null;
            }
            if (!res.ok) {
              if (payload.mode === 'api') {
                return {
                  ok: false,
                  modeUsed: 'api',
                  reply: '',
                  error: redactGeminiSecrets(data?.error?.message || `Gemini API returned HTTP ${res.status}`),
                  suggestedCode: null,
                  suggestedMode: 'indicator',
                };
              }
            } else {
              const rawReply = data?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text || '').join('') || '';
              if (rawReply) {
                // Layer 5: Output Leak Scrubber
                const scrubbed = scrubGeminiOutputForLeaks(rawReply);
                const codeMatch = !scrubbed.blockedBySecurity
                  ? /```(?:python|py)?\s*\r?\n([\s\S]*?)```/i.exec(scrubbed.reply)
                  : null;
                const suggestedCode = codeMatch ? codeMatch[1].trim() : null;
                const suggestedMode: 'indicator' | 'backtest' =
                  suggestedCode && /backtest\s*\(/i.test(suggestedCode) ? 'backtest' : 'indicator';
                return {
                  ok: true,
                  modeUsed: 'api',
                  blockedBySecurity: scrubbed.blockedBySecurity,
                  reply: scrubbed.reply,
                  suggestedCode,
                  suggestedMode,
                };
              }
              if (payload.mode === 'api') {
                const finishReason = data?.candidates?.[0]?.finishReason;
                return {
                  ok: true,
                  modeUsed: 'api',
                  reply:
                    finishReason === 'SAFETY'
                      ? 'Gemini API filtered this response for safety. Please rephrase your chart or orderflow question.'
                      : 'Gemini API returned an empty response. Please try again.',
                  suggestedCode: null,
                  suggestedMode: 'indicator',
                };
              }
            }
          } catch (err) {
            if (payload.mode === 'api') {
              const msg = err instanceof Error ? err.message : 'Network error calling Gemini API';
              return {
                ok: false,
                modeUsed: 'api',
                reply: '',
                error: redactGeminiSecrets(msg),
                suggestedCode: null,
                suggestedMode: 'indicator',
              };
            }
            // Fall through cleanly to offline Insiderview Assistant in auto/normal mode
          }
        }
        try {
          const { answerOfflineInsiderviewQuestion } = await import('../utils/offlineAiKnowledge');
          const localAns = answerOfflineInsiderviewQuestion(payload.message, payload.chartContext);
          return {
            ok: true,
            modeUsed: 'normal',
            blockedBySecurity: Boolean(localAns.blockedBySecurity),
            reply: localAns.reply,
            suggestedCode: localAns.suggestedCode ?? null,
            suggestedMode: localAns.suggestedMode ?? 'indicator',
            followUps: localAns.followUps,
            requiresApiKey: localAns.requiresApiKey,
          };
        } catch {
          return {
            ok: false,
            modeUsed: 'normal',
            reply: 'Offline assistant module is temporarily unavailable. Please reload the page.',
            suggestedCode: null,
            suggestedMode: 'indicator',
            error: 'Offline knowledge chunk failed to load',
          };
        }
      },
    },

    scripts: {
      list: async () => {
        try {
          const raw = localStorage.getItem(WEB_SCRIPTS_KEY);
          const scripts = raw ? JSON.parse(raw) : [];
          return { templates: [], scripts: Array.isArray(scripts) ? scripts : [] };
        } catch {
          return { templates: [], scripts: [] };
        }
      },
      save: async (payload) => {
        const cur = await bridge.scripts!.list!();
        const now = new Date().toISOString();
        const id = payload.id || `py_${Date.now().toString(36)}`;
        const entry = {
          id,
          name: payload.name,
          mode: payload.mode,
          overlay: payload.overlay ?? true,
          description: payload.description || '',
          code: payload.code,
          updatedAt: now,
          createdAt: now,
        };
        const next = [entry, ...cur.scripts.filter((s) => s.id !== id)];
        try {
          localStorage.setItem(WEB_SCRIPTS_KEY, JSON.stringify(next));
        } catch {
          // Ignore
        }
        return { ok: true, script: entry, scripts: next };
      },
      remove: async (scriptId) => {
        const cur = await bridge.scripts!.list!();
        const next = cur.scripts.filter((s) => s.id !== scriptId);
        try {
          localStorage.setItem(WEB_SCRIPTS_KEY, JSON.stringify(next));
        } catch {
          // Ignore
        }
        return { ok: true, deletedId: scriptId, scripts: next };
      },
      run: async (payload) => ({
        ok: false,
        status: 'UNAVAILABLE',
        error: 'Zero-server local mode: execute Python Strategy in browser sandbox.',
        symbol: payload.symbol || 'BTCUSDT',
        timeframe: payload.timeframe || '15m',
        candleCount: payload.candles?.length || 0,
        plots: [],
        markers: [],
        logs: [],
        backtest: null,
      }),
    },

    tradingBroker: {
      listAccounts: async () => ({
        FYERS: emptyBrokerSummary('FYERS'),
        EXNESS: emptyBrokerSummary('EXNESS'),
        COINDCX: emptyBrokerSummary('COINDCX'),
      }),
      saveCredentials: async (broker) => emptyBrokerSummary(broker),
      startOAuthLogin: async (broker) => ({
        ok: false,
        broker,
        message: 'Live broker OAuth runs locally on Insiderview Desktop.',
        summary: emptyBrokerSummary(broker),
      }),
      verifyConnection: async (broker) => ({
        ok: false,
        broker,
        message: 'Live broker execution runs on Insiderview Desktop. Use Paper Trading on Web!',
        summary: emptyBrokerSummary(broker),
      }),
      disconnectAccount: async (broker) => emptyBrokerSummary(broker),
      placeOrder: async (params) => ({
        ok: false,
        broker: params.broker,
        executionMode: 'LOCAL_DESK',
        code: 'VALIDATION_ERROR',
        message: 'Live broker order placement requires Insiderview Desktop. Paper Trading is active on Web!',
      }),
      getOpenOrders: async (broker) => ({
        ok: false,
        broker,
        orders: [],
        message: 'Live broker open orders require Insiderview Desktop.',
      }),
      getPositions: async (broker) => ({
        ok: false,
        broker,
        positions: [],
        message: 'Live broker positions sync requires Insiderview Desktop.',
      }),
      modifyOrder: async (params) => ({
        ok: false,
        broker: params.broker,
        message: 'Live broker order modification requires Insiderview Desktop.',
      }),
      refreshSession: async (broker) => ({
        ok: false,
        broker,
        message: 'Live broker session refresh requires Insiderview Desktop.',
        summary: emptyBrokerSummary(broker),
      }),
      cancelOrder: async () => ({ ok: false, message: 'Live broker execution requires Insiderview Desktop.' }),
      onAuthUpdated: () => () => {},
    },

    updater: (() => {
      const notifyUpdaterListeners = (next: AppUpdaterState): AppUpdaterState => {
        for (const listener of updaterListeners) {
          try {
            listener(next);
          } catch {
            // Ignore listener errors
          }
        }
        return next;
      };

      const checkWebRelease = async (): Promise<AppUpdaterState> => {
        const checkedAt = new Date().toISOString();
        const base = {
          appName: 'Insiderview Web',
          platform: 'web',
          isPackaged: true,
          configuredFolder: null,
          currentVersion: WEB_APP_VERSION,
          lastCheckedAt: checkedAt,
          githubRepo: `${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}`,
          githubOwner: GITHUB_RELEASES_OWNER,
          githubRepoName: GITHUB_RELEASES_REPO,
          autoCheckGithub: true,
        };
        try {
          if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map((r) => r.update().catch(() => undefined)));
          }
          const cloudBase = sharedCloudSyncClient.getState().serverUrl.replace(/\/+$/, '');
          const res = await fetch(`${cloudBase}/api/app/latest-release?platform=web&refresh=true`, {
            headers: { Accept: 'application/json' },
            cache: 'no-store',
          });
          if (res.ok) {
            const json = (await res.json()) as {
              ok?: boolean;
              version?: string;
              tagName?: string;
              publishedAt?: string | null;
              releaseUrl?: string | null;
              releaseNotes?: string | null;
              windows?: { fileName?: string; downloadUrl?: string; sizeBytes?: number } | null;
            };
            const latestVer =
              normalizeReleaseVersion(json.version) || normalizeReleaseVersion(json.tagName);
            if (json.ok && latestVer && compareAppSemver(latestVer, WEB_APP_VERSION) > 0) {
              return notifyUpdaterListeners({
                ...base,
                status: 'update-available' as const,
                candidate: {
                  version: latestVer,
                  fileName: `Insiderview Web v${latestVer}`,
                  filePath: 'web-reload',
                  fileSizeBytes: 0,
                  sha512Expected: null,
                  sha512Verified: true,
                  releaseDate: json.publishedAt ?? null,
                  releaseNotes:
                    json.releaseNotes ||
                    `Insiderview v${latestVer} is live across Web, Desktop, and Android. Click Install to reload Web cleanly.`,
                  source: 'github-release' as const,
                  isNewerThanCurrent: true,
                  releaseUrl: json.releaseUrl ?? null,
                  downloadUrl: json.windows?.downloadUrl ?? null,
                  downloaded: true,
                  downloadProgress: 100,
                },
                error: null,
              });
            }
          }
        } catch {
          // Offline or transient edge failure -> treat as current
        }
        return notifyUpdaterListeners({
          ...base,
          status: 'up-to-date' as const,
          candidate: null,
          error: null,
        });
      };

      const buildInfoState = (): AppUpdaterState => ({
        appName: 'Insiderview Web',
        platform: 'web',
        isPackaged: true,
        configuredFolder: null,
        status: 'up-to-date',
        currentVersion: WEB_APP_VERSION,
        lastCheckedAt: new Date().toISOString(),
        candidate: null,
        error: null,
        githubRepo: `${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}`,
        githubOwner: GITHUB_RELEASES_OWNER,
        githubRepoName: GITHUB_RELEASES_REPO,
        autoCheckGithub: true,
      });

      return {
        getInfo: async () => notifyUpdaterListeners(buildInfoState()),
        check: checkWebRelease,
        setGithubConfig: async () => notifyUpdaterListeners(buildInfoState()),
        checkGithub: checkWebRelease,
        downloadGithub: checkWebRelease,
        openReleaseUrl: async (url) =>
          isAllowedExternalUrl(url) ? openWindowSafely(url, '_blank') : false,
        onStateChanged: (callback) => {
          updaterListeners.add(callback);
          return () => {
            updaterListeners.delete(callback);
          };
        },
        selectFolder: async () => checkWebRelease(),
        selectInstaller: async () => checkWebRelease(),
        install: async () => {
          try {
            if (typeof caches !== 'undefined') {
              const keys = await caches.keys();
              await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
            }
            if (typeof window !== 'undefined') {
              window.location.reload();
            }
            return { started: true, fileName: 'Insiderview Web', version: WEB_APP_VERSION };
          } catch {
            return { started: false, fileName: '', version: null };
          }
        },
      };
    })(),

    windowControls: {
      minimize: async () => {},
      toggleMaximize: async () => {
        try {
          if (document.fullscreenElement) {
            await document.exitFullscreen();
            return false;
          }
          await document.documentElement.requestFullscreen();
          return true;
        } catch {
          return false;
        }
      },
      isMaximized: async () => Boolean(typeof document !== 'undefined' && document.fullscreenElement),
      close: async () => {
        try {
          window.close();
        } catch {
          // Ignore browser close restriction
        }
      },
      popoutTab: async (params) => {
        if (typeof window === 'undefined' || typeof window.open !== 'function') {
          return false;
        }
        const q = new URLSearchParams({ popout: '1' });
        const p = (params ?? {}) as Record<string, unknown>;
        const rawPanel =
          typeof p.panelMode === 'string' && p.panelMode
            ? p.panelMode
            : typeof p.panel === 'string' && p.panel
              ? p.panel
              : '';
        if (rawPanel === 'dom' || rawPanel === 'tape') q.set('panel', rawPanel);
        if (typeof p.instrumentId === 'string' && p.instrumentId) q.set('instrumentId', p.instrumentId);
        if (typeof p.symbol === 'string' && p.symbol) q.set('symbol', p.symbol);
        if (typeof p.exchange === 'string' && p.exchange) q.set('exchange', p.exchange);
        if (typeof p.timeframe === 'string' && p.timeframe) q.set('timeframe', p.timeframe);
        if (typeof p.chartType === 'string' && p.chartType) q.set('chartType', p.chartType);
        if (typeof p.category === 'string' && p.category) q.set('category', p.category);
        if (p.tabType === 'option-chain') {
          q.set('view', 'option-chain');
          if (typeof p.optionChainUnderlying === 'string') q.set('underlying', p.optionChainUnderlying);
          if (typeof p.optionChainProvider === 'string') q.set('provider', p.optionChainProvider);
        } else if (p.tabType === 'scanner') {
          q.set('view', 'scanner');
        }
        if (typeof p.linkGroup === 'string' && p.linkGroup) q.set('linkGroup', p.linkGroup);
        return openWindowSafely(
          `${window.location.origin}${window.location.pathname}?${q.toString()}`,
          '_blank',
        );
      },
      setAlwaysOnTop: async () => false,
      isAlwaysOnTop: async () => false,
      broadcastLinkEvent: async (payload) => {
        try {
          linkChannel?.postMessage(payload);
        } catch {
          // Ignore
        }
        return true;
      },
      onLinkEvent: (cb) => {
        linkListeners.add(cb);
        return () => {
          linkListeners.delete(cb);
        };
      },
    },
  };

  void timeframeToMs;
  return bridge;
}

/**
 * Installs `window.insiderview` ONLY when running inside a standard Web Browser
 * (where Electron's preload did NOT inject `window.insiderview`).
 */
export function installWebBridgeIfNeeded(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.insiderview) return false;
  window.insiderview = createWebBridge();
  return true;
}
