import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import {
  DEFAULT_FRVP_SETTINGS,
  DEFAULT_VOLUME_PROFILE_SETTINGS,
  DEFAULT_SVP_SETTINGS,
  DEFAULT_PVP_SETTINGS,
  DEFAULT_AVP_SETTINGS,
  DEFAULT_VOLUME_PROFILE_VISIBILITY,
  type PeriodicVolumeProfileBoundary,
  type PeriodicVolumeProfilePeriod,
  type VolumeProfileRowsLayout,
  type VolumeProfileSettings,
  type VolumeProfileVolumeMode,
} from '../../types/market';
import {
  formatPeriodicPeriodLabel,
  getPeriodDurationMinutes,
  getTimeframeDurationMinutes,
} from '../../utils/periodicVolumeProfile';
import { TradingViewColorPicker } from '../common/TradingViewColorPicker';

type FRVPTabId = 'inputs' | 'style' | 'coordinates' | 'visibility';

export const FRVPSettingsModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isFRVPSettingsModalOpen);
  const target = useAppStore((s) => s.frvpSettingsModalTarget);
  const vrvpSettings = useAppStore((s) => s.volumeProfileSettings);
  const frvpSettings = useAppStore((s) => s.frvpSettings);
  const svpSettings = useAppStore((s) => s.svpSettings);
  const pvpSettings = useAppStore((s) => s.pvpSettings);
  const avpSettings = useAppStore((s) => s.avpSettings);
  const updateVolumeProfileSettings = useAppStore((s) => s.updateVolumeProfileSettings);
  const updateFRVPSettings = useAppStore((s) => s.updateFRVPSettings);
  const updateSVPSettings = useAppStore((s) => s.updateSVPSettings);
  const updatePVPSettings = useAppStore((s) => s.updatePVPSettings);
  const updateAVPSettings = useAppStore((s) => s.updateAVPSettings);
  const closeFRVPSettingsModal = useAppStore((s) => s.closeFRVPSettingsModal);
  const selectedDrawingId = useAppStore((s) => s.selectedDrawingId);
  const drawings = useAppStore((s) => s.drawings);
  const candles = useAppStore((s) => s.candles);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const updateDrawing = useAppStore((s) => s.updateDrawing);

  const selectedFrvp =
    drawings.find((d) => d.id === selectedDrawingId && d.tool === 'frvp') ??
    drawings.find((d) => d.tool === 'frvp');
  const selectedAvp =
    drawings.find((d) => d.id === selectedDrawingId && d.tool === 'avp') ??
    drawings.find((d) => d.tool === 'avp');
  const activeSettings =
    target === 'vrvp'
      ? vrvpSettings
      : target === 'svp'
        ? svpSettings
        : target === 'pvp'
          ? pvpSettings
          : target === 'avp'
            ? avpSettings
            : frvpSettings;
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';

  const themeColors = {
    cardBg: isDark ? '#0B0E14' : '#FFFFFF',
    headerBg: isDark ? '#131722' : '#F8FAFC',
    border: isDark ? '#1E222D' : '#E0E3EB',
    subBorder: isDark ? '#2A2E39' : '#D1D4DC',
    text: isDark ? '#E0E3EB' : '#131722',
    subText: isDark ? '#848E9C' : '#555A65',
    inputBg: isDark ? '#131722' : '#FFFFFF',
    inputBorder: isDark ? '#2A2E39' : '#D1D4DC',
    inputText: isDark ? '#E0E3EB' : '#131722',
    tabActiveIndicator: '#2962FF',
    tabActiveText: isDark ? '#FFFFFF' : '#131722',
    footerBg: isDark ? '#131722' : '#F8FAFC',
    btnBg: isDark ? '#1E222D' : '#F0F3FA',
    btnText: isDark ? '#E0E3EB' : '#131722',
    btnBorder: isDark ? '#2A2E39' : '#D1D4DC',
    btnOkBg: '#2962FF',
    btnOkText: '#FFFFFF',
  };

  const [activeTab, setActiveTab] = useState<FRVPTabId>('inputs');
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const [draft, setDraft] = useState<VolumeProfileSettings>({
    ...DEFAULT_FRVP_SETTINGS,
    ...activeSettings,
    visibility: {
      ...DEFAULT_VOLUME_PROFILE_VISIBILITY,
      ...(activeSettings.visibility ?? {}),
    },
  });

  const [showTemplateMenu, setShowTemplateMenu] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(target === 'frvp' || target === 'avp' ? 'coordinates' : 'inputs');
    } else {
      setPos(null);
    }
  }, [isOpen, target]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      const maxW = typeof window !== 'undefined' ? window.innerWidth : 1200;
      const maxH = typeof window !== 'undefined' ? window.innerHeight : 800;
      const cardHeight = cardRef.current ? cardRef.current.offsetHeight : 520;
      const cardWidth = cardRef.current ? cardRef.current.offsetWidth : 440;
      const maxX = Math.max(10, maxW - cardWidth - 16);
      const maxY = Math.max(10, maxH - cardHeight - 16);
      setPos({
        x: Math.max(10, Math.min(maxX, dragRef.current.origX + dx)),
        y: Math.max(10, Math.min(maxY, dragRef.current.origY + dy)),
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

  const candlesRef = useRef(candles);
  candlesRef.current = candles;

  useEffect(() => {
    if (isOpen) {
      const currentCandles = candlesRef.current;
      let b1 = activeSettings.coordinateBar1;
      let b2 = activeSettings.coordinateBar2;
      if (target === 'avp' && selectedAvp && selectedAvp.points.length >= 1 && currentCandles.length > 0) {
        const t0 = selectedAvp.points[0].timeSec;
        const idx0 = currentCandles.findIndex((c) => Math.floor(c.openTimeMs / 1000) >= t0);
        b1 = idx0 >= 0 ? idx0 : currentCandles.length - 1;
      } else if (target === 'frvp' && selectedFrvp && selectedFrvp.points.length >= 2 && currentCandles.length > 0) {
        const t0 = Math.min(selectedFrvp.points[0].timeSec, selectedFrvp.points[1].timeSec);
        const t1 = Math.max(selectedFrvp.points[0].timeSec, selectedFrvp.points[1].timeSec);
        const idx0 = currentCandles.findIndex((c) => Math.floor(c.openTimeMs / 1000) >= t0);
        const idx1 = currentCandles.findIndex((c) => Math.floor(c.openTimeMs / 1000) >= t1);
        b1 = idx0 >= 0 ? idx0 : 0;
        b2 = idx1 >= 0 ? idx1 : currentCandles.length - 1;
      }
      const defaultSet =
        target === 'vrvp'
          ? DEFAULT_VOLUME_PROFILE_SETTINGS
          : target === 'svp'
            ? DEFAULT_SVP_SETTINGS
            : target === 'pvp'
              ? DEFAULT_PVP_SETTINGS
              : target === 'avp'
                ? DEFAULT_AVP_SETTINGS
                : DEFAULT_FRVP_SETTINGS;
      setDraft({
        ...defaultSet,
        ...activeSettings,
        ...(b1 !== undefined ? { coordinateBar1: b1 } : {}),
        ...(b2 !== undefined ? { coordinateBar2: b2 } : {}),
        visibility: {
          ...DEFAULT_VOLUME_PROFILE_VISIBILITY,
          ...(activeSettings.visibility ?? {}),
        },
      });
    }
  }, [isOpen, activeSettings, selectedFrvp, selectedAvp, target]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeFRVPSettingsModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, closeFRVPSettingsModal]);

  if (!isOpen) {
    return null;
  }

  const handleApplyAndClose = () => {
    if (target === 'vrvp') {
      updateVolumeProfileSettings(draft);
    } else if (target === 'svp') {
      updateSVPSettings(draft);
    } else if (target === 'pvp') {
      updatePVPSettings(draft);
    } else if (target === 'avp') {
      updateAVPSettings(draft);
      if (selectedAvp && selectedAvp.points.length >= 1 && candles.length > 0) {
        const idx0 = Math.max(0, Math.min(candles.length - 1, draft.coordinateBar1 ?? 0));
        const nextPts = [
          { timeSec: Math.floor(candles[idx0].openTimeMs / 1000), price: selectedAvp.points[0].price },
        ];
        updateDrawing(selectedAvp.id, nextPts);
      }
    } else {
      updateFRVPSettings(draft);
      if (selectedFrvp && selectedFrvp.points.length >= 2 && candles.length > 0) {
        const idx0 = Math.max(0, Math.min(candles.length - 1, draft.coordinateBar1 ?? 0));
        const idx1 = Math.max(0, Math.min(candles.length - 1, draft.coordinateBar2 ?? candles.length - 1));
        const nextPts = [
          { timeSec: Math.floor(candles[idx0].openTimeMs / 1000), price: selectedFrvp.points[0].price },
          { timeSec: Math.floor(candles[idx1].openTimeMs / 1000), price: selectedFrvp.points[1].price },
        ];
        updateDrawing(selectedFrvp.id, nextPts);
      }
    }
    closeFRVPSettingsModal();
  };

  const handleResetDefaults = () => {
    const defaultSet =
      target === 'vrvp'
        ? DEFAULT_VOLUME_PROFILE_SETTINGS
        : target === 'svp'
          ? DEFAULT_SVP_SETTINGS
          : target === 'pvp'
            ? DEFAULT_PVP_SETTINGS
            : target === 'avp'
              ? DEFAULT_AVP_SETTINGS
              : DEFAULT_FRVP_SETTINGS;
    setDraft({
      ...defaultSet,
      enabled: draft.enabled,
      hidden: draft.hidden,
      coordinateBar1: draft.coordinateBar1,
      coordinateBar2: draft.coordinateBar2,
      visibility: { ...DEFAULT_VOLUME_PROFILE_VISIBILITY },
    });
    setShowTemplateMenu(false);
  };

  return (
    <div
      className="frvp-modal-backdrop"
      data-testid="frvp-settings-modal"
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: isDark ? 'rgba(0, 0, 0, 0.25)' : 'rgba(15, 23, 42, 0.15)',
        zIndex: 9999,
        display: pos ? 'block' : 'flex',
        alignItems: pos ? undefined : 'center',
        justifyContent: pos ? undefined : 'center',
        backdropFilter: 'none',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) closeFRVPSettingsModal();
      }}
    >
      <div
        ref={cardRef}
        className="frvp-modal-card"
        style={{
          position: pos ? 'fixed' : 'relative',
          left: pos ? `${pos.x}px` : undefined,
          top: pos ? `${pos.y}px` : undefined,
          width: '90%',
          maxWidth: 440,
          background: themeColors.cardBg,
          border: `1px solid ${themeColors.border}`,
          borderRadius: 8,
          boxShadow: isDark ? '0 16px 40px rgba(0, 0, 0, 0.7)' : '0 16px 40px rgba(0, 0, 0, 0.15)',
          display: 'flex',
          flexDirection: 'column',
          maxHeight: '90vh',
          color: themeColors.text,
          fontFamily: 'var(--font-ui)',
          overflow: 'hidden',
        }}
      >
        {/* Header (Draggable by Mouse) */}
        <div
          data-testid="frvp-modal-header"
          onMouseDown={(e) => {
            if ((e.target as HTMLElement).closest('button, input, select, a')) return;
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
          <span style={{ fontSize: 16, fontWeight: 600, letterSpacing: -0.2, color: themeColors.text }}>
            {target === 'vrvp'
              ? 'Visible Range Volume Profile'
              : target === 'svp'
                ? 'Session Volume Profile'
                : target === 'pvp'
                  ? 'Periodic Volume Profile'
                  : target === 'avp'
                    ? 'Anchored Volume Profile'
                    : 'FRVP'}
          </span>
          <button
            type="button"
            data-testid="frvp-modal-close-btn"
            onClick={closeFRVPSettingsModal}
            style={{
              background: 'none',
              border: 'none',
              color: themeColors.subText,
              cursor: 'pointer',
              padding: 4,
              display: 'flex',
              alignItems: 'center',
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Tab Bar */}
        <div
          style={{
            display: 'flex',
            borderBottom: `1px solid ${themeColors.border}`,
            padding: '0 16px',
            gap: 16,
          }}
        >
          {(
            target === 'pvp'
              ? ([
                  { id: 'inputs', label: 'Inputs' },
                  { id: 'style', label: 'Style' },
                  { id: 'visibility', label: 'Visibility' },
                ] as const)
              : ([
                  { id: 'inputs', label: 'Inputs' },
                  { id: 'style', label: 'Style' },
                  { id: 'coordinates', label: 'Coordinates' },
                  { id: 'visibility', label: 'Visibility' },
                ] as const)
          ).map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`frvp-tab-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                style={{
                  background: 'none',
                  border: 'none',
                  borderBottom: isActive ? `2px solid ${themeColors.tabActiveIndicator}` : '2px solid transparent',
                  padding: '8px 4px 10px',
                  color: isActive ? themeColors.tabActiveText : themeColors.subText,
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: 'pointer',
                  transition: 'color 0.15s',
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Modal Body / Tab Content */}
        <div
          style={{
            padding: '20px',
            overflowY: 'auto',
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          {/* TAB 1: INPUTS */}
          {activeTab === 'inputs' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {/* Dedicated Periodic Volume Profile Interval & Boundary Settings */}
              {target === 'pvp' && (
                <div
                  data-testid="pvp-periodic-inputs-section"
                  style={{
                    paddingBottom: 12,
                    borderBottom: `1px solid ${themeColors.border}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        letterSpacing: 0.5,
                        color: '#2962FF',
                        textTransform: 'uppercase',
                      }}
                    >
                      Periodic Interval & Alignment
                    </span>
                    <span
                      data-testid="pvp-resolved-period-badge"
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        padding: '2px 8px',
                        borderRadius: 4,
                        background: isDark ? 'rgba(41, 98, 255, 0.16)' : 'rgba(41, 98, 255, 0.10)',
                        color: '#2962FF',
                      }}
                    >
                      Every {formatPeriodicPeriodLabel(draft)}
                    </span>
                  </div>

                  {/* Period */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 13, color: themeColors.text }}>Period</span>
                    <select
                      data-testid="pvp-input-period"
                      value={draft.period ?? '1W'}
                      onChange={(e) =>
                        setDraft({ ...draft, period: e.target.value as PeriodicVolumeProfilePeriod })
                      }
                      style={{
                        background: themeColors.inputBg,
                        border: `1px solid ${themeColors.inputBorder}`,
                        borderRadius: 6,
                        color: themeColors.inputText,
                        padding: '6px 10px',
                        fontSize: 13,
                        minWidth: 165,
                      }}
                    >
                      <option value="15m">15 Minutes (15m)</option>
                      <option value="30m">30 Minutes (30m)</option>
                      <option value="1h">1 Hour (1h)</option>
                      <option value="2h">2 Hours (2h)</option>
                      <option value="4h">4 Hours (4h)</option>
                      <option value="1D">Daily (1D)</option>
                      <option value="1W">Weekly (1W)</option>
                      <option value="1M">Monthly (1M)</option>
                      <option value="3M">Quarterly (3M)</option>
                    </select>
                  </div>

                  {/* Period Multiplier */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 13, color: themeColors.text }}>Period Multiplier</span>
                    <select
                      data-testid="pvp-input-period-multiplier"
                      value={String(draft.periodMultiplier ?? 1)}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          periodMultiplier: Math.max(1, Math.min(12, Math.round(Number(e.target.value) || 1))),
                        })
                      }
                      style={{
                        background: themeColors.inputBg,
                        border: `1px solid ${themeColors.inputBorder}`,
                        borderRadius: 6,
                        color: themeColors.inputText,
                        padding: '6px 10px',
                        fontSize: 13,
                        minWidth: 165,
                      }}
                    >
                      {[1, 2, 3, 4, 5, 6, 8, 10, 12].map((m) => (
                        <option key={m} value={String(m)}>
                          {m}× ({formatPeriodicPeriodLabel({ period: draft.period ?? '1W', periodMultiplier: m })})
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Timeframe compatibility hint when chart TF >= selected PVP period */}
                  {getTimeframeDurationMinutes(activeTimeframe) >=
                    getPeriodDurationMinutes(draft.period ?? '1W', draft.periodMultiplier ?? 1) && (
                    <div
                      data-testid="pvp-timeframe-gate-warning"
                      style={{
                        fontSize: 11.5,
                        lineHeight: 1.4,
                        padding: '6px 10px',
                        borderRadius: 6,
                        background: isDark ? 'rgba(245, 158, 11, 0.12)' : 'rgba(245, 158, 11, 0.10)',
                        border: '1px solid rgba(245, 158, 11, 0.35)',
                        color: isDark ? '#FBBF24' : '#B45309',
                      }}
                    >
                      Chart timeframe ({activeTimeframe}) must be lower than period ({formatPeriodicPeriodLabel(draft)}) for Periodic Volume Profile to display.
                    </div>
                  )}

                  {/* Session Boundary Alignment */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 13, color: themeColors.text }}>Boundary Alignment</span>
                    <select
                      data-testid="pvp-input-boundary"
                      value={draft.periodBoundary ?? 'auto'}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          periodBoundary: e.target.value as PeriodicVolumeProfileBoundary,
                        })
                      }
                      style={{
                        background: themeColors.inputBg,
                        border: `1px solid ${themeColors.inputBorder}`,
                        borderRadius: 6,
                        color: themeColors.inputText,
                        padding: '6px 10px',
                        fontSize: 13,
                        minWidth: 165,
                      }}
                    >
                      <option value="auto">Auto (Market Native)</option>
                      <option value="utc">UTC (00:00)</option>
                      <option value="ny_close">Forex NY Close (17:00)</option>
                      <option value="ist">India IST (+05:30)</option>
                    </select>
                  </div>

                  {/* Max Periods Lookback */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 13, color: themeColors.text }}>Max Periods Shown</span>
                    <select
                      data-testid="pvp-input-max-periods"
                      value={String(draft.maxPeriods ?? 20)}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          maxPeriods: Math.max(0, Math.round(Number(e.target.value) || 0)),
                        })
                      }
                      style={{
                        background: themeColors.inputBg,
                        border: `1px solid ${themeColors.inputBorder}`,
                        borderRadius: 6,
                        color: themeColors.inputText,
                        padding: '6px 10px',
                        fontSize: 13,
                        minWidth: 165,
                      }}
                    >
                      <option value="5">Last 5 Periods</option>
                      <option value="10">Last 10 Periods</option>
                      <option value="20">Last 20 Periods</option>
                      <option value="50">Last 50 Periods</option>
                      <option value="0">All Loaded Periods</option>
                    </select>
                  </div>

                  {/* Show Period Separator Lines */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <input
                      type="checkbox"
                      id="pvp-period-separators-chk"
                      data-testid="pvp-input-period-separators"
                      checked={draft.showPeriodSeparators !== false}
                      onChange={(e) => setDraft({ ...draft, showPeriodSeparators: e.target.checked })}
                      style={{ accentColor: '#2962FF', width: 16, height: 16, cursor: 'pointer' }}
                    />
                    <label
                      htmlFor="pvp-period-separators-chk"
                      style={{ fontSize: 13, color: themeColors.text, cursor: 'pointer' }}
                    >
                      Period Separator Lines & Date Tags
                    </label>
                  </div>

                  {/* Extend POC Right */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <input
                      type="checkbox"
                      id="pvp-extend-poc-right-chk"
                      data-testid="pvp-input-extend-poc-right"
                      checked={Boolean(draft.extendPocRight)}
                      onChange={(e) => setDraft({ ...draft, extendPocRight: e.target.checked })}
                      style={{ accentColor: '#2962FF', width: 16, height: 16, cursor: 'pointer' }}
                    />
                    <label
                      htmlFor="pvp-extend-poc-right-chk"
                      style={{ fontSize: 13, color: themeColors.text, cursor: 'pointer' }}
                    >
                      Extend POC Lines Right
                    </label>
                  </div>
                </div>
              )}

              {/* Rows Layout */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 13, color: themeColors.text }}>Rows Layout</span>
                <select
                  data-testid="frvp-input-rows-layout"
                  value={draft.rowsLayout}
                  onChange={(e) => setDraft({ ...draft, rowsLayout: e.target.value as VolumeProfileRowsLayout })}
                  style={{
                    background: themeColors.inputBg,
                    border: `1px solid ${themeColors.inputBorder}`,
                    borderRadius: 6,
                    color: themeColors.inputText,
                    padding: '6px 10px',
                    fontSize: 13,
                    minWidth: 140,
                  }}
                >
                  <option value="number_of_rows">Number of Rows</option>
                  <option value="ticks_per_row">Ticks Per Row</option>
                </select>
              </div>

              {/* Row Size */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 13, color: themeColors.text }}>Row Size</span>
                <input
                  type="number"
                  data-testid="frvp-input-row-size"
                  value={draft.rowSize}
                  min={10}
                  max={300}
                  onChange={(e) => setDraft({ ...draft, rowSize: Math.min(300, Math.max(10, Number(e.target.value) || 70)) })}
                  style={{
                    background: themeColors.inputBg,
                    border: `1px solid ${themeColors.inputBorder}`,
                    borderRadius: 6,
                    color: themeColors.inputText,
                    padding: '6px 10px',
                    fontSize: 13,
                    width: 140,
                    textAlign: 'right',
                  }}
                />
              </div>

              {/* Volume */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 13, color: themeColors.text }}>Volume</span>
                <select
                  data-testid="frvp-input-volume-mode"
                  value={draft.volumeMode}
                  onChange={(e) => setDraft({ ...draft, volumeMode: e.target.value as VolumeProfileVolumeMode })}
                  style={{
                    background: themeColors.inputBg,
                    border: `1px solid ${themeColors.inputBorder}`,
                    borderRadius: 6,
                    color: themeColors.inputText,
                    padding: '6px 10px',
                    fontSize: 13,
                    minWidth: 140,
                  }}
                >
                  <option value="up_down">Up/Down</option>
                  <option value="total">Total</option>
                  <option value="delta">Delta</option>
                </select>
              </div>

              {/* Value Area Volume */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 13, color: themeColors.text }}>Value Area Volume</span>
                <input
                  type="number"
                  data-testid="frvp-input-va-volume"
                  value={draft.valueAreaPercent}
                  min={1}
                  max={100}
                  onChange={(e) => setDraft({ ...draft, valueAreaPercent: Math.max(1, Math.min(100, Number(e.target.value) || 70)) })}
                  style={{
                    background: themeColors.inputBg,
                    border: `1px solid ${themeColors.inputBorder}`,
                    borderRadius: 6,
                    color: themeColors.inputText,
                    padding: '6px 10px',
                    fontSize: 13,
                    width: 140,
                    textAlign: 'right',
                  }}
                />
              </div>

              {/* Extend Right */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 4 }}>
                <input
                  type="checkbox"
                  id="frvp-extend-right-chk"
                  data-testid="frvp-input-extend-right"
                  checked={draft.extendRight}
                  onChange={(e) => setDraft({ ...draft, extendRight: e.target.checked })}
                  style={{ accentColor: '#2962FF', width: 16, height: 16, cursor: 'pointer' }}
                />
                <label htmlFor="frvp-extend-right-chk" style={{ fontSize: 13, color: themeColors.text, cursor: 'pointer' }}>
                  {target === 'pvp' ? 'Extend VAH / VAL Right' : 'Extend Right'}
                </label>
              </div>

              {/* Institutional Pro Section */}
              <div
                style={{
                  marginTop: 10,
                  paddingTop: 10,
                  borderTop: `1px solid ${themeColors.border}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.5, color: '#38BDF8', textTransform: 'uppercase' }}>
                  Institutional Pro (Noise Filter & Levels)
                </span>

                {/* Institutional Focus Mode (Noise Dimming) */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <input
                    type="checkbox"
                    id="vp-institutional-mode-chk"
                    data-testid="vp-input-institutional-mode"
                    checked={draft.institutionalMode !== false}
                    onChange={(e) => setDraft({ ...draft, institutionalMode: e.target.checked })}
                    style={{ accentColor: '#2962FF', width: 16, height: 16, cursor: 'pointer' }}
                  />
                  <label htmlFor="vp-institutional-mode-chk" style={{ fontSize: 13, color: themeColors.text, cursor: 'pointer' }}>
                    Institutional Focus Mode (Filter Retail Noise)
                  </label>
                </div>

                {/* Gaussian Smoothing */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 13, color: themeColors.text }}>Noise Smoothing (Gaussian)</span>
                  <select
                    data-testid="vp-input-smoothing"
                    value={String(draft.smoothingStrength ?? 3)}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        smoothingStrength: Number(e.target.value) as 0 | 3 | 5,
                      })
                    }
                    style={{
                      background: themeColors.inputBg,
                      border: `1px solid ${themeColors.inputBorder}`,
                      borderRadius: 6,
                      color: themeColors.inputText,
                      padding: '6px 10px',
                      fontSize: 13,
                      minWidth: 140,
                    }}
                  >
                    <option value="0">Off (Raw)</option>
                    <option value="3">Light (3-Bin)</option>
                    <option value="5">Institutional (5-Bin)</option>
                  </select>
                </div>

                {/* HVN / LVN Auto Zones */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <input
                    type="checkbox"
                    id="vp-hvn-lvn-chk"
                    data-testid="vp-input-hvn-lvn"
                    checked={draft.showHvnLvn !== false}
                    onChange={(e) => setDraft({ ...draft, showHvnLvn: e.target.checked })}
                    style={{ accentColor: '#2962FF', width: 16, height: 16, cursor: 'pointer' }}
                  />
                  <label htmlFor="vp-hvn-lvn-chk" style={{ fontSize: 13, color: themeColors.text, cursor: 'pointer' }}>
                    Auto HVN (Acceptance) & LVN (Rejection) Levels
                  </label>
                </div>

                {/* Naked POC Rays */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <input
                    type="checkbox"
                    id="vp-naked-poc-chk"
                    data-testid="vp-input-naked-poc"
                    checked={draft.showNakedPoc !== false}
                    onChange={(e) => setDraft({ ...draft, showNakedPoc: e.target.checked })}
                    style={{ accentColor: '#2962FF', width: 16, height: 16, cursor: 'pointer' }}
                  />
                  <label htmlFor="vp-naked-poc-chk" style={{ fontSize: 13, color: themeColors.text, cursor: 'pointer' }}>
                    Naked POC (nPOC) Untested Rays
                  </label>
                </div>

                {/* Developing POC Path */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <input
                    type="checkbox"
                    id="vp-developing-poc-chk"
                    data-testid="vp-input-developing-poc"
                    checked={Boolean(draft.showDevelopingPoc)}
                    onChange={(e) => setDraft({ ...draft, showDevelopingPoc: e.target.checked })}
                    style={{ accentColor: '#2962FF', width: 16, height: 16, cursor: 'pointer' }}
                  />
                  <label htmlFor="vp-developing-poc-chk" style={{ fontSize: 13, color: themeColors.text, cursor: 'pointer' }}>
                    Developing POC (dPOC) Migration Line
                  </label>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: STYLE */}
          {activeTab === 'style' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {/* Master Volume Profile Checkbox */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <input
                  type="checkbox"
                  id="frvp-style-vp-chk"
                  data-testid="frvp-style-volume-profile-chk"
                  checked={draft.showVolumeProfile}
                  onChange={(e) => setDraft({ ...draft, showVolumeProfile: e.target.checked })}
                  style={{ accentColor: '#2962FF', width: 16, height: 16, cursor: 'pointer' }}
                />
                <label htmlFor="frvp-style-vp-chk" style={{ fontSize: 13, fontWeight: 600, color: themeColors.text, cursor: 'pointer' }}>
                  Volume profile
                </label>
              </div>

              <div style={{ paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
                {/* Values */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="checkbox"
                      id="frvp-style-values-chk"
                      data-testid="frvp-style-values-chk"
                      checked={draft.showValues}
                      onChange={(e) => setDraft({ ...draft, showValues: e.target.checked })}
                      style={{ accentColor: '#2962FF', width: 15, height: 15, cursor: 'pointer' }}
                    />
                    <label htmlFor="frvp-style-values-chk" style={{ fontSize: 13, color: themeColors.text, cursor: 'pointer' }}>
                      Values
                    </label>
                  </div>
                  <TradingViewColorPicker
                    color={draft.valuesColor}
                    onApply={(c) => setDraft({ ...draft, valuesColor: c })}
                    testId="frvp-color-values"
                  />
                </div>

                {/* Width (% of the box) */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 13, color: themeColors.text }}>Width (% of the box)</span>
                  <input
                    type="number"
                    data-testid="frvp-style-width-percent"
                    value={draft.widthPercent}
                    min={5}
                    max={100}
                    onChange={(e) => setDraft({ ...draft, widthPercent: Number(e.target.value) || 30 })}
                    style={{
                      background: themeColors.inputBg,
                      border: `1px solid ${themeColors.inputBorder}`,
                      borderRadius: 6,
                      color: themeColors.inputText,
                      padding: '4px 8px',
                      fontSize: 13,
                      width: 80,
                      textAlign: 'right',
                    }}
                  />
                </div>

                {/* Placement */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 13, color: themeColors.text }}>Placement</span>
                  <select
                    data-testid="frvp-style-placement"
                    value={draft.placement}
                    onChange={(e) => setDraft({ ...draft, placement: e.target.value as 'left' | 'right' })}
                    style={{
                      background: themeColors.inputBg,
                      border: `1px solid ${themeColors.inputBorder}`,
                      borderRadius: 6,
                      color: themeColors.inputText,
                      padding: '4px 8px',
                      fontSize: 13,
                      width: 100,
                    }}
                  >
                    <option value="left">Left</option>
                    <option value="right">Right</option>
                  </select>
                </div>

                {/* Up Volume */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 13, color: themeColors.text }}>Up Volume</span>
                  <TradingViewColorPicker
                    color={draft.upVolumeColor}
                    onApply={(c) => setDraft({ ...draft, upVolumeColor: c })}
                    testId="frvp-color-up-volume"
                  />
                </div>

                {/* Down Volume */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 13, color: themeColors.text }}>Down Volume</span>
                  <TradingViewColorPicker
                    color={draft.downVolumeColor}
                    onApply={(c) => setDraft({ ...draft, downVolumeColor: c })}
                    testId="frvp-color-down-volume"
                  />
                </div>

                {/* Value Area Up */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 13, color: themeColors.text }}>Value Area Up</span>
                  <TradingViewColorPicker
                    color={draft.vaUpColor}
                    onApply={(c) => setDraft({ ...draft, vaUpColor: c })}
                    testId="frvp-color-va-up"
                  />
                </div>

                {/* Value Area Down */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 13, color: themeColors.text }}>Value Area Down</span>
                  <TradingViewColorPicker
                    color={draft.vaDownColor}
                    onApply={(c) => setDraft({ ...draft, vaDownColor: c })}
                    testId="frvp-color-va-down"
                  />
                </div>

                {/* VAH */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="checkbox"
                      id="frvp-vah-chk"
                      data-testid="frvp-style-vah-chk"
                      checked={draft.showVah}
                      onChange={(e) => setDraft({ ...draft, showVah: e.target.checked, showVahValLines: e.target.checked || draft.showVal })}
                      style={{ accentColor: '#2962FF', width: 15, height: 15, cursor: 'pointer' }}
                    />
                    <label htmlFor="frvp-vah-chk" style={{ fontSize: 13, color: themeColors.text, cursor: 'pointer' }}>
                      VAH
                    </label>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <select
                      data-testid="frvp-style-vah-line-style"
                      value={draft.vahLineStyle ?? 'dashed'}
                      onChange={(e) =>
                        setDraft({ ...draft, vahLineStyle: e.target.value as VolumeProfileSettings['vahLineStyle'] })
                      }
                      style={{
                        background: themeColors.inputBg,
                        border: `1px solid ${themeColors.inputBorder}`,
                        borderRadius: 5,
                        color: themeColors.inputText,
                        padding: '3px 6px',
                        fontSize: 11.5,
                      }}
                    >
                      <option value="solid">Solid</option>
                      <option value="dashed">Dashed</option>
                      <option value="dotted">Dotted</option>
                    </select>
                    <TradingViewColorPicker
                      color={draft.vahColor}
                      onApply={(c) => setDraft({ ...draft, vahColor: c, vahValColor: c })}
                      testId="frvp-color-vah"
                    />
                  </div>
                </div>

                {/* VAL */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="checkbox"
                      id="frvp-val-chk"
                      data-testid="frvp-style-val-chk"
                      checked={draft.showVal}
                      onChange={(e) => setDraft({ ...draft, showVal: e.target.checked, showVahValLines: draft.showVah || e.target.checked })}
                      style={{ accentColor: '#2962FF', width: 15, height: 15, cursor: 'pointer' }}
                    />
                    <label htmlFor="frvp-val-chk" style={{ fontSize: 13, color: themeColors.text, cursor: 'pointer' }}>
                      VAL
                    </label>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <select
                      data-testid="frvp-style-val-line-style"
                      value={draft.valLineStyle ?? 'dashed'}
                      onChange={(e) =>
                        setDraft({ ...draft, valLineStyle: e.target.value as VolumeProfileSettings['valLineStyle'] })
                      }
                      style={{
                        background: themeColors.inputBg,
                        border: `1px solid ${themeColors.inputBorder}`,
                        borderRadius: 5,
                        color: themeColors.inputText,
                        padding: '3px 6px',
                        fontSize: 11.5,
                      }}
                    >
                      <option value="solid">Solid</option>
                      <option value="dashed">Dashed</option>
                      <option value="dotted">Dotted</option>
                    </select>
                    <TradingViewColorPicker
                      color={draft.valColor}
                      onApply={(c) => setDraft({ ...draft, valColor: c })}
                      testId="frvp-color-val"
                    />
                  </div>
                </div>

                {/* POC */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="checkbox"
                      id="frvp-poc-chk"
                      data-testid="frvp-style-poc-chk"
                      checked={draft.showPoc}
                      onChange={(e) => setDraft({ ...draft, showPoc: e.target.checked, showPocLine: e.target.checked })}
                      style={{ accentColor: '#2962FF', width: 15, height: 15, cursor: 'pointer' }}
                    />
                    <label htmlFor="frvp-poc-chk" style={{ fontSize: 13, color: themeColors.text, cursor: 'pointer' }}>
                      POC
                    </label>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <select
                      data-testid="frvp-style-poc-line-style"
                      value={draft.pocLineStyle ?? 'solid'}
                      onChange={(e) =>
                        setDraft({ ...draft, pocLineStyle: e.target.value as VolumeProfileSettings['pocLineStyle'] })
                      }
                      style={{
                        background: themeColors.inputBg,
                        border: `1px solid ${themeColors.inputBorder}`,
                        borderRadius: 5,
                        color: themeColors.inputText,
                        padding: '3px 6px',
                        fontSize: 11.5,
                      }}
                    >
                      <option value="solid">Solid</option>
                      <option value="dashed">Dashed</option>
                      <option value="dotted">Dotted</option>
                    </select>
                    <TradingViewColorPicker
                      color={draft.pocColor}
                      onApply={(c) => setDraft({ ...draft, pocColor: c })}
                      testId="frvp-color-poc"
                    />
                  </div>
                </div>

                {/* Developing POC */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="checkbox"
                      id="frvp-dev-poc-chk"
                      data-testid="frvp-style-dev-poc-chk"
                      checked={draft.showDevelopingPoc}
                      onChange={(e) => setDraft({ ...draft, showDevelopingPoc: e.target.checked })}
                      style={{ accentColor: '#2962FF', width: 15, height: 15, cursor: 'pointer' }}
                    />
                    <label htmlFor="frvp-dev-poc-chk" style={{ fontSize: 13, color: themeColors.text, cursor: 'pointer' }}>
                      Developing POC
                    </label>
                  </div>
                  <TradingViewColorPicker
                    color={draft.developingPocColor}
                    onApply={(c) => setDraft({ ...draft, developingPocColor: c })}
                    testId="frvp-color-dev-poc"
                  />
                </div>

                {/* Developing VA */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="checkbox"
                      id="frvp-dev-va-chk"
                      data-testid="frvp-style-dev-va-chk"
                      checked={draft.showDevelopingVa}
                      onChange={(e) => setDraft({ ...draft, showDevelopingVa: e.target.checked })}
                      style={{ accentColor: '#2962FF', width: 15, height: 15, cursor: 'pointer' }}
                    />
                    <label htmlFor="frvp-dev-va-chk" style={{ fontSize: 13, color: themeColors.text, cursor: 'pointer' }}>
                      Developing VA
                    </label>
                  </div>
                  <TradingViewColorPicker
                    color={draft.developingVaColor}
                    onApply={(c) => setDraft({ ...draft, developingVaColor: c })}
                    testId="frvp-color-dev-va"
                  />
                </div>

                {/* Histogram Box (Background) */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="checkbox"
                      id="frvp-style-box-chk"
                      data-testid="frvp-style-box-chk"
                      checked={draft.showHistogramBox ?? false}
                      onChange={(e) => setDraft({ ...draft, showHistogramBox: e.target.checked })}
                      style={{ accentColor: '#2962FF', width: 15, height: 15, cursor: 'pointer' }}
                    />
                    <label htmlFor="frvp-style-box-chk" style={{ fontSize: 13, color: themeColors.text, cursor: 'pointer' }}>
                      Histogram Box (Background)
                    </label>
                  </div>
                  <TradingViewColorPicker
                    color={draft.histogramBoxColor || '#2962FF'}
                    opacity={0.12}
                    onApply={(c) => setDraft({ ...draft, histogramBoxColor: c })}
                    testId="frvp-color-histogram-box"
                  />
                </div>

                {/* Box Border */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="checkbox"
                      id="frvp-style-border-chk"
                      data-testid="frvp-style-border-chk"
                      checked={draft.showBoxBorder ?? false}
                      onChange={(e) => setDraft({ ...draft, showBoxBorder: e.target.checked })}
                      style={{ accentColor: '#2962FF', width: 15, height: 15, cursor: 'pointer' }}
                    />
                    <label htmlFor="frvp-style-border-chk" style={{ fontSize: 13, color: themeColors.text, cursor: 'pointer' }}>
                      Box Border
                    </label>
                  </div>
                  <TradingViewColorPicker
                    color={draft.boxBorderColor || '#2962FF'}
                    onApply={(c) => setDraft({ ...draft, boxBorderColor: c })}
                    testId="frvp-color-box-border"
                  />
                </div>

                {/* Value Area Opacity */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <span style={{ fontSize: 13, color: themeColors.text }}>Value Area Opacity</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="range"
                      data-testid="frvp-style-va-opacity"
                      min={10}
                      max={100}
                      step={5}
                      value={Math.round((draft.valueAreaOpacity ?? 0.65) * 100)}
                      onChange={(e) =>
                        setDraft({ ...draft, valueAreaOpacity: Math.max(0.1, Math.min(1, Number(e.target.value) / 100)) })
                      }
                      style={{ width: 88, accentColor: '#2962FF', cursor: 'pointer' }}
                    />
                    <span style={{ fontSize: 12, color: themeColors.subText, minWidth: 32, textAlign: 'right' }}>
                      {Math.round((draft.valueAreaOpacity ?? 0.65) * 100)}%
                    </span>
                  </div>
                </div>

                {/* Outside VA Opacity */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <span style={{ fontSize: 13, color: themeColors.text }}>Outside VA Opacity</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="range"
                      data-testid="frvp-style-outside-opacity"
                      min={5}
                      max={100}
                      step={5}
                      value={Math.round((draft.outsideValueAreaOpacity ?? 0.22) * 100)}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          outsideValueAreaOpacity: Math.max(0.05, Math.min(1, Number(e.target.value) / 100)),
                        })
                      }
                      style={{ width: 88, accentColor: '#2962FF', cursor: 'pointer' }}
                    />
                    <span style={{ fontSize: 12, color: themeColors.subText, minWidth: 32, textAlign: 'right' }}>
                      {Math.round((draft.outsideValueAreaOpacity ?? 0.22) * 100)}%
                    </span>
                  </div>
                </div>

                {/* Price & Period Labels */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    id="frvp-style-labels-chk"
                    data-testid="frvp-style-labels-chk"
                    checked={draft.showLabels !== false}
                    onChange={(e) => setDraft({ ...draft, showLabels: e.target.checked })}
                    style={{ accentColor: '#2962FF', width: 15, height: 15, cursor: 'pointer' }}
                  />
                  <label htmlFor="frvp-style-labels-chk" style={{ fontSize: 13, color: themeColors.text, cursor: 'pointer' }}>
                    Show Level & Period Labels (POC / VAH / VAL / nPOC)
                  </label>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: COORDINATES */}
          {activeTab === 'coordinates' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {/* #1 (bar) */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 13, color: themeColors.text }}>{target === 'avp' ? 'Anchor (bar)' : '#1 (bar)'}</span>
                <input
                  type="number"
                  data-testid="frvp-coord-bar1"
                  value={draft.coordinateBar1}
                  onChange={(e) => setDraft({ ...draft, coordinateBar1: Number(e.target.value) || 0 })}
                  style={{
                    background: themeColors.inputBg,
                    border: `1px solid ${themeColors.inputBorder}`,
                    borderRadius: 6,
                    color: themeColors.inputText,
                    padding: '8px 12px',
                    fontSize: 14,
                    width: 140,
                    textAlign: 'left',
                  }}
                />
              </div>

              {/* #2 (bar) */}
              {target !== 'avp' && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 13, color: themeColors.text }}>#2 (bar)</span>
                  <input
                    type="number"
                    data-testid="frvp-coord-bar2"
                    value={draft.coordinateBar2}
                    onChange={(e) => setDraft({ ...draft, coordinateBar2: Number(e.target.value) || 0 })}
                    style={{
                      background: themeColors.inputBg,
                      border: `1px solid ${themeColors.inputBorder}`,
                      borderRadius: 6,
                      color: themeColors.inputText,
                      padding: '8px 12px',
                      fontSize: 14,
                      width: 140,
                      textAlign: 'left',
                    }}
                  />
                </div>
              )}
            </div>
          )}

          {/* TAB 4: VISIBILITY */}
          {activeTab === 'visibility' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {/* Ticks */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <input
                  type="checkbox"
                  id="frvp-vis-ticks"
                  data-testid="frvp-vis-ticks"
                  checked={draft.visibility.ticks}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      visibility: { ...draft.visibility, ticks: e.target.checked },
                    })
                  }
                  style={{ accentColor: '#2962FF', width: 16, height: 16, cursor: 'pointer' }}
                />
                <label htmlFor="frvp-vis-ticks" style={{ fontSize: 13, color: themeColors.text, cursor: 'pointer' }}>
                  Ticks
                </label>
              </div>

              {/* Range Bands helper */}
              {(
                [
                  { key: 'seconds', label: 'Seconds', defaultMax: 59 },
                  { key: 'minutes', label: 'Minutes', defaultMax: 59 },
                  { key: 'hours', label: 'Hours', defaultMax: 24 },
                  { key: 'days', label: 'Days', defaultMax: 366 },
                  { key: 'weeks', label: 'Weeks', defaultMax: 52 },
                  { key: 'months', label: 'Months', defaultMax: 12 },
                ] as const
              ).map((band) => {
                const item = draft.visibility[band.key];
                return (
                  <div key={band.key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <input
                        type="checkbox"
                        id={`frvp-vis-${band.key}`}
                        data-testid={`frvp-vis-${band.key}-chk`}
                        checked={item.enabled}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            visibility: {
                              ...draft.visibility,
                              [band.key]: { ...item, enabled: e.target.checked },
                            },
                          })
                        }
                        style={{ accentColor: '#2962FF', width: 16, height: 16, cursor: 'pointer' }}
                      />
                      <label htmlFor={`frvp-vis-${band.key}`} style={{ fontSize: 13, color: themeColors.text, cursor: 'pointer' }}>
                        {band.label}
                      </label>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input
                        type="number"
                        data-testid={`frvp-vis-${band.key}-min`}
                        value={item.min}
                        min={1}
                        max={item.max}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            visibility: {
                              ...draft.visibility,
                              [band.key]: { ...item, min: Number(e.target.value) || 1 },
                            },
                          })
                        }
                        style={{
                          background: themeColors.inputBg,
                          border: `1px solid ${themeColors.inputBorder}`,
                          borderRadius: 6,
                          color: themeColors.inputText,
                          padding: '4px 8px',
                          fontSize: 13,
                          width: 54,
                          textAlign: 'center',
                        }}
                      />
                      <span style={{ color: themeColors.subText }}>—</span>
                      <input
                        type="number"
                        data-testid={`frvp-vis-${band.key}-max`}
                        value={item.max}
                        min={item.min}
                        max={band.defaultMax}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            visibility: {
                              ...draft.visibility,
                              [band.key]: { ...item, max: Number(e.target.value) || band.defaultMax },
                            },
                          })
                        }
                        style={{
                          background: themeColors.inputBg,
                          border: `1px solid ${themeColors.inputBorder}`,
                          borderRadius: 6,
                          color: themeColors.inputText,
                          padding: '4px 8px',
                          fontSize: 13,
                          width: 54,
                          textAlign: 'center',
                        }}
                      />
                    </div>
                  </div>
                );
              })}

              {/* Ranges */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <input
                  type="checkbox"
                  id="frvp-vis-ranges"
                  data-testid="frvp-vis-ranges-chk"
                  checked={draft.visibility.ranges}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      visibility: { ...draft.visibility, ranges: e.target.checked },
                    })
                  }
                  style={{ accentColor: '#2962FF', width: 16, height: 16, cursor: 'pointer' }}
                />
                <label htmlFor="frvp-vis-ranges" style={{ fontSize: 13, color: themeColors.text, cursor: 'pointer' }}>
                  Ranges
                </label>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 20px',
            borderTop: `1px solid ${themeColors.border}`,
            background: themeColors.footerBg,
          }}
        >
          {/* ... Template menu */}
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              data-testid="frvp-template-menu-btn"
              onClick={() => setShowTemplateMenu(!showTemplateMenu)}
              style={{
                background: themeColors.btnBg,
                border: `1px solid ${themeColors.btnBorder}`,
                borderRadius: 6,
                padding: '6px 12px',
                color: themeColors.btnText,
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <span>Template</span>
              <ChevronDown size={14} />
            </button>

            {showTemplateMenu && (
              <div
                style={{
                  position: 'absolute',
                  bottom: '100%',
                  left: 0,
                  marginBottom: 6,
                  background: themeColors.cardBg,
                  border: `1px solid ${themeColors.subBorder}`,
                  borderRadius: 6,
                  boxShadow: isDark ? '0 4px 12px rgba(0, 0, 0, 0.4)' : '0 4px 12px rgba(0, 0, 0, 0.1)',
                  padding: 4,
                  minWidth: 140,
                  zIndex: 100,
                }}
              >
                <button
                  type="button"
                  data-testid="frvp-reset-defaults-btn"
                  onClick={handleResetDefaults}
                  style={{
                    background: 'none',
                    border: 'none',
                    width: '100%',
                    textAlign: 'left',
                    padding: '6px 10px',
                    fontSize: 12,
                    color: themeColors.text,
                    cursor: 'pointer',
                    borderRadius: 4,
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = isDark ? '#1E222D' : '#E0E3EB')}
                  onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
                >
                  Reset Defaults
                </button>
              </div>
            )}
          </div>

          {/* Action Buttons */}
          <div style={{ display: 'flex', gap: 10 }}>
            <button
              type="button"
              data-testid="frvp-cancel-btn"
              onClick={closeFRVPSettingsModal}
              style={{
                background: themeColors.btnBg,
                border: `1px solid ${themeColors.btnBorder}`,
                borderRadius: 6,
                padding: '6px 16px',
                color: themeColors.btnText,
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="frvp-ok-btn"
              onClick={handleApplyAndClose}
              style={{
                background: themeColors.btnOkBg,
                border: 'none',
                borderRadius: 6,
                padding: '6px 20px',
                color: themeColors.btnOkText,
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
