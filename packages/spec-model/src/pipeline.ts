import type { Document } from 'yaml';
import { columnsOf } from '@mapping-lab/cobol';
import { layoutOf } from './copybooks';
import { parseExpr, walkExpr, type Expr } from './expr';
import {
  asList,
  type DiagnosticSink,
  isObj,
  readExpand,
  readFields,
  readOrder,
  readOutput,
  readPath,
  readPolicy,
  readSourceItem,
  readSparkSql,
  readTimeline,
  str,
  strList,
  type Obj,
  type PathSeg,
} from './parse';
import type {
  AddRowsBlock,
  ExpandBlock,
  FieldDef,
  FilterSource,
  MappingBlock,
  OrderBlock,
  ParseOptions,
  ParseResult,
  Policy,
  ReconcileBlock,
  ReduceBlock,
  ReportDef,
  Severity,
  Source,
  Spec,
  TargetDef,
  TargetSource,
  TimelineBlock,
} from './types';
import { validateSpec } from './validate';

/**
 * Formato pipeline: una lista di passi con un nome, ognuno legge i passi precedenti; i target dicono quali passi
 * sono le uscite. Qui si traduce nel modello interno (sorgenti, target con mapping/expand/timeline/reduce/…):
 *  - i passi che leggono un file, join, distinct e filter diventano sorgenti (colonne src.<passo>.<campo>);
 *  - mapping, validate, expand, timeline, reduce, union e order diventano target, intermedi o di uscita; passi
 *    consecutivi letti una sola volta confluiscono nello stesso target (stesso codice di prima, stesse prestazioni);
 *  - un passo intermedio letto da un altro passo è una sorgente di tipo target.
 * Le diagnostiche della validazione tornano sul percorso del passo nel YAML.
 */

export const STEP_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FILE_TYPES = ['csv', 'json', 'parquet', 'host'];
export const STEP_TYPES = [...FILE_TYPES, 'join', 'distinct', 'filter', 'mapping', 'validate', 'expand', 'timeline', 'reduce', 'union', 'order'];
const RANK = { mapping: 0, validate: 1, expand: 2, timeline: 3, reduce: 4, add_rows: 5, order: 6 } as const;

interface TNode {
  id: number;
  /** Ultimo passo confluito: il nome con cui lo leggono gli altri passi. */
  step: string;
  exportedAs?: string;
  out?: { version?: string; rejected?: string; output: TargetDef['output']; policy?: Policy; index: number };
  /** Letto da altri passi o esportato: non riceve più passi. */
  closed: boolean;
  dead: boolean;
  rank: number;
  columns: string[];
  blocks: MappingBlock[];
  expand: ExpandBlock[];
  timeline: TimelineBlock[];
  reduce: ReduceBlock[];
  addRows: AddRowsBlock[];
  order: OrderBlock[];
  /** Oggetti con il nome del target, impostato alla fine. */
  refs: { target: string }[];
  path: PathSeg[];
}

interface NsNode {
  kind: 'ns';
  /** Nome della sorgente interna. */
  name: string;
  namespaces: string[];
  /** Colonne di ogni namespace (undefined = non note). */
  cols: Map<string, string[] | undefined>;
}
interface FlatNode {
  kind: 'flat';
  t: TNode;
  ns?: NsNode;
}
type Node = NsNode | FlatNode;

interface Origin {
  path: PathSeg[];
  /** Il resto del percorso interno non esiste nel YAML (campi generati). */
  drop?: boolean;
  rename?: Record<string, string>;
  /** Percorsi esatti di singoli elementi, es. validate_post.0 → pipeline[3].rules[0]. */
  items?: Map<string, PathSeg[]>;
}

interface RemapSink extends DiagnosticSink {
  readonly entries: { from: PathSeg[]; o: Origin }[];
}

