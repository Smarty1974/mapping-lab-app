import { CODE_PAGES, type Field, type Layout } from '@mapping-lab/cobol';
import { layoutOf, type HostFormat, type Spec } from '@mapping-lab/spec-model';
import { jstr } from './java';

export interface HostLayoutRef {
  /** Costante Java, es. IN_SPECIALE / OUT_CLIENTI_PRODOTTO. */
  constant: string;
  copybook: string;
  layout: Layout;
  host: HostFormat;
}

const constName = (prefix: string, name: string) => `${prefix}_${name.replace(/[^A-Za-z0-9]+/g, '_').toUpperCase()}`;

/** Tracciati host della regola (input host e uscite host), calcolati dai copybook. Errore se un copybook manca. */
export function hostLayouts(spec: Spec, copybooks: Record<string, string> = {}): { inputs: Map<string, HostLayoutRef>; outputs: Map<string, HostLayoutRef> } {
  const resolve = (ref: string, where: string): Layout => {
    const r = layoutOf(ref, copybooks);
    if (r.missing) throw new Error(`${where}: copybook "${r.name}" non disponibile. Caricalo nella libreria dei copybook prima di generare il codice.`);
    if (r.error || !r.layout) throw new Error(`${where}: copybook ${r.name} non valido: ${r.error}`);
    return r.layout;
  };
  const inputs = new Map<string, HostLayoutRef>();
  const outputs = new Map<string, HostLayoutRef>();
  for (const s of spec.sources)
    if (s.kind === 'file' && s.type === 'host' && s.copybook)
      inputs.set(s.name, { constant: constName('IN', s.name), copybook: s.copybook, layout: resolve(s.copybook, `sorgente ${s.name}`), host: s.host! });
  for (const t of spec.targets)
    if (t.output.format === 'host' && t.output.copybook)
      outputs.set(t.name, { constant: constName('OUT', t.name), copybook: t.output.copybook, layout: resolve(t.output.copybook, `uscita ${t.name}`), host: t.output.host! });
  return { inputs, outputs };
}

/** UTF-8 (file di testo): i caratteri dei campi si leggono come Windows-1252. */
const tableOf = (encoding: string) => (encoding === 'utf-8' ? 'cp1252' : encoding);

const USAGE: Record<Field['usage'], string> = { display: 'DISPLAY', binary: 'BINARY', packed: 'PACKED', float4: 'FLOAT4', float8: 'FLOAT8' };

/** Classe Java con i tracciati e le opzioni (code page incluse come tabelle di caratteri). */
export function layoutsJava(pkg: string, className: string, refs: HostLayoutRef[]): string {
  const pages = [...new Set(refs.map((r) => tableOf(r.host.encoding)))];
  const lines: string[] = [];
  lines.push(`package ${pkg};`, '');
  lines.push(`import ${pkg.replace(/\.(rule|spark)$/, '')}.runtime.Host;`);
  lines.push(`import ${pkg.replace(/\.(rule|spark)$/, '')}.runtime.Host.Field;`);
  lines.push(`import ${pkg.replace(/\.(rule|spark)$/, '')}.runtime.Host.Usage;`);
  lines.push(`import ${pkg.replace(/\.(rule|spark)$/, '')}.runtime.Pic;`);
  lines.push('import java.util.List;', '');
  lines.push('/** Tracciati host calcolati dai copybook al momento della generazione (posizioni e lunghezze in byte). */');
  lines.push(`public final class ${className} {`);
  lines.push(`    private ${className}() {`, '    }', '');
  for (const r of refs) {
    const short = r.copybook.includes('\n') ? 'copybook nel YAML' : r.copybook;
    lines.push(`    /** ${short}: record ${r.layout.name}, ${r.layout.recordLength} byte. */`);
    lines.push(`    public static final Host.Layout ${r.constant} = new Host.Layout(${jstr(r.layout.name)}, ${r.layout.recordLength}, List.of(`);
    r.layout.fields.forEach((f, i) => {
      const pic = f.pic ? `Pic.parse(${jstr(f.pic.text)})` : 'null';
      lines.push(
        `            new Field(${jstr(f.column)}, ${jstr(f.name)}, ${f.offset}, ${f.size}, Usage.${USAGE[f.usage]}, ${pic}, ${f.signSeparate}, ${f.signLeading}, ${f.filler}, ${f.redefines})${i < r.layout.fields.length - 1 ? ',' : ''}`,
      );
    });
    lines.push('    ));');
    lines.push(
      `    public static final Host.Options ${r.constant}_OPTS = new Host.Options(${jstr(r.host.encoding)}, ${tableOf(r.host.encoding).toUpperCase()}, ${jstr(r.host.record)}, ${r.host.float === 'ieee'}, ${r.host.rounding === 'round'}${r.host.displayAsText ? ', true' : ''});`,
      '',
    );
  }
  for (const p of pages) {
    const table = CODE_PAGES[p]!;
    const codes = Array.from(table, (ch) => `0x${ch.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()}`);
    lines.push(`    /** Code page ${p}: carattere Unicode per ogni byte. */`);
    lines.push(`    private static final char[] ${p.toUpperCase()} = {`);
    for (let i = 0; i < 256; i += 16) lines.push(`        ${codes.slice(i, i + 16).join(', ')}${i < 240 ? ',' : ''}`);
    lines.push('    };', '');
  }
  lines.push('}', '');
  // Le costanti delle code page devono precedere i tracciati che le usano.
  return reorderStatics(lines.join('\n'));
}

/** Sposta le tabelle delle code page in cima alla classe (inizializzazione statica in ordine). */
function reorderStatics(src: string): string {
  const re = /    \/\*\* Code page [\s\S]*?\n    };\n\n/g;
  const tables = src.match(re) ?? [];
  const body = src.replace(re, '');
  const anchor = body.indexOf('    }\n\n') + '    }\n\n'.length;
  return body.slice(0, anchor) + tables.join('') + body.slice(anchor);
}
