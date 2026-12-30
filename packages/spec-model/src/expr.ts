/**
 * Linguaggio delle espressioni usato in `fields`, `validate_post`, `keep`, `checks`.
 *
 *   map(lower(src.clienti.id))
 *   condition(src.clienti.saldo < 0, "false", "true")
 *   window(count($rows), group_by(src.prodotti.categoria))
 *   count_distinct(tgt.id_cliente) = count(src.clienti.$rows)
 */

export type Expr =
  | { type: 'lit'; value: string | number | boolean | null; pos: number }
  | { type: 'ref'; path: string[]; pos: number }
  | { type: 'call'; name: string; args: Expr[]; pos: number }
  | { type: 'bin'; op: BinOp; left: Expr; right: Expr; pos: number }
  | { type: 'unary'; op: '-' | 'not'; arg: Expr; pos: number };

export type BinOp = 'or' | 'and' | '=' | '!=' | '<' | '<=' | '>' | '>=' | '+' | '-' | '*' | '/' | '%';

export class ExprError extends Error {
  constructor(
    message: string,
    readonly pos: number,
  ) {
    super(message);
    this.name = 'ExprError';
  }
}

type Tok =
  | { t: 'num'; v: number; pos: number }
  | { t: 'str'; v: string; pos: number }
  | { t: 'id'; v: string; pos: number }
  | { t: 'op'; v: string; pos: number }
  | { t: 'eof'; pos: number };

const OPS = ['<=', '>=', '!=', '<>', '==', '&&', '||', '=', '<', '>', '+', '-', '*', '/', '%', '(', ')', ',', '!'];

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '"' || c === "'") {
      const start = i++;
      let s = '';
      while (i < src.length && src[i] !== c) {
        if (src[i] === '\\' && i + 1 < src.length) {
          const n = src[i + 1]!;
          s += n === 'n' ? '\n' : n === 't' ? '\t' : n;
          i += 2;
        } else s += src[i++];
      }
      if (i >= src.length) throw new ExprError('stringa non chiusa', start);
      i++;
      out.push({ t: 'str', v: s, pos: start });
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^\d*\.?\d+(?:[eE][+-]?\d+)?/.exec(src.slice(i))!;
      out.push({ t: 'num', v: Number(m[0]), pos: i });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      const m = /^[A-Za-z_$][\w$]*(?:\.[\w$]+)*/.exec(src.slice(i))!;
      out.push({ t: 'id', v: m[0], pos: i });
      i += m[0].length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new ExprError(`carattere inatteso "${c}"`, i);
    out.push({ t: 'op', v: op, pos: i });
    i += op.length;
  }
  out.push({ t: 'eof', pos: src.length });
  return out;
}

/** Trasforma il testo in albero sintattico. Lancia `ExprError` con la posizione dell'errore. */
export function parseExpr(src: string): Expr {
  const toks = tokenize(src);
  let k = 0;
  const peek = () => toks[k]!;
  const next = () => toks[k++]!;
  const isOp = (v: string) => {
    const p = peek();
    return p.t === 'op' && p.v === v;
  };
  const isWord = (v: string) => {
    const p = peek();
    return p.t === 'id' && p.v.toLowerCase() === v;
  };
  const expectOp = (v: string) => {
    const p = next();
    if (p.t !== 'op' || p.v !== v) throw new ExprError(`atteso "${v}"`, p.pos);
  };

  function parseOr(): Expr {
    let left = parseAnd();
    while (isWord('or') || isOp('||')) {
      const pos = next().pos;
      left = { type: 'bin', op: 'or', left, right: parseAnd(), pos };
    }
    return left;
  }
  function parseAnd(): Expr {
    let left = parseNot();
    while (isWord('and') || isOp('&&')) {
      const pos = next().pos;
      left = { type: 'bin', op: 'and', left, right: parseNot(), pos };
    }
    return left;
  }
  function parseNot(): Expr {
    if (isWord('not') || isOp('!')) {
      const pos = next().pos;
      return { type: 'unary', op: 'not', arg: parseNot(), pos };
    }
    return parseCmp();
  }
  function parseCmp(): Expr {
    const left = parseAdd();
    const p = peek();
    if (p.t === 'op' && ['=', '==', '!=', '<>', '<', '<=', '>', '>='].includes(p.v)) {
      next();
      const op: BinOp = p.v === '==' ? '=' : p.v === '<>' ? '!=' : (p.v as BinOp);
      return { type: 'bin', op, left, right: parseAdd(), pos: p.pos };
    }
    return left;
  }
  function parseAdd(): Expr {
    let left = parseMul();
    while (isOp('+') || isOp('-')) {
      const p = next() as { v: string; pos: number };
      left = { type: 'bin', op: p.v as BinOp, left, right: parseMul(), pos: p.pos };
    }
    return left;
  }
  function parseMul(): Expr {
    let left = parseUnary();
    while (isOp('*') || isOp('/') || isOp('%')) {
      const p = next() as { v: string; pos: number };
      left = { type: 'bin', op: p.v as BinOp, left, right: parseUnary(), pos: p.pos };
    }
    return left;
  }
  function parseUnary(): Expr {
    if (isOp('-')) {
      const pos = next().pos;
      return { type: 'unary', op: '-', arg: parseUnary(), pos };
    }
    return parsePrimary();
  }
  function parsePrimary(): Expr {
    const p = next();
    if (p.t === 'num') return { type: 'lit', value: p.v, pos: p.pos };
    if (p.t === 'str') return { type: 'lit', value: p.v, pos: p.pos };
    if (p.t === 'op' && p.v === '(') {
      const e = parseOr();
      expectOp(')');
      return e;
    }
    if (p.t === 'id') {
      const low = p.v.toLowerCase();
      if (low === 'true' || low === 'false') return { type: 'lit', value: low === 'true', pos: p.pos };
      if (low === 'null') return { type: 'lit', value: null, pos: p.pos };
      if (isOp('(')) {
        next();
        const args: Expr[] = [];
        if (!isOp(')')) {
          args.push(parseOr());
          while (isOp(',')) {
            next();
            args.push(parseOr());
          }
        }
        expectOp(')');
        return { type: 'call', name: p.v.toLowerCase(), args, pos: p.pos };
      }
      return { type: 'ref', path: p.v.split('.'), pos: p.pos };
    }
    if (p.t === 'eof') throw new ExprError('espressione incompleta', p.pos);
    throw new ExprError(`simbolo inatteso "${p.v}"`, p.pos);
  }

  const e = parseOr();
  const rest = peek();
  if (rest.t !== 'eof') throw new ExprError('testo in eccesso dopo l’espressione', rest.pos);
  return e;
}

