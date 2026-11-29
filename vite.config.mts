import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import { resolve } from 'node:path';

// The packaged renderer loads only its own bundled files and never talks to the network itself;
// all data comes through IPC. The dev server needs inline styles and a websocket, so the policy
// is injected for production builds only.
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

function contentSecurityPolicy(): Plugin {
  return {
    name: 'ashareos-csp',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' },
    ],
  };
}

export default defineConfig({
  root: resolve(import.meta.dirname, 'src/renderer'),
  base: './',
  plugins: [contentSecurityPolicy()],
  build: {
    outDir: resolve(import.meta.dirname, 'dist/renderer'),
    emptyOutDir: true,
  },
  server: { port: 5173, strictPort: true },
});
