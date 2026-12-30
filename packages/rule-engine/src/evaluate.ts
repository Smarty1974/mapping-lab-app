import { addDec, divDec, fitsPic, formatDecimal, implied, modDec, mulDec, parseDecimal, PicError, toPic } from '@mapping-lab/cobol';
import { FUNCTIONS, type Expr, type Value } from '@mapping-lab/spec-model';
import { compare, equals, fmt, isNumeric, keyOf, toNum, toStr, truthy } from './values';

export type CallExpr = Extract<Expr, { type: 'call' }>;

export interface EvalContext {
  /** Riga sorgente: namespace → campi; `null` = lato vuoto di una outer join. */
  src: Record<string, Record<string, Value> | null>;
  /** Campi target già calcolati per la riga. */
  tgt: Record<string, Value>;
  /** Colonne note per namespace: serve a distinguere "valore null" da "colonna inesistente". */
  columns?: Record<string, Set<string>>;
  /** Valori già calcolati delle window per questa riga. */
  windows?: Map<Expr, Value>;
  /** Calcolo degli aggregati in contesto dataset (reconcile, reduce). */
  aggregate?: (call: CallExpr) => Value;
  /** Registra ogni valore letto: costruisce l'evidenza dei campi. */
  record?: (ref: string, value: Value) => void;
  onMissingColumn?: (ref: string) => void;
}

export class EvalError extends Error {}

export function evaluate(e: Expr, ctx: EvalContext): Value {
  switch (e.type) {
    case 'lit':
      return e.value;
    case 'ref':
      return resolveRef(e.path, ctx);
    case 'unary': {
      const v = evaluate(e.arg, ctx);
      if (e.op === 'not') return !truthy(v);
      const d = parseDecimal(toNum(v) === null ? null : v);
      return d ? formatDecimal({ unscaled: -d.unscaled, scale: d.scale }) : null;
    }
    case 'bin':
      return evalBinary(e, ctx);
    case 'call':
      return evalCall(e, ctx);
  }
}

function resolveRef(path: string[], ctx: EvalContext): Value {
  const ref = path.join('.');
  if (path[path.length - 1] === '$rows') throw new EvalError('$rows è ammesso solo dentro un aggregato');
  let v: Value = null;
  if (path[0] === 'src') {
    const ns = path[1]!;
    const field = path[2]!;
    const row = ctx.src[ns];
    if (row !== undefined && row !== null) {
      if (field in row) v = row[field] ?? null;
      else if (!ctx.columns?.[ns] || !ctx.columns[ns]!.has(field)) ctx.onMissingColumn?.(ref);
    } else if (row === undefined) throw new EvalError(`sorgente "${ns}" non disponibile qui`);
  } else {
    const field = path[0] === 'tgt' ? path[1]! : path[0]!;
    v = ctx.tgt[field] ?? null;
  }
  ctx.record?.(ref, v);
  return v;
}

function evalBinary(e: Extract<Expr, { type: 'bin' }>, ctx: EvalContext): Value {
  if (e.op === 'and') return truthy(evaluate(e.left, ctx)) && truthy(evaluate(e.right, ctx));
  if (e.op === 'or') return truthy(evaluate(e.left, ctx)) || truthy(evaluate(e.right, ctx));
  const a = evaluate(e.left, ctx);
  const b = evaluate(e.right, ctx);
  switch (e.op) {
    case '=':
      return equals(a, b);
    case '!=':
      return !equals(a, b);
    case '<':
    case '<=':
    case '>':
    case '>=': {
      const c = compare(a, b);
      if (c === null) return false;
      return e.op === '<' ? c < 0 : e.op === '<=' ? c <= 0 : e.op === '>' ? c > 0 : c >= 0;
    }
    case '+': {
      // Aritmetica decimale esatta: 0.1 + 0.2 = 0.3, gli importi non perdono centesimi.
      const da = parseDecimal(toNum(a) === null ? null : a);
      const db = parseDecimal(toNum(b) === null ? null : b);
      if (da && db) return formatDecimal(addDec(da, db));
      if (a == null || b == null) return null;
      return toStr(a) + toStr(b);
    }
    default: {
      const da = parseDecimal(toNum(a) === null ? null : a);
      const db = parseDecimal(toNum(b) === null ? null : b);
      if (!da || !db) return null;
      if (e.op === '-') return formatDecimal(addDec(da, db, -1n));
      if (e.op === '*') return formatDecimal(mulDec(da, db));
      const r = e.op === '/' ? divDec(da, db) : modDec(da, db);
      if (!r) throw new EvalError(`divisione per zero (${fmt(a)} ${e.op} ${fmt(b)})`);
      return formatDecimal(r);
    }
  }
}

