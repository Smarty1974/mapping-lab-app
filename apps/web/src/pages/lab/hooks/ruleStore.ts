import type { InputData } from '@mapping-lab/spec-model';

/**
 * Regole salvate: YAML, copybook usati, scenari e dataset di prova.
 * Due archivi con la stessa interfaccia:
 *  - nel browser (IndexedDB): sempre disponibile, privato di questo browser;
 *  - sul server (API /api/v1/rules): condiviso, se il microservizio ha l'archivio attivo (DATA_DIR).
 */

export type Where = 'browser' | 'server';

export interface RuleDoc {
  id: string;
  name: string;
  key?: string;
  specVersion?: string;
  description?: string;
  yaml: string;
  copybooks: Record<string, string>;
  scenarios: { id: string; name: string; inputs: Record<string, InputData> }[];
  revision: number;
  savedAt: string;
}

export interface RuleSummary {
  id: string;
  name: string;
  key?: string;
  specVersion?: string;
  description?: string;
  revision: number;
  savedAt: string;
  scenarios: number;
  size: number;
}

export type RuleInput = Omit<RuleDoc, 'revision' | 'savedAt'>;

/** Salvataggio rifiutato perché nel frattempo qualcun altro ha salvato la stessa regola. */
export class ConflictError extends Error {
  constructor(
    message: string,
    readonly current?: RuleSummary,
  ) {
    super(message);
  }
}

export interface RuleStore {
  readonly where: Where;
  list(): Promise<RuleSummary[]>;
  get(id: string): Promise<RuleDoc>;
  /** baseRevision: revisione da cui si parte (0 = nuova). force: sovrascrive comunque. */
  put(rule: RuleInput, baseRevision: number, force?: boolean): Promise<RuleSummary>;
  remove(id: string): Promise<void>;
}

/** Id per file e URL: minuscole, cifre, . _ - */
export function slugify(name: string): string {
  return (
    name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^[-._]+|[-._]+$/g, '')
      .slice(0, 80) || 'regola'
  );
}

const summaryOf = (r: RuleDoc): RuleSummary => ({
  id: r.id,
  name: r.name,
  key: r.key,
  specVersion: r.specVersion,
  description: r.description,
  revision: r.revision,
  savedAt: r.savedAt,
  scenarios: r.scenarios.length,
  size: JSON.stringify(r).length,
});

// ── nel browser (IndexedDB) ─────────────────────────────────────────────────────────

const DB = 'mapping-lab';
const STORE = 'rules';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('questo browser non ha IndexedDB: usa l’archivio sul server o esporta su file'));
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB non disponibile'));
  });
}

async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = run(t.objectStore(STORE));
      t.oncomplete = () => resolve(req.result);
      t.onerror = () => reject(t.error ?? req.error);
      t.onabort = () => reject(t.error ?? new Error('salvataggio annullato (spazio esaurito?)'));
    });
  } finally {
    db.close();
  }
}

export const browserStore: RuleStore = {
  where: 'browser',
  async list() {
    const all = await tx<RuleDoc[]>('readonly', (s) => s.getAll() as IDBRequest<RuleDoc[]>);
    return all.map(summaryOf).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  },
  async get(id) {
    const r = await tx<RuleDoc | undefined>('readonly', (s) => s.get(id) as IDBRequest<RuleDoc | undefined>);
    if (!r) throw new Error(`regola "${id}" non trovata nel browser`);
    return r;
  },
  async put(rule, baseRevision, force = false) {
    const current = await tx<RuleDoc | undefined>('readonly', (s) => s.get(rule.id) as IDBRequest<RuleDoc | undefined>);
    const rev = current?.revision ?? 0;
    if (!force && rev !== baseRevision)
      throw new ConflictError(current ? `"${rule.id}" è stata salvata da un'altra scheda (revisione ${rev})` : `"${rule.id}" non c'è più`, current && summaryOf(current));
    const doc: RuleDoc = { ...rule, revision: rev + 1, savedAt: new Date().toISOString() };
    await tx('readwrite', (s) => s.put(doc));
    return summaryOf(doc);
  },
  async remove(id) {
    await tx('readwrite', (s) => s.delete(id));
  },
};

// ── sul server ─────────────────────────────────────────────────────────────────────

async function failure(r: Response): Promise<Error> {
  let body: { error?: string; current?: RuleSummary } = {};
  try {
    body = (await r.json()) as typeof body;
  } catch {
    // risposta non JSON (es. proxy)
  }
  const msg = body.error ?? `il server ha risposto ${r.status}`;
  return r.status === 409 ? new ConflictError(msg, body.current) : new Error(msg);
}

export function serverStore(apiUrl: string): RuleStore {
  const base = `${apiUrl.trim().replace(/\/+$/, '')}/api/v1/rules`;
  return {
    where: 'server',
    async list() {
      const r = await fetch(base);
      if (!r.ok) throw await failure(r);
      return (await r.json()) as RuleSummary[];
    },
    async get(id) {
      const r = await fetch(`${base}/${encodeURIComponent(id)}`);
      if (!r.ok) throw await failure(r);
      return (await r.json()) as RuleDoc;
    },
    async put(rule, baseRevision, force = false) {
      const r = await fetch(`${base}/${encodeURIComponent(rule.id)}?baseRevision=${baseRevision}${force ? '&force=true' : ''}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rule),
      });
      if (!r.ok) throw await failure(r);
      return (await r.json()) as RuleSummary;
    },
    async remove(id) {
      const r = await fetch(`${base}/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!r.ok && r.status !== 404) throw await failure(r);
    },
  };
}

/** Il microservizio ha l'archivio delle regole attivo? */
export async function serverHasRules(apiUrl: string): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 3000);
    const r = await fetch(`${apiUrl.trim().replace(/\/+$/, '')}/api/v1/info`, { signal: ctrl.signal });
    clearTimeout(t);
    if (!r.ok) return false;
    return ((await r.json()) as { rules?: boolean }).rules === true;
  } catch {
    return false;
  }
}

// ── file ───────────────────────────────────────────────────────────────────────────

export const FILE_FORMAT = 'mapping-lab-rule';

export function ruleToFile(rule: RuleInput | RuleDoc): string {
  return JSON.stringify({ format: FILE_FORMAT, formatVersion: 1, exportedAt: new Date().toISOString(), rule }, null, 2);
}

export function ruleFromFile(text: string): RuleInput {
  const j = JSON.parse(text) as { format?: string; rule?: RuleInput };
  if (j.format !== FILE_FORMAT || !j.rule || typeof j.rule.yaml !== 'string' || !Array.isArray(j.rule.scenarios))
    throw new Error('non è un file di regola Mapping Lab (atteso un .mapping-lab.json esportato dal laboratorio)');
  return { ...j.rule, copybooks: j.rule.copybooks ?? {} };
}
