import { existsSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import { generate, zipFiles, type CodegenTarget } from '@mapping-lab/codegen';
import { runSpec, type InputPayload, type RunResult } from '@mapping-lab/rule-engine';
import { FUNCTIONS, parseSpec, type InputData } from '@mapping-lab/spec-model';
import { parseMultipart } from './multipart';
import { RuleStore, RuleStoreError } from './rules';
import { createStatic } from './static';

export interface AppConfig {
  corsOrigin: string;
  maxBodyBytes: number;
  maxRows: number;
  version: string;
  /** Commit e release del deploy, se noti. */
  build?: { commit?: string; release?: string };
  /** Cartella dove salvare le regole (DATA_DIR); null = archivio sul server disattivato. */
  dataDir?: string | null;
  /** Cartella della web app compilata da servire sulla stessa porta; null = solo API. */
  webDir?: string | null;
}

/**
 * Versione dell'applicazione: APP_VERSION (immagine Docker), release.json accanto a server.cjs (deploy sul
 * server), altrimenti il package.json della radice del progetto (sviluppo).
 */
export function appVersion(): { version: string; commit?: string; release?: string } {
  if (process.env.APP_VERSION) return { version: process.env.APP_VERSION, commit: process.env.APP_COMMIT };
  const entry = dirname(process.argv[1] ?? '.');
  try {
    const r = join(entry, 'release.json');
    if (existsSync(r)) {
      const j = JSON.parse(readFileSync(r, 'utf8')) as { version?: string; commit?: string; release?: string };
      if (j.version) return { version: j.version, commit: j.commit, release: j.release };
    }
    for (let d = entry, i = 0; i < 5; i++, d = dirname(d)) {
      const p = join(d, 'package.json');
      if (!existsSync(p)) continue;
      const j = JSON.parse(readFileSync(p, 'utf8')) as { name?: string; version?: string };
      if (j.name === 'mapping-lab-app' && j.version) return { version: j.version };
    }
  } catch {
    // versione non leggibile: si usa quella di riserva
  }
  return { version: '0.0.0' };
}

export const defaultConfig = (webDir: string | null = null): AppConfig => ({
  corsOrigin: process.env.CORS_ORIGIN ?? '*',
  maxBodyBytes: Number(process.env.MAX_BODY_MB ?? 20) * 1024 * 1024,
  maxRows: Number(process.env.MAX_EVIDENCE_ROWS ?? 2000),
  version: appVersion().version,
  build: appVersion(),
  // In sviluppo le regole finiscono in ./data; in produzione solo se DATA_DIR è impostata.
  dataDir: process.env.DATA_DIR || (process.env.NODE_ENV === 'production' ? null : join(process.cwd(), 'data')),
  webDir,
});

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface RunRequest {
  spec: string;
  inputs: Record<string, InputPayload>;
  /** Libreria dei copybook: nome → testo. */
  copybooks: Record<string, string>;
  /** Solo /generate: più scenari di prova (un test per ciascuno). */
  scenarios?: { name: string; inputs: Record<string, InputPayload> }[];
  maxRows?: number;
  options?: { packageName?: string; groupId?: string; artifactId?: string };
}

/**
 * Gestore HTTP del microservizio, senza dipendenze esterne.
 *
 *   GET  /health, /health/live, /health/ready   (sonde per Docker e Kubernetes)
 *   GET  /api/v1/info               versione e funzioni disponibili
 *   GET  /api/v1/functions          catalogo delle funzioni del linguaggio
 *   POST /api/v1/validate           { spec }             → diagnostiche
 *   POST /api/v1/run[?evidence=summary]  { spec, inputs } → dati + evidenza
 *   POST /api/v1/generate?target=quarkus|spark[&format=json]
 *        { spec, inputs?, options? } → progetto .zip (con test se ci sono gli input)
 *
 * /validate e /run accettano anche multipart/form-data: un campo `spec`, un campo per input col nome
 * della sorgente (es. `-F clienti=@clienti.csv`, `-F speciale=@speciale.dat` per un dataset host)
 * e un campo `copybook:<nome>` per ogni copybook (es. `-F copybook:MY_COPYBOOK.cpy=@MY_COPYBOOK.cpy`).
 * In JSON i dataset host viaggiano in base64: { "content": "<base64>", "format": "binary" }.
 */
export function createApp(config: AppConfig = defaultConfig()) {
  const serveStatic = config.webDir ? createStatic(config.webDir) : null;
  const rules = config.dataDir ? new RuleStore(config.dataDir) : null;
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const started = Date.now();
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Access-Control-Allow-Origin', config.corsOrigin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (req.method === 'OPTIONS') return send(res, 204);
      const route = `${req.method} ${url.pathname.replace(/\/+$/, '') || '/'}`;
      // Regole salvate: /api/v1/rules e /api/v1/rules/<id>
      const ruleMatch = /^\/api\/v1\/rules(?:\/([^/]+))?\/?$/.exec(url.pathname);
      if (ruleMatch) {
        if (!rules) throw new HttpError(404, 'archivio delle regole non attivo sul server (imposta DATA_DIR)');
        const id = ruleMatch[1] ? decodeURIComponent(ruleMatch[1]) : null;
        try {
          if (!id && req.method === 'GET') return send(res, 200, await rules.list());
          if (id && req.method === 'GET') return send(res, 200, await rules.get(id));
          if (id && req.method === 'PUT') {
            let body: Record<string, unknown>;
            try {
              body = JSON.parse((await readBody(req, config.maxBodyBytes)).toString('utf8')) as Record<string, unknown>;
            } catch (e) {
              if (e instanceof HttpError) throw e;
              throw new HttpError(400, 'JSON non valido');
            }
            const base = url.searchParams.get('baseRevision');
            const saved = await rules.put(id, body, base === null ? undefined : Number(base), url.searchParams.get('force') === 'true');
            log(req, `SAVED r${saved.revision}`, Date.now() - started);
            return send(res, 200, saved);
          }
          if (id && req.method === 'DELETE') {
            await rules.delete(id);
            return send(res, 204);
          }
        } catch (e) {
          if (e instanceof RuleStoreError) return send(res, e.status, { error: e.message, current: e.current });
          throw e;
        }
        throw new HttpError(405, `metodo ${req.method} non previsto su ${url.pathname}`);
      }
      switch (route) {
        case 'GET /health':
        case 'GET /health/live':
        case 'GET /health/ready':
          return send(res, 200, { status: 'UP', version: config.version });
        case 'GET /api/v1/info':
          return send(res, 200, { name: 'mapping-lab', version: config.version, commit: config.build?.commit, release: config.build?.release, web: !!serveStatic, node: process.version, targets: ['quarkus', 'spark', 'spark-sql'], rules: !!rules });
        case 'GET /api/v1/functions':
          return send(res, 200, Object.entries(FUNCTIONS).map(([name, f]) => ({ name, kind: f.kind, signature: f.signature, doc: f.doc })));
        case 'POST /api/v1/validate': {
          const body = await readRequest(req, config);
          const { spec, diagnostics } = parseSpec(body.spec, { copybooks: body.copybooks });
          const valid = !diagnostics.some((d) => d.severity === 'error');
          return send(res, 200, { valid, diagnostics, spec });
        }
        case 'POST /api/v1/run': {
          const body = await readRequest(req, config);
          const result = runSpec(body.spec, body.inputs, { maxRows: Math.min(body.maxRows ?? config.maxRows, config.maxRows), copybooks: body.copybooks });
          const payload = url.searchParams.get('evidence') === 'summary' ? summarize(result) : result;
          log(req, result.status, Date.now() - started);
          return send(res, result.status === 'INVALID' ? 422 : 200, payload);
        }
        case 'POST /api/v1/generate': {
          const target = (url.searchParams.get('target') ?? 'quarkus') as CodegenTarget;
          if (target !== 'quarkus' && target !== 'spark' && target !== 'spark-sql') throw new HttpError(400, 'target deve essere quarkus, spark o spark-sql');
          const body = await readRequest(req, config);
          const asData = (inputs: Record<string, InputPayload>): Record<string, InputData> =>
            Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, typeof v === 'string' ? v : { content: v.content, format: v.format ?? 'csv' }]));
          const run = (inputs: Record<string, InputPayload>) => runSpec(body.spec, inputs, { maxRows: Number.MAX_SAFE_INTEGER, copybooks: body.copybooks });
          const scenarios = (body.scenarios?.length ? body.scenarios : Object.keys(body.inputs).length ? [{ name: 'laboratorio', inputs: body.inputs }] : []).map((sc) => ({
            name: sc.name,
            inputs: asData(sc.inputs),
            expected: run(sc.inputs),
          }));
          let result;
          try {
            result = generate(target, body.spec, { ...body.options, scenarios, copybooks: body.copybooks });
          } catch (e) {
            throw new HttpError(422, e instanceof Error ? e.message : String(e));
          }
          const expected = scenarios[0]?.expected;
          if (url.searchParams.get('format') === 'json')
            return send(res, 200, { ...result, files: Object.fromEntries(Object.entries(result.files).map(([k, v]) => [k, typeof v === 'string' ? v : { base64: Buffer.from(v).toString('base64') }])) });
          const name = `${(expected?.key || parseSpec(body.spec).spec?.key || 'regola').replace(/[^A-Za-z0-9._-]+/g, '-')}-${target}`;
          const zip = zipFiles(result.files, name);
          res.writeHead(200, {
            'Content-Type': 'application/zip',
            'Content-Disposition': `attachment; filename="${name}.zip"`,
            'X-Codegen-Warnings': encodeURIComponent(JSON.stringify(result.warnings)),
            'Access-Control-Expose-Headers': 'Content-Disposition, X-Codegen-Warnings',
          });
          res.end(Buffer.from(zip));
          return;
        }
        default:
          if (serveStatic && !url.pathname.startsWith('/api/') && serveStatic(req, res, url.pathname)) return;
          throw new HttpError(404, `risorsa non trovata: ${route}`);
      }
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      return send(res, status, { error: e instanceof Error ? e.message : String(e) });
    }
  };
}

