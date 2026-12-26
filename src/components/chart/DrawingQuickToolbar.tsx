import React, { useEffect, useRef, useState } from 'react';
import {
  AlarmClockPlus,
  ArrowUpDown,
  Eye,
  EyeOff,
  GripVertical,
  LayoutGrid,
  Lock,
  Save,
  Send,
  Settings,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import {
  DRAWING_TOOLS_META,
  extractDrawingStylePayload,
  getDefaultDrawingStyleForTool,
  type ChartDrawingObject,
  type DrawingLineStyle,
} from '../../chart-engine';
import { TradingViewColorPicker } from '../common/TradingViewColorPicker';
import { useAppStore } from '../../store/useAppStore';
import { computePositionSizing, RISK_PERCENT_PRESETS } from '../../utils/positionSizer';

export interface DrawingQuickToolbarProps {
  drawing: ChartDrawingObject;
  globalLocked: boolean;
  onUpdate: (partial: Partial<ChartDrawingObject>) => void;
  onOpenSettings: () => void;
  onDelete: () => void;
  onClose: () => void;
}

const LINE_WIDTHS: ReadonlyArray<1 | 2 | 3 | 4> = [1, 2, 3, 4];
const LINE_STYLES: ReadonlyArray<{ id: DrawingLineStyle; label: string }> = [
  { id: 'solid', label: 'Solid' },
  { id: 'dashed', label: 'Dashed' },
  { id: 'dotted', label: 'Dotted' },
];

export const DrawingQuickToolbar: React.FC<DrawingQuickToolbarProps> = ({
  drawing,
  globalLocked,
  onUpdate,
  onOpenSettings,
  onDelete,
  onClose,
}) => {
  const defaults = getDefaultDrawingStyleForTool(drawing.tool);
  const effectiveLineWidth = drawing.lineWidth ?? defaults.lineWidth;
  const effectiveLineStyle = drawing.lineStyle ?? defaults.lineStyle;
  const effectiveOpacity = drawing.opacity ?? defaults.opacity;
  const effectiveFillColor = drawing.fillColor ?? defaults.fillColor;
  const effectiveFillOpacity = drawing.fillOpacity ?? defaults.fillOpacity;
  const effectiveTextBgColor = drawing.textBgColor ?? defaults.textBgColor;
  const effectiveTextBgOpacity = drawing.textBgOpacity ?? defaults.textBgOpacity;
  const effectiveTargetColor = drawing.targetFillColor ?? defaults.targetFillColor;
  const effectiveTargetOpacity = drawing.targetFillOpacity ?? defaults.targetFillOpacity;
  const effectiveStopColor = drawing.stopFillColor ?? defaults.stopFillColor;
  const effectiveStopOpacity = drawing.stopFillOpacity ?? defaults.stopFillOpacity;
  const effectiveTextColor = drawing.textColor ?? defaults.textColor;
  const isLocked = Boolean(drawing.locked || globalLocked);
  const isHidden = drawing.visible === false;

  const toolMeta = DRAWING_TOOLS_META.find((t) => t.id === drawing.tool);
  const hasFavBarVisible = useAppStore((s) => s.showFavoriteBar && s.favoriteDrawingTools.length > 0);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [styleOpen, setStyleOpen] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [saveTplMode, setSaveTplMode] = useState(false);
  const [newTplName, setNewTplName] = useState('');
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const styleWrapRef = useRef<HTMLDivElement | null>(null);
  const templateWrapRef = useRef<HTMLDivElement | null>(null);
  const tplInputRef = useRef<HTMLInputElement | null>(null);

  const drawingTemplates = useAppStore((s) => s.drawingTemplates);
  const saveDrawingTemplate = useAppStore((s) => s.saveDrawingTemplate);
  const deleteDrawingTemplate = useAppStore((s) => s.deleteDrawingTemplate);
  const toolTemplates = drawingTemplates.filter((t) => t.tool === drawing.tool);

  useEffect(() => {
    setStyleOpen(false);
    setTemplateOpen(false);
    setSaveTplMode(false);
    setNewTplName('');
  }, [drawing.id]);

  useEffect(() => {
    if (!styleOpen && !templateOpen) return;
    const onDocDown = (e: MouseEvent) => {
      const node = e.target as Node;
      if (styleOpen && styleWrapRef.current && !styleWrapRef.current.contains(node)) {
        setStyleOpen(false);
      }
      if (templateOpen && templateWrapRef.current && !templateWrapRef.current.contains(node)) {
        setTemplateOpen(false);
        setSaveTplMode(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [styleOpen, templateOpen]);

  useEffect(() => {
    if (saveTplMode) {
      tplInputRef.current?.focus();
    }
  }, [saveTplMode]);

  useEffect(() => {
    if (!isDragging) return;
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const el = barRef.current;
      const parent = el?.parentElement;
      const maxX = parent ? Math.max(8, parent.clientWidth - (el?.offsetWidth ?? 280) - 8) : 1400;
      const maxY = parent ? Math.max(8, parent.clientHeight - (el?.offsetHeight ?? 44) - 8) : 900;
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      setPos({
        x: Math.max(8, Math.min(maxX, dragRef.current.origX + dx)),
        y: Math.max(8, Math.min(maxY, dragRef.current.origY + dy)),
      });
    };
    const onUp = () => {
      dragRef.current = null;
      setIsDragging(false);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [isDragging]);

  const isPositionTool = drawing.tool === 'longPosition' || drawing.tool === 'shortPosition';
  const isProfileTool =
    drawing.tool === 'frvp' ||
    drawing.tool === 'avp' ||
    drawing.tool === 'adp' ||
    drawing.tool === 'frdp' ||
    drawing.tool === 'frvdt';
  const isFibTool = drawing.tool === 'fibRetracement';
  const isHorizontalLineTool = drawing.tool === 'hline' || drawing.tool === 'hray';
  const isSlopedLineTool = drawing.tool === 'trendline' || drawing.tool === 'ray';
  const isAlertableLineTool = isHorizontalLineTool || isSlopedLineTool;
  const openCreateAlertModal = useAppStore((s) => s.openCreateAlertModal);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const paperEquity = useAppStore((s) => s.paperAccount.equity);
  const latestLiveCandle = useAppStore((s) => s.latestLiveCandle);
  const candles = useAppStore((s) => s.candles);
  const placeChartRoutedOrder = useAppStore((s) => s.placeChartRoutedOrder);
  const connectedTradingAccount = useAppStore((s) => s.connectedTradingAccount);
  const [orderFeedback, setOrderFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setOrderFeedback(null);
    return () => {
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    };
  }, [drawing.id]);

  const instruments = useAppStore((s) => s.instruments);
  const activeInstrument = instruments.find(
    (inst) => inst.id === (drawing.instrumentId || selectedInstrumentId) || inst.symbol === selectedSymbol,
  );
  const derivedQtyStep =
    activeInstrument?.quantityPrecision === 0 ||
    activeInstrument?.assetCategory === 'STOCK' ||
    activeInstrument?.assetCategory === 'INDEX' ||
    activeInstrument?.assetCategory === 'OPTIONS' ||
    activeInstrument?.productType === 'FUTURES' ||
    activeInstrument?.productType === 'OPTIONS' ||
    activeInstrument?.dataProvider?.toUpperCase() === 'FYERS'
      ? 1
      : undefined;
  const matchedLiveClose =
    latestLiveCandle &&
    (!latestLiveCandle.symbol || latestLiveCandle.symbol === selectedSymbol)
      ? latestLiveCandle.close
      : null;

  const positionSizing =
    isPositionTool && drawing.points.length >= 3
      ? computePositionSizing({
          side: drawing.tool === 'longPosition' ? 'BUY' : 'SELL',
          entryPrice: drawing.points[0].price,
          targetPrice: drawing.points[1].price,
          stopPrice: drawing.points[2].price,
          accountEquity:
            typeof drawing.accountSize === 'number' && drawing.accountSize > 0
              ? drawing.accountSize
              : paperEquity > 0
                ? paperEquity
                : 100_000,
          riskFraction:
            typeof drawing.riskValue === 'number' && drawing.riskValue > 0
              ? drawing.riskValue
              : 0.01,
          currentMarketPrice:
            matchedLiveClose ??
            (candles.length > 0 ? candles[candles.length - 1].close : null),
          qtyStep: derivedQtyStep,
        })
      : null;
  const hasFillControl =
    drawing.tool === 'measure' ||
    drawing.tool === 'dateRange' ||
    drawing.tool === 'text' ||
    drawing.tool === 'rectangle' ||
    drawing.tool === 'path' ||
    isFibTool;
  const hasTextBgControl = drawing.tool === 'measure' || drawing.tool === 'dateRange';
  const hasStrokeColorControl = !isProfileTool;
  const hasLineControls = drawing.tool !== 'text' && !isProfileTool;
  const hasTextColorControl =
    drawing.tool === 'text' ||
    drawing.tool === 'measure' ||
    drawing.tool === 'dateRange' ||
    drawing.tool === 'rectangle' ||
    isPositionTool ||
    isFibTool ||
    Boolean(drawing.showText);

  const startToolbarDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const el = barRef.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;
    const r = el.getBoundingClientRect();
    const pr = parent.getBoundingClientRect();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: pos ? pos.x : r.left - pr.left,
      origY: pos ? pos.y : r.top - pr.top,
    };
    setIsDragging(true);
  };

  return (
    <div
      ref={barRef}
      className="drawing-quick-toolbar"
      data-testid="drawing-quick-toolbar"
      style={
        pos
          ? { left: `${pos.x}px`, top: `${pos.y}px`, transform: 'none' }
          : hasFavBarVisible
            ? { top: '56px' }
            : undefined
      }
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="dqt-drag-grip"
        title="Drag toolbar"
        aria-label="Drag toolbar"
        onMouseDown={startToolbarDrag}
      >
        <GripVertical size={13} />
      </button>

      {/* TradingView-style Quick Drawing Templates Dropdown (hidden for Volume/Delta/V·D·T Profiles) */}
      {!isProfileTool && (
      <div className="dqt-template-wrap" ref={templateWrapRef}>
        <button
          type="button"
          className={`dqt-btn ${templateOpen ? 'active' : ''}`}
          data-testid="dqt-template-btn"
          title="Drawing templates"
          aria-label="Drawing templates"
          aria-haspopup="menu"
          aria-expanded={templateOpen}
          onClick={() => {
            setStyleOpen(false);
            setTemplateOpen((v) => !v);
            setSaveTplMode(false);
          }}
        >
          <LayoutGrid size={14} />
        </button>

        {templateOpen && (
          <div className="dqt-template-popover" data-testid="dqt-template-popover" role="menu">
            {saveTplMode ? (
              <div className="dqt-template-save-row">
                <input
                  ref={tplInputRef}
                  type="text"
                  className="tv-setting-input dqt-template-input"
                  data-testid="dqt-tpl-save-input"
                  placeholder="Template name..."
                  value={newTplName}
                  onChange={(e) => setNewTplName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newTplName.trim()) {
                      e.preventDefault();
                      saveDrawingTemplate(drawing.tool, newTplName.trim(), extractDrawingStylePayload(drawing));
                      setNewTplName('');
                      setSaveTplMode(false);
                    } else if (e.key === 'Escape') {
                      setSaveTplMode(false);
                    }
                  }}
                />
                <button
                  type="button"
                  className="dqt-template-save-btn"
                  data-testid="dqt-tpl-save-confirm"
                  title="Save template"
                  aria-label="Save template"
                  disabled={!newTplName.trim()}
                  onClick={() => {
                    if (!newTplName.trim()) return;
                    saveDrawingTemplate(drawing.tool, newTplName.trim(), extractDrawingStylePayload(drawing));
                    setNewTplName('');
                    setSaveTplMode(false);
                  }}
                >
                  <Save size={12} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="dqt-template-action"
                data-testid="dqt-tpl-save-toggle"
                role="menuitem"
                onClick={() => setSaveTplMode(true)}
              >
                Save drawing template as...
              </button>
            )}

            <button
              type="button"
              className="dqt-template-action"
              data-testid="dqt-tpl-apply-default"
              role="menuitem"
              onClick={() => {
                onUpdate({ ...getDefaultDrawingStyleForTool(drawing.tool) });
                setTemplateOpen(false);
                setSaveTplMode(false);
              }}
            >
              Apply default drawing template
            </button>

            {toolTemplates.length > 0 && (
              <>
                <div className="dqt-template-divider" />
                <div className="dqt-template-list">
                  {toolTemplates.map((tpl) => (
                    <div key={tpl.id} className="dqt-template-row" data-testid={`dqt-tpl-row-${tpl.id}`}>
                      <button
                        type="button"
                        className="dqt-template-apply"
                        data-testid={`dqt-tpl-apply-${tpl.id}`}
                        role="menuitem"
                        onClick={() => {
                          onUpdate({ ...tpl.settings });
                          setTemplateOpen(false);
                          setSaveTplMode(false);
                        }}
                      >
                        <span
                          className="dqt-template-dot"
                          style={{ backgroundColor: tpl.settings.color || drawing.color || '#2962FF' }}
                        />
                        <span className="dqt-template-name">{tpl.name}</span>
                      </button>
                      <button
                        type="button"
                        className="dqt-template-delete"
                        data-testid={`dqt-tpl-delete-${tpl.id}`}
                        title={`Delete ${tpl.name}`}
                        aria-label={`Delete template ${tpl.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteDrawingTemplate(tpl.id);
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>
      )}

      <span
        className="dqt-tool-badge"
        data-testid="dqt-tool-label"
        style={{ cursor: isDragging ? 'grabbing' : 'grab', userSelect: 'none' }}
        onMouseDown={startToolbarDrag}
      >
        {toolMeta?.label ?? drawing.tool}
      </span>

      {/* 1-Click Unified Profile Mode Switcher (Volume vs Delta) */}
      {(drawing.tool === 'frvp' || drawing.tool === 'frdp' || drawing.tool === 'avp' || drawing.tool === 'adp') && (
        <div
          data-testid="dqt-profile-mode-group"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
            background: 'rgba(255, 255, 255, 0.08)',
            borderRadius: 4,
            padding: 2,
            marginLeft: 4,
          }}
        >
          <button
            type="button"
            data-testid="dqt-profile-mode-vol"
            title="Switch to Volume Profile"
            onClick={(e) => {
              e.stopPropagation();
              if (drawing.tool === 'frdp') onUpdate({ tool: 'frvp' });
              if (drawing.tool === 'adp') onUpdate({ tool: 'avp' });
            }}
            style={{
              background: (drawing.tool === 'frvp' || drawing.tool === 'avp') ? '#2962FF' : 'transparent',
              color: (drawing.tool === 'frvp' || drawing.tool === 'avp') ? '#FFFFFF' : '#848E9C',
              border: 'none',
              borderRadius: 3,
              padding: '2px 6px',
              fontSize: '10px',
              fontWeight: 600,
              cursor: (drawing.tool === 'frvp' || drawing.tool === 'avp') ? 'default' : 'pointer',
            }}
          >
            VOL
          </button>
          <button
            type="button"
            data-testid="dqt-profile-mode-delta"
            title="Switch to Delta Profile"
            onClick={(e) => {
              e.stopPropagation();
              if (drawing.tool === 'frvp') onUpdate({ tool: 'frdp' });
              if (drawing.tool === 'avp') onUpdate({ tool: 'adp' });
            }}
            style={{
              background: (drawing.tool === 'frdp' || drawing.tool === 'adp') ? '#F23645' : 'transparent',
              color: (drawing.tool === 'frdp' || drawing.tool === 'adp') ? '#FFFFFF' : '#848E9C',
              border: 'none',
              borderRadius: 3,
              padding: '2px 6px',
              fontSize: '10px',
              fontWeight: 600,
              cursor: (drawing.tool === 'frdp' || drawing.tool === 'adp') ? 'default' : 'pointer',
            }}
          >
            DELTA
          </button>
        </div>
      )}

      {/* 1-Click StdDev Band Toggles for Anchored VWAP */}
      {drawing.tool === 'avwap' && (
        <div
          data-testid="dqt-avwap-bands-group"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
            background: 'rgba(255, 255, 255, 0.08)',
            borderRadius: 4,
            padding: 2,
            marginLeft: 4,
          }}
        >
          {(
            [
              { key: 'avwapBand1Enabled', label: '±1σ', def: true },
              { key: 'avwapBand2Enabled', label: '±2σ', def: true },
              { key: 'avwapBand3Enabled', label: '±3σ', def: false },
            ] as const
          ).map((b) => {
            const on = (drawing[b.key] ?? b.def) === true;
            return (
              <button
                key={b.key}
                type="button"
                data-testid={`dqt-${b.key}`}
                title={`Toggle ${b.label} Band`}
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdate({ [b.key]: !on });
                }}
                style={{
                  background: on ? '#2962FF' : 'transparent',
                  color: on ? '#FFFFFF' : '#848E9C',
                  border: 'none',
                  borderRadius: 3,
                  padding: '2px 5px',
                  fontSize: '10px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {b.label}
              </button>
            );
          })}
        </div>
      )}

      {(hasStrokeColorControl ||
        isPositionTool ||
        hasFillControl ||
        hasTextBgControl ||
        hasTextColorControl ||
        hasLineControls) && <div className="dqt-divider" />}

      {/* Stroke / Primary color */}
      {hasStrokeColorControl && (
        <TradingViewColorPicker
          color={drawing.color}
          opacity={effectiveOpacity}
          testId="dqt-stroke-color"
          ariaLabel="Stroke color"
          onApply={(color, opacity) => onUpdate({ color, opacity })}
        />
      )}

      {/* Target & Stop colors for Long / Short Position */}
      {isPositionTool && (
        <>
          <TradingViewColorPicker
            color={effectiveTargetColor}
            opacity={effectiveTargetOpacity}
            testId="dqt-target-fill-color"
            ariaLabel="Profit target color"
            onApply={(targetFillColor, targetFillOpacity) =>
              onUpdate({ targetFillColor, targetFillOpacity })
            }
          />
          <TradingViewColorPicker
            color={effectiveStopColor}
            opacity={effectiveStopOpacity}
            testId="dqt-stop-fill-color"
            ariaLabel="Stop loss color"
            onApply={(stopFillColor, stopFillOpacity) =>
              onUpdate({ stopFillColor, stopFillOpacity })
            }
          />
        </>
      )}

      {/* Fill color for measure / dateRange / text / rectangle / path */}
      {hasFillControl && (
        <TradingViewColorPicker
          color={effectiveFillColor}
          opacity={effectiveFillOpacity}
          testId="dqt-fill-color"
          ariaLabel="Fill color"
          onApply={(fillColor, fillOpacity) =>
            onUpdate({ fillColor, fillOpacity, showFill: true })
          }
        />
      )}

      {/* Text background pill color for Price Range */}
      {hasTextBgControl && (
        <TradingViewColorPicker
          color={effectiveTextBgColor}
          opacity={effectiveTextBgOpacity}
          testId="dqt-text-bg-color"
          ariaLabel="Badge background color"
          onApply={(textBgColor, textBgOpacity) =>
            onUpdate({ textBgColor, textBgOpacity, showTextBg: true })
          }
        />
      )}

      {/* Text color for text tool or enabled label */}
      {hasTextColorControl && (
        <TradingViewColorPicker
          color={effectiveTextColor}
          showOpacity={false}
          testId="dqt-text-color"
          ariaLabel="Text color"
          onApply={(textColor) => onUpdate({ textColor })}
        />
      )}

      {/* Line Thickness + Dash Style dropdown */}
      {hasLineControls && (
        <div className="dqt-style-wrap" ref={styleWrapRef}>
          <button
            type="button"
            className="dqt-btn dqt-style-trigger"
            data-testid="dqt-line-style-btn"
            title="Line thickness & style"
            onClick={() => setStyleOpen((v) => !v)}
          >
            <span
              className="dqt-line-preview"
              style={{
                borderTopWidth: Math.min(4, Math.max(1, effectiveLineWidth)),
                borderTopStyle: effectiveLineStyle,
                borderTopColor: drawing.color,
              }}
            />
            <span className="dqt-width-tag">{effectiveLineWidth}px</span>
          </button>

          {styleOpen && (
            <div className="dqt-style-popover" data-testid="dqt-line-style-popover">
              <div className="dqt-style-section-label">Thickness</div>
              <div className="dqt-style-chips">
                {LINE_WIDTHS.map((w) => (
                  <button
                    key={w}
                    type="button"
                    data-testid={`dqt-width-${w}`}
                    className={`dqt-chip ${effectiveLineWidth === w ? 'active' : ''}`}
                    onClick={() => onUpdate({ lineWidth: w })}
                  >
                    {w}px
                  </button>
                ))}
              </div>
              <div className="dqt-style-section-label">Style</div>
              <div className="dqt-style-chips">
                {LINE_STYLES.map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    data-testid={`dqt-dash-${st.id}`}
                    className={`dqt-chip ${effectiveLineStyle === st.id ? 'active' : ''}`}
                    onClick={() => onUpdate({ lineStyle: st.id })}
                  >
                    {st.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <div className="dqt-divider" />

      {isPositionTool && drawing.points.length >= 3 && positionSizing && (
        <>
          <select
            data-testid="drawing-quick-risk-select"
            aria-label="Position Risk Percent"
            title="Risk % of Account Equity (auto-calculates Quantity)"
            value={Number(((drawing.riskValue ?? 0.01) * 100).toFixed(2))}
            onChange={(e) => {
              const pct = Number(e.target.value);
              if (Number.isFinite(pct) && pct > 0 && pct <= 100) {
                onUpdate({
                  riskValue: pct / 100,
                  accountSize:
                    typeof drawing.accountSize === 'number' && drawing.accountSize > 0
                      ? drawing.accountSize
                      : paperEquity > 0
                        ? paperEquity
                        : 100_000,
                });
              }
            }}
            style={{
              height: 24,
              background: 'rgba(15, 23, 42, 0.72)',
              border: '1px solid rgba(148, 163, 184, 0.28)',
              borderRadius: 4,
              color: '#E2E8F0',
              fontSize: 11,
              fontWeight: 600,
              padding: '0 4px',
              cursor: 'pointer',
              outline: 'none',
            }}
          >
            {!RISK_PERCENT_PRESETS.includes(
              Number(((drawing.riskValue ?? 0.01) * 100).toFixed(2)) as (typeof RISK_PERCENT_PRESETS)[number],
            ) && (
              <option value={Number(((drawing.riskValue ?? 0.01) * 100).toFixed(2))}>
                Risk {Number(((drawing.riskValue ?? 0.01) * 100).toFixed(2))}%
              </option>
            )}
            {RISK_PERCENT_PRESETS.map((pct) => (
              <option key={pct} value={pct}>
                Risk {pct}%
              </option>
            ))}
          </select>

          <span
            data-testid="drawing-quick-sizing-summary"
            style={{
              fontSize: 11,
              fontWeight: 600,
              fontVariantNumeric: 'tabular-nums',
              color: '#94A3B8',
              padding: '0 4px',
              whiteSpace: 'nowrap',
            }}
          >
            1:{positionSizing.riskRewardRatio.toFixed(1)}
          </span>

          <button
            type="button"
            data-testid="drawing-quick-place-order"
            disabled={!positionSizing.valid}
            title={`1-Click Place ${positionSizing.orderType} ${positionSizing.side} (${positionSizing.recommendedQty}) with SL & TP on ${connectedTradingAccount}`}
            onClick={() => {
              if (!positionSizing.valid) return;
              const res = placeChartRoutedOrder({
                side: positionSizing.side,
                type: positionSizing.orderType,
                qty: positionSizing.recommendedQty,
                price: positionSizing.entryPrice,
                stopLoss: positionSizing.stopPrice,
                takeProfit: positionSizing.targetPrice,
                entryReferencePrice: positionSizing.entryPrice,
                symbol: selectedSymbol,
                instrumentId: drawing.instrumentId || selectedInstrumentId || selectedSymbol,
              });
              if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
              setOrderFeedback(
                res.ok
                  ? {
                      ok: true,
                      text: `${positionSizing.side} ${positionSizing.recommendedQty} (${positionSizing.orderType}) ✓`,
                    }
                  : {
                      ok: false,
                      text: res.reason || 'Order blocked',
                    },
              );
              feedbackTimerRef.current = setTimeout(() => setOrderFeedback(null), 3200);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              height: 24,
              padding: '0 8px',
              borderRadius: 4,
              border: 'none',
              background: positionSizing.side === 'BUY' ? '#089981' : '#F23645',
              color: '#FFFFFF',
              fontSize: 11,
              fontWeight: 700,
              fontVariantNumeric: 'tabular-nums',
              cursor: positionSizing.valid ? 'pointer' : 'not-allowed',
              opacity: positionSizing.valid ? 1 : 0.45,
              whiteSpace: 'nowrap',
            }}
          >
            <Send size={11} />
            <span>
              {positionSizing.side === 'BUY' ? 'Buy' : 'Sell'} {positionSizing.recommendedQty}
            </span>
            <span
              style={{
                fontSize: 9,
                padding: '0 3px',
                borderRadius: 2,
                background: 'rgba(0,0,0,0.22)',
                letterSpacing: '0.02em',
              }}
            >
              {positionSizing.orderType === 'MARKET'
                ? 'MKT'
                : positionSizing.orderType === 'LIMIT'
                  ? 'LMT'
                  : 'STP'}
            </span>
          </button>

          {orderFeedback && (
            <span
              data-testid="drawing-quick-order-feedback"
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                color: orderFeedback.ok ? '#34D399' : '#FB7185',
                padding: '0 4px',
                whiteSpace: 'nowrap',
              }}
            >
              {orderFeedback.text}
            </span>
          )}

          <button
            type="button"
            className="dqt-btn"
            data-testid="drawing-quick-flip"
            title="Reverse Long / Short Position"
            aria-label="Reverse Position"
            onClick={() => {
              const entry = drawing.points[0];
              const tgt = drawing.points[1];
              const stp = drawing.points[2];
              const nextTool = drawing.tool === 'longPosition' ? 'shortPosition' : 'longPosition';
              const distTgt = Math.abs(tgt.price - entry.price);
              const distStp = Math.abs(stp.price - entry.price);
              const nextTgtPrice =
                nextTool === 'longPosition'
                  ? entry.price + distTgt
                  : Math.max(1e-8, entry.price - distTgt);
              const nextStpPrice =
                nextTool === 'longPosition'
                  ? Math.max(1e-8, entry.price - distStp)
                  : entry.price + distStp;
              onUpdate({
                tool: nextTool,
                points: [
                  entry,
                  { ...tgt, price: nextTgtPrice },
                  { ...stp, price: nextStpPrice },
                ],
              });
            }}
          >
            <ArrowUpDown size={14} />
          </button>
        </>
      )}

      {/* Create Alert button on horizontal line, horizontal ray, trendline, or ray */}
      {isAlertableLineTool && (
        <button
          type="button"
          className="dqt-btn"
          data-testid="drawing-quick-alert"
          title={isSlopedLineTool ? 'Create dynamic alert on this trendline' : 'Create alert on this line'}
          aria-label="Create alert"
          onClick={() => {
            if (isSlopedLineTool && drawing.points.length >= 2) {
              const p1 = drawing.points[0];
              const p2 = drawing.points[1];
              openCreateAlertModal({
                symbol: selectedSymbol,
                instrumentId: drawing.instrumentId || selectedInstrumentId,
                price: p2.price,
                drawingId: drawing.id,
                sourceKind: 'drawing_trendline',
                trendlineAnchor: {
                  timeSec1: p1.timeSec,
                  price1: p1.price,
                  timeSec2: p2.timeSec,
                  price2: p2.price,
                },
              });
              return;
            }
            const linePrice = drawing.points[0]?.price ?? 0;
            openCreateAlertModal({
              symbol: selectedSymbol,
              instrumentId: drawing.instrumentId || selectedInstrumentId,
              price: linePrice,
              drawingId: drawing.id,
              sourceKind: 'price',
            });
          }}
        >
          <AlarmClockPlus size={14} />
        </button>
      )}

      <button
        type="button"
        className="dqt-btn"
        data-testid="drawing-quick-settings"
        title="Tool Settings (Double-click drawing)"
        aria-label="Tool Settings"
        onClick={onOpenSettings}
      >
        <Settings size={14} />
      </button>

      <button
        type="button"
        className={`dqt-btn ${isLocked ? 'active' : ''}`}
        data-testid="drawing-quick-lock"
        title={
          globalLocked
            ? 'All drawings locked globally (unlock in left toolbar)'
            : drawing.locked
              ? 'Unlock drawing'
              : 'Lock drawing position'
        }
        aria-label={isLocked ? 'Unlock drawing' : 'Lock drawing'}
        onClick={() => onUpdate({ locked: !drawing.locked })}
      >
        {isLocked ? <Lock size={14} /> : <Unlock size={14} />}
      </button>

      <button
        type="button"
        className={`dqt-btn ${isHidden ? 'active' : ''}`}
        data-testid="drawing-quick-visibility"
        title={isHidden ? 'Show drawing' : 'Hide drawing'}
        aria-label={isHidden ? 'Show drawing' : 'Hide drawing'}
        onClick={() => onUpdate({ visible: isHidden })}
      >
        {isHidden ? <EyeOff size={14} /> : <Eye size={14} />}
      </button>

      <button
        type="button"
        className="dqt-btn danger"
        data-testid="drawing-quick-delete"
        title={isLocked ? 'Unlock drawing to delete' : 'Delete drawing'}
        aria-label="Delete drawing"
        disabled={isLocked}
        onClick={onDelete}
      >
        <Trash2 size={14} />
      </button>

      <button
        type="button"
        className="dqt-btn"
        data-testid="drawing-quick-close"
        title="Deselect drawing"
        aria-label="Close toolbar"
        onClick={onClose}
      >
        <X size={14} />
      </button>
    </div>
  );
};
