#!/usr/bin/env node
// Diagnosi dell'ambiente: node scripts/doctor.mjs (oppure npm run doctor)
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fail, MIN_NODE, nodeVersionOk, npm, ok, rel, ROOT, step, strayInstalls, warn, WORKSPACES } from './lib.mjs';

let problems = 0;
const bad = (s) => {
  problems++;
  fail(s);
};

console.log(`Mapping Lab · diagnosi (${ROOT})`);
if (process.env.INIT_CWD && realpathSync(process.env.INIT_CWD) !== realpathSync(ROOT))
  warn(`comando lanciato da ${process.env.INIT_CWD}: i comandi npm del progetto vanno lanciati dalla cartella principale.`);

step('Ambiente');
nodeVersionOk() ? ok(`Node.js ${process.versions.node}`) : bad(`Node.js ${process.versions.node}: serve ${MIN_NODE.join('.')}+`);
const v = npm(['--version'], { capture: true });
v.code === 0 ? ok(`npm ${v.out}`) : bad('npm non trovato');
const registry = npm(['config', 'get', 'registry'], { capture: true }).out;
ok(`registry: ${registry}`);
const proxy = ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy'].find((k) => process.env[k]);
if (proxy) ok(`proxy impostato (${proxy})`);
const cafile = npm(['config', 'get', 'cafile'], { capture: true }).out;
if (cafile && cafile !== 'null' && cafile !== 'undefined') existsSync(cafile) ? ok(`cafile: ${cafile}`) : bad(`cafile ${cafile} non esiste`);

step('Installazione');
if (!existsSync(join(ROOT, 'node_modules'))) bad('node_modules assente nella cartella principale: esegui "node scripts/setup.mjs" (o "npm install") qui.');
else {
  ok('node_modules nella cartella principale');
  for (const w of WORKSPACES) {
    const name = `@mapping-lab/${w.split('/')[1]}`;
    existsSync(join(ROOT, 'node_modules', name)) ? ok(`${name} collegato`) : bad(`${name} non collegato: rilancia npm install dalla cartella principale`);
  }
}
const stray = strayInstalls();
if (stray.length) warn(`installazioni nelle sottocartelle (non servono): ${stray.map(rel).join(', ')} — rimuovile con "node scripts/setup.mjs --clean"`);
existsSync(join(ROOT, 'package-lock.json')) ? ok('package-lock.json presente') : warn('package-lock.json assente: dopo il primo npm install fanne commit (build ripetibili, npm ci in Docker)');

step('Build');
existsSync(join(ROOT, 'apps/web/dist/index.html')) ? ok('interfaccia compilata (apps/web/dist)') : warn('interfaccia non compilata: npm run build');
existsSync(join(ROOT, 'apps/api/dist/server.cjs')) ? ok('API compilata (apps/api/dist/server.cjs)') : warn('API non compilata: npm run build');

step('Porte');
for (const port of [Number(process.env.PORT ?? 8080), 5173]) {
  const free = await new Promise((r) => {
    const s = createServer().once('error', () => r(false)).once('listening', () => s.close(() => r(true)));
    s.listen(port, '0.0.0.0');
  });
  free ? ok(`porta ${port} libera`) : warn(`porta ${port} occupata (un'altra istanza? usa PORT=<porta> per l'API)`);
}

step('Docker (facoltativo)');
const d = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8', shell: process.platform === 'win32' });
if (d.status === 0) ok(`Docker ${d.stdout.trim()}`);
else warn('Docker non disponibile o non avviato: serve solo per "npm run docker:up"');

console.log(problems ? `\n${problems} problemi da risolvere.` : '\nTutto in ordine.');
process.exit(problems ? 1 : 0);
