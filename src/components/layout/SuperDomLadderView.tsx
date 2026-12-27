import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Crosshair,
  Lock,
  ShieldCheck,
  X,
  Zap,
} from 'lucide-react';
import {
  formatRadarAge,
  formatRadarQty,
  type LiquidityRadarFrame,
} from '../../chart-engine/liquidity-radar';
import {
  buildSuperDomLadder,
  buildSuperDomStepOptions,
  computeSuperDomBarPct,
  resolveDefaultSuperDomStep,
  resolveSuperDomClickOrder,
  type SuperDomOpenPosition,
  type SuperDomRow,
  type SuperDomWorkingOrder,
} from '../../chart-engine/super-dom-ladder';
import { getExchangeSpecification } from '../../services/trading/ExchangeSpecEngine';
import { useAppStore } from '../../store/useAppStore';
import type {
  AppThemeId,
  Instrument,
  OrderBookSnapshotView,
  TimeSalesTradeRecord,
  WideLiquidityBookSnapshot,
} from '../../types/market';

export interface SuperDomPalette {
  bg: string;
  headerBg: string;
  surfaceBg: string;
  border: string;
  text: string;
  subText: string;
  bidText: string;
  bidBar: string;
  bidWallBar: string;
  bidGhostBar: string;
  askText: string;
  askBar: string;
  askWallBar: string;
  askGhostBar: string;
  spoofColor: string;
  spoofBg: string;
  icebergColor: string;
  icebergBg: string;
  accent: string;
  accentBg: string;
  spreadBg: string;
}

export interface SuperDomLadderViewProps {
  instrument: Instrument | null;
  instrumentId: string;
  instrumentSymbol: string;
  pricePrecision: number;
  baseTickSize: number;
  snapshot: OrderBookSnapshotView | null;
  radarFrame: LiquidityRadarFrame | null;
  wideBook?: WideLiquidityBookSnapshot | null;
  trades: ReadonlyArray<TimeSalesTradeRecord>;
  palette: SuperDomPalette;
  appTheme: AppThemeId;
  onCopyPrice: (priceStr: string) => void;
}

function formatDomPrice(price: number, precision: number): string {
  if (!Number.isFinite(price)) return '--';
  return price.toFixed(Math.max(0, Math.min(8, precision)));
}

