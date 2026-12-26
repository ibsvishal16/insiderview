/**
 * Unified 13-Broker + Paper Trading Catalog Registry for Insiderview
 * Shared across Desktop (Electron), Web Terminal, and Mobile (Android Capacitor).
 *
 * Keeps broker capabilities, honest LIVE / DATA / SOON badges, portal links,
 * "Where do I find my key?" guides, and "Terms & Fees" metadata in one single source of truth.
 */

import type { LiveBrokerId } from '../../types/market';
import type { IndianBrokerId } from '../userBrokerClient';

export type UnifiedBrokerId =
  | 'fyers'
  | 'dhan'
  | 'zerodha'
  | 'upstox'
  | 'angelone'
  | 'motilal'
  | 'groww'
  | 'samco'
  | 'fivepaisa'
  | 'sahi'
  | 'coindcx'
  | 'delta'
  | 'mt5';

export type UnifiedBrokerCategory = 'indian' | 'crypto' | 'forex';
export type UnifiedBrokerPlatform = 'desktop' | 'web' | 'mobile';
export type UnifiedBrokerBadge = 'LIVE' | 'DATA' | 'SOON';
export type UnifiedBrokerFilter = 'all' | 'for_symbol' | 'indian' | 'crypto' | 'forex';

export interface BrokerTermsAndFees {
  brokerageSummary: string;
  segments: string;
  sessionPolicy: string;
  apiCost: string;
  riskNotice: string;
}

export interface UnifiedBrokerCatalogItem {
  id: UnifiedBrokerId;
  name: string;
  shortName: string;
  monogram: string;
  accentColor: string;
  category: UnifiedBrokerCategory;
  apiLabel: string;
  subtitle: string;
  actionHint: string;
  desktopLiveBrokerId?: LiveBrokerId;
  cloudIndianBrokerId?: IndianBrokerId;
  supportsMobileCoinDcxLive?: boolean;
  portalUrl: string;
  portalLabel: string;
  permissionNote: string;
  whereToFindKeySteps: readonly string[];
  termsAndFees: BrokerTermsAndFees;
  keywords: readonly string[];
}

export const PAPER_TRADING_BANNER = Object.freeze({
  title: 'Paper Trading by Insiderview',
  badge: 'LIVE' as const,
  subtitle:
    'Practice strategies with live market data across 4 isolated wallets (NSE INR, Exness USD, CoinDCX INR, Binance USD) before linking a brokerage account.',
  ctaLabel: 'Practice free',
});

