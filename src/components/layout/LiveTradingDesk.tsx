import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  NotebookPen,
  Radio,
  Settings,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import {
  calculateOrderFees,
  calculatePnL,
  getBrokerSpecification,
} from '../../services/trading/ExchangeSpecEngine';
import {
  findBestTickerSnapshot,
  isCandleMatchingChart,
} from '../../utils/live-price';
import type { LiveBrokerId, PaperOrderSide, PaperOrderType } from '../../types/market';

interface LiveTradingDeskProps {
  currentPrice: number;
  selectedSymbol: string;
  selectedInstrumentId: string;
  currency: string;
  colors: {
    bg: string;
    headerBg: string;
    border: string;
    borderSubtle: string;
    text: string;
    textMuted: string;
    textSecondary: string;
    inputBg: string;
    inputBorder: string;
    cardBg: string;
  };
}

export const LiveTradingDesk: React.FC<LiveTradingDeskProps> = ({
  currentPrice,
  selectedSymbol,
  selectedInstrumentId,
  currency,
  colors,
}) => {
  const liveOrders = useAppStore((s) => s.liveOrders);
  const instruments = useAppStore((s) => s.instruments);
  const tickerSnapshots = useAppStore((s) => s.tickerSnapshots);
  const candles = useAppStore((s) => s.candles);
  const connectedTradingAccount = useAppStore((s) => s.connectedTradingAccount);
  const connectTradingAccount = useAppStore((s) => s.connectTradingAccount);
  const armed = useAppStore((s) => s.isLiveChartOrderArmed);
  const setArmed = useAppStore((s) => s.setLiveChartOrderArmed);
  const placeChartRoutedOrder = useAppStore((s) => s.placeChartRoutedOrder);
  const cancelLiveOrder = useAppStore((s) => s.cancelLiveOrder);
  const closeLiveOrder = useAppStore((s) => s.closeLiveOrder);
  const openTradingBrokerLoginModal = useAppStore((s) => s.openTradingBrokerLoginModal);
  const openBottomTradingMode = useAppStore((s) => s.openBottomTradingMode);
  const importPaperTradesToJournal = useAppStore((s) => s.importPaperTradesToJournal);
  const tradingBrokerVaultVersion = useAppStore((s) => s.tradingBrokerVaultVersion);

  const [fyersConnected, setFyersConnected] = useState(false);
  const [coindcxConnected, setCoindcxConnected] = useState(false);
  const [exnessConnected, setExnessConnected] = useState(false);
  const [broker, setBroker] = useState<LiveBrokerId>(() =>
    connectedTradingAccount === 'FYERS' ||
    connectedTradingAccount === 'EXNESS' ||
    connectedTradingAccount === 'COINDCX'
      ? connectedTradingAccount
      : selectedInstrumentId.toUpperCase().startsWith('FYERS') || selectedInstrumentId.toUpperCase().startsWith('NSE')
        ? 'FYERS'
        : 'EXNESS',
  );
  const [subTab, setSubTab] = useState<'ticket' | 'positions' | 'orders' | 'closed'>('ticket');
  const [side, setSide] = useState<PaperOrderSide>('BUY');
  const [orderType, setOrderType] = useState<PaperOrderType>('MARKET');
  const [qty, setQty] = useState<string>('1');
  const [limitPrice, setLimitPrice] = useState<string>('');
  const [slPrice, setSlPrice] = useState<string>('');
  const [tpPrice, setTpPrice] = useState<string>('');
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (
      connectedTradingAccount === 'FYERS' ||
      connectedTradingAccount === 'EXNESS' ||
      connectedTradingAccount === 'COINDCX'
    ) {
      setBroker(connectedTradingAccount);
    }
  }, [connectedTradingAccount]);

  useEffect(() => {
    let active = true;
    const loadBrokerStatus = async () => {
      try {
        if (window.insiderview?.tradingBroker?.listAccounts) {
          const list = await window.insiderview.tradingBroker.listAccounts();
          if (active && list) {
            setFyersConnected(Boolean(list.FYERS?.connected));
            setCoindcxConnected(Boolean(list.COINDCX?.connected));
            setExnessConnected(Boolean(list.EXNESS?.connected));
          }
        }
      } catch {
        // Ignore bridge unavailable in tests
      }
    };
    void loadBrokerStatus();
    return () => {
      active = false;
    };
  }, [tradingBrokerVaultVersion]);

  const activePositions = useMemo(() => liveOrders.filter((o) => o.status === 'FILLED'), [liveOrders]);
  const openOrders = useMemo(() => liveOrders.filter((o) => o.status === 'OPEN'), [liveOrders]);
  const closedOrders = useMemo(
    () => liveOrders.filter((o) => o.status === 'CLOSED' || o.status === 'CANCELLED'),
    [liveOrders],
  );
  const authExpiredOrder = useMemo(
    () => liveOrders.find((o) => o.executionState === 'AUTH_EXPIRED') ?? null,
    [liveOrders],
  );
  const ambiguousOrders = useMemo(
    () => liveOrders.filter((o) => o.executionState === 'AMBIGUOUS_PENDING' && o.status === 'OPEN'),
    [liveOrders],
  );
  const isSubmittingActiveSymbol = useMemo(
    () =>
      openOrders.some(
        (o) =>
          o.executionState === 'SUBMITTING' &&
          o.broker === broker &&
          o.symbol.toUpperCase() === (selectedSymbol || '').toUpperCase(),
      ),
    [openOrders, broker, selectedSymbol],
  );
  const [reconcilingOrders, setReconcilingOrders] = useState(false);

  const handleVerifyOpenOrders = async (targetBroker: LiveBrokerId) => {
    const getOpenOrders = window.insiderview?.tradingBroker?.getOpenOrders;
    if (!getOpenOrders || reconcilingOrders) return;
    setReconcilingOrders(true);
    try {
      const res = await getOpenOrders(targetBroker);
      if (res?.reauthRequired || res?.code === 'AUTH_EXPIRED') {
        pushNotice(res.message || `${targetBroker} session expired — please re-authenticate.`);
        return;
      }
      if (res?.ok) {
        const st = useAppStore.getState();
        let matchedCount = 0;
        for (const amb of ambiguousOrders.filter((o) => o.broker === targetBroker)) {
          const hit = res.orders.find((bo) => amb.clientOrderId && bo.clientOrderId === amb.clientOrderId);
          if (hit) {
            matchedCount += 1;
            st.updateLiveOrderExecution(amb.id, {
              executionState: 'ACCEPTED',
              brokerOrderId: hit.brokerOrderId || undefined,
              status: 'OPEN',
              note: `Confirmed on ${targetBroker} open-orders sync.`,
            });
          }
        }
        pushNotice(
          matchedCount > 0
            ? `Reconciled ${matchedCount} order(s) on ${targetBroker} order book.`
            : `${targetBroker} returned ${res.orders.length} active order(s). Verify positions before retrying.`,
        );
      } else {
        pushNotice(res?.message || `Failed to verify ${targetBroker} open orders.`);
      }
    } catch (err) {
      pushNotice(err instanceof Error ? err.message : `Failed to verify ${targetBroker} open orders.`);
    } finally {
      setReconcilingOrders(false);
    }
  };

  const selectedBrokerConnected =
    broker === 'FYERS' ? fyersConnected : broker === 'COINDCX' ? coindcxConnected : exnessConnected;

  const activeInst = useMemo(
    () => instruments.find((i) => i.id === selectedInstrumentId || i.symbol === selectedSymbol) ?? null,
    [instruments, selectedInstrumentId, selectedSymbol],
  );
  const ticketSpec = useMemo(
    () => getBrokerSpecification(broker, activeInst, selectedSymbol || selectedInstrumentId),
    [broker, activeInst, selectedSymbol, selectedInstrumentId],
  );
  const parsedDraftQty = Math.max(0, Number(qty) || 0);
  const draftEntryPrice =
    orderType === 'MARKET'
      ? currentPrice
      : Number(limitPrice) > 0
        ? Number(limitPrice)
        : currentPrice;
  const estTicketFee = useMemo(
    () =>
      parsedDraftQty > 0 && draftEntryPrice > 0
        ? calculateOrderFees(ticketSpec, side, draftEntryPrice, parsedDraftQty, selectedSymbol)
        : 0,
    [ticketSpec, side, draftEntryPrice, parsedDraftQty, selectedSymbol],
  );

  const formatSmartPrice = (px: number | null | undefined, pipSize = 0.01): string => {
    if (typeof px !== 'number' || !Number.isFinite(px)) return '--';
    if (px >= 1000) return px.toFixed(2);
    if (px >= 1) return px.toFixed(pipSize < 0.01 ? 5 : 2);
    return px.toFixed(6);
  };

  const formatMoney = (val: number, curr = 'USD'): string =>
    new Intl.NumberFormat(curr === 'INR' ? 'en-IN' : 'en-US', {
      style: 'currency',
      currency: curr === 'INR' ? 'INR' : 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(val);

  const resolveSymbolLivePrice = (instrumentId: string, symbol: string, fallback: number): number => {
    const inst = instruments.find((i) => i.id === instrumentId || i.symbol === symbol);
    const snap = findBestTickerSnapshot(tickerSnapshots, instrumentId, symbol, inst?.id);
    if (snap?.lastPrice && snap.lastPrice > 0) return snap.lastPrice;
    const lastCandle = candles.length > 0 ? candles[candles.length - 1] : null;
    if (lastCandle && isCandleMatchingChart(lastCandle, instrumentId, symbol, inst?.id)) {
      return lastCandle.close;
    }
    return fallback;
  };

  const pushNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((prev) => (prev === msg ? null : prev));
    }, 3500);
  };

  const handleSubmitLiveOrder = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedQty = Number(qty);
    if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
      pushNotice('Enter a valid positive quantity / lot size.');
      return;
    }
    if (!armed) {
      pushNotice('Arm Live Execution safety toggle first before submitting.');
      return;
    }
    const execPrice =
      orderType === 'MARKET'
        ? currentPrice > 0
          ? currentPrice
          : Number(limitPrice) || 0
        : Number(limitPrice) || currentPrice;
    if (!Number.isFinite(execPrice) || execPrice <= 0) {
      pushNotice('Valid execution price is required.');
      return;
    }

    const slNum = slPrice.trim() ? Number(slPrice) : null;
    const tpNum = tpPrice.trim() ? Number(tpPrice) : null;

    const safeSl = slNum !== null && Number.isFinite(slNum) ? slNum : null;
    const safeTp = tpNum !== null && Number.isFinite(tpNum) ? tpNum : null;

    const route = placeChartRoutedOrder({
      side,
      type: orderType,
      qty: parsedQty,
      price: orderType === 'MARKET' ? undefined : execPrice,
      stopLoss: safeSl,
      takeProfit: safeTp,
      symbol: selectedSymbol || 'BTCUSDT',
      instrumentId: selectedInstrumentId || selectedSymbol,
      currency:
        broker === 'FYERS'
          ? 'INR'
          : broker === 'COINDCX' && (selectedSymbol || '').toUpperCase().endsWith('INR')
            ? 'INR'
            : currency || 'USD',
      entryReferencePrice: execPrice,
    });
    if (!route.ok) {
      pushNotice(route.reason || 'Order was blocked.');
      return;
    }
    pushNotice(`${broker} ${side} ${orderType} ${parsedQty} ${selectedSymbol} submitted via ${route.routedTo}.`);
    setSubTab(orderType === 'MARKET' && route.routedTo === 'PAPER' ? 'positions' : 'orders');
  };

  return (
    <div
      data-testid="bottom-live-trading-desk"
      style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}
    >
      {/* Live Sub-Nav + Broker Vault Connections */}
      <div
        style={{
          minHeight: 32,
          padding: '4px 12px',
          background: colors.headerBg,
          borderBottom: `1px solid ${colors.border}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {(
            [
              { id: 'ticket', label: 'Live Order Ticket' },
              { id: 'positions', label: `Live Positions (${activePositions.length})` },
              { id: 'orders', label: `Open Orders (${openOrders.length})` },
              { id: 'closed', label: `History (${closedOrders.length})` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              data-testid={`live-tab-${t.id}`}
              onClick={() => setSubTab(t.id)}
              style={{
                padding: '3px 9px',
                borderRadius: 5,
                border: 'none',
                fontSize: 11,
                fontWeight: subTab === t.id ? 600 : 400,
                cursor: 'pointer',
                background: subTab === t.id ? 'rgba(245, 158, 11, 0.18)' : 'transparent',
                color: subTab === t.id ? '#FBBF24' : colors.textSecondary,
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            data-testid="live-config-fyers-btn"
            onClick={() => openTradingBrokerLoginModal('FYERS')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '2px 8px',
              borderRadius: 5,
              border: `1px solid ${fyersConnected ? 'rgba(16, 185, 129, 0.5)' : colors.borderSubtle}`,
              background: fyersConnected ? 'rgba(16, 185, 129, 0.12)' : 'transparent',
              color: fyersConnected ? '#34D399' : colors.textSecondary,
              fontSize: 10.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Radio size={11} color={fyersConnected ? '#34D399' : '#94A3B8'} />
            <span>FYERS: {fyersConnected ? 'Connected' : 'Login'}</span>
            <Settings size={10} />
          </button>

          <button
            type="button"
            data-testid="live-config-coindcx-btn"
            onClick={() => openTradingBrokerLoginModal('COINDCX')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '2px 8px',
              borderRadius: 5,
              border: `1px solid ${coindcxConnected ? 'rgba(167, 139, 250, 0.6)' : colors.borderSubtle}`,
              background: coindcxConnected ? 'rgba(167, 139, 250, 0.14)' : 'transparent',
              color: coindcxConnected ? '#C4B5FD' : colors.textSecondary,
              fontSize: 10.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Radio size={11} color={coindcxConnected ? '#C4B5FD' : '#94A3B8'} />
            <span>CoinDCX: {coindcxConnected ? 'Connected' : 'Login'}</span>
            <Settings size={10} />
          </button>

          <button
            type="button"
            data-testid="live-config-exness-btn"
            onClick={() => openTradingBrokerLoginModal('EXNESS')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '2px 8px',
              borderRadius: 5,
              border: `1px solid ${exnessConnected ? 'rgba(16, 185, 129, 0.5)' : colors.borderSubtle}`,
              background: exnessConnected ? 'rgba(16, 185, 129, 0.12)' : 'transparent',
              color: exnessConnected ? '#34D399' : colors.textSecondary,
              fontSize: 10.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Radio size={11} color={exnessConnected ? '#34D399' : '#94A3B8'} />
            <span>Exness: {exnessConnected ? 'Connected' : 'Login'}</span>
            <Settings size={10} />
          </button>

          {closedOrders.length > 0 && (
            <button
              type="button"
              onClick={() => {
                const res = importPaperTradesToJournal();
                pushNotice(
                  res.imported > 0
                    ? `Synced ${res.imported} trade(s) to Trading Journal!`
                    : 'Closed live trades already in Journal.',
                );
                openBottomTradingMode('journal');
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '2px 8px',
                borderRadius: 5,
                border: '1px solid rgba(56, 189, 248, 0.45)',
                background: 'rgba(56, 189, 248, 0.12)',
                color: '#38BDF8',
                fontSize: 10.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <NotebookPen size={11} />
              <span>Sync to Journal</span>
            </button>
          )}
        </div>
      </div>

      {/* Live Desk Body */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '10px 14px' }}>
        {authExpiredOrder && (
          <div
            data-testid="live-desk-reauth-banner"
            style={{
              marginBottom: 8,
              padding: '6px 10px',
              borderRadius: 6,
              background: 'rgba(239, 68, 68, 0.14)',
              border: '1px solid rgba(239, 68, 68, 0.45)',
              color: '#FCA5A5',
              fontSize: 11,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <AlertTriangle size={13} />
              <span>
                {authExpiredOrder.note || `${authExpiredOrder.broker} session expired — re-authenticate before placing orders.`}
              </span>
            </div>
            <button
              type="button"
              data-testid="live-desk-reauth-btn"
              onClick={() => openTradingBrokerLoginModal(authExpiredOrder.broker)}
              style={{
                padding: '3px 9px',
                borderRadius: 5,
                border: '1px solid rgba(248, 113, 113, 0.6)',
                background: 'rgba(239, 68, 68, 0.25)',
                color: '#FFFFFF',
                fontSize: 10.5,
                fontWeight: 700,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              Re-authenticate {authExpiredOrder.broker}
            </button>
          </div>
        )}

        {ambiguousOrders.length > 0 && (
          <div
            data-testid="live-desk-ambiguous-banner"
            style={{
              marginBottom: 8,
              padding: '6px 10px',
              borderRadius: 6,
              background: 'rgba(245, 158, 11, 0.14)',
              border: '1px solid rgba(245, 158, 11, 0.45)',
              color: '#FCD34D',
              fontSize: 11,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <AlertTriangle size={13} />
              <span>
                Broker response timed out — verifying order book before retrying ({ambiguousOrders.length} pending check)
              </span>
            </div>
            <button
              type="button"
              data-testid="live-desk-verify-orders-btn"
              disabled={reconcilingOrders}
              onClick={() => void handleVerifyOpenOrders(ambiguousOrders[0].broker)}
              style={{
                padding: '3px 9px',
                borderRadius: 5,
                border: '1px solid rgba(251, 191, 36, 0.55)',
                background: 'rgba(245, 158, 11, 0.22)',
                color: '#FEF3C7',
                fontSize: 10.5,
                fontWeight: 700,
                cursor: reconcilingOrders ? 'wait' : 'pointer',
                flexShrink: 0,
              }}
            >
              {reconcilingOrders ? 'Verifying…' : 'Verify Open Orders'}
            </button>
          </div>
        )}

        {notice && (
          <div
            data-testid="live-desk-notice"
            style={{
              marginBottom: 8,
              padding: '5px 10px',
              borderRadius: 6,
              background: 'rgba(245, 158, 11, 0.14)',
              border: '1px solid rgba(245, 158, 11, 0.4)',
              color: '#FBBF24',
              fontSize: 11,
              display: 'flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <CheckCircle2 size={13} />
            <span>{notice}</span>
          </div>
        )}

        {subTab === 'ticket' && (
          <form
            onSubmit={handleSubmitLiveOrder}
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 12,
              alignItems: 'start',
            }}
          >
            {/* Column 1: Broker & Symbol */}
            <div
              style={{
                padding: 10,
                borderRadius: 8,
                background: colors.cardBg,
                border: `1px solid ${colors.border}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11 }}>
                <span style={{ color: colors.textMuted, fontWeight: 600 }}>EXECUTION BROKER</span>
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    color: selectedBrokerConnected ? '#34D399' : '#F59E0B',
                  }}
                >
                  {selectedBrokerConnected ? 'VAULT READY' : 'NOT LINKED'}
                </span>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
                {(['FYERS', 'COINDCX', 'EXNESS'] as const).map((b) => (
                  <button
                    key={b}
                    type="button"
                    data-testid={`live-broker-${b.toLowerCase()}`}
                    onClick={() => {
                      const targetConnected =
                        b === 'FYERS' ? fyersConnected : b === 'COINDCX' ? coindcxConnected : exnessConnected;
                      if (!targetConnected) {
                        openTradingBrokerLoginModal(b);
                        return;
                      }
                      setBroker(b);
                      connectTradingAccount(b);
                    }}
                    style={{
                      padding: '6px 6px',
                      borderRadius: 6,
                      border: `1px solid ${broker === b ? '#F59E0B' : colors.borderSubtle}`,
                      background: broker === b ? 'rgba(245, 158, 11, 0.16)' : colors.inputBg,
                      color: broker === b ? '#FBBF24' : colors.textSecondary,
                      fontWeight: 700,
                      fontSize: 10.5,
                      cursor: 'pointer',
                    }}
                  >
                    {b === 'FYERS' ? 'FYERS' : b === 'COINDCX' ? 'CoinDCX' : 'Exness'}
                  </button>
                ))}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, paddingTop: 2 }}>
                <span style={{ color: colors.textMuted }}>Symbol</span>
                <strong>{selectedSymbol || 'BTCUSDT'}</strong>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: colors.textSecondary }}>
                <span>Contract Spec</span>
                <strong>
                  {ticketSpec.contractMultiplier} {ticketSpec.unitLabel} ({ticketSpec.currencySymbol})
                </strong>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: colors.textSecondary }}>
                <span>Est. Leg Fee + Tax</span>
                <strong data-testid="live-ticket-est-fee" style={{ color: '#FBBF24' }}>
                  {formatMoney(estTicketFee, ticketSpec.currency)}
                </strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                <span style={{ color: colors.textMuted }}>Live LTP</span>
                <strong style={{ fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', color: '#38BDF8' }}>
                  {currentPrice > 0 ? currentPrice.toFixed(2) : '--'}
                </strong>
              </div>
            </div>

            {/* Column 2: Side, Order Type, Qty & Price */}
            <div
              style={{
                padding: 10,
                borderRadius: 8,
                background: colors.cardBg,
                border: `1px solid ${colors.border}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <button
                  type="button"
                  onClick={() => setSide('BUY')}
                  style={{
                    padding: '6px',
                    borderRadius: 6,
                    border: 'none',
                    fontWeight: 700,
                    fontSize: 11.5,
                    cursor: 'pointer',
                    background: side === 'BUY' ? '#10B981' : colors.inputBg,
                    color: side === 'BUY' ? '#FFFFFF' : colors.textSecondary,
                  }}
                >
                  BUY / LONG
                </button>
                <button
                  type="button"
                  onClick={() => setSide('SELL')}
                  style={{
                    padding: '6px',
                    borderRadius: 6,
                    border: 'none',
                    fontWeight: 700,
                    fontSize: 11.5,
                    cursor: 'pointer',
                    background: side === 'SELL' ? '#F43F5E' : colors.inputBg,
                    color: side === 'SELL' ? '#FFFFFF' : colors.textSecondary,
                  }}
                >
                  SELL / SHORT
                </button>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5 }}>
                  <span style={{ color: colors.textMuted }}>Order Type</span>
                  <select
                    value={orderType}
                    onChange={(e) => setOrderType(e.target.value as PaperOrderType)}
                    style={{
                      padding: '5px 6px',
                      borderRadius: 5,
                      background: colors.inputBg,
                      border: `1px solid ${colors.inputBorder}`,
                      color: colors.text,
                      fontSize: 11.5,
                    }}
                  >
                    <option value="MARKET">MARKET</option>
                    <option value="LIMIT">LIMIT</option>
                    <option value="STOP">STOP</option>
                  </select>
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5 }}>
                  <span style={{ color: colors.textMuted }}>{broker === 'FYERS' ? 'Quantity' : 'Lot Size'}</span>
                  <input
                    type="number"
                    step="any"
                    min="0.01"
                    data-testid="live-qty-input"
                    value={qty}
                    onChange={(e) => setQty(e.target.value)}
                    style={{
                      padding: '5px 6px',
                      borderRadius: 5,
                      background: colors.inputBg,
                      border: `1px solid ${colors.inputBorder}`,
                      color: colors.text,
                      fontSize: 11.5,
                    }}
                  />
                </label>
              </div>

              {orderType !== 'MARKET' && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5 }}>
                  <span style={{ color: colors.textMuted }}>Trigger / Limit Price</span>
                  <input
                    type="number"
                    step="any"
                    value={limitPrice}
                    onChange={(e) => setLimitPrice(e.target.value)}
                    placeholder={currentPrice > 0 ? currentPrice.toFixed(2) : 'Price'}
                    style={{
                      padding: '5px 6px',
                      borderRadius: 5,
                      background: colors.inputBg,
                      border: `1px solid ${colors.inputBorder}`,
                      color: colors.text,
                      fontSize: 11.5,
                    }}
                  />
                </label>
              )}
            </div>

            {/* Column 3: Risk Controls & Safety Arm */}
            <div
              style={{
                padding: 10,
                borderRadius: 8,
                background: colors.cardBg,
                border: `1px solid ${colors.border}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5 }}>
                  <span style={{ color: colors.textMuted }}>Stop Loss</span>
                  <input
                    type="number"
                    step="any"
                    value={slPrice}
                    onChange={(e) => setSlPrice(e.target.value)}
                    placeholder="Optional"
                    style={{
                      padding: '5px 6px',
                      borderRadius: 5,
                      background: colors.inputBg,
                      border: `1px solid ${colors.inputBorder}`,
                      color: colors.text,
                      fontSize: 11.5,
                    }}
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5 }}>
                  <span style={{ color: colors.textMuted }}>Take Profit</span>
                  <input
                    type="number"
                    step="any"
                    value={tpPrice}
                    onChange={(e) => setTpPrice(e.target.value)}
                    placeholder="Optional"
                    style={{
                      padding: '5px 6px',
                      borderRadius: 5,
                      background: colors.inputBg,
                      border: `1px solid ${colors.inputBorder}`,
                      color: colors.text,
                      fontSize: 11.5,
                    }}
                  />
                </label>
              </div>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 11,
                  color: armed ? '#34D399' : '#F59E0B',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  data-testid="live-arm-checkbox"
                  checked={armed}
                  onChange={(e) => setArmed(e.target.checked)}
                />
                {armed ? <ShieldCheck size={13} /> : <AlertTriangle size={13} />}
                <span>Arm Live Order Execution</span>
              </label>

              <button
                type="submit"
                data-testid="live-submit-order-btn"
                disabled={isSubmittingActiveSymbol}
                style={{
                  padding: '7px 12px',
                  borderRadius: 6,
                  border: 'none',
                  background: armed && !isSubmittingActiveSymbol ? (side === 'BUY' ? '#059669' : '#DC2626') : '#334155',
                  color: '#FFFFFF',
                  fontWeight: 700,
                  fontSize: 11.5,
                  cursor: armed && !isSubmittingActiveSymbol ? 'pointer' : 'not-allowed',
                  opacity: armed && !isSubmittingActiveSymbol ? 1 : 0.7,
                }}
              >
                {isSubmittingActiveSymbol ? `Submitting ${selectedSymbol}…` : `${side} ${selectedSymbol} (${broker})`}
              </button>
            </div>
          </form>
        )}

        {subTab === 'positions' && (
          <div>
            {activePositions.length === 0 ? (
              <div style={{ padding: '20px 0', textAlign: 'center', color: colors.textMuted, fontSize: 11.5 }}>
                <Activity size={18} style={{ marginBottom: 4, opacity: 0.6 }} />
                <div>No active live broker positions recorded in this session.</div>
              </div>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums' }}>
                <thead>
                  <tr style={{ borderBottom: `1px solid ${colors.border}`, color: colors.textMuted, textAlign: 'left' }}>
                    <th style={{ padding: '6px 8px' }}>Broker</th>
                    <th style={{ padding: '6px 8px' }}>Symbol</th>
                    <th style={{ padding: '6px 8px' }}>Side</th>
                    <th style={{ padding: '6px 8px' }}>Qty (Mult)</th>
                    <th style={{ padding: '6px 8px' }}>Entry</th>
                    <th style={{ padding: '6px 8px' }}>LTP</th>
                    <th style={{ padding: '6px 8px' }}>Est. Fees</th>
                    <th style={{ padding: '6px 8px' }}>Unrealized Net P&amp;L</th>
                    <th style={{ padding: '6px 8px' }}>SL / TP</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {activePositions.map((pos) => {
                    const inst = instruments.find((i) => i.id === pos.instrumentId || i.symbol === pos.symbol);
                    const bSpec = getBrokerSpecification(pos.broker, inst, pos.symbol);
                    const mult = pos.multiplier ?? bSpec.contractMultiplier ?? 1;
                    const effSpec = mult !== bSpec.contractMultiplier ? { ...bSpec, contractMultiplier: mult } : bSpec;
                    const ltp = resolveSymbolLivePrice(
                      pos.instrumentId,
                      pos.symbol,
                      pos.currentPrice && pos.currentPrice > 0 ? pos.currentPrice : pos.price,
                    );
                    const livePnlCalc = calculatePnL(
                      pos.price,
                      ltp,
                      pos.side,
                      pos.qty,
                      effSpec,
                      pos.symbol,
                      tickerSnapshots,
                    );
                    const curr = pos.currency || effSpec.currency;
                    return (
                    <tr key={pos.id} style={{ borderBottom: `1px solid ${colors.border}` }}>
                      <td style={{ padding: '6px 8px', color: '#FBBF24', fontWeight: 700 }}>{pos.broker}</td>
                      <td style={{ padding: '6px 8px', fontWeight: 700 }}>{pos.symbol}</td>
                      <td style={{ padding: '6px 8px', color: pos.side === 'BUY' ? '#34D399' : '#FB7185', fontWeight: 700 }}>
                        {pos.side}
                      </td>
                      <td style={{ padding: '6px 8px' }}>
                        {pos.qty}
                        {mult !== 1 ? <span style={{ color: colors.textMuted }}> ×{mult}</span> : null}
                      </td>
                      <td style={{ padding: '6px 8px' }}>{formatSmartPrice(pos.price, effSpec.pipSize)}</td>
                      <td style={{ padding: '6px 8px', color: colors.text }}>{formatSmartPrice(ltp, effSpec.pipSize)}</td>
                      <td style={{ padding: '6px 8px', color: colors.textMuted }}>
                        {formatMoney(livePnlCalc.estimatedFees, curr)}
                      </td>
                      <td
                        data-testid={`live-pos-pnl-${pos.id}`}
                        style={{
                          padding: '6px 8px',
                          fontWeight: 700,
                          color: livePnlCalc.netPnl >= 0 ? '#10B981' : '#F43F5E',
                        }}
                      >
                        {livePnlCalc.netPnl >= 0 ? '+' : ''}
                        {formatMoney(livePnlCalc.netPnl, curr)} ({livePnlCalc.pnlPercent >= 0 ? '+' : ''}
                        {livePnlCalc.pnlPercent.toFixed(2)}%)
                      </td>
                      <td style={{ padding: '6px 8px', color: colors.textMuted }}>
                        {pos.stopLoss ?? '--'} / {pos.takeProfit ?? '--'}
                      </td>
                      <td style={{ padding: '6px 8px', textAlign: 'right' }}>
                        <button
                          type="button"
                          data-testid={`live-close-pos-${pos.id}`}
                          onClick={() => {
                            closeLiveOrder(pos.id, ltp);
                            pushNotice(`Closed ${pos.symbol} @ ${formatSmartPrice(ltp, effSpec.pipSize)}. Sync to Journal anytime.`);
                          }}
                          style={{
                            padding: '3px 9px',
                            borderRadius: 5,
                            border: '1px solid rgba(244, 63, 94, 0.5)',
                            background: 'rgba(244, 63, 94, 0.14)',
                            color: '#FB7185',
                            fontSize: 10.5,
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          Close @ LTP
                        </button>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}

        {subTab === 'orders' && (
          <div>
            {openOrders.length === 0 ? (
              <div style={{ padding: '20px 0', textAlign: 'center', color: colors.textMuted, fontSize: 11.5 }}>
                No pending live limit/stop orders.
              </div>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums' }}>
                <thead>
                  <tr style={{ borderBottom: `1px solid ${colors.border}`, color: colors.textMuted, textAlign: 'left' }}>
                    <th style={{ padding: '6px 8px' }}>Broker</th>
                    <th style={{ padding: '6px 8px' }}>Symbol</th>
                    <th style={{ padding: '6px 8px' }}>Type / Side</th>
                    <th style={{ padding: '6px 8px' }}>Qty</th>
                    <th style={{ padding: '6px 8px' }}>Price</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>Cancel</th>
                  </tr>
                </thead>
                <tbody>
                  {openOrders.map((ord) => (
                    <tr key={ord.id} style={{ borderBottom: `1px solid ${colors.border}` }}>
                      <td style={{ padding: '6px 8px', color: '#FBBF24' }}>{ord.broker}</td>
                      <td style={{ padding: '6px 8px', fontWeight: 700 }}>
                        {ord.symbol}
                        <div style={{ marginTop: 3, color: colors.textMuted, fontSize: 9.5, fontWeight: 500 }}>
                          {ord.executionState || 'LOCAL'}{ord.brokerOrderId ? ` · ${ord.brokerOrderId}` : ''}
                          {ord.note ? ` · ${ord.note}` : ''}
                        </div>
                      </td>
                      <td style={{ padding: '6px 8px' }}>
                        {ord.orderType} · {ord.side}
                      </td>
                      <td style={{ padding: '6px 8px' }}>{ord.qty}</td>
                      <td style={{ padding: '6px 8px' }}>{ord.price.toFixed(2)}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right' }}>
                        <button
                          type="button"
                          onClick={() => cancelLiveOrder(ord.id)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '2px 8px',
                            borderRadius: 4,
                            border: `1px solid ${colors.borderSubtle}`,
                            background: 'transparent',
                            color: '#FB7185',
                            fontSize: 10.5,
                            cursor: 'pointer',
                          }}
                        >
                          <XCircle size={12} />
                          <span>Cancel</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {subTab === 'closed' && (
          <div>
            {closedOrders.length === 0 ? (
              <div style={{ padding: '20px 0', textAlign: 'center', color: colors.textMuted, fontSize: 11.5 }}>
                No closed or cancelled orders yet.
              </div>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums' }}>
                <thead>
                  <tr style={{ borderBottom: `1px solid ${colors.border}`, color: colors.textMuted, textAlign: 'left' }}>
                    <th style={{ padding: '6px 8px' }}>Broker</th>
                    <th style={{ padding: '6px 8px' }}>Symbol</th>
                    <th style={{ padding: '6px 8px' }}>Side</th>
                    <th style={{ padding: '6px 8px' }}>Qty (Mult)</th>
                    <th style={{ padding: '6px 8px' }}>Entry → Exit</th>
                    <th style={{ padding: '6px 8px' }}>Fees &amp; Tax</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>Result / Status</th>
                  </tr>
                </thead>
                <tbody>
                  {closedOrders.map((c) => {
                    const inst = instruments.find((i) => i.id === c.instrumentId || i.symbol === c.symbol);
                    const bSpec = getBrokerSpecification(c.broker, inst, c.symbol);
                    const curr = c.currency || bSpec.currency;
                    const mult = c.multiplier ?? bSpec.contractMultiplier ?? 1;
                    return (
                    <tr key={c.id} style={{ borderBottom: `1px solid ${colors.border}` }}>
                      <td style={{ padding: '6px 8px', color: '#FBBF24' }}>{c.broker}</td>
                      <td style={{ padding: '6px 8px', fontWeight: 700 }}>{c.symbol}</td>
                      <td style={{ padding: '6px 8px' }}>{c.side}</td>
                      <td style={{ padding: '6px 8px' }}>
                        {c.qty}
                        {mult !== 1 ? <span style={{ color: colors.textMuted }}> ×{mult}</span> : null}
                      </td>
                      <td style={{ padding: '6px 8px' }}>
                        {formatSmartPrice(c.price, bSpec.pipSize)} → {formatSmartPrice(c.exitPrice ?? c.price, bSpec.pipSize)}
                      </td>
                      <td style={{ padding: '6px 8px', color: colors.textMuted }}>
                        {formatMoney(c.feesPaid ?? 0, curr)}
                      </td>
                      <td
                        data-testid={`live-closed-pnl-${c.id}`}
                        style={{
                          padding: '6px 8px',
                          textAlign: 'right',
                          fontWeight: 700,
                          color: (c.realizedPnl ?? 0) >= 0 ? '#10B981' : '#F43F5E',
                        }}
                      >
                        {c.status === 'CANCELLED' ? c.executionState || 'CANCELLED' : <>
                          {(c.realizedPnl ?? 0) >= 0 ? '+' : ''}
                          {formatMoney(c.realizedPnl ?? 0, curr)}
                          {typeof c.realizedPnlPercent === 'number'
                            ? ` (${c.realizedPnlPercent >= 0 ? '+' : ''}${c.realizedPnlPercent.toFixed(2)}%)`
                            : ''}
                        </>}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
