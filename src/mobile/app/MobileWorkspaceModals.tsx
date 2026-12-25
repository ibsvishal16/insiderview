import React, { useState } from 'react';
import {
  BarChart3,
  CircleDot,
  Cloud,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react';
import { DEFAULT_CLOUD_SYNC_URL } from '../../services/cloudSyncClient';
import { buildMobileOptionInstrumentId } from '../../services/trading/DualPaperAccounts';
import { resolveOptionUnderlyingSpot } from '../../services/trading/MobilePaperBrokerEngine';
import { MobileOptionStrikeSheet } from '../MobileOptionStrikeSheet';
import type { MobileOptionsProvider } from '../MobileOptionChainScreen';
import type { MobileAppViewContext } from './mobileAppViewTypes';
import { MobileOverlaysPanel, MobileTemplatesPanel } from './MobileOverlaysAndTemplatesPanel';

export const MobileWorkspaceModals: React.FC<{ ctx: MobileAppViewContext }> = ({ ctx }) => {
  const [desktopModalTab, setDesktopModalTab] = useState<'indicators' | 'overlays' | 'templates'>('indicators');
  const {
    setSelectedInstrumentId,
    indicatorsModalOpen,
    setIndicatorsModalOpen,
    indicatorSearch,
    setIndicatorSearch,
    chartSettings,
    updateChartSettings,
    volumeBubbleSettings,
    updateVolumeBubbleSettings,
    resetVolumeBubbleSettings,
    timeframe,
    indicatorTemplates,
    activeIndicatorTemplateId,
    handleSaveIndicatorTemplate,
    handleApplyIndicatorTemplate,
    handleToggleFavoriteIndicatorTemplate,
    handleDeleteIndicatorTemplate,
    activeExtrasCount,
    cloudState,
    cloudModalOpen,
    setCloudModalOpen,
    symbolPickerOpen,
    setSymbolPickerOpen,
    symbolQuery,
    setSymbolQuery,
    symbolExchangeFilter,
    setSymbolExchangeFilter,
    symbolSegmentFilter,
    setSymbolSegmentFilter,
    setSymbolPickerLimit,
    catalogRefreshing,
    mobileCatalog,
    loadFullMobileCatalog,
    activeSymbol,
    isLight,
    P,
    handleAddIndicator,
    resolveOptionUnderlyingInstrument,
    nseCatalogCount,
    showSearchSegmentBar,
    searchSegmentCounts,
    filteredSymbolsAll,
    filteredSymbols,
    filteredIndicatorTemplates,
    filteredVpIndicators,
    vpConfig,
    setVpConfig,
    activeTool,
    setActiveTool,
    renderCloudSyncBody,
  } = ctx;
  return (
    <>
      {/* ==================== DESKTOP INDICATORS CATALOG MODAL ==================== */}
      {indicatorsModalOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 60,
            backgroundColor: 'rgba(6, 10, 18, 0.72)',
            backdropFilter: 'blur(3px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
          onClick={() => setIndicatorsModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 460,
              maxHeight: '78vh',
              backgroundColor: P.surface,
              border: `1px solid ${P.borderStrong}`,
              borderRadius: 12,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              boxShadow: '0 24px 64px rgba(0,0,0,0.55)',
            }}
          >
            <div
              style={{
                padding: '12px 14px',
                borderBottom: `1px solid ${P.border}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <strong style={{ fontSize: 14, color: P.textStrong }}>Indicators &amp; Overlays</strong>
              <button
                type="button"
                onClick={() => setIndicatorsModalOpen(false)}
                style={{ background: 'transparent', border: 'none', color: P.muted, cursor: 'pointer' }}
              >
                <X size={16} />
              </button>
            </div>
            <div
              style={{
                padding: '8px 14px',
                borderBottom: `1px solid ${P.border}`,
                display: 'flex',
                gap: 6,
              }}
            >
              {(
                [
                  { id: 'indicators', label: 'Indicators' },
                  { id: 'overlays', label: `Overlays${activeExtrasCount > 0 ? ` (${activeExtrasCount})` : ''}` },
                  { id: 'templates', label: `Templates (${indicatorTemplates.length})` },
                ] as const
              ).map((tab) => {
                const active = desktopModalTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    data-testid={`mobile-web-ind-tab-${tab.id}`}
                    onClick={() => setDesktopModalTab(tab.id)}
                    style={{
                      padding: '5px 10px',
                      borderRadius: 7,
                      border: `1px solid ${active ? P.accent : P.borderStrong}`,
                      backgroundColor: active ? P.accentSoft : P.surfaceAlt,
                      color: active ? P.accentText : P.muted,
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
            {desktopModalTab === 'indicators' && (
              <div style={{ padding: '10px 14px', borderBottom: `1px solid ${P.border}` }}>
                <input
                  type="text"
                  autoFocus
                  value={indicatorSearch}
                  onChange={(e) => setIndicatorSearch(e.target.value)}
                  placeholder="Search EMA, VWAP, RSI, Supertrend..."
                  style={{
                    width: '100%',
                    backgroundColor: P.inputBg,
                    border: `1px solid ${P.borderStrong}`,
                    borderRadius: 7,
                    padding: '8px 10px',
                    color: P.text,
                    fontSize: 12.5,
                  }}
                />
              </div>
            )}
            <div style={{ overflowY: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 5 }}>
              {desktopModalTab === 'overlays' ? (
                <MobileOverlaysPanel
                  chartSettings={chartSettings}
                  onUpdateChartSettings={updateChartSettings}
                  volumeBubbleSettings={volumeBubbleSettings}
                  onUpdateVolumeBubbleSettings={updateVolumeBubbleSettings}
                  onResetVolumeBubbleSettings={resetVolumeBubbleSettings}
                  activeTimeframe={timeframe}
                  activeSymbol={activeSymbol}
                  P={P}
                  isLight={isLight}
                />
              ) : desktopModalTab === 'templates' ? (
                <MobileTemplatesPanel
                  templates={indicatorTemplates}
                  activeTemplateId={activeIndicatorTemplateId}
                  cloudSynced={Boolean(cloudState.user)}
                  onSaveTemplate={handleSaveIndicatorTemplate}
                  onApplyTemplate={handleApplyIndicatorTemplate}
                  onToggleFavorite={handleToggleFavoriteIndicatorTemplate}
                  onDeleteTemplate={handleDeleteIndicatorTemplate}
                  P={P}
                  isLight={isLight}
                />
              ) : (
                <>
                  {(!indicatorSearch.trim() ||
                    'big trade bubbles volume bubble institutional orderflow delta'.includes(
                      indicatorSearch.trim().toLowerCase(),
                    )) && (
                    <button
                      type="button"
                      data-testid="mobile-web-ind-opt-volume-bubbles"
                      onClick={() =>
                        updateVolumeBubbleSettings({
                          enabled: !(volumeBubbleSettings.enabled && !volumeBubbleSettings.hidden),
                          hidden: false,
                        })
                      }
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '9px 12px',
                        borderRadius: 8,
                        border: `1px solid ${volumeBubbleSettings.enabled && !volumeBubbleSettings.hidden ? P.accent : P.border}`,
                        backgroundColor:
                          volumeBubbleSettings.enabled && !volumeBubbleSettings.hidden ? P.accentSoft : P.inputBg,
                        color: P.textStrong,
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <CircleDot size={14} color="#089981" />
                        <span style={{ fontSize: 12.5, fontWeight: 600 }}>Big Trade Bubbles</span>
                      </div>
                      <span
                        style={{
                          fontSize: 10.5,
                          fontWeight: 700,
                          color:
                            volumeBubbleSettings.enabled && !volumeBubbleSettings.hidden ? P.green : P.muted,
                        }}
                      >
                        {volumeBubbleSettings.enabled && !volumeBubbleSettings.hidden ? 'ON ✓' : 'OFF'}
                      </span>
                    </button>
                  )}
                  {filteredVpIndicators.map((vp) => {
                    const isOn = vp.toggleKey ? Boolean(vpConfig[vp.toggleKey]) : activeTool === vp.drawingTool;
                    return (
                      <button
                        key={vp.id}
                        type="button"
                        data-testid={`mobile-web-ind-opt-${vp.id}`}
                        onClick={() => {
                          if (vp.toggleKey) {
                            const k = vp.toggleKey;
                            setVpConfig((prev) => ({ ...prev, [k]: !prev[k] }));
                          } else if (vp.drawingTool) {
                            setActiveTool(vp.drawingTool);
                            setIndicatorsModalOpen(false);
                          }
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '9px 12px',
                          borderRadius: 8,
                          border: `1px solid ${isOn ? P.accent : P.border}`,
                          backgroundColor: isOn ? P.accentSoft : P.inputBg,
                          color: P.textStrong,
                          cursor: 'pointer',
                          textAlign: 'left',
                          gap: 8,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                          <BarChart3 size={14} color={vp.color} style={{ flexShrink: 0 }} />
                          <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                            <span style={{ fontSize: 12.5, fontWeight: 600 }}>{vp.name}</span>
                            <span style={{ fontSize: 10, color: P.muted }}>{vp.subtitle}</span>
                          </div>
                        </div>
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 700,
                            flexShrink: 0,
                            color: isOn ? P.green : P.muted,
                          }}
                        >
                          {vp.toggleKey ? (isOn ? 'ON ✓' : 'OFF') : 'Draw'}
                        </span>
                      </button>
                    );
                  })}
                  {filteredIndicatorTemplates.map((tpl) => (
                    <button
                      key={tpl.typeId}
                      type="button"
                      onClick={() => handleAddIndicator(tpl)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '9px 12px',
                        borderRadius: 8,
                        border: `1px solid ${P.border}`,
                        backgroundColor: P.inputBg,
                        color: P.textStrong,
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ width: 8, height: 8, borderRadius: 999, backgroundColor: tpl.color }} />
                        <span style={{ fontSize: 12.5, fontWeight: 600 }}>{tpl.name}</span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 10, color: P.muted }}>{tpl.category}</span>
                        <Plus size={14} color={P.accentText} />
                      </div>
                    </button>
                  ))}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== DESKTOP CLOUD SYNC & ACCOUNT MODAL ==================== */}
      {cloudModalOpen && (
        <div
          data-testid="web-cloud-sync-modal"
          className="iv-backdrop-enter"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 62,
            backgroundColor: isLight ? 'rgba(15, 23, 42, 0.36)' : 'rgba(6, 10, 18, 0.72)',
            backdropFilter: 'blur(3px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
          onClick={() => setCloudModalOpen(false)}
        >
          <div
            className="iv-sheet-enter"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 420,
              backgroundColor: P.surface,
              border: `1px solid ${P.borderStrong}`,
              borderRadius: 12,
              overflow: 'hidden',
              boxShadow: isLight ? '0 20px 48px rgba(15,23,42,0.18)' : '0 24px 64px rgba(0,0,0,0.55)',
            }}
          >
            <div
              style={{
                padding: '12px 16px',
                borderBottom: `1px solid ${P.border}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Cloud size={16} color={P.infoIcon} />
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: P.textStrong }}>
                    Insiderview Cloud Sync
                  </div>
                  <div style={{ fontSize: 10.5, color: P.muted }}>
                    Sync Drawings, Indicators &amp; Alerts with Insiderview Desktop
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCloudModalOpen(false)}
                style={{ background: 'transparent', border: 'none', color: P.muted, cursor: 'pointer' }}
              >
                <X size={16} />
              </button>
            </div>
            <div style={{ padding: 16 }}>{renderCloudSyncBody()}</div>
          </div>
        </div>
      )}

      {/* ==================== SYMBOL SEARCH MODAL ==================== */}
      {symbolPickerOpen && (
        <div
          className="iv-backdrop-enter"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 65,
            backgroundColor: isLight ? 'rgba(15, 23, 42, 0.36)' : 'rgba(6, 10, 18, 0.78)',
            backdropFilter: 'blur(3px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 14,
          }}
          onClick={() => setSymbolPickerOpen(false)}
        >
          <div
            className="iv-sheet-enter"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 460,
              maxHeight: '80vh',
              backgroundColor: P.surface,
              border: `1px solid ${P.borderStrong}`,
              borderRadius: 16,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              boxShadow: isLight ? '0 20px 48px rgba(15,23,42,0.18)' : '0 24px 64px rgba(0,0,0,0.55)',
            }}
          >
            <div style={{ padding: '12px 12px 10px', borderBottom: `1px solid ${P.border}`, display: 'flex', flexDirection: 'column', gap: 9 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  type="text"
                  autoFocus
                  value={symbolQuery}
                  onChange={(e) => setSymbolQuery(e.target.value)}
                  placeholder={`Search ${mobileCatalog.length.toLocaleString()} scripts (Binance, CoinDCX, Forex, NSE)...`}
                  style={{
                    flex: 1,
                    minHeight: 40,
                    backgroundColor: P.inputBg,
                    border: `1px solid ${P.borderStrong}`,
                    borderRadius: 10,
                    padding: '9px 12px',
                    color: P.textStrong,
                    fontSize: 13.5,
                  }}
                />
                <button
                  type="button"
                  title="Refresh Full Catalog"
                  onClick={() => void loadFullMobileCatalog(true)}
                  style={{
                    background: P.surfaceAlt,
                    border: `1px solid ${P.borderStrong}`,
                    borderRadius: 9,
                    width: 36,
                    height: 36,
                    display: 'grid',
                    placeItems: 'center',
                    color: catalogRefreshing ? P.accentText : P.muted,
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  <RefreshCw size={15} />
                </button>
                <button
                  type="button"
                  aria-label="Close Symbol Search"
                  onClick={() => setSymbolPickerOpen(false)}
                  style={{
                    width: 36,
                    height: 36,
                    borderRadius: 9,
                    border: `1px solid ${P.border}`,
                    backgroundColor: P.inputBg,
                    color: P.muted,
                    display: 'grid',
                    placeItems: 'center',
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  <X size={17} />
                </button>
              </div>
              <div style={{ display: 'flex', gap: 5, overflowX: 'auto', alignItems: 'center' }}>
                {(
                  [
                    { id: 'ALL', label: `All (${mobileCatalog.length})` },
                    { id: 'BINANCE', label: 'Binance' },
                    { id: 'COINDCX', label: 'CoinDCX' },
                    { id: 'FOREX', label: 'Forex' },
                    { id: 'FYERS', label: `NSE (${nseCatalogCount})` },
                  ] as const
                ).map((ex) => {
                  const active = symbolExchangeFilter === ex.id;
                  return (
                    <button
                      key={ex.id}
                      type="button"
                      data-testid={`mobile-search-exchange-${ex.id}`}
                      onClick={() => {
                        setSymbolExchangeFilter(ex.id);
                        setSymbolPickerLimit(150);
                        if (ex.id === 'FOREX' || ex.id === 'FYERS') {
                          setSymbolSegmentFilter('ALL');
                        }
                      }}
                      style={{
                        padding: '4px 9px',
                        borderRadius: 999,
                        border: `1px solid ${active ? P.accent : P.border}`,
                        backgroundColor: active ? P.accent : P.surfaceAlt,
                        color: active ? '#FFFFFF' : P.text,
                        fontSize: 11,
                        fontWeight: 700,
                        whiteSpace: 'nowrap',
                        cursor: 'pointer',
                      }}
                    >
                      {ex.label}
                    </button>
                  );
                })}
              </div>
              {showSearchSegmentBar && (
                <div
                  data-testid="mobile-search-segment-bar"
                  style={{ display: 'flex', gap: 5, alignItems: 'center' }}
                >
                  {(
                    [
                      { id: 'ALL', label: `All (${searchSegmentCounts.all})` },
                      { id: 'FUTURES', label: `Futures (${searchSegmentCounts.futures})` },
                      { id: 'SPOT', label: `Spot (${searchSegmentCounts.spot})` },
                    ] as const
                  ).map((seg) => {
                    const active = symbolSegmentFilter === seg.id;
                    const segColor =
                      seg.id === 'FUTURES'
                        ? '#A855F7'
                        : seg.id === 'SPOT'
                          ? '#0EA5E9'
                          : P.accent;
                    return (
                      <button
                        key={seg.id}
                        type="button"
                        data-testid={`mobile-search-segment-${seg.id}`}
                        onClick={() => {
                          setSymbolSegmentFilter(seg.id);
                          setSymbolPickerLimit(150);
                        }}
                        style={{
                          flex: 1,
                          padding: '5px 8px',
                          borderRadius: 7,
                          border: `1px solid ${active ? segColor : P.border}`,
                          backgroundColor: active ? `${segColor}24` : P.inputBg,
                          color: active ? segColor : P.muted,
                          fontSize: 11,
                          fontWeight: 800,
                          whiteSpace: 'nowrap',
                          cursor: 'pointer',
                        }}
                      >
                        {seg.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <div style={{ overflowY: 'auto', padding: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
              {filteredSymbols.map((s) => {
                const isCdxFut = s.provider === 'COINDCX_FUTURES';
                const isBinFut = s.provider === 'BINANCE_FUTURES';
                const badgeText =
                  s.provider === 'EXNESS_API'
                    ? 'SWISSQUOTE'
                    : s.provider === 'FYERS' || s.provider === 'NSE'
                      ? 'NSE'
                      : isCdxFut
                        ? 'COINDCX FUTURES'
                        : s.provider === 'COINDCX_SPOT'
                          ? 'COINDCX SPOT'
                          : isBinFut
                            ? 'BINANCE FUTURES'
                            : s.provider.replace('_API', '').replace('_', ' ');
                const badgeColor = isCdxFut
                  ? '#C084FC'
                  : isBinFut
                    ? '#FACC15'
                    : '#38BDF8';
                return (
                <button
                  key={s.id}
                  type="button"
                  data-testid={`mobile-search-row-${s.id}`}
                  onClick={() => {
                    setSelectedInstrumentId(s.id);
                    setSymbolPickerOpen(false);
                    setSymbolQuery('');
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    minHeight: 48,
                    padding: '10px 12px',
                    borderRadius: 10,
                    border: `1px solid ${s.id === activeSymbol.id ? P.accent : P.border}`,
                    backgroundColor: s.id === activeSymbol.id ? P.accentSoft : P.inputBg,
                    color: P.textStrong,
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                >
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 700 }}>{s.symbol}</div>
                    <div style={{ fontSize: 11, color: P.muted }}>{s.displayName}</div>
                  </div>
                  <span
                    style={{
                      fontSize: 10,
                      padding: '2px 6px',
                      borderRadius: 4,
                      backgroundColor: isCdxFut
                        ? 'rgba(168,85,247,0.16)'
                        : isBinFut
                          ? 'rgba(234,179,8,0.16)'
                          : P.surfaceAlt,
                      color: badgeColor,
                      fontWeight: 700,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {badgeText}
                  </span>
                </button>
                );
              })}
              {filteredSymbolsAll.length > filteredSymbols.length && (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, padding: '8px 4px' }}>
                  <div style={{ fontSize: 11, color: P.muted }}>
                    Showing {filteredSymbols.length} of {filteredSymbolsAll.length.toLocaleString()} scripts — type above to search any script
                  </div>
                  <button
                    type="button"
                    data-testid="mobile-symbol-load-more-btn"
                    onClick={() => setSymbolPickerLimit((n) => n + 200)}
                    style={{
                      padding: '6px 14px',
                      borderRadius: 7,
                      border: `1px solid ${P.borderStrong}`,
                      backgroundColor: P.surfaceAlt,
                      color: P.textStrong,
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Load More ({(filteredSymbolsAll.length - filteredSymbols.length).toLocaleString()} remaining)
                  </button>
                </div>
              )}
              {(() => {
                const cleanQ = symbolQuery.trim().toUpperCase();
                const hasExact = filteredSymbolsAll.some((x) => x.symbol.toUpperCase() === cleanQ);
                if (
                  (symbolExchangeFilter === 'FYERS' || symbolExchangeFilter === 'ALL') &&
                  /^[A-Z0-9&-]{2,20}$/.test(cleanQ) &&
                  !hasExact
                ) {
                  return (
                    <button
                      type="button"
                      data-testid="mobile-symbol-direct-nse-btn"
                      onClick={() => {
                        const target = resolveOptionUnderlyingInstrument('NSE', cleanQ);
                        if (target) setSelectedInstrumentId(target.id);
                        setSymbolPickerOpen(false);
                        setSymbolQuery('');
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '9px 12px',
                        borderRadius: 8,
                        border: `1px dashed ${P.accent}`,
                        backgroundColor: P.accentSoft,
                        color: P.accentText,
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 12.5, fontWeight: 800 }}>Open {cleanQ} on NSE</div>
                        <div style={{ fontSize: 10.5, color: P.muted }}>Load NSE equity directly</div>
                      </div>
                      <span style={{ fontSize: 10, fontWeight: 800 }}>NSE →</span>
                    </button>
                  );
                }
                return null;
              })()}
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export const MobileOptionDepthSheetHost: React.FC<{ ctx: MobileAppViewContext }> = ({ ctx }) => {
  const {
    watchlistQuotes,
    chartDepthSheetOpen,
    setChartDepthSheetOpen,
    favorites,
    hapticsEnabled,
    isOnline,
    cloudState,
    activeSymbol,
    isMarketOpen,
    P,
    handleOpenOptionUnderlyingChart,
    handleOpenOptionStrikeChart,
    handlePlaceOptionPaperOrder,
    handleCreateOptionStrikeAlert,
    handleToggleFavorite,
    displayPrice,
    activeOptionChartRow,
  } = ctx;
  return (
    <>
      {/* ==================== ON-CHART OPTION STRIKE DEPTH & ORDER SHEET ==================== */}
      {chartDepthSheetOpen && activeSymbol.optionMeta && activeOptionChartRow && (() => {
        const sheetProvider: MobileOptionsProvider =
          activeSymbol.optionMeta.provider === 'COINDCX' || activeSymbol.id.startsWith('COINDCX_OPT:')
            ? 'COINDCX'
            : 'NSE';
        const resolvedSpot = resolveOptionUnderlyingSpot(
          activeSymbol.optionMeta,
          activeSymbol.id,
          displayPrice ?? activeSymbol.optionMeta.ltp,
          watchlistQuotes,
        );
        return (
          <MobileOptionStrikeSheet
            palette={P}
            provider={sheetProvider}
            underlying={activeSymbol.optionMeta.underlying}
            row={activeOptionChartRow}
            initialSide={activeSymbol.optionMeta.side}
            spotPrice={resolvedSpot > 0 ? resolvedSpot : activeSymbol.optionMeta.strike}
            lotSize={activeSymbol.optionMeta.lotSize}
            workerBaseUrl={cloudState.serverUrl || DEFAULT_CLOUD_SYNC_URL}
            isLiveMarket={isMarketOpen}
            isOnline={isOnline}
            hapticsEnabled={hapticsEnabled}
            isFavorite={favorites.includes(
              buildMobileOptionInstrumentId({
                provider: sheetProvider,
                underlying: activeSymbol.optionMeta.underlying,
                expiry: activeSymbol.optionMeta.expiry,
                strike: activeSymbol.optionMeta.strike,
                side: activeSymbol.optionMeta.side,
              }),
            )}
            isFavoriteForId={(id) => favorites.includes(id)}
            onClose={() => setChartDepthSheetOpen(false)}
            onOpenStrikeChart={(leg, lotSize) => {
              setChartDepthSheetOpen(false);
              handleOpenOptionStrikeChart({
                provider: sheetProvider,
                underlying: activeSymbol.optionMeta!.underlying,
                leg,
                lotSize,
                spotPrice: resolvedSpot > 0 ? resolvedSpot : activeSymbol.optionMeta!.strike,
              });
            }}
            onOpenUnderlyingChart={() => {
              setChartDepthSheetOpen(false);
              handleOpenOptionUnderlyingChart(sheetProvider, activeSymbol.optionMeta!.underlying);
            }}
            onPlacePaperOrder={({ leg, side, lots, lotSize }) =>
              handlePlaceOptionPaperOrder({
                provider: sheetProvider,
                underlying: activeSymbol.optionMeta!.underlying,
                leg,
                side,
                lots,
                lotSize,
                spotPrice: resolvedSpot > 0 ? resolvedSpot : activeSymbol.optionMeta!.strike,
              })
            }
            onCreateStrikeAlert={(strike) => {
              handleCreateOptionStrikeAlert({
                provider: sheetProvider,
                underlying: activeSymbol.optionMeta!.underlying,
                strike,
                spotPrice: resolvedSpot > 0 ? resolvedSpot : activeSymbol.optionMeta!.strike,
              });
            }}
            onToggleFavorite={handleToggleFavorite}
          />
        );
      })()}
    </>
  );
};
