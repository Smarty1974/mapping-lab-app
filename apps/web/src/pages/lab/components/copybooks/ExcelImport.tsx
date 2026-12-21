import { useEffect, useMemo, useState } from 'react';
import { readXlsx, tracciatiFromSheets, type ExcelTracciato, type Sheet } from '@mapping-lab/cobol';
import styles from './CopybookLibrary.module.css';

export interface ExcelImportProps {
  file: File;
  existing: string[];
  onImport(list: { name: string; text: string }[]): void;
  onCancel(): void;
}

interface Row {
  t: ExcelTracciato;
  name: string;
  chosen: boolean;
}

/** Anteprima dei tracciati trovati nei fogli di un Excel, prima di aggiungerli alla libreria. */
export function ExcelImport({ file, existing, onImport, onCancel }: ExcelImportProps) {
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signed, setSigned] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [open, setOpen] = useState<number | null>(0);

  useEffect(() => {
    let alive = true;
    file
      .arrayBuffer()
      .then((b) => readXlsx(new Uint8Array(b)))
      .then((s) => alive && setSheets(s))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [file]);

  // Ricalcolo quando cambia l'opzione del segno, mantenendo nomi e scelte.
  const found = useMemo(() => (sheets ? tracciatiFromSheets(sheets, { signedDisplay: signed, fileName: file.name }) : []), [sheets, signed, file.name]);
  useEffect(() => {
    setRows((prev) => found.map((t, i) => ({ t, name: prev[i]?.t.sheet === t.sheet ? prev[i]!.name : t.name, chosen: prev[i]?.t.sheet === t.sheet ? prev[i]!.chosen : !t.error })));
  }, [found]);

  const lower = new Set(existing.map((e) => e.toLowerCase()));
  const chosen = rows.filter((r) => r.chosen && r.name.trim());
  const shown = open !== null ? rows[open] : undefined;

  return (
    <div className={styles.excel}>
      <div className={styles.excelHead}>
        <strong>Importa da Excel</strong> <span className={styles.hint}>{file.name}</span>
        <label className={styles.check} title="Per i campi DECIMAL/NUMERIC in DISPLAY: S9 (segno sovrapposto all'ultima cifra) invece di 9">
          <input type="checkbox" checked={signed} onChange={(e) => setSigned(e.target.checked)} /> numerici DISPLAY con segno
        </label>
      </div>
      {error && <p className={styles.error}>{error}</p>}
      {!error && !sheets && <p className={styles.hint}>Lettura del file…</p>}
      {sheets && !rows.length && (
        <p className={styles.error}>
          Nessun tracciato trovato nei {sheets.length} fogli. Ogni foglio deve avere una riga per campo: nome, tipo (CHAR, DECIMAL, COMP-3…), lunghezza (es. 5 oppure 15 (10,5)), descrizione;
          in alternativa una riga di intestazione con Campo, Tipo, Lunghezza, Decimali.
        </p>
      )}
      {rows.length > 0 && (
        <div className={styles.excelBody}>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th />
                  <th>foglio</th>
                  <th>nome nella libreria</th>
                  <th className={styles.num}>campi</th>
                  <th className={styles.num}>byte</th>
                  <th>controlli</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const lengthOk = r.t.declaredLength === undefined ? null : r.t.declaredLength === r.t.recordLength;
                  return (
                    <tr key={r.t.sheet} data-active={open === i || undefined} onClick={() => setOpen(i)}>
                      <td>
                        <input
                          type="checkbox"
                          checked={r.chosen}
                          disabled={!!r.t.error}
                          onChange={(e) => setRows((p) => p.map((x, j) => (j === i ? { ...x, chosen: e.target.checked } : x)))}
                          aria-label={`Importa ${r.t.sheet}`}
                        />
                      </td>
                      <td title={r.t.title}>{r.t.sheet}</td>
                      <td>
                        <input
                          className={styles.cellInput}
                          value={r.name}
                          onChange={(e) => setRows((p) => p.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                          aria-label={`Nome del copybook per ${r.t.sheet}`}
                          spellCheck={false}
                        />
                        {lower.has(r.name.trim().toLowerCase()) && <span className={styles.replace}>sostituisce</span>}
                      </td>
                      <td className={styles.num}>{r.t.fields}</td>
                      <td className={styles.num}>
                        {r.t.recordLength}
                        {lengthOk === true && <span className={styles.ok} title={`uguale al totale del foglio (${r.t.declaredLength})`}> ✓</span>}
                        {lengthOk === false && <span className={styles.ko} title={`il foglio dichiara ${r.t.declaredLength} byte`}> ≠ {r.t.declaredLength}</span>}
                      </td>
                      <td>
                        {r.t.error ? <span className={styles.ko}>errore</span> : r.t.warnings.length ? <span className={styles.warn}>{r.t.warnings.length === 1 ? '1 avviso' : `${r.t.warnings.length} avvisi`}</span> : <span className={styles.ok}>ok</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {shown && (
            <div className={styles.excelPreview}>
              {shown.t.error && <p className={styles.error}>{shown.t.error}</p>}
              {shown.t.warnings.map((w) => (
                <p key={w} className={styles.warn}>
                  ⚠ {w}
                </p>
              ))}
              <pre className={styles.code}>{shown.t.text}</pre>
            </div>
          )}
        </div>
      )}
      <div className={styles.excelActions}>
        <span className={styles.hint}>Un copybook per foglio; nomi dei campi e descrizioni dal foglio. Dopo l'importazione si possono modificare.</span>
        <button type="button" className={styles.btn} onClick={onCancel}>
          Annulla
        </button>
        <button type="button" className={styles.primary} disabled={!chosen.length} onClick={() => onImport(chosen.map((r) => ({ name: r.name.trim(), text: r.t.text })))}>
          Aggiungi {chosen.length} copybook
        </button>
      </div>
    </div>
  );
}
