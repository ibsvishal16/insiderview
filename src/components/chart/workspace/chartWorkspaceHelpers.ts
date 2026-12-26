import {
  CandlestickChartController,
  isValidCanonicalCandle,
  type ChartPoint,
  type DrawingToolId,
} from '../../../chart-engine';
import { resolveEffectiveIanaTimezone } from '../../../utils/timezones';
import type { CanonicalCandle, ChartTimezoneId } from '../../../types/market';
import { parseTimeframeInput } from '../../../utils/timeframe';

export function countSignificantDecimals(price: number, maxCap = 8): number {
  if (!Number.isFinite(price) || price <= 0) return 0;
  const cleaned = Number(price.toPrecision(12));
  const s = cleaned.toString();
  if (s.includes('e-')) {
    const [mantissa, expStr] = s.split('e-');
    const exp = parseInt(expStr, 10);
    const mDec = mantissa.includes('.') ? mantissa.split('.')[1].length : 0;
    return Math.min(maxCap, Math.max(0, exp + mDec));
  }
  if (!s.includes('.')) return 0;
  return Math.min(maxCap, s.split('.')[1].length);
}

export function resolveChartCandlePrecision(params: {
  candles?: readonly CanonicalCandle[] | null;
  latestLiveCandle?: CanonicalCandle | null;
  activeInstrument?: {
    dataProvider?: string;
    pricePrecision?: number;
    pipSize?: number;
  } | null;
  selectedSymbol?: string;
}): number {
  const { candles, latestLiveCandle, activeInstrument, selectedSymbol } = params;
  const hasExplicitBrokerPrecision =
    typeof activeInstrument?.pricePrecision === 'number' &&
    Number.isFinite(activeInstrument.pricePrecision) &&
    activeInstrument.pricePrecision >= 0;
  const prov = (activeInstrument?.dataProvider || '').toUpperCase();
  const isCoinDcxFuturesBtc =
    prov === 'COINDCX_FUTURES' && (selectedSymbol || '').trim().toUpperCase() === 'BTCUSDT';
  const basePrecision = isCoinDcxFuturesBtc
    ? 1
    : hasExplicitBrokerPrecision
      ? Math.min(8, Math.max(0, Math.floor(activeInstrument!.pricePrecision!)))
      : 2;
  let maxDecimals = basePrecision;

  const isFixedBrokerDigitsFeed =
    hasExplicitBrokerPrecision && (prov === 'EXNESS' || prov === 'EXNESS_API' || prov === 'FYERS');

  const sample: CanonicalCandle[] = [];
  if (candles && candles.length > 0) {
    sample.push(...candles.slice(-50));
  }
  if (latestLiveCandle && isValidCanonicalCandle(latestLiveCandle)) {
    sample.push(latestLiveCandle);
  }

  if (sample.length > 0) {
    for (const c of sample) {
      for (const p of [c.open, c.high, c.low, c.close]) {
        if (typeof p !== 'number' || !Number.isFinite(p) || p <= 0) continue;
        if (p < 0.00001) maxDecimals = Math.max(maxDecimals, 8);
        else if (p < 0.0001) maxDecimals = Math.max(maxDecimals, 7);
        else if (p < 0.001) maxDecimals = Math.max(maxDecimals, 6);
        else if (p < 0.01) maxDecimals = Math.max(maxDecimals, 5);
        else if (p < 0.1) maxDecimals = Math.max(maxDecimals, 4);
        else if (!isFixedBrokerDigitsFeed && p < 1) maxDecimals = Math.max(maxDecimals, 3);
        if (!isFixedBrokerDigitsFeed) {
          maxDecimals = Math.max(maxDecimals, countSignificantDecimals(p, 8));
        }
      }
    }
  } else if (activeInstrument?.pipSize && activeInstrument.pipSize < 1) {
    const pipStr = activeInstrument.pipSize.toString();
    if (pipStr.includes('e-')) {
      const exp = parseInt(pipStr.split('e-')[1], 10);
      if (Number.isFinite(exp)) maxDecimals = Math.max(maxDecimals, exp);
    } else if (pipStr.includes('.')) {
      maxDecimals = Math.max(maxDecimals, pipStr.split('.')[1].length);
    }
  }

  const sym = (selectedSymbol || '').toUpperCase();
  if (
    sym.startsWith('1000') ||
    sym.includes('PEPE') ||
    sym.includes('SHIB') ||
    sym.includes('CAT') ||
    sym.includes('BONK') ||
    sym.includes('FLOKI')
  ) {
    maxDecimals = Math.max(maxDecimals, 6);
  }
  return Math.min(8, Math.max(0, maxDecimals));
}

