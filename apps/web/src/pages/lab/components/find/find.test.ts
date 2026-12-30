import { describe, expect, it } from 'vitest';
import { findMatches, lineOf, matchesByLine, replaceAll, replacementFor, searchRegExp } from './find';

const o = (x: Partial<{ caseSensitive: boolean; wholeWord: boolean; regex: boolean }> = {}) => ({ caseSensitive: false, wholeWord: false, regex: false, ...x });

describe('ricerca e sostituzione', () => {
  const text = 'src.clienti.id\nsrc.Clienti.saldo # clienti_prodotto\nid: x.id';
  it('testo semplice, maiuscole e parola intera', () => {
    expect(findMatches(text, searchRegExp('clienti', o()) as RegExp).matches.length).toBe(3);
    expect(findMatches(text, searchRegExp('clienti', o({ caseSensitive: true })) as RegExp).matches.length).toBe(2);
    expect(findMatches(text, searchRegExp('clienti', o({ wholeWord: true })) as RegExp).matches.length).toBe(2);
    expect(findMatches(text, searchRegExp('a.b', o()) as RegExp).matches.length).toBe(0); // il punto non è un jolly
  });
  it('regex con gruppi nella sostituzione, regex non valida', () => {
    const re = searchRegExp('src\\.(\\w+)\\.(?<campo>\\w+)', o({ regex: true })) as RegExp;
    const { matches } = findMatches(text, re);
    expect(replacementFor(text, matches[1]!, re, '$<campo>@$1 [$&] $$', o({ regex: true }))).toBe('saldo@Clienti [src.Clienti.saldo] $');
    expect(replaceAll(text, re, 'tgt.$2', o({ regex: true })).text).toBe('tgt.id\ntgt.saldo # clienti_prodotto\nid: x.id');
    expect(typeof searchRegExp('(', o({ regex: true }))).toBe('string');
    // testo semplice: $1 resta letterale
    expect(replaceAll('a.b a.b', searchRegExp('a.b', o()) as RegExp, '$1', o()).text).toBe('$1 $1');
  });
  it('corrispondenze per riga e posizione', () => {
    const re = searchRegExp('id', o({ wholeWord: true })) as RegExp;
    const { matches } = findMatches(text, re);
    const by = matchesByLine(text.split('\n'), matches);
    expect([...by.keys()]).toEqual([0, 2]);
    expect(by.get(2)!.map((m) => [m.from, m.to])).toEqual([[0, 2], [6, 8]]);
    expect(lineOf(text, matches[1]!.start)).toEqual({ line: 2, column: 0 });
    const multi = findMatches('ab\ncd', searchRegExp('b\\nc', o({ regex: true })) as RegExp).matches;
    expect(matchesByLine(['ab', 'cd'], multi).get(1)).toEqual([{ from: 0, to: 1, index: 0 }]);
  });
});
