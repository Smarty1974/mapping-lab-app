import type { Value } from '@mapping-lab/spec-model';

const NUM = /^[+-]?(\d+([.,]\d*)?|[.,]\d+)([eE][+-]?\d+)?$/;

/** Numero dal valore, o `null`. Le stringhe numeriche (anche con virgola decimale) valgono come numeri. */
export function toNum(v: Value): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!NUM.test(s)) return null;
  const n = Number(s.includes('.') ? s : s.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

export function isNumeric(v: Value): boolean {
  return toNum(v) !== null;
}

export function toStr(v: Value): string {
  return v == null ? '' : String(v);
}

/** Verità: booleani, numeri ≠ 0, "true"/"false", stringhe non vuote. */
export function truthy(v: Value): boolean {
  if (v == null) return false;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  const s = v.trim().toLowerCase();
  if (s === 'false' || s === '0' || s === '') return false;
  return true;
}

/** Confronto: numerico se entrambi i valori lo sono, altrimenti testuale. `null` se un lato è null. */
export function compare(a: Value, b: Value): number | null {
  if (a == null || b == null) return null;
  const na = toNum(a);
  const nb = toNum(b);
  if (na !== null && nb !== null) return na === nb ? 0 : na < nb ? -1 : 1;
  if (typeof a === 'boolean' || typeof b === 'boolean') {
    const sa = String(a).toLowerCase();
    const sb = String(b).toLowerCase();
    return sa === sb ? 0 : sa < sb ? -1 : 1;
  }
  const sa = String(a);
  const sb = String(b);
  return sa === sb ? 0 : sa < sb ? -1 : 1;
}

/**
 * Ordine totale per gli ordinamenti (order): prima i null, poi i numeri in ordine numerico, poi i testi;
 * a parità numerica decide il testo ("1" prima di "1.0").
 */
export function orderCompare(a: Value, b: Value): number {
  if (a == null || b == null) return a == null ? (b == null ? 0 : -1) : 1;
  const na = toNum(a);
  const nb = toNum(b);
  if ((na === null) !== (nb === null)) return na === null ? 1 : -1;
  if (na !== null && nb !== null && na !== nb) return na < nb ? -1 : 1;
  const sa = String(a);
  const sb = String(b);
  return sa === sb ? 0 : sa < sb ? -1 : 1;
}

export function equals(a: Value, b: Value): boolean {
  if (a == null || b == null) return a == null && b == null;
  return compare(a, b) === 0;
}

/** Chiave normalizzata per raggruppamenti e distinct: "1.0" e "1" coincidono. */
export function keyOf(v: Value): string {
  if (v == null) return '\u0000null';
  const n = toNum(v);
  return n !== null ? `n:${n}` : `s:${String(v)}`;
}

export function fmt(v: Value): string {
  return v == null ? 'null' : typeof v === 'string' ? JSON.stringify(v) : String(v);
}
