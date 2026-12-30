import { useEffect, useMemo, useRef, useState } from 'react';
import { copybookFileName, previewSparkSql, runConfigYaml, zipFiles } from '@mapping-lab/codegen';
import { isInlineCopybook, type FileSource, type InputData, type Spec } from '@mapping-lab/spec-model';
import styles from './ExportDialog.module.css';

export interface ExportDialogProps {
  yaml: string;
  spec: Spec | null;
  copybooks: Record<string, string>;
  /** Dati di prova dello scenario attivo: danno le colonne dei CSV allo Spark SQL. */
  inputs: Record<string, InputData>;
  onClose(): void;
}

type Part = 'yaml' | 'sql' | 'config' | 'copybooks';

const enc = new TextEncoder();

function save(bytes: Uint8Array, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Esporta la regola per l'elaborazione ufficiale: YAML, Spark SQL, configurazione di input e uscite, copybook. */
export function ExportDialog({ yaml, spec, copybooks, inputs, onClose }: ExportDialogProps) {
  const [parts, setParts] = useState<Set<Part>>(() => new Set<Part>(['yaml', 'sql', 'config', 'copybooks']));
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    dialog.current?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const key = spec?.key ?? 'regola';
  const built = useMemo(() => {
    if (!spec) return null;
    const sql = previewSparkSql(spec, { copybooks, inputs });
    const config = runConfigYaml(spec, copybooks);
    // tutti i copybook della libreria, più quelli scritti dentro lo YAML
    const cpy: Record<string, string> = {};
    for (const [n, t] of Object.entries(copybooks)) cpy[`copybooks/${copybookFileName(n, n)}`] = t;
    for (const s of spec.sources) if (s.kind === 'file' && s.copybook && isInlineCopybook(s.copybook)) cpy[`copybooks/${copybookFileName(s.copybook, s.name)}`] = s.copybook;
    for (const t of spec.targets) if (t.output.copybook && isInlineCopybook(t.output.copybook)) cpy[`copybooks/${copybookFileName(t.output.copybook, t.name)}`] = t.output.copybook;
    return { sql, config, cpy };
  }, [spec, copybooks, inputs]);

  const files: Partial<Record<Part, Record<string, string>>> = built
    ? {
        yaml: { [`${key}.yaml`]: yaml },
        sql: { [`${key}.sql`]: built.sql.sql },
        config: { [`${key}.config.yaml`]: built.config },
        copybooks: built.cpy,
      }
    : { yaml: { [`${key}.yaml`]: yaml } };
  const selected = Object.assign({}, ...[...parts].map((p) => files[p] ?? {})) as Record<string, string>;
  const paths = useMemo(() => {
    const files = spec?.sources.filter((s): s is FileSource => s.kind === 'file') ?? [];
    return { missing: [...files.filter((f) => !f.path).map((f) => f.name), ...(spec?.targets.filter((t) => !t.internal && !t.output.path).map((t) => t.name) ?? [])] };
  }, [spec]);

  const toggle = (p: Part) => setParts((s) => {
    const n = new Set(s);
    if (n.has(p)) n.delete(p);
    else n.add(p);
    return n;
  });
  const zip = () => save(zipFiles(Object.fromEntries(Object.entries(selected).map(([k, v]) => [k, enc.encode(v)])), key), `${key}-export.zip`, 'application/zip');
  const one = (name: string) => save(enc.encode(selected[name] ?? files.yaml?.[name] ?? ''), name.split('/').pop()!, name.endsWith('.sql') ? 'application/sql' : 'text/plain;charset=utf-8');

  const PARTS: { id: Part; title: string; text: string; n?: number }[] = [
    { id: 'yaml', title: 'Regola YAML', text: `${key}.yaml, come nell'editor` },
    { id: 'sql', title: 'Spark SQL', text: `${key}.sql: percorsi ufficiali, lettura degli input con i copybook, trasformazione, uscite` },
    { id: 'config', title: 'Configurazione input e uscite', text: `${key}.config.yaml: formato, tracciato, encoding e percorso di ogni file` },
    { id: 'copybooks', title: 'Copybook', text: 'tutti quelli della libreria, più quelli scritti nello YAML', n: built ? Object.keys(built.cpy).length : 0 },
  ];

  return (
    <div className={styles.backdrop} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialog} className={styles.dialog} role="dialog" aria-modal="true" aria-label="Esporta" tabIndex={-1}>
        <header className={styles.header}>
          <div>
            <h2>Esporta</h2>
            <p>I file per l'elaborazione ufficiale della regola {key}: in un unico ZIP o uno per volta.</p>
          </div>
          <button type="button" className={styles.close} onClick={onClose} aria-label="Chiudi">
            ✕
          </button>
        </header>
        {!spec && <p className={styles.warn}>La regola ha errori: si può esportare solo lo YAML. Correggila per avere Spark SQL e configurazione.</p>}
        <div className={styles.parts}>
          {PARTS.map((p) => (
            <label key={p.id} className={styles.part} data-off={!built && p.id !== 'yaml' ? true : undefined}>
              <input type="checkbox" checked={parts.has(p.id)} disabled={!built && p.id !== 'yaml'} onChange={() => toggle(p.id)} />
              <span>
                <strong>
                  {p.title}
                  {p.n !== undefined && <span className={styles.count}>{p.n}</span>}
                </strong>
                <span className={styles.text}>{p.text}</span>
              </span>
            </label>
          ))}
        </div>
        {paths.missing.length > 0 && built && (
          <p className={styles.warn}>
            Percorso ufficiale non indicato per {paths.missing.join(', ')}: nello Spark SQL e nella configurazione restano da compilare. Indicalo nella sezione Dati (input) e nella scheda Uscita dei risultati (target).
          </p>
        )}
        {built && built.sql.warnings.filter((w) => !/percorso ufficiale/.test(w)).length > 0 && (
          <details className={styles.notes}>
            <summary>Avvisi dello Spark SQL ({built.sql.warnings.filter((w) => !/percorso ufficiale/.test(w)).length})</summary>
            <ul>
              {built.sql.warnings.filter((w) => !/percorso ufficiale/.test(w)).map((w) => (
                <li key={w}>{w.replace(/^Spark SQL: /, '')}</li>
              ))}
            </ul>
          </details>
        )}
        <div className={styles.list} aria-label="File esportati">
          {Object.keys(selected).map((f) => (
            <div key={f} className={styles.file}>
              <code>{key}/{f}</code>
              <span className={styles.size}>{(new Blob([selected[f]!]).size / 1024).toFixed(1)} KB</span>
              <button type="button" className={styles.small} onClick={() => one(f)}>
                Scarica
              </button>
            </div>
          ))}
          {!Object.keys(selected).length && <p className={styles.text}>Scegli almeno una parte.</p>}
        </div>
        <footer className={styles.footer}>
          <button type="button" className={styles.button} onClick={onClose}>
            Chiudi
          </button>
          <button type="button" className={`${styles.button} ${styles.primary}`} disabled={!Object.keys(selected).length} onClick={zip}>
            Scarica ZIP ({Object.keys(selected).length} file)
          </button>
        </footer>
      </div>
    </div>
  );
}
