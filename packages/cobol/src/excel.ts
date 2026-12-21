/**
 * Da tracciati record descritti in Excel (un tracciato per foglio) a copybook COBOL.
 *
 * Il foglio tipico ha una riga di titolo e poi una riga per campo:
 *   nome | tipo (CHAR, DECIMAL, COMP-3…) | lunghezza ("5", "15 (10,5)") | valori/default | descrizione
 * e in fondo, facoltativa, la lunghezza totale del record. Se c'è una riga di intestazione
 * (Campo, Tipo, Lunghezza, Decimali, PIC, Descrizione…) le colonne si prendono da lì.
 */
import { CopybookParseError, parseCopybook } from './copybook';
import type { CellValue, Sheet } from './xlsx';

export interface ExcelImportOptions {
  /** Numerici DISPLAY con segno (S9, segno sovrapposto) invece che senza segno. Default false. */
  signedDisplay?: boolean;
  /** Nome del file, per il commento in testa al copybook. */
  fileName?: string;
}

export interface ExcelTracciato {
  sheet: string;
  /** Titolo trovato nel foglio (o il nome del foglio). */
  title: string;
  /** Nome proposto per la libreria, es. TRACCIATO_DEROGHE.cpy. */
  name: string;
  /** Testo del copybook generato. */
  text: string;
  fields: number;
  /** Lunghezza calcolata dal copybook generato. */
  recordLength: number;
  /** Lunghezza totale dichiarata nel foglio, se presente. */
  declaredLength?: number;
  warnings: string[];
  /** Errore se il copybook generato non è valido (non dovrebbe capitare). */
  error?: string;
}

type Role = 'level' | 'name' | 'type' | 'length' | 'decimals' | 'pic' | 'values' | 'description';

const HEADER: [Role, RegExp][] = [
  ['level', /^(liv(ello)?|level|lv)$/],
  ['name', /^(campo|nome( campo)?|field( name)?|name|nome colonna|colonna|dato)$/],
  ['type', /^(tipo( dato)?|type|formato|data type|usage)$/],
  ['length', /^(lungh(ezza)?\.?|lung\.?|length|len|byte|bytes|dimensione|size|lunghezza \(byte\))$/],
  ['decimals', /^(dec(imali)?\.?|decimals|scale|scala|n\.? ?dec)$/],
  ['pic', /^(pic|picture|formato cobol|cobol)$/],
  ['values', /^(valori|valore|default|dominio|values|valori ammessi)$/],
  ['description', /^(descrizione|desc\.?|note|description|significato)$/],
];

const COBOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_\- ]*$/;

const str = (v: CellValue | undefined) => (v === null || v === undefined ? '' : String(v)).replace(/\s+/g, ' ').trim();

function headerRoles(row: CellValue[]): Map<Role, number> | null {
  const roles = new Map<Role, number>();
  row.forEach((c, i) => {
    const t = str(c).toLowerCase();
    if (!t) return;
    for (const [role, re] of HEADER) if (re.test(t) && !roles.has(role)) roles.set(role, i);
  });
  return roles.has('name') && (roles.has('type') || roles.has('length') || roles.has('pic')) ? roles : null;
}

const DEFAULT_ROLES = new Map<Role, number>([
  ['name', 0],
  ['type', 1],
  ['length', 2],
  ['values', 3],
  ['description', 4],
]);

interface Len {
  bytes?: number;
  int?: number;
  dec?: number;
}

/** "5", "15 (10,5)", "15(5,5)", "(7,2)", "7,2", "9.2" → byte, cifre intere, decimali. */
function parseLength(v: CellValue | undefined, decimals: CellValue | undefined): Len | null {
  if (typeof v === 'number') return { bytes: v, dec: typeof decimals === 'number' ? decimals : undefined };
  const t = str(v);
  if (!t) return null;
  let m = /^(\d+)\s*\(\s*(\d+)\s*[,.;]\s*(\d+)\s*\)$/.exec(t);
  if (m) return { bytes: +m[1]!, int: +m[2]!, dec: +m[3]! };
  m = /^\(?\s*(\d+)\s*[,.;]\s*(\d+)\s*\)?$/.exec(t);
  if (m) return { int: +m[1]! - +m[2]!, dec: +m[2]! }; // precisione, scala (come DECIMAL(p,s))
  m = /^(\d+)$/.exec(t);
  if (m) return { bytes: +m[1]!, dec: decimals !== undefined && decimals !== null && str(decimals) ? Number(str(decimals)) : undefined };
  return null;
}

