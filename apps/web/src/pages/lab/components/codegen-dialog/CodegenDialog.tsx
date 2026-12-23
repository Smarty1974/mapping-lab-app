import { useEffect, useMemo, useRef, useState } from 'react';
import { generate, zipFiles, type CodegenResult, type CodegenTarget } from '@mapping-lab/codegen';
import { runSpec } from '@mapping-lab/rule-engine';
import type { FileSource } from '@mapping-lab/spec-model';
import { toHex } from '@mapping-lab/cobol';
import type { Scenario } from '../../hooks/useLab';
import styles from './CodegenDialog.module.css';

export interface CodegenDialogProps {
  yaml: string;
  specKey: string;
  sources: FileSource[];
  scenarios: Scenario[];
  copybooks: Record<string, string>;
  onClose(): void;
}

const TARGETS: { id: CodegenTarget; title: string; text: string }[] = [
  { id: 'quarkus', title: 'Quarkus', text: 'Microservizio REST: POST /rules/<key>/run con i CSV, risposta con esito, dati, scarti e quadrature.' },
  { id: 'spark', title: 'Apache Spark', text: 'Job batch in Java sulle Column API: legge csv, parquet e dataset host (EBCDIC, COMP, COMP-3, COMP-2), scrive dati, scarti e uscite host.' },
  { id: 'spark-sql', title: 'Spark SQL 3.5.3', text: 'La regola come script SQL di viste (funzioni native, niente UDF, cache e AQE per le prestazioni), eseguito da un job Java che legge gli input e applica la policy.' },
];

const slug = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'regola';

