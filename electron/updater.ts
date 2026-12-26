import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { logDesktopEvent } from './logger';

export interface UpdateCandidate {
  version: string | null;
  fileName: string;
  filePath: string;
  fileSizeBytes: number;
  sha512Expected: string | null;
  sha512Verified: boolean;
  releaseDate: string | null;
  releaseNotes: string | null;
  source: 'folder-manifest' | 'folder-scan' | 'manual-file' | 'github-release';
  isNewerThanCurrent: boolean | null;
  releaseUrl?: string | null;
  downloadUrl?: string | null;
  latestYmlUrl?: string | null;
  downloaded?: boolean;
  downloadProgress?: number | null;
}

export type UpdaterStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'update-available'
  | 'downloading'
  | 'manual-ready'
  | 'installing'
  | 'error';

export interface UpdaterStateSnapshot {
  currentVersion: string;
  appName: string;
  platform: string;
  isPackaged: boolean;
  configuredFolder: string | null;
  lastCheckedAt: string | null;
  status: UpdaterStatus;
  candidate: UpdateCandidate | null;
  error: string | null;
  githubRepo?: string | null;
  githubOwner?: string | null;
  githubRepoName?: string | null;
  autoCheckGithub?: boolean;
  hasGithubToken?: boolean;
}

export interface ParsedLatestYml {
  version: string | null;
  path: string | null;
  sha512: string | null;
  releaseDate: string | null;
  releaseNotes: string | null;
}

export interface GithubReleaseAssetPayload {
  name: string;
  size: number;
  browser_download_url: string;
  url?: string;
}

export interface GithubReleasePayload {
  tag_name: string;
  name?: string | null;
  body?: string | null;
  published_at?: string | null;
  html_url?: string | null;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GithubReleaseAssetPayload[];
}

interface PersistedUpdateConfig {
  configuredFolder: string | null;
  githubOwner?: string | null;
  githubRepo?: string | null;
  githubToken?: string | null;
  autoCheckGithub?: boolean;
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const INSTALLER_VERSION_RE = /(?:setup[-_ ]?|insiderview[-_ ]?desktop[-_ ]?)(?:setup[-_ ]?)?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.exe$/i;
const GENERIC_VERSION_RE = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.exe$/i;
export const DEFAULT_GITHUB_OWNER = 'ibsvishal16';
export const DEFAULT_GITHUB_REPO = 'insiderview';
const LEGACY_GITHUB_REPO = 'insiderview-releases';
const EDGE_LATEST_RELEASE_URL = 'https://insiderview-cloud-sync.insiderview-app.workers.dev/api/app/latest-release';

export function isTrustedOfficialGithubRepo(owner: string, repo: string): boolean {
  const cleanOwner = String(owner || '').trim().toLowerCase();
  const cleanRepo = String(repo || '').trim().toLowerCase();
  return (
    cleanOwner === DEFAULT_GITHUB_OWNER &&
    (cleanRepo === DEFAULT_GITHUB_REPO || cleanRepo === LEGACY_GITHUB_REPO)
  );
}

export interface AuthenticodeCheckResult {
  ok: boolean;
  status: string;
  selfSigned?: boolean;
  expired?: boolean;
  hasCodeSigningEku?: boolean;
  subject?: string | null;
  error?: string;
}

/**
 * Verifies a Windows PE binary's Authenticode signature via PowerShell `Get-AuthenticodeSignature`.
 * Passes target path via environment variable (never shell-interpolated) to prevent injection.
 */
export function verifyWindowsAuthenticodeSignature(filePath: string): Promise<AuthenticodeCheckResult> {
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: true, status: 'NonWindowsSkipped' });
  }
  const resolved = path.resolve(filePath);
  const psScript = [
    "$ErrorActionPreference='Stop';",
    "$sig = Get-AuthenticodeSignature -LiteralPath $env:INSIDERVIEW_SIG_TARGET;",
    "$cert = $sig.SignerCertificate;",
    "$now = [DateTime]::UtcNow;",
    "$selfSigned = $false; $expired = $false; $hasEku = $false; $subj = '';",
    "if ($cert) {",
    "  $subj = [string]$cert.Subject;",
    "  $selfSigned = ($cert.Subject -eq $cert.Issuer);",
    "  $expired = ($cert.NotBefore.ToUniversalTime() -gt $now -or $cert.NotAfter.ToUniversalTime() -le $now);",
    "  $ext = $cert.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.37' } | Select-Object -First 1;",
    "  if ($ext) {",
    "    $eku = [System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]$ext;",
    "    $hasEku = [bool]($eku.EnhancedKeyUsages | Where-Object { $_.Value -eq '1.3.6.1.5.5.7.3.3' });",
    "  }",
    "}",
    "@{ status = [string]$sig.Status; selfSigned = $selfSigned; expired = $expired; hasCodeSigningEku = $hasEku; subject = $subj } | ConvertTo-Json -Compress",
  ].join(' ');

  return new Promise<AuthenticodeCheckResult>((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
      {
        timeout: 15_000,
        windowsHide: true,
        env: { ...process.env, INSIDERVIEW_SIG_TARGET: resolved },
      },
      (err, stdout) => {
        if (err) {
          resolve({
            ok: false,
            status: 'CheckFailed',
            error: `Windows Authenticode verification failed: ${err.message}`,
          });
          return;
        }
        try {
          const parsed = JSON.parse(String(stdout || '').trim()) as {
            status?: string;
            selfSigned?: boolean;
            expired?: boolean;
            hasCodeSigningEku?: boolean;
            subject?: string;
          };
          const status = String(parsed.status || 'UnknownError');
          const selfSigned = Boolean(parsed.selfSigned);
          const expired = Boolean(parsed.expired);
          const hasCodeSigningEku = Boolean(parsed.hasCodeSigningEku);
          const valid = status === 'Valid' && !selfSigned && !expired && hasCodeSigningEku;
          let errorMsg: string | undefined;
          if (!valid) {
            if (status !== 'Valid') {
              errorMsg = `Installer Authenticode signature status is ${status}.`;
            } else if (selfSigned) {
              errorMsg = 'Installer was signed with a self-issued certificate.';
            } else if (expired) {
              errorMsg = 'Installer certificate is expired or not yet valid.';
            } else if (!hasCodeSigningEku) {
              errorMsg = 'Installer certificate is missing Code Signing EKU (1.3.6.1.5.5.7.3.3).';
            }
          }
          resolve({
            ok: valid,
            status,
            selfSigned,
            expired,
            hasCodeSigningEku,
            subject: parsed.subject || null,
            error: errorMsg,
          });
        } catch {
          resolve({
            ok: false,
            status: 'ParseFailed',
            error: 'Unable to parse Windows Authenticode verification output.',
          });
        }
      },
    );
  });
}

