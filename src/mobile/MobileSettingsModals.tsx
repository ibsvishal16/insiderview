import React, { memo, useEffect, useRef, useState } from 'react';
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  Bell,
  Check,
  ChevronDown,
  Droplets,
  GripHorizontal,
  Lock,
  PaintBucket,
  Palette,
  RotateCcw,
  Trash2,
  Type,
  Unlock,
  Volume2,
  X,
} from 'lucide-react';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine/chart-settings';
import type { ChartDrawingObject, DrawingLineStyle } from '../chart-engine/drawing-tools';
import { ALERT_SOUND_OPTIONS, alertAudioManager, normalizeAlertSoundType } from '../utils/alert-audio';
import type {
  AlertSoundType,
  ChartSettings,
  PriceAlertCondition,
  PriceAlertItem,
  PriceAlertTriggerMode,
} from '../types/market';

const HEX6_RE = /^#[0-9a-fA-F]{6}$/;
function safeHexColor(val: string | undefined, fallback = '#38BDF8'): string {
  return val && HEX6_RE.test(val) ? val : fallback;
}

interface ModalPalette {
  bg: string;
  surface: string;
  surfaceAlt: string;
  inputBg: string;
  border: string;
  borderStrong: string;
  text: string;
  textStrong: string;
  muted: string;
  accent: string;
  accentSoft: string;
  accentText: string;
  green: string;
  red: string;
}

const DRAWING_COLOR_SWATCHES = [
  '#38BDF8',
  '#2962FF',
  '#089981',
  '#10B981',
  '#F23645',
  '#F59E0B',
  '#A855F7',
  '#EC4899',
  '#14B8A6',
  '#EAB308',
  '#F8FAFC',
  '#94A3B8',
] as const;

const CANDLE_PRESETS = [
  {
    id: 'tv',
    label: 'Insiderview Classic',
    bull: '#089981',
    bear: '#F23645',
  },
  {
    id: 'blue_amber',
    label: 'Blue / Amber',
    bull: '#2962FF',
    bear: '#F59E0B',
  },
  {
    id: 'emerald_rose',
    label: 'Emerald / Rose',
    bull: '#10B981',
    bear: '#F43F5E',
  },
  {
    id: 'mono',
    label: 'Mono Light / Slate',
    bull: '#F8FAFC',
    bear: '#64748B',
  },
] as const;

