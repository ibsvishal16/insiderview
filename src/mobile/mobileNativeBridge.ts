/**
 * Native Capacitor + Mobile PWA Hardware Bridge for Insiderview Mobile.
 *
 * Gracefully uses native Android/iOS Capacitor plugins when running inside the
 * packaged APK (`window.Capacitor?.isNativePlatform?.()`), and cleanly falls
 * back to standard Web APIs (Vibration, Screen Orientation, Fullscreen, theme-color)
 * when running in Mobile Chrome / Safari / PWA.
 */

import { APP_VERSION } from '../utils/appVersion';

export type HapticStyle = 'light' | 'medium' | 'heavy' | 'success';

interface CapacitorWindow extends Window {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
    Plugins?: {
      Haptics?: {
        impact?: (opts: { style: 'LIGHT' | 'MEDIUM' | 'HEAVY' }) => Promise<void>;
        notification?: (opts: { type: 'SUCCESS' | 'WARNING' | 'ERROR' }) => Promise<void>;
      };
      StatusBar?: {
        setBackgroundColor?: (opts: { color: string }) => Promise<void>;
        setStyle?: (opts: { style: 'DARK' | 'LIGHT' }) => Promise<void>;
        hide?: () => Promise<void>;
        show?: () => Promise<void>;
      };
      SystemBars?: {
        setStyle?: (opts: { style: 'DARK' | 'LIGHT' | 'DEFAULT' }) => Promise<void>;
        hide?: (opts?: { bar?: string }) => Promise<void>;
        show?: (opts?: { bar?: string }) => Promise<void>;
      };
      InsiderviewNative?: {
        openExternalBrowser?: (opts: { url: string }) => Promise<{ ok: boolean }>;
        setOrientation?: (opts: { orientation: 'landscape' | 'portrait' | 'unspecified' }) => Promise<{ ok: boolean }>;
        requestNotificationPermission?: () => Promise<{ granted: boolean; status: string }>;
        showAlertNotification?: (opts: {
          title: string;
          body: string;
          symbol?: string;
          notificationId?: number;
        }) => Promise<{ ok: boolean; id?: number; reason?: string }>;
        canInstallUpdates?: () => Promise<{ allowed: boolean }>;
        openInstallPermissionSettings?: () => Promise<{ ok: boolean }>;
        downloadAndInstallUpdate?: (opts: {
          url: string;
          version?: string;
        }) => Promise<{
          ok: boolean;
          stage: 'downloading' | 'verifying' | 'permission_required' | 'installing' | 'error';
          downloadedBytes?: number;
          error?: string;
        }>;
        installCachedUpdate?: (opts: {
          version?: string;
        }) => Promise<{
          ok: boolean;
          stage: 'not_cached' | 'permission_required' | 'installing' | 'error';
          error?: string;
        }>;
        addListener?: (
          eventName: 'updateDownloadProgress',
          listenerFunc: (data: MobileApkUpdateProgress) => void,
        ) => Promise<{ remove: () => Promise<void> }> | { remove: () => void };
        getRuntimeDiagnostics?: () => Promise<{
          versionName: string;
          versionCode: number;
          sdkInt: number;
          manufacturer: string;
          model: string;
          isDebuggable: boolean;
          notificationsEnabled: boolean;
          hasFirebaseConfig: boolean;
          canInstallUpdates?: boolean;
          distributionChannel?: string;
          allowSelfUpdate?: boolean;
          displayRefreshRateHz?: number;
          maxSupportedRefreshRateHz?: number;
        }>;
      };
      PushNotifications?: {
        requestPermissions?: () => Promise<{ receive?: string }>;
        register?: () => Promise<void>;
        addListener?: (
          eventName:
            | 'registration'
            | 'registrationError'
            | 'pushNotificationReceived'
            | 'pushNotificationActionPerformed',
          listenerFunc: (data: {
            value?: string;
            error?: string;
            title?: string;
            body?: string;
            data?: Record<string, string>;
            notification?: { title?: string; body?: string; data?: Record<string, string> };
          }) => void,
        ) => Promise<{ remove: () => Promise<void> }> | { remove: () => void };
      };
      App?: {
        minimizeApp?: () => Promise<void>;
        exitApp?: () => Promise<void>;
        addListener?: (
          eventName: 'backButton' | 'appStateChange' | 'appUrlOpen',
          listenerFunc: (data: { canGoBack?: boolean; isActive?: boolean; url?: string }) => void,
        ) => Promise<{ remove: () => Promise<void> }> | { remove: () => void };
      };
    };
  };
}

