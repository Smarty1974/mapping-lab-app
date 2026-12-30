import type { Spec } from './types';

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

