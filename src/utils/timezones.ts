import type { ChartTimezoneId } from '../types/market';
import type { TimezoneDisplaySelection } from '@v2/index';

export type TimezoneRegion = 'Special' | 'Americas' | 'Europe & Middle East' | 'Asia-Pacific';

export interface TradingViewTimezoneEntry {
  readonly id: ChartTimezoneId;
  readonly city: string;
  readonly region: TimezoneRegion;
  readonly shortCode: string;
  readonly keywords: string;
}

export const TRADINGVIEW_TIMEZONES: ReadonlyArray<TradingViewTimezoneEntry> = Object.freeze([
  // Special modes
  { id: 'EXCHANGE', city: 'Exchange', region: 'Special', shortCode: 'EXCH', keywords: 'exchange market native auto broker' },
  { id: 'LOCAL', city: 'System Local', region: 'Special', shortCode: 'LOCAL', keywords: 'local system computer os device' },
  { id: 'UTC', city: 'UTC', region: 'Special', shortCode: 'UTC', keywords: 'utc gmt coordinated universal zero' },

  // Americas
  { id: 'America/Los_Angeles', city: 'Los Angeles', region: 'Americas', shortCode: 'LA', keywords: 'los angeles pacific pst pdt california usa' },
  { id: 'America/Phoenix', city: 'Phoenix', region: 'Americas', shortCode: 'PHX', keywords: 'phoenix arizona mst usa' },
  { id: 'America/Chicago', city: 'Chicago', region: 'Americas', shortCode: 'CHI', keywords: 'chicago cme central cst cdt futures usa' },
  { id: 'America/New_York', city: 'New York', region: 'Americas', shortCode: 'NY', keywords: 'new york nyse nasdaq eastern est edt ict usa' },
  { id: 'America/Toronto', city: 'Toronto', region: 'Americas', shortCode: 'TOR', keywords: 'toronto tsx canada eastern' },
  { id: 'America/Sao_Paulo', city: 'Sao Paulo', region: 'Americas', shortCode: 'SAO', keywords: 'sao paulo brazil b3 brt' },

  // Europe & Middle East
  { id: 'Europe/London', city: 'London', region: 'Europe & Middle East', shortCode: 'LDN', keywords: 'london uk lse gmt bst forex europe' },
  { id: 'Europe/Paris', city: 'Paris', region: 'Europe & Middle East', shortCode: 'PAR', keywords: 'paris france cet cest euronext' },
  { id: 'Europe/Berlin', city: 'Frankfurt / Berlin', region: 'Europe & Middle East', shortCode: 'FRA', keywords: 'frankfurt berlin germany dax eurex cet cest' },
  { id: 'Europe/Zurich', city: 'Zurich', region: 'Europe & Middle East', shortCode: 'ZRH', keywords: 'zurich switzerland swissquote dukascopy cet cest' },
  { id: 'Europe/Athens', city: 'Athens', region: 'Europe & Middle East', shortCode: 'ATH', keywords: 'athens eet eest greece mt4 mt5 server' },
  { id: 'Europe/Istanbul', city: 'Istanbul', region: 'Europe & Middle East', shortCode: 'ISTL', keywords: 'istanbul turkey trt' },
  { id: 'Europe/Moscow', city: 'Moscow', region: 'Europe & Middle East', shortCode: 'MSK', keywords: 'moscow russia msk' },
  { id: 'Asia/Dubai', city: 'Dubai', region: 'Europe & Middle East', shortCode: 'DXB', keywords: 'dubai uae gst middle east' },

  // Asia-Pacific
  { id: 'Asia/Kolkata', city: 'Kolkata', region: 'Asia-Pacific', shortCode: 'IST', keywords: 'kolkata india mumbai delhi nse bse mcx ist fyers' },
  { id: 'Asia/Bangkok', city: 'Bangkok', region: 'Asia-Pacific', shortCode: 'BKK', keywords: 'bangkok thailand ict indochina' },
  { id: 'Asia/Singapore', city: 'Singapore', region: 'Asia-Pacific', shortCode: 'SGT', keywords: 'singapore sgx sgt' },
  { id: 'Asia/Hong_Kong', city: 'Hong Kong', region: 'Asia-Pacific', shortCode: 'HKT', keywords: 'hong kong hkex hkt' },
  { id: 'Asia/Shanghai', city: 'Shanghai', region: 'Asia-Pacific', shortCode: 'SHA', keywords: 'shanghai china beijing cst' },
  { id: 'Asia/Seoul', city: 'Seoul', region: 'Asia-Pacific', shortCode: 'KST', keywords: 'seoul korea krx kst' },
  { id: 'Asia/Tokyo', city: 'Tokyo', region: 'Asia-Pacific', shortCode: 'TYO', keywords: 'tokyo japan tse jst asian session' },
  { id: 'Australia/Sydney', city: 'Sydney', region: 'Asia-Pacific', shortCode: 'SYD', keywords: 'sydney australia asx aest aedt' },
  { id: 'Pacific/Auckland', city: 'Auckland', region: 'Asia-Pacific', shortCode: 'AKL', keywords: 'auckland new zealand nzst nzdt' },
]);