function getCap(): CapacitorWindow['Capacitor'] | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as CapacitorWindow).Capacitor;
}

export function isNativeCapacitorApp(): boolean {
  try {
    return Boolean(getCap()?.isNativePlatform?.());
  } catch {
    return false;
  }
}

export function getMobileRuntimeLabel(): 'Android Native App' | 'iOS Native App' | 'Installed PWA' | 'Mobile Web' {
  const cap = getCap();
  try {
    if (cap?.isNativePlatform?.()) {
      const plat = cap.getPlatform?.();
      if (plat === 'ios') return 'iOS Native App';
      return 'Android Native App';
    }
    if (
      typeof window !== 'undefined' &&
      (window.matchMedia?.('(display-mode: standalone)').matches ||
        (navigator as unknown as { standalone?: boolean }).standalone === true)
    ) {
      return 'Installed PWA';
    }
  } catch {
    // ignore
  }
  return 'Mobile Web';
}

export function triggerMobileHaptic(style: HapticStyle = 'light', enabled = true): void {
  if (!enabled || typeof window === 'undefined') return;
  try {
    const haptics = getCap()?.Plugins?.Haptics;
    if (haptics) {
      if (style === 'success' && haptics.notification) {
        void haptics.notification({ type: 'SUCCESS' }).catch(() => {});
        return;
      }
      if (haptics.impact) {
        const capStyle = style === 'heavy' ? 'HEAVY' : style === 'medium' ? 'MEDIUM' : 'LIGHT';
        void haptics.impact({ style: capStyle }).catch(() => {});
        return;
      }
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      const ms = style === 'heavy' ? 28 : style === 'success' ? [12, 35, 18] : style === 'medium' ? 16 : 8;
      navigator.vibrate(ms);
    }
  } catch {
    // Non-fatal
  }
}

export function syncMobileStatusBarTheme(theme: 'dark' | 'light' | 'midnight'): void {
  if (typeof document === 'undefined') return;
  const bgColor = theme === 'light' ? '#FFFFFF' : theme === 'midnight' ? '#05070B' : '#0B0F19';
  try {
    let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'theme-color';
      document.head.appendChild(meta);
    }
    meta.content = bgColor;
  } catch {
    // ignore
  }

  try {
    const sysBars = getCap()?.Plugins?.SystemBars;
    if (sysBars?.setStyle) {
      void sysBars.setStyle({ style: theme === 'light' ? 'LIGHT' : 'DARK' }).catch(() => {});
    }
    const sb = getCap()?.Plugins?.StatusBar;
    if (sb) {
      void sb.setBackgroundColor?.({ color: bgColor }).catch(() => {});
      // In Capacitor StatusBar: style 'DARK' renders light/white icons on dark background
      void sb.setStyle?.({ style: theme === 'light' ? 'LIGHT' : 'DARK' }).catch(() => {});
    }
  } catch {
    // ignore
  }
}

export interface MobileApkUpdateProgress {
  stage: 'idle' | 'downloading' | 'verifying' | 'permission_required' | 'installing' | 'error';
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  error?: string;
}

export function supportsNativeInAppApkUpdate(): boolean {
  try {
    return typeof getCap()?.Plugins?.InsiderviewNative?.downloadAndInstallUpdate === 'function';
  } catch {
    return false;
  }
}

