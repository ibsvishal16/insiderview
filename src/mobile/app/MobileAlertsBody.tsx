import React from 'react';
import { Trash2, Volume2 } from 'lucide-react';
import {
  ALERT_SOUND_OPTIONS,
  alertAudioManager,
  getAlertSoundLabel,
  normalizeAlertSoundType,
} from '../../utils/alert-audio';
import type { AlertSourceKind, PriceAlertCondition } from '../../types/market';
import { normalizeAlertSourceKind } from './mobileAppConstants';
import type { MobileAppViewContext } from './mobileAppViewTypes';

export function renderMobileAlertsBody(ctx: MobileAppViewContext): React.ReactNode {
  const {
    alerts,
    alertSourceKind,
    setAlertSourceKind,
    alertCondition,
    setAlertCondition,
    alertTargetPrice,
    setAlertTargetPrice,
    alertPeriod,
    setAlertPeriod,
    alertThreshold,
    setAlertThreshold,
    alertSoundType,
    handleSelectAlertSound,
    activeSymbol,
    P,
    handleCreateAlert,
    handleDeleteAlert,
  } = ctx;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <form onSubmit={handleCreateAlert} style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          <select
            value={normalizeAlertSourceKind(alertSourceKind)}
            onChange={(e) => {
              const nextKind = e.target.value as AlertSourceKind;
              setAlertSourceKind(nextKind);
              if (nextKind === 'indicator_rsi') {
                setAlertPeriod('14');
                setAlertThreshold('70');
              } else if (nextKind === 'indicator_ema') {
                setAlertPeriod('20');
                setAlertThreshold('0');
              } else if (nextKind === 'indicator_supertrend') {
                setAlertPeriod('10');
                setAlertThreshold('0');
              } else {
                setAlertThreshold('0');
              }
            }}
            style={{
              backgroundColor: P.inputBg,
              border: `1px solid ${P.borderStrong}`,
              borderRadius: 6,
              padding: '6px 8px',
              color: P.text,
              fontSize: 11.5,
            }}
          >
            <option value="price">Price Alert</option>
            <option value="indicator_rsi">RSI Alert</option>
            <option value="indicator_ema">EMA Cross</option>
            <option value="indicator_supertrend">Supertrend</option>
            <option value="indicator_vwap">VWAP Cross</option>
            <option value="indicator_macd">MACD Cross</option>
          </select>
          <select
            value={alertCondition}
            onChange={(e) => setAlertCondition(e.target.value as PriceAlertCondition)}
            style={{
              backgroundColor: P.inputBg,
              border: `1px solid ${P.borderStrong}`,
              borderRadius: 6,
              padding: '6px 8px',
              color: P.text,
              fontSize: 11.5,
            }}
          >
            <option value="crossing_up">Crossing Up</option>
            <option value="crossing_down">Crossing Down</option>
            <option value="crossing">Crossing Either</option>
            <option value="greater_than">Greater Than</option>
            <option value="less_than">Less Than</option>
          </select>
        </div>

        {alertSourceKind === 'price' ? (
          <input
            type="number"
            step="any"
            value={alertTargetPrice}
            onChange={(e) => setAlertTargetPrice(e.target.value)}
            placeholder={`Target price (${activeSymbol.symbol})`}
            style={{
              backgroundColor: P.inputBg,
              border: `1px solid ${P.borderStrong}`,
              borderRadius: 6,
              padding: '7px 9px',
              color: P.text,
              fontSize: 12,
            }}
          />
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            <input
              type="number"
              value={alertPeriod}
              onChange={(e) => setAlertPeriod(e.target.value)}
              placeholder="Period"
              style={{
                backgroundColor: P.inputBg,
                border: `1px solid ${P.borderStrong}`,
                borderRadius: 6,
                padding: '6px 8px',
                color: P.text,
                fontSize: 12,
              }}
            />
            <input
              type="number"
              step="any"
              value={alertThreshold}
              onChange={(e) => setAlertThreshold(e.target.value)}
              placeholder="Level"
              style={{
                backgroundColor: P.inputBg,
                border: `1px solid ${P.borderStrong}`,
                borderRadius: 6,
                padding: '6px 8px',
                color: P.text,
                fontSize: 12,
              }}
            />
          </div>
        )}

        {/* Alert Sound Selector (4 distinct chimes with instant live preview) */}
        <div
          data-testid="mobile-alert-sound-picker"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
            padding: '7px 8px',
            borderRadius: 7,
            backgroundColor: P.inputBg,
            border: `1px solid ${P.border}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontSize: 10.5, fontWeight: 700, color: P.muted, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Volume2 size={12} color={P.accentText} /> Alert Sound
            </span>
            <button
              type="button"
              data-testid="mobile-alert-sound-preview-btn"
              onClick={() => alertAudioManager.playChime(alertSoundType)}
              style={{
                padding: '2px 7px',
                borderRadius: 5,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surface,
                color: P.accentText,
                fontSize: 10,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Test Tone
            </button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 5 }}>
            {ALERT_SOUND_OPTIONS.map((opt) => {
              const active = alertSoundType === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`mobile-alert-sound-${opt.id}`}
                  onClick={() => handleSelectAlertSound(opt.id, true)}
                  style={{
                    padding: '5px 4px',
                    borderRadius: 6,
                    border: `1px solid ${active ? P.accent : P.borderStrong}`,
                    backgroundColor: active ? P.accentSoft : P.surface,
                    color: active ? P.accentText : P.text,
                    fontSize: 10.5,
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

        <button
          type="submit"
          style={{
            padding: '7px 10px',
            borderRadius: 6,
            border: 'none',
            backgroundColor: P.accent,
            color: '#FFFFFF',
            fontSize: 12,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          + Create Alert ({activeSymbol.symbol})
        </button>
      </form>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {alerts.length === 0 ? (
          <div style={{ fontSize: 11.5, color: P.muted, textAlign: 'center', padding: '14px 6px' }}>
            No active alerts yet. Create one above — alerts sync with Desktop automatically.
          </div>
        ) : (
          alerts.map((al) => (
            <div
              key={al.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                padding: '7px 9px',
                borderRadius: 7,
                backgroundColor: P.inputBg,
                border: `1px solid ${al.status === 'TRIGGERED' ? 'rgba(16,185,129,0.5)' : P.borderStrong}`,
                fontSize: 11.5,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700, color: P.textStrong }}>
                  {al.symbol} · {al.drawingId ? 'H-RAY ALERT' : (al.sourceKind || 'price').toUpperCase()}
                </div>
                <div style={{ fontSize: 10.5, color: P.muted }}>
                  {al.condition.replace('_', ' ')} @ {al.targetPrice}
                  {' · '}
                  {getAlertSoundLabel(al.soundType || alertSoundType)}
                  {al.message ? ` · ${al.message}` : ''}
                  {al.status === 'TRIGGERED' ? ' · Triggered' : ''}
                </div>
              </div>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={() => alertAudioManager.playChime(normalizeAlertSoundType(al.soundType, alertSoundType))}
                  style={{ background: 'transparent', border: 'none', color: P.accentText, cursor: 'pointer', padding: 3 }}
                  aria-label="Preview Alert Sound"
                  title="Preview Alert Sound"
                >
                  <Volume2 size={13} />
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteAlert(al.id)}
                  style={{ background: 'transparent', border: 'none', color: '#F87171', cursor: 'pointer', padding: 3 }}
                  aria-label="Delete Alert"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
