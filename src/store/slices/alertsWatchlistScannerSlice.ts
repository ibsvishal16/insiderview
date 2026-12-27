import { backendClient } from '../../services/backend-client';
import { sharedCloudSyncClient } from '../../services/cloudSyncClient';
import { getCategoryTabsForExchange } from '../../utils/instrument-discovery';
import { alertAudioManager } from '../../utils/alert-audio';
import { resolveExchangeIanaTimezone, toV2TimezoneSelection } from '../../utils/timezones';
import { isIndianOptionSymbol, isOptionSymbolLike, parseOptionContract } from '../../services/trading/OptionPricingEngine';
import type { ScannerRuntimeStatus } from '../../types/scanner';
import type { ChartTabItem, Instrument, PriceAlertItem, Timeframe } from '../../types/market';
import {
  checkConditionTriggered,
  dispatchAlertNotifications,
  evaluateIndicatorAlertCondition,
  interpolateTrendlinePriceAtTime,
} from '../../utils/alertEngine';
import {
  getMultiChartSlotCount,
  isSpecialMultiChartTab,
  multiChartSyncBus,
  RESET_REPLAY_STATE,
} from '../../utils/multiChartSyncBus';
import { multiWindowLinkBus } from '../../utils/multiWindowLinkBus';
import { sanitizeChartSettings } from '../../chart-engine/chart-settings';
import { parseTimeframeInput, sortTimeframesAscending } from '../../utils/timeframe';
import type { AppState, StoreSet, StoreGet } from '../types';
import {
  persistChartTabs,
  capPriceAlerts,
  REPEAT_PRICE_ALERT_COOLDOWN_MS,
  alertEvalBaselineMap,
  doesAlertMatchInstrument,
  pruneAlertEvalBaselines,
  persistPriceAlerts,
  persistFavoriteIndicators,
  DEFAULT_WATCHLISTS,
  normalizeStoredOptionProvider,
  deriveExchangeFromInstrumentId,
} from '../storageHelpers';
import {
  sanitizeScannerPreferences,
  persistScannerPreferences,
  VALID_RIGHT_DOCK_TABS,
  sanitizeWatchlistViewPrefs,
} from '../sanitizers';

export type AlertsWatchlistScannerSlice = Pick<
  AppState,
  | 'setAppTheme'
  | 'setRightDockTab'
  | 'setSelectedExchange'
  | 'setActiveWatchlistId'
  | 'updateWatchlistViewPrefs'
  | 'createUserWatchlist'
  | 'renameUserWatchlist'
  | 'deleteUserWatchlist'
  | 'addSymbolToWatchlist'
  | 'removeSymbolFromWatchlist'
  | 'toggleSymbolInWatchlist'
  | 'reorderSymbolInWatchlist'
  | 'moveSymbolInWatchlist'
  | 'toggleFavoriteTimeframe'
  | 'addCustomTimeframe'
  | 'removeCustomTimeframe'
  | 'toggleFavoriteChartType'
  | 'toggleFavoriteDrawingTool'
  | 'toggleFavoriteIndicator'
  | 'toggleShowFavoriteBar'
  | 'setShowFavoriteBar'
  | 'setActiveDrawingTool'
  | 'toggleDrawModeLocked'
  | 'setDrawModeLocked'
  | 'setActiveSticker'
  | 'triggerChartZoom'
  | 'toggleMagnet'
  | 'setMagnetMode'
  | 'toggleDrawingsLocked'
  | 'toggleDrawingsHidden'
  | 'addChartTab'
  | 'openOptionChainTab'
  | 'closeChartTab'
  | 'setActiveChartTab'
  | 'reorderChartTabs'
  | 'updateActiveTabInfo'
  | 'openCreateAlertModal'
  | 'closeCreateAlertModal'
  | 'addPriceAlert'
  | 'updatePriceAlert'
  | 'deletePriceAlert'
  | 'clearAllPriceAlerts'
  | 'togglePriceAlertStatus'
  | 'dismissAlertToast'
  | 'evaluatePriceAlerts'
  | 'evaluateIndicatorAlerts'
  | 'addUnifiedAlert'
  | 'dismissUnifiedAlert'
  | 'acknowledgeUnifiedAlert'
  | 'clearAllUnifiedAlerts'
  | 'navigateToAlertChart'
  | 'setActiveWorkspace'
  | 'updateScannerPreferences'
  | 'setScanners'
  | 'setScannerStatus'
  | 'setAllScannerStatuses'
  | 'setSelectedScannerId'
  | 'setScannerConfigToEdit'
  | 'setInspectedAlertEvent'
>;