export function registerNativeUpdateProgressListener(
  onProgress: (progress: MobileApkUpdateProgress) => void,
): () => void {
  const nativePlugin = getCap()?.Plugins?.InsiderviewNative;
  if (!nativePlugin?.addListener) {
    return () => {};
  }
  let handleRef: { remove: () => void | Promise<void> } | null = null;
  let disposed = false;
  try {
    const maybePromise = nativePlugin.addListener('updateDownloadProgress', (data) => {
      if (disposed || !data) return;
      onProgress({
        stage: data.stage || 'downloading',
        progress: Number(data.progress) || 0,
        downloadedBytes: Number(data.downloadedBytes) || 0,
        totalBytes: Number(data.totalBytes) || 0,
        error: data.error,
      });
    });
    if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
      void (maybePromise as Promise<{ remove: () => Promise<void> }>)
        .then((h) => {
          if (disposed) {
            void Promise.resolve(h.remove()).catch(() => {});
          } else {
            handleRef = h;
          }
        })
        .catch(() => {});
    } else if (maybePromise && typeof (maybePromise as { remove?: unknown }).remove === 'function') {
      handleRef = maybePromise as { remove: () => void };
    }
  } catch {
    // ignore
  }
  return () => {
    disposed = true;
    try {
      void handleRef?.remove?.();
    } catch {
      // ignore
    }
  };
}

export async function downloadAndInstallNativeApk(
  url: string,
  version?: string,
): Promise<{
  ok: boolean;
  stage: 'downloading' | 'verifying' | 'permission_required' | 'installing' | 'error' | 'unsupported';
  downloadedBytes?: number;
  error?: string;
}> {
  const nativePlugin = getCap()?.Plugins?.InsiderviewNative;
  if (!nativePlugin?.downloadAndInstallUpdate) {
    return { ok: false, stage: 'unsupported', error: 'Native in-app updater unavailable.' };
  }
  try {
    return await nativePlugin.downloadAndInstallUpdate({ url, version });
  } catch (err) {
    return {
      ok: false,
      stage: 'error',
      error: err instanceof Error ? err.message : 'Unable to start in-app APK update.',
    };
  }
}

export async function installCachedNativeApk(version?: string): Promise<{
  ok: boolean;
  stage: 'not_cached' | 'permission_required' | 'installing' | 'error' | 'unsupported';
  error?: string;
}> {
  const nativePlugin = getCap()?.Plugins?.InsiderviewNative;
  if (!nativePlugin?.installCachedUpdate) {
    return { ok: false, stage: 'unsupported' };
  }
  try {
    return await nativePlugin.installCachedUpdate({ version });
  } catch (err) {
    return {
      ok: false,
      stage: 'error',
      error: err instanceof Error ? err.message : 'Unable to install cached update.',
    };
  }
}

export async function openNativeInstallPermissionSettings(): Promise<boolean> {
  const nativePlugin = getCap()?.Plugins?.InsiderviewNative;
  if (!nativePlugin?.openInstallPermissionSettings) {
    return false;
  }
  try {
    const res = await nativePlugin.openInstallPermissionSettings();
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function openNativeExternalBrowser(url: string): Promise<boolean> {
  if (typeof window === 'undefined' || !url) return false;
  try {
    const nativePlugin = getCap()?.Plugins?.InsiderviewNative;
    if (nativePlugin?.openExternalBrowser) {
      await nativePlugin.openExternalBrowser({ url });
      return true;
    }
  } catch {
    // fall through to window.open
  }
  try {
    const popup = window.open(url, '_blank', 'noopener,noreferrer');
    return Boolean(popup);
  } catch {
    return false;
  }
}

export async function setMobileLandscapeFullscreen(enterFullscreen: boolean): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  try {
    const nativePlugin = getCap()?.Plugins?.InsiderviewNative;
    if (nativePlugin?.setOrientation) {
      await nativePlugin
        .setOrientation({ orientation: enterFullscreen ? 'landscape' : 'unspecified' })
        .catch(() => {});
    }
  } catch {
    // ignore
  }

  try {
    const sysBars = getCap()?.Plugins?.SystemBars;
    if (sysBars) {
      if (enterFullscreen) {
        await sysBars.hide?.({}).catch(() => {});
      } else {
        await sysBars.show?.({}).catch(() => {});
      }
    }
    const sb = getCap()?.Plugins?.StatusBar;
    if (sb) {
      if (enterFullscreen) {
        await sb.hide?.().catch(() => {});
      } else {
        await sb.show?.().catch(() => {});
      }
    }
  } catch {
    // ignore
  }

  try {
    const docEl = document.documentElement as HTMLElement & {
      requestFullscreen?: () => Promise<void>;
    };
    if (enterFullscreen) {
      if (!document.fullscreenElement && typeof docEl.requestFullscreen === 'function') {
        await docEl.requestFullscreen().catch(() => {});
      }
      const orient = screen.orientation as ScreenOrientation & {
        lock?: (o: string) => Promise<void>;
      };
      if (typeof orient?.lock === 'function') {
        await orient.lock('landscape').catch(() => {});
      }
    } else {
      const orient = screen.orientation as ScreenOrientation & {
        unlock?: () => void;
      };
      if (typeof orient?.unlock === 'function') {
        try {
          orient.unlock();
        } catch {
          // ignore
        }
      }
      if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
        await document.exitFullscreen().catch(() => {});
      }
    }
  } catch {
    // Non-fatal on browsers that restrict orientation lock
  }
}

