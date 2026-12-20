/** Numeri decimali esatti come intero scalato (BigInt) + numero di decimali: niente errori di virgola mobile. */

export interface Scaled {
  /** Valore × 10^scale. */
  unscaled: bigint;
  scale: number;
}

const NUM = /^([+-])?(\d*)(?:[.,](\d*))?(?:[eE]([+-]?\d+))?$/;

/** Legge "−123.45", "1500,50", 12.5, "1e3"; null se non è un numero. */
export function parseDecimal(v: unknown): Scaled | null {
  if (v === null || v === undefined || typeof v === 'boolean') return null;
  if (typeof v === 'bigint') return { unscaled: v, scale: 0 };
  let s = typeof v === 'number' ? (Number.isFinite(v) ? numberToPlain(v) : '') : String(v).trim();
  if (!s) return null;
  if (s.includes(',') && s.includes('.')) return null;
  const m = NUM.exec(s);
  if (!m || (!m[2] && !m[3])) return null;
  const neg = m[1] === '-';
  let int = m[2] || '0';
  let frac = m[3] ?? '';
  const exp = m[4] ? Number(m[4]) : 0;
  if (exp > 0) {
    const move = frac.slice(0, exp).padEnd(exp, '0');
    int += move;
    frac = frac.slice(exp);
  } else if (exp < 0) {
    const n = -exp;
    const padded = int.padStart(n + 1, '0');
    frac = padded.slice(padded.length - n) + frac;
    int = padded.slice(0, padded.length - n);
  }
  const unscaled = BigInt(int + frac || '0');
  return { unscaled: neg ? -unscaled : unscaled, scale: frac.length };
}

/** Numero JS in notazione decimale senza esponente. */
function numberToPlain(n: number): string {
  const s = String(n);
  if (!/e/i.test(s)) return s;
  return n.toFixed(20).replace(/\.?0+$/, '');
}

const pow10 = (n: number) => 10n ** BigInt(n);

/** Porta a `scale` decimali: tronca (come una MOVE COBOL) o arrotonda half-up (ROUNDED). */
export function rescale(d: Scaled, scale: number, mode: 'truncate' | 'round' = 'truncate'): { value: Scaled; lost: boolean } {
  if (scale >= d.scale) return { value: { unscaled: d.unscaled * pow10(scale - d.scale), scale }, lost: false };
  const div = pow10(d.scale - scale);
  let q = d.unscaled / div; // BigInt tronca verso zero
  const r = d.unscaled % div;
  if (mode === 'round' && r !== 0n) {
    const twice = (r < 0n ? -r : r) * 2n;
    if (twice >= div) q += d.unscaled < 0n ? -1n : 1n;
  }
  return { value: { unscaled: q, scale }, lost: r !== 0n };
}

/** Cifre intere necessarie (0 per |x| < 1). */
export function intDigits(d: Scaled): number {
  const abs = d.unscaled < 0n ? -d.unscaled : d.unscaled;
  const intPart = abs / pow10(d.scale);
  return intPart === 0n ? 0 : intPart.toString().length;
}

/** "123.45", "-0.5", "42": rappresentazione canonica con esattamente `scale` decimali. */
export function formatDecimal(d: Scaled): string {
  const neg = d.unscaled < 0n;
  let digits = (neg ? -d.unscaled : d.unscaled).toString();
  if (d.scale === 0) return (neg && digits !== '0' ? '-' : '') + digits;
  digits = digits.padStart(d.scale + 1, '0');
  const out = `${digits.slice(0, -d.scale)}.${digits.slice(-d.scale)}`;
  return (neg && /[1-9]/.test(digits) ? '-' : '') + out;
}

/** Somma, differenza, prodotto esatti. */
export function addDec(a: Scaled, b: Scaled, sign: 1n | -1n = 1n): Scaled {
  const scale = Math.max(a.scale, b.scale);
  return { unscaled: a.unscaled * pow10(scale - a.scale) + sign * b.unscaled * pow10(scale - b.scale), scale };
}

export function mulDec(a: Scaled, b: Scaled): Scaled {
  return { unscaled: a.unscaled * b.unscaled, scale: a.scale + b.scale };
}

/** Quoziente con 18 decimali (arrotondamento half-up) e zeri finali tolti; null se b = 0. */
export function divDec(a: Scaled, b: Scaled, decimals = 18): Scaled | null {
  if (b.unscaled === 0n) return null;
  const num = a.unscaled * pow10(decimals + b.scale + 1);
  const den = b.unscaled * pow10(a.scale);
  let q = num / den; // un decimale in più per l'arrotondamento
  const neg = q < 0n;
  if (neg) q = -q;
  q = (q + 5n) / 10n;
  return stripZeros({ unscaled: neg ? -q : q, scale: decimals });
}

/** Resto esatto (segno del dividendo, come in Java e JavaScript); null se b = 0. */
export function modDec(a: Scaled, b: Scaled): Scaled | null {
  if (b.unscaled === 0n) return null;
  const scale = Math.max(a.scale, b.scale);
  return { unscaled: (a.unscaled * pow10(scale - a.scale)) % (b.unscaled * pow10(scale - b.scale)), scale };
}

export function stripZeros(d: Scaled): Scaled {
  let { unscaled, scale } = d;
  while (scale > 0 && unscaled % 10n === 0n) {
    unscaled /= 10n;
    scale--;
  }
  return { unscaled, scale };
}
