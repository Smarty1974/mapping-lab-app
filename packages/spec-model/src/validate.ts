import { columnsOf, parsePic } from '@mapping-lab/cobol';
import { layoutOf } from './copybooks';
import { ExprError, FUNCTIONS, parseExpr, type Expr } from './expr';
import type { DiagnosticSink, PathSeg } from './parse';
import type { ParseOptions, Source, Spec } from './types';

/** Colonne note di un input: dal copybook (autorevole) o dai dati di prova (indicative). */
export type KnownColumns = Map<string, { cols: Set<string>; from: string; strict: boolean }>;

const PIC_FUNCTIONS = new Set(['pic', 'round_pic', 'implied', 'fits_pic']);

/** Dove compare l'espressione: decide quali funzioni e riferimenti sono ammessi. */
export type ExprContext =
  | { kind: 'field'; namespaces: string[]; fields: Set<string>; allowWindow: boolean }
  | { kind: 'row'; namespaces: string[]; fields: Set<string> }
  | { kind: 'dataset'; inputs: string[]; fields: Set<string> };

export interface ExprCheck {
  expr: Expr | null;
  usesWindow: boolean;
}

/** Namespace visibili come `src.<nome>` da una sorgente (un input o una join, anche annidata). */
export function namespacesOf(name: string, sources: Source[], seen = new Set<string>()): string[] {
  const s = sources.find((x) => x.name === name);
  if (!s || seen.has(name)) return [];
  seen.add(name);
  if (s.kind === 'filter') {
    const inner = namespacesOf(s.source, sources, seen);
    return inner.length === 1 ? [s.name] : inner;
  }
  if (s.kind !== 'join') return [s.name];
  return [...namespacesOf(s.left, sources, seen), ...namespacesOf(s.right, sources, seen), ...(s.fields?.length ? [s.name] : [])];
}

export function checkExpression(text: string, path: PathSeg[], ctx: ExprContext, sink: DiagnosticSink, known?: KnownColumns): ExprCheck {
  return checkExpressionWith(text, path, ctx, sink, known);
}

