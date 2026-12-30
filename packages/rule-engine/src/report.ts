import type { Spec, Value } from '@mapping-lab/spec-model';
import type { RunResult } from './types';

const cell = (v: Value | undefined): string => (v == null ? '' : String(v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' '));

/** Tabella markdown. */
export function mdTable(columns: string[], rows: (Value | undefined)[][]): string {
  if (!columns.length) return '_nessuna colonna_\n';
  const head = `| ${columns.map(cell).join(' | ')} |\n| ${columns.map(() => '---').join(' | ')} |\n`;
  return head + rows.map((r) => `| ${columns.map((_, i) => cell(r[i])).join(' | ')} |`).join('\n') + (rows.length ? '\n' : '');
}

/**
 * Report markdown dell'esecuzione: esito, target, passi con le righe entrate e uscite, scarti per motivo,
 * quadrature; con debug anche le prime righe di ogni passo (dati reali: va trattato come i dati).
 */
export function buildReport(spec: Spec, r: RunResult): string {
  const rep = spec.report!;
  const out: string[] = [];
  out.push(`# Report ${r.key} ${r.version}`, '');
  out.push(`- esito: **${r.status}**`, `- eseguito: ${r.startedAt}`, `- durata: ${Math.round(r.durationMs)} ms`, '');
  if (r.errors.length) out.push('## Errori', '', ...r.errors.map((e) => `- ${e}`), '');

  out.push('## Target', '');
  out.push(
    mdTable(
      ['target', 'righe', 'scarti', 'esito', 'motivi'],
      r.targets.map((t) => [t.name, t.data.total, t.rejected.length, t.policy.passed ? 'ACCETTATO' : 'RIFIUTATO', t.policy.reasons.join('; ')]),
    ),
  );

  out.push('## Passi', '');
  out.push(
    mdTable(
      ['#', 'passo', 'target', 'righe in', 'righe out', 'stato', 'note'],
      r.steps.map((s, i) => [i + 1, s.title, s.target ?? '', s.rowsIn, s.rowsOut, s.status, s.notes.join('; ')]),
    ),
  );

  const checks = r.targets.flatMap((t) => t.reconcile.map((c) => [t.name, c.check, c.passed ? '✔' : '✘', c.terms.map((x) => `${x.expr} = ${x.value}`).join('; ') + (c.error ? ` — ${c.error}` : '')]));
  if (checks.length) out.push('## Quadrature', '', mdTable(['target', 'controllo', 'esito', 'valori'], checks));

  const reasons = r.targets.flatMap((t) => {
    const n = new Map<string, number>();
    for (const x of t.rejected) for (const m of x.reasons) n.set(m, (n.get(m) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]).map(([m, k]) => [t.name, m, k]);
  });
  if (reasons.length) out.push('## Scarti per motivo', '', mdTable(['target', 'motivo', 'righe'], reasons));

  if (rep.debug) {
    out.push(`## Dati dei passi (prime ${rep.rows} righe)`, '', '> Contiene dati reali: trattare il report come i dati elaborati.', '');
    for (const s of r.steps) {
      const snap = s.snapshot ? r.snapshots[s.snapshot] : undefined;
      if (!snap) continue;
      out.push(`### ${s.title}`, '', `${snap.total} righe${snap.total > rep.rows ? `, mostrate le prime ${rep.rows}` : ''}`, '');
      out.push(mdTable(snap.columns, snap.rows.slice(0, rep.rows).map((x) => snap.columns.map((c) => x.values[c]))));
    }
  }
  return out.join('\n');
}
