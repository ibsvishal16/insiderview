/**
 * High-Impact Economic News & Event Markers Engine.
 *
 * Combines:
 * 1. Live Forex Factory / FairEconomy public weekly calendar feed (when reachable via Electron IPC / proxy)
 * 2. Official published central bank & statutory macro schedules (FOMC, US NFP, US CPI, RBI MPC, ECB, BOE)
 *    with strict provenance (`LIVE_FEED` vs `SCHEDULED` — never fabricating forecast/actual values).
 *
 * Features symbol-aware currency filtering (Crypto -> USD, Metals -> USD, Forex -> Base+Quote+USD,
 * NSE/India -> INR+USD), pixel-space marker clustering on the chart timeline, and upcoming event countdowns.
 */

export type EconomicNewsImpact = 'high' | 'medium' | 'low' | 'holiday';
export type EconomicNewsImpactFilter = 'high' | 'high_medium' | 'all';
export type EconomicNewsCurrencyScope = 'auto' | 'all_major';
export type EconomicNewsSource = 'LIVE_FEED' | 'SCHEDULED';
export type EconomicEventCategory =
  | 'growth'
  | 'inflation'
  | 'employment'
  | 'central_bank'
  | 'bonds'
  | 'housing'
  | 'consumer_surveys'
  | 'business_surveys'
  | 'speeches'
  | 'misc';

export interface EconomicNewsEvent {
  id: string;
  title: string;
  shortTitle: string;
  currency: string;
  impact: EconomicNewsImpact;
  timeMs: number;
  isAllDay?: boolean;
  forecast?: string;
  previous?: string;
  actual?: string;
  source: EconomicNewsSource;
}

export interface EconomicNewsFeedResponse {
  items: EconomicNewsEvent[];
  source: 'LIVE_FEED' | 'UNAVAILABLE';
  updatedAtMs: number;
}

export interface EconomicNewsMarkerCluster {
  id: string;
  timeMs: number;
  timeSec: number;
  x: number;
  maxImpact: EconomicNewsImpact;
  primaryCurrency: string;
  events: EconomicNewsEvent[];
  isUpcoming: boolean;
}

export interface UpcomingEconomicEventSummary {
  event: EconomicNewsEvent;
  countdownText: string;
  remainMs: number;
  isImminent: boolean; // <= 30 min
}

const MAJOR_CURRENCIES = new Set(['USD', 'EUR', 'GBP', 'JPY', 'INR', 'AUD', 'CAD', 'CHF', 'NZD', 'CNY']);
const KNOWN_FOREX_CODES = ['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF', 'INR', 'CNY'] as const;

const TV_COUNTRY_TO_CURRENCY: Record<string, string> = {
  US: 'USD',
  EU: 'EUR',
  EMU: 'EUR',
  EA: 'EUR',
  DE: 'EUR',
  FR: 'EUR',
  IT: 'EUR',
  ES: 'EUR',
  GB: 'GBP',
  UK: 'GBP',
  JP: 'JPY',
  IN: 'INR',
  AU: 'AUD',
  CA: 'CAD',
  CH: 'CHF',
  NZ: 'NZD',
  CN: 'CNY',
};

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

export function abbreviateEconomicEventTitle(rawTitle: string, currency?: string): string {
  const t = String(rawTitle || '').trim();
  const u = t.toUpperCase();
  const curr = String(currency || '').trim().toUpperCase();
  if (u.includes('FOMC') && u.includes('PRESS')) return 'FOMC Press';
  if (u.includes('FOMC') || u.includes('FEDERAL FUNDS RATE') || u.includes('FED INTEREST RATE')) return 'FOMC';
  if (u.includes('POWELL')) return 'Powell';
  if (u.includes('NON-FARM') || u.includes('NONFARM') || u.includes('NON FARM') || u.includes('NFP')) return 'NFP';
  if (u.includes('CORE CPI') || u.includes('CORE INFLATION RATE')) return 'Core CPI';
  if (u.includes('CPI') || u.includes('INFLATION RATE')) return 'CPI';
  if (u.includes('CORE PCE')) return 'Core PCE';
  if (u.includes('PCE')) return 'PCE';
  if (u.includes('CORE PPI')) return 'Core PPI';
  if (u.includes('PPI')) return 'PPI';
  if (u.includes('RBI') && (u.includes('MPC') || u.includes('REPO') || u.includes('RATE'))) return 'RBI MPC';
  if (u.includes('ECB') && (u.includes('RATE') || u.includes('MONETARY') || u.includes('PRESS'))) return 'ECB Rate';
  if (u.includes('BOE') || u.includes('OFFICIAL BANK RATE') || u.includes('MPC OFFICIAL')) return 'BOE Rate';
  if (u.includes('BOJ') && (u.includes('RATE') || u.includes('POLICY'))) return 'BOJ Rate';
  if (u.includes('RBA') && (u.includes('RATE') || u.includes('CASH') || u.includes('POLICY'))) return 'RBA Rate';
  if (u.includes('BOC') && (u.includes('RATE') || u.includes('POLICY'))) return 'BOC Rate';
  if (u.includes('RBNZ') && (u.includes('RATE') || u.includes('CASH') || u.includes('OCR'))) return 'RBNZ Rate';
  if (u.includes('SNB') && (u.includes('RATE') || u.includes('POLICY'))) return 'SNB Rate';
  if (u === 'INTEREST RATE' || u.includes('INTEREST RATE DECISION')) {
    if (curr === 'USD') return 'FOMC';
    if (curr === 'EUR') return 'ECB Rate';
    if (curr === 'GBP') return 'BOE Rate';
    if (curr === 'INR') return 'RBI MPC';
    if (curr === 'JPY') return 'BOJ Rate';
    if (curr === 'AUD') return 'RBA Rate';
    if (curr === 'CAD') return 'BOC Rate';
    if (curr === 'NZD') return 'RBNZ Rate';
    if (curr === 'CHF') return 'SNB Rate';
    return 'Rate Dec.';
  }
  if (u.includes('GDP')) return 'GDP';
  if (u.includes('UNEMPLOYMENT CLAIMS') || u.includes('JOBLESS')) return 'Jobless';
  if (u.includes('UNEMPLOYMENT RATE')) return 'Unemp.';
  if (u.includes('RETAIL SALES')) return 'Retail';
  if (u.includes('ISM MANUFACTURING')) return 'ISM Mfg';
  if (u.includes('ISM SERVICES')) return 'ISM Svc';
  if (u.includes('PMI')) return 'PMI';
  if (u.includes('JOLTS')) return 'JOLTS';
  if (u.includes('ADP')) return 'ADP';
  if (t.length <= 14) return t;
  return `${t.slice(0, 13).trim()}…`;
}

