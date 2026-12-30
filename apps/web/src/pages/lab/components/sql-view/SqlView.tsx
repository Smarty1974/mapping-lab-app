import { previewSparkSql, SPARK_SQL_VERSION } from '@mapping-lab/codegen';
import type { InputData, Spec } from '@mapping-lab/spec-model';
import { useCallback, useDeferredValue, useMemo, useRef, useState } from 'react';
import { FindBar, type FindBarHandle, type FindState } from '../find/FindBar';
import findStyles from '../find/FindBar.module.css';
import { lineOf, matchesByLine, type Match } from '../find/find';
import { renderMarked, type Token } from '../find/marks';
import styles from './SqlView.module.css';

/** Classi dell'evidenziazione della ricerca. */
const MARKS = { mark: findStyles.mark ?? '', current: findStyles.current ?? '' };

const KEYWORDS = new Set(
  'select from where group by order partition over as and or not null is in case when then else end join inner left right full outer on with union all distinct create replace temporary view cache lazy table options lateral explode posexplode array cross rows between unbounded preceding following current row true false cast try_cast like rlike asc desc nulls last first'.split(' '),
);
const FUNCS = /^(count|count_if|sum|avg|min|max|min_by|max_by|any_value|coalesce|concat|concat_ws|substring|substr|replace|trim|lower|upper|length|instr|round|abs|named_struct|collect_set|size|lead|lag|row_number|monotonically_increasing_id|try_add|try_subtract|try_multiply|try_divide|datediff|date_add|try_to_timestamp|split|regexp_replace|greatest|least|ml_\w+)$/i;

/** Colora una riga di SQL: commenti, stringhe, identificatori, parole chiave, funzioni, numeri. */
function highlight(line: string): Token[] {
  const out: Token[] = [];
  const re = /(--.*$)|('(?:\\.|[^'\\])*')|(`(?:``|[^`])*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][\w]*)|(\s+|.)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    const [t] = m;
    if (m[1]) out.push({ t, c: styles.comment });
    else if (m[2]) out.push({ t, c: styles.string });
    else if (m[3]) out.push({ t, c: styles.ident });
    else if (m[4]) out.push({ t, c: styles.number });
    else if (m[5]) {
      const rest = line.slice(re.lastIndex);
      if (KEYWORDS.has(t.toLowerCase())) out.push({ t, c: styles.keyword });
      else if (FUNCS.test(t) && /^\s*\(/.test(rest)) out.push({ t, c: styles.func });
      else out.push({ t });
    } else out.push({ t });
  }
  return out;
}

interface Entry {
  line: number;
  view: string;
  text: string;
  kind: 'source' | 'target' | 'other';
  cached?: boolean;
}