/**
 * Subscribe to the hardware Android Back button when running inside Capacitor.
 * Return `true` from `onBack` to consume the event (e.g. close a sheet or go back to Chart).
 */
export function registerAndroidHardwareBack(onBack: () => boolean): () => void {
  const appPlugin = getCap()?.Plugins?.App;
  if (!appPlugin?.addListener) {
    return () => {};
  }
  let handleRef: { remove: () => void | Promise<void> } | null = null;
  let disposed = false;
  try {
    const maybePromise = appPlugin.addListener('backButton', (data) => {
      if (disposed) return;
      const handled = onBack();
      if (handled) return;
      if (data?.canGoBack && window.history.length > 1) {
        window.history.back();
        return;
      }
      if (appPlugin.minimizeApp) {
        void appPlugin.minimizeApp().catch(() => {});
      } else if (appPlugin.exitApp) {
        void appPlugin.exitApp().catch(() => {});
      }
    });
    if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
      void (maybePromise as Promise<{ remove: () => Promise<void> }>)
        .then((h) => {
          if (disposed) {
            void Promise.resolve(h.remove()).catch(() => {});
          } else {
            handleRef = h;
          }
        })
        .catch(() => {});
    } else if (maybePromise && typeof (maybePromise as { remove?: unknown }).remove === 'function') {
      handleRef = maybePromise as { remove: () => void };
    }
  } catch {
    // ignore
  }
  return () => {
    disposed = true;
    try {
      void handleRef?.remove?.();
    } catch {
      // ignore
    }
  };
}

export function registerMobileAppStateChange(onChange: (isActive: boolean) => void): () => void {
  const appPlugin = getCap()?.Plugins?.App;
  let handleRef: { remove: () => void | Promise<void> } | null = null;
  let disposed = false;
  // Deduplicate simultaneous Capacitor `appStateChange` + DOM `visibilitychange` events on Android resume
  let lastActive: boolean | null =
    typeof document !== 'undefined' ? !document.hidden : null;

  const emitActive = (nextActive: boolean) => {
    if (disposed) return;
    if (lastActive === nextActive) return;
    lastActive = nextActive;
    onChange(nextActive);
  };

  const onVis = () => {
    if (typeof document !== 'undefined') {
      emitActive(!document.hidden);
    }
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVis);
  }

  if (appPlugin?.addListener) {
    try {
      const maybePromise = appPlugin.addListener('appStateChange', (data) => {
        if (typeof data?.isActive === 'boolean') {
          emitActive(data.isActive);
        }
      });
      if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
        void (maybePromise as Promise<{ remove: () => Promise<void> }>)
          .then((h) => {
            if (disposed) {
              void Promise.resolve(h.remove()).catch(() => {});
            } else {
              handleRef = h;
            }
          })
          .catch(() => {});
      } else if (maybePromise && typeof (maybePromise as { remove?: unknown }).remove === 'function') {
        handleRef = maybePromise as { remove: () => void };
      }
    } catch {
      // ignore
    }
  }

  return () => {
    disposed = true;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVis);
    }
    try {
      void handleRef?.remove?.();
    } catch {
      // ignore
    }
  };
}

