import { describe, it, expect, vi } from 'vitest';
import {
  buildOptionChartInstrumentId,
  calculateBlackScholes,
  evaluateAnchoredOptionPrice,
  generateOptionCandles,
  isCoinDcxOptionSymbol,
  isIndianOptionSymbol,
  isOptionSymbolLike,
  normalizeOptionUnderlyingKey,
  parseOptionContract,
  resolveOptionChartProvider,
} from '../services/trading/OptionPricingEngine';
import { resolvePaperAccountIdForInstrument } from '../services/trading/DualPaperAccounts';
import { backendClient } from '../services/backend-client';
import { deriveExchangeFromInstrumentId, useAppStore } from '../store/useAppStore';
import { analyzeStrategyPayoff, type StrategyLeg } from '../components/scanner/payoff-engine';
import { defaultLotSizeForUnderlying, rankSmartStrikes } from '../components/scanner/smart-strike-engine';
import type { OptionChainSnapshot } from '../types/market';

describe('Options Subsystem Audit Regression Tests', () => {
  describe('OptionPricingEngine symbol classification & parsing', () => {
    it('does not misclassify CoinDCX futures or perpetuals as options', () => {
      expect(isOptionSymbolLike('B-PEPE_USDT')).toBe(false);
      expect(isOptionSymbolLike('B-CRV_USDT')).toBe(false);
      expect(isOptionSymbolLike('B-CELO_USDT')).toBe(false);
      expect(isOptionSymbolLike('BTC-PERPETUAL')).toBe(false);
      expect(isOptionSymbolLike('ETH-27DEC26')).toBe(false);
      expect(isIndianOptionSymbol('B-PEPE_USDT')).toBe(false);
      expect(isIndianOptionSymbol('B-CRV_USDT')).toBe(false);

      // True option symbols still recognized
      expect(isOptionSymbolLike('BTC-27DEC26-95000-C')).toBe(true);
      expect(isOptionSymbolLike('BTC-261227-95000-P')).toBe(true);
      expect(isOptionSymbolLike('NIFTY26DEC25600CE')).toBe(true);
      expect(isOptionSymbolLike('C-BTC-95000-271226')).toBe(true);
      expect(isIndianOptionSymbol('NIFTY26DEC25600CE')).toBe(true);
    });

    it('parses digit-containing underlyings like NIFTYNXT50 and NIFTY50', () => {
      expect(normalizeOptionUnderlyingKey('NIFTYNXT50')).toBe('NIFTYNXT50');
      const parsed = parseOptionContract('NIFTYNXT5026DEC70000CE');
      expect(parsed.underlying).toBe('NIFTYNXT50');
      expect(parsed.strike).toBe(70000);
      expect(parsed.optionType).toBe('CALL');
    });

    it('guards invalid Black-Scholes inputs and floors anchored price at intrinsic value', () => {
      const badBs = calculateBlackScholes(Number.NaN, 100, 0.1, 0, 0.5, 'CALL');
      expect(Number.isFinite(badBs.price)).toBe(true);
      expect(badBs.price).toBe(0);

      // Deep ITM call intrinsic floor: Spot=26000, Strike=25000 => intrinsic=1000
      const nowMs = Date.now();
      const anchored = evaluateAnchoredOptionPrice(
        {
          underlyingSymbol: 'NIFTY',
          contractSymbol: 'NIFTY26DEC25000CE',
          optionType: 'CALL',
          strike: 25000,
          expiryMs: nowMs + 4 * 86400000,
          iv: 16,
          entrySpotPrice: 25000,
          lastExchangeQuote: 50,
          lastExchangeSpot: 25000,
          lastExchangeQuoteAtMs: nowMs - 60000,
        },
        26000,
        nowMs,
      );
      expect(anchored.currentMarkPrice).toBeGreaterThanOrEqual(1000);
    });

    it('generates valid non-inverted OHLC candles for sub-$1 options', () => {
      const nowMs = Date.now();
      const underlyingCandles = Array.from({ length: 12 }, (_, i) => ({
        openTimeMs: nowMs - (12 - i) * 300_000,
        open: 0.24 + i * 0.002,
        high: 0.25 + i * 0.002,
        low: 0.235 + i * 0.002,
        close: 0.245 + i * 0.002,
        volume: 1000 + i * 50,
      }));
      const optCandles = generateOptionCandles({
        symbol: 'TRX-261227-0.25-P',
        timeframe: '5m',
        limit: 12,
        basePrice: 0.018,
        underlyingCandles,
        iv: 65,
      });
      expect(optCandles.length).toBe(12);
      for (const c of optCandles) {
        expect(c.open).toBeGreaterThan(0);
        expect(c.open).toBeLessThan(1);
        expect(c.low).toBeLessThanOrEqual(Math.min(c.open, c.close) + 1e-9);
        expect(c.high).toBeGreaterThanOrEqual(Math.max(c.open, c.close) - 1e-9);
      }
    });
  });

  describe('Strategy Payoff Engine exact analytical calculations', () => {
    it('computes exact Long Put maxProfit at S=0 and non-inverted Risk:Reward ratio', () => {
      const longPut: StrategyLeg[] = [
        {
          id: 'p1',
          action: 'BUY',
          side: 'PUT',
          strike: 1000,
          lots: 1,
          premium: 50,
          iv: 20,
          enabled: true,
        },
      ];
      const res = analyzeStrategyPayoff(longPut, 1000, 1, 10, 0, 20, 0);
      // Max loss = -50; Max profit at S=0 = (1000 - 50) = +950 => Risk:Reward = 1 : 19.00
      expect(res.maxLoss).toBe(-50);
      expect(res.maxProfit).toBe(950);
      expect(res.breakevens).toEqual([950]);
      expect(res.riskRewardRatio).toBe('1 : 19.00');
    });

    it('computes exact breakevens and realistic POP for high-IV 30-DTE Long Straddle', () => {
      const straddle: StrategyLeg[] = [
        { id: 'c1', action: 'BUY', side: 'CALL', strike: 100000, lots: 1, premium: 15000, iv: 90, enabled: true },
        { id: 'p1', action: 'BUY', side: 'PUT', strike: 100000, lots: 1, premium: 15000, iv: 90, enabled: true },
      ];
      const res = analyzeStrategyPayoff(straddle, 100000, 1, 30, 0, 90, 0);
      expect(res.maxProfit).toBeNull(); // Unlimited upside
      expect(res.maxLoss).toBe(-30000);
      expect(res.breakevens).toEqual([70000, 130000]);
      expect(res.popPct).toBeGreaterThan(5);
      expect(res.popPct).toBeLessThan(65);
    });

    it('keeps X-axis domain non-inverted (minSpot < maxSpot) for sub-$1 assets like TRX', () => {
      const leg: StrategyLeg[] = [
        { id: 'c1', action: 'BUY', side: 'CALL', strike: 0.25, lots: 100, premium: 0.02, iv: 60, enabled: true },
      ];
      const res = analyzeStrategyPayoff(leg, 0.25, 1, 7, 0, 60, 0);
      expect(res.minSpot).toBeGreaterThan(0);
      expect(res.minSpot).toBeLessThan(res.maxSpot);
      expect(res.points.length).toBeGreaterThan(10);
      expect(res.points[0].spot).toBeLessThan(res.points[res.points.length - 1].spot);
    });
  });

  describe('Smart Strike Engine NSE lot sizes & crypto OI formatting', () => {
    it('resolves NSE F&O stock lot sizes accurately (e.g., RELIANCE = 500, NIFTYNXT50 = 25)', () => {
      expect(defaultLotSizeForUnderlying('RELIANCE')).toBe(500);
      expect(defaultLotSizeForUnderlying('TCS')).toBe(175);
      expect(defaultLotSizeForUnderlying('NIFTYNXT50')).toBe(25);
    });

    it('uses NSE stock lot size when chain multiplier is 1 and formats small crypto OI without 0.0K', () => {
      const nseStockChain: OptionChainSnapshot = {
        underlying: 'RELIANCE',
        provider: 'NSE',
        availableExpiries: ['2026-12-31'],
        selectedExpiry: '2026-12-31',
        dte: 10,
        spotPrice: 1450,
        spotChange24hPct: 0.5,
        pcrRatio: 1.0,
        totalCallOi: 10000,
        totalPutOi: 10000,
        contractMultiplier: 1,
        source: 'NSE_PUBLIC_LIVE',
        dataProvenance: 'EXCHANGE_REAL',
        updatedAtMs: Date.now(),
        strikes: [
          {
            strike: 1450,
            isAtm: true,
            distanceFromSpotPct: 0,
            call: {
              symbol: 'RELIANCE26DEC1450CE',
              strike: 1450,
              side: 'CALL',
              expiry: '2026-12-31',
              expiryDateFormatted: '31 Dec',
              dte: 10,
              ltp: 30,
              bid: 29.8,
              ask: 30.2,
              iv: 22,
              delta: 0.52,
              theta: -1.5,
              oi: 25000,
              oiChange: 1200,
              volume: 5000,
              isItm: false,
            },
            put: {
              symbol: 'RELIANCE26DEC1450PE',
              strike: 1450,
              side: 'PUT',
              expiry: '2026-12-31',
              expiryDateFormatted: '31 Dec',
              dte: 10,
              ltp: 28,
              bid: 27.8,
              ask: 28.2,
              iv: 23,
              delta: -0.48,
              theta: -1.4,
              oi: 22000,
              oiChange: 900,
              volume: 4200,
              isItm: false,
            },
          },
        ],
      };

      const nseRanked = rankSmartStrikes(nseStockChain, { bias: 'BULLISH_BUY', style: 'SCALP' });
      expect(nseRanked[0].lotSize).toBe(500);
      expect(nseRanked[0].capitalPerLot).toBe(15000);

      const cryptoChain: OptionChainSnapshot = {
        ...nseStockChain,
        underlying: 'BTC',
        provider: 'DERIBIT',
        spotPrice: 95000,
        contractMultiplier: 1,
        strikes: [
          {
            ...nseStockChain.strikes[0],
            strike: 95000,
            call: {
              ...nseStockChain.strikes[0].call,
              symbol: 'BTC-261231-95000-C',
              strike: 95000,
              ltp: 1500,
              bid: 1495,
              ask: 1505,
              oi: 25,
              volume: 12,
            },
          },
        ],
      };

      const cryptoRanked = rankSmartStrikes(cryptoChain, { bias: 'BULLISH_BUY', style: 'SCALP' });
      expect(cryptoRanked[0].reason).toContain('OI 25');
      expect(cryptoRanked[0].reason).not.toContain('OI 0.0K');
    });
  });

  describe('CoinDCX Option Chart Routing (never falls back to Deribit)', () => {
    it('preserves COINDCX provider identity across instrumentId, exchange, wallet, and store openOptionChain', () => {
      const sym = 'BTC-25DEC26-90000-C';
      const cdxId = buildOptionChartInstrumentId(sym, 'COINDCX');
      expect(cdxId).toBe('COINDCX:OPTIONS:BTC-25DEC26-90000-C');
      expect(isOptionSymbolLike(sym, cdxId)).toBe(true);
      expect(isCoinDcxOptionSymbol(sym, cdxId)).toBe(true);
      expect(isIndianOptionSymbol(sym, cdxId)).toBe(false);
      expect(resolveOptionChartProvider(sym, cdxId)).toBe('COINDCX');
      expect(deriveExchangeFromInstrumentId(cdxId, sym)).toBe('COINDCX');
      expect(
        resolvePaperAccountIdForInstrument({ instrumentId: cdxId, symbol: sym }),
      ).toBe('coindcx_usd');

      // Legacy Deribit IDs auto-migrate to COINDCX; NSE stays FYERS
      expect(resolveOptionChartProvider(sym, `DERIBIT:OPTIONS:${sym}`)).toBe('COINDCX');
      expect(resolveOptionChartProvider('NIFTY26DEC25600CE', 'FYERS:OPTIONS:NSE:NIFTY26DEC25600CE')).toBe('FYERS');

      // Store openOptionChain('BTC', 'COINDCX') must preserve COINDCX (not overwrite to DERIBIT)
      useAppStore.getState().openOptionChain('BTC', 'COINDCX');
      expect(useAppStore.getState().optionChainProvider).toBe('COINDCX');
      expect(useAppStore.getState().optionChainUnderlying).toBe('BTC');
    });

    it('fetches CoinDCX underlying-derived candles instead of Deribit public API for COINDCX:OPTIONS charts', async () => {
      const sym = 'ETH-25DEC26-1600-C';
      const cdxId = 'COINDCX:OPTIONS:ETH-25DEC26-1600-C';
      const now = Date.now();
      const origBridge = (window as unknown as { insiderview?: unknown }).insiderview;
      const getCandlesMock = vi.fn().mockResolvedValue({
        candles: Array.from({ length: 10 }, (_, idx) => ({
          openTimeMs: now - (10 - idx) * 300_000,
          open: 1550 + idx * 2,
          high: 1555 + idx * 2,
          low: 1548 + idx * 2,
          close: 1552 + idx * 2,
          volume: 120,
        })),
      });
      const deribitSpy = vi.spyOn(
        backendClient as unknown as { fetchDeribitOptionCandles: (...args: unknown[]) => Promise<unknown> },
        'fetchDeribitOptionCandles',
      );
      (window as unknown as { insiderview: unknown }).insiderview = {
        candles: { get: getCandlesMock },
      };

      try {
        const res = await backendClient.fetchCandles({
          instrumentId: cdxId,
          symbol: sym,
          timeframe: '5m',
          limit: 10,
          bypassCache: true,
        });

        expect(deribitSpy).not.toHaveBeenCalled();
        expect(getCandlesMock).toHaveBeenCalledWith(
          expect.objectContaining({
            instrumentId: 'COINDCX_FUTURES:B-ETH_USDT',
            symbol: 'B-ETH_USDT',
          }),
        );
        expect(res.instrumentId).toBe(cdxId);
        expect(res.candles.length).toBeGreaterThan(0);
        expect(res.candles[0].instrumentId).toBe(cdxId);
        expect(res.candles[0].source).toBe('COINDCX_OPTION_DERIVED');
      } finally {
        deribitSpy.mockRestore();
        (window as unknown as { insiderview?: unknown }).insiderview = origBridge;
      }
    });

    it('opens a CoinDCX option strike chart tab with COINDCX:OPTIONS instrumentId and COINDCX exchange', async () => {
      const sym = 'BTC-25DEC26-92000-C';
      await backendClient.openOptionStrikeChart({
        symbol: 'BTC 92000 CE',
        exchange: 'COINDCX',
        currency: 'USD',
        referenceLtp: 1450,
        optionDetails: {
          strike: 92000,
          optionType: 'CALL',
          expiryMs: Date.UTC(2026, 11, 25, 8, 0, 0),
          iv: 55,
          delta: 0.48,
          underlyingSymbol: 'BTC',
          contractSymbol: sym,
        },
      });

      const state = useAppStore.getState();
      const activeTab = state.chartTabs.find((t) => t.id === state.activeTabId);
      expect(activeTab?.instrumentId).toBe(`COINDCX:OPTIONS:${sym}`);
      expect(activeTab?.exchange).toBe('COINDCX');
      expect(state.selectedInstrumentId).toBe(`COINDCX:OPTIONS:${sym}`);
    });
  });
});
