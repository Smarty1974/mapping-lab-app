/**
 * Archivio delle regole salvate sul server: un file JSON per regola in DATA_DIR/rules, con le versioni
 * precedenti in DATA_DIR/rules/.history (le ultime 10 per regola).
 *
 * Una regola salvata contiene YAML, copybook usati, scenari e dataset di prova. Le scritture sono atomiche
 * (file temporaneo + rename) e protette dal numero di revisione: si sovrascrive solo la revisione letta.
 */
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface SavedRule {
  id: string;
  name: string;
  /** key e version del YAML, per l'elenco. */
  key?: string;
  specVersion?: string;
  yaml: string;
  copybooks: Record<string, string>;
  scenarios: { id: string; name: string; inputs: Record<string, unknown> }[];
  description?: string;
  revision: number;
  savedAt: string;
}

export type RuleSummary = Omit<SavedRule, 'yaml' | 'copybooks' | 'scenarios'> & { scenarios: number; size: number };

export class RuleStoreError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly current?: RuleSummary,
  ) {
    super(message);
  }
}

const ID = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const HISTORY = 10;

export function ruleId(raw: string): string {
  if (!ID.test(raw) || raw.includes('..')) throw new RuleStoreError(400, `id di regola non valido: "${raw}" (minuscole, cifre, . _ -; max 80)`);
  return raw;
}

export class RuleStore {
  private readonly dir: string;
  private readonly history: string;
  constructor(dataDir: string) {
    this.dir = join(dataDir, 'rules');
    this.history = join(this.dir, '.history');
  }

  private file(id: string) {
    return join(this.dir, `${ruleId(id)}.json`);
  }

  async list(): Promise<RuleSummary[]> {
    await mkdir(this.dir, { recursive: true });
    const out: RuleSummary[] = [];
    for (const f of await readdir(this.dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const text = await readFile(join(this.dir, f), 'utf8');
        out.push(summary(JSON.parse(text) as SavedRule, text.length));
      } catch {
        // file illeggibile: si salta, non blocca l'elenco
      }
    }
    return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  }

  async get(id: string): Promise<SavedRule> {
    try {
      return JSON.parse(await readFile(this.file(id), 'utf8')) as SavedRule;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new RuleStoreError(404, `regola "${id}" non trovata`);
      throw e;
    }
  }

  /**
   * Salva. baseRevision = la revisione su cui si è lavorato (0 = regola nuova): se sul server ce n'è una
   * diversa, 409 e niente scrittura, salvo force.
   */
  async put(id: string, body: Partial<SavedRule>, baseRevision: number | undefined, force: boolean): Promise<RuleSummary> {
    const file = this.file(id);
    if (typeof body.yaml !== 'string') throw new RuleStoreError(400, 'campo "yaml" mancante');
    if (!Array.isArray(body.scenarios)) throw new RuleStoreError(400, 'campo "scenarios" mancante');
    await mkdir(this.history, { recursive: true });
    let current: SavedRule | null = null;
    try {
      current = JSON.parse(await readFile(file, 'utf8')) as SavedRule;
    } catch {
      current = null;
    }
    const currentRev = current?.revision ?? 0;
    if (!force && baseRevision !== undefined && baseRevision !== currentRev) {
      throw new RuleStoreError(
        409,
        current ? `la regola "${id}" è stata salvata da un'altra parte (revisione ${currentRev}, tu partivi dalla ${baseRevision})` : `la regola "${id}" non esiste più sul server`,
        current ? summary(current, 0) : undefined,
      );
    }
    const rule: SavedRule = {
      id,
      name: (body.name ?? id).slice(0, 120),
      key: body.key,
      specVersion: body.specVersion,
      description: body.description,
      yaml: body.yaml,
      copybooks: body.copybooks && typeof body.copybooks === 'object' ? body.copybooks : {},
      scenarios: body.scenarios,
      revision: currentRev + 1,
      savedAt: new Date().toISOString(),
    };
    const text = JSON.stringify(rule);
    if (current) {
      await writeFile(join(this.history, `${id}.${currentRev}.json`), JSON.stringify(current));
      await this.pruneHistory(id);
    }
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, text);
    await rename(tmp, file);
    return summary(rule, text.length);
  }

  async delete(id: string): Promise<void> {
    const file = this.file(id);
    try {
      await stat(file);
    } catch {
      throw new RuleStoreError(404, `regola "${id}" non trovata`);
    }
    // Resta una copia nella storia, per recuperare un'eliminazione sbagliata.
    await mkdir(this.history, { recursive: true });
    await rename(file, join(this.history, `${id}.eliminata-${Date.now()}.json`));
  }

  private async pruneHistory(id: string) {
    const mine = (await readdir(this.history))
      .filter((f) => f.startsWith(`${id}.`) && /^\d+\.json$/.test(f.slice(id.length + 1)))
      .sort((a, b) => Number(b.slice(id.length + 1, -5)) - Number(a.slice(id.length + 1, -5)));
    for (const f of mine.slice(HISTORY)) await rm(join(this.history, f), { force: true });
  }
}

function summary(r: SavedRule, size: number): RuleSummary {
  return {
    id: r.id,
    name: r.name,
    key: r.key,
    specVersion: r.specVersion,
    description: r.description,
    revision: r.revision,
    savedAt: r.savedAt,
    scenarios: Array.isArray(r.scenarios) ? r.scenarios.length : 0,
    size,
  };
}
