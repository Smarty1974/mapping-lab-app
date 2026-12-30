import { parseExpr, printExpr, type Expr, type Spec } from '@mapping-lab/spec-model';
import { fromBase64 } from '@mapping-lab/cobol';
import { toCsv } from '@mapping-lab/rule-engine';
import { hostLayouts, layoutsJava } from '../hostgen';
import { Code, jchar, jnum, jstr, pascal, toJava, type JavaCtx } from '../java';
import { columnPlan, DEFAULTS, isJoin, namespacesOf, scenarioSlug, scenariosOf, splitFields, windowNodes, type CodegenOptions, type CodegenResult, type GeneratedFiles, type Scenario } from '../model';
import { quarkusRuntime } from './runtime';

const list = (xs: string[]) => (xs.length ? `List.of(${xs.map(jstr).join(', ')})` : 'List.of()');

/** Genera un microservizio Quarkus che applica la regola, con i test ricavati dal laboratorio. */
export function generateQuarkus(spec: Spec, opts: CodegenOptions = {}): CodegenResult {
  const pkg = opts.packageName ?? DEFAULTS.packageName;
  const name = pascal(spec.key);
  const artifactId = opts.artifactId ?? `${spec.key.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}-service`;
  const groupId = opts.groupId ?? DEFAULTS.groupId;
  const java = opts.javaVersion ?? DEFAULTS.javaVersion;
  const warnings: string[] = [];
  const pdir = `src/main/java/${pkg.replace(/\./g, '/')}`;
  const tdir = `src/test/java/${pkg.replace(/\./g, '/')}`;
  const hl = hostLayouts(spec, opts.copybooks);

  const files: GeneratedFiles = {
    'pom.xml': pom(groupId, artifactId, spec.version, opts.quarkusVersion ?? DEFAULTS.quarkusVersion, java),
    '.gitignore': 'target/\n.idea/\n*.iml\n.vscode/\n',
    'src/main/resources/application.properties': `quarkus.application.name=${artifactId}\nquarkus.http.port=8080\n# Corpo massimo delle richieste (i CSV arrivano nel JSON)\nquarkus.http.limits.max-body-size=50M\n`,
    'src/main/docker/Dockerfile.jvm': dockerfile(),
    ...quarkusRuntime(pkg),
    [`${pdir}/rule/${name}Pipeline.java`]: pipeline(spec, pkg, name, warnings, hl),
    [`${pdir}/rule/${name}Resource.java`]: resource(spec, pkg, name),
  };
  if (opts.specText) files[`src/main/resources/rules/${spec.key}.yaml`] = opts.specText;
  const refs = [...hl.inputs.values(), ...hl.outputs.values()];
  if (refs.length) files[`${pdir}/rule/${name}Layouts.java`] = layoutsJava(`${pkg}.rule`, `${name}Layouts`, refs);

  const scenarios = scenariosOf(opts);
  if (scenarios.length) {
    Object.assign(files, fixtureFiles(spec, scenarios));
    files[`${tdir}/rule/${name}PipelineTest.java`] = pipelineTest(spec, pkg, name, scenarios);
    files[`${tdir}/rule/${name}ResourceTest.java`] = resourceTest(spec, pkg, name, scenarios[0]!);
    files[`${tdir}/rule/Fixtures.java`] = fixturesJava(pkg, spec);
  } else warnings.push('Nessun dato di prova: il progetto è generato senza test. Esegui la regola nel laboratorio prima di generare per includerli.');

  files['README.md'] = readme(spec, name, artifactId, scenarios.length);
  return { files, warnings, testCommand: 'mvn test' };
}