export function registerMobileAppUrlOpen(onUrl: (url: string) => void): () => void {
  const appPlugin = getCap()?.Plugins?.App;
  if (!appPlugin?.addListener) {
    return () => {};
  }
  let handleRef: { remove: () => void | Promise<void> } | null = null;
  let disposed = false;
  try {
    const maybePromise = appPlugin.addListener('appUrlOpen', (data) => {
      if (!disposed && typeof data?.url === 'string' && data.url) {
        onUrl(data.url);
      }
    });
    if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
      void (maybePromise as Promise<{ remove: () => Promise<void> }>)
        .then((h) => {
          if (disposed) {
            void Promise.resolve(h.remove()).catch(() => {});
          } else {
            handleRef = h;
          }
        })
        .catch(() => {});
    } else if (maybePromise && typeof (maybePromise as { remove?: unknown }).remove === 'function') {
      handleRef = maybePromise as { remove: () => void };
    }
  } catch {
    // ignore
  }
  return () => {
    disposed = true;
    try {
      void handleRef?.remove?.();
    } catch {
      // ignore
    }
  };
}

export interface MobileOAuthClientLike {
  getState: () => { serverUrl: string };
  initGoogleOAuth: (
    clientType: 'desktop' | 'web' | 'mobile',
    returnOrigin?: string,
  ) => Promise<{ state: string; authUrl: string; expiresAtMs: number }>;
  pollGoogleOAuth: (state: string) => Promise<
    | { status: 'pending' }
    | { status: 'completed'; token: string; user: { id: string; email: string; displayName: string } }
    | { status: 'error' | 'expired'; error: string }
  >;
  adoptSession: (token: string, user: { id: string; email: string; displayName: string }) => void;
}

