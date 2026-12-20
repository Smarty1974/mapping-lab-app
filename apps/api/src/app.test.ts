import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { EXAMPLE_COPYBOOKS, EXAMPLE_INPUTS, EXAMPLE_SPEC } from '@mapping-lab/spec-model';
import { fromBase64 } from '@mapping-lab/cobol';

const copybooks = EXAMPLE_COPYBOOKS;
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';

let server: Server;
let base = '';

beforeAll(async () => {
  server = createServer(createApp({ corsOrigin: '*', maxBodyBytes: 1024 * 1024, maxRows: 100, version: 'test' }));
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('api', () => {
  it('health', async () => {
    const r = await fetch(`${base}/health`);
    expect(await r.json()).toEqual({ status: 'UP', version: 'test' });
  });

  it('validate segnala gli errori', async () => {
    const r = await fetch(`${base}/api/v1/validate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spec: 'key: x\n' }) });
    const body = (await r.json()) as { valid: boolean };
    expect(body.valid).toBe(false);
  });

  it('run in JSON', async () => {
    const r = await fetch(`${base}/api/v1/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spec: EXAMPLE_SPEC, inputs: EXAMPLE_INPUTS, copybooks }) });
    expect(r.status).toBe(200);
    const body = (await r.json()) as { status: string; targets: { data: { total: number } }[] };
    expect(body.status).toBe('ACCEPTED');
    expect(body.targets[0]!.data.total).toBe(6);
  });

  it('run multipart con evidenza ridotta', async () => {
    const form = new FormData();
    form.set('spec', new Blob([EXAMPLE_SPEC]), 'regola.yaml');
    for (const [k, v] of Object.entries(EXAMPLE_INPUTS)) form.set(k, new Blob([typeof v === 'string' ? v : Buffer.from(fromBase64(v.content))]), `${k}.${typeof v === 'string' ? 'csv' : 'dat'}`);
    for (const [k, v] of Object.entries(copybooks)) form.set(`copybook:${k}`, new Blob([v]), k);
    const r = await fetch(`${base}/api/v1/run?evidence=summary`, { method: 'POST', body: form });
    const body = (await r.json()) as { status: string; targets: { rows: number; rejected: number }[] };
    expect(body.status).toBe('ACCEPTED');
    expect(body.targets[0]).toMatchObject({ rows: 6, rejected: 1 });
  });

  it('specifica non valida: 422', async () => {
    const r = await fetch(`${base}/api/v1/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spec: 'key: x\n', inputs: {} }) });
    expect(r.status).toBe(422);
  });

  it('genera il progetto Quarkus come zip', async () => {
    const r = await fetch(`${base}/api/v1/generate?target=quarkus`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spec: EXAMPLE_SPEC, inputs: EXAMPLE_INPUTS, copybooks }) });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('application/zip');
    const buf = new Uint8Array(await r.arrayBuffer());
    expect([buf[0], buf[1]]).toEqual([0x50, 0x4b]);
  });

  it('genera Spark in JSON e rifiuta regole non valide', async () => {
    const r = await fetch(`${base}/api/v1/generate?target=spark&format=json`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spec: EXAMPLE_SPEC, copybooks }) });
    const body = (await r.json()) as { files: Record<string, string> };
    expect(Object.keys(body.files)).toContain('pom.xml');
    const bad = await fetch(`${base}/api/v1/generate?target=spark`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spec: 'key: x\n' }) });
    expect(bad.status).toBe(422);
  });

  it('404 e JSON non valido', async () => {
    expect((await fetch(`${base}/nope`)).status).toBe(404);
    expect((await fetch(`${base}/api/v1/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' })).status).toBe(400);
  });
});
