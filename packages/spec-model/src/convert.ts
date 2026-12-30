import { Document, isMap, isNode, isScalar, isSeq, parseDocument, Scalar, YAMLMap, YAMLSeq, type Node as YNode } from 'yaml';
import { parseSpec } from './parse';
import { columnPlan } from './plan';
import type { ParseOptions, Spec } from './types';
import { namespacesOf } from './validate';

export interface ConvertResult {
  yaml?: string;
  error?: string;
  /** Cose da ricontrollare a mano dopo la conversione. */
  warnings: string[];
}

/**
 * Converte una regola nel formato precedente (sources, mapping, expand, timeline, reduce, add_rows, order) nel
 * formato pipeline. Ogni target diventa una catena di passi: filter (where), mapping, validate (validate_post),
 * union (più blocchi mapping), expand, timeline, reduce, union con le righe aggiunte (add_rows), order. L'ultimo passo
 * prende il nome del target. Commenti, espressioni e stile dei blocchi originali restano dove possibile.
 * Il risultato si traduce nello stesso modello interno di prima: stessi dati, stessi scarti, stesso codice generato.
 */
export function convertLegacy(text: string, options: ParseOptions = {}): ConvertResult {
  const warnings: string[] = [];
  const parsed = parseSpec(text, options);
  const spec = parsed.spec;
  if (!spec) return { error: 'la regola non si legge: correggi gli errori del YAML prima di convertirla', warnings };
  if (spec.format === 'pipeline') return { error: 'la regola è già nel formato pipeline', warnings };
  const errors = parsed.diagnostics.filter((d) => d.severity === 'error');
  if (errors.length) return { error: `la regola ha ${errors.length} errori: correggili prima di convertirla (${errors[0]!.message})`, warnings };

  const doc = parseDocument(text);
  const out = new Document({});
  const root = out.contents as YAMLMap;
  const n = (v: unknown): YNode => (isNode(v) ? (v as YNode) : (out.createNode(v) as YNode));
  const get = (path: (string | number)[]) => doc.getIn(path, true) as YNode | undefined;
  const clone = (x: YNode | undefined) => (x ? (x.clone() as YNode) : undefined);
  const keyComment = (k: string): string | undefined => {
    const pair = (doc.contents as YAMLMap).items.find((p) => isScalar(p.key) && (p.key as Scalar).value === k);
    return pair && isScalar(pair.key) ? (pair.key as Scalar).commentBefore ?? undefined : undefined;
  };
  const sectionComments = new Map<string, string | undefined>();
  for (const k of ['sources', 'mapping', 'expand', 'timeline', 'reduce', 'add_rows', 'order']) sectionComments.set(k, keyComment(k));
  const takeComment = (k: string) => {
    const c = sectionComments.get(k);
    sectionComments.delete(k);
    return c;
  };

  const steps = new YAMLSeq();
  const names = new Set(spec.sources.map((s) => s.name));
  const unique = (base: string) => {
    let x = base;
    while (names.has(x)) x = `${x}_x`;
    names.add(x);
    return x;
  };
  const step = (fields: [string, unknown][], comment?: string): YAMLMap => {
    const m = new YAMLMap();
    for (const [k, v] of fields) if (v !== undefined) m.set(n(k), n(v));
    if (comment) m.commentBefore = comment;
    steps.items.push(m);
    return m;
  };
  /** Le sorgenti di tipo target del formato precedente: si leggono dal passo finale del target. */
  const alias = new Map<string, string>();
  const aliasText = (v: string) => {
    for (const [a, t] of alias) {
      if (v === a) v = t;
      v = v.replace(new RegExp(`\\bsrc\\.${a}\\.`, 'g'), `src.${t}.`).replace(new RegExp(`^${a}\\.`), `${t}.`);
    }
    return v;
  };
  const renameRefs = (node: YNode | undefined) => {
    if (!node || !alias.size) return node;
    const visit = (x: unknown) => {
      if (isScalar(x) && typeof x.value === 'string') x.value = aliasText(x.value); else if (isMap(x)) for (const p of x.items) visit(p.value);
      else if (isSeq(x)) for (const it of x.items) visit(it);
    };
    visit(node);
    return node;
  };

  const legacyItems = (section: string): YAMLMap[] => {
    const seq = get([section]);
    return isSeq(seq) ? (seq.items as YAMLMap[]) : [];
  };
  const srcSeq = get(['sources', 'input']) ?? get(['sources']);
  const srcItems = isSeq(srcSeq) ? (srcSeq.items as YAMLMap[]) : [];
  const byTarget = (section: string, t: string) => legacyItems(section).filter((m) => isMap(m) && m.get('target') === t);

  const emitTarget = (t: string, sp: Spec) => {
    const chain: string[] = [];
    const last = () => chain[chain.length - 1]!;
    const blocks = byTarget('mapping', t);
    const many = blocks.length > 1;
    const plan = columnPlan(sp, t);
    blocks.forEach((b, k) => {
      const sfx = many ? `${k + 1}` : '';
      let src = String(b.get('source') ?? '');
      let fields = renameRefs(clone(b.get('fields', true) as YNode));
      const where = b.get('where');
      const first = k === 0 ? takeComment('mapping') : undefined;
      if (where != null) {
        const f = unique(`${t}_filtro${sfx}`);
        step([['name', f], ['type', 'filter'], ['source', alias.get(src) ?? src], ['rules', [aliasText(String(where))]]], first);
        const inner = namespacesOf(src, sp.sources);
        if (inner.length === 1 && fields) {
          // una sola sorgente: dopo il filtro le colonne si chiamano src.<filtro>.<campo>
          const was = alias.get(inner[0]!) ?? inner[0]!;
          const saved = new Map(alias);
          alias.clear();
          alias.set(was, f);
          renameRefs(fields);
          alias.clear();
          for (const [k, v] of saved) alias.set(k, v);
        }
        src = f;
      }
      const m = unique(`${t}_mapping${sfx}`);
      step([['name', m], ['type', 'mapping'], ['source', alias.get(src) ?? src], ['fields', fields ?? {}]], [first && where == null ? first : undefined, b.commentBefore ?? undefined].filter(Boolean).join('\n') || undefined);
      let tail = m;
      const vp = b.get('validate_post', true) as YNode | undefined;
      if (vp && isSeq(vp) && vp.items.length) {
        tail = unique(`${t}_validi${sfx}`);
        step([['name', tail], ['type', 'validate'], ['source', m], ['rules', clone(vp)]]);
      }
      chain.push(tail);
    });
    if (many) {
      const u = unique(`${t}_unione`);
      step([['name', u], ['type', 'union'], ['sources', [...chain]]]);
      chain.length = 0;
      chain.push(u);
    }
    if (!blocks.length) return;
    const copy = (section: string, kind: string, base: string) =>
      byTarget(section, t).forEach((item, j, all) => {
        const name = unique(all.length > 1 ? `${t}_${base}${j + 1}` : `${t}_${base}`);
        const m = step([['name', name], ['type', kind], ['source', last()]], [j === 0 ? takeComment(section) : undefined, item.commentBefore ?? undefined].filter(Boolean).join('\n') || undefined);
        for (const p of item.items) if (!(isScalar(p.key) && (p.key as Scalar).value === 'target')) m.items.push(p.clone() as never);
        chain.push(name);
      });
    copy('expand', 'expand', 'espanso');
    copy('timeline', 'timeline', 'timeline');
    // reduce: keep era la riga da tenere, maintain i campi presi da quella riga → keep a mappa (first, last, min_by, max_by)
    byTarget('reduce', t).forEach((item, j, all) => {
      const r = sp.reduce.filter((x) => x.target === t)[j]!;
      const before = plan.reduce[j]?.before ?? [];
      const name = unique(all.length > 1 ? `${t}_ridotto${j + 1}` : `${t}_ridotto`);
      const keepRaw = r.keep.trim();
      const km = /^(min|max)\(\s*([\w$]+)\s*\)$/i.exec(keepRaw);
      const pick = (f: string) => (km ? `${km[1]!.toLowerCase()}_by(${f}, ${km[2]})` : keepRaw === 'last' ? `last(${f})` : `first(${f})`);
      const kept = (r.maintain.length ? before.filter((c) => r.maintain.includes(c)) : before).filter((c) => !r.groupBy.includes(c) && !r.aggregate.some((a) => a.name === c));
      const keep = new YAMLMap();
      for (const f of kept) keep.set(n(f), n(pick(f)));
      const agg = item.get('aggregate', true);
      if (isMap(agg)) for (const p of agg.items) keep.items.push(p.clone() as never);
      const m = step(
        [['name', name], ['type', 'reduce'], ['source', last()], ['group_by', clone(item.get('group_by', true) as YNode)]],
        [j === 0 ? takeComment('reduce') : undefined, item.commentBefore ?? undefined].filter(Boolean).join('\n') || undefined,
      );
      if (keep.items.length) m.set(n('keep'), keep);
      chain.push(name);
    });
    byTarget('add_rows', t).forEach((item, j, all) => {
      const sfx = all.length > 1 ? `${j + 1}` : '';
      const src = String(item.get('source') ?? '');
      const a = unique(`${t}_aggiunte${sfx}`);
      step([['name', a], ['type', 'mapping'], ['source', alias.get(src) ?? src], ['fields', renameRefs(clone(item.get('fields', true) as YNode)) ?? {}]], [j === 0 ? takeComment('add_rows') : undefined, item.commentBefore ?? undefined].filter(Boolean).join('\n') || undefined);
      const u = unique(`${t}_con_aggiunte${sfx}`);
      step([['name', u], ['type', 'union'], ['sources', [last(), a]]]);
      chain.push(u);
    });
    copy('order', 'order', 'ordinato');
    // l'ultimo passo prende il nome del target
    const final = last();
    if (final && final !== t) {
      names.delete(final);
      for (const it of steps.items as YAMLMap[]) {
        if (it.get('name') === final) it.set('name', t);
        if (it.get('source') === final) it.set('source', t);
        const ss = it.get('sources', true);
        if (isSeq(ss)) ss.items = ss.items.map((x) => (isScalar(x) && x.value === final ? n(t) : x)) as never;
      }
    }
    names.add(t);
  };

  // sorgenti nell'ordine; una sorgente di tipo target fa scrivere prima la catena del suo target
  const done = new Set<string>();
  srcItems.forEach((item, i) => {
    const s = spec.sources[i];
    if (!s || !isMap(item)) return;
    if (s.kind === 'target') {
      if (!done.has(s.target)) {
        emitTarget(s.target, spec);
        done.add(s.target);
      }
      alias.set(s.name, s.target);
      if (s.fields?.length) warnings.push(`sorgente ${s.name} (type: target) con campi calcolati: spostali nel passo che la legge`);
      return;
    }
    const c = renameRefs(item.clone() as YNode) as YAMLMap;
    if (i === 0) {
      const head = [takeComment('sources'), isSeq(srcSeq) ? srcSeq.commentBefore : undefined, c.commentBefore].filter(Boolean).join('\n');
      if (head) c.commentBefore = head;
    }
    steps.items.push(c);
  });
  for (const t of spec.targets) if (!done.has(t.name)) emitTarget(t.name, spec);

  root.set(n('key'), clone(get(['key'])) ?? n(spec.key));
  const head = keyComment('key');
  if (head) (root.items[0]!.key as Scalar).commentBefore = head;
  root.set(n('version'), clone(get(['version'])) ?? n(spec.version));
  root.set(n('pipeline'), steps);
  const tseq = new YAMLSeq();
  const targetItems = get(['targets']);
  if (isSeq(targetItems))
    (targetItems.items as YAMLMap[]).forEach((item, i) => {
      const t = spec.targets[i];
      if (!t || !isMap(item)) return;
      if (!spec.mapping.some((m) => m.target === t.name)) {
        warnings.push(`${t.name}: target senza mapping, non convertito (nel formato pipeline un target scrive un passo)`);
        tseq.commentBefore = [tseq.commentBefore, ` ${t.name}@${t.version ?? '1.0'}: target senza mapping nel formato precedente, da completare${item.commentBefore ? ` (${item.commentBefore.trim()})` : ''}`].filter(Boolean).join('\n');
        return;
      }
      const m = new YAMLMap();
      m.set(n('source'), n(t.name));
      for (const p of item.items) m.items.push(p.clone() as never);
      if (item.commentBefore) m.commentBefore = item.commentBefore;
      tseq.items.push(m);
    });
  root.set(n('targets'), tseq);
  const tc = keyComment('targets');
  if (tc) (root.items[root.items.length - 1]!.key as Scalar).commentBefore = tc;
  for (const k of ['reconcile', 'policy', 'spark_sql']) {
    const v = get([k]);
    if (!v) continue;
    root.set(n(k), renameRefs(clone(v)));
    const c = keyComment(k);
    if (c) (root.items[root.items.length - 1]!.key as Scalar).commentBefore = c;
  }
  if (spec.sparkSql.length) warnings.push('spark_sql: le modifiche manuali restano; ricontrolla nella vista Spark SQL che siano ancora agganciate');
  const yaml = out.toString({ lineWidth: 0 });
  // verifica: la regola convertita deve leggersi senza errori
  const check = parseSpec(yaml, options);
  const bad = check.diagnostics.filter((d) => d.severity === 'error');
  if (bad.length) warnings.push(...bad.slice(0, 5).map((d) => `dopo la conversione: ${d.path} ${d.message}`));
  return { yaml, warnings };
}
