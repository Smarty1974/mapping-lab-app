import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { toCsv, type RunResult, type StepEvidence, type TargetResult } from '@mapping-lab/rule-engine';
import type { TargetDef } from '@mapping-lab/spec-model';
import { fromBase64, parseCopybook, type HostOptions } from '@mapping-lab/cobol';
import { DataTable, formatValue } from '../data-table/DataTable';
import { downloadBytes, HostDownloads } from '../host-downloads/HostDownloads';
import { OfficialFile } from '../official-file/OfficialFile';
import { RecordInspector } from '../host-data/RecordInspector';
import { RowEvidence } from '../row-evidence/RowEvidence';
import { PHASE_LABEL } from './phases';
import styles from './Results.module.css';

type Tab = 'pipeline' | 'data' | 'rejected' | 'reconcile' | 'output' | 'policy';

export interface ResultsProps {
  result: RunResult | null;
  running: boolean;
  stale: boolean;
  error: string | null;
  /** Elenco dei passi a sinistra nella vista Pipeline (si può nascondere). */
  showSteps?: boolean;
  /** Target della regola e percorso ufficiale del file da scrivere (scheda «Uscita»). */
  official?: { targets: TargetDef[]; copybooks: Record<string, string>; onSetPath(target: string, path: string): string | null };
  /** Nome del file del report (report.name della regola). */
  reportName?: string;
}

const STATUS_TEXT: Record<RunResult['status'], { label: string; hint: string }> = {
  ACCEPTED: { label: 'Accettato', hint: 'la policy è rispettata e le quadrature tornano' },
  REJECTED: { label: 'Rifiutato', hint: 'soglia di scarti superata o quadratura non superata' },
  INVALID: { label: 'Regola non valida', hint: 'correggi gli errori segnalati nell’editor' },
  ERROR: { label: 'Errore di esecuzione', hint: 'un passo non è stato completato' },
};

export function Results({ result, running, stale, error, showSteps = true, official, reportName }: ResultsProps) {
  const [tab, setTab] = useState<Tab>('pipeline');
  const [targetName, setTargetName] = useState<string | null>(null);
  const [selectedRow, setSelectedRow] = useState<string | null>(null);
  const [stepId, setStepId] = useState<string | null>(null);

  const target: TargetResult | undefined = result?.targets.find((t) => t.name === targetName) ?? result?.targets[0];

  useEffect(() => {
    setSelectedRow(null);
    setStepId((prev) => (prev && result?.steps.some((s) => s.id === prev) ? prev : (result?.steps.find((s) => s.phase === 'mapping')?.id ?? result?.steps[0]?.id ?? null)));
  }, [result]);

  if (error) return <div className={styles.placeholder}><p className={styles.errorText}>{error}</p></div>;
  if (!result)
    return (
      <div className={styles.placeholder}>
        <strong>Nessuna esecuzione</strong>
        <p>Carica i dati di prova e premi «Esegui»: qui vedrai i dati prodotti e l’evidenza di ogni passo.</p>
      </div>
    );

  const st = STATUS_TEXT[result.status];
  const counts = {
    data: target?.data.total ?? 0,
    rejected: target?.rejected.length ?? 0,
    reconcile: target?.reconcile.length ?? 0,
  };

  return (
    <div className={`${styles.results} ${running ? styles.busy : ''}`}>
      <div className={styles.banner} data-status={result.status}>
        <div>
          <strong>{st.label}</strong>
          <span className={styles.bannerHint}>
            {result.errors[0] ?? st.hint}
            {stale && ' · la regola o i dati sono cambiati: riesegui'}
          </span>
        </div>
        <span className={styles.meta}>
          {result.key} {result.version} · {result.durationMs} ms
          {result.report && (
            <button
              type="button"
              className={styles.reportBtn}
              title="Report markdown dell'esecuzione (blocco report della regola)"
              onClick={() => downloadBytes(new TextEncoder().encode(result.report!), reportName ?? `${result.key || 'regola'}-report.md`, 'text/markdown')}
            >
              Report .md
            </button>
          )}
        </span>
      </div>

      {result.targets.length > 1 && (
        <div className={styles.targets}>
          Target:
          {result.targets.map((t) => (
            <button key={t.name} type="button" className={t.name === target?.name ? styles.targetActive : styles.targetBtn} onClick={() => setTargetName(t.name)}>
              {t.name}
            </button>
          ))}
        </div>
      )}

      <div className={styles.tabs} role="tablist">
        {(
          [
            ['pipeline', 'Pipeline', result.steps.length],
            ['data', 'Dati prodotti', counts.data],
            ['rejected', 'Scarti', counts.rejected],
            ['reconcile', 'Quadratura', counts.reconcile],
            ['output', target?.output.format === 'host' ? 'Uscita host' : 'Uscita', target?.output.records ?? null],
            ['policy', 'Esito', null],
          ] as [Tab, string, number | null][]
        ).map(([id, label, n]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? styles.tabActive : styles.tab} onClick={() => setTab(id)}>
            {label}
            {n !== null && <span className={styles.count}>{n}</span>}
          </button>
        ))}
      </div>

      <div className={styles.content}>
        {tab === 'pipeline' && <PipelineView result={result} target={target} stepId={stepId} onStep={setStepId} selectedRow={selectedRow} onRow={setSelectedRow} showSteps={showSteps} />}
        {tab === 'data' && target && <DataView target={target} selectedRow={selectedRow} onRow={setSelectedRow} />}
        {tab === 'rejected' && target && <RejectedView target={target} selectedRow={selectedRow} onRow={setSelectedRow} />}
        {tab === 'reconcile' && target && <ReconcileView target={target} />}
        {tab === 'output' && target && (
          <div className={styles.outputWrap}>
            {(() => {
              const def = official?.targets.find((t) => t.name === target.name);
              return def && official ? (
                <OfficialFile kind="output" name={target.name} file={{ ...def.output, type: def.output.format }} copybooks={official.copybooks} onSetPath={(p) => official.onSetPath(target.name, p)} />
              ) : null;
            })()}
            <OutputView target={target} />
          </div>
        )}
        {tab === 'policy' && target && <PolicyView target={target} />}
        {!target && tab !== 'pipeline' && <p className={styles.note}>Nessun target eseguito.</p>}
      </div>
    </div>
  );
}

