import { existsSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.map']);

interface Cached {
  body: Buffer;
  gzip?: Buffer;
  mtime: number;
}

/** Trova la cartella della web app compilata, se c'è: prima WEB_DIR, poi le posizioni note. */
export function findWebDir(entryDir: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.SERVE_WEB === 'false') return null;
  const candidates = env.WEB_DIR ? [env.WEB_DIR] : [join(entryDir, 'public'), join(entryDir, '..', '..', 'web', 'dist')];
  for (const c of candidates) {
    const dir = resolve(c);
    if (existsSync(join(dir, 'index.html'))) return dir;
  }
  return null;
}

/**
 * Serve la web app (build di Vite) dalla stessa origine dell'API.
 * I file in /assets hanno un hash nel nome: si possono tenere in cache per sempre.
 * Ogni percorso sconosciuto restituisce index.html (navigazione lato client).
 */
export function createStatic(root: string) {
  const cache = new Map<string, Cached>();

  const load = (file: string): Cached | null => {
    let st;
    try {
      st = statSync(file);
    } catch {
      return null;
    }
    if (!st.isFile()) return null;
    const hit = cache.get(file);
    if (hit && hit.mtime === st.mtimeMs) return hit;
    const body = readFileSync(file);
    const entry: Cached = { body, mtime: st.mtimeMs, gzip: COMPRESSIBLE.has(extname(file)) && body.length > 1024 ? gzipSync(body) : undefined };
    cache.set(file, entry);
    return entry;
  };

  return function serve(req: IncomingMessage, res: ServerResponse, pathname: string): boolean {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    let rel: string;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      return false;
    }
    // Niente percorsi fuori dalla cartella (../, caratteri nulli).
    if (rel.includes('\0')) return false;
    let file = normalize(join(root, rel));
    if (file !== root && !file.startsWith(root + sep)) return false;
    let entry = rel.endsWith('/') ? null : load(file);
    let isIndex = false;
    if (!entry) {
      // File mancante con estensione (es. /assets/vecchio.js): 404 vero, non la pagina.
      if (extname(rel) && !rel.endsWith('.html')) return false;
      file = join(root, 'index.html');
      entry = load(file);
      isIndex = true;
      if (!entry) return false;
    }
    const ext = extname(file);
    const immutable = !isIndex && rel.startsWith('/assets/');
    const headers: Record<string, string> = {
      'Content-Type': TYPES[ext] ?? 'application/octet-stream',
      'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      'Last-Modified': new Date(entry.mtime).toUTCString(),
      Vary: 'Accept-Encoding',
    };
    if (!immutable && req.headers['if-modified-since'] && new Date(req.headers['if-modified-since']).getTime() >= Math.floor(entry.mtime / 1000) * 1000) {
      res.writeHead(304, headers).end();
      return true;
    }
    const gzip = entry.gzip && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
    const body = gzip ? entry.gzip! : entry.body;
    if (gzip) headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = String(body.length);
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
    return true;
  };
}
