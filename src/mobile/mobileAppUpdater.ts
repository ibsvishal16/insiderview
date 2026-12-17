import { DEFAULT_CLOUD_SYNC_URL } from '../services/cloudSyncClient';
import {
  APP_VERSION,
  compareAppSemver,
  GITHUB_RELEASES_OWNER,
  GITHUB_RELEASES_REPO,
  normalizeReleaseVersion,
} from '../utils/appVersion';

export interface MobileUpdateCheckResult {
  status: 'up-to-date' | 'update-available' | 'error';
  currentVersion: string;
  latestVersion: string | null;
  tagName: string | null;
  apkDownloadUrl: string | null;
  apkFileName: string | null;
  apkSizeBytes: number;
  apkSha256?: string | null;
  apkSha256Url?: string | null;
  releaseUrl: string | null;
  releaseNotes: string | null;
  publishedAt: string | null;
  checkedAtIso: string;
  error: string | null;
}

interface EdgeReleaseResponse {
  ok?: boolean;
  tagName?: string;
  version?: string;
  publishedAt?: string | null;
  releaseUrl?: string | null;
  releaseNotes?: string | null;
  android?: {
    fileName?: string;
    downloadUrl?: string;
    sizeBytes?: number;
    sha256?: string | null;
    sha256Url?: string | null;
  } | null;
}

interface GithubReleaseApiItem {
  tag_name?: string;
  name?: string | null;
  body?: string | null;
  published_at?: string | null;
  html_url?: string | null;
  draft?: boolean;
  assets?: Array<{
    name?: string;
    size?: number;
    browser_download_url?: string;
  }>;
}

function normalizeSha256Hex(raw?: string | null): string | null {
  const clean = String(raw || '').trim().toLowerCase();
  return /^[a-f0-9]{64}$/.test(clean) ? clean : null;
}

/**
 * Parses a standard `SHA256SUMS.txt` (GNU or BSD) file and extracts the 64-character lowercase
 * SHA-256 hex digest matching the target APK file name.
 * When `apkFileName` is specified, NEVER falls back to an unrelated APK's hash.
 */
export function parseApkSha256FromSums(
  text: string,
  apkFileName?: string | null,
  opts?: { allowBareHex?: boolean },
): string | null {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const cleanTargetRaw = (apkFileName || '').trim();
  const cleanTarget = (cleanTargetRaw.split(/[\\/]/).pop() || cleanTargetRaw).toLowerCase();
  const bare = normalizeSha256Hex(raw);
  if (bare) {
    return opts?.allowBareHex || !cleanTarget ? bare : null;
  }
  const lines = raw.split(/\r?\n/);
  const releaseApkMatches: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let hash: string | null = null;
    let rawName: string | null = null;
    const gnu = /^\\?([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(trimmed);
    if (gnu) {
      hash = gnu[1].toLowerCase();
      rawName = gnu[2].trim();
    } else {
      const bsd = /^SHA256\s*\((.+)\)\s*=\s*([a-fA-F0-9]{64})$/i.exec(trimmed);
      if (bsd) {
        rawName = bsd[1].trim();
        hash = bsd[2].toLowerCase();
      }
    }
    if (!hash || !rawName) continue;
    const baseName = (rawName.split(/[\\/]/).pop() || rawName).toLowerCase();
    if (cleanTarget && (baseName === cleanTarget || rawName.toLowerCase() === cleanTarget)) {
      return hash;
    }
    if (baseName.endsWith('.apk') && !baseName.includes('debug') && !baseName.includes('unsigned')) {
      releaseApkMatches.push(hash);
    }
  }
  if (cleanTarget) return null;
  return releaseApkMatches.length === 1 ? releaseApkMatches[0] : null;
}

function isTrustedSha256Url(rawUrl?: string | null): boolean {
  if (!rawUrl || !rawUrl.startsWith('https://') || rawUrl.length > 4096) return false;
  if (rawUrl.includes('#') || /[\u0000-\u001F\u007F]/.test(rawUrl)) return false;
  const qIdx = rawUrl.indexOf('?');
  const rawOriginAndPath = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
  const lowerOriginAndPath = rawOriginAndPath.toLowerCase();
  if (
    rawOriginAndPath.includes('\\') ||
    lowerOriginAndPath.includes('%2e') ||
    lowerOriginAndPath.includes('%2f') ||
    lowerOriginAndPath.includes('%5c')
  ) {
    return false;
  }
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) {
      return false;
    }
    const lowerPath = u.pathname.toLowerCase();
    if (
      u.pathname.includes('\\') ||
      lowerPath.includes('%2e') ||
      lowerPath.includes('%2f') ||
      lowerPath.includes('%5c') ||
      u.pathname.split('/').some((seg) => seg === '.' || seg === '..')
    ) {
      return false;
    }
    const host = u.hostname.toLowerCase();
    if (host === 'github.com' || host === 'www.github.com') {
      return lowerPath.startsWith(`/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases/download/`.toLowerCase());
    }
    return host === 'insiderview-cloud-sync.insiderview-app.workers.dev';
  } catch {
    return false;
  }
}

