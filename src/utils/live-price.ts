import type {
  CanonicalCandle,
  ExchangeFilter,
  Instrument,
  InstrumentTickerSnapshot,
} from '../types/market';
import {
  calculateExecutionPrice,
  type ExchangeSpecification,
} from '../services/trading/ExchangeSpecEngine';

function normalizeSymbolToken(value?: string | null): string {
  const upper = (value || '').trim().toUpperCase();
  if (!upper) return '';
  return upper
    .replace(
      /^(?:BINANCE|COINDCX|EXNESS_API|EXNESS|DERIBIT|DELTA|DELTA_INDIA|FYERS|NSE|BSE|MCX|OPTION):(?:(?:SPOT|FUTURES|OPTIONS|FOREX|INDEX|STOCK):)?/i,
      '',
    )
    .replace(/^(?:NSE|BSE|MCX):/i, '')
    .replace(/[-_/]/g, '');
}

function extractProviderTag(value?: string | null): string {
  const upper = (value || '').trim().toUpperCase();
  if (!upper.includes(':')) return '';
  const head = upper.split(':')[0] || '';
  if (head === 'EXNESS_API') return 'EXNESS';
  return head;
}

function extractProductTag(value?: string | null): string {
  const upper = (value || '').trim().toUpperCase();
  if (!upper.includes(':')) return '';
  const parts = upper.split(':');
  return parts.length >= 3 ? (parts[1] || '') : '';
}

function symbolsMatchWithinContext(symA: string, symB: string, providerHint?: string): boolean {
  if (!symA || !symB) return false;
  if (symA === symB) return true;
  if (providerHint === 'BINANCE') {
    return (
      (symA.endsWith('USD') && !symA.endsWith('USDT') && `${symA}T` === symB) ||
      (symB.endsWith('USD') && !symB.endsWith('USDT') && symA === `${symB}T`)
    );
  }
  return false;
}

function isSameProviderAndProduct(idA: string, idB: string): boolean {
  const provA = extractProviderTag(idA);
  const provB = extractProviderTag(idB);
  if (provA && provB && provA !== provB) return false;
  const prodA = extractProductTag(idA);
  const prodB = extractProductTag(idB);
  if (prodA && prodB && prodA !== prodB) return false;
  return true;
}

/**
 * Resolves the active Instrument prioritizing exact instrumentId over symbol fallback
 * so multi-exchange duplicate symbols (e.g. BINANCE:SPOT:BTCUSD vs EXNESS_API:FOREX:BTCUSD)
 * never pick the wrong exchange specification.
 */
export function resolveActiveInstrument(
  instruments: readonly Instrument[],
  selectedInstrumentId?: string | null,
  selectedSymbol?: string | null,
  selectedExchange?: ExchangeFilter,
): Instrument | undefined {
  const targetId = (selectedInstrumentId || '').trim().toUpperCase();
  const targetSym = (selectedSymbol || '').trim().toUpperCase();
  if (!targetId && !targetSym) return undefined;

  if (targetId) {
    const exactIdMatch = instruments.find(
      (i) => (i.id || '').trim().toUpperCase() === targetId,
    );
    if (exactIdMatch) return exactIdMatch;
  }

  const targetProvider = extractProviderTag(targetId);
  if (targetProvider) {
    const targetProd = extractProductTag(targetId);
    const sameProvMatch = instruments.find((i) => {
      const iProv = (i.dataProvider || extractProviderTag(i.id) || '').trim().toUpperCase();
      const normIProv = iProv === 'EXNESS_API' ? 'EXNESS' : iProv;
      if (normIProv !== targetProvider) return false;
      if (targetProd && i.productType && i.productType.toUpperCase() !== targetProd) {
        return false;
      }
      return (i.symbol || '').trim().toUpperCase() === targetSym;
    });
    if (sameProvMatch) return sameProvMatch;
  }

  if (selectedExchange && selectedExchange !== 'ALL') {
    const exFiltered = instruments.filter((i) => {
      const prov = (i.dataProvider || '').toUpperCase();
      if (selectedExchange === 'EXNESS_API') {
        return prov === 'EXNESS_API' || prov === 'EXNESS';
      }
      return prov === selectedExchange;
    });
    const exMatch = exFiltered.find(
      (i) => (i.symbol || '').trim().toUpperCase() === targetSym,
    );
    if (exMatch) return exMatch;
  }

  if (!targetSym) return undefined;
  return instruments.find((i) => (i.symbol || '').trim().toUpperCase() === targetSym);
}

/**
 * Checks whether a candle update belongs to the currently active chart instrument/symbol.
 */
