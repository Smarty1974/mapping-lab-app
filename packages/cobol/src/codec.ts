import { CODE_PAGES } from './codepages';
import type { Field, Layout } from './copybook';
import { formatDecimal, intDigits, parseDecimal, rescale, type Scaled } from './decimal';
import { picDigits } from './pic';
import { web } from './web';

export type Value = string | number | boolean | null;

export interface HostOptions {
  /**
   * Code page: EBCDIC (cp037, cp1140, cp280, cp1144, cp500, cp273) per i dataset scaricati in binario dal
   * mainframe; latin1 (ASCII), cp1252 o utf-8 per i file di testo (trasferiti in modalità testo o creati su PC).
   */
  encoding?: string;
  /**
   * Record a lunghezza fissa (RECFM=F/FB), variabile con RDW (RECFM=V/VB), oppure una riga di testo per
   * record (lines: i caratteri di a capo separano i record, le righe corte si completano con spazi).
   */
  record?: 'fixed' | 'variable' | 'lines';
  /** COMP-1/COMP-2: virgola mobile esadecimale IBM (z/OS) o IEEE 754. */
  float?: 'ibm' | 'ieee';
  /** In scrittura: decimali in eccesso troncati (MOVE) o arrotondati (ROUNDED). */
  rounding?: 'truncate' | 'round';
  /** In lettura: i numeri DISPLAY (zoned) restano testo con tutte le cifre ("00123", "-001.20"). */
  displayAsText?: boolean;
}

const ALIASES: Record<string, string> = {
  ascii: 'latin1',
  'us-ascii': 'latin1',
  'iso-8859-1': 'latin1',
  'iso8859-1': 'latin1',
  'latin-1': 'latin1',
  'windows-1252': 'cp1252',
  'win-1252': 'cp1252',
  ansi: 'cp1252',
  'utf-8': 'utf-8',
  utf8: 'utf-8',
};

/**
 * Nome normalizzato di una code page: "IBM-037" → cp037, "ascii" → latin1, "UTF8" → utf-8.
 * Restituisce undefined se non è supportata.
 */
export function normalizeEncoding(name: string): string | undefined {
  const n = name.trim().toLowerCase();
  if (ALIASES[n]) return ALIASES[n];
  const cp = n.replace(/^(ibm|cp|ccsid)[-_ ]?0*/, 'cp');
  if (CODE_PAGES[cp]) return cp;
  return CODE_PAGES[n] ? n : undefined;
}

export const SUPPORTED_ENCODINGS = [...Object.keys(CODE_PAGES), 'utf-8'];

/** Le code page EBCDIC hanno lo spazio a 0x40; quelle ASCII a 0x20. */
export function isEbcdic(name = 'cp037'): boolean {
  return codePage(name).ebcdic;
}

/** UTF-8: il testo del file è UTF-8, i campi si leggono carattere per carattere (come Windows-1252). */
const isUtf8 = (opts: HostOptions) => normalizeEncoding(opts.encoding ?? 'cp037') === 'utf-8';

export class CodePage {
  readonly decodeTable: string;
  readonly encodeMap = new Map<string, number>();
  readonly ebcdic: boolean;
  /** Byte dello spazio: riempie i campi alfanumerici e i record. */
  readonly space: number;
  constructor(readonly name: string) {
    const norm = normalizeEncoding(name);
    const t = norm === 'utf-8' ? CODE_PAGES.cp1252 : norm ? CODE_PAGES[norm] : undefined;
    if (!t) throw new Error(`code page ${name} non supportata (disponibili: ${SUPPORTED_ENCODINGS.join(', ')})`);
    this.decodeTable = t;
    for (let b = 255; b >= 0; b--) this.encodeMap.set(t[b]!, b);
    this.ebcdic = t[0x40] === ' ';
    this.space = this.ebcdic ? 0x40 : 0x20;
  }
  decode(bytes: Uint8Array, from: number, len: number): string {
    let s = '';
    for (let i = from; i < from + len; i++) s += this.decodeTable[bytes[i]!];
    return s;
  }
  byte(ch: string): number | undefined {
    return this.encodeMap.get(ch);
  }
}

const pages = new Map<string, CodePage>();
export function codePage(name = 'cp037'): CodePage {
  let p = pages.get(name.toLowerCase());
  if (!p) {
    p = new CodePage(name);
    pages.set(name.toLowerCase(), p);
  }
  return p;
}

