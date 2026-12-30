import { isMap, isScalar, isSeq, parseDocument, type Pair, type YAMLMap } from 'yaml';
import type { SparkSqlEdit } from './types';

/**
 * Imposta (o toglie, con valore vuoto) una chiave di una sorgente o del blocco output di un target modificando
 * solo le righe interessate: commenti, ordine e formattazione dello YAML restano come sono.
 */
export type PathTarget = { kind: 'source'; name: string } | { kind: 'target'; name: string };

export function setYamlKey(yaml: string, where: PathTarget, key: string, value: string): { yaml: string } | { error: string } {
  const doc = parseDocument(yaml, { keepSourceTokens: true });
  if (doc.errors.length) return { error: 'correggi prima gli errori di sintassi dello YAML' };
  let item: YAMLMap | null = null;
  if (where.kind === 'source') {
    const list = doc.has('pipeline') ? doc.get('pipeline', true) : doc.getIn(['sources', 'input'], true);
    if (isSeq(list)) item = (list.items.find((x) => isMap(x) && String(x.get('name') ?? '') === where.name) as YAMLMap) ?? null;
  } else {
    const list = doc.get('targets', true);
    if (isSeq(list))
      item =
        (list.items.find((x) => isMap(x) && String(x.get('schema') ?? x.get('name') ?? '').split('@')[0] === where.name) as YAMLMap) ??
        (list.items.find((x) => isMap(x) && String(x.get('source') ?? '') === where.name) as YAMLMap) ??
        null;
  }
  if (!item) return { error: `${where.kind === 'source' ? 'sorgente' : 'target'} "${where.name}" non trovato nello YAML` };
  if (where.kind === 'source') return setInMap(yaml, item, key, value);
  const out = item.get('output', true);
  if (isMap(out)) return setInMap(yaml, out, key, value);
  if (out != null) return { error: `il blocco output di "${where.name}" non è una mappa: modificalo a mano` };
  if (!value) return { yaml };
  // nessun blocco output: si aggiunge in fondo al target
  const col = keyColumn(yaml, item);
  const at = lineEnd(yaml, lastEnd(item));
  const pad = ' '.repeat(col);
  return { yaml: `${yaml.slice(0, at)}\n${pad}output:\n${pad}  ${key}: ${scalar(value)}${yaml.slice(at)}` };
}

function setInMap(yaml: string, map: YAMLMap, key: string, value: string): { yaml: string } | { error: string } {
  if (map.flow) return { error: 'blocco scritto su una riga ({ … }): aggiungi il percorso a mano' };
  const pair = map.items.find((p) => isScalar(p.key) && p.key.value === key) as Pair<{ range?: [number, number, number] }, { range?: [number, number, number] }> | undefined;
  if (pair) {
    const kr = (pair.key as { range?: [number, number, number] }).range;
    const vr = (pair.value as { range?: [number, number, number] } | null)?.range;
    if (!kr) return { error: 'posizione della chiave non trovata' };
    if (!value) {
      const from = yaml.lastIndexOf('\n', kr[0] - 1) + 1;
      const to = lineEnd(yaml, vr ? vr[1] : kr[1]);
      return { yaml: yaml.slice(0, from) + yaml.slice(to + (yaml[to] === '\n' ? 1 : 0)) };
    }
    if (vr) return { yaml: yaml.slice(0, vr[0]) + scalar(value) + yaml.slice(vr[1]) };
    const colon = yaml.indexOf(':', kr[1]);
    return { yaml: `${yaml.slice(0, colon + 1)} ${scalar(value)}${yaml.slice(colon + 1)}` };
  }
  if (!value) return { yaml };
  // dopo name/type (sorgenti) o in fondo al blocco
  const after = (['type', 'name', 'schema'].map((k) => map.items.find((p) => isScalar(p.key) && p.key.value === k)).find(Boolean) as Pair | undefined) ?? map.items[map.items.length - 1];
  const col = keyColumn(yaml, map);
  const endOf = after ? valueEnd(after) : null;
  if (endOf === null) return { error: 'posizione nel blocco non trovata' };
  const at = lineEnd(yaml, endOf);
  return { yaml: `${yaml.slice(0, at)}\n${' '.repeat(col)}${key}: ${scalar(value)}${yaml.slice(at)}` };
}

