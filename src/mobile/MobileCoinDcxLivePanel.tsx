import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  KeyRound,
  Minus,
  Pencil,
  Plus,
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
import {
  computeCoinDcxOrderAudit,
  countStepDecimals,
  quantizeDownToStep,
  resolveCoinDcxDynamicLeverageInfo,
  resolveCoinDcxEffectiveSafetyMarginPct,
  resolveCoinDcxMaxNotionalForLeverage,
} from '../services/trading/CoinDcxRealMath';
import { formatIntegrityReasonLabel } from './mobileNativeBridge';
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

/**
 * Generates clean preset leverage pills tailored strictly to that exact CoinDCX script's
 * live max leverage & dynamic tiers (e.g. SOL 5x -> [1,2,3,4,5], TRUMP 30x -> [2,5,10,15,25,30],
 * AAVE 100x -> [5,10,20,50,100], BTC 150x -> [5,10,20,50,100,150]).
 */
export function buildDynamicCoinDcxLeveragePresets(
  maxLeverage: number,
  liveTiers?: number[] | null,
): number[] {
  const maxInt = Math.max(1, Math.min(200, Math.floor(Number(maxLeverage) || 1)));
  if (Array.isArray(liveTiers) && liveTiers.length > 0) {
    const valid = Array.from(
      new Set(liveTiers.map((n) => Math.floor(n)).filter((n) => Number.isFinite(n) && n >= 1 && n <= maxInt)),
    ).sort((a, b) => a - b);
    if (valid.length > 0) {
      const preferred =
        maxInt > 50
          ? [5, 10, 20, 50, 100, 150]
          : maxInt > 25
            ? [3, 5, 10, 15, 25, 30, 40, 50]
            : [1, 2, 3, 5, 10, 15, 20, 25];
      const picked = preferred.filter((v) => valid.includes(v));
      const base = picked.length >= 4 ? picked : valid;
      const withMax = base.includes(maxInt) ? base : [...base.filter((v) => v < maxInt), maxInt];
      if (withMax.length <= 6) return withMax;
      return [...withMax.slice(0, 5), maxInt];
    }
  }
  let pool: number[];
  if (maxInt <= 5) {
    pool = [1, 2, 3, 4, 5].filter((v) => v <= maxInt);
  } else if (maxInt <= 12) {
    pool = [1, 2, 3, 5, 7, 10, 12].filter((v) => v <= maxInt);
  } else if (maxInt <= 25) {
    pool = [1, 2, 5, 10, 15, 20, 25].filter((v) => v <= maxInt);
  } else if (maxInt <= 50) {
    pool = [1, 2, 5, 10, 20, 25, 35, 50].filter((v) => v <= maxInt);
  } else if (maxInt <= 100) {
    pool = [1, 2, 5, 10, 20, 25, 50, 75, 100].filter((v) => v <= maxInt);
  } else {
    pool = [5, 10, 20, 50, 100, 150].filter((v) => v <= maxInt);
  }
  if (!pool.includes(maxInt)) {
    pool = [...pool.filter((v) => v < maxInt), maxInt];
  }
  if (pool.length > 9) {
    pool = [...pool.slice(0, 8), maxInt];
  }
  return Array.from(new Set(pool)).sort((a, b) => a - b);
}

function formatCompactMoney(amount: number, sym: string): string {
  if (!Number.isFinite(amount) || amount <= 0) return `${sym}0`;
  if (sym === '₹') {
    if (amount >= 10_000_000) return `₹${(amount / 10_000_000).toFixed(2)}Cr`;
    if (amount >= 100_000) return `₹${(amount / 100_000).toFixed(2)}L`;
    return `₹${Math.round(amount).toLocaleString('en-IN')}`;
  }
  if (amount >= 1_000_000) return `$${(amount / 1_000_000).toFixed(2)}M`;
  return `$${Math.round(amount).toLocaleString('en-US')}`;
}

export interface SavedCoinDcxScriptLeverageSummary {
  symbol: string;
  leverage: number;
  maxLeverage?: number;
}

function formatPlainDecimal(value: number, decimals: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  const dec = Math.max(0, Math.min(12, Math.floor(decimals)));
  return value.toFixed(dec).replace(/\.?0+$/, '') || '0';
}

function ceilToCentString(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '';
  return (Math.ceil(value * 100 - 1e-9) / 100).toFixed(2);
}

/**
 * Per-Script CoinDCX Custom Leverage Picker Bottom Sheet:
 *  - Shows exact live CoinDCX pair max leverage from `dynamic_position_leverage_details`
 *    (e.g. BTC/ETH 150x, AAVE/SOL 100x, TRUMP 30x)
 *  - Includes -/+ stepper, smooth 1x..PairMax slider, dynamic tier pills, live Tier Max Position & MMR card
 *  - Optional INR/USDT wallet & Isolated/Cross margin selectors when opened directly from Chart / Limit Lines
 */
