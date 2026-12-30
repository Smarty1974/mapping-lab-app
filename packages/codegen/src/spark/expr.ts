import { FUNCTIONS, type Expr } from '@mapping-lab/spec-model';
import { jnum, jstr } from '../java';

/** Tipo noto staticamente del valore: guida i cast (i CSV arrivano come stringhe). */
export type Kind = 'num' | 'bool' | 'str' | 'any';

export interface SparkCode {
  c: string;
  k: Kind;
}

export interface SparkCtx {
  src(ns: string, field: string): string;
  tgt(field: string): string;
  /** Codice della window per le chiavi date, es. `S.w(col("x"))`. */
  window(keys: string[]): string;
  warn(msg: string): void;
}

const num = (x: SparkCode) => (x.k === 'num' ? x.c : `S.num(${x.c})`);
const str = (x: SparkCode) => (x.k === 'str' ? x.c : `${x.c}.cast("string")`);
/** Verità secondo il motore: booleani, numeri ≠ 0, "true"/"false". */
export const truthy = (x: SparkCode) => (x.k === 'bool' ? `coalesce(${x.c}, lit(false))` : x.k === 'num' ? `coalesce(${x.c}.notEqual(lit(0.0)), lit(false))` : `S.truthy(${x.c})`);

/** Uguaglianza del motore: null = null è vero, null = x è falso; numerica se un lato è numerico. */
function eq(l: SparkCode, r: SparkCode): string {
  if (l.k === 'num' || r.k === 'num') return `S.eqNum(${l.c}, ${r.c})`;
  if (l.k === 'bool' && r.k === 'bool') return `${l.c}.eqNullSafe(${r.c})`;
  return `S.eqAny(${l.c}, ${r.c})`;
}

function cmp(op: string, l: SparkCode, r: SparkCode): string {
  const m = { '<': 'lt', '<=': 'leq', '>': 'gt', '>=': 'geq' }[op]!;
  if (l.k === 'num' || r.k === 'num') return `coalesce(${num(l)}.${m}(${num(r)}), lit(false))`;
  return `coalesce(S.cmp(${l.c}, ${r.c}).${m}(lit(0)), lit(false))`;
}

/** Operando per le UDF decimali: i numeri letterali come testo ("3", non 3.0), il resto convertito in stringa. */
function dec(x: SparkCode, e: Expr): string {
  if (e.type === 'lit' && typeof e.value === 'number') return `lit(${jstr(String(e.value))})`;
  return x.k === 'str' ? x.c : `${x.c}.cast("string")`;
}

/** Aggregato Spark (in window con `w`, su un dataset intero senza). */
export function sparkAgg(name: string, arg: SparkCode | null, w: string | null): SparkCode {
  const a = arg ? arg.c : 'null';
  return { c: `S.agg(${jstr(name)}, ${a}, ${w ?? 'null'})`, k: name === 'min' || name === 'max' || name === 'first' || name === 'last' ? 'any' : 'num' };
}

/** Traduce un'espressione in una Column Spark, con la stessa semantica del motore dove possibile. */
export function toSpark(e: Expr, ctx: SparkCtx): SparkCode {
  switch (e.type) {
    case 'lit':
      if (e.value === null) return { c: 'lit(null).cast("string")', k: 'any' };
      if (typeof e.value === 'string') return { c: `lit(${jstr(e.value)})`, k: 'str' };
      if (typeof e.value === 'number') return { c: `lit(${jnum(e.value)})`, k: 'num' };
      return { c: `lit(${e.value})`, k: 'bool' };
    case 'ref': {
      const p = e.path;
      if (p[p.length - 1] === '$rows') return { c: 'lit(1)', k: 'num' };
      if (p[0] === 'src') return { c: ctx.src(p[1]!, p[2]!), k: 'any' };
      return { c: ctx.tgt(p[0] === 'tgt' || p[0] === 'rej' ? p[1]! : p[0]!), k: 'any' };
    }
    case 'unary': {
      const a = toSpark(e.arg, ctx);
      return e.op === 'not' ? { c: `not(${truthy(a)})`, k: 'bool' } : { c: `S.NEG.apply(${dec(a, e.arg)})`, k: 'any' };
    }
    case 'bin': {
      const l = toSpark(e.left, ctx);
      const r = toSpark(e.right, ctx);
      switch (e.op) {
        case 'and':
          return { c: `${truthy(l)}.and(${truthy(r)})`, k: 'bool' };
        case 'or':
          return { c: `${truthy(l)}.or(${truthy(r)})`, k: 'bool' };
        case '=':
          return { c: eq(l, r), k: 'bool' };
        case '!=':
          return { c: `not(${eq(l, r)})`, k: 'bool' };
        case '<':
        case '<=':
        case '>':
        case '>=':
          return { c: cmp(e.op, l, r), k: 'bool' };
        case '+':
        case '-':
        case '*':
        case '/':
        case '%': {
          // Decimali esatti come nel laboratorio (UDF con BigDecimal): niente errori di virgola mobile sugli importi.
          const fn = { '+': 'ADD', '-': 'SUB', '*': 'MUL', '/': 'DIV', '%': 'MOD' }[e.op];
          return { c: `S.${fn}.apply(${dec(l, e.left)}, ${dec(r, e.right)})`, k: 'any' };
        }
      }
      return { c: 'lit(null)', k: 'any' };
    }
    case 'call':
      return call(e, ctx);
  }
}

