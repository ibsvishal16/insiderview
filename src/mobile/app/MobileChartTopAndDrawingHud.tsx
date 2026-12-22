import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Bell,
  Check,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  GripVertical,
  LayoutGrid,
  Lock,
  Minus,
  Pencil,
  Plus,
  Save,
  Settings,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { isSameInstrumentId } from '../../services/cloudSyncClient';
import {
  computeDefaultOrderPlan,
  formatMobileOrderLotSummary,
  formatMobileOrderQtyDisplay,
  stepMobileOrderQty,
} from '../MobileOrderLinesOverlay';
import { triggerMobileHaptic } from '../mobileNativeBridge';
import { DRAWING_RAIL_ITEMS } from './mobileAppConstants';
import type { MobileAppViewContext } from './mobileAppViewTypes';

export const MobileChartTopAndDrawingHud: React.FC<{ ctx: MobileAppViewContext }> = ({ ctx }) => {
  const {
    indicators,
    mobileFullscreen,
    isDesktopWeb,
    liveActiveQuote,
    draftOrderPlan,
    setDraftOrderPlan,
    mobileOrderQty,
    setMobileOrderQty,
    mobileOrderQtyText,
    setMobileOrderQtyText,
    chartDepthSheetOpen,
    setChartDepthSheetOpen,
    quickTradeCollapsed,
    setQuickTradeCollapsed,
    drawingBarPos,
    drawingBarRef,
    drawingBarDragRef,
    hapticsEnabled,
    candles,
    loadingCandles,
    backfillingHistory,
    feedError,
    isOnline,
    activeTool,
    setActiveTool,
    setSelectedDrawingId,
    setDrawingSettingsOpen,
    setDrawingAlertModalOpen,
    activeCoinDcxSpecLoading,
    setCoinDcxLeveragePickerOpen,
    coinDcxExecutionMode,
    setCoinDcxExecutionMode,
    activeSymbol,
    activeOrderSizing,
    isLight,
    P,
    showToast,
    handleUpdateDrawing,
    handleDeleteDrawing,
    drawingTemplates,
    handleSaveDrawingTemplate,
    handleDeleteDrawingTemplate,
    handleApplyDefaultDrawingTemplate,
    startDrawingBarDrag,
    applyDrawingBarDragMove,
    handleDeleteIndicator,
    handleToggleIndicatorVisible,
    handlePlacePaperTrade,
    activeCoinDcxLiveMarket,
    isCoinDcxLiveActiveOnChart,
    isActiveCoinDcxFuturesChart,
    activeCoinDcxScriptPref,
    activeCoinDcxMaxLeverage,
    requestCoinDcxLiveOrderConfirmation,
    handleConfirmDraftOrderPlan,
    displayPrice,
    selectedDrawing,
    selectedDrawingAlert,
  } = ctx;
  const [widthDropdownOpen, setWidthDropdownOpen] = useState(false);
  const [templateDropdownOpen, setTemplateDropdownOpen] = useState(false);
  const [saveTplMode, setSaveTplMode] = useState(false);
  const [newTplName, setNewTplName] = useState('');
  const tplInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setWidthDropdownOpen(false);
    setTemplateDropdownOpen(false);
    setSaveTplMode(false);
    setNewTplName('');
  }, [selectedDrawing?.id]);

  useEffect(() => {
    if (saveTplMode) {
      tplInputRef.current?.focus();
    }
  }, [saveTplMode]);

  const openWidthDropdownBelow = Boolean(drawingBarPos && drawingBarPos.y < 165);
  const selectedToolTemplates = selectedDrawing
    ? drawingTemplates.filter((t) => t.tool === selectedDrawing.tool)
    : [];

  return (
    <>
            {/* Clean Chart Top-Left: FIXED Quick Buy/Sell + Symbol Lot Size + MT5 Order Line Bar + Active Indicator Chips */}
            {((!isDesktopWeb && !mobileFullscreen && displayPrice !== null) ||
              (activeTool !== 'cursor' && activeTool !== 'crosshair') ||
              indicators.length > 0) && (
              <div
                style={{
                  position: 'absolute',
                  top: !isDesktopWeb && mobileFullscreen ? 50 : 8,
                  left: !isDesktopWeb && mobileFullscreen ? 56 : 10,
                  zIndex: 23,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  gap: 5,
                  maxWidth: !isDesktopWeb && mobileFullscreen ? 'calc(100% - 70px)' : 'calc(100% - 76px)',
                  pointerEvents: 'none',
                }}
              >
                {/* Collapsible Mobile Top Sell | Lot Stepper | Buy | Limit (MT5 Chart Lines) Bar — Hide & Show Right on Chart */}
                {!isDesktopWeb && !mobileFullscreen && displayPrice !== null && (
                  quickTradeCollapsed ? (
                    <button
                      type="button"
                      data-testid="mobile-quick-trade-expand-btn"
                      aria-label="Show Buy/Sell Trade Bar"
                      title="Show Buy/Sell Trade Bar"
                      onPointerDown={(e) => e.stopPropagation()}
                      onTouchStart={(e) => e.stopPropagation()}
                      onClick={() => {
                        triggerMobileHaptic('light', hapticsEnabled);
                        setQuickTradeCollapsed(false);
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        minHeight: 34,
                        padding: '6px 10px',
                        borderRadius: 999,
                        backgroundColor: P.surface,
                        border: `1px solid ${P.borderStrong}`,
                        color: P.textStrong,
                        fontSize: 10.5,
                        fontWeight: 800,
                        letterSpacing: '0.02em',
                        cursor: 'pointer',
                        pointerEvents: 'auto',
                        boxShadow: '0 4px 12px rgba(0,0,0,0.34)',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                        <span style={{ width: 6, height: 6, borderRadius: 99, backgroundColor: '#F23645' }} />
                        <span style={{ width: 6, height: 6, borderRadius: 99, backgroundColor: '#2962FF' }} />
                      </span>
                      <span>B/S</span>
                      <ChevronRight size={13} color={P.muted} />
                    </button>
                  ) : (
                  <div
                    data-testid="mobile-quick-trade-bar"
                    onPointerDown={(e) => e.stopPropagation()}
                    onTouchStart={(e) => e.stopPropagation()}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: 4,
                      borderRadius: 10,
                      backgroundColor: P.surface,
                      border: `1px solid ${isCoinDcxLiveActiveOnChart ? '#F59E0B' : P.borderStrong}`,
                      pointerEvents: 'auto',
                      boxShadow: isLight ? '0 4px 14px rgba(15,23,42,0.14)' : '0 4px 14px rgba(0,0,0,0.34)',
                      maxWidth: 'calc(100vw - 16px)',
                      overflowX: 'auto',
                      scrollbarWidth: 'none',
                    }}
                  >
                    {activeCoinDcxLiveMarket && (
                      <button
                        type="button"
                        data-testid="mobile-coindcx-exec-mode-btn"
                        aria-label="Toggle Paper or Live CoinDCX Trading"
                        onClick={() => {
                          triggerMobileHaptic('medium', hapticsEnabled);
                          const next = coinDcxExecutionMode === 'LIVE' ? 'PAPER' : 'LIVE';
                          setCoinDcxExecutionMode(next);
                          showToast(
                            next === 'LIVE'
                              ? 'CoinDCX LIVE REAL MONEY mode active (confirmation required per order).'
                              : 'Switched back to Paper Trading mode.',
                            2_800,
                          );
                        }}
                        style={{
                          display: 'inline-flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          justifyContent: 'center',
                          minHeight: 36,
                          padding: '4px 7px',
                          borderRadius: 7,
                          border: `1px solid ${isCoinDcxLiveActiveOnChart ? '#F59E0B' : P.borderStrong}`,
                          backgroundColor: isCoinDcxLiveActiveOnChart ? 'rgba(245,158,11,0.2)' : P.surfaceAlt,
                          color: isCoinDcxLiveActiveOnChart ? '#F59E0B' : P.muted,
                          fontSize: 9,
                          fontWeight: 900,
                          lineHeight: 1.15,
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <span>{isCoinDcxLiveActiveOnChart ? 'LIVE' : 'PAPER'}</span>
                        <span style={{ fontSize: 8, opacity: 0.9 }}>
                          {isCoinDcxLiveActiveOnChart ? 'REAL' : 'SIM'}
                        </span>
                      </button>
                    )}
                    {isActiveCoinDcxFuturesChart && (
                      <button
                        type="button"
                        data-testid="mobile-coindcx-leverage-pill"
                        aria-label="Set Leverage for this CoinDCX Futures Symbol"
                        onClick={() => {
                          triggerMobileHaptic('light', hapticsEnabled);
                          setCoinDcxLeveragePickerOpen(true);
                        }}
                        style={{
                          display: 'inline-flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          justifyContent: 'center',
                          minHeight: 36,
                          padding: '4px 7px',
                          borderRadius: 7,
                          border: '1px solid rgba(245,158,11,0.55)',
                          backgroundColor: 'rgba(245,158,11,0.16)',
                          color: '#F59E0B',
                          fontSize: 9.5,
                          fontWeight: 900,
                          lineHeight: 1.15,
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                          <span>
                            {isCoinDcxLiveActiveOnChart
                              ? `${activeCoinDcxScriptPref.marginMode === 'crossed' ? 'X' : 'ISO'} ${activeCoinDcxScriptPref.leverage}x`
                              : `${activeCoinDcxScriptPref.leverage}x`}
                          </span>
                          <Pencil size={9} />
                        </span>
                        <span style={{ fontSize: 7.5, opacity: 0.9 }}>
                          {activeCoinDcxSpecLoading
                            ? 'LOAD...'
                            : activeCoinDcxMaxLeverage
                              ? `MAX ${activeCoinDcxMaxLeverage}x`
                              : isCoinDcxLiveActiveOnChart
                                ? activeCoinDcxScriptPref.marginCurrency
                                : 'LEV'}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="mobile-quick-sell-btn"
                      onClick={() => {
                        setSelectedDrawingId(null);
                        setDrawingSettingsOpen(false);
                        if (draftOrderPlan && isSameInstrumentId(draftOrderPlan.instrumentId, activeSymbol.id)) {
                          if (draftOrderPlan.side === 'SHORT') {
                            handleConfirmDraftOrderPlan(draftOrderPlan);
                            return;
                          }
                          const ep = draftOrderPlan.entryPrice;
                          const slDist = draftOrderPlan.slPrice !== null ? Math.abs(ep - draftOrderPlan.slPrice) : null;
                          const tpDist = draftOrderPlan.tpPrice !== null ? Math.abs(draftOrderPlan.tpPrice - ep) : null;
                          const f = Math.pow(10, Math.min(6, Math.max(0, activeSymbol.pricePrecision)));
                          const roundP = (v: number) => Math.max(1 / f, Math.round(v * f) / f);
                          setDraftOrderPlan({
                            ...draftOrderPlan,
                            side: 'SHORT',
                            slPrice: slDist !== null ? roundP(ep + slDist) : null,
                            tpPrice: tpDist !== null ? roundP(ep - tpDist) : null,
                          });
                          return;
                        }
                        if (isCoinDcxLiveActiveOnChart && activeCoinDcxLiveMarket) {
                          requestCoinDcxLiveOrderConfirmation({
                            marketType: activeCoinDcxLiveMarket,
                            symbol: activeSymbol.symbol,
                            pair: activeSymbol.providerPair,
                            side: 'SELL',
                            orderType: 'MARKET',
                            quantity: mobileOrderQty,
                            price:
                              liveActiveQuote?.bid && liveActiveQuote.bid > 0
                                ? liveActiveQuote.bid
                                : displayPrice,
                            pricePrecision: activeSymbol.pricePrecision,
                          });
                          return;
                        }
                        handlePlacePaperTrade('SHORT', mobileOrderQty);
                      }}
                      style={{
                        display: 'inline-flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        minWidth: 54,
                        minHeight: 36,
                        padding: '4px 8px',
                        borderRadius: 7,
                        border: 'none',
                        backgroundColor: '#F23645',
                        color: '#FFFFFF',
                        cursor: 'pointer',
                        lineHeight: 1.15,
                      }}
                    >
                      <span style={{ fontSize: 9.5, fontWeight: 900, opacity: 0.95, letterSpacing: '0.04em' }}>
                        SELL
                      </span>
                      <span style={{ fontSize: 11, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>
                        {(liveActiveQuote?.bid && liveActiveQuote.bid > 0
                          ? liveActiveQuote.bid
                          : activeSymbol.optionMeta?.bid && activeSymbol.optionMeta.bid > 0
                            ? activeSymbol.optionMeta.bid
                            : displayPrice
                        ).toFixed(activeSymbol.pricePrecision)}
                      </span>
                    </button>

                    {/* Symbol-Aware Lot / Qty Stepper */}
                    <div
                      data-testid="mobile-quick-lot-stepper"
                      style={{
                        display: 'inline-flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 2,
                        padding: '2px 4px',
                        borderRadius: 7,
                        backgroundColor: P.inputBg,
                        border: `1px solid ${P.border}`,
                      }}
                    >
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                        <button
                          type="button"
                          data-testid="mobile-quick-lot-minus"
                          aria-label="Decrease Lot Size"
                          onClick={() => {
                            triggerMobileHaptic('light', hapticsEnabled);
                            const next = stepMobileOrderQty(mobileOrderQty, -1, activeOrderSizing);
                            setMobileOrderQty(next);
                            setMobileOrderQtyText(formatMobileOrderQtyDisplay(next, activeOrderSizing));
                          }}
                          style={{
                            width: 24,
                            height: 22,
                            borderRadius: 5,
                            border: 'none',
                            backgroundColor: P.surfaceAlt,
                            color: P.textStrong,
                            display: 'grid',
                            placeItems: 'center',
                            cursor: 'pointer',
                            padding: 0,
                          }}
                        >
                          <Minus size={11} />
                        </button>
                        <input
                          type="text"
                          inputMode="decimal"
                          data-testid="mobile-quick-lot-input"
                          aria-label="Order Lot Size"
                          value={mobileOrderQtyText}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setMobileOrderQtyText(raw);
                            const parsed = parseFloat(raw);
                            if (Number.isFinite(parsed) && parsed > 0) {
                              setMobileOrderQty(Math.max(activeOrderSizing.min, Math.min(activeOrderSizing.max, parsed)));
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
                          }}
                          onBlur={() => {
                            const parsed = parseFloat(mobileOrderQtyText);
                            const safe =
                              Number.isFinite(parsed) && parsed > 0
                                ? Math.max(activeOrderSizing.min, Math.min(activeOrderSizing.max, parsed))
                                : activeOrderSizing.defaultQty;
                            setMobileOrderQty(safe);
                            setMobileOrderQtyText(formatMobileOrderQtyDisplay(safe, activeOrderSizing));
                          }}
                          style={{
                            width: 38,
                            height: 22,
                            border: 'none',
                            background: 'transparent',
                            color: P.textStrong,
                            fontSize: 11,
                            fontWeight: 800,
                            textAlign: 'center',
                            fontVariantNumeric: 'tabular-nums',
                            outline: 'none',
                            padding: 0,
                          }}
                        />
                        <button
                          type="button"
                          data-testid="mobile-quick-lot-plus"
                          aria-label="Increase Lot Size"
                          onClick={() => {
                            triggerMobileHaptic('light', hapticsEnabled);
                            const next = stepMobileOrderQty(mobileOrderQty, 1, activeOrderSizing);
                            setMobileOrderQty(next);
                            setMobileOrderQtyText(formatMobileOrderQtyDisplay(next, activeOrderSizing));
                          }}
                          style={{
                            width: 24,
                            height: 22,
                            borderRadius: 5,
                            border: 'none',
                            backgroundColor: P.surfaceAlt,
                            color: P.textStrong,
                            display: 'grid',
                            placeItems: 'center',
                            cursor: 'pointer',
                            padding: 0,
                          }}
                        >
                          <Plus size={11} />
                        </button>
                      </div>
                      <span
                        data-testid="mobile-quick-lot-unit"
                        style={{
                          fontSize: 9,
                          fontWeight: 700,
                          color: P.muted,
                          lineHeight: 1.05,
                          paddingBottom: 1,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {formatMobileOrderLotSummary(mobileOrderQty, activeOrderSizing)} · {activeOrderSizing.exchangeShortLabel}
                      </span>
                    </div>

                    <button
                      type="button"
                      data-testid="mobile-quick-buy-btn"
                      onClick={() => {
                        setSelectedDrawingId(null);
                        setDrawingSettingsOpen(false);
                        if (draftOrderPlan && isSameInstrumentId(draftOrderPlan.instrumentId, activeSymbol.id)) {
                          if (draftOrderPlan.side === 'LONG') {
                            handleConfirmDraftOrderPlan(draftOrderPlan);
                            return;
                          }
                          const ep = draftOrderPlan.entryPrice;
                          const slDist = draftOrderPlan.slPrice !== null ? Math.abs(ep - draftOrderPlan.slPrice) : null;
                          const tpDist = draftOrderPlan.tpPrice !== null ? Math.abs(draftOrderPlan.tpPrice - ep) : null;
                          const f = Math.pow(10, Math.min(6, Math.max(0, activeSymbol.pricePrecision)));
                          const roundP = (v: number) => Math.max(1 / f, Math.round(v * f) / f);
                          setDraftOrderPlan({
                            ...draftOrderPlan,
                            side: 'LONG',
                            slPrice: slDist !== null ? roundP(ep - slDist) : null,
                            tpPrice: tpDist !== null ? roundP(ep + tpDist) : null,
                          });
                          return;
                        }
                        if (isCoinDcxLiveActiveOnChart && activeCoinDcxLiveMarket) {
                          requestCoinDcxLiveOrderConfirmation({
                            marketType: activeCoinDcxLiveMarket,
                            symbol: activeSymbol.symbol,
                            pair: activeSymbol.providerPair,
                            side: 'BUY',
                            orderType: 'MARKET',
                            quantity: mobileOrderQty,
                            price:
                              liveActiveQuote?.ask && liveActiveQuote.ask > 0
                                ? liveActiveQuote.ask
                                : displayPrice,
                            pricePrecision: activeSymbol.pricePrecision,
                          });
                          return;
                        }
                        handlePlacePaperTrade('LONG', mobileOrderQty);
                      }}
                      style={{
                        display: 'inline-flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        minWidth: 54,
                        minHeight: 36,
                        padding: '4px 8px',
                        borderRadius: 7,
                        border: 'none',
                        backgroundColor: '#2962FF',
                        color: '#FFFFFF',
                        cursor: 'pointer',
                        lineHeight: 1.15,
                      }}
                    >
                      <span style={{ fontSize: 9.5, fontWeight: 900, opacity: 0.95, letterSpacing: '0.04em' }}>
                        BUY
                      </span>
                      <span style={{ fontSize: 11, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>
                        {(liveActiveQuote?.ask && liveActiveQuote.ask > 0
                          ? liveActiveQuote.ask
                          : activeSymbol.optionMeta?.ask && activeSymbol.optionMeta.ask > 0
                            ? activeSymbol.optionMeta.ask
                            : displayPrice
                        ).toFixed(activeSymbol.pricePrecision)}
                      </span>
                    </button>

                    {/* MT5-Style Interactive Limit + SL/TP Chart Order Lines Toggle */}
                    <button
                      type="button"
                      data-testid="mobile-order-line-btn"
                      aria-label="Plot Limit Order with SL and TP Lines"
                      title="Plot Limit Order + SL/TP Lines on Chart"
                      onClick={() => {
                        triggerMobileHaptic('light', hapticsEnabled);
                        setSelectedDrawingId(null);
                        setDrawingSettingsOpen(false);
                        setDraftOrderPlan((prev) => {
                          if (prev && isSameInstrumentId(prev.instrumentId, activeSymbol.id)) {
                            return null;
                          }
                          return computeDefaultOrderPlan(activeSymbol, 'LONG', displayPrice, 'LIMIT');
                        });
                      }}
                      style={{
                        display: 'inline-flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: '4px 8px',
                        minHeight: 36,
                        borderRadius: 7,
                        border: `1px solid ${draftOrderPlan ? P.infoIcon : P.borderStrong}`,
                        backgroundColor: draftOrderPlan ? (isLight ? 'rgba(2,132,199,0.12)' : 'rgba(56,189,248,0.22)') : P.surfaceAlt,
                        color: draftOrderPlan ? P.infoIcon : P.textStrong,
                        fontSize: 9.5,
                        fontWeight: 800,
                        lineHeight: 1.12,
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <span>LIMIT</span>
                      <span style={{ fontSize: 8.5, opacity: 0.88 }}>SL·TP</span>
                    </button>

                    {activeSymbol.optionMeta && (
                      <button
                        type="button"
                        data-testid="mobile-option-depth-pill"
                        aria-label="Option Market Depth"
                        title="Option Market Depth"
                        onClick={() => {
                          triggerMobileHaptic('light', hapticsEnabled);
                          setChartDepthSheetOpen(true);
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          padding: '4px 8px',
                          minHeight: 36,
                          borderRadius: 7,
                          border: `1px solid ${chartDepthSheetOpen ? P.accent : P.borderStrong}`,
                          backgroundColor: chartDepthSheetOpen ? P.accentSoft : P.surfaceAlt,
                          color: chartDepthSheetOpen ? P.accentText : P.muted,
                          fontSize: 10,
                          fontWeight: 800,
                          cursor: 'pointer',
                        }}
                      >
                        L2
                      </button>
                    )}

                    <button
                      type="button"
                      data-testid="mobile-quick-trade-collapse-btn"
                      aria-label="Collapse Buy/Sell Bar"
                      title="Collapse Buy/Sell Bar"
                      onClick={() => {
                        triggerMobileHaptic('light', hapticsEnabled);
                        setQuickTradeCollapsed(true);
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: 24,
                        minHeight: 36,
                        padding: 0,
                        borderRadius: 7,
                        border: `1px solid ${P.border}`,
                        backgroundColor: P.inputBg,
                        color: P.muted,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      <ChevronLeft size={14} />
                    </button>
                  </div>
                  )
                )}
                {activeTool !== 'cursor' && activeTool !== 'crosshair' && (
                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 8,
                      fontSize: 11,
                      color: '#FBBF24',
                      fontWeight: 700,
                      backgroundColor: P.surface,
                      padding: '4px 9px',
                      borderRadius: 6,
                      border: `1px solid ${P.border}`,
                      pointerEvents: 'auto',
                    }}
                  >
                    <span>
                      {activeTool === 'brush'
                        ? 'Drag on chart to draw'
                        : `Tap chart to place ${DRAWING_RAIL_ITEMS.find((t) => t.id === activeTool)?.label || activeTool}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => setActiveTool('cursor')}
                      aria-label="Cancel drawing tool"
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: P.muted,
                        padding: 0,
                        display: 'inline-flex',
                        cursor: 'pointer',
                      }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                )}

                {/* Active Indicators with 1-Click Hide/Show Eye + Remove */}
                {indicators.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, pointerEvents: 'auto' }}>
                    {indicators.map((ind) => (
                      <div
                        key={ind.id}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '2px 7px',
                          borderRadius: 5,
                          backgroundColor: P.legendBg,
                          border: `1px solid ${P.border}`,
                          fontSize: 10.5,
                          color: ind.enabled ? P.text : P.muted,
                          opacity: ind.enabled ? 1 : 0.62,
                        }}
                      >
                        <span
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: 999,
                            backgroundColor: ind.color || '#38BDF8',
                            display: 'inline-block',
                          }}
                        />
                        <span style={{ fontWeight: 600 }}>{ind.name}</span>
                        <button
                          type="button"
                          onClick={() => handleToggleIndicatorVisible(ind.id)}
                          title={ind.enabled ? 'Hide indicator from chart' : 'Show indicator on chart'}
                          style={{
                            background: 'transparent',
                            border: 'none',
                            color: P.muted,
                            cursor: 'pointer',
                            padding: 1,
                            display: 'inline-flex',
                          }}
                        >
                          {ind.enabled ? <Eye size={11} /> : <EyeOff size={11} />}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteIndicator(ind.id)}
                          title="Remove indicator"
                          style={{
                            background: 'transparent',
                            border: 'none',
                            color: P.muted,
                            cursor: 'pointer',
                            padding: 1,
                            display: 'inline-flex',
                          }}
                        >
                          <X size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Silent TradingView-style left-scroll historical backfill + Initial Candle Shimmer Skeleton */}
            {void backfillingHistory}
            {loadingCandles && candles.length === 0 && (
              <div
                data-testid="mobile-chart-loading-skeleton"
                style={{
                  position: 'absolute',
                  inset: 0,
                  zIndex: 9,
                  pointerEvents: 'none',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 14,
                  padding: '24px 36px',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'flex-end',
                    gap: 8,
                    height: 92,
                  }}
                >
                  {[36, 54, 42, 68, 52, 74, 62, 84, 58, 70, 48, 64, 78, 56].map((barH, idx) => (
                    <div
                      key={idx}
                      style={{
                        width: 7,
                        height: barH,
                        borderRadius: 3,
                        marginBottom: (idx % 4) * 7,
                        backgroundColor: idx % 3 === 1 ? 'rgba(242, 54, 69, 0.24)' : 'rgba(8, 153, 129, 0.28)',
                        animation: 'ivShimmer 1.3s ease-in-out infinite',
                        animationDelay: `${idx * 65}ms`,
                      }}
                    />
                  ))}
                </div>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: P.muted,
                    padding: '4px 10px',
                    borderRadius: 999,
                    backgroundColor: P.surfaceAlt,
                    border: `1px solid ${P.border}`,
                  }}
                >
                  Loading {activeSymbol.symbol} candles…
                </span>
              </div>
            )}

            {/* Subtle Desktop-Style Bottom-Left Insiderview Watermark */}
            <div
              style={{
                position: 'absolute',
                bottom: 34,
                left: 12,
                zIndex: 8,
                pointerEvents: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                opacity: 0.36,
                fontSize: 11.5,
                fontWeight: 700,
                color: P.muted,
              }}
            >
              <Activity size={13} color={P.accent} />
              <span>Insiderview</span>
            </div>

            {feedError && isOnline && (
              <div
                style={{
                  position: 'absolute',
                  top: 60,
                  left: 10,
                  right: 10,
                  zIndex: 25,
                  padding: '8px 12px',
                  borderRadius: 8,
                  backgroundColor: 'rgba(239, 68, 68, 0.16)',
                  border: '1px solid rgba(239, 68, 68, 0.45)',
                  color: isLight ? '#B91C1C' : '#FCA5A5',
                  fontSize: 12,
                }}
              >
                {feedError}
              </div>
            )}

            {selectedDrawing && (
              <div
                ref={drawingBarRef}
                data-testid="mobile-selected-drawing-bar"
                onPointerDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                style={{
                  position: 'absolute',
                  ...(drawingBarPos
                    ? { left: drawingBarPos.x, top: drawingBarPos.y, bottom: 'auto', transform: 'none' }
                    : { bottom: 84, left: '50%', transform: 'translateX(-50%)' }),
                  zIndex: 25,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '4px 6px',
                  borderRadius: 11,
                  backgroundColor: P.surface,
                  border: `1px solid ${P.borderStrong}`,
                  boxShadow: '0 8px 24px rgba(0,0,0,0.48)',
                }}
              >
                {/* Touch Drag Handle — Movable anywhere across chart */}
                <div
                  data-testid="mobile-drawing-bar-drag-handle"
                  role="slider"
                  aria-label="Drag to move tool settings bar"
                  aria-valuetext={drawingBarPos ? `${drawingBarPos.x}, ${drawingBarPos.y}` : 'default'}
                  title="Drag to move toolbar"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    setWidthDropdownOpen(false);
                    setTemplateDropdownOpen(false);
                    setSaveTplMode(false);
                    startDrawingBarDrag(e.clientX, e.clientY, e.pointerId);
                    try {
                      e.currentTarget.setPointerCapture(e.pointerId);
                    } catch {
                      // Non-fatal in synthetic environments
                    }
                  }}
                  onPointerMove={(e) => {
                    if (!drawingBarDragRef.current.active) return;
                    e.stopPropagation();
                    applyDrawingBarDragMove(e.clientX, e.clientY);
                  }}
                  onPointerUp={(e) => {
                    if (!drawingBarDragRef.current.active) return;
                    e.stopPropagation();
                    drawingBarDragRef.current.active = false;
                    try {
                      e.currentTarget.releasePointerCapture(e.pointerId);
                    } catch {
                      // Non-fatal
                    }
                  }}
                  onPointerCancel={() => {
                    drawingBarDragRef.current.active = false;
                  }}
                  onTouchStart={(e) => {
                    const t = e.touches[0];
                    if (!t) return;
                    e.stopPropagation();
                    startDrawingBarDrag(t.clientX, t.clientY, null);
                  }}
                  onTouchMove={(e) => {
                    const t = e.touches[0];
                    if (!t || !drawingBarDragRef.current.active) return;
                    e.stopPropagation();
                    applyDrawingBarDragMove(t.clientX, t.clientY);
                  }}
                  onTouchEnd={() => {
                    drawingBarDragRef.current.active = false;
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 22,
                    height: 32,
                    borderRadius: 7,
                    backgroundColor: P.surfaceAlt,
                    border: `1px solid ${P.border}`,
                    color: P.muted,
                    cursor: 'grab',
                    touchAction: 'none',
                    userSelect: 'none',
                    flexShrink: 0,
                  }}
                >
                  <GripVertical size={14} aria-hidden="true" />
                </div>

                {/* TradingView-style Quick Drawing Templates Dropdown */}
                <div style={{ position: 'relative', display: 'inline-flex' }}>
                  <button
                    type="button"
                    data-testid="mobile-drawing-template-btn"
                    aria-haspopup="menu"
                    aria-expanded={templateDropdownOpen}
                    onClick={() => {
                      triggerMobileHaptic('light', hapticsEnabled);
                      setWidthDropdownOpen(false);
                      setTemplateDropdownOpen((v) => !v);
                      setSaveTplMode(false);
                    }}
                    aria-label="Drawing Templates"
                    title="Drawing Templates"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 32,
                      height: 32,
                      borderRadius: 8,
                      border: `1px solid ${templateDropdownOpen ? P.accent : P.borderStrong}`,
                      backgroundColor: templateDropdownOpen ? P.accentSoft : P.surfaceAlt,
                      color: templateDropdownOpen ? P.accentText : P.textStrong,
                      cursor: 'pointer',
                    }}
                  >
                    <LayoutGrid size={14} />
                  </button>

                  {templateDropdownOpen && (
                    <div
                      role="menu"
                      aria-label="Drawing Templates"
                      data-testid="mobile-drawing-template-dropdown"
                      onPointerDown={(e) => e.stopPropagation()}
                      onTouchStart={(e) => e.stopPropagation()}
                      style={{
                        position: 'absolute',
                        left: 0,
                        ...(openWidthDropdownBelow ? { top: 'calc(100% + 8px)' } : { bottom: 'calc(100% + 8px)' }),
                        zIndex: 42,
                        minWidth: 214,
                        maxWidth: 256,
                        padding: '6px 0',
                        borderRadius: 10,
                        backgroundColor: P.surface,
                        border: `1px solid ${P.borderStrong}`,
                        boxShadow: '0 10px 28px rgba(0, 0, 0, 0.54)',
                        display: 'flex',
                        flexDirection: 'column',
                      }}
                    >
                      {saveTplMode ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 9px' }}>
                          <input
                            ref={tplInputRef}
                            type="text"
                            data-testid="mobile-drawing-tpl-save-input"
                            placeholder="Template name..."
                            value={newTplName}
                            onChange={(e) => setNewTplName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && newTplName.trim()) {
                                e.preventDefault();
                                handleSaveDrawingTemplate(selectedDrawing, newTplName.trim());
                                setNewTplName('');
                                setSaveTplMode(false);
                              } else if (e.key === 'Escape') {
                                setSaveTplMode(false);
                              }
                            }}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              height: 30,
                              padding: '0 8px',
                              borderRadius: 7,
                              border: `1px solid ${P.borderStrong}`,
                              backgroundColor: P.inputBg,
                              color: P.textStrong,
                              fontSize: 12,
                              outline: 'none',
                            }}
                          />
                          <button
                            type="button"
                            data-testid="mobile-drawing-tpl-save-confirm"
                            aria-label="Save Template"
                            disabled={!newTplName.trim()}
                            onClick={() => {
                              if (!newTplName.trim()) return;
                              triggerMobileHaptic('light', hapticsEnabled);
                              handleSaveDrawingTemplate(selectedDrawing, newTplName.trim());
                              setNewTplName('');
                              setSaveTplMode(false);
                            }}
                            style={{
                              width: 30,
                              height: 30,
                              borderRadius: 7,
                              border: 'none',
                              backgroundColor: P.accent,
                              color: '#FFFFFF',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: newTplName.trim() ? 'pointer' : 'not-allowed',
                              opacity: newTplName.trim() ? 1 : 0.45,
                              flexShrink: 0,
                            }}
                          >
                            <Save size={13} />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          role="menuitem"
                          data-testid="mobile-drawing-tpl-save-toggle"
                          onClick={() => {
                            triggerMobileHaptic('light', hapticsEnabled);
                            setSaveTplMode(true);
                          }}
                          style={{
                            width: '100%',
                            textAlign: 'left',
                            padding: '8px 12px',
                            border: 'none',
                            background: 'transparent',
                            color: P.textStrong,
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          Save drawing template as...
                        </button>
                      )}

                      <button
                        type="button"
                        role="menuitem"
                        data-testid="mobile-drawing-tpl-apply-default"
                        onClick={() => {
                          triggerMobileHaptic('light', hapticsEnabled);
                          handleApplyDefaultDrawingTemplate(selectedDrawing);
                          setTemplateDropdownOpen(false);
                          setSaveTplMode(false);
                        }}
                        style={{
                          width: '100%',
                          textAlign: 'left',
                          padding: '8px 12px',
                          border: 'none',
                          background: 'transparent',
                          color: P.text,
                          fontSize: 12,
                          fontWeight: 500,
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        Apply default drawing template
                      </button>

                      {selectedToolTemplates.length > 0 && (
                        <>
                          <div style={{ height: 1, backgroundColor: P.border, margin: '4px 0' }} />
                          <div style={{ maxHeight: 168, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
                            {selectedToolTemplates.map((tpl) => (
                              <div
                                key={tpl.id}
                                data-testid={`mobile-drawing-tpl-row-${tpl.id}`}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 4,
                                  paddingRight: 6,
                                }}
                              >
                                <button
                                  type="button"
                                  role="menuitem"
                                  data-testid={`mobile-drawing-tpl-apply-${tpl.id}`}
                                  onClick={() => {
                                    triggerMobileHaptic('light', hapticsEnabled);
                                    handleUpdateDrawing({ ...selectedDrawing, ...tpl.settings });
                                    setTemplateDropdownOpen(false);
                                    setSaveTplMode(false);
                                  }}
                                  style={{
                                    flex: 1,
                                    minWidth: 0,
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 8,
                                    padding: '8px 12px',
                                    border: 'none',
                                    background: 'transparent',
                                    color: P.textStrong,
                                    fontSize: 12,
                                    fontWeight: 600,
                                    textAlign: 'left',
                                    cursor: 'pointer',
                                  }}
                                >
                                  <span
                                    style={{
                                      width: 8,
                                      height: 8,
                                      borderRadius: 999,
                                      backgroundColor: tpl.settings.color || selectedDrawing.color || '#38BDF8',
                                      flexShrink: 0,
                                    }}
                                  />
                                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {tpl.name}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  data-testid={`mobile-drawing-tpl-delete-${tpl.id}`}
                                  aria-label={`Delete template ${tpl.name}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    triggerMobileHaptic('light', hapticsEnabled);
                                    handleDeleteDrawingTemplate(tpl.id);
                                  }}
                                  style={{
                                    width: 26,
                                    height: 26,
                                    borderRadius: 6,
                                    border: 'none',
                                    background: 'transparent',
                                    color: P.muted,
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    cursor: 'pointer',
                                    flexShrink: 0,
                                  }}
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* Color Swatch Icon */}
                <button
                  type="button"
                  data-testid="mobile-drawing-quick-color-btn"
                  onClick={() => {
                    triggerMobileHaptic('light', hapticsEnabled);
                    setWidthDropdownOpen(false);
                    setTemplateDropdownOpen(false);
                    setDrawingSettingsOpen(true);
                  }}
                  aria-label="Drawing Color"
                  title="Drawing Color"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 32,
                    height: 32,
                    borderRadius: 8,
                    border: `1px solid ${P.borderStrong}`,
                    backgroundColor: P.surfaceAlt,
                    cursor: 'pointer',
                  }}
                >
                  <span
                    style={{
                      width: 14,
                      height: 14,
                      borderRadius: 999,
                      backgroundColor: selectedDrawing.color || '#38BDF8',
                      border: '1.8px solid rgba(255,255,255,0.6)',
                    }}
                  />
                </button>

                {/* Line Thickness Dropdown Trigger (1px / 2px / 3px / 4px) */}
                <div style={{ position: 'relative', display: 'inline-flex' }}>
                  <button
                    type="button"
                    data-testid="mobile-drawing-quick-width-btn"
                    aria-haspopup="listbox"
                    aria-expanded={widthDropdownOpen}
                    onClick={() => {
                      triggerMobileHaptic('light', hapticsEnabled);
                      setTemplateDropdownOpen(false);
                      setSaveTplMode(false);
                      setWidthDropdownOpen((v) => !v);
                    }}
                    aria-label="Line Width"
                    title={`Line Thickness (${selectedDrawing.lineWidth || 2}px)`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 32,
                      height: 32,
                      borderRadius: 8,
                      border: `1px solid ${widthDropdownOpen ? P.accent : P.borderStrong}`,
                      backgroundColor: widthDropdownOpen ? P.accentSoft : P.surfaceAlt,
                      color: widthDropdownOpen ? P.accentText : P.textStrong,
                      cursor: 'pointer',
                    }}
                  >
                    <span
                      style={{
                        width: 16,
                        height: Math.max(1, Math.min(4, selectedDrawing.lineWidth || 2)),
                        borderRadius: 2,
                        backgroundColor: 'currentColor',
                      }}
                    />
                  </button>

                  {widthDropdownOpen && (
                    <div
                      role="listbox"
                      aria-label="Choose line thickness"
                      data-testid="mobile-drawing-width-dropdown"
                      onPointerDown={(e) => e.stopPropagation()}
                      onTouchStart={(e) => e.stopPropagation()}
                      style={{
                        position: 'absolute',
                        left: '50%',
                        transform: 'translateX(-50%)',
                        ...(openWidthDropdownBelow ? { top: 'calc(100% + 8px)' } : { bottom: 'calc(100% + 8px)' }),
                        zIndex: 40,
                        minWidth: 122,
                        padding: 5,
                        borderRadius: 10,
                        backgroundColor: P.surface,
                        border: `1px solid ${P.borderStrong}`,
                        boxShadow: '0 10px 28px rgba(0, 0, 0, 0.52)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      {([1, 2, 3, 4] as const).map((w) => {
                        const active = (selectedDrawing.lineWidth || 2) === w;
                        return (
                          <button
                            key={w}
                            type="button"
                            role="option"
                            aria-selected={active}
                            data-testid={`mobile-drawing-quick-width-opt-${w}`}
                            aria-label={`Line Thickness ${w}px`}
                            onClick={() => {
                              triggerMobileHaptic('light', hapticsEnabled);
                              handleUpdateDrawing({ ...selectedDrawing, lineWidth: w });
                              setWidthDropdownOpen(false);
                            }}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              height: 32,
                              padding: '0 9px',
                              borderRadius: 7,
                              border: `1px solid ${active ? P.accent : 'transparent'}`,
                              backgroundColor: active ? P.accentSoft : P.inputBg,
                              color: active ? P.accentText : P.textStrong,
                              cursor: 'pointer',
                            }}
                          >
                            <span
                              style={{
                                width: 38,
                                height: w,
                                borderRadius: 2,
                                backgroundColor: selectedDrawing.color || 'currentColor',
                                flexShrink: 0,
                              }}
                            />
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 700,
                                fontVariantNumeric: 'tabular-nums',
                              }}
                            >
                              {w}px
                            </span>
                            <span style={{ width: 13, display: 'inline-flex', justifyContent: 'center' }}>
                              {active ? <Check size={12} /> : null}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Line Style Quick Cycle Icon (Solid -> Dashed -> Dotted) */}
                <button
                  type="button"
                  data-testid="mobile-drawing-quick-style-btn"
                  onClick={() => {
                    triggerMobileHaptic('light', hapticsEnabled);
                    setWidthDropdownOpen(false);
                    const curS = selectedDrawing.lineStyle || 'solid';
                    const nextS = curS === 'solid' ? 'dashed' : curS === 'dashed' ? 'dotted' : 'solid';
                    handleUpdateDrawing({ ...selectedDrawing, lineStyle: nextS });
                  }}
                  aria-label="Line Style"
                  title={`Line Style (${selectedDrawing.lineStyle || 'solid'})`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 32,
                    height: 32,
                    borderRadius: 8,
                    border: `1px solid ${P.borderStrong}`,
                    backgroundColor: P.surfaceAlt,
                    color: P.textStrong,
                    cursor: 'pointer',
                  }}
                >
                  <svg width="18" height="6" viewBox="0 0 18 6" aria-hidden="true">
                    <line
                      x1="1"
                      y1="3"
                      x2="17"
                      y2="3"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeDasharray={
                        selectedDrawing.lineStyle === 'dashed'
                          ? '5 3'
                          : selectedDrawing.lineStyle === 'dotted'
                            ? '2 2.5'
                            : undefined
                      }
                    />
                  </svg>
                </button>

                {/* Full Drawing Settings Icon */}
                <button
                  type="button"
                  data-testid="mobile-drawing-settings-btn"
                  onClick={() => {
                    triggerMobileHaptic('light', hapticsEnabled);
                    setWidthDropdownOpen(false);
                    setTemplateDropdownOpen(false);
                    setDrawingSettingsOpen(true);
                  }}
                  aria-label="Drawing Settings"
                  title="Drawing Settings"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 32,
                    height: 32,
                    borderRadius: 8,
                    border: `1px solid ${P.accent}`,
                    backgroundColor: P.accentSoft,
                    color: P.accentText,
                    cursor: 'pointer',
                  }}
                >
                  <Settings size={15} />
                </button>

                {/* Alert Bell Icon (Horizontal Ray & Horizontal Line) */}
                {(selectedDrawing.tool === 'hray' || selectedDrawing.tool === 'hline') && (
                  <button
                    type="button"
                    data-testid="mobile-drawing-alert-btn"
                    onClick={() => {
                      triggerMobileHaptic('light', hapticsEnabled);
                      setDrawingAlertModalOpen(true);
                    }}
                    aria-label={selectedDrawingAlert ? 'Edit Horizontal Ray Alert' : 'Set Horizontal Ray Alert'}
                    title={selectedDrawingAlert ? 'Edit Alert on Ray' : 'Set Alert on Ray'}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 32,
                      height: 32,
                      borderRadius: 8,
                      border: `1px solid ${selectedDrawingAlert?.status === 'ACTIVE' ? '#F59E0B' : P.borderStrong}`,
                      backgroundColor:
                        selectedDrawingAlert?.status === 'ACTIVE' ? 'rgba(245,158,11,0.18)' : P.surfaceAlt,
                      color: selectedDrawingAlert?.status === 'ACTIVE' ? '#FBBF24' : P.textStrong,
                      cursor: 'pointer',
                    }}
                  >
                    <Bell size={14} />
                  </button>
                )}

                {/* Lock / Unlock Icon */}
                <button
                  type="button"
                  data-testid="mobile-drawing-lock-btn"
                  onClick={() => {
                    triggerMobileHaptic('light', hapticsEnabled);
                    handleUpdateDrawing({
                      ...selectedDrawing,
                      locked: !selectedDrawing.locked,
                    });
                  }}
                  aria-label={selectedDrawing.locked ? 'Unlock Drawing' : 'Lock Drawing'}
                  title={selectedDrawing.locked ? 'Unlock Drawing' : 'Lock Drawing'}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 32,
                    height: 32,
                    borderRadius: 8,
                    border: `1px solid ${selectedDrawing.locked ? '#F59E0B' : P.borderStrong}`,
                    backgroundColor: selectedDrawing.locked ? 'rgba(245,158,11,0.16)' : P.surfaceAlt,
                    color: selectedDrawing.locked ? '#FBBF24' : P.muted,
                    cursor: 'pointer',
                  }}
                >
                  {selectedDrawing.locked ? <Lock size={14} /> : <Unlock size={14} />}
                </button>

                {/* Delete Icon */}
                <button
                  type="button"
                  data-testid="mobile-drawing-delete-btn"
                  onClick={() => {
                    triggerMobileHaptic('light', hapticsEnabled);
                    handleDeleteDrawing(selectedDrawing.id);
                  }}
                  aria-label="Delete Drawing"
                  title="Delete Drawing"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 32,
                    height: 32,
                    borderRadius: 8,
                    border: '1px solid rgba(239,68,68,0.55)',
                    backgroundColor: 'rgba(239,68,68,0.18)',
                    color: isLight ? '#B91C1C' : '#FCA5A5',
                    cursor: 'pointer',
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            )}
    </>
  );
};
