import React, { useEffect } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { useDraggableModal } from '../../hooks/useDraggableModal';
import {
  DEFAULT_LIQUIDITY_RADAR_SETTINGS,
  type AppThemeId,
  type LiquidityRadarGhostWindowSec,
  type LiquidityRadarSensitivity,
  type LiquidityRadarSettings,
} from '../../types/market';

export interface LiquidityRadarSettingsModalProps {
  open: boolean;
  settings: LiquidityRadarSettings;
  appTheme?: AppThemeId;
  onUpdate: (partial: Partial<LiquidityRadarSettings>) => void;
  onReset: () => void;
  onClose: () => void;
}

const SENSITIVITY_OPTIONS: ReadonlyArray<{
  id: LiquidityRadarSensitivity;
  label: string;
  hint: string;
}> = [
  { id: 'conservative', label: 'Conservative', hint: 'Top 4.5× walls only' },
  { id: 'balanced', label: 'Balanced', hint: 'P95 / 3× median' },
  { id: 'aggressive', label: 'Aggressive', hint: '2× median walls' },
];

const GHOST_WINDOW_OPTIONS: ReadonlyArray<{
  sec: LiquidityRadarGhostWindowSec;
  label: string;
}> = [
  { sec: 30, label: '30s' },
  { sec: 60, label: '1m' },
  { sec: 90, label: '90s' },
  { sec: 180, label: '3m' },
];

