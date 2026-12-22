import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import {
  DEFAULT_VOLUME_BUBBLE_SETTINGS,
  VOLUME_BUBBLE_MODE_PRESETS,
  type InstitutionalVolumeBubbleSettings,
  type VolumeBubbleMode,
} from '../../types/market';
import {
  computeInstitutionalVolumeBubbles,
  resolveBubbleDataTier,
  resolveEffectiveBubbleMode,
} from '../../chart-engine/institutional-volume-bubbles';
import { TradingViewColorPicker } from '../common/TradingViewColorPicker';

type BubbleTabId = 'inputs' | 'style';

export const VolumeBubbleSettingsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isVolumeBubbleSettingsModalOpen);
  const settings = useAppStore((s) => s.volumeBubbleSettings);
  const updateVolumeBubbleSettings = useAppStore((s) => s.updateVolumeBubbleSettings);
  const setVolumeBubbleSettingsModalOpen = useAppStore((s) => s.setVolumeBubbleSettingsModalOpen);
  const appTheme = useAppStore((s) => s.appTheme);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const candles = useAppStore((s) => s.candles);
  const instruments = useAppStore((s) => s.instruments);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);

  const isDark = appTheme !== 'light';
  const isMidnight = appTheme === 'midnight';
  const activeInstrument = instruments.find((i) => i.id === selectedInstrumentId) ?? null;

  const [activeTab, setActiveTab] = useState<BubbleTabId>('inputs');
  const [draft, setDraftState] = useState<InstitutionalVolumeBubbleSettings>({
    ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
    ...settings,
  });
  const initialSnapshotRef = useRef<InstitutionalVolumeBubbleSettings | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const setDraft = (next: InstitutionalVolumeBubbleSettings) => {
    setDraftState(next);
    updateVolumeBubbleSettings(next);
  };

  useEffect(() => {
    if (isOpen) {
      const snap = {
        ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
        ...useAppStore.getState().volumeBubbleSettings,
      };
      initialSnapshotRef.current = snap;
      setDraftState(snap);
      setActiveTab('inputs');
    } else {
      setPos(null);
      initialSnapshotRef.current = null;
    }
  }, [isOpen]);

  const handleCancel = () => {
    if (initialSnapshotRef.current) {
      updateVolumeBubbleSettings(initialSnapshotRef.current);
      initialSnapshotRef.current = null;
    }
    setVolumeBubbleSettingsModalOpen(false);
  };

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (initialSnapshotRef.current) {
          updateVolumeBubbleSettings(initialSnapshotRef.current);
          initialSnapshotRef.current = null;
        }
        setVolumeBubbleSettingsModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, setVolumeBubbleSettingsModalOpen, updateVolumeBubbleSettings]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      const maxW = typeof window !== 'undefined' ? window.innerWidth : 1200;
      const maxH = typeof window !== 'undefined' ? window.innerHeight : 800;
      const cw = cardRef.current?.offsetWidth ?? 450;
      const ch = cardRef.current?.offsetHeight ?? 540;
      setPos({
        x: Math.max(10, Math.min(Math.max(10, maxW - cw - 16), dragRef.current.origX + dx)),
        y: Math.max(10, Math.min(Math.max(10, maxH - ch - 16), dragRef.current.origY + dy)),
      });
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const resolvedMode = resolveEffectiveBubbleMode(draft.mode, activeTimeframe);
  const dataTier = resolveBubbleDataTier(activeInstrument, candles, false);

  const liveMatchSummary = useMemo(() => {
    if (!isOpen || candles.length < 5) return { matched: 0, total: candles.length };
    const sample = candles.length > 600 ? candles.slice(candles.length - 600) : candles;
    const res = computeInstitutionalVolumeBubbles({
      candles: sample,
      timeframe: activeTimeframe,
      settings: {
        ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
        mode: draft.mode,
        percentileCutoff: draft.percentileCutoff,
        minRelativeVolume: draft.minRelativeVolume,
        useTimeOfDayNorm: draft.useTimeOfDayNorm,
        useNotionalUsd: draft.useNotionalUsd,
        showInstitutionalRays: draft.showInstitutionalRays,
        contextKeyLevelDimming: draft.contextKeyLevelDimming,
      },
      instrument: activeInstrument,
    });
    return { matched: res.bubbles.length, total: sample.length };
  }, [
    isOpen,
    candles,
    activeTimeframe,
    draft.mode,
    draft.percentileCutoff,
    draft.minRelativeVolume,
    draft.useTimeOfDayNorm,
    draft.useNotionalUsd,
    draft.showInstitutionalRays,
    draft.contextKeyLevelDimming,
    activeInstrument,
  ]);

  if (!isOpen) return null;

  const handleModeSelect = (nextMode: VolumeBubbleMode) => {
    if (nextMode === 'auto') {
      const autoResolved = resolveEffectiveBubbleMode('auto', activeTimeframe);
      setDraft({
        ...draft,
        mode: 'auto',
        ...VOLUME_BUBBLE_MODE_PRESETS[autoResolved],
      });
      return;
    }
    setDraft({
      ...draft,
      mode: nextMode,
      ...VOLUME_BUBBLE_MODE_PRESETS[nextMode],
    });
  };

  const handleReset = () => {
    setDraft({
      ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
      enabled: draft.enabled,
      hidden: draft.hidden,
    });
  };

  const handleOk = () => {
    initialSnapshotRef.current = null;
    updateVolumeBubbleSettings(draft);
    setVolumeBubbleSettingsModalOpen(false);
  };

  const themeColors = {
    cardBg: isMidnight ? '#0B0E16' : isDark ? '#141925' : '#FFFFFF',
    headerBg: isMidnight ? '#0E121C' : isDark ? '#191E2B' : '#F8FAFC',
    border: isMidnight ? '#1C2333' : isDark ? '#262D3D' : '#E0E3EB',
    text: isDark ? '#E3E6EE' : '#131722',
    subText: isDark ? '#8A90A0' : '#555A65',
    inputBg: isMidnight ? '#070A10' : isDark ? '#0F131C' : '#FFFFFF',
    inputBorder: isDark ? '#2B3345' : '#D1D4DC',
    btnBg: isDark ? '#1E2433' : '#F0F3FA',
  };

  return (
    <div
      data-testid="volume-bubble-settings-modal"
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: isDark ? 'rgba(0, 0, 0, 0.35)' : 'rgba(15, 23, 42, 0.18)',
        zIndex: 9999,
        display: pos ? 'block' : 'flex',
        alignItems: pos ? undefined : 'center',
        justifyContent: pos ? undefined : 'center',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) handleCancel();
      }}
    >
      <div
        ref={cardRef}
        style={{
          position: pos ? 'fixed' : 'relative',
          left: pos ? `${pos.x}px` : undefined,
          top: pos ? `${pos.y}px` : undefined,
          width: '92%',
          maxWidth: 460,
          maxHeight: '88vh',
          background: themeColors.cardBg,
          border: `1px solid ${themeColors.border}`,
          borderRadius: 10,
          boxShadow: isDark ? '0 20px 48px rgba(0, 0, 0, 0.72)' : '0 20px 48px rgba(0, 0, 0, 0.15)',
          display: 'flex',
          flexDirection: 'column',
          color: themeColors.text,
          fontFamily: 'var(--font-ui)',
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <div
          onMouseDown={(e) => {
            if ((e.target as HTMLElement).closest('button')) return;
            e.preventDefault();
            const rect = cardRef.current?.getBoundingClientRect();
            dragRef.current = {
              startX: e.clientX,
              startY: e.clientY,
              origX: rect ? rect.left : 100,
              origY: rect ? rect.top : 100,
            };
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 20px',
            background: themeColors.headerBg,
            borderBottom: `1px solid ${themeColors.border}`,
            cursor: 'move',
            userSelect: 'none',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ fontSize: 15.5, fontWeight: 600 }}>Big Trade Bubbles</span>
            <span style={{ fontSize: 11, color: themeColors.subText }}>
              {dataTier === 'REAL_ORDERFLOW'
                ? 'Tier 1 · Real Executed Orderflow & Aggressor Delta'
                : 'Tier 2 · OHLC Effort / Result Mode (No Fake Delta)'}
            </span>
          </div>
          <button
            type="button"
            data-testid="vb-modal-close-btn"
            onClick={handleCancel}
            style={{
              background: 'none',
              border: 'none',
              color: themeColors.subText,
              cursor: 'pointer',
              padding: 4,
              display: 'flex',
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Tabs */}
        <div
          style={{
            display: 'flex',
            borderBottom: `1px solid ${themeColors.border}`,
            padding: '0 18px',
            gap: 18,
          }}
        >
          {(
            [
              { id: 'inputs', label: 'Inputs & Filters' },
              { id: 'style', label: 'Style & Colors' },
            ] as const
          ).map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                data-testid={`vb-tab-${t.id}`}
                onClick={() => setActiveTab(t.id)}
                style={{
                  background: 'none',
                  border: 'none',
                  borderBottom: active ? '2px solid #2962FF' : '2px solid transparent',
                  padding: '9px 2px 10px',
                  color: active ? themeColors.text : themeColors.subText,
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div
          style={{
            padding: '18px 20px',
            overflowY: 'auto',
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          {activeTab === 'inputs' && (
            <>
              {/* Mode Selector Pills */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>Engine Mode</span>
                  <span style={{ fontSize: 11, color: '#38BDF8', fontWeight: 600 }}>
                    Active: {resolvedMode.toUpperCase()} ({activeTimeframe})
                  </span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
                  {(
                    [
                      { id: 'auto', label: 'Auto' },
                      { id: 'scalp', label: 'Scalp' },
                      { id: 'day', label: 'Day' },
                      { id: 'swing', label: 'Swing' },
                    ] as const
                  ).map((m) => {
                    const selected = draft.mode === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        data-testid={`vb-mode-${m.id}`}
                        onClick={() => handleModeSelect(m.id)}
                        style={{
                          padding: '7px 8px',
                          borderRadius: 6,
                          border: selected ? '1px solid #2962FF' : `1px solid ${themeColors.inputBorder}`,
                          background: selected
                            ? isDark
                              ? 'rgba(41, 98, 255, 0.22)'
                              : 'rgba(41, 98, 255, 0.12)'
                            : themeColors.inputBg,
                          color: selected ? '#2962FF' : themeColors.text,
                          fontSize: 12.5,
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        {m.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Adaptive Filtering */}
              <div
                style={{
                  borderTop: `1px solid ${themeColors.border}`,
                  paddingTop: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 11,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.4, color: '#38BDF8', textTransform: 'uppercase' }}>
                    Adaptive Percentile & Seasonality
                  </span>
                  <span
                    data-testid="vb-live-match-count"
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      padding: '1px 7px',
                      borderRadius: 4,
                      background: isDark ? 'rgba(8, 153, 129, 0.16)' : 'rgba(8, 153, 129, 0.12)',
                      color: '#089981',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {liveMatchSummary.matched} / {liveMatchSummary.total} bars match
                  </span>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 13 }}>Percentile Cutoff (P)</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="range"
                      data-testid="vb-input-percentile"
                      min={85}
                      max={99.5}
                      step={0.5}
                      value={draft.percentileCutoff}
                      onChange={(e) => setDraft({ ...draft, percentileCutoff: Number(e.target.value) })}
                      style={{ width: 110, accentColor: '#2962FF' }}
                    />
                    <span style={{ fontSize: 12, fontWeight: 600, minWidth: 42, textAlign: 'right' }}>
                      P{draft.percentileCutoff}
                    </span>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 13 }}>Min Relative Volume</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="range"
                      data-testid="vb-input-rvol"
                      min={1.0}
                      max={4.5}
                      step={0.1}
                      value={draft.minRelativeVolume}
                      onChange={(e) => setDraft({ ...draft, minRelativeVolume: Number(e.target.value) })}
                      style={{ width: 110, accentColor: '#2962FF' }}
                    />
                    <span style={{ fontSize: 12, fontWeight: 600, minWidth: 42, textAlign: 'right' }}>
                      {draft.minRelativeVolume.toFixed(1)}×
                    </span>
                  </div>
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: 9, fontSize: 13, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="vb-input-tod-norm"
                    checked={draft.useTimeOfDayNorm}
                    onChange={(e) => setDraft({ ...draft, useTimeOfDayNorm: e.target.checked })}
                    style={{ accentColor: '#2962FF', width: 15, height: 15 }}
                  />
                  <span>Time-of-Day Seasonality Curve (10–20d baseline)</span>
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: 9, fontSize: 13, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="vb-input-notional"
                    checked={draft.useNotionalUsd}
                    onChange={(e) => setDraft({ ...draft, useNotionalUsd: e.target.checked })}
                    style={{ accentColor: '#2962FF', width: 15, height: 15 }}
                  />
                  <span>Normalize to USD Notional (Volume × Price)</span>
                </label>
              </div>

              {/* Anti-Clutter & LOD */}
              <div
                style={{
                  borderTop: `1px solid ${themeColors.border}`,
                  paddingTop: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 11,
                }}
              >
                <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.4, color: '#38BDF8', textTransform: 'uppercase' }}>
                  Viewport Anti-Clutter & Anchor Lock
                </span>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 13 }}>Max Bubbles / Viewport (Top-N)</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="range"
                      data-testid="vb-input-max-visible"
                      min={10}
                      max={80}
                      step={5}
                      value={draft.maxVisibleBubbles}
                      onChange={(e) => setDraft({ ...draft, maxVisibleBubbles: Number(e.target.value) })}
                      style={{ width: 110, accentColor: '#2962FF' }}
                    />
                    <span style={{ fontSize: 12, fontWeight: 600, minWidth: 34, textAlign: 'right' }}>
                      {draft.maxVisibleBubbles}
                    </span>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 13 }}>Collision Merge Overlap</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="range"
                      data-testid="vb-input-merge-ratio"
                      min={40}
                      max={90}
                      step={5}
                      value={Math.round(draft.collisionMergeRatio * 100)}
                      onChange={(e) =>
                        setDraft({ ...draft, collisionMergeRatio: Number(e.target.value) / 100 })
                      }
                      style={{ width: 110, accentColor: '#2962FF' }}
                    />
                    <span style={{ fontSize: 12, fontWeight: 600, minWidth: 34, textAlign: 'right' }}>
                      {Math.round(draft.collisionMergeRatio * 100)}%
                    </span>
                  </div>
                </div>
              </div>

              {/* Outcome Intelligence */}
              <div
                style={{
                  borderTop: `1px solid ${themeColors.border}`,
                  paddingTop: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 9,
                }}
              >
                <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.4, color: '#38BDF8', textTransform: 'uppercase' }}>
                  Outcome & Institutional Context
                </span>

                <label style={{ display: 'flex', alignItems: 'center', gap: 9, fontSize: 13, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="vb-input-trapped-ring"
                    checked={draft.showTrappedRing}
                    onChange={(e) => setDraft({ ...draft, showTrappedRing: e.target.checked })}
                    style={{ accentColor: '#2962FF', width: 15, height: 15 }}
                  />
                  <span>Live Absorption & Confirmed Trapped Halo</span>
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: 9, fontSize: 13, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="vb-input-inst-rays"
                    checked={draft.showInstitutionalRays}
                    onChange={(e) => setDraft({ ...draft, showInstitutionalRays: e.target.checked })}
                    style={{ accentColor: '#2962FF', width: 15, height: 15 }}
                  />
                  <span>Untested Institutional Rays (ATR Body-Close Break)</span>
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: 9, fontSize: 13, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="vb-input-context-dim"
                    checked={draft.contextKeyLevelDimming}
                    onChange={(e) => setDraft({ ...draft, contextKeyLevelDimming: e.target.checked })}
                    style={{ accentColor: '#2962FF', width: 15, height: 15 }}
                  />
                  <span>Key-Level Context Dimming (Boost near POC/VA/VWAP)</span>
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: 9, fontSize: 13, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="vb-input-delta-split"
                    checked={draft.showDeltaSplit}
                    onChange={(e) => setDraft({ ...draft, showDeltaSplit: e.target.checked })}
                    style={{ accentColor: '#2962FF', width: 15, height: 15 }}
                  />
                  <span>Two-Tone Delta Pie Split & Battle Ring</span>
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: 9, fontSize: 13, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="vb-input-volume-text"
                    checked={draft.showVolumeText}
                    onChange={(e) => setDraft({ ...draft, showVolumeText: e.target.checked })}
                    style={{ accentColor: '#2962FF', width: 15, height: 15 }}
                  />
                  <span>Show Volume / Notional Label Inside Bubbles</span>
                </label>
              </div>
            </>
          )}

          {activeTab === 'style' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 13 }}>Min Radius (px)</span>
                <input
                  type="number"
                  data-testid="vb-style-min-radius"
                  min={3}
                  max={14}
                  value={draft.minRadiusPx}
                  onChange={(e) =>
                    setDraft({ ...draft, minRadiusPx: Math.max(3, Math.min(14, Number(e.target.value) || 5)) })
                  }
                  style={{
                    width: 80,
                    background: themeColors.inputBg,
                    border: `1px solid ${themeColors.inputBorder}`,
                    borderRadius: 6,
                    color: themeColors.text,
                    padding: '5px 8px',
                    fontSize: 13,
                    textAlign: 'right',
                  }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 13 }}>Max Radius (px)</span>
                <input
                  type="number"
                  data-testid="vb-style-max-radius"
                  min={14}
                  max={40}
                  value={draft.maxRadiusPx}
                  onChange={(e) =>
                    setDraft({ ...draft, maxRadiusPx: Math.max(14, Math.min(40, Number(e.target.value) || 24)) })
                  }
                  style={{
                    width: 80,
                    background: themeColors.inputBg,
                    border: `1px solid ${themeColors.inputBorder}`,
                    borderRadius: 6,
                    color: themeColors.text,
                    padding: '5px 8px',
                    fontSize: 13,
                    textAlign: 'right',
                  }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 13 }}>Bubble Opacity</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="range"
                    data-testid="vb-style-opacity"
                    min={30}
                    max={100}
                    step={5}
                    value={Math.round(draft.opacity * 100)}
                    onChange={(e) => setDraft({ ...draft, opacity: Number(e.target.value) / 100 })}
                    style={{ width: 100, accentColor: '#2962FF' }}
                  />
                  <span style={{ fontSize: 12, minWidth: 34, textAlign: 'right' }}>
                    {Math.round(draft.opacity * 100)}%
                  </span>
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 13 }}>Buy Initiative</span>
                <TradingViewColorPicker
                  color={draft.buyColor}
                  onApply={(c) => setDraft({ ...draft, buyColor: c })}
                  testId="vb-color-buy"
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 13 }}>Sell Initiative</span>
                <TradingViewColorPicker
                  color={draft.sellColor}
                  onApply={(c) => setDraft({ ...draft, sellColor: c })}
                  testId="vb-color-sell"
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 13 }}>Absorption / Battle Ring</span>
                <TradingViewColorPicker
                  color={draft.neutralColor}
                  onApply={(c) => setDraft({ ...draft, neutralColor: c })}
                  testId="vb-color-neutral"
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 13 }}>Confirmed Trapped Halo</span>
                <TradingViewColorPicker
                  color={draft.trappedColor}
                  onApply={(c) => setDraft({ ...draft, trappedColor: c })}
                  testId="vb-color-trapped"
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 13 }}>Untested Institutional Ray</span>
                <TradingViewColorPicker
                  color={draft.rayColor}
                  onApply={(c) => setDraft({ ...draft, rayColor: c })}
                  testId="vb-color-ray"
                />
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '12px 20px',
            background: themeColors.headerBg,
            borderTop: `1px solid ${themeColors.border}`,
          }}
        >
          <button
            type="button"
            data-testid="vb-reset-defaults-btn"
            onClick={handleReset}
            style={{
              background: themeColors.btnBg,
              border: `1px solid ${themeColors.inputBorder}`,
              borderRadius: 6,
              padding: '6px 12px',
              color: themeColors.text,
              fontSize: 12.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Reset Defaults
          </button>

          <div style={{ display: 'flex', gap: 10 }}>
            <button
              type="button"
              data-testid="vb-cancel-btn"
              onClick={handleCancel}
              style={{
                background: themeColors.btnBg,
                border: `1px solid ${themeColors.inputBorder}`,
                borderRadius: 6,
                padding: '6px 16px',
                color: themeColors.text,
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="vb-ok-btn"
              onClick={handleOk}
              style={{
                background: '#2962FF',
                border: 'none',
                borderRadius: 6,
                padding: '6px 20px',
                color: '#FFFFFF',
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Ok
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