export const MobileDrawingSettingsModal: React.FC<{
  open: boolean;
  drawing: ChartDrawingObject | null;
  palette: ModalPalette;
  onUpdate: (updated: ChartDrawingObject) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
  onBackdropClose?: () => void;
  hasLinkedAlert?: boolean;
  onOpenAlert?: () => void;
}> = memo(({ open, drawing, palette: P, onUpdate, onDelete, onClose, onBackdropClose, hasLinkedAlert, onOpenAlert }) => {
  const colorRafRef = useRef<number | null>(null);
  const lastColorEmitRef = useRef<number>(0);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [widthDropdownOpen, setWidthDropdownOpen] = useState(false);
  const dragStateRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    pointerId: number | null;
  }>({ active: false, startX: 0, startY: 0, originX: 0, originY: 0, pointerId: null });

  useEffect(() => {
    if (colorRafRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(colorRafRef.current);
      colorRafRef.current = null;
    }
    if (open) {
      setDragOffset({ x: 0, y: 0 });
      setWidthDropdownOpen(false);
      dragStateRef.current.active = false;
    }
  }, [open, drawing?.id]);

  const applySheetDragMove = (clientX: number, clientY: number) => {
    const st = dragStateRef.current;
    if (!st.active) return;
    const rawX = st.originX + (clientX - st.startX);
    const rawY = st.originY + (clientY - st.startY);
    const vw = typeof window !== 'undefined' ? window.innerWidth : 420;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const rect = sheetRef.current?.getBoundingClientRect();
    const sheetW = rect && rect.width > 0 ? rect.width : Math.min(420, vw - 16);
    const sheetH = rect && rect.height > 0 ? rect.height : Math.min(420, vh * 0.65);
    const maxDx = Math.max(40, Math.floor((vw - sheetW) / 2) + 80);
    const maxUp = Math.max(120, Math.floor(vh - sheetH - 16));
    const clampedX = Math.max(-maxDx, Math.min(maxDx, rawX));
    const clampedY = Math.max(-maxUp, Math.min(120, rawY));
    setDragOffset({ x: Math.round(clampedX), y: Math.round(clampedY) });
  };

  useEffect(() => {
    return () => {
      if (colorRafRef.current !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(colorRafRef.current);
      }
    };
  }, []);

  if (!open || !drawing) return null;

  const color = safeHexColor(drawing.color, '#38BDF8');
  const lineWidth = drawing.lineWidth || 2;
  const lineStyle: DrawingLineStyle = drawing.lineStyle || 'solid';
  const opacity = drawing.opacity ?? 1;

  const isZoneTool =
    drawing.tool === 'rectangle' ||
    drawing.tool === 'measure' ||
    drawing.tool === 'dateRange' ||
    drawing.tool === 'longPosition' ||
    drawing.tool === 'shortPosition';
  const isExtendTool =
    drawing.tool === 'trendline' || drawing.tool === 'ray' || drawing.tool === 'hray';
  const isTextCapable = drawing.tool === 'text' || drawing.tool === 'rectangle';

  const patch = (partial: Partial<ChartDrawingObject>) => {
    onUpdate({
      ...drawing,
      ...partial,
      updatedAtMs: Date.now(),
    });
  };

  const patchThrottled = (partial: Partial<ChartDrawingObject>) => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (
      typeof window === 'undefined' ||
      typeof window.requestAnimationFrame !== 'function' ||
      now - lastColorEmitRef.current >= 16
    ) {
      if (colorRafRef.current !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(colorRafRef.current);
        colorRafRef.current = null;
      }
      lastColorEmitRef.current = now;
      patch(partial);
      return;
    }
    if (colorRafRef.current !== null) {
      window.cancelAnimationFrame(colorRafRef.current);
    }
    colorRafRef.current = window.requestAnimationFrame(() => {
      colorRafRef.current = null;
      lastColorEmitRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now();
      patch(partial);
    });
  };

  return (
    <div
      data-testid="mobile-drawing-settings-modal"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          if (onBackdropClose) onBackdropClose();
          else onClose();
        }
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 70,
        backgroundColor: 'rgba(6, 10, 18, 0.72)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
        padding: 8,
      }}
    >
      <div
        ref={sheetRef}
        data-testid="mobile-drawing-settings-sheet"
        onPointerDown={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 420,
          maxHeight: '82vh',
          overflowY: 'auto',
          overscrollBehavior: 'contain',
          borderRadius: 14,
          backgroundColor: P.surface,
          border: `1px solid ${P.borderStrong}`,
          boxShadow: '0 -12px 40px rgba(0,0,0,0.55)',
          padding: '8px 14px calc(14px + env(safe-area-inset-bottom, 0px))',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0)`,
          willChange: 'transform',
        }}
      >
        {/* Touch-Movable Drag Handle Bar */}
        <div
          data-testid="mobile-drawing-settings-drag-handle"
          role="slider"
          aria-label="Drag to move tool settings"
          aria-valuetext={`${dragOffset.x}, ${dragOffset.y}`}
          onPointerDown={(e) => {
            e.stopPropagation();
            dragStateRef.current = {
              active: true,
              startX: e.clientX,
              startY: e.clientY,
              originX: dragOffset.x,
              originY: dragOffset.y,
              pointerId: e.pointerId,
            };
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // Non-fatal in synthetic environments
            }
          }}
          onPointerMove={(e) => {
            if (!dragStateRef.current.active) return;
            e.stopPropagation();
            applySheetDragMove(e.clientX, e.clientY);
          }}
          onPointerUp={(e) => {
            if (!dragStateRef.current.active) return;
            e.stopPropagation();
            dragStateRef.current.active = false;
            try {
              e.currentTarget.releasePointerCapture(e.pointerId);
            } catch {
              // Non-fatal
            }
          }}
          onPointerCancel={() => {
            dragStateRef.current.active = false;
          }}
          onTouchStart={(e) => {
            if (typeof window !== 'undefined' && 'PointerEvent' in window && dragStateRef.current.active) return;
            const t = e.touches[0];
            if (!t) return;
            e.stopPropagation();
            dragStateRef.current = {
              active: true,
              startX: t.clientX,
              startY: t.clientY,
              originX: dragOffset.x,
              originY: dragOffset.y,
              pointerId: null,
            };
          }}
          onTouchMove={(e) => {
            if (dragStateRef.current.pointerId !== null) return;
            const t = e.touches[0];
            if (!t || !dragStateRef.current.active) return;
            e.stopPropagation();
            applySheetDragMove(t.clientX, t.clientY);
          }}
          onTouchEnd={() => {
            if (dragStateRef.current.pointerId !== null) return;
            dragStateRef.current.active = false;
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            padding: '5px 0 3px',
            cursor: 'grab',
            touchAction: 'none',
            userSelect: 'none',
            color: P.muted,
          }}
        >
          <span
            style={{
              width: 36,
              height: 4,
              borderRadius: 99,
              backgroundColor: P.borderStrong,
            }}
          />
          <GripHorizontal size={14} aria-hidden="true" />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{
                width: 14,
                height: 14,
                borderRadius: 999,
                backgroundColor: color,
                border: '1.5px solid rgba(255,255,255,0.55)',
              }}
            />
            <Palette size={15} color={P.muted} aria-hidden="true" />
            <label
              title="Custom Stroke Color"
              aria-label="Custom Stroke Color"
              style={{ display: 'inline-flex', alignItems: 'center', cursor: 'pointer' }}
            >
              <input
                type="color"
                data-testid="mobile-drawing-color-input"
                value={safeHexColor(color, '#38BDF8')}
                onChange={(e) => patchThrottled({ color: e.target.value })}
                style={{ width: 26, height: 22, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
              />
            </label>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Drawing Settings"
            title="Close"
            style={{ background: 'transparent', border: 'none', color: P.muted, padding: 4, cursor: 'pointer' }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Icon-Only Stroke Color Swatches */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 7 }}>
          {DRAWING_COLOR_SWATCHES.map((sw) => {
            const active = color.toLowerCase() === sw.toLowerCase();
            return (
              <button
                key={sw}
                type="button"
                onClick={() => patch({ color: sw })}
                aria-label={`Select color ${sw}`}
                style={{
                  height: 28,
                  borderRadius: 8,
                  backgroundColor: sw,
                  border: active ? '2.5px solid #FFFFFF' : `1px solid ${P.borderStrong}`,
                  boxShadow: active ? `0 0 0 2px ${P.accent}` : 'none',
                  cursor: 'pointer',
                }}
              />
            );
          })}
        </div>

        {/* Clickable Line Thickness Selector with Dropdown (1px - 4px) */}
        <div style={{ position: 'relative' }}>
          <button
            type="button"
            data-testid="mobile-drawing-line-width-trigger"
            aria-haspopup="listbox"
            aria-expanded={widthDropdownOpen}
            aria-label={`Line Thickness ${lineWidth}px`}
            title={`Line Thickness (${lineWidth}px)`}
            onClick={() => setWidthDropdownOpen((v) => !v)}
            style={{
              width: '100%',
              height: 38,
              padding: '0 12px',
              borderRadius: 9,
              border: `1px solid ${widthDropdownOpen ? P.accent : P.borderStrong}`,
              backgroundColor: widthDropdownOpen ? P.accentSoft : P.inputBg,
              color: widthDropdownOpen ? P.accentText : P.textStrong,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              cursor: 'pointer',
            }}
          >
            <div style={{ flex: 1, display: 'flex', alignItems: 'center' }}>
              <svg width="100%" height="8" viewBox="0 0 180 8" preserveAspectRatio="none" aria-hidden="true">
                <line
                  x1="0"
                  y1="4"
                  x2="180"
                  y2="4"
                  stroke={color}
                  strokeWidth={lineWidth}
                  strokeDasharray={
                    lineStyle === 'dashed' ? '8 5' : lineStyle === 'dotted' ? '2 4' : undefined
                  }
                />
              </svg>
            </div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 700,
                  fontVariantNumeric: 'tabular-nums',
                  color: P.textStrong,
                }}
              >
                {lineWidth}px
              </span>
              <ChevronDown
                size={15}
                color={P.muted}
                style={{
                  transform: widthDropdownOpen ? 'rotate(180deg)' : 'none',
                  transition: 'transform 140ms ease',
                }}
              />
            </div>
          </button>

          {widthDropdownOpen && (
            <div
              role="listbox"
              aria-label="Choose line thickness"
              data-testid="mobile-drawing-settings-width-dropdown"
              style={{
                marginTop: 6,
                padding: 5,
                borderRadius: 10,
                backgroundColor: P.surfaceAlt,
                border: `1px solid ${P.borderStrong}`,
                boxShadow: '0 10px 24px rgba(0, 0, 0, 0.36)',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              {([1, 2, 3, 4] as const).map((w) => {
                const active = lineWidth === w;
                return (
                  <button
                    key={w}
                    type="button"
                    role="option"
                    aria-selected={active}
                    data-testid={`mobile-drawing-width-${w}`}
                    aria-label={`Line Width ${w}px`}
                    title={`${w}px`}
                    onClick={() => {
                      patch({ lineWidth: w });
                      setWidthDropdownOpen(false);
                    }}
                    style={{
                      width: '100%',
                      height: 34,
                      padding: '0 10px',
                      borderRadius: 8,
                      border: `1px solid ${active ? P.accent : 'transparent'}`,
                      backgroundColor: active ? P.accentSoft : P.inputBg,
                      color: active ? P.accentText : P.textStrong,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      cursor: 'pointer',
                    }}
                  >
                    <span
                      style={{
                        flex: 1,
                        height: w,
                        backgroundColor: color,
                        borderRadius: 2,
                      }}
                    />
                    <span
                      style={{
                        fontSize: 11.5,
                        fontWeight: 700,
                        fontVariantNumeric: 'tabular-nums',
                        minWidth: 28,
                        textAlign: 'right',
                      }}
                    >
                      {w}px
                    </span>
                    <span style={{ width: 14, display: 'inline-flex', justifyContent: 'center' }}>
                      {active ? <Check size={13} /> : null}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Icon-Only Line Style (Solid / Dashed / Dotted) */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
          {(
            [
              { id: 'solid', label: 'Solid', dash: undefined },
              { id: 'dashed', label: 'Dashed', dash: '6 4' },
              { id: 'dotted', label: 'Dotted', dash: '2 3' },
            ] as const
          ).map((st) => {
            const active = lineStyle === st.id;
            return (
              <button
                key={st.id}
                type="button"
                data-testid={`mobile-drawing-style-${st.id}`}
                aria-label={`Line Style ${st.label}`}
                title={st.label}
                onClick={() => patch({ lineStyle: st.id })}
                style={{
                  height: 34,
                  borderRadius: 8,
                  border: `1px solid ${active ? P.accent : P.borderStrong}`,
                  backgroundColor: active ? P.accentSoft : P.inputBg,
                  color: active ? P.accentText : P.textStrong,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                <svg width="44" height="6" viewBox="0 0 44 6" aria-hidden="true">
                  <line
                    x1="2"
                    y1="3"
                    x2="42"
                    y2="3"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeDasharray={st.dash}
                  />
                </svg>
              </button>
            );
          })}
        </div>

        {/* Icon-First Stroke Opacity Slider */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Droplets size={15} color={P.muted} aria-hidden="true" />
          <input
            type="range"
            aria-label="Stroke Opacity"
            min={20}
            max={100}
            step={5}
            value={Math.round(opacity * 100)}
            onChange={(e) => patch({ opacity: Number(e.target.value) / 100 })}
            style={{ flex: 1 }}
          />
        </div>

        {/* Zone / Fill Settings (Icon-First) */}
        {isZoneTool && (
          <div
            style={{
              padding: '8px 10px',
              borderRadius: 9,
              backgroundColor: P.inputBg,
              border: `1px solid ${P.border}`,
              display: 'flex',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <PaintBucket size={15} color={P.muted} aria-hidden="true" />
            <input
              type="checkbox"
              aria-label="Toggle Fill Background"
              checked={drawing.showFill !== false}
              onChange={(e) => patch({ showFill: e.target.checked })}
            />
            {drawing.showFill !== false && (
              <>
                <input
                  type="color"
                  aria-label="Fill Color"
                  value={safeHexColor(drawing.fillColor || color, '#38BDF8')}
                  onChange={(e) => patchThrottled({ fillColor: e.target.value })}
                  style={{ width: 26, height: 22, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
                />
                <input
                  type="range"
                  aria-label="Fill Opacity"
                  min={5}
                  max={60}
                  step={5}
                  value={Math.round((drawing.fillOpacity ?? 0.14) * 100)}
                  onChange={(e) => patch({ fillOpacity: Number(e.target.value) / 100 })}
                  style={{ flex: 1 }}
                />
              </>
            )}
          </div>
        )}

        {/* Icon-Only Extend Left / Right */}
        {isExtendTool && (
          <div style={{ display: 'grid', gridTemplateColumns: drawing.tool !== 'hray' ? '1fr 1fr' : '1fr', gap: 8 }}>
            <button
              type="button"
              aria-label="Extend Left"
              title={`Extend Left: ${drawing.extendLeft ? 'ON' : 'OFF'}`}
              onClick={() => patch({ extendLeft: !drawing.extendLeft })}
              style={{
                height: 34,
                borderRadius: 8,
                border: `1px solid ${drawing.extendLeft ? P.accent : P.borderStrong}`,
                backgroundColor: drawing.extendLeft ? P.accentSoft : P.inputBg,
                color: drawing.extendLeft ? P.accentText : P.muted,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <ArrowLeftToLine size={15} />
            </button>
            {drawing.tool !== 'hray' && (
              <button
                type="button"
                aria-label="Extend Right"
                title={`Extend Right: ${drawing.extendRight ? 'ON' : 'OFF'}`}
                onClick={() => patch({ extendRight: !drawing.extendRight })}
                style={{
                  height: 34,
                  borderRadius: 8,
                  border: `1px solid ${drawing.extendRight ? P.accent : P.borderStrong}`,
                  backgroundColor: drawing.extendRight ? P.accentSoft : P.inputBg,
                  color: drawing.extendRight ? P.accentText : P.muted,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                <ArrowRightToLine size={15} />
              </button>
            )}
          </div>
        )}

        {/* Text & Font Size (Text Note / Rectangle) */}
        {isTextCapable && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Type size={15} color={P.muted} aria-hidden="true" />
            <input
              type="text"
              aria-label="Label Text"
              value={drawing.text || ''}
              onChange={(e) => patch({ text: e.target.value, showText: true })}
              placeholder="..."
              style={{
                flex: 1,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.borderStrong}`,
                borderRadius: 7,
                padding: '6px 9px',
                color: P.textStrong,
                fontSize: 12,
              }}
            />
            <select
              value={drawing.fontSize ?? 12}
              onChange={(e) => patch({ fontSize: Number(e.target.value) })}
              aria-label="Font Size"
              style={{
                backgroundColor: P.inputBg,
                border: `1px solid ${P.borderStrong}`,
                borderRadius: 7,
                padding: '6px 8px',
                color: P.textStrong,
                fontSize: 12,
              }}
            >
              {[10, 11, 12, 14, 16, 18, 20].map((sz) => (
                <option key={sz} value={sz}>
                  {sz}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Icon-Only Footer Actions: Alert (hray/hline) / Lock / Delete / Apply */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns:
              onOpenAlert && (drawing.tool === 'hray' || drawing.tool === 'hline')
                ? '1fr 1fr 1fr 1fr'
                : '1fr 1fr 1fr',
            gap: 8,
            paddingTop: 2,
          }}
        >
          {onOpenAlert && (drawing.tool === 'hray' || drawing.tool === 'hline') && (
            <button
              type="button"
              data-testid="mobile-drawing-modal-alert-btn"
              aria-label={hasLinkedAlert ? 'Edit Ray Alert' : 'Set Ray Alert'}
              title={hasLinkedAlert ? 'Edit Alert' : 'Set Alert'}
              onClick={onOpenAlert}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                height: 36,
                borderRadius: 8,
                border: `1px solid ${hasLinkedAlert ? '#F59E0B' : P.borderStrong}`,
                backgroundColor: hasLinkedAlert ? 'rgba(245,158,11,0.18)' : P.surfaceAlt,
                color: hasLinkedAlert ? '#FBBF24' : P.text,
                cursor: 'pointer',
              }}
            >
              <Bell size={15} />
            </button>
          )}
          <button
            type="button"
            aria-label={drawing.locked ? 'Unlock Drawing' : 'Lock Drawing'}
            title={drawing.locked ? 'Unlock' : 'Lock'}
            onClick={() => patch({ locked: !drawing.locked })}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              height: 36,
              borderRadius: 8,
              border: `1px solid ${drawing.locked ? '#F59E0B' : P.borderStrong}`,
              backgroundColor: drawing.locked ? 'rgba(245,158,11,0.16)' : P.surfaceAlt,
              color: drawing.locked ? '#FBBF24' : P.text,
              cursor: 'pointer',
            }}
          >
            {drawing.locked ? <Lock size={15} /> : <Unlock size={15} />}
          </button>
          <button
            type="button"
            aria-label="Delete Drawing"
            title="Delete"
            onClick={() => {
              onDelete(drawing.id);
              onClose();
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              height: 36,
              borderRadius: 8,
              border: '1px solid rgba(239,68,68,0.5)',
              backgroundColor: 'rgba(239,68,68,0.15)',
              color: '#FCA5A5',
              cursor: 'pointer',
            }}
          >
            <Trash2 size={15} />
          </button>
          <button
            type="button"
            aria-label="Done"
            title="Done"
            onClick={onClose}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              height: 36,
              borderRadius: 8,
              border: 'none',
              backgroundColor: P.accent,
              color: '#FFFFFF',
              cursor: 'pointer',
            }}
          >
            <Check size={16} />
          </button>
        </div>
      </div>
    </div>
  );
});