function checkExpressionWith(text: string, path: PathSeg[], ctx: ExprContext, sink: DiagnosticSink, known?: KnownColumns): ExprCheck {
  if (!text.trim()) return { expr: null, usesWindow: false };
  let expr: Expr;
  try {
    expr = parseExpr(text);
  } catch (e) {
    if (e instanceof ExprError) sink.error(path, `espressione non valida: ${e.message} (colonna ${e.pos + 1})`, e.pos);
    else sink.error(path, `espressione non valida: ${String(e)}`);
    return { expr: null, usesWindow: false };
  }
  let usesWindow = false;

  // Contesto di ogni nodo: dentro un aggregato? dentro una window?
  const visit = (n: Expr, inAggregate: boolean, inWindow: boolean, parent: Expr | null, argIndex: number) => {
    if (n.type === 'call') {
      const info = FUNCTIONS[n.name];
      if (!info) {
        sink.error(path, `funzione "${n.name}" sconosciuta`, n.pos);
        return;
      }
      if (n.args.length < info.min || n.args.length > info.max) {
        const range = info.max === Infinity ? `almeno ${info.min}` : info.min === info.max ? `${info.min}` : `da ${info.min} a ${info.max}`;
        sink.error(path, `${n.name}: attesi ${range} argomenti, trovati ${n.args.length} — ${info.signature}`, n.pos);
      }
      if (PIC_FUNCTIONS.has(n.name) && n.args[1]) {
        const a = n.args[1];
        if (a.type !== 'lit' || typeof a.value !== 'string') sink.error(path, `${n.name}: la PIC va scritta tra virgolette, es. "S9(5)V99"`, a.pos);
        else {
          try {
            const p = parsePic(a.value);
            if (n.name === 'implied' && p.kind !== 'numeric') sink.error(path, `implied: PIC ${a.value} non numerica`, a.pos);
          } catch (e) {
            sink.error(path, `${n.name}: ${e instanceof Error ? e.message : String(e)}`, a.pos);
          }
        }
      }
      if (info.kind === 'window') {
        usesWindow = true;
        if (ctx.kind !== 'field' || !ctx.allowWindow) sink.error(path, 'window() è ammessa solo nei campi di mapping', n.pos);
        if (inWindow || inAggregate) sink.error(path, 'window() non può essere annidata', n.pos);
        const [agg, grp] = n.args;
        if (agg && !(agg.type === 'call' && FUNCTIONS[agg.name]?.kind === 'aggregate'))
          sink.error(path, 'il primo argomento di window() deve essere un aggregato: count, sum, min, max, avg, …', agg.pos);
        if (grp && !(grp.type === 'call' && grp.name === 'group_by')) sink.error(path, 'il secondo argomento di window() deve essere group_by(…)', grp.pos);
        n.args.forEach((a, i) => visit(a, false, true, n, i));
        return;
      }
      if (info.kind === 'group' && !(parent?.type === 'call' && parent.name === 'window' && argIndex === 1))
        sink.error(path, 'group_by() si usa solo come secondo argomento di window()', n.pos);
      if (n.name === 'min_by' || n.name === 'max_by') {
        sink.error(path, `${n.name} si usa solo come campo di keep in un reduce, es. id: ${n.name}(id, saldo)`, n.pos);
        return;
      }
      if (info.kind === 'aggregate') {
        if (inAggregate) sink.error(path, `aggregato "${n.name}" annidato in un altro aggregato`, n.pos);
        const allowed = ctx.kind === 'dataset' || inWindow;
        if (!allowed) sink.error(path, `"${n.name}" è un aggregato: usalo dentro window(…) o in reconcile`, n.pos);
        n.args.forEach((a, i) => visit(a, true, inWindow, n, i));
        return;
      }
      n.args.forEach((a, i) => visit(a, inAggregate, inWindow, n, i));
      return;
    }
    if (n.type === 'bin') {
      visit(n.left, inAggregate, inWindow, n, 0);
      visit(n.right, inAggregate, inWindow, n, 1);
      return;
    }
    if (n.type === 'unary') return visit(n.arg, inAggregate, inWindow, n, 0);
    if (n.type === 'ref') checkRef(n.path, n.pos, inAggregate);
  };

  const checkRef = (p: string[], pos: number, inAggregate: boolean) => {
    const last = p[p.length - 1];
    if (last === '$rows' && !inAggregate) sink.error(path, '$rows si usa solo dentro un aggregato, es. count($rows)', pos);
    const head = p[0];
    if (head === 'src') {
      const ns = p[1];
      if (p.length !== 3) return sink.error(path, `riferimento "${p.join('.')}" non valido: usa src.<sorgente>.<campo>`, pos);
      const visible = ctx.kind === 'dataset' ? ctx.inputs : ctx.namespaces;
      if (!visible.includes(ns!)) sink.error(path, `sorgente "${ns}" non visibile qui (disponibili: ${visible.join(', ') || 'nessuna'})`, pos);
      if (ctx.kind === 'dataset' && !inAggregate) sink.error(path, `in reconcile "${p.join('.')}" va dentro un aggregato`, pos);
      const k = known?.get(ns!);
      const col = p[2]!;
      if (k && col !== '$rows' && !k.cols.has(col)) {
        const similar = [...k.cols].find((c) => c.toUpperCase() === col.toUpperCase().replace(/-/g, '_'));
        const msg = `colonna "${col}" non presente ${k.from} di "${ns}"${similar ? ` (forse ${similar}?)` : ''}`;
        if (k.strict) sink.error(path, msg, pos);
        else sink.warn(path, msg, pos);
      }
      return;
    }
    if (head === 'rej') {
      if (ctx.kind !== 'dataset') sink.error(path, 'rej.* è disponibile solo in reconcile', pos);
      return;
    }
    const field = head === 'tgt' ? p[1] : p.length === 1 ? head : undefined;
    if (field === undefined || p.length > (head === 'tgt' ? 2 : 1)) {
      return sink.error(path, `riferimento "${p.join('.')}" non valido: usa src.<sorgente>.<campo>, tgt.<campo> o <campo>`, pos);
    }
    if (field === '$rows') return;
    if (ctx.kind === 'dataset' && !inAggregate) sink.error(path, `in reconcile "${p.join('.')}" va dentro un aggregato`, pos);
    if (!ctx.fields.has(field)) sink.error(path, `campo "${field}" non definito (o definito dopo); per una colonna del dataset letto usa src.<sorgente>.<campo>`, pos);
  };

  visit(expr, false, false, null, 0);
  return { expr, usesWindow };
}

