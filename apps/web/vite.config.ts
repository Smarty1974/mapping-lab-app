import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Percorso base di pubblicazione: "/" in locale, sottocartella se pubblicata (es. GitHub Pages).
const base = process.env.BASE_PATH ?? '/';

export default defineConfig({
  base: base.endsWith('/') ? base : `${base}/`,
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    // In sviluppo le chiamate /api e /health vanno al microservizio locale.
    proxy: {
      '/api': process.env.VITE_API_URL ?? 'http://localhost:8080',
      '/health': process.env.VITE_API_URL ?? 'http://localhost:8080',
    },
  },
});
