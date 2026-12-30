import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { findMatches, replaceAll, replacementFor, searchRegExp, type FindOptions, type Match } from './find';
import styles from './FindBar.module.css';

export interface FindState {
  matches: Match[];
  current: number;
}

export interface FindBarHandle {
  /** Apre (o porta il fuoco su) la barra; `withReplace` mostra anche la sostituzione. */
  open(withReplace?: boolean, initial?: string): void;
}

export interface FindBarProps {
  text: string;
  /** Se assente la barra fa solo ricerca (testo in sola lettura). */
  onReplace?(next: string, edit: { start: number; end: number; insert: string } | null): void;
  /** Corrispondenze e corrente, per evidenziarle; null alla chiusura. */
  onState(state: FindState | null): void;
  /** Porta in vista la corrispondenza corrente. */
  onReveal(m: Match): void;
  onClose?(m: Match | null): void;
  label: string;
}

const OPTS_KEY = 'mapping-lab:find-options';

function loadOpts(): FindOptions {
  try {
    const o = JSON.parse(localStorage.getItem(OPTS_KEY) ?? '{}');
    return { caseSensitive: !!o.caseSensitive, wholeWord: !!o.wholeWord, regex: !!o.regex };
  } catch {
    return { caseSensitive: false, wholeWord: false, regex: false };
  }
}