/** Controlli semantici sulla specifica normalizzata. Le diagnostiche vanno in `sink`. */
export function validateSpec(spec: Spec, sink: DiagnosticSink, options: ParseOptions = {}): void {
  const known: KnownColumns = new Map();
  spec.sources.forEach((s, i) => {
    if (s.kind !== 'file') return;
    if (s.type === 'host' && s.copybook) {
      const r = layoutOf(s.copybook, options.copybooks);
      const p: PathSeg[] = ['sources', 'input', i, 'copybook'];
      if (r.missing) {
        if (options.copybooks) sink.warn(p, `copybook "${r.name}" non presente nella libreria: caricalo nella scheda Copybook o scrivilo nel YAML`);
      } else if (r.error) sink.error(p, `copybook ${r.name}: ${r.error}`);
      else if (r.layout) known.set(s.name, { cols: new Set(columnsOf(r.layout)), from: `nel copybook ${r.name}`, strict: true });
    } else if (options.columns?.[s.name]?.length) known.set(s.name, { cols: new Set(options.columns[s.name]), from: 'nei dati di prova', strict: false });
  });
  const checkExpression = (t: string, p: PathSeg[], c: ExprContext, k: DiagnosticSink) => checkExpressionWith(t, p, c, k, known);
  const names = new Set<string>();
  spec.sources.forEach((s, i) => {
    const p: PathSeg[] = ['sources', 'input', i];
    if (names.has(s.name) && !options.pipeline) sink.error([...p, 'name'], `sorgente "${s.name}" dichiarata due volte`);
    if (s.kind === 'join') {
      for (const side of ['left', 'right'] as const) {
        const ref = s[side];
        if (ref && !names.has(ref))
          sink.error([...p, side], spec.sources.some((x) => x.name === ref) ? `"${ref}" deve essere dichiarata prima della join` : `sorgente "${ref}" inesistente`);
      }
      if (names.has(s.left) && names.has(s.right)) {
        const L = namespacesOf(s.left, spec.sources);
        const both = namespacesOf(s.right, spec.sources).filter((n) => L.includes(n));
        if (both.length)
          sink.error(p, `join "${s.name}": ${both.map((n) => `"${n}"`).join(', ')} compare sia a sinistra (${s.left}) sia a destra (${s.right}); una sorgente può entrare una sola volta in una catena di join`);
      }
    }
    if (s.kind === 'target') {
      if (s.target && !spec.targets.some((t) => t.name === s.target)) sink.error([...p, 'target'], `target "${s.target}" non dichiarato in targets`);
      else if (s.target) {
        // il target si calcola quando si arriva a questa sorgente: tutto ciò che legge deve essere già dichiarato
        const used = [
          ...spec.mapping.filter((m) => m.target === s.target).map((m) => m.source),
          ...spec.addRows.filter((a) => a.target === s.target).map((a) => a.source),
          ...spec.reconcile
            .filter((r) => r.target === s.target)
            .flatMap((r) => r.checks.flatMap((c) => [...c.matchAll(/\bsrc\.([A-Za-z_]\w*)/g)].map((x) => x[1]!))),
        ];
        for (const u of new Set(used))
          if (spec.sources.some((x) => x.name === u) && !names.has(u))
            sink.error(
              [...p, 'target'],
              u === s.name
                ? `"${s.name}" legge il target ${s.target}, che a sua volta legge "${s.name}": ciclo`
                : `il target ${s.target} legge "${u}", dichiarata dopo "${s.name}": spostala prima (il target si calcola qui)`,
            );
      }
    }
    if (s.kind === 'filter') {
      if (s.source && !names.has(s.source)) sink.error([...p, 'source'], `sorgente "${s.source}" inesistente o dichiarata dopo`);
      else {
        const inner = namespacesOf(s.source, spec.sources);
        s.rules.forEach((r, j) => checkExpression(r, [...p, 'rules', j], { kind: 'field', namespaces: inner, fields: new Set(), allowWindow: false }, sink));
        if (inner.length === 1 && known.has(inner[0]!)) known.set(s.name, known.get(inner[0]!)!);
      }
    }
    if (s.kind === 'distinct') {
      if (s.source && !names.has(s.source))
        sink.error([...p, 'source'], spec.sources.some((x) => x.name === s.source) ? `"${s.source}" deve essere dichiarata prima` : `sorgente "${s.source}" inesistente`);
      const inner = namespacesOf(s.source, spec.sources);
      const cols = new Set<string>();
      s.by.forEach((b, j) => {
        const dot = b.indexOf('.');
        const ns = dot > 0 ? b.slice(0, dot) : undefined;
        const col = dot > 0 ? b.slice(dot + 1) : b;
        if (ns && names.has(s.source) && !inner.includes(ns)) sink.error([...p, 'by', j], `"${ns}" non fa parte di ${s.source} (${inner.join(', ')})`);
        if (cols.has(col)) sink.error([...p, 'by', j], `colonna "${col}" ripetuta in by`);
        cols.add(col);
      });
      known.set(s.name, { cols, from: 'nelle colonne by', strict: true });
    }
    names.add(s.name);
    if (s.fields?.length) {
      // Campi calcolati: ognuno vede le colonne della sorgente e i campi calcolati prima di lui.
      const namespaces = namespacesOf(s.name, spec.sources);
      const own = s.name;
      const prev = known.get(own);
      const entry = s.kind === 'join' || !prev ? { cols: new Set<string>(), from: 'tra i campi calcolati', strict: s.kind === 'join' } : { ...prev, cols: new Set(prev.cols) };
      if (s.kind === 'join' || prev) known.set(own, entry);
      const seen = new Set<string>();
      for (const f of s.fields) {
        const fp: PathSeg[] = [...p, 'fields', f.name];
        if (seen.has(f.name)) sink.error(fp, `campo calcolato "${f.name}" dichiarato due volte`);
        if (s.kind === 'file' && prev?.cols.has(f.name)) sink.warn(fp, `"${f.name}" esiste già ${prev.from}: il campo calcolato lo sostituisce`);
        checkExpression(f.expr, fp, { kind: 'field', namespaces, fields: new Set(), allowWindow: false }, sink);
        seen.add(f.name);
        entry.cols.add(f.name);
      }
    }
  });

  const targetNames = new Set<string>();
  spec.targets.forEach((t, i) => {
    if (targetNames.has(t.name)) sink.error(['targets', i], `target "${t.name}" dichiarato due volte`);
    targetNames.add(t.name);
  });

  /** Campi noti di ciascun target, aggiornati man mano che si scorre la pipeline. */
  const fieldsOf = new Map<string, Set<string>>();
  const checkTarget = (t: string, path: PathSeg[]) => {
    if (!t) sink.error(path, 'manca "target"');
    else if (!targetNames.has(t)) sink.error([...path, 'target'], `target "${t}" non dichiarato in targets`);
  };

  spec.mapping.forEach((m, i) => {
    const p: PathSeg[] = ['mapping', i];
    checkTarget(m.target, p);
    if (!m.source) sink.error(p, 'manca "source": la sorgente (input o join) del blocco');
    else if (!names.has(m.source)) sink.error([...p, 'source'], `sorgente "${m.source}" inesistente`);
    if (fieldsOf.has(m.target) && !options.pipeline) sink.warn([...p, 'target'], `più blocchi mapping per "${m.target}": le righe vengono accodate`);
    const namespaces = namespacesOf(m.source, spec.sources);
    const fields = new Set<string>();
    const all = new Set(m.fields.map((f) => f.name));
    // Prima fase: campi riga per riga. Seconda: window (vedono tutti i campi della prima fase).
    const windowFields: typeof m.fields = [];
    for (const f of m.fields) {
      const fp = [...p, 'fields', f.name];
      const probe = checkExpression(f.expr, fp, { kind: 'field', namespaces, fields: new Set(all), allowWindow: true }, sinkProbe());
      if (probe.usesWindow) windowFields.push(f);
      else {
        checkExpression(f.expr, fp, { kind: 'field', namespaces, fields, allowWindow: true }, sink);
        fields.add(f.name);
      }
    }
    for (const f of windowFields) {
      checkExpression(f.expr, [...p, 'fields', f.name], { kind: 'field', namespaces, fields, allowWindow: true }, sink);
      fields.add(f.name);
    }
    if (m.where) checkExpression(m.where, [...p, 'where'], { kind: 'field', namespaces, fields: new Set(), allowWindow: false }, sink);
    m.validatePost.forEach((v, j) => checkExpression(v, [...p, 'validate_post', j], { kind: 'row', namespaces: [], fields }, sink));
    const prev = fieldsOf.get(m.target) ?? new Set<string>();
    fields.forEach((f) => prev.add(f));
    fieldsOf.set(m.target, prev);
  });

  const fieldsFor = (t: string) => fieldsOf.get(t) ?? new Set<string>();

  spec.expand.forEach((e, i) => {
    const p: PathSeg[] = ['expand', i];
    checkTarget(e.target, p);
    const fields = fieldsFor(e.target);
    if (!e.columns.length) sink.error([...p, 'columns'], 'indica almeno una colonna da espandere');
    if (e.how === 'split' && e.columns.length !== 1) sink.error([...p, 'columns'], 'split richiede una sola colonna');
    e.columns.forEach((c) => {
      if (!fields.has(c)) sink.error([...p, 'columns'], `colonna "${c}" non presente nel target`);
    });
    if (!e.into) sink.error(p, 'manca "into": il nome della colonna risultante');
    e.drop.forEach((c) => {
      if (!fields.has(c)) sink.warn([...p, 'drop'], `colonna "${c}" da eliminare non presente`);
      fields.delete(c);
    });
    if (e.into) fields.add(e.into);
  });

  spec.timeline.forEach((tl, i) => {
    const p: PathSeg[] = ['timeline', i];
    checkTarget(tl.target, p);
    const fields = fieldsFor(tl.target);
    if (!tl.groupBy.length) sink.error([...p, 'group_by'], 'indica i campi del gruppo (es. rapporto e condizione)');
    const need = (c: string | undefined, key: string) => {
      if (!c) sink.error([...p, key], `manca "${key}": il campo con la data`);
      else if (!fields.has(c)) sink.error([...p, key], `campo "${c}" non presente nel target`);
    };
    need(tl.from, 'from');
    need(tl.to, 'to');
    if (tl.priority && !fields.has(tl.priority)) sink.error([...p, 'priority'], `campo "${tl.priority}" non presente nel target`);
    for (const [k, list] of [['group_by', tl.groupBy], ['merge', tl.merge]] as const)
      list.forEach((c) => {
        if (!fields.has(c)) sink.error([...p, k], `campo "${c}" non presente nel target`);
      });
    if (tl.groupBy.includes(tl.from) || tl.groupBy.includes(tl.to)) sink.error([...p, 'group_by'], 'le date non possono far parte del gruppo');
  });

  spec.reduce.forEach((r, i) => {
    const p: PathSeg[] = ['reduce', i];
    checkTarget(r.target, p);
    const fields = fieldsFor(r.target);
    if (!r.groupBy.length) sink.error([...p, 'group_by'], 'indica almeno un campo in group_by');
    r.groupBy.forEach((g) => {
      if (!fields.has(g)) sink.error([...p, 'group_by'], `campo "${g}" non presente nel target`);
    });
    const keep = r.keep.trim();
    if (keep !== 'first' && keep !== 'last') {
      const m = /^(min|max)\(\s*([\w$]+)\s*\)$/i.exec(keep);
      if (!m) sink.error([...p, 'keep'], `keep "${keep}" non valido: usa min(campo), max(campo), first o last`);
      else if (!fields.has(m[2]!)) sink.error([...p, 'keep'], `campo "${m[2]}" non presente nel target`);
    }
    r.maintain.forEach((c) => {
      if (!fields.has(c)) sink.error([...p, 'maintain'], `campo "${c}" non presente${options.pipeline ? ' nel dataset letto' : ' nel target'}`);
    });
    r.aggregate.forEach((a) => {
      const res = checkExpression(a.expr, [...p, 'aggregate', a.name], { kind: 'dataset', inputs: [], fields }, sink);
      if (res.expr && !(res.expr.type === 'call' && FUNCTIONS[res.expr.name]?.kind === 'aggregate'))
        sink.error([...p, 'aggregate', a.name], 'serve un aggregato, es. sum(saldo)');
    });
    if (r.maintain.length) {
      const kept = new Set([...r.groupBy, ...r.maintain, ...r.aggregate.map((a) => a.name)]);
      [...fields].forEach((f) => {
        if (!kept.has(f)) fields.delete(f);
      });
    }
    r.aggregate.forEach((a) => fields.add(a.name));
  });

  spec.addRows.forEach((a, i) => {
    const p: PathSeg[] = ['add_rows', i];
    checkTarget(a.target, p);
    if (!names.has(a.source)) sink.error([...p, 'source'], `sorgente "${a.source}" inesistente`);
    const namespaces = namespacesOf(a.source, spec.sources);
    const local = new Set<string>();
    a.fields.forEach((f) => {
      checkExpression(f.expr, [...p, 'fields', f.name], { kind: 'field', namespaces, fields: local, allowWindow: false }, sink);
      local.add(f.name);
    });
    const fields = fieldsFor(a.target);
    local.forEach((f) => fields.add(f));
  });

  if (spec.sparkSql.length)
    sink.warn(['spark_sql'], `${spec.sparkSql.length} ${spec.sparkSql.length === 1 ? 'modifica manuale' : 'modifiche manuali'} allo Spark SQL: valgono nello script Spark SQL (e nel suo progetto), il laboratorio esegue lo YAML`);

  const ordered = new Set<string>();
  spec.order.forEach((o, i) => {
    const p: PathSeg[] = ['order', i];
    checkTarget(o.target, p);
    if (ordered.has(o.target)) sink.warn(p, `più blocchi order per ${o.target}: vale l'ultimo ordinamento`);
    ordered.add(o.target);
    const fields = fieldsFor(o.target);
    if (!o.by.length) sink.error([...p, 'by'], 'indica i campi di ordinamento, es. by: [rapporto, condizione]');
    o.by.forEach((b) => {
      if (!fields.has(b.field)) sink.error([...p, 'by'], `campo "${b.field}" non presente nel target`);
    });
    const n = o.number;
    if (!n) return;
    if (!n.field) sink.error([...p, 'number', 'field'], 'manca "field": il campo che riceve il progressivo');
    n.per.forEach((c, k) => {
      if (!fields.has(c)) sink.error([...p, 'number', 'per'], `campo "${c}" non presente nel target`);
      else if (o.by[k]?.field !== c) sink.error([...p, 'number', 'per'], `i campi di per devono essere i primi di by, nello stesso ordine (atteso "${o.by[k]?.field ?? '…'}" in posizione ${k + 1})`);
    });
    if (n.per.includes(n.field) || o.by.some((b) => b.field === n.field)) sink.error([...p, 'number', 'field'], `"${n.field}" è anche un campo di ordinamento`);
    if (n.field) fields.add(n.field);
  });

  spec.reconcile.forEach((r, i) => {
    const p: PathSeg[] = ['reconcile', i];
    checkTarget(r.target, p);
    r.checks.forEach((c, j) => {
      const res = checkExpression(c, [...p, 'checks', j], { kind: 'dataset', inputs: spec.sources.map((s) => s.name), fields: fieldsFor(r.target) }, sink);
      if (res.expr && !(res.expr.type === 'bin' && ['=', '!=', '<', '<=', '>', '>='].includes(res.expr.op)))
        sink.warn([...p, 'checks', j], 'la quadratura dovrebbe essere un confronto, es. count(tgt.$rows) = count(src.x.$rows)');
    });
  });

  for (const t of spec.targets) {
    if (!spec.mapping.some((m) => m.target === t.name)) sink.warn(['targets'], `target "${t.name}" senza blocco mapping`);
  }

  // Uscita host: il copybook deve esistere e i campi devono corrispondere alle colonne finali del target.
  spec.targets.forEach((t, i) => {
    if (t.output.format !== 'host' || !t.output.copybook) return;
    const p: PathSeg[] = ['targets', i, 'output', 'copybook'];
    const r = layoutOf(t.output.copybook, options.copybooks);
    if (r.missing) {
      if (options.copybooks) sink.warn(p, `copybook "${r.name}" non presente nella libreria`);
      return;
    }
    if (r.error || !r.layout) return sink.error(p, `copybook ${r.name}: ${r.error}`);
    const cols = fieldsOf.get(t.name) ?? new Set<string>();
    const key = (c: string) => c.toUpperCase().replace(/-/g, '_');
    const fieldKeys = new Set(columnsOf(r.layout).map(key));
    const colKeys = new Set([...cols].map(key));
    const notWritten = [...cols].filter((c) => !fieldKeys.has(key(c)));
    const blank = columnsOf(r.layout).filter((c) => !colKeys.has(key(c)));
    if (notWritten.length && cols.size && notWritten.length === cols.size && blank.length)
      sink.warn(p, `nessun campo del copybook ${r.name} corrisponde alle colonne del target: nella libreria «Copybook» c'è un altro tracciato con questo nome?`);
    if (notWritten.length) sink.warn(p, `campi del target senza posto nel copybook (non scritti): ${notWritten.join(', ')}`);
    if (blank.length) sink.warn(p, `campi del copybook che il target non valorizza (scritti a spazi o zeri): ${blank.join(', ')}`);
  });
}

/** Sink usa-e-getta: serve solo a sapere se un'espressione contiene window() prima del controllo vero. */
function sinkProbe(): DiagnosticSink {
  return { add() {}, error() {}, warn() {}, items: [] } as unknown as DiagnosticSink;
}
