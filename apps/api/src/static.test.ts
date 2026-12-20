import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { findWebDir } from './static';

let server: Server;
let base = '';
const root = mkdtempSync(join(tmpdir(), 'mlab-web-'));

beforeAll(async () => {
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>Mapping Lab</title>');
  writeFileSync(join(root, 'assets', 'app-abc123.js'), 'console.log("x");'.repeat(200));
  writeFileSync(join(root, 'favicon.svg'), '<svg/>');
  server = createServer(createApp({ corsOrigin: '*', maxBodyBytes: 1024, maxRows: 10, version: 't', webDir: root }));
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('web app sulla stessa porta', () => {
  it('serve index.html senza cache', async () => {
    const r = await fetch(`${base}/`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(r.headers.get('cache-control')).toBe('no-cache');
    expect(await r.text()).toContain('Mapping Lab');
  });

  it('assets con hash in cache permanente e compressi', async () => {
    const r = await fetch(`${base}/assets/app-abc123.js`, { headers: { 'Accept-Encoding': 'gzip' } });
    expect(r.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(r.headers.get('content-encoding')).toBe('gzip');
    expect((await r.text()).startsWith('console.log')).toBe(true);
  });

  it('percorsi della SPA tornano a index.html, i file mancanti no', async () => {
    expect(await (await fetch(`${base}/lab/qualcosa`)).text()).toContain('Mapping Lab');
    expect((await fetch(`${base}/assets/manca.js`)).status).toBe(404);
  });

  it('blocca l’uscita dalla cartella', async () => {
    const r = await fetch(`${base}/..%2f..%2fetc%2fpasswd`);
    expect(r.status === 404 || (await r.text()).includes('Mapping Lab')).toBe(true);
  });

  it('API e health restano disponibili', async () => {
    expect((await (await fetch(`${base}/health/ready`)).json()) as object).toMatchObject({ status: 'UP' });
    expect((await (await fetch(`${base}/api/v1/info`)).json()) as object).toMatchObject({ web: true });
    expect((await fetch(`${base}/api/v1/nope`)).status).toBe(404);
  });
});

describe('findWebDir', () => {
  it('rispetta SERVE_WEB e WEB_DIR', () => {
    expect(findWebDir('/x', { SERVE_WEB: 'false', WEB_DIR: root })).toBe(null);
    expect(findWebDir('/x', { WEB_DIR: root })).toBe(root);
    expect(findWebDir('/inesistente', {})).toBe(null);
  });
});
