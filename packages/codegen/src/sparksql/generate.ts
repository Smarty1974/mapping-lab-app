import { columnsOf } from '@mapping-lab/cobol';
import { FUNCTIONS, parseExpr, printExpr, walkExpr, type Expr, type Source, type Spec } from '@mapping-lab/spec-model';
import { hostLayouts, layoutsJava } from '../hostgen';
import { Code, jnum, jstr, pascal, toJava, type JavaCtx } from '../java';
import { columnPlan, DEFAULTS, fixtureSeparator, namespacesOf, scenariosOf, type CodegenOptions, type CodegenResult, type GeneratedFiles, type Scenario } from '../model';
import { fixtureFiles } from '../quarkus/generate';
import { quarkusRuntime } from '../quarkus/runtime';
import { jobTest, pom, sparkHelpers } from '../spark/generate';
import { aggSql, DEC, DEC_MUL, key, orderSql, q, sq, str, timelineSql, toSql, truthy, type Kind, type Sql, type SqlCtx } from './expr';

/** Versione di Spark del progetto Spark SQL. */
export const SPARK_SQL_VERSION = '3.5.3';

const MAX_CACHE = "OPTIONS ('storageLevel' 'MEMORY_AND_DISK')";

type Call = Extract<Expr, { type: 'call' }>;

/** Una query della quadratura: il valore di ogni aggregato è una colonna `qN` della vista `chk_<target>`. */
interface CheckPlan {
  check: string;
  ast: Expr;
  terms: Map<Call, string>;
}

interface TargetPlan {
  name: string;
  rejected: string;
  checks: CheckPlan[];
}

export interface SqlScript {
  sql: string;
  targets: TargetPlan[];
  udfs: Set<string>;
}

/**
 * Genera un progetto Spark SQL (Spark 3.5.3): la regola diventa uno script SQL di viste temporanee, eseguito da un job Java
 * che legge gli input, applica la policy e scrive dati e scarti.
 */
export function generateSparkSql(spec: Spec, opts: CodegenOptions = {}): CodegenResult {
  const pkg = opts.packageName ?? DEFAULTS.packageName;
  const name = pascal(spec.key);
  const artifactId = opts.artifactId ?? `${spec.key.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}-spark-sql`;
  const groupId = opts.groupId ?? DEFAULTS.groupId;
  const warnings: string[] = [];
  const pdir = `src/main/java/${pkg.replace(/\./g, '/')}`;
  const tdir = `src/test/java/${pkg.replace(/\./g, '/')}`;
  const runtime = quarkusRuntime(pkg);
  const pick = (f: string) => Object.entries(runtime).find(([k]) => k.endsWith(`/${f}`))!;
  const hl = hostLayouts(spec, opts.copybooks);
  const refs = [...hl.inputs.values(), ...hl.outputs.values()];
  const script = sparkSqlScript(spec, opts, warnings);
  const sqlPath = `sql/${spec.key}.sql`;

  const files: GeneratedFiles = {
    'pom.xml': pom(groupId, artifactId, spec, opts.sparkVersion ?? SPARK_SQL_VERSION, opts.javaVersion ?? 17, `${pkg}.spark.${name}SqlJob`, '2.12'),
    '.gitignore': 'target/\n.idea/\n*.iml\n.vscode/\nspark-warehouse/\nmetastore_db/\n',
    [pick('F.java')[0]]: pick('F.java')[1],
    [pick('Csv.java')[0]]: pick('Csv.java')[1],
    [pick('Pic.java')[0]]: pick('Pic.java')[1],
    [pick('Host.java')[0]]: pick('Host.java')[1],
    [`${pdir}/spark/S.java`]: sparkHelpers(pkg),
    [`src/main/resources/${sqlPath}`]: script.sql,
    [`${pdir}/spark/${name}SqlJob.java`]: sqlJob(spec, pkg, name, sqlPath, script, hl),
  };
  if (refs.length) files[`${pdir}/spark/${name}Layouts.java`] = layoutsJava(`${pkg}.spark`, `${name}Layouts`, refs);
  if (opts.specText) files[`src/main/resources/rules/${spec.key}.yaml`] = opts.specText;
  const scenarios = scenariosOf(opts);
  if (scenarios.length) {
    Object.assign(files, fixtureFiles(spec, scenarios));
    files[`${tdir}/spark/${name}SqlJobTest.java`] = jobTest(spec, pkg, name, scenarios, hl, `${name}SqlJob`, (inputs) => `${name}SqlJob.transform(spark, ${inputs})`, `${name}SqlJob.readFixtures(spark, paths, seps)`);
  } else warnings.push('Nessun dato di prova: il progetto è generato senza test. Esegui la regola nel laboratorio prima di generare per includerli.');
  if (spec.mapping.some((m) => m.fields.some((f) => /[*/]/.test(f.expr))))
    warnings.push(`Spark SQL: * e / lavorano in ${DEC_MUL} (fino a 10 cifre intere e 9 decimali per operando, risultato esatto fino a 17 decimali); oltre, il valore diventa null.`);
  warnings.push('Spark SQL: first/last e la scelta tra righe a pari merito seguono l’ordine di lettura, che dopo join e shuffle non è garantito; le divisioni hanno meno decimali del laboratorio.');
  files['README.md'] = readme(spec, name, artifactId, pkg, sqlPath, scenarios.length > 0);
  return { files, warnings: [...new Set(warnings)], testCommand: 'mvn test' };
}

/** Anteprima dello script Spark SQL per il laboratorio: le colonne degli input si prendono dai dati di prova indicati. */
export function previewSparkSql(spec: Spec, opts: { copybooks?: Record<string, string>; inputs?: Scenario['inputs'] } = {}): { sql: string; warnings: string[] } {
  const warnings: string[] = [];
  const scenarios: Scenario[] = opts.inputs ? [{ name: 'anteprima', inputs: opts.inputs, expected: undefined as never }] : [];
  const { sql } = sparkSqlScript(spec, { copybooks: opts.copybooks, scenarios }, warnings);
  return { sql, warnings: [...new Set(warnings)] };
}

// ───────────────────────────── script SQL ─────────────────────────────

/** Colonne note degli input: dal copybook o dall'intestazione dei dati di prova. */
function knownColumns(spec: Spec, opts: CodegenOptions): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let hl: ReturnType<typeof hostLayouts> | null = null;
  try {
    hl = hostLayouts(spec, opts.copybooks);
  } catch {
    hl = null;
  }
  const scenarios = scenariosOf(opts);
  for (const s of spec.sources) {
    if (s.kind !== 'file') continue;
    const lay = hl?.inputs.get(s.name);
    if (lay) {
      out.set(s.name, columnsOf(lay.layout));
      continue;
    }
    for (const sc of scenarios) {
      const v = sc.inputs[s.name];
      const text = typeof v === 'string' ? v : v && v.format !== 'binary' ? v.content : '';
      if (!text) continue;
      const first = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
      const sep = fixtureSeparator(spec, s.name, text);
      out.set(
        s.name,
        first.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, '$1')),
      );
      break;
    }
  }
  return out;
}

/** Tutte le chiamate di aggregato fuori da window. */
function aggregates(e: Expr): Call[] {
  const out: Call[] = [];
  const visit = (n: Expr) => {
    if (n.type === 'call') {
      if (FUNCTIONS[n.name]?.kind === 'window') return;
      if (FUNCTIONS[n.name]?.kind === 'aggregate') {
        out.push(n);
        return;
      }
      n.args.forEach(visit);
    } else if (n.type === 'bin') {
      visit(n.left);
      visit(n.right);
    } else if (n.type === 'unary') visit(n.arg);
  };
  visit(e);
  return out;
}

