import { codePage, decodeField, splitRecords, type HostOptions } from './codec';
import type { Field, Layout } from './copybook';
import { parseDecimal, rescale } from './decimal';
import { picDigits } from './pic';
import { web } from './web';

/**
 * Versione testo di un dataset host, da aprire su PC.
 *
 * Il dataset originale (EBCDIC, COMP, COMP-3, COMP-1/2) resta quello da dare al mainframe: va trasferito in
 * binario, byte per byte. La versione testo è un'altra cosa: un record per riga, tutti i campi in DISPLAY
 * (come fa una conversione EBCDIC→ASCII su un tracciato senza campi binari) e il suo copybook, con cui il
 * file si rilegge in un programma COBOL su PC o nel laboratorio (encoding utf-8 o cp1252, record: lines).
 *
 * Regole per campo:
 *  - alfanumerici: il testo decodificato dalla code page, stessa lunghezza; i caratteri di controllo
 *    (low-values, a capo…) diventano spazi;
 *  - numerici DISPLAY, COMP, COMP-3: cifre in chiaro con gli zeri davanti, virgola implicita (V) come
 *    nel tracciato e, se il campo ha segno, segno separato in testa ("+"/"-"): SIGN LEADING SEPARATE;
 *  - COMP-1 / COMP-2: notazione esponenziale a larghezza fissa (PIC X(15) / X(24) nel copybook testo);
 *  - campi in REDEFINES: non scritti (occupano gli stessi byte dei campi ridefiniti).
 */
export interface TextExportOptions {
  /** Code page del file testo: utf-8 (default) o cp1252/latin1 (un byte per carattere). */
  charset?: 'utf-8' | 'cp1252' | 'latin1';
  /** Fine riga: LF (default) o CR LF. */
  newline?: 'lf' | 'crlf';
}

export interface TextExport {
  /** Byte del file testo. */
  bytes: Uint8Array;
  /** Testo (per l'anteprima). */
  text: string;
  /** Copybook del file testo. */
  copybook: string;
  /** Caratteri per riga. */
  recordLength: number;
  records: number;
  warnings: string[];
}

