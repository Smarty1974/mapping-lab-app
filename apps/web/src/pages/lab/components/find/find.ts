/** Ricerca nel testo per l'editor YAML e la vista Spark SQL: testo semplice o espressione regolare. */
export interface FindOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

export interface Match {
  start: number;
  end: number;
}

export const MAX_MATCHES = 5000;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Espressione regolare (globale) per la ricerca, o il motivo per cui non è valida. */
export function searchRegExp(query: string, o: FindOptions): RegExp | string | null {
  if (!query) return null;
  let src = o.regex ? query : escape(query);
  if (o.wholeWord) src = `(?<![\\w$])(?:${src})(?![\\w$])`;
  try {
    return new RegExp(src, `g${o.caseSensitive ? '' : 'i'}m`);
  } catch (e) {
    return e instanceof Error ? e.message.replace(/^Invalid regular expression: /, '') : 'espressione non valida';
  }
}

export function findMatches(text: string, re: RegExp | null): { matches: Match[]; truncated: boolean } {
  const matches: Match[] = [];
  if (!re) return { matches, truncated: false };
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m[0].length === 0) {
      // le corrispondenze vuote (es. ^ o \b) non servono: si va avanti di un carattere
      re.lastIndex++;
      continue;
    }
    matches.push({ start: m.index, end: m.index + m[0].length });
    if (matches.length >= MAX_MATCHES) return { matches, truncated: true };
  }
  return { matches, truncated: false };
}

/** Sostituzione di una corrispondenza: con le regex vale la sintassi di JavaScript ($1, $<nome>, $&, $$). */
export function replacementFor(text: string, m: Match, re: RegExp, replacement: string, o: FindOptions): string {
  if (!o.regex) return replacement;
  const sticky = new RegExp(re.source, re.flags.replace('g', '') + 'y');
  sticky.lastIndex = m.start;
  const r = sticky.exec(text);
  if (!r) return replacement;
  return replacement.replace(/\$(\$|&|`|'|\d{1,2}|<([^>]*)>)/g, (all, k: string, name?: string) => {
    if (k === '$') return '$';
    if (k === '&') return r[0];
    if (k === '`') return text.slice(0, m.start);
    if (k === "'") return text.slice(m.end);
    if (name !== undefined) return r.groups?.[name] ?? '';
    const i = Number(k);
    return i > 0 && i < r.length ? (r[i] ?? '') : all;
  });
}

/** Tutte le sostituzioni in un colpo: il testo nuovo e quante sono. */
export function replaceAll(text: string, re: RegExp, replacement: string, o: FindOptions): { text: string; count: number } {
  const { matches } = findMatches(text, re);
  let out = '';
  let last = 0;
  for (const m of matches) {
    out += text.slice(last, m.start) + replacementFor(text, m, re, replacement, o);
    last = m.end;
  }
  return { text: out + text.slice(last), count: matches.length };
}

/** Corrispondenze per riga (colonne nella riga), anche di quelle che attraversano più righe. */
export function matchesByLine(lines: string[], matches: Match[]): Map<number, { from: number; to: number; index: number }[]> {
  const out = new Map<number, { from: number; to: number; index: number }[]>();
  if (!matches.length) return out;
  const starts: number[] = [];
  let off = 0;
  for (const l of lines) {
    starts.push(off);
    off += l.length + 1;
  }
  let line = 0;
  matches.forEach((m, index) => {
    while (line + 1 < starts.length && starts[line + 1]! <= m.start) line++;
    for (let l = line; l < lines.length && starts[l]! < m.end; l++) {
      const from = Math.max(0, m.start - starts[l]!);
      const to = Math.min(lines[l]!.length, m.end - starts[l]!);
      if (to > from) {
        const list = out.get(l) ?? [];
        list.push({ from, to, index });
        out.set(l, list);
      }
    }
  });
  return out;
}

/** Riga (0-based) e colonna di un offset. */
export function lineOf(text: string, offset: number): { line: number; column: number } {
  let line = 0;
  let last = -1;
  for (let i = text.indexOf('\n'); i !== -1 && i < offset; i = text.indexOf('\n', i + 1)) {
    line++;
    last = i;
  }
  return { line, column: offset - last - 1 };
}