export async function runMobileGoogleOAuthFlow(opts: {
  cloudClient: MobileOAuthClientLike;
  abortRef: { current: boolean };
  onInfo?: (msg: string | null) => void;
  onError?: (msg: string | null) => void;
  onAuthenticated: () => void;
}): Promise<void> {
  const { cloudClient, abortRef, onInfo, onError, onAuthenticated } = opts;
  const isNative = isNativeCapacitorApp();
  let popup: Window | null = null;
  let removeMsg: (() => void) | null = null;
  let removeUrlOpen: (() => void) | null = null;
  let removeAppState: (() => void) | null = null;

  try {
    if (isNative) {
      const init = await cloudClient.initGoogleOAuth('mobile');
      const opened = await openNativeExternalBrowser(init.authUrl);
      if (!opened) {
        onError?.('Unable to launch system browser for Google Sign-In.');
        return;
      }
      onInfo?.('Complete Google Sign-In in your browser — you will return to Insiderview automatically.');

      let wakePoll: (() => void) | null = null;
      const triggerWake = () => {
        if (wakePoll) wakePoll();
      };
      removeUrlOpen = registerMobileAppUrlOpen((url) => {
        if (url.includes('oauth-done')) triggerWake();
      });
      removeAppState = registerMobileAppStateChange((isActive) => {
        if (isActive) triggerWake();
      });

      const deadline = Math.min(init.expiresAtMs, Date.now() + 180_000);
      let consecutiveTransientErrors = 0;
      while (!abortRef.current && Date.now() < deadline) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(() => {
            wakePoll = null;
            resolve();
          }, 1_100);
          wakePoll = () => {
            clearTimeout(t);
            wakePoll = null;
            resolve();
          };
        });
        if (abortRef.current) break;
        let poll;
        try {
          poll = await cloudClient.pollGoogleOAuth(init.state);
          consecutiveTransientErrors = 0;
        } catch (err) {
          // Android frequently suspends background network sockets while user is in Chrome Custom Tab
          consecutiveTransientErrors += 1;
          if (consecutiveTransientErrors >= 8) {
            onInfo?.(null);
            onError?.(err instanceof Error ? err.message : 'Network interrupted during Google Sign-In.');
            return;
          }
          continue;
        }
        if (poll.status === 'pending') continue;
        if (poll.status === 'completed') {
          onAuthenticated();
          return;
        }
        onInfo?.(null);
        onError?.(poll.error || 'Google Sign-In did not complete.');
        return;
      }
      if (!abortRef.current) {
        onInfo?.(null);
        onError?.('Google Sign-In timed out. Please try again.');
      }
      return;
    }

    // Web / Mobile Browser popup flow (synchronous popup open before await)
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      popup = window.open('', 'insiderview_google_oauth', 'width=500,height=660');
    }
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const init = await cloudClient.initGoogleOAuth('web', origin);
    if (popup && !popup.closed) {
      popup.location.href = init.authUrl;
    } else if (typeof window !== 'undefined' && typeof window.open === 'function') {
      popup = window.open(init.authUrl, '_blank');
    }
    onInfo?.('Complete Google Sign-In in the opened tab — Insiderview unlocks automatically.');

    const workerOrigin = new URL(cloudClient.getState().serverUrl).origin;
    let resolvedViaMsg = false;

    const onMsg = (ev: MessageEvent) => {
      if (ev.origin !== workerOrigin) return;
      const d = ev.data as {
        type?: string;
        ok?: boolean;
        token?: string;
        user?: { id: string; email: string; displayName: string };
        error?: string;
      };
      if (d?.type !== 'insiderview-google-auth') return;
      resolvedViaMsg = true;
      removeMsg?.();
      removeMsg = null;
      if (d.ok && d.token && d.user) {
        cloudClient.adoptSession(d.token, d.user);
        onAuthenticated();
      } else {
        onError?.(d.error || 'Google Sign-In was cancelled.');
        onInfo?.(null);
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('message', onMsg);
      removeMsg = () => window.removeEventListener('message', onMsg);
    }

    const deadline = Math.min(init.expiresAtMs, Date.now() + 180_000);
    let closedGracePolls = 0;
    let consecutiveTransientErrors = 0;
    let completed = false;
    while (!abortRef.current && !resolvedViaMsg && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 900));
      if (abortRef.current || resolvedViaMsg) break;
      const wasClosed = Boolean(popup && popup.closed);
      let poll;
      try {
        poll = await cloudClient.pollGoogleOAuth(init.state);
        consecutiveTransientErrors = 0;
      } catch (err) {
        consecutiveTransientErrors += 1;
        if (consecutiveTransientErrors >= 6) {
          onInfo?.(null);
          onError?.(err instanceof Error ? err.message : 'Network interrupted during Google Sign-In.');
          completed = true;
          break;
        }
        continue;
      }
      if (poll.status === 'pending') {
        if (wasClosed) {
          closedGracePolls += 1;
          if (closedGracePolls >= 2) {
            onInfo?.(null);
            onError?.('Google Sign-In window was closed before completing.');
            completed = true;
            break;
          }
        }
        continue;
      }
      if (poll.status === 'completed') {
        completed = true;
        onAuthenticated();
        break;
      }
      completed = true;
      onInfo?.(null);
      onError?.(poll.error || 'Google Sign-In did not complete.');
      break;
    }
    if (!abortRef.current && !resolvedViaMsg && !completed) {
      onInfo?.(null);
      onError?.('Google Sign-In timed out. Please try again.');
    }
  } catch (err) {
    if (popup && !popup.closed) {
      try {
        popup.close();
      } catch {
        // Ignore
      }
    }
    onError?.(err instanceof Error ? err.message : 'Unable to start Google Sign-In.');
  } finally {
    removeMsg?.();
    removeUrlOpen?.();
    removeAppState?.();
  }
}

export interface MobileRuntimeDiagnostics {
  platform: 'android' | 'ios' | 'web';
  isNative: boolean;
  versionName: string;
  versionCode: number;
  sdkInt: number | null;
  manufacturer: string;
  model: string;
  isDebuggable: boolean;
  notificationsEnabled: boolean;
  hasFirebaseConfig: boolean;
  distributionChannel?: 'direct' | 'play' | 'web';
  allowSelfUpdate?: boolean;
  displayRefreshRateHz?: number | null;
  maxSupportedRefreshRateHz?: number | null;
}

