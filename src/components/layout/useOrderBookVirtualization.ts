import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export interface UseOrderBookVirtualizationOptions {
  totalAsks: number;
  totalBids: number;
  ladderRef: React.RefObject<HTMLDivElement | null>;
  spreadRef: React.RefObject<HTMLDivElement | null>;
  rowHeight?: number;
  spreadHeight?: number;
  overscan?: number;
  enabled?: boolean;
  forcedViewportHeight?: number;
  forcedScrollTop?: number;
}

export interface OrderBookVirtualWindow {
  askStartIndex: number;
  askEndIndex: number;
  bidStartIndex: number;
  bidEndIndex: number;
  topAskSpacer: number;
  bottomAskSpacer: number;
  topBidSpacer: number;
  bottomBidSpacer: number;
  isVirtualized: boolean;
  viewportHeight: number;
  scrollTop: number;
  renderedRowCount: number;
  totalRowCount: number;
  setScrollPosition: (scrollTop: number) => void;
}

export const ORDERBOOK_ROW_HEIGHT = 22;
export const ORDERBOOK_SPREAD_HEIGHT = 36;
export const ORDERBOOK_OVERSCAN = 4;

export function useOrderBookVirtualization({
  totalAsks,
  totalBids,
  ladderRef,
  spreadRef,
  rowHeight = ORDERBOOK_ROW_HEIGHT,
  spreadHeight = ORDERBOOK_SPREAD_HEIGHT,
  overscan = ORDERBOOK_OVERSCAN,
  enabled = true,
  forcedViewportHeight,
  forcedScrollTop,
}: UseOrderBookVirtualizationOptions): OrderBookVirtualWindow {
  const initialCenteredScroll = useMemo(() => {
    if (totalAsks <= 0) return 0;
    const h = (forcedViewportHeight !== undefined ? forcedViewportHeight : ladderRef.current?.clientHeight) || 500;
    return Math.max(0, totalAsks * rowHeight - h / 2 + 16);
  }, [totalAsks, rowHeight, forcedViewportHeight, ladderRef]);

  const [scrollTop, setScrollTop] = useState<number>(() => {
    if (forcedScrollTop !== undefined) return forcedScrollTop;
    if (ladderRef.current && ladderRef.current.scrollTop > 0) return ladderRef.current.scrollTop;
    return initialCenteredScroll;
  });

  const [viewportHeight, setViewportHeight] = useState<number>(() => {
    if (forcedViewportHeight !== undefined) return forcedViewportHeight;
    return ladderRef.current?.clientHeight || 0;
  });

  const rafIdRef = useRef<number | null>(null);

  // Sync forced props if passed
  useEffect(() => {
    if (forcedScrollTop !== undefined) {
      setScrollTop(forcedScrollTop);
    }
  }, [forcedScrollTop]);

  useEffect(() => {
    if (forcedViewportHeight !== undefined) {
      setViewportHeight(forcedViewportHeight);
    }
  }, [forcedViewportHeight]);

  // Measure viewport height via ResizeObserver or clientHeight
  useEffect(() => {
    if (forcedViewportHeight !== undefined) return;
    const el = ladderRef.current;
    if (!el) return;

    const measure = () => {
      const h = el.clientHeight;
      if (h > 0) {
        setViewportHeight(h);
      }
    };

    measure();

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const h = entry.contentRect.height;
          if (h > 0) {
            setViewportHeight(h);
          }
        }
      });
      ro.observe(el);
      return () => {
        ro.disconnect();
      };
    } else {
      window.addEventListener('resize', measure);
      return () => {
        window.removeEventListener('resize', measure);
      };
    }
  }, [ladderRef, forcedViewportHeight]);

  // Scroll listener with requestAnimationFrame throttling for smooth 120 FPS scrolling
  const handleScroll = useCallback(() => {
    if (forcedScrollTop !== undefined) return;
    if (!ladderRef.current) return;
    const currentScrollTop = ladderRef.current.scrollTop;

    if (rafIdRef.current !== null) return;
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null;
      setScrollTop(currentScrollTop);
    });
  }, [ladderRef, forcedScrollTop]);

  useEffect(() => {
    const el = ladderRef.current;
    if (!el) return;

    el.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', handleScroll);
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [ladderRef, handleScroll]);

  const setScrollPosition = useCallback((newScrollTop: number) => {
    setScrollTop(newScrollTop);
  }, []);

  // Compute virtual window
  const windowResult = useMemo<OrderBookVirtualWindow>(() => {
    const totalRowCount = totalAsks + totalBids;
    const effectiveViewportHeight = forcedViewportHeight !== undefined ? forcedViewportHeight : viewportHeight;
    let effectiveScrollTop = forcedScrollTop !== undefined ? forcedScrollTop : scrollTop;
    if (forcedScrollTop === undefined && effectiveScrollTop === 0 && initialCenteredScroll > 0) {
      effectiveScrollTop = initialCenteredScroll;
    }

    // Check if virtualization should be bypassed (e.g. headless jsdom test with 0 height or disabled)
    const isGloballyDisabled =
      typeof window !== 'undefined' && Boolean((window as any).__DISABLE_ORDERBOOK_VIRTUALIZATION__);

    if (!enabled || isGloballyDisabled || effectiveViewportHeight <= 0) {
      return {
        askStartIndex: 0,
        askEndIndex: totalAsks,
        bidStartIndex: 0,
        bidEndIndex: totalBids,
        topAskSpacer: 0,
        bottomAskSpacer: 0,
        topBidSpacer: 0,
        bottomBidSpacer: 0,
        isVirtualized: false,
        viewportHeight: effectiveViewportHeight,
        scrollTop: effectiveScrollTop,
        renderedRowCount: totalRowCount,
        totalRowCount,
        setScrollPosition,
      };
    }

    const actualSpreadH = spreadRef.current?.offsetHeight || spreadHeight;
    const asksTotalHeight = totalAsks * rowHeight;
    const bidsOriginY = asksTotalHeight + actualSpreadH;

    const yStart = effectiveScrollTop;
    const yEnd = effectiveScrollTop + effectiveViewportHeight;

    // 1. Asks Virtualization (occupies [0, asksTotalHeight])
    let askStart = 0;
    let askEnd = 0;

    if (totalAsks > 0 && yStart < asksTotalHeight) {
      const rawStart = Math.floor(Math.max(0, yStart) / rowHeight);
      const rawEnd = Math.ceil(Math.min(asksTotalHeight, yEnd) / rowHeight);

      askStart = Math.max(0, rawStart - overscan);
      askEnd = Math.min(totalAsks, rawEnd + overscan);
    }

    const topAskSpacer = askStart * rowHeight;
    const bottomAskSpacer = Math.max(0, (totalAsks - askEnd) * rowHeight);

    // 2. Bids Virtualization (occupies [bidsOriginY, bidsOriginY + totalBids * rowHeight])
    let bidStart = 0;
    let bidEnd = 0;

    const bidsTotalHeight = totalBids * rowHeight;
    const yBidsRelativeStart = yStart - bidsOriginY;
    const yBidsRelativeEnd = yEnd - bidsOriginY;

    if (totalBids > 0 && yBidsRelativeEnd > 0) {
      const rawStart = Math.floor(Math.max(0, yBidsRelativeStart) / rowHeight);
      const rawEnd = Math.ceil(Math.min(bidsTotalHeight, Math.max(0, yBidsRelativeEnd)) / rowHeight);

      bidStart = Math.max(0, rawStart - overscan);
      bidEnd = Math.min(totalBids, rawEnd + overscan);
    }

    const topBidSpacer = bidStart * rowHeight;
    const bottomBidSpacer = Math.max(0, (totalBids - bidEnd) * rowHeight);

    const renderedRowCount = (askEnd - askStart) + (bidEnd - bidStart);

    return {
      askStartIndex: askStart,
      askEndIndex: askEnd,
      bidStartIndex: bidStart,
      bidEndIndex: bidEnd,
      topAskSpacer,
      bottomAskSpacer,
      topBidSpacer,
      bottomBidSpacer,
      isVirtualized: true,
      viewportHeight: effectiveViewportHeight,
      scrollTop: effectiveScrollTop,
      renderedRowCount,
      totalRowCount,
      setScrollPosition,
    };
  }, [
    enabled,
    viewportHeight,
    scrollTop,
    forcedViewportHeight,
    forcedScrollTop,
    initialCenteredScroll,
    totalAsks,
    totalBids,
    rowHeight,
    spreadHeight,
    overscan,
    spreadRef,
    setScrollPosition,
  ]);

  return windowResult;
}
