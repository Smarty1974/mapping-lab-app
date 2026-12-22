import { describe, expect, it } from 'vitest';
import { EXAMPLE_COPYBOOKS, EXAMPLE_SPEC } from './example';
import { parseExpr, printExpr } from './expr';
import { parseSpec } from './parse';

const errors = (text: string) => parseSpec(text).diagnostics.filter((d) => d.severity === 'error');

describe('parseSpec', () => {
  it('la regola d’esempio è valida e normalizzata', () => {
    const { spec, diagnostics } = parseSpec(EXAMPLE_SPEC);
    expect(diagnostics).toEqual([]);
    expect(spec?.key).toBe('anagrafica.prodotto_cliente');
    expect(spec?.sources.map((s) => s.name)).toEqual(['clienti', 'prodotti', 'speciale', 'cp']);
    expect(spec?.targets[0]).toMatchObject({ name: 'clienti_prodotto', version: '1.0', rejected: 'clienti_prodotto_scarti' });
    expect(spec?.policy).toMatchObject({ acceptance: 'threshold', minRate: 0.75 });
  });

  it('separator: | senza apici: avviso e separatore pipe', () => {
    const { spec, diagnostics } = parseSpec(EXAMPLE_SPEC.replace('separator: "|"', 'separator: |'));
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({ severity: 'warning', path: 'sources.input[0].separator', line: 8 });
    expect(spec?.sources[0]).toMatchObject({ separator: '|' });
  });

  it('funzione sconosciuta, con riga', () => {
    const line = EXAMPLE_SPEC.split('\n').findIndex((l) => l.includes('saldo: map(src.clienti.saldo)')) + 1;
    const e = errors(EXAMPLE_SPEC.replace('map(src.clienti.saldo)', 'mapp(src.clienti.saldo)'));
    expect(e[0]).toMatchObject({ path: 'mapping[0].fields.saldo', line });
    expect(e[0]?.message).toContain('mapp');
  });

  it('campo usato prima di essere definito', () => {
    const e = errors(EXAMPLE_SPEC.replace('map(src.clienti.saldo)', 'map(credit)'));
    expect(e.some((d) => d.message.includes('"credit" non definito'))).toBe(true);
  });

  it('aggregato fuori da window', () => {
    const e = errors(EXAMPLE_SPEC.replace('fixed(0)', 'max(saldo)'));
    expect(e.some((d) => d.message.includes('aggregato'))).toBe(true);
  });

  it('sorgente non visibile dal blocco', () => {
    const e = errors(EXAMPLE_SPEC.replace('map(src.prodotti.prd_0)', 'map(src.speciale.prodotto)'));
    expect(e.some((d) => d.message.includes('"speciale" non visibile'))).toBe(true);
  });

  it('reduce su un campo eliminato da expand', () => {
    const e = errors(EXAMPLE_SPEC.replace('group_by: [prodotto]', 'group_by: [prd_0]'));
    expect(e.some((d) => d.path === 'reduce[0].group_by')).toBe(true);
  });

  it('controlla i campi sul copybook e le PIC', () => {
    const d = parseSpec(EXAMPLE_SPEC.replace('src.speciale.SPE_PRODOTTO', 'src.speciale.SPE_PRODOTO').replace('"S9(9)V99"', '"S9(9)Q"'), { copybooks: EXAMPLE_COPYBOOKS }).diagnostics;
    expect(d.some((x) => x.severity === 'error' && x.message.includes('"SPE_PRODOTO" non presente nel copybook MY_COPYBOOK.cpy'))).toBe(true);
    expect(d.some((x) => x.severity === 'error' && x.message.includes('pic: PIC S9(9)Q non riconosciuta'))).toBe(true);
  });

  it('copybook mancante o scritto nel YAML', () => {
    expect(parseSpec(EXAMPLE_SPEC, { copybooks: {} }).diagnostics.some((x) => x.message.includes('non presente nella libreria'))).toBe(true);
    const inline = EXAMPLE_SPEC.replace('copybook: MY_COPYBOOK.cpy   # tracciato COBOL nella libreria del laboratorio', `copybook: |\n        01 R.\n          05 SPE-ID-CLIENTE PIC X(5).\n          05 SPE-SALDO PIC S9(7)V99 COMP-3.\n          05 SPE-PRODOTTO PIC X(5).`);
    const errs = parseSpec(inline, { copybooks: EXAMPLE_COPYBOOKS }).diagnostics.filter((x) => x.severity === 'error');
    expect(errs).toEqual([]);
  });

  it('YAML malformato', () => {
    expect(errors('key: [a\n')[0]?.message).toContain('YAML non valido');
  });
});

describe('espressioni', () => {
  it('precedenza degli operatori', () => {
    expect(printExpr(parseExpr('a + b * 2 > 3 and not c = "x"'))).toBe('a + b * 2 > 3 and not c = "x"');
    const e = parseExpr('1 + 2 * 3');
    expect(e).toMatchObject({ type: 'bin', op: '+', right: { type: 'bin', op: '*' } });
  });
  it('errori con posizione', () => {
    expect(() => parseExpr('map(src.x')).toThrow('atteso ")"');
  });
  it('host da file di testo: encoding ASCII e record lines; utf-8 solo con lines', () => {
    const base = (enc: string, rec: string) => `key: t\nversion: 1\nsources:\n  input:\n    - name: d\n      type: host\n      copybook: |\n        01 R.\n          05 A PIC X(3).\n      encoding: ${enc}\n      record: ${rec}\ntargets:\n  - schema: o@1\n    rejected: o_scarti\nmapping:\n  - target: o\n    source: d\n    fields:\n      a: map(src.d.A)\n`;
    const ok = parseSpec(base('ASCII', 'lines'));
    const src = ok.spec!.sources[0]!;
    expect(src.kind === 'file' && src.host).toMatchObject({ encoding: 'latin1', record: 'lines' });
    expect(ok.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(parseSpec(base('IBM-1140', 'FB')).spec!.sources[0]).toMatchObject({ host: { encoding: 'cp1140', record: 'fixed' } });
    expect(parseSpec(base('utf-8', 'fixed')).diagnostics.some((d) => d.severity === 'error' && d.message.includes('record: lines'))).toBe(true);
    expect(parseSpec(base('ebcdic', 'fixed')).diagnostics.some((d) => d.severity === 'error' && d.message.includes('latin1'))).toBe(true);
  });

  it('join: la stessa sorgente non può stare su entrambi i lati', () => {
    const y = `key: t
sources:
  input:
    - { name: a, type: csv }
    - { name: b, type: csv }
    - { name: ab, type: join, left: a, right: b, on: [{ left: id, right: id }] }
    - { name: aba, type: join, left: ab, right: a, on: [{ left: id, right: id }] }
targets:
  - schema: x@1
mapping:
  - target: x
    source: aba
    fields:
      id: map(src.a.id)
`;
    const msgs = parseSpec(y).diagnostics.filter((d) => d.severity === 'error').map((d) => d.message).join(' | ');
    expect(msgs).toContain('una sola volta');
  });
});
