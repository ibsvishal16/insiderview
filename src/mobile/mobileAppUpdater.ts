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
    releaseUrl:
      payload.releaseUrl ||
      `https://github.com/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases/tag/${payload.tagName || `v${latestVersion}`}`,
    releaseNotes: payload.releaseNotes ?? null,
    publishedAt: payload.publishedAt ?? null,
    checkedAtIso: new Date().toISOString(),
    error: null,
  };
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
  const assets = Array.isArray(rel.assets) ? rel.assets : [];
  const apk = assets.find((a) => typeof a.name === 'string' && a.name.toLowerCase().endsWith('.apk'));
  const isNewer = compareAppSemver(latestVersion, currentVersion) > 0;
  return {
    status: isNewer ? 'update-available' : 'up-to-date',
    currentVersion,
    latestVersion,
    tagName: rel.tag_name,
    apkDownloadUrl: apk?.browser_download_url ?? null,
    apkFileName: apk?.name ?? null,
    apkSizeBytes: Number(apk?.size) || 0,
    releaseUrl:
      rel.html_url ||
      `https://github.com/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases/tag/${rel.tag_name}`,
    releaseNotes: (rel.body || rel.name || '').trim() || null,
    publishedAt: rel.published_at ?? null,
    checkedAtIso: new Date().toISOString(),
    error: null,
  };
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
 * Checks Cloudflare Edge (rate-limit-proof, 5-min cached) first and falls back to
 * GitHub Releases API to discover newer Android APK / unified Insiderview releases.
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
  const edgeUrl = `${baseUrl}/api/app/latest-release${opts?.forceRefresh ? '?refresh=true' : ''}`;

  // 1. Primary: Cloudflare Edge unified release endpoint (avoids GitHub 60/hr mobile CGNAT rate limit)
  try {
    const res = await fetchWithTimeout(fetchFn, edgeUrl, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    if (res.ok) {
      const json = (await res.json()) as EdgeReleaseResponse;
      const parsed = buildResultFromEdge(json, currentVersion);
      if (parsed) return parsed;
    }
  } catch {
    // Fall through to direct GitHub Releases API
  }

  // 2. Fallback: Direct GitHub Releases API (sorted by true numeric semver so beta.11 > beta.9)
  try {
    const ghUrl = `https://api.github.com/repos/${GITHUB_RELEASES_OWNER}/${GITHUB_RELEASES_REPO}/releases?per_page=25`;
    const res = await fetchWithTimeout(fetchFn, ghUrl, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      cache: 'no-store',
    });
    if (!res.ok) {
      throw new Error(`Release check failed (HTTP ${res.status})`);
    }
    const list = (await res.json()) as GithubReleaseApiItem[];
    const published = Array.isArray(list)
      ? list
          .filter((r) => r && !r.draft && typeof r.tag_name === 'string')
          .sort((a, b) => compareAppSemver(b.tag_name || '', a.tag_name || ''))
      : [];
    const latest = published[0] ?? null;
    if (!latest) {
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
    const parsed = buildResultFromGithub(latest, currentVersion);
    if (parsed) return parsed;
    throw new Error('Invalid release metadata payload');
  } catch (err) {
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
      error: err instanceof Error ? err.message : 'Unable to check for updates',
    };
  }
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