function pom(groupId: string, artifactId: string, version: string, quarkus: string, java: number) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <modelVersion>4.0.0</modelVersion>
  <groupId>${groupId}</groupId>
  <artifactId>${artifactId}</artifactId>
  <version>${/^\d+\.\d+\.\d+$/.test(version) ? version : '1.0.0'}-SNAPSHOT</version>

  <properties>
    <maven.compiler.release>${java}</maven.compiler.release>
    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
    <quarkus.platform.group-id>io.quarkus.platform</quarkus.platform.group-id>
    <quarkus.platform.artifact-id>quarkus-bom</quarkus.platform.artifact-id>
    <quarkus.platform.version>${quarkus}</quarkus.platform.version>
    <compiler-plugin.version>3.14.0</compiler-plugin.version>
    <surefire-plugin.version>3.5.3</surefire-plugin.version>
  </properties>

  <dependencyManagement>
    <dependencies>
      <dependency>
        <groupId>\${quarkus.platform.group-id}</groupId>
        <artifactId>\${quarkus.platform.artifact-id}</artifactId>
        <version>\${quarkus.platform.version}</version>
        <type>pom</type>
        <scope>import</scope>
      </dependency>
    </dependencies>
  </dependencyManagement>

  <dependencies>
    <dependency>
      <groupId>io.quarkus</groupId>
      <artifactId>quarkus-rest-jackson</artifactId>
    </dependency>
    <dependency>
      <groupId>io.quarkus</groupId>
      <artifactId>quarkus-arc</artifactId>
    </dependency>
    <dependency>
      <groupId>io.quarkus</groupId>
      <artifactId>quarkus-smallrye-health</artifactId>
    </dependency>
    <dependency>
      <groupId>io.quarkus</groupId>
      <artifactId>quarkus-junit5</artifactId>
      <scope>test</scope>
    </dependency>
    <dependency>
      <groupId>io.rest-assured</groupId>
      <artifactId>rest-assured</artifactId>
      <scope>test</scope>
    </dependency>
  </dependencies>

  <build>
    <plugins>
      <plugin>
        <groupId>\${quarkus.platform.group-id}</groupId>
        <artifactId>quarkus-maven-plugin</artifactId>
        <version>\${quarkus.platform.version}</version>
        <extensions>true</extensions>
        <executions>
          <execution>
            <goals>
              <goal>build</goal>
              <goal>generate-code</goal>
              <goal>generate-code-tests</goal>
            </goals>
          </execution>
        </executions>
      </plugin>
      <plugin>
        <artifactId>maven-compiler-plugin</artifactId>
        <version>\${compiler-plugin.version}</version>
        <configuration>
          <parameters>true</parameters>
        </configuration>
      </plugin>
      <plugin>
        <artifactId>maven-surefire-plugin</artifactId>
        <version>\${surefire-plugin.version}</version>
        <configuration>
          <systemPropertyVariables>
            <java.util.logging.manager>org.jboss.logmanager.LogManager</java.util.logging.manager>
          </systemPropertyVariables>
        </configuration>
      </plugin>
    </plugins>
  </build>
</project>
`;
}

function dockerfile() {
  return `# mvn package && docker build -f src/main/docker/Dockerfile.jvm -t mapping-rule .