/** Genera un progetto Quarkus o Spark dalla regola, con i test ricavati dai dati di prova del laboratorio. */
export function CodegenDialog({ yaml, specKey, sources, scenarios, copybooks, onClose }: CodegenDialogProps) {
  const [target, setTarget] = useState<CodegenTarget>('quarkus');
  const [pkg, setPkg] = useState('it.mappinglab.rules');
  const [groupId, setGroupId] = useState('it.mappinglab');
  const [artifactId, setArtifactId] = useState('');
  const [withTests, setWithTests] = useState(true);
  const [result, setResult] = useState<(CodegenResult & { target: CodegenTarget; runStatus?: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);

  const defaultArtifact = `${slug(specKey)}-${target === 'spark' ? 'spark' : target === 'spark-sql' ? 'spark-sql' : 'service'}`;
  const pkgValid = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)*$/.test(pkg);
  const isEmpty = (v: Scenario['inputs'][string] | undefined) => !(typeof v === 'string' ? v : v?.content)?.trim();
  const missing = scenarios.flatMap((sc) => sources.filter((s) => isEmpty(sc.inputs[s.name])).map((s) => `${s.name} (${sc.name})`));
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(scenarios.map((s) => s.id)));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    dialog.current?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const run = () => {
    setError(null);
    setNotice(null);
    try {
      let runStatus: string | undefined;
      // Un test per ogni scenario scelto: l'esito atteso è quello calcolato qui dal motore del laboratorio.
      const tests = withTests
        ? scenarios
            .filter((sc) => chosen.has(sc.id))
            .map((sc) => {
              const inputs = Object.fromEntries(sources.map((s) => [s.name, sc.inputs[s.name] ?? '']));
              return { name: sc.name, inputs, expected: runSpec(yaml, inputs, { maxRows: Number.MAX_SAFE_INTEGER, copybooks }) };
            })
        : [];
      if (tests.length) runStatus = tests.map((t) => `${t.name}: ${t.expected.status}`).join(' · ');
      const r = generate(target, yaml, { packageName: pkg, groupId, artifactId: artifactId.trim() || defaultArtifact, scenarios: tests, copybooks });
      setResult({ ...r, target, runStatus });
      const main = Object.keys(r.files).find((f) => /(Pipeline|Job)\.java$/.test(f));
      setFile(main ?? Object.keys(r.files)[0] ?? null);
    } catch (e) {
      setResult(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const tree = useMemo(() => Object.keys(result?.files ?? {}).sort(byFolder), [result]);
  const root = artifactId.trim() || defaultArtifact;

  const download = () => {
    if (!result) return;
    const blob = new Blob([zipFiles(result.files, root) as BlobPart], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    Object.assign(document.createElement('a'), { href: url, download: `${root}.zip` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    setNotice('Se il download non parte (succede in alcune anteprime protette), copia i file uno per uno oppure usa POST /api/v1/generate del microservizio.');
  };

  const copy = async () => {
    if (!result || !file) return;
    try {
      await navigator.clipboard.writeText(textOf(result.files[file]));
      setNotice(`Copiato: ${file}`);
    } catch {
      setNotice('Copia non consentita dal browser: seleziona il testo e copialo a mano.');
    }
  };

  return (
    <div className={styles.backdrop} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialog} className={styles.dialog} role="dialog" aria-modal="true" aria-label="Genera codice" tabIndex={-1}>
        <header className={styles.header}>
          <div>
            <h2>Genera codice</h2>
            <p>Traduci la regola verificata in un progetto Maven pronto da compilare, con i test di regressione presi dal laboratorio.</p>
          </div>
          <button type="button" className={styles.close} onClick={onClose} aria-label="Chiudi">
            ✕
          </button>
        </header>

        <div className={styles.options}>
          <div className={styles.targets} role="radiogroup" aria-label="Tecnologia">
            {TARGETS.map((t) => (
              <button key={t.id} type="button" role="radio" aria-checked={target === t.id} className={target === t.id ? styles.targetOn : styles.target} onClick={() => setTarget(t.id)}>
                <strong>{t.title}</strong>
                <span>{t.text}</span>
              </button>
            ))}
          </div>
          <div className={styles.fields}>
            <label>
              Package Java
              <input className={`input ${pkgValid ? '' : styles.invalid}`} value={pkg} onChange={(e) => setPkg(e.target.value)} spellCheck={false} />
            </label>
            <label>
              groupId
              <input className="input" value={groupId} onChange={(e) => setGroupId(e.target.value)} spellCheck={false} />
            </label>
            <label>
              artifactId
              <input className="input" value={artifactId} placeholder={defaultArtifact} onChange={(e) => setArtifactId(e.target.value)} spellCheck={false} />
            </label>
            <label className={styles.check}>
              <input type="checkbox" checked={withTests} onChange={(e) => setWithTests(e.target.checked)} />
              Includi i test con i dati di prova
            </label>
            <button type="button" className={styles.primary} onClick={run} disabled={!pkgValid}>
              Genera
            </button>
          </div>
          {withTests && scenarios.length > 1 && (
            <div className={styles.scenarios}>
              <span>Scenari di test:</span>
              {scenarios.map((sc) => (
                <label key={sc.id} className={styles.check}>
                  <input
                    type="checkbox"
                    checked={chosen.has(sc.id)}
                    onChange={(e) => setChosen((prev) => { const n = new Set(prev); if (e.target.checked) n.add(sc.id); else n.delete(sc.id); return n; })}
                  />
                  {sc.name}
                </label>
              ))}
            </div>
          )}
          {withTests && missing.length > 0 && <p className={styles.warn}>Mancano i dati di prova per: {missing.slice(0, 6).join(', ')}{missing.length > 6 ? '…' : ''}. In quegli scenari i test si aspetteranno l’esito calcolato con input vuoti.</p>}
        </div>

        {error && <p className={styles.error}>{error}</p>}

        {result ? (
          <div className={styles.result}>
            <aside className={styles.tree} aria-label="File generati">
              <p className={styles.summary}>
                {tree.length} file · {result.target === 'spark' ? 'Spark' : result.target === 'spark-sql' ? 'Spark SQL' : 'Quarkus'}
                {result.runStatus && (
                  <>
                    {' '}
                    · test attesi: <strong data-status={result.runStatus}>{result.runStatus}</strong>
                  </>
                )}
              </p>
              <ul>
                {tree.map((f) => (
                  <li key={f}>
                    <button type="button" className={f === file ? styles.fileOn : styles.file} onClick={() => setFile(f)} title={f}>
                      <span className={styles.dir}>{f.includes('/') ? f.slice(0, f.lastIndexOf('/') + 1) : ''}</span>
                      {f.slice(f.lastIndexOf('/') + 1)}
                    </button>
                  </li>
                ))}
              </ul>
            </aside>
            <section className={styles.preview}>
              <div className={styles.previewBar}>
                <code>{file}</code>
                <span className={styles.spacer} />
                <button type="button" className={styles.btn} onClick={copy}>
                  Copia file
                </button>
                <button type="button" className={styles.primary} onClick={download}>
                  Scarica {root}.zip
                </button>
              </div>
              {(result.warnings.length > 0 || notice) && (
                <ul className={styles.warnings}>
                  {notice && <li className={styles.noticeItem}>{notice}</li>}
                  {result.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
              <pre className={styles.code}>
                {textOf(result.files[file ?? '']).split('\n').map((l, i) => (
                  <div key={i}>
                    <span className={styles.ln}>{i + 1}</span>
                    {l || ' '}
                  </div>
                ))}
              </pre>
              <p className={styles.howto}>
                Per provarlo: estrai lo zip ed esegui <code>{result.testCommand}</code>
                {result.target === 'quarkus' ? ', poi mvn quarkus:dev per il servizio su :8080.' : ', poi spark-submit con --input e --output (vedi README).'}
              </p>
            </section>
          </div>
        ) : (
          !error && (
            <div className={styles.empty}>
              <p>Scegli la tecnologia e premi «Genera». Con i test inclusi la regola viene eseguita sui dati di prova correnti e il risultato diventa l’atteso dei test JUnit.</p>
            </div>
          )
        )}
      </div>
    </div>
  );
}

/** I file in radice prima, poi per cartella. */
function byFolder(a: string, b: string) {
  const da = a.includes('/') ? 1 : 0;
  const db = b.includes('/') ? 1 : 0;
  return da - db || a.localeCompare(b);
}

/** I file binari (dataset host di test) si mostrano in esadecimale. */
function textOf(f: string | Uint8Array | undefined): string {
  if (f === undefined) return '';
  if (typeof f === 'string') return f;
  const hex = toHex(f, 0, Math.min(f.length, 4096));
  return `file binario, ${f.length} byte${f.length > 4096 ? ' (primi 4096)' : ''}\n\n${hex.replace(/(.{48})/g, '$1\n')}`;
}
