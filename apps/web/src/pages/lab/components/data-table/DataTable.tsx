import type { Value } from '@mapping-lab/spec-model';
import type { SnapshotRow } from '@mapping-lab/rule-engine';
import styles from './DataTable.module.css';

export interface DataTableProps {
  columns: string[];
  rows: SnapshotRow[];
  total?: number;
  selectedId?: string | null;
  onSelect?(id: string): void;
  /** Righe da evidenziare (es. quelle tenute da una reduce). */
  highlight?: Set<string>;
  /** Righe da attenuare (es. scartate). */
  muted?: Set<string>;
  emptyText?: string;
  maxRows?: number;
}

export function formatValue(v: Value | undefined) {
  if (v === null || v === undefined) return <span className={styles.null}>null</span>;
  if (typeof v === 'boolean') return <span className={styles.bool}>{String(v)}</span>;
  if (typeof v === 'number') return <span className={styles.num}>{String(v)}</span>;
  if (v === '') return <span className={styles.null}>""</span>;
  return v;
}

/** Tabella dei dati con colonna identificativo; un clic sulla riga apre l'evidenza. */
export function DataTable({ columns, rows, total, selectedId, onSelect, highlight, muted, emptyText = 'Nessuna riga', maxRows = 500 }: DataTableProps) {
  if (!rows.length) return <p className={styles.empty}>{emptyText}</p>;
  const shown = rows.slice(0, maxRows);
  const count = total ?? rows.length;
  return (
    <div className={styles.wrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th className={styles.idCol}>#</th>
            {columns.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr
              key={r.id}
              className={[
                onSelect ? styles.clickable : '',
                selectedId === r.id ? styles.selected : '',
                highlight?.has(r.id) ? styles.highlight : '',
                muted?.has(r.id) ? styles.muted : '',
              ].join(' ')}
              onClick={onSelect ? () => onSelect(r.id) : undefined}
              tabIndex={onSelect ? 0 : undefined}
              onKeyDown={onSelect ? (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onSelect(r.id)) : undefined}
            >
              <td className={styles.idCol}>{r.id}</td>
              {columns.map((c) => (
                <td key={c}>{formatValue(r.values[c])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {count > shown.length && <p className={styles.more}>Mostrate {shown.length} righe su {count}.</p>}
    </div>
  );
}
