import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Percorso base di pubblicazione: "/" in locale, sottocartella se pubblicata (es. GitHub Pages).
const base = process.env.BASE_PATH ?? '/';

// Versione e build mostrate nell'intestazione: così dopo un deploy si vede subito quale versione gira.
const appVersion = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;
const git = (cmd: string) => {
  try {
    return execSync(cmd, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
};
const commit = process.env.APP_COMMIT ?? git('git rev-parse --short HEAD');
const dirty = commit && git('git status --porcelain --untracked-files=no') ? '+modifiche' : '';

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __APP_BUILD__: JSON.stringify(`${commit || 'senza git'}${dirty} · ${new Date().toLocaleString('it-IT', { timeZone: 'Europe/Rome' })}`),
  },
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
