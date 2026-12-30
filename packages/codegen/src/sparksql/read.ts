import { isEbcdic, normalizeEncoding, type Field, type Layout } from '@mapping-lab/cobol';
import type { FileSource, HostFormat, Spec } from '@mapping-lab/spec-model';
import { q, sq } from './expr';

/**
 * Lettura degli input in Spark SQL dal percorso ufficiale: i file csv/json/parquet con il loro data source, i dataset
 * host decodificati campo per campo secondo il copybook (stesse regole del laboratorio).
 *
 * Viste create per ogni sorgente <s>:
 *   file_<s>  il file così com'è (csv, json, parquet)
 *   raw_<s>   il file host letto come righe di testo o come byte (binaryFile)
 *   rec_<s>   un record per riga, colonna rec BINARY lunga quanto il tracciato
 *   in_<s>    le colonne <s>__<campo> (STRING), lette dalla trasformazione
 * Il percorso è la variabile ${mappinglab.input.<s>}, impostata con SET in testa allo script (o dal job).
 */
export interface ReadPlan {
  source: string;
  type: FileSource['type'];
  /** Solo host: come si dividono i record. */
  records?: HostFormat['record'];
  recordLength?: number;
  /** Percorso ufficiale (path nello YAML), se indicato. */
  path?: string;
  /** Istruzioni nell'ordine, ognuna col suo commento. */
  statements: { comment: string; sql: string }[];
  /** Colonne di in_<s> già con il prefisso (altrimenti le aggiunge il job). */
  prefixed: boolean;
}

export const pathVar = (s: string) => `mappinglab.input.${s}`;
export const outputVar = (t: string) => `mappinglab.output.${t}`;

/** Code page del laboratorio → charset Java (stesse tabelle, verificate byte per byte). */
export function javaCharset(encoding: string): string {
  const e = normalizeEncoding(encoding) ?? encoding;
  const m: Record<string, string> = {
    cp037: 'IBM037',
    cp1140: 'IBM01140',
    cp280: 'IBM280',
    cp1144: 'IBM01144',
    cp500: 'IBM500',
    cp273: 'IBM273',
    latin1: 'ISO-8859-1',
    cp1252: 'windows-1252',
    'utf-8': 'UTF-8',
  };
  return m[e] ?? e;
}

/** Charset con cui leggere i caratteri dei campi (UTF-8: i campi si contano a caratteri, come Windows-1252). */
const fieldCharset = (encoding: string) => (normalizeEncoding(encoding) === 'utf-8' ? 'windows-1252' : javaCharset(encoding));