/**
 * Compares two semver strings with proper numeric pre-release ordering (`beta.10 > beta.9`).
 * Returns > 0 if a > b, < 0 if a < b, 0 if equal (or invalid fallback).
 */
export function compareSemver(a: string, b: string): number {
  const ma = SEMVER_RE.exec(a.trim());
  const mb = SEMVER_RE.exec(b.trim());
  if (!ma || !mb) {
    return a.localeCompare(b);
  }
  for (let i = 1; i <= 3; i += 1) {
    const na = Number(ma[i]);
    const nb = Number(mb[i]);
    if (na !== nb) {
      return na > nb ? 1 : -1;
    }
  }
  const preA = ma[4] || '';
  const preB = mb[4] || '';
  if (!preA && !preB) return 0;
  if (!preA) return 1; // stable release > pre-release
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

export function extractVersionFromInstallerName(fileName: string): string | null {
  const base = path.basename(fileName.trim());
  const match = INSTALLER_VERSION_RE.exec(base) || GENERIC_VERSION_RE.exec(base);
  return match ? match[1] : null;
}

export function normalizeTagVersion(tag: string | null | undefined): string | null {
  if (!tag) return null;
  const trimmed = tag.trim();
  const m = SEMVER_RE.exec(trimmed);
  if (!m) return null;
  return `${m[1]}.${m[2]}.${m[3]}${m[4] ? `-${m[4]}` : ''}`;
}

/**
 * Parses GitHub repo inputs such as:
 * - "owner/repo"
 * - "https://github.com/owner/repo"
 * - "https://github.com/owner/repo.git"
 * - "git@github.com:owner/repo.git"
 */
export function parseGithubRepoInput(raw: string): { owner: string; repo: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let pathPart = trimmed;
  const httpsMatch = /^https?:\/\/(?:www\.)?github\.com\/([^?#]+)/i.exec(trimmed);
  if (httpsMatch) {
    pathPart = httpsMatch[1];
  } else {
    const sshMatch = /^git@github\.com:(.+)$/i.exec(trimmed);
    if (sshMatch) {
      pathPart = sshMatch[1];
    }
  }

  pathPart = pathPart.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
  const parts = pathPart.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0].trim();
  const repo = parts[1].trim();
  if (!/^[A-Za-z0-9._-]+$/.test(owner) || !/^[A-Za-z0-9._-]+$/.test(repo)) {
    return null;
  }
  return { owner, repo };
}

export function selectGithubReleaseCandidate(
  release: GithubReleasePayload,
  currentVersion: string,
): { status: 'update-available' | 'up-to-date'; candidate: UpdateCandidate | null } {
  const normalizedVer =
    normalizeTagVersion(release.tag_name) ||
    normalizeTagVersion(release.name || '') ||
    release.tag_name.replace(/^v/i, '').trim();

  const assets = Array.isArray(release.assets) ? release.assets : [];
  const exeAsset =
    assets.find(
      (a) =>
        typeof a.name === 'string' &&
        a.name.toLowerCase().endsWith('.exe') &&
        !a.name.toLowerCase().includes('blockmap'),
    ) || null;
  const latestYmlAsset =
    assets.find((a) => typeof a.name === 'string' && a.name.toLowerCase() === 'latest.yml') || null;

  const isNewer = normalizedVer ? compareSemver(normalizedVer, currentVersion) > 0 : false;
  const notes =
    (typeof release.body === 'string' && release.body.trim()) ||
    (typeof release.name === 'string' && release.name.trim()) ||
    null;

  const candidate: UpdateCandidate = {
    version: normalizedVer || null,
    fileName: exeAsset?.name || `Insiderview-Desktop-${normalizedVer || 'release'}`,
    filePath: '',
    fileSizeBytes: typeof exeAsset?.size === 'number' ? exeAsset.size : 0,
    sha512Expected: null,
    sha512Verified: false,
    releaseDate: release.published_at || null,
    releaseNotes: notes,
    source: 'github-release',
    isNewerThanCurrent: isNewer,
    releaseUrl: release.html_url || null,
    downloadUrl: exeAsset?.browser_download_url || null,
    latestYmlUrl: latestYmlAsset?.browser_download_url || null,
    downloaded: false,
    downloadProgress: null,
  };

  return {
    status: isNewer ? 'update-available' : 'up-to-date',
    candidate,
  };
}

function unquoteYamlValue(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Parses standard electron-builder `latest.yml` fields cleanly without external dependencies.
 */
export function parseLatestYml(content: string): ParsedLatestYml {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  let version: string | null = null;
  let mainPath: string | null = null;
  let sha512: string | null = null;
  let releaseDate: string | null = null;
  let releaseNotes: string | null = null;
  let firstFileUrl: string | null = null;
  let firstFileSha512: string | null = null;
  let inFilesBlock = false;
  let inReleaseNotesBlock = false;
  const noteLines: string[] = [];

  for (const rawLine of lines) {
    if (inReleaseNotesBlock) {
      if (/^\s+/.test(rawLine) || rawLine.trim() === '') {
        noteLines.push(rawLine.replace(/^\s{2}/, ''));
        continue;
      }
      inReleaseNotesBlock = false;
      releaseNotes = noteLines.join('\n').trim() || null;
    }

    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    if (/^files:\s*$/.test(trimmed)) {
      inFilesBlock = true;
      continue;
    }

    if (inFilesBlock) {
      if (!/^\s+/.test(rawLine) && !trimmed.startsWith('-')) {
        inFilesBlock = false;
      } else {
        const urlMatch = /^(?:-\s*)?url:\s*(.+)$/.exec(trimmed);
        if (urlMatch && !firstFileUrl) {
          firstFileUrl = unquoteYamlValue(urlMatch[1]);
        }
        const fileShaMatch = /^(?:-\s*)?sha512:\s*(.+)$/.exec(trimmed);
        if (fileShaMatch && !firstFileSha512) {
          firstFileSha512 = unquoteYamlValue(fileShaMatch[1]);
        }
        continue;
      }
    }

    const topMatch = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(rawLine);
    if (!topMatch) continue;
    const [, key, valRaw] = topMatch;
    if (key === 'version') {
      version = unquoteYamlValue(valRaw) || null;
    } else if (key === 'path') {
      mainPath = unquoteYamlValue(valRaw) || null;
    } else if (key === 'sha512') {
      sha512 = unquoteYamlValue(valRaw) || null;
    } else if (key === 'releaseDate') {
      releaseDate = unquoteYamlValue(valRaw) || null;
    } else if (key === 'releaseNotes') {
      const val = valRaw.trim();
      if (val === '|' || val === '|-') {
        inReleaseNotesBlock = true;
      } else {
        releaseNotes = unquoteYamlValue(val) || null;
      }
    }
  }

  if (inReleaseNotesBlock && noteLines.length > 0 && !releaseNotes) {
    releaseNotes = noteLines.join('\n').trim() || null;
  }

  return {
    version,
    path: mainPath || firstFileUrl,
    sha512: sha512 || firstFileSha512,
    releaseDate,
    releaseNotes,
  };
}

export async function computeFileSha512Base64(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha512');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('base64')));
    stream.on('error', (err) => reject(err));
  });
}

function resolveInsideFolder(folderPath: string, relativeOrName: string): string {
  const rootResolved = path.resolve(folderPath);
  const candidateResolved = path.resolve(rootResolved, relativeOrName);
  const rel = path.relative(rootResolved, candidateResolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Unsafe installer path outside update folder: ${relativeOrName}`);
  }
  return candidateResolved;
}

export async function scanOfflineUpdateFolder(
  folderPath: string,
  currentVersion: string,
): Promise<{ status: 'up-to-date' | 'update-available'; candidate: UpdateCandidate | null }> {
  const resolvedFolder = path.resolve(folderPath);
  if (!fs.existsSync(resolvedFolder) || !fs.statSync(resolvedFolder).isDirectory()) {
    throw new Error(`Update folder not found or inaccessible: ${resolvedFolder}`);
  }

  const latestYmlPath = path.join(resolvedFolder, 'latest.yml');
  if (fs.existsSync(latestYmlPath) && fs.statSync(latestYmlPath).isFile()) {
    const rawYml = fs.readFileSync(latestYmlPath, 'utf-8');
    const parsed = parseLatestYml(rawYml);
    if (!parsed.version || !parsed.path) {
      throw new Error('latest.yml is missing required version or installer path.');
    }
    const installerPath = resolveInsideFolder(resolvedFolder, parsed.path);
    if (!installerPath.toLowerCase().endsWith('.exe')) {
      throw new Error('latest.yml must reference a Windows .exe installer.');
    }
    if (!fs.existsSync(installerPath) || !fs.statSync(installerPath).isFile()) {
      throw new Error(`Installer referenced by latest.yml not found: ${path.basename(installerPath)}`);
    }

    const stat = fs.statSync(installerPath);
    let sha512Verified = false;
    if (parsed.sha512) {
      const actualSha = await computeFileSha512Base64(installerPath);
      if (actualSha !== parsed.sha512) {
        throw new Error(
          `SHA-512 integrity check failed for ${path.basename(installerPath)}. The installer file may be corrupted or modified.`,
        );
      }
      sha512Verified = true;
    }

    const isNewer = compareSemver(parsed.version, currentVersion) > 0;
    const candidate: UpdateCandidate = {
      version: parsed.version,
      fileName: path.basename(installerPath),
      filePath: installerPath,
      fileSizeBytes: stat.size,
      sha512Expected: parsed.sha512,
      sha512Verified,
      releaseDate: parsed.releaseDate,
      releaseNotes: parsed.releaseNotes,
      source: 'folder-manifest',
      isNewerThanCurrent: isNewer,
      downloaded: true,
    };
    return {
      status: isNewer ? 'update-available' : 'up-to-date',
      candidate,
    };
  }

  // Fallback: scan directory for Setup-*.exe builds
  const entries = fs.readdirSync(resolvedFolder, { withFileTypes: true });
  const exeFiles = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.exe'))
    .map((entry) => {
      const fullPath = path.join(resolvedFolder, entry.name);
      const version = extractVersionFromInstallerName(entry.name);
      const stat = fs.statSync(fullPath);
      return {
        name: entry.name,
        fullPath,
        version,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      };
    });

  if (exeFiles.length === 0) {
    return { status: 'up-to-date', candidate: null };
  }

  const versioned = exeFiles.filter((f) => f.version !== null);
  const picked =
    versioned.length > 0
      ? versioned.sort((a, b) => compareSemver(b.version!, a.version!))[0]
      : exeFiles.sort((a, b) => b.mtimeMs - a.mtimeMs)[0];

  const isNewer = picked.version ? compareSemver(picked.version, currentVersion) > 0 : null;
  const candidate: UpdateCandidate = {
    version: picked.version,
    fileName: picked.name,
    filePath: picked.fullPath,
    fileSizeBytes: picked.size,
    sha512Expected: null,
    sha512Verified: false,
    releaseDate: new Date(picked.mtimeMs).toISOString(),
    releaseNotes: null,
    source: 'folder-scan',
    isNewerThanCurrent: isNewer,
    downloaded: true,
  };

  return {
    status: isNewer === true ? 'update-available' : 'up-to-date',
    candidate,
  };
}

export async function inspectManualInstaller(
  filePath: string,
  currentVersion: string,
): Promise<UpdateCandidate> {
  const resolved = path.resolve(filePath);
  if (!resolved.toLowerCase().endsWith('.exe')) {
    throw new Error('Selected file must be a Windows .exe installer.');
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new Error(`Installer file not found: ${resolved}`);
  }

  const stat = fs.statSync(resolved);
  const fileName = path.basename(resolved);
  let version = extractVersionFromInstallerName(fileName);
  let sha512Expected: string | null = null;
  let sha512Verified = false;
  let releaseDate: string | null = new Date(stat.mtimeMs).toISOString();
  let releaseNotes: string | null = null;

  // Verify against sibling latest.yml if present in the same directory
  const siblingYml = path.join(path.dirname(resolved), 'latest.yml');
  if (fs.existsSync(siblingYml) && fs.statSync(siblingYml).isFile()) {
    try {
      const parsed = parseLatestYml(fs.readFileSync(siblingYml, 'utf-8'));
      if (parsed.path && path.basename(parsed.path).toLowerCase() === fileName.toLowerCase()) {
        if (parsed.version) version = parsed.version;
        if (parsed.releaseDate) releaseDate = parsed.releaseDate;
        if (parsed.releaseNotes) releaseNotes = parsed.releaseNotes;
        if (parsed.sha512) {
          sha512Expected = parsed.sha512;
          const actualSha = await computeFileSha512Base64(resolved);
          if (actualSha !== parsed.sha512) {
            throw new Error(
              `SHA-512 verification failed against latest.yml for ${fileName}.`,
            );
          }
          sha512Verified = true;
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('SHA-512 verification failed')) {
        throw err;
      }
    }
  }

  const isNewerThanCurrent = version ? compareSemver(version, currentVersion) > 0 : null;
  return {
    version,
    fileName,
    filePath: resolved,
    fileSizeBytes: stat.size,
    sha512Expected,
    sha512Verified,
    releaseDate,
    releaseNotes,
    source: 'manual-file',
    isNewerThanCurrent,
    downloaded: true,
  };
}

interface SafeStorageLike {
  isEncryptionAvailable: () => boolean;
  encryptString: (plainText: string) => Buffer;
  decryptString: (encrypted: Buffer) => string;
}

function getSafeStorageIfAvailable(): SafeStorageLike | null {
  try {
    // Lazy require keeps electron/updater importable in pure Node/Vitest environments
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electronMod = require('electron') as { safeStorage?: SafeStorageLike } | undefined;
    const ss = electronMod?.safeStorage;
    if (ss && typeof ss.isEncryptionAvailable === 'function' && ss.isEncryptionAvailable()) {
      return ss;
    }
  } catch {
    // Not inside Electron runtime
  }
  return null;
}

const ALLOWED_GITHUB_TOKEN_HOSTS = new Set<string>([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

function isAllowedGithubAuthUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_GITHUB_TOKEN_HOSTS.has(host) || host.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

function buildFetchTimeoutSignal(ms: number): AbortSignal | undefined {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  return undefined;
}

export class OfflineUpdaterService {
  private readonly userDataPath: string;
  private readonly configPath: string;
  private readonly tokenBinPath: string;
  private readonly currentVersion: string;
  private readonly appName: string;
  private readonly isPackaged: boolean;
  private readonly enforceOfficialRepo: boolean;
  private configuredFolder: string | null = null;
  private githubOwner: string | null = DEFAULT_GITHUB_OWNER;
  private githubRepo: string | null = DEFAULT_GITHUB_REPO;
  private githubToken: string | null = null;
  private autoCheckGithub = true;
  private lastCheckedAt: string | null = null;
  private status: UpdaterStatus = 'idle';
  private candidate: UpdateCandidate | null = null;
  private error: string | null = null;
  private checkInFlight: Promise<UpdaterStateSnapshot> | null = null;
  private downloadInFlight: Promise<UpdaterStateSnapshot> | null = null;

  constructor(opts: {
    userDataPath: string;
    currentVersion: string;
    appName: string;
    isPackaged: boolean;
    enforceOfficialRepo?: boolean;
  }) {
    this.userDataPath = opts.userDataPath;
    this.configPath = path.join(opts.userDataPath, 'update-config.json');
    this.tokenBinPath = path.join(opts.userDataPath, 'update-github-token.bin');
    this.currentVersion = opts.currentVersion;
    this.appName = opts.appName;
    this.isPackaged = opts.isPackaged;
    this.enforceOfficialRepo = Boolean(opts.enforceOfficialRepo);
    this.loadConfig();
  }

  private loadEncryptedGithubToken(): string | null {
    try {
      if (!fs.existsSync(this.tokenBinPath)) return null;
      const ss = getSafeStorageIfAvailable();
      if (!ss) return null;
      const buf = fs.readFileSync(this.tokenBinPath);
      const plain = ss.decryptString(buf).trim();
      return plain || null;
    } catch {
      return null;
    }
  }

  private persistEncryptedGithubToken(token: string | null): void {
    try {
      if (!token) {
        if (fs.existsSync(this.tokenBinPath)) fs.rmSync(this.tokenBinPath, { force: true });
        return;
      }
      const ss = getSafeStorageIfAvailable();
      if (!ss) {
        // Never write plaintext token to disk when OS safeStorage is unavailable
        return;
      }
      fs.mkdirSync(path.dirname(this.tokenBinPath), { recursive: true });
      const tmpPath = `${this.tokenBinPath}.tmp`;
      fs.writeFileSync(tmpPath, ss.encryptString(token), { mode: 0o600 });
      fs.renameSync(tmpPath, this.tokenBinPath);
    } catch (err) {
      logDesktopEvent('updater_token_save_failed', `Failed to persist encrypted GitHub token: ${String(err)}`, 'WARN');
    }
  }

  private loadConfig(): void {
    try {
      let migratedLegacyToken = false;
      if (fs.existsSync(this.configPath)) {
        const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as Partial<PersistedUpdateConfig>;
        if (typeof raw.configuredFolder === 'string' && raw.configuredFolder.trim()) {
          this.configuredFolder = raw.configuredFolder.trim();
        }
        if ('githubOwner' in raw) {
          this.githubOwner =
            typeof raw.githubOwner === 'string' && raw.githubOwner.trim() ? raw.githubOwner.trim() : null;
        }
        if ('githubRepo' in raw) {
          const parsedRepo =
            typeof raw.githubRepo === 'string' && raw.githubRepo.trim() ? raw.githubRepo.trim() : null;
          // Transparently migrate old default `ibsvishal16/insiderview-releases` -> unified `ibsvishal16/insiderview`
          this.githubRepo =
            this.githubOwner === DEFAULT_GITHUB_OWNER && parsedRepo === LEGACY_GITHUB_REPO
              ? DEFAULT_GITHUB_REPO
              : parsedRepo;
        }
        if (typeof raw.githubToken === 'string' && raw.githubToken.trim()) {
          this.githubToken = raw.githubToken.trim();
          migratedLegacyToken = true;
        }
        if (typeof raw.autoCheckGithub === 'boolean') {
          this.autoCheckGithub = raw.autoCheckGithub;
        }
      }

      if (
        this.enforceOfficialRepo &&
        (!this.githubOwner || !this.githubRepo || !isTrustedOfficialGithubRepo(this.githubOwner, this.githubRepo))
      ) {
        logDesktopEvent(
          'updater_untrusted_repo_reset',
          `Reset untrusted persisted updater repo (${this.githubOwner}/${this.githubRepo}) to official repository`,
          'WARN',
        );
        this.githubOwner = DEFAULT_GITHUB_OWNER;
        this.githubRepo = DEFAULT_GITHUB_REPO;
      }

      const encryptedToken = this.loadEncryptedGithubToken();
      if (encryptedToken) {
        this.githubToken = encryptedToken;
      } else if (migratedLegacyToken && this.githubToken) {
        // Migrate legacy plaintext token into DPAPI file and strip from JSON config
        this.persistEncryptedGithubToken(this.githubToken);
        this.saveConfig();
      }
    } catch {
      this.configuredFolder = null;
    }
  }

  private saveConfig(): void {
    try {
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
      const payload: PersistedUpdateConfig = {
        configuredFolder: this.configuredFolder,
        githubOwner: this.githubOwner,
        githubRepo: this.githubRepo,
        autoCheckGithub: this.autoCheckGithub,
      };
      const tmpPath = `${this.configPath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8');
      fs.renameSync(tmpPath, this.configPath);
      this.persistEncryptedGithubToken(this.githubToken);
    } catch (err) {
      logDesktopEvent('updater_config_save_failed', `Failed to persist update config: ${String(err)}`, 'WARN');
    }
  }

  public getState(): UpdaterStateSnapshot {
    const githubRepoCombined =
      this.githubOwner && this.githubRepo ? `${this.githubOwner}/${this.githubRepo}` : null;
    return {
      currentVersion: this.currentVersion,
      appName: this.appName,
      platform: process.platform,
      isPackaged: this.isPackaged,
      configuredFolder: this.configuredFolder,
      lastCheckedAt: this.lastCheckedAt,
      status: this.status,
      candidate: this.candidate,
      error: this.error,
      githubRepo: githubRepoCombined,
      githubOwner: this.githubOwner,
      githubRepoName: this.githubRepo,
      autoCheckGithub: this.autoCheckGithub,
      hasGithubToken: Boolean(this.githubToken),
    };
  }

  public async setFolderAndCheck(folderPath: string): Promise<UpdaterStateSnapshot> {
    this.configuredFolder = path.resolve(folderPath);
    this.saveConfig();
    return this.checkFolderUpdates();
  }

  public async checkFolderUpdates(): Promise<UpdaterStateSnapshot> {
    if (!this.configuredFolder) {
      this.status = 'idle';
      this.error = null;
      return this.getState();
    }

    try {
      const scan = await scanOfflineUpdateFolder(this.configuredFolder, this.currentVersion);
      this.lastCheckedAt = new Date().toISOString();
      this.status = scan.status;
      this.candidate = scan.candidate;
      this.error = null;
      logDesktopEvent('updater_folder_checked', `Scanned offline update folder: status=${this.status}`, 'INFO', {
        folder: this.configuredFolder,
        candidateVersion: scan.candidate?.version ?? null,
      });
    } catch (err) {
      this.lastCheckedAt = new Date().toISOString();
      this.status = 'error';
      this.candidate = null;
      this.error = err instanceof Error ? err.message : String(err);
      logDesktopEvent('updater_folder_check_failed', this.error, 'WARN', {
        folder: this.configuredFolder,
      });
    }

    return this.getState();
  }

  public async setGithubConfig(opts: {
    repoInput?: string | null;
    token?: string | null;
    clearToken?: boolean;
    autoCheckGithub?: boolean;
    fetchImpl?: typeof fetch;
  }): Promise<UpdaterStateSnapshot> {
    if (typeof opts.repoInput === 'string') {
      const trimmed = opts.repoInput.trim();
      if (!trimmed) {
        this.githubOwner = null;
        this.githubRepo = null;
      } else {
        const parsed = parseGithubRepoInput(trimmed);
        if (!parsed) {
          this.status = 'error';
          this.error = 'Invalid GitHub repository format. Use "owner/repo" or "https://github.com/owner/repo".';
          return this.getState();
        }
        if (this.enforceOfficialRepo && !isTrustedOfficialGithubRepo(parsed.owner, parsed.repo)) {
          this.status = 'error';
          this.error = `Untrusted update repository blocked in packaged builds. Only ${DEFAULT_GITHUB_OWNER}/${DEFAULT_GITHUB_REPO} is permitted.`;
          logDesktopEvent('updater_untrusted_repo_blocked', this.error, 'WARN', {
            requestedOwner: parsed.owner,
            requestedRepo: parsed.repo,
          });
          return this.getState();
        }
        this.githubOwner = parsed.owner;
        this.githubRepo = parsed.repo;
      }
    }
    if (opts.clearToken) {
      this.githubToken = null;
    } else if (typeof opts.token === 'string' && opts.token.trim()) {
      this.githubToken = opts.token.trim();
    }
    if (typeof opts.autoCheckGithub === 'boolean') {
      this.autoCheckGithub = opts.autoCheckGithub;
    }

    this.saveConfig();

    if (this.githubOwner && this.githubRepo) {
      return this.checkGithubUpdates({ fetchImpl: opts.fetchImpl });
    }
    this.error = null;
    if (this.candidate?.source === 'github-release') {
      this.candidate = null;
      this.status = 'idle';
    }
    return this.getState();
  }

  private buildGithubHeaders(
    accept = 'application/vnd.github+json',
    targetUrl?: string,
  ): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: accept,
      'User-Agent': `${this.appName.replace(/\s+/g, '-')}/${this.currentVersion}`,
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (this.githubToken && (!targetUrl || isAllowedGithubAuthUrl(targetUrl))) {
      headers.Authorization = `Bearer ${this.githubToken}`;
    }
    return headers;
  }

  private hasWindowsExeAsset(rel: GithubReleasePayload): boolean {
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    return assets.some(
      (a) =>
        typeof a.name === 'string' &&
        a.name.toLowerCase().endsWith('.exe') &&
        !a.name.toLowerCase().includes('blockmap') &&
        Boolean(a.browser_download_url),
    );
  }

  private async fetchReleaseFromEdge(fetchFn: typeof fetch): Promise<GithubReleasePayload | null> {
    try {
      const edgeRes = await fetchFn(`${EDGE_LATEST_RELEASE_URL}?platform=windows&refresh=true`, {
        headers: { Accept: 'application/json' },
        signal: buildFetchTimeoutSignal(15_000),
      });
      if (!edgeRes.ok) return null;
      const edgeJson = (await edgeRes.json()) as {
        ok?: boolean;
        tagName?: string;
        version?: string;
        releaseNotes?: string | null;
        publishedAt?: string | null;
        releaseUrl?: string | null;
        prerelease?: boolean;
        windows?: {
          fileName?: string;
          downloadUrl?: string;
          sizeBytes?: number;
          latestYmlUrl?: string | null;
        } | null;
      };
      if (!edgeJson?.ok || !(edgeJson.tagName || edgeJson.version)) return null;
      const assets: GithubReleaseAssetPayload[] = [];
      if (edgeJson.windows?.fileName && edgeJson.windows?.downloadUrl) {
        assets.push({
          name: edgeJson.windows.fileName,
          size: Number(edgeJson.windows.sizeBytes) || 0,
          browser_download_url: edgeJson.windows.downloadUrl,
        });
      }
      if (edgeJson.windows?.latestYmlUrl) {
        assets.push({
          name: 'latest.yml',
          size: 0,
          browser_download_url: edgeJson.windows.latestYmlUrl,
        });
      }
      return {
        tag_name: edgeJson.tagName || `v${edgeJson.version}`,
        name: edgeJson.tagName || `v${edgeJson.version}`,
        body: edgeJson.releaseNotes ?? null,
        published_at: edgeJson.publishedAt ?? null,
        html_url: edgeJson.releaseUrl ?? null,
        prerelease: Boolean(edgeJson.prerelease),
        assets,
      };
    } catch {
      return null;
    }
  }

  public async checkGithubUpdates(opts?: {
    fetchImpl?: typeof fetch;
  }): Promise<UpdaterStateSnapshot> {
    if (!this.githubOwner || !this.githubRepo) {
      this.status = 'idle';
      this.error = null;
      return this.getState();
    }
    if (this.status === 'downloading' || this.status === 'installing') {
      return this.getState();
    }
    if (this.checkInFlight) {
      return this.checkInFlight;
    }

    const run = this.performCheckGithubUpdates(opts);
    this.checkInFlight = run;
    try {
      return await run;
    } finally {
      if (this.checkInFlight === run) {
        this.checkInFlight = null;
      }
    }
  }

  private async performCheckGithubUpdates(opts?: {
    fetchImpl?: typeof fetch;
  }): Promise<UpdaterStateSnapshot> {
    if (!this.githubOwner || !this.githubRepo) {
      this.status = 'idle';
      this.error = null;
      return this.getState();
    }

    const fetchFn = opts?.fetchImpl ?? fetch;
    this.status = 'checking';
    this.error = null;

    const owner = encodeURIComponent(this.githubOwner);
    const repo = encodeURIComponent(this.githubRepo);
    const isDefaultUnifiedRepo =
      this.githubOwner === DEFAULT_GITHUB_OWNER &&
      this.githubRepo === DEFAULT_GITHUB_REPO &&
      !this.githubToken;

    try {
      let release: GithubReleasePayload | null = null;

      // 1. For official unified repo, query rate-limit-proof Cloudflare Edge first
      // so Windows Desktop ALWAYS jumps straight to the single highest ready .exe release.
      if (isDefaultUnifiedRepo) {
        release = await this.fetchReleaseFromEdge(fetchFn);
      }

      // 2. GitHub Releases API (direct for custom repos, fallback for official repo)
      if (!release) {
        if (isDefaultUnifiedRepo) {
          const listUrl = `https://api.github.com/repos/${owner}/${repo}/releases?per_page=50`;
          const res = await fetchFn(listUrl, {
            headers: this.buildGithubHeaders('application/vnd.github+json', listUrl),
            signal: buildFetchTimeoutSignal(15_000),
          });
          if (res.ok) {
            const list = (await res.json()) as GithubReleasePayload[];
            const published = Array.isArray(list)
              ? list
                  .filter((r) => r && !r.draft && typeof r.tag_name === 'string')
                  .sort((a, b) => compareSemver(b.tag_name || '', a.tag_name || ''))
              : [];
            release = published.find((r) => this.hasWindowsExeAsset(r)) || published[0] || null;
          } else {
            let msg = `GitHub API returned HTTP ${res.status}`;
            try {
              const errJson = (await res.json()) as { message?: string };
              if (errJson?.message) msg = errJson.message;
            } catch {
              // Ignore non-JSON error body
            }
            throw new Error(msg);
          }
        } else {
          const latestUrl = `https://api.github.com/repos/${owner}/${repo}/releases/latest`;
          let res = await fetchFn(latestUrl, {
            headers: this.buildGithubHeaders('application/vnd.github+json', latestUrl),
            signal: buildFetchTimeoutSignal(15_000),
          });

          if (res.status === 404) {
            // Fallback to /releases list sorted by true numeric semver (so beta.31 beats beta.9)
            const listUrl = `https://api.github.com/repos/${owner}/${repo}/releases?per_page=50`;
            res = await fetchFn(listUrl, {
              headers: this.buildGithubHeaders('application/vnd.github+json', listUrl),
              signal: buildFetchTimeoutSignal(15_000),
            });
            if (res.ok) {
              const list = (await res.json()) as GithubReleasePayload[];
              const published = Array.isArray(list)
                ? list
                    .filter((r) => r && !r.draft && typeof r.tag_name === 'string')
                    .sort((a, b) => compareSemver(b.tag_name || '', a.tag_name || ''))
                : [];
              release = published.find((r) => this.hasWindowsExeAsset(r)) || published[0] || null;
            }
          } else if (res.ok) {
            release = (await res.json()) as GithubReleasePayload;
          } else {
            let msg = `GitHub API returned HTTP ${res.status}`;
            try {
              const errJson = (await res.json()) as { message?: string };
              if (errJson?.message) msg = errJson.message;
            } catch {
              // Ignore non-JSON error body
            }
            throw new Error(msg);
          }
        }
      }

      this.lastCheckedAt = new Date().toISOString();

      if (!release) {
        this.status = 'up-to-date';
        this.candidate = null;
        this.error = null;
        return this.getState();
      }

      const selected = selectGithubReleaseCandidate(release, this.currentVersion);
      if (selected.candidate && selected.candidate.downloadUrl && selected.candidate.version) {
        const versionFolder = selected.candidate.version.replace(/[^0-9A-Za-z._-]/g, '_');
        const safeName = path.basename(selected.candidate.fileName);
        const downloadedDir = path.join(this.userDataPath, 'github-updates', versionFolder);
        const downloadedPath = path.join(downloadedDir, safeName);
        if (fs.existsSync(downloadedPath) && fs.statSync(downloadedPath).isFile()) {
          const stat = fs.statSync(downloadedPath);
          if (
            selected.candidate.fileSizeBytes === 0 ||
            stat.size === selected.candidate.fileSizeBytes
          ) {
            let cacheValid = true;
            const cachedYmlPath = path.join(downloadedDir, 'latest.yml');
            if (fs.existsSync(cachedYmlPath) && fs.statSync(cachedYmlPath).isFile()) {
              try {
                const parsedYml = parseLatestYml(fs.readFileSync(cachedYmlPath, 'utf-8'));
                if (parsedYml.sha512) {
                  const actualSha = await computeFileSha512Base64(downloadedPath);
                  if (actualSha === parsedYml.sha512) {
                    selected.candidate.sha512Expected = parsedYml.sha512;
                    selected.candidate.sha512Verified = true;
                  } else {
                    fs.rmSync(downloadedPath, { force: true });
                    cacheValid = false;
                  }
                }
              } catch {
                // Keep size-validated cache if sibling yml is unreadable
              }
            }
            if (cacheValid) {
              selected.candidate.filePath = downloadedPath;
              selected.candidate.downloaded = true;
              selected.candidate.downloadProgress = 100;
            }
          }
        }
      }

      this.status = selected.status;
      this.candidate = selected.candidate;
      this.error = null;

      logDesktopEvent('updater_github_checked', `Checked GitHub releases: status=${this.status}`, 'INFO', {
        repo: `${this.githubOwner}/${this.githubRepo}`,
        latestVersion: selected.candidate?.version ?? null,
      });
    } catch (err) {
      this.lastCheckedAt = new Date().toISOString();
      this.status = 'error';
      this.error = err instanceof Error ? err.message : String(err);
      logDesktopEvent('updater_github_check_failed', this.error, 'WARN', {
        repo: `${this.githubOwner}/${this.githubRepo}`,
      });
    }

    return this.getState();
  }

  public async downloadGithubUpdate(opts?: {
    fetchImpl?: typeof fetch;
    onProgress?: (snapshot: UpdaterStateSnapshot) => void;
    requireSha512?: boolean;
  }): Promise<UpdaterStateSnapshot> {
    if (this.status === 'installing') {
      return this.getState();
    }
    if (this.downloadInFlight) {
      return this.downloadInFlight;
    }
    const run = this.performDownloadGithubUpdate(opts);
    this.downloadInFlight = run;
    try {
      return await run;
    } finally {
      if (this.downloadInFlight === run) {
        this.downloadInFlight = null;
      }
    }
  }

  private async performDownloadGithubUpdate(opts?: {
    fetchImpl?: typeof fetch;
    onProgress?: (snapshot: UpdaterStateSnapshot) => void;
    requireSha512?: boolean;
  }): Promise<UpdaterStateSnapshot> {
    const target = this.candidate;
    if (!target || target.source !== 'github-release' || !target.downloadUrl) {
      throw new Error('No downloadable Windows installer (.exe) found in this GitHub release.');
    }

    const fetchFn = opts?.fetchImpl ?? fetch;
    const versionFolder = (target.version || 'latest').replace(/[^0-9A-Za-z._-]/g, '_');
    const safeExeName = path.basename(target.fileName);
    if (!safeExeName.toLowerCase().endsWith('.exe')) {
      throw new Error('GitHub release asset must be a Windows .exe installer.');
    }

    const updatesRoot = path.join(this.userDataPath, 'github-updates');
    const targetDir = path.join(updatesRoot, versionFolder);
    // Clean older intermediate downloaded installers so disk stays clean
    try {
      if (fs.existsSync(updatesRoot)) {
        for (const entry of fs.readdirSync(updatesRoot, { withFileTypes: true })) {
          if (entry.isDirectory() && entry.name !== versionFolder) {
            fs.rmSync(path.join(updatesRoot, entry.name), { recursive: true, force: true });
          }
        }
      }
    } catch {
      // Best-effort cleanup
    }
    fs.mkdirSync(targetDir, { recursive: true });
    const destPath = path.join(targetDir, safeExeName);
    const tmpPath = `${destPath}.part`;

    this.status = 'downloading';
    this.error = null;
    this.candidate = { ...target, downloaded: false, downloadProgress: 0 };
    opts?.onProgress?.(this.getState());

    try {
      // Fail-closed SHA-512 manifest verification whenever latest.yml is advertised or SHA-512 is enforced
      const mustVerifySha512 = Boolean(opts?.requireSha512 || this.enforceOfficialRepo || target.latestYmlUrl);
      let expectedSha: string | null = null;
      if (target.latestYmlUrl) {
        const ymlRes = await fetchFn(target.latestYmlUrl, {
          headers: this.buildGithubHeaders('application/octet-stream', target.latestYmlUrl),
          signal: buildFetchTimeoutSignal(15_000),
        });
        if (!ymlRes.ok) {
          throw new Error(
            `SHA-512 manifest (latest.yml) download failed (HTTP ${ymlRes.status}). Aborting unverified update for safety.`,
          );
        }
        const ymlText = await ymlRes.text();
        const parsed = parseLatestYml(ymlText);
        if (!parsed.sha512) {
          throw new Error(
            `SHA-512 checksum missing from latest.yml for ${safeExeName}. Aborting unverified update for safety.`,
          );
        }
        fs.writeFileSync(path.join(targetDir, 'latest.yml'), ymlText, 'utf-8');
        expectedSha = parsed.sha512;
      } else if (mustVerifySha512) {
        throw new Error(
          `Release is missing latest.yml SHA-512 integrity manifest for ${safeExeName}. Aborting unverified update for safety.`,
        );
      }

      const res = await fetchFn(target.downloadUrl, {
        headers: this.buildGithubHeaders('application/octet-stream', target.downloadUrl),
        signal: buildFetchTimeoutSignal(120_000),
      });
      if (!res.ok) {
        throw new Error(`Failed to download installer from GitHub (HTTP ${res.status})`);
      }

      const contentLengthHeader = res.headers?.get?.('content-length');
      const totalBytes = Number(contentLengthHeader) || target.fileSizeBytes || 0;

      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const fileStream = fs.createWriteStream(tmpPath);
        let streamError: Error | null = null;
        fileStream.on('error', (err) => {
          streamError = err;
        });
        let received = 0;
        let lastPct = -1;
        try {
          while (true) {
            if (streamError) throw streamError;
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              if (streamError) throw streamError;
              const okToContinue = fileStream.write(Buffer.from(value));
              if (!okToContinue) {
                await new Promise<void>((resolve, reject) => {
                  const onDrain = () => {
                    fileStream.removeListener('error', onErr);
                    resolve();
                  };
                  const onErr = (err: Error) => {
                    fileStream.removeListener('drain', onDrain);
                    reject(err);
                  };
                  fileStream.once('drain', onDrain);
                  fileStream.once('error', onErr);
                });
              }
              received += value.byteLength;
              if (totalBytes > 0) {
                const pct = Math.min(99, Math.floor((received / totalBytes) * 100));
                if (pct >= lastPct + 5 || pct === 99) {
                  lastPct = pct;
                  this.candidate = { ...this.candidate!, downloadProgress: pct };
                  opts?.onProgress?.(this.getState());
                }
              }
            }
          }
          if (streamError) throw streamError;
          await new Promise<void>((resolve, reject) => {
            fileStream.once('finish', () => resolve());
            fileStream.once('error', reject);
            fileStream.end();
          });
        } catch (err) {
          fileStream.destroy();
          throw err;
        }
      } else {
        const buf = Buffer.from(await res.arrayBuffer());
        fs.writeFileSync(tmpPath, buf);
      }

      fs.renameSync(tmpPath, destPath);
      const stat = fs.statSync(destPath);

      let shaVerified = false;
      if (expectedSha) {
        const actualSha = await computeFileSha512Base64(destPath);
        if (actualSha !== expectedSha) {
          fs.rmSync(destPath, { force: true });
          throw new Error(
            `SHA-512 checksum mismatch for downloaded ${safeExeName}. Download removed for safety.`,
          );
        }
        shaVerified = true;
      }

      this.status = target.isNewerThanCurrent === false ? 'up-to-date' : 'update-available';
      this.candidate = {
        ...target,
        filePath: destPath,
        fileSizeBytes: stat.size,
        sha512Expected: expectedSha,
        sha512Verified: shaVerified,
        downloaded: true,
        downloadProgress: 100,
      };
      this.error = null;
      opts?.onProgress?.(this.getState());

      logDesktopEvent('updater_github_downloaded', `Downloaded GitHub installer ${safeExeName}`, 'INFO', {
        version: target.version,
        shaVerified,
      });
    } catch (err) {
      fs.rmSync(tmpPath, { force: true });
      this.status = 'error';
      this.candidate = { ...target, downloaded: false, downloadProgress: null };
      this.error = err instanceof Error ? err.message : String(err);
      logDesktopEvent('updater_github_download_failed', this.error, 'WARN');
    }

    return this.getState();
  }

  public async selectManualInstaller(filePath: string): Promise<UpdaterStateSnapshot> {
    try {
      const candidate = await inspectManualInstaller(filePath, this.currentVersion);
      this.lastCheckedAt = new Date().toISOString();
      this.status = 'manual-ready';
      this.candidate = candidate;
      this.error = null;
      logDesktopEvent('updater_manual_installer_selected', `Manual installer ready: ${candidate.fileName}`, 'INFO', {
        version: candidate.version,
        sha512Verified: candidate.sha512Verified,
      });
    } catch (err) {
      this.lastCheckedAt = new Date().toISOString();
      this.status = 'error';
      this.candidate = null;
      this.error = err instanceof Error ? err.message : String(err);
      logDesktopEvent('updater_manual_installer_rejected', this.error, 'WARN', {
        filePath,
      });
    }

    return this.getState();
  }

  /**
   * Stops backend & file locks via caller hook, spawns verified installer detached,
   * and triggers clean application shutdown so Windows NSIS can replace app binaries safely.
   */
  public async launchPendingInstallerAndShutdown(hooks: {
    beforeSpawnStopBackend: () => Promise<void>;
    triggerAppExit: () => Promise<void>;
    spawnInstallerFn?: (installerPath: string, args: string[]) => void;
    verifyAuthenticodeFn?: (installerPath: string) => Promise<AuthenticodeCheckResult>;
    requireAuthenticode?: boolean;
  }): Promise<{ started: boolean; fileName: string; version: string | null }> {
    const target = this.candidate;
    if (!target || !target.filePath) {
      throw new Error('No validated update installer is downloaded or selected.');
    }
    if (!fs.existsSync(target.filePath) || !fs.statSync(target.filePath).isFile()) {
      throw new Error(`Installer file no longer exists: ${target.filePath}`);
    }
    if (target.sha512Expected) {
      const recheck = await computeFileSha512Base64(target.filePath);
      if (recheck !== target.sha512Expected) {
        throw new Error('SHA-512 integrity verification failed prior to launching installer.');
      }
    }

    // Windows Authenticode verification before launching installer binary
    if (hooks.verifyAuthenticodeFn) {
      const sigRes = await hooks.verifyAuthenticodeFn(target.filePath);
      if (!sigRes.ok) {
        throw new Error(
          sigRes.error || `Installer Authenticode signature verification failed (${sigRes.status}).`,
        );
      }
    } else if (this.isPackaged && process.platform === 'win32' && !hooks.spawnInstallerFn) {
      const sigRes = await verifyWindowsAuthenticodeSignature(target.filePath);
      if (!sigRes.ok) {
        const isTamperedOrUntrusted = sigRes.status !== 'NotSigned';
        const currentExeSig = isTamperedOrUntrusted
          ? null
          : await verifyWindowsAuthenticodeSignature(process.execPath);
        const mustRequireSigned =
          Boolean(hooks.requireAuthenticode) ||
          isTamperedOrUntrusted ||
          Boolean(currentExeSig?.ok) ||
          !this.currentVersion.includes('-');
        if (mustRequireSigned) {
          throw new Error(
            sigRes.error ||
              `Blocked launching update installer with untrusted Authenticode status (${sigRes.status}).`,
          );
        }
        logDesktopEvent(
          'updater_unsigned_prerelease_warning',
          `Launching unsigned prerelease installer ${target.fileName} from unsigned prerelease build`,
          'WARN',
        );
      }
    }

    this.status = 'installing';
    this.error = null;

    logDesktopEvent('updater_install_starting', `Preparing shutdown to launch installer ${target.fileName}`, 'INFO', {
      filePath: target.filePath,
      version: target.version,
    });

    try {
      await hooks.beforeSpawnStopBackend();

      const installerArgs = process.platform === 'win32' ? ['--updated'] : [];

      if (hooks.spawnInstallerFn) {
        hooks.spawnInstallerFn(target.filePath, installerArgs);
      } else {
        const child = spawn(target.filePath, installerArgs, {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
        child.on('error', (err) => {
          this.status = 'error';
          this.error = `Failed to launch update installer: ${err.message}`;
          logDesktopEvent('updater_install_spawn_failed', this.error, 'ERROR');
        });
        child.unref();
      }
    } catch (err) {
      this.status = 'error';
      this.error = err instanceof Error ? err.message : String(err);
      logDesktopEvent('updater_install_failed', this.error, 'ERROR');
      throw err;
    }

    // Defer app shutdown slightly on caller or execute immediately after IPC returns cleanly
    const exitTimer = setTimeout(() => {
      void hooks.triggerAppExit();
    }, 150);
    exitTimer.unref?.();

    return {
      started: true,
      fileName: target.fileName,
      version: target.version,
    };
  }
}