FROM registry.access.redhat.com/ubi9/openjdk-21-runtime:latest
COPY --chown=185 target/quarkus-app/lib/ /deployments/lib/
COPY --chown=185 target/quarkus-app/*.jar /deployments/
COPY --chown=185 target/quarkus-app/app/ /deployments/app/
COPY --chown=185 target/quarkus-app/quarkus/ /deployments/quarkus/
EXPOSE 8080
USER 185
ENV JAVA_APP_JAR="/deployments/quarkus-run.jar"
`;
}

function pipeline(spec: Spec, pkg: string, name: string, warnings: string[], hl: ReturnType<typeof hostLayouts>): string {
  const c = new Code();
  const srcVar = new Map(spec.sources.map((s) => [s.name, `src${pascal(s.name)}`]));
  const srcParams = spec.sources.map((s) => `List<SrcRow> ${srcVar.get(s.name)}`).join(', ');

  /** Contesto riga sorgente `r` + riga target `t`. */
  const rowCtx = (windows?: Map<Expr, string>): JavaCtx => ({
    src: (ns, f) => `r.get(${jstr(ns)}, ${jstr(f)})`,
    tgt: (f) => `t.get(${jstr(f)})`,
    windows,
  });

  c.line(`package ${pkg}.rule;`).line();
  c.line(`import ${pkg}.runtime.F;`).line(`import ${pkg}.runtime.Ops;`).line(`import ${pkg}.runtime.RunResult;`).line(`import ${pkg}.runtime.SrcRow;`);
  c.line('import jakarta.enterprise.context.ApplicationScoped;');
  c.line('import java.util.ArrayList;').line('import java.util.Arrays;').line('import java.util.HashMap;').line('import java.util.HashSet;').line('import java.util.LinkedHashMap;');
  c.line('import java.util.List;').line('import java.util.Map;').line('import java.util.Set;').line('import java.util.function.Supplier;').line();
  c.line('/**').line(` * Regola ${spec.key} ${spec.version}, generata da Mapping Lab.`).line(' * Non modificare a mano: correggi lo YAML nel laboratorio, verificalo e rigenera.').line(' */');
  c.line('@ApplicationScoped');
  c.open(`public class ${name}Pipeline {`);
  c.line(`public static final String KEY = ${jstr(spec.key)};`).line(`public static final String VERSION = ${jstr(spec.version)};`).line();
  c.line('/** Esegue la regola: una voce per input (nome sorgente → contenuto CSV). */');
  c.open('public RunResult run(Map<String, String> inputs) {');
  c.line('RunResult res = new RunResult(KEY, VERSION);');
  c.line('Map<String, Set<String>> columns = new HashMap<>();');
  // un target letto da una sorgente si calcola prima: le sorgenti non ancora dichiarate gli arrivano null (non le usa)
  const declared = new Set<string>();
  const called = new Set<string>();
  const callTarget = (tn: string): string => {
    const tv = `t${pascal(tn)}`;
    if (!called.has(tn)) {
      called.add(tn);
      c.line(`RunResult.Target ${tv} = target${pascal(tn)}(res, ${spec.sources.map((s) => (declared.has(s.name) ? srcVar.get(s.name)! : 'null')).join(', ')});`);
    }
    return tv;
  };
  for (const s of spec.sources) {
    const v = srcVar.get(s.name)!;
    if (s.kind === 'filter') {
      const N = namespacesOf(s.source, spec.sources);
      const cond = s.rules.map((r) => `F.truthy((Object) ${toJava(parseSafe(r), rowCtx())})`).join(' && ');
      c.line(`List<SrcRow> ${v} = Ops.filter(${srcVar.get(s.source)}, r -> check(() -> (Object) (${cond || 'true'})), ${N.length === 1 ? jstr(N[0]!) : 'null'}, ${jstr(s.name)}, columns); // filtro: ${s.rules.join(' e ').replace(/\s+/g, ' ')}`);
    } else if (s.kind === 'target') {
      const tv = callTarget(s.target);
      c.line(`List<SrcRow> ${v} = Ops.fromTarget(${jstr(s.name)}, ${tv}, columns); // righe valide del target ${s.target}`);
    } else if (s.kind === 'file' && hl.inputs.has(s.name)) {
      const k = `${name}Layouts.${hl.inputs.get(s.name)!.constant}`;
      c.line(`List<SrcRow> ${v} = Ops.loadHost(${jstr(s.name)}, Ops.require(inputs, ${jstr(s.name)}, res), ${k}, ${k}_OPTS, res, columns); // dataset host in base64`);
    } else if (s.kind === 'file') {
      const sep = s.type === 'csv' ? jchar(s.separator) : 'null';
      c.line(`List<SrcRow> ${v} = Ops.load(${jstr(s.name)}, Ops.require(inputs, ${jstr(s.name)}, res), ${sep}, res, columns);${s.type === 'csv' ? '' : ` // in produzione: ${s.type}${s.copybook ? ` (${s.copybook})` : ''}`}`);
    } else if (s.kind === 'distinct') {
      const N = namespacesOf(s.source, spec.sources);
      const key = (f: string) => {
        const dot = f.indexOf('.');
        if (dot > 0) return `r -> r.get(${jstr(f.slice(0, dot))}, ${jstr(f.slice(dot + 1))})`;
        return `r -> joinField(r, ${list(N)}, ${jstr(f)}, columns)`;
      };
      const cols = s.by.map((b) => (b.includes('.') ? b.slice(b.indexOf('.') + 1) : b));
      c.line(`List<SrcRow> ${v} = Ops.distinct(${srcVar.get(s.source)}, List.of(${s.by.map(key).join(', ')}), ${jstr(s.name)}, ${list(cols)});`);
      c.line(`columns.put(${jstr(s.name)}, new HashSet<>(${list(cols)}));`);
    } else {
      const L = namespacesOf(s.left, spec.sources);
      const R = namespacesOf(s.right, spec.sources);
      const key = (side: string[], f: string) => {
        const dot = f.indexOf('.');
        if (dot > 0) return `r -> r.get(${jstr(f.slice(0, dot))}, ${jstr(f.slice(dot + 1))})`;
        return `r -> joinField(r, ${list(side)}, ${jstr(f)}, columns)`;
      };
      c.line(`List<SrcRow> ${v} = Ops.join(${srcVar.get(s.left)}, ${srcVar.get(s.right)},`);
      c.line(`        List.of(${s.on.map((o) => key(L, o.left)).join(', ')}),`);
      c.line(`        List.of(${s.on.map((o) => key(R, o.right)).join(', ')}),`);
      c.line(`        ${jstr(s.how)}, ${list(L)}, ${list(R)});`);
    }
    if (s.fields?.length) {
      c.line(`// campi calcolati di ${s.name}`);
      c.line(`columns.computeIfAbsent(${jstr(s.name)}, k -> new HashSet<>()).addAll(${list(s.fields.map((f) => f.name))});`);
      c.open(`for (SrcRow r : ${v}) {`);
      c.line(`Map<String, Object> d = r.ns.computeIfAbsent(${jstr(s.name)}, k -> new LinkedHashMap<>());`);
      for (const f of s.fields) c.line(`d.put(${jstr(f.name)}, safe(res, ${jstr(`${s.name}.${f.name}`)}, () -> ${toJava(parseSafe(f.expr), rowCtx())})); // ${f.expr.replace(/\s+/g, ' ')}`);
      c.close();
    }
    declared.add(s.name);
  }
  for (const t of spec.targets) callTarget(t.name);
  if (called.size && spec.sources.some((s) => s.kind === 'target')) {
    c.line('// risultati nell\'ordine dei targets della regola');
    c.line(`List<String> order = ${list(spec.targets.map((t) => t.name))};`);
    c.line('res.targets.sort(java.util.Comparator.comparingInt(x -> order.indexOf(x.name)));');
  }
  if (spec.targets.some((t) => t.internal)) c.line('res.targets.removeIf(x -> x.internal); // i passi intermedi non sono uscite');
  c.line('res.finish();');
  if (spec.report?.enabled) c.line(`res.report = res.markdown(${spec.report.debug}, ${spec.report.rows}); // blocco report della regola`);
  c.line('return res;');
  c.close().line();

  c.line('/** Campo di join: il primo namespace del lato che ha la colonna. */');
  c.open('private static Object joinField(SrcRow r, List<String> namespaces, String field, Map<String, Set<String>> columns) {');
  c.line('for (String ns : namespaces) if (columns.getOrDefault(ns, Set.of()).contains(field)) return r.get(ns, field);');
  c.line('return null;');
  c.close().line();

  c.line('/** Valuta un campo: un errore (es. divisione per zero) lo rende null e finisce nelle note. */');
  c.open('private static Object safe(RunResult res, String where, Supplier<Object> f) {');
  c.open('try {').line('return f.get();').mid('} catch (F.EvalException e) {');
  c.line('if (res.notes.size() < 50) res.notes.add(where + ": " + e.getMessage());').line('return null;');
  c.close();
  c.close().line();

  c.open('private static boolean check(Supplier<Object> f) {');
  c.open('try {').line('return F.truthy(f.get());').mid('} catch (F.EvalException e) {');
  c.line('return false;');
  c.close();
  c.close();

  for (const t of spec.targets) {
    const plan = columnPlan(spec, t.name);
    c.line();
    c.open(`private RunResult.Target target${pascal(t.name)}(RunResult res, ${srcParams}) {`);
    c.line(`RunResult.Target tr = new RunResult.Target(${jstr(t.name)}, ${jstr(t.rejected)});`);
    c.line('res.targets.add(tr);');
    c.line('List<Map<String, Object>> rows = new ArrayList<>();');

    spec.mapping
      .filter((m) => m.target === t.name)
      .forEach((m, bi) => {
        const { rowFields, winFields, all } = splitFields(m.fields);
        c.line().line(`// ── mapping ${m.source} → ${t.name}`);
        c.open('{');
        if (m.where) {
          c.line(`// where: ${m.where}`);
          c.line(`List<SrcRow> s = new ArrayList<>();`);
          c.line(`for (SrcRow r : ${srcVar.get(m.source)}) if (check(() -> ${toJava(parseSafe(m.where), rowCtx())})) s.add(r);`);
        } else c.line(`List<SrcRow> s = ${srcVar.get(m.source)};`);
        c.line('List<Map<String, Object>> m = new ArrayList<>();');
        c.open('for (SrcRow r : s) {');
        c.line('Map<String, Object> t = new LinkedHashMap<>();');
        for (const f of rowFields) c.line(`t.put(${jstr(f.name)}, safe(res, ${jstr(`${t.name}.${f.name}`)}, () -> ${toJava(f.ast, rowCtx())}));`);
        c.line('m.add(t);');
        c.close();
        winFields.forEach((f, fi) => {
          const nodes = windowNodes(f.ast);
          const vars = new Map<Expr, string>();
          nodes.forEach((w, wi) => {
            const v = `w${bi}_${fi}_${wi}`;
            const agg = w.args[0] as Extract<Expr, { type: 'call' }>;
            const grp = w.args[1] as Extract<Expr, { type: 'call' }> | undefined;
            const keys = (grp?.args ?? []).map((g) => toJava(g, rowCtx()));
            const arg = agg.args[0]!;
            const rows = arg.type === 'ref' && arg.path[arg.path.length - 1] === '$rows';
            c.line(`// ${f.name}: ${printExpr(w)}`);
            c.line(`Object[] ${v} = Ops.window(s, m, (r, t) -> Arrays.<Object>asList(${keys.join(', ')}), ${rows ? 'null' : `(r, t) -> ${toJava(arg, rowCtx())}`}, ${jstr(agg.name)});`);
            vars.set(w, `${v}[i]`);
          });
          c.open('for (int k = 0; k < m.size(); k++) {');
          c.line('final int i = k;').line('SrcRow r = s.get(i);').line('Map<String, Object> t = m.get(i);');
          c.line(`t.put(${jstr(f.name)}, safe(res, ${jstr(`${t.name}.${f.name}`)}, () -> ${toJava(f.ast, rowCtx(vars))}));`);
          c.close();
        });
        c.line(`Ops.align(m, ${list(all.map((f) => f.name))});`);
        c.line('tr.mapped += m.size();');
        if (m.validatePost.length) {
          c.line('// validate_post: le righe che non passano vanno negli scarti');
          c.open('for (Map<String, Object> t : m) {');
          c.line('List<String> reasons = new ArrayList<>();');
          for (const v of m.validatePost) {
            const ast = parseSafe(v);
            const refs = uniqueRefs(ast);
            const detail = refs.length ? ` + " (" + ${refs.map((r) => `${jstr(`${r} = `)} + F.fmt(t.get(${jstr(r)}))`).join(' + ", " + ')} + ")"` : '';
            c.line(`if (!check(() -> ${toJava(ast, rowCtx())})) reasons.add(${jstr(`${v} non soddisfatta`)}${detail});`);
          }
          c.line('if (reasons.isEmpty()) rows.add(t);').line('else tr.rejected.add(new RunResult.Rejected(t, reasons));');
          c.close();
        } else c.line('rows.addAll(m);');
        c.close();
      });

    for (const e of plan.expand) {
      const b = e.block;
      c.line().line(`// ── expand ${b.how} [${b.columns.join(', ')}] → ${b.into}`);
      if (b.how === 'unpivot') c.line(`rows = Ops.unpivot(rows, ${list(b.columns)}, ${jstr(b.into)}, ${list(b.drop)}, ${b.skipNull});`);
      else c.line(`rows = Ops.split(rows, ${jstr(b.columns[0]!)}, ${jstr(b.separator)}, ${jstr(b.into)}, ${list(b.drop)}, ${b.skipNull});`);
    }

    for (const tl of plan.timeline) {
      const b = tl.block;
      c.line().line(`// ── linea temporale per [${b.groupBy.join(', ')}]: segmenti contigui da ${b.from} a ${b.to}${b.priority ? `, vince ${b.priority} più alto` : ''}`);
      c.line(`rows = Ops.timeline(rows, ${list(b.groupBy)}, ${jstr(b.from)}, ${jstr(b.to)}, ${b.priority ? jstr(b.priority) : 'null'}, ${list(b.merge)});`);
    }

    for (const r of plan.reduce) {
      const b = r.block;
      const km = /^(min|max)\(\s*([\w$]+)\s*\)$/i.exec(b.keep.trim());
      const keep = km ? km[1]!.toLowerCase() : b.keep.trim();
      c.line().line(`// ── reduce per [${b.groupBy.join(', ')}], keep ${b.keep}`);
      c.open('{');
      c.line('Map<String, Ops.GroupAgg> aggregates = new LinkedHashMap<>();');
      for (const a of b.aggregate) {
        const call = parseSafe(a.expr) as Extract<Expr, { type: 'call' }>;
        const arg = call.args[0]!;
        const isRows = arg.type === 'ref' && arg.path[arg.path.length - 1] === '$rows';
        const vals = isRows ? 'List.of()' : `Ops.col(g, t -> ${toJava(arg, rowCtx())})`;
        c.line(`aggregates.put(${jstr(a.name)}, g -> F.agg(${jstr(call.name)}, ${vals}, g.size(), ${isRows}));`);
      }
      if (b.strict?.length)
        c.line(`rows = Ops.reduce(rows, ${list(r.before)}, ${list(b.groupBy)}, ${jstr(keep)}, ${km ? jstr(km[2]!) : 'null'}, ${list(b.maintain)}, aggregates, ${list(b.strict)}, tr); // maintain: valori uguali nel gruppo`);
      else c.line(`rows = Ops.reduce(rows, ${list(r.before)}, ${list(b.groupBy)}, ${jstr(keep)}, ${km ? jstr(km[2]!) : 'null'}, ${list(b.maintain)}, aggregates);`);
      c.close();
    }

    for (const a of plan.addRows) {
      const b = a.block;
      c.line().line(`// ── add_rows da ${b.source}`);
      c.open(`for (SrcRow r : ${srcVar.get(b.source)}) {`);
      c.line('Map<String, Object> t = new LinkedHashMap<>();');
      for (const f of b.fields) c.line(`t.put(${jstr(f.name)}, safe(res, ${jstr(`${t.name}.${f.name}`)}, () -> ${toJava(parseSafe(f.expr), rowCtx())}));`);
      c.line('rows.add(t);');
      c.close();
    }

    for (const o of plan.order) {
      const b = o.block;
      const n = b.number;
      c.line().line(`// ── ordinamento per [${b.by.map((x) => x.field + (x.desc ? ' desc' : '')).join(', ')}]${n ? `, progressivo ${n.field}` : ''}`);
      c.line(
        `rows = Ops.order(rows, ${list(b.by.map((x) => x.field))}, java.util.List.of(${b.by.map((x) => String(x.desc)).join(', ')}), ${n ? jstr(n.field) : 'null'}, ${list(n?.per ?? [])}, ${n?.start ?? 1}L, ${n?.width ?? 0});`,
      );
    }

    c.line().line(`List<String> cols = new ArrayList<>(${list(plan.final)});`);
    c.line('Ops.align(rows, cols);').line('tr.columns = cols;').line('tr.rows = rows;');
    c.line('tr.ownRejected = new ArrayList<>(tr.rejected);');
    if (t.internal) c.line('tr.internal = true; // passo intermedio: i suoi scarti contano nei target a valle');
    for (const u of t.upstream ?? []) c.line(`Ops.addUpstream(tr, res.target(${jstr(u)}), ${jstr(u)}); // scarti del passo a monte ${u}`);

    const checks = spec.reconcile.filter((x) => x.target === t.name).flatMap((x) => x.checks);
    if (checks.length) {
      c.line().line('// ── quadrature');
      c.line('List<Map<String, Object>> rej = tr.rejected.stream().map(x -> x.values).toList();');
      for (const chk of checks) {
        const ast = parseSafe(chk);
        c.open('{');
        c.line(`RunResult.Check c = new RunResult.Check(${jstr(chk)});`);
        c.open('try {');
        const ctx: JavaCtx = {
          src: () => 'null',
          tgt: () => 'null',
          aggregate: (call) => `c.term(${jstr(printExpr(call))}, ${datasetAgg(spec, call, srcVar, warnings)})`,
        };
        if (ast.type === 'bin' && ['=', '!=', '<', '<=', '>', '>='].includes(ast.op)) {
          c.line(`Object left = ${toJava(ast.left, ctx)};`).line(`Object right = ${toJava(ast.right, ctx)};`);
          if (ast.left.type !== 'call') c.line(`c.term(${jstr(printExpr(ast.left))}, left);`);
          if (ast.right.type !== 'call') c.line(`c.term(${jstr(printExpr(ast.right))}, right);`);
          const lit = (n: string): Expr => ({ type: 'ref', path: [n], pos: 0 });
          c.line(`c.passed = F.truthy(${toJava({ ...ast, left: lit('left'), right: lit('right') }, { src: () => 'null', tgt: (f) => f })});`);
        } else c.line(`c.passed = F.truthy(${toJava(ast, ctx)});`);
        c.mid('} catch (RuntimeException e) {');
        c.line('c.passed = false;').line('c.error = e.getMessage();');
        c.close();
        c.line('tr.reconcile.add(c);');
        c.close();
      }
    }
    const p = t.policy ?? spec.policy;
    const out = hl.outputs.get(t.name);
    if (out) c.line().line(`// ── uscita host (${out.layout.name}, ${out.layout.recordLength} byte, ${out.host.encoding})`).line(`Ops.writeHost(tr, ${name}Layouts.${out.constant}, ${name}Layouts.${out.constant}_OPTS);`);
    if (!t.internal) c.line().line(`res.applyPolicy(tr, ${jstr(p.acceptance)}, ${jnum(p.minRate)}, ${p.reconcile === 'block'});`);
    c.line('return tr;');
    c.close();
  }
  c.close();
  return c.toString();
}

