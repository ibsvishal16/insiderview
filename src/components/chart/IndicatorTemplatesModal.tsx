import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkCheck,
  Check,
  FolderOpen,
  LayoutTemplate,
  Pencil,
  Plus,
  Save,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  formatHtfTimeframeLabel,
  resolveEffectiveHtfTimeframes,
} from '../../chart-engine';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type { IndicatorTemplate } from '../../types/market';

export interface IndicatorTemplatesModalProps {
  mode: 'save' | 'manage' | null;
  onClose: () => void;
  onSwitchMode: (mode: 'save' | 'manage') => void;
}

export function summarizeIndicatorTemplate(tpl: IndicatorTemplate): string[] {
  const tags: string[] = [];
  const enabledInds = tpl.indicators.filter((i) => i.enabled !== false);
  if (enabledInds.length > 0) {
    const names = enabledInds
      .slice(0, 2)
      .map((i) => (i.typeId || i.name || 'IND').toUpperCase());
    tags.push(
      enabledInds.length > 2
        ? `${names.join(', ')} +${enabledInds.length - 2}`
        : names.join(', '),
    );
  }
  const ov = tpl.overlays;
  if (ov.showVolume) tags.push('Vol');
  if (ov.volumeProfileEnabled) tags.push('VRVP');
  if (ov.svpEnabled) tags.push('SVP');
  if (ov.pvpEnabled) tags.push('PVP');
  if (ov.vdpEnabled) tags.push('Delta');
  if (ov.marketProfileEnabled) tags.push('TPO');
  if (ov.vdtProfileEnabled) tags.push('V·D·T');
  if (ov.volumeBubblesEnabled) tags.push('Bubbles');
  if (ov.hvnProfileEnabled) tags.push('HVN');
  if (ov.imbalanceLevelsEnabled) tags.push('Imbalance');
  if (ov.heavyAbsorptionEnabled) tags.push('Absorption');
  if (ov.divergenceMarkersEnabled) tags.push('DIV');
  if (ov.htfCandlesEnabled) tags.push('HTF');
  if (ov.economicNewsEnabled) tags.push('News');
  if (ov.periodSeparatorsEnabled) tags.push('Periods');
  if (ov.tradingSessionsEnabled) tags.push('Sessions');
  if (tpl.rememberTimeframe && tpl.timeframe) tags.push(tpl.timeframe);
  if (tpl.rememberChartType && tpl.chartType) tags.push(tpl.chartType);
  return tags;
}

