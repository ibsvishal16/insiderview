import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Dedicated Lightweight Vite Config for Insiderview Mobile & Web Companion (PWA + Capacitor APK).
 * Builds `mobile.html` -> `dist-mobile/` and also emits `dist-mobile/index.html` so both
 * Cloudflare Pages (`/`) and Capacitor Android (`webDir: 'dist-mobile'`) boot cleanly at root.
 */
const pkgJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as {
  version?: string;
};
const appVersion = String(pkgJson.version || '0.2.0-beta.4').trim();

export default defineConfig(({ command }) => ({
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  plugins: [
    react(),
    {
      name: 'insiderview-mobile-dev-csp',
      transformIndexHtml(html) {
        if (command !== 'serve') return html;
        // Relax strict production CSP ONLY during local `vite serve` so React Fast Refresh & HMR work cleanly
        return html.replace(
          /<meta\s+http-equiv="Content-Security-Policy"[^>]*>/i,
          `<meta http-equiv="Content-Security-Policy" content="default-src 'self' http://localhost:* http://127.0.0.1:*; script-src 'self' 'unsafe-inline' 'unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https: wss: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*; object-src 'none'; base-uri 'self';" />`,
        );
      },
    },
    {
      name: 'insiderview-mobile-index-entry',
      closeBundle() {
        const outDir = path.resolve(__dirname, 'dist-mobile');
        const srcHtml = path.join(outDir, 'mobile.html');
        const dstHtml = path.join(outDir, 'index.html');
        if (fs.existsSync(srcHtml)) {
          fs.renameSync(srcHtml, dstHtml);
        }
        for (const webOnly of ['sw.js', '_headers', 'manifest.webmanifest']) {
          const target = path.join(outDir, webOnly);
          if (fs.existsSync(target)) {
            fs.rmSync(target, { force: true });
          }
        }
        // Remove manifest link from APK index.html since manifest.webmanifest is web-only
        if (fs.existsSync(dstHtml)) {
          const html = fs.readFileSync(dstHtml, 'utf8');
          const cleaned = html.replace(/\s*<link[^>]*rel=["']manifest["'][^>]*>\s*/gi, '\n');
          if (cleaned !== html) {
            fs.writeFileSync(dstHtml, cleaned, 'utf8');
          }
        }
      },
    },
  ],
  base: './',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@v2': path.resolve(__dirname, './src/v2'),
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5174,
    strictPort: true,
    open: '/mobile.html',
    proxy: {
      '/__cloud_proxy': {
        target: 'https://insiderview-cloud-sync.insiderview-app.workers.dev',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/__cloud_proxy/, ''),
      },
    },
  },
  build: {
    outDir: 'dist-mobile',
    emptyOutDir: true,
    sourcemap: false,
    target: ['es2020', 'chrome87', 'safari14'],
    minify: 'esbuild',
    rollupOptions: {
      input: {
        mobile: path.resolve(__dirname, 'mobile.html'),
      },
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/');
          if (normalized.includes('vite/preload-helper') || normalized.includes('\0vite/preload-helper')) {
            return 'vendor-react';
          }
          if (normalized.includes('/node_modules/')) {
            if (normalized.includes('lucide-react')) return 'vendor-icons';
            if (/\/node_modules\/(react|react-dom|scheduler)\//.test(normalized)) {
              return 'vendor-react';
            }
            return 'vendor-misc';
          }
          if (normalized.includes('/src/tv-engine/')) {
            return 'tv-engine';
          }
          if (
            normalized.includes('/src/services/trading/OptionPricingEngine') ||
            normalized.includes('/src/services/trading/ExchangeSpecEngine') ||
            normalized.includes('/src/services/trading/DualPaperAccounts') ||
            normalized.includes('/src/services/trading/CoinDcxRealMath') ||
            normalized.includes('/src/utils/marketHours') ||
            normalized.includes('/src/utils/marketHolidays') ||
            normalized.includes('/src/utils/timeframe') ||
            normalized.includes('/src/utils/timezones') ||
            normalized.includes('/src/utils/candle-merge') ||
            normalized.includes('/src/utils/live-price')
          ) {
            return 'trading-core';
          }
          if (normalized.includes('/src/chart-engine/')) {
            return 'chart-engine';
          }
          if (
            normalized.includes('/src/services/cloudSyncClient') ||
            normalized.includes('/src/services/trading/MobilePaperBrokerEngine') ||
            normalized.includes('/src/mobile/mobileMarketFeed') ||
            normalized.includes('/src/mobile/webHistoryCache') ||
            normalized.includes('/src/mobile/mobileTimeframeAlign') ||
            normalized.includes('/src/mobile/mobileNativeBridge') ||
            normalized.includes('/src/mobile/mobileTelemetry') ||
            normalized.includes('/src/services/coindcxLiveClient')
          ) {
            return 'web-sync';
          }
          if (
            normalized.includes('/src/mobile/MobileScreens') ||
            normalized.includes('/src/mobile/MobileSettingsModals') ||
            normalized.includes('/src/mobile/MobileCoinDcxConnectModal') ||
            normalized.includes('/src/mobile/MobileCoinDcxLivePanel') ||
            normalized.includes('/src/mobile/MobileOptionStrikeSheet')
          ) {
            return 'mobile-screens';
          }
        },
      },
    },
  },
}));
