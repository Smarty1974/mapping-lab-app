import { decodeDataset, encodeDataset, fromBase64, toBase64, type Layout } from '@mapping-lab/cobol';
import {
  collectRefs,
  layoutOf,
  resolveCopybook,
  parseExpr,
  parseSpec,
  printExpr,
  walkExpr,
  type Expr,
  type DistinctSource,
  type TargetSource,
  type FilterSource,
  inputColumns,
  type InputData,
  type FieldDef,
  type FileSource,
  type JoinSource,
  type MappingBlock,
  type Spec,
  type TargetDef,
  type Value,
} from '@mapping-lab/spec-model';
import { detectSeparator, parseCsv, parseJsonTable, toCsv, type Table } from './csv';
import { timeline } from './timeline';
import { buildReport } from './report';
import { aggregateValues, evaluate, EvalError, isRowsArg, type CallExpr, type EvalContext } from './evaluate';
import type {
  CheckResult,
  DatasetSnapshot,
  InputPayload,
  OriginRef,
  Phase,
  PolicyOutcome,
  ReduceGroup,
  RejectedRow,
  RowTrace,
  RunOptions,
  RunResult,
  SnapshotRow,
  StepEvidence,
  StepStatus,
  TargetOutput,
  TargetResult,
} from './types';
import { compare, fmt, keyOf, orderCompare, truthy } from './values';

/** Riga sorgente: un oggetto per namespace (`clienti`, `prodotti`, …) e la provenienza. */
interface SourceRow {
  ns: Record<string, Record<string, Value> | null>;
  origin: OriginRef[];
}

interface SourceData {
  namespaces: string[];
  rows: SourceRow[];
}

/** Riga del target durante la pipeline. */
interface TRow {
  id: string;
  values: Record<string, Value>;
}

const perf = (globalThis as { performance?: { now(): number } }).performance;
const now = () => (perf ? perf.now() : Date.now());

/** Copia profonda dell'evidenza di riga (solo dati serializzabili). */
const cloneTrace = (t: RowTrace): RowTrace => JSON.parse(JSON.stringify(t)) as RowTrace;

/**
 * Esegue la regola YAML sugli input e restituisce i dati prodotti con l'evidenza di ogni passo.
 * Non lancia eccezioni: gli errori finiscono in `errors`, `diagnostics` e nello stato `INVALID`/`ERROR`.
 */
export function runSpec(specText: string, inputs: Record<string, InputPayload>, options: RunOptions = {}): RunResult {
  const started = now();
  const startedAt = new Date().toISOString();
  let parsed = parseSpec(specText, { copybooks: options.copybooks });
  // formato pipeline: le colonne dei dati di prova servono per copiare tutte le colonne di un passo (union, validate…)
  if (parsed.spec?.format === 'pipeline') {
    const columns = inputColumns(parsed.spec, inputs as Record<string, InputData>);
    if (Object.keys(columns).length) parsed = parseSpec(specText, { copybooks: options.copybooks, columns });
  }
  const { spec, diagnostics } = parsed;
  const result: RunResult = {
    status: 'ACCEPTED',
    key: spec?.key ?? '',
    version: spec?.version ?? '',
    startedAt,
    durationMs: 0,
    diagnostics,
    errors: [],
    steps: [],
    snapshots: {},
    targets: [],
  };
  if (!spec || diagnostics.some((d) => d.severity === 'error')) {
    result.status = 'INVALID';
    result.errors.push('La specifica contiene errori: correggili prima di eseguire.');
    result.durationMs = now() - started;
    return result;
  }
  try {
    new Run(spec, inputs, options, result).execute();
  } catch (e) {
    result.status = 'ERROR';
    result.errors.push(`Errore inatteso: ${e instanceof Error ? e.message : String(e)}`);
  }
  result.durationMs = Math.round((now() - started) * 100) / 100;
  if (spec.report?.enabled) result.report = buildReport(spec, result);
  return result;
}

class Run {
  private readonly maxRows: number;
  private readonly sources = new Map<string, SourceData>();
  /** Colonne note di ciascun input, per riconoscere i riferimenti a colonne inesistenti. */
  private readonly columns: Record<string, Set<string>> = {};

  private readonly copybooks: Record<string, string>;

  constructor(
    private readonly spec: Spec,
    private readonly inputs: Record<string, InputPayload>,
    options: RunOptions,
    private readonly result: RunResult,
  ) {
    this.maxRows = options.maxRows ?? 2000;
    this.copybooks = options.copybooks ?? {};
  }

  /** Tracciato del copybook (dal YAML o dalla libreria); errore leggibile se manca o non è valido. */
  private layout(ref: string): Layout {
    const r = layoutOf(ref, this.copybooks);
    if (r.missing) throw new EvalError(`copybook "${r.name}" non trovato: caricalo nella libreria o scrivilo nel YAML`);
    if (r.error || !r.layout) throw new EvalError(`copybook ${r.name}: ${r.error}`);
    return r.layout;
  }

  /** Target già calcolati (anche prima del loro turno, perché letti da una sorgente di tipo target). */
  private readonly done = new Map<string, TargetResult>();
  /** Righe valide complete di ogni target calcolato, per le sorgenti di tipo target. */
  private readonly targetRows = new Map<string, { columns: string[]; rows: TRow[] }>();
  /** Scarti propri di ogni target (senza quelli a monte), per i target a valle. */
  private readonly ownRejected = new Map<string, RejectedRow[]>();

  private ensureTarget(name: string): void {
    if (this.done.has(name)) return;
    const t = this.spec.targets.find((x) => x.name === name);
    if (t) this.done.set(name, this.runTarget(t));
  }

  execute(): void {
    for (const s of this.spec.sources) {
      if (s.kind === 'file') this.loadSource(s);
      else if (s.kind === 'distinct') this.distinct(s);
      else if (s.kind === 'target') this.fromTarget(s);
      else if (s.kind === 'filter') this.filter(s);
      else this.join(s);
    }
    for (const t of this.spec.targets) this.ensureTarget(t.name);
    // i passi intermedi del formato pipeline non sono uscite: restano nell'evidenza, non tra i target
    for (const t of this.spec.targets) if (!t.internal) this.result.targets.push(this.done.get(t.name)!);
    const r = this.result;
    if (r.errors.length) r.status = 'ERROR';
    else r.status = r.targets.every((t) => t.policy.passed) ? 'ACCEPTED' : 'REJECTED';
  }

  // ───────────────────────── evidenza ─────────────────────────

  private step(phase: Phase, title: string, fn: (s: StepEvidence) => void, target?: string): StepEvidence {
    const s: StepEvidence = { id: `${phase}:${target ?? ''}:${this.result.steps.length}`, phase, title, target, status: 'ok', rowsIn: 0, rowsOut: 0, notes: [], durationMs: 0 };
    const t0 = now();
    try {
      fn(s);
    } catch (e) {
      s.status = 'error';
      const msg = e instanceof Error ? e.message : String(e);
      s.notes.push(`errore: ${msg}`);
      this.result.errors.push(`${title}: ${msg}`);
    }
    s.durationMs = Math.round((now() - t0) * 100) / 100;
    this.result.steps.push(s);
    return s;
  }

  private mark(s: StepEvidence, status: StepStatus, note?: string) {
    const rank = { ok: 0, warning: 1, error: 2 };
    if (rank[status] > rank[s.status]) s.status = status;
    if (note) s.notes.push(note);
  }

  private snapshot(key: string, name: string, columns: string[], rows: SnapshotRow[]): string {
    this.result.snapshots[key] = {
      name,
      columns,
      rows: rows.slice(0, this.maxRows).map((r) => ({ id: r.id, values: { ...r.values } })),
      total: rows.length,
      truncated: rows.length > this.maxRows,
    };
    return key;
  }

  // ───────────────────────── sorgenti ─────────────────────────