export function getEconomicImpactColor(impact: EconomicNewsImpact, isLight: boolean): string {
  if (impact === 'high') return isLight ? '#D62828' : '#F23645';
  if (impact === 'medium') return isLight ? '#EA7317' : '#F59E0B';
  if (impact === 'low') return isLight ? '#D9A700' : '#EAB308';
  return isLight ? '#A8B0BC' : '#7C8596';
}

export function parseEconomicNumericValue(raw?: string): number | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/,/g, '').replace(/[$€£¥₹%]/g, '');
  const match = cleaned.match(/^([+-]?\d+(?:\.\d+)?)([KMBT])?$/i);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num)) return null;
  const suffix = (match[2] || '').toUpperCase();
  const mult =
    suffix === 'K' ? 1e3 : suffix === 'M' ? 1e6 : suffix === 'B' ? 1e9 : suffix === 'T' ? 1e12 : 1;
  return num * mult;
}

/**
 * Compares Actual vs Forecast value in Forex Factory convention (green = better for currency,
 * red = worse for currency; inverts polarity for Unemployment / Jobless Claims / Layoffs releases).
 */
export function compareEconomicActualVsForecast(
  actual?: string,
  forecast?: string,
  title?: string,
): 'better' | 'worse' | 'inline' | null {
  const a = parseEconomicNumericValue(actual);
  const f = parseEconomicNumericValue(forecast);
  if (a === null || f === null) return null;
  if (Math.abs(a - f) < 1e-9) return 'inline';
  const u = String(title || '').toUpperCase();
  const lowerIsBetter =
    u.includes('UNEMPLOYMENT') ||
    u.includes('JOBLESS') ||
    u.includes('CLAIMANT COUNT') ||
    u.includes('JOB CUTS') ||
    u.includes('LAYOFFS');
  if (lowerIsBetter) {
    return a < f ? 'better' : 'worse';
  }
  return a > f ? 'better' : 'worse';
}

export function classifyEconomicEventCategory(rawTitle: string): EconomicEventCategory {
  const u = String(rawTitle || '').trim().toUpperCase();
  if (
    u.includes('SPEAKS') ||
    u.includes('SPEECH') ||
    u.includes('TESTIF') ||
    u.includes('REMARKS') ||
    u.includes('PRESS CONFERENCE')
  ) {
    return 'speeches';
  }
  if (
    u.includes('CPI') ||
    u.includes('PCE') ||
    u.includes('PPI') ||
    u.includes('INFLATION') ||
    u.includes('DEFLATOR') ||
    u.includes('IMPORT PRICES') ||
    u.includes('EXPORT PRICES') ||
    u.includes('TRIMMED MEAN') ||
    u.includes('MEDIAN CPI')
  ) {
    return 'inflation';
  }
  if (
    u.includes('NFP') ||
    u.includes('NON-FARM') ||
    u.includes('NONFARM') ||
    u.includes('UNEMPLOYMENT') ||
    u.includes('EMPLOYMENT') ||
    u.includes('JOBLESS') ||
    u.includes('CLAIMS') ||
    u.includes('PAYROLL') ||
    u.includes('JOLTS') ||
    u.includes('ADP') ||
    u.includes('HOURLY EARNINGS') ||
    u.includes('CLAIMANT')
  ) {
    return 'employment';
  }
  if (
    u.includes('FOMC') ||
    u.includes('FEDERAL FUNDS') ||
    u.includes('MONETARY POLICY') ||
    u.includes('RATE DECISION') ||
    u.includes('CASH RATE') ||
    u.includes('BANK RATE') ||
    u.includes('REFINANCING RATE') ||
    u.includes('MPC') ||
    u.includes('INTEREST RATE') ||
    u.includes('MINUTES') ||
    u.includes('BOJ') ||
    u.includes('ECB') ||
    u.includes('RBI') ||
    u.includes('RBA') ||
    u.includes('BOC') ||
    u.includes('RBNZ') ||
    u.includes('SNB')
  ) {
    return 'central_bank';
  }
  if (
    u.includes('BOND') ||
    u.includes('AUCTION') ||
    u.includes('TREASURY') ||
    u.includes('10-Y') ||
    u.includes('30-Y') ||
    u.includes('2-Y') ||
    u.includes('YIELD')
  ) {
    return 'bonds';
  }
  if (
    u.includes('HOUSING') ||
    u.includes('HOME SALES') ||
    u.includes('BUILDING PERMIT') ||
    u.includes('MORTGAGE') ||
    u.includes('HOUSE PRICE') ||
    u.includes('HPI') ||
    u.includes('CONSTRUCTION') ||
    u.includes('NAHB')
  ) {
    return 'housing';
  }
  if (
    u.includes('CONSUMER CONFIDENCE') ||
    u.includes('CONSUMER SENTIMENT') ||
    u.includes('MICHIGAN') ||
    u.includes('UOM') ||
    u.includes('GFK') ||
    u.includes('ZEW')
  ) {
    return 'consumer_surveys';
  }
  if (
    u.includes('PMI') ||
    u.includes('ISM') ||
    u.includes('IFO') ||
    u.includes('TANKAN') ||
    u.includes('EMPIRE STATE') ||
    u.includes('PHILLY FED') ||
    u.includes('BUSINESS CONFIDENCE') ||
    u.includes('BUSINESS') ||
    u.includes('MANUFACTURING INDEX') ||
    u.includes('SERVICES INDEX')
  ) {
    return 'business_surveys';
  }
  if (
    u.includes('GDP') ||
    u.includes('RETAIL SALES') ||
    u.includes('INDUSTRIAL PRODUCTION') ||
    u.includes('TRADE BALANCE') ||
    u.includes('DURABLE GOODS') ||
    u.includes('FACTORY ORDERS') ||
    u.includes('CURRENT ACCOUNT')
  ) {
    return 'growth';
  }
  return 'misc';
}