/** Riporta le diagnostiche dal modello interno ai percorsi del YAML pipeline (classe creata qui: parse.ts importa questo modulo). */
function remapSink(base: DiagnosticSink): RemapSink {
  const Base = base.constructor as typeof DiagnosticSink;
  class Remap extends Base {
    readonly entries: { from: PathSeg[]; o: Origin }[] = [];
    override add(severity: Severity, path: PathSeg[], message: string, offset = 0): void {
      base.add(severity, this.map(path), message, offset);
    }
    private map(path: PathSeg[]): PathSeg[] {
      let best: { from: PathSeg[]; o: Origin } | undefined;
      for (const e of this.entries)
        if (e.from.length <= path.length && e.from.every((s, i) => s === path[i]) && (!best || e.from.length > best.from.length)) best = e;
      if (!best) return path;
      const rest = path.slice(best.from.length);
      if (rest.length >= 2 && best.o.items?.has(`${rest[0]}.${rest[1]}`)) return [...best.o.items.get(`${rest[0]}.${rest[1]}`)!, ...rest.slice(2)];
      if (best.o.drop) return best.o.path;
      if (rest.length && typeof rest[0] === 'string' && best.o.rename?.[rest[0]]) rest[0] = best.o.rename[rest[0]]!;
      return [...best.o.path, ...rest];
    }
  }
  return new Remap();
}

/** Antepone src.<ns>. ai nomi semplici che non sono campi del passo stesso. */
export function qualify(text: string, ns: string | undefined, local: Set<string>): string {
  if (!ns || !text.trim()) return text;
  let e;
  try {
    e = parseExpr(text);
  } catch {
    return text;
  }
  const at: number[] = [];
  walkExpr(e, (n) => {
    if (n.type === 'ref' && n.path.length === 1 && !n.path[0]!.startsWith('$') && !local.has(n.path[0]!)) at.push(n.pos);
  });
  let out = text;
  for (const p of at.sort((a, b) => b - a)) out = `${out.slice(0, p)}src.${ns}.${out.slice(p)}`;
  return out;
}

