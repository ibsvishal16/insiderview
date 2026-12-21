import React from 'react';
import {
  Eye,
  EyeOff,
  ListTree,
  Minimize2,
  Pencil,
  Search,
  Share2,
  SlidersHorizontal,
  Trash2,
  Undo2,
} from 'lucide-react';
import { triggerMobileHaptic } from '../mobileNativeBridge';
import { DRAWING_RAIL_ITEMS } from './mobileAppConstants';
import type { MobileAppViewContext } from './mobileAppViewTypes';

export const MobileFullscreenLandscapeHud: React.FC<{ ctx: MobileAppViewContext }> = ({ ctx }) => {
  const {
    timeframe,
    setTimeframe,
    customTimeframes,
    drawingsHidden,
    setDrawingsHidden,
    mobileFullscreen,
    isDesktopWeb,
    hapticsEnabled,
    activeSheet,
    setActiveSheet,
    setSymbolPickerOpen,
    sharingChart,
    indicatorsDropdownOpen,
    setIndicatorsDropdownOpen,
    activeTool,
    setActiveTool,
    activeSymbol,
    isLight,
    P,
    handleDeleteDrawing,
    handleClearSymbolDrawings,
    handleToggleMobileFullscreen,
    symbolDrawings,
    enabledIndicatorCount,
    handleShareChart,
  } = ctx;
  return (
    <>
            {/* Mobile Landscape Fullscreen HUD: Symbol Search Box + Timeframes + Draw/Objects/Indicators + Exit + Left Vertical Drawing Rail */}
            {!isDesktopWeb && mobileFullscreen && (
              <>
                <div
                  style={{
                    position: 'absolute',
                    top: 'calc(8px + env(safe-area-inset-top, 0px))',
                    left: 'calc(8px + env(safe-area-inset-left, 0px))',
                    right: 'calc(10px + env(safe-area-inset-right, 0px))',
                    zIndex: 31,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    pointerEvents: 'none',
                  }}
                >
                  {/* Fullscreen Symbol Search Box */}
                  <button
                    type="button"
                    data-testid="mobile-fullscreen-symbol-btn"
                    title="Search Symbol"
                    aria-label="Search Symbol in Fullscreen"
                    onPointerDown={(e) => e.stopPropagation()}
                    onTouchStart={(e) => e.stopPropagation()}
                    onClick={() => {
                      triggerMobileHaptic('light', hapticsEnabled);
                      setSymbolPickerOpen(true);
                    }}
                    style={{
                      pointerEvents: 'auto',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                      minWidth: 118,
                      maxWidth: 196,
                      minHeight: 34,
                      padding: '5px 10px',
                      borderRadius: 9,
                      backgroundColor: P.surface,
                      border: `1px solid ${P.borderStrong}`,
                      color: P.textStrong,
                      fontSize: 12.5,
                      fontWeight: 800,
                      cursor: 'pointer',
                      boxShadow: isLight ? '0 4px 12px rgba(15,23,42,0.12)' : '0 4px 14px rgba(0,0,0,0.42)',
                      flexShrink: 0,
                      overflow: 'hidden',
                    }}
                  >
                    <Search size={13} color={P.infoIcon} style={{ flexShrink: 0 }} />
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {activeSymbol.symbol}
                    </span>
                    <span
                      style={{
                        fontSize: 9.5,
                        fontWeight: 600,
                        color: P.muted,
                        whiteSpace: 'nowrap',
                        marginLeft: 'auto',
                      }}
                    >
                      Search
                    </span>
                  </button>

                  {/* Fullscreen Right Floating Controls: Timeframes + Draw + Objects + Indicators + Exit */}
                  <div
                    data-testid="mobile-fullscreen-controls"
                    onPointerDown={(e) => e.stopPropagation()}
                    onTouchStart={(e) => e.stopPropagation()}
                    style={{
                      pointerEvents: 'auto',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '3px 6px',
                      borderRadius: 9,
                      backgroundColor: P.surface,
                      border: `1px solid ${P.borderStrong}`,
                      boxShadow: isLight ? '0 4px 12px rgba(15,23,42,0.12)' : '0 4px 14px rgba(0,0,0,0.42)',
                      maxWidth: 'calc(100% - 128px)',
                      overflowX: 'auto',
                      scrollbarWidth: 'none',
                    }}
                  >
                    {(['1m', '5m', '15m', '1h', '4h', '8h', '12h', '1D', '12M', ...customTimeframes] as const)
                      .filter((tf, idx, arr) => arr.indexOf(tf) === idx)
                      .map((tf) => (
                      <button
                        key={tf}
                        type="button"
                        onClick={() => setTimeframe(tf)}
                        style={{
                          padding: '4px 7px',
                          borderRadius: 6,
                          border: 'none',
                          backgroundColor: timeframe === tf ? P.accent : 'transparent',
                          color: timeframe === tf ? '#FFFFFF' : P.text,
                          fontSize: 11,
                          fontWeight: 700,
                          cursor: 'pointer',
                          flexShrink: 0,
                        }}
                      >
                        {tf}
                      </button>
                    ))}
                    <div style={{ width: 1, height: 16, backgroundColor: P.borderStrong, margin: '0 2px', flexShrink: 0 }} />
                    <button
                      type="button"
                      data-testid="mobile-fullscreen-draw-btn"
                      aria-label="Drawing Tools"
                      onClick={() => {
                        triggerMobileHaptic('light', hapticsEnabled);
                        setIndicatorsDropdownOpen(false);
                        setActiveSheet((prev) => (prev === 'draw' ? 'none' : 'draw'));
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '4px 8px',
                        borderRadius: 6,
                        border: `1px solid ${activeSheet === 'draw' ? P.accent : 'transparent'}`,
                        backgroundColor: activeSheet === 'draw' ? P.accentSoft : 'transparent',
                        color: activeSheet === 'draw' ? P.accentText : P.text,
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      <Pencil size={12} />
                      <span>Draw</span>
                    </button>
                    <button
                      type="button"
                      data-testid="mobile-fullscreen-objects-btn"
                      aria-label="Object Tree"
                      onClick={() => {
                        triggerMobileHaptic('light', hapticsEnabled);
                        setIndicatorsDropdownOpen(false);
                        setActiveSheet((prev) => (prev === 'objects' ? 'none' : 'objects'));
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '4px 8px',
                        borderRadius: 6,
                        border: `1px solid ${activeSheet === 'objects' ? P.accent : 'transparent'}`,
                        backgroundColor: activeSheet === 'objects' ? P.accentSoft : 'transparent',
                        color: activeSheet === 'objects' ? P.accentText : P.text,
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      <ListTree size={12} />
                      <span>Obj{symbolDrawings.length > 0 ? ` (${symbolDrawings.length})` : ''}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="mobile-fullscreen-indicators-btn"
                      aria-label="Indicators"
                      onClick={() => {
                        triggerMobileHaptic('light', hapticsEnabled);
                        setActiveSheet('none');
                        setIndicatorsDropdownOpen((o) => !o);
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '4px 7px',
                        borderRadius: 6,
                        border: `1px solid ${indicatorsDropdownOpen ? P.accent : 'transparent'}`,
                        backgroundColor: indicatorsDropdownOpen ? P.accentSoft : 'transparent',
                        color: indicatorsDropdownOpen ? P.accentText : P.infoIcon,
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      <SlidersHorizontal size={12} />
                      <span>{enabledIndicatorCount > 0 ? enabledIndicatorCount : 'Ind'}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="mobile-fullscreen-share-btn"
                      title="Share Chart with Levels"
                      aria-label="Share Chart"
                      disabled={sharingChart}
                      onClick={() => void handleShareChart()}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '4px 8px',
                        borderRadius: 6,
                        border: `1px solid ${P.borderStrong}`,
                        backgroundColor: P.surfaceAlt,
                        color: P.infoIcon,
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: sharingChart ? 'wait' : 'pointer',
                        opacity: sharingChart ? 0.6 : 1,
                        flexShrink: 0,
                      }}
                    >
                      <Share2 size={12} />
                      Share
                    </button>
                    <button
                      type="button"
                      data-testid="mobile-exit-fullscreen-btn"
                      onClick={handleToggleMobileFullscreen}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '4px 8px',
                        borderRadius: 6,
                        border: `1px solid ${P.borderStrong}`,
                        backgroundColor: P.surfaceAlt,
                        color: P.textStrong,
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      <Minimize2 size={12} />
                      Exit
                    </button>
                  </div>
                </div>

                {/* Fullscreen Left Vertical Drawing Tools Rail */}
                <aside
                  data-testid="mobile-fullscreen-drawing-rail"
                  aria-label="Fullscreen Drawing Tools"
                  onPointerDown={(e) => e.stopPropagation()}
                  onTouchStart={(e) => e.stopPropagation()}
                  style={{
                    position: 'absolute',
                    top: 'calc(50px + env(safe-area-inset-top, 0px))',
                    bottom: 'calc(18px + env(safe-area-inset-bottom, 0px))',
                    left: 'calc(8px + env(safe-area-inset-left, 0px))',
                    width: 40,
                    maxHeight: 'calc(100dvh - 76px)',
                    overflowY: 'auto',
                    scrollbarWidth: 'none',
                    zIndex: 31,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 4,
                    padding: '5px 3px',
                    borderRadius: 10,
                    backgroundColor: P.surface,
                    border: `1px solid ${P.borderStrong}`,
                    boxShadow: isLight ? '0 4px 12px rgba(15,23,42,0.12)' : '0 6px 18px rgba(0,0,0,0.44)',
                  }}
                >
                  {DRAWING_RAIL_ITEMS.map((item) => {
                    const ToolIcon = item.icon;
                    const isActive = activeTool === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`mobile-fs-tool-${item.id}`}
                        aria-label={item.label}
                        title={item.label}
                        onClick={() => {
                          triggerMobileHaptic('light', hapticsEnabled);
                          setActiveTool(item.id);
                        }}
                        style={{
                          width: 32,
                          height: 32,
                          flexShrink: 0,
                          borderRadius: 7,
                          border: `1px solid ${isActive ? P.accent : 'transparent'}`,
                          backgroundColor: isActive ? P.accentSoft : 'transparent',
                          color: isActive ? P.accentText : P.muted,
                          display: 'grid',
                          placeItems: 'center',
                          cursor: 'pointer',
                        }}
                      >
                        <ToolIcon size={15} />
                      </button>
                    );
                  })}

                  <div style={{ width: 22, height: 1, backgroundColor: P.border, margin: '2px 0', flexShrink: 0 }} />

                  <button
                    type="button"
                    data-testid="mobile-fs-toggle-drawings-btn"
                    title={drawingsHidden ? 'Show All Drawings' : 'Hide All Drawings'}
                    aria-label={drawingsHidden ? 'Show All Drawings' : 'Hide All Drawings'}
                    onClick={() => {
                      triggerMobileHaptic('light', hapticsEnabled);
                      setDrawingsHidden((h) => !h);
                    }}
                    style={{
                      width: 32,
                      height: 32,
                      flexShrink: 0,
                      borderRadius: 7,
                      border: 'none',
                      backgroundColor: drawingsHidden ? P.accentSoft : 'transparent',
                      color: drawingsHidden ? P.accentText : P.muted,
                      display: 'grid',
                      placeItems: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    {drawingsHidden ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>

                  <button
                    type="button"
                    data-testid="mobile-fs-undo-btn"
                    title="Undo Last Drawing"
                    aria-label="Undo Last Drawing"
                    onClick={() => {
                      triggerMobileHaptic('light', hapticsEnabled);
                      const last = symbolDrawings[symbolDrawings.length - 1];
                      if (last) handleDeleteDrawing(last.id);
                    }}
                    style={{
                      width: 32,
                      height: 32,
                      flexShrink: 0,
                      borderRadius: 7,
                      border: 'none',
                      backgroundColor: 'transparent',
                      color: P.muted,
                      display: 'grid',
                      placeItems: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <Undo2 size={15} />
                  </button>

                  <button
                    type="button"
                    data-testid="mobile-fs-clear-drawings-btn"
                    title="Clear Drawings on Symbol"
                    aria-label="Clear Drawings on Symbol"
                    onClick={() => {
                      triggerMobileHaptic('medium', hapticsEnabled);
                      handleClearSymbolDrawings();
                    }}
                    style={{
                      width: 32,
                      height: 32,
                      flexShrink: 0,
                      borderRadius: 7,
                      border: 'none',
                      backgroundColor: 'transparent',
                      color: P.dangerText,
                      display: 'grid',
                      placeItems: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                </aside>
              </>
            )}

    </>
  );
};
