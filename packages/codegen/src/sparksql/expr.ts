import { FUNCTIONS, type Expr } from '@mapping-lab/spec-model';

/**
 * Tipo SQL noto del valore, per scegliere la traduzione più economica:
 * num = DECIMAL, bool = BOOLEAN, str = STRING (i valori letti dai file), any = tipo non noto.
 */
export type Kind = 'num' | 'bool' | 'str' | 'any';

export interface Sql {
  c: string;
  k: Kind;
  /** Letterale stringa: il testo (permette confronti senza conversioni). */
  lit?: string;
  /** Booleano mai null: non serve COALESCE. */
  nn?: boolean;
}

export interface SqlCtx {
  /** Colonna di una sorgente (`src.ns.campo`). */
  src(ns: string, field: string): Sql;
  /** Campo del target già calcolato. */
  tgt(field: string): Sql;
  /** Clausola OVER per le chiavi date (già tradotte); `ordered` per first/last. */
  over(keys: string[], ordered: boolean): string;
  warn(msg: string): void;
}

/** Decimale di lavoro: 20 cifre intere e 18 decimali, esatto come il laboratorio per somme e confronti. */
export const DEC = 'DECIMAL(38,18)';
/**
 * Operandi di * e /: con DECIMAL(19,9) il prodotto resta DECIMAL(38,17) senza perdita di scala
 * (con DECIMAL(38,18) Spark ridurrebbe il risultato a 6 decimali). Limite: 10 cifre intere.
 */
export const DEC_MUL = 'DECIMAL(19,9)';

export const q = (name: string) => '`' + name.replace(/`/g, '``') + '`';
export const sq = (s: string) => "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r') + "'";

const NUM_RE = /^[+-]?([0-9]+([.,][0-9]*)?|[.,][0-9]+)([eE][+-]?[0-9]+)?$/;
const numLit = (s: string) => {
  const t = s.trim();
  if (!NUM_RE.test(t)) return null;
  const n = Number(t.includes('.') ? t : t.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};
/** Letterale numerico SQL senza notazione esponenziale. */
export const sqlNum = (n: number) => {
  const s = String(n);
  if (!/e/i.test(s)) return s;
  return n.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 20 });
};

/** Testo del valore. */
export function str(x: Sql): string {
  if (x.k === 'str') return x.c;
  if (x.k === 'num') return fmtNum(x.c);
  return `CAST(${x.c} AS STRING)`;
}