  private loadSource(s: FileSource) {
    this.step('source', `Lettura input ${s.name} (${s.type})`, (st) => {
      const payload = this.inputs[s.name];
      let table: Table = { columns: [], rows: [], warnings: [] };
      if (payload == null || (typeof payload === 'string' ? payload : payload.content).trim() === '') {
        this.mark(st, 'error', `nessun dato fornito per "${s.name}"`);
        this.result.errors.push(`Input "${s.name}" mancante`);
      } else {
        const content = typeof payload === 'string' ? payload : payload.content;
        const format = typeof payload === 'object' && payload.format ? payload.format : s.type === 'json' || content.trimStart().startsWith('[') ? 'json' : 'csv';
        if (format === 'binary') {
          if (s.type !== 'host') throw new EvalError(`dati binari per "${s.name}", che è di tipo ${s.type}: dichiaralo type: host con il copybook`);
          const layout = this.layout(s.copybook ?? '');
          const h = s.host!;
          const dec = decodeDataset(fromBase64(content), layout, h);
          table = { columns: dec.columns, rows: dec.rows, warnings: dec.warnings };
          st.notes.push(`dataset host: ${dec.records} record da ${dec.recordLength} byte, ${h.encoding}, ${h.record === 'fixed' ? 'record fissi' : h.record === 'lines' ? 'un record per riga (file di testo)' : 'record variabili (RDW)'}, COMP-1/2 ${h.float === 'ibm' ? 'IBM (HFP)' : 'IEEE'}`);
          if (dec.errors.length)
            this.mark(st, 'warning', `${plural(dec.errors.length, 'campo non decodificabile', 'campi non decodificabili')} (valore null): ${dec.errors.slice(0, 3).map((e) => `record ${e.row} ${e.column}: ${e.message}`).join('; ')}${dec.errors.length > 3 ? '…' : ''}`);
        } else if (format === 'json') {
          table = parseJsonTable(content);
          st.notes.push('formato: JSON');
        } else {
          const explicit = typeof payload === 'object' ? payload.separator : undefined;
          const sep = explicit ?? (s.type === 'csv' ? s.separator : detectSeparator(content));
          table = parseCsv(content, sep);
          st.notes.push(`formato: CSV, separatore ${JSON.stringify(sep)}${s.type === 'csv' || explicit ? '' : ' (rilevato)'}`);
        }
        if (s.type === 'parquet' || (s.type === 'host' && format !== 'binary'))
          st.notes.push(`in produzione il formato è ${s.type}${s.copybook ? ` (copybook ${s.copybook})` : ''}: in laboratorio i dati sono forniti in ${format.toUpperCase()}`);
        table.warnings.forEach((w) => this.mark(st, 'warning', w));
        if (s.type === 'csv' && table.columns.length === 1 && content.includes(detectSeparator(content)) && detectSeparator(content) !== s.separator)
          this.mark(st, 'warning', `una sola colonna letta: il separatore dichiarato ${JSON.stringify(s.separator)} sembra sbagliato (nel file c'è ${JSON.stringify(detectSeparator(content))})`);
      }
      this.columns[s.name] = new Set(table.columns);
      const rows: SourceRow[] = table.rows.map((r, i) => ({ ns: { [s.name]: r }, origin: [{ dataset: s.name, row: i + 1 }] }));
      this.sources.set(s.name, { namespaces: [s.name], rows });
      if (s.fields?.length) {
        this.derive(s.name, s.fields, [s.name], rows, st);
        for (const f of s.fields) if (!table.columns.includes(f.name)) table.columns.push(f.name);
      }
      st.rowsIn = rows.length;
      st.rowsOut = rows.length;
      st.notes.unshift(`${plural(rows.length, 'riga', 'righe')}, colonne: ${table.columns.join(', ') || '—'}`);
      st.snapshot = this.snapshot(
        `source:${s.name}`,
        s.name,
        table.columns,
        table.rows.map((v, i) => ({ id: `${s.name}#${i + 1}`, values: v })),
      );
    });
  }

  /** Sorgente di tipo target: le righe valide del target, dopo tutta la sua pipeline. */
  private fromTarget(s: TargetSource) {
    this.ensureTarget(s.target);
    this.step('source', `Lettura del target ${s.target} come sorgente ${s.name}`, (st) => {
      const data = this.targetRows.get(s.target);
      if (!data) throw new EvalError(`target "${s.target}" non disponibile`);
      const columns = [...data.columns];
      this.columns[s.name] = new Set(columns);
      const rows: SourceRow[] = data.rows.map((r, i) => ({ ns: { [s.name]: { ...r.values } }, origin: [{ dataset: s.target, row: i + 1 }] }));
      this.sources.set(s.name, { namespaces: [s.name], rows });
      if (s.fields?.length) {
        this.derive(s.name, s.fields, [s.name], rows, st);
        for (const f of s.fields) if (!columns.includes(f.name)) columns.push(f.name);
      }
      st.rowsIn = rows.length;
      st.rowsOut = rows.length;
      st.notes.unshift(`${plural(rows.length, 'riga valida', 'righe valide')} del target ${s.target}, colonne: ${columns.join(', ') || '—'}`);
      st.snapshot = this.snapshot(`source:${s.name}`, s.name, columns, rows.map((r, i) => ({ id: `${s.name}#${i + 1}`, values: { ...r.ns[s.name]! } })));
    });
  }

  /** filter: le righe che rispettano tutte le regole; le altre spariscono (non sono scarti). */
  private filter(f: FilterSource) {
    this.step('join', `Filtro ${f.name} = ${f.source} dove ${f.rules.join(' e ')}`, (st) => {
      const S = this.sources.get(f.source);
      if (!S) throw new EvalError(`sorgente ${f.source} non disponibile`);
      const exprs = f.rules.map((r) => parseExpr(r));
      const rename = S.namespaces.length === 1 ? S.namespaces[0]! : undefined;
      const columns = { ...this.columns };
      let errors = 0;
      let first = '';
      const out: SourceRow[] = [];
      for (const r of S.rows) {
        const ctx = { src: Object.fromEntries(S.namespaces.map((n) => [n, r.ns[n] ?? null])), tgt: {}, columns };
        let ok = true;
        for (const e of exprs) {
          try {
            if (!truthy(evaluate(e, ctx))) ok = false;
          } catch (err) {
            if (!errors) first = err instanceof Error ? err.message : String(err);
            errors++;
            ok = false;
          }
          if (!ok) break;
        }
        if (ok) out.push(rename ? { ns: { [f.name]: r.ns[rename] ?? null }, origin: r.origin } : r);
      }
      const namespaces = rename ? [f.name] : S.namespaces;
      if (rename) this.columns[f.name] = new Set(this.columns[rename] ?? []);
      this.sources.set(f.name, { namespaces, rows: out });
      st.rowsIn = S.rows.length;
      st.rowsOut = out.length;
      st.notes.push(`${plural(S.rows.length, 'riga', 'righe')} → ${plural(out.length, 'riga', 'righe')}; escluse ${S.rows.length - out.length} (non sono scarti)`);
      if (errors) this.mark(st, 'warning', `${plural(errors, 'riga esclusa', 'righe escluse')} per un errore nella regola, es. ${first}`);
      const cols = namespaces.flatMap((n) => [...(this.columns[n] ?? [])].map((c) => (rename ? c : `${n}.${c}`)));
      st.snapshot = this.snapshot(
        `filter:${f.name}`,
        f.name,
        cols,
        out.map((r, i) => ({
          id: `${f.name}#${i + 1}`,
          values: Object.fromEntries(cols.map((c) => (rename ? [c, r.ns[f.name]?.[c] ?? null] : (() => { const [n, x] = splitOnce(c); return [c, r.ns[n]?.[x] ?? null]; })()))),
        })),
      );
    });
  }

