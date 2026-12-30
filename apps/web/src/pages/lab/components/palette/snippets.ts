import { describeField, type Layout } from '@mapping-lab/cobol';
import { FUNCTIONS } from '@mapping-lab/spec-model';
import type { Section } from '../../yaml/insert';

/**
 * Cosa si può trascinare nell'editor.
 *  - block: elemento di una sezione (sources, targets, mapping, …): va sempre nella sua sezione;
 *  - field: riga `nome: espressione` di un blocco fields;
 *  - check: regola di un passo validate;
 *  - expr: testo inserito dove lo lasci (funzioni, riferimenti a colonne).
 */
export type PaletteItem =
  | { kind: 'block'; id: string; label: string; doc: string; section: Section; snippet: string }
  | { kind: 'field'; id: string; label: string; doc: string; snippet: string }
  | { kind: 'check'; id: string; label: string; doc: string; snippet: string }
  | { kind: 'expr'; id: string; label: string; doc: string; snippet: string };

export const DRAG_MIME = 'application/x-mapping-lab';

export const BLOCKS: PaletteItem[] = [
  {
    kind: 'block', id: 'src-csv', section: 'pipeline', label: 'Input CSV', doc: 'File CSV con intestazione; scegli il separatore.',
    snippet: `- name: nuova_sorgente
  type: csv
  separator: ";"
  path: /dati/prod/nuova_sorgente.csv   # file dell'elaborazione ufficiale
`,
  },
  {
    kind: 'block', id: 'src-host', section: 'pipeline', label: 'Input host (COBOL)', doc: 'Dataset EBCDIC descritto da un copybook: COMP, COMP-3, COMP-2, zoned, OCCURS, REDEFINES.',
    snippet: `- name: dataset_host
  type: host
  copybook: NOME.cpy        # dalla libreria «Copybook»
  encoding: cp1144          # EBCDIC (dataset in binario): cp037, cp1140, cp280, cp1144, cp500, cp273
  record: fixed             # fixed (FB) | variable (VB, con RDW) | lines (una riga di testo per record)
  float: ibm                # COMP-1/COMP-2: ibm (z/OS) | ieee
  options:
    display_pic_always_string: false   # true: i PIC 9 DISPLAY restano testo con gli zeri ("00123")
  path: /dati/prod/dataset.dat   # file dell'elaborazione ufficiale
`,
  },
  {
    kind: 'block', id: 'src-host-text', section: 'pipeline', label: 'Host da file di testo', doc: 'Tracciato a posizioni fisse in un file di testo (trasferito in ASCII o creato su PC): una riga per record.',
    snippet: `- name: dataset_testo
  type: host
  copybook: NOME.cpy        # dalla libreria «Copybook»
  encoding: latin1          # latin1 (ASCII) | cp1252 (Windows, con €) | utf-8
  record: lines             # una riga per record; le righe corte si completano con spazi
  path: /dati/prod/dataset.txt   # file dell'elaborazione ufficiale
`,
  },
  {
    kind: 'block', id: 'src-host-inline', section: 'pipeline', label: 'Host con copybook nel YAML', doc: 'Il tracciato scritto direttamente nella regola.',
    snippet: `- name: movimenti
  type: host
  encoding: cp037
  copybook: |
    01  REC-MOV.
        05  MOV-CONTO      PIC X(10).
        05  MOV-IMPORTO    PIC S9(9)V99 COMP-3.
        05  MOV-CAMBIO     COMP-2.
        05  MOV-NUM        PIC S9(4) COMP.
`,
  },
  {
    kind: 'block', id: 'src-fields', section: 'pipeline', label: 'Input con campi calcolati', doc: 'Colonne calcolate riga per riga subito dopo la lettura: usabili nella on di una join e in tutti i passi, come src.<passo>.<campo>.',
    snippet: `- name: rapporti
  type: csv
  separator: ";"
  fields:                                 # campi calcolati: nuove colonne di questo passo
    CD_company: condition(src.rapporti.COD_ABI = "01025", "01", "99")
`,
  },
  {
    kind: 'block', id: 'filter', section: 'pipeline', label: 'Filter', doc: 'Tiene le righe che rispettano tutte le regole; le altre spariscono (non sono scarti). Le colonne si leggono come src.<filtro>.<campo>.',
    snippet: `- name: attivi
  type: filter
  source: clienti
  rules:
    - saldo > 0                           # nome semplice = colonna del passo letto
`,
  },
  {
    kind: 'block', id: 'src-join', section: 'pipeline', label: 'Join', doc: 'Unisce due passi per chiave (inner, left, right, full); anche su più colonne.',
    snippet: `- name: unione
  type: join
  left: sinistra
  right: destra
  how: left                               # inner (default), left, right, full
  on:
    - left: id
      right: id
`,
  },
  {
    kind: 'block', id: 'src-distinct', section: 'pipeline', label: 'Righe distinte', doc: 'Una riga per chiave presa da un altro passo (es. i rapporti presenti nelle deroghe).',
    snippet: `- name: rapporti
  type: distinct
  source: deroghe
  by: [COD_ABI, NUM_PROG_RAPP]           # colonne della chiave
`,
  },
  {
    kind: 'block', id: 'mapping', section: 'pipeline', label: 'Mapping', doc: 'Campo per campo: il risultato contiene solo questi campi.',
    snippet: `- name: nuovo_mapping
  type: mapping
  source: sorgente
  fields:
    id: map(src.sorgente.id)
`,
  },
  {
    kind: 'block', id: 'validate', section: 'pipeline', label: 'Validate', doc: 'Le righe che violano una regola diventano scarti, con il motivo; contano nei target a valle.',
    snippet: `- name: righe_valide
  type: validate
  source: nuovo_mapping
  rules:
    - not_null(id)
`,
  },
  {
    kind: 'block', id: 'unpivot', section: 'pipeline', label: 'Expand · unpivot', doc: 'Da N colonne a N righe.',
    snippet: `- name: per_valore
  type: expand
  source: nuovo_mapping
  how: unpivot
  columns: [col_1, col_2]
  into: valore
  drop: [col_1, col_2]
  skip_null: true
`,
  },
  {
    kind: 'block', id: 'split', section: 'pipeline', label: 'Expand · split', doc: 'Una riga per ogni parte di un valore separato.',
    snippet: `- name: per_elemento
  type: expand
  source: nuovo_mapping
  how: split
  columns: [elenco]
  separator: ","
  into: elemento
`,
  },
  {
    kind: 'block', id: 'reduce', section: 'pipeline', label: 'Reduce', doc: 'Da N righe a 1 per gruppo. keep: campo → aggregato; maintain: campi che devono valere uguale in tutto il gruppo (altrimenti il gruppo va negli scarti).',
    snippet: `- name: per_chiave
  type: reduce
  source: nuovo_mapping
  group_by: [chiave]
  keep:                                   # campo: aggregato
    totale: sum(importo)
    ultimo_id: max_by(ultimo_id, data)    # min_by/max_by: il valore della riga con la chiave minima/massima
  maintain: [descrizione]                 # deve valere uguale in tutto il gruppo
`,
  },
  {
    kind: 'block', id: 'union', section: 'pipeline', label: 'Union', doc: 'Righe di più passi, abbinate per nome di colonna (colonne di tutti i lati; dove mancano sono vuote).',
    snippet: `- name: tutte_le_righe
  type: union
  sources: [passo_1, passo_2]
`,
  },
  {
    kind: 'block', id: 'timeline', section: 'pipeline', label: 'Linea temporale', doc: 'Periodi di validità contigui per gruppo: dove due righe si sovrappongono vale quella con priorità più alta (es. la deroga sullo standard); finita la deroga torna lo standard. Date AAAA-MM-GG.',
    snippet: `- name: linea_temporale
  type: timeline
  source: periodi
  group_by: [rapporto, condizione]
  from: data_inizio                     # AAAA-MM-GG, vuota = da sempre
  to: data_fine                         # inclusa; vuota o 9999-12-31 = per sempre
  priority: priorita                    # più alto vince (es. deroga 2, standard 1)
  merge: [valore]                       # periodi attigui con valori uguali diventano uno
`,
  },
  {
    kind: 'block', id: 'order', section: 'pipeline', label: 'Ordinamento · progressivo', doc: 'Ordina le righe (prima i null, poi i numeri, poi i testi; desc per invertire) e numera: un progressivo per riga o per gruppo di campi (i primi di by). Con width è testo con gli zeri davanti.',
    snippet: `- name: ordinato
  type: order
  source: record
  by: [rapporto, tipo_record, condizione]     # campo desc per invertire
  number:                                     # facoltativo: progressivo
    field: identificativo                     # campo che lo riceve
    per: [rapporto]                           # uno per rapporto (vuoto = uno per riga): i primi campi di by
    start: 1
    width: 11                                 # testo con gli zeri davanti
`,
  },
  {
    kind: 'block', id: 'target', section: 'targets', label: 'Target CSV', doc: 'Il passo da scrivere in uscita, con gli scarti.',
    snippet: `- source: nuovo_mapping
  schema: nuovo_target@1.0
  rejected: nuovo_target_scarti
`,
  },
  {
    kind: 'block', id: 'target-host', section: 'targets', label: 'Target host (COBOL)', doc: 'Il passo viene scritto in un dataset EBCDIC secondo un copybook.',
    snippet: `- source: nuovo_mapping
  schema: uscita_host@1.0
  rejected: uscita_host_scarti
  output:
    format: host
    copybook: USCITA.cpy
    encoding: cp1144
    record: fixed
    rounding: truncate      # truncate (MOVE) | round (ROUNDED)
    path: /dati/prod/uscita.dat
  policy:                   # facoltativa: altrimenti vale quella generale
    acceptance: strict
`,
  },
  {
    kind: 'block', id: 'reconcile', section: 'reconcile', label: 'Quadratura', doc: 'Controlli fra passi e target, dopo tutta la pipeline.',
    snippet: `- target: nuovo_target
  checks:
    - count(tgt.$rows) = count(src.sorgente.$rows)
`,
  },
  {
    kind: 'block', id: 'policy', section: 'policy', label: 'Policy a soglia', doc: 'Il target è accettato se la quota di righe valide supera la soglia.',
    snippet: `policy:
  acceptance: threshold
  scope: rows
  min_rate: 0.95
`,
  },
  {
    kind: 'block', id: 'report', section: 'report', label: 'Report', doc: 'Report markdown dell’esecuzione: target, passi, scarti per motivo, quadrature; con debug anche le prime righe di ogni passo.',
    snippet: `report:
  enabled: true
  debug: false                # true: anche le prime 100 righe di ogni passo (dati reali)
  path: target/reports
  name: report.md
`,
  },
];