/** Versione compatta: esito, passi e quadrature, senza dati né evidenza riga per riga. */
export function summarize(r: RunResult) {
  return {
    status: r.status,
    key: r.key,
    version: r.version,
    startedAt: r.startedAt,
    durationMs: r.durationMs,
    diagnostics: r.diagnostics,
    errors: r.errors,
    steps: r.steps.map(({ groups: _g, removed: _r, snapshot: _s, ...s }) => s),
    targets: r.targets.map((t) => {
      // Uscita senza il contenuto (testo o byte): solo formato, record scritti ed errori di codifica.
      const { text: _t, base64: _b, copybookText: _c, ...output } = t.output;
      return { name: t.name, version: t.version, rows: t.data.total, rejected: t.rejected.length, reconcile: t.reconcile, policy: t.policy, output };
    }),
  };
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, `corpo della richiesta oltre ${Math.round(limit / 1024 / 1024)} MB`);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readRequest(req: IncomingMessage, config: AppConfig): Promise<RunRequest> {
  const type = req.headers['content-type'] ?? '';
  const raw = await readBody(req, config.maxBodyBytes);
  if (type.startsWith('multipart/form-data')) {
    const parts = parseMultipart(raw, type);
    const spec = parts.spec?.toString('utf8');
    if (!spec) throw new HttpError(400, 'campo "spec" mancante');
    const copybooks: Record<string, string> = {};
    const inputs: Record<string, InputPayload> = {};
    // I sorgenti host ricevono i byte così come sono (base64), gli altri il testo.
    const hostSources = new Set(parseSpec(spec).spec?.sources.filter((x) => x.kind === 'file' && x.type === 'host').map((x) => x.name) ?? []);
    for (const [k, v] of Object.entries(parts)) {
      if (k === 'spec' || k === 'maxRows') continue;
      if (k.startsWith('copybook:')) copybooks[k.slice(9)] = v.toString('utf8');
      else if (hostSources.has(k) && !looksLikeText(v)) inputs[k] = { content: v.toString('base64'), format: 'binary' };
      else inputs[k] = v.toString('utf8');
    }
    return { spec, inputs, copybooks, maxRows: parts.maxRows ? Number(parts.maxRows.toString()) : undefined };
  }
  if (type.includes('yaml') || type.startsWith('text/plain')) return { spec: raw.toString('utf8'), inputs: {}, copybooks: {} };
  let body: unknown;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new HttpError(400, 'JSON non valido');
  }
  const b = body as Partial<RunRequest>;
  if (typeof b?.spec !== 'string') throw new HttpError(400, 'campo "spec" (testo YAML) mancante');
  if (b.inputs != null && (typeof b.inputs !== 'object' || Array.isArray(b.inputs))) throw new HttpError(400, '"inputs" deve essere un oggetto { sorgente: csv }');
  const o = (b.options ?? {}) as Record<string, unknown>;
  const options = Object.fromEntries(['packageName', 'groupId', 'artifactId'].filter((k) => typeof o[k] === 'string').map((k) => [k, o[k] as string]));
  if (options.packageName && !/^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)*$/.test(options.packageName)) throw new HttpError(400, `package Java non valido: ${options.packageName}`);
  const copybooks = b.copybooks && typeof b.copybooks === 'object' && !Array.isArray(b.copybooks) ? Object.fromEntries(Object.entries(b.copybooks).filter(([, v]) => typeof v === 'string')) : {};
  const scenarios = Array.isArray(b.scenarios) ? b.scenarios.filter((x) => x && typeof x.name === 'string' && x.inputs && typeof x.inputs === 'object') : undefined;
  return { spec: b.spec, inputs: b.inputs ?? {}, copybooks, scenarios, maxRows: typeof b.maxRows === 'number' ? b.maxRows : undefined, options };
}

/** Un CSV di prova caricato per un sorgente host (testo stampabile) invece del dataset binario. */
function looksLikeText(b: Buffer): boolean {
  const sample = b.subarray(0, 512);
  if (!sample.length) return true;
  let printable = 0;
  for (const x of sample) if (x === 9 || x === 10 || x === 13 || (x >= 32 && x < 127)) printable++;
  return printable / sample.length > 0.95;
}

function send(res: ServerResponse, status: number, body?: unknown) {
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
}

function log(req: IncomingMessage, status: string, ms: number) {
  if (process.env.NODE_ENV === 'test') return;
  console.log(JSON.stringify({ at: new Date().toISOString(), method: req.method, path: req.url, outcome: status, ms }));
}