/** Aggregato su un dataset intero (reconcile): sorgente, target o scarti. */
function datasetAgg(spec: Spec, call: Extract<Expr, { type: 'call' }>, srcVar: Map<string, string>, warnings: string[]): string {
  const arg = call.args[0]!;
  const isRows = arg.type === 'ref' && arg.path[arg.path.length - 1] === '$rows';
  const refs: string[][] = [];
  const collect = (e: Expr) => {
    if (e.type === 'ref') refs.push(e.path);
    if (e.type === 'call') e.args.forEach(collect);
    if (e.type === 'bin') {
      collect(e.left);
      collect(e.right);
    }
    if (e.type === 'unary') collect(e.arg);
  };
  collect(arg);
  const head = refs[0];
  if (head?.[0] === 'src') {
    const ns = head[1]!;
    const v = srcVar.get(ns);
    if (!v) {
      warnings.push(`reconcile: sorgente ${ns} sconosciuta`);
      return 'null';
    }
    const vals = isRows ? 'List.of()' : `Ops.colSrc(${v}, r -> ${toJava(arg, { src: (n, f) => (n === ns && (!isJoin(spec, n) || spec.sources.some((x) => x.name === n && x.fields?.some((d) => d.name === f))) ? `r.get(${jstr(n)}, ${jstr(f)})` : `r.any(${jstr(f)})`), tgt: () => 'null' })})`;
    return `F.agg(${jstr(call.name)}, ${vals}, ${v}.size(), ${isRows})`;
  }
  const ds = head?.[0] === 'rej' ? 'rej' : 'rows';
  const vals = isRows ? 'List.of()' : `Ops.col(${ds}, t -> ${toJava(arg, { src: () => 'null', tgt: (f) => `t.get(${jstr(f)})` })})`;
  return `F.agg(${jstr(call.name)}, ${vals}, ${ds}.size(), ${isRows})`;
}