export function getEconomicCurrencyBadge(currency: string): { code: string; color: string } {
  switch (currency.toUpperCase()) {
    case 'USD':
      return { code: 'US', color: '#3B82F6' };
    case 'EUR':
      return { code: 'EU', color: '#6366F1' };
    case 'GBP':
      return { code: 'UK', color: '#8B5CF6' };
    case 'JPY':
      return { code: 'JP', color: '#EC4899' };
    case 'INR':
      return { code: 'IN', color: '#F97316' };
    case 'AUD':
      return { code: 'AU', color: '#14B8A6' };
    case 'CAD':
      return { code: 'CA', color: '#EF4444' };
    case 'CHF':
      return { code: 'CH', color: '#E11D48' };
    default:
      return { code: currency.slice(0, 2).toUpperCase() || 'GL', color: '#64748B' };
  }
}

/**
 * Parses Forex Factory / FairEconomy public JSON entries into canonical EconomicNewsEvent objects.
 */
export function parseForexFactoryFeedItems(
  raw: unknown,
  options?: { includeHolidays?: boolean },
): EconomicNewsEvent[] {
  if (!Array.isArray(raw)) return [];
  const includeHolidays = Boolean(options?.includeHolidays);
  const out: EconomicNewsEvent[] = [];

  for (let i = 0; i < raw.length; i++) {
    const row = raw[i] as Record<string, unknown> | null;
    if (!row || typeof row !== 'object') continue;
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    const country = typeof row.country === 'string' ? row.country.trim().toUpperCase() : '';
    const dateStr = typeof row.date === 'string' ? row.date.trim() : '';
    const rawImpact = typeof row.impact === 'string' ? row.impact.trim().toLowerCase() : '';
    if (!title || !country || !dateStr) continue;

    let impact: EconomicNewsImpact;
    if (rawImpact === 'high') impact = 'high';
    else if (rawImpact === 'medium') impact = 'medium';
    else if (rawImpact === 'low') impact = 'low';
    else if (rawImpact === 'holiday' && includeHolidays) impact = 'holiday';
    else continue;

    const timeMs = Date.parse(dateStr);
    if (!Number.isFinite(timeMs)) continue;

    const forecast = typeof row.forecast === 'string' && row.forecast.trim() ? row.forecast.trim() : undefined;
    const previous = typeof row.previous === 'string' && row.previous.trim() ? row.previous.trim() : undefined;
    const actual = typeof row.actual === 'string' && row.actual.trim() ? row.actual.trim() : undefined;
    const isAllDay = impact === 'holiday' || title.toLowerCase().includes('bank holiday');

    out.push({
      id: `ff-${country}-${timeMs}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 28)}`,
      title,
      shortTitle: abbreviateEconomicEventTitle(title, country),
      currency: country,
      impact,
      timeMs,
      ...(isAllDay ? { isAllDay: true } : {}),
      forecast,
      previous,
      actual,
      source: 'LIVE_FEED',
    });
  }

  return out;
}

/**
 * Formats numeric TradingView economic calendar values with unit (`%`, `$`, etc.) and scale (`K`, `M`, `B`, `T`).
 */
export function formatTradingViewEconomicMetric(
  val: unknown,
  unit?: unknown,
  scale?: unknown,
): string | undefined {
  if (val === null || val === undefined) return undefined;
  let num: number;
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return undefined;
    num = val;
  } else if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return trimmed;
    num = parsed;
  } else {
    return undefined;
  }

  const rounded = Math.round(num * 1000) / 1000;
  const safeNum = Object.is(rounded, -0) ? 0 : rounded;
  const isNeg = safeNum < 0;
  const absStr = String(Math.abs(safeNum));
  const signedStr = isNeg ? `-${absStr}` : absStr;

  const rawScale = typeof scale === 'string' ? scale.trim().toUpperCase() : '';
  let scaleSuffix = '';
  if (rawScale === 'K' || rawScale.startsWith('THOUSAND')) scaleSuffix = 'K';
  else if (rawScale === 'M' || rawScale.startsWith('MILLION')) scaleSuffix = 'M';
  else if (rawScale === 'B' || rawScale.startsWith('BILLION')) scaleSuffix = 'B';
  else if (rawScale === 'T' || rawScale.startsWith('TRILLION')) scaleSuffix = 'T';

  const rawUnit = typeof unit === 'string' ? unit.trim() : '';
  const upperUnit = rawUnit.toUpperCase();

  if (rawUnit === '%') {
    return `${signedStr}${scaleSuffix}%`;
  }
  if (rawUnit === '$' || rawUnit === '€' || rawUnit === '£' || rawUnit === '¥' || rawUnit === '₹') {
    return `${isNeg ? '-' : ''}${rawUnit}${absStr}${scaleSuffix}`;
  }
  if (!scaleSuffix && (upperUnit === 'K' || upperUnit === 'M' || upperUnit === 'B' || upperUnit === 'T')) {
    return `${signedStr}${upperUnit}`;
  }
  if (scaleSuffix) {
    return `${signedStr}${scaleSuffix}`;
  }
  return signedStr;
}

/**
 * Parses TradingView public Economic Calendar API responses (`{ result: [...] }` or `[...]`)
 * containing real historical & live Actual, Forecast, and Previous values.
 */
export function parseTradingViewEconomicEvents(raw: unknown): EconomicNewsEvent[] {
  const rows: unknown[] = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { result?: unknown }).result)
      ? ((raw as { result: unknown[] }).result)
      : [];
  if (rows.length === 0) return [];

  const out: EconomicNewsEvent[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] as Record<string, unknown> | null;
    if (!row || typeof row !== 'object') continue;

    const rawTitle =
      (typeof row.title === 'string' && row.title.trim()) ||
      (typeof row.indicator === 'string' && row.indicator.trim()) ||
      '';
    const rawCountry = typeof row.country === 'string' ? row.country.trim().toUpperCase() : '';
    const rawCurrency = typeof row.currency === 'string' ? row.currency.trim().toUpperCase() : '';
    const currency =
      rawCurrency.length === 3
        ? rawCurrency
        : TV_COUNTRY_TO_CURRENCY[rawCountry] || rawCountry;
    const dateStr = typeof row.date === 'string' ? row.date.trim() : '';
    if (!rawTitle || !currency || !dateStr) continue;

    const timeMs = Date.parse(dateStr);
    if (!Number.isFinite(timeMs)) continue;

    let impact: EconomicNewsImpact = 'low';
    if (typeof row.importance === 'number' && Number.isFinite(row.importance)) {
      impact = row.importance >= 1 ? 'high' : row.importance === 0 ? 'medium' : 'low';
    } else if (typeof row.importance === 'string') {
      const impStr = row.importance.trim().toLowerCase();
      if (impStr === 'high' || impStr === '1') impact = 'high';
      else if (impStr === 'medium' || impStr === '0') impact = 'medium';
      else if (impStr === 'holiday') impact = 'holiday';
      else impact = 'low';
    }

    const actual = formatTradingViewEconomicMetric(row.actual, row.unit, row.scale);
    const forecast = formatTradingViewEconomicMetric(row.forecast, row.unit, row.scale);
    const previous = formatTradingViewEconomicMetric(row.previous, row.unit, row.scale);
    const slug = rawTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32);
    const id = `tv-${currency}-${timeMs}-${slug}`;
    if (seen.has(id)) continue;
    seen.add(id);

    out.push({
      id,
      title: rawTitle,
      shortTitle: abbreviateEconomicEventTitle(rawTitle, currency),
      currency,
      impact,
      timeMs,
      ...(actual !== undefined ? { actual } : {}),
      ...(forecast !== undefined ? { forecast } : {}),
      ...(previous !== undefined ? { previous } : {}),
      source: 'LIVE_FEED',
    });
  }

  return out;
}