/** Piani di lettura di tutte le sorgenti file. */
export function readPlans(spec: Spec, layouts: Map<string, { layout: Layout; host: HostFormat; copybook: string }>, known: Map<string, string[]>): ReadPlan[] {
  const out: ReadPlan[] = [];
  for (const s of spec.sources) {
    if (s.kind !== 'file') continue;
    const v = '${' + pathVar(s.name) + '}';
    const plan: ReadPlan = { source: s.name, type: s.type, statements: [], prefixed: true, ...(s.path ? { path: s.path } : {}) };
    const lay = layouts.get(s.name);
    if (s.type === 'host' && lay) {
      const { layout, host } = lay;
      const L = layout.recordLength;
      plan.records = host.record;
      plan.recordLength = L;
      const ebcdic = isEbcdic(host.encoding);
      const short = lay.copybook.includes('\n') ? 'copybook nel YAML' : lay.copybook;
      if (host.record === 'lines' && !ebcdic) {
        const fileCs = javaCharset(host.encoding);
        plan.statements.push({
          comment: `file di testo (${host.encoding}), un record per riga: letto come righe intere (separatore \\u0001, nessuna virgoletta)`,
          sql: `CREATE OR REPLACE TEMPORARY VIEW ${q(`raw_${s.name}`)} (value STRING)\nUSING csv\nOPTIONS (path '${v}', encoding ${sq(fileCs)}, header 'false', sep '\\u0001', quote '', escape '', comment '', mode 'PERMISSIVE')`,
        });
        plan.statements.push({
          comment: `record di ${L} caratteri: righe corte completate a spazi, lunghe tagliate`,
          sql: `CREATE OR REPLACE TEMPORARY VIEW ${q(`rec_${s.name}`)} AS\nSELECT encode(rpad(${normalizeEncoding(host.encoding) === 'utf-8' ? `regexp_replace(value, '^\\uFEFF', '')` : 'value'}, ${L}, ' '), ${sq(fieldCharset(host.encoding))}) AS rec\nFROM ${q(`raw_${s.name}`)}\nWHERE value IS NOT NULL`,
        });
      } else if (host.record === 'lines') {
        plan.statements.push({ comment: 'dataset EBCDIC a righe (a capo NL x\'15\' o x\'25\'): letto a byte', sql: `CREATE OR REPLACE TEMPORARY VIEW ${q(`raw_${s.name}`)}\nUSING binaryFile\nOPTIONS (path '${v}')` });
        plan.statements.push({
          comment: `una riga per record (i byte passano per ISO-8859-1, che li conserva tutti); righe completate con spazi EBCDIC x'40'`,
          sql: `CREATE OR REPLACE TEMPORARY VIEW ${q(`rec_${s.name}`)} AS\nSELECT encode(rpad(line, ${L}, '@'), 'ISO-8859-1') AS rec\nFROM ${q(`raw_${s.name}`)} f\nLATERAL VIEW POSEXPLODE(split(decode(content, 'ISO-8859-1'), '[\\u0015%]')) l AS n, line\nWHERE NOT (line = '' AND n = size(split(decode(content, 'ISO-8859-1'), '[\\u0015%]')) - 1)`,
        });
      } else if (host.record === 'fixed') {
        plan.statements.push({ comment: `dataset a record fissi di ${L} byte (il job usa binaryRecords: lettura distribuita, file di qualsiasi dimensione)`, sql: `CREATE OR REPLACE TEMPORARY VIEW ${q(`raw_${s.name}`)}\nUSING binaryFile\nOPTIONS (path '${v}')` });
        plan.statements.push({
          comment: `un record ogni ${L} byte (eseguito da spark-sql; binaryFile legge ogni file intero, fino a 2 GB)`,
          sql: `CREATE OR REPLACE TEMPORARY VIEW ${q(`rec_${s.name}`)} AS\nSELECT substr(content, i * ${L} + 1, ${L}) AS rec\nFROM (SELECT content FROM ${q(`raw_${s.name}`)} WHERE length(content) >= ${L}) f\nLATERAL VIEW explode(sequence(0, CAST(floor(length(content) / ${L}) AS INT) - 1)) r AS i`,
        });
      } else {
        plan.statements.push({
          comment: `record variabili (RDW): la vista ${`rec_${s.name}`} (colonna rec BINARY) la registra il job, che divide i record secondo il Record Descriptor Word`,
          sql: '',
        });
      }
      plan.statements.push({
        comment: `campi del copybook ${short} (record ${layout.name}, ${L} byte, ${host.encoding}${host.record === 'lines' ? '' : `, COMP-1/2 ${host.float === 'ieee' ? 'IEEE' : 'IBM'}`})`,
        sql: decodeView(s.name, layout, host),
      });
      out.push({ ...plan, statements: plan.statements.filter((x) => x.sql) });
      continue;
    }
    const cols = known.get(s.name);
    const enc = javaCharset(s.encoding ?? 'utf-8');
    const opts =
      s.type === 'csv'
        ? `path '${v}', header 'true', sep ${sq(s.separator)}, encoding ${sq(enc)}, inferSchema 'false'`
        : s.type === 'json'
          ? `path '${v}', multiLine 'true', encoding ${sq(enc)}, primitivesAsString 'true'`
          : `path '${v}'`;
    const using = s.type === 'host' ? 'csv' : s.type;
    plan.statements.push({ comment: `file ${s.type}${s.type === 'csv' ? ` (separatore ${JSON.stringify(s.separator)}, ${enc})` : ''}`, sql: `CREATE OR REPLACE TEMPORARY VIEW ${q(`file_${s.name}`)}\nUSING ${using}\nOPTIONS (${opts})` });
    if (cols?.length) {
      plan.statements.push({
        comment: `colonne di ${s.name} con il prefisso ${s.name}__ (tutte STRING)`,
        sql: `CREATE OR REPLACE TEMPORARY VIEW ${q(`in_${s.name}`)} AS\nSELECT ${cols.map((c) => `CAST(${q(c)} AS STRING) AS ${q(`${s.name}__${c}`)}`).join(',\n       ')}\nFROM ${q(`file_${s.name}`)}`,
      });
    } else {
      plan.prefixed = false;
      plan.statements.push({ comment: `colonne di ${s.name} non note (nessun dato di prova): il job aggiunge il prefisso ${s.name}__`, sql: `CREATE OR REPLACE TEMPORARY VIEW ${q(`in_${s.name}`)} AS\nSELECT * FROM ${q(`file_${s.name}`)}` });
    }
    out.push(plan);
  }
  return out;
}