export function findNearestCandleIndex(candles: readonly CanonicalCandle[], timeSec: number): number {
  if (candles.length === 0) return -1;
  let low = 0;
  let high = candles.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const midSec = Math.floor(candles[mid].openTimeMs / 1000);
    if (midSec === timeSec) return mid;
    if (midSec < timeSec) low = mid + 1;
    else high = mid - 1;
  }
  if (low >= candles.length) return candles.length - 1;
  if (high < 0) return 0;
  const diffLow = Math.abs(Math.floor(candles[low].openTimeMs / 1000) - timeSec);
  const diffHigh = Math.abs(Math.floor(candles[high].openTimeMs / 1000) - timeSec);
  return diffLow < diffHigh ? low : high;
}

export function computeRangePriceBounds(
  candles: readonly CanonicalCandle[],
  minTimeSec: number,
  maxTimeSec: number,
  fallbackHigh: number,
  fallbackLow: number,
): { pHigh: number; pLow: number } {
  let pHigh = -Infinity;
  let pLow = Infinity;
  let found = false;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const sec = Math.floor(c.openTimeMs / 1000);
    if (sec >= minTimeSec && sec <= maxTimeSec) {
      found = true;
      if (c.high > pHigh) pHigh = c.high;
      if (c.low < pLow) pLow = c.low;
    }
  }
  return found ? { pHigh, pLow } : { pHigh: fallbackHigh, pLow: fallbackLow };
}