export const QUICK_TIMEZONE_IDS: ReadonlyArray<ChartTimezoneId> = Object.freeze([
  'UTC',
  'Asia/Kolkata',
  'America/New_York',
  'Europe/London',
  'EXCHANGE',
]);

export const VALID_CHART_TIMEZONES: ReadonlySet<ChartTimezoneId> = new Set<ChartTimezoneId>(
  TRADINGVIEW_TIMEZONES.map((z) => z.id),
);

const TIMEZONE_ENTRY_BY_ID = new Map<ChartTimezoneId, TradingViewTimezoneEntry>(
  TRADINGVIEW_TIMEZONES.map((z) => [z.id, z]),
);

const TIMEZONE_ID_BY_SHORT_CODE = new Map<string, ChartTimezoneId>(
  TRADINGVIEW_TIMEZONES.map((z) => [z.shortCode.toUpperCase(), z.id]),
);

export function getTimezoneEntry(tz: ChartTimezoneId | undefined): TradingViewTimezoneEntry {
  return TIMEZONE_ENTRY_BY_ID.get(tz ?? 'UTC') ?? TIMEZONE_ENTRY_BY_ID.get('UTC')!;
}

/**
 * Resolves the native Exchange IANA timezone for an active instrument/provider.
 * Supports both canonical `Instrument` objects (`id`, `providerSymbol`, `assetCategory`, `dataProvider`, `productType`)
 * and lightweight test/metadata descriptors (`exchange`, `category`, `marketType`).
 * - Indian equities/indices/commodities (FYERS, SAMCO, NSE, BSE, MCX) -> Asia/Kolkata
 * - US equities/futures -> America/New_York
 * - Global 24/7 Crypto & OTC Forex -> UTC
 */
export function resolveExchangeIanaTimezone(
  instrument?: {
    id?: string | null;
    providerSymbol?: string | null;
    exchange?: string | null;
    dataProvider?: string | null;
    category?: string | null;
    assetCategory?: string | null;
    marketType?: string | null;
    productType?: string | null;
  } | null,
): string {
  if (!instrument) return 'UTC';
  const exchange = (instrument.exchange ?? '').toUpperCase();
  const provider = (instrument.dataProvider ?? '').toUpperCase();
  const category = (instrument.category ?? instrument.assetCategory ?? '').toUpperCase();
  const idStr = (instrument.id ?? '').toUpperCase();
  const provSym = (instrument.providerSymbol ?? '').toUpperCase();
  const combinedHint = `${exchange} ${idStr} ${provSym}`;

  if (
    provider.includes('FYERS') ||
    provider.includes('SAMCO') ||
    combinedHint.includes('NSE') ||
    combinedHint.includes('BSE') ||
    combinedHint.includes('MCX') ||
    combinedHint.includes('NFO') ||
    combinedHint.includes('CDS') ||
    category === 'INDIAN_EQUITY' ||
    category === 'INDIAN_INDEX' ||
    category === 'INDIAN_FUTURES' ||
    category === 'INDIAN_INDICES'
  ) {
    return 'Asia/Kolkata';
  }

  if (
    combinedHint.includes('NYSE') ||
    combinedHint.includes('NASDAQ') ||
    combinedHint.includes('AMEX') ||
    combinedHint.includes('CME') ||
    combinedHint.includes('CBOT') ||
    combinedHint.includes('NYMEX') ||
    combinedHint.includes('COMEX')
  ) {
    return 'America/New_York';
  }

  if (combinedHint.includes('LSE')) {
    return 'Europe/London';
  }

  if (combinedHint.includes('TSE') || combinedHint.includes('JPX')) {
    return 'Asia/Tokyo';
  }

  return 'UTC';
}

export function resolveEffectiveIanaTimezone(
  tz: ChartTimezoneId | undefined,
  exchangeIana = 'UTC',
): string {
  if (!tz || tz === 'UTC') return 'UTC';
  if (tz === 'EXCHANGE') {
    return exchangeIana && exchangeIana.trim() ? exchangeIana : 'UTC';
  }
  if (tz === 'LOCAL') {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  }
  return tz;
}

const OFFSET_PARTS_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function getOffsetPartsFormatter(ianaZone: string): Intl.DateTimeFormat {
  let fmt = OFFSET_PARTS_FORMATTERS.get(ianaZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: ianaZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    OFFSET_PARTS_FORMATTERS.set(ianaZone, fmt);
  }
  return fmt;
}

