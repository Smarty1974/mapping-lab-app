import { FUNCTIONS, type Expr } from '@mapping-lab/spec-model';

/** Letterale stringa Java. */
export function jstr(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`;
}

export function jchar(c: string): string {
  if (c === '\t') return "'\\t'";
  if (c === "'" || c === '\\') return `'\\${c}'`;
  return `'${c}'`;
}

export function jnum(n: number): string {
  return Number.isInteger(n) ? `${n}.0` : String(n);
}

/** `anagrafica.prodotto_cliente` → `AnagraficaProdottoCliente`. */
export function pascal(s: string): string {
  const out = s
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((p) => p[0]!.toUpperCase() + p.slice(1))
    .join('');
  return /^[0-9]/.test(out) ? `R${out}` : out || 'Rule';
}

export function camel(s: string): string {
  const p = pascal(s);
  return p[0]!.toLowerCase() + p.slice(1);
}

/** Identificatore Java sicuro per una variabile derivata da un nome YAML. */
export function ident(s: string): string {
  const base = camel(s);
  return JAVA_KEYWORDS.has(base) ? `${base}_` : base;
}

const JAVA_KEYWORDS = new Set(
  'abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while var record yield true false null'.split(' '),
);

export interface JavaCtx {
  /** Codice per `src.<ns>.<campo>`. */
  src(ns: string, field: string): string;
  /** Codice per `tgt.<campo>` / `<campo>`. */
  tgt(field: string): string;
  /** Variabili precomputate delle window (nodo → codice). */
  windows?: Map<Expr, string>;
  /** Codice per un aggregato (contesto dataset). */
  aggregate?(call: Extract<Expr, { type: 'call' }>): string;
}

const SIMPLE: Record<string, string> = {
  lower: 'F.lower',
  upper: 'F.upper',
  trim: 'F.trim',
  replace: 'F.replace',
  to_number: 'F.toNumber',
  to_string: 'F.toStringValue',
  abs: 'F.abs',
  len: 'F.len',
  add_days: 'F.addDays',
  not_null: 'F.notNull',
  is_null: 'F.isNull',
  not_empty: 'F.notEmpty',
  is_number: 'F.isNumber',
  matches: 'F.matches',
  between: 'F.between',
  concat: 'F.concat',
  coalesce: 'F.coalesce',
  in: 'F.in',
  pic: 'F.pic',
  round_pic: 'F.roundPic',
  implied: 'F.implied',
  fits_pic: 'F.fitsPic',
};

const BIN: Record<string, string> = { '<': 'F.lt', '<=': 'F.le', '>': 'F.gt', '>=': 'F.ge', '+': 'F.add', '-': 'F.sub', '*': 'F.mul', '/': 'F.div', '%': 'F.mod' };

/** Traduce un'espressione in codice Java che produce un `Object` (stessa semantica del motore TypeScript). */
export function toJava(e: Expr, ctx: JavaCtx): string {
  switch (e.type) {
    case 'lit':
      if (e.value === null) return '(Object) null';
      if (typeof e.value === 'string') return jstr(e.value);
      if (typeof e.value === 'number') return `Double.valueOf(${jnum(e.value)})`;
      return e.value ? 'Boolean.TRUE' : 'Boolean.FALSE';
    case 'ref': {
      const p = e.path;
      if (p[0] === 'src') return ctx.src(p[1]!, p[2]!);
      return ctx.tgt(p[0] === 'tgt' || p[0] === 'rej' ? p[1]! : p[0]!);
    }
    case 'unary':
      return e.op === 'not' ? `(Object) !F.truthy(${toJava(e.arg, ctx)})` : `F.neg(${toJava(e.arg, ctx)})`;
    case 'bin': {
      const l = toJava(e.left, ctx);
      const r = toJava(e.right, ctx);
      if (e.op === 'and') return `(Object) (F.truthy(${l}) && F.truthy(${r}))`;
      if (e.op === 'or') return `(Object) (F.truthy(${l}) || F.truthy(${r}))`;
      if (e.op === '=') return `(Object) F.eq(${l}, ${r})`;
      if (e.op === '!=') return `(Object) !F.eq(${l}, ${r})`;
      return `${BIN[e.op]}(${l}, ${r})`;
    }
    case 'call': {
      const info = FUNCTIONS[e.name];
      if (info?.kind === 'window') {
        const v = ctx.windows?.get(e);
        if (!v) throw new Error('window() non ammessa in questo punto');
        return v;
      }
      if (info?.kind === 'aggregate') {
        if (!ctx.aggregate) throw new Error(`aggregato ${e.name} non ammesso in questo punto`);
        return ctx.aggregate(e);
      }
      const a = e.args.map((x) => toJava(x, ctx));
      switch (e.name) {
        case 'map':
        case 'fixed':
          return a[0]!;
        case 'condition':
          return `(F.truthy(${a[0]}) ? (Object) (${a[1]}) : (Object) (${a[2]}))`;
        case 'substr':
          return `F.substr(${a[0]}, ${a[1]}, ${a[2] ?? '(Object) null'})`;
        case 'round':
          return `F.round(${a[0]}, ${a[1] ?? '(Object) null'})`;
      }
      const fn = SIMPLE[e.name];
      if (!fn) throw new Error(`funzione ${e.name} non traducibile`);
      return `${fn}(${a.join(', ')})`;
    }
  }
}

/** Scrittore di codice con indentazione. */
export class Code {
  private lines: string[] = [];
  private depth = 0;
  line(s = '') {
    this.lines.push(s ? '    '.repeat(this.depth) + s : '');
    return this;
  }
  open(s: string) {
    this.line(s);
    this.depth++;
    return this;
  }
  /** Riga allo stesso livello del blocco che si chiude e si riapre, es. "} catch (…) {". */
  mid(s: string) {
    this.depth--;
    this.line(s);
    this.depth++;
    return this;
  }
  close(s = '}') {
    this.depth--;
    this.line(s);
    return this;
  }
  toString() {
    return this.lines.join('\n') + '\n';
  }
}

