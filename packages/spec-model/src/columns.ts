import type { InputData, Spec } from './types';

/**
 * Colonne dei dati di prova di ciascun input file (intestazione CSV, chiavi del primo oggetto JSON):
 * servono al formato pipeline per copiare tutte le colonne di una sorgente (union, validate, …).
 */
export function inputColumns(spec: Spec | null, inputs: Record<string, InputData | undefined>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const s of spec?.sources ?? []) {
    if (s.kind !== 'file') continue;
    const v = inputs[s.name];
    if (v == null) continue;
    const text = typeof v === 'string' ? v : v.format === 'binary' ? '' : v.content;
    if (!text.trim()) continue;
    const t = text.replace(/^\uFEFF/, '');
    if (t.trimStart().startsWith('[') || (typeof v === 'object' && v.format === 'json')) {
      try {
        const rows = JSON.parse(t) as unknown;
        const first = Array.isArray(rows) ? rows.find((r) => r && typeof r === 'object') : null;
        if (first) out[s.name] = Object.keys(first as object);
      } catch {
        /* dati non validi: il motore lo segnala */
      }
      continue;
    }
    const line = t.split(/\r?\n/, 1)[0] ?? '';
    const sep = s.type === 'csv' ? s.separator : guess(line);
    out[s.name] = splitLine(line, sep).map((c) => c.trim());
  }
  return out;
}

function guess(line: string): string {
  let best = ',';
  let n = 0;
  for (const c of [',', ';', '|', '\t']) {
    const k = line.split(c).length - 1;
    if (k > n) {
      best = c;
      n = k;
    }
  }
  return best;
}

function splitLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}