/** Barra di ricerca (e sostituzione) sopra un testo: Invio/⇧Invio scorrono, Esc chiude. */
export const FindBar = forwardRef<FindBarHandle, FindBarProps>(function FindBar({ text, onReplace, onState, onReveal, onClose, label }, ref) {
  const [visible, setVisible] = useState(false);
  const [replaceMode, setReplaceMode] = useState(false);
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [opts, setOpts] = useState<FindOptions>(loadOpts);
  const [current, setCurrent] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);

  useImperativeHandle(ref, () => ({
    open(withReplace = false, initial) {
      setVisible(true);
      if (withReplace && onReplace) setReplaceMode(true);
      if (initial && !initial.includes('\n')) setQuery(initial);
      requestAnimationFrame(() => {
        const el = withReplace && onReplace && (initial || query) ? replaceInput.current : input.current;
        el?.focus();
        el?.select();
      });
    },
  }));

  useEffect(() => {
    try {
      localStorage.setItem(OPTS_KEY, JSON.stringify(opts));
    } catch {
      // storage non disponibile
    }
  }, [opts]);

  const re = useMemo(() => searchRegExp(query, opts), [query, opts]);
  const error = typeof re === 'string' ? re : null;
  const { matches, truncated } = useMemo(() => findMatches(text, typeof re === 'string' ? null : re), [text, re]);
  const cur = matches.length ? Math.min(current, matches.length - 1) : -1;

  useEffect(() => {
    onState(visible && matches.length ? { matches, current: cur } : null);
  }, [visible, matches, cur, onState]);
  useEffect(() => {
    if (visible && cur >= 0) onReveal(matches[cur]!);
    // solo al cambio di corrispondenza corrente o di ricerca
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, cur, query, opts]);

  if (!visible) return null;

  const go = (d: number) => {
    if (!matches.length) return;
    const n = (cur + d + matches.length) % matches.length;
    setCurrent(n);
    onReveal(matches[n]!);
  };
  const close = () => {
    setVisible(false);
    setNote(null);
    onState(null);
    onClose?.(cur >= 0 ? matches[cur]! : null);
  };
  const replaceOne = () => {
    if (!onReplace || cur < 0 || !(re instanceof RegExp)) return;
    const m = matches[cur]!;
    const insert = replacementFor(text, m, re, replacement, opts);
    onReplace(text.slice(0, m.start) + insert + text.slice(m.end), { start: m.start, end: m.end, insert });
    setNote(null);
    // la corrente resta allo stesso indice: diventa la corrispondenza successiva
  };
  const replaceEvery = () => {
    if (!onReplace || !(re instanceof RegExp) || !matches.length) return;
    const r = replaceAll(text, re, replacement, opts);
    onReplace(r.text, null);
    setNote(`${r.count} ${r.count === 1 ? 'sostituzione' : 'sostituzioni'} (⌘Z/Ctrl+Z per annullare)`);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>, field: 'find' | 'replace') => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (field === 'replace') (e.metaKey || e.ctrlKey) && e.altKey ? replaceEvery() : replaceOne();
      else go(e.shiftKey ? -1 : 1);
    } else if (e.altKey && !e.metaKey && !e.ctrlKey) {
      const k = e.code;
      if (k === 'KeyC') setOpts((o) => ({ ...o, caseSensitive: !o.caseSensitive }));
      else if (k === 'KeyW') setOpts((o) => ({ ...o, wholeWord: !o.wholeWord }));
      else if (k === 'KeyR') setOpts((o) => ({ ...o, regex: !o.regex }));
      else return;
      e.preventDefault();
    }
  };
  const toggle = (k: keyof FindOptions, sym: string, title: string) => (
    <button type="button" className={`${styles.opt} ${opts[k] ? styles.optOn : ''}`} aria-pressed={opts[k]} title={title} aria-label={title} onClick={() => setOpts((o) => ({ ...o, [k]: !o[k] }))}>
      {sym}
    </button>
  );
  const count = error ? 'regex non valida' : !query ? '' : matches.length ? `${cur + 1} di ${matches.length}${truncated ? '+' : ''}` : 'nessun risultato';

  return (
    <div className={styles.bar} role="search" aria-label={`Cerca in ${label}`} onKeyDown={(e) => e.stopPropagation()}>
      {onReplace && (
        <button type="button" className={styles.expand} aria-expanded={replaceMode} title={replaceMode ? 'Nascondi sostituzione' : 'Mostra sostituzione'} onClick={() => setReplaceMode((v) => !v)}>
          {replaceMode ? '▾' : '▸'}
        </button>
      )}
      <div className={styles.rows}>
        <div className={styles.row}>
          <div className={`${styles.field} ${error ? styles.fieldError : ''}`}>
            <input
              ref={input}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setCurrent(0);
                setNote(null);
              }}
              onKeyDown={(e) => onKey(e, 'find')}
              placeholder="Cerca"
              aria-label={`Cerca in ${label}`}
              spellCheck={false}
              title={error ?? undefined}
            />
            {toggle('caseSensitive', 'Aa', 'Maiuscole/minuscole (Alt+C)')}
            {toggle('wholeWord', 'ab', 'Parola intera (Alt+W)')}
            {toggle('regex', '.*', 'Espressione regolare (Alt+R)')}
          </div>
          <span className={`${styles.count} ${!matches.length && query ? styles.none : ''}`} aria-live="polite">
            {count}
          </span>
          <button type="button" className={styles.nav} disabled={!matches.length} title="Precedente (⇧Invio)" aria-label="Precedente" onClick={() => go(-1)}>
            ↑
          </button>
          <button type="button" className={styles.nav} disabled={!matches.length} title="Successiva (Invio)" aria-label="Successiva" onClick={() => go(1)}>
            ↓
          </button>
          <button type="button" className={styles.nav} title="Chiudi (Esc)" aria-label="Chiudi la ricerca" onClick={close}>
            ×
          </button>
        </div>
        {onReplace && replaceMode && (
          <div className={styles.row}>
            <div className={styles.field}>
              <input
                ref={replaceInput}
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
                onKeyDown={(e) => onKey(e, 'replace')}
                placeholder={opts.regex ? 'Sostituisci ($1, $<nome>, $& …)' : 'Sostituisci'}
                aria-label="Sostituisci con"
                spellCheck={false}
              />
            </div>
            <button type="button" className={styles.action} disabled={cur < 0} onClick={replaceOne} title="Sostituisci la corrente (Invio nel campo)">
              Sostituisci
            </button>
            <button type="button" className={styles.action} disabled={!matches.length} onClick={replaceEvery} title="Sostituisci tutte (⌘⌥Invio / Ctrl+Alt+Invio)">
              Tutte
            </button>
          </div>
        )}
        {note && <div className={styles.note}>{note}</div>}
        {!onReplace && <div className={styles.note}>Sola lettura: per sostituire modifica lo YAML.</div>}
      </div>
    </div>
  );
});
