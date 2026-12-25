import React from 'react';
import {
  Eye,
  EyeOff,
  Lock,
  Settings,
  Trash2,
  Unlock,
} from 'lucide-react';
import {
  formatDrawingInstrumentBadge,
  getDrawingSummaryText,
  getDrawingToolLabel,
  type ChartDrawingObject,
} from '../../chart-engine/drawing-tools';
import {
  isSameInstrumentId,
  matchesInstrumentDrawing,
} from '../../services/cloudSyncClient';
import type { IndicatorMtfTimeframe } from '../../types/market';
import { triggerMobileHaptic } from '../mobileNativeBridge';
import { MOBILE_VP_INDICATORS } from './mobileAppConstants';
import type { MobileAppViewContext } from './mobileAppViewTypes';

export function renderMobileObjectTreeBody(ctx: MobileAppViewContext): React.ReactNode {
  const {
    setSelectedInstrumentId,
    drawings,
    drawingsHidden,
    setDrawingsHidden,
    indicators,
    setIndicators,
    vpConfig,
    setVpConfig,
    isDesktopWeb,
    setIndicatorsModalOpen,
    customOptionSymbols,
    objectTreeScope,
    setObjectTreeScope,
    hapticsEnabled,
    setActiveSheet,
    setIndicatorsDropdownOpen,
    mobileCatalog,
    selectedDrawingId,
    setSelectedDrawingId,
    setDrawingSettingsOpen,
    preserveDrawingSelectionRef,
    activeSymbol,
    P,
    handleUpdateDrawing,
    handleDeleteDrawing,
    handleClearSymbolDrawings,
    handleClearAllDrawings,
    handleDeleteIndicator,
    handleToggleIndicatorVisible,
    symbolDrawings,
  } = ctx;
    const displayedDrawings = (objectTreeScope === 'all' ? drawings : symbolDrawings)
      .slice()
      .sort((a, b) => (b.updatedAtMs ?? b.createdAtMs ?? 0) - (a.updatedAtMs ?? a.createdAtMs ?? 0));

    const handleSelectObjectTreeDrawing = (d: ChartDrawingObject) => {
      triggerMobileHaptic('light', hapticsEnabled);
      if (!matchesInstrumentDrawing(d.instrumentId, activeSymbol.id, activeSymbol.symbol)) {
        // Preserve selected drawing across instrument switch so the tapped object stays highlighted
        preserveDrawingSelectionRef.current = true;
        const badgeSym = formatDrawingInstrumentBadge(d.instrumentId).toUpperCase();
        const targetEntry =
          customOptionSymbols.find((s) => isSameInstrumentId(s.id, d.instrumentId)) ??
          mobileCatalog.find((s) => isSameInstrumentId(s.id, d.instrumentId)) ??
          mobileCatalog.find((s) => s.symbol.toUpperCase() === badgeSym);
        if (targetEntry) {
          setSelectedInstrumentId(targetEntry.id);
        } else if (!d.instrumentId.toUpperCase().startsWith('SYM:')) {
          setSelectedInstrumentId(d.instrumentId);
        }
      }
      setSelectedDrawingId(d.id);
      if (!isDesktopWeb) {
        setActiveSheet('none');
      }
    };

    return (
      <div
        data-testid="object-tree-panel-body"
        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        {/* Scope Switcher: This Chart vs All Charts */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 4,
            padding: 3,
            borderRadius: 8,
            backgroundColor: P.inputBg,
            border: `1px solid ${P.borderStrong}`,
          }}
        >
          <button
            type="button"
            data-testid="mobile-object-tree-scope-chart"
            onClick={() => setObjectTreeScope('chart')}
            style={{
              padding: '5px 6px',
              borderRadius: 6,
              border: 'none',
              backgroundColor: objectTreeScope === 'chart' ? P.accentSoft : 'transparent',
              color: objectTreeScope === 'chart' ? P.accentText : P.muted,
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            This Chart ({symbolDrawings.length})
          </button>
          <button
            type="button"
            data-testid="mobile-object-tree-scope-all"
            onClick={() => setObjectTreeScope('all')}
            style={{
              padding: '5px 6px',
              borderRadius: 6,
              border: 'none',
              backgroundColor: objectTreeScope === 'all' ? P.accentSoft : 'transparent',
              color: objectTreeScope === 'all' ? P.accentText : P.muted,
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            All Charts ({drawings.length})
          </button>
        </div>

        {/* Drawings List Section */}
        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6, gap: 6 }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: P.muted }}>
              DRAWINGS ({displayedDrawings.length})
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                data-testid="mobile-object-tree-toggle-hide-all"
                onClick={() => {
                  triggerMobileHaptic('light', hapticsEnabled);
                  setDrawingsHidden((h) => !h);
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '2px 7px',
                  borderRadius: 6,
                  border: `1px solid ${drawingsHidden ? '#F59E0B' : P.borderStrong}`,
                  backgroundColor: drawingsHidden ? 'rgba(245,158,11,0.16)' : P.surfaceAlt,
                  color: drawingsHidden ? '#FBBF24' : P.text,
                  fontSize: 10.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {drawingsHidden ? <EyeOff size={11} /> : <Eye size={11} />}
                <span>{drawingsHidden ? 'Hidden' : 'Visible'}</span>
              </button>
              {displayedDrawings.length > 0 && (
                <button
                  type="button"
                  data-testid="mobile-object-tree-clear-all"
                  onClick={() => {
                    triggerMobileHaptic('medium', hapticsEnabled);
                    if (objectTreeScope === 'all') handleClearAllDrawings();
                    else handleClearSymbolDrawings();
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    padding: '2px 7px',
                    borderRadius: 6,
                    border: '1px solid rgba(239,68,68,0.45)',
                    backgroundColor: 'rgba(239,68,68,0.12)',
                    color: '#F87171',
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  <Trash2 size={11} />
                  <span>Clear All</span>
                </button>
              )}
            </div>
          </div>

          {displayedDrawings.length === 0 ? (
            <div
              data-testid="mobile-object-tree-empty"
              style={{
                padding: '12px 10px',
                borderRadius: 8,
                backgroundColor: P.inputBg,
                border: `1px dashed ${P.borderStrong}`,
                fontSize: 11.5,
                color: P.muted,
                textAlign: 'center',
              }}
            >
              <div>
                {objectTreeScope === 'chart'
                  ? `No drawings on ${activeSymbol.symbol}.`
                  : 'No drawings saved yet.'}
              </div>
              {objectTreeScope === 'chart' && drawings.length > 0 && (
                <button
                  type="button"
                  onClick={() => setObjectTreeScope('all')}
                  style={{
                    marginTop: 6,
                    border: 'none',
                    background: 'transparent',
                    color: P.accentText,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                    textDecoration: 'underline',
                  }}
                >
                  View all {drawings.length} drawing{drawings.length > 1 ? 's' : ''}
                </button>
              )}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {displayedDrawings.map((d) => {
                const isSelected = selectedDrawingId === d.id;
                const isVisible = d.visible !== false;
                const summary = getDrawingSummaryText(d);
                const symBadge = formatDrawingInstrumentBadge(d.instrumentId);
                return (
                  <div
                    key={d.id}
                    data-testid={`object-tree-drawing-${d.id}`}
                    onClick={() => handleSelectObjectTreeDrawing(d)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      padding: '7px 8px',
                      borderRadius: 8,
                      backgroundColor: isSelected ? P.accentSoft : P.inputBg,
                      border: `1px solid ${isSelected ? P.accent : P.borderStrong}`,
                      opacity: isVisible ? 1 : 0.55,
                      fontSize: 11.5,
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, flex: 1 }}>
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: 999,
                          backgroundColor: d.color || '#38BDF8',
                          flexShrink: 0,
                        }}
                      />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 5,
                            fontWeight: 700,
                            color: P.textStrong,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {getDrawingToolLabel(d.tool)}
                          </span>
                          {objectTreeScope === 'all' && (
                            <span
                              style={{
                                fontSize: 9.5,
                                fontWeight: 700,
                                padding: '1px 5px',
                                borderRadius: 4,
                                backgroundColor: P.surfaceAlt,
                                color: P.muted,
                                flexShrink: 0,
                              }}
                            >
                              {symBadge}
                            </span>
                          )}
                        </div>
                        {summary && (
                          <div
                            style={{
                              fontSize: 10,
                              color: P.muted,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              fontVariantNumeric: 'tabular-nums',
                            }}
                          >
                            {summary}
                          </div>
                        )}
                      </div>
                    </div>

                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                      <button
                        type="button"
                        data-testid={`object-tree-visible-${d.id}`}
                        aria-label={isVisible ? 'Hide Drawing' : 'Show Drawing'}
                        title={isVisible ? 'Hide Drawing' : 'Show Drawing'}
                        onClick={(e) => {
                          e.stopPropagation();
                          triggerMobileHaptic('light', hapticsEnabled);
                          handleUpdateDrawing({ ...d, visible: !isVisible });
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: isVisible ? P.muted : '#FBBF24',
                          cursor: 'pointer',
                          padding: 4,
                        }}
                      >
                        {isVisible ? <Eye size={13} /> : <EyeOff size={13} />}
                      </button>
                      <button
                        type="button"
                        data-testid={`object-tree-lock-${d.id}`}
                        aria-label={d.locked ? 'Unlock Drawing' : 'Lock Drawing'}
                        title={d.locked ? 'Unlock Drawing' : 'Lock Drawing'}
                        onClick={(e) => {
                          e.stopPropagation();
                          triggerMobileHaptic('light', hapticsEnabled);
                          handleUpdateDrawing({ ...d, locked: !d.locked });
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: d.locked ? '#FBBF24' : P.muted,
                          cursor: 'pointer',
                          padding: 4,
                        }}
                      >
                        {d.locked ? <Lock size={13} /> : <Unlock size={13} />}
                      </button>
                      <button
                        type="button"
                        data-testid={`object-tree-settings-${d.id}`}
                        aria-label="Drawing Settings"
                        title="Drawing Settings"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSelectObjectTreeDrawing(d);
                          setDrawingSettingsOpen(true);
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: P.accentText,
                          cursor: 'pointer',
                          padding: 4,
                        }}
                      >
                        <Settings size={13} />
                      </button>
                      <button
                        type="button"
                        data-testid={`object-tree-delete-${d.id}`}
                        aria-label="Delete Drawing"
                        title="Delete Drawing"
                        onClick={(e) => {
                          e.stopPropagation();
                          triggerMobileHaptic('light', hapticsEnabled);
                          handleDeleteDrawing(d.id);
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#F87171',
                          cursor: 'pointer',
                          padding: 4,
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Active Indicators Section */}
        {(() => {
          const activeVpRows = MOBILE_VP_INDICATORS.filter((vp) => vp.toggleKey && vpConfig[vp.toggleKey]);
          const totalActiveCount = indicators.length + activeVpRows.length;
          return (
            <div style={{ paddingTop: 10, borderTop: `1px solid ${P.border}` }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: P.muted }}>
                  ACTIVE INDICATORS ({totalActiveCount})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (isDesktopWeb) {
                      setIndicatorsModalOpen(true);
                    } else {
                      setActiveSheet('none');
                      setIndicatorsDropdownOpen(true);
                    }
                  }}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: P.accentText,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  + Add
                </button>
              </div>
              {totalActiveCount === 0 ? (
                <div style={{ fontSize: 11, color: P.muted }}>No active indicators on this chart.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {activeVpRows.map((vp) => (
                    <div
                      key={`ot-vp-${vp.id}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                        padding: '6px 8px',
                        borderRadius: 6,
                        backgroundColor: P.inputBg,
                        border: `1px solid ${P.accent}`,
                        fontSize: 11.5,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        <span style={{ width: 7, height: 7, borderRadius: 999, backgroundColor: vp.color, flexShrink: 0 }} />
                        <span style={{ fontWeight: 600, color: P.textStrong }}>{vp.name}</span>
                      </div>
                      <button
                        type="button"
                        aria-label={`Remove ${vp.name}`}
                        onClick={() => {
                          if (vp.toggleKey) {
                            const k = vp.toggleKey;
                            setVpConfig((prev) => ({ ...prev, [k]: false }));
                            triggerMobileHaptic('light', hapticsEnabled);
                          }
                        }}
                        style={{
                          border: 'none',
                          background: 'transparent',
                          color: '#F87171',
                          cursor: 'pointer',
                          padding: 4,
                          display: 'flex',
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                  {indicators.map((ind) => (
                <div
                  key={ind.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    padding: '6px 8px',
                    borderRadius: 6,
                    backgroundColor: P.inputBg,
                    border: `1px solid ${P.borderStrong}`,
                    fontSize: 11.5,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    <span style={{ width: 7, height: 7, borderRadius: 999, backgroundColor: ind.color || '#38BDF8', flexShrink: 0 }} />
                    <span style={{ fontWeight: 600, color: ind.enabled ? P.textStrong : P.muted }}>{ind.name}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    {isDesktopWeb && (
                      <select
                        aria-label={`MTF for ${ind.name}`}
                        value={ind.mtfTimeframe || 'chart'}
                        onChange={(e) => {
                          const nextTf = e.target.value as IndicatorMtfTimeframe;
                          const nowMs = Date.now();
                          setIndicators((prev) =>
                            prev.map((it) => (it.id === ind.id ? { ...it, mtfTimeframe: nextTf, updatedAtMs: nowMs } : it)),
                          );
                        }}
                        style={{
                          backgroundColor: P.surfaceAlt,
                          border: `1px solid ${P.borderStrong}`,
                          borderRadius: 4,
                          color: P.text,
                          fontSize: 10,
                          padding: '2px 4px',
                        }}
                      >
                        <option value="chart">Chart</option>
                        <option value="15m">15m</option>
                        <option value="1h">1h</option>
                        <option value="4h">4h</option>
                        <option value="1D">1D</option>
                      </select>
                    )}
                    <button
                      type="button"
                      onClick={() => handleToggleIndicatorVisible(ind.id)}
                      style={{ background: 'transparent', border: 'none', color: P.muted, cursor: 'pointer', padding: 2 }}
                    >
                      {ind.enabled ? <Eye size={12} /> : <EyeOff size={12} />}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteIndicator(ind.id)}
                      style={{ background: 'transparent', border: 'none', color: '#F87171', cursor: 'pointer', padding: 2 }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
            </div>
          );
        })()}
      </div>
    );
}