  /** Campi calcolati di una sorgente: valutati riga per riga, in ordine, nel namespace `ns`. */
  private derive(ns: string, fields: FieldDef[], namespaces: string[], rows: SourceRow[], st: StepEvidence) {
    const cols = (this.columns[ns] ??= new Set());
    for (const f of fields) {
      const expr = parseExpr(f.expr);
      let errors = 0;
      let first = '';
      const columns = { ...this.columns };
      for (const r of rows) {
        const own = r.ns[ns];
        let v: Value = null;
        try {
          v = evaluate(expr, { src: Object.fromEntries(namespaces.map((n) => [n, r.ns[n] ?? null])), tgt: {}, columns });
        } catch (e) {
          if (!errors) first = e instanceof Error ? e.message : String(e);
          errors++;
        }
        if (own) own[f.name] = v;
      }
      cols.add(f.name);
      st.notes.push(`campo calcolato ${ns}.${f.name} = ${f.expr}`);
      if (errors) this.mark(st, 'warning', `${ns}.${f.name}: ${plural(errors, 'riga', 'righe')} con errore (valore null), es. ${first}`);
    }
  }

  /** Righe distinte di una sorgente per le colonne `by` (tiene la prima di ogni chiave). */
  private distinct(d: DistinctSource) {
    this.step('join', `Distinct ${d.name} = ${d.source} per [${d.by.join(', ')}]`, (st) => {
      const S = this.sources.get(d.source);
      if (!S) throw new EvalError(`sorgente ${d.source} non disponibile`);
      const getters = d.by.map((b) => this.joinField(S, b, d.source));
      const cols = d.by.map((b) => (b.includes('.') ? b.slice(b.indexOf('.') + 1) : b));
      this.columns[d.name] = new Set(cols);
      const seen = new Map<string, SourceRow>();
      let dup = 0;
      for (const r of S.rows) {
        const vs = getters.map((g) => g(r));
        const k = vs.map(keyOf).join('\u0001');
        const prev = seen.get(k);
        if (prev) {
          dup++;
          prev.origin.length < 20 && prev.origin.push(...r.origin.slice(0, 1));
          continue;
        }
        seen.set(k, { ns: { [d.name]: Object.fromEntries(cols.map((c, i) => [c, vs[i] ?? null])) }, origin: [...r.origin] });
      }
      const rows = [...seen.values()];
      if (d.fields?.length) this.derive(d.name, d.fields, [d.name], rows, st);
      this.sources.set(d.name, { namespaces: [d.name], rows });
      st.rowsIn = S.rows.length;
      st.rowsOut = rows.length;
      st.notes.unshift(`${plural(S.rows.length, 'riga', 'righe')} di ${d.source} → ${plural(rows.length, 'chiave distinta', 'chiavi distinte')}${dup ? ` (${dup} ripetute)` : ''}`);
      const all = [...this.columns[d.name]!];
      st.snapshot = this.snapshot(`distinct:${d.name}`, d.name, all, rows.map((r, i) => ({ id: `${d.name}#${i + 1}`, values: { ...r.ns[d.name]! } })));
    });
  }

  /** Risolve il campo di una condizione di join: `campo` o `namespace.campo`. */
  private joinField(side: SourceData, field: string, sideName: string): (r: SourceRow) => Value {
    const dot = field.indexOf('.');
    if (dot > 0) {
      const ns = field.slice(0, dot);
      const f = field.slice(dot + 1);
      if (!side.namespaces.includes(ns)) throw new EvalError(`"${ns}" non fa parte di ${sideName}`);
      if (!this.columns[ns]?.has(f)) throw new EvalError(`colonna "${f}" assente in ${ns}`);
      return (r) => r.ns[ns]?.[f] ?? null;
    }
    const ns = side.namespaces.find((n) => this.columns[n]?.has(field));
    if (!ns) throw new EvalError(`colonna "${field}" assente in ${sideName} (${side.namespaces.join(', ')})`);
    return (r) => r.ns[ns]?.[field] ?? null;
  }

  private join(j: JoinSource) {
    this.step('join', `Join ${j.name} = ${j.left} ${j.how.toUpperCase()} JOIN ${j.right}`, (st) => {
      const L = this.sources.get(j.left);
      const R = this.sources.get(j.right);
      if (!L || !R) throw new EvalError(`sorgenti della join non disponibili`);
      const lk = j.on.map((c) => this.joinField(L, c.left, j.left));
      const rk = j.on.map((c) => this.joinField(R, c.right, j.right));
      const key = (fs: ((r: SourceRow) => Value)[], r: SourceRow) => {
        const vs = fs.map((f) => f(r));
        return vs.some((v) => v == null) ? null : vs.map(keyOf).join('\u0001');
      };
      const index = new Map<string, number[]>();
      R.rows.forEach((r, i) => {
        const k = key(rk, r);
        if (k === null) return;
        const list = index.get(k);
        if (list) list.push(i);
        else index.set(k, [i]);
      });
      const empty = (ns: string[]) => Object.fromEntries(ns.map((n) => [n, null]));
      const out: SourceRow[] = [];
      const matchedRight = new Set<number>();
      let unmatchedLeft = 0;
      let fanOut = 0;
      for (const l of L.rows) {
        const k = key(lk, l);
        const matches = k === null ? [] : (index.get(k) ?? []);
        if (matches.length > 1) fanOut++;
        if (!matches.length) {
          unmatchedLeft++;
          if (j.how === 'left' || j.how === 'full') out.push({ ns: { ...l.ns, ...empty(R.namespaces) }, origin: l.origin });
          continue;
        }
        for (const m of matches) {
          matchedRight.add(m);
          const r = R.rows[m]!;
          out.push({ ns: { ...l.ns, ...r.ns }, origin: [...l.origin, ...r.origin] });
        }
      }
      const unmatchedRight = R.rows.length - matchedRight.size;
      if (j.how === 'right' || j.how === 'full')
        R.rows.forEach((r, i) => {
          if (!matchedRight.has(i)) out.push({ ns: { ...empty(L.namespaces), ...r.ns }, origin: r.origin });
        });
      const namespaces = [...L.namespaces, ...R.namespaces];
      if (j.fields?.length) {
        namespaces.push(j.name);
        this.columns[j.name] = new Set();
        for (const r of out) r.ns = { ...r.ns, [j.name]: {} };
        this.derive(j.name, j.fields, namespaces, out, st);
      }
      this.sources.set(j.name, { namespaces, rows: out });
      st.rowsIn = L.rows.length + R.rows.length;
      st.rowsOut = out.length;
      st.notes.push(`condizione: ${j.on.map((c) => `${j.left}.${c.left} = ${j.right}.${c.right}`).join(' AND ')}`);
      st.notes.push(`${plural(L.rows.length, 'riga', 'righe')} a sinistra, ${R.rows.length} a destra → ${plural(out.length, 'riga', 'righe')}`);
      if (unmatchedLeft) this.mark(st, j.how === 'inner' || j.how === 'right' ? 'warning' : 'ok', `${plural(unmatchedLeft, 'riga', 'righe')} di ${j.left} senza corrispondenza${j.how === 'left' || j.how === 'full' ? ' (tenute con i campi di destra a null)' : ' (scartate)'}`);
      if (unmatchedRight) st.notes.push(`${plural(unmatchedRight, 'riga', 'righe')} di ${j.right} senza corrispondenza${j.how === 'right' || j.how === 'full' ? ' (tenute)' : ' (ignorate)'}`);
      if (fanOut) st.notes.push(`righe di ${j.left} con più corrispondenze (le righe si moltiplicano): ${fanOut}`);
      const cols = namespaces.flatMap((n) => [...(this.columns[n] ?? [])].map((c) => `${n}.${c}`));
      st.snapshot = this.snapshot(
        `join:${j.name}`,
        j.name,
        cols,
        out.map((r, i) => ({ id: `${j.name}#${i + 1}`, values: Object.fromEntries(cols.map((c) => { const [n, f] = splitOnce(c); return [c, r.ns[n]?.[f] ?? null]; })) })),
      );
    });
  }