export interface DecodeResult {
  value: Value;
  error?: string;
}

const hex = (bytes: Uint8Array, from: number, len: number) =>
  Array.from(bytes.subarray(from, from + len), (b) => b.toString(16).padStart(2, '0').toUpperCase()).join('');

/** Decodifica un campo da un record. */
export function decodeField(rec: Uint8Array, f: Field, opts: HostOptions = {}): DecodeResult {
  const cp = codePage(opts.encoding);
  const { offset: o, size } = f;
  if (o + size > rec.length) return { value: null, error: 'record troppo corto' };
  try {
    switch (f.usage) {
      case 'float4':
      case 'float8':
        return { value: opts.float === 'ieee' ? readIeee(rec, o, size) : readHfp(rec, o, size) };
      case 'packed':
        return { value: readPacked(rec, f) };
      case 'binary':
        return { value: readBinary(rec, f) };
      default:
        if (!f.pic || f.pic.kind !== 'numeric') {
          const s = cp.decode(rec, o, size).replace(/[\s\u0000]+$/, '');
          return { value: s === '' ? null : s };
        }
        return { value: readZoned(rec, f, cp, opts.displayAsText === true) };
    }
  } catch (e) {
    return { value: null, error: `${e instanceof Error ? e.message : String(e)} (byte ${hex(rec, o, size)})` };
  }
}

function readZoned(rec: Uint8Array, f: Field, cp: CodePage, asText = false): Value {
  const pic = f.pic!;
  let from = f.offset;
  let len = f.size;
  // Campo tutto spazi o tutto low-values: nessun valore.
  if (rec.subarray(from, from + len).every((b) => b === cp.space || b === 0)) return null;
  if (!cp.ebcdic) return readZonedText(rec, f, cp, asText);
  let neg = false;
  if (pic.signed && f.signSeparate) {
    const signByte = f.signLeading ? rec[from]! : rec[from + len - 1]!;
    const ch = cp.decodeTable[signByte];
    if (ch !== '+' && ch !== '-') throw new Error(`segno separato non valido`);
    neg = ch === '-';
    if (f.signLeading) from++;
    len--;
  }
  let digits = '';
  for (let i = 0; i < len; i++) {
    const b = rec[from + i]!;
    const d = b & 0x0f;
    if (d > 9) throw new Error('cifra zoned non valida');
    const signHere = pic.signed && !f.signSeparate && (f.signLeading ? i === 0 : i === len - 1);
    if (signHere) {
      const zone = b >> 4;
      if (zone === 0xd || zone === 0xb) neg = true;
      else if (zone !== 0xc && zone !== 0xf && zone !== 0xa && zone !== 0xe) throw new Error('zona di segno non valida');
    } else if (b >> 4 !== 0xf) throw new Error('zona non numerica');
    digits += d;
  }
  return asText ? zonedText(digits, neg, pic.scale) : formatDecimal({ unscaled: BigInt(digits) * (neg ? -1n : 1n), scale: pic.scale });
}

/**
 * Zoned in un file di testo: cifre "0"–"9"; il segno sovrapposto all'ultima (o prima) cifra è quello che
 * resta dopo la conversione EBCDIC→ASCII del mainframe: "{" "A"–"I" positivi, "}" "J"–"R" negativi.
 * Accettati anche "p"–"y" (negativi nello zoned ASCII di Micro Focus).
 */
function readZonedText(rec: Uint8Array, f: Field, cp: CodePage, asText = false): Value {
  const pic = f.pic!;
  let text = cp.decode(rec, f.offset, f.size);
  let neg = false;
  if (pic.signed && f.signSeparate) {
    const ch = f.signLeading ? text[0]! : text[text.length - 1]!;
    if (ch !== '+' && ch !== '-') throw new Error('segno separato non valido');
    neg = ch === '-';
    text = f.signLeading ? text.slice(1) : text.slice(0, -1);
  }
  let digits = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const signHere = pic.signed && !f.signSeparate && (f.signLeading ? i === 0 : i === text.length - 1);
    if (ch >= '0' && ch <= '9') digits += ch;
    else if (signHere && OVERPUNCH_POS.includes(ch)) digits += OVERPUNCH_POS.indexOf(ch);
    else if (signHere && OVERPUNCH_NEG.includes(ch)) {
      digits += OVERPUNCH_NEG.indexOf(ch);
      neg = true;
    } else if (signHere && ch >= 'p' && ch <= 'y') {
      digits += ch.charCodeAt(0) - 0x70;
      neg = true;
    } else throw new Error(ch === ' ' ? 'spazi in un campo numerico' : `carattere "${ch}" non numerico`);
  }
  return asText ? zonedText(digits, neg, pic.scale) : formatDecimal({ unscaled: BigInt(digits) * (neg ? -1n : 1n), scale: pic.scale });
}

