import { parsePic, picDigits, type Pic } from './pic';

export type Usage = 'display' | 'binary' | 'packed' | 'float4' | 'float8';

/** Campo elementare del tracciato, con posizione e lunghezza in byte. */
export interface Field {
  /** Nome COBOL originale (es. CLI-SALDO). */
  name: string;
  /** Nome della colonna nelle regole: trattini → underscore, indici OCCURS in coda (es. CLI_SALDO, RATA_3). */
  column: string;
  level: number;
  /** Gruppi che lo contengono, dal più esterno. */
  path: string[];
  pic?: Pic;
  usage: Usage;
  offset: number;
  size: number;
  /** Segno separato (SIGN … SEPARATE) e sua posizione. */
  signSeparate: boolean;
  signLeading: boolean;
  filler: boolean;
  /** Appartiene a un'area REDEFINES: in lettura si decodifica, in scrittura si salta. */
  redefines: boolean;
  /** Indici OCCURS, dal più esterno (1-based). */
  indices: number[];
  /** Riga del copybook in cui è dichiarato. */
  line: number;
}

export interface Layout {
  /** Nome del record (livello 01). */
  name: string;
  fields: Field[];
  recordLength: number;
  warnings: string[];
}

export interface CopybookError {
  line: number;
  message: string;
}

interface Node {
  level: number;
  name: string;
  line: number;
  pic?: string;
  usage?: Usage;
  occurs: number;
  redefines?: string;
  signLeading?: boolean;
  signSeparate?: boolean;
  children: Node[];
  parent?: Node;
}

const USAGES: Record<string, Usage> = {
  DISPLAY: 'display',
  COMP: 'binary',
  'COMP-4': 'binary',
  'COMP-5': 'binary',
  BINARY: 'binary',
  COMPUTATIONAL: 'binary',
  'COMPUTATIONAL-4': 'binary',
  'COMPUTATIONAL-5': 'binary',
  'COMP-3': 'packed',
  'COMPUTATIONAL-3': 'packed',
  'PACKED-DECIMAL': 'packed',
  'COMP-1': 'float4',
  'COMPUTATIONAL-1': 'float4',
  'COMP-2': 'float8',
  'COMPUTATIONAL-2': 'float8',
};

/** Toglie l'area di sequenza (colonne 1–6), l'indicatore (7) e l'area di identificazione (73–80), se il testo è in formato fisso. */
function sourceLines(text: string): { line: number; text: string }[] {
  const raw = text.replace(/\t/g, '    ').split(/\r?\n/);
  const nonEmpty = raw.filter((l) => l.trim());
  const fixed =
    nonEmpty.length > 0 &&
    nonEmpty.filter((l) => l.length >= 7 && /^[\d ]{6}[ *\-/D]/.test(l) && !/^\s*\d{1,2}\s/.test(l.slice(0, 6) + ' ')).length >= nonEmpty.length * 0.6;
  const out: { line: number; text: string }[] = [];
  raw.forEach((l, i) => {
    let s = l;
    if (fixed) {
      const ind = s[6] ?? ' ';
      if (ind === '*' || ind === '/') return;
      s = s.slice(7, 72);
    } else {
      if (/^\s*\*/.test(s)) return;
    }
    const inline = s.indexOf('*>');
    if (inline >= 0) s = s.slice(0, inline);
    if (s.trim()) out.push({ line: i + 1, text: s });
  });
  return out;
}

