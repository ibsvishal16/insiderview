import React from 'react';
import { X } from 'lucide-react';
import { MOBILE_CUSTOM_UNIT_OPTIONS } from '../mobileTimeframeAlign';
import type { TimeframeUnit } from '../../utils/timeframe';
import { triggerMobileHaptic } from '../mobileNativeBridge';
import { MOBILE_TIMEFRAMES } from './mobileAppConstants';
import type { MobileAppViewContext } from './mobileAppViewTypes';

export function renderMobileTimeframeMenuBody(ctx: MobileAppViewContext): React.ReactNode {
  const {
    timeframe,
    setTimeframe,
    customTimeframes,
    customTfInput,
    setCustomTfInput,
    customTfUnit,
    setCustomTfUnit,
    customTfError,
    setCustomTfError,
    hapticsEnabled,
    setTimeframeDropdownOpen,
    P,
    handleAddCustomTimeframe,
    handleRemoveCustomTimeframe,
  } = ctx;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, 1fr)',
          gap: 5,
        }}
      >
        {MOBILE_TIMEFRAMES.map((tf) => {
          const active = timeframe === tf;
          return (
            <button
              key={tf}
              type="button"
              data-testid={`mobile-tf-opt-${tf}`}
              onClick={() => {
                triggerMobileHaptic('light', hapticsEnabled);
                setTimeframe(tf);
                setTimeframeDropdownOpen(false);
              }}
              style={{
                padding: '7px 4px',
                borderRadius: 7,
                border: `1px solid ${active ? P.accent : P.border}`,
                backgroundColor: active ? P.accent : P.surfaceAlt,
                color: active ? '#FFFFFF' : P.text,
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {tf}
            </button>
          );
        })}
      </div>

      {customTimeframes.length > 0 && (
        <div
          data-testid="mobile-custom-tf-chips"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 5,
            paddingTop: 6,
            borderTop: `1px solid ${P.border}`,
          }}
        >
          {customTimeframes.map((tf) => {
            const active = timeframe === tf;
            return (
              <div
                key={tf}
                data-testid={`mobile-custom-tf-chip-${tf}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  borderRadius: 7,
                  border: `1px solid ${active ? P.accent : P.borderStrong}`,
                  backgroundColor: active ? P.accent : P.surfaceAlt,
                  overflow: 'hidden',
                }}
              >
                <button
                  type="button"
                  data-testid={`mobile-tf-opt-${tf}`}
                  onClick={() => {
                    triggerMobileHaptic('light', hapticsEnabled);
                    setTimeframe(tf);
                    setTimeframeDropdownOpen(false);
                  }}
                  style={{
                    padding: '5px 7px',
                    border: 'none',
                    backgroundColor: 'transparent',
                    color: active ? '#FFFFFF' : P.text,
                    fontSize: 11.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {tf}
                </button>
                <button
                  type="button"
                  data-testid={`mobile-custom-tf-remove-${tf}`}
                  aria-label={`Remove custom timeframe ${tf}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleRemoveCustomTimeframe(tf);
                  }}
                  style={{
                    padding: '5px 5px 5px 2px',
                    border: 'none',
                    backgroundColor: 'transparent',
                    color: active ? 'rgba(255,255,255,0.85)' : P.muted,
                    display: 'inline-flex',
                    alignItems: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Touch-Friendly + Custom Timeframe Builder */}
      <div
        data-testid="mobile-custom-tf-section"
        onPointerDown={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
        style={{
          paddingTop: 6,
          borderTop: `1px solid ${P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 5,
        }}
      >
        <div style={{ fontSize: 10, fontWeight: 700, color: P.muted, letterSpacing: '0.03em' }}>
          + CUSTOM TIMEFRAME
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            data-testid="mobile-custom-tf-input"
            aria-label="Custom timeframe value"
            placeholder="e.g. 10, 3M"
            value={customTfInput}
            onPointerDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
            onChange={(e) => {
              setCustomTfInput(e.target.value);
              if (customTfError) setCustomTfError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddCustomTimeframe();
              }
            }}
            style={{
              flex: 1,
              minWidth: 0,
              height: 32,
              padding: '0 8px',
              borderRadius: 7,
              border: `1px solid ${customTfError ? P.red : P.borderStrong}`,
              backgroundColor: P.inputBg,
              color: P.textStrong,
              fontSize: 12,
              fontWeight: 700,
              outline: 'none',
            }}
          />
          <select
            data-testid="mobile-custom-tf-unit"
            aria-label="Custom timeframe unit"
            value={customTfUnit}
            onPointerDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
            onChange={(e) => {
              setCustomTfUnit(e.target.value as TimeframeUnit);
              if (customTfError) setCustomTfError(null);
            }}
            style={{
              height: 32,
              padding: '0 6px',
              borderRadius: 7,
              border: `1px solid ${P.borderStrong}`,
              backgroundColor: P.surfaceAlt,
              color: P.textStrong,
              fontSize: 11.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {MOBILE_CUSTOM_UNIT_OPTIONS.map((opt) => {
              const shortUnitTag =
                opt.unit === 'm'
                  ? 'Min'
                  : opt.unit === 'h'
                    ? 'Hr'
                    : opt.unit === 'D'
                      ? 'Day'
                      : opt.unit === 'W'
                        ? 'Wk'
                        : 'Mo';
              return (
                <option key={opt.unit} value={opt.unit}>
                  {`${opt.unit} (${shortUnitTag})`}
                </option>
              );
            })}
          </select>
          <button
            type="button"
            data-testid="mobile-custom-tf-add-btn"
            onClick={handleAddCustomTimeframe}
            style={{
              height: 32,
              padding: '0 10px',
              borderRadius: 7,
              border: 'none',
              backgroundColor: P.accent,
              color: '#FFFFFF',
              fontSize: 11.5,
              fontWeight: 800,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            Add
          </button>
        </div>
        {customTfError && (
          <div
            data-testid="mobile-custom-tf-error"
            role="alert"
            style={{ fontSize: 10.5, fontWeight: 600, color: P.red, lineHeight: 1.3 }}
          >
            {customTfError}
          </div>
        )}
      </div>
    </div>
  );
}
