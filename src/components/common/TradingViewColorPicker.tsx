import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { hexToRgba, isValidHexColor } from '../../chart-engine/chart-settings';

const TV_COLOR_PALETTE: ReadonlyArray<string> = [
  '#FFFFFF', '#D1D4DC', '#B2B5BE', '#9598A1', '#787B86', '#5D606B', '#434651', '#2A2E39', '#1E222D', '#131722',
  '#F23645', '#FF5252', '#FF9800', '#F59E0B', '#FACC15', '#089981', '#22C55E', '#00BCD4', '#2962FF', '#7C3AED',
  '#F87171', '#FB7185', '#FBBF24', '#FDE047', '#34D399', '#2DD4BF', '#38BDF8', '#60A5FA', '#818CF8', '#A78BFA',
  '#991B1B', '#9A3412', '#854D0E', '#065F46', '#115E59', '#075985', '#1E40AF', '#3730A3', '#5B21B6', '#0B0E14',
];

export interface TradingViewColorPickerProps {
  color: string;
  opacity?: number;
  showOpacity?: boolean;
  disabled?: boolean;
  testId?: string;
  ariaLabel?: string;
  onApply: (color: string, opacity: number) => void;
}

export const TradingViewColorPicker: React.FC<TradingViewColorPickerProps> = ({
  color,
  opacity = 1,
  showOpacity = true,
  disabled = false,
  testId,
  ariaLabel = 'Choose color',
  onApply,
}) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [draftColor, setDraftColor] = useState(color.toUpperCase());
  const [hexInput, setHexInput] = useState(color.toUpperCase());
  const [draftOpacity, setDraftOpacity] = useState(opacity);

  useEffect(() => {
    if (!open) {
      const normalized = isValidHexColor(color) ? color.toUpperCase() : '#2962FF';
      setDraftColor(normalized);
      setHexInput(normalized);
      setDraftOpacity(opacity);
    }
  }, [color, opacity, open]);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        wrapRef.current &&
        !wrapRef.current.contains(target) &&
        (!popoverRef.current || !popoverRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onEsc, true);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onEsc, true);
    };
  }, [open]);

  const effectiveHex = isValidHexColor(draftColor) ? draftColor.toUpperCase() : '#2962FF';
  const swatchFill = showOpacity ? hexToRgba(color, opacity) : color;
  const previewFill = showOpacity ? hexToRgba(effectiveHex, draftOpacity) : effectiveHex;

  const handleOpenToggle = () => {
    if (disabled) return;
    const normalized = isValidHexColor(color) ? color.toUpperCase() : '#2962FF';
    setDraftColor(normalized);
    setHexInput(normalized);
    setDraftOpacity(opacity);
    if (!open && btnRef.current && typeof window !== 'undefined') {
      const rect = btnRef.current.getBoundingClientRect();
      const popWidth = 236;
      const popHeight = showOpacity ? 248 : 216;
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;
      const left = Math.max(12, Math.min(vw - popWidth - 12, rect.right - popWidth));
      const fitsBelow = rect.bottom + 6 + popHeight <= vh - 12;
      const top = fitsBelow ? rect.bottom + 6 : Math.max(12, rect.top - popHeight - 6);
      setPopoverPos({ top, left });
    }
    setOpen((v) => !v);
  };

  return (
    <div ref={wrapRef} className="tv-color-picker-wrap">
      <button
        ref={btnRef}
        type="button"
        className={`tv-color-swatch-btn ${disabled ? 'disabled' : ''}`}
        data-testid={testId}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={handleOpenToggle}
      >
        <span className="tv-swatch-checker" />
        <span className="tv-swatch-fill" style={{ backgroundColor: swatchFill }} />
      </button>

      {open &&
        (() => {
          const popoverEl = (
            <div
              ref={popoverRef}
              className="tv-color-popover"
              data-interactive-overlay="true"
              data-testid={testId ? `${testId}-popover` : 'tv-color-popover'}
              style={{ position: 'fixed', top: popoverPos.top, left: popoverPos.left, zIndex: 9999 }}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
          <div className="tv-color-palette">
            {TV_COLOR_PALETTE.map((hex) => (
              <button
                key={hex}
                type="button"
                className={`tv-palette-chip ${effectiveHex === hex ? 'active' : ''}`}
                style={{ backgroundColor: hex }}
                aria-label={`Select color ${hex}`}
                onClick={() => {
                  setDraftColor(hex);
                  setHexInput(hex);
                }}
              />
            ))}
          </div>

          <div className="tv-color-custom-row">
            <label className="tv-color-native-wrap" title="Custom spectrum picker">
              <input
                type="color"
                value={effectiveHex}
                data-testid={testId ? `${testId}-native` : undefined}
                onChange={(e) => {
                  const val = e.target.value.toUpperCase();
                  setDraftColor(val);
                  setHexInput(val);
                }}
              />
            </label>
            <input
              type="text"
              className="tv-color-hex-input"
              maxLength={7}
              value={hexInput}
              data-testid={testId ? `${testId}-hex` : undefined}
              onChange={(e) => {
                const raw = e.target.value.toUpperCase();
                setHexInput(raw);
                const normalized = raw.startsWith('#') ? raw : `#${raw}`;
                if (isValidHexColor(normalized)) {
                  setDraftColor(normalized);
                }
              }}
              placeholder="#2962FF"
            />
            <div className="tv-color-preview-box" title="Current vs New">
              <span style={{ backgroundColor: swatchFill }} />
              <span style={{ backgroundColor: previewFill }} />
            </div>
          </div>

          {showOpacity && (
            <div className="tv-color-opacity-row">
              <span>Opacity</span>
              <input
                type="range"
                min={0.05}
                max={1.0}
                step={0.05}
                value={draftOpacity}
                data-testid={testId ? `${testId}-opacity` : undefined}
                onChange={(e) => setDraftOpacity(Number(e.target.value))}
              />
              <span className="tv-opacity-pct">{Math.round(draftOpacity * 100)}%</span>
            </div>
          )}

          <div className="tv-color-footer">
            <button
              type="button"
              className="tv-cp-btn cancel"
              data-testid={testId ? `${testId}-cancel` : undefined}
              onClick={() => setOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="tv-cp-btn apply"
              data-testid={testId ? `${testId}-apply` : undefined}
              onClick={() => {
                onApply(effectiveHex, Number(draftOpacity.toFixed(2)));
                setOpen(false);
              }}
            >
              Apply
            </button>
          </div>
        </div>
          );
          return typeof document !== 'undefined' ? createPortal(popoverEl, document.body) : popoverEl;
        })()}
    </div>
  );
};
