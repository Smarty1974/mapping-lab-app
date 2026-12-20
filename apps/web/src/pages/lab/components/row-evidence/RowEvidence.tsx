import type { FieldTrace, RejectedRow, RowTrace } from '@mapping-lab/rule-engine';
import type { Value } from '@mapping-lab/spec-model';
import { formatValue } from '../data-table/DataTable';
import { PHASE_LABEL } from '../results/phases';
import styles from './RowEvidence.module.css';

export interface RowEvidenceProps {
  trace: RowTrace | undefined;
  /** Valori finali della riga (per i campi senza calcolo tracciato). */
  values?: Record<string, Value>;
  /** Campi presenti nella riga finale: gli altri sono calcoli intermedi. */
  finalColumns: string[];
  rejected?: RejectedRow;
  onClose(): void;
}

/** Evidenza di una riga: provenienza, calcolo di ogni campo e trasformazioni lungo la pipeline. */
export function RowEvidence({ trace, values, finalColumns, rejected, onClose }: RowEvidenceProps) {
  if (!trace) return null;
  // Una riga scartata si mostra com'era al momento dello scarto.
  const columns = rejected ? Object.keys(rejected.values) : finalColumns;
  const final: [string, FieldTrace][] = columns.map((c) => {
    const f = trace.fields[c];
    if (f && !f.dropped) return [c, f];
    const v = values?.[c] ?? null;
    return [c, { expr: '—', value: v, inputs: [], note: f?.dropped ? `il valore calcolato (${String(f.value)}) è stato eliminato da ${f.dropped}; qui il campo arriva da un altro passo e per questa riga vale null` : 'campo non valorizzato per questa riga' }];
  });
  const intermediate = Object.entries(trace.fields).filter(([n, f]) => !columns.includes(n) || (f.dropped && !rejected));
  return (
    <aside className={styles.panel} aria-label={`Evidenza riga ${trace.id}`}>
      <header className={styles.header}>
        <div>
          <h3>Riga {trace.id}</h3>
          <p className={styles.origin}>
            {trace.origin.length ? trace.origin.map((o) => `${o.dataset} riga ${o.row}`).join(' + ') : 'origine non tracciata'}
          </p>
        </div>
        <button type="button" className={styles.close} onClick={onClose} aria-label="Chiudi evidenza">
          ✕
        </button>
      </header>

      {rejected && (
        <div className={styles.rejected}>
          <strong>Scartata</strong>
          <ul>
            {rejected.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      )}

      <section>
        <h4>Calcolo dei campi</h4>
        <FieldList fields={final} />
        {intermediate.length > 0 && (
          <details className={styles.intermediate}>
            <summary>Campi intermedi non più presenti nel target ({intermediate.length})</summary>
            <FieldList fields={intermediate} />
          </details>
        )}
      </section>

      <section>
        <h4>Percorso nella pipeline</h4>
        <ol className={styles.history}>
          {trace.history.map((h, i) => (
            <li key={i}>
              <span className={styles.phase} data-phase={h.phase}>
                {PHASE_LABEL[h.phase]}
              </span>
              <span>{h.text}</span>
            </li>
          ))}
        </ol>
      </section>
    </aside>
  );
}

function FieldList({ fields }: { fields: [string, RowTrace['fields'][string]][] }) {
  return (
    <dl className={styles.fields}>
      {fields.map(([name, f]) => (
        <div key={name} className={styles.field}>
          <dt>
            <span className={styles.fname}>{name}</span>
            <span className={styles.value}>= {formatValue(f.value)}</span>
          </dt>
          <dd>
            <code className={styles.expr}>{f.expr}</code>
            {f.inputs.length > 0 && (
              <ul className={styles.inputs}>
                {f.inputs.map((i) => (
                  <li key={i.ref}>
                    <span className={styles.ref}>{i.ref}</span> → {formatValue(i.value)}
                  </li>
                ))}
              </ul>
            )}
            {f.dropped && <p className={styles.dropped}>eliminato da {f.dropped}</p>}
            {f.note && <p className={styles.note}>{f.note}</p>}
          </dd>
        </div>
      ))}
    </dl>
  );
}