/** Indice dello script: una voce per istruzione, con il commento che la precede. */
function index(lines: string[]): Entry[] {
  const out: Entry[] = [];
  lines.forEach((l, i) => {
    const m = /^(?:CREATE OR REPLACE TEMPORARY VIEW|CACHE LAZY TABLE) `([^`]+)`/.exec(l);
    if (!m) return;
    const view = m[1]!;
    if (l.startsWith('CACHE')) {
      // la cache è un dettaglio della vista: un segno sulla sua voce, non una voce a sé
      const v = out.find((e) => e.view === view);
      if (v) v.cached = true;
      return;
    }
    const prev = lines[i - 1] ?? '';
    const text = prev.startsWith('-- ') ? prev.slice(3) : view;
    const kind = view.startsWith('src_') ? 'source' : /^(tgt|rej|met|chk)_/.test(view) ? 'target' : 'other';
    out.push({ line: prev.startsWith('-- ') ? i - 1 : i, view, text, kind });
  });
  return out;
}

/**
 * Lo script Spark SQL della regola, rigenerato a ogni modifica dello YAML (in sola lettura).
 * Le colonne degli input si prendono dai copybook e dai dati di prova dello scenario attivo.
 */
export function SqlView({ spec, copybooks, inputs, showIndex, errors }: { spec: Spec | null; copybooks: Record<string, string>; inputs: Record<string, InputData>; showIndex: boolean; errors: number }) {
  const deferredSpec = useDeferredValue(spec);
  const preview = useMemo(() => {
    if (!deferredSpec) return null;
    try {
      return { ...previewSparkSql(deferredSpec, { copybooks, inputs }), error: null as string | null };
    } catch (e) {
      return { sql: '', warnings: [], error: e instanceof Error ? e.message : String(e) };
    }
  }, [deferredSpec, copybooks, inputs]);
  const lines = useMemo(() => (preview?.sql ?? '').replace(/\n$/, '').split('\n'), [preview]);
  const entries = useMemo(() => index(lines), [lines]);
  const [filter, setFilter] = useState('');
  const [copied, setCopied] = useState(false);
  const [showWarnings, setShowWarnings] = useState(false);
  const [current, setCurrent] = useState<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const findBar = useRef<FindBarHandle>(null);
  const [found, setFound] = useState<FindState | null>(null);
  const text = useMemo(() => lines.join('\n'), [lines]);
  const marks = useMemo(() => (found ? matchesByLine(lines, found.matches) : null), [found, lines]);
  const reveal = useCallback(
    (m: Match) => {
      const { line } = lineOf(text, m.start);
      const box = scroller.current;
      const row = box?.querySelector<HTMLElement>(`[data-line="${line}"]`);
      if (!box || !row) return;
      const top = row.offsetTop;
      if (top < box.scrollTop + 80 || top > box.scrollTop + box.clientHeight - 60) box.scrollTop = Math.max(0, top - box.clientHeight / 3);
      requestAnimationFrame(() => {
        const mk = box.querySelector<HTMLElement>(`mark[data-match="${found?.current ?? -1}"]`) ?? box.querySelector<HTMLElement>('mark');
        if (!mk) return;
        const x = mk.offsetLeft;
        if (x < box.scrollLeft + 60 || x > box.scrollLeft + box.clientWidth - 120) box.scrollLeft = Math.max(0, x - box.clientWidth / 3);
      });
    },
    [text, found],
  );
  const openFind = () => {
    const sel = window.getSelection()?.toString();
    findBar.current?.open(false, sel && scroller.current?.contains(window.getSelection()?.anchorNode ?? null) ? sel : undefined);
  };

  const jump = (line: number) => {
    setCurrent(line);
    const el = scroller.current?.querySelector<HTMLElement>(`[data-line="${line}"]`);
    el?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(preview?.sql ?? '');
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // appunti non disponibili
    }
  };
  const download = () => {
    const blob = new Blob([preview?.sql ?? ''], { type: 'application/sql' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${spec?.key ?? 'regola'}.sql`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  if (!spec || !preview)
    return (
      <div className={styles.empty} role="status">
        {errors ? `La regola ha ${errors === 1 ? 'un errore' : `${errors} errori`}: correggili nello YAML per vedere lo Spark SQL.` : 'Scrivi una regola per vedere lo Spark SQL.'}
      </div>
    );
  if (preview.error) return <div className={styles.empty} role="alert">Spark SQL non generabile: {preview.error}</div>;

  const f = filter.trim().toLowerCase();
  const shown = f ? entries.filter((e) => e.text.toLowerCase().includes(f) || e.view.toLowerCase().includes(f)) : entries;
  return (
    <div
      className={styles.wrap}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && !e.shiftKey && (e.code === 'KeyF' || e.code === 'KeyH')) {
          e.preventDefault();
          openFind();
        }
      }}
    >
      <div className={styles.bar}>
        <span className={styles.meta}>
          Spark {SPARK_SQL_VERSION} · {entries.length} viste · {lines.length} righe · sola lettura
          {spec !== deferredSpec && <span className={styles.updating}> · aggiornamento…</span>}
        </span>
        {preview.warnings.length > 0 && (
          <button type="button" className={styles.warnButton} onClick={() => setShowWarnings((v) => !v)} aria-expanded={showWarnings}>
            {preview.warnings.length} {preview.warnings.length === 1 ? 'nota' : 'note'}
          </button>
        )}
        <button type="button" className={styles.action} onClick={openFind} title="Cerca nello script (⌘F / Ctrl+F)">
          Cerca
        </button>
        <button type="button" className={styles.action} onClick={() => void copy()}>
          {copied ? 'Copiato ✓' : 'Copia'}
        </button>
        <button type="button" className={styles.action} onClick={download}>
          Scarica .sql
        </button>
      </div>
      {showWarnings && (
        <ul className={styles.warnings}>
          {preview.warnings.map((w) => (
            <li key={w}>{w.replace(/^Spark SQL: /, '')}</li>
          ))}
        </ul>
      )}
      <div className={styles.body}>
        <FindBar ref={findBar} text={text} label="script Spark SQL" onState={setFound} onReveal={reveal} onClose={() => scroller.current?.focus({ preventScroll: true })} />
        {showIndex && (
          <nav className={styles.index} aria-label="Indice dello script">
            <input className={styles.search} type="search" placeholder="Cerca una vista…" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Cerca una vista" />
            <ol>
              {shown.map((e) => (
                <li key={`${e.line}-${e.view}`}>
                  <button type="button" className={`${styles.entry} ${styles[e.kind]} ${current === e.line ? styles.entryCurrent : ''}`} onClick={() => jump(e.line)} title={e.view}>
                    <span className={styles.entryView}>
                      {e.view}
                      {e.cached && <span className={styles.cached} title="Tenuta in cache (MEMORY_AND_DISK): letta da più passi, calcolata una volta">cache</span>}
                    </span>
                    <span className={styles.entryText}>{e.text}</span>
                  </button>
                </li>
              ))}
            </ol>
          </nav>
        )}
        <div className={styles.code} ref={scroller} tabIndex={0} aria-label="Script Spark SQL">
          <pre>
            {lines.map((l, i) => (
              <div key={i} data-line={i} className={`${styles.line} ${current !== null && i >= current && i < (entries.find((e) => e.line > current)?.line ?? lines.length) ? styles.lineCurrent : ''}`}>
                <span className={styles.no}>{i + 1}</span>
                <span className={styles.text}>{renderMarked(highlight(l), marks?.get(i), found?.current ?? -1, MARKS)}</span>
              </div>
            ))}
          </pre>
        </div>
      </div>
    </div>
  );
}
