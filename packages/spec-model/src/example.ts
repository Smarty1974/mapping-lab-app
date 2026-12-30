import { encodeDataset, parseCopybook, toBase64 } from '@mapping-lab/cobol';
import type { InputData } from './types';

/**
 * Regola d'esempio nel formato pipeline e dati di prova: caricati dal laboratorio con «Esempio».
 * Ogni passo ha un nome e legge i passi precedenti; i target dicono quali passi sono le uscite.
 */
export const EXAMPLE_SPEC = `key: anagrafica.prodotto_cliente
version: 1.0.0

pipeline:
  # --- input
  - name: clienti
    type: csv
    separator: "|"
  - name: prodotti
    type: parquet
  - name: speciale                # righe extra da aggiungere in fondo
    type: host
    copybook: MY_COPYBOOK.cpy     # tracciato COBOL nella libreria del laboratorio
    encoding: cp1144              # EBCDIC Italia con euro
    record: fixed

  # --- trasformazioni
  - name: cp
    type: join
    left: clienti
    right: prodotti
    how: left                     # inner (default), left, right, full
    on:
      - left: id
        right: id_cliente

  - name: righe                   # il risultato contiene solo questi campi
    type: mapping
    source: cp
    fields:
      id_cliente: map(lower(src.clienti.id))      # copia con manipolazione (minuscolo)
      saldo: map(src.clienti.saldo)               # copia senza manipolazione
      credit: condition(src.clienti.saldo < 0, "false", "true")   # if - else
      tipo_record: fixed("PROD0")                 # costante stringa
      tipo_numerico: fixed(0)                     # costante numerica
      num_clienti_categoria: window(count($rows), group_by(src.prodotti.categoria))   # gruppo sulla sorgente
      saldo_massimo: window(max(saldo), group_by(id_cliente))    # gruppo sui campi del passo
      prd_0: map(src.prodotti.prd_0)
      prd_1: map(src.prodotti.prd_1)

  - name: righe_valide            # le righe che violano una regola diventano scarti, con il motivo
    type: validate
    source: righe
    rules:
      - not_null(saldo_massimo)

  - name: per_prodotto            # da una riga a N: una per ogni prodotto valorizzato
    type: expand
    source: righe_valide
    how: unpivot
    columns: [prd_0, prd_1]
    into: prodotto
    drop: [prd_0, prd_1]
    skip_null: true               # entrambe null: nessuna riga

  - name: prodotti_unici          # da N righe a una per prodotto
    type: reduce
    source: per_prodotto
    group_by: [prodotto]
    keep:                         # campo: aggregato; min_by = il valore della riga con il saldo massimo più basso
      id_cliente: min_by(id_cliente, saldo_massimo)

  - name: speciali
    type: mapping
    source: speciale
    fields:
      id_cliente: map(lower(src.speciale.SPE_ID_CLIENTE))
      saldo: pic(src.speciale.SPE_SALDO, "S9(9)V99")   # COMP-3 letto dal dataset host
      prodotto: map(src.speciale.SPE_PRODOTTO)

  - name: tutti_i_prodotti        # righe di più passi, abbinate per nome di colonna
    type: union
    sources: [prodotti_unici, speciali]

targets:                          # quali passi sono le uscite
  - source: tutti_i_prodotti
    schema: clienti_prodotto@1.0
    rejected: clienti_prodotto_scarti
    output:                       # scrittura in un dataset host (EBCDIC, COMP-3)
      format: host
      copybook: OUT_CLIPROD.cpy
      encoding: cp1144

reconcile:                        # quadratura dopo tutta la pipeline
  - target: clienti_prodotto
    checks:
      - count_distinct(tgt.id_cliente) = count(src.clienti.$rows)

policy:
  acceptance: threshold
  scope: rows
  min_rate: 0.75

report:
  enabled: true
  debug: false                    # true: anche le prime 100 righe di ogni passo (dati reali)
  path: target/reports
  name: clienti_prodotto.md
`;

