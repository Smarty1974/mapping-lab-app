import { runSpec } from '@mapping-lab/rule-engine';
import { EXAMPLE_COPYBOOKS, EXAMPLE_INPUTS, EXAMPLE_SPEC, parseSpec, setSparkSqlBlock, setYamlKey } from '@mapping-lab/spec-model';
import { describe, expect, it } from 'vitest';
import { generate } from './generate';
import { runConfigYaml } from './config';
import { previewSparkSql, sparkSqlScript } from './sparksql/generate';
import { editsFromText } from './sparksql/statements';
import { zipFiles } from './zip';

const copybooks = EXAMPLE_COPYBOOKS;
const expected = runSpec(EXAMPLE_SPEC, EXAMPLE_INPUTS, { maxRows: 1e9, copybooks });
const fixtures = { inputs: EXAMPLE_INPUTS, expected };

describe('Quarkus', () => {
  const r = generate('quarkus', EXAMPLE_SPEC, { packageName: 'it.banca.regole', fixtures, copybooks });
  const base = 'src/main/java/it/banca/regole';

  it('produce progetto, runtime, pipeline, risorsa REST e test', () => {
    for (const f of ['pom.xml', `${base}/runtime/F.java`, `${base}/runtime/Ops.java`, `${base}/rule/AnagraficaProdottoClientePipeline.java`, `${base}/rule/AnagraficaProdottoClienteResource.java`])
      expect(Object.keys(r.files)).toContain(f);
    expect(r.files['src/test/resources/fixtures/laboratorio/expected/status.txt']).toBe('ACCEPTED\n');
    expect(r.files[`${base}/rule/AnagraficaProdottoClienteLayouts.java`]).toContain('new Field("SPE_SALDO", "SPE-SALDO", 5, 5, Usage.PACKED');
    expect(r.files['src/test/resources/fixtures/laboratorio/inputs/speciale.dat']).toBeInstanceOf(Uint8Array);
    expect(r.files['src/main/resources/rules/anagrafica.prodotto_cliente.yaml']).toBe(EXAMPLE_SPEC);
  });

  it('traduce le espressioni in Java', () => {
    const p = r.files[`${base}/rule/AnagraficaProdottoClientePipeline.java`]!;
    expect(p).toContain('F.lower(r.get("clienti", "id"))');
    expect(p).toContain('Ops.window(s, m, (r, t) -> Arrays.<Object>asList(t.get("id_cliente")), (r, t) -> t.get("saldo"), "max")');
    expect(p).toContain('Ops.reduce(rows,');
    expect(p).toContain('res.applyPolicy(tr, "threshold", 0.75, true);');
    expect(p).toContain('Ops.loadHost("speciale"');
    expect(p).toContain('F.pic(r.get("speciale", "SPE_SALDO"), "S9(9)V99")');
    expect(p).toContain('Ops.writeHost(tr, AnagraficaProdottoClienteLayouts.OUT_CLIENTI_PRODOTTO');
  });

  it('esporta i risultati attesi come CSV', () => {
    expect(String(r.files['src/test/resources/fixtures/laboratorio/expected/clienti_prodotto.csv']).split('\n')[0]).toBe('id_cliente,prodotto,saldo');
    expect(r.files['src/test/resources/fixtures/laboratorio/inputs/clienti.csv']).toBe(EXAMPLE_INPUTS.clienti);
    expect((r.files['src/test/resources/fixtures/laboratorio/expected/clienti_prodotto.out.dat'] as Uint8Array).length).toBe(96);
  });
});

