import { describeField, type Layout } from '@mapping-lab/cobol';
import { FUNCTIONS } from '@mapping-lab/spec-model';
import type { Section } from '../../yaml/insert';

/**
 * Cosa si può trascinare nell'editor.
 *  - block: elemento di una sezione (sources, targets, mapping, …): va sempre nella sua sezione;
 *  - field: riga `nome: espressione` di un blocco fields;
 *  - check: riga di validate_post;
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
    kind: 'block', id: 'src-csv', section: 'sources', label: 'Sorgente CSV', doc: 'File CSV con intestazione; scegli il separatore.',
    snippet: `- name: nuova_sorgente
  type: csv
  separator: ";"
  path: /dati/prod/nuova_sorgente.csv   # file dell'elaborazione ufficiale
`,
  },
  {
    kind: 'block', id: 'src-host', section: 'sources', label: 'Sorgente host (COBOL)', doc: 'Dataset EBCDIC descritto da un copybook: COMP, COMP-3, COMP-2, zoned, OCCURS, REDEFINES.',
    snippet: `- name: dataset_host
  type: host
  copybook: NOME.cpy        # dalla libreria «Copybook»
  encoding: cp1144          # EBCDIC (dataset in binario): cp037, cp1140, cp280, cp1144, cp500, cp273
  record: fixed             # fixed (FB) | variable (VB, con RDW) | lines (una riga di testo per record)
  float: ibm                # COMP-1/COMP-2: ibm (z/OS) | ieee
  path: /dati/prod/dataset.dat   # file dell'elaborazione ufficiale
`,
  },
  {
    kind: 'block', id: 'src-host-text', section: 'sources', label: 'Host da file di testo', doc: 'Tracciato a posizioni fisse in un file di testo (trasferito in ASCII o creato su PC): una riga per record.',
    snippet: `- name: dataset_testo
  type: host
  copybook: NOME.cpy        # dalla libreria «Copybook»
  encoding: latin1          # latin1 (ASCII) | cp1252 (Windows, con €) | utf-8
  record: lines             # una riga per record; le righe corte si completano con spazi
  path: /dati/prod/dataset.txt   # file dell'elaborazione ufficiale
`,
  },
  {
    kind: 'block', id: 'src-host-inline', section: 'sources', label: 'Host con copybook nel YAML', doc: 'Il tracciato scritto direttamente nella regola.',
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
    kind: 'block', id: 'src-join', section: 'sources', label: 'Join', doc: 'Unisce due sorgenti per chiave (inner, left, right, full).',
    snippet: `- name: unione
  type: join
  left: sinistra
  right: destra
  on:
    - left: id
      right: id
      type: left
`,
  },
  {
    kind: 'block', id: 'src-fields', section: 'sources', label: 'Sorgente con campi calcolati', doc: 'Colonne calcolate riga per riga subito dopo la lettura (o dopo la join): usabili nella on di una join e in tutti i blocchi, come src.<sorgente>.<campo>.',
    snippet: `- name: rapporti
  type: csv
  separator: ";"
  fields:                                 # campi calcolati: nuove colonne di questa sorgente
    CD_company: condition(src.rapporti.COD_ABI = "01025", "01", "99")
`,
  },
  {
    kind: 'block', id: 'src-distinct', section: 'sources', label: 'Righe distinte', doc: 'Una riga per chiave presa da un’altra sorgente (es. i rapporti presenti nelle deroghe): nuova sorgente, da unire anche con quella di partenza.',
    snippet: `- name: rapporti
  type: distinct
  source: deroghe
  by: [COD_ABI, NUM_PROG_RAPP]           # colonne della chiave
`,
  },
  {
    kind: 'block', id: 'src-target', section: 'sources', label: 'Sorgente da un target', doc: 'Le righe valide di un target, dopo tutta la sua pipeline (es. la linea temporale): un altro target le legge come src.<sorgente>.<campo>.',
    snippet: `- name: linea_temporale
  type: target
  target: validita                        # target da leggere: viene calcolato prima
  fields:                                 # facoltativo, come sulle altre sorgenti
    deco_host: add_days(src.linea_temporale.data_inizio, -1)
`,
  },
  {
    kind: 'block', id: 'target', section: 'targets', label: 'Target CSV', doc: 'Dataset di destinazione e dei suoi scarti.',
    snippet: `- schema: nuovo_target@1.0
  rejected: nuovo_target_scarti
`,
  },
  {
    kind: 'block', id: 'target-host', section: 'targets', label: 'Target host (COBOL)', doc: 'Il target viene scritto in un dataset EBCDIC secondo un copybook.',
    snippet: `- schema: uscita_host@1.0
  rejected: uscita_host_scarti
  output:
    format: host
    copybook: USCITA.cpy
    encoding: cp1144
    record: fixed
    rounding: truncate      # truncate (MOVE) | round (ROUNDED)
`,
  },
  {
    kind: 'block', id: 'mapping', section: 'mapping', label: 'Blocco mapping', doc: 'Da quale sorgente a quale target, campo per campo.',
    snippet: `- target: nuovo_target
  source: sorgente
  # where: not_null(src.sorgente.id)    # facoltativo: mappa solo le righe che lo soddisfano
  fields:
    id: map(src.sorgente.id)
  validate_post:
    - not_null(id)
`,
  },
  {
    kind: 'block', id: 'mapping-where', section: 'mapping', label: 'Mapping con filtro (where)', doc: 'Mappa solo le righe della sorgente che soddisfano la condizione: utile per separare abbinati e mancanti dopo una join full.',
    snippet: `- target: mancanti_in_b
  source: confronto
  where: is_null(src.b.id)              # solo le chiavi presenti in a
  fields:
    id: map(src.a.id)
`,
  },
  {
    kind: 'block', id: 'unpivot', section: 'expand', label: 'Expand · unpivot', doc: 'Da N colonne a N righe.',
    snippet: `- target: nuovo_target
  how: unpivot
  columns: [col_1, col_2]
  into: valore
  drop: [col_1, col_2]
  skip_null: true
`,
  },
  {
    kind: 'block', id: 'split', section: 'expand', label: 'Expand · split', doc: 'Una riga per ogni parte di un valore separato.',
    snippet: `- target: nuovo_target
  how: split
  columns: [elenco]
  separator: ","
  into: elemento
`,
  },
  {
    kind: 'block', id: 'reduce', section: 'reduce', label: 'Reduce', doc: 'Da N righe a 1 per gruppo.',
    snippet: `- target: nuovo_target
  group_by: [chiave]
  keep: min(valore)
  maintain: [chiave]
`,
  },
  {
    kind: 'block', id: 'timeline', section: 'timeline', label: 'Linea temporale', doc: 'Periodi di validità contigui per gruppo: dove due righe si sovrappongono vale quella con priorità più alta (es. la deroga sullo standard); finita la deroga torna lo standard. Date AAAA-MM-GG.',
    snippet: `- target: nuovo_target
  group_by: [rapporto, condizione]
  from: data_inizio                     # AAAA-MM-GG, vuota = da sempre
  to: data_fine                         # inclusa; vuota o 9999-12-31 = per sempre
  priority: priorita                    # più alto vince (es. deroga 2, standard 1)
  merge: [valore]                       # periodi attigui con valori uguali diventano uno
`,
  },
  {
    kind: 'block', id: 'add-rows', section: 'add_rows', label: 'Add rows', doc: 'Aggiunge righe da un\'altra sorgente.',
    snippet: `- target: nuovo_target
  source: sorgente
  fields:
    id: map(src.sorgente.id)
`,
  },
  {
    kind: 'block', id: 'order', section: 'order', label: 'Ordinamento · progressivo', doc: 'Ordina le righe del target (prima i null, poi i numeri, poi i testi; desc per invertire) e numera: un progressivo per riga o per gruppo di campi (i primi di by). Con width è testo con gli zeri davanti.',
    snippet: `- target: nuovo_target
  by: [rapporto, tipo_record, condizione]     # ordinamento finale (campo desc per invertire)
  number:                                     # facoltativo: progressivo
    field: identificativo                     # campo che lo riceve
    per: [rapporto]                           # uno per rapporto (vuoto = uno per riga): i primi campi di by
    start: 1
    width: 11                                 # testo con gli zeri davanti
`,
  },
  {
    kind: 'block', id: 'reconcile', section: 'reconcile', label: 'Quadratura', doc: 'Controlli fra sorgenti e target.',
    snippet: `- target: nuovo_target
  checks:
    - count(tgt.$rows) = count(src.sorgente.$rows)
`,
  },
  {
    kind: 'block', id: 'policy', section: 'policy', label: 'Policy a soglia', doc: 'Il target è accettato se la quota di righe valide supera la soglia.',
    snippet: `policy:
  acceptance: threshold
  threshold:
    scope: rows
    min_rate: 0.95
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
  { kind: 'check', id: 'c-notnull', label: 'Validazione · not_null', doc: 'Scarta le righe con campo nullo.', snippet: 'not_null(nuovo_campo)' },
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
