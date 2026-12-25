import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The browser talks to the same origin; this server passes /api on to the RELAY API, so the
// page needs no cross-origin permission and the API needs no change.
const api = process.env.RELAY_API_BASE_URL ?? 'http://127.0.0.1:4310';
const proxy = { '/api': { target: api, changeOrigin: false } };

export default defineConfig({
  plugins: [react()],
  server: { port: Number(process.env.RELAY_WEB_PORT ?? 4320), strictPort: true, host: '127.0.0.1', proxy, fs: { allow: ['..'] } },
  preview: { port: Number(process.env.RELAY_WEB_PORT ?? 4320), strictPort: true, host: '127.0.0.1', proxy },
  build: { target: 'es2022', sourcemap: true },
});