function getReleasePeriodTag(title: string): 'm' | 'q' | 'y' | '' {
  const u = title.toUpperCase();
  if (/\b(Y\/Y|YOY|ANNUAL|YEARLY)\b/.test(u)) return 'y';
  if (/\b(Q\/Q|QOQ|QUARTERLY)\b/.test(u)) return 'q';
  if (/\b(M\/M|MOM|MONTHLY)\b/.test(u)) return 'm';
  return '';
}

function extractReleaseTokens(title: string): Set<string> {
  const stop = new Set([
    'us', 'uk', 'eu', 'final', 'prelim', 'preliminary', 'flash', 'advance', 'revised',
    'est', 'estimate', 'rate', 'index', 'growth', 'change', 'm', 'q', 'y', 'mom', 'qoq', 'yoy',
    'price', 'sa', 'nsa', 'the', 'of', 'in', 'for', 'and', 'to', 's',
  ]);
  const normalized = title
    .toLowerCase()
    .replace(/\binflation\b/g, 'cpi')
    .replace(/\bnon[\s-]?farm\b/g, 'nfp')
    .replace(/\bfederal\s+funds\b/g, 'fomc')
    .replace(/\binterest\s+rate\b/g, 'rate_decision')
    .replace(/[^a-z0-9_]+/g, ' ')
    .trim();
  const tokens = new Set<string>();
  for (const tok of normalized.split(/\s+/)) {
    if (!tok || tok.length <= 1 || stop.has(tok)) continue;
    tokens.add(tok);
  }
  return tokens;
}

function areSameLiveEconomicRelease(a: EconomicNewsEvent, b: EconomicNewsEvent): boolean {
  if (a.currency !== b.currency) return false;
  if (Math.abs(a.timeMs - b.timeMs) > 5 * 60_000) return false;

  const ua = a.title.toUpperCase();
  const ub = b.title.toUpperCase();
  if (ua === ub) return true;

  // Preserve Core vs Headline distinction (Core CPI != CPI, Core PCE != PCE, Core Retail != Retail)
  if (ua.includes('CORE') !== ub.includes('CORE')) return false;

  // Preserve MoM vs YoY vs QoQ distinction when both specify a period
  const pa = getReleasePeriodTag(a.title);
  const pb = getReleasePeriodTag(b.title);
  if (pa && pb && pa !== pb) return false;

  const catA = getDedupCategory(a);
  const catB = getDedupCategory(b);
  if (
    catA === catB &&
    (catA === 'FOMC' ||
      catA === 'NFP' ||
      catA === 'CPI' ||
      catA === 'RBI' ||
      catA === 'ECB' ||
      catA === 'BOE')
  ) {
    return true;
  }

  const tokA = extractReleaseTokens(a.title);
  const tokB = extractReleaseTokens(b.title);
  if (tokA.size === 0 || tokB.size === 0) return false;

  let overlap = 0;
  for (const t of tokA) {
    if (tokB.has(t)) overlap++;
  }
  const minSize = Math.min(tokA.size, tokB.size);
  if (overlap === minSize) return true;
  return overlap / (tokA.size + tokB.size - overlap) >= 0.5;
}

function impactTierRank(imp: EconomicNewsImpact): number {
  return imp === 'high' ? 3 : imp === 'medium' ? 2 : imp === 'low' ? 1 : 0;
}

/**
 * Merges TradingView historical+live calendar events (primary — has real Actual/Forecast/Previous
 * across 80 days) with Forex Factory / FairEconomy events (adds Bank Holidays, fills any missing
 * Forecast/Previous, upgrades High-Impact tags, and acts as live fallback).
 */
export function mergeLiveEconomicCalendarFeeds(
  tvEvents: readonly EconomicNewsEvent[],
  ffEvents: readonly EconomicNewsEvent[],
): EconomicNewsEvent[] {
  const merged: EconomicNewsEvent[] = [];
  const seenIds = new Set<string>();
  const tvByCurrencyDay = new Map<string, EconomicNewsEvent[]>();

  for (const ev of tvEvents) {
    if (!ev?.id || seenIds.has(ev.id)) continue;
    seenIds.add(ev.id);
    const copy = { ...ev };
    merged.push(copy);
    if (copy.impact !== 'holiday') {
      const bucketKey = `${copy.currency}:${Math.floor(copy.timeMs / DAY_MS)}`;
      let list = tvByCurrencyDay.get(bucketKey);
      if (!list) {
        list = [];
        tvByCurrencyDay.set(bucketKey, list);
      }
      list.push(copy);
    }
  }

  const seenHolidays = new Set<string>();

  for (const ff of ffEvents) {
    if (!ff?.id) continue;
    if (ff.impact === 'holiday') {
      const dayBucket = Math.floor(ff.timeMs / DAY_MS);
      const holKey = `${ff.currency}:${dayBucket}:${ff.title.toLowerCase()}`;
      if (seenHolidays.has(holKey)) continue;
      seenHolidays.add(holKey);
      merged.push({ ...ff });
      continue;
    }

    const dayBucket = Math.floor(ff.timeMs / DAY_MS);
    let match: EconomicNewsEvent | undefined;
    for (let d = dayBucket - 1; d <= dayBucket + 1 && !match; d++) {
      const bucket = tvByCurrencyDay.get(`${ff.currency}:${d}`);
      if (!bucket) continue;
      match = bucket.find((tv) => areSameLiveEconomicRelease(tv, ff));
    }

    if (match) {
      if (!match.actual && ff.actual) match.actual = ff.actual;
      if (!match.forecast && ff.forecast) match.forecast = ff.forecast;
      if (!match.previous && ff.previous) match.previous = ff.previous;
      if (impactTierRank(ff.impact) > impactTierRank(match.impact)) {
        match.impact = ff.impact;
      }
      continue;
    }

    if (!seenIds.has(ff.id)) {
      seenIds.add(ff.id);
      merged.push({ ...ff });
    }
  }

  return merged.sort((a, b) => a.timeMs - b.timeMs);
}