/** Numero dal segno (espressione booleana) e dalle cifre (testo, con gli zeri davanti), come formatDecimal. */
function formatNum(neg: string, digits: string, nDigits: number, scale: number): string {
  const sign = neg === 'false' ? '' : `CASE WHEN ${neg} AND ${digits} RLIKE '[1-9]' THEN '-' ELSE '' END, `;
  if (scale === 0) {
    const d = `TRIM(LEADING '0' FROM ${digits})`;
    return `concat(${sign}CASE WHEN ${d} = '' THEN '0' ELSE ${d} END)`;
  }
  const len = Math.max(nDigits, scale + 1);
  const dd = nDigits < len ? `lpad(${digits}, ${len}, '0')` : digits;
  const int = `TRIM(LEADING '0' FROM substr(${dd}, 1, ${len - scale}))`;
  return `concat(${sign}CASE WHEN ${int} = '' THEN '0' ELSE ${int} END, '.', substr(${dd}, ${len - scale + 1}, ${scale}))`;
}

/** display_pic_always_string: le cifre come sono, con il punto dei decimali e il meno se negativo. */
function zonedText(neg: string, digits: string, nDigits: number, scale: number): string {
  const sign = neg === 'false' ? '' : `CASE WHEN ${neg} AND ${digits} RLIKE '[1-9]' THEN '-' ELSE '' END, `;
  if (scale <= 0) return `concat(${sign}${digits})`;
  if (nDigits > scale) return `concat(${sign}substr(${digits}, 1, ${nDigits - scale}), '.', substr(${digits}, ${nDigits - scale + 1}, ${scale}))`;
  return `concat(${sign}'0.', ${nDigits < scale ? `lpad(${digits}, ${scale}, '0')` : digits})`;
}

