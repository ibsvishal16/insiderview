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
      '@v2': path.resolve(__dirname, './src/v2'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    watch: {
      awaitWriteFinish: {
        stabilityThreshold: 200,
        pollInterval: 50,
      },
      ignored: [
        '**/data/**',
        '**/logs/**',
        '**/dist-electron/**',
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
          if (id.includes('vite/preload-helper') || id.includes('\0vite/preload-helper')) {
            return 'vendor-react';
          }
          if (id.includes('node_modules')) {
            if (id.includes('lucide-react')) {
              return 'vendor-icons';
            }
            if (id.includes('react') || id.includes('zustand') || id.includes('scheduler')) {
              return 'vendor-react';
            }
            return 'vendor-misc';
          }
          if (id.includes('/src/tv-engine/') || id.includes('\\src\\tv-engine\\')) {
            return 'tv-engine';
          }
          if (id.includes('/src/chart-engine/') || id.includes('\\src\\chart-engine\\')) {
            return 'chart-engine';
          }
          if (
            id.includes('cloudSyncClient') ||
            id.includes('mobileMarketFeed') ||
            id.includes('webHistoryCache')
          ) {
            return 'web-sync';
          }
          if (
            id.includes('/src/store/') ||
            id.includes('\\src\\store\\') ||
            id.includes('/src/services/') ||
            id.includes('\\src\\services\\')
          ) {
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
