import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { shell, type BrowserWindow } from 'electron';
import { logDesktopEvent } from './logger';
import { getPinnedWorkerOrigins } from './security';

const CHROMIUM_BROWSER_EXES = new Set([
  'msedge.exe',
  'chrome.exe',
  'brave.exe',
  'vivaldi.exe',
  'opera.exe',
  'chromium.exe',
]);

const OAUTH_WINDOW_TTL_MS = 10 * 60 * 1000;
const OAUTH_SUCCESS_EXACT_TITLE = 'Signed in to Insiderview — Insiderview';

export interface ResolvedChromiumBrowser {
  exePath: string;
  processName: string;
}

interface TrackedOAuthBrowserSession {
  processName: string;
  openedAtMs: number;
  hwnd: string | null;
  pendingCapture: Promise<string | null> | null;
  launchChild?: ChildProcess | null;
}

let activeOAuthBrowserSession: TrackedOAuthBrowserSession | null = null;

/**
 * Validates that a URL is an allowed HTTPS OAuth endpoint (Google Accounts or pinned Insiderview Worker).
 */
export function isAllowedOAuthUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return null;
    }
    const isGoogleAuth = parsed.hostname === 'accounts.google.com';
    const isPinnedWorker = getPinnedWorkerOrigins().includes(parsed.origin);
    if (isGoogleAuth || isPinnedWorker) {
      return parsed;
    }
  } catch {
    // Reject malformed URLs
  }
  return null;
}

/**
 * Determines whether the URL should open in a dedicated single-page Chromium `--app` popup
 * so it can auto-close cleanly after OAuth completes without affecting the user's normal tabs.
 */
export function shouldUseDedicatedAppPopup(parsed: URL): boolean {
  if (parsed.hostname === 'accounts.google.com') return true;
  if (
    getPinnedWorkerOrigins().includes(parsed.origin) &&
    parsed.pathname.startsWith('/api/auth/google')
  ) {
    return true;
  }
  return false;
}

/**
 * Extracts a supported Chromium browser executable path from a Windows registry shell open command.
 */