export async function getNativeRuntimeDiagnostics(
  fallbackVersion = APP_VERSION,
): Promise<MobileRuntimeDiagnostics> {
  const cap = getCap();
  const isNative = Boolean(cap?.isNativePlatform?.());
  const rawPlat = cap?.getPlatform?.();
  const platform: 'android' | 'ios' | 'web' =
    isNative && rawPlat === 'ios' ? 'ios' : isNative ? 'android' : 'web';

  try {
    const nativePlugin = cap?.Plugins?.InsiderviewNative;
    if (nativePlugin?.getRuntimeDiagnostics) {
      const d = await nativePlugin.getRuntimeDiagnostics();
      return {
        platform,
        isNative,
        versionName: d.versionName || fallbackVersion,
        versionCode: Number(d.versionCode) || 0,
        sdkInt: typeof d.sdkInt === 'number' ? d.sdkInt : null,
        manufacturer: d.manufacturer || 'Android',
        model: d.model || 'Device',
        isDebuggable: Boolean(d.isDebuggable),
        notificationsEnabled: Boolean(d.notificationsEnabled),
        hasFirebaseConfig: Boolean(d.hasFirebaseConfig),
        distributionChannel:
          d.distributionChannel === 'play'
            ? 'play'
            : d.distributionChannel === 'direct'
              ? 'direct'
              : 'web',
        allowSelfUpdate: typeof d.allowSelfUpdate === 'boolean' ? d.allowSelfUpdate : true,
        displayRefreshRateHz:
          typeof d.displayRefreshRateHz === 'number' && Number.isFinite(d.displayRefreshRateHz)
            ? Math.round(d.displayRefreshRateHz)
            : null,
        maxSupportedRefreshRateHz:
          typeof d.maxSupportedRefreshRateHz === 'number' && Number.isFinite(d.maxSupportedRefreshRateHz)
            ? Math.round(d.maxSupportedRefreshRateHz)
            : null,
      };
    }
  } catch {
    // Fall back to web runtime detection
  }

  const webNotifGranted =
    typeof Notification !== 'undefined' && Notification.permission === 'granted';
  return {
    platform,
    isNative,
    versionName: fallbackVersion,
    versionCode: 0,
    sdkInt: null,
    manufacturer: 'Web',
    model: typeof navigator !== 'undefined' ? (navigator.platform || 'Browser') : 'Browser',
    isDebuggable: Boolean(import.meta.env?.DEV),
    notificationsEnabled: webNotifGranted,
    hasFirebaseConfig: false,
    // Fail CLOSED on native Capacitor builds if diagnostics plugin is unavailable (Play Store safety!)
    distributionChannel: isNative ? 'play' : 'web',
    allowSelfUpdate: !isNative,
    displayRefreshRateHz: null,
    maxSupportedRefreshRateHz: null,
  };
}

export async function requestMobileNotificationPermission(): Promise<{
  granted: boolean;
  status: string;
}> {
  try {
    const nativePlugin = getCap()?.Plugins?.InsiderviewNative;
    if (nativePlugin?.requestNotificationPermission) {
      return await nativePlugin.requestNotificationPermission();
    }
  } catch {
    // Fall through to Web Notification API
  }
  try {
    if (typeof Notification === 'undefined') {
      return { granted: false, status: 'unsupported' };
    }
    if (Notification.permission === 'granted') {
      return { granted: true, status: 'granted' };
    }
    if (Notification.permission === 'denied') {
      return { granted: false, status: 'denied' };
    }
    const res = await Notification.requestPermission();
    return { granted: res === 'granted', status: res };
  } catch {
    return { granted: false, status: 'error' };
  }
}

export async function showMobileAlertNotification(opts: {
  title: string;
  body: string;
  symbol?: string;
  notificationId?: number;
}): Promise<boolean> {
  if (!opts.title && !opts.body) return false;
  try {
    const nativePlugin = getCap()?.Plugins?.InsiderviewNative;
    if (nativePlugin?.showAlertNotification) {
      const res = await nativePlugin.showAlertNotification({
        title: opts.title,
        body: opts.body,
        symbol: opts.symbol,
        notificationId: opts.notificationId,
      });
      return Boolean(res?.ok);
    }
  } catch {
    // Fall back to Web Notification API
  }
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification(opts.title, {
        body: opts.body,
        tag: opts.symbol ? `insiderview-alert-${opts.symbol}` : undefined,
      });
      return true;
    }
  } catch {
    // Ignore restricted WebView / browser Notification constructor errors
  }
  return false;
}