export const createAlertsWatchlistScannerSlice = (set: StoreSet, get: StoreGet): AlertsWatchlistScannerSlice => ({
  setAppTheme: (appTheme) => set({ appTheme }),
  setRightDockTab: (rightDockTab) =>
    set({
      rightDockTab: VALID_RIGHT_DOCK_TABS.has(rightDockTab) ? rightDockTab : 'watchlist',
    }),
  setSelectedExchange: (selectedExchange) =>
    set((prev) => {
      const allowed = getCategoryTabsForExchange(selectedExchange).map((t) => t.id);
      const categoryFilter = allowed.includes(prev.categoryFilter) ? prev.categoryFilter : 'ALL';
      return { selectedExchange, categoryFilter };
    }),
  setActiveWatchlistId: (activeWatchlistId) => set({ activeWatchlistId }),
  updateWatchlistViewPrefs: (partial) =>
    set((prev) => ({
      watchlistViewPrefs: sanitizeWatchlistViewPrefs(
        { ...prev.watchlistViewPrefs, ...partial },
        prev.watchlistViewPrefs,
      ),
    })),
  createUserWatchlist: (name, initialSymbols = []) =>
    set((prev) => {
      const clean = name.trim().slice(0, 40);
      if (!clean) return prev;
      const id = `wl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      return {
        watchlists: [...prev.watchlists, { id, name: clean, symbols: [...initialSymbols], updatedAtMs: Date.now() }],
        activeWatchlistId: id,
      };
    }),
  renameUserWatchlist: (watchlistId, name) =>
    set((prev) => {
      const clean = name.trim().slice(0, 40);
      if (!clean) return prev;
      return {
        watchlists: prev.watchlists.map((wl) =>
          wl.id === watchlistId ? { ...wl, name: clean, updatedAtMs: Date.now() } : wl,
        ),
      };
    }),
  deleteUserWatchlist: (watchlistId) =>
    set((prev) => {
      if (prev.watchlists.length <= 1) return prev;
      const existed = prev.watchlists.some((wl) => wl.id === watchlistId);
      const remaining = prev.watchlists.filter((wl) => wl.id !== watchlistId);
      if (existed && sharedCloudSyncClient.hasActiveSession()) {
        sharedCloudSyncClient.recordLocalDeletion('watchlist', watchlistId, Date.now());
      }
      const nextActive =
        prev.activeWatchlistId === watchlistId
          ? remaining[0]?.id ?? DEFAULT_WATCHLISTS[0].id
          : prev.activeWatchlistId;
      return {
        watchlists: remaining,
        activeWatchlistId: nextActive,
      };
    }),
  addSymbolToWatchlist: (watchlistId, instrumentId) => {
    set((prev) => ({
      watchlists: prev.watchlists.map((wl) => {
        if (wl.id !== watchlistId || wl.symbols.includes(instrumentId)) {
          return wl;
        }
        return {
          ...wl,
          symbols: [...wl.symbols, instrumentId],
          updatedAtMs: Date.now(),
        };
      }),
    }));
  },
  removeSymbolFromWatchlist: (watchlistId, instrumentId) =>
    set((prev) => ({
      watchlists: prev.watchlists.map((wl) => {
        if (wl.id !== watchlistId) return wl;
        return {
          ...wl,
          symbols: wl.symbols.filter((s) => s !== instrumentId),
          updatedAtMs: Date.now(),
        };
      }),
    })),
  toggleSymbolInWatchlist: (watchlistId, instrumentId) => {
    set((prev) => ({
      watchlists: prev.watchlists.map((wl) => {
        if (wl.id !== watchlistId) return wl;
        const exists = wl.symbols.includes(instrumentId);
        return {
          ...wl,
          symbols: exists
            ? wl.symbols.filter((s) => s !== instrumentId)
            : [...wl.symbols, instrumentId],
          updatedAtMs: Date.now(),
        };
      }),
    }));
  },
  reorderSymbolInWatchlist: (watchlistId, fromIndex, toIndex) =>
    set((prev) => ({
      watchlists: prev.watchlists.map((wl) => {
        if (wl.id !== watchlistId) return wl;
        if (
          fromIndex === toIndex ||
          fromIndex < 0 ||
          toIndex < 0 ||
          fromIndex >= wl.symbols.length ||
          toIndex >= wl.symbols.length
        ) {
          return wl;
        }
        const next = [...wl.symbols];
        const [moved] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, moved);
        return { ...wl, symbols: next };
      }),
    })),
  moveSymbolInWatchlist: (watchlistId, instrumentId, direction) =>
    set((prev) => ({
      watchlists: prev.watchlists.map((wl) => {
        if (wl.id !== watchlistId) return wl;
        const idx = wl.symbols.indexOf(instrumentId);
        if (idx === -1) return wl;
        const swapWith = direction === 'up' ? idx - 1 : idx + 1;
        if (swapWith < 0 || swapWith >= wl.symbols.length) return wl;
        const next = [...wl.symbols];
        [next[idx], next[swapWith]] = [next[swapWith], next[idx]];
        return { ...wl, symbols: next };
      }),
    })),
  toggleFavoriteTimeframe: (tf) =>
    set((prev) => ({
      favoriteTimeframes: sortTimeframesAscending(
        prev.favoriteTimeframes.includes(tf)
          ? prev.favoriteTimeframes.filter((x) => x !== tf)
          : [...prev.favoriteTimeframes, tf],
      ),
      favoriteTimeframesUpdatedAtMs: Date.now(),
    })),
  addCustomTimeframe: (tfLabel) =>
    set((prev) => {
      const parsed = parseTimeframeInput(tfLabel);
      const canonical = parsed?.canonical ?? '';
      if (!canonical) {
        return prev;
      }
      const alreadyCustom = prev.customTimeframes.includes(canonical);
      const alreadyFav = prev.favoriteTimeframes.includes(canonical as Timeframe);
      if (alreadyCustom && alreadyFav) {
        return prev;
      }
      const now = Date.now();
      return {
        ...(alreadyCustom
          ? {}
          : {
              customTimeframes: sortTimeframesAscending([...prev.customTimeframes, canonical].slice(0, 12)),
              customTimeframesUpdatedAtMs: now,
            }),
        ...(alreadyFav
          ? {}
          : {
              favoriteTimeframes: sortTimeframesAscending([...prev.favoriteTimeframes, canonical as Timeframe]),
              favoriteTimeframesUpdatedAtMs: now,
            }),
      };
    }),
  removeCustomTimeframe: (tfLabel) =>
    set((prev) => {
      const nextCustom = prev.customTimeframes.filter((t) => t !== tfLabel);
      const nextFavs = prev.favoriteTimeframes.filter((t) => t !== tfLabel);
      const customChanged = nextCustom.length !== prev.customTimeframes.length;
      const favChanged = nextFavs.length !== prev.favoriteTimeframes.length;
      if (!customChanged && !favChanged) {
        return prev;
      }
      const now = Date.now();
      return {
        ...(customChanged ? { customTimeframes: nextCustom, customTimeframesUpdatedAtMs: now } : {}),
        ...(favChanged ? { favoriteTimeframes: nextFavs, favoriteTimeframesUpdatedAtMs: now } : {}),
      };
    }),
  toggleFavoriteChartType: (chartType) =>
    set((prev) => ({
      favoriteChartTypes: prev.favoriteChartTypes.includes(chartType)
        ? prev.favoriteChartTypes.filter((x) => x !== chartType)
        : [...prev.favoriteChartTypes, chartType],
    })),
  toggleFavoriteDrawingTool: (toolId) =>
    set((prev) => {
      const exists = prev.favoriteDrawingTools.includes(toolId);
      return {
        favoriteDrawingTools: exists
          ? prev.favoriteDrawingTools.filter((x) => x !== toolId)
          : [...prev.favoriteDrawingTools, toolId],
        ...(exists ? {} : { showFavoriteBar: true }),
      };
    }),
  toggleFavoriteIndicator: (id) =>
    set((prev) => {
      const exists = prev.favoriteIndicators.includes(id);
      const next = exists
        ? prev.favoriteIndicators.filter((x) => x !== id)
        : [...prev.favoriteIndicators, id];
      persistFavoriteIndicators(next);
      return { favoriteIndicators: next };
    }),
  toggleShowFavoriteBar: () => set((prev) => ({ showFavoriteBar: !prev.showFavoriteBar })),
  setShowFavoriteBar: (showFavoriteBar) => set({ showFavoriteBar }),
  setActiveDrawingTool: (activeDrawingTool) => set({ activeDrawingTool }),
  toggleDrawModeLocked: () => set((prev) => ({ drawModeLocked: !prev.drawModeLocked })),
  setDrawModeLocked: (drawModeLocked) => set({ drawModeLocked }),
  setActiveSticker: (activeSticker) => set({ activeSticker }),
  triggerChartZoom: (direction) => set({ chartZoomTrigger: { direction, timestamp: Date.now() } }),
  toggleMagnet: () =>
    set((prev) => {
      const nextEnabled = !prev.magnetEnabled;
      return {
        magnetEnabled: nextEnabled,
        magnetMode: nextEnabled ? (prev.magnetMode === 'strong' ? 'strong' : 'weak') : 'off',
      };
    }),
  setMagnetMode: (mode) =>
    set({
      magnetMode: mode,
      magnetEnabled: mode !== 'off',
    }),
  toggleDrawingsLocked: () => set((prev) => ({ drawingsLocked: !prev.drawingsLocked })),
  toggleDrawingsHidden: () => set((prev) => ({ drawingsHidden: !prev.drawingsHidden })),

  addChartTab: (partialTab) => {
    set((prev) => {
      const activeTab = prev.chartTabs.find((t) => t.id === prev.activeTabId);
      const isChartTab = (t?: ChartTabItem) =>
        Boolean(
          t &&
            t.tabType !== 'journal' &&
            t.tabType !== 'calendar' &&
            t.tabType !== 'cot' &&
            t.tabType !== 'scanner' &&
            t.tabType !== 'option-chain',
        );
      const sourceChartTab = isChartTab(activeTab)
        ? activeTab
        : prev.chartTabs.find((t) => isChartTab(t));
      const isNonChartNewTab =
        partialTab?.tabType === 'journal' ||
        partialTab?.tabType === 'calendar' ||
        partialTab?.tabType === 'cot' ||
        partialTab?.tabType === 'scanner';
      const symbol =
        partialTab?.symbol ??
        (isNonChartNewTab
          ? partialTab?.tabType === 'journal'
            ? 'JOURNAL'
            : partialTab?.tabType === 'calendar'
              ? 'CALENDAR'
              : partialTab?.tabType === 'cot'
                ? 'COT'
                : 'SCANNER'
          : sourceChartTab?.symbol ?? prev.selectedSymbol ?? 'BTCUSDT');
      const instrumentId =
        partialTab?.instrumentId ??
        (isNonChartNewTab
          ? symbol
          : sourceChartTab?.instrumentId ?? prev.selectedInstrumentId ?? `BINANCE:SPOT:${symbol}`);
      const timeframe =
        partialTab?.timeframe ??
        (isNonChartNewTab ? '1D' : sourceChartTab?.timeframe ?? prev.activeTimeframe ?? '1h');
      const chartType =
        partialTab?.chartType ??
        (isNonChartNewTab ? 'candlestick' : sourceChartTab?.chartType ?? prev.activeChartType ?? 'candlestick');

      const tabExchange = isNonChartNewTab
        ? undefined
        : partialTab?.exchange || deriveExchangeFromInstrumentId(instrumentId, symbol);
      const newId = partialTab?.id || `tab-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const newTab: ChartTabItem = {
        id: newId,
        title:
          partialTab?.title ??
          (partialTab?.tabType === 'journal'
            ? 'Trading Journal'
            : partialTab?.tabType === 'calendar'
              ? 'Economic Calendar'
              : partialTab?.tabType === 'cot'
                ? 'COT Report'
                : partialTab?.tabType === 'scanner'
                  ? 'Scanner'
                  : `${symbol} · ${timeframe}`),
        instrumentId,
        symbol,
        exchange: tabExchange,
        timeframe,
        chartType,
        tabType: partialTab?.tabType,
        optionChainUnderlying: partialTab?.optionChainUnderlying,
        optionChainProvider: partialTab?.optionChainProvider,
      };

      const updatedTabs = [...prev.chartTabs, newTab];
      persistChartTabs(updatedTabs, newId);

      if (isNonChartNewTab) {
        return {
          chartTabs: updatedTabs,
          activeTabId: newId,
          activeWorkspace:
            partialTab?.tabType === 'journal'
              ? 'journal'
              : partialTab?.tabType === 'calendar'
                ? 'calendar'
                : partialTab?.tabType === 'cot'
                  ? 'cot'
                  : 'scanner',
          ...(partialTab?.tabType === 'journal' ||
          partialTab?.tabType === 'calendar' ||
          partialTab?.tabType === 'cot'
            ? { isPaperBottomPanelOpen: false }
            : {}),
        };
      }

      // Register option instrument in instruments if not present
      let updatedInstruments = prev.instruments;
      const isOption = isOptionSymbolLike(symbol, instrumentId);
      if (isOption && !prev.instruments.some((i) => i.id === instrumentId || i.symbol === symbol)) {
        const parsedOpt = parseOptionContract(symbol);
        const isIndianOpt = isIndianOptionSymbol(symbol, instrumentId);
        const optInst: Instrument = {
          id: instrumentId,
          symbol,
          displayName: symbol,
          assetCategory: 'OPTIONS',
          dataProvider: isIndianOpt ? 'FYERS' : 'COINDCX',
          productType: 'OPTIONS',
          baseCurrency: parsedOpt.underlying || 'BTC',
          quoteCurrency: isIndianOpt ? 'INR' : 'USDT',
          pipSize: isIndianOpt ? 0.05 : 0.1,
          pricePrecision: 2,
          isActive: true,
          feedStatus: 'CONNECTED',
        };
        updatedInstruments = [...prev.instruments, optInst];
      }

      return {
        instruments: updatedInstruments,
        chartTabs: updatedTabs,
        activeTabId: newId,
        activeWorkspace:
          partialTab?.tabType === 'option-chain'
            ? 'options'
            : 'chart',
        selectedInstrumentId: instrumentId,
        selectedSymbol: symbol,
        selectedExchange: tabExchange && tabExchange !== 'ALL' ? tabExchange : prev.selectedExchange,
        activeTimeframe: timeframe,
        activeChartType: chartType,
        candles: [],
        activePythonOverlays: [],
        activePythonMarkers: [],
        candleLoadError: null,
        crosshairData: null,
        selectedDrawingId: null,
        editingDrawingId: null,
        latestLiveCandle: null,
        chartVisiblePriceRange: null,
        chartVisibleLogicalRange: null,
        chartPriceCoordinateSnapshot: null,
        ...RESET_REPLAY_STATE,
      };
    });
  },

  openOptionChainTab: (underlying, provider) => {
    set((prev) => {
      const activeTab = prev.chartTabs.find((t) => t.id === prev.activeTabId);
      const rawUnd = underlying || prev.optionChainUnderlying || activeTab?.symbol || 'BTC';
      const targetUnderlying = rawUnd.replace(/USDT|USD|B-|_/g, '').toUpperCase() || 'BTC';
      const targetProvider = normalizeStoredOptionProvider(provider || prev.optionChainProvider);
      const tabTitle = `Option Chain · ${targetUnderlying}`;

      // Check if an option chain tab already exists for this underlying
      const existingTab = prev.chartTabs.find(
        (t) =>
          t.tabType === 'option-chain' &&
          (t.optionChainUnderlying?.toUpperCase() === targetUnderlying.toUpperCase() ||
            t.symbol?.toUpperCase() === targetUnderlying.toUpperCase()),
      );

      if (existingTab) {
        const updatedExistingTabs = prev.chartTabs.map((t) =>
          t.id === existingTab.id ? { ...t, optionChainProvider: targetProvider } : t,
        );
        persistChartTabs(updatedExistingTabs, existingTab.id);
        return {
          activeWorkspace: 'chart',
          chartTabs: updatedExistingTabs,
          activeTabId: existingTab.id,
          selectedSymbol: targetUnderlying,
          isOptionChainOpen: false,
          optionChainUnderlying: targetUnderlying,
          optionChainProvider: targetProvider,
        };
      }

      const newId = `tab-opt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const newTab: ChartTabItem = {
        id: newId,
        title: tabTitle,
        instrumentId: `OPTION:${targetUnderlying}`,
        symbol: targetUnderlying,
        timeframe: '1m',
        chartType: 'candlestick',
        tabType: 'option-chain',
        optionChainUnderlying: targetUnderlying,
        optionChainProvider: targetProvider,
      };

      const updatedTabs = [...prev.chartTabs, newTab];
      persistChartTabs(updatedTabs, newId);

      return {
        activeWorkspace: 'chart',
        chartTabs: updatedTabs,
        activeTabId: newId,
        selectedSymbol: targetUnderlying,
        isOptionChainOpen: false,
        optionChainUnderlying: targetUnderlying,
        optionChainProvider: targetProvider,
      };
    });
  },

  closeChartTab: (tabId) => {
    let didRemoveTab = false;
    set((prev) => {
      if (prev.chartTabs.length <= 1) {
        return prev; // keep at least one tab open
      }
      const closeIndex = prev.chartTabs.findIndex((t) => t.id === tabId);
      if (closeIndex === -1) return prev;
      didRemoveTab = true;

      const updatedTabs = prev.chartTabs.filter((t) => t.id !== tabId);
      const remainingRegularCount = updatedTabs.filter((t) => !isSpecialMultiChartTab(t)).length;
      const currentSlotCount = getMultiChartSlotCount(prev.multiChartLayout);
      const downgradedLayout =
        prev.multiChartLayout !== '1x' && remainingRegularCount < currentSlotCount
          ? remainingRegularCount >= 3
            ? ('3l' as const)
            : remainingRegularCount === 2
              ? ('2h' as const)
              : ('1x' as const)
          : prev.multiChartLayout;
      const layoutPatch =
        downgradedLayout !== prev.multiChartLayout
          ? {
              multiChartLayout: downgradedLayout,
              workspaceLayout: {
                ...prev.workspaceLayout,
                multiChartLayout: downgradedLayout,
              },
            }
          : {};
      let nextActiveId = prev.activeTabId;

      if (prev.activeTabId === tabId) {
        multiChartSyncBus.clearAll();
        // Switch to the previous tab or first tab
        const nextActiveTab = updatedTabs[Math.max(0, closeIndex - 1)];
        nextActiveId = nextActiveTab.id;
        persistChartTabs(updatedTabs, nextActiveId);

        const nextExchange = nextActiveTab.exchange || deriveExchangeFromInstrumentId(nextActiveTab.instrumentId, nextActiveTab.symbol);

        if (nextActiveTab.tabType === 'option-chain') {
          const und = nextActiveTab.optionChainUnderlying || nextActiveTab.symbol || 'BTC';
          return {
            ...layoutPatch,
            chartTabs: updatedTabs,
            activeTabId: nextActiveId,
            activeWorkspace: 'options',
            selectedSymbol: und,
            selectedExchange: nextExchange !== 'ALL' ? nextExchange : prev.selectedExchange,
            optionChainUnderlying: und,
            optionChainProvider: normalizeStoredOptionProvider(nextActiveTab.optionChainProvider || prev.optionChainProvider),
            ...RESET_REPLAY_STATE,
          };
        }

        if (nextActiveTab.tabType === 'scanner') {
          return {
            ...layoutPatch,
            chartTabs: updatedTabs,
            activeTabId: nextActiveId,
            activeWorkspace: 'scanner',
            ...RESET_REPLAY_STATE,
          };
        }

        if (nextActiveTab.tabType === 'journal') {
          return {
            ...layoutPatch,
            chartTabs: updatedTabs,
            activeTabId: nextActiveId,
            activeWorkspace: 'journal',
            ...RESET_REPLAY_STATE,
          };
        }

        if (nextActiveTab.tabType === 'calendar') {
          return {
            ...layoutPatch,
            chartTabs: updatedTabs,
            activeTabId: nextActiveId,
            activeWorkspace: 'calendar',
            ...RESET_REPLAY_STATE,
          };
        }

        if (nextActiveTab.tabType === 'cot') {
          return {
            ...layoutPatch,
            chartTabs: updatedTabs,
            activeTabId: nextActiveId,
            activeWorkspace: 'cot',
            ...RESET_REPLAY_STATE,
          };
        }

        return {
          ...layoutPatch,
          chartTabs: updatedTabs,
          activeTabId: nextActiveId,
          activeWorkspace: 'chart',
          selectedInstrumentId: nextActiveTab.instrumentId,
          selectedSymbol: nextActiveTab.symbol,
          selectedExchange: nextExchange !== 'ALL' ? nextExchange : prev.selectedExchange,
          activeTimeframe: nextActiveTab.timeframe,
          activeChartType: nextActiveTab.chartType,
          candles: [],
          activePythonOverlays: [],
          activePythonMarkers: [],
          candleLoadError: null,
          crosshairData: null,
          selectedDrawingId: null,
          editingDrawingId: null,
          latestLiveCandle: null,
          chartVisiblePriceRange: null,
          chartVisibleLogicalRange: null,
          chartPriceCoordinateSnapshot: null,
          ...RESET_REPLAY_STATE,
        };
      }

      persistChartTabs(updatedTabs, nextActiveId);
      return {
        ...layoutPatch,
        chartTabs: updatedTabs,
      };
    });
    if (didRemoveTab && typeof window !== 'undefined' && window.insiderview?.stream?.releaseOwner) {
      void backendClient.releaseOwnerLeases({ ownerId: `chart-primary:${tabId}` }).catch(() => {});
      void backendClient.releaseOwnerLeases({ ownerId: `chart-slot:${tabId}` }).catch(() => {});
    }
  },

  setActiveChartTab: (tabId) => {
    set((prev) => {
      const targetTab = prev.chartTabs.find((t) => t.id === tabId);
      if (!targetTab) return prev;
      const targetWorkspace =
        targetTab.tabType === 'option-chain'
          ? 'options'
          : targetTab.tabType === 'scanner'
            ? 'scanner'
            : targetTab.tabType === 'journal'
              ? 'journal'
              : targetTab.tabType === 'calendar'
                ? 'calendar'
                : targetTab.tabType === 'cot'
                  ? 'cot'
                  : 'chart';
      if (
        prev.activeTabId === tabId &&
        prev.activeWorkspace === targetWorkspace &&
        (targetWorkspace !== 'chart' || prev.selectedSymbol === targetTab.symbol)
      ) {
        return prev;
      }

      persistChartTabs(prev.chartTabs, tabId);

      const targetExchange = targetTab.exchange || deriveExchangeFromInstrumentId(targetTab.instrumentId, targetTab.symbol);

      if (targetTab.tabType === 'option-chain') {
        const und = targetTab.optionChainUnderlying || targetTab.symbol || 'BTC';
        return {
          ...RESET_REPLAY_STATE,
          activeTabId: tabId,
          activeWorkspace: 'options',
          selectedSymbol: und,
          selectedExchange: targetExchange !== 'ALL' ? targetExchange : prev.selectedExchange,
          optionChainUnderlying: und,
          optionChainProvider: normalizeStoredOptionProvider(targetTab.optionChainProvider || prev.optionChainProvider),
        };
      }

      if (targetTab.tabType === 'scanner') {
        return {
          ...RESET_REPLAY_STATE,
          activeTabId: tabId,
          activeWorkspace: 'scanner',
        };
      }

      if (targetTab.tabType === 'journal') {
        return {
          ...RESET_REPLAY_STATE,
          activeTabId: tabId,
          activeWorkspace: 'journal',
          isPaperBottomPanelOpen: false,
        };
      }

      if (targetTab.tabType === 'calendar') {
        return {
          ...RESET_REPLAY_STATE,
          activeTabId: tabId,
          activeWorkspace: 'calendar',
          isPaperBottomPanelOpen: false,
        };
      }

      if (targetTab.tabType === 'cot') {
        return {
          ...RESET_REPLAY_STATE,
          activeTabId: tabId,
          activeWorkspace: 'cot',
          isPaperBottomPanelOpen: false,
        };
      }

      // Ensure option instrument is in instruments if not present
      let updatedInstruments = prev.instruments;
      const isOption = isOptionSymbolLike(targetTab.symbol, targetTab.instrumentId);
      if (isOption && !prev.instruments.some((i) => i.id === targetTab.instrumentId || i.symbol === targetTab.symbol)) {
        const parsedOpt = parseOptionContract(targetTab.symbol);
        const isIndianOpt = isIndianOptionSymbol(targetTab.symbol, targetTab.instrumentId);
        const optInst: Instrument = {
          id: targetTab.instrumentId,
          symbol: targetTab.symbol,
          displayName: targetTab.symbol,
          assetCategory: 'OPTIONS',
          dataProvider: isIndianOpt ? 'FYERS' : 'COINDCX',
          productType: 'OPTIONS',
          baseCurrency: parsedOpt.underlying || 'BTC',
          quoteCurrency: isIndianOpt ? 'INR' : 'USDT',
          pipSize: isIndianOpt ? 0.05 : 0.1,
          pricePrecision: 2,
          isActive: true,
          feedStatus: 'CONNECTED',
        };
        updatedInstruments = [...prev.instruments, optInst];
      }

      const targetInst =
        updatedInstruments.find((i) => i.id === targetTab.instrumentId) ??
        updatedInstruments.find((i) => i.symbol === targetTab.symbol) ??
        { id: targetTab.instrumentId };
      const exchangeTzSync =
        prev.chartSettings.timezone === 'EXCHANGE'
          ? {
              v2TimezoneSelection: toV2TimezoneSelection(
                'EXCHANGE',
                new Date(),
                resolveExchangeIanaTimezone(targetInst),
              ),
            }
          : {};

      if (
        prev.selectedInstrumentId !== targetTab.instrumentId &&
        prev.windowLinkGroup !== 'NONE'
      ) {
        multiWindowLinkBus.publishSymbolChange({
          linkGroup: prev.windowLinkGroup,
          instrumentId: targetTab.instrumentId,
          symbol: targetTab.symbol,
          timeframe: targetTab.timeframe,
        });
      }

      const restoredScaleSettings =
        targetTab.priceScaleMode || typeof targetTab.autoScale === 'boolean'
          ? {
              chartSettings: sanitizeChartSettings(
                {
                  ...(targetTab.priceScaleMode ? { priceScaleMode: targetTab.priceScaleMode } : {}),
                  ...(typeof targetTab.autoScale === 'boolean'
                    ? { autoScale: targetTab.autoScale }
                    : {}),
                },
                prev.chartSettings,
              ),
            }
          : {};

      multiChartSyncBus.clearAll();
      const switchedInstrumentOrTf =
        prev.selectedInstrumentId !== targetTab.instrumentId ||
        prev.selectedSymbol !== targetTab.symbol ||
        prev.activeTimeframe !== targetTab.timeframe;

      return {
        instruments: updatedInstruments,
        activeTabId: tabId,
        activeWorkspace: 'chart',
        selectedInstrumentId: targetTab.instrumentId,
        selectedSymbol: targetTab.symbol,
        selectedExchange: targetExchange !== 'ALL' ? targetExchange : prev.selectedExchange,
        ...exchangeTzSync,
        ...restoredScaleSettings,
        activeTimeframe: targetTab.timeframe,
        activeChartType: targetTab.chartType,
        ...(switchedInstrumentOrTf
          ? { candles: [], activePythonOverlays: [], activePythonMarkers: [] }
          : {}),
        candleLoadError: null,
        crosshairData: null,
        selectedDrawingId: null,
        editingDrawingId: null,
        latestLiveCandle: null,
        chartVisiblePriceRange: null,
        chartVisibleLogicalRange: null,
        chartPriceCoordinateSnapshot: null,
        ...RESET_REPLAY_STATE,
      };
    });
  },

  reorderChartTabs: (fromIndex, toIndex) => {
    set((prev) => {
      if (
        fromIndex < 0 ||
        fromIndex >= prev.chartTabs.length ||
        toIndex < 0 ||
        toIndex >= prev.chartTabs.length ||
        fromIndex === toIndex
      ) {
        return prev;
      }
      const updatedTabs = [...prev.chartTabs];
      const [movedTab] = updatedTabs.splice(fromIndex, 1);
      updatedTabs.splice(toIndex, 0, movedTab);
      persistChartTabs(updatedTabs, prev.activeTabId);
      return { chartTabs: updatedTabs };
    });
  },

  updateActiveTabInfo: (updates) => {
    set((prev) => {
      const updatedTabs = prev.chartTabs.map((t) =>
        t.id === prev.activeTabId
          ? {
              ...t,
              ...updates,
            }
          : t,
      );
      persistChartTabs(updatedTabs, prev.activeTabId);
      return { chartTabs: updatedTabs };
    });
  },

  openCreateAlertModal: (target) => {
    set((prev) => {
      const activeTab = prev.chartTabs.find((t) => t.id === prev.activeTabId);
      const symbol = target?.symbol ?? activeTab?.symbol ?? prev.selectedSymbol ?? 'BTCUSDT';
      const instrumentId =
        target?.instrumentId ?? activeTab?.instrumentId ?? prev.selectedInstrumentId ?? `BINANCE:SPOT:${symbol}`;
      const price =
        typeof target?.price === 'number' && Number.isFinite(target.price)
          ? target.price
          : prev.latestLiveCandle?.close ?? 0;

      return {
        isCreateAlertModalOpen: true,
        createAlertTarget: {
          symbol,
          instrumentId,
          price,
          drawingId: target?.drawingId,
          sourceKind: target?.sourceKind,
          trendlineAnchor: target?.trendlineAnchor,
        },
      };
    });
  },

  closeCreateAlertModal: () => {
    set({ isCreateAlertModalOpen: false, createAlertTarget: null });
  },

  addPriceAlert: (alertInput) => {
    const nowMs = Date.now();
    const newAlert: PriceAlertItem = {
      id: alertInput.id || `alert-${nowMs}-${Math.random().toString(36).slice(2, 7)}`,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      ...alertInput,
      status: alertInput.status || 'ACTIVE',
      playSound: alertInput.playSound ?? true,
      showToast: alertInput.showToast ?? true,
      soundType: alertInput.soundType || 'thin',
    };

    set((prev) => {
      const updated = capPriceAlerts([newAlert, ...prev.alerts]);
      pruneAlertEvalBaselines(updated);
      persistPriceAlerts(updated);
      return {
        alerts: updated,
        isCreateAlertModalOpen: false,
        createAlertTarget: null,
      };
    });

    return newAlert;
  },

  updatePriceAlert: (id, updates) => {
    if (
      'lastEvaluatedPrice' in updates ||
      'lastEvaluatedBarMs' in updates ||
      'lastEvaluatedIndicatorValue' in updates ||
      'targetPrice' in updates ||
      'condition' in updates ||
      updates.status === 'ACTIVE'
    ) {
      alertEvalBaselineMap.delete(id);
    }
    const nowMs = Date.now();
    set((prev) => {
      const updated = capPriceAlerts(
        prev.alerts.map((a) =>
          a.id === id
            ? {
                ...a,
                ...updates,
                updatedAtMs: Math.max(nowMs, (a.updatedAtMs ?? a.createdAtMs ?? 0) + 1),
              }
            : a,
        ),
      );
      persistPriceAlerts(updated);
      return { alerts: updated };
    });
  },

  deletePriceAlert: (id) => {
    // Stop continuous alarm if this alert triggered it
    alertAudioManager.stopAlarm();
    alertEvalBaselineMap.delete(id);
    set((prev) => {
      const existed = prev.alerts.some((a) => a.id === id);
      const updated = prev.alerts.filter((a) => a.id !== id);
      if (existed && sharedCloudSyncClient.hasActiveSession()) {
        sharedCloudSyncClient.recordLocalDeletion('alert', id, Date.now());
      }
      persistPriceAlerts(updated);
      return {
        alerts: updated,
        activeTriggeredAlertToast:
          prev.activeTriggeredAlertToast?.id === id ? null : prev.activeTriggeredAlertToast,
      };
    });
  },

  clearAllPriceAlerts: () => {
    alertAudioManager.stopAlarm();
    alertEvalBaselineMap.clear();
    const nowMs = Date.now();
    set((prev) => {
      if (prev.alerts.length === 0) return prev;
      if (sharedCloudSyncClient.hasActiveSession()) {
        for (let i = 0; i < prev.alerts.length; i += 1) {
          sharedCloudSyncClient.recordLocalDeletion('alert', prev.alerts[i].id, nowMs);
        }
      }
      persistPriceAlerts([]);
      return {
        alerts: [],
        activeTriggeredAlertToast: null,
      };
    });
  },

  togglePriceAlertStatus: (id) => {
    alertEvalBaselineMap.delete(id);
    const nowMs = Date.now();
    set((prev) => {
      const updated: PriceAlertItem[] = prev.alerts.map((a) => {
        if (a.id !== id) return a;
        const nextStatus: 'ACTIVE' | 'DISABLED' = a.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
        return {
          ...a,
          status: nextStatus,
          updatedAtMs: Math.max(nowMs, (a.updatedAtMs ?? a.createdAtMs ?? 0) + 1),
        };
      });
      persistPriceAlerts(updated);
      return { alerts: updated };
    });
  },

  dismissAlertToast: () => {
    alertAudioManager.stopAlarm();
    set({ activeTriggeredAlertToast: null });
  },

  evaluatePriceAlerts: (instrumentId, currentPrice, currentTimeSec) => {
    if (!Number.isFinite(currentPrice) || currentPrice <= 0) return;
    // Never fire live alerts or Telegram notifications during historical Bar Replay
    if (get().isReplayActive) return;

    const matchesPriceAlert = (alert: PriceAlertItem) => {
      if (alert.status !== 'ACTIVE' || alert.sourceKind?.startsWith('indicator_')) {
        return false;
      }
      return doesAlertMatchInstrument(alert, instrumentId);
    };

    // Fast read-only bailout when zero active price alerts match this instrument
    const preAlerts = get().alerts;
    let hasMatchingAlert = false;
    for (let i = 0; i < preAlerts.length; i += 1) {
      if (matchesPriceAlert(preAlerts[i])) {
        hasMatchingAlert = true;
        break;
      }
    }
    if (!hasMatchingAlert) return;

    const nowMs = Date.now();
    const evalSec =
      typeof currentTimeSec === 'number' && Number.isFinite(currentTimeSec)
        ? currentTimeSec
        : Math.floor(nowMs / 1000);
    const triggeredDispatches: Array<{ alert: PriceAlertItem; detail?: string }> = [];

    set((prev) => {
      if (prev.isReplayActive) return prev;
      let nextAlerts: PriceAlertItem[] | null = null;
      let toastToTrigger: PriceAlertItem | null = null;
      const notificationsAllowed = prev.chartSettings.alertsNotificationsVisible !== false;

      for (let i = 0; i < prev.alerts.length; i += 1) {
        const alert = prev.alerts[i];
        if (!matchesPriceAlert(alert)) {
          continue;
        }

        const baseline = alertEvalBaselineMap.get(alert.id);
        const prevPrice = baseline?.lastEvaluatedPrice ?? alert.lastEvaluatedPrice ?? currentPrice;
        const isTrendline = alert.sourceKind === 'drawing_trendline' && Boolean(alert.trendlineAnchor);
        const target =
          isTrendline && alert.trendlineAnchor
            ? interpolateTrendlinePriceAtTime(alert.trendlineAnchor, evalSec) ?? alert.targetPrice
            : alert.targetPrice;

        // For sloped trendlines, compare signed spread (price - trendline(t)) across ticks against 0
        const prevTarget = baseline?.lastEvaluatedTargetPrice ?? target;
        const isTriggered = isTrendline
          ? checkConditionTriggered(alert.condition, prevPrice - prevTarget, currentPrice - target, 0)
          : checkConditionTriggered(alert.condition, prevPrice, currentPrice, target);
        const lastFiredMs = baseline?.lastTriggeredAtMs ?? alert.triggeredAtMs ?? 0;
        const inRepeatCooldown =
          alert.triggerMode === 'every_time' &&
          lastFiredMs > 0 &&
          nowMs - lastFiredMs < REPEAT_PRICE_ALERT_COOLDOWN_MS;

        if (isTriggered && !inRepeatCooldown) {
          alertEvalBaselineMap.set(alert.id, {
            ...baseline,
            lastEvaluatedPrice: currentPrice,
            lastEvaluatedTargetPrice: target,
            lastTriggeredAtMs: nowMs,
          });
          const nextStatus = alert.triggerMode === 'once' ? 'TRIGGERED' : 'ACTIVE';
          const triggeredAlert: PriceAlertItem = {
            ...alert,
            targetPrice: target,
            status: nextStatus,
            triggeredAtMs: nowMs,
            updatedAtMs: Math.max(nowMs, (alert.updatedAtMs ?? alert.createdAtMs ?? 0) + 1),
            lastEvaluatedPrice: currentPrice,
          };
          if (!nextAlerts) {
            nextAlerts = prev.alerts.slice();
          }
          nextAlerts[i] = triggeredAlert;
          const willRenderModal = alert.showToast !== false && notificationsAllowed;
          if (willRenderModal && !toastToTrigger) {
            toastToTrigger = triggeredAlert;
          }
          triggeredDispatches.push({
            alert: triggeredAlert,
            detail: isTrendline ? `Trendline @ ${target.toFixed(2)}` : undefined,
          });
          if (alert.playSound) {
            try {
              if (willRenderModal) {
                alertAudioManager.startContinuousAlarm(alert.soundType || 'bell', 60000);
              } else {
                // Never start an unstoppable 60s alarm when the toast/mute UI will not render!
                alertAudioManager.playChime(alert.soundType || 'bell');
              }
            } catch {}
          }
        } else {
          alertEvalBaselineMap.set(alert.id, {
            ...baseline,
            lastEvaluatedPrice: currentPrice,
            lastEvaluatedTargetPrice: target,
          });
        }
      }

      if (!nextAlerts) return prev;
      const bounded = capPriceAlerts(nextAlerts);
      persistPriceAlerts(bounded);

      return {
        alerts: bounded,
        activeTriggeredAlertToast: toastToTrigger ?? prev.activeTriggeredAlertToast,
      };
    });

    if (triggeredDispatches.length > 0) {
      const tgConfig = get().telegramAlertConfig;
      for (const item of triggeredDispatches) {
        void dispatchAlertNotifications(item.alert, currentPrice, tgConfig, item.detail);
      }
    }
  },

  evaluateIndicatorAlerts: (instrumentId, candles) => {
    if (!Array.isArray(candles) || candles.length < 3) return;
    // Never fire live indicator alerts during historical Bar Replay
    if (get().isReplayActive) return;

    const matchesIndicatorAlert = (alert: PriceAlertItem) => {
      if (alert.status !== 'ACTIVE' || !alert.sourceKind?.startsWith('indicator_')) {
        return false;
      }
      return doesAlertMatchInstrument(alert, instrumentId);
    };

    const preAlerts = get().alerts;
    let hasMatchingIndicatorAlert = false;
    for (let i = 0; i < preAlerts.length; i += 1) {
      if (matchesIndicatorAlert(preAlerts[i])) {
        hasMatchingIndicatorAlert = true;
        break;
      }
    }
    if (!hasMatchingIndicatorAlert) return;

    const nowMs = Date.now();
    const lastCandle = candles[candles.length - 1];
    const barMs = lastCandle.openTimeMs;
    const currentPrice = lastCandle.close;
    const triggeredDispatches: Array<{ alert: PriceAlertItem; detail?: string }> = [];

    set((prev) => {
      if (prev.isReplayActive) return prev;
      let nextAlerts: PriceAlertItem[] | null = null;
      let toastToTrigger: PriceAlertItem | null = null;
      const notificationsAllowed = prev.chartSettings.alertsNotificationsVisible !== false;

      for (let i = 0; i < prev.alerts.length; i += 1) {
        const alert = prev.alerts[i];
        if (!matchesIndicatorAlert(alert)) continue;

        const baseline = alertEvalBaselineMap.get(alert.id);
        // Bar-level dedup keyed strictly on bar openTimeMs (immune to local clock skew)
        if (baseline?.lastTriggeredBarMs === barMs) {
          continue;
        }
        const prevBarMs = baseline?.lastEvaluatedBarMs ?? alert.lastEvaluatedBarMs;
        if (prevBarMs === barMs && alert.triggeredAtMs && alert.triggeredAtMs >= barMs) {
          continue;
        }

        const baselineVal = baseline?.lastEvaluatedIndicatorValue ?? alert.lastEvaluatedIndicatorValue;
        const alertForEval =
          baselineVal !== alert.lastEvaluatedIndicatorValue
            ? { ...alert, lastEvaluatedIndicatorValue: baselineVal }
            : alert;
        // Bound non-VWAP indicator computation window for fast live-tick evaluation
        const evalSlice =
          alert.sourceKind === 'indicator_vwap' || candles.length <= 320
            ? candles
            : candles.slice(candles.length - Math.max(320, (alert.indicatorPeriod ?? 14) * 8));
        const evaluation = evaluateIndicatorAlertCondition(alertForEval, evalSlice);
        if (evaluation.currentValue === null) continue;

        alertEvalBaselineMap.set(alert.id, {
          lastEvaluatedPrice: currentPrice,
          lastEvaluatedBarMs: barMs,
          lastEvaluatedIndicatorValue: evaluation.currentValue,
          lastTriggeredAtMs: evaluation.triggered ? nowMs : baseline?.lastTriggeredAtMs,
          lastTriggeredBarMs: evaluation.triggered ? barMs : baseline?.lastTriggeredBarMs,
        });

        if (evaluation.triggered) {
          const nextStatus = alert.triggerMode === 'once' ? 'TRIGGERED' : 'ACTIVE';
          const triggeredAlert: PriceAlertItem = {
            ...alert,
            status: nextStatus,
            triggeredAtMs: nowMs,
            updatedAtMs: Math.max(nowMs, (alert.updatedAtMs ?? alert.createdAtMs ?? 0) + 1),
            lastEvaluatedPrice: currentPrice,
            lastEvaluatedBarMs: barMs,
            lastEvaluatedIndicatorValue: evaluation.currentValue,
            message: alert.message || `${alert.displayName}: ${evaluation.detail}`,
          };
          if (!nextAlerts) {
            nextAlerts = prev.alerts.slice();
          }
          nextAlerts[i] = triggeredAlert;
          const willRenderModal = alert.showToast !== false && notificationsAllowed;
          if (willRenderModal && !toastToTrigger) {
            toastToTrigger = triggeredAlert;
          }
          triggeredDispatches.push({ alert: triggeredAlert, detail: evaluation.detail });
          if (alert.playSound) {
            try {
              if (willRenderModal) {
                alertAudioManager.startContinuousAlarm(alert.soundType || 'bell', 60000);
              } else {
                alertAudioManager.playChime(alert.soundType || 'bell');
              }
            } catch {}
          }
        }
      }

      if (!nextAlerts) return prev;
      const bounded = capPriceAlerts(nextAlerts);
      persistPriceAlerts(bounded);

      return {
        alerts: bounded,
        activeTriggeredAlertToast: toastToTrigger ?? prev.activeTriggeredAlertToast,
      };
    });

    if (triggeredDispatches.length > 0) {
      const tgConfig = get().telegramAlertConfig;
      for (const item of triggeredDispatches) {
        void dispatchAlertNotifications(item.alert, currentPrice, tgConfig, item.detail);
      }
    }
  },

  addUnifiedAlert: (alert) => {
    set((prev) => {
      if (prev.unifiedAlerts.some((a) => a.id === alert.id)) {
        return prev;
      }
      const updated = [alert, ...prev.unifiedAlerts].slice(0, 500);
      return {
        unifiedAlerts: updated,
        activeUnifiedAlertToast: alert,
      };
    });
  },

  dismissUnifiedAlert: (alertId) => {
    set((prev) => ({
      unifiedAlerts: prev.unifiedAlerts.map((a) =>
        a.id === alertId ? { ...a, lifecycleState: 'DISMISSED' as const } : a
      ),
      activeUnifiedAlertToast:
        prev.activeUnifiedAlertToast?.id === alertId ? null : prev.activeUnifiedAlertToast,
    }));
  },

  acknowledgeUnifiedAlert: (alertId) => {
    set((prev) => ({
      unifiedAlerts: prev.unifiedAlerts.map((a) =>
        a.id === alertId ? { ...a, lifecycleState: 'ACKNOWLEDGED' as const } : a
      ),
    }));
  },

  clearAllUnifiedAlerts: () => {
    set({ unifiedAlerts: [], activeUnifiedAlertToast: null });
  },

  navigateToAlertChart: (alert) => {
    const symbolOrId = alert.instrumentId || alert.symbol;
    get().setSelectedSymbol(symbolOrId);
    get().dismissUnifiedAlert(alert.id);
    set({ inspectedAlertEvent: alert });
  },


  setActiveWorkspace: (activeWorkspace) =>
    set((prev) => {
      if (activeWorkspace === 'options') {
        const activeInst = prev.instruments.find((i) => i.id === prev.selectedInstrumentId);
        const instProv = (activeInst?.dataProvider || '').toUpperCase();
        const idAndSym = activeInst ? `${activeInst.id} ${activeInst.symbol} ${activeInst.providerSymbol || ''}`.toUpperCase() : '';
        const isBse = idAndSym.includes('BSE:') || idAndSym.includes('SENSEX') || idAndSym.includes('BANKEX');
        const isNse = Boolean(activeInst && (instProv === 'FYERS' || idAndSym.includes('NSE:')) && !isBse);

        const cleanNse = isNse
          ? (activeInst!.baseCurrency || activeInst!.symbol || 'NIFTY').toUpperCase().replace(/\s+/g, '')
          : '';
        const targetUnderlying = isNse
          ? (cleanNse === 'NIFTY50' ? 'NIFTY' : cleanNse === 'NIFTYBANK' ? 'BANKNIFTY' : cleanNse || 'NIFTY')
          : (prev.optionChainUnderlying || 'BTC').replace(/USDT|USD|B-|_/g, '').toUpperCase() || 'BTC';
        const targetProvider = isNse
          ? 'NSE'
          : normalizeStoredOptionProvider(prev.optionChainProvider);

        const existingOptTab = prev.chartTabs.find(
          (t) =>
            t.tabType === 'option-chain' &&
            (t.optionChainUnderlying?.toUpperCase() === targetUnderlying ||
              t.symbol?.toUpperCase() === targetUnderlying) &&
            (normalizeStoredOptionProvider(t.optionChainProvider) === targetProvider),
        );

        let nextTabs = prev.chartTabs;
        let nextActiveTabId = prev.activeTabId;
        if (existingOptTab) {
          nextActiveTabId = existingOptTab.id;
        } else {
          const newId = `tab-opt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const newTab: ChartTabItem = {
            id: newId,
            title: `Option Chain · ${targetUnderlying}`,
            instrumentId: `OPTION:${targetUnderlying}`,
            symbol: targetUnderlying,
            timeframe: '1m',
            chartType: 'candlestick',
            tabType: 'option-chain',
            optionChainUnderlying: targetUnderlying,
            optionChainProvider: targetProvider,
          };
          nextTabs = [...prev.chartTabs, newTab];
          nextActiveTabId = newId;
        }
        persistChartTabs(nextTabs, nextActiveTabId);

        return {
          activeWorkspace,
          chartTabs: nextTabs,
          activeTabId: nextActiveTabId,
          optionChainProvider: targetProvider,
          optionChainUnderlying: targetUnderlying,
          ...(isNse ? { optionChainExpiry: '' } : {}),
        };
      }
      if (activeWorkspace === 'scanner') {
        const existingScannerTab = prev.chartTabs.find((t) => t.tabType === 'scanner');
        if (existingScannerTab) {
          persistChartTabs(prev.chartTabs, existingScannerTab.id);
          return {
            activeWorkspace: 'scanner',
            activeTabId: existingScannerTab.id,
            isPaperBottomPanelOpen: false,
          };
        }
        const newId = `tab-scan-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const newTab: ChartTabItem = {
          id: newId,
          title: 'Scanner',
          instrumentId: 'SCANNER',
          symbol: 'SCANNER',
          timeframe: '1m',
          chartType: 'candlestick',
          tabType: 'scanner',
        };
        const nextTabs = [...prev.chartTabs, newTab];
        persistChartTabs(nextTabs, newId);
        return {
          activeWorkspace: 'scanner',
          chartTabs: nextTabs,
          activeTabId: newId,
          isPaperBottomPanelOpen: false,
        };
      }
      if (activeWorkspace === 'journal') {
        const existingJournalTab = prev.chartTabs.find((t) => t.tabType === 'journal');
        if (existingJournalTab) {
          persistChartTabs(prev.chartTabs, existingJournalTab.id);
          return {
            activeWorkspace: 'journal',
            activeTabId: existingJournalTab.id,
            isPaperBottomPanelOpen: false,
          };
        }
        const newId = `tab-journal-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const newTab: ChartTabItem = {
          id: newId,
          title: 'Trading Journal',
          instrumentId: 'JOURNAL',
          symbol: 'JOURNAL',
          timeframe: '1D',
          chartType: 'candlestick',
          tabType: 'journal',
        };
        const nextTabs = [...prev.chartTabs, newTab];
        persistChartTabs(nextTabs, newId);
        return {
          activeWorkspace: 'journal',
          chartTabs: nextTabs,
          activeTabId: newId,
          isPaperBottomPanelOpen: false,
        };
      }
      if (activeWorkspace === 'calendar') {
        const existingCalTab = prev.chartTabs.find((t) => t.tabType === 'calendar');
        if (existingCalTab) {
          persistChartTabs(prev.chartTabs, existingCalTab.id);
          return {
            activeWorkspace: 'calendar',
            activeTabId: existingCalTab.id,
            isPaperBottomPanelOpen: false,
          };
        }
        const newId = `tab-calendar-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const newTab: ChartTabItem = {
          id: newId,
          title: 'Economic Calendar',
          instrumentId: 'CALENDAR',
          symbol: 'CALENDAR',
          timeframe: '1D',
          chartType: 'candlestick',
          tabType: 'calendar',
        };
        const nextTabs = [...prev.chartTabs, newTab];
        persistChartTabs(nextTabs, newId);
        return {
          activeWorkspace: 'calendar',
          chartTabs: nextTabs,
          activeTabId: newId,
          isPaperBottomPanelOpen: false,
        };
      }
      if (activeWorkspace === 'cot') {
        const existingCotTab = prev.chartTabs.find((t) => t.tabType === 'cot');
        if (existingCotTab) {
          persistChartTabs(prev.chartTabs, existingCotTab.id);
          return {
            activeWorkspace: 'cot',
            activeTabId: existingCotTab.id,
            isPaperBottomPanelOpen: false,
          };
        }
        const newId = `tab-cot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const newTab: ChartTabItem = {
          id: newId,
          title: 'COT Report',
          instrumentId: 'COT',
          symbol: 'COT',
          timeframe: '1W',
          chartType: 'candlestick',
          tabType: 'cot',
        };
        const nextTabs = [...prev.chartTabs, newTab];
        persistChartTabs(nextTabs, newId);
        return {
          activeWorkspace: 'cot',
          chartTabs: nextTabs,
          activeTabId: newId,
          isPaperBottomPanelOpen: false,
        };
      }
      if (activeWorkspace === 'chart') {
        const isSpecialTab = (t?: ChartTabItem) =>
          t?.tabType === 'journal' ||
          t?.tabType === 'calendar' ||
          t?.tabType === 'cot' ||
          t?.tabType === 'option-chain' ||
          t?.tabType === 'scanner';
        const currentTab = prev.chartTabs.find((t) => t.id === prev.activeTabId);
        if (!currentTab || isSpecialTab(currentTab)) {
          const firstChartTab = prev.chartTabs.find((t) => !isSpecialTab(t));
          if (firstChartTab) {
            persistChartTabs(prev.chartTabs, firstChartTab.id);
            return {
              activeWorkspace: 'chart',
              activeTabId: firstChartTab.id,
              selectedInstrumentId: firstChartTab.instrumentId,
              selectedSymbol: firstChartTab.symbol,
              activeTimeframe: firstChartTab.timeframe,
              activeChartType: firstChartTab.chartType,
            };
          }
          const invalidPlaceholderSyms = new Set(['COT', 'CALENDAR', 'JOURNAL', 'SCANNER']);
          const prevSymClean = (prev.selectedSymbol || '').trim().toUpperCase();
          const fallbackSymbol =
            prevSymClean && !invalidPlaceholderSyms.has(prevSymClean) ? prev.selectedSymbol : 'BTCUSDT';
          const prevIdClean = (prev.selectedInstrumentId || '').trim().toUpperCase();
          const fallbackInstId =
            prevIdClean && !invalidPlaceholderSyms.has(prevIdClean)
              ? prev.selectedInstrumentId
              : `BINANCE:SPOT:${fallbackSymbol}`;
          const fallbackTf = prev.activeTimeframe || '1h';
          const fallbackType = prev.activeChartType || 'candlestick';
          const fallbackId = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const fallbackTab: ChartTabItem = {
            id: fallbackId,
            title: `${fallbackSymbol} · ${fallbackTf}`,
            instrumentId: fallbackInstId,
            symbol: fallbackSymbol,
            exchange: deriveExchangeFromInstrumentId(fallbackInstId, fallbackSymbol),
            timeframe: fallbackTf,
            chartType: fallbackType,
            tabType: 'chart',
          };
          const nextTabs = [...prev.chartTabs, fallbackTab];
          persistChartTabs(nextTabs, fallbackId);
          return {
            activeWorkspace: 'chart',
            chartTabs: nextTabs,
            activeTabId: fallbackId,
            selectedInstrumentId: fallbackInstId,
            selectedSymbol: fallbackSymbol,
            activeTimeframe: fallbackTf,
            activeChartType: fallbackType,
          };
        }
      }
      return { activeWorkspace };
    }),
  updateScannerPreferences: (partial) =>
    set((prev) => {
      const next = sanitizeScannerPreferences(
        {
          activeTool: partial.activeTool ?? prev.scannerPreferences.activeTool,
          strikePicker: partial.strikePicker
            ? { ...prev.scannerPreferences.strikePicker, ...partial.strikePicker }
            : prev.scannerPreferences.strikePicker,
          nseMovers: partial.nseMovers
            ? { ...prev.scannerPreferences.nseMovers, ...partial.nseMovers }
            : prev.scannerPreferences.nseMovers,
          optionWalls: partial.optionWalls
            ? { ...prev.scannerPreferences.optionWalls, ...partial.optionWalls }
            : prev.scannerPreferences.optionWalls,
          fiiDii: partial.fiiDii
            ? { ...prev.scannerPreferences.fiiDii, ...partial.fiiDii }
            : prev.scannerPreferences.fiiDii,
          sectorRotation: partial.sectorRotation
            ? { ...prev.scannerPreferences.sectorRotation, ...partial.sectorRotation }
            : prev.scannerPreferences.sectorRotation,
          foBuildup: partial.foBuildup
            ? { ...prev.scannerPreferences.foBuildup, ...partial.foBuildup }
            : prev.scannerPreferences.foBuildup,
          delivery: partial.delivery
            ? { ...prev.scannerPreferences.delivery, ...partial.delivery }
            : prev.scannerPreferences.delivery,
          foBan: partial.foBan
            ? { ...prev.scannerPreferences.foBan, ...partial.foBan }
            : prev.scannerPreferences.foBan,
          eventCalendar: partial.eventCalendar
            ? { ...prev.scannerPreferences.eventCalendar, ...partial.eventCalendar }
            : prev.scannerPreferences.eventCalendar,
          strategyPayoff: partial.strategyPayoff
            ? { ...prev.scannerPreferences.strategyPayoff, ...partial.strategyPayoff }
            : prev.scannerPreferences.strategyPayoff,
          orderflow: partial.orderflow
            ? { ...prev.scannerPreferences.orderflow, ...partial.orderflow }
            : prev.scannerPreferences.orderflow,
        },
        prev.scannerPreferences,
      );
      persistScannerPreferences(next);
      return { scannerPreferences: next };
    }),


  setScanners: (scanners) => set({ scanners }),

  setScannerStatus: (status) =>
    set((prev) => ({
      scannerStatuses: {
        ...prev.scannerStatuses,
        [status.scanner_id]: status,
      },
    })),
  setAllScannerStatuses: (statuses) =>
    set(() => {
      const map: Record<string, ScannerRuntimeStatus> = {};
      for (const st of statuses) {
        map[st.scanner_id] = st;
      }
      return { scannerStatuses: map };
    }),

  setSelectedScannerId: (selectedScannerId) => set({ selectedScannerId }),

  setScannerConfigToEdit: (scannerConfigToEdit) => set({ scannerConfigToEdit }),

  setInspectedAlertEvent: (inspectedAlertEvent) => set({ inspectedAlertEvent }),

});