export function parseBrowserExeFromRegistryCommand(
  rawCommand: string,
): ResolvedChromiumBrowser | null {
  const text = String(rawCommand || '').trim();
  if (!text) return null;

  let candidate = '';
  const quoted = /^"([^"]+\.exe)"/i.exec(text);
  if (quoted?.[1]) {
    candidate = quoted[1].trim();
  } else {
    const unquoted = /^([^\s"]+\.exe)(?:\s|$)/i.exec(text);
    if (unquoted?.[1]) {
      candidate = unquoted[1].trim();
    }
  }

  if (!candidate) return null;
  // Always parse with Win32 basename rules because Windows registry commands use '\' separators
  const base = path.win32.basename(candidate).toLowerCase();
  if (!CHROMIUM_BROWSER_EXES.has(base)) return null;

  return {
    exePath: candidate,
    processName: base.replace(/\.exe$/i, ''),
  };
}

/**
 * Checks whether a window title is safe to close as our OAuth completion popup.
 * Strips invisible zero-width characters that Edge/Windows can insert in window titles.
 */
export function normalizeWin32WindowTitle(rawTitle: string): string {
  return String(rawTitle || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();
}

export function isSafeTrackedPopupTitleForClose(rawTitle: string): boolean {
  const clean = normalizeWin32WindowTitle(rawTitle);
  if (!clean) return true;
  if (/\bmore pages?\b/i.test(clean)) return false;
  return true;
}

export function isExactOAuthSuccessPopupTitle(rawTitle: string): boolean {
  const clean = normalizeWin32WindowTitle(rawTitle);
  return clean === OAUTH_SUCCESS_EXACT_TITLE;
}

function queryRegistryValue(keyPath: string, valueName?: string): Promise<string | null> {
  return new Promise((resolve) => {
    const args = valueName ? ['query', keyPath, '/v', valueName] : ['query', keyPath, '/ve'];
    execFile(
      'reg.exe',
      args,
      { windowsHide: true, timeout: 2500 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(null);
          return;
        }
        const lines = stdout.split(/\r?\n/);
        for (const line of lines) {
          const match = /\bREG_(?:SZ|EXPAND_SZ)\s+(.+)$/i.exec(line);
          if (match?.[1]) {
            resolve(match[1].trim());
            return;
          }
        }
        resolve(null);
      },
    );
  });
}

async function resolveDefaultChromiumBrowserWindows(): Promise<ResolvedChromiumBrowser | null> {
  if (process.platform !== 'win32') return null;
  const progId = await queryRegistryValue(
    'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice',
    'ProgId',
  );
  if (!progId || !/^[A-Za-z0-9._-]+$/.test(progId)) return null;

  const command = await queryRegistryValue(`HKCR\\${progId}\\shell\\open\\command`);
  if (!command) return null;

  const parsed = parseBrowserExeFromRegistryCommand(command);
  if (!parsed) return null;

  try {
    if (!fs.existsSync(parsed.exePath)) return null;
  } catch {
    return null;
  }
  return parsed;
}

const WIN32_CSHARP_HELPER = `
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class InsiderviewOAuthWin32 {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool IsWindow(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowTextLength(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

  public const uint WM_CLOSE = 0x0010;

  public static string GetClass(IntPtr hWnd) {
    StringBuilder sb = new StringBuilder(128);
    int len = GetClassName(hWnd, sb, sb.Capacity);
    return len > 0 ? sb.ToString() : "";
  }

  public static string GetTitle(IntPtr hWnd) {
    int len = GetWindowTextLength(hWnd);
    if (len <= 0) return "";
    StringBuilder sb = new StringBuilder(len + 2);
    GetWindowText(hWnd, sb, sb.Capacity);
    return sb.ToString();
  }

  public static string GetProcName(IntPtr hWnd) {
    try {
      uint pid = 0;
      GetWindowThreadProcessId(hWnd, out pid);
      if (pid == 0) return "";
      using (Process p = Process.GetProcessById((int)pid)) {
        return p.ProcessName ?? "";
      }
    } catch {
      return "";
    }
  }

  public static List<long> ListBrowserWindows(string procName) {
    List<long> list = new List<long>();
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      if (GetClass(hWnd) != "Chrome_WidgetWin_1") return true;
      if (!string.Equals(GetProcName(hWnd), procName, StringComparison.OrdinalIgnoreCase)) return true;
      list.Add(hWnd.ToInt64());
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
`;

const PS_LAUNCH_AND_TRACK_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
${WIN32_CSHARP_HELPER}
'@ -Language CSharp

$exe = $env:IV_OAUTH_EXE
$url = $env:IV_OAUTH_URL
$proc = $env:IV_OAUTH_PROC
if ([string]::IsNullOrWhiteSpace($exe) -or [string]::IsNullOrWhiteSpace($url) -or [string]::IsNullOrWhiteSpace($proc)) {
  exit 2
}

$before = New-Object 'System.Collections.Generic.HashSet[long]'
foreach ($h in [InsiderviewOAuthWin32]::ListBrowserWindows($proc)) {
  [void]$before.Add($h)
}

$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $exe
$psi.Arguments = ('--app="' + $url + '" --window-size=520,680 --new-window')
$psi.UseShellExecute = $false
[void][System.Diagnostics.Process]::Start($psi)
[Console]::Out.WriteLine('LAUNCHED')
[Console]::Out.Flush()

$fallbackHwnd = 0L
for ($i = 0; $i -lt 45; $i++) {
  Start-Sleep -Milliseconds 100
  $current = [InsiderviewOAuthWin32]::ListBrowserWindows($proc)
  $newList = New-Object 'System.Collections.Generic.List[long]'
  foreach ($h in $current) {
    if (-not $before.Contains($h)) {
      [void]$newList.Add($h)
    }
  }
  foreach ($h in $newList) {
    $title = ([InsiderviewOAuthWin32]::GetTitle([IntPtr]$h) -replace '[\\u200B-\\u200D\\uFEFF]', '').Trim()
    if ($title -match '(?i)more pages?') { continue }
    if ($title -match '(?i)(google|sign in|insiderview|accounts\\.google|workers\\.dev|oauth)') {
      [Console]::Out.WriteLine('HWND:' + $h)
      [Console]::Out.Flush()
      exit 0
    }
    if ($newList.Count -eq 1 -and $fallbackHwnd -eq 0L) {
      $fallbackHwnd = $h
    }
  }
  if ($i -ge 22 -and $fallbackHwnd -ne 0L -and $newList.Count -eq 1) {
    [Console]::Out.WriteLine('HWND:' + $fallbackHwnd)
    [Console]::Out.Flush()
    exit 0
  }
}
`;

const PS_CLOSE_POPUP_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
${WIN32_CSHARP_HELPER}
'@ -Language CSharp

$proc = $env:IV_OAUTH_PROC
$hwndRaw = $env:IV_OAUTH_HWND
$exactTitle = $env:IV_OAUTH_EXACT_TITLE

$hwndVal = 0L
[void]([long]::TryParse($hwndRaw, [ref]$hwndVal))

for ($attempt = 0; $attempt -lt 10; $attempt++) {
  $didPostClose = $false

  if ($hwndVal -gt 0L) {
    $ptr = [IntPtr]$hwndVal
    if ([InsiderviewOAuthWin32]::IsWindow($ptr) -and [InsiderviewOAuthWin32]::GetClass($ptr) -eq 'Chrome_WidgetWin_1') {
      $owner = [InsiderviewOAuthWin32]::GetProcName($ptr)
      $title = ([InsiderviewOAuthWin32]::GetTitle($ptr) -replace '[\\u200B-\\u200D\\uFEFF]', '').Trim()
      if (($owner -ieq $proc) -and ($title -notmatch '(?i)more pages?')) {
        [void][InsiderviewOAuthWin32]::PostMessage($ptr, [InsiderviewOAuthWin32]::WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)
        $didPostClose = $true
      }
    }
  }

  if (-not [string]::IsNullOrWhiteSpace($proc) -and -not [string]::IsNullOrWhiteSpace($exactTitle)) {
    foreach ($h in [InsiderviewOAuthWin32]::ListBrowserWindows($proc)) {
      $ptr = [IntPtr]$h
      $title = ([InsiderviewOAuthWin32]::GetTitle($ptr) -replace '[\\u200B-\\u200D\\uFEFF]', '').Trim()
      if ($title -eq $exactTitle) {
        [void][InsiderviewOAuthWin32]::PostMessage($ptr, [InsiderviewOAuthWin32]::WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)
        $didPostClose = $true
      }
    }
  }

  Start-Sleep -Milliseconds 350

  # Verify whether the tracked or exact-title popup is already gone before retrying
  $stillOpen = $false
  if (-not [string]::IsNullOrWhiteSpace($proc) -and -not [string]::IsNullOrWhiteSpace($exactTitle)) {
    foreach ($h in [InsiderviewOAuthWin32]::ListBrowserWindows($proc)) {
      $title = ([InsiderviewOAuthWin32]::GetTitle([IntPtr]$h) -replace '[\\u200B-\\u200D\\uFEFF]', '').Trim()
      if ($title -eq $exactTitle) {
        $stillOpen = $true
        break
      }
    }
  }
  if ($didPostClose -and -not $stillOpen) {
    break
  }
}
`;

function launchDedicatedChromiumAppPopup(
  browser: ResolvedChromiumBrowser,
  authUrl: string,
): Promise<boolean> {
  return new Promise((resolveLaunch) => {
    let launchResolved = false;
    let captureResolved = false;
    let resolveCapture: (hwnd: string | null) => void = () => {};

    const pendingCapture = new Promise<string | null>((res) => {
      resolveCapture = (hwnd: string | null) => {
        if (captureResolved) return;
        captureResolved = true;
        res(hwnd);
      };
    });

    // Terminate any lingering PowerShell helper from a previous OAuth launch attempt
    if (activeOAuthBrowserSession?.launchChild) {
      try {
        activeOAuthBrowserSession.launchChild.kill();
      } catch {
        // ignore
      }
      activeOAuthBrowserSession.launchChild = null;
    }

    const session: TrackedOAuthBrowserSession = {
      processName: browser.processName,
      openedAtMs: Date.now(),
      hwnd: null,
      pendingCapture,
      launchChild: null,
    };
    activeOAuthBrowserSession = session;

    const finishLaunch = (ok: boolean) => {
      if (launchResolved) return;
      launchResolved = true;
      resolveLaunch(ok);
    };

    try {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', PS_LAUNCH_AND_TRACK_SCRIPT],
        {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore'],
          env: {
            ...process.env,
            IV_OAUTH_EXE: browser.exePath,
            IV_OAUTH_URL: authUrl,
            IV_OAUTH_PROC: browser.processName,
          },
        },
      );
      session.launchChild = child;

      let stdoutBuf = '';
      const launchTimer = setTimeout(() => {
        // Fallback so UI never stalls waiting on PowerShell startup + C# compilation;
        // terminate PowerShell immediately so it cannot spawn a duplicate popup after fallback runs.
        if (!launchResolved) {
          try {
            child.kill();
          } catch {
            // ignore
          }
          if (session.launchChild === child) session.launchChild = null;
          resolveCapture(null);
          finishLaunch(false);
        }
      }, 7500);
      launchTimer.unref?.();

      const hardKillTimer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        if (session.launchChild === child) session.launchChild = null;
        resolveCapture(null);
      }, 13000);
      hardKillTimer.unref?.();

      child.stdout?.on('data', (chunk: Buffer | string) => {
        stdoutBuf += chunk.toString();
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (line === 'LAUNCHED') {
            clearTimeout(launchTimer);
            finishLaunch(true);
          } else if (line.startsWith('HWND:')) {
            const hwnd = line.slice('HWND:'.length).trim();
            if (/^\d+$/.test(hwnd) && hwnd !== '0') {
              session.hwnd = hwnd;
              resolveCapture(hwnd);
            }
          }
        }
      });

      child.on('error', () => {
        clearTimeout(launchTimer);
        clearTimeout(hardKillTimer);
        if (session.launchChild === child) session.launchChild = null;
        finishLaunch(false);
        resolveCapture(null);
      });

      child.on('close', () => {
        clearTimeout(launchTimer);
        clearTimeout(hardKillTimer);
        if (session.launchChild === child) session.launchChild = null;
        if (stdoutBuf.trim().startsWith('HWND:')) {
          const hwnd = stdoutBuf.trim().slice('HWND:'.length).trim();
          if (/^\d+$/.test(hwnd) && hwnd !== '0') {
            session.hwnd = hwnd;
            resolveCapture(hwnd);
          }
        }
        resolveCapture(session.hwnd);
        if (!launchResolved) {
          finishLaunch(false);
        }
      });
    } catch {
      resolveCapture(null);
      finishLaunch(false);
    }
  });
}