/**
 * Resolves the expected 64-char SHA-256 hex checksum for a discovered APK update.
 * Uses the Edge-embedded `apkSha256` directly when available, otherwise fetches
 * the release's trusted `SHA256SUMS.txt` asset with a bounded 5s timeout.
 */
export async function resolveExpectedApkSha256(
  update: MobileUpdateCheckResult | null | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  if (!update) return null;
  const direct = normalizeSha256Hex(update.apkSha256);
  if (direct) return direct;
  if (!isTrustedSha256Url(update.apkSha256Url)) return null;
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      update.apkSha256Url!,
      { headers: { Accept: 'text/plain, */*' }, cache: 'no-store' },
      5_000,
    );
    if (!res.ok) return null;
    const text = await res.text();
    const allowBareHex = Boolean(
      update.apkFileName &&
        update.apkSha256Url?.toLowerCase().endsWith(`${update.apkFileName.toLowerCase()}.sha256`),
    );
    return parseApkSha256FromSums(text, update.apkFileName, { allowBareHex });
  } catch {
    return null;
  }
}

function buildResultFromEdge(
  payload: EdgeReleaseResponse,
  currentVersion: string,
): MobileUpdateCheckResult | null {
  if (!payload?.ok) return null;
  const latestVersion =
    normalizeReleaseVersion(payload.version) ||
    normalizeReleaseVersion(payload.tagName) ||
    (payload.version ? payload.version.trim() : null);
  if (!latestVersion) return null;
  const isNewer = compareAppSemver(latestVersion, currentVersion) > 0;
  return {
    status: isNewer ? 'update-available' : 'up-to-date',
    currentVersion,
    latestVersion,
    tagName: payload.tagName || `v${latestVersion}`,
    apkDownloadUrl: payload.android?.downloadUrl ?? null,
    apkFileName: payload.android?.fileName ?? null,
    apkSizeBytes: Number(payload.android?.sizeBytes) || 0,
    apkSha256: normalizeSha256Hex(payload.android?.sha256),
    apkSha256Url: payload.android?.sha256Url ?? null,
    releaseUrl:
      payload.releaseUrl ||
      `https://github.com/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases/tag/${payload.tagName || `v${latestVersion}`}`,
    releaseNotes: payload.releaseNotes ?? null,
    publishedAt: payload.publishedAt ?? null,
    checkedAtIso: new Date().toISOString(),
    error: null,
  };
}

function findApkAsset(rel: GithubReleaseApiItem) {
  const assets = Array.isArray(rel.assets) ? rel.assets : [];
  const apks = assets.filter(
    (a) =>
      typeof a.name === 'string' &&
      a.name.toLowerCase().endsWith('.apk') &&
      Boolean(a.browser_download_url),
  );
  return (
    apks.find((a) => {
      const low = a.name!.toLowerCase();
      return !low.includes('debug') && !low.includes('unsigned');
    }) ??
    apks[0] ??
    null
  );
}

function findSha256Asset(rel: GithubReleaseApiItem, apkFileName?: string | null) {
  const assets = Array.isArray(rel.assets) ? rel.assets : [];
  const apkLow = (apkFileName || '').trim().toLowerCase();
  return (
    assets.find(
      (a) =>
        typeof a.name === 'string' &&
        Boolean(a.browser_download_url) &&
        a.name.toLowerCase() === 'sha256sums.txt',
    ) ??
    assets.find((a) => {
      if (typeof a.name !== 'string' || !a.browser_download_url) return false;
      const low = a.name.toLowerCase();
      if (low.includes('sha256sums')) return true;
      return Boolean(apkLow) && low === `${apkLow}.sha256`;
    }) ??
    null
  );
}

