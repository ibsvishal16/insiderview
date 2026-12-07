import type { OptionChainSnapshot, OptionContractQuote } from '../../types/market';
import { resolveOptionLotMeta } from '../../services/trading/ExchangeSpecEngine';

export type StrikePickerBias = 'BULLISH_BUY' | 'BEARISH_BUY' | 'NEUTRAL_SELL';
export type StrikePickerStyle = 'SCALP' | 'SWING' | 'SAFE_ITM' | 'LOTTO';

export interface SmartStrikeCriteria {
  bias: StrikePickerBias;
  style: StrikePickerStyle;
  maxCapitalPerLot?: number | null;
}

export interface RankedSmartStrike {
  rank: number;
  symbol: string;
  strike: number;
  side: 'CALL' | 'PUT';
  moneyness: 'ITM' | 'ATM' | 'OTM';
  ltp: number;
  bid: number;
  ask: number;
  spreadPct: number | null;
  liquidityLabel: 'TIGHT' | 'FAIR' | 'WIDE';
  delta: number;
  theta: number;
  gamma: number;
  iv: number;
  oi: number;
  oiChange: number;
  volume: number;
  lotSize: number;
  capitalPerLot: number;
  score: number;
  tags: string[];
  reason: string;
}

export function defaultLotSizeForUnderlying(underlying: string): number {
  const clean = underlying.trim().toUpperCase();
  if (!clean) return 1;
  return resolveOptionLotMeta({ underlying: clean, provider: 'NSE' }).lotSize;
}

function getTargetDeltaBand(bias: StrikePickerBias, style: StrikePickerStyle): {
  ideal: number;
  min: number;
  max: number;
} {
  if (bias === 'NEUTRAL_SELL') {
    if (style === 'SAFE_ITM') return { ideal: 0.16, min: 0.1, max: 0.24 };
    if (style === 'SCALP') return { ideal: 0.28, min: 0.2, max: 0.38 };
    return { ideal: 0.22, min: 0.14, max: 0.32 };
  }
  switch (style) {
    case 'SCALP':
      return { ideal: 0.56, min: 0.45, max: 0.68 };
    case 'SAFE_ITM':
      return { ideal: 0.72, min: 0.6, max: 0.85 };
    case 'LOTTO':
      return { ideal: 0.24, min: 0.14, max: 0.35 };
    case 'SWING':
    default:
      return { ideal: 0.48, min: 0.36, max: 0.6 };
  }
}

function inferEffectiveAbsDelta(
  contract: OptionContractQuote,
  isAtm: boolean,
  spotPrice: number,
): number {
  if (Number.isFinite(contract.delta) && Math.abs(contract.delta) > 0.005) {
    return Math.min(0.99, Math.abs(contract.delta));
  }
  if (!Number.isFinite(spotPrice) || spotPrice <= 0) {
    return isAtm ? 0.5 : contract.isItm ? 0.65 : 0.35;
  }
  if (isAtm) return 0.5;
  const distPct = ((contract.strike - spotPrice) / spotPrice) * 100;
  const signedMoneyness = contract.side === 'CALL' ? -distPct : distPct;
  const est = 0.5 + signedMoneyness * 0.08;
  return Math.max(0.05, Math.min(0.95, est));
}

/**
 * Rank real option chain contracts for actionable strike selection based on trader bias,
 * Delta sweet spot, Bid-Ask liquidity, OI flow, and Theta decay profile.
 */
