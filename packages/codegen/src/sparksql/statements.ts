import type { SparkSqlEdit } from '@mapping-lab/spec-model';

/**
 * Istruzioni dello script Spark SQL e modifiche manuali.
 *
 * Ogni istruzione ha una chiave stabile: `view:<nome>` (CREATE … VIEW), `cache:<nome>` (CACHE LAZY TABLE),
 * `set:<chiave>` (SET), altrimenti `stmt:<n>`. Le modifiche fatte a mano nell'editor Spark SQL si salvano nello YAML
 * (blocco spark_sql) per chiave: l'istruzione modificata sostituisce quella generata, quelle nuove si aggiungono dopo
 * una chiave, quelle tolte si omettono. `base` è l'impronta dell'istruzione generata su cui si è lavorato: se lo YAML
 * la cambia, la modifica manuale va rivista.
 */
export interface SqlChunk {
  /** Righe di commento che precedono l'istruzione. */
  comment: string;
  /** L'istruzione senza `;` finale. */
  sql: string;
  key: string;
}

/** Divide un testo SQL in istruzioni (fuori da apici, backtick e commenti `--`). Il resto in fondo va in `tail`. */
export function splitSql(text: string): { chunks: SqlChunk[]; tail: string } {
  const chunks: SqlChunk[] = [];
  let i = 0;
  let start = 0;
  let quote: string | null = null;
  let n = 0;
  const push = (raw: string) => {
    const lines = raw.replace(/^\s*\n/, '').split('\n');
    let k = 0;
    while (k < lines.length && (/^\s*--/.test(lines[k]!) || lines[k]!.trim() === '')) k++;
    const comment = lines.slice(0, k).join('\n').replace(/\s+$/, '');
    const sql = lines.slice(k).join('\n').trim();
    if (!sql) return;
    chunks.push({ comment, sql, key: statementKey(sql, n++) });
  };
  while (i < text.length) {
    const c = text[i]!;
    if (quote) {
      if (c === '\\' && quote === "'") i++;
      else if (c === quote) quote = null;
    } else if (c === "'" || c === '`' || c === '"') quote = c;
    else if (c === '-' && text[i + 1] === '-') {
      const e = text.indexOf('\n', i);
      i = e === -1 ? text.length : e;
      continue;
    } else if (c === ';') {
      push(text.slice(start, i));
      start = i + 1;
    }
    i++;
  }
  return { chunks, tail: text.slice(start).replace(/^\s*\n/, '') };
}

export function statementKey(sql: string, n: number): string {
  const s = stripComments(sql).trim();
  let m = /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:GLOBAL\s+)?(?:TEMPORARY\s+)?VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?`?([\w.$-]+)`?/i.exec(s);
  if (m) return `view:${m[1]}`;
  m = /^CACHE\s+(?:LAZY\s+)?TABLE\s+`?([\w.$-]+)`?/i.exec(s);
  if (m) return `cache:${m[1]}`;
  m = /^SET\s+([\w.$-]+)\s*=/i.exec(s);
  if (m) return `set:${m[1]}`;
  return `stmt:${n}`;
}

function stripComments(sql: string): string {
  let out = '';
  let quote: string | null = null;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]!;
    if (quote) {
      out += c;
      if (c === '\\' && quote === "'") out += sql[++i] ?? '';
      else if (c === quote) quote = null;
    } else if (c === "'" || c === '`' || c === '"') {
      quote = c;
      out += c;
    } else if (c === '-' && sql[i + 1] === '-') {
      const e = sql.indexOf('\n', i);
      i = e === -1 ? sql.length : e - 1;
    } else out += c;
  }
  return out;
}

/** Forma canonica per confrontare due istruzioni: senza commenti, spazi ridotti (fuori dagli apici). */
export function normalizeSql(sql: string): string {
  const s = stripComments(sql);
  let out = '';
  let quote: string | null = null;
  let space = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      out += c;
      if (c === '\\' && quote === "'") out += s[++i] ?? '';
      else if (c === quote) quote = null;
      continue;
    }
    if (/\s/.test(c)) {
      space = true;
      continue;
    }
    if (space && out && !/[(,]$/.test(out) && c !== ')' && c !== ',') out += ' ';
    space = false;
    if (c === "'" || c === '`' || c === '"') quote = c;
    out += c;
  }
  return out.replace(/;$/, '').trim();
}