function buildResultFromGithub(
  rel: GithubReleaseApiItem,
  currentVersion: string,
): MobileUpdateCheckResult | null {
  if (!rel?.tag_name) return null;
  const latestVersion =
    normalizeReleaseVersion(rel.tag_name) ||
    normalizeReleaseVersion(rel.name) ||
    rel.tag_name.replace(/^v/i, '').trim();
  if (!latestVersion) return null;
  const apk = findApkAsset(rel);
  const sha = findSha256Asset(rel, apk?.name);
  const isNewer = compareAppSemver(latestVersion, currentVersion) > 0;
  return {
    status: isNewer ? 'update-available' : 'up-to-date',
    currentVersion,
    latestVersion,
    tagName: rel.tag_name,
    apkDownloadUrl: apk?.browser_download_url ?? null,
    apkFileName: apk?.name ?? null,
    apkSizeBytes: Number(apk?.size) || 0,
    apkSha256: null,
    apkSha256Url: sha?.browser_download_url ?? null,
    releaseUrl:
      rel.html_url ||
      `https://github.com/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases/tag/${rel.tag_name}`,
    releaseNotes: (rel.body || rel.name || '').trim() || null,
    publishedAt: rel.published_at ?? null,
    checkedAtIso: new Date().toISOString(),
    error: null,
  };
}