/** Cifre del campo così come sono, con il punto dei decimali e il meno se negativo (display_pic_always_string). */
export function zonedText(digits: string, neg: boolean, scale: number): string {
  const body = scale > 0 ? `${digits.slice(0, digits.length - scale) || '0'}.${digits.slice(-scale).padStart(scale, '0')}` : digits;
  return neg && /[1-9]/.test(digits) ? `-${body}` : body;
}

const OVERPUNCH_POS = '{ABCDEFGHI';
const OVERPUNCH_NEG = '}JKLMNOPQR';

function readPacked(rec: Uint8Array, f: Field): Value {
  const pic = f.pic!;
  let digits = '';
  for (let i = 0; i < f.size; i++) {
    const b = rec[f.offset + i]!;
    const hi = b >> 4;
    const lo = b & 0x0f;
    if (hi > 9) throw new Error('nibble packed non valido');
    digits += hi;
    if (i < f.size - 1) {
      if (lo > 9) throw new Error('nibble packed non valido');
      digits += lo;
    } else {
      if (lo === 0xd || lo === 0xb) return formatDecimal({ unscaled: -BigInt(digits), scale: pic.scale });
      if (lo !== 0xc && lo !== 0xf && lo !== 0xa && lo !== 0xe) throw new Error('segno packed non valido');
      if (lo === 0xf && pic.signed) {
        /* F = senza segno: accettato anche sui campi con segno */
      }
    }
  }
  return formatDecimal({ unscaled: BigInt(digits), scale: pic.scale });
}

function readBinary(rec: Uint8Array, f: Field): Value {
  let v = 0n;
  for (let i = 0; i < f.size; i++) v = (v << 8n) | BigInt(rec[f.offset + i]!);
  if (f.pic?.signed && rec[f.offset]! & 0x80) v -= 1n << BigInt(8 * f.size);
  return formatDecimal({ unscaled: v, scale: f.pic?.scale ?? 0 });
}

/** Virgola mobile esadecimale IBM (HFP): segno, esponente in base 16 con eccesso 64, mantissa 24 o 56 bit. */
function readHfp(rec: Uint8Array, o: number, size: number): number {
  const b0 = rec[o]!;
  let mant = 0n;
  for (let i = 1; i < size; i++) mant = (mant << 8n) | BigInt(rec[o + i]!);
  if (mant === 0n) return 0;
  const exp = (b0 & 0x7f) - 64;
  const bits = (size - 1) * 8;
  const v = Number(mant) * 2 ** (-bits) * 16 ** exp;
  return b0 & 0x80 ? -v : v;
}

function readIeee(rec: Uint8Array, o: number, size: number): number {
  const dv = new DataView(rec.buffer, rec.byteOffset + o, size);
  return size === 4 ? dv.getFloat32(0, false) : dv.getFloat64(0, false);
}

// ───────────────────────── scrittura ─────────────────────────

export class EncodeError extends Error {}

export interface EncodeNote {
  /** Decimali persi per troncamento/arrotondamento, testo accorciato. */
  warning?: string;
}