function formatSignedDelta(delta: number): string {
  const abs = Math.abs(delta);
  if (abs < 0.005) return '';
  const sign = delta > 0 ? '+' : '-';
  if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(1)}k`;
  if (abs >= 10) return `${sign}${Math.round(abs)}`;
  return `${sign}${Number(abs.toFixed(1))}`;
}

function formatSignedPnl(pnl: number, currency: string): string {
  if (!Number.isFinite(pnl)) return '--';
  const sym = currency === 'INR' ? '₹' : '$';
  const sign = pnl > 0 ? '+' : pnl < 0 ? '-' : '';
  return `${sign}${sym}${Math.abs(pnl).toFixed(2)}`;
}

export const SuperDomLadderView: React.FC<SuperDomLadderViewProps> = ({
  instrument,
  instrumentId,
  instrumentSymbol,
  pricePrecision,
  baseTickSize,
  snapshot,
  radarFrame,
  wideBook = null,
  trades,
  palette,
  appTheme,
  onCopyPrice,
}) => {
  const connectedTradingAccount = useAppStore((s) => s.connectedTradingAccount);
  const isLiveChartOrderArmed = useAppStore((s) => s.isLiveChartOrderArmed);
  const setLiveChartOrderArmed = useAppStore((s) => s.setLiveChartOrderArmed);
  const openBrokerConnectPanel = useAppStore((s) => s.openBrokerConnectPanel);
  const placeChartRoutedOrder = useAppStore((s) => s.placeChartRoutedOrder);
  const paperDefaultQty = useAppStore((s) => s.paperDefaultQty);
  const setPaperDefaultQty = useAppStore((s) => s.setPaperDefaultQty);
  const paperOrders = useAppStore((s) => s.paperOrders);
  const paperPositions = useAppStore((s) => s.paperPositions);
  const paperAccount = useAppStore((s) => s.paperAccount);
  const cancelPaperOrder = useAppStore((s) => s.cancelPaperOrder);
  const closePaperPosition = useAppStore((s) => s.closePaperPosition);
  const liveOrders = useAppStore((s) => s.liveOrders);
  const cancelLiveOrder = useAppStore((s) => s.cancelLiveOrder);
  const closeLiveOrder = useAppStore((s) => s.closeLiveOrder);

  const spec = useMemo(
    () => getExchangeSpecification(instrument, instrumentSymbol),
    [instrument, instrumentSymbol],
  );

  const isLiveAccount =
    connectedTradingAccount === 'FYERS' ||
    connectedTradingAccount === 'EXNESS' ||
    connectedTradingAccount === 'COINDCX';

  const isShallow = snapshot?.depthCapability === 'SHALLOW_5';
  const refPrice =
    snapshot?.midpoint ??
    snapshot?.bestBid ??
    snapshot?.bestAsk ??
    (trades.length > 0 ? trades[0].price : null);

  const defaultStep = useMemo(
    () => resolveDefaultSuperDomStep(baseTickSize, refPrice, isShallow),
    [baseTickSize, isShallow, refPrice],
  );
  const stepOptions = useMemo(
    () => buildSuperDomStepOptions(baseTickSize, refPrice, isShallow),
    [baseTickSize, isShallow, refPrice],
  );

  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  const activeStep = selectedStep != null && selectedStep > 0 ? selectedStep : defaultStep;

  // Fixed center price (never jumps tick-by-tick; snaps on instrument change, Center button, or Spacebar)
  const [pinnedCenterPrice, setPinnedCenterPrice] = useState<number | null>(null);
  const [oneClickTradeEnabled, setOneClickTradeEnabled] = useState(false);
  const [qtyInput, setQtyInput] = useState<string>(() =>
    String(paperDefaultQty > 0 ? paperDefaultQty : spec.defaultQty),
  );
  const [hoveredCell, setHoveredCell] = useState<{
    price: number;
    col: 'BID' | 'ASK';
  } | null>(null);
  const [toast, setToast] = useState<{ kind: 'ok' | 'warn' | 'info'; text: string } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const rowsContainerRef = useRef<HTMLDivElement | null>(null);
  const [containerHeightPx, setContainerHeightPx] = useState<number>(506);

  // Measure visible ladder viewport height so market midpoint is mathematically dead-center from Frame 0
  useEffect(() => {
    const el = rowsContainerRef.current;
    if (!el) return;
    const syncHeight = () => {
      const h = el.clientHeight;
      if (h >= 120) {
        setContainerHeightPx((prev) => (Math.abs(prev - h) >= 4 ? h : prev));
      }
    };
    syncHeight();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(syncHeight);
      ro.observe(el);
      return () => ro.disconnect();
    }
    return undefined;
  }, []);

  const dynamicHalfLevels = useMemo(() => {
    const fitRows = Math.max(15, Math.floor(containerHeightPx / 22));
    return Math.max(7, Math.min(24, Math.floor((fitRows - 1) / 2)));
  }, [containerHeightPx]);

  const showToast = useCallback((kind: 'ok' | 'warn' | 'info', text: string) => {
    if (toastTimerRef.current != null) window.clearTimeout(toastTimerRef.current);
    setToast({ kind, text });
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current != null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Reset center & custom step cleanly whenever instrument switches
  useEffect(() => {
    setPinnedCenterPrice(null);
    setSelectedStep(null);
    setHoveredCell(null);
  }, [instrumentId, instrumentSymbol]);

  // Auto-pin initial center price once first live quote arrives
  useEffect(() => {
    if (pinnedCenterPrice == null && refPrice != null && Number.isFinite(refPrice) && refPrice > 0) {
      setPinnedCenterPrice(refPrice);
    }
  }, [pinnedCenterPrice, refPrice]);

  // Keep qty synced if user adjusts default qty elsewhere
  useEffect(() => {
    const nextVal = paperDefaultQty > 0 ? paperDefaultQty : spec.defaultQty;
    setQtyInput(String(nextVal));
  }, [paperDefaultQty, spec.defaultQty]);

  const currentQty = Math.max(
    spec.minStep,
    Number.isFinite(parseFloat(qtyInput)) && parseFloat(qtyInput) > 0
      ? parseFloat(qtyInput)
      : paperDefaultQty || spec.defaultQty,
  );

  const matchesSymbol = useCallback(
    (item: { instrumentId?: string; symbol?: string }): boolean => {
      if (
        instrumentId &&
        item.instrumentId &&
        item.instrumentId.toUpperCase() === instrumentId.toUpperCase()
      ) {
        return true;
      }
      return Boolean(
        instrumentSymbol &&
          item.symbol &&
          item.symbol.toUpperCase() === instrumentSymbol.toUpperCase(),
      );
    },
    [instrumentId, instrumentSymbol],
  );

  // Collect working orders & open positions for the active account (Paper or Connected Live Broker)
  const { workingOrders, openPositions, accountCurrency } = useMemo(() => {
    if (isLiveAccount) {
      const liveWorking: SuperDomWorkingOrder[] = [];
      const livePos: SuperDomOpenPosition[] = [];
      for (let i = 0; i < liveOrders.length; i++) {
        const o = liveOrders[i];
        if (o.broker !== connectedTradingAccount || !matchesSymbol(o)) continue;
        if (o.status === 'OPEN') {
          liveWorking.push({
            id: o.id,
            side: o.side,
            type: o.orderType,
            price: o.price,
            qty: o.qty,
            isLive: true,
          });
        } else if (o.status === 'FILLED') {
          livePos.push({
            id: o.id,
            side: o.side,
            entryPrice: o.price,
            qty: o.qty,
            unrealizedPnl: o.unrealizedPnl ?? 0,
            isLive: true,
          });
        }
      }
      return {
        workingOrders: liveWorking,
        openPositions: livePos,
        accountCurrency: connectedTradingAccount === 'FYERS' ? 'INR' : 'USD',
      };
    }

    const pWorking: SuperDomWorkingOrder[] = [];
    for (let i = 0; i < paperOrders.length; i++) {
      const o = paperOrders[i];
      if (o.status !== 'OPEN' || o.isReplay || !matchesSymbol(o)) continue;
      pWorking.push({
        id: o.id,
        side: o.side,
        type: o.type,
        price: o.price,
        qty: o.qty,
        isLive: false,
      });
    }

    const pPositions: SuperDomOpenPosition[] = [];
    for (let i = 0; i < paperPositions.length; i++) {
      const p = paperPositions[i];
      if (p.isReplay || !matchesSymbol(p)) continue;
      pPositions.push({
        id: p.id,
        side: p.side,
        entryPrice: p.entryPrice,
        qty: p.qty,
        unrealizedPnl: p.unrealizedPnl,
        isLive: false,
      });
    }

    return {
      workingOrders: pWorking,
      openPositions: pPositions,
      accountCurrency: paperAccount.currency || 'USD',
    };
  }, [
    connectedTradingAccount,
    isLiveAccount,
    liveOrders,
    matchesSymbol,
    paperAccount.currency,
    paperOrders,
    paperPositions,
  ]);

  const ladder = useMemo(
    () =>
      buildSuperDomLadder({
        snapshot,
        radarFrame,
        wideBook,
        trades,
        step: activeStep,
        centerPrice: pinnedCenterPrice ?? refPrice,
        halfLevels: dynamicHalfLevels,
        workingOrders,
        openPositions,
      }),
    [
      activeStep,
      dynamicHalfLevels,
      openPositions,
      pinnedCenterPrice,
      radarFrame,
      refPrice,
      snapshot,
      trades,
      wideBook,
      workingOrders,
    ],
  );

  const handleRecenter = useCallback(() => {
    const target = ladder.midpoint ?? ladder.lastTradePrice ?? refPrice;
    if (target != null && Number.isFinite(target) && target > 0) {
      setPinnedCenterPrice(target);
    }
  }, [ladder.lastTradePrice, ladder.midpoint, refPrice]);

  const handleShiftLadder = useCallback(
    (stepsDelta: number) => {
      setPinnedCenterPrice((prev) => {
        const base = prev ?? ladder.centerPrice ?? refPrice ?? 0;
        if (base <= 0) return prev;
        return Math.max(activeStep, Number((base + stepsDelta * activeStep).toPrecision(8)));
      });
    },
    [activeStep, ladder.centerPrice, refPrice],
  );

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (Math.abs(e.deltaY) < 1) return;
      e.preventDefault();
      // Scroll up -> move ladder price higher; scroll down -> lower
      handleShiftLadder(e.deltaY < 0 ? 2 : -2);
    },
    [handleShiftLadder],
  );

  const handleToggleOneClick = useCallback(() => {
    if (connectedTradingAccount === 'NONE') {
      openBrokerConnectPanel();
      showToast('warn', 'Connect Paper Trading or a Broker to trade from DOM');
      return;
    }
    if (!oneClickTradeEnabled) {
      if (isLiveAccount && !isLiveChartOrderArmed) {
        setLiveChartOrderArmed(true);
      }
      setOneClickTradeEnabled(true);
      showToast(
        'info',
        isLiveAccount
          ? `1-Click LIVE (${connectedTradingAccount}) ARMED`
          : '1-Click Paper SuperDOM ARMED',
      );
    } else {
      setOneClickTradeEnabled(false);
      showToast('info', 'Watch Mode (1-Click locked)');
    }
  }, [
    connectedTradingAccount,
    isLiveAccount,
    isLiveChartOrderArmed,
    oneClickTradeEnabled,
    openBrokerConnectPanel,
    setLiveChartOrderArmed,
    showToast,
  ]);

  const handleCellClick = useCallback(
    (row: SuperDomRow, col: 'BID' | 'ASK') => {
      const priceStr = formatDomPrice(row.price, pricePrecision);
      if (!oneClickTradeEnabled) {
        onCopyPrice(priceStr);
        showToast('info', `Copied ${priceStr} (enable 1-Click to trade)`);
        return;
      }

      if (connectedTradingAccount === 'NONE') {
        openBrokerConnectPanel();
        showToast('warn', 'Connect Paper Trading or a Broker first');
        return;
      }

      const intent = resolveSuperDomClickOrder({
        column: col,
        clickedPrice: row.price,
        bestBid: ladder.bestBidPrice,
        bestAsk: ladder.bestAskPrice,
        midpoint: ladder.midpoint,
        precision: pricePrecision,
      });

      const res = placeChartRoutedOrder({
        side: intent.side,
        type: intent.orderType,
        qty: currentQty,
        price: intent.price,
        entryReferencePrice:
          intent.side === 'BUY'
            ? ladder.bestAskPrice ?? ladder.midpoint ?? intent.price
            : ladder.bestBidPrice ?? ladder.midpoint ?? intent.price,
        symbol: instrumentSymbol,
        instrumentId: instrumentId || instrumentSymbol,
      });

      if (!res.ok) {
        showToast('warn', res.reason || 'Order blocked');
      } else {
        showToast('ok', `${intent.label} × ${currentQty}`);
      }
    },
    [
      connectedTradingAccount,
      currentQty,
      instrumentId,
      instrumentSymbol,
      ladder.bestAskPrice,
      ladder.bestBidPrice,
      ladder.midpoint,
      onCopyPrice,
      oneClickTradeEnabled,
      openBrokerConnectPanel,
      placeChartRoutedOrder,
      pricePrecision,
      showToast,
    ],
  );

  const handleCancelOrder = useCallback(
    (ord: SuperDomWorkingOrder, e: React.MouseEvent) => {
      e.stopPropagation();
      if (ord.isLive) {
        cancelLiveOrder(ord.id);
      } else {
        cancelPaperOrder(ord.id);
      }
      showToast('info', `Cancelled ${ord.side} ${ord.qty} @ ${formatDomPrice(ord.price, pricePrecision)}`);
    },
    [cancelLiveOrder, cancelPaperOrder, pricePrecision, showToast],
  );

  const handleMarketOrder = useCallback(
    (side: 'BUY' | 'SELL') => {
      if (connectedTradingAccount === 'NONE') {
        openBrokerConnectPanel();
        showToast('warn', 'Connect Paper Trading or a Broker first');
        return;
      }
      if (isLiveAccount && !isLiveChartOrderArmed) {
        showToast('warn', `Enable 1-Click Trade to arm ${connectedTradingAccount} orders`);
        return;
      }
      const refExec =
        side === 'BUY'
          ? ladder.bestAskPrice ?? ladder.midpoint ?? ladder.lastTradePrice ?? 0
          : ladder.bestBidPrice ?? ladder.midpoint ?? ladder.lastTradePrice ?? 0;
      if (refExec <= 0) {
        showToast('warn', 'Waiting for live market quote');
        return;
      }
      const res = placeChartRoutedOrder({
        side,
        type: 'MARKET',
        qty: currentQty,
        entryReferencePrice: refExec,
        symbol: instrumentSymbol,
        instrumentId: instrumentId || instrumentSymbol,
      });
      if (!res.ok) {
        showToast('warn', res.reason || 'Order blocked');
      } else {
        showToast('ok', `${side} MKT ${currentQty} @ ${formatDomPrice(refExec, pricePrecision)}`);
      }
    },
    [
      connectedTradingAccount,
      currentQty,
      instrumentId,
      instrumentSymbol,
      isLiveAccount,
      isLiveChartOrderArmed,
      ladder.bestAskPrice,
      ladder.bestBidPrice,
      ladder.lastTradePrice,
      ladder.midpoint,
      openBrokerConnectPanel,
      placeChartRoutedOrder,
      pricePrecision,
      showToast,
    ],
  );

  const handleCancelAllOrders = useCallback(() => {
    if (workingOrders.length === 0) return;
    for (let i = 0; i < workingOrders.length; i++) {
      const ord = workingOrders[i];
      if (ord.isLive) cancelLiveOrder(ord.id);
      else cancelPaperOrder(ord.id);
    }
    showToast('info', `Cancelled ${workingOrders.length} open order${workingOrders.length > 1 ? 's' : ''}`);
  }, [cancelLiveOrder, cancelPaperOrder, showToast, workingOrders]);

  const handleFlattenPositions = useCallback(() => {
    if (openPositions.length === 0) return;
    for (let i = 0; i < openPositions.length; i++) {
      const pos = openPositions[i];
      const exitRef =
        pos.side === 'BUY'
          ? ladder.bestBidPrice ?? ladder.midpoint ?? undefined
          : ladder.bestAskPrice ?? ladder.midpoint ?? undefined;
      if (pos.isLive) closeLiveOrder(pos.id, exitRef);
      else closePaperPosition(pos.id, exitRef);
    }
    showToast('info', `Flattened ${instrumentSymbol}`);
  }, [
    closeLiveOrder,
    closePaperPosition,
    instrumentSymbol,
    ladder.bestAskPrice,
    ladder.bestBidPrice,
    ladder.midpoint,
    openPositions,
    showToast,
  ]);

  const isLight = appTheme === 'light';
  const isTradeArmed = oneClickTradeEnabled && connectedTradingAccount !== 'NONE';
  const tradeAccountLabel =
    connectedTradingAccount === 'NONE'
      ? 'Connect'
      : connectedTradingAccount === 'PAPER'
        ? 'PAPER'
        : connectedTradingAccount;

  return (
    <div
      data-testid="superdom-ladder-view"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.code === 'Space' && (e.target as HTMLElement)?.tagName !== 'INPUT') {
          e.preventDefault();
          handleRecenter();
        }
      }}
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        outline: 'none',
      }}
    >
      {/* SuperDOM Controls Strip: Center/Shift + Auto Step + Safe 1-Click Trade + Qty */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 5,
          padding: '6px 8px',
          backgroundColor: palette.headerBg,
          borderBottom: `1px solid ${palette.border}`,
          flexShrink: 0,
        }}
      >
        {/* Row 1: Re-center, Ladder Shift & Step Selector */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
            <button
              type="button"
              data-testid="superdom-recenter-btn"
              title="Re-center ladder on live midpoint (Space)"
              onClick={handleRecenter}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '2px 7px',
                borderRadius: 4,
                fontSize: 10.5,
                fontWeight: 700,
                cursor: 'pointer',
                border: `1px solid ${ladder.isPriceOffCenter ? palette.accent : palette.border}`,
                backgroundColor: ladder.isPriceOffCenter ? palette.accentBg : palette.surfaceBg,
                color: ladder.isPriceOffCenter ? palette.accent : palette.text,
              }}
            >
              <Crosshair size={11} />
              <span>Center</span>
            </button>
            <button
              type="button"
              data-testid="superdom-shift-up"
              title="Shift ladder higher"
              aria-label="Shift ladder higher"
              onClick={() => handleShiftLadder(4)}
              style={{
                background: palette.surfaceBg,
                border: `1px solid ${palette.border}`,
                borderRadius: 4,
                padding: '2px 3px',
                color: palette.subText,
                cursor: 'pointer',
                display: 'inline-flex',
              }}
            >
              <ChevronUp size={12} />
            </button>
            <button
              type="button"
              data-testid="superdom-shift-down"
              title="Shift ladder lower"
              aria-label="Shift ladder lower"
              onClick={() => handleShiftLadder(-4)}
              style={{
                background: palette.surfaceBg,
                border: `1px solid ${palette.border}`,
                borderRadius: 4,
                padding: '2px 3px',
                color: palette.subText,
                cursor: 'pointer',
                display: 'inline-flex',
              }}
            >
              <ChevronDown size={12} />
            </button>
          </div>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10, color: palette.subText }}>
            <span>Tick</span>
            <select
              aria-label="SuperDOM Ladder Step"
              data-testid="superdom-step-select"
              value={activeStep}
              onChange={(e) => setSelectedStep(Number(e.target.value))}
              style={{
                backgroundColor: palette.surfaceBg,
                color: palette.text,
                border: `1px solid ${palette.border}`,
                borderRadius: 4,
                fontSize: 10.5,
                padding: '1px 4px',
                cursor: 'pointer',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              }}
            >
              {stepOptions.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* Row 2: Safe 1-Click Trade Lock + Qty Input */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <button
            type="button"
            data-testid="superdom-trade-toggle"
            title={
              isTradeArmed
                ? `1-Click SuperDOM ACTIVE on ${tradeAccountLabel} — click to lock back to Watch Mode`
                : 'Watch Mode (clicks copy price) — click to arm 1-Click Limit/Stop execution'
            }
            onClick={handleToggleOneClick}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '3px 7px',
              borderRadius: 5,
              fontSize: 10,
              fontWeight: 700,
              cursor: 'pointer',
              letterSpacing: '0.02em',
              border: `1px solid ${
                isTradeArmed
                  ? isLiveAccount
                    ? palette.spoofColor
                    : palette.bidText
                  : palette.border
              }`,
              backgroundColor: isTradeArmed
                ? isLiveAccount
                  ? palette.spoofBg
                  : palette.bidBar
                : palette.surfaceBg,
              color: isTradeArmed
                ? isLiveAccount
                  ? palette.spoofColor
                  : palette.bidText
                : palette.subText,
            }}
          >
            {isTradeArmed ? <ShieldCheck size={11} /> : <Lock size={11} />}
            <span>{isTradeArmed ? `1-Click · ${tradeAccountLabel}` : `Watch · ${tradeAccountLabel}`}</span>
          </button>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10, color: palette.subText }}>
            <span>Qty</span>
            <input
              type="number"
              data-testid="superdom-qty-input"
              aria-label="SuperDOM Order Quantity"
              min={spec.minStep}
              step={spec.minStep}
              value={qtyInput}
              onChange={(e) => {
                setQtyInput(e.target.value);
                const parsed = parseFloat(e.target.value);
                if (Number.isFinite(parsed) && parsed > 0) {
                  setPaperDefaultQty(parsed);
                }
              }}
              style={{
                width: 62,
                padding: '2px 5px',
                borderRadius: 4,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.surfaceBg,
                color: palette.text,
                fontSize: 10.5,
                fontWeight: 600,
                textAlign: 'right',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              }}
            />
          </label>
        </div>

        {/* Active Position Strip (when holding position on current symbol) */}
        {ladder.netPositionSide && ladder.netPositionQty > 0 && (
          <div
            data-testid="superdom-position-strip"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '3px 7px',
              borderRadius: 4,
              backgroundColor:
                ladder.netPositionSide === 'BUY' ? palette.bidGhostBar : palette.askGhostBar,
              border: `1px solid ${
                ladder.netPositionSide === 'BUY' ? palette.bidText : palette.askText
              }`,
              fontSize: 10.5,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            }}
          >
            <span
              style={{
                fontWeight: 700,
                color: ladder.netPositionSide === 'BUY' ? palette.bidText : palette.askText,
              }}
            >
              {ladder.netPositionSide === 'BUY' ? 'LONG' : 'SHORT'} {formatRadarQty(ladder.netPositionQty)} @{' '}
              {ladder.avgEntryPrice != null
                ? formatDomPrice(ladder.avgEntryPrice, pricePrecision)
                : '--'}
            </span>
            <span
              style={{
                fontWeight: 700,
                color:
                  ladder.totalUnrealizedPnl > 0
                    ? palette.bidText
                    : ladder.totalUnrealizedPnl < 0
                      ? palette.askText
                      : palette.subText,
              }}
            >
              {formatSignedPnl(ladder.totalUnrealizedPnl, accountCurrency)}
            </span>
          </div>
        )}
      </div>

      {/* 5-Column SuperDOM Header */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '32px minmax(58px, 1fr) minmax(72px, 1.05fr) minmax(58px, 1fr) 32px',
          padding: '4px 4px',
          fontSize: 9.5,
          fontWeight: 700,
          color: palette.subText,
          borderBottom: `1px solid ${palette.border}`,
          backgroundColor: palette.bg,
          textTransform: 'uppercase',
          letterSpacing: '0.03em',
          flexShrink: 0,
        }}
      >
        <span style={{ textAlign: 'center' }} title="Bid Pulling / Stacking Delta or Spoof/Iceberg">
          Δ
        </span>
        <span style={{ textAlign: 'right', paddingRight: 6, color: palette.bidText }}>Bid</span>
        <span style={{ textAlign: 'center' }}>Price</span>
        <span style={{ textAlign: 'left', paddingLeft: 6, color: palette.askText }}>Ask</span>
        <span style={{ textAlign: 'center' }} title="Ask Pulling / Stacking Delta or Spoof/Iceberg">
          Δ
        </span>
      </div>

      {/* Fixed Price Ladder Rows (Exact-Fit Centered Layout; wheel shifts centerPrice smoothly) */}
      <div
        ref={rowsContainerRef}
        data-testid="superdom-rows-container"
        onWheel={handleWheel}
        style={{
          flex: 1,
          minHeight: 0,
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          backgroundColor: palette.bg,
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        {ladder.rows.map((row) => {
          const priceStr = formatDomPrice(row.price, pricePrecision);
          const bidPct = computeSuperDomBarPct(row.bidQty, ladder.maxBookQty);
          const askPct = computeSuperDomBarPct(row.askQty, ladder.maxBookQty);
          const bidHasGhost = row.bidGhostPeakQty > row.bidQty * 1.15;
          const askHasGhost = row.askGhostPeakQty > row.askQty * 1.15;
          const bidGhostPct = bidHasGhost
            ? computeSuperDomBarPct(row.bidGhostPeakQty, ladder.maxBookQty)
            : 0;
          const askGhostPct = askHasGhost
            ? computeSuperDomBarPct(row.askGhostPeakQty, ladder.maxBookQty)
            : 0;

          const bidHovered = hoveredCell?.price === row.price && hoveredCell.col === 'BID';
          const askHovered = hoveredCell?.price === row.price && hoveredCell.col === 'ASK';

          const bidOrderPreview = isTradeArmed
            ? resolveSuperDomClickOrder({
                column: 'BID',
                clickedPrice: row.price,
                bestBid: ladder.bestBidPrice,
                bestAsk: ladder.bestAskPrice,
                midpoint: ladder.midpoint,
                precision: pricePrecision,
              })
            : null;
          const askOrderPreview = isTradeArmed
            ? resolveSuperDomClickOrder({
                column: 'ASK',
                clickedPrice: row.price,
                bestBid: ladder.bestBidPrice,
                bestAsk: ladder.bestAskPrice,
                midpoint: ladder.midpoint,
                precision: pricePrecision,
              })
            : null;

          const bidDeltaText = row.bidHasSpoof
            ? `⚡`
            : row.bidIsIceberg
              ? `❄`
              : Math.abs(row.bidDeltaQty) >= ladder.maxBookQty * 0.04
                ? formatSignedDelta(row.bidDeltaQty)
                : '';
          const askDeltaText = row.askHasSpoof
            ? `⚡`
            : row.askIsIceberg
              ? `❄`
              : Math.abs(row.askDeltaQty) >= ladder.maxBookQty * 0.04
                ? formatSignedDelta(row.askDeltaQty)
                : '';

          const bidTooltip = [
            isTradeArmed && bidOrderPreview
              ? `Click: ${bidOrderPreview.label} × ${currentQty}`
              : `Bid @ ${priceStr} (click to copy)`,
            row.bidQty > 0 ? `Bid Size: ${formatRadarQty(row.bidQty)}` : 'Empty bid rung',
            row.bidHasSpoof ? `⚡ PULLED -${row.bidPulledPct}%` : '',
            row.bidIsIceberg ? '❄ ICEBERG Absorbing' : '',
            row.bidIsWall && row.bidAgeMs >= 1000 ? `Wall Age: ${formatRadarAge(row.bidAgeMs)}` : '',
          ]
            .filter(Boolean)
            .join(' · ');

          const askTooltip = [
            isTradeArmed && askOrderPreview
              ? `Click: ${askOrderPreview.label} × ${currentQty}`
              : `Ask @ ${priceStr} (click to copy)`,
            row.askQty > 0 ? `Ask Size: ${formatRadarQty(row.askQty)}` : 'Empty ask rung',
            row.askHasSpoof ? `⚡ PULLED -${row.askPulledPct}%` : '',
            row.askIsIceberg ? '❄ ICEBERG Absorbing' : '',
            row.askIsWall && row.askAgeMs >= 1000 ? `Wall Age: ${formatRadarAge(row.askAgeMs)}` : '',
          ]
            .filter(Boolean)
            .join(' · ');

          const rowBg = row.isInsideSpread
            ? isLight
              ? 'rgba(15, 23, 42, 0.03)'
              : 'rgba(148, 163, 184, 0.04)'
            : 'transparent';

          return (
            <div
              key={row.bucketIdx}
              data-testid="superdom-row"
              data-price={priceStr}
              style={{
                display: 'grid',
                gridTemplateColumns:
                  '32px minmax(58px, 1fr) minmax(72px, 1.05fr) minmax(58px, 1fr) 32px',
                alignItems: 'center',
                height: 22,
                fontSize: 10.5,
                lineHeight: '22px',
                backgroundColor: rowBg,
                borderBottom: `1px solid ${
                  isLight ? 'rgba(15, 23, 42, 0.045)' : 'rgba(148, 163, 184, 0.055)'
                }`,
              }}
            >
              {/* Col 1: Bid Delta / Spoof / Iceberg */}
              <div
                style={{
                  textAlign: 'center',
                  fontSize: 9.5,
                  fontWeight: 700,
                  color: row.bidHasSpoof
                    ? palette.spoofColor
                    : row.bidIsIceberg
                      ? palette.icebergColor
                      : row.bidDeltaQty > 0
                        ? palette.icebergColor
                        : palette.spoofColor,
                  overflow: 'hidden',
                  whiteSpace: 'nowrap',
                }}
              >
                {bidDeltaText}
              </div>

              {/* Col 2: Bid Depth Cell + Working BUY Orders + 1-Click BUY */}
              <div
                data-testid="superdom-bid-cell"
                data-price={priceStr}
                title={bidTooltip}
                onMouseEnter={() => setHoveredCell({ price: row.price, col: 'BID' })}
                onMouseLeave={() => setHoveredCell(null)}
                onClick={() => handleCellClick(row, 'BID')}
                style={{
                  position: 'relative',
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'flex-end',
                  paddingRight: 5,
                  paddingLeft: 3,
                  cursor: 'pointer',
                  overflow: 'hidden',
                  backgroundColor:
                    bidHovered && isTradeArmed
                      ? palette.bidWallBar
                      : bidHovered
                        ? palette.bidGhostBar
                        : 'transparent',
                }}
              >
                {bidHasGhost && (
                  <div
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      top: 1,
                      bottom: 1,
                      right: 0,
                      width: `${bidGhostPct}%`,
                      backgroundColor: palette.bidGhostBar,
                      borderLeft: `1px dashed ${
                        row.bidHasSpoof ? palette.spoofColor : palette.bidText
                      }`,
                      pointerEvents: 'none',
                    }}
                  />
                )}
                {row.bidQty > 0 && (
                  <div
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      top: 1,
                      bottom: 1,
                      right: 0,
                      width: `${bidPct}%`,
                      backgroundColor: row.bidIsIceberg
                        ? palette.icebergBg
                        : row.bidIsWall
                          ? palette.bidWallBar
                          : palette.bidBar,
                      pointerEvents: 'none',
                    }}
                  />
                )}
                {row.buyOrders.length > 0 && (
                  <button
                    type="button"
                    data-testid="superdom-working-buy-pill"
                    title={`Click to cancel BUY ${row.buyOrders[0].type} ${row.buyOrders[0].qty} @ ${priceStr}`}
                    onClick={(e) => handleCancelOrder(row.buyOrders[0], e)}
                    style={{
                      position: 'relative',
                      zIndex: 2,
                      marginRight: 'auto',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 2,
                      padding: '0 4px',
                      height: 15,
                      borderRadius: 3,
                      border: `1px solid ${palette.bidText}`,
                      backgroundColor: isLight ? '#ECFDF5' : 'rgba(6, 78, 59, 0.92)',
                      color: palette.bidText,
                      fontSize: 9,
                      fontWeight: 700,
                      cursor: 'pointer',
                      lineHeight: 1,
                    }}
                  >
                    <span>B {formatRadarQty(row.buyOrders.reduce((s, o) => s + o.qty, 0))}</span>
                    <X size={8} />
                  </button>
                )}
                <span
                  style={{
                    position: 'relative',
                    zIndex: 1,
                    color: row.bidQty > 0 ? palette.text : palette.subText,
                    fontWeight: row.bidIsWall || row.isBestBid ? 700 : 500,
                    fontSize: bidHovered && isTradeArmed && row.bidQty === 0 ? 9 : 10.5,
                  }}
                >
                  {row.bidQty > 0
                    ? formatRadarQty(row.bidQty)
                    : bidHovered && isTradeArmed && bidOrderPreview
                      ? bidOrderPreview.orderType === 'STOP'
                        ? 'B STP'
                        : 'B LMT'
                      : ''}
                </span>
              </div>

              {/* Col 3: Fixed Center Price Cell */}
              <div
                data-testid="superdom-price-cell"
                onClick={() => onCopyPrice(priceStr)}
                title={`Price ${priceStr} (click to copy)`}
                style={{
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '0 3px',
                  cursor: 'pointer',
                  fontWeight:
                    row.isLastTrade || row.isBestBid || row.isBestAsk || row.hasPositionEntry
                      ? 700
                      : 600,
                  backgroundColor: row.isLastTrade
                    ? row.lastTradeSide === 'SELL'
                      ? palette.askWallBar
                      : palette.bidWallBar
                    : row.hasPositionEntry
                      ? palette.spoofBg
                      : palette.surfaceBg,
                  color: row.isLastTrade
                    ? palette.text
                    : row.hasPositionEntry
                      ? palette.spoofColor
                      : row.isBestBid
                        ? palette.bidText
                        : row.isBestAsk
                          ? palette.askText
                          : palette.text,
                  borderLeft: `1px solid ${
                    row.isBestBid
                      ? palette.bidText
                      : row.hasPositionEntry
                        ? palette.spoofColor
                        : palette.border
                  }`,
                  borderRight: `1px solid ${
                    row.isBestAsk
                      ? palette.askText
                      : row.hasPositionEntry
                        ? palette.spoofColor
                        : palette.border
                  }`,
                }}
              >
                {priceStr}
              </div>

              {/* Col 4: Ask Depth Cell + Working SELL Orders + 1-Click SELL */}
              <div
                data-testid="superdom-ask-cell"
                data-price={priceStr}
                title={askTooltip}
                onMouseEnter={() => setHoveredCell({ price: row.price, col: 'ASK' })}
                onMouseLeave={() => setHoveredCell(null)}
                onClick={() => handleCellClick(row, 'ASK')}
                style={{
                  position: 'relative',
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'flex-start',
                  paddingLeft: 5,
                  paddingRight: 3,
                  cursor: 'pointer',
                  overflow: 'hidden',
                  backgroundColor:
                    askHovered && isTradeArmed
                      ? palette.askWallBar
                      : askHovered
                        ? palette.askGhostBar
                        : 'transparent',
                }}
              >
                {askHasGhost && (
                  <div
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      top: 1,
                      bottom: 1,
                      left: 0,
                      width: `${askGhostPct}%`,
                      backgroundColor: palette.askGhostBar,
                      borderRight: `1px dashed ${
                        row.askHasSpoof ? palette.spoofColor : palette.askText
                      }`,
                      pointerEvents: 'none',
                    }}
                  />
                )}
                {row.askQty > 0 && (
                  <div
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      top: 1,
                      bottom: 1,
                      left: 0,
                      width: `${askPct}%`,
                      backgroundColor: row.askIsIceberg
                        ? palette.icebergBg
                        : row.askIsWall
                          ? palette.askWallBar
                          : palette.askBar,
                      pointerEvents: 'none',
                    }}
                  />
                )}
                <span
                  style={{
                    position: 'relative',
                    zIndex: 1,
                    color: row.askQty > 0 ? palette.text : palette.subText,
                    fontWeight: row.askIsWall || row.isBestAsk ? 700 : 500,
                    fontSize: askHovered && isTradeArmed && row.askQty === 0 ? 9 : 10.5,
                  }}
                >
                  {row.askQty > 0
                    ? formatRadarQty(row.askQty)
                    : askHovered && isTradeArmed && askOrderPreview
                      ? askOrderPreview.orderType === 'STOP'
                        ? 'S STP'
                        : 'S LMT'
                      : ''}
                </span>
                {row.sellOrders.length > 0 && (
                  <button
                    type="button"
                    data-testid="superdom-working-sell-pill"
                    title={`Click to cancel SELL ${row.sellOrders[0].type} ${row.sellOrders[0].qty} @ ${priceStr}`}
                    onClick={(e) => handleCancelOrder(row.sellOrders[0], e)}
                    style={{
                      position: 'relative',
                      zIndex: 2,
                      marginLeft: 'auto',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 2,
                      padding: '0 4px',
                      height: 15,
                      borderRadius: 3,
                      border: `1px solid ${palette.askText}`,
                      backgroundColor: isLight ? '#FFF1F2' : 'rgba(136, 19, 55, 0.92)',
                      color: palette.askText,
                      fontSize: 9,
                      fontWeight: 700,
                      cursor: 'pointer',
                      lineHeight: 1,
                    }}
                  >
                    <span>S {formatRadarQty(row.sellOrders.reduce((s, o) => s + o.qty, 0))}</span>
                    <X size={8} />
                  </button>
                )}
              </div>

              {/* Col 5: Ask Delta / Spoof / Iceberg */}
              <div
                style={{
                  textAlign: 'center',
                  fontSize: 9.5,
                  fontWeight: 700,
                  color: row.askHasSpoof
                    ? palette.spoofColor
                    : row.askIsIceberg
                      ? palette.icebergColor
                      : row.askDeltaQty > 0
                        ? palette.icebergColor
                        : palette.spoofColor,
                  overflow: 'hidden',
                  whiteSpace: 'nowrap',
                }}
              >
                {askDeltaText}
              </div>
            </div>
          );
        })}
      </div>

      {/* Inline Execution Toast */}
      {toast && (
        <div
          data-testid="superdom-toast"
          style={{
            padding: '4px 8px',
            fontSize: 10,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: 5,
            borderTop: `1px solid ${palette.border}`,
            backgroundColor:
              toast.kind === 'warn'
                ? palette.spoofBg
                : toast.kind === 'ok'
                  ? palette.bidGhostBar
                  : palette.surfaceBg,
            color:
              toast.kind === 'warn'
                ? palette.spoofColor
                : toast.kind === 'ok'
                  ? palette.bidText
                  : palette.text,
            flexShrink: 0,
          }}
        >
          <Zap size={10} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {toast.text}
          </span>
        </div>
      )}

      {/* SuperDOM Execution Desk Footer */}
      <div
        data-testid="superdom-execution-footer"
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr auto auto 1fr',
          gap: 4,
          padding: '6px 8px',
          backgroundColor: palette.headerBg,
          borderTop: `1px solid ${palette.border}`,
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          data-testid="superdom-buy-mkt"
          onClick={() => handleMarketOrder('BUY')}
          style={{
            padding: '5px 6px',
            borderRadius: 5,
            border: `1px solid ${palette.bidText}`,
            backgroundColor: palette.bidBar,
            color: palette.bidText,
            fontSize: 10.5,
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          Buy Mkt
        </button>

        <button
          type="button"
          data-testid="superdom-cancel-all"
          disabled={workingOrders.length === 0}
          onClick={handleCancelAllOrders}
          title="Cancel all working orders on this symbol"
          style={{
            padding: '5px 7px',
            borderRadius: 5,
            border: `1px solid ${palette.border}`,
            backgroundColor: palette.surfaceBg,
            color: workingOrders.length > 0 ? palette.text : palette.subText,
            fontSize: 10,
            fontWeight: 700,
            cursor: workingOrders.length > 0 ? 'pointer' : 'not-allowed',
            opacity: workingOrders.length > 0 ? 1 : 0.55,
          }}
        >
          Cxl{workingOrders.length > 0 ? ` (${workingOrders.length})` : ''}
        </button>

        <button
          type="button"
          data-testid="superdom-flatten"
          disabled={openPositions.length === 0}
          onClick={handleFlattenPositions}
          title="Close all open positions on this symbol"
          style={{
            padding: '5px 7px',
            borderRadius: 5,
            border: `1px solid ${openPositions.length > 0 ? palette.spoofColor : palette.border}`,
            backgroundColor: openPositions.length > 0 ? palette.spoofBg : palette.surfaceBg,
            color: openPositions.length > 0 ? palette.spoofColor : palette.subText,
            fontSize: 10,
            fontWeight: 700,
            cursor: openPositions.length > 0 ? 'pointer' : 'not-allowed',
            opacity: openPositions.length > 0 ? 1 : 0.55,
          }}
        >
          Flat
        </button>

        <button
          type="button"
          data-testid="superdom-sell-mkt"
          onClick={() => handleMarketOrder('SELL')}
          style={{
            padding: '5px 6px',
            borderRadius: 5,
            border: `1px solid ${palette.askText}`,
            backgroundColor: palette.askBar,
            color: palette.askText,
            fontSize: 10.5,
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          Sell Mkt
        </button>
      </div>
    </div>
  );
};