export function isCandleMatchingChart(
  candle: CanonicalCandle | null | undefined,
  selectedInstrumentId?: string | null,
  selectedSymbol?: string | null,
  resolvedInstrumentId?: string | null,
): candle is CanonicalCandle {
  if (!candle || typeof candle.close !== 'number' || !Number.isFinite(candle.close) || candle.close <= 0) {
    return false;
  }
  const candleInstId = (candle.instrumentId || '').trim().toUpperCase();
  const selId = (selectedInstrumentId || '').trim().toUpperCase();
  const resId = (resolvedInstrumentId || '').trim().toUpperCase();
  const candleSym = (candle.symbol || '').trim().toUpperCase();
  const selSym = (selectedSymbol || '').trim().toUpperCase();

  if (candleInstId) {
    if ((selId && candleInstId === selId) || (resId && candleInstId === resId)) {
      return true;
    }
    const refId = resId || selId;
    if (refId && !isSameProviderAndProduct(candleInstId, refId)) {
      return false;
    }
    const normCandle = normalizeSymbolToken(candleInstId);
    const normRef = normalizeSymbolToken(refId || selSym);
    const provHint = extractProviderTag(candleInstId) || extractProviderTag(refId);
    return symbolsMatchWithinContext(normCandle, normRef, provHint);
  }

  if (!candleSym || !selSym) return true;
  const provHint = extractProviderTag(resId || selId);
  return symbolsMatchWithinContext(
    normalizeSymbolToken(candleSym),
    normalizeSymbolToken(selSym),
    provHint,
  );
}

/**
 * Finds the best matching InstrumentTickerSnapshot across exact, case-insensitive,
 * and normalized same-provider aliases (e.g. BTCUSD <-> BTCUSDT on Binance Spot).
 */
export function findBestTickerSnapshot(
  tickerSnapshots: Record<string, InstrumentTickerSnapshot>,
  selectedInstrumentId?: string | null,
  selectedSymbol?: string | null,
  resolvedInstrumentId?: string | null,
): InstrumentTickerSnapshot | undefined {
  const candidates = [
    selectedInstrumentId,
    resolvedInstrumentId,
    selectedSymbol,
    selectedSymbol ? `OPTION:${selectedSymbol}` : '',
    selectedSymbol ? `COINDCX:OPTIONS:${selectedSymbol}` : '',
    selectedInstrumentId?.trim().toUpperCase(),
    resolvedInstrumentId?.trim().toUpperCase(),
    selectedSymbol?.trim().toUpperCase(),
    selectedSymbol ? `OPTION:${selectedSymbol.trim().toUpperCase()}` : '',
    selectedSymbol ? `COINDCX:OPTIONS:${selectedSymbol.trim().toUpperCase()}` : '',
  ];

  for (const key of candidates) {
    if (key && tickerSnapshots[key]) {
      return tickerSnapshots[key];
    }
  }

  const refId = (resolvedInstrumentId || selectedInstrumentId || '').trim().toUpperCase();
  const selId = (selectedInstrumentId || '').trim().toUpperCase();
  const selSymUpper = (selectedSymbol || '').trim().toUpperCase();
  const entries = Object.entries(tickerSnapshots);

  for (const [k, snap] of entries) {
    const ku = k.trim().toUpperCase();
    if ((selId && ku === selId) || (refId && ku === refId)) {
      return snap;
    }
  }

  const normRef = normalizeSymbolToken(refId || selSymUpper);
  const provHint = extractProviderTag(refId || selId);
  if (refId) {
    for (const [k, snap] of entries) {
      const ku = k.trim().toUpperCase();
      if (!ku.includes(':')) continue;
      if (!isSameProviderAndProduct(ku, refId)) continue;
      if (symbolsMatchWithinContext(normalizeSymbolToken(ku), normRef, provHint)) {
        return snap;
      }
    }
  }

  if (selSymUpper) {
    for (const [k, snap] of entries) {
      const ku = k.trim().toUpperCase();
      if (ku.includes(':')) continue;
      if (symbolsMatchWithinContext(normalizeSymbolToken(ku), normalizeSymbolToken(selSymUpper), provHint)) {
        return snap;
      }
    }
  }

  return undefined;
}

/**
 * Resolves real-time execution base, SELL (bid), and BUY (ask) prices for the active chart,
 * preferring live quote L1 bid/ask and fresh live candle ticks while keeping Replay mode exact.
 */
