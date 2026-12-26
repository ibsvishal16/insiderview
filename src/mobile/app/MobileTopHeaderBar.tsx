import React from 'react';
import {
  Activity,
  Cloud,
  History,
  Maximize2,
  Moon,
  PanelRight,
  Search,
  Share2,
  SlidersHorizontal,
  Sun,
  WifiOff,
} from 'lucide-react';
import { clearFailedQuoteCache } from '../mobileMarketFeed';
import { triggerMobileHaptic } from '../mobileNativeBridge';
import { ChartTypeGlyph, MOBILE_CHART_TYPES } from './mobileAppConstants';
import type { MobileAppViewContext } from './mobileAppViewTypes';

export const MobileTopHeaderBar: React.FC<{ ctx: MobileAppViewContext }> = ({ ctx }) => {
  const {
    timeframe,
    chartType,
    setChartType,
    setAppTheme,
    mobileFullscreen,
    isDesktopWeb,
    rightDockOpen,
    setRightDockOpen,
    setIndicatorsModalOpen,
    setCloudModalOpen,
    mobilePrimaryTab,
    hapticsEnabled,
    backfillingHistory,
    hasMoreHistory,
    setFeedError,
    isOnline,
    setIsOnline,
    setOnlineReconnectTick,
    setSymbolPickerOpen,
    timeframeDropdownOpen,
    setTimeframeDropdownOpen,
    sharingChart,
    chartTypeDropdownOpen,
    setChartTypeDropdownOpen,
    setIndicatorsDropdownOpen,
    cloudState,
    controllerRef,
    livePriceSpanRef,
    liveTickDotRef,
    activeSymbol,
    isMarketOpen,
    isLight,
    P,
    loadOlderHistory,
    handleToggleMobileFullscreen,
    displayPrice,
    barDeltaPct,
    isBullBar,
    enabledIndicatorCount,
    handleShareChart,
    renderTimeframeMenuBody,
  } = ctx;
  return (
    <>
      {/* ==================== TOP HEADER BAR (Desktop Pro Toolbar / Mobile Compact Bar) ==================== */}
      {(isDesktopWeb || (!mobileFullscreen && mobilePrimaryTab === 'chart')) && (
      <header
        data-testid={isDesktopWeb ? 'web-desktop-shell' : 'web-mobile-header'}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: isDesktopWeb ? 8 : 6,
          padding: isDesktopWeb ? '0 10px' : '7px 8px',
          paddingTop: isDesktopWeb ? 0 : 'calc(7px + env(safe-area-inset-top, 0px))',
          height: isDesktopWeb ? 44 : 'auto',
          minHeight: 44,
          backgroundColor: P.surface,
          borderBottom: `1px solid ${P.border}`,
          flexWrap: isDesktopWeb ? 'nowrap' : 'wrap',
          zIndex: 30,
        }}
      >
        {/* Brand Logo (Desktop Web) */}
        {isDesktopWeb && (
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 7,
              paddingRight: 8,
              borderRight: `1px solid ${P.border}`,
              flexShrink: 0,
            }}
          >
            <div
              style={{
                width: 24,
                height: 24,
                borderRadius: 6,
                background: 'linear-gradient(135deg, #2962FF 0%, #3B82F6 100%)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#FFFFFF',
                boxShadow: '0 2px 8px rgba(41,98,255,0.35)',
              }}
            >
              <Activity size={14} strokeWidth={2.5} />
            </div>
            <span style={{ fontSize: 13.5, fontWeight: 800, color: P.textStrong, letterSpacing: '-0.02em' }}>
              Insiderview
            </span>
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1px 5px',
                borderRadius: 4,
                backgroundColor: P.accentSoft,
                color: P.accentText,
                letterSpacing: '0.04em',
              }}
            >
              WEB
            </span>
          </div>
        )}

        {/* Symbol Picker Button (Enlarged spacious search bar on Mobile since Chart Type moved to Bottom Strip!) */}
        <button
          type="button"
          data-testid="mobile-symbol-btn"
          onClick={() => setSymbolPickerOpen(true)}
          title="Search Symbol (Ctrl+K)"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: isDesktopWeb ? 'center' : 'flex-start',
            gap: isDesktopWeb ? 6 : 8,
            padding: isDesktopWeb ? '5px 10px' : '7px 12px',
            minHeight: isDesktopWeb ? undefined : 36,
            borderRadius: isDesktopWeb ? 7 : 10,
            border: `1px solid ${P.borderStrong}`,
            backgroundColor: P.surfaceAlt,
            color: P.textStrong,
            fontSize: isDesktopWeb ? 12.5 : 13.5,
            fontWeight: 800,
            cursor: 'pointer',
            flex: isDesktopWeb ? undefined : '1 1 auto',
            minWidth: isDesktopWeb ? undefined : 132,
            maxWidth: isDesktopWeb ? undefined : 240,
            flexShrink: isDesktopWeb ? 0 : 1,
            overflow: 'hidden',
          }}
        >
          <Search size={isDesktopWeb ? 13 : 15} color={P.infoIcon} style={{ flexShrink: 0 }} />
          <span
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              flex: isDesktopWeb ? undefined : 1,
              textAlign: 'left',
            }}
          >
            {activeSymbol.symbol}
          </span>
          {isDesktopWeb && (
            <span style={{ fontSize: 10, color: P.muted, fontWeight: 600 }}>
              {activeSymbol.category}
            </span>
          )}
        </button>

        {/* Timeframe Compact Dropdown (Desktop Web Top Bar — shifted to Bottom Bar on Mobile!) */}
        {isDesktopWeb && (
        <div style={{ position: 'relative', flexShrink: 0 }}>
          <button
            type="button"
            data-testid="mobile-timeframe-btn"
            aria-label="Select Timeframe"
            onClick={() => {
              setTimeframeDropdownOpen((o) => !o);
              setChartTypeDropdownOpen(false);
              setIndicatorsDropdownOpen(false);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '5px 9px',
              borderRadius: 7,
              border: `1px solid ${timeframeDropdownOpen ? P.accent : P.borderStrong}`,
              backgroundColor: timeframeDropdownOpen ? P.accentSoft : P.surfaceAlt,
              color: timeframeDropdownOpen ? P.accentText : P.textStrong,
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            <span>{timeframe}</span>
            <span style={{ fontSize: 9, opacity: 0.75 }}>▾</span>
          </button>

          {timeframeDropdownOpen && (
            <>
              <div
                onClick={() => setTimeframeDropdownOpen(false)}
                style={{ position: 'fixed', inset: 0, zIndex: 54 }}
              />
              <div
                data-testid="mobile-timeframe-menu"
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 6px)',
                  left: 0,
                  zIndex: 55,
                  width: 274,
                  padding: 9,
                  borderRadius: 10,
                  backgroundColor: P.surface,
                  border: `1px solid ${P.borderStrong}`,
                  boxShadow: '0 14px 36px rgba(0,0,0,0.48)',
                }}
              >
                {renderTimeframeMenuBody()}
              </div>
            </>
          )}
        </div>
        )}

        {/* Chart / Candle Type Icon Button + Dropdown (Desktop Web Top Bar — shifted to Bottom Bar on Mobile!) */}
        {isDesktopWeb && (
        <div style={{ position: 'relative', flexShrink: 0 }}>
          <button
            type="button"
            data-testid="mobile-chart-type-btn"
            aria-label="Chart Type"
            title={MOBILE_CHART_TYPES.find((c) => c.id === chartType)?.label || 'Candles'}
            onClick={() => {
              setChartTypeDropdownOpen((o) => !o);
              setTimeframeDropdownOpen(false);
              setIndicatorsDropdownOpen(false);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 3,
              padding: '5px 8px',
              borderRadius: 7,
              border: `1px solid ${chartTypeDropdownOpen ? P.accent : P.borderStrong}`,
              backgroundColor: chartTypeDropdownOpen ? P.accentSoft : P.surfaceAlt,
              color: P.textStrong,
              cursor: 'pointer',
            }}
          >
            <ChartTypeGlyph type={chartType} size={15} color={P.textStrong} />
            <span style={{ fontSize: 9, opacity: 0.75 }}>▾</span>
          </button>

          {chartTypeDropdownOpen && (
            <>
              <div
                onClick={() => setChartTypeDropdownOpen(false)}
                style={{ position: 'fixed', inset: 0, zIndex: 54 }}
              />
              <div
                data-testid="mobile-chart-type-menu"
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 6px)',
                  left: 0,
                  zIndex: 55,
                  minWidth: 168,
                  padding: 6,
                  borderRadius: 10,
                  backgroundColor: P.surface,
                  border: `1px solid ${P.borderStrong}`,
                  boxShadow: '0 14px 36px rgba(0,0,0,0.48)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                }}
              >
                {MOBILE_CHART_TYPES.map((ct) => {
                  const active = chartType === ct.id;
                  return (
                    <button
                      key={ct.id}
                      type="button"
                      data-testid={`mobile-ct-opt-${ct.id}`}
                      onClick={() => {
                        triggerMobileHaptic('light', hapticsEnabled);
                        setChartType(ct.id);
                        setChartTypeDropdownOpen(false);
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 9,
                        padding: '7px 10px',
                        borderRadius: 7,
                        border: 'none',
                        backgroundColor: active ? P.accentSoft : 'transparent',
                        color: active ? P.accentText : P.text,
                        fontSize: 12,
                        fontWeight: active ? 700 : 600,
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      <ChartTypeGlyph type={ct.id} size={15} color={active ? P.accentText : P.text} />
                      <span>{ct.label}</span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
        )}

        {/* Mobile Indicators & Timeframe moved cleanly to Bottom Chart Bar */}

        {/* Desktop Pro Action Controls: Indicators · Load History · Fit View · Theme */}
        {isDesktopWeb && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              paddingLeft: 8,
              borderLeft: `1px solid ${P.border}`,
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              data-testid="web-indicators-btn"
              onClick={() => setIndicatorsModalOpen(true)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 9px',
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: P.text,
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <SlidersHorizontal size={12} color="#38BDF8" />
              <span>Indicators</span>
              {enabledIndicatorCount > 0 && (
                <span
                  style={{
                    fontSize: 10,
                    padding: '0 5px',
                    borderRadius: 999,
                    backgroundColor: P.accentSoft,
                    color: P.accentText,
                    fontWeight: 700,
                  }}
                >
                  {enabledIndicatorCount}
                </span>
              )}
            </button>

            <button
              type="button"
              data-testid="web-load-history-btn"
              disabled={backfillingHistory || !hasMoreHistory}
              onClick={() => void loadOlderHistory()}
              title={
                hasMoreHistory
                  ? 'Load 500 older historical candles (also auto-loads as you scroll left)'
                  : 'All available historical candles loaded'
              }
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 9px',
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: hasMoreHistory ? P.text : P.muted,
                fontSize: 11.5,
                fontWeight: 600,
                cursor: backfillingHistory || !hasMoreHistory ? 'default' : 'pointer',
                opacity: hasMoreHistory ? 1 : 0.6,
              }}
            >
              <History size={12} color={backfillingHistory ? '#FBBF24' : '#38BDF8'} />
              <span>{backfillingHistory ? 'Loading...' : hasMoreHistory ? '+History' : 'Full History'}</span>
            </button>

            <button
              type="button"
              onClick={() => controllerRef.current?.fitContent()}
              title="Reset / Fit Chart View"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 28,
                height: 28,
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: P.muted,
                cursor: 'pointer',
              }}
            >
              <Maximize2 size={13} />
            </button>

            <button
              type="button"
              data-testid="web-share-chart-btn"
              disabled={sharingChart}
              onClick={() => void handleShareChart()}
              title="Share / Download Chart Snapshot with Levels"
              aria-label="Share Chart"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 28,
                height: 28,
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: P.text,
                cursor: sharingChart ? 'wait' : 'pointer',
                opacity: sharingChart ? 0.6 : 1,
              }}
            >
              <Share2 size={13} />
            </button>

            <button
              type="button"
              data-testid="web-theme-toggle-btn"
              onClick={() => setAppTheme((t) => (t === 'light' ? 'dark' : 'light'))}
              title={`Switch to ${isLight ? 'Dark' : 'Light'} Theme`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 28,
                height: 28,
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: isLight ? '#D97706' : '#FBBF24',
                cursor: 'pointer',
              }}
            >
              {isLight ? <Moon size={13} /> : <Sun size={13} />}
            </button>
          </div>
        )}

        {/* Right Side: Live Price + Market Closed Badge + Cloud Sync Badge + Right Dock Toggle */}
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 7, flexShrink: 0 }}>
          {displayPrice !== null && (() => {
            const showLivePriceColor = isOnline && isMarketOpen;
            const headerPriceColor = !showLivePriceColor ? P.muted : isBullBar ? P.green : P.red;
            return (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span
                  ref={liveTickDotRef}
                  data-testid="mobile-header-price-dot"
                  aria-hidden="true"
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 999,
                    backgroundColor: !showLivePriceColor ? '#64748B' : isBullBar ? P.green : P.red,
                    boxShadow: !showLivePriceColor
                      ? 'none'
                      : isBullBar
                        ? '0 0 7px rgba(16,185,129,0.75)'
                        : '0 0 7px rgba(244,63,94,0.75)',
                    transition: 'background-color 120ms ease, box-shadow 120ms ease',
                    flexShrink: 0,
                  }}
                />
                <span
                  ref={livePriceSpanRef}
                  data-testid="mobile-header-price"
                  style={{
                    fontSize: 13,
                    fontWeight: 700,
                    color: headerPriceColor,
                    textShadow: 'none',
                    fontVariantNumeric: 'tabular-nums',
                    transition: 'color 90ms ease',
                  }}
                >
                  {displayPrice.toFixed(activeSymbol.pricePrecision)}
                </span>
                {!isMarketOpen && (
                  <span
                    data-testid="mobile-market-closed-badge"
                    style={{
                      fontSize: 9,
                      fontWeight: 800,
                      letterSpacing: '0.03em',
                      padding: '1.5px 5px',
                      borderRadius: 4,
                      backgroundColor: isLight ? '#E2E8F0' : 'rgba(100, 116, 139, 0.24)',
                      color: isLight ? '#475569' : '#94A3B8',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    CLOSED
                  </span>
                )}
                {isDesktopWeb && barDeltaPct !== null && (
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: headerPriceColor,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {barDeltaPct >= 0 ? '+' : ''}
                    {barDeltaPct.toFixed(2)}%
                  </span>
                )}
              </div>
            );
          })()}

          {isDesktopWeb && (
            <button
              type="button"
              data-testid="mobile-cloud-badge"
              onClick={() => setCloudModalOpen((o) => !o)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 10px',
                borderRadius: 999,
                border: `1px solid ${cloudState.user ? 'rgba(16,185,129,0.5)' : P.borderStrong}`,
                backgroundColor: cloudState.user
                  ? isLight
                    ? '#ECFDF5'
                    : 'rgba(16,185,129,0.14)'
                  : P.surfaceAlt,
                color: cloudState.user ? (isLight ? '#047857' : '#6EE7B7') : P.muted,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Cloud size={12} />
              <span>
                {cloudState.user
                  ? cloudState.user.displayName || 'Synced'
                  : 'Sign In · Sync'}
              </span>
            </button>
          )}

          {!isDesktopWeb && mobilePrimaryTab === 'chart' && (
            <button
              type="button"
              data-testid="mobile-header-share-btn"
              title="Share Chart with Levels"
              aria-label="Share Chart"
              disabled={sharingChart}
              onClick={() => void handleShareChart()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 34,
                height: 34,
                borderRadius: 9,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: P.infoIcon,
                cursor: sharingChart ? 'wait' : 'pointer',
                opacity: sharingChart ? 0.6 : 1,
                flexShrink: 0,
              }}
            >
              <Share2 size={14} />
            </button>
          )}

          {!isDesktopWeb && (
            <button
              type="button"
              data-testid="mobile-header-fullscreen-btn"
              title="Landscape Fullscreen Chart"
              aria-label="Landscape Fullscreen Chart"
              onClick={handleToggleMobileFullscreen}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 34,
                height: 34,
                borderRadius: 9,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: P.text,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <Maximize2 size={14} />
            </button>
          )}

          {isDesktopWeb && (
            <button
              type="button"
              data-testid="web-toggle-dock-btn"
              onClick={() => setRightDockOpen((o) => !o)}
              title={rightDockOpen ? 'Collapse Right Watchlist Dock' : 'Expand Right Watchlist Dock'}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 28,
                height: 28,
                borderRadius: 7,
                border: `1px solid ${rightDockOpen ? P.accent : P.borderStrong}`,
                backgroundColor: rightDockOpen ? P.accentSoft : P.surfaceAlt,
                color: rightDockOpen ? P.accentText : P.muted,
                cursor: 'pointer',
              }}
            >
              <PanelRight size={14} />
            </button>
          )}
        </div>
      </header>
      )}

      {/* Offline / No Internet Connection Banner */}
      {!isOnline && (
        <div
          data-testid="mobile-offline-banner"
          role="status"
          aria-live="assertive"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 7,
            padding: '6px 12px',
            backgroundColor: 'rgba(239, 68, 68, 0.16)',
            borderBottom: '1px solid rgba(239, 68, 68, 0.42)',
            color: isLight ? '#B91C1C' : '#FCA5A5',
            fontSize: 11.5,
            fontWeight: 700,
            letterSpacing: '0.01em',
            flexShrink: 0,
            zIndex: 35,
          }}
        >
          <WifiOff size={13} aria-hidden="true" />
          <span>No internet connection · Showing cached data</span>
          <button
            type="button"
            data-testid="mobile-offline-retry-btn"
            onClick={() => {
              clearFailedQuoteCache();
              if (typeof navigator === 'undefined' || navigator.onLine !== false) {
                setIsOnline(true);
                setFeedError(null);
              }
              setOnlineReconnectTick((t) => t + 1);
            }}
            style={{
              marginLeft: 4,
              padding: '2px 8px',
              borderRadius: 6,
              border: '1px solid rgba(239, 68, 68, 0.5)',
              backgroundColor: 'rgba(239, 68, 68, 0.16)',
              color: isLight ? '#991B1B' : '#FECACA',
              fontSize: 10.5,
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            Retry
          </button>
        </div>
      )}
    </>
  );
};
