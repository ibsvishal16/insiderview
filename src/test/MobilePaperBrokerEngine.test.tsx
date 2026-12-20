import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  filterAndSortWatchlistSymbols,
  MobileTradeAlertsScreen,
  MobileWatchlistScreen,
  type MobilePalette,
} from '../mobile/MobileScreens';
import { MOBILE_DEFAULT_SYMBOLS } from '../mobile/mobileMarketFeed';
import { createDefaultPaperWallets } from '../services/trading/DualPaperAccounts';
import {
  calculateMobileEntryFeeAndMargin,
  evaluateMobilePositionLive,
  type MobilePaperPositionLike,
} from '../services/trading/MobilePaperBrokerEngine';

const TEST_PALETTE: MobilePalette = {
  bg: '#0B0F19',
  surface: '#111827',
  surfaceAlt: '#161F33',
  border: '#1F2937',
  borderStrong: '#334155',
  text: '#E2E8F0',
  textStrong: '#F8FAFC',
  muted: '#94A3B8',
  accent: '#2962FF',
  accentSoft: 'rgba(41,98,255,0.18)',
  accentText: '#60A5FA',
  inputBg: '#0F172A',
  legendBg: 'rgba(11,15,25,0.85)',
  green: '#10B981',
  red: '#EF4444',
};