export const UNIFIED_BROKER_CATALOG: readonly UnifiedBrokerCatalogItem[] = [
  // ---------------------------------------------------------------------------
  // INDIAN BROKERS (10)
  // ---------------------------------------------------------------------------
  {
    id: 'fyers',
    name: 'FYERS',
    shortName: 'FYERS',
    monogram: 'Fy',
    accentColor: '#2962FF',
    category: 'indian',
    apiLabel: 'FYERS API v3',
    subtitle: 'NSE Equities · NIFTY / BANKNIFTY F&O · MCX',
    actionHint: 'Sign in with FYERS',
    desktopLiveBrokerId: 'FYERS',
    cloudIndianBrokerId: 'fyers',
    portalUrl: 'https://myapi.fyers.in/dashboard',
    portalLabel: 'Open FYERS API Dashboard',
    permissionNote:
      'Credentials are encrypted before storage (Windows DPAPI on Desktop, AES-256-GCM Vault on Cloud/Mobile) and stay isolated from Chart Data API.',
    whereToFindKeySteps: [
      'Open the FYERS API Dashboard (myapi.fyers.in/dashboard) and sign in with your FYERS ID.',
      'Create or open an app to copy your App ID (ending in -100) and Secret Key.',
      'Set Redirect URI to http://127.0.0.1:41937/callback/fyers on Desktop (or use Cloud OAuth on Web/Mobile) and click Connect.',
    ],
    termsAndFees: {
      brokerageSummary: '₹0 Equity Delivery · Flat ₹20/order Intraday & F&O (per FYERS tariff).',
      segments: 'NSE Cash, NSE F&O, BSE, MCX Commodities',
      sessionPolicy: 'SEBI rule: FYERS OAuth access tokens expire daily at 06:00 IST and require re-authentication.',
      apiCost: 'Free FYERS API v3 for active FYERS account holders.',
      riskNotice:
        'Insiderview is a charting & execution interface, not a SEBI-registered advisor or broker. Orders placed in Live mode execute directly in your FYERS account.',
    },
    keywords: ['fyers', 'nse', 'india', 'nifty', 'banknifty', 'mcx', 'options', 'stocks', 'fo'],
  },
  {
    id: 'dhan',
    name: 'Dhan',
    shortName: 'Dhan',
    monogram: 'Dh',
    accentColor: '#00D09C',
    category: 'indian',
    apiLabel: 'DhanHQ API v2',
    subtitle: 'NSE Equities · Options · Live Quotes & Order Execution',
    actionHint: 'Connect DhanHQ API',
    cloudIndianBrokerId: 'dhan',
    portalUrl: 'https://web.dhan.co/index/profile/dhan-hq-trading-api',
    portalLabel: 'Open DhanHQ API Console',
    permissionNote:
      'Your DhanHQ v2 token is verified live against api.dhan.co/v2/profile and encrypted with per-user AES-256-GCM for personal NSE quotes and live order routing.',
    whereToFindKeySteps: [
      'Sign in to web.dhan.co and open My Profile -> Access DhanHQ APIs.',
      'Copy your Dhan Client ID and generate a 24-hour Access Token.',
      'Paste Client ID and Access Token below to verify your DhanHQ session.',
    ],
    termsAndFees: {
      brokerageSummary: '₹0 Delivery · Flat ₹20/order Intraday & F&O (Dhan standard tariff).',
      segments: 'NSE Cash, NSE F&O, BSE, MCX',
      sessionPolicy: 'DhanHQ manual access tokens expire every 24 hours per SEBI API guidelines.',
      apiCost: 'DhanHQ Data / Trading API plans apply per DhanHQ subscription.',
      riskNotice:
        'Supports live personal NSE quotes and DhanHQ v2 order execution (Place / Modify / Cancel / Positions). Insiderview is not a SEBI-registered advisor or broker.',
    },
    keywords: ['dhan', 'dhanhq', 'nse', 'india', 'nifty', 'options', 'stocks'],
  },
  {
    id: 'zerodha',
    name: 'Zerodha',
    shortName: 'Zerodha',
    monogram: 'Ze',
    accentColor: '#FF5722',
    category: 'indian',
    apiLabel: 'Kite Connect v3',
    subtitle: 'NSE Equities · F&O · Live Quotes & Kite Order Execution',
    actionHint: 'Sign in with Kite',
    cloudIndianBrokerId: 'zerodha',
    portalUrl: 'https://developers.kite.trade/apps',
    portalLabel: 'Open Kite Developer Console',
    permissionNote:
      'Your Kite Connect v3 token is encrypted with per-user AES-256-GCM before storage for personal NSE live quotes and Kite live order execution.',
    whereToFindKeySteps: [
      'Log in to developers.kite.trade/apps and open your Kite Connect app.',
      'Copy your API Key & API Secret (or use an existing live Kite access token).',
      'Tap Direct Login with Zerodha, approve login, and paste the redirected URL or request_token.',
    ],
    termsAndFees: {
      brokerageSummary: '₹0 Equity Delivery · Flat ₹20 or 0.03% Intraday & F&O (Zerodha tariff).',
      segments: 'NSE Cash, NSE F&O, BSE, MCX',
      sessionPolicy: 'Kite Connect sessions reset every morning (~06:00 IST) per SEBI regulation.',
      apiCost: 'Kite Connect API subscription billed directly by Zerodha.',
      riskNotice:
        'Supports live personal NSE quotes and Kite Connect v3 order execution (Place / Modify / Cancel / Positions). Orders placed in Live mode execute in your Zerodha account.',
    },
    keywords: ['zerodha', 'kite', 'nse', 'india', 'nifty', 'banknifty', 'stocks', 'options'],
  },
  {
    id: 'upstox',
    name: 'Upstox',
    shortName: 'Upstox',
    monogram: 'Up',
    accentColor: '#8B5CF6',
    category: 'indian',
    apiLabel: 'Upstox API v2',
    subtitle: 'NSE Equities · F&O · Live Quotes & HFT Order Execution',
    actionHint: 'Sign in with Upstox',
    cloudIndianBrokerId: 'upstox',
    portalUrl: 'https://account.upstox.com/developer/apps',
    portalLabel: 'Open Upstox Developer Apps',
    permissionNote:
      'Your Upstox OAuth token is encrypted with per-user AES-256-GCM before storage for private NSE quotes and Upstox HFT live order execution.',
    whereToFindKeySteps: [
      'Open account.upstox.com/developer/apps and create or open an Upstox API v2 app.',
      'Copy your API Key (client_id) and API Secret.',
      'Tap Direct Login with Upstox, complete 2FA, and paste the redirected URL or auth code.',
    ],
    termsAndFees: {
      brokerageSummary: 'Flat ₹20 or 0.05% per executed order (Upstox tariff).',
      segments: 'NSE Cash, NSE F&O, BSE, MCX',
      sessionPolicy: 'Upstox access tokens expire daily at 03:30 AM IST.',
      apiCost: 'Free Upstox API v2 access for eligible account holders.',
      riskNotice:
        'Supports live personal NSE quotes and Upstox v2 order execution (Place / Modify / Cancel / Positions). Insiderview is not a SEBI-registered advisor or broker.',
    },
    keywords: ['upstox', 'nse', 'india', 'nifty', 'stocks', 'options'],
  },
  {
    id: 'angelone',
    name: 'Angel One',
    shortName: 'Angel One',
    monogram: 'An',
    accentColor: '#2563EB',
    category: 'indian',
    apiLabel: 'SmartAPI',
    subtitle: 'NSE Equities · F&O · MCX · Live Quotes & SmartAPI Execution',
    actionHint: 'Sign in with SmartAPI',
    cloudIndianBrokerId: 'angelone',
    portalUrl: 'https://smartapi.angelbroking.com/',
    portalLabel: 'Open Angel One SmartAPI',
    permissionNote:
      'Your Angel One MPIN & TOTP are used once to mint a SmartAPI JWT and are NEVER stored — only your encrypted JWT is saved with per-user AES-256-GCM.',
    whereToFindKeySteps: [
      'Register at smartapi.angelbroking.com with your Angel One Client Code and copy your SmartAPI Private Key.',
      'Enable TOTP inside your Angel One account security settings.',
      'Enter Client Code, API Key, MPIN & 6-digit TOTP (or paste an existing SmartAPI JWT) and click Connect.',
    ],
    termsAndFees: {
      brokerageSummary: '₹0 Equity Delivery · Flat ₹20/order Intraday & F&O (Angel One tariff).',
      segments: 'NSE Cash, NSE F&O, BSE, MCX',
      sessionPolicy: 'Daily SmartAPI JWT login with TOTP per SEBI rules; MPIN and TOTP are never persisted.',
      apiCost: 'Free SmartAPI access for Angel One clients.',
      riskNotice:
        'Supports live personal NSE quotes and Angel One SmartAPI order execution (Place / Modify / Cancel / Positions). Insiderview is not a SEBI-registered advisor or broker.',
    },
    keywords: ['angel', 'angel one', 'smartapi', 'nse', 'india', 'nifty', 'stocks', 'options'],
  },
  {
    id: 'motilal',
    name: 'Motilal Oswal',
    shortName: 'Motilal Oswal',
    monogram: 'Mo',
    accentColor: '#F59E0B',
    category: 'indian',
    apiLabel: 'MOFSL Open API',
    subtitle: 'NSE Equities · F&O · Live Quotes & MOFSL Execution',
    actionHint: 'Sign in with MOFSL',
    cloudIndianBrokerId: 'motilal',
    portalUrl: 'https://invest.motilaloswal.com/',
    portalLabel: 'Open Motilal Oswal Portal',
    permissionNote:
      'Your MOFSL password and 2FA/TOTP are used once to mint a session AuthToken and are NEVER stored — only the encrypted token is saved with AES-256-GCM.',
    whereToFindKeySteps: [
      'Activate MOFSL Open API access from your Motilal Oswal investor portal and copy your API Key.',
      'Use your Client ID, API Key, Password & 2FA/TOTP for Direct Login, or paste an existing AuthToken.',
      'Click Connect to verify and enable live quotes & order execution.',
    ],
    termsAndFees: {
      brokerageSummary: 'Per your active Motilal Oswal brokerage plan.',
      segments: 'NSE Cash, NSE F&O, BSE, MCX',
      sessionPolicy: 'Daily API session renewal per SEBI guidelines; raw passwords are never stored.',
      apiCost: 'Subject to Motilal Oswal Open API eligibility.',
      riskNotice:
        'Supports live personal NSE quotes and Motilal Oswal Open API order execution (Place / Modify / Cancel / Positions).',
    },
    keywords: ['motilal', 'motilal oswal', 'mofsl', 'nse', 'india', 'stocks', 'options'],
  },
  {
    id: 'groww',
    name: 'Groww',
    shortName: 'Groww',
    monogram: 'Gr',
    accentColor: '#10B981',
    category: 'indian',
    apiLabel: 'Groww Trade API',
    subtitle: 'NSE Equities · F&O · Live Quotes & Order Execution',
    actionHint: 'Connect Groww API',
    cloudIndianBrokerId: 'groww',
    portalUrl: 'https://groww.in/trade-api',
    portalLabel: 'Open Groww Trade API',
    permissionNote:
      'Your Groww Trade API key and access token are verified live and encrypted with per-user AES-256-GCM for personal NSE quotes and live order routing.',
    whereToFindKeySteps: [
      'Open groww.in/trade-api and sign in to your Groww trading account.',
      'Generate an API Key and Access Token from the developer console.',
      'Paste your Groww API Key and Access Token below and tap Connect.',
    ],
    termsAndFees: {
      brokerageSummary: 'Flat ₹20 or 0.05% per executed order (Groww tariff).',
      segments: 'NSE Cash, NSE F&O, BSE',
      sessionPolicy: 'Daily token regeneration required per SEBI rules.',
      apiCost: 'Per Groww Trade API subscription tier.',
      riskNotice:
        'Supports live personal NSE quotes and Groww Trade API order execution (Place / Modify / Cancel / Positions). Orders placed in Live mode execute directly in your Groww account.',
    },
    keywords: ['groww', 'nse', 'india', 'stocks', 'options'],
  },
  {
    id: 'samco',
    name: 'Samco',
    shortName: 'Samco',
    monogram: 'Sm',
    accentColor: '#F97316',
    category: 'indian',
    apiLabel: 'StockNote API',
    subtitle: 'NSE Equities · F&O · Live Quotes & Order Execution',
    actionHint: 'Sign in with StockNote',
    cloudIndianBrokerId: 'samco',
    portalUrl: 'https://developers.stocknote.com/',
    portalLabel: 'Open Samco StockNote Docs',
    permissionNote:
      'Your Samco password is used once to mint a session token and is NEVER stored — only the encrypted session token is saved with AES-256-GCM for personal quotes & live orders.',
    whereToFindKeySteps: [
      'Use your Samco Client ID (e.g. DP12345), account password, and Year of Birth (YYYY) for direct token minting.',
      'Alternatively, paste an existing StockNote Session Token in Manual Token mode.',
      'Verify your connection to store only the encrypted session token.',
    ],
    termsAndFees: {
      brokerageSummary: 'Flat ₹20/order or 0.02% (Samco standard tariff).',
      segments: 'NSE Cash, NSE F&O, BSE, MCX',
      sessionPolicy: 'StockNote session tokens expire daily and never persist your raw password.',
      apiCost: 'Free StockNote API for Samco clients.',
      riskNotice:
        'Supports live personal NSE quotes and Samco StockNote order execution (Place / Modify / Cancel / Positions). Orders placed in Live mode execute directly in your Samco account.',
    },
    keywords: ['samco', 'stocknote', 'nse', 'india', 'stocks', 'options'],
  },
  {
    id: 'fivepaisa',
    name: '5paisa',
    shortName: '5paisa',
    monogram: '5p',
    accentColor: '#EF4444',
    category: 'indian',
    apiLabel: 'XStream OpenAPI',
    subtitle: 'NSE Equities · F&O · Live Quotes & Order Execution',
    actionHint: 'Sign in with 5paisa',
    cloudIndianBrokerId: 'fivepaisa',
    portalUrl: 'https://www.5paisa.com/developerapi',
    portalLabel: 'Open 5paisa Developer API',
    permissionNote:
      'Credentials are verified live and encrypted with per-user AES-256-GCM for personal NSE quotes and 5paisa XStream live order routing.',
    whereToFindKeySteps: [
      'Open 5paisa.com/developerapi and copy your Client Code and Vendor / App Key.',
      'Tap Direct Login with 5paisa or switch to Manual Token mode to paste your RequestToken / Access Token.',
      'Click Connect to save your encrypted session.',
    ],
    termsAndFees: {
      brokerageSummary: 'Flat ₹20/order (₹10/order on Ultra/Power plans per 5paisa tariff).',
      segments: 'NSE Cash, NSE F&O, BSE, MCX',
      sessionPolicy: 'Daily OAuth/token renewal per SEBI rules.',
      apiCost: 'Free XStream OpenAPI for 5paisa clients.',
      riskNotice:
        'Supports live personal NSE quotes and 5paisa XStream live order execution (Place / Modify / Cancel / Positions). Orders placed in Live mode execute directly in your 5paisa account.',
    },
    keywords: ['5paisa', 'fivepaisa', 'xstream', 'nse', 'india', 'stocks', 'options'],
  },
  {
    id: 'sahi',
    name: 'Sahi',
    shortName: 'Sahi',
    monogram: 'Sa',
    accentColor: '#06B6D4',
    category: 'indian',
    apiLabel: 'Sahi Trading API',
    subtitle: 'NSE Equities · Scalping · Live Quotes & Order Execution',
    actionHint: 'Connect Sahi API',
    cloudIndianBrokerId: 'sahi',
    portalUrl: 'https://sahi.com',
    portalLabel: 'Open Sahi Portal',
    permissionNote:
      'Your Sahi API token is verified live and encrypted with per-user AES-256-GCM for personal NSE quotes and Sahi live order execution.',
    whereToFindKeySteps: [
      'Sign in to your Sahi account portal (sahi.com) and open API / Developer settings.',
      'Copy your Sahi Client ID and generate an API Access Token.',
      'Paste your Client ID and Access Token below to link your vault.',
    ],
    termsAndFees: {
      brokerageSummary: 'Flat ₹10–₹20/order per active Sahi brokerage tariff.',
      segments: 'NSE Cash, NSE F&O',
      sessionPolicy: 'Daily session token renewal per SEBI regulation.',
      apiCost: 'Per Sahi API access plan.',
      riskNotice:
        'Supports live personal NSE quotes and Sahi live order execution (Place / Modify / Cancel / Positions). Orders placed in Live mode execute directly in your Sahi account.',
    },
    keywords: ['sahi', 'sai', 'nse', 'india', 'scalping', 'stocks', 'options'],
  },

  // ---------------------------------------------------------------------------
  // CRYPTO BROKERS & EXCHANGES (2)
  // ---------------------------------------------------------------------------
  {
    id: 'coindcx',
    name: 'CoinDCX',
    shortName: 'CoinDCX',
    monogram: 'CX',
    accentColor: '#A78BFA',
    category: 'crypto',
    apiLabel: 'Spot & Futures API',
    subtitle: 'Indian Crypto · INR & USDT Spot / Perpetual Futures',
    actionHint: 'Connect CoinDCX API',
    desktopLiveBrokerId: 'COINDCX',
    supportsMobileCoinDcxLive: true,
    portalUrl: 'https://coindcx.com/api-dashboard',
    portalLabel: 'Open CoinDCX API Dashboard',
    permissionNote:
      'Create a Trade-only API key on CoinDCX with Withdrawal permissions strictly DISABLED. Keys are encrypted before storage (DPAPI on Desktop, AES-256-GCM + Biometric/Risk Caps on Mobile/Web).',
    whereToFindKeySteps: [
      'Sign in at coindcx.com/api-dashboard and click Create New API Key.',
      'Enable Read + Trade permissions and keep Withdrawals strictly OFF.',
      'Copy the API Key and API Secret, paste them below, and verify live balance.',
    ],
    termsAndFees: {
      brokerageSummary: 'Spot: ~0.2%–0.5% (+ 1% TDS on INR sells) · Futures: Maker 0.02% / Taker 0.05% + GST.',
      segments: 'Crypto Spot (INR / USDT) · USDT & INR-Margined Perpetual Futures (up to 100x on Mobile/Web)',
      sessionPolicy: 'HMAC-SHA256 API keys remain active until revoked on CoinDCX or wiped from Insiderview.',
      apiCost: 'Free CoinDCX API keys for KYC-verified users.',
      riskNotice:
        'Crypto trading and leveraged perpetual futures carry high risk of total capital loss. Use pre-trade risk caps and kill-switch protection.',
    },
    keywords: ['coindcx', 'crypto', 'btc', 'eth', 'usdt', 'inr', 'futures', 'spot', 'bitcoin'],
  },
  {
    id: 'delta',
    name: 'Delta Exchange',
    shortName: 'Delta Exchange',
    monogram: 'De',
    accentColor: '#14B8A6',
    category: 'crypto',
    apiLabel: 'Delta India v2 API',
    subtitle: 'Crypto Futures · BTC / ETH Options · FIU-Registered',
    actionHint: 'Connect Delta API',
    portalUrl: 'https://www.delta.exchange/app/account/manageapikeys',
    portalLabel: 'Open Delta Exchange API Keys',
    permissionNote:
      'Create a Trade-only Delta Exchange v2 API key (Withdrawals disabled). Keys are verified live and encrypted with per-user AES-256-GCM before storage.',
    whereToFindKeySteps: [
      'Log in to Delta Exchange India (india.delta.exchange) and open Account -> API Management.',
      'Create a new API Key with Read + Trading enabled (keep Withdrawals OFF).',
      'Copy API Key & API Secret, select India (or Global), and click Connect Delta Exchange.',
    ],
    termsAndFees: {
      brokerageSummary: 'Futures: Maker 0.02% / Taker 0.05% · Options: 0.015% (capped per Delta tariff).',
      segments: 'Crypto Perpetual Futures & Daily/Weekly BTC/ETH Options (INR / USD settled)',
      sessionPolicy: 'HMAC-SHA256 signed requests via Cloudflare Worker encrypted vault; revoke anytime.',
      apiCost: 'Free Delta Exchange v2 REST & WebSocket API.',
      riskNotice:
        'Crypto perpetual futures and options carry high leverage risk of capital loss. Arm orders carefully and use SL/TP brackets.',
    },
    keywords: ['delta', 'delta exchange', 'crypto', 'btc', 'eth', 'options', 'futures'],
  },

  // ---------------------------------------------------------------------------
  // FOREX & CFDS (1)
  // ---------------------------------------------------------------------------
  {
    id: 'mt5',
    name: 'MetaTrader 5',
    shortName: 'MT5',
    monogram: 'M5',
    accentColor: '#3B82F6',
    category: 'forex',
    apiLabel: 'MT5 · Exness Bridge',
    subtitle: 'Forex · Gold (XAUUSD) · Crude Oil · Global CFDs',
    actionHint: 'Connect MT5 account',
    desktopLiveBrokerId: 'EXNESS',
    portalUrl: 'https://www.metatrader5.com/',
    portalLabel: 'Open MetaTrader 5 / Broker Docs',
    permissionNote:
      'Connect your MT5 / Exness trading account ID and local or HTTPS Execution Bridge. Credentials are encrypted with Windows DPAPI and isolated from Chart Data feeds.',
    whereToFindKeySteps: [
      'Open your MT5 terminal (e.g. Exness MT5) and note your Account Login ID and Trade Server (e.g. Exness-MT5Real7).',
      'Optional for live order execution: run your local MT5 EA Bridge on http://127.0.0.1:<port> or an HTTPS bridge endpoint.',
      'Enter Account ID & Server below (open Advanced for Bridge URL / API Key) and click Connect.',
    ],
    termsAndFees: {
      brokerageSummary: 'Raw Spread / Standard / Zero account spreads & commissions per your MT5 broker (e.g. Exness).',
      segments: 'Forex Majors/Minors, Metals (XAUUSD, XAGUSD), Indices, Energy CFDs',
      sessionPolicy: 'Encrypted locally with Windows DPAPI; local 127.0.0.1 or HTTPS-only execution bridges allowed.',
      apiCost: 'No extra Insiderview fee; standard broker spreads/commissions apply.',
      riskNotice:
        'Leveraged Forex & CFD trading involves significant risk of loss. Verify bridge endpoint authenticity before arming live chart orders.',
    },
    keywords: ['mt5', 'metatrader', 'metatrader 5', 'exness', 'forex', 'cfd', 'xauusd', 'gold', 'eurusd', 'usoil'],
  },
];