export function lowerPipeline(root: Obj, doc: Document, sink: DiagnosticSink, options: ParseOptions): ParseResult {
  const known = new Set(['key', 'version', 'pipeline', 'targets', 'reconcile', 'policy', 'report', 'spark_sql']);
  for (const k of Object.keys(root)) if (!known.has(k)) sink.warn([k], `sezione "${k}" sconosciuta: verrà ignorata`);
  const key = str(root.key) ?? '';
  if (!key) sink.error(['key'], 'manca "key": l’identificativo della regola');
  const steps = asList(root.pipeline);
  if (!steps.length) sink.error(['pipeline'], 'nessun passo in pipeline');
  const targetItems = asList(root.targets);
  if (!targetItems.length) sink.error(['targets'], 'nessun target: indica quali passi sono le uscite (source: <passo>)');

  // ── chi legge chi: un passo letto una sola volta può confluire nel passo che lo legge
  const consumers = new Map<string, number>();
  const use = (n: string | undefined) => n && consumers.set(n, (consumers.get(n) ?? 0) + 1);
  for (const it of steps) {
    if (!isObj(it)) continue;
    use(str(it.source));
    use(str(it.left));
    use(str(it.right));
    for (const s of strList(it.sources)) use(s);
  }
  const exports = new Map<string, number>();
  for (const it of targetItems) if (isObj(it) && str(it.source)) exports.set(str(it.source)!, (exports.get(str(it.source)!) ?? 0) + 1);
  const reconcileRaw = asList(root.reconcile);
  for (const it of reconcileRaw) if (isObj(it)) for (const c of strList(it.checks)) for (const m of c.matchAll(/\bsrc\.([A-Za-z_]\w*)/g)) use(m[1]);

  const sources: Source[] = [];
  const nodes = new Map<string, Node>();
  const tnodes: TNode[] = [];
  const origins = new Map<object, Origin>();
  const stepPath = new Map<string, PathSeg[]>();
  let ids = 0;

  const newT = (step: string, path: PathSeg[]): TNode => {
    const t: TNode = { id: ++ids, step, closed: false, dead: false, rank: 0, columns: [], blocks: [], expand: [], timeline: [], reduce: [], addRows: [], order: [], refs: [], path };
    tnodes.push(t);
    return t;
  };
  const mergeable = (n: Node | undefined, name: string, rank: number): n is FlatNode =>
    !!n && n.kind === 'flat' && !n.t.closed && (consumers.get(name) ?? 0) === 1 && !exports.has(name) && n.t.rank <= rank;

  const ensureNs = (n: Node): NsNode => {
    if (n.kind === 'ns') return n;
    if (n.ns) return n.ns;
    const t = n.t;
    const ts: TargetSource = { kind: 'target', name: t.step, target: '' };
    t.refs.push(ts);
    t.closed = true;
    sources.push(ts);
    origins.set(ts, { path: stepPath.get(t.step) ?? t.path, drop: true });
    n.ns = { kind: 'ns', name: t.step, namespaces: [t.step], cols: new Map([[t.step, [...t.columns]]]) };
    return n.ns;
  };
  const lookup = (name: string | undefined, p: PathSeg[], what: string): Node | undefined => {
    if (!name) {
      sink.error(p, `manca "${what}": il passo da leggere`);
      return undefined;
    }
    const n = nodes.get(name);
    if (!n)
      sink.error(
        p,
        steps.some((x) => isObj(x) && str(x.name) === name) ? `il passo "${name}" va dichiarato prima di quello che lo legge` : `passo "${name}" inesistente`,
      );
    return n;
  };
  /** Colonne note di un passo con namespace (un namespace, o tutti quelli di una join). */
  const nsColumns = (n: NsNode, p: PathSeg[]): { ns: string; col: string }[] | undefined => {
    const out: { ns: string; col: string }[] = [];
    const seen = new Set<string>();
    for (const ns of n.namespaces) {
      const cols = n.cols.get(ns);
      if (!cols) {
        sink.error(p, `colonne di "${ns}" non note: indica il copybook o carica i dati di prova (servono per copiarle tutte)`);
        return undefined;
      }
      for (const c of cols) {
        if (seen.has(c)) {
          sink.warn(p, `colonna "${c}" presente in più namespace di ${n.name}: tengo quella di ${out.find((x) => x.col === c)!.ns}`);
          continue;
        }
        seen.add(c);
        out.push({ ns, col: c });
      }
    }
    return out;
  };
  const copyFields = (n: NsNode, p: PathSeg[]): FieldDef[] => (nsColumns(n, p) ?? []).map((x) => ({ name: x.col, expr: `map(src.${x.ns}.${x.col})` }));
  const copyBlock = (t: TNode, n: NsNode, p: PathSeg[]): MappingBlock => {
    const b: MappingBlock = { target: '', source: n.name, fields: copyFields(n, p), validatePost: [] };
    t.refs.push(b);
    origins.set(b, { path: p, drop: true });
    t.blocks.push(b);
    addCols(t, b.fields.map((f) => f.name));
    return b;
  };
  const addCols = (t: TNode, cols: string[]) => {
    for (const c of cols) if (!t.columns.includes(c)) t.columns.push(c);
  };
  /** Target su cui applicare un passo che lavora sul dataset: lo stesso del passo letto, o uno nuovo che lo copia. */
  const flatFor = (srcName: string, src: Node, rank: number, step: string, p: PathSeg[]): TNode => {
    if (mergeable(src, srcName, rank)) return src.t;
    const t = newT(step, p);
    copyBlock(t, ensureNs(src), p);
    return t;
  };
  const single = (n: NsNode) => (n.namespaces.length === 1 ? n.namespaces[0] : undefined);
  const fileColumns = (s: Source & { kind: 'file' }): string[] | undefined => {
    let cols: string[] | undefined;
    if (s.type === 'host' && s.copybook) {
      const r = layoutOf(s.copybook, options.copybooks);
      if (r.layout) cols = columnsOf(r.layout);
    }
    cols ??= options.columns?.[s.name];
    if (!cols) return undefined;
    const out = [...cols];
    for (const f of s.fields ?? []) if (!out.includes(f.name)) out.push(f.name);
    return out;
  };

  steps.forEach((item, i) => {
    const p: PathSeg[] = ['pipeline', i];
    if (!isObj(item)) return sink.error(p, 'ogni passo è una mappa con name e type');
    const name = str(item.name) ?? '';
    if (!name) return sink.error(p, 'passo senza "name"');
    if (!STEP_NAME.test(name)) sink.error([...p, 'name'], `nome "${name}" non valido: solo lettere, cifre e _ (non può iniziare con una cifra), es. ${name.replace(/[^A-Za-z0-9_]/g, '_').replace(/^(\d)/, '_$1')}`);
    if (nodes.has(name) || stepPath.has(name)) sink.error([...p, 'name'], `passo "${name}" dichiarato due volte`);
    stepPath.set(name, p);
    const type = (str(item.type) ?? '').toLowerCase();
    if (!STEP_TYPES.includes(type)) return sink.error([...p, 'type'], `tipo "${type}" non valido (ammessi: ${STEP_TYPES.join(', ')})`);

    if (FILE_TYPES.includes(type)) {
      const s = readSourceItem(item, p, doc, sink);
      if (!s || s.kind !== 'file') return;
      if (s.fields) for (const f of s.fields) f.expr = qualify(f.expr, name, new Set());
      sources.push(s);
      origins.set(s, { path: p });
      nodes.set(name, { kind: 'ns', name, namespaces: [name], cols: new Map([[name, fileColumns(s)]]) });
      return;
    }
    if (type === 'join') {
      const L = lookup(str(item.left), [...p, 'left'], 'left');
      const R = lookup(str(item.right), [...p, 'right'], 'right');
      const s = readSourceItem(item, p, doc, sink);
      if (!s || s.kind !== 'join' || !L || !R) return;
      const l = ensureNs(L);
      const r = ensureNs(R);
      s.left = l.name;
      s.right = r.name;
      sources.push(s);
      origins.set(s, { path: p });
      const cols = new Map([...l.cols, ...r.cols]);
      const namespaces = [...l.namespaces, ...r.namespaces];
      if (s.fields?.length) {
        namespaces.push(name);
        cols.set(name, s.fields.map((f) => f.name));
      }
      nodes.set(name, { kind: 'ns', name, namespaces, cols });
      return;
    }
    if (type === 'distinct') {
      const S = lookup(str(item.source), [...p, 'source'], 'source');
      const s = readSourceItem(item, p, doc, sink);
      if (!s || s.kind !== 'distinct' || !S) return;
      s.source = ensureNs(S).name;
      if (s.fields) for (const f of s.fields) f.expr = qualify(f.expr, name, new Set());
      sources.push(s);
      origins.set(s, { path: p });
      const cols = s.by.map((b) => (b.includes('.') ? b.slice(b.indexOf('.') + 1) : b));
      for (const f of s.fields ?? []) if (!cols.includes(f.name)) cols.push(f.name);
      nodes.set(name, { kind: 'ns', name, namespaces: [name], cols: new Map([[name, cols]]) });
      return;
    }
    if (type === 'filter') {
      const S = lookup(str(item.source), [...p, 'source'], 'source');
      const rules = strList(item.rules);
      if (!rules.length) sink.error([...p, 'rules'], 'filter senza "rules": le condizioni che le righe devono rispettare');
      if (!S) return;
      const n = ensureNs(S);
      const inner = single(n);
      const f: FilterSource = { kind: 'filter', name, source: n.name, rules: rules.map((r) => qualify(r, inner, new Set())) };
      sources.push(f);
      origins.set(f, { path: p });
      nodes.set(name, inner ? { kind: 'ns', name, namespaces: [name], cols: new Map([[name, n.cols.get(inner)]]) } : { kind: 'ns', name, namespaces: n.namespaces, cols: n.cols });
      return;
    }
    if (type === 'mapping') {
      const S = lookup(str(item.source), [...p, 'source'], 'source');
      const fields = readFields(item.fields, [...p, 'fields'], sink);
      if (!S) return;
      const n = ensureNs(S);
      const local = new Set(fields.map((f) => f.name));
      for (const f of fields) f.expr = qualify(f.expr, single(n), local);
      const t = newT(name, p);
      const b: MappingBlock = { target: '', source: n.name, fields, validatePost: [] };
      t.refs.push(b);
      origins.set(b, { path: p });
      t.blocks.push(b);
      t.columns = fields.map((f) => f.name);
      nodes.set(name, { kind: 'flat', t });
      return;
    }

    // passi sul dataset: validate, expand, timeline, reduce, order, union
    if (type === 'union') {
      const names = strList(item.sources);
      if (names.length < 2) sink.error([...p, 'sources'], 'union: indica almeno due passi in sources');
      const ins = names.map((n, k) => ({ name: n, node: lookup(n, [...p, 'sources', k], 'sources') }));
      if (ins.some((x) => !x.node)) return;
      const pure = (x: { name: string; node?: Node }) => mergeable(x.node, x.name, RANK.validate);
      const ns = (x: { node?: Node }) => x.node!.kind === 'ns';
      let t: TNode;
      if (ins.every((x) => pure(x) || ns(x))) {
        // tutte righe da mapping (o da sorgenti): un solo target con un blocco mapping per lato
        const first = ins[0]!;
        t = pure(first) ? (first.node as FlatNode).t : newT(name, p);
        for (const x of ins) {
          if (pure(x)) {
            const o = (x.node as FlatNode).t;
            if (o === t) continue;
            t.blocks.push(...o.blocks);
            t.refs.push(...o.refs);
            addCols(t, o.columns);
            t.rank = Math.max(t.rank, o.rank);
            o.dead = true;
          } else copyBlock(t, x.node as NsNode, [...p, 'sources', ins.indexOf(x)]);
        }
      } else if (mergeable(ins[0]!.node, ins[0]!.name, RANK.add_rows) && ins.slice(1).every((x) => ns(x) || (pure(x) && (x.node as FlatNode).t.rank === 0 && (x.node as FlatNode).t.blocks.length === 1))) {
        // il primo lato continua il suo target, gli altri si aggiungono in coda (add_rows)
        t = (ins[0]!.node as FlatNode).t;
        ins.slice(1).forEach((x, k) => {
          let a: AddRowsBlock;
          if (ns(x)) {
            const n = x.node as NsNode;
            a = { target: '', source: n.name, fields: copyFields(n, [...p, 'sources', k + 1]) };
            origins.set(a, { path: [...p, 'sources', k + 1], drop: true });
          } else {
            const o = (x.node as FlatNode).t;
            const b = o.blocks[0]!;
            a = { target: '', source: b.source, fields: b.fields };
            origins.set(a, origins.get(b) ?? { path: p });
            o.dead = true;
          }
          t.refs.push(a);
          t.addRows.push(a);
          addCols(t, a.fields.map((f) => f.name));
        });
        t.rank = RANK.add_rows;
      } else {
        t = newT(name, p);
        ins.forEach((x, k) => copyBlock(t, ensureNs(x.node!), [...p, 'sources', k]));
      }
      t.step = name;
      nodes.set(name, { kind: 'flat', t });
      return;
    }

    const S = lookup(str(item.source), [...p, 'source'], 'source');
    if (!S) return;
    const srcName = str(item.source)!;
    if (type === 'validate') {
      const rules = strList(item.rules);
      if (!rules.length) sink.error([...p, 'rules'], 'validate senza "rules": le condizioni che ogni riga deve rispettare');
      const t = flatFor(srcName, S, RANK.validate, name, p);
      for (const b of t.blocks) {
        const o = origins.get(b) ?? { path: p };
        o.items ??= new Map();
        rules.forEach((r, k) => {
          o.items!.set(`validate_post.${b.validatePost.length}`, [...p, 'rules', k]);
          b.validatePost.push(r);
        });
        origins.set(b, o);
      }
      t.rank = Math.max(t.rank, RANK.validate);
      t.step = name;
      nodes.set(name, { kind: 'flat', t });
      return;
    }
    if (type === 'expand') {
      const [b] = readExpand([item], sink, () => p);
      if (!b) return;
      const t = flatFor(srcName, S, RANK.expand, name, p);
      t.refs.push(b);
      t.expand.push(b);
      origins.set(b, { path: p });
      let next = t.columns.filter((c) => !b.drop.includes(c));
      if (!next.includes(b.into)) {
        const idx = b.columns.map((c) => t.columns.indexOf(c)).filter((x) => x >= 0);
        const at = idx.length ? Math.min(...idx) : next.length;
        next.splice(Math.min(at, next.length), 0, b.into);
      }
      t.columns = next;
      t.rank = RANK.expand;
      t.step = name;
      nodes.set(name, { kind: 'flat', t });
      return;
    }
    if (type === 'timeline') {
      const [b] = readTimeline([item]);
      if (!b) return;
      const t = flatFor(srcName, S, RANK.timeline, name, p);
      t.refs.push(b);
      t.timeline.push(b);
      origins.set(b, { path: p });
      t.rank = RANK.timeline;
      t.step = name;
      nodes.set(name, { kind: 'flat', t });
      return;
    }
    if (type === 'order') {
      const [b] = readOrder([item], sink, () => p);
      if (!b) return;
      const t = flatFor(srcName, S, RANK.order, name, p);
      t.refs.push(b);
      t.order.push(b);
      origins.set(b, { path: p });
      if (b.number && !t.columns.includes(b.number.field)) t.columns.push(b.number.field);
      t.rank = RANK.order;
      t.step = name;
      nodes.set(name, { kind: 'flat', t });
      return;
    }
    if (type === 'reduce') {
      const r = lowerReduce(item, p, sink);
      const t = flatFor(srcName, S, RANK.reduce, name, p);
      t.refs.push(r.block);
      t.reduce.push(r.block);
      origins.set(r.block, { path: p, rename: { aggregate: 'keep' } });
      const b = r.block;
      t.columns = [...t.columns.filter((c) => b.groupBy.includes(c) || b.maintain.includes(c)), ...b.aggregate.map((a) => a.name).filter((a) => !b.groupBy.includes(a) && !b.maintain.includes(a))];
      t.rank = RANK.reduce;
      t.step = name;
      nodes.set(name, { kind: 'flat', t });
    }
  });

  // ── uscite
  const globalPolicy = readPolicy(root.policy, sink);
  const outIndex = new Map<TNode, number>();
  targetItems.forEach((it, k) => {
    const p: PathSeg[] = ['targets', k];
    if (!isObj(it)) return sink.error(p, 'ogni target è una mappa con source e schema');
    const schema = str(it.schema) ?? '';
    if (!schema) sink.error(p, 'target senza "schema" (nome@versione)');
    const [tname, version] = schema.split('@') as [string, string | undefined];
    if (tname && !STEP_NAME.test(tname)) sink.error([...p, 'schema'], `nome "${tname}" non valido: solo lettere, cifre e _`);
    const n = lookup(str(it.source), [...p, 'source'], 'source');
    if (!n || !tname) return;
    let t: TNode;
    if (n.kind === 'flat' && !n.t.exportedAs) {
      t = n.t;
      t.closed = true;
    } else {
      t = newT(tname, p);
      copyBlock(t, ensureNs(n), p);
    }
    t.exportedAs = tname;
    t.out = {
      version,
      rejected: str(it.rejected),
      output: readOutput(it.output, [...p, 'output'], sink),
      policy: it.policy == null ? undefined : readPolicy(it.policy, sink, [...p, 'policy'], globalPolicy),
      index: k,
    };
    outIndex.set(t, k);
  });

  // ── quadrature: src.<passo> di un passo intermedio lo rende leggibile come sorgente
  const reconcile: ReconcileBlock[] = reconcileRaw.flatMap((it) => {
    if (!isObj(it)) return [];
    const checks = strList(it.checks);
    for (const c of checks)
      for (const m of c.matchAll(/\bsrc\.([A-Za-z_]\w*)/g)) {
        const n = nodes.get(m[1]!);
        if (n) ensureNs(n);
      }
    return [{ target: str(it.target) ?? '', checks }];
  });

  // ── nomi finali e modello interno
  const alive = tnodes.filter((t) => !t.dead);
  const ordered = [...alive.filter((t) => outIndex.has(t)).sort((a, b) => outIndex.get(a)! - outIndex.get(b)!), ...alive.filter((t) => !outIndex.has(t))];
  const used = new Map<string, TNode>();
  for (const t of ordered) {
    const n = t.exportedAs ?? t.step;
    if (used.has(n)) sink.error(t.out ? ['targets', t.out.index, 'schema'] : t.path, `il nome "${n}" è usato sia da un target sia da un passo intermedio: rinomina uno dei due`);
    used.set(n, t);
    for (const r of t.refs) r.target = n;
  }
  const remap = remapSink(sink);
  const targets: TargetDef[] = [];
  const spec: Spec = {
    key,
    version: str(root.version) ?? '0.0.0',
    sources,
    targets,
    mapping: [],
    expand: [],
    reduce: [],
    timeline: [],
    addRows: [],
    order: [],
    sparkSql: readSparkSql(root.spark_sql, sink),
    reconcile,
    policy: globalPolicy,
    format: 'pipeline',
  };
  const report = readReport(root.report, sink);
  if (report) spec.report = report;
  const put = <T extends object>(list: T[], kind: string, items: T[]) => {
    for (const x of items) {
      const o = origins.get(x);
      if (o) remap.entries.push({ from: [kind, list.length], o });
      list.push(x);
    }
  };
  sources.forEach((s, i) => {
    const o = origins.get(s);
    if (o) remap.entries.push({ from: ['sources', 'input', i], o });
  });
  for (const t of ordered) {
    const name = t.exportedAs ?? t.step;
    const def: TargetDef = t.out
      ? { name, version: t.out.version, rejected: t.out.rejected ?? `${name}_scarti`, output: t.out.output, ...(t.out.policy ? { policy: t.out.policy } : {}) }
      : { name, rejected: `${name}_scarti`, output: { format: 'csv', separator: ',' }, internal: true };
    remap.entries.push({ from: ['targets', targets.length], o: t.out ? { path: ['targets', t.out.index] } : { path: t.path, drop: true } });
    targets.push(def);
    put(spec.mapping, 'mapping', t.blocks);
    put(spec.expand, 'expand', t.expand);
    put(spec.timeline, 'timeline', t.timeline);
    put(spec.reduce, 'reduce', t.reduce);
    put(spec.addRows, 'add_rows', t.addRows);
    put(spec.order, 'order', t.order);
  }
  // scarti dei passi intermedi a monte
  const byName = new Map(sources.map((s) => [s.name, s]));
  const upstreamOf = (tn: string, seen = new Set<string>()): void => {
    const visit = (src: string) => {
      const s = byName.get(src);
      if (!s) return;
      if (s.kind === 'join') {
        visit(s.left);
        visit(s.right);
      } else if (s.kind === 'distinct' || s.kind === 'filter') visit(s.source);
      else if (s.kind === 'target' && !seen.has(s.target)) {
        seen.add(s.target);
        upstreamOf(s.target, seen);
      }
    };
    for (const m of spec.mapping) if (m.target === tn) visit(m.source);
    for (const a of spec.addRows) if (a.target === tn) visit(a.source);
  };
  for (const t of targets) {
    const seen = new Set<string>();
    upstreamOf(t.name, seen);
    seen.delete(t.name);
    if (seen.size) t.upstream = targets.map((x) => x.name).filter((x) => seen.has(x));
  }

  validateSpec(spec, remap, { ...options, pipeline: true });
  return { spec, diagnostics: sink.items };
}

