import { inputColumns, parseSpec } from '@mapping-lab/spec-model';
import { scenariosOf } from './model';
import type { CodegenOptions, CodegenResult } from './model';
import { generateQuarkus } from './quarkus/generate';
import { generateSpark } from './spark/generate';
import { generateSparkSql } from './sparksql/generate';

export type CodegenTarget = 'quarkus' | 'spark' | 'spark-sql';

/** Genera il progetto dal testo YAML. Rifiuta una regola con errori: va prima corretta e verificata. */
export function generate(target: CodegenTarget, specText: string, opts: Omit<CodegenOptions, 'specText'> = {}): CodegenResult {
  // formato pipeline: copybook e colonne dei dati di prova servono a copiare tutte le colonne di un passo
  let parsed = parseSpec(specText, { copybooks: opts.copybooks });
  if (parsed.spec?.format === 'pipeline') {
    const sc = scenariosOf({ ...opts, specText })[0];
    const columns = sc ? inputColumns(parsed.spec, sc.inputs) : {};
    if (Object.keys(columns).length) parsed = parseSpec(specText, { copybooks: opts.copybooks, columns });
  }
  const { spec, diagnostics } = parsed;
  const errors = diagnostics.filter((d) => d.severity === 'error');
  if (!spec || errors.length) throw new Error(`La regola contiene ${errors.length} errori: correggila prima di generare il codice.`);
  const result = target === 'spark' ? generateSpark(spec, { ...opts, specText }) : target === 'spark-sql' ? generateSparkSql(spec, { ...opts, specText }) : generateQuarkus(spec, { ...opts, specText });
  if (spec.sparkSql.length)
    result.warnings.unshift(
      target === 'spark-sql'
        ? `Lo script contiene ${spec.sparkSql.length} modifiche manuali (spark_sql): i test generati confrontano con i risultati del laboratorio, che esegue lo YAML; se le modifiche cambiano i risultati, aggiorna i test.`
        : `Le ${spec.sparkSql.length} modifiche manuali allo Spark SQL (spark_sql) valgono solo per il progetto Spark SQL: questo progetto segue lo YAML.`,
    );
  if (opts.fixtures && opts.fixtures.expected.status === 'ERROR')
    result.warnings.unshift('L’ultima esecuzione nel laboratorio è terminata con ERROR: i test generati si aspettano quell’esito.');
  return result;
}
