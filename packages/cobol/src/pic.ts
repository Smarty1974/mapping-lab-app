import { formatDecimal, intDigits, parseDecimal, rescale, type Scaled } from './decimal';

/** Clausola PICTURE interpretata. */
export interface Pic {
  text: string;
  kind: 'alpha' | 'numeric' | 'edited';
  signed: boolean;
  /** Cifre intere e decimali (V = virgola implicita). */
  intDigits: number;
  scale: number;
  /** Caratteri in DISPLAY (per X e per i campi editati). */
  length: number;
}

const cache = new Map<string, Pic>();

/** Espande X(10) → XXXXXXXXXX e interpreta la PIC. Lancia un errore se non è supportata. */
export function parsePic(raw: string): Pic {
  const text = raw.trim().toUpperCase().replace(/\.$/, '');
  const hit = cache.get(text);
  if (hit) return hit;
  const expanded = text.replace(/(.)\((\d+)\)/g, (_, c: string, n: string) => {
    const k = Number(n);
    if (k > 10000) throw new Error(`PIC ${raw}: ripetizione ${n} troppo grande`);
    return c.repeat(k);
  });
  if (!expanded) throw new Error('PIC vuota');
  if (/P/.test(expanded)) throw new Error(`PIC ${raw}: il simbolo P (scala) non è supportato`);
  let pic: Pic;
  if (/^[XA]+$/.test(expanded) || /^[9XA]*[XA][9XA]*$/.test(expanded)) {
    pic = { text, kind: 'alpha', signed: false, intDigits: 0, scale: 0, length: expanded.length };
  } else if (/^S?9*(V9*)?$/.test(expanded) && /9/.test(expanded)) {
    const signed = expanded.startsWith('S');
    const body = signed ? expanded.slice(1) : expanded;
    const [i = '', d = ''] = body.split('V');
    if (i.length + d.length > 38) throw new Error(`PIC ${raw}: più di 38 cifre`);
    pic = { text, kind: 'numeric', signed, intDigits: i.length, scale: d.length, length: i.length + d.length };
  } else if (/^[Z9.,+\-$*B0/CRD]+$/.test(expanded)) {
    // Numerico editato (ZZZ9.99, -9(5)): si tratta come testo della stessa lunghezza.
    pic = { text, kind: 'edited', signed: false, intDigits: 0, scale: 0, length: expanded.length };
  } else throw new Error(`PIC ${raw} non riconosciuta`);
  cache.set(text, pic);
  return pic;
}

export const picDigits = (p: Pic) => p.intDigits + p.scale;

/** Descrizione leggibile: "S9(5)V99 → con segno, 5 interi, 2 decimali". */
export function describePic(p: Pic): string {
  if (p.kind !== 'numeric') return `${p.kind === 'alpha' ? 'testo' : 'editato'} di ${p.length} caratteri`;
  return `${p.signed ? 'con segno' : 'senza segno'}, ${p.intDigits} interi, ${p.scale} decimali`;
}

export class PicError extends Error {}

/**
 * Adatta un valore a una PIC come farebbe una MOVE COBOL: i decimali in eccesso si troncano
 * (o si arrotondano con mode = 'round'); le cifre intere in eccesso sono un errore, non un troncamento silenzioso.
 */
export function toPic(value: unknown, picText: string, mode: 'truncate' | 'round' = 'truncate'): string | null {
  if (value === null || value === undefined || value === '') return null;
  const p = parsePic(picText);
  if (p.kind !== 'numeric') {
    const s = String(value);
    return s.length > p.length ? s.slice(0, p.length) : s;
  }
  const d = parseDecimal(value);
  if (!d) throw new PicError(`"${String(value)}" non è un numero per PIC ${p.text}`);
  const { value: r } = rescale(d, p.scale, mode);
  checkFits(r, p);
  return formatDecimal(r);
}

function checkFits(d: Scaled, p: Pic) {
  if (!p.signed && d.unscaled < 0n) throw new PicError(`${formatDecimal(d)} è negativo ma PIC ${p.text} non ha segno`);
  if (intDigits(d) > p.intDigits) throw new PicError(`${formatDecimal(d)} supera ${p.intDigits} cifre intere di PIC ${p.text}`);
}

/** Vero se il valore entra nella PIC senza perdere cifre intere né decimali. */
export function fitsPic(value: unknown, picText: string): boolean {
  if (value === null || value === undefined || value === '') return true;
  const p = parsePic(picText);
  if (p.kind !== 'numeric') return String(value).length <= p.length;
  const d = parseDecimal(value);
  if (!d) return false;
  const { value: r, lost } = rescale(d, p.scale);
  if (lost) return false;
  try {
    checkFits(r, p);
    return true;
  } catch {
    return false;
  }
}

/** Ultima cifra "overpunched" dei numeri zoned in testo: { A–I = +1..+9, } J–R = −0..−9. */
const OVERPUNCH_POS = '{ABCDEFGHI';
const OVERPUNCH_NEG = '}JKLMNOPQR';

/**
 * Legge cifre con virgola implicita, come arrivano da un estratto host in testo:
 * implied("0012345", "S9(5)V99") = 123.45; implied("0012345}", …) = −123.450 (segno sovrapposto);
 * accetta anche il segno separato in testa o in coda ("-0012345", "0012345-").
 */
export function implied(value: unknown, picText: string): string | null {
  if (value === null || value === undefined) return null;
  let s = String(value).trim();
  if (!s) return null;
  const p = parsePic(picText);
  if (p.kind !== 'numeric') throw new PicError(`implied: PIC ${p.text} non è numerica`);
  let neg = false;
  if (s.startsWith('-') || s.startsWith('+')) {
    neg = s[0] === '-';
    s = s.slice(1);
  } else if (s.endsWith('-') || s.endsWith('+')) {
    neg = s.endsWith('-');
    s = s.slice(0, -1);
  }
  const last = s[s.length - 1]!;
  if (OVERPUNCH_POS.includes(last)) s = s.slice(0, -1) + OVERPUNCH_POS.indexOf(last);
  else if (OVERPUNCH_NEG.includes(last)) {
    s = s.slice(0, -1) + OVERPUNCH_NEG.indexOf(last);
    neg = true;
  }
  if (!/^\d+$/.test(s)) throw new PicError(`implied: "${String(value)}" non contiene solo cifre`);
  const d: Scaled = { unscaled: BigInt(s) * (neg ? -1n : 1n), scale: p.scale };
  if (neg && !p.signed) throw new PicError(`implied: valore negativo ma PIC ${p.text} non ha segno`);
  return formatDecimal(d);
}
