import { useMemo, useState, type DragEvent } from 'react';
import { fromBase64, isEbcdic, splitRecords, toBase64, type HostOptions } from '@mapping-lab/cobol';
import { detectSeparator, parseCsv } from '@mapping-lab/rule-engine';
import { layoutOf, type FileSource, type InputData } from '@mapping-lab/spec-model';
import { HostDataEditor } from '../host-data/HostDataEditor';
import { OfficialFile } from '../official-file/OfficialFile';
import { forget, loadedFrom, pickFile, reloadFile, remember, type PickedFile } from './pickFile';
import styles from './InputsPanel.module.css';

export interface InputsPanelProps {
  /** Scenario attivo: i file caricati si ricordano per scenario e sorgente. */
  scenarioId: string;
  sources: FileSource[];
  inputs: Record<string, InputData>;
  copybooks: Record<string, string>;
  onChange(name: string, content: InputData): void;
  /** Imposta il percorso ufficiale della sorgente nello YAML (null = fatto, altrimenti il motivo). */
  onSetPath?(name: string, path: string): string | null;
}

export const hostOptionsOf = (h?: { encoding: string; record: 'fixed' | 'variable' | 'lines'; float: 'ibm' | 'ieee'; rounding: 'truncate' | 'round' }): HostOptions =>
  h ? { encoding: h.encoding, record: h.record, float: h.float, rounding: h.rounding } : {};

const isBinary = (v: InputData | undefined): v is { content: string; format: 'binary' } => typeof v === 'object' && v.format === 'binary';

function summary(src: FileSource, value: InputData | undefined, copybooks: Record<string, string>) {
  if (src.type === 'host' && isBinary(value)) {
    const l = src.copybook ? layoutOf(src.copybook, copybooks) : null;
    if (!l?.layout) return { ok: false, text: l?.missing ? 'copybook mancante' : 'copybook non valido' };
    try {
      const n = splitRecords(fromBase64(value.content), l.layout, hostOptionsOf(src.host)).records.length;
      return { ok: n > 0, text: `${n} record host` };
    } catch {
      return { ok: false, text: 'base64 non valido' };
    }
  }
  const content = typeof value === 'string' ? value : value?.content;
  if (!content?.trim()) return { ok: false, text: 'nessun dato' };
  if (content.trimStart().startsWith('[')) return { ok: true, text: 'JSON' };
  const sep = src.type === 'csv' ? src.separator : detectSeparator(content);
  const t = parseCsv(content, sep);
  const oneCol = t.columns.length === 1 && detectSeparator(content) !== sep && content.includes(detectSeparator(content));
  return {
    ok: !oneCol,
    text: `${t.rows.length} righe · ${t.columns.length} colonne${oneCol ? ' · separatore?' : ''}`,
    columns: t.columns,
  };
}

