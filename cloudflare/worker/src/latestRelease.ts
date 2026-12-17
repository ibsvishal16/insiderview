import type { WorkerEnv } from './types';

export interface UnifiedReleaseAssetInfo {
  fileName: string;
  downloadUrl: string;
  sizeBytes: number;
  latestYmlUrl?: string | null;
  sha256Url?: string | null;
}

export interface UnifiedLatestReleasePayload {
  ok: true;
  repo: string;
  tagName: string;
  version: string;
  prerelease: boolean;
  publishedAt: string | null;
  releaseUrl: string;
  releaseNotes: string | null;
  source?: 'github-api' | 'github-atom' | 'd1-snapshot';
  web: {
    url: string;
    version: string;
  };
  windows: {
    fileName: string;
    downloadUrl: string;
    sizeBytes: number;
    latestYmlUrl: string | null;
  } | null;
  android: {
    fileName: string;
    downloadUrl: string;
    sizeBytes: number;
    sha256Url: string | null;
    sha256?: string | null;
  } | null;
}

export interface GithubReleaseRecord {
  tag_name?: string;
  name?: string | null;
  body?: string | null;
  published_at?: string | null;
  html_url?: string | null;
  draft?: boolean;
  prerelease?: boolean;
  assets?: Array<{ name?: string; size?: number; browser_download_url?: string }>;
}

export interface AtomReleaseEntry {
  tagName: string;
  version: string;
  title: string | null;
  publishedAt: string | null;
  releaseUrl: string;
}

export type ReleasePlatformTarget = 'all' | 'android' | 'windows' | 'web';
export type ReleaseFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const RELEASE_SNAPSHOT_PREFIX = 'latest_release_snapshot_v1:';
const RELEASE_SNAPSHOT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function parseSemverParts(rawTag: string) {
  const clean = rawTag.replace(/^v/i, '').trim();
  const [core, pre = ''] = clean.split('-', 2);
  const [maj = 0, min = 0, pat = 0] = core
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const preParts = pre
    ? pre.split('.').map((s) => (/^\d+$/.test(s) ? Number.parseInt(s, 10) : s.toLowerCase()))
    : [];
  return { maj, min, pat, preParts };
}

/**
 * Returns > 0 if `aTag` is strictly newer than `bTag`, < 0 if older, 0 if equal.
 * Correctly orders numeric pre-releases (`beta.31 > beta.30 > beta.10 > beta.9`) and stable > pre-release.
 */
export function compareReleaseSemverAsc(aTag: string, bTag: string): number {
  const a = parseSemverParts(aTag);
  const b = parseSemverParts(bTag);
  if (a.maj !== b.maj) return a.maj - b.maj;
  if (a.min !== b.min) return a.min - b.min;
  if (a.pat !== b.pat) return a.pat - b.pat;
  if (a.preParts.length === 0 && b.preParts.length > 0) return 1;
  if (a.preParts.length > 0 && b.preParts.length === 0) return -1;
  const len = Math.max(a.preParts.length, b.preParts.length);
  for (let i = 0; i < len; i += 1) {
    const av = a.preParts[i];
    const bv = b.preParts[i];
    if (av === undefined) return -1;
    if (bv === undefined) return 1;
    if (typeof av === 'number' && typeof bv === 'number') {
      if (av !== bv) return av - bv;
    } else if (typeof av === 'number' || typeof bv === 'number') {
      return typeof av === 'number' ? -1 : 1;
    } else {
      const cmp = String(av).localeCompare(String(bv));
      if (cmp !== 0) return cmp;
    }
  }
  return 0;
}

