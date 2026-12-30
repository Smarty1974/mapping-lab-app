/**
 * Inserimento guidato nel YAML della regola, lavorando sul testo (commenti e formattazione restano intatti).
 * I blocchi strutturali vanno sempre nella loro sezione; campi ed espressioni dove li lasci.
 */

export type Section = 'pipeline' | 'sources' | 'targets' | 'mapping' | 'expand' | 'timeline' | 'reduce' | 'add_rows' | 'order' | 'reconcile' | 'policy' | 'report';

export interface InsertResult {
  text: string;
  /** Offset del cursore dopo l'inserimento (inizio del testo inserito). */
  cursor: number;
  /** Riga (1-based) dove è finito il blocco. */
  line: number;
  message?: string;
}

const lineStarts = (text: string) => {
  const out = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') out.push(i + 1);
  return out;
};

const indentOf = (l: string) => l.length - l.trimStart().length;
const isBlankOrComment = (l: string) => !l.trim() || l.trimStart().startsWith('#');

/** Riga della chiave di primo livello `name:` (o -1). */
function findTopKey(lines: string[], name: string): number {
  const re = new RegExp(`^${name}\\s*:`);
  return lines.findIndex((l) => re.test(l));
}

/** Ultima riga (esclusa) del blocco che inizia a `start`: fino alla prossima riga con indentazione ≤ `indent`. */
function blockEnd(lines: string[], start: number, indent: number): number {
  let end = start + 1;
  let lastContent = start;
  for (; end < lines.length; end++) {
    const l = lines[end]!;
    if (isBlankOrComment(l)) continue;
    if (indentOf(l) <= indent) break;
    lastContent = end;
  }
  return lastContent + 1;
}

/** Re-indenta un frammento (scritto con indentazione 0) a `n` spazi. */
export function reindent(snippet: string, n: number): string {
  const pad = ' '.repeat(n);
  return snippet
    .replace(/\n+$/, '')
    .split('\n')
    .map((l) => (l.trim() ? pad + l : l))
    .join('\n');
}

function splice(lines: string[], at: number, block: string): InsertResult {
  const before = lines.slice(0, at);
  const after = lines.slice(at);
  const text = [...before, block, ...after].join('\n');
  const cursor = lineStarts(text)[at] ?? text.length;
  return { text, cursor, line: at + 1 };
}

/**
 * Aggiunge un elemento di lista (snippet che inizia con "- ") in fondo alla sezione; se la sezione non c'è la crea.
 * Per `sources` l'elemento va sotto `sources.input`.
 */
export function appendToSection(yaml: string, section: Section, snippet: string): InsertResult {
  const lines = yaml.replace(/\n$/, '').split('\n');
  if (section === 'policy' || section === 'report') {
    if (findTopKey(lines, section) >= 0) return { text: yaml, cursor: 0, line: findTopKey(lines, section) + 1, message: `La regola ha già ${section === 'policy' ? 'una policy' : 'un report'}: modificalo dove si trova.` };
    return splice(lines, lines.length, `\n${snippet.replace(/\n+$/, '')}`);
  }
  const pipeline = findTopKey(lines, 'pipeline') >= 0 || !['sources', 'mapping'].some((k) => findTopKey(lines, k) >= 0);
  if (section === 'pipeline' && !pipeline)
    return { text: yaml, cursor: 0, line: 1, message: 'La regola è nel formato precedente: convertila al formato pipeline (pulsante «Converti») per aggiungere i passi.' };
  if (pipeline && section === 'pipeline') {
    // in coda alla pipeline (prima di targets, se la pipeline non c'è ancora)
    const top = findTopKey(lines, 'pipeline');
    if (top < 0) {
      const t = findTopKey(lines, 'targets');
      return t >= 0 ? splice(lines, t, `pipeline:\n${reindent(snippet, 2)}\n`) : splice(lines, lines.length, `\npipeline:\n${reindent(snippet, 2)}`);
    }
    const end = blockEnd(lines, top, 0);
    const firstItem = lines.slice(top + 1, end).find((l) => l.trimStart().startsWith('- '));
    return splice(lines, end, reindent(snippet, firstItem ? indentOf(firstItem) : 2));
  }
  let top = findTopKey(lines, section);
  if (top < 0) {
    const header = section === 'sources' ? 'sources:\n  input:' : `${section}:`;
    return splice(lines, lines.length, `\n${header}\n${reindent(snippet, section === 'sources' ? 4 : 2)}`);
  }
  let parentIndent = 0;
  if (section === 'sources') {
    const end = blockEnd(lines, top, 0);
    const input = lines.slice(top + 1, end).findIndex((l) => /^\s+input\s*:/.test(l));
    if (input < 0) return splice(lines, end, `  input:\n${reindent(snippet, 4)}`);
    top = top + 1 + input;
    parentIndent = indentOf(lines[top]!);
  }
  const end = blockEnd(lines, top, parentIndent);
  // Indentazione degli elementi già presenti, oppure due spazi in più del genitore.
  const firstItem = lines.slice(top + 1, end).find((l) => l.trimStart().startsWith('- '));
  const itemIndent = firstItem ? indentOf(firstItem) : parentIndent + 2;
  return splice(lines, end, reindent(snippet, itemIndent));
}

