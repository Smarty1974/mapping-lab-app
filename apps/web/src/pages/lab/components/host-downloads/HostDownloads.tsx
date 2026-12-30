import { useEffect, useRef, useState } from 'react';
import { hostToText, isEbcdic, textCopybook, type HostOptions, type Layout } from '@mapping-lab/cobol';
import styles from './HostDownloads.module.css';

export interface HostDownloadsProps {
  /** Byte del dataset così come li legge o li scrive il COBOL. */
  bytes: Uint8Array;
  layout: Layout | null;
  options: HostOptions;
  /** Nome del file senza estensione (target o sorgente). */
  name: string;
  /** Nome del copybook, per l'intestazione del copybook testo. */
  copybook?: string;
}

/** Scarica i byte così come sono (nessuna conversione: un dataset EBCDIC resta EBCDIC). */
export function downloadBytes(bytes: Uint8Array, name: string, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  URL.revokeObjectURL(url);
}

type TextKind = 'utf-8' | 'cp1252';

/** Il dataset host com'è (byte esatti) e la sua versione testo da aprire su PC, con il copybook del testo. */
export function HostDownloads({ bytes, layout, options, name, copybook }: HostDownloadsProps) {
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  const ebcdic = isEbcdic(options.encoding ?? 'cp037');
  const lines = options.record === 'lines';
  // Il file per il COBOL: in EBCDIC è sempre binario (.dat), anche a righe (a capo NL 0x15); in ASCII a righe è testo.
  const ext = !ebcdic && lines ? 'txt' : 'dat';
  const rawLabel = ebcdic ? `.dat EBCDIC (${options.encoding ?? 'cp037'})` : `.${ext} ${options.encoding ?? ''}`.trim();
  const rawTitle = ebcdic
    ? 'Byte esatti del dataset EBCDIC, con COMP e COMP-3 come li scrive il COBOL. Per il mainframe va trasferito in BINARIO (FTP binary, IND$FILE senza ASCII/CRLF): un trasferimento in modalità testo lo rovina.'
    : 'Byte esatti del file, come li legge il programma COBOL.';

  const downloadText = (kind: TextKind) => {
    if (!layout) return;
    const t = hostToText(bytes, layout, options, kind === 'utf-8' ? { charset: 'utf-8', newline: 'lf' } : { charset: 'cp1252', newline: 'crlf' }, copybook);
    downloadBytes(t.bytes, `${name}.testo.txt`, `text/plain;charset=${kind === 'utf-8' ? 'utf-8' : 'windows-1252'}`);
    setNotes(t.warnings);
    setOpen(false);
  };
  const downloadCopybook = () => {
    if (!layout) return;
    downloadBytes(new TextEncoder().encode(textCopybook(layout, options, copybook)), `${name}.testo.cpy`, 'text/plain;charset=utf-8');
    setOpen(false);
  };

  return (
    <div className={styles.wrap} ref={ref}>
      <button type="button" className={styles.btn} disabled={!bytes.length} onClick={() => downloadBytes(bytes, `${name}.${ext}`)} title={rawTitle}>
        Scarica {rawLabel}
      </button>
      <button type="button" className={styles.btn} disabled={!bytes.length || !layout} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} title="Versione testo da aprire su PC: un record per riga, tutti i campi in chiaro">
        Testo ▾
      </button>
      {open && (
        <div className={styles.menu} role="menu">
          <button type="button" role="menuitem" onClick={() => downloadText('utf-8')}>
            <strong>Testo UTF-8</strong>
            <span>un record per riga (LF), COMP e COMP-3 in cifre, segno separato in testa</span>
          </button>
          <button type="button" role="menuitem" onClick={() => downloadText('cp1252')}>
            <strong>Testo Windows (CP1252, CR LF)</strong>
            <span>come sopra, un byte per carattere: posizioni = byte</span>
          </button>
          <button type="button" role="menuitem" onClick={downloadCopybook}>
            <strong>Copybook del testo (.cpy)</strong>
            <span>tutti i campi DISPLAY: rilegge il file testo (record: lines)</span>
          </button>
          {ebcdic && <p className={styles.hint}>Il file per il mainframe resta il .dat EBCDIC: il testo serve solo da consultare su PC.</p>}
        </div>
      )}
      {notes.length > 0 && (
        <span className={styles.notes} title={notes.join('\n')}>
          ⚠ {notes.length} avvisi nel testo
        </span>
      )}
    </div>
  );
}