/**
 * Resolves relevant macro currencies for the active chart symbol so traders only see
 * events that genuinely move their instrument.
 */
export function resolveRelevantCurrenciesForSymbol(
  symbol: string,
  instrumentId?: string,
  provider?: string,
): Set<string> {
  const sym = String(symbol || '').trim().toUpperCase();
  const inst = String(instrumentId || '').trim().toUpperCase();
  const prov = String(provider || '').trim().toUpperCase();

  // Indian Equity / Derivatives (NSE, BSE, MCX, FYERS)
  if (
    prov === 'FYERS' ||
    prov === 'NSE' ||
    prov === 'BSE' ||
    prov === 'MCX' ||
    inst.startsWith('FYERS:') ||
    inst.startsWith('NSE:') ||
    inst.startsWith('BSE:') ||
    inst.startsWith('MCX:') ||
    sym.includes('NIFTY') ||
    sym.includes('SENSEX') ||
    sym.endsWith('-EQ') ||
    sym.endsWith('-INDEX')
  ) {
    return new Set(['INR', 'USD']);
  }

  // Crypto (24/7 USD-driven macro catalysts; preserve INR/EUR/GBP quote currency when traded directly)
  if (
    prov.startsWith('BINANCE') ||
    prov.startsWith('COINDCX') ||
    sym.endsWith('USDT') ||
    sym.endsWith('USDC') ||
    sym.startsWith('BTC') ||
    sym.startsWith('ETH') ||
    sym.startsWith('SOL')
  ) {
    const out = new Set<string>(['USD']);
    const cleanCrypto = (sym.includes(':') ? sym.split(':').pop() || sym : sym).replace(/[^A-Z]/g, '');
    if (cleanCrypto.endsWith('INR')) out.add('INR');
    else if (cleanCrypto.endsWith('EUR')) out.add('EUR');
    else if (cleanCrypto.endsWith('GBP')) out.add('GBP');
    else if (cleanCrypto.endsWith('JPY')) out.add('JPY');
    return out;
  }

  // Extract bare pair/index identifier (keep digits for indices like US500, US30, DE40, UK100, JP225)
  const bare = sym.includes(':') ? sym.split(':').pop() || sym : sym;
  const cleanAlnum = bare.replace(/[^A-Z0-9]/g, '');
  const clean = bare.replace(/[^A-Z]/g, '');

  // Regional European / UK / Japanese indices -> primary central bank + USD
  if (
    cleanAlnum.startsWith('DE40') ||
    cleanAlnum.startsWith('GER40') ||
    cleanAlnum.startsWith('DAX') ||
    cleanAlnum.startsWith('EU50') ||
    cleanAlnum.startsWith('STOXX50')
  ) {
    return new Set(['EUR', 'USD']);
  }
  if (cleanAlnum.startsWith('UK100') || cleanAlnum.startsWith('FTSE')) {
    return new Set(['GBP', 'USD']);
  }
  if (cleanAlnum.startsWith('JP225') || cleanAlnum.startsWith('NIKKEI')) {
    return new Set(['JPY', 'USD']);
  }

  // Metals / Oil / US Indices -> USD
  if (
    cleanAlnum.startsWith('XAU') ||
    cleanAlnum.startsWith('XAG') ||
    cleanAlnum.startsWith('USOIL') ||
    cleanAlnum.startsWith('UKOIL') ||
    cleanAlnum.startsWith('WTI') ||
    cleanAlnum.startsWith('BRENT') ||
    cleanAlnum.startsWith('DXY') ||
    cleanAlnum.startsWith('USTEC') ||
    cleanAlnum.startsWith('US500') ||
    cleanAlnum.startsWith('US30') ||
    cleanAlnum.startsWith('NAS') ||
    cleanAlnum.startsWith('NDX') ||
    cleanAlnum.startsWith('DJI') ||
    cleanAlnum.startsWith('SPX')
  ) {
    return new Set(['USD']);
  }

  // Standard 6-letter Forex pairs (e.g. EURGBP, GBPJPY, AUDCAD)
  if (clean.length === 6) {
    const base = clean.slice(0, 3);
    const quote = clean.slice(3, 6);
    const matched = new Set<string>(['USD']); // Major USD events move all FX pairs
    if (KNOWN_FOREX_CODES.includes(base as (typeof KNOWN_FOREX_CODES)[number])) matched.add(base);
    if (KNOWN_FOREX_CODES.includes(quote as (typeof KNOWN_FOREX_CODES)[number])) matched.add(quote);
    return matched;
  }

  return new Set(['USD']);
}

function isUsDstActive(year: number, monthZeroIdx: number, day: number): boolean {
  const marchFirstDow = new Date(Date.UTC(year, 2, 1)).getUTCDay();
  const secondSunMarch = 1 + ((7 - marchFirstDow) % 7) + 7;
  const novFirstDow = new Date(Date.UTC(year, 10, 1)).getUTCDay();
  const firstSunNov = 1 + ((7 - novFirstDow) % 7);
  const ts = Date.UTC(year, monthZeroIdx, day, 12, 0, 0);
  const start = Date.UTC(year, 2, secondSunMarch, 7, 0, 0);
  const end = Date.UTC(year, 10, firstSunNov, 6, 0, 0);
  return ts >= start && ts < end;
}

function isEuUkDstActive(year: number, monthZeroIdx: number, day: number): boolean {
  // EU & UK DST: Last Sunday of March 01:00 UTC -> Last Sunday of October 01:00 UTC
  const mar31Dow = new Date(Date.UTC(year, 2, 31)).getUTCDay();
  const lastSunMar = 31 - mar31Dow;
  const oct31Dow = new Date(Date.UTC(year, 9, 31)).getUTCDay();
  const lastSunOct = 31 - oct31Dow;
  const ts = Date.UTC(year, monthZeroIdx, day, 12, 0, 0);
  const start = Date.UTC(year, 2, lastSunMar, 1, 0, 0);
  const end = Date.UTC(year, 9, lastSunOct, 1, 0, 0);
  return ts >= start && ts < end;
}