/**
 * Aggiunge un campo `nome: espressione` al blocco `fields:` dell'ultimo mapping (o di add_rows),
 * oppure alla riga indicata se cade dentro un blocco fields.
 */
export function insertField(yaml: string, snippet: string, atLine?: number): InsertResult {
  const lines = yaml.replace(/\n$/, '').split('\n');
  if (atLine !== undefined && atLine >= 1 && atLine <= lines.length + 1) {
    // Indentazione del campo più vicino sopra la riga di rilascio.
    for (let i = Math.min(atLine - 1, lines.length) - 1; i >= 0; i--) {
      const l = lines[i]!;
      if (isBlankOrComment(l)) continue;
      if (/^\s+fields\s*:\s*$/.test(l)) return splice(lines, atLine - 1, reindent(snippet, indentOf(l) + 2));
      if (/^\s+[\w$]+\s*:\s*\S/.test(l) && !/^\s*-/.test(l)) {
        // È davvero un campo solo se il genitore è un blocco fields (non, per esempio, `source:` del mapping).
        const n = indentOf(l);
        for (let j = i - 1; j >= 0; j--) {
          const p = lines[j]!;
          if (isBlankOrComment(p) || indentOf(p) >= n) continue;
          if (/^\s+fields\s*:\s*$/.test(p)) return splice(lines, atLine - 1, reindent(snippet, n));
          break;
        }
      }
      break;
    }
  }
  const pipe = findTopKey(lines, 'pipeline');
  let top = findTopKey(lines, 'mapping');
  let end = top < 0 ? -1 : blockEnd(lines, top, 0);
  if (pipe >= 0) {
    // l'ultimo passo di tipo mapping della pipeline
    const pend = blockEnd(lines, pipe, 0);
    const m = lastStep(lines, pipe, pend, 'mapping');
    if (!m) return appendToSection(yaml, 'pipeline', `- name: nuovo_mapping\n  type: mapping\n  source: origine\n  fields:\n${reindent(snippet, 4)}`);
    [top, end] = m;
  } else if (top < 0) return appendToSection(yaml, 'mapping', `- target: destinazione\n  source: origine\n  fields:\n${reindent(snippet, 4)}`);
  let fieldsLine = -1;
  for (let i = top; i < end; i++) if (/^\s+fields\s*:\s*$/.test(lines[i]!)) fieldsLine = i;
  if (fieldsLine < 0) return { text: yaml, cursor: 0, line: top + 1, message: 'Nessun blocco fields nel mapping: aggiungi prima un blocco mapping.' };
  const fi = indentOf(lines[fieldsLine]!);
  const fend = blockEnd(lines, fieldsLine, fi);
  const sample = lines.slice(fieldsLine + 1, fend).find((l) => !isBlankOrComment(l));
  return splice(lines, fend, reindent(snippet, sample ? indentOf(sample) : fi + 2));
}

