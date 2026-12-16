import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  KeyRound,
  RefreshCw,
  Settings,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import {
  fetchCoinDcxInstrumentSpecClient,
  type CoinDcxInstrumentSpec,
  type CoinDcxLiveAccount,
  type CoinDcxLiveStatus,
  type CoinDcxMarginCurrency,
  type CoinDcxMarginMode,
  type CoinDcxMarketType,
} from '../services/coindcxLiveClient';
import { computeCoinDcxOrderAudit, countStepDecimals } from '../services/trading/CoinDcxRealMath';
import { useSheetSwipeDismiss } from './useSheetSwipeDismiss';
import type { MobilePalette } from './MobileScreens';

export interface MobileCoinDcxOrderConfirmRequest {
  marketType: CoinDcxMarketType;
  symbol: string;
  pair?: string;
  side: 'BUY' | 'SELL';
  orderType: 'MARKET' | 'LIMIT';
  quantity: number;
  price: number;
  pricePrecision: number;
  slPrice?: number | null;
  tpPrice?: number | null;
}

const CANDIDATE_LEVERAGE_STEPS = [1, 2, 3, 4, 5, 7, 10, 15, 20, 25, 35, 50, 75, 100] as const;

/**
 * Generates clean preset leverage pills tailored strictly to that exact CoinDCX script's
 * live `maxLeverageAllowed` (e.g. SOL 5x -> [1,2,3,4,5], BTC 20x -> [1,2,5,10,15,20], BNB 25x -> [1,2,5,10,15,20,25]).
 */
export function buildDynamicCoinDcxLeveragePresets(maxLeverage: number): number[] {
  const maxInt = Math.max(1, Math.min(200, Math.floor(Number(maxLeverage) || 1)));
  let pool: number[];
  if (maxInt <= 5) {
    pool = [1, 2, 3, 4, 5].filter((v) => v <= maxInt);
  } else if (maxInt <= 12) {
    pool = [1, 2, 3, 5, 7, 10, 12].filter((v) => v <= maxInt);
  } else if (maxInt <= 25) {
    pool = [1, 2, 5, 10, 15, 20, 25].filter((v) => v <= maxInt);
  } else if (maxInt <= 50) {
    pool = [1, 2, 5, 10, 20, 25, 35, 50].filter((v) => v <= maxInt);
  } else {
    pool = [1, 2, 5, 10, 20, 25, 50, 75, 100].filter((v) => v <= maxInt);
  }
  if (!pool.includes(maxInt)) {
    pool = [...pool.filter((v) => v < maxInt), maxInt];
  }
  // Keep at most 9 cleanly spaced buttons ending on exact maxInt
  if (pool.length > 9) {
    pool = [...pool.slice(0, 8), maxInt];
  }
  return Array.from(new Set(pool)).sort((a, b) => a - b);
}

void CANDIDATE_LEVERAGE_STEPS;

function currencySymbol(ccy: string): string {
  return ccy.toUpperCase() === 'INR' ? '₹' : '$';
}

function formatCoinDcxPrice(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '0.00';
  if (v >= 100) return v.toFixed(2);
  if (v >= 1) return v.toFixed(4);
  if (v >= 0.01) return v.toFixed(5);
  return v.toFixed(6);
}

