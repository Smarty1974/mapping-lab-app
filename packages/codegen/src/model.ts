import { namespacesOf, parseExpr, walkExpr, type Expr, type InputData, type Spec } from '@mapping-lab/spec-model';
import type { RunResult } from '@mapping-lab/rule-engine';

/** File del progetto: testo, oppure byte (dataset host di prova). */
export type GeneratedFiles = Record<string, string | Uint8Array>;

/** Uno scenario di prova del laboratorio: diventa un test nel progetto generato. */
export interface Scenario {
  name: string;
  inputs: Record<string, InputData>;
  expected: RunResult;
}

/** Nome di cartella e di metodo Java per uno scenario. */
export function scenarioSlug(name: string, i: number): string {
  const s = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
  return s && /^[a-z]/.test(s) ? s : `scenario_${i + 1}${s ? `_${s}` : ''}`;
}

export function scenariosOf(o: CodegenOptions): Scenario[] {
  if (o.scenarios?.length) return o.scenarios;
  return o.fixtures ? [{ name: 'laboratorio', inputs: o.fixtures.inputs, expected: o.fixtures.expected }] : [];
}

export interface CodegenOptions {
  groupId?: string;
  artifactId?: string;
  /** Package Java di base, es. `it.banca.mapping`. */
  packageName?: string;
  /** Testo YAML originale, copiato nel progetto per tracciabilità. */
  specText?: string;
  /** Dati di prova e risultato del laboratorio: diventano test di regressione nel progetto generato. */
  fixtures?: { inputs: Record<string, InputData>; expected: RunResult };
  /** Più scenari di prova: un test per ciascuno (ha la precedenza su fixtures). */
  scenarios?: Scenario[];
  /** Libreria dei copybook (nome → testo) per i tracciati host. */
  copybooks?: Record<string, string>;
  quarkusVersion?: string;
  sparkVersion?: string;
  javaVersion?: number;
}

export interface CodegenResult {
  files: GeneratedFiles;
  /** Differenze di semantica o parti da completare a mano. */
  warnings: string[];
  /** Comando per eseguire i test del progetto generato. */
  testCommand: string;
}

export const DEFAULTS = {
  groupId: 'it.mappinglab',
  packageName: 'it.mappinglab.rules',
  quarkusVersion: '3.33.0',
  sparkVersion: '4.0.4',
  javaVersion: 21,
};

/** Campi di mapping divisi tra riga per riga e window (stesso ordine del motore). */
export function splitFields(fields: { name: string; expr: string }[]) {
  const parsed = fields.map((f) => ({ ...f, ast: parseExpr(f.expr) }));
  const isWindow = (e: Expr) => {
    let w = false;
    walkExpr(e, (n) => {
      if (n.type === 'call' && n.name === 'window') w = true;
    });
    return w;
  };
  return { rowFields: parsed.filter((p) => !isWindow(p.ast)), winFields: parsed.filter((p) => isWindow(p.ast)), all: parsed };
}

export function windowNodes(e: Expr): Extract<Expr, { type: 'call' }>[] {
  const out: Extract<Expr, { type: 'call' }>[] = [];
  walkExpr(e, (n) => {
    if (n.type === 'call' && n.name === 'window') out.push(n);
  });
  return out;
}

/** Colonne del target dopo ogni passo, calcolate dalla regola come fa il motore. */
export function columnPlan(spec: Spec, target: string) {
  const cols: string[] = [];
  for (const m of spec.mapping.filter((x) => x.target === target)) for (const f of m.fields) if (!cols.includes(f.name)) cols.push(f.name);
  const afterMapping = [...cols];
  let current = [...cols];
  const expand = spec.expand
    .filter((x) => x.target === target)
    .map((e) => {
      const before = current;
      let next = before.filter((c) => !e.drop.includes(c));
      if (!next.includes(e.into)) {
        const idx = e.columns.map((c) => before.indexOf(c)).filter((i) => i >= 0);
        const at = idx.length ? Math.min(...idx) : next.length;
        next = [...next];
        next.splice(Math.min(at, next.length), 0, e.into);
      }
      current = next;
      return { block: e, before, after: next };
    });
  const timeline = spec.timeline.filter((x) => x.target === target).map((t) => ({ block: t, columns: [...current] }));
  const reduce = spec.reduce
    .filter((x) => x.target === target)
    .map((r) => {
      const before = current;
      let next = r.maintain.length ? before.filter((c) => r.groupBy.includes(c) || r.maintain.includes(c)) : [...before];
      for (const a of r.aggregate) if (!next.includes(a.name)) next = [...next, a.name];
      current = next;
      return { block: r, before, after: next };
    });
  const addRows = spec.addRows
    .filter((x) => x.target === target)
    .map((a) => {
      const next = [...current];
      for (const f of a.fields) if (!next.includes(f.name)) next.push(f.name);
      current = next;
      return { block: a, after: next };
    });
  const order = spec.order
    .filter((x) => x.target === target)
    .map((o) => {
      if (o.number && !current.includes(o.number.field)) current = [...current, o.number.field];
      return { block: o, columns: [...current] };
    });
  return { afterMapping, expand, timeline, reduce, addRows, order, final: current };
}

/** Il nome è una join? (per src.<join>.<campo>). */
export function isJoin(spec: Spec, name: string) {
  return spec.sources.some((s) => s.name === name && s.kind === 'join');
}

export { namespacesOf };

/** Separatore da usare per i dati di prova di un input. */
export function fixtureSeparator(spec: Spec, name: string, content: string): string {
  const s = spec.sources.find((x) => x.name === name);
  if (s?.kind === 'file' && s.type === 'csv') return s.separator;
  const first = content.split(/\r?\n/, 1)[0] ?? '';
  let best = ',';
  let n = 0;
  for (const c of [',', ';', '|', '\t']) {
    const k = first.split(c).length - 1;
    if (k > n) {
      best = c;
      n = k;
    }
  }
  return best;
}
