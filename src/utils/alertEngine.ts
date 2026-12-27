import { computeIndicatorSeries } from '../chart-engine/indicators';
import type {
  AlertTrendlineAnchor,
  CanonicalCandle,
  IndicatorConfig,
  PriceAlertCondition,
  PriceAlertItem,
  TelegramAlertConfig,
} from '../types/market';

/**
 * Evaluates the exact price of a sloped trendline or ray at timestamp `timeSec`.
 */
export function interpolateTrendlinePriceAtTime(
  anchor: AlertTrendlineAnchor | undefined,
  timeSec: number,
): number | null {
  if (!anchor || !Number.isFinite(timeSec)) return null;
  const { timeSec1, price1, timeSec2, price2 } = anchor;
  if (
    !Number.isFinite(timeSec1) ||
    !Number.isFinite(price1) ||
    !Number.isFinite(timeSec2) ||
    !Number.isFinite(price2)
  ) {
    return null;
  }
  const dt = timeSec2 - timeSec1;
  if (Math.abs(dt) < 1e-6) {
    return price1 > 0 ? price1 : null;
  }
  const slope = (price2 - price1) / dt;
  const projected = price1 + slope * (timeSec - timeSec1);
  return Number.isFinite(projected) && projected > 0 ? projected : null;
}

export function checkConditionTriggered(
  condition: PriceAlertCondition,
  prevValue: number,
  currentValue: number,
  targetValue: number,
): boolean {
  if (
    !Number.isFinite(prevValue) ||
    !Number.isFinite(currentValue) ||
    !Number.isFinite(targetValue)
  ) {
    return false;
  }
  switch (condition) {
    case 'crossing':
      return (
        (prevValue < targetValue && currentValue >= targetValue) ||
        (prevValue > targetValue && currentValue <= targetValue)
      );
    case 'crossing_up':
      return prevValue < targetValue && currentValue >= targetValue;
    case 'crossing_down':
      return prevValue > targetValue && currentValue <= targetValue;
    case 'greater_than':
      return currentValue >= targetValue;
    case 'less_than':
      return currentValue <= targetValue;
    default:
      return false;
  }
}

export interface IndicatorAlertEvaluation {
  triggered: boolean;
  currentValue: number | null;
  referenceValue: number | null;
  detail: string;
}

const INDICATOR_REPEAT_COOLDOWN_MS = 60_000;

/**
 * Evaluates technical indicator alert rules (RSI, EMA, VWAP, Supertrend, MACD)
 * on the active symbol's canonical candles, enforcing a 60s cooldown on repeat
 * `every_time` triggers so forming-bar ticks cannot spam Desktop/Telegram alerts.
 */
