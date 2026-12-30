import { EXAMPLE_COPYBOOKS, EXAMPLE_INPUTS, EXAMPLE_SPEC, parseSpec } from '@mapping-lab/spec-model';
import { decodeDataset, fromBase64, parseCopybook, toBase64 } from '@mapping-lab/cobol';
import { describe, expect, it } from 'vitest';
import { parseCsv } from './csv';
import { runSpec } from './engine';

const ids = (r: ReturnType<typeof runSpec>) => r.targets[0]!.data.rows.map((x) => x.id);

describe('regola d’esempio', () => {
  const r = runSpec(EXAMPLE_SPEC, EXAMPLE_INPUTS, { copybooks: EXAMPLE_COPYBOOKS });
  const t = r.targets[0]!;

  it('viene accettata', () => {
    expect(r.status).toBe('ACCEPTED');
    expect(r.errors).toEqual([]);
    expect(t.policy).toMatchObject({ valid: 5, rejected: 1, passed: true });
  });

  it('produce le righe attese', () => {
    expect(ids(r)).toEqual(['R3.1', 'R1.2', 'R2.1', 'R6.1', 'A1', 'A2']);
    expect(t.data.columns).toEqual(['id_cliente', 'prodotto', 'saldo']);
    expect(t.data.rows[0]!.values).toEqual({ id_cliente: 'c002', prodotto: 'CC01', saldo: null });
  });

  it('scarta il cliente senza saldo, con il motivo', () => {
    expect(t.rejected).toHaveLength(1);
    expect(t.rejected[0]!.values.id_cliente).toBe('c003');
    expect(t.rejected[0]!.reasons[0]).toContain('not_null(saldo_massimo)');
  });

  it('calcola le window sul gruppo giusto', () => {
    const tr = t.traces['R3.1']!;
    expect(tr.fields.num_clienti_categoria!.value).toBe(3);
    expect(tr.fields.saldo_massimo!.value).toBe('-200');
    expect(tr.fields.credit!.value).toBe('false');
    expect(tr.origin).toEqual([
      { dataset: 'clienti', row: 2 },
      { dataset: 'prodotti', row: 2 },
    ]);
  });

  it('documenta la scelta della reduce', () => {
    const h = t.traces['R3.1']!.history.find((x) => x.phase === 'reduce')!;
    expect(h.text).toContain('scartate: R1.1, R6.2');
    const step = r.steps.find((s) => s.phase === 'reduce')!;
    expect(step.groups?.find((g) => g.key.prodotto === 'CC01')?.kept).toBe('R3.1');
  });

  it('legge il dataset host e scrive l’uscita host', () => {
    expect(t.data.rows.find((x) => x.id === 'A2')!.values).toEqual({ id_cliente: 'c901', prodotto: 'SPEC2', saldo: '-10.50' });
    expect(t.output).toMatchObject({ format: 'host', records: 6, recordLength: 16, errors: [] });
    const back = decodeDataset(fromBase64(t.output.base64!), parseCopybook(EXAMPLE_COPYBOOKS['OUT_CLIPROD.cpy']!), { encoding: 'cp1144' });
    expect(back.rows[5]).toEqual({ ID_CLIENTE: 'c901', PRODOTTO: 'SPEC2', SALDO: '-10.50' });
  });

  it('quadratura superata con i valori calcolati', () => {
    expect(t.reconcile[0]).toMatchObject({ passed: true });
    expect(t.reconcile[0]!.terms.map((x) => x.value)).toEqual([5, 5]);
  });
});

const base = (extra: string) => `key: t
sources:
  input:
    - name: a
      type: csv
targets:
  - schema: out
${extra}`;