/** Descending comparator for sorting highest semver first. */
export function compareReleaseSemverDesc(aTag: string, bTag: string): number {
  return compareReleaseSemverAsc(bTag, aTag);
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

/**
 * Parses GitHub's zero-rate-limit `releases.atom` feed and sorts entries strictly
 * by numeric semver descending (newest release first).
 */
export function parseGithubReleasesAtom(
  xml: string,
  owner = 'ibsvishal16',
  repo = 'insiderview',
): AtomReleaseEntry[] {
  const entries: AtomReleaseEntry[] = [];
  const seen = new Set<string>();
  const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let m: RegExpExecArray | null;

  while ((m = entryRe.exec(xml)) !== null) {
    const block = m[1];
    const linkMatch =
      /<link[^>]+href=["']([^"']*\/releases\/tag\/([^"'/?#]+))["']/i.exec(block);
    const idMatch = /<id>[^<]*\/([^/<]+)<\/id>/i.exec(block);
    const rawTag = decodeURIComponent((linkMatch?.[2] || idMatch?.[1] || '').trim());
    if (!rawTag || !/^v?\d+\.\d+\.\d+/i.test(rawTag)) continue;

    const version = rawTag.replace(/^v/i, '').trim();
    if (!version || seen.has(version)) continue;
    seen.add(version);

    const updatedMatch = /<updated>([^<]+)<\/updated>/i.exec(block);
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(block);

    entries.push({
      tagName: rawTag.startsWith('v') || rawTag.startsWith('V') ? rawTag : `v${version}`,
      version,
      title: titleMatch ? decodeXmlEntities(titleMatch[1]) : null,
      publishedAt: updatedMatch ? updatedMatch[1].trim() : null,
      releaseUrl:
        linkMatch?.[1]?.trim() ||
        `https://github.com/${owner}/${repo}/releases/tag/${rawTag}`,
    });
  }

  return entries.sort((a, b) => compareReleaseSemverDesc(a.tagName, b.tagName));
}

function extractAssetsFromGithubRelease(rel: GithubReleaseRecord) {
  const assets = Array.isArray(rel.assets) ? rel.assets : [];
  const winExe = assets.find(
    (a) =>
      typeof a.name === 'string' &&
      a.name.toLowerCase().endsWith('.exe') &&
      !a.name.toLowerCase().includes('blockmap') &&
      Boolean(a.browser_download_url),
  );
  const winLatestYml = assets.find(
    (a) => typeof a.name === 'string' && a.name.toLowerCase() === 'latest.yml',
  );
  const apkCandidates = assets.filter(
    (a) =>
      typeof a.name === 'string' &&
      a.name.toLowerCase().endsWith('.apk') &&
      Boolean(a.browser_download_url),
  );
  // Prefer signed release APK over any debug/unsigned APK attached to the same release
  const androidApk =
    apkCandidates.find((a) => {
      const low = a.name!.toLowerCase();
      return !low.includes('debug') && !low.includes('unsigned');
    }) ?? apkCandidates[0];
  // Prefer exact SHA256SUMS.txt manifest; if falling back to *.sha256, require matching the APK name (never .exe.sha256!)
  const androidApkLow = androidApk?.name?.toLowerCase() || '';
  const sha256Asset =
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
      return Boolean(androidApkLow) && low === `${androidApkLow}.sha256`;
    });
  return { winExe, winLatestYml, androidApk, sha256Asset };
}

function buildPayloadFromGithubRelease(
  rel: GithubReleaseRecord,
  owner: string,
  repo: string,
  webOrigin: string,
): UnifiedLatestReleasePayload {
  const tagName = String(rel.tag_name || '').trim();
  const version = tagName.replace(/^v/i, '').trim();
  const { winExe, winLatestYml, androidApk, sha256Asset } = extractAssetsFromGithubRelease(rel);

  return {
    ok: true,
    repo: `${owner}/${repo}`,
    tagName,
    version,
    prerelease: Boolean(rel.prerelease ?? version.includes('-')),
    publishedAt: rel.published_at ?? null,
    releaseUrl: rel.html_url ?? `https://github.com/${owner}/${repo}/releases/tag/${tagName}`,
    releaseNotes: (rel.body || rel.name || '').trim() || null,
    source: 'github-api',
    web: {
      url: webOrigin,
      version,
    },
    windows: winExe?.browser_download_url
      ? {
          fileName: winExe.name || `Insiderview.Desktop.Setup.${version}.exe`,
          downloadUrl: winExe.browser_download_url,
          sizeBytes: Number(winExe.size) || 0,
          latestYmlUrl: winLatestYml?.browser_download_url ?? null,
        }
      : null,
    android: androidApk?.browser_download_url
      ? {
          fileName: androidApk.name || `Insiderview-Mobile-${version}.apk`,
          downloadUrl: androidApk.browser_download_url,
          sizeBytes: Number(androidApk.size) || 0,
          sha256Url: sha256Asset?.browser_download_url ?? null,
        }
      : null,
  };
}

