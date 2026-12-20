import { useMemo, useState, type DragEvent } from 'react';
import { FUNCTIONS, layoutOf, type FileSource } from '@mapping-lab/spec-model';
import { BLOCKS, DRAG_MIME, FIELD_SNIPPETS, FUNCTION_GROUPS, FUNCTION_ITEMS, layoutColumns, type ColumnInfo, type PaletteItem } from './snippets';
import styles from './Palette.module.css';

export interface PaletteProps {
  sources: FileSource[];
  copybooks: Record<string, string>;
  /** Colonne note dai CSV di prova, per sorgente. */
  csvColumns: Record<string, string[]>;
  /** Click: inserimento nel punto giusto (blocchi) o al cursore (espressioni). */
  onInsert(item: PaletteItem): void;
}

type Tab = 'blocchi' | 'campi' | 'funzioni';

/** Palette dei pezzi di regola: si trascinano nell'editor o si inseriscono con un click. */
export function Palette({ sources, copybooks, csvColumns, onInsert }: PaletteProps) {
  const [tab, setTab] = useState<Tab>('blocchi');
  const [filter, setFilter] = useState('');

  const columns = useMemo(() => {
    const out: { source: FileSource; cols: ColumnInfo[]; note?: string }[] = [];
    for (const s of sources) {
      if (s.type === 'host' || s.copybook) {
        const l = s.copybook ? layoutOf(s.copybook, copybooks) : { missing: true, name: '' };
        if (l.layout) out.push({ source: s, cols: layoutColumns(l.layout) });
        else out.push({ source: s, cols: [], note: l.missing ? `copybook ${l.name || ''} non trovato nella libreria` : `copybook non valido: ${l.error}` });
      } else out.push({ source: s, cols: (csvColumns[s.name] ?? []).map((name) => ({ name })), note: csvColumns[s.name] ? undefined : 'incolla un CSV di prova per vedere le colonne' });
    }
    return out;
  }, [sources, copybooks, csvColumns]);

  const q = filter.trim().toLowerCase();
  const match = (i: PaletteItem) => !q || i.label.toLowerCase().includes(q) || i.doc.toLowerCase().includes(q);

  const item = (i: PaletteItem, extra?: string) => (
    <button
      key={i.id}
      type="button"
      className={styles.item}
      data-kind={i.kind}
      draggable
      onDragStart={(e: DragEvent) => {
        e.dataTransfer.setData(DRAG_MIME, JSON.stringify(i));
        e.dataTransfer.setData('text/plain', i.snippet);
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onClick={() => onInsert(i)}
      title={`${i.doc}\n\nTrascina nell'editor o fai click per inserire.`}
    >
      <span className={styles.grip} aria-hidden="true">⋮⋮</span>
      <span className={styles.label}>{i.label}</span>
      {extra && <span className={styles.extra}>{extra}</span>}
    </button>
  );

  return (
    <aside className={styles.palette} aria-label="Pezzi della regola">
      <div className={styles.tabs} role="tablist">
        {(['blocchi', 'campi', 'funzioni'] as Tab[]).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? styles.tabActive : styles.tab} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>
      <input className={styles.filter} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Cerca…" aria-label="Cerca nella palette" />
      <div className={styles.list}>
        {tab === 'blocchi' && (
          <>
            <h3>Struttura</h3>
            {BLOCKS.filter(match).map((b) => item(b, b.kind === 'block' ? b.section : undefined))}
            <h3>Campi e validazioni</h3>
            {FIELD_SNIPPETS.filter(match).map((b) => item(b))}
          </>
        )}
        {tab === 'campi' &&
          (columns.length ? (
            columns.map(({ source, cols, note }) => {
              const shown = cols.filter((c) => !q || c.name.toLowerCase().includes(q));
              return (
                <section key={source.name}>
                  <h3>
                    src.{source.name} <span className={styles.srcType}>{source.type}</span>
                  </h3>
                  {note && <p className={styles.note}>{note}</p>}
                  {shown.map((c) => {
                    const ref = `src.${source.name}.${c.name}`;
                    const asField: PaletteItem = c.pic
                      ? { kind: 'expr', id: `${ref}#pic`, label: c.name, doc: `${ref} — ${c.type}. Inserito come pic(…) con la sua PIC.`, snippet: `pic(${ref}, "${c.pic}")` }
                      : { kind: 'expr', id: ref, label: c.name, doc: c.type ? `${ref} — ${c.type}` : ref, snippet: ref };
                    return (
                      <div key={ref} className={styles.colRow}>
                        {item({ kind: 'expr', id: ref, label: c.name, doc: c.type ? `${ref} — ${c.type}` : ref, snippet: ref }, c.type)}
                        {c.pic && (
                          <button type="button" className={styles.mini} draggable onDragStart={(e) => (e.dataTransfer.setData(DRAG_MIME, JSON.stringify(asField)), e.dataTransfer.setData('text/plain', asField.snippet))} onClick={() => onInsert(asField)} title={asField.doc}>
                            pic
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {shown.length > 0 && (
                    <button type="button" className={styles.allFields} onClick={() => cols.forEach((c) => onInsert({ kind: 'field', id: c.name, label: c.name, doc: '', snippet: `${c.name.toLowerCase()}: ${c.pic ? `pic(src.${source.name}.${c.name}, "${c.pic}")` : `map(src.${source.name}.${c.name})`}` }))}>
                      + mappa tutte le colonne
                    </button>
                  )}
                </section>
              );
            })
          ) : (
            <p className={styles.note}>La regola non dichiara sorgenti.</p>
          ))}
        {tab === 'funzioni' &&
          FUNCTION_GROUPS.map((g) => {
            const fns = FUNCTION_ITEMS.filter((f) => g.kinds.includes(FUNCTIONS[f.label]!.kind) && match(f));
            return fns.length ? (
              <section key={g.label}>
                <h3>{g.label}</h3>
                {fns.map((f) => item(f))}
              </section>
            ) : null;
          })}
      </div>
      <p className={styles.footer}>Trascina nell'editor · click = inserisci</p>
    </aside>
  );
}
