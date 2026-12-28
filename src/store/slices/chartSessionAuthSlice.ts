import {
  hasChartOverlaySettingsDelta,
  isSameInstrumentId,
  mergeIndicatorTemplatesLww,
  sharedCloudSyncClient,
} from '../../services/cloudSyncClient';
import { resolveExchangeIanaTimezone, toChartTimezoneId, toV2TimezoneSelection } from '../../utils/timezones';
import { isCandleMatchingChart, resolveActiveInstrument } from '../../utils/live-price';
import { evaluateAnchoredOptionPrice, isOptionSymbolLike } from '../../services/trading/OptionPricingEngine';
import { getPaperAccountCurrency } from '../../services/trading/DualPaperAccounts';
import type { TimezoneDisplaySelection } from '../../types/market';
import {
  type CanonicalCandle,
  type ChartSettings,
  type ChartSettingsTemplate,
  type IndicatorTemplate,
  type IndicatorTemplateOverlaySnapshot,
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
  DEFAULT_PVP_SETTINGS,
  DEFAULT_AVP_SETTINGS,
  DEFAULT_VOLUME_BUBBLE_SETTINGS,
  DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
  DEFAULT_ADP_SETTINGS,
  DEFAULT_FRDP_SETTINGS,
  DEFAULT_VDP_SETTINGS,
  DEFAULT_MARKET_PROFILE_SETTINGS,
  DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS,
  DEFAULT_LIQUIDITY_RADAR_SETTINGS,
  DEFAULT_FIFTY_TWO_WEEK_HL_SETTINGS,
  DEFAULT_CPR_PIVOTS_SETTINGS,
  DEFAULT_PREV_HLC_SETTINGS,
  DEFAULT_ORB_SETTINGS,
  DEFAULT_BOS_CHOCH_SETTINGS,
  DEFAULT_FVG_SETTINGS,
  DEFAULT_OB_EQHL_SETTINGS,
  DEFAULT_AUTO_SR_SETTINGS,
  DEFAULT_AUTO_FIB_SETTINGS,
  DEFAULT_CANDLE_PATTERNS_SETTINGS,
  DEFAULT_LINREG_CHANNEL_SETTINGS,
  DEFAULT_ZIGZAG_SETTINGS,
} from '../../types/market';
import {
  buildIntraBarTicks,
  buildSubBarReplayTicks,
  resolveCandleDurationMs,
  type ReplayGranularity,
  type ReplayMicroTick,
  type ReplaySubBarSource,
} from '../../utils/tickReplayEngine';
import {
  getVisibleMultiChartTabIds,
  multiChartSyncBus,
  RESET_REPLAY_STATE,
} from '../../utils/multiChartSyncBus';
import { DEFAULT_HOTKEY_BINDINGS, normalizeComboString, type HotkeyBindingMap } from '../../utils/hotkeyManager';
import { multiWindowLinkBus } from '../../utils/multiWindowLinkBus';
import { alertAudioManager } from '../../utils/alert-audio';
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
  alertEvalBaselineMap,
  doesAlertMatchInstrument,
  createDefaultChartTab,
  persistChartTabs,
  capLogicalRangesRecord,
  persistStoredCustomScripts,
  loadStoredIndicatorTemplates,
  persistIndicatorTemplates,
  clearUiSessionSnapshot,
  PAPER_BUYSELL_WIDGET_STORAGE_KEY,
  PAPER_HISTORICAL_LEVELS_STORAGE_KEY,
  TRADING_SHOW_BUYSELL_STORAGE_KEY,
  persistUserScopedBoolPref,
  clearUserScopedBoolPref,
  DEFAULT_WATCHLISTS,
  DEFAULT_WATCHLIST_VIEW_PREFS,
  DEFAULT_INDICATORS,
  normalizeStoredOptionProvider,
  resolveDesktopPaperAccountId,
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
  sanitizeIndicatorTemplates,
  normalizeVolumeProfilePocColor,
  sanitizeVdtTripleProfileSettings,
  sanitizeLiquidityRadarSettings,
  sanitizeFiftyTwoWeekHighLowSettings,
  sanitizeCprPivotsSettings,
  sanitizePrevHighLowSettings,
  sanitizeOrbSettings,
  sanitizeBosChochSettings,
  sanitizeFvgSettings,
  sanitizeObEqhlSettings,
  sanitizeAutoSrSettings,
  sanitizeAutoFibSettings,
  sanitizeCandlePatternsSettings,
  sanitizeLinRegChannelSettings,
  sanitizeZigZagSettings,
  sanitizeVolumeBubbleSettings,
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
  computePositionPnLMetrics,
  resolveEffectivePaperSpec,
  sumPositionsUnrealizedInAccountCurrency,
} from '../tradingHelpers';

export type ChartSessionAuthSlice = Pick<
  AppState,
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
  | 'setReplaySubBarData'
  | 'setReplaySubBarLoading'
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
  | 'updateVdtProfileSettings'
  | 'resetVdtProfileSettings'
  | 'toggleVdtProfile'
  | 'openVdtProfileSettingsModal'
  | 'closeVdtProfileSettingsModal'
  | 'updateLiquidityRadarSettings'
  | 'resetLiquidityRadarSettings'
  | 'toggleLiquidityRadar'
  | 'openLiquidityRadarSettingsModal'
  | 'closeLiquidityRadarSettingsModal'
  | 'updateFiftyTwoWeekSettings'
  | 'resetFiftyTwoWeekSettings'
  | 'toggleFiftyTwoWeek'
  | 'openFiftyTwoWeekSettingsModal'
  | 'closeFiftyTwoWeekSettingsModal'
  | 'updateCprPivotsSettings'
  | 'resetCprPivotsSettings'
  | 'toggleCprPivots'
  | 'updatePrevHighLowSettings'
  | 'resetPrevHighLowSettings'
  | 'togglePrevHighLow'
  | 'updateOrbSettings'
  | 'resetOrbSettings'
  | 'toggleOrb'
  | 'openTier1LevelsSettingsModal'
  | 'closeTier1LevelsSettingsModal'
  | 'updateBosChochSettings'
  | 'resetBosChochSettings'
  | 'toggleBosChoch'
  | 'updateFvgSettings'
  | 'resetFvgSettings'
  | 'toggleFvg'
  | 'updateObEqhlSettings'
  | 'resetObEqhlSettings'
  | 'toggleObEqhl'
  | 'updateAutoSrSettings'
  | 'resetAutoSrSettings'
  | 'toggleAutoSr'
  | 'openTier2SmcSettingsModal'
  | 'closeTier2SmcSettingsModal'
  | 'updateAutoFibSettings'
  | 'resetAutoFibSettings'
  | 'toggleAutoFib'
  | 'updateCandlePatternsSettings'
  | 'resetCandlePatternsSettings'
  | 'toggleCandlePatterns'
  | 'updateLinRegChannelSettings'
  | 'resetLinRegChannelSettings'
  | 'toggleLinRegChannel'
  | 'updateZigZagSettings'
  | 'resetZigZagSettings'
  | 'toggleZigZag'
  | 'openTier4OverlaySettingsModal'
  | 'closeTier4OverlaySettingsModal'
  | 'updateFootprintSettings'
  | 'resetFootprintSettings'
  | 'toggleFootprintMode'
  | 'updateVolumeProfileSettings'
  | 'toggleVolumeProfile'
  | 'updateFRVPSettings'
  | 'toggleFRVP'
  | 'updateSVPSettings'
  | 'toggleSVP'
  | 'updatePVPSettings'
  | 'togglePVP'
  | 'updateVolumeBubbleSettings'
  | 'toggleVolumeBubbles'
  | 'resetVolumeBubbleSettings'
  | 'setVolumeBubbleSettingsModalOpen'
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
  | 'saveIndicatorTemplate'
  | 'applyIndicatorTemplate'
  | 'renameIndicatorTemplate'
  | 'toggleFavoriteIndicatorTemplate'
  | 'deleteIndicatorTemplate'
  | 'clearAllIndicatorsAndOverlays'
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
  | 'setUserManualModalOpen'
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

function isSpecialWorkspaceTab(tab: Pick<ChartTabItem, 'tabType'> | undefined | null): boolean {
  return (
    tab?.tabType === 'option-chain' ||
    tab?.tabType === 'scanner' ||
    tab?.tabType === 'journal' ||
    tab?.tabType === 'calendar' ||
    tab?.tabType === 'cot'
  );
}

// Monotonic sequence guard for deferred Bar Replay paper evaluations so stale setTimeout callbacks
// from an earlier step can never fire after backward scrub, symbol/timeframe switch, or exit.
let replayEvalSeq = 0;

function markToMarketReplayPositions(
  prev: Pick<
    AppState,
    | 'paperPositions'
    | 'paperAccount'
    | 'paperAccountsById'
    | 'activePaperAccountId'
    | 'selectedInstrumentId'
    | 'selectedSymbol'
    | 'instruments'
    | 'tickerSnapshots'
    | 'paperBrokerProfile'
  >,
  price: number,
  nowMs?: number,
): Partial<AppState> {
  if (!Number.isFinite(price) || price <= 0) return {};
  let changed = false;
  const targetInst = prev.selectedInstrumentId;
  const targetSym = prev.selectedSymbol.toUpperCase();
  const evalNow = typeof nowMs === 'number' && Number.isFinite(nowMs) && nowMs > 0 ? nowMs : Date.now();
  const updatedPositions = prev.paperPositions.map((pos) => {
    if (!pos.isReplay) return pos;
    const matches =
      (targetInst && isSameInstrumentId(pos.instrumentId, targetInst)) ||
      pos.symbol.toUpperCase() === targetSym ||
      Boolean(
        pos.optionDetails?.underlyingSymbol &&
          pos.optionDetails.underlyingSymbol.toUpperCase() === targetSym,
      );
    if (!matches) return pos;
    changed = true;
    const inst = prev.instruments.find(
      (i) => i.id === pos.instrumentId || i.symbol.toUpperCase() === pos.symbol.toUpperCase(),
    );
    const { spec: effectiveSpec, multiplier: mult } = resolveEffectivePaperSpec({
      instrument: inst,
      symbol: pos.symbol,
      multiplierOverride: pos.multiplier,
      exchangeHint: pos.exchange,
      brokerProfile: pos.optionDetails ? 'AUTO' : prev.paperBrokerProfile,
      isOption: Boolean(pos.optionDetails),
    });
    const isDirectOptionChart =
      Boolean(pos.optionDetails) &&
      ((targetInst && isSameInstrumentId(pos.instrumentId, targetInst)) ||
        pos.symbol.toUpperCase() === targetSym);
    const markPrice =
      pos.optionDetails && !isDirectOptionChart
        ? evaluateAnchoredOptionPrice(
            pos.optionDetails,
            price,
            evalNow,
            pos.optionDetails.lastExchangeQuote,
            pos.entryTimeMs,
          ).currentMarkPrice
        : price;
    const metrics = computePositionPnLMetrics(
      effectiveSpec,
      pos.symbol,
      pos.side,
      pos.qty,
      mult,
      pos.entryPrice,
      markPrice,
      pos.feesPaid ?? 0,
      prev.tickerSnapshots,
    );
    return {
      ...pos,
      currentPrice: markPrice,
      unrealizedPnl: metrics.netPnl,
      unrealizedPnlPercent: metrics.pnlPercent,
    };
  });
  if (!changed) return {};
  // Recalculate equity across all affected paper accounts so displayed equity stays in sync on rewind
  const nextAccountsById = { ...prev.paperAccountsById };
  for (const acctId of Object.keys(nextAccountsById) as Array<keyof typeof nextAccountsById>) {
    const baseAcct = nextAccountsById[acctId];
    if (!baseAcct) continue;
    const acctCurr = baseAcct.currency || getPaperAccountCurrency(acctId);
    const scopedPos = updatedPositions.filter((p) => resolveDesktopPaperAccountId(p) === acctId);
    const totalUnreal = sumPositionsUnrealizedInAccountCurrency(scopedPos, acctCurr, prev.tickerSnapshots);
    nextAccountsById[acctId] = {
      ...baseAcct,
      equity: baseAcct.balance + totalUnreal,
    };
  }
  const nextActiveAccount = nextAccountsById[prev.activePaperAccountId] ?? prev.paperAccount;
  return {
    paperPositions: updatedPositions,
    paperAccountsById: nextAccountsById,
    paperAccount: nextActiveAccount,
  };
}

