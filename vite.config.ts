import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// The client lives in client/ and is served by the API in production. In
// development Vite serves it and proxies /api to the Fastify server on API_PORT.
const apiPort = process.env.API_PORT ?? '8787';

/** Writes sw.js with this build's exact file list, so the precache never drifts. */
function serviceWorker(): Plugin {
  return {
    name: 'ash-tasks-sw',
    apply: 'build',
    generateBundle(_opts, bundle) {
      // fonts: only the Latin subsets up front; others (Greek, Cyrillic…) load on demand and are cached then
      const files = Object.keys(bundle).filter((f) => !f.endsWith('.map') && f !== 'index.html' && (!f.endsWith('.woff2') || /-latin(-ext)?-/.test(f)));
      const publicFiles = ['manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png'];
      const precache = ['/', '/index.html', ...files.map((f) => `/${f}`), ...publicFiles.map((f) => `/${f}`)];
      const version = createHash('sha256').update(precache.join('\n')).digest('hex').slice(0, 12);
      const source = readFileSync('client/sw.js', 'utf8').replace('__VERSION__', version).replace('__PRECACHE__', JSON.stringify(precache, null, 2));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  root: 'client',
  plugins: [react(), serviceWorker()],
  build: { outDir: '../dist/client', emptyOutDir: true, sourcemap: true, chunkSizeWarningLimit: 800 },
  server: {
    port: Number(process.env.PORT ?? 5173),
    // keep the browser's Host header: the API refuses POSTs whose Origin doesn't match it
    proxy: { '/api': { target: `http://127.0.0.1:${apiPort}`, changeOrigin: false }, '/healthz': `http://127.0.0.1:${apiPort}` },
  },
});