/** Impronta corta (FNV-1a, 8 cifre esadecimali) di un'istruzione normalizzata. */
export function sqlHash(sql: string): string {
  let h = 0x811c9dc5;
  const s = normalizeSql(sql);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export interface StatementInfo {
  key: string;
  comment: string;
  /** Istruzione generata dallo YAML. */
  generated: string;
  /** Istruzione nello script (generata o modificata a mano). */
  sql: string;
  origin: 'generated' | 'modified' | 'added' | 'removed';
  /** Modificata su una versione generata diversa da quella di adesso. */
  stale?: boolean;
  /** Impronta salvata con la modifica. */
  base?: string;
}

export const MANUAL = '-- ✎ modificata a mano (spark_sql nello YAML)';
export const ADDED = '-- ✎ aggiunta a mano (spark_sql nello YAML)';
export const REMOVED = '-- ✎ tolta a mano (spark_sql nello YAML):';

/** Applica le modifiche manuali al testo generato. */
export function applyEdits(text: string, edits: SparkSqlEdit[], warn: (w: string) => void = () => {}): { text: string; statements: StatementInfo[] } {
  const { chunks, tail } = splitSql(text);
  if (!edits.length) return { text, statements: chunks.map((c) => ({ key: c.key, comment: c.comment, generated: c.sql, sql: c.sql, origin: 'generated' })) };
  const byKey = new Map(edits.filter((e) => e.key).map((e) => [e.key!, e]));
  const keys = new Set(chunks.map((c) => c.key));
  const addedKeys = new Set(edits.filter((e) => e.after && e.sql).map((e, i) => statementKey(e.sql!, i)));
  const known = (k: string) => k === 'inizio' || keys.has(k) || addedKeys.has(k);
  for (const e of edits) {
    if (e.key && !keys.has(e.key)) warn(`modifica manuale di ${e.key}: l'istruzione non c'è più nello script generato (ignorata)`);
    if (e.after && !known(e.after)) warn(`istruzione aggiunta dopo ${e.after}: ${e.after} non c'è più (messa in fondo)`);
  }
  const done = new Set<SparkSqlEdit>();
  const statements: StatementInfo[] = [];
  const parts: string[] = [];
  const added = (after: string): void =>
    edits
      .filter((e) => e.after === after && e.sql && !done.has(e))
      .forEach((e) => {
        done.add(e);
        const key = statementKey(e.sql!, statements.length);
        statements.push({ key, comment: '', generated: '', sql: e.sql!.trim().replace(/;$/, ''), origin: 'added' });
        parts.push(`${ADDED}\n${e.sql!.trim().replace(/;$/, '')};`);
        if (!key.startsWith('stmt:')) added(key);
      });
  added('inizio');
  for (const c of chunks) {
    const e = byKey.get(c.key);
    if (e?.remove) {
      statements.push({ key: c.key, comment: c.comment, generated: c.sql, sql: '', origin: 'removed', ...(e.base ? { base: e.base } : {}) });
      parts.push(`${c.comment ? `${c.comment}\n` : ''}${REMOVED} ${c.key}`);
    } else if (e?.sql) {
      const stale = !!e.base && e.base !== sqlHash(c.sql);
      if (stale) warn(`${c.key} modificata a mano, ma nel frattempo lo YAML l'ha cambiata: rivedi la modifica (spark_sql)`);
      const sql = e.sql.trim().replace(/;$/, '');
      statements.push({ key: c.key, comment: c.comment, generated: c.sql, sql, origin: 'modified', stale, ...(e.base ? { base: e.base } : {}) });
      parts.push(`${c.comment ? `${c.comment}\n` : ''}${MANUAL}${stale ? ' · ⚠ lo YAML è cambiato dopo la modifica' : ''}\n${sql};`);
    } else {
      statements.push({ key: c.key, comment: c.comment, generated: c.sql, sql: c.sql, origin: 'generated' });
      parts.push(`${c.comment ? `${c.comment}\n` : ''}${c.sql};`);
    }
    added(c.key);
  }
  for (const e of edits) if (e.after && !known(e.after)) added(e.after);
  return { text: parts.join('\n\n') + '\n' + (tail.trim() ? `\n${tail.replace(/\s+$/, '')}\n` : ''), statements };
}

/**
 * Dal testo modificato nell'editor alle modifiche da salvare nello YAML, confrontandolo con lo script generato:
 * istruzioni cambiate, aggiunte (dopo quale chiave), tolte; i percorsi (SET mappinglab.input.*) vanno nei path.
 */
export function editsFromText(generated: StatementInfo[], draft: string): { edits: SparkSqlEdit[]; paths: Record<string, string>; changes: number } {
  const { chunks } = splitSql(draft);
  const gen = new Map(generated.filter((g) => g.origin !== 'added').map((g) => [g.key, g]));
  const already = new Set(generated.filter((g) => g.origin === 'added').map((g) => normalizeSql(g.sql)));
  const edits: SparkSqlEdit[] = [];
  const paths: Record<string, string> = {};
  const seen = new Set<string>();
  let prev = 'inizio';
  let changes = 0;
  for (const c of chunks) {
    const g = gen.get(c.key);
    if (g && !seen.has(c.key)) {
      seen.add(c.key);
      const m = /^set:mappinglab\.input\.(.+)$/.exec(c.key);
      if (m) {
        const v = stripComments(c.sql).replace(/^SET\s+[\w.$-]+\s*=\s*/i, '').trim();
        if (normalizeSql(c.sql) !== normalizeSql(g.generated)) {
          paths[m[1]!] = /^<.*>$/.test(v) ? '' : v;
          changes++;
        }
      } else if (g.origin === 'modified' && normalizeSql(c.sql) === normalizeSql(g.sql)) {
        // modifica già salvata e non toccata: resta com'è (con la sua impronta)
        edits.push({ key: c.key, sql: g.sql, ...(g.base ? { base: g.base } : {}) });
      } else if (normalizeSql(c.sql) !== normalizeSql(g.generated)) {
        edits.push({ key: c.key, sql: c.sql, base: sqlHash(g.generated) });
        changes++;
      }
    } else {
      edits.push({ after: prev, sql: c.sql });
      if (!already.has(normalizeSql(c.sql))) changes++;
    }
    prev = c.key;
  }
  for (const g of gen.values())
    if (!seen.has(g.key) && !g.key.startsWith('set:')) {
      edits.push({ key: g.key, remove: true, base: g.origin === 'removed' && g.base ? g.base : sqlHash(g.generated) });
      if (g.origin !== 'removed') changes++;
    }
  return { edits, paths, changes };
}