/** Divide il testo in istruzioni terminate da un punto (un punto seguito da cifra fa parte di una PIC). */
function statements(lines: { line: number; text: string }[]) {
  const out: { line: number; text: string }[] = [];
  let buf = '';
  let start = 0;
  for (const l of lines) {
    if (!buf) start = l.line;
    buf += ` ${l.text}`;
    let m: RegExpExecArray | null;
    const re = /\.(\s|$)/g;
    let last = 0;
    while ((m = re.exec(buf))) {
      // Ignora i punti dentro stringhe tra apici (VALUE 'A.B').
      const before = buf.slice(0, m.index);
      if (((before.match(/'/g) ?? []).length % 2) + ((before.match(/"/g) ?? []).length % 2) > 0) continue;
      out.push({ line: start, text: buf.slice(last, m.index).trim() });
      last = m.index + 1;
    }
    buf = buf.slice(last);
    if (!buf.trim()) buf = '';
    else if (last > 0) start = l.line;
  }
  if (buf.trim()) out.push({ line: start, text: buf.trim() });
  return out.filter((s) => s.text);
}

/** Interpreta un copybook e calcola il tracciato. Lancia `CopybookParseError` con l'elenco degli errori. */
/**
 * Nome COBOL senza i segnaposto di COPY … REPLACING (pseudo-testo tra due punti, es. `:X--:I-DATI` o `:PFX:-CAMPO`):
 * sul mainframe vengono sostituiti dal prefisso del programma, qui si tolgono.
 */
function cleanName(name: string): string {
  if (!name.includes(':')) return name;
  const out = name.replace(/:[^:\s]*:/g, '').replace(/^-+/, '');
  return out || name;
}

export function parseCopybook(text: string, recordName?: string): Layout {
  const errors: CopybookError[] = [];
  const warnings: string[] = [];
  const roots: Node[] = [];
  const stack: Node[] = [];

  for (const st of statements(sourceLines(text))) {
    const toks = st.text.match(/'[^']*'|"[^"]*"|[^\s]+/g) ?? [];
    const level = Number(toks[0]);
    if (!Number.isInteger(level) || level < 1) {
      errors.push({ line: st.line, message: `atteso un numero di livello, trovato "${toks[0]}"` });
      continue;
    }
    if (level === 88) continue;
    if (level === 66) {
      warnings.push(`riga ${st.line}: livello 66 (RENAMES) ignorato`);
      continue;
    }
    let i = 1;
    let name = 'FILLER';
    const t1 = toks[1]?.toUpperCase();
    if (t1 && !/^(PIC|PICTURE|USAGE|OCCURS|REDEFINES|VALUE|VALUES|SIGN|COMP|BINARY|DISPLAY|PACKED-DECIMAL|SYNC|SYNCHRONIZED|JUST|JUSTIFIED|BLANK)/.test(t1) && !USAGES[t1]) {
      name = cleanName(toks[1]!);
      i = 2;
    }
    const node: Node = { level, name: name.toUpperCase(), line: st.line, occurs: 1, children: [] };
    while (i < toks.length) {
      const t = toks[i]!.toUpperCase();
      if (t === 'PIC' || t === 'PICTURE') {
        i++;
        if (toks[i]?.toUpperCase() === 'IS') i++;
        node.pic = toks[i++];
      } else if (t === 'USAGE') {
        i++;
        if (toks[i]?.toUpperCase() === 'IS') i++;
        const u = USAGES[toks[i++]?.toUpperCase() ?? ''];
        if (!u) errors.push({ line: st.line, message: `USAGE ${toks[i - 1]} non supportata` });
        else node.usage = u;
      } else if (USAGES[t]) {
        node.usage = USAGES[t];
        i++;
      } else if (t === 'OCCURS') {
        const n = Number(toks[i + 1]);
        let max = n;
        i += 2;
        if (toks[i]?.toUpperCase() === 'TO') {
          max = Number(toks[i + 1]);
          i += 2;
          warnings.push(`riga ${st.line}: OCCURS ${n} TO ${max} DEPENDING ON: si usa sempre il massimo (${max})`);
        }
        if (!Number.isInteger(max) || max < 1) errors.push({ line: st.line, message: 'OCCURS senza numero valido' });
        else node.occurs = max;
        while (i < toks.length && /^(TIMES|DEPENDING|ON|ASCENDING|DESCENDING|KEY|IS|INDEXED|BY)$/i.test(toks[i]!)) {
          const kw = toks[i]!.toUpperCase();
          i++;
          if (kw === 'ON' || kw === 'IS' || kw === 'BY') i++; // salta il nome che segue
        }
      } else if (t === 'REDEFINES') {
        node.redefines = toks[i + 1] ? cleanName(toks[i + 1]!).toUpperCase() : undefined;
        i += 2;
      } else if (t === 'SIGN') {
        i++;
        if (toks[i]?.toUpperCase() === 'IS') i++;
        const pos = toks[i++]?.toUpperCase();
        node.signLeading = pos === 'LEADING';
        if (toks[i]?.toUpperCase() === 'SEPARATE') {
          node.signSeparate = true;
          i++;
          if (toks[i]?.toUpperCase() === 'CHARACTER') i++;
        }
      } else if (t === 'LEADING' || t === 'TRAILING') {
        node.signLeading = t === 'LEADING';
        i++;
        if (toks[i]?.toUpperCase() === 'SEPARATE') {
          node.signSeparate = true;
          i++;
          if (toks[i]?.toUpperCase() === 'CHARACTER') i++;
        }
      } else if (t === 'VALUE' || t === 'VALUES') {
        break; // il valore iniziale non conta per il tracciato
      } else if (t === 'SYNC' || t === 'SYNCHRONIZED') {
        warnings.push(`riga ${st.line}: SYNCHRONIZED ignorato (nessun allineamento aggiunto)`);
        i++;
      } else if (/^(JUST|JUSTIFIED|RIGHT|BLANK|WHEN|ZERO|ZEROS|ZEROES|GLOBAL|EXTERNAL)$/.test(t)) {
        i++;
      } else {
        errors.push({ line: st.line, message: `clausola "${toks[i]}" non riconosciuta` });
        i++;
      }
    }
    while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent) {
      node.parent = parent;
      parent.children.push(node);
    } else roots.push(node);
    stack.push(node);
  }

  if (!roots.length && !errors.length) errors.push({ line: 1, message: 'nessun campo nel copybook' });
  let root: Node | undefined;
  if (recordName) {
    root = roots.find((r) => r.name === recordName.toUpperCase());
    if (!root) errors.push({ line: 1, message: `record ${recordName} non trovato` });
  } else {
    const level01 = roots.filter((r) => r.level === 1);
    if (level01.length > 1) warnings.push(`${level01.length} record di livello 01: uso ${level01[0]!.name} (gli altri sono tracciati alternativi)`);
    // Senza livello 01 (copybook di soli campi, es. livello 05) tutti i nodi radice formano il record.
    root = level01[0] ?? (roots.length ? { level: 0, name: 'RECORD', line: 1, occurs: 1, children: roots } : undefined);
  }
  if (errors.length || !root) throw new CopybookParseError(errors);

  const fields: Field[] = [];
  const byName = new Map<string, { offset: number; size: number }>();

  const sizeOf = (n: Node, inherited: { usage?: Usage; signLeading?: boolean; signSeparate?: boolean }): number => {
    const usage = n.usage ?? inherited.usage ?? 'display';
    if (n.children.length) {
      let size = 0;
      let cursor = 0;
      for (const c of n.children) {
        const s = sizeOf(c, { usage, signLeading: n.signLeading ?? inherited.signLeading, signSeparate: n.signSeparate ?? inherited.signSeparate }) * c.occurs;
        if (c.redefines) size = Math.max(size, s);
        else {
          cursor += s;
          size = Math.max(size, cursor);
        }
      }
      return size;
    }
    return elementarySize(n, usage, n.signSeparate ?? inherited.signSeparate ?? false, errors);
  };

  const columnNames = new Set<string>();
  const place = (n: Node, offset: number, path: string[], indices: number[], inherited: { usage?: Usage; signLeading?: boolean; signSeparate?: boolean; redefines?: boolean }): number => {
    const usage = n.usage ?? inherited.usage ?? 'display';
    const signLeading = n.signLeading ?? inherited.signLeading ?? false;
    const signSeparate = n.signSeparate ?? inherited.signSeparate ?? false;
    const inRedefines = inherited.redefines || !!n.redefines;
    const one = sizeOf(n, { usage, signLeading, signSeparate });
    for (let k = 0; k < n.occurs; k++) {
      const idx = n.occurs > 1 ? [...indices, k + 1] : indices;
      const start = offset + k * one;
      if (n.children.length) {
        let cursor = start;
        let end = start;
        for (const c of n.children) {
          let at = cursor;
          if (c.redefines) {
            const target = byName.get(`${n.name}/${c.redefines}`);
            if (!target) errors.push({ line: c.line, message: `REDEFINES ${c.redefines}: campo non trovato allo stesso livello` });
            else at = target.offset;
          }
          const used = place(c, at, n.level === 0 ? path : [...path, n.name], idx, { usage, signLeading, signSeparate, redefines: inRedefines });
          byName.set(`${n.name}/${c.name}`, { offset: at, size: used });
          if (!c.redefines) cursor = at + used;
          end = Math.max(end, at + used);
        }
      } else {
        const filler = n.name === 'FILLER';
        let column = n.name.replace(/-/g, '_') + (idx.length ? `_${idx.join('_')}` : '');
        if (!filler && columnNames.has(column)) column = `${(path[path.length - 1] ?? 'R').replace(/-/g, '_')}_${column}`;
        let unique = column;
        for (let d = 2; !filler && columnNames.has(unique); d++) unique = `${column}_${d}`;
        if (!filler) columnNames.add(unique);
        const pic = n.pic ? safePic(n.pic, n.line, errors) : undefined;
        fields.push({
          name: n.name,
          column: filler ? '' : unique,
          level: n.level,
          path: n.level === 0 ? path : path,
          pic,
          usage,
          offset: start,
          size: one,
          signSeparate,
          signLeading,
          filler,
          redefines: inRedefines,
          indices: idx,
          line: n.line,
        });
      }
    }
    return one * n.occurs;
  };

  const recordLength = place(root, 0, [], [], {});
  if (errors.length) throw new CopybookParseError(errors);
  if (fields.some((f) => f.redefines)) warnings.push('campi in REDEFINES: in lettura si decodificano tutte le viste, in scrittura solo quella originale');
  return { name: root.name, fields, recordLength, warnings };
}

function safePic(text: string, line: number, errors: CopybookError[]): Pic | undefined {
  try {
    return parsePic(text);
  } catch (e) {
    errors.push({ line, message: e instanceof Error ? e.message : String(e) });
    return undefined;
  }
}

function elementarySize(n: Node, usage: Usage, signSeparate: boolean, errors: CopybookError[]): number {
  if (usage === 'float4') return 4;
  if (usage === 'float8') return 8;
  if (!n.pic) {
    errors.push({ line: n.line, message: `${n.name}: campo elementare senza PIC` });
    return 0;
  }
  const pic = safePic(n.pic, n.line, errors);
  if (!pic) return 0;
  if (pic.kind !== 'numeric') {
    if (usage !== 'display') errors.push({ line: n.line, message: `${n.name}: PIC ${pic.text} non numerica con USAGE ${usage}` });
    return pic.length;
  }
  const digits = picDigits(pic);
  if (usage === 'packed') return Math.floor(digits / 2) + 1;
  if (usage === 'binary') {
    if (digits > 18) errors.push({ line: n.line, message: `${n.name}: COMP con più di 18 cifre` });
    return digits <= 4 ? 2 : digits <= 9 ? 4 : 8;
  }
  return digits + (pic.signed && signSeparate ? 1 : 0);
}

export class CopybookParseError extends Error {
  constructor(readonly errors: CopybookError[]) {
    super(errors.map((e) => `riga ${e.line}: ${e.message}`).join('; '));
    this.name = 'CopybookParseError';
  }
}

/** Descrizione breve del tipo: "S9(5)V99 COMP-3 (4 byte)". */
export function describeField(f: Field): string {
  const usage = { display: '', binary: ' COMP', packed: ' COMP-3', float4: ' COMP-1', float8: ' COMP-2' }[f.usage];
  return `${f.pic?.text ?? ''}${usage}`.trim() + ` (${f.size} byte)`;
}
