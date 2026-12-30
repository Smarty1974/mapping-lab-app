import { describe, expect, it } from 'vitest';
import { decodeDataset, encodeDataset } from './codec';
import { parseCopybook } from './copybook';
import { hostToText } from './text';

const CPY = `       01  MOVIMENTO.
           05  MOV-ID              PIC X(6).
           05  MOV-IMPORTO         PIC S9(7)V99 COMP-3.
           05  MOV-QTA             PIC S9(4)    COMP.
           05  MOV-SALDO           PIC S9(5)V99.
           05  MOV-NUM             PIC 9(3).
           05  MOV-TASSO           COMP-2.
           05  MOV-DESCR           PIC X(8).
           05  MOV-ALT REDEFINES MOV-DESCR PIC 9(8).
           05  FILLER              PIC X(2).
           05  MOV-RATE OCCURS 2 TIMES.
               10  RATA-IMP        PIC 9(3)V9 COMP-3.
`;
const layout = parseCopybook(CPY);
const rows = [
  { MOV_ID: 'A1', MOV_IMPORTO: '-1234.5', MOV_QTA: -7, MOV_SALDO: '12.34', MOV_NUM: 5, MOV_TASSO: 0.125, MOV_DESCR: 'CAFFÈ €', RATA_IMP_1: '1.5', RATA_IMP_2: null },
  { MOV_ID: 'B22', MOV_IMPORTO: 99, MOV_QTA: 300, MOV_SALDO: '-0.01', MOV_NUM: null, MOV_TASSO: -2500, MOV_DESCR: null, RATA_IMP_1: 0, RATA_IMP_2: '999.9' },
];

describe('versione testo di un dataset host', () => {
  for (const encoding of ['cp1144', 'cp037', 'latin1']) {
    it(`da ${encoding}: un record per riga, campi in DISPLAY, e si rilegge col copybook testo`, () => {
      const opts = { encoding, record: 'fixed' as const, float: 'ibm' as const };
      const data = encoding === 'cp1144' ? rows : rows.map((r) => ({ ...r, MOV_DESCR: r.MOV_DESCR && 'CAFFÈ' }));
      const host = encodeDataset(data, layout, opts);
      expect(host.errors).toEqual([]);
      const t = hostToText(host.bytes, layout, opts);
      expect(t.records).toBe(2);
      const lines = t.text.split('\n').filter(Boolean);
      expect(lines.length).toBe(2);
      expect(lines.every((l) => l.length === t.recordLength)).toBe(true);
      // MOV-ID X(6) · S9(7)V99 → segno + 9 cifre · S9(4) → segno + 4 · S9(5)V99 → segno + 7 · 9(3)
      expect(lines[0]!.slice(0, 6 + 10 + 5 + 8 + 3)).toBe('A1    -000123450-0007+0001234005');
      expect(lines[1]!.slice(6, 6 + 10 + 5 + 8 + 3)).toBe('+000009900+0300-0000001000');
      const back = decodeDataset(t.bytes, parseCopybook(t.copybook), { encoding: 'utf-8', record: 'lines' });
      const orig = decodeDataset(host.bytes, layout, opts);
      expect(back.errors).toEqual([]);
      const strip = (r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'MOV_ALT' && k !== 'MOV_TASSO'));
      expect(back.rows.map(strip)).toEqual(orig.rows.map(strip));
      expect(back.rows.map((r) => Number(r.MOV_TASSO))).toEqual([0.125, -2500]);
    });
  }
  it('il dataset EBCDIC non cambia: i byte restano quelli codificati, con il testo a parte', () => {
    const opts = { encoding: 'cp1144', record: 'fixed' as const };
    const host = encodeDataset(rows, layout, opts);
    const copy = host.bytes.slice();
    hostToText(host.bytes, layout, opts, { charset: 'cp1252', newline: 'crlf' });
    expect(Array.from(host.bytes)).toEqual(Array.from(copy));
    expect(host.bytes[0]).toBe(0xc1); // "A" in EBCDIC
  });
  it('Windows-1252 con CR LF, € compreso', () => {
    const opts = { encoding: 'cp1144', record: 'fixed' as const };
    const t = hostToText(encodeDataset(rows, layout, opts).bytes, layout, opts, { charset: 'cp1252', newline: 'crlf' });
    expect(t.bytes.length).toBe(2 * (t.recordLength + 2));
    expect(t.bytes[t.recordLength]).toBe(0x0d);
    expect(Array.from(t.bytes).includes(0x80)).toBe(true); // € in Windows-1252
    expect(t.warnings).toEqual([]);
  });
});
