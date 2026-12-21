import { describe, expect, it } from 'vitest';
import { parseCopybook } from './copybook';
import { tracciatiFromSheets, tracciatoFromSheet } from './excel';
import { readXlsx, type Sheet } from './xlsx';

/** Zip minimale per i test: voci compresse (deflate) o no; il lettore non controlla il CRC. */
async function zip(files: Record<string, string>, deflate = true): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = enc.encode(content);
    const data = deflate ? new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()) : raw;
    const n = enc.encode(name);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(8, deflate ? 8 : 0, true);
    h.setUint32(18, data.length, true);
    h.setUint32(22, raw.length, true);
    h.setUint16(26, n.length, true);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(10, deflate ? 8 : 0, true);
    c.setUint32(20, data.length, true);
    c.setUint32(24, raw.length, true);
    c.setUint16(28, n.length, true);
    c.setUint32(42, offset, true);
    parts.push(new Uint8Array(h.buffer), n, data);
    central.push(new Uint8Array(c.buffer), n);
    offset += 30 + n.length + data.length;
  }
  const size = central.reduce((a, b) => a + b.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, Object.keys(files).length, true);
  e.setUint16(10, Object.keys(files).length, true);
  e.setUint32(12, size, true);
  e.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(e.buffer)];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let p = 0;
  for (const a of all) (out.set(a, p), (p += a.length));
  return out;
}

const workbook = (sheets: string[]) => ({
  'xl/workbook.xml': `<workbook xmlns:r="r"><sheets>${sheets.map((s, i) => `<sheet name="${s}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': `<Relationships>${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
});

describe('lettura xlsx', () => {
  it('stringhe condivise, testo ricco, numeri, celle saltate, più fogli', async () => {
    const bytes = await zip({
      ...workbook(['Deroghe', 'Legami &amp; CV']),
      'xl/sharedStrings.xml': '<sst><si><t>COD-ABI</t></si><si><r><t>CH</t></r><r><t xml:space="preserve">AR</t></r></si><si><t>Codice &amp; ABI</t></si></sst>',
      'xl/worksheets/sheet1.xml':
        '<worksheet><sheetData><row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" t="s"><v>1</v></c><c r="C2"><v>5</v></c><c r="E2" t="s"><v>2</v></c></row></sheetData></worksheet>',
      'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Titolo</t></is></c></row></sheetData></worksheet>',
    });
    const sheets = await readXlsx(bytes);
    expect(sheets.map((s) => s.name)).toEqual(['Deroghe', 'Legami & CV']);
    expect(sheets[0]!.rows[1]).toEqual(['COD-ABI', 'CHAR', 5, null, 'Codice & ABI']);
    expect(sheets[0]!.rows[0]).toEqual([]);
    expect(sheets[1]!.rows[0]).toEqual(['Titolo']);
  });

  it('anche senza compressione; errore chiaro se non è un xlsx', async () => {
    const bytes = await zip({ ...workbook(['A']), 'xl/worksheets/sheet1.xml': '<worksheet><sheetData/></worksheet>' }, false);
    expect((await readXlsx(bytes))[0]!.rows).toEqual([]);
    let message = '';
    try {
      await readXlsx(new TextEncoder().encode('id;nome\n1;x'));
    } catch (e) {
      message = String(e);
    }
    expect(/xlsx/.test(message)).toBe(true);
  });
});