function buildResultFromAtomXml(
  xml: string,
  currentVersion: string,
): MobileUpdateCheckResult | null {
  const entries: Array<{ tagName: string; version: string; publishedAt: string | null }> = [];
  const seen = new Set<string>();
  const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let m: RegExpExecArray | null;
  while ((m = entryRe.exec(xml)) !== null) {
    const block = m[1];
    const linkMatch = /<link[^>]+href=["'][^"']*\/releases\/tag\/([^"'/?#]+)["']/i.exec(block);
    const idMatch = /<id>[^<]*\/([^/<]+)<\/id>/i.exec(block);
    const rawTag = decodeURIComponent((linkMatch?.[1] || idMatch?.[1] || '').trim());
    const normalized = normalizeReleaseVersion(rawTag);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    const updatedMatch = /<updated>([^<]+)<\/updated>/i.exec(block);
    entries.push({
      tagName: rawTag.startsWith('v') || rawTag.startsWith('V') ? rawTag : `v${normalized}`,
      version: normalized,
      publishedAt: updatedMatch ? updatedMatch[1].trim() : null,
    });
  }
  if (entries.length === 0) return null;
  entries.sort((a, b) => compareAppSemver(b.version, a.version));
  const top = entries[0];
  const isNewer = compareAppSemver(top.version, currentVersion) > 0;
  const apkFileName = `Insiderview-Mobile-${top.version}.apk`;
  return {
    status: isNewer ? 'update-available' : 'up-to-date',
    currentVersion,
    latestVersion: top.version,
    tagName: top.tagName,
    apkDownloadUrl: `https://github.com/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases/download/${encodeURIComponent(top.tagName)}/${apkFileName}`,
    apkFileName,
    apkSizeBytes: 0,
    apkSha256: null,
    apkSha256Url: `https://github.com/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases/download/${encodeURIComponent(top.tagName)}/SHA256SUMS.txt`,
    releaseUrl: `https://github.com/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases/tag/${encodeURIComponent(top.tagName)}`,
    releaseNotes: null,
    publishedAt: top.publishedAt,
    checkedAtIso: new Date().toISOString(),
    error: null,
  };
}

/**
 * Monotonic guard ensuring a slower or stale background update check NEVER replaces
 * an already-discovered higher version with an older intermediate version.
 */
export function shouldReplaceDiscoveredUpdate(
  prev: MobileUpdateCheckResult | null,
  next: MobileUpdateCheckResult,
  opts?: { allowClearOnUpToDate?: boolean },
): boolean {
  if (!prev) return true;
  if (prev.currentVersion !== next.currentVersion) return true;
  if (next.status === 'error') {
    return prev.status !== 'update-available';
  }
  if (prev.status === 'update-available' && prev.latestVersion) {
    if (next.status === 'up-to-date') {
      if (opts?.allowClearOnUpToDate) return true;
      return !next.latestVersion
        ? false
        : compareAppSemver(next.latestVersion, prev.latestVersion) >= 0;
    }
    if (next.status === 'update-available') {
      if (!next.latestVersion) return false;
      const cmp = compareAppSemver(next.latestVersion, prev.latestVersion);
      if (cmp < 0) return false; // Never step backwards to an older intermediate release
      if (cmp === 0) {
        if (prev.apkDownloadUrl && !next.apkDownloadUrl) return false;
        if (prev.apkSha256 && !next.apkSha256) return false;
      }
      return true;
    }
  }
  return true;
}

const UPDATE_FETCH_TIMEOUT_MS = 10_000;

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs = UPDATE_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Checks Cloudflare Edge (rate-limit-proof, 30s cached with monotonic D1 shield) first,
 * falls back to GitHub Releases API (50 releases, highest installable APK semver),
 * and finally falls back to GitHub's zero-rate-limit `releases.atom` feed.
 *
 * Always skips all intermediate versions and returns ONLY the single highest ready release.
 */
export async function checkForMobileAppUpdate(opts?: {
  currentVersion?: string;
  serverUrl?: string;
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<MobileUpdateCheckResult> {
  const currentVersion = (opts?.currentVersion || APP_VERSION).trim();
  const baseUrl = (opts?.serverUrl || DEFAULT_CLOUD_SYNC_URL).replace(/\/+$/, '');
  const fetchFn = opts?.fetchImpl ?? fetch;
  const edgeUrl = `${baseUrl}/api/app/latest-release?platform=android${opts?.forceRefresh ? '&refresh=true' : ''}`;

  let edgeCandidate: MobileUpdateCheckResult | null = null;

  // 1. Primary: Cloudflare Edge unified release endpoint (zero GitHub 60/hr CGNAT rate limit)
  try {
    const res = await fetchWithTimeout(fetchFn, edgeUrl, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    if (res.ok) {
      const json = (await res.json()) as EdgeReleaseResponse;
      const parsed = buildResultFromEdge(json, currentVersion);
      if (parsed) {
        // Return immediately if up-to-date or if an installable APK URL is attached.
        // If Edge reported a newer tag whose APK isn't attached yet, verify via GitHub below.
        if (parsed.status === 'up-to-date' || Boolean(parsed.apkDownloadUrl)) {
          return parsed;
        }
        edgeCandidate = parsed;
      }
    }
  } catch {
    // Fall through to direct GitHub Releases API
  }

  // 2. Fallback: Direct GitHub Releases API (top 50 releases sorted strictly by numeric semver;
  // picks the single highest semver release that has an installable .apk attached)
  let lastError: string | null = null;
  try {
    const ghUrl = `https://api.github.com/repos/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases?per_page=50`;
    const res = await fetchWithTimeout(fetchFn, ghUrl, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      cache: 'no-store',
    });
    if (!res.ok) {
      lastError = `Release check failed (HTTP ${res.status})`;
    } else {
      const list = (await res.json()) as GithubReleaseApiItem[];
      const published = Array.isArray(list)
        ? list
            .filter((r) => r && !r.draft && typeof r.tag_name === 'string')
            .sort((a, b) => compareAppSemver(b.tag_name || '', a.tag_name || ''))
        : [];
      const latestReady = published.find((r) => Boolean(findApkAsset(r))) ?? published[0] ?? null;
      if (!latestReady) {
        return {
          status: 'up-to-date',
          currentVersion,
          latestVersion: currentVersion,
          tagName: `v${currentVersion}`,
          apkDownloadUrl: null,
          apkFileName: null,
          apkSizeBytes: 0,
          releaseUrl: `https://github.com/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases`,
          releaseNotes: null,
          publishedAt: null,
          checkedAtIso: new Date().toISOString(),
          error: null,
        };
      }
      const parsed = buildResultFromGithub(latestReady, currentVersion);
      if (parsed) return parsed;
      lastError = 'Invalid release metadata payload';
    }
  } catch (err) {
    lastError = err instanceof Error ? err.message : 'Unable to check for updates';
  }

  // 3. Last-resort zero-rate-limit fallback: GitHub releases.atom feed
  try {
    const atomUrl = `https://github.com/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases.atom`;
    const atomRes = await fetchWithTimeout(fetchFn, atomUrl, {
      headers: { Accept: 'application/atom+xml, application/xml, text/xml' },
      cache: 'no-store',
    });
    if (atomRes.ok) {
      const xml = await atomRes.text();
      const parsedAtom = buildResultFromAtomXml(xml, currentVersion);
      if (parsedAtom) return parsedAtom;
    }
  } catch {
    // Ignore CORS or network failures on third-tier fallback
  }

  if (edgeCandidate) {
    return edgeCandidate;
  }

  return {
    status: 'error',
    currentVersion,
    latestVersion: null,
    tagName: null,
    apkDownloadUrl: null,
    apkFileName: null,
    apkSizeBytes: 0,
    releaseUrl: `https://github.com/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases`,
    releaseNotes: null,
    publishedAt: null,
    checkedAtIso: new Date().toISOString(),
    error: lastError || 'Unable to check for updates',
  };
}

/**
 * Forces a clean Web / PWA Service Worker update check and cache flush reload.
 */
export async function triggerWebAppReloadForUpdate(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.update().catch(() => undefined)));
    }
    if (typeof caches !== 'undefined') {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
    }
  } catch {
    // Best-effort cache flush before reload
  }
  window.location.reload();
}
