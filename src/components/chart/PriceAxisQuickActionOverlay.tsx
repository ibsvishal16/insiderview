import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Bell, Minus, Plus, TrendingDown, TrendingUp } from 'lucide-react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import type { AppThemeId, Instrument, PaperOrderSide, PaperOrderType, PriceScalePosition } from '../../types/market';
import { useAppStore } from '../../store/useAppStore';
import { getExchangeSpecification } from '../../services/trading/ExchangeSpecEngine';
import {
  findBestTickerSnapshot,
  isCandleMatchingChart,
  resolveRealtimeExecutionPrices,
} from '../../utils/live-price';

export interface PriceAxisQuickActionOverlayProps {
  controllerRef: React.RefObject<CandlestickChartController | null>;
  wrapperRef: React.RefObject<HTMLDivElement | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  appTheme: AppThemeId;
  priceScalePosition: PriceScalePosition;
  pricePrecision: number;
  selectedSymbol: string;
  effectiveInstrumentId?: string;
  activeInstrument: Instrument | undefined;
  isReplayActive: boolean;
  isDisabled: boolean;
  onAddHorizontalLine: (price: number) => void;
}

interface PinnedMenuState {
  price: number;
  y: number;
}

interface QuickOrderFeedback {
  ok: boolean;
  text: string;
  y: number;
}

