import React, {
  forwardRef,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { useAppStore } from '../../store/useAppStore';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import type { CanonicalCandle } from '../../types/market';

export interface TradingSessionsOverlayHandle {
  syncNow: (useFlushSync?: boolean) => void;
}

interface TradingSessionsOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  candles: CanonicalCandle[];
  svgTick: number;
}

interface SessionDef {
  id: 'TOKYO' | 'LONDON' | 'NEWYORK';
  label: string;
  startHourUtc: number;
  endHourUtc: number;
  color: string;
}

interface SessionBox {
  key: string;
  session: SessionDef;
  timesSec: number[];
  high: number;
  low: number;
}

function isHourInSession(hour: number, startHour: number, endHour: number): boolean {
  if (startHour === endHour) return true;
  if (startHour < endHour) {
    return hour >= startHour && hour < endHour;
  }
  return hour >= startHour || hour < endHour;
}

export const TradingSessionsOverlay = forwardRef<
  TradingSessionsOverlayHandle,
  TradingSessionsOverlayProps
>(function TradingSessionsOverlay({ controllerRef, plotBounds, candles, svgTick }, ref) {
  const chartSettings = useAppStore((s) => s.chartSettings);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);

  const showMaster = Boolean(chartSettings.showTradingSessions);
  const showTokyo = chartSettings.showTokyoSession ?? true;
  const showLondon = chartSettings.showLondonSession ?? true;
  const showNewYork = chartSettings.showNewYorkSession ?? true;
  const showBorders = chartSettings.showSessionBorders ?? true;
  const showHighLow = chartSettings.showSessionHighLow ?? true;

  const tokyoColor = chartSettings.tokyoSessionColor || '#00E5FF';
  const londonColor = chartSettings.londonSessionColor || '#2962FF';
  const newYorkColor = chartSettings.newYorkSessionColor || '#F59E0B';

  const tokyoStart = chartSettings.tokyoStartHourUtc ?? 0;
  const tokyoEnd = chartSettings.tokyoEndHourUtc ?? 9;
  const londonStart = chartSettings.londonStartHourUtc ?? 7;
  const londonEnd = chartSettings.londonEndHourUtc ?? 16;
  const nyStart = chartSettings.newYorkStartHourUtc ?? 12;
  const nyEnd = chartSettings.newYorkEndHourUtc ?? 21;

  const isIntradayTf =
    activeTimeframe !== '1D' && activeTimeframe !== '1W' && activeTimeframe !== '1M';

  const sessionBoxes = useMemo(() => {
    if (!showMaster || !isIntradayTf || candles.length < 2) return [];

    const enabledSessions: SessionDef[] = [];
    if (showTokyo) {
      enabledSessions.push({ id: 'TOKYO', label: 'TOKYO', startHourUtc: tokyoStart, endHourUtc: tokyoEnd, color: tokyoColor });
    }
    if (showLondon) {
      enabledSessions.push({ id: 'LONDON', label: 'LONDON', startHourUtc: londonStart, endHourUtc: londonEnd, color: londonColor });
    }
    if (showNewYork) {
      enabledSessions.push({ id: 'NEWYORK', label: 'NEW YORK', startHourUtc: nyStart, endHourUtc: nyEnd, color: newYorkColor });
    }
    if (enabledSessions.length === 0) return [];

    const recent = candles.slice(-600);
    const boxMap = new Map<string, SessionBox>();

    for (const c of recent) {
      const timeMs = Number(c.openTimeMs);
      if (!Number.isFinite(timeMs) || timeMs <= 0) continue;
      const d = new Date(timeMs);
      const utcHour = d.getUTCHours();
      const timeSec = Math.floor(timeMs / 1000);

      for (const sess of enabledSessions) {
        if (isHourInSession(utcHour, sess.startHourUtc, sess.endHourUtc)) {
          // If session wraps midnight (start > end) and hour < end, group with previous UTC day
          let dayRef = d;
          if (sess.startHourUtc > sess.endHourUtc && utcHour < sess.endHourUtc) {
            dayRef = new Date(timeMs - 86_400_000);
          }
          const utcDay = `${dayRef.getUTCFullYear()}-${dayRef.getUTCMonth() + 1}-${dayRef.getUTCDate()}`;
          const key = `${utcDay}:${sess.id}`;
          const existing = boxMap.get(key);
          if (!existing) {
            boxMap.set(key, {
              key,
              session: sess,
              timesSec: [timeSec],
              high: c.high,
              low: c.low,
            });
          } else {
            existing.timesSec.push(timeSec);
            existing.high = Math.max(existing.high, c.high);
            existing.low = Math.min(existing.low, c.low);
          }
        }
      }
    }

    return Array.from(boxMap.values());
  }, [
    showMaster,
    isIntradayTf,
    candles,
    showTokyo,
    showLondon,
    showNewYork,
    tokyoColor,
    londonColor,
    newYorkColor,
    tokyoStart,
    tokyoEnd,
    londonStart,
    londonEnd,
    nyStart,
    nyEnd,
  ]);

  const [paintTick, setPaintTick] = useState(0);
  const isVisibleRef = useRef(false);
  isVisibleRef.current = Boolean(showMaster && isIntradayTf && sessionBoxes.length > 0);
  const isCommittingRef = useRef(true);
  isCommittingRef.current = true;

  useLayoutEffect(() => {
    isCommittingRef.current = false;
  });

  useImperativeHandle(
    ref,
    () => ({
      syncNow: (useFlushSync = false) => {
        if (!isVisibleRef.current) return;
        const bump = () => setPaintTick((t) => (t + 1) % 1_000_000_000);
        if (useFlushSync && !isCommittingRef.current) {
          try {
            flushSync(bump);
            return;
          } catch {
            // Fall back to scheduled update if called from an unsupported lifecycle context
          }
        }
        bump();
      },
    }),
    [],
  );

  void svgTick;
  void paintTick;
  const controller = controllerRef.current;
  if (!showMaster || !isIntradayTf || !controller || sessionBoxes.length === 0) {
    return null;
  }

  return (
    <svg
      data-testid="trading-sessions-overlay"
      style={{
        position: 'absolute',
        top: plotBounds.top || 0,
        left: plotBounds.left || 0,
        width: plotBounds.width || '100%',
        height: plotBounds.height || '100%',
        pointerEvents: 'none',
        zIndex: 3,
        overflow: 'hidden',
      }}
    >
      {sessionBoxes.map((box) => {
        let minX = Infinity;
        let maxX = -Infinity;
        for (const t of box.timesSec) {
          const x = controller.timeToCoordinate(t);
          if (x !== null && Number.isFinite(x)) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
          }
        }

        const yHigh = controller.priceToCoordinate(box.high);
        const yLow = controller.priceToCoordinate(box.low);

        if (
          !Number.isFinite(minX) ||
          !Number.isFinite(maxX) ||
          yHigh === null ||
          yLow === null ||
          !Number.isFinite(yHigh) ||
          !Number.isFinite(yLow)
        ) {
          return null;
        }

        const leftX = minX - 4;
        const width = Math.max(8, maxX - minX + 8);
        const topY = Math.min(yHigh, yLow);
        const height = Math.max(4, Math.abs(yLow - yHigh));

        if (leftX + width < 0 || leftX > (plotBounds.width || 2500)) {
          return null;
        }

        return (
          <g key={box.key}>
            <rect
              x={leftX}
              y={topY}
              width={width}
              height={height}
              fill={box.session.color}
              fillOpacity={0.08}
              stroke={showBorders ? box.session.color : 'none'}
              strokeOpacity={showBorders ? (showHighLow ? 0.6 : 0.3) : 0}
              strokeWidth={showBorders ? 1.1 : 0}
              strokeDasharray={showBorders && showHighLow ? '4 3' : undefined}
            />
            {width >= 26 && (
              <text
                x={Math.max(4, leftX + 5)}
                y={Math.max(12, topY + 11)}
                fill={box.session.color}
                fillOpacity={0.9}
                fontSize={9}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                {box.session.label}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
});
