/** Valore di una cella: i CSV portano stringhe, le espressioni possono produrre numeri e booleani. */
export type Value = string | number | boolean | null;

export type Severity = 'error' | 'warning' | 'info';

/** Segnalazione sulla specifica YAML, con il percorso e (se noto) la riga. */
export interface Diagnostic {
  severity: Severity;
  message: string;
  /** Percorso nel documento, es. `mapping[0].fields.credit`. */
  path: string;
  line?: number;
  column?: number;
}

export type InputType = 'csv' | 'parquet' | 'host' | 'json';
export type JoinType = 'inner' | 'left' | 'right' | 'full';

export interface FileSource {
  kind: 'file';
  name: string;
  type: InputType;
  /** Separatore dei campi (solo csv). */
  separator: string;
  /** Copybook: nome nella libreria del laboratorio, oppure testo del copybook scritto nel YAML (blocco |). */
  copybook?: string;
  /** Solo host: code page EBCDIC, formato dei record, virgola mobile di COMP-1/COMP-2. */
  host?: HostFormat;
  /** Campi calcolati riga per riga dopo la lettura: diventano colonne di questa sorgente (src.<nome>.<campo>). */
  fields?: FieldDef[];
  /** Percorso e nome del file per l'elaborazione ufficiale (i dati di prova del laboratorio sono a parte). */
  path?: string;
  /** Code page dei file di testo csv/json per l'elaborazione ufficiale (default utf-8). */
  encoding?: string;
}

export interface HostFormat {
  encoding: string;
  record: 'fixed' | 'variable' | 'lines';
  float: 'ibm' | 'ieee';
  /** In scrittura: decimali in eccesso troncati (MOVE) o arrotondati (ROUNDED). */
  rounding: 'truncate' | 'round';
  /** In lettura: i numeri DISPLAY (zoned) restano testo con tutte le cifre (es. "00123"), invece di diventare numeri. */
  displayAsText?: boolean;
}

/** Formato in cui il target viene scritto. */
export interface OutputDef {
  format: 'csv' | 'json' | 'host';
  separator: string;
  copybook?: string;
  host?: HostFormat;
  /** Percorso e nome del file per l'elaborazione ufficiale. */
  path?: string;
  /** Percorso degli scarti nell'elaborazione ufficiale (default: accanto al file, col nome degli scarti). */
  rejectedPath?: string;
}

export interface JoinCondition {
  left: string;
  right: string;
}

export interface JoinSource {
  kind: 'join';
  name: string;
  left: string;
  right: string;
  how: JoinType;
  on: JoinCondition[];
  /** Campi calcolati sulle righe unite: si leggono come src.<nome della join>.<campo>. */
  fields?: FieldDef[];
}

/** Righe distinte di un'altra sorgente per le colonne `by`: un nuovo namespace con una riga per chiave. */
export interface DistinctSource {
  kind: 'distinct';
  name: string;
  /** Sorgente da cui leggere (input o join). */
  source: string;
  /** Colonne della chiave: `campo` o `namespace.campo`; diventano le colonne della nuova sorgente. */
  by: string[];
  /** Campi calcolati sulle righe distinte: src.<nome>.<campo>. */
  fields?: FieldDef[];
}

/**
 * Righe valide di un target, dopo tutta la sua pipeline (mapping, timeline, reduce, order…), lette come sorgente:
 * le colonne del target diventano src.<nome>.<campo>. Il target viene calcolato prima delle sorgenti dichiarate dopo.
 */
export interface TargetSource {
  kind: 'target';
  name: string;
  /** Target da leggere. */
  target: string;
  /** Campi calcolati sulle righe del target: src.<nome>.<campo>. */
  fields?: FieldDef[];
}

/**
 * Righe di un'altra sorgente che soddisfano tutte le regole (le altre spariscono, non sono scarti).
 * Se la sorgente ha un solo namespace le colonne si leggono come src.<nome del filtro>.<campo>;
 * dopo una join restano i namespace della join.
 */
export interface FilterSource {
  kind: 'filter';
  name: string;
  source: string;
  rules: string[];
  /** Un filtro non ha campi calcolati (sempre vuoto). */
  fields?: FieldDef[];
}

export type Source = FileSource | JoinSource | DistinctSource | TargetSource | FilterSource;

export interface TargetDef {
  name: string;
  version?: string;
  /** Nome del dataset scarti. */
  rejected: string;
  /** Formato di uscita (default CSV). */
  output: OutputDef;
  /** Passo intermedio del formato pipeline: non è un'uscita (non si scrive, non ha esito proprio). */
  internal?: boolean;
  /** Passi intermedi a monte i cui scarti appartengono anche a questo target. */
  upstream?: string[];
  /** Policy del target (formato pipeline); altrimenti vale quella generale. */
  policy?: Policy;
}

export interface FieldDef {
  name: string;
  expr: string;
}

export interface MappingBlock {
  target: string;
  source: string;
  /** Filtro sulle righe della sorgente: solo quelle che lo soddisfano vengono mappate (le altre non sono scarti). */
  where?: string;
  fields: FieldDef[];
  validatePost: string[];
}

