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
  const androidApk = assets.find(
    (a) =>
      typeof a.name === 'string' &&
      a.name.toLowerCase().endsWith('.apk') &&
      Boolean(a.browser_download_url),
  );
  const sha256Asset = assets.find(
    (a) => typeof a.name === 'string' && a.name.toLowerCase().includes('sha256'),
  );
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

async function probeHeadAsset(
  fetchFn: ReleaseFetchLike,
  url: string,
): Promise<{ exists: boolean; sizeBytes: number }> {
  try {
    const res = await fetchFn(url, {
      method: 'HEAD',
      redirect: 'follow',
      headers: {
        'User-Agent': 'Insiderview-Cloud-Worker/1.0',
      },
    });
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
  const atomRes = await fetchFn(`https://github.com/${owner}/${repo}/releases.atom`, {
    headers: {
      Accept: 'application/atom+xml, application/xml, text/xml',
      'User-Agent': 'Insiderview-Cloud-Worker/1.0',
    },
  });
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
            sha256Url: shaProbe.exists ? shaUrl : null,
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

    let ghRes = await fetchFn(
      `https://api.github.com/repos/${owner}/${repo}/releases?per_page=50`,
      { headers: ghHeaders },
    );

    if (ghRes.status === 404) {
      ghRes = await fetchFn(
        `https://api.github.com/repos/${owner}/${repo}/releases/latest`,
        { headers: ghHeaders },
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
    if (
      storedSnapshot &&
      hasRequiredAsset(storedSnapshot, platform) &&
      compareReleaseSemverAsc(storedSnapshot.version, livePayload.version) > 0
    ) {
      return {
        status: 200,
        payload: { ...storedSnapshot, source: 'd1-snapshot' },
      };
    }
    await writeD1ReleaseSnapshot(env, platform, livePayload);
    return { status: 200, payload: livePayload };
  }

  if (storedSnapshot) {
    return {
      status: 200,
      payload: { ...storedSnapshot, source: 'd1-snapshot' },
    };
  }

  const status = lastError === 'No published release found' ? 404 : 502;
  return {
    status,
    payload: { ok: false, error: lastError },
  };
}
