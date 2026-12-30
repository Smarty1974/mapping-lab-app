import { isScalar, LineCounter, parseDocument, type Document } from 'yaml';
import { isEbcdic, normalizeEncoding } from '@mapping-lab/cobol';
import type {
  AddRowsBlock,
  HostFormat,
  OutputDef,
  ParseOptions,
  Diagnostic,
  TimelineBlock,
  OrderBlock,
  SparkSqlEdit,
  DistinctSource,
  TargetSource,
  ExpandBlock,
  FieldDef,
  FileSource,
  InputType,
  JoinSource,
  JoinType,
  MappingBlock,
  ParseResult,
  Policy,
  ReconcileBlock,
  ReduceBlock,
  Severity,
  Source,
  Spec,
  TargetDef,
} from './types';
import { validateSpec } from './validate';
import { lowerPipeline } from './pipeline';

export type PathSeg = string | number;

/** Trasforma `['mapping', 0, 'fields', 'credit']` in `mapping[0].fields.credit`. */
export function formatPath(path: PathSeg[]): string {
  return path.reduce<string>((acc, seg) => (typeof seg === 'number' ? `${acc}[${seg}]` : acc ? `${acc}.${seg}` : seg), '');
}

/** Raccoglie le diagnostiche risolvendo la riga dal documento YAML. */
export class DiagnosticSink {
  readonly items: Diagnostic[] = [];
  constructor(
    private readonly doc?: Document,
    private readonly lines?: LineCounter,
  ) {}

  add(severity: Severity, path: PathSeg[], message: string, offset = 0): void {
    const d: Diagnostic = { severity, message, path: formatPath(path) };
    const pos = this.position(path, offset);
    if (pos) {
      d.line = pos.line;
      d.column = pos.col;
    }
    this.items.push(d);
  }
  error(path: PathSeg[], message: string, offset = 0) {
    this.add('error', path, message, offset);
  }
  warn(path: PathSeg[], message: string, offset = 0) {
    this.add('warning', path, message, offset);
  }

  private position(path: PathSeg[], offset: number): { line: number; col: number } | undefined {
    if (!this.doc || !this.lines) return undefined;
    // Risale il percorso finché trova un nodo con posizione (la chiave può mancare).
    for (let n = path.length; n >= 0; n--) {
      const node = n === 0 ? this.doc.contents : this.doc.getIn(path.slice(0, n), true);
      const range = (node as { range?: [number, number, number] } | undefined)?.range;
      if (range) {
        let start = range[0];
        // Per gli scalari citati l'offset dell'espressione parte dopo l'apice.
        if (n === path.length && isScalar(node) && (node.type === 'QUOTE_DOUBLE' || node.type === 'QUOTE_SINGLE')) start += 1;
        const p = this.lines.linePos(n === path.length ? start + offset : start);
        return { line: p.line, col: p.col };
      }
    }
    return undefined;
  }
}

const INPUT_TYPES: InputType[] = ['csv', 'parquet', 'host', 'json'];
const JOIN_TYPES: JoinType[] = ['inner', 'left', 'right', 'full'];

export type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
export const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v == null ? [] : [v]);
export const str = (v: unknown): string | undefined => (v == null ? undefined : typeof v === 'object' ? undefined : String(v));
export const strList = (v: unknown): string[] => asList(v).map((x) => String(x));