/** Scrive un valore nel record. Lancia EncodeError se non è rappresentabile (cifre intere in eccesso, testo non numerico, …). */
export function encodeField(rec: Uint8Array, f: Field, value: Value, opts: HostOptions = {}): EncodeNote {
  const cp = codePage(opts.encoding);
  const { offset: o, size } = f;
  if (f.usage === 'float4' || f.usage === 'float8') {
    const n = value === null || value === '' ? 0 : Number(typeof value === 'string' ? value.replace(',', '.') : value);
    if (!Number.isFinite(n)) throw new EncodeError(`${f.name}: "${String(value)}" non è un numero`);
    if (opts.float === 'ieee') {
      const dv = new DataView(rec.buffer, rec.byteOffset + o, size);
      if (size === 4) dv.setFloat32(0, n, false);
      else dv.setFloat64(0, n, false);
    } else writeHfp(rec, o, size, n, f.name);
    return {};
  }
  const pic = f.pic;
  if (!pic || pic.kind !== 'numeric') {
    const s = value === null ? '' : String(value);
    for (let i = 0; i < size; i++) {
      const ch = s[i];
      if (ch === undefined) rec[o + i] = cp.space;
      else {
        const b = cp.byte(ch);
        if (b === undefined) throw new EncodeError(`${f.name}: carattere "${ch}" non presente in ${cp.name}`);
        rec[o + i] = b;
      }
    }
    return s.length > size ? { warning: `${f.name}: testo accorciato a ${size} caratteri` } : {};
  }
  let d: Scaled | null = value === null || value === '' ? { unscaled: 0n, scale: 0 } : parseDecimal(value);
  if (!d) throw new EncodeError(`${f.name}: "${String(value)}" non è un numero per PIC ${pic.text}`);
  const { value: r, lost } = rescale(d, pic.scale, opts.rounding === 'round' ? 'round' : 'truncate');
  d = r;
  if (d.unscaled < 0n && !pic.signed) throw new EncodeError(`${f.name}: ${formatDecimal(d)} è negativo ma PIC ${pic.text} non ha segno`);
  if (intDigits(d) > pic.intDigits) throw new EncodeError(`${f.name}: ${formatDecimal(d)} supera le ${pic.intDigits} cifre intere di PIC ${pic.text}`);
  const neg = d.unscaled < 0n;
  const abs = neg ? -d.unscaled : d.unscaled;
  const digits = abs.toString().padStart(picDigits(pic), '0');
  if (f.usage === 'packed') writePacked(rec, f, digits, neg, pic.signed);
  else if (f.usage === 'binary') writeBinary(rec, f, d.unscaled);
  else writeZoned(rec, f, digits, neg, cp);
  return lost ? { warning: `${f.name}: decimali ${opts.rounding === 'round' ? 'arrotondati' : 'troncati'} a ${pic.scale}` } : {};
}

function writeZoned(rec: Uint8Array, f: Field, digits: string, neg: boolean, cp: CodePage) {
  const pic = f.pic!;
  let o = f.offset;
  let len = f.size;
  if (pic.signed && f.signSeparate) {
    const sign = cp.byte(neg ? '-' : '+')!;
    if (f.signLeading) {
      rec[o] = sign;
      o++;
    } else rec[o + len - 1] = sign;
    len--;
  }
  for (let i = 0; i < len; i++) {
    const d = Number(digits[i]);
    const signHere = pic.signed && !f.signSeparate && (f.signLeading ? i === 0 : i === len - 1);
    if (!cp.ebcdic) {
      // Testo: cifra, oppure segno sovrapposto come dopo la conversione dal mainframe ({A–I positivi, }J–R negativi).
      rec[o + i] = (signHere ? (neg ? OVERPUNCH_NEG : OVERPUNCH_POS)[d]! : String(d)).charCodeAt(0);
      continue;
    }
    const zone = signHere ? (neg ? 0xd : 0xc) : 0xf;
    rec[o + i] = (zone << 4) | d;
  }
}

function writePacked(rec: Uint8Array, f: Field, digits: string, neg: boolean, signed: boolean) {
  const nibbles = f.size * 2 - 1;
  const ds = digits.padStart(nibbles, '0');
  const sign = signed ? (neg ? 0xd : 0xc) : 0xf;
  for (let i = 0; i < f.size; i++) {
    const hi = Number(ds[i * 2]);
    const lo = i === f.size - 1 ? sign : Number(ds[i * 2 + 1]);
    rec[f.offset + i] = (hi << 4) | lo;
  }
}

function writeBinary(rec: Uint8Array, f: Field, v: bigint) {
  const bits = BigInt(8 * f.size);
  let u = v < 0n ? (1n << bits) + v : v;
  for (let i = f.size - 1; i >= 0; i--) {
    rec[f.offset + i] = Number(u & 0xffn);
    u >>= 8n;
  }
}