export const MobileDrawingAlertModal: React.FC<{
  open: boolean;
  drawing: ChartDrawingObject | null;
  symbol: string;
  pricePrecision: number;
  livePrice: number | null;
  existingAlert: PriceAlertItem | null;
  palette: ModalPalette;
  onSave: (payload: {
    drawing: ChartDrawingObject;
    condition: PriceAlertCondition;
    triggerMode: PriceAlertTriggerMode;
    message: string;
    soundType: AlertSoundType;
  }) => void;
  onDeleteAlert?: (alertId: string) => void;
  onClose: () => void;
  onBackdropClose?: () => void;
}> = memo(
  ({
    open,
    drawing,
    symbol,
    pricePrecision,
    livePrice,
    existingAlert,
    palette: P,
    onSave,
    onDeleteAlert,
    onClose,
    onBackdropClose,
  }) => {
    const rayPrice = drawing?.points[0]?.price ?? null;
    const defaultCondition: PriceAlertCondition = existingAlert
      ? existingAlert.condition
      : rayPrice !== null && livePrice !== null
        ? rayPrice > livePrice
          ? 'crossing_up'
          : rayPrice < livePrice
            ? 'crossing_down'
            : 'crossing'
        : 'crossing';

    const [condition, setCondition] = useState<PriceAlertCondition>(defaultCondition);
    const [triggerMode, setTriggerMode] = useState<PriceAlertTriggerMode>(existingAlert?.triggerMode ?? 'once');
    const [soundType, setSoundType] = useState<AlertSoundType>(
      normalizeAlertSoundType(existingAlert?.soundType, 'bell'),
    );
    const [message, setMessage] = useState<string>(existingAlert?.message ?? '');

    useEffect(() => {
      if (!open || !drawing) return;
      const px = drawing.points[0]?.price ?? null;
      const nextCond: PriceAlertCondition = existingAlert
        ? existingAlert.condition
        : px !== null && livePrice !== null
          ? px > livePrice
            ? 'crossing_up'
            : px < livePrice
              ? 'crossing_down'
              : 'crossing'
          : 'crossing';
      setCondition(nextCond);
      setTriggerMode(existingAlert?.triggerMode ?? 'once');
      setSoundType(normalizeAlertSoundType(existingAlert?.soundType, 'bell'));
      setMessage(existingAlert?.message ?? '');
    }, [open, drawing?.id, existingAlert?.id]);

    if (!open || !drawing || rayPrice === null) return null;

    const toolLabel = drawing.tool === 'hray' ? 'Horizontal Ray Alert' : 'Horizontal Line Alert';
    const color = safeHexColor(drawing.color, '#F59E0B');

    return (
      <div
        data-testid="mobile-drawing-alert-modal"
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) {
            if (onBackdropClose) onBackdropClose();
            else onClose();
          }
        }}
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 74,
          backgroundColor: 'rgba(6, 10, 18, 0.72)',
          backdropFilter: 'blur(3px)',
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'center',
          padding: 8,
        }}
      >
        <form
          onPointerDown={(e) => e.stopPropagation()}
          onSubmit={(ev) => {
            ev.preventDefault();
            onSave({
              drawing,
              condition,
              triggerMode,
              message: message.trim(),
              soundType,
            });
          }}
          style={{
            width: '100%',
            maxWidth: 420,
            borderRadius: 14,
            backgroundColor: P.surface,
            border: `1px solid ${P.borderStrong}`,
            boxShadow: '0 -12px 40px rgba(0,0,0,0.55)',
            padding: '14px 14px calc(14px + env(safe-area-inset-bottom, 0px))',
            display: 'flex',
            flexDirection: 'column',
            gap: 11,
          }}
        >
          {/* Header */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 8,
                  backgroundColor: 'rgba(245,158,11,0.16)',
                  border: '1px solid rgba(245,158,11,0.45)',
                  color: '#FBBF24',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Bell size={14} />
              </span>
              <div>
                <strong style={{ fontSize: 13.5, color: P.textStrong, display: 'block' }}>{toolLabel}</strong>
                <span style={{ fontSize: 11, color: P.muted, fontVariantNumeric: 'tabular-nums' }}>
                  {symbol} @ <b style={{ color }}>{rayPrice.toFixed(pricePrecision)}</b>
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Ray Alert"
              style={{ background: 'transparent', border: 'none', color: P.muted, padding: 4, cursor: 'pointer' }}
            >
              <X size={16} />
            </button>
          </div>

          {/* Condition Selector */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: P.muted }}>Condition</span>
            <select
              data-testid="mobile-drawing-alert-condition"
              value={condition}
              onChange={(e) => setCondition(e.target.value as PriceAlertCondition)}
              style={{
                backgroundColor: P.inputBg,
                border: `1px solid ${P.borderStrong}`,
                borderRadius: 8,
                padding: '8px 10px',
                color: P.textStrong,
                fontSize: 12.5,
                fontWeight: 600,
              }}
            >
              <option value="crossing">Crossing (Either Direction)</option>
              <option value="crossing_up">Crossing Up</option>
              <option value="crossing_down">Crossing Down</option>
              <option value="greater_than">Greater Than</option>
              <option value="less_than">Less Than</option>
            </select>
          </div>

          {/* Trigger Mode (Once / Every Time) */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 7 }}>
            {(
              [
                { id: 'once', label: 'Only Once' },
                { id: 'every_time', label: 'Every Time' },
              ] as const
            ).map((m) => {
              const active = triggerMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  data-testid={`mobile-drawing-alert-mode-${m.id}`}
                  onClick={() => setTriggerMode(m.id)}
                  style={{
                    padding: '7px 8px',
                    borderRadius: 8,
                    border: `1px solid ${active ? P.accent : P.borderStrong}`,
                    backgroundColor: active ? P.accentSoft : P.inputBg,
                    color: active ? P.accentText : P.text,
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          {/* Alert Sound Picker (4 selectable chimes with live preview) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: P.muted }}>Alert Sound</span>
              <button
                type="button"
                onClick={() => alertAudioManager.playChime(soundType)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '2px 7px',
                  borderRadius: 6,
                  border: `1px solid ${P.borderStrong}`,
                  backgroundColor: P.inputBg,
                  color: P.accentText,
                  fontSize: 10.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <Volume2 size={11} /> Preview
              </button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6 }}>
              {ALERT_SOUND_OPTIONS.map((opt) => {
                const active = soundType === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`mobile-drawing-alert-sound-${opt.id}`}
                    onClick={() => {
                      setSoundType(opt.id);
                      alertAudioManager.playChime(opt.id);
                    }}
                    style={{
                      padding: '6px 4px',
                      borderRadius: 8,
                      border: `1px solid ${active ? P.accent : P.borderStrong}`,
                      backgroundColor: active ? P.accentSoft : P.inputBg,
                      color: active ? P.accentText : P.text,
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {opt.shortLabel}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Optional Note */}
          <input
            type="text"
            data-testid="mobile-drawing-alert-message"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            maxLength={80}
            placeholder={`Optional note (e.g. ${symbol} ray breakout)`}
            style={{
              backgroundColor: P.inputBg,
              border: `1px solid ${P.borderStrong}`,
              borderRadius: 8,
              padding: '8px 10px',
              color: P.textStrong,
              fontSize: 12,
            }}
          />

          {/* Footer Buttons */}
          <div style={{ display: 'flex', gap: 8, paddingTop: 2 }}>
            {existingAlert && onDeleteAlert && (
              <button
                type="button"
                data-testid="mobile-drawing-alert-delete-btn"
                onClick={() => {
                  onDeleteAlert(existingAlert.id);
                  onClose();
                }}
                aria-label="Remove Ray Alert"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: 42,
                  height: 38,
                  borderRadius: 8,
                  border: '1px solid rgba(239,68,68,0.5)',
                  backgroundColor: 'rgba(239,68,68,0.15)',
                  color: '#FCA5A5',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <Trash2 size={15} />
              </button>
            )}
            <button
              type="submit"
              data-testid="mobile-drawing-alert-save-btn"
              style={{
                flex: 1,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                height: 38,
                borderRadius: 8,
                border: 'none',
                backgroundColor: '#F59E0B',
                color: '#0B0F19',
                fontSize: 12.5,
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              <Bell size={14} />
              <span>{existingAlert ? 'Update Alert' : 'Set Alert'}</span>
            </button>
          </div>
        </form>
      </div>
    );
  },
);

export const MobileCandleSettingsModal: React.FC<{
  open: boolean;
  settings: ChartSettings;
  palette: ModalPalette;
  onChange: (nextPartial: Partial<ChartSettings>) => void;
  onReset: () => void;
  onClose: () => void;
}> = memo(({ open, settings, palette: P, onChange, onReset, onClose }) => {
  const colorRafRef = useRef<number | null>(null);
  const lastColorEmitRef = useRef<number>(0);

  useEffect(() => {
    return () => {
      if (colorRafRef.current !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(colorRafRef.current);
      }
    };
  }, []);

  if (!open) return null;

  const onColorThrottled = (nextPartial: Partial<ChartSettings>) => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (
      typeof window === 'undefined' ||
      typeof window.requestAnimationFrame !== 'function' ||
      now - lastColorEmitRef.current >= 16
    ) {
      if (colorRafRef.current !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(colorRafRef.current);
        colorRafRef.current = null;
      }
      lastColorEmitRef.current = now;
      onChange(nextPartial);
      return;
    }
    if (colorRafRef.current !== null) {
      window.cancelAnimationFrame(colorRafRef.current);
    }
    colorRafRef.current = window.requestAnimationFrame(() => {
      colorRafRef.current = null;
      lastColorEmitRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now();
      onChange(nextPartial);
    });
  };

  return (
    <div
      data-testid="mobile-candle-settings-modal"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 72,
        backgroundColor: 'rgba(6, 10, 18, 0.74)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
        padding: 8,
      }}
    >
      <div
        onPointerDown={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 420,
          maxHeight: '85vh',
          overflowY: 'auto',
          overscrollBehavior: 'contain',
          borderRadius: 14,
          backgroundColor: P.surface,
          border: `1px solid ${P.borderStrong}`,
          boxShadow: '0 -12px 40px rgba(0,0,0,0.55)',
          padding: '14px 14px calc(14px + env(safe-area-inset-bottom, 0px))',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <strong style={{ fontSize: 14.5, color: P.textStrong }}>Symbol &amp; Candle Settings</strong>
            <div style={{ fontSize: 10.5, color: P.muted }}>Customize candle colors, borders &amp; wicks</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              onClick={onReset}
              title="Reset Candle Settings to Default"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '5px 8px',
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: P.text,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <RotateCcw size={12} />
              Default
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Candle Settings"
              style={{ background: 'transparent', border: 'none', color: P.muted, padding: 4, cursor: 'pointer' }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Live Mini Candlestick Preview */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 28,
            padding: '10px 14px',
            borderRadius: 10,
            backgroundColor: P.bg,
            border: `1px solid ${P.border}`,
          }}
        >
          <svg width="110" height="54" viewBox="0 0 110 54" aria-hidden="true">
            {/* Bullish Preview Candle */}
            {settings.candleWickVisible && (
              <line
                x1="34"
                y1="4"
                x2="34"
                y2="50"
                stroke={settings.bullishWickColor}
                strokeWidth="2"
              />
            )}
            <rect
              x="25"
              y="14"
              width="18"
              height="26"
              rx="1.5"
              fill={settings.candleBodyVisible ? settings.bullishColor : 'transparent'}
              stroke={settings.candleBorderVisible ? settings.bullishBorderColor : 'none'}
              strokeWidth="1.8"
            />
            {/* Bearish Preview Candle */}
            {settings.candleWickVisible && (
              <line
                x1="76"
                y1="6"
                x2="76"
                y2="48"
                stroke={settings.bearishWickColor}
                strokeWidth="2"
              />
            )}
            <rect
              x="67"
              y="15"
              width="18"
              height="24"
              rx="1.5"
              fill={settings.candleBodyVisible ? settings.bearishColor : 'transparent'}
              stroke={settings.candleBorderVisible ? settings.bearishBorderColor : 'none'}
              strokeWidth="1.8"
            />
          </svg>
        </div>

        {/* Quick Color Presets */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 6 }}>
          {CANDLE_PRESETS.map((pr) => (
            <button
              key={pr.id}
              type="button"
              onClick={() =>
                onChange({
                  bullishColor: pr.bull,
                  bullishBorderColor: pr.bull,
                  bullishWickColor: pr.bull,
                  bearishColor: pr.bear,
                  bearishBorderColor: pr.bear,
                  bearishWickColor: pr.bear,
                })
              }
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '7px 9px',
                borderRadius: 8,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.inputBg,
                color: P.textStrong,
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <span>{pr.label}</span>
              <span style={{ display: 'inline-flex', gap: 3 }}>
                <span style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: pr.bull }} />
                <span style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: pr.bear }} />
              </span>
            </button>
          ))}
        </div>

        {/* Body / Borders / Wicks Color Pickers (Desktop ChartSettingsModal Parity) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {/* Body */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '8px 10px',
              borderRadius: 9,
              backgroundColor: P.inputBg,
              border: `1px solid ${P.border}`,
            }}
          >
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: 700, color: P.textStrong }}>
              <input
                type="checkbox"
                checked={settings.candleBodyVisible}
                onChange={(e) => onChange({ candleBodyVisible: e.target.checked })}
              />
              <span>Body</span>
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: P.muted }}>
                Bull
                <input
                  type="color"
                  data-testid="mobile-candle-bull-color"
                  value={safeHexColor(settings.bullishColor, '#089981')}
                  onChange={(e) => {
                    const col = e.target.value;
                    onColorThrottled({
                      bullishColor: col,
                      bullishBorderColor: settings.bullishBorderColor === settings.bullishColor ? col : settings.bullishBorderColor,
                      bullishWickColor: settings.bullishWickColor === settings.bullishColor ? col : settings.bullishWickColor,
                    });
                  }}
                  style={{ width: 28, height: 22, border: 'none', padding: 0, background: 'transparent', cursor: 'pointer' }}
                />
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: P.muted }}>
                Bear
                <input
                  type="color"
                  data-testid="mobile-candle-bear-color"
                  value={safeHexColor(settings.bearishColor, '#F23645')}
                  onChange={(e) => {
                    const col = e.target.value;
                    onColorThrottled({
                      bearishColor: col,
                      bearishBorderColor: settings.bearishBorderColor === settings.bearishColor ? col : settings.bearishBorderColor,
                      bearishWickColor: settings.bearishWickColor === settings.bearishColor ? col : settings.bearishWickColor,
                    });
                  }}
                  style={{ width: 28, height: 22, border: 'none', padding: 0, background: 'transparent', cursor: 'pointer' }}
                />
              </label>
            </div>
          </div>

          {/* Borders */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '8px 10px',
              borderRadius: 9,
              backgroundColor: P.inputBg,
              border: `1px solid ${P.border}`,
            }}
          >
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: 700, color: P.textStrong }}>
              <input
                type="checkbox"
                checked={settings.candleBorderVisible}
                onChange={(e) => onChange({ candleBorderVisible: e.target.checked })}
              />
              <span>Borders</span>
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <input
                type="color"
                aria-label="Bullish Border Color"
                value={safeHexColor(settings.bullishBorderColor, '#089981')}
                onChange={(e) => onColorThrottled({ bullishBorderColor: e.target.value })}
                style={{ width: 28, height: 22, border: 'none', padding: 0, background: 'transparent', cursor: 'pointer' }}
              />
              <input
                type="color"
                aria-label="Bearish Border Color"
                value={safeHexColor(settings.bearishBorderColor, '#F23645')}
                onChange={(e) => onColorThrottled({ bearishBorderColor: e.target.value })}
                style={{ width: 28, height: 22, border: 'none', padding: 0, background: 'transparent', cursor: 'pointer' }}
              />
            </div>
          </div>

          {/* Wicks */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '8px 10px',
              borderRadius: 9,
              backgroundColor: P.inputBg,
              border: `1px solid ${P.border}`,
            }}
          >
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: 700, color: P.textStrong }}>
              <input
                type="checkbox"
                checked={settings.candleWickVisible}
                onChange={(e) => onChange({ candleWickVisible: e.target.checked })}
              />
              <span>Wicks</span>
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <input
                type="color"
                aria-label="Bullish Wick Color"
                value={safeHexColor(settings.bullishWickColor, '#089981')}
                onChange={(e) => onColorThrottled({ bullishWickColor: e.target.value })}
                style={{ width: 28, height: 22, border: 'none', padding: 0, background: 'transparent', cursor: 'pointer' }}
              />
              <input
                type="color"
                aria-label="Bearish Wick Color"
                value={safeHexColor(settings.bearishWickColor, '#F23645')}
                onChange={(e) => onColorThrottled({ bearishWickColor: e.target.value })}
                style={{ width: 28, height: 22, border: 'none', padding: 0, background: 'transparent', cursor: 'pointer' }}
              />
            </div>
          </div>
        </div>

        {/* Additional Visual Toggles */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {[
            {
              label: 'Color bars based on previous close',
              checked: settings.colorBarsBasedOnPreviousClose,
              onToggle: (v: boolean) => onChange({ colorBarsBasedOnPreviousClose: v }),
            },
            {
              label: 'Show chart grid lines',
              checked: settings.showGrid,
              onToggle: (v: boolean) => onChange({ showGrid: v, showHorizontalGrid: v, showVerticalGrid: v }),
            },
            {
              label: 'Show live price line',
              checked: settings.showCurrentPriceLine,
              onToggle: (v: boolean) => onChange({ showCurrentPriceLine: v }),
            },
            {
              label: 'Period Separators & Key Levels (DO/WO/MO)',
              checked: Boolean(
                settings.showPeriodSeparators ||
                  settings.showDayBreak ||
                  settings.showWeekBreak ||
                  settings.showMonthBreak,
              ),
              onToggle: (v: boolean) =>
                onChange(
                  v
                    ? { showPeriodSeparators: true, periodSeparatorAutoMode: false }
                    : {
                        showPeriodSeparators: false,
                        periodSeparatorAutoMode: false,
                        showDayBreak: false,
                        showWeekBreak: false,
                        showMonthBreak: false,
                        showYearBreak: false,
                      },
                ),
            },
            {
              label: `HTF Candles Overlay (${settings.htfCandlesCustomTimeframes || '4h'})`,
              checked: Boolean(settings.showHtfCandles && !settings.htfCandlesHidden),
              onToggle: (v: boolean) => onChange({ showHtfCandles: v, htfCandlesHidden: false }),
            },
            {
              label: 'Economic News Markers (CPI / NFP / FOMC)',
              checked: Boolean(settings.eventsShowEconomic && !settings.economicNewsHidden),
              onToggle: (v: boolean) => onChange({ eventsShowEconomic: v, economicNewsHidden: false }),
            },
          ].map((opt) => (
            <label
              key={opt.label}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '6px 8px',
                borderRadius: 7,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.border}`,
                fontSize: 12,
                color: P.text,
                cursor: 'pointer',
              }}
            >
              <span>{opt.label}</span>
              <input
                type="checkbox"
                checked={opt.checked}
                onChange={(e) => opt.onToggle(e.target.checked)}
              />
            </label>
          ))}
        </div>

        <button
          type="button"
          onClick={onClose}
          style={{
            padding: '10px 12px',
            borderRadius: 9,
            border: 'none',
            backgroundColor: P.accent,
            color: '#FFFFFF',
            fontSize: 13,
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          Apply &amp; Close
        </button>
      </div>
    </div>
  );
});

export const MOBILE_DEFAULT_CANDLE_SETTINGS = DEFAULT_CHART_SETTINGS;
