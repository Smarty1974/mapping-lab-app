import { describe, expect, it } from 'vitest';
import { decodeDataset, decodeField, encodeDataset, encodeField, fromBase64, inspectRecord, normalizeEncoding, toBase64, toHex } from './codec';
import { parseCopybook } from './copybook';
import { fitsPic, implied, parsePic, toPic } from './pic';
import { randomRows } from './generate';

const CPY = `      * Tracciato movimenti
       01  MOVIMENTO.
           05  MOV-ID              PIC X(6).
           05  MOV-IMPORTO         PIC S9(7)V99 COMP-3.
           05  MOV-QTA             PIC S9(4)    COMP.
           05  MOV-SALDO           PIC S9(5)V99.
           05  MOV-TASSO           COMP-2.
           05  MOV-TASSO-BREVE     COMP-1.
           05  MOV-DIVISA          PIC X(3).
           05  FILLER              PIC X(2).
           05  MOV-RATE OCCURS 2 TIMES.
               10  RATA-IMP        PIC 9(3)V9 COMP-3.
           05  MOV-SEGNO-SEP       PIC S9(3) SIGN LEADING SEPARATE.
`;

const layout = parseCopybook(CPY);
const field = (c: string) => layout.fields.find((f) => f.column === c)!;

describe('copybook', () => {
  it('calcola posizioni e lunghezze', () => {
    expect(layout.name).toBe('MOVIMENTO');
    expect(layout.fields.map((f) => [f.column, f.offset, f.size])).toEqual([
      ['MOV_ID', 0, 6],
      ['MOV_IMPORTO', 6, 5],
      ['MOV_QTA', 11, 2],
      ['MOV_SALDO', 13, 7],
      ['MOV_TASSO', 20, 8],
      ['MOV_TASSO_BREVE', 28, 4],
      ['MOV_DIVISA', 32, 3],
      ['', 35, 2],
      ['RATA_IMP_1', 37, 3],
      ['RATA_IMP_2', 40, 3],
      ['MOV_SEGNO_SEP', 43, 4],
    ]);
    expect(layout.recordLength).toBe(47);
  });

  it('gestisce REDEFINES, livelli 88 e formato libero', () => {
    const l = parseCopybook(`01 R.
  05 DATA-N PIC 9(8).
  05 DATA-X REDEFINES DATA-N.
     10 AAAA PIC 9(4).
     10 MMGG PIC 9(4).
  05 STATO PIC X.
     88 ATTIVO VALUE 'A'.`);
    expect(l.recordLength).toBe(9);
    expect(l.fields.find((f) => f.column === 'MMGG')).toMatchObject({ offset: 4, redefines: true });
    expect(l.fields.find((f) => f.column === 'STATO')!.offset).toBe(8);
  });

  it('segnala gli errori con la riga', () => {
    expect(() => parseCopybook('01 R.\n  05 A PIC Q(3).')).toThrow('riga 2');
  });
});

describe('codifica dei campi', () => {
  const rec = () => new Uint8Array(layout.recordLength).fill(0x40);
  it('COMP-3', () => {
    const r = rec();
    encodeField(r, field('MOV_IMPORTO'), '-12345.67');
    expect(toHex(r, 6, 5)).toBe('001234567D');
    expect(decodeField(r, field('MOV_IMPORTO')).value).toBe('-12345.67');
  });
  it('COMP binario con segno', () => {
    const r = rec();
    encodeField(r, field('MOV_QTA'), -1);
    expect(toHex(r, 11, 2)).toBe('FFFF');
    expect(decodeField(r, field('MOV_QTA')).value).toBe('-1');
  });
  it('zoned con segno sovrapposto e separato', () => {
    const r = rec();
    encodeField(r, field('MOV_SALDO'), '-123.45');
    expect(toHex(r, 13, 7)).toBe('F0F0F1F2F3F4D5');
    encodeField(r, field('MOV_SEGNO_SEP'), -7);
    expect(toHex(r, 43, 4)).toBe('60F0F0F7');
    expect(decodeField(r, field('MOV_SEGNO_SEP')).value).toBe('-7');
  });
  it('virgola mobile IBM (HFP)', () => {
    const r = rec();
    encodeField(r, field('MOV_TASSO_BREVE'), -118.625);
    expect(toHex(r, 28, 4)).toBe('C276A000');
    encodeField(r, field('MOV_TASSO'), 1);
    expect(toHex(r, 20, 8)).toBe('4110000000000000');
    expect(decodeField(r, field('MOV_TASSO')).value).toBe(1);
    encodeField(r, field('MOV_TASSO'), 0.1);
    expect(decodeField(r, field('MOV_TASSO')).value).toBeCloseTo(0.1, 15);
  });
  it('rifiuta i valori che non entrano', () => {
    expect(() => encodeField(rec(), field('MOV_SALDO'), '123456.00')).toThrow('supera le 5 cifre intere');
    expect(() => encodeField(rec(), field('RATA_IMP_1'), -1)).toThrow('negativo');
  });
  it('tronca i decimali in eccesso come una MOVE, arrotonda con rounding', () => {
    const r = rec();
    expect(encodeField(r, field('MOV_SALDO'), '1.239').warning).toContain('troncati');
    expect(decodeField(r, field('MOV_SALDO')).value).toBe('1.23');
    encodeField(r, field('MOV_SALDO'), '1.235', { rounding: 'round' });
    expect(decodeField(r, field('MOV_SALDO')).value).toBe('1.24');
  });
  it('EBCDIC italiano con euro', () => {
    const r = rec();
    encodeField(r, field('MOV_DIVISA'), '€', { encoding: 'cp1144' });
    expect(toHex(r, 32, 1)).toBe('9F');
    expect(decodeField(r, field('MOV_DIVISA'), { encoding: 'cp1144' }).value).toBe('€');
  });
});