/** Legge il testo YAML, lo normalizza in `Spec` e lo valida. */
export function parseSpec(text: string, options: ParseOptions = {}): ParseResult {
  const lines = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lines, prettyErrors: false, uniqueKeys: true });
  const sink = new DiagnosticSink(doc, lines);

  for (const e of doc.errors) {
    const p = lines.linePos(e.pos[0]);
    sink.items.push({ severity: 'error', message: `YAML non valido: ${e.message.split('\n')[0]}`, path: '', line: p.line, column: p.col });
  }
  for (const w of doc.warnings) {
    const p = lines.linePos(w.pos[0]);
    sink.items.push({ severity: 'warning', message: w.message.split('\n')[0] ?? w.message, path: '', line: p.line, column: p.col });
  }
  if (doc.errors.length) return { spec: null, diagnostics: sink.items };

  const root = doc.toJS({ maxAliasCount: 50 }) as unknown;
  if (!isObj(root)) {
    sink.error([], 'il documento deve essere una mappa (key, sources, targets, mapping, …)');
    return { spec: null, diagnostics: sink.items };
  }

  if ('pipeline' in root) return lowerPipeline(root, doc, sink, options);

  const known = new Set(['key', 'version', 'sources', 'targets', 'mapping', 'expand', 'timeline', 'reduce', 'add_rows', 'order', 'reconcile', 'policy', 'spark_sql']);
  for (const k of Object.keys(root)) if (!known.has(k)) sink.warn([k], `sezione "${k}" sconosciuta: verrà ignorata`);

  const key = str(root.key) ?? '';
  if (!key) sink.error(['key'], 'manca "key": l’identificativo della regola');

  const spec: Spec = {
    key,
    version: str(root.version) ?? '0.0.0',
    sources: readSources(root.sources, doc, sink),
    targets: readTargets(root.targets, sink),
    mapping: readMapping(root.mapping, sink),
    expand: readExpand(root.expand, sink),
    reduce: readReduce(root.reduce, sink),
    timeline: readTimeline(root.timeline),
    order: readOrder(root.order, sink),
    sparkSql: readSparkSql(root.spark_sql, sink),
    addRows: readAddRows(root.add_rows, sink),
    reconcile: readReconcile(root.reconcile, sink),
    policy: readPolicy(root.policy, sink),
    format: 'legacy',
  };

  validateSpec(spec, sink, options);
  return { spec, diagnostics: sink.items };
}

function readSources(raw: unknown, doc: Document, sink: DiagnosticSink): Source[] {
  // Formati ammessi: `sources: { input: [...] }` oppure `sources: [...]`.
  const base: PathSeg[] = isObj(raw) ? ['sources', 'input'] : ['sources'];
  const list = isObj(raw) ? asList(raw.input) : asList(raw);
  if (!list.length) sink.error(['sources'], 'nessuna sorgente dichiarata in sources.input');
  const out: Source[] = [];
  list.forEach((item, i) => {
    const s = readSourceItem(item, [...base, i], doc, sink);
    if (s) out.push(s);
  });
  return out;
}