const usesCall = (e: Expr, names: string[]) => {
  let found = false;
  walkExpr(e, (n) => {
    if (n.type === 'call' && names.includes(n.name)) found = true;
  });
  return found;
};

/** Riferimenti ai campi del target (tgt.x o x). */
function tgtRefs(e: Expr): string[] {
  const out: string[] = [];
  walkExpr(e, (n) => {
    if (n.type === 'ref' && n.path[0] !== 'src' && n.path[n.path.length - 1] !== '$rows') out.push(n.path[0] === 'tgt' || n.path[0] === 'rej' ? n.path[1]! : n.path[0]!);
  });
  return out;
}

/** Campi di un passo divisi per livelli: un campo va dopo quelli da cui dipende (proiezioni annidate, poi fuse da Catalyst). */
function levels<T extends { name: string }>(fields: T[], deps: (f: T) => string[]): T[][] {
  const lv = new Map<string, number>();
  const names = new Set(fields.map((f) => f.name));
  for (const f of fields) {
    const own = deps(f).filter((d) => names.has(d) && d !== f.name && lv.has(d));
    lv.set(f.name, own.length ? Math.max(...own.map((d) => lv.get(d)!)) + 1 : 0);
  }
  const out: T[][] = [];
  for (const f of fields) (out[lv.get(f.name)!] ??= []).push(f);
  return out.filter(Boolean);
}

/** SELECT annidate: ogni livello aggiunge le sue colonne a quelle del precedente. */
function nest(from: string, layers0: string[][], where?: string): string {
  const layers = layers0.map((l) => l.map((x) => x.replace(/\n/g, '\n       ')));
  let sql = `SELECT *${layers[0]?.length ? ',\n       ' + layers[0].join(',\n       ') : ''}\nFROM ${from}${where ? `\nWHERE ${where}` : ''}`;
  for (let i = 1; i < layers.length; i++) sql = `SELECT *,\n       ${layers[i]!.join(',\n       ')}\nFROM (\n${indent(sql)}\n) l${i}`;
  return sql;
}

const indent = (s: string, n = 2) => s.replace(/^(?=.)/gm, ' '.repeat(n));

