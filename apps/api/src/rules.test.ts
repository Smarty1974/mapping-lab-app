import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';

let server: Server;
let base = '';
const dir = mkdtempSync(join(tmpdir(), 'mapping-lab-rules-'));

beforeAll(async () => {
  server = createServer(createApp({ corsOrigin: '*', maxBodyBytes: 1024 * 1024, maxRows: 100, version: 'test', dataDir: dir }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/rules`;
});
afterAll(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const rule = (name: string, yaml = 'key: a\nversion: 1\n') => ({
  name,
  key: 'a',
  specVersion: '1',
  yaml,
  copybooks: { 'X.cpy': '01 R. 05 A PIC X.' },
  scenarios: [{ id: 's1', name: 'Uno', inputs: { origine: 'id\n1\n', host: { content: 'AQI=', format: 'binary' } } }],
});
const put = (id: string, body: unknown, q = '') => fetch(`${base}/${id}${q}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('regole salvate sul server', () => {
  it('salva, elenca, rilegge con scenari e dataset', async () => {
    const r = await put('quadratura', rule('Quadratura saldi'), '?baseRevision=0');
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ id: 'quadratura', revision: 1, scenarios: 1 });
    const list = (await (await fetch(base)).json()) as { id: string }[];
    expect(list.map((x) => x.id)).toEqual(['quadratura']);
    const full = (await (await fetch(`${base}/quadratura`)).json()) as { scenarios: { inputs: Record<string, unknown> }[]; copybooks: Record<string, string> };
    expect(full.scenarios[0]!.inputs.host).toEqual({ content: 'AQI=', format: 'binary' });
    expect(Object.keys(full.copybooks)).toEqual(['X.cpy']);
  });

  it('revisioni: conflitto se qualcun altro ha salvato, storia delle versioni', async () => {
    expect((await put('quadratura', rule('Quadratura saldi', 'key: a\nversion: 2\n'), '?baseRevision=1')).status).toBe(200);
    const conflict = await put('quadratura', rule('Quadratura saldi', 'key: a\nversion: 3\n'), '?baseRevision=1');
    expect(conflict.status).toBe(409);
    expect(((await conflict.json()) as { current: { revision: number } }).current.revision).toBe(2);
    expect((await put('quadratura', rule('x'), '?baseRevision=1&force=true')).status).toBe(200);
    expect(readdirSync(join(dir, 'rules', '.history')).filter((f) => f.startsWith('quadratura.')).length).toBe(2);
  });

  it('elimina (con copia nella storia) e rifiuta id non validi', async () => {
    expect((await fetch(`${base}/quadratura`, { method: 'DELETE' })).status).toBe(204);
    expect((await fetch(`${base}/quadratura`)).status).toBe(404);
    expect((await put('..%2Fetc', rule('x'))).status).toBe(400);
    expect((await put('Maiuscole', rule('x'))).status).toBe(400);
  });
});