export function resolveRealtimeExecutionPrices(params: {
  isReplayActive: boolean;
  spec: ExchangeSpecification;
  currentSnap?: InstrumentTickerSnapshot;
  candles: readonly CanonicalCandle[];
  latestLiveCandle?: CanonicalCandle | null;
  selectedInstrumentId?: string | null;
  selectedSymbol?: string | null;
  resolvedInstrumentId?: string | null;
}): {
  basePrice: number;
  bidPrice: number;
  askPrice: number;
  spreadDiff: number;
} {
  const {
    isReplayActive,
    spec,
    currentSnap,
    candles,
    latestLiveCandle,
    selectedInstrumentId,
    selectedSymbol,
    resolvedInstrumentId,
  } = params;

  const lastHistCandle = candles.length > 0 ? candles[candles.length - 1] : null;
  if (isReplayActive) {
    const basePrice = lastHistCandle?.close ?? 50000;
    const bidPrice = calculateExecutionPrice(basePrice, 'SELL', spec);
    const askPrice = calculateExecutionPrice(basePrice, 'BUY', spec);
    return {
      basePrice,
      bidPrice,
      askPrice,
      spreadDiff: Math.abs(askPrice - bidPrice),
    };
  }

  const matchingLive = isCandleMatchingChart(
    latestLiveCandle,
    selectedInstrumentId,
    selectedSymbol,
    resolvedInstrumentId,
  )
    ? latestLiveCandle
    : null;

  const snapLastValid =
    currentSnap && typeof currentSnap.lastPrice === 'number' && Number.isFinite(currentSnap.lastPrice) && currentSnap.lastPrice > 0
      ? currentSnap.lastPrice
      : undefined;
  const snapBid =
    currentSnap && typeof currentSnap.bidPrice === 'number' && Number.isFinite(currentSnap.bidPrice) && currentSnap.bidPrice > 0
      ? currentSnap.bidPrice
      : undefined;
  const snapAsk =
    currentSnap && typeof currentSnap.askPrice === 'number' && Number.isFinite(currentSnap.askPrice) && currentSnap.askPrice > 0
      ? currentSnap.askPrice
      : undefined;
  const hasLiveL1Quote = snapBid !== undefined && snapAsk !== undefined && snapAsk > snapBid;

  let preferLiveCandle = false;
  if (matchingLive) {
    const liveIngestedMs = matchingLive.ingestedAt ? Date.parse(matchingLive.ingestedAt) : NaN;
    if (snapLastValid === undefined) {
      preferLiveCandle = true;
    } else if (Number.isFinite(liveIngestedMs) && liveIngestedMs > (currentSnap?.updatedAtMs ?? 0)) {
      preferLiveCandle = true;
    } else if (
      !hasLiveL1Quote &&
      lastHistCandle &&
      matchingLive.openTimeMs >= lastHistCandle.openTimeMs &&
      matchingLive.close !== lastHistCandle.close &&
      snapLastValid === lastHistCandle.close
    ) {
      preferLiveCandle = true;
    }
  }

  if (hasLiveL1Quote && !preferLiveCandle) {
    const bidPrice = snapBid!;
    const askPrice = snapAsk!;
    return {
      basePrice: (bidPrice + askPrice) / 2,
      bidPrice,
      askPrice,
      spreadDiff: Math.abs(askPrice - bidPrice),
    };
  }

  const basePrice = preferLiveCandle
    ? matchingLive!.close
    : (snapLastValid ?? matchingLive?.close ?? lastHistCandle?.close ?? 50000);

  const bidPrice = calculateExecutionPrice(basePrice, 'SELL', spec);
  const askPrice = calculateExecutionPrice(basePrice, 'BUY', spec);
  return {
    basePrice,
    bidPrice,
    askPrice,
    spreadDiff: Math.abs(askPrice - bidPrice),
  };
}

/**
 * Builds an updated InstrumentTickerSnapshot from a live L1 quote update payload
 * (e.g. Exness bid/ask quote ticks) while preserving refOpen change calculations.
 */
export function buildQuoteTickerSnapshot(
  payload: Record<string, unknown>,
  prevSnap?: InstrumentTickerSnapshot,
): InstrumentTickerSnapshot | null {
  const instId = String(payload.instrumentId || '').trim();
  const bid = Number(payload.bid);
  const ask = Number(payload.ask);
  const rawMid = Number(payload.mid);
  const hasBidAsk = Number.isFinite(bid) && bid > 0 && Number.isFinite(ask) && ask > bid;
  const midPrice =
    Number.isFinite(rawMid) && rawMid > 0
      ? rawMid
      : hasBidAsk
        ? (bid + ask) / 2
        : NaN;
  if (!instId || !Number.isFinite(midPrice) || midPrice <= 0) {
    return null;
  }
  const refOpen =
    prevSnap &&
    Number.isFinite(prevSnap.lastPrice) &&
    typeof prevSnap.changeAbs === 'number' &&
    Number.isFinite(prevSnap.changeAbs)
      ? prevSnap.lastPrice - prevSnap.changeAbs
      : midPrice;
  const changeAbs = midPrice - refOpen;
  const changePercent = refOpen > 0 ? (changeAbs / refOpen) * 100 : 0;
  return {
    instrumentId: instId,
    lastPrice: midPrice,
    ...(hasBidAsk ? { bidPrice: bid, askPrice: ask } : {}),
    changeAbs,
    changePercent,
    volume: prevSnap?.volume ?? 0,
    isPartial: false,
    updatedAtMs: Number(payload.timestampMs || Date.now()),
  };
}