export const MobileCoinDcxOrderConfirmModal: React.FC<{
  request: MobileCoinDcxOrderConfirmRequest | null;
  palette: MobilePalette;
  workerUrl?: string;
  authToken?: string | null;
  account?: CoinDcxLiveAccount | null;
  defaultMarginCurrency: CoinDcxMarginCurrency;
  defaultLeverage: number;
  defaultMarginMode?: CoinDcxMarginMode;
  /** Optional preloaded live spec (also used in unit tests) */
  initialSpec?: CoinDcxInstrumentSpec | null;
  submitting: boolean;
  onConfirm: (opts: {
    marginCurrency: CoinDcxMarginCurrency;
    marginMode: CoinDcxMarginMode;
    leverage: number;
    quantity: number;
    clientOrderId: string;
  }) => void;
  onClose: () => void;
}> = memo(({
  request,
  palette: P,
  workerUrl,
  authToken,
  account = null,
  defaultMarginCurrency,
  defaultLeverage,
  defaultMarginMode = 'isolated',
  initialSpec = null,
  submitting,
  onConfirm,
  onClose,
}) => {
  const [marginCurrency, setMarginCurrency] = useState<CoinDcxMarginCurrency>(defaultMarginCurrency);
  const [marginMode, setMarginMode] = useState<CoinDcxMarginMode>(defaultMarginMode);
  const [leverage, setLeverage] = useState<number>(defaultLeverage);
  const [qtyDraft, setQtyDraft] = useState<string>('');
  const [liveSpec, setLiveSpec] = useState<CoinDcxInstrumentSpec | null>(initialSpec);
  const [loadingSpec, setLoadingSpec] = useState(false);
  const clientOrderIdRef = useRef<string>('');

  const sheetSwipe = useSheetSwipeDismiss(onClose, {
    resetKey: `${request?.symbol}:${request?.side}:${request?.quantity}`,
  });

  useEffect(() => {
    if (!request) return;
    setMarginCurrency(defaultMarginCurrency);
    setMarginMode(defaultMarginMode);
    const initMaxLev =
      initialSpec && initialSpec.marketType === 'FUTURES'
        ? Math.max(1, Math.floor(request.side === 'BUY' ? initialSpec.maxLeverageLong : initialSpec.maxLeverageShort))
        : 100;
    setLeverage(Math.min(initMaxLev, Math.max(1, defaultLeverage)));
    setQtyDraft(String(request.quantity));
    setLiveSpec(initialSpec);
    clientOrderIdRef.current = `iv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`.slice(0, 36);
  }, [request, defaultMarginCurrency, defaultMarginMode, defaultLeverage, initialSpec]);

  // Regenerate idempotent clientOrderId whenever user edits parameters inside the modal
  useEffect(() => {
    if (!request) return;
    clientOrderIdRef.current = `iv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`.slice(0, 36);
  }, [request, qtyDraft, leverage, marginCurrency, marginMode]);

  useEffect(() => {
    if (!request || !workerUrl || !authToken) return;
    if (initialSpec && initialSpec.marginCurrency === marginCurrency) {
      const maxLev = Math.max(1, Math.floor(request.side === 'BUY' ? initialSpec.maxLeverageLong : initialSpec.maxLeverageShort));
      setLiveSpec(initialSpec);
      setLeverage((prev) => Math.min(maxLev, Math.max(1, prev)));
      setLoadingSpec(false);
      return;
    }
    let active = true;
    setLiveSpec(null);
    setLoadingSpec(true);
    void fetchCoinDcxInstrumentSpecClient(workerUrl, authToken, {
      marketType: request.marketType,
      symbol: request.symbol,
      pair: request.pair,
      marginCurrency,
    })
      .then((sp) => {
        if (!active || !sp) return;
        setLiveSpec(sp);
        const maxLev = Math.max(1, Math.floor(request.side === 'BUY' ? sp.maxLeverageLong : sp.maxLeverageShort));
        setLeverage((prev) => Math.min(maxLev, Math.max(1, prev)));
      })
      .finally(() => {
        if (active) setLoadingSpec(false);
      });
    return () => {
      active = false;
    };
  }, [request, initialSpec, workerUrl, authToken, marginCurrency]);

  const parsedQty = useMemo(() => {
    const n = Number(qtyDraft);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [qtyDraft]);

  const effectiveSpec: CoinDcxInstrumentSpec | null = useMemo(() => {
    if (!request) return null;
    if (liveSpec) return liveSpec;
    const isFut = request.marketType === 'FUTURES';
    const inferredQuote = isFut
      ? 'USDT'
      : request.symbol.toUpperCase().endsWith('INR')
        ? 'INR'
        : 'USDT';
    const inferredBase = request.symbol
      .toUpperCase()
      .replace(/^B-/, '')
      .replace(/(?:_?USDT|_?INR)$/i, '') || request.symbol;
    return {
      marketType: request.marketType,
      pair: request.pair || request.symbol,
      symbol: request.symbol,
      status: 'active',
      exitOnly: false,
      quoteCurrency: inferredQuote,
      baseCurrency: inferredBase,
      marginCurrency,
      usdtInrConversionRate: account?.usdtInrRate ?? null,
      livePrice: request.price,
      liveMarkPrice: request.price,
      minQuantity: isFut ? 0.001 : 0.00001,
      maxQuantity: 100_000,
      maxMarketOrderQuantity: null,
      quantityIncrement: isFut ? 0.001 : 0.00001,
      priceIncrement: Math.pow(10, -Math.max(0, Math.min(6, request.pricePrecision))),
      minPrice: 0,
      maxPrice: 0,
      minNotional: isFut ? 10 : inferredQuote === 'INR' ? 100 : 5,
      maxLeverageLong: isFut ? 100 : 1,
      maxLeverageShort: isFut ? 100 : 1,
      makerFeePct: isFut ? 0.0236 : inferredQuote === 'INR' ? 0.59 : 0.2006,
      takerFeePct: isFut ? 0.059 : inferredQuote === 'INR' ? 0.59 : 0.2006,
      safetyPercentage: isFut ? 1.5 : 0,
      liquidationFeePct: isFut ? 1.0 : 0,
      source: 'FALLBACK',
    };
  }, [request, liveSpec, marginCurrency, account?.usdtInrRate]);

  const { availableWalletBalance, availableBaseBalance } = useMemo(() => {
    if (!request || !account || !account.connected || !effectiveSpec) {
      return { availableWalletBalance: null as number | null, availableBaseBalance: null as number | null };
    }
    if (request.marketType === 'FUTURES') {
      const w = account.futuresWallets.find((x) => x.currency.toUpperCase() === marginCurrency);
      // When futuresWallets loaded cleanly, a missing currency wallet means 0 balance (never bypass balance guard!)
      const hasAnyWalletData = account.futuresWallets.length > 0 || !account.warnings.some((warn) => /Futures wallets/i.test(warn));
      return {
        availableWalletBalance: w ? w.balance : hasAnyWalletData ? 0 : null,
        availableBaseBalance: null,
      };
    }
    const hasSpotData = account.spotBalances.length > 0 || !account.warnings.some((warn) => /Spot balances/i.test(warn));
    const quoteBal = account.spotBalances.find((x) => x.currency.toUpperCase() === effectiveSpec.quoteCurrency);
    const baseBal = account.spotBalances.find((x) => x.currency.toUpperCase() === effectiveSpec.baseCurrency);
    return {
      availableWalletBalance: quoteBal ? quoteBal.available : hasSpotData ? 0 : null,
      availableBaseBalance: baseBal ? baseBal.available : hasSpotData ? 0 : null,
    };
  }, [request, account, effectiveSpec, marginCurrency]);

  const audit = useMemo(() => {
    if (!request || !effectiveSpec) return null;
    return computeCoinDcxOrderAudit({
      spec: effectiveSpec,
      side: request.side,
      orderType: request.orderType,
      quantity: parsedQty,
      price: request.price,
      leverage,
      marginCurrency,
      marginMode,
      slPrice: request.slPrice ?? null,
      tpPrice: request.tpPrice ?? null,
      availableWalletBalance,
      availableBaseBalance,
    });
  }, [request, effectiveSpec, parsedQty, leverage, marginCurrency, marginMode, availableWalletBalance, availableBaseBalance]);

  if (!request || !effectiveSpec || !audit) return null;

  const isBuy = request.side === 'BUY';
  const isFutures = request.marketType === 'FUTURES';
  const wSym = currencySymbol(audit.walletCurrency);
  const qSym = currencySymbol(effectiveSpec.quoteCurrency);
  const canConfirm = !submitting && !loadingSpec && audit.valid;
  const dynamicLeveragePresets = useMemo(
    () => buildDynamicCoinDcxLeveragePresets(audit.maxLeverageAllowed),
    [audit.maxLeverageAllowed],
  );

  return (
    <div
      data-testid="mobile-coindcx-order-confirm-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Confirm Live CoinDCX Real Money Order"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        backgroundColor: 'rgba(2, 6, 23, 0.78)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 480,
          maxHeight: '90dvh',
          overflowY: 'auto',
          borderTopLeftRadius: 18,
          borderTopRightRadius: 18,
          backgroundColor: P.surface,
          borderTop: '2px solid #F59E0B',
          boxShadow: '0 -12px 32px rgba(0,0,0,0.5)',
          padding: '8px 14px calc(16px + env(safe-area-inset-bottom, 0px))',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          ...sheetSwipe.dragStyle,
        }}
      >
        <div
          {...sheetSwipe.handleTouchHandlers}
          style={{ display: 'flex', justifyContent: 'center', padding: '4px 0', touchAction: 'none' }}
        >
          <div style={{ width: 38, height: 4, borderRadius: 99, backgroundColor: P.borderStrong }} />
        </div>

        {/* Warning Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '8px 10px',
            borderRadius: 10,
            backgroundColor: 'rgba(245,158,11,0.14)',
            border: '1px solid rgba(245,158,11,0.45)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <AlertTriangle size={16} color="#F59E0B" />
            <div>
              <div style={{ fontSize: 12, fontWeight: 900, color: '#F59E0B', letterSpacing: '0.03em' }}>
                REAL COINDCX ORDER · LIVE FUNDS
              </div>
              <div style={{ fontSize: 10.5, color: P.text }}>
                {loadingSpec
                  ? 'Fetching live CoinDCX rules & FX rate...'
                  : effectiveSpec.source === 'COINDCX_LIVE_SPEC'
                    ? `Live Spec Verified · Min ${effectiveSpec.minQuantity} · Step ${effectiveSpec.quantityIncrement}${audit.fxRateApplied > 1 ? ` · ₹${audit.fxRateApplied}/USDT` : ''}`
                    : 'Verify quantities carefully before executing'}
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            style={{
              width: 28,
              height: 28,
              borderRadius: 7,
              border: `1px solid ${P.borderStrong}`,
              backgroundColor: P.surfaceAlt,
              color: P.text,
              display: 'grid',
              placeItems: 'center',
              cursor: 'pointer',
            }}
          >
            <X size={14} />
          </button>
        </div>

        {/* Contract + Editable Quantity */}
        <div
          style={{
            padding: 11,
            borderRadius: 12,
            backgroundColor: P.inputBg,
            border: `1px solid ${P.border}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 900, color: P.textStrong }}>
                {effectiveSpec.pair}
              </div>
              <div style={{ fontSize: 10, color: '#F59E0B', fontWeight: 700 }}>
                {isFutures
                  ? `CoinDCX Futures · ${audit.marginMode.toUpperCase()} · ${audit.effectiveLeverage}x`
                  : `CoinDCX Spot (${effectiveSpec.quoteCurrency})`}
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 13.5, fontWeight: 900, color: isBuy ? P.green : P.red }}>
                {request.side} · {request.orderType}
              </div>
              <div style={{ fontSize: 11, color: P.textStrong, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                @ {qSym}
                {audit.quantizedPrice.toFixed(request.pricePrecision)}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, borderTop: `1px solid ${P.border}`, paddingTop: 7 }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: P.muted }}>
              Quantity ({effectiveSpec.baseCurrency})
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <input
                type="number"
                step="any"
                min={effectiveSpec.minQuantity}
                data-testid="mobile-coindcx-confirm-qty-input"
                value={qtyDraft}
                onChange={(e) => setQtyDraft(e.target.value)}
                style={{
                  width: 96,
                  padding: '5px 8px',
                  borderRadius: 7,
                  border: `1px solid ${P.borderStrong}`,
                  backgroundColor: P.surface,
                  color: P.textStrong,
                  fontSize: 12,
                  fontWeight: 800,
                  textAlign: 'right',
                  fontVariantNumeric: 'tabular-nums',
                }}
              />
              {effectiveSpec.minNotional > 0 && audit.quantizedPrice > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const minByNotional = effectiveSpec.minNotional / audit.quantizedPrice;
                    const step = Math.max(effectiveSpec.quantityIncrement, 1e-8);
                    const stepDec = countStepDecimals(step);
                    const rawMin = Math.max(effectiveSpec.minQuantity, Math.ceil(minByNotional / step) * step);
                    setQtyDraft(String(Number(rawMin.toFixed(stepDec))));
                  }}
                  style={{
                    padding: '5px 7px',
                    borderRadius: 7,
                    border: `1px solid ${P.borderStrong}`,
                    backgroundColor: P.surfaceAlt,
                    color: P.accentText,
                    fontSize: 10,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  Min
                </button>
              )}
            </div>
          </div>

          {/* Exact Audited Financial Breakdown */}
          <div
            data-testid="mobile-coindcx-audit-breakdown"
            style={{
              borderTop: `1px solid ${P.border}`,
              paddingTop: 8,
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '6px 10px',
              fontSize: 11,
            }}
          >
            <div>
              <div style={{ fontSize: 9.5, color: P.muted }}>Order Value</div>
              <div style={{ fontWeight: 800, color: P.textStrong, fontVariantNumeric: 'tabular-nums' }}>
                {qSym}
                {audit.notionalQuote.toFixed(2)}
                {audit.fxRateApplied > 1 ? ` (₹${audit.notionalWallet.toFixed(0)})` : ''}
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 9.5, color: P.muted }}>
                {isFutures ? `Initial Margin (${audit.effectiveLeverage}x)` : isBuy ? 'Spot Cost' : 'Sell Qty'}
              </div>
              <div
                data-testid="mobile-coindcx-audit-margin"
                style={{ fontWeight: 900, color: '#F59E0B', fontVariantNumeric: 'tabular-nums' }}
              >
                {isFutures || isBuy
                  ? `${wSym}${audit.initialMarginWallet.toFixed(2)}`
                  : `${audit.quantizedQty} ${effectiveSpec.baseCurrency}`}
              </div>
            </div>

            <div>
              <div style={{ fontSize: 9.5, color: P.muted }}>
                Est. CoinDCX Fee ({audit.feeRatePct.toFixed(4)}% incl. GST)
              </div>
              <div style={{ fontWeight: 700, color: P.text, fontVariantNumeric: 'tabular-nums' }}>
                {wSym}
                {audit.estEntryFeeWallet.toFixed(2)}
                {audit.estSpotSellTdsWallet > 0 ? ` + TDS ${wSym}${audit.estSpotSellTdsWallet.toFixed(2)}` : ''}
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 9.5, color: P.muted }}>
                Available {isFutures ? `${marginCurrency} Futures` : isBuy ? effectiveSpec.quoteCurrency : effectiveSpec.baseCurrency}
              </div>
              <div style={{ fontWeight: 800, color: P.textStrong, fontVariantNumeric: 'tabular-nums' }}>
                {isFutures || isBuy
                  ? availableWalletBalance !== null
                    ? `${wSym}${availableWalletBalance.toFixed(2)}`
                    : '—'
                  : availableBaseBalance !== null
                    ? `${availableBaseBalance} ${effectiveSpec.baseCurrency}`
                    : '—'}
              </div>
            </div>

            {isFutures && audit.estLiquidationPrice !== null && (
              <>
                <div>
                  <div style={{ fontSize: 9.5, color: P.muted }}>
                    {audit.marginMode === 'crossed' ? 'Est. Liquidation (Cross ≈)' : 'Est. Liquidation (Isolated)'}
                  </div>
                  <div
                    data-testid="mobile-coindcx-audit-liq"
                    style={{ fontWeight: 800, color: P.red, fontVariantNumeric: 'tabular-nums' }}
                  >
                    {audit.marginMode === 'crossed'
                      ? 'Shared Wallet'
                      : `${qSym}${audit.estLiquidationPrice.toFixed(request.pricePrecision)}`}
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 9.5, color: P.muted }}>Total Wallet Needed</div>
                  <div style={{ fontWeight: 900, color: P.textStrong, fontVariantNumeric: 'tabular-nums' }}>
                    {wSym}
                    {audit.totalRequiredWallet.toFixed(2)}
                  </div>
                </div>
              </>
            )}

            {(audit.quantizedSl !== null || audit.quantizedTp !== null) && (
              <div
                style={{
                  gridColumn: '1 / -1',
                  borderTop: `1px solid ${P.border}`,
                  paddingTop: 6,
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 10.5,
                  fontWeight: 700,
                }}
              >
                <span style={{ color: P.red }}>
                  SL: {audit.quantizedSl !== null ? `${qSym}${audit.quantizedSl}` : '—'}
                  {audit.estSlPnlWallet !== null ? ` (${audit.estSlPnlWallet >= 0 ? '+' : ''}${wSym}${audit.estSlPnlWallet.toFixed(2)})` : ''}
                </span>
                <span style={{ color: P.green }}>
                  TP: {audit.quantizedTp !== null ? `${qSym}${audit.quantizedTp}` : '—'}
                  {audit.estTpPnlWallet !== null ? ` (${audit.estTpPnlWallet >= 0 ? '+' : ''}${wSym}${audit.estTpPnlWallet.toFixed(2)})` : ''}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Futures Controls: Margin Wallet, Margin Mode (Isolated vs Cross), Dynamic Max Leverage */}
        {isFutures && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <div style={{ display: 'inline-flex', gap: 4 }}>
                {(['INR', 'USDT'] as const).map((ccy) => {
                  const active = marginCurrency === ccy;
                  return (
                    <button
                      key={ccy}
                      type="button"
                      data-testid={`mobile-coindcx-confirm-ccy-${ccy}`}
                      onClick={() => setMarginCurrency(ccy)}
                      style={{
                        padding: '4px 9px',
                        borderRadius: 7,
                        border: `1px solid ${active ? '#F59E0B' : P.borderStrong}`,
                        backgroundColor: active ? 'rgba(245,158,11,0.18)' : P.inputBg,
                        color: active ? '#F59E0B' : P.text,
                        fontSize: 10.5,
                        fontWeight: 800,
                        cursor: 'pointer',
                      }}
                    >
                      {ccy === 'INR' ? '₹ INR' : '$ USDT'}
                    </button>
                  );
                })}
              </div>

              <div style={{ display: 'inline-flex', gap: 4 }}>
                {(['isolated', 'crossed'] as const).map((mm) => {
                  const active = marginMode === mm;
                  return (
                    <button
                      key={mm}
                      type="button"
                      data-testid={`mobile-coindcx-confirm-mode-${mm}`}
                      onClick={() => setMarginMode(mm)}
                      style={{
                        padding: '4px 9px',
                        borderRadius: 7,
                        border: `1px solid ${active ? '#F59E0B' : P.borderStrong}`,
                        backgroundColor: active ? 'rgba(245,158,11,0.18)' : P.inputBg,
                        color: active ? '#F59E0B' : P.text,
                        fontSize: 10.5,
                        fontWeight: 800,
                        cursor: 'pointer',
                      }}
                    >
                      {mm === 'isolated' ? 'Isolated' : 'Cross'}
                    </button>
                  );
                })}
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 10.5 }}>
              <span data-testid="mobile-coindcx-pair-max-lev" style={{ color: P.muted, fontWeight: 700 }}>
                {loadingSpec
                  ? `Checking ${effectiveSpec.pair} max leverage...`
                  : `${effectiveSpec.pair} Max: ${audit.maxLeverageAllowed}x${
                      effectiveSpec.maxLeverageLong !== effectiveSpec.maxLeverageShort
                        ? ` (L ${Math.floor(effectiveSpec.maxLeverageLong)}x / S ${Math.floor(effectiveSpec.maxLeverageShort)}x)`
                        : ''
                    }`}
              </span>
              <span style={{ color: '#F59E0B', fontWeight: 900 }}>{audit.effectiveLeverage}x</span>
            </div>

            <input
              type="range"
              aria-label="Order Leverage"
              data-testid="mobile-coindcx-confirm-lev-slider"
              disabled={loadingSpec || audit.maxLeverageAllowed <= 1}
              min={1}
              max={Math.max(1, audit.maxLeverageAllowed)}
              step={1}
              value={Math.min(Math.max(1, leverage), Math.max(1, audit.maxLeverageAllowed))}
              onChange={(e) => {
                const next = Math.round(Number(e.target.value) || 1);
                setLeverage(Math.min(Math.max(1, audit.maxLeverageAllowed), Math.max(1, next)));
              }}
              style={{ width: '100%', accentColor: '#F59E0B', cursor: loadingSpec ? 'wait' : 'pointer' }}
            />

            <div
              data-testid="mobile-coindcx-confirm-lev-presets"
              style={{
                display: 'grid',
                gridTemplateColumns: `repeat(${Math.max(1, dynamicLeveragePresets.length)}, 1fr)`,
                gap: 4,
              }}
            >
              {dynamicLeveragePresets.map((lv) => {
                const active = audit.effectiveLeverage === lv;
                return (
                  <button
                    key={lv}
                    type="button"
                    disabled={loadingSpec}
                    onClick={() => setLeverage(lv)}
                    style={{
                      padding: '5px 2px',
                      borderRadius: 7,
                      border: `1px solid ${active ? '#F59E0B' : P.border}`,
                      backgroundColor: active ? 'rgba(245,158,11,0.18)' : P.inputBg,
                      color: active ? '#F59E0B' : P.text,
                      opacity: loadingSpec ? 0.5 : 1,
                      fontSize: 10.5,
                      fontWeight: 800,
                      cursor: loadingSpec ? 'wait' : 'pointer',
                    }}
                  >
                    {lv}x
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Hard Blocking Errors */}
        {audit.blockingErrors.length > 0 && (
          <div
            data-testid="mobile-coindcx-audit-errors"
            style={{
              padding: '8px 10px',
              borderRadius: 9,
              backgroundColor: 'rgba(239,68,68,0.14)',
              border: '1px solid rgba(239,68,68,0.45)',
              color: P.red,
              fontSize: 11,
              fontWeight: 700,
              lineHeight: 1.4,
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
            }}
          >
            {audit.blockingErrors.map((err, i) => (
              <div key={i}>• {err}</div>
            ))}
          </div>
        )}

        {/* Non-blocking Warnings */}
        {audit.warnings.length > 0 && (
          <div
            data-testid="mobile-coindcx-audit-warnings"
            style={{
              padding: '7px 10px',
              borderRadius: 9,
              backgroundColor: 'rgba(245,158,11,0.10)',
              border: '1px solid rgba(245,158,11,0.35)',
              color: '#F59E0B',
              fontSize: 10.5,
              fontWeight: 600,
              lineHeight: 1.35,
            }}
          >
            {audit.warnings.join(' · ')}
          </div>
        )}

        {/* Confirm / Cancel */}
        <div style={{ display: 'flex', gap: 8, marginTop: 2 }}>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            style={{
              padding: '11px 14px',
              borderRadius: 10,
              border: `1px solid ${P.borderStrong}`,
              backgroundColor: P.surfaceAlt,
              color: P.text,
              fontSize: 12.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="mobile-coindcx-confirm-real-order-btn"
            disabled={!canConfirm}
            onClick={() =>
              onConfirm({
                marginCurrency,
                marginMode,
                leverage: audit.effectiveLeverage,
                quantity: audit.quantizedQty,
                clientOrderId: clientOrderIdRef.current || `iv_${Date.now().toString(36)}`,
              })
            }
            style={{
              flex: 1,
              padding: '11px 14px',
              borderRadius: 10,
              border: 'none',
              backgroundColor: isBuy ? '#10B981' : '#EF4444',
              color: '#FFFFFF',
              fontSize: 12.5,
              fontWeight: 900,
              cursor: canConfirm ? 'pointer' : 'not-allowed',
              opacity: canConfirm ? 1 : 0.45,
            }}
          >
            {submitting
              ? 'Sending to CoinDCX...'
              : loadingSpec
                ? 'Loading CoinDCX Rules...'
                : `Confirm REAL ${request.side} (${audit.quantizedQty})`}
          </button>
        </div>
      </div>
    </div>
  );
});

export const MobileCoinDcxLivePanel: React.FC<{
  palette: MobilePalette;
  isSignedIn: boolean;
  status: CoinDcxLiveStatus | null;
  account: CoinDcxLiveAccount | null;
  loading: boolean;
  onRefresh: () => void;
  onOpenConnectModal: () => void;
  onExitPosition: (positionId: string) => void;
  onCancelOrder: (orderId: string, marketType: CoinDcxMarketType) => void;
}> = memo(({
  palette: P,
  isSignedIn,
  status,
  account,
  loading,
  onRefresh,
  onOpenConnectModal,
  onExitPosition,
  onCancelOrder,
}) => {
  const [confirmExitId, setConfirmExitId] = useState<string | null>(null);

  if (!isSignedIn) {
    return (
      <div
        data-testid="mobile-coindcx-live-signin-card"
        style={{
          padding: 16,
          borderRadius: 12,
          backgroundColor: P.surface,
          border: `1px solid ${P.border}`,
          textAlign: 'center',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <ShieldAlert size={22} color="#F59E0B" />
        <div style={{ fontSize: 13.5, fontWeight: 800, color: P.textStrong }}>
          Sign In Required for CoinDCX Live API
        </div>
        <div style={{ fontSize: 11.5, color: P.muted, lineHeight: 1.45 }}>
          Sign in from the Menu tab first so your CoinDCX API Key &amp; Secret stay AES-256-GCM encrypted in your
          private cloud vault.
        </div>
      </div>
    );
  }

  if (!status?.connected) {
    return (
      <div
        data-testid="mobile-coindcx-live-connect-card"
        style={{
          padding: 16,
          borderRadius: 14,
          background: 'linear-gradient(135deg, rgba(245,158,11,0.14), rgba(15,23,42,0.16))',
          border: '1px solid rgba(245,158,11,0.4)',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <KeyRound size={20} color="#F59E0B" />
          <div>
            <div style={{ fontSize: 14, fontWeight: 900, color: P.textStrong }}>
              Connect CoinDCX Live Trading
            </div>
            <div style={{ fontSize: 11, color: P.muted }}>
              Trade Real CoinDCX Spot &amp; Perpetual Futures directly from chart
            </div>
          </div>
        </div>
        <div style={{ fontSize: 11, color: P.text, lineHeight: 1.45 }}>
          • Real INR &amp; USDT Futures Wallets, live Mark P&amp;L &amp; Active Orders sync<br />
          • Live CoinDCX instrument step/margin/FX validation &amp; Isolated/Cross modes<br />
          • Always disable Withdrawals on your CoinDCX API key
        </div>
        <button
          type="button"
          data-testid="mobile-coindcx-live-open-connect-btn"
          onClick={onOpenConnectModal}
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            border: 'none',
            backgroundColor: '#F59E0B',
            color: '#0B0F19',
            fontSize: 12.5,
            fontWeight: 900,
            cursor: 'pointer',
          }}
        >
          Connect CoinDCX API Key
        </button>
      </div>
    );
  }

  const futuresWallets = account?.futuresWallets ?? [];
  const spotBalances = account?.spotBalances ?? [];
  const positions = account?.positions ?? [];
  const orders = account?.orders ?? [];

  return (
    <div data-testid="mobile-coindcx-live-dashboard" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Live Account Status & Wallet Card */}
      <div
        style={{
          padding: 13,
          borderRadius: 12,
          background: 'linear-gradient(135deg, rgba(245,158,11,0.16), rgba(15,23,42,0.18))',
          border: '1px solid rgba(245,158,11,0.45)',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 12.5, fontWeight: 900, color: '#F59E0B', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Wallet size={14} />
              <span>COINDCX LIVE ACCOUNT</span>
            </div>
            <div style={{ fontSize: 10.5, color: P.muted, marginTop: 1 }}>
              {status.clientLabel || status.maskedKey} · {status.defaultMarginCurrency} {status.defaultMarginMode?.toUpperCase() || 'ISOLATED'} {status.defaultLeverage}x
              {account?.usdtInrRate ? ` · ₹${account.usdtInrRate}/USDT` : ''}
            </div>
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              data-testid="mobile-coindcx-refresh-btn"
              disabled={loading}
              onClick={onRefresh}
              style={{
                padding: '5px 8px',
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surface,
                color: P.text,
                fontSize: 10.5,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                cursor: loading ? 'wait' : 'pointer',
              }}
            >
              <RefreshCw size={11} />
              {loading ? 'Syncing' : 'Refresh'}
            </button>
            <button
              type="button"
              data-testid="mobile-coindcx-settings-btn"
              onClick={onOpenConnectModal}
              style={{
                width: 28,
                height: 28,
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surface,
                color: P.text,
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
              }}
              aria-label="CoinDCX API Settings"
            >
              <Settings size={13} />
            </button>
          </div>
        </div>

        {/* Futures Margin Wallets */}
        <div>
          <div style={{ fontSize: 10, fontWeight: 800, color: P.muted, marginBottom: 5 }}>
            FUTURES MARGIN WALLETS
          </div>
          {futuresWallets.length === 0 ? (
            <div style={{ fontSize: 11, color: P.muted }}>
              {loading ? 'Loading Futures wallets...' : 'No active Futures margin wallet found.'}
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 7 }}>
              {futuresWallets.map((w) => (
                <div
                  key={w.id}
                  style={{
                    padding: '8px 9px',
                    borderRadius: 9,
                    backgroundColor: P.surface,
                    border: `1px solid ${P.border}`,
                  }}
                >
                  <div style={{ fontSize: 10, fontWeight: 800, color: '#F59E0B' }}>{w.currency} Futures</div>
                  <div style={{ fontSize: 14, fontWeight: 900, color: P.textStrong, fontVariantNumeric: 'tabular-nums' }}>
                    {currencySymbol(w.currency)}
                    {w.balance.toFixed(2)}
                  </div>
                  <div style={{ fontSize: 9.5, color: P.muted }}>
                    Locked: {currencySymbol(w.currency)}
                    {(w.lockedBalance + w.crossUserMargin + w.crossOrderMargin).toFixed(2)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Spot Balances */}
        {spotBalances.length > 0 && (
          <div>
            <div style={{ fontSize: 10, fontWeight: 800, color: P.muted, marginBottom: 5 }}>
              SPOT WALLET BALANCES
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {spotBalances.slice(0, 8).map((b) => (
                <span
                  key={b.currency}
                  style={{
                    padding: '4px 8px',
                    borderRadius: 7,
                    backgroundColor: P.surface,
                    border: `1px solid ${P.border}`,
                    fontSize: 10.5,
                    fontWeight: 700,
                    color: P.textStrong,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {b.currency}: {b.available >= 1 ? b.available.toFixed(2) : b.available.toFixed(5)}
                </span>
              ))}
            </div>
          </div>
        )}

        {account?.warnings && account.warnings.length > 0 && (
          <div style={{ fontSize: 10, color: '#F59E0B', lineHeight: 1.35 }}>
            {account.warnings.join(' · ')}
          </div>
        )}
      </div>

      {/* Live Futures Positions */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
        <div style={{ fontSize: 11, fontWeight: 800, color: P.muted, textTransform: 'uppercase' }}>
          Open CoinDCX Futures Positions ({positions.length})
        </div>
        {positions.length === 0 ? (
          <div
            style={{
              padding: 13,
              borderRadius: 11,
              backgroundColor: P.surface,
              border: `1px solid ${P.border}`,
              fontSize: 11.5,
              color: P.muted,
              textAlign: 'center',
            }}
          >
            No open CoinDCX Futures positions. Switch to LIVE on any CoinDCX chart to trade.
          </div>
        ) : (
          positions.map((pos) => {
            const pnl = pos.unrealizedPnl ?? 0;
            const isUp = pnl >= 0;
            const confirming = confirmExitId === pos.id;
            const mSym = currencySymbol(pos.marginCurrency);
            return (
              <div
                key={pos.id}
                data-testid={`mobile-coindcx-pos-${pos.id}`}
                style={{
                  padding: 11,
                  borderRadius: 11,
                  backgroundColor: P.surface,
                  border: `1px solid ${P.border}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 7,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                    {pos.side === 'LONG' ? (
                      <TrendingUp size={14} color={P.green} />
                    ) : (
                      <TrendingDown size={14} color={P.red} />
                    )}
                    <span style={{ fontSize: 13, fontWeight: 900, color: P.textStrong }}>{pos.pair}</span>
                    <span
                      style={{
                        fontSize: 9.5,
                        fontWeight: 800,
                        padding: '1px 5px',
                        borderRadius: 5,
                        backgroundColor: pos.side === 'LONG' ? 'rgba(16,185,129,0.16)' : 'rgba(239,68,68,0.16)',
                        color: pos.side === 'LONG' ? P.green : P.red,
                      }}
                    >
                      {pos.side} {pos.leverage}x
                    </span>
                    <span
                      style={{
                        fontSize: 9,
                        fontWeight: 700,
                        padding: '1px 5px',
                        borderRadius: 5,
                        backgroundColor: P.surfaceAlt,
                        color: P.muted,
                      }}
                    >
                      {pos.marginMode.toUpperCase()}
                    </span>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div
                      style={{
                        fontSize: 13,
                        fontWeight: 900,
                        color: isUp ? P.green : P.red,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {isUp ? '+' : ''}
                      {mSym}
                      {pnl.toFixed(2)}
                    </div>
                    {pos.roePct !== null && (
                      <div style={{ fontSize: 9.5, fontWeight: 700, color: isUp ? P.green : P.red }}>
                        {pos.roePct >= 0 ? '+' : ''}
                        {pos.roePct.toFixed(1)}% ROE
                      </div>
                    )}
                  </div>
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, 1fr)',
                    gap: 6,
                    fontSize: 10.5,
                    color: P.muted,
                  }}
                >
                  <div>Qty: <strong style={{ color: P.textStrong }}>{pos.quantity}</strong></div>
                  <div>Entry: <strong style={{ color: P.textStrong }}>${formatCoinDcxPrice(pos.avgPrice)}</strong></div>
                  <div>Mark: <strong style={{ color: P.textStrong }}>${formatCoinDcxPrice(pos.markPrice)}</strong></div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span style={{ fontSize: 10, color: P.muted }}>
                    {pos.liquidationPrice
                      ? `Liq: $${formatCoinDcxPrice(pos.liquidationPrice)} · Margin ${mSym}${pos.lockedMargin.toFixed(1)}`
                      : `Margin: ${mSym}${pos.lockedMargin.toFixed(2)}`}
                  </span>
                  <button
                    type="button"
                    data-testid={`mobile-coindcx-exit-${pos.id}`}
                    onClick={() => {
                      if (!confirming) {
                        setConfirmExitId(pos.id);
                        return;
                      }
                      setConfirmExitId(null);
                      onExitPosition(pos.id);
                    }}
                    style={{
                      padding: '5px 10px',
                      borderRadius: 7,
                      border: `1px solid ${confirming ? P.red : 'rgba(239,68,68,0.45)'}`,
                      backgroundColor: confirming ? P.red : 'rgba(239,68,68,0.14)',
                      color: confirming ? '#FFFFFF' : P.red,
                      fontSize: 10.5,
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    {confirming ? 'Tap Again to Exit' : 'Exit Position'}
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Active CoinDCX Orders */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
        <div style={{ fontSize: 11, fontWeight: 800, color: P.muted, textTransform: 'uppercase' }}>
          Active CoinDCX Orders ({orders.length})
        </div>
        {orders.length === 0 ? (
          <div
            style={{
              padding: 12,
              borderRadius: 11,
              backgroundColor: P.surface,
              border: `1px solid ${P.border}`,
              fontSize: 11.5,
              color: P.muted,
              textAlign: 'center',
            }}
          >
            No active open orders.
          </div>
        ) : (
          orders.map((ord) => (
            <div
              key={ord.id}
              style={{
                padding: 10,
                borderRadius: 11,
                backgroundColor: P.surface,
                border: `1px solid ${P.border}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 800, color: P.textStrong }}>
                  <span style={{ color: ord.side === 'BUY' ? P.green : P.red }}>{ord.side}</span> {ord.pair} ·{' '}
                  {ord.quantity}
                  <span style={{ fontSize: 9.5, color: P.muted, marginLeft: 5 }}>{ord.marketType}</span>
                </div>
                <div style={{ fontSize: 10, color: P.muted }}>
                  {ord.orderType} @ {ord.price > 0 ? `${currencySymbol(ord.marketType === 'SPOT' && ord.pair.endsWith('INR') ? 'INR' : 'USD')}${formatCoinDcxPrice(ord.price)}` : 'MKT'} · {ord.status}
                </div>
              </div>
              <button
                type="button"
                data-testid={`mobile-coindcx-cancel-${ord.id}`}
                onClick={() => onCancelOrder(ord.id, ord.marketType)}
                style={{
                  padding: '5px 9px',
                  borderRadius: 7,
                  border: `1px solid ${P.borderStrong}`,
                  backgroundColor: P.surfaceAlt,
                  color: P.red,
                  fontSize: 10.5,
                  fontWeight: 800,
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                Cancel
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
});
