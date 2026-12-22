import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { runSpec, parseCsv, detectSeparator, type InputPayload, type RunResult } from '@mapping-lab/rule-engine';
import { EXAMPLE_COPYBOOKS, EXAMPLE_INPUTS, EXAMPLE_SPEC, parseSpec, type FileSource, type InputData } from '@mapping-lab/spec-model';
import { syncDatasets, type RemovedBuffer } from './datasets';
import type { RuleDoc, RuleInput, RuleStore, Where } from './ruleStore';

/** Regola salvata da cui viene il lavoro in corso. */
export interface CurrentRule {
  id: string;
  name: string;
  where: Where;
  revision: number;
}

export type EngineMode = 'browser' | 'service';

/** Un insieme di dati di prova: un contenuto per ogni input della regola. */
export interface Scenario {
  id: string;
  name: string;
  inputs: Record<string, InputData>;
}

/** Esito di uno scenario in «Esegui tutti». */
export interface ScenarioRun {
  id: string;
  name: string;
  status: RunResult['status'];
  rows: number;
  rejected: number;
  failedChecks: number;
  error?: string;
}

const STORAGE_KEY = 'mapping-lab:workspace:v2';
const LEGACY_KEY = 'mapping-lab:workspace';

interface Saved {
  yaml: string;
  copybooks: Record<string, string>;
  scenarios: Scenario[];
  activeId: string;
  engine: EngineMode;
  apiUrl: string;
  current?: CurrentRule | null;
  dirty?: boolean;
}

const EMPTY_SPEC = `key: nuova.regola
version: 0.1.0

sources:
  input:
    - name: origine
      type: csv
      separator: ","

targets:
  - schema: destinazione@1.0
    rejected: destinazione_scarti

mapping:
  - target: destinazione
    source: origine
    fields:
      id: map(src.origine.id)
`;

export const newId = () => Math.random().toString(36).slice(2, 10);

function exampleScenarios(): Scenario[] {
  const clienti = EXAMPLE_INPUTS.clienti as string;
  return [
    { id: newId(), name: 'Esempio completo', inputs: { ...EXAMPLE_INPUTS } },
    { id: newId(), name: 'Due clienti, nessun prodotto', inputs: { ...EXAMPLE_INPUTS, clienti: clienti.split('\n').slice(0, 3).join('\n') + '\n', prodotti: 'id_cliente,categoria,prd_0,prd_1\n' } },
  ];
}

function defaults(): Saved {
  const scenarios = exampleScenarios();
  return { yaml: EXAMPLE_SPEC, copybooks: { ...EXAMPLE_COPYBOOKS }, scenarios, activeId: scenarios[0]!.id, engine: 'browser', apiUrl: '' };
}

/** Legge il lavoro salvato; converte il formato precedente (un solo set di input) in uno scenario. */
function load(): Saved {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const s = JSON.parse(raw) as Partial<Saved>;
      if (typeof s.yaml === 'string' && Array.isArray(s.scenarios) && s.scenarios.length) {
        return {
          yaml: s.yaml,
          copybooks: s.copybooks && typeof s.copybooks === 'object' ? s.copybooks : {},
          scenarios: s.scenarios,
          activeId: s.scenarios.some((x) => x.id === s.activeId) ? s.activeId! : s.scenarios[0]!.id,
          engine: s.engine === 'service' ? 'service' : 'browser',
          apiUrl: typeof s.apiUrl === 'string' ? s.apiUrl : '',
          current: s.current && typeof s.current.id === 'string' ? s.current : null,
          dirty: s.dirty === true,
        };
      }
    }
    const legacy = localStorage.getItem(LEGACY_KEY);
    if (legacy) {
      const l = JSON.parse(legacy) as { yaml?: string; inputs?: Record<string, string>; engine?: EngineMode; apiUrl?: string };
      if (typeof l.yaml === 'string') {
        const sc: Scenario = { id: newId(), name: 'Scenario 1', inputs: l.inputs ?? {} };
        return { yaml: l.yaml, copybooks: {}, scenarios: [sc], activeId: sc.id, engine: l.engine === 'service' ? 'service' : 'browser', apiUrl: l.apiUrl ?? '' };
      }
    }
  } catch {
    // dati salvati illeggibili: si riparte dall'esempio
  }
  return defaults();
}