  // ───────────────────────── target ─────────────────────────

  private runTarget(t: TargetDef): TargetResult {
    const spec = this.spec;
    let rows: TRow[] = [];
    let columns: string[] = [];
    const traces = new Map<string, RowTrace>();
    const rejected: RejectedRow[] = [];
    let mapped = 0;
    let seq = 0;

    for (const block of spec.mapping.filter((m) => m.target === t.name)) {
      const produced = this.mapBlock(t, block, () => `R${++seq}`, traces);
      produced.columns.forEach((c) => {
        if (!columns.includes(c)) columns.push(c);
      });
      // validate_post: le righe che non passano vanno negli scarti.
      const valid = this.validate(t, block, produced.rows, traces, rejected);
      mapped += produced.rows.length;
      rows.push(...valid);
    }

    for (const e of spec.expand.filter((x) => x.target === t.name)) {
      this.step(
        'expand',
        `Expand ${e.how} ${t.name}: [${e.columns.join(', ')}] → ${e.into}`,
        (st) => {
          st.rowsIn = rows.length;
          const out: TRow[] = [];
          const removed: { id: string; reason: string }[] = [];
          for (const r of rows) {
            const parent = traces.get(r.id);
            const pieces: { from: string; value: Value }[] = [];
            if (e.how === 'unpivot') for (const c of e.columns) pieces.push({ from: c, value: r.values[c] ?? null });
            else {
              const c = e.columns[0]!;
              const v = r.values[c];
              if (v != null) String(v).split(e.separator).map((p) => p.trim()).filter((p) => p !== '').forEach((p) => pieces.push({ from: c, value: p }));
              else pieces.push({ from: c, value: null });
            }
            const kept = e.skipNull ? pieces.filter((p) => p.value != null) : pieces;
            if (!kept.length) {
              removed.push({ id: r.id, reason: `${e.columns.join(', ')} tutti null` });
              if (parent) parent.history.push({ phase: 'expand', text: `eliminata: ${e.columns.join(', ')} tutti null (skip_null)` });
              continue;
            }
            kept.forEach((p, k) => {
              const id = `${r.id}.${k + 1}`;
              const values = { ...r.values };
              e.drop.forEach((d) => delete values[d]);
              values[e.into] = p.value;
              out.push({ id, values });
              const tr: RowTrace = parent ? cloneTrace(parent) : { id, origin: [], fields: {}, history: [] };
              tr.id = id;
              for (const d of e.drop) if (tr.fields[d]) tr.fields[d]!.dropped = 'expand (drop)';
              tr.fields[e.into] = { expr: `${e.how}(${p.from})`, value: p.value, inputs: [{ ref: p.from, value: r.values[p.from] ?? null }] };
              tr.history.push({ phase: 'expand', text: `${e.into} = ${fmt(p.value)} da ${p.from} (riga ${r.id}, parte ${k + 1} di ${kept.length})` });
              traces.set(id, tr);
            });
          }
          const before = columns;
          columns = columns.filter((c) => !e.drop.includes(c));
          if (!columns.includes(e.into)) {
            const at = Math.min(...e.columns.map((c) => before.indexOf(c)).filter((i) => i >= 0));
            columns.splice(Number.isFinite(at) ? Math.min(at, columns.length) : columns.length, 0, e.into);
          }
          rows = out;
          st.rowsOut = out.length;
          st.removed = removed;
          st.notes.push(`${plural(st.rowsIn, 'riga', 'righe')} → ${plural(out.length, 'riga', 'righe')}`);
          if (removed.length) st.notes.push(`righe eliminate perché ${e.columns.join(' e ')} sono tutte null: ${removed.length}`);
          st.snapshot = this.snapshot(`expand:${t.name}:${this.result.steps.length}`, t.name, columns, rows);
        },
        t.name,
      );
    }

    for (const tl of spec.timeline.filter((x) => x.target === t.name)) {
      this.step(
        'timeline',
        `Linea temporale ${t.name} per [${tl.groupBy.join(', ')}], da ${tl.from} a ${tl.to}${tl.priority ? `, priorità ${tl.priority}` : ''}`,
        (st) => {
          st.rowsIn = rows.length;
          const res = timeline(rows, tl);
          for (const seg of res.segments) {
            const src = traces.get(seg.row.id) ?? { id: seg.row.id, origin: [], fields: {}, history: [] };
            const tr = seg.id === seg.row.id ? src : cloneTrace(src);
            tr.id = seg.id;
            tr.fields[tl.from] = { expr: `timeline(${tl.from})`, value: seg.values[tl.from] ?? null, inputs: [{ ref: tl.from, value: seg.row.values[tl.from] ?? null }] };
            tr.fields[tl.to] = { expr: `timeline(${tl.to})`, value: seg.values[tl.to] ?? null, inputs: [{ ref: tl.to, value: seg.row.values[tl.to] ?? null }] };
            tr.history.push({
              phase: 'timeline',
              text: `segmento ${fmt(seg.values[tl.from] ?? null)} → ${fmt(seg.values[tl.to] ?? null)} da ${seg.row.id}${seg.beaten.length ? `; prevale su ${seg.beaten.join(', ')}` : ''}`,
            });
            traces.set(seg.id, tr);
          }
          rows = res.segments.map((x) => ({ id: x.id, values: x.values }));
          st.rowsOut = rows.length;
          st.notes.push(`${plural(st.rowsIn, 'riga', 'righe')} in ${plural(res.groups, 'gruppo', 'gruppi')} → ${plural(rows.length, 'segmento', 'segmenti')} senza sovrapposizioni`);
          if (res.overlaps) st.notes.push(`${plural(res.overlaps, 'segmento', 'segmenti')} con più righe valide nello stesso periodo: vince la priorità più alta, poi l'inizio più recente`);
          if (res.gaps) this.mark(st, 'warning', `${plural(res.gaps, 'buco', 'buchi')} nella linea temporale: periodi tra due segmenti che nessuna riga copre`);
          if (res.invalid) this.mark(st, 'warning', `${plural(res.invalid, 'riga ignorata', 'righe ignorate')}: date non nel formato AAAA-MM-GG o inizio dopo la fine`);
          st.snapshot = this.snapshot(`timeline:${t.name}:${this.result.steps.length}`, t.name, columns, rows);
        },
        t.name,
      );
    }

    for (const red of spec.reduce.filter((x) => x.target === t.name)) {
      this.step(
        'reduce',
        `Reduce ${t.name} per [${red.groupBy.join(', ')}], keep ${red.keep}`,
        (st) => {
          st.rowsIn = rows.length;
          const groups = new Map<string, TRow[]>();
          for (const r of rows) {
            const k = red.groupBy.map((g) => keyOf(r.values[g] ?? null)).join('\u0001');
            const g = groups.get(k);
            if (g) g.push(r);
            else groups.set(k, [r]);
          }
          const keep = red.keep.trim();
          const km = /^(min|max)\(\s*([\w$]+)\s*\)$/i.exec(keep);
          const aggExprs = red.aggregate.map((a) => ({ def: a, expr: parseExpr(a.expr) }));
          const out: TRow[] = [];
          const details: ReduceGroup[] = [];
          let strictGroups = 0;
          for (const members of groups.values()) {
            // maintain del formato pipeline: i campi devono valere uguale in tutto il gruppo, altrimenti è uno scarto
            if (red.strict?.length) {
              const bad = red.strict.filter((f) => new Set(members.map((m) => keyOf(m.values[f] ?? null))).size > 1);
              if (bad.length) {
                const k0 = members[0]!;
                const keyText = red.groupBy.map((g) => `${g}=${fmt(k0.values[g] ?? null)}`).join(', ');
                const why = bad.map((f) => `maintain ${f}: valori diversi nel gruppo ${keyText} (${[...new Set(members.map((m) => fmt(m.values[f] ?? null)))].slice(0, 5).join(', ')})`);
                for (const m of members) {
                  rejected.push({ id: m.id, values: { ...m.values }, reasons: why });
                  traces.get(m.id)?.history.push({ phase: 'reduce', text: `scartata: ${why.join('; ')}` });
                }
                strictGroups++;
                continue;
              }
            }
            let kept = members[0]!;
            if (keep === 'last') kept = members[members.length - 1]!;
            else if (km) {
              const field = km[2]!;
              const dir = km[1]!.toLowerCase();
              for (const m of members) {
                const c = compare(m.values[field] ?? null, kept.values[field] ?? null);
                if (kept.values[field] == null && m.values[field] != null) kept = m;
                else if (c !== null && (dir === 'min' ? c < 0 : c > 0)) kept = m;
              }
            }
            const values: Record<string, Value> = red.maintain.length
              ? Object.fromEntries(columns.filter((c) => red.groupBy.includes(c) || red.maintain.includes(c)).map((c) => [c, kept.values[c] ?? null]))
              : { ...kept.values };
            const tr = cloneTrace(traces.get(kept.id) ?? { id: kept.id, origin: [], fields: {}, history: [] });
            for (const [name, f] of Object.entries(tr.fields)) if (!(name in values) && !f.dropped) f.dropped = 'reduce (maintain)';
            for (const a of aggExprs) {
              const v = this.aggregateOver(a.expr as CallExpr, members);
              values[a.def.name] = v;
              tr.fields[a.def.name] = { expr: a.def.expr, value: v, inputs: [{ ref: `gruppo di ${plural(members.length, 'riga', 'righe')}`, value: members.length }] };
            }
            const keyVals = Object.fromEntries(red.groupBy.map((g) => [g, kept.values[g] ?? null]));
            const keyText = red.groupBy.map((g) => `${g}=${fmt(kept.values[g] ?? null)}`).join(', ');
            const others = members.filter((m) => m !== kept).map((m) => m.id);
            tr.history.push({
              phase: 'reduce',
              text:
                members.length === 1
                  ? `unica riga del gruppo ${keyText}`
                  : `scelta tra ${plural(members.length, 'riga', 'righe')} del gruppo ${keyText} con ${keep}${km ? ` = ${fmt(kept.values[km[2]!] ?? null)}` : ''}; scartate: ${others.join(', ')}`,
            });
            const droppedNow = Object.keys(kept.values).filter((c) => !(c in values));
            if (droppedNow.length) tr.history.push({ phase: 'reduce', text: `campi eliminati (non in maintain): ${droppedNow.join(', ')}` });
            for (const o of others) {
              const ot = traces.get(o);
              if (ot) ot.history.push({ phase: 'reduce', text: `scartata nel gruppo ${keyText}: tenuta ${kept.id}` });
            }
            traces.set(kept.id, tr);
            out.push({ id: kept.id, values });
            details.push({ key: keyVals, candidates: members.map((m) => ({ id: m.id, value: km ? (m.values[km[2]!] ?? null) : null })), kept: kept.id });
          }
          if (red.maintain.length) columns = columns.filter((c) => red.groupBy.includes(c) || red.maintain.includes(c));
          aggExprs.forEach((a) => {
            if (!columns.includes(a.def.name)) columns.push(a.def.name);
          });
          rows = out;
          st.rowsOut = out.length;
          st.groups = details;
          st.notes.push(`${plural(st.rowsIn, 'riga', 'righe')} in ${plural(groups.size, 'gruppo', 'gruppi')} → ${plural(out.length, 'riga', 'righe')}`);
          const multi = details.filter((d) => d.candidates.length > 1).length;
          if (multi) st.notes.push(`${plural(multi, 'gruppo', 'gruppi')} con più righe: tenuta quella con ${keep}`);
          if (strictGroups) this.mark(st, 'warning', `${plural(strictGroups, 'gruppo scartato', 'gruppi scartati')}: campi di maintain con valori diversi nel gruppo (${red.strict!.join(', ')})`);
          if (red.maintain.length) st.notes.push(`campi mantenuti: ${columns.join(', ')}`);
          st.snapshot = this.snapshot(`reduce:${t.name}:${this.result.steps.length}`, t.name, columns, rows);
        },
        t.name,
      );
    }

    let added = 0;
    for (const a of spec.addRows.filter((x) => x.target === t.name)) {
      this.step(
        'add_rows',
        `Aggiunta righe a ${t.name} da ${a.source}`,
        (st) => {
          const src = this.sources.get(a.source);
          if (!src) throw new EvalError(`sorgente "${a.source}" non disponibile`);
          st.rowsIn = rows.length;
          const missing = new Set<string>();
          const fields = a.fields.map((f) => ({ def: f, expr: parseExpr(f.expr) }));
          src.rows.forEach((sr) => {
            const id = `A${++added}`;
            const tr: RowTrace = { id, origin: sr.origin, fields: {}, history: [{ phase: 'add_rows', text: `aggiunta da ${a.source} (${sr.origin.map((o) => `${o.dataset} riga ${o.row}`).join(' + ')})` }] };
            const values: Record<string, Value> = {};
            for (const f of fields) values[f.def.name] = this.evalField(f.def, f.expr, sr, values, tr, missing);
            rows.push({ id, values });
            traces.set(id, tr);
          });
          a.fields.forEach((f) => {
            if (!columns.includes(f.name)) {
              columns.push(f.name);
              this.mark(st, 'warning', `colonna "${f.name}" non presente nel target: aggiunta (null nelle altre righe)`);
            }
          });
          const absent = columns.filter((c) => !a.fields.some((f) => f.name === c));
          if (absent.length) st.notes.push(`campi non valorizzati nelle righe aggiunte (null): ${absent.join(', ')}`);
          missing.forEach((m) => this.mark(st, 'warning', `colonna inesistente: ${m}`));
          st.rowsOut = rows.length;
          st.notes.unshift(`righe aggiunte: ${src.rows.length} (${st.rowsIn} → ${rows.length})`);
        },
        t.name,
      );
    }

    for (const ob of spec.order.filter((x) => x.target === t.name)) {
      const n = ob.number;
      this.step(
        'order',
        `Ordinamento ${t.name} per [${ob.by.map((b) => b.field + (b.desc ? ' desc' : '')).join(', ')}]${n ? `, progressivo ${n.field}${n.per.length ? ` per [${n.per.join(', ')}]` : ' per riga'}` : ''}`,
        (st) => {
          st.rowsIn = rows.length;
          const cmp = (x: TRow, y: TRow) => {
            for (const b of ob.by) {
              const c = orderCompare(x.values[b.field] ?? null, y.values[b.field] ?? null);
              if (c) return b.desc ? -c : c;
            }
            return 0;
          };
          rows = rows.map((r, i) => ({ r, i })).sort((x, y) => cmp(x.r, y.r) || x.i - y.i).map((x) => x.r);
          if (n) {
            let num = n.start - 1;
            let prevKey: string | null = null;
            const fmtN = (v: number): Value => (n.width ? (v < 0 ? '-' + String(-v).padStart(n.width - 1, '0') : String(v).padStart(n.width, '0')) : v);
            let tooLong = 0;
            for (const r of rows) {
              const k = n.per.length ? n.per.map((c) => keyOf(r.values[c] ?? null)).join('\u0001') : null;
              if (k === null || k !== prevKey) num++;
              prevKey = k;
              const v = fmtN(num);
              if (n.width && String(v).length > n.width) tooLong++;
              r.values = { ...r.values, [n.field]: v };
              const tr = traces.get(r.id);
              if (tr) {
                tr.fields[n.field] = { expr: `progressivo${n.per.length ? `(${n.per.join(', ')})` : ''}`, value: v, inputs: n.per.map((c) => ({ ref: c, value: r.values[c] ?? null })) };
                tr.history.push({ phase: 'order', text: `${n.field} = ${fmt(v)}` });
              }
            }
            if (!columns.includes(n.field)) columns.push(n.field);
            const total = num - n.start + 1;
            st.notes.push(`progressivo ${n.field}: da ${fmt(fmtN(n.start))} a ${fmt(fmtN(num))} (${plural(Math.max(0, total), n.per.length ? 'gruppo' : 'riga', n.per.length ? 'gruppi' : 'righe')})`);
            if (tooLong) this.mark(st, 'warning', `${plural(tooLong, 'progressivo supera', 'progressivi superano')} le ${n.width} cifre di width`);
          }
          st.rowsOut = rows.length;
          st.notes.unshift(`${plural(rows.length, 'riga ordinata', 'righe ordinate')}`);
          st.snapshot = this.snapshot(`order:${t.name}:${this.result.steps.length}`, t.name, columns, rows);
        },
        t.name,
      );
    }

    this.ownRejected.set(t.name, [...rejected]);
    // scarti dei passi intermedi a monte (validate, reduce): appartengono anche a questo target
    let upstreamRejected = 0;
    for (const u of t.upstream ?? []) {
      const up = this.ownRejected.get(u) ?? [];
      upstreamRejected += up.length;
      for (const r of up) rejected.push({ id: `${u}:${r.id}`, values: r.values, reasons: r.reasons.map((x) => `${u}: ${x}`) });
    }
    mapped += upstreamRejected;
    // Allinea tutte le righe alle colonne finali.
    for (const r of rows) for (const c of columns) if (!(c in r.values)) r.values[c] = null;
    const finalKey = this.snapshot(`target:${t.name}`, t.name, columns, rows);
    this.snapshot(`rejected:${t.name}`, t.rejected, [...Object.keys(rejected[0]?.values ?? {}), '$motivi'], rejected.map((r) => ({ id: r.id, values: { ...r.values, $motivi: r.reasons.join('; ') } })));

    const reconcile: CheckResult[] = [];
    for (const rc of spec.reconcile.filter((x) => x.target === t.name)) {
      this.step(
        'reconcile',
        `Quadratura ${t.name}`,
        (st) => {
          st.rowsIn = rows.length;
          st.rowsOut = rows.length;
          for (const c of rc.checks) {
            const res = this.check(c, rows, rejected);
            reconcile.push(res);
            const terms = res.terms.map((x) => `${x.expr} = ${fmt(x.value)}`).join('; ');
            this.mark(st, res.passed ? 'ok' : 'error', `${res.passed ? '✔' : '✘'} ${c}${terms ? `  [${terms}]` : ''}${res.error ? ` — ${res.error}` : ''}`);
          }
        },
        t.name,
      );
    }

    this.targetRows.set(t.name, { columns: [...columns], rows: rows.map((r) => ({ id: r.id, values: { ...r.values } })) });
    // passo intermedio (formato pipeline): nessuna uscita e nessun esito proprio
    const output: TargetOutput = t.internal ? { format: 'csv', text: '', records: rows.length, errors: [], warnings: [] } : this.encode(t, rows, columns, rejected, traces);
    const policy = t.internal
      ? this.internalPolicy(mapped, rejected.length)
      : this.policy(t, mapped, rejected.length - output.errors.length, reconcile, output.errors.length);
    const tracesOut: Record<string, RowTrace> = {};
    rows.slice(0, this.maxRows).forEach((r) => {
      const tr = traces.get(r.id);
      if (tr) tracesOut[r.id] = tr;
    });
    rejected.slice(0, this.maxRows).forEach((r) => {
      const tr = traces.get(r.id);
      if (tr) tracesOut[r.id] = tr;
    });
    const data = this.result.snapshots[finalKey] as DatasetSnapshot;
    return { name: t.name, version: t.version, rejectedName: t.rejected, data, rejected: rejected.slice(0, this.maxRows), traces: tracesOut, reconcile, policy, output };
  }