/** Una sorgente (file, join, distinct, target): usata anche per i passi del formato pipeline. */
export function readSourceItem(item: unknown, p: PathSeg[], doc: Document, sink: DiagnosticSink): Source | undefined {
  if (!isObj(item)) return void sink.error(p, 'ogni sorgente deve essere una mappa con name e type');
  const name = str(item.name);
  if (!name) return void sink.error(p, 'sorgente senza "name"');
  const type = str(item.type)?.toLowerCase();
  if (type === 'distinct') {
    const by = strList(item.by ?? item.group_by);
    const from = str(item.source) ?? str(item.from) ?? '';
    if (!from) sink.error(p, `distinct "${name}": serve "source", la sorgente da cui prendere le righe`);
    if (!by.length) sink.error(p, `distinct "${name}": serve "by", l'elenco delle colonne della chiave`);
    const d: DistinctSource = { kind: 'distinct', name, source: from, by };
    if (item.fields !== undefined) d.fields = readFields(item.fields, [...p, 'fields'], sink);
    return d;
  }
  if (type === 'target') {
    const target = str(item.target) ?? '';
    if (!target) sink.error(p, `sorgente "${name}" di tipo target: serve "target", il target da leggere`);
    const t: TargetSource = { kind: 'target', name, target };
    if (item.fields !== undefined) t.fields = readFields(item.fields, [...p, 'fields'], sink);
    return t;
  }
  if (type === 'join') {
    const on = asList(item.on);
    const conds = on.filter(isObj).map((c) => ({ left: str(c.left) ?? '', right: str(c.right) ?? '' }));
    const kinds = new Set(on.filter(isObj).map((c) => (str(c.type) ?? str(item.how) ?? 'inner').toLowerCase()));
    let how = (str(item.how) ?? [...kinds][0] ?? 'inner').toLowerCase() as JoinType;
    if (kinds.size > 1) sink.warn([...p, 'on'], `tipi di join diversi tra le condizioni (${[...kinds].join(', ')}): uso "${how}"`);
    if (!JOIN_TYPES.includes(how)) {
      sink.error([...p, 'on'], `tipo di join "${how}" non valido (ammessi: ${JOIN_TYPES.join(', ')})`);
      how = 'inner';
    }
    if (!conds.length) sink.error([...p, 'on'], `join "${name}" senza condizioni "on"`);
    conds.forEach((c, j) => {
      if (!c.left || !c.right) sink.error([...p, 'on', j], 'ogni condizione richiede "left" e "right"');
    });
    const join: JoinSource = { kind: 'join', name, left: str(item.left) ?? '', right: str(item.right) ?? '', how, on: conds };
    if (item.fields !== undefined) join.fields = readFields(item.fields, [...p, 'fields'], sink);
    if (!str(item.left) || !str(item.right)) sink.error(p, `join "${name}": servono "left" e "right"`);
    return join;
  }
  if (!type || !INPUT_TYPES.includes(type as InputType)) {
    sink.error([...p, 'type'], `tipo "${type ?? ''}" non valido (ammessi: ${[...INPUT_TYPES, 'join', 'distinct', 'target'].join(', ')})`);
  }
  const src: FileSource = { kind: 'file', name, type: (type as InputType) ?? 'csv', separator: ',' };
  if (type === 'csv') {
    const node = doc.getIn([...p, 'separator'], true);
    const sep = str(item.separator);
    if (isScalar(node) && (node.type === 'BLOCK_LITERAL' || node.type === 'BLOCK_FOLDED') && !String(node.value).trim()) {
      // `separator: |` in YAML apre un blocco di testo (vuoto), non è il carattere pipe.
      src.separator = node.type === 'BLOCK_LITERAL' ? '|' : '>';
      sink.warn([...p, 'separator'], `"separator: ${src.separator}" per YAML è un blocco di testo vuoto; interpretato come "${src.separator}". Scrivi separator: "${src.separator}"`);
    } else if (sep != null) {
      src.separator = sep === '\\t' ? '\t' : sep;
      if (src.separator.length !== 1) sink.error([...p, 'separator'], 'il separatore deve essere un solo carattere');
    }
  }
  if (type === 'host') {
    src.copybook = str(item.copybook);
    if (!src.copybook) sink.error(p, `sorgente host "${name}": serve "copybook" (nome nella libreria o testo del copybook)`);
    src.host = readHost(item, p, sink);
  }
  if (type === 'csv' || type === 'json') {
    const enc = str(item.encoding);
    if (enc) {
      const e = normalizeEncoding(enc);
      if (!e || isEbcdic(e)) sink.error([...p, 'encoding'], `encoding "${enc}" non valido per un file ${type} (utf-8, latin1, cp1252)`);
      else src.encoding = e;
    }
  }
  const path = readPath(item.path, [...p, 'path'], sink);
  if (path) src.path = path;
  if (item.fields !== undefined) src.fields = readFields(item.fields, [...p, 'fields'], sink);
  return src;
}

function readTargets(raw: unknown, sink: DiagnosticSink): TargetDef[] {
  const list = asList(raw);
  if (!list.length) sink.error(['targets'], 'nessun target dichiarato');
  return list.flatMap((item, i) => {
    if (!isObj(item)) {
      sink.error(['targets', i], 'ogni target deve essere una mappa con "schema"');
      return [];
    }
    const schema = str(item.schema) ?? str(item.name);
    if (!schema) {
      sink.error(['targets', i], 'target senza "schema"');
      return [];
    }
    const [name, version] = schema.split('@') as [string, string | undefined];
    return [{ name, version, rejected: str(item.rejected) ?? `${name}_scarti`, output: readOutput(item.output, ['targets', i, 'output'], sink) }];
  });
}