export const FIELD_SNIPPETS: PaletteItem[] = [
  { kind: 'field', id: 'f-map', label: 'Campo · map', doc: 'Copia una colonna.', snippet: 'nuovo_campo: map(src.sorgente.colonna)' },
  { kind: 'field', id: 'f-fixed', label: 'Campo · fixed', doc: 'Costante.', snippet: 'nuovo_campo: fixed("VALORE")' },
  { kind: 'field', id: 'f-cond', label: 'Campo · condition', doc: 'If / else.', snippet: 'nuovo_campo: condition(src.sorgente.colonna < 0, "N", "S")' },
  { kind: 'field', id: 'f-window', label: 'Campo · window', doc: 'Aggregato sul gruppo, su ogni riga.', snippet: 'nuovo_campo: window(count($rows), group_by(src.sorgente.colonna))' },
  { kind: 'field', id: 'f-pic', label: 'Campo · PIC S9(7)V99', doc: 'Adatta il valore a una PIC (MOVE COBOL).', snippet: 'importo: pic(src.sorgente.colonna, "S9(7)V99")' },
  { kind: 'field', id: 'f-implied', label: 'Campo · virgola implicita', doc: 'Da "0012345" (o "001234N") a 123.45.', snippet: 'importo: implied(src.sorgente.colonna, "S9(5)V99")' },
  { kind: 'check', id: 'c-notnull', label: 'Validazione · not_null', doc: 'Regola di validate: scarta le righe con campo nullo.', snippet: 'not_null(nuovo_campo)' },
  { kind: 'check', id: 'c-fits', label: 'Validazione · fits_pic', doc: 'Scarta le righe che non entrano nella PIC.', snippet: 'fits_pic(importo, "S9(7)V99")' },
];