  /** Valuta un campo riga per riga registrando i valori letti. */
  private evalField(def: FieldDef, expr: Expr, sr: SourceRow, tgt: Record<string, Value>, tr: RowTrace, missing: Set<string>, windows?: Map<Expr, Value>, extra?: { ref: string; value: Value }[]): Value {
    const inputs: { ref: string; value: Value }[] = [...(extra ?? [])];
    const ctx: EvalContext = {
      src: sr.ns,
      tgt,
      columns: this.columns,
      windows,
      record: (ref, value) => {
        if (!inputs.some((i) => i.ref === ref)) inputs.push({ ref, value });
      },
      onMissingColumn: (ref) => missing.add(ref),
    };
    let value: Value = null;
    let note: string | undefined;
    try {
      value = evaluate(expr, ctx);
    } catch (e) {
      note = `errore: ${e instanceof Error ? e.message : String(e)}`;
    }
    tr.fields[def.name] = { expr: def.expr, value, inputs, note };
    return value;
  }

  private mapBlock(t: TargetDef, block: MappingBlock, nextId: () => string, traces: Map<string, RowTrace>): { rows: TRow[]; columns: string[] } {
    const out: TRow[] = [];
    const columns = block.fields.map((f) => f.name);
    this.step(
      'mapping',
      `Mapping ${block.source} → ${t.name}`,
      (st) => {
        const all = this.sources.get(block.source);
        if (!all) throw new EvalError(`sorgente "${block.source}" non disponibile`);
        st.rowsIn = all.rows.length;
        // where: solo le righe che soddisfano il filtro (le altre non sono scarti, semplicemente non riguardano il blocco).
        let src = all;
        if (block.where) {
          const cond = parseExpr(block.where);
          const kept = all.rows.filter((sr) => truthy(evaluate(cond, { src: sr.ns, tgt: {}, columns: this.columns })));
          st.notes.push(`where ${block.where}: ${kept.length} righe su ${all.rows.length}`);
          src = { ...all, rows: kept };
        }
        const parsed = block.fields.map((f) => ({ def: f, expr: parseExpr(f.expr) }));
        const isWindow = (e: Expr) => {
          let w = false;
          walkExpr(e, (n) => {
            if (n.type === 'call' && n.name === 'window') w = true;
          });
          return w;
        };
        const rowFields = parsed.filter((p) => !isWindow(p.expr));
        const winFields = parsed.filter((p) => isWindow(p.expr));
        const missing = new Set<string>();
        const items = src.rows.map((sr) => {
          const id = nextId();
          const tr: RowTrace = {
            id,
            origin: sr.origin,
            fields: {},
            history: [{ phase: 'mapping', text: `da ${block.source}: ${sr.origin.map((o) => `${o.dataset} riga ${o.row}`).join(' + ')}${Object.entries(sr.ns).filter(([, v]) => v === null).map(([n]) => ` (${n}: nessuna corrispondenza)`).join('')}` }],
          };
          const values: Record<string, Value> = {};
          for (const f of rowFields) values[f.def.name] = this.evalField(f.def, f.expr, sr, values, tr, missing);
          traces.set(id, tr);
          return { id, sr, values, tr };
        });

        // Seconda fase: le window vedono tutte le righe del blocco.
        for (const f of winFields) {
          const winNodes: CallExpr[] = [];
          walkExpr(f.expr, (n) => {
            if (n.type === 'call' && n.name === 'window') winNodes.push(n);
          });
          const perRow = items.map(() => new Map<Expr, Value>());
          const extras = items.map(() => [] as { ref: string; value: Value }[]);
          for (const w of winNodes) {
            const agg = w.args[0] as CallExpr;
            const grp = w.args[1] as CallExpr | undefined;
            const keys = items.map((it) => {
              const ctx: EvalContext = { src: it.sr.ns, tgt: it.values, columns: this.columns, onMissingColumn: (r) => missing.add(r) };
              return (grp?.args ?? []).map((g) => evaluate(g, ctx));
            });
            const vals = items.map((it) => {
              if (isRowsArg(agg.args[0])) return null;
              const ctx: EvalContext = { src: it.sr.ns, tgt: it.values, columns: this.columns, onMissingColumn: (r) => missing.add(r) };
              return evaluate(agg.args[0]!, ctx);
            });
            const groups = new Map<string, number[]>();
            keys.forEach((k, i) => {
              const s = k.map(keyOf).join('\u0001');
              const g = groups.get(s);
              if (g) g.push(i);
              else groups.set(s, [i]);
            });
            for (const idx of groups.values()) {
              const v = aggregateValues(agg.name, idx.map((i) => vals[i] ?? null), idx.length, isRowsArg(agg.args[0]));
              for (const i of idx) {
                perRow[i]!.set(w, v);
                const keyText = grp ? grp.args.map((g, j) => `${printExpr(g)}=${fmt(keys[i]![j] ?? null)}`).join(', ') : 'tutte le righe';
                extras[i]!.push({ ref: `gruppo ${keyText}`, value: `${plural(idx.length, 'riga', 'righe')}: ${idx.map((x) => items[x]!.id).join(', ')}` });
                if (!isRowsArg(agg.args[0])) extras[i]!.push({ ref: `valori ${printExpr(agg.args[0]!)}`, value: idx.map((x) => fmt(vals[x] ?? null)).join(', ') });
              }
            }
          }
          items.forEach((it, i) => {
            it.values[f.def.name] = this.evalField(f.def, f.expr, it.sr, it.values, it.tr, missing, perRow[i], extras[i]);
          });
        }

        for (const it of items) {
          const values: Record<string, Value> = {};
          for (const c of columns) values[c] = it.values[c] ?? null;
          out.push({ id: it.id, values });
        }
        const errs = items.flatMap((it) => Object.entries(it.tr.fields).filter(([, f]) => f.note).map(([name, f]) => `${it.id}.${name}: ${f.note}`));
        if (errs.length) this.mark(st, 'warning', `${errs.length} valori non calcolabili (null): ${errs.slice(0, 3).join('; ')}${errs.length > 3 ? '…' : ''}`);
        missing.forEach((m) => this.mark(st, 'warning', `colonna inesistente nei dati: ${m} (valore null)`));
        st.rowsOut = out.length;
        st.notes.unshift(`${plural(out.length, 'riga', 'righe')}, ${columns.length} campi (${rowFields.length} riga per riga, ${winFields.length} window)`);
        st.snapshot = this.snapshot(`mapping:${t.name}:${this.result.steps.length}`, t.name, columns, out);
      },
      t.name,
    );
    return { rows: out, columns };
  }

