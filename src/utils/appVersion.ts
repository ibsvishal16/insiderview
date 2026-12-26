declare const __APP_VERSION__: string | undefined;

/**
 * Single source of truth for Insiderview app version & unified GitHub Release metadata
 * across Web, Windows Desktop, and Android Mobile builds.
 *
 * At build time Vite injects `__APP_VERSION__` from root `package.json`.
 */
export const APP_VERSION: string =
  typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim()
    ? __APP_VERSION__.trim()
    : '0.2.0-beta.59';

export const GITHUB_RELEASES_OWNER = 'ibsvishal16';
export const GITHUB_RELEASES_REPO = 'insiderview';
export const WEB_APP_PRODUCTION_URL = 'https://insiderview-web.pages.dev';

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function normalizeReleaseVersion(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const match = SEMVER_RE.exec(raw.trim());
  if (!match) return null;
  return `${match[1]}.${match[2]}.${match[3]}${match[4] ? `-${match[4]}` : ''}`;
}

/**
 * SemVer 2.0.0 comparison with proper numeric pre-release ordering (`beta.10 > beta.9`).
 * Returns > 0 if a > b, < 0 if a < b, 0 if equal.
 */
export function compareAppSemver(a: string, b: string): number {
  const ma = SEMVER_RE.exec(a.trim());
  const mb = SEMVER_RE.exec(b.trim());
  if (!ma || !mb) {
    return a.localeCompare(b);
  }
  for (let i = 1; i <= 3; i += 1) {
    const na = Number(ma[i]);
    const nb = Number(mb[i]);
    if (na !== nb) return na > nb ? 1 : -1;
  }
  const preA = ma[4] || '';
  const preB = mb[4] || '';
  if (!preA && !preB) return 0;
  if (!preA) return 1; // stable > pre-release
  if (!preB) return -1;

  const partsA = preA.split('.');
  const partsB = preB.split('.');
  const maxLen = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < maxLen; i += 1) {
    const pa = partsA[i];
    const pb = partsB[i];
    if (pa === undefined) return -1;
    if (pb === undefined) return 1;
    const isNumA = /^\d+$/.test(pa);
    const isNumB = /^\d+$/.test(pb);
    if (isNumA && isNumB) {
      const diff = Number(pa) - Number(pb);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (isNumA !== isNumB) {
      return isNumA ? -1 : 1;
    } else if (pa !== pb) {
      return pa > pb ? 1 : -1;
    }
  }
  return 0;
}
