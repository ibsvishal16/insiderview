#!/usr/bin/env node
/**
 * Insiderview Unified 3-Platform Release Orchestrator
 * (Web Cloudflare Pages + Cloudflare Worker + Windows Desktop .exe + Android Signed APK)
 *
 * Usage:
 *   node scripts/release-all.mjs --bump beta --dry-run
 *   node scripts/release-all.mjs --bump beta --bump-only
 *   node scripts/release-all.mjs 0.2.0-beta.5 --push
 *   node scripts/release-all.mjs --prepare-secrets
 *
 * Flags:
 *   <semver>            Target version (e.g. 0.2.0-beta.5 or 0.3.0)
 *   --bump <kind>       Auto-increment version: beta | patch | minor | major
 *   --bump-only         Only sync versions across package.json, build.gradle, sw.js
 *   --dry-run           Preview version bump & pipeline steps without modifying files
 *   --skip-tests        Skip Vitest preflight check
 *   --skip-windows      Skip local Windows NSIS .exe build (GitHub Actions builds it on --push)
 *   --skip-android      Skip local Android Release APK build
 *   --skip-cloud        Skip local Cloudflare Worker + Pages deploy
 *   --push              Commit version bump, create git tag v<version>, and push to origin
 *   --prepare-secrets   Print one-time GitHub Actions Secrets checklist (no secrets printed)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const PKG_PATH = path.join(ROOT, 'package.json');
const GRADLE_PATH = path.join(ROOT, 'android', 'app', 'build.gradle');
const SW_PATH = path.join(ROOT, 'public', 'sw.js');
const RELEASE_DIR = path.join(ROOT, 'release');

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export function computeNextVersion(currentVersion, bumpKind) {
  const m = SEMVER_RE.exec(String(currentVersion || '').trim());
  if (!m) {
    throw new Error(`Invalid current semver version: "${currentVersion}"`);
  }
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  const pre = m[4] || '';

  switch (bumpKind) {
    case 'major':
      return `${major + 1}.0.0`;
    case 'minor':
      return `${major}.${minor + 1}.0`;
    case 'patch':
      return pre ? `${major}.${minor}.${patch}` : `${major}.${minor}.${patch + 1}`;
    case 'beta': {
      const betaMatch = /^beta\.(\d+)$/i.exec(pre);
      if (betaMatch) {
        return `${major}.${minor}.${patch}-beta.${Number(betaMatch[1]) + 1}`;
      }
      return `${major}.${minor}.${patch + 1}-beta.1`;
    }
    default:
      throw new Error(`Unsupported --bump kind "${bumpKind}". Use: beta | patch | minor | major`);
  }
}

export function readCurrentVersions(rootDir = ROOT) {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const gradle = fs.readFileSync(path.join(rootDir, 'android', 'app', 'build.gradle'), 'utf8');
  const sw = fs.readFileSync(path.join(rootDir, 'public', 'sw.js'), 'utf8');

  const vcMatch = /versionCode\s+(\d+)/.exec(gradle);
  const vnMatch = /versionName\s+"([^"]+)"/.exec(gradle);
  const swMatch = /insiderview-web-shell-v(\d+)/.exec(sw);

  return {
    packageVersion: String(pkg.version || '').trim(),
    androidVersionCode: vcMatch ? Number(vcMatch[1]) : 1,
    androidVersionName: vnMatch ? vnMatch[1] : String(pkg.version || '').trim(),
    swCacheVersion: swMatch ? Number(swMatch[1]) : 1,
  };
}

export function syncAllPlatformVersions(targetVersion, opts = {}) {
  const rootDir = opts.rootDir || ROOT;
  const dryRun = Boolean(opts.dryRun);
  const normalized = String(targetVersion || '').trim().replace(/^v/i, '');
  if (!SEMVER_RE.test(normalized)) {
    throw new Error(`Invalid target semver "${targetVersion}". Example: 0.2.0-beta.5 or 0.3.0`);
  }

  const current = readCurrentVersions(rootDir);
  const nextVersionCode =
    typeof opts.versionCode === 'number' && opts.versionCode > 0
      ? opts.versionCode
      : current.androidVersionCode + 1;
  const nextSwVersion =
    typeof opts.swVersion === 'number' && opts.swVersion > 0
      ? opts.swVersion
      : current.swCacheVersion + 1;

  if (!dryRun) {
    // 1. package.json (+ package-lock.json root version if present)
    const pkgPath = path.join(rootDir, 'package.json');
    const pkgRaw = fs.readFileSync(pkgPath, 'utf8');
    const pkgUpdated = pkgRaw.replace(
      /("version"\s*:\s*")([^"]+)(")/,
      `$1${normalized}$3`,
    );
    fs.writeFileSync(pkgPath, pkgUpdated, 'utf8');

    const lockPath = path.join(rootDir, 'package-lock.json');
    if (fs.existsSync(lockPath)) {
      const lockRaw = fs.readFileSync(lockPath, 'utf8');
      let count = 0;
      const lockUpdated = lockRaw.replace(/("version"\s*:\s*")([^"]+)(")/g, (m, p1, _p2, p3) => {
        count += 1;
        // Replace only top-level package version and packages[""].version (first 2 occurrences)
        return count <= 2 ? `${p1}${normalized}${p3}` : m;
      });
      fs.writeFileSync(lockPath, lockUpdated, 'utf8');
    }

    // 2. android/app/build.gradle
    const gradlePath = path.join(rootDir, 'android', 'app', 'build.gradle');
    const gradleRaw = fs.readFileSync(gradlePath, 'utf8');
    const gradleUpdated = gradleRaw
      .replace(/versionCode\s+\d+/, `versionCode ${nextVersionCode}`)
      .replace(/versionName\s+"[^"]+"/, `versionName "${normalized}"`);
    fs.writeFileSync(gradlePath, gradleUpdated, 'utf8');

    // 3. public/sw.js
    const swPath = path.join(rootDir, 'public', 'sw.js');
    const swRaw = fs.readFileSync(swPath, 'utf8');
    const swUpdated = swRaw
      .replace(/insiderview-web-shell-v\d+/g, `insiderview-web-shell-v${nextSwVersion}`)
      .replace(/insiderview-web-assets-v\d+/g, `insiderview-web-assets-v${nextSwVersion}`);
    fs.writeFileSync(swPath, swUpdated, 'utf8');
  }

  return {
    previous: current,
    next: {
      packageVersion: normalized,
      androidVersionCode: nextVersionCode,
      androidVersionName: normalized,
      swCacheVersion: nextSwVersion,
    },
    dryRun,
  };
}

function runStep(label, command, args, cwd = ROOT, extraEnv = {}) {
  console.log(`\n=== ${label} ===`);
  console.log(`> ${command} ${args.join(' ')}`);
  const isWin = process.platform === 'win32';
  const res = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    shell: isWin,
    env: { ...process.env, ...extraEnv },
  });
  if (res.status !== 0) {
    throw new Error(`Step failed (${label}) with exit code ${res.status ?? 1}`);
  }
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function printSecretsGuide() {
  const hasKeystore = fs.existsSync(path.join(ROOT, 'android', 'insiderview-release-upload.jks'));
  console.log(`
========================================================================
  Insiderview Unified 3-Platform Auto-Release — GitHub Secrets Setup
========================================================================
Repo: https://github.com/ibsvishal16/insiderview/settings/secrets/actions

Add these secrets ONCE so pushing ANY git tag (e.g. "v0.2.0-beta.5")
updates Web + Cloudflare Worker + Windows Desktop .exe + Android APK
automatically in one pipeline:

1) CLOUDFLARE (Web Pages + Edge Worker auto-deploy):
   - CLOUDFLARE_ACCOUNT_ID = 5b2de38071214bf97fc53ad62ae2ea34
   - CLOUDFLARE_API_TOKEN  = <Cloudflare API Token with Workers Scripts:Edit + Cloudflare Pages:Edit>

2) ANDROID RELEASE SIGNING & FIREBASE FCM (Signed Direct APK + Google Play AAB):
   - ANDROID_KEYSTORE_BASE64        = <base64 of android/insiderview-release-upload.jks>
   - ANDROID_STORE_PASSWORD         = <value from android/keystore.properties>
   - ANDROID_KEY_ALIAS              = insiderview-upload
   - ANDROID_KEY_PASSWORD           = <value from android/keystore.properties>
   - ANDROID_PLAY_SIGNING_CERT_SHA256 = <64-hex SHA-256 of Google Play App Signing key from Play Console -> App Integrity -> App Signing (NOT upload key!)>
   - ANDROID_GOOGLE_SERVICES_BASE64 = <optional base64 of Firebase android/app/google-services.json for killed-app FCM push>
   - (Cloudflare Worker secret)     = npx wrangler secret put FCM_SERVICE_ACCOUNT_JSON  (inside cloudflare/worker/)
${
  hasKeystore
    ? `\n   PowerShell helper to copy ANDROID_KEYSTORE_BASE64 to clipboard:\n   [Convert]::ToBase64String([IO.File]::ReadAllBytes('e:\\Insiderview-Desktop\\android\\insiderview-release-upload.jks')) | Set-Clipboard; Write-Output 'Copied to clipboard!'\n`
    : ''
}
3) OPTIONAL (Windows EV/OV Code Signing & Legacy Release Repo Mirror):
   - WIN_CSC_LINK            = <optional base64 .pfx certificate>
   - WIN_CSC_KEY_PASSWORD    = <optional .pfx password>
   - RELEASES_REPO_TOKEN     = <optional GitHub PAT with contents:write on ibsvishal16/insiderview-releases>

Once added, future 3-platform releases take ONE command:
   npm run release:all -- --bump beta --push
========================================================================
`);
}

function parseCliArgs(argv) {
  const opts = {
    version: null,
    bump: null,
    bumpOnly: false,
    dryRun: false,
    skipTests: false,
    skipWindows: false,
    skipAndroid: false,
    skipCloud: false,
    allowUnsignedWindows: false,
    push: false,
    prepareSecrets: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--bump' && argv[i + 1]) {
      opts.bump = argv[++i];
    } else if (a === '--bump-only') {
      opts.bumpOnly = true;
    } else if (a === '--dry-run') {
      opts.dryRun = true;
    } else if (a === '--skip-tests') {
      opts.skipTests = true;
    } else if (a === '--skip-windows') {
      opts.skipWindows = true;
    } else if (a === '--skip-android') {
      opts.skipAndroid = true;
    } else if (a === '--skip-cloud') {
      opts.skipCloud = true;
    } else if (a === '--allow-unsigned-windows') {
      opts.allowUnsignedWindows = true;
    } else if (a === '--push') {
      opts.push = true;
    } else if (a === '--prepare-secrets') {
      opts.prepareSecrets = true;
    } else if (!a.startsWith('-') && !opts.version) {
      opts.version = a;
    }
  }
  return opts;
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.prepareSecrets) {
    printSecretsGuide();
    return;
  }

  const current = readCurrentVersions(ROOT);
  let targetVersion = opts.version ? opts.version.replace(/^v/i, '') : null;
  if (!targetVersion && opts.bump) {
    targetVersion = computeNextVersion(current.packageVersion, opts.bump);
  }

  let effectiveVersion = current.packageVersion;
  let versionChanged = false;

  if (targetVersion && targetVersion !== current.packageVersion) {
    const report = syncAllPlatformVersions(targetVersion, { dryRun: opts.dryRun });
    effectiveVersion = report.next.packageVersion;
    versionChanged = true;
    console.log(
      `${opts.dryRun ? '[DRY-RUN] ' : ''}Synced all 3 platforms: v${report.previous.packageVersion} -> v${report.next.packageVersion} ` +
        `(Android versionCode ${report.previous.androidVersionCode} -> ${report.next.androidVersionCode}, ` +
        `Web SW v${report.previous.swCacheVersion} -> v${report.next.swCacheVersion})`,
    );
  } else {
    console.log(
      `Using current unified version: v${current.packageVersion} ` +
        `(Android versionCode ${current.androidVersionCode}, Web SW v${current.swCacheVersion})`,
    );
  }

  if (opts.bumpOnly || opts.dryRun) {
    if (opts.dryRun) {
      console.log('\n[DRY-RUN] Pipeline plan:');
      console.log(`  1. Typecheck & Tests (${opts.skipTests ? 'skipped' : 'enabled'})`);
      console.log('  2. Build Web (dist/) + Electron (dist-electron/)');
      console.log(`  3. Build Signed Android APK (${opts.skipAndroid ? 'skipped' : `release/Insiderview-Mobile-${effectiveVersion}.apk`})`);
      console.log(`  4. Build Windows NSIS Installer (${opts.skipWindows ? 'skipped' : `release/Insiderview Desktop Setup ${effectiveVersion}.exe`})`);
      console.log(`  5. Deploy Cloudflare Worker + Pages Web (${opts.skipCloud ? 'skipped' : 'when CLOUDFLARE_API_TOKEN is set'})`);
      console.log(`  6. Git commit + tag v${effectiveVersion} + push (${opts.push ? 'enabled -> triggers GitHub Actions' : 'disabled, pass --push to trigger CI'})`);
    }
    return;
  }

  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';

  // 1. Typecheck & core tests
  runStep('Typecheck (Renderer + Electron)', npmCmd, ['run', 'typecheck']);
  if (!opts.skipTests) {
    runStep('Core Release Preflight Tests', npxCmd, [
      'vitest',
      'run',
      'src/test/OfflineUpdater.test.tsx',
      'src/test/CandleGapContinuity.test.ts',
      'src/test/UnifiedReleaseSystem.test.ts',
    ]);
  }

  // 2. Build Web + Electron
  runStep('Build Web (dist/) + Desktop Electron (dist-electron/)', npmCmd, ['run', 'build']);

  fs.mkdirSync(RELEASE_DIR, { recursive: true });
  const checksumTargets = [];

  // 3. Build Signed Android Release APK (Direct flavor) & Play Store AAB (Play flavor)
  if (!opts.skipAndroid) {
    runStep('Build Signed Android Direct APK', npmCmd, ['run', 'mobile:release']);
    const builtApk = path.join(ROOT, 'android', 'app', 'build', 'outputs', 'apk', 'direct', 'release', 'app-direct-release.apk');
    if (fs.existsSync(builtApk)) {
      const destApk = path.join(RELEASE_DIR, `Insiderview-Mobile-${effectiveVersion}.apk`);
      fs.copyFileSync(builtApk, destApk);
      checksumTargets.push(destApk);
      console.log(`Copied signed APK -> ${destApk}`);
    }
    runStep('Build Signed Google Play App Bundle (.aab)', npmCmd, ['run', 'mobile:aab']);
    const builtAab = path.join(ROOT, 'android', 'app', 'build', 'outputs', 'bundle', 'playRelease', 'app-play-release.aab');
    if (fs.existsSync(builtAab)) {
      const destAab = path.join(RELEASE_DIR, `Insiderview-Mobile-${effectiveVersion}-play.aab`);
      fs.copyFileSync(builtAab, destAab);
      checksumTargets.push(destAab);
      console.log(`Copied signed Play AAB -> ${destAab}`);
    }
  }

  // 4. Build Windows NSIS Installer (enforce Authenticode signing on stable builds or whenever cert is configured)
  if (!opts.skipWindows) {
    const hasWinSigningCert = Boolean(
      (process.env.WIN_CSC_LINK || '').trim() || (process.env.CSC_LINK || '').trim(),
    );
    const requireWinSigning = hasWinSigningCert || (!effectiveVersion.includes('-') && !opts.allowUnsignedWindows);
    if (requireWinSigning) {
      runStep('Verify Windows Code-Signing Configuration', 'node', ['scripts/verify-windows-signing.mjs']);
    } else {
      console.warn(
        '\n[WARN] WIN_CSC_LINK not set — packaging unsigned prerelease Windows installer. Stable releases require Authenticode signing.',
      );
    }
    runStep('Package Windows NSIS Installer (.exe + latest.yml)', npxCmd, [
      'electron-builder',
      '--win',
      '--x64',
      '--publish',
      'never',
    ]);
    if (requireWinSigning && process.platform === 'win32') {
      runStep('Verify Windows Installer & Binary Authenticode Signatures', 'powershell.exe', [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        'scripts/verify-windows-artifact-signatures.ps1',
      ]);
    }
    for (const name of fs.readdirSync(RELEASE_DIR)) {
      if (name.endsWith('.exe') || name === 'latest.yml') {
        checksumTargets.push(path.join(RELEASE_DIR, name));
      }
    }
  }

  // 5. Generate SHA256SUMS.txt
  if (checksumTargets.length > 0) {
    const uniqueFiles = Array.from(new Set(checksumTargets)).filter((f) => fs.existsSync(f));
    const lines = uniqueFiles.map((f) => `${sha256File(f)}  ${path.basename(f)}`);
    const sumPath = path.join(RELEASE_DIR, 'SHA256SUMS.txt');
    fs.writeFileSync(sumPath, `${lines.join('\n')}\n`, 'utf8');
    console.log(`\nGenerated checksums -> ${sumPath}`);
  }

  // 6. Optional local Cloudflare Worker + Pages deploy
  if (!opts.skipCloud && process.env.CLOUDFLARE_API_TOKEN) {
    runStep(
      'Deploy Cloudflare Worker (insiderview-cloud-sync)',
      npxCmd,
      ['wrangler', 'deploy', '--keep-vars'],
      path.join(ROOT, 'cloudflare', 'worker'),
    );
    runStep('Deploy Web to Cloudflare Pages (insiderview-web)', npxCmd, [
      'wrangler',
      'pages',
      'deploy',
      'dist',
      '--project-name=insiderview-web',
      '--branch=main',
    ]);
  } else if (!opts.skipCloud) {
    console.log(
      '\n[INFO] CLOUDFLARE_API_TOKEN not set locally — skipping direct Cloudflare deploy (GitHub Actions deploys automatically on --push).',
    );
  }

  // 7. Optional Git commit + tag + push to trigger unified GitHub Actions release
  if (opts.push) {
    const tagName = `v${effectiveVersion}`;
    if (versionChanged) {
      runStep('Stage synced version files', 'git', [
        'add',
        'package.json',
        'package-lock.json',
        'android/app/build.gradle',
        'public/sw.js',
      ]);
      runStep('Commit unified version bump', 'git', [
        'commit',
        '-m',
        `chore(release): bump all 3 platforms to ${tagName}`,
      ]);
    }
    runStep(`Create git tag ${tagName}`, 'git', ['tag', '-a', tagName, '-m', `Insiderview Unified Release ${tagName}`]);
    runStep('Push branch and release tag to GitHub', 'git', ['push', 'origin', 'HEAD', '--follow-tags']);
    console.log(`\nUnified release ${tagName} pushed! Watch progress at: https://github.com/ibsvishal16/insiderview/actions`);
  }
}

const invokedPath = process.argv[1];
if (invokedPath && path.resolve(invokedPath).toLowerCase() === __filename.toLowerCase()) {
  try {
    main();
  } catch (err) {
    console.error(`\n[RELEASE ERROR] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