export const MobileCoinDcxLeveragePickerModal: React.FC<{
  open: boolean;
  palette: MobilePalette;
  symbol: string;
  pair: string;
  spec: CoinDcxInstrumentSpec | null;
  loadingSpec?: boolean;
  workerUrl?: string;
  side?: 'BUY' | 'SELL';
  leverage: number;
  marginCurrency: CoinDcxMarginCurrency;
  marginMode: CoinDcxMarginMode;
  showMarginSelectors?: boolean;
  savedScriptLeverages?: SavedCoinDcxScriptLeverageSummary[];
  onApply: (opts: {
    leverage: number;
    marginCurrency: CoinDcxMarginCurrency;
    marginMode: CoinDcxMarginMode;
  }) => void;
  onClose: () => void;
}> = memo(({
  open,
  palette: P,
  symbol,
  pair,
  spec,
  loadingSpec = false,
  workerUrl,
  side = 'BUY',
  leverage,
  marginCurrency,
  marginMode,
  showMarginSelectors = false,
  savedScriptLeverages = [],
  onApply,
  onClose,
}) => {
  const [draftLev, setDraftLev] = useState<number>(Math.max(1, Math.round(leverage || 5)));
  const [draftCcy, setDraftCcy] = useState<CoinDcxMarginCurrency>(marginCurrency);
  const [draftMode, setDraftMode] = useState<CoinDcxMarginMode>(marginMode);
  const [overrideSpec, setOverrideSpec] = useState<CoinDcxInstrumentSpec | null>(null);
  const [fetchingCcySpec, setFetchingCcySpec] = useState(false);

  const sheetSwipe = useSheetSwipeDismiss(onClose, {
    resetKey: `cdx-lev-picker:${open}:${pair}`,
  });

  const activeSpec = overrideSpec && overrideSpec.marginCurrency === draftCcy ? overrideSpec : spec;
  const isSpecBusy = loadingSpec || fetchingCcySpec;

  const { pairMaxLeverage, tiers, effectiveSafetyPct } = useMemo(() => {
    if (!activeSpec) {
      return { pairMaxLeverage: 100, tiers: [], effectiveSafetyPct: 0.5 };
    }
    const info = resolveCoinDcxDynamicLeverageInfo(activeSpec, side, 0);
    const safety = resolveCoinDcxEffectiveSafetyMarginPct(activeSpec, 1_000);
    return {
      pairMaxLeverage: info.pairMaxLeverage,
      tiers: info.tiers,
      effectiveSafetyPct: safety,
    };
  }, [activeSpec, side]);

  // Reset picker draft ONLY when modal opens or external props change (never when async spec arrives!)
  useEffect(() => {
    if (!open) return;
    const safeMode: CoinDcxMarginMode = marginCurrency === 'INR' && marginMode === 'crossed' ? 'isolated' : marginMode;
    setDraftLev(Math.max(1, Math.round(leverage || 5)));
    setDraftCcy(marginCurrency);
    setDraftMode(safeMode);
    setOverrideSpec(null);
  }, [open, leverage, marginCurrency, marginMode]);

  // Refetch matching CoinDCX Futures spec when user toggles INR <-> USDT inside picker
  useEffect(() => {
    if (!open || !workerUrl || !showMarginSelectors) return;
    if (spec && spec.marginCurrency === draftCcy) {
      setOverrideSpec(null);
      setFetchingCcySpec(false);
      return;
    }
    let active = true;
    setFetchingCcySpec(true);
    void fetchCoinDcxInstrumentSpecClient(workerUrl, null, {
      marketType: 'FUTURES',
      symbol,
      pair,
      marginCurrency: draftCcy,
    })
      .then((sp) => {
        if (active && sp) setOverrideSpec(sp);
      })
      .finally(() => {
        if (active) setFetchingCcySpec(false);
      });
    return () => {
      active = false;
    };
  }, [open, workerUrl, showMarginSelectors, draftCcy, symbol, pair, spec]);

  // Clamp draftLev non-destructively when pairMaxLeverage resolves
  useEffect(() => {
    if (!open) return;
    setDraftLev((prev) => Math.min(pairMaxLeverage, Math.max(1, prev)));
  }, [open, pairMaxLeverage]);

  const tierPills = useMemo(
    () =>
      buildDynamicCoinDcxLeveragePresets(
        pairMaxLeverage,
        tiers.length > 0 ? tiers.map((t) => t.leverage) : null,
      ),
    [pairMaxLeverage, tiers],
  );

  const scaleTicks = useMemo(() => {
    const raw =
      pairMaxLeverage <= 5
        ? [1, pairMaxLeverage]
        : pairMaxLeverage <= 20
          ? [1, Math.round(pairMaxLeverage / 2), pairMaxLeverage]
          : pairMaxLeverage <= 50
            ? [1, 10, 25, pairMaxLeverage]
            : pairMaxLeverage <= 100
              ? [1, 25, 50, 75, pairMaxLeverage]
              : [1, 25, 50, 100, pairMaxLeverage];
    return Array.from(new Set(raw.filter((t) => t >= 1 && t <= pairMaxLeverage))).sort((a, b) => a - b);
  }, [pairMaxLeverage]);

  const activeMaxNotionalQuote = useMemo(
    () => resolveCoinDcxMaxNotionalForLeverage(tiers, draftLev),
    [tiers, draftLev],
  );
  const higherTierHint = useMemo(() => {
    if (tiers.length === 0) return null;
    const nextTier = tiers.find((t) => t.leverage > draftLev);
    return nextTier ?? null;
  }, [tiers, draftLev]);

  if (!open) return null;

  const hasValidInrFx =
    draftCcy === 'INR' &&
    typeof activeSpec?.usdtInrConversionRate === 'number' &&
    activeSpec.usdtInrConversionRate > 10;
  const fx = hasValidInrFx ? (activeSpec!.usdtInrConversionRate as number) : 1;
  // Never mislabel raw USDT amounts as ₹ if live INR FX is not yet loaded
  const wSym = hasValidInrFx ? '₹' : '$';
  const cleanSymbol = symbol.replace(/^COINDCX_(?:FUTURES|SPOT):/i, '').toUpperCase();
  const displayPair = (activeSpec?.pair || pair || cleanSymbol).toUpperCase();

  return (
    <div
      data-testid="mobile-coindcx-leverage-picker-modal"
      role="dialog"
      aria-modal="true"
      aria-label={`Set Leverage for ${displayPair}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10010,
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
          maxHeight: '88dvh',
          overflowY: 'auto',
          borderTopLeftRadius: 18,
          borderTopRightRadius: 18,
          backgroundColor: P.surface,
          borderTop: '2px solid #F59E0B',
          boxShadow: '0 -12px 32px rgba(0,0,0,0.55)',
          padding: '8px 14px calc(16px + env(safe-area-inset-bottom, 0px))',
          display: 'flex',
          flexDirection: 'column',
          gap: 11,
          ...sheetSwipe.dragStyle,
        }}
      >
        <div
          {...sheetSwipe.handleTouchHandlers}
          style={{ display: 'flex', justifyContent: 'center', padding: '4px 0', touchAction: 'none' }}
        >
          <div style={{ width: 38, height: 4, borderRadius: 99, backgroundColor: P.borderStrong }} />
        </div>

        {/* Title + Max Leverage Pill */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <span style={{ fontSize: 14, fontWeight: 900, color: P.textStrong, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              Set Leverage · {displayPair}
            </span>
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <span
              data-testid="mobile-coindcx-picker-max-badge"
              style={{
                padding: '3px 8px',
                borderRadius: 999,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.borderStrong}`,
                color: '#F59E0B',
                fontSize: 10.5,
                fontWeight: 800,
              }}
            >
              {isSpecBusy ? 'Loading...' : `Max ${pairMaxLeverage}x`}
            </span>
            <button
              type="button"
              aria-label="Close Leverage Picker"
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
        </div>

        {/* Optional Margin Wallet + Mode Controls (when opened from Chart Bar or Limit Lines) */}
        {showMarginSelectors && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'inline-flex', gap: 4 }}>
              {(['INR', 'USDT'] as const).map((ccy) => {
                const active = draftCcy === ccy;
                return (
                  <button
                    key={ccy}
                    type="button"
                    data-testid={`mobile-coindcx-picker-ccy-${ccy}`}
                    onClick={() => {
                      setDraftCcy(ccy);
                      if (ccy === 'INR' && draftMode === 'crossed') {
                        setDraftMode('isolated');
                      }
                    }}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 7,
                      border: `1px solid ${active ? '#F59E0B' : P.borderStrong}`,
                      backgroundColor: active ? 'rgba(245,158,11,0.18)' : P.inputBg,
                      color: active ? '#F59E0B' : P.text,
                      fontSize: 11,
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
                const active = draftMode === mm;
                const disabledCross = mm === 'crossed' && draftCcy === 'INR';
                return (
                  <button
                    key={mm}
                    type="button"
                    data-testid={`mobile-coindcx-picker-mode-${mm}`}
                    disabled={disabledCross}
                    title={disabledCross ? 'Cross margin is supported on USDT Futures only' : undefined}
                    onClick={() => {
                      if (!disabledCross) setDraftMode(mm);
                    }}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 7,
                      border: `1px solid ${active ? '#F59E0B' : P.borderStrong}`,
                      backgroundColor: active ? 'rgba(245,158,11,0.18)' : P.inputBg,
                      color: disabledCross ? P.muted : active ? '#F59E0B' : P.text,
                      opacity: disabledCross ? 0.45 : 1,
                      fontSize: 11,
                      fontWeight: 800,
                      cursor: disabledCross ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {mm === 'isolated' ? 'Isolated' : disabledCross ? 'Cross (USDT)' : 'Cross'}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Centered Large Amber Readout with - / + Steppers */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 18, padding: '4px 0' }}>
          <button
            type="button"
            aria-label="Decrease Leverage"
            data-testid="mobile-coindcx-picker-minus"
            disabled={isSpecBusy || draftLev <= 1}
            onClick={() => setDraftLev((v) => Math.max(1, v - 1))}
            style={{
              width: 36,
              height: 36,
              borderRadius: 999,
              border: `1px solid ${P.borderStrong}`,
              backgroundColor: P.inputBg,
              color: P.textStrong,
              display: 'grid',
              placeItems: 'center',
              cursor: isSpecBusy || draftLev <= 1 ? 'not-allowed' : 'pointer',
              opacity: isSpecBusy || draftLev <= 1 ? 0.4 : 1,
            }}
          >
            <Minus size={16} />
          </button>
          <div
            data-testid="mobile-coindcx-picker-value"
            style={{
              minWidth: 88,
              textAlign: 'center',
              fontSize: 32,
              fontWeight: 900,
              color: '#F59E0B',
              fontVariantNumeric: 'tabular-nums',
              letterSpacing: '-0.02em',
            }}
          >
            {draftLev}x
          </div>
          <button
            type="button"
            aria-label="Increase Leverage"
            data-testid="mobile-coindcx-picker-plus"
            disabled={isSpecBusy || draftLev >= pairMaxLeverage}
            onClick={() => setDraftLev((v) => Math.min(pairMaxLeverage, v + 1))}
            style={{
              width: 36,
              height: 36,
              borderRadius: 999,
              border: `1px solid ${P.borderStrong}`,
              backgroundColor: P.inputBg,
              color: P.textStrong,
              display: 'grid',
              placeItems: 'center',
              cursor: isSpecBusy || draftLev >= pairMaxLeverage ? 'not-allowed' : 'pointer',
              opacity: isSpecBusy || draftLev >= pairMaxLeverage ? 0.4 : 1,
            }}
          >
            <Plus size={16} />
          </button>
        </div>

        {/* Smooth 1x -> PairMax Slider + Scale Labels */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <input
            type="range"
            aria-label="Custom Leverage Slider"
            data-testid="mobile-coindcx-picker-slider"
            disabled={isSpecBusy || pairMaxLeverage <= 1}
            min={1}
            max={Math.max(1, pairMaxLeverage)}
            step={1}
            value={Math.min(Math.max(1, draftLev), Math.max(1, pairMaxLeverage))}
            onChange={(e) => {
              const next = Math.round(Number(e.target.value) || 1);
              setDraftLev(Math.min(pairMaxLeverage, Math.max(1, next)));
            }}
            style={{ width: '100%', accentColor: '#F59E0B', cursor: isSpecBusy ? 'wait' : 'pointer' }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: P.muted, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
            {scaleTicks.map((t) => (
              <span key={t}>{t}x</span>
            ))}
          </div>
        </div>

        {/* Dynamic Per-Script Tier Pills */}
        <div
          data-testid="mobile-coindcx-picker-tier-pills"
          style={{
            display: 'grid',
            gridTemplateColumns: `repeat(${Math.max(1, tierPills.length)}, 1fr)`,
            gap: 5,
          }}
        >
          {tierPills.map((lv) => {
            const active = draftLev === lv;
            return (
              <button
                key={lv}
                type="button"
                disabled={isSpecBusy}
                onClick={() => setDraftLev(lv)}
                style={{
                  padding: '7px 2px',
                  borderRadius: 999,
                  border: `1px solid ${active ? '#F59E0B' : P.borderStrong}`,
                  backgroundColor: active ? '#F59E0B' : P.inputBg,
                  color: active ? '#0B0F19' : P.textStrong,
                  opacity: isSpecBusy ? 0.5 : 1,
                  fontSize: 11,
                  fontWeight: 900,
                  cursor: isSpecBusy ? 'wait' : 'pointer',
                }}
              >
                {lv}x
              </button>
            );
          })}
        </div>

        {/* Real CoinDCX Tier Bracket & Maintenance Margin Info Card */}
        <div
          data-testid="mobile-coindcx-picker-tier-info"
          style={{
            padding: '9px 11px',
            borderRadius: 10,
            backgroundColor: 'rgba(245,158,11,0.10)',
            border: '1px solid rgba(245,158,11,0.34)',
            display: 'flex',
            flexDirection: 'column',
            gap: 3,
            fontSize: 11,
            color: P.text,
            lineHeight: 1.4,
          }}
        >
          <div style={{ fontWeight: 800, color: '#F59E0B' }}>
            {activeMaxNotionalQuote !== null
              ? `${draftLev}x Tier Max Position: ${formatCompactMoney(activeMaxNotionalQuote * fx, wSym)}${draftCcy === 'INR' && fx > 1 ? ` ($${activeMaxNotionalQuote.toLocaleString('en-US')})` : ''}`
              : `${displayPair} Active Limit: up to ${pairMaxLeverage}x`}
          </div>
          <div style={{ fontSize: 10.5, color: P.muted }}>
            {higherTierHint
              ? `${higherTierHint.leverage}x Tier Max: ${formatCompactMoney(higherTierHint.maxNotionalQuote * fx, wSym)} · `
              : ''}
            Maint. Margin: {effectiveSafetyPct}%
            {draftLev >= 25 ? ' · Tight liquidation risk' : ''}
          </div>
        </div>

        {/* Saved Per-Script Leverages Preview */}
        {savedScriptLeverages.length > 0 && (
          <div
            style={{
              padding: '8px 10px',
              borderRadius: 10,
              backgroundColor: P.inputBg,
              border: `1px solid ${P.border}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <div style={{ fontSize: 10, fontWeight: 800, color: P.muted, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Saved Per-Script Leverages
            </div>
            {savedScriptLeverages.slice(0, 4).map((item) => (
              <div
                key={item.symbol}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 11,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <span style={{ fontWeight: 800, color: P.textStrong }}>{item.symbol}</span>
                <span style={{ color: P.muted }}>
                  Saved: <strong style={{ color: '#F59E0B' }}>{item.leverage}x</strong>
                  {item.maxLeverage ? ` · Max ${item.maxLeverage}x` : ''}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Primary Apply Button */}
        <button
          type="button"
          data-testid="mobile-coindcx-picker-apply-btn"
          disabled={isSpecBusy}
          onClick={() => {
            if (isSpecBusy) return;
            const finalMode: CoinDcxMarginMode = draftCcy === 'INR' && draftMode === 'crossed' ? 'isolated' : draftMode;
            onApply({
              leverage: Math.min(pairMaxLeverage, Math.max(1, draftLev)),
              marginCurrency: draftCcy,
              marginMode: finalMode,
            });
            onClose();
          }}
          style={{
            width: '100%',
            padding: '11px 14px',
            borderRadius: 10,
            border: 'none',
            backgroundColor: '#F59E0B',
            color: '#0B0F19',
            fontSize: 13,
            fontWeight: 900,
            cursor: isSpecBusy ? 'wait' : 'pointer',
            opacity: isSpecBusy ? 0.55 : 1,
          }}
        >
          {isSpecBusy ? `Loading ${cleanSymbol} Limits...` : `Apply ${draftLev}x for ${cleanSymbol}`}
        </button>
      </div>
    </div>
  );
});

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
  savedScriptLeverages?: SavedCoinDcxScriptLeverageSummary[];
  /** Syncs per-symbol leverage & margin changes back to the chart Quick Bar */
  onLeveragePrefsChange?: (opts: {
    symbol: string;
    leverage: number;
    marginCurrency: CoinDcxMarginCurrency;
    marginMode: CoinDcxMarginMode;
    maxLeverage?: number;
  }) => void;
  /** Optional ref populated with a closer for the nested Leverage Picker (Android hardware Back) */
  closeNestedPickerRef?: React.MutableRefObject<(() => boolean) | null>;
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
  savedScriptLeverages = [],
  onLeveragePrefsChange,
  closeNestedPickerRef,
  submitting,
  onConfirm,
  onClose,
}) => {
  const [marginCurrency, setMarginCurrency] = useState<CoinDcxMarginCurrency>(defaultMarginCurrency);
  const [marginMode, setMarginMode] = useState<CoinDcxMarginMode>(defaultMarginMode);
  const [leverage, setLeverage] = useState<number>(defaultLeverage);
  const [inputMode, setInputMode] = useState<'qty' | 'margin'>('qty');
  const [qtyDraft, setQtyDraft] = useState<string>('');
  const [marginDraft, setMarginDraft] = useState<string>('');
  const [leveragePickerOpen, setLeveragePickerOpen] = useState(false);
  const [liveSpec, setLiveSpec] = useState<CoinDcxInstrumentSpec | null>(initialSpec);
  const [loadingSpec, setLoadingSpec] = useState(false);
  const clientOrderIdRef = useRef<string>('');
  const initDefaultsRef = useRef({
    defaultMarginCurrency,
    defaultMarginMode,
    defaultLeverage,
    initialSpec,
  });
  initDefaultsRef.current = {
    defaultMarginCurrency,
    defaultMarginMode,
    defaultLeverage,
    initialSpec,
  };
  const submittingRef = useRef(submitting);
  submittingRef.current = submitting;

  const sheetSwipe = useSheetSwipeDismiss(
    () => {
      if (!submittingRef.current) onClose();
    },
    {
      resetKey: `${request?.symbol}:${request?.side}:${request?.quantity}`,
    },
  );

  // Register nested leverage picker closer so Android Back button closes picker before Order Sheet
  useEffect(() => {
    if (!closeNestedPickerRef) return;
    closeNestedPickerRef.current = () => {
      if (leveragePickerOpen) {
        setLeveragePickerOpen(false);
        return true;
      }
      return false;
    };
    return () => {
      closeNestedPickerRef.current = null;
    };
  }, [closeNestedPickerRef, leveragePickerOpen]);

  // Initialize modal state STRICTLY when a new `request` opens — NEVER wipe user's typed Qty/Margin
  // when leverage/currency/mode callbacks update parent props or async spec resolves!
  useEffect(() => {
    if (!request) return;
    const defs = initDefaultsRef.current;
    const safeMode: CoinDcxMarginMode =
      defs.defaultMarginCurrency === 'INR' && defs.defaultMarginMode === 'crossed'
        ? 'isolated'
        : defs.defaultMarginMode;
    setMarginCurrency(defs.defaultMarginCurrency);
    setMarginMode(safeMode);
    const initMaxLev =
      defs.initialSpec && defs.initialSpec.marketType === 'FUTURES'
        ? resolveCoinDcxDynamicLeverageInfo(defs.initialSpec, request.side, 0).pairMaxLeverage
        : 150;
    setLeverage(Math.min(initMaxLev, Math.max(1, defs.defaultLeverage)));
    setInputMode('qty');
    setQtyDraft(String(request.quantity));
    setMarginDraft('');
    setLeveragePickerOpen(false);
    setLiveSpec(defs.initialSpec);
    clientOrderIdRef.current = `iv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`.slice(0, 36);
  }, [request]);

  // Regenerate idempotent clientOrderId whenever user edits parameters inside the modal
  useEffect(() => {
    if (!request) return;
    clientOrderIdRef.current = `iv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`.slice(0, 36);
  }, [request, qtyDraft, leverage, marginCurrency, marginMode]);

  // Late non-destructive hydration when `initialSpec` resolves after open
  useEffect(() => {
    if (!request || !initialSpec) return;
    if (initialSpec.marginCurrency === marginCurrency) {
      setLiveSpec((prev) => prev ?? initialSpec);
      const maxLev = resolveCoinDcxDynamicLeverageInfo(initialSpec, request.side, 0).pairMaxLeverage;
      setLeverage((prev) => Math.min(maxLev, Math.max(1, prev)));
    }
  }, [request, initialSpec, marginCurrency]);

  useEffect(() => {
    if (!request || !workerUrl) return;
    if (initialSpec && initialSpec.marginCurrency === marginCurrency) {
      const maxLev = resolveCoinDcxDynamicLeverageInfo(initialSpec, request.side, 0).pairMaxLeverage;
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
        const maxLev = resolveCoinDcxDynamicLeverageInfo(sp, request.side, 0).pairMaxLeverage;
        setLeverage((prev) => Math.min(maxLev, Math.max(1, prev)));
      })
      .finally(() => {
        if (active) setLoadingSpec(false);
      });
    return () => {
      active = false;
    };
  }, [request, initialSpec, workerUrl, authToken, marginCurrency]);

  // Recompute `qtyDraft` cleanly whenever `liveSpec` (with real FX + quantityIncrement) or `leverage` updates in Margin mode
  useEffect(() => {
    if (!request || inputMode !== 'margin' || !liveSpec) return;
    const val = Number(marginDraft);
    if (!Number.isFinite(val) || val <= 0) return;
    const isFut = request.marketType === 'FUTURES';
    const fx =
      isFut && marginCurrency === 'INR'
        ? liveSpec.usdtInrConversionRate && liveSpec.usdtInrConversionRate > 10
          ? liveSpec.usdtInrConversionRate
          : 0
        : 1;
    if (fx <= 0) return;
    const refP = request.price > 0 ? request.price : Number(liveSpec.liveMarkPrice || liveSpec.livePrice || 0);
    if (!Number.isFinite(refP) || refP <= 0) return;
    const targetNotionalQuote = (val * (isFut ? leverage : 1)) / fx;
    const q = quantizeDownToStep(targetNotionalQuote / refP, liveSpec.quantityIncrement);
    const dec = countStepDecimals(liveSpec.quantityIncrement);
    setQtyDraft(q > 0 ? formatPlainDecimal(q, dec) : '0');
  }, [request, inputMode, liveSpec, marginCurrency, leverage, marginDraft]);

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
      maxLeverageLong: isFut ? 150 : 1,
      maxLeverageShort: isFut ? 150 : 1,
      makerFeePct: isFut ? 0.0236 : inferredQuote === 'INR' ? 0.59 : 0.2006,
      takerFeePct: isFut ? 0.059 : inferredQuote === 'INR' ? 0.59 : 0.2006,
      safetyPercentage: isFut ? 0.5 : 0,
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
      preferInputPrice: true,
      leverage,
      marginCurrency,
      marginMode,
      slPrice: request.slPrice ?? null,
      tpPrice: request.tpPrice ?? null,
      availableWalletBalance,
      availableBaseBalance,
    });
  }, [request, effectiveSpec, parsedQty, leverage, marginCurrency, marginMode, availableWalletBalance, availableBaseBalance]);

  const quickBaseLeverages = useMemo(() => {
    const cap = audit?.pairMaxLeverage ?? 5;
    return [1, 2, 3, 4, 5].filter((v) => v <= cap);
  }, [audit?.pairMaxLeverage]);

  if (!request || !effectiveSpec || !audit) return null;

  const isBuy = request.side === 'BUY';
  const isFutures = request.marketType === 'FUTURES';
  const wSym = currencySymbol(audit.walletCurrency);
  const qSym = currencySymbol(effectiveSpec.quoteCurrency);
  const canConfirm = !submitting && !loadingSpec && audit.valid;
  const isCustomLeverageActive = audit.effectiveLeverage > 5 || audit.pairMaxLeverage > 5;

  const applyMarginAmountInput = (raw: string) => {
    setMarginDraft(raw);
    const trimmed = raw.trim();
    // Avoid flashing red error mid-keystroke while user clears or types "0."
    if (trimmed === '' || trimmed === '.' || trimmed === '0.') {
      return;
    }
    const val = Number(trimmed);
    if (!Number.isFinite(val) || val <= 0) {
      setQtyDraft('0');
      return;
    }
    if (audit.quantizedPrice <= 0) return;
    if (isFutures && marginCurrency === 'INR' && audit.fxRateApplied <= 10) return;
    const targetNotionalQuote = (val * (isFutures ? audit.effectiveLeverage : 1)) / audit.fxRateApplied;
    const rawQty = targetNotionalQuote / audit.quantizedPrice;
    const q = quantizeDownToStep(rawQty, effectiveSpec.quantityIncrement);
    const dec = countStepDecimals(effectiveSpec.quantityIncrement);
    setQtyDraft(q > 0 ? formatPlainDecimal(q, dec) : '0');
  };

  const applyMinimumValidOrder = () => {
    if (audit.quantizedPrice <= 0) return;
    const step = Math.max(effectiveSpec.quantityIncrement, 1e-12);
    const stepDec = countStepDecimals(step);
    const minByNotional =
      effectiveSpec.minNotional > 0
        ? Math.ceil(effectiveSpec.minNotional / audit.quantizedPrice / step - 1e-10) * step
        : 0;
    const rawMin = Math.max(effectiveSpec.minQuantity, minByNotional);
    setQtyDraft(formatPlainDecimal(rawMin, stepDec));
    if (inputMode === 'margin') {
      const minMargin =
        (rawMin * audit.quantizedPrice * audit.fxRateApplied) / (isFutures ? audit.effectiveLeverage : 1);
      // Ceil to the cent so floor-quantizing back to qty NEVER drops below minNotional!
      setMarginDraft(ceilToCentString(minMargin));
    }
  };

  const handleSetLeverage = (nextLev: number, nextCcy = marginCurrency, nextMode = marginMode) => {
    const safeLev = Math.min(audit.pairMaxLeverage, Math.max(1, Math.round(nextLev)));
    const safeMode: CoinDcxMarginMode = nextCcy === 'INR' && nextMode === 'crossed' ? 'isolated' : nextMode;
    const ccyChanged = nextCcy !== marginCurrency;
    setLeverage(safeLev);
    setMarginCurrency(nextCcy);
    setMarginMode(safeMode);
    if (inputMode === 'margin') {
      if (ccyChanged) {
        // Re-derive marginDraft in the NEW currency from current quantizedQty instead of dividing by stale FX!
        const knownInrFx =
          effectiveSpec.usdtInrConversionRate && effectiveSpec.usdtInrConversionRate > 10
            ? effectiveSpec.usdtInrConversionRate
            : account?.usdtInrRate && account.usdtInrRate > 10
              ? account.usdtInrRate
              : 0;
        const targetFx = nextCcy === 'INR' ? knownInrFx : 1;
        if (targetFx > 0 && audit.quantizedQty > 0 && audit.quantizedPrice > 0) {
          const nextMargin = (audit.quantizedQty * audit.quantizedPrice * targetFx) / (isFutures ? safeLev : 1);
          setMarginDraft(ceilToCentString(nextMargin));
        } else {
          setInputMode('qty');
          setMarginDraft('');
        }
      } else if (Number(marginDraft) > 0 && audit.quantizedPrice > 0 && audit.fxRateApplied > 0) {
        if (!(isFutures && nextCcy === 'INR' && audit.fxRateApplied <= 10)) {
          const targetNotionalQuote = (Number(marginDraft) * (isFutures ? safeLev : 1)) / audit.fxRateApplied;
          const q = quantizeDownToStep(targetNotionalQuote / audit.quantizedPrice, effectiveSpec.quantityIncrement);
          const dec = countStepDecimals(effectiveSpec.quantityIncrement);
          setQtyDraft(q > 0 ? formatPlainDecimal(q, dec) : '0');
        }
      }
    }
    onLeveragePrefsChange?.({
      symbol: request.symbol,
      leverage: safeLev,
      marginCurrency: nextCcy,
      marginMode: safeMode,
      maxLeverage: audit.pairMaxLeverage,
    });
  };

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
          maxHeight: '92dvh',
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
            padding: '7px 10px',
            borderRadius: 10,
            backgroundColor: 'rgba(245,158,11,0.14)',
            border: '1px solid rgba(245,158,11,0.45)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
            <AlertTriangle size={15} color="#F59E0B" style={{ flexShrink: 0 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 11.5, fontWeight: 900, color: '#F59E0B', letterSpacing: '0.03em' }}>
                REAL COINDCX ORDER · {request.side} {request.orderType}
              </div>
              <div style={{ fontSize: 10, color: P.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {loadingSpec
                  ? 'Fetching live CoinDCX rules & FX rate...'
                  : effectiveSpec.source === 'COINDCX_LIVE_SPEC'
                    ? `${effectiveSpec.pair} · @ ${qSym}${audit.quantizedPrice.toFixed(request.pricePrecision)}${audit.fxRateApplied > 1 ? ` · ₹${audit.fxRateApplied}/USDT` : ''}`
                    : `${effectiveSpec.pair} · @ ${qSym}${audit.quantizedPrice.toFixed(request.pricePrecision)}`}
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
              flexShrink: 0,
            }}
          >
            <X size={14} />
          </button>
        </div>

        {/* Contract Header + Inline INR/USDT & Isolated/Cross Toggles */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 900, color: P.textStrong }}>
              {effectiveSpec.pair}
            </div>
            <div data-testid="mobile-coindcx-pair-max-lev" style={{ fontSize: 10.5, color: '#F59E0B', fontWeight: 700 }}>
              {isFutures
                ? `${effectiveSpec.pair} Max: ${audit.pairMaxLeverage}x · ${audit.marginMode.toUpperCase()}`
                : `CoinDCX Spot (${effectiveSpec.quoteCurrency})`}
            </div>
          </div>
          {isFutures && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4, flexShrink: 0 }}>
              <div style={{ display: 'inline-flex', gap: 4 }}>
                {(['INR', 'USDT'] as const).map((ccy) => {
                  const active = marginCurrency === ccy;
                  return (
                    <button
                      key={ccy}
                      type="button"
                      data-testid={`mobile-coindcx-confirm-ccy-${ccy}`}
                      onClick={() => handleSetLeverage(leverage, ccy, marginMode)}
                      style={{
                        padding: '3px 8px',
                        borderRadius: 6,
                        border: `1px solid ${active ? '#F59E0B' : P.borderStrong}`,
                        backgroundColor: active ? 'rgba(245,158,11,0.18)' : P.inputBg,
                        color: active ? '#F59E0B' : P.text,
                        fontSize: 10,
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
                  const disabledCross = mm === 'crossed' && marginCurrency === 'INR';
                  return (
                    <button
                      key={mm}
                      type="button"
                      data-testid={`mobile-coindcx-confirm-mode-${mm}`}
                      disabled={disabledCross}
                      title={disabledCross ? 'Cross margin is supported on USDT Futures only' : undefined}
                      onClick={() => {
                        if (!disabledCross) handleSetLeverage(leverage, marginCurrency, mm);
                      }}
                      style={{
                        padding: '3px 8px',
                        borderRadius: 6,
                        border: `1px solid ${active ? '#F59E0B' : P.borderStrong}`,
                        backgroundColor: active ? 'rgba(245,158,11,0.18)' : P.inputBg,
                        color: disabledCross ? P.muted : active ? '#F59E0B' : P.text,
                        opacity: disabledCross ? 0.45 : 1,
                        fontSize: 10,
                        fontWeight: 800,
                        cursor: disabledCross ? 'not-allowed' : 'pointer',
                      }}
                    >
                      {mm === 'isolated' ? 'Isolated' : disabledCross ? 'Cross (USDT)' : 'Cross'}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Margin Amount / Quantity Dual Input Box (CoinDCX Style) */}
        <div
          style={{
            padding: 11,
            borderRadius: 12,
            backgroundColor: P.inputBg,
            border: `1px solid ${P.border}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 7,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <div style={{ display: 'inline-flex', gap: 4 }}>
              <button
                type="button"
                data-testid="mobile-coindcx-input-mode-qty"
                onClick={() => setInputMode('qty')}
                style={{
                  padding: '3px 8px',
                  borderRadius: 6,
                  border: `1px solid ${inputMode === 'qty' ? '#F59E0B' : P.border}`,
                  backgroundColor: inputMode === 'qty' ? 'rgba(245,158,11,0.16)' : P.surface,
                  color: inputMode === 'qty' ? '#F59E0B' : P.muted,
                  fontSize: 10.5,
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                Qty ({effectiveSpec.baseCurrency})
              </button>
              {isFutures && (
                <button
                  type="button"
                  data-testid="mobile-coindcx-input-mode-margin"
                  onClick={() => {
                    setInputMode('margin');
                    setMarginDraft(audit.initialMarginWallet > 0 ? ceilToCentString(audit.initialMarginWallet) : '');
                  }}
                  style={{
                    padding: '3px 8px',
                    borderRadius: 6,
                    border: `1px solid ${inputMode === 'margin' ? '#F59E0B' : P.border}`,
                    backgroundColor: inputMode === 'margin' ? 'rgba(245,158,11,0.16)' : P.surface,
                    color: inputMode === 'margin' ? '#F59E0B' : P.muted,
                    fontSize: 10.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  Margin ({audit.walletCurrency})
                </button>
              )}
            </div>
            {audit.minOrderPayWallet > 0 && (
              <button
                type="button"
                data-testid="mobile-coindcx-min-pay-btn"
                onClick={applyMinimumValidOrder}
                style={{
                  padding: '2px 7px',
                  borderRadius: 6,
                  border: `1px solid ${P.borderStrong}`,
                  backgroundColor: P.surfaceAlt,
                  color: P.accentText,
                  fontSize: 10,
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                {inputMode === 'margin' ? 'Min Pay ' : 'Min '}
                {wSym}
                {audit.minOrderPayWallet.toFixed(2)}
              </button>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {inputMode === 'margin' && (
              <span style={{ fontSize: 15, fontWeight: 900, color: '#F59E0B' }}>{wSym}</span>
            )}
            <input
              type="number"
              inputMode="decimal"
              step="any"
              min={inputMode === 'qty' ? effectiveSpec.minQuantity : 0.01}
              data-testid={inputMode === 'qty' ? 'mobile-coindcx-confirm-qty-input' : 'mobile-coindcx-confirm-margin-input'}
              value={inputMode === 'qty' ? qtyDraft : marginDraft}
              onChange={(e) =>
                inputMode === 'qty' ? setQtyDraft(e.target.value) : applyMarginAmountInput(e.target.value)
              }
              style={{
                flex: 1,
                padding: '7px 10px',
                borderRadius: 8,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surface,
                color: P.textStrong,
                fontSize: 15,
                fontWeight: 900,
                fontVariantNumeric: 'tabular-nums',
                outline: 'none',
              }}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 10.5, color: P.muted }}>
            <span>
              ≈ <strong style={{ color: P.textStrong }}>{audit.quantizedQty} {effectiveSpec.baseCurrency}</strong>
              {' · '}
              Margin{' '}
              <strong data-testid="mobile-coindcx-audit-margin" style={{ color: '#F59E0B' }}>
                {isFutures || isBuy
                  ? `${wSym}${audit.initialMarginWallet.toFixed(2)}`
                  : `${audit.quantizedQty} ${effectiveSpec.baseCurrency}`}
              </strong>
            </span>
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>
              Avail:{' '}
              <strong style={{ color: P.textStrong }}>
                {isFutures || isBuy
                  ? availableWalletBalance !== null
                    ? `${wSym}${availableWalletBalance.toFixed(2)}`
                    : '—'
                  : availableBaseBalance !== null
                    ? `${availableBaseBalance} ${effectiveSpec.baseCurrency}`
                    : '—'}
              </strong>
            </span>
          </div>
        </div>

        {/* Exact CoinDCX Inline Leverage Strip: [1x][2x][3x][4x][5x][50x Leverage ✎] */}
        {isFutures && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div
              data-testid="mobile-coindcx-confirm-lev-presets"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                padding: 3,
                borderRadius: 10,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.border}`,
              }}
            >
              {quickBaseLeverages.map((lv) => {
                const active = audit.effectiveLeverage === lv;
                return (
                  <button
                    key={lv}
                    type="button"
                    disabled={loadingSpec}
                    onClick={() => handleSetLeverage(lv)}
                    style={{
                      flex: 1,
                      padding: '7px 2px',
                      borderRadius: 7,
                      border: active ? '1px solid #F59E0B' : '1px solid transparent',
                      backgroundColor: active ? 'rgba(245,158,11,0.18)' : 'transparent',
                      color: active ? '#F59E0B' : P.text,
                      fontSize: 11,
                      fontWeight: 800,
                      cursor: loadingSpec ? 'wait' : 'pointer',
                    }}
                  >
                    {lv}x
                  </button>
                );
              })}
              {isCustomLeverageActive && (
                <button
                  type="button"
                  data-testid="mobile-coindcx-custom-lev-btn"
                  disabled={loadingSpec}
                  onClick={() => setLeveragePickerOpen(true)}
                  style={{
                    flex: 2.3,
                    padding: '7px 8px',
                    borderRadius: 7,
                    border: `1px solid ${audit.effectiveLeverage > 5 ? '#F59E0B' : P.borderStrong}`,
                    backgroundColor:
                      audit.effectiveLeverage > 5 ? 'rgba(245,158,11,0.22)' : P.surfaceAlt,
                    color: audit.effectiveLeverage > 5 ? '#F59E0B' : P.accentText,
                    fontSize: 11,
                    fontWeight: 900,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 4,
                    whiteSpace: 'nowrap',
                    cursor: loadingSpec ? 'wait' : 'pointer',
                  }}
                >
                  <span>
                    {audit.effectiveLeverage > 5
                      ? `${audit.effectiveLeverage}x Leverage`
                      : `Up to ${audit.pairMaxLeverage}x`}
                  </span>
                  <Pencil size={11} />
                </button>
              )}
            </div>
          </div>
        )}

        {/* CoinDCX 3-Column Summary Row: You pay | Size | Est. liq. price */}
        <div
          data-testid="mobile-coindcx-audit-breakdown"
          style={{
            padding: '9px 10px',
            borderRadius: 11,
            backgroundColor: P.inputBg,
            border: `1px solid ${P.border}`,
            display: 'grid',
            gridTemplateColumns: isFutures ? '1fr 1fr 1fr' : '1fr 1fr',
            gap: 8,
            fontSize: 11,
          }}
        >
          <div>
            <div style={{ fontSize: 9.5, color: P.muted }}>
              {!isFutures && !isBuy ? 'You receive (est.)' : 'You pay'}
            </div>
            <div style={{ fontWeight: 900, color: P.textStrong, fontVariantNumeric: 'tabular-nums', fontSize: 12.5 }}>
              {wSym}
              {!isFutures && !isBuy
                ? Math.max(0, audit.notionalWallet - audit.estEntryFeeWallet - audit.estSpotSellTdsWallet).toFixed(2)
                : audit.totalRequiredWallet.toFixed(2)}
            </div>
            <div style={{ fontSize: 9, color: P.muted, fontVariantNumeric: 'tabular-nums' }}>
              Fee {wSym}
              {audit.estEntryFeeWallet.toFixed(2)} ({audit.feeRatePct.toFixed(3)}%)
              {audit.estSpotSellTdsWallet > 0 ? ` + TDS ${wSym}${audit.estSpotSellTdsWallet.toFixed(2)}` : ''}
            </div>
          </div>

          <div style={{ textAlign: isFutures ? 'center' : 'right' }}>
            <div style={{ fontSize: 9.5, color: P.muted }}>{isFutures ? 'Size' : 'Order Value'}</div>
            <div style={{ fontWeight: 900, color: P.textStrong, fontVariantNumeric: 'tabular-nums', fontSize: 12.5 }}>
              {isFutures ? `${audit.effectiveLeverage}.0x bigger` : `${qSym}${audit.notionalQuote.toFixed(2)}`}
            </div>
            <div style={{ fontSize: 9, color: P.muted, fontVariantNumeric: 'tabular-nums' }}>
              {wSym}
              {audit.notionalWallet.toFixed(0)}
              {audit.fxRateApplied > 1 ? ` ($${audit.notionalQuote.toFixed(1)})` : ''}
            </div>
          </div>

          {isFutures && (
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 9.5, color: P.muted }}>Est. liq. price</div>
              <div
                data-testid="mobile-coindcx-audit-liq"
                style={{ fontWeight: 900, color: P.red, fontVariantNumeric: 'tabular-nums', fontSize: 12.5 }}
              >
                {audit.marginMode === 'crossed'
                  ? 'Shared Wallet'
                  : audit.estLiquidationPrice !== null
                    ? `${qSym}${audit.estLiquidationPrice.toFixed(request.pricePrecision)}`
                    : '—'}
              </div>
              <div style={{ fontSize: 9, color: P.muted }}>
                MMR {audit.effectiveSafetyMarginPct}%
              </div>
            </div>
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
                : `Confirm REAL ${request.side} (${audit.quantizedQty} ${effectiveSpec.baseCurrency})`}
          </button>
        </div>
      </div>

      {/* Nested Per-Script Custom Leverage Picker (opened from "50x Leverage ✎" pill) */}
      <MobileCoinDcxLeveragePickerModal
        open={leveragePickerOpen}
        palette={P}
        symbol={request.symbol}
        pair={effectiveSpec.pair}
        spec={effectiveSpec}
        loadingSpec={loadingSpec}
        side={request.side}
        leverage={audit.effectiveLeverage}
        marginCurrency={marginCurrency}
        marginMode={marginMode}
        showMarginSelectors={false}
        savedScriptLeverages={savedScriptLeverages}
        onApply={({ leverage: nextLev, marginCurrency: nextCcy, marginMode: nextMode }) =>
          handleSetLeverage(nextLev, nextCcy, nextMode)
        }
        onClose={() => setLeveragePickerOpen(false)}
      />
    </div>
  );
});

export const MobileCoinDcxLivePanel: React.FC<{
  palette: MobilePalette;
  isSignedIn: boolean;
  status: CoinDcxLiveStatus | null;
  account: CoinDcxLiveAccount | null;
  loading: boolean;
  exitingPositionIds?: ReadonlySet<string>;
  cancellingOrderIds?: ReadonlySet<string>;
  updatingTpSlPositionIds?: ReadonlySet<string>;
  deviceIntegrityBlocked?: boolean;
  deviceIntegrityReasons?: string[];
  onRefresh: () => void;
  onOpenConnectModal: () => void;
  onExitPosition: (positionId: string) => void;
  onUpdatePositionTpSl?: (params: {
    positionId: string;
    pair: string;
    slPrice: number | null;
    tpPrice: number | null;
  }) => Promise<boolean> | void;
  onCancelOrder: (orderId: string, marketType: CoinDcxMarketType) => void;
}> = memo(({
  palette: P,
  isSignedIn,
  status,
  account,
  loading,
  exitingPositionIds,
  cancellingOrderIds,
  updatingTpSlPositionIds,
  deviceIntegrityBlocked = false,
  deviceIntegrityReasons = [],
  onRefresh,
  onOpenConnectModal,
  onExitPosition,
  onUpdatePositionTpSl,
  onCancelOrder,
}) => {
  const [confirmExitId, setConfirmExitId] = useState<string | null>(null);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [editingTpSlPosId, setEditingTpSlPosId] = useState<string | null>(null);
  const [tpDraft, setTpDraft] = useState<string>('');
  const [slDraft, setSlDraft] = useState<string>('');

  // Auto-reset 2-tap confirmation buttons after 3 seconds
  useEffect(() => {
    if (!confirmExitId) return;
    const t = setTimeout(() => setConfirmExitId(null), 3_000);
    return () => clearTimeout(t);
  }, [confirmExitId]);

  useEffect(() => {
    if (!confirmCancelId) return;
    const t = setTimeout(() => setConfirmCancelId(null), 3_000);
    return () => clearTimeout(t);
  }, [confirmCancelId]);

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
      {deviceIntegrityBlocked && (
        <div
          data-testid="mobile-coindcx-live-integrity-banner"
          style={{
            padding: '10px 12px',
            borderRadius: 11,
            backgroundColor: 'rgba(239, 68, 68, 0.14)',
            border: '1px solid rgba(239, 68, 68, 0.45)',
            color: '#fca5a5',
            fontSize: 11.5,
            lineHeight: 1.45,
            display: 'flex',
            alignItems: 'flex-start',
            gap: 8,
          }}
        >
          <ShieldAlert size={16} color="#ef4444" style={{ flexShrink: 0, marginTop: 1 }} />
          <div>
            <div style={{ fontWeight: 800, color: '#fecaca', marginBottom: 2 }}>
              Live Trading Restricted — Device Integrity Alert
            </div>
            <div>
              {deviceIntegrityReasons.length > 0
                ? deviceIntegrityReasons.map(formatIntegrityReasonLabel).join(' · ')
                : 'Rooted, hooked, or debugged runtime detected. New live orders, TP/SL edits, and cancels are blocked.'}
            </div>
          </div>
        </div>
      )}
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

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span style={{ fontSize: 10, color: P.muted }}>
                      {pos.liquidationPrice
                        ? `Liq: $${formatCoinDcxPrice(pos.liquidationPrice)} · Margin ${mSym}${pos.lockedMargin.toFixed(1)}`
                        : `Margin: ${mSym}${pos.lockedMargin.toFixed(2)}`}
                    </span>
                    {(pos.stopLossTrigger !== null || pos.takeProfitTrigger !== null) && (
                      <span style={{ fontSize: 9.5, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                        {pos.stopLossTrigger !== null && (
                          <span style={{ color: P.red, marginRight: 8 }}>
                            SL: ${formatCoinDcxPrice(pos.stopLossTrigger)}
                          </span>
                        )}
                        {pos.takeProfitTrigger !== null && (
                          <span style={{ color: P.green }}>
                            TP: ${formatCoinDcxPrice(pos.takeProfitTrigger)}
                          </span>
                        )}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    {onUpdatePositionTpSl && (
                      <button
                        type="button"
                        data-testid={`mobile-coindcx-tpsl-toggle-${pos.id}`}
                        disabled={Boolean(updatingTpSlPositionIds?.has(pos.id))}
                        onClick={() => {
                          if (editingTpSlPosId === pos.id) {
                            setEditingTpSlPosId(null);
                          } else {
                            setEditingTpSlPosId(pos.id);
                            setSlDraft(pos.stopLossTrigger ? String(pos.stopLossTrigger) : '');
                            setTpDraft(pos.takeProfitTrigger ? String(pos.takeProfitTrigger) : '');
                          }
                        }}
                        style={{
                          padding: '5px 8px',
                          borderRadius: 7,
                          border: `1px solid ${editingTpSlPosId === pos.id ? '#F59E0B' : P.borderStrong}`,
                          backgroundColor: editingTpSlPosId === pos.id ? 'rgba(245,158,11,0.16)' : P.surfaceAlt,
                          color: editingTpSlPosId === pos.id ? '#F59E0B' : P.textStrong,
                          fontSize: 10,
                          fontWeight: 800,
                          cursor: 'pointer',
                        }}
                      >
                        {updatingTpSlPositionIds?.has(pos.id) ? 'Saving...' : 'TP/SL'}
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid={`mobile-coindcx-exit-${pos.id}`}
                      disabled={Boolean(exitingPositionIds?.has(pos.id))}
                      onClick={() => {
                        if (exitingPositionIds?.has(pos.id)) return;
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
                        opacity: exitingPositionIds?.has(pos.id) ? 0.55 : 1,
                        cursor: exitingPositionIds?.has(pos.id) ? 'wait' : 'pointer',
                      }}
                    >
                      {exitingPositionIds?.has(pos.id)
                        ? 'Exiting...'
                        : confirming
                          ? 'Tap Again to Exit'
                          : 'Exit Position'}
                    </button>
                  </div>
                </div>

                {/* Inline Position TP/SL Editor wired to official `/positions/create_tpsl` */}
                {onUpdatePositionTpSl && editingTpSlPosId === pos.id && (
                  <div
                    data-testid={`mobile-coindcx-tpsl-form-${pos.id}`}
                    style={{
                      marginTop: 2,
                      padding: '8px 9px',
                      borderRadius: 8,
                      backgroundColor: P.inputBg,
                      border: `1px solid ${P.borderStrong}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      {(() => {
                        const parsedSl = slDraft.trim() ? Number(slDraft.trim()) : NaN;
                        const parsedTp = tpDraft.trim() ? Number(tpDraft.trim()) : NaN;
                        const dir = pos.side === 'LONG' ? 1 : -1;
                        const isInrPos = String(pos.marginCurrency || '').toUpperCase() === 'INR';
                        const validPosRate =
                          Number.isFinite(pos.settlementRate) && pos.settlementRate > 10
                            ? pos.settlementRate
                            : Number.isFinite(account?.usdtInrRate) && (account?.usdtInrRate ?? 0) > 10
                              ? (account?.usdtInrRate as number)
                              : 0;
                        const hasInrRate = isInrPos && validPosRate > 10;
                        const fxMult = hasInrRate ? validPosRate : 1;
                        const ccySym = hasInrRate ? '₹' : '$';
                        const fmtProj = (val: number) => {
                          const norm = Math.abs(val) < 0.005 ? 0 : val;
                          const sign = norm > 0 ? '+' : norm < 0 ? '-' : '';
                          return `${sign}${ccySym}${Math.abs(norm).toLocaleString(hasInrRate ? 'en-IN' : 'en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
                        };
                        const slProj =
                          Number.isFinite(parsedSl) && parsedSl > 0 && pos.avgPrice > 0 && pos.quantity > 0
                            ? (parsedSl - pos.avgPrice) * dir * pos.quantity * fxMult
                            : null;
                        const tpProj =
                          Number.isFinite(parsedTp) && parsedTp > 0 && pos.avgPrice > 0 && pos.quantity > 0
                            ? (parsedTp - pos.avgPrice) * dir * pos.quantity * fxMult
                            : null;
                        return (
                          <>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <span style={{ fontSize: 9.5, fontWeight: 700, color: P.red, display: 'flex', justifyContent: 'space-between', gap: 4 }}>
                                <span>Stop Loss ($)</span>
                                {slProj !== null && (
                                  <span
                                    data-testid={`mobile-coindcx-tpsl-sl-pnl-${pos.id}`}
                                    style={{
                                      color: slProj > 0 ? P.green : slProj < 0 ? P.red : P.muted,
                                      fontVariantNumeric: 'tabular-nums',
                                    }}
                                  >
                                    {fmtProj(slProj)}
                                  </span>
                                )}
                              </span>
                              <input
                                type="number"
                                inputMode="decimal"
                                step="any"
                                placeholder={pos.side === 'LONG' ? `< ${formatCoinDcxPrice(pos.markPrice)}` : `> ${formatCoinDcxPrice(pos.markPrice)}`}
                                data-testid={`mobile-coindcx-tpsl-sl-${pos.id}`}
                                value={slDraft}
                                onChange={(e) => setSlDraft(e.target.value)}
                                style={{
                                  width: '100%',
                                  padding: '5px 7px',
                                  borderRadius: 6,
                                  border: `1px solid ${P.borderStrong}`,
                                  backgroundColor: P.surface,
                                  color: P.textStrong,
                                  fontSize: 11.5,
                                  fontWeight: 800,
                                  fontVariantNumeric: 'tabular-nums',
                                }}
                              />
                            </label>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <span style={{ fontSize: 9.5, fontWeight: 700, color: P.green, display: 'flex', justifyContent: 'space-between', gap: 4 }}>
                                <span>Take Profit ($)</span>
                                {tpProj !== null && (
                                  <span
                                    data-testid={`mobile-coindcx-tpsl-tp-pnl-${pos.id}`}
                                    style={{
                                      color: tpProj > 0 ? P.green : tpProj < 0 ? P.red : P.muted,
                                      fontVariantNumeric: 'tabular-nums',
                                    }}
                                  >
                                    {fmtProj(tpProj)}
                                  </span>
                                )}
                              </span>
                              <input
                                type="number"
                                inputMode="decimal"
                                step="any"
                                placeholder={pos.side === 'LONG' ? `> ${formatCoinDcxPrice(pos.markPrice)}` : `< ${formatCoinDcxPrice(pos.markPrice)}`}
                                data-testid={`mobile-coindcx-tpsl-tp-${pos.id}`}
                                value={tpDraft}
                                onChange={(e) => setTpDraft(e.target.value)}
                                style={{
                                  width: '100%',
                                  padding: '5px 7px',
                                  borderRadius: 6,
                                  border: `1px solid ${P.borderStrong}`,
                                  backgroundColor: P.surface,
                                  color: P.textStrong,
                                  fontSize: 11.5,
                                  fontWeight: 800,
                                  fontVariantNumeric: 'tabular-nums',
                                }}
                              />
                            </label>
                          </>
                        );
                      })()}
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                      <button
                        type="button"
                        onClick={() => setEditingTpSlPosId(null)}
                        style={{
                          padding: '4px 9px',
                          borderRadius: 6,
                          border: `1px solid ${P.borderStrong}`,
                          backgroundColor: P.surfaceAlt,
                          color: P.text,
                          fontSize: 10,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        data-testid={`mobile-coindcx-tpsl-save-${pos.id}`}
                        disabled={Boolean(updatingTpSlPositionIds?.has(pos.id))}
                        onClick={() => {
                          const slNum = slDraft.trim() ? Number(slDraft.trim()) : null;
                          const tpNum = tpDraft.trim() ? Number(tpDraft.trim()) : null;
                          void Promise.resolve(
                            onUpdatePositionTpSl({
                              positionId: pos.id,
                              pair: pos.pair,
                              slPrice: slNum !== null && Number.isFinite(slNum) && slNum > 0 ? slNum : null,
                              tpPrice: tpNum !== null && Number.isFinite(tpNum) && tpNum > 0 ? tpNum : null,
                            }),
                          ).then((ok) => {
                            if (ok !== false) setEditingTpSlPosId(null);
                          });
                        }}
                        style={{
                          padding: '4px 10px',
                          borderRadius: 6,
                          border: 'none',
                          backgroundColor: '#F59E0B',
                          color: '#0B0F19',
                          fontSize: 10.5,
                          fontWeight: 900,
                          cursor: updatingTpSlPositionIds?.has(pos.id) ? 'wait' : 'pointer',
                        }}
                      >
                        {updatingTpSlPositionIds?.has(pos.id) ? 'Saving...' : 'Save TP/SL'}
                      </button>
                    </div>
                  </div>
                )}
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
          orders.map((ord) => {
            const ordSym = currencySymbol(ord.marketType === 'SPOT' && ord.pair.endsWith('INR') ? 'INR' : 'USD');
            const cancelling = Boolean(cancellingOrderIds?.has(ord.id));
            const confirmingCancel = confirmCancelId === ord.id;
            const priceLabel =
              ord.price > 0
                ? `@ ${ordSym}${formatCoinDcxPrice(ord.price)}`
                : ord.stopPrice && ord.stopPrice > 0
                  ? `Trigger ${ordSym}${formatCoinDcxPrice(ord.stopPrice)}`
                  : '@ MKT';
            return (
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
                    {ord.orderType} {priceLabel} · {ord.status}
                  </div>
                </div>
                <button
                  type="button"
                  data-testid={`mobile-coindcx-cancel-${ord.id}`}
                  disabled={cancelling}
                  onClick={() => {
                    if (cancelling) return;
                    if (!confirmingCancel) {
                      setConfirmCancelId(ord.id);
                      return;
                    }
                    setConfirmCancelId(null);
                    onCancelOrder(ord.id, ord.marketType);
                  }}
                  style={{
                    padding: '5px 9px',
                    borderRadius: 7,
                    border: `1px solid ${confirmingCancel ? P.red : P.borderStrong}`,
                    backgroundColor: confirmingCancel ? P.red : P.surfaceAlt,
                    color: confirmingCancel ? '#FFFFFF' : P.red,
                    fontSize: 10.5,
                    fontWeight: 800,
                    opacity: cancelling ? 0.55 : 1,
                    cursor: cancelling ? 'wait' : 'pointer',
                    flexShrink: 0,
                  }}
                >
                  {cancelling ? 'Cancelling...' : confirmingCancel ? 'Tap to Cancel' : 'Cancel'}
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
});