describe('Spark', () => {
  const r = generate('spark', EXAMPLE_SPEC, { fixtures, copybooks });
  const job = r.files['src/main/java/it/mappinglab/rules/spark/AnagraficaProdottoClienteJob.java']!;

  it('usa le Column API con window e row_number', () => {
    expect(job).toContain('S.agg("max", col("saldo"), S.w(col("id_cliente")))');
    expect(job).toContain('posexplode(array(col("prd_0"), col("prd_1")))');
    expect(job).toContain('row_number().over(Window.partitionBy(col("prodotto"))');
    expect(job).toContain('spark.read().parquet(paths.get("prodotti"))');
    expect(job).toContain('S.readHost(spark, paths.get("speciale")');
    expect(job).toContain('S.PIC.apply(col("speciale__SPE_SALDO").cast("string"), lit("S9(9)V99"))');
    expect(job).toContain('out.hostOutput = S.writeHost(d,');
  });

  it('segnala le differenze di semantica', () => {
    expect(r.warnings.some((w) => w.includes('join confrontano le chiavi come testo'))).toBe(true);
  });
});

describe('generate', () => {
  it('rifiuta una regola con errori', () => {
    expect(() => generate('quarkus', 'key: x\n')).toThrow('errori');
  });
  it('copybook mancante: errore chiaro', () => {
    expect(() => generate('quarkus', EXAMPLE_SPEC)).toThrow('MY_COPYBOOK.cpy');
  });
  it('più scenari: un test per ciascuno', () => {
    const r = generate('quarkus', EXAMPLE_SPEC, { copybooks, scenarios: [{ name: 'Base', inputs: EXAMPLE_INPUTS, expected }, { name: 'Fine mese è', inputs: EXAMPLE_INPUTS, expected }] });
    const t = String(r.files['src/test/java/it/mappinglab/rules/rule/AnagraficaProdottoClientePipelineTest.java']);
    expect(t).toContain('void base()');
    expect(t).toContain('void fine_mese_e()');
  });
  it('senza dati di prova avvisa che mancano i test', () => {
    const r = generate('quarkus', EXAMPLE_SPEC, { copybooks });
    expect(Object.keys(r.files).some((f) => f.includes('/test/'))).toBe(false);
    expect(r.warnings[0]).toContain('senza test');
  });
});

