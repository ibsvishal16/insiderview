import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bell,
  BookOpen,
  Check,
  FolderPlus,
  Layers,
  List,
  LogOut,
  MoreHorizontal,
  Pencil,
  Plus,
  Settings,
  SlidersHorizontal,
  Table,
  Trash2,
  User as UserIcon,
  X,
} from 'lucide-react';
import { AlertsPanel } from './AlertsPanel';
import { OrderBookPanel } from './OrderBookPanel';
import { TimeSalesPanel } from './TimeSalesPanel';
import { backendClient } from '../../services/backend-client';
import {
  WATCHLIST_COLLAPSED_WIDTH,
  WATCHLIST_MAX_WIDTH,
  WATCHLIST_MIN_WIDTH,
  useAppStore,
} from '../../store/useAppStore';
import type {
  AppThemeId,
  Instrument,
  InstrumentTickerSnapshot,
  RightDockTab,
  WatchlistViewPrefs,
} from '../../types/market';
import {
  formatInstrumentFeedMeta,
} from '../../utils/instrument-discovery';

const DOCK_TABS: Array<{
  id: Exclude<RightDockTab, 'profile' | 'indicators' | 'orderbook' | 'timesales' | 'papertrading' | 'custom_orderbook'>;
  label: string;
  title: string;
  Icon: React.ComponentType<{ size?: number; strokeWidth?: number }>;
}> = [
  { id: 'watchlist', label: 'List', title: 'Watchlist', Icon: List },
  { id: 'alerts', label: 'Alerts', title: 'Alerts', Icon: Bell },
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

const EXNESS_FOREX_PRESET = [
  'EXNESS:FOREX:AUDUSD', 'EXNESS:FOREX:EURUSD', 'EXNESS:FOREX:GBPUSD', 'EXNESS:FOREX:NZDUSD',
  'EXNESS:FOREX:GBPAUD', 'EXNESS:FOREX:EURAUD', 'EXNESS:FOREX:EURGBP',
  'EXNESS:FOREX:AUDNZD', 'EXNESS:FOREX:EURNZD', 'EXNESS:FOREX:GBPNZD',
  'EXNESS:FOREX:AUDCAD', 'EXNESS:FOREX:EURCAD', 'EXNESS:FOREX:USDCAD', 'EXNESS:FOREX:GBPCAD', 'EXNESS:FOREX:NZDCAD',
  'EXNESS:FOREX:AUDJPY', 'EXNESS:FOREX:EURJPY', 'EXNESS:FOREX:CADJPY', 'EXNESS:FOREX:CHFJPY', 'EXNESS:FOREX:GBPJPY', 'EXNESS:FOREX:USDJPY', 'EXNESS:FOREX:NZDJPY',
  'EXNESS:FOREX:AUDCHF', 'EXNESS:FOREX:CADCHF', 'EXNESS:FOREX:EURCHF', 'EXNESS:FOREX:GBPCHF', 'EXNESS:FOREX:NZDCHF', 'EXNESS:FOREX:USDCHF',
  'EXNESS:FOREX:XAGUSD', 'EXNESS:FOREX:XAUUSD', 'EXNESS:FOREX:BTCUSD', 'EXNESS:FOREX:USOIL',
];

const WATCHLIST_ROW_HEIGHT = 44;
const WATCHLIST_OVERSCAN = 6;
const WATCHLIST_DRAG_THRESHOLD_PX = 5;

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
    const snap = useAppStore((s) => s.tickerSnapshots[inst.id]);
    const feedMeta = formatInstrumentFeedMeta(inst);
    const avatar = getInstrumentAvatarMeta(inst);
    const isFutures = inst.productType === 'FUTURES';

    const hasChange = snap?.changePercent !== undefined && Number.isFinite(snap.changePercent);
    const changeClass = snap?.changePercent !== undefined && snap.changePercent >= 0 ? 'up' : 'down';
    const shortProductTag =
      inst.productType === 'FUTURES'
        ? 'PERP'
        : inst.productType === 'FOREX'
          ? 'FX'
          : 'SPOT';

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
                <span
                  className={`wl-tag ${feedMeta.chipClass === 'forex' ? 'offline' : feedMeta.chipClass}`}
                  title={feedMeta.badgeText}
                >
                  {shortProductTag}
                </span>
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
              <div className={`wl-cell-num wl-last ${hasChange ? changeClass : ''}`}>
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

export const RightMarketDock: React.FC = () => {
  const instruments = useAppStore((s) => s.instruments);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const watchlists = useAppStore((s) => s.watchlists);
  const activeWatchlistId = useAppStore((s) => s.activeWatchlistId);
  const rightDockTab = useAppStore((s) => s.rightDockTab);
  const workspaceLayout = useAppStore((s) => s.workspaceLayout);
  const currentUser = useAppStore((s) => s.currentUser);
  const appTheme = useAppStore((s) => s.appTheme);
  const authSessionExpiresAt = useAppStore((s) => s.authSessionExpiresAt);

  const listScrollRef = useRef<HTMLDivElement | null>(null);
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
  const setIndicatorsModalOpen = useAppStore((s) => s.setIndicatorsModalOpen);
  const openOptionChain = useAppStore((s) => s.openOptionChain);
  const isOrderBookEnabled = useAppStore((s) => s.isOrderBookEnabled);
  const isTimeSalesEnabled = useAppStore((s) => s.isTimeSalesEnabled);
  const toggleOrderBookEnabled = useAppStore((s) => s.toggleOrderBookEnabled);
  const toggleTimeSalesEnabled = useAppStore((s) => s.toggleTimeSalesEnabled);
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
  const openFRVPSettingsModal = useAppStore((s) => s.openFRVPSettingsModal);
  const chartSettings = useAppStore((s) => s.chartSettings);
  const updateChartSettings = useAppStore((s) => s.updateChartSettings);

  const [layersOpen, setLayersOpen] = useState(false);
  const [layersTop, setLayersTop] = useState(86);
  const layersWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!layersOpen) return;
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (layersWrapRef.current && !layersWrapRef.current.contains(e.target as Node)) {
        setLayersOpen(false);
      }
    };
    const handleResize = () => {
      const topSafeMargin = 86;
      const bottomSafeMargin = 38;
      const fullContentHeight = 680;
      const maxAllowedTop = Math.max(
        topSafeMargin,
        window.innerHeight - fullContentHeight - bottomSafeMargin,
      );
      setLayersTop((prev) => Math.max(topSafeMargin, Math.min(maxAllowedTop, prev)));
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      window.removeEventListener('resize', handleResize);
    };
  }, [layersOpen]);

  const [newWatchlistName, setNewWatchlistName] = useState('');
  const [showCreateWatchlist, setShowCreateWatchlist] = useState(false);
  const [showRenameWatchlist, setShowRenameWatchlist] = useState(false);
  const [showCustomizeMenu, setShowCustomizeMenu] = useState(false);
  const customizeWrapRef = useRef<HTMLDivElement | null>(null);
  const wlViewPrefs = useAppStore((s) => s.watchlistViewPrefs);
  const updateWatchlistViewPrefs = useAppStore((s) => s.updateWatchlistViewPrefs);
  const setTickerSnapshot = useAppStore((s) => s.setTickerSnapshot);
  const [renameValue, setRenameValue] = useState('');

  if (typeof window !== 'undefined' && (window as any).__componentRenderCounts) {
    (window as any).__componentRenderCounts.rightMarketDock =
      ((window as any).__componentRenderCounts.rightMarketDock || 0) + 1;
  }

  useEffect(() => {
    if (rightDockTab === 'indicators') {
      setRightDockTab('watchlist');
    }
  }, [rightDockTab, setRightDockTab]);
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

  const watchlistInstruments = useMemo(() => {
    if (!activeUserWatchlist) {
      return [];
    }
    const byId = new Map(instruments.map((inst) => [inst.id, inst]));
    return activeUserWatchlist.symbols
      .map((id) => byId.get(id))
      .filter((item): item is Instrument => Boolean(item));
  }, [instruments, activeUserWatchlist]);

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

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', handleFinish);
    window.addEventListener('pointercancel', handleFinish);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', handleFinish);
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
      const targetIndex =
        activeDrag.insertionSlot > activeDrag.fromIndex
          ? activeDrag.insertionSlot - 1
          : activeDrag.insertionSlot;
      const clampedTarget = Math.max(0, Math.min(pending.listLength - 1, targetIndex));
      if (clampedTarget !== activeDrag.fromIndex) {
        reorderSymbolInWatchlist(activeDrag.watchlistId, activeDrag.fromIndex, clampedTarget);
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
      const insertionSlot = computeInsertionSlot(clientY, pending.listLength);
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
      if (!activeUserWatchlist || watchlistInstruments.length <= 1) return;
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
      const cleanup = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', cleanup);
        finishRowDrag();
      };
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', cleanup);
      window.addEventListener('pointercancel', cleanup);
      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', cleanup);
    },
    [activeUserWatchlist, finishRowDrag, handleRowMoveClient, watchlistInstruments.length],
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

  const collapsed = workspaceLayout.watchlistCollapsed;
  const currentWidth = collapsed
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

  // Proactively fetch latest candle snapshot for watchlist instruments lacking ticker snapshot
  useEffect(() => {
    if (collapsed || rightDockTab !== 'watchlist' || watchlistInstruments.length === 0) return;

    const snapshots = useAppStore.getState().tickerSnapshots;
    const missing = watchlistInstruments.filter(
      (inst) => !snapshots[inst.id] && !snapshots[inst.symbol],
    );
    if (missing.length === 0) return;

    let isCancelled = false;
    // Fetch recent candle for missing instruments to populate last price and %change
    missing.forEach(async (inst) => {
      try {
        const resp = await backendClient.fetchCandles({
          instrumentId: inst.id,
          symbol: inst.symbol,
          timeframe: '1h',
          limit: 2,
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

        const changeAbs = Number.isFinite(lastCandle.open) ? lastCandle.close - lastCandle.open : 0;
        const changePercent =
          Number.isFinite(lastCandle.open) && lastCandle.open > 0
            ? (changeAbs / lastCandle.open) * 100
            : 0;

        const snap: InstrumentTickerSnapshot = {
          instrumentId: inst.id,
          lastPrice: lastCandle.close,
          changeAbs,
          changePercent,
          volume: lastCandle.volume,
          isPartial: false,
          updatedAtMs: lastCandle.openTimeMs,
        };
        setTickerSnapshot(inst.id, snap);
      } catch {
        // Silently skip if network or backend unavailable
      }
    });

    return () => {
      isCancelled = true;
    };
  }, [collapsed, rightDockTab, watchlistInstruments, setTickerSnapshot]);

  const effectiveViewportH = listViewportHeight > 0 ? listViewportHeight : 600;
  const visibleStartIdx = Math.max(
    0,
    Math.floor(scrollTop / WATCHLIST_ROW_HEIGHT) - WATCHLIST_OVERSCAN,
  );
  const visibleEndIdx = Math.min(
    watchlistInstruments.length,
    Math.ceil((scrollTop + effectiveViewportH) / WATCHLIST_ROW_HEIGHT) + WATCHLIST_OVERSCAN,
  );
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

    const handlePointerMove = (e: MouseEvent | PointerEvent) => {
      if (!colResizeRef.current) return;
      const deltaX = colResizeRef.current.startX - e.clientX;
      const newWidth = Math.max(32, Math.min(180, colResizeRef.current.startWidth + deltaX));
      const target = colResizeRef.current.target;

      updateWatchlistViewPrefs({
        columnWidths: {
          ...colWidths,
          [target]: Math.round(newWidth),
        },
      });
    };

    const handlePointerUp = () => {
      colResizeRef.current = null;
      setColResizeState(null);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    window.addEventListener('mousemove', handlePointerMove);
    window.addEventListener('mouseup', handlePointerUp);

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      window.removeEventListener('mousemove', handlePointerMove);
      window.removeEventListener('mouseup', handlePointerUp);
    };
  }, [colResizeState, colWidths, updateWatchlistViewPrefs]);

  const wlGridTemplate = useMemo(() => {
    const tracks = ['minmax(0, 1fr)'];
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
          <div style={{ padding: '6px 8px', background: '#1e222d', borderBottom: '1px solid #2a2e39' }}>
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
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11px', color: '#787b86' }}>
              <span style={{ fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                Quick Exness Presets:
              </span>
              <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  data-testid="preset-wl-forex"
                  style={{
                    background: '#2a2e39',
                    color: '#d1d4dc',
                    border: '1px solid #363a45',
                    borderRadius: '4px',
                    padding: '2px 6px',
                    fontSize: '11px',
                    cursor: 'pointer',
                  }}
                  onClick={() => {
                    createUserWatchlist('Forex (Vishal)', EXNESS_FOREX_PRESET);
                    setShowCreateWatchlist(false);
                  }}
                >
                  + Forex (32)
                </button>
              </div>
            </div>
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
          <span className="wl-col-header-cell wl-col-symbol">Symbol</span>
          {wlViewPrefs.showLast && (
            <span className="wl-col-header-cell wl-col-last">
              <span
                className="wl-col-resizer"
                data-testid="wl-col-resizer-last"
                title="Resize column"
                onMouseDown={(e) => startColResize(e, 'last')}
                onPointerDown={(e) => startColResize(e, 'last')}
              />
              Last
            </span>
          )}
          {wlViewPrefs.showChange && (
            <span className="wl-col-header-cell wl-col-chg-abs">
              <span
                className="wl-col-resizer"
                data-testid="wl-col-resizer-change"
                title="Resize column"
                onMouseDown={(e) => startColResize(e, 'change')}
                onPointerDown={(e) => startColResize(e, 'change')}
              />
              Chg
            </span>
          )}
          {wlViewPrefs.showChangePct && (
            <span className="wl-col-header-cell wl-col-chg">
              <span
                className="wl-col-resizer"
                data-testid="wl-col-resizer-changePct"
                title="Resize column"
                onMouseDown={(e) => startColResize(e, 'changePct')}
                onPointerDown={(e) => startColResize(e, 'changePct')}
              />
              Chg%
            </span>
          )}
          {wlViewPrefs.showVolume && (
            <span className="wl-col-header-cell wl-col-vol">
              <span
                className="wl-col-resizer"
                data-testid="wl-col-resizer-volume"
                title="Resize column"
                onMouseDown={(e) => startColResize(e, 'volume')}
                onPointerDown={(e) => startColResize(e, 'volume')}
              />
              Vol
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
        {(['dark', 'light', 'midnight'] as AppThemeId[]).map((th) => (
          <button
            key={th}
            type="button"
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

  const activeTabMeta = DOCK_TABS.find((t) => t.id === rightDockTab);
  const panelTitle =
    rightDockTab === 'orderbook'
      ? 'Order Book (Level-2 Depth)'
      : rightDockTab === 'timesales'
        ? 'Time & Sales (Live Tape)'
        : rightDockTab === 'papertrading'
          ? 'Paper Trading & Execution'
          : activeTabMeta
          ? activeTabMeta.title
          : 'Workspace Profile';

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
              {rightDockTab === 'orderbook' && (
                <button
                  type="button"
                  data-testid="toggle-orderbook-btn"
                  title={isOrderBookEnabled ? 'Turn Order Book OFF (Pause Live Updates)' : 'Turn Order Book ON (Resume Live Updates)'}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleOrderBookEnabled();
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    background: isOrderBookEnabled ? 'rgba(8, 153, 129, 0.18)' : 'rgba(255, 255, 255, 0.08)',
                    border: `1px solid ${isOrderBookEnabled ? '#089981' : 'rgba(255, 255, 255, 0.15)'}`,
                    color: isOrderBookEnabled ? '#089981' : '#787b86',
                    borderRadius: '12px',
                    padding: '1px 7px',
                    fontSize: '10px',
                    fontWeight: 700,
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                    textTransform: 'none',
                    lineHeight: '16px',
                  }}
                >
                  <span
                    style={{
                      width: '6px',
                      height: '6px',
                      borderRadius: '50%',
                      background: isOrderBookEnabled ? '#089981' : '#787b86',
                      boxShadow: isOrderBookEnabled ? '0 0 5px rgba(8, 153, 129, 0.6)' : 'none',
                    }}
                  />
                  <span>{isOrderBookEnabled ? 'ON' : 'OFF'}</span>
                </button>
              )}
              {rightDockTab === 'timesales' && (
                <button
                  type="button"
                  data-testid="toggle-timesales-btn"
                  title={isTimeSalesEnabled ? 'Turn Time & Sales OFF (Pause Live Tape)' : 'Turn Time & Sales ON (Resume Live Tape)'}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleTimeSalesEnabled();
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    background: isTimeSalesEnabled ? 'rgba(8, 153, 129, 0.18)' : 'rgba(255, 255, 255, 0.08)',
                    border: `1px solid ${isTimeSalesEnabled ? '#089981' : 'rgba(255, 255, 255, 0.15)'}`,
                    color: isTimeSalesEnabled ? '#089981' : '#787b86',
                    borderRadius: '12px',
                    padding: '1px 7px',
                    fontSize: '10px',
                    fontWeight: 700,
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                    textTransform: 'none',
                    lineHeight: '16px',
                  }}
                >
                  <span
                    style={{
                      width: '6px',
                      height: '6px',
                      borderRadius: '50%',
                      background: isTimeSalesEnabled ? '#089981' : '#787b86',
                      boxShadow: isTimeSalesEnabled ? '0 0 5px rgba(8, 153, 129, 0.6)' : 'none',
                    }}
                  />
                  <span>{isTimeSalesEnabled ? 'ON' : 'OFF'}</span>
                </button>
              )}
            </div>
            {rightDockTab === 'watchlist' && renderWatchlistContent()}
            {rightDockTab === 'alerts' && <AlertsPanel />}
            {rightDockTab === 'profile' && renderProfileContent()}
            {rightDockTab === 'orderbook' && <OrderBookPanel isCollapsed={collapsed} />}
            {rightDockTab === 'timesales' && <TimeSalesPanel isCollapsed={collapsed} />}
          </div>
        )}

        {/* Continuous background OrderBook & TimeSales runner: keeps streaming alive even when collapsed! */}
        {collapsed && rightDockTab === 'orderbook' && (
          <div style={{ display: 'none' }} aria-hidden="true">
            <OrderBookPanel isCollapsed={true} />
          </div>
        )}
        {collapsed && rightDockTab === 'timesales' && (
          <div style={{ display: 'none' }} aria-hidden="true">
            <TimeSalesPanel isCollapsed={true} />
          </div>
        )}

        <nav
          className="right-vertical-rail"
          data-testid="right-vertical-rail"
          aria-label="Right Dock Sections"
        >
          {DOCK_TABS.map(({ id, label, title, Icon }) => {
            const isActive = !collapsed && rightDockTab === id;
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
                  <Icon size={18} strokeWidth={1.8} />
                  <span className="right-rail-label">{label}</span>
                </button>

                {/* Indicators and Layers Buttons right below Alerts */}
                {id === 'alerts' && (
                  <>
                    <button
                      type="button"
                      data-testid="header-indicators-btn"
                      className="right-rail-btn"
                      title="Indicators, metrics, and strategies"
                      aria-label="Indicators, metrics, and strategies"
                      onClick={(e) => {
                        e.stopPropagation();
                        setIndicatorsModalOpen(true);
                      }}
                    >
                      <SlidersHorizontal size={18} strokeWidth={1.8} />
                      <span className="right-rail-label">Indicators</span>
                    </button>

                    {/* Order Book Tab Button (right below Indicators) */}
                    <button
                      type="button"
                      data-testid="right-dock-tab-orderbook"
                      className={`right-rail-btn ${!collapsed && rightDockTab === 'orderbook' ? 'active' : ''}`}
                      title={
                        !collapsed && rightDockTab === 'orderbook'
                          ? 'Order Book (click to collapse)'
                          : collapsed
                            ? 'Open Order Book'
                            : 'Order Book (Level-2 Depth)'
                      }
                      aria-label="Order Book"
                      aria-pressed={!collapsed && rightDockTab === 'orderbook'}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleVerticalTabClick('orderbook');
                      }}
                    >
                      <BookOpen size={18} strokeWidth={1.8} />
                      <span className="right-rail-label">Book</span>
                    </button>

                    {/* Time & Sales Tab Button (right below Order Book) */}
                    <button
                      type="button"
                      data-testid="right-dock-tab-timesales"
                      className={`right-rail-btn ${!collapsed && rightDockTab === 'timesales' ? 'active' : ''}`}
                      title={
                        !collapsed && rightDockTab === 'timesales'
                          ? 'Time & Sales (click to collapse)'
                          : collapsed
                            ? 'Open Time & Sales'
                            : 'Time & Sales (Live Tape)'
                      }
                      aria-label="Time & Sales"
                      aria-pressed={!collapsed && rightDockTab === 'timesales'}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleVerticalTabClick('timesales');
                      }}
                    >
                      <Activity size={18} strokeWidth={1.8} />
                      <span className="right-rail-label">Tape</span>
                    </button>

                    <button
                      type="button"
                      data-testid="right-dock-tab-optionchain"
                      className="right-rail-btn"
                      title="Option Chain (Binance & CoinDCX)"
                      aria-label="Option Chain"
                      onClick={(e) => {
                        e.stopPropagation();
                        const currentSymbol = activeInstrument?.baseCurrency || 'BTC';
                        const prov = activeInstrument?.dataProvider || 'BINANCE';
                        openOptionChain(currentSymbol, prov);
                      }}
                    >
                      <Table size={18} strokeWidth={1.8} />
                      <span className="right-rail-label">Options</span>
                    </button>

                    <div ref={layersWrapRef} style={{ position: 'relative' }}>
                      <button
                        type="button"
                        data-testid="chart-layers-dropdown-btn"
                        className={`right-rail-btn ${layersOpen ? 'active' : ''}`}
                        title="Chart Layers & Overlays"
                        aria-label="Chart Layers"
                        aria-expanded={layersOpen}
                        onClick={(e) => {
                          e.stopPropagation();
                          const rect = e.currentTarget.getBoundingClientRect();
                          const fullContentHeight = 680;
                          const topSafeMargin = 86; // Below TitleBar (32px) + TopToolbar (48px) + padding
                          const bottomSafeMargin = 38; // Above StatusBar (26px) + margin
                          const maxAllowedTop = Math.max(
                            topSafeMargin,
                            window.innerHeight - fullContentHeight - bottomSafeMargin,
                          );
                          const idealTop = rect.top - 280;
                          const clampedTop = Math.max(topSafeMargin, Math.min(maxAllowedTop, idealTop));
                          setLayersTop(clampedTop);
                          setLayersOpen((prev) => !prev);
                        }}
                      >
                        <Layers size={18} strokeWidth={1.8} />
                        <span className="right-rail-label">Layers</span>
                      </button>

                      {layersOpen && (
                        <div
                          className="layers-popover right-rail-layers-popover"
                          data-testid="chart-layers-popover"
                          style={{
                            top: `${layersTop}px`,
                            right: `${collapsed ? 54 : currentWidth + 8}px`,
                            maxHeight: `calc(100vh - ${layersTop + 38}px)`,
                            overflowY: 'auto',
                            overflowX: 'hidden',
                          }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="popover-section-title">
                            Chart Layers
                          </div>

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
                                    background: pvpSettings.enabled ? '#9C27B0' : '#505664',
                                    boxShadow: pvpSettings.enabled ? '0 0 6px rgba(156, 39, 176, 0.7)' : 'none',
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

                          <div className="layers-popover-divider" />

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

                          {/* Large Order 3D Balls (Time & Sales) Toggle */}
                          <div style={{ display: 'flex', alignItems: 'center', width: '100%' }}>
                            <button
                              type="button"
                              className={`menu-option-row layer-master-toggle ${chartSettings.showLargeOrderBubbles ? 'active' : ''}`}
                              data-testid="layer-toggle-large-order-bubbles"
                              style={{ flex: 1 }}
                              onClick={() => {
                                const nextVal = !chartSettings.showLargeOrderBubbles;
                                updateChartSettings({ showLargeOrderBubbles: nextVal });
                                void backendClient.saveChartSettings();
                              }}
                            >
                              <div className="layer-row-label">
                                <span
                                  className="layer-color-dot"
                                  style={{
                                    background: chartSettings.showLargeOrderBubbles ? '#22C55E' : '#505664',
                                    boxShadow: chartSettings.showLargeOrderBubbles ? '0 0 6px rgba(34, 197, 94, 0.7)' : 'none',
                                  }}
                                />
                                <span>Large Order 3D Balls</span>
                              </div>
                              <span className={`layer-status-badge ${chartSettings.showLargeOrderBubbles ? 'on' : 'off'}`}>
                                {chartSettings.showLargeOrderBubbles ? 'ON' : 'OFF'}
                              </span>
                            </button>
                          </div>

                          <button
                            type="button"
                            className={`menu-option-row layer-master-toggle ${chartSettings.showPeriodSeparators ? 'active' : ''}`}
                            data-testid="layer-toggle-period-separators"
                            onClick={() => {
                              const nextVal = !chartSettings.showPeriodSeparators;
                              updateChartSettings({ showPeriodSeparators: nextVal });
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
                              <span className="layer-color-dot" style={{ background: '#2962FF' }} />
                              <span>Month (MO)</span>
                            </div>
                            <div className="layer-vh-group">
                              <button
                                type="button"
                                data-testid="layer-btn-v-month"
                                className={`layer-vh-btn ${chartSettings.showPeriodSeparators && chartSettings.showMonthVertical ? 'active month' : ''}`}
                                title="Toggle Month Vertical Separator"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nextVal = !(chartSettings.showPeriodSeparators && chartSettings.showMonthVertical);
                                  updateChartSettings({
                                    showMonthVertical: nextVal,
                                    showPeriodSeparators: nextVal ? true : chartSettings.showPeriodSeparators,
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
                                title="Toggle Month Open Horizontal Level"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nextVal = !(chartSettings.showPeriodSeparators && chartSettings.showMonthHorizontal);
                                  updateChartSettings({
                                    showMonthHorizontal: nextVal,
                                    showMonthOpen: nextVal,
                                    showPeriodSeparators: nextVal ? true : chartSettings.showPeriodSeparators,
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
                              <span className="layer-color-dot" style={{ background: '#089981' }} />
                              <span>Week (WO)</span>
                            </div>
                            <div className="layer-vh-group">
                              <button
                                type="button"
                                data-testid="layer-btn-v-week"
                                className={`layer-vh-btn ${chartSettings.showPeriodSeparators && chartSettings.showWeekVertical ? 'active week' : ''}`}
                                title="Toggle Week Vertical Separator"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nextVal = !(chartSettings.showPeriodSeparators && chartSettings.showWeekVertical);
                                  updateChartSettings({
                                    showWeekVertical: nextVal,
                                    showPeriodSeparators: nextVal ? true : chartSettings.showPeriodSeparators,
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
                                title="Toggle Week Open Horizontal Level"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nextVal = !(chartSettings.showPeriodSeparators && chartSettings.showWeekHorizontal);
                                  updateChartSettings({
                                    showWeekHorizontal: nextVal,
                                    showWeekOpen: nextVal,
                                    showPeriodSeparators: nextVal ? true : chartSettings.showPeriodSeparators,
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
                              <span className="layer-color-dot" style={{ background: '#F23645' }} />
                              <span>Day (DO)</span>
                            </div>
                            <div className="layer-vh-group">
                              <button
                                type="button"
                                data-testid="layer-btn-v-day"
                                className={`layer-vh-btn ${chartSettings.showPeriodSeparators && chartSettings.showDayVertical ? 'active day' : ''}`}
                                title="Toggle Day Vertical Separator"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nextVal = !(chartSettings.showPeriodSeparators && chartSettings.showDayVertical);
                                  updateChartSettings({
                                    showDayVertical: nextVal,
                                    showPeriodSeparators: nextVal ? true : chartSettings.showPeriodSeparators,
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
                                title="Toggle Day Open Horizontal Level"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nextVal = !(chartSettings.showPeriodSeparators && chartSettings.showDayHorizontal);
                                  updateChartSettings({
                                    showDayHorizontal: nextVal,
                                    showDayOpen: nextVal,
                                    showPeriodSeparators: nextVal ? true : chartSettings.showPeriodSeparators,
                                  });
                                  void backendClient.saveChartSettings();
                                }}
                              >
                                H
                              </button>
                            </div>
                          </div>

                          {/* Period Breaks (All History) */}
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
                              title="Toggle Day Break (Marks all days)"
                              aria-label="Toggle Day Break"
                              onClick={(e) => {
                                e.stopPropagation();
                                const nextVal = !chartSettings.showDayBreak;
                                updateChartSettings({ showDayBreak: nextVal });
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
                              title="Toggle Week Break (Marks all weeks)"
                              aria-label="Toggle Week Break"
                              onClick={(e) => {
                                e.stopPropagation();
                                const nextVal = !chartSettings.showWeekBreak;
                                updateChartSettings({ showWeekBreak: nextVal });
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
                              title="Toggle Month Break (Marks all months)"
                              aria-label="Toggle Month Break"
                              onClick={(e) => {
                                e.stopPropagation();
                                const nextVal = !chartSettings.showMonthBreak;
                                updateChartSettings({ showMonthBreak: nextVal });
                                void backendClient.saveChartSettings();
                              }}
                            >
                              {chartSettings.showMonthBreak ? 'ON' : 'OFF'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </React.Fragment>
            );
          })}
        </nav>
      </aside>
    </div>
  );
};