/** Espressione SQL di un campo: `h` è hex dei suoi byte, `t` il testo decodificato. */
function fieldExpr(f: Field, host: HostFormat): { expr: string; needsHex: boolean; needsText: boolean } {
  const n = f.size;
  const h = q(`__h_${f.column}`);
  const t = q(`__t_${f.column}`);
  const pic = f.pic;
  const ebcdic = isEbcdic(host.encoding);
  if (f.usage === 'float4' || f.usage === 'float8') {
    let v: string;
    if (host.float === 'ieee') {
      if (n === 4) {
        const x = `CAST(conv(${h}, 16, 10) AS BIGINT)`;
        const e = `(floor(${x} / 8388608) % 256)`;
        const m = `(${x} % 8388608)`;
        v = `CASE WHEN ${x} >= 2147483648 THEN -1 ELSE 1 END * CASE WHEN ${e} = 0 THEN ${m} * pow(2, -149) ELSE (1 + ${m} / 8388608) * pow(2, ${e} - 127) END`;
      } else {
        const hi = `CAST(conv(substr(${h}, 1, 8), 16, 10) AS BIGINT)`;
        const lo = `CAST(conv(substr(${h}, 9, 8), 16, 10) AS BIGINT)`;
        const e = `(floor(${hi} / 1048576) % 2048)`;
        const m = `((${hi} % 1048576) * 4294967296 + ${lo}) / pow(2, 52)`;
        v = `CASE WHEN ${hi} >= 2147483648 THEN -1 ELSE 1 END * CASE WHEN ${e} = 0 THEN ${m} * pow(2, -1022) ELSE (1 + ${m}) * pow(2, ${e} - 1023) END`;
      }
    } else {
      const b0 = `CAST(conv(substr(${h}, 1, 2), 16, 10) AS INT)`;
      const mant = `CAST(conv(substr(${h}, 3), 16, 10) AS DOUBLE)`;
      v = `CASE WHEN ${mant} = 0 THEN 0D ELSE CASE WHEN ${b0} >= 128 THEN -1 ELSE 1 END * ${mant} * pow(2, ${-(n - 1) * 8}) * pow(16, (${b0} % 128) - 64) END`;
    }
    return { expr: `CAST(${v} AS STRING)`, needsHex: true, needsText: false };
  }
  if (!pic || pic.kind !== 'numeric') {
    // alfanumerico: testo della code page senza spazi e low-values finali; vuoto = null
    const trim = `TRIM(TRAILING concat(' ', chr(0), chr(9), chr(10), chr(13), chr(160)) FROM ${t})`;
    return { expr: `nullif(${trim}, '')`, needsHex: false, needsText: true };
  }
  const scale = pic.scale;
  if (f.usage === 'packed') {
    const digits = `substr(${h}, 1, ${2 * n - 1})`;
    const sign = `substr(${h}, ${2 * n}, 1)`;
    return {
      expr: `CASE WHEN ${digits} RLIKE '^[0-9]+$' AND ${sign} RLIKE '^[A-F]$' THEN ${formatNum(`${sign} IN ('D', 'B')`, digits, 2 * n - 1, scale)} END`,
      needsHex: true,
      needsText: false,
    };
  }
  if (f.usage === 'binary') {
    const u = `conv(${h}, 16, 10)`;
    if (!pic.signed) return { expr: formatNum('false', u, 1, scale), needsHex: true, needsText: false };
    const neg = `substr(${h}, 1, 1) >= '8'`;
    const abs = `CASE WHEN ${neg} THEN CAST(CAST('${(1n << BigInt(8 * n)).toString()}' AS DECIMAL(20,0)) - CAST(${u} AS DECIMAL(20,0)) AS STRING) ELSE ${u} END`;
    return { expr: formatNum(neg, abs, 1, scale), needsHex: true, needsText: false };
  }
  // zoned (DISPLAY numerico)
  const sep = pic.signed && f.signSeparate;
  const lead = !!f.signLeading;
  const nd = sep ? n - 1 : n;
  const empty = ebcdic ? `${h} RLIKE '^(40|00)*$'` : `${h} RLIKE '^(20|00)*$'`;
  if (ebcdic) {
    const dh = sep ? (lead ? `substr(${h}, 3)` : `substr(${h}, 1, ${2 * nd})`) : h;
    const zones = `regexp_replace(${dh}, '(.).', '$1')`;
    const digits = `regexp_replace(${dh}, '.(.)', '$1')`;
    let ok: string;
    let neg: string;
    if (sep) {
      const sb = lead ? `substr(${h}, 1, 2)` : `substr(${h}, ${2 * n - 1}, 2)`;
      ok = `${zones} RLIKE '^F+$' AND ${sb} IN ('4E', '60')`;
      neg = `${sb} = '60'`;
    } else if (pic.signed) {
      ok = `${zones} RLIKE '${lead ? '^[A-F]F*$' : '^F*[A-F]$'}'`;
      const z = lead ? `substr(${zones}, 1, 1)` : `substr(${zones}, ${nd}, 1)`;
      neg = `${z} IN ('D', 'B')`;
    } else {
      ok = `${zones} RLIKE '^F+$'`;
      neg = 'false';
    }
    return { expr: `CASE WHEN ${empty} THEN NULL WHEN ${ok} AND ${digits} RLIKE '^[0-9]+$' THEN ${host.displayAsText ? zonedText(neg, digits, nd, scale) : formatNum(neg, digits, nd, scale)} END`, needsHex: true, needsText: false };
  }
  // zoned in un file di testo: cifre in chiaro, segno sovrapposto { A-I (+), } J-R e p-y (-)
  let digits: string;
  let neg: string;
  let ok = '';
  if (sep) {
    const sc = lead ? `substr(${t}, 1, 1)` : `substr(${t}, ${n}, 1)`;
    digits = lead ? `substr(${t}, 2)` : `substr(${t}, 1, ${nd})`;
    ok = ` AND ${sc} IN ('+', '-')`;
    neg = `${sc} = '-'`;
  } else if (pic.signed) {
    const c = lead ? `substr(${t}, 1, 1)` : `substr(${t}, ${n}, 1)`;
    const d = `translate(${c}, '{ABCDEFGHI}JKLMNOPQRpqrstuvwxy', '012345678901234567890123456789')`;
    digits = lead ? `concat(${d}, substr(${t}, 2))` : `concat(substr(${t}, 1, ${n - 1}), ${d})`;
    neg = `${c} RLIKE '^[}J-Rp-y]$'`;
  } else {
    digits = t;
    neg = 'false';
  }
  return { expr: `CASE WHEN ${empty} THEN NULL WHEN ${digits} RLIKE '^[0-9]+$'${ok} THEN ${host.displayAsText ? zonedText(neg, digits, nd, scale) : formatNum(neg, digits, nd, scale)} END`, needsHex: true, needsText: true };
}