export const BROKER_CATEGORY_META: ReadonlyArray<{
  id: UnifiedBrokerCategory;
  label: string;
  shortLabel: string;
}> = [
  { id: 'indian', label: 'Indian Brokers', shortLabel: 'Indian' },
  { id: 'crypto', label: 'Crypto', shortLabel: 'Crypto' },
  { id: 'forex', label: 'Forex & CFDs', shortLabel: 'Forex & CFDs' },
];

export function getUnifiedBrokerById(id: UnifiedBrokerId | null | undefined): UnifiedBrokerCatalogItem | null {
  if (!id) return null;
  return UNIFIED_BROKER_CATALOG.find((b) => b.id === id) ?? null;
}

export function mapDesktopLiveIdToUnified(liveId: LiveBrokerId): UnifiedBrokerId {
  if (liveId === 'FYERS') return 'fyers';
  if (liveId === 'COINDCX') return 'coindcx';
  return 'mt5';
}

export function mapCloudIndianIdToUnified(indianId: IndianBrokerId): UnifiedBrokerId {
  return indianId;
}

export interface BuiltInMarketDataFeed {
  id: 'insiderview_cloud_nse' | 'binance_l2' | 'exness_forex';
  name: string;
  markets: string;
  capability: string;
  accentColor: string;
}