/** Payload per il motore: i dataset host viaggiano in base64 con format: 'binary'. */
export function toPayload(sources: FileSource[], inputs: Record<string, InputData>): Record<string, InputPayload> {
  return Object.fromEntries(sources.map((s) => [s.name, inputs[s.name] ?? '']));
}

/** Colonne note dai CSV di prova (per segnalare nel YAML i riferimenti a colonne inesistenti). */
function csvColumns(sources: FileSource[], inputs: Record<string, InputData>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const s of sources) {
    const v = inputs[s.name];
    if (typeof v !== 'string' || !v.trim() || v.trimStart().startsWith('[')) continue;
    const sep = s.type === 'csv' ? s.separator : detectSeparator(v);
    out[s.name] = parseCsv(v.split(/\r?\n/, 1)[0] ?? '', sep).columns;
  }
  return out;
}

/** Stato del laboratorio: YAML, copybook, scenari di prova, esecuzione e salvataggio nel browser. */
export function useLab() {
  const [initial] = useState(load);
  const [yaml, setYaml] = useState(initial.yaml);
  const [copybooks, setCopybooks] = useState<Record<string, string>>(initial.copybooks);
  const [scenarios, setScenarios] = useState<Scenario[]>(initial.scenarios);
  const [activeId, setActiveId] = useState(initial.activeId);
  const [current, setCurrent] = useState<CurrentRule | null>(initial.current ?? null);
  // Modifiche non salvate: confronto con i valori (stessi oggetti) al momento dell'apertura o del salvataggio.
  const [baseline, setBaseline] = useState<{ yaml: string; scenarios: Scenario[]; copybooks: Record<string, string> } | null>(() =>
    initial.current && !initial.dirty ? { yaml: initial.yaml, scenarios: initial.scenarios, copybooks: initial.copybooks } : null,
  );
  const dirty = !baseline || baseline.yaml !== yaml || baseline.scenarios !== scenarios || baseline.copybooks !== copybooks;
  const [engine, setEngine] = useState<EngineMode>(initial.engine);
  const [apiUrl, setApiUrl] = useState(initial.apiUrl);
  const [result, setResult] = useState<RunResult | null>(null);
  const [runAll, setRunAll] = useState<ScenarioRun[] | null>(null);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);

  const active = scenarios.find((s) => s.id === activeId) ?? scenarios[0]!;
  const inputs = active.inputs;

  // Prima lettura senza colonne (servono le sorgenti), poi con le colonne dei CSV di prova.
  const firstParse = useMemo(() => parseSpec(yaml).spec, [yaml]);
  const sourcesOnly = useMemo(() => firstParse?.sources.filter((s): s is FileSource => s.kind === 'file') ?? [], [firstParse]);
  const columns = useMemo(() => csvColumns(sourcesOnly, inputs), [sourcesOnly, inputs]);
  const parsed = useMemo(() => parseSpec(yaml, { copybooks, columns }), [yaml, copybooks, columns]);
  const fileSources = useMemo(() => parsed.spec?.sources.filter((s): s is FileSource => s.kind === 'file') ?? sourcesOnly, [parsed.spec, sourcesOnly]);

  // ── dataset legati alle sorgenti: si tolgono con la sorgente, seguono le rinomine, tornano con lei ──
  const scenariosRef = useRef(scenarios);
  scenariosRef.current = scenarios;
  const removedBuffer = useRef<RemovedBuffer>(new Map());
  const synced = useRef<{ names: string[]; yaml: string } | null>(null);
  const [datasetNotice, setDatasetNotice] = useState<{ text: string; undoYaml?: string } | null>(null);

  useEffect(() => {
    if (!firstParse) return; // YAML non valido mentre si scrive: non si tocca niente
    const names = sourcesOnly.map((s) => s.name);
    const key = names.join('\u0000');
    const last = synced.current;
    if (!last) {
      // All'avvio: dati salvati per sorgenti che la regola non ha più (versioni precedenti dell'app) → via.
      const stored = [...new Set(scenariosRef.current.flatMap((sc) => Object.keys(sc.inputs)))];
      const r = syncDatasets(stored, names, scenariosRef.current, removedBuffer.current);
      if (r.changed) setScenarios(r.scenarios);
      synced.current = { names, yaml };
      return;
    }
    if (last.names.join('\u0000') === key) {
      synced.current = { names, yaml };
      return;
    }
    // Attesa breve: le modifiche intermedie mentre si scrive un nome non contano.
    const t = setTimeout(() => {
      const r = syncDatasets(last.names, names, scenariosRef.current, removedBuffer.current);
      synced.current = { names, yaml };
      if (r.changed) setScenarios(r.scenarios);
      const list = (n: string[]) => n.map((x) => `«${x}»`).join(', ');
      if (r.removed.length)
        setDatasetNotice({
          text: `${r.removed.length === 1 ? 'Sorgente' : 'Sorgenti'} ${list(r.removed)} ${r.removed.length === 1 ? 'eliminata' : 'eliminate'}: tolti anche i dati di prova`,
          undoYaml: last.yaml,
        });
      else if (r.restored.length) setDatasetNotice({ text: `Dati di prova di ${list(r.restored)} ripristinati` });
      else if (r.renamed.length && r.changed) setDatasetNotice({ text: `Dati di prova spostati da «${r.renamed[0]![0]}» a «${r.renamed[0]![1]}»` });
    }, 900);
    return () => clearTimeout(t);
  }, [firstParse, sourcesOnly, yaml]);

  useEffect(() => {
    if (!datasetNotice) return;
    const t = setTimeout(() => setDatasetNotice(null), datasetNotice.undoYaml ? 10000 : 4000);
    return () => clearTimeout(t);
  }, [datasetNotice]);

  /** «Annulla»: rimette il YAML di prima; i dati tornano con la sorgente. */
  const undoSourceRemoval = useCallback(() => {
    if (datasetNotice?.undoYaml !== undefined) setYaml(datasetNotice.undoYaml);
    setDatasetNotice(null);
  }, [datasetNotice]);

  /** Dopo un cambio completo (esempio, nuova regola) non c'è niente da allineare. */
  const resetSync = (text: string) => {
    synced.current = { names: parseSpec(text).spec?.sources.filter((s) => s.kind === 'file').map((s) => s.name) ?? [], yaml: text };
    removedBuffer.current.clear();
  };

  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    setStale(true);
    const t = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ yaml, copybooks, scenarios, activeId, engine, apiUrl, current, dirty } satisfies Saved));
      } catch {
        // spazio esaurito (dataset grandi): il lavoro resta in memoria; si può esportare
      }
    }, 400);
    return () => clearTimeout(t);
  }, [yaml, copybooks, scenarios, activeId, engine, apiUrl, current, dirty]);

  const updateScenario = useCallback((id: string, fn: (s: Scenario) => Scenario) => {
    setScenarios((prev) => prev.map((s) => (s.id === id ? fn(s) : s)));
  }, []);

  const setInput = useCallback(
    (name: string, content: InputData) => updateScenario(activeId, (s) => ({ ...s, inputs: { ...s.inputs, [name]: content } })),
    [activeId, updateScenario],
  );

  const execute = useCallback(
    async (sc: Scenario): Promise<RunResult> => {
      const payload = toPayload(fileSources, sc.inputs);
      if (engine === 'browser') {
        await new Promise((r) => setTimeout(r, 0));
        return runSpec(yaml, payload, { copybooks });
      }
      const base = apiUrl.trim().replace(/\/+$/, '');
      const res = await fetch(`${base}/api/v1/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spec: yaml, inputs: payload, copybooks }),
      });
      if (!res.ok && res.status !== 422) throw new Error(`il microservizio ha risposto ${res.status}: ${(await res.text()).slice(0, 200)}`);
      return (await res.json()) as RunResult;
    },
    [apiUrl, copybooks, engine, fileSources, yaml],
  );

  const run = useCallback(async () => {
    setRunning(true);
    setRunError(null);
    try {
      setResult(await execute(active));
      setStale(false);
    } catch (e) {
      setRunError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }, [active, execute]);

  /** Esegue la regola su tutti gli scenari e ne riassume l'esito. */
  const runAllScenarios = useCallback(async () => {
    setRunning(true);
    const out: ScenarioRun[] = [];
    for (const sc of scenarios) {
      try {
        const r = await execute(sc);
        out.push({
          id: sc.id,
          name: sc.name,
          status: r.status,
          rows: r.targets.reduce((a, t) => a + t.data.total, 0),
          rejected: r.targets.reduce((a, t) => a + t.rejected.length, 0),
          failedChecks: r.targets.reduce((a, t) => a + t.reconcile.filter((c) => !c.passed).length, 0),
          error: r.errors[0],
        });
        if (sc.id === active.id) setResult(r);
      } catch (e) {
        out.push({ id: sc.id, name: sc.name, status: 'ERROR', rows: 0, rejected: 0, failedChecks: 0, error: e instanceof Error ? e.message : String(e) });
      }
    }
    setRunAll(out);
    setStale(false);
    setRunning(false);
  }, [active.id, execute, scenarios]);

  // ── scenari ──
  const selectScenario = useCallback((id: string) => {
    setActiveId(id);
    setResult(null);
  }, []);
  const addScenario = useCallback(
    (copyFrom?: Scenario, name?: string) => {
      const sc: Scenario = { id: newId(), name: name ?? (copyFrom ? `${copyFrom.name} (copia)` : `Scenario ${scenarios.length + 1}`), inputs: copyFrom ? structuredClone(copyFrom.inputs) : {} };
      setScenarios((prev) => [...prev, sc]);
      setActiveId(sc.id);
      setResult(null);
      return sc;
    },
    [scenarios.length],
  );
  const renameScenario = useCallback((id: string, name: string) => updateScenario(id, (s) => ({ ...s, name })), [updateScenario]);
  const deleteScenario = useCallback(
    (id: string) => {
      setScenarios((prev) => {
        if (prev.length <= 1) return prev;
        const next = prev.filter((s) => s.id !== id);
        if (id === activeId) setActiveId(next[0]!.id);
        return next;
      });
      setResult(null);
    },
    [activeId],
  );
  const importScenarios = useCallback((list: Omit<Scenario, 'id'>[]) => {
    const added = list.map((s) => ({ ...s, id: newId() }));
    setScenarios((prev) => [...prev, ...added]);
    if (added[0]) setActiveId(added[0].id);
  }, []);

  // ── copybook ──
  const saveCopybook = useCallback((name: string, text: string, previous?: string) => {
    setCopybooks((prev) => {
      const next = { ...prev };
      if (previous && previous !== name) delete next[previous];
      next[name] = text;
      return next;
    });
  }, []);
  const deleteCopybook = useCallback((name: string) => {
    setCopybooks((prev) => {
      const next = { ...prev };
      delete next[name];
      return next;
    });
  }, []);

  const loadExample = useCallback(() => {
    const d = defaults();
    resetSync(d.yaml);
    setCurrent(null);
    setBaseline(null);
    setYaml(d.yaml);
    setCopybooks(d.copybooks);
    setScenarios(d.scenarios);
    setActiveId(d.activeId);
    setResult(null);
    setRunAll(null);
  }, []);

  const reset = useCallback(() => {
    const sc: Scenario = { id: newId(), name: 'Scenario 1', inputs: { origine: 'id\n1\n2\n' } };
    resetSync(EMPTY_SPEC);
    setCurrent(null);
    setBaseline(null);
    setYaml(EMPTY_SPEC);
    setScenarios([sc]);
    setActiveId(sc.id);
    setResult(null);
    setRunAll(null);
  }, []);

  // ── regole salvate ──

  /** Copybook della libreria citati dalla regola (quelli scritti nel YAML viaggiano già col YAML). */
  const usedCopybooks = useCallback((): Record<string, string> => {
    const spec = firstParse;
    if (!spec) return {};
    const refs = [...spec.sources.flatMap((s) => (s.kind === 'file' && s.copybook ? [s.copybook] : [])), ...spec.targets.flatMap((t) => (t.output?.copybook ? [t.output.copybook] : []))];
    const norm = (x: string) => x.toUpperCase().replace(/\.(CPY|COB|CBL|TXT)$/, '');
    const out: Record<string, string> = {};
    for (const ref of refs) {
      if (ref.includes('\n')) continue;
      const key = copybooks[ref] !== undefined ? ref : Object.keys(copybooks).find((k) => norm(k) === norm(ref));
      if (key) out[key] = copybooks[key]!;
    }
    return out;
  }, [firstParse, copybooks]);

  /**
   * Salva la regola con i suoi scenari e dataset. Se nel frattempo qualcuno l'ha salvata (o esiste già con
   * quel nome) lancia ConflictError: si richiama con force per sovrascrivere.
   */
  const saveRule = useCallback(
    async (store: RuleStore, id: string, name: string, force = false) => {
      const rule: RuleInput = {
        id,
        name,
        key: firstParse?.key,
        specVersion: firstParse?.version,
        yaml,
        copybooks: usedCopybooks(),
        scenarios: scenarios.map(({ id: sid, name: sname, inputs }) => ({ id: sid, name: sname, inputs })),
      };
      const base = current && current.where === store.where && current.id === id ? current.revision : 0;
      const saved = await store.put(rule, base, force);
      setCurrent({ id, name, where: store.where, revision: saved.revision });
      setBaseline({ yaml, scenarios, copybooks });
      return saved;
    },
    [copybooks, current, firstParse, scenarios, usedCopybooks, yaml],
  );

  /** Apre una regola salvata (o letta da file: senza store resta «non salvata»). */
  const openRuleDoc = useCallback(
    (doc: RuleDoc | RuleInput, where?: Where) => {
      const merged = { ...copybooks, ...doc.copybooks };
      const sc: Scenario[] = doc.scenarios.length ? doc.scenarios.map((x) => ({ id: x.id || newId(), name: x.name, inputs: x.inputs })) : [{ id: newId(), name: 'Scenario 1', inputs: {} }];
      resetSync(doc.yaml);
      setYaml(doc.yaml);
      setCopybooks(merged);
      setScenarios(sc);
      setActiveId(sc[0]!.id);
      setResult(null);
      setRunAll(null);
      if (where && 'revision' in doc) {
        setCurrent({ id: doc.id, name: doc.name, where, revision: doc.revision });
        setBaseline({ yaml: doc.yaml, scenarios: sc, copybooks: merged });
      } else {
        setCurrent(null);
        setBaseline(null);
      }
    },
    [copybooks],
  );

  const openRule = useCallback(async (store: RuleStore, id: string) => openRuleDoc(await store.get(id), store.where), [openRuleDoc]);

  /** Dopo aver eliminato la regola aperta: il lavoro resta, ma non è più salvato da nessuna parte. */
  const forgetCurrent = useCallback(() => {
    setCurrent(null);
    setBaseline(null);
  }, []);

  return {
    yaml,
    setYaml,
    parsed,
    fileSources,
    csvColumns: columns,
    copybooks,
    saveCopybook,
    deleteCopybook,
    scenarios,
    active,
    inputs,
    setInput,
    selectScenario,
    addScenario,
    renameScenario,
    deleteScenario,
    importScenarios,
    engine,
    setEngine,
    apiUrl,
    setApiUrl,
    result,
    runAll,
    setRunAll,
    running,
    runError,
    stale,
    run,
    runAllScenarios,
    loadExample,
    reset,
    datasetNotice,
    undoSourceRemoval,
    current,
    dirty,
    saveRule,
    openRule,
    openRuleDoc,
    forgetCurrent,
    usedCopybooks,
    dismissDatasetNotice: () => setDatasetNotice(null),
  };
}

export type Lab = ReturnType<typeof useLab>;