describe('dataset', () => {
  it('andata e ritorno di righe casuali, record fissi e variabili', () => {
    const rows = randomRows(layout, 20, 7);
    for (const record of ['fixed', 'variable'] as const) {
      const enc = encodeDataset(rows, layout, { record, encoding: 'cp280' });
      expect(enc.errors).toEqual([]);
      expect(enc.bytes.length).toBe(record === 'fixed' ? 47 * 20 : 51 * 20);
      const dec = decodeDataset(fromBase64(toBase64(enc.bytes)), layout, { record, encoding: 'cp280' });
      expect(dec.errors).toEqual([]);
      expect(dec.rows.map((r) => r.MOV_IMPORTO)).toEqual(rows.map((r) => r.MOV_IMPORTO));
      expect(dec.rows.map((r) => r.MOV_ID)).toEqual(rows.map((r) => r.MOV_ID));
    }
  });
  it('scarta le righe non codificabili e segnala i campi', () => {
    const enc = encodeDataset([{ mov_id: 'A1', MOV_SALDO: '99999999' }, { MOV_ID: 'A2', ALTRO: 1 }], layout);
    expect(enc.records).toBe(1);
    expect(enc.errors[0]!.messages[0]).toContain('MOV-SALDO');
    expect(enc.unmapped).toEqual(['ALTRO']);
  });
  it('dati corrotti: errore sul campo, gli altri si leggono', () => {
    const enc = encodeDataset([{ MOV_ID: 'X', MOV_IMPORTO: 5 }], layout);
    enc.bytes[10] = 0x57; // segno packed non valido (7)
    const dec = decodeDataset(enc.bytes, layout);
    expect(dec.rows[0]!.MOV_ID).toBe('X');
    expect(dec.errors[0]).toMatchObject({ row: 1, column: 'MOV_IMPORTO' });
    expect(inspectRecord(enc.bytes, layout)[1]!.hex).toBe('0000005057');
  });
  it('avvisa se il file è stato trasferito in modalità testo', () => {
    const enc = encodeDataset(randomRows(layout, 3), layout);
    const withNl = new Uint8Array(enc.bytes.length + 3);
    for (let i = 0; i < 3; i++) {
      withNl.set(enc.bytes.subarray(i * 47, (i + 1) * 47), i * 48);
      withNl[i * 48 + 47] = 0x15;
    }
    expect(decodeDataset(withNl, layout).warnings.join(' ')).toContain('binario');
  });
});

describe('PIC nelle regole', () => {
  it('toPic tronca i decimali e rifiuta gli interi in eccesso', () => {
    expect(toPic('1234.567', 'S9(5)V99')).toBe('1234.56');
    expect(toPic('1234.565', 'S9(5)V99', 'round')).toBe('1234.57');
    expect(() => toPic('123456', 'S9(5)V99')).toThrow('supera');
    expect(() => toPic('-1', '9(3)')).toThrow('segno');
  });
  it('fitsPic', () => {
    expect(fitsPic('9.9', 'S9V9')).toBe(true);
    expect(fitsPic('10', 'S9V9')).toBe(false);
    expect(fitsPic('1.25', 'S9V9')).toBe(false);
  });
  it('implied con segno sovrapposto o separato', () => {
    expect(implied('0012345', 'S9(5)V99')).toBe('123.45');
    expect(implied('001234N', 'S9(5)V99')).toBe('-123.45');
    expect(implied('0012345-', 'S9(5)V99')).toBe('-123.45');
    expect(parsePic('s9(5)v99')).toMatchObject({ signed: true, intDigits: 5, scale: 2 });
  });
});

