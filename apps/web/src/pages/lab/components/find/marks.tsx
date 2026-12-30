import type { ReactNode } from 'react';

/** Un pezzo di riga colorato: testo e classe (facoltativa). */
export interface Token {
  t: string;
  c?: string;
}

/**
 * Rende i token di una riga evidenziando le corrispondenze della ricerca: i token si spezzano ai bordi delle
 * corrispondenze, così i colori restano e la larghezza del testo non cambia.
 */
export function renderMarked(tokens: Token[], marks: { from: number; to: number; index: number }[] | undefined, current: number, cls: { mark: string; current: string }): ReactNode[] {
  if (!marks?.length) return tokens.map((k, i) => (k.c ? <span key={i} className={k.c}>{k.t}</span> : k.t));
  const out: ReactNode[] = [];
  let pos = 0;
  let n = 0;
  for (const k of tokens) {
    const end = pos + k.t.length;
    let at = pos;
    while (at < end) {
      const m = marks.find((x) => x.to > at && x.from < end && x.from <= at);
      const next = marks.filter((x) => x.from > at && x.from < end).reduce((a, x) => Math.min(a, x.from), end);
      const stop = m ? Math.min(m.to, end) : next;
      const text = k.t.slice(at - pos, stop - pos);
      const inner = k.c ? <span className={k.c}>{text}</span> : text;
      out.push(m ? <mark key={n++} className={`${cls.mark} ${m.index === current ? cls.current : ''}`} data-match={m.index}>{inner}</mark> : k.c ? <span key={n++} className={k.c}>{text}</span> : text);
      at = stop;
    }
    pos = end;
  }
  return out;
}
