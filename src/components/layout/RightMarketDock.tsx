import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  BarChart3,
  Bell,
  CalendarClock,
  Check,
  ChevronLeft,
  ChevronRight,
  Code2,
  FolderPlus,
  Layers,
  List,
  ListTree,
  LogOut,
  MoreHorizontal,
  Pencil,
  Plus,
  Radio,
  Settings,
  Sparkles,
  Trash2,
  User as UserIcon,
  X,
} from 'lucide-react';
import { AlertsPanel } from './AlertsPanel';
import { OrderBookDockPanel } from './OrderBookDockPanel';
import { TimeSalesDockPanel } from './TimeSalesDockPanel';
import { ObjectTreePanel } from './ObjectTreePanel';
import { InsiderPulsePanel } from '../pulse/InsiderPulsePanel';
import { TradingSessionsSettingsModal } from '../settings/TradingSessionsSettingsModal';
import { HtfCandlesSettingsModal } from '../settings/HtfCandlesSettingsModal';
import { EconomicNewsSettingsModal } from '../settings/EconomicNewsSettingsModal';
import {
  formatHtfTimeframeLabel,
  resolveEffectiveHtfTimeframes,
} from '../../chart-engine';
import { backendClient } from '../../services/backend-client';
import { matchesInstrumentDrawing } from '../../services/cloudSyncClient';
import {
  WATCHLIST_COLLAPSED_WIDTH,
  WATCHLIST_MAX_WIDTH,
  WATCHLIST_MIN_WIDTH,
  useAppStore,
} from '../../store/useAppStore';
import type {
  AppThemeId,
  Instrument,
  RightDockTab,
  WatchlistViewPrefs,
} from '../../types/market';
import {
  formatInstrumentFeedMeta,
} from '../../utils/instrument-discovery';
import { buildQuoteTickerSnapshot } from '../../utils/live-price';

