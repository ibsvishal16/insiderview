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

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  plugins: [
    react(),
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
  },
  build: {
    outDir: 'dist-mobile',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    minify: 'esbuild',
    rollupOptions: {
      input: {
        mobile: path.resolve(__dirname, 'mobile.html'),
      },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('lucide-react')) return 'vendor-icons';
            if (id.includes('react')) return 'vendor-react';
            return 'vendor-misc';
          }
          if (id.includes('/src/chart-engine/') || id.includes('\\src\\chart-engine\\')) {
            return 'chart-engine';
          }
        },
      },
    },
  },
});
