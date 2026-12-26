import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';

const pkgJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as {
  version?: string;
};
const appVersion = String(pkgJson.version || '0.2.0-beta.4').trim();

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'cloudflare-runtime-builtins-stub',
      resolveId(id) {
        if (id === 'cloudflare:sockets') return '\0cloudflare:sockets';
        return null;
      },
      load(id) {
        if (id === '\0cloudflare:sockets') return 'export const connect = undefined;';
        return null;
      },
    },
  ],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  base: './',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  optimizeDeps: {
    include: ['react', 'react-dom', 'react-dom/client', 'zustand', 'lucide-react'],
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/__cloud_proxy': {
        target: 'https://insiderview-cloud-sync.insiderview-app.workers.dev',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/__cloud_proxy/, ''),
      },
      '/__economic_news_proxy': {
        target: 'https://nfs.faireconomy.media',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/__economic_news_proxy/, ''),
      },
      '/__tv_econ_proxy': {
        target: 'https://economic-calendar.tradingview.com',
        changeOrigin: true,
        headers: {
          Origin: 'https://www.tradingview.com',
          Referer: 'https://www.tradingview.com/',
        },
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq) => {
            proxyReq.setHeader('Origin', 'https://www.tradingview.com');
            proxyReq.setHeader('Referer', 'https://www.tradingview.com/');
          });
        },
        rewrite: (p) => p.replace(/^\/__tv_econ_proxy/, ''),
      },
      '/__cftc_proxy': {
        target: 'https://publicreporting.cftc.gov',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/__cftc_proxy/, ''),
      },
    },
    watch: {
      awaitWriteFinish: {
        stabilityThreshold: 200,
        pollInterval: 50,
      },
      ignored: [
        '**/data/**',
        '**/logs/**',
        '**/dist/**',
        '**/dist-mobile/**',
        '**/dist-electron/**',
        '**/release/**',
        '**/android/**',
        '**/cloudflare/worker/node_modules/**',
        '**/coverage/**',
        '**/.wrangler/**',
        '**/tauri_terminal/**',
        '**/*.duckdb*',
        '**/*.sqlite*',
        '**/*.parquet',
        '**/*.db*',
      ],
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: ['es2022', 'chrome109', 'safari16', 'firefox115'],
    minify: 'esbuild',
    cssCodeSplit: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/');
          if (normalized.includes('vite/preload-helper') || normalized.includes('\0vite/preload-helper')) {
            return 'vendor-react';
          }
          if (normalized.includes('/node_modules/')) {
            if (normalized.includes('lucide-react')) {
              return 'vendor-icons';
            }
            if (/\/node_modules\/(react|react-dom|zustand|scheduler)\//.test(normalized)) {
              return 'vendor-react';
            }
            return 'vendor-misc';
          }
          // Strict one-way DAG: tv-engine / trading-core -> chart-engine -> web-sync -> app-core -> UI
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
            normalized.includes('/src/utils/live-price') ||
            normalized.includes('/src/utils/geminiPolicy') ||
            normalized.includes('/src/utils/aiSecurityGuard')
          ) {
            return 'trading-core';
          }
          if (normalized.includes('/src/chart-engine/local-python-strategy-engine')) {
            return 'python-engine';
          }
          if (normalized.includes('/src/chart-engine/')) {
            return 'chart-engine';
          }
          if (normalized.includes('/src/web/installWebBridge')) {
            return 'web-bridge';
          }
          if (
            normalized.includes('/src/services/cloudSyncClient') ||
            normalized.includes('/src/services/coindcxLiveClient') ||
            normalized.includes('/src/services/cloudTickArchiveClient') ||
            normalized.includes('/src/services/trading/MobilePaperBrokerEngine') ||
            normalized.includes('/src/utils/alert-audio') ||
            normalized.includes('/src/mobile/mobileTelemetry') ||
            normalized.includes('/src/mobile/mobileMarketFeed') ||
            normalized.includes('/src/mobile/webHistoryCache') ||
            normalized.includes('/src/mobile/mobileTimeframeAlign') ||
            normalized.includes('/src/mobile/mobileNativeBridge')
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
          if (
            normalized.includes('/src/services/quant-agent-engine') ||
            normalized.includes('/src/services/quant-prop-montecarlo') ||
            normalized.includes('/src/services/ai-strategy-builder') ||
            normalized.includes('/src/services/cloudTapeAiClient') ||
            normalized.includes('/src/utils/aiVoiceTalk') ||
            normalized.includes('/src/utils/offlineAiKnowledge') ||
            normalized.includes('/src/utils/marketTapeSnapshot') ||
            normalized.includes('/src/utils/aiLiveContext')
          ) {
            return 'ai-engine';
          }
          if (normalized.includes('/src/store/') || normalized.includes('/src/services/')) {
            return 'app-core';
          }
        },
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