/** La stessa regola d'esempio nel formato precedente (sources/mapping/…): per la conversione e i test. */
export const EXAMPLE_LEGACY_SPEC = `key: anagrafica.prodotto_cliente
version: 1.0.0

sources:
  input:
    - name: clienti
      type: csv
      separator: "|"
    - name: prodotti
      type: parquet
    - name: speciale              # il file di righe extra da iniettare (add_rows)
      type: host
      copybook: MY_COPYBOOK.cpy   # tracciato COBOL nella libreria del laboratorio
      encoding: cp1144            # EBCDIC Italia con euro
      record: fixed
    - name: cp
      type: join
      left: clienti
      right: prodotti
      on:
        - left: id
          right: id_cliente
          type: left

targets:
  - schema: clienti_prodotto@1.0
    rejected: clienti_prodotto_scarti
    output:                       # scrittura in un dataset host (EBCDIC, COMP-3)
      format: host
      copybook: OUT_CLIPROD.cpy
      encoding: cp1144

mapping:
  - target: clienti_prodotto
    source: cp                                     # dichiara esplicitamente quale join usa questo blocco
    fields:
      id_cliente: map(lower(src.clienti.id))     # copia del valore con manipolazione (lowercase)
      saldo: map(src.clienti.saldo)              # copia del valore senza manipolazione
      credit: condition(src.clienti.saldo < 0, "false", "true")  # condizione, if - else
      tipo_record: fixed("PROD0")                       # costante stringa
      tipo_numerico: fixed(0)                             # costante numerico
      num_clienti_categoria: window(count($rows), group_by(src.prodotti.categoria))  # raggruppamento su sorgente
      saldo_massimo: window(max(saldo), group_by(id_cliente))    # raggruppamento su target stesso
      prd_0: map(src.prodotti.prd_0)
      prd_1: map(src.prodotti.prd_1)

    validate_post:
      - not_null(saldo_massimo)       # validazione riga per riga del mapping

# Quello che segue "mapping" gira sul dataset già mappato, in seconda battuta

expand:   ## espandi una riga in N
  - target: clienti_prodotto
    how: unpivot    # da due colonne --> espandi in righe
    columns: [prd_0, prd_1]
    into: prodotto
    drop: [prd_0, prd_1]
    skip_null: true   # se entrambe sono null --> nessuna riga

reduce:  # reduci N righe in 1
  - target: clienti_prodotto
    group_by: [prodotto]
    keep: min(saldo_massimo)
    maintain: [id_cliente, prodotto]    # campi mantenuti dopo il raggruppamento

add_rows:
  - target: clienti_prodotto
    source: speciale
    fields:
      id_cliente: map(lower(src.speciale.SPE_ID_CLIENTE))
      saldo: pic(src.speciale.SPE_SALDO, "S9(9)V99")     # COMP-3 letto dal dataset host
      prodotto: map(src.speciale.SPE_PRODOTTO)

reconcile: # quadratura
  - target: clienti_prodotto
    checks:
      - count_distinct(tgt.id_cliente) = count(src.clienti.$rows)

policy:
  acceptance: threshold
  threshold:
    scope: rows
    min_rate: 0.75
`;

/** Dati di prova in CSV, uno per input non-join. */
export const EXAMPLE_INPUTS: Record<string, InputData> = {
  clienti: `id|nome|saldo
C001|Rossi|1500.50
C002|Bianchi|-200
C003|Verdi|
C004|Neri|800
C005|Gallo|-50
`,
  prodotti: `id_cliente,categoria,prd_0,prd_1
C001,CONTI,CC01,DR05
C002,CONTI,CC01,
C003,MUTUI,MU10,
C004,CARTE,,
C005,CONTI,CC02,CC01
C001,CARTE,CA07,
`,
  speciale: { content: '', format: 'binary' },
};

/** Copybook d'esempio: ingresso delle righe speciali e tracciato di uscita. */
export const EXAMPLE_COPYBOOKS: Record<string, string> = {
  'MY_COPYBOOK.cpy': `      * Righe speciali da aggiungere al target
       01  REC-SPECIALE.
           05  SPE-ID-CLIENTE      PIC X(5).
           05  SPE-SALDO           PIC S9(7)V99 COMP-3.
           05  SPE-PRODOTTO        PIC X(5).
           05  SPE-TASSO           COMP-2.
           05  FILLER              PIC X(3).
`,
  'OUT_CLIPROD.cpy': `      * Uscita clienti per prodotto
       01  REC-CLIPROD.
           05  ID-CLIENTE          PIC X(5).
           05  PRODOTTO            PIC X(5).
           05  SALDO               PIC S9(9)V99 COMP-3.
`,
};

/** Dataset host di prova: i byte EBCDIC (cp1144) delle righe speciali, in base64. */
EXAMPLE_INPUTS.speciale = {
  content: toBase64(
    encodeDataset(
      [
        { SPE_ID_CLIENTE: 'C900', SPE_SALDO: '0', SPE_PRODOTTO: 'SPEC1', SPE_TASSO: 0.015 },
        { SPE_ID_CLIENTE: 'C901', SPE_SALDO: '-10.50', SPE_PRODOTTO: 'SPEC2', SPE_TASSO: 0.0275 },
      ],
      parseCopybook(EXAMPLE_COPYBOOKS['MY_COPYBOOK.cpy']!),
      { encoding: 'cp1144' },
    ).bytes,
  ),
  format: 'binary',
};