export function rankSmartStrikes(
  chain: OptionChainSnapshot | null,
  criteria: SmartStrikeCriteria,
  limit = 6,
): RankedSmartStrike[] {
  if (!chain || !Array.isArray(chain.strikes) || chain.strikes.length === 0) {
    return [];
  }

  const isNseChain = chain.provider === 'NSE' || chain.provider === 'FYERS';
  const resolvedLot = resolveOptionLotMeta({
    underlying: chain.underlying,
    provider: chain.provider,
    backendMultiplier:
      isNseChain && chain.contractMultiplier === 1 ? undefined : chain.contractMultiplier,
  }).lotSize;
  const lotSize =
    chain.contractMultiplier && chain.contractMultiplier > (isNseChain ? 1 : 0)
      ? chain.contractMultiplier
      : resolvedLot;
  const deltaBand = getTargetDeltaBand(criteria.bias, criteria.style);

  const candidates: Array<{
    contract: OptionContractQuote;
    isAtm: boolean;
    absDelta: number;
    spreadPct: number | null;
    capitalPerLot: number;
  }> = [];

  for (const row of chain.strikes) {
    const sides: Array<'CALL' | 'PUT'> =
      criteria.bias === 'BULLISH_BUY'
        ? ['CALL']
        : criteria.bias === 'BEARISH_BUY'
          ? ['PUT']
          : ['CALL', 'PUT'];

    for (const side of sides) {
      const c = side === 'CALL' ? row.call : row.put;
      if (!c || !c.symbol || !Number.isFinite(c.ltp) || c.ltp <= 0) continue;

      const capitalPerLot = c.ltp * lotSize;
      if (
        criteria.maxCapitalPerLot &&
        criteria.maxCapitalPerLot > 0 &&
        capitalPerLot > criteria.maxCapitalPerLot
      ) {
        continue;
      }

      const absDelta = inferEffectiveAbsDelta(c, row.isAtm, chain.spotPrice);
      const mid = c.bid > 0 && c.ask > 0 ? (c.bid + c.ask) / 2 : c.ltp;
      const spreadPct =
        c.bid > 0 && c.ask > 0 && c.ask >= c.bid && mid > 0
          ? ((c.ask - c.bid) / mid) * 100
          : null;

      candidates.push({
        contract: c,
        isAtm: row.isAtm,
        absDelta,
        spreadPct,
        capitalPerLot,
      });
    }
  }

  if (candidates.length === 0) return [];

  const maxVol = Math.max(1, ...candidates.map((x) => x.contract.volume || 0));
  const maxOi = Math.max(1, ...candidates.map((x) => x.contract.oi || 0));

  const scored = candidates.map((item) => {
    const c = item.contract;

    // 1. Delta match score (0..38)
    const distFromIdeal = Math.abs(item.absDelta - deltaBand.ideal);
    const inBand = item.absDelta >= deltaBand.min && item.absDelta <= deltaBand.max;
    const deltaScore = Math.max(
      0,
      Math.min(38, (inBand ? 38 : 26) - distFromIdeal * 75),
    );

    // 2. Liquidity & tight spread score (0..30)
    const safeVol = Math.max(0, Number.isFinite(c.volume) ? c.volume : 0);
    const safeOi = Math.max(0, Number.isFinite(c.oi) ? c.oi : 0);
    const volRatio = Math.sqrt(safeVol / maxVol);
    const oiRatio = Math.sqrt(safeOi / maxOi);
    let spreadBonus = 10;
    let liquidityLabel: 'TIGHT' | 'FAIR' | 'WIDE' = 'FAIR';
    if (item.spreadPct !== null) {
      if (item.spreadPct <= 0.8) {
        spreadBonus = 14;
        liquidityLabel = 'TIGHT';
      } else if (item.spreadPct <= 2.2) {
        spreadBonus = 10;
        liquidityLabel = 'FAIR';
      } else {
        spreadBonus = Math.max(0, 8 - item.spreadPct * 1.4);
        liquidityLabel = 'WIDE';
      }
    } else if ((c.volume || 0) > 0 && (c.oi || 0) > 0) {
      liquidityLabel = 'FAIR';
    }
    const liquidityScore = Math.min(30, spreadBonus + volRatio * 9 + oiRatio * 7);

    // 3. Flow / OI buildup conviction (0..18)
    const volToOi = (c.oi || 0) > 0 ? Math.min(2.5, (c.volume || 0) / c.oi) : 0;
    const oiMomentum = c.oiChange > 0 ? Math.min(8, Math.sqrt(c.oiChange / maxOi) * 14) : 0;
    const flowScore = Math.min(18, volToOi * 5 + oiMomentum + (c.oi > 0 ? 4 : 0));

    // 4. Theta / Gamma efficiency (0..14)
    const dailyThetaRatio = c.ltp > 0 && c.theta ? Math.abs(c.theta) / c.ltp : 0.02;
    let efficiencyScore = 8;
    if (criteria.bias === 'NEUTRAL_SELL') {
      efficiencyScore = Math.min(14, 5 + dailyThetaRatio * 180);
    } else {
      efficiencyScore = Math.max(2, Math.min(14, 14 - dailyThetaRatio * 120));
    }

    const totalScore = Math.round(
      Math.max(10, Math.min(99, deltaScore + liquidityScore + flowScore + efficiencyScore)),
    );

    const moneyness: 'ITM' | 'ATM' | 'OTM' = item.isAtm
      ? 'ATM'
      : c.isItm
        ? 'ITM'
        : 'OTM';

    const tags: string[] = [];
    if (liquidityLabel === 'TIGHT') tags.push('Tight Spread');
    if (inBand) tags.push(`Δ ${item.absDelta.toFixed(2)} Fit`);
    if (volToOi >= 0.8) tags.push('High Vol/OI');
    if (c.oi === maxOi && c.oi > 0) tags.push('Max OI');

    const signedDelta = c.side === 'CALL' ? item.absDelta : -item.absDelta;
    const reasonParts = [
      `${moneyness} (${signedDelta.toFixed(2)} Δ)`,
      item.spreadPct !== null ? `${item.spreadPct.toFixed(2)}% spread` : `${liquidityLabel.toLowerCase()} liquidity`,
      c.oi >= 1000 ? `OI ${(c.oi / 1000).toFixed(1)}K` : c.oi > 0 ? `OI ${Math.round(c.oi)}` : 'Active strike',
    ];

    return {
      contract: c,
      moneyness,
      signedDelta,
      spreadPct: item.spreadPct,
      liquidityLabel,
      capitalPerLot: item.capitalPerLot,
      score: totalScore,
      tags,
      reason: reasonParts.join(' · '),
    };
  });

  scored.sort((a, b) => b.score - a.score || (b.contract.volume || 0) - (a.contract.volume || 0));

  return scored.slice(0, limit).map((item, idx) => ({
    rank: idx + 1,
    symbol: item.contract.symbol,
    strike: item.contract.strike,
    side: item.contract.side,
    moneyness: item.moneyness,
    ltp: Number.isFinite(item.contract.ltp) ? item.contract.ltp : 0,
    bid: Number.isFinite(item.contract.bid) ? item.contract.bid : 0,
    ask: Number.isFinite(item.contract.ask) ? item.contract.ask : 0,
    spreadPct: item.spreadPct !== null && Number.isFinite(item.spreadPct) ? item.spreadPct : null,
    liquidityLabel: item.liquidityLabel,
    delta: Number.isFinite(item.signedDelta) ? item.signedDelta : 0,
    theta: typeof item.contract.theta === 'number' && Number.isFinite(item.contract.theta) ? item.contract.theta : 0,
    gamma: typeof item.contract.gamma === 'number' && Number.isFinite(item.contract.gamma) ? item.contract.gamma : 0,
    iv: Number.isFinite(item.contract.iv) ? item.contract.iv : 0,
    oi: Number.isFinite(item.contract.oi) ? item.contract.oi : 0,
    oiChange: Number.isFinite(item.contract.oiChange) ? item.contract.oiChange : 0,
    volume: Number.isFinite(item.contract.volume) ? item.contract.volume : 0,
    lotSize,
    capitalPerLot: item.capitalPerLot,
    score: item.score,
    tags: idx === 0 ? ['BEST PICK', ...item.tags.slice(0, 2)] : item.tags.slice(0, 2),
    reason: item.reason,
  }));
}
