import { sharedCloudSyncClient } from '../../services/cloudSyncClient';
import { resolveExchangeIanaTimezone, toChartTimezoneId, toV2TimezoneSelection } from '../../utils/timezones';
import { v2Bridge } from '../../services/v2-bridge';
import { isCandleMatchingChart, resolveActiveInstrument } from '../../utils/live-price';
import { isOptionSymbolLike } from '../../services/trading/OptionPricingEngine';
import type { TimezoneDisplaySelection } from '@v2/index';
import {
  type ChartSettings,
  type ChartSettingsTemplate,
  type ChartTabItem,
  type ChartType,
  type ExchangeFilter,
  type InstrumentTickerSnapshot,
  type PythonScriptDefinition,
  type Timeframe,
  type WorkspaceLayoutSettings,
  type MultiChartLayoutMode,
  DEFAULT_VOLUME_PROFILE_SETTINGS,
  DEFAULT_FRVP_SETTINGS,
  DEFAULT_SVP_SETTINGS,
  DEFAULT_AVP_SETTINGS,
  DEFAULT_ADP_SETTINGS,
  DEFAULT_FRDP_SETTINGS,
  DEFAULT_VDP_SETTINGS,
  DEFAULT_MARKET_PROFILE_SETTINGS,
} from '../../types/market';
import { buildIntraBarTicks, type ReplayGranularity } from '../../utils/tickReplayEngine';
import { multiChartSyncBus } from '../../utils/multiChartSyncBus';
import { DEFAULT_HOTKEY_BINDINGS, normalizeComboString, type HotkeyBindingMap } from '../../utils/hotkeyManager';
import { multiWindowLinkBus } from '../../utils/multiWindowLinkBus';
import { snapshotsNearlyEqual, type PriceCoordinateSnapshot } from '../../chart-engine/price-coordinate-contract';
import { DEFAULT_CHART_SETTINGS, areChartSettingsEqual, sanitizeChartSettings } from '../../chart-engine/chart-settings';
import { DEFAULT_FOOTPRINT_SETTINGS, sanitizeFootprintSettings } from '../../chart-engine/footprint';
import type {
  MultiChartSyncConfig,
  AppState,
  StoreSet,
  StoreGet,
} from '../types';
import {
  DEFAULT_WORKSPACE_LAYOUT,
  createDefaultChartTab,
  persistChartTabs,
  capLogicalRangesRecord,
  persistStoredCustomScripts,
  clearUiSessionSnapshot,
  PAPER_BUYSELL_WIDGET_STORAGE_KEY,
  PAPER_HISTORICAL_LEVELS_STORAGE_KEY,
  TRADING_SHOW_BUYSELL_STORAGE_KEY,
  LARGE_ORDER_BUBBLES_HIDDEN_STORAGE_KEY,
  persistUserScopedBoolPref,
  clearUserScopedBoolPref,
  DEFAULT_WATCHLISTS,
  DEFAULT_WATCHLIST_VIEW_PREFS,
  DEFAULT_INDICATORS,
  normalizeStoredOptionProvider,
  readSavedUiStyle,
} from '../storageHelpers';
import {
  DEFAULT_SCANNER_PREFERENCES,
  cloneScannerPreferences,
  mergeHydratedScannerAndWorkspace,
  DEFAULT_USER_WORKSPACE_PREFERENCES,
  sanitizeWatchlistViewPrefs,
  sanitizeDrawingToolDefaults,
  sanitizeDrawingTemplates,
  sanitizeUserDrawings,
  mergeSameUserHydratedDrawings,
  sanitizeChartTemplates,
  normalizeVolumeProfilePocColor,
  sanitizeUserWorkspacePreferences,
  sanitizeWorkspaceLayout,
  hydrateChartAndLayoutWithBuySellPersistence,
} from '../sanitizers';
import {
  UI_LIVE_ORDER_IN_FLIGHT,
  UI_LIVE_ORDER_RECENT,
  UI_LIVE_CLOSE_IN_FLIGHT,
  buildTickerSnapshot,
  areTickerSnapshotsEqual,
  collectProtectedTickerKeys,
  mergeBoundedTickerSnapshots,
  hasPaperEvaluationTargetsForTick,
} from '../tradingHelpers';

export type ChartSessionAuthSlice = Pick<
  AppState,
  | 'setV2FeedStatus'
  | 'setV2RightPanel'
  | 'setV2TimezoneSelection'
  | 'setOneClickRequireConfirmation'
  | 'setBackendStatus'
  | 'setConnectionState'
  | 'setInstruments'
  | 'setSelectedInstrument'
  | 'setSelectedSymbol'
  | 'setCategoryFilter'
  | 'setSearchQuery'
  | 'setIsRefreshingCatalog'
  | 'setActiveTimeframe'
  | 'setActiveChartType'
  | 'toggleCandleVisibility'
  | 'setCandleVisibility'
  | 'setCandlesAndGaps'
  | 'setCandleLoadError'
  | 'setIsLoadingCandles'
  | 'startReplaySelect'
  | 'cancelReplaySelect'
  | 'setReplayCutIndex'
  | 'stepReplayForward'
  | 'stepReplayBackward'
  | 'toggleReplayPlay'
  | 'setReplaySpeed'
  | 'setReplayGranularity'
  | 'setReplayTicksPerBar'
  | 'exitReplay'
  | 'setMultiChartSync'
  | 'setWindowLinkGroup'
  | 'applyRemoteLinkedSymbol'
  | 'setHotkeysEnabled'
  | 'setHotkeyBinding'
  | 'resetHotkeyBindings'
  | 'setHotkeyModalOpen'
  | 'setCrosshairData'
  | 'setChartVisiblePriceRange'
  | 'setChartPriceCoordinateSnapshot'
  | 'setChartVisibleLogicalRange'
  | 'updateChartSettings'
  | 'resetChartSettings'
  | 'updateMarketProfileSettings'
  | 'resetMarketProfileSettings'
  | 'toggleMarketProfile'
  | 'openMarketProfileSettingsModal'
  | 'closeMarketProfileSettingsModal'
  | 'updateFootprintSettings'
  | 'resetFootprintSettings'
  | 'toggleFootprintMode'
  | 'updateVolumeProfileSettings'
  | 'toggleVolumeProfile'
  | 'updateFRVPSettings'
  | 'toggleFRVP'
  | 'updateSVPSettings'
  | 'toggleSVP'
  | 'updateAVPSettings'
  | 'toggleAVP'
  | 'updateADPSettings'
  | 'updateFRDPSettings'
  | 'updateVDPSettings'
  | 'toggleVDP'
  | 'openDeltaProfileSettingsModal'
  | 'closeDeltaProfileSettingsModal'
  | 'openFRVPSettingsModal'
  | 'closeFRVPSettingsModal'
  | 'saveChartTemplate'
  | 'applyChartTemplate'
  | 'renameChartTemplate'
  | 'deleteChartTemplate'
  | 'setSettingsModalOpen'
  | 'setZenMode'
  | 'toggleZenMode'
  | 'setCommandPaletteOpen'
  | 'toggleCommandPalette'
  | 'setIndicatorsModalOpen'
  | 'openOptionChain'
  | 'closeOptionChain'
  | 'setOptionChainUnderlying'
  | 'setOptionChainExpiry'
  | 'setOptionChainProvider'
  | 'setExnessSettingsModalOpen'
  | 'setFyersSettingsModalOpen'
  | 'setUpdateModalOpen'
  | 'setUpdaterState'
  | 'dismissUpdateBanner'
  | 'setAboutModalOpen'
  | 'setPythonStudioOpen'
  | 'openPythonStudioWithDraft'
  | 'setCustomScriptPanelWidth'
  | 'upsertCustomScript'
  | 'removeCustomScript'
  | 'setAiAssistantOpen'
  | 'setAiAssistantPanelWidth'
  | 'setActivePythonOverlay'
  | 'removeActivePythonOverlay'
  | 'clearActivePythonOverlays'
  | 'bumpProviderConfigVersion'
  | 'setSymbolSearchModalOpen'
  | 'openHeaderSearch'
  | 'closeHeaderSearch'
  | 'setStreamStatus'
  | 'recordLiveCandleUpdate'
  | 'setTickerSnapshot'
  | 'setBatchTickerSnapshots'
  | 'setWorkspaceLayout'
  | 'setMultiChartLayout'
  | 'setWatchlistWidth'
  | 'toggleWatchlistCollapsed'
  | 'setLeftPanelWidth'
  | 'toggleLeftPanelCollapsed'
  | 'setAuthChecking'
  | 'applyWorkspaceFromServer'
  | 'setAuthenticatedSession'
  | 'setLegacyImportAvailable'
  | 'clearAuthSessionAndResetWorkspace'
>;

