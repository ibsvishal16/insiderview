import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Eye, EyeOff, Lock, ShieldCheck, Sliders } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { toV2CanonicalInstrumentId, v2Bridge } from '../../services/v2-bridge';
import { getExchangeSpecification } from '../../services/trading/ExchangeSpecEngine';
import {
  findBestTickerSnapshot,
  isCandleMatchingChart,
  resolveActiveInstrument,
  resolveRealtimeExecutionPrices,
} from '../../utils/live-price';

const ChartBuySellWidgetComponent: React.FC = () => {
  if (typeof window !== 'undefined' && (window as any).__componentRenderCounts) {
    (window as any).__componentRenderCounts.chartBuySellWidget =
      ((window as any).__componentRenderCounts.chartBuySellWidget || 0) + 1;
  }

  const isPaperBuySellWidgetOpen = useAppStore((s) => s.isPaperBuySellWidgetOpen);
  const togglePaperBuySellWidget = useAppStore((s) => s.togglePaperBuySellWidget);
  const isVisualOrderActive = useAppStore((s) => s.isVisualOrderActive);
  const toggleVisualOrder = useAppStore((s) => s.toggleVisualOrder);
  const paperDefaultQty = useAppStore((s) => s.paperDefaultQty);
  const setPaperDefaultQty = useAppStore((s) => s.setPaperDefaultQty);
  const connectedTradingAccount = useAppStore((s) => s.connectedTradingAccount);
  const isLiveChartOrderArmed = useAppStore((s) => s.isLiveChartOrderArmed);
  const setLiveChartOrderArmed = useAppStore((s) => s.setLiveChartOrderArmed);
  const openBrokerConnectPanel = useAppStore((s) => s.openBrokerConnectPanel);
  const placeChartRoutedOrder = useAppStore((s) => s.placeChartRoutedOrder);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedExchange = useAppStore((s) => s.selectedExchange);
  const instruments = useAppStore((s) => s.instruments);
  const inst = resolveActiveInstrument(
    instruments,
    selectedInstrumentId,
    selectedSymbol,
    selectedExchange,
  );
  const resolvedInstrumentId = inst?.id;
  const currentSnap = useAppStore((s) =>
    findBestTickerSnapshot(
      s.tickerSnapshots,
      s.selectedInstrumentId,
      s.selectedSymbol,
      resolvedInstrumentId,
    ),
  );
  const latestLiveCandle = useAppStore((s) =>
    isCandleMatchingChart(
      s.latestLiveCandle,
      s.selectedInstrumentId,
      s.selectedSymbol,
      resolvedInstrumentId,
    )
      ? s.latestLiveCandle
      : null,
  );
  const candles = useAppStore((s) => s.candles);
  const chartSettings = useAppStore((s) => s.chartSettings);

  const spec = getExchangeSpecification(inst, selectedSymbol);

  const [qtyInput, setQtyInput] = useState<string>(String(paperDefaultQty || spec.defaultQty));
  const [isQtyPopoverOpen, setIsQtyPopoverOpen] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [routeNotice, setRouteNotice] = useState<string | null>(null);
  const [inlineTradeSlot, setInlineTradeSlot] = useState<HTMLElement | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useLayoutEffect(() => {
    if (isPaperBuySellWidgetOpen || typeof document === 'undefined') {
      setInlineTradeSlot(null);
      return;
    }
    const syncSlot = () => {
      const el = document.getElementById('ohlc-inline-trade-slot');
      setInlineTradeSlot((prev) => (prev === el ? prev : el));
    };
    syncSlot();
    const raf =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(syncSlot)
        : 0;
    return () => {
      if (raf && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(raf);
      }
    };
  }, [isPaperBuySellWidgetOpen]);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  const isLiveAccount =
    connectedTradingAccount === 'FYERS' ||
    connectedTradingAccount === 'EXNESS' ||
    connectedTradingAccount === 'COINDCX';

  const flashNotice = (msg: string) => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
    }
    setRouteNotice(msg);
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = null;
      setRouteNotice((prev) => (prev === msg ? null : prev));
    }, 3000);
  };

  const isReplayActive = useAppStore((s) => s.isReplayActive);

  // Real-time bid/ask execution prices from live L1 quotes, live candle ticks, or latest snapshot
  const { bidPrice, askPrice, spreadDiff } = resolveRealtimeExecutionPrices({
    isReplayActive,
    spec,
    currentSnap,
    candles,
    latestLiveCandle,
    selectedInstrumentId,
    selectedSymbol,
    resolvedInstrumentId,
  });

  const formatPrice = (p: number | undefined | null) => {
    if (typeof p !== 'number' || !Number.isFinite(p)) return '--';
    return p >= 1000 ? p.toFixed(2) : p >= 1 ? p.toFixed(spec.pipSize < 0.01 ? 4 : 2) : p.toFixed(spec.pipSize < 0.001 ? 5 : 4);
  };

  const currentQty = Math.max(spec.minStep, parseFloat(qtyInput) || paperDefaultQty || spec.defaultQty);

  const submitV2OrLegacy = (side: 'BUY' | 'SELL', entryRef: number) => {
    if (!isReplayActive && v2Bridge.isActive() && v2Bridge.client) {
      const store = useAppStore.getState();
      v2Bridge.client.tradingStore.setRequireConfirmation(store.oneClickRequireConfirmation);
      void v2Bridge.client.tradingStore
        .submitFromUi({
          instrumentId: toV2CanonicalInstrumentId(
            resolvedInstrumentId || selectedInstrumentId || selectedSymbol,
            inst?.dataProvider,
          ),
          side,
          orderType: 'MARKET',
          lotSize: currentQty,
          contractSize: spec.contractMultiplier || undefined,
          entryReferencePrice: entryRef,
          pipSize: spec.pipSize,
          pricePrecision: spec.pipSize < 0.01 ? 4 : 2,
        })
        .catch(() => {
          // Rejection / confirmation state tracked in tradingStore
        });
      return;
    }
    const res = placeChartRoutedOrder({
      side,
      type: 'MARKET',
      qty: currentQty,
      entryReferencePrice: entryRef,
      symbol: selectedSymbol,
      instrumentId: resolvedInstrumentId || selectedInstrumentId || selectedSymbol,
    });
    if (!res.ok && res.reason) {
      flashNotice(res.reason);
    } else if (
      res.ok &&
      (res.routedTo === 'FYERS' || res.routedTo === 'EXNESS' || res.routedTo === 'COINDCX')
    ) {
      flashNotice(`${res.routedTo} Live ${side} ${currentQty} sent`);
    }
  };

  const handleBuy = () => {
    submitV2OrLegacy('BUY', askPrice);
  };

  const handleSell = () => {
    submitV2OrLegacy('SELL', bidPrice);
  };

  const handleSetQty = (amount: number) => {
    setQtyInput(String(amount));
    setPaperDefaultQty(amount);
    setIsQtyPopoverOpen(false);
  };

  if (!chartSettings.tradingShowBuySellButtons) {
    return null;
  }

  if (!isPaperBuySellWidgetOpen) {
    if (inlineTradeSlot) {
      return createPortal(
        <button
          type="button"
          className="paper-widget-toggle-btn"
          data-testid="paper-widget-toggle-btn"
          title="Show Instant Paper Buy/Sell Buttons"
          onClick={(e) => {
            e.stopPropagation();
            togglePaperBuySellWidget();
          }}
          style={{
            background: 'var(--bg-glass)',
            border: '1px solid var(--border-subtle)',
            borderRadius: '5px',
            color: 'var(--text-primary)',
            padding: '1px 7px',
            height: '19px',
            fontSize: '10.5px',
            fontWeight: 600,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            lineHeight: 1,
          }}
        >
          <Eye size={11} color="var(--text-secondary)" />
          <span>Trade</span>
        </button>,
        inlineTradeSlot,
      );
    }
    return (
      <button
        type="button"
        className="paper-widget-toggle-btn"
        data-testid="paper-widget-toggle-btn"
        title="Show Instant Paper Buy/Sell Buttons"
        onClick={() => togglePaperBuySellWidget()}
        style={{
          position: 'absolute',
          top: '36px',
          left: '10px',
          zIndex: 30,
          background: 'var(--bg-glass)',
          border: '1px solid var(--border-subtle)',
          borderRadius: '7px',
          color: 'var(--text-primary)',
          padding: '4px 9px',
          fontSize: '11px',
          fontWeight: 500,
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          gap: 5,
          backdropFilter: 'blur(12px)',
          WebkitBackdropFilter: 'blur(12px)',
          boxShadow: 'var(--shadow-hud)',
        }}
      >
        <Eye size={12} color="var(--text-secondary)" />
        <span>Trade</span>
      </button>
    );
  }

  return (
    <div
      className="chart-buy-sell-widget"
      data-testid="chart-buy-sell-widget"
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      style={{
        position: 'absolute',
        top: '36px',
        left: '10px',
        zIndex: 30,
        display: 'flex',
        alignItems: 'stretch',
        background: 'var(--bg-glass)',
        border: '1px solid var(--border-subtle)',
        borderRadius: '8px',
        boxShadow: 'var(--shadow-hud)',
        backdropFilter: 'blur(14px)',
        WebkitBackdropFilter: 'blur(14px)',
        overflow: 'visible',
        fontSize: '11px',
        userSelect: 'none',
        opacity: connectedTradingAccount === 'NONE' && !isHovered && !isQtyPopoverOpen ? 0.72 : 1,
        transition: 'opacity 0.16s ease',
      }}
    >
      {/* SELL BUTTON */}
      <button
        type="button"
        data-testid="chart-widget-sell-btn"
        onClick={handleSell}
        title={`Instant Market SELL ${currentQty} ${spec.unitLabel} @ ${formatPrice(bidPrice)}`}
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '4px 10px',
          background: '#f23645',
          color: '#ffffff',
          border: 'none',
          cursor: 'pointer',
          borderTopLeftRadius: '7px',
          borderBottomLeftRadius: '7px',
          transition: 'opacity 0.14s ease',
        }}
      >
        <span style={{ fontWeight: 600, fontSize: '9.5px', letterSpacing: '0.45px', opacity: 0.92 }}>SELL</span>
        <span style={{ fontSize: '10.5px', opacity: 0.98, fontWeight: 600, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums' }}>{formatPrice(bidPrice)}</span>
      </button>

      {/* QUANTITY INPUT / SELECTOR */}
      <div style={{ position: 'relative', display: 'flex' }}>
        <button
          type="button"
          data-testid="chart-widget-qty-btn"
          onClick={() => setIsQtyPopoverOpen(!isQtyPopoverOpen)}
          title={`Order Quantity (${spec.unitLabel})`}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            padding: '0 8px',
            background: 'transparent',
            color: 'var(--text-bright)',
            border: 'none',
            borderLeft: '1px solid var(--border-subtle)',
            borderRight: '1px solid var(--border-subtle)',
            cursor: 'pointer',
            fontWeight: 500,
            fontSize: '11px',
            fontFamily: 'var(--font-ui)',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          <span>{currentQty} {spec.unitLabel.slice(0, 3)}</span>
          <ChevronDown size={11} color="var(--text-muted)" />
        </button>

        {isQtyPopoverOpen && (
          <div
            style={{
              position: 'absolute',
              top: '100%',
              left: '50%',
              transform: 'translateX(-50%)',
              marginTop: '6px',
              background: 'var(--bg-panel-elevated)',
              border: '1px solid var(--border-strong)',
              borderRadius: '10px',
              boxShadow: 'var(--shadow-aura)',
              zIndex: 40,
              minWidth: '112px',
              overflow: 'hidden',
              padding: '3px',
            }}
          >
            {spec.lotPresets.map((amt) => (
              <button
                key={amt}
                type="button"
                data-testid={`chart-widget-qty-opt-${amt}`}
                onClick={() => handleSetQty(amt)}
                style={{
                  display: 'block',
                  width: '100%',
                  padding: '5px 8px',
                  borderRadius: '6px',
                  background: currentQty === amt ? 'var(--accent-primary)' : 'transparent',
                  color: currentQty === amt ? '#ffffff' : 'var(--text-primary)',
                  border: 'none',
                  textAlign: 'center',
                  fontSize: '11px',
                  fontFamily: 'var(--font-ui)',
                  cursor: 'pointer',
                }}
              >
                {amt} {spec.unitLabel}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* BUY BUTTON */}
      <button
        type="button"
        data-testid="chart-widget-buy-btn"
        onClick={handleBuy}
        title={`Instant Market BUY ${currentQty} ${spec.unitLabel} @ ${formatPrice(askPrice)}`}
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '4px 10px',
          background: '#2962ff',
          color: '#ffffff',
          border: 'none',
          cursor: 'pointer',
          transition: 'opacity 0.14s ease',
        }}
      >
        <span style={{ fontWeight: 600, fontSize: '9.5px', letterSpacing: '0.45px', opacity: 0.92 }}>BUY</span>
        <span style={{ fontSize: '10.5px', opacity: 0.98, fontWeight: 600, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums' }}>{formatPrice(askPrice)}</span>
      </button>

      {/* VISUAL ORDER TOOL BUTTON (Draggable Lines) */}
      <button
        type="button"
        data-testid="chart-widget-visual-order-btn"
        title={isVisualOrderActive ? 'Dismiss Visual Order Tool' : 'Open Visual Order Tool (Draggable Entry, SL, TP lines on chart)'}
        onClick={() => toggleVisualOrder()}
        style={{
          padding: '0 8px',
          background: isVisualOrderActive ? 'var(--accent-primary-muted)' : 'transparent',
          color: isVisualOrderActive ? '#a5b4fc' : 'var(--text-secondary)',
          border: 'none',
          borderLeft: '1px solid var(--border-subtle)',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          fontSize: '11px',
          fontWeight: 500,
        }}
      >
        <Sliders size={11} color={isVisualOrderActive ? '#a5b4fc' : 'var(--text-muted)'} />
        <span>Order Line</span>
      </button>

      {/* CONNECTED ACCOUNT INDICATOR & SWITCHER */}
      <button
        type="button"
        data-testid="chart-widget-account-btn"
        title="Connected Trading Account — Click to Connect or Switch Broker"
        onClick={() => openBrokerConnectPanel()}
        style={{
          padding: '0 8px',
          background:
            connectedTradingAccount === 'PAPER'
              ? 'rgba(8, 153, 129, 0.12)'
              : isLiveAccount
                ? 'rgba(245, 158, 11, 0.12)'
                : 'transparent',
          color:
            connectedTradingAccount === 'PAPER'
              ? '#34D399'
              : isLiveAccount
                ? '#FBBF24'
                : 'var(--text-secondary)',
          border: 'none',
          borderLeft: '1px solid var(--border-subtle)',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          gap: 5,
          fontSize: '10px',
          fontWeight: 600,
          letterSpacing: '0.35px',
          whiteSpace: 'nowrap',
        }}
      >
        <span
          style={{
            width: 5,
            height: 5,
            borderRadius: '50%',
            background:
              connectedTradingAccount === 'PAPER'
                ? '#089981'
                : isLiveAccount
                  ? '#F59E0B'
                  : 'var(--text-muted)',
          }}
        />
        <span>
          {connectedTradingAccount === 'PAPER'
            ? 'PAPER'
            : connectedTradingAccount === 'FYERS'
              ? 'FYERS LIVE'
              : connectedTradingAccount === 'COINDCX'
                ? 'COINDCX LIVE'
                : connectedTradingAccount === 'EXNESS'
                  ? 'EXNESS LIVE'
                  : 'CONNECT'}
        </span>
      </button>

      {/* LIVE ARM SAFETY LOCK (Shown when FYERS or Exness Live Account is connected) */}
      {isLiveAccount && (
        <button
          type="button"
          data-testid="chart-widget-live-arm-btn"
          title={
            isLiveChartOrderArmed
              ? 'Live Chart Orders ARMED — Click to Lock'
              : 'Live Chart Orders LOCKED — Click to Arm for 1-click Live execution'
          }
          onClick={() => setLiveChartOrderArmed(!isLiveChartOrderArmed)}
          style={{
            padding: '0 7px',
            background: isLiveChartOrderArmed ? 'rgba(245, 158, 11, 0.18)' : 'transparent',
            color: isLiveChartOrderArmed ? '#FBBF24' : 'var(--text-muted)',
            border: 'none',
            borderLeft: '1px solid var(--border-subtle)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 3,
            fontSize: '10px',
            fontWeight: 600,
            whiteSpace: 'nowrap',
          }}
        >
          {isLiveChartOrderArmed ? <ShieldCheck size={11} color="#FBBF24" /> : <Lock size={11} />}
          <span>{isLiveChartOrderArmed ? 'ARMED' : 'LOCK'}</span>
        </button>
      )}

      {/* MINIMIZE BUTTON */}
      <button
        type="button"
        data-testid="chart-widget-minimize-btn"
        title={`Hide Buy/Sell widget (Spread: ${formatPrice(spreadDiff)})`}
        onClick={() => togglePaperBuySellWidget()}
        style={{
          padding: '0 7px',
          background: 'transparent',
          color: 'var(--text-muted)',
          border: 'none',
          borderLeft: '1px solid var(--border-subtle)',
          borderTopRightRadius: '7px',
          borderBottomRightRadius: '7px',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <EyeOff size={11} />
      </button>

      {routeNotice && (
        <div
          data-testid="chart-widget-route-notice"
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            left: 0,
            padding: '5px 9px',
            borderRadius: '6px',
            background: 'rgba(15, 23, 42, 0.94)',
            border: '1px solid rgba(245, 158, 11, 0.5)',
            color: '#FBBF24',
            fontSize: '10.5px',
            fontWeight: 600,
            whiteSpace: 'nowrap',
            boxShadow: '0 6px 18px rgba(0,0,0,0.4)',
            zIndex: 50,
          }}
        >
          {routeNotice}
        </div>
      )}
    </div>
  );
};

export const ChartBuySellWidget = React.memo(ChartBuySellWidgetComponent);
