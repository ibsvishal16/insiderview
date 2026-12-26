import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Edit3,
  NotebookPen,
  Radio,
  RefreshCw,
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
import type {
  LiveBrokerId,
  LiveOrderRecord,
  PaperOrderSide,
  PaperOrderType,
  TradingBrokerPositionItem,
} from '../../types/market';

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

const COINDCX_LEVERAGE_PRESETS = [1, 2, 5, 10, 20, 50] as const;
const AUTO_RECONCILE_INTERVAL_MS = 12_000;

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
  const appTheme = useAppStore((s) => s.appTheme);
  const connectedTradingAccount = useAppStore((s) => s.connectedTradingAccount);
  const connectTradingAccount = useAppStore((s) => s.connectTradingAccount);
  const armed = useAppStore((s) => s.isLiveChartOrderArmed);
  const setArmed = useAppStore((s) => s.setLiveChartOrderArmed);
  const placeChartRoutedOrder = useAppStore((s) => s.placeChartRoutedOrder);
  const cancelLiveOrder = useAppStore((s) => s.cancelLiveOrder);
  const modifyLiveOrder = useAppStore((s) => s.modifyLiveOrder);
  const closeLiveOrder = useAppStore((s) => s.closeLiveOrder);
  const openTradingBrokerLoginModal = useAppStore((s) => s.openTradingBrokerLoginModal);
  const openBottomTradingMode = useAppStore((s) => s.openBottomTradingMode);
  const importPaperTradesToJournal = useAppStore((s) => s.importPaperTradesToJournal);
  const bumpTradingBrokerVaultVersion = useAppStore((s) => s.bumpTradingBrokerVaultVersion);
  const tradingBrokerVaultVersion = useAppStore((s) => s.tradingBrokerVaultVersion);

  const isLight = appTheme === 'light';
  const sem = useMemo(
    () => ({
      green: isLight ? '#047857' : '#34D399',
      greenSolid: isLight ? '#059669' : '#10B981',
      greenBg: isLight ? 'rgba(5, 150, 105, 0.1)' : 'rgba(16, 185, 129, 0.14)',
      greenBorder: isLight ? 'rgba(5, 150, 105, 0.35)' : 'rgba(16, 185, 129, 0.45)',
      red: isLight ? '#BE123C' : '#FB7185',
      redSolid: isLight ? '#DC2626' : '#F43F5E',
      redBg: isLight ? 'rgba(220, 38, 38, 0.08)' : 'rgba(239, 68, 68, 0.14)',
      redBorder: isLight ? 'rgba(220, 38, 38, 0.35)' : 'rgba(239, 68, 68, 0.45)',
      amber: isLight ? '#B45309' : '#FBBF24',
      amberBg: isLight ? 'rgba(217, 119, 6, 0.1)' : 'rgba(245, 158, 11, 0.16)',
      amberBorder: isLight ? 'rgba(217, 119, 6, 0.36)' : 'rgba(245, 158, 11, 0.45)',
      sky: isLight ? '#0369A1' : '#38BDF8',
      skyBg: isLight ? 'rgba(2, 132, 199, 0.1)' : 'rgba(56, 189, 248, 0.12)',
      skyBorder: isLight ? 'rgba(2, 132, 199, 0.35)' : 'rgba(56, 189, 248, 0.45)',
      purple: isLight ? '#6D28D9' : '#C4B5FD',
      purpleBg: isLight ? 'rgba(109, 40, 217, 0.1)' : 'rgba(167, 139, 250, 0.14)',
      purpleBorder: isLight ? 'rgba(109, 40, 217, 0.35)' : 'rgba(167, 139, 250, 0.55)',
      disabledBtnBg: isLight ? '#CBD5E1' : '#334155',
      disabledBtnText: isLight ? '#475569' : '#E2E8F0',
    }),
    [isLight],
  );

  const [fyersConnected, setFyersConnected] = useState(false);
  const [fyersHasRefreshToken, setFyersHasRefreshToken] = useState(false);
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
  // Desktop CoinDCX Futures controls
  const [coinDcxMarketType, setCoinDcxMarketType] = useState<'SPOT' | 'FUTURES'>('SPOT');
  const [coinDcxMargin, setCoinDcxMargin] = useState<'INR' | 'USDT'>('USDT');
  const [coinDcxLeverage, setCoinDcxLeverage] = useState<number>(5);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  // Synced remote broker positions & reconciliation state
  const [remotePositions, setRemotePositions] = useState<TradingBrokerPositionItem[]>([]);
  const [syncingPositions, setSyncingPositions] = useState(false);
  const [reconcilingOrders, setReconcilingOrders] = useState(false);
  const [refreshingFyers, setRefreshingFyers] = useState(false);
  const [lastSyncedAtMs, setLastSyncedAtMs] = useState<number | null>(null);

  // Inline Modify Order / SL-TP editor state
  const [editingOrderId, setEditingOrderId] = useState<string | null>(null);
  const [editQty, setEditQty] = useState('');
  const [editPrice, setEditPrice] = useState('');
  const [editSl, setEditSl] = useState('');
  const [editTp, setEditTp] = useState('');
  const [savingModify, setSavingModify] = useState(false);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  const pushNotice = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) {
        setNotice((prev) => (prev === msg ? null : prev));
      }
    }, 4000);
  }, []);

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
            setFyersHasRefreshToken(Boolean(list.FYERS?.hasRefreshToken));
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

  const selectedBrokerConnected =
    broker === 'FYERS' ? fyersConnected : broker === 'COINDCX' ? coindcxConnected : exnessConnected;

  const handleSyncPositions = useCallback(
    async (targetBroker: LiveBrokerId, silent = false) => {
      const getPositions = window.insiderview?.tradingBroker?.getPositions;
      if (!getPositions) return;
      if (!silent) setSyncingPositions(true);
      try {
        const res = await getPositions(targetBroker);
        if (!mountedRef.current) return;
        if (res?.reauthRequired || res?.code === 'AUTH_EXPIRED') {
          if (!silent) pushNotice(res.message || `${targetBroker} session expired — please re-authenticate.`);
          return;
        }
        if (res?.ok && Array.isArray(res.positions)) {
          setRemotePositions(res.positions);
          setLastSyncedAtMs(Date.now());
          if (!silent) pushNotice(res.message || `Synced ${res.positions.length} live position(s) from ${targetBroker}.`);
        } else if (!silent && res?.message) {
          pushNotice(res.message);
        }
      } catch (err) {
        if (!silent && mountedRef.current) {
          pushNotice(err instanceof Error ? err.message : `Failed to sync ${targetBroker} positions.`);
        }
      } finally {
        if (!silent && mountedRef.current) setSyncingPositions(false);
      }
    },
    [pushNotice],
  );

  const handleVerifyOpenOrders = useCallback(
    async (targetBroker: LiveBrokerId, silent = false) => {
      const getOpenOrders = window.insiderview?.tradingBroker?.getOpenOrders;
      if (!getOpenOrders) return;
      if (!silent) setReconcilingOrders(true);
      try {
        const res = await getOpenOrders(targetBroker);
        if (!mountedRef.current) return;
        if (res?.reauthRequired || res?.code === 'AUTH_EXPIRED') {
          if (!silent) pushNotice(res.message || `${targetBroker} session expired — please re-authenticate.`);
          return;
        }
        if (res?.ok) {
          const st = useAppStore.getState();
          const currentOpen = st.liveOrders.filter((o) => o.broker === targetBroker && o.status === 'OPEN');
          let matchedCount = 0;
          let filledCount = 0;
          for (const ord of currentOpen) {
            const hit = res.orders.find(
              (bo) =>
                (ord.brokerOrderId && bo.brokerOrderId === ord.brokerOrderId) ||
                (ord.clientOrderId && bo.clientOrderId === ord.clientOrderId),
            );
            if (hit) {
              const statusUpper = String(hit.status || '').toUpperCase();
              const isFilled = statusUpper === 'FILLED' || statusUpper === '2' || statusUpper === 'COMPLETE' || statusUpper === 'TRADED';
              const isCancelled = statusUpper === 'CANCELLED' || statusUpper === '1' || statusUpper === 'REJECTED' || statusUpper === '5';
              if (isFilled) {
                filledCount += 1;
                st.updateLiveOrderExecution(ord.id, {
                  executionState: 'ACCEPTED',
                  brokerOrderId: hit.brokerOrderId || ord.brokerOrderId,
                  status: 'FILLED',
                  filledAtMs: Date.now(),
                  ...(hit.price && hit.price > 0 ? { price: hit.price } : {}),
                  note: `Filled on ${targetBroker} order book.`,
                });
              } else if (isCancelled) {
                st.updateLiveOrderExecution(ord.id, {
                  executionState: 'CANCELLED',
                  brokerOrderId: hit.brokerOrderId || ord.brokerOrderId,
                  status: 'CANCELLED',
                  note: `Marked ${statusUpper} on ${targetBroker} sync.`,
                });
              } else if (ord.executionState === 'AMBIGUOUS_PENDING') {
                matchedCount += 1;
                st.updateLiveOrderExecution(ord.id, {
                  executionState: 'ACCEPTED',
                  brokerOrderId: hit.brokerOrderId || undefined,
                  status: 'OPEN',
                  note: `Confirmed on ${targetBroker} open-orders sync.`,
                });
              }
            }
          }
          setLastSyncedAtMs(Date.now());
          if (!silent) {
            pushNotice(
              filledCount > 0
                ? `Reconciled ${filledCount} filled order(s) from ${targetBroker}.`
                : matchedCount > 0
                  ? `Reconciled ${matchedCount} pending order(s) on ${targetBroker} order book.`
                  : `${targetBroker} returned ${res.orders.length} active order(s).`,
            );
          }
        } else if (!silent) {
          pushNotice(res?.message || `Failed to verify ${targetBroker} open orders.`);
        }
      } catch (err) {
        if (!silent && mountedRef.current) {
          pushNotice(err instanceof Error ? err.message : `Failed to verify ${targetBroker} open orders.`);
        }
      } finally {
        if (!silent && mountedRef.current) setReconcilingOrders(false);
      }
    },
    [pushNotice],
  );

  // Automatic Order Fill Reconciliation & Live Positions Sync loop
  useEffect(() => {
    if (!selectedBrokerConnected) {
      setRemotePositions([]);
      return;
    }
    const hasOpenForBroker = openOrders.some((o) => o.broker === broker);
    const shouldPoll = hasOpenForBroker || subTab === 'positions' || subTab === 'orders';
    if (!shouldPoll) return;

    const runSync = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (hasOpenForBroker || subTab === 'orders') {
        void handleVerifyOpenOrders(broker, true);
      }
      if (subTab === 'positions') {
        void handleSyncPositions(broker, true);
      }
    };

    runSync();
    const timer = window.setInterval(runSync, AUTO_RECONCILE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [selectedBrokerConnected, broker, subTab, openOrders.length, handleVerifyOpenOrders, handleSyncPositions]);

  const handleRefreshFyersSession = async () => {
    const refreshFn = window.insiderview?.tradingBroker?.refreshSession;
    if (!refreshFn || refreshingFyers) return;
    setRefreshingFyers(true);
    try {
      const res = await refreshFn('FYERS');
      bumpTradingBrokerVaultVersion();
      pushNotice(res.message || (res.ok ? 'FYERS session refreshed.' : 'FYERS refresh failed.'));
    } catch (err) {
      pushNotice(err instanceof Error ? err.message : 'FYERS session refresh failed.');
    } finally {
      if (mountedRef.current) setRefreshingFyers(false);
    }
  };

  const startModifyOrder = (ord: LiveOrderRecord) => {
    setEditingOrderId(ord.id);
    setEditQty(String(ord.qty));
    setEditPrice(String(ord.price));
    setEditSl(ord.stopLoss !== null && ord.stopLoss !== undefined ? String(ord.stopLoss) : '');
    setEditTp(ord.takeProfit !== null && ord.takeProfit !== undefined ? String(ord.takeProfit) : '');
  };

  const handleSaveModifyOrder = async (ord: LiveOrderRecord) => {
    const parsedQty = Number(editQty);
    const parsedPrice = Number(editPrice);
    if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
      pushNotice('Modified quantity must be > 0.');
      return;
    }
    if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) {
      pushNotice('Modified price must be > 0.');
      return;
    }
    const parsedSl = editSl.trim() ? Number(editSl) : null;
    const parsedTp = editTp.trim() ? Number(editTp) : null;
    if (parsedSl !== null && (!Number.isFinite(parsedSl) || parsedSl <= 0)) {
      pushNotice('Stop Loss must be a positive number.');
      return;
    }
    if (parsedTp !== null && (!Number.isFinite(parsedTp) || parsedTp <= 0)) {
      pushNotice('Take Profit must be a positive number.');
      return;
    }
    setSavingModify(true);
    try {
      const res = await modifyLiveOrder(ord.id, {
        qty: parsedQty,
        price: parsedPrice,
        stopLoss: parsedSl,
        takeProfit: parsedTp,
      });
      pushNotice(res.message);
      if (res.ok) setEditingOrderId(null);
    } finally {
      if (mountedRef.current) setSavingModify(false);
    }
  };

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

    const isCoinDcxFut = broker === 'COINDCX' && coinDcxMarketType === 'FUTURES';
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
          : isCoinDcxFut
            ? coinDcxMargin
            : broker === 'COINDCX' && (selectedSymbol || '').toUpperCase().endsWith('INR')
              ? 'INR'
              : currency || 'USD',
      ...(broker === 'COINDCX'
        ? {
            marketType: coinDcxMarketType,
            ...(isCoinDcxFut ? { leverage: coinDcxLeverage, marginCurrency: coinDcxMargin } : {}),
          }
        : {}),
      entryReferencePrice: execPrice,
    });
    if (!route.ok) {
      pushNotice(route.reason || 'Order was blocked.');
      return;
    }
    pushNotice(
      `${broker}${isCoinDcxFut ? ` Futures ${coinDcxLeverage}x` : ''} ${side} ${orderType} ${parsedQty} ${selectedSymbol} submitted via ${route.routedTo}.`,
    );
    setSubTab(orderType === 'MARKET' && route.routedTo === 'PAPER' ? 'positions' : 'orders');
  };

  const totalLivePositionCount = activePositions.length + remotePositions.length;

  return (
    <div
      data-testid="bottom-live-trading-desk"
      data-theme={isLight ? 'light' : 'dark'}
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        overflow: 'hidden',
        background: colors.bg,
        color: colors.text,
      }}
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
              { id: 'positions', label: `Live Positions (${totalLivePositionCount})` },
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
                fontWeight: subTab === t.id ? 700 : 500,
                cursor: 'pointer',
                background: subTab === t.id ? sem.amberBg : 'transparent',
                color: subTab === t.id ? sem.amber : colors.textSecondary,
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {selectedBrokerConnected && (
            <button
              type="button"
              data-testid="live-sync-all-btn"
              disabled={syncingPositions || reconcilingOrders}
              onClick={() => {
                void handleVerifyOpenOrders(broker, false);
                void handleSyncPositions(broker, false);
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '2px 8px',
                borderRadius: 5,
                border: `1px solid ${sem.skyBorder}`,
                background: sem.skyBg,
                color: sem.sky,
                fontSize: 10.5,
                fontWeight: 600,
                cursor: syncingPositions || reconcilingOrders ? 'wait' : 'pointer',
              }}
            >
              <RefreshCw size={10} />
              <span>{syncingPositions || reconcilingOrders ? 'Syncing…' : 'Sync Live'}</span>
            </button>
          )}

          {fyersHasRefreshToken && (
            <button
              type="button"
              data-testid="live-desk-refresh-fyers-btn"
              disabled={refreshingFyers}
              onClick={() => void handleRefreshFyersSession()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '2px 8px',
                borderRadius: 5,
                border: `1px solid ${sem.greenBorder}`,
                background: sem.greenBg,
                color: sem.green,
                fontSize: 10.5,
                fontWeight: 600,
                cursor: refreshingFyers ? 'wait' : 'pointer',
              }}
            >
              <RefreshCw size={10} />
              <span>{refreshingFyers ? 'Refreshing…' : 'Refresh FYERS'}</span>
            </button>
          )}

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
              border: `1px solid ${fyersConnected ? sem.greenBorder : colors.borderSubtle}`,
              background: fyersConnected ? sem.greenBg : 'transparent',
              color: fyersConnected ? sem.green : colors.textSecondary,
              fontSize: 10.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Radio size={11} color={fyersConnected ? sem.green : colors.textMuted} />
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
              border: `1px solid ${coindcxConnected ? sem.purpleBorder : colors.borderSubtle}`,
              background: coindcxConnected ? sem.purpleBg : 'transparent',
              color: coindcxConnected ? sem.purple : colors.textSecondary,
              fontSize: 10.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Radio size={11} color={coindcxConnected ? sem.purple : colors.textMuted} />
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
              border: `1px solid ${exnessConnected ? sem.greenBorder : colors.borderSubtle}`,
              background: exnessConnected ? sem.greenBg : 'transparent',
              color: exnessConnected ? sem.green : colors.textSecondary,
              fontSize: 10.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Radio size={11} color={exnessConnected ? sem.green : colors.textMuted} />
            <span>MT5 / Exness: {exnessConnected ? 'Connected' : 'Login'}</span>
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
                border: `1px solid ${sem.skyBorder}`,
                background: sem.skyBg,
                color: sem.sky,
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
              background: sem.redBg,
              border: `1px solid ${sem.redBorder}`,
              color: sem.red,
              fontSize: 11,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <AlertTriangle size={13} />
              <span>
                {authExpiredOrder.note || `${authExpiredOrder.broker} session expired — re-authenticate before placing orders.`}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
              {authExpiredOrder.broker === 'FYERS' && fyersHasRefreshToken && (
                <button
                  type="button"
                  disabled={refreshingFyers}
                  onClick={() => void handleRefreshFyersSession()}
                  style={{
                    padding: '3px 9px',
                    borderRadius: 5,
                    border: `1px solid ${sem.greenBorder}`,
                    background: sem.greenBg,
                    color: sem.green,
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {refreshingFyers ? 'Refreshing…' : 'Auto-Refresh Token'}
                </button>
              )}
              <button
                type="button"
                data-testid="live-desk-reauth-btn"
                onClick={() => openTradingBrokerLoginModal(authExpiredOrder.broker)}
                style={{
                  padding: '3px 9px',
                  borderRadius: 5,
                  border: `1px solid ${sem.redBorder}`,
                  background: sem.redSolid,
                  color: '#FFFFFF',
                  fontSize: 10.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Re-authenticate {authExpiredOrder.broker}
              </button>
            </div>
          </div>
        )}

        {ambiguousOrders.length > 0 && (
          <div
            data-testid="live-desk-ambiguous-banner"
            style={{
              marginBottom: 8,
              padding: '6px 10px',
              borderRadius: 6,
              background: sem.amberBg,
              border: `1px solid ${sem.amberBorder}`,
              color: sem.amber,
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
                Broker response timed out — auto-verifying order book ({ambiguousOrders.length} pending check)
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
                border: `1px solid ${sem.amberBorder}`,
                background: sem.amberBg,
                color: sem.amber,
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
              background: sem.amberBg,
              border: `1px solid ${sem.amberBorder}`,
              color: sem.amber,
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
            {/* Column 1: Broker, Market Mode & Symbol */}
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
                    color: selectedBrokerConnected ? sem.green : sem.amber,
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
                      border: `1px solid ${broker === b ? sem.amber : colors.borderSubtle}`,
                      background: broker === b ? sem.amberBg : colors.inputBg,
                      color: broker === b ? sem.amber : colors.textSecondary,
                      fontWeight: 700,
                      fontSize: 10.5,
                      cursor: 'pointer',
                    }}
                  >
                    {b === 'FYERS' ? 'FYERS' : b === 'COINDCX' ? 'CoinDCX' : 'MT5'}
                  </button>
                ))}
              </div>

              {/* CoinDCX Spot vs Perpetual Futures Controls */}
              {broker === 'COINDCX' && (
                <div
                  data-testid="live-coindcx-futures-controls"
                  style={{
                    padding: '6px 8px',
                    borderRadius: 6,
                    background: colors.inputBg,
                    border: `1px solid ${colors.borderSubtle}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                    <button
                      type="button"
                      data-testid="live-coindcx-mode-spot"
                      onClick={() => setCoinDcxMarketType('SPOT')}
                      style={{
                        padding: '3px 6px',
                        borderRadius: 5,
                        border: `1px solid ${coinDcxMarketType === 'SPOT' ? sem.purpleBorder : 'transparent'}`,
                        background: coinDcxMarketType === 'SPOT' ? sem.purpleBg : 'transparent',
                        color: coinDcxMarketType === 'SPOT' ? sem.purple : colors.textMuted,
                        fontSize: 10.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Spot
                    </button>
                    <button
                      type="button"
                      data-testid="live-coindcx-mode-futures"
                      onClick={() => setCoinDcxMarketType('FUTURES')}
                      style={{
                        padding: '3px 6px',
                        borderRadius: 5,
                        border: `1px solid ${coinDcxMarketType === 'FUTURES' ? sem.purpleBorder : 'transparent'}`,
                        background: coinDcxMarketType === 'FUTURES' ? sem.purpleBg : 'transparent',
                        color: coinDcxMarketType === 'FUTURES' ? sem.purple : colors.textMuted,
                        fontSize: 10.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Futures (SL/TP)
                    </button>
                  </div>

                  {coinDcxMarketType === 'FUTURES' && (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <div style={{ display: 'inline-flex', gap: 3 }}>
                        {(['USDT', 'INR'] as const).map((m) => (
                          <button
                            key={m}
                            type="button"
                            data-testid={`live-coindcx-margin-${m.toLowerCase()}`}
                            onClick={() => setCoinDcxMargin(m)}
                            style={{
                              padding: '2px 6px',
                              borderRadius: 4,
                              border: `1px solid ${coinDcxMargin === m ? sem.skyBorder : colors.borderSubtle}`,
                              background: coinDcxMargin === m ? sem.skyBg : 'transparent',
                              color: coinDcxMargin === m ? sem.sky : colors.textMuted,
                              fontSize: 10,
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                      <select
                        data-testid="live-coindcx-leverage-select"
                        aria-label="CoinDCX Futures Leverage"
                        value={coinDcxLeverage}
                        onChange={(e) => setCoinDcxLeverage(Number(e.target.value))}
                        style={{
                          padding: '2px 5px',
                          borderRadius: 4,
                          background: colors.cardBg,
                          border: `1px solid ${colors.inputBorder}`,
                          color: colors.text,
                          fontSize: 10.5,
                          fontWeight: 700,
                        }}
                      >
                        {COINDCX_LEVERAGE_PRESETS.map((lev) => (
                          <option key={lev} value={lev}>
                            {lev}x Lev
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}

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
                <strong data-testid="live-ticket-est-fee" style={{ color: sem.amber }}>
                  {formatMoney(estTicketFee, ticketSpec.currency)}
                </strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                <span style={{ color: colors.textMuted }}>Live LTP</span>
                <strong style={{ fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', color: sem.sky }}>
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
                    background: side === 'BUY' ? sem.greenSolid : colors.inputBg,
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
                    background: side === 'SELL' ? sem.redSolid : colors.inputBg,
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
                  <span style={{ color: colors.textMuted }}>{broker === 'FYERS' ? 'Quantity' : 'Lot / Qty'}</span>
                  <input
                    type="number"
                    step="any"
                    min="0.0001"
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

            {/* Column 3: Risk Controls, Safety Arm & Disclaimer */}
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
                    data-testid="live-sl-input"
                    value={slPrice}
                    onChange={(e) => setSlPrice(e.target.value)}
                    placeholder={broker === 'COINDCX' && coinDcxMarketType === 'SPOT' ? 'Futures only' : 'Optional'}
                    disabled={broker === 'COINDCX' && coinDcxMarketType === 'SPOT'}
                    style={{
                      padding: '5px 6px',
                      borderRadius: 5,
                      background: colors.inputBg,
                      border: `1px solid ${colors.inputBorder}`,
                      color: colors.text,
                      fontSize: 11.5,
                      opacity: broker === 'COINDCX' && coinDcxMarketType === 'SPOT' ? 0.55 : 1,
                    }}
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5 }}>
                  <span style={{ color: colors.textMuted }}>Take Profit</span>
                  <input
                    type="number"
                    step="any"
                    data-testid="live-tp-input"
                    value={tpPrice}
                    onChange={(e) => setTpPrice(e.target.value)}
                    placeholder={broker === 'COINDCX' && coinDcxMarketType === 'SPOT' ? 'Futures only' : 'Optional'}
                    disabled={broker === 'COINDCX' && coinDcxMarketType === 'SPOT'}
                    style={{
                      padding: '5px 6px',
                      borderRadius: 5,
                      background: colors.inputBg,
                      border: `1px solid ${colors.inputBorder}`,
                      color: colors.text,
                      fontSize: 11.5,
                      opacity: broker === 'COINDCX' && coinDcxMarketType === 'SPOT' ? 0.55 : 1,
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
                  color: armed ? sem.green : sem.amber,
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
                  background:
                    armed && !isSubmittingActiveSymbol
                      ? side === 'BUY'
                        ? sem.greenSolid
                        : sem.redSolid
                      : sem.disabledBtnBg,
                  color: armed && !isSubmittingActiveSymbol ? '#FFFFFF' : sem.disabledBtnText,
                  fontWeight: 700,
                  fontSize: 11.5,
                  cursor: armed && !isSubmittingActiveSymbol ? 'pointer' : 'not-allowed',
                  opacity: armed && !isSubmittingActiveSymbol ? 1 : 0.75,
                }}
              >
                {isSubmittingActiveSymbol
                  ? `Submitting ${selectedSymbol}…`
                  : `${side} ${selectedSymbol} (${broker}${broker === 'COINDCX' && coinDcxMarketType === 'FUTURES' ? ` ${coinDcxLeverage}x` : ''})`}
              </button>

              <div
                data-testid="live-desk-risk-disclaimer"
                style={{ fontSize: 9.5, color: colors.textMuted, lineHeight: 1.35 }}
              >
                Real-money execution via your connected broker API. Insiderview is not a SEBI-registered advisor or broker.
              </div>
            </div>
          </form>
        )}

        {subTab === 'positions' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {/* Synced Broker Positions Table (Live from Broker API) */}
            {remotePositions.length > 0 && (
              <div data-testid="live-remote-positions-section">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                  <span style={{ fontSize: 10.5, fontWeight: 700, color: sem.sky, textTransform: 'uppercase' }}>
                    Synced Live Broker Positions ({remotePositions.length})
                  </span>
                  {lastSyncedAtMs && (
                    <span style={{ fontSize: 10, color: colors.textMuted }}>
                      Updated {new Date(lastSyncedAtMs).toLocaleTimeString()}
                    </span>
                  )}
                </div>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums' }}>
                  <thead>
                    <tr style={{ borderBottom: `1px solid ${colors.border}`, color: colors.textMuted, textAlign: 'left' }}>
                      <th style={{ padding: '6px 8px' }}>Broker</th>
                      <th style={{ padding: '6px 8px' }}>Symbol</th>
                      <th style={{ padding: '6px 8px' }}>Side</th>
                      <th style={{ padding: '6px 8px' }}>Qty</th>
                      <th style={{ padding: '6px 8px' }}>Avg Price</th>
                      <th style={{ padding: '6px 8px' }}>LTP</th>
                      <th style={{ padding: '6px 8px', textAlign: 'right' }}>Unrealized P&amp;L</th>
                    </tr>
                  </thead>
                  <tbody>
                    {remotePositions.map((rp) => {
                      const pnl = rp.unrealizedPnl ?? 0;
                      const curr = rp.currency || 'USD';
                      return (
                        <tr key={rp.positionId} data-testid={`live-remote-pos-${rp.positionId}`} style={{ borderBottom: `1px solid ${colors.border}` }}>
                          <td style={{ padding: '6px 8px', color: sem.amber, fontWeight: 700 }}>
                            {rp.broker}
                            {rp.leverage ? ` ${rp.leverage}x` : ''}
                          </td>
                          <td style={{ padding: '6px 8px', fontWeight: 700 }}>{rp.symbol}</td>
                          <td style={{ padding: '6px 8px', color: rp.side === 'BUY' ? sem.green : sem.red, fontWeight: 700 }}>
                            {rp.side}
                          </td>
                          <td style={{ padding: '6px 8px' }}>{rp.qty}</td>
                          <td style={{ padding: '6px 8px' }}>{formatSmartPrice(rp.avgPrice)}</td>
                          <td style={{ padding: '6px 8px' }}>{formatSmartPrice(rp.ltp)}</td>
                          <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 700, color: pnl >= 0 ? sem.green : sem.red }}>
                            {pnl >= 0 ? '+' : ''}
                            {formatMoney(pnl, curr)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Session Filled Live Positions */}
            {activePositions.length === 0 && remotePositions.length === 0 ? (
              <div style={{ padding: '20px 0', textAlign: 'center', color: colors.textMuted, fontSize: 11.5 }}>
                <Activity size={18} style={{ marginBottom: 4, opacity: 0.6 }} />
                <div>No active live broker positions recorded in this session.</div>
              </div>
            ) : activePositions.length > 0 ? (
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
                        <td style={{ padding: '6px 8px', color: sem.amber, fontWeight: 700 }}>
                          {pos.broker}
                          {pos.leverage ? ` ${pos.leverage}x` : ''}
                        </td>
                        <td style={{ padding: '6px 8px', fontWeight: 700 }}>{pos.symbol}</td>
                        <td style={{ padding: '6px 8px', color: pos.side === 'BUY' ? sem.green : sem.red, fontWeight: 700 }}>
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
                            color: livePnlCalc.netPnl >= 0 ? sem.green : sem.red,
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
                              border: `1px solid ${sem.redBorder}`,
                              background: sem.redBg,
                              color: sem.red,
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
            ) : null}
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
                    <th style={{ padding: '6px 8px' }}>SL / TP</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {openOrders.map((ord) => {
                    const isEditing = editingOrderId === ord.id;
                    return (
                      <React.Fragment key={ord.id}>
                        <tr style={{ borderBottom: `1px solid ${colors.border}` }}>
                          <td style={{ padding: '6px 8px', color: sem.amber, fontWeight: 600 }}>
                            {ord.broker}
                            {ord.marketType === 'FUTURES' ? ` FUT ${ord.leverage || 5}x` : ''}
                          </td>
                          <td style={{ padding: '6px 8px', fontWeight: 700 }}>
                            {ord.symbol}
                            <div style={{ marginTop: 3, color: colors.textMuted, fontSize: 9.5, fontWeight: 500 }}>
                              {ord.executionState || 'LOCAL'}
                              {ord.brokerOrderId ? ` · ${ord.brokerOrderId}` : ''}
                              {ord.note ? ` · ${ord.note}` : ''}
                            </div>
                          </td>
                          <td style={{ padding: '6px 8px' }}>
                            {ord.orderType} ·{' '}
                            <span style={{ color: ord.side === 'BUY' ? sem.green : sem.red, fontWeight: 700 }}>
                              {ord.side}
                            </span>
                          </td>
                          <td style={{ padding: '6px 8px' }}>{ord.qty}</td>
                          <td style={{ padding: '6px 8px' }}>{ord.price.toFixed(2)}</td>
                          <td style={{ padding: '6px 8px', color: colors.textMuted }}>
                            {ord.stopLoss ?? '--'} / {ord.takeProfit ?? '--'}
                          </td>
                          <td style={{ padding: '6px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'inline-flex', gap: 5 }}>
                              <button
                                type="button"
                                data-testid={`live-modify-open-${ord.id}`}
                                onClick={() => (isEditing ? setEditingOrderId(null) : startModifyOrder(ord))}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 3,
                                  padding: '2px 8px',
                                  borderRadius: 4,
                                  border: `1px solid ${sem.skyBorder}`,
                                  background: sem.skyBg,
                                  color: sem.sky,
                                  fontSize: 10.5,
                                  cursor: 'pointer',
                                }}
                              >
                                <Edit3 size={11} />
                                <span>{isEditing ? 'Close' : 'Modify'}</span>
                              </button>
                              <button
                                type="button"
                                data-testid={`live-cancel-order-${ord.id}`}
                                onClick={() => cancelLiveOrder(ord.id)}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 4,
                                  padding: '2px 8px',
                                  borderRadius: 4,
                                  border: `1px solid ${colors.borderSubtle}`,
                                  background: 'transparent',
                                  color: sem.red,
                                  fontSize: 10.5,
                                  cursor: 'pointer',
                                }}
                              >
                                <XCircle size={12} />
                                <span>Cancel</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                        {isEditing && (
                          <tr
                            data-testid={`live-modify-row-${ord.id}`}
                            style={{ background: colors.cardBg, borderBottom: `1px solid ${colors.border}` }}
                          >
                            <td colSpan={7} style={{ padding: '8px 10px' }}>
                              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 10 }}>
                                  <span style={{ color: colors.textMuted }}>Qty</span>
                                  <input
                                    type="number"
                                    step="any"
                                    data-testid={`live-modify-qty-${ord.id}`}
                                    value={editQty}
                                    onChange={(e) => setEditQty(e.target.value)}
                                    style={{
                                      width: 82,
                                      padding: '4px 6px',
                                      borderRadius: 5,
                                      background: colors.inputBg,
                                      border: `1px solid ${colors.inputBorder}`,
                                      color: colors.text,
                                      fontSize: 11,
                                    }}
                                  />
                                </label>
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 10 }}>
                                  <span style={{ color: colors.textMuted }}>Price</span>
                                  <input
                                    type="number"
                                    step="any"
                                    data-testid={`live-modify-price-${ord.id}`}
                                    value={editPrice}
                                    onChange={(e) => setEditPrice(e.target.value)}
                                    style={{
                                      width: 98,
                                      padding: '4px 6px',
                                      borderRadius: 5,
                                      background: colors.inputBg,
                                      border: `1px solid ${colors.inputBorder}`,
                                      color: colors.text,
                                      fontSize: 11,
                                    }}
                                  />
                                </label>
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 10 }}>
                                  <span style={{ color: colors.textMuted }}>Stop Loss</span>
                                  <input
                                    type="number"
                                    step="any"
                                    data-testid={`live-modify-sl-${ord.id}`}
                                    value={editSl}
                                    onChange={(e) => setEditSl(e.target.value)}
                                    placeholder="None"
                                    style={{
                                      width: 92,
                                      padding: '4px 6px',
                                      borderRadius: 5,
                                      background: colors.inputBg,
                                      border: `1px solid ${colors.inputBorder}`,
                                      color: colors.text,
                                      fontSize: 11,
                                    }}
                                  />
                                </label>
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 10 }}>
                                  <span style={{ color: colors.textMuted }}>Take Profit</span>
                                  <input
                                    type="number"
                                    step="any"
                                    data-testid={`live-modify-tp-${ord.id}`}
                                    value={editTp}
                                    onChange={(e) => setEditTp(e.target.value)}
                                    placeholder="None"
                                    style={{
                                      width: 92,
                                      padding: '4px 6px',
                                      borderRadius: 5,
                                      background: colors.inputBg,
                                      border: `1px solid ${colors.inputBorder}`,
                                      color: colors.text,
                                      fontSize: 11,
                                    }}
                                  />
                                </label>
                                <button
                                  type="button"
                                  data-testid={`live-modify-save-${ord.id}`}
                                  disabled={savingModify}
                                  onClick={() => void handleSaveModifyOrder(ord)}
                                  style={{
                                    padding: '5px 12px',
                                    borderRadius: 5,
                                    border: 'none',
                                    background: sem.greenSolid,
                                    color: '#FFFFFF',
                                    fontSize: 11,
                                    fontWeight: 700,
                                    cursor: savingModify ? 'wait' : 'pointer',
                                  }}
                                >
                                  {savingModify ? 'Saving…' : 'Save Modify'}
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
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
                        <td style={{ padding: '6px 8px', color: sem.amber }}>{c.broker}</td>
                        <td style={{ padding: '6px 8px', fontWeight: 700 }}>{c.symbol}</td>
                        <td style={{ padding: '6px 8px', color: c.side === 'BUY' ? sem.green : sem.red }}>{c.side}</td>
                        <td style={{ padding: '6px 8px' }}>
                          {c.qty}
                          {mult !== 1 ? <span style={{ color: colors.textMuted }}> ×{mult}</span> : null}
                        </td>
                        <td style={{ padding: '6px 8px' }}>
                          {formatSmartPrice(c.price, bSpec.pipSize)}
                          {typeof c.exitPrice === 'number' ? ` → ${formatSmartPrice(c.exitPrice, bSpec.pipSize)}` : ''}
                        </td>
                        <td style={{ padding: '6px 8px', color: colors.textMuted }}>
                          {formatMoney(c.feesPaid || 0, curr)}
                        </td>
                        <td
                          style={{
                            padding: '6px 8px',
                            textAlign: 'right',
                            fontWeight: 700,
                            color:
                              c.status === 'CANCELLED'
                                ? colors.textMuted
                                : (c.realizedPnl ?? 0) >= 0
                                  ? sem.green
                                  : sem.red,
                          }}
                        >
                          {c.status === 'CANCELLED'
                            ? c.executionState || 'CANCELLED'
                            : `${(c.realizedPnl ?? 0) >= 0 ? '+' : ''}${formatMoney(c.realizedPnl ?? 0, curr)}`}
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