function usEasternToUtcMs(year: number, month1To12: number, day: number, hourEt: number, minEt = 0): number {
  const offsetHours = isUsDstActive(year, month1To12 - 1, day) ? 4 : 5;
  return Date.UTC(year, month1To12 - 1, day, hourEt + offsetHours, minEt, 0);
}

// Official published Federal Reserve FOMC Rate Decision dates (14:00 ET)
const OFFICIAL_FOMC_DATES: ReadonlyArray<readonly [number, number, number]> = [
  // 2025
  [2025, 1, 29], [2025, 3, 19], [2025, 5, 7], [2025, 6, 18],
  [2025, 7, 30], [2025, 9, 17], [2025, 10, 29], [2025, 12, 10],
  // 2026
  [2026, 1, 28], [2026, 3, 18], [2026, 4, 29], [2026, 6, 17],
  [2026, 7, 29], [2026, 9, 16], [2026, 10, 28], [2026, 12, 9],
  // 2027
  [2027, 1, 27], [2027, 3, 17], [2027, 4, 28], [2027, 6, 9],
  [2027, 7, 28], [2027, 9, 15], [2027, 10, 27], [2027, 12, 8],
];

// Official bi-monthly RBI Monetary Policy Committee (MPC) decision dates (10:00 IST = 04:30 UTC)
const OFFICIAL_RBI_MPC_DATES: ReadonlyArray<readonly [number, number, number]> = [
  // 2025
  [2025, 2, 7], [2025, 4, 9], [2025, 6, 6], [2025, 8, 6], [2025, 10, 1], [2025, 12, 5],
  // 2026
  [2026, 2, 6], [2026, 4, 8], [2026, 6, 5], [2026, 8, 7], [2026, 10, 7], [2026, 12, 4],
  // 2027
  [2027, 2, 5], [2027, 4, 7], [2027, 6, 4], [2027, 8, 6], [2027, 10, 6], [2027, 12, 3],
];

// Official ECB Governing Council Monetary Policy dates (13:15 CET / 12:15 UTC approx)
const OFFICIAL_ECB_DATES: ReadonlyArray<readonly [number, number, number]> = [
  [2025, 1, 30], [2025, 3, 6], [2025, 4, 17], [2025, 6, 5],
  [2025, 7, 24], [2025, 9, 11], [2025, 10, 30], [2025, 12, 18],
  [2026, 2, 5], [2026, 3, 19], [2026, 4, 30], [2026, 6, 11],
  [2026, 7, 23], [2026, 9, 10], [2026, 10, 29], [2026, 12, 17],
  [2027, 2, 4], [2027, 3, 18], [2027, 4, 29], [2027, 6, 10],
  [2027, 7, 22], [2027, 9, 9], [2027, 10, 28], [2027, 12, 16],
];

// Official BOE MPC Policy dates (12:00 London = 11:00 BST / 12:00 GMT)
const OFFICIAL_BOE_DATES: ReadonlyArray<readonly [number, number, number]> = [
  [2025, 2, 6], [2025, 3, 20], [2025, 5, 8], [2025, 6, 19],
  [2025, 8, 7], [2025, 9, 18], [2025, 11, 6], [2025, 12, 18],
  [2026, 2, 5], [2026, 3, 19], [2026, 4, 30], [2026, 6, 18],
  [2026, 8, 6], [2026, 9, 17], [2026, 11, 5], [2026, 12, 17],
  [2027, 2, 4], [2027, 3, 18], [2027, 5, 6], [2027, 6, 17],
  [2027, 8, 5], [2027, 9, 16], [2027, 11, 4], [2027, 12, 16],
];

/**
 * Generates official published & statutory high-impact macro release dates within `[fromMs, toMs]`.
 * Never fabricates forecast/actual values — strictly tagged `source: 'SCHEDULED'`.
 */