/** Vista in_<s>: una colonna STRING per campo del copybook, dai byte di rec_<s>. */
export function decodeView(source: string, layout: Layout, host: HostFormat): string {
  const fields = layout.fields.filter((f) => !f.filler);
  const cs = fieldCharset(host.encoding);
  const inner: string[] = [];
  const outer: string[] = [];
  for (const f of fields) {
    const e = fieldExpr(f, host);
    const b = `substr(rec, ${f.offset + 1}, ${f.size})`;
    if (e.needsHex) inner.push(`hex(${b}) AS ${q(`__h_${f.column}`)}`);
    if (e.needsText) inner.push(`decode(${b}, ${sq(cs)}) AS ${q(`__t_${f.column}`)}`);
    const usage = f.usage === 'packed' ? ' COMP-3' : f.usage === 'binary' ? ' COMP' : f.usage === 'float4' ? ' COMP-1' : f.usage === 'float8' ? ' COMP-2' : '';
    outer.push(`-- ${f.name}${f.pic ? ` PIC ${f.pic.text}` : ''}${usage} · byte ${f.offset + 1}-${f.offset + f.size}${f.redefines ? ' · REDEFINES' : ''}\n${e.expr} AS ${q(`${source}__${f.column}`)}`);
  }
  return `CREATE OR REPLACE TEMPORARY VIEW ${q(`in_${source}`)} AS\nSELECT\n${outer.map((x) => x.replace(/^/gm, '  ')).join(',\n')}\nFROM (\n  SELECT\n${inner.map((x) => `    ${x}`).join(',\n') || '    rec'}\n  FROM ${q(`rec_${source}`)}\n) r`;
}

