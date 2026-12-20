import { forwardRef, useImperativeHandle, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { FUNCTIONS, type Diagnostic } from '@mapping-lab/spec-model';
import styles from './YamlEditor.module.css';

export interface YamlEditorHandle {
  revealLine(line: number, column?: number): void;
  /** Posizione del cursore (offset nel testo) e riga 1-based. */
  cursor(): { offset: number; line: number };
  /** Porta il cursore all'offset dato. */
  setCursor(offset: number): void;
}

/** Punto di rilascio di un trascinamento: riga 1-based e offset nel testo. */
export interface DropPoint {
  line: number;
  offset: number;
}

export interface YamlEditorProps {
  value: string;
  onChange(value: string): void;
  diagnostics: Diagnostic[];
  /** Tipo MIME dei pezzi trascinabili gestiti dall'esterno (palette). */
  dropMime?: string;
  onDropData?(data: string, at: DropPoint): void;
}

const TOKEN = /("(?:[^"\\]|\\.)*"|'[^']*')|\b(src|tgt|rej)(\.[\w$]+)+|(\$rows)|\b([a-z_]+)(?=\()|(-?\b\d+(?:\.\d+)?\b)|(\b(?:true|false|null|and|or|not)\b)/gi;

/** Colora una riga YAML: chiavi, commenti, funzioni del linguaggio, riferimenti e costanti. */
function highlight(line: string): ReactNode[] {
  const out: ReactNode[] = [];
  // Commento: `#` a inizio riga o preceduto da spazio, fuori dalle virgolette.
  let code = line;
  let comment = '';
  let inQuote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQuote) {
      if (c === inQuote) inQuote = null;
    } else if (c === '"' || c === "'") inQuote = c;
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1] ?? ''))) {
      code = line.slice(0, i);
      comment = line.slice(i);
      break;
    }
  }
  const key = /^(\s*(?:-\s+)?)([\w$.-]+)(:)(?=\s|$)/.exec(code);
  let rest = code;
  if (key) {
    out.push(key[1], <span key="k" className={styles.key}>{key[2]}</span>, key[3]);
    rest = code.slice(key[0].length);
  } else {
    const dash = /^(\s*-\s+)/.exec(code);
    if (dash) {
      out.push(<span key="d" className={styles.punct}>{dash[1]}</span>);
      rest = code.slice(dash[0].length);
    }
  }
  let last = 0;
  let n = 0;
  for (const m of rest.matchAll(TOKEN)) {
    const at = m.index ?? 0;
    if (at > last) out.push(rest.slice(last, at));
    const text = m[0];
    const cls = m[1] ? styles.string : m[2] ? styles.ref : m[4] ? styles.ref : m[5] ? (FUNCTIONS[m[5].toLowerCase()] ? styles.fn : styles.unknownFn) : m[6] ? styles.number : styles.keyword;
    out.push(<span key={`t${n++}`} className={cls}>{text}</span>);
    last = at + text.length;
  }
  if (last < rest.length) out.push(rest.slice(last));
  if (comment) out.push(<span key="c" className={styles.comment}>{comment}</span>);
  return out;
}