  private validate(t: TargetDef, block: MappingBlock, rows: TRow[], traces: Map<string, RowTrace>, rejected: RejectedRow[]): TRow[] {
    if (!block.validatePost.length) return rows;
    const valid: TRow[] = [];
    this.step(
      'validate',
      `Validazione ${t.name} (${plural(block.validatePost.length, 'regola', 'regole')})`,
      (st) => {
        st.rowsIn = rows.length;
        const rules = block.validatePost.map((v) => ({ text: v, expr: parseExpr(v) }));
        const removed: { id: string; reason: string }[] = [];
        const failures = new Map<string, number>();
        for (const r of rows) {
          const reasons: string[] = [];
          for (const rule of rules) {
            const read: { ref: string; value: Value }[] = [];
            let ok = false;
            let err = '';
            try {
              ok = truthy(evaluate(rule.expr, { src: {}, tgt: r.values, record: (ref, value) => read.push({ ref, value }) }));
            } catch (e) {
              err = e instanceof Error ? e.message : String(e);
            }
            if (!ok) {
              reasons.push(`${rule.text} non soddisfatta${read.length ? ` (${read.map((x) => `${x.ref} = ${fmt(x.value)}`).join(', ')})` : ''}${err ? `: ${err}` : ''}`);
              failures.set(rule.text, (failures.get(rule.text) ?? 0) + 1);
            }
          }
          const tr = traces.get(r.id);
          if (reasons.length) {
            rejected.push({ id: r.id, values: r.values, reasons });
            removed.push({ id: r.id, reason: reasons.join('; ') });
            tr?.history.push({ phase: 'validate', text: `scartata in ${t.rejected}: ${reasons.join('; ')}` });
          } else {
            valid.push(r);
            tr?.history.push({ phase: 'validate', text: `validazione superata (${plural(rules.length, 'regola', 'regole')})` });
          }
        }
        st.rowsOut = valid.length;
        st.removed = removed;
        st.notes.push(`${valid.length} valide, ${removed.length} scartate in ${t.rejected}`);
        failures.forEach((n, rule) => this.mark(st, 'warning', `${rule}: fallita su ${plural(n, 'riga', 'righe')}`));
        st.snapshot = this.snapshot(`validate:${t.name}:${this.result.steps.length}`, t.name, Object.keys(rows[0]?.values ?? {}), valid);
      },
      t.name,
    );
    return valid;
  }

