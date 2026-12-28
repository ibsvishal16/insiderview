import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BrushToolIcon,
  CrosshairToolIcon,
  CursorToolIcon,
  DateRangeToolIcon,
  DrawLockToolIcon,
  FibBarsToolIcon,
  FRVPToolIcon,
  FRVDTToolIcon,
  AVPToolIcon,
  AVWAPToolIcon,
  HideDrawingsToolIcon,
  HLineToolIcon,
  HRayToolIcon,
  LockDrawingsToolIcon,
  LongPositionToolIcon,
  MagnetToolIcon,
  MeasureRulerToolIcon,
  PathToolIcon,
  PriceRangeToolIcon,
  RayToolIcon,
  RectangleToolIcon,
  ShortPositionToolIcon,
  SmileyToolIcon,
  TextToolIcon,
  TrashToolIcon,
  TrendLineToolIcon,
  UnlockDrawingsToolIcon,
  VLineToolIcon,
  ZoomInToolIcon,
  type DrawingToolItemMeta,
} from './DrawingToolIcons';
import type { DrawingToolId } from '../../chart-engine';
import { useAppStore } from '../../store/useAppStore';
import { ChevronLeft, ChevronRight, Star } from 'lucide-react';

const LEFT_BAR_COLLAPSED_KEY = 'insiderview_left_bar_collapsed_v1';

const ICON_SIZE = 26;
const STROKE_WIDTH = 1.25;

const TRADING_STICKERS = [
  { emoji: '🎯', label: 'Target / TP' },
  { emoji: '🛑', label: 'Stop Loss / Invalidation' },
  { emoji: '🚀', label: 'Breakout / Momentum' },
  { emoji: '💰', label: 'Profit / Cash' },
  { emoji: '🔥', label: 'High Volume Spike' },
  { emoji: '⚠️', label: 'Warning / Risk' },
  { emoji: '📈', label: 'Uptrend / Higher High' },
  { emoji: '📉', label: 'Downtrend / Lower Low' },
  { emoji: '🐂', label: 'Bullish Bias' },
  { emoji: '🐻', label: 'Bearish Bias' },
  { emoji: '💎', label: 'Key Support / Value' },
  { emoji: '⚡', label: 'Fast Scalp Trigger' },
];

