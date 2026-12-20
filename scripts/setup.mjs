#!/usr/bin/env node
// Installazione guidata: node scripts/setup.mjs [--no-build] [--test] [--clean]
// Si può lanciare da qualunque cartella: lavora sempre nella cartella principale del progetto.
import { rmSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fail, MIN_NODE, nodeVersionOk, npm, ok, rel, ROOT, step, strayInstalls, warn } from './lib.mjs';

const args = new Set(process.argv.slice(2));
console.log(`Mapping Lab · installazione nella cartella ${ROOT}`);

step('1. Controlli');
if (!nodeVersionOk()) {
  fail(`Node.js ${process.versions.node}: serve ${MIN_NODE.join('.')} o successivo (consigliato 22 LTS, vedi .nvmrc).`);
  const how = {
    darwin: `  macOS, senza permessi di amministratore (nvm):
    curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
    apri un nuovo terminale, poi in questa cartella:  nvm install && nvm use
  macOS con Homebrew:  brew install node@22 && brew link --overwrite --force node@22`,
    win32: `  Windows:  winget install OpenJS.NodeJS.LTS   (oppure nvm-windows: nvm install 22 && nvm use 22)`,
    linux: `  Linux (nvm):  curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash, poi nvm install && nvm use`,
  }[process.platform] ?? '  https://nodejs.org (versione LTS)';
  console.log(`\nCome aggiornare:\n${how}
  Poi verifica con "node -v" e rilancia npm run setup.
  Senza Node: podman run --rm -p 8080:8080 ghcr.io/smarty1974/mapping-lab-app:latest (vedi README).`);
  process.exit(1);
}
ok(`Node.js ${process.versions.node}`);
const v = npm(['--version'], { capture: true });
if (v.code !== 0) {
  fail('npm non trovato nel PATH.');
  process.exit(1);
}
ok(`npm ${v.out}`);
const registry = npm(['config', 'get', 'registry'], { capture: true }).out;
ok(`registry npm: ${registry}${registry.includes('registry.npmjs.org') ? '' : ' (aziendale)'}`);

const stray = strayInstalls();
if (stray.length) {
  if (args.has('--clean')) {
    for (const p of stray) rmSync(p, { recursive: true, force: true });
    ok(`rimosse installazioni nelle sottocartelle: ${stray.map(rel).join(', ')}`);
  } else {
    warn(`trovate installazioni nelle sottocartelle (${stray.map(rel).join(', ')}).`);
    warn('  Non servono: le dipendenze vivono tutte in node_modules della cartella principale. Rilancia con --clean per toglierle.');
  }
}

step('2. Dipendenze (una sola installazione per tutto il progetto)');
const hasLock = existsSync(join(ROOT, 'package-lock.json'));
const install = npm(hasLock ? ['ci'] : ['install']);
if (install.code !== 0) {
  fail(`npm ${hasLock ? 'ci' : 'install'} non riuscito. Dietro un proxy aziendale controlla il file .npmrc (registry, cafile) e lancia "npm run doctor".`);
  process.exit(install.code);
}
ok(hasLock ? 'installate le versioni di package-lock.json' : 'dipendenze installate: ricordati di fare commit di package-lock.json');

if (!args.has('--no-build')) {
  step('3. Compilazione (web + API)');
  const b = npm(['run', 'build']);
  if (b.code !== 0) process.exit(b.code);
  ok('build completata: apps/web/dist e apps/api/dist');
}

if (args.has('--test')) {
  step('4. Test');
  const t = npm(['test']);
  if (t.code !== 0) process.exit(t.code);
  ok('test superati');
}

step('Fatto. Dalla cartella principale:');
console.log('  npm start      → app completa su http://localhost:8080 (interfaccia + API)');
console.log('  npm run dev    → sviluppo con ricaricamento: interfaccia su :5173, API su :8080');
console.log('  npm run doctor → diagnosi se qualcosa non va');