function evalCall(e: CallExpr, ctx: EvalContext): Value {
  const info = FUNCTIONS[e.name];
  if (!info) throw new EvalError(`funzione "${e.name}" sconosciuta`);
  if (info.kind === 'window') {
    if (!ctx.windows?.has(e)) throw new EvalError('window() non calcolabile in questo punto');
    const v = ctx.windows.get(e) ?? null;
    return v;
  }
  if (info.kind === 'aggregate') {
    if (!ctx.aggregate) throw new EvalError(`"${e.name}" è un aggregato: usalo in window() o reconcile`);
    return ctx.aggregate(e);
  }
  if (info.kind === 'group') throw new EvalError('group_by() si usa solo dentro window()');
  if (e.name === 'condition') {
    return truthy(evaluate(e.args[0]!, ctx)) ? evaluate(e.args[1]!, ctx) : evaluate(e.args[2]!, ctx);
  }
  if (e.name === 'coalesce') {
    for (const a of e.args) {
      const v = evaluate(a, ctx);
      if (v != null) return v;
    }
    return null;
  }
  const args = e.args.map((a) => evaluate(a, ctx));
  const [x, y, z] = args as [Value, Value, Value];
  switch (e.name) {
    case 'map':
    case 'fixed':
      return x;
    case 'lower':
      return x == null ? null : toStr(x).toLowerCase();
    case 'upper':
      return x == null ? null : toStr(x).toUpperCase();
    case 'trim':
      return x == null ? null : toStr(x).trim();
    case 'concat':
      return args.map(toStr).join('');
    case 'substr': {
      if (x == null) return null;
      const start = Math.max(0, (toNum(y) ?? 1) - 1);
      const len = z == null ? undefined : (toNum(z) ?? 0);
      return toStr(x).substr(start, len);
    }
    case 'replace':
      return x == null ? null : toStr(x).split(toStr(y)).join(toStr(z));
    case 'to_number':
      return toNum(x);
    case 'to_string':
      return x == null ? null : toStr(x);
    case 'round': {
      const n = toNum(x);
      if (n === null) return null;
      const d = toNum(y) ?? 0;
      const f = 10 ** d;
      return Math.round(n * f) / f;
    }
    case 'abs': {
      const n = toNum(x);
      return n === null ? null : Math.abs(n);
    }
    case 'add_days':
      return addDays(x, y);
    case 'len':
      return x == null ? null : toStr(x).length;
    case 'not_null':
      return x != null;
    case 'is_null':
      return x == null;
    case 'not_empty':
      return x != null && toStr(x).trim() !== '';
    case 'is_number':
      return isNumeric(x);
    case 'in':
      return args.slice(1).some((v) => equals(x, v));
    case 'matches':
      if (x == null) return false;
      try {
        return new RegExp(toStr(y)).test(toStr(x));
      } catch {
        throw new EvalError(`espressione regolare non valida: ${toStr(y)}`);
      }
    case 'pic':
    case 'round_pic':
    case 'implied':
    case 'fits_pic':
      try {
        if (e.name === 'fits_pic') return fitsPic(x, toStr(y));
        if (e.name === 'implied') return implied(x, toStr(y));
        return toPic(x, toStr(y), e.name === 'round_pic' ? 'round' : 'truncate');
      } catch (err) {
        if (err instanceof PicError) throw new EvalError(err.message);
        throw new EvalError(`${e.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    case 'between': {
      const lo = compare(x, y);
      const hi = compare(x, z);
      return lo !== null && hi !== null && lo >= 0 && hi <= 0;
    }
  }
  throw new EvalError(`funzione "${e.name}" non implementata`);
}

/** Aggrega i valori di un gruppo. `rowCount` serve a count($rows). */
export function aggregateValues(name: string, values: Value[], rowCount: number, countRows: boolean): Value {
  const present = values.filter((v) => v != null);
  switch (name) {
    case 'count':
      return countRows ? rowCount : present.length;
    case 'count_distinct':
      return new Set(present.map(keyOf)).size;
    case 'sum':
    case 'avg': {
      const nums = present.map((v) => parseDecimal(toNum(v) === null ? null : v)).filter((d): d is NonNullable<typeof d> => d !== null);
      if (!nums.length) return null;
      const total = nums.reduce((acc, d) => addDec(acc, d), { unscaled: 0n, scale: 0 });
      if (name === 'sum') return formatDecimal(total);
      return formatDecimal(divDec(total, { unscaled: BigInt(nums.length), scale: 0 })!);
    }
    case 'min':
    case 'max': {
      let best: Value = null;
      for (const v of present) {
        const c = best == null ? null : compare(v, best);
        if (best == null || (c !== null && (name === 'min' ? c < 0 : c > 0))) best = v;
      }
      return best;
    }
    case 'first':
      return values[0] ?? null;
    case 'last':
      return values[values.length - 1] ?? null;
  }
  throw new EvalError(`aggregato "${name}" sconosciuto`);
}

/** Vero se l'argomento dell'aggregato è `$rows` (o `src.x.$rows`, `tgt.$rows`). */
export function isRowsArg(e: Expr | undefined): boolean {
  return !!e && e.type === 'ref' && e.path[e.path.length - 1] === '$rows';
}

/** add_days: data AAAA-MM-GG ± n giorni; 9999-12-31 resta "per sempre"; input non valido = null. */
export function addDays(x: Value, n: Value): Value {
  if (x == null) return null;
  const d = toStr(x).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  const k = toNum(n);
  if (!m || k === null) return null;
  if (d === '9999-12-31') return d;
  const y = +m[1]!, mo = +m[2]!, dd = +m[3]!;
  const back = new Date(0);
  back.setUTCFullYear(y, mo - 1, dd);
  const t = back.getTime();
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== dd) return null;
  const r = new Date(t + Math.trunc(k) * 86400000);
  const yy = r.getUTCFullYear();
  if (yy < 1 || yy > 9999) return null;
  return `${String(yy).padStart(4, '0')}-${String(r.getUTCMonth() + 1).padStart(2, '0')}-${String(r.getUTCDate()).padStart(2, '0')}`;
}