/** Esempio d'uso di una funzione, pronto da inserire. */
function example(name: string, signature: string): string {
  const fixed: Record<string, string> = {
    pic: 'pic(x, "S9(5)V99")',
    round_pic: 'round_pic(x, "S9(5)V99")',
    implied: 'implied(x, "S9(5)V99")',
    fits_pic: 'fits_pic(x, "S9V9")',
    window: 'window(count($rows), group_by(x))',
    count: 'count($rows)',
    matches: 'matches(x, "^[A-Z]+$")',
  };
  return fixed[name] ?? signature.replace(/\s*\|[^,)]*/g, '').replace(/[?…]/g, '').replace(/,\s*\)/, ')');
}

export const FUNCTION_ITEMS: PaletteItem[] = Object.entries(FUNCTIONS).map(([name, f]) => ({
  kind: 'expr',
  id: `fn-${name}`,
  label: name,
  doc: `${f.signature} — ${f.doc}`,
  snippet: example(name, f.signature),
}));

export const FUNCTION_GROUPS: { label: string; kinds: string[] }[] = [
  { label: 'Valori', kinds: ['scalar'] },
  { label: 'Validazioni', kinds: ['predicate'] },
  { label: 'Aggregati', kinds: ['aggregate', 'window', 'group'] },
];

export interface ColumnInfo {
  name: string;
  /** Tipo leggibile: PIC e USAGE per i campi host. */
  type?: string;
  /** Per i campi numerici host: la PIC da passare a pic()/fits_pic(). */
  pic?: string;
}

/** Colonne di un copybook, escludendo FILLER. */
export function layoutColumns(layout: Layout): ColumnInfo[] {
  return layout.fields
    .filter((f) => !f.filler)
    .map((f) => ({ name: f.column, type: describeField(f), pic: f.pic?.kind === 'numeric' ? f.pic.text : undefined }));
}