export const BUILT_IN_DATA_FEEDS: readonly BuiltInMarketDataFeed[] = [
  {
    id: 'insiderview_cloud_nse',
    name: 'Insiderview Cloud NSE Feed',
    markets: 'NIFTY · BANKNIFTY · NSE Cash & Options',
    capability: 'Built-in Default · Override anytime with your personal broker below',
    accentColor: '#38BDF8',
  },
  {
    id: 'binance_l2',
    name: 'Binance Spot & USD-M Futures',
    markets: 'BTCUSDT · ETHUSDT · All Crypto Pairs',
    capability: 'Real-Time Trades · Footprint · L2 1000-Level Order Book',
    accentColor: '#F59E0B',
  },
  {
    id: 'exness_forex',
    name: 'Exness / Dukascopy Institutional Feed',
    markets: 'XAUUSD · EURUSD · USOIL · Global Indices',
    capability: '24/5 Low-Latency Forex & Commodity Ticks (Zero Setup)',
    accentColor: '#36D6B8',
  },
];

export function getBrokerStatusBadge(
  broker: UnifiedBrokerCatalogItem,
  platform: UnifiedBrokerPlatform,
  opts?: { allowCoinDcxRealTrading?: boolean },
): UnifiedBrokerBadge {
  const allowCoinDcxLive = opts?.allowCoinDcxRealTrading ?? true;

  if (broker.cloudIndianBrokerId) {
    // All 10 Indian brokers support full LIVE Order Execution + Personal Market Data on Desktop,
    // Web, and Direct Mobile APK; Google Play build (allowCoinDcxRealTrading=false) stays DATA-only.
    if (platform === 'mobile' && !allowCoinDcxLive) return 'DATA';
    return 'LIVE';
  }
  if (broker.id === 'coindcx' || broker.id === 'delta') {
    if (platform === 'mobile' && !allowCoinDcxLive) return 'SOON';
    return 'LIVE';
  }
  if (broker.id === 'mt5') {
    return platform === 'desktop' ? 'LIVE' : 'SOON';
  }
  return 'SOON';
}