function valueEnd(p: Pair): number | null {
  const vr = (p.value as { range?: [number, number, number] } | null)?.range;
  const kr = (p.key as { range?: [number, number, number] } | null)?.range;
  return vr ? Math.max(vr[0], vr[1] - 1) : kr ? kr[1] : null;
}

function lastEnd(map: YAMLMap): number {
  let end = 0;
  for (const p of map.items) end = Math.max(end, valueEnd(p) ?? 0);
  return end;
}

/** Colonna della prima chiave della mappa (per `- name:` è quella dopo il trattino). */
function keyColumn(yaml: string, map: YAMLMap): number {
  const kr = (map.items[0]?.key as { range?: [number, number, number] } | null)?.range;
  if (!kr) return 2;
  return kr[0] - (yaml.lastIndexOf('\n', kr[0] - 1) + 1);
}

function lineEnd(yaml: string, offset: number): number {
  const i = yaml.indexOf('\n', offset);
  return i === -1 ? yaml.length : i;
}

/** Valore YAML: senza virgolette se non servono, altrimenti tra doppi apici. */
function scalar(v: string): string {
  return /^[\w./~$-][\w./~$:@+=-]*$/.test(v) && !/: |:$/.test(v) && !/^(true|false|null|yes|no|on|off|~)$/i.test(v) ? v : JSON.stringify(v);
}

const SQL_NOTE = [
  '# Modifiche manuali allo Spark SQL (editor Spark SQL del laboratorio): sostituiscono (key), aggiungono (after)',
  '# o tolgono (remove) istruzioni dello script generato. Il laboratorio esegue lo YAML, non queste modifiche.',
];

/** Scrive (o toglie, se vuoto) il blocco spark_sql in fondo allo YAML, lasciando il resto com'è. */
export function setSparkSqlBlock(yaml: string, edits: SparkSqlEdit[]): string {
  const doc = parseDocument(yaml, { keepSourceTokens: true });
  let text = yaml;
  const root = doc.contents;
  if (isMap(root)) {
    const pair = root.items.find((p) => isScalar(p.key) && p.key.value === 'spark_sql');
    const kr = (pair?.key as { range?: [number, number, number] } | undefined)?.range;
    if (pair && kr) {
      const vr = (pair.value as { range?: [number, number, number] } | null)?.range;
      let from = yaml.lastIndexOf('\n', kr[0] - 1) + 1;
      // anche la nota scritta qui sopra
      for (const note of [...SQL_NOTE].reverse()) {
        const prev = yaml.lastIndexOf('\n', from - 2) + 1;
        if (from > 0 && yaml.slice(prev, from - 1) === note) from = prev;
      }
      let to = vr ? vr[2] : kr[1];
      // la fine del blocco: fino alla prossima chiave di primo livello
      const next = root.items[root.items.indexOf(pair) + 1];
      const nr = (next?.key as { range?: [number, number, number] } | undefined)?.range;
      if (nr) to = Math.min(Math.max(to, kr[1]), yaml.lastIndexOf('\n', nr[0] - 1) + 1);
      else to = yaml.length;
      text = yaml.slice(0, from) + yaml.slice(to);
    }
  }
  text = text.replace(/\s+$/, '') + '\n';
  if (!edits.length) return text;
  const lines = ['', ...SQL_NOTE, 'spark_sql:'];
  for (const e of edits) {
    lines.push(e.key ? `  - key: ${e.key}` : `  - after: ${e.after}`);
    if (e.base) lines.push(`    base: ${JSON.stringify(e.base)}`);
    if (e.remove) lines.push('    remove: true');
    if (e.sql) {
      lines.push('    sql: |');
      for (const l of e.sql.replace(/\s+$/, '').split('\n')) lines.push(l.trim() ? `      ${l.replace(/\s+$/, '')}` : '');
    }
  }
  return text + lines.join('\n') + '\n';
}
