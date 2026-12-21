import React from 'react';
import {
  Bell,
  Eye,
  EyeOff,
  Layers,
  Trash2,
  TrendingUp,
  Undo2,
  X,
} from 'lucide-react';
import {
  PAPER_ACCOUNT_IDS,
  PAPER_ACCOUNT_META,
  formatPaperCurrency,
  resolvePaperAccountIdForInstrument,
} from '../../services/trading/DualPaperAccounts';
import { evaluateMobilePositionLive } from '../../services/trading/MobilePaperBrokerEngine';
import { DRAWING_RAIL_ITEMS } from './mobileAppConstants';
import type { MobileAppViewContext } from './mobileAppViewTypes';

export const MobileDesktopLeftDrawingRail: React.FC<{ ctx: MobileAppViewContext }> = ({ ctx }) => {
  const {
    drawingsHidden,
    setDrawingsHidden,
    isDesktopWeb,
    activeTool,
    setActiveTool,
    P,
    handleDeleteDrawing,
    handleClearSymbolDrawings,
    symbolDrawings,
  } = ctx;
  return (
    <>
        {/* 1. LEFT VERTICAL DRAWING TOOLS RAIL (Desktop Web >= 960px) */}
        {isDesktopWeb && (
          <aside
            data-testid="web-left-drawing-rail"
            style={{
              width: 44,
              flexShrink: 0,
              backgroundColor: P.surface,
              borderRight: `1px solid ${P.border}`,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              padding: '8px 0',
              gap: 4,
              zIndex: 25,
            }}
          >
            {DRAWING_RAIL_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeTool === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={item.label}
                  onClick={() => setActiveTool(item.id)}
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 7,
                    border: `1px solid ${isActive ? P.accent : 'transparent'}`,
                    backgroundColor: isActive ? P.accentSoft : 'transparent',
                    color: isActive ? P.accentText : P.muted,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <Icon size={15} />
                </button>
              );
            })}

            <div style={{ width: 22, height: 1, backgroundColor: P.border, margin: '4px 0' }} />

            <button
              type="button"
              title={drawingsHidden ? 'Show All Drawings' : 'Hide All Drawings'}
              onClick={() => setDrawingsHidden((h) => !h)}
              style={{
                width: 32,
                height: 32,
                borderRadius: 7,
                border: 'none',
                backgroundColor: drawingsHidden ? P.accentSoft : 'transparent',
                color: drawingsHidden ? P.accentText : P.muted,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              {drawingsHidden ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>

            <button
              type="button"
              title="Undo Last Drawing"
              onClick={() => {
                const last = symbolDrawings[symbolDrawings.length - 1];
                if (last) handleDeleteDrawing(last.id);
              }}
              style={{
                width: 32,
                height: 32,
                borderRadius: 7,
                border: 'none',
                backgroundColor: 'transparent',
                color: P.muted,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <Undo2 size={15} />
            </button>

            <button
              type="button"
              title="Clear Drawings on Symbol"
              onClick={handleClearSymbolDrawings}
              style={{
                width: 32,
                height: 32,
                borderRadius: 7,
                border: 'none',
                backgroundColor: 'transparent',
                color: '#F87171',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <Trash2 size={15} />
            </button>
          </aside>
        )}
    </>
  );
};

export const MobileDesktopPaperDrawer: React.FC<{ ctx: MobileAppViewContext }> = ({ ctx }) => {
  const {
    isDesktopWeb,
    watchlistQuotes,
    paperDrawerOpen,
    setPaperDrawerOpen,
    paperWallets,
    activePaperAccountId,
    setActivePaperAccountId,
    paperEquity,
    paperPositions,
    paperEvalNowMs,
    paperQtyInput,
    setPaperQtyInput,
    activeSymbol,
    P,
    handlePlacePaperTrade,
    handleClosePaperPosition,
    latestBar,
    liveQuotePrice,
    openUnrealizedPnl,
  } = ctx;
  return (
    <>
          {/* Optional Simulated Paper Trading Bottom Drawer (Desktop Web) */}
          {isDesktopWeb && paperDrawerOpen && (
            <section
              data-testid="web-paper-trading-drawer"
              style={{
                height: 175,
                flexShrink: 0,
                backgroundColor: P.surface,
                borderTop: `1px solid ${P.borderStrong}`,
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '6px 12px',
                  borderBottom: `1px solid ${P.border}`,
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12 }}>
                  <div style={{ display: 'inline-flex', gap: 4 }}>
                    {PAPER_ACCOUNT_IDS.map((accId) => {
                      const meta = PAPER_ACCOUNT_META[accId];
                      const isSel = activePaperAccountId === accId;
                      return (
                        <button
                          key={accId}
                          type="button"
                          onClick={() => setActivePaperAccountId(accId)}
                          style={{
                            padding: '3px 7px',
                            borderRadius: 5,
                            border: `1px solid ${isSel ? meta.accent : P.borderStrong}`,
                            backgroundColor: isSel ? meta.accentSoft : P.surfaceAlt,
                            color: isSel ? meta.accent : P.muted,
                            fontSize: 10.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          {meta.shortLabel}
                        </button>
                      );
                    })}
                  </div>
                  <strong style={{ color: P.textStrong }}>{activeSymbol.symbol}</strong>
                  <span style={{ color: P.muted }}>
                    Equity:{' '}
                    <b style={{ color: P.textStrong }}>
                      {formatPaperCurrency(
                        paperEquity + openUnrealizedPnl,
                        paperWallets[activePaperAccountId].currency,
                      )}
                    </b>
                  </span>
                  <span style={{ color: openUnrealizedPnl >= 0 ? P.green : P.red, fontWeight: 600 }}>
                    Open P&amp;L:{' '}
                    {formatPaperCurrency(openUnrealizedPnl, paperWallets[activePaperAccountId].currency, true)}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input
                    type="number"
                    step="any"
                    min="0.001"
                    value={paperQtyInput}
                    onChange={(e) => setPaperQtyInput(e.target.value)}
                    aria-label="Order Quantity"
                    style={{
                      width: 72,
                      backgroundColor: P.inputBg,
                      border: `1px solid ${P.borderStrong}`,
                      borderRadius: 6,
                      padding: '4px 7px',
                      color: P.text,
                      fontSize: 11.5,
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => handlePlacePaperTrade('LONG')}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 6,
                      border: 'none',
                      backgroundColor: '#089981',
                      color: '#FFFFFF',
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Buy / Long
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePlacePaperTrade('SHORT')}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 6,
                      border: 'none',
                      backgroundColor: '#F23645',
                      color: '#FFFFFF',
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Sell / Short
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaperDrawerOpen(false)}
                    style={{ background: 'transparent', border: 'none', color: P.muted, cursor: 'pointer' }}
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
              <div style={{ flex: 1, overflowY: 'auto', padding: '6px 12px' }}>
                {(() => {
                  const activeDrawerPositions = paperPositions.filter(
                    (p) =>
                      (p.accountId ??
                        resolvePaperAccountIdForInstrument({
                          instrumentId: p.instrumentId,
                          symbol: p.symbol,
                          currency: p.currency,
                        })) === activePaperAccountId,
                  );
                  if (activeDrawerPositions.length === 0) {
                    return (
                      <div style={{ fontSize: 11.5, color: P.muted, padding: '20px 0', textAlign: 'center' }}>
                        No open paper positions in {paperWallets[activePaperAccountId].label}. Place a simulated Buy or Sell order above.
                      </div>
                    );
                  }
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      {activeDrawerPositions.map((pos) => {
                        const evalRes = evaluateMobilePositionLive(pos, {
                          activeSymbolId: activeSymbol.id,
                          activeLivePrice: liveQuotePrice ?? latestBar?.close,
                          quotes: watchlistQuotes,
                          nowMs: paperEvalNowMs,
                        });
                        const dec = pos.pricePrecision ?? 2;
                        const posCurr = evalRes.accountCurrency;
                        const opt = evalRes.optionAnalytics;
                        return (
                          <div
                            key={pos.id}
                            style={{
                              display: 'grid',
                              gridTemplateColumns: '150px 58px 90px 92px 92px 1fr auto',
                              alignItems: 'center',
                              gap: 8,
                              padding: '5px 8px',
                              borderRadius: 6,
                              backgroundColor: P.inputBg,
                              border: `1px solid ${P.border}`,
                              fontSize: 11.5,
                            }}
                          >
                            <strong style={{ color: P.textStrong, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {pos.symbol}
                            </strong>
                            <span style={{ color: pos.side === 'LONG' ? P.green : P.red, fontWeight: 700 }}>
                              {pos.side}
                            </span>
                            <span>{pos.lots ? `${pos.lots}L (${pos.qty})` : `Qty ${pos.qty}`}</span>
                            <span>Entry {pos.entryPrice.toFixed(dec)}</span>
                            <span>Mark {evalRes.markPrice.toFixed(dec)}</span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <span style={{ color: evalRes.netPnl >= 0 ? P.green : P.red, fontWeight: 700 }}>
                                {formatPaperCurrency(evalRes.netPnl, posCurr, true)}
                              </span>
                              <span style={{ fontSize: 10, color: P.muted }}>
                                Fees {formatPaperCurrency(evalRes.totalFees, posCurr)}
                              </span>
                              {opt && (
                                <span
                                  style={{
                                    fontSize: 10,
                                    color: opt.thetaDecayPnl >= 0 ? P.green : '#F59E0B',
                                    fontWeight: 600,
                                  }}
                                >
                                  Θ {formatPaperCurrency(opt.positionThetaPerDay, posCurr, true)}/d · Decay {formatPaperCurrency(opt.thetaDecayPnl, posCurr, true)}
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => handleClosePaperPosition(pos)}
                              style={{
                                padding: '3px 8px',
                                borderRadius: 5,
                                border: `1px solid ${P.borderStrong}`,
                                backgroundColor: P.surfaceAlt,
                                color: P.text,
                                fontSize: 11,
                                cursor: 'pointer',
                              }}
                            >
                              Close
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>
            </section>
          )}
    </>
  );
};

export const MobileDesktopRightDock: React.FC<{ ctx: MobileAppViewContext }> = ({ ctx }) => {
  const {
    setSelectedInstrumentId,
    alerts,
    isDesktopWeb,
    rightDockOpen,
    rightDockTab,
    setRightDockTab,
    watchlistCategory,
    setWatchlistCategory,
    watchlistQuery,
    setWatchlistQuery,
    watchlistQuotes,
    activeSymbol,
    P,
    dockWatchlistSymbols,
    renderObjectTreeBody,
    renderAlertsBody,
  } = ctx;
  return (
    <>
        {/* 3. RIGHT COLLAPSIBLE PRO DOCK (Watchlist · Alerts · Objects — Desktop Web >= 960px) */}
        {isDesktopWeb && rightDockOpen && (
          <aside
            data-testid="web-right-dock"
            style={{
              width: 284,
              flexShrink: 0,
              backgroundColor: P.surface,
              borderLeft: `1px solid ${P.border}`,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              zIndex: 24,
            }}
          >
            {/* Dock Tabs */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 1fr)',
                borderBottom: `1px solid ${P.border}`,
              }}
            >
              {(
                [
                  { id: 'watchlist', label: 'Watchlist', icon: TrendingUp },
                  { id: 'alerts', label: `Alerts (${alerts.length})`, icon: Bell },
                  { id: 'objects', label: 'Objects', icon: Layers },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = rightDockTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setRightDockTab(tab.id)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 4,
                      padding: '9px 4px',
                      border: 'none',
                      borderBottom: `2px solid ${active ? P.accent : 'transparent'}`,
                      backgroundColor: 'transparent',
                      color: active ? P.accentText : P.muted,
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    <Icon size={12} />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>

            {/* TAB 1: WATCHLIST */}
            {rightDockTab === 'watchlist' && (
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                <div style={{ padding: 8, display: 'flex', flexDirection: 'column', gap: 6, borderBottom: `1px solid ${P.border}` }}>
                  <input
                    type="text"
                    value={watchlistQuery}
                    onChange={(e) => setWatchlistQuery(e.target.value)}
                    placeholder="Filter Crypto, Forex, Gold..."
                    style={{
                      backgroundColor: P.inputBg,
                      border: `1px solid ${P.borderStrong}`,
                      borderRadius: 6,
                      padding: '6px 8px',
                      color: P.text,
                      fontSize: 11.5,
                    }}
                  />
                  <div style={{ display: 'flex', gap: 4 }}>
                    {(['ALL', 'CRYPTO', 'FOREX', 'METALS'] as const).map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setWatchlistCategory(cat)}
                        style={{
                          flex: 1,
                          padding: '4px 0',
                          borderRadius: 5,
                          border: `1px solid ${watchlistCategory === cat ? P.accent : P.border}`,
                          backgroundColor: watchlistCategory === cat ? P.accentSoft : 'transparent',
                          color: watchlistCategory === cat ? P.accentText : P.muted,
                          fontSize: 10,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {cat}
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ flex: 1, overflowY: 'auto', padding: '4px 6px', display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {dockWatchlistSymbols.map((s) => {
                    const isSelected = s.id === activeSymbol.id;
                    const q = watchlistQuotes[s.id];
                    const pct = q?.changePct ?? null;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setSelectedInstrumentId(s.id)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          padding: '7px 8px',
                          borderRadius: 7,
                          border: `1px solid ${isSelected ? P.accent : 'transparent'}`,
                          backgroundColor: isSelected ? P.accentSoft : 'transparent',
                          color: P.text,
                          textAlign: 'left',
                          cursor: 'pointer',
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 12, fontWeight: 700, color: P.textStrong, display: 'flex', alignItems: 'center', gap: 5 }}>
                            <span>{s.symbol}</span>
                            {s.productType === 'FUTURES' && (
                              <span style={{ fontSize: 9, padding: '1px 4px', borderRadius: 3, backgroundColor: P.surfaceAlt, color: '#F59E0B' }}>
                                PERP
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 10, color: P.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {s.displayName}
                          </div>
                        </div>
                        <div style={{ textAlign: 'right', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
                          <div style={{ fontSize: 11.5, fontWeight: 700, color: P.textStrong }}>
                            {q ? q.price.toFixed(s.pricePrecision) : '—'}
                          </div>
                          <div
                            style={{
                              fontSize: 10,
                              fontWeight: 600,
                              color: pct === null ? P.muted : pct >= 0 ? P.green : P.red,
                            }}
                          >
                            {pct !== null ? `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%` : s.category}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* TAB 2: ALERTS */}
            {rightDockTab === 'alerts' && (
              <div style={{ flex: 1, overflowY: 'auto', padding: 10 }}>
                {renderAlertsBody()}
              </div>
            )}

            {/* TAB 3: OBJECTS (Drawings + Active Indicators Object Tree) */}
            {rightDockTab === 'objects' && (
              <div style={{ flex: 1, overflowY: 'auto', padding: 10 }}>
                {renderObjectTreeBody()}
              </div>
            )}
          </aside>
        )}
    </>
  );
};