const OrderBookLadderIcon: React.FC<{ size?: number; strokeWidth?: number }> = ({
  size = 22,
  strokeWidth = 1.35,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <line x1="7" y1="8.5" x2="17" y2="8.5" />
    <line x1="10.5" y1="12" x2="17" y2="12" />
    <line x1="7" y1="15.5" x2="14.5" y2="15.5" />
  </svg>
);

const DOCK_TABS: Array<{
  id: Exclude<RightDockTab, 'profile' | 'indicators' | 'papertrading' | 'calendar'>;
  label: string;
  title: string;
  Icon: React.ComponentType<{ size?: number; strokeWidth?: number }>;
}> = [
  { id: 'watchlist', label: 'List', title: 'Watchlist', Icon: List },
  { id: 'orderbook', label: 'Book', title: 'Order Book (L2 DOM & Spoof Radar)', Icon: OrderBookLadderIcon },
  { id: 'timesales', label: 'Tape', title: 'Time & Sales (Live Tape)', Icon: Activity },
  { id: 'alerts', label: 'Alerts', title: 'Alerts', Icon: Bell },
  { id: 'pulse', label: 'Pulse', title: 'Insider Pulse — Live Institutional Orderflow', Icon: Radio },
  { id: 'objects', label: 'Objects', title: 'Object Tree', Icon: ListTree },
];

function formatPrice(value: number | undefined, precision: number): string {
  if (value === undefined || !Number.isFinite(value)) return '--';
  return value.toFixed(Math.min(precision, 5));
}

function formatCompactVolume(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return '--';
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return value.toFixed(2);
}

function formatSignedPrice(value: number | undefined, precision: number): string {
  if (value === undefined || !Number.isFinite(value)) return '--';
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(Math.min(precision, 4))}`;
}

function getInstrumentAvatarMeta(inst: Instrument): { bg: string; glyph: string } {
  const base = (inst.baseCurrency || inst.symbol.slice(0, 3)).toUpperCase();
  if (base === 'BTC') return { bg: '#F7931A', glyph: '₿' };
  if (base === 'ETH') return { bg: '#627EEA', glyph: 'Ξ' };
  if (base === 'SOL') return { bg: '#14B8A6', glyph: 'S' };
  if (base === 'BNB') return { bg: '#EAB308', glyph: 'B' };
  if (base === 'XRP') return { bg: '#3B82F6', glyph: 'X' };
  if (base === 'EUR') return { bg: '#2563EB', glyph: '€' };
  if (base === 'GBP') return { bg: '#7C3AED', glyph: '£' };
  if (base === 'USD') return { bg: '#10B981', glyph: '$' };
  const palette = ['#2962FF', '#089981', '#D97706', '#7C3AED', '#DB2777', '#0284C7'];
  let hash = 0;
  for (let i = 0; i < base.length; i++) {
    hash = (hash * 31 + base.charCodeAt(i)) | 0;
  }
  return {
    bg: palette[Math.abs(hash) % palette.length],
    glyph: base.slice(0, 2),
  };
}

const WATCHLIST_ROW_HEIGHT = 38;
const WATCHLIST_OVERSCAN = 6;
const WATCHLIST_DRAG_THRESHOLD_PX = 5;

type WatchlistSortCol = 'symbol' | 'last' | 'change' | 'changePct' | 'volume';
type WatchlistSortDir = 'asc' | 'desc';

interface WatchlistDragState {
  watchlistId: string;
  fromIndex: number;
  draggedId: string;
  startY: number;
  currentY: number;
  insertionSlot: number;
}

interface WatchlistRowItemProps {
  inst: Instrument;
  rowKey: string;
  rowIndex: number;
  topOffset: number;
  dragOffsetY: number;
  isDraggingRow: boolean;
  isSelected: boolean;
  watchlistId: string;
  viewPrefs: WatchlistViewPrefs;
  gridTemplate: string;
  onSelect: (inst: Instrument) => void;
  onRemoveSymbol: (watchlistId: string, instrumentId: string) => void;
  onPointerDragStart: (e: React.PointerEvent<HTMLDivElement>, index: number, instrumentId: string) => void;
  onMouseDragStart: (e: React.MouseEvent<HTMLDivElement>, index: number, instrumentId: string) => void;
}

const WatchlistRowItem: React.FC<WatchlistRowItemProps> = React.memo(
  ({
    inst,
    rowKey,
    rowIndex,
    topOffset,
    dragOffsetY,
    isDraggingRow,
    isSelected,
    watchlistId,
    viewPrefs,
    gridTemplate,
    onSelect,
    onRemoveSymbol,
    onPointerDragStart,
    onMouseDragStart,
  }) => {
    const snap = useAppStore((s) => s.tickerSnapshots[inst.id] ?? s.tickerSnapshots[inst.symbol]);
    const prevPriceRef = useRef<number | undefined>(snap?.lastPrice);
    const [tickDir, setTickDir] = useState<'up' | 'down' | null>(null);

    useEffect(() => {
      const curr = snap?.lastPrice;
      const prev = prevPriceRef.current;
      if (curr !== undefined && prev !== undefined && curr !== prev) {
        setTickDir(curr > prev ? 'up' : 'down');
        prevPriceRef.current = curr;
        const t = window.setTimeout(() => setTickDir(null), 950);
        return () => window.clearTimeout(t);
      }
      prevPriceRef.current = curr;
      return undefined;
    }, [snap?.lastPrice]);

    const feedMeta = formatInstrumentFeedMeta(inst);
    const avatar = getInstrumentAvatarMeta(inst);
    const isFutures = inst.productType === 'FUTURES';

    const hasChange = snap?.changePercent !== undefined && Number.isFinite(snap.changePercent);
    const changeClass = snap?.changePercent !== undefined && snap.changePercent >= 0 ? 'up' : 'down';

    return (
      <div
        className={`watchlist-row ${isSelected ? 'selected' : ''} ${isDraggingRow ? 'wl-dragging' : ''} ${
          viewPrefs.tableView ? 'table-view' : ''
        }`}
        data-testid={`watchlist-row-${rowKey}`}
        data-dragging={isDraggingRow ? 'true' : 'false'}
        onPointerDown={(e) => onPointerDragStart(e, rowIndex, inst.id)}
        onMouseDown={(e) => onMouseDragStart(e, rowIndex, inst.id)}
        style={{
          position: 'absolute',
          top: `${topOffset}px`,
          left: 0,
          right: 0,
          height: `${WATCHLIST_ROW_HEIGHT}px`,
          transform: isDraggingRow ? `translateY(${dragOffsetY}px)` : undefined,
        }}
      >
        <button
          type="button"
          role="listitem"
          draggable={false}
          data-testid={`watchlist-item-${inst.symbol}`}
          data-instrument-id={inst.id}
          title={`${inst.symbol} — ${feedMeta.badgeText} (${inst.displayName})`}
          className={`watchlist-item ${isSelected ? 'selected' : ''}`}
          style={{ gridTemplateColumns: gridTemplate }}
          onClick={() => onSelect(inst)}
        >
          <div className="wl-cell-symbol">
            {viewPrefs.showLogo && (
              <span
                className="wl-avatar"
                style={{ backgroundColor: avatar.bg }}
                aria-hidden="true"
              >
                {avatar.glyph}
              </span>
            )}
            <div className="wl-symbol-stack">
              <div className="wl-sym-line">
                <span className="wl-symbol">{inst.symbol}</span>
              </div>
              {viewPrefs.symbolDisplay === 'description' && (
                <span className="wl-name">{inst.displayName}</span>
              )}
            </div>
          </div>

          <div
            className="wl-metrics-group"
            data-testid={
              isFutures ? `watchlist-metrics-FUTURES-${inst.symbol}` : `watchlist-metrics-${inst.symbol}`
            }
            style={{ display: 'contents' }}
          >
            {viewPrefs.showLast && (
              <div className={`wl-cell-num wl-last ${tickDir ? `tick-${tickDir}` : ''}`}>
                {formatPrice(snap?.lastPrice, inst.pricePrecision)}
              </div>
            )}
            {viewPrefs.showChange && (
              <div className={`wl-cell-num wl-chg-abs ${hasChange ? changeClass : ''}`}>
                {hasChange
                  ? formatSignedPrice(snap?.changeAbs, inst.pricePrecision)
                  : '--'}
              </div>
            )}
            {viewPrefs.showChangePct && (
              <div className={`wl-cell-num wl-chg ${hasChange ? changeClass : ''}`}>
                {hasChange
                  ? `${snap!.changePercent! >= 0 ? '+' : ''}${snap!.changePercent!.toFixed(2)}%`
                  : '--'}
              </div>
            )}
            {viewPrefs.showVolume && (
              <div className="wl-cell-num wl-vol">{formatCompactVolume(snap?.volume)}</div>
            )}
          </div>
        </button>

        <div className="wl-order-actions">
          <button
            type="button"
            className="wl-mini-btn remove"
            data-testid={`watchlist-remove-${inst.id}`}
            title="Remove from watchlist"
            aria-label={`Remove ${inst.symbol} from watchlist`}
            onClick={(e) => {
              e.stopPropagation();
              onRemoveSymbol(watchlistId, inst.id);
            }}
          >
            <X size={12} strokeWidth={1.75} />
          </button>
        </div>
      </div>
    );
  },
);

type LayerSectionId = 'volumeProfile' | 'options' | 'periods' | 'sessions';
type LayerFlyoutId = LayerSectionId;

const LAYERS_TOP_SAFE_MARGIN = 76; // Below TitleBar (32px) + TopToolbar (38px) + gap
const LAYERS_BOTTOM_SAFE_MARGIN = 30; // Above StatusBar (24px) + margin

/**
 * Compute fixed `top` for the Chart Layers popover so it opens vertically centered
 * across from the Layers rail button and expands both up and down from that center
 * while remaining within safe viewport bounds.
 */
export function computeLayersPopoverTop({
  anchorCenterY,
  popoverHeight,
  viewportHeight,
  topSafeMargin = LAYERS_TOP_SAFE_MARGIN,
  bottomSafeMargin = LAYERS_BOTTOM_SAFE_MARGIN,
}: {
  anchorCenterY: number;
  popoverHeight: number;
  viewportHeight: number;
  topSafeMargin?: number;
  bottomSafeMargin?: number;
}): number {
  const maxAvailableHeight = Math.max(120, viewportHeight - topSafeMargin - bottomSafeMargin);
  const clampedHeight = Math.min(Math.max(popoverHeight, 0), maxAvailableHeight);
  const maxAllowedTop = Math.max(
    topSafeMargin,
    viewportHeight - clampedHeight - bottomSafeMargin,
  );
  const idealTop = anchorCenterY - clampedHeight / 2;
  return Math.max(topSafeMargin, Math.min(maxAllowedTop, Math.round(idealTop)));
}

interface LayersFlyoutTriggerProps {
  id: LayerSectionId;
  title: string;
  isOpen: boolean;
  activeCount?: number;
  onHoverEnter: (id: LayerSectionId) => void;
  onHoverLeave: () => void;
  onClickToggle: (id: LayerSectionId) => void;
  setTriggerRef: (id: LayerSectionId, el: HTMLElement | null) => void;
}

const LayersFlyoutTrigger: React.FC<LayersFlyoutTriggerProps> = ({
  id,
  title,
  isOpen,
  activeCount = 0,
  onHoverEnter,
  onHoverLeave,
  onClickToggle,
  setTriggerRef,
}) => (
  <div
    className="layers-accordion-group"
    data-testid={`layers-section-group-${id}`}
    ref={(el) => setTriggerRef(id, el)}
    onMouseEnter={() => onHoverEnter(id)}
    onMouseLeave={onHoverLeave}
  >
    <button
      type="button"
      className={`layers-accordion-trigger layers-flyout-trigger ${isOpen ? 'open' : ''}`}
      data-testid={`layers-section-${id}`}
      aria-expanded={isOpen}
      aria-haspopup="menu"
      onClick={() => onClickToggle(id)}
    >
      <ChevronLeft
        size={14}
        className={`layers-accordion-arrow ${isOpen ? 'expanded' : ''}`}
        aria-hidden="true"
      />
      <span className="layers-accordion-title-wrap" style={{ flex: 1, justifyContent: 'space-between' }}>
        <span>{title}</span>
        {activeCount > 0 && (
          <span className="layers-accordion-active-pill" title={`${activeCount} active`}>
            {activeCount}
          </span>
        )}
      </span>
    </button>
  </div>
);

export const RightMarketDock: React.FC = () => {
  const instruments = useAppStore((s) => s.instruments);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const watchlists = useAppStore((s) => s.watchlists);
  const activeWatchlistId = useAppStore((s) => s.activeWatchlistId);
  const rightDockTab = useAppStore((s) => s.rightDockTab);
  const activeWorkspace = useAppStore((s) => s.activeWorkspace);
  const setActiveWorkspace = useAppStore((s) => s.setActiveWorkspace);
  const workspaceLayout = useAppStore((s) => s.workspaceLayout);
  const currentUser = useAppStore((s) => s.currentUser);
  const appTheme = useAppStore((s) => s.appTheme);
  const authSessionExpiresAt = useAppStore((s) => s.authSessionExpiresAt);

  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const visibleRangeRef = useRef({ start: 0, end: 15 });
  const [scrollTop, setScrollTop] = useState(0);
  const [listViewportHeight, setListViewportHeight] = useState(0);

  const setSelectedInstrument = useAppStore((s) => s.setSelectedInstrument);
  const setActiveWatchlistId = useAppStore((s) => s.setActiveWatchlistId);
  const createUserWatchlist = useAppStore((s) => s.createUserWatchlist);
  const renameUserWatchlist = useAppStore((s) => s.renameUserWatchlist);
  const deleteUserWatchlist = useAppStore((s) => s.deleteUserWatchlist);
  const removeSymbolFromWatchlist = useAppStore((s) => s.removeSymbolFromWatchlist);
  const reorderSymbolInWatchlist = useAppStore((s) => s.reorderSymbolInWatchlist);
  const openHeaderSearch = useAppStore((s) => s.openHeaderSearch);
  const setRightDockTab = useAppStore((s) => s.setRightDockTab);
  const setWatchlistWidth = useAppStore((s) => s.setWatchlistWidth);
  const setWorkspaceLayout = useAppStore((s) => s.setWorkspaceLayout);
  const setAppTheme = useAppStore((s) => s.setAppTheme);
  const clearAuthSessionAndResetWorkspace = useAppStore(
    (s) => s.clearAuthSessionAndResetWorkspace,
  );
  const volumeProfileSettings = useAppStore((s) => s.volumeProfileSettings);
  const toggleVolumeProfile = useAppStore((s) => s.toggleVolumeProfile);
  const frvpSettings = useAppStore((s) => s.frvpSettings);
  const toggleFRVP = useAppStore((s) => s.toggleFRVP);
  const activeDrawingTool = useAppStore((s) => s.activeDrawingTool);
  const setActiveDrawingTool = useAppStore((s) => s.setActiveDrawingTool);
  const svpSettings = useAppStore((s) => s.svpSettings);
  const toggleSVP = useAppStore((s) => s.toggleSVP);
  const pvpSettings = useAppStore((s) => s.pvpSettings);
  const togglePVP = useAppStore((s) => s.togglePVP);
  const volumeBubbleSettings = useAppStore((s) => s.volumeBubbleSettings);
  const toggleVolumeBubbles = useAppStore((s) => s.toggleVolumeBubbles);
  const setVolumeBubbleSettingsModalOpen = useAppStore((s) => s.setVolumeBubbleSettingsModalOpen);
  const isMarketProfileActive = useAppStore((s) => s.isMarketProfileActive);
  const toggleMarketProfile = useAppStore((s) => s.toggleMarketProfile);
  const openMarketProfileSettingsModal = useAppStore((s) => s.openMarketProfileSettingsModal);
  const vdtProfileSettings = useAppStore((s) => s.vdtProfileSettings);
  const toggleVdtProfile = useAppStore((s) => s.toggleVdtProfile);
  const openVdtProfileSettingsModal = useAppStore((s) => s.openVdtProfileSettingsModal);
  const liquidityRadarSettings = useAppStore((s) => s.liquidityRadarSettings);
  const toggleLiquidityRadar = useAppStore((s) => s.toggleLiquidityRadar);
  const openLiquidityRadarSettingsModal = useAppStore((s) => s.openLiquidityRadarSettingsModal);
  const drawings = useAppStore((s) => s.drawings);
  const hasActiveFrvdt = useMemo(() => {
    if (activeDrawingTool === 'frvdt') return true;
    const instKey = selectedInstrumentId || `SYM:${selectedSymbol}`;
    return drawings.some(
      (d) =>
        d.tool === 'frvdt' &&
        d.visible !== false &&
        matchesInstrumentDrawing(d.instrumentId, instKey, selectedSymbol),
    );
  }, [activeDrawingTool, drawings, selectedInstrumentId, selectedSymbol]);
  const openFRVPSettingsModal = useAppStore((s) => s.openFRVPSettingsModal);
  const chartSettings = useAppStore((s) => s.chartSettings);
  const updateChartSettings = useAppStore((s) => s.updateChartSettings);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);

  const [layersOpen, setLayersOpen] = useState(false);
  const [sessionSettingsOpen, setSessionSettingsOpen] = useState(false);
  const [htfSettingsOpen, setHtfSettingsOpen] = useState(false);
  const [economicNewsSettingsOpen, setEconomicNewsSettingsOpen] = useState(false);
  const [activeLayerFlyout, setActiveLayerFlyout] = useState<LayerFlyoutId | null>(null);
  const flyoutCloseTimerRef = useRef<number | null>(null);
  const layerTriggerRefs = useRef<Partial<Record<LayerFlyoutId, HTMLElement | null>>>({});
  const layersFlyoutRef = useRef<HTMLDivElement | null>(null);
  const [flyoutPos, setFlyoutPos] = useState<{
    top: number;
    left?: number;
    right?: number;
    maxHeight: number;
  }>({
    top: LAYERS_TOP_SAFE_MARGIN,
    right: WATCHLIST_COLLAPSED_WIDTH + 272,
    maxHeight: 500,
  });

  const clearFlyoutCloseTimer = useCallback(() => {
    if (flyoutCloseTimerRef.current !== null) {
      window.clearTimeout(flyoutCloseTimerRef.current);
      flyoutCloseTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearFlyoutCloseTimer();
    };
  }, [clearFlyoutCloseTimer]);

  const scheduleFlyoutClose = useCallback(() => {
    clearFlyoutCloseTimer();
    flyoutCloseTimerRef.current = window.setTimeout(() => {
      flyoutCloseTimerRef.current = null;
      const activeEl = document.activeElement;
      if (activeEl && layersFlyoutRef.current?.contains(activeEl)) {
        const tag = activeEl.tagName;
        if (tag === 'SELECT' || tag === 'INPUT') {
          return;
        }
      }
      setActiveLayerFlyout(null);
    }, 180);
  }, [clearFlyoutCloseTimer]);

  const handleFlyoutHoverEnter = useCallback(
    (id: LayerFlyoutId) => {
      clearFlyoutCloseTimer();
      setActiveLayerFlyout(id);
    },
    [clearFlyoutCloseTimer],
  );

  const handleFlyoutClickToggle = useCallback(
    (id: LayerFlyoutId) => {
      clearFlyoutCloseTimer();
      setActiveLayerFlyout((prev) => (prev === id ? null : id));
    },
    [clearFlyoutCloseTimer],
  );

  const setLayerTriggerRef = useCallback((id: LayerFlyoutId, el: HTMLElement | null) => {
    layerTriggerRefs.current[id] = el;
  }, []);

  const [layersPos, setLayersPos] = useState<{ top: number; left?: number; right?: number }>({
    top: LAYERS_TOP_SAFE_MARGIN,
    right: WATCHLIST_COLLAPSED_WIDTH + 6,
  });
  const isCustomScriptOpen = useAppStore((s) => s.isPythonStudioOpen);
  const isAiAssistantOpen = useAppStore((s) => s.isAiAssistantOpen);
  const layersWrapRef = useRef<HTMLDivElement | null>(null);
  const layersBtnRef = useRef<HTMLButtonElement | null>(null);
  const layersPopoverRef = useRef<HTMLDivElement | null>(null);

  const computeLayersPlacement = useCallback(
    (popoverHeight: number, btnOverride?: HTMLElement | null) => {
      const btnEl = btnOverride ?? layersBtnRef.current;
      const btnRect = btnEl?.getBoundingClientRect();
      const dockEl =
        btnEl?.closest('.right-watchlist') ?? layersWrapRef.current?.closest('.right-watchlist');
      const dockRect = dockEl?.getBoundingClientRect();
      const isDockCollapsed = workspaceLayout.watchlistCollapsed;
      const effectiveDockWidth = isDockCollapsed
        ? WATCHLIST_COLLAPSED_WIDTH
        : workspaceLayout.watchlistWidth;

      const viewportW = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280;
      const viewportH = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 800;
      const maxHorizontalOffset = Math.max(8, viewportW - 268);

      const isDockOnLeft = Boolean(
        dockRect && dockRect.width > 0 && dockRect.left + dockRect.width / 2 < viewportW / 2,
      );
      const anchorCenterY =
        btnRect && (btnRect.height > 0 || btnRect.top > 0)
          ? btnRect.top + btnRect.height / 2
          : viewportH / 2;
      const top = computeLayersPopoverTop({
        anchorCenterY,
        popoverHeight,
        viewportHeight: viewportH,
      });

      if (isDockOnLeft) {
        const rawLeft =
          dockRect && dockRect.width > 0
            ? Math.round(dockRect.right + 6)
            : effectiveDockWidth + 6;
        return { top, left: Math.max(8, Math.min(maxHorizontalOffset, rawLeft)) };
      }

      const stNow = useAppStore.getState();
      const extraDockedWidth = stNow.isAiAssistantOpen
        ? stNow.aiAssistantPanelWidth || 0
        : stNow.isPythonStudioOpen
          ? stNow.customScriptPanelWidth || 0
          : 0;
      const baseRight =
        dockRect && dockRect.width > 0
          ? Math.round(viewportW - dockRect.left + 6)
          : effectiveDockWidth + 6;
      const rawRight = baseRight + extraDockedWidth;
      return { top, right: Math.max(8, Math.min(maxHorizontalOffset, rawRight)) };
    },
    [
      isAiAssistantOpen,
      isCustomScriptOpen,
      workspaceLayout.watchlistCollapsed,
      workspaceLayout.watchlistWidth,
    ],
  );

  const updateLayersPosition = useCallback(() => {
    const popoverEl = layersPopoverRef.current;
    if (!popoverEl) return;

    const borderHeight = Math.max(0, popoverEl.offsetHeight - popoverEl.clientHeight);
    const scrollNaturalHeight =
      popoverEl.scrollHeight > 0 ? popoverEl.scrollHeight + borderHeight : 0;
    const rectHeight = popoverEl.getBoundingClientRect().height;
    const naturalHeight =
      popoverEl.scrollHeight > popoverEl.clientHeight && scrollNaturalHeight > 0
        ? scrollNaturalHeight
        : popoverEl.offsetHeight || scrollNaturalHeight || rectHeight || 240;

    const next = computeLayersPlacement(naturalHeight);
    setLayersPos((prev) =>
      prev.top === next.top && prev.left === next.left && prev.right === next.right ? prev : next,
    );
  }, [computeLayersPlacement]);

  const updateFlyoutPosition = useCallback(() => {
    if (!activeLayerFlyout) return;
    const viewportW = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280;
    const viewportH = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 800;
    const popoverRect = layersPopoverRef.current?.getBoundingClientRect();
    const triggerRect = layerTriggerRefs.current[activeLayerFlyout]?.getBoundingClientRect();
    const flyoutCard = layersFlyoutRef.current?.querySelector('.layers-flyout-card') as HTMLElement | null;
    const measuredFlyoutH = flyoutCard?.offsetHeight || layersFlyoutRef.current?.offsetHeight || 220;

    const maxAvailableH = Math.max(160, viewportH - LAYERS_TOP_SAFE_MARGIN - LAYERS_BOTTOM_SAFE_MARGIN);
    const effectiveH = Math.min(measuredFlyoutH, maxAvailableH);
    const rawTop = triggerRect && triggerRect.top > 0 ? Math.round(triggerRect.top - 6) : layersPos.top;
    const maxTop = Math.max(LAYERS_TOP_SAFE_MARGIN, viewportH - effectiveH - LAYERS_BOTTOM_SAFE_MARGIN);
    const top = Math.max(LAYERS_TOP_SAFE_MARGIN, Math.min(maxTop, rawTop));
    const maxHeight = Math.max(140, viewportH - top - LAYERS_BOTTOM_SAFE_MARGIN);

    const hasMeasuredPopover = Boolean(popoverRect && popoverRect.width > 0);
    if (layersPos.left !== undefined) {
      // Dock is on left: open flyout adjacent to main popover without going off screen
      const leftAnchor = hasMeasuredPopover ? Math.round(popoverRect!.right) : layersPos.left + 260;
      const left = Math.max(8, Math.min(Math.max(8, viewportW - 300), leftAnchor));
      setFlyoutPos({ top, left, maxHeight });
      return;
    }

    // Standard right dock: open flyout strictly on the LEFT of CHART LAYERS popover
    const rawRight = hasMeasuredPopover
      ? Math.round(viewportW - popoverRect!.left)
      : (layersPos.right ?? WATCHLIST_COLLAPSED_WIDTH + 6) + 260;
    const maxRight = Math.max(8, viewportW - 310);
    const right = Math.max(8, Math.min(maxRight, rawRight));
    setFlyoutPos({ top, right, maxHeight });
  }, [activeLayerFlyout, layersPos.left, layersPos.right, layersPos.top]);

  const aiAssistantPanelWidthForLayers = useAppStore((s) =>
    layersOpen ? s.aiAssistantPanelWidth : 0,
  );
  const customScriptPanelWidthForLayers = useAppStore((s) =>
    layersOpen ? s.customScriptPanelWidth : 0,
  );

  useLayoutEffect(() => {
    if (!layersOpen) {
      clearFlyoutCloseTimer();
      setActiveLayerFlyout(null);
      return;
    }
    updateLayersPosition();
  }, [
    layersOpen,
    activeLayerFlyout,
    sessionSettingsOpen,
    rightDockTab,
    isAiAssistantOpen,
    isCustomScriptOpen,
    aiAssistantPanelWidthForLayers,
    customScriptPanelWidthForLayers,
    workspaceLayout.watchlistCollapsed,
    workspaceLayout.watchlistWidth,
    updateLayersPosition,
    clearFlyoutCloseTimer,
  ]);

  useLayoutEffect(() => {
    if (!layersOpen || !activeLayerFlyout) return;
    updateFlyoutPosition();
  }, [
    layersOpen,
    activeLayerFlyout,
    chartSettings.showTradingSessions,
    updateFlyoutPosition,
  ]);

  useEffect(() => {
    const handleOpenPeriodsFlyout = () => {
      clearFlyoutCloseTimer();
      setLayersPos(computeLayersPlacement(240, layersBtnRef.current));
      setLayersOpen(true);
      setActiveLayerFlyout('periods');
    };
    const handleOpenHtfSettings = () => {
      setLayersOpen(false);
      setActiveLayerFlyout(null);
      setHtfSettingsOpen(true);
    };
    const handleOpenEconomicNewsSettings = () => {
      setLayersOpen(false);
      setActiveLayerFlyout(null);
      setEconomicNewsSettingsOpen(true);
    };
    window.addEventListener('insiderview:open-periods-flyout', handleOpenPeriodsFlyout);
    window.addEventListener('insiderview:open-htf-settings', handleOpenHtfSettings);
    window.addEventListener('insiderview:open-economic-news-settings', handleOpenEconomicNewsSettings);
    return () => {
      window.removeEventListener('insiderview:open-periods-flyout', handleOpenPeriodsFlyout);
      window.removeEventListener('insiderview:open-htf-settings', handleOpenHtfSettings);
      window.removeEventListener('insiderview:open-economic-news-settings', handleOpenEconomicNewsSettings);
    };
  }, [clearFlyoutCloseTimer, computeLayersPlacement]);

  useEffect(() => {
    if (!layersOpen) return;
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      const inTrigger = Boolean(target && layersWrapRef.current?.contains(target));
      const inPopover = Boolean(target && layersPopoverRef.current?.contains(target));
      const inFlyout = Boolean(target && layersFlyoutRef.current?.contains(target));
      if (!inTrigger && !inPopover && !inFlyout) {
        setLayersOpen(false);
        setActiveLayerFlyout(null);
      }
    };
    const handleReposition = () => {
      updateLayersPosition();
      updateFlyoutPosition();
    };
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && layersPopoverRef.current) {
      resizeObserver = new ResizeObserver(handleReposition);
      resizeObserver.observe(layersPopoverRef.current);
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    window.addEventListener('resize', handleReposition);
    return () => {
      resizeObserver?.disconnect();
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      window.removeEventListener('resize', handleReposition);
    };
  }, [layersOpen, updateLayersPosition, updateFlyoutPosition]);

  const [newWatchlistName, setNewWatchlistName] = useState('');
  const [showCreateWatchlist, setShowCreateWatchlist] = useState(false);
  const [showRenameWatchlist, setShowRenameWatchlist] = useState(false);
  const [showCustomizeMenu, setShowCustomizeMenu] = useState(false);
  const customizeWrapRef = useRef<HTMLDivElement | null>(null);
  const wlViewPrefs = useAppStore((s) => s.watchlistViewPrefs);
  const updateWatchlistViewPrefs = useAppStore((s) => s.updateWatchlistViewPrefs);
  const setTickerSnapshot = useAppStore((s) => s.setTickerSnapshot);
  const [renameValue, setRenameValue] = useState('');
  const [wlSort, setWlSort] = useState<{ col: WatchlistSortCol | null; dir: WatchlistSortDir }>({
    col: null,
    dir: 'desc',
  });
  const wlSortCol = wlSort.col;
  const wlSortDir = wlSort.dir;
  const tickerSnapshots = useAppStore((s) =>
    s.rightDockTab === 'watchlist' && wlSortCol && wlSortCol !== 'symbol' ? s.tickerSnapshots : null,
  );

  const handleWlSortClick = useCallback((col: WatchlistSortCol) => {
    setWlSort((prev) => {
      if (prev.col !== col) return { col, dir: 'desc' };
      if (prev.dir === 'desc') return { col, dir: 'asc' };
      return { col: null, dir: 'desc' };
    });
  }, []);

  if (typeof window !== 'undefined' && (window as any).__componentRenderCounts) {
    (window as any).__componentRenderCounts.rightMarketDock =
      ((window as any).__componentRenderCounts.rightMarketDock || 0) + 1;
  }

  useEffect(() => {
    if (rightDockTab === 'indicators') {
      setRightDockTab('watchlist');
    }
  }, [rightDockTab, setRightDockTab]);

  // Open ForexFactory Economic Calendar in a dedicated full-width top tab when triggered from chart countdown badge
  useEffect(() => {
    const onOpenCalendar = () => {
      if (useAppStore.getState().isPythonStudioOpen) {
        useAppStore.getState().setPythonStudioOpen(false);
      }
      if (useAppStore.getState().isAiAssistantOpen) {
        useAppStore.getState().setAiAssistantOpen(false);
      }
      setActiveWorkspace('calendar');
    };
    const onOpenCot = () => {
      if (useAppStore.getState().isPythonStudioOpen) {
        useAppStore.getState().setPythonStudioOpen(false);
      }
      if (useAppStore.getState().isAiAssistantOpen) {
        useAppStore.getState().setAiAssistantOpen(false);
      }
      setActiveWorkspace('cot');
    };
    window.addEventListener('insiderview:open-economic-calendar', onOpenCalendar);
    window.addEventListener('insiderview:open-cot-report', onOpenCot);
    return () => {
      window.removeEventListener('insiderview:open-economic-calendar', onOpenCalendar);
      window.removeEventListener('insiderview:open-cot-report', onOpenCot);
    };
  }, [setActiveWorkspace]);
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef<{
    source: 'pointer' | 'mouse';
    clientX: number;
    initialWidth: number;
  } | null>(null);
  const [rowDragState, setRowDragState] = useState<WatchlistDragState | null>(null);
  const rowDragStateRef = useRef<WatchlistDragState | null>(null);
  const rowPendingDragRef = useRef<{
    source: 'pointer' | 'mouse';
    watchlistId: string;
    fromIndex: number;
    draggedId: string;
    startX: number;
    startY: number;
    active: boolean;
    listLength: number;
  } | null>(null);
  const suppressRowClickRef = useRef(false);

  const activeUserWatchlist = useMemo(
    () => watchlists.find((w) => w.id === activeWatchlistId) ?? watchlists[0] ?? null,
    [watchlists, activeWatchlistId],
  );

  const activeInstrument = useMemo(
    () =>
      instruments.find((i) => i.id === selectedInstrumentId) ||
      instruments.find((i) => i.symbol === selectedSymbol),
    [instruments, selectedInstrumentId, selectedSymbol],
  );

  const rawWatchlistInstruments = useMemo(() => {
    if (!activeUserWatchlist) {
      return [];
    }
    const byId = new Map(instruments.map((inst) => [inst.id, inst]));
    return activeUserWatchlist.symbols
      .map((id) => byId.get(id))
      .filter((item): item is Instrument => Boolean(item));
  }, [instruments, activeUserWatchlist]);

  const watchlistInstruments = useMemo(() => {
    if (!wlSortCol) return rawWatchlistInstruments;
    const getNumericSortVal = (inst: Instrument): number | null => {
      const q = tickerSnapshots?.[inst.id] ?? tickerSnapshots?.[inst.symbol];
      if (!q) return null;
      const raw =
        wlSortCol === 'last'
          ? q.lastPrice
          : wlSortCol === 'change'
            ? q.changeAbs
            : wlSortCol === 'changePct'
              ? q.changePercent
              : q.volume;
      return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    };
    return [...rawWatchlistInstruments].sort((a, b) => {
      if (wlSortCol === 'symbol') {
        const diff = a.symbol.localeCompare(b.symbol);
        return wlSortDir === 'asc' ? diff : -diff;
      }
      const va = getNumericSortVal(a);
      const vb = getNumericSortVal(b);
      if (va === null && vb === null) return 0;
      // Always sink missing / unhydrated quotes to the bottom regardless of sort direction
      if (va === null) return 1;
      if (vb === null) return -1;
      const diff = va - vb;
      return wlSortDir === 'asc' ? diff : -diff;
    });
  }, [rawWatchlistInstruments, tickerSnapshots, wlSortCol, wlSortDir]);
  const watchlistInstrumentsRef = useRef<Instrument[]>(watchlistInstruments);
  watchlistInstrumentsRef.current = watchlistInstruments;
  const rowDragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    return () => {
      rowDragCleanupRef.current?.();
      rowDragCleanupRef.current = null;
      document.body.classList.remove('iv-reordering-watchlist');
    };
  }, []);

  const handleCreateWatchlist = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newWatchlistName.trim()) return;
    createUserWatchlist(newWatchlistName);
    setNewWatchlistName('');
    setShowCreateWatchlist(false);
  };

  const handleRenameWatchlist = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeUserWatchlist || !renameValue.trim()) return;
    renameUserWatchlist(activeUserWatchlist.id, renameValue);
    setShowRenameWatchlist(false);
  };

  const handleVerticalTabClick = useCallback(
    (id: Exclude<RightDockTab, 'profile'>) => {
      if (useAppStore.getState().isPythonStudioOpen) {
        useAppStore.getState().setPythonStudioOpen(false);
      }
      if (useAppStore.getState().isAiAssistantOpen) {
        useAppStore.getState().setAiAssistantOpen(false);
      }
      if (workspaceLayout.watchlistCollapsed) {
        setRightDockTab(id);
        setWorkspaceLayout({ watchlistCollapsed: false });
        void backendClient.saveWorkspaceLayout({
          ...workspaceLayout,
          watchlistCollapsed: false,
        });
      } else if (rightDockTab === id) {
        setWorkspaceLayout({ watchlistCollapsed: true });
        void backendClient.saveWorkspaceLayout({
          ...workspaceLayout,
          watchlistCollapsed: true,
        });
      } else {
        setRightDockTab(id);
      }
    },
    [
      rightDockTab,
      setRightDockTab,
      setWorkspaceLayout,
      workspaceLayout,
    ],
  );

  const beginPanelResize = useCallback(
    (source: 'pointer' | 'mouse', clientX: number) => {
      if (workspaceLayout.watchlistCollapsed || dragStartRef.current) return;
      dragStartRef.current = {
        source,
        clientX,
        initialWidth: workspaceLayout.watchlistWidth,
      };
      setIsDragging(true);
    },
    [workspaceLayout.watchlistCollapsed, workspaceLayout.watchlistWidth],
  );

  const handleResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || workspaceLayout.watchlistCollapsed) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore synthetic environments without active pointer capture
      }
      beginPanelResize('pointer', e.clientX);
    },
    [beginPanelResize, workspaceLayout.watchlistCollapsed],
  );

  const handleResizeMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (e.button !== 0 || workspaceLayout.watchlistCollapsed || dragStartRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      beginPanelResize('mouse', e.clientX);
    },
    [beginPanelResize, workspaceLayout.watchlistCollapsed],
  );

  useEffect(() => {
    if (!isDragging) return;
    document.body.classList.add('iv-resizing-panel');

    const handleMove = (clientX: number) => {
      if (!dragStartRef.current) return;
      const deltaX = dragStartRef.current.clientX - clientX;
      const clamped = Math.round(
        Math.max(
          WATCHLIST_MIN_WIDTH,
          Math.min(WATCHLIST_MAX_WIDTH, dragStartRef.current.initialWidth + deltaX),
        ),
      );
      setWatchlistWidth(clamped);
    };

    const onPointerMove = (ev: PointerEvent) => handleMove(ev.clientX);
    const onMouseMove = (ev: MouseEvent) => handleMove(ev.clientX);

    const handleFinish = () => {
      dragStartRef.current = null;
      setIsDragging(false);
      document.body.classList.remove('iv-resizing-panel');
      const latestLayout = useAppStore.getState().workspaceLayout;
      void backendClient.saveWorkspaceLayout(latestLayout);
    };

    const src = dragStartRef.current?.source ?? 'pointer';
    if (src === 'pointer') {
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', handleFinish);
      window.addEventListener('pointercancel', handleFinish);
    } else {
      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', handleFinish);
    }
    return () => {
      document.body.classList.remove('iv-resizing-panel');
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', handleFinish);
      window.removeEventListener('pointercancel', handleFinish);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', handleFinish);
    };
  }, [isDragging, setWatchlistWidth]);

  const computeInsertionSlot = useCallback((clientY: number, listLength: number): number => {
    const listEl = listScrollRef.current;
    const listTop = listEl ? listEl.getBoundingClientRect().top : 0;
    const currentScroll = listEl ? listEl.scrollTop : 0;
    const relY = clientY - listTop + currentScroll;
    const rawSlot = Math.round(relY / WATCHLIST_ROW_HEIGHT);
    return Math.max(0, Math.min(listLength, rawSlot));
  }, []);

  const finishRowDrag = useCallback(() => {
    const pending = rowPendingDragRef.current;
    const activeDrag = rowDragStateRef.current;
    rowPendingDragRef.current = null;
    rowDragStateRef.current = null;
    setRowDragState(null);
    document.body.classList.remove('iv-reordering-watchlist');
    if (pending?.active && activeDrag) {
      const liveLen = watchlistInstrumentsRef.current.length;
      if (liveLen > 1 && activeDrag.fromIndex < liveLen) {
        const targetIndex =
          activeDrag.insertionSlot > activeDrag.fromIndex
            ? activeDrag.insertionSlot - 1
            : activeDrag.insertionSlot;
        const clampedTarget = Math.max(0, Math.min(liveLen - 1, targetIndex));
        if (clampedTarget !== activeDrag.fromIndex) {
          reorderSymbolInWatchlist(activeDrag.watchlistId, activeDrag.fromIndex, clampedTarget);
        }
      }
      setTimeout(() => {
        suppressRowClickRef.current = false;
      }, 0);
    }
  }, [reorderSymbolInWatchlist]);

  const handleRowMoveClient = useCallback(
    (clientX: number, clientY: number) => {
      const pending = rowPendingDragRef.current;
      if (!pending) return;
      if (!pending.active) {
        const dist = Math.hypot(clientX - pending.startX, clientY - pending.startY);
        if (dist < WATCHLIST_DRAG_THRESHOLD_PX) return;
        pending.active = true;
        suppressRowClickRef.current = true;
        document.body.classList.add('iv-reordering-watchlist');
      }
      const liveLen = Math.max(1, watchlistInstrumentsRef.current.length);
      const insertionSlot = computeInsertionSlot(clientY, liveLen);
      const nextDrag: WatchlistDragState = {
        watchlistId: pending.watchlistId,
        fromIndex: pending.fromIndex,
        draggedId: pending.draggedId,
        startY: pending.startY,
        currentY: clientY,
        insertionSlot,
      };
      rowDragStateRef.current = nextDrag;
      setRowDragState(nextDrag);
    },
    [computeInsertionSlot],
  );

  const beginRowDrag = useCallback(
    (
      source: 'pointer' | 'mouse',
      target: EventTarget | null,
      clientX: number,
      clientY: number,
      index: number,
      instrumentId: string,
    ) => {
      // Disable manual row drag while column sorting is active so underlying watchlist indices are never corrupted
      if (!activeUserWatchlist || wlSortCol !== null || watchlistInstruments.length <= 1) return;
      const el = target as HTMLElement | null;
      if (el?.closest('.wl-mini-btn') || rowPendingDragRef.current) return;
      suppressRowClickRef.current = false;
      rowPendingDragRef.current = {
        source,
        watchlistId: activeUserWatchlist.id,
        fromIndex: index,
        draggedId: instrumentId,
        startX: clientX,
        startY: clientY,
        active: false,
        listLength: watchlistInstruments.length,
      };
      const onPointerMove = (ev: PointerEvent) => handleRowMoveClient(ev.clientX, ev.clientY);
      const onMouseMove = (ev: MouseEvent) => handleRowMoveClient(ev.clientX, ev.clientY);
      const detachOnly = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', cleanup);
      };
      const cleanup = () => {
        detachOnly();
        if (rowDragCleanupRef.current === detachOnly) {
          rowDragCleanupRef.current = null;
        }
        finishRowDrag();
      };
      rowDragCleanupRef.current = detachOnly;
      if (source === 'pointer') {
        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', cleanup);
        window.addEventListener('pointercancel', cleanup);
      } else {
        window.addEventListener('mousemove', onMouseMove);
        window.addEventListener('mouseup', cleanup);
      }
    },
    [activeUserWatchlist, finishRowDrag, handleRowMoveClient, watchlistInstruments.length, wlSortCol],
  );

  const handleRowPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, index: number, instrumentId: string) => {
      if (e.button !== 0) return;
      beginRowDrag('pointer', e.target, e.clientX, e.clientY, index, instrumentId);
    },
    [beginRowDrag],
  );

  const handleRowMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>, index: number, instrumentId: string) => {
      if (e.button !== 0 || rowPendingDragRef.current) return;
      beginRowDrag('mouse', e.target, e.clientX, e.clientY, index, instrumentId);
    },
    [beginRowDrag],
  );

  const handleRowSelect = useCallback(
    (inst: Instrument) => {
      if (suppressRowClickRef.current) {
        suppressRowClickRef.current = false;
        return;
      }
      setSelectedInstrument(inst);
    },
    [setSelectedInstrument],
  );

  const [isRailHidden, setIsRailHidden] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem('insiderview_right_rail_collapsed_v1') === '1';
    } catch {
      return false;
    }
  });

  const toggleRightRailHidden = useCallback(() => {
    const next = !isRailHidden;
    setIsRailHidden(next);
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('insiderview_right_rail_collapsed_v1', next ? '1' : '0');
      }
    } catch {
      // ignore storage quota errors
    }
    if (next) {
      setLayersOpen(false);
      setWorkspaceLayout({ watchlistCollapsed: true });
      const st = useAppStore.getState();
      if (st.isAiAssistantOpen) st.setAiAssistantOpen(false);
      if (st.isPythonStudioOpen) st.setPythonStudioOpen(false);
    }
  }, [isRailHidden, setWorkspaceLayout]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== 'r') return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      e.preventDefault();
      toggleRightRailHidden();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleRightRailHidden]);

  const collapsed = workspaceLayout.watchlistCollapsed;
  const currentWidth = isRailHidden
    ? 0
    : collapsed
      ? WATCHLIST_COLLAPSED_WIDTH
      : workspaceLayout.watchlistWidth;

  useEffect(() => {
    const el = listScrollRef.current;
    if (!el || collapsed || rightDockTab !== 'watchlist') return;
    const syncHeight = () => {
      if (el.clientHeight > 0) {
        setListViewportHeight(el.clientHeight);
      }
    };
    syncHeight();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(syncHeight);
      ro.observe(el);
    }
    return () => {
      ro?.disconnect();
    };
  }, [collapsed, rightDockTab]);

  useEffect(() => {
    setScrollTop(0);
    if (listScrollRef.current) {
      listScrollRef.current.scrollTop = 0;
    }
  }, [activeWatchlistId]);

  // Proactively fetch & live-poll latest candle snapshot for visible watchlist instruments
  // Keyed on rawWatchlistInstruments (NOT tick-volatile sorted watchlistInstruments) so sorting never thrashes polls!
  useEffect(() => {
    if (collapsed || rightDockTab !== 'watchlist' || rawWatchlistInstruments.length === 0) return;

    let isCancelled = false;
    let isPollInFlight = false;

    const fetchOneAndApply = async (inst: Instrument, liveRefresh: boolean) => {
      try {
        const isQuotaLimitedBroker =
          inst.dataProvider === 'FYERS' || inst.dataProvider === 'EXNESS_API';
        const resp = await backendClient.fetchCandles({
          instrumentId: inst.id,
          symbol: inst.symbol,
          timeframe: '1h',
          limit: 2,
          ...(isQuotaLimitedBroker ? { autoBackfill: false } : {}),
          ...(liveRefresh && !isQuotaLimitedBroker
            ? { bypassCache: true, forceRefresh: true }
            : {}),
        });
        if (
          isCancelled ||
          !resp ||
          !Array.isArray(resp.candles) ||
          resp.candles.length === 0 ||
          (resp.instrumentId && resp.instrumentId !== inst.id)
        ) {
          return;
        }
        const lastCandle = resp.candles[resp.candles.length - 1];
        if (!Number.isFinite(lastCandle.close) || lastCandle.close <= 0) return;

        const existingSnap = useAppStore.getState().tickerSnapshots[inst.id];
        if (
          existingSnap &&
          existingSnap.updatedAtMs > lastCandle.openTimeMs &&
          Date.now() - existingSnap.updatedAtMs < 60_000
        ) {
          return;
        }

        const changeAbs = Number.isFinite(lastCandle.open) ? lastCandle.close - lastCandle.open : 0;
        const changePercent =
          Number.isFinite(lastCandle.open) && lastCandle.open > 0
            ? (changeAbs / lastCandle.open) * 100
            : 0;

        setTickerSnapshot(inst.id, {
          instrumentId: inst.id,
          lastPrice: lastCandle.close,
          changeAbs,
          changePercent,
          volume: lastCandle.volume,
          isPartial: false,
          updatedAtMs: Date.now(),
        });
      } catch {
        // Silently skip if network or backend unavailable
      }
    };

    let roundRobinIdx = 0;
    const exnessLastForceMs = new Map<string, number>();

    // Update visible Forex watchlist rows directly from live WebSocket quotes without REST storms
    const streamUnsub = window.insiderview?.stream?.onEvent?.((event) => {
      if (isCancelled || event.type !== 'live_quote_update') return;
      const p = event.payload || {};
      const instId = String(p.instrumentId || '').trim();
      if (!instId) return;
      const prevSnap = useAppStore.getState().tickerSnapshots[instId];
      const quoteSnap = buildQuoteTickerSnapshot(p, prevSnap);
      if (quoteSnap) {
        setTickerSnapshot(quoteSnap.instrumentId, quoteSnap);
      }
    });

    const isWebRuntime = Boolean(typeof window !== 'undefined' && window.insiderview?.__isWebRuntime);

    const fetchWebBatchQuotes = async (targets: Instrument[]) => {
      if (isCancelled || targets.length === 0 || !window.insiderview?.quotes?.batch) return;
      try {
        const res = await window.insiderview.quotes.batch({
          symbols: targets.map((t) => t.id),
        });
        if (isCancelled || !res?.quotes) return;
        const stNow = useAppStore.getState();
        const batchUpdates: Record<string, import('../../types/market').InstrumentTickerSnapshot> = {};
        let updateCount = 0;
        const nowMs = Date.now();
        for (const inst of targets) {
          const q = res.quotes[inst.id] || res.quotes[inst.symbol];
          if (!q || !Number.isFinite(q.lastPrice) || q.lastPrice <= 0) continue;
          const existingSnap = stNow.tickerSnapshots[inst.id];
          if (
            existingSnap &&
            existingSnap.updatedAtMs > q.updatedAtMs &&
            nowMs - existingSnap.updatedAtMs < 5_000
          ) {
            continue;
          }
          batchUpdates[inst.id] = {
            instrumentId: inst.id,
            lastPrice: q.lastPrice,
            changeAbs: q.changeAbs,
            changePercent: q.changePercent,
            volume: q.volume,
            isPartial: false,
            updatedAtMs: q.updatedAtMs || nowMs,
          };
          updateCount += 1;
        }
        if (updateCount > 0) {
          stNow.setBatchTickerSnapshots(batchUpdates);
        }
      } catch {
        // Silently skip if network unavailable
      }
    };

    const snapshots = useAppStore.getState().tickerSnapshots;
    const activeIdNow = useAppStore.getState().selectedInstrumentId;
    const activeSymNow = useAppStore.getState().selectedSymbol;
    const missing = rawWatchlistInstruments.filter(
      (inst) =>
        inst.id !== activeIdNow &&
        inst.symbol !== activeSymNow &&
        !snapshots[inst.id] &&
        !snapshots[inst.symbol],
    );
    if (missing.length > 0) {
      if (isWebRuntime) {
        void fetchWebBatchQuotes(missing.slice(0, 40));
      } else {
        // Fast initial hydration in small batches (2 for Dukascopy Forex so chart switches are never starved)
        const hasForexTargets = missing.some((inst) => inst.dataProvider === 'EXNESS_API');
        const hydrateBatchSize = hasForexTargets ? 2 : 4;
        void (async () => {
          for (let i = 0; i < missing.length && !isCancelled; i += hydrateBatchSize) {
            await Promise.all(missing.slice(i, i + hydrateBatchSize).map((inst) => fetchOneAndApply(inst, false)));
          }
        })();
      }
    }

    const pollVisibleLive = async () => {
      if (isCancelled || isPollInFlight) return;
      isPollInFlight = true;
      try {
        const { start, end } = visibleRangeRef.current;
        const currentList = watchlistInstrumentsRef.current;
        const visibleTargets = currentList.slice(start, end);
        const pool = visibleTargets.length > 0 ? visibleTargets : currentList.slice(0, 15);
        if (pool.length === 0) return;
        if (isWebRuntime) {
          await fetchWebBatchQuotes(pool.slice(0, 30));
          return;
        }
        const nowMs = Date.now();
        const liveSnaps = useAppStore.getState().tickerSnapshots;
        // Poll 4 visible symbols per cycle in round-robin, skipping symbols with fresh live WS updates
        const batch: Instrument[] = [];
        const batchSize = Math.min(4, pool.length);
        for (let i = 0; i < batchSize; i++) {
          const inst = pool[(roundRobinIdx + i) % pool.length];
          const snap = liveSnaps[inst.id];
          if (snap && nowMs - snap.updatedAtMs < 15_000) {
            continue;
          }
          if (inst.dataProvider === 'EXNESS_API') {
            const lastMs = exnessLastForceMs.get(inst.id) ?? 0;
            if (nowMs - lastMs < 90_000) continue;
            exnessLastForceMs.set(inst.id, nowMs);
          } else if (inst.dataProvider === 'FYERS') {
            const lastMs = exnessLastForceMs.get(inst.id) ?? 0;
            if (nowMs - lastMs < 120_000) continue;
            exnessLastForceMs.set(inst.id, nowMs);
          } else if (
            inst.dataProvider?.startsWith('BINANCE') ||
            inst.dataProvider?.startsWith('COINDCX')
          ) {
            const lastMs = exnessLastForceMs.get(inst.id) ?? 0;
            if (nowMs - lastMs < 30_000) continue;
            exnessLastForceMs.set(inst.id, nowMs);
          }
          batch.push(inst);
        }
        roundRobinIdx = (roundRobinIdx + batchSize) % pool.length;
        if (batch.length > 0) {
          await Promise.all(batch.map((inst) => fetchOneAndApply(inst, true)));
        }
      } finally {
        isPollInFlight = false;
      }
    };

    const handleWatchlistOnline = () => {
      exnessLastForceMs.clear();
      void pollVisibleLive();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleWatchlistOnline);
    }

    const pollTimer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void pollVisibleLive();
    }, 6_000);

    return () => {
      isCancelled = true;
      window.clearInterval(pollTimer);
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleWatchlistOnline);
      }
      streamUnsub?.();
    };
  }, [collapsed, rightDockTab, rawWatchlistInstruments, setTickerSnapshot]);

  const effectiveViewportH = listViewportHeight > 0 ? listViewportHeight : 600;
  const visibleStartIdx = Math.max(
    0,
    Math.floor(scrollTop / WATCHLIST_ROW_HEIGHT) - WATCHLIST_OVERSCAN,
  );
  const visibleEndIdx = Math.min(
    watchlistInstruments.length,
    Math.ceil((scrollTop + effectiveViewportH) / WATCHLIST_ROW_HEIGHT) + WATCHLIST_OVERSCAN,
  );
  visibleRangeRef.current = { start: visibleStartIdx, end: visibleEndIdx };
  const virtualSlice = watchlistInstruments.slice(visibleStartIdx, visibleEndIdx);

  const handleThemeSwitch = (theme: AppThemeId) => {
    setAppTheme(theme);
    if (currentUser) {
      void backendClient.saveUserWorkspaceProfile();
    }
  };

  const handleLogout = async () => {
    try {
      await backendClient.flushAllWorkspaceState();
      await backendClient.logoutUser();
    } finally {
      clearAuthSessionAndResetWorkspace();
    }
  };

  useEffect(() => {
    if (!showCustomizeMenu) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (customizeWrapRef.current && !customizeWrapRef.current.contains(target)) {
        setShowCustomizeMenu(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowCustomizeMenu(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onEsc);
    };
  }, [showCustomizeMenu]);

  const colWidths = useMemo(() => {
    return {
      last: wlViewPrefs.columnWidths?.last ?? 56,
      change: wlViewPrefs.columnWidths?.change ?? 48,
      changePct: wlViewPrefs.columnWidths?.changePct ?? 46,
      volume: wlViewPrefs.columnWidths?.volume ?? 40,
    };
  }, [wlViewPrefs.columnWidths]);

  const [colResizeState, setColResizeState] = useState<{
    target: 'last' | 'change' | 'changePct' | 'volume';
    startX: number;
    startWidth: number;
  } | null>(null);

  const colResizeRef = useRef<{
    target: 'last' | 'change' | 'changePct' | 'volume';
    startX: number;
    startWidth: number;
  } | null>(null);

  const startColResize = useCallback(
    (e: React.MouseEvent | React.PointerEvent, target: 'last' | 'change' | 'changePct' | 'volume') => {
      e.preventDefault();
      e.stopPropagation();
      const currentWidth = colWidths[target];
      colResizeRef.current = {
        target,
        startX: e.clientX,
        startWidth: currentWidth,
      };
      setColResizeState({
        target,
        startX: e.clientX,
        startWidth: currentWidth,
      });
    },
    [colWidths],
  );

  useEffect(() => {
    if (!colResizeState) return;

    const handleMove = (e: PointerEvent | MouseEvent) => {
      if (!colResizeRef.current) return;
      const deltaX = colResizeRef.current.startX - e.clientX;
      const newWidth = Math.max(32, Math.min(180, colResizeRef.current.startWidth + deltaX));
      const target = colResizeRef.current.target;
      const latestWidths = useAppStore.getState().watchlistViewPrefs.columnWidths;

      updateWatchlistViewPrefs({
        columnWidths: {
          ...latestWidths,
          [target]: Math.round(newWidth),
        },
      });
    };

    const handleUp = () => {
      colResizeRef.current = null;
      setColResizeState(null);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);

    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [colResizeState, updateWatchlistViewPrefs]);

  const wlGridTemplate = useMemo(() => {
    const tracks = ['minmax(96px, 1fr)'];
    if (wlViewPrefs.showLast) tracks.push(`${colWidths.last}px`);
    if (wlViewPrefs.showChange) tracks.push(`${colWidths.change}px`);
    if (wlViewPrefs.showChangePct) tracks.push(`${colWidths.changePct}px`);
    if (wlViewPrefs.showVolume) tracks.push(`${colWidths.volume}px`);
    return tracks.join(' ');
  }, [
    colWidths.last,
    colWidths.change,
    colWidths.changePct,
    colWidths.volume,
    wlViewPrefs.showLast,
    wlViewPrefs.showChange,
    wlViewPrefs.showChangePct,
    wlViewPrefs.showVolume,
  ]);

  const renderWatchlistContent = () => {
    const activeInstAvatar = activeInstrument ? getInstrumentAvatarMeta(activeInstrument) : null;
    return (
      <>
        <div className="watchlist-collection-bar">
          <select
            className="watchlist-select"
            data-testid="watchlist-collection-select"
            value={activeUserWatchlist?.id ?? ''}
            onChange={(e) => {
              setActiveWatchlistId(e.target.value);
              setShowRenameWatchlist(false);
            }}
            aria-label="Select watchlist collection"
          >
            {watchlists.map((wl) => (
              <option key={wl.id} value={wl.id}>
                {wl.name} ({wl.symbols.length})
              </option>
            ))}
          </select>

          <span className="wl-manage-actions">
            <button
              type="button"
              className="icon-tiny-btn"
              data-testid="new-watchlist-btn"
              title="Create new watchlist"
              onClick={() => {
                setShowCreateWatchlist((v) => !v);
                setShowRenameWatchlist(false);
              }}
            >
              <FolderPlus size={13} />
            </button>

            {activeUserWatchlist && (
              <>
                <button
                  type="button"
                  className="icon-tiny-btn"
                  data-testid="rename-watchlist-btn"
                  title="Rename active watchlist"
                  onClick={() => {
                    setRenameValue(activeUserWatchlist.name);
                    setShowRenameWatchlist((v) => !v);
                    setShowCreateWatchlist(false);
                  }}
                >
                  <Pencil size={12} />
                </button>
                <button
                  type="button"
                  className="icon-tiny-btn danger"
                  data-testid="delete-watchlist-btn"
                  title="Delete active watchlist"
                  disabled={watchlists.length <= 1}
                  onClick={() => deleteUserWatchlist(activeUserWatchlist.id)}
                >
                  <Trash2 size={12} />
                </button>
              </>
            )}
          </span>

          <button
            type="button"
            className="icon-tiny-btn"
            data-testid="watchlist-add-instrument-btn"
            data-opens-header-search="true"
            title="Add instrument from header search"
            aria-label="Add instrument"
            onClick={() => openHeaderSearch(activeUserWatchlist?.id ?? null)}
          >
            <Plus size={14} />
          </button>

          <div ref={customizeWrapRef} className="wl-customize-wrap">
            <button
              type="button"
              className={`icon-tiny-btn ${showCustomizeMenu ? 'active' : ''}`}
              data-testid="watchlist-customize-btn"
              title="Customize Watchlist columns & symbol display"
              onClick={() => setShowCustomizeMenu((v) => !v)}
            >
              <MoreHorizontal size={14} />
            </button>

            {showCustomizeMenu && (
              <div className="wl-customize-popover" data-testid="watchlist-customize-menu">
                <div className="wl-menu-switch-row">
                  <span>Table view</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={wlViewPrefs.tableView}
                    data-testid="wl-toggle-table-view"
                    className={`wl-switch ${wlViewPrefs.tableView ? 'on' : ''}`}
                    onClick={() =>
                      updateWatchlistViewPrefs({ tableView: !wlViewPrefs.tableView })
                    }
                  >
                    <span className="wl-switch-knob" />
                  </button>
                </div>

                <div className="wl-menu-divider" />
                <div className="wl-menu-section-title">Customize Columns</div>
                {(
                  [
                    { key: 'showLast', label: 'Last' },
                    { key: 'showChange', label: 'Change' },
                    { key: 'showChangePct', label: 'Change %' },
                    { key: 'showVolume', label: 'Volume' },
                  ] as const
                ).map(({ key, label }) => (
                  <label key={key} className="wl-menu-check-row">
                    <input
                      type="checkbox"
                      checked={wlViewPrefs[key]}
                      onChange={() =>
                        updateWatchlistViewPrefs({ [key]: !wlViewPrefs[key] })
                      }
                    />
                    <span>{label}</span>
                  </label>
                ))}

                <div className="wl-menu-divider" />
                <div className="wl-menu-section-title">Symbol Display</div>
                <label className="wl-menu-check-row">
                  <input
                    type="checkbox"
                    checked={wlViewPrefs.showLogo}
                    onChange={() =>
                      updateWatchlistViewPrefs({ showLogo: !wlViewPrefs.showLogo })
                    }
                  />
                  <span>Logo</span>
                </label>
                <label className="wl-menu-check-row">
                  <input
                    type="radio"
                    name="wl-symbol-display"
                    checked={wlViewPrefs.symbolDisplay === 'ticker'}
                    onChange={() =>
                      updateWatchlistViewPrefs({ symbolDisplay: 'ticker' })
                    }
                  />
                  <span>Ticker</span>
                </label>
                <label className="wl-menu-check-row">
                  <input
                    type="radio"
                    name="wl-symbol-display"
                    checked={wlViewPrefs.symbolDisplay === 'description'}
                    onChange={() =>
                      updateWatchlistViewPrefs({ symbolDisplay: 'description' })
                    }
                  />
                  <span>Description</span>
                </label>
              </div>
            )}
          </div>
        </div>

        {showCreateWatchlist && (
          <div style={{ padding: '6px 8px', background: 'var(--bg-panel-elevated)', borderBottom: '1px solid var(--border-subtle)' }}>
            <form className="new-watchlist-form" onSubmit={handleCreateWatchlist} style={{ marginBottom: '6px' }}>
              <input
                type="text"
                placeholder="New watchlist name..."
                value={newWatchlistName}
                onChange={(e) => setNewWatchlistName(e.target.value)}
                data-testid="new-watchlist-input"
              />
              <button type="submit" data-testid="new-watchlist-submit">
                Create
              </button>
            </form>
          </div>
        )}

        {showRenameWatchlist && activeUserWatchlist && (
          <form className="new-watchlist-form" onSubmit={handleRenameWatchlist}>
            <input
              type="text"
              placeholder="Rename watchlist..."
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              data-testid="rename-watchlist-input"
            />
            <button type="submit" data-testid="rename-watchlist-submit">
              <Check size={12} />
            </button>
          </form>
        )}

        {/* Hidden contract input for headless layout tests */}
        <input
          type="hidden"
          data-testid="watchlist-quick-add-input"
          value=""
          readOnly
        />

        <div
          className={`watchlist-col-headers ${wlViewPrefs.tableView ? 'table-view' : ''}`}
          style={{ gridTemplateColumns: wlGridTemplate }}
        >
          <span
            className="wl-col-header-cell wl-col-symbol sortable"
            data-testid="wl-sort-symbol"
            title="Sort by Symbol"
            onClick={() => handleWlSortClick('symbol')}
          >
            <span>Symbol</span>
            {wlSortCol === 'symbol' &&
              (wlSortDir === 'asc' ? (
                <ArrowUp size={10} color="#2962ff" />
              ) : (
                <ArrowDown size={10} color="#2962ff" />
              ))}
          </span>
          {wlViewPrefs.showLast && (
            <span
              className="wl-col-header-cell wl-col-last sortable"
              data-testid="wl-sort-last"
              title="Sort by Last Price"
              onClick={() => handleWlSortClick('last')}
            >
              <span
                className="wl-col-resizer"
                data-testid="wl-col-resizer-last"
                title="Resize column"
                onClick={(e) => e.stopPropagation()}
                onMouseDown={(e) => startColResize(e, 'last')}
                onPointerDown={(e) => startColResize(e, 'last')}
              />
              {wlSortCol === 'last' &&
                (wlSortDir === 'asc' ? (
                  <ArrowUp size={10} color="#2962ff" />
                ) : (
                  <ArrowDown size={10} color="#2962ff" />
                ))}
              <span>Last</span>
            </span>
          )}
          {wlViewPrefs.showChange && (
            <span
              className="wl-col-header-cell wl-col-chg-abs sortable"
              data-testid="wl-sort-change"
              title="Sort by Change"
              onClick={() => handleWlSortClick('change')}
            >
              <span
                className="wl-col-resizer"
                data-testid="wl-col-resizer-change"
                title="Resize column"
                onClick={(e) => e.stopPropagation()}
                onMouseDown={(e) => startColResize(e, 'change')}
                onPointerDown={(e) => startColResize(e, 'change')}
              />
              {wlSortCol === 'change' &&
                (wlSortDir === 'asc' ? (
                  <ArrowUp size={10} color="#2962ff" />
                ) : (
                  <ArrowDown size={10} color="#2962ff" />
                ))}
              <span>Chg</span>
            </span>
          )}
          {wlViewPrefs.showChangePct && (
            <span
              className="wl-col-header-cell wl-col-chg sortable"
              data-testid="wl-sort-changePct"
              title="Sort by Change %"
              onClick={() => handleWlSortClick('changePct')}
            >
              <span
                className="wl-col-resizer"
                data-testid="wl-col-resizer-changePct"
                title="Resize column"
                onClick={(e) => e.stopPropagation()}
                onMouseDown={(e) => startColResize(e, 'changePct')}
                onPointerDown={(e) => startColResize(e, 'changePct')}
              />
              {wlSortCol === 'changePct' &&
                (wlSortDir === 'asc' ? (
                  <ArrowUp size={10} color="#2962ff" />
                ) : (
                  <ArrowDown size={10} color="#2962ff" />
                ))}
              <span>Chg%</span>
            </span>
          )}
          {wlViewPrefs.showVolume && (
            <span
              className="wl-col-header-cell wl-col-vol sortable"
              data-testid="wl-sort-volume"
              title="Sort by Volume"
              onClick={() => handleWlSortClick('volume')}
            >
              <span
                className="wl-col-resizer"
                data-testid="wl-col-resizer-volume"
                title="Resize column"
                onClick={(e) => e.stopPropagation()}
                onMouseDown={(e) => startColResize(e, 'volume')}
                onPointerDown={(e) => startColResize(e, 'volume')}
              />
              {wlSortCol === 'volume' &&
                (wlSortDir === 'asc' ? (
                  <ArrowUp size={10} color="#2962ff" />
                ) : (
                  <ArrowDown size={10} color="#2962ff" />
                ))}
              <span>Vol</span>
            </span>
          )}
        </div>

        <div
          ref={listScrollRef}
          className="watchlist-list"
          role="list"
          onScroll={(e) => {
            const nextTop = e.currentTarget.scrollTop;
            setScrollTop(nextTop);
          }}
        >
          {watchlistInstruments.length > 0 && activeUserWatchlist ? (
            <div
              className="watchlist-virtual-spacer"
              style={{
                position: 'relative',
                height: `${watchlistInstruments.length * WATCHLIST_ROW_HEIGHT}px`,
                width: '100%',
              }}
            >
              {virtualSlice.map((inst, localIdx) => {
                const absIdx = visibleStartIdx + localIdx;
                const rowKey = inst.id || `${inst.dataProvider}:${inst.symbol}:${absIdx}`;
                const isSelected = inst.id === selectedInstrumentId;
                const activeDrag =
                  rowDragState && rowDragState.watchlistId === activeUserWatchlist.id
                    ? rowDragState
                    : null;
                const isDraggingRow = Boolean(activeDrag && absIdx === activeDrag.fromIndex);
                let visualIdx = absIdx;
                if (activeDrag && !isDraggingRow) {
                  if (
                    activeDrag.insertionSlot > activeDrag.fromIndex &&
                    absIdx > activeDrag.fromIndex &&
                    absIdx < activeDrag.insertionSlot
                  ) {
                    visualIdx = absIdx - 1;
                  } else if (
                    activeDrag.insertionSlot < activeDrag.fromIndex &&
                    absIdx >= activeDrag.insertionSlot &&
                    absIdx < activeDrag.fromIndex
                  ) {
                    visualIdx = absIdx + 1;
                  }
                }
                return (
                  <WatchlistRowItem
                    key={rowKey}
                    inst={inst}
                    rowKey={rowKey}
                    rowIndex={absIdx}
                    topOffset={visualIdx * WATCHLIST_ROW_HEIGHT}
                    dragOffsetY={
                      isDraggingRow && activeDrag ? activeDrag.currentY - activeDrag.startY : 0
                    }
                    isDraggingRow={isDraggingRow}
                    isSelected={isSelected}
                    watchlistId={activeUserWatchlist.id}
                    viewPrefs={wlViewPrefs}
                    gridTemplate={wlGridTemplate}
                    onSelect={handleRowSelect}
                    onRemoveSymbol={removeSymbolFromWatchlist}
                    onPointerDragStart={handleRowPointerDown}
                    onMouseDragStart={handleRowMouseDown}
                  />
                );
              })}
              {rowDragState && rowDragState.watchlistId === activeUserWatchlist.id && (
                <div
                  className="watchlist-drop-indicator"
                  data-testid="watchlist-drop-indicator"
                  data-slot-index={rowDragState.insertionSlot}
                  style={{
                    top: `${Math.max(0, rowDragState.insertionSlot * WATCHLIST_ROW_HEIGHT - 1)}px`,
                  }}
                />
              )}
            </div>
          ) : (
            <div className="watchlist-empty-card" data-testid="watchlist-empty-state">
              <div className="watchlist-empty-title">
                {activeUserWatchlist?.name ?? 'Watchlist'} is empty
              </div>
              <p className="watchlist-empty-desc">
                Use the top header search or + above to track symbols here.
              </p>
              <button
                type="button"
                className="watchlist-add-inst-btn primary"
                data-testid="watchlist-empty-add-btn"
                data-opens-header-search="true"
                onClick={() => openHeaderSearch(activeUserWatchlist?.id ?? null)}
              >
                <Plus size={12} />
                <span>Add Instrument</span>
              </button>
            </div>
          )}
        </div>

        <div className="watchlist-footer">
          {activeInstAvatar && (
            <span className="wl-footer-active">
              <span
                className="wl-avatar sm"
                style={{ backgroundColor: activeInstAvatar.bg }}
                aria-hidden="true"
              >
                {activeInstAvatar.glyph}
              </span>
              <span className="wl-footer-sym">{selectedSymbol}</span>
            </span>
          )}
          <span className="wl-footer-count" data-testid="watchlist-visible-count">
            {watchlistInstruments.length}{' '}
            {watchlistInstruments.length === 1 ? 'instrument' : 'instruments'} in{' '}
            {activeUserWatchlist?.name ?? 'Watchlist'}
          </span>
        </div>
      </>
    );
  };

  const renderProfileContent = () => (
    <div className="dock-subpanel profile-dock-panel" data-testid="profile-account-panel">
      <div className="profile-dock-card">
        <div className="profile-avatar-circle">
          <UserIcon size={18} color="#2962FF" />
        </div>
        <div>
          <div className="profile-dock-name">{currentUser?.fullName ?? 'Guest'}</div>
          <div className="profile-dock-email">{currentUser?.email ?? 'Local Session'}</div>
        </div>
      </div>

      <div className="profile-meta-list">
        <div className="profile-meta-row">
          <span>Auth Storage</span>
          <strong>LOCAL_SQLITE</strong>
        </div>
        <div className="profile-meta-row">
          <span>Active Theme</span>
          <strong>{appTheme.toUpperCase()}</strong>
        </div>
        {authSessionExpiresAt && (
          <div className="profile-meta-row">
            <span>Session Expires</span>
            <strong>{authSessionExpiresAt.slice(0, 10)}</strong>
          </div>
        )}
      </div>

      <div className="dock-section-heading">
        <span>Theme Preference</span>
      </div>
      <div className="profile-theme-grid">
        {(['dark', 'light', 'midnight', 'nebula'] as AppThemeId[]).map((th) => (
          <button
            key={th}
            type="button"
            data-testid={`dock-theme-${th}`}
            className={`exchange-pill ${appTheme === th ? 'active' : ''}`}
            onClick={() => handleThemeSwitch(th)}
          >
            {th.charAt(0).toUpperCase() + th.slice(1)}
          </button>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
        <button
          type="button"
          className="watchlist-refresh-btn"
          data-testid="profile-back-btn"
          style={{ flex: 1, height: 32, gap: 6, width: 'auto' }}
          onClick={() => setRightDockTab('watchlist')}
        >
          Back to Watchlist
        </button>
        <button
          type="button"
          className="watchlist-refresh-btn"
          data-testid="profile-logout-btn"
          style={{
            flex: 1,
            height: 32,
            gap: 6,
            width: 'auto',
            color: 'var(--color-bearish)',
            borderColor: 'var(--color-bearish)',
          }}
          onClick={() => void handleLogout()}
        >
          <LogOut size={13} />
          <span>Logout</span>
        </button>
      </div>
    </div>
  );

  const effectiveRightDockTab: RightDockTab =
    rightDockTab === 'orderbook' ||
    rightDockTab === 'timesales' ||
    rightDockTab === 'alerts' ||
    rightDockTab === 'pulse' ||
    rightDockTab === 'objects' ||
    rightDockTab === 'profile' ||
    rightDockTab === 'papertrading'
      ? rightDockTab
      : 'watchlist';
  const activeTabMeta = DOCK_TABS.find((t) => t.id === effectiveRightDockTab);

  const panelTitle =
    effectiveRightDockTab === 'papertrading'
      ? 'Paper Trading & Execution'
      : activeTabMeta
        ? activeTabMeta.title
        : 'Workspace Profile';

  if (isRailHidden) {
    return (
      <div
        className="right-watchlist-collapsed-anchor"
        data-testid="right-watchlist-shell-hidden"
        style={{ position: 'relative', width: 0, flexShrink: 0, zIndex: 65 }}
      >
        <button
          type="button"
          data-testid="right-rail-expand-btn"
          aria-label="Show Right Sidebar"
          title="Show Right Sidebar (Alt+R)"
          onClick={toggleRightRailHidden}
          style={{
            position: 'absolute',
            right: 0,
            bottom: 14,
            width: 16,
            height: 34,
            borderRadius: '6px 0 0 6px',
            border: '1px solid var(--border-subtle)',
            borderRight: 'none',
            background: 'var(--bg-glass)',
            color: 'var(--text-secondary)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            padding: 0,
            boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
            opacity: 0.78,
            transition: 'opacity 140ms ease, color 140ms ease, background 140ms ease',
          }}
        >
          <ChevronLeft size={13} strokeWidth={2} />
        </button>
        <TradingSessionsSettingsModal
          isOpen={sessionSettingsOpen}
          onClose={() => setSessionSettingsOpen(false)}
        />
        <HtfCandlesSettingsModal
          isOpen={htfSettingsOpen}
          onClose={() => setHtfSettingsOpen(false)}
        />
        <EconomicNewsSettingsModal
          isOpen={economicNewsSettingsOpen}
          onClose={() => setEconomicNewsSettingsOpen(false)}
        />
      </div>
    );
  }

  return (
    <div
      className={`right-watchlist-shell ${collapsed ? 'collapsed' : ''}`}
      data-testid="right-watchlist-shell"
      style={{ width: `${currentWidth}px` }}
    >
      {!collapsed && (
        <div
          className={`watchlist-resizer ${isDragging ? 'dragging' : ''}`}
          data-testid="watchlist-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize right market dock"
          onPointerDown={handleResizePointerDown}
          onMouseDown={handleResizeMouseDown}
        />
      )}

      <aside
        className={`right-watchlist ${collapsed ? 'collapsed' : ''}`}
        data-testid="right-watchlist"
        data-collapsed={collapsed ? 'true' : 'false'}
        aria-label="Market Dock"
      >
        {!collapsed && (
          <div className="right-dock-content" data-testid="right-dock-content">
            <div className="right-dock-panel-header" data-testid="right-dock-panel-header">
              <span>{panelTitle}</span>
            </div>
            {effectiveRightDockTab === 'watchlist' && renderWatchlistContent()}
            {effectiveRightDockTab === 'orderbook' && <OrderBookDockPanel />}
            {effectiveRightDockTab === 'timesales' && <TimeSalesDockPanel />}
            {effectiveRightDockTab === 'alerts' && <AlertsPanel />}
            {effectiveRightDockTab === 'pulse' && <InsiderPulsePanel variant="dock" />}
            {effectiveRightDockTab === 'objects' && <ObjectTreePanel />}
            {effectiveRightDockTab === 'profile' && renderProfileContent()}
          </div>
        )}

        <nav
          className="right-vertical-rail"
          data-testid="right-vertical-rail"
          aria-label="Right Dock Sections"
        >
          {DOCK_TABS.map(({ id, label, title, Icon }) => {
            const isActive = !collapsed && effectiveRightDockTab === id;
            return (
              <React.Fragment key={id}>
                <button
                  type="button"
                  data-testid={`right-dock-tab-${id}`}
                  className={`right-rail-btn ${isActive ? 'active' : ''}`}
                  title={
                    isActive
                      ? `${title} (click to collapse)`
                      : collapsed
                        ? `Open ${title}`
                        : title
                  }
                  aria-label={title}
                  aria-pressed={isActive}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleVerticalTabClick(id);
                  }}
                >
                  <Icon size={20} strokeWidth={1.4} />
                  <span className="right-rail-label">{label}</span>
                </button>

                {/* Economic Calendar Tab Launcher right below Alerts */}
                {id === 'alerts' && (
                  <>
                    <button
                      type="button"
                      data-testid="right-dock-tab-calendar"
                      className={`right-rail-btn ${activeWorkspace === 'calendar' ? 'active' : ''}`}
                      title="Economic Calendar (Opens in New Tab)"
                      aria-label="Economic Calendar"
                      aria-pressed={activeWorkspace === 'calendar'}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (useAppStore.getState().isPythonStudioOpen) {
                          useAppStore.getState().setPythonStudioOpen(false);
                        }
                        if (useAppStore.getState().isAiAssistantOpen) {
                          useAppStore.getState().setAiAssistantOpen(false);
                        }
                        setActiveWorkspace(activeWorkspace === 'calendar' ? 'chart' : 'calendar');
                      }}
                    >
                      <CalendarClock size={20} strokeWidth={1.4} />
                      <span className="right-rail-label">News</span>
                    </button>

                    <button
                      type="button"
                      data-testid="right-dock-tab-cot"
                      className={`right-rail-btn ${activeWorkspace === 'cot' ? 'active' : ''}`}
                      title="CFTC COT Report (Opens in New Tab)"
                      aria-label="CFTC COT Report"
                      aria-pressed={activeWorkspace === 'cot'}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (useAppStore.getState().isPythonStudioOpen) {
                          useAppStore.getState().setPythonStudioOpen(false);
                        }
                        if (useAppStore.getState().isAiAssistantOpen) {
                          useAppStore.getState().setAiAssistantOpen(false);
                        }
                        setActiveWorkspace(activeWorkspace === 'cot' ? 'chart' : 'cot');
                      }}
                    >
                      <BarChart3 size={20} strokeWidth={1.4} />
                      <span className="right-rail-label">COT</span>
                    </button>

                    <div
                      ref={layersWrapRef}
                      style={{
                        position: 'relative',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <button
                        ref={layersBtnRef}
                        type="button"
                        data-testid="chart-layers-dropdown-btn"
                        className={`right-rail-btn ${layersOpen ? 'active' : ''}`}
                        title="Chart Layers & Overlays"
                        aria-label="Chart Layers"
                        aria-expanded={layersOpen}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (!layersOpen) {
                            setLayersPos(computeLayersPlacement(240, e.currentTarget));
                          }
                          setLayersOpen((prev) => !prev);
                        }}
                      >
                        <Layers size={20} strokeWidth={1.4} />
                        <span className="right-rail-label">Layers</span>
                      </button>

                      {layersOpen && (() => {
                        const popoverNode = (
                          <div
                            ref={layersPopoverRef}
                            className="layers-popover right-rail-layers-popover"
                            data-testid="chart-layers-popover"
                            style={{
                              top: `${layersPos.top}px`,
                              ...(layersPos.left !== undefined
                                ? { left: `${layersPos.left}px`, right: 'auto' }
                                : { right: `${layersPos.right ?? currentWidth + 6}px` }),
                              maxHeight: `calc(100vh - ${layersPos.top + LAYERS_BOTTOM_SAFE_MARGIN}px)`,
                              overflowY: 'auto',
                              overflowX: 'hidden',
                            }}
                            onClick={(e) => e.stopPropagation()}
                          >
                          <div className="popover-section-title">
                            Chart Layers
                          </div>

                          <LayersFlyoutTrigger
                            id="volumeProfile"
                            title="Volume Profile"
                            isOpen={activeLayerFlyout === 'volumeProfile'}
                            activeCount={[
                              volumeProfileSettings.enabled,
                              frvpSettings.enabled || activeDrawingTool === 'frvp',
                              svpSettings.enabled,
                              pvpSettings.enabled,
                              isMarketProfileActive,
                              vdtProfileSettings.enabled,
                              hasActiveFrvdt,
                            ].filter(Boolean).length}
                            onHoverEnter={handleFlyoutHoverEnter}
                            onHoverLeave={scheduleFlyoutClose}
                            onClickToggle={handleFlyoutClickToggle}
                            setTriggerRef={setLayerTriggerRef}
                          />

                          <div className="layers-popover-divider" />

                          <LayersFlyoutTrigger
                            id="options"
                            title="OI & Gamma Levels"
                            isOpen={activeLayerFlyout === 'options'}
                            activeCount={[
                              chartSettings.showOiLevels,
                              chartSettings.showGexLevels,
                            ].filter(Boolean).length}
                            onHoverEnter={handleFlyoutHoverEnter}
                            onHoverLeave={scheduleFlyoutClose}
                            onClickToggle={handleFlyoutClickToggle}
                            setTriggerRef={setLayerTriggerRef}
                          />

                          <div className="layers-popover-divider" />

                          <LayersFlyoutTrigger
                            id="periods"
                            title="Period Separators"
                            isOpen={activeLayerFlyout === 'periods'}
                            activeCount={[
                              chartSettings.showPeriodSeparators,
                              chartSettings.showDayBreak,
                              chartSettings.showWeekBreak,
                              chartSettings.showMonthBreak,
                            ].filter(Boolean).length}
                            onHoverEnter={handleFlyoutHoverEnter}
                            onHoverLeave={scheduleFlyoutClose}
                            onClickToggle={handleFlyoutClickToggle}
                            setTriggerRef={setLayerTriggerRef}
                          />

                          <div className="layers-popover-divider" />

                          <LayersFlyoutTrigger
                            id="sessions"
                            title="Trading Sessions (UTC)"
                            isOpen={activeLayerFlyout === 'sessions'}
                            activeCount={chartSettings.showTradingSessions ? 1 : 0}
                            onHoverEnter={handleFlyoutHoverEnter}
                            onHoverLeave={scheduleFlyoutClose}
                            onClickToggle={handleFlyoutClickToggle}
                            setTriggerRef={setLayerTriggerRef}
                          />

                          <div className="layers-popover-divider" />

                          {/* Chart Overlays Section — Direct 1-Click Toggles */}
                          <div className="popover-section-title" style={{ marginTop: 2 }}>
                            Chart Overlays
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', width: '100%' }}>
                            <button
                              type="button"
                              className={`menu-option-row layer-master-toggle ${volumeBubbleSettings.enabled ? 'active' : ''}`}
                              data-testid="layer-toggle-volume-bubbles"
                              style={{ flex: 1 }}
                              onClick={() => {
                                toggleVolumeBubbles();
                                void backendClient.saveChartSettings();
                              }}
                            >
                              <div className="layer-row-label">
                                <span
                                  className="layer-color-dot"
                                  style={{
                                    background: volumeBubbleSettings.enabled ? '#089981' : '#505664',
                                    boxShadow: volumeBubbleSettings.enabled ? '0 0 6px rgba(8, 153, 129, 0.7)' : 'none',
                                  }}
                                />
                                <span>Big Trade Bubbles</span>
                              </div>
                              <span className={`layer-status-badge ${volumeBubbleSettings.enabled ? 'on' : 'off'}`}>
                                {volumeBubbleSettings.enabled ? 'ON' : 'OFF'}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="layer-settings-icon-btn"
                              data-testid="layer-volume-bubbles-settings-btn"
                              title="Big Trade Bubbles Settings"
                              onClick={(e) => {
                                e.stopPropagation();
                                setVolumeBubbleSettingsModalOpen(true);
                              }}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: '#848E9C',
                                cursor: 'pointer',
                                padding: 6,
                                display: 'flex',
                                alignItems: 'center',
                              }}
                            >
                              <Settings size={14} />
                            </button>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', width: '100%' }}>
                            <button
                              type="button"
                              className={`menu-option-row layer-master-toggle ${liquidityRadarSettings.enabled ? 'active' : ''}`}
                              data-testid="layer-toggle-liquidity-radar"
                              style={{ flex: 1 }}
                              onClick={() => {
                                toggleLiquidityRadar();
                                void backendClient.saveChartSettings();
                              }}
                            >
                              <div className="layer-row-label">
                                <span
                                  className="layer-color-dot"
                                  style={{
                                    background: liquidityRadarSettings.enabled ? '#22D3EE' : '#505664',
                                    boxShadow: liquidityRadarSettings.enabled ? '0 0 6px rgba(34, 211, 238, 0.72)' : 'none',
                                  }}
                                />
                                <span>Liquidity Radar</span>
                              </div>
                              <span className={`layer-status-badge ${liquidityRadarSettings.enabled ? 'on' : 'off'}`}>
                                {liquidityRadarSettings.enabled ? 'ON' : 'OFF'}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="layer-settings-icon-btn"
                              data-testid="layer-liquidity-radar-settings-btn"
                              title="Liquidity Radar Settings"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (!liquidityRadarSettings.enabled) toggleLiquidityRadar();
                                openLiquidityRadarSettingsModal();
                              }}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: '#848E9C',
                                cursor: 'pointer',
                                padding: 6,
                                display: 'flex',
                                alignItems: 'center',
                              }}
                            >
                              <Settings size={14} />
                            </button>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', width: '100%' }}>
                            <button
                              type="button"
                              className={`menu-option-row layer-master-toggle ${chartSettings.showHtfCandles ? 'active' : ''}`}
                              data-testid="layer-toggle-htf-candles"
                              style={{ flex: 1 }}
                              onClick={() => {
                                updateChartSettings({
                                  showHtfCandles: !chartSettings.showHtfCandles,
                                  htfCandlesHidden: false,
                                });
                                void backendClient.saveChartSettings();
                              }}
                            >
                              <div className="layer-row-label">
                                <span
                                  className="layer-color-dot"
                                  style={{
                                    background: chartSettings.showHtfCandles ? '#2962FF' : '#505664',
                                    boxShadow: chartSettings.showHtfCandles ? '0 0 6px rgba(41, 98, 255, 0.7)' : 'none',
                                  }}
                                />
                                <span>
                                  HTF Candles
                                  {(() => {
                                    const activeHtfTfs = resolveEffectiveHtfTimeframes(
                                      activeTimeframe,
                                      chartSettings.htfCandlesMode || 'single',
                                      chartSettings.htfCandlesCustomTimeframes || '4h',
                                    );
                                    return activeHtfTfs.length > 0
                                      ? ` (${activeHtfTfs.map(formatHtfTimeframeLabel).join('·')})`
                                      : '';
                                  })()}
                                </span>
                              </div>
                              <span className={`layer-status-badge ${chartSettings.showHtfCandles ? 'on' : 'off'}`}>
                                {chartSettings.showHtfCandles ? 'ON' : 'OFF'}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="layer-settings-icon-btn"
                              data-testid="layer-htf-candles-settings-btn"
                              title="HTF Candles Settings"
                              onClick={(e) => {
                                e.stopPropagation();
                                setLayersOpen(false);
                                setActiveLayerFlyout(null);
                                setHtfSettingsOpen(true);
                              }}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: '#848E9C',
                                cursor: 'pointer',
                                padding: 6,
                                display: 'flex',
                                alignItems: 'center',
                              }}
                            >
                              <Settings size={14} />
                            </button>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', width: '100%' }}>
                            <button
                              type="button"
                              className={`menu-option-row layer-master-toggle ${chartSettings.eventsShowEconomic ? 'active' : ''}`}
                              data-testid="layer-toggle-economic-news"
                              style={{ flex: 1 }}
                              onClick={() => {
                                const nextOn = !chartSettings.eventsShowEconomic;
                                updateChartSettings({
                                  eventsShowEconomic: nextOn,
                                  economicNewsHidden: false,
                                  ...(nextOn ? { eventsMarkersVisible: true } : {}),
                                });
                                void backendClient.saveChartSettings();
                              }}
                            >
                              <div className="layer-row-label">
                                <span
                                  className="layer-color-dot"
                                  style={{
                                    background: chartSettings.eventsShowEconomic ? '#F23645' : '#505664',
                                    boxShadow: chartSettings.eventsShowEconomic ? '0 0 6px rgba(242, 54, 69, 0.7)' : 'none',
                                  }}
                                />
                                <span>Economic News</span>
                              </div>
                              <span className={`layer-status-badge ${chartSettings.eventsShowEconomic ? 'on' : 'off'}`}>
                                {chartSettings.eventsShowEconomic ? 'ON' : 'OFF'}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="layer-settings-icon-btn"
                              data-testid="layer-economic-news-settings-btn"
                              title="Economic News & Events Settings"
                              onClick={(e) => {
                                e.stopPropagation();
                                setLayersOpen(false);
                                setActiveLayerFlyout(null);
                                setEconomicNewsSettingsOpen(true);
                              }}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: '#848E9C',
                                cursor: 'pointer',
                                padding: 6,
                                display: 'flex',
                                alignItems: 'center',
                              }}
                            >
                              <Settings size={14} />
                            </button>
                          </div>

                          {/* CFTC COT Report Sub-Pane Toggle */}
                          <div style={{ display: 'flex', alignItems: 'center', width: '100%' }}>
                            <button
                              type="button"
                              className={`menu-option-row layer-master-toggle ${chartSettings.showCotSubPane ? 'active' : ''}`}
                              data-testid="layer-toggle-cot-subpane"
                              style={{ flex: 1 }}
                              onClick={() => {
                                const nextOn = !chartSettings.showCotSubPane;
                                updateChartSettings({
                                  showCotSubPane: nextOn,
                                  cotSubPaneHidden: false,
                                });
                                void backendClient.saveChartSettings();
                              }}
                            >
                              <div className="layer-row-label">
                                <span
                                  className="layer-color-dot"
                                  style={{
                                    background: chartSettings.showCotSubPane ? '#2962FF' : '#505664',
                                    boxShadow: chartSettings.showCotSubPane ? '0 0 6px rgba(41, 98, 255, 0.7)' : 'none',
                                  }}
                                />
                                <span>COT Report Pane</span>
                              </div>
                              <span className={`layer-status-badge ${chartSettings.showCotSubPane ? 'on' : 'off'}`}>
                                {chartSettings.showCotSubPane ? 'ON' : 'OFF'}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="layer-settings-icon-btn"
                              data-testid="layer-cot-open-tab-btn"
                              title="Open Full CFTC COT Report Tab"
                              onClick={(e) => {
                                e.stopPropagation();
                                setLayersOpen(false);
                                setActiveLayerFlyout(null);
                                setActiveWorkspace('cot');
                              }}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: '#848E9C',
                                cursor: 'pointer',
                                padding: 6,
                                display: 'flex',
                                alignItems: 'center',
                              }}
                            >
                              <BarChart3 size={14} />
                            </button>
                          </div>
                        </div>
                        );

                        const flyoutTitles: Record<LayerFlyoutId, string> = {
                          volumeProfile: 'Volume Profile',
                          options: 'OI & Gamma Levels',
                          periods: 'Period Separators',
                          sessions: 'Trading Sessions (UTC)',
                        };

                        const flyoutNode = activeLayerFlyout ? (
                          <div
                            ref={layersFlyoutRef}
                            onMouseEnter={clearFlyoutCloseTimer}
                            onMouseLeave={scheduleFlyoutClose}
                            onClick={(e) => e.stopPropagation()}
                            style={{
                              position: 'fixed',
                              zIndex: 1005,
                              top: `${flyoutPos.top}px`,
                              ...(flyoutPos.left !== undefined
                                ? { left: `${flyoutPos.left}px`, right: 'auto', paddingLeft: '8px' }
                                : { right: `${flyoutPos.right ?? (layersPos.right ?? currentWidth + 6) + 258}px`, paddingRight: '8px' }),
                              pointerEvents: 'auto',
                            }}
                          >
                            <div
                              className="layers-popover layers-flyout-card"
                              data-testid="chart-layers-flyout"
                              data-flyout-section={activeLayerFlyout}
                              style={{
                                maxHeight: `${flyoutPos.maxHeight}px`,
                                overflowY: 'auto',
                                overflowX: 'hidden',
                              }}
                            >
                              <div className="popover-section-title">{flyoutTitles[activeLayerFlyout]}</div>

                              {activeLayerFlyout === 'volumeProfile' && (
                                <div className="layers-accordion-content">
                          {/* Visible Range Volume Profile Toggle */}
                          <div style={{ display: 'flex', alignItems: 'center', width: '100%' }}>
                            <button
                              type="button"
                              className={`menu-option-row layer-master-toggle ${volumeProfileSettings.enabled ? 'active' : ''}`}
                              data-testid="layer-toggle-volume-profile"
                              style={{ flex: 1 }}
                              onClick={() => {
                                toggleVolumeProfile();
                                void backendClient.saveChartSettings();
                              }}
                            >
                              <div className="layer-row-label">
                                <span
                                  className="layer-color-dot"
                                  style={{
                                    background: volumeProfileSettings.enabled ? '#2962FF' : '#505664',
                                    boxShadow: volumeProfileSettings.enabled ? '0 0 6px rgba(41, 98, 255, 0.7)' : 'none',
                                  }}
                                />
                                <span>Visible Range Volume Profile</span>
                              </div>
                            </button>
                            <button
                              type="button"
                              className="layer-settings-icon-btn"
                              data-testid="layer-vrvp-settings-btn"
                              title="Visible Range Volume Profile Settings"
                              onClick={(e) => {
                                e.stopPropagation();
                                openFRVPSettingsModal('vrvp');
                              }}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: '#848E9C',
                                cursor: 'pointer',
                                padding: 6,
                                display: 'flex',
                                alignItems: 'center',
                              }}
                            >
                              <Settings size={14} />
                            </button>
                          </div>

                          {/* Fixed Range Volume Profile Toggle & Draw */}
                          <div style={{ display: 'flex', alignItems: 'center', width: '100%' }}>
                            <button
                              type="button"
                              className={`menu-option-row layer-master-toggle ${frvpSettings.enabled || activeDrawingTool === 'frvp' ? 'active' : ''}`}
                              data-testid="layer-toggle-frvp"
                              style={{ flex: 1 }}
                              onClick={() => {
                                if (!frvpSettings.enabled) {
                                  toggleFRVP();
                                  void backendClient.saveChartSettings();
                                }
                                setActiveDrawingTool('frvp');
                                setLayersOpen(false);
                              }}
                            >
                              <div className="layer-row-label">
                                <span
                                  className="layer-color-dot"
                                  style={{
                                    background: frvpSettings.enabled || activeDrawingTool === 'frvp' ? '#00BCD4' : '#505664',
                                    boxShadow: frvpSettings.enabled || activeDrawingTool === 'frvp' ? '0 0 6px rgba(0, 188, 212, 0.7)' : 'none',
                                  }}
                                />
                                <span>Fixed Range Volume Profile</span>
                              </div>
                            </button>
                            <button
                              type="button"
                              className="layer-settings-icon-btn"
                              data-testid="layer-frvp-settings-btn"
                              title="FRVP Settings"
                              onClick={(e) => {
                                e.stopPropagation();
                                openFRVPSettingsModal('frvp');
                              }}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: '#848E9C',
                                cursor: 'pointer',
                                padding: 6,
                                display: 'flex',
                                alignItems: 'center',
                              }}
                            >
                              <Settings size={14} />
                            </button>
                          </div>

                          {/* Session Volume Profile Toggle */}
                          <div style={{ display: 'flex', alignItems: 'center', width: '100%' }}>
                            <button
                              type="button"
                              className={`menu-option-row layer-master-toggle ${svpSettings.enabled ? 'active' : ''}`}
                              data-testid="layer-toggle-svp"
                              style={{ flex: 1 }}
                              onClick={() => {
                                toggleSVP();
                                void backendClient.saveChartSettings();
                              }}
                            >
                              <div className="layer-row-label">
                                <span
                                  className="layer-color-dot"
                                  style={{
                                    background: svpSettings.enabled ? '#FF9800' : '#505664',
                                    boxShadow: svpSettings.enabled ? '0 0 6px rgba(255, 152, 0, 0.7)' : 'none',
                                  }}
                                />
                                <span>Session Volume Profile</span>
                              </div>
                            </button>
                            <button
                              type="button"
                              className="layer-settings-icon-btn"
                              data-testid="layer-svp-settings-btn"
                              title="Session Volume Profile Settings"
                              onClick={(e) => {
                                e.stopPropagation();
                                openFRVPSettingsModal('svp');
                              }}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: '#848E9C',
                                cursor: 'pointer',
                                padding: 6,
                                display: 'flex',
                                alignItems: 'center',
                              }}
                            >
                              <Settings size={14} />
                            </button>
                          </div>

                          {/* Periodic Volume Profile Toggle */}
                          <div style={{ display: 'flex', alignItems: 'center', width: '100%' }}>
                            <button
                              type="button"
                              className={`menu-option-row layer-master-toggle ${pvpSettings.enabled ? 'active' : ''}`}
                              data-testid="layer-toggle-pvp"
                              style={{ flex: 1 }}
                              onClick={() => {
                                togglePVP();
                                void backendClient.saveChartSettings();
                              }}
                            >
                              <div className="layer-row-label">
                                <span
                                  className="layer-color-dot"
                                  style={{
                                    background: pvpSettings.enabled ? '#A855F7' : '#505664',
                                    boxShadow: pvpSettings.enabled ? '0 0 6px rgba(168, 85, 247, 0.7)' : 'none',
                                  }}
                                />
                                <span>Periodic Volume Profile</span>
                              </div>
                            </button>
                            <button
                              type="button"
                              className="layer-settings-icon-btn"
                              data-testid="layer-pvp-settings-btn"
                              title="Periodic Volume Profile Settings"
                              onClick={(e) => {
                                e.stopPropagation();
                                openFRVPSettingsModal('pvp');
                              }}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: '#848E9C',
                                cursor: 'pointer',
                                padding: 6,
                                display: 'flex',
                                alignItems: 'center',
                              }}
                            >
                              <Settings size={14} />
                            </button>
                          </div>

                          {/* Market Profile (TPO Profile) Toggle */}
                          <div style={{ display: 'flex', alignItems: 'center', width: '100%' }}>
                            <button
                              type="button"
                              className={`menu-option-row layer-master-toggle ${isMarketProfileActive ? 'active' : ''}`}
                              data-testid="layer-toggle-market-profile"
                              style={{ flex: 1 }}
                              onClick={() => {
                                toggleMarketProfile();
                                void backendClient.saveChartSettings();
                              }}
                            >
                              <div className="layer-row-label">
                                <span
                                  className="layer-color-dot"
                                  style={{
                                    background: isMarketProfileActive ? '#FF9800' : '#505664',
                                    boxShadow: isMarketProfileActive ? '0 0 6px rgba(255, 152, 0, 0.7)' : 'none',
                                  }}
                                />
                                <span>Market Profile (TPO)</span>
                              </div>
                            </button>
                            <button
                              type="button"
                              className="layer-settings-icon-btn"
                              data-testid="layer-market-profile-settings-btn"
                              title="Market Profile (TPO) Settings"
                              onClick={(e) => {
                                e.stopPropagation();
                                openMarketProfileSettingsModal();
                              }}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: '#848E9C',
                                cursor: 'pointer',
                                padding: 6,
                                display: 'flex',
                                alignItems: 'center',
                              }}
                            >
                                <Settings size={14} />
                              </button>
                            </div>

                          {/* V·D·T Triple Profile (VOLUME · DELTA · TIME) Toggle */}
                          <div style={{ display: 'flex', alignItems: 'center', width: '100%' }}>
                            <button
                              type="button"
                              className={`menu-option-row layer-master-toggle ${vdtProfileSettings.enabled ? 'active' : ''}`}
                              data-testid="layer-toggle-vdt-profile"
                              style={{ flex: 1 }}
                              onClick={() => {
                                toggleVdtProfile();
                                void backendClient.saveUserWorkspaceProfile();
                              }}
                            >
                              <div className="layer-row-label">
                                <span
                                  className="layer-color-dot"
                                  style={{
                                    background: vdtProfileSettings.enabled
                                      ? 'linear-gradient(135deg, #22D3EE, #34D399, #A78BFA)'
                                      : '#505664',
                                    boxShadow: vdtProfileSettings.enabled
                                      ? '0 0 6px rgba(34, 211, 238, 0.7)'
                                      : 'none',
                                  }}
                                />
                                <span>V·D·T Profile (Vol · Delta · Time)</span>
                              </div>
                            </button>
                            <button
                              type="button"
                              className="layer-settings-icon-btn"
                              data-testid="layer-vdt-profile-settings-btn"
                              title="V·D·T Triple Profile Settings"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (!vdtProfileSettings.enabled) toggleVdtProfile();
                                openVdtProfileSettingsModal();
                              }}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: '#848E9C',
                                cursor: 'pointer',
                                padding: 6,
                                display: 'flex',
                                alignItems: 'center',
                              }}
                            >
                              <Settings size={14} />
                            </button>
                          </div>

                          {/* Fixed Range V·D·T Profile (Drag on Chart) */}
                          <div style={{ display: 'flex', alignItems: 'center', width: '100%' }}>
                            <button
                              type="button"
                              className={`menu-option-row layer-master-toggle ${hasActiveFrvdt ? 'active' : ''}`}
                              data-testid="layer-toggle-frvdt"
                              style={{ flex: 1 }}
                              onClick={() => {
                                setActiveDrawingTool('frvdt');
                                setLayersOpen(false);
                              }}
                            >
                              <div className="layer-row-label">
                                <span
                                  className="layer-color-dot"
                                  style={{
                                    background: hasActiveFrvdt
                                      ? 'linear-gradient(135deg, #22D3EE, #34D399, #A78BFA)'
                                      : '#505664',
                                    boxShadow: hasActiveFrvdt
                                      ? '0 0 6px rgba(34, 211, 238, 0.7)'
                                      : 'none',
                                  }}
                                />
                                <span>Fixed Range V·D·T (Drag)</span>
                              </div>
                            </button>
                            <button
                              type="button"
                              className="layer-settings-icon-btn"
                              data-testid="layer-frvdt-settings-btn"
                              title="V·D·T Profile Settings"
                              onClick={(e) => {
                                e.stopPropagation();
                                openVdtProfileSettingsModal();
                              }}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: '#848E9C',
                                cursor: 'pointer',
                                padding: 6,
                                display: 'flex',
                                alignItems: 'center',
                              }}
                            >
                              <Settings size={14} />
                            </button>
                          </div>
                          </div>
                              )}

                              {activeLayerFlyout === 'options' && (
                                <div className="layers-accordion-content">
                          {/* OI Support & Resistance Levels (Call/Put Walls) Toggle */}
                          <div style={{ display: 'flex', alignItems: 'center', width: '100%' }}>
                            <button
                              type="button"
                              className={`menu-option-row layer-master-toggle ${chartSettings.showOiLevels ? 'active' : ''}`}
                              data-testid="layer-toggle-oi-levels"
                              style={{ flex: 1 }}
                              onClick={() => {
                                const nextVal = !chartSettings.showOiLevels;
                                updateChartSettings({ showOiLevels: nextVal });
                                void backendClient.saveChartSettings();
                              }}
                            >
                              <div className="layer-row-label">
                                <span
                                  className="layer-color-dot"
                                  style={{
                                    background: chartSettings.showOiLevels ? '#FF9800' : '#505664',
                                    boxShadow: chartSettings.showOiLevels ? '0 0 6px rgba(255, 152, 0, 0.7)' : 'none',
                                  }}
                                />
                                <span>OI Support & Resistance</span>
                              </div>
                              <span className={`layer-status-badge ${chartSettings.showOiLevels ? 'on' : 'off'}`}>
                                {chartSettings.showOiLevels ? 'ON' : 'OFF'}
                              </span>
                            </button>
                          </div>

                          {/* Gamma Exposure (GEX Levels) Toggle */}
                          <div style={{ display: 'flex', alignItems: 'center', width: '100%' }}>
                            <button
                              type="button"
                              className={`menu-option-row layer-master-toggle ${chartSettings.showGexLevels ? 'active' : ''}`}
                              data-testid="layer-toggle-gex-levels"
                              style={{ flex: 1 }}
                              onClick={() => {
                                const nextVal = !chartSettings.showGexLevels;
                                updateChartSettings({ showGexLevels: nextVal });
                                void backendClient.saveChartSettings();
                              }}
                            >
                              <div className="layer-row-label">
                                <span
                                  className="layer-color-dot"
                                  style={{
                                    background: chartSettings.showGexLevels ? '#00E5FF' : '#505664',
                                    boxShadow: chartSettings.showGexLevels ? '0 0 6px rgba(0, 229, 255, 0.7)' : 'none',
                                  }}
                                />
                                <span>Gamma Exposure (GEX)</span>
                              </div>
                              <span className={`layer-status-badge ${chartSettings.showGexLevels ? 'on' : 'off'}`}>
                                {chartSettings.showGexLevels ? 'ON' : 'OFF'}
                              </span>
                            </button>
                          </div>
                                </div>
                              )}

                              {activeLayerFlyout === 'periods' && (
                                <div className="layers-accordion-content">
                          <button
                            type="button"
                            className={`menu-option-row layer-master-toggle ${chartSettings.showPeriodSeparators ? 'active' : ''}`}
                            data-testid="layer-toggle-period-separators"
                            onClick={() => {
                              const nextVal = !chartSettings.showPeriodSeparators;
                              updateChartSettings({
                                showPeriodSeparators: nextVal,
                                periodSeparatorAutoMode: false,
                              });
                              void backendClient.saveChartSettings();
                            }}
                          >
                            <div className="layer-row-label">
                              <span>Period Separators (All)</span>
                            </div>
                            <span className={`layer-status-badge ${chartSettings.showPeriodSeparators ? 'on' : 'off'}`}>
                              {chartSettings.showPeriodSeparators ? 'ON' : 'OFF'}
                            </span>
                          </button>

                          {/* Individual Setting: Month (MO) */}
                          <div
                            className="menu-option-row layer-sub-row"
                            data-testid="layer-row-month"
                          >
                            <div className="layer-row-label">
                              <span
                                className="layer-color-dot"
                                style={{ background: chartSettings.monthSeparatorColor || '#2962FF' }}
                              />
                              <span>Month (MO)</span>
                            </div>
                            <div className="layer-vh-group">
                              <button
                                type="button"
                                data-testid="layer-btn-v-month"
                                className={`layer-vh-btn ${chartSettings.showPeriodSeparators && chartSettings.showMonthVertical ? 'active month' : ''}`}
                                title="Toggle Month Vertical Separator (lower timeframes below 1M)"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nextVal = !(chartSettings.showPeriodSeparators && chartSettings.showMonthVertical);
                                  updateChartSettings({
                                    showMonthVertical: nextVal,
                                    showPeriodSeparators: nextVal ? true : chartSettings.showPeriodSeparators,
                                    periodSeparatorAutoMode: false,
                                  });
                                  void backendClient.saveChartSettings();
                                }}
                              >
                                V
                              </button>
                              <button
                                type="button"
                                data-testid="layer-btn-h-month"
                                className={`layer-vh-btn ${chartSettings.showPeriodSeparators && chartSettings.showMonthHorizontal ? 'active month' : ''}`}
                                title="Toggle Month Open Horizontal Level (lower timeframes below 1M)"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nextVal = !(chartSettings.showPeriodSeparators && chartSettings.showMonthHorizontal);
                                  updateChartSettings({
                                    showMonthHorizontal: nextVal,
                                    showMonthOpen: nextVal,
                                    showPeriodSeparators: nextVal ? true : chartSettings.showPeriodSeparators,
                                    periodSeparatorAutoMode: false,
                                  });
                                  void backendClient.saveChartSettings();
                                }}
                              >
                                H
                              </button>
                            </div>
                          </div>

                          {/* Individual Setting: Week (WO) */}
                          <div
                            className="menu-option-row layer-sub-row"
                            data-testid="layer-row-week"
                          >
                            <div className="layer-row-label">
                              <span
                                className="layer-color-dot"
                                style={{ background: chartSettings.weekSeparatorColor || '#089981' }}
                              />
                              <span>Week (WO)</span>
                            </div>
                            <div className="layer-vh-group">
                              <button
                                type="button"
                                data-testid="layer-btn-v-week"
                                className={`layer-vh-btn ${chartSettings.showPeriodSeparators && chartSettings.showWeekVertical ? 'active week' : ''}`}
                                title="Toggle Week Vertical Separator (lower timeframes below 1W)"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nextVal = !(chartSettings.showPeriodSeparators && chartSettings.showWeekVertical);
                                  updateChartSettings({
                                    showWeekVertical: nextVal,
                                    showPeriodSeparators: nextVal ? true : chartSettings.showPeriodSeparators,
                                    periodSeparatorAutoMode: false,
                                  });
                                  void backendClient.saveChartSettings();
                                }}
                              >
                                V
                              </button>
                              <button
                                type="button"
                                data-testid="layer-btn-h-week"
                                className={`layer-vh-btn ${chartSettings.showPeriodSeparators && chartSettings.showWeekHorizontal ? 'active week' : ''}`}
                                title="Toggle Week Open Horizontal Level (lower timeframes below 1W)"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nextVal = !(chartSettings.showPeriodSeparators && chartSettings.showWeekHorizontal);
                                  updateChartSettings({
                                    showWeekHorizontal: nextVal,
                                    showWeekOpen: nextVal,
                                    showPeriodSeparators: nextVal ? true : chartSettings.showPeriodSeparators,
                                    periodSeparatorAutoMode: false,
                                  });
                                  void backendClient.saveChartSettings();
                                }}
                              >
                                H
                              </button>
                            </div>
                          </div>

                          {/* Individual Setting: Day (DO) */}
                          <div
                            className="menu-option-row layer-sub-row"
                            data-testid="layer-row-day"
                          >
                            <div className="layer-row-label">
                              <span
                                className="layer-color-dot"
                                style={{ background: chartSettings.daySeparatorColor || '#F23645' }}
                              />
                              <span>Day (DO)</span>
                            </div>
                            <div className="layer-vh-group">
                              <button
                                type="button"
                                data-testid="layer-btn-v-day"
                                className={`layer-vh-btn ${chartSettings.showPeriodSeparators && chartSettings.showDayVertical ? 'active day' : ''}`}
                                title="Toggle Day Vertical Separator (lower timeframes below 1D)"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nextVal = !(chartSettings.showPeriodSeparators && chartSettings.showDayVertical);
                                  updateChartSettings({
                                    showDayVertical: nextVal,
                                    showPeriodSeparators: nextVal ? true : chartSettings.showPeriodSeparators,
                                    periodSeparatorAutoMode: false,
                                  });
                                  void backendClient.saveChartSettings();
                                }}
                              >
                                V
                              </button>
                              <button
                                type="button"
                                data-testid="layer-btn-h-day"
                                className={`layer-vh-btn ${chartSettings.showPeriodSeparators && chartSettings.showDayHorizontal ? 'active day' : ''}`}
                                title="Toggle Day Open Horizontal Level (lower timeframes below 1D)"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nextVal = !(chartSettings.showPeriodSeparators && chartSettings.showDayHorizontal);
                                  updateChartSettings({
                                    showDayHorizontal: nextVal,
                                    showDayOpen: nextVal,
                                    showPeriodSeparators: nextVal ? true : chartSettings.showPeriodSeparators,
                                    periodSeparatorAutoMode: false,
                                  });
                                  void backendClient.saveChartSettings();
                                }}
                              >
                                H
                              </button>
                            </div>
                          </div>

                          {/* Period Breaks (All History — strictly lower timeframes only) */}
                          <div
                            className="menu-option-row layer-sub-row"
                            data-testid="layer-row-day-break"
                            style={{ borderTop: '1px solid var(--color-border, #2a2e39)', marginTop: 4, paddingTop: 6 }}
                          >
                            <div className="layer-row-label">
                              <span
                                className="layer-color-dot"
                                style={{ background: chartSettings.dayBreakColor || '#F23645' }}
                              />
                              <span>Day Break</span>
                            </div>
                            <button
                              type="button"
                              data-testid="layer-btn-day-break"
                              className={`layer-status-badge ${chartSettings.showDayBreak ? 'on' : 'off'}`}
                              title="Toggle Day Break (Marks all days on timeframes below 1D)"
                              aria-label="Toggle Day Break"
                              onClick={(e) => {
                                e.stopPropagation();
                                updateChartSettings({
                                  showDayBreak: !chartSettings.showDayBreak,
                                  periodSeparatorAutoMode: false,
                                });
                                void backendClient.saveChartSettings();
                              }}
                            >
                              {chartSettings.showDayBreak ? 'ON' : 'OFF'}
                            </button>
                          </div>

                          <div
                            className="menu-option-row layer-sub-row"
                            data-testid="layer-row-week-break"
                          >
                            <div className="layer-row-label">
                              <span
                                className="layer-color-dot"
                                style={{ background: chartSettings.weekBreakColor || '#089981' }}
                              />
                              <span>Week Break</span>
                            </div>
                            <button
                              type="button"
                              data-testid="layer-btn-week-break"
                              className={`layer-status-badge ${chartSettings.showWeekBreak ? 'on' : 'off'}`}
                              title="Toggle Week Break (Marks all weeks on timeframes below 1W)"
                              aria-label="Toggle Week Break"
                              onClick={(e) => {
                                e.stopPropagation();
                                updateChartSettings({
                                  showWeekBreak: !chartSettings.showWeekBreak,
                                  periodSeparatorAutoMode: false,
                                });
                                void backendClient.saveChartSettings();
                              }}
                            >
                              {chartSettings.showWeekBreak ? 'ON' : 'OFF'}
                            </button>
                          </div>

                          <div
                            className="menu-option-row layer-sub-row"
                            data-testid="layer-row-month-break"
                          >
                            <div className="layer-row-label">
                              <span
                                className="layer-color-dot"
                                style={{ background: chartSettings.monthBreakColor || '#2962FF' }}
                              />
                              <span>Month Break</span>
                            </div>
                            <button
                              type="button"
                              data-testid="layer-btn-month-break"
                              className={`layer-status-badge ${chartSettings.showMonthBreak ? 'on' : 'off'}`}
                              title="Toggle Month Break (Marks all months on timeframes below 1M)"
                              aria-label="Toggle Month Break"
                              onClick={(e) => {
                                e.stopPropagation();
                                updateChartSettings({
                                  showMonthBreak: !chartSettings.showMonthBreak,
                                  periodSeparatorAutoMode: false,
                                });
                                void backendClient.saveChartSettings();
                              }}
                            >
                              {chartSettings.showMonthBreak ? 'ON' : 'OFF'}
                            </button>
                          </div>
                                </div>
                              )}

                              {activeLayerFlyout === 'sessions' && (
                                <div className="layers-accordion-content">

                          <div
                            className="menu-option-row layer-sub-row"
                            data-testid="layer-row-trading-sessions"
                          >
                            <div className="layer-row-label">
                              <span
                                className="layer-color-dot"
                                style={{ background: chartSettings.tokyoSessionColor || '#00E5FF' }}
                              />
                              <span>Tokyo / London / NY</span>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                              <button
                                type="button"
                                data-testid="layer-btn-session-settings"
                                title="Trading Sessions Settings (Borders, Colors, Timezone)"
                                aria-label="Trading Sessions Settings"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setLayersOpen(false);
                                  setSessionSettingsOpen(true);
                                }}
                                style={{
                                  background: 'transparent',
                                  border: 'none',
                                  color: 'var(--text-muted)',
                                  cursor: 'pointer',
                                  padding: '2px',
                                  display: 'flex',
                                  alignItems: 'center',
                                }}
                              >
                                <Settings size={13} />
                              </button>
                              <button
                                type="button"
                                data-testid="layer-btn-trading-sessions"
                                className={`layer-status-badge ${chartSettings.showTradingSessions ? 'on' : 'off'}`}
                                title="Toggle Tokyo, London, and New York Sessions"
                                aria-label="Toggle Trading Sessions"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  updateChartSettings({ showTradingSessions: !chartSettings.showTradingSessions });
                                  void backendClient.saveChartSettings();
                                }}
                              >
                                {chartSettings.showTradingSessions ? 'ON' : 'OFF'}
                              </button>
                            </div>
                          </div>

                          {chartSettings.showTradingSessions && (
                            <>
                              <div className="menu-option-row layer-sub-row" data-testid="layer-row-session-tokyo">
                                <div className="layer-row-label">
                                  <span className="layer-color-dot" style={{ background: '#00E5FF' }} />
                                  <span>Tokyo (00–09 UTC)</span>
                                </div>
                                <button
                                  type="button"
                                  className={`layer-status-badge ${(chartSettings.showTokyoSession ?? true) ? 'on' : 'off'}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    updateChartSettings({ showTokyoSession: !(chartSettings.showTokyoSession ?? true) });
                                    void backendClient.saveChartSettings();
                                  }}
                                >
                                  {(chartSettings.showTokyoSession ?? true) ? 'ON' : 'OFF'}
                                </button>
                              </div>

                              <div className="menu-option-row layer-sub-row" data-testid="layer-row-session-london">
                                <div className="layer-row-label">
                                  <span className="layer-color-dot" style={{ background: '#2962FF' }} />
                                  <span>London (07–16 UTC)</span>
                                </div>
                                <button
                                  type="button"
                                  className={`layer-status-badge ${(chartSettings.showLondonSession ?? true) ? 'on' : 'off'}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    updateChartSettings({ showLondonSession: !(chartSettings.showLondonSession ?? true) });
                                    void backendClient.saveChartSettings();
                                  }}
                                >
                                  {(chartSettings.showLondonSession ?? true) ? 'ON' : 'OFF'}
                                </button>
                              </div>

                              <div className="menu-option-row layer-sub-row" data-testid="layer-row-session-ny">
                                <div className="layer-row-label">
                                  <span className="layer-color-dot" style={{ background: '#F59E0B' }} />
                                  <span>New York (12–21 UTC)</span>
                                </div>
                                <button
                                  type="button"
                                  className={`layer-status-badge ${(chartSettings.showNewYorkSession ?? true) ? 'on' : 'off'}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    updateChartSettings({ showNewYorkSession: !(chartSettings.showNewYorkSession ?? true) });
                                    void backendClient.saveChartSettings();
                                  }}
                                >
                                  {(chartSettings.showNewYorkSession ?? true) ? 'ON' : 'OFF'}
                                </button>
                              </div>
                              </>
                            )}
                                </div>
                              )}

                            </div>
                          </div>
                        ) : null;

                        const combinedLayersUi = (
                          <>
                            {popoverNode}
                            {flyoutNode}
                          </>
                        );
                        const portalRoot = layersWrapRef.current?.closest('.app-shell') as HTMLElement | null;
                        return portalRoot ? createPortal(combinedLayersUi, portalRoot) : combinedLayersUi;
                      })()}
                    </div>
                  </>
                )}
              </React.Fragment>
            );
          })}
          <button
            type="button"
            data-testid="right-dock-tab-custom-script"
            className={`right-rail-btn ${isCustomScriptOpen ? 'active' : ''}`}
            title={isCustomScriptOpen ? 'Close Custom Script' : 'Custom Script'}
            aria-label="Custom Script"
            aria-pressed={isCustomScriptOpen}
            onClick={(e) => {
              e.stopPropagation();
              setLayersOpen(false);
              const st = useAppStore.getState();
              st.setPythonStudioOpen(!st.isPythonStudioOpen);
            }}
          >
            <Code2 size={20} strokeWidth={1.4} />
            <span className="right-rail-label">Script</span>
          </button>
          <button
            type="button"
            data-testid="right-dock-tab-ai-assistant"
            className={`right-rail-btn ${isAiAssistantOpen ? 'active' : ''}`}
            title={isAiAssistantOpen ? 'Close Insiderview AI' : 'Insiderview AI Assistant'}
            aria-label="Insiderview AI"
            aria-pressed={isAiAssistantOpen}
            onClick={(e) => {
              e.stopPropagation();
              setLayersOpen(false);
              const st = useAppStore.getState();
              st.setAiAssistantOpen(!st.isAiAssistantOpen);
            }}
          >
            <Sparkles size={20} strokeWidth={1.4} />
            <span className="right-rail-label">AI</span>
          </button>
          <button
            type="button"
            data-testid="right-rail-collapse-btn"
            className="right-rail-btn"
            title="Hide Right Sidebar (Alt+R)"
            aria-label="Hide Right Sidebar"
            onClick={(e) => {
              e.stopPropagation();
              toggleRightRailHidden();
            }}
            style={{ marginTop: 'auto', minHeight: 24, height: 24 }}
          >
            <ChevronRight size={14} strokeWidth={1.8} />
          </button>
        </nav>
      </aside>
      <TradingSessionsSettingsModal
        isOpen={sessionSettingsOpen}
        onClose={() => setSessionSettingsOpen(false)}
      />
      <HtfCandlesSettingsModal
        isOpen={htfSettingsOpen}
        onClose={() => setHtfSettingsOpen(false)}
      />
      <EconomicNewsSettingsModal
        isOpen={economicNewsSettingsOpen}
        onClose={() => setEconomicNewsSettingsOpen(false)}
      />
    </div>
  );
};