export const createChartSessionAuthSlice = (set: StoreSet, get: StoreGet): ChartSessionAuthSlice => ({
  setV2FeedStatus: (v2FeedStatus) => set({ v2FeedStatus }),
  setV2RightPanel: (v2RightPanel) => set({ v2RightPanel }),
  setV2TimezoneSelection: (v2TimezoneSelection) =>
    set((prev) => {
      const mappedTz = toChartTimezoneId(v2TimezoneSelection);
      if (mappedTz && mappedTz !== prev.chartSettings.timezone) {
        return {
          v2TimezoneSelection,
          chartSettings: {
            ...prev.chartSettings,
            timezone: mappedTz,
          },
        };
      }
      return { v2TimezoneSelection };
    }),
  setOneClickRequireConfirmation: (oneClickRequireConfirmation) => set({ oneClickRequireConfirmation }),

  setBackendStatus: (status) =>
    set({
      backendStatus: status,
      connectionState: status.state,
    }),

  setConnectionState: (state, errorMessage = null) =>
    set((prev) => ({
      connectionState: state,
      backendStatus: prev.backendStatus
        ? { ...prev.backendStatus, state, errorMessage }
        : {
            state,
            port: null,
            uptimeSeconds: null,
            database: null,
            lastCheckedAt: new Date().toISOString(),
            errorMessage,
          },
    })),

  setInstruments: (instruments) =>
    set((prev) => {
      // Preserve any dynamically added OPTION instruments from prev.instruments
      const dynamicOptions = prev.instruments.filter(
        (i) => i.id?.startsWith('OPTION:') || i.assetCategory === 'OPTIONS' || i.productType === 'OPTIONS',
      );
      const merged = [...instruments];
      for (const opt of dynamicOptions) {
        if (!merged.some((i) => i.id === opt.id || i.symbol === opt.symbol)) {
          merged.push(opt);
        }
      }

      const activeTab = prev.chartTabs.find((t) => t.id === prev.activeTabId);
      const targetId = activeTab?.instrumentId || prev.selectedInstrumentId;
      const targetSym = activeTab?.symbol || prev.selectedSymbol;

      const currentMatch =
        merged.find((i) => i.id && i.id === targetId) ||
        merged.find((i) => i.symbol === targetSym) ||
        merged.find((i) => i.id && i.id === prev.selectedInstrumentId) ||
        merged.find((i) => i.symbol === prev.selectedSymbol);

      // If the current tab or selection is an Option contract or has a valid symbol, PRESERVE IT and NEVER fall back to instruments[0]!
      const isOptionOrDerived =
        isOptionSymbolLike(targetSym, targetId) ||
        targetSym?.includes('-');
      if ((isOptionOrDerived || currentMatch) && targetSym) {
        const nextInstId = currentMatch?.id ?? targetId ?? prev.selectedInstrumentId;
        const nextSym = currentMatch?.symbol ?? targetSym;
        const sameList =
          merged.length === prev.instruments.length &&
          merged.every((inst, idx) => {
            const old = prev.instruments[idx];
            return (
              old &&
              old.id === inst.id &&
              old.symbol === inst.symbol &&
              old.feedStatus === inst.feedStatus &&
              old.isActive === inst.isActive &&
              old.pipSize === inst.pipSize
            );
          });
        if (sameList && prev.selectedInstrumentId === nextInstId && prev.selectedSymbol === nextSym) {
          return prev;
        }
        return {
          instruments: sameList ? prev.instruments : merged,
          selectedInstrumentId: nextInstId,
          selectedSymbol: nextSym,
        };
      }

      const fallback = currentMatch ?? (prev.selectedSymbol ? null : merged[0]);
      const nextInstId =
        currentMatch?.id ?? currentMatch?.symbol ?? prev.selectedInstrumentId ?? fallback?.id;
      const nextSym = currentMatch ? currentMatch.symbol : (prev.selectedSymbol || fallback?.symbol || 'BTCUSDT');
      const sameList =
        merged.length === prev.instruments.length &&
        merged.every((inst, idx) => {
          const old = prev.instruments[idx];
          return (
            old &&
            old.id === inst.id &&
            old.symbol === inst.symbol &&
            old.feedStatus === inst.feedStatus &&
            old.isActive === inst.isActive
          );
        });
      if (sameList && prev.selectedInstrumentId === nextInstId && prev.selectedSymbol === nextSym) {
        return prev;
      }

      return {
        instruments: sameList ? prev.instruments : merged,
        selectedInstrumentId: nextInstId,
        selectedSymbol: nextSym,
      };
    }),

  setSelectedInstrument: (instrument) =>
    set((prev) => {
      const instId = instrument.id ?? instrument.symbol;
      const symb = instrument.symbol;
      const rawProvider = (instrument.dataProvider || '').toUpperCase();
      const mappedExchange: ExchangeFilter =
        rawProvider === 'BINANCE' || rawProvider.startsWith('BINANCE_')
          ? 'BINANCE'
          : rawProvider === 'COINDCX' || rawProvider.startsWith('COINDCX_') || rawProvider === 'DERIBIT'
            ? 'COINDCX'
            : rawProvider === 'EXNESS' || rawProvider === 'EXNESS_API'
              ? 'EXNESS_API'
              : rawProvider === 'FYERS'
                ? 'FYERS'
                : prev.selectedExchange;

      const slotCount = prev.multiChartLayout === '4x' ? 4 : prev.multiChartLayout === '1x' ? 1 : 2;
      const syncAllSlots = prev.multiChartLayout !== '1x' && prev.multiChartSync.symbol;
      const updatedTabs = prev.chartTabs.map((t, idx) =>
        (t.id === prev.activeTabId || (syncAllSlots && idx < slotCount)) &&
        t.tabType !== 'option-chain' &&
        t.tabType !== 'scanner'
          ? {
              ...t,
              instrumentId: instId,
              symbol: symb,
              exchange: mappedExchange,
              title: `${symb} · ${t.timeframe}`,
            }
          : t,
      );
      persistChartTabs(updatedTabs, prev.activeTabId);
      const instrumentChanged = prev.selectedInstrumentId !== instId;
      if (instrumentChanged && prev.windowLinkGroup !== 'NONE') {
        multiWindowLinkBus.publishSymbolChange({
          linkGroup: prev.windowLinkGroup,
          instrumentId: instId,
          symbol: symb,
        });
      }
      const shouldRegisterInstrument = !prev.instruments.some(
        (i) => i.id === instId || i.symbol === symb,
      );
      const exchangeTzSync =
        prev.chartSettings.timezone === 'EXCHANGE'
          ? {
              v2TimezoneSelection: toV2TimezoneSelection(
                'EXCHANGE',
                new Date(),
                resolveExchangeIanaTimezone(instrument),
              ),
            }
          : {};
      return {
        instruments: shouldRegisterInstrument ? [...prev.instruments, instrument] : prev.instruments,
        selectedInstrumentId: instId,
        selectedSymbol: symb,
        selectedExchange: mappedExchange !== 'ALL' ? mappedExchange : prev.selectedExchange,
        chartTabs: updatedTabs,
        ...exchangeTzSync,
        candles: instrumentChanged ? [] : prev.candles,
        candleLoadError: null,
        crosshairData: null,
        latestLiveCandle: null,
        chartVisiblePriceRange: null,
        chartVisibleLogicalRange: null,
        chartPriceCoordinateSnapshot: null,
        isReplayActive: false,
        isReplaySelecting: false,
        isReplayPlaying: false,
        replayCutIndex: 0,
        replayTickIndex: 0,
        replayCurrentTicks: [],
        replayFullCandles: [],
      };
    }),

  setSelectedSymbol: (symbolOrId) =>
    set((prev) => {
      const normalized = symbolOrId.trim().toUpperCase();
      const matched =
        prev.instruments.find((i) => (i.id ?? '').toUpperCase() === normalized) ||
        prev.instruments.find(
          (i) => i.symbol.toUpperCase() === normalized && i.dataProvider === 'FYERS',
        ) ||
        prev.instruments.find(
          (i) => i.symbol.toUpperCase() === normalized && i.productType !== 'FUTURES',
        ) ||
        prev.instruments.find((i) => i.symbol.toUpperCase() === normalized);
      const nextInstId = matched ? (matched.id ?? matched.symbol) : normalized;
      const nextSymb = matched ? matched.symbol : normalized;
      const slotCount = prev.multiChartLayout === '4x' ? 4 : prev.multiChartLayout === '1x' ? 1 : 2;
      const syncAllSlots = prev.multiChartLayout !== '1x' && prev.multiChartSync.symbol;
      const updatedTabs = prev.chartTabs.map((t, idx) =>
        (t.id === prev.activeTabId || (syncAllSlots && idx < slotCount)) &&
        t.tabType !== 'option-chain' &&
        t.tabType !== 'scanner'
          ? {
              ...t,
              instrumentId: nextInstId,
              symbol: nextSymb,
              title: `${nextSymb} · ${t.timeframe}`,
            }
          : t,
      );
      persistChartTabs(updatedTabs, prev.activeTabId);
      if (prev.selectedInstrumentId !== nextInstId && prev.windowLinkGroup !== 'NONE') {
        multiWindowLinkBus.publishSymbolChange({
          linkGroup: prev.windowLinkGroup,
          instrumentId: nextInstId,
          symbol: nextSymb,
        });
      }
      const exchangeTzSync =
        prev.chartSettings.timezone === 'EXCHANGE'
          ? {
              v2TimezoneSelection: toV2TimezoneSelection(
                'EXCHANGE',
                new Date(),
                resolveExchangeIanaTimezone(matched ?? { id: nextInstId }),
              ),
            }
          : {};
      return {
        selectedInstrumentId: nextInstId,
        selectedSymbol: nextSymb,
        chartTabs: updatedTabs,
        ...exchangeTzSync,
        candleLoadError: null,
        crosshairData: null,
        latestLiveCandle: null,
        chartVisiblePriceRange: null,
        chartPriceCoordinateSnapshot: null,
        isReplayActive: false,
        isReplaySelecting: false,
        isReplayPlaying: false,
        replayCutIndex: 0,
        replayFullCandles: [],
        replayTickIndex: 0,
        replayCurrentTicks: [],
      };
    }),

  setCategoryFilter: (categoryFilter) => set({ categoryFilter }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setIsRefreshingCatalog: (isRefreshingCatalog) => set({ isRefreshingCatalog }),
  setActiveTimeframe: (activeTimeframe) =>
    set((prev) => {
      const slotCount = prev.multiChartLayout === '4x' ? 4 : prev.multiChartLayout === '1x' ? 1 : 2;
      const syncAllSlots = prev.multiChartLayout !== '1x' && prev.multiChartSync.timeframe;
      const updatedTabs = prev.chartTabs.map((t, idx) =>
        (t.id === prev.activeTabId || (syncAllSlots && idx < slotCount)) &&
        t.tabType !== 'option-chain' &&
        t.tabType !== 'scanner'
          ? {
              ...t,
              timeframe: activeTimeframe,
              title: `${t.symbol} · ${activeTimeframe}`,
            }
          : t,
      );
      persistChartTabs(updatedTabs, prev.activeTabId);
      return {
        activeTimeframe,
        chartTabs: updatedTabs,
        candleLoadError: null,
        crosshairData: null,
        latestLiveCandle: null,
        isReplayActive: false,
        isReplaySelecting: false,
        isReplayPlaying: false,
        replayCutIndex: 0,
        replayFullCandles: [],
        replayTickIndex: 0,
        replayCurrentTicks: [],
      };
    }),
  setActiveChartType: (activeChartType) =>
    set((prev) => {
      const updatedTabs = prev.chartTabs.map((t) =>
        t.id === prev.activeTabId
          ? {
              ...t,
              chartType: activeChartType,
            }
          : t,
      );
      persistChartTabs(updatedTabs, prev.activeTabId);
      return {
        activeChartType,
        chartTabs: updatedTabs,
        crosshairData: null,
      };
    }),
  toggleCandleVisibility: () =>
    set((prev) => ({ isCandleVisible: !prev.isCandleVisible })),
  setCandleVisibility: (isCandleVisible) => set({ isCandleVisible }),
  setCandlesAndGaps: (candles, dataGaps, coverage = null, error = null) =>
    set((prev) => {
      const last = candles.length > 0 ? candles[candles.length - 1] : null;
      const rawKey =
        last && typeof last.instrumentId === 'string' ? last.instrumentId.trim() : '';
      const key = rawKey || prev.selectedInstrumentId || prev.selectedSymbol;
      const snap = last && key ? buildTickerSnapshot(key, last) : null;
      const snapshotUpdates: Array<[string, InstrumentTickerSnapshot]> = [];
      if (snap && !areTickerSnapshotsEqual(prev.tickerSnapshots[key], snap)) {
        snapshotUpdates.push([key, snap]);
      }
      if (
        last &&
        prev.selectedInstrumentId &&
        prev.selectedInstrumentId !== key &&
        isCandleMatchingChart(last, prev.selectedInstrumentId, prev.selectedSymbol, prev.selectedInstrumentId)
      ) {
        const activeSnap = buildTickerSnapshot(prev.selectedInstrumentId, last);
        if (activeSnap && !areTickerSnapshotsEqual(prev.tickerSnapshots[prev.selectedInstrumentId], activeSnap)) {
          snapshotUpdates.push([prev.selectedInstrumentId, activeSnap]);
        }
      }
      const nextSnapshots =
        snapshotUpdates.length > 0
          ? mergeBoundedTickerSnapshots(prev.tickerSnapshots, snapshotUpdates, collectProtectedTickerKeys(prev))
          : prev.tickerSnapshots;
      return {
        candles,
        dataGaps,
        candleCoverage: coverage,
        candleLoadError: error,
        latestLiveCandle: null,
        tickerSnapshots: nextSnapshots,
      };
    }),
  setCandleLoadError: (candleLoadError) => set({ candleLoadError }),
  setIsLoadingCandles: (isLoadingCandles) => set({ isLoadingCandles }),

  // Historical Bar Replay actions
  startReplaySelect: () =>
    set((prev) => {
      const fullCandles = prev.replayFullCandles.length > 0 ? prev.replayFullCandles : prev.candles;
      const initialCut = Math.max(0, fullCandles.length - 1);
      return {
        isReplayActive: true,
        isReplaySelecting: true,
        isReplayPlaying: false,
        replayFullCandles: fullCandles,
        replayCutIndex: prev.isReplayActive ? prev.replayCutIndex : initialCut,
      };
    }),

  cancelReplaySelect: () =>
    set({
      isReplaySelecting: false,
    }),

  setReplayCutIndex: (index: number) =>
    set((prev) => {
      const full = prev.replayFullCandles.length > 0 ? prev.replayFullCandles : prev.candles;
      if (full.length === 0) {
        return { isReplaySelecting: false };
      }
      const clamped = Math.max(0, Math.min(full.length - 1, Math.floor(index)));
      const sliced = full.slice(0, clamped + 1);
      const currentCandle = full[clamped];
      const expectedInstId = prev.selectedInstrumentId;
      if (currentCandle && (prev.paperPositions.length > 0 || prev.paperOrders.some((o) => o.status === 'OPEN'))) {
        setTimeout(() => {
          const s = get();
          if (!s.isReplayActive || s.selectedInstrumentId !== expectedInstId) return;
          s.evaluatePaperOrdersAndPositions(currentCandle, currentCandle.openTimeMs);
        }, 0);
      }
      return {
        isReplayActive: true,
        isReplaySelecting: false,
        replayCutIndex: clamped,
        replayFullCandles: full,
        replayTickIndex: 0,
        replayCurrentTicks: [],
        candles: sliced,
      };
    }),

  stepReplayForward: () =>
    set((prev) => {
      const full = prev.replayFullCandles;
      if (!prev.isReplayActive || full.length === 0) return {};
      const expectedInstId = prev.selectedInstrumentId;

      if (prev.replayGranularity === 'tick') {
        // Continue within current bar's micro-tick sequence if ticks remain
        if (prev.replayCurrentTicks.length > 0 && prev.replayTickIndex < prev.replayCurrentTicks.length - 1) {
          const nextTickIdx = prev.replayTickIndex + 1;
          const tick = prev.replayCurrentTicks[nextTickIdx];
          const updatedCandles = prev.candles.slice();
          if (updatedCandles.length > 0) {
            updatedCandles[updatedCandles.length - 1] = tick.formingCandle;
          } else {
            updatedCandles.push(tick.formingCandle);
          }
          if (prev.paperPositions.length > 0 || prev.paperOrders.some((o) => o.status === 'OPEN')) {
            setTimeout(() => {
              const s = get();
              if (!s.isReplayActive || s.selectedInstrumentId !== expectedInstId) return;
              s.evaluatePaperOrdersAndPositions(tick.formingCandle, tick.timestampMs);
            }, 0);
          }
          const isEndOfSeries =
            prev.replayCutIndex >= full.length - 1 && nextTickIdx >= prev.replayCurrentTicks.length - 1;
          return {
            replayTickIndex: nextTickIdx,
            candles: updatedCandles,
            isReplayPlaying: isEndOfSeries ? false : prev.isReplayPlaying,
          };
        }

        // Advance to next bar and start its micro-tick sequence at tick 0
        const nextIdx = prev.replayCutIndex + 1;
        if (nextIdx >= full.length) {
          return { isReplayPlaying: false };
        }
        const nextBar = full[nextIdx];
        const prevBar = nextIdx > 0 ? full[nextIdx - 1] : null;
        const barDurMs = prevBar ? Math.max(1_000, nextBar.openTimeMs - prevBar.openTimeMs) : 60_000;
        const ticks = buildIntraBarTicks(nextBar, prev.replayTicksPerBar, barDurMs);
        const firstTick = ticks[0];
        const sliced = full.slice(0, nextIdx);
        sliced.push(firstTick.formingCandle);
        if (prev.paperPositions.length > 0 || prev.paperOrders.some((o) => o.status === 'OPEN')) {
          setTimeout(() => {
            const s = get();
            if (!s.isReplayActive || s.selectedInstrumentId !== expectedInstId) return;
            s.evaluatePaperOrdersAndPositions(firstTick.formingCandle, firstTick.timestampMs);
          }, 0);
        }
        return {
          replayCutIndex: nextIdx,
          replayTickIndex: 0,
          replayCurrentTicks: ticks,
          candles: sliced,
        };
      }

      // Standard Bar-by-Bar stepping
      const nextIdx = prev.replayCutIndex + 1;
      if (nextIdx >= full.length) {
        return { isReplayPlaying: false };
      }
      const nextCandle = full[nextIdx];
      if (nextCandle && (prev.paperPositions.length > 0 || prev.paperOrders.some((o) => o.status === 'OPEN'))) {
        setTimeout(() => {
          const s = get();
          if (!s.isReplayActive || s.selectedInstrumentId !== expectedInstId) return;
          s.evaluatePaperOrdersAndPositions(nextCandle, nextCandle.openTimeMs);
        }, 0);
      }
      return {
        replayCutIndex: nextIdx,
        replayTickIndex: 0,
        replayCurrentTicks: [],
        candles: full.slice(0, nextIdx + 1),
        isReplayPlaying: nextIdx >= full.length - 1 ? false : prev.isReplayPlaying,
      };
    }),

  stepReplayBackward: () =>
    set((prev) => {
      const full = prev.replayFullCandles;
      if (!prev.isReplayActive || full.length === 0) return {};
      const expectedInstId = prev.selectedInstrumentId;

      // In tick mode, step back 1 micro-tick within the current bar before stepping to previous bar
      if (prev.replayGranularity === 'tick' && prev.replayCurrentTicks.length > 0 && prev.replayTickIndex > 0) {
        const prevTickIdx = prev.replayTickIndex - 1;
        const tick = prev.replayCurrentTicks[prevTickIdx];
        const updatedCandles = prev.candles.slice();
        if (updatedCandles.length > 0) {
          updatedCandles[updatedCandles.length - 1] = tick.formingCandle;
        }
        if (prev.paperPositions.length > 0 || prev.paperOrders.some((o) => o.status === 'OPEN')) {
          setTimeout(() => {
            const s = get();
            if (!s.isReplayActive || s.selectedInstrumentId !== expectedInstId) return;
            s.evaluatePaperOrdersAndPositions(tick.formingCandle, tick.timestampMs);
          }, 0);
        }
        return {
          replayTickIndex: prevTickIdx,
          candles: updatedCandles,
        };
      }

      const prevIdx = prev.replayCutIndex - 1;
      if (prevIdx < 0) return {};
      const prevCandle = full[prevIdx];
      if (prevCandle && (prev.paperPositions.length > 0 || prev.paperOrders.some((o) => o.status === 'OPEN'))) {
        setTimeout(() => {
          const s = get();
          if (!s.isReplayActive || s.selectedInstrumentId !== expectedInstId) return;
          s.evaluatePaperOrdersAndPositions(prevCandle, prevCandle.openTimeMs);
        }, 0);
      }
      return {
        replayCutIndex: prevIdx,
        replayTickIndex: 0,
        replayCurrentTicks: [],
        candles: full.slice(0, prevIdx + 1),
      };
    }),

  toggleReplayPlay: () =>
    set((prev) => {
      if (!prev.isReplayActive) return {};
      const hasRemainingTicks =
        prev.replayGranularity === 'tick' &&
        prev.replayCurrentTicks.length > 0 &&
        prev.replayTickIndex < prev.replayCurrentTicks.length - 1;
      if (!prev.isReplayPlaying && prev.replayCutIndex >= prev.replayFullCandles.length - 1 && !hasRemainingTicks) {
        if (prev.replayGranularity === 'tick' && prev.replayFullCandles.length > 0) {
          const firstBar = prev.replayFullCandles[0];
          const nextBar = prev.replayFullCandles[1];
          const barDurMs = nextBar ? Math.max(1_000, nextBar.openTimeMs - firstBar.openTimeMs) : 60_000;
          const ticks = buildIntraBarTicks(firstBar, prev.replayTicksPerBar, barDurMs);
          return {
            isReplayPlaying: true,
            replayCutIndex: 0,
            replayTickIndex: 0,
            replayCurrentTicks: ticks,
            candles: [ticks[0].formingCandle],
          };
        }
        return {
          isReplayPlaying: true,
          replayCutIndex: 0,
          replayTickIndex: 0,
          replayCurrentTicks: [],
          candles: prev.replayFullCandles.slice(0, 1),
        };
      }
      return { isReplayPlaying: !prev.isReplayPlaying };
    }),

  setReplaySpeed: (ms: number) =>
    set({ replaySpeedMs: Math.max(50, Math.min(10000, ms)) }),

  setReplayGranularity: (mode: ReplayGranularity) =>
    set((prev) => ({
      replayGranularity: mode,
      replayTickIndex: 0,
      replayCurrentTicks: [],
      ...(prev.isReplayActive && prev.replayFullCandles.length > 0
        ? { candles: prev.replayFullCandles.slice(0, prev.replayCutIndex + 1) }
        : {}),
    })),

  setReplayTicksPerBar: (ticksPerBar: number) =>
    set((prev) => ({
      replayTicksPerBar: Math.max(4, Math.min(60, Math.round(ticksPerBar))),
      replayTickIndex: 0,
      replayCurrentTicks: [],
      ...(prev.isReplayActive && prev.replayFullCandles.length > 0
        ? { candles: prev.replayFullCandles.slice(0, prev.replayCutIndex + 1) }
        : {}),
    })),

  exitReplay: () =>
    set((prev) => {
      const restored = prev.replayFullCandles.length > 0 ? prev.replayFullCandles : prev.candles;
      return {
        isReplayActive: false,
        isReplaySelecting: false,
        isReplayPlaying: false,
        replayCutIndex: 0,
        replayTickIndex: 0,
        replayCurrentTicks: [],
        replayFullCandles: [],
        candles: restored,
      };
    }),

  setMultiChartSync: (patch) =>
    set((prev) => {
      const next: MultiChartSyncConfig = { ...prev.multiChartSync, ...patch };
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_multichart_sync_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage quota errors
      }
      if (patch.crosshair === false) {
        multiChartSyncBus.clearAll();
      }
      // Immediately align visible multi-chart tabs if symbol or timeframe sync was just enabled
      const slotCount = prev.multiChartLayout === '4x' ? 4 : prev.multiChartLayout === '1x' ? 1 : 2;
      if (prev.multiChartLayout !== '1x' && (patch.symbol === true || patch.timeframe === true)) {
        const updatedTabs = prev.chartTabs.map((t, idx) => {
          if (idx >= slotCount || t.tabType === 'option-chain' || t.tabType === 'scanner') return t;
          const nextSym = patch.symbol === true ? prev.selectedSymbol : t.symbol;
          const nextInst = patch.symbol === true ? prev.selectedInstrumentId : t.instrumentId;
          const nextTf = patch.timeframe === true ? prev.activeTimeframe : t.timeframe;
          return {
            ...t,
            instrumentId: nextInst,
            symbol: nextSym,
            timeframe: nextTf,
            title: `${nextSym} · ${nextTf}`,
          };
        });
        persistChartTabs(updatedTabs, prev.activeTabId);
        return { multiChartSync: next, chartTabs: updatedTabs };
      }
      return { multiChartSync: next };
    }),

  setWindowLinkGroup: (group) => set({ windowLinkGroup: group }),

  applyRemoteLinkedSymbol: (instrumentId, symbol) =>
    set((prev) => {
      if (prev.selectedInstrumentId === instrumentId && prev.selectedSymbol === symbol) {
        return {};
      }
      const normalizedId = (instrumentId || symbol || '').trim().toUpperCase();
      const normalizedSym = (symbol || instrumentId || '').trim().toUpperCase();
      const matched =
        prev.instruments.find((i) => (i.id ?? '').toUpperCase() === normalizedId) ||
        prev.instruments.find((i) => i.symbol.toUpperCase() === normalizedSym);
      const nextInstId = matched ? (matched.id ?? matched.symbol) : instrumentId || symbol;
      const nextSymb = matched ? matched.symbol : symbol || instrumentId;
      const instrumentChanged = prev.selectedInstrumentId !== nextInstId;

      const rawProvider = (matched?.dataProvider || '').toUpperCase();
      const mappedExchange: ExchangeFilter =
        rawProvider === 'BINANCE'
          ? 'BINANCE'
          : rawProvider === 'COINDCX' || rawProvider === 'DERIBIT'
            ? 'COINDCX'
            : rawProvider === 'EXNESS' || rawProvider === 'EXNESS_API'
              ? 'EXNESS_API'
              : rawProvider === 'FYERS'
                ? 'FYERS'
                : prev.selectedExchange;

      const slotCount = prev.multiChartLayout === '4x' ? 4 : prev.multiChartLayout === '1x' ? 1 : 2;
      const syncAllSlots = prev.multiChartLayout !== '1x' && prev.multiChartSync.symbol;
      const updatedTabs = prev.chartTabs.map((t, idx) =>
        (t.id === prev.activeTabId || (syncAllSlots && idx < slotCount)) &&
        t.tabType !== 'option-chain' &&
        t.tabType !== 'scanner'
          ? {
              ...t,
              instrumentId: nextInstId,
              symbol: nextSymb,
              exchange: mappedExchange,
              title: `${nextSymb} · ${t.timeframe}`,
            }
          : t,
      );
      const exchangeTzSync =
        prev.chartSettings.timezone === 'EXCHANGE'
          ? {
              v2TimezoneSelection: toV2TimezoneSelection(
                'EXCHANGE',
                new Date(),
                resolveExchangeIanaTimezone(matched ?? { id: nextInstId }),
              ),
            }
          : {};
      return {
        selectedInstrumentId: nextInstId,
        selectedSymbol: nextSymb,
        selectedExchange: mappedExchange !== 'ALL' ? mappedExchange : prev.selectedExchange,
        chartTabs: updatedTabs,
        ...exchangeTzSync,
        candles: instrumentChanged ? [] : prev.candles,
        candleLoadError: null,
        crosshairData: null,
        latestLiveCandle: null,
        chartVisiblePriceRange: null,
        chartVisibleLogicalRange: null,
        chartPriceCoordinateSnapshot: null,
        isReplayActive: false,
        isReplaySelecting: false,
        isReplayPlaying: false,
        replayCutIndex: 0,
        replayTickIndex: 0,
        replayCurrentTicks: [],
        replayFullCandles: [],
      };
    }),

  setHotkeysEnabled: (enabled) => {
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('insiderview_hotkeys_enabled_v1', String(enabled));
      }
    } catch {
      // Ignore storage quota errors
    }
    set({ hotkeysEnabled: enabled });
  },

  setHotkeyBinding: (actionId, combo) =>
    set((prev) => {
      const normalized = combo === '' ? '' : normalizeComboString(combo);
      const next: HotkeyBindingMap = {
        ...prev.hotkeyBindings,
        [actionId]: normalized,
      };
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('insiderview_hotkeys_v1', JSON.stringify(next));
        }
      } catch {
        // Ignore storage quota errors
      }
      return { hotkeyBindings: next };
    }),

  resetHotkeyBindings: () => {
    const next = { ...DEFAULT_HOTKEY_BINDINGS };
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('insiderview_hotkeys_v1', JSON.stringify(next));
      }
    } catch {
      // Ignore storage quota errors
    }
    set({ hotkeyBindings: next });
  },

  setHotkeyModalOpen: (open) => set({ isHotkeyModalOpen: open }),

  // Paper Trading actions

  setCrosshairData: (crosshairData) => set({ crosshairData }),
  setChartVisiblePriceRange: (next) =>
    set((prev) => {
      const curr = prev.chartVisiblePriceRange;
      if (!next) {
        return curr === null && prev.chartPriceCoordinateSnapshot === null
          ? prev
          : { chartVisiblePriceRange: null, chartPriceCoordinateSnapshot: null };
      }
      const normId = next.instrumentId.trim().toUpperCase();
      if (
        curr &&
        curr.instrumentId === normId &&
        curr.inverted === next.inverted &&
        Number.isFinite(curr.minPrice) &&
        Number.isFinite(curr.maxPrice)
      ) {
        const eps = Math.max(1e-9, Math.abs(next.maxPrice - next.minPrice) * 1e-5);
        if (
          Math.abs(curr.minPrice - next.minPrice) <= eps &&
          Math.abs(curr.maxPrice - next.maxPrice) <= eps
        ) {
          return prev;
        }
      }
      const prevSnap = prev.chartPriceCoordinateSnapshot;
      const syncedSnap =
        prevSnap && prevSnap.instrumentId === normId
          ? {
              ...prevSnap,
              minPrice: next.minPrice,
              maxPrice: next.maxPrice,
              inverted: next.inverted,
              revision: prevSnap.revision + 1,
            }
          : prevSnap;
      return {
        chartVisiblePriceRange: {
          instrumentId: normId,
          minPrice: next.minPrice,
          maxPrice: next.maxPrice,
          inverted: next.inverted,
        },
        chartPriceCoordinateSnapshot: syncedSnap,
      };
    }),
  setChartPriceCoordinateSnapshot: (next) =>
    set((prev) => {
      const curr = prev.chartPriceCoordinateSnapshot;
      if (!next) {
        return curr === null && prev.chartVisiblePriceRange === null
          ? prev
          : { chartPriceCoordinateSnapshot: null, chartVisiblePriceRange: null };
      }
      const normId = next.instrumentId.trim().toUpperCase();
      const normalized: PriceCoordinateSnapshot = {
        ...next,
        instrumentId: normId,
        revision: (curr?.revision ?? 0) + 1,
      };
      if (snapshotsNearlyEqual(curr, normalized)) {
        return prev;
      }
      return {
        chartPriceCoordinateSnapshot: normalized,
        chartVisiblePriceRange: {
          instrumentId: normId,
          minPrice: normalized.minPrice,
          maxPrice: normalized.maxPrice,
          inverted: normalized.inverted,
        },
      };
    }),
  setChartVisibleLogicalRange: (range, seriesKey) =>
    set((state) => {
      const sanitizedRange =
        range && Number.isFinite(range.from) && Number.isFinite(range.to) && range.to > range.from
          ? { from: Number(range.from), to: Number(range.to) }
          : null;
      if (!seriesKey) {
        return { chartVisibleLogicalRange: sanitizedRange };
      }
      if (!sanitizedRange || sanitizedRange.to - sanitizedRange.from < 5) {
        return { chartVisibleLogicalRange: sanitizedRange };
      }
      const updatedRanges = { ...state.savedLogicalRanges };
      delete updatedRanges[seriesKey];
      updatedRanges[seriesKey] = sanitizedRange;
      return {
        chartVisibleLogicalRange: sanitizedRange,
        savedLogicalRanges: capLogicalRangesRecord(updatedRanges),
      };
    }),
  updateChartSettings: (partial) =>
    set((prev) => {
      const nextSettings = sanitizeChartSettings(partial, prev.chartSettings);
      if (areChartSettingsEqual(prev.chartSettings, nextSettings)) {
        return prev;
      }
      if (
        typeof partial?.tradingShowBuySellButtons === 'boolean' ||
        nextSettings.tradingShowBuySellButtons !== prev.chartSettings.tradingShowBuySellButtons
      ) {
        persistUserScopedBoolPref(
          TRADING_SHOW_BUYSELL_STORAGE_KEY,
          nextSettings.tradingShowBuySellButtons,
          prev.currentUser?.id ?? null,
        );
      }
      if (
        typeof partial?.largeOrderBubblesHidden === 'boolean' ||
        Boolean(nextSettings.largeOrderBubblesHidden) !==
          Boolean(prev.chartSettings.largeOrderBubblesHidden)
      ) {
        persistUserScopedBoolPref(
          LARGE_ORDER_BUBBLES_HIDDEN_STORAGE_KEY,
          Boolean(nextSettings.largeOrderBubblesHidden),
          prev.currentUser?.id ?? null,
        );
      }
      const scaleTabChanged =
        nextSettings.priceScaleMode !== prev.chartSettings.priceScaleMode ||
        nextSettings.logScale !== prev.chartSettings.logScale ||
        nextSettings.autoScale !== prev.chartSettings.autoScale;
      let nextTabsPatch: { chartTabs?: ChartTabItem[] } = {};
      if (scaleTabChanged && prev.activeTabId && prev.chartTabs.length > 0) {
        const updatedTabs = prev.chartTabs.map((t) =>
          t.id === prev.activeTabId
            ? {
                ...t,
                priceScaleMode: nextSettings.priceScaleMode,
                autoScale: nextSettings.autoScale,
              }
            : t,
        );
        persistChartTabs(updatedTabs, prev.activeTabId);
        nextTabsPatch = { chartTabs: updatedTabs };
      }

      const tzChanged = nextSettings.timezone !== prev.chartSettings.timezone;
      if (tzChanged) {
        const activeInst = resolveActiveInstrument(
          prev.instruments,
          prev.selectedInstrumentId,
          prev.selectedSymbol,
        );
        const exchangeIana = resolveExchangeIanaTimezone(activeInst);
        const nextV2Tz = toV2TimezoneSelection(nextSettings.timezone, new Date(), exchangeIana);
        v2Bridge.client?.workspaceStore.setActiveTimezone(
          nextSettings.timezone === 'UTC' ? 'UTC' : nextV2Tz.label || nextSettings.timezone,
        );
        return {
          chartSettings: nextSettings,
          v2TimezoneSelection: nextV2Tz,
          ...nextTabsPatch,
        };
      }
      return {
        chartSettings: nextSettings,
        ...nextTabsPatch,
      };
    }),
  resetChartSettings: () =>
    set((prev) => {
      persistUserScopedBoolPref(
        TRADING_SHOW_BUYSELL_STORAGE_KEY,
        DEFAULT_CHART_SETTINGS.tradingShowBuySellButtons,
        prev.currentUser?.id ?? null,
      );
      const activeInst = resolveActiveInstrument(
        prev.instruments,
        prev.selectedInstrumentId,
        prev.selectedSymbol,
      );
      const nextV2Tz = toV2TimezoneSelection(
        DEFAULT_CHART_SETTINGS.timezone,
        new Date(),
        resolveExchangeIanaTimezone(activeInst),
      );
      v2Bridge.client?.workspaceStore.setActiveTimezone(
        DEFAULT_CHART_SETTINGS.timezone === 'UTC'
          ? 'UTC'
          : nextV2Tz.label || DEFAULT_CHART_SETTINGS.timezone,
      );
      return {
        chartSettings: { ...DEFAULT_CHART_SETTINGS },
        v2TimezoneSelection: nextV2Tz,
      };
    }),
  updateMarketProfileSettings: (partial) =>
    set((prev) => ({
      marketProfileSettings: { ...prev.marketProfileSettings, ...partial },
    })),
  resetMarketProfileSettings: () =>
    set({
      marketProfileSettings: { ...DEFAULT_MARKET_PROFILE_SETTINGS },
    }),
  toggleMarketProfile: () =>
    set((prev) => {
      const nextActive = !prev.isMarketProfileActive;
      return {
        isMarketProfileActive: nextActive,
        marketProfileSettings: {
          ...prev.marketProfileSettings,
          enabled: nextActive,
        },
      };
    }),
  openMarketProfileSettingsModal: () => set({ isMarketProfileSettingsOpen: true }),
  closeMarketProfileSettingsModal: () => set({ isMarketProfileSettingsOpen: false }),
  updateFootprintSettings: (partial) =>
    set((prev) => ({
      footprintSettings: sanitizeFootprintSettings(partial, prev.footprintSettings),
    })),
  resetFootprintSettings: () =>
    set({
      footprintSettings: { ...DEFAULT_FOOTPRINT_SETTINGS },
    }),
  toggleFootprintMode: () =>
    set((prev) => {
      if (prev.activeChartType === 'footprint') {
        return {
          activeChartType: 'candlestick',
          crosshairData: null,
        };
      }
      return {
        activeChartType: 'footprint',
        crosshairData: null,
      };
    }),
  updateVolumeProfileSettings: (partial) =>
    set((prev) => ({
      volumeProfileSettings: { ...prev.volumeProfileSettings, ...partial },
    })),
  toggleVolumeProfile: () =>
    set((prev) => ({
      volumeProfileSettings: {
        ...prev.volumeProfileSettings,
        enabled: !prev.volumeProfileSettings.enabled,
      },
    })),
  updateFRVPSettings: (partial) =>
    set((prev) => ({
      frvpSettings: { ...prev.frvpSettings, ...partial },
    })),
  toggleFRVP: () =>
    set((prev) => ({
      frvpSettings: {
        ...prev.frvpSettings,
        enabled: !prev.frvpSettings.enabled,
      },
    })),
  updateSVPSettings: (partial) =>
    set((prev) => ({
      svpSettings: { ...prev.svpSettings, ...partial },
    })),
  toggleSVP: () =>
    set((prev) => ({
      svpSettings: {
        ...prev.svpSettings,
        enabled: !prev.svpSettings.enabled,
      },
    })),
  updateAVPSettings: (partial) =>
    set((prev) => ({
      avpSettings: { ...prev.avpSettings, ...partial },
    })),
  toggleAVP: () =>
    set((prev) => ({
      avpSettings: {
        ...prev.avpSettings,
        enabled: !prev.avpSettings.enabled,
      },
    })),
  updateADPSettings: (partial) =>
    set((prev) => ({
      adpSettings: { ...prev.adpSettings, ...partial },
    })),
  updateFRDPSettings: (partial) =>
    set((prev) => ({
      frdpSettings: { ...prev.frdpSettings, ...partial },
    })),
  updateVDPSettings: (partial) =>
    set((prev) => ({
      vdpSettings: { ...prev.vdpSettings, ...partial },
    })),
  toggleVDP: () =>
    set((prev) => ({
      vdpSettings: {
        ...prev.vdpSettings,
        enabled: !prev.vdpSettings.enabled,
      },
    })),
  openDeltaProfileSettingsModal: (target = 'adp', drawingId = null) =>
    set({
      isDeltaProfileSettingsModalOpen: true,
      deltaProfileSettingsModalTarget: target,
      selectedDeltaProfileDrawingId: drawingId,
    }),
  closeDeltaProfileSettingsModal: () =>
    set({
      isDeltaProfileSettingsModalOpen: false,
      selectedDeltaProfileDrawingId: null,
    }),
  openFRVPSettingsModal: (target = 'frvp') =>
    set({
      isFRVPSettingsModalOpen: true,
      frvpSettingsModalTarget: target,
    }),
  closeFRVPSettingsModal: () =>
    set({
      isFRVPSettingsModalOpen: false,
    }),
  saveChartTemplate: (name) => {
    const clean = name.trim().slice(0, 48);
    if (!clean) return null;
    const now = new Date().toISOString();
    let createdOrUpdated: ChartSettingsTemplate | null = null;
    set((prev) => {
      const existing = prev.chartTemplates.find(
        (t) => t.name.toLowerCase() === clean.toLowerCase(),
      );
      if (existing) {
        createdOrUpdated = {
          ...existing,
          name: clean,
          settings: sanitizeChartSettings(prev.chartSettings, DEFAULT_CHART_SETTINGS),
          updatedAt: now,
        };
        return {
          chartTemplates: prev.chartTemplates.map((t) =>
            t.id === existing.id ? createdOrUpdated! : t,
          ),
        };
      }
      createdOrUpdated = {
        id: `tpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        name: clean,
        settings: sanitizeChartSettings(prev.chartSettings, DEFAULT_CHART_SETTINGS),
        createdAt: now,
        updatedAt: now,
      };
      return {
        chartTemplates: [createdOrUpdated, ...prev.chartTemplates].slice(0, 25),
      };
    });
    return createdOrUpdated;
  },
  applyChartTemplate: (templateId) => {
    let applied: ChartSettings | null = null;
    set((prev) => {
      const found = prev.chartTemplates.find((t) => t.id === templateId);
      if (!found) return prev;
      applied = sanitizeChartSettings(found.settings, DEFAULT_CHART_SETTINGS);
      return { chartSettings: applied };
    });
    return applied;
  },
  renameChartTemplate: (templateId, name) =>
    set((prev) => {
      const clean = name.trim().slice(0, 48);
      if (!clean) return prev;
      const now = new Date().toISOString();
      return {
        chartTemplates: prev.chartTemplates.map((t) =>
          t.id === templateId ? { ...t, name: clean, updatedAt: now } : t,
        ),
      };
    }),
  deleteChartTemplate: (templateId) =>
    set((prev) => ({
      chartTemplates: prev.chartTemplates.filter((t) => t.id !== templateId),
    })),
  setSettingsModalOpen: (isSettingsModalOpen, section = null) =>
    set({
      isSettingsModalOpen,
      settingsModalSection: isSettingsModalOpen ? section : null,
    }),
  setZenMode: (isZenMode) => set({ isZenMode }),
  toggleZenMode: () => set((prev) => ({ isZenMode: !prev.isZenMode })),
  setCommandPaletteOpen: (isCommandPaletteOpen) => set({ isCommandPaletteOpen }),
  toggleCommandPalette: () =>
    set((prev) => ({ isCommandPaletteOpen: !prev.isCommandPaletteOpen })),
  setIndicatorsModalOpen: (isIndicatorsModalOpen) => set({ isIndicatorsModalOpen }),
  openOptionChain: (underlying = 'BTC', provider?: string) =>
    set((prev) => {
      const nextProv = provider
        ? normalizeStoredOptionProvider(provider)
        : normalizeStoredOptionProvider(prev.optionChainProvider);
      return {
        activeWorkspace: 'options',
        isOptionChainOpen: true,
        optionChainUnderlying: underlying.toUpperCase().replace(/(?:USDT|USD)$/i, ''),
        optionChainProvider: nextProv,
      };
    }),
  closeOptionChain: () => set({ isOptionChainOpen: false, activeWorkspace: 'chart' }),
  setOptionChainUnderlying: (underlying) =>
    set({ optionChainUnderlying: underlying.toUpperCase().replace(/(?:USDT|USD)$/i, '') }),
  setOptionChainExpiry: (expiry) => set({ optionChainExpiry: expiry }),
  setOptionChainProvider: (provider) =>
    set({ optionChainProvider: normalizeStoredOptionProvider(provider) }),
  setExnessSettingsModalOpen: (isExnessSettingsModalOpen) => set({ isExnessSettingsModalOpen }),
  setFyersSettingsModalOpen: (isFyersSettingsModalOpen) => set({ isFyersSettingsModalOpen }),
  setUpdateModalOpen: (isUpdateModalOpen) => set({ isUpdateModalOpen }),
  setUpdaterState: (updaterState) => set({ updaterState }),
  dismissUpdateBanner: (version) => set({ dismissedUpdateVersion: version }),
  setAboutModalOpen: (isAboutModalOpen) => set({ isAboutModalOpen }),
  setPythonStudioOpen: (isPythonStudioOpen, mode) =>
    set((prev) => ({
      isPythonStudioOpen,
      pythonStudioInitialMode: mode ?? prev.pythonStudioInitialMode,
      ...(isPythonStudioOpen
        ? {
            isAiAssistantOpen: false,
            workspaceLayout: { ...prev.workspaceLayout, watchlistCollapsed: true },
          }
        : {}),
      ...(isPythonStudioOpen && prev.activeWorkspace !== 'chart' ? { activeWorkspace: 'chart' as const } : {}),
    })),
  openPythonStudioWithDraft: (draft) =>
    set((prev) => ({
      isAiAssistantOpen: false,
      isPythonStudioOpen: true,
      workspaceLayout: { ...prev.workspaceLayout, watchlistCollapsed: true },
      ...(prev.activeWorkspace !== 'chart' ? { activeWorkspace: 'chart' as const } : {}),
      pythonStudioInitialMode: draft.mode,
      pythonStudioDraft: { ...draft, nonce: Date.now() },
    })),
  setCustomScriptPanelWidth: (width) =>
    set({
      customScriptPanelWidth: Math.max(340, Math.min(860, Math.round(Number(width) || 500))),
    }),
  upsertCustomScript: (script) => {
    const cleanName = script.name.trim() || 'Untitled script';
    const cleanMode: 'indicator' | 'backtest' = script.mode === 'backtest' ? 'backtest' : 'indicator';
    const existingList = get().customScripts;
    const rawId =
      script.id && !script.id.startsWith('draft_') && !script.id.startsWith('tpl_')
        ? script.id
        : undefined;
    const rawIdDifferentMode =
      rawId ? existingList.some((s) => s.id === rawId && s.mode !== cleanMode) : false;
    const matched = existingList.find(
      (s) =>
        (rawId && s.id === rawId && s.mode === cleanMode) ||
        (s.mode === cleanMode && s.name.trim().toLowerCase() === cleanName.toLowerCase()),
    );
    const saved: PythonScriptDefinition = {
      id:
        matched?.id ??
        (rawId && !rawIdDifferentMode ? rawId : undefined) ??
        `cs_${cleanMode === 'backtest' ? 'strat' : 'ind'}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      mode: cleanMode,
      overlay: script.overlay !== false,
      builtin: false,
      description: script.description,
      code: script.code,
      updatedAt: new Date().toISOString(),
    };
    const nextList = [saved, ...existingList.filter((s) => s.id !== saved.id)].slice(0, 120);
    persistStoredCustomScripts(nextList);
    set({ customScripts: nextList });
    return saved;
  },
  removeCustomScript: (id) =>
    set((prev) => {
      const nextList = prev.customScripts.filter((s) => s.id !== id);
      persistStoredCustomScripts(nextList);
      return {
        customScripts: nextList,
        activePythonOverlays: prev.activePythonOverlays.filter((o) => o.scriptId !== id),
      };
    }),
  setAiAssistantOpen: (isAiAssistantOpen) =>
    set((prev) => ({
      isAiAssistantOpen,
      ...(isAiAssistantOpen
        ? {
            isPythonStudioOpen: false,
            workspaceLayout: { ...prev.workspaceLayout, watchlistCollapsed: true },
          }
        : {}),
      ...(isAiAssistantOpen && prev.activeWorkspace !== 'chart' ? { activeWorkspace: 'chart' as const } : {}),
    })),
  setAiAssistantPanelWidth: (width) =>
    set({
      aiAssistantPanelWidth: Math.max(340, Math.min(780, Math.round(Number(width) || 440))),
    }),
  setActivePythonOverlay: (scriptId, scriptName, plots, markers = []) =>
    set((prev) => ({
      activePythonOverlays: [
        ...prev.activePythonOverlays.filter((o) => o.scriptId !== scriptId),
        { scriptId, scriptName, plots },
      ],
      activePythonMarkers: markers,
    })),
  removeActivePythonOverlay: (scriptId) =>
    set((prev) => ({
      activePythonOverlays: prev.activePythonOverlays.filter((o) => o.scriptId !== scriptId),
    })),
  clearActivePythonOverlays: () => set({ activePythonOverlays: [], activePythonMarkers: [] }),
  bumpProviderConfigVersion: () => set((prev) => ({ providerConfigVersion: prev.providerConfigVersion + 1 })),
  setSymbolSearchModalOpen: (isSymbolSearchModalOpen) => set({ isSymbolSearchModalOpen }),
  openHeaderSearch: (targetWatchlistId = null, initialQuery = '') =>
    set({
      isHeaderSearchOpen: true,
      headerSearchTargetWatchlistId: targetWatchlistId,
      headerSearchInitialQuery: initialQuery,
    }),
  closeHeaderSearch: () =>
    set({
      isHeaderSearchOpen: false,
      headerSearchTargetWatchlistId: null,
      headerSearchInitialQuery: '',
    }),
  setStreamStatus: (streamState, streamChannel = null, streamError = null) =>
    set((prev) => ({
      streamState,
      streamChannel: streamChannel !== undefined ? streamChannel : prev.streamChannel,
      streamError,
    })),
  recordLiveCandleUpdate: (candle) => {
    let matchedActiveKey: string | null = null;
    set((prev) => {
      const rawKey = typeof candle.instrumentId === 'string' ? candle.instrumentId.trim() : '';
      const key = rawKey || prev.selectedInstrumentId || prev.selectedSymbol;
      const snap = key ? buildTickerSnapshot(key, candle) : null;
      const snapshotUpdates: Array<[string, InstrumentTickerSnapshot]> = [];
      if (snap && !areTickerSnapshotsEqual(prev.tickerSnapshots[key], snap)) {
        snapshotUpdates.push([key, snap]);
      }
      const activeInstId = prev.selectedInstrumentId;
      if (
        activeInstId &&
        activeInstId !== key &&
        isCandleMatchingChart(candle, activeInstId, prev.selectedSymbol, activeInstId)
      ) {
        matchedActiveKey = activeInstId;
        const activeSnap = buildTickerSnapshot(activeInstId, candle);
        if (activeSnap && !areTickerSnapshotsEqual(prev.tickerSnapshots[activeInstId], activeSnap)) {
          snapshotUpdates.push([activeInstId, activeSnap]);
        }
      }
      const isForActiveChart =
        Boolean(matchedActiveKey) ||
        (activeInstId ? key.toUpperCase() === activeInstId.toUpperCase() : false) ||
        isCandleMatchingChart(candle, activeInstId || prev.selectedSymbol, prev.selectedSymbol, activeInstId);
      const shouldAutoHealStream =
        isForActiveChart &&
        (prev.streamState === 'RECONNECTING' ||
          prev.streamState === 'DISCONNECTED' ||
          prev.streamState === 'ERROR');
      const prevCandle = prev.latestLiveCandle;
      const sameCandle =
        prevCandle !== null &&
        prevCandle.instrumentId === candle.instrumentId &&
        prevCandle.symbol === candle.symbol &&
        prevCandle.timeframe === candle.timeframe &&
        prevCandle.openTimeMs === candle.openTimeMs &&
        prevCandle.open === candle.open &&
        prevCandle.high === candle.high &&
        prevCandle.low === candle.low &&
        prevCandle.close === candle.close &&
        prevCandle.volume === candle.volume &&
        prevCandle.isComplete === candle.isComplete;
      if (sameCandle && snapshotUpdates.length === 0 && !shouldAutoHealStream) {
        return prev;
      }
      const nextSnapshots =
        snapshotUpdates.length > 0
          ? mergeBoundedTickerSnapshots(prev.tickerSnapshots, snapshotUpdates, collectProtectedTickerKeys(prev))
          : prev.tickerSnapshots;
      return {
        ...(sameCandle ? {} : { latestLiveCandle: candle, liveUpdatesCount: prev.liveUpdatesCount + 1 }),
        ...(snapshotUpdates.length > 0 ? { tickerSnapshots: nextSnapshots } : {}),
        ...(shouldAutoHealStream
          ? {
              streamState: 'CONNECTED' as const,
              streamError: null,
            }
          : {}),
      };
    });
    // Immediately evaluate price, trendline & indicator alerts for this candle
    const targetKey = matchedActiveKey || candle.instrumentId || candle.symbol;
    if (targetKey && candle.close > 0) {
      const storeState = get();
      const candleSec = Number.isFinite(candle.openTimeMs) ? Math.floor(candle.openTimeMs / 1000) : undefined;
      storeState.evaluatePriceAlerts(targetKey, candle.close, candleSec);
      if (storeState.candles.length >= 3) {
        storeState.evaluateIndicatorAlerts(targetKey, storeState.candles);
      }
      if (hasPaperEvaluationTargetsForTick(storeState, targetKey)) {
        storeState.evaluatePaperOrdersAndPositions(candle, candle.openTimeMs, targetKey);
      }
    }
  },
  setTickerSnapshot: (key, snapshot) => {
    if (!key || !snapshot) return;
    const prevState = get();
    const prevSnap = prevState.tickerSnapshots[key];
    const unchanged = areTickerSnapshotsEqual(prevSnap, snapshot);
    if (!unchanged) {
      set((prev) => {
        const snapshotUpdates: Array<[string, InstrumentTickerSnapshot]> = [[key, snapshot]];
        const activeInstId = prev.selectedInstrumentId;
        if (
          activeInstId &&
          activeInstId !== key &&
          isCandleMatchingChart(
            {
              instrumentId: key,
              symbol: key,
              timeframe: prev.activeTimeframe,
              openTimeMs: snapshot.updatedAtMs || Date.now(),
              open: snapshot.lastPrice,
              high: snapshot.lastPrice,
              low: snapshot.lastPrice,
              close: snapshot.lastPrice,
              volume: snapshot.volume,
              isComplete: !snapshot.isPartial,
              source: 'TICKER_SNAPSHOT',
              ingestedAt: new Date(snapshot.updatedAtMs || Date.now()).toISOString(),
            },
            activeInstId,
            prev.selectedSymbol,
            activeInstId,
          )
        ) {
          snapshotUpdates.push([
            activeInstId,
            {
              ...snapshot,
              instrumentId: activeInstId,
            },
          ]);
        }
        return {
          tickerSnapshots: mergeBoundedTickerSnapshots(
            prev.tickerSnapshots,
            snapshotUpdates,
            collectProtectedTickerKeys(prev),
          ),
        };
      });
    }
    // Also evaluate price alerts and paper orders/positions for watchlist ticker updates
    if (typeof snapshot.lastPrice === 'number' && snapshot.lastPrice > 0) {
      const storeState = get();
      storeState.evaluatePriceAlerts(key, snapshot.lastPrice);
      if (hasPaperEvaluationTargetsForTick(storeState, key)) {
        storeState.evaluatePaperOrdersAndPositions(snapshot.lastPrice, snapshot.updatedAtMs || Date.now(), key);
      }
    }
  },
  setBatchTickerSnapshots: (batch, options) => {
    const entries = Object.entries(batch);
    if (entries.length === 0) return;
    const stateBefore = get();
    const prevSnaps = stateBefore.tickerSnapshots;
    const activeIdBefore = stateBefore.selectedInstrumentId;
    let changed = Boolean(activeIdBefore && !prevSnaps[activeIdBefore]);
    if (!changed) {
      for (let i = 0; i < entries.length; i++) {
        const [key, nextSnap] = entries[i];
        const oldSnap = prevSnaps[key];
        if (!areTickerSnapshotsEqual(oldSnap, nextSnap)) {
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      set((prev) => {
        const snapshotUpdates: Array<[string, InstrumentTickerSnapshot]> = [];
        for (let i = 0; i < entries.length; i++) {
          const [k, s] = entries[i];
          if (!areTickerSnapshotsEqual(prev.tickerSnapshots[k], s)) {
            snapshotUpdates.push([k, s]);
          }
        }
        const activeInstId = prev.selectedInstrumentId;
        if (activeInstId && !batch[activeInstId]) {
          for (let i = 0; i < entries.length; i++) {
            const [key, snapshot] = entries[i];
            if (
              key !== activeInstId &&
              isCandleMatchingChart(
                {
                  instrumentId: key,
                  symbol: key,
                  timeframe: prev.activeTimeframe,
                  openTimeMs: snapshot.updatedAtMs || Date.now(),
                  open: snapshot.lastPrice,
                  high: snapshot.lastPrice,
                  low: snapshot.lastPrice,
                  close: snapshot.lastPrice,
                  volume: snapshot.volume,
                  isComplete: !snapshot.isPartial,
                  source: 'TICKER_SNAPSHOT',
                  ingestedAt: new Date(snapshot.updatedAtMs || Date.now()).toISOString(),
                },
                activeInstId,
                prev.selectedSymbol,
                activeInstId,
              )
            ) {
              const mirrored: InstrumentTickerSnapshot = {
                ...snapshot,
                instrumentId: activeInstId,
              };
              if (!areTickerSnapshotsEqual(prev.tickerSnapshots[activeInstId], mirrored)) {
                snapshotUpdates.push([activeInstId, mirrored]);
              }
              break;
            }
          }
        }
        if (snapshotUpdates.length === 0) return prev;
        return {
          tickerSnapshots: mergeBoundedTickerSnapshots(
            prev.tickerSnapshots,
            snapshotUpdates,
            collectProtectedTickerKeys(prev),
          ),
        };
      });
    }
    if (options?.skipAlertEvaluation) return;
    const state = get();
    const activeAlerts = state.alerts.filter((a) => a.status === 'ACTIVE');
    if (activeAlerts.length > 0) {
      for (let i = 0; i < entries.length; i++) {
        const [key, snap] = entries[i];
        if (snap.lastPrice <= 0) continue;
        const normKey = key.trim().toUpperCase();
        if (
          activeAlerts.some(
            (a) =>
              a.instrumentId.toUpperCase() === normKey ||
              a.symbol.toUpperCase() === normKey ||
              (!normKey.startsWith('OPTION:') && normKey.endsWith(`:${a.symbol.toUpperCase()}`)),
          )
        ) {
          get().evaluatePriceAlerts(key, snap.lastPrice);
        }
      }
    }
  },
  setWorkspaceLayout: (partial) =>
    set((prev) => {
      const nextLayout = sanitizeWorkspaceLayout(partial, prev.workspaceLayout);
      const nextOpen = nextLayout.paperBuySellWidgetOpen ?? prev.isPaperBuySellWidgetOpen;
      if (typeof partial?.paperBuySellWidgetOpen === 'boolean') {
        persistUserScopedBoolPref(
          PAPER_BUYSELL_WIDGET_STORAGE_KEY,
          nextOpen,
          prev.currentUser?.id ?? null,
        );
      }
      return {
        workspaceLayout: nextLayout,
        multiChartLayout: nextLayout.multiChartLayout || prev.multiChartLayout,
        isPaperBuySellWidgetOpen: nextOpen,
      };
    }),
  setMultiChartLayout: (layout) => {
    set((prev) => {
      let nextTabs = [...prev.chartTabs];
      if ((layout === '2h' || layout === '2v') && nextTabs.length < 2) {
        const first = nextTabs[0];
        const newTab: ChartTabItem = {
          id: `tab-${Date.now()}-2`,
          title: first ? `${first.symbol} · 1h` : 'ETHUSDT · 1h',
          instrumentId: first ? first.instrumentId : 'BINANCE:SPOT:ETHUSDT',
          symbol: first ? first.symbol : 'ETHUSDT',
          timeframe: first?.timeframe === '1h' ? '15m' : '1h',
          chartType: first ? first.chartType : 'candlestick',
        };
        nextTabs.push(newTab);
      } else if (layout === '4x' && nextTabs.length < 4) {
        const defaultConfigs: Array<{ symbol: string; id: string; tf: Timeframe }> = [
          { symbol: 'BTCUSDT', id: 'BINANCE:SPOT:BTCUSDT', tf: '15m' },
          { symbol: 'ETHUSDT', id: 'BINANCE:SPOT:ETHUSDT', tf: '1h' },
          { symbol: 'SOLUSDT', id: 'BINANCE:SPOT:SOLUSDT', tf: '4h' },
          { symbol: 'CADCHF', id: 'EXNESS:FOREX:CADCHF', tf: '30m' },
        ];
        while (nextTabs.length < 4) {
          const cfg = defaultConfigs[nextTabs.length] || defaultConfigs[0];
          const newTab: ChartTabItem = {
            id: `tab-${Date.now()}-${nextTabs.length + 1}`,
            title: `${cfg.symbol} · ${cfg.tf}`,
            instrumentId: cfg.id,
            symbol: cfg.symbol,
            timeframe: cfg.tf,
            chartType: 'candlestick',
          };
          nextTabs.push(newTab);
        }
      }

      if (layout !== '1x' && (prev.multiChartSync.symbol || prev.multiChartSync.timeframe)) {
        const slotCount = layout === '4x' ? 4 : 2;
        nextTabs = nextTabs.map((t, idx) => {
          if (idx >= slotCount || t.tabType === 'option-chain' || t.tabType === 'scanner') return t;
          const nextSym = prev.multiChartSync.symbol ? prev.selectedSymbol : t.symbol;
          const nextInst = prev.multiChartSync.symbol ? prev.selectedInstrumentId : t.instrumentId;
          const nextTf = prev.multiChartSync.timeframe ? prev.activeTimeframe : t.timeframe;
          return {
            ...t,
            instrumentId: nextInst,
            symbol: nextSym,
            timeframe: nextTf,
            title: `${nextSym} · ${nextTf}`,
          };
        });
      }

      const nextLayout: WorkspaceLayoutSettings = {
        ...prev.workspaceLayout,
        multiChartLayout: layout,
      };

      persistChartTabs(nextTabs, prev.activeTabId);

      return {
        multiChartLayout: layout,
        chartTabs: nextTabs,
        workspaceLayout: nextLayout,
      };
    });
  },
  setWatchlistWidth: (width) =>
    set((prev) => ({
      workspaceLayout: sanitizeWorkspaceLayout(
        { watchlistWidth: width },
        prev.workspaceLayout,
      ),
    })),
  toggleWatchlistCollapsed: () =>
    set((prev) => ({
      workspaceLayout: {
        ...prev.workspaceLayout,
        watchlistCollapsed: !prev.workspaceLayout.watchlistCollapsed,
      },
    })),
  setLeftPanelWidth: (width) =>
    set((prev) => ({
      workspaceLayout: sanitizeWorkspaceLayout(
        { leftPanelWidth: width },
        prev.workspaceLayout,
      ),
    })),
  toggleLeftPanelCollapsed: () =>
    set((prev) => ({
      workspaceLayout: {
        ...prev.workspaceLayout,
        leftPanelCollapsed: !prev.workspaceLayout.leftPanelCollapsed,
      },
    })),

  setAuthChecking: (checking) =>
    set({
      authState: checking ? 'CHECKING' : 'UNAUTHENTICATED',
    }),

  applyWorkspaceFromServer: (workspace) =>
    set((prev) => {
      const ws = workspace;
      const profileRaw = workspace?.workspace_profile?.value ?? null;
      const chartRaw = workspace?.chart_settings?.value ?? null;
      const layoutRaw = workspace?.workspace_layout?.value ?? null;
      const drawingsObj = workspace?.chart_drawings?.value as
        | { drawings?: unknown; toolDefaults?: unknown; templates?: unknown }
        | undefined;
      const drawingsRaw = drawingsObj?.drawings ?? null;
      const drawingDefaultsRaw = drawingsObj?.toolDefaults ?? null;
      const drawingTemplatesRaw = drawingsObj?.templates ?? null;
      const templatesRaw =
        (workspace?.chart_templates?.value as { templates?: unknown } | undefined)?.templates ?? null;
      const profile = sanitizeUserWorkspacePreferences(profileRaw);
      const { chartSettings, workspaceLayout, isPaperBuySellWidgetOpen, isHistoricalTradeLevelsVisible } =
        hydrateChartAndLayoutWithBuySellPersistence(
          chartRaw,
          layoutRaw,
          prev.currentUser?.id ?? null,
        );
      const matchingInst =
        prev.instruments.find((i) => i.id === profile.selectedInstrumentId) ||
        prev.instruments.find((i) => i.symbol === profile.selectedSymbol);
      const resolvedMultiLayout: MultiChartLayoutMode =
        profile.multiChartLayout ?? workspaceLayout.multiChartLayout ?? '1x';
      const syncedWorkspaceLayout: WorkspaceLayoutSettings = {
        ...workspaceLayout,
        multiChartLayout: resolvedMultiLayout,
      };
      return {
        appTheme: profile.theme,
        ...(profile.uiStyle ? { uiStyle: profile.uiStyle } : {}),
        watchlists: profile.watchlists,
        activeWatchlistId: profile.activeWatchlistId,
        watchlistViewPrefs: sanitizeWatchlistViewPrefs(profile.watchlistViewPrefs, DEFAULT_WATCHLIST_VIEW_PREFS),
        selectedExchange: profile.selectedExchange,
        categoryFilter: profile.categoryFilter,
        selectedInstrumentId: matchingInst?.id ?? profile.selectedInstrumentId,
        selectedSymbol: matchingInst?.symbol ?? profile.selectedSymbol,
        rightDockTab: profile.rightDockTab,
        activeChartType: profile.activeChartType,
        favoriteChartTypes: profile.favoriteChartTypes,
        activeTimeframe: profile.activeTimeframe,
        favoriteTimeframes: profile.favoriteTimeframes,
        customTimeframes: profile.customTimeframes,
        favoriteDrawingTools: profile.favoriteDrawingTools,
        activeDrawingTool: profile.activeDrawingTool,
        magnetEnabled: Boolean(profile.magnetEnabled),
        drawingsLocked: Boolean(profile.drawingsLocked),
        drawingsHidden: Boolean(profile.drawingsHidden),
        drawModeLocked: Boolean(profile.drawModeLocked),
        showFavoriteBar: profile.showFavoriteBar !== false,
        isCandleVisible: profile.isCandleVisible !== false,
        isZenMode: Boolean(profile.isZenMode),
        drawings: sanitizeUserDrawings(drawingsRaw),
        drawingToolDefaults: sanitizeDrawingToolDefaults(drawingDefaultsRaw),
        drawingTemplates: sanitizeDrawingTemplates(drawingTemplatesRaw),
        selectedDrawingId: null,
        editingDrawingId: null,
        indicators: profile.indicators,
        chartSettings,
        footprintSettings: sanitizeFootprintSettings(profile.footprintSettings, DEFAULT_FOOTPRINT_SETTINGS),
        isMarketProfileActive: Boolean(profile.isMarketProfileActive),
        marketProfileSettings: profile.marketProfileSettings ?? { ...DEFAULT_MARKET_PROFILE_SETTINGS },
        volumeProfileSettings: normalizeVolumeProfilePocColor(profile.volumeProfileSettings, DEFAULT_VOLUME_PROFILE_SETTINGS),
        frvpSettings: normalizeVolumeProfilePocColor(profile.frvpSettings, DEFAULT_FRVP_SETTINGS),
        svpSettings: normalizeVolumeProfilePocColor(profile.svpSettings, DEFAULT_SVP_SETTINGS),
        avpSettings: normalizeVolumeProfilePocColor(profile.avpSettings, DEFAULT_AVP_SETTINGS),
        adpSettings: profile.adpSettings ? { ...DEFAULT_ADP_SETTINGS, ...profile.adpSettings } : { ...DEFAULT_ADP_SETTINGS },
        frdpSettings: profile.frdpSettings ? { ...DEFAULT_FRDP_SETTINGS, ...profile.frdpSettings } : { ...DEFAULT_FRDP_SETTINGS },
        vdpSettings: profile.vdpSettings ? { ...DEFAULT_VDP_SETTINGS, ...profile.vdpSettings } : { ...DEFAULT_VDP_SETTINGS },
        isFRVPSettingsModalOpen: false,
        frvpSettingsModalTarget: 'frvp',
        chartVisibleLogicalRange: profile.chartVisibleLogicalRange ?? null,
        savedLogicalRanges: capLogicalRangesRecord({
          ...profile.savedLogicalRanges,
          ...(((ws?.chart_logical_range?.value as { savedLogicalRanges?: Record<string, { from: number; to: number }> } | undefined)?.savedLogicalRanges) ?? {}),
        }),
        chartTemplates: sanitizeChartTemplates(templatesRaw),
        workspaceLayout: syncedWorkspaceLayout,
        multiChartLayout: resolvedMultiLayout,
        isPaperBuySellWidgetOpen,
        isHistoricalTradeLevelsVisible,
        isPaperBottomPanelOpen: Boolean(profile.isPaperBottomPanelOpen),
        bottomTradingMode: profile.bottomTradingMode ?? 'paper',
        paperBottomPanelHeight: profile.paperBottomPanelHeight ?? 250,
        paperDefaultQty: profile.paperDefaultQty ?? 0.1,
        optionChainUnderlying: profile.optionChainUnderlying || 'BTC',
        optionChainExpiry: profile.optionChainExpiry || '',
        optionChainProvider: normalizeStoredOptionProvider(profile.optionChainProvider),
        oneClickRequireConfirmation: Boolean(profile.oneClickRequireConfirmation),
        ...(profile.v2TimezoneSelection
          ? { v2TimezoneSelection: profile.v2TimezoneSelection as TimezoneDisplaySelection }
          : {}),
        ...mergeHydratedScannerAndWorkspace(prev, profile),
        candles: [],
        dataGaps: [],
        candleCoverage: null,
        candleLoadError: null,
        crosshairData: null,
        latestLiveCandle: null,
        liveUpdatesCount: 0,
      };
    }),

  setAuthenticatedSession: (session) =>
    set((prev) => {
      const ws = session.workspace ?? {};
      const hasSavedProfile = Boolean(
        ws.workspace_profile?.value &&
          typeof ws.workspace_profile.value === 'object' &&
          Object.keys(ws.workspace_profile.value).length > 0,
      );
      const profile = sanitizeUserWorkspacePreferences(ws.workspace_profile?.value ?? null);
      const prevActiveTab =
        prev.chartTabs.find((t) => t.id === prev.activeTabId) ?? prev.chartTabs[0];
      const effectiveChartType: ChartType = hasSavedProfile
        ? profile.activeChartType
        : prevActiveTab?.chartType ?? prev.activeChartType;
      const effectiveTimeframe: Timeframe = hasSavedProfile
        ? profile.activeTimeframe
        : (prevActiveTab?.timeframe as Timeframe) ?? prev.activeTimeframe;
      const effectiveInstrumentId = hasSavedProfile
        ? profile.selectedInstrumentId
        : prevActiveTab?.instrumentId || prev.selectedInstrumentId;
      const effectiveSymbol = hasSavedProfile
        ? profile.selectedSymbol
        : prevActiveTab?.symbol || prev.selectedSymbol;
      const drawingsObj = ws.chart_drawings?.value as
        | { drawings?: unknown; toolDefaults?: unknown; templates?: unknown }
        | undefined;
      const drawingsRaw = drawingsObj?.drawings ?? null;
      const drawingDefaultsRaw = drawingsObj?.toolDefaults ?? null;
      const drawingTemplatesRaw = drawingsObj?.templates ?? null;
      const templatesRaw =
        (ws.chart_templates?.value as { templates?: unknown } | undefined)?.templates ?? null;
      const { chartSettings, workspaceLayout, isPaperBuySellWidgetOpen, isHistoricalTradeLevelsVisible } =
        hydrateChartAndLayoutWithBuySellPersistence(
          ws.chart_settings?.value ?? null,
          ws.workspace_layout?.value ?? null,
          session.user?.id ?? null,
        );
      const matchingInst =
        prev.instruments.find((i) => i.id === effectiveInstrumentId) ||
        prev.instruments.find((i) => i.symbol === effectiveSymbol);
      const resolvedMultiLayout: MultiChartLayoutMode = hasSavedProfile
        ? profile.multiChartLayout ?? workspaceLayout.multiChartLayout ?? '1x'
        : prev.multiChartLayout ?? workspaceLayout.multiChartLayout ?? '1x';
      const syncedWorkspaceLayout: WorkspaceLayoutSettings = {
        ...workspaceLayout,
        multiChartLayout: resolvedMultiLayout,
      };

      return {
        authState: 'AUTHENTICATED',
        currentUser: session.user ?? null,
        authRememberMe: Boolean(session.rememberMe),
        authSessionExpiresAt: session.expiresAt ?? null,
        legacyImportAvailable: Boolean(session.legacyImportAvailable),
        cloudSyncActive: Boolean(session.cloudSyncActive),
        appTheme: hasSavedProfile ? profile.theme : prev.appTheme,
        ...(profile.uiStyle ? { uiStyle: profile.uiStyle } : {}),
        watchlists: profile.watchlists,
        activeWatchlistId: profile.activeWatchlistId,
        watchlistViewPrefs: sanitizeWatchlistViewPrefs(profile.watchlistViewPrefs, DEFAULT_WATCHLIST_VIEW_PREFS),
        selectedExchange: profile.selectedExchange,
        categoryFilter: profile.categoryFilter,
        selectedInstrumentId: matchingInst?.id ?? effectiveInstrumentId,
        selectedSymbol: matchingInst?.symbol ?? effectiveSymbol,
        rightDockTab: hasSavedProfile ? profile.rightDockTab : prev.rightDockTab,
        activeChartType: effectiveChartType,
        favoriteChartTypes: profile.favoriteChartTypes,
        activeTimeframe: effectiveTimeframe,
        favoriteTimeframes: profile.favoriteTimeframes,
        customTimeframes: profile.customTimeframes,
        favoriteDrawingTools: profile.favoriteDrawingTools,
        activeDrawingTool: profile.activeDrawingTool,
        magnetEnabled: Boolean(profile.magnetEnabled),
        drawingsLocked: Boolean(profile.drawingsLocked),
        drawingsHidden: Boolean(profile.drawingsHidden),
        drawModeLocked: Boolean(profile.drawModeLocked),
        showFavoriteBar: profile.showFavoriteBar !== false,
        isCandleVisible: profile.isCandleVisible !== false,
        isZenMode: Boolean(profile.isZenMode),
        drawings:
          prev.authState === 'AUTHENTICATED' &&
          prev.currentUser?.id &&
          session.user?.id &&
          prev.currentUser.id === session.user.id &&
          prev.drawings.length > 0
            ? mergeSameUserHydratedDrawings(prev.drawings, sanitizeUserDrawings(drawingsRaw))
            : sanitizeUserDrawings(drawingsRaw),
        drawingToolDefaults: sanitizeDrawingToolDefaults(drawingDefaultsRaw),
        drawingTemplates: sanitizeDrawingTemplates(drawingTemplatesRaw),
        selectedDrawingId: null,
        editingDrawingId: null,
        indicators: profile.indicators,
        chartSettings,
        footprintSettings: sanitizeFootprintSettings(profile.footprintSettings, DEFAULT_FOOTPRINT_SETTINGS),
        isMarketProfileActive: Boolean(profile.isMarketProfileActive),
        marketProfileSettings: profile.marketProfileSettings ?? { ...DEFAULT_MARKET_PROFILE_SETTINGS },
        volumeProfileSettings: normalizeVolumeProfilePocColor(profile.volumeProfileSettings, DEFAULT_VOLUME_PROFILE_SETTINGS),
        frvpSettings: normalizeVolumeProfilePocColor(profile.frvpSettings, DEFAULT_FRVP_SETTINGS),
        svpSettings: normalizeVolumeProfilePocColor(profile.svpSettings, DEFAULT_SVP_SETTINGS),
        avpSettings: normalizeVolumeProfilePocColor(profile.avpSettings, DEFAULT_AVP_SETTINGS),
        adpSettings: profile.adpSettings ? { ...DEFAULT_ADP_SETTINGS, ...profile.adpSettings } : { ...DEFAULT_ADP_SETTINGS },
        frdpSettings: profile.frdpSettings ? { ...DEFAULT_FRDP_SETTINGS, ...profile.frdpSettings } : { ...DEFAULT_FRDP_SETTINGS },
        vdpSettings: profile.vdpSettings ? { ...DEFAULT_VDP_SETTINGS, ...profile.vdpSettings } : { ...DEFAULT_VDP_SETTINGS },
        isFRVPSettingsModalOpen: false,
        frvpSettingsModalTarget: 'frvp',
        chartVisibleLogicalRange: profile.chartVisibleLogicalRange ?? null,
        savedLogicalRanges: capLogicalRangesRecord({
          ...profile.savedLogicalRanges,
          ...(((ws?.chart_logical_range?.value as { savedLogicalRanges?: Record<string, { from: number; to: number }> } | undefined)?.savedLogicalRanges) ?? {}),
        }),
        chartTemplates: sanitizeChartTemplates(templatesRaw),
        workspaceLayout: syncedWorkspaceLayout,
        multiChartLayout: resolvedMultiLayout,
        isPaperBuySellWidgetOpen,
        isHistoricalTradeLevelsVisible,
        isPaperBottomPanelOpen: Boolean(profile.isPaperBottomPanelOpen),
        bottomTradingMode: profile.bottomTradingMode ?? 'paper',
        paperBottomPanelHeight: profile.paperBottomPanelHeight ?? 250,
        paperDefaultQty: profile.paperDefaultQty ?? 0.1,
        optionChainUnderlying: profile.optionChainUnderlying || 'BTC',
        optionChainExpiry: profile.optionChainExpiry || '',
        optionChainProvider: normalizeStoredOptionProvider(profile.optionChainProvider),
        oneClickRequireConfirmation: Boolean(profile.oneClickRequireConfirmation),
        ...(profile.v2TimezoneSelection
          ? { v2TimezoneSelection: profile.v2TimezoneSelection as TimezoneDisplaySelection }
          : {}),
        ...mergeHydratedScannerAndWorkspace(prev, profile),
        candles: [],
        dataGaps: [],
        candleCoverage: null,
        candleLoadError: null,
        crosshairData: null,
        latestLiveCandle: null,
        liveUpdatesCount: 0,
        tickerSnapshots: {},
      };
    }),

  setLegacyImportAvailable: (legacyImportAvailable) => set({ legacyImportAvailable }),

  clearAuthSessionAndResetWorkspace: () => {
    UI_LIVE_ORDER_IN_FLIGHT.clear();
    UI_LIVE_ORDER_RECENT.clear();
    UI_LIVE_CLOSE_IN_FLIGHT.clear();
    sharedCloudSyncClient.logout();
    clearUserScopedBoolPref(PAPER_BUYSELL_WIDGET_STORAGE_KEY);
    clearUserScopedBoolPref(PAPER_HISTORICAL_LEVELS_STORAGE_KEY);
    clearUserScopedBoolPref(TRADING_SHOW_BUYSELL_STORAGE_KEY);
    clearUserScopedBoolPref(LARGE_ORDER_BUBBLES_HIDDEN_STORAGE_KEY);
    clearUiSessionSnapshot();
    const defaultTab = createDefaultChartTab();
    persistChartTabs([defaultTab], defaultTab.id);
    set({
      authState: 'UNAUTHENTICATED',
      currentUser: null,
      authRememberMe: false,
      authSessionExpiresAt: null,
      legacyImportAvailable: false,
      cloudSyncActive: false,
      chartTabs: [defaultTab],
      activeTabId: defaultTab.id,
      appTheme: DEFAULT_USER_WORKSPACE_PREFERENCES.theme,
  uiStyle: readSavedUiStyle(),
      watchlists: DEFAULT_WATCHLISTS.map((w) => ({ ...w, symbols: [...w.symbols] })),
      activeWatchlistId: DEFAULT_USER_WORKSPACE_PREFERENCES.activeWatchlistId,
      watchlistViewPrefs: { ...DEFAULT_WATCHLIST_VIEW_PREFS },
      selectedExchange: DEFAULT_USER_WORKSPACE_PREFERENCES.selectedExchange,
      categoryFilter: DEFAULT_USER_WORKSPACE_PREFERENCES.categoryFilter,
      selectedInstrumentId: DEFAULT_USER_WORKSPACE_PREFERENCES.selectedInstrumentId,
      selectedSymbol: DEFAULT_USER_WORKSPACE_PREFERENCES.selectedSymbol,
      rightDockTab: DEFAULT_USER_WORKSPACE_PREFERENCES.rightDockTab,
      activeChartType: DEFAULT_USER_WORKSPACE_PREFERENCES.activeChartType,
      isCandleVisible: true,
      favoriteChartTypes: [...DEFAULT_USER_WORKSPACE_PREFERENCES.favoriteChartTypes],
      activeTimeframe: DEFAULT_USER_WORKSPACE_PREFERENCES.activeTimeframe,
      favoriteTimeframes: [...DEFAULT_USER_WORKSPACE_PREFERENCES.favoriteTimeframes],
      customTimeframes: [],
      favoriteDrawingTools: [...DEFAULT_USER_WORKSPACE_PREFERENCES.favoriteDrawingTools],
      activeDrawingTool: DEFAULT_USER_WORKSPACE_PREFERENCES.activeDrawingTool,
      magnetEnabled: false,
      magnetMode: 'off',
      drawingsLocked: false,
      drawingsHidden: false,
      drawings: [],
      drawingsHistory: [],
      drawingsFuture: [],
      drawingsHistoryBySymbol: {},
      drawingsFutureBySymbol: {},
      drawingToolDefaults: {},
      drawingTemplates: [],
      selectedDrawingId: null,
      editingDrawingId: null,
      indicators: DEFAULT_INDICATORS.map((ind) => ({ ...ind, params: { ...ind.params } })),
      selectedIndicatorId: null,
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
      footprintSettings: { ...DEFAULT_FOOTPRINT_SETTINGS },
      volumeProfileSettings: { ...DEFAULT_VOLUME_PROFILE_SETTINGS },
  frvpSettings: { ...DEFAULT_FRVP_SETTINGS },
  svpSettings: { ...DEFAULT_SVP_SETTINGS },
  avpSettings: { ...DEFAULT_AVP_SETTINGS },
  adpSettings: { ...DEFAULT_ADP_SETTINGS },
  frdpSettings: { ...DEFAULT_FRDP_SETTINGS },
  vdpSettings: { ...DEFAULT_VDP_SETTINGS },
  isFRVPSettingsModalOpen: false,
  frvpSettingsModalTarget: 'frvp',
  isDeltaProfileSettingsModalOpen: false,
  deltaProfileSettingsModalTarget: 'adp',
  selectedDeltaProfileDrawingId: null,
      chartTemplates: [],
      workspaceLayout: { ...DEFAULT_WORKSPACE_LAYOUT },
      isPaperBuySellWidgetOpen: DEFAULT_WORKSPACE_LAYOUT.paperBuySellWidgetOpen ?? true,
      isHistoricalTradeLevelsVisible: false,
      activeWorkspace: 'chart',
      scannerPreferences: cloneScannerPreferences(DEFAULT_SCANNER_PREFERENCES),
  multiChartLayout: '1x',
      candles: [],
      dataGaps: [],
      candleCoverage: null,
      candleLoadError: null,
      crosshairData: null,
      chartVisiblePriceRange: null,
      chartVisibleLogicalRange: null,
      savedLogicalRanges: {},
      chartPriceCoordinateSnapshot: null,
      isSettingsModalOpen: false,
      isIndicatorsModalOpen: false,
      isExnessSettingsModalOpen: false,
      isFyersSettingsModalOpen: false,
      isUpdateModalOpen: false,
      isAboutModalOpen: false,
      isPythonStudioOpen: false,
      isAiAssistantOpen: false,
      pythonStudioDraft: null,
      activePythonOverlays: [],
      activePythonMarkers: [],
      settingsModalSection: null,
      isHeaderSearchOpen: false,
      headerSearchTargetWatchlistId: null,
      streamState: 'DISCONNECTED',
      streamChannel: null,
      streamError: null,
      liveUpdatesCount: 0,
      latestLiveCandle: null,
      tickerSnapshots: {},
    });
  },

});