/** Ritrascrive l'albero in forma leggibile (usato nell'evidenza). */
export function printExpr(e: Expr): string {
  switch (e.type) {
    case 'lit':
      return typeof e.value === 'string' ? JSON.stringify(e.value) : String(e.value);
    case 'ref':
      return e.path.join('.');
    case 'call':
      return `${e.name}(${e.args.map(printExpr).join(', ')})`;
    case 'unary':
      return e.op === 'not' ? `not ${printExpr(e.arg)}` : `-${printExpr(e.arg)}`;
    case 'bin':
      return `${printExpr(e.left)} ${e.op} ${printExpr(e.right)}`;
  }
}

/** Visita ogni nodo dell'albero. */
export function walkExpr(e: Expr, visit: (node: Expr, parent: Expr | null) => void, parent: Expr | null = null): void {
  visit(e, parent);
  if (e.type === 'call') e.args.forEach((a) => walkExpr(a, visit, e));
  else if (e.type === 'bin') {
    walkExpr(e.left, visit, e);
    walkExpr(e.right, visit, e);
  } else if (e.type === 'unary') walkExpr(e.arg, visit, e);
}

export type FunctionKind = 'scalar' | 'predicate' | 'aggregate' | 'window' | 'group';

export interface FunctionInfo {
  kind: FunctionKind;
  min: number;
  max: number;
  signature: string;
  doc: string;
}