export const PriceAxisQuickActionOverlay: React.FC<PriceAxisQuickActionOverlayProps> = ({
  controllerRef,
  wrapperRef,
  plotBounds,
  appTheme,
  priceScalePosition,
  pricePrecision,
  selectedSymbol,
  effectiveInstrumentId,
  activeInstrument,
  isReplayActive,
  isDisabled,
  onAddHorizontalLine,
}) => {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const liveHoverRef = useRef<{ price: number; y: number; visible: boolean }>({
    price: 0,
    y: 0,
    visible: false,
  });
  const isPointerOverButtonRef = useRef(false);
  const menuOpenRef = useRef(false);
  const feedbackTimerRef = useRef<number | null>(null);

  const [isButtonVisible, setIsButtonVisible] = useState(false);
  const [menuState, setMenuState] = useState<PinnedMenuState | null>(null);
  const [feedback, setFeedback] = useState<QuickOrderFeedback | null>(null);
  menuOpenRef.current = Boolean(menuState);

  const isDark = appTheme !== 'light';
  const useLeftAxis = priceScalePosition === 'left';
  const clampedPrecision = Math.max(0, Math.min(8, Number.isFinite(pricePrecision) ? pricePrecision : 2));

  const formatPrice = useCallback(
    (p: number): string => {
      if (!Number.isFinite(p)) return '--';
      return p.toFixed(clampedPrecision);
    },
    [clampedPrecision],
  );

  const flashFeedback = useCallback((ok: boolean, text: string, y: number) => {
    setFeedback({ ok, text, y });
    if (feedbackTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(feedbackTimerRef.current);
    }
    if (typeof window !== 'undefined') {
      feedbackTimerRef.current = window.setTimeout(() => {
        feedbackTimerRef.current = null;
        setFeedback(null);
      }, 2600);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  // Close popover & reset pointer lock cleanly on symbol/axis change or when disabled
  useEffect(() => {
    setMenuState(null);
    isPointerOverButtonRef.current = false;
    if (isDisabled || priceScalePosition === 'none') {
      liveHoverRef.current.visible = false;
      setIsButtonVisible(false);
    }
  }, [selectedSymbol, effectiveInstrumentId, isDisabled, priceScalePosition]);

  // High-frequency imperative pointer tracking (zero workspace re-renders at 120 FPS)
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper || isDisabled || priceScalePosition === 'none') return;

    const applyButtonTransform = (y: number) => {
      const btn = buttonRef.current;
      if (btn) {
        btn.style.transform = `translate3d(0, ${Math.round(y)}px, 0) translateY(-50%)`;
      }
    };

    const hideHover = () => {
      isPointerOverButtonRef.current = false;
      if (liveHoverRef.current.visible) {
        liveHoverRef.current.visible = false;
        setIsButtonVisible(false);
      }
    };

    const handleMouseMove = (event: MouseEvent) => {
      // Keep button locked in place while its action menu is open or pointer is directly over it
      if (menuOpenRef.current || isPointerOverButtonRef.current) return;
      // Hide while actively dragging/panning/scaling
      if (event.buttons !== 0) {
        hideHover();
        return;
      }
      const ctrl = controllerRef.current;
      if (!ctrl || ctrl.getIsDisposed()) {
        hideHover();
        return;
      }
      const bounds = ctrl.getPlotAreaBounds();
      if (bounds.width <= 40 || bounds.height <= 40) {
        hideHover();
        return;
      }
      const rect = wrapper.getBoundingClientRect();
      const relX = event.clientX - rect.left;
      const relY = event.clientY - rect.top;

      // Allow small horizontal grace into the active price axis so moving onto the `+` pill never flickers
      const minX = useLeftAxis ? Math.max(0, bounds.left - 24) : bounds.left;
      const maxX = useLeftAxis ? bounds.left + bounds.width : bounds.left + bounds.width + 24;
      const insideX = relX >= minX && relX <= maxX;
      const insideY = relY >= bounds.top + 4 && relY <= bounds.top + bounds.height - 4;

      if (!insideX || !insideY) {
        hideHover();
        return;
      }

      const chartY = relY - bounds.top;
      const price = ctrl.coordinateToPrice(chartY);
      if (price === null || !Number.isFinite(price) || price <= 0) {
        hideHover();
        return;
      }

      const clampedY = Math.max(bounds.top + 13, Math.min(bounds.top + bounds.height - 13, relY));
      liveHoverRef.current = { price, y: clampedY, visible: true };
      applyButtonTransform(clampedY);
      setIsButtonVisible((prev) => (prev ? prev : true));
    };

    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        (buttonRef.current && buttonRef.current.contains(target)) ||
        (menuRef.current && menuRef.current.contains(target))
      ) {
        return;
      }
      if (!menuOpenRef.current) {
        hideHover();
      }
    };

    const handleMouseLeave = () => {
      if (!menuOpenRef.current && !isPointerOverButtonRef.current) {
        hideHover();
      }
    };

    const handleWheel = (event: WheelEvent) => {
      if (!menuOpenRef.current) return;
      const target = event.target as HTMLElement | null;
      if (
        (buttonRef.current && buttonRef.current.contains(target)) ||
        (menuRef.current && menuRef.current.contains(target))
      ) {
        return;
      }
      setMenuState(null);
      hideHover();
    };

    wrapper.addEventListener('mousemove', handleMouseMove, { passive: true });
    wrapper.addEventListener('mousedown', handleMouseDown, { passive: true });
    wrapper.addEventListener('mouseleave', handleMouseLeave, { passive: true });
    wrapper.addEventListener('wheel', handleWheel, { passive: true });
    return () => {
      isPointerOverButtonRef.current = false;
      wrapper.removeEventListener('mousemove', handleMouseMove);
      wrapper.removeEventListener('mousedown', handleMouseDown);
      wrapper.removeEventListener('mouseleave', handleMouseLeave);
      wrapper.removeEventListener('wheel', handleWheel);
    };
  }, [controllerRef, wrapperRef, isDisabled, priceScalePosition, useLeftAxis]);

  // Dismiss open menu cleanly if plot bounds resize
  useEffect(() => {
    if (menuOpenRef.current) {
      setMenuState(null);
    }
  }, [plotBounds.width, plotBounds.height]);

  // Keep button positioned cleanly when opened or first shown
  useEffect(() => {
    const targetY = menuState ? menuState.y : liveHoverRef.current.y;
    if ((isButtonVisible || menuState) && buttonRef.current && Number.isFinite(targetY)) {
      buttonRef.current.style.transform = `translate3d(0, ${Math.round(targetY)}px, 0) translateY(-50%)`;
    }
  }, [isButtonVisible, menuState]);

  // Dismiss menu on outside click or Escape key
  useEffect(() => {
    if (!menuState) return;
    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        (menuRef.current && menuRef.current.contains(target)) ||
        (buttonRef.current && buttonRef.current.contains(target))
      ) {
        return;
      }
      setMenuState(null);
      isPointerOverButtonRef.current = false;
      if (!wrapperRef.current || !wrapperRef.current.contains(target)) {
        liveHoverRef.current.visible = false;
        setIsButtonVisible(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMenuState(null);
        isPointerOverButtonRef.current = false;
      }
    };
    document.addEventListener('mousedown', onDocMouseDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menuState, wrapperRef]);

  if (isDisabled || priceScalePosition === 'none' || plotBounds.width <= 40 || plotBounds.height <= 40) {
    return null;
  }

  const buttonLeftPx = useLeftAxis
    ? Math.max(2, plotBounds.left + 2)
    : Math.max(2, plotBounds.left + plotBounds.width - 21);

  const handleOpenMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (menuState) {
      setMenuState(null);
      return;
    }
    const { price: cachedPrice, y } = liveHoverRef.current;
    const ctrl = controllerRef.current;
    const liveBounds = ctrl && !ctrl.getIsDisposed() ? ctrl.getPlotAreaBounds() : plotBounds;
    const freshPrice =
      ctrl && !ctrl.getIsDisposed()
        ? ctrl.coordinateToPrice(y - liveBounds.top)
        : null;
    const effectivePrice =
      freshPrice !== null && Number.isFinite(freshPrice) && freshPrice > 0
        ? freshPrice
        : cachedPrice;
    if (!Number.isFinite(effectivePrice) || effectivePrice <= 0) return;
    const roundedPrice = Number(effectivePrice.toFixed(clampedPrecision));
    setMenuState({ price: roundedPrice, y });
  };

  // Resolve current market reference price & order lot size only when popover menu is open
  let marketRefPrice = 0;
  let orderQty = 1;
  let orderCurrency: string | undefined;
  if (menuState) {
    const st = useAppStore.getState();
    const spec = getExchangeSpecification(activeInstrument, selectedSymbol);
    orderQty = Math.max(spec.minStep, st.paperDefaultQty || spec.defaultQty);
    orderCurrency = spec.currency;
    const currentSnap = findBestTickerSnapshot(
      st.tickerSnapshots,
      st.selectedInstrumentId,
      st.selectedSymbol,
      activeInstrument?.id,
    );
    const liveCandle = isCandleMatchingChart(
      st.latestLiveCandle,
      st.selectedInstrumentId,
      st.selectedSymbol,
      activeInstrument?.id,
    )
      ? st.latestLiveCandle
      : null;
    const { bidPrice, askPrice } = resolveRealtimeExecutionPrices({
      isReplayActive,
      spec,
      currentSnap,
      candles: st.candles,
      latestLiveCandle: liveCandle,
      selectedInstrumentId: st.selectedInstrumentId,
      selectedSymbol: st.selectedSymbol,
      resolvedInstrumentId: activeInstrument?.id,
    });
    if (Number.isFinite(bidPrice) && Number.isFinite(askPrice) && bidPrice > 0 && askPrice > 0) {
      marketRefPrice = (bidPrice + askPrice) * 0.5;
    } else if (st.candles.length > 0) {
      marketRefPrice = st.candles[st.candles.length - 1].close;
    }
  }

  const handleQuickAlert = () => {
    if (!menuState) return;
    const price = menuState.price;
    setMenuState(null);
    const resolvedInstId = effectiveInstrumentId || selectedSymbol;
    useAppStore.getState().openCreateAlertModal({
      symbol: selectedSymbol,
      instrumentId: resolvedInstId,
      price,
    });
  };

  const handleQuickOrder = (side: PaperOrderSide, type: PaperOrderType) => {
    if (!menuState) return;
    const targetPrice = menuState.price;
    const targetY = menuState.y;
    setMenuState(null);
    if (!Number.isFinite(targetPrice) || targetPrice <= 0) {
      flashFeedback(false, 'Order price must be greater than zero', targetY);
      return;
    }
    const st = useAppStore.getState();
    const freshReplayTick =
      st.isReplayActive && st.replayCurrentTicks.length > 0
        ? st.replayCurrentTicks[Math.min(st.replayTickIndex, st.replayCurrentTicks.length - 1)]
        : null;
    const freshNowMs = st.isReplayActive
      ? freshReplayTick?.timestampMs ?? st.candles[st.candles.length - 1]?.openTimeMs
      : undefined;
    const freshMarketRef =
      st.candles.length > 0 ? st.candles[st.candles.length - 1].close : marketRefPrice;
    const resolvedInstId = effectiveInstrumentId || selectedSymbol;
    const res = st.placeChartRoutedOrder({
      side,
      type,
      qty: orderQty,
      price: targetPrice,
      stopPrice: type === 'STOP' ? targetPrice : null,
      entryReferencePrice: freshMarketRef > 0 ? freshMarketRef : targetPrice,
      symbol: selectedSymbol,
      instrumentId: resolvedInstId,
      currency: orderCurrency,
      nowMs: freshNowMs,
    });
    if (res.ok) {
      const labelType = type === 'STOP' ? 'Stop' : 'Limit';
      flashFeedback(
        true,
        `${side === 'BUY' ? 'Buy' : 'Sell'} ${orderQty} ${selectedSymbol} ${labelType} @ ${formatPrice(targetPrice)}`,
        targetY,
      );
    } else {
      flashFeedback(false, res.reason || 'Order could not be placed', targetY);
    }
  };

  const handleQuickHorizontalLine = () => {
    if (!menuState) return;
    const targetPrice = menuState.price;
    setMenuState(null);
    onAddHorizontalLine(targetPrice);
  };

  const isAboveMarket = Boolean(menuState && marketRefPrice > 0 && menuState.price > marketRefPrice);
  const isBelowMarket = Boolean(menuState && marketRefPrice > 0 && menuState.price < marketRefPrice);

  const primaryOrder: { side: PaperOrderSide; type: PaperOrderType } = isAboveMarket
    ? { side: 'SELL', type: 'LIMIT' }
    : { side: 'BUY', type: 'LIMIT' };
  const secondaryOrder: { side: PaperOrderSide; type: PaperOrderType } = isAboveMarket
    ? { side: 'BUY', type: 'STOP' }
    : isBelowMarket
      ? { side: 'SELL', type: 'STOP' }
      : { side: 'SELL', type: 'LIMIT' };

  const menuEstimatedHeight = 178;
  const menuWidth = Math.min(256, Math.max(196, plotBounds.width - 16));
  const menuTopPx = menuState
    ? Math.max(
        4,
        Math.max(
          plotBounds.top + 6,
          Math.min(
            plotBounds.top + Math.max(6, plotBounds.height - menuEstimatedHeight - 6),
            menuState.y - 24,
          ),
        ),
      )
    : 0;
  const menuLeftPx = useLeftAxis
    ? Math.max(4, Math.min(plotBounds.left + Math.max(4, plotBounds.width - menuWidth - 6), buttonLeftPx + 24))
    : Math.max(4, Math.max(plotBounds.left + 6, buttonLeftPx - menuWidth - 6));

  const deltaFromMarket =
    menuState && marketRefPrice > 0 ? menuState.price - marketRefPrice : null;
  const deltaPct =
    deltaFromMarket !== null && marketRefPrice > 0
      ? (deltaFromMarket / marketRefPrice) * 100
      : null;

  const surfaceBg = isDark ? '#1E222D' : '#FFFFFF';
  const surfaceBorder = isDark ? 'rgba(209, 212, 220, 0.16)' : '#D6DAE3';
  const textPrimary = isDark ? '#D1D4DC' : '#131722';
  const textMuted = isDark ? '#787B86' : '#6A6D78';
  const itemHoverBg = isDark ? 'rgba(41, 98, 255, 0.14)' : '#F0F3FA';
  const dividerColor = isDark ? 'rgba(255, 255, 255, 0.08)' : '#ECEFF4';

  const showPill = isButtonVisible || Boolean(menuState);

  return (
    <>
      {showPill && (
        <button
          ref={buttonRef}
          type="button"
          data-testid="price-axis-quick-plus-btn"
          data-interactive-overlay="true"
          aria-label="Quick add alert or order at crosshair price"
          aria-expanded={Boolean(menuState)}
          title="Add alert or order at this price"
          onMouseEnter={() => {
            isPointerOverButtonRef.current = true;
          }}
          onMouseLeave={() => {
            isPointerOverButtonRef.current = false;
          }}
          onMouseDown={(e) => {
            e.stopPropagation();
          }}
          onWheel={(e) => {
            e.stopPropagation();
          }}
          onClick={handleOpenMenu}
          style={{
            position: 'absolute',
            top: 0,
            left: `${buttonLeftPx}px`,
            width: '19px',
            height: '19px',
            padding: 0,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: '4px',
            border: menuState
              ? '1px solid #2962FF'
              : `1px solid ${isDark ? 'rgba(255, 255, 255, 0.18)' : 'rgba(19, 23, 34, 0.22)'}`,
            background: menuState
              ? '#2962FF'
              : isDark
                ? '#363A45'
                : '#2A2E39',
            color: '#FFFFFF',
            boxShadow: '0 2px 6px rgba(0, 0, 0, 0.35)',
            cursor: 'pointer',
            zIndex: 34,
            pointerEvents: 'auto',
            userSelect: 'none',
            willChange: 'transform',
            transition: 'background-color 110ms ease, border-color 110ms ease',
          }}
        >
          <Plus size={12} strokeWidth={2.6} />
        </button>
      )}

      {menuState && (
        <div
          ref={menuRef}
          role="menu"
          data-testid="price-axis-quick-menu"
          data-interactive-overlay="true"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            top: `${Math.round(menuTopPx)}px`,
            left: `${Math.round(menuLeftPx)}px`,
            width: `${menuWidth}px`,
            background: surfaceBg,
            border: `1px solid ${surfaceBorder}`,
            borderRadius: '8px',
            boxShadow: isDark
              ? '0 10px 28px rgba(0, 0, 0, 0.55), 0 2px 6px rgba(0, 0, 0, 0.35)'
              : '0 10px 24px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.08)',
            padding: '5px 0',
            zIndex: 48,
            pointerEvents: 'auto',
            userSelect: 'none',
            fontFamily:
              "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif",
          }}
        >
          {/* Header Price Context */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '4px 12px 6px',
              borderBottom: `1px solid ${dividerColor}`,
              fontSize: '11px',
              fontWeight: 600,
              color: textMuted,
            }}
          >
            <span style={{ color: textPrimary }}>
              {selectedSymbol} · {formatPrice(menuState.price)}
            </span>
            {deltaPct !== null && (
              <span
                style={{
                  color: deltaPct >= 0 ? '#089981' : '#F23645',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {deltaPct >= 0 ? '+' : ''}
                {deltaPct.toFixed(2)}%
              </span>
            )}
          </div>

          {/* 1. Quick Alert */}
          <button
            type="button"
            role="menuitem"
            data-testid="price-axis-quick-add-alert"
            onClick={handleQuickAlert}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = itemHoverBg;
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = 'transparent';
            }}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              padding: '7px 12px',
              background: 'transparent',
              border: 'none',
              color: textPrimary,
              fontSize: '12px',
              fontWeight: 500,
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
              <Bell size={13} color="#2962FF" />
              <span>Add alert at {formatPrice(menuState.price)}</span>
            </span>
            <span style={{ fontSize: '10px', color: textMuted }}>Alt+A</span>
          </button>

          <div style={{ height: '1px', background: dividerColor, margin: '3px 0' }} />

          {/* 2. Primary Smart Limit Order */}
          <button
            type="button"
            role="menuitem"
            data-testid="price-axis-quick-order-primary"
            onClick={() => handleQuickOrder(primaryOrder.side, primaryOrder.type)}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = itemHoverBg;
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = 'transparent';
            }}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              padding: '7px 12px',
              background: 'transparent',
              border: 'none',
              color: textPrimary,
              fontSize: '12px',
              fontWeight: 500,
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
              {primaryOrder.side === 'BUY' ? (
                <TrendingUp size={13} color="#089981" />
              ) : (
                <TrendingDown size={13} color="#F23645" />
              )}
              <span>
                <strong style={{ color: primaryOrder.side === 'BUY' ? '#089981' : '#F23645' }}>
                  {primaryOrder.side === 'BUY' ? 'Buy' : 'Sell'}
                </strong>{' '}
                {orderQty} @ {formatPrice(menuState.price)}
              </span>
            </span>
            <span
              style={{
                fontSize: '10px',
                fontWeight: 600,
                padding: '1px 5px',
                borderRadius: '3px',
                background: isDark ? 'rgba(255,255,255,0.06)' : '#EEF1F6',
                color: textMuted,
              }}
            >
              {primaryOrder.type === 'LIMIT' ? 'Limit' : 'Stop'}
            </span>
          </button>

          {/* 3. Secondary Smart Stop / Opposite Limit Order */}
          <button
            type="button"
            role="menuitem"
            data-testid="price-axis-quick-order-secondary"
            onClick={() => handleQuickOrder(secondaryOrder.side, secondaryOrder.type)}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = itemHoverBg;
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = 'transparent';
            }}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              padding: '7px 12px',
              background: 'transparent',
              border: 'none',
              color: textPrimary,
              fontSize: '12px',
              fontWeight: 500,
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
              {secondaryOrder.side === 'BUY' ? (
                <TrendingUp size={13} color="#089981" />
              ) : (
                <TrendingDown size={13} color="#F23645" />
              )}
              <span>
                <strong style={{ color: secondaryOrder.side === 'BUY' ? '#089981' : '#F23645' }}>
                  {secondaryOrder.side === 'BUY' ? 'Buy' : 'Sell'}
                </strong>{' '}
                {orderQty} @ {formatPrice(menuState.price)}
              </span>
            </span>
            <span
              style={{
                fontSize: '10px',
                fontWeight: 600,
                padding: '1px 5px',
                borderRadius: '3px',
                background: isDark ? 'rgba(255,255,255,0.06)' : '#EEF1F6',
                color: textMuted,
              }}
            >
              {secondaryOrder.type === 'STOP' ? 'Stop' : 'Limit'}
            </span>
          </button>

          <div style={{ height: '1px', background: dividerColor, margin: '3px 0' }} />

          {/* 4. Draw Horizontal Line */}
          <button
            type="button"
            role="menuitem"
            data-testid="price-axis-quick-draw-hline"
            onClick={handleQuickHorizontalLine}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = itemHoverBg;
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = 'transparent';
            }}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              padding: '7px 12px',
              background: 'transparent',
              border: 'none',
              color: textPrimary,
              fontSize: '12px',
              fontWeight: 500,
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
              <Minus size={13} color={textMuted} />
              <span>Draw horizontal line at {formatPrice(menuState.price)}</span>
            </span>
          </button>
        </div>
      )}

      {feedback && (
        <div
          data-testid="price-axis-quick-feedback"
          style={{
            position: 'absolute',
            top: `${Math.max(plotBounds.top + 14, Math.min(plotBounds.top + plotBounds.height - 32, feedback.y - 12))}px`,
            left: useLeftAxis
              ? `${buttonLeftPx + 26}px`
              : `${Math.max(plotBounds.left + 8, buttonLeftPx - 252)}px`,
            maxWidth: '246px',
            padding: '5px 10px',
            borderRadius: '6px',
            background: feedback.ok
              ? 'rgba(8, 153, 129, 0.94)'
              : 'rgba(242, 54, 69, 0.94)',
            color: '#FFFFFF',
            fontSize: '11px',
            fontWeight: 600,
            boxShadow: '0 4px 14px rgba(0, 0, 0, 0.35)',
            zIndex: 49,
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {feedback.text}
        </div>
      )}
    </>
  );
};
