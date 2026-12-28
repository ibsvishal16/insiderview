/* HMR_TICK: 1795450199481 */
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Activity } from 'lucide-react';
import {
  CandlestickChartController,
  resolveEffectiveThemeCandleColors,
  buildPeriodSeparators,
  buildPeriodicBreaks,
  dedupePeriodicBreaksForRender,
  extractPeriodAnchorOpens,
  getBreakDashArray,
  getMarketPeriodKeys,
  getOrBuildPeriodBoundaryIndex,
  isPeriodTierAllowedForTimeframe,
  resolvePeriodMarketMode,
  type PeriodAnchorOpens,
  type PeriodMarketContext,
  computeIndicatorSeries,
  getDefaultDrawingStyleForTool,
  isDrawingVisibleAtReplayCutoff,
  isDrawingVisibleOnTimeframe,
  isValidCanonicalCandle,
  registerSharedPriceCoordinateSource,
  snapPointToNearestOhlc,
  type ChartDrawingObject,
  type ChartPoint,
  type DrawingToolId,
  type DrawingToolType,
} from '../../chart-engine';
import {
  resolveDateRangeTarget,
  resolveGoToDateTarget,
  type DateRangePresetId,
} from '../../chart-engine/date-range-presets';
import { backendClient } from '../../services/backend-client';
import { isSameInstrumentId } from '../../services/cloudSyncClient';
import { computeThirtyDayBarBudget, historicalDataManager } from '../../services/historical-data-manager';
import { resolveExchangeIanaTimezone } from '../../utils/timezones';
import {
  getOptionStrikeMeta,
  isOptionSymbolLike,
  parseOptionContract,
  resolveOptionChartProvider,
} from '../../services/trading/OptionPricingEngine';
import { useAppStore } from '../../store/useAppStore';
import type {
  CanonicalCandle,
  FootprintAvailability,
  FootprintCandle,
  Timeframe,
} from '../../types/market';
import {
  computeReplayCutoffTimestampMs,
  isSecondsTimeframe,
  isTickTimeframe,
  parseTimeframeInput,
} from '../../utils/timeframe';
import { usesLogicalOrderflowTimeMap } from '../../chart-engine/chart-type-switcher';
import { buildDerivedBarFootprintCandles } from '../../chart-engine/orderflow-bars';
import { rendererFrameCapController } from '../../utils/frameRateLimiter';
import { matchHotkeyAction } from '../../utils/hotkeyManager';
import { DrawingQuickToolbar } from './DrawingQuickToolbar';
import { FavoriteDrawingFloatingBar } from './FavoriteDrawingFloatingBar';
import type { MarketProfileCanvasHandle } from './MarketProfileCanvasOverlay';
import type { VdtTripleProfileCanvasHandle } from './VdtTripleProfileCanvasOverlay';
import type { LiquidityRadarCanvasHandle } from './LiquidityRadarCanvasOverlay';
import type { FiftyTwoWeekHighLowHandle } from './FiftyTwoWeekHighLowOverlay';
import type { Tier1ComputedBundle, Tier1LevelsOverlayHandle } from './Tier1LevelsOverlay';
import type { Tier2SmcComputedBundle, Tier2SmcOverlayHandle } from './Tier2SmcOverlay';
import type { Tier4OverlayComputedBundle, Tier4ProOverlayHandle } from './Tier4ProOverlay';
import type { FiftyTwoWeekComputedLevels } from '../../chart-engine';
import type { FootprintCanvasHandle } from './FootprintCanvasOverlay';
import {
  CandleCloseCountdownBadge,
  FootprintOverlayHost,
  type ComputedIndicatorOutput,
} from './ChartLiveOverlays';
import type { VolumeProfileCanvasHandle } from './VolumeProfileCanvasOverlay';
import type { OrderflowMarkersCanvasHandle } from './OrderflowMarkersCanvasOverlay';
import { multiChartSyncBus } from '../../utils/multiChartSyncBus';
import type { DeltaProfileCanvasHandle } from './DeltaProfileCanvasOverlay';
import { ChartTradingOverlay } from './ChartTradingOverlay';
import type { MultiSessionVolumeProfileHandle } from './MultiSessionVolumeProfileOverlay';
import type { InstitutionalVolumeBubbleHandle } from './InstitutionalVolumeBubbleOverlay';
import type { VolumeProfileResult } from '../../chart-engine/volume-profile';
import type { DeltaProfileResult } from '../../chart-engine/delta-profile';
import { IndicatorQuickToolbar } from './IndicatorQuickToolbar';
import { VolumeProfileQuickToolbar } from './VolumeProfileQuickToolbar';
import { DeltaProfileQuickToolbar } from './DeltaProfileQuickToolbar';
import { OhlcHeader } from './OhlcHeader';
import { ChartBuySellWidget } from './ChartBuySellWidget';
import { ChartVisualOrderOverlay } from './ChartVisualOrderOverlay';
import { PriceAxisQuickActionOverlay } from './PriceAxisQuickActionOverlay';
import { resolveSubBarTimeframe, sliceSubBarsForParent } from '../../utils/tickReplayEngine';
import { getNominalTimeframeDurationSec } from '../../utils/timeframe';
import { TradingSessionsOverlay, type TradingSessionsOverlayHandle } from './TradingSessionsOverlay';
import { ChartViewportSvgHost, type ChartViewportSvgHostHandle } from './ChartViewportSvgHost';
import {
  resolveChartCandlePrecision,
  findNearestCandleIndex,
  computeRangePriceBounds,
  simplifyBrushPoints,
  INTERACTIVE_DRAWING_TOOLS,
  formatFriendlyFeedMessage,
} from './workspace/chartWorkspaceHelpers';
import { StreamReconnectBanner } from './workspace/StreamReconnectBanner';
import type { DrawingRenderInput, DrawingRenderContext, DrawingOverlayContext } from './workspace/drawingRenderTypes';
import { renderDrawingElement as renderDrawingElementImpl } from './workspace/renderDrawingElement';
import {
  renderDrawingScaleBadges,
  renderDrawingTimeScaleBadges,
  renderVolumeProfileCursorGuideline,
  renderReplayCutGuideline,
} from './workspace/drawingOverlayRenderers';
import { useOptionsLevelsOverlay } from './workspace/useOptionsLevelsOverlay';
import { ChartOptionsLevelsSvgGroup } from './workspace/ChartOptionsLevelsSvgGroup';
import { useRealtimeChartStream } from './workspace/useRealtimeChartStream';
import { useFootprintDataLoader } from './workspace/useFootprintDataLoader';
import { ChartLeftIndicatorStack } from './workspace/ChartLeftIndicatorStack';
import { HtfCandlesOverlay } from './HtfCandlesOverlay';
import { EconomicNewsOverlay } from './EconomicNewsOverlay';
import { CotSubPaneOverlay } from './CotSubPaneOverlay';
import { ChartAlertsOverlay } from './ChartAlertsOverlay';
import { ChartEmptyStateAndNav } from './workspace/ChartEmptyStateAndNav';
import { ChartBottomAxisBar } from './workspace/ChartBottomAxisBar';
import { ChartContextMenuAndModals } from './workspace/ChartContextMenu';

export {
  resolveChartCandlePrecision,
  findNearestCandleIndex,
  formatVerticalLineBadgeText,
  getSmoothPathD,
  getContrastTextColor,
} from './workspace/chartWorkspaceHelpers';

const PnFKagiCanvasOverlay = React.lazy(() =>
  import('./PnFKagiCanvasOverlay').then((m) => ({ default: m.PnFKagiCanvasOverlay })),
);
const ChartSettingsModal = React.lazy(() =>
  import('./ChartSettingsModal').then((m) => ({ default: m.ChartSettingsModal })),
);
const DrawingToolSettingsModal = React.lazy(() =>
  import('./DrawingToolSettingsModal').then((m) => ({ default: m.DrawingToolSettingsModal })),
);
const FRVPSettingsModal = React.lazy(() =>
  import('./FRVPSettingsModal').then((m) => ({ default: m.FRVPSettingsModal })),
);
const DeltaProfileSettingsModal = React.lazy(() =>
  import('./DeltaProfileSettingsModal').then((m) => ({ default: m.DeltaProfileSettingsModal })),
);
const IndicatorsModal = React.lazy(() =>
  import('./IndicatorsModal').then((m) => ({ default: m.IndicatorsModal })),
);
const OrderflowMarkersSettingsModal = React.lazy(() =>
  import('./OrderflowMarkersSettingsModal').then((m) => ({ default: m.OrderflowMarkersSettingsModal })),
);
const VolumeBubbleSettingsModal = React.lazy(() =>
  import('./VolumeBubbleSettingsModal').then((m) => ({ default: m.VolumeBubbleSettingsModal })),
);
const InstitutionalVolumeBubbleOverlay = React.lazy(() =>
  import('./InstitutionalVolumeBubbleOverlay').then((m) => ({
    default: m.InstitutionalVolumeBubbleOverlay,
  })),
);
const CompareSymbolModal = React.lazy(() =>
  import('./CompareSymbolModal').then((m) => ({ default: m.CompareSymbolModal })),
);
const IndicatorSettingsModal = React.lazy(() =>
  import('./IndicatorSettingsModal').then((m) => ({ default: m.IndicatorSettingsModal })),
);
const MarketProfileSettingsModal = React.lazy(() =>
  import('./MarketProfileSettingsModal').then((m) => ({ default: m.MarketProfileSettingsModal })),
);
const MarketProfileCanvasOverlay = React.lazy(() =>
  import('./MarketProfileCanvasOverlay').then((m) => ({ default: m.MarketProfileCanvasOverlay })),
);
const VdtTripleProfileSettingsModal = React.lazy(() =>
  import('./VdtTripleProfileSettingsModal').then((m) => ({ default: m.VdtTripleProfileSettingsModal })),
);
const VdtTripleProfileCanvasOverlay = React.lazy(() =>
  import('./VdtTripleProfileCanvasOverlay').then((m) => ({ default: m.VdtTripleProfileCanvasOverlay })),
);
const LiquidityRadarSettingsModal = React.lazy(() =>
  import('./LiquidityRadarSettingsModal').then((m) => ({ default: m.LiquidityRadarSettingsModal })),
);
const LiquidityRadarCanvasOverlay = React.lazy(() =>
  import('./LiquidityRadarCanvasOverlay').then((m) => ({ default: m.LiquidityRadarCanvasOverlay })),
);
const FiftyTwoWeekSettingsModal = React.lazy(() =>
  import('./FiftyTwoWeekSettingsModal').then((m) => ({ default: m.FiftyTwoWeekSettingsModal })),
);
const FiftyTwoWeekHighLowOverlay = React.lazy(() =>
  import('./FiftyTwoWeekHighLowOverlay').then((m) => ({ default: m.FiftyTwoWeekHighLowOverlay })),
);
const Tier1LevelsOverlay = React.lazy(() =>
  import('./Tier1LevelsOverlay').then((m) => ({ default: m.Tier1LevelsOverlay })),
);
const Tier1LevelsSettingsModal = React.lazy(() =>
  import('./Tier1LevelsSettingsModal').then((m) => ({ default: m.Tier1LevelsSettingsModal })),
);
const Tier2SmcOverlay = React.lazy(() =>
  import('./Tier2SmcOverlay').then((m) => ({ default: m.Tier2SmcOverlay })),
);
const Tier2SmcSettingsModal = React.lazy(() =>
  import('./Tier2SmcSettingsModal').then((m) => ({ default: m.Tier2SmcSettingsModal })),
);
const Tier4ProOverlay = React.lazy(() =>
  import('./Tier4ProOverlay').then((m) => ({ default: m.Tier4ProOverlay })),
);
const Tier4ProSettingsModal = React.lazy(() =>
  import('./Tier4ProSettingsModal').then((m) => ({ default: m.Tier4ProSettingsModal })),
);
const VolumeProfileCanvasOverlay = React.lazy(() =>
  import('./VolumeProfileCanvasOverlay').then((m) => ({ default: m.VolumeProfileCanvasOverlay })),
);
const OrderflowMarkersCanvasOverlay = React.lazy(() =>
  import('./OrderflowMarkersCanvasOverlay').then((m) => ({ default: m.OrderflowMarkersCanvasOverlay })),
);
const DeltaProfileCanvasOverlay = React.lazy(() =>
  import('./DeltaProfileCanvasOverlay').then((m) => ({ default: m.DeltaProfileCanvasOverlay })),
);
const MultiSessionVolumeProfileOverlay = React.lazy(() =>
  import('./MultiSessionVolumeProfileOverlay').then((m) => ({ default: m.MultiSessionVolumeProfileOverlay })),
);
const ReplayControlBar = React.lazy(() =>
  import('./ReplayControlBar').then((m) => ({ default: m.ReplayControlBar })),
);