/** Catalogo delle funzioni: usato dal validatore, dal motore e dall'aiuto in linea. */
export const FUNCTIONS: Record<string, FunctionInfo> = {
  map: { kind: 'scalar', min: 1, max: 1, signature: 'map(x)', doc: 'Copia il valore (eventualmente trasformato).' },
  fixed: { kind: 'scalar', min: 1, max: 1, signature: 'fixed(costante)', doc: 'Valore costante, stringa o numero.' },
  condition: { kind: 'scalar', min: 3, max: 3, signature: 'condition(cond, allora, altrimenti)', doc: 'If / else.' },
  lower: { kind: 'scalar', min: 1, max: 1, signature: 'lower(s)', doc: 'Minuscolo.' },
  upper: { kind: 'scalar', min: 1, max: 1, signature: 'upper(s)', doc: 'Maiuscolo.' },
  trim: { kind: 'scalar', min: 1, max: 1, signature: 'trim(s)', doc: 'Toglie gli spazi ai lati.' },
  concat: { kind: 'scalar', min: 1, max: Infinity, signature: 'concat(a, b, …)', doc: 'Concatena; i null diventano stringa vuota.' },
  substr: { kind: 'scalar', min: 2, max: 3, signature: 'substr(s, inizio, lunghezza?)', doc: 'Sottostringa, inizio da 1.' },
  replace: { kind: 'scalar', min: 3, max: 3, signature: 'replace(s, cerca, sostituisci)', doc: 'Sostituisce tutte le occorrenze.' },
  coalesce: { kind: 'scalar', min: 1, max: Infinity, signature: 'coalesce(a, b, …)', doc: 'Primo valore non nullo.' },
  to_number: { kind: 'scalar', min: 1, max: 1, signature: 'to_number(x)', doc: 'Converte in numero (null se non valido). Accetta la virgola decimale.' },
  to_string: { kind: 'scalar', min: 1, max: 1, signature: 'to_string(x)', doc: 'Converte in stringa.' },
  round: { kind: 'scalar', min: 1, max: 2, signature: 'round(x, decimali?)', doc: 'Arrotonda.' },
  abs: { kind: 'scalar', min: 1, max: 1, signature: 'abs(x)', doc: 'Valore assoluto.' },
  add_days: {
    kind: 'scalar',
    min: 2,
    max: 2,
    signature: 'add_days(data, giorni)',
    doc: 'Data AAAA-MM-GG spostata di n giorni (anche negativi). 9999-12-31 (per sempre) resta tale; data non valida = null.',
  },
  len: { kind: 'scalar', min: 1, max: 1, signature: 'len(s)', doc: 'Lunghezza della stringa.' },
  pic: { kind: 'scalar', min: 2, max: 2, signature: 'pic(x, "S9(5)V99")', doc: 'Adatta x alla PIC come una MOVE COBOL: decimali troncati; cifre intere in eccesso = errore.' },
  round_pic: { kind: 'scalar', min: 2, max: 2, signature: 'round_pic(x, "S9(5)V99")', doc: 'Come pic() ma arrotonda i decimali (MOVE … ROUNDED, half-up).' },
  implied: { kind: 'scalar', min: 2, max: 2, signature: 'implied(x, "S9(5)V99")', doc: 'Legge cifre con virgola implicita da un estratto host in testo: "0012345" → 123.45; accetta segno sovrapposto ("001234N") o separato.' },
  fits_pic: { kind: 'predicate', min: 2, max: 2, signature: 'fits_pic(x, "S9V9")', doc: 'Vero se x entra nella PIC senza perdere cifre (per validate_post).' },
  not_null: { kind: 'predicate', min: 1, max: 1, signature: 'not_null(x)', doc: 'Vero se x non è null.' },
  is_null: { kind: 'predicate', min: 1, max: 1, signature: 'is_null(x)', doc: 'Vero se x è null.' },
  not_empty: { kind: 'predicate', min: 1, max: 1, signature: 'not_empty(x)', doc: 'Vero se x non è null né stringa vuota.' },
  is_number: { kind: 'predicate', min: 1, max: 1, signature: 'is_number(x)', doc: 'Vero se x è numerico.' },
  in: { kind: 'predicate', min: 2, max: Infinity, signature: 'in(x, a, b, …)', doc: 'Vero se x è uno dei valori.' },
  matches: { kind: 'predicate', min: 2, max: 2, signature: 'matches(x, "regex")', doc: 'Vero se x rispetta l’espressione regolare.' },
  between: { kind: 'predicate', min: 3, max: 3, signature: 'between(x, min, max)', doc: 'Vero se min ≤ x ≤ max.' },
  count: { kind: 'aggregate', min: 1, max: 1, signature: 'count(x | $rows)', doc: 'Numero di valori non nulli, o di righe con $rows.' },
  count_distinct: { kind: 'aggregate', min: 1, max: 1, signature: 'count_distinct(x)', doc: 'Numero di valori distinti non nulli.' },
  sum: { kind: 'aggregate', min: 1, max: 1, signature: 'sum(x)', doc: 'Somma.' },
  min: { kind: 'aggregate', min: 1, max: 1, signature: 'min(x)', doc: 'Minimo.' },
  max: { kind: 'aggregate', min: 1, max: 1, signature: 'max(x)', doc: 'Massimo.' },
  avg: { kind: 'aggregate', min: 1, max: 1, signature: 'avg(x)', doc: 'Media.' },
  min_by: { kind: 'aggregate', min: 2, max: 2, signature: 'min_by(campo, chiave)', doc: 'Solo in keep di un reduce: il valore del campo nella riga del gruppo con la chiave minima (es. id: min_by(id, saldo)).' },
  max_by: { kind: 'aggregate', min: 2, max: 2, signature: 'max_by(campo, chiave)', doc: 'Solo in keep di un reduce: il valore del campo nella riga del gruppo con la chiave massima.' },
  first: { kind: 'aggregate', min: 1, max: 1, signature: 'first(x)', doc: 'Primo valore del gruppo.' },
  last: { kind: 'aggregate', min: 1, max: 1, signature: 'last(x)', doc: 'Ultimo valore del gruppo.' },
  window: { kind: 'window', min: 1, max: 2, signature: 'window(aggregato, group_by(…)?)', doc: 'Aggregato calcolato sul gruppo e riportato su ogni riga.' },
  group_by: { kind: 'group', min: 1, max: Infinity, signature: 'group_by(a, b, …)', doc: 'Chiavi di raggruppamento (solo dentro window).' },
};

/** Riferimenti `src.<input>.<campo>` / `tgt.<campo>` / `<campo>` usati da un'espressione. */
export function collectRefs(e: Expr): string[][] {
  const refs: string[][] = [];
  walkExpr(e, (n) => {
    if (n.type === 'ref') refs.push(n.path);
  });
  return refs;
}

export function containsCall(e: Expr, kind: FunctionKind): boolean {
  let found = false;
  walkExpr(e, (n) => {
    if (n.type === 'call' && FUNCTIONS[n.name]?.kind === kind) found = true;
  });
  return found;
}
