import React from 'react';
import ReactDOM from 'react-dom/client';
import { DEFAULT_CLOUD_SYNC_URL } from '../services/cloudSyncClient';
import { APP_VERSION } from '../utils/appVersion';
import { MobileApp } from './MobileApp';
import { MobileErrorBoundary } from './MobileErrorBoundary';
import { isNativeCapacitorApp } from './mobileNativeBridge';
import { initMobileTelemetry } from './mobileTelemetry';

initMobileTelemetry({
  serverUrl: DEFAULT_CLOUD_SYNC_URL,
  appVersion: APP_VERSION,
});

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    try {
      const key = 'iv_mobile_chunk_reload_ts';
      const last = Number(sessionStorage.getItem(key) || '0');
      if (Date.now() - last > 15_000) {
        sessionStorage.setItem(key, String(Date.now()));
        window.location.reload();
      }
    } catch {
      window.location.reload();
    }
  });
}

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  if (isNativeCapacitorApp()) {
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => Promise.all(regs.map((r) => r.unregister())))
      .catch(() => {});
  } else if (import.meta.env.PROD) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
}

const rootEl = document.getElementById('mobile-root');
if (rootEl) {
  ReactDOM.createRoot(rootEl).render(
    <React.StrictMode>
      <MobileErrorBoundary>
        <MobileApp />
      </MobileErrorBoundary>
    </React.StrictMode>,
  );
}
