import { describe, expect, it } from 'vitest';
import { parseSpec } from './parse';
import { setYamlKey } from './edit';

const Y = `key: k
version: 1.0.0
sources:
  input:
    - name: deroghe        # file del mainframe
      type: host
      copybook: X.cpy
    - name: map
      type: csv
      separator: ","
      path: /vecchio/map.csv
targets:
  - schema: a@1.0
    rejected: a_scarti
  - schema: b@1.0
    output:
      format: host
      copybook: Y.cpy
mapping:
  - target: a
    source: map
    fields:
      x: map(src.map.x)
`;

describe('percorso ufficiale nello YAML', () => {
  it('aggiunge, cambia e toglie senza toccare il resto', () => {
    const a = setYamlKey(Y, { kind: 'source', name: 'deroghe' }, 'path', '/prod/pc999/deroghe.txt');
    expect('yaml' in a && a.yaml.includes('      type: host\n      path: /prod/pc999/deroghe.txt\n      copybook: X.cpy')).toBe(true);
    expect('yaml' in a && a.yaml.includes('# file del mainframe')).toBe(true);
    const b = setYamlKey(Y, { kind: 'source', name: 'map' }, 'path', 'C:\\dati\\map 1.csv');
    expect('yaml' in b && b.yaml.includes('path: "C:\\\\dati\\\\map 1.csv"')).toBe(true);
    const c = setYamlKey(Y, { kind: 'source', name: 'map' }, 'path', '');
    expect('yaml' in c && !c.yaml.includes('/vecchio')).toBe(true);
    const d = setYamlKey(Y, { kind: 'target', name: 'b' }, 'path', '/prod/out/b.dat');
    expect('yaml' in d && d.yaml.includes('      copybook: Y.cpy\n      path: /prod/out/b.dat')).toBe(true);
    const e = setYamlKey(Y, { kind: 'target', name: 'a' }, 'path', 'hdfs:///out/a');
    expect('yaml' in e && e.yaml.includes('    rejected: a_scarti\n    output:\n      path: hdfs:///out/a\n')).toBe(true);
    for (const r of [a, b, c, d, e]) {
      const spec = 'yaml' in r ? parseSpec(r.yaml).spec : null;
      expect(spec === null).toBe(false);
    }
    const sp = parseSpec(('yaml' in e ? e.yaml : '')).spec!;
    expect(sp.targets.find((t) => t.name === 'a')!.output.path).toBe('hdfs:///out/a');
    expect((parseSpec(('yaml' in b ? b.yaml : '')).spec!.sources.find((s) => s.name === 'map') as { path?: string }).path).toBe('C:\\dati\\map 1.csv');
  });
});