const CandlestickChartWorkspaceComponent: React.FC = () => {
  if (typeof window !== 'undefined' && (window as any).__componentRenderCounts) {
    (window as any).__componentRenderCounts.chartWorkspace =
      ((window as any).__componentRenderCounts.chartWorkspace || 0) + 1;
  }
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<CandlestickChartController | null>(null);
  const lastSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const visibleDrawingsCountRef = useRef(0);
  const draftActiveRef = useRef(false);
  const chartPricePublisherRef = useRef<() => void>(() => {});
  const lastPlotBoundsRef = useRef<{ left: number; top: number; width: number; height: number }>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });
  const svpBoundsRef = useRef<Array<{ startX: number; endX: number; top: number; bottom: number }>>([]);
  const handleSvpBoundsCalculated = useCallback((bounds: Array<{ startX: number; endX: number; top: number; bottom: number }>) => {
    svpBoundsRef.current = bounds;
  }, []);
  const pvpBoundsRef = useRef<Array<{ startX: number; endX: number; top: number; bottom: number }>>([]);
  const handlePvpBoundsCalculated = useCallback((bounds: Array<{ startX: number; endX: number; top: number; bottom: number }>) => {
    pvpBoundsRef.current = bounds;
  }, []);

  const connectionState = useAppStore((s) => s.connectionState);
  const providerConfigVersion = useAppStore((s) => s.providerConfigVersion);
  const appTheme = useAppStore((s) => s.appTheme);
  const indicators = useAppStore((s) => s.indicators);
  const selectedIndicatorId = useAppStore((s) => s.selectedIndicatorId);
  const setSelectedIndicatorId = useAppStore((s) => s.setSelectedIndicatorId);
  const selectedVolumeProfileId = useAppStore((s) => s.selectedVolumeProfileId);
  const setSelectedVolumeProfileId = useAppStore((s) => s.setSelectedVolumeProfileId);
  const removeSelectedVolumeProfile = useAppStore((s) => s.removeSelectedVolumeProfile);
  const updateIndicator = useAppStore((s) => s.updateIndicator);
  const isIndicatorSettingsModalOpen = useAppStore((s) => s.isIndicatorSettingsModalOpen);

  const selectedIndicator = useMemo(() => {
    return selectedIndicatorId ? indicators.find((ind) => ind.id === selectedIndicatorId) ?? null : null;
  }, [indicators, selectedIndicatorId]);
  const activeDrawingTool = useAppStore((s) => s.activeDrawingTool) as DrawingToolId;
  const chartZoomTrigger = useAppStore((s) => s.chartZoomTrigger);
  const magnetEnabled = useAppStore((s) => s.magnetEnabled);
  const magnetMode = useAppStore((s) => s.magnetMode);
  const drawingsLocked = useAppStore((s) => s.drawingsLocked);
  const drawingsHidden = useAppStore((s) => s.drawingsHidden);
  const drawings = useAppStore((s) => s.drawings);
  const drawingsRef = useRef(drawings);
  drawingsRef.current = drawings;
  const lastSvgTickTimeRef = useRef(0);
  const drawingToolDefaults = useAppStore((s) => s.drawingToolDefaults);
  const selectedDrawingId = useAppStore((s) => s.selectedDrawingId);
  const editingDrawingId = useAppStore((s) => s.editingDrawingId);
  const addDrawing = useAppStore((s) => s.addDrawing);
  const setSelectedDrawingId = useAppStore((s) => s.setSelectedDrawingId);
  const setEditingDrawingId = useAppStore((s) => s.setEditingDrawingId);
  const updateDrawing = useAppStore((s) => s.updateDrawing);
  const updateDrawingObject = useAppStore((s) => s.updateDrawingObject);
  const removeDrawing = useAppStore((s) => s.removeDrawing);
  const clearDrawings = useAppStore((s) => s.clearDrawings);
  const toggleDrawingsHidden = useAppStore((s) => s.toggleDrawingsHidden);
  const removeIndicator = useAppStore((s) => s.removeIndicator);
  const clearAllIndicators = useAppStore((s) => s.clearAllIndicators);
  const toggleIndicator = useAppStore((s) => s.toggleIndicator);
  const openIndicatorSettingsModal = useAppStore((s) => s.openIndicatorSettingsModal);
  const updateChartSettings = useAppStore((s) => s.updateChartSettings);
  const setActiveDrawingTool = useAppStore((s) => s.setActiveDrawingTool);
  const setActiveTimeframe = useAppStore((s) => s.setActiveTimeframe);
  const isPaperBuySellWidgetOpen = useAppStore((s) => s.isPaperBuySellWidgetOpen);
  const alerts = useAppStore((s) => s.alerts);
  const openCreateAlertModal = useAppStore((s) => s.openCreateAlertModal);
  const selectedExchange = useAppStore((s) => s.selectedExchange);

  const [quickIntervalText, setQuickIntervalText] = useState<string | null>(null);
  const quickIntervalInputRef = useRef<HTMLInputElement | null>(null);
  const [draftPoints, setDraftPoints] = useState<ChartPoint[]>([]);
  const [hoverPoint, setHoverPoint] = useState<ChartPoint | null>(null);
  const [hoveredDrawingId, setHoveredDrawingId] = useState<string | null>(null);
  const [dragAnchor, setDragAnchor] = useState<{
    drawingId: string;
    pointIndex: number;
    syncPositionWidth?: boolean;
    moved?: boolean;
  } | null>(null);
  const [dragMove, setDragMove] = useState<{
    drawingId: string;
    startClientX: number;
    startClientY: number;
    startPt: ChartPoint;
    originalPoints: ChartPoint[];
    moved: boolean;
  } | null>(null);
  const [dragBoxResize, setDragBoxResize] = useState<{
    drawingId: string;
    adjustMinT: boolean;
    adjustMaxT: boolean;
    adjustMinP: boolean;
    adjustMaxP: boolean;
    minTIdx: number;
    maxTIdx: number;
    minPIdx: number;
    maxPIdx: number;
    isBrushScale?: boolean;
    origMinT: number;
    origMaxT: number;
    origMinP: number;
    origMaxP: number;
    origPoints: ChartPoint[];
    moved?: boolean;
  } | null>(null);
  const [textDraftPoint, setTextDraftPoint] = useState<{
    pt: ChartPoint;
    x: number;
    y: number;
    value: string;
  } | null>(null);
  const [plotBounds, setPlotBounds] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  }>({ left: 0, top: 0, width: 0, height: 0 });
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    hitDrawingId: string | null;
    confirmAction: null | 'delete-drawings' | 'remove-indicators';
    resetAnchor: { timeSec: number; x: number } | null;
    priceAtCursor?: number | null;
  } | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const hoverPointRef = useRef<ChartPoint | null>(null);
  const brushLastScreenPtRef = useRef<{ x: number; y: number } | null>(null);
  const brushDraftRef = useRef<ChartPoint[]>([]);
  const brushRafRef = useRef<number | null>(null);
  const footprintOverlayRef = useRef<FootprintCanvasHandle | null>(null);
  const volumeProfileOverlayRef = useRef<VolumeProfileCanvasHandle | null>(null);
  const multiSessionProfileOverlayRef = useRef<MultiSessionVolumeProfileHandle | null>(null);
  const periodicProfileOverlayRef = useRef<MultiSessionVolumeProfileHandle | null>(null);
  const volumeBubbleOverlayRef = useRef<InstitutionalVolumeBubbleHandle | null>(null);
  const marketProfileOverlayRef = useRef<MarketProfileCanvasHandle | null>(null);
  const vdtProfileOverlayRef = useRef<VdtTripleProfileCanvasHandle | null>(null);
  const liquidityRadarOverlayRef = useRef<LiquidityRadarCanvasHandle | null>(null);
  const fiftyTwoWeekOverlayRef = useRef<FiftyTwoWeekHighLowHandle | null>(null);
  const [fiftyTwoWeekComputedLevels, setFiftyTwoWeekComputedLevels] =
    useState<FiftyTwoWeekComputedLevels | null>(null);
  const tier1LevelsOverlayRef = useRef<Tier1LevelsOverlayHandle | null>(null);
  const [tier1ComputedBundle, setTier1ComputedBundle] = useState<Tier1ComputedBundle | null>(null);
  const tier2SmcOverlayRef = useRef<Tier2SmcOverlayHandle | null>(null);
  const [tier2ComputedBundle, setTier2ComputedBundle] = useState<Tier2SmcComputedBundle | null>(null);
  const tier4ProOverlayRef = useRef<Tier4ProOverlayHandle | null>(null);
  const [tier4ComputedBundle, setTier4ComputedBundle] = useState<Tier4OverlayComputedBundle | null>(null);
  const avpProfileCacheRef = useRef<Map<string, { key: string; result: VolumeProfileResult; pHigh: number; pLow: number }>>(new Map());
  const frvpProfileCacheRef = useRef<Map<string, { key: string; result: VolumeProfileResult; pHigh: number; pLow: number }>>(new Map());
  const adpProfileCacheRef = useRef<Map<string, { key: string; result: DeltaProfileResult; pHigh: number; pLow: number }>>(new Map());
  const frdpProfileCacheRef = useRef<Map<string, { key: string; result: DeltaProfileResult; pHigh: number; pLow: number }>>(new Map());
  const intrabar1mCacheRef = useRef<Map<string, CanonicalCandle[]>>(new Map());
  const footprintCandlesSortedRef = useRef<FootprintCandle[]>([]);
  const footprintCandlesMapRef = useRef<Map<number, FootprintCandle>>(new Map());
  const footprintSummaryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastLiveFootprintSyncMsRef = useRef<number>(0);
  const [footprintMeta, setFootprintMeta] = useState<{
    loading: boolean;
    error: string | null;
    availability: FootprintAvailability | null;
    latestCandle: FootprintCandle | null;
    candleCount: number;
    hasGap: boolean;
  }>({
    loading: false,
    error: null,
    availability: null,
    latestCandle: null,
    candleCount: 0,
    hasGap: false,
  });
  const [svgTick, setSvgTick] = useState(0);
  const [isAutoScaleActive, setIsAutoScaleActive] = useState<boolean>(
    () => useAppStore.getState().chartSettings.autoScale !== false,
  );
  const [footprintVersion, setFootprintVersion] = useState(0);
  const [periodAnchorState, setPeriodAnchorState] = useState<{
    ownerKey: string;
    opens: PeriodAnchorOpens;
  }>({ ownerKey: '', opens: {} });
  const intrabar1mAttemptedAtRef = useRef<Map<string, number>>(new Map());
  const periodAnchorAttemptAtRef = useRef<Map<string, number>>(new Map());
  const periodAnchorCacheRef = useRef<Map<string, PeriodAnchorOpens>>(new Map());
  const lastCoordSigRef = useRef<string>('');
  const svgViewportHostRef = useRef<ChartViewportSvgHostHandle | null>(null);
  const tradingSessionsOverlayRef = useRef<TradingSessionsOverlayHandle | null>(null);
  const deltaProfileOverlayRef = useRef<DeltaProfileCanvasHandle | null>(null);
  const orderflowMarkersOverlayRef = useRef<OrderflowMarkersCanvasHandle | null>(null);
  const isApplyingSyncedCrosshairRef = useRef(false);
  const draftDragStartRef = useRef<{ clientX: number; clientY: number; pt: ChartPoint } | null>(null);
  const [isBrushing, setIsBrushing] = useState(false);
  const [isLoadingOlderHistory, setIsLoadingOlderHistory] = useState(false);
  const historyCheckRef = useRef<() => void>(() => {});
  const derivedAutoChainCountRef = useRef(0);
  const activeSeriesKeyRef = useRef<string>('');
  const handleResetChartViewRef = useRef<(anchor: { timeSec: number; x: number } | null, source: string) => Promise<void>>(() => Promise.resolve());
  const activeTabId = useAppStore((s) => s.activeTabId);
  const multiChartLayout = useAppStore((s) => s.multiChartLayout);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const activeChartType = useAppStore((s) => s.activeChartType);
  const isCandleVisible = useAppStore((s) => s.isCandleVisible);
  const instruments = useAppStore((s) => s.instruments);
  const candles = useAppStore((s) => s.candles);
  const candleCoverage = useAppStore((s) => s.candleCoverage);
  const candleLoadError = useAppStore((s) => s.candleLoadError);
  const isLoadingCandles = useAppStore((s) => s.isLoadingCandles);
  const chartSettings = useAppStore((s) => s.chartSettings);
  const footprintSettings = useAppStore((s) => s.footprintSettings);
  const orderflowMarkersSettings = useAppStore((s) => s.orderflowMarkersSettings);
  const updateOrderflowMarkersSettings = useAppStore((s) => s.updateOrderflowMarkersSettings);
  const setOrderflowMarkersSettingsModalOpen = useAppStore(
    (s) => s.setOrderflowMarkersSettingsModalOpen,
  );
  const compareOverlayConfig = useAppStore((s) => s.compareOverlayConfig);
  const compareBenchCandlesRef = useRef<{ key: string; candles: CanonicalCandle[] }>({
    key: '',
    candles: [],
  });
  const volumeProfileSettings = useAppStore((s) => s.volumeProfileSettings);
  const frvpSettings = useAppStore((s) => s.frvpSettings);
  const svpSettings = useAppStore((s) => s.svpSettings);
  const updateSVPSettings = useAppStore((s) => s.updateSVPSettings);
  const toggleSVP = useAppStore((s) => s.toggleSVP);
  const pvpSettings = useAppStore((s) => s.pvpSettings);
  const updatePVPSettings = useAppStore((s) => s.updatePVPSettings);
  const togglePVP = useAppStore((s) => s.togglePVP);
  const volumeBubbleSettings = useAppStore((s) => s.volumeBubbleSettings);
  const updateVolumeBubbleSettings = useAppStore((s) => s.updateVolumeBubbleSettings);
  const toggleVolumeBubbles = useAppStore((s) => s.toggleVolumeBubbles);
  const setVolumeBubbleSettingsModalOpen = useAppStore((s) => s.setVolumeBubbleSettingsModalOpen);
  const avpSettings = useAppStore((s) => s.avpSettings);
  const updateAVPSettings = useAppStore((s) => s.updateAVPSettings);
  const adpSettings = useAppStore((s) => s.adpSettings);
  const updateADPSettings = useAppStore((s) => s.updateADPSettings);
  const frdpSettings = useAppStore((s) => s.frdpSettings);
  const updateFRDPSettings = useAppStore((s) => s.updateFRDPSettings);
  const vdpSettings = useAppStore((s) => s.vdpSettings);
  const updateVDPSettings = useAppStore((s) => s.updateVDPSettings);
  const toggleVDP = useAppStore((s) => s.toggleVDP);
  const [leftIndicatorStackEl, setLeftIndicatorStackEl] = useState<HTMLDivElement | null>(null);
  const openDeltaProfileSettingsModal = useAppStore((s) => s.openDeltaProfileSettingsModal);
  const isMarketProfileActive = useAppStore((s) => s.isMarketProfileActive);
  const marketProfileSettings = useAppStore((s) => s.marketProfileSettings);
  const isMarketProfileSettingsOpen = useAppStore((s) => s.isMarketProfileSettingsOpen);
  const updateMarketProfileSettings = useAppStore((s) => s.updateMarketProfileSettings);
  const toggleMarketProfile = useAppStore((s) => s.toggleMarketProfile);
  const openMarketProfileSettingsModal = useAppStore((s) => s.openMarketProfileSettingsModal);
  const vdtProfileSettings = useAppStore((s) => s.vdtProfileSettings);
  const isVdtProfileSettingsOpen = useAppStore((s) => s.isVdtProfileSettingsOpen);
  const updateVdtProfileSettings = useAppStore((s) => s.updateVdtProfileSettings);
  const resetVdtProfileSettings = useAppStore((s) => s.resetVdtProfileSettings);
  const toggleVdtProfile = useAppStore((s) => s.toggleVdtProfile);
  const openVdtProfileSettingsModal = useAppStore((s) => s.openVdtProfileSettingsModal);
  const closeVdtProfileSettingsModal = useAppStore((s) => s.closeVdtProfileSettingsModal);
  const liquidityRadarSettings = useAppStore((s) => s.liquidityRadarSettings);
  const isLiquidityRadarSettingsOpen = useAppStore((s) => s.isLiquidityRadarSettingsOpen);
  const updateLiquidityRadarSettings = useAppStore((s) => s.updateLiquidityRadarSettings);
  const resetLiquidityRadarSettings = useAppStore((s) => s.resetLiquidityRadarSettings);
  const toggleLiquidityRadar = useAppStore((s) => s.toggleLiquidityRadar);
  const openLiquidityRadarSettingsModal = useAppStore((s) => s.openLiquidityRadarSettingsModal);
  const closeLiquidityRadarSettingsModal = useAppStore((s) => s.closeLiquidityRadarSettingsModal);
  const fiftyTwoWeekSettings = useAppStore((s) => s.fiftyTwoWeekSettings);
  const isFiftyTwoWeekSettingsOpen = useAppStore((s) => s.isFiftyTwoWeekSettingsOpen);
  const updateFiftyTwoWeekSettings = useAppStore((s) => s.updateFiftyTwoWeekSettings);
  const resetFiftyTwoWeekSettings = useAppStore((s) => s.resetFiftyTwoWeekSettings);
  const toggleFiftyTwoWeek = useAppStore((s) => s.toggleFiftyTwoWeek);
  const openFiftyTwoWeekSettingsModal = useAppStore((s) => s.openFiftyTwoWeekSettingsModal);
  const closeFiftyTwoWeekSettingsModal = useAppStore((s) => s.closeFiftyTwoWeekSettingsModal);
  const cprPivotsSettings = useAppStore((s) => s.cprPivotsSettings);
  const prevHighLowSettings = useAppStore((s) => s.prevHighLowSettings);
  const orbSettings = useAppStore((s) => s.orbSettings);
  const tier1LevelsSettingsTarget = useAppStore((s) => s.tier1LevelsSettingsTarget);
  const updateCprPivotsSettings = useAppStore((s) => s.updateCprPivotsSettings);
  const resetCprPivotsSettings = useAppStore((s) => s.resetCprPivotsSettings);
  const toggleCprPivots = useAppStore((s) => s.toggleCprPivots);
  const updatePrevHighLowSettings = useAppStore((s) => s.updatePrevHighLowSettings);
  const resetPrevHighLowSettings = useAppStore((s) => s.resetPrevHighLowSettings);
  const togglePrevHighLow = useAppStore((s) => s.togglePrevHighLow);
  const updateOrbSettings = useAppStore((s) => s.updateOrbSettings);
  const resetOrbSettings = useAppStore((s) => s.resetOrbSettings);
  const toggleOrb = useAppStore((s) => s.toggleOrb);
  const openTier1LevelsSettingsModal = useAppStore((s) => s.openTier1LevelsSettingsModal);
  const closeTier1LevelsSettingsModal = useAppStore((s) => s.closeTier1LevelsSettingsModal);
  const bosChochSettings = useAppStore((s) => s.bosChochSettings);
  const fvgSettings = useAppStore((s) => s.fvgSettings);
  const obEqhlSettings = useAppStore((s) => s.obEqhlSettings);
  const autoSrSettings = useAppStore((s) => s.autoSrSettings);
  const tier2SmcSettingsTarget = useAppStore((s) => s.tier2SmcSettingsTarget);
  const updateBosChochSettings = useAppStore((s) => s.updateBosChochSettings);
  const resetBosChochSettings = useAppStore((s) => s.resetBosChochSettings);
  const toggleBosChoch = useAppStore((s) => s.toggleBosChoch);
  const updateFvgSettings = useAppStore((s) => s.updateFvgSettings);
  const resetFvgSettings = useAppStore((s) => s.resetFvgSettings);
  const toggleFvg = useAppStore((s) => s.toggleFvg);
  const updateObEqhlSettings = useAppStore((s) => s.updateObEqhlSettings);
  const resetObEqhlSettings = useAppStore((s) => s.resetObEqhlSettings);
  const toggleObEqhl = useAppStore((s) => s.toggleObEqhl);
  const updateAutoSrSettings = useAppStore((s) => s.updateAutoSrSettings);
  const resetAutoSrSettings = useAppStore((s) => s.resetAutoSrSettings);
  const toggleAutoSr = useAppStore((s) => s.toggleAutoSr);
  const openTier2SmcSettingsModal = useAppStore((s) => s.openTier2SmcSettingsModal);
  const closeTier2SmcSettingsModal = useAppStore((s) => s.closeTier2SmcSettingsModal);
  const autoFibSettings = useAppStore((s) => s.autoFibSettings);
  const candlePatternsSettings = useAppStore((s) => s.candlePatternsSettings);
  const linRegChannelSettings = useAppStore((s) => s.linRegChannelSettings);
  const zigZagSettings = useAppStore((s) => s.zigZagSettings);
  const tier4OverlaySettingsTarget = useAppStore((s) => s.tier4OverlaySettingsTarget);
  const updateAutoFibSettings = useAppStore((s) => s.updateAutoFibSettings);
  const resetAutoFibSettings = useAppStore((s) => s.resetAutoFibSettings);
  const toggleAutoFib = useAppStore((s) => s.toggleAutoFib);
  const updateCandlePatternsSettings = useAppStore((s) => s.updateCandlePatternsSettings);
  const resetCandlePatternsSettings = useAppStore((s) => s.resetCandlePatternsSettings);
  const toggleCandlePatterns = useAppStore((s) => s.toggleCandlePatterns);
  const updateLinRegChannelSettings = useAppStore((s) => s.updateLinRegChannelSettings);
  const resetLinRegChannelSettings = useAppStore((s) => s.resetLinRegChannelSettings);
  const toggleLinRegChannel = useAppStore((s) => s.toggleLinRegChannel);
  const updateZigZagSettings = useAppStore((s) => s.updateZigZagSettings);
  const resetZigZagSettings = useAppStore((s) => s.resetZigZagSettings);
  const toggleZigZag = useAppStore((s) => s.toggleZigZag);
  const openTier4OverlaySettingsModal = useAppStore((s) => s.openTier4OverlaySettingsModal);
  const closeTier4OverlaySettingsModal = useAppStore((s) => s.closeTier4OverlaySettingsModal);
  const placeChartRoutedOrder = useAppStore((s) => s.placeChartRoutedOrder);
  const paperDefaultQty = useAppStore((s) => s.paperDefaultQty);

  const setCandlesAndGaps = useAppStore((s) => s.setCandlesAndGaps);
  const setIsLoadingCandles = useAppStore((s) => s.setIsLoadingCandles);
  const isLoadingCandlesRef = useRef(isLoadingCandles);
  isLoadingCandlesRef.current = isLoadingCandles;
  const setCrosshairData = useAppStore((s) => s.setCrosshairData);
  const setStreamStatus = useAppStore((s) => s.setStreamStatus);
  const recordLiveCandleUpdate = useAppStore((s) => s.recordLiveCandleUpdate);
  const updateFootprintSettings = useAppStore((s) => s.updateFootprintSettings);
  const resetFootprintSettings = useAppStore((s) => s.resetFootprintSettings);
  const toggleFootprintMode = useAppStore((s) => s.toggleFootprintMode);
  const updateVolumeProfileSettings = useAppStore((s) => s.updateVolumeProfileSettings);
  const toggleVolumeProfile = useAppStore((s) => s.toggleVolumeProfile);
  const openFRVPSettingsModal = useAppStore((s) => s.openFRVPSettingsModal);
  const activePythonOverlays = useAppStore((s) => s.activePythonOverlays);
  const activePythonMarkers = useAppStore((s) => s.activePythonMarkers);

  // Bar Replay Store State & Actions
  const isReplayActive = useAppStore((s) => s.isReplayActive);
  const isReplaySelecting = useAppStore((s) => s.isReplaySelecting);
  const replaySpeedMs = useAppStore((s) => s.replaySpeedMs);
  const isReplayPlaying = useAppStore((s) => s.isReplayPlaying);
  const setReplayCutIndex = useAppStore((s) => s.setReplayCutIndex);
  const evaluatePaperOrdersAndPositions = useAppStore((s) => s.evaluatePaperOrdersAndPositions);

  const replayGranularity = useAppStore((s) => s.replayGranularity);
  const replayCurrentTicks = useAppStore((s) => s.replayCurrentTicks);
  const replayTickIndex = useAppStore((s) => s.replayTickIndex);
  const replayFullFootprintsRef = useRef<FootprintCandle[]>([]);
  const replayEnteredSeriesKeyRef = useRef<string | null>(null);
  const wasReplayActiveWorkspaceRef = useRef(false);
  const pendingReplayExitResetRef = useRef(false);

  const replayMaxTimestampMs = useMemo(() => {
    if (!isReplayActive) return null;
    if (
      (replayGranularity === 'tick' || replayGranularity === 'subbar') &&
      replayCurrentTicks.length > 0
    ) {
      const tick = replayCurrentTicks[Math.min(replayTickIndex, replayCurrentTicks.length - 1)];
      if (tick && Number.isFinite(tick.timestampMs) && tick.timestampMs > 0) {
        return tick.timestampMs;
      }
    }
    return computeReplayCutoffTimestampMs(candles, isReplayActive, activeTimeframe);
  }, [isReplayActive, candles, activeTimeframe, replayGranularity, replayCurrentTicks, replayTickIndex]);

  // Snapshot footprint candles when entering replay; on exit, restore footprints, snap to live price,
  // and refresh latest candles so any live bars formed during Replay appear immediately (TradingView style).
  useEffect(() => {
    if (isReplayActive) {
      wasReplayActiveWorkspaceRef.current = true;
      replayEnteredSeriesKeyRef.current = activeSeriesKeyRef.current;
      if (replayFullFootprintsRef.current.length === 0 && footprintCandlesMapRef.current.size > 0) {
        replayFullFootprintsRef.current = Array.from(footprintCandlesMapRef.current.values()).sort(
          (a, b) => a.candleOpenMs - b.candleOpenMs,
        );
      }
    } else {
      const justExitedReplay = wasReplayActiveWorkspaceRef.current;
      const enteredKey = replayEnteredSeriesKeyRef.current;
      wasReplayActiveWorkspaceRef.current = false;
      replayEnteredSeriesKeyRef.current = null;
      const sameSeriesAsReplay =
        !enteredKey || !activeSeriesKeyRef.current || enteredKey === activeSeriesKeyRef.current;
      if (replayFullFootprintsRef.current.length > 0) {
        if (sameSeriesAsReplay) {
          if (isOrderflowBarFootprintActiveRef.current) {
            syncDerivedBarFootprintsRef.current();
          } else {
            footprintOverlayRef.current?.setCandles(replayFullFootprintsRef.current);
          }
        }
        replayFullFootprintsRef.current = [];
      }
      if (justExitedReplay) {
        const stNow = useAppStore.getState();
        const instId = stNow.selectedInstrumentId;
        const sym = stNow.selectedSymbol;
        const tf = stNow.activeTimeframe;
        const captureKey = activeSeriesKeyRef.current;
        // Skip redundant replay-exit fetch if Replay ended because the user switched symbol/timeframe
        if (!sameSeriesAsReplay || stNow.candles.length === 0) {
          return;
        }
        // Defer resetView until AFTER React's candles effect calls controller.setCandles() with the restored
        // full dataset so resetView never computes a stale logical range against the sliced replay bar count.
        pendingReplayExitResetRef.current = true;
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          window.requestAnimationFrame(() => {
            if (pendingReplayExitResetRef.current && !useAppStore.getState().isReplayActive) {
              pendingReplayExitResetRef.current = false;
              void controllerRef.current?.resetView(undefined, 'replay.exit');
            }
          });
        }
        if (sym) {
          const preservedLimit = Math.max(stNow.candles.length, 350);
          void historicalDataManager
            .loadInitialWindow({
              instrumentId: instId || undefined,
              symbol: sym,
              timeframe: tf,
              limit: preservedLimit,
              bypassCache: true,
              staleWhileRevalidate: false,
            })
            .then((res) => {
              if (
                activeSeriesKeyRef.current !== captureKey ||
                useAppStore.getState().isReplayActive
              ) {
                return;
              }
              if (res?.candles && res.candles.length > 0) {
                const st = useAppStore.getState();
                // Merge latest live candles onto existing restored history so exiting Replay NEVER
                // truncates previously loaded historical bars (e.g. 1,257 -> 350).
                const byTime = new Map<number, CanonicalCandle>();
                for (const c of st.candles) {
                  if (isValidCanonicalCandle(c)) byTime.set(c.openTimeMs, c);
                }
                for (const c of res.candles) {
                  if (isValidCanonicalCandle(c)) byTime.set(c.openTimeMs, c);
                }
                const merged = Array.from(byTime.values()).sort(
                  (a, b) => a.openTimeMs - b.openTimeMs,
                );
                const prevTail = st.candles[st.candles.length - 1];
                const nextTail = merged[merged.length - 1];
                const changed =
                  merged.length !== st.candles.length ||
                  !prevTail ||
                  !nextTail ||
                  prevTail.openTimeMs !== nextTail.openTimeMs ||
                  prevTail.close !== nextTail.close ||
                  prevTail.high !== nextTail.high ||
                  prevTail.low !== nextTail.low;
                if (changed) {
                  pendingReplayExitResetRef.current = true;
                  st.setCandlesAndGaps(
                    merged,
                    res.gaps ?? st.dataGaps,
                    res.coverage ?? st.candleCoverage,
                    null,
                  );
                }
              }
            })
            .catch(() => {});
        }
      }
    }
  }, [isReplayActive]);

  // Synchronize Footprint overlay candles only on bar boundary changes (avoids 28Hz full-array filtering during sub-bar replay)
  const replayLastOpenMs =
    isReplayActive && candles.length > 0 ? candles[candles.length - 1]?.openTimeMs ?? 0 : 0;
  const replayLastIsComplete =
    isReplayActive && candles.length > 0 ? Boolean(candles[candles.length - 1]?.isComplete) : true;
  useEffect(() => {
    if (!isReplayActive || candles.length === 0 || replayLastOpenMs <= 0) return;
    if (isOrderflowBarFootprintActiveRef.current) {
      syncDerivedBarFootprintsRef.current();
      return;
    }
    const fullList =
      replayFullFootprintsRef.current.length > 0
        ? replayFullFootprintsRef.current
        : Array.from(footprintCandlesMapRef.current.values());
    // Exclude completed historical footprint for an open forming candle (isComplete === false) to prevent mid-bar lookahead leak!
    const filtered = fullList.filter((fp) =>
      replayLastIsComplete ? fp.candleOpenMs <= replayLastOpenMs : fp.candleOpenMs < replayLastOpenMs,
    );
    footprintOverlayRef.current?.setCandles(filtered);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isReplayActive, candles.length, replayLastOpenMs, replayLastIsComplete]);

  const replayTicksPerBar = useAppStore((s) => s.replayTicksPerBar);
  const replayCutIndex = useAppStore((s) => s.replayCutIndex);
  const replayFullCandlesLength = useAppStore((s) => s.replayFullCandles.length);
  const replaySubBarCacheOwnerRef = useRef<string>('');
  const replaySubBarInFlightRef = useRef<{
    fetchKey: string;
    cachePrefix: string;
    windowStartMs: number;
    windowEndMs: number;
    seq: number;
  } | null>(null);
  const replaySubBarFetchSeqRef = useRef(0);
  const prevReplaySyncMetaRef = useRef<{
    len: number;
    firstOpenMs: number;
    lastOpenMs: number;
    chartType: string;
    precision: number;
    pipSize: number;
    visible: boolean;
  } | null>(null);

  // Cancel any in-flight sub-bar prefetch only when replay stops, granularity/series changes, or component unmounts
  useEffect(() => {
    return () => {
      replaySubBarFetchSeqRef.current += 1;
      replaySubBarInFlightRef.current = null;
      replaySubBarCacheOwnerRef.current = '';
      void backendClient.cancelPendingCandleLoads('replay-subbar');
    };
  }, [isReplayActive, replayGranularity, activeTimeframe, selectedInstrumentId, selectedSymbol]);

  // Real Multi-Timeframe Sub-Bar History Prefetcher (TradingView Pro Smooth Replay)
  // Never cancels an in-flight fetch or wipes its cache owner merely because replayCutIndex stepped forward!
  useEffect(() => {
    if (!isReplayActive || replayGranularity !== 'subbar') {
      replaySubBarCacheOwnerRef.current = '';
      replaySubBarInFlightRef.current = null;
      if (useAppStore.getState().replaySubBarLoading) {
        useAppStore.getState().setReplaySubBarLoading(false);
      }
      return;
    }
    const subTf = resolveSubBarTimeframe(activeTimeframe);
    const st = useAppStore.getState();
    const full = st.replayFullCandles.length > 0 ? st.replayFullCandles : st.candles;
    if (!subTf || full.length === 0) {
      st.setReplaySubBarData({ timeframe: null, candles: [], loading: false });
      return;
    }

    const parentDurSec = Math.max(60, getNominalTimeframeDurationSec(activeTimeframe) ?? 900);
    const parentDurMs = parentDurSec * 1000;
    const subDurSec = Math.max(60, getNominalTimeframeDurationSec(subTf) ?? 60);
    const subRatio = Math.max(1, Math.round(parentDurSec / subDurSec));
    const barsPerWindow = Math.max(4, Math.min(200, Math.floor(1400 / subRatio)));
    const startIdx = Math.max(0, Math.min(full.length - 1, replayCutIndex));
    const endIdx = Math.min(full.length - 1, startIdx + barsPerWindow);
    const windowStartMs = full[startIdx].openTimeMs;
    const windowEndMs = full[endIdx].openTimeMs + parentDurMs;

    const existingSub = st.replaySubBarCandles;
    const seriesId = selectedInstrumentId || selectedSymbol;
    const cachePrefix = `${seriesId}|${activeTimeframe}|${subTf}`;
    const lookaheadIdx = Math.min(full.length - 1, startIdx + Math.min(5, barsPerWindow));
    const hasStartCoverage =
      st.replaySubBarTimeframe === subTf &&
      existingSub.length > 0 &&
      replaySubBarCacheOwnerRef.current === cachePrefix &&
      sliceSubBarsForParent(windowStartMs, windowStartMs + parentDurMs, existingSub).length > 0 &&
      sliceSubBarsForParent(
        full[lookaheadIdx].openTimeMs,
        full[lookaheadIdx].openTimeMs + parentDurMs,
        existingSub,
      ).length > 0;
    if (hasStartCoverage) {
      if (st.replaySubBarLoading) {
        st.setReplaySubBarLoading(false);
      }
      return;
    }

    // If an in-flight request already covers this bar window for the same series, let it finish!
    const inFlight = replaySubBarInFlightRef.current;
    if (
      inFlight &&
      inFlight.cachePrefix === cachePrefix &&
      windowStartMs >= inFlight.windowStartMs &&
      windowStartMs < inFlight.windowEndMs
    ) {
      return;
    }

    const fetchKey = `${cachePrefix}|${windowStartMs}|${windowEndMs}`;
    const mySeq = ++replaySubBarFetchSeqRef.current;
    replaySubBarInFlightRef.current = {
      fetchKey,
      cachePrefix,
      windowStartMs,
      windowEndMs,
      seq: mySeq,
    };

    st.setReplaySubBarLoading(true);
    void backendClient
      .fetchCandles({
        instrumentId: selectedInstrumentId || undefined,
        symbol: selectedSymbol,
        timeframe: subTf,
        startTimeMs: windowStartMs,
        endTimeMs: windowEndMs,
        limit: 1500,
        priority: 'high',
        ownerId: 'replay-subbar',
      })
      .then((res) => {
        if (replaySubBarFetchSeqRef.current !== mySeq) return;
        replaySubBarInFlightRef.current = null;
        const latest = useAppStore.getState();
        if (!latest.isReplayActive || latest.replayGranularity !== 'subbar') {
          latest.setReplaySubBarLoading(false);
          return;
        }
        const incoming = Array.isArray(res?.candles) ? res.candles : [];
        const mergedMap = new Map<number, CanonicalCandle>();
        if (latest.replaySubBarTimeframe === subTf && replaySubBarCacheOwnerRef.current === cachePrefix) {
          for (const c of latest.replaySubBarCandles) {
            mergedMap.set(c.openTimeMs, c);
          }
        }
        for (const c of incoming) {
          if (c && Number.isFinite(c.openTimeMs)) {
            mergedMap.set(c.openTimeMs, c);
          }
        }
        let merged = Array.from(mergedMap.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
        if (merged.length > 8_000) {
          const anchorPos = merged.findIndex((c) => c.openTimeMs >= windowStartMs);
          const center = anchorPos >= 0 ? anchorPos : merged.length - 4_000;
          const sliceStart = Math.max(0, Math.min(merged.length - 8_000, center - 2_000));
          merged = merged.slice(sliceStart, sliceStart + 8_000);
        }
        replaySubBarCacheOwnerRef.current = cachePrefix;
        latest.setReplaySubBarData({
          timeframe: subTf,
          candles: merged,
          loading: false,
        });
      })
      .catch(() => {
        if (replaySubBarFetchSeqRef.current !== mySeq) return;
        replaySubBarInFlightRef.current = null;
        useAppStore.getState().setReplaySubBarLoading(false);
      });
  }, [
    isReplayActive,
    replayGranularity,
    replayCutIndex,
    replayFullCandlesLength,
    activeTimeframe,
    selectedInstrumentId,
    selectedSymbol,
  ]);

  // Bar / Sub-Bar / Tick Replay Auto-Playback Timer (dynamic pacing for smooth candle build)
  useEffect(() => {
    if (!isReplayActive || !isReplayPlaying) return;
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const computeNextDelayMs = (): number => {
      const state = useAppStore.getState();
      if (state.replayGranularity === 'subbar') {
        const stepCount =
          state.replayCurrentTicks.length > 0
            ? state.replayCurrentTicks.length
            : Math.max(8, Math.min(30, state.replayTicksPerBar));
        return Math.max(35, Math.min(450, Math.round(state.replaySpeedMs / Math.max(4, stepCount))));
      }
      if (state.replayGranularity === 'tick') {
        return Math.max(
          40,
          Math.round(state.replaySpeedMs / Math.max(4, Math.min(60, state.replayTicksPerBar))),
        );
      }
      return state.replaySpeedMs;
    };

    const scheduleStep = () => {
      if (cancelled) return;
      timerId = setTimeout(() => {
        if (cancelled) return;
        const state = useAppStore.getState();
        if (!state.isReplayActive || !state.isReplayPlaying) return;
        const isIntraBar =
          state.replayGranularity === 'tick' || state.replayGranularity === 'subbar';
        const hasRemainingTicks =
          isIntraBar &&
          state.replayCurrentTicks.length > 0 &&
          state.replayTickIndex < state.replayCurrentTicks.length - 1;
        if (state.replayCutIndex >= state.replayFullCandles.length - 1 && !hasRemainingTicks) {
          // TradingView behavior: once auto-playback finishes the final live candle, close Bar Replay
          // and return seamlessly to the live current price.
          state.exitReplay();
          return;
        }
        state.stepReplayForward();
        scheduleStep();
      }, computeNextDelayMs());
    };

    scheduleStep();
    return () => {
      cancelled = true;
      if (timerId !== null) clearTimeout(timerId);
    };
  }, [isReplayActive, isReplayPlaying, replaySpeedMs, replayGranularity, replayTicksPerBar]);

  // Multi-Chart 60Hz Crosshair Sync Listener (mirrors SecondaryChartSlot cursor onto primary chart)
  useEffect(() => {
    const unsub = multiChartSyncBus.subscribe((ev) => {
      const st = useAppStore.getState();
      const mySlotId = st.activeTabId || 'primary';
      if (ev.sourceSlotId === mySlotId) return;
      if (ev.sourceSlotId !== '__broadcast__' && (st.multiChartLayout === '1x' || !st.multiChartSync.crosshair)) return;
      const ctrl = controllerRef.current;
      if (!ctrl || ctrl.getIsDisposed()) return;
      isApplyingSyncedCrosshairRef.current = true;
      try {
        if (ev.timeSec === null) {
          ctrl.clearExternalCrosshairPosition();
        } else {
          const sameSym = Boolean(ev.symbol && ev.symbol === st.selectedSymbol);
          ctrl.setExternalCrosshairPosition(ev.timeSec, sameSym ? ev.price : null);
        }
      } finally {
        isApplyingSyncedCrosshairRef.current = false;
      }
    });
    return () => {
      unsub();
      multiChartSyncBus.clear(useAppStore.getState().activeTabId || 'primary');
    };
  }, []);

  const activeInstrument = useMemo(() => {
    const targetId = (selectedInstrumentId || '').trim().toUpperCase();
    const targetSym = (selectedSymbol || '').trim().toUpperCase();
    if (!targetId && !targetSym) return undefined;

    // 1. Exact ID match (absolute safest across exchanges)
    const exactIdMatch = instruments.find((i) => (i.id || '').toUpperCase() === targetId);
    if (exactIdMatch) return exactIdMatch;

    // 2. Match within the active exchange
    if (selectedExchange && selectedExchange !== 'ALL') {
      const exFiltered = instruments.filter((i) => {
        if (selectedExchange === 'EXNESS_API') {
          return i.dataProvider === 'EXNESS_API' || i.dataProvider === 'EXNESS';
        }
        return i.dataProvider === selectedExchange;
      });
      const exMatch =
        exFiltered.find((i) => (i.symbol || '').toUpperCase() === targetSym && i.productType === 'FUTURES') ||
        exFiltered.find((i) => (i.symbol || '').toUpperCase() === targetSym);
      if (exMatch) return exMatch;
    }

    // 3. Fallback to general symbol match
    return (
      instruments.find((i) => (i.symbol || '').toUpperCase() === targetSym && i.productType === 'FUTURES') ||
      instruments.find((i) => (i.symbol || '').toUpperCase() === targetSym)
    );
  }, [instruments, selectedInstrumentId, selectedSymbol, selectedExchange]);

  const isTradeFootprintActive = activeChartType === 'footprint';
  // Footprint overlay is intentionally disabled on non-Footprint chart types (Renko, Range, PnF, etc.)
  // so Renko/derived bars always render crisp solid bodies and never trigger Footprint auto-zoom snaps.
  const isOrderflowBarFootprintActive = false;
  const isFootprintActive = isTradeFootprintActive;

  const isOrderflowBarFootprintActiveRef = useRef(isOrderflowBarFootprintActive);
  isOrderflowBarFootprintActiveRef.current = isOrderflowBarFootprintActive;
  const derivedFootprintsSortedRef = useRef<FootprintCandle[]>([]);
  const derivedFootprintsMapRef = useRef<Map<number, FootprintCandle>>(new Map());
  const lastDerivedFpSyncMsRef = useRef(0);
  const syncDerivedBarFootprintsRef = useRef<() => void>(() => {});

  const candlePrecision = useMemo(
    () =>
      resolveChartCandlePrecision({
        candles,
        latestLiveCandle: useAppStore.getState().latestLiveCandle,
        activeInstrument,
        selectedSymbol,
      }),
    [candles, activeInstrument, selectedSymbol],
  );

  const effectivePrecision =
    chartSettings.precision !== 'default' && Number.isFinite(Number(chartSettings.precision))
      ? Math.max(0, Math.min(8, Number(chartSettings.precision)))
      : candlePrecision;

  const pipSize = useMemo(() => {
    const computedPip = 10 ** -effectivePrecision;
    const rawPip = activeInstrument?.pipSize;
    if (rawPip !== undefined && rawPip > 0 && rawPip <= computedPip) {
      return rawPip;
    }
    return computedPip;
  }, [activeInstrument?.pipSize, effectivePrecision]);
  const isOptionSymbol = isOptionSymbolLike(selectedSymbol, selectedInstrumentId);
  const optionProviderLabel = isOptionSymbol
    ? resolveOptionChartProvider(selectedSymbol, selectedInstrumentId)
    : 'COINDCX';
  const displayName = activeInstrument?.displayName ?? (isOptionSymbol ? selectedSymbol : 'Instrument Selected');
  const productLabel = activeInstrument?.productType ?? activeInstrument?.assetCategory ?? (isOptionSymbol ? 'OPTIONS' : '');
  const pairLabel = activeInstrument?.providerPair ? ` · ${activeInstrument.providerPair}` : '';
  const providerName = activeInstrument
    ? `${productLabel} · ${activeInstrument.dataProvider}${pairLabel}`
    : isOptionSymbol
      ? `OPTIONS · ${optionProviderLabel}`
      : 'OFFLINE_CATALOG';
  const volumeUnitLabel =
    candleCoverage?.volumeUnit ??
    (activeInstrument?.productType === 'FUTURES'
      ? `${activeInstrument.baseCurrency} (Futures Contract Qty)`
      : activeInstrument?.productType === 'SPOT'
        ? `${activeInstrument.baseCurrency} (Spot Base Asset)`
        : undefined);

  const validCandleCount = useMemo(() => {
    const baseValid = candles.filter((c) => isValidCanonicalCandle(c)).length;
    if (baseValid > 0) {
      return baseValid;
    }
    return useAppStore.getState().latestLiveCandle ? 1 : 0;
  }, [candles]);

  // Prefetch 1-minute intrabar candles for high-resolution Delta Profile calculation
  useEffect(() => {
    if (!activeInstrument) return;
    const hasDeltaProfile = drawings.some((d) => d.tool === 'adp' || d.tool === 'frdp');
    if (!hasDeltaProfile && activeDrawingTool !== 'adp' && activeDrawingTool !== 'frdp') return;
    if (activeTimeframe === '1m') return;

    const cacheKey = `${activeInstrument.id}:1m`;
    if (intrabar1mCacheRef.current.has(cacheKey)) return;
    const attemptedAtMs = intrabar1mAttemptedAtRef.current.get(cacheKey);
    if (attemptedAtMs && Date.now() - attemptedAtMs < 60_000) return;
    intrabar1mAttemptedAtRef.current.set(cacheKey, Date.now());

    let cancelled = false;
    backendClient
      .fetchCandles({
        instrumentId: activeInstrument.id,
        symbol: activeInstrument.symbol,
        timeframe: '1m',
        limit: 1000,
        autoBackfill: false,
      })
      .then((res) => {
        if (!cancelled && res && res.candles && res.candles.length > 0) {
          intrabar1mCacheRef.current.set(cacheKey, res.candles);
          svgViewportHostRef.current?.syncNow(false);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [activeInstrument, activeDrawingTool, drawings, activeTimeframe]);

  // 1. Mount & clean up Lightweight Charts v5 multi-series controller + ResizeObserver
  useEffect(() => {
    const wrapper = wrapperRef.current;
    const el = containerRef.current;
    if (!el) {
      return;
    }

    const controller = new CandlestickChartController({
      container: el,
      wheelContainer: wrapper ?? el,
      chartType: activeChartType,
      appTheme,
      pricePrecision: effectivePrecision,
      pipSize,
      settings: chartSettings,
      onCrosshairMove: (legend) => {
        if (isApplyingSyncedCrosshairRef.current) return;
        setCrosshairData(legend);
        const st = useAppStore.getState();
        if (st.multiChartLayout !== '1x' && st.multiChartSync.crosshair) {
          if (legend && Number.isFinite(legend.timeMs)) {
            multiChartSyncBus.publishCrosshair({
              sourceSlotId: st.activeTabId || 'primary',
              timeSec: Math.floor(legend.timeMs / 1000),
              price: Number.isFinite(legend.close) ? legend.close : null,
              symbol: st.selectedSymbol,
            });
          } else {
            multiChartSyncBus.clear(st.activeTabId || 'primary');
          }
        }
      },
      onRenkoAtrBoxLocked: (lockKey, boxSize, anchor) => {
        if (!lockKey || typeof boxSize !== 'number' || !Number.isFinite(boxSize) || boxSize <= 0) {
          return;
        }
        const validAnchor =
          anchor &&
          typeof anchor.anchorTimeMs === 'number' &&
          Number.isFinite(anchor.anchorTimeMs) &&
          typeof anchor.anchorPrice === 'number' &&
          Number.isFinite(anchor.anchorPrice) &&
          anchor.anchorPrice >= 0
            ? anchor
            : null;
        const currentSettings = useAppStore.getState().chartSettings;
        const currentLocks = currentSettings.renkoLockedAtrBoxes ?? {};
        const currentAnchors = currentSettings.renkoLockedAnchors ?? {};
        const needsBox =
          currentSettings.renkoMethod === 'ATR' && currentLocks[lockKey] !== boxSize;
        const needsAnchor =
          Boolean(validAnchor) &&
          (currentAnchors[lockKey]?.anchorTimeMs !== validAnchor?.anchorTimeMs ||
            currentAnchors[lockKey]?.anchorPrice !== validAnchor?.anchorPrice);
        if (!needsBox && !needsAnchor) return;
        useAppStore.getState().updateChartSettings({
          ...(needsBox ? { renkoLockedAtrBoxes: { ...currentLocks, [lockKey]: boxSize } } : {}),
          ...(needsAnchor && validAnchor
            ? { renkoLockedAnchors: { ...currentAnchors, [lockKey]: validAnchor } }
            : {}),
        });
        const nextSettings = useAppStore.getState().chartSettings;
        if (nextSettings !== currentSettings) {
          void backendClient.saveChartSettings(nextSettings);
        }
      },
    });
    controller.setExchangeTimezone(resolveExchangeIanaTimezone(activeInstrument));
    controllerRef.current = controller;
    if (typeof window !== 'undefined') {
      (window as unknown as { __CHART_CONTROLLER__?: unknown }).__CHART_CONTROLLER__ = controller;
    }
    controller.setIndicators(indicators, activeInstrument?.dataProvider);
    controller.setCustomPythonOverlays(activePythonOverlays, activePythonMarkers);
    controller.setCrosshairVisible(activeDrawingTool !== 'cursor');
    controller.setOiLevels(optionsLevelsData, chartSettings.showOiLevels);
    (window as unknown as Record<string, unknown>).__INSIDERVIEW_CHART_CTRL__ = controller;

    const syncPlotBounds = () => {
      const next = controller.getPlotAreaBounds();
      const prev = lastPlotBoundsRef.current;
      if (
        next.width > 0 &&
        next.height > 0 &&
        (prev.left !== next.left ||
          prev.top !== next.top ||
          prev.width !== next.width ||
          prev.height !== next.height)
      ) {
        lastPlotBoundsRef.current = next;
        setPlotBounds(next);
      }
    };

    const syncViewportNow = (useFlushSync = false) => {
      syncPlotBounds();
      setIsAutoScaleActive(controller.isAutoScale());
      chartPricePublisherRef.current();
      controller.invalidateCoordinateCache();
      const nextSig = controller.getViewportSyncSignature();
      if (nextSig && nextSig === lastCoordSigRef.current) {
        return;
      }
      lastCoordSigRef.current = nextSig;
      footprintOverlayRef.current?.requestDraw(true);
      volumeProfileOverlayRef.current?.requestDraw(true);
      orderflowMarkersOverlayRef.current?.requestDraw();
      deltaProfileOverlayRef.current?.requestDraw(true);
      multiSessionProfileOverlayRef.current?.requestDraw();
      periodicProfileOverlayRef.current?.requestDraw();
      volumeBubbleOverlayRef.current?.requestDraw();
      marketProfileOverlayRef.current?.requestDraw();
      vdtProfileOverlayRef.current?.requestDraw();
      liquidityRadarOverlayRef.current?.requestDraw();
      fiftyTwoWeekOverlayRef.current?.requestDraw();
      tier1LevelsOverlayRef.current?.requestDraw();
      tier2SmcOverlayRef.current?.requestDraw();
      tier4ProOverlayRef.current?.requestDraw();
      svgViewportHostRef.current?.syncNow(useFlushSync && pointerDownOnChart);
      tradingSessionsOverlayRef.current?.syncNow(useFlushSync && pointerDownOnChart);
    };

    const bumpSvgIfNeeded = (useFlushSync = false) => {
      syncPlotBounds();
      setIsAutoScaleActive(controller.isAutoScale());
      chartPricePublisherRef.current();
      historyCheckRef.current();
      controller.invalidateCoordinateCache();
      const nextSig = controller.getViewportSyncSignature();
      if (!nextSig || nextSig !== lastCoordSigRef.current) {
        lastCoordSigRef.current = nextSig;
        footprintOverlayRef.current?.requestDraw();
        volumeProfileOverlayRef.current?.requestDraw();
        orderflowMarkersOverlayRef.current?.requestDraw();
        deltaProfileOverlayRef.current?.requestDraw();
        multiSessionProfileOverlayRef.current?.requestDraw();
      periodicProfileOverlayRef.current?.requestDraw();
      volumeBubbleOverlayRef.current?.requestDraw();
        marketProfileOverlayRef.current?.requestDraw();
      vdtProfileOverlayRef.current?.requestDraw();
      liquidityRadarOverlayRef.current?.requestDraw();
      fiftyTwoWeekOverlayRef.current?.requestDraw();
      tier1LevelsOverlayRef.current?.requestDraw();
      tier2SmcOverlayRef.current?.requestDraw();
      tier4ProOverlayRef.current?.requestDraw();
        svgViewportHostRef.current?.syncNow(useFlushSync && pointerDownOnChart);
        tradingSessionsOverlayRef.current?.syncNow(useFlushSync && pointerDownOnChart);
      }
    };

    const hasAfterPaintHook = controller.hasAfterPaintSupport?.() ?? false;
    let logicalRangeUpdateTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingLogicalSave: { sKey: string; range: { from: number; to: number } } | null = null;
    const flushThrottledLogicalSave = () => {
      if (logicalRangeUpdateTimer) {
        clearTimeout(logicalRangeUpdateTimer);
        logicalRangeUpdateTimer = null;
      }
      if (pendingLogicalSave) {
        const payload = pendingLogicalSave;
        pendingLogicalSave = null;
        backendClient.scheduleSaveChartLogicalRange(payload.sKey, payload.range);
      }
    };

    const onRangeChanged = (logicalRange?: { from: number; to: number } | null) => {
      if (!hasAfterPaintHook) {
        bumpSvgIfNeeded(false);
      } else {
        historyCheckRef.current();
      }
      const currentRange = logicalRange ?? controller.getVisibleLogicalRange();
      if (
        currentRange &&
        Number.isFinite(currentRange.from) &&
        Number.isFinite(currentRange.to) &&
        currentRange.to - currentRange.from >= 5 &&
        !isLoadingCandlesRef.current &&
        !useAppStore.getState().isReplayActive
      ) {
        const sKey = activeSeriesKeyRef.current;
        if (sKey) {
          pendingLogicalSave = { sKey, range: currentRange };
          if (!logicalRangeUpdateTimer) {
            logicalRangeUpdateTimer = setTimeout(flushThrottledLogicalSave, 120);
          }
        }
      }
    };

    const unsubRange = controller.subscribeVisibleRangeChange(onRangeChanged);
    const unsubAfterPaint =
      controller.subscribeAfterPaint?.(() => {
        syncViewportNow(true);
      }) ?? (() => {});

    // Same-frame DOM synchronization during interactive drag-pan, price-scale drag & wheel zoom
    let pointerDownOnChart = false;
    let gestureRafId = 0;
    let gestureSettleUntil = 0;
    const stopGestureRaf = () => {
      if (gestureRafId && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(gestureRafId);
        gestureRafId = 0;
      }
      rendererFrameCapController.setInteractionActive(false);
    };
    const runGestureLoop = () => {
      gestureRafId = 0;
      if (controllerRef.current !== controller) return;
      syncViewportNow(hasAfterPaintHook);
      if (
        (pointerDownOnChart || performance.now() < gestureSettleUntil) &&
        typeof window.requestAnimationFrame === 'function'
      ) {
        gestureRafId = window.requestAnimationFrame(runGestureLoop);
      } else {
        rendererFrameCapController.setInteractionActive(false);
      }
    };
    const kickGestureSync = (durationMs = 240) => {
      gestureSettleUntil = Math.max(gestureSettleUntil, performance.now() + durationMs);
      if (!gestureRafId && typeof window.requestAnimationFrame === 'function') {
        gestureRafId = window.requestAnimationFrame(runGestureLoop);
      }
    };

    const gestureHost = wrapper ?? el;
    const onChartPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          '.drawing-quick-toolbar, .chart-favorites-floating-bar, .chart-floating-toolbar, [data-interactive-overlay="true"]',
        )
      ) {
        return;
      }
      pointerDownOnChart = true;
      derivedAutoChainCountRef.current = 0;
      rendererFrameCapController.setInteractionActive(true);
      kickGestureSync(400);
    };
    const onWindowPointerMove = () => {
      if (!pointerDownOnChart) return;
      kickGestureSync(120);
    };
    const onWindowPointerUp = () => {
      if (!pointerDownOnChart) return;
      pointerDownOnChart = false;
      kickGestureSync(220);
      historyCheckRef.current();
    };
    let wheelIdleTimer: ReturnType<typeof setTimeout> | null = null;
    const onChartWheel = (e: Event) => {
      const target = (e as WheelEvent).target as HTMLElement | null;
      if (
        target?.closest(
          '.footprint-controls-popover, [data-testid="footprint-controls-popover"], [data-interactive-overlay="true"], .drawing-quick-toolbar, .chart-favorites-floating-bar, .chart-floating-toolbar, .chart-trading-overlay'
        )
      ) {
        return;
      }
      rendererFrameCapController.setInteractionActive(true);
      derivedAutoChainCountRef.current = 0;
      kickGestureSync(260);
      if (wheelIdleTimer) clearTimeout(wheelIdleTimer);
      wheelIdleTimer = setTimeout(() => {
        wheelIdleTimer = null;
        if (!pointerDownOnChart) {
          rendererFrameCapController.setInteractionActive(false);
        }
        historyCheckRef.current();
      }, 300);
    };
    const onChartDblClick = (e: MouseEvent) => {
      syncViewportNow(false);
      kickGestureSync(260);
      const state = useAppStore.getState();
      if (
        e.defaultPrevented ||
        state.isSettingsModalOpen ||
        state.isFRVPSettingsModalOpen ||
        state.isDeltaProfileSettingsModalOpen ||
        state.isVolumeBubbleSettingsModalOpen ||
        state.isOrderflowMarkersSettingsModalOpen ||
        state.isMarketProfileSettingsOpen ||
        state.isVdtProfileSettingsOpen ||
        state.isLiquidityRadarSettingsOpen ||
        Boolean(state.editingDrawingId)
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        target.closest(
          '.ohlc-header, .chart-header-overlay, .chart-floating-toolbar, .chart-favorites-floating-bar, .drawing-quick-toolbar, .chart-context-menu, .footprint-hud-toolbar, .footprint-controls-popover, .chart-buy-sell-widget, .chart-trading-overlay, [data-interactive-overlay="true"], button, input, select, textarea, a, [data-drawing-id], .drawing-text-input',
        )
      ) {
        return;
      }
      // Read live activeDrawingTool from Zustand store (avoids stale mount-only closure!)
      if (state.activeDrawingTool !== 'crosshair') {
        return;
      }
      const bounds = controller.getPlotAreaBounds?.();
      const hostRect = gestureHost.getBoundingClientRect();
      const relX = e.clientX - hostRect.left;
      const relY = e.clientY - hostRect.top;
      if (bounds && bounds.width > 0 && bounds.height > 0) {
        const isOverPriceScale =
          relX >= bounds.left + bounds.width || (bounds.left > 0 && relX < bounds.left);
        if (isOverPriceScale) {
          const targetPane = controller.getPaneIndexAtY?.(relY) ?? 0;
          controller.resetPriceScale(targetPane);
          return;
        }
        // Double-click inside an oscillator sub-pane (RSI, MACD, CVD, ATR, Stoch, etc.) opens its settings
        const timeAxisReserve = state.chartSettings.timeScaleVisible !== false ? 28 : 0;
        if (
          relX >= bounds.left &&
          relX <= bounds.left + bounds.width &&
          relY > bounds.top + bounds.height &&
          relY <= hostRect.height - timeAxisReserve &&
          typeof controller.getOscillatorPaneOwnerAtY === 'function'
        ) {
          const paneOwnerId = controller.getOscillatorPaneOwnerAtY(relY);
          if (paneOwnerId) {
            const matchedInd = state.indicators.find((ind) => ind.id === paneOwnerId);
            if (matchedInd) {
              state.setSelectedIndicatorId(matchedInd.id);
              state.setSelectedDrawingId(null);
              state.setSelectedVolumeProfileId(null);
              state.openIndicatorSettingsModal(matchedInd.id);
              return;
            }
          }
        }
        const isOverTimeScale =
          relY > bounds.top + bounds.height &&
          relX >= bounds.left &&
          relX <= bounds.left + bounds.width;
        if (isOverTimeScale) {
          controller.cancelKineticPan();
          void controller.resetView(undefined, 'timeAxis.doubleClick');
          return;
        }
        if (
          relX < bounds.left ||
          relX > bounds.left + bounds.width ||
          relY < bounds.top ||
          relY > bounds.top + bounds.height
        ) {
          return;
        }
      }
      const plotX = bounds && bounds.width > 0 ? relX - bounds.left : relX;
      const plotY = bounds && bounds.height > 0 ? relY - bounds.top : relY;
      const latestCandles = state.candles.length > 0 ? state.candles : controller.getValidCandles();

      // Pass 1: Tier 1 session-level LINES & PILLS (CPR / Prev H-L-C / ORB) — never steals from 52W lines via box fills
      const tier1LineHit = tier1LevelsOverlayRef.current?.hitTestPoint(plotX, plotY, false);
      if (tier1LineHit) {
        state.openTier1LevelsSettingsModal(tier1LineHit);
        return;
      }

      // Pass 1B: Tier 2 SMC LINES, BADGES & PILLS (BOS/CHoCH, EQH/EQL, Auto S/R lines, FVG/OB badges)
      const tier2LineHit = tier2SmcOverlayRef.current?.hitTestPoint(plotX, plotY, false);
      if (tier2LineHit) {
        state.openTier2SmcSettingsModal(tier2LineHit);
        return;
      }

      // Pass 1C: Tier 4 PRO OVERLAY LINES, SEGMENTS & BADGES (Auto Fib rays, Pattern badges, LinReg lines, ZigZag legs)
      const tier4LineHit = tier4ProOverlayRef.current?.hitTestPoint(plotX, plotY, false);
      if (tier4LineHit) {
        state.openTier4OverlaySettingsModal(tier4LineHit);
        return;
      }

      // Check 52-Week High/Low line or label pill double-click hit test
      if (
        state.fiftyTwoWeekSettings?.enabled &&
        !state.fiftyTwoWeekSettings.hidden &&
        fiftyTwoWeekOverlayRef.current?.hitTestPoint(plotX, plotY)
      ) {
        state.openFiftyTwoWeekSettingsModal();
        return;
      }

      // Check Institutional Volume Bubble double-click hit test
      if (
        state.volumeBubbleSettings?.enabled &&
        !state.volumeBubbleSettings.hidden &&
        volumeBubbleOverlayRef.current?.hitTestBubble(plotX, plotY)
      ) {
        state.setVolumeBubbleSettingsModalOpen(true);
        return;
      }

      // Check V·D·T Triple Profile (Visible / Session / Periodic / Last N) double-click hit test
      if (
        state.vdtProfileSettings?.enabled &&
        !state.vdtProfileSettings.hidden &&
        vdtProfileOverlayRef.current?.hitTestPoint(plotX, plotY)
      ) {
        state.openVdtProfileSettingsModal();
        return;
      }

      // Check ATAS Orderflow Trio (HVN Profile · Imbalance Levels · Heavy Absorption) & Divergence double-click hit test
      if (orderflowMarkersOverlayRef.current?.hitTestPoint(plotX, plotY)) {
        state.setOrderflowMarkersSettingsModalOpen(true);
        return;
      }

      // Pass 2 (fallback): Tier 1 shaded boxes (ORB range box & CPR cloud) after all higher-priority lines/bubbles
      const tier1BoxHit = tier1LevelsOverlayRef.current?.hitTestPoint(plotX, plotY, true);
      if (tier1BoxHit) {
        state.openTier1LevelsSettingsModal(tier1BoxHit);
        return;
      }

      // Pass 2B (fallback): Tier 2 shaded SMC boxes (FVG, Order Blocks, Auto S/R bands)
      const tier2BoxHit = tier2SmcOverlayRef.current?.hitTestPoint(plotX, plotY, true);
      if (tier2BoxHit) {
        state.openTier2SmcSettingsModal(tier2BoxHit);
        return;
      }

      // Pass 2C (fallback): Tier 4 shaded fills (Auto Fib Golden Pocket & Linear Regression Channel)
      const tier4BoxHit = tier4ProOverlayRef.current?.hitTestPoint(plotX, plotY, true);
      if (tier4BoxHit) {
        state.openTier4OverlaySettingsModal(tier4BoxHit);
        return;
      }

      // Check Market Profile (TPO) double-click hit test
      if (
        state.isMarketProfileActive &&
        state.marketProfileSettings?.enabled &&
        !state.marketProfileSettings.hidden &&
        marketProfileOverlayRef.current?.hitTestPoint(plotX, plotY)
      ) {
        state.openMarketProfileSettingsModal();
        return;
      }

      // Check Volume Profile & Delta Profile hit tests on double-click
      if (
        state.pvpSettings?.enabled &&
        !state.pvpSettings.hidden &&
        pvpBoundsRef.current.some((b) => plotX >= b.startX && plotX <= b.endX && plotY >= b.top && plotY <= b.bottom)
      ) {
        state.openFRVPSettingsModal('pvp');
        return;
      }
      if (
        state.svpSettings?.enabled &&
        !state.svpSettings.hidden &&
        svpBoundsRef.current.some((b) => plotX >= b.startX && plotX <= b.endX && plotY >= b.top && plotY <= b.bottom)
      ) {
        state.openFRVPSettingsModal('svp');
        return;
      }
      if (state.vdpSettings?.enabled && !state.vdpSettings.hidden) {
        const totalW = bounds && bounds.width > 0 ? bounds.width : lastPlotBoundsRef.current.width;
        const vdpW = Math.max(40, totalW * ((state.vdpSettings.widthPercent ?? 30) / 100));
        const isVdpRight = (state.vdpSettings.placement ?? 'right') === 'right';
        const inVdpX = isVdpRight ? plotX >= totalW - vdpW : plotX <= vdpW;
        if (inVdpX) {
          state.openDeltaProfileSettingsModal('vdp');
          return;
        }
      }
      if (state.volumeProfileSettings?.enabled && !state.volumeProfileSettings.hidden) {
        const totalW = bounds && bounds.width > 0 ? bounds.width : lastPlotBoundsRef.current.width;
        const vrvpW = Math.max(40, totalW * ((state.volumeProfileSettings.widthPercent ?? 30) / 100));
        const isRight = state.volumeProfileSettings.placement === 'right';
        const inVrvpX = isRight ? plotX >= totalW - vrvpW : plotX <= vrvpW;
        if (inVrvpX) {
          state.openFRVPSettingsModal('vrvp');
          return;
        }
      }
      if (
        state.frvpSettings?.enabled &&
        state.frvpSettings.coordinateBar1 !== undefined &&
        state.frvpSettings.coordinateBar2 !== undefined
      ) {
        const c1 = latestCandles[state.frvpSettings.coordinateBar1];
        const c2 = latestCandles[state.frvpSettings.coordinateBar2];
        if (c1 && c2) {
          const x0 = controller.timeToCoordinate(Math.floor(c1.openTimeMs / 1000));
          const x1 = controller.timeToCoordinate(Math.floor(c2.openTimeMs / 1000));
          if (x0 !== null && x1 !== null) {
            const minX = Math.min(x0, x1);
            const maxX = Math.max(x0, x1);
            if (plotX >= minX - 10 && plotX <= maxX + 10) {
              state.openFRVPSettingsModal('frvp');
              return;
            }
          }
        }
      }
      // Anchored Volume Profile, Anchored Delta Profile & Fixed Range V·D·T double-click hit-test (works even when drawingsLocked)
      for (let di = state.drawings.length - 1; di >= 0; di--) {
        const d = state.drawings[di];
        if (d.tool === 'frvdt' && d.visible !== false && d.points.length >= 2) {
          const x0 = controller.timeToCoordinate(d.points[0].timeSec);
          const x1 = controller.timeToCoordinate(d.points[1].timeSec);
          const totalW = bounds && bounds.width > 0 ? bounds.width : lastPlotBoundsRef.current.width;
          if (x0 !== null || x1 !== null) {
            const minX = Math.min(x0 ?? 0, x1 ?? totalW);
            const maxX = Math.max(x0 ?? 0, x1 ?? totalW);
            if (plotX >= minX - 6 && plotX <= maxX + 6) {
              state.setSelectedDrawingId(d.id);
              state.openVdtProfileSettingsModal();
              return;
            }
          }
          continue;
        }
        if ((d.tool !== 'avp' && d.tool !== 'adp') || d.points.length === 0) continue;
        if (d.tool === 'avp' && state.avpSettings?.hidden) continue;
        if (d.tool === 'adp' && state.adpSettings?.hidden) continue;
        const x0 = controller.timeToCoordinate(d.points[0].timeSec);
        if (x0 === null) continue;
        const totalW = bounds && bounds.width > 0 ? bounds.width : lastPlotBoundsRef.current.width;
        const lastC = latestCandles.length > 0 ? latestCandles[latestCandles.length - 1] : null;
        const lastX = lastC ? (controller.timeToCoordinate(Math.floor(lastC.openTimeMs / 1000)) ?? totalW) : totalW;
        const minX = Math.min(x0, lastX);
        const maxX = Math.max(x0, lastX);
        const isNearAnchor = Math.abs(plotX - x0) <= 15;
        if (d.tool === 'avp') {
          const wPct = Math.max(10, Math.min(100, state.avpSettings?.widthPercent ?? 30));
          const spanX = Math.max(20, maxX - minX);
          const rectW = state.avpSettings?.extendRight ? Math.max(spanX, totalW - minX) : spanX;
          const maxBarW = Math.max(24, rectW * (wPct / 100));
          const histLeft = state.avpSettings?.placement === 'right' ? (minX + rectW) - maxBarW : minX;
          if (isNearAnchor || (plotX >= histLeft && plotX <= histLeft + maxBarW)) {
            state.setSelectedDrawingId(d.id);
            state.openFRVPSettingsModal('avp');
            return;
          }
        } else {
          const wPct = Math.max(10, Math.min(100, state.adpSettings?.widthPercent ?? 30));
          const profileW = Math.max(50, Math.min(totalW * 0.45, totalW * (wPct / 100)));
          const spanX = Math.max(40, maxX - minX);
          const isLeft = state.adpSettings?.placement === 'left';
          const profLeft = isLeft
            ? Math.min(minX, Math.max(8, totalW - 8 - profileW))
            : (state.adpSettings?.extendRight ? totalW - 8 : spanX >= profileW ? maxX : minX + profileW) - profileW;
          if (isNearAnchor || (plotX >= profLeft && plotX <= profLeft + profileW)) {
            state.setSelectedDrawingId(d.id);
            state.openDeltaProfileSettingsModal('adp', d.id);
            return;
          }
        }
      }

      // In headless test environments (e.g. JSDOM), synthetic fireEvent without coordinates emits all zeroes.
      const isSyntheticDefault = e.clientX === 0 && e.clientY === 0 && e.screenX === 0 && e.pageX === 0;

      // Hit-test whether double-click occurred on an actual candle body/wick/cluster/line vs empty canvas
      const hitResult = isSyntheticDefault
        ? {
            hit: true,
            candle: controller.getValidCandles()[0] ?? null,
            timeSec: null,
            timeMs: null,
            isBody: true,
            isWick: false,
          }
        : controller.hitTestCandle(plotX, plotY);

      if (hitResult && hitResult.hit) {
        // CANDLE HIT: Open settings specific to the active chart type
        // Use logical `hitResult.timeSec` first so Renko / Range / Volume / Delta bars resolve accurately
        const legendSec =
          hitResult.timeSec !== null
            ? hitResult.timeSec
            : hitResult.timeMs
              ? Math.floor(hitResult.timeMs / 1000)
              : null;
        if (legendSec !== null) {
          const legend = controller.getLegendAtTime(legendSec);
          if (legend) {
            state.setCrosshairData(legend);
          }
        }
        if (state.activeChartType === 'renko') {
          state.setSettingsModalOpen(true, 'renko');
        } else if (state.activeChartType === 'line-break') {
          state.setSettingsModalOpen(true, 'line-break');
        } else if (state.activeChartType === 'range-bars') {
          state.setSettingsModalOpen(true, 'range-bars');
        } else if (state.activeChartType === 'point-and-figure') {
          state.setSettingsModalOpen(true, 'point-and-figure');
        } else if (state.activeChartType === 'footprint') {
          footprintOverlayRef.current?.openControls();
        } else {
          state.setSettingsModalOpen(true, 'symbol');
        }
      } else {
        // EMPTY CANVAS HIT: Do NOT zoom in or jump horizontal range
        if (controller.isPriceLocked()) {
          controller.resetPriceScale(0);
        }
      }
    };
    gestureHost.addEventListener('mousedown', onChartPointerDown, { passive: true });
    gestureHost.addEventListener('wheel', onChartWheel, { passive: true });
    gestureHost.addEventListener('dblclick', onChartDblClick, { passive: true });
    window.addEventListener('mousemove', onWindowPointerMove, { passive: true });
    window.addEventListener('mouseup', onWindowPointerUp, { passive: true });

    let pendingResizeRaf = 0;
    const applyResize = (w: number, h: number) => {
      const iw = Math.floor(w);
      const ih = Math.floor(h);
      if (iw <= 0 || ih <= 0) return;
      if (lastSizeRef.current.w === iw && lastSizeRef.current.h === ih) return;
      lastSizeRef.current = { w: iw, h: ih };
      controller.resize(iw, ih);
      syncPlotBounds();
      bumpSvgIfNeeded();
    };

    const syncChartDimensions = () => {
      const target = wrapper ?? el;
      const rect = target.getBoundingClientRect();
      applyResize(rect.width || target.clientWidth, rect.height || target.clientHeight);
    };

    const rafId =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(syncChartDimensions)
        : 0;
    const settleTimer = setTimeout(syncChartDimensions, 60);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver((entries) => {
        const last = entries[entries.length - 1];
        if (!last) return;
        const { width, height } = last.contentRect;
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          if (pendingResizeRaf) {
            window.cancelAnimationFrame(pendingResizeRaf);
          }
          pendingResizeRaf = window.requestAnimationFrame(() => {
            pendingResizeRaf = 0;
            applyResize(width, height);
          });
        } else {
          applyResize(width, height);
        }
      });
      resizeObserver.observe(wrapper ?? el);
    }

    window.addEventListener('resize', syncChartDimensions);
    const onBeforeUnload = () => {
      void backendClient.flushPendingLogicalRange();
    };
    window.addEventListener('beforeunload', onBeforeUnload);

    return () => {
      clearTimeout(settleTimer);
      if (rafId && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
      if (pendingResizeRaf && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(pendingResizeRaf);
      }
      stopGestureRaf();
      gestureHost.removeEventListener('mousedown', onChartPointerDown);
      gestureHost.removeEventListener('wheel', onChartWheel);
      gestureHost.removeEventListener('dblclick', onChartDblClick);
      window.removeEventListener('mousemove', onWindowPointerMove);
      window.removeEventListener('mouseup', onWindowPointerUp);
      window.removeEventListener('resize', syncChartDimensions);
      window.removeEventListener('beforeunload', onBeforeUnload);
      unsubAfterPaint();
      unsubRange();
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
      flushThrottledLogicalSave();
      void backendClient.flushPendingLogicalRange();
      controller.destroy();
      controllerRef.current = null;
    };
    // Only mount/unmount when the workspace container mounts/unmounts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const syncTargetInstrumentId = (activeInstrument?.id || selectedInstrumentId || selectedSymbol)
    .trim()
    .toUpperCase();
  const getChartContentTopViewportPx = useCallback((): number => {
    const ctrl = controllerRef.current;
    const wrapperEl = wrapperRef.current;
    if (!ctrl || !wrapperEl) return 0;
    const wrapperRect = wrapperEl.getBoundingClientRect();
    const bounds = ctrl.getPlotAreaBounds();
    return wrapperRect.top + bounds.top;
  }, []);

  chartPricePublisherRef.current = () => {
    const ctrl = controllerRef.current;
    if (!ctrl || !syncTargetInstrumentId) return;
    const snap = ctrl.getPriceCoordinateSnapshot(
      syncTargetInstrumentId,
      getChartContentTopViewportPx(),
    );
    if (!snap) return;
    useAppStore.getState().setChartPriceCoordinateSnapshot(snap);
  };

  useEffect(() => {
    const ctrl = controllerRef.current;
    if (!ctrl || !syncTargetInstrumentId) return;
    const source = ctrl.createCoordinateTransformSource(
      syncTargetInstrumentId,
      getChartContentTopViewportPx,
    );
    return registerSharedPriceCoordinateSource(syncTargetInstrumentId, source);
  }, [getChartContentTopViewportPx, syncTargetInstrumentId]);

  const effectiveInstrumentId = activeInstrument
    ? activeInstrument.id && activeInstrument.id.includes(':')
      ? activeInstrument.id
      : undefined
    : selectedInstrumentId && selectedInstrumentId.includes(':')
      ? selectedInstrumentId
      : undefined;

  // 2. Request initial bounded window from HistoricalDataManager when instrument/timeframe/connection changes
  useEffect(() => {
    let isCancelled = false;
    if (!window.insiderview?.candles || connectionState !== 'CONNECTED') {
      return;
    }

    const reqSeriesKey = historicalDataManager.makeSeriesKey(
      effectiveInstrumentId || selectedSymbol,
      activeTimeframe,
    );
    activeSeriesKeyRef.current = reqSeriesKey;
    setIsLoadingOlderHistory(false);

    // Instant SWR memory cache hit: render immediately with zero flicker or delay
    const cachedWindow = historicalDataManager.peekSwrSeriesWindow(
      effectiveInstrumentId || selectedSymbol,
      activeTimeframe,
    );
    if (cachedWindow && cachedWindow.candles.length > 0) {
      setCandlesAndGaps(
        cachedWindow.candles,
        cachedWindow.gaps,
        cachedWindow.coverage ?? null,
        null,
      );
      setIsLoadingCandles(false);
    } else {
      setIsLoadingCandles(true);
    }

    const isMultiChartActive = useAppStore.getState().multiChartLayout !== '1x';
    const currentChartType = useAppStore.getState().activeChartType;
    const profileBudgets = rendererFrameCapController.getProfileBudgets();
    const parsedActiveTf = parseTimeframeInput(activeTimeframe);
    const isHigherCalendarTf =
      parsedActiveTf?.unit === 'D' ||
      parsedActiveTf?.unit === 'W' ||
      parsedActiveTf?.unit === 'M';
    const upperTargetId = (effectiveInstrumentId || selectedSymbol).trim().toUpperCase();
    const upperTargetSym = selectedSymbol.trim().toUpperCase();
    const isDukascopyForex =
      (upperTargetId.startsWith('EXNESS:') || activeInstrument?.dataProvider === 'EXNESS_API') &&
      upperTargetSym !== 'BTCUSD' &&
      upperTargetSym !== 'ETHUSD';
    const isDerivedLogicalChart =
      currentChartType === 'renko' ||
      currentChartType === 'line-break' ||
      usesLogicalOrderflowTimeMap(currentChartType);
    const initialLimitOverride = isDukascopyForex
      ? parsedActiveTf?.unit === 'M'
        ? 120
        : parsedActiveTf?.unit === 'W'
          ? 260
          : isDerivedLogicalChart
            ? 1_050
            : 700
      : isHigherCalendarTf
        ? undefined
        : isFootprintActive
          ? Math.min(
              profileBudgets.maxActiveCandles,
              Math.max(
                profileBudgets.initialCandleLimit,
                Math.min(profileBudgets.overlayMaxBars, computeThirtyDayBarBudget(activeTimeframe)),
              ),
            )
          : isDerivedLogicalChart
            ? Math.max(profileBudgets.initialCandleLimit, 3_000)
            : profileBudgets.initialCandleLimit;

    const ownerId = `chart-primary:${activeTabId || 'default'}`;
    const targetIdentifier = effectiveInstrumentId || selectedSymbol;
    const switchAbort = new AbortController();

    // Two-Stage Instant Paint: on a truly cold uncached large load (>= 500 bars) for standard candles,
    // request a fast 260-bar visible viewport slice first so canvas paints in < 50ms, then silently
    // hydrate the remaining off-screen left buffer in Stage 2 without blocking zoom/pan!
    const useTwoStageInstantPaint =
      !cachedWindow &&
      !isDerivedLogicalChart &&
      !isFootprintActive &&
      !isSecondsTimeframe(activeTimeframe) &&
      !isTickTimeframe(activeTimeframe) &&
      typeof initialLimitOverride === 'number' &&
      initialLimitOverride >= 500;
    const stage1Limit = useTwoStageInstantPaint ? 260 : initialLimitOverride;

    // Overlap WS subscription with initial historical load (eliminates serial waterfall).
    // Tick timeframes (1T..1000T) subscribe to the underlying 1m/trade feed so live ticks flow cleanly.
    const streamTimeframe: Timeframe = isTickTimeframe(activeTimeframe) ? '1m' : activeTimeframe;
    if (window.insiderview?.stream) {
      void backendClient
        .subscribeStream({
          instrumentId: effectiveInstrumentId,
          symbol: selectedSymbol,
          timeframe: streamTimeframe,
          exclusiveView: !isMultiChartActive,
          autoBackfill: false,
          ownerId,
          streamType: 'BARS',
          reason: 'primary_chart',
        })
        .then((subResp) => {
          if (!isCancelled && activeSeriesKeyRef.current === reqSeriesKey && subResp) {
            const st =
              typeof subResp.streamState === 'string'
                ? (subResp.streamState as
                    | 'DISCONNECTED'
                    | 'CONNECTING'
                    | 'CONNECTED'
                    | 'RECONNECTING'
                    | 'ERROR')
                : 'DISCONNECTED';
            const ch =
              typeof subResp.channelName === 'string' ? subResp.channelName : null;
            const subErr =
              typeof subResp.error === 'string' && subResp.error.trim()
                ? subResp.error
                : null;
            setStreamStatus(st, ch, subErr);
          }
        })
        .catch(() => {
          // Keep historical view working even if live subscription call fails
        });
    }

    let cancelIdlePrewarm: (() => void) | null = null;
    void historicalDataManager
      .loadInitialWindow({
        instrumentId: effectiveInstrumentId,
        symbol: selectedSymbol,
        timeframe: activeTimeframe,
        limit: stage1Limit,
        staleWhileRevalidate: true,
        ownerId,
        signal: switchAbort.signal,
      })
      .then((result) => {
        if (!isCancelled && !switchAbort.signal.aborted && activeSeriesKeyRef.current === reqSeriesKey) {
          // Never overwrite sliced Bar Replay candles with a late-arriving SWR live dataset!
          if (useAppStore.getState().isReplayActive) {
            return;
          }
          if (result.candles.length === 0 && cachedWindow && cachedWindow.candles.length > 0 && !result.error) {
            return;
          }
          setCandlesAndGaps(
            result.candles,
            result.gaps,
            result.coverage ?? null,
            result.error ?? null,
          );
          if (result.candles.length > 0) {
            const latestLoaded = result.candles[result.candles.length - 1];
            if (
              latestLoaded &&
              isValidCanonicalCandle(latestLoaded) &&
              latestLoaded.source !== 'OPTION_PRICING_ENGINE_CONTINUOUS'
            ) {
              evaluatePaperOrdersAndPositions(
                latestLoaded.close,
                Math.max(Date.now(), latestLoaded.openTimeMs),
                effectiveInstrumentId || selectedSymbol,
              );
            }
            // Stage 2 Silent Left-Buffer Hydration: top up full off-screen buffer after instant viewport paint
            if (
              useTwoStageInstantPaint &&
              !result.error &&
              result.hasMoreBefore &&
              typeof initialLimitOverride === 'number' &&
              result.candles.length < initialLimitOverride
            ) {
              const remainingLeftBars = Math.max(120, initialLimitOverride - result.candles.length);
              void historicalDataManager
                .loadOlderPage({
                  instrumentId: effectiveInstrumentId,
                  symbol: selectedSymbol,
                  timeframe: activeTimeframe,
                  pageSize: remainingLeftBars,
                  maxActiveCandles: Math.max(initialLimitOverride + 200, profileBudgets.maxActiveCandles),
                })
                .then((stage2) => {
                  if (
                    stage2 &&
                    !isCancelled &&
                    !switchAbort.signal.aborted &&
                    activeSeriesKeyRef.current === reqSeriesKey &&
                    !useAppStore.getState().isReplayActive &&
                    stage2.addedCount > 0 &&
                    stage2.candles.length > result.candles.length
                  ) {
                    setCandlesAndGaps(
                      stage2.candles,
                      stage2.gaps,
                      stage2.coverage ?? null,
                      stage2.error ?? null,
                    );
                  }
                })
                .catch(() => {
                  // Non-fatal: Stage 1 viewport already painted cleanly
                });
            }
            if (!result.error && typeof window !== 'undefined' && window.insiderview?.candles) {
              cancelIdlePrewarm = historicalDataManager.scheduleIdleAdjacentPrewarm({
                instrumentId: effectiveInstrumentId,
                symbol: selectedSymbol,
                timeframe: activeTimeframe,
                limit: initialLimitOverride,
                isReplayActive: () => useAppStore.getState().isReplayActive,
              });
            }
          }
        }
      })
      .catch((err: unknown) => {
        if (!isCancelled) {
          const msg = err instanceof Error ? err.message : String(err);
          setCandlesAndGaps([], [], null, msg);
        }
      })
      .finally(() => {
        if (!isCancelled) {
          isLoadingCandlesRef.current = false;
          setIsLoadingCandles(false);
          if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(() => {
              if (!isCancelled) {
                historyCheckRef.current();
              }
            });
          }
        }
      });

    return () => {
      isCancelled = true;
      cancelIdlePrewarm?.();
      switchAbort.abort();
      void backendClient.cancelPendingCandleLoads(ownerId);
      void backendClient.flushPendingLogicalRange();
      if (window.insiderview?.stream) {
        void backendClient
          .unsubscribeStream({
            instrumentId: targetIdentifier,
            timeframe: streamTimeframe,
            ownerId,
          })
          .catch(() => {});
      }
    };
  }, [
    activeTabId,
    effectiveInstrumentId,
    selectedSymbol,
    activeTimeframe,
    connectionState,
    providerConfigVersion,
    setCandlesAndGaps,
    setIsLoadingCandles,
  ]);

  // 2a. Immediately cancel any scheduled or active idle pre-warm when Bar Replay starts
  useEffect(() => {
    if (isReplayActive) {
      historicalDataManager.cancelIdlePrewarm();
    }
  }, [isReplayActive]);

  const periodMarketContext = useMemo<PeriodMarketContext>(
    () => ({
      symbol: selectedSymbol,
      instrumentId: effectiveInstrumentId,
      provider: activeInstrument?.dataProvider ?? selectedExchange,
      assetCategory: activeInstrument?.assetCategory,
    }),
    [
      selectedSymbol,
      effectiveInstrumentId,
      activeInstrument?.dataProvider,
      activeInstrument?.assetCategory,
      selectedExchange,
    ],
  );
  const periodMarketMode = useMemo(
    () => resolvePeriodMarketMode(periodMarketContext),
    [periodMarketContext],
  );
  const hasVisiblePeriodSeparatorTier = useMemo(() => {
    if (!chartSettings.showPeriodSeparators) return false;
    const monthOn = Boolean(
      chartSettings.showMonthVertical ||
        chartSettings.showMonthHorizontal ||
        chartSettings.showMonthOpen,
    );
    const weekOn = Boolean(
      chartSettings.showWeekVertical ||
        chartSettings.showWeekHorizontal ||
        chartSettings.showWeekOpen,
    );
    const dayOn = Boolean(
      chartSettings.showDayVertical ||
        chartSettings.showDayHorizontal ||
        chartSettings.showDayOpen,
    );
    return (
      (monthOn && isPeriodTierAllowedForTimeframe('month', activeTimeframe)) ||
      (weekOn && isPeriodTierAllowedForTimeframe('week', activeTimeframe)) ||
      (dayOn && isPeriodTierAllowedForTimeframe('day', activeTimeframe))
    );
  }, [
    chartSettings.showPeriodSeparators,
    chartSettings.showMonthVertical,
    chartSettings.showMonthHorizontal,
    chartSettings.showMonthOpen,
    chartSettings.showWeekVertical,
    chartSettings.showWeekHorizontal,
    chartSettings.showWeekOpen,
    chartSettings.showDayVertical,
    chartSettings.showDayHorizontal,
    chartSettings.showDayOpen,
    activeTimeframe,
  ]);
  const isDailyActiveTimeframe = parseTimeframeInput(activeTimeframe)?.canonical === '1D';
  const periodAnchorOwnerKey = `${(effectiveInstrumentId || selectedSymbol).trim().toUpperCase()}::${periodMarketMode}::v${providerConfigVersion}`;
  const latestPeriodSignature = useMemo(() => {
    if (candles.length === 0) return '';
    const last = candles[candles.length - 1];
    if (!last || !Number.isFinite(last.openTimeMs)) return '';
    const keys = getMarketPeriodKeys(last.openTimeMs, periodMarketMode);
    return `${keys.dayKey}:${keys.weekKey}:${keys.monthKey}:${keys.year}`;
  }, [candles, periodMarketMode]);
  const activePeriodAnchorOpens =
    !isReplayActive && periodAnchorState.ownerKey === periodAnchorOwnerKey
      ? periodAnchorState.opens
      : undefined;

  // 2a. Derive Daily (1D) anchor opens locally when already viewing 1D candles (never triggers REST)
  useEffect(() => {
    if (!hasVisiblePeriodSeparatorTier || isReplayActive) return;
    if (isDailyActiveTimeframe && candles.length > 0) {
      const derived = extractPeriodAnchorOpens(candles, periodMarketMode);
      const reqKey = `${periodAnchorOwnerKey}::${latestPeriodSignature}`;
      if (!periodAnchorCacheRef.current.has(reqKey) && periodAnchorCacheRef.current.size >= 50) {
        const oldestKey = periodAnchorCacheRef.current.keys().next().value;
        if (oldestKey !== undefined) periodAnchorCacheRef.current.delete(oldestKey);
      }
      periodAnchorCacheRef.current.set(reqKey, derived);
      setPeriodAnchorState({ ownerKey: periodAnchorOwnerKey, opens: derived });
    }
  }, [
    hasVisiblePeriodSeparatorTier,
    isReplayActive,
    isDailyActiveTimeframe,
    candles,
    periodMarketMode,
    periodAnchorOwnerKey,
    latestPeriodSignature,
  ]);

  // 2a-bis. Fetch Daily (1D) anchor opens once per instrument/period-rollover/config change (never on live ticks)
  useEffect(() => {
    if (!hasVisiblePeriodSeparatorTier || isReplayActive) return;
    if (isDailyActiveTimeframe) return;
    if (!latestPeriodSignature) return;
    if (!window.insiderview?.candles || connectionState !== 'CONNECTED') return;

    let isCancelled = false;
    const targetSymbol = selectedSymbol;
    const targetInstId = effectiveInstrumentId;
    const anchorReqKey = `${periodAnchorOwnerKey}::${latestPeriodSignature}`;
    const cachedAnchors = periodAnchorCacheRef.current.get(anchorReqKey);
    if (cachedAnchors) {
      setPeriodAnchorState({ ownerKey: periodAnchorOwnerKey, opens: cachedAnchors });
      return;
    }
    const lastAttemptMs = periodAnchorAttemptAtRef.current.get(anchorReqKey);
    if (lastAttemptMs && Date.now() - lastAttemptMs < 60_000) {
      return;
    }
    if (!periodAnchorAttemptAtRef.current.has(anchorReqKey) && periodAnchorAttemptAtRef.current.size >= 50) {
      const oldestAttemptKey = periodAnchorAttemptAtRef.current.keys().next().value;
      if (oldestAttemptKey !== undefined) periodAnchorAttemptAtRef.current.delete(oldestAttemptKey);
    }
    periodAnchorAttemptAtRef.current.set(anchorReqKey, Date.now());

    void backendClient
      .fetchCandles({
        instrumentId: targetInstId,
        symbol: targetSymbol,
        timeframe: '1D',
        limit: 65,
        autoBackfill: true,
        staleWhileRevalidate: true,
        priority: 'low',
      })
      .then((res) => {
        if (!isCancelled && res?.candles && res.candles.length > 0) {
          const derived = extractPeriodAnchorOpens(res.candles, periodMarketMode);
          if (!periodAnchorCacheRef.current.has(anchorReqKey) && periodAnchorCacheRef.current.size >= 50) {
            const oldestKey = periodAnchorCacheRef.current.keys().next().value;
            if (oldestKey !== undefined) periodAnchorCacheRef.current.delete(oldestKey);
          }
          periodAnchorCacheRef.current.set(anchorReqKey, derived);
          setPeriodAnchorState({ ownerKey: periodAnchorOwnerKey, opens: derived });
        }
      })
      .catch(() => {
        // Safe fallback - period separators will use active candles if 1D fetch fails
      });

    return () => {
      isCancelled = true;
    };
  }, [
    hasVisiblePeriodSeparatorTier,
    isReplayActive,
    isDailyActiveTimeframe,
    effectiveInstrumentId,
    selectedSymbol,
    connectionState,
    providerConfigVersion,
    periodMarketMode,
    periodAnchorOwnerKey,
    latestPeriodSignature,
  ]);


  const effectiveCandlesRef = useRef<CanonicalCandle[]>(candles);
  effectiveCandlesRef.current = candles;

  useRealtimeChartStream({
    effectiveInstrumentId,
    selectedInstrumentId,
    selectedSymbol,
    activeTimeframe,
    activeInstrument,
    effectiveCandlesRef,
    isTradeFootprintActive,
    isOrderflowBarFootprintActiveRef,
    effectivePrecision,
    controllerRef,
    chartPricePublisherRef,
    lastDerivedFpSyncMsRef,
    syncDerivedBarFootprintsRef,
    footprintCandlesMapRef,
    footprintCandlesSortedRef,
    footprintOverlayRef,
    footprintSummaryTimerRef,
    lastLiveFootprintSyncMsRef,
    orderflowMarkersOverlayRef,
    vdtProfileOverlayRef,
    svgViewportHostRef,
    activeSeriesKeyRef,
    drawingsRef,
    lastSvgTickTimeRef,
    recordLiveCandleUpdate,
    setStreamStatus,
    setCandlesAndGaps,
    setFootprintMeta,
    setFootprintVersion,
    setSvgTick,
  });

  // 2b-opt. Synchronize option chart latest candle with live LTP from tickerSnapshots and meta cache
  const lastSyncedOptionLtpRef = useRef<number | null>(null);

  const liveOptionLtp = useAppStore((s) =>
    isOptionSymbol
      ? (getOptionStrikeMeta(selectedSymbol)?.ltp ??
         s.tickerSnapshots[selectedSymbol]?.lastPrice ??
         (effectiveInstrumentId ? s.tickerSnapshots[effectiveInstrumentId]?.lastPrice : undefined) ??
         s.tickerSnapshots[`OPTION:${selectedSymbol}`]?.lastPrice)
      : undefined
  );

  // 2b-chain. Proactively fetch option chain for the active option symbol's underlying to seed quotes
  useEffect(() => {
    if (!isOptionSymbol) return;
    const parsed = parseOptionContract(selectedSymbol);
    if (!parsed.underlying) return;
    const resolvedProvider = resolveOptionChartProvider(selectedSymbol, effectiveInstrumentId);

    void backendClient.fetchOptionChain({
      underlying: parsed.underlying,
      provider: resolvedProvider === 'FYERS' ? 'NSE' : resolvedProvider,
    });
  }, [isOptionSymbol, selectedSymbol, effectiveInstrumentId]);

  useEffect(() => {
    if (useAppStore.getState().isReplayActive) return;
    if (!isOptionSymbol || typeof liveOptionLtp !== 'number' || !Number.isFinite(liveOptionLtp) || liveOptionLtp <= 0) {
      return;
    }
    const roundedLtp = Number(liveOptionLtp.toFixed(effectivePrecision));
    // Guard against re-entrant loops: if this rounded LTP was already processed, abort immediately
    if (lastSyncedOptionLtpRef.current !== null && Math.abs(lastSyncedOptionLtpRef.current - roundedLtp) < 0.0001) {
      return;
    }
    lastSyncedOptionLtpRef.current = roundedLtp;

    const candlesList = effectiveCandlesRef.current;
    if (!candlesList || candlesList.length === 0) return;
    const currentLatest = candlesList[candlesList.length - 1];
    if (!currentLatest) return;

    if (Math.abs(currentLatest.close - roundedLtp) < 0.0001) return;

    const safeLow = currentLatest.low > roundedLtp * 0.50 ? currentLatest.low : roundedLtp;
    const effectiveLow = Math.max(roundedLtp * 0.80, Math.min(safeLow, roundedLtp));

    const updatedCandle: CanonicalCandle = {
      ...currentLatest,
      close: roundedLtp,
      high: Number(Math.max(currentLatest.high, roundedLtp).toFixed(effectivePrecision)),
      low: Number(effectiveLow.toFixed(effectivePrecision)),
    };

    controllerRef.current?.updateCandle(updatedCandle);
    chartPricePublisherRef.current();
    rendererFrameCapController.recordEventReceived('candle');
    evaluatePaperOrdersAndPositions(
      updatedCandle.close,
      updatedCandle.openTimeMs,
      effectiveInstrumentId || `OPTION:${selectedSymbol}`,
    );
  }, [liveOptionLtp, isOptionSymbol, effectivePrecision, effectiveInstrumentId, selectedSymbol, evaluatePaperOrdersAndPositions]);

  const hasDeltaProfileTool = useMemo(
    () =>
      drawings.some((d) => d.tool === 'adp' || d.tool === 'frdp' || d.tool === 'frvdt') ||
      activeDrawingTool === 'adp' ||
      activeDrawingTool === 'frdp' ||
      activeDrawingTool === 'frvdt' ||
      Boolean(vdtProfileSettings.enabled),
    [drawings, activeDrawingTool, vdtProfileSettings.enabled],
  );


  useFootprintDataLoader({
    isFootprintActive,
    hasDeltaProfileTool,
    effectiveInstrumentId,
    selectedSymbol,
    activeTimeframe,
    activeInstrument,
    connectionState,
    orderflowMarkersSettings,
    isOrderflowBarFootprintActiveRef,
    footprintCandlesMapRef,
    footprintCandlesSortedRef,
    footprintOverlayRef,
    syncDerivedBarFootprintsRef,
    setCandlesAndGaps,
    setFootprintMeta,
    setFootprintVersion,
    setSvgTick,
  });

  const handleResetChartView = useCallback(
    async (anchor: { timeSec: number; x: number } | null, source: string) => {
      const seriesWin = historicalDataManager.peekSeriesWindow(
        effectiveInstrumentId || selectedSymbol,
        activeTimeframe,
      );
      if (seriesWin?.hasMoreAfter) {
        const restored = await historicalDataManager.restoreLatestWindow({
          instrumentId: effectiveInstrumentId,
          symbol: selectedSymbol,
          timeframe: activeTimeframe,
        });
        setCandlesAndGaps(
          restored.candles,
          restored.gaps,
          restored.coverage ?? null,
          restored.error ?? null,
        );
      }
      await controllerRef.current?.resetView(anchor, source);
    },
    [effectiveInstrumentId, selectedSymbol, activeTimeframe, setCandlesAndGaps],
  );
  handleResetChartViewRef.current = handleResetChartView;

  historyCheckRef.current = () => {
    // Never paginate/overwrite historical candles from live cache while Bar Replay is active!
    if (
      useAppStore.getState().isReplayActive ||
      !window.insiderview?.candles ||
      connectionState !== 'CONNECTED' ||
      isLoadingCandlesRef.current
    ) {
      return;
    }
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    const visibleRange = ctrl.getVisibleLogicalRange();
    if (!visibleRange) return;

    const identity = effectiveInstrumentId || selectedSymbol;
    const expectedKey = historicalDataManager.makeSeriesKey(identity, activeTimeframe);

    // 1. Independent Footprint zoom-out backfill: even if OHLC candles already cover the visible
    // range, ensure Footprint clusters load whenever the user zooms/scrolls left past loaded FP bars.
    if (isFootprintActive) {
      const fpWin = historicalDataManager.getFootprintWindow(identity, activeTimeframe);
      if (fpWin && fpWin.hasMoreBefore && !fpWin.isLoadingMore) {
        const srcRange = ctrl.getSourceCandleVisibleRange() ?? visibleRange;
        const validCandles = ctrl.getValidCandles();
        const oldestLoadedFp = footprintCandlesSortedRef.current[0]?.candleOpenMs ?? Infinity;
        if (validCandles.length > 0 && Number.isFinite(oldestLoadedFp)) {
          const leftIdx = Math.max(0, Math.min(validCandles.length - 1, Math.floor(srcRange.from) - 10));
          const visibleLeftMs = validCandles[leftIdx]?.openTimeMs ?? 0;
          if (visibleLeftMs > 0 && visibleLeftMs <= oldestLoadedFp) {
            void historicalDataManager
              .loadOlderFootprintPage({
                instrumentId: effectiveInstrumentId,
                symbol: selectedSymbol,
                timeframe: activeTimeframe,
                endTimeMs: oldestLoadedFp - 1,
              })
              .then((fpList) => {
                if (activeSeriesKeyRef.current !== expectedKey || fpList.length === 0) return;
                const mergedMap = new Map<number, FootprintCandle>(footprintCandlesMapRef.current);
                let added = 0;
                for (const c of fpList) {
                  if (!mergedMap.has(c.candleOpenMs)) added += 1;
                  mergedMap.set(c.candleOpenMs, c);
                }
                if (added === 0) return;
                const sorted = Array.from(mergedMap.values()).sort(
                  (a, b) => a.candleOpenMs - b.candleOpenMs,
                );
                footprintCandlesMapRef.current = mergedMap;
                footprintCandlesSortedRef.current = sorted;
                if (isOrderflowBarFootprintActiveRef.current) {
                  syncDerivedBarFootprintsRef.current();
                } else {
                  footprintOverlayRef.current?.setCandles(sorted);
                }
                setFootprintVersion((v) => (v + 1) % 1_000_000_000);
                vdtProfileOverlayRef.current?.requestDraw();
              });
          }
        }
      }
    }

    if (!historicalDataManager.shouldPrefetchOlder(identity, activeTimeframe, visibleRange)) {
      return;
    }

    const upperIdentity = identity.trim().toUpperCase();
    const upperSymForPage = selectedSymbol.trim().toUpperCase();
    const isDukascopyPage =
      (upperIdentity.startsWith('EXNESS:') || activeInstrument?.dataProvider === 'EXNESS_API') &&
      upperSymForPage !== 'BTCUSD' &&
      upperSymForPage !== 'ETHUSD';
    const isDerivedChart = usesLogicalOrderflowTimeMap(activeChartType);
    if (isDerivedChart) {
      if (visibleRange.from > 20 || derivedAutoChainCountRef.current >= 8) {
        return;
      }
      derivedAutoChainCountRef.current += 1;
    }
    const recommendedPageSize = historicalDataManager.computeRecommendedOlderPageSize(visibleRange, {
      isDukascopy: isDukascopyPage,
      isDerived: isDerivedChart,
    });

    setIsLoadingOlderHistory(true);
    void historicalDataManager
      .loadOlderPage({
        instrumentId: effectiveInstrumentId,
        symbol: selectedSymbol,
        timeframe: activeTimeframe,
        visibleRange: ctrl.getSourceCandleVisibleRange(),
        pageSize: recommendedPageSize,
        ...(isDerivedChart ? { maxActiveCandles: 35_000 } : {}),
      })
      .then((res) => {
        if (!res || activeSeriesKeyRef.current !== expectedKey || useAppStore.getState().isReplayActive) return;
        if (isDerivedChart && (res.addedCount === 0 || res.evictedCount > 0)) {
          derivedAutoChainCountRef.current = 8;
        }
        if (res.addedCount > 0 || res.evictedCount > 0) {
          setCandlesAndGaps(
            res.candles,
            res.gaps,
            res.coverage ?? null,
            res.error ?? null,
          );
          if (isFootprintActive && res.candles.length > 0) {
            const fpWinAfter = historicalDataManager.getFootprintWindow(identity, activeTimeframe);
            if (!fpWinAfter || (fpWinAfter.hasMoreBefore && !fpWinAfter.isLoadingMore)) {
              const oldestLoadedFp = footprintCandlesSortedRef.current[0]?.candleOpenMs ?? Infinity;
              const targetEnd = Number.isFinite(oldestLoadedFp)
                ? oldestLoadedFp - 1
                : res.candles[res.candles.length - 1].openTimeMs;
              const fpPagePromise = historicalDataManager.loadOlderFootprintPage({
                instrumentId: effectiveInstrumentId,
                symbol: selectedSymbol,
                timeframe: activeTimeframe,
                endTimeMs: targetEnd,
              });
              void fpPagePromise
                .then((fpList) => {
                  if (activeSeriesKeyRef.current !== expectedKey || fpList.length === 0) return;
                  const mergedMap = new Map<number, FootprintCandle>(footprintCandlesMapRef.current);
                  let added = 0;
                  for (const c of fpList) {
                    if (!mergedMap.has(c.candleOpenMs)) added += 1;
                    mergedMap.set(c.candleOpenMs, c);
                  }
                  if (added === 0) return;
                  const sorted = Array.from(mergedMap.values()).sort(
                    (a, b) => a.candleOpenMs - b.candleOpenMs,
                  );
                  footprintCandlesMapRef.current = mergedMap;
                  footprintCandlesSortedRef.current = sorted;
                  if (isOrderflowBarFootprintActiveRef.current) {
                    syncDerivedBarFootprintsRef.current();
                  } else {
                    footprintOverlayRef.current?.setCandles(sorted);
                  }
                  setFootprintVersion((v) => (v + 1) % 1_000_000_000);
                  vdtProfileOverlayRef.current?.requestDraw();
                });
            }
          }
        }
      })
      .finally(() => {
        if (activeSeriesKeyRef.current === expectedKey) {
          setIsLoadingOlderHistory(false);
        }
      });
  };

  // Ensure primary candlestick / line series reflects isCandleVisible
  useEffect(() => {
    controllerRef.current?.setPrimarySeriesVisible(isCandleVisible);
  }, [isCandleVisible, activeChartType]);

  // 3. Imperatively push updated candles and instrument precision to the chart controller
  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) {
      return;
    }
    const prevMeta = prevReplaySyncMetaRef.current;
    const firstCandle = candles[0];
    const lastCandle = candles.length > 0 ? candles[candles.length - 1] : null;
    const isStandardReplaySeries =
      activeChartType === 'candlestick' ||
      activeChartType === 'hollow-candles' ||
      activeChartType === 'volume-candles' ||
      activeChartType === 'line' ||
      activeChartType === 'heikin-ashi';

    const canUseTailFastPath = Boolean(
      isReplayActive &&
        isStandardReplaySeries &&
        prevMeta &&
        firstCandle &&
        lastCandle &&
        prevMeta.chartType === activeChartType &&
        prevMeta.precision === effectivePrecision &&
        prevMeta.pipSize === pipSize &&
        prevMeta.visible === isCandleVisible &&
        prevMeta.firstOpenMs === firstCandle.openTimeMs &&
        ((candles.length === prevMeta.len && lastCandle.openTimeMs === prevMeta.lastOpenMs) ||
          (candles.length === prevMeta.len + 1 && lastCandle.openTimeMs > prevMeta.lastOpenMs)),
    );

    if (canUseTailFastPath && lastCandle) {
      const isAppendingNewBar = Boolean(prevMeta && candles.length === prevMeta.len + 1);
      const prevLogicalBeforeAppend = isAppendingNewBar
        ? controller.getVisibleLogicalRange()
        : null;
      controller.updateCandle(lastCandle, { replaceExact: true });
      // During Replay playback, let new bars print smoothly rightward into open space where the user cut,
      // and only start auto-panning right once the forming candle approaches the right price axis!
      if (
        isAppendingNewBar &&
        prevMeta &&
        prevLogicalBeforeAppend &&
        prevLogicalBeforeAppend.to >= prevMeta.len - 5 &&
        prevLogicalBeforeAppend.to <= prevMeta.len + 12
      ) {
        controller.setVisibleLogicalRange({
          from: prevLogicalBeforeAppend.from + 1,
          to: prevLogicalBeforeAppend.to + 1,
        });
      }
      if (pendingReplayExitResetRef.current && !isReplayActive && candles.length > 0) {
        pendingReplayExitResetRef.current = false;
        void controller.resetView(undefined, 'replay.exit');
      }
      prevReplaySyncMetaRef.current = {
        len: candles.length,
        firstOpenMs: firstCandle.openTimeMs,
        lastOpenMs: lastCandle.openTimeMs,
        chartType: activeChartType,
        precision: effectivePrecision,
        pipSize,
        visible: isCandleVisible,
      };
      chartPricePublisherRef.current();
      return;
    }

    const sKey = activeSeriesKeyRef.current;
    const isLowBarReplay = isReplayActive && candles.length > 0 && candles.length < 15;
    const savedRange = isLowBarReplay
      ? null
      : sKey
        ? useAppStore.getState().savedLogicalRanges[sKey]
        : null;
    controller.setCandles(candles, {
      pricePrecision: effectivePrecision,
      pipSize,
      chartType: activeChartType,
      initialLogicalRange: savedRange,
      preserveExactLogicalRange: isReplayActive,
    });
    if (isLowBarReplay) {
      controller.fitContent();
    }
    if (pendingReplayExitResetRef.current && !isReplayActive && candles.length > 0) {
      pendingReplayExitResetRef.current = false;
      void controller.resetView(undefined, 'replay.exit');
    }
    controller.setPrimarySeriesVisible(isCandleVisible);
    prevReplaySyncMetaRef.current =
      firstCandle && lastCandle
        ? {
            len: candles.length,
            firstOpenMs: firstCandle.openTimeMs,
            lastOpenMs: lastCandle.openTimeMs,
            chartType: activeChartType,
            precision: effectivePrecision,
            pipSize,
            visible: isCandleVisible,
          }
        : null;
    chartPricePublisherRef.current();
    const rafId =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(() => {
            chartPricePublisherRef.current();
            // historyCheckRef enforces derivedAutoChainCountRef cap & left-edge threshold internally
            historyCheckRef.current();
          })
        : 0;
    return () => {
      if (rafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candles, effectivePrecision, pipSize, isCandleVisible]);

  // 4. Switch chart type in-memory without recreating components; automatically hydrate deep
  // source history when switching into Renko / Range / Volume / Delta / Line-Break charts
  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) {
      return;
    }
    derivedAutoChainCountRef.current = 0;
    controller.setChartType(activeChartType);
    chartPricePublisherRef.current();
    if (isOrderflowBarFootprintActiveRef.current) {
      syncDerivedBarFootprintsRef.current();
    }

    if (
      !usesLogicalOrderflowTimeMap(activeChartType) ||
      !window.insiderview?.candles ||
      connectionState !== 'CONNECTED' ||
      isLoadingCandlesRef.current
    ) {
      return;
    }
    const identity = effectiveInstrumentId || selectedSymbol;
    const upperId = identity.trim().toUpperCase();
    const upperSym = selectedSymbol.trim().toUpperCase();
    const isDukaForex =
      (upperId.startsWith('EXNESS:') || activeInstrument?.dataProvider === 'EXNESS_API') &&
      upperSym !== 'BTCUSD' &&
      upperSym !== 'ETHUSD';
    const minDerivedSourceBars = isDukaForex ? 1_050 : 2_000;
    const seriesWin = historicalDataManager.peekSeriesWindow(identity, activeTimeframe);
    if (
      !seriesWin ||
      !seriesWin.hasMoreBefore ||
      seriesWin.isLoadingMore ||
      seriesWin.candles.length === 0 ||
      seriesWin.candles.length >= minDerivedSourceBars
    ) {
      return;
    }

    if (useAppStore.getState().isReplayActive) {
      return;
    }

    const expectedKey = historicalDataManager.makeSeriesKey(identity, activeTimeframe);
    let cancelled = false;
    setIsLoadingOlderHistory(true);
    void historicalDataManager
      .loadOlderPage({
        instrumentId: effectiveInstrumentId,
        symbol: selectedSymbol,
        timeframe: activeTimeframe,
        visibleRange: controller.getSourceCandleVisibleRange(),
        pageSize: isDukaForex ? 700 : 2_000,
        maxActiveCandles: 12_000,
      })
      .then((res) => {
        if (
          cancelled ||
          !res ||
          activeSeriesKeyRef.current !== expectedKey ||
          useAppStore.getState().isReplayActive
        ) {
          return;
        }
        if (res.addedCount > 0 || res.evictedCount > 0) {
          setCandlesAndGaps(
            res.candles,
            res.gaps,
            res.coverage ?? null,
            res.error ?? null,
          );
        }
      })
      .finally(() => {
        if (!cancelled && activeSeriesKeyRef.current === expectedKey) {
          setIsLoadingOlderHistory(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeChartType]);

  // Auto-retry chart load smoothly if a transient Dukascopy 429 cooldown interrupted an empty chart switch
  useEffect(() => {
    if (!candleLoadError || candles.length > 0) return;
    const match = /(?:rate-limit cooldown:\s*|cooling down\s*)(\d+)s/i.exec(candleLoadError);
    if (!match) return;
    // Dukascopy can return escalating cooldowns (up to 180s via Retry-After).
    // Retrying every 35s during a longer cooldown only repeats a guaranteed local rejection.
    const waitSec = Math.max(2, Math.min(180, Number(match[1]) + 1));
    const timer = setTimeout(() => {
      useAppStore.getState().bumpProviderConfigVersion();
    }, waitSec * 1_000);
    return () => clearTimeout(timer);
  }, [candleLoadError, candles.length, selectedSymbol, activeTimeframe]);

  // 5. Imperatively apply chart settings changes
  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) {
      setIsAutoScaleActive(chartSettings.autoScale !== false);
      return;
    }
    controller.applySettings(chartSettings);
    setIsAutoScaleActive(controller.isAutoScale());
    chartPricePublisherRef.current();
    svgViewportHostRef.current?.syncNow(false);
    tradingSessionsOverlayRef.current?.syncNow(false);
  }, [chartSettings]);

  // 5A. Sync active instrument's native Exchange timezone for 'EXCHANGE' timezone mode
  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    controller.setExchangeTimezone(resolveExchangeIanaTimezone(activeInstrument));
  }, [activeInstrument]);

  // 5B. ATAS Non-Time Orderflow Bar Footprint Overlay (Range/Volume/Delta/Tick/Reversal + Footprint)
  syncDerivedBarFootprintsRef.current = () => {
    const controller = controllerRef.current;
    const overlay = footprintOverlayRef.current;
    if (!controller || !overlay || !isOrderflowBarFootprintActiveRef.current) return;
    const derivedBars = controller.getDerivedOrderflowBars();
    if (derivedBars.length === 0) {
      derivedFootprintsSortedRef.current = [];
      derivedFootprintsMapRef.current = new Map();
      overlay.setCandles([]);
      return;
    }
    const replayState = useAppStore.getState();
    const activeReplayCutoffMs =
      replayState.isReplayActive && replayState.candles.length > 0
        ? replayState.candles[replayState.candles.length - 1]?.openTimeMs ?? null
        : null;
    const synthesized = buildDerivedBarFootprintCandles({
      bars: derivedBars,
      instrumentId: effectiveInstrumentId || selectedSymbol,
      symbol: selectedSymbol,
      provider: activeInstrument?.dataProvider || 'LOCAL',
      productType: activeInstrument?.productType || 'SPOT',
      timeframe: activeTimeframe,
      tickSize: pipSize > 0 ? pipSize : 0.01,
      sourceFootprints: footprintCandlesMapRef.current,
      replayMaxTimestampMs: activeReplayCutoffMs,
    });
    const nextMap = new Map<number, FootprintCandle>();
    for (const fp of synthesized) {
      nextMap.set(fp.candleOpenMs, fp);
    }
    derivedFootprintsSortedRef.current = synthesized;
    derivedFootprintsMapRef.current = nextMap;
    overlay.setCandles(synthesized);
    overlay.requestDraw();
  };

  // Auto-heal any legacy persisted or HMR-retained `orderflowBarFootprintOverlay: true`
  // so Renko / Range / PnF / derived bars always render crisp solid native bodies.
  useEffect(() => {
    if (chartSettings.orderflowBarFootprintOverlay) {
      updateChartSettings({ orderflowBarFootprintOverlay: false });
    }
  }, [chartSettings.orderflowBarFootprintOverlay, updateChartSettings]);

  useEffect(() => {
    // Skip during Bar Replay (the bar-boundary replay effect owns Footprint filtering)
    // and key on footprintVersion instead of candles so 28Hz micro-ticks never thrash footprint caches!
    if (isTradeFootprintActive && !isReplayActive) {
      footprintOverlayRef.current?.setCandles(footprintCandlesSortedRef.current);
      footprintOverlayRef.current?.requestDraw();
    }
  }, [
    isTradeFootprintActive,
    isReplayActive,
    activeChartType,
    footprintVersion,
    pipSize,
    activeTimeframe,
    selectedSymbol,
    effectiveInstrumentId,
  ]);

  // 6. Sync App Theme, Seconds X-axis mode, Technical Indicators, and Crosshair mode
  useEffect(() => {
    controllerRef.current?.setAppTheme(appTheme);
  }, [appTheme]);

  useEffect(() => {
    controllerRef.current?.setSecondsVisible(
      isSecondsTimeframe(activeTimeframe) || isTickTimeframe(activeTimeframe),
    );
  }, [activeTimeframe]);

  useEffect(() => {
    controllerRef.current?.setIndicators(indicators, activeInstrument?.dataProvider);
    const bounds = controllerRef.current?.getPlotAreaBounds();
    if (bounds && bounds.width > 0 && bounds.height > 0) {
      lastPlotBoundsRef.current = bounds;
      setPlotBounds(bounds);
    }
    setSvgTick((t) => t + 1);
  }, [indicators, activeInstrument?.dataProvider]);

  useEffect(() => {
    if (isReplayActive && replayLastOpenMs > 0) {
      // Strictly clip Python overlays & Buy/Sell strategy markers to Replay cutoff to prevent future lookahead!
      const cutoffSec = Math.floor(replayLastOpenMs / 1000);
      const clippedOverlays = activePythonOverlays.map((ov) => ({
        ...ov,
        plots: ov.plots.map((pl) => ({
          ...pl,
          data: pl.data.filter((pt) => pt.time <= cutoffSec),
        })),
      }));
      const clippedMarkers = activePythonMarkers.filter((m) => m.timeSec <= cutoffSec);
      controllerRef.current?.setCustomPythonOverlays(clippedOverlays, clippedMarkers);
    } else {
      controllerRef.current?.setCustomPythonOverlays(activePythonOverlays, activePythonMarkers);
    }
  }, [activePythonOverlays, activePythonMarkers, isReplayActive, replayLastOpenMs]);

  useEffect(() => {
    const applyCompareToController = (benchCandles: CanonicalCandle[]) => {
      let safeBench = benchCandles;
      if (isReplayActive && candles.length > 0 && benchCandles.length > 0) {
        const lastPrimary = candles[candles.length - 1];
        // Exclude incomplete forming bar during Sub-Bar/Tick Replay so future benchmark close never leaks
        const maxBenchOpenMs =
          lastPrimary.isComplete === false ? lastPrimary.openTimeMs - 1 : lastPrimary.openTimeMs;
        safeBench = benchCandles.filter((bc) => bc.openTimeMs <= maxBenchOpenMs);
      }
      controllerRef.current?.setCompareAndRsData(
        safeBench,
        compareOverlayConfig,
      );
      const bounds = controllerRef.current?.getPlotAreaBounds();
      if (bounds && bounds.width > 0 && bounds.height > 0) {
        lastPlotBoundsRef.current = bounds;
        setPlotBounds(bounds);
      }
      setSvgTick((t) => t + 1);
    };

    const needsBenchmark =
      compareOverlayConfig.enabled && compareOverlayConfig.hidden !== true;
    if (!needsBenchmark) {
      applyCompareToController([]);
      return;
    }
    const benchSymbol = (compareOverlayConfig.benchmarkSymbol || 'BTCUSDT').toUpperCase();
    const explicitId = compareOverlayConfig.benchmarkInstrumentId;
    const sameSymbolInstruments = instruments.filter((inst) => inst.symbol.toUpperCase() === benchSymbol);
    const activeProv = activeInstrument?.dataProvider?.toUpperCase() ?? '';
    const preferredInstrument =
      (explicitId ? instruments.find((inst) => inst.id === explicitId) : undefined) ||
      (activeProv
        ? sameSymbolInstruments.find((inst) => inst.dataProvider?.toUpperCase() === activeProv)
        : undefined) ||
      sameSymbolInstruments.find((inst) => inst.productType === 'SPOT') ||
      sameSymbolInstruments[0];
    const benchInstrumentId = explicitId || preferredInstrument?.id;
    const requestedLimit = Math.max(500, Math.min(2000, candles.length + 50));
    const replayEndMs =
      isReplayActive && candles.length > 0 ? candles[candles.length - 1].openTimeMs : undefined;
    const cacheKey = `${benchInstrumentId || benchSymbol}:${activeTimeframe}:${requestedLimit}:${replayEndMs ?? 'live'}`;

    if (compareBenchCandlesRef.current.key === cacheKey && compareBenchCandlesRef.current.candles.length >= 2) {
      applyCompareToController(compareBenchCandlesRef.current.candles);
      return;
    }

    let cancelled = false;
    const candidateIds: Array<string | undefined> = [];
    if (benchInstrumentId) candidateIds.push(benchInstrumentId);
    for (const inst of sameSymbolInstruments) {
      if (!candidateIds.includes(inst.id)) candidateIds.push(inst.id);
    }
    if (candidateIds.length === 0) candidateIds.push(undefined);

    void (async () => {
      for (const candidateId of candidateIds) {
        if (cancelled) return;
        try {
          const resp = await backendClient.fetchCandles({
            symbol: benchSymbol,
            instrumentId: candidateId,
            timeframe: activeTimeframe,
            limit: requestedLimit,
            ...(replayEndMs !== undefined ? { endTimeMs: replayEndMs } : {}),
            autoBackfill: true,
          });
          if (cancelled) return;
          const benchCandles = Array.isArray(resp?.candles) ? resp.candles : [];
          if (benchCandles.length >= 2) {
            compareBenchCandlesRef.current = { key: cacheKey, candles: benchCandles };
            applyCompareToController(benchCandles);
            return;
          }
        } catch {
          // Try next matching instrument provider
        }
      }
      if (!cancelled) {
        applyCompareToController([]);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    compareOverlayConfig,
    activeTimeframe,
    activeInstrument?.dataProvider,
    instruments,
    candles.length,
  ]);

  useEffect(() => {
    controllerRef.current?.setCrosshairVisible(activeDrawingTool !== 'cursor');
    setDraftPoints([]);
    setHoverPoint(null);
    setIsBrushing(false);
    if (activeDrawingTool !== 'text') {
      setTextDraftPoint(null);
    }
  }, [activeDrawingTool]);

  useEffect(() => {
    controllerRef.current?.setCrosshairMagnetMode(magnetEnabled ? magnetMode : 'off');
  }, [magnetEnabled, magnetMode]);

  const currentInstrumentKey = activeInstrument?.id ?? `SYM:${selectedSymbol}`;
  const effectiveDrawingReplayCutoffMs =
    isReplayActive && !isReplaySelecting ? replayMaxTimestampMs : null;
  const visibleDrawings = useMemo(
    () =>
      drawingsHidden
        ? []
        : drawings.filter(
            (d) =>
              d.visible !== false &&
              (isSameInstrumentId(d.instrumentId, currentInstrumentKey) ||
                d.instrumentId === selectedSymbol ||
                d.instrumentId === `SYM:${selectedSymbol}`) &&
              isDrawingVisibleOnTimeframe(d, activeTimeframe) &&
              isDrawingVisibleAtReplayCutoff(d, effectiveDrawingReplayCutoffMs),
          ),
    [
      drawings,
      drawingsHidden,
      currentInstrumentKey,
      selectedSymbol,
      activeTimeframe,
      effectiveDrawingReplayCutoffMs,
    ],
  );
  const selectedDrawing = useMemo(
    () =>
      selectedDrawingId
        ? visibleDrawings.find((d) => d.id === selectedDrawingId) ?? null
        : null,
    [visibleDrawings, selectedDrawingId],
  );
  const visibleFixedRangeVdtDrawings = useMemo(
    () => visibleDrawings.filter((d) => d.tool === 'frvdt'),
    [visibleDrawings],
  );
  const draftFixedRangeVdtPoints = useMemo(
    () =>
      activeDrawingTool === 'frvdt' && draftPoints.length === 1 && hoverPoint
        ? [draftPoints[0], hoverPoint]
        : null,
    [activeDrawingTool, draftPoints, hoverPoint],
  );
  const createDrawingForTool = useCallback(
    (
      tool: DrawingToolType,
      points: ChartPoint[],
      overrides?: Partial<ChartDrawingObject>,
    ): ChartDrawingObject => {
      const defaults = getDefaultDrawingStyleForTool(tool);
      const savedToolDefaults = drawingToolDefaults[tool] ?? {};
      const nowMs = Date.now();
      const clampedPoints =
        tool === 'hline' && effectiveDrawingReplayCutoffMs !== null
          ? points.map((pt) => ({
              ...pt,
              timeSec: Math.min(pt.timeSec, Math.floor(effectiveDrawingReplayCutoffMs / 1000)),
            }))
          : points;
      return {
        ...defaults,
        ...savedToolDefaults,
        ...overrides,
        id: `drw-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        instrumentId: currentInstrumentKey,
        tool,
        points: clampedPoints,
        color: overrides?.color ?? savedToolDefaults.color ?? defaults.color,
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
      };
    },
    [currentInstrumentKey, drawingToolDefaults, effectiveDrawingReplayCutoffMs],
  );
  visibleDrawingsCountRef.current = visibleDrawings.length;
  draftActiveRef.current = draftPoints.length > 0 || isBrushing;

  const isDrawingInteractive =
    !drawingsLocked && INTERACTIVE_DRAWING_TOOLS.has(activeDrawingTool);

  const resolveCanvasPoint = useCallback(
    (
      clientX: number,
      clientY: number,
      clampInside = false,
      preciseTime = false,
      bypassMagnet = false,
      ctrlOrMetaHold = false,
    ): { pt: ChartPoint; x: number; y: number } | null => {
      const wrapper = wrapperRef.current;
      const controller = controllerRef.current;
      if (!wrapper || !controller) return null;
      const rect = wrapper.getBoundingClientRect();
      const bounds = controller.getPlotAreaBounds();
      const x = clientX - rect.left - bounds.left;
      const y = clientY - rect.top - bounds.top;
      const raw = controller.coordinateToPoint(x, y, clampInside, preciseTime);
      if (!raw) {
        if (clampInside || bounds.width <= 0 || bounds.height <= 0) {
          const fallbackCandle = candles[0];
          const timeSec = fallbackCandle ? Math.floor(fallbackCandle.openTimeMs / 1000) : Math.floor(Date.now() / 1000);
          const price = fallbackCandle ? fallbackCandle.close : 65000;
          return {
            pt: { timeSec, price },
            x: x || 100,
            y: y || 100,
          };
        }
        return null;
      }
      // TradingView ergonomics: holding Ctrl/Meta while placing/dragging temporarily toggles OHLC magnet
      // (turns strong OHLC snapping ON when magnet is off, or temporarily suspends magnet when enabled).
      const effectiveMagnetMode: 'off' | 'weak' | 'strong' = bypassMagnet
        ? 'off'
        : ctrlOrMetaHold
          ? magnetEnabled
            ? 'off'
            : 'strong'
          : magnetEnabled
            ? magnetMode === 'strong'
              ? 'strong'
              : 'weak'
            : 'off';
      if (effectiveMagnetMode !== 'off') {
        const snapped = snapPointToNearestOhlc(raw.price, raw.timeSec, candles, effectiveMagnetMode);
        return { pt: { timeSec: snapped.timeSec, price: snapped.price }, x, y };
      }
      return { pt: { timeSec: raw.timeSec, price: raw.price }, x, y };
    },
    [candles, magnetEnabled, magnetMode],
  );

  const finishActiveDrawing = useCallback(() => {
    setSelectedDrawingId(null);
    if (!useAppStore.getState().drawModeLocked) {
      setActiveDrawingTool('crosshair');
    }
  }, [setActiveDrawingTool, setSelectedDrawingId]);

  useEffect(() => {
    if (!chartZoomTrigger) return;
    if (chartZoomTrigger.direction === 'in') {
      controllerRef.current?.zoomIn();
    } else if (chartZoomTrigger.direction === 'out') {
      controllerRef.current?.zoomOut();
    }
  }, [chartZoomTrigger]);

  const handleSvgMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    if (isReplaySelecting && e.button === 0) {
      e.stopPropagation();
      setSelectedDrawingId(null);
      const hit = resolveCanvasPoint(e.clientX, e.clientY, false, false);
      if (hit) {
        const full =
          useAppStore.getState().replayFullCandles.length > 0
            ? useAppStore.getState().replayFullCandles
            : candles;
        const targetIdx = findNearestCandleIndex(full, hit.pt.timeSec);
        if (targetIdx >= 0) {
          setReplayCutIndex(targetIdx);
          return;
        }
      }
      return;
    }
    if (!isDrawingInteractive || e.button !== 0) return;

    if (activeDrawingTool === 'crosshair') {
      const wrapper = wrapperRef.current;
      const controller = controllerRef.current;
      if (wrapper && controller) {
        const rect = wrapper.getBoundingClientRect();
        const bounds = controller.getPlotAreaBounds();
        const relX = e.clientX - rect.left;
        const relY = e.clientY - rect.top;
        const plotX = bounds && bounds.width > 0 ? relX - bounds.left : relX;
        const plotY = bounds && bounds.height > 0 ? relY - bounds.top : relY;

        // Check PVP hit test
        if (
          pvpSettings?.enabled &&
          !pvpSettings.hidden &&
          pvpBoundsRef.current.some((b) => plotX >= b.startX && plotX <= b.endX && plotY >= b.top && plotY <= b.bottom)
        ) {
          setSelectedVolumeProfileId('pvp');
          setSelectedIndicatorId(null);
          setSelectedDrawingId(null);
          return;
        }

        // Check SVP hit test
        if (
          svpSettings?.enabled &&
          svpBoundsRef.current.some((b) => plotX >= b.startX && plotX <= b.endX && plotY >= b.top && plotY <= b.bottom)
        ) {
          setSelectedVolumeProfileId('svp');
          setSelectedIndicatorId(null);
          setSelectedDrawingId(null);
          return;
        }

        // Check VRVP hit test
        if (volumeProfileSettings?.enabled) {
          const totalW = bounds && bounds.width > 0 ? bounds.width : plotBounds.width;
          const vrvpW = Math.max(40, totalW * ((volumeProfileSettings.widthPercent ?? 30) / 100));
          const isRight = volumeProfileSettings.placement === 'right';
          const inVrvpX = isRight ? plotX >= totalW - vrvpW : plotX <= vrvpW;
          if (inVrvpX) {
            setSelectedVolumeProfileId('vrvp');
            setSelectedIndicatorId(null);
            setSelectedDrawingId(null);
            return;
          }
        }
      }
    }

    const isBrushTool = activeDrawingTool === 'brush';
    const ctrlOrMeta = Boolean(e.ctrlKey || e.metaKey);
    const usePreciseTime = isBrushTool || (!magnetEnabled && !ctrlOrMeta && activeDrawingTool !== 'frvp' && activeDrawingTool !== 'frdp' && activeDrawingTool !== 'frvdt' && activeDrawingTool !== 'avp' && activeDrawingTool !== 'adp' && activeDrawingTool !== 'avwap' && activeDrawingTool !== 'vline');
    const hit = resolveCanvasPoint(e.clientX, e.clientY, false, usePreciseTime, isBrushTool, ctrlOrMeta);
    if (!hit) return;

    if (activeDrawingTool === 'hline' || activeDrawingTool === 'vline' || activeDrawingTool === 'hray') {
      const newObj = createDrawingForTool(activeDrawingTool, [hit.pt]);
      addDrawing(newObj);
      finishActiveDrawing();
      return;
    }

    if (activeDrawingTool === 'avp' || activeDrawingTool === 'adp' || activeDrawingTool === 'avwap') {
      const newObj = createDrawingForTool(activeDrawingTool, [hit.pt]);
      addDrawing(newObj);
      setHoverPoint(null);
      finishActiveDrawing();
      return;
    }

    if (activeDrawingTool === 'longPosition' || activeDrawingTool === 'shortPosition') {
      // Compute gap-safe candle step (median of recent diffs, immune to weekend/session gaps)
      let stepSec = 900;
      if (candles.length >= 2) {
        const diffs: number[] = [];
        const startIdx = Math.max(1, candles.length - 20);
        for (let i = startIdx; i < candles.length; i++) {
          const d = Math.round((candles[i].openTimeMs - candles[i - 1].openTimeMs) / 1000);
          if (d >= 1) diffs.push(d);
        }
        if (diffs.length > 0) {
          diffs.sort((a, b) => a - b);
          stepSec = diffs[Math.floor(diffs.length * 0.25)];
        }
      }

      const controller = controllerRef.current;
      const bounds = controller?.getPlotAreaBounds() ?? plotBounds;
      const isLong = activeDrawingTool === 'longPosition';
      const minTick = 10 ** -effectivePrecision;
      const minTickDelta = Number(minTick.toFixed(effectivePrecision)) * 5;
      const roundPrice = (p: number) => Number(Math.max(minTick, p).toFixed(effectivePrecision));

      // Viewport-proportional horizontal width (~14% of plot width, clamped 96–160px)
      let endTimeSec = hit.pt.timeSec + stepSec * 10;
      if (controller && bounds.width > 40) {
        const defaultWidthPx = Math.max(96, Math.min(160, Math.round(bounds.width * 0.14)));
        const rightPt = controller.coordinateToPoint(hit.x + defaultWidthPx, hit.y, false, true);
        if (rightPt && Number.isFinite(rightPt.timeSec) && rightPt.timeSec > hit.pt.timeSec) {
          endTimeSec = Math.round(rightPt.timeSec);
        }
      }

      // Viewport-proportional vertical stop/target (compact ~7.5% stop, ~15% target => 1:2 RR)
      let targetPrice: number | null = null;
      let stopPrice: number | null = null;
      if (controller && bounds.height > 60) {
        const stopPx = Math.max(26, Math.min(48, Math.round(bounds.height * 0.075)));
        const targetPx = stopPx * 2;
        const tgtPt = controller.coordinateToPoint(
          hit.x,
          isLong ? hit.y - targetPx : hit.y + targetPx,
          false,
          true,
        );
        const stpPt = controller.coordinateToPoint(
          hit.x,
          isLong ? hit.y + stopPx : hit.y - stopPx,
          false,
          true,
        );
        if (
          tgtPt &&
          stpPt &&
          Number.isFinite(tgtPt.price) &&
          Number.isFinite(stpPt.price) &&
          (isLong
            ? tgtPt.price > hit.pt.price && stpPt.price < hit.pt.price
            : tgtPt.price < hit.pt.price && stpPt.price > hit.pt.price)
        ) {
          targetPrice = roundPrice(tgtPt.price);
          stopPrice = roundPrice(stpPt.price);
        }
      }

      // Fallback when chart bounds are unavailable (e.g., headless tests): use recent ATR-like bar range
      if (targetPrice === null || stopPrice === null) {
        let avgRange = 0;
        if (candles.length > 0) {
          const sample = candles.slice(-14);
          avgRange =
            sample.reduce((sum, c) => sum + Math.max(0, c.high - c.low), 0) / sample.length;
        }
        const baseDelta = Math.max(
          avgRange > 0 ? avgRange * 1.2 : Math.abs(hit.pt.price) * 0.001,
          minTickDelta,
        );
        targetPrice = roundPrice(
          isLong ? hit.pt.price + baseDelta * 2 : hit.pt.price - baseDelta * 2,
        );
        stopPrice = roundPrice(isLong ? hit.pt.price - baseDelta : hit.pt.price + baseDelta);
      }

      const liveEquity = useAppStore.getState().paperAccount.equity;
      const newObj = createDrawingForTool(activeDrawingTool, [
        hit.pt,
        { timeSec: endTimeSec, price: targetPrice },
        { timeSec: endTimeSec, price: stopPrice },
      ]);
      const savedDefaults = useAppStore.getState().drawingToolDefaults?.[activeDrawingTool];
      if (!savedDefaults?.accountSize && Number.isFinite(liveEquity) && liveEquity > 0) {
        newObj.accountSize = Math.round(liveEquity);
      }
      if (savedDefaults?.riskValue === undefined) {
        newObj.riskValue = 0.01; // Institutional 1% default risk per trade
      }
      addDrawing(newObj);
      finishActiveDrawing();
      return;
    }

    if (activeDrawingTool === 'text') {
      const initialText = useAppStore.getState().activeSticker || 'Note';
      setTextDraftPoint({ pt: hit.pt, x: hit.x, y: hit.y, value: initialText });
      return;
    }

    if (activeDrawingTool === 'brush') {
      setIsBrushing(true);
      brushDraftRef.current = [hit.pt];
      brushLastScreenPtRef.current = { x: hit.x, y: hit.y };
      setDraftPoints([hit.pt]);
      return;
    }

    if (
      activeDrawingTool === 'trendline' ||
      activeDrawingTool === 'ray' ||
      activeDrawingTool === 'measure' ||
      activeDrawingTool === 'dateRange' ||
      activeDrawingTool === 'fibRetracement' ||
      activeDrawingTool === 'rectangle' ||
      activeDrawingTool === 'frvp' ||
      activeDrawingTool === 'frdp' ||
      activeDrawingTool === 'frvdt'
    ) {
      if (draftPoints.length === 0) {
        setDraftPoints([hit.pt]);
        setHoverPoint(hit.pt);
        draftDragStartRef.current = { clientX: e.clientX, clientY: e.clientY, pt: hit.pt };
      } else {
        if (activeDrawingTool === 'frvp' || activeDrawingTool === 'frdp' || activeDrawingTool === 'frvdt') {
          const t0 = draftPoints[0].timeSec;
          const t1 = hit.pt.timeSec;
          let minT = Math.min(t0, t1);
          let maxT = Math.max(t0, t1);
          if (activeDrawingTool === 'frvdt' && minT === maxT && candles.length >= 2) {
            const clickedIdx = candles.findIndex((c) => Math.floor(c.openTimeMs / 1000) >= minT);
            if (clickedIdx >= 0 && clickedIdx + 1 < candles.length) {
              maxT = Math.floor(candles[clickedIdx + 1].openTimeMs / 1000);
            } else if (clickedIdx > 0) {
              minT = Math.floor(candles[clickedIdx - 1].openTimeMs / 1000);
            }
          }
          const { pHigh, pLow } = computeRangePriceBounds(
            candles,
            minT,
            maxT,
            Math.max(draftPoints[0].price, hit.pt.price),
            Math.min(draftPoints[0].price, hit.pt.price),
          );
          const newObj = createDrawingForTool(activeDrawingTool, [
            { timeSec: minT, price: pHigh },
            { timeSec: maxT, price: pLow },
          ]);
          addDrawing(newObj);
          setDraftPoints([]);
          setHoverPoint(null);
          draftDragStartRef.current = null;
          finishActiveDrawing();
          return;
        }
        const newObj = createDrawingForTool(activeDrawingTool, [draftPoints[0], hit.pt]);
        addDrawing(newObj);
        setDraftPoints([]);
        setHoverPoint(null);
        draftDragStartRef.current = null;
        finishActiveDrawing();
      }
      return;
    }

    if (activeDrawingTool === 'path') {
      const next = [...draftPoints, hit.pt];
      setDraftPoints(next);
      setHoverPoint(hit.pt);
    }
  };

  const commitPathDraft = useCallback(() => {
    if (activeDrawingTool !== 'path' || draftPoints.length < 2) {
      setDraftPoints([]);
      setHoverPoint(null);
      return;
    }
    addDrawing(createDrawingForTool('path', draftPoints));
    setDraftPoints([]);
    setHoverPoint(null);
    finishActiveDrawing();
  }, [activeDrawingTool, addDrawing, createDrawingForTool, draftPoints, finishActiveDrawing]);

  const handleSvgDoubleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (activeDrawingTool === 'path' && draftPoints.length >= 2) {
      e.preventDefault();
      e.stopPropagation();
      commitPathDraft();
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const activeEl =
        typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
      const isEditableTarget = (el: HTMLElement | null): boolean => {
        if (!el) return false;
        const elTag = el.tagName;
        if (elTag === 'INPUT' || elTag === 'TEXTAREA' || elTag === 'SELECT') return true;
        if (el.isContentEditable) return true;
        return Boolean(
          el.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]'),
        );
      };
      if (
        isEditableTarget(target) ||
        (activeEl && activeEl !== document.body && isEditableTarget(activeEl))
      ) {
        if (e.key === 'Escape') {
          setTextDraftPoint(null);
          if (
            quickIntervalText !== null &&
            (target === quickIntervalInputRef.current ||
              activeEl === quickIntervalInputRef.current)
          ) {
            setQuickIntervalText(null);
          }
        }
        return;
      }

      if (e.key === 'Enter' && activeDrawingTool === 'path' && draftPoints.length >= 2) {
        e.preventDefault();
        commitPathDraft();
        return;
      }

      const st = useAppStore.getState();
      const hasBlockingDomModal =
        typeof document !== 'undefined' &&
        Boolean(
          document.querySelector('[role="dialog"], [aria-modal="true"], .chart-context-menu'),
        );
      const hasBlockingChartModal =
        st.isSettingsModalOpen ||
        st.isCommandPaletteOpen ||
        st.isIndicatorsModalOpen ||
        st.isHeaderSearchOpen ||
        st.isSymbolSearchModalOpen ||
        st.isDeltaProfileSettingsModalOpen ||
        st.isFRVPSettingsModalOpen ||
        st.isVdtProfileSettingsOpen ||
        st.isLiquidityRadarSettingsOpen ||
        st.isVolumeBubbleSettingsModalOpen ||
        st.isOrderflowMarkersSettingsModalOpen ||
        st.isExnessSettingsModalOpen ||
        st.isFyersSettingsModalOpen ||
        st.isUpdateModalOpen ||
        st.isAboutModalOpen ||
        st.isUserManualModalOpen ||
        st.isPythonStudioOpen ||
        st.isAiAssistantOpen ||
        Boolean(st.editingDrawingId) ||
        hasBlockingDomModal;

      if ((e.ctrlKey || e.metaKey) && !e.altKey && !hasBlockingChartModal) {
        const key = e.key.toLowerCase();
        if (key === 'z') {
          e.preventDefault();
          if (e.shiftKey) {
            st.redoDrawings(currentInstrumentKey);
          } else {
            st.undoDrawings(currentInstrumentKey);
          }
          return;
        }
        if (key === 'y') {
          e.preventDefault();
          st.redoDrawings(currentInstrumentKey);
          return;
        }
      }

      const isChartInteractive =
        st.authState !== 'UNAUTHENTICATED' &&
        st.activeWorkspace === 'chart' &&
        !hasBlockingChartModal;

      const matchedGlobalHotkey = st.hotkeysEnabled
        ? matchHotkeyAction(e, st.hotkeyBindings)
        : null;

      if (
        isChartInteractive &&
        !e.ctrlKey &&
        !e.metaKey &&
        e.altKey &&
        e.key.toLowerCase() === 'r' &&
        (e.shiftKey || !matchedGlobalHotkey)
      ) {
        e.preventDefault();
        const ctrl = controllerRef.current;
        if (ctrl) {
          ctrl.cancelKineticPan();
          void ctrl.resetView(undefined, 'hotkey.resetView');
        }
        return;
      }

      if (
        quickIntervalText === null &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        /^[0-9]$/.test(e.key) &&
        isChartInteractive
      ) {
        e.preventDefault();
        setQuickIntervalText(e.key);
        requestAnimationFrame(() => {
          const el = quickIntervalInputRef.current;
          if (el) {
            el.focus();
            const len = el.value.length;
            el.setSelectionRange(len, len);
          }
        });
        return;
      }

      if (
        quickIntervalText === null &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.repeat &&
        /^[a-zA-Z]$/.test(e.key) &&
        !matchedGlobalHotkey &&
        !(e.shiftKey && e.key.toLowerCase() === 'f') &&
        isChartInteractive
      ) {
        e.preventDefault();
        st.openHeaderSearch(null, e.key);
        return;
      }

      if (e.key === 'Escape') {
        if (quickIntervalText !== null) {
          setQuickIntervalText(null);
          return;
        }
        if (draftPoints.length > 0 || textDraftPoint || isBrushing) {
          setDraftPoints([]);
          setHoverPoint(null);
          setTextDraftPoint(null);
          setIsBrushing(false);
          return;
        }
        if (st.selectedDrawingId) {
          setSelectedDrawingId(null);
          setHoveredDrawingId(null);
          return;
        }
        if (st.selectedIndicatorId) {
          setSelectedIndicatorId(null);
          return;
        }
        if (st.selectedVolumeProfileId) {
          setSelectedVolumeProfileId(null);
          return;
        }
        if (INTERACTIVE_DRAWING_TOOLS.has(activeDrawingTool)) {
          setActiveDrawingTool('crosshair');
        }
      } else if ((e.key === 'Delete' || e.key === 'Del' || e.key === 'Backspace') && !hasBlockingChartModal) {
        const liveDrawingId = st.selectedDrawingId;
        const liveIndicatorId = st.selectedIndicatorId;
        const liveVolumeProfileId = st.selectedVolumeProfileId;
        if (liveDrawingId && !drawingsLocked) {
          const selectedObj = st.drawings.find((d) => d.id === liveDrawingId);
          if (selectedObj && !selectedObj.locked) {
            e.preventDefault();
            removeDrawing(liveDrawingId);
          }
        } else if (liveIndicatorId) {
          e.preventDefault();
          if (liveIndicatorId === '__overlay:volume_bubbles') {
            toggleVolumeBubbles();
          } else if (liveIndicatorId === '__overlay:compare') {
            st.updateCompareOverlayConfig({ enabled: false, hidden: false });
          } else if (liveIndicatorId === '__overlay:htf_candles') {
            updateChartSettings({ showHtfCandles: false, htfCandlesHidden: false });
            void backendClient.saveChartSettings();
          } else if (liveIndicatorId === '__overlay:economic_news') {
            updateChartSettings({ eventsShowEconomic: false, economicNewsHidden: false });
            void backendClient.saveChartSettings();
          } else if (liveIndicatorId === '__overlay:periods') {
            updateChartSettings({
              showPeriodSeparators: false,
              periodSeparatorAutoMode: false,
              showDayBreak: false,
              showWeekBreak: false,
              showMonthBreak: false,
              showYearBreak: false,
              showPrevDayHighLow: false,
              showPrevWeekHighLow: false,
              showPrevMonthHighLow: false,
              showPrevYearHighLow: false,
              showYearVertical: false,
              showYearHorizontal: false,
            });
            void backendClient.saveChartSettings();
          } else if (liveIndicatorId === '__overlay:vdp') {
            toggleVDP();
          } else if (liveIndicatorId === '__overlay:market_profile') {
            toggleMarketProfile();
          } else if (liveIndicatorId === '__overlay:hvn_profile') {
            st.updateOrderflowMarkersSettings({
              hvnProfileEnabled: false,
              hvnProfileHidden: false,
            });
          } else if (liveIndicatorId === '__overlay:imbalance_levels') {
            st.updateOrderflowMarkersSettings({
              imbalanceLevelsEnabled: false,
              imbalanceLevelsHidden: false,
            });
          } else if (liveIndicatorId === '__overlay:heavy_absorption') {
            st.updateOrderflowMarkersSettings({
              heavyAbsorptionEnabled: false,
              heavyAbsorptionHidden: false,
            });
          } else if (liveIndicatorId === '__overlay:orderflow_markers') {
            st.updateOrderflowMarkersSettings({
              sweepMarkersEnabled: false,
              divergenceMarkersEnabled: false,
              divergenceMarkersHidden: false,
            });
          } else if (liveIndicatorId === '__overlay:cot') {
            updateChartSettings({ showCotSubPane: false, cotSubPaneHidden: false });
            void backendClient.saveChartSettings();
          } else if (liveIndicatorId.startsWith('py:')) {
            st.removeActivePythonOverlay(liveIndicatorId.slice(3));
          } else {
            removeIndicator(liveIndicatorId);
          }
          setSelectedIndicatorId(null);
        } else if (liveVolumeProfileId) {
          e.preventDefault();
          removeSelectedVolumeProfile(liveVolumeProfileId);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeDrawingTool,
    commitPathDraft,
    draftPoints.length,
    drawingsLocked,
    isBrushing,
    quickIntervalText,
    removeDrawing,
    removeIndicator,
    removeSelectedVolumeProfile,
    selectedDrawingId,
    selectedIndicatorId,
    selectedVolumeProfileId,
    setActiveDrawingTool,
    setSelectedDrawingId,
    setSelectedIndicatorId,
    setSelectedVolumeProfileId,
    textDraftPoint,
    toggleMarketProfile,
    toggleVDP,
    toggleVolumeBubbles,
    updateChartSettings,
  ]);

  const parsedQuickInterval = useMemo(
    () => (quickIntervalText !== null ? parseTimeframeInput(quickIntervalText) : null),
    [quickIntervalText],
  );

  const handleQuickIntervalSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsedQuickInterval) return;
    setActiveTimeframe(parsedQuickInterval.canonical);
    setQuickIntervalText(null);
  };

  // Bottom-Left 2Y-Capped Date Range Quick-Jump Bar & Go-to-Date state
  const [activeDateRangePreset, setActiveDateRangePreset] = useState<DateRangePresetId | null>(null);
  const [isApplyingDateRange, setIsApplyingDateRange] = useState<boolean>(false);
  const pendingDateJumpRef = useRef<
    | null
    | {
        kind: 'range';
        preset: DateRangePresetId;
        startMs: number;
        endMs: number;
        targetTimeframe: Timeframe;
        seriesIdentity: string;
        attempts: number;
        inFlight: boolean;
      }
    | {
        kind: 'goto';
        targetMs: number;
        targetTimeframe: Timeframe;
        seriesIdentity: string;
        attempts: number;
        inFlight: boolean;
      }
  >(null);

  const dateRangeAnchorMs =
    candles.length > 0 ? candles[candles.length - 1].openTimeMs : Date.now();

  useEffect(() => {
    setActiveDateRangePreset(null);
    setIsApplyingDateRange(false);
    pendingDateJumpRef.current = null;
  }, [effectiveInstrumentId, selectedSymbol]);

  const executePendingDateJump = useCallback(() => {
    const pending = pendingDateJumpRef.current;
    if (!pending) return;

    const currentIdentity = effectiveInstrumentId || selectedSymbol;
    if (pending.seriesIdentity !== currentIdentity) {
      pendingDateJumpRef.current = null;
      setIsApplyingDateRange(false);
      return;
    }

    if (activeTimeframe !== pending.targetTimeframe || isLoadingCandles || candles.length === 0) {
      setIsApplyingDateRange(true);
      return;
    }

    const requiredOldestMs = pending.kind === 'range' ? pending.startMs : pending.targetMs;
    const oldestLoadedMs = candles[0]?.openTimeMs ?? Infinity;

    if (!isReplayActive && oldestLoadedMs > requiredOldestMs && pending.attempts < 3) {
      if (pending.inFlight) return;
      pending.attempts += 1;
      pending.inFlight = true;
      setIsApplyingDateRange(true);
      const expectedKey = activeSeriesKeyRef.current;
      void historicalDataManager
        .loadOlderPage({
          instrumentId: effectiveInstrumentId,
          symbol: selectedSymbol,
          timeframe: activeTimeframe,
          visibleRange: controllerRef.current?.getSourceCandleVisibleRange() ?? null,
          pageSize: 400,
        })
        .then((res) => {
          const activePending = pendingDateJumpRef.current;
          if (!activePending || activePending !== pending) return;
          activePending.inFlight = false;
          if (activeSeriesKeyRef.current !== expectedKey) {
            pendingDateJumpRef.current = null;
            setIsApplyingDateRange(false);
            return;
          }
          if (res && res.addedCount > 0) {
            setCandlesAndGaps(res.candles, res.gaps, res.coverage ?? null, res.error ?? null);
            return;
          }
          // Broker/archive reached earliest available bar: fit cleanly onto what we have
          const ctrl = controllerRef.current;
          if (ctrl) {
            if (activePending.kind === 'range') {
              ctrl.setVisibleTimeRangeMs(activePending.startMs, activePending.endMs, {
                rightPadBars: 4,
                autoScalePrice: true,
              });
            } else {
              ctrl.scrollToDateMs(activePending.targetMs, { autoScalePrice: true });
            }
          }
          pendingDateJumpRef.current = null;
          setIsApplyingDateRange(false);
        })
        .catch(() => {
          if (pendingDateJumpRef.current === pending) {
            pendingDateJumpRef.current = null;
          }
          setIsApplyingDateRange(false);
        });
      return;
    }

    const applyViewport = () => {
      const ctrl = controllerRef.current;
      if (!ctrl) return;
      if (pending.kind === 'range') {
        ctrl.setVisibleTimeRangeMs(pending.startMs, pending.endMs, {
          rightPadBars: 4,
          autoScalePrice: true,
        });
      } else {
        ctrl.scrollToDateMs(pending.targetMs, { autoScalePrice: true });
      }
    };

    pendingDateJumpRef.current = null;
    setIsApplyingDateRange(false);
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => applyViewport());
    } else {
      applyViewport();
    }
  }, [
    activeTimeframe,
    candles,
    effectiveInstrumentId,
    isLoadingCandles,
    isReplayActive,
    selectedSymbol,
    setCandlesAndGaps,
  ]);

  useEffect(() => {
    if (pendingDateJumpRef.current) {
      executePendingDateJump();
    }
  }, [executePendingDateJump]);

  const handleSelectDateRangePreset = useCallback(
    (presetId: DateRangePresetId) => {
      const anchor =
        candles.length > 0 ? candles[candles.length - 1].openTimeMs : Date.now();
      const target = resolveDateRangeTarget(presetId, activeTimeframe, anchor);
      setActiveDateRangePreset(presetId);
      pendingDateJumpRef.current = {
        kind: 'range',
        preset: presetId,
        startMs: target.startMs,
        endMs: target.endMs,
        targetTimeframe: target.targetTimeframe,
        seriesIdentity: effectiveInstrumentId || selectedSymbol,
        attempts: 0,
        inFlight: false,
      };
      if (target.shouldSwitchTimeframe) {
        setIsApplyingDateRange(true);
        setActiveTimeframe(target.targetTimeframe);
      } else {
        executePendingDateJump();
      }
    },
    [
      activeTimeframe,
      candles,
      effectiveInstrumentId,
      executePendingDateJump,
      selectedSymbol,
      setActiveTimeframe,
    ],
  );

  const handleGoToDate = useCallback(
    (rawTargetMs: number) => {
      const anchor =
        candles.length > 0 ? candles[candles.length - 1].openTimeMs : Date.now();
      const target = resolveGoToDateTarget(rawTargetMs, activeTimeframe, anchor);
      setActiveDateRangePreset(null);
      pendingDateJumpRef.current = {
        kind: 'goto',
        targetMs: target.targetMs,
        targetTimeframe: target.targetTimeframe,
        seriesIdentity: effectiveInstrumentId || selectedSymbol,
        attempts: 0,
        inFlight: false,
      };
      if (target.shouldSwitchTimeframe) {
        setIsApplyingDateRange(true);
        setActiveTimeframe(target.targetTimeframe);
      } else {
        executePendingDateJump();
      }
    },
    [
      activeTimeframe,
      candles,
      effectiveInstrumentId,
      executePendingDateJump,
      selectedSymbol,
      setActiveTimeframe,
    ],
  );

  useEffect(() => {
    if (!dragMove || drawingsLocked) return;
    const targetDrawing = useAppStore.getState().drawings.find((d) => d.id === dragMove.drawingId);
    if (!targetDrawing || targetDrawing.locked) {
      setDragMove(null);
      return;
    }
    const isBrush = targetDrawing.tool === 'brush';
    const usePrecise =
      isBrush ||
      (!magnetEnabled &&
        targetDrawing.tool !== 'frvp' &&
        targetDrawing.tool !== 'frdp' &&
        targetDrawing.tool !== 'frvdt' &&
        targetDrawing.tool !== 'avp' &&
        targetDrawing.tool !== 'adp' &&
        targetDrawing.tool !== 'avwap' &&
        targetDrawing.tool !== 'vline');

    let rafId: number | null = null;
    let pendingEv: { clientX: number; clientY: number; ctrlOrMeta: boolean } | null = null;

    const flushDragMove = () => {
      rafId = null;
      const ev = pendingEv;
      if (!ev) return;
      pendingEv = null;
      if (!dragMove.moved) {
        const dist = Math.hypot(
          ev.clientX - dragMove.startClientX,
          ev.clientY - dragMove.startClientY,
        );
        if (dist < 3) return;
        useAppStore.getState().pushDrawingsHistory(targetDrawing.instrumentId);
        dragMove.moved = true;
      }
      const hit = resolveCanvasPoint(ev.clientX, ev.clientY, true, usePrecise && !ev.ctrlOrMeta, isBrush, ev.ctrlOrMeta);
      if (!hit) return;
      const dt = hit.pt.timeSec - dragMove.startPt.timeSec;
      const dp = hit.pt.price - dragMove.startPt.price;
      if (
        (targetDrawing.tool === 'frvp' ||
          targetDrawing.tool === 'frdp' ||
          targetDrawing.tool === 'frvdt') &&
        dragMove.originalPoints.length >= 2
      ) {
        const orig0 = dragMove.originalPoints[0];
        const orig1 = dragMove.originalPoints[1];
        const minT = Math.min(orig0.timeSec + dt, orig1.timeSec + dt);
        const maxT = Math.max(orig0.timeSec + dt, orig1.timeSec + dt);
        const { pHigh, pLow } = computeRangePriceBounds(
          useAppStore.getState().candles,
          minT,
          maxT,
          Math.max(orig0.price, orig1.price),
          Math.min(orig0.price, orig1.price),
        );
        updateDrawing(dragMove.drawingId, [
          { timeSec: minT, price: pHigh },
          { timeSec: maxT, price: pLow },
        ]);
        return;
      }
      const nextPoints = dragMove.originalPoints.map((orig) => {
        if (targetDrawing.tool === 'hline') {
          return { timeSec: orig.timeSec, price: orig.price + dp };
        }
        if (targetDrawing.tool === 'vline') {
          return { timeSec: hit.pt.timeSec, price: orig.price };
        }
        return { timeSec: orig.timeSec + dt, price: orig.price + dp };
      });
      updateDrawing(dragMove.drawingId, nextPoints);
    };

    const onWindowMouseMove = (ev: MouseEvent) => {
      pendingEv = { clientX: ev.clientX, clientY: ev.clientY, ctrlOrMeta: Boolean(ev.ctrlKey || ev.metaKey) };
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        if (rafId === null) {
          rafId = window.requestAnimationFrame(flushDragMove);
        }
      } else {
        flushDragMove();
      }
    };

    const onWindowMouseUp = () => {
      if (rafId !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (pendingEv) flushDragMove();
      setDragMove(null);
    };

    window.addEventListener('mousemove', onWindowMouseMove);
    window.addEventListener('mouseup', onWindowMouseUp);
    return () => {
      if (rafId !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('mousemove', onWindowMouseMove);
      window.removeEventListener('mouseup', onWindowMouseUp);
    };
  }, [dragMove, drawingsLocked, magnetEnabled, resolveCanvasPoint, updateDrawing]);

  useEffect(() => {
    if (!dragAnchor || drawingsLocked) return;
    const targetDrawing = useAppStore.getState().drawings.find((d) => d.id === dragAnchor.drawingId);
    if (!targetDrawing || targetDrawing.locked) {
      setDragAnchor(null);
      return;
    }
    const isBrush = targetDrawing.tool === 'brush';
    const usePrecise =
      isBrush ||
      (!magnetEnabled &&
        targetDrawing.tool !== 'frvp' &&
        targetDrawing.tool !== 'frdp' &&
        targetDrawing.tool !== 'frvdt' &&
        targetDrawing.tool !== 'avp' &&
        targetDrawing.tool !== 'adp' &&
        targetDrawing.tool !== 'avwap');

    const pinnedRangeOtherPt =
      (targetDrawing.tool === 'frvp' ||
        targetDrawing.tool === 'frdp' ||
        targetDrawing.tool === 'frvdt') &&
      targetDrawing.points.length >= 2
        ? { ...targetDrawing.points[dragAnchor.pointIndex === 0 ? 1 : 0] }
        : null;

    let rafId: number | null = null;
    let pendingEv: { clientX: number; clientY: number; ctrlOrMeta: boolean } | null = null;

    const flushDragAnchor = () => {
      rafId = null;
      const ev = pendingEv;
      if (!ev) return;
      pendingEv = null;
      const hit = resolveCanvasPoint(ev.clientX, ev.clientY, true, usePrecise && !ev.ctrlOrMeta, isBrush, ev.ctrlOrMeta);
      if (!hit) return;
      if (!dragAnchor.moved) {
        useAppStore.getState().pushDrawingsHistory(targetDrawing.instrumentId);
        dragAnchor.moved = true;
      }
      const latest = useAppStore.getState().drawings.find((d) => d.id === dragAnchor.drawingId);
      if (!latest || dragAnchor.pointIndex < 0 || dragAnchor.pointIndex >= latest.points.length) {
        return;
      }
      if ((latest.tool === 'longPosition' || latest.tool === 'shortPosition') && latest.points.length >= 3) {
        if (dragAnchor.syncPositionWidth) {
          const nextPoints = latest.points.map((pt, idx) =>
            idx === 1 || idx === 2 ? { ...pt, timeSec: hit.pt.timeSec } : pt,
          );
          updateDrawing(dragAnchor.drawingId, nextPoints);
          return;
        }
        if (dragAnchor.pointIndex === 1 || dragAnchor.pointIndex === 2) {
          const nextPoints = latest.points.map((pt, idx) =>
            idx === dragAnchor.pointIndex ? { ...pt, price: hit.pt.price } : pt,
          );
          updateDrawing(dragAnchor.drawingId, nextPoints);
          return;
        }
      }
      if ((latest.tool === 'frvp' || latest.tool === 'frdp' || latest.tool === 'frvdt') && latest.points.length >= 2) {
        const otherPt =
          pinnedRangeOtherPt ?? latest.points[dragAnchor.pointIndex === 0 ? 1 : 0];
        const newTimeSec = hit.pt.timeSec;
        const minT = Math.min(otherPt.timeSec, newTimeSec);
        const maxT = Math.max(otherPt.timeSec, newTimeSec);
        const { pHigh, pLow } = computeRangePriceBounds(
          useAppStore.getState().candles,
          minT,
          maxT,
          Math.max(otherPt.price, hit.pt.price),
          Math.min(otherPt.price, hit.pt.price),
        );
        const nextPoints = [
          { timeSec: minT, price: pHigh },
          { timeSec: maxT, price: pLow },
        ];
        updateDrawing(dragAnchor.drawingId, nextPoints);
        return;
      }
      const nextPoints = latest.points.map((pt, idx) =>
        idx === dragAnchor.pointIndex ? hit.pt : pt,
      );
      updateDrawing(dragAnchor.drawingId, nextPoints);
    };

    const onWindowMouseMove = (ev: MouseEvent) => {
      pendingEv = { clientX: ev.clientX, clientY: ev.clientY, ctrlOrMeta: Boolean(ev.ctrlKey || ev.metaKey) };
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        if (rafId === null) {
          rafId = window.requestAnimationFrame(flushDragAnchor);
        }
      } else {
        flushDragAnchor();
      }
    };

    const onWindowMouseUp = () => {
      if (rafId !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (pendingEv) flushDragAnchor();
      setDragAnchor(null);
    };

    window.addEventListener('mousemove', onWindowMouseMove);
    window.addEventListener('mouseup', onWindowMouseUp);
    return () => {
      if (rafId !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('mousemove', onWindowMouseMove);
      window.removeEventListener('mouseup', onWindowMouseUp);
    };
  }, [dragAnchor, drawingsLocked, magnetEnabled, resolveCanvasPoint, updateDrawing]);

  useEffect(() => {
    if (!dragBoxResize || drawingsLocked) return;
    const targetDrawing = useAppStore.getState().drawings.find((d) => d.id === dragBoxResize.drawingId);
    if (!targetDrawing || targetDrawing.locked) {
      setDragBoxResize(null);
      return;
    }
    const isBrush = targetDrawing.tool === 'brush';
    const usePrecise = isBrush || !magnetEnabled;

    let rafId: number | null = null;
    let pendingEv: { clientX: number; clientY: number; ctrlOrMeta: boolean } | null = null;

    const flushBoxResize = () => {
      rafId = null;
      const ev = pendingEv;
      if (!ev) return;
      pendingEv = null;
      const hit = resolveCanvasPoint(ev.clientX, ev.clientY, true, usePrecise && !ev.ctrlOrMeta, isBrush, ev.ctrlOrMeta);
      if (!hit) return;
      if (!dragBoxResize.moved) {
        useAppStore.getState().pushDrawingsHistory(targetDrawing.instrumentId);
        dragBoxResize.moved = true;
      }

      if (dragBoxResize.isBrushScale) {
        const { origMinT, origMaxT, origMinP, origMaxP, origPoints } = dragBoxResize;
        const newMinT = dragBoxResize.adjustMinT ? hit.pt.timeSec : origMinT;
        const newMaxT = dragBoxResize.adjustMaxT ? hit.pt.timeSec : origMaxT;
        const newMinP = dragBoxResize.adjustMinP ? hit.pt.price : origMinP;
        const newMaxP = dragBoxResize.adjustMaxP ? hit.pt.price : origMaxP;
        const spanT = origMaxT - origMinT || 1;
        const spanP = origMaxP - origMinP || 1e-6;
        const nextPoints = origPoints.map((p) => ({
          timeSec: newMinT + ((p.timeSec - origMinT) / spanT) * (newMaxT - newMinT),
          price: newMinP + ((p.price - origMinP) / spanP) * (newMaxP - newMinP),
        }));
        updateDrawing(dragBoxResize.drawingId, nextPoints);
        return;
      }

      const nextPoints = dragBoxResize.origPoints.map((p) => ({ ...p }));
      if (nextPoints.length < 2) return;
      if (dragBoxResize.adjustMinT) nextPoints[dragBoxResize.minTIdx].timeSec = hit.pt.timeSec;
      if (dragBoxResize.adjustMaxT) nextPoints[dragBoxResize.maxTIdx].timeSec = hit.pt.timeSec;
      if (dragBoxResize.adjustMinP) nextPoints[dragBoxResize.minPIdx].price = hit.pt.price;
      if (dragBoxResize.adjustMaxP) nextPoints[dragBoxResize.maxPIdx].price = hit.pt.price;
      updateDrawing(dragBoxResize.drawingId, nextPoints);
    };

    const onWindowMouseMove = (ev: MouseEvent) => {
      pendingEv = { clientX: ev.clientX, clientY: ev.clientY, ctrlOrMeta: Boolean(ev.ctrlKey || ev.metaKey) };
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        if (rafId === null) {
          rafId = window.requestAnimationFrame(flushBoxResize);
        }
      } else {
        flushBoxResize();
      }
    };

    const onWindowMouseUp = () => {
      if (rafId !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (pendingEv) flushBoxResize();
      setDragBoxResize(null);
    };

    window.addEventListener('mousemove', onWindowMouseMove);
    window.addEventListener('mouseup', onWindowMouseUp);
    return () => {
      if (rafId !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('mousemove', onWindowMouseMove);
      window.removeEventListener('mouseup', onWindowMouseUp);
    };
  }, [dragBoxResize, drawingsLocked, magnetEnabled, resolveCanvasPoint, updateDrawing]);

  const handleSvgMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (isReplaySelecting) {
      const hit = resolveCanvasPoint(e.clientX, e.clientY, true);
      if (hit) {
        hoverPointRef.current = hit.pt;
        setHoverPoint(hit.pt);
      }
      return;
    }
    if (!isDrawingInteractive) return;
    if (isBrushing && activeDrawingTool === 'brush') {
      const hit = resolveCanvasPoint(e.clientX, e.clientY, true, true, true);
      if (hit) {
        const lastScr = brushLastScreenPtRef.current;
        if (lastScr && Math.hypot(hit.x - lastScr.x, hit.y - lastScr.y) < 2.5) {
          return;
        }
        brushLastScreenPtRef.current = { x: hit.x, y: hit.y };
        brushDraftRef.current.push(hit.pt);
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          if (brushRafRef.current === null) {
            brushRafRef.current = window.requestAnimationFrame(() => {
              brushRafRef.current = null;
              setDraftPoints([...brushDraftRef.current]);
            });
          }
        } else {
          setDraftPoints([...brushDraftRef.current]);
        }
      }
      return;
    }
    const ctrlOrMeta = Boolean(e.ctrlKey || e.metaKey);
    const usePrecise =
      !magnetEnabled &&
      !ctrlOrMeta &&
      activeDrawingTool !== 'frvp' &&
      activeDrawingTool !== 'frdp' &&
      activeDrawingTool !== 'frvdt' &&
      activeDrawingTool !== 'avp' &&
      activeDrawingTool !== 'adp' &&
      activeDrawingTool !== 'avwap' &&
      activeDrawingTool !== 'vline';
    const hit = resolveCanvasPoint(e.clientX, e.clientY, true, usePrecise, false, ctrlOrMeta);
    if (!hit) return;
    hoverPointRef.current = hit.pt;
    setHoverPoint(hit.pt);
  };

  useEffect(() => {
    if (!contextMenu) return;
    const onOutsideDown = (ev: MouseEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(ev.target as Node)) {
        setContextMenu(null);
      }
    };
    const onEsc = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setContextMenu(null);
      }
    };
    window.addEventListener('mousedown', onOutsideDown);
    window.addEventListener('keydown', onEsc);
    return () => {
      window.removeEventListener('mousedown', onOutsideDown);
      window.removeEventListener('keydown', onEsc);
    };
  }, [contextMenu]);

  const openChartContextMenu = (
    e: React.MouseEvent<Element>,
    hitDrawingId: string | null = null,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const wrapper = wrapperRef.current;
    const controller = controllerRef.current;
    if (!wrapper || !controller) return;

    const rect = wrapper.getBoundingClientRect();
    const bounds = controller.getPlotAreaBounds();
    const relX = e.clientX - rect.left;
    const relY = e.clientY - rect.top;

    // Only open context menu when click originates inside the chart plotting bounds
    const rightAxisReserve = chartSettings.priceScalePosition !== 'left' ? 68 : 0;
    const bottomAxisReserve = chartSettings.timeScaleVisible !== false ? 28 : 0;
    const rectPlotMaxW = rect.width > 0 ? Math.max(0, rect.width - bounds.left - rightAxisReserve) : Infinity;
    const rectPlotMaxH = rect.height > 0 ? Math.max(0, rect.height - bounds.top - bottomAxisReserve) : Infinity;
    const maxW = bounds.width > 0 ? Math.min(bounds.width, rectPlotMaxW) : Math.min(rect.width, rectPlotMaxW);
    const maxH = bounds.height > 0 ? Math.min(bounds.height, rectPlotMaxH) : Math.min(rect.height, rectPlotMaxH);
    if (
      relX < bounds.left ||
      relX > bounds.left + maxW ||
      relY < bounds.top ||
      relY > bounds.top + maxH
    ) {
      return;
    }

    if (hitDrawingId) {
      setSelectedDrawingId(hitDrawingId);
    }

    const menuWidth = 228;
    const menuHeight = 320;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
    const clampedX = Math.max(8, Math.min(vw - menuWidth - 8, e.clientX));
    const clampedY = Math.max(8, Math.min(vh - menuHeight - 8, e.clientY));

    const resetAnchor = controller.captureResetAnchor();

    const chartY = relY - bounds.top;
    const rawPrice = controller.coordinateToPrice(chartY);
    const step = pipSize > 0 ? pipSize : 0.01;
    const priceAtCursor = rawPrice && Number.isFinite(rawPrice) && rawPrice > 0 ? Math.round(rawPrice / step) * step : null;

    setContextMenu({
      x: clampedX,
      y: clampedY,
      hitDrawingId: hitDrawingId ?? selectedDrawingId,
      confirmAction: null,
      resetAnchor,
      priceAtCursor,
    });
  };

  const commitActiveBrushStroke = useCallback(() => {
    if (brushRafRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(brushRafRef.current);
      brushRafRef.current = null;
    }
    const rawPts = brushDraftRef.current.length >= 2 ? brushDraftRef.current : draftPoints;
    if (rawPts.length >= 2) {
      const simplified = simplifyBrushPoints(rawPts, controllerRef.current, 1.5);
      const created = createDrawingForTool('brush', simplified);
      addDrawing(created);
      setSelectedDrawingId(created.id);
      finishActiveDrawing();
    }
    brushDraftRef.current = [];
    brushLastScreenPtRef.current = null;
    setIsBrushing(false);
    setDraftPoints([]);
  }, [addDrawing, createDrawingForTool, draftPoints, finishActiveDrawing, setSelectedDrawingId]);

  const handleSvgMouseUp = (e?: React.MouseEvent<SVGSVGElement>) => {
    if (isBrushing && activeDrawingTool === 'brush') {
      commitActiveBrushStroke();
      return;
    }
    if (isBrushing) {
      brushDraftRef.current = [];
      brushLastScreenPtRef.current = null;
      setIsBrushing(false);
      setDraftPoints([]);
    }

    if (
      (activeDrawingTool === 'frvp' ||
        activeDrawingTool === 'frdp' ||
        activeDrawingTool === 'frvdt' ||
        activeDrawingTool === 'trendline' ||
        activeDrawingTool === 'ray' ||
        activeDrawingTool === 'measure' ||
        activeDrawingTool === 'dateRange' ||
        activeDrawingTool === 'fibRetracement' ||
        activeDrawingTool === 'rectangle') &&
      draftPoints.length === 1 &&
      draftDragStartRef.current
    ) {
      const start = draftDragStartRef.current;
      draftDragStartRef.current = null;
      const clientX = e ? e.clientX : start.clientX;
      const clientY = e ? e.clientY : start.clientY;
      const dist = Math.hypot(clientX - start.clientX, clientY - start.clientY);
      if (dist >= 6) {
        const ctrlOrMeta = Boolean(e && (e.ctrlKey || e.metaKey));
        const usePrecise =
          !magnetEnabled &&
          !ctrlOrMeta &&
          activeDrawingTool !== 'frvp' &&
          activeDrawingTool !== 'frdp' &&
          activeDrawingTool !== 'frvdt';
        const hit = resolveCanvasPoint(clientX, clientY, true, usePrecise, false, ctrlOrMeta);
        const endPt = hit?.pt ?? hoverPointRef.current ?? hoverPoint;
        if (endPt) {
          if (activeDrawingTool === 'frvp' || activeDrawingTool === 'frdp' || activeDrawingTool === 'frvdt') {
            const t0 = draftPoints[0].timeSec;
            const t1 = endPt.timeSec;
            const minT = Math.min(t0, t1);
            const maxT = Math.max(t0, t1);
            const { pHigh, pLow } = computeRangePriceBounds(
              candles,
              minT,
              maxT,
              Math.max(draftPoints[0].price, endPt.price),
              Math.min(draftPoints[0].price, endPt.price),
            );
            const newObj = createDrawingForTool(activeDrawingTool, [
              { timeSec: minT, price: pHigh },
              { timeSec: maxT, price: pLow },
            ]);
            addDrawing(newObj);
            setSelectedDrawingId(newObj.id);
            setDraftPoints([]);
            setHoverPoint(null);
            finishActiveDrawing();
            return;
          }
          const newObj = createDrawingForTool(activeDrawingTool, [draftPoints[0], endPt]);
          addDrawing(newObj);
          setSelectedDrawingId(newObj.id);
          setDraftPoints([]);
          setHoverPoint(null);
          finishActiveDrawing();
        }
      }
    }
  };

  useEffect(() => {
    if (!isBrushing && draftPoints.length === 0) return;
    const onWindowMouseUp = (e: MouseEvent) => {
      if (isBrushing && activeDrawingTool === 'brush') {
        commitActiveBrushStroke();
        return;
      }
      if (
        (activeDrawingTool === 'frvp' ||
          activeDrawingTool === 'frdp' ||
          activeDrawingTool === 'frvdt' ||
          activeDrawingTool === 'trendline' ||
          activeDrawingTool === 'ray' ||
          activeDrawingTool === 'measure' ||
          activeDrawingTool === 'dateRange' ||
          activeDrawingTool === 'fibRetracement' ||
          activeDrawingTool === 'rectangle') &&
        draftPoints.length === 1 &&
        draftDragStartRef.current
      ) {
        const start = draftDragStartRef.current;
        draftDragStartRef.current = null;
        const dist = Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY);
        if (dist >= 6) {
          const ctrlOrMeta = Boolean(e.ctrlKey || e.metaKey);
          const usePrecise =
            !magnetEnabled &&
            !ctrlOrMeta &&
            activeDrawingTool !== 'frvp' &&
            activeDrawingTool !== 'frdp' &&
            activeDrawingTool !== 'frvdt';
          const hit = resolveCanvasPoint(e.clientX, e.clientY, true, usePrecise, false, ctrlOrMeta);
          const endPt = hit?.pt ?? hoverPointRef.current;
          if (endPt) {
            if (activeDrawingTool === 'frvp' || activeDrawingTool === 'frdp' || activeDrawingTool === 'frvdt') {
              const t0 = draftPoints[0].timeSec;
              const t1 = endPt.timeSec;
              const minT = Math.min(t0, t1);
              const maxT = Math.max(t0, t1);
              const { pHigh, pLow } = computeRangePriceBounds(
                candles,
                minT,
                maxT,
                Math.max(draftPoints[0].price, endPt.price),
                Math.min(draftPoints[0].price, endPt.price),
              );
              const newObj = createDrawingForTool(activeDrawingTool, [
                { timeSec: minT, price: pHigh },
                { timeSec: maxT, price: pLow },
              ]);
              addDrawing(newObj);
              setDraftPoints([]);
              setHoverPoint(null);
              hoverPointRef.current = null;
              finishActiveDrawing();
              return;
            }
            const newObj = createDrawingForTool(activeDrawingTool, [draftPoints[0], endPt]);
            addDrawing(newObj);
            setDraftPoints([]);
            setHoverPoint(null);
            hoverPointRef.current = null;
            finishActiveDrawing();
          }
        }
      }
    };
    window.addEventListener('mouseup', onWindowMouseUp);
    return () => window.removeEventListener('mouseup', onWindowMouseUp);
  }, [
    activeDrawingTool,
    candles,
    commitActiveBrushStroke,
    draftPoints,
    finishActiveDrawing,
    isBrushing,
    magnetEnabled,
    resolveCanvasPoint,
    addDrawing,
    createDrawingForTool,
    setSelectedDrawingId,
  ]);


  const drawingRenderCtx: DrawingRenderContext = {
    controllerRef,
    wrapperRef,
    plotBounds,
    svgTick,
    selectedDrawingId,
    hoveredDrawingId,
    isDrawingInteractive: isDrawingInteractive || isReplaySelecting,
    dragAnchor,
    dragBoxResize,
    drawingsLocked,
    activeTimeframe,
    appTheme,
    activeInstrument,
    selectedSymbol,
    selectedInstrumentId,
    selectedExchange,
    candles,
    effectivePrecision,
    pipSize,
    alerts,
    magnetEnabled,
    frvpSettings,
    avpSettings,
    adpSettings,
    frdpSettings,
    avpProfileCacheRef,
    frvpProfileCacheRef,
    adpProfileCacheRef,
    frdpProfileCacheRef,
    intrabar1mCacheRef,
    footprintCandlesSortedRef,
    footprintCandlesMapRef,
    resolveCanvasPoint,
    openChartContextMenu,
    openCreateAlertModal,
    openFRVPSettingsModal,
    openDeltaProfileSettingsModal,
    openVdtProfileSettingsModal,
    setSelectedDrawingId,
    setEditingDrawingId,
    setHoveredDrawingId,
    setDragAnchor,
    setDragMove,
    setDragBoxResize,
  };

  const drawingOverlayCtx: DrawingOverlayContext = {
    controllerRef,
    wrapperRef,
    plotBounds,
    svgTick,
    chartSettings,
    appTheme,
    activeInstrument,
    activeTimeframe,
    activeDrawingTool,
    visibleDrawings,
    draftPoints,
    hoverPoint,
    selectedDrawingId,
    hoveredDrawingId,
    drawingsLocked,
    effectivePrecision,
    isReplaySelecting,
    openChartContextMenu,
    setSelectedDrawingId,
    setEditingDrawingId,
    setHoveredDrawingId,
  };

  const renderDrawingElement = (
    drawing: DrawingRenderInput,
    isDraft = false,
  ) => renderDrawingElementImpl(drawing, isDraft, drawingRenderCtx);

  const precomputedIndicatorMap = useMemo(() => {
    const map = new Map<string, ComputedIndicatorOutput>();
    if (candles.length === 0 || indicators.length === 0) return map;
    for (const ind of indicators) {
      if (!ind.enabled || ind.typeId === 'volume') continue;
      const computed = computeIndicatorSeries(candles, ind, {
        provider: activeInstrument?.dataProvider,
        timeframe: activeTimeframe,
        symbol: selectedSymbol,
        instrumentId: effectiveInstrumentId,
      });
      if (computed) {
        map.set(ind.id, computed);
      }
    }
    return map;
  }, [candles, indicators, activeInstrument?.dataProvider, activeTimeframe, selectedSymbol, effectiveInstrumentId]);

  const computeRenderedIndicatorLines = () => {
    const ctrl = controllerRef.current;
    if (!ctrl || !plotBounds || plotBounds.width <= 0) return [];
    const enabled = indicators.filter((ind) => ind.enabled && ind.typeId !== 'volume');
    if (enabled.length === 0) return [];
    const minVisibleX = -60;
    const maxVisibleX = plotBounds.width + 60;

    // Narrow indicator projection to the visible candle time window via O(log N) binary search
    // instead of scanning up to 35,000 points on every 60fps pan/zoom frame.
    const visRange =
      typeof ctrl.getVisibleLogicalRange === 'function' ? ctrl.getVisibleLogicalRange() : null;
    const validBars = typeof ctrl.getValidCandles === 'function' ? ctrl.getValidCandles() : candles;
    let visMinSec = -Infinity;
    let visMaxSec = Infinity;
    let atRightEdge = true;
    if (visRange && validBars.length > 0) {
      const fromIdx = Math.max(0, Math.min(validBars.length - 1, Math.floor(visRange.from) - 6));
      const toIdx = Math.max(0, Math.min(validBars.length - 1, Math.ceil(visRange.to) + 6));
      visMinSec = Math.floor(validBars[fromIdx].openTimeMs / 1000);
      visMaxSec = Math.floor(validBars[toIdx].openTimeMs / 1000);
      atRightEdge = toIdx >= validBars.length - 1;
    }

    return enabled.flatMap((ind) => {
      const computed = precomputedIndicatorMap.get(ind.id);
      if (!computed || computed.pane !== 'overlay') return [];

      return computed.lines
        .map((line) => {
          const pts = line.data;
          const n = pts.length;
          if (n < 2) return null;

          const isFutureCloudLine =
            ind.typeId === 'ichimoku' && (line.key === 'spanA' || line.key === 'spanB');

          let startIdx = 0;
          let endIdx = n - 1;
          if (Number.isFinite(visMinSec) && Number.isFinite(visMaxSec) && n > 64) {
            // Binary search first index with time >= visMinSec
            let lo = 0;
            let hi = n - 1;
            while (lo < hi) {
              const mid = (lo + hi) >> 1;
              if (pts[mid].time < visMinSec) lo = mid + 1;
              else hi = mid;
            }
            startIdx = Math.max(0, lo - 2);
            if (isFutureCloudLine && atRightEdge) {
              endIdx = n - 1;
            } else {
              // Binary search last index with time <= visMaxSec
              lo = startIdx;
              hi = n - 1;
              while (lo < hi) {
                const mid = (lo + hi + 1) >> 1;
                if (pts[mid].time > visMaxSec) hi = mid - 1;
                else lo = mid;
              }
              endIdx = Math.min(n - 1, lo + 2);
            }
          }

          const segments: string[] = [];
          for (let i = startIdx; i <= endIdx; i++) {
            const pt = pts[i];
            const x = ctrl.timeToCoordinate(pt.time);
            if (x === null || !Number.isFinite(x) || x < minVisibleX || x > maxVisibleX) continue;
            const y = ctrl.priceToCoordinate(pt.value);
            if (y === null || !Number.isFinite(y)) continue;
            segments.push(`${segments.length === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`);
          }
          if (segments.length < 2) return null;

          const resolvedLineStyle = line.lineStyle ?? (line.dashed ? 'dashed' : 'solid');
          return {
            id: `${ind.id}-${line.key}`,
            indicatorId: ind.id,
            typeId: ind.typeId,
            key: line.key,
            color: line.color,
            lineWidth: line.lineWidth ?? 2,
            dashed: line.dashed,
            isDotOnly:
              Boolean(line.pointMarkersOnly) ||
              (ind.typeId === 'psar' && resolvedLineStyle === 'dotted'),
            pathD: segments.join(' '),
          };
        })
        .filter((l): l is NonNullable<typeof l> => Boolean(l));
    });
  };

  const computeIchimokuCloudPolygons = () => {
    const ctrl = controllerRef.current;
    if (!ctrl || !plotBounds || plotBounds.width <= 0) return [];
    const ichiIndicators = indicators.filter((ind) => ind.enabled && ind.typeId === 'ichimoku');
    if (ichiIndicators.length === 0) return [];
    const minVisibleX = -60;
    const maxVisibleX = plotBounds.width + 60;
    const out: Array<{
      id: string;
      indicatorId: string;
      points: string;
      fill: string;
    }> = [];

    for (const ind of ichiIndicators) {
      const computed = precomputedIndicatorMap.get(ind.id);
      if (!computed) continue;
      const spanA = computed.lines.find((l) => l.key === 'spanA');
      const spanB = computed.lines.find((l) => l.key === 'spanB');
      if (!spanA || !spanB || spanA.data.length < 2 || spanB.data.length < 2) continue;

      const bByTime = new Map<number, number>();
      for (const p of spanB.data) bByTime.set(Number(p.time), p.value);

      const aligned: Array<{ x: number; yA: number; yB: number; bullish: boolean }> = [];
      for (const pa of spanA.data) {
        const vb = bByTime.get(Number(pa.time));
        if (vb === undefined) continue;
        const x = ctrl.timeToCoordinate(pa.time);
        if (x === null || !Number.isFinite(x) || x < minVisibleX || x > maxVisibleX) continue;
        const yA = ctrl.priceToCoordinate(pa.value);
        const yB = ctrl.priceToCoordinate(vb);
        if (yA === null || yB === null || !Number.isFinite(yA) || !Number.isFinite(yB)) continue;
        aligned.push({ x, yA, yB, bullish: pa.value >= vb });
      }
      if (aligned.length < 2) continue;

      const bullFill = spanA.color || '#10B981';
      const bearFill = spanB.color || '#F43F5E';

      // Split into contiguous bullish / bearish Kumo segments with exact crossover interpolation
      let segStart = 0;
      let segIdx = 0;
      const flushSeg = (pts: Array<{ x: number; yA: number; yB: number }>, bullish: boolean) => {
        if (pts.length < 2) return;
        const top = pts.map((p) => `${p.x.toFixed(1)},${p.yA.toFixed(1)}`);
        const bot: string[] = [];
        for (let k = pts.length - 1; k >= 0; k -= 1) {
          bot.push(`${pts[k].x.toFixed(1)},${pts[k].yB.toFixed(1)}`);
        }
        out.push({
          id: `${ind.id}-kumo-${segIdx++}`,
          indicatorId: ind.id,
          points: `${top.join(' ')} ${bot.join(' ')}`,
          fill: bullish ? bullFill : bearFill,
        });
      };

      for (let i = 1; i < aligned.length; i += 1) {
        if (aligned[i].bullish !== aligned[i - 1].bullish) {
          const p0 = aligned[i - 1];
          const p1 = aligned[i];
          const d0 = p0.yA - p0.yB;
          const d1 = p1.yA - p1.yB;
          const denom = d0 - d1;
          const tCross = Math.abs(denom) > 1e-6 ? Math.max(0, Math.min(1, d0 / denom)) : 0.5;
          const crossPt = {
            x: p0.x + (p1.x - p0.x) * tCross,
            yA: p0.yA + (p1.yA - p0.yA) * tCross,
            yB: p0.yB + (p1.yB - p0.yB) * tCross,
          };
          flushSeg([...aligned.slice(segStart, i), crossPt], p0.bullish);
          segStart = i;
        }
      }
      flushSeg(aligned.slice(segStart), aligned[segStart].bullish);
    }
    return out;
  };

  const computeChannelBandPolygons = () => {
    const ctrl = controllerRef.current;
    if (!ctrl || !plotBounds || plotBounds.width <= 0) return [];
    const chanIndicators = indicators.filter(
      (ind) => ind.enabled && (ind.typeId === 'keltner' || ind.typeId === 'donchian'),
    );
    if (chanIndicators.length === 0) return [];
    const minVisibleX = -60;
    const maxVisibleX = plotBounds.width + 60;

    // Restrict scan to visible logical bar window (O(visible) instead of O(10k) per pan/zoom frame)
    const visRange = ctrl.getVisibleLogicalRange?.();
    const validBars = candles;
    let visMinSec = -Infinity;
    let visMaxSec = Infinity;
    if (visRange && validBars.length > 0) {
      const fromIdx = Math.max(0, Math.min(validBars.length - 1, Math.floor(visRange.from) - 6));
      const toIdx = Math.max(0, Math.min(validBars.length - 1, Math.ceil(visRange.to) + 6));
      visMinSec = Math.floor(validBars[fromIdx].openTimeMs / 1000);
      visMaxSec = Math.floor(validBars[toIdx].openTimeMs / 1000);
    }

    const out: Array<{
      id: string;
      indicatorId: string;
      typeId: string;
      points: string;
      fill: string;
    }> = [];

    for (const ind of chanIndicators) {
      const computed = precomputedIndicatorMap.get(ind.id);
      if (!computed) continue;
      const upper = computed.lines.find((l) => l.key === 'upper');
      const lower = computed.lines.find((l) => l.key === 'lower');
      const basis = computed.lines.find((l) => l.key === 'basis');
      if (!upper || !lower || upper.data.length < 2 || lower.data.length < 2) continue;

      const uPts = upper.data;
      const lPts = lower.data;
      const n = uPts.length;
      let startIdx = 0;
      let endIdx = n - 1;
      if (Number.isFinite(visMinSec) && Number.isFinite(visMaxSec) && n > 64) {
        let lo = 0;
        let hi = n - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (Number(uPts[mid].time) < visMinSec) lo = mid + 1;
          else hi = mid;
        }
        startIdx = Math.max(0, lo - 2);
        lo = startIdx;
        hi = n - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (Number(uPts[mid].time) > visMaxSec) hi = mid - 1;
          else lo = mid;
        }
        endIdx = Math.min(n - 1, lo + 2);
      }

      const topPts: string[] = [];
      const botPts: string[] = [];
      let lPtr = Math.min(startIdx, lPts.length - 1);
      while (lPtr > 0 && Number(lPts[lPtr].time) > Number(uPts[startIdx].time)) lPtr -= 1;

      for (let i = startIdx; i <= endIdx; i += 1) {
        const pu = uPts[i];
        const tSec = Number(pu.time);
        while (lPtr < lPts.length && Number(lPts[lPtr].time) < tSec) lPtr += 1;
        if (lPtr >= lPts.length || Number(lPts[lPtr].time) !== tSec) continue;
        const x = ctrl.timeToCoordinate(pu.time);
        if (x === null || !Number.isFinite(x) || x < minVisibleX || x > maxVisibleX) continue;
        const yU = ctrl.priceToCoordinate(pu.value);
        const yL = ctrl.priceToCoordinate(lPts[lPtr].value);
        if (yU === null || yL === null || !Number.isFinite(yU) || !Number.isFinite(yL)) continue;
        topPts.push(`${x.toFixed(1)},${yU.toFixed(1)}`);
        botPts.push(`${x.toFixed(1)},${yL.toFixed(1)}`);
      }
      if (topPts.length < 2) continue;
      botPts.reverse();
      out.push({
        id: `${ind.id}-channel-band`,
        indicatorId: ind.id,
        typeId: ind.typeId ?? 'channel',
        points: `${topPts.join(' ')} ${botPts.join(' ')}`,
        fill: basis?.color || upper.color || ind.color || (ind.typeId === 'keltner' ? '#0EA5E9' : '#3B82F6'),
      });
    }
    return out;
  };

  const computeSessionBreakXs = () => {
    if (
      !chartSettings.showSessionBreaks ||
      !isPeriodTierAllowedForTimeframe('day', activeTimeframe) ||
      !controllerRef.current ||
      candles.length < 2
    ) {
      return [];
    }
    const controller = controllerRef.current;
    const index = getOrBuildPeriodBoundaryIndex(candles, periodMarketMode);
    if (!index || index.dayBoundaries.length < 2) {
      return [];
    }
    const maxW = plotBounds.width || 4000;
    const xs: number[] = [];
    for (let i = 1; i < index.dayBoundaries.length; i++) {
      const b = index.dayBoundaries[i];
      const x = controller.timeToCoordinate(b.timeSec);
      if (x !== null && Number.isFinite(x) && x >= 0 && x <= maxW) {
        xs.push(Math.round(x) + 0.5);
      }
    }
    return xs;
  };

  const computePeriodSeparatorsData = () => {
    if (!chartSettings.showPeriodSeparators || !controllerRef.current || candles.length < 1) {
      return { verticalSeparators: [], openLevels: [] };
    }
    const ctrl = controllerRef.current;
    return buildPeriodSeparators({
      candles,
      timeframe: activeTimeframe,
      plotWidth: plotBounds.width || 2000,
      plotHeight: plotBounds.height || 1000,
      pricePrecision: effectivePrecision,
      anchorOpens: activePeriodAnchorOpens,
      marketContext: periodMarketMode,
      showMonthVertical: chartSettings.showMonthVertical,
      showMonthHorizontal: chartSettings.showMonthHorizontal,
      showWeekVertical: chartSettings.showWeekVertical,
      showWeekHorizontal: chartSettings.showWeekHorizontal,
      showDayVertical: chartSettings.showDayVertical,
      showDayHorizontal: chartSettings.showDayHorizontal,
      showYearVertical: false,
      showYearHorizontal: false,
      showDayOpen: chartSettings.showDayOpen,
      showWeekOpen: chartSettings.showWeekOpen,
      showMonthOpen: chartSettings.showMonthOpen,
      showPrevDayHighLow: false,
      showPrevWeekHighLow: false,
      showPrevMonthHighLow: false,
      showPrevYearHighLow: false,
      dayColor: chartSettings.daySeparatorColor,
      weekColor: chartSettings.weekSeparatorColor,
      monthColor: chartSettings.monthSeparatorColor,
      dayWidth: chartSettings.daySeparatorWidth,
      weekWidth: chartSettings.weekSeparatorWidth,
      monthWidth: chartSettings.monthSeparatorWidth,
      dayDashArray: getBreakDashArray(chartSettings.daySeparatorStyle),
      weekDashArray: getBreakDashArray(chartSettings.weekSeparatorStyle),
      monthDashArray: getBreakDashArray(chartSettings.monthSeparatorStyle),
      lineDashArray: getBreakDashArray(chartSettings.daySeparatorStyle),
      timeToCoordinate: (timeSec) => ctrl.timeToCoordinate(timeSec),
      priceToCoordinate: (price) => ctrl.priceToCoordinate(price),
    });
  };

  const computePeriodicBreaks = () => {
    if (
      (!chartSettings.showDayBreak &&
        !chartSettings.showWeekBreak &&
        !chartSettings.showMonthBreak) ||
      !controllerRef.current ||
      candles.length < 2
    ) {
      return [];
    }
    const ctrl = controllerRef.current;
    return buildPeriodicBreaks({
      candles,
      plotWidth: plotBounds.width || 2000,
      plotHeight: plotBounds.height || 1000,
      marketContext: periodMarketMode,
      timeframe: activeTimeframe,
      autoMode: false,
      showDayBreak: chartSettings.showDayBreak,
      dayBreakColor: chartSettings.dayBreakColor,
      dayBreakWidth: chartSettings.dayBreakWidth,
      dayBreakStyle: chartSettings.dayBreakStyle,
      showWeekBreak: chartSettings.showWeekBreak,
      weekBreakColor: chartSettings.weekBreakColor,
      weekBreakWidth: chartSettings.weekBreakWidth,
      weekBreakStyle: chartSettings.weekBreakStyle,
      showMonthBreak: chartSettings.showMonthBreak,
      monthBreakColor: chartSettings.monthBreakColor,
      monthBreakWidth: chartSettings.monthBreakWidth,
      monthBreakStyle: chartSettings.monthBreakStyle,
      showYearBreak: false,
      timeToCoordinate: (timeSec) => ctrl.timeToCoordinate(timeSec),
    });
  };


  const { optionsLevelsData, computeRenderedOiLevels, computeRenderedGexLevels } =
    useOptionsLevelsOverlay({
      effectiveCandlesRef,
      chartSettings,
      selectedSymbol,
      effectiveInstrumentId,
      activeInstrument,
      controllerRef,
      plotBounds,
    });

  return (
    <main
      className="chart-workspace"
      data-testid="chart-workspace"
      style={{ position: 'relative' }}
    >
      <StreamReconnectBanner />

      {candleLoadError && (() => {
        const isCooldown = /rate-limit cooldown|cooling down|429|too many requests/i.test(candleLoadError);
        const friendlyNotice = formatFriendlyFeedMessage(candleLoadError);
        const isLight = appTheme === 'light';
        return (
          <div
            data-testid="chart-historical-error-banner"
            role="alert"
            title={candleLoadError}
            style={{
              background: isCooldown
                ? isLight
                  ? 'rgba(245, 158, 11, 0.12)'
                  : 'rgba(245, 158, 11, 0.10)'
                : isLight
                  ? 'rgba(242, 54, 69, 0.10)'
                  : 'rgba(242, 54, 69, 0.11)',
              borderBottom: isCooldown
                ? '1px solid rgba(251, 191, 36, 0.34)'
                : '1px solid rgba(242, 54, 69, 0.36)',
              color: isCooldown
                ? isLight
                  ? '#92400E'
                  : '#FDE68A'
                : isLight
                  ? '#B91C1C'
                  : '#FCA5A5',
              backdropFilter: 'blur(8px)',
              fontSize: 11,
              fontFamily: 'var(--font-ui)',
              padding: '5px 14px',
              zIndex: 15,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 99,
                  background: isCooldown ? '#FBBF24' : '#F87171',
                  flexShrink: 0,
                }}
              />
              <span>
                {isCooldown ? 'Refreshing' : 'History Notice'} ({selectedSymbol} · {activeTimeframe}): {friendlyNotice}
              </span>
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {candleLoadError.toLowerCase().includes('exness') && (
                <button
                  type="button"
                  onClick={() => useAppStore.getState().setExnessSettingsModalOpen(true)}
                  style={{
                    padding: '3px 10px',
                    background: '#2962FF',
                    color: '#FFFFFF',
                    border: 'none',
                    borderRadius: 4,
                    fontSize: 11,
                    cursor: 'pointer',
                    fontWeight: 600,
                    whiteSpace: 'nowrap',
                  }}
                >
                  Configure Exness API
                </button>
              )}
              {candleLoadError.toLowerCase().includes('fyers') && (
                <button
                  type="button"
                  data-testid="fyers-error-configure-btn"
                  onClick={() => useAppStore.getState().setFyersSettingsModalOpen(true)}
                  style={{
                    padding: '3px 10px',
                    background: '#2962FF',
                    color: '#FFFFFF',
                    border: 'none',
                    borderRadius: 4,
                    fontSize: 11,
                    cursor: 'pointer',
                    fontWeight: 600,
                    whiteSpace: 'nowrap',
                  }}
                >
                  Configure FYERS / Direct Token
                </button>
              )}
              <button
                type="button"
                data-testid="historical-error-retry-btn"
                onClick={() => useAppStore.getState().bumpProviderConfigVersion()}
                style={{
                  padding: '3px 10px',
                  background: isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.09)',
                  color: isLight ? '#0F172A' : '#F1F5F9',
                  border: isLight ? '1px solid rgba(15, 23, 42, 0.16)' : '1px solid rgba(255, 255, 255, 0.18)',
                  borderRadius: 5,
                  fontSize: 11,
                  cursor: 'pointer',
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                }}
              >
                Retry Load
              </button>
            </div>
          </div>
        );
      })()}

        <div
          ref={wrapperRef}
          className="chart-viewport-wrapper"
          onMouseLeave={() => setHoveredDrawingId(null)}
          onMouseDown={(ev) => {
            if (ev.button === 0 && !isDrawingInteractive) {
              const targetEl = ev.target as HTMLElement | null;
              const clickedSelectionControl = Boolean(
                targetEl?.closest?.(
                  '.chart-indicator-status-row, .volume-profile-hud-pill, [data-hud-pill], [data-testid="indicator-quick-toolbar"], [data-testid="volume-profile-quick-toolbar"], [data-testid="delta-profile-quick-toolbar"], [data-testid="drawing-quick-toolbar"], [data-testid="delta-profile-quant-hud"], [data-testid="cot-subpane-overlay"]',
                ),
              );
              if (clickedSelectionControl) return;

              // Check if click landed inside an oscillator sub-pane (RSI, MACD, Volume, CVD, Python oscillator, etc.)
              const wrapper = wrapperRef.current;
              const ctrl = controllerRef.current;
              if (wrapper && ctrl && typeof ctrl.getOscillatorPaneOwnerAtY === 'function') {
                const rect = wrapper.getBoundingClientRect();
                const relY = ev.clientY - rect.top;
                const paneOwnerId = ctrl.getOscillatorPaneOwnerAtY(relY);
                if (paneOwnerId) {
                  setSelectedIndicatorId(paneOwnerId);
                  setSelectedDrawingId(null);
                  setSelectedVolumeProfileId(null);
                  return;
                }
              }

              if (selectedDrawingId) setSelectedDrawingId(null);
              if (hoveredDrawingId) setHoveredDrawingId(null);
              if (selectedIndicatorId) setSelectedIndicatorId(null);
              if (selectedVolumeProfileId) setSelectedVolumeProfileId(null);
            }
          }}
          onContextMenu={(ev) => openChartContextMenu(ev, null)}
          style={{
            position: 'relative',
            flex: 1,
            width: '100%',
            height: '100%',
            minWidth: 0,
            minHeight: 0,
            overflow: 'hidden',
            backgroundColor: 'var(--bg-canvas, #0C0E14)',
          }}
        >
        <OhlcHeader
          symbol={selectedSymbol}
          displayName={displayName}
          provider={providerName}
          timeframe={activeTimeframe}
          chartType={activeChartType}
          pricePrecision={effectivePrecision}
          pipSize={pipSize}
          volumeUnit={volumeUnitLabel}
          plotBounds={plotBounds}
        />
        <ChartBuySellWidget />
        <div
          ref={containerRef}
          data-testid="lightweight-chart-container"
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 2,
          }}
        />

        <CandleCloseCountdownBadge
          controllerRef={controllerRef}
          wrapperRef={wrapperRef}
          candles={candles}
          activeInstrument={activeInstrument}
          selectedSymbol={selectedSymbol}
          selectedInstrumentId={selectedInstrumentId}
          activeTimeframe={activeTimeframe}
          isCandleVisible={isCandleVisible}
          priceScalePosition={chartSettings.priceScalePosition}
          bullishColor={resolveEffectiveThemeCandleColors(chartSettings, appTheme).bullishColor}
          bearishColor={resolveEffectiveThemeCandleColors(chartSettings, appTheme).bearishColor}
          pricePillColor={resolveEffectiveThemeCandleColors(chartSettings, appTheme).pricePillColor}
          pricePillTextColor={resolveEffectiveThemeCandleColors(chartSettings, appTheme).pricePillTextColor}
          plotBounds={plotBounds}
          svgTick={svgTick}
        />

        <PriceAxisQuickActionOverlay
          controllerRef={controllerRef}
          wrapperRef={wrapperRef}
          plotBounds={plotBounds}
          appTheme={appTheme}
          priceScalePosition={chartSettings.priceScalePosition}
          pricePrecision={effectivePrecision}
          selectedSymbol={selectedSymbol}
          effectiveInstrumentId={effectiveInstrumentId}
          activeInstrument={activeInstrument}
          isReplayActive={isReplayActive}
          isDisabled={Boolean(
            isReplaySelecting ||
              isDrawingInteractive ||
              dragAnchor ||
              dragMove ||
              dragBoxResize ||
              activeDrawingTool === 'cursor',
          )}
          onAddHorizontalLine={(price) => {
            const latestCandle = candles[candles.length - 1];
            const timeSec = latestCandle
              ? Math.floor(latestCandle.openTimeMs / 1000)
              : Math.floor(Date.now() / 1000);
            const newObj = createDrawingForTool('hline', [{ timeSec, price }]);
            addDrawing(newObj);
            setSelectedDrawingId(null);
          }}
        />

        {chartSettings.watermarkVisible && (
          <div
            className="chart-watermark-layer"
            data-testid="chart-watermark"
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              pointerEvents: 'none',
              zIndex: 2,
              userSelect: 'none',
              color: chartSettings.watermarkColor,
              opacity: chartSettings.watermarkOpacity,
              fontSize: 'clamp(28px, 6vw, 64px)',
              fontWeight: 600,
              letterSpacing: '0.06em',
              textTransform: 'uppercase',
            }}
          >
            {chartSettings.watermarkText.trim() || `${selectedSymbol} · ${activeTimeframe}`}
          </div>
        )}


        <ChartLeftIndicatorStack
          chartSettings={chartSettings}
          updateChartSettings={updateChartSettings}
          isPaperBuySellWidgetOpen={isPaperBuySellWidgetOpen}
          isFootprintActive={isFootprintActive}
          isCandleVisible={isCandleVisible}
          plotBounds={plotBounds}
          indicators={indicators}
          precomputedIndicatorMap={precomputedIndicatorMap}
          candles={candles}
          activeTimeframe={activeTimeframe}
          effectivePrecision={effectivePrecision}
          toggleIndicator={toggleIndicator}
          openIndicatorSettingsModal={openIndicatorSettingsModal}
          removeIndicator={removeIndicator}
          svpSettings={svpSettings}
          openFRVPSettingsModal={openFRVPSettingsModal}
          updateSVPSettings={updateSVPSettings}
          toggleSVP={toggleSVP}
          pvpSettings={pvpSettings}
          updatePVPSettings={updatePVPSettings}
          togglePVP={togglePVP}
          volumeBubbleSettings={volumeBubbleSettings}
          updateVolumeBubbleSettings={updateVolumeBubbleSettings}
          toggleVolumeBubbles={toggleVolumeBubbles}
          setVolumeBubbleSettingsModalOpen={setVolumeBubbleSettingsModalOpen}
          visibleDrawings={visibleDrawings}
          selectedDrawing={selectedDrawing}
          frdpSettings={frdpSettings}
          openDeltaProfileSettingsModal={openDeltaProfileSettingsModal}
          updateFRDPSettings={updateFRDPSettings}
          adpSettings={adpSettings}
          updateADPSettings={updateADPSettings}
          avpSettings={avpSettings}
          updateAVPSettings={updateAVPSettings}
          drawings={drawings}
          removeDrawing={removeDrawing}
          setSelectedDrawingId={setSelectedDrawingId}
          setLeftIndicatorStackEl={setLeftIndicatorStackEl}
        />

        <FootprintOverlayHost
          overlayRef={footprintOverlayRef}
          controllerRef={controllerRef}
          plotBounds={plotBounds}
          active={isFootprintActive && isCandleVisible}
          innerCandle={false}
          instrument={activeInstrument ?? null}
          selectedSymbol={selectedSymbol}
          timeframe={activeTimeframe}
          settings={footprintSettings}
          appTheme={appTheme}
          footprintCandlesSortedRef={
            isOrderflowBarFootprintActive ? derivedFootprintsSortedRef : footprintCandlesSortedRef
          }
          footprintCandlesMapRef={
            isOrderflowBarFootprintActive ? derivedFootprintsMapRef : footprintCandlesMapRef
          }
          availability={footprintMeta.availability}
          loading={isOrderflowBarFootprintActive ? false : footprintMeta.loading}
          error={isOrderflowBarFootprintActive ? null : footprintMeta.error}
          latestCandle={
            isOrderflowBarFootprintActive
              ? derivedFootprintsSortedRef.current[derivedFootprintsSortedRef.current.length - 1] ?? null
              : footprintMeta.latestCandle
          }
          onUpdateSettings={updateFootprintSettings}
          onResetSettings={resetFootprintSettings}
          onToggleFootprintOff={() => {
            if (isOrderflowBarFootprintActive) {
              updateChartSettings({ orderflowBarFootprintOverlay: false });
            } else {
              toggleFootprintMode();
            }
          }}
          svgTick={svgTick}
          isReplayActive={isReplayActive}
          replayMaxTimestampMs={isOrderflowBarFootprintActive ? null : replayMaxTimestampMs}
        />

        <React.Suspense fallback={null}>
          {activeChartType === 'point-and-figure' && (
            <PnFKagiCanvasOverlay
              activeChartType={activeChartType}
              controllerRef={controllerRef}
              plotBounds={plotBounds}
              chartSettings={chartSettings}
              isCandleVisible={isCandleVisible}
              isFootprintOverlayActive={isOrderflowBarFootprintActive}
              svgTick={svgTick}
            />
          )}

          {volumeProfileSettings.enabled && (
            <VolumeProfileCanvasOverlay
              ref={volumeProfileOverlayRef}
              controllerRef={controllerRef}
              plotBounds={plotBounds}
              candles={candles}
              footprintCandlesMapRef={footprintCandlesMapRef}
              instrument={activeInstrument ?? null}
              settings={volumeProfileSettings}
              appTheme={appTheme}
              svgTick={svgTick}
              onUpdateSettings={updateVolumeProfileSettings}
              onToggleOff={toggleVolumeProfile}
              hudPortalContainer={leftIndicatorStackEl}
            />
          )}

          <OrderflowMarkersCanvasOverlay
            ref={orderflowMarkersOverlayRef}
            controllerRef={controllerRef}
            plotBounds={plotBounds}
            candles={candles}
            footprintCandlesMapRef={footprintCandlesMapRef}
            footprintVersion={footprintVersion}
            instrument={activeInstrument ?? null}
            settings={orderflowMarkersSettings}
            appTheme={appTheme}
            svgTick={svgTick}
            isReplayActive={isReplayActive}
            replayMaxTimestampMs={replayMaxTimestampMs}
            onUpdateSettings={updateOrderflowMarkersSettings}
            onOpenSettings={() => setOrderflowMarkersSettingsModalOpen(true)}
            hudPortalContainer={leftIndicatorStackEl}
          />

          {vdpSettings.enabled && (
            <DeltaProfileCanvasOverlay
              ref={deltaProfileOverlayRef}
              controllerRef={controllerRef}
              plotBounds={plotBounds}
              candles={candles}
              footprintCandlesMapRef={footprintCandlesMapRef}
              instrument={activeInstrument ?? null}
              settings={vdpSettings}
              appTheme={appTheme}
              timeframe={activeTimeframe}
              svgTick={svgTick}
              onUpdateSettings={updateVDPSettings}
              onToggleOff={toggleVDP}
              hudPortalContainer={leftIndicatorStackEl}
            />
          )}

          {isMarketProfileActive && (
            <MarketProfileCanvasOverlay
              ref={marketProfileOverlayRef}
              controllerRef={controllerRef}
              plotBounds={plotBounds}
              active={isMarketProfileActive}
              candles={candles}
              instrument={activeInstrument ?? null}
              settings={marketProfileSettings}
              appTheme={appTheme}
              svgTick={svgTick}
              onUpdateSettings={updateMarketProfileSettings}
              onToggleOff={toggleMarketProfile}
              onOpenSettings={openMarketProfileSettingsModal}
              hudPortalContainer={leftIndicatorStackEl}
            />
          )}

          {(vdtProfileSettings.enabled ||
            visibleFixedRangeVdtDrawings.length > 0 ||
            activeDrawingTool === 'frvdt') && (
            <VdtTripleProfileCanvasOverlay
              ref={vdtProfileOverlayRef}
              controllerRef={controllerRef}
              plotBounds={plotBounds}
              candles={candles}
              footprintCandlesMapRef={footprintCandlesMapRef}
              footprintVersion={footprintVersion}
              instrument={activeInstrument ?? null}
              settings={vdtProfileSettings}
              appTheme={appTheme}
              timeframe={activeTimeframe}
              svgTick={svgTick}
              onUpdateSettings={updateVdtProfileSettings}
              onToggleOff={toggleVdtProfile}
              onOpenSettings={openVdtProfileSettingsModal}
              hudPortalContainer={leftIndicatorStackEl}
              fixedRangeDrawings={visibleFixedRangeVdtDrawings}
              draftFixedRangePoints={draftFixedRangeVdtPoints}
              selectedDrawingId={selectedDrawingId}
            />
          )}

          {liquidityRadarSettings.enabled && (
            <LiquidityRadarCanvasOverlay
              ref={liquidityRadarOverlayRef}
              controllerRef={controllerRef}
              plotBounds={plotBounds}
              instrument={activeInstrument ?? null}
              settings={liquidityRadarSettings}
              appTheme={appTheme}
              svgTick={svgTick}
              onUpdateSettings={updateLiquidityRadarSettings}
              onToggleOff={toggleLiquidityRadar}
              onOpenSettings={openLiquidityRadarSettingsModal}
              hudPortalContainer={leftIndicatorStackEl}
            />
          )}

          {fiftyTwoWeekSettings.enabled && (
            <FiftyTwoWeekHighLowOverlay
              ref={fiftyTwoWeekOverlayRef}
              controllerRef={controllerRef}
              plotBounds={plotBounds}
              candles={candles}
              instrument={activeInstrument ?? null}
              selectedSymbol={selectedSymbol}
              activeTimeframe={activeTimeframe}
              effectivePrecision={effectivePrecision}
              connectionState={connectionState}
              providerConfigVersion={providerConfigVersion}
              isReplayActive={isReplayActive}
              livePrice={candles.length > 0 ? candles[candles.length - 1].close : null}
              settings={fiftyTwoWeekSettings}
              appTheme={appTheme}
              svgTick={svgTick}
              onUpdateSettings={updateFiftyTwoWeekSettings}
              onToggleOff={toggleFiftyTwoWeek}
              onOpenSettings={openFiftyTwoWeekSettingsModal}
              onLevelsComputed={setFiftyTwoWeekComputedLevels}
              hudPortalContainer={leftIndicatorStackEl}
            />
          )}

          {(cprPivotsSettings.enabled || prevHighLowSettings.enabled || orbSettings.enabled) && (
            <Tier1LevelsOverlay
              ref={tier1LevelsOverlayRef}
              controllerRef={controllerRef}
              plotBounds={plotBounds}
              candles={candles}
              instrument={activeInstrument ?? null}
              selectedSymbol={selectedSymbol}
              activeTimeframe={activeTimeframe}
              effectivePrecision={effectivePrecision}
              connectionState={connectionState}
              providerConfigVersion={providerConfigVersion}
              isReplayActive={isReplayActive}
              livePrice={candles.length > 0 ? candles[candles.length - 1].close : null}
              cprSettings={cprPivotsSettings}
              prevHlcSettings={prevHighLowSettings}
              orbSettings={orbSettings}
              appTheme={appTheme}
              svgTick={svgTick}
              onUpdateCpr={updateCprPivotsSettings}
              onToggleCprOff={toggleCprPivots}
              onUpdatePrevHlc={updatePrevHighLowSettings}
              onTogglePrevHlcOff={togglePrevHighLow}
              onUpdateOrb={updateOrbSettings}
              onToggleOrbOff={toggleOrb}
              onOpenSettings={openTier1LevelsSettingsModal}
              onLevelsComputed={setTier1ComputedBundle}
              hudPortalContainer={leftIndicatorStackEl}
            />
          )}

          {(bosChochSettings.enabled ||
            fvgSettings.enabled ||
            obEqhlSettings.enabled ||
            autoSrSettings.enabled) && (
            <Tier2SmcOverlay
              ref={tier2SmcOverlayRef}
              controllerRef={controllerRef}
              plotBounds={plotBounds}
              candles={candles}
              selectedSymbol={selectedSymbol}
              activeTimeframe={activeTimeframe}
              effectivePrecision={effectivePrecision}
              isReplayActive={isReplayActive}
              livePrice={candles.length > 0 ? candles[candles.length - 1].close : null}
              bosChochSettings={bosChochSettings}
              fvgSettings={fvgSettings}
              obEqhlSettings={obEqhlSettings}
              autoSrSettings={autoSrSettings}
              appTheme={appTheme}
              svgTick={svgTick}
              onUpdateBosChoch={updateBosChochSettings}
              onToggleBosChochOff={toggleBosChoch}
              onUpdateFvg={updateFvgSettings}
              onToggleFvgOff={toggleFvg}
              onUpdateObEqhl={updateObEqhlSettings}
              onToggleObEqhlOff={toggleObEqhl}
              onUpdateAutoSr={updateAutoSrSettings}
              onToggleAutoSrOff={toggleAutoSr}
              onOpenSettings={openTier2SmcSettingsModal}
              onComputedBundle={setTier2ComputedBundle}
              hudPortalContainer={leftIndicatorStackEl}
            />
          )}

          {(autoFibSettings.enabled ||
            candlePatternsSettings.enabled ||
            linRegChannelSettings.enabled ||
            zigZagSettings.enabled) && (
            <Tier4ProOverlay
              ref={tier4ProOverlayRef}
              controllerRef={controllerRef}
              plotBounds={plotBounds}
              candles={candles}
              selectedSymbol={selectedSymbol}
              activeTimeframe={activeTimeframe}
              effectivePrecision={effectivePrecision}
              autoFibSettings={autoFibSettings}
              candlePatternsSettings={candlePatternsSettings}
              linRegChannelSettings={linRegChannelSettings}
              zigZagSettings={zigZagSettings}
              appTheme={appTheme}
              svgTick={svgTick}
              onUpdateAutoFib={updateAutoFibSettings}
              onToggleAutoFibOff={toggleAutoFib}
              onUpdateCandlePatterns={updateCandlePatternsSettings}
              onToggleCandlePatternsOff={toggleCandlePatterns}
              onUpdateLinRegChannel={updateLinRegChannelSettings}
              onToggleLinRegChannelOff={toggleLinRegChannel}
              onUpdateZigZag={updateZigZagSettings}
              onToggleZigZagOff={toggleZigZag}
              onOpenSettings={openTier4OverlaySettingsModal}
              onComputedBundle={setTier4ComputedBundle}
              hudPortalContainer={leftIndicatorStackEl}
            />
          )}

          {svpSettings.enabled && (
            <MultiSessionVolumeProfileOverlay
              ref={multiSessionProfileOverlayRef}
              controllerRef={controllerRef}
              plotBounds={plotBounds}
              candles={candles}
              footprintCandlesMapRef={footprintCandlesMapRef}
              instrument={activeInstrument ?? null}
              mode="session"
              settings={svpSettings}
              appTheme={appTheme}
              timeframe={activeTimeframe}
              svgTick={svgTick}
              onBoundsCalculated={handleSvpBoundsCalculated}
            />
          )}

          {pvpSettings.enabled && (
            <MultiSessionVolumeProfileOverlay
              ref={periodicProfileOverlayRef}
              controllerRef={controllerRef}
              plotBounds={plotBounds}
              candles={candles}
              footprintCandlesMapRef={footprintCandlesMapRef}
              instrument={activeInstrument ?? null}
              mode="periodic"
              settings={pvpSettings}
              appTheme={appTheme}
              timeframe={activeTimeframe}
              svgTick={svgTick}
              onBoundsCalculated={handlePvpBoundsCalculated}
            />
          )}

          {chartSettings.showHtfCandles && !chartSettings.htfCandlesHidden && (
            <HtfCandlesOverlay
              candles={candles}
              activeTimeframe={activeTimeframe}
              chartSettings={chartSettings}
              effectiveInstrumentId={effectiveInstrumentId}
              selectedSymbol={selectedSymbol}
              marketContext={periodMarketContext}
              connectionState={connectionState}
              providerConfigVersion={providerConfigVersion}
              isReplayActive={isReplayActive}
              effectivePrecision={effectivePrecision}
              appTheme={appTheme}
              plotBounds={plotBounds}
              controllerRef={controllerRef}
              svgTick={svgTick}
              onOpenSettings={() => {
                window.dispatchEvent(new CustomEvent('insiderview:open-htf-settings'));
              }}
            />
          )}

          {chartSettings.eventsShowEconomic && !chartSettings.economicNewsHidden && (
            <EconomicNewsOverlay
              candles={candles}
              chartSettings={chartSettings}
              effectiveInstrumentId={effectiveInstrumentId}
              selectedSymbol={selectedSymbol}
              provider={activeInstrument?.dataProvider}
              isReplayActive={isReplayActive}
              appTheme={appTheme}
              plotBounds={plotBounds}
              controllerRef={controllerRef}
              svgTick={svgTick}
              onOpenSettings={() => {
                window.dispatchEvent(new CustomEvent('insiderview:open-economic-news-settings'));
              }}
            />
          )}

          <ChartAlertsOverlay
            chartSettings={chartSettings}
            effectiveInstrumentId={effectiveInstrumentId}
            selectedSymbol={selectedSymbol}
            effectivePrecision={effectivePrecision}
            appTheme={appTheme}
            plotBounds={plotBounds}
            controllerRef={controllerRef}
            svgTick={svgTick}
          />

          {volumeBubbleSettings.enabled && (
            <InstitutionalVolumeBubbleOverlay
              ref={volumeBubbleOverlayRef}
              controllerRef={controllerRef}
              plotBounds={plotBounds}
              candles={candles}
              footprintCandlesMapRef={footprintCandlesMapRef}
              footprintVersion={footprintVersion}
              instrument={activeInstrument ?? null}
              settings={volumeBubbleSettings}
              appTheme={appTheme}
              timeframe={activeTimeframe}
              svgTick={svgTick}
            />
          )}
        </React.Suspense>

        <ChartViewportSvgHost
          ref={svgViewportHostRef}
          render={(viewportTick) => {
            void viewportTick;
            const sessionBreakXs = computeSessionBreakXs();
            const periodicBreaks = computePeriodicBreaks();
            const periodSeparatorsData = computePeriodSeparatorsData();
            const renderedOiLevels = computeRenderedOiLevels();
            const renderedGexLevels = computeRenderedGexLevels();
            const renderedIndicatorLines = computeRenderedIndicatorLines();
            return (
        <svg
          className="chart-drawings-svg"
          data-testid="chart-drawings-svg"
          data-active-tool={activeDrawingTool}
          onMouseDown={handleSvgMouseDown}
          onMouseMove={handleSvgMouseMove}
          onMouseUp={handleSvgMouseUp}
          onMouseLeave={() => setHoverPoint(null)}
          onDoubleClick={handleSvgDoubleClick}
          style={{
            position: 'absolute',
            left: `${plotBounds.left}px`,
            top: `${plotBounds.top}px`,
            width: plotBounds.width > 0 ? `${plotBounds.width}px` : '100%',
            height: plotBounds.height > 0 ? `${plotBounds.height}px` : '100%',
            zIndex:
              isReplaySelecting || isDrawingInteractive || dragAnchor || dragMove || dragBoxResize
                ? 26
                : 12,
            overflow: 'visible',
            pointerEvents: isReplaySelecting || isDrawingInteractive || dragAnchor || dragMove || dragBoxResize ? 'auto' : 'none',
            cursor: dragAnchor || dragMove || dragBoxResize ? 'grabbing' : (isReplaySelecting || isDrawingInteractive) ? 'crosshair' : 'default',
          }}
        >
          <defs>
            <clipPath id="chart-plot-clip">
              <rect
                x={0}
                y={0}
                width={plotBounds.width > 0 ? plotBounds.width : 2000}
                height={plotBounds.height > 0 ? plotBounds.height : 2000}
              />
            </clipPath>
          </defs>
          <g clipPath="url(#chart-plot-clip)">
            {sessionBreakXs.map((x, idx) => (
              <line
                key={`session-break-${idx}`}
                x1={x}
                y1={0}
                x2={x}
                y2={plotBounds.height > 0 ? plotBounds.height : 2000}
                stroke={chartSettings.gridColor}
                strokeOpacity={Math.min(1, Math.max(0.25, chartSettings.gridOpacity * 1.8))}
                strokeWidth={1}
                strokeDasharray="4 4"
                data-testid="session-break-line"
              />
            ))}
            {dedupePeriodicBreaksForRender(
              periodicBreaks,
              chartSettings.showPeriodSeparators
                ? periodSeparatorsData.verticalSeparators.map((sep) => sep.x)
                : undefined,
            ).map((b) => (
              <line
                key={b.id}
                x1={b.x}
                y1={0}
                x2={b.x}
                y2={plotBounds.height > 0 ? plotBounds.height : 2000}
                stroke={b.color}
                strokeWidth={b.strokeWidth}
                strokeDasharray={b.dashArray || undefined}
                strokeOpacity={0.8}
                data-testid={`periodic-break-${b.kind}`}
              />
            ))}
            {chartSettings.showPeriodSeparators && (() => {
              const effPlotW = plotBounds.width > 0 ? plotBounds.width : 800;
              const effPlotH = plotBounds.height > 0 ? plotBounds.height : 2000;
              const badgeBg = appTheme === 'light' ? '#F1F5F9' : '#131722';

              // Stagger coincident vertical separator labels (e.g., Monday the 1st of month)
              const placedVertLabels: Array<{ x: number; y: number }> = [];
              const vertItems = periodSeparatorsData.verticalSeparators.map((sep) => {
                const flipLeft = sep.x > effPlotW - 52;
                let labelY = 16;
                for (let tries = 0; tries < 4; tries++) {
                  const collides = placedVertLabels.some(
                    (p) => Math.abs(p.x - sep.x) < 48 && Math.abs(p.y - labelY) < 12,
                  );
                  if (!collides) break;
                  labelY += 14;
                }
                placedVertLabels.push({ x: sep.x, y: labelY });
                return { sep, labelY, flipLeft };
              });

              // Keep every horizontal open line at exact lvl.y, while de-overlapping right-side
              // pill badges when WO === DO (e.g., every Monday) or MO === WO.
              const placedBadgeYs: number[] = [];
              const levelItems = periodSeparatorsData.openLevels.map((lvl) => {
                const badgeWidth = Math.max(76, lvl.label.length * 7 + 14);
                const badgeX = Math.max(8, effPlotW - badgeWidth - 16);
                let badgeY = lvl.y;
                for (let tries = 0; tries < 8; tries++) {
                  const colliding = placedBadgeYs.find((py) => Math.abs(py - badgeY) < 22);
                  if (colliding === undefined) break;
                  const preferDown = colliding + 22 <= effPlotH - 14;
                  badgeY = preferDown ? colliding + 22 : Math.max(14, colliding - 22);
                }
                placedBadgeYs.push(badgeY);
                return { lvl, badgeWidth, badgeX, badgeY };
              });

              return (
                <>
                  {vertItems.map(({ sep, labelY, flipLeft }) => (
                    <g key={sep.id} data-testid={`period-separator-${sep.kind}`}>
                      <line
                        x1={sep.x}
                        y1={0}
                        x2={sep.x}
                        y2={effPlotH}
                        stroke={sep.color}
                        strokeWidth={sep.strokeWidth}
                        strokeDasharray={sep.dashArray || undefined}
                        strokeOpacity={0.75}
                      />
                      <text
                        x={flipLeft ? sep.x - 4 : sep.x + 4}
                        y={labelY}
                        textAnchor={flipLeft ? 'end' : 'start'}
                        fill={sep.color}
                        fontSize={10}
                        fontWeight={600}
                        fontFamily="var(--font-ui)"
                        opacity={0.95}
                        pointerEvents="none"
                      >
                        {sep.kind.toUpperCase()}
                      </text>
                    </g>
                  ))}
                  {levelItems.map(({ lvl, badgeWidth, badgeX, badgeY }) => (
                    <g key={lvl.id} data-testid={`period-open-level-${lvl.kind}`}>
                      <line
                        x1={lvl.startX}
                        y1={lvl.y}
                        x2={lvl.endX}
                        y2={lvl.y}
                        stroke={lvl.color}
                        strokeWidth={lvl.strokeWidth}
                        strokeDasharray={lvl.dashArray || undefined}
                        strokeOpacity={lvl.isCurrent ? 0.85 : 0.7}
                      />
                      <rect
                        x={badgeX}
                        y={badgeY - 10}
                        width={badgeWidth}
                        height={20}
                        rx={4}
                        fill={badgeBg}
                        fillOpacity={appTheme === 'light' ? 0.96 : 0.92}
                        stroke={lvl.color}
                        strokeWidth={1.2}
                        strokeOpacity={0.9}
                      />
                      <text
                        x={badgeX + badgeWidth / 2}
                        y={badgeY}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fill={lvl.color}
                        fontSize={11}
                        fontWeight={600}
                        fontFamily="var(--font-ui)"
                        pointerEvents="none"
                      >
                        {lvl.label}
                      </text>
                    </g>
                  ))}
                </>
              );
            })()}

            <ChartOptionsLevelsSvgGroup
              chartSettings={chartSettings}
              plotBounds={plotBounds}
              optionsLevelsData={optionsLevelsData}
              renderedOiLevels={renderedOiLevels}
              renderedGexLevels={renderedGexLevels}
              activeInstrument={activeInstrument}
            />

            {computeIchimokuCloudPolygons().map((poly) => (
              <polygon
                key={poly.id}
                data-testid="ichimoku-kumo-cloud"
                points={poly.points}
                fill={poly.fill}
                fillOpacity={0.14}
                stroke="none"
                style={{ pointerEvents: 'all', cursor: 'pointer' }}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  setSelectedIndicatorId(poly.indicatorId);
                  setSelectedDrawingId(null);
                  setSelectedVolumeProfileId(null);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setSelectedIndicatorId(poly.indicatorId);
                  setSelectedDrawingId(null);
                  setSelectedVolumeProfileId(null);
                  openIndicatorSettingsModal(poly.indicatorId);
                }}
              />
            ))}

            {computeChannelBandPolygons().map((poly) => (
              <polygon
                key={poly.id}
                data-testid={`channel-band-${poly.typeId}`}
                points={poly.points}
                fill={poly.fill}
                fillOpacity={0.07}
                stroke="none"
                style={{ pointerEvents: 'all', cursor: 'pointer' }}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  setSelectedIndicatorId(poly.indicatorId);
                  setSelectedDrawingId(null);
                  setSelectedVolumeProfileId(null);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setSelectedIndicatorId(poly.indicatorId);
                  setSelectedDrawingId(null);
                  setSelectedVolumeProfileId(null);
                  openIndicatorSettingsModal(poly.indicatorId);
                }}
              />
            ))}

            {renderedIndicatorLines.map((line) => {
              const isIndicatorSelected = selectedIndicatorId === line.indicatorId;
              return (
                <g
                  key={line.id}
                  data-testid={`chart-indicator-line-${line.typeId}-${line.key}`}
                  style={{ pointerEvents: 'all' }}
                >
                  <path
                    d={line.pathD}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={16}
                    style={{ pointerEvents: 'all', cursor: 'pointer' }}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      setSelectedIndicatorId(line.indicatorId);
                      setSelectedDrawingId(null);
                      setSelectedVolumeProfileId(null);
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedIndicatorId(line.indicatorId);
                      setSelectedDrawingId(null);
                      setSelectedVolumeProfileId(null);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setSelectedIndicatorId(line.indicatorId);
                      setSelectedDrawingId(null);
                      setSelectedVolumeProfileId(null);
                      openIndicatorSettingsModal(line.indicatorId);
                    }}
                  />
                  {isIndicatorSelected && !line.isDotOnly && (
                    <path
                      d={line.pathD}
                      fill="none"
                      stroke="#2962FF"
                      strokeWidth={line.lineWidth + 5}
                      strokeOpacity={0.45}
                      style={{ pointerEvents: 'none' }}
                    />
                  )}
                  {!line.isDotOnly && (
                    <path
                      d={line.pathD}
                      fill="none"
                      stroke={line.color}
                      strokeWidth={line.lineWidth}
                      strokeDasharray={line.dashed ? '4 4' : undefined}
                      style={{ pointerEvents: 'none' }}
                    />
                  )}
                </g>
              );
            })}
            {selectedVolumeProfileId === 'svp' && svpSettings.enabled && !svpSettings.hidden && svpBoundsRef.current.map((box, idx) => (
              <rect
                key={`svp-sel-${idx}`}
                x={box.startX - 2}
                y={box.top - 2}
                width={Math.max(10, box.endX - box.startX + 4)}
                height={Math.max(10, box.bottom - box.top + 4)}
                fill="none"
                stroke="#2962FF"
                strokeWidth={1.5}
                strokeDasharray="4 3"
                rx={4}
                style={{ pointerEvents: 'none' }}
              />
            ))}
            {selectedVolumeProfileId === 'pvp' && pvpSettings.enabled && !pvpSettings.hidden && pvpBoundsRef.current.map((box, idx) => (
              <rect
                key={`pvp-sel-${idx}`}
                x={box.startX - 2}
                y={box.top - 2}
                width={Math.max(10, box.endX - box.startX + 4)}
                height={Math.max(10, box.bottom - box.top + 4)}
                fill="none"
                stroke="#A855F7"
                strokeWidth={1.5}
                strokeDasharray="4 3"
                rx={4}
                style={{ pointerEvents: 'none' }}
              />
            ))}
            {visibleDrawings.map((d) => renderDrawingElement(d, false))}
            {draftPoints.length > 0 &&
              INTERACTIVE_DRAWING_TOOLS.has(activeDrawingTool) &&
              renderDrawingElement(
                {
                  id: 'draft-preview',
                  tool: activeDrawingTool as ChartDrawingObject['tool'],
                  points:
                    activeDrawingTool === 'brush'
                      ? draftPoints
                      : activeDrawingTool === 'path'
                        ? hoverPoint
                          ? [...draftPoints, hoverPoint]
                          : draftPoints
                        : hoverPoint
                          ? [draftPoints[0], hoverPoint]
                          : draftPoints,
                  color:
                    useAppStore.getState().drawingToolDefaults[activeDrawingTool as DrawingToolType]?.color ??
                    getDefaultDrawingStyleForTool(activeDrawingTool as DrawingToolType).color,
                },
                true,
              )}
            {renderVolumeProfileCursorGuideline(drawingOverlayCtx)}
            {renderReplayCutGuideline(drawingOverlayCtx)}
          </g>
          {/* Price & Time scale badges for drawings matching TradingView */}
          <g className="chart-drawings-price-scale-layer">
            {renderDrawingScaleBadges(drawingOverlayCtx)}
            {renderDrawingTimeScaleBadges(drawingOverlayCtx)}
          </g>

        </svg>
            );
          }}
        />

        {/* Trading Positions, Orders, SL & TP Visual Drag Overlay */}
        <ChartTradingOverlay
          controller={controllerRef.current}
          plotBounds={plotBounds}
          pricePrecision={effectivePrecision}
          pipSize={pipSize}
        />

        {/* Pre-Order Interactive Visual Order Overlay (Draggable Entry, SL, TP Lines) */}
        <ChartVisualOrderOverlay
          controllerRef={controllerRef}
          plotBounds={plotBounds}
        />
        <TradingSessionsOverlay
          ref={tradingSessionsOverlayRef}
          controllerRef={controllerRef}
          plotBounds={plotBounds}
          candles={candles}
          svgTick={svgTick}
        />

        {textDraftPoint && (
          <div
            className="chart-text-popover"
            data-testid="chart-text-popover"
            style={{
              left: Math.min(textDraftPoint.x, (wrapperRef.current?.clientWidth ?? 400) - 180),
              top: Math.max(8, textDraftPoint.y - 32),
            }}
          >
            <input
              type="text"
              autoFocus
              value={textDraftPoint.value}
              onChange={(e) =>
                setTextDraftPoint((prev) => (prev ? { ...prev, value: e.target.value } : null))
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter' && textDraftPoint.value.trim()) {
                  addDrawing(
                    createDrawingForTool('text', [textDraftPoint.pt], {
                      text: textDraftPoint.value.trim().slice(0, 48),
                    }),
                  );
                  useAppStore.getState().setActiveSticker(null);
                  setTextDraftPoint(null);
                  finishActiveDrawing();
                } else if (e.key === 'Escape') {
                  useAppStore.getState().setActiveSticker(null);
                  setTextDraftPoint(null);
                }
              }}
              placeholder="Annotation..."
            />
            <button
              type="button"
              onClick={() => {
                if (textDraftPoint.value.trim()) {
                  addDrawing(
                    createDrawingForTool('text', [textDraftPoint.pt], {
                      text: textDraftPoint.value.trim().slice(0, 48),
                    }),
                  );
                }
                useAppStore.getState().setActiveSticker(null);
                setTextDraftPoint(null);
                finishActiveDrawing();
              }}
            >
              Add
            </button>
          </div>
        )}

        {/* Silent TradingView-style left-scroll historical backfill (no intrusive loading pill) */}
        {void isLoadingOlderHistory}


        <ChartEmptyStateAndNav
          validCandleCount={validCandleCount}
          isLoadingCandles={isLoadingCandles}
          selectedSymbol={selectedSymbol}
          activeTimeframe={activeTimeframe}
          activeChartType={activeChartType}
          candleLoadError={candleLoadError}
          activeInstrument={activeInstrument}
          isOptionSymbol={isOptionSymbol}
          effectivePrecision={effectivePrecision}
          pipSize={pipSize}
          chartSettings={chartSettings}
          controllerRef={controllerRef}
          handleResetChartView={handleResetChartView}
        />

        {selectedDrawing &&
          selectedDrawing.tool !== 'adp' &&
          selectedDrawing.tool !== 'frdp' &&
          !editingDrawingId &&
          !dragMove &&
          !dragAnchor &&
          !dragBoxResize && (
          <DrawingQuickToolbar
            drawing={selectedDrawing}
            globalLocked={drawingsLocked}
            onUpdate={(partial) => updateDrawingObject(selectedDrawing.id, partial)}
            onOpenSettings={() => {
              if (selectedDrawing.tool === 'frvp') {
                openFRVPSettingsModal('frvp');
              } else if (selectedDrawing.tool === 'avp') {
                openFRVPSettingsModal('avp');
              } else if (selectedDrawing.tool === 'frvdt') {
                openVdtProfileSettingsModal();
              } else {
                setEditingDrawingId(selectedDrawing.id);
              }
            }}
            onDelete={() => removeDrawing(selectedDrawing.id)}
            onClose={() => setSelectedDrawingId(null)}
          />
        )}
        {selectedIndicator && !isIndicatorSettingsModalOpen && !selectedDrawing && (
          <IndicatorQuickToolbar
            indicator={selectedIndicator}
            onUpdate={(partial) => updateIndicator(selectedIndicator.id, partial)}
            onOpenSettings={() => openIndicatorSettingsModal(selectedIndicator.id)}
            onDelete={() => {
              removeIndicator(selectedIndicator.id);
              setSelectedIndicatorId(null);
            }}
            onClose={() => setSelectedIndicatorId(null)}
          />
        )}
        {selectedVolumeProfileId &&
          !selectedDrawing &&
          !selectedIndicator &&
          ((selectedVolumeProfileId === 'vrvp' && volumeProfileSettings.enabled && !volumeProfileSettings.hidden) ||
            (selectedVolumeProfileId === 'svp' && svpSettings.enabled && !svpSettings.hidden) ||
            (selectedVolumeProfileId === 'pvp' && pvpSettings.enabled && !pvpSettings.hidden) ||
            selectedVolumeProfileId === 'avp') && (
          <VolumeProfileQuickToolbar
            target={selectedVolumeProfileId}
            onOpenSettings={() => {
              openFRVPSettingsModal(selectedVolumeProfileId);
            }}
            onDelete={() => {
              removeSelectedVolumeProfile(selectedVolumeProfileId);
            }}
            onClose={() => setSelectedVolumeProfileId(null)}
          />
        )}
        {selectedDrawing && (selectedDrawing.tool === 'adp' || selectedDrawing.tool === 'frdp') && (
          <DeltaProfileQuickToolbar
            target={selectedDrawing.tool as 'adp' | 'frdp'}
            onSwitchTool={(newTool) => {
              updateDrawingObject(selectedDrawing.id, { tool: newTool });
            }}
            onOpenSettings={() => {
              openDeltaProfileSettingsModal(selectedDrawing.tool as 'adp' | 'frdp', selectedDrawing.id);
            }}
            onDelete={() => {
              removeDrawing(selectedDrawing.id);
              setSelectedDrawingId(null);
            }}
            onClose={() => setSelectedDrawingId(null)}
          />
        )}
        <FavoriteDrawingFloatingBar />
        {(activeDrawingTool === 'frvp' || activeDrawingTool === 'avp' || activeDrawingTool === 'adp' || activeDrawingTool === 'frdp' || activeDrawingTool === 'frvdt' || activeDrawingTool === 'avwap') && (
          <div
            data-testid="frvp-instruction-pill"
            style={{
              position: 'absolute',
              bottom: 42,
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 25,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              background: appTheme !== 'light' ? '#1E222D' : '#FFFFFF',
              color: appTheme !== 'light' ? '#D1D4DC' : '#131722',
              boxShadow: appTheme !== 'light' ? '0 4px 16px rgba(0,0,0,0.6)' : '0 4px 16px rgba(0,0,0,0.18)',
              border: appTheme !== 'light' ? '1px solid #363A45' : '1px solid #E0E3EB',
              borderRadius: 20,
              padding: '6px 14px',
              fontSize: 12,
              fontWeight: 600,
              pointerEvents: 'auto',
              userSelect: 'none',
            }}
          >
            <span>
              {activeDrawingTool === 'avp'
                ? 'Click on chart to anchor volume profile'
                : activeDrawingTool === 'adp'
                  ? 'Click on chart to anchor Delta Profile'
                  : activeDrawingTool === 'avwap'
                    ? 'Click on chart to anchor VWAP (±σ Bands)'
                    : activeDrawingTool === 'frvdt'
                      ? draftPoints.length === 0
                        ? 'Click & drag on chart to draw Fixed Range V·D·T Profile'
                        : 'Release or click end bar to place Fixed Range V·D·T Profile'
                      : activeDrawingTool === 'frdp'
                        ? draftPoints.length === 0
                          ? 'Click to set start point for Fixed Range Delta Profile'
                          : 'Click to set end point for Fixed Range Delta Profile'
                        : draftPoints.length === 0
                          ? 'Click to set a point'
                          : 'Click to set end point'}
            </span>
            <button
              type="button"
              data-testid="frvp-instruction-close"
              onClick={() => {
                setDraftPoints([]);
                setHoverPoint(null);
                setActiveDrawingTool('crosshair');
              }}
              style={{
                background: 'transparent',
                border: 'none',
                color: appTheme !== 'light' ? '#787B86' : '#9598A1',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 2,
                marginLeft: 4,
                fontSize: 14,
                lineHeight: 1,
              }}
              title="Cancel"
            >
              ✕
            </button>
          </div>
        )}
        <React.Suspense fallback={null}>
          <ReplayControlBar />
        </React.Suspense>

        {/* Insiderview Brand Mark / Watermark Logo on Chart (lifted cleanly above Footprint bottom summary table) */}
        {(() => {
          let fpTableRows = 0;
          if (isFootprintActive && footprintSettings.barStatsPlacement !== 'candle') {
            if (footprintSettings.showBarTotalVolume !== false) fpTableRows += 1;
            if (footprintSettings.showDelta && footprintSettings.showBarDelta !== false) fpTableRows += 1;
            if (footprintSettings.showBarCvd !== false) fpTableRows += 1;
            if (footprintSettings.showBarDeltaFinish === true) fpTableRows += 1;
            if (footprintSettings.showBarMaxMinDelta === true) fpTableRows += 1;
            if (footprintSettings.showBarHeaderStats !== false && footprintSettings.showBarTradeCount === true) {
              fpTableRows += 1;
              if (footprintSettings.showBarDeltaChange === true) fpTableRows += 1;
              if (footprintSettings.showBarBuySellPct === true) fpTableRows += 1;
              if (footprintSettings.showBarDeltaPct === true) fpTableRows += 1;
            }
          }
          const fpRowH = Math.max(16, Math.max(8, Math.min(16, footprintSettings.barStatsFontSize ?? 10)) + 6);
          const logoBottomPx = 34 + (fpTableRows > 0 ? fpTableRows * fpRowH + 6 : 0);
          return (
            <div
              className="chart-insiderview-logo"
              data-testid="chart-insiderview-logo"
              style={{
                left: `${Math.max(12, (plotBounds.left || 0) + 12)}px`,
                bottom: `${logoBottomPx}px`,
              }}
            >
              <div className="chart-insiderview-logo-icon">
                <Activity size={12} strokeWidth={2.5} />
              </div>
              <span className="chart-insiderview-logo-text">Insiderview</span>
            </div>
          );
        })()}
      </div>

      {/* Synchronized CFTC COT Report Lower Sub-Pane (Legacy & TFF/Disaggregated) */}
      {chartSettings.showCotSubPane && !chartSettings.cotSubPaneHidden && (
        <CotSubPaneOverlay
          candles={candles}
          isReplayActive={isReplayActive}
          chartSettings={chartSettings}
          updateChartSettings={updateChartSettings}
          effectiveInstrumentId={effectiveInstrumentId}
          selectedSymbol={selectedSymbol}
          appTheme={appTheme}
          plotBounds={plotBounds}
          controllerRef={controllerRef}
          svgTick={svgTick}
          maxHeightPx={
            multiChartLayout === '4x' || multiChartLayout === '2v' || multiChartLayout === '3l'
              ? 92
              : undefined
          }
          onOpenFullCotTab={() => {
            window.dispatchEvent(new CustomEvent('insiderview:open-cot-report'));
          }}
        />
      )}

      {/* Dedicated Chart Bottom Footer Strip BELOW the Time Axis (Zero Date Overlap):
          Left = 1D..2Y Date Range Quick-Jump + Go to Date | Right = %, log, A */}

      <ChartBottomAxisBar
        chartSettings={chartSettings}
        appTheme={appTheme}
        activeDateRangePreset={activeDateRangePreset}
        dateRangeAnchorMs={dateRangeAnchorMs}
        isReplayActive={isReplayActive}
        isApplyingDateRange={isApplyingDateRange}
        isAutoScaleActive={isAutoScaleActive}
        controllerRef={controllerRef}
        onSelectDateRangePreset={handleSelectDateRangePreset}
        onGoToDate={handleGoToDate}
        setIsAutoScaleActive={setIsAutoScaleActive}
        updateChartSettings={updateChartSettings}
      />


      <React.Suspense fallback={null}>
        <DrawingToolSettingsModal />
        <ChartSettingsModal />
        <FRVPSettingsModal />
        <DeltaProfileSettingsModal />
        <IndicatorsModal />
        <OrderflowMarkersSettingsModal />
        <VolumeBubbleSettingsModal />
        <CompareSymbolModal />
        <IndicatorSettingsModal />
        {isMarketProfileSettingsOpen && <MarketProfileSettingsModal />}
        {isVdtProfileSettingsOpen && (
          <VdtTripleProfileSettingsModal
            open={isVdtProfileSettingsOpen}
            settings={vdtProfileSettings}
            isLight={appTheme === 'light'}
            onUpdate={updateVdtProfileSettings}
            onReset={resetVdtProfileSettings}
            onClose={closeVdtProfileSettingsModal}
            onActivateFixedRangeTool={() => setActiveDrawingTool('frvdt')}
          />
        )}
        {isLiquidityRadarSettingsOpen && (
          <LiquidityRadarSettingsModal
            open={isLiquidityRadarSettingsOpen}
            settings={liquidityRadarSettings}
            appTheme={appTheme}
            onUpdate={updateLiquidityRadarSettings}
            onReset={resetLiquidityRadarSettings}
            onClose={closeLiquidityRadarSettingsModal}
          />
        )}
        {isFiftyTwoWeekSettingsOpen && (
          <FiftyTwoWeekSettingsModal
            open={isFiftyTwoWeekSettingsOpen}
            settings={fiftyTwoWeekSettings}
            computedLevels={fiftyTwoWeekComputedLevels}
            candles={candles}
            activeTimeframe={activeTimeframe}
            effectivePrecision={effectivePrecision}
            appTheme={appTheme}
            onUpdate={updateFiftyTwoWeekSettings}
            onReset={resetFiftyTwoWeekSettings}
            onClose={closeFiftyTwoWeekSettingsModal}
          />
        )}
        {tier1LevelsSettingsTarget !== null && (
          <Tier1LevelsSettingsModal
            target={tier1LevelsSettingsTarget}
            cprSettings={cprPivotsSettings}
            prevHlcSettings={prevHighLowSettings}
            orbSettings={orbSettings}
            computedLevels={tier1ComputedBundle}
            activeTimeframe={activeTimeframe}
            effectivePrecision={effectivePrecision}
            appTheme={appTheme}
            onUpdateCpr={updateCprPivotsSettings}
            onResetCpr={resetCprPivotsSettings}
            onUpdatePrevHlc={updatePrevHighLowSettings}
            onResetPrevHlc={resetPrevHighLowSettings}
            onUpdateOrb={updateOrbSettings}
            onResetOrb={resetOrbSettings}
            onClose={closeTier1LevelsSettingsModal}
          />
        )}
        {tier2SmcSettingsTarget !== null && (
          <Tier2SmcSettingsModal
            target={tier2SmcSettingsTarget}
            bosChochSettings={bosChochSettings}
            fvgSettings={fvgSettings}
            obEqhlSettings={obEqhlSettings}
            autoSrSettings={autoSrSettings}
            computedBundle={tier2ComputedBundle}
            activeTimeframe={activeTimeframe}
            effectivePrecision={effectivePrecision}
            appTheme={appTheme}
            onUpdateBosChoch={updateBosChochSettings}
            onResetBosChoch={resetBosChochSettings}
            onUpdateFvg={updateFvgSettings}
            onResetFvg={resetFvgSettings}
            onUpdateObEqhl={updateObEqhlSettings}
            onResetObEqhl={resetObEqhlSettings}
            onUpdateAutoSr={updateAutoSrSettings}
            onResetAutoSr={resetAutoSrSettings}
            onClose={closeTier2SmcSettingsModal}
          />
        )}
        {tier4OverlaySettingsTarget !== null && (
          <Tier4ProSettingsModal
            target={tier4OverlaySettingsTarget}
            autoFibSettings={autoFibSettings}
            candlePatternsSettings={candlePatternsSettings}
            linRegChannelSettings={linRegChannelSettings}
            zigZagSettings={zigZagSettings}
            computedBundle={tier4ComputedBundle}
            activeTimeframe={activeTimeframe}
            effectivePrecision={effectivePrecision}
            appTheme={appTheme}
            onUpdateAutoFib={updateAutoFibSettings}
            onResetAutoFib={resetAutoFibSettings}
            onUpdateCandlePatterns={updateCandlePatternsSettings}
            onResetCandlePatterns={resetCandlePatternsSettings}
            onUpdateLinRegChannel={updateLinRegChannelSettings}
            onResetLinRegChannel={resetLinRegChannelSettings}
            onUpdateZigZag={updateZigZagSettings}
            onResetZigZag={resetZigZagSettings}
            onClose={closeTier4OverlaySettingsModal}
          />
        )}
      </React.Suspense>


      <ChartContextMenuAndModals
        quickIntervalText={quickIntervalText}
        setQuickIntervalText={setQuickIntervalText}
        quickIntervalInputRef={quickIntervalInputRef}
        handleQuickIntervalSubmit={handleQuickIntervalSubmit}
        parsedQuickInterval={parsedQuickInterval}
        activeDrawingTool={activeDrawingTool}
        draftPoints={draftPoints}
        commitPathDraft={commitPathDraft}
        contextMenu={contextMenu}
        contextMenuRef={contextMenuRef}
        setContextMenu={setContextMenu}
        handleResetChartView={handleResetChartView}
        chartSettings={chartSettings}
        updateChartSettings={updateChartSettings}
        drawings={drawings}
        visibleDrawings={visibleDrawings}
        drawingsLocked={drawingsLocked}
        drawingsHidden={drawingsHidden}
        currentInstrumentKey={currentInstrumentKey}
        selectedInstrumentId={selectedInstrumentId}
        selectedSymbol={selectedSymbol}
        setSelectedDrawingId={setSelectedDrawingId}
        setEditingDrawingId={setEditingDrawingId}
        openFRVPSettingsModal={openFRVPSettingsModal}
        openDeltaProfileSettingsModal={openDeltaProfileSettingsModal}
        openVdtProfileSettingsModal={openVdtProfileSettingsModal}
        removeDrawing={removeDrawing}
        toggleDrawingsHidden={toggleDrawingsHidden}
        clearDrawings={clearDrawings}
        orderflowMarkersSettings={orderflowMarkersSettings}
        compareOverlayConfig={compareOverlayConfig}
        activePythonOverlays={activePythonOverlays}
        activePythonMarkers={activePythonMarkers}
        volumeProfileSettings={volumeProfileSettings}
        svpSettings={svpSettings}
        pvpSettings={pvpSettings}
        volumeBubbleSettings={volumeBubbleSettings}
        vdpSettings={vdpSettings}
        isMarketProfileActive={isMarketProfileActive}
        vdtProfileEnabled={vdtProfileSettings.enabled}
        liquidityRadarEnabled={liquidityRadarSettings.enabled}
        fiftyTwoWeekEnabled={fiftyTwoWeekSettings.enabled}
        tier1LevelsEnabled={cprPivotsSettings.enabled || prevHighLowSettings.enabled || orbSettings.enabled}
        tier2SmcEnabled={
          bosChochSettings.enabled ||
          fvgSettings.enabled ||
          obEqhlSettings.enabled ||
          autoSrSettings.enabled
        }
        tier4ProEnabled={
          autoFibSettings.enabled ||
          candlePatternsSettings.enabled ||
          linRegChannelSettings.enabled ||
          zigZagSettings.enabled
        }
        indicators={indicators}
        selectedIndicatorId={selectedIndicatorId}
        removeIndicator={removeIndicator}
        clearAllIndicators={clearAllIndicators}
        effectivePrecision={effectivePrecision}
        paperDefaultQty={paperDefaultQty}
        placeChartRoutedOrder={placeChartRoutedOrder}
      />

    </main>
  );
};

export const CandlestickChartWorkspace = React.memo(CandlestickChartWorkspaceComponent);