function writeHfp(rec: Uint8Array, o: number, size: number, n: number, name: string) {
  rec.fill(0, o, o + size);
  if (n === 0) return;
  const neg = n < 0;
  let a = Math.abs(n);
  let e = 0;
  while (a >= 1) {
    a /= 16;
    e++;
  }
  while (a < 1 / 16) {
    a *= 16;
    e--;
  }
  const bits = (size - 1) * 8;
  let mant = BigInt(Math.round(a * 2 ** bits));
  if (mant >> BigInt(bits)) {
    // l'arrotondamento ha portato la mantissa a 1.0
    mant >>= 4n;
    e++;
  }
  if (e + 64 < 0 || e + 64 > 127) throw new EncodeError(`${name}: ${n} fuori dall'intervallo della virgola mobile IBM`);
  rec[o] = (neg ? 0x80 : 0) | (e + 64);
  for (let i = size - 1; i >= 1; i--) {
    rec[o + i] = Number(mant & 0xffn);
    mant >>= 8n;
  }
}

// ───────────────────────── dataset ─────────────────────────

export interface DecodedDataset {
  columns: string[];
  rows: Record<string, Value>[];
  warnings: string[];
  /** Errori per riga e campo: il valore è stato messo a null. */
  errors: { row: number; column: string; message: string }[];
  recordLength: number;
  records: number;
}

/** Divide i byte in record (fissi o con RDW). */
export function splitRecords(bytes: Uint8Array, layout: Layout, opts: HostOptions = {}): { records: Uint8Array[]; warnings: string[] } {
  const warnings: string[] = [];
  const records: Uint8Array[] = [];
  if (opts.record === 'lines') return splitLines(bytes, layout, opts);
  if (opts.record === 'variable') {
    let p = 0;
    while (p + 4 <= bytes.length) {
      const len = (bytes[p]! << 8) | bytes[p + 1]!;
      if (len < 4 || p + len > bytes.length) {
        warnings.push(`RDW non valido all'offset ${p}: lettura interrotta`);
        break;
      }
      records.push(bytes.subarray(p + 4, p + len));
      p += len;
    }
    if (p < bytes.length && !warnings.length) warnings.push(`${bytes.length - p} byte finali ignorati`);
  } else {
    const L = layout.recordLength;
    if (L <= 0) return { records, warnings: ['lunghezza record nulla'] };
    const n = Math.floor(bytes.length / L);
    for (let i = 0; i < n; i++) records.push(bytes.subarray(i * L, (i + 1) * L));
    const rest = bytes.length % L;
    const text = looksLikeText(bytes);
    const ebcdic = isEbcdic(opts.encoding);
    if (text && ebcdic) {
      warnings.push(
        `il file è testo ${text.crlf ? 'Windows (righe con CR LF)' : 'ASCII (una riga per record)'}, non un dataset EBCDIC: ` +
          'nella sorgente usa encoding: latin1 (oppure utf-8 / cp1252) e record: lines — oppure scarica il dataset dal mainframe in binario',
      );
    } else if (text) {
      warnings.push('il file ha un a capo dopo ogni record: nella sorgente usa record: lines');
    } else if (rest) {
      const withNl = bytes.length % (L + 1) === 0 && [0x15, 0x25, 0x0a].includes(bytes[L]!);
      warnings.push(
        withNl
          ? `il file sembra avere un a capo dopo ogni record (${L + 1} byte): è stato trasferito in modalità testo? Va trasferito in binario, oppure usa record: lines`
          : `${rest} byte finali non formano un record completo da ${L} byte: ignorati`,
      );
    }
  }
  return { records, warnings };
}

/** Il file è testo con un a capo (LF o CR LF) per riga? Serve a spiegare perché un dataset "EBCDIC" non si legge. */
function looksLikeText(bytes: Uint8Array): { crlf: boolean } | null {
  const sample = bytes.subarray(0, 4096);
  let lf = 0;
  let cr = 0;
  let printable = 0;
  for (const b of sample) {
    if (b === 0x0a) lf++;
    else if (b === 0x0d) cr++;
    else if (b >= 0x20 && b < 0x7f) printable++;
  }
  if (!lf || printable < (sample.length - lf - cr) * 0.95) return null;
  return { crlf: cr >= lf * 0.9 };
}