describe('casi particolari', () => {
  it('policy strict: uno scarto basta a rifiutare', () => {
    const r = runSpec(
      base(`mapping:
  - target: out
    source: a
    fields:
      x: map(src.a.x)
    validate_post:
      - is_number(x)
policy:
  acceptance: strict
`),
      { a: 'x\n1\nabc\n' },
    );
    expect(r.status).toBe('REJECTED');
    expect(r.targets[0]!.rejected[0]!.values.x).toBe('abc');
  });

  it('quadratura fallita blocca, warn no', () => {
    const spec = (mode: string) =>
      base(`mapping:
  - target: out
    source: a
    fields:
      x: map(src.a.x)
reconcile:
  - target: out
    checks:
      - sum(tgt.x) = 10
policy:
  acceptance: lenient
  reconcile: ${mode}
`);
    expect(runSpec(spec('block'), { a: 'x\n1\n2\n' }).status).toBe('REJECTED');
    expect(runSpec(spec('warn'), { a: 'x\n1\n2\n' }).status).toBe('ACCEPTED');
    expect(runSpec(spec('block'), { a: 'x\n4\n6\n' }).targets[0]!.reconcile[0]!.terms).toEqual([
      { expr: 'sum(tgt.x)', value: '10' },
      { expr: '10', value: 10 },
    ]);
  });

  it('colonna inesistente: avviso e valore null', () => {
    const r = runSpec(base(`mapping:\n  - target: out\n    source: a\n    fields:\n      x: map(src.a.y)\n`), { a: 'x\n1\n' });
    const step = r.steps.find((s) => s.phase === 'mapping')!;
    expect(step.status).toBe('warning');
    expect(step.notes.join(' ')).toContain('src.a.y');
  });

  it('expand split e reduce con aggregati', () => {
    const r = runSpec(
      base(`mapping:
  - target: out
    source: a
    fields:
      k: map(src.a.k)
      tags: map(src.a.tags)
expand:
  - target: out
    how: split
    columns: [tags]
    separator: ";"
    into: tag
    drop: [tags]
reduce:
  - target: out
    group_by: [tag]
    keep: first
    maintain: [tag]
    aggregate:
      n: count($rows)
`),
      { a: 'k,tags\n1,a;b\n2,b\n3,\n' },
    );
    expect(r.targets[0]!.data.rows.map((x) => x.values)).toEqual([
      { tag: 'a', n: 1 },
      { tag: 'b', n: 2 },
    ]);
  });

  it('inner join scarta le righe senza corrispondenza', () => {
    const r = runSpec(
      `key: j
sources:
  input:
    - { name: a, type: csv }
    - { name: b, type: csv }
    - { name: ab, type: join, left: a, right: b, on: [{ left: id, right: id, type: inner }] }
targets: [{ schema: out }]
mapping:
  - target: out
    source: ab
    fields:
      id: map(src.a.id)
      v: map(src.b.v)
`,
      { a: 'id\n1\n2\n', b: 'id,v\n1,x\n' },
    );
    expect(r.targets[0]!.data.rows.map((x) => x.values)).toEqual([{ id: '1', v: 'x' }]);
    expect(r.steps.find((s) => s.phase === 'join')!.status).toBe('warning');
  });

  it('input mancante: stato ERROR', () => {
    const r = runSpec(base(`mapping:\n  - target: out\n    source: a\n    fields:\n      x: map(src.a.x)\n`), {});
    expect(r.status).toBe('ERROR');
  });

  it('specifica non valida: INVALID senza esecuzione', () => {
    const r = runSpec('key: x\n', {});
    expect(r.status).toBe('INVALID');
    expect(r.steps).toEqual([]);
  });
});

describe('host e PIC', () => {
  const spec = (out: string, field = 'pic(src.a.v, "S9(3)V9")') => `key: h
sources:
  input:
    - { name: a, type: csv }
targets:
  - schema: out
    output:
      format: host
      copybook: |
        01 R.
          05 V PIC ${out}.
mapping:
  - target: out
    source: a
    fields:
      v: ${field}
`;
  it('pic() rende null il valore che non entra, con la nota', () => {
    const r = runSpec(spec('S9(3)V9 COMP-3'), { a: 'v\n12.34\n12345\n' });
    const t = r.targets[0]!;
    expect(t.data.rows.map((x) => x.values.v)).toEqual(['12.3', null]);
    expect(t.traces['R2']!.fields.v!.note).toContain('supera 3 cifre intere');
  });
  it('le righe che non entrano nel tracciato di uscita sono scarti e bloccano l’esito', () => {
    const r = runSpec(spec('S9(2) COMP-3', 'map(src.a.v)'), { a: 'v\n12\n123\n' });
    const t = r.targets[0]!;
    expect(t.output.records).toBe(1);
    expect(t.output.errors[0]!.id).toBe('R2');
    expect(t.rejected[0]!.reasons[0]).toContain('supera le 2 cifre intere');
    expect(r.status).toBe('REJECTED');
  });
  it('implied() e fits_pic() su estratti in testo', () => {
    const r = runSpec(spec('S9(5)V99', 'implied(src.a.v, "S9(5)V99")').replace('    fields:', '    validate_post:\n      - fits_pic(v, "S9(3)V99")\n    fields:'), { a: 'v\n001234N\n9999999\n' });
    const t = r.targets[0]!;
    expect(t.data.rows.map((x) => x.values.v)).toEqual(['-123.45']);
    expect(t.rejected[0]!.values.v).toBe('99999.99');
  });
});

