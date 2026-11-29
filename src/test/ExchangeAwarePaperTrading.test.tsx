import { describe, it, expect, beforeEach } from 'vitest';
import { act } from '@testing-library/react';
import {
  getExchangeSpecification,
  getForexQuoteToUsdRate,
  calculateOrderFees,
  calculatePnL,
  resolveOptionLotMeta,
} from '../services/trading/ExchangeSpecEngine';
import {
  calculateBlackScholes,
  evaluateOptionWithDecay,
  generateOptionCandles,
  parseOptionContract,
} from '../services/trading/OptionPricingEngine';
import { useAppStore } from '../store/useAppStore';

describe('Realistic Exchange-Aware Paper Trading Engine', () => {
  beforeEach(() => {
    useAppStore.getState().resetPaperAccount(100000);
  });

  describe('Exchange Specification Engine', () => {
    it('resolves Indian Market specs for NIFTY with ₹ INR and 75 lot size', () => {
      const spec = getExchangeSpecification({ dataProvider: 'FYERS' }, 'NSE:NIFTY50-INDEX');
      expect(spec.exchangeType).toBe('INDIAN_MARKET');
      expect(spec.currency).toBe('INR');
      expect(spec.currencySymbol).toBe('₹');
      expect(spec.contractMultiplier).toBe(75);
      expect(spec.unitLabel).toBe('Lots');
      expect(spec.fixedFeePerOrder).toBe(20); // Flat ₹20 brokerage
    });

    it('resolves Indian Market specs for Cash Equities (RELIANCE) with 1 share increments', () => {
      const spec = getExchangeSpecification({ dataProvider: 'FYERS' }, 'NSE:RELIANCE-EQ');
      expect(spec.exchangeType).toBe('INDIAN_MARKET');
      expect(spec.currency).toBe('INR');
      expect(spec.contractMultiplier).toBe(1);
      expect(spec.unitLabel).toBe('Shares');
    });

    it('resolves Exness Forex specs for EURUSD with 100,000 multiplier and pip calculation', () => {
      const spec = getExchangeSpecification({ dataProvider: 'EXNESS_API' }, 'EURUSD');
      expect(spec.exchangeType).toBe('EXNESS');
      expect(spec.currency).toBe('USD');
      expect(spec.contractMultiplier).toBe(100000);
      expect(spec.unitLabel).toBe('Lots');
      expect(spec.pipSize).toBe(0.0001);
      expect(spec.fixedFeePerOrder).toBe(3.5); // $3.50/lot raw commission
    });

    it('resolves Exness Gold (XAUUSD) with 100 Troy Oz per lot', () => {
      const spec = getExchangeSpecification({ dataProvider: 'EXNESS_API' }, 'XAUUSD');
      expect(spec.exchangeType).toBe('EXNESS');
      expect(spec.contractMultiplier).toBe(100);
      expect(spec.pipSize).toBe(0.01);
    });

    it('resolves Binance Spot specs with base crypto units and 0.10% taker fee', () => {
      const spec = getExchangeSpecification({ dataProvider: 'BINANCE' }, 'BTCUSDT');
      expect(spec.exchangeType).toBe('BINANCE_SPOT');
      expect(spec.currency).toBe('USD');
      expect(spec.contractMultiplier).toBe(1);
      expect(spec.unitLabel).toBe('BTC');
      expect(spec.takerFeeRate).toBe(0.001); // 0.1%
    });

    it('calculates realistic PnL for Indian Nifty trade with points and statutory charges', () => {
      const spec = getExchangeSpecification({ dataProvider: 'FYERS' }, 'NIFTY');
      // Buy 1 Lot (75 qty) @ 24,000, target 24,100 (+100 pts)
      const pnl = calculatePnL(24000, 24100, 'BUY', 1, spec);
      expect(pnl.points).toBe(100);
      expect(pnl.grossPnl).toBe(7500); // 100 pts * 75 qty
      expect(pnl.estimatedFees).toBeGreaterThan(40); // ₹20 entry + ₹20 exit + GST
      expect(pnl.netPnl).toBeLessThan(7500);
    });
  });

  describe('Options Black-Scholes & Continuous Theta Decay Engine', () => {
    it('calculates Black-Scholes Call and Put prices and Greeks', () => {
      // Spot 60,000, Strike 60,000 (ATM), 30 days to expiry, 50% IV
      const tau = 30 / 365;
      const greeks = calculateBlackScholes(60000, 60000, tau, 0.5, 0.045, 'CALL');
      expect(greeks.price).toBeGreaterThan(1500);
      expect(greeks.delta).toBeCloseTo(0.53, 1);
      expect(greeks.theta).toBeLessThan(0); // Daily decay is negative for option buyers
    });

    it('decays option extrinsic value as time passes towards expiration', () => {
      const now = Date.now();
      const expiry = now + 7 * 86400000; // 7 days left

      const day0 = evaluateOptionWithDecay(
        { strike: 65000, optionType: 'CALL', expiryMs: expiry, iv: 55 },
        60000,
        now
      );

      // 4 days later (3 days left), spot unchanged
      const day4 = evaluateOptionWithDecay(
        { strike: 65000, optionType: 'CALL', expiryMs: expiry, iv: 55 },
        60000,
        now + 4 * 86400000
      );

      // Premium must have decayed due to Theta
      expect(day4.currentMarkPrice).toBeLessThan(day0.currentMarkPrice);
    });

    it('settles expired options at intrinsic value', () => {
      const now = Date.now();
      const expiredMs = now - 1000; // already expired

      // In-The-Money Call: Spot 65,000, Strike 60,000 -> Intrinsic = 5,000
      const itm = evaluateOptionWithDecay(
        { strike: 60000, optionType: 'CALL', expiryMs: expiredMs },
        65000,
        now
      );
      expect(itm.isExpired).toBe(true);
      expect(itm.currentMarkPrice).toBe(5000);

      // Out-Of-The-Money Call: Spot 55,000, Strike 60,000 -> Worthless ($0)
      const otm = evaluateOptionWithDecay(
        { strike: 60000, optionType: 'CALL', expiryMs: expiredMs },
        55000,
        now
      );
      expect(otm.isExpired).toBe(true);
      expect(otm.currentMarkPrice).toBe(0);
    });

    it('parses option contract symbols correctly', () => {
      const btcCall = parseOptionContract('BTC-23NOV26-61000-C');
      expect(btcCall.underlying).toBe('BTC');
      expect(btcCall.underlyingLookupSymbol).toBe('BTCUSDT');
      expect(btcCall.strike).toBe(61000);
      expect(btcCall.optionType).toBe('CALL');

      const ethPut = parseOptionContract('ETH-23NOV26-3200-P');
      expect(ethPut.underlying).toBe('ETH');
      expect(ethPut.underlyingLookupSymbol).toBe('ETHUSDT');
      expect(ethPut.strike).toBe(3200);
      expect(ethPut.optionType).toBe('PUT');

      const niftyCe = parseOptionContract('NIFTY24DEC24000CE');
      expect(niftyCe.underlying).toBe('NIFTY');
      expect(niftyCe.strike).toBe(24000);
      expect(niftyCe.optionType).toBe('CALL');
    });

    it('generates option candles derived directly from real underlying candles via Black-Scholes', () => {
      const underlyingCandles = [
        { openTimeMs: 1000, open: 60000, high: 60500, low: 59800, close: 60200, volume: 100 },
        { openTimeMs: 2000, open: 60200, high: 61000, low: 60100, close: 60800, volume: 150 },
      ];

      const candles = generateOptionCandles({
        symbol: 'BTC-23NOV26-61000-C',
        timeframe: '1m',
        underlyingCandles,
      });

      expect(candles).toHaveLength(2);
      expect(candles[0].openTimeMs).toBe(1000);
      expect(candles[1].openTimeMs).toBe(2000);
      expect(candles[0].source).toBe('BLACK_SCHOLES_UNDERLYING_DERIVED');
      expect(candles[1].high).toBeGreaterThanOrEqual(candles[1].close);
      expect(candles[1].low).toBeLessThanOrEqual(candles[1].open);
    });

    it('generates fallback stochastic diffusion candles without last-bar cliff drop', () => {
      const basePrice = 2135.00;
      const candles = generateOptionCandles({
        symbol: 'BTC-23NOV26-61000-C',
        timeframe: '1m',
        limit: 120,
        basePrice,
      });

      expect(candles).toHaveLength(120);
      const lastCandle = candles[candles.length - 1];
      // Live candle close must equal base price
      expect(lastCandle.close).toBe(basePrice);
      // Open of last candle must be continuous (close to base price, no massive 150pt drop cliff)
      expect(Math.abs(lastCandle.open - lastCandle.close)).toBeLessThan(25);
      expect(lastCandle.high).toBeGreaterThanOrEqual(Math.max(lastCandle.open, lastCandle.close));
      expect(lastCandle.low).toBeLessThanOrEqual(Math.min(lastCandle.open, lastCandle.close));
    });
  });

  describe('Interactive Pre-Order Visual Order Tool', () => {
    it('toggles visual order mode and manages draft state', () => {
      const state = useAppStore.getState();
      expect(state.isVisualOrderActive).toBe(false);
      expect(state.draftVisualOrder).toBe(null);

      state.toggleVisualOrder();
      expect(useAppStore.getState().isVisualOrderActive).toBe(true);

      state.setDraftVisualOrder({
        side: 'BUY',
        entryPrice: 60000,
        takeProfit: 62000,
        stopLoss: 59000,
        qty: 0.5,
      });

      const draft = useAppStore.getState().draftVisualOrder;
      expect(draft?.entryPrice).toBe(60000);
      expect(draft?.takeProfit).toBe(62000);
      expect(draft?.stopLoss).toBe(59000);

      state.toggleVisualOrder();
      expect(useAppStore.getState().isVisualOrderActive).toBe(false);
      expect(useAppStore.getState().draftVisualOrder).toBe(null);
    });
  });

  describe('Strict Exchange Isolation & Tab Synchronization', () => {
    it('synchronizes selectedExchange when switching between tabs of different exchanges', () => {
      act(() => {
        useAppStore.getState().addChartTab({
          symbol: 'BTCUSDT',
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          exchange: 'BINANCE',
          timeframe: '1m',
        });
      });
      const binanceTabId = useAppStore.getState().activeTabId;
      expect(useAppStore.getState().selectedExchange).toBe('BINANCE');

      act(() => {
        useAppStore.getState().addChartTab({
          symbol: 'EURUSD',
          instrumentId: 'EXNESS_API:FOREX:EURUSD',
          exchange: 'EXNESS_API',
          timeframe: '5m',
        });
      });
      const exnessTabId = useAppStore.getState().activeTabId;
      expect(useAppStore.getState().selectedExchange).toBe('EXNESS_API');

      act(() => {
        useAppStore.getState().addChartTab({
          symbol: 'AXISBANK',
          instrumentId: 'FYERS:STOCK:AXISBANK',
          exchange: 'FYERS',
          timeframe: '15m',
        });
      });
      expect(useAppStore.getState().selectedExchange).toBe('FYERS');

      // Switching back to Binance tab automatically restores BINANCE exchange
      act(() => {
        useAppStore.getState().setActiveChartTab(binanceTabId);
      });
      expect(useAppStore.getState().selectedExchange).toBe('BINANCE');
      expect(useAppStore.getState().selectedSymbol).toBe('BTCUSDT');

      // Switching to Exness tab automatically restores EXNESS_API exchange
      act(() => {
        useAppStore.getState().setActiveChartTab(exnessTabId);
      });
      expect(useAppStore.getState().selectedExchange).toBe('EXNESS_API');
      expect(useAppStore.getState().selectedSymbol).toBe('EURUSD');
    });

    it('isolates paper trading positions by exchange', () => {
      act(() => {
        useAppStore.setState({
          paperPositions: [
            {
              id: 'pos-binance',
              instrumentId: 'BINANCE:SPOT:BTCUSDT',
              symbol: 'BTCUSDT',
              side: 'BUY',
              qty: 0.1,
              entryPrice: 60000,
              entryTimeMs: Date.now(),
              currentPrice: 61000,
              unrealizedPnl: 100,
              unrealizedPnlPercent: 1.66,
              exchange: 'BINANCE',
              currency: 'USD',
            },
            {
              id: 'pos-exness',
              instrumentId: 'EXNESS_API:FOREX:EURUSD',
              symbol: 'EURUSD',
              side: 'BUY',
              qty: 1,
              entryPrice: 1.08,
              entryTimeMs: Date.now(),
              currentPrice: 1.085,
              unrealizedPnl: 50,
              unrealizedPnlPercent: 0.46,
              exchange: 'EXNESS_API',
              currency: 'USD',
            },
            {
              id: 'pos-fyers',
              instrumentId: 'FYERS:STOCK:AXISBANK',
              symbol: 'AXISBANK',
              side: 'BUY',
              qty: 50,
              entryPrice: 1100,
              entryTimeMs: Date.now(),
              currentPrice: 1120,
              unrealizedPnl: 1000,
              unrealizedPnlPercent: 1.81,
              exchange: 'FYERS',
              currency: 'INR',
            },
          ],
        });
      });

      const positions = useAppStore.getState().paperPositions;
      expect(positions.length).toBe(3);

      // Verify each position retains its exact exchange and currency without cross-contamination
      const binancePos = positions.find((p) => p.exchange === 'BINANCE');
      expect(binancePos?.symbol).toBe('BTCUSDT');
      expect(binancePos?.currency).toBe('USD');

      const fyersPos = positions.find((p) => p.exchange === 'FYERS');
      expect(fyersPos?.symbol).toBe('AXISBANK');
      expect(fyersPos?.currency).toBe('INR');
    });

    it('calculates real broker P&L & fees across Forex (USDJPY, EURGBP, BTCUSD CFD), Binance (Spot/Futures/Options), and CoinDCX (Spot/Futures/Options)', () => {
      // 1. Exness Forex Quote Currency -> USD Conversion (USDJPY, EURGBP, XAUUSD, BTCUSD CFD)
      const usdJpySpec = getExchangeSpecification({ dataProvider: 'EXNESS_API', assetCategory: 'FOREX' }, 'EXNESS_API:FOREX:USDJPY');
      expect(usdJpySpec.exchangeType).toBe('EXNESS');
      expect(usdJpySpec.contractMultiplier).toBe(100000);
      expect(usdJpySpec.pipSize).toBe(0.01);
      // Buy 1 lot USDJPY @ 150.00, closes @ 151.00 -> 100,000 JPY / 151.00 = $662.25 gross - $7 round-trip raw commission
      const usdJpyPnl = calculatePnL(150.0, 151.0, 'BUY', 1.0, usdJpySpec, 'USDJPY');
      expect(usdJpyPnl.grossPnl).toBeCloseTo(100000 / 151.0, 2);
      expect(usdJpyPnl.estimatedFees).toBeCloseTo(7.0, 2);
      expect(usdJpyPnl.netPnl).toBeCloseTo(100000 / 151.0 - 7.0, 2);

      // Cross pair EURGBP with live GBPUSD snapshot = 1.28
      const eurGbpFactor = getForexQuoteToUsdRate('EXNESS_API:FOREX:EURGBP', 0.85, {
        'EXNESS_API:FOREX:GBPUSD': { lastPrice: 1.28 },
      });
      expect(eurGbpFactor).toBeCloseTo(1.28, 3);

      // Exness Crypto CFD (BTCUSD) uses 1 coin multiplier, NEVER 100,000
      const btcCfdSpec = getExchangeSpecification({ dataProvider: 'EXNESS_API', assetCategory: 'FOREX' }, 'EXNESS:FOREX:BTCUSD');
      expect(btcCfdSpec.contractMultiplier).toBe(1);
      expect(btcCfdSpec.fixedFeePerOrder).toBe(0);

      // 2. Binance Spot vs Futures vs Options (must NOT be misclassified by ':' prefix!)
      const binFutSpec = getExchangeSpecification(
        { id: 'BINANCE:FUTURES:BTCUSDT', dataProvider: 'BINANCE', assetCategory: 'CRYPTO', productType: 'FUTURES' },
        'BINANCE:FUTURES:BTCUSDT',
      );
      expect(binFutSpec.exchangeType).toBe('BINANCE_FUTURES');
      expect(binFutSpec.currency).toBe('USD');
      expect(binFutSpec.takerFeeRate).toBe(0.0005); // 0.05% USD-M taker vs Spot 0.10%
      const binFutPnl = calculatePnL(60000, 61000, 'BUY', 1, binFutSpec, 'BTCUSDT');
      // 1 BTC * +1000 = $1000 gross; Entry $30 + Exit $30.50 = $60.50 -> Net = $939.50
      expect(binFutPnl.grossPnl).toBe(1000);
      expect(binFutPnl.estimatedFees).toBeCloseTo(60.5, 2);
      expect(binFutPnl.netPnl).toBeCloseTo(939.5, 2);

      // Binance Options: 0.03% of underlying spot capped at 10% of option premium
      const binOptSpec = getExchangeSpecification({ dataProvider: 'BINANCE', productType: 'OPTIONS' }, 'BTC-25DEC26-90000-C');
      expect(binOptSpec.exchangeType).toBe('BINANCE_OPTIONS');
      const cheapOptFee = calculateOrderFees(binOptSpec, 'BUY', 20, 1, 'BTC-25DEC26-90000-C', 90000);
      // 0.03% of 90,000 = $27 -> capped at 10% of $20 = $2.00!
      expect(cheapOptFee).toBeCloseTo(2.0, 2);

      // 3. CoinDCX INR Spot (0.50% fee + 18% GST on fee + 1% VDA TDS on SELL ONLY)
      const coinDcxSpotSpec = getExchangeSpecification({ dataProvider: 'COINDCX', quoteCurrency: 'INR' }, 'BTCINR');
      expect(coinDcxSpotSpec.exchangeType).toBe('COINDCX');
      expect(coinDcxSpotSpec.currency).toBe('INR');
      const coinBuyFee = calculateOrderFees(coinDcxSpotSpec, 'BUY', 5000000, 0.01, 'BTCINR'); // notional ₹50,000
      // Buy = 0.5% (250) + 18% GST (45) + 0 TDS = ₹295
      expect(coinBuyFee).toBeCloseTo(295, 2);
      const coinSellFee = calculateOrderFees(coinDcxSpotSpec, 'SELL', 5000000, 0.01, 'BTCINR');
      // Sell = ₹295 + 1% VDA TDS (₹500) = ₹795
      expect(coinSellFee).toBeCloseTo(795, 2);

      // CoinDCX Futures (0.05% taker + 18% GST on fee, ZERO 1% VDA TDS)
      const coinFutSpec = getExchangeSpecification(
        { id: 'COINDCX:FUTURES:B-BTC_USDT', dataProvider: 'COINDCX', productType: 'FUTURES', assetCategory: 'CRYPTO' },
        'COINDCX:FUTURES:B-BTC_USDT',
      );
      expect(coinFutSpec.exchangeType).toBe('COINDCX_FUTURES');
      expect(coinFutSpec.currency).toBe('USD');
      const coinFutFee = calculateOrderFees(coinFutSpec, 'SELL', 60000, 1, 'B-BTC_USDT');
      // 0.05% ($30) + 18% GST ($5.40) = $35.40 (No 1% $600 TDS!)
      expect(coinFutFee).toBeCloseTo(35.4, 2);

      // CoinDCX / Delta India XAUT Option (0.001 multiplier + 18% GST)
      const xautOptSpec = getExchangeSpecification(
        { id: 'COINDCX:OPTIONS:C-XAUT-3550-251226', dataProvider: 'COINDCX', productType: 'OPTIONS' },
        'C-XAUT-3550-251226',
      );
      expect(xautOptSpec.contractMultiplier).toBe(0.001);

      // 4. End-to-End Store Verification for USDJPY Forex Position
      act(() => {
        useAppStore.getState().resetPaperAccount(100000);
        useAppStore.setState({
          instruments: [
            {
              id: 'EXNESS_API:FOREX:USDJPY',
              symbol: 'USDJPY',
              displayName: 'USD / JPY',
              assetCategory: 'FOREX',
              baseCurrency: 'USD',
              quoteCurrency: 'JPY',
              dataProvider: 'EXNESS_API',
              productType: 'FOREX',
              pipSize: 0.01,
              pricePrecision: 3,
              isActive: true,
              feedStatus: 'ACTIVE',
            },
          ],
          selectedInstrumentId: 'EXNESS_API:FOREX:USDJPY',
          selectedSymbol: 'USDJPY',
          tickerSnapshots: {
            'EXNESS_API:FOREX:USDJPY': {
              instrumentId: 'EXNESS_API:FOREX:USDJPY',
              lastPrice: 150.0,
              changeAbs: 0,
              changePercent: 0,
              volume: 100,
              isPartial: false,
              updatedAtMs: Date.now(),
            },
          },
          candles: [],
          paperPositions: [],
          paperOrders: [],
          paperTradeHistory: [],
        });

        useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'MARKET',
          qty: 0.1, // 0.10 standard lot = 10,000 USD base
        });
      });

      let storeState = useAppStore.getState();
      expect(storeState.paperPositions[0].multiplier).toBe(100000);
      expect(storeState.paperPositions[0].feesPaid).toBeCloseTo(0.35, 2); // $3.50 * 0.1 lot
      expect(storeState.paperPositions[0].unrealizedPnl).toBeCloseTo(-0.35, 2);

      // Move +1.00 JPY (150.00 -> 151.00): 0.1 lot -> 10,000 JPY / 151 = $66.225 USD - $0.35 fee
      act(() => {
        useAppStore.getState().evaluatePaperOrdersAndPositions(151.0, Date.now(), 'EXNESS_API:FOREX:USDJPY');
      });
      storeState = useAppStore.getState();
      expect(storeState.paperPositions[0].unrealizedPnl).toBeCloseTo(10000 / 151.0 - 0.35, 2);

      const fxPosId = storeState.paperPositions[0].id;
      act(() => {
        useAppStore.getState().closePaperPosition(fxPosId, 151.0);
      });
      storeState = useAppStore.getState();
      expect(storeState.paperTradeHistory[0].realizedPnl).toBeCloseTo(10000 / 151.0 - 0.7, 2);
    });

    it('resolves 1-lot option multipliers across NSE (Index & F&O Equity), CoinDCX (Delta India), and Deribit Crypto', () => {
      expect(resolveOptionLotMeta({ underlying: 'NIFTY', provider: 'NSE' }).lotSize).toBe(75);
      expect(resolveOptionLotMeta({ underlying: 'BANKNIFTY', provider: 'NSE' }).lotSize).toBe(30);
      expect(resolveOptionLotMeta({ underlying: 'RELIANCE', provider: 'NSE' }).lotSize).toBe(500);
      expect(resolveOptionLotMeta({ underlying: 'SBIN', provider: 'NSE' }).lotSize).toBe(750);

      expect(resolveOptionLotMeta({ underlying: 'BTC', provider: 'COINDCX' }).lotSize).toBe(0.001);
      expect(resolveOptionLotMeta({ underlying: 'ETH', provider: 'COINDCX' }).lotSize).toBe(0.01);
      expect(resolveOptionLotMeta({ underlying: 'XAUT', provider: 'COINDCX' }).lotSize).toBe(0.001);

      expect(resolveOptionLotMeta({ underlying: 'BTC', provider: 'DERIBIT' }).lotSize).toBe(1);
      expect(resolveOptionLotMeta({ underlying: 'ETH', provider: 'DERIBIT' }).lotSize).toBe(0.1);

      // F&O Option RELIANCE uses 500 lot size while Cash Equity NSE:RELIANCE-EQ stays 1
      const relianceOptSpec = getExchangeSpecification({ dataProvider: 'FYERS', productType: 'OPTIONS' }, 'RELIANCE 1380 CE');
      expect(relianceOptSpec.contractMultiplier).toBe(500);
      const relianceCashSpec = getExchangeSpecification({ dataProvider: 'FYERS' }, 'NSE:RELIANCE-EQ');
      expect(relianceCashSpec.contractMultiplier).toBe(1);
    });
  });
});