export function evaluateIndicatorAlertCondition(
  alert: PriceAlertItem,
  candles: readonly CanonicalCandle[],
  nowMs = Date.now(),
): IndicatorAlertEvaluation {
  const kind = alert.sourceKind;
  if (!kind || kind === 'price' || kind === 'drawing_trendline' || candles.length < 3) {
    return { triggered: false, currentValue: null, referenceValue: null, detail: '' };
  }
  const lastTrig = Number(alert.triggeredAtMs ?? 0);
  if (
    alert.triggerMode === 'every_time' &&
    Number.isFinite(lastTrig) &&
    lastTrig > 0 &&
    nowMs - lastTrig < INDICATOR_REPEAT_COOLDOWN_MS
  ) {
    return { triggered: false, currentValue: null, referenceValue: null, detail: 'cooldown_active' };
  }

  const period = Math.max(2, Math.min(200, Math.round(alert.indicatorPeriod ?? 14)));
  const lastCandle = candles[candles.length - 1];
  const prevCandle = candles[candles.length - 2];

  if (kind === 'indicator_rsi') {
    const cfg: IndicatorConfig = {
      id: '__alert_rsi__',
      typeId: 'rsi',
      name: `RSI (${period})`,
      enabled: true,
      color: '#EC4899',
      params: { period },
    };
    const res = computeIndicatorSeries(candles, cfg);
    const pts = res?.lines[0]?.data ?? [];
    if (pts.length < 2) return { triggered: false, currentValue: null, referenceValue: null, detail: '' };
    const curr = pts[pts.length - 1].value;
    const prev = alert.lastEvaluatedIndicatorValue ?? pts[pts.length - 2].value;
    const threshold = Number.isFinite(alert.indicatorThreshold)
      ? Number(alert.indicatorThreshold)
      : alert.targetPrice > 0 && alert.targetPrice <= 100
        ? alert.targetPrice
        : 70;
    const triggered = checkConditionTriggered(alert.condition, prev, curr, threshold);
    return {
      triggered,
      currentValue: curr,
      referenceValue: threshold,
      detail: `RSI(${period})=${curr.toFixed(2)} vs ${threshold}`,
    };
  }

  if (kind === 'indicator_ema') {
    const emaPeriod = Math.max(2, Math.min(300, Math.round(alert.indicatorPeriod ?? 20)));
    const cfg: IndicatorConfig = {
      id: '__alert_ema__',
      typeId: 'ema',
      name: `EMA (${emaPeriod})`,
      enabled: true,
      color: '#2962FF',
      params: { period: emaPeriod },
    };
    const res = computeIndicatorSeries(candles, cfg);
    const pts = res?.lines[0]?.data ?? [];
    if (pts.length < 2) return { triggered: false, currentValue: null, referenceValue: null, detail: '' };
    const currEma = pts[pts.length - 1].value;
    const prevEma = pts[pts.length - 2].value;
    const prevDiff = prevCandle.close - prevEma;
    const currDiff = lastCandle.close - currEma;
    const triggered = checkConditionTriggered(alert.condition, prevDiff, currDiff, 0);
    return {
      triggered,
      currentValue: currEma,
      referenceValue: lastCandle.close,
      detail: `Price ${lastCandle.close.toFixed(2)} vs EMA(${emaPeriod}) ${currEma.toFixed(2)}`,
    };
  }

  if (kind === 'indicator_vwap') {
    const cfg: IndicatorConfig = {
      id: '__alert_vwap__',
      typeId: 'vwap',
      name: 'VWAP',
      enabled: true,
      color: '#06B6D4',
      params: {},
    };
    const res = computeIndicatorSeries(candles, cfg);
    const pts = res?.lines[0]?.data ?? [];
    if (pts.length < 2) return { triggered: false, currentValue: null, referenceValue: null, detail: '' };
    const currVwap = pts[pts.length - 1].value;
    const prevVwap = pts[pts.length - 2].value;
    const prevDiff = prevCandle.close - prevVwap;
    const currDiff = lastCandle.close - currVwap;
    const triggered = checkConditionTriggered(alert.condition, prevDiff, currDiff, 0);
    return {
      triggered,
      currentValue: currVwap,
      referenceValue: lastCandle.close,
      detail: `Price ${lastCandle.close.toFixed(2)} vs VWAP ${currVwap.toFixed(2)}`,
    };
  }

  if (kind === 'indicator_supertrend') {
    const stPeriod = Math.max(2, Math.min(100, Math.round(alert.indicatorPeriod ?? 10)));
    const stMult = Number.isFinite(alert.indicatorThreshold) && Number(alert.indicatorThreshold) > 0
      ? Number(alert.indicatorThreshold)
      : 3;
    const cfg: IndicatorConfig = {
      id: '__alert_st__',
      typeId: 'supertrend',
      name: `Supertrend (${stPeriod}, ${stMult})`,
      enabled: true,
      color: '#10B981',
      params: { period: stPeriod, multiplier: stMult },
    };
    const res = computeIndicatorSeries(candles, cfg);
    const pts = res?.lines[0]?.data ?? [];
    if (pts.length < 2) return { triggered: false, currentValue: null, referenceValue: null, detail: '' };
    const currSt = pts[pts.length - 1].value;
    const prevSt = pts[pts.length - 2].value;
    const prevDiff = prevCandle.close - prevSt;
    const currDiff = lastCandle.close - currSt;
    const triggered = checkConditionTriggered(alert.condition, prevDiff, currDiff, 0);
    return {
      triggered,
      currentValue: currSt,
      referenceValue: lastCandle.close,
      detail: `Supertrend(${stPeriod},${stMult}) ${currDiff >= 0 ? 'Bullish' : 'Bearish'} @ ${currSt.toFixed(2)}`,
    };
  }

  if (kind === 'indicator_macd') {
    const cfg: IndicatorConfig = {
      id: '__alert_macd__',
      typeId: 'macd',
      name: 'MACD (12, 26, 9)',
      enabled: true,
      color: '#2962FF',
      params: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 },
    };
    const res = computeIndicatorSeries(candles, cfg);
    const macdPts = res?.lines.find((l) => l.key === 'main')?.data ?? [];
    const sigPts = res?.lines.find((l) => l.key === 'signal')?.data ?? [];
    if (macdPts.length < 2 || sigPts.length < 2) {
      return { triggered: false, currentValue: null, referenceValue: null, detail: '' };
    }
    const currSpread = macdPts[macdPts.length - 1].value - sigPts[sigPts.length - 1].value;
    const prevSpread = macdPts[macdPts.length - 2].value - sigPts[sigPts.length - 2].value;
    const triggered = checkConditionTriggered(alert.condition, prevSpread, currSpread, 0);
    return {
      triggered,
      currentValue: currSpread,
      referenceValue: 0,
      detail: `MACD-Signal spread=${currSpread.toFixed(4)}`,
    };
  }

  return { triggered: false, currentValue: null, referenceValue: null, detail: '' };
}