/**
 * Computes exact live UTC offset in minutes for an IANA timezone at `date` (DST-accurate).
 * Positive values are east of UTC (e.g., Asia/Kolkata = +330, America/New_York = -300 or -240).
 */
export function getLiveUtcOffsetMinutes(ianaZone: string, date: Date = new Date()): number {
  if (!ianaZone || ianaZone === 'UTC') return 0;
  try {
    const parts = getOffsetPartsFormatter(ianaZone).formatToParts(date);

    let year = date.getUTCFullYear();
    let month = date.getUTCMonth() + 1;
    let day = date.getUTCDate();
    let hour = date.getUTCHours();
    let minute = date.getUTCMinutes();
    let second = date.getUTCSeconds();

    for (const p of parts) {
      if (p.type === 'year') year = Number(p.value);
      else if (p.type === 'month') month = Number(p.value);
      else if (p.type === 'day') day = Number(p.value);
      else if (p.type === 'hour') hour = p.value === '24' ? 0 : Number(p.value);
      else if (p.type === 'minute') minute = Number(p.value);
      else if (p.type === 'second') second = Number(p.value);
    }

    const asUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
    const refUtcMs = Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate(),
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
    );
    return Math.round((asUtcMs - refUtcMs) / 60_000);
  } catch {
    return 0;
  }
}

export function formatUtcOffsetFromMinutes(offsetMinutes: number): string {
  if (!Number.isFinite(offsetMinutes) || offsetMinutes === 0) {
    return 'UTC';
  }
  const sign = offsetMinutes > 0 ? '+' : '-';
  const absMin = Math.abs(Math.round(offsetMinutes));
  const hours = Math.floor(absMin / 60);
  const mins = absMin % 60;
  return mins === 0
    ? `UTC${sign}${hours}`
    : `UTC${sign}${hours}:${String(mins).padStart(2, '0')}`;
}

export function getLiveUtcOffsetLabel(
  tz: ChartTimezoneId | undefined,
  date: Date = new Date(),
  exchangeIana = 'UTC',
): string {
  const iana = resolveEffectiveIanaTimezone(tz, exchangeIana);
  return formatUtcOffsetFromMinutes(getLiveUtcOffsetMinutes(iana, date));
}

const CLOCK_HMS_FORMATTERS = new Map<string, Intl.DateTimeFormat>();
const CLOCK_HM_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function getClockFormatter(ianaZone: string, includeSeconds: boolean): Intl.DateTimeFormat {
  const cache = includeSeconds ? CLOCK_HMS_FORMATTERS : CLOCK_HM_FORMATTERS;
  let fmt = cache.get(ianaZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: ianaZone,
      hour: '2-digit',
      minute: '2-digit',
      ...(includeSeconds ? { second: '2-digit' } : {}),
      hour12: false,
    });
    cache.set(ianaZone, fmt);
  }
  return fmt;
}

export function formatZoneWallClock(
  ianaZone: string,
  date: Date = new Date(),
  includeSeconds = true,
): string {
  try {
    const raw = getClockFormatter(ianaZone, includeSeconds).format(date);
    return raw.startsWith('24:') ? `00:${raw.slice(3)}` : raw;
  } catch {
    const hh = String(date.getUTCHours()).padStart(2, '0');
    const mm = String(date.getUTCMinutes()).padStart(2, '0');
    if (!includeSeconds) return `${hh}:${mm}`;
    const ss = String(date.getUTCSeconds()).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }
}

export function formatStatusBarTimezoneClock(
  tz: ChartTimezoneId | undefined,
  date: Date = new Date(),
  exchangeIana = 'UTC',
): {
  timeText: string;
  offsetLabel: string;
  shortTag: string;
  fullText: string;
  ianaZone: string;
} {
  const effectiveTz: ChartTimezoneId = tz && VALID_CHART_TIMEZONES.has(tz) ? tz : 'UTC';
  const ianaZone = resolveEffectiveIanaTimezone(effectiveTz, exchangeIana);
  const timeText = formatZoneWallClock(ianaZone, date, true);
  const offsetLabel = formatUtcOffsetFromMinutes(getLiveUtcOffsetMinutes(ianaZone, date));
  const entry = getTimezoneEntry(effectiveTz);

  if (effectiveTz === 'UTC') {
    return {
      timeText,
      offsetLabel: 'UTC',
      shortTag: 'UTC',
      fullText: `${timeText} (UTC)`,
      ianaZone,
    };
  }

  if (effectiveTz === 'Asia/Kolkata') {
    return {
      timeText,
      offsetLabel,
      shortTag: 'IST',
      fullText: `${timeText} IST (${offsetLabel})`,
      ianaZone,
    };
  }

  if (effectiveTz === 'EXCHANGE') {
    return {
      timeText,
      offsetLabel,
      shortTag: 'EXCH',
      fullText: `${timeText} (${offsetLabel})`,
      ianaZone,
    };
  }

  return {
    timeText,
    offsetLabel,
    shortTag: entry.shortCode,
    fullText: `${timeText} (${offsetLabel})`,
    ianaZone,
  };
}

