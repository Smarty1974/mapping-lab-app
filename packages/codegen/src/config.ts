import { isEbcdic, type Layout } from '@mapping-lab/cobol';
import { layoutOf, type FileSource, type Spec } from '@mapping-lab/spec-model';
import { javaCharset, outputVar, pathVar } from './sparksql/read';

/** Valore YAML su una riga: tra doppi apici se serve. */
const y = (v: string | number | boolean | undefined | null): string => {
  if (v === undefined || v === null || v === '') return '""';
  if (typeof v !== 'string') return String(v);
  return /^[A-Za-z0-9_./@~+-][A-Za-z0-9_./@~:+= -]*$/.test(v) && !/: |:$|^(true|false|null|yes|no|on|off|~)$/i.test(v) && v.trim() === v ? v : JSON.stringify(v);
};

/** Nome del file con cui un copybook finisce nell'esportazione (quelli scritti nel YAML: <sorgente o target>.cpy). */
export function copybookFileName(ref: string, owner: string): string {
  if (ref.includes('\n')) return `${owner}.cpy`;
  return /\.(cpy|cbl|cob|copy|txt)$/i.test(ref) ? ref : `${ref}.cpy`;
}

function layoutLines(ref: string | undefined, owner: string, copybooks: Record<string, string>, indent: string): string[] {
  if (!ref) return [];
  const r = layoutOf(ref, copybooks);
  const l: Layout | undefined = r.layout;
  const out = [`${indent}copybook: ${y(copybookFileName(ref, owner))}${ref.includes('\n') ? '            # scritto nello YAML della regola' : ''}`];
  if (l) out.push(`${indent}record_name: ${y(l.name)}`, `${indent}record_length: ${l.recordLength}`);
  else out.push(`${indent}# copybook ${r.missing ? 'non presente nella libreria' : `non valido: ${r.error}`}`);
  return out;
}

/**
 * Configurazione degli input e delle uscite per l'elaborazione ufficiale, in YAML: formato, tracciato (copybook),
 * encoding, percorso. È un riepilogo della regola, utile a chi installa e schedula il job: si rigenera dalla regola.
 */
export function runConfigYaml(spec: Spec, copybooks: Record<string, string> = {}): string {
  const files = spec.sources.filter((s): s is FileSource => s.kind === 'file');
  const L: string[] = [];
  L.push(`# Configurazione degli input e delle uscite della regola ${spec.key} ${spec.version}, generata da Mapping Lab.`);
  L.push('# Riepilogo per l\'elaborazione ufficiale: non modificare a mano, cambia la regola (path nelle sorgenti e negli output).');
  L.push(`rule: ${y(spec.key)}`, `version: ${y(spec.version)}`, '');
  L.push('inputs:');
  for (const s of files) {
    L.push(`  - name: ${y(s.name)}`);
    L.push(`    format: ${s.type}`);
    if (s.type === 'host') {
      L.push(...layoutLines(s.copybook, s.name, copybooks, '    '));
      const enc = s.host?.encoding ?? 'cp037';
      L.push(`    record: ${s.host?.record ?? 'fixed'}`, `    encoding: ${y(enc)}`, `    java_charset: ${y(javaCharset(enc))}`, `    ebcdic: ${isEbcdic(enc)}`);
      if (s.host?.record !== 'lines') L.push(`    float: ${s.host?.float ?? 'ibm'}`);
    } else if (s.type === 'csv') {
      L.push(`    separator: ${y(s.separator === '\t' ? '\\t' : s.separator)}`, '    header: true', `    encoding: ${y(s.encoding ?? 'utf-8')}`);
    } else if (s.type === 'json') L.push(`    encoding: ${y(s.encoding ?? 'utf-8')}`);
    L.push(`    path: ${y(s.path ?? '')}${s.path ? '' : '                  # da indicare'}`);
    L.push(`    spark_variable: ${y(pathVar(s.name))}`);
  }
  L.push('', 'outputs:');
  for (const t of spec.targets.filter((x) => !x.internal)) {
    const o = t.output;
    L.push(`  - name: ${y(t.name)}`);
    L.push(`    format: ${o.format}`);
    if (o.format === 'host') {
      L.push(...layoutLines(o.copybook, t.name, copybooks, '    '));
      const enc = o.host?.encoding ?? 'cp037';
      L.push(`    record: ${o.host?.record ?? 'fixed'}`, `    encoding: ${y(enc)}`, `    java_charset: ${y(javaCharset(enc))}`, `    ebcdic: ${isEbcdic(enc)}`);
    } else if (o.format === 'csv') L.push(`    separator: ${y(o.separator)}`, '    header: true', '    encoding: utf-8');
    L.push(`    path: ${y(o.path ?? '')}${o.path ? '' : '                  # da indicare'}`);
    L.push(`    rejected: ${y(t.rejected)}`);
    L.push(`    rejected_path: ${y(o.rejectedPath ?? '')}${o.rejectedPath ? '' : `            # vuoto = accanto al file, ${t.rejected}.${o.format === 'json' ? 'json' : 'csv'}`}`);
    L.push(`    spark_variable: ${y(outputVar(t.name))}`);
  }
  const used = new Map<string, string>();
  const use = (f: string, who: string) => used.set(f, used.has(f) ? `${used.get(f)}, ${who}` : who);
  for (const s of files) if (s.type === 'host' && s.copybook) use(copybookFileName(s.copybook, s.name), 'input ' + s.name);
  for (const t of spec.targets) if (!t.internal && t.output.format === 'host' && t.output.copybook) use(copybookFileName(t.output.copybook, t.name), 'uscita ' + t.name);
  L.push('', 'copybooks:');
  if (!used.size) L.push('  []');
  for (const [f, who] of used) L.push(`  - file: ${y(`copybooks/${f}`)}`, `    used_by: ${y(who)}`);
  return L.join('\n') + '\n';
}
