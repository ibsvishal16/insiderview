import React, { memo, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Bell,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Layers,
  Minus,
  Plus,
  Star,
  X,
} from 'lucide-react';
import type { MobilePalette } from './MobileScreens';
import type { MobileOptionLeg, MobileOptionStrikeRow, MobileOptionsProvider } from './MobileOptionChainScreen';
import {
  buildMobileOptionInstrumentId,
  buildOptionMarketDepth,
  formatIndianOptionContractTitle,
  formatPaperCurrency,
  getIndianLotSize,
} from '../services/trading/DualPaperAccounts';
import { calculateMobileEntryFeeAndMargin } from '../services/trading/MobilePaperBrokerEngine';
import { triggerMobileHaptic } from './mobileNativeBridge';
import { useSheetSwipeDismiss } from './useSheetSwipeDismiss';
import {
  fetchFyersCentralDepthFromWorker,
  type FyersCentralDepthResponse,
} from '../services/fyersCentralClient';

export interface MobileOptionStrikeSheetProps {
  palette: MobilePalette;
  provider: MobileOptionsProvider;
  underlying: string;
  row: MobileOptionStrikeRow;
  initialSide: 'CALL' | 'PUT';
  spotPrice: number;
  lotSize?: number;
  workerBaseUrl?: string;
  isOnline?: boolean;
  isLiveMarket: boolean;
  hapticsEnabled: boolean;
  isFavorite?: boolean;
  isFavoriteForId?: (instrumentId: string) => boolean;
  onClose: () => void;
  onOpenStrikeChart: (leg: MobileOptionLeg, lotSize: number) => void;
  onOpenUnderlyingChart: () => void;
  onPlacePaperOrder: (params: {
    leg: MobileOptionLeg;
    side: 'LONG' | 'SHORT';
    lots: number;
    lotSize: number;
  }) => boolean | void;
  onCreateStrikeAlert?: (strike: number) => void;
  onToggleFavorite?: (instrumentId: string) => void;
}