export function buildOfficialMacroSchedule(fromMs: number, toMs: number): EconomicNewsEvent[] {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs < fromMs) return [];

  const events: EconomicNewsEvent[] = [];
  const pushIfInRange = (ev: EconomicNewsEvent) => {
    if (ev.timeMs >= fromMs && ev.timeMs <= toMs) {
      events.push(ev);
    }
  };

  // 1. Official FOMC Rate Decisions (14:00 ET)
  for (const [y, m, d] of OFFICIAL_FOMC_DATES) {
    const timeMs = usEasternToUtcMs(y, m, d, 14, 0);
    pushIfInRange({
      id: `sched-fomc-${y}-${m}-${d}`,
      title: 'FOMC Federal Funds Rate Decision',
      shortTitle: 'FOMC',
      currency: 'USD',
      impact: 'high',
      timeMs,
      source: 'SCHEDULED',
    });
  }

  // 2. Official RBI MPC Rate Decisions (10:00 IST = 04:30 UTC)
  for (const [y, m, d] of OFFICIAL_RBI_MPC_DATES) {
    const timeMs = Date.UTC(y, m - 1, d, 4, 30, 0);
    pushIfInRange({
      id: `sched-rbi-${y}-${m}-${d}`,
      title: 'RBI Monetary Policy (MPC) Rate Decision',
      shortTitle: 'RBI MPC',
      currency: 'INR',
      impact: 'high',
      timeMs,
      source: 'SCHEDULED',
    });
  }

  // 3. Official ECB Monetary Policy Decisions (14:15 CET = 13:15 UTC winter / 12:15 UTC summer)
  for (const [y, m, d] of OFFICIAL_ECB_DATES) {
    const isCest = isEuUkDstActive(y, m - 1, d);
    const timeMs = Date.UTC(y, m - 1, d, isCest ? 12 : 13, 15, 0);
    pushIfInRange({
      id: `sched-ecb-${y}-${m}-${d}`,
      title: 'ECB Main Refinancing Rate Decision',
      shortTitle: 'ECB Rate',
      currency: 'EUR',
      impact: 'high',
      timeMs,
      source: 'SCHEDULED',
    });
  }

  // 4. Official BOE Monetary Policy Decisions (12:00 London = 11:00 UTC BST / 12:00 UTC GMT)
  for (const [y, m, d] of OFFICIAL_BOE_DATES) {
    const isBst = isEuUkDstActive(y, m - 1, d);
    const timeMs = Date.UTC(y, m - 1, d, isBst ? 11 : 12, 0, 0);
    pushIfInRange({
      id: `sched-boe-${y}-${m}-${d}`,
      title: 'BOE Official Bank Rate Decision',
      shortTitle: 'BOE Rate',
      currency: 'GBP',
      impact: 'high',
      timeMs,
      source: 'SCHEDULED',
    });
  }

  // 5. Monthly Statutory Releases: US NFP (1st Friday 08:30 ET) & US CPI (2nd Wednesday 08:30 ET)
  //    & India CPI (12th of month, 17:30 IST = 12:00 UTC, shifted to Friday if weekend)
  const startDt = new Date(fromMs);
  const endDt = new Date(toMs);
  const startYM = startDt.getUTCFullYear() * 12 + startDt.getUTCMonth();
  const endYM = endDt.getUTCFullYear() * 12 + endDt.getUTCMonth();

  for (let ym = startYM; ym <= endYM; ym++) {
    const y = Math.floor(ym / 12);
    const m0 = ym % 12;
    const m1 = m0 + 1;

    // 1st Friday of month -> US Non-Farm Payrolls (NFP)
    const firstDow = new Date(Date.UTC(y, m0, 1)).getUTCDay();
    const firstFriday = 1 + ((5 - firstDow + 7) % 7);
    // If Jan 1 is Friday, BLS releases on 2nd Friday (Jan 8)
    const nfpDay = m1 === 1 && firstFriday === 1 ? 8 : firstFriday;
    pushIfInRange({
      id: `sched-nfp-${y}-${m1}-${nfpDay}`,
      title: 'US Non-Farm Employment Change (NFP)',
      shortTitle: 'NFP',
      currency: 'USD',
      impact: 'high',
      timeMs: usEasternToUtcMs(y, m1, nfpDay, 8, 30),
      source: 'SCHEDULED',
    });

    // 2nd Wednesday of month (BLS typical window 10th–15th) -> US CPI
    const firstWed = 1 + ((3 - firstDow + 7) % 7);
    const cpiDay = firstWed + 7 <= 10 ? firstWed + 14 : firstWed + 7;
    pushIfInRange({
      id: `sched-cpi-${y}-${m1}-${cpiDay}`,
      title: 'US Consumer Price Index (CPI y/y)',
      shortTitle: 'CPI',
      currency: 'USD',
      impact: 'high',
      timeMs: usEasternToUtcMs(y, m1, cpiDay, 8, 30),
      source: 'SCHEDULED',
    });

    // India CPI Inflation (12th of month, 17:30 IST = 12:00 UTC)
    let inCpiDay = 12;
    const inDow = new Date(Date.UTC(y, m0, inCpiDay)).getUTCDay();
    if (inDow === 6) inCpiDay = 11; // Sat -> Fri
    else if (inDow === 0) inCpiDay = 13; // Sun -> Mon
    pushIfInRange({
      id: `sched-incpi-${y}-${m1}-${inCpiDay}`,
      title: 'India CPI Inflation (y/y)',
      shortTitle: 'India CPI',
      currency: 'INR',
      impact: 'medium',
      timeMs: Date.UTC(y, m0, inCpiDay, 12, 0, 0),
      source: 'SCHEDULED',
    });
  }

  return events.sort((a, b) => a.timeMs - b.timeMs);
}

function getDedupCategory(ev: EconomicNewsEvent): string {
  const curr = ev.currency.toUpperCase();
  const u = `${ev.shortTitle} ${ev.title}`.toUpperCase();
  if (
    u.includes('FOMC') ||
    u.includes('FEDERAL FUNDS') ||
    u.includes('FED INTEREST RATE') ||
    (curr === 'USD' && u.includes('INTEREST RATE'))
  ) {
    return 'FOMC';
  }
  if (u.includes('NFP') || u.includes('NON-FARM') || u.includes('NONFARM') || u.includes('NON FARM')) {
    return 'NFP';
  }
  if (u.includes('CPI') || u.includes('INFLATION RATE')) return 'CPI';
  if (u.includes('RBI') || (curr === 'INR' && u.includes('INTEREST RATE'))) return 'RBI';
  if (
    u.includes('ECB') ||
    (curr === 'EUR' && (u.includes('INTEREST RATE') || u.includes('DEPOSIT FACILITY RATE')))
  ) {
    return 'ECB';
  }
  if (u.includes('BOE') || u.includes('BANK RATE') || (curr === 'GBP' && u.includes('INTEREST RATE'))) {
    return 'BOE';
  }
  return ev.shortTitle.toUpperCase();
}

/**
 * Merges live calendar feed items with official scheduled dates.
 * Live feed items ALWAYS win over scheduled entries covering the same currency/category within ±10 days
 * (handling statutory BLS/central bank date shifts like CPI on the 10th vs heuristic 16th without ghosts).
 */
export function mergeEconomicNewsEvents(
  liveEvents: readonly EconomicNewsEvent[],
  scheduledEvents: readonly EconomicNewsEvent[],
): EconomicNewsEvent[] {
  const seenLiveIds = new Set<string>();
  const dedupedLive: EconomicNewsEvent[] = [];
  const liveByCurrCat = new Map<string, number[]>();
  for (const ev of liveEvents) {
    if (!ev?.id || seenLiveIds.has(ev.id)) continue;
    seenLiveIds.add(ev.id);
    dedupedLive.push(ev);
    const key = `${ev.currency}:${getDedupCategory(ev)}`;
    let times = liveByCurrCat.get(key);
    if (!times) {
      times = [];
      liveByCurrCat.set(key, times);
    }
    times.push(ev.timeMs);
  }
  const merged: EconomicNewsEvent[] = [...dedupedLive];

  for (const sched of scheduledEvents) {
    const key = `${sched.currency}:${getDedupCategory(sched)}`;
    const liveTimes = liveByCurrCat.get(key);
    const hasLiveMatch = liveTimes
      ? liveTimes.some((t) => Math.abs(t - sched.timeMs) <= 10 * DAY_MS)
      : false;
    if (!hasLiveMatch) {
      merged.push(sched);
    }
  }

  return merged.sort((a, b) => a.timeMs - b.timeMs);
}

/**
 * Filters events by impact tier (or multi-select impact set), currency scope, and past visibility.
 */
