import type { Diagnostic, Value } from '@mapping-lab/spec-model';

export type Phase = 'source' | 'join' | 'mapping' | 'validate' | 'expand' | 'timeline' | 'reduce' | 'add_rows' | 'order' | 'reconcile' | 'encode' | 'policy';
export type StepStatus = 'ok' | 'warning' | 'error';
export type RunStatus = 'ACCEPTED' | 'REJECTED' | 'INVALID' | 'ERROR';

/** Riga con identificativo stabile, usato per collegare dati ed evidenza. */
export interface SnapshotRow {
  id: string;
  values: Record<string, Value>;
}

export interface DatasetSnapshot {
  name: string;
  columns: string[];
  rows: SnapshotRow[];
  /** Righe totali (lo snapshot può essere troncato). */
  total: number;
  truncated: boolean;
}

/** Da dove arriva una riga: dataset e numero di riga (1 = prima riga dati). */
export interface OriginRef {
  dataset: string;
  row: number;
}

export interface FieldTrace {
  expr: string;
  value: Value;
  /** Valori letti durante il calcolo, es. `src.clienti.saldo` → "-200". */
  inputs: { ref: string; value: Value }[];
  note?: string;
  /** Il campo è stato tolto da un passo successivo (expand.drop, reduce.maintain). */
  dropped?: string;
}

export interface HistoryEntry {
  phase: Phase;
  text: string;
}

/** Evidenza di una riga del target: provenienza, calcolo di ogni campo, trasformazioni subite. */
export interface RowTrace {
  id: string;
  origin: OriginRef[];
  fields: Record<string, FieldTrace>;
  history: HistoryEntry[];
}

export interface RejectedRow {
  id: string;
  values: Record<string, Value>;
  reasons: string[];
}

export interface ReduceGroup {
  key: Record<string, Value>;
  candidates: { id: string; value: Value }[];
  kept: string;
}

export interface StepEvidence {
  id: string;
  phase: Phase;
  title: string;
  target?: string;
  status: StepStatus;
  rowsIn: number;
  rowsOut: number;
  notes: string[];
  durationMs: number;
  /** Chiave in `RunResult.snapshots` del dataset prodotto dal passo. */
  snapshot?: string;
  /** Dettagli specifici: gruppi della reduce, righe scartate, espansioni… */
  groups?: ReduceGroup[];
  removed?: { id: string; reason: string }[];
}

export interface CheckResult {
  check: string;
  passed: boolean;
  /** Valori delle parti del confronto e degli aggregati calcolati. */
  terms: { expr: string; value: Value }[];
  error?: string;
}

export interface PolicyOutcome {
  acceptance: 'threshold' | 'strict' | 'lenient';
  minRate: number;
  valid: number;
  rejected: number;
  rate: number | null;
  rowsPassed: boolean;
  reconcilePassed: boolean;
  reconcileMode: 'block' | 'warn';
  /** Righe che non entrano nel tracciato host di uscita. */
  encodeErrors: number;
  passed: boolean;
  reasons: string[];
}

export interface TargetResult {
  name: string;
  version?: string;
  rejectedName: string;
  data: DatasetSnapshot;
  rejected: RejectedRow[];
  traces: Record<string, RowTrace>;
  reconcile: CheckResult[];
  policy: PolicyOutcome;
  /** Dati nel formato di uscita dichiarato in targets[].output. */
  output: TargetOutput;
}

export interface TargetOutput {
  format: 'csv' | 'json' | 'host';
  /** csv e json: testo pronto da scaricare. */
  text?: string;
  /** host: byte del dataset in base64. */
  base64?: string;
  copybook?: string;
  /** Testo del copybook di uscita (per l'ispettore dei record). */
  copybookText?: string;
  encoding?: string;
  record?: 'fixed' | 'variable' | 'lines';
  float?: 'ibm' | 'ieee';
  recordLength?: number;
  records: number;
  /** Righe non scritte: id della riga e motivi. */
  errors: { id: string; messages: string[] }[];
  warnings: string[];
}

export interface RunResult {
  status: RunStatus;
  key: string;
  version: string;
  startedAt: string;
  durationMs: number;
  diagnostics: Diagnostic[];
  errors: string[];
  steps: StepEvidence[];
  snapshots: Record<string, DatasetSnapshot>;
  targets: TargetResult[];
  /** Report markdown dell'esecuzione (blocco report della regola). */
  report?: string;
}

/** Contenuto di un input: testo CSV o JSON, oppure byte di un dataset host in base64 (format: 'binary'). */
export type InputPayload = string | { content: string; format?: 'csv' | 'json' | 'binary'; separator?: string };

export interface RunOptions {
  /** Libreria dei copybook (nome → testo), per i sorgenti e le uscite host. */
  copybooks?: Record<string, string>;
  /** Righe massime per snapshot e per l'evidenza riga per riga (default 2000). */
  maxRows?: number;
}