/** Lo script SQL della regola. */
export function sparkSqlScript(spec: Spec, opts: CodegenOptions, warnings: string[]): SqlScript {
  const out: string[] = [];
  const udfs = new Set<string>();
  const known = knownColumns(spec, opts);
  /** Colonne (ns__campo) di ogni vista di sorgente, con il tipo. */
  const views = new Map<string, Map<string, Kind>>();
  const colOf = (ns: string, f: string) => `${ns}__${f}`;
  const stmt = (comment: string, sql: string) => out.push(`-- ${comment}\n${sql};`);
  const warn = (w: string) => warnings.push(`Spark SQL: ${w}`);
  const srcView = (n: string) => q(`src_${n}`);

  // Consumatori di ogni sorgente: chi è letto più volte si tiene in cache (una sola lettura e un solo calcolo).
  const consumers = new Map<string, number>();
  const use = (n: string) => consumers.set(n, (consumers.get(n) ?? 0) + 1);
  for (const s of spec.sources) {
    if (s.kind === 'join') {
      use(s.left);
      use(s.right);
    } else if (s.kind === 'distinct') use(s.source);
  }
  for (const m of spec.mapping) use(m.source);
  for (const a of spec.addRows) use(a.source);
  for (const r of spec.reconcile)
    for (const chk of r.checks)
      for (const a of aggregates(parseExpr(chk))) {
        const ds = datasetOf(a);
        if (ds.kind === 'src') use(ds.name);
      }

  // Ordine di lettura (first/last, keep): ogni input porta il suo progressivo __seq__<input>, che attraversa join e distinct.
  const targetNeedsSeq = (tn: string) =>
    spec.timeline.some((x) => x.target === tn) ||
    spec.reduce.some((r) => r.target === tn && r.keep.trim() !== '') ||
    spec.mapping.some((m) => m.target === tn && m.fields.some((f) => usesCall(parseExpr(f.expr), ['first', 'last']))) ||
    spec.reduce.some((r) => r.target === tn && r.aggregate.some((a) => /^(first|last)\(/.test(a.expr.trim())));
  const needSeq = spec.targets.some((t) => targetNeedsSeq(t.name));
  const seqOf = (src: string) => namespacesOf(src, spec.sources).filter((n) => spec.sources.some((x) => x.name === n && x.kind !== 'join')).map((n) => `__seq__${n}`);
  const LONG_MAX = '9223372036854775807';

  const srcCtx = (cols: Map<string, Kind>, extra: (c: string, k: Kind) => Sql = (c, k) => ({ c: q(c), k })): SqlCtx => ({
    src: (ns, f) => {
      const c = colOf(ns, f);
      if (cols.has(c)) return extra(c, cols.get(c)!);
      if (known.has(ns) || views.has(ns)) {
        warn(`colonna src.${ns}.${f} non presente nei dati noti: vale null`);
        return { c: 'CAST(NULL AS STRING)', k: 'str' };
      }
      return extra(c, 'str');
    },
    tgt: (f) => {
      warn(`riferimento a ${f} fuori da un mapping: vale null`);
      return { c: 'CAST(NULL AS STRING)', k: 'str' };
    },
    over: () => '',
    warn,
  });

  /** Campi calcolati di una sorgente: proiezioni annidate per dipendenza. */
  const computed = (s: Source, from: string, cols: Map<string, Kind>): string => {
    if (!s.fields?.length) return `SELECT * FROM ${from}`;
    const parsed = s.fields.map((f) => ({ ...f, ast: parseExpr(f.expr) }));
    const lv = levels(parsed, (f) => {
      const d: string[] = [];
      walkExpr(f.ast, (n) => {
        if (n.type === 'ref' && n.path[0] === 'src' && n.path[1] === s.name) d.push(n.path[2]!);
      });
      return d;
    });
    const layers = lv.map((fs) =>
      fs.map((f) => {
        const v = toSql(f.ast, srcCtx(cols));
        collectUdfs(f.ast, udfs);
        cols.set(colOf(s.name, f.name), v.k);
        return `-- ${f.expr.replace(/\s+/g, ' ')}\n${v.c} AS ${q(colOf(s.name, f.name))}`;
      }),
    );
    return nest(from, layers);
  };

  out.push(
    [
      `-- Regola ${spec.key} ${spec.version} in Spark SQL (Spark ${SPARK_SQL_VERSION}), generata da Mapping Lab.`,
      '-- Non modificare a mano: correggi lo YAML nel laboratorio, verificalo e rigenera.',
      '--',
      '-- Il job registra gli input come viste in_<sorgente>, con le colonne <sorgente>__<colonna> (tutte STRING),',
      '-- poi esegue le istruzioni in ordine. Per ogni target restano le viste:',
      '--   tgt_<target>  dati validi       rej_<target>  scarti con motivi_scarto',
      '--   met_<target>  righe mappate e scartate (una riga)   chk_<target>  valori delle quadrature (una riga)',
      '--',
      '-- Scelte per le prestazioni:',
      '--   * solo funzioni native (Catalyst + whole-stage codegen): nessuna UDF salvo le funzioni PIC;',
      '--   * numeri in DECIMAL esatto con TRY_CAST (mai errori, anche con ANSI attivo);',
      '--   * join su chiavi normalizzate: equi-join hash/sort-merge, broadcast deciso da AQE;',
      '--   * le viste lette da più passi e il risultato di ogni mapping restano in cache (MEMORY_AND_DISK):',
      '--     dati, scarti e conteggi si ricavano da un solo calcolo;',
      '--   * window senza ORDER BY (frame = gruppo intero) salvo first/last; reduce con GROUP BY + min_by/max_by',
      '--     (aggregazione parziale prima dello shuffle) invece di row_number.',
      '',
    ].join('\n'),
  );

  // ── sorgenti
  for (const s of spec.sources) {
    const cols = new Map<string, Kind>();
    if (s.kind === 'file') {
      for (const c of known.get(s.name) ?? []) cols.set(colOf(s.name, c), 'str');
      views.set(s.name, cols);
      const from = needSeq ? `(SELECT *, monotonically_increasing_id() AS __seq__${s.name} FROM ${q(`in_${s.name}`)}) i` : q(`in_${s.name}`);
      stmt(`sorgente ${s.name} (${s.type}${s.type === 'host' && s.copybook ? `, ${s.copybook}` : ''})`, `CREATE OR REPLACE TEMPORARY VIEW ${srcView(s.name)} AS\n${computed(s, from, cols)}`);
      if (!known.has(s.name)) warn(`colonne di ${s.name} non note (nessun copybook né dato di prova): i riferimenti non si verificano`);
    } else if (s.kind === 'join') {
      const L = views.get(s.left)!;
      const R = views.get(s.right)!;
      const LN = namespacesOf(s.left, spec.sources);
      const RN = namespacesOf(s.right, spec.sources);
      const side = (f: string, cols: Map<string, Kind>, ns: string[], alias: string): Sql => {
        const dot = f.indexOf('.');
        let c: string;
        if (dot > 0) c = colOf(f.slice(0, dot), f.slice(dot + 1));
        else {
          const hit = ns.find((n) => cols.has(colOf(n, f)));
          if (!hit) warn(`join ${s.name}: colonna ${f} non trovata tra ${ns.join(', ')}; uso ${ns[0]}`);
          c = colOf(hit ?? ns[0]!, f);
        }
        return { c: `${alias}.${q(c)}`, k: cols.get(c) ?? 'str' };
      };
      const on = s.on.map((o) => `${key(side(o.left, L, LN, 'l'))} = ${key(side(o.right, R, RN, 'r'))}`);
      const how = { inner: 'INNER JOIN', left: 'LEFT OUTER JOIN', right: 'RIGHT OUTER JOIN', full: 'FULL OUTER JOIN' }[s.how];
      for (const [c, k] of [...L, ...R]) cols.set(c, k);
      views.set(s.name, cols);
      const join = `(\n  SELECT l.*, r.*\n  FROM ${srcView(s.left)} l\n  ${how} ${srcView(s.right)} r\n    ON ${on.join('\n   AND ')}\n) j`;
      stmt(`join ${s.name} = ${s.left} ${s.how.toUpperCase()} JOIN ${s.right}`, `CREATE OR REPLACE TEMPORARY VIEW ${srcView(s.name)} AS\n${computed(s, join, cols)}`);
    } else {
      const S = views.get(s.source)!;
      const SN = namespacesOf(s.source, spec.sources);
      const items = s.by.map((b) => {
        const dot = b.indexOf('.');
        const col = dot > 0 ? b.slice(dot + 1) : b;
        const from = dot > 0 ? colOf(b.slice(0, dot), col) : colOf(SN.find((n) => S.has(colOf(n, col))) ?? SN[0]!, col);
        const k = S.get(from) ?? 'str';
        cols.set(colOf(s.name, col), k);
        return { sel: `any_value(${q(from)}) AS ${q(colOf(s.name, col))}`, grp: key({ c: q(from), k }) };
      });
      views.set(s.name, cols);
      const dseq = needSeq ? [`min(${seqOf(s.source)[0] ?? 'CAST(NULL AS BIGINT)'}) AS __seq__${s.name}`] : [];
      const distinct = `(\n  SELECT ${[...items.map((i) => i.sel), ...dseq].join(', ')}\n  FROM ${srcView(s.source)}\n  GROUP BY ${items.map((i) => i.grp).join(', ')}\n) d`;
      stmt(`distinct ${s.name}: una riga per [${s.by.join(', ')}] di ${s.source}`, `CREATE OR REPLACE TEMPORARY VIEW ${srcView(s.name)} AS\n${computed(s, distinct, cols)}`);
    }
    if ((consumers.get(s.name) ?? 0) > 1) stmt(`${s.name} è letta da ${consumers.get(s.name)} passi: in cache`, `CACHE LAZY TABLE ${srcView(s.name)} ${MAX_CACHE}`);
  }

  // ── target
  const targets: TargetPlan[] = [];
  for (const t of spec.targets) {
    const plan = columnPlan(spec, t.name);
    const blocks = spec.mapping.filter((m) => m.target === t.name);
    const seq = targetNeedsSeq(t.name);
    let seqCols = seq ? ['__seq'] : [];
    // __seq = (blocco, progressivi degli input della sorgente): stesso tipo in tutti i blocchi per la UNION
    const width = Math.max(1, ...blocks.map((m) => seqOf(m.source).length), ...spec.addRows.filter((a) => a.target === t.name).map((a) => seqOf(a.source).length));
    const seqExpr = (block: number, src: string | null) => {
      const sc = src ? seqOf(src) : [];
      return `named_struct('b', ${block}${Array.from({ length: width }, (_, i) => `, 's${i}', ${sc[i] ? `coalesce(${sc[i]}, ${LONG_MAX})` : 'CAST(NULL AS BIGINT)'}`).join('')})`;
    };
    // un target senza mapping ha comunque una colonna: una SELECT senza colonne non è SQL valido
    const cols = plan.afterMapping.length ? plan.afterMapping : ['__vuoto'];
    out.push(`\n-- ═══════════════ target ${t.name} ═══════════════`);

    // mapping: un blocco per vista; campi per livelli, poi le validazioni e i valori in uscita come testo
    blocks.forEach((m, i) => {
      const fieldKinds = new Map<string, Kind>();
      const scols = views.get(m.source)!;
      const ctx: SqlCtx = {
        ...srcCtx(scols),
        tgt: (f) => (fieldKinds.has(f) ? { c: q(f), k: fieldKinds.get(f)! } : { c: 'CAST(NULL AS STRING)', k: 'str' }),
        over: (keys, ordered) => {
          const part = keys.length ? `PARTITION BY ${keys.join(', ')}` : '';
          if (!ordered) return `OVER (${part})`;
          return `OVER (${part}${part ? ' ' : ''}ORDER BY __seq ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)`;
        },
      };
      const parsed = m.fields.map((f) => ({ ...f, ast: parseExpr(f.expr) }));
      for (const f of parsed) collectUdfs(f.ast, udfs);
      const lv = levels(parsed, (f) => tgtRefs(f.ast));
      const layers = lv.map((fs) =>
        fs.map((f) => {
          const v = toSql(f.ast, ctx);
          fieldKinds.set(f.name, v.k);
          return `-- ${f.name}: ${f.expr.replace(/\s+/g, ' ')}\n${v.c} AS ${q(f.name)}`;
        }),
      );
      const oks = m.validatePost.map((v, j) => {
        const ast = parseExpr(v);
        collectUdfs(ast, udfs);
        return `-- validate_post: ${v.replace(/\s+/g, ' ')}\n${truthy(toSql(ast, ctx))} AS __ok${j}`;
      });
      if (oks.length) layers.push(oks);
      const where = m.where ? truthy(toSql(parseExpr(m.where), srcCtx(scols))) : undefined;
      const from = seq ? `(SELECT *, ${seqExpr(i, m.source)} AS __seq FROM ${srcView(m.source)}) s` : srcView(m.source);
      const inner = nest(from, layers, where);
      const outCols = cols.map((c) => (fieldKinds.has(c) ? `${str({ c: q(c), k: fieldKinds.get(c)! })} AS ${q(c)}` : `CAST(NULL AS STRING) AS ${q(c)}`));
      const ok = m.validatePost.length ? m.validatePost.map((_, j) => `__ok${j}`).join(' AND ') : 'true';
      const why = m.validatePost.length ? `concat_ws('; ', ${m.validatePost.map((v, j) => `CASE WHEN NOT __ok${j} THEN ${sq(`${v} non soddisfatta`)} END`).join(', ')})` : 'CAST(NULL AS STRING)';
      stmt(
        `mapping ${m.source} → ${t.name}${m.where ? ` (where ${m.where.replace(/\s+/g, ' ')})` : ''}`,
        `CREATE OR REPLACE TEMPORARY VIEW ${q(`m_${t.name}_${i + 1}`)} AS\nSELECT ${[...outCols, `${ok} AS __ok`, `${why} AS __motivi`, ...seqCols].join(',\n       ')}\nFROM (\n${indent(inner)}\n) b`,
      );
    });
    const all = [...cols.map(q), '__ok', '__motivi', ...seqCols].join(', ');
    stmt(
      `righe mappate di ${t.name} (valide e scartate): calcolate una volta, poi lette da dati, scarti e conteggi`,
      `CREATE OR REPLACE TEMPORARY VIEW ${q(`mb_${t.name}`)} AS\n${blocks.length ? blocks.map((_, i) => `SELECT ${all} FROM ${q(`m_${t.name}_${i + 1}`)}`).join('\nUNION ALL\n') : `SELECT ${[...cols.map((c) => `CAST(NULL AS STRING) AS ${q(c)}`), 'true AS __ok', 'CAST(NULL AS STRING) AS __motivi', ...(seq ? [`${seqExpr(0, null)} AS __seq`] : [])].join(', ')} WHERE false`}`,
    );
    stmt(`in cache: evita di ricalcolare join e mapping per dati, scarti e conteggi`, `CACHE LAZY TABLE ${q(`mb_${t.name}`)} ${MAX_CACHE}`);
    stmt(`conteggi di ${t.name}`, `CREATE OR REPLACE TEMPORARY VIEW ${q(`met_${t.name}`)} AS\nSELECT count(*) AS mapped, count_if(NOT __ok) AS rejected FROM ${q(`mb_${t.name}`)}`);
    stmt(
      `scarti di ${t.name}`,
      `CREATE OR REPLACE TEMPORARY VIEW ${q(`rej_${t.name}`)} AS\nSELECT ${[...cols.map(q), '__motivi AS motivi_scarto'].join(', ')}\nFROM ${q(`mb_${t.name}`)}\nWHERE NOT __ok`,
    );

    let prev = q(`v_${t.name}_0`);
    let current = [...cols];
    stmt(`righe valide di ${t.name}`, `CREATE OR REPLACE TEMPORARY VIEW ${prev} AS\nSELECT ${[...current.map(q), ...seqCols].join(', ')} FROM ${q(`mb_${t.name}`)} WHERE __ok`);
    let step = 0;
    const next = () => q(`v_${t.name}_${++step}`);

    for (const e of plan.expand) {
      const b = e.block;
      const p = `__p${seqCols.length}`;
      const v = next();
      let sql: string;
      const sel = e.after.map((c) => (c === b.into ? `__v AS ${q(c)}` : q(c)));
      const keep = seq ? [...seqCols, p] : [];
      if (b.how === 'unpivot') {
        const filters = b.skipNull ? '\nWHERE __v IS NOT NULL' : '';
        sql = `SELECT ${[...sel, ...keep].join(', ')}\nFROM ${prev}\nLATERAL VIEW POSEXPLODE(array(${b.columns.map((c) => `CAST(${q(c)} AS STRING)`).join(', ')})) e AS ${p}, __v${filters}`;
      } else {
        const filters = [`(__v IS NULL OR __v <> '')`, ...(b.skipNull ? ['__v IS NOT NULL'] : [])].join(' AND ');
        sql = `SELECT ${[...sel, ...keep].join(', ')}\nFROM (\n  SELECT *, trim(__v0) AS __v\n  FROM ${prev}\n  LATERAL VIEW OUTER POSEXPLODE(split(${q(b.columns[0]!)}, ${sq(`\\Q${b.separator}\\E`)})) e AS ${p}, __v0\n) x\nWHERE ${filters}`;
      }
      stmt(`expand ${b.how} [${b.columns.join(', ')}] → ${b.into}`, `CREATE OR REPLACE TEMPORARY VIEW ${v} AS\n${sql}`);
      prev = v;
      current = e.after;
      if (seq) seqCols = keep;
    }

    for (const tl of plan.timeline) {
      const b = tl.block;
      const v = next();
      stmt(
        `linea temporale di ${t.name} per [${b.groupBy.join(', ')}]: segmenti contigui da ${b.from} a ${b.to}${b.priority ? `, vince ${b.priority} più alto` : ''}`,
        `CREATE OR REPLACE TEMPORARY VIEW ${v} AS\n${timelineSql(prev, current, b, seqCols, `named_struct('b', -v.__seq.b${Array.from({ length: width }, (_, i) => `, 's${i}', -v.__seq.s${i}`).join('')}${seqCols.slice(1).map((c) => `, '${c}', -v.${c}`).join('')})`)}`,
      );
      prev = v;
    }

    for (const r of plan.reduce) {
      const b = r.block;
      const v = next();
      const aggNames = new Set(b.aggregate.map((a) => a.name));
      const kept = r.after.filter((c) => !aggNames.has(c));
      const struct = `named_struct(${[...kept, ...seqCols].map((c) => `${sq(c)}, ${q(c)}`).join(', ')})`;
      const seqKey = seqCols.length ? `named_struct(${seqCols.map((c) => `${sq(c)}, ${c}`).join(', ')})` : null;
      const km = /^(min|max)\(\s*([\w$]+)\s*\)$/i.exec(b.keep.trim());
      let pickRow: string;
      if (km) {
        const f = { c: q(km[2]!), k: 'str' as Kind };
        const n = `TRY_CAST(replace(${f.c}, ',', '.') AS ${DEC})`;
        // numero, poi testo; i null in fondo; a parità la prima riga letta.
        // min: min_by su una chiave composta; max: il segno non si può invertire sul testo, quindi
        // la riga si sceglie con row_number nel gruppo e si tiene con any_value (una sola per gruppo).
        if (km[1]!.toLowerCase() === 'min') pickRow = `min_by(${struct}, named_struct('a', ${n} IS NULL, 'b', ${n}, 'c', ${f.c} IS NULL, 'd', ${f.c}${seqKey ? `, 'e', ${seqKey}` : ''}))`;
        else {
          const ranked = next();
          stmt(
            `reduce ${t.name}: riga con ${b.keep} in ogni gruppo`,
            `CREATE OR REPLACE TEMPORARY VIEW ${ranked} AS\nSELECT *, row_number() OVER (PARTITION BY ${b.groupBy.map((g) => key({ c: q(g), k: 'str' })).join(', ')} ORDER BY ${n} DESC NULLS LAST, ${f.c} DESC NULLS LAST${seqCols.length ? `, ${seqCols.join(', ')}` : ''}) AS __rn\nFROM ${prev}`,
          );
          prev = ranked;
          pickRow = `max_by(${struct}, CASE WHEN __rn = 1 THEN 1 ELSE 0 END)`;
        }
      } else if (b.keep.trim() === 'last') pickRow = seqKey ? `max_by(${struct}, ${seqKey})` : `any_value(${struct})`;
      else pickRow = seqKey ? `min_by(${struct}, ${seqKey})` : `any_value(${struct})`;
      const tctx: SqlCtx = { ...srcCtx(new Map()), tgt: (f) => ({ c: q(f), k: 'str' }), over: () => '' };
      const aggs = b.aggregate.map((a) => {
        const c = parseExpr(a.expr) as Call;
        const arg = c.args[0]!;
        const isRows = arg.type === 'ref' && arg.path[arg.path.length - 1] === '$rows';
        // first/last nel gruppo seguono l'ordine di lettura: min_by/max_by sul progressivo
        if ((c.name === 'first' || c.name === 'last') && seqKey) return `${c.name === 'first' ? 'min_by' : 'max_by'}(${toSql(arg, tctx).c}, ${seqKey}) AS ${q(a.name)}`;
        const s = aggSql(c.name, isRows ? null : toSql(arg, tctx), null);
        return `${str(s)} AS ${q(a.name)}`;
      });
      const sel = r.after.map((c) => (aggNames.has(c) ? q(c) : `__r.${q(c)} AS ${q(c)}`));
      const sql = `SELECT ${[...sel, ...seqCols.map((c) => `__r.${c} AS ${c}`)].join(', ')}\nFROM (\n  SELECT ${[`${pickRow} AS __r`, ...aggs].join(',\n         ')}\n  FROM ${prev}\n  GROUP BY ${b.groupBy.map((g) => key({ c: q(g), k: 'str' })).join(', ')}\n) g`;
      stmt(`reduce per [${b.groupBy.join(', ')}], keep ${b.keep}`, `CREATE OR REPLACE TEMPORARY VIEW ${v} AS\n${sql}`);
      prev = v;
      current = r.after;
    }

    for (const a of plan.addRows) {
      const b = a.block;
      const v = next();
      const actx = srcCtx(views.get(b.source)!);
      const vals = new Map(
        b.fields.map((f) => {
          const ast = parseExpr(f.expr);
          collectUdfs(ast, udfs);
          return [f.name, str(toSql(ast, actx))];
        }),
      );
      const left = `SELECT ${[...a.after.map((c) => (current.includes(c) ? q(c) : `CAST(NULL AS STRING) AS ${q(c)}`)), ...seqCols].join(', ')} FROM ${prev}`;
      const right = `SELECT ${[...a.after.map((c) => `${vals.get(c) ?? 'CAST(NULL AS STRING)'} AS ${q(c)}`), ...seqCols.map((c) => (c === '__seq' ? `${seqExpr(1000 + blocks.length, b.source)} AS __seq` : `CAST(NULL AS INT) AS ${c}`))].join(', ')} FROM ${srcView(b.source)}`;
      stmt(`add_rows da ${b.source}`, `CREATE OR REPLACE TEMPORARY VIEW ${v} AS\n${left}\nUNION ALL\n${right}`);
      prev = v;
      current = a.after;
    }

    for (const o of plan.order) {
      const b = o.block;
      const v = next();
      const n = b.number;
      stmt(
        `ordinamento di ${t.name} per [${b.by.map((x) => x.field + (x.desc ? ' desc' : '')).join(', ')}]${n ? `, progressivo ${n.field}${n.per.length ? ` per [${n.per.join(', ')}]` : ' per riga'}` : ''}`,
        `CREATE OR REPLACE TEMPORARY VIEW ${v} AS\n${orderSql(prev, o.columns, b, seqCols, seqCols)}`,
      );
      prev = v;
      current = o.columns;
    }

    // quadrature: un'unica riga con tutti gli aggregati, una scansione per dataset
    const checks: CheckPlan[] = [];
    const perDs = new Map<string, { from: string; cols: string[] }>();
    let n = 0;
    const tgtView = q(`tgt_${t.name}`);
    for (const chk of spec.reconcile.filter((x) => x.target === t.name).flatMap((x) => x.checks)) {
      const ast = parseExpr(chk);
      const terms = new Map<Call, string>();
      for (const call of aggregates(ast)) {
        const ds = datasetOf(call);
        const from = ds.kind === 'src' ? srcView(ds.name) : ds.kind === 'rej' ? q(`rej_${t.name}`) : tgtView;
        const actx: SqlCtx =
          ds.kind === 'src'
            ? srcCtx(views.get(ds.name)!)
            : { ...srcCtx(new Map()), tgt: (f) => ({ c: q(f), k: 'str' }), over: () => '' };
        const arg = call.args[0]!;
        const isRows = arg.type === 'ref' && arg.path[arg.path.length - 1] === '$rows';
        const id = `q${n++}`;
        const v = aggSql(call.name, isRows ? null : toSql(arg, actx), null);
        const slot = perDs.get(from) ?? { from, cols: [] };
        slot.cols.push(`-- ${printExpr(call)}\n${str(v)} AS ${id}`);
        perDs.set(from, slot);
        terms.set(call, id);
      }
      checks.push({ check: chk, ast, terms });
    }
    stmt(`dati di ${t.name}`, `CREATE OR REPLACE TEMPORARY VIEW ${tgtView} AS\nSELECT ${current.map(q).join(', ')} FROM ${prev}`);
    const readsTgt = [...perDs.keys()].includes(tgtView) || t.output.format === 'host';
    if (readsTgt) stmt(`${t.name} è letto anche da quadrature o uscita host: in cache`, `CACHE LAZY TABLE ${tgtView} ${MAX_CACHE}`);
    if (perDs.size)
      stmt(
        `quadrature di ${t.name}`,
        `CREATE OR REPLACE TEMPORARY VIEW ${q(`chk_${t.name}`)} AS\nSELECT *\nFROM ${[...perDs.values()].map((d, i) => `(\n  SELECT ${d.cols.join(',\n         ')}\n  FROM ${d.from}\n) a${i}`).join('\nCROSS JOIN ')}`,
      );
    targets.push({ name: t.name, rejected: t.rejected, checks });
  }
  return { sql: out.join('\n\n') + '\n', targets, udfs };
}

const PIC_FUNCTIONS = ['pic', 'round_pic', 'implied', 'fits_pic'];
function collectUdfs(e: Expr, udfs: Set<string>) {
  walkExpr(e, (n) => {
    if (n.type === 'call' && PIC_FUNCTIONS.includes(n.name)) udfs.add(n.name);
  });
}

/** Dataset su cui calcolare un aggregato di quadratura. */
function datasetOf(call: Call): { kind: 'src' | 'tgt' | 'rej'; name: string } {
  let ds: { kind: 'src' | 'tgt' | 'rej'; name: string } = { kind: 'tgt', name: '' };
  walkExpr(call.args[0]!, (n) => {
    if (n.type !== 'ref') return;
    if (n.path[0] === 'src') ds = { kind: 'src', name: n.path[1]! };
    else if (n.path[0] === 'rej') ds = { kind: 'rej', name: '' };
  });
  return ds;
}

// ───────────────────────────── job Java ─────────────────────────────

function sqlJob(spec: Spec, pkg: string, name: string, sqlPath: string, script: SqlScript, hl: ReturnType<typeof hostLayouts>): string {
  const c = new Code();
  const files = spec.sources.filter((s) => s.kind === 'file');
  c.line(`package ${pkg}.spark;`).line();
  c.line(`import ${pkg}.runtime.F;`);
  if (script.udfs.size) c.line(`import ${pkg}.runtime.Pic;`);
  c.line('import java.io.IOException;').line('import java.io.InputStream;').line('import java.io.UncheckedIOException;').line('import java.nio.charset.StandardCharsets;');
  c.line('import java.util.ArrayList;').line('import java.util.LinkedHashMap;').line('import java.util.List;').line('import java.util.Map;');
  c.line('import org.apache.spark.SparkConf;').line('import org.apache.spark.sql.Dataset;').line('import org.apache.spark.sql.Row;').line('import org.apache.spark.sql.SparkSession;');
  if (script.udfs.size) c.line('import org.apache.spark.sql.api.java.UDF2;').line('import org.apache.spark.sql.types.DataTypes;');
  c.line();
  c.line('/**').line(` * Regola ${spec.key} ${spec.version} in Spark SQL (script ${sqlPath}), generata da Mapping Lab.`).line(' * Non modificare a mano: correggi lo YAML nel laboratorio, verificalo e rigenera.').line(' *');
  c.line(` *   spark-submit --class ${pkg}.spark.${name}SqlJob app.jar \\`);
  for (const s of files) c.line(` *       --input ${s.name}=<percorso> \\`);
  c.line(' *       --output <cartella> [--format parquet|csv] [--no-cache]').line(' */');
  c.open(`public final class ${name}SqlJob {`);
  c.line(`public static final String KEY = ${jstr(spec.key)};`).line(`public static final String VERSION = ${jstr(spec.version)};`).line(`public static final String SCRIPT = ${jstr(`/${sqlPath}`)};`).line();
  c.line(`private ${name}SqlJob() {`).line('}').line();

  c.line('/** Quadratura con i valori calcolati. */');
  c.open('public static final class Check {');
  c.line('public final String check;').line('public boolean passed;').line('public String error;').line('public final Map<String, Object> terms = new LinkedHashMap<>();');
  c.open('Check(String check) {').line('this.check = check;').close();
  c.open('Object term(String expr, Object value) {').line('terms.put(expr, value);').line('return value;').close();
  c.close().line();
  c.open('public static final class TargetOutput {');
  c.line('public final String name;').line('public final String rejectedName;').line('public Dataset<Row> data;').line('public Dataset<Row> rejected;');
  c.line('public long mapped;').line('public long rejectedCount;').line('public long encodeErrors;').line(`public ${pkg}.runtime.Host.Encoded hostOutput;`).line('public final List<Check> checks = new ArrayList<>();').line('public boolean passed;').line('public final List<String> reasons = new ArrayList<>();');
  c.open('TargetOutput(String name, String rejectedName) {').line('this.name = name;').line('this.rejectedName = rejectedName;').close();
  c.close().line();
  c.open('public static final class Result {');
  c.line('/** ACCEPTED o REJECTED. */').line('public String status;').line('public final Map<String, TargetOutput> targets = new LinkedHashMap<>();');
  c.close().line();

  // configurazione
  c.line('/**');
  c.line(' * Impostazioni per le prestazioni, applicate solo se non già date (spark-submit --conf vince sempre):');
  c.line(' * AQE con fusione delle partizioni piccole, join sbilanciate e broadcast decisi a runtime, Kryo, ANSI spento');
  c.line(' * (lo script usa comunque solo TRY_CAST e try_divide, quindi non fallisce su valori non numerici).');
  c.line(' */');
  c.open('public static SparkConf defaults(SparkConf conf) {');
  const conf: [string, string][] = [
    ['spark.sql.adaptive.enabled', 'true'],
    ['spark.sql.adaptive.coalescePartitions.enabled', 'true'],
    ['spark.sql.adaptive.skewJoin.enabled', 'true'],
    ['spark.sql.adaptive.localShuffleReader.enabled', 'true'],
    ['spark.sql.autoBroadcastJoinThreshold', '64MB'],
    ['spark.sql.adaptive.autoBroadcastJoinThreshold', '64MB'],
    ['spark.sql.ansi.enabled', 'false'],
    ['spark.serializer', 'org.apache.spark.serializer.KryoSerializer'],
    ['spark.sql.parquet.compression.codec', 'zstd'],
    ['spark.sql.files.maxPartitionBytes', '256MB'],
  ];
  for (const [k, v] of conf) c.line(`conf.setIfMissing(${jstr(k)}, ${jstr(v)});`);
  c.line('return conf;');
  c.close().line();

  // lettura
  c.line('/** Legge gli input nel formato di produzione dichiarato nella regola (CSV senza inferenza dello schema: tutto STRING). */');
  c.open('public static Map<String, Dataset<Row>> read(SparkSession spark, Map<String, String> paths) {');
  c.line('Map<String, Dataset<Row>> m = new LinkedHashMap<>();');
  for (const s of files) {
    if (s.type === 'csv') c.line(`m.put(${jstr(s.name)}, spark.read().option("header", "true").option("sep", ${jstr(s.separator)}).option("inferSchema", "false").csv(paths.get(${jstr(s.name)})));`);
    else if (s.type === 'parquet') c.line(`m.put(${jstr(s.name)}, spark.read().parquet(paths.get(${jstr(s.name)})));`);
    else if (s.type === 'json') c.line(`m.put(${jstr(s.name)}, spark.read().json(paths.get(${jstr(s.name)})));`);
    else {
      const k = `${name}Layouts.${hl.inputs.get(s.name)!.constant}`;
      c.line(`m.put(${jstr(s.name)}, S.readHost(spark, paths.get(${jstr(s.name)}), ${k}, ${k}_OPTS));`);
    }
  }
  c.line('return m;');
  c.close().line();
  c.line('/** Legge i dati di prova: i file .dat come dataset host, gli altri come CSV con il loro separatore. */');
  c.open('public static Map<String, Dataset<Row>> readFixtures(SparkSession spark, Map<String, String> paths, Map<String, String> separators) {');
  c.line('Map<String, Dataset<Row>> m = new LinkedHashMap<>();');
  c.open('paths.forEach((k, p) -> {');
  const hostIns = [...hl.inputs.entries()];
  if (hostIns.length) {
    c.open('if (p.endsWith(".dat")) {');
    c.line('switch (k) {');
    for (const [src, ref] of hostIns) c.line(`    case ${jstr(src)} -> m.put(k, S.readHost(spark, p, ${name}Layouts.${ref.constant}, ${name}Layouts.${ref.constant}_OPTS));`);
    c.line('    default -> throw new IllegalArgumentException("nessun tracciato host per " + k);');
    c.line('}');
    c.line('return;');
    c.close();
  }
  c.line('m.put(k, spark.read().option("header", "true").option("sep", separators.getOrDefault(k, ",")).option("inferSchema", "false").csv(p));');
  c.close('});');
  c.line('return m;');
  c.close().line();

  // script
  c.line('/** Istruzioni dello script: separate da ";" a fine riga, fuori da stringhe e commenti. */');
  c.open('public static List<String> statements() {');
  c.open(`try (InputStream in = ${name}SqlJob.class.getResourceAsStream(SCRIPT)) {`);
  c.line('String sql = new String(in.readAllBytes(), StandardCharsets.UTF_8);');
  c.line('List<String> out = new ArrayList<>();').line('StringBuilder cur = new StringBuilder();').line('boolean quote = false, tick = false;');
  c.open('for (int i = 0; i < sql.length(); i++) {');
  c.line('char ch = sql.charAt(i);');
  c.open("if (!quote && !tick && ch == '-' && i + 1 < sql.length() && sql.charAt(i + 1) == '-') {");
  c.line("while (i < sql.length() && sql.charAt(i) != '\\n') i++;").line("cur.append('\\n');").line('continue;');
  c.close();
  c.line("if (quote && ch == '\\\\' && i + 1 < sql.length()) {").line('    cur.append(ch).append(sql.charAt(++i));').line('    continue;').line('}');
  c.line("if (ch == '\\'' && !tick) quote = !quote;").line("else if (ch == '`' && !quote) tick = !tick;");
  c.open("if (ch == ';' && !quote && !tick) {");
  c.line('if (!cur.toString().isBlank()) out.add(cur.toString().trim());').line('cur.setLength(0);');
  c.mid('} else {').line('cur.append(ch);');
  c.close();
  c.close();
  c.line('if (!cur.toString().isBlank()) out.add(cur.toString().trim());').line('return out;');
  c.mid('} catch (IOException e) {').line('throw new UncheckedIOException(e);');
  c.close();
  c.close().line();

  if (script.udfs.size) {
    c.line('/** Funzioni PIC del laboratorio (UDF Java): esatte, ma più lente delle funzioni native. */');
    c.open('static void registerUdfs(SparkSession spark) {');
    const reg: Record<string, string> = {
      pic: 'F.toStr(Pic.toPic(x, p, false))',
      round_pic: 'F.toStr(Pic.toPic(x, p, true))',
      implied: 'F.toStr(Pic.implied(x, p))',
    };
    for (const u of script.udfs) {
      if (u === 'fits_pic') c.line('spark.udf().register("ml_fits_pic", (UDF2<String, String, Boolean>) (x, p) -> Pic.fitsPic(x, p), DataTypes.BooleanType);');
      else if (reg[u]) c.line(`spark.udf().register(${jstr(`ml_${u}`)}, (UDF2<String, String, String>) (x, p) -> { try { return x == null ? null : ${reg[u]}; } catch (F.EvalException e) { return null; } }, DataTypes.StringType);`);
    }
    c.close().line();
  }

  // trasformazione
  c.line('/** Applica la regola: registra gli input, esegue lo script, calcola conteggi, quadrature e policy. */');
  c.open('public static Result transform(SparkSession spark, Map<String, Dataset<Row>> inputs) {');
  c.line('return transform(spark, inputs, true);');
  c.close().line();
  c.open('public static Result transform(SparkSession spark, Map<String, Dataset<Row>> inputs, boolean cache) {');
  if (script.udfs.size) c.line('registerUdfs(spark);');
  c.line('spark.catalog().clearCache(); // la cache di un\'esecuzione precedente nella stessa sessione non serve più');
  c.line('inputs.forEach((k, df) -> S.prefix(df, k).createOrReplaceTempView("in_" + k));');
  c.open('for (String st : statements()) {');
  c.line('if (!cache && st.startsWith("CACHE ")) continue;');
  c.line('spark.sql(st);');
  c.close();
  c.line('Result res = new Result();');
  for (const t of script.targets) c.line(`res.targets.put(${jstr(t.name)}, target${pascal(t.name)}(spark));`);
  c.line('res.status = res.targets.values().stream().allMatch(t -> t.passed) ? "ACCEPTED" : "REJECTED";');
  c.line('return res;');
  c.close();

  for (const t of script.targets) {
    c.line();
    c.open(`private static TargetOutput target${pascal(t.name)}(SparkSession spark) {`);
    c.line(`TargetOutput out = new TargetOutput(${jstr(t.name)}, ${jstr(t.rejected)});`);
    c.line(`out.data = spark.table(${jstr(`tgt_${t.name}`)});`).line(`out.rejected = spark.table(${jstr(`rej_${t.name}`)});`);
    c.line(`Row met = spark.table(${jstr(`met_${t.name}`)}).first();`);
    c.line('out.mapped = met.getLong(0);').line('out.rejectedCount = met.getLong(1);');
    const hout = hl.outputs.get(t.name);
    if (hout) {
      c.line(`// uscita host (${hout.layout.name}, ${hout.layout.recordLength} byte, ${hout.host.encoding}): codificata sul driver con Host.java`);
      c.line(`out.hostOutput = S.writeHost(out.data, ${name}Layouts.${hout.constant}, ${name}Layouts.${hout.constant}_OPTS);`);
      c.line('out.encodeErrors = out.hostOutput.errors().size();');
    }
    if (t.checks.length) {
      c.line().line('// quadrature: tutti gli aggregati in una riga');
      c.line(`Row qr = spark.table(${jstr(`chk_${t.name}`)}).first();`);
      c.line('Map<String, Object> q = new LinkedHashMap<>();');
      c.line('for (String col : qr.schema().fieldNames()) q.put(col, qr.isNullAt(qr.fieldIndex(col)) ? null : qr.get(qr.fieldIndex(col)));');
      for (const chk of t.checks) {
        const aggCtx: JavaCtx = { src: () => 'null', tgt: () => 'null', aggregate: (call) => `chk.term(${jstr(printExpr(call))}, q.get(${jstr(chk.terms.get(call) ?? '')}))` };
        const ast = chk.ast;
        c.open('{');
        c.line(`Check chk = new Check(${jstr(chk.check)});`);
        c.open('try {');
        if (ast.type === 'bin' && ['=', '!=', '<', '<=', '>', '>='].includes(ast.op)) {
          c.line(`Object left = ${toJava(ast.left, aggCtx)};`).line(`Object right = ${toJava(ast.right, aggCtx)};`);
          if (ast.left.type !== 'call') c.line(`chk.term(${jstr(printExpr(ast.left))}, left);`);
          if (ast.right.type !== 'call') c.line(`chk.term(${jstr(printExpr(ast.right))}, right);`);
          const ref = (n: string): Expr => ({ type: 'ref', path: [n], pos: 0 });
          c.line(`chk.passed = F.truthy(${toJava({ ...ast, left: ref('left'), right: ref('right') }, { src: () => 'null', tgt: (f) => f })});`);
        } else c.line(`chk.passed = F.truthy(${toJava(ast, aggCtx)});`);
        c.mid('} catch (RuntimeException e) {');
        c.line('chk.passed = false;').line('chk.error = e.getMessage();');
        c.close();
        c.line('out.checks.add(chk);');
        c.close();
      }
    }
    const p = spec.policy;
    c.line().line('// policy');
    c.line('long valid = out.mapped - out.rejectedCount;');
    c.line('out.rejectedCount += out.encodeErrors;');
    if (p.acceptance === 'threshold') {
      c.line(`boolean rowsOk = out.mapped == 0 || (double) valid / out.mapped >= ${jnum(p.minRate)};`);
      c.line(`out.reasons.add(String.format(java.util.Locale.ROOT, "righe valide %d/%d (soglia %.1f%%)", valid, out.mapped, ${jnum(p.minRate * 100)}));`);
    } else if (p.acceptance === 'strict') c.line('boolean rowsOk = out.rejectedCount == 0;').line('out.reasons.add("righe scartate: " + out.rejectedCount);');
    else c.line('boolean rowsOk = true;');
    c.line('boolean checksOk = out.checks.stream().allMatch(x -> x.passed);');
    c.line('if (!checksOk) out.reasons.add("quadrature fallite");');
    c.line('if (out.encodeErrors > 0) out.reasons.add(out.encodeErrors + " righe non entrano nel tracciato host di uscita");');
    c.line(`out.passed = rowsOk && ${p.reconcile === 'block' ? 'checksOk' : 'true'} && out.encodeErrors == 0;`);
    c.line('return out;');
    c.close();
  }

  // main
  c.line();
  c.line('/** Uso: --input <sorgente>=<percorso> … --output <cartella> [--format parquet|csv] [--no-cache]. Uscita 0 = accettato, 1 = rifiutato. */');
  c.open('public static void main(String[] args) {');
  c.line('Map<String, String> paths = new LinkedHashMap<>();').line('String output = null;').line('String format = "parquet";').line('boolean cache = true;');
  c.open('for (int i = 0; i < args.length; i++) {');
  c.open('if (args[i].equals("--input") && i + 1 < args.length) {').line('String[] kv = args[++i].split("=", 2);').line('paths.put(kv[0], kv[1]);');
  c.mid('} else if (args[i].equals("--output") && i + 1 < args.length) {').line('output = args[++i];');
  c.mid('} else if (args[i].equals("--format") && i + 1 < args.length) {').line('format = args[++i];');
  c.mid('} else if (args[i].equals("--no-cache")) {').line('cache = false;');
  c.close();
  c.close();
  c.line('SparkSession spark = SparkSession.builder().appName(KEY).config(defaults(new SparkConf())).getOrCreate();');
  c.line('Result res = transform(spark, read(spark, paths), cache);');
  c.open('for (TargetOutput t : res.targets.values()) {');
  c.open('if (output != null) {');
  c.open('if (format.equals("csv")) {');
  c.line('t.data.write().mode("overwrite").option("header", "true").csv(output + "/" + t.name);');
  c.line('t.rejected.write().mode("overwrite").option("header", "true").csv(output + "/" + t.rejectedName);');
  c.mid('} else {');
  c.line('t.data.write().mode("overwrite").parquet(output + "/" + t.name);');
  c.line('t.rejected.write().mode("overwrite").parquet(output + "/" + t.rejectedName);');
  c.close();
  c.line('if (t.hostOutput != null) S.saveBytes(output + "/" + t.name + ".dat", t.hostOutput.bytes());');
  c.close();
  c.line('System.out.println(t.name + ": " + (t.passed ? "accettato" : "rifiutato") + " " + t.reasons + ", righe mappate " + t.mapped);');
  c.line('for (Check k : t.checks) System.out.println("  " + (k.passed ? "OK " : "KO ") + k.check + " " + k.terms + (k.error == null ? "" : " " + k.error));');
  c.close();
  c.line('System.out.println(KEY + " " + VERSION + ": " + res.status);');
  c.line('spark.catalog().clearCache();');
  c.line('spark.stop();');
  c.line('System.exit(res.status.equals("ACCEPTED") ? 0 : 1);');
  c.close();
  c.close();
  return c.toString();
}

function readme(spec: Spec, name: string, artifactId: string, pkg: string, sqlPath: string, withTests: boolean) {
  const files = spec.sources.filter((s) => s.kind === 'file');
  return `# ${artifactId}

Regola \`${spec.key}\` ${spec.version} in **Spark SQL** per Apache Spark ${SPARK_SQL_VERSION} (Scala 2.12, Java 17), generata da **Mapping Lab**.
La logica è tutta nello script [\`src/main/resources/${sqlPath}\`](src/main/resources/${sqlPath}): viste temporanee
leggibili e verificabili; il job Java legge gli input, esegue lo script, applica la policy e scrive i risultati.

## Build e test

\`\`\`bash
mvn test       # ${withTests ? 'Spark in locale sui dati verificati nel laboratorio' : 'nessun test generato'}
mvn package    # target/${artifactId}-*.jar (Spark escluso: è "provided")
\`\`\`

## Esecuzione

\`\`\`bash
spark-submit --class ${pkg}.spark.${name}SqlJob target/${artifactId}-*.jar \\
${files.map((s) => `  --input ${s.name}=<percorso ${s.kind === 'file' ? s.type : ''}> \\`).join('\n')}
  --output <cartella> [--format parquet|csv] [--no-cache]
\`\`\`

Per ogni target scrive dati e scarti (Parquet zstd, o CSV con \`--format csv\`), stampa quadrature e policy ed esce
con 0 (accettato) o 1 (rifiutato).

## Prestazioni

- **Solo funzioni native**: tutto passa da Catalyst e dal whole-stage codegen; l'unica UDF possibile è per le
  funzioni PIC (\`pic\`, \`round_pic\`, \`implied\`, \`fits_pic\`).
- **Numeri esatti senza costi di parsing ripetuti**: \`TRY_CAST(... AS ${DEC})\` (mai errori anche con ANSI acceso);
  * e / in \`${DEC_MUL}\` per non perdere decimali.
- **Join**: equi-join su chiavi normalizzate (i numeri si confrontano per valore, come nel laboratorio); con AQE
  Spark sceglie a runtime broadcast o sort-merge e divide le partizioni sbilanciate.
- **Un solo calcolo per target**: il risultato dei mapping (\`mb_<target>\`) resta in cache MEMORY_AND_DISK e da lì
  si ricavano dati, scarti e conteggi; anche le sorgenti lette da più passi restano in cache. \`--no-cache\` la spegne
  (utile se la memoria del cluster è poca e i passi sono semplici).
- **Window** senza ORDER BY (il frame è il gruppo intero) salvo first/last; **reduce** con GROUP BY e
  \`min_by\`/\`max_by\`: aggregazione parziale prima dello shuffle invece di \`row_number()\` su tutte le righe.
- **Quadrature** in una sola riga: un'unica scansione per dataset con tutti gli aggregati.
- Impostazioni applicate se non date con \`--conf\`: AQE (coalesce, skew join, local shuffle reader), soglia di
  broadcast 64MB, Kryo, ANSI spento, Parquet zstd, partizioni di lettura da 256MB.

## Corrispondenza con il laboratorio

- Le colonne degli input diventano \`<input>__<colonna>\`: \`src.clienti.id\` è \`clienti__id\` nella vista \`src_clienti\`.
- I valori in uscita sono testo, i numeri senza zeri inutili (\`2.50\` → \`2.5\`), come nel laboratorio.
- Differenze note: * e / lavorano con al massimo 10 cifre intere per operando (oltre il risultato è null) e le
  divisioni hanno meno decimali; first/last e la scelta tra righe a pari merito seguono l'ordine di lettura, che
  dopo join e shuffle non è garantito; \`distinct\` tiene un valore qualsiasi tra quelli con la stessa chiave
  ("1" e "1.0").
`;
}
