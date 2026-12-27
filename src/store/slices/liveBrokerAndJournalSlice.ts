import {
  ATM_PRESETS,
  createInitialRiskManagerState,
  evaluateRiskManager,
  getUtcTradingDayKey,
  sanitizeAtmConfig,
  sanitizeRiskManagerConfig,
  type RiskManagerState,
} from '../../utils/smartDomAtm';
import {
  findBestTickerSnapshot,
  isCandleMatchingChart,
  resolveActiveInstrument,
} from '../../utils/live-price';
import { mapDesktopLiveIdToUnified } from '../../services/trading/brokerCatalog';
import {
  getBrokerSpecification,
  convertAmountToAccountCurrency,
  calculateOrderFees,
} from '../../services/trading/ExchangeSpecEngine';
import type {
  BottomTradingMode,
  ConnectedTradingAccount,
  JournalTradeEntry,
  LiveOrderRecord,
  PaperAccount,
  PaperOrderSide,
  PaperTradeRecord,
  OrderflowMarkersSettings,
  CompareOverlayConfig,
  TelegramAlertConfig,
} from '../../types/market';
import {
  sanitizeOrderflowMarkersSettings,
  upsertChartIcebergMarker,
  upsertChartSweepMarker,
} from '../../utils/orderflowChartMarkers';
import type { AppState, StoreSet, StoreGet } from '../types';
import {
  tryWriteLocalStorageJson,
  capPaperOrders,
  persistJournalEntriesSafely,
  capPaperTradeHistory,
  resolveDesktopPaperAccountId,
  persistPaperTrading,
  PAPER_BUYSELL_WIDGET_STORAGE_KEY,
  PAPER_HISTORICAL_LEVELS_STORAGE_KEY,
  persistUserScopedBoolPref,
} from '../storageHelpers';
import {
  smartDomAtmRuntimeMap,
  UI_LIVE_ORDER_IN_FLIGHT,
  UI_LIVE_ORDER_RECENT,
  UI_LIVE_CLOSE_IN_FLIGHT,
  LIVE_DUPLICATE_TAP_WINDOW_MS,
  buildLiveOrderLockKey,
  createDeterministicLiveClientOrderId,
  isLiveOrderTimeoutMessage,
  reconcileAmbiguousLiveOrder,
  inferJournalCurrency,
  buildJournalImportDedupeIndex,
  isPaperTradeInJournalIndex,
  markPaperTradeInJournalIndex,
  isLiveOrderInJournalIndex,
  markLiveOrderInJournalIndex,
  buildJournalEntryFromPaperTrade,
  buildJournalEntryFromLiveOrder,
  appendAutoLoggedJournalEntries,
  computePositionPnLMetrics,
  sumPositionsUnrealizedInAccountCurrency,
} from '../tradingHelpers';

export type LiveBrokerAndJournalSlice = Pick<
  AppState,
  | 'setJournalAutoLog'
  | 'setPaperDefaultQty'
  | 'togglePaperBuySellWidget'
  | 'setPaperBuySellWidgetOpen'
  | 'togglePaperBottomPanel'
  | 'setPaperBottomPanelOpen'
  | 'setBottomTradingMode'
  | 'openBottomTradingMode'
  | 'openStrategyTesterWithResult'
  | 'setStrategyTesterSubTab'
  | 'clearStrategyTester'
  | 'connectTradingAccount'
  | 'disconnectTradingAccount'
  | 'openBrokerConnectPanel'
  | 'toggleTradingPanelFromDock'
  | 'setLiveChartOrderArmed'
  | 'setPaperBrokerProfile'
  | 'openTradingBrokerLoginModal'
  | 'openUnifiedBrokerModal'
  | 'closeTradingBrokerLoginModal'
  | 'bumpTradingBrokerVaultVersion'
  | 'setSmartDomAtmConfig'
  | 'applySmartDomAtmPreset'
  | 'setRiskManagerConfig'
  | 'updateOrderflowMarkersSettings'
  | 'toggleOrderflowMarkerLayer'
  | 'recordChartIcebergMarker'
  | 'clearChartIcebergMarkers'
  | 'recordChartSweepMarker'
  | 'clearChartSweepMarkers'
  | 'toggleDepthHeatmap'
  | 'setDepthHeatmapEnabled'
  | 'setOrderflowMarkersSettingsModalOpen'
  | 'updateCompareOverlayConfig'
  | 'setCompareModalOpen'
  | 'updateTelegramAlertConfig'
  | 'unlockRiskManager'
  | 'resetDailyRiskStats'
  | 'placeChartRoutedOrder'
  | 'setPaperBottomPanelHeight'
  | 'recordLiveOrder'
  | 'updateLiveOrderExecution'
  | 'cancelLiveOrder'
  | 'modifyLiveOrder'
  | 'closeLiveOrder'
  | 'addJournalEntry'
  | 'updateJournalEntry'
  | 'deleteJournalEntry'
  | 'clearJournalEntries'
  | 'importPaperTradesToJournal'
  | 'toggleHistoricalTradeLevels'
  | 'setHistoricalTradeLevelsVisible'
>;