/** reduce del formato pipeline: keep = mappa campo → aggregato; maintain = campi uguali in tutto il gruppo. */
function lowerReduce(item: Obj, p: PathSeg[], sink: DiagnosticSink): { block: ReduceBlock } {
  const groupBy = strList(item.group_by);
  if (!groupBy.length) sink.error([...p, 'group_by'], 'indica i campi del gruppo in group_by');
  let keep: FieldDef[] = [];
  if (isObj(item.keep)) keep = readFields(item.keep, [...p, 'keep'], sink);
  else if (Array.isArray(item.keep) && Array.isArray(item.into) && item.keep.length === item.into.length)
    keep = item.keep.map((e, k) => ({ name: String((item.into as unknown[])[k]), expr: String(e) }));
  else if (item.keep != null) sink.error([...p, 'keep'], 'keep è una mappa campo: aggregato, es. keep: { saldo_massimo: min(saldo_massimo) }');
  const maintain = strList(item.maintain);
  const strict = maintain.filter((m) => !groupBy.includes(m));

  // campo: first(campo) / last(campo) / min_by(campo, chiave) / max_by(campo, chiave) → valore della riga scelta
  type Pick = { field: string; mode: string };
  const picks: Pick[] = [];
  const aggregate: FieldDef[] = [];
  for (const k of keep) {
    let e;
    try {
      e = parseExpr(k.expr);
    } catch {
      aggregate.push(k);
      continue;
    }
    const plain = (x: Expr | undefined) => (x && x.type === 'ref' && x.path.length === 1 ? x.path[0] : undefined);
    if (e.type === 'call' && (e.name === 'min_by' || e.name === 'max_by')) {
      const f = plain(e.args[0]);
      const by = plain(e.args[1]);
      if (e.args.length !== 2 || !f || !by) {
        sink.error([...p, 'keep', k.name], `${e.name}(campo, chiave): due nomi di campo`);
        continue;
      }
      if (f !== k.name) sink.error([...p, 'keep', k.name], `${e.name}: il campo prende il nome che ha, scrivi ${f}: ${e.name}(${f}, ${by})`);
      picks.push({ field: f, mode: `${e.name === 'min_by' ? 'min' : 'max'}(${by})` });
    } else if (e.type === 'call' && (e.name === 'first' || e.name === 'last') && plain(e.args[0]) === k.name) picks.push({ field: k.name, mode: e.name });
    else aggregate.push(k);
  }
  const modes = [...new Set(picks.map((x) => x.mode))];
  const byMode = modes.find((m) => m.includes('(')) ?? modes[0];
  if (modes.filter((m) => m.includes('(')).length > 1)
    sink.error([...p, 'keep'], `min_by/max_by con chiavi diverse (${modes.filter((m) => m.includes('(')).join(', ')}): in un reduce si sceglie una sola riga per gruppo`);
  const picked = picks.filter((x) => x.mode === byMode).map((x) => x.field);
  for (const x of picks) if (x.mode !== byMode) aggregate.push({ name: x.field, expr: `${x.mode}(${x.field})` });
  const block: ReduceBlock = {
    target: '',
    groupBy,
    keep: byMode ?? 'first',
    maintain: [...new Set([...groupBy, ...strict, ...picked])],
    aggregate,
    ...(strict.length ? { strict } : {}),
  };
  return { block };
}

function readReport(raw: unknown, sink: DiagnosticSink): ReportDef | undefined {
  if (raw == null) return undefined;
  if (!isObj(raw)) {
    sink.error(['report'], 'report è una mappa: enabled, debug, path, name');
    return undefined;
  }
  const rows = raw.rows == null ? 100 : Number(raw.rows);
  if (!Number.isInteger(rows) || rows < 1) sink.error(['report', 'rows'], 'rows: un intero maggiore di zero');
  const r: ReportDef = { enabled: raw.enabled !== false, debug: raw.debug === true, rows: Number.isInteger(rows) && rows > 0 ? rows : 100 };
  const path = readPath(raw.path, ['report', 'path'], sink);
  if (path) r.path = path;
  const name = str(raw.name);
  if (name) r.name = name;
  return r;
}
