import { describe, expect, it } from 'vitest';
import { EXAMPLE_COPYBOOKS, EXAMPLE_LEGACY_SPEC as EXAMPLE_SPEC, EXAMPLE_SPEC as PIPELINE_SPEC } from './example';
import { convertLegacy } from './convert';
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

const FULL = `key: anagrafica.prodotto_cliente.full
version: 1.0.0

pipeline:

  - name: clienti
    type: csv
    separator: "|"
    fields:                                   # campi calcolati, in aggiunta alle colonne del file
      saldo: to_number(src.clienti.saldo)     # stesso nome di una colonna la sostituisce
      id_normalizzato: lower(trim(src.clienti.id))

  - name: prodotti
    type: parquet
    fields:
      id_cliente: lower(trim(id_cliente))

  - name: host_cobol                          # tracciato posizionale host (COBOL)
    type: host
    copybook: MY_COPYBOOK.cpy
    encoding: cp1144
    record: fixed
    float: ibm
    options:
      display_pic_always_string: true
    fields:
      id_cliente: lower(trim(src.host_cobol.SPE_ID_CLIENTE))
      saldo: map(src.host_cobol.SPE_SALDO)
      prodotto: concat("P", src.host_cobol.SPE_PRODOTTO)

  # --- trasformazioni
  - name: clienti_attivi                      # le righe escluse spariscono, non diventano scarti
    type: filter
    source: clienti
    rules:
      - saldo > -100

  - name: clienti_prodotti
    type: join
    left: clienti_attivi
    right: prodotti
    how: left
    on:
      - left: id_normalizzato
        right: id_cliente

  - name: rapporti
    type: mapping
    source: clienti_prodotti
    fields:
      id_cliente: map(src.clienti_attivi.id_normalizzato)
      saldo: map(src.clienti_attivi.saldo)
      credit: condition(saldo < 0, "false", "true")
      tipo_record: fixed("PROD0")
      num_clienti_categoria: window(count($rows), group_by(src.prodotti.categoria))
      saldo_massimo: window(max(saldo), group_by(id_cliente))
      prd_0: map(src.prodotti.prd_0)
      prd_1: map(src.prodotti.prd_1)

  - name: rapporti_ok
    type: validate
    source: rapporti
    rules:
      - not_null(num_clienti_categoria)
      - saldo_massimo < 2000

  - name: rapporti_per_prodotto
    type: expand
    source: rapporti_ok
    how: unpivot
    columns: [prd_0, prd_1]
    into: prodotto
    drop: [prd_0, prd_1]
    skip_null: true

  - name: prodotti_validi
    type: filter
    source: rapporti_per_prodotto
    rules:
      - prodotto != "CA07"

  - name: prodotti_unici
    type: reduce
    source: prodotti_validi
    group_by: [prodotto]
    keep: [min(saldo_massimo)]
    into: [saldo_massimo]
    maintain: [id_cliente]

  - name: tutti_i_prodotti
    type: union
    sources: [prodotti_unici, host_cobol]

targets:
  - source: tutti_i_prodotti
    schema: clienti_prodotto@1.0
    rejected: clienti_prodotto_scarti
    policy:
      acceptance: threshold
      threshold:
      scope: rows
      min_rate: 0.6

reconcile:
  - target: clienti_prodotto
    checks:
      - count_distinct(tgt.id_cliente) = count(src.clienti_attivi.$rows)

report:
  enabled: true
  debug: true
  path: target/reports
  name: clienti_prodotto.md
`;

