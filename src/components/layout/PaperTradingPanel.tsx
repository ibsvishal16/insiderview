import React, { useState, useMemo } from 'react';
import {
  Wallet,
  TrendingUp,
  TrendingDown,
  RotateCcw,
  CheckCircle2,
  Clock,
  History as HistoryIcon,
  Layers,
  ArrowUpRight,
  ArrowDownRight,
  Coins,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { backendClient } from '../../services/backend-client';
import {
  calculateOrderFees,
  getExchangeSpecification,
} from '../../services/trading/ExchangeSpecEngine';
import {
  extractPaperOptionDisplay,
  formatPaperTradeDateTime,
} from '../../services/trading/OptionPricingEngine';
import type { PaperOrderSide, PaperOrderType } from '../../types/market';
import {
  findBestTickerSnapshot,
  isCandleMatchingChart,
  resolveActiveInstrument,
  resolveRealtimeExecutionPrices,
} from '../../utils/live-price';

interface PaperTradingPanelProps {
  isCollapsed?: boolean;
}

export const PaperTradingPanel: React.FC<PaperTradingPanelProps> = ({ isCollapsed = false }) => {
  const paperAccount = useAppStore((s) => s.paperAccount);
  const paperPositions = useAppStore((s) => s.paperPositions);
  const paperOrders = useAppStore((s) => s.paperOrders);
  const paperTradeHistory = useAppStore((s) => s.paperTradeHistory);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedExchange = useAppStore((s) => s.selectedExchange);
  const instruments = useAppStore((s) => s.instruments);
  const candles = useAppStore((s) => s.candles);
  const activeInst = resolveActiveInstrument(
    instruments,
    selectedInstrumentId,
    selectedSymbol,
    selectedExchange,
  );
  const currentSnap = useAppStore((s) =>
    findBestTickerSnapshot(
      s.tickerSnapshots,
      s.selectedInstrumentId,
      s.selectedSymbol,
      activeInst?.id,
    ),
  );
  const latestLiveCandle = useAppStore((s) =>
    isCandleMatchingChart(
      s.latestLiveCandle,
      s.selectedInstrumentId,
      s.selectedSymbol,
      activeInst?.id,
    )
      ? s.latestLiveCandle
      : null,
  );
  const spec = getExchangeSpecification(activeInst, selectedSymbol);
  const isReplayActive = useAppStore((s) => s.isReplayActive);
  const replayCutIndex = useAppStore((s) => s.replayCutIndex);

  const placePaperOrder = useAppStore((s) => s.placePaperOrder);
  const closePaperPosition = useAppStore((s) => s.closePaperPosition);
  const cancelPaperOrder = useAppStore((s) => s.cancelPaperOrder);
  const paperOrderNotice = useAppStore((s) => s.paperOrderNotice);
  const dismissPaperOrderNotice = useAppStore((s) => s.dismissPaperOrderNotice);
  const resetPaperAccount = useAppStore((s) => s.resetPaperAccount);
  const setPaperAccountBalance = useAppStore((s) => s.setPaperAccountBalance);

  // Active view tab in panel
  const [activeTab, setActiveTab] = useState<'trade' | 'positions' | 'orders' | 'history'>('trade');
  const [exchangeFilter, setExchangeFilter] = useState<string>('AUTO');
  const [isBalanceModalOpen, setIsBalanceModalOpen] = useState(false);
  const [customBalanceInput, setCustomBalanceInput] = useState<string>(String(paperAccount.balance));

  // Effective Exchange Filter for Strict Isolation
  const effectiveExchange = useMemo(() => {
    if (exchangeFilter !== 'AUTO') return exchangeFilter;
    if (selectedExchange && selectedExchange !== 'ALL') return selectedExchange;
    if (selectedInstrumentId?.toUpperCase().includes('BINANCE') || selectedSymbol.includes('-C') || selectedSymbol.includes('-P')) return 'BINANCE';
    if (selectedInstrumentId?.toUpperCase().includes('EXNESS')) return 'EXNESS_API';
    if (selectedInstrumentId?.toUpperCase().includes('FYERS')) return 'FYERS';
    return 'ALL';
  }, [exchangeFilter, selectedExchange, selectedInstrumentId, selectedSymbol]);

  // Filter positions strictly by exchange
  const filteredPositions = useMemo(() => {
    if (effectiveExchange === 'ALL') return paperPositions;
    return paperPositions.filter((p) => {
      const ex = (p.exchange || '').toUpperCase();
      const inst = (p.instrumentId || '').toUpperCase();
      if (effectiveExchange === 'EXNESS_API') {
        return ex.includes('EXNESS') || inst.startsWith('EXNESS');
      }
      if (effectiveExchange === 'FYERS' || effectiveExchange === 'INDIAN') {
        return (
          ex.includes('FYERS') ||
          ex.includes('INDIAN') ||
          inst.startsWith('FYERS')
        );
      }
      return ex.includes(effectiveExchange) || inst.startsWith(effectiveExchange);
    });
  }, [paperPositions, effectiveExchange]);

  // Filter open orders strictly by exchange
  const filteredOpenOrders = useMemo(() => {
    const active = paperOrders.filter((o) => o.status === 'OPEN');
    if (effectiveExchange === 'ALL') return active;
    return active.filter((o) => {
      const ex = (o.exchange || '').toUpperCase();
      const inst = (o.instrumentId || '').toUpperCase();
      if (effectiveExchange === 'EXNESS_API') {
        return ex.includes('EXNESS') || inst.startsWith('EXNESS');
      }
      if (effectiveExchange === 'FYERS' || effectiveExchange === 'INDIAN') {
        return (
          ex.includes('FYERS') ||
          ex.includes('INDIAN') ||
          inst.startsWith('FYERS')
        );
      }
      return ex.includes(effectiveExchange) || inst.startsWith(effectiveExchange);
    });
  }, [paperOrders, effectiveExchange]);

  // Filter trade history strictly by exchange
  const filteredHistory = useMemo(() => {
    if (effectiveExchange === 'ALL') return paperTradeHistory;
    return paperTradeHistory.filter((t) => {
      const ex = (t.exchange || '').toUpperCase();
      const inst = (t.instrumentId || '').toUpperCase();
      if (effectiveExchange === 'EXNESS_API') {
        return ex.includes('EXNESS') || inst.startsWith('EXNESS');
      }
      if (effectiveExchange === 'FYERS' || effectiveExchange === 'INDIAN') {
        return (
          ex.includes('FYERS') ||
          ex.includes('INDIAN') ||
          inst.startsWith('FYERS')
        );
      }
      return ex.includes(effectiveExchange) || inst.startsWith(effectiveExchange);
    });
  }, [paperTradeHistory, effectiveExchange]);

  // Order Entry Form State
  const [side, setSide] = useState<PaperOrderSide>('BUY');
  const [orderType, setOrderType] = useState<PaperOrderType>('MARKET');
  const [qty, setQty] = useState<number>(0.1);
  const [customPrice, setCustomPrice] = useState<string>('');
  const [enableSl, setEnableSl] = useState(false);
  const [slPrice, setSlPrice] = useState<string>('');
  const [enableTp, setEnableTp] = useState(false);
  const [tpPrice, setTpPrice] = useState<string>('');
  const [confirmReset, setConfirmReset] = useState(false);
  const [orderNotice, setOrderNotice] = useState<string | null>(null);
  const [orderNoticeKind, setOrderNoticeKind] = useState<'error' | 'info' | 'success'>('success');

  // Derive Current Price (Replay preserves active replay bar; Live uses latest tick/quote)
  const { basePrice: currentPrice } = resolveRealtimeExecutionPrices({
    isReplayActive,
    spec,
    currentSnap,
    candles,
    latestLiveCandle,
    selectedInstrumentId,
    selectedSymbol,
    resolvedInstrumentId: activeInst?.id,
  });

  const isIndianActive =
    effectiveExchange === 'FYERS' ||
    effectiveExchange === 'INDIAN' ||
    selectedInstrumentId?.toUpperCase().includes('FYERS');

  // Format Helpers
  const formatCurrency = (val: number, decimals = 2, currencyOverride?: string) => {
    const isINR = currencyOverride === 'INR' || (!currencyOverride && isIndianActive);
    return new Intl.NumberFormat(isINR ? 'en-IN' : 'en-US', {
      style: 'currency',
      currency: isINR ? 'INR' : 'USD',
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(val);
  };

  const formatPrice = (val: number | undefined | null) => {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '--';
    return val >= 1000 ? val.toFixed(2) : val >= 1 ? val.toFixed(4) : val.toFixed(6);
  };

  const handleQuickQty = (amount: number) => {
    setQty(amount);
  };

  const handlePlaceOrder = (e: React.FormEvent) => {
    e.preventDefault();
    if (qty <= 0) return;

    let targetPrice = currentPrice;
    if (orderType === 'LIMIT' || orderType === 'STOP' || orderType === 'STOP_LIMIT') {
      const parsedP = parseFloat(customPrice);
      if (Number.isFinite(parsedP) && parsedP > 0) {
        targetPrice = parsedP;
      } else {
        targetPrice = currentPrice;
      }
    }

    const slVal = enableSl && slPrice ? parseFloat(slPrice) : null;
    const tpVal = enableTp && tpPrice ? parseFloat(tpPrice) : null;

    const res = placePaperOrder({
      side,
      type: orderType,
      price: targetPrice,
      qty,
      stopLoss: Number.isFinite(slVal) ? slVal : null,
      takeProfit: Number.isFinite(tpVal) ? tpVal : null,
    });

    if (res && !res.ok) {
      setOrderNoticeKind('error');
      setOrderNotice(res.reason || 'Order was rejected.');
      setTimeout(() => setOrderNotice(null), 4500);
      return;
    }

    if (res?.isAmo) {
      setOrderNoticeKind('info');
      setOrderNotice(res.message || 'AMO queued — will activate when market opens');
      setTimeout(() => setOrderNotice(null), 4500);
      setActiveTab('orders');
      return;
    }

    setOrderNoticeKind('success');
    setOrderNotice(`Placed ${side} ${orderType} ${qty} ${selectedSymbol} @ ${formatPrice(targetPrice)}`);
    setTimeout(() => setOrderNotice(null), 3500);

    // Switch to positions or orders tab
    if (orderType === 'MARKET') {
      setActiveTab('positions');
    } else {
      setActiveTab('orders');
    }
  };

  if (isCollapsed) return null;

  const totalUnrealizedPnl = paperPositions.reduce((acc, p) => acc + p.unrealizedPnl, 0);
  const realizedPnlSum = paperAccount.balance - paperAccount.initialBalance;
  const pnlDisplayCurrency =
    paperPositions.length > 0 && paperPositions.every((p) => p.currency === 'INR')
      ? 'INR'
      : paperAccount.currency || 'USD';

  return (
    <div
      className="paper-trading-panel"
      data-testid="paper-trading-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        background: '#131722',
        color: '#d1d4dc',
        fontSize: '12px',
        overflow: 'hidden',
      }}
    >
      {/* 1. Header / Account Summary */}
      <div
        className="paper-header"
        style={{
          padding: '12px',
          borderBottom: '1px solid #2a2e39',
          background: '#1e222d',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Wallet size={16} color="#2962ff" />
            <span style={{ fontWeight: 600, fontSize: '13px', color: '#f0f3fa' }}>Paper Trading</span>
            <span
              style={{
                fontSize: '10px',
                padding: '1px 6px',
                borderRadius: '4px',
                background: 'rgba(34, 197, 94, 0.15)',
                color: '#22c55e',
                fontWeight: 600,
              }}
            >
              SIMULATED
            </span>
            {isReplayActive && (
              <span
                data-testid="paper-replay-badge"
                style={{
                  fontSize: '10px',
                  padding: '1px 6px',
                  borderRadius: '4px',
                  background: 'rgba(41, 98, 255, 0.2)',
                  color: '#2962ff',
                  fontWeight: 600,
                }}
              >
                📼 REPLAY (Bar {replayCutIndex + 1})
              </span>
            )}
          </div>

          {/* Reset Account Button */}
          {!confirmReset ? (
            <button
              type="button"
              data-testid="paper-reset-btn"
              onClick={() => setConfirmReset(true)}
              title="Reset Simulated Balance to $100,000"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                background: 'transparent',
                border: '1px solid #363a45',
                color: '#787b86',
                padding: '2px 6px',
                borderRadius: '4px',
                fontSize: '10px',
                cursor: 'pointer',
              }}
            >
              <RotateCcw size={11} />
              <span>Reset</span>
            </button>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                data-testid="paper-confirm-reset-btn"
                onClick={() => {
                  resetPaperAccount(100000);
                  setConfirmReset(false);
                }}
                style={{
                  background: '#f23645',
                  color: '#fff',
                  border: 'none',
                  padding: '2px 6px',
                  borderRadius: '4px',
                  fontSize: '10px',
                  cursor: 'pointer',
                  fontWeight: 600,
                }}
              >
                Confirm
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                style={{
                  background: 'transparent',
                  color: '#787b86',
                  border: 'none',
                  padding: '2px',
                  cursor: 'pointer',
                }}
              >
                ✕
              </button>
            </div>
          )}
        </div>

        {/* Account Cards */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8 }}>
          <div style={{ background: '#171b26', padding: '6px 8px', borderRadius: '4px' }}>
            <div style={{ fontSize: '10px', color: '#787b86' }}>Equity</div>
            <div
              data-testid="paper-equity-val"
              style={{ fontSize: '14px', fontWeight: 600, color: '#f0f3fa', marginTop: 2 }}
            >
              {formatCurrency(paperAccount.equity)}
            </div>
          </div>
          <div
            data-testid="paper-side-balance-card"
            title="Click to edit virtual balance"
            onClick={() => {
              setCustomBalanceInput(String(paperAccount.balance));
              setIsBalanceModalOpen(true);
            }}
            style={{
              background: '#171b26',
              padding: '6px 8px',
              borderRadius: '4px',
              cursor: 'pointer',
              border: '1px solid rgba(41, 98, 255, 0.2)',
            }}
          >
            <div style={{ fontSize: '10px', color: '#787b86', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span>Balance (Cash)</span>
              <Coins size={11} color="#f59e0b" />
            </div>
            <div style={{ fontSize: '14px', fontWeight: 600, color: '#f0f3fa', marginTop: 2, textDecoration: 'underline dotted' }}>
              {formatCurrency(paperAccount.balance)}
            </div>
          </div>
          <div style={{ background: '#171b26', padding: '6px 8px', borderRadius: '4px' }}>
            <div style={{ fontSize: '10px', color: '#787b86' }}>Unrealized P&L</div>
            <div
              data-testid="paper-unrealized-pnl"
              style={{
                fontSize: '12px',
                fontWeight: 600,
                color: totalUnrealizedPnl >= 0 ? '#22c55e' : '#f23645',
                marginTop: 2,
                display: 'flex',
                alignItems: 'center',
                gap: 2,
              }}
            >
              {totalUnrealizedPnl >= 0 ? <TrendingUp size={12} /> : <TrendingDown size={12} />}
              {totalUnrealizedPnl >= 0 ? '+' : ''}
              {formatCurrency(totalUnrealizedPnl, 2, pnlDisplayCurrency)}
            </div>
          </div>
          <div style={{ background: '#171b26', padding: '6px 8px', borderRadius: '4px' }}>
            <div style={{ fontSize: '10px', color: '#787b86' }}>Realized P&L</div>
            <div
              style={{
                fontSize: '12px',
                fontWeight: 600,
                color: realizedPnlSum >= 0 ? '#22c55e' : '#f23645',
                marginTop: 2,
              }}
            >
              {realizedPnlSum >= 0 ? '+' : ''}
              {formatCurrency(realizedPnlSum)}
            </div>
          </div>
        </div>
      </div>

      {/* 2a. Exchange Scope Filter Ribbon (Strict Exchange Isolation) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          padding: '4px 8px',
          background: '#131722',
          borderBottom: '1px solid #2a2e39',
          overflowX: 'auto',
          fontSize: '10px',
        }}
      >
        <span style={{ color: '#787b86', fontWeight: 600, marginRight: 2 }}>Scope:</span>
        {[
          { id: 'AUTO', label: `Auto (${effectiveExchange})` },
          { id: 'ALL', label: 'All' },
          { id: 'BINANCE', label: 'Binance' },
          { id: 'EXNESS_API', label: 'Exness' },
          { id: 'INDIAN', label: 'Indian (NSE/MCX)' },
        ].map((item) => {
          const isSel = exchangeFilter === item.id;
          return (
            <button
              key={item.id}
              type="button"
              data-testid={`paper-scope-${item.id.toLowerCase()}`}
              onClick={() => setExchangeFilter(item.id)}
              style={{
                padding: '2px 7px',
                borderRadius: '3px',
                border: isSel ? '1px solid #2962ff' : '1px solid #2a2e39',
                background: isSel ? 'rgba(41, 98, 255, 0.2)' : 'transparent',
                color: isSel ? '#2962ff' : '#94a3b8',
                fontWeight: 600,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {/* 2b. Subtabs Navigation */}
      <div
        className="paper-tabs"
        style={{
          display: 'flex',
          borderBottom: '1px solid #2a2e39',
          background: '#1e222d',
        }}
      >
        <button
          type="button"
          data-testid="paper-tab-trade"
          onClick={() => setActiveTab('trade')}
          style={{
            flex: 1,
            padding: '8px 4px',
            background: 'transparent',
            border: 'none',
            borderBottom: activeTab === 'trade' ? '2px solid #2962ff' : '2px solid transparent',
            color: activeTab === 'trade' ? '#2962ff' : '#787b86',
            fontWeight: 600,
            cursor: 'pointer',
            fontSize: '11px',
          }}
        >
          Order Form
        </button>
        <button
          type="button"
          data-testid="paper-tab-positions"
          onClick={() => setActiveTab('positions')}
          style={{
            flex: 1,
            padding: '8px 4px',
            background: 'transparent',
            border: 'none',
            borderBottom: activeTab === 'positions' ? '2px solid #2962ff' : '2px solid transparent',
            color: activeTab === 'positions' ? '#2962ff' : '#787b86',
            fontWeight: 600,
            cursor: 'pointer',
            fontSize: '11px',
          }}
        >
          Positions ({filteredPositions.length})
        </button>
        <button
          type="button"
          data-testid="paper-tab-orders"
          onClick={() => setActiveTab('orders')}
          style={{
            flex: 1,
            padding: '8px 4px',
            background: 'transparent',
            border: 'none',
            borderBottom: activeTab === 'orders' ? '2px solid #2962ff' : '2px solid transparent',
            color: activeTab === 'orders' ? '#2962ff' : '#787b86',
            fontWeight: 600,
            cursor: 'pointer',
            fontSize: '11px',
          }}
        >
          Orders ({filteredOpenOrders.length})
        </button>
        <button
          type="button"
          data-testid="paper-tab-history"
          onClick={() => setActiveTab('history')}
          style={{
            flex: 1,
            padding: '8px 4px',
            background: 'transparent',
            border: 'none',
            borderBottom: activeTab === 'history' ? '2px solid #2962ff' : '2px solid transparent',
            color: activeTab === 'history' ? '#2962ff' : '#787b86',
            fontWeight: 600,
            cursor: 'pointer',
            fontSize: '11px',
          }}
        >
          History ({filteredHistory.length})
        </button>
      </div>

      {/* 3. Panel Body */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '12px' }}>
        {(() => {
          const activeNotice = orderNotice
            ? { kind: orderNoticeKind, text: orderNotice }
            : paperOrderNotice;
          if (!activeNotice) return null;
          const isErr = activeNotice.kind === 'error';
          const isInfo = activeNotice.kind === 'info';
          const borderColor = isErr ? '#f23645' : isInfo ? '#f59e0b' : '#22c55e';
          const bgColor = isErr
            ? 'rgba(242, 54, 69, 0.14)'
            : isInfo
              ? 'rgba(245, 158, 11, 0.14)'
              : 'rgba(34, 197, 94, 0.15)';
          return (
            <div
              data-testid="paper-panel-order-notice"
              onClick={() => {
                setOrderNotice(null);
                dismissPaperOrderNotice();
              }}
              style={{
                padding: '8px 10px',
                borderRadius: '4px',
                background: bgColor,
                border: `1px solid ${borderColor}`,
                color: borderColor,
                marginBottom: 10,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontSize: '11px',
                cursor: 'pointer',
              }}
            >
              <CheckCircle2 size={14} />
              <span>{activeNotice.text}</span>
            </div>
          );
        })()}

        {/* Tab 1: Order Form */}
        {activeTab === 'trade' && (
          <form onSubmit={handlePlaceOrder} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* Side Toggle: BUY vs SELL */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <button
                type="button"
                data-testid="paper-side-buy"
                onClick={() => setSide('BUY')}
                style={{
                  padding: '8px',
                  borderRadius: '6px',
                  border: side === 'BUY' ? '2px solid #2962ff' : '1px solid #363a45',
                  background: side === 'BUY' ? '#2962ff' : '#1e222d',
                  color: '#ffffff',
                  fontWeight: 600,
                  fontSize: '13px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 4,
                }}
              >
                <ArrowUpRight size={16} />
                <span>BUY / LONG</span>
              </button>
              <button
                type="button"
                data-testid="paper-side-sell"
                onClick={() => setSide('SELL')}
                style={{
                  padding: '8px',
                  borderRadius: '6px',
                  border: side === 'SELL' ? '2px solid #f23645' : '1px solid #363a45',
                  background: side === 'SELL' ? '#f23645' : '#1e222d',
                  color: '#ffffff',
                  fontWeight: 600,
                  fontSize: '13px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 4,
                }}
              >
                <ArrowDownRight size={16} />
                <span>SELL / SHORT</span>
              </button>
            </div>

            {/* Order Type Selector */}
            <div>
              <div style={{ fontSize: '11px', color: '#787b86', marginBottom: 4 }}>Order Type</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4 }}>
                {(['MARKET', 'LIMIT', 'STOP', 'STOP_LIMIT'] as PaperOrderType[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    data-testid={`paper-type-${t.toLowerCase()}`}
                    onClick={() => setOrderType(t)}
                    style={{
                      padding: '6px 4px',
                      borderRadius: '4px',
                      border: '1px solid #363a45',
                      background: orderType === t ? 'rgba(41, 98, 255, 0.2)' : '#1e222d',
                      color: orderType === t ? '#2962ff' : '#d1d4dc',
                      fontWeight: 600,
                      cursor: 'pointer',
                      fontSize: '10px',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {t === 'STOP_LIMIT' ? 'STOP LMT' : t}
                  </button>
                ))}
              </div>
            </div>

            {/* Price (For Limit & Stop) */}
            {orderType !== 'MARKET' && (
              <div>
                <div style={{ fontSize: '11px', color: '#787b86', marginBottom: 4 }}>
                  {orderType === 'LIMIT' ? 'Limit Price' : 'Stop Price'}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    type="number"
                    step="any"
                    data-testid="paper-price-input"
                    value={customPrice}
                    placeholder={String(formatPrice(currentPrice))}
                    onChange={(e) => setCustomPrice(e.target.value)}
                    style={{
                      flex: 1,
                      padding: '7px 10px',
                      background: '#1e222d',
                      border: '1px solid #363a45',
                      borderRadius: '4px',
                      color: '#f0f3fa',
                      fontSize: '12px',
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setCustomPrice(String(formatPrice(currentPrice)))}
                    style={{
                      padding: '0 8px',
                      background: '#2a2e39',
                      border: 'none',
                      borderRadius: '4px',
                      color: '#d1d4dc',
                      fontSize: '11px',
                      cursor: 'pointer',
                    }}
                  >
                    Last
                  </button>
                </div>
              </div>
            )}

            {/* Quantity Input & Chips */}
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, fontSize: '11px' }}>
                <span style={{ color: '#787b86' }}>Quantity ({selectedSymbol})</span>
                <span style={{ color: '#787b86' }}>
                  Est. Value: {formatCurrency(qty * currentPrice * spec.contractMultiplier, 2, spec.currency)} · Fee:{' '}
                  {formatCurrency(calculateOrderFees(spec, side, currentPrice, qty, selectedSymbol), 2, spec.currency)}
                </span>
              </div>
              <input
                type="number"
                step="any"
                min={spec.minStep}
                data-testid="paper-qty-input"
                value={qty}
                onChange={(e) => setQty(parseFloat(e.target.value) || 0)}
                style={{
                  width: '100%',
                  padding: '7px 10px',
                  background: '#1e222d',
                  border: '1px solid #363a45',
                  borderRadius: '4px',
                  color: '#f0f3fa',
                  fontSize: '12px',
                  boxSizing: 'border-box',
                }}
              />
              <div style={{ display: 'flex', gap: 4, marginTop: 6 }}>
                {(spec.lotPresets.length > 0 ? spec.lotPresets.slice(0, 5) : [0.01, 0.1, 0.5, 1.0, 5.0]).map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    data-testid={`paper-qty-chip-${chip}`}
                    onClick={() => handleQuickQty(chip)}
                    style={{
                      flex: 1,
                      padding: '3px 0',
                      borderRadius: '3px',
                      background: qty === chip ? '#2962ff' : '#1e222d',
                      border: '1px solid #363a45',
                      color: qty === chip ? '#ffffff' : '#787b86',
                      fontSize: '10px',
                      cursor: 'pointer',
                    }}
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </div>

            {/* Take Profit & Stop Loss Section */}
            <div style={{ borderTop: '1px solid #2a2e39', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {/* Take Profit */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '11px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={enableTp}
                    onChange={(e) => setEnableTp(e.target.checked)}
                  />
                  <span style={{ color: '#22c55e', fontWeight: 600 }}>Take Profit</span>
                </label>
                {enableTp && (
                  <input
                    type="number"
                    step="any"
                    data-testid="paper-tp-input"
                    value={tpPrice}
                    placeholder="TP Price"
                    onChange={(e) => setTpPrice(e.target.value)}
                    style={{
                      width: '120px',
                      padding: '4px 6px',
                      background: '#1e222d',
                      border: '1px solid #22c55e',
                      borderRadius: '4px',
                      color: '#f0f3fa',
                      fontSize: '11px',
                    }}
                  />
                )}
              </div>

              {/* Stop Loss */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '11px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={enableSl}
                    onChange={(e) => setEnableSl(e.target.checked)}
                  />
                  <span style={{ color: '#f23645', fontWeight: 600 }}>Stop Loss</span>
                </label>
                {enableSl && (
                  <input
                    type="number"
                    step="any"
                    data-testid="paper-sl-input"
                    value={slPrice}
                    placeholder="SL Price"
                    onChange={(e) => setSlPrice(e.target.value)}
                    style={{
                      width: '120px',
                      padding: '4px 6px',
                      background: '#1e222d',
                      border: '1px solid #f23645',
                      borderRadius: '4px',
                      color: '#f0f3fa',
                      fontSize: '11px',
                    }}
                  />
                )}
              </div>
            </div>

            {/* Execute Button */}
            <button
              type="submit"
              data-testid="paper-submit-order-btn"
              style={{
                marginTop: 8,
                padding: '10px',
                borderRadius: '6px',
                background: side === 'BUY' ? '#2962ff' : '#f23645',
                border: 'none',
                color: '#ffffff',
                fontWeight: 600,
                fontSize: '13px',
                cursor: 'pointer',
                transition: 'opacity 0.15s ease',
              }}
            >
              {side === 'BUY' ? 'BUY' : 'SELL'} {qty} {selectedSymbol} ({orderType})
            </button>
          </form>
        )}

        {/* Tab 2: Positions List */}
        {activeTab === 'positions' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {filteredPositions.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '30px 10px', color: '#787b86' }}>
                <Layers size={28} style={{ opacity: 0.4, marginBottom: 8 }} />
                <div>No open positions in {effectiveExchange === 'ALL' ? 'any exchange' : effectiveExchange}</div>
                <div style={{ fontSize: '11px', marginTop: 4 }}>
                  Open a simulated position using the Order Form or Chart Buy/Sell widget.
                </div>
              </div>
            ) : (
              filteredPositions.map((pos) => {
                const isBuy = pos.side === 'BUY';
                const isProfitable = pos.unrealizedPnl >= 0;
                const optMeta = extractPaperOptionDisplay(pos.symbol, pos.optionDetails);
                const posCurrSym = pos.currency === 'INR' ? '₹' : '$';
                return (
                  <div
                    key={pos.id}
                    data-testid={`paper-pos-card-${pos.id}`}
                    style={{
                      background: '#1e222d',
                      border: `1px solid ${isProfitable ? 'rgba(34, 197, 94, 0.3)' : 'rgba(242, 54, 69, 0.3)'}`,
                      borderRadius: '6px',
                      padding: '10px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span
                          style={{
                            fontSize: '10px',
                            fontWeight: 600,
                            padding: '2px 6px',
                            borderRadius: '3px',
                            background: isBuy ? '#2962ff' : '#f23645',
                            color: '#ffffff',
                          }}
                        >
                          {pos.side}
                        </span>
                        <span style={{ fontWeight: 600, fontSize: '13px', color: '#f0f3fa' }}>
                          {optMeta.isOption ? optMeta.underlying : pos.symbol}
                        </span>
                        {optMeta.isOption && optMeta.strike !== null && (
                          <button
                            type="button"
                            data-testid="paper-panel-strike-chart-btn"
                            title={`Open ${optMeta.underlying} ${posCurrSym}${optMeta.strike} ${optMeta.optionTag ?? ''} chart`}
                            onClick={() => {
                              void backendClient.openOptionStrikeChart({
                                symbol: pos.symbol,
                                instrumentId: pos.instrumentId,
                                exchange: pos.exchange,
                                currency: pos.currency,
                                optionDetails: pos.optionDetails,
                                referenceLtp: pos.currentPrice,
                              });
                            }}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              fontSize: '10px',
                              fontWeight: 600,
                              padding: '1px 6px',
                              borderRadius: '3px',
                              border: '1px solid rgba(56, 189, 248, 0.3)',
                              cursor: 'pointer',
                              background:
                                optMeta.optionTag === 'CE'
                                  ? 'rgba(34, 197, 94, 0.16)'
                                  : 'rgba(242, 54, 69, 0.16)',
                              color: optMeta.optionTag === 'CE' ? '#22c55e' : '#f23645',
                            }}
                          >
                            {posCurrSym}{optMeta.strike.toLocaleString()} {optMeta.optionTag}
                          </button>
                        )}
                        <span
                          style={{
                            fontSize: '9px',
                            fontWeight: 600,
                            padding: '1px 5px',
                            borderRadius: '3px',
                            background: 'rgba(255, 255, 255, 0.08)',
                            color: '#94a3b8',
                            border: '1px solid rgba(255, 255, 255, 0.15)',
                          }}
                        >
                          {pos.exchange || (pos.instrumentId?.split(':')[0]) || 'EXCHANGE'}
                        </span>
                        <span style={{ fontSize: '11px', color: '#787b86' }}>{pos.qty}</span>
                      </div>

                      <button
                        type="button"
                        data-testid={`paper-close-pos-${pos.id}`}
                        onClick={() => {
                          const closeRes = closePaperPosition(pos.id);
                          if (closeRes && !closeRes.ok && closeRes.reason) {
                            setOrderNoticeKind('error');
                            setOrderNotice(closeRes.reason);
                            setTimeout(() => setOrderNotice(null), 4500);
                          }
                        }}
                        style={{
                          background: 'rgba(242, 54, 69, 0.15)',
                          border: '1px solid #f23645',
                          color: '#f23645',
                          padding: '3px 8px',
                          borderRadius: '4px',
                          fontSize: '11px',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        Close Order
                      </button>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '10px', color: '#787b86', marginBottom: 6 }}>
                      <span>{formatPaperTradeDateTime(pos.entryTimeMs)}</span>
                      {optMeta.expiryDateLabel && <span>Exp: {optMeta.expiryDateLabel}</span>}
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, fontSize: '11px' }}>
                      <div>
                        <div style={{ color: '#787b86', fontSize: '10px' }}>Entry</div>
                        <div style={{ color: '#f0f3fa', fontWeight: 600 }}>{formatPrice(pos.entryPrice)}</div>
                      </div>
                      <div>
                        <div style={{ color: '#787b86', fontSize: '10px' }}>Current</div>
                        <div style={{ color: '#f0f3fa', fontWeight: 600 }}>{formatPrice(pos.currentPrice)}</div>
                      </div>
                      <div>
                        <div style={{ color: '#787b86', fontSize: '10px' }}>P&L</div>
                        <div style={{ color: isProfitable ? '#22c55e' : '#f23645', fontWeight: 600 }}>
                          {isProfitable ? '+' : ''}
                          {formatCurrency(Number.isFinite(pos.unrealizedPnl) ? pos.unrealizedPnl : 0, 2, pos.currency)} ({(Number.isFinite(pos.unrealizedPnlPercent) ? pos.unrealizedPnlPercent : 0).toFixed(2)}%)
                        </div>
                      </div>
                    </div>

                    {(pos.stopLoss || pos.takeProfit) && (
                      <div style={{ display: 'flex', gap: 10, marginTop: 6, fontSize: '10px', color: '#787b86' }}>
                        {pos.stopLoss && <span style={{ color: '#f23645' }}>SL: {formatPrice(pos.stopLoss)}</span>}
                        {pos.takeProfit && <span style={{ color: '#22c55e' }}>TP: {formatPrice(pos.takeProfit)}</span>}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* Tab 3: Open Orders */}
        {activeTab === 'orders' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {filteredOpenOrders.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '30px 10px', color: '#787b86' }}>
                <Clock size={28} style={{ opacity: 0.4, marginBottom: 8 }} />
                <div>No working orders in {effectiveExchange === 'ALL' ? 'any exchange' : effectiveExchange}</div>
              </div>
            ) : (
              filteredOpenOrders.map((ord) => {
                const optMeta = extractPaperOptionDisplay(ord.symbol, ord.optionDetails);
                const ordCurrSym = ord.currency === 'INR' ? '₹' : '$';
                return (
                <div
                  key={ord.id}
                  data-testid={`paper-order-card-${ord.id}`}
                  style={{
                    background: '#1e222d',
                    border: '1px solid #2a2e39',
                    borderRadius: '6px',
                    padding: '8px 10px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2, flexWrap: 'wrap' }}>
                      <span
                        style={{
                          fontSize: '10px',
                          fontWeight: 600,
                          padding: '1px 5px',
                          borderRadius: '3px',
                          background: ord.side === 'BUY' ? '#2962ff' : '#f23645',
                          color: '#ffffff',
                        }}
                      >
                        {ord.side}
                      </span>
                      <span style={{ fontWeight: 600, color: '#f0f3fa' }}>
                        {optMeta.isOption ? optMeta.underlying : ord.symbol}
                      </span>
                      {optMeta.isOption && optMeta.strike !== null && (
                        <button
                          type="button"
                          data-testid="paper-panel-strike-chart-btn"
                          title={`Open ${optMeta.underlying} ${ordCurrSym}${optMeta.strike} ${optMeta.optionTag ?? ''} chart`}
                          onClick={() => {
                            void backendClient.openOptionStrikeChart({
                              symbol: ord.symbol,
                              instrumentId: ord.instrumentId,
                              exchange: ord.exchange,
                              currency: ord.currency,
                              optionDetails: ord.optionDetails,
                              referenceLtp: ord.price,
                            });
                          }}
                          style={{
                            fontSize: '9.5px',
                            fontWeight: 600,
                            padding: '1px 5px',
                            borderRadius: '3px',
                            border: '1px solid rgba(56, 189, 248, 0.3)',
                            cursor: 'pointer',
                            background:
                              optMeta.optionTag === 'CE'
                                ? 'rgba(34, 197, 94, 0.16)'
                                : 'rgba(242, 54, 69, 0.16)',
                            color: optMeta.optionTag === 'CE' ? '#22c55e' : '#f23645',
                          }}
                        >
                          {ordCurrSym}{optMeta.strike.toLocaleString()} {optMeta.optionTag}
                        </button>
                      )}
                      <span
                        style={{
                          fontSize: '9px',
                          fontWeight: 600,
                          padding: '1px 5px',
                          borderRadius: '3px',
                          background: 'rgba(255, 255, 255, 0.08)',
                          color: '#94a3b8',
                          border: '1px solid rgba(255, 255, 255, 0.15)',
                        }}
                      >
                        {ord.exchange || (ord.instrumentId?.split(':')[0]) || 'EXCHANGE'}
                      </span>
                      <span style={{ fontSize: '11px', color: '#2962ff' }}>
                        {ord.type === 'STOP_LIMIT' ? 'STOP LIMIT' : ord.type}
                      </span>
                      {ord.isAmo && (
                        <span
                          data-testid={`paper-order-amo-badge-${ord.id}`}
                          title="After Market Order — queued until market opens"
                          style={{
                            fontSize: '9px',
                            fontWeight: 700,
                            padding: '1px 5px',
                            borderRadius: '3px',
                            background: 'rgba(245, 158, 11, 0.18)',
                            color: '#f59e0b',
                            border: '1px solid rgba(245, 158, 11, 0.4)',
                          }}
                        >
                          AMO
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: '11px', color: '#787b86' }}>
                      Qty: {ord.qty} @ {ordCurrSym}{formatPrice(ord.price)} · {formatPaperTradeDateTime(ord.createdAtMs)}
                      {optMeta.expiryDateLabel ? ` · Exp: ${optMeta.expiryDateLabel}` : ''}
                    </div>
                  </div>

                  <button
                    type="button"
                    data-testid={`paper-cancel-order-${ord.id}`}
                    onClick={() => cancelPaperOrder(ord.id)}
                    style={{
                      background: 'transparent',
                      border: '1px solid #363a45',
                      color: '#f23645',
                      padding: '3px 8px',
                      borderRadius: '4px',
                      fontSize: '11px',
                      cursor: 'pointer',
                    }}
                  >
                    Cancel
                  </button>
                </div>
                );
              })
            )}
          </div>
        )}

        {/* Tab 4: Trade History */}
        {activeTab === 'history' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {filteredHistory.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '30px 10px', color: '#787b86' }}>
                <HistoryIcon size={28} style={{ opacity: 0.4, marginBottom: 8 }} />
                <div>No closed trades recorded in {effectiveExchange === 'ALL' ? 'any exchange' : effectiveExchange}</div>
              </div>
            ) : (
              filteredHistory.map((trd) => {
                const isProfitable = trd.realizedPnl >= 0;
                const optMeta = extractPaperOptionDisplay(trd.symbol, trd.optionDetails);
                const trdCurrSym = trd.currency === 'INR' ? '₹' : '$';
                return (
                  <div
                    key={trd.id}
                    data-testid={`paper-history-card-${trd.id}`}
                    style={{
                      background: '#1e222d',
                      border: '1px solid #2a2e39',
                      borderRadius: '6px',
                      padding: '8px 10px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span
                          style={{
                            fontSize: '10px',
                            fontWeight: 600,
                            padding: '1px 5px',
                            borderRadius: '3px',
                            background: trd.side === 'BUY' ? '#2962ff' : '#f23645',
                            color: '#ffffff',
                          }}
                        >
                          {trd.side}
                        </span>
                        <span style={{ fontWeight: 600, color: '#f0f3fa' }}>
                          {optMeta.isOption ? optMeta.underlying : trd.symbol}
                        </span>
                        {optMeta.isOption && optMeta.strike !== null && (
                          <button
                            type="button"
                            data-testid="paper-panel-strike-chart-btn"
                            title={`Open ${optMeta.underlying} ${trdCurrSym}${optMeta.strike} ${optMeta.optionTag ?? ''} chart`}
                            onClick={() => {
                              void backendClient.openOptionStrikeChart({
                                symbol: trd.symbol,
                                instrumentId: trd.instrumentId,
                                exchange: trd.exchange,
                                currency: trd.currency,
                                optionDetails: trd.optionDetails,
                                referenceLtp: trd.exitPrice,
                              });
                            }}
                            style={{
                              fontSize: '9.5px',
                              fontWeight: 600,
                              padding: '1px 5px',
                              borderRadius: '3px',
                              border: '1px solid rgba(56, 189, 248, 0.3)',
                              cursor: 'pointer',
                              background:
                                optMeta.optionTag === 'CE'
                                  ? 'rgba(34, 197, 94, 0.16)'
                                  : 'rgba(242, 54, 69, 0.16)',
                              color: optMeta.optionTag === 'CE' ? '#22c55e' : '#f23645',
                            }}
                          >
                            {trdCurrSym}{optMeta.strike.toLocaleString()} {optMeta.optionTag}
                          </button>
                        )}
                        <span
                          style={{
                            fontSize: '9px',
                            fontWeight: 600,
                            padding: '1px 5px',
                            borderRadius: '3px',
                            background: 'rgba(255, 255, 255, 0.08)',
                            color: '#94a3b8',
                            border: '1px solid rgba(255, 255, 255, 0.15)',
                          }}
                        >
                          {trd.instrumentId?.split(':')[0] || 'EXCHANGE'}
                        </span>
                        <span style={{ fontSize: '10px', color: '#787b86' }}>({trd.reason})</span>
                      </div>
                      <div style={{ fontWeight: 600, color: isProfitable ? '#22c55e' : '#f23645', fontSize: '12px' }}>
                        {isProfitable ? '+' : ''}
                        {formatCurrency(trd.realizedPnl, 2, trd.currency)}
                      </div>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '10px', color: '#787b86' }}>
                      <span>
                        {trdCurrSym}{formatPrice(trd.entryPrice)} → {trdCurrSym}{formatPrice(trd.exitPrice)} (Qty: {trd.qty})
                        {optMeta.expiryDateLabel ? ` · Exp: ${optMeta.expiryDateLabel}` : ''}
                      </span>
                      <span>{formatPaperTradeDateTime(trd.exitTimeMs)}</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Set Virtual Capital Modal */}
      {isBalanceModalOpen && (
        <div
          data-testid="paper-panel-balance-modal"
          onClick={() => setIsBalanceModalOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.65)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 100,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '320px',
              background: '#1e222d',
              border: '1px solid #363a45',
              borderRadius: '8px',
              padding: '16px',
              boxShadow: '0 8px 32px rgba(0,0,0,0.6)',
              color: '#f0f3fa',
              fontSize: '12px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Coins size={16} color="#f59e0b" />
                <strong style={{ fontSize: '13px' }}>Set Virtual Capital</strong>
              </div>
              <button
                type="button"
                onClick={() => setIsBalanceModalOpen(false)}
                style={{ background: 'transparent', border: 'none', color: '#787b86', cursor: 'pointer' }}
              >
                <X size={15} />
              </button>
            </div>

            <p style={{ fontSize: '11px', color: '#787b86', margin: '0 0 12px 0' }}>
              Select a preset or enter any custom simulated dollar amount.
            </p>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 5, marginBottom: 12 }}>
              {[1000, 5000, 10000, 25000, 50000, 100000, 250000, 1000000].map((amt) => {
                const isSelected = parseFloat(customBalanceInput) === amt;
                return (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => setCustomBalanceInput(String(amt))}
                    style={{
                      padding: '5px 2px',
                      background: isSelected ? 'rgba(41, 98, 255, 0.2)' : '#171b26',
                      border: `1px solid ${isSelected ? '#2962ff' : '#363a45'}`,
                      borderRadius: '4px',
                      color: isSelected ? '#2962ff' : '#d1d4dc',
                      fontWeight: 600,
                      fontSize: '10.5px',
                      cursor: 'pointer',
                    }}
                  >
                    ${amt >= 1000000 ? `${amt / 1000000}M` : `${amt / 1000}K`}
                  </button>
                );
              })}
            </div>

            <div style={{ marginBottom: 14 }}>
              <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                <span style={{ position: 'absolute', left: 8, color: '#787b86', fontWeight: 600 }}>$</span>
                <input
                  type="number"
                  step="any"
                  min="1"
                  max="100000000"
                  value={customBalanceInput}
                  onChange={(e) => setCustomBalanceInput(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '6px 8px 6px 20px',
                    background: '#131722',
                    border: '1px solid #363a45',
                    borderRadius: '4px',
                    color: '#f0f3fa',
                    fontSize: '13px',
                    fontWeight: 600,
                  }}
                />
              </div>
            </div>

            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                onClick={() => {
                  const val = parseFloat(customBalanceInput);
                  if (Number.isFinite(val) && val > 0) {
                    setPaperAccountBalance(val);
                  }
                  setIsBalanceModalOpen(false);
                }}
                style={{
                  flex: 1,
                  padding: '7px',
                  background: '#2962ff',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: '4px',
                  fontWeight: 600,
                  fontSize: '11px',
                  cursor: 'pointer',
                }}
              >
                Set Balance
              </button>
              <button
                type="button"
                onClick={() => {
                  const val = parseFloat(customBalanceInput);
                  if (Number.isFinite(val) && val > 0) {
                    resetPaperAccount(val);
                  }
                  setIsBalanceModalOpen(false);
                }}
                style={{
                  flex: 1,
                  padding: '7px',
                  background: 'transparent',
                  border: '1px solid #363a45',
                  color: '#787b86',
                  borderRadius: '4px',
                  fontWeight: 600,
                  fontSize: '11px',
                  cursor: 'pointer',
                }}
              >
                Reset Fresh
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
