import type { CanonicalCandle } from '../types/market';

/**
 * Returns true when a candle source represents a quote-only or locally tick/trade-formed live bar
 * that lacks authoritative interval Open before stream subscription started.
 *
 * Native exchange kline streams (e.g., `BINANCE_SPOT_WS`), REST histories, and local historical
 * aggregations carry authoritative interval OHLCV and return false.
 */
export function isQuoteOrLiveCandleSource(source?: string | null): boolean {
  const upper = (source || '').trim().toUpperCase();
  if (!upper) return false;
  if (upper.includes('LIVE_QUOTES') || upper.includes('LIVE_WS') || upper.includes('PARTIAL_RECONNECT_GAP')) {
    return true;
  }
  if (
    upper === 'FYERS_WS' ||
    upper.startsWith('FYERS_WS_') ||
    upper === 'BINANCE_WS' ||
    upper === 'COINDCX_WS' ||
    upper === 'DUKASCOPY_ECN' ||
    upper === 'WS'
  ) {
    return true;
  }
  if (upper.endsWith('_LIVE') || upper.includes('_LIVE_')) {
    return true;
  }
  return false;
}

/**
 * Deterministically merges an incoming candle update with an existing candle for the same bucket.
 *
 * Guarantees:
 * - Completed historical candles are never downgraded or overwritten by incomplete/quote-only updates.
 * - Established historical `open`, `high`, and `low` are preserved when live quote updates arrive.
 * - Authoritative historical REST/aggregated bars arriving after a quote-only bar restore true session open & range.
 */
export function mergeCandlePreservingRange(
  prev: CanonicalCandle | undefined | null,
  incoming: CanonicalCandle,
): CanonicalCandle {
  if (!prev) {
    return incoming;
  }

  // Never overwrite or downgrade a finalized candle with an incomplete update.
  if (prev.isComplete && !incoming.isComplete) {
    return prev;
  }

  // Legacy protection: do not overwrite complete full-volume candle with degraded partial volume.
  if (prev.isComplete && !prev.hasIncompleteVolume && incoming.hasIncompleteVolume) {
    return prev;
  }

  const prevIsLive = isQuoteOrLiveCandleSource(prev.source);
  const incIsLive = isQuoteOrLiveCandleSource(incoming.source);

  // Preserve an incomplete historical/REST bar's authoritative open while a live
  // or still-incomplete update ticks inside the active window; closing bars
  // (`incoming.isComplete === true`) fall through so they can promote finality.
  if (!prevIsLive && !incoming.isComplete) {
    const mergedVol =
      incoming.volume && incoming.volume > 0 ? incoming.volume : prev.volume;
    const mergedOpen = prev.open;
    const mergedClose = incoming.close;
    return {
      ...prev,
      ...incoming,
      open: mergedOpen,
      high: Math.max(mergedOpen, prev.high, incoming.high, mergedClose),
      low: Math.min(mergedOpen, prev.low, incoming.low, mergedClose),
      close: mergedClose,
      volume: mergedVol,
      buyVolume:
        typeof incoming.buyVolume === 'number' && incoming.buyVolume > 0
          ? incoming.buyVolume
          : prev.buyVolume,
      sellVolume:
        typeof incoming.sellVolume === 'number' && incoming.sellVolume > 0
          ? incoming.sellVolume
          : prev.sellVolume,
      tradeCount:
        typeof incoming.tradeCount === 'number' && incoming.tradeCount > 0
          ? incoming.tradeCount
          : prev.tradeCount,
      isComplete: prev.isComplete,
      source: prev.source,
    };
  }

  if (prevIsLive && !incIsLive) {
    const mergedVol =
      incoming.volume && incoming.volume > 0 ? incoming.volume : prev.volume;
    const mergedOpen = incoming.open;
    const mergedClose = incoming.close;
    // Authoritative finalized exchange/historical candle cleanly overwrites temporary
    // live-quote OHLC so a transient live bad-tick spike wick NEVER locks in permanently!
    const authoritativeFinalReplace = Boolean(incoming.isComplete);
    return {
      ...prev,
      ...incoming,
      open: mergedOpen,
      high: authoritativeFinalReplace
        ? Math.max(mergedOpen, incoming.high, incoming.low, mergedClose)
        : Math.max(mergedOpen, prev.high, incoming.high, mergedClose),
      low: authoritativeFinalReplace
        ? Math.min(mergedOpen, incoming.high, incoming.low, mergedClose)
        : Math.min(mergedOpen, prev.low, incoming.low, mergedClose),
      close: mergedClose,
      volume: mergedVol,
      isComplete: Boolean(prev.isComplete || incoming.isComplete),
      hasIncompleteVolume: incoming.hasIncompleteVolume ?? (incoming.isComplete ? false : prev.hasIncompleteVolume),
      source: incoming.source,
    };
  }

  // Same-tier update or closing promotion: when an authoritative finalized bar promotes
  // an incomplete forming candle, trust its official OHLC cleanly instead of locking in
  // transient forming-state bad wicks.
  const authoritativeClosePromotion = Boolean(incoming.isComplete) && !prev.isComplete && !incIsLive;
  const keepIncomingOpen = Boolean(incoming.isComplete) && (!incIsLive || prevIsLive);
  const mergedOpen = keepIncomingOpen ? incoming.open : prev.open;
  const mergedClose = incoming.close;
  return {
    ...prev,
    ...incoming,
    open: mergedOpen,
    high: authoritativeClosePromotion
      ? Math.max(mergedOpen, incoming.high, incoming.low, mergedClose)
      : Math.max(mergedOpen, prev.high, incoming.high, mergedClose),
    low: authoritativeClosePromotion
      ? Math.min(mergedOpen, incoming.high, incoming.low, mergedClose)
      : Math.min(mergedOpen, prev.low, incoming.low, mergedClose),
    close: mergedClose,
    volume: authoritativeClosePromotion && incoming.volume > 0
      ? incoming.volume
      : Math.max(prev.volume || 0, incoming.volume || 0),
    buyVolume: Math.max(prev.buyVolume || 0, incoming.buyVolume || 0) || prev.buyVolume || incoming.buyVolume,
    sellVolume: Math.max(prev.sellVolume || 0, incoming.sellVolume || 0) || prev.sellVolume || incoming.sellVolume,
    tradeCount: Math.max(prev.tradeCount || 0, incoming.tradeCount || 0) || prev.tradeCount || incoming.tradeCount,
    isComplete: Boolean(prev.isComplete || incoming.isComplete),
    hasIncompleteVolume: incoming.hasIncompleteVolume ?? (incoming.isComplete ? false : prev.hasIncompleteVolume),
    source: incoming.source || prev.source,
  };
}