export const createLiveBrokerAndJournalSlice = (set: StoreSet, get: StoreGet): LiveBrokerAndJournalSlice => ({
  setJournalAutoLog: (enabled) => {
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('insiderview_journal_autolog_v1', enabled ? 'true' : 'false');
      }
    } catch {
      // Ignore storage error
    }
    set({ journalAutoLog: enabled });
  },

  setPaperDefaultQty: (paperDefaultQty) =>
    set({ paperDefaultQty: Math.max(0.0001, paperDefaultQty) }),

  togglePaperBuySellWidget: () =>
    set((prev) => {
      const nextOpen = !prev.isPaperBuySellWidgetOpen;
      persistUserScopedBoolPref(
        PAPER_BUYSELL_WIDGET_STORAGE_KEY,
        nextOpen,
        prev.currentUser?.id ?? null,
      );
      return {
        isPaperBuySellWidgetOpen: nextOpen,
        workspaceLayout: {
          ...prev.workspaceLayout,
          paperBuySellWidgetOpen: nextOpen,
        },
      };
    }),

  setPaperBuySellWidgetOpen: (isPaperBuySellWidgetOpen) =>
    set((prev) => {
      persistUserScopedBoolPref(
        PAPER_BUYSELL_WIDGET_STORAGE_KEY,
        isPaperBuySellWidgetOpen,
        prev.currentUser?.id ?? null,
      );
      return {
        isPaperBuySellWidgetOpen,
        workspaceLayout: {
          ...prev.workspaceLayout,
          paperBuySellWidgetOpen: isPaperBuySellWidgetOpen,
        },
      };
    }),

  togglePaperBottomPanel: () =>
    set((prev) => ({ isPaperBottomPanelOpen: !prev.isPaperBottomPanelOpen })),

  setPaperBottomPanelOpen: (isPaperBottomPanelOpen) =>
    set({ isPaperBottomPanelOpen }),

  setBottomTradingMode: (bottomTradingMode) =>
    set((prev) => ({
      bottomTradingMode,
      ...(prev.activeWorkspace === 'journal' ? { activeWorkspace: 'chart' as const } : {}),
    })),

  openBottomTradingMode: (mode) =>
    set((prev) => {
      if (mode === 'python') {
        const nextOpen = !prev.isPythonStudioOpen;
        return {
          isPythonStudioOpen: nextOpen,
          ...(nextOpen
            ? {
                isAiAssistantOpen: false,
                workspaceLayout: { ...prev.workspaceLayout, watchlistCollapsed: true },
              }
            : {}),
          ...(nextOpen && prev.activeWorkspace !== 'chart' ? { activeWorkspace: 'chart' as const } : {}),
        };
      }
      if (mode === 'ai') {
        const nextOpen = !prev.isAiAssistantOpen;
        return {
          isAiAssistantOpen: nextOpen,
          ...(nextOpen
            ? {
                isPythonStudioOpen: false,
                workspaceLayout: { ...prev.workspaceLayout, watchlistCollapsed: true },
              }
            : {}),
          ...(nextOpen && prev.activeWorkspace !== 'chart' ? { activeWorkspace: 'chart' as const } : {}),
        };
      }
      if (prev.isPaperBottomPanelOpen && prev.bottomTradingMode === mode) {
        return {
          isPaperBottomPanelOpen: false,
        };
      }
      const nextHeight =
        mode === 'journal'
          ? Math.max(prev.paperBottomPanelHeight, 360)
          : mode === 'strategy_tester'
            ? Math.max(prev.paperBottomPanelHeight, 260)
            : prev.paperBottomPanelHeight;
      return {
        isPaperBottomPanelOpen: true,
        bottomTradingMode: mode,
        paperBottomPanelHeight: nextHeight,
        ...(prev.activeWorkspace === 'journal' ? { activeWorkspace: 'chart' as const } : {}),
      };
    }),

  openStrategyTesterWithResult: (session, tab = 'overview') =>
    set((prev) => ({
      activeStrategyTester: session,
      strategyTesterSubTab: tab,
      isPaperBottomPanelOpen: true,
      bottomTradingMode: 'strategy_tester',
      paperBottomPanelHeight: Math.max(prev.paperBottomPanelHeight || 250, 265),
      ...(prev.activeWorkspace !== 'chart' ? { activeWorkspace: 'chart' as const } : {}),
    })),

  setStrategyTesterSubTab: (strategyTesterSubTab) => set({ strategyTesterSubTab }),

  clearStrategyTester: () =>
    set((prev) => ({
      activeStrategyTester: null,
      strategyTesterSubTab: 'overview',
      ...(prev.bottomTradingMode === 'strategy_tester'
        ? { isPaperBottomPanelOpen: false, bottomTradingMode: 'paper' as const }
        : {}),
    })),

  connectTradingAccount: (account) => {
    try {
      window.localStorage.setItem('insiderview_connected_trading_account_v1', account);
    } catch {
      // Ignore storage failures
    }
    set((prev) => {
      const nextMode: BottomTradingMode =
        account === 'PAPER'
          ? 'paper'
          : account === 'FYERS' || account === 'EXNESS' || account === 'COINDCX'
            ? 'live'
            : 'connect';
      return {
        connectedTradingAccount: account,
        bottomTradingMode: nextMode,
        isPaperBottomPanelOpen: true,
        isLiveChartOrderArmed: account === 'PAPER' || account === 'NONE' ? false : prev.isLiveChartOrderArmed,
        ...(prev.activeWorkspace === 'journal' ? { activeWorkspace: 'chart' as const } : {}),
      };
    });
  },

  disconnectTradingAccount: () => {
    get().connectTradingAccount('NONE');
  },

  openBrokerConnectPanel: () =>
    set((prev) => ({
      isPaperBottomPanelOpen: true,
      bottomTradingMode: 'connect',
      ...(prev.activeWorkspace === 'journal' ? { activeWorkspace: 'chart' as const } : {}),
    })),

  toggleTradingPanelFromDock: () =>
    set((prev) => {
      const isShowingTradingTab =
        prev.isPaperBottomPanelOpen &&
        (prev.bottomTradingMode === 'paper' ||
          prev.bottomTradingMode === 'live' ||
          prev.bottomTradingMode === 'connect');
      if (isShowingTradingTab) {
        return {
          isPaperBottomPanelOpen: false,
        };
      }
      const targetMode: BottomTradingMode =
        prev.connectedTradingAccount === 'PAPER'
          ? 'paper'
          : prev.connectedTradingAccount === 'FYERS' ||
              prev.connectedTradingAccount === 'EXNESS' ||
              prev.connectedTradingAccount === 'COINDCX'
            ? 'live'
            : 'connect';
      return {
        isPaperBottomPanelOpen: true,
        bottomTradingMode: targetMode,
        ...(prev.activeWorkspace === 'journal' ? { activeWorkspace: 'chart' as const } : {}),
      };
    }),

  setLiveChartOrderArmed: (isLiveChartOrderArmed) => set({ isLiveChartOrderArmed }),
  setPaperBrokerProfile: (paperBrokerProfile) => {
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('insiderview_paper_broker_profile_v1', paperBrokerProfile);
      }
    } catch {
      // Ignore storage failures
    }
    set({ paperBrokerProfile });
  },
  openTradingBrokerLoginModal: (broker) =>
    set({
      tradingBrokerLoginModalBroker: broker,
      unifiedBrokerModalId: mapDesktopLiveIdToUnified(broker),
    }),
  openUnifiedBrokerModal: (brokerId) =>
    set({
      unifiedBrokerModalId: brokerId,
      tradingBrokerLoginModalBroker:
        brokerId === 'fyers' ? 'FYERS' : brokerId === 'coindcx' ? 'COINDCX' : brokerId === 'mt5' ? 'EXNESS' : null,
    }),
  closeTradingBrokerLoginModal: () =>
    set({
      tradingBrokerLoginModalBroker: null,
      unifiedBrokerModalId: null,
    }),
  bumpTradingBrokerVaultVersion: () =>
    set((prev) => ({ tradingBrokerVaultVersion: prev.tradingBrokerVaultVersion + 1 })),

  setSmartDomAtmConfig: (patch) =>
    set((prev) => {
      const next = sanitizeAtmConfig({
        ...prev.smartDomAtmConfig,
        ...patch,
        preset: patch.preset ?? 'CUSTOM',
      });
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_smartdom_atm_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage quota errors
      }
      return { smartDomAtmConfig: next };
    }),
  applySmartDomAtmPreset: (preset) =>
    set((prev) => {
      const next = sanitizeAtmConfig({
        ...ATM_PRESETS[preset],
        enabled: prev.smartDomAtmConfig.enabled,
        preset,
      });
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_smartdom_atm_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage quota errors
      }
      return { smartDomAtmConfig: next };
    }),
  setRiskManagerConfig: (patch) =>
    set((prev) => {
      const next = sanitizeRiskManagerConfig({ ...prev.riskManagerConfig, ...patch });
      const clearOverride = prev.riskManagerState.manualUnlockOverride && (patch.enabled === true || patch.maxDailyLoss !== undefined || patch.maxDailyTrades !== undefined || patch.maxConsecutiveLosses !== undefined);
      const nextRiskState = clearOverride
        ? { ...prev.riskManagerState, manualUnlockOverride: false }
        : prev.riskManagerState;
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_risk_mgr_cfg_v1', JSON.stringify(next));
          if (clearOverride) {
            window.localStorage.setItem('insiderview_risk_mgr_state_v1', JSON.stringify(nextRiskState));
          }
        }
      } catch {
        // Ignore storage quota errors
      }
      return clearOverride
        ? { riskManagerConfig: next, riskManagerState: nextRiskState }
        : { riskManagerConfig: next };
    }),
  updateOrderflowMarkersSettings: (patch) =>
    set((prev) => {
      const next: OrderflowMarkersSettings = sanitizeOrderflowMarkersSettings({
        ...prev.orderflowMarkersSettings,
        ...patch,
      });
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_orderflow_markers_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage quota errors
      }
      return {
        orderflowMarkersSettings: next,
        chartOverlaysUpdatedAtMs: Date.now(),
      };
    }),
  toggleOrderflowMarkerLayer: (layer) =>
    set((prev) => {
      const cur = prev.orderflowMarkersSettings;
      let patch: Partial<OrderflowMarkersSettings>;
      if (layer === 'dynamicLevels') {
        patch = { dynamicLevelsEnabled: false, dynamicLevelsHidden: false };
      } else if (layer === 'absorption' || layer === 'iceberg') {
        patch = {
          absorptionMarkersEnabled: false,
          absorptionMarkersHidden: false,
          icebergMarkersEnabled: false,
        };
      } else if (layer === 'sweep') {
        patch = { sweepMarkersEnabled: !cur.sweepMarkersEnabled };
      } else if (layer === 'divergence') {
        patch = { divergenceMarkersEnabled: !cur.divergenceMarkersEnabled };
      } else {
        patch = { speedBurstEnabled: !cur.speedBurstEnabled };
      }
      const next: OrderflowMarkersSettings = { ...cur, ...patch };
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_orderflow_markers_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage quota errors
      }
      return {
        orderflowMarkersSettings: next,
        chartOverlaysUpdatedAtMs: Date.now(),
      };
    }),
  recordChartIcebergMarker: (marker) =>
    set((prev) => ({
      chartIcebergMarkers: upsertChartIcebergMarker(prev.chartIcebergMarkers, marker, 200),
    })),
  clearChartIcebergMarkers: (instrumentId) =>
    set((prev) => ({
      chartIcebergMarkers: instrumentId
        ? prev.chartIcebergMarkers.filter((m) => m.instrumentId !== instrumentId)
        : [],
    })),
  recordChartSweepMarker: (marker) =>
    set((prev) => ({
      chartSweepMarkers: upsertChartSweepMarker(prev.chartSweepMarkers, marker, 200),
    })),
  clearChartSweepMarkers: (instrumentId) =>
    set((prev) => ({
      chartSweepMarkers: instrumentId
        ? prev.chartSweepMarkers.filter((m) => m.instrumentId !== instrumentId)
        : [],
    })),
  toggleDepthHeatmap: () =>
    set((prev) => ({ depthHeatmapEnabled: !prev.depthHeatmapEnabled })),
  setDepthHeatmapEnabled: (enabled) => set({ depthHeatmapEnabled: Boolean(enabled) }),
  setOrderflowMarkersSettingsModalOpen: (open) =>
    set({ isOrderflowMarkersSettingsModalOpen: Boolean(open) }),
  updateCompareOverlayConfig: (patch) =>
    set((prev) => {
      const next: CompareOverlayConfig = { ...prev.compareOverlayConfig, ...patch };
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_compare_overlay_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage errors
      }
      return { compareOverlayConfig: next };
    }),
  setCompareModalOpen: (open) => set({ isCompareModalOpen: Boolean(open) }),
  updateTelegramAlertConfig: (patch) =>
    set((prev) => {
      const next: TelegramAlertConfig = {
        enabled: patch.enabled ?? prev.telegramAlertConfig.enabled,
        botToken: (patch.botToken ?? prev.telegramAlertConfig.botToken).trim(),
        chatId: (patch.chatId ?? prev.telegramAlertConfig.chatId).trim(),
      };
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_telegram_alerts_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage errors
      }
      return { telegramAlertConfig: next };
    }),
  unlockRiskManager: () =>
    set((prev) => {
      const next: RiskManagerState = {
        ...prev.riskManagerState,
        locked: false,
        manualUnlockOverride: true,
        breachCode: null,
        reason: null,
        lockedAtMs: null,
      };
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_risk_mgr_state_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore
      }
      return { riskManagerState: next };
    }),
  resetDailyRiskStats: () =>
    set(() => {
      const next = createInitialRiskManagerState();
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_risk_mgr_state_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore
      }
      return { riskManagerState: next };
    }),

  placeChartRoutedOrder: (order): {
    ok: boolean;
    routedTo: ConnectedTradingAccount | 'BLOCKED';
    isAmo?: boolean;
    code?: import('../../types/market').TradingBrokerOrderErrorCode;
    message?: string;
    reason?: string;
  } => {
    const state: AppState = get();
    const acct: ConnectedTradingAccount = state.connectedTradingAccount;

    // Prop-Firm Risk Manager Pre-Trade Guard (strictly skipped during Bar Replay)
    if (!state.isReplayActive && state.riskManagerConfig.enabled) {
      const todayUtc = getUtcTradingDayKey();
      const dayRiskState =
        state.riskManagerState.tradingDayUtc === todayUtc
          ? state.riskManagerState
          : createInitialRiskManagerState();
      const acctCurr = state.paperAccount.currency || 'USD';
      const openUnreal = sumPositionsUnrealizedInAccountCurrency(
        state.paperPositions.filter(
          (p) => !p.isReplay && resolveDesktopPaperAccountId(p) === state.activePaperAccountId,
        ),
        acctCurr,
        state.tickerSnapshots,
      );
      const currSym = acctCurr === 'INR' ? '₹' : '$';
      const check = evaluateRiskManager(state.riskManagerConfig, dayRiskState, openUnreal, currSym);
      if (check.breached) {
        if (!dayRiskState.locked) {
          const nowMs = Date.now();
          let lockedState: RiskManagerState = {
            ...dayRiskState,
            locked: true,
            breachCode: check.code,
            reason: check.reason,
            lockedAtMs: nowMs,
          };
          const liveOpenPositions = state.paperPositions.filter((fp) => !fp.isReplay);
          if (check.shouldAutoFlatten && liveOpenPositions.length > 0) {
            const nextAccountsById = { ...state.paperAccountsById };
            let flattenedPnlAcct = 0;
            let streak = lockedState.consecutiveLosses;
            const flatHistory: PaperTradeRecord[] = [];
            const flattenedIds = new Set<string>();
            for (const fp of liveOpenPositions) {
              flattenedIds.add(fp.id);
              const fpAcctId = resolveDesktopPaperAccountId({
                accountId: fp.accountId,
                instrumentId: fp.instrumentId,
                symbol: fp.symbol,
                currency: fp.currency,
                exchange: fp.exchange,
              });
              const fpBaseAcct = nextAccountsById[fpAcctId] ?? state.paperAccount;
              const fpAcctCurr = fpBaseAcct.currency || acctCurr;
              const posCurr = fp.currency ?? fpAcctCurr;
              const pnlOwn = convertAmountToAccountCurrency(fp.unrealizedPnl, posCurr, fpAcctCurr, state.tickerSnapshots);
              const pnlAcct = convertAmountToAccountCurrency(fp.unrealizedPnl, posCurr, acctCurr, state.tickerSnapshots);
              nextAccountsById[fpAcctId] = {
                ...fpBaseAcct,
                balance: fpBaseAcct.balance + pnlOwn,
              };
              flattenedPnlAcct += pnlAcct;
              streak = pnlAcct < 0 ? streak + 1 : 0;
              flatHistory.push({
                id: `trd-risk-${nowMs}-${Math.random().toString(36).slice(2, 7)}`,
                instrumentId: fp.instrumentId,
                symbol: fp.symbol,
                side: fp.side,
                qty: fp.qty,
                entryPrice: fp.entryPrice,
                exitPrice: fp.currentPrice,
                entryTimeMs: fp.entryTimeMs,
                exitTimeMs: nowMs,
                realizedPnl: fp.unrealizedPnl,
                realizedPnlPercent: fp.unrealizedPnlPercent,
                reason: 'STOP_LOSS',
                multiplier: fp.multiplier ?? 1,
                isReplay: false,
                currency: posCurr,
                exchange: fp.exchange,
                feesPaid: fp.feesPaid ?? 0,
                accountId: fpAcctId,
              });
              smartDomAtmRuntimeMap.delete(fp.id);
            }
            const keptPositions = state.paperPositions.filter((fp) => !flattenedIds.has(fp.id));
            const cancelledOrders = capPaperOrders(
              state.paperOrders.map((o) =>
                o.status === 'OPEN' && !o.isReplay ? { ...o, status: 'CANCELLED' as const } : o,
              ),
            );
            const nextHistory = capPaperTradeHistory([...flatHistory, ...state.paperTradeHistory]);
            for (const accId of Object.keys(nextAccountsById) as Array<keyof typeof nextAccountsById>) {
              const a = nextAccountsById[accId];
              if (!a) continue;
              const remUnreal = sumPositionsUnrealizedInAccountCurrency(
                keptPositions.filter((p) => resolveDesktopPaperAccountId(p) === accId),
                a.currency || acctCurr,
                state.tickerSnapshots,
              );
              nextAccountsById[accId] = { ...a, equity: a.balance + remUnreal };
            }
            const nextAccount: PaperAccount =
              nextAccountsById[state.activePaperAccountId] ?? state.paperAccount;
            lockedState = {
              ...lockedState,
              dailyRealizedPnl: Number((lockedState.dailyRealizedPnl + flattenedPnlAcct).toFixed(2)),
              dailyTradeCount: lockedState.dailyTradeCount + flatHistory.length,
              consecutiveLosses: streak,
            };
            persistPaperTrading(
              nextAccount,
              keptPositions,
              cancelledOrders,
              nextHistory,
              state.activePaperAccountId,
              nextAccountsById,
              nowMs,
            );
            const autoJournal = appendAutoLoggedJournalEntries(
              state.journalEntries,
              state.journalAutoLog,
              acctCurr,
              flatHistory,
            );
            set({
              paperPositions: keptPositions,
              paperOrders: cancelledOrders,
              paperTradeHistory: nextHistory,
              paperAccountsById: nextAccountsById,
              paperAccountsUpdatedAtMs: nowMs,
              paperAccount: nextAccount,
              riskManagerState: lockedState,
              ...(autoJournal ? { journalEntries: autoJournal } : {}),
            });
          } else {
            set({ riskManagerState: lockedState });
          }
          tryWriteLocalStorageJson('insiderview_risk_mgr_state_v1', lockedState);
        }
        return {
          ok: false,
          routedTo: 'BLOCKED',
          reason: check.reason || 'Risk Manager trading lock is active.',
        };
      }
    }

    if (acct === 'NONE') {
      state.openBrokerConnectPanel();
      return {
        ok: false,
        routedTo: 'BLOCKED',
        reason: 'Connect Paper Trading, FYERS, or Exness account first.',
      };
    }

    if (
      order.type !== 'MARKET' &&
      !(typeof order.price === 'number' && Number.isFinite(order.price) && order.price > 0)
    ) {
      return {
        ok: false,
        routedTo: 'BLOCKED',
        reason: 'Limit and Stop orders require a valid positive price.',
      };
    }

    if (acct === 'PAPER' || state.isReplayActive) {
      const paperRes = state.placePaperOrder({
        side: order.side,
        type: order.type,
        qty: order.qty,
        price: order.price,
        stopPrice: order.stopPrice,
        stopLoss: order.stopLoss,
        takeProfit: order.takeProfit,
        symbol: order.symbol,
        instrumentId: order.instrumentId,
        currency: order.currency,
        nowMs: order.nowMs,
      });
      if (!paperRes.ok) {
        return { ok: false, routedTo: 'BLOCKED', reason: paperRes.reason };
      }
      return { ok: true, routedTo: 'PAPER', isAmo: paperRes.isAmo, message: paperRes.message };
    }

    // Live Broker Account (FYERS / EXNESS)
    if (!state.isLiveChartOrderArmed) {
      set({
        isPaperBottomPanelOpen: true,
        bottomTradingMode: 'live',
        isAiAssistantOpen: false,
        isPythonStudioOpen: false,
      });
      return {
        ok: false,
        routedTo: 'BLOCKED',
        reason: `Arm Live Orders before placing ${acct} orders from chart.`,
      };
    }

    const latestClose =
      state.candles.length > 0 ? state.candles[state.candles.length - 1].close : 0;
    const execPrice =
      order.type === 'MARKET'
        ? order.entryReferencePrice && order.entryReferencePrice > 0
          ? order.entryReferencePrice
          : latestClose
        : order.price && order.price > 0
          ? order.price
          : order.entryReferencePrice || latestClose;

    const resolvedSymbol = order.symbol || state.selectedSymbol;
    const resolvedInstrumentId = order.instrumentId || state.selectedInstrumentId || state.selectedSymbol;
    const normalizedBrokerOrderType: 'MARKET' | 'LIMIT' | 'STOP' =
      order.type === 'LIMIT' ? 'LIMIT' : order.type === 'STOP' || order.type === 'STOP_LIMIT' ? 'STOP' : 'MARKET';
    const lockKey = buildLiveOrderLockKey({
      broker: acct,
      symbol: resolvedInstrumentId || resolvedSymbol,
      side: order.side,
      orderType: normalizedBrokerOrderType,
      qty: order.qty,
      price: execPrice,
    });
    const nowSubmitMs = Date.now();
    if (UI_LIVE_ORDER_IN_FLIGHT.has(lockKey)) {
      return {
        ok: false,
        routedTo: 'BLOCKED',
        code: 'ORDER_IN_FLIGHT',
        reason: 'Order already submitting — please wait for broker confirmation.',
      };
    }
    const lastRecentMs = UI_LIVE_ORDER_RECENT.get(lockKey);
    if (
      !order.allowDuplicateTap &&
      typeof lastRecentMs === 'number' &&
      nowSubmitMs - lastRecentMs < LIVE_DUPLICATE_TAP_WINDOW_MS
    ) {
      return {
        ok: false,
        routedTo: 'BLOCKED',
        code: 'DUPLICATE_TAP_GUARD',
        reason: 'Duplicate order tap blocked — wait a moment before submitting the exact same order again.',
      };
    }

    const clientOrderId = createDeterministicLiveClientOrderId(acct, lockKey, nowSubmitMs);
    const resolvedCurrency =
      order.currency ||
      (acct === 'FYERS'
        ? 'INR'
        : acct === 'COINDCX' && resolvedSymbol.toUpperCase().endsWith('INR')
          ? 'INR'
          : state.paperAccount.currency || 'USD');

    const liveOrderId = state.recordLiveOrder({
      broker: acct,
      symbol: resolvedSymbol,
      instrumentId: resolvedInstrumentId,
      side: order.side,
      orderType: order.type,
      qty: order.qty,
      price: execPrice,
      stopLoss: order.stopLoss ?? null,
      takeProfit: order.takeProfit ?? null,
      status: 'OPEN',
      executionState: 'SUBMITTING',
      clientOrderId,
      currency: resolvedCurrency,
      ...(order.marketType ? { marketType: order.marketType } : {}),
      ...(order.leverage ? { leverage: order.leverage } : {}),
      ...(order.marginCurrency ? { marginCurrency: order.marginCurrency } : {}),
    });

    // Dispatch asynchronously to isolated Electron Trading Broker REST Adapter (separate from Chart Data APIs)
    if (typeof window !== 'undefined' && window.insiderview?.tradingBroker?.placeOrder) {
      UI_LIVE_ORDER_IN_FLIGHT.add(lockKey);
      void window.insiderview.tradingBroker
        .placeOrder({
          broker: acct,
          symbol: resolvedSymbol,
          instrumentId: resolvedInstrumentId,
          side: order.side,
          orderType: normalizedBrokerOrderType,
          qty: order.qty,
          price: execPrice,
          stopLoss: order.stopLoss ?? null,
          takeProfit: order.takeProfit ?? null,
          ...(order.marketType ? { marketType: order.marketType } : {}),
          ...(order.leverage ? { leverage: order.leverage } : {}),
          ...(order.marginCurrency ? { marginCurrency: order.marginCurrency } : {}),
          clientOrderId,
          ...(order.allowDuplicateTap ? { allowDuplicateTap: true } : {}),
        })
        .then((result) => {
          UI_LIVE_ORDER_IN_FLIGHT.delete(lockKey);
          if (result.ok || result.ambiguous || result.code === 'AMBIGUOUS_TIMEOUT') {
            if (UI_LIVE_ORDER_RECENT.size >= 128) {
              const oldest = UI_LIVE_ORDER_RECENT.keys().next().value;
              if (oldest !== undefined) UI_LIVE_ORDER_RECENT.delete(oldest);
            }
            UI_LIVE_ORDER_RECENT.set(lockKey, Date.now());
          }
          if (result.reauthRequired || result.code === 'AUTH_EXPIRED') {
            state.updateLiveOrderExecution(liveOrderId, {
              executionState: 'AUTH_EXPIRED',
              brokerOrderId: result.brokerOrderId,
              note: result.message || `${acct} session expired — please re-authenticate.`,
              status: 'CANCELLED',
            });
            state.bumpTradingBrokerVaultVersion();
            return;
          }
          if (result.ambiguous || result.code === 'AMBIGUOUS_TIMEOUT') {
            const warnMsg = result.message || 'Broker response timed out — verifying order book before retrying';
            state.updateLiveOrderExecution(liveOrderId, {
              executionState: 'AMBIGUOUS_PENDING',
              brokerOrderId: result.brokerOrderId,
              note: warnMsg,
              status: 'OPEN',
            });
            reconcileAmbiguousLiveOrder(get, acct, liveOrderId, result.clientOrderId || clientOrderId, warnMsg);
            return;
          }
          state.updateLiveOrderExecution(liveOrderId, {
            executionState: !result.ok
              ? 'REJECTED'
              : result.executionMode === 'LOCAL_DESK'
                ? 'LOCAL_DESK'
                : 'ACCEPTED',
            brokerOrderId: result.brokerOrderId,
            note: result.message,
            status: result.ok ? 'OPEN' : 'CANCELLED',
          });
        })
        .catch((err) => {
          UI_LIVE_ORDER_IN_FLIGHT.delete(lockKey);
          const msg = err instanceof Error ? err.message : String(err);
          if (isLiveOrderTimeoutMessage(msg)) {
            UI_LIVE_ORDER_RECENT.set(lockKey, Date.now());
            const warnMsg = 'Broker response timed out — verifying order book before retrying';
            state.updateLiveOrderExecution(liveOrderId, {
              executionState: 'AMBIGUOUS_PENDING',
              note: `${warnMsg} (${msg})`,
              status: 'OPEN',
            });
            reconcileAmbiguousLiveOrder(get, acct, liveOrderId, clientOrderId, warnMsg);
            return;
          }
          state.updateLiveOrderExecution(liveOrderId, {
            executionState: 'REJECTED',
            note: msg,
            status: 'CANCELLED',
          });
        });
    } else {
      state.updateLiveOrderExecution(liveOrderId, {
        executionState: 'LOCAL_DESK',
        note: 'Trading broker IPC is unavailable; order was recorded locally only.',
      });
    }

    return { ok: true, routedTo: acct };
  },

  setPaperBottomPanelHeight: (paperBottomPanelHeight) =>
    set({ paperBottomPanelHeight: Math.max(120, Math.min(760, paperBottomPanelHeight)) }),

  recordLiveOrder: (order) => {
    const state = get();
    const inst =
      resolveActiveInstrument(state.instruments, order.instrumentId, order.symbol, state.selectedExchange) ??
      state.instruments.find((i) => i.id === order.instrumentId || i.symbol === order.symbol);
    const brokerSpec = getBrokerSpecification(order.broker, inst, order.symbol);
    const mult =
      typeof order.multiplier === 'number' && Number.isFinite(order.multiplier) && order.multiplier > 0
        ? order.multiplier
        : brokerSpec.contractMultiplier || 1;
    const effectiveSpec = mult !== brokerSpec.contractMultiplier ? { ...brokerSpec, contractMultiplier: mult } : brokerSpec;
    const entryFee =
      order.status === 'FILLED'
        ? calculateOrderFees(effectiveSpec, order.side, order.price, order.qty, order.symbol)
        : 0;
    const initialMetrics =
      order.status === 'FILLED'
        ? computePositionPnLMetrics(
            effectiveSpec,
            order.symbol,
            order.side,
            order.qty,
            mult,
            order.price,
            order.price,
            entryFee,
            state.tickerSnapshots,
          )
        : { netPnl: 0, pnlPercent: 0 };

    const id = `live-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const nowMs = Date.now();
    const nextOrder: LiveOrderRecord = {
      ...order,
      id,
      multiplier: mult,
      currency: order.currency || effectiveSpec.currency,
      currentPrice: order.price,
      feesPaid: entryFee,
      unrealizedPnl: order.status === 'FILLED' ? Number(initialMetrics.netPnl.toFixed(2)) : 0,
      unrealizedPnlPercent: order.status === 'FILLED' ? Number(initialMetrics.pnlPercent.toFixed(2)) : 0,
      filledAtMs: order.status === 'FILLED' ? nowMs : null,
      createdAtMs: nowMs,
    };
    set((prev) => {
      const next = [nextOrder, ...prev.liveOrders].slice(0, 300);
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_live_orders_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage quota errors
      }
      return { liveOrders: next };
    });
    return id;
  },

  updateLiveOrderExecution: (id, patch) =>
    set((prev) => {
      const next = prev.liveOrders.map((order) => order.id === id ? { ...order, ...patch } : order);
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_live_orders_v1', JSON.stringify(next));
        }
      } catch {
        // Keep the current session state if persistence is unavailable.
      }
      return { liveOrders: next };
    }),

  modifyLiveOrder: async (id, patch) => {
    const state = get();
    const target = state.liveOrders.find((o) => o.id === id && (o.status === 'OPEN' || o.status === 'FILLED'));
    if (!target) return { ok: false, message: 'Order not found or already closed.' };

    const nextQty = patch.qty !== undefined && Number.isFinite(patch.qty) && patch.qty > 0 ? patch.qty : target.qty;
    const nextPrice =
      patch.price !== undefined && Number.isFinite(patch.price) && patch.price > 0 ? patch.price : target.price;
    const nextSl = patch.stopLoss !== undefined ? patch.stopLoss : target.stopLoss;
    const nextTp = patch.takeProfit !== undefined ? patch.takeProfit : target.takeProfit;

    if (
      target.brokerOrderId &&
      typeof window !== 'undefined' &&
      window.insiderview?.tradingBroker?.modifyOrder
    ) {
      try {
        const res = await window.insiderview.tradingBroker.modifyOrder({
          broker: target.broker,
          brokerOrderId: target.brokerOrderId,
          qty: nextQty,
          price: nextPrice,
          stopLoss: nextSl,
          takeProfit: nextTp,
          orderType:
            target.orderType === 'LIMIT' ? 'LIMIT' : target.orderType === 'STOP' || target.orderType === 'STOP_LIMIT' ? 'STOP' : 'MARKET',
          ...(target.marketType ? { marketType: target.marketType } : {}),
        });
        if (!res.ok) {
          if (res.reauthRequired || res.code === 'AUTH_EXPIRED') {
            get().updateLiveOrderExecution(id, {
              executionState: 'AUTH_EXPIRED',
              note: res.message || `${target.broker} session expired — re-authenticate before modifying orders.`,
            });
            get().bumpTradingBrokerVaultVersion();
          }
          return { ok: false, message: res.message || `Failed to modify order on ${target.broker}.` };
        }
        get().updateLiveOrderExecution(id, {
          qty: nextQty,
          price: nextPrice,
          stopLoss: nextSl,
          takeProfit: nextTp,
          note: res.message || `Modified on ${target.broker}.`,
        });
        return { ok: true, message: res.message || `Modified order on ${target.broker}.` };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : `Failed to modify ${target.broker} order.` };
      }
    }

    get().updateLiveOrderExecution(id, {
      qty: nextQty,
      price: nextPrice,
      stopLoss: nextSl,
      takeProfit: nextTp,
      note: 'Modified locally in Live Desk.',
    });
    return { ok: true, message: `Updated ${target.symbol} order parameters.` };
  },

  cancelLiveOrder: (id) =>
    set((prev) => {
      const target = prev.liveOrders.find((o) => o.id === id && o.status === 'OPEN');
      if (!target) return prev;
      // Never locally overwrite an order while submission or remote cancellation is already in flight
      if (target.executionState === 'CANCEL_PENDING' || target.executionState === 'SUBMITTING') {
        return prev;
      }
      if (target.executionState === 'ACCEPTED' || target.executionState === 'AMBIGUOUS_PENDING') {
        if (
          target.brokerOrderId &&
          typeof window !== 'undefined' &&
          window.insiderview?.tradingBroker?.cancelOrder
        ) {
          void window.insiderview.tradingBroker
            .cancelOrder(target.broker, target.brokerOrderId)
            .then((result) => {
              const st = get();
              if (result.reauthRequired || result.code === 'AUTH_EXPIRED') {
                st.updateLiveOrderExecution(id, {
                  executionState: 'AUTH_EXPIRED',
                  note: result.message || `${target.broker} session expired — please re-authenticate.`,
                });
                st.bumpTradingBrokerVaultVersion();
                return;
              }
              if (result.ambiguous || result.code === 'AMBIGUOUS_TIMEOUT') {
                const warnMsg =
                  result.message || 'Broker response timed out — verifying order book before retrying';
                st.updateLiveOrderExecution(id, {
                  executionState: 'AMBIGUOUS_PENDING',
                  note: warnMsg,
                });
                if (target.clientOrderId) {
                  reconcileAmbiguousLiveOrder(get, target.broker, id, target.clientOrderId, warnMsg);
                }
                return;
              }
              st.updateLiveOrderExecution(
                id,
                result.ok
                  ? { executionState: 'CANCELLED', status: 'CANCELLED', note: result.message }
                  : { executionState: 'ACCEPTED', note: result.message },
              );
            })
            .catch((err) => {
              const msg = err instanceof Error ? err.message : String(err);
              const st = get();
              if (isLiveOrderTimeoutMessage(msg)) {
                const warnMsg = 'Broker response timed out — verifying order book before retrying';
                st.updateLiveOrderExecution(id, {
                  executionState: 'AMBIGUOUS_PENDING',
                  note: `${warnMsg} (${msg})`,
                });
                if (target.clientOrderId) {
                  reconcileAmbiguousLiveOrder(get, target.broker, id, target.clientOrderId, warnMsg);
                }
                return;
              }
              st.updateLiveOrderExecution(id, {
                executionState: 'ACCEPTED',
                note: msg,
              });
            });
          const pending = prev.liveOrders.map((o) =>
            o.id === id ? { ...o, executionState: 'CANCEL_PENDING' as const } : o,
          );
          try {
            if (typeof window !== 'undefined') {
              window.localStorage.setItem('insiderview_live_orders_v1', JSON.stringify(pending));
            }
          } catch {
            // Keep the current session state if persistence is unavailable.
          }
          return { liveOrders: pending };
        }
        const note =
          target.executionState === 'AMBIGUOUS_PENDING'
            ? 'Order status is pending broker reconciliation — refresh open orders before cancelling.'
            : target.brokerOrderId
              ? 'Broker cancellation is unavailable in this session.'
              : 'Broker did not return an order ID; remote cancellation is unavailable.';
        const unchanged = prev.liveOrders.map((o) => (o.id === id ? { ...o, note } : o));
        try {
          if (typeof window !== 'undefined') {
            window.localStorage.setItem('insiderview_live_orders_v1', JSON.stringify(unchanged));
          }
        } catch {
          // Keep the current session state if persistence is unavailable.
        }
        return { liveOrders: unchanged };
      }
      const next = prev.liveOrders.map((o) =>
        o.id === id && o.status === 'OPEN' ? { ...o, status: 'CANCELLED' as const } : o,
      );
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_live_orders_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage quota errors
      }
      return { liveOrders: next };
    }),

  closeLiveOrder: (id, exitPriceOverride) =>
    set((prev) => {
      const nowMs = Date.now();
      const next = prev.liveOrders.map((o) => {
        if (o.id !== id || o.status !== 'FILLED') return o;
        const inst = prev.instruments.find((i) => i.id === o.instrumentId || i.symbol === o.symbol);
        const brokerSpec = getBrokerSpecification(o.broker, inst, o.symbol);
        const mult = o.multiplier ?? brokerSpec.contractMultiplier ?? 1;
        const effectiveSpec = mult !== brokerSpec.contractMultiplier ? { ...brokerSpec, contractMultiplier: mult } : brokerSpec;
        const exitSide: PaperOrderSide = o.side === 'BUY' ? 'SELL' : 'BUY';

        // Resolve accurate per-symbol exit price (never contaminate with another chart's candle!)
        const snap = findBestTickerSnapshot(prev.tickerSnapshots, o.instrumentId, o.symbol, inst?.id);
        const lastCandle = prev.candles.length > 0 ? prev.candles[prev.candles.length - 1] : null;
        const matchingCandleClose =
          lastCandle && isCandleMatchingChart(lastCandle, o.instrumentId, o.symbol, inst?.id)
            ? lastCandle.close
            : undefined;
        let resolvedExit =
          exitPriceOverride && Number.isFinite(exitPriceOverride) && exitPriceOverride > 0
            ? exitPriceOverride
            : exitSide === 'BUY' && snap && typeof (snap as any).askPrice === 'number'
              ? (snap as any).askPrice
              : exitSide === 'SELL' && snap && typeof (snap as any).bidPrice === 'number'
                ? (snap as any).bidPrice
                : snap?.lastPrice ?? matchingCandleClose ?? o.currentPrice ?? o.price;
        if (!Number.isFinite(resolvedExit) || resolvedExit <= 0) {
          resolvedExit = o.price;
        }

        const entryFee =
          typeof o.feesPaid === 'number'
            ? o.feesPaid
            : calculateOrderFees(effectiveSpec, o.side, o.price, o.qty, o.symbol);
        const exitFee = calculateOrderFees(effectiveSpec, exitSide, resolvedExit, o.qty, o.symbol);
        const totalFees = entryFee + exitFee;
        const metrics = computePositionPnLMetrics(
          effectiveSpec,
          o.symbol,
          o.side,
          o.qty,
          mult,
          o.price,
          resolvedExit,
          totalFees,
          prev.tickerSnapshots,
        );

        // Dispatch reverse market order to live broker vault if active (deduplicated per position ID)
        if (
          typeof window !== 'undefined' &&
          window.insiderview?.tradingBroker?.placeOrder &&
          !UI_LIVE_CLOSE_IN_FLIGHT.has(o.id)
        ) {
          UI_LIVE_CLOSE_IN_FLIGHT.add(o.id);
          const closeClientId = createDeterministicLiveClientOrderId(o.broker, `close:${o.id}`, nowMs);
          void window.insiderview.tradingBroker
            .placeOrder({
              broker: o.broker,
              symbol: o.symbol,
              instrumentId: o.instrumentId,
              side: exitSide,
              orderType: 'MARKET',
              qty: o.qty,
              price: resolvedExit,
              clientOrderId: closeClientId,
              allowDuplicateTap: true,
            })
            .then((res) => {
              const st = get();
              if (res?.reauthRequired || res?.code === 'AUTH_EXPIRED') {
                st.updateLiveOrderExecution(o.id, {
                  executionState: 'AUTH_EXPIRED',
                  note: res.message || `${o.broker} session expired while closing position — please re-authenticate.`,
                });
                st.bumpTradingBrokerVaultVersion();
              } else if (res?.ambiguous || res?.code === 'AMBIGUOUS_TIMEOUT') {
                const warnMsg =
                  res.message || 'Broker response timed out — verifying order book before retrying';
                st.updateLiveOrderExecution(o.id, {
                  executionState: 'AMBIGUOUS_PENDING',
                  note: warnMsg,
                });
                void window.insiderview?.tradingBroker?.getOpenOrders?.(o.broker).catch(() => {});
              } else if (res && !res.ok) {
                st.updateLiveOrderExecution(o.id, {
                  note: res.message || `${o.broker} close order rejected.`,
                });
              }
            })
            .catch((err) => {
              const msg = err instanceof Error ? err.message : String(err);
              const st = get();
              if (isLiveOrderTimeoutMessage(msg)) {
                st.updateLiveOrderExecution(o.id, {
                  executionState: 'AMBIGUOUS_PENDING',
                  note: `Broker response timed out — verifying order book before retrying (${msg})`,
                });
                void window.insiderview?.tradingBroker?.getOpenOrders?.(o.broker).catch(() => {});
              } else {
                st.updateLiveOrderExecution(o.id, { note: msg });
              }
            })
            .finally(() => {
              UI_LIVE_CLOSE_IN_FLIGHT.delete(o.id);
            });
        }

        return {
          ...o,
          status: 'CLOSED' as const,
          multiplier: mult,
          currency: o.currency || effectiveSpec.currency,
          currentPrice: resolvedExit,
          exitPrice: resolvedExit,
          feesPaid: Number(totalFees.toFixed(2)),
          realizedPnl: Number(metrics.netPnl.toFixed(2)),
          realizedPnlPercent: Number(metrics.pnlPercent.toFixed(2)),
          unrealizedPnl: 0,
          unrealizedPnlPercent: 0,
          closedAtMs: nowMs,
        };
      });
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_live_orders_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage quota errors
      }
      const justClosed = next.filter((o) => o.id === id && o.status === 'CLOSED');
      const autoJournal = appendAutoLoggedJournalEntries(
        prev.journalEntries,
        prev.journalAutoLog,
        prev.paperAccount.currency || 'USD',
        [],
        justClosed,
      );
      return {
        liveOrders: next,
        ...(autoJournal ? { journalEntries: autoJournal } : {}),
      };
    }),

  addJournalEntry: (entry) => {
    const id = `jnl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const nowSec = Math.floor(Date.now() / 1000);
    const safeNetPnl = Number.isFinite(entry.netPnl) ? entry.netPnl : 0;
    const safePnlPct = Number.isFinite(entry.pnlPct) ? entry.pnlPct : 0;
    const safeQty = Number.isFinite(entry.qty) && entry.qty > 0 ? entry.qty : 0;
    const safeEntryPrice = Number.isFinite(entry.entryPrice) && entry.entryPrice > 0 ? entry.entryPrice : 0;
    const safeExitPrice = Number.isFinite(entry.exitPrice) && entry.exitPrice > 0 ? entry.exitPrice : 0;
    const safeFees = Number.isFinite(entry.fees) && entry.fees >= 0 ? entry.fees : 0;
    const safeEntryTime = Number.isFinite(entry.entryTime) && entry.entryTime > 0 ? entry.entryTime : nowSec;
    const safeExitTime =
      Number.isFinite(entry.exitTime) && entry.exitTime >= safeEntryTime ? entry.exitTime : safeEntryTime;
    const safeRating = Math.min(5, Math.max(1, Math.round(Number.isFinite(entry.rating) ? entry.rating : 3))) as
      | 1
      | 2
      | 3
      | 4
      | 5;
    const safePlannedRisk =
      typeof entry.plannedRisk === 'number' && Number.isFinite(entry.plannedRisk) && entry.plannedRisk > 0
        ? entry.plannedRisk
        : null;
    const computedR =
      typeof entry.rMultiple === 'number' && Number.isFinite(entry.rMultiple)
        ? entry.rMultiple
        : safePlannedRisk !== null
          ? Number((safeNetPnl / safePlannedRisk).toFixed(2))
          : null;
    const fullEntry: JournalTradeEntry = {
      ...entry,
      qty: safeQty,
      entryPrice: safeEntryPrice,
      exitPrice: safeExitPrice,
      entryTime: safeEntryTime,
      exitTime: safeExitTime,
      fees: safeFees,
      netPnl: safeNetPnl,
      pnlPct: safePnlPct,
      rating: safeRating,
      plannedRisk: safePlannedRisk,
      currency: inferJournalCurrency(entry.symbol, entry.currency),
      rMultiple: computedR,
      id,
      createdAt: nowSec,
    };
    set((prev) => {
      const next = [fullEntry, ...prev.journalEntries].slice(0, 2000);
      persistJournalEntriesSafely(next);
      return { journalEntries: next };
    });
    return id;
  },

  updateJournalEntry: (id, patch) =>
    set((prev) => {
      const next = prev.journalEntries.map((e) => {
        if (e.id !== id) return e;
        const merged: JournalTradeEntry = { ...e, ...patch };
        if (('plannedRisk' in patch || 'netPnl' in patch) && !('rMultiple' in patch)) {
          const safeNet = Number.isFinite(merged.netPnl) ? merged.netPnl : 0;
          merged.rMultiple =
            typeof merged.plannedRisk === 'number' &&
            Number.isFinite(merged.plannedRisk) &&
            merged.plannedRisk > 0
              ? Number((safeNet / merged.plannedRisk).toFixed(2))
              : null;
        }
        return merged;
      });
      persistJournalEntriesSafely(next);
      return { journalEntries: next };
    }),

  deleteJournalEntry: (id) =>
    set((prev) => {
      const next = prev.journalEntries.filter((e) => e.id !== id);
      persistJournalEntriesSafely(next);
      return { journalEntries: next };
    }),

  clearJournalEntries: () =>
    set(() => {
      persistJournalEntriesSafely([]);
      return { journalEntries: [] };
    }),

  importPaperTradesToJournal: () => {
    const state = get();
    const dedupeIndex = buildJournalImportDedupeIndex(state.journalEntries);

    const added: JournalTradeEntry[] = [];
    let skipped = 0;

    for (const pt of state.paperTradeHistory) {
      if (isPaperTradeInJournalIndex(pt, dedupeIndex)) {
        skipped += 1;
        continue;
      }
      markPaperTradeInJournalIndex(pt, dedupeIndex);
      added.push(buildJournalEntryFromPaperTrade(pt, state.paperAccount.currency || 'USD'));
    }

    for (const lo of state.liveOrders) {
      if (lo.status !== 'CLOSED' || typeof lo.exitPrice !== 'number') continue;
      if (isLiveOrderInJournalIndex(lo, dedupeIndex)) {
        skipped += 1;
        continue;
      }
      markLiveOrderInJournalIndex(lo, dedupeIndex);
      const entry = buildJournalEntryFromLiveOrder(lo);
      if (entry) added.push(entry);
    }

    if (added.length > 0) {
      const next = [...added, ...state.journalEntries].slice(0, 2000);
      persistJournalEntriesSafely(next);
      set({ journalEntries: next });
    }
    return { imported: added.length, skipped };
  },

  toggleHistoricalTradeLevels: () =>
    set((prev) => {
      const nextVisible = !prev.isHistoricalTradeLevelsVisible;
      persistUserScopedBoolPref(
        PAPER_HISTORICAL_LEVELS_STORAGE_KEY,
        nextVisible,
        prev.currentUser?.id ?? null,
      );
      return {
        isHistoricalTradeLevelsVisible: nextVisible,
        chartSettings: {
          ...prev.chartSettings,
          tradingShowExecutedTrades: nextVisible,
          tradingShowExecutionMarkers: nextVisible,
        },
      };
    }),

  setHistoricalTradeLevelsVisible: (visible) =>
    set((prev) => {
      persistUserScopedBoolPref(
        PAPER_HISTORICAL_LEVELS_STORAGE_KEY,
        visible,
        prev.currentUser?.id ?? null,
      );
      return {
        isHistoricalTradeLevelsVisible: visible,
        chartSettings: {
          ...prev.chartSettings,
          tradingShowExecutedTrades: visible,
          tradingShowExecutionMarkers: visible,
        },
      };
    }),

});
