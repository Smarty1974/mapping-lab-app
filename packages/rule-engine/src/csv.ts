import type { Value } from '@mapping-lab/spec-model';

export interface Table {
  columns: string[];
  rows: Record<string, Value>[];
  warnings: string[];
}

/** Indovina il separatore dalla prima riga tra `,`, `;`, `|` e tab. */
export function detectSeparator(text: string): string {
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const candidates = [',', ';', '|', '\t'];
  let best = ',';
  let bestCount = 0;
  for (const c of candidates) {
    const n = first.split(c).length - 1;
    if (n > bestCount) {
      best = c;
      bestCount = n;
    }
  }
  return best;
}

/**
 * CSV secondo RFC 4180: campi tra virgolette, virgolette raddoppiate, a capo nei campi.
 * La prima riga è l'intestazione; le celle vuote diventano `null`.
 */
export function parseCsv(text: string, separator = ','): Table {
  const warnings: string[] = [];
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let quoted = false;
  let i = 0;
  const src = text.replace(/^\uFEFF/, '');
  const pushField = () => {
    record.push(field);
    field = '';
  };
  const pushRecord = () => {
    pushField();
    if (!(record.length === 1 && record[0] === '')) records.push(record);
    record = [];
  };
  while (i < src.length) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      field += c;
      i++;
      continue;
    }
    if (c === '"' && field === '') {
      quoted = true;
      i++;
    } else if (c === separator) {
      pushField();
      i++;
    } else if (c === '\n' || c === '\r') {
      pushRecord();
      i += c === '\r' && src[i + 1] === '\n' ? 2 : 1;
    } else {
      field += c;
      i++;
    }
  }
  if (quoted) warnings.push('virgolette non chiuse alla fine del file');
  if (field !== '' || record.length) pushRecord();

  const header = records.shift() ?? [];
  const columns = header.map((h, j) => h.trim() || `col_${j + 1}`);
  const dup = columns.filter((c, j) => columns.indexOf(c) !== j);
  if (dup.length) warnings.push(`colonne duplicate nell'intestazione: ${[...new Set(dup)].join(', ')}`);
  const rows = records.map((r, n) => {
    if (r.length !== columns.length) warnings.push(`riga ${n + 1}: ${r.length} campi invece di ${columns.length}`);
    const row: Record<string, Value> = {};
    columns.forEach((col, j) => {
      const v = r[j];
      row[col] = v == null || v === '' ? null : v;
    });
    return row;
  });
  return { columns, rows, warnings };
}

/** Array JSON di oggetti → tabella. */
export function parseJsonTable(text: string): Table {
  const data = JSON.parse(text) as unknown;
  if (!Array.isArray(data)) throw new Error('il JSON deve essere un array di oggetti');
  const columns: string[] = [];
  const rows = data.map((o) => {
    const row: Record<string, Value> = {};
    for (const [k, v] of Object.entries((o ?? {}) as Record<string, unknown>)) {
      if (!columns.includes(k)) columns.push(k);
      row[k] = v == null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? (v as Value) : JSON.stringify(v);
    }
    return row;
  });
  for (const r of rows) for (const c of columns) if (!(c in r)) r[c] = null;
  return { columns, rows, warnings: [] };
}

/** Serializza in CSV (per l'esportazione dei risultati). */
export function toCsv(columns: string[], rows: Record<string, Value>[], separator = ','): string {
  const esc = (v: Value) => {
    if (v == null) return '';
    const s = String(v);
    return s.includes(separator) || s.includes('"') || /[\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.map(esc).join(separator), ...rows.map((r) => columns.map((c) => esc(r[c] ?? null)).join(separator))].join('\n') + '\n';
}