export const MobileOptionStrikeSheet: React.FC<MobileOptionStrikeSheetProps> = memo(({
  palette: P,
  provider,
  underlying,
  row,
  initialSide,
  spotPrice,
  lotSize: lotSizeProp,
  workerBaseUrl,
  isOnline = true,
  isLiveMarket,
  hapticsEnabled,
  isFavorite = false,
  isFavoriteForId,
  onClose,
  onOpenStrikeChart,
  onOpenUnderlyingChart,
  onPlacePaperOrder,
  onCreateStrikeAlert,
  onToggleFavorite,
}) => {
  const [activeSide, setActiveSide] = useState<'CALL' | 'PUT'>(initialSide);
  const [lots, setLots] = useState<number>(1);
  const [depthOpen, setDepthOpen] = useState<boolean>(true);
  const [liveFyersDepth, setLiveFyersDepth] = useState<FyersCentralDepthResponse | null>(null);
  const sheetSwipe = useSheetSwipeDismiss(onClose, {
    resetKey: `${provider}:${underlying}:${row.strike}`,
    onWillDismiss: () => triggerMobileHaptic('light', hapticsEnabled),
  });

  useEffect(() => {
    setActiveSide(initialSide);
  }, [initialSide, row.strike, provider, underlying]);

  // Escape key dismissal for accessibility & desktop web ergonomics
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const isNse = provider === 'NSE';
  const effectiveLiveMarket = isOnline && isLiveMarket;
  const leg = activeSide === 'CALL' ? row.call : row.put;

  // Fetch & poll genuine 5-level Exchange L2 Market Depth from Central FYERS Hub when NSE contract is open & online
  useEffect(() => {
    setLiveFyersDepth(null);
    if (!isNse || !workerBaseUrl || !isOnline || !depthOpen) return;
    const rawSym = String(leg.symbol || '').trim();
    if (!rawSym || !/^(?:NSE|BSE|MCX):/i.test(rawSym)) return;

    let cancelled = false;
    let timerId: number | null = null;
    let activeAbort: AbortController | null = null;

    const pullDepth = async () => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      activeAbort?.abort();
      const controller = new AbortController();
      activeAbort = controller;
      try {
        const res = await fetchFyersCentralDepthFromWorker(workerBaseUrl, rawSym, controller.signal, effectiveLiveMarket);
        if (!cancelled && res) {
          setLiveFyersDepth(res);
        }
      } catch {
        // Non-fatal network error — retry on next poll
      }
      if (!cancelled && effectiveLiveMarket && typeof window !== 'undefined') {
        if (timerId !== null) window.clearTimeout(timerId);
        timerId = window.setTimeout(() => {
          void pullDepth();
        }, 2_000);
      }
    };

    const onVisibilityChange = () => {
      if (cancelled || typeof document === 'undefined') return;
      if (document.visibilityState === 'visible') {
        if (timerId !== null && typeof window !== 'undefined') {
          window.clearTimeout(timerId);
          timerId = null;
        }
        void pullDepth();
      }
    };

    void pullDepth();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      cancelled = true;
      activeAbort?.abort();
      if (timerId !== null && typeof window !== 'undefined') window.clearTimeout(timerId);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [isNse, workerBaseUrl, isOnline, depthOpen, effectiveLiveMarket, leg.symbol]);

  const lotSize = useMemo(
    () => (isNse ? (lotSizeProp && lotSizeProp > 1 ? Math.round(lotSizeProp) : getIndianLotSize(underlying, true)) : 1),
    [isNse, lotSizeProp, underlying],
  );
  const totalQty = lots * lotSize;

  const contractTitle = useMemo(
    () =>
      isNse
        ? formatIndianOptionContractTitle({
            underlying,
            expiry: leg.expiry,
            expiryFormatted: leg.expiryDateFormatted,
            strike: leg.strike,
            side: activeSide,
          })
        : `${underlying} ${leg.expiryDateFormatted || leg.expiry} ${leg.strike} ${activeSide}`,
    [isNse, underlying, leg.expiry, leg.expiryDateFormatted, leg.strike, activeSide],
  );

  const optInstrumentId = useMemo(
    () =>
      buildMobileOptionInstrumentId({
        provider,
        underlying,
        expiry: leg.expiry,
        strike: leg.strike,
        side: activeSide,
      }),
    [provider, underlying, leg.expiry, leg.strike, activeSide],
  );

  const resolvedFavorite = isFavoriteForId ? isFavoriteForId(optInstrumentId) : isFavorite;

  const fallbackDepth = useMemo(
    () =>
      buildOptionMarketDepth({
        ltp: leg.ltp,
        bid: leg.bid,
        ask: leg.ask,
        oi: leg.oi,
        volume: leg.volume,
        lotSize,
        iv: leg.iv,
        strike: leg.strike,
      }),
    [leg.ltp, leg.bid, leg.ask, leg.oi, leg.volume, lotSize, leg.iv, leg.strike],
  );
  const depth = liveFyersDepth ?? fallbackDepth;
  const effectiveLtp =
    liveFyersDepth && Number.isFinite(liveFyersDepth.ltp) && liveFyersDepth.ltp > 0
      ? liveFyersDepth.ltp
      : Number.isFinite(leg.ltp)
        ? leg.ltp
        : 0;
  const effectiveLeg = useMemo<MobileOptionLeg>(
    () => ({
      ...leg,
      ltp: effectiveLtp,
      bid:
        liveFyersDepth?.bids?.[0]?.price && liveFyersDepth.bids[0].price > 0
          ? liveFyersDepth.bids[0].price
          : leg.bid,
      ask:
        liveFyersDepth?.asks?.[0]?.price && liveFyersDepth.asks[0].price > 0
          ? liveFyersDepth.asks[0].price
          : leg.ask,
    }),
    [leg, effectiveLtp, liveFyersDepth],
  );
  const canTrade = Number.isFinite(effectiveLtp) && effectiveLtp > 0;

  const buyMargin = useMemo(
    () =>
      canTrade
        ? calculateMobileEntryFeeAndMargin({
            accountId: isNse ? 'nse_inr' : 'coindcx_usd',
            instrumentId: optInstrumentId,
            symbol: contractTitle,
            side: 'LONG',
            price: effectiveLtp,
            qty: totalQty,
            lots,
            lotSize,
            optionMeta: {
              provider,
              underlying,
              expiry: leg.expiry,
              strike: leg.strike,
              side: activeSide,
              lotSize,
              ltp: effectiveLtp,
              iv: leg.iv,
            },
          }).marginRequired
        : 0,
    [canTrade, isNse, optInstrumentId, contractTitle, effectiveLtp, totalQty, lots, lotSize, provider, underlying, leg.expiry, leg.strike, leg.iv, activeSide],
  );

  const sellMargin = useMemo(
    () =>
      canTrade
        ? calculateMobileEntryFeeAndMargin({
            accountId: isNse ? 'nse_inr' : 'coindcx_usd',
            instrumentId: optInstrumentId,
            symbol: contractTitle,
            side: 'SHORT',
            price: effectiveLtp,
            qty: totalQty,
            lots,
            lotSize,
            optionMeta: {
              provider,
              underlying,
              expiry: leg.expiry,
              strike: leg.strike,
              side: activeSide,
              lotSize,
              ltp: effectiveLtp,
              iv: leg.iv,
            },
          }).marginRequired
        : 0,
    [canTrade, isNse, optInstrumentId, contractTitle, effectiveLtp, totalQty, lots, lotSize, provider, underlying, leg.expiry, leg.strike, leg.iv, activeSide],
  );

  const currency: 'INR' | 'USD' = 'INR';
  const quotePrefix = isNse ? '₹' : '$';
  const qtyLocale = isNse ? 'en-IN' : 'en-US';
  const fmtPx = (v: number) => {
    if (!Number.isFinite(v) || v <= 0) return '—';
    if (!isNse && v < 1) return v.toFixed(4);
    return v.toFixed(2);
  };
  const fmtQuotedPx = (v: number) => {
    const raw = fmtPx(v);
    return raw === '—' ? raw : `${quotePrefix}${raw}`;
  };
  const safeChange = Number.isFinite(depth.change) ? depth.change : 0;
  const safeChangePct = Number.isFinite(depth.changePct) ? depth.changePct : 0;
  const changePositive = safeChange >= 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={contractTitle}
      data-testid="mobile-options-strike-modal"
      className="iv-backdrop-enter"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 82,
        backgroundColor: 'rgba(6, 10, 18, 0.72)',
        overscrollBehavior: 'contain',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
      }}
    >
      <div
        className="iv-sheet-enter"
        onClick={(e) => e.stopPropagation()}
        {...sheetSwipe.containerTouchHandlers}
        style={{
          width: '100%',
          maxWidth: 460,
          maxHeight: '90dvh',
          overflowY: 'auto',
          WebkitOverflowScrolling: 'touch',
          overscrollBehavior: 'contain',
          backgroundColor: P.surface,
          borderTop: `1px solid ${P.borderStrong}`,
          borderRadius: '18px 18px 0 0',
          padding: '6px 14px calc(14px + env(safe-area-inset-bottom, 0px))',
          display: 'flex',
          flexDirection: 'column',
          gap: 11,
          boxShadow: '0 -16px 44px rgba(0, 0, 0, 0.52)',
          fontVariantNumeric: 'tabular-nums',
          ...sheetSwipe.dragStyle,
        }}
      >
        {/* Bottom-sheet Drag Handle */}
        <div
          {...sheetSwipe.handleTouchHandlers}
          data-testid="strike-sheet-drag-handle"
          style={{ padding: '4px 0 2px', cursor: 'grab', touchAction: 'none', flexShrink: 0 }}
        >
          <div
            aria-hidden="true"
            style={{
              width: 38,
              height: 4,
              borderRadius: 999,
              backgroundColor: P.borderStrong,
              margin: '0 auto',
            }}
          />
        </div>
        {/* Contract Header (Dhan Style) */}
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <strong
                data-testid="strike-sheet-title"
                style={{ fontSize: 15.5, fontWeight: 800, color: P.textStrong, letterSpacing: '-0.01em' }}
              >
                {contractTitle}
              </strong>
              <button
                type="button"
                aria-label="Open Option Strike Chart"
                onClick={() => {
                  triggerMobileHaptic('light', hapticsEnabled);
                  onClose();
                  onOpenStrikeChart(effectiveLeg, lotSize);
                }}
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 7,
                  border: '1px solid rgba(245, 158, 11, 0.45)',
                  backgroundColor: 'rgba(245, 158, 11, 0.16)',
                  color: '#F59E0B',
                  display: 'inline-grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <ExternalLink size={13} />
              </button>
            </div>

            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 4 }}>
              <span
                data-testid="strike-sheet-ltp"
                style={{ fontSize: 24, fontWeight: 900, color: P.textStrong, lineHeight: 1.1 }}
              >
                {fmtQuotedPx(effectiveLtp)}
              </span>
              <span
                style={{
                  fontSize: 12.5,
                  fontWeight: 800,
                  color: changePositive ? P.green : P.red,
                }}
              >
                {changePositive ? '+' : ''}
                {safeChange.toFixed(2)} ({changePositive ? '+' : ''}
                {safeChangePct.toFixed(2)}%) {changePositive ? '↗' : '↘'}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 3, fontSize: 10.5, color: P.muted }}>
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 99,
                  backgroundColor: effectiveLiveMarket ? P.green : P.muted,
                  display: 'inline-block',
                }}
              />
              <span>{!isOnline ? `OFFLINE · ${provider}` : effectiveLiveMarket ? `LIVE from ${provider}` : `CLOSED from ${provider}`}</span>
              <span>·</span>
              <span>Spot {Number.isFinite(spotPrice) && spotPrice > 0 ? fmtQuotedPx(spotPrice) : '—'}</span>
            </div>
          </div>

          <button
            type="button"
            aria-label="Close Strike Details"
            onClick={onClose}
            style={{
              width: 34,
              height: 34,
              borderRadius: 99,
              border: `1px solid ${P.borderStrong}`,
              backgroundColor: P.surfaceAlt,
              color: P.text,
              display: 'grid',
              placeItems: 'center',
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Instant CALL / PUT Switcher */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          {(
            [
              {
                side: 'CALL',
                ltp: activeSide === 'CALL' ? effectiveLtp : row.call.ltp,
                label: `${isNse ? 'CALL (CE)' : 'CALL'} · ${fmtQuotedPx(activeSide === 'CALL' ? effectiveLtp : row.call.ltp)}`,
                color: P.red,
              },
              {
                side: 'PUT',
                ltp: activeSide === 'PUT' ? effectiveLtp : row.put.ltp,
                label: `${isNse ? 'PUT (PE)' : 'PUT'} · ${fmtQuotedPx(activeSide === 'PUT' ? effectiveLtp : row.put.ltp)}`,
                color: P.green,
              },
            ] as const
          ).map((tab) => {
            const active = activeSide === tab.side;
            const tabDisabled = !active && (!Number.isFinite(tab.ltp) || tab.ltp <= 0);
            return (
              <button
                key={tab.side}
                type="button"
                disabled={tabDisabled}
                data-testid={`strike-sheet-side-${tab.side.toLowerCase()}`}
                onClick={() => {
                  if (tabDisabled) return;
                  triggerMobileHaptic('light', hapticsEnabled);
                  setActiveSide(tab.side);
                }}
                style={{
                  padding: '6px 8px',
                  borderRadius: 8,
                  border: `1px solid ${active ? tab.color : P.border}`,
                  backgroundColor: active
                    ? tab.side === 'CALL'
                      ? 'rgba(242, 54, 69, 0.14)'
                      : 'rgba(16, 185, 129, 0.14)'
                    : P.inputBg,
                  color: active ? tab.color : P.muted,
                  opacity: tabDisabled ? 0.45 : 1,
                  fontSize: 11.5,
                  fontWeight: 800,
                  cursor: tabDisabled ? 'not-allowed' : 'pointer',
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* OHLC Strip (Open | High | Low | Prev. Close) */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
            gap: 6,
            padding: '8px 10px',
            borderRadius: 10,
            backgroundColor: P.inputBg,
            border: `1px solid ${P.border}`,
          }}
        >
          {[
            { label: 'Open', val: fmtPx(depth.open) },
            { label: 'High', val: fmtPx(depth.high) },
            { label: 'Low', val: fmtPx(depth.low) },
            { label: 'Prev. Close', val: fmtPx(depth.prevClose) },
          ].map((item) => (
            <div key={item.label}>
              <div style={{ fontSize: 10, color: P.muted, fontWeight: 600 }}>{item.label}</div>
              <div style={{ fontSize: 12.5, fontWeight: 800, color: P.textStrong, marginTop: 2 }}>{item.val}</div>
            </div>
          ))}
        </div>

        {/* Full Greeks Compact Strip (IV | Delta | Theta | Gamma | Vega) */}
        <div
          data-testid="strike-sheet-greeks"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
            gap: 5,
            padding: '7px 8px',
            borderRadius: 10,
            backgroundColor: P.surfaceAlt,
            border: `1px solid ${P.border}`,
            textAlign: 'center',
          }}
        >
          {[
            { label: 'IV', val: Number.isFinite(leg.iv) && leg.iv > 0 ? `${leg.iv.toFixed(1)}%` : '—', color: '#F59E0B' },
            { label: 'Delta Δ', val: Number.isFinite(leg.delta) ? leg.delta.toFixed(2) : '—', color: leg.delta < 0 ? P.red : P.green },
            { label: 'Theta Θ', val: Number.isFinite(leg.theta) ? leg.theta.toFixed(1) : '—', color: P.red },
            { label: 'Gamma Γ', val: Number.isFinite(leg.gamma) ? leg.gamma.toFixed(4) : '—', color: '#38BDF8' },
            { label: 'Vega ν', val: Number.isFinite(leg.vega) ? leg.vega.toFixed(2) : '—', color: P.accentText },
          ].map((g) => (
            <div key={g.label}>
              <div style={{ fontSize: 9, color: P.muted, fontWeight: 700 }}>{g.label}</div>
              <div style={{ fontSize: 11.5, fontWeight: 800, color: g.color, marginTop: 1 }}>{g.val}</div>
            </div>
          ))}
        </div>

        {/* Markets Depth (5-Level Buy Orders vs Sell Orders — Dhan Style) */}
        <div
          data-testid="strike-sheet-depth"
          style={{
            borderRadius: 12,
            backgroundColor: P.inputBg,
            border: `1px solid ${P.border}`,
            padding: '10px 10px 11px',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <button
            type="button"
            onClick={() => setDepthOpen((v) => !v)}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              background: 'transparent',
              border: 'none',
              padding: 0,
              cursor: 'pointer',
              color: P.textStrong,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 13.5, fontWeight: 800 }}>Markets Depth</span>
              <span
                data-testid="strike-sheet-depth-badge"
                style={{
                  fontSize: 9.5,
                  fontWeight: 700,
                  padding: '1px 6px',
                  borderRadius: 99,
                  backgroundColor: liveFyersDepth ? 'rgba(16, 185, 129, 0.16)' : P.surfaceAlt,
                  color: liveFyersDepth ? P.green : P.muted,
                }}
              >
                {liveFyersDepth ? 'LIVE L2 · FYERS' : 'Indicative Depth'}
              </span>
            </div>
            {depthOpen ? <ChevronUp size={15} color={P.muted} /> : <ChevronDown size={15} color={P.muted} />}
          </button>

          {depthOpen && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                {/* BUY ORDERS */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ fontSize: 11, fontWeight: 800, color: P.green }}>Buy Orders</div>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '32px 1fr 1fr',
                      fontSize: 9.5,
                      fontWeight: 700,
                      color: P.muted,
                      paddingBottom: 3,
                      borderBottom: `1px solid ${P.border}`,
                    }}
                  >
                    <span>Ord</span>
                    <span style={{ textAlign: 'right' }}>Qty</span>
                    <span style={{ textAlign: 'right' }}>Bid</span>
                  </div>
                  {depth.bids.map((b, idx) => (
                    <div
                      key={`bid-${idx}`}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '32px 1fr 1fr',
                        fontSize: 11,
                        padding: '2px 0',
                      }}
                    >
                      <span style={{ color: P.muted }}>{b.orders}</span>
                      <span style={{ textAlign: 'right', color: P.text, fontWeight: 600 }}>
                        {b.qty.toLocaleString(qtyLocale)}
                      </span>
                      <span style={{ textAlign: 'right', color: P.green, fontWeight: 800 }}>
                        {fmtPx(b.price)}
                      </span>
                    </div>
                  ))}
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 10.5,
                      fontWeight: 800,
                      borderTop: `1px solid ${P.border}`,
                      paddingTop: 4,
                      color: P.textStrong,
                    }}
                  >
                    <span>Total</span>
                    <span>{depth.totalBidQty.toLocaleString(qtyLocale)}</span>
                  </div>
                </div>

                {/* SELL ORDERS */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ fontSize: 11, fontWeight: 800, color: P.red }}>Sell Orders</div>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr 32px',
                      fontSize: 9.5,
                      fontWeight: 700,
                      color: P.muted,
                      paddingBottom: 3,
                      borderBottom: `1px solid ${P.border}`,
                    }}
                  >
                    <span>Ask</span>
                    <span style={{ textAlign: 'right' }}>Qty</span>
                    <span style={{ textAlign: 'right' }}>Ord</span>
                  </div>
                  {depth.asks.map((a, idx) => (
                    <div
                      key={`ask-${idx}`}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '1fr 1fr 32px',
                        fontSize: 11,
                        padding: '2px 0',
                      }}
                    >
                      <span style={{ color: P.red, fontWeight: 800 }}>{fmtPx(a.price)}</span>
                      <span style={{ textAlign: 'right', color: P.text, fontWeight: 600 }}>
                        {a.qty.toLocaleString(qtyLocale)}
                      </span>
                      <span style={{ textAlign: 'right', color: P.muted }}>{a.orders}</span>
                    </div>
                  ))}
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 10.5,
                      fontWeight: 800,
                      borderTop: `1px solid ${P.border}`,
                      paddingTop: 4,
                      color: P.textStrong,
                    }}
                  >
                    <span>{depth.totalAskQty.toLocaleString(qtyLocale)}</span>
                    <span>Total</span>
                  </div>
                </div>
              </div>

              {/* Bids vs Offers Ratio Bar */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 2 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, fontWeight: 700, color: P.muted }}>
                  <span>Bids</span>
                  <span>Offers</span>
                </div>
                <div
                  style={{
                    height: 18,
                    borderRadius: 6,
                    overflow: 'hidden',
                    display: 'flex',
                    backgroundColor: P.surfaceAlt,
                    fontSize: 10,
                    fontWeight: 800,
                    color: '#FFFFFF',
                  }}
                >
                  <div
                    style={{
                      width: `${depth.bidPct}%`,
                      backgroundColor: '#10B981',
                      display: 'flex',
                      alignItems: 'center',
                      paddingLeft: 6,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                    }}
                  >
                    {depth.bidPct >= 14 ? `${depth.bidPct.toFixed(1)}%` : ''}
                  </div>
                  <div
                    style={{
                      width: `${depth.askPct}%`,
                      backgroundColor: '#EF4444',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'flex-end',
                      paddingRight: 6,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                    }}
                  >
                    {depth.askPct >= 14 ? `${depth.askPct.toFixed(1)}%` : ''}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>

        {/* 4 Dhan-Style Quick Icon Actions (Alert, Watchlist, Underlying Chart, Option Strike Chart) */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8 }}>
          <button
            type="button"
            data-testid="strike-sheet-alert-btn"
            onClick={() => {
              triggerMobileHaptic('light', hapticsEnabled);
              onCreateStrikeAlert?.(row.strike);
              onClose();
            }}
            style={{
              padding: '8px 6px',
              borderRadius: 10,
              border: `1px solid ${P.border}`,
              backgroundColor: P.surfaceAlt,
              color: '#F59E0B',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 3,
              fontSize: 10,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            <Bell size={16} />
            <span>Alert</span>
          </button>

          <button
            type="button"
            data-testid="strike-sheet-fav-btn"
            onClick={() => {
              triggerMobileHaptic('light', hapticsEnabled);
              onToggleFavorite?.(optInstrumentId);
            }}
            style={{
              padding: '8px 6px',
              borderRadius: 10,
              border: `1px solid ${resolvedFavorite ? '#F59E0B' : P.border}`,
              backgroundColor: resolvedFavorite ? 'rgba(245, 158, 11, 0.14)' : P.surfaceAlt,
              color: resolvedFavorite ? '#F59E0B' : P.text,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 3,
              fontSize: 10,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            <Star size={16} fill={resolvedFavorite ? '#F59E0B' : 'none'} />
            <span>{resolvedFavorite ? 'Saved' : 'Watchlist'}</span>
          </button>

          <button
            type="button"
            data-testid="strike-sheet-spot-chart-btn"
            onClick={() => {
              triggerMobileHaptic('light', hapticsEnabled);
              onClose();
              onOpenUnderlyingChart();
            }}
            style={{
              padding: '8px 6px',
              borderRadius: 10,
              border: `1px solid ${P.border}`,
              backgroundColor: P.surfaceAlt,
              color: P.text,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 3,
              fontSize: 10,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            <Layers size={16} />
            <span>{underlying}</span>
          </button>

          <button
            type="button"
            data-testid="strike-sheet-open-chart-btn"
            onClick={() => {
              triggerMobileHaptic('medium', hapticsEnabled);
              onClose();
              onOpenStrikeChart(effectiveLeg, lotSize);
            }}
            style={{
              padding: '8px 6px',
              borderRadius: 10,
              border: `1px solid ${P.accent}`,
              backgroundColor: P.accentSoft,
              color: P.accentText,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 3,
              fontSize: 10,
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            <Activity size={16} />
            <span>Strike Chart</span>
          </button>
        </div>

        {/* Lot Selector + Indian Broker INR Margin Preview */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '8px 10px',
            borderRadius: 10,
            backgroundColor: P.inputBg,
            border: `1px solid ${P.border}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              aria-label="Decrease Lots"
              onClick={() => setLots((v) => Math.max(1, v - 1))}
              style={{
                width: 28,
                height: 28,
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surface,
                color: P.textStrong,
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
              }}
            >
              <Minus size={13} />
            </button>
            <div style={{ textAlign: 'center', minWidth: 56 }}>
              <div style={{ fontSize: 13.5, fontWeight: 800, color: P.textStrong }}>{lots} Lot{lots > 1 ? 's' : ''}</div>
              <div style={{ fontSize: 10, color: P.muted, fontWeight: 700 }}>{totalQty} qty</div>
            </div>
            <button
              type="button"
              aria-label="Increase Lots"
              onClick={() => setLots((v) => Math.min(100, v + 1))}
              style={{
                width: 28,
                height: 28,
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surface,
                color: P.textStrong,
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
              }}
            >
              <Plus size={13} />
            </button>
          </div>

          <div style={{ textAlign: 'right', fontSize: 10.5 }}>
            <div style={{ color: P.muted }}>
              Buy Margin:{' '}
              <strong style={{ color: P.green }}>{formatPaperCurrency(buyMargin, currency)}</strong>
            </div>
            <div style={{ color: P.muted, marginTop: 1 }}>
              Sell Est.:{' '}
              <strong style={{ color: '#F59E0B' }}>{formatPaperCurrency(sellMargin, currency)}</strong>
            </div>
          </div>
        </div>

        {/* Bottom Dual Sell / + Buy Paper Execution Buttons (Dhan Style) */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <button
            type="button"
            data-testid="strike-sheet-sell-btn"
            disabled={!canTrade}
            onClick={() => {
              triggerMobileHaptic('medium', hapticsEnabled);
              const accepted = onPlacePaperOrder({ leg: effectiveLeg, side: 'SHORT', lots, lotSize });
              if (accepted !== false) onClose();
            }}
            style={{
              height: 44,
              borderRadius: 10,
              border: 'none',
              backgroundColor: canTrade ? '#EF4444' : 'rgba(239, 68, 68, 0.45)',
              color: '#FFFFFF',
              fontSize: 14,
              fontWeight: 800,
              cursor: canTrade ? 'pointer' : 'not-allowed',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
            }}
          >
            <span>× Sell</span>
          </button>

          <button
            type="button"
            data-testid="strike-sheet-buy-btn"
            disabled={!canTrade}
            onClick={() => {
              triggerMobileHaptic('success', hapticsEnabled);
              const accepted = onPlacePaperOrder({ leg: effectiveLeg, side: 'LONG', lots, lotSize });
              if (accepted !== false) onClose();
            }}
            style={{
              height: 44,
              borderRadius: 10,
              border: 'none',
              backgroundColor: canTrade ? '#16A34A' : 'rgba(22, 163, 74, 0.45)',
              color: '#FFFFFF',
              fontSize: 14,
              fontWeight: 800,
              cursor: canTrade ? 'pointer' : 'not-allowed',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
            }}
          >
            <span>+ Buy</span>
          </button>
        </div>
      </div>
    </div>
  );
});
MobileOptionStrikeSheet.displayName = 'MobileOptionStrikeSheet';
