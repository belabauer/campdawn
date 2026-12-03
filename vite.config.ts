import { defineConfig } from 'vite';

export default defineConfig({
  server: { port: 5173, strictPort: true },
  worker: { format: 'es' },
  // MapLibre 6 loads its own worker relative to its module URL; pre-bundling breaks that path.
  optimizeDeps: { exclude: ['maplibre-gl'] },
  test: { include: ['tests/**/*.test.ts'] },
} as any);