function cobolName(raw: string): string {
  let n = raw.toUpperCase().replace(/[\s_]+/g, '-').replace(/[^A-Z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (!/^[A-Z]/.test(n)) n = `F-${n}`;
  return n.slice(0, 30).replace(/-$/, '');
}

const nines = (n: number) => (n <= 0 ? '' : n <= 4 ? '9'.repeat(n) : `9(${n})`);
function numericPic(int: number, dec: number, signed: boolean): string {
  const i = int > 0 ? nines(int) : dec > 0 ? '' : '9';
  const d = dec > 0 ? `V${nines(dec)}` : '';
  return `${signed ? 'S' : ''}${i || (dec > 0 ? '' : '9')}${d}`;
}

interface Built {
  pic: string;
  warning?: string;
}

/** PIC e USAGE di un campo dalla sua descrizione Excel. */
function fieldPic(name: string, typeRaw: string, len: Len | null, picCell: string, signedDisplay: boolean): Built {
  // PIC esplicita (colonna PIC, oppure tipo scritto come PIC: "S9(7)V99 COMP-3").
  const explicit = picCell || (/^(PIC\s+)?S?[9XA]/i.test(typeRaw) && /[()9X]/i.test(typeRaw) && !/^(X|9)$/i.test(typeRaw) ? typeRaw : '');
  if (explicit) {
    const p = explicit.replace(/^PIC(TURE)?\s+/i, '').toUpperCase();
    return { pic: /^(COMP|BINARY|PACKED)/.test(p) ? p : `PIC ${p}` };
  }
  const type = typeRaw.toUpperCase().replace(/\s+/g, ' ').trim();
  const bytes = len?.bytes;

  if (/^(COMP-2|FLOAT|DOUBLE|FLOAT ?8|FLOAT\(8\))$/.test(type)) return { pic: 'COMP-2' };
  if (/^(COMP-1|REAL|FLOAT ?4|FLOAT\(4\))$/.test(type)) return { pic: 'COMP-1' };

  const isChar = /^(CHAR(ACTER)?|ALFA(NUMERICO)?|ALPHA(NUMERIC)?|X|TEXT|TESTO|STRING|VARCHAR|DATE|DATA|TIME|TIMESTAMP|AN)$/.test(type);
  if (isChar || (!type && bytes)) {
    if (!bytes) return { pic: 'PIC X', warning: `${name}: lunghezza mancante, uso PIC X(1)` };
    return { pic: `PIC X${bytes > 1 ? `(${bytes})` : ''}` };
  }

  const packed = /(COMP-3|PACKED|PACKED-DECIMAL|IMPACCATO|PACK)/.test(type);
  const binary = !packed && /^(COMP|COMP-4|COMP-5|BINARY|BINARIO|INT(EGER)?|SMALLINT|BIGINT|HALFWORD|FULLWORD)$/.test(type);
  const numeric = packed || binary || /^(DEC(IMAL)?|NUM(ERIC|ERICO)?|NUMBER|ZONED|ZONATO|9|IMPORTO|S9|SIGNED|DISPLAY)/.test(type);
  if (!numeric) {
    if (bytes) return { pic: `PIC X${bytes > 1 ? `(${bytes})` : ''}`, warning: `${name}: tipo "${typeRaw}" non riconosciuto, uso PIC X(${bytes})` };
    return { pic: 'PIC X', warning: `${name}: tipo "${typeRaw}" e lunghezza non riconosciuti, uso PIC X(1)` };
  }

  const signedType = /SIGNED|S9|CON SEGNO/.test(type);
  const dec = len?.dec ?? 0;
  let int = len?.int ?? (bytes !== undefined ? bytes - dec : undefined);
  if (int === undefined) return { pic: 'PIC 9', warning: `${name}: lunghezza mancante, uso PIC 9` };
  const digits = int + dec;

  if (packed) {
    // Senza (cifre,decimali) la lunghezza è in byte, come nel resto del tracciato: 2·byte − 1 cifre.
    if (len?.int === undefined && bytes !== undefined) int = bytes * 2 - 1 - dec;
    const size = Math.floor((int + dec) / 2) + 1;
    const w = bytes !== undefined && bytes !== size ? `${name}: ${bytes} byte ma ${int + dec} cifre COMP-3 occupano ${size} byte (controlla il tracciato)` : undefined;
    return { pic: `PIC ${numericPic(int, dec, true)} COMP-3`, warning: w };
  }
  if (binary) {
    let d = digits;
    if (bytes !== undefined && len?.int === undefined && [2, 4, 8].includes(bytes)) d = bytes === 2 ? 4 : bytes === 4 ? 9 : 18;
    return { pic: `PIC ${numericPic(d - dec, dec, true)} COMP` };
  }

  // Generico (DECIMAL, NUMERIC…): l'uso si ricava confrontando byte e cifre.
  if (bytes === undefined || bytes === digits) return { pic: `PIC ${numericPic(int, dec, signedDisplay || signedType)}` };
  if (bytes === digits + 1)
    return {
      pic: `PIC ${numericPic(int, dec, true)} SIGN LEADING SEPARATE`,
      warning: `${name}: ${bytes} byte per ${digits} cifre: interpretato con segno separato in testa (controlla: potrebbe essere un punto decimale esplicito)`,
    };
  if (bytes === Math.floor(digits / 2) + 1) return { pic: `PIC ${numericPic(int, dec, true)} COMP-3`, warning: `${name}: ${bytes} byte per ${digits} cifre: interpretato come COMP-3` };
  if (bytes > digits)
    return {
      pic: `PIC ${numericPic(bytes - dec, dec, signedDisplay || signedType)}`,
      warning: `${name}: lunghezza ${bytes} ma ${int},${dec} = ${digits} cifre: uso ${bytes - dec} cifre intere per rispettare i ${bytes} byte (controlla il tracciato)`,
    };
  return {
    pic: `PIC X(${bytes})`,
    warning: `${name}: ${digits} cifre non stanno in ${bytes} byte: uso PIC X(${bytes}) (controlla il tracciato)`,
  };
}

/** Spezza un commento su più righe di copybook (colonne 8–72). */
function commentLines(text: string): string[] {
  const out: string[] = [];
  const words = text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim().split(' ');
  let line = '';
  for (const w of words) {
    if ((line + ' ' + w).trim().length > 62) {
      out.push(line);
      line = w;
    } else line = (line + ' ' + w).trim();
  }
  if (line) out.push(line);
  return out.map((l) => `      * ${l}`);
}

function fieldLine(level: number, name: string, pic: string): string[] {
  const indent = level <= 1 ? '       ' : '           ' + '   '.repeat(Math.max(0, Math.min(5, Math.floor((level - 5) / 5))));
  const head = `${indent}${String(level).padStart(2, '0')}  ${name}`;
  const one = `${head.padEnd(Math.max(head.length + 1, 40))}${pic}.`;
  if (one.length <= 72) return [one];
  // Troppo lunga: la PIC va sulla riga dopo.
  return [head, `${' '.repeat(Math.min(indent.length + 4, 30))}${pic}.`];
}

function fileNameOf(title: string): string {
  const base = title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\(.*?\)/g, ' ')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return `${base || 'TRACCIATO'}.cpy`;
}

/** Converte un foglio in copybook; null se il foglio non contiene un tracciato. */
export function tracciatoFromSheet(sheet: Sheet, options: ExcelImportOptions = {}): ExcelTracciato | null {
  const rows = sheet.rows;
  let roles: Map<Role, number> = DEFAULT_ROLES;
  let start = 0;
  let title = '';

  // Intestazione esplicita nelle prime righe?
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const r = headerRoles(rows[i] ?? []);
    if (r) {
      roles = r;
      start = i + 1;
      break;
    }
  }

  const cell = (row: CellValue[], role: Role) => {
    const i = roles.get(role);
    return i === undefined ? undefined : row[i];
  };

  const lines: string[] = [];
  const warnings: string[] = [];
  const used = new Map<string, number>();
  let declaredLength: number | undefined;
  let fields = 0;
  let lastGroupLevel = 0;

  for (let i = start; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const rawName = str(cell(row, 'name'));
    const typeRaw = str(cell(row, 'type'));
    const lenCell = cell(row, 'length');
    const picCell = str(cell(row, 'pic'));
    const filled = row.filter((c) => str(c)).length;
    if (!filled) continue;

    // Riga di totale: nessun nome, solo un numero nella colonna della lunghezza.
    if (!rawName && typeof lenCell === 'number' && filled === 1) {
      declaredLength = lenCell;
      continue;
    }
    // Titolo: testo prima del primo campo, senza tipo né lunghezza.
    const len = parseLength(lenCell, cell(row, 'decimals'));
    if (!fields && !typeRaw && !len && !picCell) {
      if (!title && rawName) title = rawName;
      continue;
    }
    if (!rawName || !COBOL_NAME.test(rawName)) {
      if (rawName) warnings.push(`riga ${i + 1}: "${rawName.slice(0, 40)}" non è un nome di campo, ignorata`);
      continue;
    }

    const isFiller = /^filler$/i.test(rawName);
    let name = isFiller ? 'FILLER' : cobolName(rawName);
    if (!isFiller) {
      const n = (used.get(name) ?? 0) + 1;
      used.set(name, n);
      if (n > 1) {
        warnings.push(`${name} compare ${n} volte: rinominato ${name}-${n}`);
        name = `${name}-${n}`.slice(0, 30);
      }
    }
    const levelCell = cell(row, 'level');
    const level = levelCell !== undefined && str(levelCell) && /^\d+$/.test(str(levelCell)) ? Number(str(levelCell)) : 5;

    const desc = [str(cell(row, 'description')), str(cell(row, 'values'))].filter(Boolean).join(' · ');
    if (desc) lines.push(...commentLines(desc));

    // Gruppo (livello esplicito, nessun tipo né lunghezza): riga senza PIC.
    if (roles.has('level') && !typeRaw && !len && !picCell) {
      lines.push(...fieldLine(level, name, '').map((l) => l.replace(/\s+\.$/, '.')));
      lastGroupLevel = level;
      continue;
    }
    const built = fieldPic(name, typeRaw, len, picCell, options.signedDisplay ?? false);
    if (built.warning) warnings.push(built.warning);
    lines.push(...fieldLine(level === 5 && lastGroupLevel >= 5 ? lastGroupLevel + 5 : level, name, built.pic));
    fields++;
  }
  if (!fields) return null;

  title = title || sheet.name;
  const recordName = cobolName(fileNameOf(title).replace(/\.cpy$/, '')) || 'REC-TRACCIATO';
  const text = [
    ...commentLines(title),
    ...commentLines(`Da Excel${options.fileName ? ` ${options.fileName}` : ''}, foglio "${sheet.name}"`),
    `       01  ${recordName}.`,
    ...lines,
    '',
  ].join('\n');

  let recordLength = 0;
  let error: string | undefined;
  try {
    const layout = parseCopybook(text);
    recordLength = layout.recordLength;
    warnings.push(...layout.warnings);
  } catch (e) {
    error = e instanceof CopybookParseError ? e.message : String(e);
  }
  if (declaredLength !== undefined && !error && declaredLength !== recordLength)
    warnings.unshift(`lunghezza totale dichiarata ${declaredLength} byte, calcolata ${recordLength}: controlla i campi`);

  return { sheet: sheet.name, title, name: fileNameOf(sheet.name || title), text, fields, recordLength, declaredLength, warnings, error };
}

/** Tutti i tracciati di una cartella di lavoro: un copybook per foglio che ne contiene uno. */
export function tracciatiFromSheets(sheets: Sheet[], options: ExcelImportOptions = {}): ExcelTracciato[] {
  const out: ExcelTracciato[] = [];
  const names = new Set<string>();
  for (const s of sheets) {
    const t = tracciatoFromSheet(s, options);
    if (!t) continue;
    let n = t.name;
    for (let k = 2; names.has(n); k++) n = t.name.replace(/\.cpy$/, `_${k}.cpy`);
    names.add(n);
    out.push({ ...t, name: n });
  }
  return out;
}
