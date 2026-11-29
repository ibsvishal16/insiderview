import React, { useState } from 'react';
import { ChevronDown, Eye, EyeOff, Sliders } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { getExchangeSpecification, calculateExecutionPrice } from '../../services/trading/ExchangeSpecEngine';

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
  const placePaperOrder = useAppStore((s) => s.placePaperOrder);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const instruments = useAppStore((s) => s.instruments);
  const currentSnap = useAppStore(
    (s) =>
      s.tickerSnapshots[s.selectedInstrumentId || s.selectedSymbol] ||
      s.tickerSnapshots[s.selectedSymbol] ||
      s.tickerSnapshots[`OPTION:${s.selectedSymbol}`]
  );
  const candles = useAppStore((s) => s.candles);
  const chartSettings = useAppStore((s) => s.chartSettings);

  const inst = instruments.find((i) => i.id === selectedInstrumentId || i.symbol === selectedSymbol);
  const spec = getExchangeSpecification(inst, selectedSymbol);

  const [qtyInput, setQtyInput] = useState<string>(String(paperDefaultQty || spec.defaultQty));
  const [isQtyPopoverOpen, setIsQtyPopoverOpen] = useState(false);

  const isReplayActive = useAppStore((s) => s.isReplayActive);

  const lastCandle = candles.length > 0 ? candles[candles.length - 1] : null;
  const basePrice = isReplayActive
    ? (lastCandle?.close ?? 50000)
    : (currentSnap?.lastPrice ?? lastCandle?.close ?? 50000);

  // Exchange-aware bid and ask execution prices
  const bidPrice = calculateExecutionPrice(basePrice, 'SELL', spec);
  const askPrice = calculateExecutionPrice(basePrice, 'BUY', spec);
  const spreadDiff = Math.abs(askPrice - bidPrice);

  const formatPrice = (p: number) => {
    return p >= 1000 ? p.toFixed(2) : p >= 1 ? p.toFixed(spec.pipSize < 0.01 ? 4 : 2) : p.toFixed(spec.pipSize < 0.001 ? 5 : 4);
  };

  const currentQty = Math.max(spec.minStep, parseFloat(qtyInput) || paperDefaultQty || spec.defaultQty);

  const handleBuy = () => {
    placePaperOrder({
      side: 'BUY',
      type: 'MARKET',
      qty: currentQty,
    });
  };

  const handleSell = () => {
    placePaperOrder({
      side: 'SELL',
      type: 'MARKET',
      qty: currentQty,
    });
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
    return (
      <button
        type="button"
        className="paper-widget-toggle-btn"
        data-testid="paper-widget-toggle-btn"
        title="Show Instant Paper Buy/Sell Buttons"
        onClick={() => togglePaperBuySellWidget()}
        style={{
          position: 'absolute',
          top: '10px',
          left: '12px',
          zIndex: 30,
          background: 'var(--bg-glass-strong)',
          border: '1px solid var(--border-strong)',
          borderRadius: '9px',
          color: 'var(--text-primary)',
          padding: '5px 9px',
          fontSize: '11.5px',
          fontWeight: 600,
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          gap: 5,
          backdropFilter: 'blur(10px)',
          boxShadow: 'var(--shadow-hud)',
        }}
      >
        <Eye size={13} color="var(--accent-primary)" />
        <span>Trade</span>
      </button>
    );
  }

  return (
    <div
      className="chart-buy-sell-widget"
      data-testid="chart-buy-sell-widget"
      style={{
        position: 'absolute',
        top: '10px',
        left: '12px',
        zIndex: 30,
        display: 'flex',
        alignItems: 'center',
        background: 'var(--bg-glass-strong)',
        border: '1px solid var(--border-strong)',
        borderRadius: '10px',
        boxShadow: 'var(--shadow-hud)',
        backdropFilter: 'blur(12px)',
        overflow: 'visible',
        fontSize: '11px',
        userSelect: 'none',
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
          padding: '5px 11px',
          background: 'var(--color-bearish)',
          color: '#ffffff',
          border: 'none',
          cursor: 'pointer',
          borderTopLeftRadius: '9px',
          borderBottomLeftRadius: '9px',
          transition: 'opacity 0.15s ease',
        }}
      >
        <span style={{ fontWeight: 600, fontSize: '10.5px', letterSpacing: '0.5px' }}>SELL</span>
        <span style={{ fontSize: '10.5px', opacity: 0.96, fontWeight: 600, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums' }}>{formatPrice(bidPrice)}</span>
      </button>

      {/* QUANTITY INPUT / SELECTOR */}
      <div style={{ position: 'relative' }}>
        <button
          type="button"
          data-testid="chart-widget-qty-btn"
          onClick={() => setIsQtyPopoverOpen(!isQtyPopoverOpen)}
          title={`Order Quantity (${spec.unitLabel})`}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            padding: '8px 9px',
            background: 'var(--bg-panel-elevated)',
            color: 'var(--text-bright)',
            border: 'none',
            borderLeft: '1px solid var(--border-subtle)',
            borderRight: '1px solid var(--border-subtle)',
            cursor: 'pointer',
            fontWeight: 600,
            fontSize: '11px',
            fontFamily: 'var(--font-ui)',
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
          padding: '5px 11px',
          background: 'var(--accent-primary)',
          color: '#ffffff',
          border: 'none',
          cursor: 'pointer',
          transition: 'opacity 0.15s ease',
        }}
      >
        <span style={{ fontWeight: 600, fontSize: '10.5px', letterSpacing: '0.5px' }}>BUY</span>
        <span style={{ fontSize: '10.5px', opacity: 0.96, fontWeight: 600, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums' }}>{formatPrice(askPrice)}</span>
      </button>

      {/* VISUAL ORDER TOOL BUTTON (Draggable Lines) */}
      <button
        type="button"
        data-testid="chart-widget-visual-order-btn"
        title={isVisualOrderActive ? 'Dismiss Visual Order Tool' : 'Open Visual Order Tool (Draggable Entry, SL, TP lines on chart)'}
        onClick={() => toggleVisualOrder()}
        style={{
          padding: '8px 9px',
          background: isVisualOrderActive ? 'var(--accent-primary-muted)' : 'var(--bg-panel-elevated)',
          color: isVisualOrderActive ? 'var(--accent-primary)' : 'var(--text-secondary)',
          border: 'none',
          borderLeft: '1px solid var(--border-subtle)',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          fontSize: '11px',
          fontWeight: 600,
        }}
      >
        <Sliders size={12} color={isVisualOrderActive ? 'var(--accent-primary)' : 'var(--text-muted)'} />
        <span>Order Line</span>
      </button>

      {/* MINIMIZE BUTTON */}
      <button
        type="button"
        data-testid="chart-widget-minimize-btn"
        title={`Hide Buy/Sell widget (Spread: ${formatPrice(spreadDiff)})`}
        onClick={() => togglePaperBuySellWidget()}
        style={{
          padding: '8px 7px',
          background: 'var(--bg-panel-elevated)',
          color: 'var(--text-muted)',
          border: 'none',
          borderLeft: '1px solid var(--border-subtle)',
          borderTopRightRadius: '9px',
          borderBottomRightRadius: '9px',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <EyeOff size={12} />
      </button>
    </div>
  );
};

export const ChartBuySellWidget = React.memo(ChartBuySellWidgetComponent);