function pickBestReleaseForPlatform(
  sortedReleases: GithubReleaseRecord[],
  platform: ReleasePlatformTarget,
): GithubReleaseRecord | null {
  if (sortedReleases.length === 0) return null;

  const hasApk = (r: GithubReleaseRecord) => Boolean(extractAssetsFromGithubRelease(r).androidApk);
  const hasExe = (r: GithubReleaseRecord) => Boolean(extractAssetsFromGithubRelease(r).winExe);

  if (platform === 'android') {
    return sortedReleases.find(hasApk) ?? sortedReleases[0];
  }
  if (platform === 'windows') {
    return sortedReleases.find(hasExe) ?? sortedReleases[0];
  }
  if (platform === 'web') {
    return sortedReleases[0];
  }

  // Unified default (`all`): always select the single highest semver release whose
  // installable binary is actually attached, preventing half-published CI tags from
  // serving broken null URLs or bouncing users through intermediate versions.
  return (
    sortedReleases.find((r) => hasApk(r) && hasExe(r)) ??
    sortedReleases.find((r) => hasApk(r) || hasExe(r)) ??
    sortedReleases[0]
  );
}

const MAX_SHA256_MANIFEST_BYTES = 64 * 1024;

async function fetchReleaseWithTimeout(
  fetchFn: ReleaseFetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetchFn(url, controller ? { ...init, signal: controller.signal } : init);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export function isTrustedGithubAssetUrl(
  rawUrl: string,
  owner: string,
  repo: string,
  isRedirectHop: boolean,
): boolean {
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
    const expectedPrefix = `/${owner}/${repo}/releases/download/`.toLowerCase();
    if (host === 'github.com' || host === 'www.github.com') {
      return lowerPath.startsWith(expectedPrefix);
    }
    if (
      isRedirectHop &&
      (host === 'objects.githubusercontent.com' ||
        host === 'release-assets.githubusercontent.com' ||
        host === 'github-releases.githubusercontent.com')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function fetchTrustedGithubAssetResponse(
  fetchFn: ReleaseFetchLike,
  initialUrl: string,
  owner: string,
  repo: string,
  opts?: { accept?: string; timeoutMs?: number },
): Promise<Response | null> {
  if (!isTrustedGithubAssetUrl(initialUrl, owner, repo, false)) {
    return null;
  }
  let currentUrl = initialUrl;
  const accept = opts?.accept || '*/*';
  const timeoutMs = opts?.timeoutMs ?? 8_000;
  for (let hop = 0; hop < 6; hop += 1) {
    const res = await fetchReleaseWithTimeout(
      fetchFn,
      currentUrl,
      {
        redirect: 'manual',
        headers: {
          Accept: accept,
          'User-Agent': 'Insiderview-Cloud-Worker/1.0',
        },
      },
      timeoutMs,
    );
    if (
      res.status === 301 ||
      res.status === 302 ||
      res.status === 303 ||
      res.status === 307 ||
      res.status === 308
    ) {
      const location = res.headers?.get?.('location') || res.headers?.get?.('Location') || '';
      if (!location) return null;
      const resolved = new URL(location, currentUrl).toString();
      if (!isTrustedGithubAssetUrl(resolved, owner, repo, true)) {
        return null;
      }
      currentUrl = resolved;
      continue;
    }
    return res;
  }
  return null;
}

async function probeHeadAsset(
  fetchFn: ReleaseFetchLike,
  url: string,
): Promise<{ exists: boolean; sizeBytes: number }> {
  try {
    const res = await fetchReleaseWithTimeout(
      fetchFn,
      url,
      {
        method: 'HEAD',
        redirect: 'follow',
        headers: {
          'User-Agent': 'Insiderview-Cloud-Worker/1.0',
        },
      },
      5_000,
    );
    if (res.ok || res.status === 302 || res.status === 301) {
      const sizeBytes = Number(res.headers?.get?.('content-length')) || 0;
      return { exists: true, sizeBytes };
    }
  } catch {
    // Asset not found or network probe failed
  }
  return { exists: false, sizeBytes: 0 };
}

async function resolveFromGithubAtom(
  fetchFn: ReleaseFetchLike,
  owner: string,
  repo: string,
  webOrigin: string,
  platform: ReleasePlatformTarget,
): Promise<UnifiedLatestReleasePayload | null> {
  const atomRes = await fetchReleaseWithTimeout(
    fetchFn,
    `https://github.com/${owner}/${repo}/releases.atom`,
    {
      headers: {
        Accept: 'application/atom+xml, application/xml, text/xml',
        'User-Agent': 'Insiderview-Cloud-Worker/1.0',
      },
    },
    6_000,
  );
  if (!atomRes.ok) return null;

  const xml = await atomRes.text();
  const entries = parseGithubReleasesAtom(xml, owner, repo);
  if (entries.length === 0) return null;

  // Inspect top 3 newest semver tags so an in-progress CI tag without assets yet
  // cleanly resolves to the highest ready installable release.
  const candidates = entries.slice(0, 3);
  let bestPartial: UnifiedLatestReleasePayload | null = null;

  for (const entry of candidates) {
    const baseDl = `https://github.com/${owner}/${repo}/releases/download/${encodeURIComponent(entry.tagName)}`;
    const apkFileName = `Insiderview-Mobile-${entry.version}.apk`;
    const exeFileName = `Insiderview.Desktop.Setup.${entry.version}.exe`;
    const apkUrl = `${baseDl}/${apkFileName}`;
    const exeUrl = `${baseDl}/${exeFileName}`;
    const ymlUrl = `${baseDl}/latest.yml`;
    const shaUrl = `${baseDl}/SHA256SUMS.txt`;

    const [apkProbe, exeProbe, ymlProbe, shaProbe] = await Promise.all([
      probeHeadAsset(fetchFn, apkUrl),
      probeHeadAsset(fetchFn, exeUrl),
      probeHeadAsset(fetchFn, ymlUrl),
      probeHeadAsset(fetchFn, shaUrl),
    ]);

    const payload: UnifiedLatestReleasePayload = {
      ok: true,
      repo: `${owner}/${repo}`,
      tagName: entry.tagName,
      version: entry.version,
      prerelease: entry.version.includes('-'),
      publishedAt: entry.publishedAt,
      releaseUrl: entry.releaseUrl,
      releaseNotes: entry.title || `Insiderview ${entry.tagName}`,
      source: 'github-atom',
      web: {
        url: webOrigin,
        version: entry.version,
      },
      windows: exeProbe.exists
        ? {
            fileName: exeFileName,
            downloadUrl: exeUrl,
            sizeBytes: exeProbe.sizeBytes,
            latestYmlUrl: ymlProbe.exists ? ymlUrl : null,
          }
        : null,
      android: apkProbe.exists
        ? {
            fileName: apkFileName,
            downloadUrl: apkUrl,
            sizeBytes: apkProbe.sizeBytes,
            // Keep shaUrl even if HEAD was rejected (403/405 on signed CDN); enricher handles 404 cleanly
            sha256Url: shaProbe.exists ? shaUrl : shaUrl,
          }
        : null,
    };

    const matchesTarget =
      platform === 'android'
        ? Boolean(payload.android)
        : platform === 'windows'
          ? Boolean(payload.windows)
          : platform === 'web'
            ? true
            : Boolean(payload.android && payload.windows);

    if (matchesTarget) {
      return payload;
    }
    if (!bestPartial && (payload.android || payload.windows)) {
      bestPartial = payload;
    }
  }

  if (bestPartial) return bestPartial;

  // Deterministic fallback for the absolute top tag if HEAD probes were blocked
  const top = entries[0];
  const baseDl = `https://github.com/${owner}/${repo}/releases/download/${encodeURIComponent(top.tagName)}`;
  return {
    ok: true,
    repo: `${owner}/${repo}`,
    tagName: top.tagName,
    version: top.version,
    prerelease: top.version.includes('-'),
    publishedAt: top.publishedAt,
    releaseUrl: top.releaseUrl,
    releaseNotes: top.title || `Insiderview ${top.tagName}`,
    source: 'github-atom',
    web: {
      url: webOrigin,
      version: top.version,
    },
    windows: {
      fileName: `Insiderview.Desktop.Setup.${top.version}.exe`,
      downloadUrl: `${baseDl}/Insiderview.Desktop.Setup.${top.version}.exe`,
      sizeBytes: 0,
      latestYmlUrl: `${baseDl}/latest.yml`,
    },
    android: {
      fileName: `Insiderview-Mobile-${top.version}.apk`,
      downloadUrl: `${baseDl}/Insiderview-Mobile-${top.version}.apk`,
      sizeBytes: 0,
      sha256Url: `${baseDl}/SHA256SUMS.txt`,
    },
  };
}

function hasRequiredAsset(
  payload: UnifiedLatestReleasePayload,
  platform: ReleasePlatformTarget,
): boolean {
  if (platform === 'android') return Boolean(payload.android?.downloadUrl);
  if (platform === 'windows') return Boolean(payload.windows?.downloadUrl);
  if (platform === 'web') return Boolean(payload.version);
  return Boolean(payload.android?.downloadUrl || payload.windows?.downloadUrl || payload.version);
}

async function readD1ReleaseSnapshot(
  env: WorkerEnv,
  platform: ReleasePlatformTarget,
): Promise<UnifiedLatestReleasePayload | null> {
  if (!env.DB || typeof env.DB.prepare !== 'function') return null;
  try {
    const row = await env.DB.prepare(
      'SELECT value_json FROM system_kv_cache WHERE cache_key = ? LIMIT 1',
    )
      .bind(`${RELEASE_SNAPSHOT_PREFIX}${platform}`)
      .first<{ value_json?: string }>();
    if (!row?.value_json) return null;
    const parsed = JSON.parse(row.value_json) as UnifiedLatestReleasePayload;
    if (parsed && parsed.ok && typeof parsed.version === 'string' && parsed.version.trim()) {
      return parsed;
    }
  } catch {
    // Non-fatal: system_kv_cache may not exist in minimal unit-test mocks
  }
  return null;
}

async function writeD1ReleaseSnapshot(
  env: WorkerEnv,
  platform: ReleasePlatformTarget,
  payload: UnifiedLatestReleasePayload,
): Promise<void> {
  if (!env.DB || typeof env.DB.prepare !== 'function') return;
  try {
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO system_kv_cache (cache_key, value_json, expires_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         value_json = excluded.value_json,
         expires_at_ms = excluded.expires_at_ms,
         updated_at_ms = excluded.updated_at_ms`,
    )
      .bind(
        `${RELEASE_SNAPSHOT_PREFIX}${platform}`,
        JSON.stringify(payload),
        now + RELEASE_SNAPSHOT_TTL_MS,
        now,
      )
      .run();
  } catch {
    // Non-fatal cache write error
  }
}

/**
 * Resolves the single highest ready release across Web, Windows Desktop & Android APK.
 *
 * Resilience & Direct-Jump guarantees:
 * 1. Fetches up to 50 releases from GitHub Releases API (with optional GITHUB_TOKEN)
 *    and sorts strictly by numeric semver descending (`beta.31 > beta.30 > beta.9`).
 * 2. If GitHub Releases API returns HTTP 403/429/5xx (Cloudflare shared egress IP rate limit),
 *    seamlessly falls back to GitHub's zero-rate-limit `releases.atom` feed + HEAD asset probes.
 * 3. Persists the highest valid release in D1 `system_kv_cache` and enforces a strict
 *    monotonic guard so clients NEVER regress to an older cached intermediate release.
 */
/**
 * Parses a standard `sha256sum` (GNU or BSD) file and extracts the exact
 * 64-character lowercase SHA-256 hex digest matching the target APK filename.
 * When `targetFileName` is provided, NEVER returns an unrelated APK's digest.
 */
export function parseSha256FromSumsText(
  text: string,
  targetFileName?: string | null,
  opts?: { allowBareHex?: boolean },
): string | null {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const cleanTargetRaw = (targetFileName || '').trim();
  const cleanTarget = (cleanTargetRaw.split(/[\\/]/).pop() || cleanTargetRaw).toLowerCase();

  // Only accept bare 64-hex digest when explicitly scoped to a single-file checksum or no target specified
  if (/^[a-fA-F0-9]{64}$/.test(raw)) {
    return opts?.allowBareHex || !cleanTarget ? raw.toLowerCase() : null;
  }

  const lines = raw.split(/\r?\n/);
  const releaseApkMatches: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // GNU sha256sum: `[\]<64-hex> [*]<filename>` OR BSD `SHA256 (<filename>) = <64-hex>`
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
  // Never substitute another file's hash when an explicit targetFileName was given and didn't match!
  if (cleanTarget) return null;
  return releaseApkMatches.length === 1 ? releaseApkMatches[0] : null;
}

async function readBoundedUtf8Text(res: Response, maxBytes = MAX_SHA256_MANIFEST_BYTES): Promise<string | null> {
  const cl = Number(res.headers?.get?.('content-length') || 0);
  if (Number.isFinite(cl) && cl > maxBytes) return null;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            return null;
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    return new TextDecoder().decode(merged);
  }
  const text = await res.text();
  return text.length <= maxBytes ? text : null;
}

async function enrichAndroidApkSha256(
  payload: UnifiedLatestReleasePayload,
  fetchFn: ReleaseFetchLike,
  owner: string,
  repo: string,
): Promise<UnifiedLatestReleasePayload> {
  if (!payload.android || !payload.android.sha256Url || payload.android.sha256) {
    return payload;
  }
  const initialUrl = payload.android.sha256Url;
  try {
    const res = await fetchTrustedGithubAssetResponse(fetchFn, initialUrl, owner, repo, {
      accept: 'text/plain, */*',
      timeoutMs: 4_000,
    });
    if (res && res.ok) {
      const text = await readBoundedUtf8Text(res, MAX_SHA256_MANIFEST_BYTES);
      if (text) {
        const allowBareHex = initialUrl.toLowerCase().endsWith(`${payload.android.fileName.toLowerCase()}.sha256`);
        const parsed = parseSha256FromSumsText(text, payload.android.fileName, { allowBareHex });
        if (parsed) {
          return {
            ...payload,
            android: {
              ...payload.android,
              sha256: parsed,
            },
          };
        }
      }
    }
  } catch {
    // Best-effort checksum enrichment; APK signing certificate pinning still runs on-device
  }
  return payload;
}

function didReleaseSnapshotChange(
  prev: UnifiedLatestReleasePayload | null,
  next: UnifiedLatestReleasePayload,
): boolean {
  if (!prev) return true;
  return (
    prev.version !== next.version ||
    prev.tagName !== next.tagName ||
    prev.android?.downloadUrl !== next.android?.downloadUrl ||
    prev.android?.sha256 !== next.android?.sha256 ||
    prev.android?.sha256Url !== next.android?.sha256Url ||
    prev.windows?.downloadUrl !== next.windows?.downloadUrl
  );
}

export async function resolveLatestReleasePayload(
  env: WorkerEnv,
  fetchFn: ReleaseFetchLike,
  opts?: {
    owner?: string;
    repo?: string;
    platform?: string | null;
  },
): Promise<{ status: number; payload: UnifiedLatestReleasePayload | { ok: false; error: string } }> {
  const owner = opts?.owner || 'ibsvishal16';
  const repo = opts?.repo || 'insiderview';
  const webOrigin = (env.WEB_APP_ORIGIN || 'https://insiderview-web.pages.dev').trim();
  const rawPlat = (opts?.platform || 'all').toLowerCase().trim();
  const platform: ReleasePlatformTarget =
    rawPlat === 'android' || rawPlat === 'windows' || rawPlat === 'web' ? rawPlat : 'all';

  let livePayload: UnifiedLatestReleasePayload | null = null;
  let lastError = 'Release metadata unavailable';

  // 1. Primary: GitHub Releases API (per_page=50, authenticated if GITHUB_TOKEN is set)
  try {
    const ghHeaders: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Insiderview-Cloud-Worker/1.0',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    const token = (env.GITHUB_TOKEN || '').trim();
    if (token) {
      ghHeaders.Authorization = `Bearer ${token}`;
    }

    let ghRes = await fetchReleaseWithTimeout(
      fetchFn,
      `https://api.github.com/repos/${owner}/${repo}/releases?per_page=50`,
      { headers: ghHeaders },
      6_000,
    );

    if (ghRes.status === 404) {
      ghRes = await fetchReleaseWithTimeout(
        fetchFn,
        `https://api.github.com/repos/${owner}/${repo}/releases/latest`,
        { headers: ghHeaders },
        6_000,
      );
    }

    if (ghRes.ok) {
      const raw = (await ghRes.json()) as GithubReleaseRecord[] | GithubReleaseRecord;
      const list = (Array.isArray(raw) ? raw : [raw])
        .filter((r) => r && !r.draft && typeof r.tag_name === 'string')
        .sort((a, b) => compareReleaseSemverDesc(a.tag_name || '', b.tag_name || ''));
      const picked = pickBestReleaseForPlatform(list, platform);
      if (picked && picked.tag_name) {
        livePayload = buildPayloadFromGithubRelease(picked, owner, repo, webOrigin);
      } else {
        lastError = 'No published release found';
      }
    } else {
      lastError = `GitHub Releases API returned HTTP ${ghRes.status}`;
    }
  } catch (err) {
    lastError = err instanceof Error ? err.message : 'GitHub Releases API request failed';
  }

  // 2. Zero-Rate-Limit Fallback: GitHub releases.atom + HEAD asset verification
  if (!livePayload) {
    try {
      const atomPayload = await resolveFromGithubAtom(fetchFn, owner, repo, webOrigin, platform);
      if (atomPayload) {
        livePayload = atomPayload;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : lastError;
    }
  }

  // 3. Monotonic Anti-Regression & Outage Shield via D1 system_kv_cache
  const storedSnapshot = await readD1ReleaseSnapshot(env, platform);

  if (livePayload) {
    livePayload = await enrichAndroidApkSha256(livePayload, fetchFn, owner, repo);
    if (
      storedSnapshot &&
      hasRequiredAsset(storedSnapshot, platform) &&
      compareReleaseSemverAsc(storedSnapshot.version, livePayload.version) > 0
    ) {
      const healed = await enrichAndroidApkSha256(storedSnapshot, fetchFn, owner, repo);
      if (didReleaseSnapshotChange(storedSnapshot, healed)) {
        await writeD1ReleaseSnapshot(env, platform, healed);
      }
      return {
        status: 200,
        payload: { ...healed, source: 'd1-snapshot' },
      };
    }
    // Preserve previously verified android.sha256 for the same version+APK if transient SHA256SUMS fetch failed
    if (
      storedSnapshot &&
      compareReleaseSemverAsc(storedSnapshot.version, livePayload.version) === 0 &&
      storedSnapshot.android?.sha256 &&
      livePayload.android &&
      !livePayload.android.sha256 &&
      storedSnapshot.android.fileName === livePayload.android.fileName &&
      storedSnapshot.android.downloadUrl === livePayload.android.downloadUrl
    ) {
      livePayload = {
        ...livePayload,
        android: {
          ...livePayload.android,
          sha256: storedSnapshot.android.sha256,
          sha256Url: livePayload.android.sha256Url ?? storedSnapshot.android.sha256Url,
        },
      };
    }
    if (didReleaseSnapshotChange(storedSnapshot, livePayload)) {
      await writeD1ReleaseSnapshot(env, platform, livePayload);
    }
    return { status: 200, payload: livePayload };
  }

  if (storedSnapshot) {
    const healed = await enrichAndroidApkSha256(storedSnapshot, fetchFn, owner, repo);
    if (didReleaseSnapshotChange(storedSnapshot, healed)) {
      await writeD1ReleaseSnapshot(env, platform, healed);
    }
    return {
      status: 200,
      payload: { ...healed, source: 'd1-snapshot' },
    };
  }

  const status = lastError === 'No published release found' ? 404 : 502;
  return {
    status,
    payload: { ok: false, error: lastError },
  };
}