function call(e: Extract<Expr, { type: 'call' }>, ctx: SparkCtx): SparkCode {
  const info = FUNCTIONS[e.name];
  if (info?.kind === 'window') {
    const agg = e.args[0] as Extract<Expr, { type: 'call' }>;
    const grp = e.args[1] as Extract<Expr, { type: 'call' }> | undefined;
    const keys = (grp?.args ?? []).map((g) => toSpark(g, ctx).c);
    const arg = agg.args[0]!;
    const isRows = arg.type === 'ref' && arg.path[arg.path.length - 1] === '$rows';
    return sparkAgg(agg.name, isRows ? null : toSpark(arg, ctx), ctx.window(keys));
  }
  if (info?.kind === 'aggregate') throw new Error(`aggregato ${e.name} fuori da window`);
  const a = e.args.map((x) => toSpark(x, ctx));
  const [x, y, z] = a;
  switch (e.name) {
    case 'map':
    case 'fixed':
      return x!;
    case 'condition': {
      const same = y!.k === z!.k;
      const yc = same ? y!.c : str(y!);
      const zc = same ? z!.c : str(z!);
      return { c: `when(${truthy(x!)}, ${yc}).otherwise(${zc})`, k: same ? y!.k : 'str' };
    }
    case 'lower':
    case 'upper':
    case 'trim':
      return { c: `${e.name}(${str(x!)})`, k: 'str' };
    case 'concat':
      return { c: `concat(${a.map((v) => `coalesce(${str(v)}, lit(""))`).join(', ')})`, k: 'str' };
    case 'substr':
      return { c: `S.substr(${str(x!)}, ${num(y!)}, ${z ? num(z) : 'null'})`, k: 'str' };
    case 'replace':
      return { c: `functions.replace(${str(x!)}, ${str(y!)}, ${str(z!)})`, k: 'str' };
    case 'coalesce': {
      const same = a.every((v) => v.k === a[0]!.k);
      return { c: `coalesce(${a.map((v) => (same ? v.c : str(v))).join(', ')})`, k: same ? a[0]!.k : 'str' };
    }
    case 'to_number':
      return { c: num(x!), k: 'num' };
    case 'to_string':
      return { c: str(x!), k: 'str' };
    case 'round': {
      const d = e.args[1];
      let digits = 0;
      if (d && d.type === 'lit' && typeof d.value === 'number') digits = d.value;
      else if (d) ctx.warn('round(): in Spark i decimali devono essere un numero costante, uso 0');
      return { c: `round(${num(x!)}, ${digits})`, k: 'num' };
    }
    case 'abs':
      return { c: `abs(${num(x!)})`, k: 'num' };
    case 'len':
      return { c: `length(${str(x!)}).cast("double")`, k: 'num' };
    case 'add_days': {
      // data AAAA-MM-GG ± n giorni come testo; 9999-12-31 resta; formato o data non validi = null (try_cast, mai errori)
      const d = `trim(${str(x!)})`;
      const n = num(a[1]!);
      return {
        c: `when(${d}.equalTo(lit("9999-12-31")).and(${n}.isNotNull()), lit("9999-12-31")).when(${d}.rlike("^[0-9]{4}-[0-9]{2}-[0-9]{2}$"), date_format(date_add(${d}.try_cast("date"), ${n}.cast("int")), "yyyy-MM-dd"))`,
        k: 'str',
      };
    }
    case 'not_null':
      return { c: `${x!.c}.isNotNull()`, k: 'bool' };
    case 'is_null':
      return { c: `${x!.c}.isNull()`, k: 'bool' };
    case 'not_empty':
      return { c: `coalesce(trim(${str(x!)}).notEqual(lit("")), lit(false))`, k: 'bool' };
    case 'is_number':
      return { c: `S.num(${x!.c}).isNotNull()`, k: 'bool' };
    case 'in':
      return { c: a.slice(1).map((v) => eq(x!, v)).join('.or(') + ')'.repeat(a.length - 2), k: 'bool' };
    case 'matches': {
      const re = e.args[1];
      if (!(re && re.type === 'lit' && typeof re.value === 'string')) {
        ctx.warn('matches(): in Spark l’espressione regolare deve essere una stringa costante');
        return { c: 'lit(false)', k: 'bool' };
      }
      return { c: `coalesce(${str(x!)}.rlike(${jstr(re.value)}), lit(false))`, k: 'bool' };
    }
    case 'pic':
    case 'round_pic':
    case 'implied':
    case 'fits_pic': {
      const p = e.args[1];
      const picLit = p && p.type === 'lit' && typeof p.value === 'string' ? jstr(p.value) : null;
      if (!picLit) throw new Error(`${e.name}: la PIC deve essere una stringa costante`);
      const udf = { pic: 'PIC', round_pic: 'ROUND_PIC', implied: 'IMPLIED', fits_pic: 'FITS_PIC' }[e.name];
      return { c: `S.${udf}.apply(${dec(x!, e.args[0]!)}, lit(${picLit}))`, k: e.name === 'fits_pic' ? 'bool' : 'any' };
    }
    case 'between':
      if (x!.k === 'num' || y!.k === 'num' || z!.k === 'num') return { c: `coalesce(${num(x!)}.between(${num(y!)}, ${num(z!)}), lit(false))`, k: 'bool' };
      return { c: `coalesce(S.cmp(${x!.c}, ${y!.c}).geq(lit(0)).and(S.cmp(${x!.c}, ${z!.c}).leq(lit(0))), lit(false))`, k: 'bool' };
  }
  throw new Error(`funzione ${e.name} non traducibile in Spark`);
}