interface TextField {
  field: Field;
  width: number;
  /** Riga del copybook testo. */
  pic: string;
  render(rec: Uint8Array): { text: string; problem?: string };
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

function textFields(layout: Layout, opts: HostOptions): TextField[] {
  const cp = codePage(opts.encoding);
  return layout.fields
    .filter((f) => !f.redefines)
    .map((f): TextField => {
      if (f.usage === 'float4' || f.usage === 'float8') {
        const decimals = f.usage === 'float4' ? 7 : 16;
        const width = decimals + 8; // segno, cifra, punto, decimali, E, segno, 3 cifre
        return {
          field: f,
          width,
          pic: `PIC X(${width})`,
          render(rec) {
            const d = decodeField(rec, f, opts);
            if (d.error || typeof d.value !== 'number') return { text: ' '.repeat(width), problem: d.error };
            const [m, e] = d.value.toExponential(decimals).split('e') as [string, string];
            const exp = `${e.startsWith('-') ? '-' : '+'}${e.replace(/^[+-]/, '').padStart(3, '0')}`;
            return { text: `${m.startsWith('-') ? '' : '+'}${m}E${exp}`.padStart(width) };
          },
        };
      }
      const numeric = f.pic?.kind === 'numeric';
      if (!numeric) {
        // Alfanumerico (o editato): il testo così com'è. Un FILLER binario diventa spazi.
        const width = f.usage === 'display' ? f.size : f.pic ? f.pic.length : f.size;
        return {
          field: f,
          width,
          pic: `PIC X(${width})`,
          render(rec) {
            if (f.usage !== 'display') return { text: ' '.repeat(width) };
            const raw = cp.decode(rec, f.offset, Math.min(f.size, Math.max(0, rec.length - f.offset))).padEnd(width);
            const text = raw.replace(CONTROL, ' ');
            return { text, problem: text !== raw && !f.filler ? 'caratteri di controllo sostituiti con spazi' : undefined };
          },
        };
      }
      const pic = f.pic!;
      const digits = picDigits(pic);
      const width = digits + (pic.signed ? 1 : 0);
      const int = pic.intDigits ? `9(${pic.intDigits})` : '';
      const dec = pic.scale ? `V9(${pic.scale})` : '';
      return {
        field: f,
        width,
        pic: `PIC ${pic.signed ? 'S' : ''}${int}${dec}${pic.signed ? ' SIGN LEADING SEPARATE' : ''}`,
        render(rec) {
          const d = f.filler ? { value: null } : decodeField(rec, f, opts);
          if ('error' in d && d.error) return { text: '*'.repeat(width), problem: d.error };
          if (d.value === null) return { text: ' '.repeat(width) };
          const n = parseDecimal(d.value);
          if (!n) return { text: '*'.repeat(width), problem: `valore "${String(d.value)}" non numerico` };
          const { value } = rescale(n, pic.scale);
          const neg = value.unscaled < 0n;
          const abs = (neg ? -value.unscaled : value.unscaled).toString();
          if (abs.length > digits) return { text: '*'.repeat(width), problem: `${abs.length} cifre in un campo da ${digits}` };
          if (neg && !pic.signed) return { text: '*'.repeat(width), problem: 'valore negativo in un campo senza segno' };
          return { text: (pic.signed ? (neg ? '-' : '+') : '') + abs.padStart(digits, '0') };
        },
      };
    });
}

/** Copybook del file testo: stessi nomi, tutti i campi DISPLAY, un livello 05 per campo (OCCURS espansi). */
export function textCopybook(layout: Layout, opts: HostOptions = {}, source?: string): string {
  const fields = textFields(layout, opts);
  const len = fields.reduce((a, f) => a + f.width, 0);
  const lines = [
    `      * Versione testo di ${layout.name}${source ? ` (${source})` : ''}: un record per riga, ${len} caratteri.`,
    '      * Tutti i campi in DISPLAY; numerici con segno: segno separato in testa.',
    `       01  ${layout.name}-TXT.`,
  ];
  for (const t of fields) {
    const name = t.field.filler ? 'FILLER' : t.field.column.replace(/_/g, '-');
    const note = t.field.usage === 'packed' ? 'COMP-3' : t.field.usage === 'binary' ? 'COMP' : t.field.usage === 'float4' ? 'COMP-1' : t.field.usage === 'float8' ? 'COMP-2' : '';
    if (note) lines.push(`      * ${t.field.name}: ${note} nel dataset host${note.startsWith('COMP-1') || note.startsWith('COMP-2') ? ', qui in notazione esponenziale' : ''}`);
    // Area B fino a colonna 72: il segno separato va a capo se la riga non ci sta.
    const [pic, sign] = t.pic.split(' SIGN ') as [string, string | undefined];
    const head = `           05  ${name.padEnd(28)} ${pic}`;
    const one = sign ? `${head} SIGN ${sign}.` : `${head}.`;
    if (one.length <= 72) lines.push(one);
    else if (head.length <= 72) lines.push(head, `                   SIGN ${sign}.`);
    else lines.push(`           05  ${name}`, `                   ${pic}${sign ? '' : '.'}`, ...(sign ? [`                   SIGN ${sign}.`] : []));
  }
  return lines.join('\n') + '\n';
}

/** Converte un dataset host nella sua versione testo (vedi sopra). */
export function hostToText(bytes: Uint8Array, layout: Layout, opts: HostOptions = {}, textOpts: TextExportOptions = {}, source?: string): TextExport {
  const fields = textFields(layout, opts);
  const { records, warnings } = splitRecords(bytes, layout, opts);
  const problems = new Map<string, { count: number; first: number }>();
  const lines = records.map((rec, r) => {
    let line = '';
    for (const t of fields) {
      const out = t.render(rec);
      line += out.text;
      if (out.problem) {
        const k = `${t.field.column}: ${out.problem}`;
        const p = problems.get(k);
        if (p) p.count++;
        else problems.set(k, { count: 1, first: r + 1 });
      }
    }
    return line;
  });
  for (const [k, p] of problems) warnings.push(`${k} (${p.count} record, il primo è il ${p.first})${k.includes('cifre') || k.includes('non') ? ': scritto con asterischi' : ''}`);
  const nl = textOpts.newline === 'crlf' ? '\r\n' : '\n';
  const text = lines.map((l) => l + nl).join('');
  const charset = textOpts.charset ?? 'utf-8';
  let out: Uint8Array;
  if (charset === 'utf-8') out = new web.TextEncoder().encode(text);
  else {
    const cp = codePage(charset);
    let lost = 0;
    out = Uint8Array.from(text, (ch) => {
      const b = cp.byte(ch);
      if (b === undefined) lost++;
      return b ?? 0x3f;
    });
    if (lost) warnings.push(`${lost} caratteri non rappresentabili in ${charset} sostituiti con "?" (usa UTF-8)`);
  }
  return { bytes: out, text, copybook: textCopybook(layout, opts, source), recordLength: fields.reduce((a, f) => a + f.width, 0), records: records.length, warnings };
}