export interface ExpandBlock {
  target: string;
  how: 'unpivot' | 'split';
  columns: string[];
  into: string;
  drop: string[];
  skipNull: boolean;
  /** Solo per `split`: separatore dei valori. */
  separator: string;
}

export interface ReduceBlock {
  target: string;
  groupBy: string[];
  /** Es. `min(saldo_massimo)`, `max(x)`, `first`, `last`. */
  keep: string;
  /** Campi mantenuti dopo il raggruppamento; vuoto = tutti. */
  maintain: string[];
  /** Campi aggregati aggiuntivi: nome → espressione aggregata. */
  aggregate: FieldDef[];
  /** Campi di maintain che devono avere lo stesso valore in tutto il gruppo: se no il gruppo va negli scarti. */
  strict?: string[];
}

/**
 * Linea temporale di validità: in ogni gruppo le righe sono intervalli [from, to] (date AAAA-MM-GG, estremi inclusi);
 * il risultato sono segmenti contigui senza sovrapposizioni, dove in ogni giorno vale la riga con priorità più alta
 * (a parità quella iniziata più di recente, poi la prima letta). I giorni che nessuna riga copre restano buchi.
 */
export interface TimelineBlock {
  target: string;
  groupBy: string[];
  /** Campo con la data di inizio (AAAA-MM-GG; vuoto = da sempre). */
  from: string;
  /** Campo con la data di fine, inclusa (vuoto o 9999-12-31 = per sempre). */
  to: string;
  /** Campo numerico di priorità: più alto vince. Facoltativo (tutte uguali). */
  priority?: string;
  /** Segmenti consecutivi con questi campi uguali diventano uno solo; vuoto = solo se vince la stessa riga. */
  merge: string[];
}

/**
 * Ordinamento finale del target ed eventuale progressivo. Valori: prima i null, poi i numeri (in ordine numerico),
 * poi i testi; `desc` inverte. A parità resta l'ordine delle righe. Il progressivo segue l'ordinamento: uno per riga,
 * oppure uno per gruppo di `per` (i campi di `per` devono essere i primi di `by`).
 */
export interface OrderBlock {
  target: string;
  by: { field: string; desc: boolean }[];
  number?: {
    /** Campo che riceve il progressivo (sovrascritto, o aggiunto al target). */
    field: string;
    /** Stesso numero per le righe con gli stessi valori di questi campi; vuoto = un numero per riga. */
    per: string[];
    /** Primo numero (default 1). */
    start: number;
    /** Se indicato il progressivo è testo di questa lunghezza, con gli zeri davanti. */
    width?: number;
  };
}

/**
 * Modifica manuale allo Spark SQL generato, per chiave d'istruzione (view:<nome>, cache:<nome>, set:<chiave>):
 * `sql` la sostituisce, `remove` la toglie; con `after` (e senza key) è un'istruzione nuova dopo quella chiave
 * (`inizio` = in testa). `base` è l'impronta dell'istruzione generata al momento della modifica.
 */
export interface SparkSqlEdit {
  key?: string;
  after?: string;
  sql?: string;
  remove?: boolean;
  base?: string;
}

export interface AddRowsBlock {
  target: string;
  source: string;
  fields: FieldDef[];
}

export interface ReconcileBlock {
  target: string;
  checks: string[];
}

export interface Policy {
  acceptance: 'threshold' | 'strict' | 'lenient';
  scope: 'rows';
  minRate: number;
  /** Se una quadratura fallita blocca l'esito (`block`) o è solo un avviso (`warn`). */
  reconcile: 'block' | 'warn';
}

export interface Spec {
  key: string;
  version: string;
  sources: Source[];
  targets: TargetDef[];
  mapping: MappingBlock[];
  expand: ExpandBlock[];
  reduce: ReduceBlock[];
  timeline: TimelineBlock[];
  addRows: AddRowsBlock[];
  order: OrderBlock[];
  /** Modifiche fatte a mano allo Spark SQL generato (blocco spark_sql). */
  sparkSql: SparkSqlEdit[];
  reconcile: ReconcileBlock[];
  policy: Policy;
  /** Formato del YAML: pipeline (passi con un nome) o quello precedente (sources/mapping/…). */
  format?: 'pipeline' | 'legacy';
  /** Report markdown dell'esecuzione. */
  report?: ReportDef;
}

export interface ReportDef {
  enabled: boolean;
  /** Anche le prime righe di ogni passo (dati reali). */
  debug: boolean;
  /** Righe per passo con debug (default 100). */
  rows: number;
  path?: string;
  name?: string;
}

/** Contesto facoltativo per una validazione più precisa. */
export interface ParseOptions {
  /** Libreria dei copybook: nome → testo. */
  copybooks?: Record<string, string>;
  /** Colonne note di ciascun input (es. dall'intestazione dei CSV di prova). */
  columns?: Record<string, string[]>;
  /** Uso interno: la specifica viene dal formato pipeline. */
  pipeline?: boolean;
}

export interface ParseResult {
  spec: Spec | null;
  diagnostics: Diagnostic[];
}

/** Dati di prova di un input: testo (CSV o JSON) o byte di un dataset host in base64. */
export type InputData = string | { content: string; format: 'binary' | 'csv' | 'json'; fileName?: string };