describe('aritmetica decimale', () => {
  it('somme e divisioni esatte, senza errori di virgola mobile', () => {
    const r = runSpec(
      `key: d
sources:
  input:
    - { name: a, type: csv }
targets: [{ schema: out }]
mapping:
  - target: out
    source: a
    fields:
      s: map(src.a.x + src.a.y)
      p: map(src.a.x * 3)
      q: map(src.a.x / 3)
      t: window(sum(s))
`,
      { a: 'x,y\n0.1,0.2\n123.4,404.5\n' },
    );
    expect(r.targets[0]!.data.rows.map((x) => x.values)).toEqual([
      { s: '0.3', p: '0.3', q: '0.033333333333333333', t: '528.2' },
      { s: '527.9', p: '370.2', q: '41.133333333333333333', t: '528.2' },
    ]);
  });
});

describe('csv', () => {
  it('virgolette, separatori e a capo nei campi', () => {
    const t = parseCsv('a;b\n"x;y";"riga\n2"\n"con ""apici""";\n', ';');
    expect(t.rows).toEqual([
      { a: 'x;y', b: 'riga\n2' },
      { a: 'con "apici"', b: null },
    ]);
  });
  it('where: il blocco mappa solo le righe che soddisfano il filtro (le altre non sono scarti)', () => {
    const spec = `key: t
version: 1
sources:
  input:
    - name: a
      type: csv
      separator: ","
    - name: b
      type: csv
      separator: ","
    - name: ab
      type: join
      left: a
      right: b
      how: full
      on:
        - left: id
          right: id
targets:
  - schema: solo_a@1
    rejected: solo_a_scarti
  - schema: entrambi@1
    rejected: diversi
mapping:
  - target: solo_a
    source: ab
    where: is_null(src.b.id)
    fields:
      id: map(src.a.id)
  - target: entrambi
    source: ab
    where: not_null(src.a.id) and not_null(src.b.id)
    fields:
      id: map(src.a.id)
      va: map(src.a.v)
      vb: map(src.b.v)
    validate_post:
      - va = vb
`;
    const r = runSpec(spec, { a: 'id,v\n1,x\n2,y\n3,z\n', b: 'id,v\n1,x\n2,k\n4,w\n' });
    const t = (n: string) => r.targets.find((x) => x.name === n)!;
    expect(t('solo_a').data.rows.map((x) => x.values.id)).toEqual(['3']);
    expect(t('solo_a').rejected).toEqual([]);
    expect(t('entrambi').data.rows.map((x) => x.values.id)).toEqual(['1']);
    expect(t('entrambi').rejected.map((x) => x.values.id)).toEqual(['2']);
  });

  it('campi calcolati sulle sorgenti: usabili nella on di una join e in più blocchi', () => {
    const spec = `key: t
version: 1
sources:
  input:
    - name: rapporti
      type: csv
      separator: ";"
      fields:
        CD_company: condition(src.rapporti.COD_ABI = "01025", "01", condition(src.rapporti.COD_ABI = "03069", "02", "99"))
        CHIAVE: concat(src.rapporti.CD_company, "-", src.rapporti.NUM)
    - name: societa
      type: csv
      separator: ";"
    - name: rs
      type: join
      left: rapporti
      right: societa
      how: left
      on:
        - left: CD_company
          right: CD_company
      fields:
        DESCR: coalesce(src.societa.DESCR, "sconosciuta")
targets:
  - schema: uscita@1
  - schema: conteggi@1
mapping:
  - target: uscita
    source: rs
    fields:
      chiave: map(src.rapporti.CHIAVE)
      societa: map(src.rs.DESCR)
  - target: conteggi
    source: rapporti
    where: src.rapporti.CD_company = "01"
    fields:
      num: map(src.rapporti.NUM)
`;
    const r = runSpec(spec, {
      rapporti: 'COD_ABI;NUM\n01025;1\n03069;2\n09999;3\n',
      societa: 'CD_company;DESCR\n01;Capogruppo\n02;Controllata\n',
    });
    expect(r.status).toBe('ACCEPTED');
    const t = (n: string) => r.targets.find((x) => x.name === n)!;
    expect(t('uscita').data.rows.map((x) => [x.values.chiave, x.values.societa])).toEqual([
      ['01-1', 'Capogruppo'],
      ['02-2', 'Controllata'],
      ['99-3', 'sconosciuta'],
    ]);
    expect(t('conteggi').data.rows.map((x) => x.values.num)).toEqual(['1']);
  });

  it('campi calcolati: errori di validazione (colonna sconosciuta, aggregato)', () => {
    const base = (f: string) => `key: t
version: 1
sources:
  input:
    - name: a
      type: csv
    - name: b
      type: csv
    - name: ab
      type: join
      left: a
      right: b
      on:
        - left: id
          right: id
      fields:
        ${f}
targets:
  - schema: x@1
mapping:
  - target: x
    source: ab
    fields:
      v: map(src.ab.k)
`;
    const msgs = (f: string) => parseSpec(base(f)).diagnostics.filter((d) => d.severity === 'error').map((d) => d.message).join(' | ');
    expect(msgs('k: map(src.a.id)')).toBe('');
    expect(msgs('k: sum(src.a.id)')).toContain('aggregato');
    expect(msgs('k: map(src.ab.altro)')).toContain('colonna "altro"');
  });

  it('distinct: una riga per chiave, nuovo namespace utilizzabile nelle join', () => {
    const spec = `key: t
version: 1
sources:
  input:
    - name: deroghe
      type: csv
    - name: listino
      type: csv
    - name: rapporti
      type: distinct
      source: deroghe
      by: [abi, rapporto]
      fields:
        societa: condition(src.rapporti.abi = "01025", "01", "99")
    - name: rl
      type: join
      left: rapporti
      right: listino
      how: inner
      on:
        - left: societa
          right: societa
    - name: completo
      type: join
      left: rl
      right: deroghe
      how: left
      on:
        - left: rapporti.rapporto
          right: rapporto
        - left: cond
          right: cond
targets:
  - schema: x@1
mapping:
  - target: x
    source: completo
    fields:
      rapporto: map(src.rapporti.rapporto)
      cond: map(src.listino.cond)
      valore: coalesce(src.deroghe.v, src.listino.std)
`;
    const r = runSpec(spec, {
      deroghe: 'abi,rapporto,cond,v\n01025,R1,A,9\n01025,R1,B,8\n01025,R2,A,7\n',
      listino: 'societa,cond,std\n01,A,1\n01,B,2\n01,C,3\n',
    });
    expect(r.status).toBe('ACCEPTED');
    const rows = r.targets[0]!.data.rows.map((x) => `${x.values.rapporto}${x.values.cond}=${x.values.valore}`);
    expect(rows).toEqual(['R1A=9', 'R1B=8', 'R1C=3', 'R2A=7', 'R2B=2', 'R2C=3']);
  });

  it('timeline: standard, poi la deroga nel suo periodo, poi di nuovo lo standard; senza buchi né sovrapposizioni', () => {
    const spec = `key: t
version: 1
sources:
  input:
    - name: std
      type: csv
    - name: der
      type: csv
targets:
  - schema: v@1
mapping:
  - target: v
    source: std
    fields:
      rap: map(src.std.rap)
      dal: map(src.std.dal)
      al: map(src.std.al)
      origine: fixed("STANDARD")
      prio: fixed(1)
      valore: map(src.std.valore)
  - target: v
    source: der
    fields:
      rap: map(src.der.rap)
      dal: map(src.der.dal)
      al: map(src.der.al)
      origine: fixed("DEROGA")
      prio: fixed(2)
      valore: map(src.der.valore)
timeline:
  - target: v
    group_by: [rap]
    from: dal
    to: al
    priority: prio
    merge: [origine, valore]
`;
    const r = runSpec(spec, {
      std: 'rap,dal,al,valore\nR1,2026-01-01,9999-12-31,10\nR2,2026-01-01,2026-06-30,5\nR2,2026-07-01,,6\n',
      der: 'rap,dal,al,valore\nR1,2026-03-01,2026-03-31,7\nR1,2026-03-15,2026-04-10,8\nR2,2026-06-01,2026-07-15,9\nR3,2026-01-01,2026-01-31,1\nR1,data,2026-01-01,0\n',
    });
    const rows = r.targets[0]!.data.rows.map((x) => `${x.values.rap} ${x.values.dal}→${x.values.al ?? ''} ${x.values.origine} ${x.values.valore}`);
    expect(rows).toEqual([
      'R1 2026-01-01→2026-02-28 STANDARD 10',
      'R1 2026-03-01→2026-03-14 DEROGA 7',
      'R1 2026-03-15→2026-04-10 DEROGA 8',
      'R1 2026-04-11→9999-12-31 STANDARD 10',
      'R2 2026-01-01→2026-05-31 STANDARD 5',
      'R2 2026-06-01→2026-07-15 DEROGA 9',
      'R2 2026-07-16→ STANDARD 6',
      'R3 2026-01-01→2026-01-31 DEROGA 1',
    ]);
    const st = r.steps.find((x) => x.phase === 'timeline')!;
    expect(st.notes.join(' ')).toContain('1 riga ignorata');
  });

  it('order: ordinamento (null, numeri, testi; desc) e progressivo per gruppo con zeri davanti', () => {
    const spec = `key: o
version: 1.0.0
sources:
  input:
    - name: r
      type: csv
targets:
  - schema: t@1.0
    rejected: t_scarti
mapping:
  - target: t
    source: r
    fields:
      rap: map(src.r.rap)
      cdz: map(src.r.cdz)
order:
  - target: t
    by: [rap, cdz desc]
    number:
      field: id
      per: [rap]
      start: 7
      width: 4
`;
    const r = runSpec(spec, { r: 'rap,cdz\nB,1\nA,10\n,x\nB,X\nA,9\nA,X\n' });
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(r.targets[0]!.data.rows.map((x) => `${x.values.id} ${x.values.rap ?? '-'} ${x.values.cdz}`)).toEqual([
      '0007 - x',
      '0008 A X',
      '0008 A 10',
      '0008 A 9',
      '0009 B X',
      '0009 B 1',
    ]);
    const bad = runSpec(spec.replace('per: [rap]', 'per: [cdz]'), { r: 'rap,cdz\nA,1\n' });
    expect(bad.diagnostics.some((d) => d.severity === 'error' && d.message.includes('i primi di by'))).toBe(true);
  });

  it('sorgente di tipo target: legge le righe valide dopo la linea temporale', () => {
    const spec = `key: t
version: 1.0.0
sources:
  input:
    - name: p
      type: csv
    - name: linea
      type: target
      target: tl
      fields:
        deco: add_days(src.linea.dal, -1)
targets:
  - schema: host@1.0
  - schema: tl@1.0
mapping:
  - target: tl
    source: p
    fields:
      k: map(src.p.k)
      dal: map(src.p.dal)
      al: map(src.p.al)
      origine: map(src.p.o)
      pr: condition(src.p.o = "D", 2, 1)
  - target: host
    source: linea
    where: src.linea.origine = "S"
    fields:
      k: map(src.linea.k)
      deco: map(src.linea.deco)
      scad: map(src.linea.al)
timeline:
  - target: tl
    group_by: [k]
    from: dal
    to: al
    priority: pr
`;
    const r = runSpec(spec, { p: 'k,dal,al,o\nA,2026-01-01,9999-12-31,S\nA,2026-03-01,2026-03-10,D\n' });
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(r.targets.map((t) => t.name)).toEqual(['host', 'tl']);
    expect(r.targets[0]!.data.rows.map((x) => `${x.values.deco} ${x.values.scad}`)).toEqual(['2025-12-31 2026-02-28', '2026-03-10 9999-12-31']);
    const cyc = runSpec(spec.replace('source: p\n    fields:\n      k: map(src.p.k)', 'source: linea\n    fields:\n      k: map(src.linea.k)'), { p: 'k\n' });
    expect(cyc.diagnostics.some((d) => d.severity === 'error' && d.message.includes('ciclo'))).toBe(true);
  });

  it('add_days', () => {
    const r = runSpec(base(`mapping:
  - target: out
    source: a
    fields:
      x: add_days(src.a.d, src.a.n)`), { a: 'd,n\n2024-02-28,1\n2024-03-01,-1\n9999-12-31,1\n2023-02-30,1\n,1\n0099-01-01,-1\n' });
    expect(r.targets[0]!.data.rows.map((x) => x.values.x)).toEqual(['2024-02-29', '2024-02-29', '9999-12-31', null, null, '0098-12-31']);
  });

  it('formato pipeline: filter, validate, reduce con maintain, union, scarti dei passi a monte, report', () => {
    const spec = `key: anagrafica.prodotto_cliente.full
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
    const inputs = { clienti: EXAMPLE_INPUTS.clienti!, prodotti: EXAMPLE_INPUTS.prodotti!, host_cobol: EXAMPLE_INPUTS.speciale! } as never;
    const r = runSpec(spec, inputs, { copybooks: EXAMPLE_COPYBOOKS });
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(r.targets.map((t) => t.name)).toEqual(['clienti_prodotto']);
    const t = r.targets[0]!;
    // CC01 ha due clienti diversi: maintain [id_cliente] manda il gruppo negli scarti
    expect(t.data.rows.map((x) => `${x.values.prodotto} ${x.values.id_cliente}`)).toEqual(['DR05 c001', 'CC02 c005', 'PSPEC1 c900', 'PSPEC2 c901']);
    expect(t.rejected.map((x) => x.reasons[0])).toEqual(['maintain id_cliente: valori diversi nel gruppo prodotto="CC01" ("c001", "c005")', 'maintain id_cliente: valori diversi nel gruppo prodotto="CC01" ("c001", "c005")']);
    expect(t.policy.rate).toBe(0.5); // 2 valide su 4 arrivate al reduce (le righe aggiunte dalla union non contano)
    expect(r.steps.find((s) => s.title.startsWith('Filtro clienti_attivi'))!.rowsOut).toBe(3);
    expect(r.report).toContain('| clienti_prodotto | 4 | 2 | RIFIUTATO |');
    expect(r.report).toContain('## Dati dei passi');
    // con saldo_massimo < 1000 la validate scarta c001: gli scarti a monte contano nel target
    const r2 = runSpec(spec.replace('saldo_massimo < 2000', 'saldo_massimo < 1000'), inputs, { copybooks: EXAMPLE_COPYBOOKS });
    expect(r2.targets[0]!.rejected.map((x) => x.reasons[0]!.split(':')[0])).toEqual(['rapporti_per_prodotto', 'rapporti_per_prodotto']);
    expect(r2.targets[0]!.policy.passed).toBe(false);
  });

  it('display_pic_always_string: i numeri DISPLAY restano testo con gli zeri', () => {
    const spec = `key: d
version: 1.0.0
pipeline:
  - name: h
    type: host
    encoding: latin1
    record: lines
    options:
      display_pic_always_string: true
    copybook: |
      01 R.
        05 A PIC 9(5).
        05 B PIC S9(3)V99.
  - name: m
    type: mapping
    source: h
    fields:
      a: map(A)
      b: map(B)
targets:
  - source: m
    schema: out@1.0
`;
    const r = runSpec(spec, { h: { content: toBase64(Uint8Array.from('0012300120\n000001234}\n', (c) => c.charCodeAt(0))), format: 'binary' } });
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(r.targets[0]!.data.rows.map((x) => `${x.values.a} ${x.values.b}`)).toEqual(['00123 001.20', '00000 -123.40']);
  });
});