export function filterEconomicNewsEvents(
  events: readonly EconomicNewsEvent[],
  params: {
    symbol: string;
    instrumentId?: string;
    provider?: string;
    impactFilter: EconomicNewsImpactFilter;
    impacts?: ReadonlySet<EconomicNewsImpact>;
    currencyScope: EconomicNewsCurrencyScope;
    currencies?: ReadonlySet<string>;
    showPast: boolean;
    nowMs?: number;
  },
): EconomicNewsEvent[] {
  const {
    symbol,
    instrumentId,
    provider,
    impactFilter,
    impacts,
    currencyScope,
    currencies,
    showPast,
    nowMs = Date.now(),
  } = params;

  const allowedCurrencies =
    currencies && currencies.size > 0
      ? currencies
      : currencyScope === 'all_major'
        ? MAJOR_CURRENCIES
        : resolveRelevantCurrenciesForSymbol(symbol, instrumentId, provider);

  return events.filter((ev) => {
    if (!allowedCurrencies.has(ev.currency)) return false;
    if (impacts) {
      if (!impacts.has(ev.impact)) return false;
    } else {
      if (ev.impact === 'holiday') return false;
      if (impactFilter === 'high' && ev.impact !== 'high') return false;
      if (impactFilter === 'high_medium' && ev.impact === 'low') return false;
    }
    if (!showPast && ev.timeMs < nowMs - 15 * 60_000) return false;
    return true;
  });
}

/**
 * Projects filtered economic news events onto chart plot X coordinates and merges
 * adjacent/simultaneous releases within `minClusterGapPx` into crisp single timeline badges.
 */
export function buildEconomicNewsMarkers(params: {
  events: readonly EconomicNewsEvent[];
  plotWidth: number;
  timeToCoordinate: (timeSec: number) => number | null;
  nowMs?: number;
  minClusterGapPx?: number;
}): EconomicNewsMarkerCluster[] {
  const {
    events,
    plotWidth,
    timeToCoordinate,
    nowMs = Date.now(),
    minClusterGapPx = 22,
  } = params;

  if (!events.length || plotWidth <= 0) return [];

  const projected: Array<{ ev: EconomicNewsEvent; x: number; timeSec: number }> = [];
  for (const ev of events) {
    const timeSec = Math.floor(ev.timeMs / 1000);
    const x = timeToCoordinate(timeSec);
    if (x === null || !Number.isFinite(x)) continue;
    if (x < -12 || x > plotWidth + 12) continue;
    projected.push({ ev, x: Math.round(x) + 0.5, timeSec });
  }

  if (projected.length === 0) return [];
  projected.sort((a, b) => a.x - b.x || a.ev.timeMs - b.ev.timeMs);

  const impactRank = (imp: EconomicNewsImpact): number =>
    imp === 'high' ? 3 : imp === 'medium' ? 2 : imp === 'low' ? 1 : 0;

  const clusters: EconomicNewsMarkerCluster[] = [];
  for (const item of projected) {
    const prev = clusters[clusters.length - 1];
    if (prev && Math.abs(item.x - prev.x) <= minClusterGapPx) {
      prev.events.push(item.ev);
      if (impactRank(item.ev.impact) > impactRank(prev.maxImpact)) {
        prev.maxImpact = item.ev.impact;
        prev.primaryCurrency = item.ev.currency;
      }
      if (item.ev.timeMs >= nowMs) {
        prev.isUpcoming = true;
      }
    } else {
      clusters.push({
        id: `econ-cluster-${item.ev.id}`,
        timeMs: item.ev.timeMs,
        timeSec: item.timeSec,
        x: item.x,
        maxImpact: item.ev.impact,
        primaryCurrency: item.ev.currency,
        events: [item.ev],
        isUpcoming: item.ev.timeMs >= nowMs,
      });
    }
  }

  const dataCompletenessScore = (ev: EconomicNewsEvent): number =>
    (ev.actual ? 2 : 0) + (ev.forecast ? 1 : 0) + (ev.previous ? 1 : 0);

  for (const cl of clusters) {
    if (cl.events.length > 1) {
      cl.events.sort(
        (a, b) =>
          impactRank(b.impact) - impactRank(a.impact) ||
          dataCompletenessScore(b) - dataCompletenessScore(a) ||
          a.timeMs - b.timeMs,
      );
      cl.primaryCurrency = cl.events[0].currency;
      cl.timeMs = cl.events[0].timeMs;
      cl.timeSec = Math.floor(cl.events[0].timeMs / 1000);
    }
  }

  return clusters;
}

export function formatEconomicCountdown(remainMs: number): string {
  const safeSec = Math.max(0, Math.floor(remainMs / 1000));
  const days = Math.floor(safeSec / 86400);
  const hours = Math.floor((safeSec % 86400) / 3600);
  const mins = Math.floor((safeSec % 3600) / 60);
  const secs = safeSec % 60;

  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${String(mins).padStart(2, '0')}m`;
  if (mins > 0) return `${mins}m ${String(secs).padStart(2, '0')}s`;
  return `${secs}s`;
}

export function formatEconomicCountdownHms(remainMs: number): string {
  const safeSec = Math.max(0, Math.floor(remainMs / 1000));
  const days = Math.floor(safeSec / 86400);
  const hours = Math.floor((safeSec % 86400) / 3600);
  const mins = Math.floor((safeSec % 3600) / 60);
  const secs = safeSec % 60;
  const hms = `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return days > 0 ? `${days}d ${hms}` : hms;
}

/**
 * Finds the next upcoming matching high-impact (or medium fallback) event within `maxLookaheadMs`.
 */
export function findNextUpcomingEconomicEvent(
  events: readonly EconomicNewsEvent[],
  nowMs: number = Date.now(),
  maxLookaheadMs = 72 * HOUR_MS,
): UpcomingEconomicEventSummary | null {
  let candidate: EconomicNewsEvent | null = null;
  for (const ev of events) {
    if (ev.impact === 'holiday') continue;
    if (ev.timeMs < nowMs) continue;
    if (ev.timeMs - nowMs > maxLookaheadMs) break;
    if (!candidate) {
      candidate = ev;
      if (ev.impact === 'high') break;
    } else if (ev.impact === 'high' && candidate.impact !== 'high') {
      candidate = ev;
      break;
    }
  }

  if (!candidate) return null;
  const remainMs = Math.max(0, candidate.timeMs - nowMs);
  return {
    event: candidate,
    countdownText: formatEconomicCountdown(remainMs),
    remainMs,
    isImminent: remainMs <= 30 * 60_000,
  };
}
