import React, { Suspense, useState, useMemo, useRef, useCallback, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpRight,
  Wallet,
  RotateCcw,
  ChevronDown,
  Clock,
  Layers,
  CheckCircle2,
  SlidersHorizontal,
  Coins,
  PlugZap,
  Radio,
  Unplug,
  X,
} from 'lucide-react';
import { BottomTradingLeftTabs, BottomTradingRightControls } from './BottomTradingDockControls';
import { LiveTradingDesk } from './LiveTradingDesk';
import { BrokerConnectPanel } from './BrokerConnectPanel';
import { TradingBrokerLoginModal } from './TradingBrokerLoginModal';
import { PanelErrorBoundary } from './PanelErrorBoundary';
import { TradingJournalPanel } from '../journal/TradingJournalPanel';
import { lazyWithRetry } from '../../utils/lazyWithRetry';

const BottomStrategyTesterPanel = lazyWithRetry(
  () => import('../ai/BottomStrategyTesterPanel').then((m) => ({ default: m.BottomStrategyTesterPanel })),
  { name: 'BottomStrategyTesterPanel' },
);
import { useAppStore, formatPnlAmount, formatPnlPercent } from '../../store/useAppStore';
import { backendClient } from '../../services/backend-client';
import {
  extractPaperOptionDisplay,
  formatPaperTradeDateTime,
  isIndianOptionUnderlying,
  normalizeOptionUnderlyingKey,
} from '../../services/trading/OptionPricingEngine';
import type {
  PaperBrokerProfile,
  PaperOrderSide,
  PaperOrderType,
  TradingBrokerAccountSummary,
} from '../../types/market';
import {
  PAPER_ACCOUNT_IDS,
  PAPER_ACCOUNT_META,
  getPaperAccountDefaultBalance,
  normalizePaperAccountId,
  type PaperAccountId,
} from '../../services/trading/DualPaperAccounts';
import {
  convertAmountToAccountCurrency,
  getExchangeSpecification,
} from '../../services/trading/ExchangeSpecEngine';
import {
  findBestTickerSnapshot,
  isCandleMatchingChart,
  resolveActiveInstrument,
  resolveRealtimeExecutionPrices,
} from '../../utils/live-price';

export interface BottomTradingPanelProps {
  /** When true, the collapsed dock controls live inside StatusBar so zero extra bar height is consumed above it. */
  dockInStatusBar?: boolean;
}

export const BottomTradingPanel: React.FC<BottomTradingPanelProps> = ({
  dockInStatusBar = false,
}) => {
  const isPaperBottomPanelOpen = useAppStore((s) => s.isPaperBottomPanelOpen);
  // Performance guard: when docked inside StatusBar and collapsed, exit BEFORE subscribing to
  // 28Hz live candles/tickerSnapshots so hidden drawer never causes background re-renders.
  if (dockInStatusBar && !isPaperBottomPanelOpen) {
    return null;
  }
  return <BottomTradingPanelInner dockInStatusBar={dockInStatusBar} />;
};

