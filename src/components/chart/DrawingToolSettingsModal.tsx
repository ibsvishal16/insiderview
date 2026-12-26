import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bold,
  Check,
  ChevronDown,
  Italic,
  Pencil,
  RotateCcw,
  Save,
  Trash2,
  Underline,
  X,
} from 'lucide-react';
import {
  cloneDefaultFibLevels,
  DRAWING_FONT_OPTIONS,
  DRAWING_TOOLS_META,
  DRAWING_VISIBILITY_LIMITS,
  createDefaultDrawingVisibility,
  getDefaultDrawingStyleForTool,
  resolveDrawingFontStack,
  sanitizeDrawingVisibility,
  type ChartDrawingObject,
  type DrawingFontFamily,
  type DrawingLineStyle,
  type DrawingStyleSettings,
  type DrawingTextAlignH,
  type DrawingTextAlignV,
  type DrawingTimeframeVisibility,
  type FibLevelConfig,
} from '../../chart-engine';
import { backendClient } from '../../services/backend-client';
import { useDraggableModal } from '../../hooks/useDraggableModal';
import { useAppStore } from '../../store/useAppStore';
import { TradingViewColorPicker } from '../common/TradingViewColorPicker';

type DrawingModalTab = 'appearance' | 'shape' | 'view';

function extractStylePayload(d: ChartDrawingObject): Partial<DrawingStyleSettings> {
  return {
    color: d.color,
    opacity: d.opacity,
    lineWidth: d.lineWidth,
    lineStyle: d.lineStyle,
    fillColor: d.fillColor,
    fillOpacity: d.fillOpacity,
    showFill: d.showFill,
    textBgColor: d.textBgColor,
    textBgOpacity: d.textBgOpacity,
    showTextBg: d.showTextBg,
    extendLeft: d.extendLeft,
    extendRight: d.extendRight,
    extendAll: d.extendAll,
    extendTop: d.extendTop,
    extendBottom: d.extendBottom,
    showMiddleLine: d.showMiddleLine,
    arrowStart: d.arrowStart,
    arrowEnd: d.arrowEnd,
    showPriceLabel: d.showPriceLabel,
    showStats: d.showStats,
    alwaysShowStats: d.alwaysShowStats,
    accountSize: d.accountSize,
    riskValue: d.riskValue,
    feesPct: d.feesPct,
    compress: d.compress,
    targetFillColor: d.targetFillColor,
    targetFillOpacity: d.targetFillOpacity,
    stopFillColor: d.stopFillColor,
    stopFillOpacity: d.stopFillOpacity,
    infoOpacity: d.infoOpacity,
    avwapSource: d.avwapSource,
    avwapBand1Enabled: d.avwapBand1Enabled,
    avwapBand2Enabled: d.avwapBand2Enabled,
    avwapBand3Enabled: d.avwapBand3Enabled,
    fibLevels: d.fibLevels ? d.fibLevels.map((lvl) => ({ ...lvl })) : undefined,
    fibShowLevels: d.fibShowLevels,
    fibShowPrice: d.fibShowPrice,
    fibShowPercent: d.fibShowPercent,
    fibTextPosition: d.fibTextPosition,
    fibReverse: d.fibReverse,
    fibUnicolor: d.fibUnicolor,
    fibUnicolorColor: d.fibUnicolorColor,
    text: d.text,
    showText: d.showText,
    showInterval: d.showInterval,
    textColor: d.textColor,
    fontSize: d.fontSize,
    fontFamily: d.fontFamily,
    fontBold: d.fontBold,
    fontItalic: d.fontItalic,
    fontUnderline: d.fontUnderline,
    textAlignV: d.textAlignV,
    textAlignH: d.textAlignH,
    visibility: d.visibility ? sanitizeDrawingVisibility(d.visibility) : undefined,
  };
}