/** Numero canonico come testo: "2.500" → "2.5", "3.000" → "3" (come il laboratorio). */
export function fmtNum(c: string): string {
  const s = `CAST(${c} AS STRING)`;
  // su una colonna: instr + TRIM (più veloce); su un'espressione: una sola valutazione con regexp_replace
  if (/^(\w+\.)?`[^`]+`$/.test(c)) return `CASE WHEN instr(${s}, '.') > 0 THEN TRIM(TRAILING '.' FROM TRIM(TRAILING '0' FROM ${s})) ELSE ${s} END`;
  return `regexp_replace(regexp_replace(${s}, '([.][0-9]*[1-9])0+$', '$1'), '[.]0*$', '')`;
}

/** Valore come DECIMAL, null se non è un numero (accetta la virgola decimale). Mai un errore, anche in ANSI. */
export function num(x: Sql): string {
  if (x.k === 'num') return x.c;
  if (x.k === 'bool') return `CAST(NULL AS ${DEC})`;
  if (x.lit !== undefined) {
    const n = numLit(x.lit);
    return n === null ? `CAST(NULL AS ${DEC})` : `CAST(${sqlNum(n)} AS ${DEC})`;
  }
  return `TRY_CAST(replace(${x.k === 'str' ? x.c : `CAST(${x.c} AS STRING)`}, ',', '.') AS ${DEC})`;
}

/** Verità come nel laboratorio: booleani, numeri ≠ 0, stringhe diverse da "", "0", "false"; null = falso. */
export function truthy(x: Sql): string {
  if (x.k === 'bool' && x.nn) return x.c;
  if (x.k === 'bool') return `COALESCE(${x.c}, false)`;
  if (x.k === 'num') return `COALESCE(${x.c} <> 0, false)`;
  return `COALESCE(lower(trim(${x.k === 'str' ? x.c : `CAST(${x.c} AS STRING)`})) NOT IN ('false', '0', ''), false)`;
}

/** Chiave di join, gruppo o distinct: i numeri si confrontano per valore ("01025" = "1025"), il resto come testo. */
export function key(x: Sql): string {
  if (x.k === 'bool') return `CAST(${x.c} AS STRING)`;
  if (x.k === 'num') return `CAST(CAST(${x.c} AS DOUBLE) AS STRING)`;
  const s = x.k === 'str' ? x.c : `CAST(${x.c} AS STRING)`;
  return `COALESCE(CAST(TRY_CAST(replace(${s}, ',', '.') AS DOUBLE) AS STRING), ${s})`;
}

/** Uguaglianza del laboratorio: null = null vero, null = x falso; numerica se entrambi sono numeri. */
export function eq(l: Sql, r: Sql): string {
  if (l.c === 'NULL' || r.c === 'NULL') return `(${(l.c === 'NULL' ? r : l).c} IS NULL)`;
  if (l.k === 'bool' && r.k === 'bool') return `(${l.c} <=> ${r.c})`;
  const lit = l.lit !== undefined ? l : r.lit !== undefined ? r : null;
  const other = lit === l ? r : l;
  if (lit && other.lit === undefined) {
    const n = numLit(lit.lit!);
    // confronto con una costante: per valore se è un numero, altrimenti come testo
    return n !== null ? `COALESCE(${num(other)} = ${sqlNum(n)}, false)` : `COALESCE(${str(other)} = ${lit.c}, false)`;
  }
  if (l.k === 'num' && r.k === 'num') return `(${l.c} <=> ${r.c})`;
  if (l.k === 'num' || r.k === 'num') {
    const [n, o] = l.k === 'num' ? [l, r] : [r, l];
    return `((${n.c} IS NULL AND ${o.c} IS NULL) OR COALESCE(${n.c} = ${num(o)}, false))`;
  }
  const nl = num(l);
  const nr = num(r);
  return `((${l.c} IS NULL AND ${r.c} IS NULL) OR COALESCE(CASE WHEN ${nl} IS NOT NULL AND ${nr} IS NOT NULL THEN ${nl} = ${nr} ELSE ${str(l)} = ${str(r)} END, false))`;
}

/** <, <=, >, >=: numerico se entrambi sono numeri, altrimenti testuale; con un null è falso. */
export function cmp(op: string, l: Sql, r: Sql): string {
  const numeric = l.k === 'num' || r.k === 'num' || (l.lit !== undefined && numLit(l.lit) !== null) || (r.lit !== undefined && numLit(r.lit) !== null);
  if (numeric) return `COALESCE(${num(l)} ${op} ${num(r)}, false)`;
  const nl = num(l);
  const nr = num(r);
  return `COALESCE(CASE WHEN ${nl} IS NOT NULL AND ${nr} IS NOT NULL THEN ${nl} ${op} ${nr} ELSE ${str(l)} ${op} ${str(r)} END, false)`;
}

/** Aggregato SQL; `over` = clausola OVER (window) o null (GROUP BY / dataset intero). */
export function aggSql(name: string, arg: Sql | null, over: ((ordered: boolean) => string) | null): Sql {
  const w = (c: string, ordered = false) => (over ? `${c} ${over(ordered)}` : c);
  switch (name) {
    case 'count':
      return { c: w(arg ? `count(${arg.c})` : 'count(*)'), k: 'num' };
    case 'count_distinct':
      return { c: over ? `coalesce(size(collect_set(${key(arg!)}) ${over(false)}), 0)` : `count(DISTINCT ${key(arg!)})`, k: 'num' };
    case 'sum':
    case 'avg':
      return { c: w(`${name}(${num(arg!)})`), k: 'num' };
    case 'min':
    case 'max': {
      // numerico se ci sono numeri, altrimenti testuale (come il laboratorio)
      const n = w(`${name}(${num(arg!)})`);
      return { c: `CASE WHEN ${n} IS NOT NULL THEN ${fmtNum(n)} ELSE ${w(`${name}(${str(arg!)})`)} END`, k: 'str' };
    }
    case 'first':
    case 'last':
      return { c: w(`${name}(${arg!.c})`, true), k: arg!.k };
  }
  throw new Error(`aggregato ${name} non supportato`);
}

/** Traduce un'espressione della regola in SQL Spark, senza UDF (salvo le funzioni PIC). */
export function toSql(e: Expr, ctx: SqlCtx): Sql {
  switch (e.type) {
    case 'lit':
      if (e.value === null) return { c: 'NULL', k: 'any' };
      if (typeof e.value === 'string') return { c: sq(e.value), k: 'str', lit: e.value };
      if (typeof e.value === 'number') return { c: `CAST(${sqlNum(e.value)} AS ${DEC})`, k: 'num' };
      return { c: e.value ? 'true' : 'false', k: 'bool' };
    case 'ref': {
      const p = e.path;
      if (p[p.length - 1] === '$rows') return { c: '1', k: 'num' };
      if (p[0] === 'src') return ctx.src(p[1]!, p[2]!);
      return ctx.tgt(p[0] === 'tgt' || p[0] === 'rej' ? p[1]! : p[0]!);
    }
    case 'unary': {
      const a = toSql(e.arg, ctx);
      return e.op === 'not' ? { c: `(NOT ${truthy(a)})`, k: 'bool', nn: true } : { c: `TRY_CAST(try_subtract(0, ${num(a)}) AS ${DEC})`, k: 'num' };
    }
    case 'bin': {
      const l = toSql(e.left, ctx);
      const r = toSql(e.right, ctx);
      switch (e.op) {
        case 'and':
          return { c: `(${truthy(l)} AND ${truthy(r)})`, k: 'bool', nn: true };
        case 'or':
          return { c: `(${truthy(l)} OR ${truthy(r)})`, k: 'bool', nn: true };
        case '=':
          return { c: eq(l, r), k: 'bool', nn: true };
        case '!=':
          return { c: `(NOT ${eq(l, r)})`, k: 'bool', nn: true };
        case '<':
        case '<=':
        case '>':
        case '>=':
          return { c: cmp(e.op, l, r), k: 'bool', nn: true };
        // try_* e TRY_CAST: null invece di un errore anche con ANSI acceso (overflow, divisione per zero)
        case '+':
          return { c: `TRY_CAST(try_add(${num(l)}, ${num(r)}) AS ${DEC})`, k: 'num' };
        case '-':
          return { c: `TRY_CAST(try_subtract(${num(l)}, ${num(r)}) AS ${DEC})`, k: 'num' };
        case '*':
          return { c: `TRY_CAST(try_multiply(TRY_CAST(${num(l)} AS ${DEC_MUL}), TRY_CAST(${num(r)} AS ${DEC_MUL})) AS ${DEC})`, k: 'num' };
        case '/':
          return { c: `TRY_CAST(try_divide(TRY_CAST(${num(l)} AS ${DEC_MUL}), TRY_CAST(${num(r)} AS ${DEC_MUL})) AS ${DEC})`, k: 'num' };
        case '%': {
          const d = num(r);
          return { c: `CASE WHEN ${d} = 0 THEN NULL ELSE TRY_CAST(${num(l)} % ${d} AS ${DEC}) END`, k: 'num' };
        }
      }
      throw new Error(`operatore ${(e as { op: string }).op} non supportato`);
    }
    case 'call':
      return call(e, ctx);
  }
}

function call(e: Extract<Expr, { type: 'call' }>, ctx: SqlCtx): Sql {
  const info = FUNCTIONS[e.name];
  if (info?.kind === 'window') {
    const agg = e.args[0] as Extract<Expr, { type: 'call' }>;
    const grp = e.args[1] as Extract<Expr, { type: 'call' }> | undefined;
    const keys = (grp?.args ?? []).map((g) => key(toSql(g, ctx)));
    const arg = agg.args[0]!;
    const isRows = arg.type === 'ref' && arg.path[arg.path.length - 1] === '$rows';
    return aggSql(agg.name, isRows ? null : toSql(arg, ctx), (ordered) => ctx.over(keys, ordered));
  }
  if (info?.kind === 'aggregate') throw new Error(`aggregato ${e.name} fuori da window`);
  const a = e.args.map((x) => toSql(x, ctx));
  const [x, y, z] = a;
  switch (e.name) {
    case 'map':
    case 'fixed':
      return x!;
    case 'condition': {
      const same = y!.k === z!.k && y!.k !== 'any';
      return { c: `CASE WHEN ${truthy(x!)} THEN ${same ? y!.c : str(y!)} ELSE ${same ? z!.c : str(z!)} END`, k: same ? y!.k : 'str', nn: same && !!y!.nn && !!z!.nn };
    }
    case 'lower':
    case 'upper':
    case 'trim':
      return { c: `${e.name}(${str(x!)})`, k: 'str' };
    case 'concat':
      return { c: `concat(${a.map((v) => (v.lit !== undefined ? v.c : `COALESCE(${str(v)}, '')`)).join(', ')})`, k: 'str' };
    case 'substr': {
      const start = e.args[1]!.type === 'lit' && typeof (e.args[1] as { value: unknown }).value === 'number' ? String(Math.max(1, Math.trunc((e.args[1] as { value: number }).value))) : `GREATEST(CAST(${num(y!)} AS INT), 1)`;
      if (!z) return { c: `substring(${str(x!)}, ${start})`, k: 'str' };
      const len = e.args[2]!.type === 'lit' && typeof (e.args[2] as { value: unknown }).value === 'number' ? String(Math.trunc((e.args[2] as { value: number }).value)) : `CAST(${num(z)} AS INT)`;
      return { c: `substring(${str(x!)}, ${start}, ${len})`, k: 'str' };
    }
    case 'replace':
      return { c: `replace(${str(x!)}, ${str(y!)}, ${str(z!)})`, k: 'str' };
    case 'coalesce': {
      const same = a.every((v) => v.k === a[0]!.k) && a[0]!.k !== 'any';
      return { c: `coalesce(${a.map((v) => (same ? v.c : str(v))).join(', ')})`, k: same ? a[0]!.k : 'str' };
    }
    case 'to_number':
      return { c: num(x!), k: 'num' };
    case 'to_string':
      return { c: str(x!), k: 'str' };
    case 'round': {
      const d = e.args[1];
      let digits = 0;
      if (d && d.type === 'lit' && typeof d.value === 'number') digits = Math.trunc(d.value);
      else if (d) ctx.warn('round(): in Spark SQL i decimali devono essere un numero costante, uso 0');
      return { c: `round(${num(x!)}, ${digits})`, k: 'num' };
    }
    case 'abs':
      return { c: `abs(${num(x!)})`, k: 'num' };
    case 'len':
      return { c: `CAST(length(${str(x!)}) AS ${DEC})`, k: 'num' };
    case 'not_null':
      return { c: `(${x!.c} IS NOT NULL)`, k: 'bool', nn: true };
    case 'is_null':
      return { c: `(${x!.c} IS NULL)`, k: 'bool', nn: true };
    case 'not_empty':
      return { c: `COALESCE(trim(${str(x!)}) <> '', false)`, k: 'bool', nn: true };
    case 'is_number':
      return { c: `(${num(x!)} IS NOT NULL)`, k: 'bool', nn: true };
    case 'in':
      return { c: `(${a.slice(1).map((v) => eq(x!, v)).join(' OR ')})`, k: 'bool', nn: true };
    case 'matches': {
      const re = e.args[1];
      if (!(re && re.type === 'lit' && typeof re.value === 'string')) {
        ctx.warn('matches(): in Spark SQL l’espressione regolare deve essere una stringa costante');
        return { c: 'false', k: 'bool' };
      }
      return { c: `COALESCE(${str(x!)} RLIKE ${sq(re.value)}, false)`, k: 'bool', nn: true };
    }
    case 'between':
      return { c: `(${cmp('>=', x!, y!)} AND ${cmp('<=', x!, z!)})`, k: 'bool', nn: true };
    case 'pic':
    case 'round_pic':
    case 'implied':
    case 'fits_pic': {
      const p = e.args[1];
      if (!(p && p.type === 'lit' && typeof p.value === 'string')) throw new Error(`${e.name}: la PIC deve essere una stringa costante`);
      ctx.warn(`${e.name}(): calcolata con una UDF Java (ml_${e.name}): esatta come il laboratorio, ma più lenta delle funzioni native`);
      const xs = x!.k === 'num' ? fmtNum(x!.c) : str(x!);
      return { c: `ml_${e.name}(${xs}, ${sq(p.value)})`, k: e.name === 'fits_pic' ? 'bool' : 'str' };
    }
  }
  throw new Error(`funzione ${e.name} non traducibile in Spark SQL`);
}
