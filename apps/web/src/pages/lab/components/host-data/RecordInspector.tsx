import { useMemo, useState } from 'react';
import { inspectRecord, splitRecords, type HostOptions, type Layout } from '@mapping-lab/cobol';
import { describeField } from '@mapping-lab/cobol';
import styles from './HostData.module.css';

export interface RecordInspectorProps {
  bytes: Uint8Array;
  layout: Layout;
  options: HostOptions;
}

const USAGE: Record<string, string> = { display: 'DISPLAY', binary: 'COMP', packed: 'COMP-3', float4: 'COMP-1', float8: 'COMP-2' };

/** Vista byte per byte di un record: per ogni campo offset, lunghezza, esadecimale e valore decodificato. */
export function RecordInspector({ bytes, layout, options }: RecordInspectorProps) {
  const { records, warnings } = useMemo(() => splitRecords(bytes, layout, options), [bytes, layout, options]);
  const [index, setIndex] = useState(0);
  const i = Math.min(index, Math.max(0, records.length - 1));
  const rec = records[i];
  const fields = useMemo(() => (rec ? inspectRecord(rec, layout, options) : []), [rec, layout, options]);

  if (!records.length) return <p className={styles.empty}>Nessun record nel dataset.</p>;
  return (
    <div className={styles.inspector}>
      <div className={styles.inspectorBar}>
        <button type="button" className={styles.btn} disabled={i === 0} onClick={() => setIndex(i - 1)} aria-label="Record precedente">
          ‹
        </button>
        <span>
          record <strong>{i + 1}</strong> di {records.length} · {rec?.length} byte (tracciato {layout.recordLength})
        </span>
        <button type="button" className={styles.btn} disabled={i >= records.length - 1} onClick={() => setIndex(i + 1)} aria-label="Record successivo">
          ›
        </button>
        {warnings.length > 0 && <span className={styles.warn}>{warnings[0]}</span>}
      </div>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>campo</th>
              <th>tipo</th>
              <th className={styles.numCol}>offset</th>
              <th className={styles.numCol}>byte</th>
              <th>esadecimale</th>
              <th>valore</th>
            </tr>
          </thead>
          <tbody>
            {fields.map(({ field: f, hex, value, error }) => (
              <tr key={`${f.offset}-${f.name}-${f.indices.join('.')}`} data-filler={f.filler || undefined} data-redefines={f.redefines || undefined}>
                <td title={f.path.concat(f.name).join(' › ')}>
                  <span style={{ paddingLeft: `${f.path.length * 8}px` }}>{f.filler ? 'FILLER' : f.column}</span>
                </td>
                <td title={describeField(f)}>
                  {f.pic?.text ?? ''} <span className={styles.usage}>{USAGE[f.usage]}</span>
                </td>
                <td className={styles.numCol}>{f.offset + 1}</td>
                <td className={styles.numCol}>{f.size}</td>
                <td className={styles.hex}>{hex}</td>
                <td className={error ? styles.cellError : undefined} title={error}>
                  {error ? `⚠ ${error}` : value === null ? <span className={styles.null}>null</span> : String(value)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