describe('formato pipeline', () => {
  const errs = (y: string) => parseSpec(y, { copybooks: EXAMPLE_COPYBOOKS }).diagnostics.filter((d) => d.severity === 'error');

  it('l\'esempio e la regola completa si leggono senza errori', () => {
    expect(errs(PIPELINE_SPEC)).toEqual([]);
    expect(errs(FULL)).toEqual([]);
    const spec = parseSpec(FULL, { copybooks: EXAMPLE_COPYBOOKS }).spec!;
    expect(spec.format).toBe('pipeline');
    expect(spec.sources.find((s) => s.name === 'clienti_attivi')).toMatchObject({ kind: 'filter', rules: ['src.clienti.saldo > -100'] });
    // passi consecutivi letti una volta sola confluiscono in un target; il filtro dopo l'expand ne apre un altro
    expect(spec.targets.map((t) => `${t.name}${t.internal ? '*' : ''}`)).toEqual(['clienti_prodotto', 'rapporti_per_prodotto*']);
    expect(spec.targets[0]!.upstream).toEqual(['rapporti_per_prodotto']);
    expect(spec.targets[0]!.policy).toMatchObject({ acceptance: 'threshold', minRate: 0.6 });
    expect(spec.reduce[0]).toMatchObject({ groupBy: ['prodotto'], strict: ['id_cliente'], aggregate: [{ name: 'saldo_massimo', expr: 'min(saldo_massimo)' }] });
    expect(spec.addRows[0]!.source).toBe('host_cobol');
    expect(spec.sources.find((s) => s.name === 'host_cobol')).toMatchObject({ host: { displayAsText: true } });
    expect(spec.report).toMatchObject({ enabled: true, debug: true, name: 'clienti_prodotto.md' });
  });

  it('nomi solo con lettere, cifre e _', () => {
    const e = errs(FULL.replace(/host_cobol/g, 'host-cobol'));
    expect(e.some((d) => d.message.includes('nome "host-cobol" non valido'))).toBe(true);
  });

  it('gli errori tornano sulla riga del passo', () => {
    const y = FULL.replace('tipo_record: fixed("PROD0")', 'tipo_record: fixd("PROD0")');
    const e = errs(y);
    const line = y.split('\n').findIndex((l) => l.includes('fixd(')) + 1;
    expect(e.some((d) => d.message.includes('fixd') && d.line === line)).toBe(true);
    const v = errs(FULL.replace('- saldo_massimo < 2000', '- saldo_massim < 2000'));
    expect(v.some((d) => d.path.startsWith('pipeline[6].rules[1]'))).toBe(true);
  });

  it('passo inesistente o dichiarato dopo', () => {
    expect(errs(FULL.replace('source: rapporti_ok', 'source: rapporti_xx')).some((d) => d.message.includes('"rapporti_xx" inesistente'))).toBe(true);
    expect(errs(FULL.replace('left: clienti_attivi', 'left: rapporti')).some((d) => d.message.includes('va dichiarato prima'))).toBe(true);
  });

  it('keep a mappa: min_by/max_by scelgono la riga, con una sola chiave', () => {
    const r = parseSpec(PIPELINE_SPEC, { copybooks: EXAMPLE_COPYBOOKS }).spec!.reduce[0]!;
    expect(r).toMatchObject({ keep: 'min(saldo_massimo)', maintain: ['prodotto', 'id_cliente'] });
    const bad = errs(PIPELINE_SPEC.replace('id_cliente: min_by(id_cliente, saldo_massimo)', 'id_cliente: min_by(id_cliente, saldo_massimo)\n      prodotto2: max_by(prodotto2, saldo)'));
    expect(bad.length > 0).toBe(true);
  });

  it('conversione dal formato precedente: stesso modello interno', () => {
    const c = convertLegacy(EXAMPLE_SPEC, { copybooks: EXAMPLE_COPYBOOKS });
    expect(c.error).toBe(undefined);
    const a = parseSpec(EXAMPLE_SPEC, { copybooks: EXAMPLE_COPYBOOKS }).spec!;
    const b = parseSpec(c.yaml!, { copybooks: EXAMPLE_COPYBOOKS }).spec!;
    expect(b.format).toBe('pipeline');
    const norm = (s: typeof a) => JSON.stringify({ t: s.targets, m: s.mapping, e: s.expand, a: s.addRows, r: s.reduce.map((x) => ({ ...x, maintain: [...x.maintain].sort() })), s: s.sources });
    expect(norm(b)).toBe(norm(a));
    expect(c.yaml).toContain('# copia del valore con manipolazione (lowercase)');
    expect(convertLegacy(c.yaml!).error).toContain('già nel formato pipeline');
  });
});