export function getChartSettingsTimezoneOptions(
  date: Date = new Date(),
  exchangeIana = 'UTC',
): Array<{ value: ChartTimezoneId; label: string }> {
  return TRADINGVIEW_TIMEZONES.map((entry) => {
    const iana = resolveEffectiveIanaTimezone(entry.id, exchangeIana);
    const offset = formatUtcOffsetFromMinutes(getLiveUtcOffsetMinutes(iana, date));
    if (entry.id === 'UTC') {
      return { value: entry.id, label: '(UTC) Coordinated Universal Time' };
    }
    if (entry.id === 'EXCHANGE') {
      return { value: entry.id, label: `Exchange (${offset})` };
    }
    if (entry.id === 'LOCAL') {
      return { value: entry.id, label: `System Local (${offset})` };
    }
    return { value: entry.id, label: `(${offset}) ${entry.city}` };
  });
}

export function toV2TimezoneSelection(
  tz: ChartTimezoneId | undefined,
  date: Date = new Date(),
  exchangeIana = 'UTC',
): TimezoneDisplaySelection {
  const effectiveTz: ChartTimezoneId = tz && VALID_CHART_TIMEZONES.has(tz) ? tz : 'UTC';
  if (effectiveTz === 'UTC') {
    return { mode: 'UTC', label: 'UTC' };
  }
  const iana = resolveEffectiveIanaTimezone(effectiveTz, exchangeIana);
  const offsetMinutes = getLiveUtcOffsetMinutes(iana, date);
  const entry = getTimezoneEntry(effectiveTz);
  return {
    mode: 'OFFSET',
    offsetMinutes,
    label: entry.shortCode,
  };
}

export function toChartTimezoneId(
  selection:
    | TimezoneDisplaySelection
    | { mode?: string; label?: string; offsetMinutes?: number; iana?: string }
    | null
    | undefined,
): ChartTimezoneId | null {
  if (!selection || typeof selection !== 'object') return null;
  const rawMode = typeof selection.mode === 'string' ? selection.mode.trim() : '';
  if (VALID_CHART_TIMEZONES.has(rawMode as ChartTimezoneId)) {
    return rawMode as ChartTimezoneId;
  }
  if (rawMode === 'IANA' && 'iana' in selection && typeof selection.iana === 'string') {
    const candidate = selection.iana.trim() as ChartTimezoneId;
    if (VALID_CHART_TIMEZONES.has(candidate)) {
      return candidate;
    }
  }
  if (rawMode === 'UTC') return 'UTC';
  if (rawMode === 'LOCAL') return 'LOCAL';
  if (rawMode === 'EXCHANGE') return 'EXCHANGE';
  if (rawMode === 'OFFSET') {
    const rawLabel = typeof selection.label === 'string' ? selection.label.trim() : '';
    if (VALID_CHART_TIMEZONES.has(rawLabel as ChartTimezoneId)) {
      return rawLabel as ChartTimezoneId;
    }
    const label = rawLabel.toUpperCase();
    // Prioritize explicit symbolic labels BEFORE numeric offset fallbacks (e.g. EXCH at UTC+5:30 or UTC+0)
    if (label === 'EXCH' || label === 'EXCHANGE') return 'EXCHANGE';
    if (label === 'LOCAL' || label === 'SYSTEM') return 'LOCAL';
    const directShort = TIMEZONE_ID_BY_SHORT_CODE.get(label);
    if (directShort) return directShort;
    if (label === 'EST' || label === 'EDT') return 'America/New_York';
    if (label === 'GMT' || label === 'BST') return 'Europe/London';
    if (label === 'JST') return 'Asia/Tokyo';
    if (label === 'PST' || label === 'PDT') return 'America/Los_Angeles';
    if (label === 'CST' || label === 'CDT') return 'America/Chicago';
    if (label === 'CET' || label === 'CEST') return 'Europe/Berlin';
    const offsetMinutes =
      'offsetMinutes' in selection && typeof selection.offsetMinutes === 'number'
        ? selection.offsetMinutes
        : undefined;
    if (offsetMinutes === 330) return 'Asia/Kolkata';
    if (offsetMinutes === 0) return 'UTC';
  }
  return null;
}
