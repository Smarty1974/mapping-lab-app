import { useEffect, useState } from 'react';
import { isEbcdic } from '@mapping-lab/cobol';
import { layoutOf, type FileSource, type OutputDef } from '@mapping-lab/spec-model';
import styles from './OfficialFile.module.css';

const RECORD: Record<string, string> = { fixed: 'record a lunghezza fissa', variable: 'record variabili (RDW)', lines: 'un record per riga' };

/** Descrizione del file ufficiale: formato, tracciato, encoding. */
export function describeFile(f: { type: string; separator?: string; copybook?: string; host?: { encoding: string; record: string }; encoding?: string }, copybooks: Record<string, string>) {
  const parts: { label: string; value: string; title?: string }[] = [];
  if (f.type === 'host') {
    const l = f.copybook ? layoutOf(f.copybook, copybooks) : null;
    parts.push({ label: 'Tracciato', value: `host · ${f.copybook ?? 'copybook?'}${l?.layout ? ` · ${l.layout.recordLength} byte` : l?.missing ? ' (non in libreria)' : ''}`, title: l?.layout ? `record ${l.layout.name}, ${l.layout.fields.filter((x) => !x.filler).length} campi` : undefined });
    parts.push({ label: 'Record', value: RECORD[f.host?.record ?? 'fixed'] ?? f.host?.record ?? '' });
    const enc = f.host?.encoding ?? 'cp037';
    parts.push({ label: 'Encoding', value: `${enc}${isEbcdic(enc) ? ' (EBCDIC)' : ''}` });
  } else {
    parts.push({ label: 'Tracciato', value: f.type === 'csv' ? `CSV con intestazione · separatore ${f.separator === '\t' ? 'TAB' : JSON.stringify(f.separator ?? ',')}` : f.type.toUpperCase() });
    if (f.type !== 'parquet') parts.push({ label: 'Encoding', value: f.encoding ?? 'utf-8' });
  }
  return parts;
}

export interface OfficialFileProps {
  kind: 'input' | 'output';
  name: string;
  file: FileSource | (OutputDef & { type: string });
  copybooks: Record<string, string>;
  /** Imposta il percorso ufficiale nello YAML; torna un messaggio d'errore se non si può. */
  onSetPath(path: string): string | null;
  /** Nome del file usato per le prove (input). */
  testFile?: string;
}

/** Riquadro «Elaborazione ufficiale»: come si legge (o scrive) il file e dove si trova in produzione. */
export function OfficialFile({ kind, name, file, copybooks, onSetPath, testFile }: OfficialFileProps) {
  const path = file.path ?? '';
  const [draft, setDraft] = useState(path);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setDraft(path), [path]);
  const commit = () => {
    const v = draft.trim();
    if (v === path) return;
    const e = onSetPath(v);
    setError(e);
    if (e) setDraft(path);
  };
  return (
    <div className={styles.box} aria-label={`Elaborazione ufficiale di ${name}`}>
      <span className={styles.title}>Elaborazione ufficiale</span>
      {describeFile(file, copybooks).map((p) => (
        <span key={p.label} className={styles.item} title={p.title}>
          <span className={styles.label}>{p.label}</span> {p.value}
        </span>
      ))}
      <label className={styles.pathField}>
        <span className={styles.label}>{kind === 'input' ? 'File da leggere' : 'File da scrivere'}</span>
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            } else if (e.key === 'Escape') setDraft(path);
          }}
          placeholder={kind === 'input' ? '/dati/prod/<file> (percorso e nome del file ufficiale)' : '/dati/prod/out/<file>'}
          spellCheck={false}
          aria-label={`Percorso ufficiale di ${name}`}
          title={`Scritto nello YAML come path${kind === 'output' ? ' del blocco output' : ''}: lo usano lo Spark SQL e i progetti generati. ${testFile ? `Per le prove si usa ${testFile}.` : ''}`}
          data-empty={!path || undefined}
        />
      </label>
      {!path && <span className={styles.missing}>percorso non indicato</span>}
      {testFile && path && <span className={styles.note}>prove: {testFile}</span>}
      {error && <span className={styles.error}>{error}</span>}
    </div>
  );
}
