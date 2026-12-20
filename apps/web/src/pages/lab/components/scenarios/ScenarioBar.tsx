import { useRef, useState } from 'react';
import type { InputData } from '@mapping-lab/spec-model';
import type { Scenario, ScenarioRun } from '../../hooks/useLab';
import styles from './ScenarioBar.module.css';

export interface ScenarioBarProps {
  scenarios: Scenario[];
  active: Scenario;
  runAll: ScenarioRun[] | null;
  running: boolean;
  canRun: boolean;
  onSelect(id: string): void;
  onAdd(copyFrom?: Scenario): void;
  onRename(id: string, name: string): void;
  onDelete(id: string): void;
  onImport(list: Omit<Scenario, 'id'>[]): void;
  onRunAll(): void;
  onCloseRunAll(): void;
}

const STATUS: Record<string, string> = { ACCEPTED: 'accettato', REJECTED: 'rifiutato', INVALID: 'regola non valida', ERROR: 'errore' };

/** Insiemi di dati di prova con nome: si creano, duplicano, esportano ed eseguono tutti insieme. */
export function ScenarioBar(p: ScenarioBarProps) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const exportAll = () => {
    const data = { scenarios: p.scenarios.map(({ name, inputs }) => ({ name, inputs })) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    Object.assign(document.createElement('a'), { href: url, download: 'scenari-di-prova.json' }).click();
    URL.revokeObjectURL(url);
  };

  const importFile = async (f: File) => {
    setError(null);
    try {
      const data = JSON.parse(await f.text()) as { scenarios?: unknown };
      const list = Array.isArray(data.scenarios) ? data.scenarios : Array.isArray(data) ? (data as unknown[]) : [];
      const ok = list.filter((x): x is { name: string; inputs: Record<string, InputData> } => !!x && typeof (x as { name?: unknown }).name === 'string' && typeof (x as { inputs?: unknown }).inputs === 'object');
      if (!ok.length) throw new Error('nessuno scenario nel file (atteso { "scenarios": [{ "name", "inputs" }] })');
      p.onImport(ok);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const commitName = () => {
    if (name.trim()) p.onRename(p.active.id, name.trim());
    setEditing(false);
  };

  return (
    <div className={styles.wrap}>
      <div className={styles.bar}>
        <span className={styles.label}>Scenario</span>
        {editing ? (
          <input
            className={styles.name}
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => (e.key === 'Enter' ? commitName() : e.key === 'Escape' && setEditing(false))}
            aria-label="Nome dello scenario"
          />
        ) : (
          <select className={styles.select} value={p.active.id} onChange={(e) => p.onSelect(e.target.value)} aria-label="Scenario di prova">
            {p.scenarios.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        )}
        <button type="button" className={styles.btn} onClick={() => p.onAdd()} title="Nuovo scenario vuoto">
          + Nuovo
        </button>
        <button type="button" className={styles.btn} onClick={() => p.onAdd(p.active)} title="Copia dei dati di questo scenario">
          Duplica
        </button>
        <button type="button" className={styles.btn} onClick={() => (setName(p.active.name), setEditing(true))}>
          Rinomina
        </button>
        <button type="button" className={styles.btn} disabled={p.scenarios.length <= 1} onClick={() => confirm(`Eliminare lo scenario "${p.active.name}"?`) && p.onDelete(p.active.id)}>
          Elimina
        </button>
        <span className={styles.spacer} />
        <button type="button" className={styles.btn} onClick={() => fileRef.current?.click()}>
          Importa…
        </button>
        <button type="button" className={styles.btn} onClick={exportAll}>
          Esporta
        </button>
        <button type="button" className={styles.primary} disabled={!p.canRun || p.running} onClick={p.onRunAll} title="Esegue la regola su ogni scenario">
          Esegui tutti ({p.scenarios.length})
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void importFile(f);
            e.target.value = '';
          }}
        />
      </div>
      {error && <p className={styles.error}>{error}</p>}
      {p.runAll && (
        <div className={styles.summary}>
          <table>
            <thead>
              <tr>
                <th>scenario</th>
                <th>esito</th>
                <th>righe</th>
                <th>scarti</th>
                <th>quadrature KO</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {p.runAll.map((r) => (
                <tr key={r.id} data-active={r.id === p.active.id || undefined}>
                  <td>
                    <button type="button" className={styles.link} onClick={() => p.onSelect(r.id)}>
                      {r.name}
                    </button>
                  </td>
                  <td>
                    <span className={styles.status} data-status={r.status}>
                      {STATUS[r.status] ?? r.status}
                    </span>
                  </td>
                  <td>{r.rows}</td>
                  <td>{r.rejected}</td>
                  <td>{r.failedChecks}</td>
                  <td className={styles.err} title={r.error}>
                    {r.error}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button type="button" className={styles.close} onClick={p.onCloseRunAll} aria-label="Chiudi il riepilogo">
            ×
          </button>
        </div>
      )}
    </div>
  );
}
