// Funzioni comuni agli script di progetto: nessuna dipendenza, funzionano su Windows, macOS e Linux.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Cartella principale del progetto, ovunque venga lanciato lo script. */
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const WORKSPACES = ['apps/web', 'apps/api', 'packages/cobol', 'packages/spec-model', 'packages/rule-engine', 'packages/codegen', 'packages/tsconfig'];
export const MIN_NODE = [20, 19];

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
export const ok = (s) => console.log(`${paint(32, '✔')} ${s}`);
export const warn = (s) => console.log(`${paint(33, '!')} ${s}`);
export const fail = (s) => console.log(`${paint(31, '✘')} ${s}`);
export const step = (s) => console.log(`\n${paint(1, s)}`);
export const rel = (p) => relative(ROOT, p) || '.';

export function nodeVersionOk() {
  const [maj, min] = process.versions.node.split('.').map(Number);
  return maj > MIN_NODE[0] || (maj === MIN_NODE[0] && min >= MIN_NODE[1]);
}

/** Esegue npm (npm.cmd su Windows) nella cartella principale. */
export function npm(args, { capture = false } = {}) {
  const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
    cwd: ROOT,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  return { code: r.status ?? 1, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

/** node_modules o package-lock.json nelle sottocartelle: segno di un npm install lanciato nel posto sbagliato. */
export function strayInstalls() {
  const found = [];
  for (const w of WORKSPACES) {
    for (const name of ['node_modules', 'package-lock.json']) {
      const p = join(ROOT, w, name);
      if (!existsSync(p)) continue;
      // npm può creare node_modules/.bin o pacchetti con versioni diverse dentro un workspace: si segnalano solo se pieni.
      if (name === 'node_modules' && readdirSync(p).filter((x) => x !== '.bin' && x !== '.vite').length === 0) continue;
      found.push(p);
    }
  }
  return found;
}
