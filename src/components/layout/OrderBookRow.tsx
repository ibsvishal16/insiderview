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
  showProColumns?: boolean;
  pullStackDelta?: number;
  tradedVolume?: number;
  tradedBuyVolume?: number;
  tradedSellVolume?: number;
  maxTradedVolume?: number;
  icebergInfo?: {
    reloadCount: number;
    executedQty: number;
    isActive: boolean;
  } | null;
  workingOrder?: {
    id: string;
    side: 'BUY' | 'SELL';
    qty: number;
    queueAhead?: number | null;
    orderType?: string;
  } | null;
  onRowClick?: (price: number, side: 'bid' | 'ask', event?: React.MouseEvent) => void;
  onCancelOrder?: (orderId: string) => void;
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

const ROW_CONTAINER_PRO_STYLE: React.CSSProperties = {
  ...ROW_CONTAINER_STYLE,
  gridTemplateColumns: '1.25fr 0.72fr 0.85fr 0.85fr 0.85fr',
  padding: '3px 10px',
};

const DEPTH_BAR_BASE_STYLE: React.CSSProperties = {
  position: 'absolute',
  top: 0,
  bottom: 0,
  right: 0,
  pointerEvents: 'none',
};

const PRICE_SPAN_BASE_STYLE: React.CSSProperties = {
  fontWeight: 600,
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
    prev.testId === next.testId &&
    Boolean(prev.showProColumns) === Boolean(next.showProColumns) &&
    (prev.pullStackDelta ?? 0) === (next.pullStackDelta ?? 0) &&
    (prev.tradedVolume ?? 0) === (next.tradedVolume ?? 0) &&
    (prev.tradedBuyVolume ?? 0) === (next.tradedBuyVolume ?? 0) &&
    (prev.tradedSellVolume ?? 0) === (next.tradedSellVolume ?? 0) &&
    (prev.maxTradedVolume ?? 1) === (next.maxTradedVolume ?? 1) &&
    Boolean(prev.icebergInfo?.isActive) === Boolean(next.icebergInfo?.isActive) &&
    (prev.icebergInfo?.reloadCount ?? 0) === (next.icebergInfo?.reloadCount ?? 0) &&
    (prev.icebergInfo?.executedQty ?? 0) === (next.icebergInfo?.executedQty ?? 0) &&
    prev.workingOrder?.id === next.workingOrder?.id &&
    prev.workingOrder?.qty === next.workingOrder?.qty &&
    prev.workingOrder?.side === next.workingOrder?.side &&
    prev.workingOrder?.orderType === next.workingOrder?.orderType &&
    (prev.workingOrder?.queueAhead ?? -1) === (next.workingOrder?.queueAhead ?? -1) &&
    prev.onRowClick === next.onRowClick &&
    prev.onCancelOrder === next.onCancelOrder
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
  showProColumns = false,
  pullStackDelta = 0,
  tradedVolume = 0,
  tradedBuyVolume = 0,
  tradedSellVolume = 0,
  maxTradedVolume = 1,
  icebergInfo = null,
  workingOrder,
  onRowClick,
  onCancelOrder,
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

  const hasPullStack = Math.abs(pullStackDelta) >= 1e-6;
  const pullStackText = hasPullStack
    ? `${pullStackDelta > 0 ? '+' : ''}${formatOrderBookNumber(pullStackDelta, Math.min(2, qtyPrecision))}`
    : '·';
  const pullStackColor =
    pullStackDelta > 1e-6 ? '#10b981' : pullStackDelta < -1e-6 ? '#f59e0b' : subTextColor;

  const hasTradedVol = tradedVolume > 1e-8;
  const tradedVolPct = hasTradedVol
    ? Math.min(100, Math.round((tradedVolume / Math.max(1e-8, maxTradedVolume)) * 100))
    : 0;
  const tradedVolColor = tradedBuyVolume >= tradedSellVolume ? '#10b981' : '#f43f5e';

  return (
    <div
      data-testid={testId}
      style={{
        ...(showProColumns ? ROW_CONTAINER_PRO_STYLE : ROW_CONTAINER_STYLE),
        cursor: onRowClick ? 'pointer' : 'default',
        userSelect: 'none',
      }}
      onClick={(e) => onRowClick?.(price, side, e)}
      title={
        onRowClick
          ? `Click: Limit ${side === 'bid' ? 'BUY' : 'SELL'} · Shift+Click: Stop ${side === 'ask' ? 'BUY' : 'SELL'} @ ${formatOrderBookNumber(price, pricePrecision)}`
          : undefined
      }
    >
      {/* Horizontal Depth Bar */}
      <div
        style={{
          ...DEPTH_BAR_BASE_STYLE,
          width: `${barWidthPct}%`,
          background: barBgColor,
        }}
      />
      {/* Price + Working Order Badge */}
      <span
        style={{
          ...PRICE_SPAN_BASE_STYLE,
          color: sideColor,
          display: 'flex',
          alignItems: 'center',
          gap: 4,
        }}
      >
        <span>{formatOrderBookNumber(price, pricePrecision)}</span>
        {icebergInfo?.isActive && (
          <span
            data-testid={`orderbook-iceberg-${testId}`}
            title={`Hidden Iceberg Reload Detected · ${icebergInfo.reloadCount} reloads · ${formatOrderBookNumber(icebergInfo.executedQty, Math.min(2, qtyPrecision))} filled`}
            style={{
              fontSize: '8.5px',
              padding: '0 4px',
              borderRadius: '3px',
              fontWeight: 700,
              background: 'rgba(6, 182, 212, 0.2)',
              color: '#22D3EE',
              border: '1px solid rgba(34, 211, 238, 0.55)',
              lineHeight: '13px',
              zIndex: 2,
            }}
          >
            ICE ×{Math.max(1, icebergInfo.reloadCount)}
          </span>
        )}
        {workingOrder && (
          <span
            data-testid={`orderbook-working-order-tag-${workingOrder.id}`}
            style={{
              fontSize: '9px',
              padding: '0 4px',
              borderRadius: '2px',
              fontWeight: 600,
              background:
                workingOrder.side === 'BUY'
                  ? 'rgba(34, 197, 94, 0.25)'
                  : 'rgba(239, 68, 68, 0.25)',
              color: workingOrder.side === 'BUY' ? '#22C55E' : '#EF4444',
              border: `1px solid ${
                workingOrder.side === 'BUY' ? '#22C55E' : '#EF4444'
              }`,
              cursor: 'pointer',
              zIndex: 3,
            }}
            onClick={(e) => {
              e.stopPropagation();
              onCancelOrder?.(workingOrder.id);
            }}
            title={
              workingOrder.queueAhead !== null && workingOrder.queueAhead !== undefined
                ? `Click to cancel · Est. Queue Ahead: ${formatOrderBookNumber(workingOrder.queueAhead, Math.min(2, qtyPrecision))}`
                : 'Click to cancel working order'
            }
          >
            {workingOrder.orderType === 'STOP' ? 'STP ' : ''}
            {workingOrder.qty}
            {workingOrder.queueAhead !== null && workingOrder.queueAhead !== undefined && workingOrder.queueAhead > 0
              ? ` · Q:${formatOrderBookNumber(workingOrder.queueAhead, Math.min(1, qtyPrecision))}`
              : ''}{' '}
            ✕
          </span>
        )}
      </span>
      {/* Pulling / Stacking Delta Column */}
      {showProColumns && (
        <span
          data-testid={`orderbook-pullstack-${testId}`}
          style={{
            textAlign: 'right',
            color: pullStackColor,
            fontSize: 10,
            zIndex: 1,
          }}
        >
          {pullStackText}
        </span>
      )}
      {/* Quantity / Size */}
      <span style={{ ...QUANTITY_SPAN_BASE_STYLE, color: textColor }}>
        {formatOrderBookNumber(quantity, qtyPrecision)}
      </span>
      {/* Traded Volume at Price Column */}
      {showProColumns && (
        <span
          data-testid={`orderbook-tradedvol-${testId}`}
          style={{
            position: 'relative',
            textAlign: 'right',
            color: hasTradedVol ? tradedVolColor : subTextColor,
            fontSize: 10,
            zIndex: 1,
            paddingRight: 2,
          }}
          title={
            hasTradedVol
              ? `Buy: ${formatOrderBookNumber(tradedBuyVolume, qtyPrecision)} | Sell: ${formatOrderBookNumber(tradedSellVolume, qtyPrecision)}`
              : 'Executed volume at price'
          }
        >
          {hasTradedVol && (
            <span
              style={{
                position: 'absolute',
                top: 1,
                bottom: 1,
                right: 0,
                width: `${tradedVolPct}%`,
                background:
                  tradedBuyVolume >= tradedSellVolume
                    ? 'rgba(16, 185, 129, 0.20)'
                    : 'rgba(244, 63, 94, 0.20)',
                borderRadius: 2,
                pointerEvents: 'none',
              }}
            />
          )}
          <span style={{ position: 'relative', zIndex: 1 }}>
            {hasTradedVol ? formatOrderBookNumber(tradedVolume, Math.min(2, qtyPrecision)) : '·'}
          </span>
        </span>
      )}
      {/* Cumulative Total */}
      <span style={{ ...TOTAL_SPAN_BASE_STYLE, color: subTextColor }}>
        {formatOrderBookNumber(total, qtyPrecision)}
      </span>
    </div>
  );
};

export const OrderBookRow = React.memo(OrderBookRowComponent, areOrderBookRowPropsEqual);
