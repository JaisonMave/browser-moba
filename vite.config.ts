/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

const serverPort = Number(process.env.PORT ?? 8080);

export default defineConfig({
  root: '.',
  publicDir: false,
  server: {
    port: 5173,
    strictPort: true,
    host: true,
    proxy: {
      '/ws': { target: `ws://localhost:${serverPort}`, ws: true },
      '/info': `http://localhost:${serverPort}`,
      '/health': `http://localhost:${serverPort}`,
    },
  },
  build: {
    outDir: 'dist/client',
    emptyOutDir: true,
    chunkSizeWarningLimit: 2500,
  },
  ssr: {
    // The server bundle keeps runtime deps external; ws is installed in production.
    external: ['ws'],
  },
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 60000,
    hookTimeout: 30000,
  },
});
