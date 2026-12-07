import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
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
    target: 'chrome134',
    minify: 'esbuild',
    cssCodeSplit: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('lightweight-charts') || id.includes('fancy-canvas')) {
              return 'vendor-charts';
            }
            if (id.includes('lucide-react')) {
              return 'vendor-icons';
            }
            if (id.includes('react') || id.includes('zustand') || id.includes('scheduler')) {
              return 'vendor-react';
            }
            return 'vendor-misc';
          }
          if (id.includes('/src/chart-engine/') || id.includes('\\src\\chart-engine\\')) {
            return 'chart-engine';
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