function parseSafe(s: string): Expr {
  return parseExpr(s);
}

function uniqueRefs(e: Expr): string[] {
  const out: string[] = [];
  const visit = (n: Expr) => {
    if (n.type === 'ref') {
      const f = n.path[0] === 'tgt' ? n.path[1] : n.path.length === 1 ? n.path[0] : undefined;
      if (f && f !== '$rows' && !out.includes(f)) out.push(f);
    }
    if (n.type === 'call') n.args.forEach(visit);
    if (n.type === 'bin') {
      visit(n.left);
      visit(n.right);
    }
    if (n.type === 'unary') visit(n.arg);
  };
  visit(e);
  return out;
}

function resource(spec: Spec, pkg: string, name: string) {
  return `package ${pkg}.rule;

import ${pkg}.runtime.RunResult;
import jakarta.inject.Inject;
import jakarta.ws.rs.Consumes;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.NotFoundException;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.core.MediaType;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;

/**
 * API della regola ${spec.key}.
 *
 *   POST /rules/${spec.key}/run   { "<input>": "<csv>", … }  → esito, dati, scarti, quadrature
 *   GET  /rules/${spec.key}/spec  → YAML da cui è stata generata
 */
@Path("/rules/${spec.key}")
public class ${name}Resource {

    @Inject
    ${name}Pipeline pipeline;

    @POST
    @Path("/run")
    @Consumes(MediaType.APPLICATION_JSON)
    @Produces(MediaType.APPLICATION_JSON)
    public RunResult run(Map<String, String> inputs) {
        return pipeline.run(inputs);
    }

    @GET
    @Path("/spec")
    @Produces("application/yaml")
    public String spec() throws IOException {
        try (InputStream in = getClass().getResourceAsStream("/rules/${spec.key}.yaml")) {
            if (in == null) throw new NotFoundException();
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }
}
`;
}