/** Opzioni del formato host: code page, record fissi/variabili, virgola mobile, arrotondamento. */
export function readHost(item: Obj, p: PathSeg[], sink: DiagnosticSink): HostFormat {
  const h: HostFormat = { encoding: 'cp037', record: 'fixed', float: 'ibm', rounding: 'truncate' };
  const encRaw = str(item.encoding);
  if (encRaw) {
    const enc = normalizeEncoding(encRaw);
    if (!enc)
      sink.error(
        [...p, 'encoding'],
        `code page "${encRaw}" non supportata (EBCDIC per i dataset in binario: cp037, cp1140, cp280, cp1144, cp500, cp273; file di testo: latin1, cp1252, utf-8)`,
      );
    else h.encoding = enc;
  }
  const rec = str(item.record)?.toLowerCase();
  if (rec) {
    if (['fixed', 'f', 'fb'].includes(rec)) h.record = 'fixed';
    else if (['variable', 'v', 'vb'].includes(rec)) h.record = 'variable';
    else if (['lines', 'line', 'text', 'testo', 'righe'].includes(rec)) h.record = 'lines';
    else sink.error([...p, 'record'], `record "${rec}" non valido (fixed, variable o lines; oppure F, FB, V, VB)`);
  }
  if (h.encoding === 'utf-8' && h.record !== 'lines')
    sink.error([...p, 'encoding'], 'utf-8 vale solo per i file di testo: usa anche record: lines (oppure encoding: latin1 o cp1252 per record a lunghezza fissa)');
  const fl = str(item.float)?.toLowerCase();
  if (fl) {
    if (fl === 'ibm' || fl === 'hfp') h.float = 'ibm';
    else if (fl === 'ieee') h.float = 'ieee';
    else sink.error([...p, 'float'], `float "${fl}" non valido (ibm / ieee)`);
  }
  const opts = isObj(item.options) ? item.options : {};
  if (opts.display_pic_always_string === true || item.display_pic_always_string === true) h.displayAsText = true;
  const ro = str(item.rounding)?.toLowerCase();
  if (ro) {
    if (ro === 'truncate' || ro === 'round') h.rounding = ro;
    else sink.error([...p, 'rounding'], `rounding "${ro}" non valido (truncate / round)`);
  }
  return h;
}

export function readOutput(raw: unknown, p: PathSeg[], sink: DiagnosticSink): OutputDef {
  const out: OutputDef = { format: 'csv', separator: ',' };
  if (raw == null) return out;
  if (!isObj(raw)) {
    sink.error(p, '"output" deve essere una mappa (format, copybook, encoding, …)');
    return out;
  }
  const f = (str(raw.format) ?? 'csv').toLowerCase();
  if (f !== 'csv' && f !== 'json' && f !== 'host') sink.error([...p, 'format'], `format "${f}" non valido (csv, json, host)`);
  else out.format = f;
  if (out.format === 'csv' && str(raw.separator)) out.separator = str(raw.separator)!;
  if (out.format === 'host') {
    out.copybook = str(raw.copybook);
    if (!out.copybook) sink.error(p, 'output host: serve "copybook" con il tracciato di uscita');
    out.host = readHost(raw, p, sink);
  }
  const path = readPath(raw.path, [...p, 'path'], sink);
  if (path) out.path = path;
  const rp = readPath(raw.rejected_path, [...p, 'rejected_path'], sink);
  if (rp) out.rejectedPath = rp;
  return out;
}

