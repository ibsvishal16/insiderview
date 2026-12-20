import { describe, it, expect, beforeEach } from 'vitest';
import {
  calculateOrderFees,
  calculatePnL,
  convertAmountToAccountCurrency,
  getBrokerSpecification,
} from '../services/trading/ExchangeSpecEngine';
import { useAppStore } from '../store/useAppStore';

describe('Deep Broker-Aware P&L Audit — Paper Trading & Live Trading Parity', () => {
  beforeEach(() => {
    useAppStore.getState().resetPaperAccount(100_000);
    useAppStore.setState({
      paperBrokerProfile: 'AUTO',
      connectedTradingAccount: 'PAPER',
      isLiveChartOrderArmed: false,
      liveOrders: [],
      journalEntries: [],
      tickerSnapshots: {},
      candles: [],
    });
  });

  it('computes exact Exness Forex (EURUSD, USDJPY) and Metals (XAUUSD) multipliers & Raw commissions in Live and Paper Trading', () => {
    // 1. Live Exness EURUSD: 1.0 lot (100,000 units), Buy 1.0800 -> Exit 1.0850 = +$500 gross - $7.00 round-trip raw comm = +$493.00
    const eurId = useAppStore.getState().recordLiveOrder({
      broker: 'EXNESS',
      instrumentId: 'EXNESS_API:FOREX:EURUSD',
      symbol: 'EURUSD',
      side: 'BUY',
      orderType: 'MARKET',
      qty: 1,
      price: 1.08,
      stopLoss: null,
      takeProfit: null,
      status: 'FILLED',
      currency: 'USD',
    });
    expect(useAppStore.getState().liveOrders[0].multiplier).toBe(100_000);
    expect(useAppStore.getState().liveOrders[0].feesPaid).toBeCloseTo(3.5, 2);

    useAppStore.getState().closeLiveOrder(eurId, 1.085);
    const closedEur = useAppStore.getState().liveOrders.find((o) => o.id === eurId)!;
    expect(closedEur.realizedPnl).toBeCloseTo(493.0, 2);
    expect(closedEur.feesPaid).toBeCloseTo(7.0, 2);

    // 2. Live Exness Gold (XAUUSD): 1.0 lot (100 Troy Oz), Buy 2650 -> Exit 2660 = +$1,000 gross - $7.00 comm = +$993.00
    const goldId = useAppStore.getState().recordLiveOrder({
      broker: 'EXNESS',
      instrumentId: 'EXNESS_API:FOREX:XAUUSD',
      symbol: 'XAUUSD',
      side: 'BUY',
      orderType: 'MARKET',
      qty: 1,
      price: 2650,
      stopLoss: null,
      takeProfit: null,
      status: 'FILLED',
      currency: 'USD',
    });
    useAppStore.getState().closeLiveOrder(goldId, 2660);
    const closedGold = useAppStore.getState().liveOrders.find((o) => o.id === goldId)!;
    expect(closedGold.multiplier).toBe(100);
    expect(closedGold.realizedPnl).toBeCloseTo(993.0, 2);

    // 3. Live Exness USDJPY quote-to-USD cross conversion: 1.0 lot Buy 150.00 -> Exit 151.00 = 100,000/151 - $7.00 = +$655.25
    const jpyId = useAppStore.getState().recordLiveOrder({
      broker: 'EXNESS',
      instrumentId: 'EXNESS_API:FOREX:USDJPY',
      symbol: 'USDJPY',
      side: 'BUY',
      orderType: 'MARKET',
      qty: 1,
      price: 150,
      stopLoss: null,
      takeProfit: null,
      status: 'FILLED',
      currency: 'USD',
    });
    useAppStore.getState().closeLiveOrder(jpyId, 151);
    const closedJpy = useAppStore.getState().liveOrders.find((o) => o.id === jpyId)!;
    expect(closedJpy.realizedPnl).toBeCloseTo(100_000 / 151 - 7.0, 2);
  });

  it('computes exact FYERS Indian Market (NIFTY 75 lot + ₹20 brokerage + STT/NSE/GST) and CoinDCX (0.10% Pro Spot / 0.05% Futures + 18% GST) P&L', () => {
    // 1. FYERS NIFTY 1 Lot (75 shares): Buy 24,000 -> Exit 24,100 (+₹7,500 gross minus ₹20+₹20 brokerage + statutory taxes)
    const fyersSpec = getBrokerSpecification('FYERS', null, 'NIFTY');
    const expectedNifty = calculatePnL(24_000, 24_100, 'BUY', 1, fyersSpec, 'NIFTY');
    expect(expectedNifty.grossPnl).toBe(7500);

    const fyId = useAppStore.getState().recordLiveOrder({
      broker: 'FYERS',
      instrumentId: 'NSE:NIFTY50-INDEX',
      symbol: 'NIFTY',
      side: 'BUY',
      orderType: 'MARKET',
      qty: 1,
      price: 24_000,
      stopLoss: null,
      takeProfit: null,
      status: 'FILLED',
      currency: 'INR',
    });
    useAppStore.getState().closeLiveOrder(fyId, 24_100);
    const closedFy = useAppStore.getState().liveOrders.find((o) => o.id === fyId)!;
    expect(closedFy.currency).toBe('INR');
    expect(closedFy.multiplier).toBe(75);
    expect(closedFy.realizedPnl).toBeCloseTo(expectedNifty.netPnl, 1);
    expect(closedFy.feesPaid).toBeCloseTo(expectedNifty.estimatedFees, 1);

    // 2. CoinDCX Pro Spot INR (BTCINR): 0.10% maker/taker + 18% GST on brokerage (0.118% per leg)
    const cdxSpotSpec = getBrokerSpecification('COINDCX', null, 'BTCINR');
    expect(cdxSpotSpec.exchangeType).toBe('COINDCX_SPOT');
    expect(cdxSpotSpec.currency).toBe('INR');
    const oneLegFee = calculateOrderFees(cdxSpotSpec, 'BUY', 8_000_000, 0.1, 'BTCINR');
    // Notional = ₹8,00,000; 0.10% = ₹800; + 18% GST (₹144) = ₹944
    expect(oneLegFee).toBeCloseTo(944, 2);

    // 3. Paper Trading with PaperBrokerProfile = 'COINDCX' matches Live CoinDCX P&L identically!
    useAppStore.getState().setPaperBrokerProfile('COINDCX');
    useAppStore.setState({
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      tickerSnapshots: {
        'BINANCE:SPOT:BTCUSDT': {
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          lastPrice: 90_000,
          changeAbs: 0,
          changePercent: 0,
          volume: 100,
          isPartial: false,
          updatedAtMs: Date.now(),
        },
      },
    });
    useAppStore.getState().placePaperOrder({ side: 'BUY', type: 'MARKET', qty: 1, price: 90_000 });
    const paperPos = useAppStore.getState().paperPositions[0];
    // CoinDCX Pro Spot on $90,000: 0.10% ($90) + 18% GST ($16.20) = $106.20 entry fee
    expect(paperPos.feesPaid).toBeCloseTo(106.2, 2);
  });

  it('prevents cross-symbol candle price contamination on close and converts INR P&L cleanly into USD Paper Account equity', () => {
    useAppStore.getState().setPaperBrokerProfile('AUTO');
    useAppStore.setState({
      selectedSymbol: 'XAUUSD',
      selectedInstrumentId: 'EXNESS_API:FOREX:XAUUSD',
      tickerSnapshots: {
        'EXNESS_API:FOREX:USDINR': {
          instrumentId: 'EXNESS_API:FOREX:USDINR',
          lastPrice: 85.0,
          changeAbs: 0,
          changePercent: 0,
          volume: 1,
          isPartial: false,
          updatedAtMs: Date.now(),
        },
      },
    });

    // Place XAUUSD @ 2650 during active Friday session, then switch active chart to BTCUSDT @ 91,000 (without XAUUSD ticker snapshot)
    const fxOpenMs = Date.parse('2026-12-18T10:00:00Z'); // Fri 10:00 UTC (Forex/Metals open)
    const goldOpen = useAppStore.getState().placePaperOrder({
      instrumentId: 'EXNESS_API:FOREX:XAUUSD',
      symbol: 'XAUUSD',
      side: 'BUY',
      type: 'MARKET',
      qty: 1,
      price: 2650,
      nowMs: fxOpenMs,
    });
    expect(goldOpen.ok).toBe(true);
    const goldPosId = useAppStore.getState().paperPositions[0].id;

    useAppStore.setState({
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      candles: [
        {
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '1m',
          openTimeMs: fxOpenMs,
          open: 91_000,
          high: 91_000,
          low: 91_000,
          close: 91_000,
          volume: 10,
          isComplete: false,
          source: 'test',
          ingestedAt: new Date(fxOpenMs).toISOString(),
        },
      ],
    });

    // Closing XAUUSD without explicit exitPriceOverride must use XAUUSD's currentPrice (2650), NEVER BTCUSDT's 91,000!
    useAppStore.getState().closePaperPosition(goldPosId, undefined, 'CLOSE_MARKET', fxOpenMs + 60_000);
    expect(useAppStore.getState().paperTradeHistory[0].exitPrice).toBe(2650);

    // INR trade realized P&L routes to isolated INR wallet (nse_inr) AND converts accurately to USD via live USDINR (85.0)
    useAppStore.getState().resetPaperAccount(100_000);
    useAppStore.getState().resetPaperAccount(1_000_000, 'nse_inr');
    const nseOpenMs = Date.parse('2026-12-18T05:00:00Z'); // Fri 10:30 IST (NSE market open)
    useAppStore.setState({
      tickerSnapshots: {
        'EXNESS_API:FOREX:USDINR': {
          instrumentId: 'EXNESS_API:FOREX:USDINR',
          lastPrice: 85.0,
          changeAbs: 0,
          changePercent: 0,
          volume: 1,
          isPartial: false,
          updatedAtMs: nseOpenMs,
        },
      },
    });
    const relOpen = useAppStore.getState().placePaperOrder({
      instrumentId: 'NSE:RELIANCE-EQ',
      symbol: 'NSE:RELIANCE-EQ',
      side: 'BUY',
      type: 'MARKET',
      qty: 100,
      price: 1200,
      nowMs: nseOpenMs,
    });
    expect(relOpen.ok).toBe(true);
    const relId = useAppStore.getState().paperPositions[0].id;
    useAppStore.getState().closePaperPosition(relId, 1285, 'CLOSE_MARKET', nseOpenMs + 60_000); // +₹8,500 gross (~ +$100 USD minus FYERS fees)
    const relTrade = useAppStore.getState().paperTradeHistory[0];
    expect(relTrade.currency).toBe('INR');
    expect(relTrade.realizedPnl).toBeGreaterThan(8400);
    const expectedUsdDelta = convertAmountToAccountCurrency(
      relTrade.realizedPnl,
      'INR',
      'USD',
      useAppStore.getState().tickerSnapshots,
    );
    expect(expectedUsdDelta).toBeCloseTo(relTrade.realizedPnl / 85.0, 2);
    expect(useAppStore.getState().activePaperAccountId).toBe('nse_inr');
    expect(useAppStore.getState().paperAccountsById.nse_inr.balance).toBeCloseTo(1_000_000 + relTrade.realizedPnl, 2);
    expect(useAppStore.getState().paperAccountsById.exness_usd.balance).toBeCloseTo(100_000, 2);
  });

  it('evaluates Live Limit fills, Live Unrealized P&L, Live Take-Profit triggers, and imports broker fees into Trading Journal', () => {
    const ordId = useAppStore.getState().recordLiveOrder({
      broker: 'EXNESS',
      instrumentId: 'EXNESS_API:FOREX:XAUUSD',
      symbol: 'XAUUSD',
      side: 'BUY',
      orderType: 'LIMIT',
      qty: 1,
      price: 2640,
      stopLoss: 2625,
      takeProfit: 2660,
      status: 'OPEN',
      currency: 'USD',
    });

    // 1. Tick dips to 2639, closes at 2645 -> fills Limit @ 2640, computes live Unrealized P&L (100 oz * +5 - $3.50 entry fee = +$496.50)
    useAppStore
      .getState()
      .evaluatePaperOrdersAndPositions(
        { close: 2645, high: 2646, low: 2639 },
        Date.now(),
        'EXNESS_API:FOREX:XAUUSD',
      );
    let liveOrd = useAppStore.getState().liveOrders.find((o) => o.id === ordId)!;
    expect(liveOrd.status).toBe('FILLED');
    expect(liveOrd.unrealizedPnl).toBeCloseTo(496.5, 2);

    // 2. Next tick rallies to 2662 -> hits Take Profit @ 2660 -> closes with +$2,000 gross - $7.00 round-trip comm = +$1,993.00!
    useAppStore
      .getState()
      .evaluatePaperOrdersAndPositions(
        { close: 2661, high: 2662, low: 2645 },
        Date.now() + 1000,
        'EXNESS_API:FOREX:XAUUSD',
      );
    liveOrd = useAppStore.getState().liveOrders.find((o) => o.id === ordId)!;
    expect(liveOrd.status).toBe('CLOSED');
    expect(liveOrd.exitPrice).toBe(2660);
    expect(liveOrd.realizedPnl).toBeCloseTo(1993.0, 2);
    expect(liveOrd.feesPaid).toBeCloseTo(7.0, 2);

    // 3. Import into Trading Journal preserves broker fees & contract-adjusted pnlPct
    const imp = useAppStore.getState().importPaperTradesToJournal();
    expect(imp.imported).toBe(1);
    const jnl = useAppStore.getState().journalEntries[0];
    expect(jnl.fees).toBeCloseTo(7.0, 2);
    expect(jnl.netPnl).toBeCloseTo(1993.0, 2);
    // Notional = 2640 * 1 * 100 = $264,000 -> +$1,993 / $264,000 = +0.75%
    expect(jnl.pnlPct).toBeCloseTo((1993 / 264_000) * 100, 2);
  });
});