/** Dati di prova e risultati attesi di ogni scenario, come risorse di test (fixtures/<scenario>/…). */
export function fixtureFiles(spec: Spec, scenarios: Scenario[], base = 'src/test/resources/fixtures'): GeneratedFiles {
  const out: GeneratedFiles = {};
  scenarios.forEach((sc, i) => {
    const dir = `${base}/${scenarioSlug(sc.name, i)}`;
    for (const s of spec.sources) {
      if (s.kind !== 'file') continue;
      const v = sc.inputs[s.name];
      if (v && typeof v === 'object' && v.format === 'binary') out[`${dir}/inputs/${s.name}.dat`] = fromBase64(v.content);
      else out[`${dir}/inputs/${s.name}.csv`] = typeof v === 'string' ? v : (v?.content ?? '');
    }
    for (const t of sc.expected.targets) {
      out[`${dir}/expected/${t.name}.csv`] = toCsv(t.data.columns, t.data.rows.map((r) => r.values));
      const rejCols = Object.keys(t.rejected[0]?.values ?? {});
      out[`${dir}/expected/${t.rejectedName}.csv`] = rejCols.length ? toCsv(rejCols, t.rejected.map((r) => r.values)) : '\n';
      if (t.output.format === 'host' && t.output.base64 !== undefined) out[`${dir}/expected/${t.name}.out.dat`] = fromBase64(t.output.base64);
    }
    out[`${dir}/expected/status.txt`] = `${sc.expected.status}\n`;
    out[`${dir}/scenario.txt`] = `${sc.name}\n`;
  });
  return out;
}

