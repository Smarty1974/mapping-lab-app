import { describe, expect, it } from 'vitest';
import { EXAMPLE_SPEC, parseSpec } from '@mapping-lab/spec-model';
import { BLOCKS, FIELD_SNIPPETS } from '../components/palette/snippets';
import { appendToSection, insertField, insertText, insertValidation } from './insert';

const EMPTY = 'key: prova\nversion: 1.0.0\n';
const yamlErrors = (text: string) => parseSpec(text).diagnostics.filter((d) => /YAML non valido/.test(d.message));

describe('palette → YAML', () => {
  for (const base of [EXAMPLE_SPEC, EMPTY]) {
    for (const b of BLOCKS) {
      if (b.kind !== 'block') continue;
      it(`blocco ${b.id} su ${base === EMPTY ? 'regola vuota' : 'esempio'}`, () => {
        const r = appendToSection(base, b.section, b.snippet);
        if (r.message) return expect(['policy', 'report']).toContain(b.section);
        expect(yamlErrors(r.text)).toEqual([]);
      });
    }
  }

  it('i blocchi finiscono nella loro sezione, in coda e con la stessa indentazione', () => {
    let y = EXAMPLE_SPEC;
    for (const n of ['a', 'b']) y = appendToSection(y, 'pipeline', BLOCKS[0]!.snippet.replace('nuova_sorgente', n)).text;
    expect(parseSpec(y).spec?.sources.map((s) => s.name)).toEqual(['clienti', 'prodotti', 'speciale', 'cp', 'a', 'b']);
  });

  it('un campo rilasciato dentro fields va lì; fuori, nell\'ultimo mapping', () => {
    const lines = EXAMPLE_SPEC.split('\n');
    const at = lines.findIndex((l) => l.includes('tipo_record:')) + 1;
    const r = insertField(EXAMPLE_SPEC, 'nuovo: fixed(1)', at);
    expect(r.text.split('\n')[at - 1]).toBe('      nuovo: fixed(1)');
    const atSource = lines.findIndex((l) => /^\s+source: cp/.test(l)) + 2;
    const r2 = insertField(EXAMPLE_SPEC, 'nuovo: fixed(1)', atSource);
    const sp = parseSpec(r2.text).spec!;
    expect([...sp.mapping, ...sp.addRows].some((m) => m.fields.some((f) => f.name === 'nuovo'))).toBe(true);
    for (const f of FIELD_SNIPPETS.filter((x) => x.kind === 'field')) expect(yamlErrors(insertField(EXAMPLE_SPEC, f.snippet).text)).toEqual([]);
  });

  it('nel formato precedente i passi della pipeline chiedono la conversione', () => {
    expect(appendToSection('key: x\nsources:\n  input:\n    - name: a\n      type: csv\n', 'pipeline', BLOCKS[0]!.snippet).message).toContain('Converti');
  });

  it('validazioni nel passo validate', () => {
    const r = insertValidation(EXAMPLE_SPEC, 'fits_pic(saldo, "S9(7)V99")');
    expect(parseSpec(r.text).spec?.mapping[0]?.validatePost).toContain('fits_pic(saldo, "S9(7)V99")');
  });

  it('testo al cursore', () => {
    expect(insertText('ab', 1, 'X')).toMatchObject({ text: 'aXb', cursor: 2 });
  });
});