function WithEvidence({ target, selectedRow, onRow, children }: { target?: TargetResult; selectedRow: string | null; onRow(id: string | null): void; children: ReactNode }) {
  const trace = selectedRow && target ? target.traces[selectedRow] : undefined;
  return (
    <div className={`${styles.split} ${trace ? styles.withPanel : ''}`}>
      <div className={styles.main}>{children}</div>
      {trace && target && <RowEvidence trace={trace} values={target.data.rows.find((r) => r.id === selectedRow)?.values} finalColumns={target.data.columns} rejected={target.rejected.find((r) => r.id === selectedRow)} onClose={() => onRow(null)} />}
    </div>
  );
}

function PipelineView({
  result,
  target,
  stepId,
  onStep,
  selectedRow,
  onRow,
  showSteps,
}: {
  result: RunResult;
  target?: TargetResult;
  stepId: string | null;
  onStep(id: string): void;
  selectedRow: string | null;
  onRow(id: string | null): void;
  showSteps: boolean;
}) {
  const step = result.steps.find((s) => s.id === stepId);
  const snap = step?.snapshot ? result.snapshots[step.snapshot] : undefined;
  const kept = useMemo(() => new Set(step?.groups?.map((g) => g.kept) ?? []), [step]);
  const traceable = step && target && step.target === target.name;
  return (
    <div className={`${styles.pipeline} ${showSteps ? '' : styles.pipelineNoSteps}`}>
      <ol className={styles.steps} hidden={!showSteps}>
        {result.steps.map((s) => (
          <li key={s.id}>
            <button type="button" className={`${styles.step} ${s.id === stepId ? styles.stepActive : ''}`} data-status={s.status} onClick={() => onStep(s.id)}>
              <span className={styles.phaseTag} data-phase={s.phase}>
                {PHASE_LABEL[s.phase]}
              </span>
              <span className={styles.stepTitle}>{s.title}</span>
              <span className={styles.flow}>
                {s.rowsIn} → {s.rowsOut}
              </span>
            </button>
          </li>
        ))}
      </ol>
      <div className={styles.stepDetail}>
        {step ? (
          <WithEvidence target={target} selectedRow={traceable ? selectedRow : null} onRow={onRow}>
            <StepHeader step={step} />
            {step.groups && step.groups.some((g) => g.candidates.length > 1) && (
              <details className={styles.block} open>
                <summary>Gruppi con più righe</summary>
                <table className={styles.mini}>
                  <thead>
                    <tr>
                      <th>Gruppo</th>
                      <th>Candidate</th>
                      <th>Tenuta</th>
                    </tr>
                  </thead>
                  <tbody>
                    {step.groups
                      .filter((g) => g.candidates.length > 1)
                      .map((g) => (
                        <tr key={g.kept}>
                          <td>{Object.entries(g.key).map(([k, v]) => `${k}=${v ?? 'null'}`).join(', ')}</td>
                          <td>
                            {g.candidates.map((c) => (
                              <span key={c.id} className={c.id === g.kept ? styles.keptChip : styles.chip}>
                                {c.id}
                                {c.value !== null && <> ({formatValue(c.value)})</>}
                              </span>
                            ))}
                          </td>
                          <td>{g.kept}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </details>
            )}
            {step.removed && step.removed.length > 0 && (
              <details className={styles.block} open>
                <summary>Righe eliminate in questo passo ({step.removed.length})</summary>
                <ul className={styles.removed}>
                  {step.removed.map((r) => (
                    <li key={r.id}>
                      <button type="button" className={styles.linkBtn} onClick={() => onRow(r.id)} disabled={!traceable}>
                        {r.id}
                      </button>{' '}
                      {r.reason}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {snap && (
              <div className={styles.block}>
                <p className={styles.caption}>
                  Dataset dopo il passo: <strong>{snap.name}</strong> · {snap.total} righe{traceable ? ' · clic su una riga per l’evidenza' : ''}
                </p>
                <DataTable columns={snap.columns} rows={snap.rows} total={snap.total} selectedId={selectedRow} onSelect={traceable ? onRow : undefined} highlight={kept} />
              </div>
            )}
          </WithEvidence>
        ) : (
          <p className={styles.note}>Nessun passo eseguito: la regola non è valida.</p>
        )}
      </div>
    </div>
  );
}

function StepHeader({ step }: { step: StepEvidence }) {
  return (
    <div className={styles.block}>
      <h3 className={styles.stepHeading}>
        <span className={styles.phaseTag} data-phase={step.phase}>
          {PHASE_LABEL[step.phase]}
        </span>
        {step.title}
      </h3>
      <ul className={styles.notes}>
        {step.notes.map((n, i) => (
          <li key={i} data-kind={/^✘|errore|mancante|inesistente/.test(n) ? 'bad' : /^✔/.test(n) ? 'good' : undefined}>
            {n}
          </li>
        ))}
      </ul>
      <p className={styles.caption}>
        {step.rowsIn} righe in ingresso → {step.rowsOut} in uscita · {step.durationMs} ms
      </p>
    </div>
  );
}

function DataView({ target, selectedRow, onRow }: { target: TargetResult; selectedRow: string | null; onRow(id: string | null): void }) {
  const download = () => {
    const csv = toCsv(target.data.columns, target.data.rows.map((r) => r.values));
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `${target.name}.csv` });
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <WithEvidence target={target} selectedRow={selectedRow} onRow={onRow}>
      <div className={styles.dataBar}>
        <p className={styles.caption}>
          <strong>{target.name}</strong>
          {target.version && ` @${target.version}`} · {target.data.total} righe · clic su una riga per vedere da dove arriva e come è stato calcolato ogni campo
        </p>
        <button type="button" className={styles.smallBtn} onClick={download}>
          Scarica CSV
        </button>
      </div>
      <DataTable columns={target.data.columns} rows={target.data.rows} total={target.data.total} selectedId={selectedRow} onSelect={onRow} />
    </WithEvidence>
  );
}

function RejectedView({ target, selectedRow, onRow }: { target: TargetResult; selectedRow: string | null; onRow(id: string | null): void }) {
  const cols = Object.keys(target.rejected[0]?.values ?? {});
  return (
    <WithEvidence target={target} selectedRow={selectedRow} onRow={onRow}>
      <p className={styles.caption}>
        Dataset <strong>{target.rejectedName}</strong> · righe che non hanno superato validate_post
      </p>
      <DataTable
        columns={['$motivi', ...cols]}
        rows={target.rejected.map((r) => ({ id: r.id, values: { ...r.values, $motivi: r.reasons.join('; ') } }))}
        selectedId={selectedRow}
        onSelect={onRow}
        emptyText="Nessuna riga scartata"
      />
    </WithEvidence>
  );
}

function ReconcileView({ target }: { target: TargetResult }) {
  if (!target.reconcile.length) return <p className={styles.note}>Nessuna quadratura definita per {target.name}.</p>;
  return (
    <ul className={styles.checks}>
      {target.reconcile.map((c) => (
        <li key={c.check} className={c.passed ? styles.checkOk : styles.checkKo}>
          <div className={styles.checkHead}>
            <span className={styles.checkIcon}>{c.passed ? '✔' : '✘'}</span>
            <code>{c.check}</code>
          </div>
          <table className={styles.mini}>
            <tbody>
              {c.terms.map((t, i) => (
                <tr key={i}>
                  <td>
                    <code>{t.expr}</code>
                  </td>
                  <td>{formatValue(t.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {c.error && <p className={styles.errorText}>{c.error}</p>}
        </li>
      ))}
    </ul>
  );
}

function PolicyView({ target }: { target: TargetResult }) {
  const p = target.policy;
  const pct = p.rate === null ? null : Math.round(p.rate * 1000) / 10;
  return (
    <div className={styles.policy}>
      <div className={p.passed ? styles.verdictOk : styles.verdictKo}>{p.passed ? 'Accettato' : 'Rifiutato'}</div>
      <dl className={styles.kv}>
        <dt>acceptance</dt>
        <dd>{p.acceptance}</dd>
        <dt>righe valide</dt>
        <dd>
          {p.valid} su {p.valid + p.rejected}
        </dd>
        <dt>scartate</dt>
        <dd>{p.rejected}</dd>
        {p.encodeErrors > 0 && (
          <>
            <dt>non scrivibili</dt>
            <dd>{p.encodeErrors} righe non entrano nel tracciato di uscita</dd>
          </>
        )}
        <dt>quadrature</dt>
        <dd>
          {p.reconcilePassed ? 'superate' : 'non superate'} ({p.reconcileMode === 'block' ? 'bloccanti' : 'solo avviso'})
        </dd>
      </dl>
      {p.acceptance === 'threshold' && pct !== null && (
        <div className={styles.gauge} aria-label={`Tasso righe valide ${pct}%, soglia ${p.minRate * 100}%`}>
          <div className={styles.gaugeBar} style={{ width: `${pct}%` }} data-ok={p.rowsPassed} />
          <div className={styles.gaugeMark} style={{ left: `${p.minRate * 100}%` }}>
            <span>soglia {Math.round(p.minRate * 1000) / 10}%</span>
          </div>
          <span className={styles.gaugeValue}>{pct}%</span>
        </div>
      )}
      <ul className={styles.notes}>
        {p.reasons.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>
    </div>
  );
}

/** Il target come viene scritto: CSV/JSON in testo, oppure dataset host con l'ispettore dei record. */
function OutputView({ target }: { target: TargetResult }) {
  const o = target.output;
  const layout = useMemo(() => {
    if (o.format !== 'host' || !o.copybookText) return null;
    try {
      return parseCopybook(o.copybookText);
    } catch {
      return null;
    }
  }, [o.format, o.copybookText]);
  const bytes = useMemo(() => (o.base64 ? fromBase64(o.base64) : new Uint8Array()), [o.base64]);
  const options: HostOptions = useMemo(() => ({ encoding: o.encoding, record: o.record, float: o.float }), [o.encoding, o.record, o.float]);
  const downloadText = () => {
    const url = URL.createObjectURL(new Blob([o.text ?? ''], { type: o.format === 'json' ? 'application/json' : 'text/csv;charset=utf-8' }));
    Object.assign(document.createElement('a'), { href: url, download: `${target.name}.${o.format}` }).click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className={styles.output}>
      <div className={styles.dataBar}>
        <p className={styles.caption}>
          <strong>{target.name}</strong> ·{' '}
          {o.format === 'host'
            ? `dataset host ${o.copybook ?? ''} · ${o.encoding} · ${o.record === 'variable' ? 'VB' : o.record === 'lines' ? 'righe di testo' : 'FB'} · ${o.recordLength} byte per record · ${o.records} record`
            : `${o.format.toUpperCase()} · ${o.records} righe`}
        </p>
        {o.format === 'host' ? (
          <HostDownloads bytes={bytes} layout={layout} options={options} name={target.name} copybook={o.copybook} />
        ) : (
          <button type="button" className={styles.smallBtn} onClick={downloadText}>
            Scarica {o.format.toUpperCase()}
          </button>
        )}
      </div>
      {o.warnings.map((w) => (
        <p key={w} className={styles.note}>⚠ {w}</p>
      ))}
      {o.errors.length > 0 && (
        <div className={styles.encodeErrors}>
          <strong>{o.errors.length} righe non scritte</strong> (finite negli scarti):
          <ul>
            {o.errors.slice(0, 20).map((e) => (
              <li key={e.id}>
                <code>{e.id}</code> {e.messages.join('; ')}
              </li>
            ))}
          </ul>
        </div>
      )}
      {o.format === 'host' ? (
        layout ? <RecordInspector bytes={bytes} layout={layout} options={options} /> : <p className={styles.note}>Copybook di uscita non disponibile.</p>
      ) : (
        <pre className={styles.outputText}>{(o.text ?? '').slice(0, 20000)}</pre>
      )}
    </div>
  );
}
