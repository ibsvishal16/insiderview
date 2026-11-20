import React, { useState } from 'react';
import { ChevronDown, Eye, EyeOff } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';

const ChartBuySellWidgetComponent: React.FC = () => {
  if (typeof window !== 'undefined' && (window as any).__componentRenderCounts) {
    (window as any).__componentRenderCounts.chartBuySellWidget =
      ((window as any).__componentRenderCounts.chartBuySellWidget || 0) + 1;
  }

  const isPaperBuySellWidgetOpen = useAppStore((s) => s.isPaperBuySellWidgetOpen);
  const togglePaperBuySellWidget = useAppStore((s) => s.togglePaperBuySellWidget);
  const paperDefaultQty = useAppStore((s) => s.paperDefaultQty);
  const setPaperDefaultQty = useAppStore((s) => s.setPaperDefaultQty);
  const placePaperOrder = useAppStore((s) => s.placePaperOrder);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const currentSnap = useAppStore(
    (s) => s.tickerSnapshots[s.selectedInstrumentId || s.selectedSymbol]
  );
  const candles = useAppStore((s) => s.candles);
  const appTheme = useAppStore((s) => s.appTheme);
  const chartSettings = useAppStore((s) => s.chartSettings);

  const [qtyInput, setQtyInput] = useState<string>(String(paperDefaultQty));
  const [isQtyPopoverOpen, setIsQtyPopoverOpen] = useState(false);

  const isDark = appTheme === 'dark' || appTheme === 'midnight';
  const isReplayActive = useAppStore((s) => s.isReplayActive);

  const lastCandle = candles.length > 0 ? candles[candles.length - 1] : null;
  const basePrice = isReplayActive
    ? (lastCandle?.close ?? 50000)
    : (currentSnap?.lastPrice ?? lastCandle?.close ?? 50000);

  // Simulate tight spread for ask/bid if orderbook not present
  const spread = basePrice * 0.0001;
  const bidPrice = basePrice - spread / 2;
  const askPrice = basePrice + spread / 2;

  const formatPrice = (p: number) => {
    return p >= 1000 ? p.toFixed(2) : p >= 1 ? p.toFixed(4) : p.toFixed(6);
  };

  const currentQty = Math.max(0.0001, parseFloat(qtyInput) || paperDefaultQty);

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
          top: '42px',
          left: '12px',
          zIndex: 30,
          background: isDark ? '#1e222d' : '#ffffff',
          border: `1px solid ${isDark ? '#363a45' : '#d1d4dc'}`,
          borderRadius: '4px',
          color: isDark ? '#d1d4dc' : '#4c5261',
          padding: '4px 6px',
          fontSize: '11px',
          fontWeight: 600,
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          boxShadow: isDark ? '0 2px 8px rgba(0, 0, 0, 0.35)' : '0 2px 6px rgba(0, 0, 0, 0.08)',
        }}
      >
        <Eye size={12} color="#2962ff" />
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
        top: '42px',
        left: '12px',
        zIndex: 30,
        display: 'flex',
        alignItems: 'center',
        background: isDark ? '#1e222d' : '#ffffff',
        border: `1px solid ${isDark ? '#363a45' : '#d1d4dc'}`,
        borderRadius: '6px',
        boxShadow: isDark ? '0 4px 16px rgba(0, 0, 0, 0.45)' : '0 3px 12px rgba(0, 0, 0, 0.1)',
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
        title={`Instant Market SELL ${currentQty} ${selectedSymbol} @ ${formatPrice(bidPrice)}`}
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          padding: '5px 10px',
          background: '#f23645',
          color: '#ffffff',
          border: 'none',
          cursor: 'pointer',
          borderTopLeftRadius: '5px',
          borderBottomLeftRadius: '5px',
          transition: 'background 0.15s ease',
        }}
      >
        <span style={{ fontWeight: 800, fontSize: '11px', letterSpacing: '0.5px' }}>SELL</span>
        <span style={{ fontSize: '10px', opacity: 0.95, fontWeight: 600 }}>{formatPrice(bidPrice)}</span>
      </button>

      {/* QUANTITY INPUT / SELECTOR */}
      <div style={{ position: 'relative' }}>
        <button
          type="button"
          data-testid="chart-widget-qty-btn"
          onClick={() => setIsQtyPopoverOpen(!isQtyPopoverOpen)}
          title="Change Order Quantity"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 2,
            padding: '7px 8px',
            background: isDark ? '#181b24' : '#f8f9fd',
            color: isDark ? '#f0f3fa' : '#131722',
            border: 'none',
            borderLeft: `1px solid ${isDark ? '#363a45' : '#d1d4dc'}`,
            borderRight: `1px solid ${isDark ? '#363a45' : '#d1d4dc'}`,
            cursor: 'pointer',
            fontWeight: 700,
            fontSize: '11px',
          }}
        >
          <span>{currentQty}</span>
          <ChevronDown size={11} color={isDark ? '#787b86' : '#94a3b8'} />
        </button>

        {isQtyPopoverOpen && (
          <div
            style={{
              position: 'absolute',
              top: '100%',
              left: '50%',
              transform: 'translateX(-50%)',
              marginTop: '4px',
              background: isDark ? '#1e222d' : '#ffffff',
              border: `1px solid ${isDark ? '#363a45' : '#d1d4dc'}`,
              borderRadius: '4px',
              boxShadow: isDark ? '0 6px 16px rgba(0,0,0,0.4)' : '0 4px 12px rgba(0,0,0,0.15)',
              zIndex: 40,
              minWidth: '90px',
              overflow: 'hidden',
            }}
          >
            {[0.01, 0.05, 0.1, 0.25, 0.5, 1.0, 2.0, 5.0].map((amt) => (
              <button
                key={amt}
                type="button"
                data-testid={`chart-widget-qty-opt-${amt}`}
                onClick={() => handleSetQty(amt)}
                style={{
                  display: 'block',
                  width: '100%',
                  padding: '5px 8px',
                  background: currentQty === amt ? '#2962ff' : 'transparent',
                  color: currentQty === amt ? '#ffffff' : (isDark ? '#d1d4dc' : '#131722'),
                  border: 'none',
                  textAlign: 'center',
                  fontSize: '11px',
                  cursor: 'pointer',
                }}
              >
                {amt} {selectedSymbol}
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
        title={`Instant Market BUY ${currentQty} ${selectedSymbol} @ ${formatPrice(askPrice)}`}
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          padding: '5px 10px',
          background: '#2962ff',
          color: '#ffffff',
          border: 'none',
          cursor: 'pointer',
          transition: 'background 0.15s ease',
        }}
      >
        <span style={{ fontWeight: 800, fontSize: '11px', letterSpacing: '0.5px' }}>BUY</span>
        <span style={{ fontSize: '10px', opacity: 0.95, fontWeight: 600 }}>{formatPrice(askPrice)}</span>
      </button>

      {/* MINIMIZE BUTTON */}
      <button
        type="button"
        data-testid="chart-widget-minimize-btn"
        title="Hide Buy/Sell widget"
        onClick={() => togglePaperBuySellWidget()}
        style={{
          padding: '6px 5px',
          background: isDark ? '#181b24' : '#f8f9fd',
          color: isDark ? '#787b86' : '#64748b',
          border: 'none',
          borderLeft: `1px solid ${isDark ? '#363a45' : '#d1d4dc'}`,
          borderTopRightRadius: '5px',
          borderBottomRightRadius: '5px',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <EyeOff size={11} />
      </button>
    </div>
  );
};

export const ChartBuySellWidget = React.memo(ChartBuySellWidgetComponent);