export const IndicatorTemplatesModal: React.FC<IndicatorTemplatesModalProps> = ({
  mode,
  onClose,
  onSwitchMode,
}) => {
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';

  const indicatorTemplates = useAppStore((s) => s.indicatorTemplates);
  const activeIndicatorTemplateId = useAppStore((s) => s.activeIndicatorTemplateId);
  const saveIndicatorTemplate = useAppStore((s) => s.saveIndicatorTemplate);
  const applyIndicatorTemplate = useAppStore((s) => s.applyIndicatorTemplate);
  const renameIndicatorTemplate = useAppStore((s) => s.renameIndicatorTemplate);
  const toggleFavoriteIndicatorTemplate = useAppStore((s) => s.toggleFavoriteIndicatorTemplate);
  const deleteIndicatorTemplate = useAppStore((s) => s.deleteIndicatorTemplate);

  const indicators = useAppStore((s) => s.indicators);
  const chartSettings = useAppStore((s) => s.chartSettings);
  const volumeProfileSettings = useAppStore((s) => s.volumeProfileSettings);
  const svpSettings = useAppStore((s) => s.svpSettings);
  const pvpSettings = useAppStore((s) => s.pvpSettings);
  const vdpSettings = useAppStore((s) => s.vdpSettings);
  const isMarketProfileActive = useAppStore((s) => s.isMarketProfileActive);
  const vdtProfileSettings = useAppStore((s) => s.vdtProfileSettings);
  const volumeBubbleSettings = useAppStore((s) => s.volumeBubbleSettings);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const activeChartType = useAppStore((s) => s.activeChartType);

  const [nameDraft, setNameDraft] = useState('');
  const [rememberTf, setRememberTf] = useState(false);
  const [rememberChartType, setRememberChartType] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!mode) return;
    if (mode === 'save') {
      setNameDraft('');
      setRememberTf(false);
      setRememberChartType(false);
      requestAnimationFrame(() => inputRef.current?.focus());
    } else {
      setSearchQuery('');
      setRenamingId(null);
    }
  }, [mode]);

  useEffect(() => {
    if (!mode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, onClose]);

  const currentSetupChips = useMemo(() => {
    const chips: string[] = [];
    for (const ind of indicators) {
      if (ind.enabled !== false) {
        chips.push((ind.typeId || ind.name || 'IND').toUpperCase());
      }
    }
    if (chartSettings.showVolume) chips.push('Volume');
    if (volumeProfileSettings.enabled) chips.push('VRVP');
    if (svpSettings.enabled) chips.push('SVP');
    if (pvpSettings.enabled) chips.push('PVP');
    if (vdpSettings.enabled) chips.push('Delta Profile');
    if (isMarketProfileActive) chips.push('Market Profile (TPO)');
    if (vdtProfileSettings.enabled) chips.push('V·D·T Profile');
    if (volumeBubbleSettings.enabled) chips.push('Big Trade Bubbles');
    if (chartSettings.showHtfCandles) {
      const tfs = resolveEffectiveHtfTimeframes(
        activeTimeframe,
        chartSettings.htfCandlesMode || 'single',
        chartSettings.htfCandlesCustomTimeframes || '4h',
      );
      chips.push(
        tfs.length > 0 ? `HTF (${tfs.map(formatHtfTimeframeLabel).join('·')})` : 'HTF Candles',
      );
    }
    if (chartSettings.eventsShowEconomic) chips.push('Economic News');
    if (
      chartSettings.showPeriodSeparators ||
      chartSettings.showDayBreak ||
      chartSettings.showWeekBreak ||
      chartSettings.showMonthBreak
    ) {
      chips.push('Period Separators');
    }
    if (chartSettings.showTradingSessions) chips.push('Trading Sessions');
    return chips;
  }, [
    indicators,
    chartSettings,
    volumeProfileSettings.enabled,
    svpSettings.enabled,
    pvpSettings.enabled,
    vdpSettings.enabled,
    isMarketProfileActive,
    vdtProfileSettings.enabled,
    volumeBubbleSettings.enabled,
    activeTimeframe,
  ]);

  const filteredTemplates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = q
      ? indicatorTemplates.filter((t) => {
          const tags = summarizeIndicatorTemplate(t).join(' ').toLowerCase();
          return t.name.toLowerCase().includes(q) || tags.includes(q);
        })
      : indicatorTemplates;
    return [...list].sort((a, b) => {
      if (Boolean(a.favorite) !== Boolean(b.favorite)) return a.favorite ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [indicatorTemplates, searchQuery]);

  if (!mode) return null;

  const existingMatch =
    mode === 'save' && nameDraft.trim()
      ? indicatorTemplates.find(
          (t) => t.name.toLowerCase() === nameDraft.trim().toLowerCase(),
        )
      : null;

  const handleSaveSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = nameDraft.trim();
    if (!clean) return;
    saveIndicatorTemplate(clean, {
      rememberTimeframe: rememberTf,
      rememberChartType,
    });
    onClose();
  };

  const handleApply = (id: string) => {
    applyIndicatorTemplate(id);
    void backendClient.saveChartSettings();
    onClose();
  };

  const surfaceBg = isDark ? '#181C27' : '#FFFFFF';
  const subtleBg = isDark ? '#111520' : '#F8FAFC';
  const borderCol = isDark ? '#2A2E39' : '#D1D4DC';
  const textPrimary = isDark ? '#E0E3EB' : '#131722';
  const textMuted = isDark ? '#868993' : '#64748B';

  return (
    <div
      data-testid="indicator-templates-modal"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.55)',
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: mode === 'save' ? '440px' : '500px',
          maxWidth: '94vw',
          maxHeight: '84vh',
          display: 'flex',
          flexDirection: 'column',
          backgroundColor: surfaceBg,
          border: `1px solid ${borderCol}`,
          borderRadius: '10px',
          boxShadow: isDark
            ? '0 20px 50px rgba(0, 0, 0, 0.6)'
            : '0 16px 40px rgba(15, 23, 42, 0.16)',
          color: textPrimary,
          overflow: 'hidden',
          fontSize: '12.5px',
          fontFamily: 'var(--font-ui)',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '13px 16px',
            borderBottom: `1px solid ${borderCol}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 600, fontSize: '14px' }}>
            <LayoutTemplate size={16} color="#2962FF" />
            <span>{mode === 'save' ? 'Save Indicator Template' : 'Indicator Templates'}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {mode === 'manage' && (
              <button
                type="button"
                data-testid="template-modal-new-btn"
                onClick={() => onSwitchMode('save')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  backgroundColor: '#2962FF',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: '6px',
                  padding: '4px 10px',
                  fontSize: '11.5px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <Plus size={13} />
                <span>Save Current</span>
              </button>
            )}
            <button
              type="button"
              aria-label="Close Indicator Templates"
              onClick={onClose}
              style={{
                background: 'transparent',
                border: 'none',
                color: textMuted,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
              }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Save Mode */}
        {mode === 'save' && (
          <form onSubmit={handleSaveSubmit}>
            <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <label
                  htmlFor="indicator-template-name-input"
                  style={{ fontWeight: 600, fontSize: '12px', color: textPrimary }}
                >
                  Template name
                </label>
                <input
                  id="indicator-template-name-input"
                  ref={inputRef}
                  type="text"
                  maxLength={48}
                  placeholder="e.g. Gold Intraday Orderflow, Nifty Scalp..."
                  data-testid="indicator-template-name-input"
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  style={{
                    height: '34px',
                    padding: '0 10px',
                    borderRadius: '6px',
                    border: `1px solid ${borderCol}`,
                    backgroundColor: subtleBg,
                    color: textPrimary,
                    fontSize: '13px',
                    outline: 'none',
                  }}
                />
                {existingMatch && (
                  <span style={{ fontSize: '11px', color: '#F59E0B' }}>
                    Template "{existingMatch.name}" already exists — saving will overwrite it.
                  </span>
                )}
              </div>

              {/* Remember Options (TradingView style) */}
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                  padding: '10px 12px',
                  borderRadius: '8px',
                  backgroundColor: subtleBg,
                  border: `1px solid ${borderCol}`,
                }}
              >
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="indicator-template-remember-tf"
                    checked={rememberTf}
                    onChange={(e) => setRememberTf(e.target.checked)}
                  />
                  <span>Remember interval ({activeTimeframe})</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid="indicator-template-remember-chart-type"
                    checked={rememberChartType}
                    onChange={(e) => setRememberChartType(e.target.checked)}
                  />
                  <span>Remember chart type ({activeChartType})</span>
                </label>
              </div>

              {/* Included Setup Preview */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <span style={{ fontSize: '11px', fontWeight: 600, color: textMuted, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Active Indicators &amp; Overlays ({currentSetupChips.length})
                </span>
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: '5px',
                    padding: '9px 10px',
                    borderRadius: '7px',
                    backgroundColor: subtleBg,
                    border: `1px solid ${borderCol}`,
                    minHeight: '38px',
                  }}
                >
                  {currentSetupChips.length === 0 ? (
                    <span style={{ fontSize: '11px', color: textMuted }}>
                      Clean chart (no active indicators or overlays)
                    </span>
                  ) : (
                    currentSetupChips.map((chip, idx) => (
                      <span
                        key={`${chip}-${idx}`}
                        style={{
                          padding: '2px 7px',
                          borderRadius: '4px',
                          backgroundColor: 'rgba(41, 98, 255, 0.14)',
                          color: '#2962FF',
                          fontSize: '10.5px',
                          fontWeight: 600,
                        }}
                      >
                        {chip}
                      </span>
                    ))
                  )}
                </div>
              </div>
            </div>

            {/* Footer */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'flex-end',
                gap: '8px',
                padding: '10px 16px',
                borderTop: `1px solid ${borderCol}`,
                backgroundColor: subtleBg,
              }}
            >
              <button
                type="button"
                onClick={onClose}
                style={{
                  background: 'transparent',
                  border: `1px solid ${borderCol}`,
                  borderRadius: '6px',
                  padding: '6px 14px',
                  color: textMuted,
                  fontSize: '12px',
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                type="submit"
                data-testid="indicator-template-save-confirm"
                disabled={!nameDraft.trim()}
                style={{
                  backgroundColor: '#2962FF',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: '6px',
                  padding: '6px 16px',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: nameDraft.trim() ? 'pointer' : 'not-allowed',
                  opacity: nameDraft.trim() ? 1 : 0.5,
                }}
              >
                {existingMatch ? 'Overwrite' : 'Save'}
              </button>
            </div>
          </form>
        )}

        {/* Manage / Open Mode */}
        {mode === 'manage' && (
          <div style={{ padding: '12px 16px 16px', display: 'flex', flexDirection: 'column', gap: '10px', overflowY: 'auto' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                padding: '0 10px',
                height: '34px',
                borderRadius: '6px',
                backgroundColor: subtleBg,
                border: `1px solid ${borderCol}`,
              }}
            >
              <Search size={14} color={textMuted} />
              <input
                type="text"
                placeholder="Search saved templates..."
                data-testid="indicator-template-search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{
                  flex: 1,
                  border: 'none',
                  background: 'transparent',
                  color: textPrimary,
                  fontSize: '12.5px',
                  outline: 'none',
                }}
              />
            </div>

            {filteredTemplates.length === 0 ? (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '28px 16px',
                  borderRadius: '8px',
                  backgroundColor: subtleBg,
                  border: `1px dashed ${borderCol}`,
                  color: textMuted,
                  textAlign: 'center',
                }}
              >
                <FolderOpen size={24} opacity={0.6} />
                <div style={{ fontSize: '12.5px', fontWeight: 500 }}>
                  {indicatorTemplates.length === 0
                    ? 'No indicator templates saved yet.'
                    : 'No templates match your search.'}
                </div>
                {indicatorTemplates.length === 0 && (
                  <button
                    type="button"
                    onClick={() => onSwitchMode('save')}
                    style={{
                      backgroundColor: '#2962FF',
                      color: '#FFFFFF',
                      border: 'none',
                      borderRadius: '6px',
                      padding: '6px 14px',
                      fontSize: '12px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Save Current Chart as Template
                  </button>
                )}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {filteredTemplates.map((tpl) => {
                  const isActive = activeIndicatorTemplateId === tpl.id;
                  const tags = summarizeIndicatorTemplate(tpl);
                  const isRenaming = renamingId === tpl.id;
                  return (
                    <div
                      key={tpl.id}
                      data-testid={`manage-template-row-${tpl.id}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        padding: '8px 10px',
                        borderRadius: '7px',
                        backgroundColor: isActive ? 'rgba(41, 98, 255, 0.1)' : subtleBg,
                        border: `1px solid ${isActive ? 'rgba(41, 98, 255, 0.45)' : borderCol}`,
                      }}
                    >
                      <div
                        style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: 1, minWidth: 0, cursor: 'pointer' }}
                        onClick={() => {
                          if (!isRenaming) handleApply(tpl.id);
                        }}
                      >
                        <button
                          type="button"
                          title={tpl.favorite ? 'Remove favorite' : 'Pin template to top'}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleFavoriteIndicatorTemplate(tpl.id);
                          }}
                          style={{
                            background: 'transparent',
                            border: 'none',
                            padding: 2,
                            cursor: 'pointer',
                            color: tpl.favorite ? '#F59E0B' : textMuted,
                            display: 'flex',
                          }}
                        >
                          <Star size={14} fill={tpl.favorite ? '#F59E0B' : 'none'} />
                        </button>

                        <div style={{ minWidth: 0, flex: 1 }}>
                          {isRenaming ? (
                            <div
                              style={{ display: 'flex', alignItems: 'center', gap: '5px' }}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="text"
                                value={renameDraft}
                                maxLength={48}
                                autoFocus
                                onChange={(e) => setRenameDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' && renameDraft.trim()) {
                                    e.stopPropagation();
                                    renameIndicatorTemplate(tpl.id, renameDraft);
                                    setRenamingId(null);
                                  } else if (e.key === 'Escape') {
                                    e.stopPropagation();
                                    setRenamingId(null);
                                  }
                                }}
                                style={{
                                  flex: 1,
                                  height: '24px',
                                  padding: '0 6px',
                                  borderRadius: '4px',
                                  border: `1px solid #2962FF`,
                                  backgroundColor: surfaceBg,
                                  color: textPrimary,
                                  fontSize: '12px',
                                }}
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  if (renameDraft.trim()) renameIndicatorTemplate(tpl.id, renameDraft);
                                  setRenamingId(null);
                                }}
                                style={{
                                  background: '#2962FF',
                                  color: '#fff',
                                  border: 'none',
                                  borderRadius: '4px',
                                  padding: '3px 6px',
                                  cursor: 'pointer',
                                  display: 'flex',
                                }}
                              >
                                <Check size={12} />
                              </button>
                            </div>
                          ) : (
                            <>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                <span style={{ fontWeight: 600, color: textPrimary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {tpl.name}
                                </span>
                                {isActive && <BookmarkCheck size={13} color="#2962FF" />}
                              </div>
                              <div style={{ fontSize: '10.5px', color: textMuted, marginTop: '2px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {tags.length > 0 ? tags.join(' · ') : 'Clean chart'}
                              </div>
                            </>
                          )}
                        </div>
                      </div>

                      {!isRenaming && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
                          <button
                            type="button"
                            title="Update template with current chart setup"
                            onClick={() => {
                              saveIndicatorTemplate(tpl.name, {
                                rememberTimeframe: tpl.rememberTimeframe,
                                rememberChartType: tpl.rememberChartType,
                              });
                            }}
                            style={{
                              background: 'transparent',
                              border: `1px solid ${borderCol}`,
                              borderRadius: '4px',
                              padding: '4px',
                              color: textMuted,
                              cursor: 'pointer',
                              display: 'flex',
                            }}
                          >
                            <Save size={12} />
                          </button>
                          <button
                            type="button"
                            title="Rename template"
                            onClick={() => {
                              setRenamingId(tpl.id);
                              setRenameDraft(tpl.name);
                            }}
                            style={{
                              background: 'transparent',
                              border: `1px solid ${borderCol}`,
                              borderRadius: '4px',
                              padding: '4px',
                              color: textMuted,
                              cursor: 'pointer',
                              display: 'flex',
                            }}
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            title="Delete template"
                            data-testid={`manage-template-delete-${tpl.id}`}
                            onClick={() => deleteIndicatorTemplate(tpl.id)}
                            style={{
                              background: 'transparent',
                              border: `1px solid ${borderCol}`,
                              borderRadius: '4px',
                              padding: '4px',
                              color: '#F23645',
                              cursor: 'pointer',
                              display: 'flex',
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
