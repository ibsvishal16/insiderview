import React from 'react';
import { formatOrderBookNumber } from '../../utils/orderBookFormatCache';

export interface OrderBookRowProps {
  side: 'bid' | 'ask';
  price: number;
  quantity: number;
  total: number;
  barWidthPct: number;
  pricePrecision: number;
  qtyPrecision: number;
  textColor: string;
  subTextColor: string;
  sideColor: string;
  barBgColor: string;
  testId: string;
}

const ROW_CONTAINER_STYLE: React.CSSProperties = {
  position: 'relative',
  display: 'grid',
  gridTemplateColumns: '1fr 1fr 1fr',
  padding: '3px 12px',
  fontSize: 11,
  fontVariantNumeric: 'tabular-nums',
  lineHeight: '16px',
};

const DEPTH_BAR_BASE_STYLE: React.CSSProperties = {
  position: 'absolute',
  top: 0,
  bottom: 0,
  right: 0,
  pointerEvents: 'none',
};

const PRICE_SPAN_BASE_STYLE: React.CSSProperties = {
  fontWeight: 500,
  zIndex: 1,
};

const QUANTITY_SPAN_BASE_STYLE: React.CSSProperties = {
  textAlign: 'right',
  zIndex: 1,
};

const TOTAL_SPAN_BASE_STYLE: React.CSSProperties = {
  textAlign: 'right',
  zIndex: 1,
};

export function areOrderBookRowPropsEqual(
  prev: OrderBookRowProps,
  next: OrderBookRowProps
): boolean {
  return (
    prev.side === next.side &&
    prev.price === next.price &&
    prev.quantity === next.quantity &&
    prev.total === next.total &&
    prev.barWidthPct === next.barWidthPct &&
    prev.pricePrecision === next.pricePrecision &&
    prev.qtyPrecision === next.qtyPrecision &&
    prev.sideColor === next.sideColor &&
    prev.barBgColor === next.barBgColor &&
    prev.textColor === next.textColor &&
    prev.subTextColor === next.subTextColor &&
    prev.testId === next.testId
  );
}

const OrderBookRowComponent: React.FC<OrderBookRowProps> = ({
  side,
  price,
  quantity,
  total,
  barWidthPct,
  pricePrecision,
  qtyPrecision,
  textColor,
  subTextColor,
  sideColor,
  barBgColor,
  testId,
}) => {
  // Diagnostic instrumentation for OPT-01 render count tracking
  if (typeof window !== 'undefined') {
    const g = window as any;
    if (!g.__orderBookRowRenderCounts) {
      g.__orderBookRowRenderCounts = {
        totalRenders: 0,
        bySide: { ask: 0, bid: 0 },
        byTestId: {},
      };
    }
    g.__orderBookRowRenderCounts.totalRenders++;
    g.__orderBookRowRenderCounts.bySide[side]++;
    g.__orderBookRowRenderCounts.byTestId[testId] =
      (g.__orderBookRowRenderCounts.byTestId[testId] || 0) + 1;
  }

  return (
    <div data-testid={testId} style={ROW_CONTAINER_STYLE}>
      {/* Horizontal Depth Bar */}
      <div
        style={{
          ...DEPTH_BAR_BASE_STYLE,
          width: `${barWidthPct}%`,
          background: barBgColor,
        }}
      />
      {/* Price */}
      <span style={{ ...PRICE_SPAN_BASE_STYLE, color: sideColor }}>
        {formatOrderBookNumber(price, pricePrecision)}
      </span>
      {/* Quantity / Size */}
      <span style={{ ...QUANTITY_SPAN_BASE_STYLE, color: textColor }}>
        {formatOrderBookNumber(quantity, qtyPrecision)}
      </span>
      {/* Cumulative Total */}
      <span style={{ ...TOTAL_SPAN_BASE_STYLE, color: subTextColor }}>
        {formatOrderBookNumber(total, qtyPrecision)}
      </span>
    </div>
  );
};

export const OrderBookRow = React.memo(OrderBookRowComponent, areOrderBookRowPropsEqual);
