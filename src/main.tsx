import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import './styles/globals.css';
import './styles/aura.css';

const isWebRuntime =
  typeof window !== 'undefined' &&
  !(window as unknown as { insiderview?: unknown }).insiderview;

// Load browser WebBridge strictly on Web runtimes BEFORE App/store/services evaluate;
// Electron Desktop skips loading and parsing the ~80 KB web-bridge chunk entirely.
const DesktopEntry = lazy(async () => {
  if (isWebRuntime) {
    const { installWebBridgeIfNeeded } = await import('./web/installWebBridge');
    installWebBridgeIfNeeded();
  }
  return import('./desktopEntry');
});
const MobileWebEntry = lazy(() =>
  import('./mobile/MobileWebEntry').then((m) => ({ default: m.MobileWebEntry })),
);

if (isWebRuntime && typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    try {
      const key = 'insiderview:chunk-reload-ts';
      const last = Number(window.sessionStorage.getItem(key) || '0');
      if (!last || Date.now() - last > 15_000) {
        window.sessionStorage.setItem(key, String(Date.now()));
        const cacheStorage = typeof caches !== 'undefined' ? caches : null;
        if (cacheStorage && typeof cacheStorage.keys === 'function') {
          let reloaded = false;
          const doReload = () => {
            if (reloaded) return;
            reloaded = true;
            window.location.reload();
          };
          const safetyTimer = window.setTimeout(doReload, 1500);
          Promise.resolve()
            .then(() => cacheStorage.keys())
            .then((keys) => Promise.all(keys.map((k) => cacheStorage.delete(k))))
            .catch(() => undefined)
            .finally(() => {
              window.clearTimeout(safetyTimer);
              doReload();
            });
          return;
        }
        window.location.reload();
      }
    } catch {
      window.location.reload();
    }
  });
}

if (isWebRuntime && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  let pendingUpdateWorker: ServiceWorker | null = null;
  let swReloadTriggered = false;
  const hadInitialController = Boolean(navigator.serviceWorker.controller);

  const applyPendingUpdateWhenHidden = () => {
    if (document.hidden && pendingUpdateWorker) {
      pendingUpdateWorker.postMessage({ type: 'SKIP_WAITING' });
    }
  };
  document.addEventListener('visibilitychange', applyPendingUpdateWhenHidden);

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // Only reload when upgrading an existing controller AND never interrupt an active visible order session unexpectedly
    if (!hadInitialController || swReloadTriggered) return;
    if (!document.hidden && pendingUpdateWorker) {
      window.dispatchEvent(new CustomEvent('insiderview:web-update-ready'));
      return;
    }
    try {
      const key = 'insiderview:sw-update-reload-ts';
      const last = Number(window.sessionStorage.getItem(key) || '0');
      if (last && Date.now() - last < 20_000) return;
      window.sessionStorage.setItem(key, String(Date.now()));
    } catch {
      // Ignore storage errors
    }
    swReloadTriggered = true;
    window.location.reload();
  });

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        const trackInstalling = (worker: ServiceWorker | null) => {
          if (!worker) return;
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
              pendingUpdateWorker = worker;
              window.dispatchEvent(
                new CustomEvent('insiderview:web-update-ready', {
                  detail: {
                    applyNow: () => worker.postMessage({ type: 'SKIP_WAITING' }),
                  },
                }),
              );
            }
          });
        };
        if (reg.waiting && navigator.serviceWorker.controller) {
          pendingUpdateWorker = reg.waiting;
          window.dispatchEvent(new CustomEvent('insiderview:web-update-ready'));
        }
        reg.addEventListener('updatefound', () => trackInstalling(reg.installing));

        // Check for newly deployed Web builds whenever user switches back to tab
        const checkUpdate = () => {
          if (!document.hidden) {
            void reg.update().catch(() => {});
          }
        };
        document.addEventListener('visibilitychange', checkUpdate);
        window.setInterval(checkUpdate, 15 * 60_000);
      })
      .catch(() => {});
  });
}

const usePhoneShell =
  isWebRuntime &&
  typeof window !== 'undefined' &&
  window.innerWidth < 768 &&
  new URLSearchParams(window.location.search).get('mode') !== 'desktop';

const shellFallback = (
  <div
    style={{
      width: '100vw',
      height: '100dvh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: '#040508',
      color: '#94A3B8',
      fontFamily: "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif",
      fontSize: 13,
      fontWeight: 500,
    }}
  >
    {usePhoneShell ? 'Loading Insiderview Mobile...' : 'Loading Insiderview...'}
  </div>
);

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <Suspense fallback={shellFallback}>
        {usePhoneShell ? <MobileWebEntry /> : <DesktopEntry />}
      </Suspense>
    </ErrorBoundary>
  </React.StrictMode>,
);
