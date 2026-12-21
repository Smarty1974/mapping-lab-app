import { useEffect, useMemo, useRef, useState } from 'react';
import { CopybookParseError, describePic, fitsPic, implied, parseCopybook, parsePic, toPic, type Layout } from '@mapping-lab/cobol';
import { ExcelImport } from './ExcelImport';
import styles from './CopybookLibrary.module.css';

export interface CopybookLibraryProps {
  copybooks: Record<string, string>;
  /** Copybook citati dalla regola, per segnalare quelli mancanti. */
  referenced: string[];
  onSave(name: string, text: string, previous?: string): void;
  onDelete(name: string): void;
  onClose(): void;
}

const USAGE: Record<string, string> = { display: 'DISPLAY', binary: 'COMP', packed: 'COMP-3', float4: 'COMP-1', float8: 'COMP-2' };

const TEMPLATE = `      * Nuovo tracciato
       01  REC-NUOVO.
           05  NUO-CHIAVE          PIC X(10).
           05  NUO-IMPORTO         PIC S9(9)V99 COMP-3.
           05  NUO-QUANTITA        PIC S9(4) COMP.
           05  NUO-CAMBIO          COMP-2.
           05  NUO-PERC            PIC S9V9.
`;

/** Libreria dei copybook COBOL del laboratorio: editor, tracciato calcolato e prova delle PIC. */
export function CopybookLibrary({ copybooks, referenced, onSave, onDelete, onClose }: CopybookLibraryProps) {
  const names = Object.keys(copybooks).sort();
  const missing = referenced.filter((r) => !names.some((n) => n.toUpperCase().replace(/\.(CPY|COB|CBL|TXT)$/, '') === r.toUpperCase().replace(/\.(CPY|COB|CBL|TXT)$/, '')));
  const [selected, setSelected] = useState<string | null>(names[0] ?? null);
  const [name, setName] = useState(selected ?? '');
  const [text, setText] = useState(selected ? copybooks[selected]! : '');
  const fileRef = useRef<HTMLInputElement>(null);
  const excelRef = useRef<HTMLInputElement>(null);
  const [excel, setExcel] = useState<File | null>(null);
  const dirty = selected === null ? !!text.trim() : text !== copybooks[selected] || name !== selected;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const parsed = useMemo((): { layout?: Layout; error?: string } => {
    if (!text.trim()) return {};
    try {
      return { layout: parseCopybook(text) };
    } catch (e) {
      return { error: e instanceof CopybookParseError ? e.message : String(e) };
    }
  }, [text]);

  const open = (n: string | null, t?: string) => {
    if (dirty && !confirm('Le modifiche al copybook non sono salvate. Continuare?')) return;
    setSelected(n && copybooks[n] !== undefined ? n : null);
    setName(n ?? '');
    setText(t ?? (n ? (copybooks[n] ?? '') : ''));
  };

  const save = () => {
    const n = name.trim();
    if (!n) return;
    onSave(n, text, selected ?? undefined);
    setSelected(n);
  };

  const upload = async (files: FileList) => {
    const list = Array.from(files);
    // Un Excel con i tracciati passa dall'anteprima di importazione.
    const xlsx = list.find((f) => /\.xlsx$/i.test(f.name));
    if (xlsx) {
      setExcel(xlsx);
      return;
    }
    for (const f of list) onSave(f.name, await f.text());
    const first = list[0];
    if (first) {
      setSelected(first.name);
      setName(first.name);
      setText(await first.text());
    }
  };

  return (
    <div className={styles.backdrop} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={styles.dialog} role="dialog" aria-modal="true" aria-label="Libreria dei copybook">
        <header className={styles.header}>
          <h2>Copybook</h2>
          <span className={styles.hint}>Tracciati COBOL usati dai sorgenti e dai target host (copybook: NOME.cpy)</span>
          <button type="button" className={styles.close} onClick={onClose} aria-label="Chiudi">
            ×
          </button>
        </header>
        <div className={styles.body}>
          <nav className={styles.list}>
            {names.map((n) => (
              <button key={n} type="button" className={n === selected ? styles.itemActive : styles.item} onClick={() => open(n)}>
                {n}
              </button>
            ))}
            {missing.map((n) => (
              <button key={`m-${n}`} type="button" className={styles.itemMissing} onClick={() => open(n, TEMPLATE)} title="Citato dalla regola ma assente: click per crearlo">
                {n} <span>manca</span>
              </button>
            ))}
            <div className={styles.listActions}>
              <button type="button" className={styles.btn} onClick={() => open(null, TEMPLATE)}>
                + Nuovo
              </button>
              <button type="button" className={styles.btn} onClick={() => fileRef.current?.click()}>
                Carica .cpy…
              </button>
              <button type="button" className={styles.btn} onClick={() => excelRef.current?.click()} title="Tracciati record descritti in Excel: un copybook per ogni foglio">
                Importa da Excel…
              </button>
              <input
                ref={fileRef}
                type="file"
                multiple
                accept=".cpy,.cob,.cbl,.txt,.xlsx"
                hidden
                onChange={(e) => {
                  if (e.target.files?.length) void upload(e.target.files);
                  e.target.value = '';
                }}
              />
              <input
                ref={excelRef}
                type="file"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) setExcel(f);
                  e.target.value = '';
                }}
              />
            </div>
          </nav>
          {excel ? (
            <ExcelImport
              file={excel}
              existing={names}
              onCancel={() => setExcel(null)}
              onImport={(list) => {
                for (const c of list) onSave(c.name, c.text);
                setExcel(null);
                const first = list[0];
                if (first) {
                  setSelected(first.name);
                  setName(first.name);
                  setText(first.text);
                }
              }}
            />
          ) : (
            <>
          <section className={styles.editorCol}>
              <div className={styles.nameRow}>
                <input className={styles.nameInput} value={name} onChange={(e) => setName(e.target.value)} placeholder="NOME.cpy" aria-label="Nome del copybook" spellCheck={false} />
                <button type="button" className={styles.primary} disabled={!name.trim() || !dirty} onClick={save}>
                  Salva
                </button>
                {selected && (
                  <button type="button" className={styles.btn} onClick={() => confirm(`Eliminare ${selected}?`) && (onDelete(selected), setSelected(null), setName(''), setText(''))}>
                    Elimina
                  </button>
                )}
              </div>
              <textarea className={styles.code} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} wrap="off" aria-label="Testo del copybook" placeholder="Incolla il copybook (formato fisso, colonne 7-72, o libero)" />
              <PicTester />
            </section>
            <section className={styles.layoutCol}>
              {parsed.error && <p className={styles.error}>{parsed.error}</p>}
              {parsed.layout && (
                <>
                  <p className={styles.summary}>
                    <strong>{parsed.layout.name}</strong> · {parsed.layout.recordLength} byte · {parsed.layout.fields.length} campi
                  </p>
                  {parsed.layout.warnings.map((w) => (
                    <p key={w} className={styles.warn}>{w}</p>
                  ))}
                  <div className={styles.tableWrap}>
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th>colonna nella regola</th>
                          <th>PIC</th>
                          <th>usage</th>
                          <th className={styles.num}>da</th>
                          <th className={styles.num}>byte</th>
                        </tr>
                      </thead>
                      <tbody>
                        {parsed.layout.fields.map((f) => (
                          <tr key={`${f.offset}-${f.name}-${f.indices.join('.')}`} data-muted={f.filler || f.redefines || undefined} title={`${f.path.concat(f.name).join(' › ')} (riga ${f.line})${f.redefines ? ' · REDEFINES: solo in lettura' : ''}`}>
                            <td>
                              <span style={{ paddingLeft: `${f.path.length * 8}px` }}>{f.filler ? 'FILLER' : f.column}</span>
                            </td>
                            <td>{f.pic?.text ?? '—'}</td>
                            <td>
                              {USAGE[f.usage]}
                              {f.signSeparate ? ` · segno ${f.signLeading ? 'in testa' : 'in coda'}` : ''}
                            </td>
                            <td className={styles.num}>{f.offset + 1}</td>
                            <td className={styles.num}>{f.size}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
              {!text.trim() && <p className={styles.hint}>Scegli o crea un copybook.</p>}
            </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Prova veloce di una PIC: come diventa un valore con pic(), round_pic(), implied() e fits_pic(). */
function PicTester() {
  const [pic, setPic] = useState('S9V9');
  const [value, setValue] = useState('-3.75');
  const out = useMemo(() => {
    try {
      const p = parsePic(pic);
      const safe = (f: () => string | null | boolean) => {
        try {
          const r = f();
          return r === null ? 'null' : String(r);
        } catch (e) {
          return `errore: ${e instanceof Error ? e.message : String(e)}`;
        }
      };
      return {
        desc: describePic(p),
        pic: safe(() => toPic(value, pic)),
        round: safe(() => toPic(value, pic, 'round')),
        implied: safe(() => implied(value, pic)),
        fits: safe(() => fitsPic(value, pic)),
      };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [pic, value]);
  return (
    <div className={styles.tester}>
      <strong>Prova PIC</strong>
      <label>
        PIC <input value={pic} onChange={(e) => setPic(e.target.value)} spellCheck={false} />
      </label>
      <label>
        valore <input value={value} onChange={(e) => setValue(e.target.value)} spellCheck={false} />
      </label>
      {'error' in out ? (
        <span className={styles.error}>{out.error}</span>
      ) : (
        <dl>
          <dt>PIC</dt>
          <dd>{out.desc}</dd>
          <dt>pic()</dt>
          <dd>{out.pic}</dd>
          <dt>round_pic()</dt>
          <dd>{out.round}</dd>
          <dt>implied()</dt>
          <dd>{out.implied}</dd>
          <dt>fits_pic()</dt>
          <dd>{out.fits}</dd>
        </dl>
      )}
    </div>
  );
}