/** Record su righe di testo: a capo LF (con o senza CR) o, in EBCDIC, NL 0x15 / LF 0x25. */
function splitLines(bytes: Uint8Array, layout: Layout, opts: HostOptions): { records: Uint8Array[]; warnings: string[] } {
  const cp = codePage(opts.encoding);
  const L = layout.recordLength;
  let lines: Uint8Array[] = [];
  let unknown = 0;
  if (isUtf8(opts)) {
    // UTF-8: le posizioni del tracciato sono caratteri; ogni carattere diventa un byte Windows-1252.
    const text = new web.TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
    lines = text.split(/\r?\n/).map((line: string) =>
      Uint8Array.from(line, (ch: string) => {
        const b = cp.byte(ch);
        if (b === undefined) unknown++;
        return b ?? 0x3f;
      }),
    );
  } else {
    const seps = cp.ebcdic ? [0x15, 0x25] : [0x0a];
    let start = 0;
    for (let i = 0; i <= bytes.length; i++) {
      if (i === bytes.length || seps.includes(bytes[i]!)) {
        let end = i;
        if (!cp.ebcdic && end > start && bytes[end - 1] === 0x0d) end--;
        lines.push(bytes.subarray(start, end));
        start = i + 1;
      }
    }
  }
  while (lines.length && lines[lines.length - 1]!.length === 0) lines.pop();
  let short = 0;
  let long = 0;
  let shortest = L;
  const records = lines.map((line) => {
    if (line.length === L) return line;
    shortest = Math.min(shortest, line.length);
    const rec = new Uint8Array(L).fill(cp.space);
    rec.set(line.subarray(0, L));
    if (line.length < L) short++;
    else long++;
    return rec;
  });
  const warnings: string[] = [];
  if (short)
    warnings.push(
      `${short} righe più corte di ${L} caratteri (la più corta: ${shortest}): completate con spazi` +
        (L - shortest <= 50 ? ' — normale se chi ha scritto il file toglie gli spazi in fondo alla riga' : ''),
    );
  if (unknown) warnings.push(`${unknown} caratteri non rappresentabili sostituiti con "?"`);
  if (long) warnings.push(`${long} righe più lunghe di ${L} caratteri: tagliate (il tracciato è giusto?)`);
  if (layout.fields.some((f) => f.usage !== 'display'))
    warnings.push('il tracciato ha campi COMP, COMP-3 o COMP-1/2: in un file a righe di testo i loro byte possono contenere un a capo e spezzare i record');
  return { records, warnings };
}

export function columnsOf(layout: Layout): string[] {
  return layout.fields.filter((f) => !f.filler).map((f) => f.column);
}

/** Decodifica un intero dataset host in righe (colonna → valore). */
export function decodeDataset(bytes: Uint8Array, layout: Layout, opts: HostOptions = {}): DecodedDataset {
  const { records, warnings } = splitRecords(bytes, layout, opts);
  const fields = layout.fields.filter((f) => !f.filler);
  const errors: DecodedDataset['errors'] = [];
  const rows = records.map((rec, r) => {
    const row: Record<string, Value> = {};
    for (const f of fields) {
      const d = decodeField(rec, f, opts);
      row[f.column] = d.value;
      if (d.error) errors.push({ row: r + 1, column: f.column, message: d.error });
    }
    return row;
  });
  return { columns: fields.map((f) => f.column), rows, warnings: [...layout.warnings, ...warnings], errors, recordLength: layout.recordLength, records: records.length };
}

export interface EncodedDataset {
  bytes: Uint8Array;
  records: number;
  /** Righe non scritte perché un campo non è rappresentabile. */
  errors: { row: number; messages: string[] }[];
  warnings: string[];
  /** Colonne della riga che non hanno un campo nel copybook (non scritte). */
  unmapped: string[];
  /** Campi del copybook senza colonna nella riga (scritti a spazi/zeri). */
  missing: string[];
}

const key = (s: string) => s.toUpperCase().replace(/-/g, '_');