describe('zip', () => {
  it('scrive un archivio con intestazioni e directory centrale', () => {
    const z = zipFiles({ 'a.txt': 'ciao', 'cartella/b.txt': 'è' }, 'root');
    expect([z[0], z[1], z[2], z[3]]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const end = z.length - 22;
    expect([z[end], z[end + 1], z[end + 2], z[end + 3]]).toEqual([0x50, 0x4b, 0x05, 0x06]);
    expect(z[end + 10]).toBe(2);
  });
});

describe('Spark SQL', () => {
  const r = generate('spark-sql', EXAMPLE_SPEC, { packageName: 'it.banca.regole', fixtures, copybooks });
  const base = 'src/main/java/it/banca/regole';
  const sql = String(r.files['src/main/resources/sql/anagrafica.prodotto_cliente.sql']);

  it('produce script SQL, job, test e pom per Spark 3.5.3', () => {
    for (const f of ['pom.xml', `${base}/spark/AnagraficaProdottoClienteSqlJob.java`, `${base}/spark/S.java`, 'src/test/java/it/banca/regole/spark/AnagraficaProdottoClienteSqlJobTest.java'])
      expect(Object.keys(r.files)).toContain(f);
    expect(r.files['pom.xml']).toContain('<spark.version>3.5.3</spark.version>');
    expect(r.files['pom.xml']).toContain('<scala.binary.version>2.12</scala.binary.version>');
  });

  it('usa solo SQL nativo, cache e viste per dati, scarti, conteggi e quadrature', () => {
    expect(sql).toContain('CREATE OR REPLACE TEMPORARY VIEW `src_cp` AS');
    expect(sql).toContain('LEFT OUTER JOIN `src_prodotti` r');
    expect(sql).toContain('CACHE LAZY TABLE `mb_clienti_prodotto`');
    expect(sql).toContain('LATERAL VIEW POSEXPLODE(array(');
    expect(sql).toContain('min_by(named_struct(');
    expect(sql).toContain('CREATE OR REPLACE TEMPORARY VIEW `chk_clienti_prodotto` AS');
    expect(/\bS\.(ADD|SUB|MUL)\b/.test(sql)).toBe(false);
    // la PIC è l'unica UDF
    expect(sql).toContain("ml_pic(");
    const job = String(r.files[`${base}/spark/AnagraficaProdottoClienteSqlJob.java`]);
    expect(job).toContain('spark.udf().register("ml_pic"');
    expect(job).toContain('conf.setIfMissing("spark.sql.adaptive.enabled", "true");');
  });

  it('Spark SQL: lettura dal percorso ufficiale con i copybook e configurazione degli input/uscite', () => {
    const yaml = EXAMPLE_SPEC.replace('  - name: speciale ', '  - name: speciale\n    path: /prod/in/speciale.dat\n    # ').replace('      copybook: OUT_CLIPROD.cpy', '      copybook: OUT_CLIPROD.cpy\n      path: /prod/out/clienti_prodotto.dat');
    const spec = parseSpec(yaml).spec!;
    const w: string[] = [];
    const s = sparkSqlScript(spec, { copybooks: EXAMPLE_COPYBOOKS, scenarios: [{ name: 'x', inputs: EXAMPLE_INPUTS, expected: undefined as never }] }, w);
    expect(s.sql).toContain('SET mappinglab.input.speciale=/prod/in/speciale.dat;');
    expect(s.sql).toContain("USING binaryFile\nOPTIONS (path '${mappinglab.input.speciale}')");
    expect(s.sql).toContain('CREATE OR REPLACE TEMPORARY VIEW `in_speciale` AS');
    expect(s.sql).toContain("decode(substr(rec, 1, 5), 'IBM01144')");
    expect(s.sql).toContain('tgt_clienti_prodotto → /prod/out/clienti_prodotto.dat');
    expect(s.transformSql.includes('SET mappinglab')).toBe(false);
    expect(w.some((x) => x.includes('percorso ufficiale non indicato per clienti, prodotti'))).toBe(true);
    const r = generate('spark-sql', yaml, { copybooks: EXAMPLE_COPYBOOKS });
    const job = String(Object.entries(r.files).find(([k]) => k.endsWith('SqlJob.java'))![1]);
    expect(job).toContain('INPUTS.put("speciale", "/prod/in/speciale.dat");');
    expect(job).toContain('OUTPUTS.put("clienti_prodotto", "/prod/out/clienti_prodotto.dat");');
    expect(job).toContain('RECORDS.put("speciale", "fixed");');
    const cfg = runConfigYaml(spec, EXAMPLE_COPYBOOKS);
    expect(cfg).toContain('    path: /prod/in/speciale.dat');
    expect(cfg).toContain('    java_charset: IBM01144');
    expect(cfg).toContain('  - file: copybooks/OUT_CLIPROD.cpy');
  });

  it('Spark SQL modificato a mano: dallo script allo YAML e ritorno', () => {
    const spec0 = parseSpec(EXAMPLE_SPEC).spec!;
    const opts = { copybooks: EXAMPLE_COPYBOOKS, inputs: EXAMPLE_INPUTS };
    const p0 = previewSparkSql(spec0, opts);
    const cache = p0.statements.find((x) => x.key.startsWith('cache:'))!;
    const view = p0.statements.find((x) => x.key.startsWith('view:m_'))!;
    const mod = view.sql.replace(/^SELECT /m, () => 'SELECT /* rivisto */ ');
    let draft = p0.sql.replace(view.sql + ';', () => `${mod};\n\nCREATE OR REPLACE TEMPORARY VIEW \`mia_vista\` AS\nSELECT 1 AS uno;`);
    draft = draft.replace(cache.sql + ';', () => '');
    draft = draft.replace('SET mappinglab.input.clienti=<percorso di clienti>;', 'SET mappinglab.input.clienti=/prod/clienti.csv;');
    const r = editsFromText(p0.statements, draft);
    expect(r.paths).toEqual({ clienti: '/prod/clienti.csv' });
    expect(r.edits.map((e) => (e.key ? `${e.key}${e.remove ? ' tolta' : ''}` : `dopo ${e.after}`))).toEqual([view.key, `dopo ${view.key}`, `${cache.key} tolta`]);
    let yaml = setSparkSqlBlock(EXAMPLE_SPEC, r.edits);
    yaml = (setYamlKey(yaml, { kind: 'source', name: 'clienti' }, 'path', '/prod/clienti.csv') as { yaml: string }).yaml;
    const parsed = parseSpec(yaml);
    expect(parsed.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const p1 = previewSparkSql(parsed.spec!, opts);
    expect(p1.sql).toContain('SELECT /* rivisto */');
    expect(p1.sql).toContain('CREATE OR REPLACE TEMPORARY VIEW `mia_vista` AS');
    expect(p1.sql.includes(cache.sql + ';')).toBe(false);
    expect(p1.statements.filter((x) => x.origin !== 'generated').map((x) => x.origin).sort()).toEqual(['added', 'modified', 'removed']);
    // rieditare senza cambiare nulla non aggiunge modifiche; togliere la modifica torna allo YAML puro
    expect(editsFromText(p1.statements, p1.sql).changes).toBe(0);
    expect(setSparkSqlBlock(yaml, []).includes('spark_sql')).toBe(false);
    // lo YAML cambia la vista modificata (una colonna in più nel target): la modifica è segnalata da rivedere
    const yaml2 = yaml.replace('      saldo: map(src.clienti.saldo)', '      saldo: map(src.clienti.saldo)\n      saldo_bis: map(src.clienti.saldo)');
    const p2 = previewSparkSql(parseSpec(yaml2).spec!, opts);
    expect(p2.statements.find((x) => x.key === view.key)!.stale).toBe(true);
    expect(p2.warnings.some((x) => x.includes(`${view.key} modificata a mano, ma nel frattempo lo YAML l'ha cambiata`))).toBe(true);
    expect(p2.sql).toContain('⚠ lo YAML è cambiato dopo la modifica');
  });
});

describe('sorgente di tipo target', () => {
  const yaml = `key: t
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
  - schema: ad@1.0
mapping:
  - target: tl
    source: p
    where: src.p.o != "X"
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
  - target: ad
    source: p
    fields:
      d: map(src.p.dal)
      x: add_days(src.p.dal, src.p.n)
timeline:
  - target: tl
    group_by: [k]
    from: dal
    to: al
    priority: pr
`;
  const inputs = { p: 'k,dal,al,o,n\nA,2026-01-01,9999-12-31,S,1\nA,2026-03-01,2026-03-10,D,-1\n' };
  const fx = { inputs, expected: runSpec(yaml, inputs, { maxRows: 1e9 }) };

  it('Spark SQL: la vista della sorgente legge tgt_<target>, dopo averlo calcolato', () => {
    const sql = sparkSqlScript(parseSpec(yaml).spec!, { fixtures: fx }, []).transformSql;
    const at = sql.indexOf('CREATE OR REPLACE TEMPORARY VIEW `src_linea`');
    const tgt = sql.indexOf('CREATE OR REPLACE TEMPORARY VIEW `tgt_tl`');
    expect(tgt > 0 && at > tgt && sql.indexOf('`m_host_1`') > at).toBe(true);
    expect(sql).toContain("date_format(date_add(TRY_CAST(");
  });

  it('Quarkus e Spark: il target si calcola prima della sorgente', () => {
    const q = generate('quarkus', yaml, { packageName: 'it.x', fixtures: fx });
    const pipe = Object.entries(q.files).find(([f]) => f.endsWith('Pipeline.java'))![1] as string;
    expect(pipe).toContain('RunResult.Target tTl = targetTl(res, srcP, null);');
    expect(pipe).toContain('List<SrcRow> srcLinea = Ops.fromTarget("linea", tTl, columns);');
    expect(pipe).toContain('F.addDays(');
    const sp = generate('spark', yaml, { packageName: 'it.x', fixtures: fx });
    const job = Object.entries(sp.files).find(([f]) => f.endsWith('Job.java'))![1] as string;
    expect(job).toContain('Dataset<Row> inLinea = S.prefix(res.targets.get("tl").data, "linea");');
  });
});