/** Editor YAML leggero: area di testo trasparente sopra un livello colorato, con numeri di riga e segnalazioni. */
export const YamlEditor = forwardRef<YamlEditorHandle, YamlEditorProps>(function YamlEditor({ value, onChange, diagnostics, dropMime, onDropData }, ref) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [dropLine, setDropLine] = useState<number | null>(null);
  const layer = useRef<HTMLPreElement>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => value.split('\n'), [value]);

  const byLine = useMemo(() => {
    const m = new Map<number, Diagnostic[]>();
    for (const d of diagnostics) {
      if (!d.line) continue;
      m.set(d.line, [...(m.get(d.line) ?? []), d]);
    }
    return m;
  }, [diagnostics]);

  useImperativeHandle(ref, () => ({
    revealLine(line, column = 1) {
      const el = area.current;
      if (!el) return;
      const offset = lines.slice(0, line - 1).reduce((a, l) => a + l.length + 1, 0) + Math.max(0, column - 1);
      el.focus();
      el.setSelectionRange(offset, offset);
      const lh = parseFloat(getComputedStyle(el).lineHeight) || 20;
      el.scrollTop = Math.max(0, (line - 4) * lh);
    },
    cursor() {
      const offset = area.current?.selectionStart ?? value.length;
      return { offset, line: value.slice(0, offset).split('\n').length };
    },
    setCursor(offset) {
      const el = area.current;
      if (!el) return;
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(offset, offset);
        const lh = parseFloat(getComputedStyle(el).lineHeight) || 20;
        const line = value.slice(0, offset).split('\n').length;
        if (line * lh < el.scrollTop || line * lh > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, (line - 4) * lh);
      });
    },
  }));

  /** Riga e colonna sotto il puntatore: dall'altezza di riga e dalla larghezza del carattere (font monospazio). */
  const pointAt = (e: DragEvent): DropPoint => {
    const el = area.current!;
    const cs = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const lh = parseFloat(cs.lineHeight) || 20;
    const ctx = document.createElement('canvas').getContext('2d');
    if (ctx) ctx.font = `${cs.fontSize} ${cs.fontFamily}`;
    const cw = ctx?.measureText('M').width || 7.8;
    const y = e.clientY - rect.top + el.scrollTop - parseFloat(cs.paddingTop);
    const x = e.clientX - rect.left + el.scrollLeft - parseFloat(cs.paddingLeft);
    const line = Math.max(1, Math.min(lines.length + 1, Math.floor(y / lh) + 1));
    const text = lines[line - 1] ?? '';
    const col = Math.max(0, Math.min(text.length, Math.round(x / cw)));
    const offset = lines.slice(0, line - 1).reduce((a, l) => a + l.length + 1, 0) + col;
    return { line, offset: Math.min(offset, value.length) };
  };

  const accepts = (e: DragEvent) => !!dropMime && e.dataTransfer.types.includes(dropMime);
  const onDragOver = (e: DragEvent) => {
    if (!accepts(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    const l = pointAt(e).line;
    if (l !== dropLine) setDropLine(l);
  };
  const onDrop = (e: DragEvent) => {
    if (!accepts(e)) return;
    e.preventDefault();
    setDropLine(null);
    onDropData?.(e.dataTransfer.getData(dropMime!), pointAt(e));
  };

  const syncScroll = () => {
    const el = area.current;
    if (!el) return;
    if (layer.current) layer.current.style.transform = `translate(${-el.scrollLeft}px, ${-el.scrollTop}px)`;
    if (gutter.current) gutter.current.style.transform = `translateY(${-el.scrollTop}px)`;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Tab') return;
    // Tab inserisce due spazi (YAML non ammette tabulazioni per l'indentazione).
    e.preventDefault();
    const el = e.currentTarget;
    const { selectionStart: s, selectionEnd: en } = el;
    onChange(value.slice(0, s) + '  ' + value.slice(en));
    requestAnimationFrame(() => el.setSelectionRange(s + 2, s + 2));
  };

  return (
    <div className={styles.editor}>
      <div className={styles.gutterViewport} aria-hidden="true">
        <div ref={gutter} className={styles.gutter}>
          {lines.map((_, i) => {
            const ds = byLine.get(i + 1);
            const sev = ds?.some((d) => d.severity === 'error') ? 'error' : ds?.length ? 'warning' : '';
            return (
              <div key={i} className={`${styles.lineNo} ${sev ? styles[sev] : ''}`} title={ds?.map((d) => d.message).join('\n')}>
                {i + 1}
              </div>
            );
          })}
        </div>
      </div>
      <div className={styles.body} onDragOver={onDragOver} onDragLeave={() => setDropLine(null)} onDrop={onDrop}>
        {dropLine !== null && (
          <div className={styles.dropLine} style={{ top: `calc(10px + ${dropLine - 1} * var(--code-line) - ${area.current?.scrollTop ?? 0}px)` }} aria-hidden="true" />
        )}
        <pre ref={layer} className={styles.layer} aria-hidden="true">
          {lines.map((l, i) => {
            const ds = byLine.get(i + 1);
            const sev = ds?.some((d) => d.severity === 'error') ? styles.lineError : ds?.length ? styles.lineWarning : '';
            return (
              <div key={i} className={`${styles.line} ${sev}`}>
                {highlight(l)}
                {'\n'}
              </div>
            );
          })}
        </pre>
        <textarea
          ref={area}
          className={styles.input}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onScroll={syncScroll}
          onKeyDown={onKeyDown}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          wrap="off"
          aria-label="Regola YAML"
        />
      </div>
    </div>
  );
});