/** Codifica righe nel tracciato. Le colonne si abbinano ai campi per nome (maiuscole/minuscole e -/_ indifferenti). */
export function encodeDataset(rows: Record<string, Value>[], layout: Layout, opts: HostOptions = {}): EncodedDataset {
  const writable = layout.fields.filter((f) => !f.redefines);
  const rowCols = new Set(rows.flatMap((r) => Object.keys(r)));
  const colByKey = new Map([...rowCols].map((c) => [key(c), c]));
  const missing = writable.filter((f) => !f.filler && !colByKey.has(key(f.column))).map((f) => f.column);
  const fieldKeys = new Set(layout.fields.map((f) => key(f.column)));
  const unmapped = [...rowCols].filter((c) => !fieldKeys.has(key(c)));
  const out: Uint8Array[] = [];
  const errors: EncodedDataset['errors'] = [];
  const warnings = new Map<string, number>();
  const cp = codePage(opts.encoding);
  const space = cp.space;
  rows.forEach((row, r) => {
    const rec = new Uint8Array(layout.recordLength).fill(space);
    const messages: string[] = [];
    for (const f of writable) {
      const col = f.filler ? undefined : colByKey.get(key(f.column));
      const value = col === undefined ? null : (row[col] ?? null);
      try {
        const note = encodeField(rec, f, value, opts);
        if (note.warning) warnings.set(note.warning, (warnings.get(note.warning) ?? 0) + 1);
      } catch (e) {
        messages.push(e instanceof Error ? e.message : String(e));
      }
    }
    if (messages.length) errors.push({ row: r, messages });
    else out.push(rec);
  });
  if (opts.record === 'lines') {
    // Una riga per record, con a capo alla fine di ognuna (LF; NL 0x15 per le code page EBCDIC).
    let bytes: Uint8Array;
    if (isUtf8(opts)) bytes = new web.TextEncoder().encode(out.map((rec) => cp.decode(rec, 0, rec.length) + '\n').join(''));
    else {
      const nl = cp.ebcdic ? 0x15 : 0x0a;
      bytes = new Uint8Array(out.reduce((a, r) => a + r.length + 1, 0));
      let q = 0;
      for (const rec of out) {
        bytes.set(rec, q);
        q += rec.length;
        bytes[q++] = nl;
      }
    }
    return { bytes, records: out.length, errors, warnings: [...warnings].map(([w, n]) => (n > 1 ? `${w} (${n} righe)` : w)), unmapped, missing };
  }
  const parts = opts.record === 'variable'
    ? out.map((rec) => {
        const v = new Uint8Array(rec.length + 4);
        v[0] = (rec.length + 4) >> 8;
        v[1] = (rec.length + 4) & 0xff;
        v.set(rec, 4);
        return v;
      })
    : out;
  const bytes = new Uint8Array(parts.reduce((a, b) => a + b.length, 0));
  let p = 0;
  for (const part of parts) {
    bytes.set(part, p);
    p += part.length;
  }
  return {
    bytes,
    records: out.length,
    errors,
    warnings: [...warnings].map(([w, n]) => (n > 1 ? `${w} (${n} righe)` : w)),
    unmapped,
    missing,
  };
}

export interface FieldInspection {
  field: Field;
  hex: string;
  value: Value;
  error?: string;
}

/** Vista di un record: per ogni campo posizione, byte in esadecimale e valore decodificato. */
export function inspectRecord(record: Uint8Array, layout: Layout, opts: HostOptions = {}): FieldInspection[] {
  return layout.fields.map((f) => {
    const d = f.filler ? { value: null } : decodeField(record, f, opts);
    return { field: f, hex: hex(record, f.offset, Math.min(f.size, Math.max(0, record.length - f.offset))), value: d.value, error: (d as DecodeResult).error };
  });
}

// ───────────────────────── base64 ─────────────────────────

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    s += B64[a >> 2]! + B64[((a & 3) << 4) | ((b ?? 0) >> 4)]! + (b === undefined ? '=' : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]!) + (c === undefined ? '=' : B64[c & 63]!);
  }
  return s;
}

export function fromBase64(s: string): Uint8Array {
  const clean = s.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const n = [0, 1, 2, 3].map((k) => (i + k < clean.length ? B64.indexOf(clean[i + k]!) : 0));
    const v = (n[0]! << 18) | (n[1]! << 12) | (n[2]! << 6) | n[3]!;
    if (p < out.length) out[p++] = (v >> 16) & 255;
    if (p < out.length && i + 2 < clean.length) out[p++] = (v >> 8) & 255;
    if (p < out.length && i + 3 < clean.length) out[p++] = v & 255;
  }
  return out.subarray(0, p);
}

export { hex as toHex };
