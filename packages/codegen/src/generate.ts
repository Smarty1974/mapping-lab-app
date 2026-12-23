import { parseSpec } from '@mapping-lab/spec-model';
import type { CodegenOptions, CodegenResult } from './model';
import { generateQuarkus } from './quarkus/generate';
import { generateSpark } from './spark/generate';
import { generateSparkSql } from './sparksql/generate';

export type CodegenTarget = 'quarkus' | 'spark' | 'spark-sql';

/** Genera il progetto dal testo YAML. Rifiuta una regola con errori: va prima corretta e verificata. */
export function generate(target: CodegenTarget, specText: string, opts: Omit<CodegenOptions, 'specText'> = {}): CodegenResult {
  const { spec, diagnostics } = parseSpec(specText);
  const errors = diagnostics.filter((d) => d.severity === 'error');
  if (!spec || errors.length) throw new Error(`La regola contiene ${errors.length} errori: correggila prima di generare il codice.`);
  const result = target === 'spark' ? generateSpark(spec, { ...opts, specText }) : target === 'spark-sql' ? generateSparkSql(spec, { ...opts, specText }) : generateQuarkus(spec, { ...opts, specText });
  if (opts.fixtures && opts.fixtures.expected.status === 'ERROR')
    result.warnings.unshift('L’ultima esecuzione nel laboratorio è terminata con ERROR: i test generati si aspettano quell’esito.');
  return result;
}
