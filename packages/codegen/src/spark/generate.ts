import { orderSql, q, timelineSql } from '../sparksql/expr';
import { parseExpr, printExpr, type Expr, type Spec } from '@mapping-lab/spec-model';
import { Code, jnum, jstr, pascal, toJava, type JavaCtx } from '../java';
import { columnPlan, DEFAULTS, fixtureSeparator, namespacesOf, scenarioSlug, scenariosOf, splitFields, type CodegenOptions, type CodegenResult, type GeneratedFiles, type Scenario } from '../model';
import { fixtureFiles } from '../quarkus/generate';
import { hostLayouts, layoutsJava } from '../hostgen';
import { quarkusRuntime } from '../quarkus/runtime';
import { sparkAgg, toSpark, truthy, type SparkCtx } from './expr';

const list = (xs: string[]) => (xs.length ? `List.of(${xs.map(jstr).join(', ')})` : 'List.of()');
const cols = (xs: string[]) => xs.map((x) => `col(${jstr(x)})`).join(', ');

/** Genera un job Apache Spark (Java) che applica la regola, con i test ricavati dal laboratorio. */
export function generateSpark(spec: Spec, opts: CodegenOptions = {}): CodegenResult {
  const pkg = opts.packageName ?? DEFAULTS.packageName;
  const name = pascal(spec.key);
  const artifactId = opts.artifactId ?? `${spec.key.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}-spark`;
  const groupId = opts.groupId ?? DEFAULTS.groupId;
  const warnings: string[] = [];
  const pdir = `src/main/java/${pkg.replace(/\./g, '/')}`;
  const tdir = `src/test/java/${pkg.replace(/\./g, '/')}`;
  const runtime = quarkusRuntime(pkg);
  const pick = (f: string) => Object.entries(runtime).find(([k]) => k.endsWith(`/${f}`))!;
  const hl = hostLayouts(spec, opts.copybooks);
  const refs = [...hl.inputs.values(), ...hl.outputs.values()];

  const files: GeneratedFiles = {
    'pom.xml': pom(groupId, artifactId, spec, opts.sparkVersion ?? DEFAULTS.sparkVersion, opts.javaVersion ?? DEFAULTS.javaVersion, `${pkg}.spark.${name}Job`),
    '.gitignore': 'target/\n.idea/\n*.iml\n.vscode/\nspark-warehouse/\n',
    [pick('F.java')[0]]: pick('F.java')[1],
    [pick('Csv.java')[0]]: pick('Csv.java')[1],
    [pick('Pic.java')[0]]: pick('Pic.java')[1],
    [pick('Host.java')[0]]: pick('Host.java')[1],
    [`${pdir}/spark/S.java`]: sparkHelpers(pkg),
    [`${pdir}/spark/${name}Job.java`]: job(spec, pkg, name, warnings, hl),
  };
  if (refs.length) files[`${pdir}/spark/${name}Layouts.java`] = layoutsJava(`${pkg}.spark`, `${name}Layouts`, refs);
  if (opts.specText) files[`src/main/resources/rules/${spec.key}.yaml`] = opts.specText;
  const scenarios = scenariosOf(opts);
  if (scenarios.length) {
    Object.assign(files, fixtureFiles(spec, scenarios));
    files[`${tdir}/spark/${name}JobTest.java`] = jobTest(spec, pkg, name, scenarios, hl);
  } else warnings.push('Nessun dato di prova: il progetto è generato senza test. Esegui la regola nel laboratorio prima di generare per includerli.');
  warnings.push(
    'Spark: le join confrontano le chiavi come testo ("1" e "1.0" non si abbinano, nel laboratorio sì); min/max restituiscono il numero in forma decimale (-200.0); first/last seguono l’ordine di lettura, che dopo join e shuffle non è garantito.',
  );
  if (spec.mapping.some((m) => m.fields.some((f) => /[-+*/%]|\b(sum|avg)\(/.test(f.expr))))
    warnings.push('Spark: + - * / e sum/avg usano decimali esatti (UDF con BigDecimal e decimal(38,18)), come il laboratorio: più lenti del double, ma senza errori sugli importi.');
  files['README.md'] = readme(spec, name, artifactId, pkg, scenarios.length > 0);
  return { files, warnings: [...new Set(warnings)], testCommand: 'mvn test' };
}

export function pom(groupId: string, artifactId: string, spec: Spec, spark: string, java: number, mainClass: string, scala = '2.13') {
  const hasHost = false; // i dataset host si leggono con il codec Java del progetto (Host.java)
  void spec;
  return `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <modelVersion>4.0.0</modelVersion>
  <groupId>${groupId}</groupId>
  <artifactId>${artifactId}</artifactId>
  <version>${/^\d+\.\d+\.\d+$/.test(spec.version) ? spec.version : '1.0.0'}-SNAPSHOT</version>

  <properties>
    <maven.compiler.release>${java}</maven.compiler.release>
    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
    <spark.version>${spark}</spark.version>
    <scala.binary.version>${scala}</scala.binary.version>
    <junit.version>5.13.4</junit.version>
  </properties>

  <dependencies>
    <!-- Fornita dal cluster in esecuzione (spark-submit): "provided". -->
    <dependency>
      <groupId>org.apache.spark</groupId>
      <artifactId>spark-sql_\${scala.binary.version}</artifactId>
      <version>\${spark.version}</version>
      <scope>provided</scope>
    </dependency>
${
  hasHost
    ? `    <!-- Lettura dei file host con copybook COBOL (Cobrix). Verifica la versione compatibile con Spark \${spark.version}. -->
    <dependency>
      <groupId>za.co.absa.cobrix</groupId>
      <artifactId>spark-cobol_\${scala.binary.version}</artifactId>
      <version>2.8.4</version>
    </dependency>
`
    : ''
}    <dependency>
      <groupId>org.junit.jupiter</groupId>
      <artifactId>junit-jupiter</artifactId>
      <version>\${junit.version}</version>
      <scope>test</scope>
    </dependency>
  </dependencies>

  <build>
    <plugins>
      <plugin>
        <artifactId>maven-surefire-plugin</artifactId>
        <version>3.5.3</version>
        <configuration>
          <!-- Spark su Java 17+ ha bisogno di aprire alcuni moduli. -->
          <argLine>--add-opens=java.base/java.lang=ALL-UNNAMED --add-opens=java.base/java.nio=ALL-UNNAMED --add-opens=java.base/sun.nio.ch=ALL-UNNAMED --add-opens=java.base/java.util=ALL-UNNAMED --add-opens=java.base/java.lang.invoke=ALL-UNNAMED</argLine>
        </configuration>
      </plugin>
      <plugin>
        <artifactId>maven-shade-plugin</artifactId>
        <version>3.6.0</version>
        <executions>
          <execution>
            <phase>package</phase>
            <goals><goal>shade</goal></goals>
            <configuration>
              <transformers>
                <transformer implementation="org.apache.maven.plugins.shade.resource.ManifestResourceTransformer">
                  <mainClass>${mainClass}</mainClass>
                </transformer>
              </transformers>
            </configuration>
          </execution>
        </executions>
      </plugin>
    </plugins>
  </build>
</project>
`;
}

export function sparkHelpers(pkg: string) {
  return String.raw`package __PKG__.spark;

import static org.apache.spark.sql.functions.*;

import __PKG__.runtime.F;
import __PKG__.runtime.Host;
import __PKG__.runtime.Pic;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.apache.spark.api.java.JavaRDD;
import org.apache.spark.api.java.JavaSparkContext;
import org.apache.spark.sql.Column;
import org.apache.spark.sql.Dataset;
import org.apache.spark.sql.Row;
import org.apache.spark.sql.RowFactory;
import org.apache.spark.sql.SparkSession;
import org.apache.spark.sql.api.java.UDF1;
import org.apache.spark.sql.api.java.UDF2;
import org.apache.spark.sql.expressions.UserDefinedFunction;
import org.apache.spark.sql.expressions.Window;
import org.apache.spark.sql.expressions.WindowSpec;
import org.apache.spark.sql.types.DataTypes;
import org.apache.spark.sql.types.StructField;
import org.apache.spark.sql.types.StructType;

/** Funzioni di supporto: riproducono in Spark la semantica del laboratorio (testo che vale come numero, null, verità). */
public final class S {
    /** Numero valido secondo il laboratorio, anche con la virgola decimale. */
    private static final String NUM = "^[+-]?([0-9]+([.,][0-9]*)?|[.,][0-9]+)([eE][+-]?[0-9]+)?$";

    private S() {
    }

    /** Valore numerico o null, senza errori anche in modalità ANSI. */
    public static Column num(Column c) {
        Column s = trim(c.cast("string"));
        Column norm = when(s.contains("."), s).otherwise(regexp_replace(s, ",", "."));
        return when(s.rlike(NUM), norm.cast("double"));
    }

    public static Column truthy(Column c) {
        Column s = lower(trim(c.cast("string")));
        return coalesce(not(s.isin("false", "0", "")), lit(false));
    }

    /** -1, 0, 1: numerico se entrambi i valori sono numeri, altrimenti testuale; null se uno è null. */
    public static Column cmp(Column a, Column b) {
        Column na = num(a);
        Column nb = num(b);
        Column sa = a.cast("string");
        Column sb = b.cast("string");
        return when(na.isNotNull().and(nb.isNotNull()), when(na.lt(nb), -1).when(na.gt(nb), 1).otherwise(0))
                .otherwise(when(sa.lt(sb), -1).when(sa.gt(sb), 1).when(sa.equalTo(sb), 0));
    }

    public static Column eqAny(Column a, Column b) {
        return when(a.isNull().and(b.isNull()), lit(true)).otherwise(coalesce(cmp(a, b).equalTo(0), lit(false)));
    }

    public static Column eqNum(Column a, Column b) {
        return when(a.isNull().and(b.isNull()), lit(true)).otherwise(coalesce(num(a).equalTo(num(b)), lit(false)));
    }

    /** Divisione: per zero dà null (nel laboratorio il campo diventa null con una nota). */
    public static Column div(Column a, Column b) {
        return when(b.notEqual(lit(0.0)), a.divide(b));
    }

    public static Column mod(Column a, Column b) {
        return when(b.notEqual(lit(0.0)), a.mod(b));
    }

    public static Column substr(Column s, Column start, Column len) {
        Column from = when(start.lt(lit(1.0)), lit(1)).otherwise(start.cast("int"));
        return s.substr(from, len == null ? lit(Integer.MAX_VALUE) : len.cast("int"));
    }

    /** Finestra sul gruppo, ordinata per lettura e con tutte le righe del gruppo. */
    public static WindowSpec w(Column... keys) {
        return Window.partitionBy(keys).orderBy(col("__seq")).rowsBetween(Window.unboundedPreceding(), Window.unboundedFollowing());
    }

    /** Valore esatto in decimal(38,18) (null se non è un numero). */
    public static Column dec(Column c) {
        Column s = trim(c.cast("string"));
        Column norm = when(s.contains("."), s).otherwise(regexp_replace(s, ",", "."));
        return when(s.rlike(NUM), norm.cast("decimal(38,18)"));
    }

    /** Decimale come testo senza zeri finali ("528.200" → "528.2"), come nel laboratorio. */
    public static Column plain(Column d) {
        Column s = d.cast("string");
        return when(s.contains("."), regexp_replace(regexp_replace(s, "0+$", ""), "\\.$", "")).otherwise(s);
    }

    /** Aggregato del linguaggio; arg null = count($rows); w null = su tutto il dataset. */
    public static Column agg(String name, Column arg, WindowSpec w) {
        Column c;
        switch (name) {
            case "count":
                c = count(arg == null ? lit(1) : arg);
                return (w == null ? c : c.over(w)).cast("double");
            case "count_distinct":
                return w == null ? countDistinct(arg) : size(collect_set(arg).over(w));
            case "sum":
            case "avg": {
                c = name.equals("sum") ? sum(dec(arg)) : avg(dec(arg));
                return plain(w == null ? c : c.over(w));
            }
            case "min":
            case "max": {
                // Numerico se ci sono numeri, altrimenti confronto testuale (come nel laboratorio).
                Column n = name.equals("max") ? max(num(arg)) : min(num(arg));
                Column s = name.equals("max") ? max(arg.cast("string")) : min(arg.cast("string"));
                if (w != null) {
                    n = n.over(w);
                    s = s.over(w);
                }
                return when(n.isNotNull(), n.cast("string")).otherwise(s);
            }
            case "first":
                c = first(arg);
                break;
            case "last":
                c = last(arg);
                break;
            default:
                throw new IllegalArgumentException("aggregato sconosciuto: " + name);
        }
        return w == null ? c : c.over(w);
    }

    // ───────────── UDF con la stessa semantica del laboratorio ─────────────

    private static Object safe(java.util.function.Supplier<Object> f) {
        try {
            return f.get();
        } catch (F.EvalException e) {
            return null; // nel laboratorio il campo diventa null con una nota
        }
    }

    private static String str(Object o) {
        return o == null ? null : F.toStr(o);
    }

    public static final UserDefinedFunction ADD = udf((UDF2<String, String, String>) (a, b) -> str(F.add(a, b)), DataTypes.StringType);
    public static final UserDefinedFunction SUB = udf((UDF2<String, String, String>) (a, b) -> str(F.sub(a, b)), DataTypes.StringType);
    public static final UserDefinedFunction MUL = udf((UDF2<String, String, String>) (a, b) -> str(F.mul(a, b)), DataTypes.StringType);
    public static final UserDefinedFunction DIV = udf((UDF2<String, String, String>) (a, b) -> str(safe(() -> F.div(a, b))), DataTypes.StringType);
    public static final UserDefinedFunction MOD = udf((UDF2<String, String, String>) (a, b) -> str(safe(() -> F.mod(a, b))), DataTypes.StringType);
    public static final UserDefinedFunction NEG = udf((UDF1<String, String>) a -> str(F.neg(a)), DataTypes.StringType);
    public static final UserDefinedFunction PIC = udf((UDF2<String, String, String>) (x, p) -> str(safe(() -> Pic.toPic(x, p, false))), DataTypes.StringType);
    public static final UserDefinedFunction ROUND_PIC = udf((UDF2<String, String, String>) (x, p) -> str(safe(() -> Pic.toPic(x, p, true))), DataTypes.StringType);
    public static final UserDefinedFunction IMPLIED = udf((UDF2<String, String, String>) (x, p) -> str(safe(() -> Pic.implied(x, p))), DataTypes.StringType);
    public static final UserDefinedFunction FITS_PIC = udf((UDF2<String, String, Boolean>) (x, p) -> Pic.fitsPic(x, p), DataTypes.BooleanType);

    // ───────────── dataset host ─────────────

    /** Valori decodificati come testo canonico (i decimali esatti, i COMP-1/2 con le cifre più corte). */
    private static String cell(Object v) {
        if (v == null) return null;
        if (v instanceof Double d) {
            java.math.BigDecimal b = Pic.decimal(d);
            return b == null ? null : b.toPlainString();
        }
        return v.toString();
    }

    /**
     * Legge un dataset host EBCDIC con il tracciato del copybook. Record fissi: binaryRecords (divisibile in partizioni);
     * record variabili con RDW: un file per task.
     */
    public static Dataset<Row> readHost(SparkSession spark, String path, Host.Layout layout, Host.Options opts) {
        JavaSparkContext jsc = JavaSparkContext.fromSparkContext(spark.sparkContext());
        List<StructField> fields = new ArrayList<>();
        for (Host.Field f : layout.fields()) if (!f.filler()) fields.add(DataTypes.createStructField(f.column(), DataTypes.StringType, true));
        StructType schema = DataTypes.createStructType(fields);
        JavaRDD<Row> rows;
        if (opts.variable || opts.lines) {
            // Record variabili o righe di testo: ogni file si legge intero e si divide in record.
            rows = jsc.binaryFiles(path).values().flatMap(stream -> {
                List<Row> out = new ArrayList<>();
                for (Map<String, Object> r : Host.decodeAll(stream.toArray(), layout, opts, new ArrayList<>())) out.add(RowFactory.create(r.values().stream().map(S::cell).toArray()));
                return out.iterator();
            });
        } else {
            rows = jsc.binaryRecords(path, layout.recordLength()).map(rec -> {
                List<Map<String, Object>> one = Host.decodeAll(rec, layout, opts, new ArrayList<>());
                return RowFactory.create(one.get(0).values().stream().map(S::cell).toArray());
            });
        }
        return spark.createDataFrame(rows, schema);
    }

    /** Scrive il target nel tracciato host. Raccoglie le righe sul driver: adatto a uscite fino a qualche milione di record. */
    public static Host.Encoded writeHost(Dataset<Row> d, Host.Layout layout, Host.Options opts) {
        List<Map<String, Object>> rows = new ArrayList<>();
        String[] cols = d.columns();
        for (Row r : d.collectAsList()) {
            Map<String, Object> m = new LinkedHashMap<>();
            for (int i = 0; i < cols.length; i++) m.put(cols[i], r.isNullAt(i) ? null : r.get(i));
            rows.add(m);
        }
        return Host.encodeAll(rows, layout, opts);
    }

    /** Record di lunghezza fissa come vista con una colonna rec BINARY (binaryRecords: lettura divisa in partizioni). */
    public static void recordsView(SparkSession spark, String view, String path, int length) {
        JavaSparkContext jsc = JavaSparkContext.fromSparkContext(spark.sparkContext());
        JavaRDD<Row> rows = jsc.binaryRecords(path, length).map(b -> RowFactory.create((Object) b));
        spark.createDataFrame(rows, recSchema()).createOrReplaceTempView(view);
    }

    /** Record variabili con RDW (2 byte di lunghezza, 2 riservati) come vista con una colonna rec BINARY. */
    public static void variableRecordsView(SparkSession spark, String view, String path) {
        JavaSparkContext jsc = JavaSparkContext.fromSparkContext(spark.sparkContext());
        JavaRDD<Row> rows = jsc.binaryFiles(path).values().flatMap(stream -> {
            byte[] a = stream.toArray();
            List<Row> out = new ArrayList<>();
            int p = 0;
            while (p + 4 <= a.length) {
                int len = ((a[p] & 0xff) << 8) | (a[p + 1] & 0xff);
                if (len < 4 || p + len > a.length) break;
                out.add(RowFactory.create((Object) Arrays.copyOfRange(a, p + 4, p + len)));
                p += len;
            }
            return out.iterator();
        });
        spark.createDataFrame(rows, recSchema()).createOrReplaceTempView(view);
    }

    private static StructType recSchema() {
        return DataTypes.createStructType(List.of(DataTypes.createStructField("rec", DataTypes.BinaryType, false)));
    }

    /** Le colonne hanno già il prefisso <ns>__? */
    public static boolean hasPrefix(Dataset<Row> df, String ns) {
        return df.columns().length > 0 && Arrays.stream(df.columns()).allMatch(c -> c.startsWith(ns + "__"));
    }

    /** File accanto a un altro (stessa cartella, altro nome). */
    public static String sibling(String path, String name) {
        int i = path.lastIndexOf('/');
        return i < 0 ? name : path.substring(0, i + 1) + name;
    }

    /** Scrive dei byte nel percorso indicato con l'API Hadoop (file system locale, HDFS, s3a, abfss …). */
    public static void writeBytes(SparkSession spark, String path, byte[] data) {
        try {
            org.apache.hadoop.fs.Path p = new org.apache.hadoop.fs.Path(path);
            org.apache.hadoop.fs.FileSystem fs = p.getFileSystem(spark.sparkContext().hadoopConfiguration());
            try (java.io.OutputStream out = fs.create(p, true)) {
                out.write(data);
            }
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }

    /**
     * Scrive un dataset in un solo file con il nome indicato (csv o json): una partizione in una cartella temporanea,
     * poi il file part-* rinominato. Adatto alle uscite verso altri sistemi; per volumi molto grandi usare --output.
     */
    public static void writeSingle(SparkSession spark, Dataset<Row> d, String format, String path, Map<String, String> options) {
        String tmp = path + ".__tmp";
        d.coalesce(1).write().mode("overwrite").format(format).options(options).save(tmp);
        try {
            org.apache.hadoop.fs.Path dest = new org.apache.hadoop.fs.Path(path);
            org.apache.hadoop.fs.FileSystem fs = dest.getFileSystem(spark.sparkContext().hadoopConfiguration());
            org.apache.hadoop.fs.Path part = null;
            for (org.apache.hadoop.fs.FileStatus st : fs.listStatus(new org.apache.hadoop.fs.Path(tmp)))
                if (st.getPath().getName().startsWith("part-")) part = st.getPath();
            if (fs.exists(dest)) fs.delete(dest, true);
            if (part != null) fs.rename(part, dest);
            else fs.create(dest, true).close();
            fs.delete(new org.apache.hadoop.fs.Path(tmp), true);
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }

    /** Salva i byte di un dataset host (file system locale o montato; per HDFS usare l'API Hadoop FileSystem). */
    public static void saveBytes(String path, byte[] data) {
        try {
            java.nio.file.Path p = java.nio.file.Paths.get(path);
            if (p.getParent() != null) java.nio.file.Files.createDirectories(p.getParent());
            java.nio.file.Files.write(p, data);
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }

    /** Valore di un aggregato su tutto il dataset. */
    public static Object value(Dataset<Row> df, Column agg) {
        Row r = df.agg(agg).first();
        return r.isNullAt(0) ? null : r.get(0);
    }

    /** Rinomina le colonne di un input in <namespace>__<colonna>, così le join non hanno conflitti. */
    public static Dataset<Row> prefix(Dataset<Row> df, String ns) {
        return df.select(Arrays.stream(df.columns()).map(c -> col("\u0060" + c + "\u0060").as(ns + "__" + c)).toArray(Column[]::new));
    }

    /** Colonne <da>__x rinominate <a>__x (filtro su una sorgente con un solo namespace). */
    public static Dataset<Row> rename(Dataset<Row> df, String from, String to) {
        return df.select(Arrays.stream(df.columns()).map(c -> c.startsWith(from + "__") ? col("\u0060" + c + "\u0060").as(to + "__" + c.substring(from.length() + 2)) : col("\u0060" + c + "\u0060")).toArray(Column[]::new));
    }

    /** Colonna di join: il primo namespace che ha il campo. */
    public static Column pick(Dataset<Row> df, List<String> namespaces, String field) {
        List<String> names = Arrays.asList(df.columns());
        for (String ns : namespaces) if (names.contains(ns + "__" + field)) return col(ns + "__" + field);
        throw new IllegalArgumentException("colonna " + field + " assente in " + namespaces);
    }
}
`.replace(/__PKG__/g, pkg);
}

function job(spec: Spec, pkg: string, name: string, warnings: string[], hl: ReturnType<typeof hostLayouts>): string {
  const c = new Code();
  const v = (s: string) => `in${pascal(s)}`;
  const files = spec.sources.filter((s) => s.kind === 'file');

  c.line(`package ${pkg}.spark;`).line();
  c.line('import static org.apache.spark.sql.functions.*;').line();
  c.line(`import ${pkg}.runtime.F;`);
  c.line('import java.util.ArrayList;').line('import java.util.LinkedHashMap;').line('import java.util.List;').line('import java.util.Map;');
  c.line('import org.apache.spark.sql.Column;').line('import org.apache.spark.sql.Dataset;').line('import org.apache.spark.sql.Row;').line('import org.apache.spark.sql.SparkSession;').line('import org.apache.spark.sql.functions;');
  c.line('import org.apache.spark.sql.expressions.Window;').line();
  c.line('/**').line(` * Regola ${spec.key} ${spec.version} come job Spark, generata da Mapping Lab.`).line(' * Non modificare a mano: correggi lo YAML nel laboratorio, verificalo e rigenera.').line(' *');
  c.line(` *   spark-submit --class ${pkg}.spark.${name}Job app.jar \\`);
  for (const s of files) c.line(` *       --input ${s.name}=<percorso> \\`);
  c.line(' *       --output <cartella>').line(' */');
  c.open(`public final class ${name}Job {`);
  c.line(`public static final String KEY = ${jstr(spec.key)};`).line(`public static final String VERSION = ${jstr(spec.version)};`).line();
  c.line(`private ${name}Job() {`).line('}').line();

  // Classi del risultato
  c.line('/** Quadratura con i valori calcolati. */');
  c.open('public static final class Check {');
  c.line('public final String check;').line('public boolean passed;').line('public String error;').line('public final Map<String, Object> terms = new LinkedHashMap<>();');
  c.open('Check(String check) {').line('this.check = check;').close();
  c.open('Object term(String expr, Object value) {').line('terms.put(expr, value);').line('return value;').close();
  c.close().line();
  c.open('public static final class TargetOutput {');
  c.line('public final String name;').line('public final String rejectedName;').line('public Dataset<Row> data;').line('public Dataset<Row> rejected;');
  c.line('public long mapped;').line('public long rejectedCount;').line('/** Scarti di questo passo soltanto (senza quelli a monte). */').line('public Dataset<Row> ownRejected;').line('public long ownRejectedCount;').line('public long encodeErrors;').line(`/** Dataset host di uscita (se il target lo dichiara). */`).line(`public ${pkg}.runtime.Host.Encoded hostOutput;`).line('public final List<Check> checks = new ArrayList<>();').line('public boolean passed;').line('public final List<String> reasons = new ArrayList<>();');
  c.open('TargetOutput(String name, String rejectedName) {').line('this.name = name;').line('this.rejectedName = rejectedName;').close();
  c.close().line();
  c.open('public static final class Result {');
  c.line('/** ACCEPTED o REJECTED. */').line('public String status;').line('public final Map<String, TargetOutput> targets = new LinkedHashMap<>();');
  c.line('/** Passi intermedi (formato pipeline): dati letti da altri passi e scarti che contano nei target a valle. */').line('public final Map<String, TargetOutput> steps = new LinkedHashMap<>();');
  c.close().line();

  // Lettura
  c.line('/** Legge gli input nel formato di produzione dichiarato nella regola. */');
  c.open('public static Map<String, Dataset<Row>> read(SparkSession spark, Map<String, String> paths) {');
  c.line('Map<String, Dataset<Row>> m = new LinkedHashMap<>();');
  for (const s of files) {
    if (s.type === 'csv') c.line(`m.put(${jstr(s.name)}, spark.read().option("header", "true").option("sep", ${jstr(s.separator)}).option("inferSchema", "false").csv(paths.get(${jstr(s.name)})));`);
    else if (s.type === 'parquet') c.line(`m.put(${jstr(s.name)}, spark.read().parquet(paths.get(${jstr(s.name)})));`);
    else if (s.type === 'json') c.line(`m.put(${jstr(s.name)}, spark.read().json(paths.get(${jstr(s.name)})));`);
    else {
      const k = `${name}Layouts.${hl.inputs.get(s.name)!.constant}`;
      c.line(`// ${s.name}: dataset host EBCDIC decodificato con il tracciato del copybook (${hl.inputs.get(s.name)!.layout.recordLength} byte per record)`);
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

  // Trasformazione
  c.line('/** Applica la regola agli input (nome sorgente → dataset). */');
  c.open('public static Result transform(Map<String, Dataset<Row>> inputs) {');
  c.line('Result res = new Result();');
  // un target letto da una sorgente si calcola prima: le sorgenti non ancora dichiarate gli arrivano null (non le usa)
  const declared = new Set<string>();
  const called = new Set<string>();
  const mapOf = (tn: string) => (spec.targets.find((x) => x.name === tn)?.internal ? 'res.steps' : 'res.targets');
  const callTarget = (tn: string) => {
    if (called.has(tn)) return;
    called.add(tn);
    c.line(`${mapOf(tn)}.put(${jstr(tn)}, target${pascal(tn)}(res${spec.sources.map((s) => `, ${declared.has(s.name) ? v(s.name) : 'null'}`).join('')}));`);
  };
  for (const s of spec.sources) {
    if (s.kind === 'file') c.line(`Dataset<Row> ${v(s.name)} = S.prefix(inputs.get(${jstr(s.name)}), ${jstr(s.name)});`);
    else if (s.kind === 'target') {
      callTarget(s.target);
      c.line(`Dataset<Row> ${v(s.name)} = S.prefix(${mapOf(s.target)}.get(${jstr(s.target)}).data, ${jstr(s.name)}); // righe valide di ${s.target}`);
    } else if (s.kind === 'filter') {
      const N = namespacesOf(s.source, spec.sources);
      const fctx: SparkCtx = { src: (ns, f) => `col(${jstr(`${ns}__${f}`)})`, tgt: () => 'lit(null)', window: () => '', warn: (w) => warnings.push(`Spark (${s.name}): ${w}`) };
      const cond = s.rules.map((r) => truthy(toSpark(parseExpr(r), fctx)));
      const filtered = `${v(s.source)}.filter(${cond.join('.and(') + ')'.repeat(Math.max(0, cond.length - 1))})`;
      c.line(`Dataset<Row> ${v(s.name)} = ${N.length === 1 ? `S.rename(${filtered}, ${jstr(N[0]!)}, ${jstr(s.name)})` : filtered}; // filtro: ${s.rules.join(' e ').replace(/\s+/g, ' ')}`);
    } else if (s.kind === 'distinct') {
      const N = namespacesOf(s.source, spec.sources);
      const sel = s.by.map((b) => {
        const dot = b.indexOf('.');
        const col = dot > 0 ? b.slice(dot + 1) : b;
        const from = dot > 0 ? `col(${jstr(`${b.slice(0, dot)}__${col}`)})` : `S.pick(${v(s.source)}, ${list(N)}, ${jstr(col)})`;
        return `${from}.as(${jstr(`${s.name}__${col}`)})`;
      });
      c.line(`Dataset<Row> ${v(s.name)} = ${v(s.source)}.select(${sel.join(', ')}).dropDuplicates();`);
    } else if (s.kind === 'join') {
      const L = namespacesOf(s.left, spec.sources);
      const R = namespacesOf(s.right, spec.sources);
      const k = (df: string, side: string[], f: string) => {
        const dot = f.indexOf('.');
        return dot > 0 ? `col(${jstr(`${f.slice(0, dot)}__${f.slice(dot + 1)}`)})` : `S.pick(${df}, ${list(side)}, ${jstr(f)})`;
      };
      const cond = s.on.map((o) => `${k(v(s.left), L, o.left)}.equalTo(${k(v(s.right), R, o.right)})`).join('.and(') + ')'.repeat(s.on.length - 1);
      c.line(`Dataset<Row> ${v(s.name)} = ${v(s.left)}.join(${v(s.right)}, ${cond}, ${jstr(s.how === 'full' ? 'full' : s.how)});`);
    }
    if (s.fields?.length) {
      const ctx: SparkCtx = { src: (ns, f) => `col(${jstr(`${ns}__${f}`)})`, tgt: () => 'lit(null)', window: () => '', warn: (w) => warnings.push(`Spark (${s.name}): ${w}`) };
      for (const f of s.fields)
        c.line(`${v(s.name)} = ${v(s.name)}.withColumn(${jstr(`${s.name}__${f.name}`)}, ${toSpark(parseExpr(f.expr), ctx).c}); // campo calcolato: ${f.expr.replace(/\s+/g, ' ')}`);
    }
    declared.add(s.name);
  }
  for (const t of spec.targets) callTarget(t.name);
  c.line('res.status = res.targets.values().stream().allMatch(t -> t.passed) ? "ACCEPTED" : "REJECTED";');
  c.line('return res;');
  c.close();

  for (const t of spec.targets) {
    const plan = columnPlan(spec, t.name);
    let seq = ['__seq'];
    c.line();
    c.open(`private static TargetOutput target${pascal(t.name)}(Result res${spec.sources.map((s) => `, Dataset<Row> ${v(s.name)}`).join('')}) {`);
    c.line(`TargetOutput out = new TargetOutput(${jstr(t.name)}, ${jstr(t.rejected)});`);
    c.line('Dataset<Row> d = null;').line('Dataset<Row> rej = null;');
    spec.mapping
      .filter((m) => m.target === t.name)
      .forEach((m) => {
        const { rowFields, winFields, all } = splitFields(m.fields);
        const ctx: SparkCtx = {
          src: (ns, f) => {
            return `col(${jstr(`${ns}__${f}`)})`;
          },
          tgt: (f) => `col(${jstr(f)})`,
          window: (keys) => `S.w(${keys.join(', ')})`,
          warn: (w) => warnings.push(`Spark (${t.name}): ${w}`),
        };
        c.line().line(`// ── mapping ${m.source} → ${t.name}`);
        c.open('{');
        const from = m.where ? `${v(m.source)}.filter(${truthy(toSpark(parseExpr(m.where), ctx))})` : v(m.source);
        if (m.where) c.line(`// where: ${m.where.replace(/\s+/g, ' ')}`);
        c.line(`Dataset<Row> b = ${from}.withColumn("__seq", monotonically_increasing_id());`);
        for (const f of [...rowFields, ...winFields]) c.line(`b = b.withColumn(${jstr(f.name)}, ${toSpark(f.ast, ctx).c}); // ${f.expr.replace(/\s+/g, ' ')}`);
        const names = all.map((f) => f.name);
        if (m.validatePost.length) {
          const oks = m.validatePost.map((x) => truthy(toSpark(parseExpr(x), ctx)));
          c.line('// validate_post');
          oks.forEach((ok, i) => c.line(`Column ok${i} = ${ok};`));
          c.line(`Column ok = ${oks.map((_, i) => `ok${i}`).join('.and(') + ')'.repeat(oks.length - 1)};`);
          c.line('b = b.cache();').line('out.mapped += b.count();');
          c.line(`Dataset<Row> bad = b.filter(not(ok)).withColumn("motivi_scarto", concat_ws("; ", ${m.validatePost.map((x, i) => `when(not(ok${i}), lit(${jstr(`${x} non soddisfatta`)}))`).join(', ')})).select(${cols([...names, 'motivi_scarto'])});`);
          c.line('rej = rej == null ? bad : rej.unionByName(bad, true);');
          c.line('b = b.filter(ok);');
        } else c.line('out.mapped += b.count();');
        c.line(`b = b.select(${cols([...names, '__seq'])});`);
        c.line('d = d == null ? b : d.unionByName(b, true);');
        c.close();
      });

    for (const e of plan.expand) {
      const b = e.block;
      const p = `__p${seq.length - 1}`;
      c.line().line(`// ── expand ${b.how} [${b.columns.join(', ')}] → ${b.into}`);
      const source = b.how === 'unpivot' ? `posexplode(array(${cols(b.columns)}))` : `posexplode_outer(split(col(${jstr(b.columns[0]!)}), java.util.regex.Pattern.quote(${jstr(b.separator)})))`;
      c.line(`d = d.select(col("*"), ${source}.as(new String[] {${jstr(p)}, "__v"}));`);
      if (b.how === 'split') c.line('d = d.withColumn("__v", trim(col("__v"))).filter(col("__v").isNull().or(col("__v").notEqual(lit(""))));');
      if (b.skipNull) c.line('d = d.filter(col("__v").isNotNull());');
      const drop = [...new Set([...b.drop, b.into])];
      c.line(`d = d.drop(${drop.map(jstr).join(', ')}).withColumnRenamed("__v", ${jstr(b.into)});`);
      seq = [...seq, p];
    }

    for (const tl of plan.timeline) {
      const b = tl.block;
      c.line().line(`// ── linea temporale per [${b.groupBy.join(', ')}] da ${b.from} a ${b.to}: stessa query del generatore Spark SQL`);
      c.line(`d.createOrReplaceTempView(${jstr(`__tl_${t.name}`)});`);
      c.line(`d = d.sparkSession().sql(${jstr(timelineSql(q(`__tl_${t.name}`), tl.columns, b, seq, seq.length ? `named_struct(${seq.map((x) => `'${x}', -v.${x}`).join(', ')})` : undefined))});`);
    }

    for (const r of plan.reduce) {
      const b = r.block;
      const km = /^(min|max)\(\s*([\w$]+)\s*\)$/i.exec(b.keep.trim());
      const seqAsc = seq.map((s) => `col(${jstr(s)}).asc()`);
      const seqDesc = seq.map((s) => `col(${jstr(s)}).desc()`);
      let order: string[];
      if (km) {
        const f = jstr(km[2]!);
        const dir = km[1]!.toLowerCase() === 'min' ? 'asc_nulls_last' : 'desc_nulls_last';
        order = [`S.num(col(${f})).${dir}()`, `col(${f}).${dir}()`, ...seqAsc];
      } else order = b.keep.trim() === 'last' ? seqDesc : seqAsc;
      c.line().line(`// ── reduce per [${b.groupBy.join(', ')}], keep ${b.keep}`);
      for (const a of b.aggregate) {
        const call = parseExpr(a.expr) as Extract<Expr, { type: 'call' }>;
        const arg = call.args[0]!;
        const isRows = arg.type === 'ref' && arg.path[arg.path.length - 1] === '$rows';
        const ctx: SparkCtx = { src: (ns, f) => `col(${jstr(`${ns}__${f}`)})`, tgt: (f) => `col(${jstr(f)})`, window: () => '', warn: (w) => warnings.push(w) };
        c.line(`d = d.withColumn(${jstr(a.name)}, ${sparkAgg(call.name, isRows ? null : toSpark(arg, ctx), `S.w(${cols(b.groupBy)})`).c});`);
      }
      if (b.strict?.length) {
        c.line(`// maintain [${b.strict.join(', ')}]: valori diversi nel gruppo → tutte le righe del gruppo negli scarti`);
        c.line(`org.apache.spark.sql.expressions.WindowSpec wg = Window.partitionBy(${cols(b.groupBy)});`);
        const k = (f: string) => `coalesce(col(${jstr(f)}).cast("string"), lit("\\u0000"))`;
        b.strict.forEach((f, j) => c.line(`d = d.withColumn("__diverso${j}", max(${k(f)}).over(wg).notEqual(min(${k(f)}).over(wg)));`));
        const any = b.strict.map((_, j) => `col("__diverso${j}")`).join('.or(') + ')'.repeat(b.strict.length - 1);
        const why = `concat_ws("; ", ${b.strict.map((f, j) => `when(col("__diverso${j}"), lit(${jstr(`maintain ${f}: valori diversi nel gruppo`)}))`).join(', ')})`;
        c.line(`Dataset<Row> badr = d.filter(${any}).withColumn("motivi_scarto", ${why}).select(${cols([...r.before, 'motivi_scarto'])});`);
        c.line('rej = rej == null ? badr : rej.unionByName(badr, true);');
        c.line(`d = d.filter(not(${any})).drop(${b.strict.map((_, j) => jstr(`__diverso${j}`)).join(', ')});`);
      }
      c.line(`d = d.withColumn("__rn", row_number().over(Window.partitionBy(${cols(b.groupBy)}).orderBy(${order.join(', ')}))).filter(col("__rn").equalTo(1)).drop("__rn");`);
      c.line(`d = d.select(${cols([...r.after, ...seq])});`);
    }

    for (const a of plan.addRows) {
      const b = a.block;
      const ctx: SparkCtx = { src: (ns, f) => `col(${jstr(`${ns}__${f}`)})`, tgt: (f) => `col(${jstr(f)})`, window: () => '', warn: (w) => warnings.push(w) };
      c.line().line(`// ── add_rows da ${b.source}`);
      c.line(`d = d.unionByName(${v(b.source)}.select(${b.fields.map((f) => `${toSpark(parseExpr(f.expr), ctx).c}.as(${jstr(f.name)})`).join(', ')}), true);`);
    }

    for (const o of plan.order) {
      const b = o.block;
      c.line().line(`// ── ordinamento per [${b.by.map((x) => x.field + (x.desc ? ' desc' : '')).join(', ')}]${b.number ? `, progressivo ${b.number.field}` : ''}: stessa query del generatore Spark SQL`);
      c.line(`d.createOrReplaceTempView(${jstr(`__ord_${t.name}`)});`);
      c.line(`d = d.sparkSession().sql(${jstr(orderSql(q(`__ord_${t.name}`), o.columns, b, seq, seq))});`);
    }

    c.line().line(`d = d.select(${cols(plan.final)}).cache();`);
    c.line('out.data = d;');
    const rejCols = plan.afterMapping;
    c.line(`out.rejected = rej == null ? d.limit(0).select(${cols(plan.final.filter((x) => rejCols.includes(x)))}) : rej;`);
    c.line('out.rejectedCount = rej == null ? 0 : rej.count();');
    c.line('out.ownRejected = out.rejected;').line('out.ownRejectedCount = out.rejectedCount;');
    for (const u of t.upstream ?? []) {
      const um = spec.targets.find((x) => x.name === u)?.internal ? 'res.steps' : 'res.targets';
      c.line(`// scarti del passo a monte ${u}`);
      c.line(`out.rejected = out.rejected.unionByName(${um}.get(${jstr(u)}).ownRejected.withColumn("motivi_scarto", concat(lit(${jstr(`${u}: `)}), col("motivi_scarto"))), true);`);
      c.line(`out.rejectedCount += ${um}.get(${jstr(u)}).ownRejectedCount;`).line(`out.mapped += ${um}.get(${jstr(u)}).ownRejectedCount;`);
    }
    const hout = hl.outputs.get(t.name);
    if (hout) {
      c.line(`// uscita host (${hout.layout.name}, ${hout.layout.recordLength} byte, ${hout.host.encoding}): codificata sul driver con Host.java`);
      c.line(`out.hostOutput = S.writeHost(d, ${name}Layouts.${hout.constant}, ${name}Layouts.${hout.constant}_OPTS);`);
      c.line('out.encodeErrors = out.hostOutput.errors().size();');
    }

    const checks = spec.reconcile.filter((x) => x.target === t.name).flatMap((x) => x.checks);
    if (checks.length) {
      c.line().line('// ── quadrature');
      for (const chk of checks) {
        const ast = parseExpr(chk);
        const aggCtx: JavaCtx = {
          src: () => 'null',
          tgt: () => 'null',
          aggregate: (call) => `chk.term(${jstr(printExpr(call))}, ${datasetAgg(spec, call, v, warnings)})`,
        };
        c.open('{');
        c.line(`Check chk = new Check(${jstr(chk)});`);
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

    const p = t.policy ?? spec.policy;
    c.line().line('// ── policy');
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
  c.line('/** Uso: [--input <sorgente>=<percorso> …] --output <cartella>. Senza --input vale il percorso ufficiale (path nello YAML). Uscita 0 = accettato, 1 = rifiutato. */');
  c.open('public static void main(String[] args) {');
  c.line('Map<String, String> paths = new LinkedHashMap<>();').line('String output = null;');
  for (const f of files) if ((f as { path?: string }).path) c.line(`paths.put(${jstr(f.name)}, ${jstr((f as { path?: string }).path!)}); // percorso ufficiale`);
  c.open('for (int i = 0; i < args.length; i++) {');
  c.open('if (args[i].equals("--input") && i + 1 < args.length) {').line('String[] kv = args[++i].split("=", 2);').line('paths.put(kv[0], kv[1]);');
  c.mid('} else if (args[i].equals("--output") && i + 1 < args.length) {').line('output = args[++i];');
  c.close();
  c.close();
  c.line(`SparkSession spark = SparkSession.builder().appName(KEY).getOrCreate();`);
  c.line('Result res = transform(read(spark, paths));');
  c.open('for (TargetOutput t : res.targets.values()) {');
  c.open('if (output != null) {');
  c.line('t.data.write().mode("overwrite").option("header", "true").csv(output + "/" + t.name);');
  c.line('t.rejected.write().mode("overwrite").option("header", "true").csv(output + "/" + t.rejectedName);');
  c.line('if (t.hostOutput != null) S.saveBytes(output + "/" + t.name + ".dat", t.hostOutput.bytes());');
  c.close();
  c.line('System.out.println(t.name + ": " + (t.passed ? "accettato" : "rifiutato") + " " + t.reasons);');
  c.line('for (Check k : t.checks) System.out.println("  " + (k.passed ? "OK " : "KO ") + k.check + " " + k.terms + (k.error == null ? "" : " " + k.error));');
  c.close();
  c.line('System.out.println(KEY + " " + VERSION + ": " + res.status);');
  jobReportWrite(c, spec);
  c.line('spark.stop();');
  c.line('System.exit(res.status.equals("ACCEPTED") ? 0 : 1);');
  c.close();
  jobReport(c, spec, true);
  c.close();
  return c.toString();
}

/** Aggregato di quadratura su sorgente, target o scarti. */

/**
 * Report markdown del job (blocco report della regola): esito, target, quadrature; con debug le prime righe dei
 * dati e degli scarti di ogni target. Lo scrive il main nel percorso report.path/report.name.
 */
export function jobReport(c: Code, spec: Spec, withSteps: boolean): void {
  const r = spec.report;
  if (!r?.enabled) return;
  c.line();
  c.line('/** Report markdown dell\'esecuzione (blocco report della regola). */');
  c.open('public static String report(Result res) {');
  c.line('StringBuilder b = new StringBuilder();');
  c.line('b.append("# Report ").append(KEY).append(\' \').append(VERSION).append("\\n\\n- esito: **").append(res.status).append("**\\n- eseguito: ").append(java.time.OffsetDateTime.now()).append("\\n\\n## Target\\n\\n| target | righe | scarti | esito | motivi |\\n| --- | --- | --- | --- | --- |\\n");');
  c.line('for (TargetOutput t : res.targets.values()) b.append("| ").append(t.name).append(" | ").append(t.data.count()).append(" | ").append(t.rejectedCount).append(" | ").append(t.passed ? "ACCETTATO" : "RIFIUTATO").append(" | ").append(cell(String.join("; ", t.reasons))).append(" |\\n");');
  c.line('b.append("\\n## Quadrature\\n\\n| target | controllo | esito | valori |\\n| --- | --- | --- | --- |\\n");');
  c.line('for (TargetOutput t : res.targets.values()) for (Check k : t.checks) b.append("| ").append(t.name).append(" | ").append(cell(k.check)).append(" | ").append(k.passed ? "✔" : "✘").append(" | ").append(cell(k.terms + (k.error == null ? "" : " " + k.error))).append(" |\\n");');
  if (r.debug) {
    c.line(`b.append("\\n## Dati (prime ${r.rows} righe)\\n\\n> Contiene dati reali: trattare il report come i dati elaborati.\\n");`);
    c.open('for (TargetOutput t : res.targets.values()) {');
    c.line(`b.append("\\n### ").append(t.name).append("\\n\\n").append(table(t.data, ${r.rows}));`);
    c.line(`b.append("\\n### ").append(t.rejectedName).append("\\n\\n").append(table(t.rejected, ${r.rows}));`);
    c.close();
    if (withSteps) c.line(`for (TargetOutput t : res.steps.values()) b.append("\\n### passo ").append(t.name).append("\\n\\n").append(table(t.data, ${r.rows}));`);
  }
  c.line('return b.toString();');
  c.close().line();
  c.open('private static String cell(Object v) {');
  c.line('return v == null ? "" : String.valueOf(v).replace("|", "\\\\|").replace("\\n", " ");');
  c.close().line();
  if (r.debug) {
    c.open('private static String table(Dataset<Row> d, int n) {');
    c.line('String[] cols = d.columns();');
    c.line('StringBuilder b = new StringBuilder("|");');
    c.line('for (String col : cols) b.append(\' \').append(cell(col)).append(" |");');
    c.line('b.append("\\n|");');
    c.line('for (String col : cols) b.append(" --- |");');
    c.line('b.append(\'\\n\');');
    c.open('for (Row r : d.limit(n).collectAsList()) {');
    c.line('b.append(\'|\');');
    c.line('for (int i = 0; i < cols.length; i++) b.append(\' \').append(cell(r.isNullAt(i) ? null : r.get(i))).append(" |");');
    c.line('b.append(\'\\n\');');
    c.close();
    c.line('return b.toString();');
    c.close().line();
  }
}

/** Nel main: scrive il report nel percorso della regola (relativo alla cartella di lavoro, o assoluto/HDFS). */
export function jobReportWrite(c: Code, spec: Spec): void {
  const r = spec.report;
  if (!r?.enabled) return;
  const path = `${(r.path ?? '.').replace(/\/+$/, '')}/${r.name ?? `${spec.key}-report.md`}`;
  c.line(`S.writeBytes(spark, ${jstr(path)}, report(res).getBytes(java.nio.charset.StandardCharsets.UTF_8));`);
  c.line(`System.out.println("report: " + ${jstr(path)});`);
}

function datasetAgg(_spec: Spec, call: Extract<Expr, { type: 'call' }>, v: (s: string) => string, warnings: string[]): string {
  const arg = call.args[0]!;
  const isRows = arg.type === 'ref' && arg.path[arg.path.length - 1] === '$rows';
  let ds = 'd';
  const find = (e: Expr): void => {
    if (e.type === 'ref') {
      if (e.path[0] === 'src') ds = v(e.path[1]!);
      else if (e.path[0] === 'rej') ds = 'out.rejected';
    }
    if (e.type === 'call') e.args.forEach(find);
    if (e.type === 'bin') {
      find(e.left);
      find(e.right);
    }
    if (e.type === 'unary') find(e.arg);
  };
  find(arg);
  const ctx: SparkCtx = {
    src: (ns, f) => {
      return `col(${jstr(`${ns}__${f}`)})`;
    },
    tgt: (f) => `col(${jstr(f)})`,
    window: () => '',
    warn: (w) => warnings.push(w),
  };
  return `S.value(${ds}, ${sparkAgg(call.name, isRows ? null : toSpark(arg, ctx), null).c})`;
}

export function jobTest(
  spec: Spec,
  pkg: string,
  name: string,
  scenarios: Scenario[],
  hl: ReturnType<typeof hostLayouts>,
  cls = `${name}Job`,
  run = (inputs: string) => `${name}Job.transform(${inputs})`,
  readFixtures = `${name}Job.readFixtures(spark, paths, seps)`,
) {
  const files = spec.sources.filter((s) => s.kind === 'file');
  const c = new Code();
  c.line(`package ${pkg}.spark;`).line();
  c.line('import static org.junit.jupiter.api.Assertions.assertEquals;').line();
  c.line(`import ${pkg}.runtime.Csv;`).line(`import ${pkg}.runtime.F;`);
  c.line('import java.io.IOException;').line('import java.io.InputStream;').line('import java.io.UncheckedIOException;').line('import java.net.URISyntaxException;').line('import java.nio.charset.StandardCharsets;').line('import java.nio.file.Paths;');
  c.line('import java.util.ArrayList;').line('import java.util.Arrays;').line('import java.util.Comparator;').line('import java.util.HexFormat;').line('import java.util.LinkedHashMap;').line('import java.util.List;').line('import java.util.Map;');
  c.line('import org.apache.spark.sql.Dataset;').line('import org.apache.spark.sql.Row;').line('import org.apache.spark.sql.SparkSession;');
  c.line('import org.junit.jupiter.api.AfterAll;').line('import org.junit.jupiter.api.BeforeAll;').line('import org.junit.jupiter.api.Test;').line();
  c.line('/** Test di regressione: un test per ogni scenario verificato nel laboratorio (confronto senza ordine). */');
  c.open(`class ${cls}Test {`);
  c.line('private static SparkSession spark;').line();
  c.line('@BeforeAll');
  c.open('static void start() {');
  c.line('spark = SparkSession.builder().master("local[2]").appName("test").config("spark.ui.enabled", "false").config("spark.sql.shuffle.partitions", "2").getOrCreate();');
  c.close().line();
  c.line('@AfterAll');
  c.open('static void stop() {').line('spark.stop();').close().line();
  c.open('private static String path(String resource) {');
  c.open('try {').line('return Paths.get(JobTestSupport.class.getResource("/fixtures/" + resource).toURI()).toString();');
  c.mid('} catch (URISyntaxException e) {').line('throw new IllegalStateException(e);');
  c.close();
  c.close();
  scenarios.forEach((sc, i) => {
    const slug = scenarioSlug(sc.name, i);
    c.line();
    c.line(`/** Scenario «${sc.name.replace(/\*\//g, '')}». */`);
    c.line('@Test');
    c.open(`void ${slug}() {`);
    c.line('Map<String, String> paths = new LinkedHashMap<>();').line('Map<String, String> seps = new LinkedHashMap<>();');
    for (const s of files) {
      const v = sc.inputs[s.name];
      const binary = !!v && typeof v === 'object' && v.format === 'binary';
      c.line(`paths.put(${jstr(s.name)}, path(${jstr(`${slug}/inputs/${s.name}.${binary ? 'dat' : 'csv'}`)}));`);
      if (!binary) c.line(`seps.put(${jstr(s.name)}, ${jstr(fixtureSeparator(spec, s.name, typeof v === 'string' ? v : (v?.content ?? '')))});`);
    }
    c.line(`${cls}.Result r = ${run(readFixtures)};`);
    c.line(`assertEquals(JobTestSupport.read(${jstr(`${slug}/expected/status.txt`)}).trim(), r.status);`);
    for (const t of sc.expected.targets) {
      const tv = `t${pascal(t.name)}`;
      c.line(`${cls}.TargetOutput ${tv} = r.targets.get(${jstr(t.name)});`);
      c.line(`JobTestSupport.assertSameRows(${jstr(`${slug}/expected/${t.name}.csv`)}, ${tv}.data);`);
      c.line(`assertEquals(${t.rejected.length}L, ${tv}.rejectedCount, "righe scartate");`);
      t.reconcile.forEach((k, j) => c.line(`assertEquals(${k.passed}, ${tv}.checks.get(${j}).passed, ${jstr(k.check)} + " " + ${tv}.checks.get(${j}).terms);`));
      const hout = hl.outputs.get(t.name);
      if (hout && t.output.base64 !== undefined)
        c.line(`JobTestSupport.assertSameRecords(${jstr(`${slug}/expected/${t.name}.out.dat`)}, ${tv}.hostOutput.bytes(), ${hout.layout.recordLength}, ${jstr(hout.host.record)});`);
    }
    c.close();
  });
  c.line();

  c.line('/** Lettura delle risorse e confronto dei dataset con i CSV attesi. */');
  c.open('static final class JobTestSupport {');
  c.open('static String read(String resource) {');
  c.open(`try (InputStream in = JobTestSupport.class.getResourceAsStream("/fixtures/" + resource)) {`).line('return new String(in.readAllBytes(), StandardCharsets.UTF_8);');
  c.mid('} catch (IOException e) {').line('throw new UncheckedIOException(e);');
  c.close();
  c.close().line();
  c.open('static byte[] bytes(String resource) {');
  c.open(`try (InputStream in = JobTestSupport.class.getResourceAsStream("/fixtures/" + resource)) {`).line('return in.readAllBytes();');
  c.mid('} catch (IOException e) {').line('throw new UncheckedIOException(e);');
  c.close();
  c.close().line();
  c.line('/** Numeri in forma canonica (-200, -200.0 e "-200" coincidono), vuoto = null. */');
  c.open('static String norm(Object v) {');
  c.line('if (v == null) return null;').line('String s = F.toStr(v);').line('if (s.isEmpty()) return null;').line('Double n = F.toNum(s);').line('return n != null ? F.fmtNum(n) : s;');
  c.close().line();
  c.open('static void assertSameRows(String expectedPath, Dataset<Row> actual) {');
  c.line("Csv.Table table = Csv.parse(read(expectedPath), ',');");
  c.line('List<String> columns = table.columns();');
  c.line('assertEquals(columns, Arrays.asList(actual.columns()), expectedPath + ": colonne");');
  c.line('List<String> expected = new ArrayList<>();');
  c.open('for (Map<String, Object> line : table.rows()) {');
  c.line('List<String> cells = new ArrayList<>();').line('for (String col : columns) cells.add(String.valueOf(norm(line.get(col))));').line('expected.add(String.join("|", cells));');
  c.close();
  c.line('List<String> got = new ArrayList<>();');
  c.open('for (Row row : actual.collectAsList()) {');
  c.line('List<String> cells = new ArrayList<>();').line('for (String col : columns) cells.add(String.valueOf(norm(row.getAs(col))));').line('got.add(String.join("|", cells));');
  c.close();
  c.line('expected.sort(Comparator.naturalOrder());').line('got.sort(Comparator.naturalOrder());');
  c.line('assertEquals(expected, got, expectedPath + ": righe");');
  c.close().line();
  c.line('/** Stessi record host del laboratorio, in qualunque ordine (Spark non garantisce l\'ordine delle righe). */');
  c.open('static void assertSameRecords(String expectedPath, byte[] actual, int recordLength, String record) {');
  c.line('assertEquals(records(bytes(expectedPath), recordLength, record), records(actual, recordLength, record), expectedPath + ": record host");');
  c.close().line();
  c.open('static List<String> records(byte[] data, int recordLength, String record) {');
  c.line('List<String> out = new ArrayList<>();');
  c.line('int p = 0;');
  c.open('while (p < data.length) {');
  c.line('int len = "variable".equals(record) ? ((data[p] & 0xFF) << 8 | (data[p + 1] & 0xFF)) : recordLength;');
  c.open('if ("lines".equals(record)) {');
  c.line('int e = p;');
  c.line('while (e < data.length && data[e] != 0x0A && data[e] != 0x15) e++;');
  c.line('len = e - p + 1;');
  c.close();
  c.line('out.add(HexFormat.of().formatHex(data, p, Math.min(data.length, p + len)));');
  c.line('p += len;');
  c.close();
  c.line('out.sort(Comparator.naturalOrder());');
  c.line('return out;');
  c.close();
  c.close();
  c.close();
  return c.toString();
}

function readme(spec: Spec, name: string, artifactId: string, pkg: string, withTests: boolean) {
  const hasHostOut = spec.targets.some((t) => t.output.format === 'host');
  const files = spec.sources.filter((s) => s.kind === 'file');
  return `# ${artifactId}

Job Apache Spark (Java) generato da **Mapping Lab** per la regola \`${spec.key}\` ${spec.version}.

## Build e test

\`\`\`bash
mvn test       # ${withTests ? 'Spark in locale sui dati verificati nel laboratorio' : 'nessun test generato'}
mvn package    # target/${artifactId}-*.jar (Spark escluso: è "provided")
\`\`\`

## Esecuzione

\`\`\`bash
spark-submit --class ${pkg}.spark.${name}Job target/${artifactId}-*.jar \\
${files.map((s) => `  --input ${s.name}=<percorso ${s.kind === 'file' ? s.type : ''}> \\`).join('\n')}
  --output <cartella>
\`\`\`

Per ogni target scrive i dati e gli scarti in CSV, stampa l'esito delle quadrature e della policy
ed esce con 0 (accettato) o 1 (rifiutato).

${hasHostOut ? 'I target con `output: format: host` vengono scritti anche come `<target>.dat` (EBCDIC, stessi byte del laboratorio).\n\n' : ''}## Corrispondenza con il laboratorio

- Le colonne degli input diventano \`<input>__<colonna>\` (es. \`clienti__id\`): \`src.clienti.id\` è \`col("clienti__id")\`.
- I valori restano testo; \`S.num\` li tratta come numeri quando lo sembrano, come nel laboratorio, senza errori in modalità ANSI.
- Le window usano \`Window.partitionBy(...)\` sull'intero gruppo; \`count_distinct\` in window è \`size(collect_set(...))\`.
- La reduce tiene la riga con \`row_number()\` ordinato secondo \`keep\`.
- Differenze note: le chiavi di join si confrontano come testo; \`min\`/\`max\` restituiscono i numeri in forma decimale;
  \`first\`/\`last\` dipendono dall'ordine di lettura, che dopo join e shuffle non è garantito.
`;
}
