import { useEffect, useMemo, useRef, useState } from 'react';
import { decodeDataset, describeField, encodeDataset, fromBase64, randomRows, toBase64, type HostOptions, type Layout, type Value } from '@mapping-lab/cobol';
import { RecordInspector } from './RecordInspector';
import styles from './HostData.module.css';

export interface HostDataEditorProps {
  /** Byte del dataset in base64. */
  base64: string;
  layout: Layout;
  options: HostOptions;
  sourceName: string;
  onChange(base64: string): void;
}

type View = 'righe' | 'record';

/** Righe in modifica: valori come testo, come li scrive l'utente. */
type Draft = Record<string, string>[];

const toDraft = (rows: Record<string, Value>[]): Draft => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v === null ? '' : String(v)])));

export function downloadBytes(bytes: Uint8Array, name: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  URL.revokeObjectURL(url);
}

/**
 * Dati di prova per un sorgente host: si modificano le righe in chiaro e il laboratorio le codifica
 * nel tracciato (EBCDIC, COMP, COMP-3, COMP-2…). Un dataset vero si carica così com'è.
 */
export function HostDataEditor({ base64, layout, options, sourceName, onChange }: HostDataEditorProps) {
  const bytes = useMemo(() => {
    try {
      return fromBase64(base64);
    } catch {
      return new Uint8Array();
    }
  }, [base64]);
  const decoded = useMemo(() => decodeDataset(bytes, layout, options), [bytes, layout, options]);
  const fields = useMemo(() => layout.fields.filter((f) => !f.filler && !f.redefines), [layout]);
  const [view, setView] = useState<View>('righe');
  const [draft, setDraft] = useState<Draft>(() => toDraft(decoded.rows));
  const [errors, setErrors] = useState<{ row: number; messages: string[] }[]>([]);
  const [count, setCount] = useState(10);
  const fileRef = useRef<HTMLInputElement>(null);

  // Il dataset cambia da fuori (scenario diverso, file caricato) o cambia come leggerlo (encoding, record,
  // copybook): si riparte dai valori decodificati.
  const lastWritten = useRef(base64);
  const readKey = `${JSON.stringify(options)}|${layout.name}|${layout.recordLength}|${layout.fields.length}`;
  const lastKey = useRef(readKey);
  useEffect(() => {
    if (base64 !== lastWritten.current || readKey !== lastKey.current) {
      setDraft(toDraft(decoded.rows));
      setErrors([]);
      lastWritten.current = base64;
      lastKey.current = readKey;
    }
  }, [base64, readKey, decoded.rows]);

  /** Codifica le righe; se qualcuna non è rappresentabile nel tracciato, non scrive e segnala. */
  const commit = (rows: Draft) => {
    setDraft(rows);
    const values = rows.map((r) => Object.fromEntries(fields.map((f) => [f.column, r[f.column]?.trim() === '' || r[f.column] === undefined ? null : r[f.column]!])));
    const enc = encodeDataset(values, layout, options);
    setErrors(enc.errors);
    if (enc.errors.length) return;
    const b64 = toBase64(enc.bytes);
    lastWritten.current = b64;
    onChange(b64);
  };

  const setCell = (row: number, col: string, value: string) => setDraft((d) => d.map((r, i) => (i === row ? { ...r, [col]: value } : r)));
  const errorByRow = new Map(errors.map((e) => [e.row, e.messages]));

  const upload = async (file: File) => {
    const b = new Uint8Array(await file.arrayBuffer());
    onChange(toBase64(b));
  };

  return (
    <div className={styles.editor}>
      <div className={styles.bar}>
        <div className={styles.seg} role="tablist">
          {(['righe', 'record'] as View[]).map((v) => (
            <button key={v} type="button" role="tab" aria-selected={view === v} className={view === v ? styles.segActive : styles.segBtn} onClick={() => setView(v)}>
              {v === 'righe' ? 'Righe' : 'Byte per record'}
            </button>
          ))}
        </div>
        <span className={styles.info}>
          {layout.name} · {layout.recordLength} byte · {options.encoding ?? 'cp037'} · {options.record === 'variable' ? 'VB (RDW)' : options.record === 'lines' ? 'righe di testo' : 'FB'} · {decoded.records} record
        </span>
        <span className={styles.spacer} />
        <label className={styles.gen}>
          <input type="number" min={1} max={10000} value={count} onChange={(e) => setCount(Math.max(1, Math.min(10000, Number(e.target.value) || 1)))} aria-label="Numero di righe da generare" />
          <button type="button" className={styles.btn} onClick={() => commit(toDraft(randomRows(layout, count, Date.now() % 100000)))} title="Sostituisce i dati con righe casuali valide per il tracciato">
            Genera casuali
          </button>
        </label>
        <button type="button" className={styles.btn} onClick={() => fileRef.current?.click()} title="Dataset scaricato dal mainframe in binario (EBCDIC), oppure file di testo con una riga per record (encoding latin1/cp1252/utf-8 e record: lines nella sorgente)">
          Carica file…
        </button>
        <button type="button" className={styles.btn} disabled={!bytes.length} onClick={() => downloadBytes(bytes, `${sourceName}.${options.record === 'lines' ? 'txt' : 'dat'}`)}>
          Scarica {options.record === 'lines' ? '.txt' : '.dat'}
        </button>
        <input
          ref={fileRef}
          type="file"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void upload(f);
            e.target.value = '';
          }}
        />
      </div>
      {(decoded.warnings.length > 0 || decoded.errors.length > 0) && (
        <div className={styles.notes}>
          {decoded.warnings.slice(0, 3).map((w) => (
            <p key={w} className={styles.warn}>{w}</p>
          ))}
          {decoded.errors.slice(0, 3).map((e, i) => (
            <p key={i} className={styles.error}>record {e.row + 1}, {e.column}: {e.message}</p>
          ))}
        </div>
      )}
      {errors.length > 0 && (
        <p className={styles.error} role="alert">
          Riga {errors[0]!.row + 1}: {errors[0]!.messages[0]}
          {errors.length > 1 ? ` (e altre ${errors.length - 1})` : ''} — il dataset non è stato aggiornato finché non correggi.
        </p>
      )}
      {view === 'record' ? (
        <RecordInspector bytes={bytes} layout={layout} options={options} />
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th className={styles.numCol}>#</th>
                {fields.map((f) => (
                  <th key={f.column} title={`${f.name} — ${describeField(f)}, offset ${f.offset + 1}`}>
                    {f.column}
                    <span className={styles.colType}>{describeField(f).replace(/ \(.*/, '')}</span>
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {draft.map((r, i) => {
                const errs = errorByRow.get(i);
                return (
                  <tr key={i} className={errs ? styles.rowError : undefined} title={errs?.join('\n')}>
                    <td className={styles.numCol}>{i + 1}</td>
                    {fields.map((f) => (
                      <td key={f.column} className={styles.cell}>
                        <input
                          value={r[f.column] ?? ''}
                          onChange={(e) => setCell(i, f.column, e.target.value)}
                          onBlur={() => commit(draft)}
                          onKeyDown={(e) => e.key === 'Enter' && commit(draft)}
                          inputMode={f.pic?.kind === 'numeric' || f.usage.startsWith('float') ? 'decimal' : 'text'}
                          aria-label={`${f.column}, riga ${i + 1}`}
                          size={Math.max(4, Math.min(24, f.pic?.length ?? 12))}
                        />
                      </td>
                    ))}
                    <td>
                      <button type="button" className={styles.icon} onClick={() => commit(draft.filter((_, j) => j !== i))} aria-label={`Elimina la riga ${i + 1}`}>
                        ×
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <button type="button" className={styles.addRow} onClick={() => commit([...draft, Object.fromEntries(fields.map((f) => [f.column, f.pic?.kind === 'numeric' || f.usage.startsWith('float') ? '0' : '']))])}>
            + riga
          </button>
        </div>
      )}
    </div>
  );
}