function fixturesJava(pkg: string, spec: Spec) {
  const inputs = spec.sources.filter((s) => s.kind === 'file').map((s) => s.name);
  return `package ${pkg}.rule;

import static org.junit.jupiter.api.Assertions.assertEquals;

import ${pkg}.runtime.Csv;
import ${pkg}.runtime.F;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Dati del laboratorio (src/test/resources/fixtures) e confronto dei risultati. */
final class Fixtures {
    private Fixtures() {
    }

    static String read(String path) {
        try (InputStream in = Fixtures.class.getResourceAsStream("/fixtures/" + path)) {
            if (in == null) throw new IllegalStateException("risorsa mancante: " + path);
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    static byte[] bytes(String path) {
        try (InputStream in = Fixtures.class.getResourceAsStream("/fixtures/" + path)) {
            if (in == null) throw new IllegalStateException("risorsa mancante: " + path);
            return in.readAllBytes();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    static boolean exists(String path) {
        return Fixtures.class.getResource("/fixtures/" + path) != null;
    }

    /** Input di uno scenario: i dataset host (.dat) viaggiano in base64, come nell'API. */
    static Map<String, String> inputs(String scenario) {
        Map<String, String> m = new LinkedHashMap<>();
        for (String name : List.of(${inputs.map(jstr).join(', ')})) {
            String base = scenario + "/inputs/" + name;
            if (exists(base + ".dat")) m.put(name, Base64.getEncoder().encodeToString(bytes(base + ".dat")));
            else m.put(name, read(base + ".csv"));
        }
        return m;
    }

    /** Valore confrontabile: i numeri in forma canonica (-200, -200.0 e "-200" coincidono), vuoto = null. */
    static String norm(Object v) {
        if (v == null) return null;
        String s = F.toStr(v);
        if (s.isEmpty()) return null;
        Double n = F.toNum(s);
        return n != null ? F.fmtNum(n) : s;
    }

    static List<List<String>> normalize(List<String> columns, List<Map<String, Object>> rows) {
        List<List<String>> out = new ArrayList<>();
        for (Map<String, Object> r : rows) {
            List<String> line = new ArrayList<>();
            for (String c : columns) line.add(norm(r.get(c)));
            out.add(line);
        }
        return out;
    }

    /** Confronta righe e colonne prodotte con il CSV atteso, nello stesso ordine. */
    static void assertRows(String expectedPath, List<String> columns, List<Map<String, Object>> rows) {
        Csv.Table expected = Csv.parse(read(expectedPath), ',');
        if (expected.columns().isEmpty()) {
            assertEquals(0, rows.size(), expectedPath + ": attese 0 righe");
            return;
        }
        assertEquals(expected.columns(), columns, expectedPath + ": colonne");
        assertEquals(normalize(expected.columns(), expected.rows()), normalize(columns, rows), expectedPath + ": righe");
    }
}
`;
}