const TELEGRAM_TOKEN_RE = /^[A-Za-z0-9:_-]{4,160}$/;
const TELEGRAM_CHAT_ID_RE = /^(?:-?\d+|@[A-Za-z0-9_]{5,})$/;
const TELEGRAM_MIN_CHAT_GAP_MS = 1_050;
const telegramChatQueues = new Map<string, Promise<void>>();
const telegramLastSentByChat = new Map<string, number>();

function enqueueTelegramChatSend<T>(chatKey: string, task: () => Promise<T>): Promise<T> {
  const prev = telegramChatQueues.get(chatKey) ?? Promise.resolve();
  let release!: () => void;
  const nextGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => nextGate);
  telegramChatQueues.set(chatKey, chained);

  return prev.then(async () => {
    try {
      const lastMs = telegramLastSentByChat.get(chatKey) ?? 0;
      const waitMs = TELEGRAM_MIN_CHAT_GAP_MS - (Date.now() - lastMs);
      if (waitMs > 0) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
      const res = await task();
      telegramLastSentByChat.set(chatKey, Date.now());
      return res;
    } finally {
      release();
      if (telegramChatQueues.get(chatKey) === chained) {
        telegramChatQueues.delete(chatKey);
      }
    }
  });
}

export async function sendTelegramAlertMessage(
  botToken: string,
  chatId: string,
  text: string,
): Promise<{ ok: boolean; error?: string }> {
  const token = botToken.trim();
  const chat = chatId.trim();
  if (!token || !chat) {
    return { ok: false, error: 'Missing Telegram Bot Token or Chat ID' };
  }
  if (!TELEGRAM_TOKEN_RE.test(token)) {
    return { ok: false, error: 'Invalid Telegram Bot Token format' };
  }
  if (!TELEGRAM_CHAT_ID_RE.test(chat)) {
    return { ok: false, error: 'Invalid Telegram Chat ID format' };
  }
  if (typeof fetch !== 'function') {
    return { ok: false, error: 'Fetch API unavailable' };
  }

  const safeText = String(text || '').slice(0, 4096);
  // Validated token preserves literal ':' required by Telegram Bot API (encodeURIComponent breaks @BotFather tokens!)
  const url = `https://api.telegram.org/bot${token}/sendMessage`;

  const attemptSend = async (allowRetry429: boolean): Promise<{ ok: boolean; error?: string }> => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chat,
          text: safeText,
          disable_web_page_preview: true,
        }),
        signal: controller?.signal,
      });

      let parsedBody: { ok?: boolean; description?: string; parameters?: { retry_after?: number } } | null = null;
      if (typeof res.json === 'function') {
        try {
          parsedBody = (await res.json()) as {
            ok?: boolean;
            description?: string;
            parameters?: { retry_after?: number };
          };
        } catch {
          parsedBody = null;
        }
      }

      if (res.status === 429 && allowRetry429) {
        const retrySec = Math.max(1, Math.min(5, Number(parsedBody?.parameters?.retry_after ?? 1)));
        await new Promise((r) => setTimeout(r, retrySec * 1000));
        return attemptSend(false);
      }

      if (!res.ok) {
        return {
          ok: false,
          error: parsedBody?.description
            ? `Telegram HTTP ${res.status}: ${parsedBody.description}`
            : `Telegram HTTP ${res.status}`,
        };
      }
      if (parsedBody && parsedBody.ok === false) {
        return { ok: false, error: parsedBody.description || 'Telegram API rejected message' };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Telegram request failed' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  return enqueueTelegramChatSend(chat, () => attemptSend(true));
}

export async function dispatchAlertNotifications(
  alert: PriceAlertItem,
  currentPrice: number,
  telegramConfig: TelegramAlertConfig,
  extraDetail?: string,
): Promise<{ desktopSent: boolean; telegramOk?: boolean; telegramError?: string }> {
  const title = `Insiderview Alert · ${alert.symbol}`;
  const body =
    alert.message ||
    `${alert.displayName} triggered @ ${currentPrice}${extraDetail ? ` (${extraDetail})` : ''}`;

  let desktopSent = false;
  if (
    alert.sendDesktopNotification !== false &&
    typeof window !== 'undefined' &&
    typeof Notification !== 'undefined' &&
    Notification.permission === 'granted'
  ) {
    try {
      new Notification(title, { body });
      desktopSent = true;
    } catch {
      desktopSent = false;
    }
  }

  if (alert.sendTelegram && telegramConfig.enabled && telegramConfig.botToken && telegramConfig.chatId) {
    const tgText = `🔔 ${title}\n${body}\nPrice: ${currentPrice}${extraDetail ? `\nDetail: ${extraDetail}` : ''}`;
    const tgRes = await sendTelegramAlertMessage(
      telegramConfig.botToken,
      telegramConfig.chatId,
      tgText,
    );
    return {
      desktopSent,
      telegramOk: tgRes.ok,
      telegramError: tgRes.error,
    };
  }

  return { desktopSent };
}