describe('tracciati Excel → copybook', () => {
  const deroghe: Sheet = {
    name: 'Tracciato Deroghe',
    rows: [
      ['Tracciato deroghe (TB05R009)'],
      ['COD-ABI    ', 'CHAR', 5, null, 'Codice ABI'],
      ['SEGNO-VALORE', 'CHAR', 1, "'+' '-'", 'Segno'],
      ['VAL-RAP-CONDIZIONE', 'DECIMAL', '15 (10,5)', null, 'Valore'],
      ['PERC-PARAMETRO', 'DECIMAL', '9 (4,5)'],
      ['SPREAD', 'DECIMAL', '15(5,5)'],
      ['FILLER', 'CHAR', 46],
      [null, null, 77],
    ],
  };

  it('nomi, PIC, lunghezza totale e avvisi', () => {
    const t = tracciatoFromSheet(deroghe, { fileName: 'tracciati.xlsx' })!;
    expect(t.name).toBe('TRACCIATO_DEROGHE.cpy');
    expect(t.title).toBe('Tracciato deroghe (TB05R009)');
    expect(t.declaredLength).toBe(77);
    expect(t.recordLength).toBe(5 + 1 + 15 + 9 + 15 + 46);
    const l = parseCopybook(t.text);
    expect(l.fields.map((f) => [f.column, f.pic?.text ?? '', f.usage, f.size])).toEqual([
      ['COD_ABI', 'X(5)', 'display', 5],
      ['SEGNO_VALORE', 'X', 'display', 1],
      ['VAL_RAP_CONDIZIONE', '9(10)V9(5)', 'display', 15],
      ['PERC_PARAMETRO', '9999V9(5)', 'display', 9],
      ['SPREAD', '9(10)V9(5)', 'display', 15],
      ['', 'X(46)', 'display', 46],
    ]);
    expect(t.warnings.some((w) => w.startsWith('SPREAD'))).toBe(true);
    expect(t.warnings.some((w) => w.includes('dichiarata 77'))).toBe(true);
    expect(t.text).toContain('* Codice ABI');
  });

  it('intestazione esplicita con COMP-3, binari, COMP-2, PIC scritte e segno', () => {
    const t = tracciatoFromSheet({
      name: 'Movimenti',
      rows: [
        ['Campo', 'Tipo', 'Lunghezza', 'Decimali', 'Descrizione'],
        ['mov conto', 'Alfanumerico', 10],
        ['mov_importo', 'COMP-3', 6, 2, 'Importo'],
        ['MOV-NUM', 'BINARY', 4],
        ['MOV-CAMBIO', 'FLOAT', 8],
        ['MOV-SALDO', 'S9(7)V99 COMP-3', 5],
        ['MOV-QTA', 'NUMERIC SIGNED', 5],
        ['MOV-CONTO', 'CHAR', 2],
      ],
    })!;
    const l = parseCopybook(t.text);
    expect(l.fields.map((f) => [f.column, f.pic?.text ?? '', f.usage, f.size])).toEqual([
      ['MOV_CONTO', 'X(10)', 'display', 10],
      ['MOV_IMPORTO', 'S9(9)V99', 'packed', 6],
      ['MOV_NUM', 'S9(9)', 'binary', 4],
      ['MOV_CAMBIO', '', 'float8', 8],
      ['MOV_SALDO', 'S9(7)V99', 'packed', 5],
      ['MOV_QTA', 'S9(5)', 'display', 5],
      ['MOV_CONTO_2', 'X(2)', 'display', 2],
    ]);
    expect(t.warnings.some((w) => w.includes('2 volte'))).toBe(true);
  });

  it('più fogli: salta quelli senza tracciato, nomi unici', () => {
    const list = tracciatiFromSheets([deroghe, { name: 'Note', rows: [['Solo note'], ['testo libero']] }, { ...deroghe, name: 'Tracciato deroghe' }]);
    expect(list.map((t) => t.name)).toEqual(['TRACCIATO_DEROGHE.cpy', 'TRACCIATO_DEROGHE_2.cpy']);
  });

  it('numerici DISPLAY con segno a richiesta', () => {
    const t = tracciatoFromSheet(deroghe, { signedDisplay: true })!;
    expect(parseCopybook(t.text).fields.find((f) => f.column === 'VAL_RAP_CONDIZIONE')!.pic!.text).toBe('S9(10)V9(5)');
  });
});