export const DrawingToolSettingsModal: React.FC = () => {
  const editingDrawingId = useAppStore((s) => s.editingDrawingId);
  const setEditingDrawingId = useAppStore((s) => s.setEditingDrawingId);
  const drawings = useAppStore((s) => s.drawings);
  const updateDrawingObject = useAppStore((s) => s.updateDrawingObject);
  const setDrawingToolDefault = useAppStore((s) => s.setDrawingToolDefault);
  const resetDrawingToolDefault = useAppStore((s) => s.resetDrawingToolDefault);
  const drawingTemplates = useAppStore((s) => s.drawingTemplates);
  const saveDrawingTemplate = useAppStore((s) => s.saveDrawingTemplate);
  const renameDrawingTemplate = useAppStore((s) => s.renameDrawingTemplate);
  const deleteDrawingTemplate = useAppStore((s) => s.deleteDrawingTemplate);
  const candles = useAppStore((s) => s.candles);

  const drawing = useMemo(
    () => (editingDrawingId ? drawings.find((d) => d.id === editingDrawingId) ?? null : null),
    [drawings, editingDrawingId],
  );

  const [activeTab, setActiveTab] = useState<DrawingModalTab>('appearance');
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false);
  const [newTplName, setNewTplName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [pendingApplyTplId, setPendingApplyTplId] = useState<string | null>(null);
  const [defaultSavedToast, setDefaultSavedToast] = useState(false);
  const { cardRef, dragStyle, headerDragProps } = useDraggableModal(Boolean(editingDrawingId));

  const snapshotRef = useRef<ChartDrawingObject | null>(null);
  const prevEditIdRef = useRef<string | null>(null);
  const templateWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (editingDrawingId && editingDrawingId !== prevEditIdRef.current && drawing) {
      snapshotRef.current = {
        ...drawing,
        points: drawing.points.map((p) => ({ ...p })),
        visibility: drawing.visibility ? sanitizeDrawingVisibility(drawing.visibility) : undefined,
      };
      setActiveTab('appearance');
      setTemplateMenuOpen(false);
      setPendingApplyTplId(null);
      setDefaultSavedToast(false);
    }
    prevEditIdRef.current = editingDrawingId;
  }, [editingDrawingId, drawing]);

  useEffect(() => {
    if (!templateMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (templateWrapRef.current && !templateWrapRef.current.contains(e.target as Node)) {
        setTemplateMenuOpen(false);
        setPendingApplyTplId(null);
        setRenamingId(null);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [templateMenuOpen]);

  const cancelFnRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!editingDrawingId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        cancelFnRef.current();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [editingDrawingId]);

  if (!editingDrawingId || !drawing) {
    return null;
  }

  const defaults = getDefaultDrawingStyleForTool(drawing.tool);
  const toolMeta = DRAWING_TOOLS_META.find((t) => t.id === drawing.tool);
  const toolLabel = toolMeta?.label ?? drawing.tool;

  const lineWidth = drawing.lineWidth ?? defaults.lineWidth;
  const lineStyle = drawing.lineStyle ?? defaults.lineStyle;
  const opacity = drawing.opacity ?? defaults.opacity;
  const fillColor = drawing.fillColor ?? defaults.fillColor;
  const fillOpacity = drawing.fillOpacity ?? defaults.fillOpacity;
  const showFill = drawing.showFill ?? defaults.showFill;
  const textBgColor = drawing.textBgColor ?? defaults.textBgColor;
  const textBgOpacity = drawing.textBgOpacity ?? defaults.textBgOpacity;
  const showTextBg = drawing.showTextBg ?? defaults.showTextBg;
  const extendLeft = drawing.extendLeft ?? defaults.extendLeft;
  const extendRight = drawing.extendRight ?? defaults.extendRight;
  const extendAll = drawing.extendAll ?? defaults.extendAll;
  const extendTop = drawing.extendTop ?? defaults.extendTop;
  const extendBottom = drawing.extendBottom ?? defaults.extendBottom;
  const showMiddleLine = drawing.showMiddleLine ?? defaults.showMiddleLine;
  const arrowStart = drawing.arrowStart ?? defaults.arrowStart;
  const arrowEnd = drawing.arrowEnd ?? defaults.arrowEnd;
  const showPriceLabel = drawing.showPriceLabel ?? defaults.showPriceLabel;
  const showStats = drawing.showStats ?? defaults.showStats;
  const alwaysShowStats = Boolean(drawing.alwaysShowStats ?? defaults.alwaysShowStats);
  const accountSize = drawing.accountSize ?? defaults.accountSize;
  const riskValue = drawing.riskValue ?? defaults.riskValue;
  const feesPct = drawing.feesPct ?? defaults.feesPct;
  const compress = drawing.compress ?? defaults.compress;
  const targetFillColor = drawing.targetFillColor ?? defaults.targetFillColor;
  const targetFillOpacity = drawing.targetFillOpacity ?? defaults.targetFillOpacity;
  const stopFillColor = drawing.stopFillColor ?? defaults.stopFillColor;
  const stopFillOpacity = drawing.stopFillOpacity ?? defaults.stopFillOpacity;
  const infoOpacity = drawing.infoOpacity ?? defaults.infoOpacity ?? 0.92;
  const fibLevels: FibLevelConfig[] = drawing.fibLevels && drawing.fibLevels.length > 0
    ? drawing.fibLevels
    : cloneDefaultFibLevels();
  const fibShowLevels = drawing.fibShowLevels ?? defaults.fibShowLevels ?? true;
  const fibShowPrice = drawing.fibShowPrice ?? defaults.fibShowPrice ?? true;
  const fibShowPercent = drawing.fibShowPercent ?? defaults.fibShowPercent ?? true;
  const fibTextPosition = drawing.fibTextPosition ?? defaults.fibTextPosition ?? 'right';
  const fibReverse = drawing.fibReverse ?? defaults.fibReverse ?? false;
  const fibUnicolor = drawing.fibUnicolor ?? defaults.fibUnicolor ?? false;
  const fibUnicolorColor = drawing.fibUnicolorColor ?? defaults.fibUnicolorColor ?? '#2962FF';
  const showText = drawing.tool === 'text' ? true : (drawing.showText ?? defaults.showText);
  const showInterval = drawing.showInterval ?? defaults.showInterval;
  const textColor = drawing.textColor ?? defaults.textColor;
  const fontSize = drawing.fontSize ?? defaults.fontSize;
  const fontFamily = drawing.fontFamily ?? defaults.fontFamily;
  const fontBold = drawing.fontBold ?? defaults.fontBold;
  const fontItalic = drawing.fontItalic ?? defaults.fontItalic;
  const fontUnderline = drawing.fontUnderline ?? defaults.fontUnderline;
  const textAlignV = drawing.textAlignV ?? defaults.textAlignV;
  const textAlignH = drawing.textAlignH ?? defaults.textAlignH;
  const visibility: DrawingTimeframeVisibility = drawing.visibility
    ? sanitizeDrawingVisibility(drawing.visibility)
    : createDefaultDrawingVisibility();

  const toolTemplates = drawingTemplates.filter((t) => t.tool === drawing.tool);

  const patch = (partial: Partial<ChartDrawingObject>) => {
    updateDrawingObject(drawing.id, partial);
  };

  const handleCancel = () => {
    const snap = snapshotRef.current;
    if (snap) {
      updateDrawingObject(drawing.id, snap);
    }
    setTemplateMenuOpen(false);
    setEditingDrawingId(null);
  };
  cancelFnRef.current = handleCancel;

  const handleApply = () => {
    void backendClient.saveUserDrawings();
    setTemplateMenuOpen(false);
    setEditingDrawingId(null);
  };

  const handleResetDefaults = () => {
    resetDrawingToolDefault(drawing.tool);
    patch({
      ...defaults,
      text: drawing.tool === 'text' ? drawing.text || 'Note' : '',
      visibility: createDefaultDrawingVisibility(),
    });
  };

  const handleSaveAsDefault = () => {
    setDrawingToolDefault(drawing.tool, extractStylePayload(drawing));
    setDefaultSavedToast(true);
    setTimeout(() => setDefaultSavedToast(false), 1800);
  };

  const findNearestBarIndex = (timeSec: number): number => {
    if (candles.length === 0) return Math.round(timeSec);
    const targetMs = timeSec * 1000;
    let lo = 0;
    let hi = candles.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (candles[mid].openTimeMs < targetMs) lo = mid + 1;
      else hi = mid;
    }
    let bestIdx = lo;
    if (
      lo > 0 &&
      Math.abs(candles[lo - 1].openTimeMs - targetMs) < Math.abs(candles[lo].openTimeMs - targetMs)
    ) {
      bestIdx = lo - 1;
    }
    return bestIdx + 1; // 1-based bar index for trader readability
  };

  const updatePointCoordinate = (pointIdx: number, nextBarOneBased?: number, nextPrice?: number) => {
    const nextPoints = drawing.points.map((pt, idx) => {
      if (idx !== pointIdx) return pt;
      let nextTimeSec = pt.timeSec;
      if (nextBarOneBased !== undefined && Number.isFinite(nextBarOneBased)) {
        if (candles.length > 0) {
          const clampedIdx = Math.max(0, Math.min(candles.length - 1, Math.round(nextBarOneBased) - 1));
          nextTimeSec = Math.floor(candles[clampedIdx].openTimeMs / 1000);
        } else {
          nextTimeSec = Math.round(nextBarOneBased);
        }
      }
      const priceVal =
        nextPrice !== undefined && Number.isFinite(nextPrice) ? nextPrice : pt.price;
      return { timeSec: nextTimeSec, price: priceVal };
    });
    patch({ points: nextPoints });
  };

  const updatePositionRightEdgeBar = (nextBarOneBased: number) => {
    if (!Number.isFinite(nextBarOneBased)) return;
    let nextTimeSec: number;
    if (candles.length > 0) {
      const clampedIdx = Math.max(0, Math.min(candles.length - 1, Math.round(nextBarOneBased) - 1));
      nextTimeSec = Math.floor(candles[clampedIdx].openTimeMs / 1000);
    } else {
      nextTimeSec = Math.round(nextBarOneBased);
    }
    patch({
      points: drawing.points.map((pt, idx) =>
        idx === 1 || idx === 2 ? { ...pt, timeSec: nextTimeSec } : pt,
      ),
    });
  };

  const shiftBrushOrigin = (nextBarOneBased?: number, nextPrice?: number) => {
    if (drawing.points.length === 0) return;
    const orig = drawing.points[0];
    let targetTime = orig.timeSec;
    if (nextBarOneBased !== undefined && Number.isFinite(nextBarOneBased)) {
      if (candles.length > 0) {
        const clampedIdx = Math.max(0, Math.min(candles.length - 1, Math.round(nextBarOneBased) - 1));
        targetTime = Math.floor(candles[clampedIdx].openTimeMs / 1000);
      } else {
        targetTime = Math.round(nextBarOneBased);
      }
    }
    const targetPrice = nextPrice !== undefined && Number.isFinite(nextPrice) ? nextPrice : orig.price;
    const dt = targetTime - orig.timeSec;
    const dp = targetPrice - orig.price;
    patch({
      points: drawing.points.map((p) => ({ timeSec: p.timeSec + dt, price: p.price + dp })),
    });
  };

  const isPositionTool = drawing.tool === 'longPosition' || drawing.tool === 'shortPosition';
  const isFibTool = drawing.tool === 'fibRetracement';
  const hasLineSection = drawing.tool !== 'text' && !isFibTool;
  const hasFillSection =
    drawing.tool === 'measure' ||
    drawing.tool === 'dateRange' ||
    drawing.tool === 'text' ||
    drawing.tool === 'rectangle' ||
    drawing.tool === 'path' ||
    isPositionTool;

  return (
    <div
      className="tv-settings-backdrop"
      data-testid="drawing-tool-settings-backdrop"
      onClick={handleCancel}
    >
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-label={`${toolLabel} Settings`}
        className="drawing-tool-settings-modal"
        data-testid="drawing-tool-settings-modal"
        onClick={(e) => e.stopPropagation()}
        style={dragStyle}
      >
        {/* Header (Movable) */}
        <div
          className="dts-header"
          data-testid="drawing-tool-settings-header"
          onMouseDown={headerDragProps.onMouseDown}
          style={headerDragProps.style}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h3 className="dts-title" data-testid="drawing-settings-title">
              {toolLabel}
            </h3>
            {defaultSavedToast && (
              <span className="dts-toast" data-testid="drawing-default-saved-toast">
                Saved as {toolLabel} default
              </span>
            )}
          </div>
          <button
            type="button"
            className="tv-settings-close-btn"
            data-testid="drawing-settings-close-btn"
            aria-label="Close Tool Settings"
            onClick={handleCancel}
          >
            <X size={16} />
          </button>
        </div>

        {/* Navigation Tabs: Appearance | Shape | View */}
        <div className="dts-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'appearance'}
            data-testid="drawing-settings-tab-appearance"
            className={`dts-tab-btn ${activeTab === 'appearance' ? 'active' : ''}`}
            onClick={() => setActiveTab('appearance')}
          >
            Appearance
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'shape'}
            data-testid="drawing-settings-tab-shape"
            className={`dts-tab-btn ${activeTab === 'shape' ? 'active' : ''}`}
            onClick={() => setActiveTab('shape')}
          >
            Shape
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'view'}
            data-testid="drawing-settings-tab-view"
            className={`dts-tab-btn ${activeTab === 'view' ? 'active' : ''}`}
            onClick={() => setActiveTab('view')}
          >
            View
          </button>
        </div>

        {/* Scrollable Tab Content */}
        <div className="dts-body">
          {/* TAB 1: APPEARANCE */}
          {activeTab === 'appearance' && (
            <div data-testid="drawing-settings-panel-appearance" className="dts-panel">
              {isFibTool && (
                <>
                  <div className="dts-group">
                    <div className="dts-group-title">ROWS</div>
                    <div
                      data-testid="fib-rows-list"
                      style={{
                        maxHeight: 260,
                        overflowY: 'auto',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        paddingRight: 4,
                      }}
                    >
                      {fibLevels.map((lvl, idx) => (
                        <div
                          key={lvl.id}
                          data-testid={`fib-row-${lvl.id}`}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            justifyContent: 'space-between',
                          }}
                        >
                          <input
                            type="text"
                            inputMode="decimal"
                            className="tv-setting-input narrow"
                            style={{ width: 76, minWidth: 76, textAlign: 'center', fontFamily: 'var(--font-ui)' }}
                            data-testid={`fib-row-ratio-${lvl.id}`}
                            value={String(lvl.ratio)}
                            onChange={(e) => {
                              const nextRatio = Number(e.target.value);
                              if (!Number.isFinite(nextRatio)) return;
                              const next = fibLevels.map((item, i) =>
                                i === idx ? { ...item, ratio: nextRatio } : item,
                              );
                              patch({ fibLevels: next });
                            }}
                          />
                          <select
                            className="tv-setting-select"
                            style={{ minWidth: 68 }}
                            data-testid={`fib-row-width-${lvl.id}`}
                            value={String(lvl.lineWidth)}
                            onChange={(e) => {
                              const next = fibLevels.map((item, i) =>
                                i === idx
                                  ? { ...item, lineWidth: Number(e.target.value) as 1 | 2 | 3 | 4 }
                                  : item,
                              );
                              patch({ fibLevels: next });
                            }}
                          >
                            <option value="1">1 px</option>
                            <option value="2">2 px</option>
                            <option value="3">3 px</option>
                            <option value="4">4 px</option>
                          </select>
                          <select
                            className="tv-setting-select"
                            style={{ minWidth: 78 }}
                            data-testid={`fib-row-style-${lvl.id}`}
                            value={lvl.lineStyle}
                            onChange={(e) => {
                              const next = fibLevels.map((item, i) =>
                                i === idx
                                  ? { ...item, lineStyle: e.target.value as DrawingLineStyle }
                                  : item,
                              );
                              patch({ fibLevels: next });
                            }}
                          >
                            <option value="solid">Solid</option>
                            <option value="dashed">Dashed</option>
                            <option value="dotted">Dotted</option>
                          </select>
                          <TradingViewColorPicker
                            color={lvl.color}
                            showOpacity={false}
                            testId={`fib-row-color-${lvl.id}`}
                            ariaLabel={`Fib level ${lvl.ratio} color`}
                            onApply={(hex) => {
                              const next = fibLevels.map((item, i) =>
                                i === idx ? { ...item, color: hex } : item,
                              );
                              patch({ fibLevels: next });
                            }}
                          />
                          <input
                            type="checkbox"
                            data-testid={`fib-row-toggle-${lvl.id}`}
                            checked={lvl.enabled}
                            onChange={(e) => {
                              const next = fibLevels.map((item, i) =>
                                i === idx ? { ...item, enabled: e.target.checked } : item,
                              );
                              patch({ fibLevels: next });
                            }}
                          />
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="dts-group">
                    <div className="dts-group-title">OPTIONS</div>
                    <div className="tv-setting-row">
                      <span>Background</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <input
                          type="range"
                          min={0.05}
                          max={0.6}
                          step={0.05}
                          style={{ width: 84 }}
                          disabled={!showFill}
                          value={fillOpacity}
                          onChange={(e) => patch({ fillOpacity: Number(e.target.value) })}
                          aria-label="Fib background opacity"
                        />
                        <input
                          type="checkbox"
                          data-testid="drawing-appearance-show-fill"
                          checked={showFill}
                          onChange={(e) => patch({ showFill: e.target.checked })}
                        />
                      </div>
                    </div>
                  </div>
                </>
              )}
              {hasLineSection && (
                <div className="dts-group">
                  <div className="dts-group-title">LINE</div>
                  <div className="dts-inline-controls">
                    <select
                      className="tv-setting-select"
                      style={{ minWidth: 96 }}
                      data-testid="drawing-appearance-line-style"
                      value={lineStyle}
                      onChange={(e) => patch({ lineStyle: e.target.value as DrawingLineStyle })}
                    >
                      <option value="solid">Solid</option>
                      <option value="dashed">Dashed</option>
                      <option value="dotted">Dotted</option>
                    </select>
                    <select
                      className="tv-setting-select"
                      style={{ minWidth: 82 }}
                      data-testid="drawing-appearance-line-width"
                      value={String(lineWidth)}
                      onChange={(e) =>
                        patch({ lineWidth: Number(e.target.value) as 1 | 2 | 3 | 4 })
                      }
                    >
                      <option value="1">1 px</option>
                      <option value="2">2 px</option>
                      <option value="3">3 px</option>
                      <option value="4">4 px</option>
                    </select>
                    <TradingViewColorPicker
                      color={drawing.color}
                      opacity={opacity}
                      testId="drawing-appearance-stroke-color"
                      ariaLabel="Line color"
                      onApply={(hex, op) => patch({ color: hex, opacity: op })}
                    />
                  </div>
                </div>
              )}

              {hasFillSection && (
                <div className="dts-group">
                  <div className="dts-group-title">{isPositionTool ? 'ZONES (PROFIT / STOP)' : 'FILL'}</div>
                  {isPositionTool ? (
                    <>
                      <div className="dts-inline-controls">
                        <TradingViewColorPicker
                          color={targetFillColor}
                          opacity={targetFillOpacity}
                          testId="drawing-appearance-target-fill"
                          ariaLabel="Profit zone color"
                          onApply={(hex, op) =>
                            patch({ targetFillColor: hex, targetFillOpacity: op })
                          }
                        />
                        <span style={{ fontSize: 12.5, marginRight: 10 }}>Target Profit</span>
                        <TradingViewColorPicker
                          color={stopFillColor}
                          opacity={stopFillOpacity}
                          testId="drawing-appearance-stop-fill"
                          ariaLabel="Stop loss zone color"
                          onApply={(hex, op) =>
                            patch({ stopFillColor: hex, stopFillOpacity: op })
                          }
                        />
                        <span style={{ fontSize: 12.5 }}>Stop Loss</span>
                      </div>
                      <div className="tv-setting-row" style={{ marginTop: 8 }}>
                        <label className="tv-setting-check-label">
                          <input
                            type="checkbox"
                            data-testid="drawing-pos-show-stats"
                            checked={showStats}
                            onChange={(e) => patch({ showStats: e.target.checked })}
                          />
                          <span>Risk/Reward Info Opacity</span>
                        </label>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <input
                            type="range"
                            min={0.05}
                            max={1}
                            step={0.05}
                            style={{ width: 92, accentColor: '#2962FF', cursor: showStats ? 'pointer' : 'not-allowed' }}
                            disabled={!showStats}
                            data-testid="drawing-pos-info-opacity"
                            aria-label="Risk/Reward info opacity"
                            value={infoOpacity}
                            onChange={(e) => patch({ infoOpacity: Number(e.target.value) })}
                          />
                          <span
                            data-testid="drawing-pos-info-opacity-pct"
                            style={{
                              minWidth: 34,
                              textAlign: 'right',
                              fontSize: 11.5,
                              fontVariantNumeric: 'tabular-nums',
                              opacity: showStats ? 1 : 0.45,
                            }}
                          >
                            {Math.round(infoOpacity * 100)}%
                          </span>
                        </div>
                      </div>
                      <div className="tv-setting-row" style={{ marginTop: 6 }}>
                        <label className="tv-setting-check-label">
                          <input
                            type="checkbox"
                            data-testid="drawing-pos-always-show-stats"
                            checked={alwaysShowStats}
                            disabled={!showStats}
                            onChange={(e) => patch({ alwaysShowStats: e.target.checked })}
                          />
                          <span style={{ opacity: showStats ? 1 : 0.45 }}>
                            Always show stats (otherwise hover / select only)
                          </span>
                        </label>
                      </div>
                    </>
                  ) : (
                    <div className="tv-setting-row">
                      <label className="tv-setting-check-label">
                        <input
                          type="checkbox"
                          data-testid="drawing-appearance-show-fill"
                          checked={showFill}
                          onChange={(e) => patch({ showFill: e.target.checked })}
                        />
                        <span>Show background fill</span>
                      </label>
                      <TradingViewColorPicker
                        color={fillColor}
                        opacity={fillOpacity}
                        disabled={!showFill}
                        testId="drawing-appearance-fill-color"
                        ariaLabel="Background fill color"
                        onApply={(hex, op) => patch({ fillColor: hex, fillOpacity: op })}
                      />
                    </div>
                  )}

                  {(drawing.tool === 'measure' || drawing.tool === 'dateRange') && (
                    <div className="tv-setting-row">
                      <label className="tv-setting-check-label">
                        <input
                          type="checkbox"
                          data-testid="drawing-appearance-show-text-bg"
                          checked={showTextBg}
                          onChange={(e) => patch({ showTextBg: e.target.checked })}
                        />
                        <span>Text Background Pill</span>
                      </label>
                      <TradingViewColorPicker
                        color={textBgColor}
                        opacity={textBgOpacity}
                        disabled={!showTextBg}
                        testId="drawing-appearance-text-bg-color"
                        ariaLabel="Text background color"
                        onApply={(hex, op) => patch({ textBgColor: hex, textBgOpacity: op })}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* TEXT & LABEL */}
              <div className="dts-group">
                <div className="dts-group-title">TEXT</div>
                {drawing.tool !== 'text' && !isFibTool && (
                  <div className="tv-setting-row">
                    <label className="tv-setting-check-label">
                      <input
                        type="checkbox"
                        data-testid="drawing-appearance-show-text"
                        checked={showText}
                        onChange={(e) => patch({ showText: e.target.checked })}
                      />
                      <span>Show label text</span>
                    </label>
                  </div>
                )}

                {(showText || isFibTool) && (
                  <>
                    <div className="dts-inline-controls">
                      <TradingViewColorPicker
                        color={textColor}
                        showOpacity={false}
                        testId="drawing-appearance-text-color"
                        ariaLabel="Text color"
                        onApply={(hex) => patch({ textColor: hex })}
                      />
                      <select
                        className="tv-setting-select"
                        style={{ minWidth: 68 }}
                        data-testid="drawing-appearance-font-size"
                        value={String(fontSize)}
                        onChange={(e) => patch({ fontSize: Number(e.target.value) })}
                      >
                        {[10, 11, 12, 14, 16, 18, 20, 24].map((sz) => (
                          <option key={sz} value={String(sz)}>
                            {sz}
                          </option>
                        ))}
                      </select>
                      <select
                        className="tv-setting-select"
                        data-custom-drawing-font="true"
                        style={{ minWidth: 165, fontFamily: resolveDrawingFontStack(fontFamily) }}
                        data-testid="drawing-appearance-font-family"
                        value={
                          fontFamily === 'monospace'
                            ? 'Cascadia Mono'
                            : fontFamily === 'serif'
                              ? 'Georgia'
                              : fontFamily
                        }
                        onChange={(e) =>
                          patch({ fontFamily: e.target.value as DrawingFontFamily })
                        }
                      >
                        {DRAWING_FONT_OPTIONS.map((opt) => (
                          <option
                            key={opt.value}
                            data-custom-drawing-font="true"
                            value={opt.value}
                            style={{ fontFamily: opt.cssStack }}
                          >
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className={`dts-icon-toggle ${fontItalic ? 'active' : ''}`}
                        data-testid="drawing-appearance-italic"
                        title="Italic"
                        onClick={() => patch({ fontItalic: !fontItalic })}
                      >
                        <Italic size={13} />
                      </button>
                      <button
                        type="button"
                        className={`dts-icon-toggle ${fontBold ? 'active' : ''}`}
                        data-testid="drawing-appearance-bold"
                        title="Bold"
                        onClick={() => patch({ fontBold: !fontBold })}
                      >
                        <Bold size={13} />
                      </button>
                      {!isFibTool && (
                        <button
                          type="button"
                          className={`dts-icon-toggle ${fontUnderline ? 'active' : ''}`}
                          data-testid="drawing-appearance-underline"
                          title="Underline"
                          onClick={() => patch({ fontUnderline: !fontUnderline })}
                        >
                          <Underline size={13} />
                        </button>
                      )}
                    </div>

                    {!isFibTool && (
                      <>
                        <div className="tv-setting-row">
                          <span>Show Interval</span>
                          <input
                            type="checkbox"
                            data-testid="drawing-appearance-show-interval"
                            checked={showInterval}
                            onChange={(e) => patch({ showInterval: e.target.checked })}
                          />
                        </div>

                        <textarea
                          className="dts-textarea"
                          rows={3}
                          placeholder={`Label for ${toolLabel}...`}
                          data-testid="drawing-appearance-text-input"
                          value={drawing.text ?? ''}
                          onChange={(e) => patch({ text: e.target.value.slice(0, 300) })}
                        />

                        <div className="tv-setting-row">
                          <span>TEXT ALIGNMENT</span>
                          <div className="tv-setting-controls">
                            <select
                              className="tv-setting-select"
                              style={{ minWidth: 88 }}
                              data-testid="drawing-appearance-align-v"
                              value={textAlignV}
                              onChange={(e) =>
                                patch({ textAlignV: e.target.value as DrawingTextAlignV })
                              }
                            >
                              <option value="top">Top</option>
                              <option value="middle">Middle</option>
                              <option value="bottom">Bottom</option>
                            </select>
                            <select
                              className="tv-setting-select"
                              style={{ minWidth: 88 }}
                              data-testid="drawing-appearance-align-h"
                              value={textAlignH}
                              onChange={(e) =>
                                patch({ textAlignH: e.target.value as DrawingTextAlignH })
                              }
                            >
                              <option value="left">Left</option>
                              <option value="center">Center</option>
                              <option value="right">Right</option>
                            </select>
                          </div>
                        </div>
                      </>
                    )}
                  </>
                )}
              </div>

              {isFibTool && (
                <div className="dts-group">
                  <div className="dts-group-title">TEXT FORMAT</div>
                  <div className="tv-setting-row">
                    <span>Levels</span>
                    <input
                      type="checkbox"
                      data-testid="drawing-fib-show-levels"
                      checked={fibShowLevels}
                      onChange={(e) => patch({ fibShowLevels: e.target.checked })}
                    />
                  </div>
                  <div className="tv-setting-row">
                    <span>Price</span>
                    <input
                      type="checkbox"
                      data-testid="drawing-fib-show-price"
                      checked={fibShowPrice}
                      onChange={(e) => patch({ fibShowPrice: e.target.checked })}
                    />
                  </div>
                  <div className="tv-setting-row">
                    <span>Percent</span>
                    <input
                      type="checkbox"
                      data-testid="drawing-fib-show-percent"
                      checked={fibShowPercent}
                      onChange={(e) => patch({ fibShowPercent: e.target.checked })}
                    />
                  </div>
                  <div className="tv-setting-row">
                    <span>Text Position</span>
                    <select
                      className="tv-setting-select"
                      style={{ minWidth: 100 }}
                      data-testid="drawing-fib-text-pos"
                      value={fibTextPosition}
                      onChange={(e) =>
                        patch({ fibTextPosition: e.target.value as DrawingTextAlignH })
                      }
                    >
                      <option value="left">Left</option>
                      <option value="center">Center</option>
                      <option value="right">Right</option>
                    </select>
                  </div>
                  <div className="tv-setting-row">
                    <span>Extend Right</span>
                    <input
                      type="checkbox"
                      data-testid="drawing-option-extend-right"
                      checked={extendRight}
                      onChange={(e) => patch({ extendRight: e.target.checked })}
                    />
                  </div>
                  <div className="tv-setting-row">
                    <span>Extend Left</span>
                    <input
                      type="checkbox"
                      data-testid="drawing-option-extend-left"
                      checked={extendLeft}
                      onChange={(e) => patch({ extendLeft: e.target.checked })}
                    />
                  </div>
                  <div className="tv-setting-row">
                    <span>Reverse</span>
                    <input
                      type="checkbox"
                      data-testid="drawing-fib-reverse"
                      checked={fibReverse}
                      onChange={(e) => patch({ fibReverse: e.target.checked })}
                    />
                  </div>
                  <div className="tv-setting-row">
                    <span>UNICOLOR</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <TradingViewColorPicker
                        color={fibUnicolorColor}
                        showOpacity={false}
                        testId="drawing-fib-unicolor-color"
                        ariaLabel="Fib unicolor"
                        onApply={(hex) => patch({ fibUnicolorColor: hex, fibUnicolor: true })}
                      />
                      <input
                        type="checkbox"
                        data-testid="drawing-fib-unicolor-toggle"
                        checked={fibUnicolor}
                        onChange={(e) => patch({ fibUnicolor: e.target.checked })}
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* TOOL-SPECIFIC OPTIONS / EDGE */}
              <div className="dts-group">
                <div className="dts-group-title">
                  {drawing.tool === 'path' ? 'ARROW & EDGE' : 'EDGE & OPTIONS'}
                </div>

                {drawing.tool === 'path' && (
                  <>
                    <div className="tv-setting-row">
                      <span>First Point Arrow</span>
                      <div className="tv-setting-controls">
                        <input
                          type="checkbox"
                          data-testid="drawing-option-arrow-start"
                          checked={arrowStart}
                          onChange={(e) => patch({ arrowStart: e.target.checked })}
                        />
                        <select
                          className="tv-setting-select"
                          style={{ minWidth: 94 }}
                          value={arrowStart ? 'arrow' : 'none'}
                          onChange={(e) => patch({ arrowStart: e.target.value === 'arrow' })}
                        >
                          <option value="arrow">arrow</option>
                          <option value="none">none</option>
                        </select>
                      </div>
                    </div>
                    <div className="tv-setting-row">
                      <span>Second / End Arrow</span>
                      <div className="tv-setting-controls">
                        <input
                          type="checkbox"
                          data-testid="drawing-option-arrow-end"
                          checked={arrowEnd}
                          onChange={(e) => patch({ arrowEnd: e.target.checked })}
                        />
                        <select
                          className="tv-setting-select"
                          style={{ minWidth: 94 }}
                          value={arrowEnd ? 'arrow' : 'none'}
                          onChange={(e) => patch({ arrowEnd: e.target.value === 'arrow' })}
                        >
                          <option value="arrow">arrow</option>
                          <option value="none">none</option>
                        </select>
                      </div>
                    </div>
                  </>
                )}

                {isPositionTool && (
                  <>
                    <div className="tv-setting-row">
                      <span>Compress Labels</span>
                      <input
                        type="checkbox"
                        data-testid="drawing-pos-compress"
                        checked={compress}
                        onChange={(e) => patch({ compress: e.target.checked })}
                      />
                    </div>
                    <div className="tv-setting-row">
                      <span>Account Size</span>
                      <input
                        type="number"
                        step="any"
                        min={1}
                        className="tv-setting-input narrow"
                        style={{ minWidth: 110, width: 110 }}
                        data-testid="drawing-pos-account-size"
                        value={accountSize}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && v > 0) patch({ accountSize: v });
                        }}
                      />
                    </div>
                    <div className="tv-setting-row">
                      <span>Risk (0.00-1.00)</span>
                      <input
                        type="number"
                        step={0.01}
                        min={0.01}
                        max={1}
                        className="tv-setting-input narrow"
                        style={{ minWidth: 110, width: 110 }}
                        data-testid="drawing-pos-risk"
                        value={riskValue}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && v >= 0 && v <= 1) patch({ riskValue: v });
                        }}
                      />
                    </div>
                    <div className="tv-setting-row">
                      <span>Fees (%)</span>
                      <input
                        type="number"
                        step={0.01}
                        min={0}
                        max={25}
                        className="tv-setting-input narrow"
                        style={{ minWidth: 110, width: 110 }}
                        data-testid="drawing-pos-fees"
                        value={feesPct}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && v >= 0 && v <= 25) patch({ feesPct: v });
                        }}
                      />
                    </div>
                  </>
                )}

                {drawing.tool === 'dateRange' && (
                  <>
                    <div className="tv-setting-row">
                      <span>Extended Top</span>
                      <input
                        type="checkbox"
                        data-testid="drawing-option-extend-top"
                        checked={extendTop}
                        onChange={(e) => patch({ extendTop: e.target.checked })}
                      />
                    </div>
                    <div className="tv-setting-row">
                      <span>Extended Bottom</span>
                      <input
                        type="checkbox"
                        data-testid="drawing-option-extend-bottom"
                        checked={extendBottom}
                        onChange={(e) => patch({ extendBottom: e.target.checked })}
                      />
                    </div>
                  </>
                )}

                {drawing.tool === 'hray' && (
                  <div className="tv-setting-row">
                    <span>Type</span>
                    <select
                      className="tv-setting-select"
                      style={{ minWidth: 100 }}
                      data-testid="drawing-option-hray-type"
                      value={extendLeft && extendRight ? 'BOTH' : extendLeft ? 'LINE_LEFT' : 'RAY'}
                      onChange={(e) => {
                        const val = e.target.value;
                        patch({
                          extendLeft: val === 'LINE_LEFT' || val === 'BOTH',
                          extendRight: val === 'RAY' || val === 'BOTH',
                        });
                      }}
                    >
                      <option value="RAY">RAY (Right)</option>
                      <option value="LINE_LEFT">RAY (Left)</option>
                      <option value="BOTH">FULL LINE</option>
                    </select>
                  </div>
                )}

                {(drawing.tool === 'trendline' || drawing.tool === 'ray' || drawing.tool === 'measure' || drawing.tool === 'rectangle') && (
                  <>
                    <div className="tv-setting-row">
                      <span>Extended Left</span>
                      <input
                        type="checkbox"
                        data-testid="drawing-option-extend-left"
                        checked={extendLeft}
                        onChange={(e) => patch({ extendLeft: e.target.checked })}
                      />
                    </div>
                    <div className="tv-setting-row">
                      <span>{drawing.tool === 'ray' ? 'Type' : 'Extended Right'}</span>
                      {drawing.tool === 'ray' ? (
                        <select
                          className="tv-setting-select"
                          style={{ minWidth: 100 }}
                          data-testid="drawing-option-ray-type"
                          value={extendRight ? 'RAY' : 'LINE'}
                          onChange={(e) =>
                            patch({ extendRight: e.target.value === 'RAY' })
                          }
                        >
                          <option value="RAY">RAY</option>
                          <option value="LINE">SEGMENT</option>
                        </select>
                      ) : (
                        <input
                          type="checkbox"
                          data-testid="drawing-option-extend-right"
                          checked={extendRight}
                          onChange={(e) => patch({ extendRight: e.target.checked })}
                        />
                      )}
                    </div>
                  </>
                )}

                {drawing.tool === 'rectangle' && (
                  <>
                    <div className="tv-setting-row">
                      <span>Extend All</span>
                      <input
                        type="checkbox"
                        data-testid="drawing-option-extend-all"
                        checked={extendAll}
                        onChange={(e) => patch({ extendAll: e.target.checked })}
                      />
                    </div>
                    <div className="tv-setting-row">
                      <span>Show Middle Line</span>
                      <input
                        type="checkbox"
                        data-testid="drawing-option-middle-line"
                        checked={showMiddleLine}
                        onChange={(e) => patch({ showMiddleLine: e.target.checked })}
                      />
                    </div>
                  </>
                )}

                {(drawing.tool === 'hline' ||
                  drawing.tool === 'hray' ||
                  drawing.tool === 'vline' ||
                  drawing.tool === 'trendline' ||
                  drawing.tool === 'measure' ||
                  drawing.tool === 'dateRange' ||
                  drawing.tool === 'path' ||
                  drawing.tool === 'fibRetracement' ||
                  drawing.tool === 'rectangle' ||
                  isPositionTool) && (
                  <div className="tv-setting-row">
                    <span>
                      {drawing.tool === 'measure' ||
                      drawing.tool === 'dateRange' ||
                      drawing.tool === 'path' ||
                      drawing.tool === 'rectangle' ||
                      drawing.tool === 'fibRetracement' ||
                      drawing.tool === 'hray'
                        ? 'Edges'
                        : drawing.tool === 'vline'
                          ? 'Show Time Label'
                          : 'Show Price Label'}
                    </span>
                    <input
                      type="checkbox"
                      data-testid="drawing-option-price-label"
                      checked={showPriceLabel}
                      onChange={(e) => patch({ showPriceLabel: e.target.checked })}
                    />
                  </div>
                )}

                {(drawing.tool === 'trendline' ||
                  drawing.tool === 'ray' ||
                  drawing.tool === 'hray' ||
                  drawing.tool === 'measure' ||
                  drawing.tool === 'dateRange' ||
                  drawing.tool === 'fibRetracement' ||
                  drawing.tool === 'path') && (
                  <div className="tv-setting-row">
                    <span>Information</span>
                    <input
                      type="checkbox"
                      data-testid="drawing-option-stats"
                      checked={showStats}
                      onChange={(e) => patch({ showStats: e.target.checked })}
                    />
                  </div>
                )}

                <div className="tv-setting-row">
                  <span>Lock Drawing Position</span>
                  <input
                    type="checkbox"
                    data-testid="drawing-option-locked"
                    checked={Boolean(drawing.locked)}
                    onChange={(e) => patch({ locked: e.target.checked })}
                  />
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6 }}>
                  <button
                    type="button"
                    className="tv-section-reset-btn"
                    data-testid="drawing-save-default-btn"
                    onClick={handleSaveAsDefault}
                  >
                    <Save size={12} />
                    <span>Save as {toolLabel} default</span>
                  </button>
                  <button
                    type="button"
                    className="tv-section-reset-btn"
                    data-testid="drawing-reset-defaults-btn"
                    onClick={handleResetDefaults}
                  >
                    <RotateCcw size={12} />
                    <span>Reset Defaults</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: SHAPE (EXACT COORDINATES) */}
          {activeTab === 'shape' && (
            <div data-testid="drawing-settings-panel-shape" className="dts-panel">
              {drawing.tool === 'hline' && drawing.points[0] && (
                <div className="dts-group">
                  <div className="dts-group-title">HORIZONTAL LEVEL</div>
                  <div className="tv-setting-row">
                    <span>Y (Price)</span>
                    <input
                      type="number"
                      step="any"
                      className="tv-setting-input"
                      data-testid="drawing-shape-p0-price"
                      value={Number(drawing.points[0].price.toFixed(6))}
                      onChange={(e) =>
                        updatePointCoordinate(0, undefined, Number(e.target.value))
                      }
                    />
                  </div>
                </div>
              )}

              {drawing.tool === 'vline' && drawing.points[0] && (
                <div className="dts-group">
                  <div className="dts-group-title">VERTICAL BAR</div>
                  <div className="tv-setting-row">
                    <span>X (Bar)</span>
                    <input
                      type="number"
                      step={1}
                      className="tv-setting-input"
                      data-testid="drawing-shape-p0-bar"
                      value={findNearestBarIndex(drawing.points[0].timeSec)}
                      onChange={(e) =>
                        updatePointCoordinate(0, Number(e.target.value), undefined)
                      }
                    />
                  </div>
                </div>
              )}

              {(drawing.tool === 'text' || drawing.tool === 'hray') && drawing.points[0] && (
                <div className="dts-group">
                  <div className="dts-group-title">ANCHOR POINT</div>
                  <div className="tv-setting-row">
                    <span>X (Bar)</span>
                    <input
                      type="number"
                      step={1}
                      className="tv-setting-input"
                      data-testid="drawing-shape-p0-bar"
                      value={findNearestBarIndex(drawing.points[0].timeSec)}
                      onChange={(e) =>
                        updatePointCoordinate(0, Number(e.target.value), undefined)
                      }
                    />
                  </div>
                  <div className="tv-setting-row">
                    <span>Y (Price)</span>
                    <input
                      type="number"
                      step="any"
                      className="tv-setting-input"
                      data-testid="drawing-shape-p0-price"
                      value={Number(drawing.points[0].price.toFixed(6))}
                      onChange={(e) =>
                        updatePointCoordinate(0, undefined, Number(e.target.value))
                      }
                    />
                  </div>
                </div>
              )}

              {(drawing.tool === 'trendline' ||
                drawing.tool === 'ray' ||
                drawing.tool === 'measure' ||
                drawing.tool === 'dateRange' ||
                drawing.tool === 'fibRetracement' ||
                drawing.tool === 'rectangle' ||
                drawing.tool === 'path') &&
                (drawing.tool === 'path' ? drawing.points : drawing.points.slice(0, 2)).map((pt, idx) => (
                  <div key={`shape-pt-${idx}`} className="dts-group">
                    <div className="dts-group-title">POINT {idx + 1}</div>
                    <div className="tv-setting-row">
                      <span>X (Bar)</span>
                      <input
                        type="number"
                        step={1}
                        className="tv-setting-input"
                        data-testid={`drawing-shape-p${idx}-bar`}
                        value={findNearestBarIndex(pt.timeSec)}
                        onChange={(e) =>
                          updatePointCoordinate(idx, Number(e.target.value), undefined)
                        }
                      />
                    </div>
                    <div className="tv-setting-row">
                      <span>Y (Price)</span>
                      <input
                        type="number"
                        step="any"
                        className="tv-setting-input"
                        data-testid={`drawing-shape-p${idx}-price`}
                        value={Number(pt.price.toFixed(6))}
                        onChange={(e) =>
                          updatePointCoordinate(idx, undefined, Number(e.target.value))
                        }
                      />
                    </div>
                  </div>
                ))}

              {isPositionTool && drawing.points.length >= 3 && (
                <>
                  <div className="dts-group">
                    <div className="dts-group-title">ENTRY</div>
                    <div className="tv-setting-row">
                      <span>Entry X (Bar)</span>
                      <input
                        type="number"
                        step={1}
                        className="tv-setting-input"
                        data-testid="drawing-shape-p0-bar"
                        value={findNearestBarIndex(drawing.points[0].timeSec)}
                        onChange={(e) =>
                          updatePointCoordinate(0, Number(e.target.value), undefined)
                        }
                      />
                    </div>
                    <div className="tv-setting-row">
                      <span>Entry Price</span>
                      <input
                        type="number"
                        step="any"
                        className="tv-setting-input"
                        data-testid="drawing-shape-p0-price"
                        value={Number(drawing.points[0].price.toFixed(6))}
                        onChange={(e) =>
                          updatePointCoordinate(0, undefined, Number(e.target.value))
                        }
                      />
                    </div>
                  </div>
                  <div className="dts-group">
                    <div className="dts-group-title">TARGET &amp; STOP</div>
                    <div className="tv-setting-row">
                      <span>Target Profit Price</span>
                      <input
                        type="number"
                        step="any"
                        className="tv-setting-input"
                        data-testid="drawing-shape-p1-price"
                        value={Number(drawing.points[1].price.toFixed(6))}
                        onChange={(e) =>
                          updatePointCoordinate(1, undefined, Number(e.target.value))
                        }
                      />
                    </div>
                    <div className="tv-setting-row">
                      <span>Stop Loss Price</span>
                      <input
                        type="number"
                        step="any"
                        className="tv-setting-input"
                        data-testid="drawing-shape-p2-price"
                        value={Number(drawing.points[2].price.toFixed(6))}
                        onChange={(e) =>
                          updatePointCoordinate(2, undefined, Number(e.target.value))
                        }
                      />
                    </div>
                    <div className="tv-setting-row">
                      <span>Right Edge X (Bar)</span>
                      <input
                        type="number"
                        step={1}
                        className="tv-setting-input"
                        data-testid="drawing-shape-p1-bar"
                        value={findNearestBarIndex(drawing.points[1].timeSec)}
                        onChange={(e) => {
                          updatePositionRightEdgeBar(Number(e.target.value));
                        }}
                      />
                    </div>
                  </div>
                </>
              )}

              {drawing.tool === 'brush' && drawing.points[0] && (
                <div className="dts-group">
                  <div className="dts-group-title">STROKE ORIGIN ({drawing.points.length} vertices)</div>
                  <div className="tv-setting-row">
                    <span>Start X (Bar)</span>
                    <input
                      type="number"
                      step={1}
                      className="tv-setting-input"
                      data-testid="drawing-shape-p0-bar"
                      value={findNearestBarIndex(drawing.points[0].timeSec)}
                      onChange={(e) => shiftBrushOrigin(Number(e.target.value), undefined)}
                    />
                  </div>
                  <div className="tv-setting-row">
                    <span>Start Y (Price)</span>
                    <input
                      type="number"
                      step="any"
                      className="tv-setting-input"
                      data-testid="drawing-shape-p0-price"
                      value={Number(drawing.points[0].price.toFixed(6))}
                      onChange={(e) => shiftBrushOrigin(undefined, Number(e.target.value))}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: VIEW (TIMEFRAME VISIBILITY) */}
          {activeTab === 'view' && (
            <div data-testid="drawing-settings-panel-view" className="dts-panel">
              {DRAWING_VISIBILITY_LIMITS.map((band) => {
                const state = visibility[band.key];
                const updateBand = (next: Partial<{ enabled: boolean; min: number; max: number }>) => {
                  const merged = {
                    ...state,
                    ...next,
                  };
                  const clampedMin = Math.max(band.min, Math.min(band.max, merged.min));
                  const clampedMax = Math.max(clampedMin, Math.min(band.max, merged.max));
                  patch({
                    visibility: {
                      ...visibility,
                      [band.key]: {
                        enabled: merged.enabled,
                        min: clampedMin,
                        max: clampedMax,
                      },
                    },
                  });
                };

                return (
                  <div key={band.key} className="dts-view-row">
                    <label className="dts-view-toggle">
                      <input
                        type="checkbox"
                        data-testid={`drawing-view-enable-${band.key}`}
                        checked={state.enabled}
                        onChange={(e) => updateBand({ enabled: e.target.checked })}
                      />
                      <span>{band.label}</span>
                    </label>
                    <input
                      type="number"
                      className="tv-setting-input narrow"
                      style={{ width: 60, minWidth: 60, textAlign: 'center', padding: '0 4px' }}
                      min={band.min}
                      max={state.max}
                      disabled={!state.enabled}
                      data-testid={`drawing-view-min-${band.key}`}
                      value={state.min}
                      onChange={(e) => updateBand({ min: Number(e.target.value) })}
                    />
                    <input
                      type="range"
                      className="dts-view-slider"
                      min={band.min}
                      max={band.max}
                      disabled={!state.enabled}
                      data-testid={`drawing-view-slider-${band.key}`}
                      value={state.max}
                      onChange={(e) => updateBand({ max: Number(e.target.value) })}
                    />
                    <input
                      type="number"
                      className="tv-setting-input narrow"
                      style={{ width: 60, minWidth: 60, textAlign: 'center', padding: '0 4px' }}
                      min={state.min}
                      max={band.max}
                      disabled={!state.enabled}
                      data-testid={`drawing-view-max-${band.key}`}
                      value={state.max}
                      onChange={(e) => updateBand({ max: Number(e.target.value) })}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="dts-footer">
          <div className="tv-template-wrap" ref={templateWrapRef}>
            <button
              type="button"
              className="tv-template-btn"
              data-testid="drawing-template-btn"
              onClick={() => {
                setTemplateMenuOpen((v) => !v);
                setPendingApplyTplId(null);
              }}
            >
              <span>Template</span>
              <ChevronDown size={14} />
            </button>

            {templateMenuOpen && (
              <div className="tv-template-popover" data-testid="drawing-template-menu">
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    type="text"
                    className="tv-setting-input"
                    style={{ minWidth: 0, flex: 1, height: 28, fontSize: 12 }}
                    placeholder={`Save ${toolLabel} template...`}
                    data-testid="drawing-template-save-input"
                    value={newTplName}
                    onChange={(e) => setNewTplName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newTplName.trim()) {
                        e.preventDefault();
                        saveDrawingTemplate(drawing.tool, newTplName.trim(), extractStylePayload(drawing));
                        setNewTplName('');
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="tv-cp-btn apply"
                    data-testid="drawing-template-save-btn"
                    onClick={() => {
                      if (newTplName.trim()) {
                        saveDrawingTemplate(drawing.tool, newTplName.trim(), extractStylePayload(drawing));
                        setNewTplName('');
                      }
                    }}
                  >
                    <Save size={12} />
                  </button>
                </div>

                {toolTemplates.length > 0 ? (
                  <div className="tv-template-list">
                    {toolTemplates.map((tpl) => (
                      <div key={tpl.id} className="tv-template-item" data-testid={`drawing-tpl-row-${tpl.id}`}>
                        {renamingId === tpl.id ? (
                          <input
                            type="text"
                            className="tv-setting-input"
                            style={{ minWidth: 0, flex: 1, height: 24, fontSize: 11.5 }}
                            value={renameDraft}
                            data-testid={`drawing-tpl-rename-input-${tpl.id}`}
                            onChange={(e) => setRenameDraft(e.target.value)}
                          />
                        ) : (
                          <button
                            type="button"
                            data-testid={`drawing-tpl-apply-${tpl.id}`}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              textAlign: 'left',
                              background: 'transparent',
                              border: 'none',
                              color: '#E0E3EB',
                              cursor: 'pointer',
                              fontSize: 12,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                            onClick={() => setPendingApplyTplId(tpl.id)}
                          >
                            {tpl.name}
                          </button>
                        )}
                        <div style={{ display: 'inline-flex', gap: 3 }}>
                          {renamingId === tpl.id ? (
                            <button
                              type="button"
                              aria-label="Save rename"
                              onClick={() => {
                                if (renameDraft.trim()) renameDrawingTemplate(tpl.id, renameDraft.trim());
                                setRenamingId(null);
                              }}
                              style={{ background: 'transparent', border: 'none', color: '#089981', cursor: 'pointer', padding: 2 }}
                            >
                              <Check size={13} />
                            </button>
                          ) : (
                            <button
                              type="button"
                              aria-label="Rename template"
                              onClick={() => {
                                setRenamingId(tpl.id);
                                setRenameDraft(tpl.name);
                              }}
                              style={{ background: 'transparent', border: 'none', color: '#868993', cursor: 'pointer', padding: 2 }}
                            >
                              <Pencil size={12} />
                            </button>
                          )}
                          <button
                            type="button"
                            aria-label="Delete template"
                            data-testid={`drawing-tpl-delete-${tpl.id}`}
                            onClick={() => deleteDrawingTemplate(tpl.id)}
                            style={{ background: 'transparent', border: 'none', color: '#F23645', cursor: 'pointer', padding: 2 }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ fontSize: 11.5, color: '#868993', padding: '4px 2px' }}>
                    No {toolLabel} templates saved.
                  </div>
                )}

                {pendingApplyTplId && (
                  <div className="ctx-confirm-row" data-testid="drawing-tpl-confirm">
                    <span>Apply template?</span>
                    <div className="ctx-confirm-actions">
                      <button
                        type="button"
                        className="tv-cp-btn cancel"
                        style={{ height: 22, padding: '0 7px', fontSize: 11 }}
                        onClick={() => setPendingApplyTplId(null)}
                      >
                        No
                      </button>
                      <button
                        type="button"
                        className="tv-cp-btn apply"
                        data-testid="drawing-tpl-confirm-yes"
                        style={{ height: 22, padding: '0 8px', fontSize: 11 }}
                        onClick={() => {
                          const target = toolTemplates.find((x) => x.id === pendingApplyTplId);
                          if (target) {
                            patch({ ...target.settings });
                          }
                          setPendingApplyTplId(null);
                          setTemplateMenuOpen(false);
                        }}
                      >
                        Yes
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="tv-btn-cancel"
              data-testid="drawing-settings-cancel-btn"
              onClick={handleCancel}
            >
              Cancel
            </button>
            <button
              type="button"
              className="tv-btn-ok"
              data-testid="drawing-settings-apply-btn"
              onClick={handleApply}
            >
              Apply
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