/** Dati di prova: un CSV per ogni input della regola (le join si calcolano da sole). */
export function InputsPanel({ scenarioId, sources, inputs, copybooks, onChange, onSetPath }: InputsPanelProps) {
  const [active, setActive] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const current = sources.find((s) => s.name === active) ?? sources[0];
  const info = useMemo(() => (current ? summary(current, inputs[current.name], copybooks) : null), [current, inputs, copybooks]);
  const layout = useMemo(() => (current?.type === 'host' && current.copybook ? layoutOf(current.copybook, copybooks) : null), [current, copybooks]);

  if (!sources.length) return <p className={styles.empty}>La regola non dichiara input: aggiungili in sources.input.</p>;

  const value = current ? inputs[current.name] : undefined;
  const hostMode = current?.type === 'host' && (isBinary(value) || value === undefined || value === '');
  const fileKey = current ? `${scenarioId}:${current.name}` : '';
  const from = fileKey ? loadedFrom(fileKey) : undefined;
  const hasData = typeof value === 'string' ? value.length > 0 : !!value?.content;

  /** Mette il file nei dati di prova: per i sorgenti host ogni file (anche .txt) è il dataset così com'è; .csv e .json sono righe in chiaro. */
  const apply = (f: PickedFile | null) => {
    if (!current || !f) return;
    setFileError(null);
    if (current.type === 'host' && !/\.(csv|json)$/i.test(f.name)) onChange(current.name, { content: toBase64(f.bytes), format: 'binary' });
    else onChange(current.name, new TextDecoder().decode(f.bytes).replace(/^\uFEFF/, ''));
    setTick((t) => t + 1);
  };
  const accept = current?.type === 'host' ? ['.dat', '.txt', '.bin', '.csv', '.json'] : ['.csv', '.txt', '.json'];
  const choose = () => void pickFile(fileKey, accept).then(apply).catch((e: unknown) => setFileError(String(e instanceof Error ? e.message : e)));
  // Se il browser non può rileggere il file (cambiato sul disco, senza File System Access) si riapre il selettore.
  const reload = () =>
    void reloadFile(fileKey)
      .then(apply)
      .catch((e: unknown) => {
        setFileError(String(e instanceof Error ? e.message : e));
        choose();
      });
  const clear = () => {
    if (!current || (hasData && !confirm(`Svuotare i dati di prova di "${current.name}" in questo scenario?`))) return;
    onChange(current.name, current.type === 'host' && hostMode ? { content: '', format: 'binary' } : '');
    forget(fileKey);
    setFileError(null);
    setTick((t) => t + 1);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const f = e.dataTransfer.files[0];
    if (f) void remember(fileKey, f).then(apply);
  };
  const time = (d: Date) => d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const datasetBar = current && (
    <div className={styles.fileBar}>
      <span className={styles.fileInfo} title={from?.live ? 'File collegato: «Ricarica» legge la versione attuale dal disco' : undefined}>
        {from ? (
          <>
            da <strong>{from.name}</strong> · letto alle {time(from.at)}
            {from.live ? ' · collegato' : ''}
          </>
        ) : hasData ? (
          'dati inseriti a mano o salvati in precedenza'
        ) : (
          'nessun dato'
        )}
      </span>
      <button type="button" className={styles.btn} onClick={choose}>
        Carica file…
      </button>
      <button type="button" className={styles.btn} disabled={!from} onClick={reload} title={from ? `Rilegge ${from.name}` : 'Disponibile dopo aver caricato un file'}>
        Ricarica
      </button>
      <button type="button" className={styles.btn} disabled={!hasData} onClick={clear}>
        Svuota
      </button>
    </div>
  );

  return (
    <div className={styles.panel}>
      <div className={styles.tabs} role="tablist" aria-label="Input della regola">
        {sources.map((s) => {
          const sm = summary(s, inputs[s.name], copybooks);
          return (
            <button
              key={s.name}
              type="button"
              role="tab"
              aria-selected={s === current}
              className={s === current ? styles.tabActive : styles.tab}
              onClick={() => setActive(s.name)}
              title={sm.text}
            >
              <span className={styles.dot} data-ok={sm.ok} />
              {s.name}
              <span className={styles.type}>{s.type}</span>
            </button>
          );
        })}
      </div>
      {current && (
        <div className={`${styles.body} ${dragging ? styles.dragging : ''}`} onDragOver={(e) => (e.preventDefault(), setDragging(true))} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
          {onSetPath && <OfficialFile kind="input" name={current.name} file={current} copybooks={copybooks} onSetPath={(p) => onSetPath(current.name, p)} testFile={from?.name} />}
          {current.type === 'host' && (
            <div className={styles.modeBar}>
              <span>Dati di prova come</span>
              <button type="button" className={hostMode ? styles.modeActive : styles.mode} onClick={() => !hostMode && onChange(current.name, { content: '', format: 'binary' })}>
                {isEbcdic(current.host?.encoding) ? 'dataset host (EBCDIC)' : 'file a posizioni fisse'}
              </button>
              <button type="button" className={!hostMode ? styles.modeActive : styles.mode} onClick={() => hostMode && onChange(current.name, '')} title="Righe in chiaro, con i nomi delle colonne del copybook">
                CSV in chiaro
              </button>
            </div>
          )}
          {datasetBar}
          {fileError && <p className={styles.fileError}>{fileError}</p>}
          {hostMode ? (
            layout?.layout ? (
              <HostDataEditor
                base64={isBinary(value) ? value.content : ''}
                layout={layout.layout}
                options={hostOptionsOf(current.host)}
                sourceName={current.name}
                onChange={(b64) => onChange(current.name, { content: b64, format: 'binary' })}
              />
            ) : (
              <p className={styles.empty}>
                {layout?.error
                  ? `Il copybook ${layout.name} non è valido: ${layout.error}`
                  : `Aggiungi il copybook ${current.copybook ?? ''} nella libreria «Copybook» (in alto) per scrivere i dati di prova di "${current.name}".`}
              </p>
            )
          ) : (
            <>
              <div className={styles.bar}>
                <span className={styles.info}>
                  {current.type === 'csv' ? `CSV, separatore ${JSON.stringify(current.separator)}` : `${current.type}${current.copybook && current.type !== 'host' ? ` (${current.copybook})` : ''}: incolla un CSV di prova`} · {info?.text}
                </span>
              </div>
              <textarea
                className={styles.area}
                value={typeof value === 'string' ? value : (value?.content ?? '')}
                onChange={(e) => onChange(current.name, e.target.value)}
                spellCheck={false}
                wrap="off"
                placeholder={`Incolla qui il CSV di "${current.name}" (prima riga = intestazione) o trascina un file`}
                aria-label={`Dati di ${current.name}`}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
}