describe('file di testo (ASCII, una riga per record)', () => {
  const cpy = `
       01  REC.
           05  ID        PIC X(4).
           05  DATA      PIC X(10).
           05  SEGNO     PIC X.
           05  IMPORTO   PIC 9(5)V99.
           05  SALDO     PIC S9(3)V9.
           05  NOTE      PIC X(6).`;
  const layout = parseCopybook(cpy);
  const enc = new TextEncoder();

  it('legge righe CRLF, completa quelle corte, segno sovrapposto { A–I } J–R', () => {
    // SALDO S9(3)V9: "012D" = +12.4 (D = 4 positivo), "012M" = -12.4 (M = 4 negativo)
    const text = 'A00102.12.2026+0012345012Dnota\r\nA00231.12.9999-0000010012M\r\n\r\n';
    const d = decodeDataset(enc.encode(text), layout, { encoding: 'latin1', record: 'lines' });
    expect(d.records).toBe(2);
    expect(d.errors).toEqual([]);
    expect(d.rows[0]).toMatchObject({ ID: 'A001', DATA: '02.12.2026', SEGNO: '+', IMPORTO: '123.45', SALDO: '12.4', NOTE: 'nota' });
    expect(d.rows[1]).toMatchObject({ ID: 'A002', SEGNO: '-', IMPORTO: '0.10', SALDO: '-12.4', NOTE: null });
    expect(d.warnings.some((w) => w.includes('più corte'))).toBe(true);
  });

  it('un file di testo letto come EBCDIC spiega cosa cambiare', () => {
    const text = 'A00102.12.2026+0012345012Dnota  \r\n'.repeat(3);
    const d = decodeDataset(enc.encode(text), layout, { encoding: 'cp1140', record: 'fixed' });
    expect(d.warnings.some((w) => w.includes('record: lines') && w.includes('latin1'))).toBe(true);
  });

  it('scrive righe di testo e le rilegge uguali (latin1 e utf-8)', () => {
    const rows = [
      { ID: 'B1', DATA: '01.01.1951', SEGNO: '+', IMPORTO: '12.3', SALDO: '-0.5', NOTE: 'città' },
      { ID: 'B2', DATA: '31.12.9999', SEGNO: '-', IMPORTO: '0', SALDO: '99.9', NOTE: '€ 5' },
    ];
    for (const encoding of ['cp1252', 'utf-8']) {
      const out = encodeDataset(rows, layout, { encoding, record: 'lines' });
      expect(out.errors).toEqual([]);
      const back = decodeDataset(out.bytes, layout, { encoding, record: 'lines' });
      expect(back.rows.map((r) => [r.ID, r.IMPORTO, r.SALDO, r.NOTE])).toEqual([
        ['B1', '12.30', '-0.5', 'città'],
        ['B2', '0.00', '99.9', '€ 5'],
      ]);
    }
    const text = new TextDecoder().decode(encodeDataset(rows, layout, { encoding: 'utf-8', record: 'lines' }).bytes);
    expect(text.split('\n')[0]).toBe('B1  01.01.1951+0001230000Ncittà ');
  });

  it('nomi di code page', () => {
    expect(normalizeEncoding('IBM-1140')).toBe('cp1140');
    expect(normalizeEncoding('ASCII')).toBe('latin1');
    expect(normalizeEncoding('UTF8')).toBe('utf-8');
    expect(normalizeEncoding('ebcdic-xyz')).toBe(undefined);
  });

  it('segnaposto di COPY REPLACING (:X--:) ignorati nei nomi', () => {
    const l = parseCopybook(`       01  :X--:I-DATI.
           10  :X--:I-CODICE         PIC X(5).
           10  :X--:I-ALT REDEFINES :X--:I-CODICE PIC 9(5).
           10  :PFX:-VALORE          PIC 9(3)V99.`);
    expect(l.name).toBe('I-DATI');
    expect(l.fields.map((f) => f.column)).toEqual(['I_CODICE', 'I_ALT', 'VALORE']);
    expect(l.recordLength).toBe(10);
  });
});

