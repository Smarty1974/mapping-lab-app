import { describe, expect, it } from 'vitest';
import { syncDatasets, type RemovedBuffer } from './datasets';

const sc = (id: string, inputs: Record<string, string>) => ({ id, inputs });

describe('dataset legati alle sorgenti', () => {
  it('eliminando una sorgente si tolgono i suoi dati da tutti gli scenari', () => {
    const buf: RemovedBuffer = new Map();
    const r = syncDatasets(['a', 'b'], ['a'], [sc('1', { a: 'x', b: 'y' }), sc('2', { a: 'x', b: 'z' }), sc('3', { a: 'x' })], buf);
    expect(r.removed).toEqual(['b']);
    expect(r.scenarios.map((s) => s.inputs)).toEqual([{ a: 'x' }, { a: 'x' }, { a: 'x' }]);
    expect(buf.get('b')?.get('2')).toBe('z');
  });

  it('se la sorgente torna (annulla, taglia e incolla) tornano anche i dati', () => {
    const buf: RemovedBuffer = new Map();
    const s1 = syncDatasets(['a', 'b'], ['a'], [sc('1', { a: 'x', b: 'y' })], buf).scenarios;
    const r = syncDatasets(['a'], ['a', 'b'], s1, buf);
    expect(r.restored).toEqual(['b']);
    expect(r.scenarios[0]!.inputs).toEqual({ a: 'x', b: 'y' });
    expect(buf.size).toBe(0);
  });

  it('una sorgente rinominata si porta dietro i dati', () => {
    const r = syncDatasets(['clienti', 'b'], ['anagrafe', 'b'], [sc('1', { clienti: 'x', b: 'y' })], new Map());
    expect(r.renamed).toEqual([['clienti', 'anagrafe']]);
    expect(r.scenarios[0]!.inputs).toEqual({ anagrafe: 'x', b: 'y' });
  });

  it('nessun cambio di sorgenti: stessi oggetti', () => {
    const list = [sc('1', { a: 'x' })];
    const r = syncDatasets(['a'], ['a'], list, new Map());
    expect(r.changed).toBe(false);
    expect(r.scenarios).toBe(list);
  });
});
