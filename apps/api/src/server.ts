import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { createApp, defaultConfig } from './app';
import { findWebDir } from './static';

// Cartella dello script avviato: dist/ (build) o src/ (sviluppo con tsx).
const entryDir = dirname(resolve(process.argv[1] ?? '.'));
const webDir = findWebDir(entryDir);
const config = defaultConfig(webDir);
const port = Number(process.env.PORT ?? 8080);
const host = process.env.HOST ?? '0.0.0.0';
const server = createServer(createApp(config));
server.keepAliveTimeout = 65_000;

server.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EADDRINUSE') console.error(`La porta ${port} è già occupata: chiudi l'altro processo o avvia con PORT=<altra porta>.`);
  else console.error(e);
  process.exit(1);
});

server.listen(port, host, () => {
  console.log(`Mapping Lab ${config.version} in ascolto su http://localhost:${port}`);
  console.log(webDir ? `  interfaccia web: http://localhost:${port}/  (da ${webDir})` : '  solo API: interfaccia web non trovata (compilala con "npm run build" dalla cartella principale, o imposta WEB_DIR)');
  console.log(`  API: http://localhost:${port}/api/v1  ·  health: http://localhost:${port}/health`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    console.log(`${signal}: chiusura in corso`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
