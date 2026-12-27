import React, { useEffect, useMemo, useState } from 'react';
import { ExternalLink, Loader2, TrendingDown, TrendingUp } from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { generateOptionCandles } from '../../services/trading/OptionPricingEngine';

export interface OptionContractMiniChartProps {
  contract: {
    symbol: string;
    strike: number;
    type: 'CALL' | 'PUT';
    price: number;
    iv?: number;
    delta?: number;
    gamma?: number;
    theta?: number;
    vega?: number;
  };
  underlyingPrice?: number;
  currencySymbol?: string;
  instrumentId?: string;
  provider?: string;
  isDark?: boolean;
  onOpenInMainTab: () => void;
}

interface MiniCandle {
  timeStr: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export const OptionContractMiniChart: React.FC<OptionContractMiniChartProps> = React.memo(({
  contract,
  underlyingPrice,
  currencySymbol = '$',
  instrumentId,
  provider,
  isDark = true,
  onOpenInMainTab,
}) => {
  const [activeTf, setActiveTf] = useState<'1m' | '5m' | '15m' | '1h'>('5m');
  const [hoveredCandle, setHoveredCandle] = useState<MiniCandle | null>(null);
  const [realCandlesEntry, setRealCandlesEntry] = useState<{
    symbol: string;
    tf: string;
    candles: MiniCandle[];
  } | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);

  const realCandles =
    realCandlesEntry &&
    realCandlesEntry.symbol === contract.symbol &&
    realCandlesEntry.tf === activeTf
      ? realCandlesEntry.candles
      : null;

  // Fetch real option candles from FYERS/CoinDCX/Deribit backend (limit: 50 hits backendClient seriesCache!)
  useEffect(() => {
    let cancelled = false;
    setRealCandlesEntry(null);
    setHoveredCandle(null);
    setIsLoading(true);

    const resolvedInstrumentId =
      instrumentId ||
      (provider?.toUpperCase() === 'COINDCX' ? `COINDCX:OPTIONS:${contract.symbol}` : undefined);

    backendClient
      .fetchCandles({
        ...(resolvedInstrumentId ? { instrumentId: resolvedInstrumentId } : {}),
        symbol: contract.symbol,
        timeframe: activeTf,
        limit: 50,
      })
      .then((res) => {
        if (cancelled) return;
        if (res?.candles && res.candles.length > 0) {
          const mapped: MiniCandle[] = res.candles.slice(-30).map((c) => {
            const d = new Date(c.openTimeMs);
            const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
            return {
              timeStr,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume,
            };
          });
          setRealCandlesEntry({ symbol: contract.symbol, tf: activeTf, candles: mapped });
        } else {
          setRealCandlesEntry(null);
        }
      })
      .catch(() => {
        if (!cancelled) setRealCandlesEntry(null);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [contract.symbol, instrumentId, provider, activeTf]);

  const prevSymbolRef = React.useRef<string>(contract.symbol);
  const initialPriceRef = React.useRef<number>(contract.price);
  // Sync initial price anchor synchronously during render when contract switches so fallback never anchors to previous contract!
  if (prevSymbolRef.current !== contract.symbol) {
    prevSymbolRef.current = contract.symbol;
    initialPriceRef.current = contract.price;
  }

  // Analytical Black-Scholes fallback ONLY computed when realCandles are unavailable (zero wasted BS calls on ticks!)
  const fallbackCandles: MiniCandle[] = useMemo(() => {
    if (realCandles && realCandles.length > 0) return [];
    const generated = generateOptionCandles({
      symbol: contract.symbol,
      timeframe: activeTf,
      limit: 30,
      basePrice: initialPriceRef.current > 0 ? initialPriceRef.current : contract.price,
      iv: contract.iv,
      strikeOverride: contract.strike,
      optionTypeOverride: contract.type,
    });
    return generated.map((c) => {
      const d = new Date(c.openTimeMs);
      const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      return {
        timeStr,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
      };
    });
  }, [realCandles, contract.symbol, contract.iv, activeTf]);

  const rawCandles = realCandles && realCandles.length > 0 ? realCandles : fallbackCandles;
  const candles = useMemo(() => {
    if (!rawCandles || rawCandles.length === 0) return rawCandles;
    if (typeof contract.price === 'number' && Number.isFinite(contract.price) && contract.price > 0) {
      const copy = [...rawCandles];
      const lastIdx = copy.length - 1;
      const last = { ...copy[lastIdx] };
      last.close = contract.price;
      last.high = Math.max(last.high, contract.price);
      last.low = Math.min(last.low, contract.price);
      copy[lastIdx] = last;
      return copy;
    }
    return rawCandles;
  }, [rawCandles, contract.price]);

  const { minPrice, maxPrice } = useMemo(() => {
    if (candles.length === 0) return { minPrice: 0, maxPrice: 1 };
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      if (c.low < lo) lo = c.low;
      if (c.high > hi) hi = c.high;
    }
    return {
      minPrice: (Number.isFinite(lo) ? lo : 0) * 0.995,
      maxPrice: (Number.isFinite(hi) ? hi : 1) * 1.005,
    };
  }, [candles]);
  const priceRange = maxPrice - minPrice || 1;

  const width = 310;
  const height = 140;
  const paddingBottom = 22;
  const chartHeight = height - paddingBottom;
  const candleWidth = width / Math.max(1, candles.length);

  const isCall = contract.type === 'CALL';
  const safeContractPrice = typeof contract.price === 'number' && Number.isFinite(contract.price) ? contract.price : 0;
  const priceChange = candles.length > 1 ? safeContractPrice - candles[0].open : 0;
  const priceChangePct = candles[0]?.open > 0 && Number.isFinite(priceChange) ? (priceChange / candles[0].open) * 100 : 0;
  const isUp = priceChange >= 0;

  const formatPrice = (p: number | undefined | null) => {
    if (typeof p !== 'number' || !Number.isFinite(p)) return '--';
    return p >= 100 ? p.toFixed(2) : p >= 1 ? p.toFixed(2) : p.toFixed(4);
  };

  return (
    <div
      className="option-contract-mini-chart"
      data-testid="option-contract-mini-chart"
      style={{
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: isDark ? '#141824' : '#f8fafc',
        border: `1px solid ${isDark ? '#262d3d' : '#e2e8f0'}`,
        borderRadius: '8px',
        padding: '10px',
        gap: '8px',
        userSelect: 'none',
      }}
    >
      {/* Top Header & Open in Main Chart Tab Button */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span
              style={{
                fontSize: '10px',
                fontWeight: 600,
                padding: '1px 5px',
                borderRadius: '3px',
                backgroundColor: isCall ? 'rgba(8, 153, 129, 0.16)' : 'rgba(242, 54, 69, 0.16)',
                color: isCall ? '#089981' : '#f23645',
              }}
            >
              {contract.type}
            </span>
            <span style={{ fontSize: '13px', fontWeight: 600, color: isDark ? '#ffffff' : '#0f172a' }}>
              {currencySymbol}{formatPrice(contract.price)}
            </span>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
                fontSize: '10.5px',
                fontWeight: 600,
                color: isUp ? '#22c55e' : '#ef4444',
              }}
            >
              {isUp ? <TrendingUp size={11} /> : <TrendingDown size={11} />}
              {isUp ? '+' : ''}{priceChangePct.toFixed(2)}%
            </span>
          </div>

          <div style={{ fontSize: '10px', color: isDark ? '#94a3b8' : '#64748b', marginTop: '2px' }}>
            Strike: <strong>{currencySymbol}{contract.strike}</strong> {underlyingPrice ? `· Spot: ${currencySymbol}${formatPrice(underlyingPrice)}` : ''}
          </div>
        </div>

        {/* Prominent Action: Open in Main Chart Tab */}
        <button
          type="button"
          data-testid="opt-open-main-chart-btn"
          onClick={onOpenInMainTab}
          title="Open this Option Contract in a full Top Chart Workspace Tab"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
            backgroundColor: '#2962ff',
            color: '#ffffff',
            border: 'none',
            borderRadius: '5px',
            padding: '5px 8px',
            fontSize: '11px',
            fontWeight: 600,
            cursor: 'pointer',
            boxShadow: '0 2px 6px rgba(41, 98, 255, 0.35)',
            whiteSpace: 'nowrap',
          }}
        >
          <ExternalLink size={12} />
          <span>Open Chart Tab</span>
        </button>
      </div>

      {/* Greeks Micro-Ribbon */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, 1fr)',
          backgroundColor: isDark ? '#0f131c' : '#ffffff',
          borderRadius: '4px',
          padding: '4px 6px',
          fontSize: '10px',
          border: `1px solid ${isDark ? '#232936' : '#e2e8f0'}`,
          textAlign: 'center',
        }}
      >
        <div>
          <span style={{ color: isDark ? '#64748b' : '#94a3b8' }}>Delta: </span>
          <span style={{ fontWeight: 600, color: '#089981' }}>
            {typeof contract.delta === 'number' && Number.isFinite(contract.delta) ? contract.delta.toFixed(3) : '—'}
          </span>
        </div>
        <div>
          <span style={{ color: isDark ? '#64748b' : '#94a3b8' }}>Theta: </span>
          <span style={{ fontWeight: 600, color: '#f23645' }}>
            {typeof contract.theta === 'number' && Number.isFinite(contract.theta) ? contract.theta.toFixed(2) : '—'}
          </span>
        </div>
        <div>
          <span style={{ color: isDark ? '#64748b' : '#94a3b8' }}>Gamma: </span>
          <span style={{ fontWeight: 600, color: '#f59e0b' }}>
            {typeof contract.gamma === 'number' && Number.isFinite(contract.gamma) ? contract.gamma.toFixed(4) : '—'}
          </span>
        </div>
        <div>
          <span style={{ color: isDark ? '#64748b' : '#94a3b8' }}>IV: </span>
          <span style={{ fontWeight: 600, color: '#38bdf8' }}>
            {typeof contract.iv === 'number' && Number.isFinite(contract.iv) && contract.iv > 0 ? `${contract.iv.toFixed(1)}%` : '—'}
          </span>
        </div>
      </div>

      {/* Timeframe Selector */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
          {(['1m', '5m', '15m', '1h'] as const).map((tf) => (
            <button
              key={tf}
              type="button"
              data-testid={`opt-tf-btn-${tf}`}
              onClick={() => setActiveTf(tf)}
              style={{
                background: activeTf === tf ? '#2962ff' : 'transparent',
                color: activeTf === tf ? '#ffffff' : (isDark ? '#94a3b8' : '#64748b'),
                border: 'none',
                borderRadius: '3px',
                padding: '1px 6px',
                fontSize: '10px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {tf}
            </button>
          ))}
          {isLoading && (
            <Loader2 size={11} style={{ color: '#2962ff', animation: 'spin 1s linear infinite' }} />
          )}
        </div>

        {/* Hovered or Latest Price / Time HUD */}
        {hoveredCandle ? (
          <div style={{ fontSize: '10px', color: isDark ? '#cbd5e1' : '#334155' }}>
            <span>{hoveredCandle.timeStr}</span>: C: <strong>{currencySymbol}{formatPrice(hoveredCandle.close)}</strong>
          </div>
        ) : candles.length > 0 ? (
          <div style={{ fontSize: '10px', color: isDark ? '#cbd5e1' : '#334155' }}>
            <span>Latest</span>: C: <strong>{currencySymbol}{formatPrice(candles[candles.length - 1].close)}</strong>
          </div>
        ) : null}
      </div>

      {/* Interactive Candlestick SVG Chart Canvas */}
      <div
        style={{
          position: 'relative',
          width: '100%',
          height: `${height}px`,
          backgroundColor: isDark ? '#0b0e14' : '#ffffff',
          borderRadius: '5px',
          overflow: 'hidden',
          border: `1px solid ${isDark ? '#1f2533' : '#e2e8f0'}`,
        }}
      >
        <svg
          width="100%"
          height="100%"
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          onMouseLeave={() => setHoveredCandle(null)}
          style={{ display: 'block' }}
        >
          {/* Price Gridlines */}
          <line x1={0} y1={chartHeight * 0.25} x2={width} y2={chartHeight * 0.25} stroke={isDark ? '#1a202c' : '#f1f5f9'} strokeWidth={1} />
          <line x1={0} y1={chartHeight * 0.5} x2={width} y2={chartHeight * 0.5} stroke={isDark ? '#1a202c' : '#f1f5f9'} strokeWidth={1} />
          <line x1={0} y1={chartHeight * 0.75} x2={width} y2={chartHeight * 0.75} stroke={isDark ? '#1a202c' : '#f1f5f9'} strokeWidth={1} />

          {/* Candlestick Bars */}
          {candles.map((c, i) => {
            const x = i * candleWidth + candleWidth / 2;
            const candleUp = c.close >= c.open;
            const color = candleUp ? '#22c55e' : '#ef4444';

            const yHigh = chartHeight - ((c.high - minPrice) / priceRange) * chartHeight;
            const yLow = chartHeight - ((c.low - minPrice) / priceRange) * chartHeight;
            const yOpen = chartHeight - ((c.open - minPrice) / priceRange) * chartHeight;
            const yClose = chartHeight - ((c.close - minPrice) / priceRange) * chartHeight;

            const bodyTop = Math.min(yOpen, yClose);
            const bodyHeight = Math.max(1.5, Math.abs(yClose - yOpen));
            const barW = Math.max(2, candleWidth - 2);

            return (
              <g
                key={i}
                onMouseEnter={() => setHoveredCandle(c)}
                style={{ cursor: 'crosshair' }}
              >
                {/* Wick */}
                <line x1={x} y1={yHigh} x2={x} y2={yLow} stroke={color} strokeWidth={1} />
                {/* Body */}
                <rect
                  x={x - barW / 2}
                  y={bodyTop}
                  width={barW}
                  height={bodyHeight}
                  fill={color}
                  stroke={color}
                  strokeWidth={0.5}
                />
              </g>
            );
          })}

          {/* Current LTP Horizontal Reference Line */}
          {(() => {
            const refPrice =
              typeof contract.price === 'number' && Number.isFinite(contract.price) && contract.price > 0
                ? contract.price
                : candles.length > 0
                  ? candles[candles.length - 1].close
                  : minPrice;
            const currentY = chartHeight - ((refPrice - minPrice) / priceRange) * chartHeight;
            return (
              <line
                x1={0}
                y1={currentY}
                x2={width}
                y2={currentY}
                stroke={isCall ? '#089981' : '#f23645'}
                strokeWidth={1}
                strokeDasharray="3 3"
                opacity={0.8}
              />
            );
          })()}
        </svg>

        {/* Right Edge Current Price Tag */}
        <div
          style={{
            position: 'absolute',
            right: '2px',
            bottom: '2px',
            fontSize: '9px',
            fontFamily: 'var(--font-ui)',
            color: isDark ? '#64748b' : '#94a3b8',
            backgroundColor: isDark ? 'rgba(11, 14, 20, 0.8)' : 'rgba(255, 255, 255, 0.8)',
            padding: '1px 3px',
            borderRadius: '2px',
          }}
        >
          LTP: {currencySymbol}{formatPrice(contract.price)}
        </div>
      </div>
    </div>
  );
});