export function inferActiveSymbolBrokerCategory(
  symbol?: string | null,
  provider?: string | null,
): UnifiedBrokerCategory | null {
  const p = String(provider || '').toUpperCase();
  const s = String(symbol || '').toUpperCase();
  if (p.includes('FYERS') || p.includes('NSE') || p.includes('MCX') || p.includes('BSE')) {
    return 'indian';
  }
  if (p.includes('BINANCE') || p.includes('COINDCX') || p.includes('CRYPTO')) {
    return 'crypto';
  }
  if (p.includes('EXNESS') || p.includes('DUKASCOPY') || p.includes('FOREX') || p.includes('MT5')) {
    return 'forex';
  }
  if (/(NIFTY|BANKNIFTY|FINNIFTY|SENSEX|MIDCPNIFTY|RELIANCE|TCS|INFY|HDFCBANK|SBIN|ICICIBANK|-EQ$|CE$|PE$)/.test(s)) {
    return 'indian';
  }
  if (/(USDT|USDC|BTC|ETH|SOL|XRP|DOGE|BNB|ADA|AVAX|PEPE|B-)/.test(s)) {
    return 'crypto';
  }
  if (/(XAUUSD|XAGUSD|USOIL|UKOIL|EURUSD|GBPUSD|USDJPY|AUDUSD|USDCAD|USDCHF|NZDUSD|US30|NAS100|SPX500)/.test(s)) {
    return 'forex';
  }
  return null;
}

