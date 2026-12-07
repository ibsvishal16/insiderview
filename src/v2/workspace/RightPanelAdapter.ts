/**
 * Asset-Class Dynamic Right-Panel Adapter:
 * - FOREX (e.g., EXNESS:CADJPY): renders Broker Liquidity / Spread Heatmap & Tick Velocity
 *   instead of synthetic L2 exchange order book depth.
 * - CRYPTO / EQUITY (e.g., BINANCE:BTCUSDT, FYERS:RELIANCE): renders L2 Order Book (Book) + Time and Sales.
 */

import {
  AssetClass,
  InstrumentMetadata,
  RightPanelViewModel,
} from '../types/workspace';

const CRYPTO_EXCHANGES = new Set(['BINANCE', 'DERIBIT', 'COINBASE', 'KRAKEN', 'BYBIT', 'OKX']);
const FOREX_EXCHANGES = new Set(['EXNESS', 'OANDA', 'FXCM', 'PEPPERSTONE', 'ICMARKETS']);
const EQUITY_EXCHANGES = new Set(['FYERS', 'NSE', 'BSE', 'NASDAQ', 'NYSE', 'ARCA', 'ZERODHA', 'IBKR']);
const KNOWN_QUOTES = ['USDT', 'USDC', 'USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'CAD', 'NZD', 'INR', 'BTC', 'ETH'];

export function inferInstrumentAssetClass(instrumentId: string): AssetClass {
  const clean = instrumentId.trim().toUpperCase();
  const [exchange = '', symbol = ''] = clean.split(':', 2);
  if (
    CRYPTO_EXCHANGES.has(exchange) ||
    symbol.endsWith('USDT') ||
    symbol.endsWith('USDC') ||
    symbol.endsWith('PERP') ||
    symbol.endsWith('-PERPETUAL')
  ) {
    return 'CRYPTO';
  }
  if (
    FOREX_EXCHANGES.has(exchange) ||
    (symbol.length === 6 &&
      /^[A-Z]+$/.test(symbol) &&
      KNOWN_QUOTES.includes(symbol.slice(0, 3)) &&
      KNOWN_QUOTES.includes(symbol.slice(3)))
  ) {
    return 'FOREX';
  }
  if (EQUITY_EXCHANGES.has(exchange)) {
    return 'EQUITY';
  }
  return 'EQUITY';
}

export function buildFallbackMetadata(instrumentId: string): InstrumentMetadata {
  const clean = instrumentId.trim().toUpperCase();
  const [exchange = 'UNKNOWN', symbol = clean] = clean.split(':', 2);
  const assetClass = inferInstrumentAssetClass(clean);

  let baseCcy = symbol;
  let quoteCcy = 'USD';
  for (const q of KNOWN_QUOTES) {
    if (symbol.endsWith(q) && symbol.length > q.length) {
      baseCcy = symbol.slice(0, -q.length);
      quoteCcy = q;
      break;
    }
  }

  if (assetClass === 'FOREX') {
    const pipSize = symbol.endsWith('JPY') ? 0.01 : 0.0001;
    return {
      canonical_instrument_id: clean,
      asset_class: 'FOREX',
      exchange,
      symbol,
      display_name: `${baseCcy}/${quoteCcy} (${exchange})`,
      base_currency: baseCcy,
      quote_currency: quoteCcy,
      contract_size: 100_000,
      tick_size: pipSize * 0.1,
      pip_size: pipSize,
      price_precision: symbol.endsWith('JPY') ? 3 : 5,
      right_panel_mode: 'FOREX_LIQUIDITY',
      supports_l2_order_book: false,
      supports_time_and_sales: false,
      supports_spread_heatmap: true,
      supports_tick_velocity: true,
    };
  }

  if (assetClass === 'CRYPTO') {
    const precision = quoteCcy === 'USD' || quoteCcy === 'USDT' || quoteCcy === 'USDC' ? 2 : 6;
    return {
      canonical_instrument_id: clean,
      asset_class: 'CRYPTO',
      exchange,
      symbol,
      display_name: `${baseCcy}/${quoteCcy} (${exchange})`,
      base_currency: baseCcy,
      quote_currency: quoteCcy,
      contract_size: 1,
      tick_size: 10 ** -precision,
      pip_size: 10 ** -precision,
      price_precision: precision,
      right_panel_mode: 'EXCHANGE_DEPTH',
      supports_l2_order_book: true,
      supports_time_and_sales: true,
      supports_spread_heatmap: false,
      supports_tick_velocity: false,
    };
  }

  const tickSize = exchange === 'FYERS' ? 0.05 : 0.01;
  return {
    canonical_instrument_id: clean,
    asset_class: 'EQUITY',
    exchange,
    symbol,
    display_name: `${symbol} (${exchange})`,
    base_currency: symbol,
    quote_currency: exchange === 'FYERS' || exchange === 'NSE' || exchange === 'BSE' ? 'INR' : 'USD',
    contract_size: 1,
    tick_size: tickSize,
    pip_size: tickSize,
    price_precision: 2,
    right_panel_mode: 'EXCHANGE_DEPTH',
    supports_l2_order_book: true,
    supports_time_and_sales: true,
    supports_spread_heatmap: false,
    supports_tick_velocity: false,
  };
}

export class RightPanelAdapter {
  private readonly metadataCache = new Map<string, InstrumentMetadata>();

  public registerMetadata(meta: InstrumentMetadata): void {
    this.metadataCache.set(meta.canonical_instrument_id.trim().toUpperCase(), meta);
  }

  public getMetadata(instrumentId: string): InstrumentMetadata {
    const clean = instrumentId.trim().toUpperCase();
    return this.metadataCache.get(clean) ?? buildFallbackMetadata(clean);
  }

  public adaptForInstrument(
    instrumentIdOrMeta: string | InstrumentMetadata,
  ): RightPanelViewModel {
    const meta =
      typeof instrumentIdOrMeta === 'string'
        ? this.getMetadata(instrumentIdOrMeta)
        : instrumentIdOrMeta;

    if (meta.asset_class === 'FOREX') {
      return {
        instrumentId: meta.canonical_instrument_id,
        assetClass: 'FOREX',
        mode: 'FOREX_LIQUIDITY',
        displayName: meta.display_name,
        primaryTitle: 'Broker Liquidity & Spread Monitor',
        tabs: [
          {
            id: 'spread_heatmap',
            label: 'Spread Heatmap',
            kind: 'FOREX_SPREAD_HEATMAP',
          },
          {
            id: 'tick_velocity',
            label: 'Tick Velocity',
            kind: 'FOREX_TICK_VELOCITY',
          },
          {
            id: 'alerts',
            label: 'Price Alerts',
            kind: 'PRICE_ALERTS',
          },
        ],
        defaultActiveTabId: 'spread_heatmap',
        config: {
          mode: 'FOREX_LIQUIDITY',
          pipSize: meta.pip_size,
          contractSize: meta.contract_size,
          quoteCurrency: meta.quote_currency,
          showSpreadHeatmap: true,
          showTickVelocity: true,
          showOrderBook: false,
          showTimeAndSales: false,
        },
        metadata: meta,
      };
    }

    return {
      instrumentId: meta.canonical_instrument_id,
      assetClass: meta.asset_class,
      mode: 'EXCHANGE_DEPTH',
      displayName: meta.display_name,
      primaryTitle:
        meta.asset_class === 'CRYPTO' ? 'Exchange Book & Tape' : 'Market Depth & Time/Sales',
      tabs: [
        {
          id: 'order_book',
          label: 'Book',
          kind: 'L2_ORDER_BOOK',
        },
        {
          id: 'time_and_sales',
          label: 'Time and Sales',
          kind: 'TIME_AND_SALES',
        },
        {
          id: 'alerts',
          label: 'Price Alerts',
          kind: 'PRICE_ALERTS',
        },
      ],
      defaultActiveTabId: 'order_book',
      config: {
        mode: 'EXCHANGE_DEPTH',
        tickSize: meta.tick_size,
        contractSize: meta.contract_size,
        quoteCurrency: meta.quote_currency,
        showOrderBook: true,
        showTimeAndSales: true,
        showSpreadHeatmap: false,
        showTickVelocity: false,
      },
      metadata: meta,
    };
  }
}