export const createChartSessionAuthSlice = (set: StoreSet, get: StoreGet): ChartSessionAuthSlice => ({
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
      const activeChartTab = isSpecialWorkspaceTab(activeTab) ? undefined : activeTab;
      const targetId = activeChartTab?.instrumentId || prev.selectedInstrumentId;
      const targetSym = activeChartTab?.symbol || prev.selectedSymbol;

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

      const syncAllSlots = prev.multiChartLayout !== '1x' && prev.multiChartSync.symbol;
      const visibleSlotIds = syncAllSlots
        ? getVisibleMultiChartTabIds(prev.chartTabs, prev.activeTabId, prev.multiChartLayout)
        : null;
      const updatedTabs = prev.chartTabs.map((t) =>
        (t.id === prev.activeTabId || (visibleSlotIds !== null && visibleSlotIds.has(t.id))) &&
        !isSpecialWorkspaceTab(t)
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
        ...(instrumentChanged ? { activePythonOverlays: [], activePythonMarkers: [] } : {}),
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
        replaySubBarTimeframe: null,
        replaySubBarCandles: [],
        replaySubBarLoading: false,
        replaySubBarSource: null,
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
      const syncAllSlots = prev.multiChartLayout !== '1x' && prev.multiChartSync.symbol;
      const visibleSlotIds = syncAllSlots
        ? getVisibleMultiChartTabIds(prev.chartTabs, prev.activeTabId, prev.multiChartLayout)
        : null;
      const updatedTabs = prev.chartTabs.map((t) =>
        (t.id === prev.activeTabId || (visibleSlotIds !== null && visibleSlotIds.has(t.id))) &&
        !isSpecialWorkspaceTab(t)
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
      const symbolChanged = prev.selectedInstrumentId !== nextInstId || prev.selectedSymbol !== nextSymb;
      return {
        selectedInstrumentId: nextInstId,
        selectedSymbol: nextSymb,
        chartTabs: updatedTabs,
        ...exchangeTzSync,
        candleLoadError: null,
        crosshairData: null,
        latestLiveCandle: null,
        ...(symbolChanged ? { candles: [], activePythonOverlays: [], activePythonMarkers: [] } : {}),
        chartVisiblePriceRange: null,
        chartPriceCoordinateSnapshot: null,
        isReplayActive: false,
        isReplaySelecting: false,
        isReplayPlaying: false,
        replayCutIndex: 0,
        replayFullCandles: [],
        replayTickIndex: 0,
        replayCurrentTicks: [],
        replaySubBarTimeframe: null,
        replaySubBarCandles: [],
        replaySubBarLoading: false,
        replaySubBarSource: null,
      };
    }),

  setCategoryFilter: (categoryFilter) => set({ categoryFilter }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setIsRefreshingCatalog: (isRefreshingCatalog) => set({ isRefreshingCatalog }),
  setActiveTimeframe: (activeTimeframe) =>
    set((prev) => {
      const syncAllSlots = prev.multiChartLayout !== '1x' && prev.multiChartSync.timeframe;
      const visibleSlotIds = syncAllSlots
        ? getVisibleMultiChartTabIds(prev.chartTabs, prev.activeTabId, prev.multiChartLayout)
        : null;
      const updatedTabs = prev.chartTabs.map((t) =>
        (t.id === prev.activeTabId || (visibleSlotIds !== null && visibleSlotIds.has(t.id))) &&
        !isSpecialWorkspaceTab(t)
          ? {
              ...t,
              timeframe: activeTimeframe,
              title: `${t.symbol} · ${activeTimeframe}`,
            }
          : t,
      );
      persistChartTabs(updatedTabs, prev.activeTabId);
      const tfChanged = prev.activeTimeframe !== activeTimeframe;
      return {
        activeTimeframe,
        chartTabs: updatedTabs,
        candleLoadError: null,
        crosshairData: null,
        latestLiveCandle: null,
        ...(tfChanged ? { activePythonOverlays: [], activePythonMarkers: [] } : {}),
        ...(prev.isReplayActive && tfChanged ? { candles: [] } : {}),
        isReplayActive: false,
        isReplaySelecting: false,
        isReplayPlaying: false,
        replayCutIndex: 0,
        replayFullCandles: [],
        replayTickIndex: 0,
        replayCurrentTicks: [],
        replaySubBarTimeframe: null,
        replaySubBarCandles: [],
        replaySubBarLoading: false,
        replaySubBarSource: null,
      };
    }),
  setActiveChartType: (activeChartType) =>
    set((prev) => {
      const updatedTabs = prev.chartTabs.map((t) =>
        t.id === prev.activeTabId && !isSpecialWorkspaceTab(t)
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
      replayEvalSeq += 1;
      const fullCandles = prev.replayFullCandles.length > 0 ? prev.replayFullCandles : prev.candles;
      const initialCut = Math.max(0, fullCandles.length - 1);
      return {
        isReplayActive: true,
        isReplaySelecting: true,
        isReplayPlaying: false,
        selectedDrawingId: null,
        activeDrawingTool: 'crosshair',
        latestLiveCandle: null,
        replayFullCandles: fullCandles,
        replayCutIndex: prev.isReplayActive ? prev.replayCutIndex : initialCut,
      };
    }),

  cancelReplaySelect: () =>
    set({
      isReplaySelecting: false,
    }),

  setReplayCutIndex: (index: number) => {
    let barsToEvaluate: CanonicalCandle[] = [];
    set((prev) => {
      const full = prev.replayFullCandles.length > 0 ? prev.replayFullCandles : prev.candles;
      if (full.length === 0) {
        return { isReplaySelecting: false };
      }
      replayEvalSeq += 1;
      const clamped = Math.max(0, Math.min(full.length - 1, Math.floor(index)));
      const sliced = full.slice(0, clamped + 1);
      const currentCandle = full[clamped];
      const isForwardJump = prev.isReplayActive && clamped > prev.replayCutIndex;
      if (
        isForwardJump &&
        (prev.paperPositions.some((p) => p.isReplay) ||
          prev.paperOrders.some((o) => o.isReplay && o.status === 'OPEN'))
      ) {
        barsToEvaluate = full.slice(prev.replayCutIndex + 1, clamped + 1);
      }
      const mtmPatch =
        !isForwardJump && currentCandle
          ? markToMarketReplayPositions(prev, currentCandle.close, currentCandle.openTimeMs)
          : {};
      return {
        ...mtmPatch,
        isReplayActive: true,
        isReplaySelecting: false,
        isReplayPlaying: false,
        selectedDrawingId: null,
        activeDrawingTool: 'crosshair',
        latestLiveCandle: null,
        replayCutIndex: clamped,
        replayFullCandles: full,
        replayTickIndex: 0,
        replayCurrentTicks: [],
        candles: sliced,
      };
    });
    // Synchronously evaluate every skipped intermediate bar on forward jumps (early-exiting if no open replay targets)
    for (let i = 0; i < barsToEvaluate.length; i++) {
      const s = get();
      if (!s.isReplayActive) break;
      if (
        !s.paperPositions.some((p) => p.isReplay) &&
        !s.paperOrders.some((o) => o.isReplay && o.status === 'OPEN')
      ) {
        break;
      }
      const bar = barsToEvaluate[i];
      if (bar) {
        s.evaluatePaperOrdersAndPositions(bar, bar.openTimeMs);
      }
    }
  },

  stepReplayForward: () => {
    let syncEval: { bar: CanonicalCandle; tsMs: number } | null = null;
    set((prev) => {
      const full = prev.replayFullCandles;
      if (!prev.isReplayActive || full.length === 0) return {};
      replayEvalSeq += 1;
      const isIntraBarMode = prev.replayGranularity === 'tick' || prev.replayGranularity === 'subbar';
      const hasReplayTargets =
        prev.paperPositions.some((p) => p.isReplay) ||
        prev.paperOrders.some((o) => o.isReplay && o.status === 'OPEN');

      if (isIntraBarMode) {
        // Continue within current bar's sub-bar / micro-tick sequence if steps remain
        if (prev.replayCurrentTicks.length > 0 && prev.replayTickIndex < prev.replayCurrentTicks.length - 1) {
          const nextTickIdx = prev.replayTickIndex + 1;
          const tick = prev.replayCurrentTicks[nextTickIdx];
          const updatedCandles = prev.candles.slice();
          if (updatedCandles.length > 0) {
            updatedCandles[updatedCandles.length - 1] = tick.formingCandle;
          } else {
            updatedCandles.push(tick.formingCandle);
          }
          if (hasReplayTargets) {
            syncEval = {
              bar: {
                ...tick.formingCandle,
                open: tick.prevPrice,
                high: tick.stepHigh,
                low: tick.stepLow,
                close: tick.price,
              },
              tsMs: tick.timestampMs,
            };
          }
          return {
            replayTickIndex: nextTickIdx,
            replaySubBarSource: tick.source ?? prev.replaySubBarSource,
            candles: updatedCandles,
          };
        }

        // Advance to next bar and start its real sub-bar or micro-tick sequence at step 0
        const nextIdx = prev.replayCutIndex + 1;
        if (nextIdx >= full.length) {
          if (prev.isReplayPlaying) {
            return {
              isReplayActive: false,
              isReplaySelecting: false,
              isReplayPlaying: false,
              replayCutIndex: 0,
              replayTickIndex: 0,
              replayCurrentTicks: [],
              replaySubBarTimeframe: null,
              replaySubBarCandles: [],
              replaySubBarLoading: false,
              replaySubBarSource: null,
              replayFullCandles: [],
              candles: full,
            };
          }
          return { isReplayPlaying: false };
        }
        const nextBar = full[nextIdx];
        const barDurMs = resolveCandleDurationMs(nextBar, 60_000);
        let ticks: ReplayMicroTick[];
        let source: ReplaySubBarSource;
        if (prev.replayGranularity === 'subbar') {
          const built = buildSubBarReplayTicks(
            nextBar,
            prev.replaySubBarCandles,
            barDurMs,
            prev.replayTicksPerBar,
          );
          ticks = built.ticks;
          source = built.source;
        } else {
          ticks = buildIntraBarTicks(nextBar, prev.replayTicksPerBar, barDurMs);
          source = 'synthetic';
        }
        const firstTick = ticks[0];
        const sliced = full.slice(0, nextIdx);
        sliced.push(firstTick.formingCandle);
        if (hasReplayTargets) {
          syncEval = {
            bar: {
              ...firstTick.formingCandle,
              open: firstTick.prevPrice,
              high: firstTick.stepHigh,
              low: firstTick.stepLow,
              close: firstTick.price,
            },
            tsMs: firstTick.timestampMs,
          };
        }
        return {
          replayCutIndex: nextIdx,
          replayTickIndex: 0,
          replayCurrentTicks: ticks,
          replaySubBarSource: source,
          candles: sliced,
        };
      }

      // Standard Bar-by-Bar stepping
      const nextIdx = prev.replayCutIndex + 1;
      if (nextIdx >= full.length) {
        if (prev.isReplayPlaying) {
          return {
            isReplayActive: false,
            isReplaySelecting: false,
            isReplayPlaying: false,
            replayCutIndex: 0,
            replayTickIndex: 0,
            replayCurrentTicks: [],
            replaySubBarTimeframe: null,
            replaySubBarCandles: [],
            replaySubBarLoading: false,
            replaySubBarSource: null,
            replayFullCandles: [],
            candles: full,
          };
        }
        return { isReplayPlaying: false };
      }
      const nextCandle = full[nextIdx];
      if (nextCandle && hasReplayTargets) {
        syncEval = { bar: nextCandle, tsMs: nextCandle.openTimeMs };
      }
      return {
        replayCutIndex: nextIdx,
        replayTickIndex: 0,
        replayCurrentTicks: [],
        candles: full.slice(0, nextIdx + 1),
      };
    });
    // Synchronous evaluation guarantees rapid stepping / 10x sub-bar playback NEVER drops SL/TP or Limit fills
    if (syncEval) {
      const target = syncEval as { bar: CanonicalCandle; tsMs: number };
      const s = get();
      if (s.isReplayActive) {
        s.evaluatePaperOrdersAndPositions(target.bar, target.tsMs);
      }
    }
  },

  stepReplayBackward: () =>
    set((prev) => {
      const full = prev.replayFullCandles;
      if (!prev.isReplayActive || full.length === 0) return {};
      replayEvalSeq += 1;
      const isIntraBarMode = prev.replayGranularity === 'tick' || prev.replayGranularity === 'subbar';

      // In tick / subbar mode, step back 1 step within the current bar before stepping to previous bar.
      // Never trigger forward SL/TP/limit fills when rewinding time backward, but do mark-to-market open replay positions.
      if (isIntraBarMode && prev.replayCurrentTicks.length > 0 && prev.replayTickIndex > 0) {
        const prevTickIdx = prev.replayTickIndex - 1;
        const tick = prev.replayCurrentTicks[prevTickIdx];
        const updatedCandles = prev.candles.slice();
        if (updatedCandles.length > 0) {
          updatedCandles[updatedCandles.length - 1] = tick.formingCandle;
        }
        const mtmPatch = markToMarketReplayPositions(prev, tick.price);
        return {
          ...mtmPatch,
          replayTickIndex: prevTickIdx,
          replaySubBarSource: tick.source ?? prev.replaySubBarSource,
          candles: updatedCandles,
        };
      }

      const prevIdx = prev.replayCutIndex - 1;
      if (prevIdx < 0) return {};
      const prevCandle = full[prevIdx];
      const mtmPatch = prevCandle ? markToMarketReplayPositions(prev, prevCandle.close) : {};
      if (isIntraBarMode && prevCandle) {
        const barDurMs = resolveCandleDurationMs(prevCandle, 60_000);
        const built =
          prev.replayGranularity === 'subbar'
            ? buildSubBarReplayTicks(
                prevCandle,
                prev.replaySubBarCandles,
                barDurMs,
                prev.replayTicksPerBar,
              )
            : {
                ticks: buildIntraBarTicks(prevCandle, prev.replayTicksPerBar, barDurMs),
                source: 'synthetic' as ReplaySubBarSource,
              };
        return {
          ...mtmPatch,
          replayCutIndex: prevIdx,
          replayTickIndex: Math.max(0, built.ticks.length - 1),
          replayCurrentTicks: built.ticks,
          replaySubBarSource: built.source,
          candles: full.slice(0, prevIdx + 1),
        };
      }
      return {
        ...mtmPatch,
        replayCutIndex: prevIdx,
        replayTickIndex: 0,
        replayCurrentTicks: [],
        candles: full.slice(0, prevIdx + 1),
      };
    }),

  toggleReplayPlay: () =>
    set((prev) => {
      if (!prev.isReplayActive) return {};
      const isIntraBarMode = prev.replayGranularity === 'tick' || prev.replayGranularity === 'subbar';
      const hasRemainingTicks =
        isIntraBarMode &&
        prev.replayCurrentTicks.length > 0 &&
        prev.replayTickIndex < prev.replayCurrentTicks.length - 1;
      if (!prev.isReplayPlaying && prev.replayCutIndex >= prev.replayFullCandles.length - 1 && !hasRemainingTicks) {
        // TradingView behavior: once Replay reaches the final live bar, pressing Play closes Bar Replay
        // and returns cleanly to the live current price — never wrapping backward to Bar 1.
        const restored = prev.replayFullCandles.length > 0 ? prev.replayFullCandles : prev.candles;
        return {
          isReplayActive: false,
          isReplaySelecting: false,
          isReplayPlaying: false,
          replayCutIndex: 0,
          replayTickIndex: 0,
          replayCurrentTicks: [],
          replaySubBarTimeframe: null,
          replaySubBarCandles: [],
          replaySubBarLoading: false,
          replaySubBarSource: null,
          replayFullCandles: [],
          candles: restored,
        };
      }
      return { isReplayPlaying: !prev.isReplayPlaying };
    }),

  setReplaySpeed: (ms: number) =>
    set({ replaySpeedMs: Math.max(50, Math.min(10000, ms)) }),

  setReplayGranularity: (mode: ReplayGranularity) => {
    let completedBarToEval: {
      instrumentId: string;
      symbol: string;
      candle: CanonicalCandle;
    } | null = null;
    set((prev) => {
      const isMidFormingBar =
        prev.isReplayActive &&
        prev.replayCurrentTicks.length > 0 &&
        prev.replayTickIndex < prev.replayCurrentTicks.length - 1;
      // Switching tick/subbar -> bar mid-bar explicitly completes the current bar (and we evaluate
      // Replay SL/TP/orders against it synchronously below). Switching between tick <-> subbar
      // mid-bar snaps back cleanly to the last closed bar (cutIndex - 1) so no future close leaks!
      const rewindOnMidBar = isMidFormingBar && mode !== 'bar';
      const safeCutIdx = rewindOnMidBar ? Math.max(0, prev.replayCutIndex - 1) : prev.replayCutIndex;
      const safeCandle =
        prev.isReplayActive && prev.replayFullCandles.length > 0
          ? prev.replayFullCandles[safeCutIdx]
          : null;
      if (isMidFormingBar && mode === 'bar' && safeCandle) {
        completedBarToEval = {
          instrumentId: prev.selectedInstrumentId || prev.selectedSymbol,
          symbol: prev.selectedSymbol,
          candle: safeCandle,
        };
      }
      const mtmPatch =
        rewindOnMidBar && safeCandle
          ? markToMarketReplayPositions(prev, safeCandle.close, safeCandle.openTimeMs)
          : {};
      return {
        ...mtmPatch,
        replayGranularity: mode,
        replayTickIndex: 0,
        replayCurrentTicks: [],
        replayCutIndex: safeCutIdx,
        replaySubBarSource:
          mode === 'subbar'
            ? prev.replaySubBarCandles.length > 0
              ? 'real'
              : 'synthetic'
            : null,
        ...(prev.isReplayActive && prev.replayFullCandles.length > 0
          ? { candles: prev.replayFullCandles.slice(0, safeCutIdx + 1) }
          : {}),
      };
    });
    if (completedBarToEval) {
      const ev = completedBarToEval as {
        instrumentId: string;
        symbol: string;
        candle: CanonicalCandle;
      };
      const s = get();
      if (s.isReplayActive) {
        s.evaluatePaperOrdersAndPositions(ev.candle, ev.candle.openTimeMs);
      }
    }
  },

  setReplayTicksPerBar: (ticksPerBar: number) =>
    set((prev) => {
      const isMidFormingBar =
        prev.isReplayActive &&
        prev.replayCurrentTicks.length > 0 &&
        prev.replayTickIndex < prev.replayCurrentTicks.length - 1;
      const safeCutIdx = isMidFormingBar ? Math.max(0, prev.replayCutIndex - 1) : prev.replayCutIndex;
      const safeCandle =
        prev.isReplayActive && prev.replayFullCandles.length > 0
          ? prev.replayFullCandles[safeCutIdx]
          : null;
      const mtmPatch =
        isMidFormingBar && safeCandle
          ? markToMarketReplayPositions(prev, safeCandle.close, safeCandle.openTimeMs)
          : {};
      return {
        ...mtmPatch,
        replayTicksPerBar: Math.max(4, Math.min(60, Math.round(ticksPerBar))),
        replayTickIndex: 0,
        replayCurrentTicks: [],
        replayCutIndex: safeCutIdx,
        ...(prev.isReplayActive && prev.replayFullCandles.length > 0
          ? { candles: prev.replayFullCandles.slice(0, safeCutIdx + 1) }
          : {}),
      };
    }),

  setReplaySubBarData: ({ timeframe, candles: subCandles, loading = false }) =>
    set((prev) => {
      let alreadySorted = true;
      for (let i = 1; i < subCandles.length; i++) {
        if (subCandles[i].openTimeMs < subCandles[i - 1].openTimeMs) {
          alreadySorted = false;
          break;
        }
      }
      const sorted =
        !alreadySorted && subCandles.length > 1
          ? [...subCandles].sort((a, b) => a.openTimeMs - b.openTimeMs)
          : subCandles.slice();
      return {
        replaySubBarTimeframe: timeframe,
        replaySubBarCandles: sorted,
        replaySubBarLoading: loading,
        replaySubBarSource:
          prev.replayGranularity === 'subbar'
            ? sorted.length > 0
              ? 'real'
              : 'synthetic'
            : prev.replaySubBarSource,
      };
    }),

  setReplaySubBarLoading: (loading: boolean) =>
    set({ replaySubBarLoading: loading }),

  exitReplay: () =>
    set((prev) => {
      replayEvalSeq += 1;
      const restored = prev.replayFullCandles.length > 0 ? prev.replayFullCandles : prev.candles;
      return {
        isReplayActive: false,
        isReplaySelecting: false,
        isReplayPlaying: false,
        replayCutIndex: 0,
        replayTickIndex: 0,
        replayCurrentTicks: [],
        replaySubBarTimeframe: null,
        replaySubBarCandles: [],
        replaySubBarLoading: false,
        replaySubBarSource: null,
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
      if (prev.multiChartLayout !== '1x' && (patch.symbol === true || patch.timeframe === true)) {
        const visibleSlotIds = getVisibleMultiChartTabIds(
          prev.chartTabs,
          prev.activeTabId,
          prev.multiChartLayout,
        );
        const updatedTabs = prev.chartTabs.map((t) => {
          if (!visibleSlotIds.has(t.id) || isSpecialWorkspaceTab(t)) return t;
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

      const syncAllSlots = prev.multiChartLayout !== '1x' && prev.multiChartSync.symbol;
      const visibleSlotIds = syncAllSlots
        ? getVisibleMultiChartTabIds(prev.chartTabs, prev.activeTabId, prev.multiChartLayout)
        : null;
      const updatedTabs = prev.chartTabs.map((t) =>
        (t.id === prev.activeTabId || (visibleSlotIds !== null && visibleSlotIds.has(t.id))) &&
        !isSpecialWorkspaceTab(t)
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
        ...(instrumentChanged ? { activePythonOverlays: [], activePythonMarkers: [] } : {}),
        candleLoadError: null,
        crosshairData: null,
        latestLiveCandle: null,
        chartVisiblePriceRange: null,
        chartVisibleLogicalRange: null,
        chartPriceCoordinateSnapshot: null,
        ...RESET_REPLAY_STATE,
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

      const overlayChanged = hasChartOverlaySettingsDelta(prev.chartSettings, nextSettings);
      const overlayTsPatch = overlayChanged ? { chartOverlaysUpdatedAtMs: Date.now() } : {};

      const tzChanged = nextSettings.timezone !== prev.chartSettings.timezone;
      if (tzChanged) {
        const activeInst = resolveActiveInstrument(
          prev.instruments,
          prev.selectedInstrumentId,
          prev.selectedSymbol,
        );
        const exchangeIana = resolveExchangeIanaTimezone(activeInst);
        const nextV2Tz = toV2TimezoneSelection(nextSettings.timezone, new Date(), exchangeIana);
        return {
          chartSettings: nextSettings,
          v2TimezoneSelection: nextV2Tz,
          ...overlayTsPatch,
          ...nextTabsPatch,
        };
      }
      return {
        chartSettings: nextSettings,
        ...overlayTsPatch,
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
  updateVdtProfileSettings: (partial) =>
    set((prev) => ({
      vdtProfileSettings: sanitizeVdtTripleProfileSettings(
        { ...prev.vdtProfileSettings, ...partial },
        prev.vdtProfileSettings,
      ),
    })),
  resetVdtProfileSettings: () =>
    set((prev) => ({
      vdtProfileSettings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS, enabled: prev.vdtProfileSettings.enabled },
    })),
  toggleVdtProfile: () =>
    set((prev) => ({
      vdtProfileSettings: {
        ...prev.vdtProfileSettings,
        enabled: !prev.vdtProfileSettings.enabled,
        hidden: false,
      },
    })),
  openVdtProfileSettingsModal: () => set({ isVdtProfileSettingsOpen: true }),
  closeVdtProfileSettingsModal: () => set({ isVdtProfileSettingsOpen: false }),
  updateLiquidityRadarSettings: (partial) =>
    set((prev) => ({
      liquidityRadarSettings: sanitizeLiquidityRadarSettings(
        { ...prev.liquidityRadarSettings, ...partial },
        prev.liquidityRadarSettings,
      ),
    })),
  resetLiquidityRadarSettings: () =>
    set((prev) => ({
      liquidityRadarSettings: {
        ...DEFAULT_LIQUIDITY_RADAR_SETTINGS,
        enabled: prev.liquidityRadarSettings.enabled,
      },
    })),
  toggleLiquidityRadar: () =>
    set((prev) => ({
      liquidityRadarSettings: {
        ...prev.liquidityRadarSettings,
        enabled: !prev.liquidityRadarSettings.enabled,
        hidden: false,
      },
    })),
  openLiquidityRadarSettingsModal: () => set({ isLiquidityRadarSettingsOpen: true }),
  closeLiquidityRadarSettingsModal: () => set({ isLiquidityRadarSettingsOpen: false }),
  updateFiftyTwoWeekSettings: (partial) =>
    set((prev) => ({
      fiftyTwoWeekSettings: sanitizeFiftyTwoWeekHighLowSettings(
        {
          ...prev.fiftyTwoWeekSettings,
          ...partial,
          highLine: partial.highLine
            ? { ...prev.fiftyTwoWeekSettings.highLine, ...partial.highLine }
            : prev.fiftyTwoWeekSettings.highLine,
          lowLine: partial.lowLine
            ? { ...prev.fiftyTwoWeekSettings.lowLine, ...partial.lowLine }
            : prev.fiftyTwoWeekSettings.lowLine,
          midLine: partial.midLine
            ? { ...prev.fiftyTwoWeekSettings.midLine, ...partial.midLine }
            : prev.fiftyTwoWeekSettings.midLine,
          visibility: partial.visibility
            ? { ...prev.fiftyTwoWeekSettings.visibility, ...partial.visibility }
            : prev.fiftyTwoWeekSettings.visibility,
        },
        prev.fiftyTwoWeekSettings,
      ),
    })),
  resetFiftyTwoWeekSettings: () =>
    set((prev) => ({
      fiftyTwoWeekSettings: sanitizeFiftyTwoWeekHighLowSettings({
        ...DEFAULT_FIFTY_TWO_WEEK_HL_SETTINGS,
        enabled: prev.fiftyTwoWeekSettings.enabled,
      }),
    })),
  toggleFiftyTwoWeek: () =>
    set((prev) => ({
      fiftyTwoWeekSettings: {
        ...prev.fiftyTwoWeekSettings,
        enabled: !prev.fiftyTwoWeekSettings.enabled,
        hidden: false,
      },
    })),
  openFiftyTwoWeekSettingsModal: () => set({ isFiftyTwoWeekSettingsOpen: true }),
  closeFiftyTwoWeekSettingsModal: () => set({ isFiftyTwoWeekSettingsOpen: false }),
  updateCprPivotsSettings: (partial) =>
    set((prev) => ({
      cprPivotsSettings: sanitizeCprPivotsSettings(
        {
          ...prev.cprPivotsSettings,
          ...partial,
          cprLine: partial.cprLine ? { ...prev.cprPivotsSettings.cprLine, ...partial.cprLine } : prev.cprPivotsSettings.cprLine,
          pivotLine: partial.pivotLine ? { ...prev.cprPivotsSettings.pivotLine, ...partial.pivotLine } : prev.cprPivotsSettings.pivotLine,
          resistanceLine: partial.resistanceLine ? { ...prev.cprPivotsSettings.resistanceLine, ...partial.resistanceLine } : prev.cprPivotsSettings.resistanceLine,
          supportLine: partial.supportLine ? { ...prev.cprPivotsSettings.supportLine, ...partial.supportLine } : prev.cprPivotsSettings.supportLine,
          virginCprLine: partial.virginCprLine ? { ...prev.cprPivotsSettings.virginCprLine, ...partial.virginCprLine } : prev.cprPivotsSettings.virginCprLine,
          visibility: partial.visibility ? { ...prev.cprPivotsSettings.visibility, ...partial.visibility } : prev.cprPivotsSettings.visibility,
        },
        prev.cprPivotsSettings,
      ),
    })),
  resetCprPivotsSettings: () =>
    set((prev) => ({
      cprPivotsSettings: sanitizeCprPivotsSettings({
        ...DEFAULT_CPR_PIVOTS_SETTINGS,
        enabled: prev.cprPivotsSettings.enabled,
      }),
    })),
  toggleCprPivots: () =>
    set((prev) => ({
      cprPivotsSettings: {
        ...prev.cprPivotsSettings,
        enabled: !prev.cprPivotsSettings.enabled,
        hidden: false,
      },
    })),
  updatePrevHighLowSettings: (partial) =>
    set((prev) => ({
      prevHighLowSettings: sanitizePrevHighLowSettings(
        {
          ...prev.prevHighLowSettings,
          ...partial,
          pdhLine: partial.pdhLine ? { ...prev.prevHighLowSettings.pdhLine, ...partial.pdhLine } : prev.prevHighLowSettings.pdhLine,
          pdlLine: partial.pdlLine ? { ...prev.prevHighLowSettings.pdlLine, ...partial.pdlLine } : prev.prevHighLowSettings.pdlLine,
          pdcLine: partial.pdcLine ? { ...prev.prevHighLowSettings.pdcLine, ...partial.pdcLine } : prev.prevHighLowSettings.pdcLine,
          pwhLine: partial.pwhLine ? { ...prev.prevHighLowSettings.pwhLine, ...partial.pwhLine } : prev.prevHighLowSettings.pwhLine,
          pwlLine: partial.pwlLine ? { ...prev.prevHighLowSettings.pwlLine, ...partial.pwlLine } : prev.prevHighLowSettings.pwlLine,
          pmhLine: partial.pmhLine ? { ...prev.prevHighLowSettings.pmhLine, ...partial.pmhLine } : prev.prevHighLowSettings.pmhLine,
          pmlLine: partial.pmlLine ? { ...prev.prevHighLowSettings.pmlLine, ...partial.pmlLine } : prev.prevHighLowSettings.pmlLine,
          visibility: partial.visibility ? { ...prev.prevHighLowSettings.visibility, ...partial.visibility } : prev.prevHighLowSettings.visibility,
        },
        prev.prevHighLowSettings,
      ),
    })),
  resetPrevHighLowSettings: () =>
    set((prev) => ({
      prevHighLowSettings: sanitizePrevHighLowSettings({
        ...DEFAULT_PREV_HLC_SETTINGS,
        enabled: prev.prevHighLowSettings.enabled,
      }),
    })),
  togglePrevHighLow: () =>
    set((prev) => ({
      prevHighLowSettings: {
        ...prev.prevHighLowSettings,
        enabled: !prev.prevHighLowSettings.enabled,
        hidden: false,
      },
    })),
  updateOrbSettings: (partial) =>
    set((prev) => ({
      orbSettings: sanitizeOrbSettings(
        {
          ...prev.orbSettings,
          ...partial,
          highLine: partial.highLine ? { ...prev.orbSettings.highLine, ...partial.highLine } : prev.orbSettings.highLine,
          lowLine: partial.lowLine ? { ...prev.orbSettings.lowLine, ...partial.lowLine } : prev.orbSettings.lowLine,
          midLine: partial.midLine ? { ...prev.orbSettings.midLine, ...partial.midLine } : prev.orbSettings.midLine,
          targetLine: partial.targetLine ? { ...prev.orbSettings.targetLine, ...partial.targetLine } : prev.orbSettings.targetLine,
          visibility: partial.visibility ? { ...prev.orbSettings.visibility, ...partial.visibility } : prev.orbSettings.visibility,
        },
        prev.orbSettings,
      ),
    })),
  resetOrbSettings: () =>
    set((prev) => ({
      orbSettings: sanitizeOrbSettings({
        ...DEFAULT_ORB_SETTINGS,
        enabled: prev.orbSettings.enabled,
      }),
    })),
  toggleOrb: () =>
    set((prev) => ({
      orbSettings: {
        ...prev.orbSettings,
        enabled: !prev.orbSettings.enabled,
        hidden: false,
      },
    })),
  openTier1LevelsSettingsModal: (target) => set({ tier1LevelsSettingsTarget: target }),
  closeTier1LevelsSettingsModal: () => set({ tier1LevelsSettingsTarget: null }),
  updateBosChochSettings: (partial) =>
    set((prev) => ({
      bosChochSettings: sanitizeBosChochSettings(
        {
          ...prev.bosChochSettings,
          ...partial,
          bullishLine: partial.bullishLine
            ? { ...prev.bosChochSettings.bullishLine, ...partial.bullishLine }
            : prev.bosChochSettings.bullishLine,
          bearishLine: partial.bearishLine
            ? { ...prev.bosChochSettings.bearishLine, ...partial.bearishLine }
            : prev.bosChochSettings.bearishLine,
          chochLine: partial.chochLine
            ? { ...prev.bosChochSettings.chochLine, ...partial.chochLine }
            : prev.bosChochSettings.chochLine,
          visibility: partial.visibility
            ? { ...prev.bosChochSettings.visibility, ...partial.visibility }
            : prev.bosChochSettings.visibility,
        },
        prev.bosChochSettings,
      ),
    })),
  resetBosChochSettings: () =>
    set((prev) => ({
      bosChochSettings: sanitizeBosChochSettings({
        ...DEFAULT_BOS_CHOCH_SETTINGS,
        enabled: prev.bosChochSettings.enabled,
      }),
    })),
  toggleBosChoch: () =>
    set((prev) => ({
      bosChochSettings: {
        ...prev.bosChochSettings,
        enabled: !prev.bosChochSettings.enabled,
        hidden: false,
      },
    })),
  updateFvgSettings: (partial) =>
    set((prev) => ({
      fvgSettings: sanitizeFvgSettings(
        {
          ...prev.fvgSettings,
          ...partial,
          bullishZone: partial.bullishZone
            ? { ...prev.fvgSettings.bullishZone, ...partial.bullishZone }
            : prev.fvgSettings.bullishZone,
          bearishZone: partial.bearishZone
            ? { ...prev.fvgSettings.bearishZone, ...partial.bearishZone }
            : prev.fvgSettings.bearishZone,
          visibility: partial.visibility
            ? { ...prev.fvgSettings.visibility, ...partial.visibility }
            : prev.fvgSettings.visibility,
        },
        prev.fvgSettings,
      ),
    })),
  resetFvgSettings: () =>
    set((prev) => ({
      fvgSettings: sanitizeFvgSettings({
        ...DEFAULT_FVG_SETTINGS,
        enabled: prev.fvgSettings.enabled,
      }),
    })),
  toggleFvg: () =>
    set((prev) => ({
      fvgSettings: {
        ...prev.fvgSettings,
        enabled: !prev.fvgSettings.enabled,
        hidden: false,
      },
    })),
  updateObEqhlSettings: (partial) =>
    set((prev) => ({
      obEqhlSettings: sanitizeObEqhlSettings(
        {
          ...prev.obEqhlSettings,
          ...partial,
          bullObLine: partial.bullObLine
            ? { ...prev.obEqhlSettings.bullObLine, ...partial.bullObLine }
            : prev.obEqhlSettings.bullObLine,
          bearObLine: partial.bearObLine
            ? { ...prev.obEqhlSettings.bearObLine, ...partial.bearObLine }
            : prev.obEqhlSettings.bearObLine,
          eqhLine: partial.eqhLine
            ? { ...prev.obEqhlSettings.eqhLine, ...partial.eqhLine }
            : prev.obEqhlSettings.eqhLine,
          eqlLine: partial.eqlLine
            ? { ...prev.obEqhlSettings.eqlLine, ...partial.eqlLine }
            : prev.obEqhlSettings.eqlLine,
          visibility: partial.visibility
            ? { ...prev.obEqhlSettings.visibility, ...partial.visibility }
            : prev.obEqhlSettings.visibility,
        },
        prev.obEqhlSettings,
      ),
    })),
  resetObEqhlSettings: () =>
    set((prev) => ({
      obEqhlSettings: sanitizeObEqhlSettings({
        ...DEFAULT_OB_EQHL_SETTINGS,
        enabled: prev.obEqhlSettings.enabled,
      }),
    })),
  toggleObEqhl: () =>
    set((prev) => ({
      obEqhlSettings: {
        ...prev.obEqhlSettings,
        enabled: !prev.obEqhlSettings.enabled,
        hidden: false,
      },
    })),
  updateAutoSrSettings: (partial) =>
    set((prev) => ({
      autoSrSettings: sanitizeAutoSrSettings(
        {
          ...prev.autoSrSettings,
          ...partial,
          supportLine: partial.supportLine
            ? { ...prev.autoSrSettings.supportLine, ...partial.supportLine }
            : prev.autoSrSettings.supportLine,
          resistanceLine: partial.resistanceLine
            ? { ...prev.autoSrSettings.resistanceLine, ...partial.resistanceLine }
            : prev.autoSrSettings.resistanceLine,
          flipLine: partial.flipLine
            ? { ...prev.autoSrSettings.flipLine, ...partial.flipLine }
            : prev.autoSrSettings.flipLine,
          visibility: partial.visibility
            ? { ...prev.autoSrSettings.visibility, ...partial.visibility }
            : prev.autoSrSettings.visibility,
        },
        prev.autoSrSettings,
      ),
    })),
  resetAutoSrSettings: () =>
    set((prev) => ({
      autoSrSettings: sanitizeAutoSrSettings({
        ...DEFAULT_AUTO_SR_SETTINGS,
        enabled: prev.autoSrSettings.enabled,
      }),
    })),
  toggleAutoSr: () =>
    set((prev) => ({
      autoSrSettings: {
        ...prev.autoSrSettings,
        enabled: !prev.autoSrSettings.enabled,
        hidden: false,
      },
    })),
  openTier2SmcSettingsModal: (target) => set({ tier2SmcSettingsTarget: target }),
  closeTier2SmcSettingsModal: () => set({ tier2SmcSettingsTarget: null }),
  updateAutoFibSettings: (partial) =>
    set((prev) => ({
      autoFibSettings: sanitizeAutoFibSettings(
        {
          ...prev.autoFibSettings,
          ...partial,
          anchorLine: partial.anchorLine
            ? { ...prev.autoFibSettings.anchorLine, ...partial.anchorLine }
            : prev.autoFibSettings.anchorLine,
          goldenLine: partial.goldenLine
            ? { ...prev.autoFibSettings.goldenLine, ...partial.goldenLine }
            : prev.autoFibSettings.goldenLine,
          retracementLine: partial.retracementLine
            ? { ...prev.autoFibSettings.retracementLine, ...partial.retracementLine }
            : prev.autoFibSettings.retracementLine,
          extensionLine: partial.extensionLine
            ? { ...prev.autoFibSettings.extensionLine, ...partial.extensionLine }
            : prev.autoFibSettings.extensionLine,
          visibility: partial.visibility
            ? { ...prev.autoFibSettings.visibility, ...partial.visibility }
            : prev.autoFibSettings.visibility,
        },
        prev.autoFibSettings,
      ),
    })),
  resetAutoFibSettings: () =>
    set((prev) => ({
      autoFibSettings: sanitizeAutoFibSettings({
        ...DEFAULT_AUTO_FIB_SETTINGS,
        enabled: prev.autoFibSettings.enabled,
      }),
    })),
  toggleAutoFib: () =>
    set((prev) => ({
      autoFibSettings: {
        ...prev.autoFibSettings,
        enabled: !prev.autoFibSettings.enabled,
        hidden: false,
      },
    })),
  updateCandlePatternsSettings: (partial) =>
    set((prev) => ({
      candlePatternsSettings: sanitizeCandlePatternsSettings(
        {
          ...prev.candlePatternsSettings,
          ...partial,
          bullishStyle: partial.bullishStyle
            ? { ...prev.candlePatternsSettings.bullishStyle, ...partial.bullishStyle }
            : prev.candlePatternsSettings.bullishStyle,
          bearishStyle: partial.bearishStyle
            ? { ...prev.candlePatternsSettings.bearishStyle, ...partial.bearishStyle }
            : prev.candlePatternsSettings.bearishStyle,
          neutralStyle: partial.neutralStyle
            ? { ...prev.candlePatternsSettings.neutralStyle, ...partial.neutralStyle }
            : prev.candlePatternsSettings.neutralStyle,
          visibility: partial.visibility
            ? { ...prev.candlePatternsSettings.visibility, ...partial.visibility }
            : prev.candlePatternsSettings.visibility,
        },
        prev.candlePatternsSettings,
      ),
    })),
  resetCandlePatternsSettings: () =>
    set((prev) => ({
      candlePatternsSettings: sanitizeCandlePatternsSettings({
        ...DEFAULT_CANDLE_PATTERNS_SETTINGS,
        enabled: prev.candlePatternsSettings.enabled,
      }),
    })),
  toggleCandlePatterns: () =>
    set((prev) => ({
      candlePatternsSettings: {
        ...prev.candlePatternsSettings,
        enabled: !prev.candlePatternsSettings.enabled,
        hidden: false,
      },
    })),
  updateLinRegChannelSettings: (partial) =>
    set((prev) => ({
      linRegChannelSettings: sanitizeLinRegChannelSettings(
        {
          ...prev.linRegChannelSettings,
          ...partial,
          midLine: partial.midLine
            ? { ...prev.linRegChannelSettings.midLine, ...partial.midLine }
            : prev.linRegChannelSettings.midLine,
          upperLine: partial.upperLine
            ? { ...prev.linRegChannelSettings.upperLine, ...partial.upperLine }
            : prev.linRegChannelSettings.upperLine,
          lowerLine: partial.lowerLine
            ? { ...prev.linRegChannelSettings.lowerLine, ...partial.lowerLine }
            : prev.linRegChannelSettings.lowerLine,
          visibility: partial.visibility
            ? { ...prev.linRegChannelSettings.visibility, ...partial.visibility }
            : prev.linRegChannelSettings.visibility,
        },
        prev.linRegChannelSettings,
      ),
    })),
  resetLinRegChannelSettings: () =>
    set((prev) => ({
      linRegChannelSettings: sanitizeLinRegChannelSettings({
        ...DEFAULT_LINREG_CHANNEL_SETTINGS,
        enabled: prev.linRegChannelSettings.enabled,
      }),
    })),
  toggleLinRegChannel: () =>
    set((prev) => ({
      linRegChannelSettings: {
        ...prev.linRegChannelSettings,
        enabled: !prev.linRegChannelSettings.enabled,
        hidden: false,
      },
    })),
  updateZigZagSettings: (partial) =>
    set((prev) => ({
      zigZagSettings: sanitizeZigZagSettings(
        {
          ...prev.zigZagSettings,
          ...partial,
          bullishLeg: partial.bullishLeg
            ? { ...prev.zigZagSettings.bullishLeg, ...partial.bullishLeg }
            : prev.zigZagSettings.bullishLeg,
          bearishLeg: partial.bearishLeg
            ? { ...prev.zigZagSettings.bearishLeg, ...partial.bearishLeg }
            : prev.zigZagSettings.bearishLeg,
          visibility: partial.visibility
            ? { ...prev.zigZagSettings.visibility, ...partial.visibility }
            : prev.zigZagSettings.visibility,
        },
        prev.zigZagSettings,
      ),
    })),
  resetZigZagSettings: () =>
    set((prev) => ({
      zigZagSettings: sanitizeZigZagSettings({
        ...DEFAULT_ZIGZAG_SETTINGS,
        enabled: prev.zigZagSettings.enabled,
      }),
    })),
  toggleZigZag: () =>
    set((prev) => ({
      zigZagSettings: {
        ...prev.zigZagSettings,
        enabled: !prev.zigZagSettings.enabled,
        hidden: false,
      },
    })),
  openTier4OverlaySettingsModal: (target) => set({ tier4OverlaySettingsTarget: target }),
  closeTier4OverlaySettingsModal: () => set({ tier4OverlaySettingsTarget: null }),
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
    set((prev) => {
      const next = { ...prev.svpSettings, ...partial };
      return {
        svpSettings: next,
        ...(prev.selectedVolumeProfileId === 'svp' && (!next.enabled || next.hidden)
          ? { selectedVolumeProfileId: null }
          : {}),
      };
    }),
  toggleSVP: () =>
    set((prev) => {
      const nextEnabled = !prev.svpSettings.enabled;
      return {
        svpSettings: {
          ...prev.svpSettings,
          enabled: nextEnabled,
        },
        ...(prev.selectedVolumeProfileId === 'svp' && !nextEnabled
          ? { selectedVolumeProfileId: null }
          : {}),
      };
    }),
  updatePVPSettings: (partial) =>
    set((prev) => {
      const next = { ...prev.pvpSettings, ...partial };
      return {
        pvpSettings: next,
        ...(prev.selectedVolumeProfileId === 'pvp' && (!next.enabled || next.hidden)
          ? { selectedVolumeProfileId: null }
          : {}),
      };
    }),
  togglePVP: () =>
    set((prev) => {
      const nextEnabled = !prev.pvpSettings.enabled;
      return {
        pvpSettings: {
          ...prev.pvpSettings,
          enabled: nextEnabled,
        },
        ...(prev.selectedVolumeProfileId === 'pvp' && !nextEnabled
          ? { selectedVolumeProfileId: null }
          : {}),
      };
    }),
  updateVolumeBubbleSettings: (partial) =>
    set((prev) => ({
      volumeBubbleSettings: sanitizeVolumeBubbleSettings({
        ...prev.volumeBubbleSettings,
        ...partial,
      }),
      chartOverlaysUpdatedAtMs: Date.now(),
    })),
  toggleVolumeBubbles: () =>
    set((prev) => ({
      volumeBubbleSettings: {
        ...prev.volumeBubbleSettings,
        enabled: !prev.volumeBubbleSettings.enabled,
      },
      chartOverlaysUpdatedAtMs: Date.now(),
    })),
  resetVolumeBubbleSettings: () =>
    set((prev) => ({
      volumeBubbleSettings: {
        ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
        enabled: prev.volumeBubbleSettings.enabled,
        hidden: prev.volumeBubbleSettings.hidden,
      },
      chartOverlaysUpdatedAtMs: Date.now(),
    })),
  setVolumeBubbleSettingsModalOpen: (isVolumeBubbleSettingsModalOpen) =>
    set({ isVolumeBubbleSettingsModalOpen }),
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
  saveIndicatorTemplate: (name, options) => {
    const clean = name.trim().slice(0, 48);
    if (!clean) return null;
    const now = new Date().toISOString();
    let saved: IndicatorTemplate | null = null;
    set((prev) => {
      const overlays: IndicatorTemplateOverlaySnapshot = {
        volumeProfileEnabled: Boolean(prev.volumeProfileSettings.enabled),
        svpEnabled: Boolean(prev.svpSettings.enabled),
        pvpEnabled: Boolean(prev.pvpSettings.enabled),
        vdpEnabled: Boolean(prev.vdpSettings.enabled),
        marketProfileEnabled: Boolean(prev.isMarketProfileActive),
        vdtProfileEnabled: Boolean(prev.vdtProfileSettings.enabled),
        volumeBubblesEnabled: Boolean(prev.volumeBubbleSettings.enabled),
        htfCandlesEnabled: Boolean(prev.chartSettings.showHtfCandles),
        economicNewsEnabled: Boolean(prev.chartSettings.eventsShowEconomic),
        periodSeparatorsEnabled: Boolean(prev.chartSettings.showPeriodSeparators),
        tradingSessionsEnabled: Boolean(prev.chartSettings.showTradingSessions),
        showVolume: Boolean(prev.chartSettings.showVolume),
        htfCandlesMode: prev.chartSettings.htfCandlesMode,
        htfCandlesCustomTimeframes: prev.chartSettings.htfCandlesCustomTimeframes,
        periodSeparatorAutoMode: prev.chartSettings.periodSeparatorAutoMode,
        showDayBreak: prev.chartSettings.showDayBreak,
        showWeekBreak: prev.chartSettings.showWeekBreak,
        showMonthBreak: prev.chartSettings.showMonthBreak,
        showYearBreak: prev.chartSettings.showYearBreak,
        showPrevDayHighLow: prev.chartSettings.showPrevDayHighLow,
        showPrevWeekHighLow: prev.chartSettings.showPrevWeekHighLow,
        showPrevMonthHighLow: prev.chartSettings.showPrevMonthHighLow,
        showPrevYearHighLow: prev.chartSettings.showPrevYearHighLow,
        pvpPeriod: prev.pvpSettings.period,
        pvpPeriodMultiplier: prev.pvpSettings.periodMultiplier,
        volumeBubbleMode: prev.volumeBubbleSettings.mode,
        hvnProfileEnabled: Boolean(prev.orderflowMarkersSettings.hvnProfileEnabled),
        imbalanceLevelsEnabled: Boolean(prev.orderflowMarkersSettings.imbalanceLevelsEnabled),
        heavyAbsorptionEnabled: Boolean(prev.orderflowMarkersSettings.heavyAbsorptionEnabled),
        divergenceMarkersEnabled: Boolean(prev.orderflowMarkersSettings.divergenceMarkersEnabled),
        fiftyTwoWeekEnabled: Boolean(prev.fiftyTwoWeekSettings.enabled),
        cprPivotsEnabled: Boolean(prev.cprPivotsSettings.enabled),
        prevHighLowEnabled: Boolean(prev.prevHighLowSettings.enabled),
        orbEnabled: Boolean(prev.orbSettings.enabled),
        bosChochEnabled: Boolean(prev.bosChochSettings.enabled),
        fvgEnabled: Boolean(prev.fvgSettings.enabled),
        obEqhlEnabled: Boolean(prev.obEqhlSettings.enabled),
        autoSrEnabled: Boolean(prev.autoSrSettings.enabled),
        autoFibEnabled: Boolean(prev.autoFibSettings.enabled),
        candlePatternsEnabled: Boolean(prev.candlePatternsSettings.enabled),
        linRegChannelEnabled: Boolean(prev.linRegChannelSettings.enabled),
        zigZagEnabled: Boolean(prev.zigZagSettings.enabled),
      };
      const clonedIndicators = prev.indicators.map((ind) => ({
        ...ind,
        params: { ...(ind.params ?? {}) },
        ...(ind.lineStyles
          ? {
              lineStyles: Object.fromEntries(
                Object.entries(ind.lineStyles).map(([k, v]) => [k, { ...v }]),
              ),
            }
          : {}),
      }));
      const existing = prev.indicatorTemplates.find(
        (t) => t.name.toLowerCase() === clean.toLowerCase(),
      );
      let nextTemplates: IndicatorTemplate[];
      if (existing) {
        saved = {
          ...existing,
          name: clean,
          indicators: clonedIndicators,
          overlays,
          rememberTimeframe: Boolean(options?.rememberTimeframe),
          timeframe: options?.rememberTimeframe ? prev.activeTimeframe : undefined,
          rememberChartType: Boolean(options?.rememberChartType),
          chartType: options?.rememberChartType ? prev.activeChartType : undefined,
          updatedAt: now,
        };
        nextTemplates = prev.indicatorTemplates.map((t) => (t.id === existing.id ? saved! : t));
      } else {
        saved = {
          id: `ind-tpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          name: clean,
          favorite: false,
          indicators: clonedIndicators,
          overlays,
          rememberTimeframe: Boolean(options?.rememberTimeframe),
          timeframe: options?.rememberTimeframe ? prev.activeTimeframe : undefined,
          rememberChartType: Boolean(options?.rememberChartType),
          chartType: options?.rememberChartType ? prev.activeChartType : undefined,
          createdAt: now,
          updatedAt: now,
        };
        nextTemplates = [saved, ...prev.indicatorTemplates].slice(0, 30);
      }
      persistIndicatorTemplates(nextTemplates, prev.currentUser?.id ?? null);
      const nextDeleted = { ...prev.indicatorTemplateDeletedIds };
      delete nextDeleted[saved.id];
      return {
        indicatorTemplates: nextTemplates,
        indicatorTemplatesUpdatedAtMs: Date.now(),
        indicatorTemplateDeletedIds: nextDeleted,
        activeIndicatorTemplateId: saved.id,
      };
    });
    return saved;
  },
  applyIndicatorTemplate: (templateId) => {
    let applied: IndicatorTemplate | null = null;
    set((prev) => {
      const found = prev.indicatorTemplates.find((t) => t.id === templateId);
      if (!found) return prev;
      applied = found;
      const ov = found.overlays;
      const nextChartSettings = sanitizeChartSettings(
        {
          showVolume: Boolean(ov.showVolume),
          showHtfCandles: Boolean(ov.htfCandlesEnabled),
          htfCandlesHidden: false,
          ...(ov.htfCandlesMode ? { htfCandlesMode: ov.htfCandlesMode } : {}),
          ...(ov.htfCandlesCustomTimeframes
            ? { htfCandlesCustomTimeframes: ov.htfCandlesCustomTimeframes }
            : {}),
          eventsShowEconomic: Boolean(ov.economicNewsEnabled),
          economicNewsHidden: false,
          showPeriodSeparators: Boolean(ov.periodSeparatorsEnabled),
          ...(typeof ov.periodSeparatorAutoMode === 'boolean'
            ? { periodSeparatorAutoMode: ov.periodSeparatorAutoMode }
            : {}),
          ...(typeof ov.showDayBreak === 'boolean' ? { showDayBreak: ov.showDayBreak } : {}),
          ...(typeof ov.showWeekBreak === 'boolean' ? { showWeekBreak: ov.showWeekBreak } : {}),
          ...(typeof ov.showMonthBreak === 'boolean' ? { showMonthBreak: ov.showMonthBreak } : {}),
          ...(typeof ov.showYearBreak === 'boolean' ? { showYearBreak: ov.showYearBreak } : {}),
          ...(typeof ov.showPrevDayHighLow === 'boolean'
            ? { showPrevDayHighLow: ov.showPrevDayHighLow }
            : {}),
          ...(typeof ov.showPrevWeekHighLow === 'boolean'
            ? { showPrevWeekHighLow: ov.showPrevWeekHighLow }
            : {}),
          ...(typeof ov.showPrevMonthHighLow === 'boolean'
            ? { showPrevMonthHighLow: ov.showPrevMonthHighLow }
            : {}),
          ...(typeof ov.showPrevYearHighLow === 'boolean'
            ? { showPrevYearHighLow: ov.showPrevYearHighLow }
            : {}),
          showTradingSessions: Boolean(ov.tradingSessionsEnabled),
        },
        prev.chartSettings,
      );
      const nowMs = Date.now();
      const restoredIndicators = found.indicators.map((ind) => ({
        ...ind,
        params: { ...(ind.params ?? {}) },
        ...(ind.lineStyles
          ? {
              lineStyles: Object.fromEntries(
                Object.entries(ind.lineStyles).map(([k, v]) => [k, { ...v }]),
              ),
            }
          : {}),
        updatedAtMs: nowMs,
      }));
      if (sharedCloudSyncClient.hasActiveSession()) {
        const nextIds = new Set(restoredIndicators.map((i) => i.id));
        const removedEntries = prev.indicators
          .filter((i) => i.id && !nextIds.has(i.id))
          .map((i) => ({ entityType: 'indicator' as const, entityKey: i.id, deletedAtMs: nowMs }));
        if (removedEntries.length > 0) {
          sharedCloudSyncClient.recordLocalDeletions(removedEntries);
        }
        const restoredEntries = restoredIndicators
          .filter((i) => Boolean(i.id))
          .map((i) => ({ entityType: 'indicator' as const, entityKey: i.id }));
        if (restoredEntries.length > 0) {
          sharedCloudSyncClient.clearLocalDeletions(restoredEntries);
        }
      }
      return {
        indicators: restoredIndicators,
        chartSettings: nextChartSettings,
        chartOverlaysUpdatedAtMs: nowMs,
        volumeProfileSettings: {
          ...prev.volumeProfileSettings,
          enabled: Boolean(ov.volumeProfileEnabled),
          hidden: false,
        },
        svpSettings: {
          ...prev.svpSettings,
          enabled: Boolean(ov.svpEnabled),
          hidden: false,
        },
        pvpSettings: {
          ...prev.pvpSettings,
          enabled: Boolean(ov.pvpEnabled),
          hidden: false,
          ...(ov.pvpPeriod ? { period: ov.pvpPeriod } : {}),
          ...(ov.pvpPeriodMultiplier ? { periodMultiplier: ov.pvpPeriodMultiplier } : {}),
        },
        vdpSettings: {
          ...prev.vdpSettings,
          enabled: Boolean(ov.vdpEnabled),
          hidden: false,
        },
        isMarketProfileActive: Boolean(ov.marketProfileEnabled),
        vdtProfileSettings: {
          ...prev.vdtProfileSettings,
          enabled: Boolean(ov.vdtProfileEnabled),
          hidden: false,
        },
        volumeBubbleSettings: {
          ...prev.volumeBubbleSettings,
          enabled: Boolean(ov.volumeBubblesEnabled),
          hidden: false,
          ...(ov.volumeBubbleMode ? { mode: ov.volumeBubbleMode } : {}),
        },
        ...(typeof ov.fiftyTwoWeekEnabled === 'boolean'
          ? {
              fiftyTwoWeekSettings: {
                ...prev.fiftyTwoWeekSettings,
                enabled: ov.fiftyTwoWeekEnabled,
                hidden: false,
              },
            }
          : {}),
        ...(typeof ov.cprPivotsEnabled === 'boolean'
          ? {
              cprPivotsSettings: {
                ...prev.cprPivotsSettings,
                enabled: ov.cprPivotsEnabled,
                hidden: false,
              },
            }
          : {}),
        ...(typeof ov.prevHighLowEnabled === 'boolean'
          ? {
              prevHighLowSettings: {
                ...prev.prevHighLowSettings,
                enabled: ov.prevHighLowEnabled,
                hidden: false,
              },
            }
          : {}),
        ...(typeof ov.orbEnabled === 'boolean'
          ? {
              orbSettings: {
                ...prev.orbSettings,
                enabled: ov.orbEnabled,
                hidden: false,
              },
            }
          : {}),
        ...(typeof ov.bosChochEnabled === 'boolean'
          ? {
              bosChochSettings: {
                ...prev.bosChochSettings,
                enabled: ov.bosChochEnabled,
                hidden: false,
              },
            }
          : {}),
        ...(typeof ov.fvgEnabled === 'boolean'
          ? {
              fvgSettings: {
                ...prev.fvgSettings,
                enabled: ov.fvgEnabled,
                hidden: false,
              },
            }
          : {}),
        ...(typeof ov.obEqhlEnabled === 'boolean'
          ? {
              obEqhlSettings: {
                ...prev.obEqhlSettings,
                enabled: ov.obEqhlEnabled,
                hidden: false,
              },
            }
          : {}),
        ...(typeof ov.autoSrEnabled === 'boolean'
          ? {
              autoSrSettings: {
                ...prev.autoSrSettings,
                enabled: ov.autoSrEnabled,
                hidden: false,
              },
            }
          : {}),
        ...(typeof ov.autoFibEnabled === 'boolean'
          ? {
              autoFibSettings: {
                ...prev.autoFibSettings,
                enabled: ov.autoFibEnabled,
                hidden: false,
              },
            }
          : {}),
        ...(typeof ov.candlePatternsEnabled === 'boolean'
          ? {
              candlePatternsSettings: {
                ...prev.candlePatternsSettings,
                enabled: ov.candlePatternsEnabled,
                hidden: false,
              },
            }
          : {}),
        ...(typeof ov.linRegChannelEnabled === 'boolean'
          ? {
              linRegChannelSettings: {
                ...prev.linRegChannelSettings,
                enabled: ov.linRegChannelEnabled,
                hidden: false,
              },
            }
          : {}),
        ...(typeof ov.zigZagEnabled === 'boolean'
          ? {
              zigZagSettings: {
                ...prev.zigZagSettings,
                enabled: ov.zigZagEnabled,
                hidden: false,
              },
            }
          : {}),
        orderflowMarkersSettings: (() => {
          const nextOfm = {
            ...prev.orderflowMarkersSettings,
            hvnProfileEnabled: Boolean(ov.hvnProfileEnabled),
            hvnProfileHidden: false,
            imbalanceLevelsEnabled: Boolean(ov.imbalanceLevelsEnabled),
            imbalanceLevelsHidden: false,
            heavyAbsorptionEnabled: Boolean(ov.heavyAbsorptionEnabled),
            heavyAbsorptionHidden: false,
            divergenceMarkersEnabled: Boolean(ov.divergenceMarkersEnabled),
            divergenceMarkersHidden: false,
          };
          try {
            if (typeof window !== 'undefined') {
              window.localStorage.setItem('insiderview_orderflow_markers_v1', JSON.stringify(nextOfm));
            }
          } catch {
            // Non-fatal
          }
          return nextOfm;
        })(),
        ...(found.rememberTimeframe && found.timeframe
          ? {
              activeTimeframe: found.timeframe,
              ...(found.timeframe !== prev.activeTimeframe
                ? { ...RESET_REPLAY_STATE, ...(prev.isReplayActive ? { candles: [] } : {}) }
                : {}),
            }
          : {}),
        ...(found.rememberChartType && found.chartType ? { activeChartType: found.chartType } : {}),
        activeIndicatorTemplateId: found.id,
      };
    });
    return applied;
  },
  renameIndicatorTemplate: (templateId, name) =>
    set((prev) => {
      const clean = name.trim().slice(0, 48);
      if (!clean) return prev;
      const now = new Date().toISOString();
      const nextTemplates = prev.indicatorTemplates.map((t) =>
        t.id === templateId ? { ...t, name: clean, updatedAt: now } : t,
      );
      persistIndicatorTemplates(nextTemplates, prev.currentUser?.id ?? null);
      return {
        indicatorTemplates: nextTemplates,
        indicatorTemplatesUpdatedAtMs: Date.now(),
      };
    }),
  toggleFavoriteIndicatorTemplate: (templateId) =>
    set((prev) => {
      const now = new Date().toISOString();
      const nextTemplates = prev.indicatorTemplates.map((t) =>
        t.id === templateId ? { ...t, favorite: !t.favorite, updatedAt: now } : t,
      );
      persistIndicatorTemplates(nextTemplates, prev.currentUser?.id ?? null);
      return {
        indicatorTemplates: nextTemplates,
        indicatorTemplatesUpdatedAtMs: Date.now(),
      };
    }),
  deleteIndicatorTemplate: (templateId) =>
    set((prev) => {
      const nowMs = Date.now();
      const nextTemplates = prev.indicatorTemplates.filter((t) => t.id !== templateId);
      persistIndicatorTemplates(nextTemplates, prev.currentUser?.id ?? null);
      return {
        indicatorTemplates: nextTemplates,
        indicatorTemplatesUpdatedAtMs: nowMs,
        indicatorTemplateDeletedIds: {
          ...prev.indicatorTemplateDeletedIds,
          [templateId]: nowMs,
        },
        activeIndicatorTemplateId:
          prev.activeIndicatorTemplateId === templateId ? null : prev.activeIndicatorTemplateId,
      };
    }),
  clearAllIndicatorsAndOverlays: () =>
    set((prev) => {
      const nowMs = Date.now();
      if (sharedCloudSyncClient.hasActiveSession() && prev.indicators.length > 0) {
        sharedCloudSyncClient.recordLocalDeletions(
          prev.indicators
            .filter((i) => Boolean(i.id))
            .map((i) => ({ entityType: 'indicator' as const, entityKey: i.id, deletedAtMs: nowMs })),
        );
      }
      return {
      indicators: [],
      chartOverlaysUpdatedAtMs: nowMs,
      chartSettings: sanitizeChartSettings(
        {
          showVolume: false,
          showHtfCandles: false,
          htfCandlesHidden: false,
          eventsShowEconomic: false,
          economicNewsHidden: false,
          showPeriodSeparators: false,
          periodSeparatorAutoMode: false,
          showDayBreak: false,
          showWeekBreak: false,
          showMonthBreak: false,
          showYearBreak: false,
          showTradingSessions: false,
        },
        prev.chartSettings,
      ),
      volumeProfileSettings: { ...prev.volumeProfileSettings, enabled: false },
      svpSettings: { ...prev.svpSettings, enabled: false },
      pvpSettings: { ...prev.pvpSettings, enabled: false },
      vdpSettings: { ...prev.vdpSettings, enabled: false },
      isMarketProfileActive: false,
      vdtProfileSettings: { ...prev.vdtProfileSettings, enabled: false },
      liquidityRadarSettings: { ...prev.liquidityRadarSettings, enabled: false },
      fiftyTwoWeekSettings: { ...prev.fiftyTwoWeekSettings, enabled: false },
      isFiftyTwoWeekSettingsOpen: false,
      cprPivotsSettings: { ...prev.cprPivotsSettings, enabled: false },
      prevHighLowSettings: { ...prev.prevHighLowSettings, enabled: false },
      orbSettings: { ...prev.orbSettings, enabled: false },
      tier1LevelsSettingsTarget: null,
      bosChochSettings: { ...prev.bosChochSettings, enabled: false },
      fvgSettings: { ...prev.fvgSettings, enabled: false },
      obEqhlSettings: { ...prev.obEqhlSettings, enabled: false },
      autoSrSettings: { ...prev.autoSrSettings, enabled: false },
      tier2SmcSettingsTarget: null,
      autoFibSettings: { ...prev.autoFibSettings, enabled: false },
      candlePatternsSettings: { ...prev.candlePatternsSettings, enabled: false },
      linRegChannelSettings: { ...prev.linRegChannelSettings, enabled: false },
      zigZagSettings: { ...prev.zigZagSettings, enabled: false },
      tier4OverlaySettingsTarget: null,
      volumeBubbleSettings: { ...prev.volumeBubbleSettings, enabled: false },
      orderflowMarkersSettings: (() => {
        const nextOfm = {
          ...prev.orderflowMarkersSettings,
          sweepMarkersEnabled: false,
          divergenceMarkersEnabled: false,
          divergenceMarkersHidden: false,
          hvnProfileEnabled: false,
          hvnProfileHidden: false,
          imbalanceLevelsEnabled: false,
          imbalanceLevelsHidden: false,
          heavyAbsorptionEnabled: false,
          heavyAbsorptionHidden: false,
        };
        try {
          if (typeof window !== 'undefined') {
            window.localStorage.setItem('insiderview_orderflow_markers_v1', JSON.stringify(nextOfm));
          }
        } catch {
          // Non-fatal
        }
        return nextOfm;
      })(),
      activeIndicatorTemplateId: null,
      };
    }),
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
  setUserManualModalOpen: (isUserManualModalOpen) => set({ isUserManualModalOpen }),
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
      const nextOverlays = prev.activePythonOverlays.filter((o) => o.scriptId !== id);
      const clearingTester = prev.activeStrategyTester?.scriptId === id;
      return {
        customScripts: nextList,
        activePythonOverlays: nextOverlays,
        activePythonMarkers: nextOverlays.flatMap((o) => o.markers ?? []),
        ...(clearingTester
          ? {
              activeStrategyTester: null,
              strategyTesterSubTab: 'overview' as const,
              ...(prev.bottomTradingMode === 'strategy_tester'
                ? { isPaperBottomPanelOpen: false, bottomTradingMode: 'paper' as const }
                : {}),
            }
          : {}),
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
    set((prev) => {
      const existing = prev.activePythonOverlays.find((o) => o.scriptId === scriptId);
      const nextRevision = (existing?.revision ?? 0) + 1;
      const nextOverlays = [
        ...prev.activePythonOverlays.filter((o) => o.scriptId !== scriptId),
        { scriptId, scriptName, plots, markers, revision: nextRevision },
      ];
      return {
        activePythonOverlays: nextOverlays,
        activePythonMarkers: nextOverlays.flatMap((o) => o.markers ?? []),
      };
    }),
  removeActivePythonOverlay: (scriptId) =>
    set((prev) => {
      const nextOverlays = prev.activePythonOverlays.filter((o) => o.scriptId !== scriptId);
      const clearingTester = prev.activeStrategyTester?.scriptId === scriptId;
      return {
        activePythonOverlays: nextOverlays,
        activePythonMarkers: nextOverlays.flatMap((o) => o.markers ?? []),
        ...(clearingTester
          ? {
              activeStrategyTester: null,
              strategyTesterSubTab: 'overview' as const,
              ...(prev.bottomTradingMode === 'strategy_tester'
                ? { isPaperBottomPanelOpen: false, bottomTradingMode: 'paper' as const }
                : {}),
            }
          : {}),
      };
    }),
  clearActivePythonOverlays: () =>
    set((prev) => ({
      activePythonOverlays: [],
      activePythonMarkers: [],
      activeStrategyTester: null,
      strategyTesterSubTab: 'overview' as const,
      ...(prev.bottomTradingMode === 'strategy_tester'
        ? { isPaperBottomPanelOpen: false, bottomTradingMode: 'paper' as const }
        : {}),
    })),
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
        ...(sameCandle || prev.isReplayActive
          ? {}
          : { latestLiveCandle: candle, liveUpdatesCount: prev.liveUpdatesCount + 1 }),
        ...(snapshotUpdates.length > 0 ? { tickerSnapshots: nextSnapshots } : {}),
        ...(shouldAutoHealStream
          ? {
              streamState: 'CONNECTED' as const,
              streamError: null,
            }
          : {}),
      };
    });
    // Immediately evaluate price, trendline & indicator alerts for this candle (strictly blocked during Bar Replay!)
    const targetKey = matchedActiveKey || candle.instrumentId || candle.symbol;
    if (targetKey && candle.close > 0) {
      const storeState = get();
      if (storeState.isReplayActive) return;
      const candleSec = Number.isFinite(candle.openTimeMs) ? Math.floor(candle.openTimeMs / 1000) : undefined;
      storeState.evaluatePriceAlerts(targetKey, candle.close, candleSec);
      if (storeState.candles.length >= 3 && matchedActiveKey) {
        // Patch the live candle onto the tail so indicator alerts evaluate real-time ticks/bars instead of frozen initial-load candles
        const baseCandles = storeState.candles;
        const tail = baseCandles[baseCandles.length - 1];
        let liveEvalCandles: readonly CanonicalCandle[] = baseCandles;
        if (tail && Number.isFinite(candle.openTimeMs)) {
          if (tail.openTimeMs === candle.openTimeMs) {
            liveEvalCandles = [...baseCandles.slice(0, -1), candle];
          } else if (candle.openTimeMs > tail.openTimeMs) {
            liveEvalCandles = [...baseCandles, candle];
          }
        }
        storeState.evaluateIndicatorAlerts(targetKey, liveEvalCandles);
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
    // Also evaluate price alerts and paper orders/positions for watchlist ticker updates (blocked during Bar Replay!)
    if (typeof snapshot.lastPrice === 'number' && snapshot.lastPrice > 0) {
      const storeState = get();
      if (storeState.isReplayActive) return;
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
    if (state.isReplayActive) return;
    const activeAlerts = state.alerts.filter((a) => a.status === 'ACTIVE');
    if (activeAlerts.length > 0) {
      for (let i = 0; i < entries.length; i++) {
        const [key, snap] = entries[i];
        if (snap.lastPrice <= 0) continue;
        if (activeAlerts.some((a) => doesAlertMatchInstrument(a, key))) {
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
      const regularTabs = () => nextTabs.filter((t) => !isSpecialWorkspaceTab(t));
      const existingRegular = regularTabs();

      const resolveCatalogInstrumentId = (fallbackId: string, symbol: string): string => {
        const upSym = symbol.toUpperCase();
        const match = prev.instruments.find(
          (inst) => inst.symbol.toUpperCase() === upSym && isSameInstrumentId(inst.id, fallbackId),
        );
        return match?.id ?? fallbackId;
      };

      const requiredRegularCount =
        layout === '4x' ? 4 : layout === '3l' || layout === '3c' ? 3 : layout === '2h' || layout === '2v' ? 2 : 1;

      if ((layout === '2h' || layout === '2v') && existingRegular.length < 2) {
        const first = existingRegular[0];
        const newTab: ChartTabItem = {
          id: `tab-${Date.now()}-2`,
          title: first ? `${first.symbol} · ${first.timeframe === '1h' ? '15m' : '1h'}` : 'ETHUSDT · 1h',
          instrumentId: first ? first.instrumentId : resolveCatalogInstrumentId('BINANCE:SPOT:ETHUSDT', 'ETHUSDT'),
          symbol: first ? first.symbol : 'ETHUSDT',
          timeframe: first?.timeframe === '1h' ? '15m' : '1h',
          chartType: first ? first.chartType : 'candlestick',
          tabType: 'chart',
        };
        nextTabs.push(newTab);
      } else if (requiredRegularCount >= 3 && existingRegular.length < requiredRegularCount) {
        const defaultConfigs: Array<{ symbol: string; id: string; tf: Timeframe }> = [
          { symbol: 'BTCUSDT', id: resolveCatalogInstrumentId('BINANCE:SPOT:BTCUSDT', 'BTCUSDT'), tf: '15m' },
          { symbol: 'ETHUSDT', id: resolveCatalogInstrumentId('BINANCE:SPOT:ETHUSDT', 'ETHUSDT'), tf: '1h' },
          { symbol: 'SOLUSDT', id: resolveCatalogInstrumentId('BINANCE:SPOT:SOLUSDT', 'SOLUSDT'), tf: '4h' },
          { symbol: 'CADCHF', id: resolveCatalogInstrumentId('EXNESS:FOREX:CADCHF', 'CADCHF'), tf: '30m' },
          { symbol: 'XAUUSD', id: resolveCatalogInstrumentId('EXNESS:FOREX:XAUUSD', 'XAUUSD'), tf: '15m' },
          { symbol: 'EURUSD', id: resolveCatalogInstrumentId('EXNESS:FOREX:EURUSD', 'EURUSD'), tf: '15m' },
        ];
        const usedSymbols = new Set(existingRegular.map((t) => t.symbol.toUpperCase()));
        let added = 0;
        let regularCount = existingRegular.length;
        for (const cfg of defaultConfigs) {
          if (regularCount >= requiredRegularCount) break;
          if (usedSymbols.has(cfg.symbol.toUpperCase())) continue;
          usedSymbols.add(cfg.symbol.toUpperCase());
          added += 1;
          regularCount += 1;
          nextTabs.push({
            id: `tab-${Date.now()}-${added}`,
            title: `${cfg.symbol} · ${cfg.tf}`,
            instrumentId: cfg.id,
            symbol: cfg.symbol,
            timeframe: cfg.tf,
            chartType: 'candlestick',
            tabType: 'chart',
          });
        }
        while (regularCount < requiredRegularCount) {
          const cfg = defaultConfigs[regularCount % defaultConfigs.length];
          added += 1;
          regularCount += 1;
          nextTabs.push({
            id: `tab-${Date.now()}-${added}`,
            title: `${cfg.symbol} · ${cfg.tf}`,
            instrumentId: cfg.id,
            symbol: cfg.symbol,
            timeframe: cfg.tf,
            chartType: 'candlestick',
            tabType: 'chart',
          });
        }
      }

      multiChartSyncBus.clearAll();
      if (layout !== '1x' && (prev.multiChartSync.symbol || prev.multiChartSync.timeframe)) {
        const visibleRegularIds = getVisibleMultiChartTabIds(nextTabs, prev.activeTabId, layout);
        nextTabs = nextTabs.map((t) => {
          if (!visibleRegularIds.has(t.id) || isSpecialWorkspaceTab(t)) return t;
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
      const profile = sanitizeUserWorkspacePreferences(profileRaw);
      const templatesRaw =
        (workspace?.chart_templates?.value as { templates?: unknown; indicatorTemplates?: unknown } | undefined)?.templates ?? null;
      const serverIndTemplatesRaw =
        (workspace?.chart_templates?.value as { indicatorTemplates?: unknown } | undefined)
          ?.indicatorTemplates ??
        profile.indicatorTemplates ??
        null;
      const localStoredIndTemplates = sanitizeIndicatorTemplates(
        loadStoredIndicatorTemplates(prev.currentUser?.id ?? null),
      );
      const hydratedIndTemplates = Array.isArray(serverIndTemplatesRaw)
        ? mergeIndicatorTemplatesLww(
            localStoredIndTemplates,
            sanitizeIndicatorTemplates(serverIndTemplatesRaw),
            prev.indicatorTemplateDeletedIds,
          ).templates
        : localStoredIndTemplates;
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
        favoriteTimeframesUpdatedAtMs: profile.favoriteTimeframesUpdatedAtMs ?? 0,
        customTimeframes: profile.customTimeframes,
        customTimeframesUpdatedAtMs: profile.customTimeframesUpdatedAtMs ?? 0,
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
        vdtProfileSettings: sanitizeVdtTripleProfileSettings(profile.vdtProfileSettings),
        isVdtProfileSettingsOpen: false,
        liquidityRadarSettings: sanitizeLiquidityRadarSettings(profile.liquidityRadarSettings),
        isLiquidityRadarSettingsOpen: false,
        fiftyTwoWeekSettings: sanitizeFiftyTwoWeekHighLowSettings(profile.fiftyTwoWeekSettings),
        isFiftyTwoWeekSettingsOpen: false,
        cprPivotsSettings: sanitizeCprPivotsSettings(profile.cprPivotsSettings),
        prevHighLowSettings: sanitizePrevHighLowSettings(profile.prevHighLowSettings),
        orbSettings: sanitizeOrbSettings(profile.orbSettings),
        tier1LevelsSettingsTarget: null,
        bosChochSettings: sanitizeBosChochSettings(profile.bosChochSettings),
        fvgSettings: sanitizeFvgSettings(profile.fvgSettings),
        obEqhlSettings: sanitizeObEqhlSettings(profile.obEqhlSettings),
        autoSrSettings: sanitizeAutoSrSettings(profile.autoSrSettings),
        tier2SmcSettingsTarget: null,
        autoFibSettings: sanitizeAutoFibSettings(profile.autoFibSettings),
        candlePatternsSettings: sanitizeCandlePatternsSettings(profile.candlePatternsSettings),
        linRegChannelSettings: sanitizeLinRegChannelSettings(profile.linRegChannelSettings),
        zigZagSettings: sanitizeZigZagSettings(profile.zigZagSettings),
        tier4OverlaySettingsTarget: null,
        volumeProfileSettings: normalizeVolumeProfilePocColor(profile.volumeProfileSettings, DEFAULT_VOLUME_PROFILE_SETTINGS),
        frvpSettings: normalizeVolumeProfilePocColor(profile.frvpSettings, DEFAULT_FRVP_SETTINGS),
        svpSettings: normalizeVolumeProfilePocColor(profile.svpSettings, DEFAULT_SVP_SETTINGS),
        pvpSettings: normalizeVolumeProfilePocColor(profile.pvpSettings, DEFAULT_PVP_SETTINGS),
        avpSettings: normalizeVolumeProfilePocColor(profile.avpSettings, DEFAULT_AVP_SETTINGS),
        volumeBubbleSettings: sanitizeVolumeBubbleSettings(profile.volumeBubbleSettings),
        isVolumeBubbleSettingsModalOpen: false,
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
        indicatorTemplates: hydratedIndTemplates,
        activeIndicatorTemplateId: null,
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
        ...RESET_REPLAY_STATE,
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
        (ws.chart_templates?.value as { templates?: unknown; indicatorTemplates?: unknown } | undefined)?.templates ?? null;
      const sessionServerIndTemplatesRaw =
        (ws.chart_templates?.value as { indicatorTemplates?: unknown } | undefined)
          ?.indicatorTemplates ??
        profile.indicatorTemplates ??
        null;
      const sessionLocalIndTemplates = sanitizeIndicatorTemplates(
        loadStoredIndicatorTemplates(session.user?.id ?? prev.currentUser?.id ?? null),
      );
      const sessionHydratedIndTemplates = Array.isArray(sessionServerIndTemplatesRaw)
        ? mergeIndicatorTemplatesLww(
            sessionLocalIndTemplates,
            sanitizeIndicatorTemplates(sessionServerIndTemplatesRaw),
            prev.indicatorTemplateDeletedIds,
          ).templates
        : sessionLocalIndTemplates;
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
        favoriteTimeframesUpdatedAtMs: profile.favoriteTimeframesUpdatedAtMs ?? 0,
        customTimeframes: profile.customTimeframes,
        customTimeframesUpdatedAtMs: profile.customTimeframesUpdatedAtMs ?? 0,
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
        vdtProfileSettings: sanitizeVdtTripleProfileSettings(profile.vdtProfileSettings),
        isVdtProfileSettingsOpen: false,
        liquidityRadarSettings: sanitizeLiquidityRadarSettings(profile.liquidityRadarSettings),
        isLiquidityRadarSettingsOpen: false,
        fiftyTwoWeekSettings: sanitizeFiftyTwoWeekHighLowSettings(profile.fiftyTwoWeekSettings),
        isFiftyTwoWeekSettingsOpen: false,
        cprPivotsSettings: sanitizeCprPivotsSettings(profile.cprPivotsSettings),
        prevHighLowSettings: sanitizePrevHighLowSettings(profile.prevHighLowSettings),
        orbSettings: sanitizeOrbSettings(profile.orbSettings),
        tier1LevelsSettingsTarget: null,
        bosChochSettings: sanitizeBosChochSettings(profile.bosChochSettings),
        fvgSettings: sanitizeFvgSettings(profile.fvgSettings),
        obEqhlSettings: sanitizeObEqhlSettings(profile.obEqhlSettings),
        autoSrSettings: sanitizeAutoSrSettings(profile.autoSrSettings),
        tier2SmcSettingsTarget: null,
        autoFibSettings: sanitizeAutoFibSettings(profile.autoFibSettings),
        candlePatternsSettings: sanitizeCandlePatternsSettings(profile.candlePatternsSettings),
        linRegChannelSettings: sanitizeLinRegChannelSettings(profile.linRegChannelSettings),
        zigZagSettings: sanitizeZigZagSettings(profile.zigZagSettings),
        tier4OverlaySettingsTarget: null,
        volumeProfileSettings: normalizeVolumeProfilePocColor(profile.volumeProfileSettings, DEFAULT_VOLUME_PROFILE_SETTINGS),
        frvpSettings: normalizeVolumeProfilePocColor(profile.frvpSettings, DEFAULT_FRVP_SETTINGS),
        svpSettings: normalizeVolumeProfilePocColor(profile.svpSettings, DEFAULT_SVP_SETTINGS),
        pvpSettings: normalizeVolumeProfilePocColor(profile.pvpSettings, DEFAULT_PVP_SETTINGS),
        avpSettings: normalizeVolumeProfilePocColor(profile.avpSettings, DEFAULT_AVP_SETTINGS),
        volumeBubbleSettings: sanitizeVolumeBubbleSettings(profile.volumeBubbleSettings),
        isVolumeBubbleSettingsModalOpen: false,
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
        indicatorTemplates: sessionHydratedIndTemplates,
        activeIndicatorTemplateId: null,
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
        ...RESET_REPLAY_STATE,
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
    clearUiSessionSnapshot();
    // Wipe all user-local trading, journal, alert, live-order & Telegram keys on logout
    // so User A's data never leaks to User B on shared Desktop/Web installations.
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const sensitiveUserKeys = [
          'insiderview_paper_trading',
          'insiderview_trading_journal_v1',
          'insiderview_journal_autolog_v1',
          'insiderview_price_alerts',
          'insiderview_live_orders_v1',
          'insiderview_connected_trading_account_v1',
          'insiderview_telegram_alerts_v1',
          'insiderview_custom_scripts',
          'insiderview_smartdom_atm_v1',
          'insiderview_risk_mgr_cfg_v1',
          'insiderview_risk_mgr_state_v1',
          'insiderview_paper_broker_profile_v1',
        ];
        for (const key of sensitiveUserKeys) {
          window.localStorage.removeItem(key);
        }
      }
    } catch {
      // Non-fatal in headless/restricted storage environments
    }
    alertEvalBaselineMap.clear();
    try {
      alertAudioManager.stopAlarm();
    } catch {
      // Non-fatal in headless environments
    }
    const defaultTab = createDefaultChartTab();
    persistChartTabs([defaultTab], defaultTab.id);
    set({
      ...RESET_REPLAY_STATE,
      authState: 'UNAUTHENTICATED',
      currentUser: null,
      authRememberMe: false,
      authSessionExpiresAt: null,
      legacyImportAvailable: false,
      cloudSyncActive: false,
      connectedTradingAccount: 'NONE',
      liveOrders: [],
      journalEntries: [],
      alerts: [],
      unifiedAlerts: [],
      activeTriggeredAlertToast: null,
      activeUnifiedAlertToast: null,
      isCreateAlertModalOpen: false,
      createAlertTarget: null,
      paperPositions: [],
      telegramAlertConfig: { enabled: false, botToken: '', chatId: '' },
      customScripts: [],
      chartTabs: [defaultTab],
      activeTabId: defaultTab.id,
      appTheme: DEFAULT_USER_WORKSPACE_PREFERENCES.theme,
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
      favoriteTimeframesUpdatedAtMs: 0,
      customTimeframes: [],
      customTimeframesUpdatedAtMs: 0,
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
  pvpSettings: { ...DEFAULT_PVP_SETTINGS },
  avpSettings: { ...DEFAULT_AVP_SETTINGS },
  volumeBubbleSettings: { ...DEFAULT_VOLUME_BUBBLE_SETTINGS },
  isVolumeBubbleSettingsModalOpen: false,
  orderflowMarkersSettings: (() => {
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem('insiderview_orderflow_markers_v1');
      }
    } catch {
      // Non-fatal
    }
    return { ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS };
  })(),
  isOrderflowMarkersSettingsModalOpen: false,
  adpSettings: { ...DEFAULT_ADP_SETTINGS },
  frdpSettings: { ...DEFAULT_FRDP_SETTINGS },
  vdpSettings: { ...DEFAULT_VDP_SETTINGS },
  vdtProfileSettings: { ...DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS },
  isVdtProfileSettingsOpen: false,
  liquidityRadarSettings: { ...DEFAULT_LIQUIDITY_RADAR_SETTINGS },
  isLiquidityRadarSettingsOpen: false,
  fiftyTwoWeekSettings: sanitizeFiftyTwoWeekHighLowSettings(DEFAULT_FIFTY_TWO_WEEK_HL_SETTINGS),
  isFiftyTwoWeekSettingsOpen: false,
  cprPivotsSettings: sanitizeCprPivotsSettings(DEFAULT_CPR_PIVOTS_SETTINGS),
  prevHighLowSettings: sanitizePrevHighLowSettings(DEFAULT_PREV_HLC_SETTINGS),
  orbSettings: sanitizeOrbSettings(DEFAULT_ORB_SETTINGS),
  tier1LevelsSettingsTarget: null,
  bosChochSettings: sanitizeBosChochSettings(DEFAULT_BOS_CHOCH_SETTINGS),
  fvgSettings: sanitizeFvgSettings(DEFAULT_FVG_SETTINGS),
  obEqhlSettings: sanitizeObEqhlSettings(DEFAULT_OB_EQHL_SETTINGS),
  autoSrSettings: sanitizeAutoSrSettings(DEFAULT_AUTO_SR_SETTINGS),
  tier2SmcSettingsTarget: null,
  autoFibSettings: sanitizeAutoFibSettings(DEFAULT_AUTO_FIB_SETTINGS),
  candlePatternsSettings: sanitizeCandlePatternsSettings(DEFAULT_CANDLE_PATTERNS_SETTINGS),
  linRegChannelSettings: sanitizeLinRegChannelSettings(DEFAULT_LINREG_CHANNEL_SETTINGS),
  zigZagSettings: sanitizeZigZagSettings(DEFAULT_ZIGZAG_SETTINGS),
  tier4OverlaySettingsTarget: null,
  isFRVPSettingsModalOpen: false,
  frvpSettingsModalTarget: 'frvp',
  isDeltaProfileSettingsModalOpen: false,
  deltaProfileSettingsModalTarget: 'adp',
  selectedDeltaProfileDrawingId: null,
      chartTemplates: [],
      indicatorTemplates: sanitizeIndicatorTemplates(loadStoredIndicatorTemplates(null)),
      indicatorTemplatesUpdatedAtMs: 0,
      indicatorTemplateDeletedIds: {},
      chartOverlaysUpdatedAtMs: 0,
      activeIndicatorTemplateId: null,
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
      isUserManualModalOpen: false,
      isPythonStudioOpen: false,
      isAiAssistantOpen: false,
      pythonStudioDraft: null,
      activePythonOverlays: [],
      activePythonMarkers: [],
      activeStrategyTester: null,
      strategyTesterSubTab: 'overview',
      isPaperBottomPanelOpen: false,
      bottomTradingMode: 'paper',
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