/**
 * Hooks into @capacitor/push-notifications if installed and Firebase google-services.json
 * is configured on the native build, delivering the FCM/APNs device token for background push alerts.
 * Strictly gates `PushNotifications.register()` on `hasFirebaseConfig === true` so builds without
 * google-services.json never trigger a FirebaseApp initialization crash on Android.
 */
export function registerNativePushTokenListener(
  onToken: (token: string, platform: 'android' | 'ios') => void,
  handlers?: {
    onNotificationReceived?: (payload: { title?: string; body?: string; symbol?: string; instrumentId?: string }) => void;
    onNotificationTapped?: (payload: { symbol?: string; instrumentId?: string }) => void;
  },
): () => void {
  const cap = getCap();
  const pushPlugin = cap?.Plugins?.PushNotifications;
  if (!cap?.isNativePlatform?.() || !pushPlugin?.addListener || !pushPlugin?.register) {
    return () => {};
  }
  const platform: 'android' | 'ios' = cap.getPlatform?.() === 'ios' ? 'ios' : 'android';
  const handles: Array<{ remove: () => void | Promise<void> }> = [];
  let disposed = false;

  const trackHandle = (
    maybeHandle: Promise<{ remove: () => Promise<void> }> | { remove: () => void } | undefined,
  ) => {
    if (!maybeHandle) return;
    if (typeof (maybeHandle as Promise<unknown>).then === 'function') {
      void (maybeHandle as Promise<{ remove: () => Promise<void> }>)
        .then((h) => {
          if (disposed) void Promise.resolve(h.remove()).catch(() => {});
          else handles.push(h);
        })
        .catch(() => {});
    } else if (typeof (maybeHandle as { remove?: unknown }).remove === 'function') {
      handles.push(maybeHandle as { remove: () => void });
    }
  };

  try {
    trackHandle(
      pushPlugin.addListener('registration', (data) => {
        if (!disposed && typeof data?.value === 'string' && data.value.trim().length > 10) {
          onToken(data.value.trim(), platform);
        }
      }),
    );
    if (handlers?.onNotificationReceived) {
      trackHandle(
        pushPlugin.addListener('pushNotificationReceived', (data) => {
          if (disposed) return;
          handlers.onNotificationReceived?.({
            title: data?.title,
            body: data?.body,
            symbol: data?.data?.symbol,
            instrumentId: data?.data?.instrumentId,
          });
        }),
      );
    }
    if (handlers?.onNotificationTapped) {
      trackHandle(
        pushPlugin.addListener('pushNotificationActionPerformed', (data) => {
          if (disposed) return;
          const nested = data?.notification?.data || data?.data;
          handlers.onNotificationTapped?.({
            symbol: nested?.symbol,
            instrumentId: nested?.instrumentId,
          });
        }),
      );
    }
    trackHandle(
      pushPlugin.addListener('registrationError', () => {
        // Non-fatal: handled cleanly without uncaught plugin warnings
      }),
    );
    void (async () => {
      try {
        // Gate Firebase registration strictly on native google-services.json presence so Android never crashes when absent
        const nativeDiag = await cap.Plugins?.InsiderviewNative?.getRuntimeDiagnostics?.().catch(() => null);
        if (disposed) return;
        if (platform === 'android' && (!nativeDiag || !nativeDiag.hasFirebaseConfig)) {
          return;
        }
        const perm = await pushPlugin.requestPermissions?.();
        if (!disposed && (!perm || perm.receive === 'granted')) {
          await pushPlugin.register?.();
        }
      } catch {
        // Firebase not yet configured on build; non-fatal
      }
    })();
  } catch {
    // Non-fatal
  }

  return () => {
    disposed = true;
    for (const h of handles) {
      try {
        void h.remove();
      } catch {
        // ignore
      }
    }
  };
}