export function filterUnifiedBrokers(params: {
  query?: string;
  filter?: UnifiedBrokerFilter;
  activeSymbol?: string | null;
  activeProvider?: string | null;
}): UnifiedBrokerCatalogItem[] {
  const q = String(params.query || '').trim().toLowerCase();
  const filter = params.filter || 'all';
  const symbolCategory = inferActiveSymbolBrokerCategory(params.activeSymbol, params.activeProvider);

  return UNIFIED_BROKER_CATALOG.filter((broker) => {
    if (filter === 'indian' && broker.category !== 'indian') return false;
    if (filter === 'crypto' && broker.category !== 'crypto') return false;
    if (filter === 'forex' && broker.category !== 'forex') return false;
    if (filter === 'for_symbol' && symbolCategory && broker.category !== symbolCategory) return false;

    if (!q) return true;
    const hay = [
      broker.name,
      broker.shortName,
      broker.apiLabel,
      broker.subtitle,
      broker.category,
      ...broker.keywords,
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });
}

const BROKER_REQUEST_STORAGE_KEY = 'insiderview_requested_brokers_v1';

export function loadRequestedBrokers(): string[] {
  try {
    if (typeof window === 'undefined') return [];
    const raw = window.localStorage.getItem(BROKER_REQUEST_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string').slice(0, 50) : [];
  } catch {
    return [];
  }
}

export function saveRequestedBroker(brokerNameOrId: string): string[] {
  const clean = brokerNameOrId.trim().slice(0, 60);
  if (!clean) return loadRequestedBrokers();
  const existing = loadRequestedBrokers();
  const next = existing.includes(clean) ? existing : [...existing, clean].slice(-50);
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(BROKER_REQUEST_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Non-fatal storage error
  }
  return next;
}

/**
 * Official HTTPS developer/portal hosts used by the Unified Broker Hub.
 * Kept aligned with `electron/security.ts` ALLOWED_EXTERNAL_POPUP_HOSTS.
 */
export const BROKER_PORTAL_ALLOWED_HOSTS: readonly string[] = [
  'myapi.fyers.in',
  'api-t1.fyers.in',
  'web.dhan.co',
  'developers.kite.trade',
  'kite.zerodha.com',
  'account.upstox.com',
  'api.upstox.com',
  'smartapi.angelbroking.com',
  'invest.motilaloswal.com',
  'groww.in',
  'developers.stocknote.com',
  'www.5paisa.com',
  'dev-openapi.5paisa.com',
  'sahi.com',
  'coindcx.com',
  'www.delta.exchange',
  'india.delta.exchange',
  'www.metatrader5.com',
  'www.exness.com',
];