export function formatVerticalLineBadgeText(
  timeSec: number,
  timeframe?: string,
  timezone?: ChartTimezoneId,
  exchangeTimezone?: string,
): { mainText: string; timeText: string; fullText: string } {
  const timeMs = timeSec * 1000;
  const d = new Date(timeMs);
  if (Number.isNaN(d.getTime())) {
    return { mainText: '', timeText: '', fullText: '' };
  }

  const tz = resolveEffectiveIanaTimezone(timezone, exchangeTimezone);

  let dayName = 'Mon';
  let day = '01';
  let month = 'Jan';
  let yr = '26';
  let hh = '00';
  let mm = '00';
  let ss = '00';

  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      year: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(d);

    for (const p of parts) {
      if (p.type === 'weekday') dayName = p.value;
      else if (p.type === 'day') day = p.value;
      else if (p.type === 'month') month = p.value;
      else if (p.type === 'year') yr = p.value;
      else if (p.type === 'hour') hh = p.value;
      else if (p.type === 'minute') mm = p.value;
      else if (p.type === 'second') ss = p.value;
    }
  } catch {
    dayName = d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
    day = String(d.getUTCDate()).padStart(2, '0');
    month = d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
    yr = String(d.getUTCFullYear()).slice(-2);
    hh = String(d.getUTCHours()).padStart(2, '0');
    mm = String(d.getUTCMinutes()).padStart(2, '0');
    ss = String(d.getUTCSeconds()).padStart(2, '0');
  }

  const rawTf = (timeframe || '').trim();
  const parsedTf = parseTimeframeInput(rawTf);
  const isSeconds = parsedTf ? parsedTf.unit === 's' : rawTf.toLowerCase().endsWith('s');
  const isDailyOrHigher = parsedTf
    ? parsedTf.unit === 'D' || parsedTf.unit === 'W' || parsedTf.unit === 'M'
    : false;

  const datePart = `${dayName} ${day} ${month} '${yr}`;
  const timePart = isSeconds ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`;
  const fullText = isDailyOrHigher ? datePart : `${datePart} ${timePart}`;

  return { mainText: datePart, timeText: timePart, fullText };
}

export function getSmoothPathD(pts: Array<{ x: number; y: number }>): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} L ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  if (pts.length === 2) {
    return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} L ${pts[1].x.toFixed(1)} ${pts[1].y.toFixed(1)}`;
  }

  // Smooth C1-continuous midpoint quadratic B-spline with clean tail segment (zero tail cusp/hook)
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const xc = (pts[i].x + pts[i + 1].x) / 2;
    const yc = (pts[i].y + pts[i + 1].y) / 2;
    d += ` Q ${pts[i].x.toFixed(1)} ${pts[i].y.toFixed(1)}, ${xc.toFixed(1)} ${yc.toFixed(1)}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

export function simplifyBrushPoints(
  points: ChartPoint[],
  controller: CandlestickChartController | null,
  epsilonPx = 1.6,
): ChartPoint[] {
  if (points.length <= 3 || !controller) return points;
  const coords = points.map((p) => controller.pointToCoordinate(p.timeSec, p.price));
  if (coords.some((c) => !c)) return points;
  const screenPts = coords as Array<{ x: number; y: number }>;

  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  const stack: Array<[number, number]> = [[0, points.length - 1]];
  const epsSq = epsilonPx * epsilonPx;

  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end - start <= 1) continue;
    const ax = screenPts[start].x;
    const ay = screenPts[start].y;
    const bx = screenPts[end].x;
    const by = screenPts[end].y;
    const dx = bx - ax;
    const dy = by - ay;
    const segLenSq = dx * dx + dy * dy;

    let maxDistSq = -1;
    let maxIdx = -1;
    for (let i = start + 1; i < end; i++) {
      const px = screenPts[i].x;
      const py = screenPts[i].y;
      let distSq: number;
      if (segLenSq < 1e-6) {
        distSq = (px - ax) * (px - ax) + (py - ay) * (py - ay);
      } else {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / segLenSq));
        const projX = ax + t * dx;
        const projY = ay + t * dy;
        distSq = (px - projX) * (px - projX) + (py - projY) * (py - projY);
      }
      if (distSq > maxDistSq) {
        maxDistSq = distSq;
        maxIdx = i;
      }
    }
    if (maxIdx !== -1 && maxDistSq > epsSq) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }

  const out: ChartPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) out.push(points[i]);
  }
  return out.length >= 2 ? out : points.slice(0, 2);
}

export function getContrastTextColor(hexColor?: string): string {
  if (!hexColor || !hexColor.startsWith('#')) return '#FFFFFF';
  const cleanHex = hexColor.replace('#', '');
  if (cleanHex.length !== 6 && cleanHex.length !== 3) return '#FFFFFF';
  const r = parseInt(cleanHex.length === 3 ? cleanHex[0] + cleanHex[0] : cleanHex.slice(0, 2), 16);
  const g = parseInt(cleanHex.length === 3 ? cleanHex[1] + cleanHex[1] : cleanHex.slice(2, 4), 16);
  const b = parseInt(cleanHex.length === 3 ? cleanHex[2] + cleanHex[2] : cleanHex.slice(4, 6), 16);
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
  return yiq >= 160 ? '#131722' : '#FFFFFF';
}

export const INTERACTIVE_DRAWING_TOOLS = new Set<DrawingToolId>([
  'trendline',
  'hline',
  'vline',
  'ray',
  'hray',
  'brush',
  'text',
  'measure',
  'dateRange',
  'rectangle',
  'path',
  'longPosition',
  'shortPosition',
  'fibRetracement',
  'frvp',
  'avp',
  'avwap',
  'adp',
  'frdp',
  'frvdt',
]);

export function formatFriendlyFeedMessage(raw?: string | null): string {
  if (!raw) return '';
  const cooldownMatch = /(?:rate-limit cooldown:\s*|cooling down\s*)(\d+)s/i.exec(raw);
  if (cooldownMatch) {
    return `Provider rate limit active — auto-retrying in ${cooldownMatch[1]}s`;
  }
  if (/\b429\b|too many requests|rate limited/i.test(raw)) {
    return 'Provider rate limit reached — cooling down and auto-retrying shortly';
  }
  // Strip verbose raw query URLs and raw JSON error payloads for calm trader-facing notices
  const cleaned = raw
    .replace(/\(https?:\/\/[^)]+\)/gi, '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\{"error":\s*"([^"]+)"[^}]*\}/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 140 ? `${cleaned.slice(0, 137)}…` : cleaned;
}