/**
 * Opens an allowlisted OAuth URL. On Windows, launches Google OAuth in a dedicated
 * single-page `--app` window of the user's default Chromium browser (Edge/Chrome/Brave/etc.)
 * so it shares the user's Google session and can auto-close cleanly once sign-in succeeds.
 */
export async function openOAuthBrowserWindow(rawUrl: string): Promise<boolean> {
  const parsed = isAllowedOAuthUrl(rawUrl);
  if (!parsed) return false;

  const targetUrl = parsed.toString();
  if (process.platform === 'win32' && shouldUseDedicatedAppPopup(parsed)) {
    try {
      const browser = await resolveDefaultChromiumBrowserWindows();
      if (browser) {
        const launched = await launchDedicatedChromiumAppPopup(browser, targetUrl);
        if (launched) {
          logDesktopEvent(
            'oauth_browser_popup_opened',
            `Opened dedicated OAuth popup via ${browser.processName}`,
            'INFO',
          );
          return true;
        }
      }
    } catch (err) {
      logDesktopEvent(
        'oauth_browser_popup_fallback',
        `Falling back to default external browser: ${String(err)}`,
        'WARN',
      );
    }
  }

  activeOAuthBrowserSession = null;
  if (typeof shell?.openExternal === 'function') {
    await shell.openExternal(targetUrl);
    return true;
  }
  return false;
}

