import type { Field, Layout } from './copybook';
import type { Value } from './codec';
import { formatDecimal } from './decimal';

/** Generatore pseudo-casuale riproducibile (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = ['ROSSI', 'BIANCHI', 'VERDI', 'NERI', 'GALLO', 'COSTA', 'FONTANA', 'CONTI', 'MILANO', 'ROMA', 'TORINO', 'PADOVA', 'CC', 'MUTUO', 'CARTA', 'DEPOSITO'];

/** Valore casuale coerente con la PIC del campo. */
export function randomValue(f: Field, next: () => number, row: number): Value {
  if (f.usage === 'float4' || f.usage === 'float8') return Math.round((next() * 20000 - 10000) * 100) / 100;
  const pic = f.pic;
  if (!pic) return null;
  if (pic.kind !== 'numeric') {
    if (/ID|COD|KEY|NUM/i.test(f.name)) return `${f.name.slice(0, 1)}${String(row + 1).padStart(Math.max(1, pic.length - 1), '0')}`.slice(0, pic.length);
    const w = WORDS[Math.floor(next() * WORDS.length)]!;
    return w.slice(0, pic.length);
  }
  const maxInt = Math.min(pic.intDigits, 12);
  const intPart = maxInt === 0 ? 0n : BigInt(Math.floor(next() * 10 ** Math.min(maxInt, 6)));
  const frac = pic.scale ? BigInt(Math.floor(next() * 10 ** Math.min(pic.scale, 6))) * 10n ** BigInt(Math.max(0, pic.scale - 6)) : 0n;
  let unscaled = intPart * 10n ** BigInt(pic.scale) + frac;
  if (pic.signed && next() < 0.3) unscaled = -unscaled;
  return formatDecimal({ unscaled, scale: pic.scale });
}

/** Righe casuali per tutti i campi del tracciato (esclusi FILLER e REDEFINES). */
export function randomRows(layout: Layout, count: number, seed = 42): Record<string, Value>[] {
  const next = rng(seed);
  const fields = layout.fields.filter((f) => !f.filler && !f.redefines);
  return Array.from({ length: count }, (_, i) => Object.fromEntries(fields.map((f) => [f.column, randomValue(f, next, i)])));
}