/** Percorso ufficiale: testo su una riga (file system, HDFS, s3a://, abfss:// …). */
export function readPath(raw: unknown, p: PathSeg[], sink: DiagnosticSink): string | undefined {
  if (raw == null || raw === '') return undefined;
  if (typeof raw !== 'string') {
    sink.error(p, 'il percorso deve essere un testo, es. path: /dati/prod/deroghe.txt');
    return undefined;
  }
  const v = raw.trim();
  if (/[\r\n']/.test(v)) {
    sink.error(p, 'il percorso non può contenere a capo o apici singoli');
    return undefined;
  }
  return v || undefined;
}

export function readFields(raw: unknown, path: PathSeg[], sink: DiagnosticSink): FieldDef[] {
  if (!isObj(raw)) {
    sink.error(path, '"fields" deve essere una mappa campo: espressione');
    return [];
  }
  return Object.entries(raw).map(([name, v]) => {
    if (v == null || typeof v === 'object') sink.error([...path, name], `campo "${name}" senza espressione`);
    return { name, expr: typeof v === 'string' ? v : v == null ? '' : typeof v === 'object' ? '' : JSON.stringify(v) };
  });
}

function readMapping(raw: unknown, sink: DiagnosticSink): MappingBlock[] {
  const list = asList(raw);
  if (!list.length) sink.error(['mapping'], 'nessun blocco "mapping"');
  return list.flatMap((item, i) => {
    if (!isObj(item)) return [];
    return [
      {
        target: str(item.target) ?? '',
        source: str(item.source) ?? '',
        ...(str(item.where) ? { where: str(item.where) } : {}),
        fields: readFields(item.fields, ['mapping', i, 'fields'], sink),
        validatePost: strList(item.validate_post),
      },
    ];
  });
}

export function readExpand(raw: unknown, sink: DiagnosticSink, at: (i: number) => PathSeg[] = (i) => ['expand', i]): ExpandBlock[] {
  return asList(raw).flatMap((item, i) => {
    if (!isObj(item)) return [];
    const how = (str(item.how) ?? 'unpivot').toLowerCase();
    if (how !== 'unpivot' && how !== 'split') sink.error([...at(i), 'how'], `modalità "${how}" non supportata (unpivot, split)`);
    return [
      {
        target: str(item.target) ?? '',
        how: how === 'split' ? 'split' : 'unpivot',
        columns: strList(item.columns),
        into: str(item.into) ?? '',
        drop: strList(item.drop),
        skipNull: item.skip_null !== false,
        separator: str(item.separator) ?? ',',
      } satisfies ExpandBlock,
    ];
  });
}

function readReduce(raw: unknown, sink: DiagnosticSink): ReduceBlock[] {
  return asList(raw).flatMap((item, i) => {
    if (!isObj(item)) return [];
    return [
      {
        target: str(item.target) ?? '',
        groupBy: strList(item.group_by),
        keep: str(item.keep) ?? 'first',
        maintain: strList(item.maintain),
        aggregate: item.aggregate == null ? [] : readFields(item.aggregate, ['reduce', i, 'aggregate'], sink),
      },
    ];
  });
}

export function readTimeline(raw: unknown): TimelineBlock[] {
  return asList(raw).flatMap((item) => {
    if (!isObj(item)) return [];
    const priority = str(item.priority);
    return [
      {
        target: str(item.target) ?? '',
        groupBy: strList(item.group_by),
        from: str(item.from) ?? '',
        to: str(item.to) ?? '',
        ...(priority ? { priority } : {}),
        merge: strList(item.merge),
      } satisfies TimelineBlock,
    ];
  });
}

export function readSparkSql(raw: unknown, sink: DiagnosticSink): SparkSqlEdit[] {
  return asList(raw).flatMap((item, i): SparkSqlEdit[] => {
    const p: PathSeg[] = ['spark_sql', i];
    if (!isObj(item)) {
      sink.error(p, 'ogni modifica è un oggetto: key (o after) e sql, oppure remove: true');
      return [];
    }
    const e: SparkSqlEdit = {};
    const key = str(item.key);
    const after = str(item.after);
    const sql = typeof item.sql === 'string' ? item.sql.replace(/\s+$/, '') : undefined;
    if (key) e.key = key;
    if (after) e.after = after;
    if (sql) e.sql = sql;
    if (item.remove === true) e.remove = true;
    const base = str(item.base);
    if (base) e.base = base;
    if (!key && !after) sink.error(p, 'indica key (istruzione da sostituire o togliere) oppure after (dove aggiungere)');
    else if (key && after) sink.error(p, 'key e after insieme: una modifica sostituisce (key) oppure aggiunge (after)');
    else if (key && !sql && !e.remove) sink.error(p, `${key}: manca sql (oppure remove: true)`);
    else if (after && !sql) sink.error(p, 'istruzione aggiunta senza sql');
    return [e];
  });
}

export function readOrder(raw: unknown, sink: DiagnosticSink, at: (i: number) => PathSeg[] = (i) => ['order', i]): OrderBlock[] {
  return asList(raw).flatMap((item, i) => {
    if (!isObj(item)) return [];
    const by = strList(item.by).map((x) => {
      const m = /^\s*([\w$]+)(?:\s+(asc|desc))?\s*$/i.exec(x);
      if (!m) sink.error([...at(i), 'by'], `"${x}": scrivi il nome del campo, eventualmente seguito da asc o desc`);
      return { field: m ? m[1]! : x.trim(), desc: m?.[2]?.toLowerCase() === 'desc' };
    });
    const block: OrderBlock = { target: str(item.target) ?? '', by };
    const n = item.number;
    if (n != null) {
      if (!isObj(n)) sink.error([...at(i), 'number'], 'number: indica almeno field (campo del progressivo)');
      else {
        const start = n.start == null ? 1 : Number(n.start);
        const width = n.width == null ? undefined : Number(n.width);
        if (!Number.isInteger(start)) sink.error([...at(i), 'number', 'start'], 'start: un numero intero');
        if (width !== undefined && !(Number.isInteger(width) && width > 0)) sink.error([...at(i), 'number', 'width'], 'width: un intero maggiore di zero');
        block.number = { field: str(n.field) ?? '', per: strList(n.per), start: Number.isInteger(start) ? start : 1, ...(width !== undefined && Number.isInteger(width) && width > 0 ? { width } : {}) };
      }
    }
    return [block];
  });
}

function readAddRows(raw: unknown, sink: DiagnosticSink): AddRowsBlock[] {
  return asList(raw).flatMap((item, i) => {
    if (!isObj(item)) return [];
    return [{ target: str(item.target) ?? '', source: str(item.source) ?? '', fields: readFields(item.fields, ['add_rows', i, 'fields'], sink) }];
  });
}

function readReconcile(raw: unknown, _sink: DiagnosticSink): ReconcileBlock[] {
  return asList(raw).flatMap((item) => (isObj(item) ? [{ target: str(item.target) ?? '', checks: strList(item.checks) }] : []));
}

export function readPolicy(raw: unknown, sink: DiagnosticSink, base: PathSeg[] = ['policy'], fallback?: Policy): Policy {
  const policy: Policy = fallback ? { ...fallback } : { acceptance: 'strict', scope: 'rows', minRate: 1, reconcile: 'block' };
  if (raw == null) return policy;
  if (!isObj(raw)) {
    sink.error(base, '"policy" deve essere una mappa');
    return policy;
  }
  const acc = (str(raw.acceptance) ?? policy.acceptance).toLowerCase();
  if (acc !== 'threshold' && acc !== 'strict' && acc !== 'lenient') sink.error([...base, 'acceptance'], `acceptance "${acc}" non valida (threshold, strict, lenient)`);
  else policy.acceptance = acc;
  const th = isObj(raw.threshold) ? raw.threshold : raw;
  const rate = th.min_rate == null ? undefined : Number(th.min_rate);
  if (policy.acceptance === 'threshold') {
    if (rate == null && fallback?.acceptance === 'threshold') policy.minRate = fallback.minRate;
    else if (rate == null || Number.isNaN(rate) || rate < 0 || rate > 1) sink.error([...base, ...(isObj(raw.threshold) ? ['threshold'] : []), 'min_rate'], 'min_rate deve essere un numero tra 0 e 1');
    else policy.minRate = rate;
    const scope = str(th.scope) ?? 'rows';
    if (scope !== 'rows') sink.warn([...base, ...(isObj(raw.threshold) ? ['threshold'] : []), 'scope'], `scope "${scope}" non supportato: uso "rows"`);
  }
  const rec = str(raw.reconcile);
  if (rec === 'warn' || rec === 'block') policy.reconcile = rec;
  return policy;
}