/**
 * Cleanly closes our tracked single-page OAuth popup window after Google Sign-In succeeds.
 * Never touches normal multi-tab browser windows.
 */
export async function closeTrackedOAuthBrowserWindow(): Promise<void> {
  if (process.platform !== 'win32') {
    activeOAuthBrowserSession = null;
    return;
  }

  const session = activeOAuthBrowserSession;
  activeOAuthBrowserSession = null;
  if (!session) return;
  if (Date.now() - session.openedAtMs > OAUTH_WINDOW_TTL_MS) return;

  // Brief pause so the user sees the green checkmark confirmation before auto-closing
  await new Promise<void>((r) => setTimeout(r, 350));

  let hwnd = session.hwnd;
  if (!hwnd && session.pendingCapture) {
    hwnd = await Promise.race<string | null>([
      session.pendingCapture,
      new Promise<null>((r) => setTimeout(() => r(null), 1500)),
    ]);
  }

  await new Promise<void>((resolve) => {
    try {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', PS_CLOSE_POPUP_SCRIPT],
        {
          windowsHide: true,
          stdio: 'ignore',
          env: {
            ...process.env,
            IV_OAUTH_PROC: session.processName,
            IV_OAUTH_HWND: hwnd || '0',
            IV_OAUTH_EXACT_TITLE: OAUTH_SUCCESS_EXACT_TITLE,
          },
        },
      );
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        resolve();
      }, 9500);
      timer.unref?.();
      child.on('error', () => {
        clearTimeout(timer);
        resolve();
      });
      child.on('close', () => {
        clearTimeout(timer);
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

/**
 * Reliably brings the Electron main window back to the foreground after external browser OAuth.
 */
export function focusDesktopWindow(win: BrowserWindow | null | undefined): void {
  if (!win) return;
  try {
    if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return;
    if (typeof win.isMinimized === 'function' && win.isMinimized()) {
      win.restore?.();
    }
    win.show?.();
    const wasAlwaysOnTop =
      typeof win.isAlwaysOnTop === 'function' ? Boolean(win.isAlwaysOnTop()) : false;
    if (!wasAlwaysOnTop && typeof win.setAlwaysOnTop === 'function') {
      win.setAlwaysOnTop(true);
    }
    win.focus?.();
    if (!wasAlwaysOnTop && typeof win.setAlwaysOnTop === 'function') {
      const resetTopTimer = setTimeout(() => {
        try {
          if (typeof win.isDestroyed !== 'function' || !win.isDestroyed()) {
            win.setAlwaysOnTop(false);
          }
        } catch {
          // ignore
        }
      }, 150);
      resetTopTimer.unref?.();
    }
  } catch {
    // Non-fatal in headless / test environments
  }
}