export const LiquidityRadarSettingsModal: React.FC<LiquidityRadarSettingsModalProps> = ({
  open,
  settings,
  appTheme = 'dark',
  onUpdate,
  onReset,
  onClose,
}) => {
  const { cardRef, dragStyle, headerDragProps } = useDraggableModal(open);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  const isLight = appTheme === 'light';
  const isNebula = appTheme === 'nebula';

  const bg = isLight ? '#FFFFFF' : isNebula ? '#090E22' : '#0E1320';
  const border = isLight
    ? 'rgba(15, 23, 42, 0.14)'
    : isNebula
      ? 'rgba(124, 92, 255, 0.28)'
      : 'rgba(148, 163, 184, 0.18)';
  const text = isLight ? '#0F172A' : '#F1F5F9';
  const subText = isLight ? '#475569' : '#94A3B8';
  const panelBg = isLight ? '#F8FAFC' : isNebula ? '#0F1633' : '#141B2D';
  const accent = isNebula ? '#36D6B8' : isLight ? '#0284C7' : '#22D3EE';
  const accentSoftBg = isNebula
    ? 'rgba(54, 214, 184, 0.16)'
    : isLight
      ? 'rgba(2, 132, 199, 0.12)'
      : 'rgba(34, 211, 238, 0.16)';

  const safeDomWidth =
    typeof settings.domWidthPx === 'number' && Number.isFinite(settings.domWidthPx)
      ? settings.domWidthPx
      : DEFAULT_LIQUIDITY_RADAR_SETTINGS.domWidthPx;
  const safeMaxRails =
    typeof settings.maxRailsPerSide === 'number' && Number.isFinite(settings.maxRailsPerSide)
      ? settings.maxRailsPerSide
      : DEFAULT_LIQUIDITY_RADAR_SETTINGS.maxRailsPerSide;
  const safeRibbonOpacity =
    typeof settings.ribbonOpacity === 'number' && Number.isFinite(settings.ribbonOpacity)
      ? Math.max(0.15, Math.min(0.85, settings.ribbonOpacity))
      : (DEFAULT_LIQUIDITY_RADAR_SETTINGS.ribbonOpacity ?? 0.38);

  const toggleRows: Array<{
    key:
      | 'showGhostDom'
      | 'showWhaleRails'
      | 'showSpoofAlerts'
      | 'showIcebergBadges'
      | 'multiVenueWideRange'
      | 'showHistoricalHeatmapRibbon'
      | 'showLiquidations';
    label: string;
    desc: string;
    dot: string;
  }> = [
    {
      key: 'multiVenueWideRange',
      label: 'Multi-Venue Wide Range (5 Exchanges)',
      desc: 'Aggregates Binance (5000), Coinbase, Kraken, OKX & Bitfinex with zoom-adaptive clustering across ±25% range',
      dot: '#38BDF8',
    },
    {
      key: 'showHistoricalHeatmapRibbon',
      label: 'Historical Heatmap Ribbon (Price × Time Trail)',
      desc: 'Draws translucent historical resting-liquidity heat bands behind candles (DuckDB + live 5-venue trail)',
      dot: '#14B8A6',
    },
    {
      key: 'showLiquidations',
      label: 'Crypto Liquidation Diamonds (Shorts / Longs)',
      desc: 'Live Binance Futures @forceOrder cascade diamonds with Shorts/Longs USD callouts (zero API key)',
      dot: '#F43F5E',
    },
    {
      key: 'showGhostDom',
      label: 'Ghost-Shadow DOM (Right Edge)',
      desc: 'Resting bids/asks + translucent fading ghost shadow of recent peak walls',
      dot: isNebula ? '#36D6B8' : '#10B981',
    },
    {
      key: 'showWhaleRails',
      label: 'Whale-Only Laser Rails',
      desc: 'Ultra-thin rails with wall age timer (keeps 95% of chart clean)',
      dot: isNebula ? '#7C5CFF' : '#38BDF8',
    },
    {
      key: 'showSpoofAlerts',
      label: 'Spoof Pull Alerts (⚡ PULLED)',
      desc: 'Fading dotted amber rail when whale wall vanishes on approach with <20% fill',
      dot: '#F59E0B',
    },
    {
      key: 'showIcebergBadges',
      label: 'Iceberg Absorption Badges (❄ ICEBERG)',
      desc: 'Highlights levels absorbing more executed tape volume than visible size',
      dot: '#22D3EE',
    },
  ];

  return (
    <div
      data-testid="liquidity-radar-settings-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Liquidity Radar Settings"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10010,
        backgroundColor: 'rgba(2, 6, 18, 0.62)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        ref={cardRef}
        data-testid="liquidity-radar-settings-card"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 440,
          maxWidth: '94vw',
          backgroundColor: bg,
          border: `1px solid ${border}`,
          borderRadius: 12,
          color: text,
          boxShadow: '0 22px 54px rgba(0, 0, 0, 0.52)',
          overflow: 'hidden',
          fontSize: 12.5,
          ...dragStyle,
        }}
      >
        <div
          data-testid="liquidity-radar-settings-header"
          onMouseDown={headerDragProps.onMouseDown}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 16px',
            borderBottom: `1px solid ${border}`,
            ...headerDragProps.style,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{
                width: 9,
                height: 9,
                borderRadius: '50%',
                background: isNebula
                  ? 'linear-gradient(135deg, #36D6B8, #7C5CFF, #FBBF24)'
                  : 'linear-gradient(135deg, #10B981, #22D3EE, #F59E0B)',
              }}
            />
            <span style={{ fontWeight: 700, fontSize: 13.5 }}>
              Liquidity Radar — Spoof-Aware DOM &amp; Rails
            </span>
          </div>
          <button
            type="button"
            aria-label="Close Liquidity Radar Settings"
            onClick={onClose}
            style={{
              background: 'none',
              border: 'none',
              color: subText,
              cursor: 'pointer',
              padding: 4,
              display: 'inline-flex',
            }}
          >
            <X size={16} />
          </button>
        </div>

        <div
          style={{
            padding: '14px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            maxHeight: '72vh',
            overflowY: 'auto',
          }}
        >
          {/* Visual Layers */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: subText }}>
              Radar Layers
            </div>
            {toggleRows.map((row) => {
              const checked =
                row.key === 'multiVenueWideRange' ||
                row.key === 'showHistoricalHeatmapRibbon' ||
                row.key === 'showLiquidations'
                  ? settings[row.key] !== false
                  : Boolean(settings[row.key]);
              return (
                <label
                  key={row.key}
                  data-testid={`liquidity-radar-opt-${row.key}`}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '8px 10px',
                    borderRadius: 8,
                    backgroundColor: panelBg,
                    border: `1px solid ${border}`,
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        backgroundColor: row.dot,
                        marginTop: 5,
                        flexShrink: 0,
                      }}
                    />
                    <div>
                      <div style={{ fontWeight: 600, color: text }}>{row.label}</div>
                      <div style={{ fontSize: 11, color: subText, marginTop: 1 }}>{row.desc}</div>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => onUpdate({ [row.key]: e.target.checked })}
                    style={{ marginTop: 3, accentColor: accent, cursor: 'pointer' }}
                  />
                </label>
              );
            })}
          </div>

          {/* Wall Sensitivity */}
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: subText, marginBottom: 6 }}>
              Institutional Wall Sensitivity
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
              {SENSITIVITY_OPTIONS.map((opt) => {
                const active = settings.sensitivity === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`liquidity-radar-sens-${opt.id}`}
                    onClick={() => onUpdate({ sensitivity: opt.id })}
                    style={{
                      padding: '7px 8px',
                      borderRadius: 7,
                      border: `1px solid ${active ? accent : border}`,
                      backgroundColor: active ? accentSoftBg : panelBg,
                      color: active ? accent : text,
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <div style={{ fontWeight: 700, fontSize: 11.5 }}>{opt.label}</div>
                    <div style={{ fontSize: 10, color: subText, marginTop: 2 }}>{opt.hint}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Ghost Memory Window */}
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: subText, marginBottom: 6 }}>
              Ghost Memory &amp; Spoof Trail Window
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
              {GHOST_WINDOW_OPTIONS.map((opt) => {
                const active = settings.ghostWindowSec === opt.sec;
                return (
                  <button
                    key={opt.sec}
                    type="button"
                    data-testid={`liquidity-radar-window-${opt.sec}`}
                    onClick={() => onUpdate({ ghostWindowSec: opt.sec })}
                    style={{
                      padding: '6px 8px',
                      borderRadius: 7,
                      border: `1px solid ${active ? accent : border}`,
                      backgroundColor: active ? accentSoftBg : panelBg,
                      color: active ? accent : text,
                      fontWeight: 700,
                      fontSize: 11.5,
                      cursor: 'pointer',
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Sliders: DOM Strip Width, Max Rails per Side & Historical Ribbon Opacity */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div style={{ padding: '8px 10px', borderRadius: 8, backgroundColor: panelBg, border: `1px solid ${border}` }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 5 }}>
                <span style={{ color: subText }}>DOM Strip Width</span>
                <span style={{ fontWeight: 700 }}>{safeDomWidth}px</span>
              </div>
              <input
                type="range"
                aria-label="DOM Strip Width"
                min={52}
                max={130}
                step={2}
                value={safeDomWidth}
                onChange={(e) => onUpdate({ domWidthPx: Number(e.target.value) })}
                style={{ width: '100%', accentColor: accent }}
              />
            </div>

            <div style={{ padding: '8px 10px', borderRadius: 8, backgroundColor: panelBg, border: `1px solid ${border}` }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 5 }}>
                <span style={{ color: subText }}>Max Rails / Side</span>
                <span style={{ fontWeight: 700 }}>{safeMaxRails}</span>
              </div>
              <input
                type="range"
                aria-label="Max Rails per Side"
                min={2}
                max={10}
                step={1}
                value={safeMaxRails}
                onChange={(e) => onUpdate({ maxRailsPerSide: Number(e.target.value) })}
                style={{ width: '100%', accentColor: accent }}
              />
            </div>

            <div
              style={{
                gridColumn: '1 / -1',
                padding: '8px 10px',
                borderRadius: 8,
                backgroundColor: panelBg,
                border: `1px solid ${border}`,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 5 }}>
                <span style={{ color: subText }}>Historical Heatmap Ribbon Opacity</span>
                <span style={{ fontWeight: 700 }}>{Math.round(safeRibbonOpacity * 100)}%</span>
              </div>
              <input
                type="range"
                aria-label="Historical Heatmap Ribbon Opacity"
                data-testid="liquidity-radar-ribbon-opacity-slider"
                min={15}
                max={85}
                step={5}
                value={Math.round(safeRibbonOpacity * 100)}
                onChange={(e) => onUpdate({ ribbonOpacity: Number(e.target.value) / 100 })}
                style={{ width: '100%', accentColor: accent }}
              />
            </div>
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 16px',
            borderTop: `1px solid ${border}`,
            backgroundColor: panelBg,
          }}
        >
          <button
            type="button"
            data-testid="liquidity-radar-reset-btn"
            onClick={onReset}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '6px 10px',
              borderRadius: 6,
              border: `1px solid ${border}`,
              backgroundColor: 'transparent',
              color: subText,
              cursor: 'pointer',
              fontSize: 11.5,
              fontWeight: 600,
            }}
          >
            <RotateCcw size={13} />
            Reset Defaults
          </button>
          <button
            type="button"
            data-testid="liquidity-radar-done-btn"
            onClick={onClose}
            style={{
              padding: '6px 16px',
              borderRadius: 6,
              border: 'none',
              backgroundColor: accent,
              color: isLight ? '#FFFFFF' : '#06101B',
              cursor: 'pointer',
              fontSize: 12,
              fontWeight: 700,
            }}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
