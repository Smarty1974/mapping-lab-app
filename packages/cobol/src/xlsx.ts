/**
 * Lettura minima di file Excel (.xlsx) senza dipendenze: zip (DecompressionStream "deflate-raw")
 * e XML dei fogli. Restituisce, foglio per foglio, le righe con i valori delle celle (testo o numero).
 * Bastano i valori: formule (si usa il risultato salvato), stili e formattazioni si ignorano.
 */

export type CellValue = string | number | boolean | null;

export interface Sheet {
  name: string;
  /** Righe dalla prima (indice 0 = riga 1), colonne dalla A (indice 0). Le celle vuote sono null. */
  rows: CellValue[][];
}

export class XlsxError extends Error {}

/** API web usate (presenti nei browser e in Node 18+), tipizzate qui per non richiedere la lib DOM a chi importa il pacchetto. */
const web = globalThis as unknown as {
  TextDecoder: new () => { decode(b: Uint8Array): string };
  DecompressionStream?: new (format: 'deflate-raw') => object;
  Blob: new (parts: Uint8Array[]) => { stream(): { pipeThrough(t: object): unknown } };
  Response: new (body: unknown) => { arrayBuffer(): Promise<ArrayBuffer> };
};

// ── zip ─────────────────────────────────────────────────────────────────────────────

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  offset: number;
}

function zipEntries(b: Uint8Array): Map<string, ZipEntry> {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  // End of central directory: firma 0x06054b50, cercata dal fondo (dopo c'è al più un commento).
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new XlsxError('non è un file Excel .xlsx (archivio zip non riconosciuto); i vecchi .xls vanno salvati come .xlsx');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = new Map<string, ZipEntry>();
  const dec = new web.TextDecoder();
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new XlsxError('archivio .xlsx danneggiato');
    const method = dv.getUint16(p + 10, true);
    const compressedSize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const offset = dv.getUint32(p + 42, true);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nameLen));
    out.set(name, { name, method, compressedSize, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (!web.DecompressionStream) throw new XlsxError('questo browser non sa leggere i file .xlsx (manca DecompressionStream): aggiornalo');
  const stream = new web.Blob([data]).stream().pipeThrough(new web.DecompressionStream('deflate-raw'));
  return new Uint8Array(await new web.Response(stream).arrayBuffer());
}

async function readEntry(b: Uint8Array, e: ZipEntry): Promise<string> {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (dv.getUint32(e.offset, true) !== 0x04034b50) throw new XlsxError(`archivio .xlsx danneggiato (${e.name})`);
  const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
  const raw = b.subarray(start, start + e.compressedSize);
  if (e.method === 0) return new web.TextDecoder().decode(raw);
  if (e.method === 8) return new web.TextDecoder().decode(await inflateRaw(raw));
  throw new XlsxError(`compressione non supportata (${e.method}) in ${e.name}`);
}

// ── XML (solo quel che serve, senza DOM: funziona anche in Node) ───────────────────

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (m, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENTITY[e] ?? m),
  );
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? unescapeXml(m[1]!) : undefined;
}

/** Testo di un elemento con testo ricco: concatena tutti i <t>, ignorando la fonetica (<rPh>). */
function textOf(xml: string): string {
  const clean = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let out = '';
  for (const m of clean.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)) out += unescapeXml(m[1] ?? '');
  return out;
}

function colIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? 'A';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function parseSheet(xml: string, shared: string[]): CellValue[][] {
  const rows: CellValue[][] = [];
  const data = /<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/.exec(xml)?.[1] ?? '';
  let nextRow = 0;
  for (const rm of data.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = attr(rm[1]!, 'r');
    const ri = r ? Number(r) - 1 : nextRow;
    nextRow = ri + 1;
    const row: CellValue[] = [];
    let nextCol = 0;
    for (const cm of (rm[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const head = cm[1]!;
      const body = cm[2] ?? '';
      const ref = attr(head, 'r');
      const ci = ref ? colIndex(ref) : nextCol;
      nextCol = ci + 1;
      const t = attr(head, 't');
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value: CellValue = null;
      if (t === 's') value = v !== undefined ? (shared[Number(v)] ?? '') : null;
      else if (t === 'inlineStr') value = textOf(/<is>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? '');
      else if (t === 'str') value = v !== undefined ? unescapeXml(v) : null;
      else if (t === 'b') value = v === '1';
      else if (t === 'e') value = null;
      else if (v !== undefined) value = Number(v);
      while (row.length < ci) row.push(null);
      row[ci] = value;
    }
    while (rows.length < ri) rows.push([]);
    rows[ri] = row;
  }
  return rows;
}

/** Legge tutti i fogli di lavoro di un .xlsx, nell'ordine delle linguette. */
export async function readXlsx(bytes: Uint8Array): Promise<Sheet[]> {
  const entries = zipEntries(bytes);
  const get = async (name: string) => {
    const e = entries.get(name);
    return e ? readEntry(bytes, e) : null;
  };
  const workbook = await get('xl/workbook.xml');
  if (!workbook) throw new XlsxError('file .xlsx senza cartella di lavoro (xl/workbook.xml)');
  const rels = (await get('xl/_rels/workbook.xml.rels')) ?? '';
  const target = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], 'Id');
    const t = attr(m[0], 'Target');
    if (id && t) target.set(id, t.startsWith('/') ? t.slice(1) : `xl/${t.replace(/^\.\//, '')}`);
  }
  const sharedXml = (await get('xl/sharedStrings.xml')) ?? '';
  const shared = [...sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]!));

  const sheets: Sheet[] = [];
  for (const m of workbook.matchAll(/<sheet\b[^>]*\/?>/g)) {
    const name = attr(m[0], 'name') ?? `Foglio${sheets.length + 1}`;
    const rid = attr(m[0], 'r:id');
    const path = rid ? target.get(rid) : undefined;
    if (!path) continue; // fogli grafico o macro: niente celle
    const xml = await get(path);
    if (xml && xml.includes('<worksheet')) sheets.push({ name, rows: parseSheet(xml, shared) });
  }
  return sheets;
}