function pipelineTest(spec: Spec, pkg: string, name: string, scenarios: Scenario[]) {
  const c = new Code();
  c.line(`package ${pkg}.rule;`).line();
  c.line('import static org.junit.jupiter.api.Assertions.assertEquals;').line();
  c.line(`import ${pkg}.runtime.RunResult;`).line('import java.util.Base64;').line('import java.util.List;').line('import java.util.Map;').line('import org.junit.jupiter.api.Test;').line();
  c.line('/** Test di regressione: un test per ogni scenario di prova verificato nel laboratorio. */');
  c.open(`class ${name}PipelineTest {`);
  scenarios.forEach((sc, i) => {
    const slug = scenarioSlug(sc.name, i);
    const ex = (f: string) => jstr(`${slug}/expected/${f}`);
    c.line();
    c.line(`/** Scenario «${sc.name.replace(/\*\//g, '')}». */`);
    c.line('@Test');
    c.open(`void ${slug}() {`);
    c.line(`RunResult r = new ${name}Pipeline().run(Fixtures.inputs(${jstr(slug)}));`);
    c.line(`assertEquals(Fixtures.read(${ex('status.txt')}).trim(), r.status, "stato: " + r.errors);`);
    for (const t of sc.expected.targets) {
      const v = `t${pascal(t.name)}`;
      c.line(`RunResult.Target ${v} = r.target(${jstr(t.name)});`);
      c.line(`Fixtures.assertRows(${ex(`${t.name}.csv`)}, ${v}.columns, ${v}.rows);`);
      c.line(`Fixtures.assertRows(${ex(`${t.rejectedName}.csv`)}, ${list(Object.keys(t.rejected[0]?.values ?? {}))}, ${v}.rejected.stream().map(x -> x.values).toList());`);
      c.line(`assertEquals(${t.policy.valid}, ${v}.policy.valid, "righe valide");`);
      c.line(`assertEquals(${t.policy.passed}, ${v}.policy.passed, "esito policy");`);
      t.reconcile.forEach((chk, k) => c.line(`assertEquals(${chk.passed}, ${v}.reconcile.get(${k}).passed, ${jstr(chk.check)});`));
      if (t.output.format === 'host' && t.output.base64 !== undefined) {
        c.line('// stessi byte EBCDIC prodotti dal laboratorio');
        c.line(`assertEquals(Base64.getEncoder().encodeToString(Fixtures.bytes(${ex(`${t.name}.out.dat`)})), ${v}.outputBase64, "dataset host di uscita");`);
      }
    }
    c.close();
  });
  c.line();
  c.line('@Test');
  c.open('void inputMancanteDaErrore() {');
  c.line(`RunResult r = new ${name}Pipeline().run(Map.of());`);
  c.line('assertEquals("ERROR", r.status);');
  c.close();
  c.close();
  void spec;
  return c.toString();
}

function resourceTest(spec: Spec, pkg: string, name: string, sc: Scenario) {
  const status = sc.expected.status;
  return `package ${pkg}.rule;

import static io.restassured.RestAssured.given;
import static org.hamcrest.Matchers.equalTo;

import io.quarkus.test.junit.QuarkusTest;
import io.restassured.http.ContentType;
import org.junit.jupiter.api.Test;

@QuarkusTest
class ${name}ResourceTest {

    @Test
    void eseguiLaRegolaViaRest() {
        given()
            .contentType(ContentType.JSON)
            .body(Fixtures.inputs(${jstr(scenarioSlug(sc.name, 0))}))
            .when()
            .post("/rules/${spec.key}/run")
            .then()
            .statusCode(200)
            .body("status", equalTo(${jstr(status)}));
    }
}
`;
}

function readme(spec: Spec, name: string, artifactId: string, scenarioCount: number) {
  const withTests = scenarioCount > 0;
  return `# ${artifactId}

Microservizio Quarkus generato da **Mapping Lab** per la regola \`${spec.key}\` ${spec.version}.

## Avvio

\`\`\`bash
mvn quarkus:dev        # http://localhost:8080
mvn test               # ${withTests ? `${scenarioCount} scenari di prova verificati nel laboratorio` : 'nessun test generato'}
mvn package            # target/quarkus-app/quarkus-run.jar
\`\`\`

## API

\`\`\`bash
curl -s localhost:8080/rules/${spec.key}/run -H 'Content-Type: application/json' \\
  -d '{${spec.sources
    .filter((s) => s.kind === 'file')
    .map((s) => `"${s.name}": "<csv>"`)
    .join(', ')}}'
\`\`\`

La risposta contiene \`status\` (ACCEPTED, REJECTED, ERROR), i dati di ogni target, gli scarti con il motivo,
le quadrature con i valori calcolati e l'esito della policy. Health check: \`/q/health\`.

## Struttura

- \`rule/${name}Pipeline.java\`: la regola tradotta in Java (generata, non modificare a mano).
- \`rule/${name}Resource.java\`: endpoint REST.
- \`runtime/\`: funzioni e operazioni con la stessa semantica del motore del laboratorio.
${withTests ? '- `src/test/resources/fixtures`: dati di prova e risultato atteso esportati dal laboratorio.\n' : ''}
## Formati

${spec.sources
  .filter((s) => s.kind === 'file' && s.type !== 'csv')
  .map((s) => `- \`${s.name}\` è \`${(s as { type: string }).type}\` in produzione: il servizio lo accetta in CSV. Per leggerlo nativamente sostituisci \`Ops.load\` in \`${name}Pipeline\`.`)
  .join('\n') || '- Tutti gli input sono CSV.'}
`;
}
