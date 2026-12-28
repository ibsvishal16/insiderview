import React, { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, GripVertical, Settings, X } from 'lucide-react';
import { SolidTrashIcon } from '../icons/SolidTrashIcon';
import type { IndicatorConfig } from '../../types/market';
import { TradingViewColorPicker } from '../common/TradingViewColorPicker';
import { useAppStore } from '../../store/useAppStore';

export interface IndicatorQuickToolbarProps {
  indicator: IndicatorConfig;
  onUpdate: (partial: Partial<IndicatorConfig>) => void;
  onOpenSettings: () => void;
  onDelete: () => void;
  onClose: () => void;
}

const LINE_WIDTHS: ReadonlyArray<1 | 2 | 3 | 4> = [1, 2, 3, 4];

export const IndicatorQuickToolbar: React.FC<IndicatorQuickToolbarProps> = ({
  indicator,
  onUpdate,
  onOpenSettings,
  onDelete,
  onClose,
}) => {
  const hasFavBarVisible = useAppStore((s) => s.showFavoriteBar && s.favoriteDrawingTools.length > 0);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [widthMenuOpen, setWidthMenuOpen] = useState(false);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const widthWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setWidthMenuOpen(false);
  }, [indicator.id]);

  useEffect(() => {
    if (!widthMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (widthWrapRef.current && !widthWrapRef.current.contains(e.target as Node)) {
        setWidthMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [widthMenuOpen]);

  useEffect(() => {
    if (!isDragging) return;
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const el = barRef.current;
      const parent = el?.parentElement;
      const maxX = parent ? Math.max(8, parent.clientWidth - (el?.offsetWidth ?? 260) - 8) : 1400;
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

  const chartSettings = useAppStore((s) => s.chartSettings);
  const updateChartSettings = useAppStore((s) => s.updateChartSettings);
  const isVolumeIndicator = indicator.typeId === 'volume';
  const isHistogramOnlyIndicator =
    indicator.typeId === 'rvol' || indicator.typeId === 'ao' || indicator.typeId === 'ttm_squeeze';
  const primarySubLineKey =
    indicator.typeId === 'keltner' || indicator.typeId === 'donchian'
      ? 'basis'
      : indicator.typeId === 'chandelier'
        ? 'main'
        : indicator.typeId === 'obv'
          ? 'obv'
          : indicator.typeId === 'ad_line'
            ? 'ad'
            : indicator.typeId === 'rvol'
              ? 'surge'
              : indicator.typeId === 'ao'
                ? 'up'
                : indicator.typeId === 'ema_ribbon'
            ? 'ema1'
            : indicator.typeId === 'ichimoku'
              ? 'tenkan'
              : indicator.typeId === 'adx'
                ? 'adx'
                : indicator.typeId === 'stoch' || indicator.typeId === 'stoch_rsi'
                  ? 'k'
                  : null;
  const effectiveColor =
    (primarySubLineKey ? indicator.lineStyles?.[primarySubLineKey]?.color : undefined) ||
    indicator.color ||
    '#2962FF';
  const effectiveWidth =
    (primarySubLineKey ? indicator.lineStyles?.[primarySubLineKey]?.lineWidth : undefined) ??
    indicator.lineWidth ??
    2;
  const applyPrimaryStylePatch = (patch: { color?: string; lineWidth?: 1 | 2 | 3 | 4 }) => {
    if (primarySubLineKey && indicator.lineStyles?.[primarySubLineKey]) {
      onUpdate({
        ...patch,
        lineStyles: {
          ...indicator.lineStyles,
          [primarySubLineKey]: {
            ...indicator.lineStyles[primarySubLineKey],
            ...patch,
          },
        },
      });
      return;
    }
    onUpdate(patch);
  };
  const isHidden = indicator.enabled === false;
  const VOLUME_OPACITIES = [0.25, 0.35, 0.5, 0.65, 0.8] as const;

  const startDrag = (e: React.MouseEvent) => {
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
      data-testid="indicator-quick-toolbar"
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
        onMouseDown={startDrag}
      >
        <GripVertical size={13} />
      </button>

      <span
        className="dqt-tool-badge"
        data-testid="indicator-quick-title"
        style={{ cursor: isDragging ? 'grabbing' : 'grab', userSelect: 'none' }}
        onMouseDown={startDrag}
      >
        {indicator.name || indicator.typeId?.toUpperCase() || 'Indicator'}
      </span>

      <div className="dqt-divider" />

      {isVolumeIndicator ? (
        <div ref={widthWrapRef} style={{ position: 'relative' }}>
          <button
            type="button"
            className="dqt-btn"
            data-testid="indicator-quick-volume-opacity-btn"
            title={`Volume opacity: ${Math.round((chartSettings.volumeOpacity ?? 0.5) * 100)}%`}
            aria-label="Volume opacity"
            onClick={() => setWidthMenuOpen((v) => !v)}
            style={{ width: 44, padding: '0 6px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          >
            <span style={{ fontSize: 11, fontWeight: 600 }}>
              {Math.round((chartSettings.volumeOpacity ?? 0.5) * 100)}%
            </span>
          </button>

          {widthMenuOpen && (
            <div
              className="dqt-flyout"
              data-testid="indicator-quick-volume-opacity-menu"
              style={{
                position: 'absolute',
                bottom: 'calc(100% + 6px)',
                left: 0,
                minWidth: 74,
                background: '#1E222D',
                border: '1px solid #2A2E39',
                borderRadius: 4,
                padding: 4,
                boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
                zIndex: 30,
              }}
            >
              {VOLUME_OPACITIES.map((op) => {
                const isSelected = Math.abs((chartSettings.volumeOpacity ?? 0.5) - op) < 0.04;
                return (
                  <button
                    key={op}
                    type="button"
                    data-testid={`indicator-volume-opacity-${Math.round(op * 100)}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: '100%',
                      padding: '4px 8px',
                      background: isSelected ? 'rgba(41, 98, 255, 0.15)' : 'none',
                      border: 'none',
                      color: isSelected ? '#2962FF' : '#D1D4DC',
                      fontSize: 12,
                      fontWeight: isSelected ? 700 : 500,
                      cursor: 'pointer',
                      borderRadius: 3,
                    }}
                    onClick={() => {
                      updateChartSettings({ volumeOpacity: op });
                      setWidthMenuOpen(false);
                    }}
                  >
                    {Math.round(op * 100)}%
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Primary indicator color */}
          <TradingViewColorPicker
            color={effectiveColor}
            testId="indicator-quick-color"
            ariaLabel="Indicator color"
            onApply={(color) => applyPrimaryStylePatch({ color })}
          />

          {/* Line width dropdown (hidden for pure histogram oscillators like RVOL / AO / TTM Squeeze) */}
          {!isHistogramOnlyIndicator && (
          <div ref={widthWrapRef} style={{ position: 'relative' }}>
            <button
              type="button"
              className="dqt-btn"
              data-testid="indicator-quick-width-btn"
              title={`Line width: ${effectiveWidth}px`}
              aria-label="Line width"
              onClick={() => setWidthMenuOpen((v) => !v)}
              style={{ width: 38, padding: '0 6px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
            >
              <span style={{ fontSize: 11, fontWeight: 600 }}>{effectiveWidth}px</span>
            </button>

            {widthMenuOpen && (
              <div
                className="dqt-flyout"
                data-testid="indicator-quick-width-menu"
                style={{
                  position: 'absolute',
                  bottom: 'calc(100% + 6px)',
                  left: 0,
                  minWidth: 70,
                  background: '#1E222D',
                  border: '1px solid #2A2E39',
                  borderRadius: 4,
                  padding: 4,
                  boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
                  zIndex: 30,
                }}
              >
                {LINE_WIDTHS.map((w) => (
                  <button
                    key={w}
                    type="button"
                    data-testid={`indicator-width-opt-${w}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      width: '100%',
                      padding: '4px 8px',
                      background: effectiveWidth === w ? 'rgba(41, 98, 255, 0.15)' : 'none',
                      border: 'none',
                      color: effectiveWidth === w ? '#2962FF' : '#D1D4DC',
                      fontSize: 12,
                      cursor: 'pointer',
                      borderRadius: 3,
                    }}
                    onClick={() => {
                      applyPrimaryStylePatch({ lineWidth: w });
                      setWidthMenuOpen(false);
                    }}
                  >
                    <div style={{ height: w, width: 24, background: 'currentColor', borderRadius: 1 }} />
                    <span>{w}px</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          )}
        </>
      )}

      <div className="dqt-divider" />

      {/* Settings */}
      <button
        type="button"
        className="dqt-btn"
        data-testid="indicator-quick-settings-btn"
        title="Settings"
        aria-label="Settings"
        onClick={onOpenSettings}
      >
        <Settings size={14} />
      </button>

      {/* Hide / Show */}
      <button
        type="button"
        className={`dqt-btn ${isHidden ? 'active' : ''}`}
        data-testid="indicator-quick-visibility-btn"
        title={isHidden ? 'Show indicator' : 'Hide indicator'}
        aria-label={isHidden ? 'Show indicator' : 'Hide indicator'}
        onClick={() => onUpdate({ enabled: !indicator.enabled })}
      >
        {isHidden ? <EyeOff size={14} /> : <Eye size={14} />}
      </button>

      {/* Delete / Remove from chart */}
      <button
        type="button"
        className="dqt-btn danger"
        data-testid="indicator-quick-delete-btn"
        title="Remove from chart"
        aria-label="Remove from chart"
        onClick={onDelete}
      >
        <SolidTrashIcon size={14} />
      </button>

      {/* Close toolbar / Deselect */}
      <button
        type="button"
        className="dqt-btn"
        data-testid="indicator-quick-close-btn"
        title="Close"
        aria-label="Close"
        onClick={onClose}
      >
        <X size={14} />
      </button>
    </div>
  );
};
