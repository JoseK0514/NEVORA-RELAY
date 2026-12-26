import type { ServerResponse } from 'node:http';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { publicPages } from '../legal/html.mjs';
import { legal, problems } from '../legal/text.mjs';

// The browser talks to the same origin; this server passes /api on to the RELAY API, so the
// page needs no cross-origin permission and the API needs no change.
const api = process.env.RELAY_API_BASE_URL ?? 'http://127.0.0.1:4310';
const proxy = { '/api': { target: api, changeOrigin: false } };

/** /privacy, /terms and /support, and the same under /es: pages of their own that need no script. */
function legalPages(): Plugin {
  const answer = (url: string | undefined, res: ServerResponse): boolean => {
    const html = publicPages()[(url ?? '').split('?')[0]?.replace(/^\/|\/$/g, '') ?? ''];
    if (html === undefined) return false;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(html);
    return true;
  };
  return {
    name: 'relay-legal-pages',
    configureServer: (server) => void server.middlewares.use((req, res, next) => answer(req.url, res) || next()),
    configurePreviewServer: (server) => void server.middlewares.use((req, res, next) => answer(req.url, res) || next()),
    generateBundle() {
      for (const [path, source] of Object.entries(publicPages())) this.emitFile({ type: 'asset', fileName: `${path}/index.html`, source });
    },
  };
}

// `npm run build` makes the release build; `npm run build:development` the one with the testing
// tools (see src/tools.ts), in a folder of its own so that one is never taken for the other.
export default defineConfig(({ mode }) => {
  const wrong = problems();
  if (wrong.length > 0) throw new Error(wrong.join('\n'));
  // A draft is there to be read while developing. No release build has it.
  const withLegal = mode !== 'production' || legal().approved !== null;
  return {
    plugins: [react(), ...(withLegal ? [legalPages()] : [])],
    define: { __LEGAL__: JSON.stringify(withLegal) },
    server: { port: Number(process.env.RELAY_WEB_PORT ?? 4320), strictPort: true, host: '127.0.0.1', proxy, fs: { allow: ['..'] } },
    preview: { port: Number(process.env.RELAY_WEB_PORT ?? 4320), strictPort: true, host: '127.0.0.1', proxy },
    build: { target: 'es2022', sourcemap: mode !== 'production', outDir: mode === 'production' ? 'dist' : 'dist-development' },
  };
});