/** Righe [inizio, fine) dell'ultimo passo del tipo indicato nella pipeline. */
function lastStep(lines: string[], pipe: number, pend: number, type: string): [number, number] | undefined {
  let found: [number, number] | undefined;
  for (let i = pipe + 1; i < pend; i++) {
    const l = lines[i]!;
    if (!l.trimStart().startsWith('- ')) continue;
    const ind = indentOf(l);
    const e = blockEnd(lines, i, ind);
    if (lines.slice(i, e).some((x, k) => (k === 0 ? x.replace(/^\s*-\s*/, '') : x.trimStart()).match(new RegExp(`^type\\s*:\\s*${type}\\b`)))) found = [i, e];
    i = e - 1;
  }
  return found;
}

/** Nome del passo che inizia alla riga indicata. */
function stepName(lines: string[], from: number, to: number): string | undefined {
  for (let i = from; i < to; i++) {
    const m = /^\s*(?:-\s*)?name\s*:\s*([\w]+)/.exec(lines[i]!);
    if (m) return m[1];
  }
  return undefined;
}

/**
 * Aggiunge una regola di validazione: nel formato pipeline all'ultimo passo validate (o a un validate nuovo dopo
 * l'ultimo mapping), nel formato precedente a validate_post dell'ultimo mapping.
 */
export function insertValidation(yaml: string, expr: string): InsertResult {
  const lines = yaml.replace(/\n$/, '').split('\n');
  const pipe = findTopKey(lines, 'pipeline');
  if (pipe >= 0) {
    const pend = blockEnd(lines, pipe, 0);
    const v = lastStep(lines, pipe, pend, 'validate');
    if (v) {
      for (let i = v[0]; i < v[1]; i++)
        if (/^\s+rules\s*:/.test(lines[i]!)) {
          const ri = indentOf(lines[i]!);
          return splice(lines, blockEnd(lines, i, ri), reindent(`- ${expr}`, ri + 2));
        }
    }
    const m = lastStep(lines, pipe, pend, 'mapping');
    if (!m) return { text: yaml, cursor: 0, line: pipe + 1, message: 'Serve prima un passo mapping.' };
    const src = stepName(lines, m[0], m[1]) ?? 'nuovo_mapping';
    const ind = indentOf(lines[m[0]]!);
    return splice(lines, m[1], reindent(`- name: ${src}_validi\n  type: validate\n  source: ${src}\n  rules:\n    - ${expr}`, ind));
  }
  const top = findTopKey(lines, 'mapping');
  if (top < 0) return { text: yaml, cursor: 0, line: 1, message: 'Serve prima un blocco mapping.' };
  const end = blockEnd(lines, top, 0);
  let vp = -1;
  let fields = -1;
  for (let i = top; i < end; i++) {
    if (/^\s+validate_post\s*:/.test(lines[i]!)) vp = i;
    if (/^\s+fields\s*:\s*$/.test(lines[i]!)) fields = i;
  }
  if (vp >= 0) {
    const vi = indentOf(lines[vp]!);
    return splice(lines, blockEnd(lines, vp, vi), reindent(`- ${expr}`, vi + 2));
  }
  if (fields < 0) return { text: yaml, cursor: 0, line: top + 1, message: 'Nessun blocco fields nel mapping.' };
  const fi = indentOf(lines[fields]!);
  return splice(lines, blockEnd(lines, fields, fi), `${' '.repeat(fi)}validate_post:\n${reindent(`- ${expr}`, fi + 2)}`);
}

/** Inserisce testo semplice all'offset dato. */
export function insertText(yaml: string, offset: number, text: string): InsertResult {
  const at = Math.max(0, Math.min(offset, yaml.length));
  const out = yaml.slice(0, at) + text + yaml.slice(at);
  return { text: out, cursor: at + text.length, line: yaml.slice(0, at).split('\n').length };
}