export const LeftDrawingBar: React.FC = () => {
  const barRef = useRef<HTMLElement | null>(null);

  // Collapsible Left Drawing Bar (frees +40px horizontal charting width on demand; Alt+L shortcut)
  const [isBarCollapsed, setIsBarCollapsed] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem(LEFT_BAR_COLLAPSED_KEY) === '1';
    } catch {
      return false;
    }
  });

  const toggleLeftBarCollapsed = () => {
    setIsBarCollapsed((prev) => {
      const next = !prev;
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(LEFT_BAR_COLLAPSED_KEY, next ? '1' : '0');
        }
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== 'l') return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      e.preventDefault();
      toggleLeftBarCollapsed();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Active flyout states
  const [crosshairMenuOpen, setCrosshairMenuOpen] = useState(false);
  const [linesMenuOpen, setLinesMenuOpen] = useState(false);
  const [shapesMenuOpen, setShapesMenuOpen] = useState(false);
  const [posMenuOpen, setPosMenuOpen] = useState(false);
  const [brushTextMenuOpen, setBrushTextMenuOpen] = useState(false);
  const [iconsMenuOpen, setIconsMenuOpen] = useState(false);
  const [deleteMenuOpen, setDeleteMenuOpen] = useState(false);

  // Active tool selections per group
  const [lastCursorTool, setLastCursorTool] = useState<DrawingToolId>('crosshair');
  const [lastLineTool, setLastLineTool] = useState<DrawingToolId>('trendline');
  const [lastPosTool, setLastPosTool] = useState<DrawingToolId>('longPosition');
  const [lastShapeTool, setLastShapeTool] = useState<DrawingToolId>('rectangle');

  const activeDrawingTool = useAppStore((s) => s.activeDrawingTool);
  const drawModeLocked = useAppStore((s) => s.drawModeLocked);
  const toggleDrawModeLocked = useAppStore((s) => s.toggleDrawModeLocked);
  const setActiveSticker = useAppStore((s) => s.setActiveSticker);
  const triggerChartZoom = useAppStore((s) => s.triggerChartZoom);
  const favoriteDrawingTools = useAppStore((s) => s.favoriteDrawingTools);
  const showFavoriteBar = useAppStore((s) => s.showFavoriteBar);
  const magnetEnabled = useAppStore((s) => s.magnetEnabled);
  const magnetMode = useAppStore((s) => s.magnetMode);
  const drawingsLocked = useAppStore((s) => s.drawingsLocked);
  const drawingsHidden = useAppStore((s) => s.drawingsHidden);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const drawings = useAppStore((s) => s.drawings);
  const selectedDrawingId = useAppStore((s) => s.selectedDrawingId);
  const indicators = useAppStore((s) => s.indicators);
  const volumeProfileSettings = useAppStore((s) => s.volumeProfileSettings);
  const svpSettings = useAppStore((s) => s.svpSettings);
  const pvpSettings = useAppStore((s) => s.pvpSettings);
  const volumeBubbleSettings = useAppStore((s) => s.volumeBubbleSettings);
  const vdpSettings = useAppStore((s) => s.vdpSettings);
  const vdtProfileSettings = useAppStore((s) => s.vdtProfileSettings);
  const liquidityRadarSettings = useAppStore((s) => s.liquidityRadarSettings);
  const fiftyTwoWeekSettings = useAppStore((s) => s.fiftyTwoWeekSettings);
  const cprPivotsSettings = useAppStore((s) => s.cprPivotsSettings);
  const prevHighLowSettings = useAppStore((s) => s.prevHighLowSettings);
  const orbSettings = useAppStore((s) => s.orbSettings);
  const bosChochSettings = useAppStore((s) => s.bosChochSettings);
  const fvgSettings = useAppStore((s) => s.fvgSettings);
  const obEqhlSettings = useAppStore((s) => s.obEqhlSettings);
  const autoSrSettings = useAppStore((s) => s.autoSrSettings);
  const autoFibSettings = useAppStore((s) => s.autoFibSettings);
  const candlePatternsSettings = useAppStore((s) => s.candlePatternsSettings);
  const linRegChannelSettings = useAppStore((s) => s.linRegChannelSettings);
  const zigZagSettings = useAppStore((s) => s.zigZagSettings);
  const isMarketProfileActive = useAppStore((s) => s.isMarketProfileActive);
  const orderflowMarkersSettings = useAppStore((s) => s.orderflowMarkersSettings);
  const compareEnabled = useAppStore((s) => s.compareOverlayConfig.enabled);
  const hasPythonOverlaysOrMarkers = useAppStore(
    (s) => s.activePythonOverlays.length > 0 || s.activePythonMarkers.length > 0,
  );
  const showOiLevels = useAppStore((s) => Boolean(s.chartSettings.showOiLevels));
  const showGexLevels = useAppStore((s) => Boolean(s.chartSettings.showGexLevels));
  const showVolume = useAppStore((s) => Boolean(s.chartSettings.showVolume));
  const showBarFootprintOverlay = useAppStore((s) => Boolean(s.chartSettings.orderflowBarFootprintOverlay));

  const currentInstrumentKey = selectedInstrumentId || (selectedSymbol ? `SYM:${selectedSymbol}` : undefined);

  const activeChartDrawings = useMemo(() => {
    return drawings.filter((d) => {
      const dInst = d.instrumentId?.toUpperCase();
      const dSym = (d as any).symbol?.toUpperCase();
      const curInst = currentInstrumentKey?.toUpperCase();
      const selSym = selectedSymbol?.toUpperCase();
      const selId = selectedInstrumentId?.toUpperCase();

      if (curInst && (dInst === curInst || dSym === curInst)) return true;
      if (selSym && (dInst === selSym || dSym === selSym)) return true;
      if (selId && (dInst === selId || dSym === selId)) return true;
      if (selSym && dInst?.replace(/^SYM:/i, '') === selSym.replace(/^SYM:/i, '')) return true;
      if (selId && dInst?.replace(/^SYM:/i, '') === selId.replace(/^SYM:/i, '')) return true;
      if (selSym && dInst?.replace(/^OPTION:/i, '') === selSym.replace(/^OPTION:/i, '')) return true;
      return false;
    });
  }, [drawings, currentInstrumentKey, selectedSymbol, selectedInstrumentId]);

  const hasAnyOrderflowOrProfileIndicator =
    volumeProfileSettings.enabled ||
    svpSettings.enabled ||
    pvpSettings.enabled ||
    volumeBubbleSettings.enabled ||
    vdpSettings.enabled ||
    vdtProfileSettings.enabled ||
    liquidityRadarSettings.enabled ||
    fiftyTwoWeekSettings.enabled ||
    cprPivotsSettings.enabled ||
    prevHighLowSettings.enabled ||
    orbSettings.enabled ||
    bosChochSettings.enabled ||
    fvgSettings.enabled ||
    obEqhlSettings.enabled ||
    autoSrSettings.enabled ||
    autoFibSettings.enabled ||
    candlePatternsSettings.enabled ||
    linRegChannelSettings.enabled ||
    zigZagSettings.enabled ||
    isMarketProfileActive ||
    showOiLevels ||
    showGexLevels ||
    showVolume ||
    showBarFootprintOverlay ||
    compareEnabled ||
    hasPythonOverlaysOrMarkers ||
    orderflowMarkersSettings.sweepMarkersEnabled ||
    orderflowMarkersSettings.divergenceMarkersEnabled ||
    orderflowMarkersSettings.speedBurstEnabled ||
    orderflowMarkersSettings.hvnProfileEnabled ||
    orderflowMarkersSettings.imbalanceLevelsEnabled ||
    orderflowMarkersSettings.heavyAbsorptionEnabled;

  const hasDeletableItems =
    activeChartDrawings.length > 0 ||
    drawings.length > 0 ||
    indicators.length > 0 ||
    hasAnyOrderflowOrProfileIndicator;

  const setActiveDrawingTool = useAppStore((s) => s.setActiveDrawingTool);
  const toggleFavoriteDrawingTool = useAppStore((s) => s.toggleFavoriteDrawingTool);
  const toggleShowFavoriteBar = useAppStore((s) => s.toggleShowFavoriteBar);
  const toggleMagnet = useAppStore((s) => s.toggleMagnet);
  const setMagnetMode = useAppStore((s) => s.setMagnetMode);
  const toggleDrawingsLocked = useAppStore((s) => s.toggleDrawingsLocked);
  const toggleDrawingsHidden = useAppStore((s) => s.toggleDrawingsHidden);
  const clearDrawings = useAppStore((s) => s.clearDrawings);
  const clearAllIndicators = useAppStore((s) => s.clearAllIndicators);
  const removeDrawing = useAppStore((s) => s.removeDrawing);
  const setSelectedIndicatorId = useAppStore((s) => s.setSelectedIndicatorId);
  const setSelectedDrawingId = useAppStore((s) => s.setSelectedDrawingId);

  const closeAllMenus = () => {
    setCrosshairMenuOpen(false);
    setLinesMenuOpen(false);
    setShapesMenuOpen(false);
    setPosMenuOpen(false);
    setBrushTextMenuOpen(false);
    setIconsMenuOpen(false);
    setDeleteMenuOpen(false);
  };

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        closeAllMenus();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeAllMenus();
      }
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const selectedDrawingObj = useMemo(
    () => (selectedDrawingId ? drawings.find((d) => d.id === selectedDrawingId) ?? null : null),
    [drawings, selectedDrawingId],
  );
  const isSelectedDrawingLocked = Boolean(drawingsLocked || selectedDrawingObj?.locked);

  // 1. Crosshairs
  const crosshairTools: DrawingToolItemMeta[] = [
    { id: 'crosshair', label: 'Crosshair', Icon: CrosshairToolIcon },
    { id: 'cursor', label: 'Dot / Arrow (Hide Crosshair)', Icon: CursorToolIcon },
  ];
  const isCrosshairActive = activeDrawingTool === 'crosshair' || activeDrawingTool === 'cursor';
  const currentCursorTool =
    crosshairTools.find((t) => t.id === (isCrosshairActive ? activeDrawingTool : lastCursorTool)) ??
    crosshairTools[0];
  const ActiveCursorIcon = currentCursorTool.Icon;

  // 2. Lines
  const lineTools: DrawingToolItemMeta[] = [
    { id: 'trendline', label: 'Trend Line', Icon: TrendLineToolIcon },
    { id: 'ray', label: 'Ray', Icon: RayToolIcon },
    { id: 'hray', label: 'Horizontal Ray', Icon: HRayToolIcon },
    { id: 'hline', label: 'Horizontal Line', Icon: HLineToolIcon },
    { id: 'vline', label: 'Vertical Line', Icon: VLineToolIcon },
  ];
  const isLineActive = lineTools.some((t) => t.id === activeDrawingTool);
  const currentLineTool = lineTools.find((t) => t.id === (isLineActive ? activeDrawingTool : lastLineTool)) ?? lineTools[0];
  const ActiveLineIcon = currentLineTool.Icon;

  // 3. Gann & Fib
  const isFibActive = activeDrawingTool === 'fibRetracement';

  // 4. Geometric Shapes
  const shapeTools: DrawingToolItemMeta[] = [
    { id: 'rectangle', label: 'Rectangle', Icon: RectangleToolIcon },
    { id: 'path', label: 'Path', Icon: PathToolIcon },
  ];
  const isShapeActive = shapeTools.some((t) => t.id === activeDrawingTool);
  const currentShapeTool = shapeTools.find((t) => t.id === (isShapeActive ? activeDrawingTool : lastShapeTool)) ?? shapeTools[0];
  const ActiveShapeIcon = currentShapeTool.Icon;

  // 5. Prediction & Measurement / Trade Position
  const posTools: DrawingToolItemMeta[] = [
    { id: 'frvp', label: 'Fixed Range Profile (Volume & Delta)', Icon: FRVPToolIcon },
    { id: 'frvdt', label: 'Fixed Range V·D·T Profile (Vol · Delta · Time)', Icon: FRVDTToolIcon },
    { id: 'avp', label: 'Anchored Profile (Volume & Delta)', Icon: AVPToolIcon },
    { id: 'avwap', label: 'Anchored VWAP (±σ Bands)', Icon: AVWAPToolIcon },
    { id: 'longPosition', label: 'Long Position', Icon: LongPositionToolIcon },
    { id: 'shortPosition', label: 'Short Position', Icon: ShortPositionToolIcon },
    { id: 'measure', label: 'Price Range', Icon: PriceRangeToolIcon },
    { id: 'dateRange', label: 'Date Range', Icon: DateRangeToolIcon },
    { id: 'path', label: 'Path', Icon: PathToolIcon },
  ];
  const isPosActive =
    !isShapeActive &&
    activeDrawingTool !== 'measure' &&
    posTools.some((t) => t.id === activeDrawingTool);
  const currentPosTool = posTools.find((t) => t.id === (isPosActive ? activeDrawingTool : lastPosTool)) ?? posTools[0];
  const ActivePosIcon = currentPosTool.Icon;

  // 6. Brush & Text
  const brushTextTools: DrawingToolItemMeta[] = [
    { id: 'brush', label: 'Brush', Icon: BrushToolIcon },
    { id: 'text', label: 'Text', Icon: TextToolIcon },
  ];
  const isBrushTextActive = activeDrawingTool === 'brush';

  // Flyout item renderer with favorite star
  const renderFlyoutList = (
    items: DrawingToolItemMeta[],
    onSelect: (id: DrawingToolId) => void,
    testIdPrefix: string,
    favPrefix?: string,
  ) => (
    items.map(({ id, label, Icon }) => {
      const isFav = favoriteDrawingTools.includes(id);
      const isSelected = activeDrawingTool === id;
      return (
        <div key={id} className={`flyout-item-row ${isSelected ? 'active' : ''}`}>
          <button
            type="button"
            className="flyout-item-main"
            data-testid={`${testIdPrefix}-${id}`}
            onClick={() => {
              onSelect(id);
              setActiveDrawingTool(id);
              closeAllMenus();
            }}
          >
            <Icon size={17} strokeWidth={STROKE_WIDTH} />
            <span>{label}</span>
          </button>
          <button
            type="button"
            className={`menu-star-btn ${isFav ? 'fav' : ''}`}
            data-testid={favPrefix ? `${favPrefix}-${id}` : `drawing-fav-btn-${id}`}
            onClick={() => toggleFavoriteDrawingTool(id)}
            aria-label={`Favorite ${label}`}
          >
            <Star
              size={12}
              strokeWidth={1.25}
              fill={isFav ? '#F59E0B' : 'none'}
              color={isFav ? '#F59E0B' : 'currentColor'}
            />
          </button>
        </div>
      );
    })
  );

  if (isBarCollapsed) {
    return (
      <div
        className="left-toolbar-collapsed-anchor"
        data-testid="left-drawing-toolbar-collapsed"
        style={{
          position: 'relative',
          width: 0,
          flexShrink: 0,
          zIndex: 65,
        }}
      >
        <button
          type="button"
          data-testid="left-toolbar-expand-btn"
          aria-label="Show Drawing Toolbar"
          title="Show Drawing Toolbar (Alt+L)"
          onClick={toggleLeftBarCollapsed}
          style={{
            position: 'absolute',
            left: 0,
            bottom: 14,
            width: 16,
            height: 34,
            borderRadius: '0 6px 6px 0',
            border: '1px solid var(--border-subtle)',
            borderLeft: 'none',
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
          <ChevronRight size={13} strokeWidth={2} />
        </button>
      </div>
    );
  }

  return (
    <aside
      ref={barRef}
      className="left-toolbar"
      data-testid="left-drawing-toolbar"
      aria-label="Drawing Tools Toolbar"
    >
      {/* 1. Pointer / Crosshair */}
      <div className={`tool-btn-wrap has-submenu ${crosshairMenuOpen ? 'menu-open' : ''}`}>
        <button
          type="button"
          className={`tool-icon-btn ${isCrosshairActive ? 'active' : ''}`}
          data-testid="drawing-tool-crosshair"
          title={currentCursorTool.label}
          aria-label={currentCursorTool.label}
          onClick={() => setActiveDrawingTool(currentCursorTool.id)}
        >
          <ActiveCursorIcon size={ICON_SIZE} strokeWidth={STROKE_WIDTH} />
        </button>
        <button
          type="button"
          className={`tool-corner-arrow ${crosshairMenuOpen ? 'open' : ''}`}
          data-testid="drawing-tool-crosshair-trigger"
          title="More cursor tools"
          aria-label="More cursor tools"
          aria-expanded={crosshairMenuOpen}
          onClick={(e) => {
            e.stopPropagation();
            const next = !crosshairMenuOpen;
            closeAllMenus();
            setCrosshairMenuOpen(next);
          }}
        >
          <svg width="8" height="8" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path d="M3.2 2 L6.8 5 L3.2 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>

        {crosshairMenuOpen && (
          <div className="drawing-flyout-menu" data-testid="drawing-crosshair-menu">
            <div className="popover-section-title">Cursors</div>
            {renderFlyoutList(crosshairTools, (id) => setLastCursorTool(id), 'drawing-cursor-option')}
          </div>
        )}
      </div>

      {/* 2. Trend Lines Group */}
      <div className={`tool-btn-wrap has-submenu ${linesMenuOpen ? 'menu-open' : ''}`}>
        <button
          type="button"
          className={`tool-icon-btn ${isLineActive ? 'active' : ''}`}
          data-testid={`drawing-tool-${currentLineTool.id}`}
          title={currentLineTool.label}
          aria-label={currentLineTool.label}
          onClick={() => setActiveDrawingTool(currentLineTool.id)}
        >
          <ActiveLineIcon size={ICON_SIZE} strokeWidth={STROKE_WIDTH} />
        </button>
        <button
          type="button"
          className={`tool-corner-arrow tool-sub-caret ${linesMenuOpen ? 'open' : ''}`}
          data-testid="drawing-tool-lines-trigger"
          title="More trend line tools"
          aria-label="More trend line tools"
          aria-expanded={linesMenuOpen}
          onClick={(e) => {
            e.stopPropagation();
            const next = !linesMenuOpen;
            closeAllMenus();
            setLinesMenuOpen(next);
          }}
        >
          <svg width="8" height="8" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path d="M3.2 2 L6.8 5 L3.2 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>

        {linesMenuOpen && (
          <div className="drawing-flyout-menu" data-testid="drawing-lines-menu">
            <div className="popover-section-title">Lines</div>
            {renderFlyoutList(lineTools, (id) => setLastLineTool(id), 'drawing-line-option', 'drawing-line-fav')}
          </div>
        )}
      </div>

      {/* 3. Gann & Fibonacci */}
      <div className="tool-btn-wrap" style={{ position: 'relative' }}>
        <button
          type="button"
          className={`tool-icon-btn ${isFibActive ? 'active' : ''}`}
          data-testid="drawing-tool-fibRetracement"
          title="Fibonacci Retracement"
          aria-label="Fibonacci Retracement"
          onClick={() => setActiveDrawingTool('fibRetracement')}
        >
          <FibBarsToolIcon size={ICON_SIZE} strokeWidth={STROKE_WIDTH} />
        </button>
        <button
          type="button"
          data-testid="drawing-tool-fav-fibRetracement"
          className="sr-only"
          style={{ position: 'absolute', width: 0, height: 0, opacity: 0, pointerEvents: 'auto' }}
          onClick={() => toggleFavoriteDrawingTool('fibRetracement')}
          aria-label="Favorite Fibonacci Retracement"
        />
      </div>

      {/* 4. Geometric Shapes (Rectangle / Path) */}
      <div className={`tool-btn-wrap has-submenu ${shapesMenuOpen ? 'menu-open' : ''}`}>
        <button
          type="button"
          className={`tool-icon-btn ${isShapeActive ? 'active' : ''}`}
          data-testid={`drawing-tool-${currentShapeTool.id}`}
          title={currentShapeTool.label}
          aria-label={currentShapeTool.label}
          onClick={() => setActiveDrawingTool(currentShapeTool.id)}
        >
          <ActiveShapeIcon size={ICON_SIZE} strokeWidth={STROKE_WIDTH} />
        </button>
        <button
          type="button"
          className={`tool-corner-arrow ${shapesMenuOpen ? 'open' : ''}`}
          data-testid="drawing-tool-shapes-trigger"
          title="More geometric shapes"
          aria-label="More geometric shapes"
          aria-expanded={shapesMenuOpen}
          onClick={(e) => {
            e.stopPropagation();
            const next = !shapesMenuOpen;
            closeAllMenus();
            setShapesMenuOpen(next);
          }}
        >
          <svg width="8" height="8" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path d="M3.2 2 L6.8 5 L3.2 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>

        {shapesMenuOpen && (
          <div className="drawing-flyout-menu" data-testid="drawing-shapes-menu">
            <div className="popover-section-title">Geometric Shapes</div>
            {renderFlyoutList(shapeTools, (id) => setLastShapeTool(id), 'drawing-shape-option', 'drawing-shape-fav')}
          </div>
        )}
      </div>

      {/* 5. Prediction & Measurement / Trade Position & Volume Profile */}
      <div className={`tool-btn-wrap has-submenu ${posMenuOpen ? 'menu-open' : ''}`}>
        <button
          type="button"
          className={`tool-icon-btn ${isPosActive ? 'active' : ''}`}
          data-testid={`drawing-tool-${currentPosTool.id}`}
          title={currentPosTool.label}
          aria-label={currentPosTool.label}
          onClick={() => setActiveDrawingTool(currentPosTool.id)}
        >
          <ActivePosIcon size={ICON_SIZE} strokeWidth={STROKE_WIDTH} />
        </button>
        <button
          type="button"
          className={`tool-corner-arrow tool-sub-caret ${posMenuOpen ? 'open' : ''}`}
          data-testid="drawing-tool-pos-trigger"
          title="More prediction & measurement tools"
          aria-label="More prediction & measurement tools"
          aria-expanded={posMenuOpen}
          onClick={(e) => {
            e.stopPropagation();
            const next = !posMenuOpen;
            closeAllMenus();
            setPosMenuOpen(next);
          }}
        >
          <svg width="8" height="8" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path d="M3.2 2 L6.8 5 L3.2 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>

        {posMenuOpen && (
          <div className="drawing-flyout-menu" data-testid="drawing-pos-menu">
            <div className="popover-section-title">Prediction & Measurement</div>
            {renderFlyoutList(posTools, (id) => setLastPosTool(id), 'drawing-pos-option', 'drawing-pos-fav')}
          </div>
        )}
      </div>

      {/* 6. Brush */}
      <div className={`tool-btn-wrap has-submenu ${brushTextMenuOpen ? 'menu-open' : ''}`}>
        <button
          type="button"
          className={`tool-icon-btn ${isBrushTextActive ? 'active' : ''}`}
          data-testid="drawing-tool-brush"
          title="Brush"
          aria-label="Brush"
          onClick={() => setActiveDrawingTool('brush')}
        >
          <BrushToolIcon size={ICON_SIZE} strokeWidth={STROKE_WIDTH} />
        </button>
        <button
          type="button"
          className={`tool-corner-arrow tool-sub-caret ${brushTextMenuOpen ? 'open' : ''}`}
          data-testid="drawing-tool-brush-text-trigger"
          title="More brush & text tools"
          aria-label="More brush & text tools"
          aria-expanded={brushTextMenuOpen}
          onClick={(e) => {
            e.stopPropagation();
            const next = !brushTextMenuOpen;
            closeAllMenus();
            setBrushTextMenuOpen(next);
          }}
        >
          <svg width="8" height="8" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path d="M3.2 2 L6.8 5 L3.2 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>

        {brushTextMenuOpen && (
          <div className="drawing-flyout-menu" data-testid="drawing-brush-text-menu">
            <div className="popover-section-title">Brush & Text</div>
            {renderFlyoutList(brushTextTools, () => {}, 'drawing-brush-text-option', 'drawing-brush-text-fav')}
          </div>
        )}
      </div>

      {/* 7. Text Annotation */}
      <div className="tool-btn-wrap">
        <button
          type="button"
          className={`tool-icon-btn ${activeDrawingTool === 'text' ? 'active' : ''}`}
          data-testid="drawing-tool-text"
          title="Text Annotation"
          aria-label="Text Annotation"
          onClick={() => {
            setActiveSticker(null);
            setActiveDrawingTool('text');
          }}
        >
          <TextToolIcon size={ICON_SIZE} strokeWidth={STROKE_WIDTH} />
        </button>
      </div>

      {/* 8. Icons / Emojis */}
      <div className="tool-btn-wrap" style={{ position: 'relative' }}>
        <button
          type="button"
          className={`tool-icon-btn ${iconsMenuOpen ? 'active' : ''}`}
          data-testid="drawing-tool-icons"
          title="Icons & Emojis"
          aria-label="Icons & Emojis"
          onClick={() => {
            const next = !iconsMenuOpen;
            closeAllMenus();
            setIconsMenuOpen(next);
          }}
        >
          <SmileyToolIcon size={ICON_SIZE} strokeWidth={STROKE_WIDTH} />
        </button>

        {iconsMenuOpen && (
          <div
            className="drawing-flyout-menu"
            data-testid="drawing-icons-menu"
            style={{ width: 220, padding: 8 }}
          >
            <div className="popover-section-title" style={{ paddingBottom: 6 }}>
              Trader Stickers & Emojis
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(4, 1fr)',
                gap: 6,
                padding: '4px 0',
              }}
            >
              {TRADING_STICKERS.map((s) => (
                <button
                  key={s.emoji}
                  type="button"
                  title={s.label}
                  aria-label={s.label}
                  data-testid={`sticker-${s.emoji}`}
                  style={{
                    background: 'var(--bg-canvas)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 7,
                    padding: '6px 4px',
                    fontSize: 18,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    transition: 'background 0.15s, transform 0.1s',
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = 'var(--accent-primary-muted)';
                    e.currentTarget.style.transform = 'scale(1.12)';
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = 'var(--bg-canvas)';
                    e.currentTarget.style.transform = 'scale(1)';
                  }}
                  onClick={() => {
                    setActiveSticker(s.emoji);
                    setActiveDrawingTool('text');
                    closeAllMenus();
                  }}
                >
                  {s.emoji}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* DIVIDER 1 */}
      <div className="tool-sep" />

      {/* 9. Measure Tool (Ruler) */}
      <div className="tool-btn-wrap">
        <button
          type="button"
          className={`tool-icon-btn ${activeDrawingTool === 'measure' ? 'active' : ''}`}
          data-testid="drawing-action-measure"
          title="Measure"
          aria-label="Measure"
          onClick={() => setActiveDrawingTool('measure')}
        >
          <MeasureRulerToolIcon size={ICON_SIZE} strokeWidth={STROKE_WIDTH} />
        </button>
      </div>

      {/* 10. Zoom In */}
      <div className="tool-btn-wrap">
        <button
          type="button"
          className="tool-icon-btn"
          data-testid="drawing-action-zoom"
          title="Zoom In"
          aria-label="Zoom In"
          onClick={() => triggerChartZoom('in')}
        >
          <ZoomInToolIcon size={ICON_SIZE} strokeWidth={STROKE_WIDTH} />
        </button>
      </div>

      {/* DIVIDER 2 */}
      <div className="tool-sep" />

      {/* 11. Magnet Mode (Click: toggle on/off; Right-Click: switch Weak / Strong OHLC Magnet) */}
      <div className="tool-btn-wrap">
        <button
          type="button"
          className={`tool-icon-btn ${magnetEnabled ? 'active' : ''}`}
          data-testid="drawing-toggle-magnet"
          data-magnet-mode={magnetEnabled ? (magnetMode === 'strong' ? 'strong' : 'weak') : 'off'}
          title={
            magnetEnabled
              ? `Magnet: ${magnetMode === 'strong' ? 'Strong' : 'Weak'} (Snap to OHLC · Right-click to switch Weak/Strong · Hold Ctrl to bypass)`
              : 'Magnet: Disabled (Hold Ctrl while drawing for temporary OHLC snap)'
          }
          aria-label="Toggle Magnet Snap"
          aria-pressed={magnetEnabled}
          onClick={toggleMagnet}
          onContextMenu={(e) => {
            e.preventDefault();
            setMagnetMode(magnetMode === 'strong' ? 'weak' : 'strong');
          }}
        >
          <MagnetToolIcon size={ICON_SIZE} strokeWidth={STROKE_WIDTH} />
        </button>
      </div>

      {/* 12. Stay in Drawing Mode */}
      <div className="tool-btn-wrap">
        <button
          type="button"
          className={`tool-icon-btn ${drawModeLocked ? 'active' : ''}`}
          data-testid="drawing-toggle-draw-mode"
          title={drawModeLocked ? 'Stay in Drawing Mode: ON' : 'Stay in Drawing Mode: OFF'}
          aria-label="Stay in Drawing Mode"
          aria-pressed={drawModeLocked}
          onClick={toggleDrawModeLocked}
        >
          <DrawLockToolIcon size={ICON_SIZE} strokeWidth={STROKE_WIDTH} />
        </button>
      </div>

      {/* 13. Lock All Drawings */}
      <div className="tool-btn-wrap">
        <button
          type="button"
          className={`tool-icon-btn ${drawingsLocked ? 'active' : ''}`}
          data-testid="drawing-toggle-lock"
          title={drawingsLocked ? 'Unlock All Drawings' : 'Lock All Drawings'}
          aria-label="Toggle Lock Drawings"
          aria-pressed={drawingsLocked}
          onClick={toggleDrawingsLocked}
        >
          {drawingsLocked ? (
            <LockDrawingsToolIcon size={ICON_SIZE} strokeWidth={STROKE_WIDTH} />
          ) : (
            <UnlockDrawingsToolIcon size={ICON_SIZE} strokeWidth={STROKE_WIDTH} />
          )}
        </button>
      </div>

      {/* 14. Hide All Drawings */}
      <div className="tool-btn-wrap">
        <button
          type="button"
          className={`tool-icon-btn ${drawingsHidden ? 'active' : ''}`}
          data-testid="drawing-toggle-hide"
          title={drawingsHidden ? 'Show Drawings' : 'Hide Drawings'}
          aria-label="Toggle Hide Drawings"
          aria-pressed={drawingsHidden}
          onClick={toggleDrawingsHidden}
        >
          <HideDrawingsToolIcon size={ICON_SIZE} strokeWidth={STROKE_WIDTH} />
        </button>
      </div>

      {/* DIVIDER 3 */}
      <div className="tool-sep" />

      {/* 15. Delete / Remove Drawings & Indicators */}
      <div className={`tool-btn-wrap has-submenu ${deleteMenuOpen ? 'menu-open' : ''}`}>
        <button
          type="button"
          className={`tool-icon-btn danger ${deleteMenuOpen ? 'active' : ''}`}
          data-testid="drawing-action-delete"
          disabled={!hasDeletableItems}
          title="Delete Drawings or Indicators"
          aria-label="Delete Drawings or Indicators"
          onClick={() => {
            if (selectedDrawingId && !isSelectedDrawingLocked) {
              removeDrawing(selectedDrawingId);
              setSelectedDrawingId(null);
              return;
            }
            const next = !deleteMenuOpen;
            closeAllMenus();
            setDeleteMenuOpen(next);
          }}
        >
          <TrashToolIcon size={ICON_SIZE} strokeWidth={STROKE_WIDTH} />
        </button>
        <button
          type="button"
          className={`tool-corner-arrow tool-sub-caret ${deleteMenuOpen ? 'open' : ''}`}
          data-testid="drawing-tool-delete-trigger"
          disabled={!hasDeletableItems}
          title="Delete options"
          aria-label="Delete options"
          aria-expanded={deleteMenuOpen}
          onClick={(e) => {
            e.stopPropagation();
            const next = !deleteMenuOpen;
            closeAllMenus();
            setDeleteMenuOpen(next);
          }}
        >
          <svg width="8" height="8" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path d="M3.2 2 L6.8 5 L3.2 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>

        {selectedDrawingId && !isSelectedDrawingLocked && (
          <button
            type="button"
            className="sr-only"
            data-testid="drawing-action-delete-selected"
            title="Delete Selected Drawing"
            aria-label="Delete Selected Drawing"
            style={{ position: 'absolute', width: 0, height: 0, opacity: 0, pointerEvents: 'auto' }}
            onClick={() => removeDrawing(selectedDrawingId)}
          />
        )}

        {deleteMenuOpen && (
          <div
            className="drawing-flyout-menu"
            data-testid="drawing-delete-menu"
            style={{ bottom: 0, top: 'auto', width: 240 }}
          >
            <div className="popover-section-title">Delete Options</div>
            <div className="flyout-item-row">
              <button
                type="button"
                className="flyout-item-main"
                data-testid="drawing-delete-drawings-btn"
                onClick={() => {
                  clearDrawings(currentInstrumentKey || selectedInstrumentId, selectedSymbol);
                  setSelectedDrawingId(null);
                  setDeleteMenuOpen(false);
                }}
              >
                <TrashToolIcon size={16} strokeWidth={STROKE_WIDTH} />
                <span>1. Delete Drawings</span>
              </button>
            </div>
            <div className="flyout-item-row">
              <button
                type="button"
                className="flyout-item-main"
                data-testid="drawing-delete-indicators-btn"
                onClick={() => {
                  clearAllIndicators();
                  setSelectedIndicatorId(null);
                  setDeleteMenuOpen(false);
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={STROKE_WIDTH}>
                  <path d="M3 3v18h18" />
                  <path d="M18 9l-5 5-4-4-3 3" />
                </svg>
                <span>2. Delete Indicators</span>
              </button>
            </div>
            <div className="flyout-item-row">
              <button
                type="button"
                className="flyout-item-main"
                data-testid="drawing-delete-both-btn"
                onClick={() => {
                  clearDrawings(currentInstrumentKey || selectedInstrumentId, selectedSymbol);
                  setSelectedDrawingId(null);
                  clearAllIndicators();
                  setSelectedIndicatorId(null);
                  setDeleteMenuOpen(false);
                }}
              >
                <TrashToolIcon size={16} strokeWidth={STROKE_WIDTH} />
                <span>3. Delete Both (Drawing & Indicator)</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Visible Favorites Toolbar Toggle + Collapse Drawing Bar button */}
      <div
        className="tool-btn-wrap"
        style={{ marginTop: 'auto', paddingBottom: 2, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}
      >
        <button
          type="button"
          className={`tool-icon-btn ${showFavoriteBar ? 'active' : ''}`}
          data-testid="drawing-toggle-favorites-bar"
          onClick={toggleShowFavoriteBar}
          aria-pressed={showFavoriteBar}
          title={showFavoriteBar ? 'Hide Favorites Drawing Bar' : 'Show Favorites Drawing Bar'}
          aria-label="Toggle Favorites"
        >
          <Star
            size={18}
            strokeWidth={1.5}
            fill={showFavoriteBar ? '#F59E0B' : 'none'}
            color={showFavoriteBar ? '#F59E0B' : 'currentColor'}
            style={{ width: 18, height: 18 }}
          />
        </button>
        <button
          type="button"
          className="tool-icon-btn"
          data-testid="left-toolbar-collapse-btn"
          onClick={toggleLeftBarCollapsed}
          title="Hide Drawing Toolbar (Alt+L)"
          aria-label="Hide Drawing Toolbar"
          style={{ height: 24 }}
        >
          <ChevronLeft size={16} strokeWidth={1.8} style={{ width: 16, height: 16 }} />
        </button>
      </div>
    </aside>
  );
};
