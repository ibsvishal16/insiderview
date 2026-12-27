import type { FetchLike } from './marketProxy';

export interface EdgeEconomicNewsEvent {
  id: string;
  title: string;
  shortTitle: string;
  currency: string;
  impact: 'high' | 'medium' | 'low' | 'holiday';
  timeMs: number;
  isAllDay?: boolean;
  forecast?: string;
  previous?: string;
  actual?: string;
  source: 'LIVE_FEED';
}

const DAY_MS = 86_400_000;
const TV_COUNTRIES = 'US,EU,GB,JP,IN,AU,CA,CH,NZ,CN';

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

function abbreviateTitle(rawTitle: string, currency?: string): string {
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
  if (u === 'INTEREST RATE' || u.includes('INTEREST RATE DECISION')) {
    if (curr === 'USD') return 'FOMC';
    if (curr === 'EUR') return 'ECB Rate';
    if (curr === 'GBP') return 'BOE Rate';
    if (curr === 'INR') return 'RBI MPC';
    if (curr === 'JPY') return 'BOJ Rate';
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

function formatTvMetric(val: unknown, unit?: unknown, scale?: unknown): string | undefined {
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

  if (rawUnit === '%') return `${signedStr}${scaleSuffix}%`;
  if (rawUnit === '$' || rawUnit === '€' || rawUnit === '£' || rawUnit === '¥' || rawUnit === '₹') {
    return `${isNeg ? '-' : ''}${rawUnit}${absStr}${scaleSuffix}`;
  }
  if (!scaleSuffix && (upperUnit === 'K' || upperUnit === 'M' || upperUnit === 'B' || upperUnit === 'T')) {
    return `${signedStr}${upperUnit}`;
  }
  if (scaleSuffix) return `${signedStr}${scaleSuffix}`;
  return signedStr;
}

function parseTvEvents(raw: unknown): EdgeEconomicNewsEvent[] {
  const rows: unknown[] = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { result?: unknown }).result)
      ? (raw as { result: unknown[] }).result
      : [];
  const out: EdgeEconomicNewsEvent[] = [];
  const seen = new Set<string>();

  for (const item of rows) {
    const row = item as Record<string, unknown> | null;
    if (!row || typeof row !== 'object') continue;
    const title =
      (typeof row.title === 'string' && row.title.trim()) ||
      (typeof row.indicator === 'string' && row.indicator.trim()) ||
      '';
    const rawCountry = typeof row.country === 'string' ? row.country.trim().toUpperCase() : '';
    const rawCurrency = typeof row.currency === 'string' ? row.currency.trim().toUpperCase() : '';
    const currency = rawCurrency.length === 3 ? rawCurrency : TV_COUNTRY_TO_CURRENCY[rawCountry] || rawCountry;
    const dateStr = typeof row.date === 'string' ? row.date.trim() : '';
    if (!title || !currency || !dateStr) continue;
    const timeMs = Date.parse(dateStr);
    if (!Number.isFinite(timeMs)) continue;

    let impact: EdgeEconomicNewsEvent['impact'] = 'low';
    if (typeof row.importance === 'number' && Number.isFinite(row.importance)) {
      impact = row.importance >= 1 ? 'high' : row.importance === 0 ? 'medium' : 'low';
    } else if (typeof row.importance === 'string') {
      const impStr = row.importance.trim().toLowerCase();
      if (impStr === 'high' || impStr === '1') impact = 'high';
      else if (impStr === 'medium' || impStr === '0') impact = 'medium';
      else if (impStr === 'holiday') impact = 'holiday';
    }

    const actual = formatTvMetric(row.actual, row.unit, row.scale);
    const forecast = formatTvMetric(row.forecast, row.unit, row.scale);
    const previous = formatTvMetric(row.previous, row.unit, row.scale);
    const id = `tv-${currency}-${timeMs}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}`;
    if (seen.has(id)) continue;
    seen.add(id);

    out.push({
      id,
      title,
      shortTitle: abbreviateTitle(title, currency),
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

function parseFfEvents(raw: unknown): EdgeEconomicNewsEvent[] {
  if (!Array.isArray(raw)) return [];
  const out: EdgeEconomicNewsEvent[] = [];
  for (const item of raw) {
    const row = item as Record<string, unknown> | null;
    if (!row || typeof row !== 'object') continue;
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    const currency = typeof row.country === 'string' ? row.country.trim().toUpperCase() : '';
    const dateStr = typeof row.date === 'string' ? row.date.trim() : '';
    const rawImpact = typeof row.impact === 'string' ? row.impact.trim().toLowerCase() : '';
    if (!title || !currency || !dateStr) continue;
    const impact: EdgeEconomicNewsEvent['impact'] | null =
      rawImpact === 'high'
        ? 'high'
        : rawImpact === 'medium'
          ? 'medium'
          : rawImpact === 'low'
            ? 'low'
            : rawImpact === 'holiday'
              ? 'holiday'
              : null;
    if (!impact) continue;
    const timeMs = Date.parse(dateStr);
    if (!Number.isFinite(timeMs)) continue;
    const isAllDay = impact === 'holiday' || title.toLowerCase().includes('bank holiday');
    out.push({
      id: `ff-${currency}-${timeMs}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 28)}`,
      title,
      shortTitle: abbreviateTitle(title, currency),
      currency,
      impact,
      timeMs,
      ...(isAllDay ? { isAllDay: true } : {}),
      forecast: typeof row.forecast === 'string' && row.forecast.trim() ? row.forecast.trim() : undefined,
      previous: typeof row.previous === 'string' && row.previous.trim() ? row.previous.trim() : undefined,
      actual: typeof row.actual === 'string' && row.actual.trim() ? row.actual.trim() : undefined,
      source: 'LIVE_FEED',
    });
  }
  return out;
}

function getPeriodTag(title: string): 'm' | 'q' | 'y' | '' {
  const u = title.toUpperCase();
  if (/\b(Y\/Y|YOY|ANNUAL|YEARLY)\b/.test(u)) return 'y';
  if (/\b(Q\/Q|QOQ|QUARTERLY)\b/.test(u)) return 'q';
  if (/\b(M\/M|MOM|MONTHLY)\b/.test(u)) return 'm';
  return '';
}

function getCategory(ev: EdgeEconomicNewsEvent): string {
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

function extractTokens(title: string): Set<string> {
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

function isSameRelease(a: EdgeEconomicNewsEvent, b: EdgeEconomicNewsEvent): boolean {
  if (a.currency !== b.currency) return false;
  if (Math.abs(a.timeMs - b.timeMs) > 5 * 60_000) return false;
  const ua = a.title.toUpperCase();
  const ub = b.title.toUpperCase();
  if (ua === ub) return true;
  if (ua.includes('CORE') !== ub.includes('CORE')) return false;
  const pa = getPeriodTag(a.title);
  const pb = getPeriodTag(b.title);
  if (pa && pb && pa !== pb) return false;

  const catA = getCategory(a);
  const catB = getCategory(b);
  if (
    catA === catB &&
    (catA === 'FOMC' || catA === 'NFP' || catA === 'CPI' || catA === 'RBI' || catA === 'ECB' || catA === 'BOE')
  ) {
    return true;
  }

  const tokA = extractTokens(a.title);
  const tokB = extractTokens(b.title);
  if (tokA.size === 0 || tokB.size === 0) return false;
  let overlap = 0;
  for (const t of tokA) if (tokB.has(t)) overlap++;
  if (overlap === Math.min(tokA.size, tokB.size)) return true;
  return overlap / (tokA.size + tokB.size - overlap) >= 0.5;
}

function rankImpact(imp: EdgeEconomicNewsEvent['impact']): number {
  return imp === 'high' ? 3 : imp === 'medium' ? 2 : imp === 'low' ? 1 : 0;
}

function mergeFeeds(
  tvEvents: readonly EdgeEconomicNewsEvent[],
  ffEvents: readonly EdgeEconomicNewsEvent[],
): EdgeEconomicNewsEvent[] {
  const merged: EdgeEconomicNewsEvent[] = [];
  const seenIds = new Set<string>();
  const tvByCurrencyDay = new Map<string, EdgeEconomicNewsEvent[]>();

  for (const ev of tvEvents) {
    if (!ev.id || seenIds.has(ev.id)) continue;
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
    if (!ff.id) continue;
    if (ff.impact === 'holiday') {
      const holKey = `${ff.currency}:${Math.floor(ff.timeMs / DAY_MS)}:${ff.title.toLowerCase()}`;
      if (seenHolidays.has(holKey)) continue;
      seenHolidays.add(holKey);
      merged.push({ ...ff });
      continue;
    }

    const dayBucket = Math.floor(ff.timeMs / DAY_MS);
    let match: EdgeEconomicNewsEvent | undefined;
    for (let d = dayBucket - 1; d <= dayBucket + 1 && !match; d++) {
      const bucket = tvByCurrencyDay.get(`${ff.currency}:${d}`);
      if (!bucket) continue;
      match = bucket.find((tv) => isSameRelease(tv, ff));
    }

    if (match) {
      if (!match.actual && ff.actual) match.actual = ff.actual;
      if (!match.forecast && ff.forecast) match.forecast = ff.forecast;
      if (!match.previous && ff.previous) match.previous = ff.previous;
      if (rankImpact(ff.impact) > rankImpact(match.impact)) match.impact = ff.impact;
      continue;
    }

    if (!seenIds.has(ff.id)) {
      seenIds.add(ff.id);
      merged.push({ ...ff });
    }
  }

  return merged.sort((a, b) => a.timeMs - b.timeMs);
}

async function fetchJsonSafe(
  fetchFn: FetchLike,
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<unknown | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { signal: ctrl.signal, headers });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface IsolateNewsCacheEntry {
  items: EdgeEconomicNewsEvent[];
  updatedAtMs: number;
  inflight: Promise<EdgeEconomicNewsEvent[]> | null;
}

const LIVE_ISOLATE_TTL_MS = 5 * 60_000;
const EMPTY_ISOLATE_TTL_MS = 20_000;
const isolateNewsCacheByFetch = new WeakMap<FetchLike, IsolateNewsCacheEntry>();

export async function fetchEdgeEconomicNews(
  fetchFn: FetchLike,
  options?: { refresh?: boolean },
): Promise<EdgeEconomicNewsEvent[]> {
  const now = Date.now();
  const forceRefresh = Boolean(options?.refresh);
  let entry = isolateNewsCacheByFetch.get(fetchFn);
  if (!entry) {
    entry = { items: [], updatedAtMs: 0, inflight: null };
    isolateNewsCacheByFetch.set(fetchFn, entry);
  }

  const ttlMs = entry.items.length > 0 ? LIVE_ISOLATE_TTL_MS : EMPTY_ISOLATE_TTL_MS;
  if (!forceRefresh && entry.updatedAtMs > 0 && now - entry.updatedAtMs < ttlMs) {
    return entry.items;
  }
  if (!forceRefresh && entry.inflight) {
    return entry.inflight;
  }

  const req = (async (): Promise<EdgeEconomicNewsEvent[]> => {
    const reqNow = Date.now();
    const fromIso = encodeURIComponent(new Date(reqNow - 60 * DAY_MS).toISOString());
    const toIso = encodeURIComponent(new Date(reqNow + 35 * DAY_MS).toISOString());
    const tvUrl = `https://economic-calendar.tradingview.com/events?from=${fromIso}&to=${toIso}&countries=${TV_COUNTRIES}`;

    const [tvRaw, ffThisRaw, ffNextRaw] = await Promise.all([
      fetchJsonSafe(
        fetchFn,
        tvUrl,
        {
          Accept: 'application/json',
          Origin: 'https://www.tradingview.com',
          Referer: 'https://www.tradingview.com/',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        },
        6500,
      ),
      fetchJsonSafe(
        fetchFn,
        'https://nfs.faireconomy.media/ff_calendar_thisweek.json',
        { Accept: 'application/json', 'User-Agent': 'InsiderviewEdge/0.2' },
        5000,
      ),
      fetchJsonSafe(
        fetchFn,
        'https://nfs.faireconomy.media/ff_calendar_nextweek.json',
        { Accept: 'application/json', 'User-Agent': 'InsiderviewEdge/0.2' },
        5000,
      ),
    ]);

    const tvEvents = parseTvEvents(tvRaw);
    const ffEvents = [...parseFfEvents(ffThisRaw), ...parseFfEvents(ffNextRaw)];
    const merged = mergeFeeds(tvEvents, ffEvents);
    entry.items = merged;
    entry.updatedAtMs = Date.now();
    return merged;
  })();

  entry.inflight = req;
  try {
    return await req;
  } finally {
    if (entry.inflight === req) {
      entry.inflight = null;
    }
  }
}