  /** Aggregato su un gruppo di righe target (reduce.aggregate). */
  private aggregateOver(call: CallExpr, members: TRow[]): Value {
    const arg = call.args[0];
    const rowsArg = isRowsArg(arg);
    const vals = rowsArg ? [] : members.map((m) => evaluate(arg!, { src: {}, tgt: m.values }));
    return aggregateValues(call.name, vals, members.length, rowsArg);
  }

  /** Quadratura: gli aggregati girano sul dataset indicato dai riferimenti (src.X, tgt, rej). */
  private check(text: string, rows: TRow[], rejected: RejectedRow[]): CheckResult {
    const terms: { expr: string; value: Value }[] = [];
    try {
      const expr = parseExpr(text);
      const aggregate = (call: CallExpr): Value => {
        const arg = call.args[0]!;
        const refs = collectRefs(arg);
        const datasets = new Set(refs.map((p) => (p[0] === 'src' ? `src.${p[1]}` : p[0] === 'rej' ? 'rej' : 'tgt')));
        if (datasets.size > 1) throw new EvalError(`${printExpr(call)} mescola dataset diversi (${[...datasets].join(', ')})`);
        const ds = [...datasets][0] ?? 'tgt';
        const rowsArg = isRowsArg(arg);
        let value: Value;
        if (ds.startsWith('src.')) {
          const name = ds.slice(4);
          const src = this.sources.get(name);
          if (!src) throw new EvalError(`sorgente "${name}" non disponibile`);
          const vals = rowsArg
            ? []
            : src.rows.map((r) => {
                // Per le join `src.<join>.campo` cerca il campo in tutti i namespace.
                const flat: Record<string, Value> = {};
                for (const n of src.namespaces) Object.assign(flat, r.ns[n] ?? {});
                return evaluate(arg, { src: { ...r.ns, [name]: { ...flat, ...(r.ns[name] ?? {}) } }, tgt: {} });
              });
          value = aggregateValues(call.name, vals, src.rows.length, rowsArg);
        } else {
          const base = ds === 'rej' ? rejected : rows;
          const vals = rowsArg ? [] : base.map((r) => evaluate(stripPrefix(arg), { src: {}, tgt: r.values }));
          value = aggregateValues(call.name, vals, base.length, rowsArg);
        }
        terms.push({ expr: printExpr(call), value });
        return value;
      };
      let passed: boolean;
      if (expr.type === 'bin' && ['=', '!=', '<', '<=', '>', '>='].includes(expr.op)) {
        const left = evaluate(expr.left, { src: {}, tgt: {}, aggregate });
        const right = evaluate(expr.right, { src: {}, tgt: {}, aggregate });
        passed = truthy(evaluate({ type: 'bin', op: expr.op, left: { type: 'lit', value: left, pos: 0 }, right: { type: 'lit', value: right, pos: 0 }, pos: 0 }, { src: {}, tgt: {} }));
        if (expr.left.type !== 'call') terms.unshift({ expr: printExpr(expr.left), value: left });
        if (expr.right.type !== 'call') terms.push({ expr: printExpr(expr.right), value: right });
      } else passed = truthy(evaluate(expr, { src: {}, tgt: {}, aggregate }));
      return { check: text, passed, terms };
    } catch (e) {
      return { check: text, passed: false, terms, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Scrive il target nel formato di uscita. Le righe che non entrano nel tracciato host finiscono negli scarti. */
  private encode(t: TargetDef, rows: TRow[], columns: string[], rejected: RejectedRow[], traces: Map<string, RowTrace>): TargetOutput {
    const o = t.output;
    if (o.format === 'csv') return { format: 'csv', text: toCsv(columns, rows.map((r) => r.values), o.separator), records: rows.length, errors: [], warnings: [] };
    if (o.format === 'json') return { format: 'json', text: JSON.stringify(rows.map((r) => r.values), null, 2), records: rows.length, errors: [], warnings: [] };
    const out: TargetOutput = { format: 'host', copybook: o.copybook, encoding: o.host!.encoding, record: o.host!.record, float: o.host!.float, records: 0, errors: [], warnings: [] };
    this.step(
      'encode',
      `Scrittura ${t.name} nel tracciato host ${o.copybook && !o.copybook.includes('\n') ? o.copybook : ''}`.trim(),
      (st) => {
        st.rowsIn = rows.length;
        const layout = this.layout(o.copybook ?? '');
        out.copybookText = layoutText(o.copybook ?? '', this.copybooks);
        const enc = encodeDataset(rows.map((r) => r.values), layout, o.host);
        out.base64 = toBase64(enc.bytes);
        out.records = enc.records;
        out.recordLength = layout.recordLength;
        out.warnings = [...enc.warnings];
        if (enc.unmapped.length) out.warnings.push(`colonne senza campo nel copybook (non scritte): ${enc.unmapped.join(', ')}`);
        if (enc.missing.length) out.warnings.push(`campi del copybook senza colonna (scritti a spazi o zeri): ${enc.missing.join(', ')}`);
        if (enc.unmapped.length && enc.missing.length && layout.fields.every((f) => f.filler || enc.missing.includes(f.column)))
          out.warnings.unshift(`nessun campo del copybook ${o.copybook} corrisponde alle colonne del target: nella libreria «Copybook» c'è un altro tracciato con questo nome?`);
        for (const e of enc.errors) {
          const r = rows[e.row]!;
          out.errors.push({ id: r.id, messages: e.messages });
          rejected.push({ id: r.id, values: r.values, reasons: e.messages.map((m) => `non scrivibile nel tracciato host: ${m}`) });
          traces.get(r.id)?.history.push({ phase: 'encode', text: `non scritta nel dataset host: ${e.messages.join('; ')}` });
        }
        st.rowsOut = enc.records;
        st.notes.push(`${enc.records} record da ${layout.recordLength} byte (${enc.bytes.length} byte), ${o.host!.encoding}, ${o.host!.record === 'fixed' ? 'record fissi' : o.host!.record === 'lines' ? 'un record per riga (file di testo)' : 'record variabili (RDW)'}`);
        out.warnings.forEach((w) => this.mark(st, 'warning', w));
        if (enc.errors.length) {
          this.mark(st, 'error', `${plural(enc.errors.length, 'riga non scritta', 'righe non scritte')}: ${enc.errors.slice(0, 3).map((e) => `${rows[e.row]!.id}: ${e.messages[0]}`).join('; ')}`);
          st.removed = enc.errors.map((e) => ({ id: rows[e.row]!.id, reason: e.messages.join('; ') }));
        }
      },
      t.name,
    );
    return out;
  }

  private internalPolicy(mapped: number, rejected: number): PolicyOutcome {
    const p = this.spec.policy;
    return { acceptance: p.acceptance, minRate: p.minRate, valid: mapped - rejected, rejected, rate: mapped ? (mapped - rejected) / mapped : null, rowsPassed: true, reconcilePassed: true, reconcileMode: p.reconcile, encodeErrors: 0, passed: true, reasons: ['passo intermedio: gli scarti contano nei target a valle'] };
  }

  private policy(t: TargetDef, mapped: number, rejected: number, reconcile: CheckResult[], encodeErrors = 0): PolicyOutcome {
    const p = t.policy ?? this.spec.policy;
    const valid = mapped - rejected;
    const rate = mapped ? valid / mapped : null;
    const reasons: string[] = [];
    let rowsPassed = true;
    if (p.acceptance === 'threshold') {
      rowsPassed = rate === null || rate >= p.minRate;
      reasons.push(
        rate === null
          ? 'nessuna riga mappata: soglia non applicabile'
          : `righe valide ${valid}/${mapped} = ${(rate * 100).toFixed(1)}% ${rowsPassed ? '≥' : '<'} soglia ${(p.minRate * 100).toFixed(1)}%`,
      );
    } else if (p.acceptance === 'strict') {
      rowsPassed = rejected === 0;
      reasons.push(rowsPassed ? 'nessuna riga scartata (strict)' : `righe scartate: ${rejected} (con acceptance strict ne basta una)`);
    } else reasons.push('acceptance lenient: gli scarti non bloccano');
    const failed = reconcile.filter((c) => !c.passed);
    const reconcilePassed = failed.length === 0;
    if (!reconcilePassed) reasons.push(`${plural(failed.length, 'quadratura fallita', 'quadrature fallite')}${p.reconcile === 'warn' ? ' (solo avviso: policy.reconcile = warn)' : ''}`);
    else if (reconcile.length) reasons.push(`${plural(reconcile.length, 'quadratura superata', 'quadrature superate')}`);
    if (encodeErrors) reasons.push(`${plural(encodeErrors, 'riga non entra', 'righe non entrano')} nel tracciato host di uscita: dati che andrebbero persi`);
    const passed = rowsPassed && (reconcilePassed || p.reconcile === 'warn') && encodeErrors === 0;
    const out: PolicyOutcome = { acceptance: p.acceptance, minRate: p.minRate, valid, rejected, rate, rowsPassed, reconcilePassed, reconcileMode: p.reconcile, encodeErrors, passed, reasons };
    this.step(
      'policy',
      `Esito ${t.name}: ${passed ? 'ACCETTATO' : 'RIFIUTATO'}`,
      (st) => {
        st.rowsIn = mapped;
        st.rowsOut = valid;
        st.notes.push(...reasons);
        st.status = passed ? 'ok' : 'error';
      },
      t.name,
    );
    return out;
  }
}

/** «1 riga», «3 righe». */
function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function layoutText(ref: string, library: Record<string, string>): string | undefined {
  return resolveCopybook(ref, library).text ?? undefined;
}

function splitOnce(s: string): [string, string] {
  const i = s.indexOf('.');
  return [s.slice(0, i), s.slice(i + 1)];
}

/** `rej.x` → `x`, così le righe scartate si valutano come righe target. */
function stripPrefix(e: Expr): Expr {
  if (e.type === 'ref' && e.path[0] === 'rej') return { ...e, path: e.path.slice(1) };
  if (e.type === 'call') return { ...e, args: e.args.map(stripPrefix) };
  if (e.type === 'bin') return { ...e, left: stripPrefix(e.left), right: stripPrefix(e.right) };
  if (e.type === 'unary') return { ...e, arg: stripPrefix(e.arg) };
  return e;
}
