import type { InputData } from '@mapping-lab/spec-model';

/** Scenario ridotto a quel che serve qui. */
export interface WithInputs {
  id: string;
  inputs: Record<string, InputData>;
}

/** Dataset tolti di recente: nome della sorgente → id dello scenario → dati. Servono per «Annulla» e per il taglia/incolla. */
export type RemovedBuffer = Map<string, Map<string, InputData>>;

export interface SyncResult<S extends WithInputs> {
  scenarios: S[];
  /** Sorgenti i cui dati sono stati eliminati (in almeno uno scenario). */
  removed: string[];
  /** Rinomine riconosciute: i dati seguono il nuovo nome. */
  renamed: [string, string][];
  /** Sorgenti tornate con lo stesso nome: dati ripresi dal buffer. */
  restored: string[];
  changed: boolean;
}

const hasData = (v: InputData | undefined) => v !== undefined && (typeof v === 'string' ? v.length > 0 : v.content.length > 0);

/**
 * Allinea i dataset degli scenari alle sorgenti della regola:
 *  - una sorgente eliminata porta via i suoi dati da tutti gli scenari (tenuti nel buffer: se la sorgente torna, tornano);
 *  - una sola sorgente tolta e una sola aggiunta = rinomina: i dati seguono il nuovo nome;
 *  - una sorgente che ricompare (taglia e incolla, annulla nell'editor) riprende i suoi dati.
 */
export function syncDatasets<S extends WithInputs>(prevNames: string[], nextNames: string[], scenarios: S[], buffer: RemovedBuffer): SyncResult<S> {
  const prev = new Set(prevNames);
  const next = new Set(nextNames);
  const removed = prevNames.filter((n) => !next.has(n));
  const added = nextNames.filter((n) => !prev.has(n));
  const out: SyncResult<S> = { scenarios, removed: [], renamed: [], restored: [], changed: false };
  if (!removed.length && !added.length) return out;

  const rename = removed.length === 1 && added.length === 1 && !buffer.has(added[0]!) ? ([removed[0]!, added[0]!] as [string, string]) : null;

  const scenariosOut = scenarios.map((sc) => {
    let inputs = sc.inputs;
    const edit = () => (inputs === sc.inputs ? (inputs = { ...sc.inputs }) : inputs);
    if (rename) {
      const [from, to] = rename;
      if (hasData(inputs[from]) && !hasData(inputs[to])) {
        edit()[to] = inputs[from]!;
        delete edit()[from];
      } else if (from in inputs) delete edit()[from];
    } else {
      for (const name of removed) {
        if (!(name in inputs)) continue;
        if (hasData(inputs[name])) {
          const saved = buffer.get(name) ?? new Map<string, InputData>();
          saved.set(sc.id, inputs[name]!);
          buffer.set(name, saved);
          if (!out.removed.includes(name)) out.removed.push(name);
        }
        delete edit()[name];
      }
      for (const name of added) {
        const saved = buffer.get(name)?.get(sc.id);
        if (saved !== undefined && !hasData(inputs[name])) {
          edit()[name] = saved;
          if (!out.restored.includes(name)) out.restored.push(name);
        }
      }
    }
    return inputs === sc.inputs ? sc : { ...sc, inputs };
  });
  if (rename) out.renamed.push(rename);
  for (const name of out.restored) buffer.delete(name);
  // Il buffer resta piccolo: le ultime 10 sorgenti tolte.
  while (buffer.size > 10) buffer.delete(buffer.keys().next().value!);
  out.changed = scenariosOut.some((s, i) => s !== scenarios[i]);
  out.scenarios = out.changed ? scenariosOut : scenarios;
  return out;
}
