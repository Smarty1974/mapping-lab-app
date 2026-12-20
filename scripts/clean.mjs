#!/usr/bin/env node
// Pulizia completa: node_modules, build e cache in tutte le cartelle. Poi: node scripts/setup.mjs
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { ok, rel, ROOT, WORKSPACES } from './lib.mjs';

const targets = [join(ROOT, 'node_modules'), join(ROOT, '.turbo')];
for (const w of WORKSPACES) for (const d of ['node_modules', 'dist', '.turbo', 'package-lock.json']) targets.push(join(ROOT, w, d));
for (const t of targets) rmSync(t, { recursive: true, force: true });
ok(`puliti: ${targets.map(rel).join(', ')}`);