const BottomTradingPanelInner: React.FC<BottomTradingPanelProps> = ({
  dockInStatusBar = false,
}) => {
  const isPaperBottomPanelOpen = useAppStore((s) => s.isPaperBottomPanelOpen);
  const bottomTradingMode = useAppStore((s) => s.bottomTradingMode);
  const paperBottomPanelHeight = useAppStore((s) => s.paperBottomPanelHeight);
  const togglePaperBottomPanel = useAppStore((s) => s.togglePaperBottomPanel);
  const connectedTradingAccount = useAppStore((s) => s.connectedTradingAccount);
  const paperBrokerProfile = useAppStore((s) => s.paperBrokerProfile);
  const setPaperBrokerProfile = useAppStore((s) => s.setPaperBrokerProfile);
  const tickerSnapshots = useAppStore((s) => s.tickerSnapshots);
  const connectTradingAccount = useAppStore((s) => s.connectTradingAccount);
  const openTradingBrokerLoginModal = useAppStore((s) => s.openTradingBrokerLoginModal);
  const bumpTradingBrokerVaultVersion = useAppStore((s) => s.bumpTradingBrokerVaultVersion);
  const openBrokerConnectPanel = useAppStore((s) => s.openBrokerConnectPanel);
  const disconnectTradingAccount = useAppStore((s) => s.disconnectTradingAccount);
  const setPaperBottomPanelHeight = useAppStore((s) => s.setPaperBottomPanelHeight);
  const appTheme = useAppStore((s) => s.appTheme);

  const activePaperAccountId = useAppStore((s) => s.activePaperAccountId);
  const switchPaperAccount = useAppStore((s) => s.switchPaperAccount);
  const paperAccount = useAppStore((s) => s.paperAccount);
  const allPaperPositions = useAppStore((s) => s.paperPositions);
  const allPaperOrders = useAppStore((s) => s.paperOrders);
  const allPaperTradeHistory = useAppStore((s) => s.paperTradeHistory);
  const paperPositions = useMemo(
    () =>
      allPaperPositions.filter(
        (p) =>
          normalizePaperAccountId(p.accountId, {
            instrumentId: p.instrumentId,
            symbol: p.symbol,
            currency: p.currency,
            provider: p.exchange,
          }) === activePaperAccountId,
      ),
    [allPaperPositions, activePaperAccountId],
  );
  const paperOrders = useMemo(
    () =>
      allPaperOrders.filter(
        (o) =>
          normalizePaperAccountId(o.accountId, {
            instrumentId: o.instrumentId,
            symbol: o.symbol,
            currency: o.currency,
            provider: o.exchange,
          }) === activePaperAccountId,
      ),
    [allPaperOrders, activePaperAccountId],
  );
  const paperTradeHistory = useMemo(
    () =>
      allPaperTradeHistory.filter(
        (t) =>
          normalizePaperAccountId(t.accountId, {
            instrumentId: t.instrumentId,
            symbol: t.symbol,
            currency: t.currency,
            provider: t.exchange,
          }) === activePaperAccountId,
      ),
    [allPaperTradeHistory, activePaperAccountId],
  );
  const posCountByAccount = useMemo(() => {
    const counts: Record<PaperAccountId, number> = {
      nse_inr: 0,
      exness_usd: 0,
      coindcx_usd: 0,
      binance_usd: 0,
    };
    for (const p of allPaperPositions) {
      const id = normalizePaperAccountId(p.accountId, {
        instrumentId: p.instrumentId,
        symbol: p.symbol,
        currency: p.currency,
        provider: p.exchange,
      });
      counts[id] += 1;
    }
    return counts;
  }, [allPaperPositions]);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedExchange = useAppStore((s) => s.selectedExchange);
  const instruments = useAppStore((s) => s.instruments);
  const activeInst = resolveActiveInstrument(
    instruments,
    selectedInstrumentId,
    selectedSymbol,
    selectedExchange,
  );
  const candles = useAppStore((s) => s.candles);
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
  const isPaperBuySellWidgetOpen = useAppStore((s) => s.isPaperBuySellWidgetOpen);
  const togglePaperBuySellWidget = useAppStore((s) => s.togglePaperBuySellWidget);
  const isHistoricalTradeLevelsVisible = useAppStore((s) => s.isHistoricalTradeLevelsVisible);
  const toggleHistoricalTradeLevels = useAppStore((s) => s.toggleHistoricalTradeLevels);

  const placePaperOrder = useAppStore((s) => s.placePaperOrder);
  const closePaperPosition = useAppStore((s) => s.closePaperPosition);
  const cancelPaperOrder = useAppStore((s) => s.cancelPaperOrder);
  const paperOrderNotice = useAppStore((s) => s.paperOrderNotice);
  const dismissPaperOrderNotice = useAppStore((s) => s.dismissPaperOrderNotice);
  const resetPaperAccount = useAppStore((s) => s.resetPaperAccount);
  const setPaperAccountBalance = useAppStore((s) => s.setPaperAccountBalance);

  const [activeTab, setActiveTab] = useState<'positions' | 'orders' | 'history' | 'trade'>('positions');
  const [confirmReset, setConfirmReset] = useState(false);
  const [isBalanceModalOpen, setIsBalanceModalOpen] = useState(false);
  const [customBalanceInput, setCustomBalanceInput] = useState<string>(String(paperAccount.balance));

  // Order Entry State
  const [side, setSide] = useState<PaperOrderSide>('BUY');
  const [orderType, setOrderType] = useState<PaperOrderType>('MARKET');
  const [qty, setQty] = useState<number>(spec.defaultQty || 0.1);
  const [qtyInputText, setQtyInputText] = useState<string>(String(spec.defaultQty || 0.1));
  const [customPrice, setCustomPrice] = useState<string>('');
  const [stopPriceInput, setStopPriceInput] = useState<string>('');
  const [enableSl, setEnableSl] = useState(false);
  const [slPrice, setSlPrice] = useState<string>('');
  const [enableTp, setEnableTp] = useState(false);
  const [tpPrice, setTpPrice] = useState<string>('');
  const [orderNotice, setOrderNotice] = useState<string | null>(null);
  const [orderNoticeKind, setOrderNoticeKind] = useState<'error' | 'info' | 'success'>('success');
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showTimedOrderNotice = useCallback(
    (kind: 'error' | 'info' | 'success', msg: string, durationMs = 3500) => {
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current);
      }
      setOrderNoticeKind(kind);
      setOrderNotice(msg);
      noticeTimerRef.current = setTimeout(() => {
        noticeTimerRef.current = null;
        setOrderNotice(null);
      }, durationMs);
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  // Reset instrument-specific order inputs when switching symbols so stale prices/lots never submit
  const prevOrderInstrumentRef = useRef<string>(`${selectedInstrumentId}::${selectedSymbol}`);
  useEffect(() => {
    const key = `${selectedInstrumentId}::${selectedSymbol}`;
    if (prevOrderInstrumentRef.current === key) return;
    prevOrderInstrumentRef.current = key;
    const nextDefault = spec.defaultQty > 0 ? spec.defaultQty : 0.1;
    setQty(nextDefault);
    setQtyInputText(String(nextDefault));
    setCustomPrice('');
    setStopPriceInput('');
    setSlPrice('');
    setTpPrice('');
  }, [selectedInstrumentId, selectedSymbol, spec.defaultQty]);

  // Resize State
  const isDraggingRef = useRef(false);
  const startYRef = useRef(0);
  const startHRef = useRef(paperBottomPanelHeight);

  const isDark = appTheme !== 'light';

  // Current Price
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

  const openOrders = useMemo(() => paperOrders.filter((o) => o.status === 'OPEN'), [paperOrders]);

  const activeOptionSyncKey = useMemo(() => {
    const keys = new Set<string>();
    const collect = (
      items: Array<{
        optionDetails?: { underlyingSymbol?: string; contractSymbol?: string };
        symbol: string;
        currency?: string;
        exchange?: string;
      }>,
    ) => {
      for (const item of items) {
        if (!item.optionDetails) continue;
        const und = normalizeOptionUnderlyingKey(
          item.optionDetails.underlyingSymbol || item.optionDetails.contractSymbol || item.symbol,
        );
        if (!und) continue;
        const isInd =
          item.currency === 'INR' ||
          (item.exchange || '').toUpperCase().includes('INDIAN') ||
          isIndianOptionUnderlying(und);
        const prov = isInd ? 'NSE' : 'COINDCX';
        keys.add(`${prov}:${und}`);
      }
    };
    collect(paperPositions);
    collect(openOrders);
    return Array.from(keys).sort().join('|');
  }, [paperPositions, openOrders]);

  // Background live exchange quote sync for open option positions/orders even when OptionChain modal is closed
  useEffect(() => {
    const isTestEnv = typeof process !== 'undefined' && Boolean(process.env?.VITEST);
    if (isTestEnv || isReplayActive || !activeOptionSyncKey) return;

    const targets = activeOptionSyncKey.split('|').map((entry) => {
      const [provider, underlying] = entry.split(':');
      return { provider, underlying };
    });

    let cancelled = false;
    const syncQuotes = async () => {
      try {
        const { backendClient } = await import('../../services/backend-client');
        for (const t of targets) {
          if (cancelled || !t.underlying || !t.provider) break;
          await backendClient.fetchOptionChain({
            underlying: t.underlying,
            provider: t.provider,
          });
        }
      } catch {
        // Ignore transient network errors in background quote refresh
      }
    };

    const initialTimer = setTimeout(() => {
      void syncQuotes();
    }, 150);
    const intervalId = setInterval(() => {
      void syncQuotes();
    }, 5000);

    return () => {
      cancelled = true;
      clearTimeout(initialTimer);
      clearInterval(intervalId);
    };
  }, [activeOptionSyncKey, isReplayActive]);
  const pnlDisplayCurrency =
    paperPositions.length > 0 && paperPositions.every((p) => p.currency === 'INR')
      ? 'INR'
      : paperAccount.currency || 'USD';
  const totalUnrealizedPnl = paperPositions.reduce(
    (acc, p) =>
      acc +
      convertAmountToAccountCurrency(
        p.unrealizedPnl,
        p.currency,
        pnlDisplayCurrency,
        tickerSnapshots,
      ),
    0,
  );
  const realizedPnlSum = paperAccount.balance - paperAccount.initialBalance;

  // Formatters
  const formatCurrency = (val: number, decimals = 2, currencyCode?: string) => {
    const abs = Math.abs(val);
    const effectiveDecimals = abs > 0 && abs < 0.01 ? 4 : decimals;
    const code = currencyCode || paperAccount.currency || 'USD';
    return new Intl.NumberFormat(code === 'INR' ? 'en-IN' : 'en-US', {
      style: 'currency',
      currency: code,
      minimumFractionDigits: effectiveDecimals,
      maximumFractionDigits: effectiveDecimals,
    }).format(val);
  };

  const formatPrice = (val: number | undefined | null) => {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '--';
    return val >= 1000 ? val.toFixed(2) : val >= 1 ? val.toFixed(4) : val.toFixed(6);
  };

  // Drag resizer
  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      isDraggingRef.current = true;
      startYRef.current = e.clientY;
      startHRef.current = paperBottomPanelHeight;

      const handleMouseMove = (moveEvent: MouseEvent) => {
        if (!isDraggingRef.current) return;
        const delta = startYRef.current - moveEvent.clientY;
        const maxAllowed = Math.max(360, Math.min(760, window.innerHeight - 130));
        const nextHeight = Math.max(120, Math.min(maxAllowed, startHRef.current + delta));
        setPaperBottomPanelHeight(nextHeight);
      };

      const handleMouseUp = () => {
        isDraggingRef.current = false;
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
      };

      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
    },
    [paperBottomPanelHeight, setPaperBottomPanelHeight],
  );

  const handlePlaceOrder = (e: React.FormEvent) => {
    e.preventDefault();
    if (!Number.isFinite(qty) || qty <= 0) {
      showTimedOrderNotice('error', 'Enter a valid positive quantity.', 3500);
      return;
    }

    let targetPrice = currentPrice;
    let parsedStopPrice: number | null = null;
    if (orderType === 'LIMIT' || orderType === 'STOP' || orderType === 'STOP_LIMIT') {
      const parsed = parseFloat(customPrice);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        showTimedOrderNotice('error', `Enter a valid positive ${orderType.replace('_', ' ')} price.`, 4000);
        return;
      }
      targetPrice = parsed;
      if (orderType === 'STOP_LIMIT') {
        const sp = parseFloat(stopPriceInput);
        if (!Number.isFinite(sp) || sp <= 0) {
          showTimedOrderNotice('error', 'Enter a valid positive Stop Trigger price for Stop Limit.', 4000);
          return;
        }
        parsedStopPrice = sp;
      }
    }

    const slVal = enableSl && slPrice ? parseFloat(slPrice) : null;
    const tpVal = enableTp && tpPrice ? parseFloat(tpPrice) : null;
    const replayNowMs =
      isReplayActive && candles.length > 0 ? candles[candles.length - 1]?.openTimeMs : undefined;

    const res = placePaperOrder({
      side,
      type: orderType,
      price: orderType === 'MARKET' ? undefined : targetPrice,
      stopPrice: parsedStopPrice,
      qty,
      stopLoss: Number.isFinite(slVal) ? slVal : null,
      takeProfit: Number.isFinite(tpVal) ? tpVal : null,
      nowMs: replayNowMs,
    });
    if (res && !res.ok) {
      showTimedOrderNotice('error', res.reason || 'Order was rejected.', 4500);
      return;
    }
    if (res?.isAmo) {
      showTimedOrderNotice('info', res.message || 'AMO queued — will activate when market opens', 4500);
      setActiveTab('orders');
      return;
    }

    showTimedOrderNotice(
      'success',
      `Placed ${side} ${orderType} ${qty} ${selectedSymbol} @ ${formatPrice(targetPrice)}`,
      3500,
    );

    if (orderType === 'MARKET') {
      setActiveTab('positions');
    } else {
      setActiveTab('orders');
    }
  };

  // Theme-aware color variables (preserves exact surface contract for dark/light/midnight)
  const colors = {
    bg: 'var(--bg-panel)',
    headerBg: 'var(--bg-panel-elevated)',
    stripBg: 'var(--bg-panel)',
    border: 'var(--border-subtle)',
    borderSubtle: 'var(--border-subtle)',
    text: 'var(--text-bright)',
    textMuted: 'var(--text-muted)',
    textSecondary: 'var(--text-secondary)',
    tabActiveBg: 'var(--bg-hover)',
    tableHeaderBg: 'var(--bg-panel)',
    tableRowHover: 'var(--bg-hover)',
    inputBg: 'var(--bg-canvas)',
    inputBorder: 'var(--border-strong)',
    cardBg: 'var(--bg-panel-elevated)',
    pillBg: 'transparent',
    pillBorder: 'transparent',
    pillText: 'var(--text-secondary)',
  };

  const renderOptionStrikeCell = (
    optMeta: ReturnType<typeof extractPaperOptionDisplay>,
    currSym: string,
    target?: {
      symbol: string;
      instrumentId?: string;
      exchange?: string;
      currency?: string;
      optionDetails?: any;
      referenceLtp?: number;
    }
  ) => (
    <td style={{ padding: '7px 10px', whiteSpace: 'nowrap' }}>
      {optMeta.isOption && optMeta.strike !== null ? (
        <button
          type="button"
          data-testid="paper-strike-chart-btn"
          title={`Open ${optMeta.underlying} ${currSym}${optMeta.strike} ${optMeta.optionTag ?? ''} chart`}
          onClick={(e) => {
            e.stopPropagation();
            if (!target) return;
            void backendClient.openOptionStrikeChart(target);
          }}
          style={{
            display: 'inline-flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
            gap: '2px',
            background: 'rgba(41, 98, 255, 0.08)',
            border: '1px solid rgba(56, 189, 248, 0.25)',
            borderRadius: '5px',
            padding: '3px 7px',
            cursor: 'pointer',
            textAlign: 'left',
            transition: 'border-color 0.15s ease, background 0.15s ease',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
            <strong style={{ color: '#38bdf8', textDecoration: 'underline', textUnderlineOffset: '2px' }}>
              {currSym}{optMeta.strike.toLocaleString()}
            </strong>
            <span
              style={{
                fontSize: '10px',
                background:
                  optMeta.optionTag === 'CE'
                    ? 'rgba(34, 197, 94, 0.16)'
                    : 'rgba(242, 54, 69, 0.16)',
                color: optMeta.optionTag === 'CE' ? '#22c55e' : '#f23645',
                padding: '1px 5px',
                borderRadius: '3px',
                fontWeight: 600,
              }}
            >
              {optMeta.optionTag}
            </span>
          </span>
          {optMeta.expiryDateLabel && (
            <span style={{ fontSize: '9.5px', color: colors.textMuted }}>
              Exp: {optMeta.expiryDateLabel}
            </span>
          )}
        </button>
      ) : (
        <span style={{ color: colors.textMuted }}>--</span>
      )}
    </td>
  );

  const tradingBrokerVaultVersion = useAppStore((s) => s.tradingBrokerVaultVersion);
  const [liveBrokerSummary, setLiveBrokerSummary] = useState<TradingBrokerAccountSummary | null>(null);
  const [refreshingLiveBalance, setRefreshingLiveBalance] = useState(false);

  // TradingView-style Account Switcher Dropdown anchored to Paper Trading / Live Broker header title
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [accountMenuPos, setAccountMenuPos] = useState<{ left: number; top?: number; bottom?: number }>({ left: 16, bottom: 260 });
  const [vaultBrokerSummaries, setVaultBrokerSummaries] = useState<
    Partial<Record<'FYERS' | 'EXNESS' | 'COINDCX', TradingBrokerAccountSummary>>
  >({});
  const accountTriggerRef = useRef<HTMLButtonElement | null>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);

  const toggleAccountDropdown = useCallback(() => {
    setAccountMenuOpen((prev) => {
      const next = !prev;
      if (next && accountTriggerRef.current && typeof window !== 'undefined') {
        const rect = accountTriggerRef.current.getBoundingClientRect();
        const menuW = 264;
        const estimatedH = 268;
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - menuW - 8));
        const spaceBelow = window.innerHeight - rect.bottom;
        if (spaceBelow >= estimatedH) {
          setAccountMenuPos({ left, top: rect.bottom + 4 });
        } else {
          setAccountMenuPos({ left, bottom: Math.max(8, window.innerHeight - rect.top + 4) });
        }
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!accountMenuOpen) return;
    let active = true;
    const bridge = window.insiderview?.tradingBroker;
    if (bridge?.listAccounts) {
      void bridge
        .listAccounts()
        .then((list) => {
          if (active && list) {
            setVaultBrokerSummaries(list);
          }
        })
        .catch(() => {});
    }
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !accountTriggerRef.current?.contains(target) &&
        !accountMenuRef.current?.contains(target)
      ) {
        setAccountMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAccountMenuOpen(false);
      }
    };
    const onResize = () => setAccountMenuOpen(false);
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      active = false;
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [accountMenuOpen, tradingBrokerVaultVersion]);

  useEffect(() => {
    if (!isPaperBottomPanelOpen || (bottomTradingMode !== 'paper' && bottomTradingMode !== 'live')) {
      setAccountMenuOpen(false);
    }
  }, [isPaperBottomPanelOpen, bottomTradingMode]);

  const handleRefreshLiveBalance = useCallback(async () => {
    if (
      connectedTradingAccount !== 'FYERS' &&
      connectedTradingAccount !== 'EXNESS' &&
      connectedTradingAccount !== 'COINDCX'
    ) {
      return;
    }
    const bridge = window.insiderview?.tradingBroker;
    if (!bridge?.verifyConnection) return;
    setRefreshingLiveBalance(true);
    try {
      const res = await bridge.verifyConnection(connectedTradingAccount);
      if (res?.summary) {
        setLiveBrokerSummary(res.summary);
      }
      bumpTradingBrokerVaultVersion();
    } catch {
      // Ignore refresh failure
    } finally {
      setRefreshingLiveBalance(false);
    }
  }, [connectedTradingAccount, bumpTradingBrokerVaultVersion]);

  useEffect(() => {
    const unsub = window.insiderview?.tradingBroker?.onAuthUpdated?.((result) => {
      bumpTradingBrokerVaultVersion();
      if (result?.ok && result.broker) {
        connectTradingAccount(result.broker);
      }
    });
    return () => {
      unsub?.();
    };
  }, [bumpTradingBrokerVaultVersion, connectTradingAccount]);

  // Verify any persisted live broker selection against the real encrypted Trading Vault:
  // never display FYERS LIVE / EXNESS LIVE / COINDCX LIVE or LOCKED if no live account is actually logged in!
  useEffect(() => {
    if (
      connectedTradingAccount !== 'FYERS' &&
      connectedTradingAccount !== 'EXNESS' &&
      connectedTradingAccount !== 'COINDCX'
    ) {
      setLiveBrokerSummary(null);
      return;
    }
    const bridge = window.insiderview?.tradingBroker;
    if (!bridge?.listAccounts) return;
    let active = true;
    void bridge
      .listAccounts()
      .then((list) => {
        if (!active || !list) return;
        const summary = list[connectedTradingAccount];
        if (!summary?.connected) {
          setLiveBrokerSummary(null);
          useAppStore.setState({
            connectedTradingAccount: 'NONE',
            isLiveChartOrderArmed: false,
            ...(useAppStore.getState().bottomTradingMode === 'live'
              ? { bottomTradingMode: 'connect' as const }
              : {}),
          });
          try {
            window.localStorage.setItem('insiderview_connected_trading_account_v1', 'NONE');
          } catch {
            // Ignore storage failures
          }
        } else {
          setLiveBrokerSummary(summary);
        }
      })
      .catch(() => {
        // Ignore bridge errors in tests
      });
    return () => {
      active = false;
    };
  }, [connectedTradingAccount, tradingBrokerVaultVersion]);

  const fixedDockBar = dockInStatusBar ? null : (
    <div
      className={`bottom-trading-strip ${isPaperBottomPanelOpen ? 'open' : 'collapsed'}`}
      data-testid={isPaperBottomPanelOpen ? 'bottom-trading-strip-dock' : 'bottom-trading-strip-collapsed'}
      style={{
        height: '28px',
        width: '100%',
        minWidth: 0,
        boxSizing: 'border-box',
        background: colors.stripBg,
        borderTop: `1px solid ${colors.border}`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '10px',
        padding: '0 10px',
        userSelect: 'none',
        zIndex: 25,
        fontFamily: 'var(--font-ui)',
        fontSize: '13px',
        fontWeight: 600,
        flexShrink: 0,
        overflow: 'hidden',
      }}
    >
      {/* Left Side: TradingView-Style Clean Flat Bottom Dock Tabs */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '4px', minWidth: 0, height: '100%', flex: 1, overflowX: 'auto', scrollbarWidth: 'none' }}>
        <BottomTradingLeftTabs />
      </div>

      {/* Right Side: Connected Account Quick Switcher + Equity Teaser */}
      <BottomTradingRightControls liveBrokerSummaryOverride={liveBrokerSummary} />
    </div>
  );

  // When dock controls live in the unified StatusBar and the drawer is closed, occupy 0px height for maximum chart space
  if (dockInStatusBar && !isPaperBottomPanelOpen) {
    return null;
  }

  // Unified Bottom Dock Shell: Expanded Drawer ALWAYS opens ABOVE the permanently fixed bottom dock strip!
  return (
    <div
      className="bottom-trading-dock-shell"
      data-testid="bottom-trading-dock-shell"
      style={{
        width: '100%',
        minWidth: 0,
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        flexShrink: 0,
        position: 'relative',
        zIndex: 20,
      }}
    >
      {isPaperBottomPanelOpen && (
        <div
          className="bottom-trading-panel expanded"
          data-testid="bottom-trading-panel"
          style={{
            height: bottomTradingMode === 'connect' ? 'auto' : `${paperBottomPanelHeight}px`,
            maxHeight: bottomTradingMode === 'connect' ? '0px' : undefined,
            width: '100%',
            minWidth: 0,
            boxSizing: 'border-box',
            background: bottomTradingMode === 'connect' ? 'transparent' : colors.bg,
            borderTop: bottomTradingMode === 'connect' ? 'none' : `1px solid ${colors.border}`,
            display: 'flex',
            flexDirection: 'column',
            zIndex: 20,
            position: 'relative',
            fontSize: '12px',
            color: colors.text,
            overflow: bottomTradingMode === 'connect' ? 'visible' : 'hidden',
            userSelect: 'none',
            flexShrink: 0,
          }}
        >
          {/* A. Top Resizer Handle (disabled in auto-fit Connect Broker mode) */}
          <div
            className="bottom-panel-resizer"
            data-testid="bottom-panel-resizer"
            title={
              bottomTradingMode === 'connect'
                ? undefined
                : 'Drag up/down to resize trading panel'
            }
            onMouseDown={bottomTradingMode === 'connect' ? undefined : handleMouseDown}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              height: '5px',
              cursor: bottomTradingMode === 'connect' ? 'default' : 'ns-resize',
              pointerEvents: bottomTradingMode === 'connect' ? 'none' : 'auto',
              zIndex: 30,
              background: 'transparent',
            }}
          />

          {/* B. Dedicated Section Header Bar (for Paper Trading & Live Trading — Journal/AI/Python provide their own crisp headers) */}
          {(bottomTradingMode === 'paper' || bottomTradingMode === 'live') && (
          <div
            className="bottom-panel-header"
            data-testid="bottom-panel-header"
            style={{
              height: '30px',
              minHeight: '30px',
              width: '100%',
              minWidth: 0,
              boxSizing: 'border-box',
              background: colors.headerBg,
              borderBottom: `1px solid ${colors.border}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              padding: '0 10px',
              overflow: 'hidden',
            }}
          >
            {/* Left: Active Section Title + Account Metrics */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: 1, overflowX: 'auto', scrollbarWidth: 'none', whiteSpace: 'nowrap' }}>
              <button
                type="button"
                data-testid="bottom-panel-minimize-btn"
                title="Minimize Panel"
                onClick={() => togglePaperBottomPanel()}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  background: 'transparent',
                  border: 'none',
                  color: colors.textMuted,
                  cursor: 'pointer',
                  padding: '2px',
                }}
              >
                <ChevronDown size={15} color={colors.textMuted} />
              </button>

              <button
                ref={accountTriggerRef}
                type="button"
                data-testid="trading-account-dropdown-trigger"
                aria-haspopup="menu"
                aria-expanded={accountMenuOpen}
                title="Switch Trading Account or Browse All 13 Brokers"
                onClick={toggleAccountDropdown}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  height: '22px',
                  padding: '0 8px',
                  borderRadius: '5px',
                  border: `1px solid ${
                    accountMenuOpen
                      ? bottomTradingMode === 'live'
                        ? 'rgba(245, 158, 11, 0.65)'
                        : 'rgba(16, 185, 129, 0.65)'
                      : colors.borderSubtle
                  }`,
                  background: accountMenuOpen
                    ? bottomTradingMode === 'live'
                      ? 'rgba(245, 158, 11, 0.14)'
                      : 'rgba(16, 185, 129, 0.14)'
                    : appTheme === 'light'
                      ? 'rgba(15, 23, 42, 0.04)'
                      : 'rgba(255, 255, 255, 0.04)',
                  fontWeight: 700,
                  fontSize: '12px',
                  color: colors.text,
                  cursor: 'pointer',
                  flexShrink: 0,
                  transition: 'background-color 0.14s ease, border-color 0.14s ease',
                }}
              >
                {bottomTradingMode === 'live' ? (
                  <>
                    <Radio size={13} color="#F59E0B" />
                    <span>
                      {connectedTradingAccount === 'FYERS'
                        ? 'FYERS Live'
                        : connectedTradingAccount === 'COINDCX'
                          ? 'CoinDCX Live'
                          : connectedTradingAccount === 'EXNESS'
                            ? 'Exness Live'
                            : 'Live Trading Desk'}
                    </span>
                  </>
                ) : (
                  <>
                    <Wallet size={13} color="#10B981" />
                    <span>Paper Trading</span>
                  </>
                )}
                <ChevronDown
                  size={12}
                  color={colors.textMuted}
                  style={{
                    transform: accountMenuOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                    transition: 'transform 0.14s ease',
                  }}
                />
              </button>

              {accountMenuOpen &&
                typeof document !== 'undefined' &&
                document.body &&
                createPortal(
                  <div
                    ref={accountMenuRef}
                    role="menu"
                    data-testid="trading-account-dropdown-menu"
                    style={{
                      position: 'fixed',
                      left: `${accountMenuPos.left}px`,
                      ...(accountMenuPos.top !== undefined ? { top: `${accountMenuPos.top}px` } : {}),
                      ...(accountMenuPos.bottom !== undefined ? { bottom: `${accountMenuPos.bottom}px` } : {}),
                      width: '264px',
                      zIndex: 9999,
                      background: appTheme === 'light' ? '#FFFFFF' : '#111622',
                      border: `1px solid ${appTheme === 'light' ? '#CBD5E1' : 'rgba(148, 163, 184, 0.22)'}`,
                      borderRadius: '9px',
                      boxShadow:
                        appTheme === 'light'
                          ? '0 12px 32px rgba(15, 23, 42, 0.16)'
                          : '0 16px 40px rgba(0, 0, 0, 0.55)',
                      padding: '6px',
                      fontFamily: 'var(--font-ui)',
                      color: colors.text,
                      userSelect: 'none',
                    }}
                  >
                    <div
                      style={{
                        padding: '4px 8px 6px',
                        fontSize: '10px',
                        fontWeight: 700,
                        letterSpacing: '0.06em',
                        textTransform: 'uppercase',
                        color: colors.textMuted,
                      }}
                    >
                      Active &amp; Quick Switch
                    </div>

                    <button
                      type="button"
                      role="menuitem"
                      data-testid="account-menu-paper-btn"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        connectTradingAccount('PAPER');
                      }}
                      style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        padding: '7px 8px',
                        borderRadius: '6px',
                        border: 'none',
                        background:
                          connectedTradingAccount === 'PAPER'
                            ? appTheme === 'light'
                              ? 'rgba(16, 185, 129, 0.12)'
                              : 'rgba(16, 185, 129, 0.16)'
                            : 'transparent',
                        color: colors.text,
                        fontSize: '12px',
                        fontWeight: 600,
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '7px' }}>
                        <Wallet size={13} color="#10B981" />
                        <span>Paper Trading</span>
                      </span>
                      <span
                        style={{
                          fontSize: '10.5px',
                          fontWeight: 700,
                          color: connectedTradingAccount === 'PAPER' ? '#10B981' : colors.textMuted,
                        }}
                      >
                        {connectedTradingAccount === 'PAPER' ? 'Active ✓' : 'Switch'}
                      </span>
                    </button>

                    {(
                      [
                        { id: 'FYERS' as const, label: 'FYERS Live', sub: 'NSE · India' },
                        { id: 'COINDCX' as const, label: 'CoinDCX Live', sub: 'Crypto' },
                        { id: 'EXNESS' as const, label: 'Exness Live', sub: 'Forex · Metals' },
                      ] as const
                    ).map((item) => {
                      const isCurrent = connectedTradingAccount === item.id;
                      const isSaved = Boolean(vaultBrokerSummaries[item.id]?.connected);
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="menuitem"
                          data-testid={`account-menu-broker-${item.id.toLowerCase()}`}
                          onClick={() => {
                            setAccountMenuOpen(false);
                            if (isCurrent || isSaved) {
                              connectTradingAccount(item.id);
                            } else {
                              openTradingBrokerLoginModal(item.id);
                            }
                          }}
                          style={{
                            width: '100%',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '8px',
                            padding: '6px 8px',
                            marginTop: '2px',
                            borderRadius: '6px',
                            border: 'none',
                            background: isCurrent
                              ? appTheme === 'light'
                                ? 'rgba(245, 158, 11, 0.12)'
                                : 'rgba(245, 158, 11, 0.16)'
                              : 'transparent',
                            color: colors.text,
                            fontSize: '12px',
                            fontWeight: isCurrent ? 700 : 500,
                            cursor: 'pointer',
                            textAlign: 'left',
                          }}
                        >
                          <span style={{ display: 'inline-flex', flexDirection: 'column', gap: '1px' }}>
                            <span>{item.label}</span>
                            <span style={{ fontSize: '10px', color: colors.textMuted }}>{item.sub}</span>
                          </span>
                          <span
                            style={{
                              fontSize: '10.5px',
                              fontWeight: 600,
                              color: isCurrent ? '#F59E0B' : isSaved ? '#10B981' : colors.textMuted,
                            }}
                          >
                            {isCurrent ? 'Active ✓' : isSaved ? 'Connected' : 'Connect'}
                          </span>
                        </button>
                      );
                    })}

                    <div
                      style={{
                        height: '1px',
                        margin: '6px 2px',
                        background: colors.borderSubtle,
                      }}
                    />

                    <button
                      type="button"
                      role="menuitem"
                      data-testid="account-menu-all-brokers-btn"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        openBrokerConnectPanel();
                      }}
                      style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        padding: '8px 10px',
                        borderRadius: '6px',
                        border: 'none',
                        background: '#2962FF',
                        color: '#FFFFFF',
                        fontSize: '12px',
                        fontWeight: 700,
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <PlugZap size={13} />
                        <span>All Brokers (13)</span>
                      </span>
                      <ArrowUpRight size={13} />
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      data-testid="account-menu-disconnect-btn"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        disconnectTradingAccount();
                      }}
                      style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '7px',
                        padding: '7px 8px',
                        marginTop: '4px',
                        borderRadius: '6px',
                        border: 'none',
                        background: 'transparent',
                        color: '#FB7185',
                        fontSize: '11.5px',
                        fontWeight: 600,
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <Unplug size={12} />
                      <span>
                        Disconnect {connectedTradingAccount === 'PAPER' ? 'Paper Trading' : 'Account'}
                      </span>
                    </button>
                  </div>,
                  document.body,
                )}

              <span
                style={{
                  fontSize: '9.5px',
                  background: bottomTradingMode === 'live' ? 'rgba(245, 158, 11, 0.18)' : 'rgba(34, 197, 94, 0.15)',
                  color: bottomTradingMode === 'live' ? '#FBBF24' : '#22c55e',
                  border: `1px solid ${bottomTradingMode === 'live' ? 'rgba(245, 158, 11, 0.4)' : 'rgba(34, 197, 94, 0.3)'}`,
                  padding: '1px 6px',
                  borderRadius: '4px',
                  fontWeight: 600,
                  letterSpacing: '0.5px',
                  flexShrink: 0,
                }}
              >
                {bottomTradingMode === 'live' ? 'CONNECTED · LIVE' : 'CONNECTED · SIMULATED'}
              </span>

              {bottomTradingMode === 'live' && liveBrokerSummary && (
                <div
                  data-testid="live-header-balance-bar"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', marginLeft: 4, fontSize: '11.5px' }}
                >
                  {liveBrokerSummary.accountId && (
                    <span>
                      <span style={{ color: colors.textMuted, marginRight: 4 }}>ID:</span>
                      <strong style={{ color: colors.text }}>{liveBrokerSummary.accountId}</strong>
                    </span>
                  )}
                  <span>
                    <span style={{ color: colors.textMuted, marginRight: 4 }}>Live Balance:</span>
                    <strong style={{ color: '#34D399' }}>
                      {liveBrokerSummary.balanceSummary || 'Verified'}
                    </strong>
                  </span>
                  <button
                    type="button"
                    data-testid="live-refresh-balance-btn"
                    title="Refresh live balance from broker"
                    disabled={refreshingLiveBalance}
                    onClick={() => void handleRefreshLiveBalance()}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '3px',
                      padding: '2px 6px',
                      borderRadius: '4px',
                      border: `1px solid ${colors.borderSubtle}`,
                      background: 'transparent',
                      color: colors.textSecondary,
                      fontSize: '10.5px',
                      cursor: refreshingLiveBalance ? 'wait' : 'pointer',
                    }}
                  >
                    <RotateCcw size={10} />
                    <span>{refreshingLiveBalance ? 'Syncing...' : 'Sync Balance'}</span>
                  </button>
                </div>
              )}

          {bottomTradingMode === 'paper' && isReplayActive && (
            <span
              style={{
                fontSize: '9.5px',
                background: 'rgba(245, 158, 11, 0.2)',
                color: '#f59e0b',
                border: '1px solid rgba(245, 158, 11, 0.4)',
                padding: '1px 6px',
                borderRadius: '4px',
                fontWeight: 600,
              }}
            >
              REPLAY SYNC
            </span>
          )}

          {/* 4-Broker Isolated Paper Account Switcher: NSE | Exness | CoinDCX | Binance */}
          {bottomTradingMode === 'paper' && (
            <div
              data-testid="desktop-paper-account-switcher"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '3px',
                padding: '2px',
                borderRadius: '5px',
                background: 'rgba(148, 163, 184, 0.1)',
                border: `1px solid ${colors.borderSubtle}`,
                flexShrink: 0,
              }}
            >
              {PAPER_ACCOUNT_IDS.map((accId) => {
                const meta = PAPER_ACCOUNT_META[accId];
                const isSel = activePaperAccountId === accId;
                const cnt = posCountByAccount[accId];
                return (
                  <button
                    key={accId}
                    type="button"
                    data-testid={`desktop-paper-account-${accId}`}
                    onClick={() => switchPaperAccount(accId)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      padding: '2px 8px',
                      borderRadius: '4px',
                      border: 'none',
                      background: isSel ? '#2962ff' : 'transparent',
                      color: isSel ? '#ffffff' : colors.textSecondary,
                      fontSize: '11px',
                      fontWeight: 700,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      flexShrink: 0,
                    }}
                  >
                    <span>{meta.shortLabel}</span>
                    {cnt > 0 && (
                      <span
                        style={{
                          fontSize: '9.5px',
                          padding: '0 4px',
                          borderRadius: '999px',
                          background: isSel ? 'rgba(255,255,255,0.22)' : 'rgba(148,163,184,0.2)',
                        }}
                      >
                        {cnt}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {/* Account Key Figures (Paper Mode) */}
          {bottomTradingMode === 'paper' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', fontSize: '11.5px', marginLeft: 4, flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
            <div>
              <span style={{ color: colors.textMuted, marginRight: 4 }}>Equity:</span>
              <strong style={{ color: colors.text }}>{formatCurrency(paperAccount.equity)}</strong>
            </div>
            <div
              data-testid="paper-header-balance-clickable"
              title="Click to set virtual balance"
              onClick={() => {
                setCustomBalanceInput(String(paperAccount.balance));
                setIsBalanceModalOpen(true);
              }}
              style={{
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                padding: '1px 5px',
                borderRadius: '3px',
                background: 'rgba(41, 98, 255, 0.08)',
              }}
            >
              <span style={{ color: colors.textMuted }}>Balance:</span>
              <span style={{ color: colors.text, fontWeight: 600, textDecoration: 'underline dotted' }}>
                {formatCurrency(paperAccount.balance)}
              </span>
              <Coins size={11} color="#f59e0b" />
            </div>
            <div>
              <span style={{ color: colors.textMuted, marginRight: 4 }}>Unrealized P&L:</span>
              <strong
                data-testid="paper-stat-unrealized"
                style={{
                  color: totalUnrealizedPnl >= 0 ? '#22c55e' : '#f23645',
                }}
              >
                {totalUnrealizedPnl >= 0 ? '+' : ''}
                {formatCurrency(totalUnrealizedPnl, 2, pnlDisplayCurrency)}
              </strong>
            </div>
            <div>
              <span style={{ color: colors.textMuted, marginRight: 4 }}>Realized P&L:</span>
              <strong
                data-testid="paper-stat-realized"
                style={{
                  color: realizedPnlSum >= 0 ? '#22c55e' : '#f23645',
                }}
              >
                {realizedPnlSum >= 0 ? '+' : ''}
                {formatCurrency(realizedPnlSum)}
              </strong>
            </div>
          </div>
          )}
        </div>

        {/* Right: Account Switcher, Disconnect & Minimize */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0, whiteSpace: 'nowrap' }}>
          <button
            type="button"
            data-testid="trading-switch-broker-btn"
            title="Switch Broker or Trading Account (Paper / FYERS / Exness / CoinDCX)"
            onClick={() => openBrokerConnectPanel()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              padding: '3px 8px',
              borderRadius: '4px',
              border: `1px solid ${colors.borderSubtle}`,
              background: 'transparent',
              color: '#38BDF8',
              fontSize: '11px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <PlugZap size={11} />
            <span>Switch Account</span>
          </button>

          <button
            type="button"
            data-testid="trading-disconnect-btn"
            title="Disconnect Active Trading Account"
            onClick={() => disconnectTradingAccount()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              padding: '3px 8px',
              borderRadius: '4px',
              border: `1px solid ${colors.borderSubtle}`,
              background: 'transparent',
              color: '#FB7185',
              fontSize: '11px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Unplug size={11} />
            <span>Disconnect</span>
          </button>

          {/* Minimize Chevron */}
          <button
            type="button"
            data-testid="bottom-panel-close-btn"
            title="Minimize"
            onClick={() => togglePaperBottomPanel()}
            style={{
              background: 'transparent',
              border: 'none',
              color: colors.textMuted,
              cursor: 'pointer',
              padding: '4px',
              display: 'flex',
              alignItems: 'center',
            }}
          >
            <ChevronDown size={16} />
          </button>
        </div>
      </div>
      )}

      {bottomTradingMode === 'connect' ? (
        <PanelErrorBoundary panelName="Connect Account" resetKey="connect">
          <BrokerConnectPanel colors={colors} />
        </PanelErrorBoundary>
      ) : bottomTradingMode === 'live' ? (
        <PanelErrorBoundary panelName="Live Trading Desk" resetKey="live">
          <LiveTradingDesk
            currentPrice={currentPrice}
            selectedSymbol={selectedSymbol}
            selectedInstrumentId={activeInst?.id || selectedInstrumentId || selectedSymbol}
            currency={paperAccount.currency || 'USD'}
            colors={colors}
          />
        </PanelErrorBoundary>
      ) : bottomTradingMode === 'journal' ? (
        <PanelErrorBoundary panelName="Trading Journal" resetKey="journal">
          <TradingJournalPanel embedded />
        </PanelErrorBoundary>
      ) : bottomTradingMode === 'strategy_tester' ? (
        <PanelErrorBoundary panelName="Strategy Tester" resetKey="strategy_tester">
          <Suspense
            fallback={(
              <div
                role="status"
                style={{
                  flex: 1,
                  display: 'grid',
                  placeItems: 'center',
                  fontSize: 12,
                  color: colors.textSecondary,
                }}
              >
                Loading Strategy Tester…
              </div>
            )}
          >
            <BottomStrategyTesterPanel />
          </Suspense>
        </PanelErrorBoundary>
      ) : (
      <>
      {/* C. Subtabs & Paper Tools Bar */}
      <div
        className="bottom-panel-nav"
        data-testid="bottom-panel-nav"
        style={{
          height: '30px',
          minHeight: '30px',
          background: colors.headerBg,
          borderBottom: `1px solid ${colors.border}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          padding: '0 12px',
          overflowX: 'auto',
          scrollbarWidth: 'none',
        }}
      >
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
          {[
            { id: 'positions' as const, label: `Positions (${paperPositions.length})` },
            { id: 'orders' as const, label: `Orders (${openOrders.length})` },
            { id: 'history' as const, label: `History (${paperTradeHistory.length})` },
            { id: 'trade' as const, label: 'Order Entry' },
          ].map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`bottom-panel-tab-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                style={{
                  background: isActive ? colors.tabActiveBg : 'transparent',
                  border: 'none',
                  borderRadius: '3px',
                  color: isActive ? colors.text : colors.textSecondary,
                  fontWeight: 600,
                  padding: '4px 10px',
                  cursor: 'pointer',
                  fontSize: '11px',
                  transition: 'all 0.15s ease',
                  whiteSpace: 'nowrap',
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Right: Paper Trading Controls (plenty of horizontal space, zero header crowding) */}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexShrink: 0, whiteSpace: 'nowrap' }}>
          {(() => {
            const activeNotice = orderNotice
              ? { kind: orderNoticeKind, text: orderNotice }
              : paperOrderNotice;
            if (!activeNotice) return null;
            const noticeColor =
              activeNotice.kind === 'error'
                ? '#f23645'
                : activeNotice.kind === 'info'
                  ? '#f59e0b'
                  : '#22c55e';
            return (
              <span
                data-testid="bottom-paper-order-notice"
                onClick={() => {
                  setOrderNotice(null);
                  dismissPaperOrderNotice();
                }}
                style={{
                  marginRight: 6,
                  color: noticeColor,
                  fontSize: '11px',
                  fontWeight: 600,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  cursor: 'pointer',
                }}
              >
                <CheckCircle2 size={13} />
                {activeNotice.text}
              </span>
            );
          })()}

          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              padding: '2px 6px',
              border: `1px solid ${colors.borderSubtle}`,
              borderRadius: '4px',
              fontSize: '10.5px',
              color: colors.textSecondary,
            }}
            title="Choose which broker fee & lot-size rules apply to Paper Trading"
          >
            <span style={{ color: colors.textMuted }}>Broker Rules:</span>
            <select
              data-testid="paper-broker-profile-select"
              value={paperBrokerProfile}
              onChange={(e) => setPaperBrokerProfile(e.target.value as PaperBrokerProfile)}
              style={{
                background: 'transparent',
                border: 'none',
                color: colors.text,
                fontWeight: 700,
                fontSize: '10.5px',
                cursor: 'pointer',
                outline: 'none',
              }}
            >
              <option value="AUTO" style={{ background: colors.bg }}>Auto (Exchange)</option>
              <option value="FYERS" style={{ background: colors.bg }}>FYERS (₹20 + STT/GST)</option>
              <option value="COINDCX" style={{ background: colors.bg }}>CoinDCX (Fee + 18% GST)</option>
              <option value="EXNESS" style={{ background: colors.bg }}>Exness (Lots + Raw Comm)</option>
            </select>
          </label>

          <button
            type="button"
            data-testid="paper-set-balance-btn"
            title="Set custom virtual trading balance / capital"
            onClick={() => {
              setCustomBalanceInput(String(paperAccount.balance));
              setIsBalanceModalOpen(true);
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              padding: '2px 7px',
              background: 'transparent',
              border: `1px solid ${colors.borderSubtle}`,
              color: colors.textSecondary,
              borderRadius: '4px',
              cursor: 'pointer',
              fontSize: '10.5px',
            }}
          >
            <Coins size={11} color="#f59e0b" />
            <span>Set Capital</span>
          </button>

          <button
            type="button"
            data-testid="paper-toggle-chart-widget-btn"
            title={isPaperBuySellWidgetOpen ? 'Hide Instant Buy/Sell Buttons on Chart' : 'Show Instant Buy/Sell Buttons on Chart'}
            onClick={() => togglePaperBuySellWidget()}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              padding: '2px 7px',
              background: isPaperBuySellWidgetOpen ? 'rgba(41, 98, 255, 0.15)' : 'transparent',
              border: `1px solid ${isPaperBuySellWidgetOpen ? '#2962ff' : colors.borderSubtle}`,
              color: isPaperBuySellWidgetOpen ? '#2962ff' : colors.textSecondary,
              borderRadius: '4px',
              cursor: 'pointer',
              fontSize: '10.5px',
            }}
          >
            <SlidersHorizontal size={11} />
            <span>Chart Buttons</span>
          </button>

          <button
            type="button"
            data-testid="paper-toggle-historical-levels-btn"
            aria-pressed={isHistoricalTradeLevelsVisible}
            title={
              isHistoricalTradeLevelsVisible
                ? 'Hide Historical Traded Levels & Execution Markers on Chart'
                : 'Show Historical Traded Levels & Execution Markers on Chart'
            }
            onClick={() => toggleHistoricalTradeLevels()}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              padding: '2px 7px',
              background: isHistoricalTradeLevelsVisible ? 'rgba(41, 98, 255, 0.15)' : 'transparent',
              border: `1px solid ${isHistoricalTradeLevelsVisible ? '#2962ff' : colors.borderSubtle}`,
              color: isHistoricalTradeLevelsVisible ? '#2962ff' : colors.textSecondary,
              borderRadius: '4px',
              cursor: 'pointer',
              fontSize: '10.5px',
              fontWeight: isHistoricalTradeLevelsVisible ? 600 : 500,
            }}
          >
            <Clock size={11} />
            <span>Historical Levels: {isHistoricalTradeLevelsVisible ? 'ON' : 'OFF'}</span>
          </button>

          {!confirmReset ? (
            <button
              type="button"
              data-testid="paper-reset-btn"
              title={`Reset Account to ${PAPER_ACCOUNT_META[activePaperAccountId].currency === 'INR' ? '₹5,00,000' : '$100,000'}`}
              onClick={() => setConfirmReset(true)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                padding: '2px 7px',
                background: 'transparent',
                border: `1px solid ${colors.borderSubtle}`,
                color: colors.textSecondary,
                borderRadius: '4px',
                cursor: 'pointer',
                fontSize: '10.5px',
              }}
            >
              <RotateCcw size={11} />
              <span>Reset</span>
            </button>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <button
                type="button"
                data-testid="paper-confirm-reset-btn"
                onClick={() => {
                  resetPaperAccount(
                    getPaperAccountDefaultBalance(activePaperAccountId),
                    activePaperAccountId,
                  );
                  setConfirmReset(false);
                }}
                style={{
                  padding: '2px 8px',
                  background: '#f23645',
                  border: 'none',
                  color: '#ffffff',
                  borderRadius: '3px',
                  cursor: 'pointer',
                  fontSize: '10.5px',
                  fontWeight: 600,
                }}
              >
                Confirm Reset
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                style={{
                  padding: '2px 6px',
                  background: 'transparent',
                  border: `1px solid ${colors.borderSubtle}`,
                  color: colors.textMuted,
                  borderRadius: '3px',
                  cursor: 'pointer',
                  fontSize: '10.5px',
                }}
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      {/* D. Main Content Area */}
      <div
        className="bottom-panel-content"
        data-testid="bottom-panel-content"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          overflowX: 'auto',
        }}
      >
        {/* TAB 1: POSITIONS */}
        {activeTab === 'positions' && (
          <div data-testid="bottom-tab-positions" style={{ minWidth: '750px', height: '100%' }}>
            {paperPositions.length === 0 ? (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  height: '100%',
                  color: colors.textMuted,
                  gap: 8,
                  padding: 24,
                }}
              >
                <Layers size={24} strokeWidth={1.5} />
                <span>No open paper trading positions</span>
                <button
                  type="button"
                  onClick={() => setActiveTab('trade')}
                  style={{
                    background: '#2962ff',
                    border: 'none',
                    borderRadius: '4px',
                    color: '#ffffff',
                    padding: '4px 12px',
                    fontSize: '11px',
                    cursor: 'pointer',
                    fontWeight: 600,
                  }}
                >
                  Open a Position
                </button>
              </div>
            ) : (
              <table
                style={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  textAlign: 'left',
                  fontSize: '11.5px',
                }}
              >
                <thead>
                  <tr
                    style={{
                      background: colors.tableHeaderBg,
                      borderBottom: `1px solid ${colors.border}`,
                      color: colors.textSecondary,
                      fontSize: '11px',
                    }}
                  >
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Symbol</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Strike / Expiry</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Date &amp; Time</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Side</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Qty</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Entry Price</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Current Price</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Unrealized P&amp;L</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Fees / Decay</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Take Profit</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Stop Loss</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600, textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {paperPositions.map((pos) => {
                    const isLong = pos.side === 'BUY';
                    const isProfitable = pos.unrealizedPnl >= 0;
                    const currSym = pos.currency === 'INR' ? '₹' : '$';
                    const optMeta = extractPaperOptionDisplay(pos.symbol, pos.optionDetails);
                    return (
                      <tr
                        key={pos.id}
                        data-testid={`bottom-position-row-${pos.id}`}
                        style={{
                          borderBottom: `1px solid ${colors.border}`,
                          transition: 'background 0.15s ease',
                        }}
                      >
                        <td style={{ padding: '7px 10px', fontWeight: 600, whiteSpace: 'nowrap' }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                            {optMeta.isOption ? optMeta.underlying : pos.symbol}
                            {pos.exchange && (
                              <span
                                style={{
                                  fontSize: '9px',
                                  background: 'rgba(41, 98, 255, 0.15)',
                                  color: '#2962ff',
                                  padding: '1px 4px',
                                  borderRadius: '3px',
                                  fontWeight: 600,
                                }}
                              >
                                {pos.exchange.replace(/_MARKET|_SPOT|_FUTURES|_OPTIONS/, '')}
                              </span>
                            )}
                            {pos.isReplay && (
                              <span
                                style={{
                                  fontSize: '9px',
                                  background: 'rgba(124, 58, 237, 0.2)',
                                  color: '#a78bfa',
                                  border: '1px solid rgba(124, 58, 237, 0.4)',
                                  padding: '1px 4px',
                                  borderRadius: '3px',
                                  fontWeight: 600,
                                }}
                              >
                                REPLAY
                              </span>
                            )}
                          </span>
                        </td>
                        {renderOptionStrikeCell(optMeta, currSym, {
                          symbol: pos.symbol,
                          instrumentId: pos.instrumentId,
                          exchange: pos.exchange,
                          currency: pos.currency,
                          optionDetails: pos.optionDetails,
                          referenceLtp: pos.currentPrice,
                        })}
                        <td style={{ padding: '7px 10px', fontSize: '10.5px', color: colors.textSecondary, whiteSpace: 'nowrap' }}>
                          {formatPaperTradeDateTime(pos.entryTimeMs)}
                        </td>
                        <td style={{ padding: '7px 12px' }}>
                          <span
                            style={{
                              background: isLong ? 'rgba(41, 98, 255, 0.15)' : 'rgba(242, 54, 69, 0.15)',
                              color: isLong ? '#2962ff' : '#f23645',
                              padding: '2px 6px',
                              borderRadius: '3px',
                              fontWeight: 600,
                              fontSize: '10.5px',
                            }}
                          >
                            {pos.side}
                          </span>
                        </td>
                        <td style={{ padding: '7px 12px' }}>{pos.qty}</td>
                        <td style={{ padding: '7px 12px' }}>{currSym}{formatPrice(pos.entryPrice)}</td>
                        <td style={{ padding: '7px 12px' }}>{currSym}{formatPrice(pos.currentPrice)}</td>
                        <td
                          style={{
                            padding: '7px 12px',
                            fontWeight: 600,
                            color: isProfitable ? '#22c55e' : '#f23645',
                          }}
                        >
                          {formatPnlAmount(pos.unrealizedPnl, currSym)} ({formatPnlPercent(pos.unrealizedPnlPercent)})
                        </td>
                        <td style={{ padding: '7px 12px', fontSize: '10.5px', color: colors.textSecondary }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                            {typeof pos.theta === 'number' && Number.isFinite(pos.theta) && (
                              <span
                                style={{
                                  color: pos.side === 'SELL' ? '#22c55e' : '#f59e0b',
                                  fontWeight: 600,
                                }}
                                title={pos.side === 'SELL' ? 'Daily Theta Decay Gain (Short Option)' : 'Daily Theta Time Decay (Long Option)'}
                              >
                                Θ: {pos.side === 'SELL' ? '+' : '-'}{currSym}{Math.abs(pos.theta).toFixed(2)}/d
                              </span>
                            )}
                            {typeof pos.feesPaid === 'number' && Number.isFinite(pos.feesPaid) && pos.feesPaid > 0 && (
                              <span style={{ fontSize: '10px', opacity: 0.85 }} title="Indian Broker Brokerage + STT + Exchange Txn + GST">
                                Fee: {currSym}{pos.feesPaid.toFixed(2)}
                              </span>
                            )}
                            {pos.theta === undefined && !pos.feesPaid && '--'}
                          </div>
                        </td>
                        <td style={{ padding: '7px 12px', color: colors.textSecondary }}>
                          {pos.takeProfit ? `${currSym}${formatPrice(pos.takeProfit)}` : '--'}
                        </td>
                        <td style={{ padding: '7px 12px', color: colors.textSecondary }}>
                          {pos.stopLoss ? `${currSym}${formatPrice(pos.stopLoss)}` : '--'}
                        </td>
                        <td style={{ padding: '7px 12px', textAlign: 'right' }}>
                          <button
                            type="button"
                            data-testid={`bottom-close-pos-btn-${pos.id}`}
                            title="Close Order"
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
                              padding: '2px 8px',
                              borderRadius: '3px',
                              cursor: 'pointer',
                              fontWeight: 600,
                              fontSize: '10.5px',
                            }}
                          >
                            Close Order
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

        {/* TAB 2: ORDERS */}
        {activeTab === 'orders' && (
          <div data-testid="bottom-tab-orders" style={{ minWidth: '700px', height: '100%' }}>
            {openOrders.length === 0 ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  height: '100%',
                  color: colors.textMuted,
                  gap: 8,
                  padding: 24,
                }}
              >
                <Clock size={20} strokeWidth={1.5} />
                <span>No active working orders</span>
              </div>
            ) : (
              <table
                style={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  textAlign: 'left',
                  fontSize: '11.5px',
                }}
              >
                <thead>
                  <tr
                    style={{
                      background: colors.tableHeaderBg,
                      borderBottom: `1px solid ${colors.border}`,
                      color: colors.textSecondary,
                      fontSize: '11px',
                    }}
                  >
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Order ID</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Symbol</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Strike / Expiry</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Date &amp; Time</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Type</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Side</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Price</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Qty</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Status</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600, textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {openOrders.map((ord) => {
                    const ordCurrSym = ord.currency === 'INR' ? '₹' : '$';
                    const optMeta = extractPaperOptionDisplay(ord.symbol, ord.optionDetails);
                    return (
                    <tr
                      key={ord.id}
                      data-testid={`bottom-order-row-${ord.id}`}
                      style={{ borderBottom: `1px solid ${colors.border}` }}
                    >
                      <td style={{ padding: '7px 10px', color: colors.textSecondary }}>{ord.id.slice(0, 8)}</td>
                      <td style={{ padding: '7px 10px', fontWeight: 600, whiteSpace: 'nowrap' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                          {optMeta.isOption ? optMeta.underlying : ord.symbol}
                          {ord.isReplay && (
                            <span
                              style={{
                                fontSize: '9px',
                                background: 'rgba(124, 58, 237, 0.2)',
                                color: '#a78bfa',
                                border: '1px solid rgba(124, 58, 237, 0.4)',
                                padding: '1px 4px',
                                borderRadius: '3px',
                                fontWeight: 600,
                              }}
                            >
                              REPLAY
                            </span>
                          )}
                        </span>
                      </td>
                      {renderOptionStrikeCell(optMeta, ordCurrSym, {
                        symbol: ord.symbol,
                        instrumentId: ord.instrumentId,
                        exchange: ord.exchange,
                        currency: ord.currency,
                        optionDetails: ord.optionDetails,
                        referenceLtp: ord.price,
                      })}
                      <td style={{ padding: '7px 10px', fontSize: '10.5px', color: colors.textSecondary, whiteSpace: 'nowrap' }}>
                        {formatPaperTradeDateTime(ord.createdAtMs)}
                      </td>
                      <td style={{ padding: '7px 12px' }}>{ord.type}</td>
                      <td style={{ padding: '7px 12px' }}>
                        <span
                          style={{
                            color: ord.side === 'BUY' ? '#2962ff' : '#f23645',
                            fontWeight: 600,
                          }}
                        >
                          {ord.side}
                        </span>
                      </td>
                      <td style={{ padding: '7px 12px' }}>{ordCurrSym}{formatPrice(ord.price)}</td>
                      <td style={{ padding: '7px 12px' }}>{ord.qty}</td>
                      <td style={{ padding: '7px 12px' }}>
                        <span
                          style={{
                            background: 'rgba(234, 179, 8, 0.15)',
                            color: '#eab308',
                            padding: '1px 5px',
                            borderRadius: '3px',
                            fontSize: '10px',
                            fontWeight: 600,
                          }}
                        >
                          {ord.status}
                        </span>
                        {ord.isAmo && (
                          <span
                            data-testid={`bottom-order-amo-badge-${ord.id}`}
                            title="After Market Order — queued until market opens"
                            style={{
                              marginLeft: 5,
                              background: 'rgba(245, 158, 11, 0.18)',
                              color: '#f59e0b',
                              border: '1px solid rgba(245, 158, 11, 0.4)',
                              padding: '1px 5px',
                              borderRadius: '3px',
                              fontSize: '9.5px',
                              fontWeight: 700,
                            }}
                          >
                            AMO
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '7px 12px', textAlign: 'right' }}>
                        <button
                          type="button"
                          data-testid={`bottom-cancel-order-btn-${ord.id}`}
                          onClick={() => cancelPaperOrder(ord.id)}
                          style={{
                            background: 'transparent',
                            border: `1px solid ${colors.borderSubtle}`,
                            color: colors.textSecondary,
                            padding: '2px 8px',
                            borderRadius: '3px',
                            cursor: 'pointer',
                            fontSize: '10.5px',
                          }}
                        >
                          Cancel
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

        {/* TAB 3: TRADE HISTORY */}
        {activeTab === 'history' && (
          <div data-testid="bottom-tab-history" style={{ minWidth: '700px', height: '100%' }}>
            {paperTradeHistory.length === 0 ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  height: '100%',
                  color: colors.textMuted,
                  gap: 8,
                  padding: 24,
                }}
              >
                <span>No trade history yet</span>
              </div>
            ) : (
              <table
                style={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  textAlign: 'left',
                  fontSize: '11.5px',
                }}
              >
                <thead>
                  <tr
                    style={{
                      background: colors.tableHeaderBg,
                      borderBottom: `1px solid ${colors.border}`,
                      color: colors.textSecondary,
                      fontSize: '11px',
                    }}
                  >
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Date &amp; Time</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Symbol</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Strike / Expiry</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Side</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Entry Price</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Exit Price</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Qty</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Realized P&amp;L</th>
                    <th style={{ padding: '6px 10px', fontWeight: 600 }}>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {paperTradeHistory.map((tr) => {
                    const trCurrSym = tr.currency === 'INR' ? '₹' : '$';
                    const optMeta = extractPaperOptionDisplay(tr.symbol, tr.optionDetails);
                    return (
                    <tr
                      key={tr.id}
                      data-testid={`bottom-history-row-${tr.id}`}
                      style={{ borderBottom: `1px solid ${colors.border}` }}
                    >
                      <td style={{ padding: '7px 10px', color: colors.textSecondary, fontSize: '10.5px', whiteSpace: 'nowrap' }}>
                        {formatPaperTradeDateTime(tr.exitTimeMs)}
                      </td>
                      <td style={{ padding: '7px 10px', fontWeight: 600, whiteSpace: 'nowrap' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                          {optMeta.isOption ? optMeta.underlying : tr.symbol}
                          {tr.isReplay && (
                            <span
                              style={{
                                fontSize: '9px',
                                background: 'rgba(124, 58, 237, 0.2)',
                                color: '#a78bfa',
                                border: '1px solid rgba(124, 58, 237, 0.4)',
                                padding: '1px 4px',
                                borderRadius: '3px',
                                fontWeight: 600,
                              }}
                            >
                              REPLAY
                            </span>
                          )}
                        </span>
                      </td>
                      {renderOptionStrikeCell(optMeta, trCurrSym, {
                        symbol: tr.symbol,
                        instrumentId: tr.instrumentId,
                        exchange: tr.exchange,
                        currency: tr.currency,
                        optionDetails: tr.optionDetails,
                        referenceLtp: tr.exitPrice,
                      })}
                      <td style={{ padding: '7px 12px' }}>
                        <span
                          style={{
                            color: tr.side === 'BUY' ? '#2962ff' : '#f23645',
                            fontWeight: 600,
                          }}
                        >
                          {tr.side}
                        </span>
                      </td>
                      <td style={{ padding: '7px 12px' }}>{trCurrSym}{formatPrice(tr.entryPrice)}</td>
                      <td style={{ padding: '7px 12px' }}>{trCurrSym}{formatPrice(tr.exitPrice)}</td>
                      <td style={{ padding: '7px 12px' }}>{tr.qty}</td>
                      <td
                        style={{
                          padding: '7px 12px',
                          fontWeight: 600,
                          color: tr.realizedPnl >= 0 ? '#22c55e' : '#f23645',
                        }}
                      >
                        {(Number.isFinite(tr.realizedPnl) ? tr.realizedPnl : 0) >= 0 ? '+' : ''}{trCurrSym}{(Number.isFinite(tr.realizedPnl) ? tr.realizedPnl : 0).toFixed(2)} ({(Number.isFinite(tr.realizedPnlPercent) ? tr.realizedPnlPercent : 0).toFixed(2)}%)
                      </td>
                      <td style={{ padding: '7px 12px' }}>
                        <span
                          style={{
                            color: '#22c55e',
                            background: 'rgba(34, 197, 94, 0.1)',
                            padding: '1px 5px',
                            borderRadius: '3px',
                            fontSize: '10px',
                            fontWeight: 600,
                          }}
                        >
                          {tr.reason}
                        </span>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* TAB 4: ORDER ENTRY FORM */}
        {activeTab === 'trade' && (
          <div data-testid="bottom-tab-trade" style={{ padding: '12px 16px' }}>
            <form onSubmit={handlePlaceOrder} style={{ display: 'flex', flexWrap: 'wrap', gap: '16px', alignItems: 'flex-start' }}>
              {/* Column 1: Side and Type */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', minWidth: '160px' }}>
                <div style={{ display: 'flex', gap: '4px' }}>
                  <button
                    type="button"
                    data-testid="bottom-form-side-buy"
                    onClick={() => setSide('BUY')}
                    style={{
                      flex: 1,
                      padding: '6px',
                      background: side === 'BUY' ? '#2962ff' : colors.cardBg,
                      border: `1px solid ${side === 'BUY' ? '#2962ff' : colors.borderSubtle}`,
                      borderRadius: '4px',
                      color: side === 'BUY' ? '#ffffff' : colors.text,
                      cursor: 'pointer',
                      fontWeight: 600,
                      fontSize: '11px',
                    }}
                  >
                    BUY / LONG
                  </button>
                  <button
                    type="button"
                    data-testid="bottom-form-side-sell"
                    onClick={() => setSide('SELL')}
                    style={{
                      flex: 1,
                      padding: '6px',
                      background: side === 'SELL' ? '#f23645' : colors.cardBg,
                      border: `1px solid ${side === 'SELL' ? '#f23645' : colors.borderSubtle}`,
                      borderRadius: '4px',
                      color: side === 'SELL' ? '#ffffff' : colors.text,
                      cursor: 'pointer',
                      fontWeight: 600,
                      fontSize: '11px',
                    }}
                  >
                    SELL / SHORT
                  </button>
                </div>

                <div style={{ display: 'flex', gap: '4px' }}>
                  {(['MARKET', 'LIMIT', 'STOP', 'STOP_LIMIT'] as PaperOrderType[]).map((t) => (
                    <button
                      key={t}
                      type="button"
                      data-testid={`bottom-form-type-${t.toLowerCase()}`}
                      onClick={() => setOrderType(t)}
                      style={{
                        flex: 1,
                        padding: '4px',
                        background: orderType === t ? (isDark ? '#2a2e39' : '#e0e3eb') : 'transparent',
                        border: `1px solid ${colors.borderSubtle}`,
                        borderRadius: '3px',
                        color: colors.text,
                        cursor: 'pointer',
                        fontSize: '10px',
                        fontWeight: 600,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {t === 'STOP_LIMIT' ? 'STOP LIMIT' : t}
                    </button>
                  ))}
                </div>
              </div>

              {/* Column 2: Quantity & Quick presets */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', minWidth: '180px' }}>
                <label style={{ fontSize: '11px', color: colors.textSecondary }}>Quantity ({selectedSymbol}):</label>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <input
                    type="text"
                    inputMode="decimal"
                    data-testid="bottom-form-qty-input"
                    value={qtyInputText}
                    onChange={(e) => {
                      const raw = e.target.value.replace(/[^0-9.]/g, '');
                      if ((raw.match(/\./g) || []).length > 1) return;
                      setQtyInputText(raw);
                      const parsed = parseFloat(raw);
                      if (Number.isFinite(parsed) && parsed > 0) {
                        setQty(parsed);
                      }
                    }}
                    onBlur={() => {
                      const parsed = parseFloat(qtyInputText);
                      const valid = Number.isFinite(parsed) && parsed > 0 ? parsed : 0.1;
                      setQty(valid);
                      setQtyInputText(String(valid));
                    }}
                    style={{
                      width: '100px',
                      padding: '4px 8px',
                      background: colors.inputBg,
                      border: `1px solid ${colors.inputBorder}`,
                      borderRadius: '4px',
                      color: colors.text,
                      fontSize: '12px',
                    }}
                  />
                  <div style={{ display: 'flex', gap: '3px' }}>
                    {(spec.lotPresets.length > 0 ? spec.lotPresets.slice(0, 5) : [0.01, 0.1, 0.5, 1, 5]).map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => {
                          setQty(amt);
                          setQtyInputText(String(amt));
                        }}
                        style={{
                          padding: '3px 6px',
                          background: qty === amt ? '#2962ff' : colors.cardBg,
                          border: `1px solid ${colors.borderSubtle}`,
                          borderRadius: '3px',
                          color: qty === amt ? '#ffffff' : colors.textSecondary,
                          fontSize: '10px',
                          cursor: 'pointer',
                        }}
                      >
                        {amt}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Column 3: Limit / Stop Price (if not market) */}
              {orderType !== 'MARKET' && (
                <div style={{ display: 'flex', gap: '10px' }}>
                  {orderType === 'STOP_LIMIT' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', minWidth: '125px' }}>
                      <label style={{ fontSize: '11px', color: colors.textSecondary }}>Stop Trigger:</label>
                      <input
                        type="number"
                        step="any"
                        data-testid="bottom-form-stop-price-input"
                        placeholder={String(currentPrice)}
                        value={stopPriceInput}
                        onChange={(e) => setStopPriceInput(e.target.value)}
                        style={{
                          width: '120px',
                          padding: '4px 8px',
                          background: colors.inputBg,
                          border: `1px solid ${colors.inputBorder}`,
                          borderRadius: '4px',
                          color: colors.text,
                          fontSize: '12px',
                        }}
                      />
                    </div>
                  )}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', minWidth: '125px' }}>
                    <label style={{ fontSize: '11px', color: colors.textSecondary }}>
                      {orderType === 'STOP_LIMIT' ? 'Limit Price:' : `${orderType} Price:`}
                    </label>
                    <input
                      type="number"
                      step="any"
                      data-testid="bottom-form-price-input"
                      placeholder={String(currentPrice)}
                      value={customPrice}
                      onChange={(e) => setCustomPrice(e.target.value)}
                      style={{
                        width: '120px',
                        padding: '4px 8px',
                        background: colors.inputBg,
                        border: `1px solid ${colors.inputBorder}`,
                        borderRadius: '4px',
                        color: colors.text,
                        fontSize: '12px',
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Column 4: SL and TP */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <input
                    type="checkbox"
                    id="bottom-enable-tp"
                    checked={enableTp}
                    onChange={(e) => setEnableTp(e.target.checked)}
                  />
                  <label htmlFor="bottom-enable-tp" style={{ fontSize: '11px', color: '#22c55e' }}>Take Profit</label>
                  {enableTp && (
                    <input
                      type="number"
                      step="any"
                      data-testid="bottom-form-tp-input"
                      placeholder="TP Price"
                      value={tpPrice}
                      onChange={(e) => setTpPrice(e.target.value)}
                      style={{
                        width: '90px',
                        padding: '2px 6px',
                        background: colors.inputBg,
                        border: `1px solid ${colors.inputBorder}`,
                        borderRadius: '3px',
                        color: colors.text,
                        fontSize: '11px',
                      }}
                    />
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <input
                    type="checkbox"
                    id="bottom-enable-sl"
                    checked={enableSl}
                    onChange={(e) => setEnableSl(e.target.checked)}
                  />
                  <label htmlFor="bottom-enable-sl" style={{ fontSize: '11px', color: '#f23645' }}>Stop Loss</label>
                  {enableSl && (
                    <input
                      type="number"
                      step="any"
                      data-testid="bottom-form-sl-input"
                      placeholder="SL Price"
                      value={slPrice}
                      onChange={(e) => setSlPrice(e.target.value)}
                      style={{
                        width: '90px',
                        padding: '2px 6px',
                        background: colors.inputBg,
                        border: `1px solid ${colors.inputBorder}`,
                        borderRadius: '3px',
                        color: colors.text,
                        fontSize: '11px',
                      }}
                    />
                  )}
                </div>
              </div>

              {/* Column 5: Submit Button */}
              <div style={{ display: 'flex', alignItems: 'flex-end', alignSelf: 'stretch' }}>
                <button
                  type="submit"
                  data-testid="bottom-form-submit-btn"
                  style={{
                    padding: '8px 18px',
                    background: side === 'BUY' ? '#2962ff' : '#f23645',
                    border: 'none',
                    borderRadius: '4px',
                    color: '#ffffff',
                    fontWeight: 600,
                    fontSize: '12px',
                    cursor: 'pointer',
                    boxShadow: '0 2px 6px rgba(0,0,0,0.2)',
                  }}
                >
                  Place {side} ({orderType})
                </button>
              </div>
            </form>
          </div>
        )}
      </div>

      {/* E. Set Virtual Capital Modal */}
      {isBalanceModalOpen && (
        <div
          className="paper-balance-modal-backdrop"
          data-testid="paper-balance-modal"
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
            className="paper-balance-modal-card"
            data-testid="paper-balance-modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '380px',
              background: isDark ? '#1e222d' : '#ffffff',
              border: `1px solid ${colors.border}`,
              borderRadius: '8px',
              padding: '18px 20px',
              boxShadow: isDark ? '0 8px 32px rgba(0,0,0,0.6)' : '0 8px 30px rgba(0,0,0,0.15)',
              color: colors.text,
              fontSize: '12px',
            }}
          >
            {/* Modal Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Coins size={18} color="#f59e0b" />
                <strong style={{ fontSize: '13.5px' }}>Set Virtual Capital / Balance</strong>
              </div>
              <button
                type="button"
                data-testid="paper-balance-modal-close"
                onClick={() => setIsBalanceModalOpen(false)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: colors.textMuted,
                  cursor: 'pointer',
                  padding: 2,
                  display: 'flex',
                  alignItems: 'center',
                }}
              >
                <X size={16} />
              </button>
            </div>

            <p style={{ fontSize: '11.5px', color: colors.textSecondary, margin: '0 0 14px 0', lineHeight: 1.4 }}>
              Set your simulated account balance to match your desired trading size. You can update the balance or reset fresh.
            </p>

            {/* Quick Presets */}
            <div style={{ marginBottom: 14 }}>
              <span style={{ display: 'block', fontSize: '11px', color: colors.textSecondary, marginBottom: 6 }}>
                Quick Presets:
              </span>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
                {[1000, 5000, 10000, 25000, 50000, 100000, 250000, 1000000].map((amt) => {
                  const isSelected = parseFloat(customBalanceInput) === amt;
                  const acctCurrSym = paperAccount.currency === 'INR' ? '₹' : '$';
                  return (
                    <button
                      key={amt}
                      type="button"
                      data-testid={`paper-preset-bal-${amt}`}
                      onClick={() => setCustomBalanceInput(String(amt))}
                      style={{
                        padding: '6px 4px',
                        background: isSelected ? 'rgba(41, 98, 255, 0.15)' : colors.cardBg,
                        border: `1px solid ${isSelected ? '#2962ff' : colors.borderSubtle}`,
                        borderRadius: '4px',
                        color: isSelected ? '#2962ff' : colors.text,
                        fontWeight: 600,
                        fontSize: '11px',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease',
                      }}
                    >
                      {acctCurrSym}{amt >= 1000000 ? `${amt / 1000000}M` : `${amt / 1000}K`}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Custom Input */}
            <div style={{ marginBottom: 18 }}>
              <label style={{ display: 'block', fontSize: '11px', color: colors.textSecondary, marginBottom: 5 }}>
                Custom Amount ({paperAccount.currency === 'INR' ? '₹ INR' : '$ USD'}):
              </label>
              <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                <span
                  style={{
                    position: 'absolute',
                    left: 10,
                    color: colors.textMuted,
                    fontWeight: 600,
                    fontSize: '13px',
                  }}
                >
                  {paperAccount.currency === 'INR' ? '₹' : '$'}
                </span>
                <input
                  type="number"
                  step="any"
                  min="1"
                  max="100000000"
                  data-testid="paper-custom-balance-input"
                  value={customBalanceInput}
                  onChange={(e) => setCustomBalanceInput(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px 10px 8px 24px',
                    background: colors.inputBg,
                    border: `1px solid ${colors.inputBorder}`,
                    borderRadius: '5px',
                    color: colors.text,
                    fontSize: '13.5px',
                    fontWeight: 600,
                  }}
                />
              </div>
            </div>

            {/* Action Buttons */}
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                data-testid="paper-apply-balance-btn"
                title="Update virtual balance"
                onClick={() => {
                  const val = parseFloat(customBalanceInput);
                  if (Number.isFinite(val) && val > 0) {
                    setPaperAccountBalance(val);
                  }
                  setIsBalanceModalOpen(false);
                }}
                style={{
                  flex: 1,
                  padding: '9px',
                  background: '#2962ff',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: '4px',
                  fontWeight: 600,
                  fontSize: '11.5px',
                  cursor: 'pointer',
                  boxShadow: '0 2px 6px rgba(41, 98, 255, 0.3)',
                }}
              >
                Set Balance
              </button>

              <button
                type="button"
                data-testid="paper-reset-with-balance-btn"
                title="Reset account completely with this new initial balance"
                onClick={() => {
                  const val = parseFloat(customBalanceInput);
                  if (Number.isFinite(val) && val > 0) {
                    resetPaperAccount(val);
                  }
                  setIsBalanceModalOpen(false);
                }}
                style={{
                  flex: 1,
                  padding: '9px',
                  background: 'transparent',
                  border: `1px solid ${colors.borderSubtle}`,
                  color: colors.textSecondary,
                  borderRadius: '4px',
                  fontWeight: 600,
                  fontSize: '11.5px',
                  cursor: 'pointer',
                }}
              >
                Reset Fresh
              </button>
            </div>
          </div>
        </div>
      )}
      </>
      )}
        </div>
      )}

      {fixedDockBar}
      <PanelErrorBoundary panelName="Trading Broker Login" variant="modal">
        <TradingBrokerLoginModal />
      </PanelErrorBoundary>
    </div>
  );
};