describe('MobilePaperBrokerEngine — Real Broker P&L, Charges & Continuous Black-Scholes Theta Decay', () => {
  it('computes exact Exness Forex (100k EURUSD, JPY conversion) & Gold (100 oz XAUUSD) P&L with $3.50/lot Raw commission', () => {
    // 1. Exness EURUSD: 1.0 lot (100,000 units), Buy 1.0800 -> Mark 1.0850 = +$500 gross - $7.00 round-trip comm = +$493.00 net
    const eurPos: MobilePaperPositionLike = {
      id: 'ex_eur_1',
      accountId: 'exness_usd',
      currency: 'USD',
      instrumentId: 'EXNESS:FOREX:EURUSD',
      symbol: 'EURUSD',
      side: 'LONG',
      qty: 1.0,
      entryPrice: 1.08,
      openedAtMs: 1_760_000_000_000,
    };
    const eurEval = evaluateMobilePositionLive(eurPos, {
      activeSymbolId: 'EXNESS:FOREX:EURUSD',
      activeLivePrice: 1.085,
      quotes: {},
      nowMs: 1_760_000_060_000,
    });
    expect(eurEval.grossPnl).toBeCloseTo(500, 2);
    expect(eurEval.totalFees).toBeCloseTo(7.0, 2);
    expect(eurEval.netPnl).toBeCloseTo(493.0, 2);
    expect(eurEval.displayMultiplier).toBe(100_000);

    // 2. Exness Gold XAUUSD: 0.1 lot (10 oz), Buy 2650 -> Mark 2660 = +$100 gross - $0.70 comm = +$99.30 net
    const goldPos: MobilePaperPositionLike = {
      id: 'ex_xau_1',
      accountId: 'exness_usd',
      currency: 'USD',
      instrumentId: 'EXNESS:FOREX:XAUUSD',
      symbol: 'XAUUSD',
      side: 'LONG',
      qty: 0.1,
      entryPrice: 2650,
      openedAtMs: 1_760_000_000_000,
    };
    const goldEval = evaluateMobilePositionLive(goldPos, {
      activeSymbolId: 'EXNESS:FOREX:XAUUSD',
      activeLivePrice: 2660,
      quotes: {},
      nowMs: 1_760_000_060_000,
    });
    expect(goldEval.grossPnl).toBeCloseTo(100, 2);
    expect(goldEval.totalFees).toBeCloseTo(0.7, 2);
    expect(goldEval.netPnl).toBeCloseTo(99.3, 2);
    expect(goldEval.displayMultiplier).toBe(100);

    // 3. Exness USDJPY: 1.0 lot, Buy 150.00 -> Mark 151.00 = +100,000 JPY / 151 USDJPY (~$662.25) - $7.00 comm
    const jpyPos: MobilePaperPositionLike = {
      id: 'ex_jpy_1',
      accountId: 'exness_usd',
      currency: 'USD',
      instrumentId: 'EXNESS:FOREX:USDJPY',
      symbol: 'USDJPY',
      side: 'LONG',
      qty: 1.0,
      entryPrice: 150,
      openedAtMs: 1_760_000_000_000,
    };
    const jpyEval = evaluateMobilePositionLive(jpyPos, {
      activeSymbolId: 'EXNESS:FOREX:USDJPY',
      activeLivePrice: 151,
      quotes: {},
      nowMs: 1_760_000_060_000,
    });
    expect(jpyEval.grossPnl).toBeCloseTo(100_000 / 151, 2);
    expect(jpyEval.netPnl).toBeCloseTo(100_000 / 151 - 7.0, 2);
  });

  it('computes exact FYERS NSE Option brokerage (₹20/leg + NSE txn + Sell STT + Buy Stamp + 18% GST) and CoinDCX INR 18% GST fees', () => {
    const t0 = Date.UTC(2026, 11, 15, 4, 0, 0);
    const expiryMs = Date.UTC(2026, 11, 22, 10, 0, 0); // 7 DTE

    // FYERS BANKNIFTY 1 Lot (30 qty): Buy @ ₹800 -> Exit @ ₹900 = +₹3,000 gross minus real FYERS brokerage + statutory taxes
    const bnPos: MobilePaperPositionLike = {
      id: 'nse_bn_1',
      accountId: 'nse_inr',
      currency: 'INR',
      instrumentId: 'NSE_OPT:BANKNIFTY:22DEC2026:64300:PE',
      symbol: 'BANKNIFTY 22 DEC 64300 PE',
      side: 'LONG',
      qty: 30,
      lots: 1,
      lotSize: 30,
      entryPrice: 800,
      openedAtMs: t0,
      optionMeta: {
        provider: 'NSE',
        underlying: 'BANKNIFTY',
        expiry: '22DEC2026',
        strike: 64300,
        side: 'PUT',
        lotSize: 30,
        ltp: 800,
        iv: 18,
        expiryMs,
        entrySpotPrice: 64300,
      },
    };
    const bnEval = evaluateMobilePositionLive(bnPos, {
      activeSymbolId: bnPos.instrumentId,
      activeLivePrice: 900,
      quotes: {},
      nowMs: t0 + 60_000,
    });
    expect(bnEval.accountCurrency).toBe('INR');
    expect(bnEval.grossPnl).toBe(3000);
    // FYERS ₹20 buy + ₹20 sell + 18% GST (~₹47.20) + NSE txn (~₹18) + 0.1% Sell STT (₹27) + Stamp (~₹0.72) => ~₹95-₹105 total!
    expect(bnEval.totalFees).toBeGreaterThan(80);
    expect(bnEval.totalFees).toBeLessThan(125);
    expect(bnEval.netPnl).toBeCloseTo(3000 - bnEval.totalFees, 2);

    // CoinDCX USD-quoted Option converted to INR wallet: Buy 1 @ $1,000 => 0.05% + 18% GST = $0.59 * 84.5 = ₹49.86 entry fee
    const cdxEntry = calculateMobileEntryFeeAndMargin({
      accountId: 'coindcx_usd',
      instrumentId: 'COINDCX_OPT:BTC:22DEC2026:95000:CE',
      symbol: 'BTC 22 DEC 95000 C',
      side: 'LONG',
      price: 1000,
      qty: 1,
      lots: 1,
      lotSize: 1,
      optionMeta: {
        provider: 'COINDCX',
        underlying: 'BTC',
        expiry: '22DEC2026',
        strike: 95000,
        side: 'CALL',
        lotSize: 1,
        ltp: 1000,
        iv: 55,
        expiryMs,
        entrySpotPrice: 95000,
      },
    });
    expect(cdxEntry.accountCurrency).toBe('INR');
    // 0.059% of $1,000 = $0.59 -> converted to INR @ 84.5 = ₹49.86 entry fee
    expect(cdxEntry.entryFee).toBeCloseTo(49.86, 2);
  });

  it('computes accurate CoinDCX INR charges on 0.01 BTC for Futures Taker (0.05%+GST), Futures Limit Maker (0.02%+GST), Short Futures, and Pro Spot (0.10%+GST)', () => {
    const t0 = Date.UTC(2026, 11, 16, 10, 0, 0);
    // 0.01 BTC @ $44,000 -> Notional = $440 * 84.5 = ₹37,180
    // 1. CoinDCX Futures Market (Taker 0.05% + 18% GST = 0.059%/leg -> ₹21.94 entry + ₹21.94 exit = ₹43.88 RT)
    const futTakerPos: MobilePaperPositionLike = {
      id: 'cdx_fut_taker',
      accountId: 'coindcx_usd',
      currency: 'INR',
      instrumentId: 'COINDCX_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      side: 'LONG',
      qty: 0.01,
      entryPrice: 44_000,
      openedAtMs: t0,
    };
    const futTakerEval = evaluateMobilePositionLive(futTakerPos, {
      activeSymbolId: 'COINDCX_FUTURES:BTCUSDT',
      activeLivePrice: 44_000,
      quotes: {},
      nowMs: t0 + 5_000,
    });
    expect(futTakerEval.entryFee).toBeCloseTo(21.94, 1);
    expect(futTakerEval.totalFees).toBeCloseTo(43.88, 1);
    expect(futTakerEval.brokerLabel).toContain('0.05%+GST');

    // 2. CoinDCX Futures Limit (Maker 0.02% + 18% GST = 0.0236% entry -> ₹8.77 entry + ₹21.94 market exit = ₹30.71 RT)
    const futMakerEntry = calculateMobileEntryFeeAndMargin({
      accountId: 'coindcx_usd',
      instrumentId: 'COINDCX_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      side: 'LONG',
      price: 44_000,
      qty: 0.01,
      isMaker: true,
    });
    expect(futMakerEntry.entryFee).toBeCloseTo(8.77, 1);

    // 3. CoinDCX SHORT on Spot symbol routes to Futures/Margin fee schedule (0.05%+GST, ~₹43.88 RT, NOT ₹174)
    const spotShortPos: MobilePaperPositionLike = {
      id: 'cdx_short_1',
      accountId: 'coindcx_usd',
      currency: 'INR',
      instrumentId: 'COINDCX_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      side: 'SHORT',
      qty: 0.01,
      entryPrice: 44_000,
      entryFee: 87.75, // legacy inflated 0.20% fee auto-clamped down!
      openedAtMs: t0,
    };
    const shortEval = evaluateMobilePositionLive(spotShortPos, {
      activeSymbolId: 'COINDCX_SPOT:BTCUSDT',
      activeLivePrice: 44_000,
      quotes: {},
      nowMs: t0 + 5_000,
    });
    expect(shortEval.entryFee).toBeCloseTo(21.94, 1);
    expect(shortEval.totalFees).toBeCloseTo(43.88, 1);

    // 4. CoinDCX Pro Spot LONG (0.10% + 18% GST = 0.118%/leg -> ₹43.87 entry + ₹43.87 exit = ₹87.74 RT)
    const spotLongPos: MobilePaperPositionLike = {
      id: 'cdx_spot_long',
      accountId: 'coindcx_usd',
      currency: 'INR',
      instrumentId: 'COINDCX_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      side: 'LONG',
      qty: 0.01,
      entryPrice: 44_000,
      openedAtMs: t0,
    };
    const spotEval = evaluateMobilePositionLive(spotLongPos, {
      activeSymbolId: 'COINDCX_SPOT:BTCUSDT',
      activeLivePrice: 44_000,
      quotes: {},
      nowMs: t0 + 5_000,
    });
    expect(spotEval.entryFee).toBeCloseTo(43.87, 1);
    expect(spotEval.totalFees).toBeCloseTo(87.74, 1);
    expect(spotEval.brokerLabel).toContain('0.10%+GST');
  });

  it('applies continuous Black-Scholes Theta time decay over holding time (hurts Buyer, profits Seller) and auto-settles at Expiry', () => {
    const t0 = Date.UTC(2026, 11, 15, 4, 0, 0);
    const expiryMs = t0 + 3 * 86_400_000; // 3 days to expiry

    const baseOptMeta = {
      provider: 'NSE' as const,
      underlying: 'NIFTY',
      expiry: '18DEC2026',
      strike: 26000,
      side: 'CALL' as const,
      lotSize: 75,
      ltp: 220,
      iv: 18,
      expiryMs,
      entrySpotPrice: 26000,
    };

    const buyerPos: MobilePaperPositionLike = {
      id: 'opt_buyer',
      accountId: 'nse_inr',
      currency: 'INR',
      instrumentId: 'NSE_OPT:NIFTY:18DEC2026:26000:CE',
      symbol: 'NIFTY 18 DEC 26000 CE',
      side: 'LONG',
      qty: 75,
      lots: 1,
      lotSize: 75,
      entryPrice: 220,
      openedAtMs: t0,
      optionMeta: baseOptMeta,
    };

    const sellerPos: MobilePaperPositionLike = {
      ...buyerPos,
      id: 'opt_seller',
      side: 'SHORT',
    };

    // 1. At entry (t = 0) with unchanged spot -> anchored mark price === exact entryPrice (zero fake jump!)
    const atEntry = evaluateMobilePositionLive(buyerPos, {
      quotes: { 'FYERS:INDEX:NIFTY50': { price: 26000 } },
      nowMs: t0,
    });
    expect(atEntry.markPrice).toBeCloseTo(220, 2);
    expect(atEntry.optionAnalytics?.thetaDecayPnl).toBeCloseTo(0, 2);

    // 2. After 24 hours holding with FLAT spot (26000) -> Theta decays premium noticeably!
    const after1DayBuyer = evaluateMobilePositionLive(buyerPos, {
      quotes: { 'FYERS:INDEX:NIFTY50': { price: 26000 } },
      nowMs: t0 + 86_400_000,
    });
    const after1DaySeller = evaluateMobilePositionLive(sellerPos, {
      quotes: { 'FYERS:INDEX:NIFTY50': { price: 26000 } },
      nowMs: t0 + 86_400_000,
    });

    expect(after1DayBuyer.markPrice).toBeLessThan(220);
    expect(after1DayBuyer.grossPnl).toBeLessThan(0);
    expect(after1DayBuyer.optionAnalytics!.thetaDecayPnl).toBeLessThan(0);
    expect(after1DayBuyer.optionAnalytics!.positionThetaPerDay).toBeLessThan(0);

    // Option Seller profits from the exact same Theta time decay!
    expect(after1DaySeller.grossPnl).toBeGreaterThan(0);
    expect(after1DaySeller.optionAnalytics!.thetaDecayPnl).toBeGreaterThan(0);
    expect(after1DaySeller.optionAnalytics!.positionThetaPerDay).toBeGreaterThan(0);

    // 3. At Expiration:
    // Case A: Spot settles OTM at 25900 -> CALL expires worthless at ₹0.00 (zero exit fees!)
    const expiredOtm = evaluateMobilePositionLive(buyerPos, {
      quotes: { 'FYERS:INDEX:NIFTY50': { price: 25900 } },
      nowMs: expiryMs + 1000,
    });
    expect(expiredOtm.optionAnalytics?.isExpired).toBe(true);
    expect(expiredOtm.markPrice).toBe(0);
    expect(expiredOtm.estExitFee).toBe(0);
    expect(expiredOtm.grossPnl).toBe(-16_500); // -220 * 75

    // Case B: Spot settles ITM at 26400 -> CALL settles at exact intrinsic value ₹400.00 (+₹13,500 gross)
    const expiredItm = evaluateMobilePositionLive(buyerPos, {
      quotes: { 'FYERS:INDEX:NIFTY50': { price: 26400 } },
      nowMs: expiryMs + 1000,
    });
    expect(expiredItm.optionAnalytics?.isExpired).toBe(true);
    expect(expiredItm.markPrice).toBe(400);
    expect(expiredItm.grossPnl).toBe(13_500); // (400 - 220) * 75
  });

  it('displays Gross P&L, Real Broker Fees, and Live Option Time Decay in MobileTradeAlertsScreen', () => {
    const t0 = Date.UTC(2026, 11, 15, 4, 0, 0);
    const expiryMs = t0 + 3 * 86_400_000;
    const nowMs = t0 + 18 * 3_600_000; // 18 hours held

    render(
      <MobileTradeAlertsScreen
        palette={TEST_PALETTE}
        activeSymbol={{
          id: 'FYERS:INDEX:NIFTY50',
          symbol: 'NIFTY50',
          displayName: 'NIFTY 50',
          provider: 'FYERS',
          productType: 'INDEX',
          category: 'INDIAN',
          pricePrecision: 2,
          pipSize: 0.05,
        }}
        livePrice={26000}
        activePaperAccountId="nse_inr"
        onSelectPaperAccount={vi.fn()}
        paperWallets={createDefaultPaperWallets()}
        paperEquity={500_000}
        openUnrealizedPnl={0}
        positions={[
          {
            id: 'pos_ui_opt',
            accountId: 'nse_inr',
            currency: 'INR',
            instrumentId: 'NSE_OPT:NIFTY:18DEC2026:26000:CE',
            symbol: 'NIFTY 18 DEC 26000 CE',
            side: 'LONG',
            qty: 75,
            lots: 1,
            lotSize: 75,
            entryPrice: 220,
            openedAtMs: t0,
            optionMeta: {
              provider: 'NSE',
              underlying: 'NIFTY',
              expiry: '18DEC2026',
              strike: 26000,
              side: 'CALL',
              lotSize: 75,
              ltp: 220,
              iv: 18,
              expiryMs,
              entrySpotPrice: 26000,
            },
          },
        ]}
        closedTrades={[]}
        quotes={{}}
        nowMs={nowMs}
        onClosePosition={vi.fn()}
        onResetPaperAccount={vi.fn()}
        onOpenChartSymbol={vi.fn()}
        alertsCount={0}
        renderAlertsBody={() => null}
      />,
    );

    expect(screen.getByTestId('mobile-account-est-fees')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-pos-fees-pos_ui_opt').textContent).toContain('FYERS/NSE Fees');
    const thetaBar = screen.getByTestId('mobile-pos-theta-pos_ui_opt');
    expect(thetaBar.textContent).toContain('Time Decay:');
    expect(thetaBar.textContent).toContain('Θ');
    expect(thetaBar.textContent).toContain('Δ');
  });

  it('surfaces CoinDCX Futures ahead of Spot and filters CoinDCX Futures vs Spot cleanly in Watchlist', () => {
    const cdxDefaults = MOBILE_DEFAULT_SYMBOLS.filter((s) => s.provider.startsWith('COINDCX'));
    expect(cdxDefaults[0]?.provider).toBe('COINDCX_FUTURES');
    expect(cdxDefaults.some((s) => s.id === 'COINDCX_FUTURES:BTCUSDT')).toBe(true);
    expect(cdxDefaults.some((s) => s.id === 'COINDCX_SPOT:BTCUSDT')).toBe(true);

    const onlyFut = filterAndSortWatchlistSymbols(
      MOBILE_DEFAULT_SYMBOLS,
      {},
      new Set(),
      'COINDCX',
      '',
      'default',
      'FUTURES',
    );
    expect(onlyFut.length).toBeGreaterThanOrEqual(3);
    expect(onlyFut.every((s) => s.provider === 'COINDCX_FUTURES')).toBe(true);

    const onlySpot = filterAndSortWatchlistSymbols(
      MOBILE_DEFAULT_SYMBOLS,
      {},
      new Set(),
      'COINDCX',
      '',
      'default',
      'SPOT',
    );
    expect(onlySpot.length).toBeGreaterThanOrEqual(2);
    expect(onlySpot.every((s) => s.provider === 'COINDCX_SPOT')).toBe(true);

    render(
      <MobileWatchlistScreen
        palette={TEST_PALETTE}
        symbols={MOBILE_DEFAULT_SYMBOLS}
        activeInstrumentId="COINDCX_FUTURES:BTCUSDT"
        quotes={{}}
        favorites={[]}
        onToggleFavorite={vi.fn()}
        onSelectSymbol={vi.fn()}
        onRefreshQuotes={vi.fn()}
      />,
    );

    // Tap CoinDCX tab -> Futures | Spot sub-filter bar appears
    fireEvent.click(screen.getByRole('button', { name: 'CoinDCX' }));
    expect(screen.getByTestId('mobile-wl-segment-bar')).toBeInTheDocument();

    // Tap Futures -> ONLY CoinDCX Futures rows render
    fireEvent.click(screen.getByTestId('mobile-wl-segment-FUTURES'));
    expect(screen.getByTestId('mobile-wl-row-COINDCX_FUTURES:BTCUSDT')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-wl-row-COINDCX_SPOT:BTCUSDT')).not.toBeInTheDocument();

    // Tap Spot -> ONLY CoinDCX Spot rows render
    fireEvent.click(screen.getByTestId('mobile-wl-segment-SPOT'));
    expect(screen.getByTestId('mobile-wl-row-COINDCX_SPOT:BTCUSDT')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-wl-row-COINDCX_FUTURES:BTCUSDT')).not.toBeInTheDocument();
  });
});
